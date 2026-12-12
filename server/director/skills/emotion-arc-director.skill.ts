/**
 * AI 导演 · 官方可执行技能 S2：`executable:emotion-arc-director`（V2 阶段 S2）。
 *
 * 四层情绪曲线与戏剧张力导演管线：
 *   Layer 1：上游 S1 StoryUnderstandingGraph 就绪性与门禁核验、分片作用域摘要计算与局部缓存复用；
 *   Layer 2：局部场景情绪节拍、人物表层/底层情绪与掩饰策略、对白情绪线索推理（LOCAL_EMOTION_BEATS）；
 *   Layer 3：全剧主导情绪曲线、人物完整情绪弧线聚合、情绪拐点、跨场过渡连续性与观众共情曲线（GLOBAL_EMOTION_ARC）；
 *   Layer 4：确定性质量校验（含 S3 边界守护、反空洞检验、反推内心情绪不确定性守护、P1/P2 确认冲突检测与降级门禁）与独立持久化。
 *
 * 铁律：
 * - 复用现有 `callStudioTextAI`，完整透传 A3-R4 `fallbackTrace`；离线测试可注入受控 `emotionModelInvoker` / `modelInvoker`（0 真实调用）；
 * - 强依赖上游 S1（`dependsOn: ['executable:whole-story-understanding']`），严禁绕过 S1 `NEEDS_REVIEW`/`FAILED` 强行输出 `COMPLETED`；
 * - 严禁将反推视觉实例（VI）/ 身份候选（CC）升级为正式角色；
 * - 严禁将未经人工核对的机器 ASR 情绪线索或纯反推不可观察内心情绪升级为 `FACT`；
 * - 严禁越界输出 S3（镜头景别/机位/微表演调度）或 S5（视频提示词）；
 * - 不进入默认 8 步反推链（不带任何 `reverse-analysis` / `reverse_analysis` 标签）。
 */

import crypto from 'node:crypto';
import {
  callStudioTextAI,
  getFallbackTraceFromError,
  type GeminiErrorWithFallbackTrace,
  type GeminiFallbackTrace,
} from '../../ai-channel.ts';
import {
  FACTS_ENVELOPE_SCHEMA_VERSION,
  loadLatestFactsEnvelope,
  sha256String,
  type AuthorityLevel,
  type EpistemicStatus,
  type EvidenceRef,
  type FactScope,
  type UnifiedStoryFactsEnvelope,
} from '../facts-envelope.ts';
import type { ResolvedWorkIdentity } from '../project-identity.ts';
import {
  failResult,
  insufficientEvidenceResult,
  needsReviewResult,
  succeedResult,
} from '../skill-runtime.ts';
import type { SkillExecutionContext, SkillManifest, SkillResult } from '../skill-types.ts';
import {
  DEFAULT_EXPECTED_PRIMARY_GEMINI_MODEL,
  STORY_GRAPH_SCHEMA_VERSION,
  buildModelDegradationTelemetry,
  isLightweightFallbackEngine,
  loadLatestStoryUnderstandingGraph,
  type AliasMappingEvent,
  type ModelStageExecutionRecord,
  type StoryUnderstandingGraph,
  type UnmappedFieldRecord,
} from '../story-understanding-graph.ts';
import {
  EMOTION_ARC_GRAPH_SCHEMA_VERSION,
  buildS2StageSchemaPromptBlock,
  loadEmotionSegmentCache,
  loadLatestEmotionArcGraph,
  persistEmotionArcGraph,
  persistEmotionRawModelResponse,
  persistEmotionSegmentCache,
  validateEmotionArcGraph,
  type AudienceEmotionNode,
  type CharacterEmotionArc,
  type CharacterEmotionPoint,
  type DialogueEmotionCue,
  type EmotionAmbiguityEntry,
  type EmotionArcGraph,
  type EmotionConflictEntry,
  type EmotionMaskingStrategy,
  type EmotionModelStage,
  type EmotionRawModelResponseArtifactRecord,
  type EmotionSegmentRecord,
  type EmotionShiftType,
  type EmotionStageParseDiagnostics,
  type EmotionTraceMeta,
  type EmotionTransition,
  type EmotionTransitionKind,
  type EmotionTurningPoint,
  type EmotionTurningPointKind,
  type EmotionUnknownEntry,
  type OverallEmotionArc,
  type OverallEmotionArcPattern,
  type RestraintLevel,
  type RhythmTempo,
  type SceneEmotionBeat,
  type TensionBand,
} from '../emotion-arc-graph.ts';
import { WHOLE_STORY_UNDERSTANDING_SKILL_ID } from './whole-story-understanding.skill.ts';
import { parseLooseJson } from './robust-json.ts';

export const EMOTION_ARC_DIRECTOR_SKILL_ID = 'executable:emotion-arc-director' as const;
export const EMOTION_ARC_DIRECTOR_VERSION = '1.0.0' as const;

export interface EmotionArcModelRequest {
  stage: EmotionModelStage;
  activeRoot: string;
  workId: string;
  segmentIndex?: number;
  segmentCount?: number;
  sceneIds?: string[];
  systemInstruction: string;
  prompt: string;
  jsonMode: true;
  /** 结构化输入快照（与 prompt 同步，供审计及离线确定性测试桩读取真实上下文）。 */
  payload: Record<string, unknown>;
}

export interface EmotionArcModelResponse {
  text: string;
  engine: string;
  /** 可选：底层 Gemini 通道透传的真实降级与失败尝试轨迹（A3-R4）。 */
  fallbackTrace?: GeminiFallbackTrace;
  expectedPrimaryModel?: string;
  degradedFromPrimaryModel?: boolean;
  degradationReason?: string;
}

export type EmotionArcModelInvoker = (req: EmotionArcModelRequest) => Promise<EmotionArcModelResponse>;

/** 默认生产调用器：复用 AIstudio 统一 `callStudioTextAI`（自动承接 A3-R4 `fallbackTrace`）。 */
export const defaultEmotionArcModelInvoker: EmotionArcModelInvoker = async (req) => {
  return callStudioTextAI({
    activeRoot: req.activeRoot,
    systemInstruction: req.systemInstruction,
    prompt: req.prompt,
    jsonMode: true,
  });
};

// ---- 内部结构与枚举白名单 ---------------------------------------------------

interface StageWrappedError extends GeminiErrorWithFallbackTrace {
  failedStage?: EmotionModelStage;
  failedSegmentIndex?: number;
}

interface PlannedEmotionSegment {
  segmentIndex: number;
  segmentId: string;
  sceneIds: string[];
  scopeDigest: string;
}

interface LocalEmotionSegmentCachedPayload {
  segmentIndex: number;
  segmentId: string;
  sceneIds: string[];
  scopeDigest: string;
  modelEngine: string;
  processedAt: string;
  sceneBeats: SceneEmotionBeat[];
  characterPoints: CharacterEmotionPoint[];
  dialogueCues: DialogueEmotionCue[];
  localUnknowns: EmotionUnknownEntry[];
  localAmbiguities: EmotionAmbiguityEntry[];
  parseDiagnostics: EmotionStageParseDiagnostics;
  rawResponseArtifact: EmotionRawModelResponseArtifactRecord;
  modelExecution: ModelStageExecutionRecord;
}

interface GlobalEmotionArcOutput {
  overallEmotionArc: OverallEmotionArc;
  characterArcs: CharacterEmotionArc[];
  turningPoints: EmotionTurningPoint[];
  transitions: EmotionTransition[];
  audienceEmotionCurve: AudienceEmotionNode[];
  unknowns: EmotionUnknownEntry[];
  ambiguities: EmotionAmbiguityEntry[];
  modelEngine: string;
  parseDiagnostics: EmotionStageParseDiagnostics;
  rawResponseArtifact: EmotionRawModelResponseArtifactRecord;
  modelExecution: ModelStageExecutionRecord;
}

const VALID_ARC_PATTERNS = new Set<OverallEmotionArcPattern>([
  'RISING_TRAGEDY',
  'REDEMPTION_RISE',
  'SUSPENSE_ESCALATION',
  'MASKED_CONFLICT',
  'CATHARTIC_REVERSAL',
  'BITTERSWEET_RESOLUTION',
  'CYCLICAL_TENSION',
  'UNKNOWN',
]);

const VALID_MASKING = new Set<EmotionMaskingStrategy>([
  'NONE',
  'SUPPRESSION',
  'FAKE_CALM',
  'DECEPTIVE_WARMTH',
  'DEFENSIVE_COLDNESS',
  'EVASION',
  'UNKNOWN',
]);

const VALID_SHIFT_TYPES = new Set<EmotionShiftType>([
  'BASELINE',
  'GRADUAL_BUILD',
  'SUDDEN_SPIKE',
  'SUPPRESSED_DROP',
  'RELEASE',
  'REVERSAL',
  'LINGERING_AFTERSHOCK',
  'UNKNOWN',
]);

const VALID_TENSION_BANDS = new Set<TensionBand>(['LOW', 'MEDIUM', 'HIGH', 'PEAK', 'RELEASE', 'UNKNOWN']);

const VALID_TEMPOS = new Set<RhythmTempo>([
  'STILL',
  'SLOW_BURN',
  'BUILDING',
  'RAPID_ESCALATION',
  'BREATH_HOLD',
  'AFTERSHOCK',
  'UNKNOWN',
]);

const VALID_TURNING_KINDS = new Set<EmotionTurningPointKind>([
  'ESCALATION',
  'CRACK_IN_MASK',
  'MISUNDERSTANDING_BREAK',
  'TRUTH_REVELATION_SHIFT',
  'CLIMAX_RELEASE',
  'SUSPENSE_FREEZE',
]);

const VALID_TRANSITION_KINDS = new Set<EmotionTransitionKind>([
  'CONTINUOUS_CARRY',
  'MOTIVATED_SHIFT',
  'CONTRAST_CUT',
  'WITHHELD_TENSION',
  'SUDDEN_BREAK_RISK',
  'UNKNOWN',
]);

const VALID_RESTRAINT_LEVELS = new Set<RestraintLevel>([
  'OPEN',
  'CONTROLLED',
  'HIGHLY_RESTRAINED',
  'BREAKING',
  'UNKNOWN',
]);

// ---- 辅助工具 ---------------------------------------------------------------

function wrapEmotionStageError(
  message: string,
  causeErr: unknown,
  stage: EmotionModelStage,
  segmentIndex?: number,
): Error {
  const wrapped: StageWrappedError = new Error(message);
  const trace = getFallbackTraceFromError(causeErr);
  if (trace) {
    wrapped.fallbackTrace = {
      primaryModel: trace.primaryModel,
      usedModel: trace.usedModel,
      degraded: trace.degraded,
      attempts: trace.attempts.map((a) => ({ ...a })),
      ...(trace.succeeded !== undefined ? { succeeded: trace.succeeded } : {}),
      ...(trace.totalDurationMs !== undefined ? { totalDurationMs: trace.totalDurationMs } : {}),
    };
  }
  wrapped.failedStage = stage;
  if (segmentIndex !== undefined) wrapped.failedSegmentIndex = segmentIndex;
  return wrapped;
}

function summarizeFallbackTraceReason(trace: GeminiFallbackTrace): string {
  const parts = trace.attempts.map((a) => {
    const codePart = a.statusCode !== undefined ? `(HTTP ${a.statusCode})` : '';
    return `${a.model}#${a.attempt} ${a.errorCategory}${codePart}`;
  });
  return `主模型 ${trace.primaryModel} 降级至 ${trace.usedModel}：${parts.join('；') || '主模型未直接完成请求'}`;
}

