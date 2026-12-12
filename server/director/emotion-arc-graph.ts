/**
 * AI 导演 · S2 情绪曲线与张力导演图谱契约（EmotionArcGraph）与独立持久化（V2 阶段 S2）。
 *
 * 落盘目录（严格独立于 E1-C 的 publish / runs / current_run.json，且独立于 S1 story_understanding）：
 *   <labRoot>/_director_kernel/<workId>/director_pipeline/emotion_arc/
 *     ├─ raw_responses/<runId>_<stage>_<idx>_<hash>.json
 *     ├─ segments/seg_<index>_<digest>.json
 *     ├─ emotion_arc_v<version>_<runId>.json       （不可变历史快照）
 *     └─ emotion_arc_latest.json                   （最新复用指针）
 *
 * 契约铁律：
 * - 10 个核心结构区块齐全，绝不只输出一条扁平情绪标签；
 * - 严格基于上游 S1 StoryUnderstandingGraph 与 UnifiedStoryFactsEnvelope 构建，绝不篡改剧情事实；
 * - 严禁将反推视觉人物实例（VI）/ 身份候选（CC）升级为正式角色；
 * - 严禁将未经人工核对的机器 ASR 对白情绪线索升级为 FACT；
 * - 纯反推视频输入下，缺乏直接证据的人物内心隐秘情绪不得伪装为 FACT；
 * - 严禁越界侵入 S3（表演/微动作/镜头景别机位设计）或 S5（视频提示词）；
 * - 完整继承并保护 P1/P2 用户确认，完整承接 A3-R4 fallbackTrace 遥测。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertSafeReverseStorageId, resolveReverseLabRootDir } from '../reverse-storage.ts';
import type {
  AuthorityLevel,
  EpistemicStatus,
  EvidenceRef,
  FactScope,
  UnifiedStoryFactsEnvelope,
} from './facts-envelope.ts';
import { assertWithinRoot } from './project-identity.ts';
import {
  DEFAULT_EXPECTED_PRIMARY_GEMINI_MODEL,
  buildModelDegradationTelemetry,
  isLightweightFallbackEngine,
  type AliasMappingEvent,
  type ModelDegradationTelemetry,
  type ModelStageExecutionRecord,
  type StoryEntityKind,
  type StoryUnderstandingGraph,
  type UnmappedFieldRecord,
} from './story-understanding-graph.ts';

export const EMOTION_ARC_GRAPH_SCHEMA_VERSION = 'aistudio.emotion_arc_graph.v1' as const;

export interface EmotionTraceMeta {
  /** 回溯至上游 S1 StoryEvents 的事件 ID 集合。 */
  storyEventIds: string[];
  /** 回溯至 UnifiedStoryFactsEnvelope 的事实 ID 集合。 */
  sourceFactIds: string[];
  sourceId: string;
  evidenceRefs: EvidenceRef[];
  epistemicStatus: EpistemicStatus;
  authorityLevel: AuthorityLevel;
  scope: FactScope;
  version: number;
  confidence?: number;
}

// 1. OverallEmotionArc
export type OverallEmotionArcPattern =
  | 'RISING_TRAGEDY'
  | 'REDEMPTION_RISE'
  | 'SUSPENSE_ESCALATION'
  | 'MASKED_CONFLICT'
  | 'CATHARTIC_REVERSAL'
  | 'BITTERSWEET_RESOLUTION'
  | 'CYCLICAL_TENSION'
  | 'UNKNOWN';

export interface OverallEmotionArc {
  dominantTone: string;
  arcPattern: OverallEmotionArcPattern;
  emotionalPremise: string;
  openingBaselineEmotion: string;
  climaxSceneId: string | null;
  climaxEventId: string | null;
  climaxEmotionPeak: string;
  closingResidualEmotion: string;
  pacingStrategy: string;
  trace: EmotionTraceMeta;
}

// 2. CharacterEmotionArcs
export type EmotionMaskingStrategy =
  | 'NONE'
  | 'SUPPRESSION'
  | 'FAKE_CALM'
  | 'DECEPTIVE_WARMTH'
  | 'DEFENSIVE_COLDNESS'
  | 'EVASION'
  | 'UNKNOWN';

export type EmotionShiftType =
  | 'BASELINE'
  | 'GRADUAL_BUILD'
  | 'SUDDEN_SPIKE'
  | 'SUPPRESSED_DROP'
  | 'RELEASE'
  | 'REVERSAL'
  | 'LINGERING_AFTERSHOCK'
  | 'UNKNOWN';

export interface CharacterEmotionPoint {
  pointId: string;
  sceneId: string;
  eventId: string | null;
  orderIndex: number;
  surfaceEmotion: string;
  underlyingEmotion: string;
  surfaceMatchesUnderlying: boolean | 'UNKNOWN';
  maskingStrategy: EmotionMaskingStrategy;
  /** 情绪强度：0..100 */
  intensity: number;
  /** 情绪效价：-100（极负）..+100（极正） */
  valence: number;
  /** 唤醒度：0（平静）..100（高度激越） */
  arousal: number;
  shiftType: EmotionShiftType;
  motivationSummary: string;
  trace: EmotionTraceMeta;
}

export interface CharacterEmotionArc {
  arcId: string;
  entityRef: string;
  entityKind: StoryEntityKind;
  displayName: string;
  /** 严格继承 S1 作用域身份键，防止跨场同名人物误合并。 */
  sceneScopedIdentityKey: string;
  overallTrajectorySummary: string;
  dominantInnerConflict: string;
  points: CharacterEmotionPoint[];
  trace: EmotionTraceMeta;
}

// 3. SceneEmotionBeats
export type TensionBand = 'LOW' | 'MEDIUM' | 'HIGH' | 'PEAK' | 'RELEASE' | 'UNKNOWN';

export type RhythmTempo =
  | 'STILL'
  | 'SLOW_BURN'
  | 'BUILDING'
  | 'RAPID_ESCALATION'
  | 'BREATH_HOLD'
  | 'AFTERSHOCK'
  | 'UNKNOWN';

export interface SceneEmotionBeat {
  beatId: string;
  sceneId: string;
  orderIndex: number;
  sceneTitle: string;
  entryEmotion: string;
  peakEmotion: string;
  exitEmotion: string;
  /** 场次戏剧张力：0..100 */
  tensionLevel: number;
  tensionBand: TensionBand;
  rhythmTempo: RhythmTempo;
  primaryConflictAxis: string;
  dramaticIronyGap: string | null;
  keyEventIds: string[];
  featuredEntityRefs: string[];
  subtextTensionNotes: string[];
  trace: EmotionTraceMeta;
}

// 4. EmotionTurningPoints
export type EmotionTurningPointKind =
  | 'ESCALATION'
  | 'CRACK_IN_MASK'
  | 'MISUNDERSTANDING_BREAK'
  | 'TRUTH_REVELATION_SHIFT'
  | 'CLIMAX_RELEASE'
  | 'SUSPENSE_FREEZE';

export interface EmotionTurningPoint {
  turningPointId: string;
  sceneId: string | null;
  triggerEventId: string | null;
  linkedTwistId?: string | null;
  kind: EmotionTurningPointKind;
  affectedEntityRefs: string[];
  emotionBefore: string;
  emotionAfter: string;
  /** 情绪强度变化量：-100..+100 */
  intensityDelta: number;
  onsetType: 'SUDDEN' | 'GRADUAL' | 'UNKNOWN';
  dramaticFunction: string;
  trace: EmotionTraceMeta;
}

