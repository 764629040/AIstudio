/**
 * L2 剧情段落理解层 · 数据模型与确定性校验（阶段 2）。
 *
 * 层级定位（与 L1 严格区分）：
 * - L1 是原始剪辑事实层：记录真实切点、原始镜头时间区间、检测方式与置信度。
 * - L2 是 AI 理解层：在 L1 时间结构证据之上归纳剧情段落、人物、动作与段落关系。
 *
 * 约束：
 * - L2 只引用 L1，不修改 L1 的 shotId、时间区间或检测结果。
 * - 不读取、不覆盖现有 analysis.json（历史 CLIP 属既有 AI 语义层）。
 * - 证据不足时使用 unknown / pending_review，不伪造剧情事实。
 * - 后端校验拦截 AI 输出：发现非法引用/区间/类型时直接报错，不静默修补成虚假成功。
 */

import type { ShotRecord } from './l1-types';

// ---- 枚举 -------------------------------------------------------------------

export type L2ReviewStatus = 'auto' | 'pending_review' | 'confirmed' | 'disputed';

export type L2RelationType =
  | 'causal'
  | 'emotional_continuity'
  | 'temporal_continuity'
  | 'location_transition'
  | 'contrast'
  | 'escalation'
  | 'reversal'
  | 'unknown';

export const VALID_RELATION_TYPES: readonly L2RelationType[] = [
  'causal',
  'emotional_continuity',
  'temporal_continuity',
  'location_transition',
  'contrast',
  'escalation',
  'reversal',
  'unknown',
];

export const VALID_L2_REVIEW: readonly L2ReviewStatus[] = [
  'auto',
  'pending_review',
  'confirmed',
  'disputed',
];

// ---- 实体 -------------------------------------------------------------------

export interface StorySegmentEvidence {
  /** 该段落关联的 L1 shotId（必须真实存在）。 */
  shotIds: string[];
  /** 段落内被引用的具体时间区间（秒），用于长镜头多阶段归属。 */
  timeRanges: { start: number; end: number }[];
  /** 文字说明：判断依据、来自哪个镜头的什么画面。 */
  notes: string[];
}

