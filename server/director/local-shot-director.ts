/**
 * 局部 AI 导演 · 单镜头提示词修订编排（阶段三批 1 + 补验收加固）。
 *
 * 本模块不另建调度器：
 * - 方案生成：构造 DirectorTask，经第二阶段统一调度器 runDirectorTask 执行，
 *   注册表/执行状态机/审计留痕全部复用。
 * - 方案应用：凭服务端提案记录校验归属、状态与原始指纹，复用既有
 *   applyUpdatedShotsToReverseItem 留存版本快照，支持历史版本恢复。
 *
 * 隔离铁律：只读取当前作品；跨作品只复用通用方法论，不回传其他作品剧情。
 * 本模块不落盘未确认的 AI 方案；拒绝方案不产生任何写操作。
 */

import { runDirectorTask } from './dispatcher.ts';
import { getReverseItem, type ReverseShotItem } from '../reverse-lab.ts';
import { applyUpdatedShotsToReverseItem } from '../reverse-lab.ts';
import { SHOT_REVISION_SKILL_ID, type PromptTarget, type ShotRevisionProposal } from './skills/shot-revision.skill.ts';
import { CROSSFIELD_SKILL_ID } from './skills/crossfield-check.skill.ts';
import { CONSISTENCY_CHECK_SKILL_ID } from './skills/consistency-check.skill.ts';
import type { ConsistencyReport } from './skills/consistency-core.ts';
import { buildShotIntentBoundary, summarizeBoundary, type ShotIntentBoundary } from './shot-intent.ts';
import { validateRevisionBoundary, type BoundaryReport } from './shot-boundary.ts';
import type { DirectorRunOutput } from './dispatcher.ts';
import {
  fingerprintPrompt,
  loadProposal,
  listProposalRecords,
  claimProposalForApply,
  rollbackClaimToPending,
  reconcileMarkApplied,
  markProposalApplied,
  markProposalPhaseWritten,
  markProposalNeedsRecovery,
  savePendingProposal,
  markProposalInFlight,
  releaseProposalInFlight,
  isProposalInFlight,
  LocalProposalError,
  type LocalProposalRecord,
} from './local-proposal-store.ts';
import { createReverseStorageAdapter } from '../reverse-storage.ts';

export interface ShotDirectorProposeParams {
  itemId: string;
  shotKey: string;
  target: PromptTarget;
  requestText: string;
}

export interface InvokedSkillRecord {
  skillId: string;
  status: string;
  reason: string;
  selectionReason: string;
}

export interface ShotDirectorProposeResult {
  status: 'COMPLETED' | 'NEEDS_REVIEW' | 'BLOCKED' | 'FAILED';
  proposal: ShotRevisionProposal | null;
  proposalId: string | null;
  invokedSkills: InvokedSkillRecord[];
  blockedReasons: string[];
  /** 面向普通用户的失败说明（优先取技能返回的人话原因，不含内部技能编号）。 */
  blockedReasonText: string;
  planRationale: string;
  /** 结构化意图边界：改什么 / 保留什么 / 未授权什么。 */
  intent: {
    mustChange: string[];
    mustPreserve: string[];
    notAuthorized: string[];
    structureLocked: boolean;
    dialogueLocked: boolean;
  } | null;
  /** 后端越权校验结果（OK / NEEDS_REVIEW / FAIL）。 */
  boundary: BoundaryReport | null;
  /** 修改后跨字段一致性复核结果。 */
  crossfield: ConsistencyReport | null;
  /** 若一致性建议需要改另一字段，这里给出「待用户独立确认」的提案 id。 */
  crossfieldFixProposalId: string | null;
}

function findShot(item: { shots: ReverseShotItem[] }, shotKey: string): ReverseShotItem | null {
  return item.shots.find((s) => (s.clipId || s.shotId) === shotKey) ?? null;
}

function targetPromptOf(shot: ReverseShotItem, target: PromptTarget): string {
  return target === 'static' ? shot.imagePrompt || '' : shot.copyReadyPrompt || shot.videoPrompt || '';
}

type ReconcileAction = 'pending' | 'applied' | 'needs_recovery';