function buildEmotionStageExecutionRecord(
  stage: EmotionModelStage,
  resp: EmotionArcModelResponse,
  segmentIndex?: number,
): ModelStageExecutionRecord {
  const mappedStage: ModelStageExecutionRecord['stage'] =
    stage === 'GLOBAL_EMOTION_ARC' ? 'GLOBAL_SYNTHESIS' : 'LOCAL_CHUNK';
  const isHighWeightStage = stage === 'GLOBAL_EMOTION_ARC';
  const trace = resp.fallbackTrace;

  if (trace) {
    const clonedTrace: GeminiFallbackTrace = {
      primaryModel: trace.primaryModel,
      usedModel: trace.usedModel,
      degraded: trace.degraded,
      attempts: trace.attempts.map((a) => ({ ...a })),
      ...(trace.succeeded !== undefined ? { succeeded: trace.succeeded } : {}),
      ...(trace.totalDurationMs !== undefined ? { totalDurationMs: trace.totalDurationMs } : {}),
    };
    const degraded = clonedTrace.degraded;
    return {
      stage: mappedStage,
      ...(segmentIndex !== undefined ? { chunkIndex: segmentIndex } : {}),
      expectedPrimaryModel: clonedTrace.primaryModel,
      actualModelEngine: resp.engine || `Gemini (${clonedTrace.usedModel})`,
      degradedFromPrimaryModel: degraded,
      isHighWeightStage,
      telemetryAvailability: 'AVAILABLE',
      fallbackTrace: clonedTrace,
      ...(degraded
        ? { degradationReason: resp.degradationReason || summarizeFallbackTraceReason(clonedTrace) }
        : {}),
    };
  }

  const expectedPrimaryModel = resp.expectedPrimaryModel || DEFAULT_EXPECTED_PRIMARY_GEMINI_MODEL;
  const degraded =
    resp.degradedFromPrimaryModel !== undefined
      ? resp.degradedFromPrimaryModel
      : isLightweightFallbackEngine(resp.engine);
  return {
    stage: mappedStage,
    ...(segmentIndex !== undefined ? { chunkIndex: segmentIndex } : {}),
    expectedPrimaryModel,
    actualModelEngine: resp.engine,
    degradedFromPrimaryModel: degraded,
    isHighWeightStage,
    telemetryAvailability: 'UNAVAILABLE',
    ...(degraded
      ? {
          degradationReason:
            resp.degradationReason ||
            `实际执行模型 ${resp.engine} 为轻量回退模型，偏离预期主模型 ${expectedPrimaryModel}（缺少底层 fallbackTrace，telemetryAvailability=UNAVAILABLE）`,
        }
      : {}),
  };
}

function isValidStoryGraph(val: unknown): val is StoryUnderstandingGraph {
  if (!val || typeof val !== 'object') return false;
  const g = val as Partial<StoryUnderstandingGraph>;
  return (
    g.schemaVersion === STORY_GRAPH_SCHEMA_VERSION &&
    typeof g.graphId === 'string' &&
    Boolean(g.EvidenceLineage?.identity?.workId) &&
    Array.isArray(g.StoryEvents) &&
    Array.isArray(g.CharacterProfiles) &&
    Boolean(g.ValidationResults)
  );
}

function isValidFactsEnvelope(val: unknown): val is UnifiedStoryFactsEnvelope {
  if (!val || typeof val !== 'object') return false;
  const e = val as Partial<UnifiedStoryFactsEnvelope>;
  return (
    e.schemaVersion === FACTS_ENVELOPE_SCHEMA_VERSION &&
    typeof e.envelopeId === 'string' &&
    Boolean(e.identity?.workId) &&
    Array.isArray(e.scenes)
  );
}

function asString(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v.trim() : fallback;
}

function asStringArray(v: unknown): string[] {
  if (typeof v === 'string') {
    const t = v.trim();
    return t ? [t] : [];
  }
  if (!Array.isArray(v)) return [];
  return v.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean);
}

function clampNumber(v: unknown, min: number, max: number, fallback: number): { value: number; usedFallback: boolean } {
  if (typeof v === 'number' && Number.isFinite(v)) {
    return { value: Math.round(Math.min(max, Math.max(min, v))), usedFallback: false };
  }
  if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) {
    return { value: Math.round(Math.min(max, Math.max(min, Number(v)))), usedFallback: false };
  }
  return { value: fallback, usedFallback: true };
}

function asEpistemic(v: unknown, fallback: EpistemicStatus = 'CANDIDATE_INFERENCE'): EpistemicStatus {
  if (v === 'FACT' || v === 'CANDIDATE_INFERENCE' || v === 'UNKNOWN') return v;
  return fallback;
}

function dedupeEvidenceRefs(refs: EvidenceRef[]): EvidenceRef[] {
  const seen = new Set<string>();
  const out: EvidenceRef[] = [];
  for (const r of refs) {
    if (!r || !r.evidenceId || seen.has(r.evidenceId)) continue;
    seen.add(r.evidenceId);
    out.push(r);
  }
  return out;
}

function isNonEmpty(v: unknown): boolean {
  if (v === undefined || v === null) return false;
  if (typeof v === 'string') return v.trim().length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v as Record<string, unknown>).length > 0;
  return true;
}

class EmotionParseDiagnosticsCollector {
  private rawFieldCount = 0;
  private mappedFieldCount = 0;
  private unrecognizedFieldCount = 0;
  private missingRequiredFieldCount = 0;
  private aliasMappedCount = 0;
  private placeholderFallbackCount = 0;
  private aliasMappings: AliasMappingEvent[] = [];
  private unrecognizedFields: UnmappedFieldRecord[] = [];
  private missingRequiredFields: string[] = [];

  constructor(
    private readonly stage: EmotionModelStage,
    private readonly modelEngine: string,
    private readonly segmentIndex?: number,
    private readonly rawResponseArtifactPath?: string,
  ) {}

  pick(
    obj: Record<string, unknown>,
    itemPath: string,
    canonicalKey: string,
    aliases: readonly string[] = [],
    opts?: { required?: boolean; allowNullAsValid?: boolean },
  ): unknown {
    const hasCanon = Object.prototype.hasOwnProperty.call(obj, canonicalKey);
    const canonVal = obj[canonicalKey];
    const canonValid =
      hasCanon && (isNonEmpty(canonVal) || (opts?.allowNullAsValid && canonVal === null) || typeof canonVal === 'boolean' || typeof canonVal === 'number');

    if (canonValid) return canonVal;

    for (const alias of aliases) {
      if (Object.prototype.hasOwnProperty.call(obj, alias)) {
        const val = obj[alias];
        if (isNonEmpty(val) || (opts?.allowNullAsValid && val === null) || typeof val === 'boolean' || typeof val === 'number') {
          this.aliasMappedCount += 1;
          this.aliasMappings.push({
            path: `${itemPath}.${canonicalKey}`,
            canonicalField: canonicalKey,
            sourceField: alias,
          });
          return val;
        }
      }
    }

    if (opts?.required) {
      this.missingRequiredFieldCount += 1;
      this.missingRequiredFields.push(`${itemPath}.${canonicalKey}`);
    }
    return undefined;
  }

  accountObject(obj: Record<string, unknown>, itemPath: string, recognizedKeys: readonly string[]): void {
    const set = new Set(recognizedKeys);
    for (const key of Object.keys(obj)) {
      this.rawFieldCount += 1;
      if (set.has(key)) {
        this.mappedFieldCount += 1;
      } else {
        this.unrecognizedFieldCount += 1;
        this.unrecognizedFields.push({ path: itemPath, fieldName: key });
      }
    }
  }

  recordPlaceholder(): void {
    this.placeholderFallbackCount += 1;
  }

  finalize(): EmotionStageParseDiagnostics {
    const rate = this.rawFieldCount > 0 ? Math.round((this.mappedFieldCount / this.rawFieldCount) * 1000) / 1000 : 1;
    return {
      stage: this.stage,
      ...(this.segmentIndex !== undefined ? { segmentIndex: this.segmentIndex } : {}),
      modelEngine: this.modelEngine,
      rawFieldCount: this.rawFieldCount,
      mappedFieldCount: this.mappedFieldCount,
      unrecognizedFieldCount: this.unrecognizedFieldCount,
      missingRequiredFieldCount: this.missingRequiredFieldCount,
      aliasMappedCount: this.aliasMappedCount,
      placeholderFallbackCount: this.placeholderFallbackCount,
      parseSuccessRate: rate,
      aliasMappings: this.aliasMappings,
      unrecognizedFields: this.unrecognizedFields,
      missingRequiredFields: this.missingRequiredFields,
      ...(this.rawResponseArtifactPath ? { rawResponseArtifactPath: this.rawResponseArtifactPath } : {}),
    };
  }
}

// ---- Layer 1：分段规划与作用域摘要 ------------------------------------------

function planEmotionSegments(
  storyGraph: StoryUnderstandingGraph,
  envelope: UnifiedStoryFactsEnvelope,
  maxScenesPerSegment: number,
): PlannedEmotionSegment[] {
  const scenes = envelope.scenes;
  const perSeg = Math.max(1, Math.min(8, Math.floor(maxScenesPerSegment || 4)));
  const protectedPayload = storyGraph.EvidenceLineage.protectedUserDecisions;
  const segments: PlannedEmotionSegment[] = [];

  for (let i = 0; i < scenes.length; i += perSeg) {
    const slice = scenes.slice(i, i + perSeg);
    const sceneIds = slice.map((s) => s.sceneId);
    const sceneSet = new Set(sceneIds);
    const segIndex = segments.length;

    const sliceEvents = storyGraph.StoryEvents.filter((e) => e.sceneId && sceneSet.has(e.sceneId));
    const sliceSubtexts = storyGraph.NarrativeSegments.flatMap((ns) => ns.dialogueSubtexts).filter(
      (d) => d.sceneId && sceneSet.has(d.sceneId),
    );
    const sliceTriggers = storyGraph.EmotionTriggers.filter((t) => t.sceneId && sceneSet.has(t.sceneId));
    const sliceKnowledge = storyGraph.CharacterKnowledgeStates.filter((k) => sceneSet.has(k.sceneId));
    const sliceRelEvos = storyGraph.RelationshipEvolution.filter((r) => sceneSet.has(r.stageSceneId));
    const scopeDigest = sha256String(
      JSON.stringify({
        sceneIds,
        sceneDigests: sceneIds.map((id) => envelope.scopeDigests[id] || ''),
        charactersDigest: envelope.scopeDigests.CHARACTERS || '',
        eventSummaries: sliceEvents.map((e) => ({ id: e.eventId, what: e.whatHappened, tags: e.dramaticTags })),
        subtexts: sliceSubtexts.map((d) => ({
          id: d.dialogueId,
          intent: d.trueIntent,
          gap: d.surfaceVsIntentGap,
          type: d.deceptionOrConcealmentType,
        })),
        triggers: sliceTriggers.map((t) => ({ id: t.triggerId, before: t.emotionBefore, after: t.emotionAfter })),
        knowledgeCount: sliceKnowledge.length,
        relEvos: sliceRelEvos.map((r) => ({ id: r.evolutionId, before: r.beforeState, after: r.afterState, t: r.tensionLevel })),
        protectedPayload,
      }),
    );

    segments.push({
      segmentIndex: segIndex,
      segmentId: `EMOSEG_${String(segIndex + 1).padStart(2, '0')}`,
      sceneIds,
      scopeDigest,
    });
  }

  return segments;
}

// ---- Layer 2：局部场景情绪节拍与人物情绪点理解 ------------------------------

