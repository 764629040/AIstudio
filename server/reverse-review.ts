/**
 * 全局 AI 导演审片（只读分析，不触碰正式创作数据）。
 *
 * 权限边界（必须严格遵守）：
 * - 允许：分析、检查、判断、建议、标记问题、引用镜头、指出提示词位置。
 * - 禁止：修改静态/动态提示词、应用改稿、覆盖版本、解除锁定、删除素材、拦截生成。
 * - 审片结果独立落盘到作品目录下 `review_findings.json`，与 analysis.json / director_context.json 完全隔离。
 * - 仅读 item 内存与既有分析结果，不回写 item、不调用任何写正式数据的保存函数。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createReverseStorageAdapter } from './reverse-storage.ts';
import { getReverseItem } from './reverse-lab.ts';
import { callStudioTextAI } from './ai-channel.ts';
import type { ReverseLabItem, ReverseShotItem } from './reverse-lab.ts';

// ============================== 数据结构 ==============================

export type ReviewSeverity = 'notice' | 'warning' | 'critical';
export type ReviewCategory =
  | 'story_logic'
  | 'character'
  | 'emotion'
  | 'continuity'
  | 'scene'
  | 'prop'
  | 'shot_transition'
  | 'image_video_consistency'
  | 'generation_feasibility';
export type ReviewPromptType = 'image' | 'video' | 'both' | 'none';
export type ReviewConfidence = 'high' | 'medium' | 'low';
export type ReviewFindingStatus = 'open' | 'resolved_by_user' | 'ignored' | 'stale';

export interface ReviewFinding {
  findingId: string;
  reverseItemId: string;
  shotIds: string[];
  severity: ReviewSeverity;
  category: ReviewCategory;
  title: string;
  description: string;
  evidence: string;
  impact: string;
  suggestion: string;
  relatedPromptType: ReviewPromptType;
  confidence: ReviewConfidence;
  status: ReviewFindingStatus;
  sourceVersion: number;
  createdAt: string;
}

export interface ReviewSourceSnapshot {
  /** 当前作品提示词版本号 */
  promptVersionNumber: number;
  /** 原视频多模态分析快照（deepAnalysis）哈希 */
  analysisHash: string;
  /** 改编意图/创作简报（creativeBrief）哈希 */
  intentHash: string;
  /** 镜头清单与提示词整体哈希（仅含镜头文本，不含素材） */
  shotsHash: string;
  /** 静态图片提示词逐镜哈希表（shotKey -> hash） */
  imagePromptHashes: Record<string, string>;
  /** 动态视频提示词逐镜哈希表（shotKey -> hash） */
  videoPromptHashes: Record<string, string>;
}

export interface ReviewReport {
  itemId: string;
  itemTitle: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  checkedAt?: string;
  engine?: string;
  overallSummary: string;
  openCount: number;
  criticalCount: number;
  warningCount: number;
  noticeCount: number;
  sourceSnapshot: ReviewSourceSnapshot | null;
  findings: ReviewFinding[];
  /** 最近一次失败原因（仅用于状态展示，不落伪造结论） */
  lastError?: string;
}

const REVIEW_FILE = 'review_findings.json';

// ============================== 工具函数 ==============================

function sha1Hex(text: string): string {
  return crypto.createHash('sha1').update(text || '').digest('hex').slice(0, 16);
}

function normalize(text: unknown): string {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function shotKeyOf(s: ReverseShotItem): string {
  return s.clipId || s.shotId || '';
}

function reviewFilePath(activeRoot: string, itemId: string): string {
  const adapter = createReverseStorageAdapter(activeRoot);
  return path.join(adapter.getItemDir(itemId), REVIEW_FILE);
}

/** 读取某作品的审片结果；不存在或损坏时返回空报告骨架。 */
export function loadReviewReport(activeRoot: string, itemId: string): ReviewReport | null {
  const file = reviewFilePath(activeRoot, itemId);
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as ReviewReport;
      if (parsed && parsed.itemId === itemId) return parsed;
    }
  } catch {
    // 损坏 sidecar 不阻断主流程
  }
  return null;
}

