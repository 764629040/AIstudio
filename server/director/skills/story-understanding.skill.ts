/**
 * 剧情理解 Skill（阶段 B）。
 *
 * 定位：AI 导演可执行技能，复用既有 L2 数据模型、确定性校验与版本持久化，
 * 不另造剧情分析引擎，不修改 L1 / analysis.json / 历史 L2 记录。
 *
 * 证据链：
 * - 画面证据：每镜头代表帧（evidence-collector）。
 * - 对白/声音证据：音轨独立转写（通道不可用时标记缺失，不编造台词）。
 * - 人物/动作/事件证据：分层理解产出并回链镜头。
 *
 * 分层理解：
 *  1. 整体故事理解（多模态）
 *  2. 局部事件理解（逐镜头批次多模态）
 *  3. 段落边界判断（文本，基于 1+2）
 *  4. 段落关系判断（文本）
 *  5. 证据与原始镜头关联（后端确定性校验）
 *
 * 通道不可达 / 缺密钥时：结果置 INSUFFICIENT_EVIDENCE，不产出虚构剧情结论。
 */

import fs from 'node:fs';
import path from 'node:path';
import { callStudioMultimodalAI, callStudioAudioTranscribeAI, callStudioTextAI } from '../../ai-channel.ts';
import { loadL1Analysis, computeL1Fingerprint, projectRootFromL2Module } from '../../l2/l1-reader.ts';
import { saveL2Analysis, listL2Analyses } from '../../l2/l2-store.ts';
import { validateL2Analysis } from '../../l2/l2-schema.ts';
import type {
  L2AnalysisRecord,
  StorySegment,
  StoryRelation,
  L2RelationType,
  L2ReviewStatus,
} from '../../l2/l2-schema.ts';
import { VALID_RELATION_TYPES } from '../../l2/l2-schema.ts';
import { collectShotFrames, extractAudioTrack, probeMedia, type CollectedFrame } from './evidence-collector.ts';
import { parseLooseJson } from './robust-json.ts';
import type { SkillExecutionContext, SkillManifest, SkillResult } from '../skill-types.ts';

// ---- 既有事实读取（与 L2 引擎同口径，只读 analysis.json） --------------------

interface ExistingClipFact {
  clipId: string;
  timeRange: string;
  dialogue?: string;
  cameraAndLight?: string;
}

function readExistingAnalysisFacts(videoPath: string): ExistingClipFact[] {
  const analysisFile = path.join(path.dirname(videoPath), 'analysis.json');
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

// ---- 归一化（与 L2 schema 对齐；不做 ID 猜测） ------------------------------

function toStrArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
}

