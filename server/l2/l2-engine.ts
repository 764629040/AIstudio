/**
 * L2 剧情理解引擎（阶段 2）。
 *
 * 流程：
 * 1. 读取指定 sourceVideoId 的 L1 原始镜头（时间结构证据，不是剧情事实）。
 * 2. 读取可选的既有视觉分析（analysis.json，只读）作为补充证据；读取不到则标记未知。
 * 3. 经 callStudioTextAI 做整体故事理解与剧情分段，返回结构化 JSON。
 * 4. 后端确定性校验：shotId 真实存在、不跨作品、时间合法、关系引用真实段落等；
 *    校验失败直接抛错，不静默修补成虚假成功。
 * 5. 计算 L1 指纹，生成独立版本记录并落盘；旧版本保留。
 *
 * 边界：本引擎不修改 L1、不覆盖 analysis.json、不把段落映射成生成任务。
 */

import fs from 'node:fs';
import path from 'node:path';
import { callStudioTextAI } from '../ai-channel.ts';
import {
  loadL1Analysis,
  computeL1Fingerprint,
  projectRootFromL2Module,
} from './l1-reader.ts';
import {
  saveL2Analysis,
  listL2Analyses,
} from './l2-store.ts';
import {
  validateL2Analysis,
  type L2AnalysisRecord,
  type StorySegment,
  type StoryRelation,
  type L2RelationType,
  type L2ReviewStatus,
  VALID_RELATION_TYPES,
} from './l2-schema.ts';
import type { L1AnalysisRecord, ShotRecord } from './l1-types';

// ---- 既有视觉分析（只读补充证据） -------------------------------------------

interface ExistingClipFact {
  clipId: string;
  timeRange: string;
  dialogue?: string;
  cameraAndLight?: string;
}

/** 扫描输出中所有平衡配对的 JSON 对象（容忍字符串内花括号、尾部多余文本/重复块）。 */
function extractAllJsonObjects(text: string): string[] {
  const trimmed = text.trim();
  const results: string[] = [];
  let searchFrom = 0;
  for (;;) {
    const first = trimmed.indexOf('{', searchFrom);
    if (first < 0) break;
    let depth = 0;
    let inStr = false;
    let esc = false;
    let end = -1;
    for (let i = first; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) break;
    results.push(trimmed.slice(first, end + 1));
    searchFrom = end + 1;
  }
  return results;
}

/** 递归查找第一个含 segments 数组的对象（兼容模型把载荷嵌套在 analysis/data 等键下）。 */
function findSegmentsObject(obj: unknown): Record<string, unknown> | null {
  if (!obj || typeof obj !== 'object') return null;
  const record = obj as Record<string, unknown>;
  if (Array.isArray(record.segments)) return record;
  for (const value of Object.values(record)) {
    const nested = findSegmentsObject(value);
    if (nested) return nested;
  }
  return null;
}

/** 从模型输出中挑选包含 segments 数组的 JSON 对象；找不到则退回第一个对象。 */
function extractStoryPayloadJson(text: string): string {
  const candidates = extractAllJsonObjects(text);
  if (candidates.length === 0) return text.trim();
  for (const candidate of candidates) {
    try {
      if (findSegmentsObject(JSON.parse(candidate))) return candidate;
    } catch {
      // 继续尝试下一个候选对象
    }
  }
  return candidates[0];
}

/** 从 L1 源视频同目录的 analysis.json 读取既有镜头分析（只读，不存在则返回空）。 */
function readExistingAnalysisFacts(l1: L1AnalysisRecord): ExistingClipFact[] {
  if (!l1.sourceVideoPath) return [];
  const dir = path.dirname(l1.sourceVideoPath);
  const analysisFile = path.join(dir, 'analysis.json');
  if (!fs.existsSync(analysisFile)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(analysisFile, 'utf8')) as {
      shots?: Array<Record<string, unknown>>;
    };
    const shots = Array.isArray(raw.shots) ? raw.shots : [];
    return shots.map((shot, idx) => ({
      clipId: typeof shot.clipId === 'string' ? shot.clipId : `CLIP_${idx + 1}`,
      timeRange: typeof shot.timeRange === 'string' ? shot.timeRange : '',
      dialogue: typeof shot.dialogue === 'string' ? shot.dialogue : undefined,
      cameraAndLight: typeof shot.cameraAndLight === 'string' ? shot.cameraAndLight : undefined,
    }));
  } catch {
    return [];
  }
}