// 5. EmotionTransitions
export type EmotionTransitionKind =
  | 'CONTINUOUS_CARRY'
  | 'MOTIVATED_SHIFT'
  | 'CONTRAST_CUT'
  | 'WITHHELD_TENSION'
  | 'SUDDEN_BREAK_RISK'
  | 'UNKNOWN';

export interface EmotionTransition {
  transitionId: string;
  fromSceneId: string;
  toSceneId: string;
  /** 人物 entityRef 或 'SCENE_GLOBAL' */
  entityRef: string;
  fromEmotion: string;
  toEmotion: string;
  intensityDelta: number;
  transitionKind: EmotionTransitionKind;
  bridgingEventId: string | null;
  continuityAssessment: 'SMOOTH' | 'MOTIVATED_JUMP' | 'UNMOTIVATED_JUMP_RISK' | 'UNKNOWN';
  rationale: string;
  trace: EmotionTraceMeta;
}

// 6. AudienceEmotionCurve
export interface AudienceEmotionNode {
  nodeId: string;
  sceneId: string;
  orderIndex: number;
  primaryAudienceEmotion: string;
  empathyTargetRefs: string[];
  suspenseLevel: number;
  tensionLevel: number;
  catharsisLevel: number;
  informationGapDriver: string | null;
  trace: EmotionTraceMeta;
}

// 7. DialogueEmotionCues
export type RestraintLevel = 'OPEN' | 'CONTROLLED' | 'HIGHLY_RESTRAINED' | 'BREAKING' | 'UNKNOWN';

export interface DialogueEmotionCue {
  cueId: string;
  dialogueId: string;
  sceneId: string | null;
  speakerRef: string | null;
  surfaceEmotionTone: string;
  underlyingEmotionTone: string;
  surfaceVsUnderlyingGap: boolean | 'UNKNOWN';
  intensity: number;
  restraintLevel: RestraintLevel;
  verificationStatus?: 'SCRIPT_ORIGINAL' | 'HUMAN_VERIFIED' | 'UNVERIFIED_MACHINE_ASR';
  trace: EmotionTraceMeta;
}

// 8. UnknownsAndAmbiguities
export interface EmotionUnknownEntry {
  unknownId: string;
  category: string;
  description: string;
  missingEvidence: string[];
  scope: FactScope;
  epistemicStatus: 'UNKNOWN';
}

export interface EmotionAmbiguityEntry {
  ambiguityId: string;
  severity: 'CORE' | 'SECONDARY';
  question: string;
  reason: string;
  affectedScopes: string[];
  status: 'OPEN' | 'RESOLVED_BY_USER' | 'DEFERRED';
  requiresUserConfirmation: boolean;
}

export interface EmotionConflictEntry {
  conflictId: string;
  key: string;
  description: string;
  retainedAuthority: AuthorityLevel;
  conflictingAuthority: AuthorityLevel;
  retainedValue: unknown;
  conflictingValue: unknown;
  resolution: string;
  requiresUserConfirmation: boolean;
}

export interface EmotionUnknownsSection {
  unknowns: EmotionUnknownEntry[];
  ambiguities: EmotionAmbiguityEntry[];
  conflicts: EmotionConflictEntry[];
}

// 9. EvidenceLineage
export interface EmotionSegmentRecord {
  segmentId: string;
  segmentIndex: number;
  sceneIds: string[];
  scopeDigest: string;
  reusedFromCache: boolean;
  modelEngine: string;
  segmentArtifactPath?: string;
  processedAt: string;
}

export type EmotionModelStage = 'LOCAL_EMOTION_BEATS' | 'GLOBAL_EMOTION_ARC';

export interface EmotionStageParseDiagnostics {
  stage: EmotionModelStage;
  segmentIndex?: number;
  modelEngine: string;
  rawFieldCount: number;
  mappedFieldCount: number;
  unrecognizedFieldCount: number;
  missingRequiredFieldCount: number;
  aliasMappedCount: number;
  placeholderFallbackCount: number;
  parseSuccessRate: number;
  aliasMappings: AliasMappingEvent[];
  unrecognizedFields: UnmappedFieldRecord[];
  missingRequiredFields: string[];
  rawResponseArtifactPath?: string;
}

export interface EmotionRawModelResponseArtifactRecord {
  stage: EmotionModelStage;
  segmentIndex?: number;
  modelEngine: string;
  artifactPath: string;
  sha256: string;
  byteLength: number;
  capturedAt: string;
}

export interface EmotionEvidenceLineage {
  upstreamStoryGraphId: string;
  upstreamStoryGraphVersion: number;
  upstreamStoryGraphSha256: string;
  envelopeId: string;
  envelopeVersion: number;
  identity: {
    projectId: string;
    workId: string;
    runId: string;
    projectDisplayName: string;
    workDisplayName: string;
    workKind: string;
  };
  segmentRecords: EmotionSegmentRecord[];
  rawModelResponseArtifacts: EmotionRawModelResponseArtifactRecord[];
  stageParseDiagnostics: EmotionStageParseDiagnostics[];
  /** 复用统一 ModelDegradationTelemetry（含 A3-R4 fallbackTrace 与 telemetryAvailability）。 */
  modelExecutionTelemetry: ModelDegradationTelemetry;
  confirmationLedgerVersion: number;
  activeConfirmationIds: string[];
  protectedUserDecisions: Array<{ key: string; authorityLevel: AuthorityLevel; value: unknown }>;
}

// 10. ValidationResults
export interface EmotionValidationCheckItem {
  code: string;
  passed: boolean;
  severity: 'ERROR' | 'WARN' | 'INFO';
  message: string;
}

export interface EmotionSchemaIntegrityResult {
  passed: boolean;
  parseSuccessRate: number;
  rawFieldCount: number;
  mappedFieldCount: number;
  unrecognizedFieldCount: number;
  missingRequiredFieldCount: number;
  aliasMappedCount: number;
  placeholderFallbackCount: number;
  issues: string[];
}

export interface EmotionSemanticCompletenessResult {
  passed: boolean;
  score: number;
  hollowSignals: string[];
  checks: {
    sceneBeatsNotFlatOk: boolean;
    characterArcsHaveEvolutionOk: boolean;
    subtextMaskingReflectedOk: boolean;
    turningPointsGroundedOk: boolean;
    audienceCurvePresentOk: boolean;
    noS3BoundaryLeakageOk: boolean;
  };
}

export interface EmotionValidationResults {
  passed: boolean;
  recommendedStatus: 'COMPLETED' | 'NEEDS_REVIEW' | 'INSUFFICIENT_EVIDENCE' | 'FAILED';
  checks: EmotionValidationCheckItem[];
  consistencyChecks: {
    upstreamStoryGraphReadyOk: boolean;
    sceneCoverageOk: boolean;
    eventReferenceIntegrityOk: boolean;
    characterScopeIsolationOk: boolean;
    noVisualAutoPromotionOk: boolean;
    unverifiedAsrNotFactOk: boolean;
    reverseInnerEmotionUncertaintyOk: boolean;
    curveContinuityOk: boolean;
    userConfirmationsPreservedOk: boolean;
    s3BoundaryCleanOk: boolean;
  };
  schemaIntegrity: EmotionSchemaIntegrityResult;
  semanticCompleteness: EmotionSemanticCompletenessResult;
  degradedFromPrimaryModel: boolean;
  modelDegradation: ModelDegradationTelemetry;
}

