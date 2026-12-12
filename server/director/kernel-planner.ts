/**
 * AI 导演 · DirectorKernel 动态规划与重规划决策引擎（V2 阶段 A1）。
 *
 * 定位与职责边界：
 * - 本模块属于 DirectorKernel 的决策大脑（0 模型调用、纯确定性策略）；
 * - 负责解析用户创作目标、识别输入类型与已有工件状态、真实评估 SkillManifest 的
 *   capabilities / applicableConditions / evidenceRequirements / failurePolicy；
 * - 剔除已经 FRESH 且未受影响的工件（并把缓存输出预装为只读上游）；
 * - 生成最小可执行 DAG（S1–S5 是按需能力模块，绝非固定五步流水线）；
 * - 为 Dispatcher 提供 onStepComplete 动态重规划策略（重试 / 降级替代 / 阻塞待确认 / 跳过 / 终止）。
 *
 * 纪律：
 * - 不直接引用 ./skills/* 实现（通过 SkillRegistry 发现，保持 K-02 无循环依赖）；
 * - 不执行业务 LLM 推理；不伪造缺失证据的成功结果。
 */

import type { SkillRegistry } from './skill-registry.ts';
import { MAX_REPLAN_COUNT, MAX_STEP_RETRIES, sortPlanSteps, type DispatcherStepState, type ReplanDecision } from './dispatcher.ts';
import type {
  DirectorPlan,
  PlanStep,
  SkillManifest,
  SkillResult,
  SkippedPlanStep,
} from './skill-types.ts';
import type { UnifiedAmbiguityItem, UnifiedStoryFactsEnvelope } from './facts-envelope.ts';

export type DirectorGoalType =
  | 'UNDERSTAND_STORY'
  | 'ANALYZE_EMOTION'
  | 'DESIGN_PERFORMANCE'
  | 'ALLOCATE_DURATION'
  | 'COMPILE_VIDEO_PROMPT'
  | 'EDIT_DIALOGUE'
  | 'UPDATE_CHARACTER_RELATION'
  | 'REVERSE_FULL_ANALYSIS'
  | 'CUSTOM';

export type DirectorInputType = 'original_script' | 'reverse_analysis' | 'reverse_video' | 'hybrid';

export interface ArtifactStateEntry {
  /** 工件对应的技能 ID（与 capability 至少填其一）。 */
  skillId?: string;
  /** 工件对应的能力标签。 */
  capability?: string;
  /** 局部作用域（如 'SCN_01', 'SCN_02'）；缺省表示全片级工件。 */
  scopeKey?: string;
  status: 'FRESH' | 'STALE' | 'MISSING';
  /** FRESH 工件缓存输出（被规划器剔除重算后作为只读上游透传给下游）。 */
  output?: unknown;
  hash?: string;
}

export interface DirectorGoalSpec {
  taskId?: string;
  goalType: DirectorGoalType;
  intent: string;
  inputType: DirectorInputType;
  /** 目标所需能力（CUSTOM 必填；其他目标类型可用来追加扩展能力）。 */
  requiredCapabilities?: string[];
  /** 受本次变更影响的局部范围（如 ['SCN_02']）；未命中的 FRESH 范围将被跳过不重算。 */
  affectedScopes?: string[];
  /** 已有工件缓存与新鲜度状态。 */
  existingArtifacts?: ArtifactStateEntry[];
  /** 当前素材/环境真实具备的证据标识（如 ['script_text', 'video_frames']；缺 'audio_track' 时阻断音频技能）。 */
  availableEvidence?: string[];
  /** 供 applicableConditions 评估的上下文事实（如 { hasAudio: false, hasVideo: true, inputType: 'original_script' }）。 */
  contextFacts?: Record<string, unknown>;
  /** 透传给技能的业务输入。 */
  inputs?: Record<string, unknown>;
  /** 附加约束标签。 */
  constraints?: string[];
  /** 重规划上限（自动钳位到 <= 5）。 */
  maxReplanCount?: number;
  /** V2 阶段 A2：已适配并经过用户确认账本投影的统一事实信封。 */
  factsEnvelope?: UnifiedStoryFactsEnvelope;
  /** V2 阶段 A2：阻断当前目标的未确认核心剧情歧义。 */
  blockingAmbiguities?: UnifiedAmbiguityItem[];
  /** V2 阶段 A2：不影响当前目标的暂存次要歧义。 */
  deferredAmbiguities?: UnifiedAmbiguityItem[];
}