// ---- L1 时间线上下文 --------------------------------------------------------

function formatShotLine(shot: ShotRecord): string {
  return `- shotId=${shot.shotId} | 区间 ${shot.startTime.toFixed(2)}–${shot.endTime.toFixed(2)}s | 转场 ${shot.transitionType} | 检测置信度 ${shot.detectionConfidence.toFixed(2)} | 复核状态 ${shot.reviewStatus}`;
}

// ---- AI 输出归一化 ----------------------------------------------------------

interface AiSegment {
  segmentId?: string;
  title?: string;
  summary?: string;
  startTime?: number;
  endTime?: number;
  relatedShotIds?: string[];
  mainCharacters?: string[];
  locations?: string[];
  keyActions?: string[];
  dialogueSummary?: string;
  emotionalState?: string;
  dramaticFunction?: string;
  entryCondition?: string;
  exitCondition?: string;
  transitionToNext?: string;
  evidenceNotes?: string[];
  confidence?: number;
}

interface AiRelation {
  relationId?: string;
  sourceSegmentId?: string;
  targetSegmentId?: string;
  relationType?: string;
  explanation?: string;
  evidence?: string[];
  confidence?: number;
}

interface AiStoryPayload {
  overallStorySummary?: string;
  segments?: AiSegment[];
  relations?: AiRelation[];
  unresolvedQuestions?: string[];
  warnings?: string[];
}

function normalizeRelationType(value: unknown): L2RelationType {
  if (typeof value === 'string' && (VALID_RELATION_TYPES as string[]).includes(value)) {
    return value as L2RelationType;
  }
  return 'unknown';
}

function normalizeReviewStatus(confidence: number): L2ReviewStatus {
  return confidence < 0.55 ? 'pending_review' : 'auto';
}

function toNumberArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
}

/** 归一化模型回填的镜头 ID：去掉提示词行内的 # 前缀、空白与方括号；不做任何 ID 猜测。 */
function normalizeShotId(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/^#+/, '').replace(/^\[|\]$/g, '').trim();
}

function normalizeShotIds(values: unknown): string[] {
  return toNumberArray(values).map(normalizeShotId).filter((id) => id.length > 0);
}

// ---- 主流程 -----------------------------------------------------------------

export interface RunL2Options {
  /** 是否落盘；默认 true。测试时可置 false 仅做内存校验。 */
  persist?: boolean;
  /** 注入项目根（测试用）；默认从模块路径推导。 */
  projectRoot?: string;
}

export interface RunL2Result {
  record: L2AnalysisRecord;
  issues: string[];
}

/**
 * 对单条视频执行 L2 剧情理解。
 * @throws 当 AI 输出无法通过后端确定性校验时，抛出含全部问题清单的错误。
 */