function saveReviewReport(activeRoot: string, report: ReviewReport): void {
  const adapter = createReverseStorageAdapter(activeRoot);
  adapter.assertWriteAllowed();
  const dir = adapter.getItemDir(report.itemId);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `${REVIEW_FILE}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`);
  fs.writeFileSync(tmp, JSON.stringify(report, null, 2), 'utf8');
  fs.renameSync(tmp, path.join(dir, REVIEW_FILE));
}

// ============================== 版本与哈希 ==============================

function buildSourceSnapshot(item: ReverseLabItem): ReviewSourceSnapshot {
  const analysisHash = sha1Hex(
    JSON.stringify(item.deepAnalysis || {}) + JSON.stringify(item.directorGraph || {}),
  );
  const intentHash = sha1Hex(
    JSON.stringify({ brief: item.creativeBrief || {}, notes: item.userNotes || '' }),
  );
  const shotsDigest = (item.shots || [])
    .map((s) => `${shotKeyOf(s)}|${normalize(s.sceneDescription)}|${normalize(s.videoPrompt)}|${normalize(s.imagePrompt)}`)
    .join('||');
  const imagePromptHashes: Record<string, string> = {};
  const videoPromptHashes: Record<string, string> = {};
  for (const s of item.shots || []) {
    imagePromptHashes[shotKeyOf(s)] = sha1Hex(normalize(s.imagePrompt || s.sceneDescription || ''));
    videoPromptHashes[shotKeyOf(s)] = sha1Hex(normalize(s.videoPrompt || ''));
  }
  return {
    promptVersionNumber: item.currentVersionNumber || 1,
    analysisHash,
    intentHash,
    shotsHash: sha1Hex(shotsDigest),
    imagePromptHashes,
    videoPromptHashes,
  };
}

/**
 * 对比当前镜头提示词与上次审片快照，找出受影响的镜头键。
 * - 静态图片提示词变化 -> 影响关联该镜的问题（含 image / both）。
 * - 仅动态视频提示词变化 -> 只影响 video / both 类问题，不使参考图判定逻辑失效（遵循现有参考图规则）。
 */
export function diffReviewSnapshot(
  item: ReverseLabItem,
  snapshot: ReviewSourceSnapshot | null,
): { changedImage: string[]; changedVideo: string[]; changedIntent: boolean; changedAnalysis: boolean } {
  const changedImage: string[] = [];
  const changedVideo: string[] = [];
  if (!snapshot) return { changedImage, changedVideo, changedIntent: false, changedAnalysis: false };
  for (const s of item.shots || []) {
    const key = shotKeyOf(s);
    const imgNow = sha1Hex(normalize(s.imagePrompt || s.sceneDescription || ''));
    const vidNow = sha1Hex(normalize(s.videoPrompt || ''));
    if (snapshot.imagePromptHashes?.[key] && snapshot.imagePromptHashes[key] !== imgNow) changedImage.push(key);
    if (snapshot.videoPromptHashes?.[key] && snapshot.videoPromptHashes[key] !== vidNow) changedVideo.push(key);
  }
  const intentHash = sha1Hex(JSON.stringify({ brief: item.creativeBrief || {}, notes: item.userNotes || '' }));
  const analysisHash = sha1Hex(
    JSON.stringify(item.deepAnalysis || {}) + JSON.stringify(item.directorGraph || {}),
  );
  return {
    changedImage,
    changedVideo,
    changedIntent: snapshot.intentHash !== intentHash,
    changedAnalysis: snapshot.analysisHash !== analysisHash,
  };
}

// ============================== 审片执行（只读） ==============================

const VALID_SEVERITY: ReviewSeverity[] = ['notice', 'warning', 'critical'];
const VALID_CATEGORY: ReviewCategory[] = [
  'story_logic',
  'character',
  'emotion',
  'continuity',
  'scene',
  'prop',
  'shot_transition',
  'image_video_consistency',
  'generation_feasibility',
];
const VALID_PROMPT_TYPE: ReviewPromptType[] = ['image', 'video', 'both', 'none'];
const VALID_CONFIDENCE: ReviewConfidence[] = ['high', 'medium', 'low'];