async function runLocalEmotionBeatsStage(params: {
  activeRoot: string;
  workKey: string;
  segment: PlannedEmotionSegment;
  segmentCount: number;
  storyGraph: StoryUnderstandingGraph;
  envelope: UnifiedStoryFactsEnvelope;
  modelInvoker: EmotionArcModelInvoker;
}): Promise<LocalEmotionSegmentCachedPayload> {
  const { activeRoot, workKey, segment, segmentCount, storyGraph, envelope, modelInvoker } = params;
  const sceneSet = new Set(segment.sceneIds);
  const isReverseOnly = envelope.sourceSummary.primaryInputKind === 'reverse_video';

  const scenes = envelope.scenes.filter((s) => sceneSet.has(s.sceneId));
  const events = storyGraph.StoryEvents.filter((e) => e.sceneId && sceneSet.has(e.sceneId));
  const subtexts = storyGraph.NarrativeSegments.flatMap((ns) => ns.dialogueSubtexts).filter(
    (d) => d.sceneId && sceneSet.has(d.sceneId),
  );
  const triggers = storyGraph.EmotionTriggers.filter((t) => t.sceneId && sceneSet.has(t.sceneId));
  const knowledge = storyGraph.CharacterKnowledgeStates.filter((k) => sceneSet.has(k.sceneId));
  const relEvos = storyGraph.RelationshipEvolution.filter((r) => sceneSet.has(r.stageSceneId));
  const characters = storyGraph.CharacterProfiles.map((p) => ({
    entityRef: p.entityRef,
    entityKind: p.entityKind,
    displayName: p.displayName,
    sceneScopedIdentityKey: p.sceneScopedIdentityKey,
    currentGoal: p.currentGoal,
    coreConflicts: p.coreConflicts,
  }));

  const reqPayload: Record<string, unknown> = {
    inputKind: envelope.sourceSummary.primaryInputKind,
    segmentId: segment.segmentId,
    segmentIndex: segment.segmentIndex,
    segmentCount,
    scenes: scenes.map((s) => ({
      sceneId: s.sceneId,
      orderIndex: s.orderIndex,
      title: s.title,
      location: s.location,
      timeOfDay: s.timeOfDay,
      summary: s.summary,
    })),
    events: events.map((e) => ({
      eventId: e.eventId,
      sceneId: e.sceneId,
      whatHappened: e.whatHappened,
      participants: e.participants,
      dramaticTags: e.dramaticTags,
      factClassification: e.factClassification,
    })),
    dialogueSubtexts: subtexts.map((d) => ({
      dialogueId: d.dialogueId,
      sceneId: d.sceneId,
      speakerRef: d.speakerRef,
      literalText: d.literalText,
      contextualMeaning: d.contextualMeaning,
      trueIntent: d.trueIntent,
      surfaceVsIntentGap: d.surfaceVsIntentGap,
      deceptionOrConcealmentType: d.deceptionOrConcealmentType,
      verificationStatus: d.verificationStatus,
    })),
    emotionTriggers: triggers,
    knowledgeStates: knowledge,
    relationshipEvolution: relEvos,
    characters,
    protectedUserDecisions: storyGraph.EvidenceLineage.protectedUserDecisions,
  };

  const systemInstruction = [
    '你是 AIstudio V2 的官方 S2 情绪曲线导演（Emotion Arc Director）。',
    '你的唯一职责：基于上游 S1 完整剧情理解图谱，设计精细的场景情绪节拍、人物表层/底层情绪轨迹与掩饰策略、以及对白情绪线索。',
    '严格纪律：',
    '1. 严格区分 surfaceEmotion（外在表露）与 underlyingEmotion（内在真实情绪），当 S1 发现潜台词/欺骗/隐瞒/反讽时必须体现落差与 maskingStrategy。',
    '2. 严格保留 S1 的 entityRef、entityKind 与 sceneScopedIdentityKey，绝不合并跨场同名人物，绝不将 VISUAL_INSTANCE/IDENTITY_CANDIDATE 升级为正式角色。',
    '3. UNVERIFIED_MACHINE_ASR 对白线索的 epistemicStatus 严禁填 FACT；纯反推视频（reverse_video）下无法直接观察的人物内心情绪严禁标为 FACT（必须用 CANDIDATE_INFERENCE 或 UNKNOWN）。',
    '4. 严禁越界写 S3 机位/景别/焦段/打光/微表演调度，严禁写 S5 视频提示词。',
    '5. 严格遵守 protectedUserDecisions 中的 P1/P2 用户确认情绪基调，不得静默推翻。',
    '6. 仅输出严格符合下方 Schema 的纯 JSON 对象，不要包含 Markdown 代码围栏或额外说明。',
    '',
    buildS2StageSchemaPromptBlock('LOCAL_EMOTION_BEATS'),
  ].join('\n');

  const prompt = `请为以下分片（${segment.segmentId}，共 ${segmentCount} 片）生成 S2 局部情绪节拍、人物情绪点与对白情绪线索 JSON：\n${JSON.stringify(reqPayload, null, 2)}`;

  let resp: EmotionArcModelResponse;
  try {
    resp = await modelInvoker({
      stage: 'LOCAL_EMOTION_BEATS',
      activeRoot,
      workId: envelope.identity.workId,
      segmentIndex: segment.segmentIndex,
      segmentCount,
      sceneIds: segment.sceneIds,
      systemInstruction,
      prompt,
      jsonMode: true,
      payload: reqPayload,
    });
  } catch (err) {
    throw wrapEmotionStageError(
      `S2 Layer2 分片 ${segment.segmentId} 模型调用失败：${err instanceof Error ? err.message : String(err)}`,
      err,
      'LOCAL_EMOTION_BEATS',
      segment.segmentIndex,
    );
  }

  const rawResponseArtifact = persistEmotionRawModelResponse(
    activeRoot,
    workKey,
    envelope.identity.runId,
    'LOCAL_EMOTION_BEATS',
    resp.engine,
    resp.text,
    segment.segmentIndex,
  );
  const modelExecution = buildEmotionStageExecutionRecord('LOCAL_EMOTION_BEATS', resp, segment.segmentIndex);

  let parsed: Record<string, unknown>;
  try {
    parsed = parseLooseJson(resp.text) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('顶层结果不是 JSON 对象');
    }
  } catch (err) {
    throw new Error(
      `S2 Layer2 分片 ${segment.segmentId} 返回内容无法解析为有效 JSON：${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const diag = new EmotionParseDiagnosticsCollector(
    'LOCAL_EMOTION_BEATS',
    resp.engine,
    segment.segmentIndex,
    rawResponseArtifact.artifactPath,
  );
  diag.accountObject(parsed, 'root', ['sceneBeats', 'characterPoints', 'dialogueCues', 'localUnknowns', 'localAmbiguities']);

  const sceneById = new Map(scenes.map((s) => [s.sceneId, s]));
  const eventById = new Map(storyGraph.StoryEvents.map((e) => [e.eventId, e]));
  const subtextById = new Map(subtexts.map((d) => [d.dialogueId, d]));
  const charByScopedKey = new Map(storyGraph.CharacterProfiles.map((p) => [p.sceneScopedIdentityKey, p]));
  const charByRef = new Map(storyGraph.CharacterProfiles.map((p) => [p.entityRef, p]));
  const workSourceId = envelope.sourceSummary.sources[0]?.sourceId || storyGraph.graphId;

  const fallbackSceneRefs = (sceneId: string): EvidenceRef[] => {
    const sc = sceneById.get(sceneId);
    const evRefs = events.filter((e) => e.sceneId === sceneId).flatMap((e) => e.trace.evidenceRefs);
    return dedupeEvidenceRefs([...(sc?.meta.evidenceRefs ?? []), ...evRefs, ...storyGraph.StoryOverview.trace.evidenceRefs]).slice(0, 6);
  };

  // 解析 sceneBeats
  const rawBeats = diag.pick(parsed, 'root', 'sceneBeats', ['beats', 'scenes'], { required: true });
  const sceneBeats: SceneEmotionBeat[] = [];
  const coveredBeatScenes = new Set<string>();

  if (Array.isArray(rawBeats)) {
    rawBeats.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const obj = item as Record<string, unknown>;
      const p = `sceneBeats[${idx}]`;
      diag.accountObject(obj, p, [
        'beatId',
        'sceneId',
        'entryEmotion',
        'peakEmotion',
        'exitEmotion',
        'tensionLevel',
        'tensionBand',
        'rhythmTempo',
        'primaryConflictAxis',
        'dramaticIronyGap',
        'keyEventIds',
        'featuredEntityRefs',
        'subtextTensionNotes',
      ]);
      const sceneId = asString(diag.pick(obj, p, 'sceneId', ['scene_id'], { required: true }));
      if (!sceneId || !sceneById.has(sceneId)) return;
      coveredBeatScenes.add(sceneId);
      const sc = sceneById.get(sceneId)!;
      const tVal = clampNumber(diag.pick(obj, p, 'tensionLevel', ['tension'], { required: true }), 0, 100, 50);
      if (tVal.usedFallback) diag.recordPlaceholder();
      const rawBand = asString(diag.pick(obj, p, 'tensionBand', [], { required: true })).toUpperCase() as TensionBand;
      const tensionBand: TensionBand = VALID_TENSION_BANDS.has(rawBand) ? rawBand : 'UNKNOWN';
      const rawTempo = asString(diag.pick(obj, p, 'rhythmTempo', ['tempo'], { required: true })).toUpperCase() as RhythmTempo;
      const rhythmTempo: RhythmTempo = VALID_TEMPOS.has(rawTempo) ? rawTempo : 'UNKNOWN';
      const rawKeyEvents = asStringArray(diag.pick(obj, p, 'keyEventIds', ['eventIds'], { required: true })).filter((id) =>
        eventById.has(id),
      );
      const sceneEventIds = events.filter((e) => e.sceneId === sceneId).map((e) => e.eventId);
      const keyEventIds = rawKeyEvents.length > 0 ? rawKeyEvents : sceneEventIds;
      const featuredEntityRefs = asStringArray(diag.pick(obj, p, 'featuredEntityRefs', ['participants'], { required: true }));

      sceneBeats.push({
        beatId: asString(obj.beatId) || `BEAT_${sceneId}`,
        sceneId,
        orderIndex: sc.orderIndex,
        sceneTitle: sc.title,
        entryEmotion: asString(diag.pick(obj, p, 'entryEmotion', [], { required: true })) || 'UNKNOWN',
        peakEmotion: asString(diag.pick(obj, p, 'peakEmotion', [], { required: true })) || 'UNKNOWN',
        exitEmotion: asString(diag.pick(obj, p, 'exitEmotion', [], { required: true })) || 'UNKNOWN',
        tensionLevel: tVal.value,
        tensionBand,
        rhythmTempo,
        primaryConflictAxis: asString(diag.pick(obj, p, 'primaryConflictAxis', ['conflictAxis'], { required: true })) || 'UNKNOWN',
        dramaticIronyGap: asString(diag.pick(obj, p, 'dramaticIronyGap', [], { allowNullAsValid: true })) || null,
        keyEventIds,
        featuredEntityRefs,
        subtextTensionNotes: asStringArray(diag.pick(obj, p, 'subtextTensionNotes', [])),
        trace: {
          storyEventIds: keyEventIds,
          sourceFactIds: [sceneId, ...keyEventIds],
          sourceId: workSourceId,
          evidenceRefs: fallbackSceneRefs(sceneId),
          epistemicStatus: isReverseOnly ? 'CANDIDATE_INFERENCE' : 'CANDIDATE_INFERENCE',
          authorityLevel: 'P4_AI_INFERENCE',
          scope: { level: 'scene', scopeId: sceneId },
          version: storyGraph.graphVersion,
          confidence: 0.82,
        },
      });
    });
  }

  // 解析 characterPoints（严格维持 S1 sceneScopedIdentityKey 与 entityKind）
  const rawPoints = diag.pick(parsed, 'root', 'characterPoints', ['characterEmotionPoints'], { required: true });
  const characterPoints: CharacterEmotionPoint[] = [];

  if (Array.isArray(rawPoints)) {
    rawPoints.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const obj = item as Record<string, unknown>;
      const p = `characterPoints[${idx}]`;
      diag.accountObject(obj, p, [
        'pointId',
        'entityRef',
        'sceneScopedIdentityKey',
        'sceneId',
        'eventId',
        'surfaceEmotion',
        'underlyingEmotion',
        'surfaceMatchesUnderlying',
        'maskingStrategy',
        'intensity',
        'valence',
        'arousal',
        'shiftType',
        'motivationSummary',
        'epistemicStatus',
      ]);
      const sceneId = asString(diag.pick(obj, p, 'sceneId', [], { required: true }));
      if (!sceneId || !sceneById.has(sceneId)) return;
      const sc = sceneById.get(sceneId)!;
      const rawScopedKey = asString(diag.pick(obj, p, 'sceneScopedIdentityKey', [], { required: true }));
      const rawEntityRef = asString(diag.pick(obj, p, 'entityRef', ['characterRef'], { required: true }));
      const matchedProfile =
        (rawScopedKey ? charByScopedKey.get(rawScopedKey) : undefined) ??
        (rawEntityRef ? charByRef.get(rawEntityRef) : undefined);
      const entityRef = matchedProfile?.entityRef || rawEntityRef || 'UNKNOWN';
      const rawEventId = asString(diag.pick(obj, p, 'eventId', [], { allowNullAsValid: true }));
      const eventId = rawEventId && eventById.has(rawEventId) ? rawEventId : null;
      const surfaceEmotion = asString(diag.pick(obj, p, 'surfaceEmotion', [], { required: true })) || 'UNKNOWN';
      const underlyingEmotion = asString(diag.pick(obj, p, 'underlyingEmotion', [], { required: true })) || 'UNKNOWN';
      const rawGap = diag.pick(obj, p, 'surfaceMatchesUnderlying', [], { required: true });
      const surfaceMatchesUnderlying: boolean | 'UNKNOWN' =
        typeof rawGap === 'boolean' ? rawGap : 'UNKNOWN';
      const rawMask = asString(diag.pick(obj, p, 'maskingStrategy', [], { required: true })).toUpperCase() as EmotionMaskingStrategy;
      const maskingStrategy: EmotionMaskingStrategy = VALID_MASKING.has(rawMask) ? rawMask : 'UNKNOWN';
      const intensity = clampNumber(diag.pick(obj, p, 'intensity', [], { required: true }), 0, 100, 50);
      const valence = clampNumber(diag.pick(obj, p, 'valence', [], { required: true }), -100, 100, 0);
      const arousal = clampNumber(diag.pick(obj, p, 'arousal', [], { required: true }), 0, 100, 50);
      const rawShift = asString(diag.pick(obj, p, 'shiftType', [], { required: true })).toUpperCase() as EmotionShiftType;
      const shiftType: EmotionShiftType = VALID_SHIFT_TYPES.has(rawShift) ? rawShift : 'UNKNOWN';
      const motivationSummary = asString(diag.pick(obj, p, 'motivationSummary', ['rationale'], { required: true })) || 'UNKNOWN';
      let epistemicStatus = asEpistemic(diag.pick(obj, p, 'epistemicStatus', []), 'CANDIDATE_INFERENCE');

      // 反推模式铁律：不可直接观察的内心情绪严禁标为 FACT
      if (
        isReverseOnly &&
        epistemicStatus === 'FACT' &&
        (surfaceMatchesUnderlying === false || underlyingEmotion !== surfaceEmotion)
      ) {
        epistemicStatus = underlyingEmotion === 'UNKNOWN' ? 'UNKNOWN' : 'CANDIDATE_INFERENCE';
      }

      const evRefs = eventId ? eventById.get(eventId)!.trace.evidenceRefs : fallbackSceneRefs(sceneId);

      characterPoints.push({
        pointId: asString(obj.pointId) || `EP_${sceneId}_${entityRef}_${idx + 1}`,
        sceneId,
        eventId,
        orderIndex: sc.orderIndex * 100 + idx,
        surfaceEmotion,
        underlyingEmotion,
        surfaceMatchesUnderlying,
        maskingStrategy,
        intensity: intensity.value,
        valence: valence.value,
        arousal: arousal.value,
        shiftType,
        motivationSummary,
        trace: {
          storyEventIds: eventId ? [eventId] : [],
          sourceFactIds: [entityRef, sceneId, ...(eventId ? [eventId] : [])],
          sourceId: workSourceId,
          evidenceRefs: dedupeEvidenceRefs(evRefs),
          epistemicStatus,
          authorityLevel: 'P4_AI_INFERENCE',
          scope: { level: 'scene', scopeId: sceneId },
          version: storyGraph.graphVersion,
          confidence: isReverseOnly ? 0.65 : 0.82,
        },
      });
    });
  }

  // 解析 dialogueCues（严格守护未核对机器 ASR 严禁标 FACT）
  const rawCues = diag.pick(parsed, 'root', 'dialogueCues', [], { required: true });
  const dialogueCues: DialogueEmotionCue[] = [];
  if (Array.isArray(rawCues)) {
    rawCues.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const obj = item as Record<string, unknown>;
      const p = `dialogueCues[${idx}]`;
      diag.accountObject(obj, p, [
        'cueId',
        'dialogueId',
        'surfaceEmotionTone',
        'underlyingEmotionTone',
        'surfaceVsUnderlyingGap',
        'intensity',
        'restraintLevel',
        'epistemicStatus',
      ]);
      const dialogueId = asString(diag.pick(obj, p, 'dialogueId', [], { required: true }));
      if (!dialogueId) return;
      const sub = subtextById.get(dialogueId);
      const envDlg = envelope.dialogues.find((d) => d.dialogueId === dialogueId);
      const verificationStatus = sub?.verificationStatus ?? envDlg?.verificationStatus;
      let epistemicStatus = asEpistemic(diag.pick(obj, p, 'epistemicStatus', []), 'CANDIDATE_INFERENCE');
      if (verificationStatus === 'UNVERIFIED_MACHINE_ASR' && epistemicStatus === 'FACT') {
        epistemicStatus = 'CANDIDATE_INFERENCE';
      }
      const rawGap = diag.pick(obj, p, 'surfaceVsUnderlyingGap', [], { required: true });
      const surfaceVsUnderlyingGap: boolean | 'UNKNOWN' = typeof rawGap === 'boolean' ? rawGap : 'UNKNOWN';
      const intensity = clampNumber(diag.pick(obj, p, 'intensity', [], { required: true }), 0, 100, 50);
      const rawRes = asString(diag.pick(obj, p, 'restraintLevel', [], { required: true })).toUpperCase() as RestraintLevel;
      const restraintLevel: RestraintLevel = VALID_RESTRAINT_LEVELS.has(rawRes) ? rawRes : 'UNKNOWN';

      dialogueCues.push({
        cueId: asString(obj.cueId) || `DCUE_${dialogueId}`,
        dialogueId,
        sceneId: sub?.sceneId ?? envDlg?.sceneId ?? null,
        speakerRef: sub?.speakerRef ?? envDlg?.speakerRef ?? null,
        surfaceEmotionTone: asString(diag.pick(obj, p, 'surfaceEmotionTone', [], { required: true })) || 'UNKNOWN',
        underlyingEmotionTone: asString(diag.pick(obj, p, 'underlyingEmotionTone', [], { required: true })) || 'UNKNOWN',
        surfaceVsUnderlyingGap,
        intensity: intensity.value,
        restraintLevel,
        verificationStatus,
        trace: {
          storyEventIds: [],
          sourceFactIds: [dialogueId],
          sourceId: workSourceId,
          evidenceRefs: dedupeEvidenceRefs([...(sub?.trace.evidenceRefs ?? []), ...(envDlg?.meta.evidenceRefs ?? [])]),
          epistemicStatus,
          authorityLevel: 'P4_AI_INFERENCE',
          scope: sub?.sceneId ? { level: 'scene', scopeId: sub.sceneId } : { level: 'work', scopeId: 'WORK' },
          version: storyGraph.graphVersion,
          confidence: verificationStatus === 'UNVERIFIED_MACHINE_ASR' ? 0.55 : 0.84,
        },
      });
    });
  }

  // 解析 localUnknowns / localAmbiguities
  const localUnknowns: EmotionUnknownEntry[] = [];
  if (Array.isArray(parsed.localUnknowns)) {
    parsed.localUnknowns.forEach((u, i) => {
      if (!u || typeof u !== 'object') return;
      const rec = u as Record<string, unknown>;
      const desc = asString(rec.description);
      if (!desc) return;
      const scId = asString(rec.sceneId);
      localUnknowns.push({
        unknownId: asString(rec.unknownId) || `EUNK_${segment.segmentId}_${i + 1}`,
        category: asString(rec.category) || 'emotion_uncertainty',
        description: desc,
        missingEvidence: asStringArray(rec.missingEvidence),
        scope: scId ? { level: 'scene', scopeId: scId } : { level: 'work', scopeId: 'WORK' },
        epistemicStatus: 'UNKNOWN',
      });
    });
  }

  const localAmbiguities: EmotionAmbiguityEntry[] = [];
  if (Array.isArray(parsed.localAmbiguities)) {
    parsed.localAmbiguities.forEach((a, i) => {
      if (!a || typeof a !== 'object') return;
      const rec = a as Record<string, unknown>;
      const question = asString(rec.question);
      if (!question) return;
      const sev = rec.severity === 'CORE' ? 'CORE' : 'SECONDARY';
      localAmbiguities.push({
        ambiguityId: asString(rec.ambiguityId) || `EAMB_${segment.segmentId}_${i + 1}`,
        severity: sev,
        question,
        reason: asString(rec.reason) || '情绪基调存在未决分支',
        affectedScopes: asStringArray(rec.affectedScopes),
        status: 'OPEN',
        requiresUserConfirmation: sev === 'CORE' ? true : Boolean(rec.requiresUserConfirmation),
      });
    });
  }

  const payload: LocalEmotionSegmentCachedPayload = {
    segmentIndex: segment.segmentIndex,
    segmentId: segment.segmentId,
    sceneIds: segment.sceneIds,
    scopeDigest: segment.scopeDigest,
    modelEngine: resp.engine,
    processedAt: new Date().toISOString(),
    sceneBeats,
    characterPoints,
    dialogueCues,
    localUnknowns,
    localAmbiguities,
    parseDiagnostics: diag.finalize(),
    rawResponseArtifact,
    modelExecution,
  };

  persistEmotionSegmentCache(activeRoot, workKey, segment.segmentIndex, segment.scopeDigest, payload);
  return payload;
}

// ---- Layer 3：全剧情绪总曲线、人物弧线聚合、拐点、过渡与观众共情曲线 --------

async function runGlobalEmotionArcStage(params: {
  activeRoot: string;
  workKey: string;
  storyGraph: StoryUnderstandingGraph;
  envelope: UnifiedStoryFactsEnvelope;
  segmentOutputs: LocalEmotionSegmentCachedPayload[];
  modelInvoker: EmotionArcModelInvoker;
}): Promise<GlobalEmotionArcOutput> {
  const { activeRoot, workKey, storyGraph, envelope, segmentOutputs, modelInvoker } = params;
  const isReverseOnly = envelope.sourceSummary.primaryInputKind === 'reverse_video';
  const allSceneBeats = segmentOutputs.flatMap((s) => s.sceneBeats).sort((a, b) => a.orderIndex - b.orderIndex);
  const allCharPoints = segmentOutputs.flatMap((s) => s.characterPoints).sort((a, b) => a.orderIndex - b.orderIndex);
  const workSourceId = envelope.sourceSummary.sources[0]?.sourceId || storyGraph.graphId;

  const reqPayload: Record<string, unknown> = {
    inputKind: envelope.sourceSummary.primaryInputKind,
    storyOverview: {
      logline: storyGraph.StoryOverview.logline,
      corePremise: storyGraph.StoryOverview.corePremise,
      mainPlotline: storyGraph.StoryOverview.mainPlotline,
      dramaticStructure: storyGraph.StoryOverview.dramaticStructure,
    },
    storyArcs: storyGraph.StoryArcs.map((a) => ({
      arcId: a.arcId,
      arcType: a.arcType,
      title: a.title,
      turningEventIds: a.turningEventIds,
    })),
    characters: storyGraph.CharacterProfiles.map((p) => ({
      entityRef: p.entityRef,
      entityKind: p.entityKind,
      displayName: p.displayName,
      sceneScopedIdentityKey: p.sceneScopedIdentityKey,
      currentGoal: p.currentGoal,
      coreConflicts: p.coreConflicts,
    })),
    storyEvents: storyGraph.StoryEvents.map((e) => ({
      eventId: e.eventId,
      sceneId: e.sceneId,
      whatHappened: e.whatHappened,
      dramaticTags: e.dramaticTags,
    })),
    plotTwists: storyGraph.PlotTwistsAndRevelations.map((t) => ({
      itemId: t.itemId,
      kind: t.kind,
      sceneId: t.sceneId,
      triggerEventId: t.triggerEventId,
      summary: t.summary,
    })),
    relationshipEvolution: storyGraph.RelationshipEvolution.map((r) => ({
      fromRef: r.fromRef,
      toRef: r.toRef,
      stageSceneId: r.stageSceneId,
      beforeState: r.beforeState,
      afterState: r.afterState,
      tensionLevel: r.tensionLevel,
    })),
    knowledgeStates: storyGraph.CharacterKnowledgeStates.map((k) => ({
      characterRef: k.characterRef,
      sceneId: k.sceneId,
      audienceKnowsMoreThanCharacter: k.audienceKnowsMoreThanCharacter,
      informationAsymmetryWith: k.informationAsymmetryWith,
    })),
    sceneBeats: allSceneBeats.map((b) => ({
      sceneId: b.sceneId,
      entryEmotion: b.entryEmotion,
      peakEmotion: b.peakEmotion,
      exitEmotion: b.exitEmotion,
      tensionLevel: b.tensionLevel,
      tensionBand: b.tensionBand,
    })),
    characterPointsSummary: allCharPoints.map((p) => ({
      entityRef: p.trace.sourceFactIds[0] || 'UNKNOWN',
      sceneId: p.sceneId,
      eventId: p.eventId,
      surfaceEmotion: p.surfaceEmotion,
      underlyingEmotion: p.underlyingEmotion,
      intensity: p.intensity,
      maskingStrategy: p.maskingStrategy,
    })),
    protectedUserDecisions: storyGraph.EvidenceLineage.protectedUserDecisions,
  };

  const systemInstruction = [
    '你是 AIstudio V2 的官方 S2 情绪曲线导演（Emotion Arc Director · 全局综合层）。',
    '请综合局部情绪节拍与上游 S1 完整剧情结构，生成全剧主导情绪曲线、人物整体情绪弧线摘要、关键情绪拐点、场间情绪过渡评估与观众共情张力曲线。',
    '严格纪律：',
    '1. 所有 climaxEventId、triggerEventId、bridgingEventId 必须严格引用输入 storyEvents[].eventId（无法唯一确定填 null）。',
    '2. 必须为每一个 S1 CharacterProfiles（按 sceneScopedIdentityKey 严格区分，绝不合并跨场同名人物）输出对应的 characterArcSummaries。',
    '3. 严禁将视觉实例（VISUAL_INSTANCE）/ 身份候选（IDENTITY_CANDIDATE）升级为正式角色。',
    '4. 严禁输出任何 S3 机位/景别/镜头运动/微动作设计或 S5 视频提示词。',
    '5. 严格遵守 protectedUserDecisions 中的用户 P1/P2 确认决定。',
    '6. 仅输出严格符合下方 Schema 的纯 JSON 对象，不含 Markdown 围栏或多余说明。',
    '',
    buildS2StageSchemaPromptBlock('GLOBAL_EMOTION_ARC'),
  ].join('\n');

  const prompt = `请基于以下全局剧情与局部情绪节拍数据，输出 S2 全局情绪曲线 JSON：\n${JSON.stringify(reqPayload, null, 2)}`;

  let resp: EmotionArcModelResponse;
  try {
    resp = await modelInvoker({
      stage: 'GLOBAL_EMOTION_ARC',
      activeRoot,
      workId: envelope.identity.workId,
      systemInstruction,
      prompt,
      jsonMode: true,
      payload: reqPayload,
    });
  } catch (err) {
    throw wrapEmotionStageError(
      `S2 Layer3 全局情绪综合模型调用失败：${err instanceof Error ? err.message : String(err)}`,
      err,
      'GLOBAL_EMOTION_ARC',
    );
  }

  const rawResponseArtifact = persistEmotionRawModelResponse(
    activeRoot,
    workKey,
    envelope.identity.runId,
    'GLOBAL_EMOTION_ARC',
    resp.engine,
    resp.text,
  );
  const modelExecution = buildEmotionStageExecutionRecord('GLOBAL_EMOTION_ARC', resp);

  let parsed: Record<string, unknown>;
  try {
    parsed = parseLooseJson(resp.text) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('顶层结果不是 JSON 对象');
    }
  } catch (err) {
    throw new Error(
      `S2 Layer3 全局情绪综合返回内容无法解析为有效 JSON：${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const diag = new EmotionParseDiagnosticsCollector(
    'GLOBAL_EMOTION_ARC',
    resp.engine,
    undefined,
    rawResponseArtifact.artifactPath,
  );
  diag.accountObject(parsed, 'root', [
    'overallEmotionArc',
    'characterArcSummaries',
    'turningPoints',
    'transitions',
    'audienceEmotionCurve',
    'unknowns',
    'ambiguities',
  ]);

  const validSceneIds = new Set(envelope.scenes.map((s) => s.sceneId));
  const sceneOrderMap = new Map(envelope.scenes.map((s) => [s.sceneId, s.orderIndex]));
  const eventById = new Map(storyGraph.StoryEvents.map((e) => [e.eventId, e]));
  const workRefs = storyGraph.StoryOverview.trace.evidenceRefs;

  // 1. OverallEmotionArc
  const rawOv = (diag.pick(parsed, 'root', 'overallEmotionArc', ['overallArc'], { required: true }) ?? {}) as Record<
    string,
    unknown
  >;
  diag.accountObject(rawOv, 'overallEmotionArc', [
    'dominantTone',
    'arcPattern',
    'emotionalPremise',
    'openingBaselineEmotion',
    'climaxSceneId',
    'climaxEventId',
    'climaxEmotionPeak',
    'closingResidualEmotion',
    'pacingStrategy',
  ]);
  const rawPattern = asString(diag.pick(rawOv, 'overallEmotionArc', 'arcPattern', [], { required: true })).toUpperCase() as OverallEmotionArcPattern;
  const rawClimaxScene = asString(diag.pick(rawOv, 'overallEmotionArc', 'climaxSceneId', [], { allowNullAsValid: true }));
  const climaxSceneId = rawClimaxScene && validSceneIds.has(rawClimaxScene) ? rawClimaxScene : null;
  const rawClimaxEvent = asString(diag.pick(rawOv, 'overallEmotionArc', 'climaxEventId', [], { allowNullAsValid: true }));
  const climaxEventId = rawClimaxEvent && eventById.has(rawClimaxEvent) ? rawClimaxEvent : null;

  const overallEmotionArc: OverallEmotionArc = {
    dominantTone: asString(diag.pick(rawOv, 'overallEmotionArc', 'dominantTone', [], { required: true })) || 'UNKNOWN',
    arcPattern: VALID_ARC_PATTERNS.has(rawPattern) ? rawPattern : 'UNKNOWN',
    emotionalPremise: asString(diag.pick(rawOv, 'overallEmotionArc', 'emotionalPremise', [], { required: true })) || 'UNKNOWN',
    openingBaselineEmotion:
      asString(diag.pick(rawOv, 'overallEmotionArc', 'openingBaselineEmotion', [], { required: true })) || 'UNKNOWN',
    climaxSceneId,
    climaxEventId,
    climaxEmotionPeak: asString(diag.pick(rawOv, 'overallEmotionArc', 'climaxEmotionPeak', [], { required: true })) || 'UNKNOWN',
    closingResidualEmotion:
      asString(diag.pick(rawOv, 'overallEmotionArc', 'closingResidualEmotion', [], { required: true })) || 'UNKNOWN',
    pacingStrategy: asString(diag.pick(rawOv, 'overallEmotionArc', 'pacingStrategy', [], { required: true })) || 'UNKNOWN',
    trace: {
      storyEventIds: climaxEventId ? [climaxEventId] : storyGraph.StoryEvents.slice(0, 6).map((e) => e.eventId),
      sourceFactIds: [storyGraph.graphId],
      sourceId: workSourceId,
      evidenceRefs: dedupeEvidenceRefs(workRefs),
      epistemicStatus: 'CANDIDATE_INFERENCE',
      authorityLevel: 'P4_AI_INFERENCE',
      scope: { level: 'work', scopeId: 'WORK' },
      version: storyGraph.graphVersion,
      confidence: isReverseOnly ? 0.68 : 0.86,
    },
  };

  // 2. CharacterEmotionArcs（严格按 S1 CharacterProfiles.sceneScopedIdentityKey 聚合，绝不误合并或升级 VI/CC）
  const rawSummaries = diag.pick(parsed, 'root', 'characterArcSummaries', [], { required: true });
  const summaryByScoped = new Map<string, { overallTrajectorySummary: string; dominantInnerConflict: string }>();
  if (Array.isArray(rawSummaries)) {
    rawSummaries.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const obj = item as Record<string, unknown>;
      const p = `characterArcSummaries[${idx}]`;
      diag.accountObject(obj, p, ['entityRef', 'sceneScopedIdentityKey', 'overallTrajectorySummary', 'dominantInnerConflict']);
      const scopedKey = asString(diag.pick(obj, p, 'sceneScopedIdentityKey', [], { required: true }));
      const ref = asString(diag.pick(obj, p, 'entityRef', [], { required: true }));
      const key = scopedKey || ref;
      if (!key) return;
      summaryByScoped.set(key, {
        overallTrajectorySummary:
          asString(diag.pick(obj, p, 'overallTrajectorySummary', [], { required: true })) || 'UNKNOWN',
        dominantInnerConflict: asString(diag.pick(obj, p, 'dominantInnerConflict', [], { required: true })) || 'UNKNOWN',
      });
    });
  }

  // 把 Layer 2 characterPoints 精准分配到每个 S1 人物作用域键
  const pointsByScopedKey = new Map<string, CharacterEmotionPoint[]>();
  for (const pt of allCharPoints) {
    const entityRef = pt.trace.sourceFactIds[0] || '';
    const sceneId = pt.sceneId;
    // 优先匹配精确作用域键（如 张明@SCN_01），再匹配唯一 entityRef
    const matched =
      storyGraph.CharacterProfiles.find(
        (cp) => cp.entityRef === entityRef && cp.sceneScopedIdentityKey.endsWith(`@${sceneId}`),
      ) ?? storyGraph.CharacterProfiles.find((cp) => cp.entityRef === entityRef);
    const key = matched?.sceneScopedIdentityKey;
    if (!key) continue;
    const list = pointsByScopedKey.get(key) ?? [];
    list.push(pt);
    pointsByScopedKey.set(key, list);
  }

  const characterArcs: CharacterEmotionArc[] = storyGraph.CharacterProfiles.map((cp, idx) => {
    const sum = summaryByScoped.get(cp.sceneScopedIdentityKey) ?? summaryByScoped.get(cp.entityRef);
    const pts = (pointsByScopedKey.get(cp.sceneScopedIdentityKey) ?? []).sort((a, b) => a.orderIndex - b.orderIndex);
    return {
      arcId: `EARC_${String(idx + 1).padStart(2, '0')}_${cp.entityRef}`,
      entityRef: cp.entityRef,
      entityKind: cp.entityKind, // 严格继承 S1，绝不自动升级 VI/CC
      displayName: cp.displayName,
      sceneScopedIdentityKey: cp.sceneScopedIdentityKey,
      overallTrajectorySummary: sum?.overallTrajectorySummary || 'UNKNOWN',
      dominantInnerConflict: sum?.dominantInnerConflict || cp.coreConflicts[0] || 'UNKNOWN',
      points: pts,
      trace: {
        storyEventIds: pts.map((p) => p.eventId).filter((x): x is string => Boolean(x)),
        sourceFactIds: [cp.entityRef, cp.sceneScopedIdentityKey],
        sourceId: workSourceId,
        evidenceRefs: dedupeEvidenceRefs([...cp.trace.evidenceRefs, ...pts.flatMap((p) => p.trace.evidenceRefs)]).slice(0, 8),
        epistemicStatus: isReverseOnly ? 'CANDIDATE_INFERENCE' : 'CANDIDATE_INFERENCE',
        authorityLevel: 'P4_AI_INFERENCE',
        scope: { level: 'character', scopeId: cp.sceneScopedIdentityKey },
        version: storyGraph.graphVersion,
        confidence: isReverseOnly ? 0.65 : 0.84,
      },
    };
  });

  // 3. EmotionTurningPoints
  const rawTurning = diag.pick(parsed, 'root', 'turningPoints', ['emotionTurningPoints'], { required: true });
  const turningPoints: EmotionTurningPoint[] = [];
  if (Array.isArray(rawTurning)) {
    rawTurning.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const obj = item as Record<string, unknown>;
      const p = `turningPoints[${idx}]`;
      diag.accountObject(obj, p, [
        'turningPointId',
        'sceneId',
        'triggerEventId',
        'linkedTwistId',
        'kind',
        'affectedEntityRefs',
        'emotionBefore',
        'emotionAfter',
        'intensityDelta',
        'onsetType',
        'dramaticFunction',
      ]);
      const rawScene = asString(diag.pick(obj, p, 'sceneId', [], { allowNullAsValid: true }));
      const sceneId = rawScene && validSceneIds.has(rawScene) ? rawScene : null;
      const rawEvent = asString(diag.pick(obj, p, 'triggerEventId', ['eventId'], { allowNullAsValid: true }));
      const triggerEventId = rawEvent && eventById.has(rawEvent) ? rawEvent : null;
      const rawKind = asString(diag.pick(obj, p, 'kind', [], { required: true })).toUpperCase() as EmotionTurningPointKind;
      const kind: EmotionTurningPointKind = VALID_TURNING_KINDS.has(rawKind) ? rawKind : 'ESCALATION';
      const delta = clampNumber(diag.pick(obj, p, 'intensityDelta', [], { required: true }), -100, 100, 0);
      const rawOnset = asString(diag.pick(obj, p, 'onsetType', [], { required: true })).toUpperCase();
      const onsetType: 'SUDDEN' | 'GRADUAL' | 'UNKNOWN' =
        rawOnset === 'SUDDEN' || rawOnset === 'GRADUAL' ? rawOnset : 'UNKNOWN';

      turningPoints.push({
        turningPointId: asString(obj.turningPointId) || `ETP_${String(idx + 1).padStart(2, '0')}`,
        sceneId: sceneId ?? (triggerEventId ? eventById.get(triggerEventId)?.sceneId ?? null : null),
        triggerEventId,
        linkedTwistId: asString(obj.linkedTwistId) || null,
        kind,
        affectedEntityRefs: asStringArray(diag.pick(obj, p, 'affectedEntityRefs', [], { required: true })),
        emotionBefore: asString(diag.pick(obj, p, 'emotionBefore', [], { required: true })) || 'UNKNOWN',
        emotionAfter: asString(diag.pick(obj, p, 'emotionAfter', [], { required: true })) || 'UNKNOWN',
        intensityDelta: delta.value,
        onsetType,
        dramaticFunction: asString(diag.pick(obj, p, 'dramaticFunction', [], { required: true })) || 'UNKNOWN',
        trace: {
          storyEventIds: triggerEventId ? [triggerEventId] : [],
          sourceFactIds: [...(triggerEventId ? [triggerEventId] : []), ...(sceneId ? [sceneId] : [])],
          sourceId: workSourceId,
          evidenceRefs: dedupeEvidenceRefs(
            triggerEventId ? eventById.get(triggerEventId)!.trace.evidenceRefs : workRefs,
          ).slice(0, 6),
          epistemicStatus: 'CANDIDATE_INFERENCE',
          authorityLevel: 'P4_AI_INFERENCE',
          scope: sceneId ? { level: 'scene', scopeId: sceneId } : { level: 'work', scopeId: 'WORK' },
          version: storyGraph.graphVersion,
          confidence: 0.84,
        },
      });
    });
  }

  // 4. EmotionTransitions + 确定性极端跳变保护
  const rawTransitions = diag.pick(parsed, 'root', 'transitions', ['emotionTransitions'], { required: true });
  const transitions: EmotionTransition[] = [];
  const seenTransitionKeys = new Set<string>();
  if (Array.isArray(rawTransitions)) {
    rawTransitions.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const obj = item as Record<string, unknown>;
      const p = `transitions[${idx}]`;
      diag.accountObject(obj, p, [
        'transitionId',
        'fromSceneId',
        'toSceneId',
        'entityRef',
        'fromEmotion',
        'toEmotion',
        'intensityDelta',
        'transitionKind',
        'bridgingEventId',
        'continuityAssessment',
        'rationale',
      ]);
      const fromSceneId = asString(diag.pick(obj, p, 'fromSceneId', [], { required: true }));
      const toSceneId = asString(diag.pick(obj, p, 'toSceneId', [], { required: true }));
      if (!fromSceneId || !toSceneId || !validSceneIds.has(fromSceneId) || !validSceneIds.has(toSceneId)) return;
      const entityRef = asString(diag.pick(obj, p, 'entityRef', [], { required: true })) || 'SCENE_GLOBAL';
      const delta = clampNumber(diag.pick(obj, p, 'intensityDelta', [], { required: true }), -100, 100, 0);
      const rawKind = asString(diag.pick(obj, p, 'transitionKind', [], { required: true })).toUpperCase() as EmotionTransitionKind;
      const transitionKind: EmotionTransitionKind = VALID_TRANSITION_KINDS.has(rawKind) ? rawKind : 'UNKNOWN';
      const rawBridge = asString(diag.pick(obj, p, 'bridgingEventId', [], { allowNullAsValid: true }));
      const bridgingEventId = rawBridge && eventById.has(rawBridge) ? rawBridge : null;
      const rawAssess = asString(diag.pick(obj, p, 'continuityAssessment', [], { required: true })).toUpperCase();
      const continuityAssessment: EmotionTransition['continuityAssessment'] =
        rawAssess === 'SMOOTH' || rawAssess === 'MOTIVATED_JUMP' || rawAssess === 'UNMOTIVATED_JUMP_RISK'
          ? rawAssess
          : 'UNKNOWN';

      seenTransitionKeys.add(`${entityRef}::${fromSceneId}::${toSceneId}`);
      transitions.push({
        transitionId: asString(obj.transitionId) || `ETR_${String(idx + 1).padStart(2, '0')}`,
        fromSceneId,
        toSceneId,
        entityRef,
        fromEmotion: asString(diag.pick(obj, p, 'fromEmotion', [], { required: true })) || 'UNKNOWN',
        toEmotion: asString(diag.pick(obj, p, 'toEmotion', [], { required: true })) || 'UNKNOWN',
        intensityDelta: delta.value,
        transitionKind,
        bridgingEventId,
        continuityAssessment,
        rationale: asString(diag.pick(obj, p, 'rationale', [], { required: true })) || 'UNKNOWN',
        trace: {
          storyEventIds: bridgingEventId ? [bridgingEventId] : [],
          sourceFactIds: [fromSceneId, toSceneId, ...(bridgingEventId ? [bridgingEventId] : [])],
          sourceId: workSourceId,
          evidenceRefs: dedupeEvidenceRefs(
            bridgingEventId ? eventById.get(bridgingEventId)!.trace.evidenceRefs : workRefs,
          ).slice(0, 6),
          epistemicStatus: 'CANDIDATE_INFERENCE',
          authorityLevel: 'P4_AI_INFERENCE',
          scope: { level: 'work', scopeId: 'WORK' },
          version: storyGraph.graphVersion,
          confidence: 0.8,
        },
      });
    });
  }

  // 确定性补检：若人物相邻场次情绪强度剧变 >= 65 且既无触发事件又无拐点支撑、模型也未显式说明，自动标记断层风险
  const turningScenes = new Set(turningPoints.map((t) => t.sceneId).filter(Boolean));
  for (const arc of characterArcs) {
    for (let i = 1; i < arc.points.length; i++) {
      const prev = arc.points[i - 1];
      const cur = arc.points[i];
      if (prev.sceneId === cur.sceneId) continue;
      const delta = cur.intensity - prev.intensity;
      const tKey = `${arc.entityRef}::${prev.sceneId}::${cur.sceneId}`;
      if (
        Math.abs(delta) >= 65 &&
        !cur.eventId &&
        !turningScenes.has(cur.sceneId) &&
        !seenTransitionKeys.has(tKey)
      ) {
        seenTransitionKeys.add(tKey);
        transitions.push({
          transitionId: `ETR_AUTO_JUMP_${transitions.length + 1}`,
          fromSceneId: prev.sceneId,
          toSceneId: cur.sceneId,
          entityRef: arc.entityRef,
          fromEmotion: prev.surfaceEmotion,
          toEmotion: cur.surfaceEmotion,
          intensityDelta: delta,
          transitionKind: 'SUDDEN_BREAK_RISK',
          bridgingEventId: null,
          continuityAssessment: 'UNMOTIVATED_JUMP_RISK',
          rationale: `检测到人物 ${arc.displayName} 从 ${prev.sceneId} 到 ${cur.sceneId} 情绪强度跳变 ${delta}，但缺少事件或拐点支撑`,
          trace: {
            storyEventIds: [],
            sourceFactIds: [prev.sceneId, cur.sceneId, arc.entityRef],
            sourceId: workSourceId,
            evidenceRefs: dedupeEvidenceRefs([...prev.trace.evidenceRefs, ...cur.trace.evidenceRefs]).slice(0, 4),
            epistemicStatus: 'CANDIDATE_INFERENCE',
            authorityLevel: 'P4_AI_INFERENCE',
            scope: { level: 'scene', scopeId: cur.sceneId },
            version: storyGraph.graphVersion,
            confidence: 0.75,
          },
        });
      }
    }
  }

  // 5. AudienceEmotionCurve
  const rawAudience = diag.pick(parsed, 'root', 'audienceEmotionCurve', ['audienceCurve'], { required: true });
  const audienceEmotionCurve: AudienceEmotionNode[] = [];
  if (Array.isArray(rawAudience)) {
    rawAudience.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const obj = item as Record<string, unknown>;
      const p = `audienceEmotionCurve[${idx}]`;
      diag.accountObject(obj, p, [
        'nodeId',
        'sceneId',
        'primaryAudienceEmotion',
        'empathyTargetRefs',
        'suspenseLevel',
        'tensionLevel',
        'catharsisLevel',
        'informationGapDriver',
      ]);
      const sceneId = asString(diag.pick(obj, p, 'sceneId', [], { required: true }));
      if (!sceneId || !validSceneIds.has(sceneId)) return;
      audienceEmotionCurve.push({
        nodeId: asString(obj.nodeId) || `AUD_${sceneId}`,
        sceneId,
        orderIndex: sceneOrderMap.get(sceneId) ?? idx,
        primaryAudienceEmotion:
          asString(diag.pick(obj, p, 'primaryAudienceEmotion', [], { required: true })) || 'UNKNOWN',
        empathyTargetRefs: asStringArray(diag.pick(obj, p, 'empathyTargetRefs', [], { required: true })),
        suspenseLevel: clampNumber(diag.pick(obj, p, 'suspenseLevel', [], { required: true }), 0, 100, 50).value,
        tensionLevel: clampNumber(diag.pick(obj, p, 'tensionLevel', [], { required: true }), 0, 100, 50).value,
        catharsisLevel: clampNumber(diag.pick(obj, p, 'catharsisLevel', [], { required: true }), 0, 100, 0).value,
        informationGapDriver: asString(diag.pick(obj, p, 'informationGapDriver', [], { allowNullAsValid: true })) || null,
        trace: {
          storyEventIds: [],
          sourceFactIds: [sceneId],
          sourceId: workSourceId,
          evidenceRefs: dedupeEvidenceRefs(workRefs).slice(0, 4),
          epistemicStatus: 'CANDIDATE_INFERENCE',
          authorityLevel: 'P4_AI_INFERENCE',
          scope: { level: 'scene', scopeId: sceneId },
          version: storyGraph.graphVersion,
          confidence: 0.82,
        },
      });
    });
  }
  audienceEmotionCurve.sort((a, b) => a.orderIndex - b.orderIndex);

  // 6. Global unknowns / ambiguities
  const unknowns: EmotionUnknownEntry[] = [];
  if (Array.isArray(parsed.unknowns)) {
    parsed.unknowns.forEach((u, i) => {
      if (!u || typeof u !== 'object') return;
      const rec = u as Record<string, unknown>;
      const desc = asString(rec.description);
      if (!desc) return;
      unknowns.push({
        unknownId: asString(rec.unknownId) || `EUNK_GLOBAL_${i + 1}`,
        category: asString(rec.category) || 'emotion_uncertainty',
        description: desc,
        missingEvidence: asStringArray(rec.missingEvidence),
        scope: { level: 'work', scopeId: 'WORK' },
        epistemicStatus: 'UNKNOWN',
      });
    });
  }

  const ambiguities: EmotionAmbiguityEntry[] = [];
  if (Array.isArray(parsed.ambiguities)) {
    parsed.ambiguities.forEach((a, i) => {
      if (!a || typeof a !== 'object') return;
      const rec = a as Record<string, unknown>;
      const question = asString(rec.question);
      if (!question) return;
      const sev = rec.severity === 'CORE' ? 'CORE' : 'SECONDARY';
      ambiguities.push({
        ambiguityId: asString(rec.ambiguityId) || `EAMB_GLOBAL_${i + 1}`,
        severity: sev,
        question,
        reason: asString(rec.reason) || '情绪基调存在需用户拍板的互斥方案',
        affectedScopes: asStringArray(rec.affectedScopes),
        status: 'OPEN',
        requiresUserConfirmation: sev === 'CORE' ? true : Boolean(rec.requiresUserConfirmation),
      });
    });
  }

  return {
    overallEmotionArc,
    characterArcs,
    turningPoints,
    transitions,
    audienceEmotionCurve,
    unknowns,
    ambiguities,
    modelEngine: resp.engine,
    parseDiagnostics: diag.finalize(),
    rawResponseArtifact,
    modelExecution,
  };
}