export async function runL2Analysis(
  activeRoot: string,
  sourceVideoId: string,
  options: RunL2Options = {},
): Promise<RunL2Result> {
  const projectRoot = options.projectRoot ?? projectRootFromL2Module();
  const l1 = loadL1Analysis(projectRoot, sourceVideoId);
  const facts = readExistingAnalysisFacts(l1);
  const duration = l1.probe.duration;
  const fingerprint = computeL1Fingerprint(l1);

  const shotLines = l1.shots.map((shot) => formatShotLine(shot));
  const factLines = facts.map((f) => {
    const parts = [f.clipId];
    if (f.timeRange) parts.push(`时间 ${f.timeRange}`);
    if (f.dialogue) parts.push(`对白/字幕：${f.dialogue}`);
    if (f.cameraAndLight) parts.push(`画面：${f.cameraAndLight}`);
    return `- ${parts.join(' | ')}`;
  });

  const systemInstruction = [
    '你是一个剧情段落理解助手。你的任务是在给定的原始镜头时间线之上，归纳视频的剧情段落与段落关系。',
    '',
    '硬性规则：',
    '1. 只依据提供的镜头时间线与既有分析证据判断；画面、对白、人物关系在没有证据时必须留空或写“未知”，不得臆测。',
    '2. L1 切点只是剪辑时间结构证据，不代表剧情发生变化；不得因为出现硬切就拆成新段落。',
    '3. 同一场景的多个镜头可以属于同一个剧情段落；一个长镜头也可能包含多个剧情阶段；不同场景不一定是不同段落；同一人物的连续动作不能仅因切镜被拆开。',
    '4. 不得为凑固定数量（如 3/5/6 段）强行合并或拆分；没有明显剧情变化时允许保持一个完整段落。',
    '5. 段落只能引用提供的 shotId；段落起止时间必须落在视频时长范围内。',
    '6. 关系证据不足时使用 unknown，不得凭空编造因果、反转或冲突升级。',
    '7. 只输出纯 JSON 对象，不要 markdown 代码围栏，不要前后说明文字。',
  ].join('\n');

  const prompt = [
    `视频时长：${duration.toFixed(2)}s，帧率：${l1.probe.fps}。`,
    '',
    '原始镜头时间线（L1 检测结果，仅供时间结构参考；切点不代表剧情变化）：',
    ...shotLines,
    '',
    facts.length > 0
      ? [
          '既有镜头分析（CLIP 口径，其时间划分与 L1 镜头不同，仅作为内容证据参考）：',
          ...factLines,
          '',
        ].join('\n')
      : '既有镜头分析：无。',
    '',
    '请先整体理解：视频主要讲什么、主要人物及其关系、起始状态、核心矛盾、关键变化、最终结果，以及开头/结尾的叙事作用。',
    '然后按剧情意义划分段落（依据：叙事目标变化、人物关系变化、冲突开始/升级、关键信息揭示、关键决定、行动进入新阶段、情绪/戏剧状态明显变化、一个事件结束另一个开始）。',
    '若既有分析证据显示前后处于不同叙事阶段（如开场铺垫 → 冲突升级 → 结局落点），应相应分出段落；证据不足时不要强行拆分，也不要把所有镜头笼统归为一段。',
    '',
    '输出 JSON 结构：',
    '{',
    '  "overallStorySummary": string,',
    '  "segments": [{',
    '    "segmentId": string, "title": string, "summary": string,',
    '    "startTime": number, "endTime": number,',
    '    "relatedShotIds": string[], "mainCharacters": string[], "locations": string[],',
    '    "keyActions": string[], "dialogueSummary": string, "emotionalState": string,',
    '    "dramaticFunction": string, "entryCondition": string, "exitCondition": string,',
    '    "transitionToNext": string, "evidenceNotes": string[], "confidence": number',
    '  }],',
    '  "relations": [{',
    '    "relationId": string, "sourceSegmentId": string, "targetSegmentId": string,',
    '    "relationType": "causal" | "emotional_continuity" | "temporal_continuity" | "location_transition" | "contrast" | "escalation" | "reversal" | "unknown",',
    '    "explanation": string, "evidence": string[], "confidence": number',
    '  }],',
    '  "unresolvedQuestions": string[],',
    '  "warnings": string[]',
    '}',
    '',
    '说明：dialogueSummary 仅在已有可靠对白证据时填写；evidenceNotes 写明判断依据来自哪个镜头的什么画面。',
    '输出务必精简：title 不超过 12 字，summary 不超过 40 字，各数组元素不超过 4 个，字段值尽量一句话；整段 JSON 控制在 3000 字符以内，不要展开长篇分析。',
  ].join('\n');

  // 上游本地网关偶发截断/瞬时故障；最多重试 1 次。重试后仍按严格校验，不修补结果。
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  let ai: { text: string; engine: string } | undefined;
  let lastAiErr: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      ai = await callStudioTextAI({ activeRoot, systemInstruction, prompt, jsonMode: true });
      break;
    } catch (err) {
      lastAiErr = err;
      if (attempt === 1) throw err;
      await sleep(800);
    }
  }
  if (!ai) throw lastAiErr instanceof Error ? lastAiErr : new Error(String(lastAiErr));

  let payload: AiStoryPayload;
  try {
    const parsed = JSON.parse(extractStoryPayloadJson(ai.text)) as Record<string, unknown>;
    payload = (findSegmentsObject(parsed) ?? parsed) as AiStoryPayload;
  } catch (err) {
    throw new Error(`AI 返回内容不是合法 JSON：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!payload || !Array.isArray(payload.segments)) {
    if (process.env.L2_DEBUG_DUMP) {
      const debugFile = path.join(process.cwd(), 'tools', 'l2', 'output', `debug_${sourceVideoId}.txt`);
      fs.mkdirSync(path.dirname(debugFile), { recursive: true });
      fs.writeFileSync(debugFile, ai.text ?? '(empty)', 'utf8');
    }
    throw new Error('AI 返回缺少 segments 数组');
  }

  const now = new Date().toISOString();
  const existing = listL2Analyses(activeRoot, sourceVideoId);
  const version = existing.length + 1;

  const segments: StorySegment[] = payload.segments.map((seg, idx) => {
    const segmentId = seg.segmentId?.trim() || `S${idx + 1}`;
    let startTime = typeof seg.startTime === 'number' ? seg.startTime : 0;
    let endTime = typeof seg.endTime === 'number' ? seg.endTime : duration;
    // 贴近轴端点的端点对齐到 0 / 总长，避免模型四舍五入产生伪内部边界。
    if (startTime < 0.05) startTime = 0;
    if (duration - endTime < 0.05) endTime = duration;
    startTime = Math.max(0, Math.min(duration, startTime));
    endTime = Math.max(0, Math.min(duration, endTime));
    if (endTime <= startTime) endTime = duration;
    const relatedShotIds = normalizeShotIds(seg.relatedShotIds);
    const confidence = typeof seg.confidence === 'number' ? seg.confidence : 0.5;
    const evidenceNotes = toNumberArray(seg.evidenceNotes);
    return {
      segmentId,
      sourceVideoId: sourceVideoId,
      title: seg.title?.trim() ?? '',
      summary: seg.summary?.trim() ?? '',
      startTime,
      endTime,
      duration: Math.max(0, endTime - startTime),
      relatedShotIds,
      mainCharacters: toNumberArray(seg.mainCharacters),
      locations: toNumberArray(seg.locations),
      keyActions: toNumberArray(seg.keyActions),
      dialogueSummary: seg.dialogueSummary?.trim() ?? '',
      emotionalState: seg.emotionalState?.trim() ?? '',
      dramaticFunction: seg.dramaticFunction?.trim() ?? '',
      entryCondition: seg.entryCondition?.trim() ?? '',
      exitCondition: seg.exitCondition?.trim() ?? '',
      transitionToNext: seg.transitionToNext?.trim() ?? '',
      evidence: {
        shotIds: relatedShotIds,
        timeRanges: [{ start: Math.max(0, startTime), end: Math.min(duration, endTime) }],
        notes: evidenceNotes,
      },
      confidence: Math.min(1, Math.max(0, confidence)),
      reviewStatus: normalizeReviewStatus(confidence),
      version,
      createdAt: now,
      updatedAt: now,
    };
  });

  const segmentIds = new Set(segments.map((s) => s.segmentId));
  const relations: StoryRelation[] = (payload.relations ?? []).map((rel, idx) => {
    const relationId = rel.relationId?.trim() || `R${idx + 1}`;
    const sourceSegmentId = rel.sourceSegmentId?.trim() ?? '';
    const targetSegmentId = rel.targetSegmentId?.trim() ?? '';
    const confidence = typeof rel.confidence === 'number' ? rel.confidence : 0.5;
    return {
      relationId,
      sourceSegmentId: segmentIds.has(sourceSegmentId) ? sourceSegmentId : '',
      targetSegmentId: segmentIds.has(targetSegmentId) ? targetSegmentId : '',
      relationType: normalizeRelationType(rel.relationType),
      explanation: rel.explanation?.trim() ?? '',
      evidence: toNumberArray(rel.evidence),
      confidence: Math.min(1, Math.max(0, confidence)),
    };
  });

  const issues = validateL2Analysis({
    sourceVideoId,
    durationSec: duration,
    shots: l1.shots,
    segments,
    relations,
  });

  if (issues.length > 0) {
    throw new Error(`L2 校验未通过：\n- ${issues.join('\n- ')}`);
  }

  const record: L2AnalysisRecord = {
    analysisId: `L2_${sourceVideoId}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    sourceVideoId,
    l1Fingerprint: fingerprint,
    l1SnapshotVersion: l1.schemaVersion,
    segments,
    relations,
    overallStorySummary: payload.overallStorySummary?.trim() ?? '',
    unresolvedQuestions: toNumberArray(payload.unresolvedQuestions),
    warnings: toNumberArray(payload.warnings),
    modelInfo: { engine: ai.engine },
    createdAt: now,
    version,
    stale: false,
  };

  if (options.persist !== false) {
    saveL2Analysis(activeRoot, record);
  }

  return { record, issues };
}