function buildContextSummary(item: ReverseLabItem): string {  const g = item.directorGraph;
  const story = g?.story;
  const chars = (g?.characters || [])
    .map((c) => `- ${c.name}（${c.role}）：外貌=${c.appearance}；年龄感=${c.ageFeel}；发型=${c.hairstyle}；服装=${c.costume}；动机=${c.motivation}`)
    .join('\n');
  const scenes = (g?.scenes || [])
    .map((sc) => `- ${sc.name}：${sc.timeAndEnvironment}；站位=${sc.characterPositions}；道具=${(sc.keyProps || []).join('、')}`)
    .join('\n');
  const shots = (item.shots || [])
    .map((s, i) => {
      const link = g?.shotLinks?.find((l) => l.clipId === shotKeyOf(s) || l.shotId === s.shotId);
      return `[${shotKeyOf(s)}] ${s.sceneDescription || ''}
- 人物/场景/道具：${s.characterAndSceneReq || ''}
- 静态首帧生图词：${s.imagePrompt || '（未单独填写，用画面描述）'}
- 动态视频词：${s.videoPrompt || ''}
- 台词：${s.dialogue || '无'}；音效：${s.audioAndSfx || ''}；衔接：${s.continuityNote || ''}
- 图谱理解：${link ? `景别=${link.shotSize}；动作=${link.characterActions}；视线=${link.eyeline}；衔接=${link.relationToPrevNext}` : '无图谱记录'}`;
    })
    .join('\n\n');

  const brief = item.creativeBrief
    ? `改编简报：${JSON.stringify(item.creativeBrief)}`
    : '无改编简报';
  const modifiedIds = item.aiModifiedShotIds || [];
  const confirmedIds = item.confirmedShotIds || [];
  const adapted = modifiedIds.length
    ? `AI 已改动镜头：${modifiedIds.join('、')}`
    : '无 AI 改动记录';
  const locked = confirmedIds.length
    ? `用户已锁定镜头：${confirmedIds.join('、')}`
    : '无锁定镜头';

  return [
    `【作品】${item.title}（版本 v${item.currentVersionNumber || 1}）`,
    brief,
    adapted,
    locked,
    '',
    '【原视频多模态理解（来自既有真实分析）】',
    story ? `前提：${story.premise}\n背景：${story.background}\n起因：${story.cause}\n发展：${story.development}\n冲突：${story.conflict}\n结果：${story.result}\n人物关系：${story.characterRelationsSummary}\n动机：${(story.characterMotivations || []).map((m) => `${m.characterName}=${m.motivation}`).join('；')}\n悬念反转：${story.suspenseAndTwists}\n情绪弧线：${story.emotionArc}\n开场钩子：${story.openingHookReason}\n结尾留存：${story.endingRetentionReason}` : '无图谱故事理解',
    '',
    '【人物图谱】\n' + (chars || '无'),
    '',
    '【场景图谱】\n' + (scenes || '无'),
    '',
    '【当前镜头清单与提示词】\n' + shots,
  ].join('\n');
}