export interface EmotionArcGraph {
  schemaVersion: typeof EMOTION_ARC_GRAPH_SCHEMA_VERSION;
  emotionGraphId: string;
  emotionGraphVersion: number;
  createdAt: string;
  updatedAt: string;
  OverallEmotionArc: OverallEmotionArc;
  CharacterEmotionArcs: CharacterEmotionArc[];
  SceneEmotionBeats: SceneEmotionBeat[];
  EmotionTurningPoints: EmotionTurningPoint[];
  EmotionTransitions: EmotionTransition[];
  AudienceEmotionCurve: AudienceEmotionNode[];
  DialogueEmotionCues: DialogueEmotionCue[];
  UnknownsAndAmbiguities: EmotionUnknownsSection;
  EvidenceLineage: EmotionEvidenceLineage;
  ValidationResults: EmotionValidationResults;
}

// ---- S2 统一规范输出契约（Prompt 与 Parser 唯一真相源） ----------------------

export const S2_CANONICAL_OUTPUT_SCHEMA = {
  schemaVersion: EMOTION_ARC_GRAPH_SCHEMA_VERSION,
  arcPatternEnum: [
    'RISING_TRAGEDY',
    'REDEMPTION_RISE',
    'SUSPENSE_ESCALATION',
    'MASKED_CONFLICT',
    'CATHARTIC_REVERSAL',
    'BITTERSWEET_RESOLUTION',
    'CYCLICAL_TENSION',
    'UNKNOWN',
  ] as const,
  maskingStrategyEnum: [
    'NONE',
    'SUPPRESSION',
    'FAKE_CALM',
    'DECEPTIVE_WARMTH',
    'DEFENSIVE_COLDNESS',
    'EVASION',
    'UNKNOWN',
  ] as const,
  shiftTypeEnum: [
    'BASELINE',
    'GRADUAL_BUILD',
    'SUDDEN_SPIKE',
    'SUPPRESSED_DROP',
    'RELEASE',
    'REVERSAL',
    'LINGERING_AFTERSHOCK',
    'UNKNOWN',
  ] as const,
  tensionBandEnum: ['LOW', 'MEDIUM', 'HIGH', 'PEAK', 'RELEASE', 'UNKNOWN'] as const,
  rhythmTempoEnum: ['STILL', 'SLOW_BURN', 'BUILDING', 'RAPID_ESCALATION', 'BREATH_HOLD', 'AFTERSHOCK', 'UNKNOWN'] as const,
  turningPointKindEnum: [
    'ESCALATION',
    'CRACK_IN_MASK',
    'MISUNDERSTANDING_BREAK',
    'TRUTH_REVELATION_SHIFT',
    'CLIMAX_RELEASE',
    'SUSPENSE_FREEZE',
  ] as const,
  transitionKindEnum: [
    'CONTINUOUS_CARRY',
    'MOTIVATED_SHIFT',
    'CONTRAST_CUT',
    'WITHHELD_TENSION',
    'SUDDEN_BREAK_RISK',
    'UNKNOWN',
  ] as const,
  restraintLevelEnum: ['OPEN', 'CONTROLLED', 'HIGHLY_RESTRAINED', 'BREAKING', 'UNKNOWN'] as const,
  stages: {
    LOCAL_EMOTION_BEATS: {
      requiredTopKeys: ['sceneBeats', 'characterPoints', 'dialogueCues'],
      optionalTopKeys: ['localUnknowns', 'localAmbiguities'],
      fields: {
        sceneBeats: {
          type: 'array<object>',
          required: true,
          nested: {
            sceneId: 'string (required, 必须严格引用输入 scenes[].sceneId)',
            entryEmotion: 'string (required)',
            peakEmotion: 'string (required)',
            exitEmotion: 'string (required)',
            tensionLevel: 'number 0..100 (required)',
            tensionBand: 'LOW|MEDIUM|HIGH|PEAK|RELEASE|UNKNOWN (required)',
            rhythmTempo: 'STILL|SLOW_BURN|BUILDING|RAPID_ESCALATION|BREATH_HOLD|AFTERSHOCK|UNKNOWN (required)',
            primaryConflictAxis: 'string (required, 本场核心情绪张力轴，禁止写机位/景别/表演微动作)',
            dramaticIronyGap: 'string|null (optional, 基于 S1 信息差产生的戏剧反讽张力)',
            keyEventIds: 'string[] (required, 引用本分片 S1 events[].eventId)',
            featuredEntityRefs: 'string[] (required, 引用 S1 characters[].entityRef)',
            subtextTensionNotes: 'string[] (optional)',
          },
        },
        characterPoints: {
          type: 'array<object>',
          required: true,
          nested: {
            entityRef: 'string (required, 严格引用 S1 characters[].entityRef)',
            sceneScopedIdentityKey: 'string (required, 严格引用 S1 characters[].sceneScopedIdentityKey)',
            sceneId: 'string (required, 引用输入 scenes[].sceneId)',
            eventId: 'string|null (optional, 引用 S1 events[].eventId)',
            surfaceEmotion: 'string (required, 外在表现情绪)',
            underlyingEmotion: 'string (required, 内在真实情绪；纯反推无依据填 UNKNOWN 或带推断限定)',
            surfaceMatchesUnderlying: 'boolean|"UNKNOWN" (required)',
            maskingStrategy: 'NONE|SUPPRESSION|FAKE_CALM|DECEPTIVE_WARMTH|DEFENSIVE_COLDNESS|EVASION|UNKNOWN (required)',
            intensity: 'number 0..100 (required)',
            valence: 'number -100..100 (required)',
            arousal: 'number 0..100 (required)',
            shiftType: 'BASELINE|GRADUAL_BUILD|SUDDEN_SPIKE|SUPPRESSED_DROP|RELEASE|REVERSAL|LINGERING_AFTERSHOCK|UNKNOWN (required)',
            motivationSummary: 'string (required, 情绪成因，严格基于 S1 剧情事实/潜台词)',
            epistemicStatus: 'FACT|CANDIDATE_INFERENCE|UNKNOWN (optional; 纯反推内心情绪严禁标 FACT)',
          },
        },
        dialogueCues: {
          type: 'array<object>',
          required: true,
          nested: {
            dialogueId: 'string (required, 严格引用输入 S1 dialogueSubtexts[].dialogueId)',
            surfaceEmotionTone: 'string (required)',
            underlyingEmotionTone: 'string (required)',
            surfaceVsUnderlyingGap: 'boolean|"UNKNOWN" (required)',
            intensity: 'number 0..100 (required)',
            restraintLevel: 'OPEN|CONTROLLED|HIGHLY_RESTRAINED|BREAKING|UNKNOWN (required)',
            epistemicStatus: 'FACT|CANDIDATE_INFERENCE|UNKNOWN (optional; UNVERIFIED_MACHINE_ASR 严禁为 FACT)',
          },
        },
        localUnknowns: 'Array<{ unknownId?, category, description, missingEvidence?, sceneId? }>',
        localAmbiguities: 'Array<{ ambiguityId?, severity: CORE|SECONDARY, question, reason, affectedScopes?, requiresUserConfirmation? }>',
      },
    },
    GLOBAL_EMOTION_ARC: {
      requiredTopKeys: [
        'overallEmotionArc',
        'characterArcSummaries',
        'turningPoints',
        'transitions',
        'audienceEmotionCurve',
      ],
      optionalTopKeys: ['unknowns', 'ambiguities'],
      fields: {
        overallEmotionArc: {
          type: 'object',
          required: true,
          nested: {
            dominantTone: 'string (required, 全剧主导情绪基调，禁止写机位/镜头指令)',
            arcPattern: 'RISING_TRAGEDY|REDEMPTION_RISE|SUSPENSE_ESCALATION|MASKED_CONFLICT|CATHARTIC_REVERSAL|BITTERSWEET_RESOLUTION|CYCLICAL_TENSION|UNKNOWN (required)',
            emotionalPremise: 'string (required)',
            openingBaselineEmotion: 'string (required)',
            climaxSceneId: 'string|null (required, 引用全剧情绪高潮场次 sceneId)',
            climaxEventId: 'string|null (required, 引用对应高潮 S1 eventId)',
            climaxEmotionPeak: 'string (required)',
            closingResidualEmotion: 'string (required)',
            pacingStrategy: 'string (required, 全剧情绪起伏节奏策略，不含时长秒数或镜头分镜)',
          },
        },
        characterArcSummaries: {
          type: 'array<object>',
          required: true,
          nested: {
            entityRef: 'string (required, 严格引用 S1 CharacterProfiles[].entityRef)',
            sceneScopedIdentityKey: 'string (required, 严格引用 S1 CharacterProfiles[].sceneScopedIdentityKey)',
            overallTrajectorySummary: 'string (required)',
            dominantInnerConflict: 'string (required)',
          },
        },
        turningPoints: {
          type: 'array<object>',
          required: true,
          nested: {
            turningPointId: 'string (optional)',
            sceneId: 'string|null (required)',
            triggerEventId: 'string|null (required, 必须引用真实 S1 eventId；无法唯一确定填 null)',
            linkedTwistId: 'string|null (optional, 对应 S1 PlotTwistsAndRevelations[].itemId)',
            kind: 'ESCALATION|CRACK_IN_MASK|MISUNDERSTANDING_BREAK|TRUTH_REVELATION_SHIFT|CLIMAX_RELEASE|SUSPENSE_FREEZE (required)',
            affectedEntityRefs: 'string[] (required)',
            emotionBefore: 'string (required)',
            emotionAfter: 'string (required)',
            intensityDelta: 'number -100..100 (required)',
            onsetType: 'SUDDEN|GRADUAL|UNKNOWN (required)',
            dramaticFunction: 'string (required)',
          },
        },
        transitions: {
          type: 'array<object>',
          required: true,
          nested: {
            fromSceneId: 'string (required)',
            toSceneId: 'string (required)',
            entityRef: 'string (required, 角色 entityRef 或 "SCENE_GLOBAL")',
            fromEmotion: 'string (required)',
            toEmotion: 'string (required)',
            intensityDelta: 'number -100..100 (required)',
            transitionKind: 'CONTINUOUS_CARRY|MOTIVATED_SHIFT|CONTRAST_CUT|WITHHELD_TENSION|SUDDEN_BREAK_RISK|UNKNOWN (required)',
            bridgingEventId: 'string|null (optional)',
            continuityAssessment: 'SMOOTH|MOTIVATED_JUMP|UNMOTIVATED_JUMP_RISK|UNKNOWN (required)',
            rationale: 'string (required)',
          },
        },
        audienceEmotionCurve: {
          type: 'array<object>',
          required: true,
          nested: {
            sceneId: 'string (required)',
            primaryAudienceEmotion: 'string (required)',
            empathyTargetRefs: 'string[] (required)',
            suspenseLevel: 'number 0..100 (required)',
            tensionLevel: 'number 0..100 (required)',
            catharsisLevel: 'number 0..100 (required)',
            informationGapDriver: 'string|null (optional)',
          },
        },
        unknowns: 'Array<{ unknownId?, category, description, missingEvidence?, scope? }>',
        ambiguities: 'Array<{ ambiguityId?, severity: CORE|SECONDARY, question, reason, affectedScopes?, requiresUserConfirmation? }>',
      },
    },
  },
} as const;

