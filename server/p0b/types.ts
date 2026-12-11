/**
 * P0-B · 视频结构还原 / 导演理解 / 生成规划 的公共数据契约。
 *
 * 设计原则：
 * 1. 每个结论都必须能回溯到原始视频时间轴（秒 + 帧号），不允许只保留 AI 自造时间段。
 * 2. 「检测候选点」「确认剪辑边界」「模糊边界」是三种不同对象，不能混成一个 shots 数组。
 * 3. 无法确定的字段一律 UNKNOWN / NEEDS_REVIEW，禁止为了好看强行归并。
 */

export type BoundaryKind = 'hard_cut' | 'gradual_transition' | 'motion_candidate';
export type BoundaryDecision = 'confirmed_cut' | 'needs_review' | 'rejected_motion';

export interface BoundaryCandidate {
  timeSec: number;
  sceneScore: number;
  scdetScore: number;
  kind: BoundaryKind;
  decision: BoundaryDecision;
  confidence: number;
  /** 该候选点的推导依据（可人工复核）。 */
  basis: string;
  /** 是否为胶片/闪白一类的瞬时亮变（单独标记，不直接当剪辑点）。 */
  flashLike?: boolean;
}

export interface P0bShot {
  shotId: string;
  index: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  startFrame: number;
  endFrame: number;
  /** 入点依据：'start' 表示片头。 */
  inBoundary: BoundaryKind | 'start';
  outBoundary: BoundaryKind | 'end';
  /** 归属的场景（场景层建立后回填）。 */
  sceneId: string | null;
  flags: Array<
    | 'very_short'
    | 'weak_in'
    | 'weak_out'
    | 'gradual_in'
    | 'gradual_out'
    | 'unresolved_candidate_inside'
    | 'merged_candidates'
  >;
  /** 视觉指纹（3×3 网格 RGB 均值 + 亮度），用于场景归并的同址判断。 */
  visualSignature: number[] | null;
  /** 展示用关键帧（相对测试目录，最多 3 张）。 */
  keyframeRels: string[];
  /** 被本镜头吸收/合并的候选点序号（合并理由见 mergeNotes）。 */
  absorbedCandidateIndexes: number[];
  mergeNotes: string[];
}

export interface ShotStructure {
  sampleId: string;
  sourceRel: string;
  durationSec: number;
  fps: number;
  frameCount: number;
  width: number;
  height: number;
  hasAudio: boolean;
  analysis: {
    generatedAt: string;
    candidateCount: number;
    confirmedCutCount: number;
    needsReviewCount: number;
    rejectedMotionCount: number;
    /** 候选点 / 确认边界 / 模糊边界分开保存。 */
    candidates: BoundaryCandidate[];
    confirmedBoundaries: number[];
    reviewBoundaries: number[];
  };
  shots: P0bShot[];
  coverage: {
    coveredSec: number;
    durationSec: number;
    gapSec: number;
    overlapSec: number;
    coversFullTimeline: boolean;
    veryShortShotCount: number;
    minShotSec: number;
    maxShotSec: number;
    avgShotSec: number;
  };
  validation: {
    pass: boolean;
    checks: Array<{ id: string; pass: boolean; detail: string }>;
  };
}

export type EvidenceSource = 'visual' | 'audio_asr' | 'audio_prosody' | 'ai' | 'unknown';

export interface SceneRecord {
  sceneId: string;
  startSec: number;
  endSec: number;
  shotIds: string[];
  location: { value: string; source: EvidenceSource; confidence: number };
  timeOfDay: { value: string; source: EvidenceSource; confidence: number };
  characters: { value: string[]; source: EvidenceSource; confidence: number };
  content: string;
  /** 场景切换依据：视觉相似度 / 台词停顿 / AI 判断。 */
  transitionIn: { basis: 'visual_similarity' | 'audio_gap' | 'ai' | 'film_start'; score: number };
  confidence: number;
  status: 'CONFIRMED' | 'NEEDS_REVIEW' | 'UNKNOWN';
  questions: string[];
}

export interface SceneStructure {
  sampleId: string;
  scenes: SceneRecord[];
  method: string;
  thresholds: { sameSceneDistance: number; reviewDistance: number };
  validation: {
    pass: boolean;
    singleLocationOverSplit: number;
    crossLocationMerged: number;
    unknownSceneCount: number;
    checks: Array<{ id: string; pass: boolean; detail: string }>;
  };
}

export interface AsrSegmentEvidence {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  timestampSource: 'vad-window' | 'model-estimate' | 'unknown';
  shotIds: string[];
}