export interface ManifestEligibility {
  eligible: boolean;
  missingEvidence: string[];
  unmetConditions: string[];
  reason: string;
}

export interface GoalPlanOutput {
  plan: DirectorPlan;
  initialOutputs: Record<string, unknown>;
  resolvedCapabilities: string[];
  blockedCapabilities: string[];
  maxReplanCount: number;
}

/** 各类创作目标到最小必需能力的映射（绝不机械绑定全量 S1–S5）。 */
const GOAL_TO_CAPABILITIES: Record<Exclude<DirectorGoalType, 'CUSTOM'>, string[]> = {
  UNDERSTAND_STORY: ['story.facts_adapt', 'story.understanding'],
  ANALYZE_EMOTION: ['story.emotion_arc'],
  DESIGN_PERFORMANCE: ['director.performance_design'],
  ALLOCATE_DURATION: ['director.duration_allocation'],
  COMPILE_VIDEO_PROMPT: ['director.video_prompt_compile'],
  EDIT_DIALOGUE: ['director.dialogue_edit'],
  UPDATE_CHARACTER_RELATION: ['story.understanding', 'story.emotion_arc', 'director.performance_design'],
  REVERSE_FULL_ANALYSIS: ['reverse.full_analysis'],
};

const NON_RETRYABLE_ERROR_CODES = new Set([
  'INPUT_MISSING',
  'SKILL_DISABLED',
  'NOT_IMPLEMENTED',
  'NOT_FOUND',
  'INVALID_CONTEXT',
  'CROSS_WORK_CONTEXT',
]);

/** 证据同义归一化：兼容结构化英文键与 P0-C 中文证据声明。 */
function normalizeEvidenceToken(raw: string): string {
  const s = raw.trim().toLowerCase();
  if (/^(audio|audio_track|sound|音轨|音频|有效音轨|音频轨)/.test(s) || s.includes('音轨') || s.includes('audio')) {
    return 'audio_track';
  }
  if (/^(video|video_file|原视频|视频文件|真实视频)/.test(s) || s.includes('原视频') || s.includes('video_file')) {
    return 'video_file';
  }
  if (/^(script|script_text|原始剧本|剧本原文)/.test(s) || s.includes('剧本')) {
    return 'script_text';
  }
  if (/^(frames|keyframes|video_frames|关键帧|抽帧)/.test(s) || s.includes('关键帧') || s.includes('frames')) {
    return 'video_frames';
  }
  if (/^(shot_structure|shots|镜头结构|镜头边界)/.test(s) || s.includes('镜头结构')) {
    return 'shot_structure';
  }
  return s;
}

/** 解析目标对应的最小必需能力清单（供 Kernel 歧义门禁与规划器共享，避免漂移）。 */
export function resolveGoalCapabilities(goal: DirectorGoalSpec): string[] {
  const resolvedCapabilities: string[] = [];
  const baseCaps =
    goal.goalType === 'CUSTOM'
      ? [...(goal.requiredCapabilities ?? [])]
      : goal.goalType === 'UNDERSTAND_STORY' && goal.factsEnvelope
        ? ['story.understanding', ...(goal.requiredCapabilities ?? [])]
        : [...GOAL_TO_CAPABILITIES[goal.goalType], ...(goal.requiredCapabilities ?? [])];
  for (const cap of baseCaps) {
    if (cap && !resolvedCapabilities.includes(cap)) resolvedCapabilities.push(cap);
  }
  return resolvedCapabilities;
}