export function buildS2StageSchemaPromptBlock(stage: EmotionModelStage): string {
  const spec = S2_CANONICAL_OUTPUT_SCHEMA.stages[stage];
  return [
    `【S2 统一规范 JSON 输出 Schema（${stage} · 必须严格使用以下精确字段名，禁止自造别名）】`,
    `必填顶层键：${spec.requiredTopKeys.join(', ')}`,
    `可选顶层键：${spec.optionalTopKeys.join(', ')}`,
    '字段结构定义：',
    JSON.stringify(spec.fields, null, 2),
  ].join('\n');
}

// ---- 第五层：确定性质量校验与边界守护（Layer 5） ----------------------------

/** S3 表演调度 / 机位镜头越界检测正则（防止 S2 越界输出分镜机位或 S5 视频提示词） */
const S3_OR_S5_BOUNDARY_LEAK_RE =
  /(推近特写|拉远全景|航拍俯冲|手持跟拍|升格慢镜头|摇臂推拉|焦点切换|景深虚化|85mm|50mm|35mm|24fps|4K\s*电影感|摄影机(?:缓缓)?(?:推近|拉远|环绕|俯拍)|打光(?:方案|采用)|补光灯|Prompt:|--ar\s+\d+:\d+)/i;

function scanS3BoundaryLeakage(graph: EmotionArcGraph): string[] {
  const fields: Array<{ path: string; text: string }> = [
    { path: 'OverallEmotionArc.dominantTone', text: graph.OverallEmotionArc.dominantTone },
    { path: 'OverallEmotionArc.emotionalPremise', text: graph.OverallEmotionArc.emotionalPremise },
    { path: 'OverallEmotionArc.pacingStrategy', text: graph.OverallEmotionArc.pacingStrategy },
    ...graph.SceneEmotionBeats.map((b) => ({
      path: `SceneEmotionBeats[${b.sceneId}].primaryConflictAxis`,
      text: b.primaryConflictAxis,
    })),
    ...graph.CharacterEmotionArcs.flatMap((a) => [
      { path: `CharacterEmotionArcs[${a.entityRef}].overallTrajectorySummary`, text: a.overallTrajectorySummary },
      ...a.points.map((p) => ({
        path: `CharacterEmotionArcs[${a.entityRef}].points[${p.pointId}].motivationSummary`,
        text: p.motivationSummary,
      })),
    ]),
    ...graph.EmotionTurningPoints.map((tp) => ({
      path: `EmotionTurningPoints[${tp.turningPointId}].dramaticFunction`,
      text: tp.dramaticFunction,
    })),
  ];

  const hits: string[] = [];
  for (const f of fields) {
    if (!f.text) continue;
    const m = f.text.match(S3_OR_S5_BOUNDARY_LEAK_RE);
    if (m) {
      hits.push(`${f.path} 命中越界词「${m[0]}」`);
    }
  }
  return hits;
}