export interface StorySegment {
  segmentId: string;
  sourceVideoId: string;
  title: string;
  summary: string;
  startTime: number;
  endTime: number;
  duration: number;
  relatedShotIds: string[];
  mainCharacters: string[];
  locations: string[];
  keyActions: string[];
  /** 仅在已有可靠文本证据时填写；无证据留空，不编造对白。 */
  dialogueSummary: string;
  emotionalState: string;
  dramaticFunction: string;
  entryCondition: string;
  exitCondition: string;
  transitionToNext: string;
  evidence: StorySegmentEvidence;
  confidence: number;
  reviewStatus: L2ReviewStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface StoryRelation {
  relationId: string;
  sourceSegmentId: string;
  targetSegmentId: string;
  relationType: L2RelationType;
  explanation: string;
  evidence: string[];
  confidence: number;
}

export interface L2ModelInfo {
  engine: string;
  model?: string;
  provider?: string;
}

export interface L2AnalysisRecord {
  analysisId: string;
  sourceVideoId: string;
  /** L1 数据指纹（canonical JSON 的 sha256），用于判断 L2 是否因 L1 变更而过期。 */
  l1Fingerprint: string;
  /** 对应 L1 快照的 schemaVersion。 */
  l1SnapshotVersion: string;
  segments: StorySegment[];
  relations: StoryRelation[];
  overallStorySummary: string;
  unresolvedQuestions: string[];
  warnings: string[];
  modelInfo: L2ModelInfo;
  createdAt: string;
  version: number;
  /** 由存储层在加载时回填：当前 L1 指纹与记录时是否一致。 */
  stale?: boolean;
}

// ---- 校验 -------------------------------------------------------------------

export interface L2ValidationInput {
  sourceVideoId: string;
  durationSec: number;
  shots: ShotRecord[];
  segments: StorySegment[];
  relations: StoryRelation[];
}

function inConfidenceRange(v: number): boolean {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
}

/**
 * 确定性校验。返回问题清单（空 = 通过）。
 * 校验依据：结构合法、ID 唯一、sourceVideoId 正确、shotId 真实存在且不跨作品、
 * 时间区间合法、时长一致、段落与关联镜头有合理交集、关系引用真实段落、置信度合法。
 */
export function validateL2Analysis(input: L2ValidationInput): string[] {
  const issues: string[] = [];
  const { sourceVideoId, durationSec, shots, segments, relations } = input;

  const shotById = new Map<string, ShotRecord>(shots.map((s) => [s.shotId, s]));
  const segmentIds = new Set<string>();

  for (const seg of segments) {
    const prefix = `段落 ${seg.segmentId || '(无ID)'}`;

    if (!seg.segmentId) issues.push(`${prefix}: segmentId 为空`);
    else if (segmentIds.has(seg.segmentId)) issues.push(`${prefix}: segmentId 重复`);
    segmentIds.add(seg.segmentId);

    if (seg.sourceVideoId !== sourceVideoId) {
      issues.push(`${prefix}: sourceVideoId 与当前视频不一致（${seg.sourceVideoId} !== ${sourceVideoId}）`);
    }
    if (typeof seg.startTime !== 'number' || typeof seg.endTime !== 'number') {
      issues.push(`${prefix}: 起止时间必须是数值`);
    } else if (seg.startTime < 0 || seg.endTime > durationSec + 1e-6) {
      issues.push(`${prefix}: 时间超出原视频长度（${seg.startTime}–${seg.endTime} vs ${durationSec}）`);
    } else if (seg.endTime <= seg.startTime) {
      issues.push(`${prefix}: endTime <= startTime`);
    }
    if (typeof seg.duration === 'number' && seg.endTime > seg.startTime) {
      if (Math.abs(seg.duration - (seg.endTime - seg.startTime)) > 1e-6) {
        issues.push(`${prefix}: duration 与起止时间不一致`);
      }
    }

    if (!Array.isArray(seg.relatedShotIds) || seg.relatedShotIds.length === 0) {
      issues.push(`${prefix}: 未关联任何 L1 镜头`);
    }
    let intersection = false;
    for (const shotId of seg.relatedShotIds) {
      const shot = shotById.get(shotId);
      if (!shot) {
        issues.push(`${prefix}: 引用了不存在的 shotId（${shotId}）`);
        continue;
      }
      if (shot.sourceVideoId !== sourceVideoId) {
        issues.push(`${prefix}: 引用了其他作品的镜头（${shotId}）`);
      }
      const overlap = Math.min(seg.endTime, shot.endTime) - Math.max(seg.startTime, shot.startTime);
      if (overlap > 1e-6) intersection = true;
    }
    if (Array.isArray(seg.relatedShotIds) && seg.relatedShotIds.length > 0 && !intersection) {
      issues.push(`${prefix}: 段落时间范围与关联镜头没有合理交集`);
    }

    if (!inConfidenceRange(seg.confidence)) issues.push(`${prefix}: confidence 不在 [0,1]`);
    if (!VALID_L2_REVIEW.includes(seg.reviewStatus)) issues.push(`${prefix}: 非法 reviewStatus: ${seg.reviewStatus}`);
    if (typeof seg.title !== 'string' || !seg.title.trim()) issues.push(`${prefix}: 标题为空`);
    if (typeof seg.summary !== 'string' || !seg.summary.trim()) issues.push(`${prefix}: 剧情摘要为空`);
  }

  const relationIds = new Set<string>();
  for (const rel of relations) {
    const prefix = `关系 ${rel.relationId || '(无ID)'}`;
    if (!rel.relationId) issues.push(`${prefix}: relationId 为空`);
    else if (relationIds.has(rel.relationId)) issues.push(`${prefix}: relationId 重复`);
    relationIds.add(rel.relationId);

    if (!segmentIds.has(rel.sourceSegmentId)) issues.push(`${prefix}: sourceSegmentId 不存在（${rel.sourceSegmentId}）`);
    if (!segmentIds.has(rel.targetSegmentId)) issues.push(`${prefix}: targetSegmentId 不存在（${rel.targetSegmentId}）`);
    if (rel.sourceSegmentId === rel.targetSegmentId) issues.push(`${prefix}: 关系两端指向同一段落`);
    if (!VALID_RELATION_TYPES.includes(rel.relationType)) issues.push(`${prefix}: 非法 relationType: ${rel.relationType}`);
    if (!inConfidenceRange(rel.confidence)) issues.push(`${prefix}: confidence 不在 [0,1]`);
    if (typeof rel.explanation !== 'string' || !rel.explanation.trim()) issues.push(`${prefix}: 关系说明为空`);
  }

  return issues;
}