function normalizeShotId(value: unknown): string {
  return typeof value === 'string'
    ? value.trim().replace(/^#+/, '').replace(/^\[|\]$/g, '').trim()
    : '';
}

function normalizeShotIds(values: unknown): string[] {
  return toStrArray(values).map(normalizeShotId).filter((id) => id.length > 0);
}

function normalizeRelationType(value: unknown): L2RelationType {
  return typeof value === 'string' && (VALID_RELATION_TYPES as string[]).includes(value)
    ? (value as L2RelationType)
    : 'unknown';
}

function normalizeReviewStatus(confidence: number): L2ReviewStatus {
  return confidence < 0.55 ? 'pending_review' : 'auto';
}

// ---- 分层 AI 调用 ------------------------------------------------------------

interface WholeStory {
  overallSummary?: string;
  characters?: string[];
  events?: { time?: number; description?: string }[];
}

interface LocalEvent {
  shotId?: string;
  action?: string;
  character?: string;
  dialogue?: string;
  emotion?: string;
}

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

interface StoryPayload {
  overallStorySummary?: string;
  segments?: AiSegment[];
  relations?: AiRelation[];
  unresolvedQuestions?: string[];
  warnings?: string[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 通道不可用类错误识别：缺密钥 / 连接拒绝 / 网关 5xx。 */
function isChannelUnavailable(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /密钥|key|ECONNREFUSED|502|503|504|gateway|timeout|超时/i.test(msg);
}

async function callWholeStory(
  activeRoot: string,
  frames: CollectedFrame[],
  audioTranscript: string,
): Promise<WholeStory> {
  const mediaParts = frames.slice(0, 12).map((f) => ({
    mimeType: 'image/jpeg',
    dataBase64: fs.readFileSync(f.framePath).toString('base64'),
    label: f.shotId,
  }));
  const res = await callStudioMultimodalAI({
    activeRoot,
    systemInstruction:
      '你是影视剧情分析师。只依据看到的画面与听到的声音归纳，证据不足写“未知”，不得臆测人物关系或因果。',
    prompt: [
      '请整体理解这条短视频：主要讲什么、出现了哪些人物、关键事件顺序、起始状态与最终结果。',
      audioTranscript ? `已有音频转写参考：${audioTranscript}` : '无音频转写证据。',
      '输出 JSON：{"overallSummary": string, "characters": string[], "events": [{"time": number, "description": string}]}',
    ].join('\n'),
    mediaParts,
    jsonMode: true,
  });
  return parseLooseJson<WholeStory>(res.text) ?? {};
}

async function callLocalEvents(
  activeRoot: string,
  frames: CollectedFrame[],
): Promise<LocalEvent[]> {
  const events: LocalEvent[] = [];
  const batchSize = 6;
  for (let i = 0; i < frames.length; i += batchSize) {
    const batch = frames.slice(i, i + batchSize);
    const mediaParts = batch.map((f) => ({
      mimeType: 'image/jpeg',
      dataBase64: fs.readFileSync(f.framePath).toString('base64'),
      label: f.shotId,
    }));
    const res = await callStudioMultimodalAI({
      activeRoot,
      systemInstruction: '你是镜头事件记录员。逐镜头记录画面中的人物动作、出场人物、对白与情绪，看不清就留空。',
      prompt: '逐镜头输出 JSON 数组：[{"shotId": string, "action": string, "character": string, "dialogue": string, "emotion": string}]',
      mediaParts,
      jsonMode: true,
    });
    const parsed = parseLooseJson<{ events?: LocalEvent[] }>(res.text);
    const list = Array.isArray(parsed?.events) ? parsed.events : [];
    events.push(...list);
  }
  return events;
}

async function callBoundaryAndRelations(
  activeRoot: string,
  duration: number,
  whole: WholeStory,
  local: LocalEvent[],
  factLines: string[],
): Promise<StoryPayload> {
  const systemInstruction = [
    '你是剧情段落理解助手。在原始镜头时间线之上归纳剧情段落与段落关系。',
    '硬性规则：只依据证据；切点不代表剧情变化；不凑固定段数；关系证据不足用 unknown；只输出纯 JSON。',
  ].join('\n');

  const prompt = [
    `视频时长 ${duration.toFixed(2)}s。`,
    `整体理解：${whole.overallSummary ?? ''}`,
    `人物：${(whole.characters ?? []).join('、')}`,
    `局部事件：${JSON.stringify(local).slice(0, 1800)}`,
    factLines.length > 0 ? `既有镜头证据：\n${factLines.join('\n')}` : '既有镜头证据：无。',
    '',
    '请输出：{"overallStorySummary": string, "segments": [...], "relations": [...], "unresolvedQuestions": string[], "warnings": string[]}',
    'segments 字段：segmentId/title/summary/startTime/endTime/relatedShotIds/mainCharacters/locations/keyActions/dialogueSummary/emotionalState/dramaticFunction/entryCondition/exitCondition/transitionToNext/evidenceNotes/confidence。',
    'relations 字段：relationId/sourceSegmentId/targetSegmentId/relationType/explanation/evidence/confidence。',
  ].join('\n');

  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await callStudioTextAI({ activeRoot, systemInstruction, prompt, jsonMode: true });
      const parsed = parseLooseJson<StoryPayload>(res.text, 'segments');
      if (parsed) return parsed;
      throw new Error('结构化结果缺少 segments 数组');
    } catch (err) {
      lastErr = err;
      if (attempt === 1) throw err;
      await sleep(800);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

// ---- 处理器主体 ---------------------------------------------------------------

export const STORY_SKILL_ID = 'executable:story-understanding';

/** 技能清单（供注册表注册）。 */
export function storyUnderstandingManifest(): SkillManifest {
  return {
    skillId: STORY_SKILL_ID,
    name: '剧情理解（L2 增强）',
    version: '2.1.0',
    zone: 'executable',
    responsibility: '基于真实画面帧、音轨转写与 L1 镜头时间线，分层理解整体故事、局部事件、段落边界、段落关系，并把结论回链到原始镜头。',
    tags: ['reverse_analysis', 'story', 'segmentation', 'relation', 'evidence'],
    inputs: {
      sourceVideoId: { type: 'string', required: true, description: '待分析视频的 L1 记录 ID' },
      persist: { type: 'boolean', required: false, description: '是否追加保存 L2 版本记录，默认 true' },
    },
    outputs: {
      analysisId: { type: 'string', required: true, description: '本次 L2 记录 ID' },
      segments: { type: 'array', required: true, description: '剧情段落清单' },
      relations: { type: 'array', required: true, description: '段落关系清单' },
    },
    dependsOn: [],
    status: 'active',
    source: { kind: 'builtin', ref: 'server/director/skills/story-understanding.skill.ts' },
    handler: handleStoryUnderstanding,
  };
}

/** 处理器：由注册表在调度时调用。 */
async function handleStoryUnderstanding(ctx: SkillExecutionContext): Promise<SkillResult> {
  const activeRoot = ctx.activeRoot;
  const sourceVideoId = String(ctx.inputs.sourceVideoId ?? '');
  const persist = ctx.inputs.persist !== false;
  const startedAt = new Date().toISOString();

  const projectRoot = projectRootFromL2Module();
  let l1;
  try {
    l1 = loadL1Analysis(projectRoot, sourceVideoId);
  } catch (err) {
    return {
      status: 'FAILED',
      skillId: STORY_SKILL_ID,
      version: '2.1.0',
      reason: `L1 记录不可用：${err instanceof Error ? err.message : String(err)}`,
      inputSummary: { keys: ['sourceVideoId'], sources: [] },
      evidence: [],
      confidence: 0,
      humanReview: { required: false, state: 'not_required' },
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: 0,
      error: { message: 'L1_NOT_FOUND', code: 'INPUT_DATA_MISSING', attempts: 1 },
    };
  }

  const facts = readExistingAnalysisFacts(l1.sourceVideoPath);
  const factLines = facts.map((f) =>
    [f.clipId, f.timeRange && `时间 ${f.timeRange}`, f.dialogue && `对白：${f.dialogue}`, f.cameraAndLight && `画面：${f.cameraAndLight}`]
      .filter(Boolean)
      .join(' | '),
  );

  // 1) 证据采集
  const evidenceDir = path.join(
    activeRoot,
    '.director_reverse_lab',
    '_director_evidence',
    ctx.itemId,
  );
  const frames = await collectShotFrames(l1.sourceVideoPath, l1.shots, path.join(evidenceDir, 'frames'));
  const collectedFrames = frames.filter((f) => f.framePath && fs.existsSync(f.framePath));

  let audioTranscript = '';
  let audioEvidence: string[] = [];
  try {
    const audio = await extractAudioTrack(l1.sourceVideoPath, evidenceDir, sourceVideoId);
    if (audio) {
      const transcript = await callStudioAudioTranscribeAI({
        activeRoot,
        audioBase64: audio.readBase64(),
        mimeType: audio.mimeType,
        durationSec: l1.probe.duration,
      });
      audioTranscript = transcript.rawTranscript;
      audioEvidence = transcript.segments.map((s) => `[${s.startSec?.toFixed(1)}-${s.endSec?.toFixed(1)}] ${s.text ?? ''}`);
    }
  } catch (err) {
    audioEvidence = [`音频证据未取得：${err instanceof Error ? err.message : String(err)}`];
  }

  // 2) 分层理解
  let whole: WholeStory = {};
  let local: LocalEvent[] = [];
  let payload: StoryPayload;
  try {
    whole = await callWholeStory(activeRoot, collectedFrames, audioTranscript);
    local = await callLocalEvents(activeRoot, collectedFrames);
    payload = await callBoundaryAndRelations(activeRoot, l1.probe.duration, whole, local, factLines);
  } catch (err) {
    const unavailable = isChannelUnavailable(err);
    return {
      status: unavailable ? 'INSUFFICIENT_EVIDENCE' : 'FAILED',
      skillId: STORY_SKILL_ID,
      version: '2.1.0',
      reason: unavailable
        ? `AI 通道当前不可用，无法完成真实媒体验收：${err instanceof Error ? err.message : String(err)}`
        : `分层理解调用失败：${err instanceof Error ? err.message : String(err)}`,
      inputSummary: { keys: ['sourceVideoId'], sources: ['L1 时间线', '镜头帧', '音轨'] },
      evidence: collectedFrames.map((f) => f.framePath),
      confidence: 0,
      humanReview: { required: unavailable, state: unavailable ? 'pending' : 'not_required' },
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: 0,
      error: { message: err instanceof Error ? err.message : String(err), code: 'CHANNEL_ERROR', attempts: 1 },
    };
  }

  // 3) 组装 L2 记录（复用确定性校验与版本持久化）
  const duration = l1.probe.duration;
  const now = new Date().toISOString();
  const existing = listL2Analyses(activeRoot, sourceVideoId);
  const version = existing.length + 1;

  const segments: StorySegment[] = (payload.segments ?? []).map((seg, idx) => {
    const segmentId = seg.segmentId?.trim() || `S${idx + 1}`;
    let startTime = typeof seg.startTime === 'number' ? seg.startTime : 0;
    let endTime = typeof seg.endTime === 'number' ? seg.endTime : duration;
    if (startTime < 0.05) startTime = 0;
    if (duration - endTime < 0.05) endTime = duration;
    startTime = Math.max(0, Math.min(duration, startTime));
    endTime = Math.max(0, Math.min(duration, endTime));
    if (endTime <= startTime) endTime = duration;
    const relatedShotIds = normalizeShotIds(seg.relatedShotIds);
    const confidence = typeof seg.confidence === 'number' ? seg.confidence : 0.5;
    return {
      segmentId,
      sourceVideoId,
      title: seg.title?.trim() ?? '',
      summary: seg.summary?.trim() ?? '',
      startTime,
      endTime,
      duration: Math.max(0, endTime - startTime),
      relatedShotIds,
      mainCharacters: toStrArray(seg.mainCharacters),
      locations: toStrArray(seg.locations),
      keyActions: toStrArray(seg.keyActions),
      dialogueSummary: seg.dialogueSummary?.trim() ?? '',
      emotionalState: seg.emotionalState?.trim() ?? '',
      dramaticFunction: seg.dramaticFunction?.trim() ?? '',
      entryCondition: seg.entryCondition?.trim() ?? '',
      exitCondition: seg.exitCondition?.trim() ?? '',
      transitionToNext: seg.transitionToNext?.trim() ?? '',
      evidence: {
        shotIds: relatedShotIds,
        timeRanges: [{ start: startTime, end: endTime }],
        notes: toStrArray(seg.evidenceNotes),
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
      evidence: toStrArray(rel.evidence),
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
    return {
      status: 'FAILED',
      skillId: STORY_SKILL_ID,
      version: '2.1.0',
      reason: `L2 确定性校验未通过：${issues.join('；')}`,
      inputSummary: { keys: ['sourceVideoId'], sources: ['分层理解结果'] },
      evidence: collectedFrames.map((f) => f.framePath),
      confidence: 0,
      humanReview: { required: false, state: 'not_required' },
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: 0,
      error: { message: issues.join('\n- '), code: 'SCHEMA_VALIDATION', attempts: 1 },
    };
  }

  const record: L2AnalysisRecord = {
    analysisId: `L2_${sourceVideoId}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    sourceVideoId,
    l1Fingerprint: computeL1Fingerprint(l1),
    l1SnapshotVersion: l1.schemaVersion,
    segments,
    relations,
    overallStorySummary: payload.overallStorySummary?.trim() ?? whole.overallSummary ?? '',
    unresolvedQuestions: toStrArray(payload.unresolvedQuestions),
    warnings: toStrArray(payload.warnings),
    modelInfo: { engine: 'director-story-skill' },
    createdAt: now,
    version,
    stale: false,
  };

  if (persist) saveL2Analysis(activeRoot, record);

  const meanConfidence = segments.length
    ? segments.reduce((acc, s) => acc + s.confidence, 0) / segments.length
    : 0;

  return {
    status: 'SUCCEEDED',
    skillId: STORY_SKILL_ID,
    version: '2.1.0',
    reason: '剧情理解完成，确定性校验通过',
    inputSummary: { keys: ['sourceVideoId'], sources: ['L1 时间线', '镜头帧', '音轨转写'] },
    output: {
      analysisId: record.analysisId,
      segmentCount: segments.length,
      relationCount: relations.length,
      segments,
      relations,
      overallStorySummary: record.overallStorySummary,
    },
    evidence: [
      ...collectedFrames.map((f) => `frame:${f.shotId}:${f.framePath}`),
      ...audioEvidence,
    ],
    confidence: meanConfidence,
    humanReview: { required: meanConfidence < 0.55, state: meanConfidence < 0.55 ? 'pending' : 'not_required' },
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: 0,
  };
}