/**
 * 崩溃恢复对账：对照磁盘上的作品文件与历史快照，判断本次应用事务推进到哪一步。
 * - 完成证据：当前提示词 == 方案新文本，且最新快照内同一镜头也是新文本 → 补记 applied，
 *   不回写作品、不新增快照；
 * - 未开始证据：当前仍是原文，且快照文件数未超过申领时基线 → 回滚 pending 允许重试；
 * - 其余中间状态（作品已改但快照缺失、快照与作品不一致、被第三方改动等）→
 *   进入 needs_recovery，禁止自动重试，交人工核查。
 *
 * 注意：本函数不做任何作品写入或快照生成，只依据持久化证据推进提案状态，重复执行幂等。
 */
function reconcileApplyingProposal(activeRoot: string, record: LocalProposalRecord): ReconcileAction {
  const item = getReverseItem(activeRoot, record.itemId);
  if (!item) return markNeedsRecoveryAndReturn(activeRoot, record, '作品档案不存在，无法判断事务结果');
  const shot = findShot(item, record.shotKey);
  if (!shot) return markNeedsRecoveryAndReturn(activeRoot, record, '目标镜头不存在，无法判断事务结果');

  const current = targetPromptOf(shot, record.target);
  const revised = record.proposal?.revisedPrompt || '';
  const adapter = createReverseStorageAdapter(activeRoot);
  const snapshotFiles = adapter.listSnapshotFiles(record.itemId);
  const baseline = record.evidence?.baselineSnapshotCount ?? 0;

  // 完成证据：作品正文与最新快照内同一镜头均为方案新文本。
  const currentIsRevised = Boolean(revised.trim()) && fingerprintPrompt(current) === fingerprintPrompt(revised);
  const latestVersion = item.versions?.[item.versions.length - 1];
  let latestSnapMatchesRevised = false;
  if (latestVersion) {
    const snap = adapter.readSnapshotFile<{ shots?: ReverseShotItem[] }>(record.itemId, latestVersion.versionId);
    const snapShot = snap?.shots?.find((s) => (s.clipId || s.shotId) === record.shotKey);
    latestSnapMatchesRevised = snapShot
      ? fingerprintPrompt(targetPromptOf(snapShot, record.target)) === fingerprintPrompt(revised)
      : false;
  }
  if (currentIsRevised && latestSnapMatchesRevised) {
    reconcileMarkApplied(
      activeRoot,
      record.proposalId,
      { appliedShotIds: [record.shotKey], skippedConfirmedShotIds: [] },
      '崩溃恢复对账：作品与快照证据一致，补记应用结果',
    );
    return 'applied';
  }

  // 未开始证据：当前仍是原文，且没有新增 AI 快照。
  const currentIsOriginal = fingerprintPrompt(current) === record.originalFingerprint;
  if (currentIsOriginal && snapshotFiles.length <= baseline) {
    rollbackClaimToPending(activeRoot, record.proposalId, '进程中断后恢复：写入未落地，回滚待重试');
    return 'pending';
  }

  // 其余情况：无法判定事务是否完成，进入待人工恢复。
  markProposalNeedsRecovery(activeRoot, record.proposalId, '作品内容与快照状态不一致，需人工核查后再决定是否重试');
  return 'needs_recovery';
}

function markNeedsRecoveryAndReturn(activeRoot: string, record: LocalProposalRecord, reason: string): ReconcileAction {
  markProposalNeedsRecovery(activeRoot, record.proposalId, reason);
  return 'needs_recovery';
}

/** 启动时扫描全部卡在 applying 的提案并对账，返回各类处理计数。 */
export function reconcileAllApplyingProposals(activeRoot: string): {
  reconciledApplied: number;
  rolledBackPending: number;
  needsRecovery: string[];
} {
  const summary = { reconciledApplied: 0, rolledBackPending: 0, needsRecovery: [] as string[] };
  for (const record of listProposalRecords(activeRoot)) {
    if (record.status !== 'applying') continue;
    const action = reconcileApplyingProposal(activeRoot, record);
    if (action === 'applied') summary.reconciledApplied += 1;
    else if (action === 'pending') summary.rolledBackPending += 1;
    else summary.needsRecovery.push(record.proposalId);
  }
  return summary;
}

/** 从用户表述中粗提取关注维度，仅用于审计记录与上下文标注，不做关键词撞库选技。 */
function detectAspects(requestText: string): string[] {
  const aspects: string[] = [];
  const rules: Array<[RegExp, string]> = [
    [/表情|神态|情绪|哭|笑|压抑/, 'emotion'],
    [/服装|造型|外观|人物样子/, 'character_consistency'],
    [/场景|背景|环境|光线|色彩/, 'setting'],
    [/动作|走位|手势/, 'action'],
    [/对白|台词|字幕|说完/, 'dialogue'],
    [/镜头运动|运镜|构图|机位/, 'camera'],
    [/衔接|连续|上一个|下一个|前后/, 'continuity'],
  ];
  for (const [re, tag] of rules) {
    if (re.test(requestText) && !aspects.includes(tag)) aspects.push(tag);
  }
  return aspects;
}