export interface ShotProsody {
  shotId: string;
  rmsDb: number;
  silenceRatio: number;
  /** 基频中位数（Hz）；无可靠人声时为 null。 */
  f0MedianHz: number | null;
  f0StdHz: number | null;
  /** 语速近似（字/秒），仅在有 ASR 时给出。 */
  speechRate: number | null;
  voicedRatio: number;
}

export interface AudioEvidence {
  sampleId: string;
  audioRel: string;
  audioSha256: string;
  audioBytes: number;
  durationSec: number;
  asr: {
    available: boolean;
    engine: string;
    timestampSource: string;
    failureReason?: string;
    segments: AsrSegmentEvidence[];
  };
  prosody: {
    method: string;
    shots: ShotProsody[];
  };
  /** 音频证据等级声明：只允许声明真实做到的层级。 */
  evidenceLevel: {
    transcriptText: 'REAL' | 'BLOCKED';
    wordTimestamps: 'NONE' | 'VAD_WINDOW';
    prosodySignals: 'REAL' | 'BLOCKED';
    emotionInference: 'NOT_CLAIMED' | 'WEAK_SIGNAL_ONLY';
  };
}

export interface BeatEvidenceRefs {
  shotIds: string[];
  frameRels: string[];
  asrIds: string[];
}

export interface BeatUnderstanding {
  beatId: string;
  startSec: number;
  endSec: number;
  whatHappens: string;
  characters: Array<{
    name: string;
    appearance: string;
    relation: string;
    relationConfidence: number;
  }>;
  goals: string;
  conflict: string;
  dialogueLiteral: string;
  dialogueInContext: string;
  expressionType:
    | 'literal'
    | 'rhetorical'
    | 'probe'
    | 'threat'
    | 'sarcasm'
    | 'concealment'
    | 'unknown';
  tone: string;
  emotion: string;
  toneTimeline: Array<{ startSec: number; endSec: number; tone: string; emotion: string }>;
  evidence: BeatEvidenceRefs;
  uncertainties: string[];
  /** 语调是否有真实音频证据（ASR 文本不算）。 */
  toneEvidence: 'PROSODY_REAL' | 'ASR_TEXT_ONLY' | 'VISUAL_ONLY' | 'NONE';
  confidence: number;
}

export interface UnderstandingResult {
  sampleId: string;
  engine: string;
  modality: 'vision+asr' | 'vision_only' | 'text_only';
  status: 'COMPLETED' | 'BLOCKED' | 'PARTIAL';
  failureReason?: string;
  beats: BeatUnderstanding[];
  characterGraph: Array<{ from: string; to: string; relation: string; evidence: string; confidence: number }>;
  globalNotes: string[];
  createdAt: string;
}

export interface PlannedShot {
  generatedShotId: string;
  storyOrder: number;
  sourceRefs: { shotIds: string[]; sceneIds: string[]; beatIds: string[] };
  content: string;
  charactersAndAction: string;
  shotSize: string;
  cameraMove: string;
  performance: string;
  dialogue: string;
  sound: string;
  durationSec: number;
  continuityWithPrev: string;
  acceptanceCriteria: string[];
  mappingReason: string;
  evidence: { shotIds: string[]; frameRels: string[]; asrIds: string[] };
  confidence: number;
}

export interface AssetRequirement {
  assetId: string;
  kind: 'character_ref' | 'scene_ref' | 'prop_ref' | 'style_ref';
  label: string;
  sourceRefs: string[];
  required: boolean;
  notes: string;
}

export interface GenerationTask {
  taskId: string;
  kind: 'asset' | 'shot' | 'assembly';
  /** 生产顺序序号（与 storyOrder 完全独立）。 */
  generationOrder: number;
  dependsOn: string[];
  inputs: string[];
  unlocks: string[];
  failureImpact: string[];
  reason: string;
  acceptance: string[];
  parallelGroup: number;
  estimatedCostHint: string;
}

export interface ProductionPlan {
  planId: string;
  sampleId: string;
  generatedAt: string;
  objective: string;
  assets: AssetRequirement[];
  storyShots: PlannedShot[];
  generationTasks: GenerationTask[];
  generationOrder: string[];
  storyOrder: string[];
  validation: {
    pass: boolean;
    cycles: string[][];
    missingInputs: string[];
    missingAssets: string[];
    hasAcceptance: boolean;
    failureImpactComplete: boolean;
    checks: Array<{ id: string; pass: boolean; detail: string }>;
  };
  metrics: {
    storyShotCount: number;
    generationTaskCount: number;
    assetCount: number;
    maxParallelWidth: number;
    estimatedShotSeconds: number;
  };
  /** 计划无法完全执行时的明确缺口（不得静默忽略）。 */
  gaps: string[];
}