export function validateEmotionArcGraph(
  graph: EmotionArcGraph,
  storyGraph: StoryUnderstandingGraph,
  envelope: UnifiedStoryFactsEnvelope,
  stageDiagnostics?: EmotionStageParseDiagnostics[],
): EmotionValidationResults {
  const checks: EmotionValidationCheckItem[] = [];
  const diagnostics = stageDiagnostics ?? graph.EvidenceLineage.stageParseDiagnostics ?? [];
  const validEventIds = new Set(storyGraph.StoryEvents.map((e) => e.eventId));
  const validSceneIds = new Set(envelope.scenes.map((s) => s.sceneId));
  const visualIds = new Set(envelope.visualCharacterInstances.map((v) => v.visualInstanceId));
  const candidateIds = new Set(envelope.characterIdentityCandidates.map((c) => c.candidateId));
  const unverifiedAsrDialogueIds = new Set(
    envelope.dialogues
      .filter((d) => d.verificationStatus === 'UNVERIFIED_MACHINE_ASR')
      .map((d) => d.dialogueId),
  );
  const isReverseOnly = envelope.sourceSummary.primaryInputKind === 'reverse_video';

  // 1. 上游 S1 剧情图谱就绪性校验（禁止绕过 S1 NEEDS_REVIEW / FAILED 强行 COMPLETED）
  const upstreamStatus = storyGraph.ValidationResults.recommendedStatus;
  const upstreamStoryGraphReadyOk = upstreamStatus === 'COMPLETED';
  checks.push({
    code: 'UPSTREAM_STORY_GRAPH_READY',
    passed: upstreamStoryGraphReadyOk,
    severity: upstreamStatus === 'FAILED' ? 'ERROR' : upstreamStoryGraphReadyOk ? 'INFO' : 'WARN',
    message: upstreamStoryGraphReadyOk
      ? `上游 S1 图谱 ${storyGraph.graphId}（v${storyGraph.graphVersion}）校验通过`
      : `上游 S1 图谱处于 ${upstreamStatus} 状态，S2 不得绕过上游门禁直接放行 COMPLETED`,
  });

  // 2. 场次覆盖完整性
  const coveredScenes = new Set(graph.SceneEmotionBeats.map((b) => b.sceneId));
  const missingScenes = [...validSceneIds].filter((id) => !coveredScenes.has(id));
  const unknownSceneBeats = graph.SceneEmotionBeats.filter((b) => validSceneIds.size > 0 && !validSceneIds.has(b.sceneId));
  const sceneCoverageOk = missingScenes.length === 0 && unknownSceneBeats.length === 0 && graph.SceneEmotionBeats.length > 0;
  checks.push({
    code: 'SCENE_COVERAGE',
    passed: sceneCoverageOk,
    severity: unknownSceneBeats.length > 0 ? 'ERROR' : sceneCoverageOk ? 'INFO' : 'WARN',
    message: sceneCoverageOk
      ? `全部 ${graph.SceneEmotionBeats.length} 个场次均已生成情绪节拍`
      : unknownSceneBeats.length > 0
        ? `检测到 ${unknownSceneBeats.length} 条越界场次引用：${unknownSceneBeats.map((b) => b.sceneId).join('、')}`
        : `缺少 ${missingScenes.length} 个场次的情绪节拍：${missingScenes.join('、')}`,
  });

  // 3. 事件引用完整性（climaxEventId / turningPoints / sceneBeats.keyEventIds / points.eventId）
  const brokenEventRefs: string[] = [];
  if (graph.OverallEmotionArc.climaxEventId && !validEventIds.has(graph.OverallEmotionArc.climaxEventId)) {
    brokenEventRefs.push(`OverallEmotionArc.climaxEventId=${graph.OverallEmotionArc.climaxEventId}`);
  }
  for (const tp of graph.EmotionTurningPoints) {
    if (tp.triggerEventId && !validEventIds.has(tp.triggerEventId)) {
      brokenEventRefs.push(`${tp.turningPointId}.triggerEventId=${tp.triggerEventId}`);
    }
  }
  for (const beat of graph.SceneEmotionBeats) {
    for (const eid of beat.keyEventIds) {
      if (!validEventIds.has(eid)) brokenEventRefs.push(`${beat.beatId}.keyEventId=${eid}`);
    }
  }
  for (const arc of graph.CharacterEmotionArcs) {
    for (const p of arc.points) {
      if (p.eventId && !validEventIds.has(p.eventId)) {
        brokenEventRefs.push(`${arc.arcId}/${p.pointId}.eventId=${p.eventId}`);
      }
    }
  }
  const eventReferenceIntegrityOk = brokenEventRefs.length === 0;
  checks.push({
    code: 'EVENT_REFERENCE_INTEGRITY',
    passed: eventReferenceIntegrityOk,
    severity: eventReferenceIntegrityOk ? 'INFO' : 'ERROR',
    message: eventReferenceIntegrityOk
      ? '全部情绪拐点、高潮锚点与人物情绪点均绑定有效 S1 事件 ID'
      : `检测到 ${brokenEventRefs.length} 处无效 S1 事件引用：${brokenEventRefs.slice(0, 5).join('、')}`,
  });

  // 4. 人物作用域隔离检查（严禁跨场同名误合并）
  const seenScopedKeys = new Set<string>();
  let dupScoped = false;
  for (const arc of graph.CharacterEmotionArcs) {
    if (seenScopedKeys.has(arc.sceneScopedIdentityKey)) dupScoped = true;
    seenScopedKeys.add(arc.sceneScopedIdentityKey);
  }
  const s1ScopedKeys = new Set(storyGraph.CharacterProfiles.map((p) => p.sceneScopedIdentityKey));
  const missingScopedKeys = [...s1ScopedKeys].filter((k) => !seenScopedKeys.has(k));
  const characterScopeIsolationOk =
    !dupScoped &&
    graph.CharacterEmotionArcs.every((a) => Boolean(a.entityRef && a.sceneScopedIdentityKey)) &&
    missingScopedKeys.length === 0;
  checks.push({
    code: 'CHARACTER_SCOPE_ISOLATION',
    passed: characterScopeIsolationOk,
    severity: dupScoped ? 'ERROR' : characterScopeIsolationOk ? 'INFO' : 'WARN',
    message: characterScopeIsolationOk
      ? `全部 ${graph.CharacterEmotionArcs.length} 条人物情绪弧线保持 S1 作用域身份键唯一隔离`
      : dupScoped
        ? '检测到重复的 sceneScopedIdentityKey（存在跨场同名误合并风险）'
        : `缺失 ${missingScopedKeys.length} 个 S1 人物作用域情绪弧线：${missingScopedKeys.join('、')}`,
  });

  // 5. 视觉实例防自动升级为正式角色
  const promotedVisual = graph.CharacterEmotionArcs.filter(
    (a) => (visualIds.has(a.entityRef) || candidateIds.has(a.entityRef)) && a.entityKind === 'FORMAL_CHARACTER',
  );
  const noVisualAutoPromotionOk = promotedVisual.length === 0;
  checks.push({
    code: 'NO_VISUAL_AUTO_PROMOTION',
    passed: noVisualAutoPromotionOk,
    severity: noVisualAutoPromotionOk ? 'INFO' : 'ERROR',
    message: noVisualAutoPromotionOk
      ? '反推视觉实例/候选身份均保持隔离，未升级为正式角色情绪弧线'
      : `检测到违规自动升级正式角色：${promotedVisual.map((p) => p.entityRef).join('、')}`,
  });

  // 6. 未经人工核对的机器 ASR 对白情绪线索不得升级为 FACT
  const badAsrCues = graph.DialogueEmotionCues.filter(
    (c) => unverifiedAsrDialogueIds.has(c.dialogueId) && c.trace.epistemicStatus === 'FACT',
  );
  const unverifiedAsrNotFactOk = badAsrCues.length === 0;
  checks.push({
    code: 'UNVERIFIED_ASR_UNCERTAINTY',
    passed: unverifiedAsrNotFactOk,
    severity: unverifiedAsrNotFactOk ? 'INFO' : 'ERROR',
    message: unverifiedAsrNotFactOk
      ? '未经人工核对的机器 ASR 对白情绪线索均保留不确定性，未冒充 FACT'
      : `检测到 ${badAsrCues.length} 条未核对 ASR 情绪线索被误标为 FACT`,
  });

  // 7. 纯反推视频模式下，人物隐藏内心情绪（表里不一或不可直接观察的心理动机）不得标为 FACT
  const badReverseInnerPoints = isReverseOnly
    ? graph.CharacterEmotionArcs.flatMap((a) => a.points).filter(
        (p) =>
          p.trace.epistemicStatus === 'FACT' &&
          p.underlyingEmotion.trim() !== 'UNKNOWN' &&
          (p.surfaceMatchesUnderlying === false || p.underlyingEmotion.trim() !== p.surfaceEmotion.trim()),
      )
    : [];
  const reverseInnerEmotionUncertaintyOk = badReverseInnerPoints.length === 0;
  checks.push({
    code: 'REVERSE_INNER_EMOTION_UNCERTAINTY',
    passed: reverseInnerEmotionUncertaintyOk,
    severity: reverseInnerEmotionUncertaintyOk ? 'INFO' : 'ERROR',
    message: reverseInnerEmotionUncertaintyOk
      ? '反推模式人物内心情绪推断严格保持 CANDIDATE_INFERENCE / UNKNOWN，未伪装成直接观察事实'
      : `反推模式下检测到 ${badReverseInnerPoints.length} 条不可观察的内心情绪被误标为 FACT`,
  });

  // 8. 情绪数值范围与连续性检查
  const outOfRangePoints = graph.CharacterEmotionArcs.flatMap((a) => a.points).filter(
    (p) =>
      p.intensity < 0 ||
      p.intensity > 100 ||
      p.valence < -100 ||
      p.valence > 100 ||
      p.arousal < 0 ||
      p.arousal > 100,
  );
  const unmotivatedBreaks = graph.EmotionTransitions.filter(
    (t) => t.continuityAssessment === 'UNMOTIVATED_JUMP_RISK',
  );
  const curveContinuityOk = outOfRangePoints.length === 0 && unmotivatedBreaks.length === 0;
  checks.push({
    code: 'CURVE_CONTINUITY',
    passed: curveContinuityOk,
    severity: outOfRangePoints.length > 0 ? 'ERROR' : unmotivatedBreaks.length > 0 ? 'WARN' : 'INFO',
    message: curveContinuityOk
      ? `全部 ${graph.EmotionTransitions.length} 条场间情绪过渡数值合法且连续性合理`
      : outOfRangePoints.length > 0
        ? `存在 ${outOfRangePoints.length} 条人物情绪点超出合法数值边界`
        : `检测到 ${unmotivatedBreaks.length} 处无事件支撑的剧烈情绪断层（需复核）：${unmotivatedBreaks
            .map((t) => `${t.entityRef}:${t.fromSceneId}->${t.toSceneId}(Δ${t.intensityDelta})`)
            .join('、')}`,
  });

  // 9. P1/P2 用户确认保护
  const activeConfIds = new Set(envelope.confirmationsApplied.activeConfirmationIds);
  const lineageConfIds = new Set(graph.EvidenceLineage.activeConfirmationIds);
  const userConfirmationsPreservedOk = [...activeConfIds].every((id) => lineageConfIds.has(id));
  checks.push({
    code: 'USER_CONFIRMATIONS_PRESERVED',
    passed: userConfirmationsPreservedOk,
    severity: userConfirmationsPreservedOk ? 'INFO' : 'ERROR',
    message: userConfirmationsPreservedOk
      ? `已完整继承并保护 ${activeConfIds.size} 条用户确认记录`
      : '部分生效中的用户确认未纳入 S2 情绪曲线证据血缘',
  });

  // 10. S3 / S5 边界隔离校验
  const s3LeakHits = scanS3BoundaryLeakage(graph);
  const s3BoundaryCleanOk = s3LeakHits.length === 0;
  checks.push({
    code: 'S3_BOUNDARY_ISOLATION',
    passed: s3BoundaryCleanOk,
    severity: s3BoundaryCleanOk ? 'INFO' : 'WARN',
    message: s3BoundaryCleanOk
      ? 'S2 输出严格聚焦情绪曲线与戏剧张力，未越界混入 S3 镜头机位或 S5 视频提示词'
      : `检测到 ${s3LeakHits.length} 处 S3/S5 越界表述（需人工复核）：${s3LeakHits.slice(0, 3).join('；')}`,
  });

  // 11. 结构解析完整性（schemaIntegrity）
  const aggRawFields = diagnostics.reduce((s, d) => s + d.rawFieldCount, 0);
  const aggMappedFields = diagnostics.reduce((s, d) => s + d.mappedFieldCount, 0);
  const aggUnrecognized = diagnostics.reduce((s, d) => s + d.unrecognizedFieldCount, 0);
  const aggMissingReq = diagnostics.reduce((s, d) => s + d.missingRequiredFieldCount, 0);
  const aggAliasMapped = diagnostics.reduce((s, d) => s + d.aliasMappedCount, 0);
  const aggPlaceholders = diagnostics.reduce((s, d) => s + d.placeholderFallbackCount, 0);
  const parseSuccessRate =
    aggRawFields > 0 ? Math.round((aggMappedFields / aggRawFields) * 1000) / 1000 : 1;
  const schemaIssues: string[] = [];
  if (diagnostics.length > 0 && aggRawFields > 0 && parseSuccessRate < 0.5) {
    schemaIssues.push(`S2 模型输出字段解析命中率过低（${Math.round(parseSuccessRate * 100)}%）`);
  }
  if (aggMissingReq >= 5) {
    schemaIssues.push(`关键必填字段缺失达 ${aggMissingReq} 处`);
  }
  const severeSchemaCorruption =
    diagnostics.length > 0 && aggRawFields >= 6 && parseSuccessRate < 0.25 && aggMissingReq >= 3;
  const schemaIntegrity: EmotionSchemaIntegrityResult = {
    passed: !severeSchemaCorruption && schemaIssues.length === 0,
    parseSuccessRate,
    rawFieldCount: aggRawFields,
    mappedFieldCount: aggMappedFields,
    unrecognizedFieldCount: aggUnrecognized,
    missingRequiredFieldCount: aggMissingReq,
    aliasMappedCount: aggAliasMapped,
    placeholderFallbackCount: aggPlaceholders,
    issues: schemaIssues,
  };
  checks.push({
    code: severeSchemaCorruption ? 'SCHEMA_INTEGRITY_SEVERE' : schemaIssues.length > 0 ? 'SCHEMA_INTEGRITY_WARN' : 'SCHEMA_INTEGRITY',
    passed: schemaIntegrity.passed,
    severity: severeSchemaCorruption ? 'ERROR' : schemaIssues.length > 0 ? 'WARN' : 'INFO',
    message: schemaIntegrity.passed
      ? `S2 结构解析完整（命中率 ${Math.round(parseSuccessRate * 100)}%，别名兼容 ${aggAliasMapped} 处）`
      : `S2 结构解析异常：${schemaIssues.join('；')}`,
  });

  // 12. 反空洞语义完整性校验（semanticCompleteness · 6 项）
  const distinctSceneTensions = new Set(graph.SceneEmotionBeats.map((b) => Math.round(b.tensionLevel)));
  const sceneBeatsNotFlatOk =
    graph.SceneEmotionBeats.length < 3 ||
    distinctSceneTensions.size >= 2 ||
    new Set(graph.SceneEmotionBeats.map((b) => b.peakEmotion)).size >= 2;

  const formalArcs = graph.CharacterEmotionArcs.filter((a) => a.entityKind === 'FORMAL_CHARACTER');
  const allPointsCount = formalArcs.reduce((s, a) => s + a.points.length, 0);
  // 只有当存在至少一位跨 >=2 场出现的正式角色时，才要求多场情绪演变；
  // 若各正式角色仅各自出现于单场（如跨场同名不同人 张明@SCN_01 vs 张明@SCN_02），仅要求均具备有效情绪节点。
  const formalSceneCounts = new Map<string, Set<string>>();
  for (const ev of storyGraph.StoryEvents) {
    if (!ev.sceneId) continue;
    for (const ref of ev.participants) {
      if (!formalSceneCounts.has(ref)) formalSceneCounts.set(ref, new Set());
      formalSceneCounts.get(ref)!.add(ev.sceneId);
    }
  }
  const hasMultiSceneFormalChar = formalArcs.some((a) => (formalSceneCounts.get(a.entityRef)?.size ?? 0) >= 2);
  const characterArcsHaveEvolutionOk =
    isReverseOnly ||
    formalArcs.length === 0 ||
    (hasMultiSceneFormalChar
      ? allPointsCount > 0 &&
        formalArcs.some(
          (a) =>
            a.points.length >= 2 &&
            (new Set(a.points.map((p) => p.surfaceEmotion)).size >= 2 ||
              new Set(a.points.map((p) => p.underlyingEmotion)).size >= 2 ||
              new Set(a.points.map((p) => Math.round(p.intensity))).size >= 2),
        )
      : allPointsCount >= formalArcs.length) ||
    envelope.scenes.length < 2;

  const s1SubtextGaps = storyGraph.NarrativeSegments.flatMap((s) => s.dialogueSubtexts).filter(
    (d) => d.surfaceVsIntentGap === true,
  );
  const s2MaskOrGapDetected =
    graph.DialogueEmotionCues.some((c) => c.surfaceVsUnderlyingGap === true) ||
    graph.CharacterEmotionArcs.some((a) =>
      a.points.some((p) => p.surfaceMatchesUnderlying === false || (p.maskingStrategy !== 'NONE' && p.maskingStrategy !== 'UNKNOWN')),
    );
  const subtextMaskingReflectedOk = isReverseOnly || s1SubtextGaps.length === 0 || s2MaskOrGapDetected;

  const hasSubstantialStoryDrama =
    storyGraph.PlotTwistsAndRevelations.length > 0 ||
    storyGraph.StoryEvents.some((e) => e.dramaticTags.includes('TURNING_POINT') || e.dramaticTags.includes('REVELATION'));
  const turningPointsGroundedOk =
    !hasSubstantialStoryDrama ||
    (graph.EmotionTurningPoints.length > 0 &&
      graph.EmotionTurningPoints.every((tp) => tp.emotionBefore.trim() !== tp.emotionAfter.trim() || tp.intensityDelta !== 0));

  const audienceCurvePresentOk = graph.AudienceEmotionCurve.length >= Math.min(1, envelope.scenes.length);
  const noS3BoundaryLeakageOk = s3BoundaryCleanOk;

  const hollowSignals: string[] = [];
  if (!sceneBeatsNotFlatOk) hollowSignals.push('多场剧本 SceneEmotionBeats 全部扁平同值，缺乏情绪起伏设计');
  if (!characterArcsHaveEvolutionOk) hollowSignals.push('多场剧本正式角色缺少情绪弧线点或全剧情绪无变化');
  if (!subtextMaskingReflectedOk) hollowSignals.push('上游 S1 已识别潜台词/表里不一，但 S2 未体现表层与底层情绪落差');
  if (!turningPointsGroundedOk) hollowSignals.push('上游存在反转或转折事件，但 S2 缺失有效情绪拐点');
  if (!audienceCurvePresentOk) hollowSignals.push('缺少观众共情与悬念张力曲线（AudienceEmotionCurve 为空）');
  if (!noS3BoundaryLeakageOk) hollowSignals.push('S2 情绪说明中混入 S3 镜头机位或 S5 视频提示词越界指令');

  const semanticChecksMap = {
    sceneBeatsNotFlatOk,
    characterArcsHaveEvolutionOk,
    subtextMaskingReflectedOk,
    turningPointsGroundedOk,
    audienceCurvePresentOk,
    noS3BoundaryLeakageOk,
  };
  const semanticPassCount = Object.values(semanticChecksMap).filter(Boolean).length;
  const semanticCompleteness: EmotionSemanticCompletenessResult = {
    passed: hollowSignals.length === 0,
    score: Math.round((semanticPassCount / 6) * 1000) / 1000,
    hollowSignals,
    checks: semanticChecksMap,
  };
  checks.push({
    code: 'SEMANTIC_COMPLETENESS',
    passed: semanticCompleteness.passed,
    severity: hollowSignals.length >= 4 ? 'ERROR' : hollowSignals.length > 0 ? 'WARN' : 'INFO',
    message: semanticCompleteness.passed
      ? 'S2 反空洞情绪语义完整性 6 项检查全部通过'
      : `S2 情绪语义完整性校验未通过（${semanticPassCount}/6）：${hollowSignals.join('；')}`,
  });

  // 13. 模型降级观测与高权重阶段降级质量门禁（与 S1 + A3-R4 同源）
  const modelDegradation: ModelDegradationTelemetry =
    graph.EvidenceLineage.modelExecutionTelemetry ??
    buildModelDegradationTelemetry(
      diagnostics.map((d): ModelStageExecutionRecord => {
        const degraded = isLightweightFallbackEngine(d.modelEngine);
        return {
          stage: d.stage === 'GLOBAL_EMOTION_ARC' ? 'GLOBAL_SYNTHESIS' : 'LOCAL_CHUNK',
          ...(d.segmentIndex !== undefined ? { chunkIndex: d.segmentIndex } : {}),
          expectedPrimaryModel: DEFAULT_EXPECTED_PRIMARY_GEMINI_MODEL,
          actualModelEngine: d.modelEngine,
          degradedFromPrimaryModel: degraded,
          isHighWeightStage: d.stage === 'GLOBAL_EMOTION_ARC',
          telemetryAvailability: 'UNAVAILABLE',
        };
      }),
    );

  if (modelDegradation.degradedFromPrimaryModel) {
    if (modelDegradation.highWeightStageDegraded) {
      const degradedGaps: string[] = [];
      if (!isReverseOnly && formalArcs.length >= 3) {
        const emptyFormalArcs = formalArcs.filter((a) => a.points.length === 0);
        if (emptyFormalArcs.length > 0) {
          degradedGaps.push(
            `高权重全局情绪综合阶段降级导致 ${emptyFormalArcs.length}/${formalArcs.length} 名正式角色缺失情绪节点（${emptyFormalArcs
              .map((a) => a.displayName)
              .join('、')}）`,
          );
        }
      }
      if (!isReverseOnly && envelope.scenes.length >= 4 && graph.EmotionTurningPoints.length === 0) {
        degradedGaps.push('高权重阶段降级导致多场剧本情绪拐点为空');
      }
      if (degradedGaps.length > 0) {
        checks.push({
          code: 'MODEL_DEGRADATION_QUALITY_RISK',
          passed: false,
          severity: 'WARN',
          message: `S2 高权重阶段发生主模型降级且检测到覆盖缺口：${degradedGaps.join('；')}，拒绝自动放行 COMPLETED`,
        });
      } else {
        checks.push({
          code: 'MODEL_DEGRADATION_HIGH_WEIGHT_WARNING',
          passed: true,
          severity: 'WARN',
          message: `S2 高权重阶段发生主模型降级（实际执行：${modelDegradation.actualModelEngines.join('、')}），已保留降级质量告警`,
        });
      }
    } else {
      checks.push({
        code: 'MODEL_DEGRADATION_OBSERVED',
        passed: true,
        severity: 'INFO',
        message: `S2 局部情绪节拍阶段发生主模型降级（${modelDegradation.degradedCallCount}/${modelDegradation.totalCallCount} 次），全局综合阶段仍由主模型完成`,
      });
    }
  }

  // 14. 核心歧义与用户确认冲突门禁
  const hasOpenCoreAmbiguity = graph.UnknownsAndAmbiguities.ambiguities.some(
    (a) => a.severity === 'CORE' && a.status === 'OPEN',
  );
  const hasUnresolvedConflict = graph.UnknownsAndAmbiguities.conflicts.some((c) => c.requiresUserConfirmation);
  if (hasOpenCoreAmbiguity) {
    checks.push({
      code: 'OPEN_CORE_AMBIGUITY',
      passed: false,
      severity: 'WARN',
      message: '存在未确认的核心情绪基调歧义，必须输出 NEEDS_REVIEW 请求用户确认',
    });
  }
  if (hasUnresolvedConflict) {
    checks.push({
      code: 'USER_CONFIRMATION_OR_TONE_CONFLICT',
      passed: false,
      severity: 'WARN',
      message: '存在与用户 P1/P2 确认基调冲突的情绪设计项，已保留用户高权威决定并标记 NEEDS_REVIEW',
    });
  }

  const hasHardError = checks.some((c) => !c.passed && c.severity === 'ERROR');
  const hasWarnFailure = checks.some((c) => !c.passed && c.severity === 'WARN');

  let recommendedStatus: EmotionValidationResults['recommendedStatus'] = 'COMPLETED';
  if (storyGraph.StoryEvents.length === 0 && envelope.scenes.length === 0) {
    recommendedStatus = 'INSUFFICIENT_EVIDENCE';
  } else if (hasHardError) {
    recommendedStatus = 'FAILED';
  } else if (
    !upstreamStoryGraphReadyOk ||
    hasOpenCoreAmbiguity ||
    hasUnresolvedConflict ||
    !semanticCompleteness.passed ||
    !schemaIntegrity.passed ||
    hasWarnFailure
  ) {
    recommendedStatus = 'NEEDS_REVIEW';
  }

  return {
    passed: !hasHardError && upstreamStoryGraphReadyOk && semanticCompleteness.passed && schemaIntegrity.passed,
    recommendedStatus,
    checks,
    consistencyChecks: {
      upstreamStoryGraphReadyOk,
      sceneCoverageOk,
      eventReferenceIntegrityOk,
      characterScopeIsolationOk,
      noVisualAutoPromotionOk,
      unverifiedAsrNotFactOk,
      reverseInnerEmotionUncertaintyOk,
      curveContinuityOk,
      userConfirmationsPreservedOk,
      s3BoundaryCleanOk,
    },
    schemaIntegrity,
    semanticCompleteness,
    degradedFromPrimaryModel: modelDegradation.degradedFromPrimaryModel,
    modelDegradation,
  };
}

