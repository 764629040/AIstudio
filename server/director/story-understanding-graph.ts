/**
 * AI 导演 · S1 完整剧情理解图谱契约（StoryUnderstandingGraph）与独立持久化（V2 阶段 A3）。
 *
 * 落盘目录（严格独立于 E1-C 的 publish / runs / current_run.json）：
 *   <labRoot>/_director_kernel/<workId>/director_pipeline/story_understanding/
 *     ├─ chunks/chunk_<index>_<digest>.json
 *     ├─ story_understanding_v<version>_<runId>.json   （不可变历史快照）
 *     └─ story_understanding_latest.json               （最新复用指针）
 *
 * 契约铁律：
 * - 13 个核心结构区块齐全，绝不只输出一段故事摘要；
 * - 每项核心结论都携带可回溯 TraceMeta（sourceFactIds / sourceId / evidenceRefs / epistemicStatus / authorityLevel / scope / version）；
 * - 严禁将反推视觉人物实例（VI）升级为正式角色，严禁将时间先后（BEFORE）冒充因果（CAUSES），严禁覆盖 P1/P2 用户确认。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { GeminiFallbackTrace } from '../ai-channel.ts';
import { assertSafeReverseStorageId, resolveReverseLabRootDir } from '../reverse-storage.ts';
import type {
  AuthorityLevel,
  EpistemicStatus,
  EvidenceRef,
  FactScope,
  SourceArtifactFingerprint,
  UnifiedStoryFactsEnvelope,
} from './facts-envelope.ts';
import { assertWithinRoot } from './project-identity.ts';

export const STORY_GRAPH_SCHEMA_VERSION = 'aistudio.story_understanding_graph.v1' as const;

export interface StoryTraceMeta {
  /** 回溯至 UnifiedStoryFactsEnvelope 的事件/对白/场景/人物 ID 集合。 */
  sourceFactIds: string[];
  sourceId: string;
  evidenceRefs: EvidenceRef[];
  epistemicStatus: EpistemicStatus;
  authorityLevel: AuthorityLevel;
  scope: FactScope;
  version: number;
  confidence?: number;
}

// 1. StoryOverview
export interface StoryOverview {
  logline: string;
  backgroundAndSetting: string;
  corePremise: string;
  mainPlotline: string;
  subPlotlines: string[];
  dramaticStructure: {
    setup: string;
    development: string;
    conflict: string;
    climax: string;
    resolution: string;
  };
  episodeContinuity: {
    previousEpisodeLink: string | null;
    nextEpisodeHook: string | null;
    continuityNotes: string[];
  };
  sceneFunctions: Array<{
    sceneId: string;
    narrativeRole: string;
    storyContribution: string;
    evidenceRefs: EvidenceRef[];
  }>;
  trace: StoryTraceMeta;
}

// 2. StoryArcs
export interface StoryArc {
  arcId: string;
  arcType: 'MAIN' | 'SUBPLOT' | 'CHARACTER';
  title: string;
  protagonistRefs: string[];
  goalEvolution: Array<{
    sceneId: string;
    goal: string;
    status: 'PURSUING' | 'BLOCKED' | 'SHIFTED' | 'ACHIEVED' | 'FAILED' | 'UNKNOWN';
  }>;
  turningEventIds: string[];
  trace: StoryTraceMeta;
}

// 3. StoryEvents
export type StoryEventDramaticTag =
  | 'CONFLICT'
  | 'REVELATION'
  | 'TURNING_POINT'
  | 'SUSPENSE'
  | 'SETUP'
  | 'PAYOFF';

export type StoryFactClassification =
  | 'DIRECT_OBSERVATION'
  | 'SCRIPT_FACT'
  | 'AI_INFERENCE'
  | 'UNKNOWN';

export interface UnderstoodStoryEvent {
  eventId: string;
  sourceEventIds: string[];
  sceneId: string | null;
  timeWindow: string;
  whatHappened: string;
  participants: string[];
  directCause: {
    summary: string | null;
    epistemicStatus: EpistemicStatus;
    evidenceRefs: EvidenceRef[];
  };
  consequences: string[];
  downstreamImpact: string;
  dramaticTags: StoryEventDramaticTag[];
  factClassification: StoryFactClassification;
  trace: StoryTraceMeta;
}

// 4. EventRelations
export type StoryEventRelationType =
  | 'BEFORE'
  | 'CAUSES'
  | 'ENABLES'
  | 'REVEALS'
  | 'CONTRADICTS'
  | 'ESCALATES'
  | 'RESOLVES'
  | 'FORESHADOWS'
  | 'PAYS_OFF'
  | 'UNKNOWN';

export interface CausalDowngradeAuditRecord {
  auditId: string;
  relationId: string;
  sourceEventId: string;
  targetEventId: string;
  originalRelationType: StoryEventRelationType;
  downgradedRelationType: 'BEFORE';
  originalEpistemicStatus: EpistemicStatus;
  downgradedEpistemicStatus: 'UNKNOWN' | 'CANDIDATE_INFERENCE';
  originalRationale: string;
  sanitizedRationale: string;
  reason: string;
  unknownId: string;
}

export interface UnderstoodEventRelation {
  relationId: string;
  sourceEventId: string;
  targetEventId: string;
  relationType: StoryEventRelationType;
  rationale: string;
  /** true 表示仅反映时间先后顺序，绝非因果边。 */
  isTemporalOnly: boolean;
  /** 若该边由无充分证据的 CAUSES 降级为 BEFORE，则记录原始模型措辞与降级前后审计信息。 */
  causalDowngradeAudit?: CausalDowngradeAuditRecord;
  trace: StoryTraceMeta;
}

// 5. CharacterProfiles
export type StoryEntityKind =
  | 'FORMAL_CHARACTER'
  | 'VISUAL_INSTANCE'
  | 'IDENTITY_CANDIDATE'
  | 'UNKNOWN_SPEAKER';

export interface UnderstoodCharacterProfile {
  entityRef: string;
  entityKind: StoryEntityKind;
  displayName: string;
  /** 防止跨场同名人物误合并的上下文作用域身份键（如 `CHAR_xxx` 或 `张明@SCN_01`）。 */
  sceneScopedIdentityKey: string;
  currentGoal: {
    summary: string | null;
    epistemicStatus: EpistemicStatus;
  };
  goalChanges: Array<{
    sceneId: string;
    triggerEventId?: string;
    beforeGoal: string;
    afterGoal: string;
    epistemicStatus: EpistemicStatus;
  }>;
  coreConflicts: string[];
  trueAttitudes: Array<{
    targetRef: string;
    surfaceAttitude: string;
    trueAttitude: string;
    evidenceRefs: EvidenceRef[];
    epistemicStatus: EpistemicStatus;
  }>;
  motives: Array<{
    motive: string;
    epistemicStatus: EpistemicStatus;
    evidenceRefs: EvidenceRef[];
  }>;
  trace: StoryTraceMeta;
}

// 6. CharacterKnowledgeStates
export interface CharacterKnowledgeState {
  stateId: string;
  characterRef: string;
  sceneId: string;
  eventId?: string;
  knows: string[];
  doesNotKnow: string[];
  misconceptions: string[];
  informationAsymmetryWith: Array<{
    otherRef: string;
    asymmetrySummary: string;
  }>;
  audienceKnowsMoreThanCharacter: string[];
  characterKnowsMoreThanAudience: string[];
  trace: StoryTraceMeta;
}

// 7. RelationshipEvolution
export interface RelationshipEvolutionNode {
  evolutionId: string;
  fromRef: string;
  toRef: string;
  isFormalRelation: boolean;
  stageSceneId: string;
  triggerEventId?: string;
  beforeState: string;
  afterState: string;
  tensionLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'BREAKING' | 'UNKNOWN';
  impactOnSubsequentPlot: string;
  trace: StoryTraceMeta;
}

// 8. NarrativeSegments（含语境潜台词、欺骗/隐瞒/试探与言行矛盾）
export type SubtextIntentGapType =
  | 'NONE'
  | 'CONCEALMENT'
  | 'PROBING'
  | 'DECEPTION'
  | 'EVASION'
  | 'IRONY'
  | 'UNKNOWN';

export interface DialogueSubtextAnalysis {
  dialogueId: string;
  sceneId: string | null;
  speakerRef: string | null;
  literalText: string;
  contextualMeaning: string;
  trueIntent: string | null;
  surfaceVsIntentGap: boolean | 'UNKNOWN';
  deceptionOrConcealmentType: SubtextIntentGapType;
  actionContradiction?: string | null;
  verificationStatus?: 'SCRIPT_ORIGINAL' | 'HUMAN_VERIFIED' | 'UNVERIFIED_MACHINE_ASR';
  trace: StoryTraceMeta;
}

export interface NarrativeSegmentNode {
  segmentId: string;
  chunkIndex: number;
  title: string;
  sceneIds: string[];
  eventIds: string[];
  narrativeFunction: string;
  openingState: string;
  turningPoint: string;
  endingState: string;
  dialogueSubtexts: DialogueSubtextAnalysis[];
  trace: StoryTraceMeta;
}

// 9. PlotTwistsAndRevelations
export interface PlotTwistOrRevelation {
  itemId: string;
  kind: 'TWIST' | 'REVELATION' | 'FORESHADOW_PAYOFF' | 'SUSPENSE_HOLD';
  sceneId: string | null;
  triggerEventId: string;
  summary: string;
  priorExpectation: string;
  newTruth: string;
  affectedCharacterRefs: string[];
  trace: StoryTraceMeta;
}

// 10. EmotionTriggers（仅剧情层面情绪事实与候选解释，不含 S2 曲线与 S3 表演设计）
export interface StoryEmotionTrigger {
  triggerId: string;
  characterRef: string;
  sceneId: string | null;
  triggerEventId: string;
  emotionBefore: string;
  emotionAfter: string;
  onsetType: 'SUDDEN' | 'GRADUAL' | 'UNKNOWN';
  surfaceExpression: string;
  underlyingEmotion: string;
  surfaceMatchesUnderlying: boolean | 'UNKNOWN';
  trace: StoryTraceMeta;
}

// 11. UnknownsAndAmbiguities
export interface StoryUnknownEntry {
  unknownId: string;
  category: string;
  description: string;
  missingEvidence: string[];
  scope: FactScope;
  epistemicStatus: 'UNKNOWN';
}

export interface StoryAmbiguityEntry {
  ambiguityId: string;
  severity: 'CORE' | 'SECONDARY';
  question: string;
  reason: string;
  affectedScopes: string[];
  status: 'OPEN' | 'RESOLVED_BY_USER' | 'DEFERRED';
  requiresUserConfirmation: boolean;
}