export async function runDirectorReview(
  activeRoot: string,
  itemId: string,
): Promise<{ report: ReviewReport; findings: ReviewFinding[] }> {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  if (!item.shots || item.shots.length === 0) throw new Error('当前作品缺少镜头方案，无法审片');

  const snapshot = buildSourceSnapshot(item);

  // 先落一份 running 状态，避免前端长时间无反馈（仅写 sidecar，不碰正式数据）
  const existing = loadReviewReport(activeRoot, itemId);
  const runningReport: ReviewReport = {
    itemId,
    itemTitle: item.title,
    status: 'running',
    overallSummary: '',
    openCount: 0,
    criticalCount: 0,
    warningCount: 0,
    noticeCount: 0,
    sourceSnapshot: snapshot,
    findings: existing?.findings || [],
  };
  saveReviewReport(activeRoot, runningReport);

  const systemInstruction = `你是资深 AI 短视频导演兼审片官。你站在整部作品的导演视角，结合既有原视频多模态分析、用户改编意图和当前逐镜提示词做只读审片。

严格纪律：
1. 只做分析、判断、建议，绝不直接修改任何提示词或作品数据。
2. 必须基于给定证据下判断；证据不足时降低置信度（low），并在 evidence 中说明缺什么。
3. 不得把用户明确要求的改动（年龄/服装/设定等被用户主动修改项）标记为连续性错误；也不得建议恢复原视频人物设定。
4. 不得把创作风格差异当成逻辑错误；不得为凑数量制造问题。
5. 每个问题必须能定位到具体镜头（shotIds）或标注为整体建议（shotIds 为空）；无法定位不得伪造镜头位置。
6. 没有明显问题时如实给出干净结论（findings 为空数组），不要强行找问题。
7. 仅依据文本与既有多模态摘要推理；若缺少原视频画面/声音证据，必须下调置信度，不得声称已重新观看视频。

判断口径：
- 置信度：high 必须同时有原视频证据、用户意图和当前提示词证据相互印证；仅有可疑情况但缺部分上下文或存在其他合理解释用 medium；主要靠文字推断、缺画面/声音证据用 low。缺少新鲜原视频证据时不得给 high。
- 严重级别：没有明确、可引用的依据不要用 critical；拿不准优先用 notice。用户主动要求的变化、正常的场景切换、单纯创作风格差异都不是错误。
- 同根因合并：同一连续性/场景/情绪问题影响到相邻多镜时，合并为一条 finding，shotIds 覆盖全部受影响镜头，不要按镜头拆成多条；同一根因的衍生细节并入该条，不另立条目。
- 排查情绪衔接：逐镜检查情绪弧线是否被突兀打断（如平静→无铺垫暴怒→恢复平静），即使没有其他剧情矛盾也要指出情绪跳跃并关联前后镜头。
- 不得仅凭相邻镜头画面不同就判断剧情矛盾；合理的时间跳跃、回忆/闪回设定不要机械判错。
- evidence 必须引用具体镜头编号、提示词原文片段或图谱事实；说不清依据的问题不要上报。

检查维度：剧情逻辑、高潮与情绪弧线、人物一致性、场景与道具连续性、镜头衔接、图片/视频提示词一致性、AI 视频生产可执行性。`;

  const prompt = `请对下面这部短视频作品做全局审片。

${buildContextSummary(item)}

请输出纯 JSON 对象（不要 markdown 围栏）：
{
  "overallSummary": "2-4 句整体评价：改编效果是否落地、最核心的风险点；若无明显问题，明确说明整体连贯一致",
  "findings": [
    {
      "shotIds": ["CLIP_02"],
      "severity": "notice | warning | critical",
      "category": "story_logic | character | emotion | continuity | scene | prop | shot_transition | image_video_consistency | generation_feasibility",
      "title": "一句话问题标题",
      "description": "AI 发现了什么",
      "evidence": "判断依据（引用具体镜头/提示词原文/图谱事实）",
      "impact": "可能产生什么影响",
      "suggestion": "建议如何处理（仅供用户参考，由用户或局部 AI 执行修改）",
      "relatedPromptType": "image | video | both | none",
      "confidence": "high | medium | low"
    }
  ]
}`;

  let aiText = '';
  let engine = '';
  try {
    const aiRes = await callStudioTextAI({ activeRoot, systemInstruction, prompt, jsonMode: true });
    aiText = aiRes.text;
    engine = aiRes.engine;
  } catch (e) {
    const failed: ReviewReport = {
      ...runningReport,
      status: 'failed',
      lastError: e instanceof Error ? e.message : '审片通道调用失败',
    };
    saveReviewReport(activeRoot, failed);
    throw e instanceof Error ? e : new Error('审片通道调用失败');
  }

  let parsed: { overallSummary?: string; findings?: unknown[] };
  try {
    parsed = JSON.parse(aiText || '{}') as typeof parsed;
  } catch {
    parsed = { overallSummary: '', findings: [] };
  }

  const findings: ReviewFinding[] = (Array.isArray(parsed.findings) ? parsed.findings : [])
    .map((raw, idx) => normalizeFinding(raw, itemId, item.shots || [], idx, item))
    .filter((f): f is ReviewFinding => Boolean(f));

  const merged = mergeDuplicateFindings(findings);

  const report: ReviewReport = {
    itemId,
    itemTitle: item.title,
    status: 'completed',
    checkedAt: new Date().toISOString(),
    engine,
    overallSummary: String(parsed.overallSummary || '已完成全局审片。').trim(),
    openCount: merged.filter((f) => f.status === 'open').length,
    criticalCount: merged.filter((f) => f.severity === 'critical' && f.status === 'open').length,
    warningCount: merged.filter((f) => f.severity === 'warning' && f.status === 'open').length,
    noticeCount: merged.filter((f) => f.severity === 'notice' && f.status === 'open').length,
    sourceSnapshot: snapshot,
    findings: merged,
  };
  saveReviewReport(activeRoot, report);
  return { report, findings: merged };
}