// ---- P1/P2 用户情绪基调确认冲突检测 ----------------------------------------

const TONE_ANTONYM_PAIRS: Array<[RegExp, RegExp]> = [
  [/克制|冷峻|压抑|低饱和|写实/, /喜剧|轻快|欢快|搞笑|恶搞|甜宠|爆笑/],
  [/悬疑|紧张|惊悚|沉重/, /轻松治愈|合家欢|温馨喜剧|欢乐闹剧/],
  [/悲剧|虐心|沉痛/, /大团圆喜剧|欢脱搞笑/],
];

function detectUserConfirmationToneConflicts(
  protectedDecisions: Array<{ key: string; authorityLevel: AuthorityLevel; value: unknown }>,
  overall: OverallEmotionArc,
): EmotionConflictEntry[] {
  const conflicts: EmotionConflictEntry[] = [];
  const overallText = `${overall.dominantTone} ${overall.emotionalPremise} ${overall.pacingStrategy}`;

  for (const dec of protectedDecisions) {
    const valStr = typeof dec.value === 'string' ? dec.value : JSON.stringify(dec.value);
    if (!valStr) continue;

    // 1) 显式禁止项（如“不得改为喜剧”、“禁止轻快搞笑”）
    const forbidMatch = valStr.match(/(?:不得|禁止|切忌|不要)(?:改为|做成|偏成|走成|转向)?([\u4e00-\u9fa5]{2,8})/);
    if (forbidMatch && forbidMatch[1] && overallText.includes(forbidMatch[1])) {
      conflicts.push({
        conflictId: `ECONF_${sha256String(`${dec.key}:${forbidMatch[1]}`).slice(0, 8)}`,
        key: dec.key,
        description: `模型情绪基调（${overall.dominantTone}）触犯用户高权威确认约束（${valStr}）`,
        retainedAuthority: dec.authorityLevel,
        conflictingAuthority: 'P4_AI_INFERENCE',
        retainedValue: dec.value,
        conflictingValue: overall.dominantTone,
        resolution: '已保留用户 P1/P2 确认基调并标记 NEEDS_REVIEW，禁止低权威模型输出静默覆写',
        requiresUserConfirmation: true,
      });
      continue;
    }

    // 2) 明显情绪基调反义冲突（如用户确认“克制悬疑”，模型产出“轻快搞笑”）
    for (const [keptRe, clashRe] of TONE_ANTONYM_PAIRS) {
      if (keptRe.test(valStr) && clashRe.test(overallText)) {
        conflicts.push({
          conflictId: `ECONF_${sha256String(`${dec.key}:antonym`).slice(0, 8)}`,
          key: dec.key,
          description: `模型情绪基调（${overall.dominantTone}）与用户已确认基调（${valStr}）发生冲突`,
          retainedAuthority: dec.authorityLevel,
          conflictingAuthority: 'P4_AI_INFERENCE',
          retainedValue: dec.value,
          conflictingValue: overall.dominantTone,
          resolution: '已保留用户 P1/P2 确认基调并阻断自动放行，需人工复核',
          requiresUserConfirmation: true,
        });
        break;
      }
    }
  }
  return conflicts;
}