function buildAvailableEvidenceSet(goal: DirectorGoalSpec): Set<string> | null {
  const hasExplicitEvidence = Array.isArray(goal.availableEvidence);
  const env = goal.factsEnvelope;
  const facts: Record<string, unknown> = {
    ...(env
      ? {
          hasAudio: env.timeline.hasAudio,
          hasVideo: env.timeline.hasVideo,
          hasScript:
            env.sourceSummary.primaryInputKind === 'original_script' ||
            env.sourceSummary.primaryInputKind === 'hybrid',
          hasFrames: env.timeline.shots.some((s) => Boolean(s.framePath)),
        }
      : {}),
    ...(goal.contextFacts ?? {}),
  };
  const hasFactFlags =
    'hasAudio' in facts || 'hasVideo' in facts || 'hasScript' in facts || 'hasFrames' in facts;

  if (!hasExplicitEvidence && !hasFactFlags && !env) {
    // 调用方未提供任何证据声明时，保持宽松兼容（只检查显式 false 事实）
    return null;
  }

  const set = new Set<string>();
  for (const item of goal.availableEvidence ?? []) {
    set.add(normalizeEvidenceToken(item));
    set.add(item.trim().toLowerCase());
  }
  if (env) {
    if (env.sourceSummary.primaryInputKind === 'original_script' || env.sourceSummary.primaryInputKind === 'hybrid') {
      set.add('script_text');
    }
    if (env.timeline.hasVideo) set.add('video_file');
    if (env.timeline.hasAudio) set.add('audio_track');
    if (env.timeline.shots.length > 0) set.add('shot_structure');
    if (env.timeline.shots.some((s) => Boolean(s.framePath))) set.add('video_frames');
  }
  if (facts.hasAudio === true) set.add('audio_track');
  if (facts.hasVideo === true) set.add('video_file');
  if (facts.hasScript === true || goal.inputType === 'original_script') set.add('script_text');
  if (facts.hasFrames === true) set.add('video_frames');
  if (facts.hasAudio === false) set.delete('audio_track');
  if (facts.hasVideo === false) set.delete('video_file');
  return set;
}

/** 评估单条 applicableCondition（支持 key=val / key!=val / has:key / !key 及常见中英文条件）。 */
function evaluateCondition(cond: string, goal: DirectorGoalSpec, evidenceSet: Set<string> | null): boolean {
  const trimmed = cond.trim();
  if (!trimmed) return true;
  const facts: Record<string, unknown> = {
    inputType: goal.inputType,
    goalType: goal.goalType,
    ...(goal.contextFacts ?? {}),
  };

  // 1. 显式 key!=value
  const neq = trimmed.match(/^([a-zA-Z0-9_.-]+)\s*!=\s*(.+)$/);
  if (neq) {
    const [, key, expected] = neq;
    return String(facts[key] ?? '') !== expected.trim();
  }
  // 2. 显式 key=value
  const eq = trimmed.match(/^([a-zA-Z0-9_.-]+)\s*=\s*(.+)$/);
  if (eq) {
    const [, key, expected] = eq;
    const actual = facts[key];
    if (typeof actual === 'boolean') return String(actual) === expected.trim().toLowerCase();
    return String(actual ?? '') === expected.trim();
  }
  // 3. has:<key> / !<key>
  if (trimmed.startsWith('has:')) {
    const key = trimmed.slice(4).trim();
    return Boolean(facts[key]) || Boolean(evidenceSet?.has(normalizeEvidenceToken(key)));
  }
  if (trimmed.startsWith('!')) {
    const key = trimmed.slice(1).trim();
    return !facts[key];
  }
  // 4. 中文/自然语言音频或视频条件硬判定
  if (/音轨|音频|audio/i.test(trimmed) && facts.hasAudio === false) {
    return false;
  }
  if (/原视频|视频文件|video_file/i.test(trimmed) && facts.hasVideo === false) {
    return false;
  }
  if (/原始剧本|仅剧本/i.test(trimmed) && goal.inputType !== 'original_script' && goal.inputType !== 'hybrid') {
    return false;
  }
  return true;
}

/**
 * 真实评估 SkillManifest 的 applicableConditions 与 evidenceRequirements。
 * 缺必要证据或条件不满足时返回 eligible=false，绝不放行假跑。
 */