// ---- 独立持久化目录（严格隔离于 E1-C publish / runs 与 S1 story_understanding） ----

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

/**
 * S2 专属工作区目录：
 *   `<labRoot>/_director_kernel/<workId>/director_pipeline/emotion_arc/`
 */
export function resolveEmotionArcPipelineDir(activeRoot: string, workIdOrAuditKey: string): string {
  const safeKey = assertSafeReverseStorageId(workIdOrAuditKey);
  const { rootDir } = resolveReverseLabRootDir(activeRoot);
  const target = path.join(rootDir, '_director_kernel', safeKey, 'director_pipeline', 'emotion_arc');
  return assertWithinRoot(rootDir, target, 'S2 独立情绪曲线管线目录');
}

export function persistEmotionSegmentCache(
  activeRoot: string,
  workIdOrAuditKey: string,
  segmentIndex: number,
  scopeDigest: string,
  payload: unknown,
): string {
  const baseDir = resolveEmotionArcPipelineDir(activeRoot, workIdOrAuditKey);
  const safeDigest = scopeDigest.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || 'nodigest';
  const filePath = assertWithinRoot(
    baseDir,
    path.join(baseDir, 'segments', `seg_${segmentIndex}_${safeDigest}.json`),
    'S2 分片情绪缓存',
  );
  atomicWriteJson(filePath, payload);
  return filePath;
}