// ---- 主执行入口 -------------------------------------------------------------

async function handleEmotionArcDirector(ctx: SkillExecutionContext): Promise<SkillResult> {
  const manifest = emotionArcDirectorManifest();
  try {
    const workIdentity = ctx.inputs.workIdentity as ResolvedWorkIdentity | undefined;
    const workKey = workIdentity?.workId || ctx.itemId;

    // 1. 解析上游 S1 StoryUnderstandingGraph
    const fromInputs = ctx.inputs.storyUnderstandingGraph;
    const upstreamRaw = ctx.upstream[WHOLE_STORY_UNDERSTANDING_SKILL_ID] as
      | { storyUnderstandingGraph?: unknown }
      | undefined;
    const fromUpstream = upstreamRaw?.storyUnderstandingGraph;
    const storyGraph: StoryUnderstandingGraph | null = isValidStoryGraph(fromInputs)
      ? fromInputs
      : isValidStoryGraph(fromUpstream)
        ? fromUpstream
        : loadLatestStoryUnderstandingGraph(ctx.activeRoot, workKey);

    if (!storyGraph) {
      return insufficientEvidenceResult(
        manifest,
        '缺少上游 S1 完整剧情理解图谱（StoryUnderstandingGraph），无法构建可靠情绪曲线',
        [],
        0.1,
      );
    }

    // 2. 严格遵守上游 S1 门禁状态（禁止绕过 S1 FAILED / NEEDS_REVIEW / INSUFFICIENT_EVIDENCE）
    const s1Status = storyGraph.ValidationResults.recommendedStatus;
    if (s1Status === 'FAILED') {
      return failResult(
        manifest,
        `上游 S1 图谱（${storyGraph.graphId}）校验失败（FAILED），拒绝基于无效剧情生成 S2 情绪曲线`,
        'UPSTREAM_STORY_FAILED',
        1,
      );
    }
    if (s1Status === 'INSUFFICIENT_EVIDENCE') {
      return insufficientEvidenceResult(
        manifest,
        `上游 S1 图谱（${storyGraph.graphId}）证据不足（INSUFFICIENT_EVIDENCE），无法设计可靠情绪曲线`,
        [`storyGraph:${storyGraph.graphId}`],
        0.2,
      );
    }
    if (s1Status === 'NEEDS_REVIEW') {
      return needsReviewResult(
        manifest,
        `上游 S1 图谱（${storyGraph.graphId}）仍处于 NEEDS_REVIEW（存在未确认核心歧义/冲突或降级风险），S2 拒绝猜测执行，等待用户确认`,
        {
          blockedByUpstreamStoryGraph: {
            graphId: storyGraph.graphId,
            graphVersion: storyGraph.graphVersion,
            recommendedStatus: s1Status,
          },
        },
        [`storyGraph:${storyGraph.graphId}`],
        0.5,
      );
    }

    // 3. 解析 UnifiedStoryFactsEnvelope
    const envFromInputs = ctx.inputs.factsEnvelope;
    const envelope: UnifiedStoryFactsEnvelope | null = isValidFactsEnvelope(envFromInputs)
      ? envFromInputs
      : workIdentity
        ? loadLatestFactsEnvelope(workIdentity)
        : null;

    if (!envelope || (envelope.scenes.length === 0 && storyGraph.StoryEvents.length === 0)) {
      return insufficientEvidenceResult(
        manifest,
        '缺少有效的统一事实信封（UnifiedStoryFactsEnvelope）或作品场景为空，无法设计情绪曲线',
        [`storyGraph:${storyGraph.graphId}`],
        0.15,
      );
    }

    const modelInvoker: EmotionArcModelInvoker =
      (ctx.inputs.emotionModelInvoker as EmotionArcModelInvoker | undefined) ??
      (ctx.inputs.modelInvoker as EmotionArcModelInvoker | undefined) ??
      defaultEmotionArcModelInvoker;

    const maxScenesPerSegment =
      typeof ctx.inputs.maxScenesPerSegment === 'number'
        ? ctx.inputs.maxScenesPerSegment
        : typeof ctx.inputs.maxScenesPerChunk === 'number'
          ? ctx.inputs.maxScenesPerChunk
          : 4;
    const targetScopes = new Set(
      [
        ...(Array.isArray(ctx.inputs.targetScopes) ? (ctx.inputs.targetScopes as string[]) : []),
        ...(Array.isArray(ctx.inputs.affectedScopes) ? (ctx.inputs.affectedScopes as string[]) : []),
      ].filter(Boolean),
    );
    const forceGlobalReeval = Boolean(ctx.inputs.forceGlobalReeval);

    // Layer 1：分段计划与局部缓存复用
    const plannedSegments = planEmotionSegments(storyGraph, envelope, maxScenesPerSegment);
    const segmentOutputs: LocalEmotionSegmentCachedPayload[] = [];
    const segmentRecords: EmotionSegmentRecord[] = [];
    let reusedSegmentCount = 0;
    let freshSegmentCount = 0;

    for (const seg of plannedSegments) {
      const touchesTarget =
        targetScopes.size === 0 ||
        seg.sceneIds.some((id) => targetScopes.has(id)) ||
        targetScopes.has('WORK') ||
        targetScopes.has('CHARACTERS');
      const cached = !forceGlobalReeval
        ? loadEmotionSegmentCache<LocalEmotionSegmentCachedPayload>(
            ctx.activeRoot,
            workKey,
            seg.segmentIndex,
            seg.scopeDigest,
          )
        : null;

      if (cached && !touchesTarget) {
        reusedSegmentCount += 1;
        segmentOutputs.push(cached.data);
        segmentRecords.push({
          segmentId: seg.segmentId,
          segmentIndex: seg.segmentIndex,
          sceneIds: seg.sceneIds,
          scopeDigest: seg.scopeDigest,
          reusedFromCache: true,
          modelEngine: cached.data.modelEngine,
          segmentArtifactPath: cached.filePath,
          processedAt: cached.data.processedAt,
        });
      } else if (cached && targetScopes.size === 0) {
        // 即使未指定 targetScopes，只要 scopeDigest 完全一致且未强制重算，也可安全复用同版本缓存
        reusedSegmentCount += 1;
        segmentOutputs.push(cached.data);
        segmentRecords.push({
          segmentId: seg.segmentId,
          segmentIndex: seg.segmentIndex,
          sceneIds: seg.sceneIds,
          scopeDigest: seg.scopeDigest,
          reusedFromCache: true,
          modelEngine: cached.data.modelEngine,
          segmentArtifactPath: cached.filePath,
          processedAt: cached.data.processedAt,
        });
      } else {
        freshSegmentCount += 1;
        const computed = await runLocalEmotionBeatsStage({
          activeRoot: ctx.activeRoot,
          workKey,
          segment: seg,
          segmentCount: plannedSegments.length,
          storyGraph,
          envelope,
          modelInvoker,
        });
        segmentOutputs.push(computed);
        segmentRecords.push({
          segmentId: seg.segmentId,
          segmentIndex: seg.segmentIndex,
          sceneIds: seg.sceneIds,
          scopeDigest: seg.scopeDigest,
          reusedFromCache: false,
          modelEngine: computed.modelEngine,
          processedAt: computed.processedAt,
        });
      }
    }

    // Layer 3：全局情绪综合
    const globalOut = await runGlobalEmotionArcStage({
      activeRoot: ctx.activeRoot,
      workKey,
      storyGraph,
      envelope,
      segmentOutputs,
      modelInvoker,
    });

    // 汇总未知、歧义与 P1/P2 用户确认冲突
    const unknowns = [...segmentOutputs.flatMap((s) => s.localUnknowns), ...globalOut.unknowns];
    const ambiguities = [...segmentOutputs.flatMap((s) => s.localAmbiguities), ...globalOut.ambiguities];
    const protectedDecisions = storyGraph.EvidenceLineage.protectedUserDecisions;
    const conflicts = detectUserConfirmationToneConflicts(protectedDecisions, globalOut.overallEmotionArc);

    const prevGraph = loadLatestEmotionArcGraph(ctx.activeRoot, workKey);
    const nextVersion = prevGraph ? prevGraph.emotionGraphVersion + 1 : 1;
    const now = new Date().toISOString();

    const rawModelResponseArtifacts: EmotionRawModelResponseArtifactRecord[] = [
      ...segmentOutputs.map((s) => s.rawResponseArtifact),
      globalOut.rawResponseArtifact,
    ];
    const stageParseDiagnostics: EmotionStageParseDiagnostics[] = [
      ...segmentOutputs.map((s) => s.parseDiagnostics),
      globalOut.parseDiagnostics,
    ];
    const stageExecutions: ModelStageExecutionRecord[] = [
      ...segmentOutputs.map((s) => s.modelExecution),
      globalOut.modelExecution,
    ];
    const modelExecutionTelemetry = buildModelDegradationTelemetry(stageExecutions);

    const draftGraph: EmotionArcGraph = {
      schemaVersion: EMOTION_ARC_GRAPH_SCHEMA_VERSION,
      emotionGraphId: `eag_${envelope.identity.workId}_v${nextVersion}`,
      emotionGraphVersion: nextVersion,
      createdAt: now,
      updatedAt: now,
      OverallEmotionArc: globalOut.overallEmotionArc,
      CharacterEmotionArcs: globalOut.characterArcs,
      SceneEmotionBeats: segmentOutputs.flatMap((s) => s.sceneBeats).sort((a, b) => a.orderIndex - b.orderIndex),
      EmotionTurningPoints: globalOut.turningPoints,
      EmotionTransitions: globalOut.transitions,
      AudienceEmotionCurve: globalOut.audienceEmotionCurve,
      DialogueEmotionCues: segmentOutputs.flatMap((s) => s.dialogueCues),
      UnknownsAndAmbiguities: {
        unknowns,
        ambiguities,
        conflicts,
      },
      EvidenceLineage: {
        upstreamStoryGraphId: storyGraph.graphId,
        upstreamStoryGraphVersion: storyGraph.graphVersion,
        upstreamStoryGraphSha256: sha256String(JSON.stringify(storyGraph)),
        envelopeId: envelope.envelopeId,
        envelopeVersion: envelope.envelopeVersion,
        identity: {
          projectId: envelope.identity.projectId,
          workId: envelope.identity.workId,
          runId: envelope.identity.runId,
          projectDisplayName: envelope.identity.projectDisplayName,
          workDisplayName: envelope.identity.workDisplayName,
          workKind: envelope.identity.workKind,
        },
        segmentRecords,
        rawModelResponseArtifacts,
        stageParseDiagnostics,
        modelExecutionTelemetry,
        confirmationLedgerVersion: envelope.confirmationsApplied.ledgerVersion,
        activeConfirmationIds: [...envelope.confirmationsApplied.activeConfirmationIds],
        protectedUserDecisions: protectedDecisions.map((d) => ({
          key: d.key,
          authorityLevel: d.authorityLevel,
          value: d.value,
        })),
      },
      ValidationResults: {
        passed: false,
        recommendedStatus: 'FAILED',
        checks: [],
        consistencyChecks: {
          upstreamStoryGraphReadyOk: false,
          sceneCoverageOk: false,
          eventReferenceIntegrityOk: false,
          characterScopeIsolationOk: false,
          noVisualAutoPromotionOk: false,
          unverifiedAsrNotFactOk: false,
          reverseInnerEmotionUncertaintyOk: false,
          curveContinuityOk: false,
          userConfirmationsPreservedOk: false,
          s3BoundaryCleanOk: false,
        },
        schemaIntegrity: {
          passed: false,
          parseSuccessRate: 0,
          rawFieldCount: 0,
          mappedFieldCount: 0,
          unrecognizedFieldCount: 0,
          missingRequiredFieldCount: 0,
          aliasMappedCount: 0,
          placeholderFallbackCount: 0,
          issues: [],
        },
        semanticCompleteness: {
          passed: false,
          score: 0,
          hollowSignals: [],
          checks: {
            sceneBeatsNotFlatOk: false,
            characterArcsHaveEvolutionOk: false,
            subtextMaskingReflectedOk: false,
            turningPointsGroundedOk: false,
            audienceCurvePresentOk: false,
            noS3BoundaryLeakageOk: false,
          },
        },
        degradedFromPrimaryModel: false,
        modelDegradation: modelExecutionTelemetry,
      },
    };

    // Layer 4：确定性校验与独立持久化
    const validation = validateEmotionArcGraph(draftGraph, storyGraph, envelope, stageParseDiagnostics);
    draftGraph.ValidationResults = validation;
    const persisted = persistEmotionArcGraph(ctx.activeRoot, workKey, draftGraph);

    const evidenceSummary = [
      `storyGraph:${storyGraph.graphId}@v${storyGraph.graphVersion}`,
      `emotionGraph:${persisted.versionedPath}`,
      `envelope:${envelope.envelopeId}`,
    ];

    const statusSummary = {
      recommendedStatus: validation.recommendedStatus,
      emotionGraphVersion: draftGraph.emotionGraphVersion,
      totalSegments: plannedSegments.length,
      freshSegmentsComputed: freshSegmentCount,
      reusedCachedSegments: reusedSegmentCount,
      sceneBeatCount: draftGraph.SceneEmotionBeats.length,
      characterArcCount: draftGraph.CharacterEmotionArcs.length,
      turningPointCount: draftGraph.EmotionTurningPoints.length,
      transitionCount: draftGraph.EmotionTransitions.length,
      audienceNodeCount: draftGraph.AudienceEmotionCurve.length,
      dialogueCueCount: draftGraph.DialogueEmotionCues.length,
      conflictCount: draftGraph.UnknownsAndAmbiguities.conflicts.length,
      degradedFromPrimaryModel: validation.degradedFromPrimaryModel,
      modelDegradation: validation.modelDegradation,
      schemaIntegrity: validation.schemaIntegrity,
      semanticCompleteness: validation.semanticCompleteness,
      modelEngines: [...new Set([...segmentRecords.map((r) => r.modelEngine), globalOut.modelEngine])],
    };

    const outputPayload = {
      emotionArcGraph: draftGraph,
      emotionGraphPath: persisted.versionedPath,
      latestPath: persisted.latestPath,
      pipelineDir: persisted.pipelineDir,
      statusSummary,
    };

    const modelRef = globalOut.modelEngine;

    if (validation.recommendedStatus === 'INSUFFICIENT_EVIDENCE') {
      const r = insufficientEvidenceResult(
        manifest,
        'S2 情绪曲线校验判定证据不足，无法形成可靠全剧情绪架构',
        evidenceSummary,
        0.2,
      );
      r.output = outputPayload;
      r.modelRef = modelRef;
      return r;
    }

    if (validation.recommendedStatus === 'FAILED') {
      const failedChecks = validation.checks
        .filter((c) => !c.passed && c.severity === 'ERROR')
        .map((c) => c.message);
      const r = failResult(
        manifest,
        `S2 Layer4 质量校验不通过：${failedChecks.join('；')}`,
        'EMOTION_VALIDATION_FAILED',
        1,
      );
      r.output = outputPayload;
      r.evidence = evidenceSummary;
      r.modelRef = modelRef;
      return r;
    }

    if (validation.recommendedStatus === 'NEEDS_REVIEW') {
      const warnings = validation.checks.filter((c) => !c.passed).map((c) => c.message);
      const r = needsReviewResult(
        manifest,
        `S2 情绪曲线已完成但存在待人工确认或质量复核项（${warnings.join('；')}），已阻断下游 S3/S4/S5 继续生成`,
        outputPayload,
        evidenceSummary,
        0.65,
      );
      r.modelRef = modelRef;
      return r;
    }

    const r = succeedResult(manifest, {
      output: outputPayload,
      evidence: evidenceSummary,
      confidence: 0.88,
      reason: `S2 情绪曲线导演完成（共 ${plannedSegments.length} 分片，新算 ${freshSegmentCount} / 复用 ${reusedSegmentCount}，10 节 EmotionArcGraph 校验通过）`,
    });
    r.modelRef = modelRef;
    return r;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = /无法解析为有效 JSON/.test(message) ? 'MODEL_INVALID_JSON' : 'MODEL_INVOCATION_FAILED';
    const r = failResult(manifest, message, code, 1);
    const failedTrace = getFallbackTraceFromError(err);
    if (failedTrace) {
      const stageErr = err as StageWrappedError;
      r.output = {
        fallbackTrace: failedTrace,
        ...(stageErr.failedStage ? { failedStage: stageErr.failedStage } : {}),
        ...(stageErr.failedSegmentIndex !== undefined ? { failedSegmentIndex: stageErr.failedSegmentIndex } : {}),
      };
    }
    return r;
  }
}