export function evaluateManifestEligibility(
  manifest: SkillManifest,
  goal: DirectorGoalSpec,
  alreadyProducedKeys: Set<string> = new Set(),
): ManifestEligibility {
  if (manifest.status === 'disabled' || manifest.enabled === false) {
    return {
      eligible: false,
      missingEvidence: [],
      unmetConditions: ['status=active'],
      reason: `技能已停用（${typeof manifest.metadata?.blockedBy === 'string' ? manifest.metadata.blockedBy : 'disabled'}）`,
    };
  }
  if (!manifest.handler) {
    return {
      eligible: false,
      missingEvidence: [],
      unmetConditions: ['handler_implemented'],
      reason: '技能为只读资料，无可执行处理器',
    };
  }

  const evidenceSet = buildAvailableEvidenceSet(goal);
  const env = goal.factsEnvelope;
  const facts: Record<string, unknown> = {
    ...(env
      ? {
          hasAudio: env.timeline.hasAudio,
          hasVideo: env.timeline.hasVideo,
          hasScript:
            env.sourceSummary.primaryInputKind === 'original_script' ||
            env.sourceSummary.primaryInputKind === 'hybrid',
        }
      : {}),
    ...(goal.contextFacts ?? {}),
  };
  const missingEvidence: string[] = [];

  for (const req of manifest.evidenceRequirements ?? []) {
    const norm = normalizeEvidenceToken(req);
    const rawLower = req.trim().toLowerCase();
    // 上游步骤或已有工件将产出的证据不视为前置缺失
    if (alreadyProducedKeys.has(norm) || alreadyProducedKeys.has(rawLower)) continue;

    // 显式否定事实硬阻断（如 hasAudio=false 必拦音轨依赖技能）
    if (norm === 'audio_track' && facts.hasAudio === false) {
      missingEvidence.push(req);
      continue;
    }
    if (norm === 'video_file' && facts.hasVideo === false) {
      missingEvidence.push(req);
      continue;
    }
    if (evidenceSet !== null && !evidenceSet.has(norm) && !evidenceSet.has(rawLower)) {
      missingEvidence.push(req);
    }
  }

  const unmetConditions: string[] = [];
  for (const cond of manifest.applicableConditions ?? []) {
    if (!evaluateCondition(cond, goal, evidenceSet)) {
      unmetConditions.push(cond);
    }
  }

  if (missingEvidence.length > 0 || unmetConditions.length > 0) {
    const parts: string[] = [];
    if (missingEvidence.length > 0) parts.push(`缺少必要证据：${missingEvidence.join('、')}`);
    if (unmetConditions.length > 0) parts.push(`不满足适用条件：${unmetConditions.join('、')}`);
    return {
      eligible: false,
      missingEvidence,
      unmetConditions,
      reason: parts.join('；'),
    };
  }

  return { eligible: true, missingEvidence: [], unmetConditions: [], reason: '满足全部适用条件与证据要求' };
}

function findMatchingManifests(registry: SkillRegistry, capability: string): SkillManifest[] {
  const byCap = registry.listByCapability(capability);
  if (byCap.length > 0) return byCap;
  // 回退按 tags 兼容既有未填 capabilities 的技能
  return registry.matchByTags([capability]).filter((m) => m.zone === 'executable' && Boolean(m.handler));
}

function matchArtifactsForSkill(manifest: SkillManifest, artifacts: ArtifactStateEntry[]): ArtifactStateEntry[] {
  const caps = new Set((manifest.capabilities ?? []).map((c) => c.toLowerCase()));
  return artifacts.filter((a) => {
    if (a.skillId && a.skillId === manifest.skillId) return true;
    if (a.capability && caps.has(a.capability.toLowerCase())) return true;
    return false;
  });
}

/**
 * 检查某技能的既有工件是否已全部 FRESH（无需重算），
 * 以及在局部变更（affectedScopes）下需要重算哪些 scope、保留哪些 FRESH scope。
 */