/** 生成局部修订方案：走统一调度器，不落盘正式作品提示词。 */
export async function proposeShotRevision(
  activeRoot: string,
  params: ShotDirectorProposeParams,
): Promise<ShotDirectorProposeResult> {
  const { itemId, shotKey, target, requestText } = params;
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  const shot = findShot(item, shotKey);
  if (!shot) throw new Error('未找到要修改的镜头');

  const shotIndex = item.shots.findIndex((s) => (s.clipId || s.shotId) === shotKey);
  const neighbors = [item.shots[shotIndex - 1], item.shots[shotIndex + 1]].filter(Boolean);

  const workContext = {
    title: item.title,
    corePremise: item.creativeBrief?.corePremise ?? '',
    protagonistAndCast: item.creativeBrief?.protagonistAndCast ?? '',
    settingBackground: item.creativeBrief?.settingBackground ?? '',
    coreConflict: item.creativeBrief?.coreConflict ?? '',
    visualStyle: item.creativeBrief?.visualStyle ?? item.styleTag,
  };

  const aspects = detectAspects(requestText);

  // P0：先生成结构化边界（改什么/保留什么/未授权什么），再让 AI 在边界内改写。
  const boundary = buildShotIntentBoundary({ requestText, target, shot: shot as unknown as Record<string, unknown> });

  const run: DirectorRunOutput = await runDirectorTask(
    {
      taskId: `shot-rev-${itemId}-${shotKey}-${Date.now()}`,
      itemId,
      taskType: 'shot_revision',
      intent: requestText,
      constraints: [target],
      inputs: {
        activeRoot,
        shotKey,
        targetPrompt: target,
        requestText,
        shot: JSON.parse(JSON.stringify(shot)),
        neighbors: JSON.parse(JSON.stringify(neighbors)),
        workContext,
        constraints: aspects,
        boundary: {
          mustChange: boundary.mustChange,
          mustPreserve: boundary.mustPreserve,
          notAuthorized: boundary.notAuthorized,
          structureLocked: boundary.structureLocked,
          dialogueLocked: boundary.dialogueLocked,
        },
        boundarySummary: summarizeBoundary(boundary),
      },
    },
    {},
  );

  const revisionOutput = run.outputs[SHOT_REVISION_SKILL_ID] as ShotRevisionProposal | undefined;
  const crossfieldOutput = (run.outputs[CROSSFIELD_SKILL_ID] as ConsistencyReport | undefined) ?? null;
  const invokedSkills: InvokedSkillRecord[] = run.steps.map((s) => ({
    skillId: s.skillId,
    status: s.result.status,
    reason: s.result.reason,
    selectionReason: s.selectionReason,
  }));

  const proposalOk = Boolean(revisionOutput && revisionOutput.revisedPrompt);

  // P0：后端用原始数据复核「只改了该改的」，不采信提示词中的自我承诺。
  const boundaryReport = proposalOk
    ? validateRevisionBoundary({
        shot: shot as unknown as Record<string, unknown>,
        target,
        originalText: targetPromptOf(shot, target),
        revisedText: revisionOutput!.revisedPrompt,
        boundary,
      })
    : null;

  let status: ShotDirectorProposeResult['status'] = 'COMPLETED';
  if (!proposalOk) {
    status = run.finalStatus === 'FAILED' ? 'FAILED' : 'BLOCKED';
  } else if (boundaryReport && boundaryReport.status !== 'OK') {
    // 越权方案不进入「可应用」状态：保留提案用于展示差异，但状态降级为待人工判断。
    status = 'NEEDS_REVIEW';
  } else if (crossfieldOutput && (crossfieldOutput.overall === 'CONFLICT' || crossfieldOutput.overall === 'POTENTIAL_CONFLICT')) {
    status = 'NEEDS_REVIEW';
  }

  const skillFailureReason = invokedSkills
    .filter((s) => s.status !== 'SUCCEEDED')
    .map((s) => s.reason)
    .find(Boolean);

  // 提案成功时落盘服务端记录（含原始指纹、意图边界与越权校验结果）；未成功不落任何提案记录。
  let proposalId: string | null = null;
  let crossfieldFixProposalId: string | null = null;
  if (proposalOk && revisionOutput) {
    proposalId = savePendingProposal(
      activeRoot,
      { itemId, shotKey, target, originalPrompt: targetPromptOf(shot, target) },
      revisionOutput,
      {
        origin: 'revision',
        intent: {
          mustChange: boundary.mustChange.map((i) => i.description),
          mustPreserve: boundary.mustPreserve.map((i) => i.description),
          notAuthorized: boundary.notAuthorized.map((i) => i.description),
        },
        boundary: boundaryReport ?? undefined,
        crossfield: crossfieldOutput,
      },
    );

    // 一致性建议若指向另一字段，只登记一条「待用户独立确认」的提案，绝不自动应用。
    const fix = crossfieldOutput?.suggestion;
    if (
      fix &&
      fix.target !== target &&
      boundaryReport?.status === 'OK' &&
      (crossfieldOutput?.overall === 'CONFLICT' || crossfieldOutput?.overall === 'POTENTIAL_CONFLICT')
    ) {
      const otherText = targetPromptOf(shot, fix.target);
      if (otherText.trim() && fix.suggestedText.trim() && fix.suggestedText.trim() !== otherText.trim()) {
        const fixBoundary = buildShotIntentBoundary({
          requestText: '只改与本次修改冲突的动作状态描述，人物身份、服装、站位、镜头结构、对白都不变。',
          target: fix.target,
          shot: shot as unknown as Record<string, unknown>,
        });
        const fixReport = validateRevisionBoundary({
          shot: shot as unknown as Record<string, unknown>,
          target: fix.target,
          originalText: otherText,
          revisedText: fix.suggestedText,
          boundary: fixBoundary,
        });
        crossfieldFixProposalId = savePendingProposal(
          activeRoot,
          { itemId, shotKey, target: fix.target, originalPrompt: otherText },
          {
            revisedPrompt: fix.suggestedText,
            preserved: ['人物身份、服装、站位与镜头结构保持不变'],
            changeNotes: fix.reason || '为消除与本次修改的动作状态冲突而建议的同步修正',
            risks: [],
          },
          {
            origin: 'crossfield_fix',
            sourceProposalId: proposalId,
            intent: {
              mustChange: ['与本次修改冲突的动作状态描述'],
              mustPreserve: ['人物身份、服装、站位', '镜头结构', '对白'],
              notAuthorized: ['表情', '情绪', '构图'],
            },
            boundary: fixReport,
            crossfield: null,
          },
        );
      }
    }
  }

  return {
    status,
    proposal: proposalOk ? revisionOutput ?? null : null,
    proposalId,
    invokedSkills,
    blockedReasons: run.blockedReasons,
    blockedReasonText:
      skillFailureReason || '当前 AI 通道或证据不足，未能生成真实修改方案，请稍后再试。',
    planRationale: run.plan.rationale,
    intent: {
      mustChange: boundary.mustChange.map((i) => i.description),
      mustPreserve: boundary.mustPreserve.map((i) => i.description),
      notAuthorized: boundary.notAuthorized.map((i) => i.description),
      structureLocked: boundary.structureLocked,
      dialogueLocked: boundary.dialogueLocked,
    },
    boundary: boundaryReport,
    crossfield: crossfieldOutput,
    crossfieldFixProposalId,
  };
}