export function emotionArcDirectorManifest(): SkillManifest {
  return {
    skillId: EMOTION_ARC_DIRECTOR_SKILL_ID,
    name: 'S2 情绪曲线导演',
    version: EMOTION_ARC_DIRECTOR_VERSION,
    zone: 'executable',
    domain: 'director-emotion-arc',
    responsibility:
      '基于上游 S1 完整剧情理解图谱与统一事实信封，设计全剧主导情绪曲线、人物表层/底层情绪轨迹与掩饰策略、场景情绪节拍、关键情绪拐点、跨场过渡连续性与观众共情曲线，输出 10 节可回溯 EmotionArcGraph。',
    tags: ['emotion-arc-director', 'v2-s2-emotion'],
    capabilities: ['story.emotion_arc', 'director.emotion_arc'],
    applicableConditions: ['具备上游 S1 完整剧情理解图谱（StoryUnderstandingGraph）与统一事实信封'],
    executionMethod: [
      'Layer 1：核验上游 S1 图谱状态与门禁（绝不绕过 S1 NEEDS_REVIEW/FAILED），按场次窗口规划增量分片并复用未受影响缓存',
      'Layer 2：局部场景情绪节拍、人物表层/底层情绪与掩饰策略、对白情绪线索推理（隔离未核对 ASR 与反推内心推断）',
      'Layer 3：全剧主导情绪曲线、作用域隔离的人物完整弧线、情绪拐点、场间过渡连续性与观众共情张力曲线综合',
      'Layer 4：确定性质量校验（含 S3/S5 边界守护、反空洞检验、P1/P2 确认冲突保护与降级门禁）与独立版本化落盘',
    ],
    evidenceRequirements: [],
    inputs: {
      storyUnderstandingGraph: {
        type: 'object',
        required: false,
        description: '上游 S1 StoryUnderstandingGraph（缺省优先读取上游输出，其次读取最新持久化快照）',
      },
      factsEnvelope: {
        type: 'object',
        required: false,
        description: 'UnifiedStoryFactsEnvelope 统一剧情事实信封',
      },
      targetScopes: {
        type: 'array',
        required: false,
        description: '局部变更受影响的场次作用域列表，用于精准复用未受影响分片缓存',
      },
      maxScenesPerSegment: {
        type: 'number',
        required: false,
        description: '局部情绪分片每片最大场景数（默认 4）',
      },
      forceGlobalReeval: {
        type: 'boolean',
        required: false,
        description: '强制跳过分片缓存执行全量重评',
      },
    },
    outputs: {
      emotionArcGraph: {
        type: 'object',
        required: true,
        description: '完整 10 节情绪曲线导演图谱（EmotionArcGraph）',
      },
      emotionGraphPath: {
        type: 'string',
        required: true,
        description: '独立版本化落盘文件路径',
      },
      statusSummary: {
        type: 'object',
        required: true,
        description: '分片复用、模型降级遥测与校验统计摘要',
      },
    },
    dependsOn: [WHOLE_STORY_UNDERSTANDING_SKILL_ID],
    status: 'active',
    enabled: true,
    source: {
      kind: 'builtin',
      ref: 'server/director/skills/emotion-arc-director.skill.ts',
    },
    failurePolicy: {
      onFailure: 'FAILED',
      onInsufficientEvidence: 'INSUFFICIENT_EVIDENCE',
      onNeedsReview: 'NEEDS_REVIEW',
      maxRetries: 1,
      allowSkipOnFailure: false,
    },
    metadata: {
      stage: 'V2-S2',
      skillCode: 'S2',
      isolatedFromDefaultReverseChain: true,
      storageZone: '_director_kernel/<workId>/director_pipeline/emotion_arc/',
    },
    handler: handleEmotionArcDirector,
  };
}