/**
 * 判断档案是否携带可核对的真实原视频多模态证据。
 * 仅当分析记录标注「已分析真实视频」且确实抽取过帧时，才允许 high / critical；
 * 文本推断、预置示范或分析缺失时，不得假装看过视频。
 */
function itemHasRealVideoEvidence(item: ReverseLabItem): boolean {
  const ev = item.deepAnalysis?.evidence;
  if (!ev) return false;
  const analyzedRealVideo = ev.analyzedRealVideo === true;
  const hasFrames = (ev.framesSampled ?? 0) > 0;
  const modality = String(ev.modality || '');
  const isSeedPreset = modality === 'seed_preset' || modality === 'preset';
  return analyzedRealVideo && hasFrames && !isSeedPreset;
}

/** 置信度/严重级别护栏：证据不足时强制下调，避免无依据的 high / critical。 */
function applyEvidenceGuardrails(
  confidence: ReviewConfidence,
  severity: ReviewSeverity,
  evidenceText: string,
  hasRealVideoEvidence: boolean,
): { confidence: ReviewConfidence; severity: ReviewSeverity } {
  let nextConfidence = confidence;
  let nextSeverity = severity;

  if (!hasRealVideoEvidence) {
    // 缺少原视频画面/声音证据时，仅凭文本与提示词推断不得给出 high。
    if (nextConfidence === 'high') nextConfidence = 'medium';
    // 缺硬证据时不得使用 critical。
    if (nextSeverity === 'critical') nextSeverity = 'warning';
  }

  // 证据描述过于单薄、缺乏具体依据时，warning 降级为 notice（不确定优先提示）。
  if (nextSeverity === 'warning' && evidenceText.replace(/\s+/g, '').length < 12) {
    nextSeverity = 'notice';
  }

  return { confidence: nextConfidence, severity: nextSeverity };
}

/** 同类别、同镜头集合、标题高度重合的重复问题合并为一条，避免同一根因拆成多条。 */
function mergeDuplicateFindings(findings: ReviewFinding[]): ReviewFinding[] {
  const out: ReviewFinding[] = [];
  for (const f of findings) {
    const dup = out.find(
      (o) =>
        o.category === f.category &&
        o.relatedPromptType === f.relatedPromptType &&
        o.shotIds.join(',') === f.shotIds.join(',') &&
        o.title === f.title,
    );
    if (!dup) {
      out.push(f);
      continue;
    }
    dup.description = [dup.description, f.description].filter(Boolean).join('；');
    dup.evidence = [dup.evidence, f.evidence].filter(Boolean).join('；');
    dup.suggestion = [dup.suggestion, f.suggestion].filter(Boolean).join('；');
  }
  return out;
}