export interface StoryConflictEntry {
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

export interface UnknownsAndAmbiguitiesSection {
  unknowns: StoryUnknownEntry[];
  ambiguities: StoryAmbiguityEntry[];
  conflicts: StoryConflictEntry[];
}

// 12. EvidenceLineage
export interface StoryChunkRecord {
  chunkId: string;
  chunkIndex: number;
  sceneIds: string[];
  scopeDigest: string;
  reusedFromCache: boolean;
  modelEngine: string;
  chunkArtifactPath?: string;
  processedAt: string;
}

export interface AliasMappingEvent {
  path: string;
  canonicalField: string;
  sourceField: string;
  conflictDetected?: boolean;
  conflictingFields?: string[];
}

export interface UnmappedFieldRecord {
  path: string;
  fieldName: string;
}

export interface StageRawSignalSummary {
  rawEventCount: number;
  rawEventRelationCount: number;
  rawDialogueSubtextCount: number;
  rawKnowledgeStateCount: number;
  rawRelationshipEvolutionCount: number;
  rawPlotTwistCount: number;
  rawCharacterProfileWithGoalOrMotiveCount: number;
  rawHasNonEmptySubtext: boolean;
}

export interface StageParseDiagnostics {
  stage: 'LOCAL_CHUNK' | 'CROSS_SCENE' | 'GLOBAL_SYNTHESIS';
  chunkIndex?: number;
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
  rawSignalSummary: StageRawSignalSummary;
  rawResponseArtifactPath?: string;
}

export interface RawModelResponseArtifactRecord {
  stage: 'LOCAL_CHUNK' | 'CROSS_SCENE' | 'GLOBAL_SYNTHESIS';
  chunkIndex?: number;
  modelEngine: string;
  artifactPath: string;
  sha256: string;
  byteLength: number;
  capturedAt: string;
}

export type ModelTelemetryAvailability = 'AVAILABLE' | 'UNAVAILABLE';

export interface ModelStageExecutionRecord {
  stage: 'LOCAL_CHUNK' | 'CROSS_SCENE' | 'GLOBAL_SYNTHESIS';
  chunkIndex?: number;
  expectedPrimaryModel: string;
  actualModelEngine: string;
  degradedFromPrimaryModel: boolean;
  isHighWeightStage: boolean;
  /** 底层是否提供了真实 fallbackTrace；缺失时为 UNAVAILABLE，严禁伪造 HTTP 错误原因。 */
  telemetryAvailability: ModelTelemetryAvailability;
  /** 底层通道透传的真实降级与失败尝试轨迹（仅 AVAILABLE 时存在）。 */
  fallbackTrace?: GeminiFallbackTrace;
  degradationReason?: string;
}

export interface ModelDegradationTelemetry {
  expectedPrimaryModel: string;
  actualModelEngines: string[];
  degradedFromPrimaryModel: boolean;
  degradedCallCount: number;
  totalCallCount: number;
  degradationRate: number;
  highWeightStageDegraded: boolean;
  degradedStages: Array<'LOCAL_CHUNK' | 'CROSS_SCENE' | 'GLOBAL_SYNTHESIS'>;
  degradationReasons: string[];
  /** 聚合底层遥测可用性：全阶段具备轨迹为 AVAILABLE，全缺失为 UNAVAILABLE，部分具备为 PARTIAL。 */
  telemetryAvailability: 'AVAILABLE' | 'PARTIAL' | 'UNAVAILABLE';
  /** 仅基于真实 fallbackTrace.attempts 聚合的错误类别计数（缺失轨迹时绝不伪造）。 */
  errorCategoryCounts?: Record<string, number>;
  stageExecutions: ModelStageExecutionRecord[];
}

export interface ReverseNarrativeOverreachViolation {
  fieldPath: string;
  category:
    | 'UNOBSERVED_THIRD_PARTY_IDENTITY'
    | 'UNVERIFIED_TRANSACTION_OR_ORG'
    | 'UNVERIFIED_MOTIVE'
    | 'UNOBSERVED_CAUSALITY'
    | 'CANDIDATE_AS_FORMAL_IDENTITY'
    | 'UNVERIFIED_ASR_AS_CONFIRMED_FACT';
  matchedClause: string;
  matchedPattern: string;
}

export interface EvidenceLineageSection {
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
  sourceArtifacts: SourceArtifactFingerprint[];
  chunkRecords: StoryChunkRecord[];
  confirmationLedgerVersion: number;
  activeConfirmationIds: string[];
  protectedUserDecisions: Array<{ key: string; authorityLevel: AuthorityLevel; value: unknown }>;
  /** 各层模型原始响应审计落盘记录（严禁只保留 sanitize 后对象）。 */
  rawModelResponseArtifacts?: RawModelResponseArtifactRecord[];
  /** 各层结构解析与别名映射诊断报告。 */
  stageParseDiagnostics?: StageParseDiagnostics[];
  /** 各阶段模型实际执行与主模型降级观测记录（NEW-P1-1）。 */
  modelExecutionTelemetry?: ModelDegradationTelemetry;
  /** 反推/无证据 CAUSES 降级为 BEFORE 的完整前后对照审计记录（NEW-P1-3）。 */
  causalDowngradeAudits?: CausalDowngradeAuditRecord[];
}

// 13. ValidationResults
export interface StoryValidationCheckItem {
  code: string;
  passed: boolean;
  severity: 'ERROR' | 'WARN' | 'INFO';
  message: string;
}

export interface SchemaIntegrityResult {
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

export interface SemanticCompletenessResult {
  passed: boolean;
  score: number;
  hollowSignals: string[];
  checks: {
    eventsNotAllSceneTitlesOk: boolean;
    eventRelationsNotDroppedOk: boolean;
    characterGoalsAndMotivesNotDroppedOk: boolean;
    dialogueSubtextsNotDroppedOk: boolean;
    knowledgeStatesNotAllUnknownRefOk: boolean;
    relationshipEvolutionNotAllCollapsedOk: boolean;
    plotTwistsNotPlaceholderOk: boolean;
    mainPlotlineNoUngroundedReverseFactOk: boolean;
  };
}

export interface StoryValidationResults {
  passed: boolean;
  recommendedStatus: 'COMPLETED' | 'NEEDS_REVIEW' | 'INSUFFICIENT_EVIDENCE' | 'FAILED';
  checks: StoryValidationCheckItem[];
  consistencyChecks: {
    characterConsistencyOk: boolean;
    eventRelationConsistencyOk: boolean;
    timelineConsistencyOk: boolean;
    knowledgeConsistencyOk: boolean;
    plotContinuityOk: boolean;
    evidenceGroundingOk: boolean;
    noVisualAutoPromotionOk: boolean;
    noTemporalAsCausalOk: boolean;
    userConfirmationsPreservedOk: boolean;
    unverifiedAsrNotFactOk: boolean;
  };
  /** 结构解析质量独立结果（A3-Fix 新增）。 */
  schemaIntegrity?: SchemaIntegrityResult;
  /** 语义完整性与反空洞校验独立结果（A3-Fix 新增）。 */
  semanticCompleteness?: SemanticCompletenessResult;
  /** 是否发生过主模型向轻量回退模型的降级（NEW-P1-1）。 */
  degradedFromPrimaryModel?: boolean;
  /** 模型降级观测与高权重阶段降级详情（NEW-P1-1）。 */
  modelDegradation?: ModelDegradationTelemetry;
  /** 反推模式下全局叙事字段的认识论越界审计结果（NEW-P1-3）。 */
  reverseNarrativeAudit?: {
    passed: boolean;
    scannedFieldCount: number;
    violations: ReverseNarrativeOverreachViolation[];
  };
}

// ---- S1 统一规范字段契约（Prompt 与 Parser 唯一真相源） ---------------------

export interface CanonicalFieldSpec {
  type: string;
  required: boolean;
  enumValues?: readonly string[];
  idRefRule?: string;
  nullOrUnknownRule?: string;
  acceptedLegacyAliases?: readonly string[];
}

export const S1_CANONICAL_OUTPUT_SCHEMA = {
  schemaVersion: STORY_GRAPH_SCHEMA_VERSION,
  epistemicEnum: ['FACT', 'CANDIDATE_INFERENCE', 'UNKNOWN'] as const,
  dramaticTagEnum: ['CONFLICT', 'REVELATION', 'TURNING_POINT', 'SUSPENSE', 'SETUP', 'PAYOFF'] as const,
  factClassificationEnum: ['DIRECT_OBSERVATION', 'SCRIPT_FACT', 'AI_INFERENCE', 'UNKNOWN'] as const,
  relationTypeEnum: [
    'BEFORE',
    'CAUSES',
    'ENABLES',
    'REVEALS',
    'CONTRADICTS',
    'ESCALATES',
    'RESOLVES',
    'FORESHADOWS',
    'PAYS_OFF',
    'UNKNOWN',
  ] as const,
  subtextGapEnum: ['NONE', 'CONCEALMENT', 'PROBING', 'DECEPTION', 'EVASION', 'IRONY', 'UNKNOWN'] as const,
  tensionLevelEnum: ['LOW', 'MEDIUM', 'HIGH', 'BREAKING', 'UNKNOWN'] as const,
  twistKindEnum: ['TWIST', 'REVELATION', 'FORESHADOW_PAYOFF', 'SUSPENSE_HOLD'] as const,
  arcTypeEnum: ['MAIN', 'SUBPLOT', 'CHARACTER'] as const,
  goalStatusEnum: ['PURSUING', 'BLOCKED', 'SHIFTED', 'ACHIEVED', 'FAILED', 'UNKNOWN'] as const,
  onsetTypeEnum: ['SUDDEN', 'GRADUAL', 'UNKNOWN'] as const,
  ambiguitySeverityEnum: ['CORE', 'SECONDARY'] as const,
  stages: {
    LOCAL_CHUNK: {
      requiredTopKeys: ['rollingSummary', 'globalImpactDetected', 'segment', 'events', 'dialogueSubtexts'],
      optionalTopKeys: ['knowledgeStates', 'emotionTriggers', 'localUnknowns', 'localAmbiguities'],
      fields: {
        rollingSummary: { type: 'string', required: true, nullOrUnknownRule: '反推模式不得将未核对ASR或不可观察动机写成既定事实' },
        globalImpactDetected: { type: 'boolean', required: true },
        segment: {
          type: 'object',
          required: true,
          nested: {
            segmentId: 'string (optional)',
            title: 'string (required)',
            narrativeFunction: 'string (required)',
            openingState: 'string (required)',
            turningPoint: 'string (required)',
            endingState: 'string (required)',
            confidence: 'number 0..1 (optional)',
          },
        },
        events: {
          type: 'array<object>',
          required: true,
          nested: {
            eventId: 'string (required, 优先沿用输入 events[].eventId)',
            sourceEventIds: 'string[] (optional, 引用输入 events[].eventId)',
            sceneId: 'string|null (required, 必须引用输入 scenes[].sceneId；无法确认填 null)',
            timeWindow: 'string (optional)',
            whatHappened: 'string (required, 具体剧情发生经过，禁止只复写场次标题)',
            participants: 'string[] (required, 必须引用 scopedEntities[].entityRef)',
            directCause: '{ summary: string|null, epistemicStatus: FACT|CANDIDATE_INFERENCE|UNKNOWN } (required)',
            consequences: 'string[] (required)',
            downstreamImpact: 'string (required)',
            dramaticTags: 'CONFLICT|REVELATION|TURNING_POINT|SUSPENSE|SETUP|PAYOFF[] (required)',
            factClassification: 'DIRECT_OBSERVATION|SCRIPT_FACT|AI_INFERENCE|UNKNOWN (required)',
            epistemicStatus: 'FACT|CANDIDATE_INFERENCE|UNKNOWN (optional)',
            confidence: 'number 0..1 (optional)',
          },
        },
        dialogueSubtexts: {
          type: 'array<object>',
          required: true,
          nested: {
            dialogueId: 'string (required, 必须严格引用输入 dialogues[].dialogueId)',
            contextualMeaning: 'string (required, 结合语境后的真实含义)',
            trueIntent: 'string|null (required, 说话人真实意图；无法判断填 null)',
            surfaceVsIntentGap: 'boolean|"UNKNOWN" (required)',
            deceptionOrConcealmentType: 'NONE|CONCEALMENT|PROBING|DECEPTION|EVASION|IRONY|UNKNOWN (required)',
            actionContradiction: 'string|null (optional, 言行矛盾依据；无则 null)',
            epistemicStatus: 'FACT|CANDIDATE_INFERENCE|UNKNOWN (optional; UNVERIFIED_MACHINE_ASR 严禁为 FACT)',
            confidence: 'number 0..1 (optional)',
          },
        },
        knowledgeStates: {
          type: 'array<object>',
          required: false,
          nested: {
            stateId: 'string (optional)',
            characterRef: 'string (required, 必须引用 scopedEntities[].entityRef；未知说话人填 UNKNOWN)',
            sceneId: 'string (required, 引用 scenes[].sceneId)',
            eventId: 'string (optional, 引用 events[].eventId)',
            knows: 'string[] (required)',
            doesNotKnow: 'string[] (required)',
            misconceptions: 'string[] (optional)',
            informationAsymmetryWith: 'Array<{ otherRef: string, asymmetrySummary: string }> (optional)',
            audienceKnowsMoreThanCharacter: 'string[] (optional)',
            characterKnowsMoreThanAudience: 'string[] (optional)',
          },
        },
        emotionTriggers: {
          type: 'array<object>',
          required: false,
          nested: {
            triggerId: 'string (optional)',
            characterRef: 'string (required, 引用 scopedEntities[].entityRef)',
            sceneId: 'string|null (required)',
            triggerEventId: 'string (required, 引用本分片 events[].eventId)',
            emotionBefore: 'string (required)',
            emotionAfter: 'string (required)',
            onsetType: 'SUDDEN|GRADUAL|UNKNOWN (required)',
            surfaceExpression: 'string (required)',
            underlyingEmotion: 'string (required)',
            surfaceMatchesUnderlying: 'boolean|"UNKNOWN" (required)',
          },
        },
        localUnknowns: {
          type: 'array<object>',
          required: false,
          nested: {
            unknownId: 'string (optional)',
            category: 'string (required)',
            description: 'string (required)',
            missingEvidence: 'string[] (optional)',
            sceneId: 'string (optional)',
          },
        },
        localAmbiguities: {
          type: 'array<object>',
          required: false,
          nested: {
            ambiguityId: 'string (optional)',
            severity: 'CORE|SECONDARY (required; 仅当存在互斥且必须由用户二选一拍板的关键冲突时填 CORE；剧情留白/幕后人未知/伏笔悬念请放 localUnknowns)',
            question: 'string (required)',
            reason: 'string (required)',
            affectedScopes: 'string[] (optional)',
            requiresUserConfirmation: 'boolean (optional)',
          },
        },
      },
    },
    CROSS_SCENE: {
      requiredTopKeys: ['eventRelations', 'relationshipEvolution', 'knowledgeStates', 'plotTwists'],
      optionalTopKeys: ['unknowns', 'ambiguities'],
      fields: {
        eventRelations: {
          type: 'array<object>',
          required: true,
          nested: {
            relationId: 'string (optional)',
            sourceEventId: 'string (required, 必须引用输入 chunks[].events[].eventId)',
            targetEventId: 'string (required, 必须引用输入 chunks[].events[].eventId 且不等于 sourceEventId)',
            relationType: 'BEFORE|CAUSES|ENABLES|REVEALS|CONTRADICTS|ESCALATES|RESOLVES|FORESHADOWS|PAYS_OFF|UNKNOWN (required)',
            rationale: 'string (required, 独立证据理由；纯先后填时间顺序说明)',
            isTemporalOnly: 'boolean (required; 仅先后关系必须为 true)',
            epistemicStatus: 'FACT|CANDIDATE_INFERENCE|UNKNOWN (optional)',
            confidence: 'number 0..1 (optional)',
          },
        },
        relationshipEvolution: {
          type: 'array<object>',
          required: true,
          nested: {
            evolutionId: 'string (optional)',
            fromRef: 'string (required, 引用 scopedEntities[].entityRef)',
            toRef: 'string (required, 引用 scopedEntities[].entityRef)',
            isFormalRelation: 'boolean (required; 涉及 VISUAL_INSTANCE/IDENTITY_CANDIDATE 必须 false)',
            stageSceneId: 'string (required, 关系变化发生的关键场次 sceneId)',
            triggerEventId: 'string (optional, 触发关系变化的 eventId)',
            beforeState: 'string (required, 变化前关系状态)',
            afterState: 'string (required, 变化后关系状态)',
            tensionLevel: 'LOW|MEDIUM|HIGH|BREAKING|UNKNOWN (required)',
            impactOnSubsequentPlot: 'string (required, 对后续剧情的具体影响)',
          },
        },
        knowledgeStates: {
          type: 'array<object>',
          required: true,
          nested: {
            stateId: 'string (optional)',
            characterRef: 'string (required, 引用 scopedEntities[].entityRef)',
            sceneId: 'string (required, 引用 scenes[].sceneId)',
            eventId: 'string (optional)',
            knows: 'string[] (required)',
            doesNotKnow: 'string[] (required)',
            misconceptions: 'string[] (optional)',
            informationAsymmetryWith: 'Array<{ otherRef: string, asymmetrySummary: string }> (optional)',
          },
        },
        plotTwists: {
          type: 'array<object>',
          required: true,
          nested: {
            itemId: 'string (optional)',
            kind: 'TWIST|REVELATION|FORESHADOW_PAYOFF|SUSPENSE_HOLD (required)',
            sceneId: 'string|null (required, 揭示发生场次)',
            triggerEventId: 'string|null (required, 必须引用对应场次的真实 eventId；无法唯一确定填 null)',
            summary: 'string (required)',
            priorExpectation: 'string (required, 揭示前观众/人物原有预期)',
            newTruth: 'string (required, 揭示后的新真相；未知填 UNKNOWN)',
            affectedCharacterRefs: 'string[] (required, 引用 scopedEntities[].entityRef)',
          },
        },
        unknowns: 'Array<{ unknownId?, category, description, missingEvidence?, scope? }> (剧情刻意留白、幕后人物未知、未揭示伏笔、结尾悬念、暂未明说的动机默认放此处)',
        ambiguities: 'Array<{ ambiguityId?, severity: CORE|SECONDARY, question, reason, affectedScopes?, requiresUserConfirmation? }> (仅互斥关键身份冲突、双源矛盾或需用户拍板的未决分支填 CORE)',
      },
    },
    GLOBAL_SYNTHESIS: {
      requiredTopKeys: ['overview', 'arcs', 'characterProfiles'],
      optionalTopKeys: ['unknowns', 'ambiguities'],
      fields: {
        overview: {
          type: 'object',
          required: true,
          nested: {
            logline: 'string (required; 反推模式严禁把未观察到的第三方身份/交易/因果写成既定事实)',
            backgroundAndSetting: 'string (required, 缺失填 UNKNOWN)',
            corePremise: 'string (required, 核心前提/核心悬念，缺失填 UNKNOWN)',
            mainPlotline: 'string (required, 全剧主线；反推模式严禁将未核对ASR/未观察动机/未证实交易或因果写成既定事实，必须保留推断限定)',
            subPlotlines: 'string[] (required)',
            dramaticStructure: '{ setup, development, conflict, climax, resolution } (均为 string，缺失填 UNKNOWN；反推模式严禁越界断言未证实调查/交易/身份)',
            episodeContinuity: '{ previousEpisodeLink: string|null, nextEpisodeHook: string|null, continuityNotes: string[] }',
            sceneFunctions: 'Array<{ sceneId: string, narrativeRole: string, storyContribution: string }> (覆盖全片所有场次)',
          },
        },
        arcs: {
          type: 'array<object>',
          required: true,
          nested: {
            arcId: 'string (optional)',
            arcType: 'MAIN|SUBPLOT|CHARACTER (required)',
            title: 'string (required)',
            protagonistRefs: 'string[] (required, 引用 scopedEntities[].entityRef)',
            goalEvolution: 'Array<{ sceneId: string, goal: string, status: PURSUING|BLOCKED|SHIFTED|ACHIEVED|FAILED|UNKNOWN }> (required)',
            turningEventIds: 'string[] (required, 引用真实 eventId)',
          },
        },
        characterProfiles: {
          type: 'array<object>',
          required: true,
          nested: {
            entityRef: 'string (required, 必须严格匹配 scopedEntities[].entityRef)',
            sceneScopedIdentityKey: 'string (required, 必须严格匹配 scopedEntities[].sceneScopedIdentityKey)',
            currentGoal: '{ summary: string|null, epistemicStatus: FACT|CANDIDATE_INFERENCE|UNKNOWN } (required)',
            goalChanges: 'Array<{ sceneId, triggerEventId?, beforeGoal, afterGoal, epistemicStatus }>',
            coreConflicts: 'string[] (required)',
            trueAttitudes: 'Array<{ targetRef, surfaceAttitude, trueAttitude, epistemicStatus }>',
            motives: 'Array<{ motive: string, epistemicStatus: FACT|CANDIDATE_INFERENCE|UNKNOWN }>',
          },
        },
        unknowns: 'Array<{ unknownId?, category, description, missingEvidence?, scope? }> (剧情刻意留白、幕后人物未知、未揭示伏笔、结尾悬念默认放此处)',
        ambiguities: 'Array<{ ambiguityId?, severity: CORE|SECONDARY, question, reason, affectedScopes?, requiresUserConfirmation? }> (仅互斥关键身份冲突、双源矛盾或需用户拍板的未决分支填 CORE)',
      },
    },
  },
} as const;

/** 根据统一规范 Schema 生成嵌入 Prompt 的精确字段契约文本（保证 Prompt 与 Parser 同源一致）。 */
export function buildS1StageSchemaPromptBlock(
  stage: 'LOCAL_CHUNK' | 'CROSS_SCENE' | 'GLOBAL_SYNTHESIS',
): string {
  const spec = S1_CANONICAL_OUTPUT_SCHEMA.stages[stage];
  return [
    `【统一规范 JSON 输出 Schema（${stage} · 必须严格使用以下精确字段名，禁止自造别名）】`,
    `必填顶层键：${spec.requiredTopKeys.join(', ')}`,
    `可选顶层键：${spec.optionalTopKeys.join(', ')}`,
    '字段结构定义：',
    JSON.stringify(spec.fields, null, 2),
  ].join('\n');
}

export interface StoryUnderstandingGraph {
  schemaVersion: typeof STORY_GRAPH_SCHEMA_VERSION;
  graphId: string;
  graphVersion: number;
  createdAt: string;
  updatedAt: string;
  StoryOverview: StoryOverview;
  StoryArcs: StoryArc[];
  StoryEvents: UnderstoodStoryEvent[];
  EventRelations: UnderstoodEventRelation[];
  CharacterProfiles: UnderstoodCharacterProfile[];
  CharacterKnowledgeStates: CharacterKnowledgeState[];
  RelationshipEvolution: RelationshipEvolutionNode[];
  NarrativeSegments: NarrativeSegmentNode[];
  PlotTwistsAndRevelations: PlotTwistOrRevelation[];
  EmotionTriggers: StoryEmotionTrigger[];
  UnknownsAndAmbiguities: UnknownsAndAmbiguitiesSection;
  EvidenceLineage: EvidenceLineageSection;
  ValidationResults: StoryValidationResults;
}

// ---- 第五层：确定性质量校验与反空洞语义完整性复核（Layer 5） ---------------

const TWIST_PLACEHOLDER_PATTERNS = new Set(['此前预期', '揭示的新事实', '关键剧情揭示']);

interface ReverseOverreachRule {
  category: ReverseNarrativeOverreachViolation['category'];
  pattern: RegExp;
  label: string;
  /** 若 true，仅“身份未知”不足以对冲职业/角色越界断言（需要明确推断限定词如疑似/推测/可能） */
  requireInferenceHedge?: boolean;
}

const REVERSE_NARRATIVE_OVERREACH_RULES: ReverseOverreachRule[] = [
  // 1. 未观察到的第三方身份
  {
    category: 'UNOBSERVED_THIRD_PARTY_IDENTITY',
    pattern: /(?:第三方|神秘)?(?:调查人员|侦探|警探|警察|刑警|卧底|杀手|特工|审讯人员|接头人|幕后主使|犯罪团伙|黑帮成员)/,
    label: '未观察到的第三方职业/身份角色断言',
    requireInferenceHedge: true,
  },
  // 2. 未证实的交易、交接或组织关系
  {
    category: 'UNVERIFIED_TRANSACTION_OR_ORG',
    pattern: /完成了?(?:一次)?(?:秘密的?)?[‘'“"]?(?:换箱|交接|交易)[’'”"]?(?:操作|过程)?/,
    label: '未证实的换箱/交接/交易完成断言',
    requireInferenceHedge: true,
  },
  {
    category: 'UNVERIFIED_TRANSACTION_OR_ORG',
    pattern: /(?:秘密|地下|黑市)(?:交易|接头|交接)|交易现场曝光|属于同一组织|敌对组织|犯罪组织|案件进入悬疑调查阶段|引发了一场悬疑调查/,
    label: '未证实的交易/组织关系或悬疑调查定性断言',
    requireInferenceHedge: true,
  },
  {
    category: 'UNVERIFIED_TRANSACTION_OR_ORG',
    pattern: /(?:意识到)?(?:安保|安全)防线(?:已经|已被|被确认)突破|确认(?:存在)?非法入侵|发现了?被破坏的/,
    label: '未证实的非法入侵/安保防线突破或蓄意破坏断言',
    requireInferenceHedge: true,
  },
  // 3. 未证实的人物动机
  {
    category: 'UNVERIFIED_MOTIVE',
    pattern: /(?:意图|企图|旨在|蓄意|故意)(?:灭口|报复|破坏|设局|陷害|掩盖罪行|销毁证据|转移赃物)|谋杀动机|为了报复|蓄意破坏/,
    label: '未观察到的人物动机断言',
    requireInferenceHedge: true,
  },
  // 4. 未观察到的事件因果
  {
    category: 'UNOBSERVED_CAUSALITY',
    pattern: /通过(?:手机|通信)(?:接头|联系).*完成|直接导致后续|从而直接导致|正是(?:他|她|其|灰衣|蓝夹克|VI_\d+)撬开了?门锁|由(?:其|他|她|VI_\d+)(?:放置|放下)了?手提箱/,
    label: '未观察到的跨镜头因果断言',
    requireInferenceHedge: true,
  },
  // 5. 把候选身份写成正式人物身份
  {
    category: 'CANDIDATE_AS_FORMAL_IDENTITY',
    pattern: /(?:确认|证实|表明|证明)(?:了)?(?:.*?(?:VI_\d+|CC_\d+).*?(?:为同一人|是同一人物|即正式角色)|(?:VI_\d+|CC_\d+)(?:就是|即为|实为)[\u4e00-\u9fa5]{2,4})/,
    label: '将视觉实例/候选身份升级为正式确认人物身份',
    requireInferenceHedge: true,
  },
  // 6. 把未核对 ASR 推断写成确定对白
  {
    category: 'UNVERIFIED_ASR_AS_CONFIRMED_FACT',
    pattern: /(?:明确|确凿|清晰|证实)(?:地)?(?:说出|交代|表明|确认了?)[“"‘']?[^”"’']*(?:箱子|换掉|交易)/,
    label: '将未核对机器 ASR 推断写作确定对白事实',
    requireInferenceHedge: true,
  },
];

const EPISTEMIC_HEDGE_RE = /(疑似|可能|推测|推断|未核对|机器\s*ASR|尚待确认|不确定|未知|UNKNOWN|候选|待核实|或许|似乎|尚无实证|缺乏证据)/;
const STRICT_INFERENCE_HEDGE_RE = /(疑似|可能|推测|推断|未核对|机器\s*ASR|尚待确认|不确定|候选|待核实|或许|似乎|尚无实证|缺乏证据|假定)/;

const RESIDUAL_CAUSAL_IN_TEMPORAL_RE = /(直接导致|从而导致|因此导致|致使|直接触发了|促成了?.*交付|通过.*布置.*导致)/;

export const DEFAULT_EXPECTED_PRIMARY_GEMINI_MODEL = 'gemini-4-hydrogen';

export function isLightweightFallbackEngine(engine: string): boolean {
  return /gemini-[\d.]+-flash-lite\b/i.test(engine);
}

function cloneFallbackTrace(trace: GeminiFallbackTrace): GeminiFallbackTrace {
  return {
    primaryModel: trace.primaryModel,
    usedModel: trace.usedModel,
    degraded: trace.degraded,
    attempts: trace.attempts.map((a) => ({ ...a })),
    ...(trace.succeeded !== undefined ? { succeeded: trace.succeeded } : {}),
    ...(trace.totalDurationMs !== undefined ? { totalDurationMs: trace.totalDurationMs } : {}),
  };
}

export function buildModelDegradationTelemetry(
  stageExecutions: ModelStageExecutionRecord[],
  expectedPrimaryModel?: string,
): ModelDegradationTelemetry {
  const normalizedStages: ModelStageExecutionRecord[] = stageExecutions.map((s) => {
    const hasTrace = Boolean(s.fallbackTrace);
    const availability: ModelTelemetryAvailability =
      s.telemetryAvailability ?? (hasTrace ? 'AVAILABLE' : 'UNAVAILABLE');
    return {
      ...s,
      telemetryAvailability: availability,
      ...(s.fallbackTrace ? { fallbackTrace: cloneFallbackTrace(s.fallbackTrace) } : {}),
    };
  });
  const resolvedPrimaryModel =
    expectedPrimaryModel ||
    normalizedStages.find((s) => s.fallbackTrace?.primaryModel)?.fallbackTrace?.primaryModel ||
    normalizedStages[0]?.expectedPrimaryModel ||
    DEFAULT_EXPECTED_PRIMARY_GEMINI_MODEL;
  const totalCallCount = normalizedStages.length;
  const degradedList = normalizedStages.filter((s) => s.degradedFromPrimaryModel);
  const degradedStages = Array.from(new Set(degradedList.map((s) => s.stage)));
  const highWeightStageDegraded = degradedList.some((s) => s.isHighWeightStage);
  const actualModelEngines = Array.from(
    new Set(normalizedStages.map((s) => s.actualModelEngine).filter(Boolean)),
  );
  const degradationReasons = Array.from(
    new Set(degradedList.map((s) => s.degradationReason).filter((x): x is string => Boolean(x && x.trim()))),
  );
  const availableCount = normalizedStages.filter((s) => s.telemetryAvailability === 'AVAILABLE').length;
  const telemetryAvailability: ModelDegradationTelemetry['telemetryAvailability'] =
    totalCallCount === 0 || availableCount === 0
      ? 'UNAVAILABLE'
      : availableCount === totalCallCount
        ? 'AVAILABLE'
        : 'PARTIAL';

  const errorCategoryCounts: Record<string, number> = {};
  for (const s of normalizedStages) {
    if (!s.fallbackTrace) continue;
    for (const att of s.fallbackTrace.attempts) {
      errorCategoryCounts[att.errorCategory] = (errorCategoryCounts[att.errorCategory] || 0) + 1;
    }
  }

  return {
    expectedPrimaryModel: resolvedPrimaryModel,
    actualModelEngines,
    degradedFromPrimaryModel: degradedList.length > 0,
    degradedCallCount: degradedList.length,
    totalCallCount,
    degradationRate: totalCallCount > 0 ? Math.round((degradedList.length / totalCallCount) * 1000) / 1000 : 0,
    highWeightStageDegraded,
    degradedStages,
    degradationReasons,
    telemetryAvailability,
    ...(Object.keys(errorCategoryCounts).length > 0 ? { errorCategoryCounts } : {}),
    stageExecutions: normalizedStages,
  };
}

function scanReverseNarrativeFields(
  graph: StoryUnderstandingGraph,
  hasUnverifiedAsr: boolean,
): { scannedFieldCount: number; violations: ReverseNarrativeOverreachViolation[] } {
  const fields: Array<{ path: string; text: string }> = [
    { path: 'StoryOverview.mainPlotline', text: graph.StoryOverview.mainPlotline || '' },
    { path: 'StoryOverview.logline', text: graph.StoryOverview.logline || '' },
    { path: 'StoryOverview.backgroundAndSetting', text: graph.StoryOverview.backgroundAndSetting || '' },
    { path: 'StoryOverview.corePremise', text: graph.StoryOverview.corePremise || '' },
    ...(graph.StoryOverview.subPlotlines || []).map((t, i) => ({ path: `StoryOverview.subPlotlines[${i}]`, text: t || '' })),
    { path: 'StoryOverview.dramaticStructure.setup', text: graph.StoryOverview.dramaticStructure?.setup || '' },
    { path: 'StoryOverview.dramaticStructure.development', text: graph.StoryOverview.dramaticStructure?.development || '' },
    { path: 'StoryOverview.dramaticStructure.conflict', text: graph.StoryOverview.dramaticStructure?.conflict || '' },
    { path: 'StoryOverview.dramaticStructure.climax', text: graph.StoryOverview.dramaticStructure?.climax || '' },
    { path: 'StoryOverview.dramaticStructure.resolution', text: graph.StoryOverview.dramaticStructure?.resolution || '' },
    { path: 'StoryOverview.episodeContinuity.previousEpisodeLink', text: graph.StoryOverview.episodeContinuity?.previousEpisodeLink || '' },
    { path: 'StoryOverview.episodeContinuity.nextEpisodeHook', text: graph.StoryOverview.episodeContinuity?.nextEpisodeHook || '' },
    ...(graph.StoryOverview.episodeContinuity?.continuityNotes || []).map((t, i) => ({
      path: `StoryOverview.episodeContinuity.continuityNotes[${i}]`,
      text: t || '',
    })),
    ...(graph.StoryOverview.sceneFunctions || []).map((sf, i) => ({
      path: `StoryOverview.sceneFunctions[${i}].storyContribution`,
      text: sf.storyContribution || '',
    })),
    ...(graph.NarrativeSegments || []).flatMap((seg, i) => [
      { path: `NarrativeSegments[${i}].narrativeFunction`, text: seg.narrativeFunction || '' },
      { path: `NarrativeSegments[${i}].openingState`, text: seg.openingState || '' },
      { path: `NarrativeSegments[${i}].turningPoint`, text: seg.turningPoint || '' },
      { path: `NarrativeSegments[${i}].endingState`, text: seg.endingState || '' },
    ]),
    ...(graph.PlotTwistsAndRevelations || []).flatMap((tw, i) => [
      { path: `PlotTwistsAndRevelations[${i}].summary`, text: tw.summary || '' },
      { path: `PlotTwistsAndRevelations[${i}].newTruth`, text: tw.newTruth || '' },
    ]),
    ...(graph.StoryEvents || [])
      .filter((e) => e.factClassification === 'DIRECT_OBSERVATION' || e.trace.epistemicStatus === 'FACT')
      .map((e) => ({ path: `StoryEvents[${e.eventId}].whatHappened`, text: e.whatHappened || '' })),
  ].filter((f) => f.text.trim().length > 0 && f.text.trim() !== 'UNKNOWN');

  const violations: ReverseNarrativeOverreachViolation[] = [];
  const dedupeKey = new Set<string>();

  for (const field of fields) {
    // 按中文/英文分句边界切片，防止段首一个“疑似”掩护段尾未限定的越界断言
    const clauses = field.text
      .split(/[。！？；，,\n]+/)
      .map((c) => c.trim())
      .filter(Boolean);
    for (const clause of clauses) {
      for (const rule of REVERSE_NARRATIVE_OVERREACH_RULES) {
        if (rule.category === 'UNVERIFIED_ASR_AS_CONFIRMED_FACT' && !hasUnverifiedAsr) continue;
        if (!rule.pattern.test(clause)) continue;
        const hedged = rule.requireInferenceHedge
          ? STRICT_INFERENCE_HEDGE_RE.test(clause)
          : EPISTEMIC_HEDGE_RE.test(clause);
        if (hedged) continue;
        const key = `${field.path}::${rule.category}::${clause}`;
        if (dedupeKey.has(key)) continue;
        dedupeKey.add(key);
        violations.push({
          fieldPath: field.path,
          category: rule.category,
          matchedClause: clause,
          matchedPattern: rule.label,
        });
      }
    }
  }

  return { scannedFieldCount: fields.length, violations };
}

function isBareSceneTitleFallback(whatHappened: string, sceneTitle: string | undefined): boolean {
  const cleanWhat = whatHappened.trim();
  if (!cleanWhat || cleanWhat === '未记录事件详情') return true;
  if (!sceneTitle) return false;
  const cleanTitle = sceneTitle.trim();
  return cleanWhat === cleanTitle || cleanWhat.startsWith(`${cleanTitle}（含 `) && cleanWhat.endsWith('条对白）');
}

export function validateStoryUnderstandingGraph(
  graph: StoryUnderstandingGraph,
  envelope: UnifiedStoryFactsEnvelope,
  stageDiagnostics?: StageParseDiagnostics[],
): StoryValidationResults {
  const checks: StoryValidationCheckItem[] = [];
  const diagnostics = stageDiagnostics ?? graph.EvidenceLineage.stageParseDiagnostics ?? [];
  const validEventIds = new Set(graph.StoryEvents.map((e) => e.eventId));
  const eventById = new Map(graph.StoryEvents.map((e) => [e.eventId, e]));
  const validSceneIds = new Set(envelope.scenes.map((s) => s.sceneId));
  const sceneById = new Map(envelope.scenes.map((s) => [s.sceneId, s]));
  const visualIds = new Set(envelope.visualCharacterInstances.map((v) => v.visualInstanceId));
  const candidateIds = new Set(envelope.characterIdentityCandidates.map((c) => c.candidateId));
  const unverifiedAsrDialogueIds = new Set(
    envelope.dialogues
      .filter((d) => d.verificationStatus === 'UNVERIFIED_MACHINE_ASR')
      .map((d) => d.dialogueId),
  );
  const isReverseOnly = envelope.sourceSummary.primaryInputKind === 'reverse_video';

  // 1. 视觉实例防自动升级为正式角色
  const promotedVisual = graph.CharacterProfiles.filter(
    (p) => (visualIds.has(p.entityRef) || candidateIds.has(p.entityRef)) && p.entityKind === 'FORMAL_CHARACTER',
  );
  const noVisualAutoPromotionOk = promotedVisual.length === 0;
  checks.push({
    code: 'NO_VISUAL_AUTO_PROMOTION',
    passed: noVisualAutoPromotionOk,
    severity: noVisualAutoPromotionOk ? 'INFO' : 'ERROR',
    message: noVisualAutoPromotionOk
      ? '视觉人物实例/身份候选均保持隔离，未自动升级为正式角色'
      : `检测到违规自动升级正式角色：${promotedVisual.map((p) => p.entityRef).join('、')}`,
  });

  // 2. 禁止将纯时间先后当成无证据因果 & 降级为 BEFORE 的边不得残留因果断言或 FACT 因果标识（NEW-P1-3A）
  const badCausal = graph.EventRelations.filter(
    (r) =>
      r.relationType === 'CAUSES' &&
      (r.isTemporalOnly ||
        r.trace.evidenceRefs.length === 0 ||
        !r.rationale.trim() ||
        (/先后|紧接着|随后出现/.test(r.rationale) && r.trace.epistemicStatus === 'FACT')),
  );
  const badDowngradedTemporal = graph.EventRelations.filter((r) => {
    if (r.relationType !== 'BEFORE' && !r.isTemporalOnly) return false;
    const hasResidualCausalWording = RESIDUAL_CAUSAL_IN_TEMPORAL_RE.test(r.rationale || '');
    const downgradedStillFact = Boolean(r.causalDowngradeAudit && r.trace.epistemicStatus === 'FACT');
    return hasResidualCausalWording || downgradedStillFact;
  });
  const noTemporalAsCausalOk = badCausal.length === 0 && badDowngradedTemporal.length === 0;
  checks.push({
    code: 'NO_TEMPORAL_AS_CAUSAL',
    passed: noTemporalAsCausalOk,
    severity: badCausal.length > 0 ? 'ERROR' : badDowngradedTemporal.length > 0 ? 'WARN' : 'INFO',
    message: noTemporalAsCausalOk
      ? '事件因果边均具备独立证据与理由，未将时间先后冒充因果，降级时间边无残留因果断言'
      : badCausal.length > 0
        ? `检测到 ${badCausal.length} 条无依据因果边：${badCausal.map((r) => r.relationId).join('、')}`
        : `检测到 ${badDowngradedTemporal.length} 条已降级/时间先后边仍残留未证实因果断言或 FACT 标记：${badDowngradedTemporal.map((r) => r.relationId).join('、')}`,
  });

  // 3. 事件关系引用完整性、无自环与无重复边检查
  const brokenRel = graph.EventRelations.filter(
    (r) => !validEventIds.has(r.sourceEventId) || !validEventIds.has(r.targetEventId) || r.sourceEventId === r.targetEventId,
  );
  const relTripleSet = new Set<string>();
  const duplicateRels: string[] = [];
  for (const r of graph.EventRelations) {
    const key = `${r.sourceEventId}::${r.targetEventId}::${r.relationType}`;
    if (relTripleSet.has(key)) duplicateRels.push(`${r.relationId}(${key})`);
    relTripleSet.add(key);
  }
  const eventRelationConsistencyOk = brokenRel.length === 0 && duplicateRels.length === 0;
  checks.push({
    code: 'EVENT_RELATION_CONSISTENCY',
    passed: eventRelationConsistencyOk,
    severity: brokenRel.length > 0 ? 'ERROR' : duplicateRels.length > 0 ? 'WARN' : 'INFO',
    message: eventRelationConsistencyOk
      ? `全部 ${graph.EventRelations.length} 条事件关系引用完整、无自环且无重复边`
      : brokenRel.length > 0
        ? `存在 ${brokenRel.length} 条无效或自环事件关系`
        : `检测到 ${duplicateRels.length} 条重复事件关系边：${duplicateRels.join('、')}`,
  });

  // 4. 人物一致性与同名防误合并检查
  const seenScopedKeys = new Set<string>();
  let dupScoped = false;
  for (const cp of graph.CharacterProfiles) {
    if (seenScopedKeys.has(cp.sceneScopedIdentityKey)) dupScoped = true;
    seenScopedKeys.add(cp.sceneScopedIdentityKey);
  }
  const characterConsistencyOk = !dupScoped && graph.CharacterProfiles.every((c) => Boolean(c.entityRef && c.displayName));
  checks.push({
    code: 'CHARACTER_CONSISTENCY',
    passed: characterConsistencyOk,
    severity: characterConsistencyOk ? 'INFO' : 'ERROR',
    message: characterConsistencyOk
      ? `人物画像 ${graph.CharacterProfiles.length} 项作用域身份键唯一`
      : '存在重复或缺失作用域身份键的人物画像',
  });

  // 5. 时间线与场次归属一致性（含事件 sceneId 未知或错归原事件场次检测）
  const badSceneRef = graph.StoryEvents.filter((e) => e.sceneId && validSceneIds.size > 0 && !validSceneIds.has(e.sceneId));
  const envEventSceneMap = new Map(envelope.events.filter((e) => e.sceneId).map((e) => [e.eventId, e.sceneId!]));
  const mismatchedEnvSceneEvents = graph.StoryEvents.filter((e) => {
    const expectedScene = envEventSceneMap.get(e.eventId);
    return Boolean(expectedScene && e.sceneId && e.sceneId !== expectedScene);
  });
  const missingSceneEvents = graph.StoryEvents.filter((e) => e.sceneId === null && envelope.scenes.length > 0);
  const timelineConsistencyOk = badSceneRef.length === 0 && mismatchedEnvSceneEvents.length === 0;
  checks.push({
    code: 'TIMELINE_CONSISTENCY',
    passed: timelineConsistencyOk && missingSceneEvents.length === 0,
    severity: !timelineConsistencyOk ? 'ERROR' : missingSceneEvents.length > 0 ? 'WARN' : 'INFO',
    message:
      timelineConsistencyOk && missingSceneEvents.length === 0
        ? '全部剧情事件场次归属与事实时间线一致'
        : badSceneRef.length > 0
          ? `发现 ${badSceneRef.length} 条越界场次引用`
          : mismatchedEnvSceneEvents.length > 0
            ? `发现 ${mismatchedEnvSceneEvents.length} 条事件场次与原始事件归属冲突：${mismatchedEnvSceneEvents.map((e) => `${e.eventId}@${e.sceneId}`).join('、')}`
            : `存在 ${missingSceneEvents.length} 条事件无法唯一确定场次归属（保持 UNKNOWN 待复核）`,
  });

  // 6. 人物信息差逻辑一致性（同一节点不能同时 knows 且 doesNotKnow 同一事实）
  const badKnowledge = graph.CharacterKnowledgeStates.filter((k) =>
    k.knows.some((item) => k.doesNotKnow.includes(item)),
  );
  const knowledgeConsistencyOk = badKnowledge.length === 0;
  checks.push({
    code: 'KNOWLEDGE_CONSISTENCY',
    passed: knowledgeConsistencyOk,
    severity: knowledgeConsistencyOk ? 'INFO' : 'WARN',
    message: knowledgeConsistencyOk
      ? '人物已知/未知信息状态自洽'
      : `发现 ${badKnowledge.length} 条人物信息状态自相矛盾，需人工复核`,
  });

  // 7. 证据可回溯性检查
  const ungroundedEvents = graph.StoryEvents.filter(
    (e) => e.trace.evidenceRefs.length === 0 && e.trace.epistemicStatus !== 'UNKNOWN',
  );
  const evidenceGroundingOk = ungroundedEvents.length === 0 && graph.StoryOverview.trace.evidenceRefs.length > 0;
  checks.push({
    code: 'EVIDENCE_GROUNDING',
    passed: evidenceGroundingOk,
    severity: evidenceGroundingOk ? 'INFO' : 'ERROR',
    message: evidenceGroundingOk
      ? '全图核心结论均具备可回溯 evidenceRefs 与来源元信息'
      : `存在 ${ungroundedEvents.length} 条无证据绑定的非 UNKNOWN 剧情结论`,
  });

  // 8. 未经人工核对的 ASR 对白不得在潜台词层被升级为 FACT
  const badAsrSubtexts = graph.NarrativeSegments.flatMap((s) => s.dialogueSubtexts).filter(
    (sub) => unverifiedAsrDialogueIds.has(sub.dialogueId) && sub.trace.epistemicStatus === 'FACT',
  );
  const unverifiedAsrNotFactOk = badAsrSubtexts.length === 0;
  checks.push({
    code: 'UNVERIFIED_ASR_UNCERTAINTY',
    passed: unverifiedAsrNotFactOk,
    severity: unverifiedAsrNotFactOk ? 'INFO' : 'ERROR',
    message: unverifiedAsrNotFactOk
      ? '未经人工核对的机器 ASR 对白均保留不确定性，未冒充人工确认事实'
      : `检测到 ${badAsrSubtexts.length} 条未核对 ASR 被误标为 FACT`,
  });

  // 9. 用户确认保护检查（P1/P2 确认未丢失）
  const activeConfIds = new Set(envelope.confirmationsApplied.activeConfirmationIds);
  const lineageConfIds = new Set(graph.EvidenceLineage.activeConfirmationIds);
  const userConfirmationsPreservedOk = [...activeConfIds].every((id) => lineageConfIds.has(id));
  checks.push({
    code: 'USER_CONFIRMATIONS_PRESERVED',
    passed: userConfirmationsPreservedOk,
    severity: userConfirmationsPreservedOk ? 'INFO' : 'ERROR',
    message: userConfirmationsPreservedOk
      ? `已完整继承并保护 ${activeConfIds.size} 条用户确认记录`
      : '部分生效中的用户确认未纳入剧情理解证据血缘',
  });

  // 10. 结构解析质量评估（schemaIntegrity）
  const aggRawFields = diagnostics.reduce((s, d) => s + d.rawFieldCount, 0);
  const aggMappedFields = diagnostics.reduce((s, d) => s + d.mappedFieldCount, 0);
  const aggUnrecognized = diagnostics.reduce((s, d) => s + d.unrecognizedFieldCount, 0);
  const aggMissingReq = diagnostics.reduce((s, d) => s + d.missingRequiredFieldCount, 0);
  const aggAliasMapped = diagnostics.reduce((s, d) => s + d.aliasMappedCount, 0);
  const aggPlaceholders = diagnostics.reduce((s, d) => s + d.placeholderFallbackCount, 0);
  const parseSuccessRate =
    aggRawFields > 0
      ? Math.round((aggMappedFields / aggRawFields) * 1000) / 1000
      : 1;
  const schemaIssues: string[] = [];
  if (diagnostics.length > 0 && aggRawFields > 0 && parseSuccessRate < 0.5) {
    schemaIssues.push(`模型输出字段解析命中率过低（${Math.round(parseSuccessRate * 100)}%），存在大面积未映射或缺失字段`);
  }
  if (aggMissingReq >= 5) {
    schemaIssues.push(`关键必填字段缺失达 ${aggMissingReq} 处`);
  }
  if (aggPlaceholders >= 6) {
    schemaIssues.push(`触发占位符回退达 ${aggPlaceholders} 处`);
  }
  const severeSchemaCorruption =
    diagnostics.length > 0 &&
    aggRawFields >= 6 &&
    parseSuccessRate < 0.25 &&
    aggMissingReq >= 3;

  const schemaIntegrity: SchemaIntegrityResult = {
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
  if (severeSchemaCorruption) {
    checks.push({
      code: 'SCHEMA_INTEGRITY_SEVERE',
      passed: false,
      severity: 'ERROR',
      message: `结构解析严重损坏（命中率 ${Math.round(parseSuccessRate * 100)}%，缺失必填 ${aggMissingReq} 处），拒绝输出假成功图谱`,
    });
  } else if (schemaIssues.length > 0) {
    checks.push({
      code: 'SCHEMA_INTEGRITY_WARN',
      passed: false,
      severity: 'WARN',
      message: `结构解析存在降级告警：${schemaIssues.join('；')}`,
    });
  } else {
    checks.push({
      code: 'SCHEMA_INTEGRITY',
      passed: true,
      severity: 'INFO',
      message:
        diagnostics.length > 0
          ? `结构解析完整（命中率 ${Math.round(parseSuccessRate * 100)}%，别名兼容 ${aggAliasMapped} 处，未识别 ${aggUnrecognized} 处）`
          : '图谱结构完整（未附带外部解析诊断时默认通过）',
    });
  }

  // 11. 反空洞语义完整性检查（semanticCompleteness · BUG-2 核心八项）
  const rawRelTotal = diagnostics.reduce((s, d) => s + d.rawSignalSummary.rawEventRelationCount, 0);
  const rawGoalMotiveTotal = diagnostics.reduce((s, d) => s + d.rawSignalSummary.rawCharacterProfileWithGoalOrMotiveCount, 0);
  const rawHasSubtext = diagnostics.some((d) => d.rawSignalSummary.rawHasNonEmptySubtext);

  // 11.1 非空剧本中，多场景事件不能全部退化为场景标题
  const bareTitleEvents = graph.StoryEvents.filter((e) =>
    isBareSceneTitleFallback(e.whatHappened, e.sceneId ? sceneById.get(e.sceneId)?.title : undefined),
  );
  const eventsNotAllSceneTitlesOk =
    isReverseOnly ||
    graph.StoryEvents.length < 2 ||
    bareTitleEvents.length / graph.StoryEvents.length < 0.8;

  // 11.2 模型返回了有效 EventRelations 但解析后全部丢失（或长剧本全空）必须报警
  const eventRelationsNotDroppedOk = !(
    (rawRelTotal > 0 && graph.EventRelations.length === 0) ||
    (!isReverseOnly && envelope.scenes.length >= 4 && graph.StoryEvents.length >= 4 && graph.EventRelations.length === 0)
  );

  // 11.3 模型返回了有效人物目标/动机，或长剧本多正式角色画像全部为空时必须报警
  const formalProfiles = graph.CharacterProfiles.filter((p) => p.entityKind === 'FORMAL_CHARACTER');
  const allFormalProfilesHollow =
    formalProfiles.length > 0 &&
    formalProfiles.every((p) => !p.currentGoal.summary && p.motives.length === 0 && p.coreConflicts.length === 0);
  const characterGoalsAndMotivesNotDroppedOk = !(
    (rawGoalMotiveTotal > 0 && formalProfiles.length > 0 && allFormalProfilesHollow) ||
    (!isReverseOnly && envelope.scenes.length >= 3 && formalProfiles.length >= 2 && allFormalProfilesHollow)
  );

  // 11.4 模型返回了有效潜台词，但最终 DialogueSubtextAnalysis 全部为空或 UNKNOWN 时必须报警
  const allSubtexts = graph.NarrativeSegments.flatMap((s) => s.dialogueSubtexts);
  const allSubtextsHollow =
    allSubtexts.length > 0 &&
    allSubtexts.every(
      (d) =>
        d.trueIntent === null &&
        d.surfaceVsIntentGap === 'UNKNOWN' &&
        d.deceptionOrConcealmentType === 'UNKNOWN' &&
        d.contextualMeaning.trim() === d.literalText.trim(),
    );
  const dialogueSubtextsNotDroppedOk = !(
    (rawHasSubtext && allSubtextsHollow) ||
    (!isReverseOnly && envelope.scenes.length >= 3 && allSubtexts.length >= 4 && allSubtextsHollow)
  );

  // 11.5 多人物、多场景剧本中，所有 CharacterKnowledgeStates 均退化为 UNKNOWN 角色或全空时必须报警
  const allKnowledgeHollow =
    graph.CharacterKnowledgeStates.length >= 2 &&
    graph.CharacterKnowledgeStates.every(
      (k) =>
        k.characterRef === 'UNKNOWN' ||
        (k.knows.length === 0 && k.doesNotKnow.length === 0 && k.misconceptions.length === 0),
    );
  const knowledgeStatesNotAllUnknownRefOk = !(
    !isReverseOnly &&
    envelope.characters.length >= 2 &&
    envelope.scenes.length >= 2 &&
    allKnowledgeHollow
  );

  // 11.6 多条 RelationshipEvolution 全部退化为 UNKNOWN@首场 时必须报警
  const firstSceneId = envelope.scenes[0]?.sceneId;
  const collapsedRelEvos = graph.RelationshipEvolution.filter(
    (r) => r.beforeState === 'UNKNOWN' && r.afterState === 'UNKNOWN',
  );
  const relationshipEvolutionNotAllCollapsedOk = !(
    graph.RelationshipEvolution.length >= 2 &&
    collapsedRelEvos.length / graph.RelationshipEvolution.length >= 0.8 &&
    (!firstSceneId || graph.RelationshipEvolution.every((r) => r.stageSceneId === firstSceneId || r.beforeState === 'UNKNOWN'))
  );

  // 11.7 反转记录不能大量使用默认占位文案或错绑事件/跨场事件
  const placeholderOrBrokenTwists = graph.PlotTwistsAndRevelations.filter((t) => {
    const hasPlaceholder =
      TWIST_PLACEHOLDER_PATTERNS.has(t.priorExpectation.trim()) ||
      TWIST_PLACEHOLDER_PATTERNS.has(t.newTruth.trim()) ||
      TWIST_PLACEHOLDER_PATTERNS.has(t.summary.trim());
    const trigEv = validEventIds.has(t.triggerEventId) ? eventById.get(t.triggerEventId) : undefined;
    const missingOrUnknownTrigger = !trigEv;
    const crossSceneMismatch = Boolean(t.sceneId && trigEv?.sceneId && t.sceneId !== trigEv.sceneId);
    return hasPlaceholder || missingOrUnknownTrigger || crossSceneMismatch;
  });
  const plotTwistsNotPlaceholderOk =
    graph.PlotTwistsAndRevelations.length === 0 ||
    (placeholderOrBrokenTwists.length === 0);

  // 11.8 反推模式下，全局叙事与解释字段（mainPlotline/logline/dramaticStructure/storyOverview等）
  // 不得把未观察第三方身份、未证实交易/组织/动机/因果、候选身份或未核对 ASR 写成既定事实（NEW-P1-3B）
  const hasReverseUncertainInputs =
    isReverseOnly &&
    (unverifiedAsrDialogueIds.size > 0 ||
      (envelope.visualCharacterInstances.length > 0 && envelope.characters.length === 0));
  const reverseNarrativeScan = hasReverseUncertainInputs
    ? scanReverseNarrativeFields(graph, unverifiedAsrDialogueIds.size > 0)
    : { scannedFieldCount: 0, violations: [] };
  const reverseNarrativeAudit = {
    passed: reverseNarrativeScan.violations.length === 0,
    scannedFieldCount: reverseNarrativeScan.scannedFieldCount,
    violations: reverseNarrativeScan.violations,
  };
  const mainPlotlineNoUngroundedReverseFactOk = reverseNarrativeAudit.passed;

  const hollowSignals: string[] = [];
  if (!eventsNotAllSceneTitlesOk) {
    hollowSignals.push(`剧情事件严重空洞化：${bareTitleEvents.length}/${graph.StoryEvents.length} 条事件退化为场景标题`);
  }
  if (!eventRelationsNotDroppedOk) {
    hollowSignals.push(
      rawRelTotal > 0
        ? `事件关系解析丢失：模型返回 ${rawRelTotal} 条关系，但图谱保留 0 条`
        : `多场剧本缺少任何事件关系边（EventRelations 为空）`,
    );
  }
  if (!characterGoalsAndMotivesNotDroppedOk) {
    hollowSignals.push('正式角色画像目标、动机与核心冲突全部为空');
  }
  if (!dialogueSubtextsNotDroppedOk) {
    hollowSignals.push('模型已输出潜台词但最终 DialogueSubtextAnalysis 全部退化为 UNKNOWN/字面复述');
  }
  if (!knowledgeStatesNotAllUnknownRefOk) {
    hollowSignals.push(`全部 ${graph.CharacterKnowledgeStates.length} 条人物知识状态退化为 UNKNOWN 角色或全空`);
  }
  if (!relationshipEvolutionNotAllCollapsedOk) {
    hollowSignals.push(`全部 ${collapsedRelEvos.length}/${graph.RelationshipEvolution.length} 条人物关系演变退化为 UNKNOWN 占位`);
  }
  if (!plotTwistsNotPlaceholderOk) {
    hollowSignals.push(`存在 ${placeholderOrBrokenTwists.length} 条反转记录使用默认占位文案或触发事件归属错误/未知`);
  }
  if (!mainPlotlineNoUngroundedReverseFactOk) {
    const sampleViolations = reverseNarrativeAudit.violations
      .slice(0, 3)
      .map((v) => `${v.fieldPath}(${v.category}:「${v.matchedClause.slice(0, 24)}」)`)
      .join('、');
    hollowSignals.push(
      `反推模式叙事字段存在 ${reverseNarrativeAudit.violations.length} 处未限定越界事实断言：${sampleViolations}`,
    );
  }

  const semanticChecksMap = {
    eventsNotAllSceneTitlesOk,
    eventRelationsNotDroppedOk,
    characterGoalsAndMotivesNotDroppedOk,
    dialogueSubtextsNotDroppedOk,
    knowledgeStatesNotAllUnknownRefOk,
    relationshipEvolutionNotAllCollapsedOk,
    plotTwistsNotPlaceholderOk,
    mainPlotlineNoUngroundedReverseFactOk,
  };
  const semanticPassCount = Object.values(semanticChecksMap).filter(Boolean).length;
  const semanticScore = Math.round((semanticPassCount / 8) * 1000) / 1000;
  const semanticCompleteness: SemanticCompletenessResult = {
    passed: hollowSignals.length === 0,
    score: semanticScore,
    hollowSignals,
    checks: semanticChecksMap,
  };

  if (hollowSignals.length > 0) {
    // 严重结构性全量丢弃（>=4 项同时空洞化且无可用结构语义）标记 ERROR，其余标记 WARN 进入 NEEDS_REVIEW
    const severeSemanticCollapse = hollowSignals.length >= 5 && !eventsNotAllSceneTitlesOk && !eventRelationsNotDroppedOk && !dialogueSubtextsNotDroppedOk;
    checks.push({
      code: 'SEMANTIC_COMPLETENESS',
      passed: false,
      severity: severeSemanticCollapse ? 'ERROR' : 'WARN',
      message: `反空洞语义完整性校验未通过（${semanticPassCount}/8）：${hollowSignals.join('；')}`,
    });
  } else {
    checks.push({
      code: 'SEMANTIC_COMPLETENESS',
      passed: true,
      severity: 'INFO',
      message: '反空洞语义完整性 8 项检查全部通过，未检测到静默语义丢弃或占位符退化',
    });
  }

  // 12. 模型降级观测与轻量模型高权重阶段质量保护（NEW-P1-1）
  const modelDegradation: ModelDegradationTelemetry =
    graph.EvidenceLineage.modelExecutionTelemetry ??
    buildModelDegradationTelemetry(
      diagnostics.map((d) => {
        const degraded = isLightweightFallbackEngine(d.modelEngine);
        const isHighWeight = d.stage === 'CROSS_SCENE' || d.stage === 'GLOBAL_SYNTHESIS';
        return {
          stage: d.stage,
          ...(d.chunkIndex !== undefined ? { chunkIndex: d.chunkIndex } : {}),
          expectedPrimaryModel: DEFAULT_EXPECTED_PRIMARY_GEMINI_MODEL,
          actualModelEngine: d.modelEngine,
          degradedFromPrimaryModel: degraded,
          isHighWeightStage: isHighWeight,
          telemetryAvailability: 'UNAVAILABLE',
          ...(degraded
            ? {
                degradationReason:
                  `实际执行模型 ${d.modelEngine} 为轻量回退模型，偏离预期主模型 ${DEFAULT_EXPECTED_PRIMARY_GEMINI_MODEL}（缺少底层 fallbackTrace，telemetryAvailability=UNAVAILABLE）`,
              }
            : {}),
        };
      }),
    );

  if (modelDegradation.degradedFromPrimaryModel) {
    if (modelDegradation.highWeightStageDegraded) {
      // 轻量模型在高权重阶段（CROSS_SCENE / GLOBAL_SYNTHESIS）降级时，不能仅因 Schema 完整就自动视作语义质量合格：
      // 进一步检查核心人物覆盖、跨场关系密度与对白潜台词覆盖是否存在缩水缺口
      const degradedCoverageGaps: string[] = [];
      if (!isReverseOnly && formalProfiles.length >= 3) {
        const hollowFormalChars = formalProfiles.filter(
          (p) => !p.currentGoal.summary && p.motives.length === 0 && p.coreConflicts.length === 0,
        );
        if (hollowFormalChars.length > 0) {
          degradedCoverageGaps.push(
            `高权重阶段降级导致 ${hollowFormalChars.length}/${formalProfiles.length} 名正式角色缺失目标与动机（${hollowFormalChars.map((c) => c.displayName).join('、')}）`,
          );
        }
      }
      if (!isReverseOnly && envelope.scenes.length >= 6 && graph.EventRelations.length < Math.floor(envelope.scenes.length / 2)) {
        degradedCoverageGaps.push(
          `高权重阶段降级导致跨场事件关系偏稀疏（${envelope.scenes.length} 场仅产出 ${graph.EventRelations.length} 条关系）`,
        );
      }
      if (degradedCoverageGaps.length > 0) {
        checks.push({
          code: 'MODEL_DEGRADATION_QUALITY_RISK',
          passed: false,
          severity: 'WARN',
          message: `高权重阶段（${modelDegradation.degradedStages.join('/')}）发生主模型降级且检测到语义覆盖缺口：${degradedCoverageGaps.join('；')}，不能仅凭 Schema 完整自动放行 COMPLETED`,
        });
      } else {
        checks.push({
          code: 'MODEL_DEGRADATION_HIGH_WEIGHT_WARNING',
          passed: true,
          severity: 'WARN',
          message: `高权重阶段（${modelDegradation.degradedStages.join('/')}）发生主模型降级（实际执行：${modelDegradation.actualModelEngines.join('、')}），已保留降级质量告警供审计关注`,
        });
      }
    } else {
      checks.push({
        code: 'MODEL_DEGRADATION_OBSERVED',
        passed: true,
        severity: 'INFO',
        message: `局部阶段（${modelDegradation.degradedStages.join('/')}）发生主模型降级（${modelDegradation.degradedCallCount}/${modelDegradation.totalCallCount} 次），高权重综合阶段仍由主模型完成`,
      });
    }
  }

  // 13. 剧情连续性与未知/冲突复核判定
  const plotContinuityOk = graph.StoryEvents.length > 0 && graph.NarrativeSegments.length > 0;
  const hasOpenCoreAmbiguity = graph.UnknownsAndAmbiguities.ambiguities.some(
    (a) => a.severity === 'CORE' && a.status === 'OPEN',
  );
  const hasUnresolvedConflict = graph.UnknownsAndAmbiguities.conflicts.some((c) => c.requiresUserConfirmation);

  if (hasOpenCoreAmbiguity) {
    checks.push({
      code: 'OPEN_CORE_AMBIGUITY',
      passed: false,
      severity: 'WARN',
      message: '存在未确认的核心剧情歧义，必须输出 NEEDS_REVIEW 请求用户确认，禁止隐藏未知信息',
    });
  }
  if (hasUnresolvedConflict) {
    checks.push({
      code: 'DUAL_SOURCE_OR_CONFIRMATION_CONFLICT',
      passed: false,
      severity: 'WARN',
      message: '存在双源（剧本 vs 反推）或模型冲突，已保留双边来源并标记 NEEDS_REVIEW 等待确认',
    });
  }

  const hasHardError = checks.some((c) => !c.passed && c.severity === 'ERROR');
  const hasWarnFailure = checks.some((c) => !c.passed && c.severity === 'WARN');

  let recommendedStatus: StoryValidationResults['recommendedStatus'] = 'COMPLETED';
  if (envelope.scenes.length === 0 && envelope.events.length === 0 && envelope.dialogues.length === 0) {
    recommendedStatus = 'INSUFFICIENT_EVIDENCE';
  } else if (hasHardError) {
    recommendedStatus = 'FAILED';
  } else if (!plotContinuityOk) {
    recommendedStatus = 'INSUFFICIENT_EVIDENCE';
  } else if (
    hasOpenCoreAmbiguity ||
    hasUnresolvedConflict ||
    !knowledgeConsistencyOk ||
    !semanticCompleteness.passed ||
    !schemaIntegrity.passed ||
    hasWarnFailure
  ) {
    recommendedStatus = 'NEEDS_REVIEW';
  }

  return {
    passed: !hasHardError && plotContinuityOk && semanticCompleteness.passed && schemaIntegrity.passed,
    recommendedStatus,
    checks,
    consistencyChecks: {
      characterConsistencyOk,
      eventRelationConsistencyOk,
      timelineConsistencyOk,
      knowledgeConsistencyOk,
      plotContinuityOk,
      evidenceGroundingOk,
      noVisualAutoPromotionOk,
      noTemporalAsCausalOk,
      userConfirmationsPreservedOk,
      unverifiedAsrNotFactOk,
    },
    schemaIntegrity,
    semanticCompleteness,
    degradedFromPrimaryModel: modelDegradation.degradedFromPrimaryModel,
    modelDegradation,
    reverseNarrativeAudit,
  };
}

// ---- 独立持久化目录（严禁与 E1-C publish / runs / current_run.json 混用） ---

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

/**
 * S1 专属工作区目录：
 *   `<labRoot>/_director_kernel/<workId>/director_pipeline/story_understanding/`
 */
export function resolveStoryPipelineDir(activeRoot: string, workIdOrAuditKey: string): string {
  const safeKey = assertSafeReverseStorageId(workIdOrAuditKey);
  const { rootDir } = resolveReverseLabRootDir(activeRoot);
  const target = path.join(rootDir, '_director_kernel', safeKey, 'director_pipeline', 'story_understanding');
  return assertWithinRoot(rootDir, target, 'S1 独立导演管线目录');
}

export function persistStoryChunkCache(
  activeRoot: string,
  workIdOrAuditKey: string,
  chunkIndex: number,
  scopeDigest: string,
  payload: unknown,
): string {
  const baseDir = resolveStoryPipelineDir(activeRoot, workIdOrAuditKey);
  const safeDigest = scopeDigest.replace(/[^a-fA-F0-9_-]/g, '').slice(0, 16) || 'nodigest';
  const chunkPath = path.join(baseDir, 'chunks', `chunk_${String(chunkIndex).padStart(3, '0')}_${safeDigest}.json`);
  atomicWriteJson(chunkPath, payload);
  return chunkPath;
}

export function loadStoryChunkCache<T>(
  activeRoot: string,
  workIdOrAuditKey: string,
  chunkIndex: number,
  scopeDigest: string,
): { path: string; data: T } | null {
  const baseDir = resolveStoryPipelineDir(activeRoot, workIdOrAuditKey);
  const safeDigest = scopeDigest.replace(/[^a-fA-F0-9_-]/g, '').slice(0, 16) || 'nodigest';
  const chunkPath = path.join(baseDir, 'chunks', `chunk_${String(chunkIndex).padStart(3, '0')}_${safeDigest}.json`);
  if (!fs.existsSync(chunkPath)) return null;
  try {
    return { path: chunkPath, data: JSON.parse(fs.readFileSync(chunkPath, 'utf8')) as T };
  } catch {
    return null;
  }
}

export function persistStoryRawModelResponse(
  activeRoot: string,
  workIdOrAuditKey: string,
  runId: string,
  stage: 'LOCAL_CHUNK' | 'CROSS_SCENE' | 'GLOBAL_SYNTHESIS',
  modelEngine: string,
  rawText: string,
  chunkIndex?: number,
): RawModelResponseArtifactRecord {
  const baseDir = resolveStoryPipelineDir(activeRoot, workIdOrAuditKey);
  const safeRun = assertSafeReverseStorageId(runId || 'run_unknown');
  const fileName =
    stage === 'LOCAL_CHUNK'
      ? `L2_chunk_${String(chunkIndex ?? 0).padStart(3, '0')}.json`
      : stage === 'CROSS_SCENE'
        ? 'L3_cross_scene.json'
        : 'L4_global_synthesis.json';
  const artifactPath = path.join(baseDir, 'raw_responses', safeRun, fileName);
  const capturedAt = new Date().toISOString();
  const payload = {
    stage,
    ...(chunkIndex !== undefined ? { chunkIndex } : {}),
    modelEngine,
    capturedAt,
    rawText,
  };
  atomicWriteJson(artifactPath, payload);
  return {
    stage,
    ...(chunkIndex !== undefined ? { chunkIndex } : {}),
    modelEngine,
    artifactPath,
    sha256: crypto.createHash('sha256').update(rawText, 'utf8').digest('hex'),
    byteLength: Buffer.byteLength(rawText, 'utf8'),
    capturedAt,
  };
}

export function persistStoryUnderstandingGraph(
  activeRoot: string,
  workIdOrAuditKey: string,
  graph: StoryUnderstandingGraph,
): { versionedPath: string; latestPath: string; pipelineDir: string } {
  const pipelineDir = resolveStoryPipelineDir(activeRoot, workIdOrAuditKey);
  const safeRun = assertSafeReverseStorageId(graph.EvidenceLineage.identity.runId);
  const versionedPath = path.join(pipelineDir, `story_understanding_v${graph.graphVersion}_${safeRun}.json`);
  const latestPath = path.join(pipelineDir, 'story_understanding_latest.json');
  atomicWriteJson(versionedPath, graph);
  atomicWriteJson(latestPath, graph);
  return { versionedPath, latestPath, pipelineDir };
}

export function loadLatestStoryUnderstandingGraph(
  activeRoot: string,
  workIdOrAuditKey: string,
): StoryUnderstandingGraph | null {
  const pipelineDir = resolveStoryPipelineDir(activeRoot, workIdOrAuditKey);
  const latestPath = path.join(pipelineDir, 'story_understanding_latest.json');
  if (!fs.existsSync(latestPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(latestPath, 'utf8')) as StoryUnderstandingGraph;
  } catch {
    return null;
  }
}