export function loadEmotionSegmentCache<T>(
  activeRoot: string,
  workIdOrAuditKey: string,
  segmentIndex: number,
  scopeDigest: string,
): { filePath: string; data: T } | null {
  const baseDir = resolveEmotionArcPipelineDir(activeRoot, workIdOrAuditKey);
  const safeDigest = scopeDigest.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || 'nodigest';
  const filePath = assertWithinRoot(
    baseDir,
    path.join(baseDir, 'segments', `seg_${segmentIndex}_${safeDigest}.json`),
    'S2 分片情绪缓存',
  );
  if (!fs.existsSync(filePath)) return null;
  try {
    return { filePath, data: JSON.parse(fs.readFileSync(filePath, 'utf8')) as T };
  } catch {
    return null;
  }
}

export function persistEmotionRawModelResponse(
  activeRoot: string,
  workIdOrAuditKey: string,
  runId: string,
  stage: EmotionModelStage,
  modelEngine: string,
  rawText: string,
  segmentIndex?: number,
): EmotionRawModelResponseArtifactRecord {
  const baseDir = resolveEmotionArcPipelineDir(activeRoot, workIdOrAuditKey);
  const safeRun = runId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'run';
  const sha = crypto.createHash('sha256').update(rawText, 'utf8').digest('hex');
  const idxTag = segmentIndex !== undefined ? `_seg${segmentIndex}` : '';
  const filePath = assertWithinRoot(
    baseDir,
    path.join(baseDir, 'raw_responses', `${safeRun}_${stage.toLowerCase()}${idxTag}_${sha.slice(0, 10)}.json`),
    'S2 原始模型响应留存',
  );
  const capturedAt = new Date().toISOString();
  atomicWriteJson(filePath, {
    stage,
    ...(segmentIndex !== undefined ? { segmentIndex } : {}),
    modelEngine,
    capturedAt,
    sha256: sha,
    byteLength: Buffer.byteLength(rawText, 'utf8'),
    rawText,
  });
  return {
    stage,
    ...(segmentIndex !== undefined ? { segmentIndex } : {}),
    modelEngine,
    artifactPath: filePath,
    sha256: sha,
    byteLength: Buffer.byteLength(rawText, 'utf8'),
    capturedAt,
  };
}