function inspectArtifactFreshness(
  manifest: SkillManifest,
  goal: DirectorGoalSpec,
): {
  canSkipEntirely: boolean;
  cachedOutput?: unknown;
  targetScopes?: string[];
  preservedFreshScopes?: string[];
  reason?: string;
} {
  const artifacts = goal.existingArtifacts ?? [];
  if (artifacts.length === 0) return { canSkipEntirely: false };

  const matched = matchArtifactsForSkill(manifest, artifacts);
  if (matched.length === 0) return { canSkipEntirely: false };

  const affected = goal.affectedScopes && goal.affectedScopes.length > 0 ? new Set(goal.affectedScopes) : null;

  // 情况 1：存在全片级工件（无 scopeKey）
  const wholeArtifacts = matched.filter((a) => !a.scopeKey);
  if (!affected && wholeArtifacts.length > 0) {
    const allFresh = wholeArtifacts.every((a) => a.status === 'FRESH');
    if (allFresh) {
      return {
        canSkipEntirely: true,
        cachedOutput: wholeArtifacts[0].output,
        reason: `已有工件状态为 FRESH（未受影响），跳过重算并复用缓存输出`,
      };
    }
    return { canSkipEntirely: false };
  }

  // 情况 2：存在分场/分镜作用域工件（如 SCN_01=FRESH, SCN_02=STALE）
  const scopedArtifacts = matched.filter((a) => Boolean(a.scopeKey));
  if (scopedArtifacts.length > 0) {
    const preservedFreshScopes = scopedArtifacts
      .filter((a) => a.status === 'FRESH' && (!affected || !affected.has(a.scopeKey!)))
      .map((a) => a.scopeKey!);
    const staleScopes = scopedArtifacts
      .filter((a) => a.status !== 'FRESH' || (affected && affected.has(a.scopeKey!)))
      .map((a) => a.scopeKey!);

    // 若指定了 affectedScopes，补充尚未存在于 artifacts 中的受影响 scope
    if (affected) {
      for (const sc of affected) {
        if (!staleScopes.includes(sc)) staleScopes.push(sc);
      }
    }

    if (staleScopes.length === 0 && preservedFreshScopes.length > 0) {
      const mergedOutput: Record<string, unknown> = {};
      for (const a of scopedArtifacts) {
        if (a.scopeKey) mergedOutput[a.scopeKey] = a.output;
      }
      return {
        canSkipEntirely: true,
        cachedOutput: mergedOutput,
        preservedFreshScopes,
        reason: `全部作用域（${preservedFreshScopes.join('、')}）均为 FRESH，跳过重算`,
      };
    }

    return {
      canSkipEntirely: false,
      targetScopes: staleScopes,
      preservedFreshScopes,
    };
  }

  // 情况 3：指定了 affectedScopes 且全片工件已被标记 FRESH（如未受影响的只读上游 S1）
  if (affected && wholeArtifacts.length > 0 && wholeArtifacts.every((a) => a.status === 'FRESH')) {
    return {
      canSkipEntirely: true,
      cachedOutput: wholeArtifacts[0].output,
      reason: `上游工件已为 FRESH（仅局部范围 ${[...affected].join('、')} 变更），跳过上游重算`,
    };
  }

  return { canSkipEntirely: false };
}

/**
 * DirectorKernel 核心动态规划器：
 * 解析目标 → 能力检索 → 依赖展开 → 评估适用条件与证据 → 剔除 FRESH 工件 → 输出最小执行 DAG。
 */