function normalizeFinding(
  raw: unknown,
  itemId: string,
  shots: ReverseShotItem[],
  idx: number,
  item: ReverseLabItem,
): ReviewFinding | null {
  const r = (raw || {}) as Record<string, unknown>;
  const shotIds = Array.isArray(r.shotIds)
    ? r.shotIds.map((x) => String(x)).filter((x) => shots.some((s) => shotKeyOf(s) === x))
    : [];
  const rawSeverity = VALID_SEVERITY.includes(r.severity as ReviewSeverity)
    ? (r.severity as ReviewSeverity)
    : 'warning';
  const category = VALID_CATEGORY.includes(r.category as ReviewCategory)
    ? (r.category as ReviewCategory)
    : 'continuity';
  const relatedPromptType = VALID_PROMPT_TYPE.includes(r.relatedPromptType as ReviewPromptType)
    ? (r.relatedPromptType as ReviewPromptType)
    : 'none';
  const rawConfidence = VALID_CONFIDENCE.includes(r.confidence as ReviewConfidence)
    ? (r.confidence as ReviewConfidence)
    : 'medium';

  const title = String(r.title || '').trim();
  const description = String(r.description || '').trim();
  if (!title && !description) return null;

  const evidenceText = String(r.evidence || '').trim();
  const { confidence, severity } = applyEvidenceGuardrails(
    rawConfidence,
    rawSeverity,
    evidenceText,
    itemHasRealVideoEvidence(item),
  );

  return {
    findingId: `finding_${itemId.slice(-8)}_${Date.now().toString(36)}_${idx}`,
    reverseItemId: itemId,
    shotIds,
    severity,
    category,
    title: title || '未命名问题',
    description,
    evidence: evidenceText,
    impact: String(r.impact || '').trim(),
    suggestion: String(r.suggestion || '').trim(),
    relatedPromptType,
    confidence,
    status: 'open',
    sourceVersion: 1,
    createdAt: new Date().toISOString(),
  };
}

/** 用户对单个问题的状态处置（只改 sidecar，不碰正式数据）。 */
export function reconcileStaleFindings(
  activeRoot: string,
  item: ReverseLabItem,
  report: ReviewReport,
): ReviewReport {
  const diff = diffReviewSnapshot(item, report.sourceSnapshot);

  const findings = report.findings.map((f) => {
    if (f.status === 'resolved_by_user' || f.status === 'ignored') return f;
    // 整体建议（无镜头关联）：意图或原视频分析变化时才视为 stale
    if (f.shotIds.length === 0) {
      if (diff.changedIntent || diff.changedAnalysis) return { ...f, status: 'stale' as ReviewFindingStatus };
      return f;
    }
    const imgTouched = f.shotIds.some((k) => diff.changedImage.includes(k));
    const vidTouched = f.shotIds.some((k) => diff.changedVideo.includes(k));
    let stale = false;
    if (imgTouched && (f.relatedPromptType === 'image' || f.relatedPromptType === 'both')) stale = true;
    if (vidTouched && (f.relatedPromptType === 'video' || f.relatedPromptType === 'both')) stale = true;
    if (!imgTouched && !vidTouched) return f;
    if (stale) return { ...f, status: 'stale' as ReviewFindingStatus };
    return f;
  });

  return {
    ...report,
    findings,
    openCount: findings.filter((f) => f.status === 'open').length,
    criticalCount: findings.filter((f) => f.severity === 'critical' && f.status === 'open').length,
    warningCount: findings.filter((f) => f.severity === 'warning' && f.status === 'open').length,
    noticeCount: findings.filter((f) => f.severity === 'notice' && f.status === 'open').length,
  };
}

/** 用户对单个问题的状态处置（只改 sidecar，不碰正式数据）。 */
export function updateReviewFindingStatus(
  activeRoot: string,
  itemId: string,
  findingId: string,
  status: 'resolved_by_user' | 'ignored',
): ReviewReport | null {
  const report = loadReviewReport(activeRoot, itemId);
  if (!report) return null;
  const findings = report.findings.map((f) => (f.findingId === findingId ? { ...f, status } : f));
  const next: ReviewReport = {
    ...report,
    findings,
    openCount: findings.filter((f) => f.status === 'open').length,
    criticalCount: findings.filter((f) => f.severity === 'critical' && f.status === 'open').length,
    warningCount: findings.filter((f) => f.severity === 'warning' && f.status === 'open').length,
    noticeCount: findings.filter((f) => f.severity === 'notice' && f.status === 'open').length,
  };
  saveReviewReport(activeRoot, next);
  return next;
}

/**
 * 读取旧审片结果时，比对当前正式数据快照：
 * 受影响的 open 问题标记为 stale（历史保留，不删除）；其余原样保留。
 * 不修改任何正式创作数据。
 */
export function getReviewReportWithStaleCheck(activeRoot: string, itemId: string): ReviewReport | null {
  const report = loadReviewReport(activeRoot, itemId);
  if (!report) return null;
  const item = getReverseItem(activeRoot, itemId);
  if (!item) return report;
  return reconcileStaleFindings(activeRoot, item, report);
}