export interface ShotCheckParams {
  itemId: string;
  shotKey: string;
  requestText: string;
  checkTarget?: PromptTarget;
}

export interface ShotCheckResult {
  status: 'COMPLETED' | 'BLOCKED' | 'FAILED';
  report: ConsistencyReport | null;
  invokedSkills: InvokedSkillRecord[];
  blockedReasons: string[];
  blockedReasonText: string;
  planRationale: string;
  /** 恒为 true：检查模式不写作品、不建提案、不产生版本快照。 */
  readOnly: true;
}

/**
 * P1 独立检查模式：只读，不生成修订提示词。
 * - 走同一套调度器与技能运行时，只是任务类型换成 shot_check；
 * - 不调用 savePendingProposal，不触发 apply，因此不可能产生作品写入或版本快照。
 */
export async function checkShotConsistency(activeRoot: string, params: ShotCheckParams): Promise<ShotCheckResult> {
  const { itemId, shotKey, requestText, checkTarget } = params;
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  const shot = findShot(item, shotKey);
  if (!shot) throw new Error('未找到要检查的镜头');

  const shotIndex = item.shots.findIndex((s) => (s.clipId || s.shotId) === shotKey);
  const neighbors = [item.shots[shotIndex - 1], item.shots[shotIndex + 1]].filter(Boolean);

  const workContext = {
    title: item.title,
    corePremise: item.creativeBrief?.corePremise ?? '',
    protagonistAndCast: item.creativeBrief?.protagonistAndCast ?? '',
    settingBackground: item.creativeBrief?.settingBackground ?? '',
    coreConflict: item.creativeBrief?.coreConflict ?? '',
    visualStyle: item.creativeBrief?.visualStyle ?? item.styleTag,
  };

  const run = await runDirectorTask(
    {
      taskId: `shot-check-${itemId}-${shotKey}-${Date.now()}`,
      itemId,
      taskType: 'shot_check',
      intent: requestText,
      constraints: ['check_only'],
      inputs: {
        activeRoot,
        shotKey,
        requestText,
        checkTarget: checkTarget === 'dynamic' ? 'dynamic' : 'static',
        shot: JSON.parse(JSON.stringify(shot)),
        neighbors: JSON.parse(JSON.stringify(neighbors)),
        workContext,
      },
    },
    {},
  );

  const invokedSkills: InvokedSkillRecord[] = run.steps.map((s) => ({
    skillId: s.skillId,
    status: s.result.status,
    reason: s.result.reason,
    selectionReason: s.selectionReason,
  }));
  const step = run.steps.find((s) => s.skillId === CONSISTENCY_CHECK_SKILL_ID);
  const report = (run.outputs[CONSISTENCY_CHECK_SKILL_ID] as ConsistencyReport | undefined) ?? null;

  const status: ShotCheckResult['status'] = report
    ? 'COMPLETED'
    : run.finalStatus === 'FAILED'
      ? 'FAILED'
      : 'BLOCKED';

  const failureReason = invokedSkills
    .filter((s) => s.status !== 'SUCCEEDED')
    .map((s) => s.reason)
    .find(Boolean);

  return {
    status,
    report,
    invokedSkills,
    blockedReasons: run.blockedReasons,
    blockedReasonText: failureReason || '检查未能完成，请稍后再试。',
    planRationale: run.plan.rationale,
    readOnly: true,
  };
}