export function planGoal(
  goal: DirectorGoalSpec,
  registry: SkillRegistry,
): GoalPlanOutput {
  const resolvedCapabilities = resolveGoalCapabilities(goal);

  const skippedSteps: SkippedPlanStep[] = [];
  const initialOutputs: Record<string, unknown> = {};
  const blockedCapabilities: string[] = [];
  const directHits = new Map<string, string>(); // skillId -> matched capability
  const blockingAmbiguities = (goal.blockingAmbiguities ?? []).filter(
    (a) => a.severity === 'CORE' && a.status === 'OPEN',
  );

  // 1. 按目标能力匹配候选项（先检查是否被未确认的核心剧情歧义阻断）
  for (const cap of resolvedCapabilities) {
    const hitAmbiguities = blockingAmbiguities.filter(
      (a) =>
        a.blockingCapabilities.length === 0 ||
        a.blockingCapabilities.some((c) => c.toLowerCase() === cap.toLowerCase()),
    );
    const candidates = findMatchingManifests(registry, cap);

    if (hitAmbiguities.length > 0) {
      const targetId = candidates[0]?.skillId ?? `capability:${cap}`;
      blockedCapabilities.push(cap);
      skippedSteps.push({
        skillId: targetId,
        status: 'BLOCKED',
        reason: `存在未确认的核心剧情歧义（${hitAmbiguities.map((a) => `${a.ambiguityId}:${a.question}`).join('；')}），拒绝猜测执行`,
        unmetConditions: hitAmbiguities.map((a) => `core_ambiguity_confirmed:${a.ambiguityId}`),
      });
      continue;
    }

    if (candidates.length === 0) {
      blockedCapabilities.push(cap);
      skippedSteps.push({
        skillId: `capability:${cap}`,
        status: 'BLOCKED',
        reason: `注册表中无可用可执行技能满足能力「${cap}」`,
      });
      continue;
    }
    // 优先选择满足前置条件与证据要求的候选技能
    let chosen: SkillManifest | null = null;
    let lastEligibility: ManifestEligibility | null = null;
    for (const cand of candidates) {
      const elig = evaluateManifestEligibility(cand, goal);
      if (elig.eligible) {
        chosen = cand;
        break;
      }
      lastEligibility = elig;
    }
    if (chosen) {
      directHits.set(chosen.skillId, cap);
    } else {
      const primary = candidates[0];
      blockedCapabilities.push(cap);
      skippedSteps.push({
        skillId: primary.skillId,
        status: 'BLOCKED',
        reason: lastEligibility?.reason || `能力「${cap}」前置条件不满足`,
        missingEvidence: lastEligibility?.missingEvidence,
        unmetConditions: lastEligibility?.unmetConditions,
      });
    }
  }

  // 2. 递归展开 dependsOn（只展开必需依赖，不把无关下游拉进来）
  const selectedIds = new Set<string>(directHits.keys());
  const depSourceMap = new Map<string, Set<string>>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const id of [...selectedIds]) {
      const m = registry.get(id);
      if (!m) continue;
      for (const dep of m.dependsOn) {
        if (!depSourceMap.has(dep)) depSourceMap.set(dep, new Set());
        depSourceMap.get(dep)!.add(id);
        if (!selectedIds.has(dep)) {
          selectedIds.add(dep);
          grew = true;
        }
      }
    }
  }

  // 3. 收集上游会产出的输出键（用于判断依赖证据是否将由上游生成）
  const producedKeys = new Set<string>();
  for (const id of selectedIds) {
    const m = registry.get(id);
    if (!m) continue;
    for (const outKey of Object.keys(m.outputs ?? {})) {
      producedKeys.add(outKey.toLowerCase());
      producedKeys.add(normalizeEvidenceToken(outKey));
    }
  }

  // 4. 逐项评估 FRESH 缓存剔除 + 前置条件/证据门禁
  const runnableSteps: PlanStep[] = [];
  const blockedIds = new Set<string>(skippedSteps.filter((s) => s.status === 'BLOCKED').map((s) => s.skillId));
  const freshSkippedIds = new Set<string>();

  for (const id of selectedIds) {
    const m = registry.get(id);
    if (!m) {
      blockedIds.add(id);
      skippedSteps.push({
        skillId: id,
        status: 'BLOCKED',
        reason: `依赖技能 ${id} 未在注册表中注册`,
      });
      continue;
    }

    // 4a. FRESH 工件剔除（不重复执行已新鲜的工件，并将缓存作为只读上游）
    const freshness = inspectArtifactFreshness(m, goal);
    if (freshness.canSkipEntirely) {
      freshSkippedIds.add(id);
      initialOutputs[id] = freshness.cachedOutput ?? { cached: true, status: 'FRESH' };
      skippedSteps.push({
        skillId: id,
        status: 'SKIPPED',
        reason: freshness.reason || '已有 FRESH 工件，跳过执行',
        artifactStatus: 'FRESH',
      });
      continue;
    }

    // 4b. 前置证据与适用条件预检（缺音轨等绝不放行假成功）
    const elig = evaluateManifestEligibility(m, goal, producedKeys);
    if (!elig.eligible) {
      blockedIds.add(id);
      skippedSteps.push({
        skillId: id,
        status: 'BLOCKED',
        reason: elig.reason,
        missingEvidence: elig.missingEvidence,
        unmetConditions: elig.unmetConditions,
      });
      continue;
    }

    const matchedCap = directHits.get(id);
    const parentDeps = depSourceMap.get(id);
    const scopeNote =
      freshness.targetScopes && freshness.targetScopes.length > 0
        ? `（仅重算受影响范围：${freshness.targetScopes.join('、')}；保留 FRESH：${(freshness.preservedFreshScopes ?? []).join('、') || '无'}）`
        : '';

    const reason = matchedCap
      ? `目标「${goal.goalType}」命中能力「${matchedCap}」${scopeNote}`
      : `必需前置依赖（供 ${[...(parentDeps ?? [])].join('、')} 使用）${scopeNote}`;

    const stepInputs: Record<string, unknown> | undefined =
      freshness.targetScopes || freshness.preservedFreshScopes
        ? {
            ...(freshness.targetScopes ? { targetScopes: freshness.targetScopes } : {}),
            ...(freshness.preservedFreshScopes ? { preservedFreshScopes: freshness.preservedFreshScopes } : {}),
          }
        : undefined;

    runnableSteps.push({
      skillId: id,
      reason,
      // 若上游依赖已因 FRESH 被剔除（其输出已写入 initialOutputs），不再阻塞本步骤
      dependsOn: m.dependsOn.filter((d) => !freshSkippedIds.has(d)),
      ...(m.consumes?.length ? { consumes: m.consumes.filter((d) => selectedIds.has(d) && !freshSkippedIds.has(d)) } : {}),
      ...(stepInputs ? { stepInputs } : {}),
    });
  }

  // 5. 二次清理：若某步骤依赖已被规划期阻断的技能，也将其标为 BLOCKED，避免无意义入队
  const finalRunnable: PlanStep[] = [];
  let changed = true;
  let candidates = runnableSteps;
  while (changed) {
    changed = false;
    const next: PlanStep[] = [];
    for (const s of candidates) {
      const hitBlocked = s.dependsOn.filter((d) => blockedIds.has(d));
      if (hitBlocked.length > 0) {
        blockedIds.add(s.skillId);
        skippedSteps.push({
          skillId: s.skillId,
          status: 'BLOCKED',
          reason: `前置依赖 ${hitBlocked.join('、')} 缺少必要证据/条件不满足，连带阻断`,
        });
        changed = true;
      } else {
        next.push(s);
      }
    }
    candidates = next;
  }
  finalRunnable.push(...sortPlanSteps(candidates));

  const maxReplanCount = Math.min(
    Math.max(0, goal.maxReplanCount ?? MAX_REPLAN_COUNT),
    MAX_REPLAN_COUNT,
  );

  const rationale = [
    `目标类型「${goal.goalType}」（输入：${goal.inputType}），意图：${goal.intent}`,
    `解析必需能力 ${resolvedCapabilities.length} 项（${resolvedCapabilities.join('、') || '无'}）`,
    `生成最小执行 DAG 共 ${finalRunnable.length} 步（${finalRunnable.map((s) => s.skillId).join(' -> ') || '空'}）`,
    skippedSteps.length > 0
      ? `规划期跳过/阻断 ${skippedSteps.length} 项（${skippedSteps.map((s) => `${s.skillId}:${s.status}`).join('、')}）`
      : '无规划期跳过项',
  ].join('；');

  return {
    plan: {
      rationale,
      goalSummary: `${goal.goalType}:${goal.intent}`,
      steps: finalRunnable,
      skippedSteps,
    },
    initialOutputs,
    resolvedCapabilities,
    blockedCapabilities,
    maxReplanCount,
  };
}