export function persistEmotionArcGraph(
  activeRoot: string,
  workIdOrAuditKey: string,
  graph: EmotionArcGraph,
): { pipelineDir: string; versionedPath: string; latestPath: string } {
  const pipelineDir = resolveEmotionArcPipelineDir(activeRoot, workIdOrAuditKey);
  const safeRun = graph.EvidenceLineage.identity.runId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36) || 'run';
  const versionedPath = assertWithinRoot(
    pipelineDir,
    path.join(pipelineDir, `emotion_arc_v${graph.emotionGraphVersion}_${safeRun}.json`),
    'S2 版本化情绪图谱快照',
  );
  const latestPath = assertWithinRoot(
    pipelineDir,
    path.join(pipelineDir, 'emotion_arc_latest.json'),
    'S2 最新情绪图谱指针',
  );
  atomicWriteJson(versionedPath, graph);
  atomicWriteJson(latestPath, {
    schemaVersion: EMOTION_ARC_GRAPH_SCHEMA_VERSION,
    emotionGraphId: graph.emotionGraphId,
    emotionGraphVersion: graph.emotionGraphVersion,
    updatedAt: graph.updatedAt,
    versionedPath,
    graph,
  });
  return { pipelineDir, versionedPath, latestPath };
}

export function loadLatestEmotionArcGraph(
  activeRoot: string,
  workIdOrAuditKey: string,
): EmotionArcGraph | null {
  try {
    const pipelineDir = resolveEmotionArcPipelineDir(activeRoot, workIdOrAuditKey);
    const latestPath = path.join(pipelineDir, 'emotion_arc_latest.json');
    if (!fs.existsSync(latestPath)) return null;
    const raw = JSON.parse(fs.readFileSync(latestPath, 'utf8')) as { graph?: EmotionArcGraph };
    if (raw?.graph?.schemaVersion === EMOTION_ARC_GRAPH_SCHEMA_VERSION) {
      return raw.graph;
    }
    return null;
  } catch {
    return null;
  }
}