export interface ShotDirectorApplyParams {
  itemId: string;
  shotKey: string;
  target: PromptTarget;
  proposalId: string;
}

/**
 * 人工确认后应用修订：
 * - 必须凭提案记录核验作品/镜头/目标/状态/原始指纹；
 * - 先申领应用权（原子占位 applying）再写入，避免并发重复应用；
 * - 只改目标提示词字段，另一类提示词原样保留；
 * - 复用既有版本快照机制。
 */
export function applyShotRevision(activeRoot: string, params: ShotDirectorApplyParams) {
  const { itemId, shotKey, target, proposalId } = params;

  // 进程内互斥标记：同一提案不可被第二个请求同时进入临界区。
  // 边界：仅单进程有效；多进程部署需另行文件锁/乐观锁，详见 local-proposal-store 注释。
  if (isProposalInFlight(proposalId)) {
    throw new LocalProposalError('ALREADY_APPLIED', '该提案正在处理中，请勿重复提交');
  }
  markProposalInFlight(proposalId);

  try {
    // 崩溃恢复前置对账：若记录卡在 applying（进程曾在占位后退出），先对照磁盘证据判定写入是否落地。
    const preflight = loadProposal(activeRoot, proposalId);
    if (preflight.status === 'needs_recovery') {
      throw new LocalProposalError('NEEDS_RECOVERY', '该提案处于待人工恢复状态，不能再次应用');
    }
    if (preflight.status === 'applying') {
      const action = reconcileApplyingProposal(activeRoot, preflight);
      if (action === 'needs_recovery') {
        throw new LocalProposalError('NEEDS_RECOVERY', '提案在中断后与当前作品/快照状态不一致，需人工核查');
      }
      if (action === 'applied') {
        throw new LocalProposalError('ALREADY_APPLIED', '该提案已应用，请勿重复提交');
      }
      // action === 'pending'：写入未落地，已回滚，继续正常申领。
    }

    // 申领前记录快照文件数基线，供崩溃恢复对账判断是否新增了 AI 快照。
    const baselineSnapshotCount = createReverseStorageAdapter(activeRoot).listSnapshotFiles(itemId).length;
    // 先申领应用权并原子落盘为 applying，再做归属/指纹校验与作品写入。
    // 这样并发的第二个请求读到的是非 pending 状态，会在占位阶段被拒绝。
    const proposal = claimProposalForApply(activeRoot, proposalId, baselineSnapshotCount);

    // 写入前校验失败：回滚占位到 pending，避免提案被永久卡死。
    const failBeforeWrite = (err: unknown): never => {
      const reason = err instanceof Error ? err.message : '应用前校验失败';
      rollbackClaimToPending(activeRoot, proposalId, reason);
      throw err;
    };

    // 归属校验：提案必须属于请求的作品、镜头与提示词类型。
    if (proposal.itemId !== itemId) {
      return failBeforeWrite(new LocalProposalError('ITEM_MISMATCH', '提案与当前作品不一致，拒绝应用'));
    }
    if (proposal.shotKey !== shotKey) {
      return failBeforeWrite(new LocalProposalError('SHOT_MISMATCH', '提案与当前镜头不一致，拒绝应用'));
    }
    if (proposal.target !== target) {
      return failBeforeWrite(new LocalProposalError('TARGET_MISMATCH', '提案与提示词类型不一致，拒绝应用'));
    }

    const item = getReverseItem(activeRoot, itemId);
    if (!item) return failBeforeWrite(new Error('未找到对应的爆款反推档案'));
    const shot = findShot(item, shotKey);
    if (!shot) return failBeforeWrite(new Error('未找到要修改的镜头'));

    // 过期检测：提案生成后原文若已被改动，拒绝覆盖新内容。
    const currentFingerprint = fingerprintPrompt(targetPromptOf(shot, target));
    if (currentFingerprint !== proposal.originalFingerprint) {
      return failBeforeWrite(
        new LocalProposalError('STALE_PROPOSAL', '原提示词已在提案生成后被修改，提案已过期，请重新生成建议'),
      );
    }

    // P0 硬拦截：后端越权校验未通过的提案禁止落盘（不依赖模型自觉，也不允许客户端绕过）。
    // 历史/种子提案没有 boundary 字段，保持原有放行语义。
    const boundary = proposal.boundary;
    if (boundary && boundary.status !== 'OK') {
      const detail =
        boundary.violations
          .map((v) => v.reason)
          .filter(Boolean)
          .slice(0, 3)
          .join('；') || '提案改动了用户要求保留的内容';
      if (boundary.status === 'FAIL') {
        return failBeforeWrite(
          new LocalProposalError('BOUNDARY_VIOLATION', `提案超出用户授权范围，已拦截：${detail}`),
        );
      }
      return failBeforeWrite(
        new LocalProposalError('BOUNDARY_REVIEW_REQUIRED', `提案存在越权风险，未获人工确认前不能应用：${detail}`),
      );
    }

    const shotIndex = item.shots.findIndex((s) => (s.clipId || s.shotId) === shotKey);

    // 字段隔离：静态只写 imagePrompt；动态只写 videoPrompt + copyReadyPrompt；
    // 另一类提示词与其他镜头字段原样保留（补丁合并以 `||` 回退原值）。
    const patch =
      target === 'static'
        ? {
            clipId: shot.clipId,
            shotId: shot.shotId,
            shotIndex: shotIndex + 1,
            imagePrompt: proposal.proposal.revisedPrompt,
            copyReadyPrompt: shot.copyReadyPrompt ?? '',
            videoPrompt: shot.videoPrompt,
          }
        : {
            clipId: shot.clipId,
            shotId: shot.shotId,
            shotIndex: shotIndex + 1,
            videoPrompt: proposal.proposal.revisedPrompt,
            copyReadyPrompt: proposal.proposal.revisedPrompt,
            imagePrompt: shot.imagePrompt,
          };

    const result = applyUpdatedShotsToReverseItem(activeRoot, itemId, [patch], {
      summary: `局部 AI 导演修订 ${shotKey} 的${target === 'static' ? '静态提示词' : '动态提示词'}`,
    });

    // 作品与快照已持久化，记录事务阶段后再落账 applied。
    markProposalPhaseWritten(activeRoot, proposalId);

    markProposalApplied(activeRoot, proposalId, {
      appliedShotIds: result.appliedShotIds,
      skippedConfirmedShotIds: result.skippedConfirmedShotIds,
    });

    return result;
  } finally {
    releaseProposalInFlight(proposalId);
  }
}