/** 收集剩余待执行队列中，直接或间接依赖 failedSkillId 的所有技能 ID。 */
function collectTransitiveDependents(pending: PlanStep[], failedSkillId: string): string[] {
  const affected = new Set<string>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const step of pending) {
      if (affected.has(step.skillId)) continue;
      if (step.dependsOn.includes(failedSkillId) || step.dependsOn.some((d) => affected.has(d))) {
        affected.add(step.skillId);
        grew = true;
      }
    }
  }
  return [...affected];
}

/**
 * 创建 Kernel 默认动态重规划器（交给 Dispatcher.onStepComplete 调用）：
 * - SUCCEEDED：继续执行；
 * - NEEDS_REVIEW：立即阻断所有相关下游，等待人工确认；
 * - INSUFFICIENT_EVIDENCE：按 failurePolicy 寻找可用降级替代技能，否则阻断下游；
 * - FAILED：按 failurePolicy 依次判断有限重试（<=2）→ 降级替代 → 跳过/阻断或终止。
 */
export function createKernelReplanner(
  goal: DirectorGoalSpec,
  options?: {
    /** 允许调用方在默认策略之外附加自定义动态重规划决策（如动态扩展受波及场景）。 */
    customReplan?: (result: SkillResult, state: DispatcherStepState) => ReplanDecision | undefined;
  },
): (result: SkillResult, state: DispatcherStepState) => ReplanDecision | undefined {
  const attemptedFallbacks = new Set<string>();

  return (result: SkillResult, state: DispatcherStepState): ReplanDecision | undefined => {
    if (options?.customReplan) {
      const custom = options.customReplan(result, state);
      if (custom) return custom;
    }

    if (result.status === 'SUCCEEDED') {
      return undefined;
    }

    const manifest = state.registry.get(result.skillId);
    const policy = manifest?.failurePolicy;
    const dependents = collectTransitiveDependents(state.pendingSteps, result.skillId);

    // 1. NEEDS_REVIEW：阻塞全部相关下游，等待人工确认
    if (result.status === 'NEEDS_REVIEW') {
      if (dependents.length === 0) return undefined;
      return {
        skip: dependents,
        action: 'BLOCK_FOR_REVIEW',
        note: `${result.skillId} 返回 NEEDS_REVIEW（${result.reason}），阻断下游 ${dependents.join('、')} 等待用户确认`,
      };
    }

    // 2. FAILED：先判断是否允许有限重试
    if (result.status === 'FAILED') {
      const errorCode = result.error?.code ?? '';
      const allowedRetries = Math.min(Math.max(0, policy?.maxRetries ?? 0), MAX_STEP_RETRIES);
      if (!NON_RETRYABLE_ERROR_CODES.has(errorCode) && state.attemptCount <= allowedRetries) {
        return {
          retryCurrent: true,
          action: 'RETRY',
          note: `${result.skillId} 执行失败（${result.reason}），按 failurePolicy 发起有限重试（第 ${state.attemptCount}/${allowedRetries} 次）`,
        };
      }
    }

    // 3. FAILED 或 INSUFFICIENT_EVIDENCE：查找合法降级替代技能
    if (result.status === 'FAILED' || result.status === 'INSUFFICIENT_EVIDENCE') {
      const fallbackId = policy?.fallbackSkillId;
      const fallbackOn = policy?.fallbackOn ?? ['FAILED', 'INSUFFICIENT_EVIDENCE'];
      if (fallbackId && fallbackOn.includes(result.status) && !attemptedFallbacks.has(fallbackId)) {
        const fbManifest = state.registry.get(fallbackId);
        if (fbManifest) {
          const elig = evaluateManifestEligibility(fbManifest, goal);
          if (elig.eligible) {
            attemptedFallbacks.add(fallbackId);
            return {
              replace: [
                {
                  targetSkillId: result.skillId,
                  replacement: {
                    skillId: fbManifest.skillId,
                    reason: `降级替代 ${result.skillId}（原步骤 ${result.status}：${result.reason}）`,
                    dependsOn: fbManifest.dependsOn.filter((d) => !state.succeededSkillIds.includes(d) && d !== result.skillId),
                    stepInputs: state.currentStep.stepInputs,
                  },
                },
              ],
              action: 'REPLACE_FALLBACK',
              note: `${result.skillId} ${result.status}，按 failurePolicy 降级替代为 ${fbManifest.skillId}`,
            };
          }
        }
      }

      // 4. 无可用降级路径时，按 onFailure / allowSkipOnFailure 决定跳过下游或终止
      if (policy?.allowSkipOnFailure || policy?.onFailure === 'BLOCKED') {
        if (dependents.length === 0) return undefined;
        return {
          skip: dependents,
          action: 'SKIP_DOWNSTREAM',
          note: `${result.skillId} ${result.status} 且无可用降级，跳过依赖下游 ${dependents.join('、')}`,
        };
      }

      if (state.pendingSteps.length > 0 && policy?.onFailure === 'FAILED') {
        return {
          terminate: true,
          action: 'TERMINATE',
          note: `${result.skillId} 关键步骤失败且无可用降级，按 failurePolicy 终止剩余执行`,
        };
      }
    }

    return undefined;
  };
}
