/**
 * AI 导演 · 官方可执行技能 S1：`executable:whole-story-understanding`（V2 阶段 A3）。
 *
 * 五层完整剧情理解管线：
 *   Layer 1：输入事实检查、同名跨场人物防误合并、长剧本分段计划与局部缓存复用；
 *   Layer 2：局部场景/窗口理解（结合前置滚动上下文、潜台词/欺骗/隐瞒识别、反推 ASR 降级保护）；
 *   Layer 3：跨场景因果/非因果关系推理、人物关系演变、信息差与反转伏笔；
 *   Layer 4：全局故事综合（故事总览、主支线弧线、人物画像、冲突与未知聚合、P1/P2 用户确认保护）；
 *   Layer 5：确定性质量校验与独立持久化（落盘至 `_director_kernel/<workId>/director_pipeline/story_understanding/`）。
 *
 * 铁律：
 * - 复用现有 `callStudioTextAI`，不新增 provider、不改动配置与密钥；测试可注入离线 `modelInvoker`（0 真实调用）；
 * - 严禁把反推视觉实例（VI）/身份候选（CC）升级为正式角色；
 * - 严禁把纯时间先后（BEFORE）冒充因果关系（CAUSES）；
 * - 未经人工核对的机器 ASR 对白不得升级为已确认 FACT；
 * - 不得覆盖 P1/P2 用户确认；存在双源冲突或核心未决歧义时诚实输出 `NEEDS_REVIEW`（阻断下游 S2/S3）；
 * - 模型异常或返回非法 JSON 时诚实返回 `FAILED`，绝不伪造成功结论；
 * - 不进入默认 8 步反推链（不带 `reverse-analysis` / `reverse-full-analysis` 标签）。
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
  type UnifiedDialogueFact,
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
  buildS1StageSchemaPromptBlock,
  isLightweightFallbackEngine,
  loadLatestStoryUnderstandingGraph,
  loadStoryChunkCache,
  persistStoryChunkCache,
  persistStoryRawModelResponse,
  persistStoryUnderstandingGraph,
  validateStoryUnderstandingGraph,
  type AliasMappingEvent,
  type CausalDowngradeAuditRecord,
  type CharacterKnowledgeState,
  type DialogueSubtextAnalysis,
  type ModelStageExecutionRecord,
  type NarrativeSegmentNode,
  type PlotTwistOrRevelation,
  type RawModelResponseArtifactRecord,
  type RelationshipEvolutionNode,
  type StageParseDiagnostics,
  type StageRawSignalSummary,
  type StoryAmbiguityEntry,
  type StoryArc,
  type StoryChunkRecord,
  type StoryConflictEntry,
  type StoryEmotionTrigger,
  type StoryEntityKind,
  type StoryEventDramaticTag,
  type StoryEventRelationType,
  type StoryFactClassification,
  type StoryOverview,
  type StoryTraceMeta,
  type StoryUnderstandingGraph,
  type StoryUnknownEntry,
  type SubtextIntentGapType,
  type UnderstoodCharacterProfile,
  type UnderstoodEventRelation,
  type UnderstoodStoryEvent,
  type UnmappedFieldRecord,
} from '../story-understanding-graph.ts';
import { parseLooseJson } from './robust-json.ts';

export const WHOLE_STORY_UNDERSTANDING_SKILL_ID = 'executable:whole-story-understanding' as const;
export const WHOLE_STORY_UNDERSTANDING_VERSION = '1.0.0' as const;

export type WholeStoryModelStage = 'LOCAL_CHUNK' | 'CROSS_SCENE' | 'GLOBAL_SYNTHESIS';

export interface WholeStoryModelRequest {
  stage: WholeStoryModelStage;
  activeRoot: string;
  workId: string;
  chunkIndex?: number;
  chunkCount?: number;
  sceneIds?: string[];
  systemInstruction: string;
  prompt: string;
  jsonMode: true;
  /** 结构化输入快照（与 prompt 同步，供审计及离线确定性测试桩读取真实上下文）。 */
  payload: Record<string, unknown>;
}

export interface WholeStoryModelResponse {
  text: string;
  engine: string;
  /** 可选：底层 Gemini 通道透传的真实降级与失败尝试轨迹（A3-R4）。 */
  fallbackTrace?: GeminiFallbackTrace;
  /** 可选：调用层若能观测主模型与降级信息，可透传供 S1 审计记录（NEW-P1-1）。 */
  expectedPrimaryModel?: string;
  degradedFromPrimaryModel?: boolean;
  degradationReason?: string;
}

export type WholeStoryModelInvoker = (req: WholeStoryModelRequest) => Promise<WholeStoryModelResponse>;

interface StageWrappedError extends GeminiErrorWithFallbackTrace {
  failedStage?: WholeStoryModelStage;
  failedChunkIndex?: number;
}

function wrapStageInvocationError(
  message: string,
  causeErr: unknown,
  stage: WholeStoryModelStage,
  chunkIndex?: number,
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
  if (chunkIndex !== undefined) wrapped.failedChunkIndex = chunkIndex;
  return wrapped;
}

function summarizeFallbackTraceReason(trace: GeminiFallbackTrace): string {
  const attemptSummaries = trace.attempts.map((a) => {
    const codePart = a.statusCode !== undefined ? `(HTTP ${a.statusCode})` : '';
    return `${a.model}#${a.attempt} ${a.errorCategory}${codePart}`;
  });
  const detail = attemptSummaries.length > 0 ? attemptSummaries.join('；') : '主模型未直接完成请求';
  return `主模型 ${trace.primaryModel} 降级至 ${trace.usedModel}：${detail}`;
}

function buildStageModelExecutionRecord(
  stage: WholeStoryModelStage,
  resp: WholeStoryModelResponse,
  chunkIndex?: number,
): ModelStageExecutionRecord {
  const isHighWeightStage = stage === 'CROSS_SCENE' || stage === 'GLOBAL_SYNTHESIS';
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
    const expectedPrimaryModel = clonedTrace.primaryModel;
    const actualModelEngine = resp.engine || `Gemini (${clonedTrace.usedModel})`;
    const degradedFromPrimaryModel = clonedTrace.degraded;
    const degradationReason = degradedFromPrimaryModel
      ? resp.degradationReason || summarizeFallbackTraceReason(clonedTrace)
      : undefined;
    return {
      stage,
      ...(chunkIndex !== undefined ? { chunkIndex } : {}),
      expectedPrimaryModel,
      actualModelEngine,
      degradedFromPrimaryModel,
      isHighWeightStage,
      telemetryAvailability: 'AVAILABLE',
      fallbackTrace: clonedTrace,
      ...(degradationReason ? { degradationReason } : {}),
    };
  }

  const expectedPrimaryModel = resp.expectedPrimaryModel || DEFAULT_EXPECTED_PRIMARY_GEMINI_MODEL;
  const degradedFromPrimaryModel =
    resp.degradedFromPrimaryModel !== undefined
      ? resp.degradedFromPrimaryModel
      : isLightweightFallbackEngine(resp.engine);
  const degradationReason = degradedFromPrimaryModel
    ? resp.degradationReason ||
      `实际执行模型 ${resp.engine} 为轻量回退模型，偏离预期主模型 ${expectedPrimaryModel}（缺少底层 fallbackTrace，telemetryAvailability=UNAVAILABLE）`
    : undefined;
  return {
    stage,
    ...(chunkIndex !== undefined ? { chunkIndex } : {}),
    expectedPrimaryModel,
    actualModelEngine: resp.engine,
    degradedFromPrimaryModel,
    isHighWeightStage,
    telemetryAvailability: 'UNAVAILABLE',
    ...(degradationReason ? { degradationReason } : {}),
  };
}

/** 默认生产调用器：直接复用 AIstudio 既有 `callStudioTextAI` 文本模型通道。 */
export const defaultWholeStoryModelInvoker: WholeStoryModelInvoker = async (req) => {
  return callStudioTextAI({
    activeRoot: req.activeRoot,
    systemInstruction: req.systemInstruction,
    prompt: req.prompt,
    jsonMode: true,
  });
};

// ---- 内部结构定义 ------------------------------------------------------------

interface ScopedEntitySeed {
  entityRef: string;
  originalRef: string;
  entityKind: StoryEntityKind;
  displayName: string;
  sceneScopedIdentityKey: string;
  sceneIds: string[];
  roleHint?: string;
  evidenceRefs: EvidenceRef[];
  sourceId: string;
  epistemicStatus: EpistemicStatus;
  authorityLevel: AuthorityLevel;
}

interface PlannedChunk {
  chunkIndex: number;
  chunkId: string;
  sceneIds: string[];
  sceneDigestSignature: string;
}

interface LocalChunkCachedPayload {
  chunkIndex: number;
  chunkId: string;
  sceneIds: string[];
  scopeDigest: string;
  modelEngine: string;
  processedAt: string;
  rollingSummary: string;
  globalImpactDetected: boolean;
  events: UnderstoodStoryEvent[];
  segment: NarrativeSegmentNode;
  knowledgeStates: CharacterKnowledgeState[];
  emotionTriggers: StoryEmotionTrigger[];
  localUnknowns: StoryUnknownEntry[];
  localAmbiguities: StoryAmbiguityEntry[];
  parseDiagnostics?: StageParseDiagnostics;
  rawResponseArtifact?: RawModelResponseArtifactRecord;
  modelExecution?: ModelStageExecutionRecord;
}

interface CrossSceneReasoningOutput {
  eventRelations: UnderstoodEventRelation[];
  relationshipEvolution: RelationshipEvolutionNode[];
  knowledgeStates: CharacterKnowledgeState[];
  plotTwists: PlotTwistOrRevelation[];
  unknowns: StoryUnknownEntry[];
  ambiguities: StoryAmbiguityEntry[];
  causalDowngradeAudits: CausalDowngradeAuditRecord[];
  modelEngine: string;
  parseDiagnostics: StageParseDiagnostics;
  rawResponseArtifact: RawModelResponseArtifactRecord;
  modelExecution: ModelStageExecutionRecord;
}

interface GlobalSynthesisOutput {
  overview: StoryOverview;
  arcs: StoryArc[];
  characterProfiles: UnderstoodCharacterProfile[];
  unknowns: StoryUnknownEntry[];
  ambiguities: StoryAmbiguityEntry[];
  modelEngine: string;
  parseDiagnostics: StageParseDiagnostics;
  rawResponseArtifact: RawModelResponseArtifactRecord;
  modelExecution: ModelStageExecutionRecord;
}

// ---- 辅助工具与解析诊断器（A3-Fix 统一契约与受控别名兼容层） ----------------

const ROLE_OCCUPATION_RE =
  /(保安|门卫|警卫|医生|法医|护士|司机|律师|记者|管家|老板|店员|邻居|老师|教授|经理|服务员|快递员|黑衣人|路人|刑警|警察|检察官|助理|前台|厨师|医生|职员|工人|学生)/;

const VALID_DRAMATIC_TAGS = new Set<StoryEventDramaticTag>([
  'CONFLICT',
  'REVELATION',
  'TURNING_POINT',
  'SUSPENSE',
  'SETUP',
  'PAYOFF',
]);

const VALID_RELATION_TYPES = new Set<StoryEventRelationType>([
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
]);

const VALID_SUBTEXT_TYPES = new Set<SubtextIntentGapType>([
  'NONE',
  'CONCEALMENT',
  'PROBING',
  'DECEPTION',
  'EVASION',
  'IRONY',
  'UNKNOWN',
]);

function isValidFactsEnvelope(value: unknown): value is UnifiedStoryFactsEnvelope {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<UnifiedStoryFactsEnvelope>;
  return (
    v.schemaVersion === FACTS_ENVELOPE_SCHEMA_VERSION &&
    typeof v.envelopeId === 'string' &&
    Boolean(v.identity?.workId) &&
    Array.isArray(v.scenes) &&
    Array.isArray(v.events) &&
    Array.isArray(v.dialogues)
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
  return v
    .map((x) => {
      if (typeof x === 'string') return x.trim();
      if (x && typeof x === 'object') {
        const rec = x as Record<string, unknown>;
        const title = asString(rec.title);
        const desc = asString(rec.description) || asString(rec.summary) || asString(rec.text);
        if (title && desc) return `${title}：${desc}`;
        return title || desc;
      }
      return '';
    })
    .filter(Boolean);
}

function isNonEmptyValue(v: unknown): boolean {
  if (v === undefined || v === null) return false;
  if (typeof v === 'string') return v.trim().length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v as Record<string, unknown>).length > 0;
  return true;
}

function asEpistemic(v: unknown, fallback: EpistemicStatus = 'CANDIDATE_INFERENCE'): EpistemicStatus {
  if (v === 'FACT' || v === 'CANDIDATE_INFERENCE' || v === 'UNKNOWN') return v;
  if (v === 'KNOWN') return 'FACT';
  if (v === 'PARTIALLY_KNOWN') return 'CANDIDATE_INFERENCE';
  return fallback;
}

function clampConfidence(v: unknown, fallback: number): number {
  if (typeof v === 'number' && Number.isFinite(v)) {
    return Math.min(1, Math.max(0, Math.round(v * 100) / 100));
  }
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

function collectFallbackWorkEvidence(envelope: UnifiedStoryFactsEnvelope): EvidenceRef[] {
  const refs: EvidenceRef[] = [];
  for (const sc of envelope.scenes) refs.push(...sc.meta.evidenceRefs);
  for (const ev of envelope.events) refs.push(...ev.meta.evidenceRefs);
  for (const d of envelope.dialogues) refs.push(...d.meta.evidenceRefs);
  if (refs.length === 0 && envelope.sourceSummary.sources.length > 0) {
    const src = envelope.sourceSummary.sources[0];
    refs.push({
      evidenceId: `ev_src_${sha256String(src.sourceId).slice(0, 8)}`,
      sourceType: src.sourceType,
      sourceId: src.sourceId,
      locator: src.filePath || src.label,
      sha256: src.sha256,
    });
  }
  return dedupeEvidenceRefs(refs).slice(0, 12);
}

function extractProtectedUserDecisions(
  envelope: UnifiedStoryFactsEnvelope,
): Array<{ key: string; authorityLevel: AuthorityLevel; value: unknown; description: string }> {
  return envelope.explicitUserSettings
    .filter(
      (s) =>
        s.meta.authorityLevel === 'P1_CURRENT_USER_INTENT' ||
        s.meta.authorityLevel === 'P2_USER_CONFIRMATION',
    )
    .map((s) => ({
      key: s.key,
      authorityLevel: s.meta.authorityLevel,
      value: s.value,
      description: s.description,
    }));
}

/** 受控别名解析与字段覆盖率诊断收集器（不静默丢弃、不随意覆盖冲突字段）。 */
class ParseDiagnosticCollector {
  private rawFieldCount = 0;
  private mappedFieldCount = 0;
  private unrecognizedFieldCount = 0;
  private missingRequiredFieldCount = 0;
  private aliasMappedCount = 0;
  private placeholderFallbackCount = 0;
  private aliasMappings: AliasMappingEvent[] = [];
  private unrecognizedFields: UnmappedFieldRecord[] = [];
  private missingRequiredFields: string[] = [];
  readonly rawSignals: StageRawSignalSummary = {
    rawEventCount: 0,
    rawEventRelationCount: 0,
    rawDialogueSubtextCount: 0,
    rawKnowledgeStateCount: 0,
    rawRelationshipEvolutionCount: 0,
    rawPlotTwistCount: 0,
    rawCharacterProfileWithGoalOrMotiveCount: 0,
    rawHasNonEmptySubtext: false,
  };

  constructor(
    private readonly stage: WholeStoryModelStage,
    private readonly modelEngine: string,
    private readonly chunkIndex?: number,
    private readonly rawResponseArtifactPath?: string,
  ) {}

  /**
   * 从对象按“规范字段优先 + 固定顺序历史别名兼容”读取字段。
   * - 规范字段与别名同时存在且值不同时，保留规范字段并显式记录冲突；
   * - 多个别名同时存在且值不同时，按固定顺序取首个并显式记录冲突；
   * - 命中别名时记录来源字段与映射关系。
   */
  pick(
    obj: Record<string, unknown>,
    itemPath: string,
    canonicalKey: string,
    aliases: readonly string[] = [],
    opts?: { required?: boolean; allowNullAsValid?: boolean },
  ): { value: unknown; sourceField: string | null; usedAlias: boolean } {
    const hasCanon = Object.prototype.hasOwnProperty.call(obj, canonicalKey);
    const canonVal = obj[canonicalKey];
    const canonValid = hasCanon && (isNonEmptyValue(canonVal) || (opts?.allowNullAsValid && canonVal === null));

    const presentAliases: Array<{ key: string; value: unknown }> = [];
    for (const alias of aliases) {
      if (Object.prototype.hasOwnProperty.call(obj, alias) && isNonEmptyValue(obj[alias])) {
        presentAliases.push({ key: alias, value: obj[alias] });
      }
    }

    if (canonValid) {
      if (presentAliases.length > 0) {
        const conflicting = presentAliases
          .filter((a) => JSON.stringify(a.value) !== JSON.stringify(canonVal))
          .map((a) => a.key);
        if (conflicting.length > 0) {
          this.aliasMappings.push({
            path: `${itemPath}.${canonicalKey}`,
            canonicalField: canonicalKey,
            sourceField: canonicalKey,
            conflictDetected: true,
            conflictingFields: [canonicalKey, ...conflicting],
          });
        }
      }
      return { value: canonVal, sourceField: canonicalKey, usedAlias: false };
    }

    if (presentAliases.length > 0) {
      const chosen = presentAliases[0];
      const conflicting = presentAliases
        .slice(1)
        .filter((a) => JSON.stringify(a.value) !== JSON.stringify(chosen.value))
        .map((a) => a.key);
      this.aliasMappedCount += 1;
      this.aliasMappings.push({
        path: `${itemPath}.${canonicalKey}`,
        canonicalField: canonicalKey,
        sourceField: chosen.key,
        ...(conflicting.length > 0 ? { conflictDetected: true, conflictingFields: [chosen.key, ...conflicting] } : {}),
      });
      return { value: chosen.value, sourceField: chosen.key, usedAlias: true };
    }

    if (opts?.required) {
      this.missingRequiredFieldCount += 1;
      this.missingRequiredFields.push(`${itemPath}.${canonicalKey}`);
    }
    return { value: undefined, sourceField: null, usedAlias: false };
  }

  /** 审计对象所有键，统计原始字段数、已识别映射字段数与未识别字段（绝不静默丢弃）。 */
  auditObjectKeys(obj: Record<string, unknown>, itemPath: string, knownKeys: ReadonlySet<string>): void {
    const keys = Object.keys(obj);
    this.rawFieldCount += keys.length;
    for (const k of keys) {
      if (knownKeys.has(k)) {
        this.mappedFieldCount += 1;
      } else {
        this.unrecognizedFieldCount += 1;
        this.unrecognizedFields.push({ path: itemPath, fieldName: k });
      }
    }
  }

  recordVirtualField(mapped: boolean): void {
    this.rawFieldCount += 1;
    if (mapped) this.mappedFieldCount += 1;
    else this.unrecognizedFieldCount += 1;
  }

  recordAliasEvent(event: AliasMappingEvent): void {
    this.aliasMappedCount += 1;
    this.aliasMappings.push(event);
  }

  recordMissingRequired(fieldPath: string): void {
    this.missingRequiredFieldCount += 1;
    this.missingRequiredFields.push(fieldPath);
  }

  recordPlaceholder(): void {
    this.placeholderFallbackCount += 1;
  }

  finalize(): StageParseDiagnostics {
    const parseSuccessRate =
      this.rawFieldCount > 0
        ? Math.round((this.mappedFieldCount / this.rawFieldCount) * 1000) / 1000
        : 1;
    return {
      stage: this.stage,
      ...(this.chunkIndex !== undefined ? { chunkIndex: this.chunkIndex } : {}),
      modelEngine: this.modelEngine,
      rawFieldCount: this.rawFieldCount,
      mappedFieldCount: this.mappedFieldCount,
      unrecognizedFieldCount: this.unrecognizedFieldCount,
      missingRequiredFieldCount: this.missingRequiredFieldCount,
      aliasMappedCount: this.aliasMappedCount,
      placeholderFallbackCount: this.placeholderFallbackCount,
      parseSuccessRate,
      aliasMappings: this.aliasMappings.slice(0, 120),
      unrecognizedFields: this.unrecognizedFields.slice(0, 80),
      missingRequiredFields: this.missingRequiredFields.slice(0, 80),
      rawSignalSummary: { ...this.rawSignals },
      ...(this.rawResponseArtifactPath ? { rawResponseArtifactPath: this.rawResponseArtifactPath } : {}),
    };
  }
}

/** 按 scopedEntities 将模型输出的实体引用或唯一中文姓名解析为规范 entityRef（同名多作用域不误合并）。 */
function resolveEntityRef(rawRef: string, scopedEntities: ScopedEntitySeed[], sceneId?: string | null): string {
  const clean = rawRef.trim();
  if (!clean) return 'UNKNOWN';
  if (clean === 'UNKNOWN') return 'UNKNOWN';
  const exact = scopedEntities.find(
    (e) => e.entityRef === clean || e.sceneScopedIdentityKey === clean || e.originalRef === clean,
  );
  if (exact) return exact.entityRef;
  // 若按 displayName 匹配：仅当唯一命中或在同一 sceneId 内唯一命中时映射，绝不误合并同名跨场角色
  const byName = scopedEntities.filter((e) => e.displayName === clean);
  if (byName.length === 1) return byName[0].entityRef;
  if (byName.length > 1 && sceneId) {
    const inScene = byName.filter((e) => e.sceneIds.includes(sceneId));
    if (inScene.length === 1) return inScene[0].entityRef;
  }
  return clean;
}

/** 将模型可能输出的中英文潜台词分类标签确定性映射为规范 SubtextIntentGapType。 */
function mapSubtextGapType(rawType: unknown, fallbackText = ''): SubtextIntentGapType {
  if (typeof rawType === 'string') {
    const upper = rawType.trim().toUpperCase() as SubtextIntentGapType;
    if (VALID_SUBTEXT_TYPES.has(upper)) return upper;
  }
  const tokens = Array.isArray(rawType)
    ? rawType.map((x) => asString(x)).filter(Boolean)
    : typeof rawType === 'string'
      ? [rawType.trim()]
      : [];
  const joined = tokens.join(' ');
  const combined = joined || fallbackText;
  if (!combined) return 'UNKNOWN';
  if (/(撒谎|欺骗|谎言|嫁祸|骗局|捏造|不实|虚构|掩盖罪行|牺牲品|误导)/.test(combined)) return 'DECEPTION';
  if (/(保护性欺骗|保护性切割|隐瞒|刻意隐瞒|掩盖|隐藏|遮掩|未告知|暗中)/.test(combined)) return 'CONCEALMENT';
  if (/(试探|套话|探测|刺探|测试反应|配合性试探|质疑|追问|挖掘)/.test(combined)) return 'PROBING';
  if (/(回避|推诿|敷衍|切割|转移话题|冷酷指令|冷酷切割)/.test(combined)) return 'EVASION';
  if (/(反话|讽刺|反讽|冷笑指控)/.test(combined)) return 'IRONY';
  if (/(直白|字面一致|无潜台词|坦诚直白|立场表态|和解|结盟|行动宣誓|坦白|自我剖析|信任|托付|供述)/.test(combined)) return 'NONE';
  return 'UNKNOWN';
}

function mapTensionLevel(rawTension: unknown, stateHint = ''): RelationshipEvolutionNode['tensionLevel'] {
  const s = asString(rawTension).toUpperCase();
  if (s === 'LOW' || s === 'MEDIUM' || s === 'HIGH' || s === 'BREAKING') return s;
  const text = `${asString(rawTension)} ${stateHint}`;
  if (/(BREAKING|决裂|反目|彻底崩塌|冰点|彻底决裂|撕裂|ANTAGONISTIC|敌对|摊牌|击溃)/.test(text)) return 'BREAKING';
  if (/(HIGH|高度紧张|激烈防备|对立|猜忌|紧张|怀疑|危机|控制)/.test(text)) return 'HIGH';
  if (/(MEDIUM|微妙|试探|缓和|转折|合作)/.test(text)) return 'MEDIUM';
  if (/(LOW|信任|和解|冰释|同盟|并肩|默契)/.test(text)) return 'LOW';
  return 'UNKNOWN';
}

// ---- Layer 1：输入事实检查、同名防误合并与分段规划 --------------------------

function buildScopedEntityDirectory(envelope: UnifiedStoryFactsEnvelope): {
  entities: ScopedEntitySeed[];
  dialogueSpeakerOverride: Map<string, string>;
  disambiguationUnknowns: StoryUnknownEntry[];
} {
  const entities: ScopedEntitySeed[] = [];
  const dialogueSpeakerOverride = new Map<string, string>();
  const disambiguationUnknowns: StoryUnknownEntry[] = [];

  const nameCounts = new Map<string, number>();
  for (const c of envelope.characters) {
    nameCounts.set(c.name, (nameCounts.get(c.name) ?? 0) + 1);
  }

  const formalRelationRefs = new Set<string>();
  for (const r of envelope.characterRelations) {
    if (r.isFormalRelation) {
      formalRelationRefs.add(r.fromRef);
      formalRelationRefs.add(r.toRef);
    }
  }

  for (const c of envelope.characters) {
    const charDialogues = envelope.dialogues.filter((d) => d.speakerRef === c.characterId);
    const sceneRoleMap = new Map<string, string>();
    const mentionedScenes = new Set<string>();
    for (const d of charDialogues) {
      if (!d.sceneId) continue;
      mentionedScenes.add(d.sceneId);
      const cue = d.deliveryCue || '';
      const roleMatch = cue.match(ROLE_OCCUPATION_RE);
      if (roleMatch) {
        sceneRoleMap.set(d.sceneId, roleMatch[1]);
      }
    }
    const distinctRoles = new Set([...sceneRoleMap.values()]);
    const shouldSplitSameNameByScene =
      !c.roleDescription &&
      !formalRelationRefs.has(c.characterId) &&
      distinctRoles.size >= 2 &&
      sceneRoleMap.size >= 2;

    if (shouldSplitSameNameByScene) {
      for (const [sceneId, roleLabel] of sceneRoleMap.entries()) {
        const scopedRef = `${c.characterId}@${sceneId}`;
        const scopedKey = `${c.name}@${sceneId}`;
        const scDialogues = charDialogues.filter((d) => d.sceneId === sceneId);
        for (const d of scDialogues) {
          dialogueSpeakerOverride.set(d.dialogueId, scopedRef);
        }
        entities.push({
          entityRef: scopedRef,
          originalRef: c.characterId,
          entityKind: 'FORMAL_CHARACTER',
          displayName: c.name,
          sceneScopedIdentityKey: scopedKey,
          sceneIds: [sceneId],
          roleHint: roleLabel,
          evidenceRefs: dedupeEvidenceRefs([
            ...scDialogues.flatMap((d) => d.meta.evidenceRefs),
            ...c.meta.evidenceRefs,
          ]),
          sourceId: c.meta.sourceId,
          epistemicStatus: c.meta.epistemicStatus,
          authorityLevel: c.meta.authorityLevel,
        });
      }
      disambiguationUnknowns.push({
        unknownId: `UNK_SAMENAME_${c.characterId}`,
        category: 'character_identity',
        description: `不同场次中均出现名为「${c.name}」且身份线索不同（${[...sceneRoleMap.entries()].map(([s, r]) => `${s}:${r}`).join(' / ')}），缺少跨场同一性证据，已按场次隔离为独立角色画像，禁止误合并`,
        missingEvidence: ['cross_scene_character_identity_confirmation'],
        scope: { level: 'character', scopeId: c.characterId },
        epistemicStatus: 'UNKNOWN',
      });
      continue;
    }

    const isDupName = (nameCounts.get(c.name) ?? 0) > 1;
    const scopedKey = isDupName
      ? `${c.name}@${c.meta.scope.sceneId || c.characterId}`
      : c.characterId;

    entities.push({
      entityRef: c.characterId,
      originalRef: c.characterId,
      entityKind: 'FORMAL_CHARACTER',
      displayName: c.name,
      sceneScopedIdentityKey: scopedKey,
      sceneIds: [...mentionedScenes],
      roleHint: c.roleDescription,
      evidenceRefs: dedupeEvidenceRefs(c.meta.evidenceRefs),
      sourceId: c.meta.sourceId,
      epistemicStatus: c.meta.epistemicStatus,
      authorityLevel: c.meta.authorityLevel,
    });
  }

  for (const vi of envelope.visualCharacterInstances) {
    entities.push({
      entityRef: vi.visualInstanceId,
      originalRef: vi.visualInstanceId,
      entityKind: 'VISUAL_INSTANCE',
      displayName: `视觉人物实例(${vi.visualInstanceId})`,
      sceneScopedIdentityKey: `${vi.visualInstanceId}@${vi.sceneId ?? vi.shotId}`,
      sceneIds: vi.sceneId ? [vi.sceneId] : [],
      roleHint: `镜头 ${vi.shotId} 视觉观察实例（未确认正式角色身份）`,
      evidenceRefs: dedupeEvidenceRefs(vi.meta.evidenceRefs),
      sourceId: vi.meta.sourceId,
      epistemicStatus: vi.meta.epistemicStatus,
      authorityLevel: vi.meta.authorityLevel,
    });
  }

  for (const cc of envelope.characterIdentityCandidates) {
    entities.push({
      entityRef: cc.candidateId,
      originalRef: cc.candidateId,
      entityKind: 'IDENTITY_CANDIDATE',
      displayName: `身份候选(${cc.candidateId})`,
      sceneScopedIdentityKey: cc.candidateId,
      sceneIds: [],
      roleHint: `跨镜候选聚类（关联 ${cc.visualInstanceIds.join(', ')}，未经用户确认）`,
      evidenceRefs: dedupeEvidenceRefs(cc.meta.evidenceRefs),
      sourceId: cc.meta.sourceId,
      epistemicStatus: 'CANDIDATE_INFERENCE',
      authorityLevel: cc.meta.authorityLevel,
    });
  }

  return { entities, dialogueSpeakerOverride, disambiguationUnknowns };
}

function buildChunkPlan(
  envelope: UnifiedStoryFactsEnvelope,
  maxScenesPerChunk: number,
): PlannedChunk[] {
  const orderedScenes = [...envelope.scenes].sort((a, b) => a.sceneIndex - b.sceneIndex);
  if (orderedScenes.length === 0) {
    return [
      {
        chunkIndex: 0,
        chunkId: 'CHUNK_000',
        sceneIds: ['WORK'],
        sceneDigestSignature: envelope.scopeDigests.WORK || sha256String(envelope.envelopeId),
      },
    ];
  }

  const chunks: PlannedChunk[] = [];
  for (let i = 0; i < orderedScenes.length; i += maxScenesPerChunk) {
    const slice = orderedScenes.slice(i, i + maxScenesPerChunk);
    const sceneIds = slice.map((s) => s.sceneId);
    const sig = sha256String(
      JSON.stringify(
        slice.map((s) => ({
          sceneId: s.sceneId,
          digest: envelope.scopeDigests[s.sceneId] || s.contentHash,
        })),
      ),
    );
    chunks.push({
      chunkIndex: chunks.length,
      chunkId: `CHUNK_${String(chunks.length).padStart(3, '0')}`,
      sceneIds,
      sceneDigestSignature: sig,
    });
  }
  return chunks;
}

// ---- Layer 2：局部场景/窗口理解（含 BUG-1 契约统一 + BUG-3.1 场次归属） -----

const KNOWN_L2_EVENT_KEYS = new Set([
  'eventId',
  'sourceEventIds',
  'sceneId',
  'timeWindow',
  'whatHappened',
  'summary',
  'description',
  'process',
  'participants',
  'involvedEntityRefs',
  'participantRefs',
  'characters',
  'affectedEntities',
  'directCause',
  'causality',
  'consequences',
  'consequence',
  'immediateConsequence',
  'downstreamImpact',
  'dramaticTags',
  'factClassification',
  'factStatus',
  'eventType',
  'epistemicStatus',
  'confidence',
  'relatedActionIds',
  'actionIds',
  'dialogueIds',
]);

function sanitizeChunkEvents(
  rawEvents: unknown,
  chunkSceneIds: string[],
  envelope: UnifiedStoryFactsEnvelope,
  scopedEntities: ScopedEntitySeed[],
  dialogueSpeakerOverride: Map<string, string>,
  fallbackEvidence: EvidenceRef[],
  diag: ParseDiagnosticCollector,
): { events: UnderstoodStoryEvent[]; sceneBindingAmbiguities: StoryAmbiguityEntry[] } {
  const sceneSet = new Set(chunkSceneIds);
  const envEventsInChunk = envelope.events.filter((e) => !e.sceneId || sceneSet.has(e.sceneId));
  const envScenesInChunk = envelope.scenes.filter((s) => sceneSet.has(s.sceneId));
  const validEnvelopeScenes = new Set(envelope.scenes.map((s) => s.sceneId));
  const isScriptPrimary =
    envelope.sourceSummary.primaryInputKind === 'original_script' ||
    envelope.sourceSummary.primaryInputKind === 'hybrid';
  const defaultSourceId = envelope.sourceSummary.sources[0]?.sourceId || envelope.envelopeId;

  const list = Array.isArray(rawEvents) ? (rawEvents as Array<Record<string, unknown>>) : [];
  diag.rawSignals.rawEventCount += list.length;
  const understood: UnderstoodStoryEvent[] = [];
  const sceneBindingAmbiguities: StoryAmbiguityEntry[] = [];

  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!item || typeof item !== 'object') continue;
    const itemPath = `events[${i}]`;
    diag.auditObjectKeys(item, itemPath, KNOWN_L2_EVENT_KEYS);

    const rawEventId = asString(item.eventId) || `SEV_${chunkSceneIds[0] || 'WORK'}_${String(i + 1).padStart(2, '0')}`;
    const sourceEventIds = asStringArray(item.sourceEventIds);

    // BUG-3.1：严谨事件场次归属解析（禁止无条件默认 chunkSceneIds[0]）
    const explicitSceneId = asString(item.sceneId);
    let validSceneId: string | null = null;
    if (explicitSceneId && validEnvelopeScenes.has(explicitSceneId)) {
      validSceneId = explicitSceneId;
    } else {
      // 1. 优先使用 eventId / sourceEventIds 回查 factsEnvelope.events 原始归属
      const candidateIds = [rawEventId, ...sourceEventIds];
      const matchedOrigEvents = envelope.events.filter((e) => candidateIds.includes(e.eventId) && e.sceneId);
      const uniqueOrigScenes = [...new Set(matchedOrigEvents.map((e) => e.sceneId!).filter((s) => validEnvelopeScenes.has(s)))];
      if (uniqueOrigScenes.length === 1) {
        validSceneId = uniqueOrigScenes[0];
        if (!explicitSceneId) {
          diag.recordAliasEvent({
            path: `${itemPath}.sceneId`,
            canonicalField: 'sceneId',
            sourceField: `factsEnvelope.events[${matchedOrigEvents[0].eventId}].sceneId`,
          });
        }
      } else if (chunkSceneIds.length === 1 && chunkSceneIds[0] !== 'WORK' && validEnvelopeScenes.has(chunkSceneIds[0])) {
        // 单场分片存在唯一合法场次
        validSceneId = chunkSceneIds[0];
      } else {
        // 多场分片且无法唯一确定归属：绝不默认绑定 chunkSceneIds[0]，保留 null 并登记复核歧义
        validSceneId = null;
        diag.recordMissingRequired(`${itemPath}.sceneId`);
        sceneBindingAmbiguities.push({
          ambiguityId: `AMB_SCENE_BIND_${rawEventId}`,
          severity: 'CORE',
          question: `事件 ${rawEventId} 未提供有效 sceneId 且无法从事实信封唯一确定场次归属，请确认其所属场次`,
          reason: `候选分片包含多个场次（${chunkSceneIds.join('、')}），禁止默认归属首场 ${chunkSceneIds[0] || 'UNKNOWN'}`,
          affectedScopes: chunkSceneIds,
          status: 'OPEN',
          requiresUserConfirmation: true,
        });
      }
    }

    const matchedEnvEvents = envelope.events.filter(
      (e) => e.eventId === rawEventId || sourceEventIds.includes(e.eventId),
    );
    const matchedScene = validSceneId ? envelope.scenes.find((s) => s.sceneId === validSceneId) : undefined;
    const evidenceRefs = dedupeEvidenceRefs([
      ...matchedEnvEvents.flatMap((e) => e.meta.evidenceRefs),
      ...(matchedScene ? matchedScene.meta.evidenceRefs : []),
      ...(matchedEnvEvents.length === 0 && !matchedScene ? fallbackEvidence.slice(0, 2) : []),
    ]);

    const whatPick = diag.pick(item, itemPath, 'whatHappened', ['summary', 'description', 'process'], { required: true });
    let whatHappened = asString(whatPick.value);
    if (!whatHappened) {
      diag.recordPlaceholder();
      whatHappened = matchedEnvEvents[0]?.description || matchedScene?.title || '未记录事件详情';
    }

    const rawTags = asStringArray(item.dramaticTags).filter((t): t is StoryEventDramaticTag =>
      VALID_DRAMATIC_TAGS.has(t as StoryEventDramaticTag),
    );
    const classPick = diag.pick(item, itemPath, 'factClassification', ['factStatus']);
    const rawClass = asString(classPick.value) as StoryFactClassification;
    const factClassification: StoryFactClassification =
      rawClass === 'DIRECT_OBSERVATION' || rawClass === 'SCRIPT_FACT' || rawClass === 'AI_INFERENCE' || rawClass === 'UNKNOWN'
        ? rawClass
        : isScriptPrimary
          ? 'SCRIPT_FACT'
          : 'DIRECT_OBSERVATION';

    const causePick = diag.pick(item, itemPath, 'directCause', ['causality']);
    let causeSummary: string | null = null;
    let causeEpistemic: EpistemicStatus = 'UNKNOWN';
    if (causePick.value && typeof causePick.value === 'object') {
      const directCauseObj = causePick.value as Record<string, unknown>;
      causeSummary = asString(directCauseObj.summary) || asString(directCauseObj.description) || null;
      causeEpistemic = causeSummary
        ? asEpistemic(directCauseObj.epistemicStatus, 'CANDIDATE_INFERENCE')
        : 'UNKNOWN';
    } else if (typeof causePick.value === 'string' && causePick.value.trim()) {
      causeSummary = causePick.value.trim();
      causeEpistemic = 'CANDIDATE_INFERENCE';
    }

    const consPick = diag.pick(item, itemPath, 'consequences', ['consequence', 'immediateConsequence']);
    const consequences = asStringArray(consPick.value);
    const impactPick = diag.pick(item, itemPath, 'downstreamImpact', []);
    let downstreamImpact = asString(impactPick.value);
    if (!downstreamImpact && consequences.length > 0) {
      downstreamImpact = consequences[0];
    } else if (!downstreamImpact) {
      downstreamImpact = '待跨场综合评估';
    }

    const partPick = diag.pick(item, itemPath, 'participants', ['involvedEntityRefs', 'participantRefs', 'characters']);
    const participants = asStringArray(partPick.value).map((rawP) => {
      const resolved = resolveEntityRef(rawP, scopedEntities, validSceneId);
      const hitDlg = envelope.dialogues.find(
        (d) => d.sceneId === validSceneId && d.speakerRef === resolved && dialogueSpeakerOverride.has(d.dialogueId),
      );
      return hitDlg ? dialogueSpeakerOverride.get(hitDlg.dialogueId)! : resolved;
    });
    // 若模型未提供 participants 且匹配到原始事件参与者，则继承原始事件参与者
    const finalParticipants =
      participants.length > 0
        ? [...new Set(participants)]
        : [...new Set(matchedEnvEvents.flatMap((e) => e.participants))];

    const epistemicStatus: EpistemicStatus =
      evidenceRefs.length === 0 || validSceneId === null
        ? 'UNKNOWN'
        : asEpistemic(item.epistemicStatus, factClassification === 'AI_INFERENCE' ? 'CANDIDATE_INFERENCE' : 'FACT');

    understood.push({
      eventId: rawEventId,
      sourceEventIds: sourceEventIds.length > 0 ? sourceEventIds : matchedEnvEvents.map((e) => e.eventId),
      sceneId: validSceneId,
      timeWindow:
        asString(item.timeWindow) ||
        (matchedScene?.startSec !== undefined && matchedScene?.endSec !== undefined
          ? `${matchedScene.startSec.toFixed(1)}s-${matchedScene.endSec.toFixed(1)}s`
          : matchedScene?.timeOfDay || 'UNKNOWN'),
      whatHappened,
      participants: finalParticipants,
      directCause: {
        summary: causeSummary,
        epistemicStatus: causeEpistemic,
        evidenceRefs: causeSummary ? evidenceRefs.slice(0, 4) : [],
      },
      consequences,
      downstreamImpact,
      dramaticTags: rawTags.length > 0 ? rawTags : ['SETUP'],
      factClassification,
      trace: {
        sourceFactIds: sourceEventIds.length > 0 ? sourceEventIds : matchedEnvEvents.length > 0 ? matchedEnvEvents.map((e) => e.eventId) : validSceneId ? [validSceneId] : [envelope.envelopeId],
        sourceId: matchedEnvEvents[0]?.meta.sourceId || matchedScene?.meta.sourceId || defaultSourceId,
        evidenceRefs,
        epistemicStatus,
        authorityLevel:
          factClassification === 'AI_INFERENCE'
            ? 'P5_EVIDENCED_AI_INFERENCE'
            : matchedEnvEvents[0]?.meta.authorityLevel ||
              matchedScene?.meta.authorityLevel ||
              'P5_EVIDENCED_AI_INFERENCE',
        scope: { level: 'event', scopeId: rawEventId, ...(validSceneId ? { sceneId: validSceneId } : {}) },
        version: envelope.envelopeVersion,
        confidence: clampConfidence(item.confidence, epistemicStatus === 'FACT' ? 0.85 : 0.65),
      },
    });
  }

  return { events: understood, sceneBindingAmbiguities };
}

const KNOWN_SUBTEXT_KEYS = new Set([
  'dialogueId',
  'sceneId',
  'speakerRef',
  'speaker',
  'listenerRef',
  'text',
  'literalText',
  'contextualMeaning',
  'surfaceMeaning',
  'literalMeaning',
  'trueIntent',
  'underlyingSubtext',
  'subtext',
  'intent',
  'hiddenIntent',
  'realIntent',
  'surfaceVsIntentGap',
  'deceptionOrConcealmentType',
  'subtextType',
  'subtextCategories',
  'nuance',
  'actionContradiction',
  'contradiction',
  'behavioralContradiction',
  'targetEntityRefs',
  'verificationStatus',
  'speakerEpistemicStatus',
  'epistemicStatus',
  'confidence',
]);

function sanitizeDialogueSubtexts(
  rawSubtexts: unknown,
  chunkDialogues: UnifiedDialogueFact[],
  dialogueSpeakerOverride: Map<string, string>,
  envelope: UnifiedStoryFactsEnvelope,
  diag: ParseDiagnosticCollector,
): DialogueSubtextAnalysis[] {
  const byId = new Map(chunkDialogues.map((d) => [d.dialogueId, d]));
  const normalizedList: Array<Record<string, unknown>> = [];

  if (Array.isArray(rawSubtexts)) {
    for (const item of rawSubtexts) {
      if (item && typeof item === 'object') normalizedList.push(item as Record<string, unknown>);
    }
  } else if (rawSubtexts && typeof rawSubtexts === 'object') {
    // 兼容模型返回 { DLG_12: "潜台词..." } 字典结构（记录显式别名映射）
    diag.recordAliasEvent({
      path: 'dialogueSubtexts',
      canonicalField: 'dialogueSubtexts[]',
      sourceField: 'dialogueSubtexts{map}',
    });
    for (const [k, v] of Object.entries(rawSubtexts as Record<string, unknown>)) {
      if (typeof v === 'string') {
        normalizedList.push({ dialogueId: k, subtext: v });
      } else if (v && typeof v === 'object') {
        normalizedList.push({ dialogueId: k, ...(v as Record<string, unknown>) });
      }
    }
  }

  diag.rawSignals.rawDialogueSubtextCount += normalizedList.length;

  const results: DialogueSubtextAnalysis[] = [];
  const covered = new Set<string>();

  for (let idx = 0; idx < normalizedList.length; idx += 1) {
    const item = normalizedList[idx];
    const itemPath = `dialogueSubtexts[${idx}]`;
    diag.auditObjectKeys(item, itemPath, KNOWN_SUBTEXT_KEYS);

    const dlgId = asString(item.dialogueId);
    const srcDlg = byId.get(dlgId);
    if (!srcDlg) continue;
    covered.add(dlgId);

    const isUnverifiedAsr = srcDlg.verificationStatus === 'UNVERIFIED_MACHINE_ASR';
    const intentPick = diag.pick(item, itemPath, 'trueIntent', [
      'underlyingSubtext',
      'subtext',
      'intent',
      'hiddenIntent',
      'realIntent',
    ], { allowNullAsValid: true });
    const trueIntent = intentPick.value === null ? null : asString(intentPick.value) || null;
    if (trueIntent) diag.rawSignals.rawHasNonEmptySubtext = true;

    const ctxPick = diag.pick(item, itemPath, 'contextualMeaning', [
      'underlyingSubtext',
      'subtext',
      'surfaceMeaning',
      'literalMeaning',
    ]);
    const contextualMeaning = asString(ctxPick.value) || trueIntent || srcDlg.text;

    const gapTypePick = diag.pick(item, itemPath, 'deceptionOrConcealmentType', [
      'subtextType',
      'subtextCategories',
      'nuance',
    ]);
    const gapType: SubtextIntentGapType = mapSubtextGapType(gapTypePick.value, trueIntent || '');

    const hasExplicitGapBool = item.surfaceVsIntentGap === true || item.surfaceVsIntentGap === false;
    const surfaceVsIntentGap: boolean | 'UNKNOWN' = hasExplicitGapBool
      ? (item.surfaceVsIntentGap as boolean)
      : gapType === 'DECEPTION' ||
          gapType === 'CONCEALMENT' ||
          gapType === 'PROBING' ||
          gapType === 'EVASION' ||
          gapType === 'IRONY'
        ? true
        : gapType === 'NONE'
          ? false
          : trueIntent && trueIntent.trim() !== srcDlg.text.trim()
            ? true
            : 'UNKNOWN';

    const contraPick = diag.pick(item, itemPath, 'actionContradiction', ['contradiction', 'behavioralContradiction']);
    let actionContradiction = contraPick.value ? asString(contraPick.value) || null : null;
    if (
      !actionContradiction &&
      (asStringArray(gapTypePick.value).some((t) => /言行矛盾|反差/.test(t)) ||
        (trueIntent && /言行(?:矛盾|反差|存在明确矛盾)/.test(trueIntent)))
    ) {
      actionContradiction = trueIntent;
    }

    // 铁律：未经人工核对的机器 ASR 对白绝不能被升级为 FACT
    const rawEpistemic = asEpistemic(item.epistemicStatus, 'CANDIDATE_INFERENCE');
    const finalEpistemic: EpistemicStatus = isUnverifiedAsr
      ? rawEpistemic === 'UNKNOWN'
        ? 'UNKNOWN'
        : 'CANDIDATE_INFERENCE'
      : rawEpistemic;

    results.push({
      dialogueId: srcDlg.dialogueId,
      sceneId: srcDlg.sceneId,
      speakerRef: dialogueSpeakerOverride.get(srcDlg.dialogueId) ?? srcDlg.speakerRef,
      literalText: srcDlg.text,
      contextualMeaning,
      trueIntent,
      surfaceVsIntentGap,
      deceptionOrConcealmentType: gapType,
      actionContradiction,
      verificationStatus: srcDlg.verificationStatus,
      trace: {
        sourceFactIds: [srcDlg.dialogueId],
        sourceId: srcDlg.meta.sourceId,
        evidenceRefs: dedupeEvidenceRefs(srcDlg.meta.evidenceRefs),
        epistemicStatus: finalEpistemic,
        authorityLevel: 'P5_EVIDENCED_AI_INFERENCE',
        scope: { level: 'dialogue', scopeId: srcDlg.dialogueId, ...(srcDlg.sceneId ? { sceneId: srcDlg.sceneId } : {}) },
        version: envelope.envelopeVersion,
        confidence: clampConfidence(item.confidence, isUnverifiedAsr ? 0.55 : 0.78),
      },
    });
  }

  for (const d of chunkDialogues) {
    if (covered.has(d.dialogueId)) continue;
    const isUnverifiedAsr = d.verificationStatus === 'UNVERIFIED_MACHINE_ASR';
    results.push({
      dialogueId: d.dialogueId,
      sceneId: d.sceneId,
      speakerRef: dialogueSpeakerOverride.get(d.dialogueId) ?? d.speakerRef,
      literalText: d.text,
      contextualMeaning: d.text,
      trueIntent: null,
      surfaceVsIntentGap: 'UNKNOWN',
      deceptionOrConcealmentType: 'UNKNOWN',
      actionContradiction: null,
      verificationStatus: d.verificationStatus,
      trace: {
        sourceFactIds: [d.dialogueId],
        sourceId: d.meta.sourceId,
        evidenceRefs: dedupeEvidenceRefs(d.meta.evidenceRefs),
        epistemicStatus: isUnverifiedAsr ? 'CANDIDATE_INFERENCE' : 'UNKNOWN',
        authorityLevel: 'P5_EVIDENCED_AI_INFERENCE',
        scope: { level: 'dialogue', scopeId: d.dialogueId, ...(d.sceneId ? { sceneId: d.sceneId } : {}) },
        version: envelope.envelopeVersion,
        confidence: 0.4,
      },
    });
  }

  return results;
}

const KNOWN_KNOWLEDGE_KEYS = new Set([
  'stateId',
  'knowledgeId',
  'characterRef',
  'entityRef',
  'entity',
  'entityName',
  'displayName',
  'sceneId',
  'eventId',
  'knows',
  'known',
  'knownFacts',
  'truthState',
  'doesNotKnow',
  'unknown',
  'unknowns',
  'unknownFacts',
  'unknownOrUncertain',
  'maskingStatus',
  'misconceptions',
  'informationAsymmetryWith',
  'informationGapSummary',
  'gapDescription',
  'audienceKnowsMoreThanCharacter',
  'characterKnowsMoreThanAudience',
  'fact',
  'holders',
  'state',
  'description',
  'epistemicStatus',
  'confidence',
]);

/** 统一解析 L2/L3 人物知识状态（兼容规范数组、实体别名数组、fact+holders 展开、角色键值字典 4 种真实模型结构）。 */
function sanitizeKnowledgeStates(params: {
  rawKnowledge: unknown;
  defaultSceneId: string;
  idPrefix: string;
  envelope: UnifiedStoryFactsEnvelope;
  scopedEntities: ScopedEntitySeed[];
  validEventIds: Set<string>;
  defaultSourceId: string;
  fallbackEvidence: EvidenceRef[];
  diag: ParseDiagnosticCollector;
}): CharacterKnowledgeState[] {
  const {
    rawKnowledge,
    defaultSceneId,
    idPrefix,
    envelope,
    scopedEntities,
    validEventIds,
    defaultSourceId,
    fallbackEvidence,
    diag,
  } = params;
  const out: CharacterKnowledgeState[] = [];
  const validSceneSet = new Set(envelope.scenes.map((s) => s.sceneId));

  const pushState = (input: {
    stateId: string;
    characterRef: string;
    sceneId: string;
    eventId?: string;
    knows: string[];
    doesNotKnow: string[];
    misconceptions?: string[];
    informationAsymmetryWith?: Array<{ otherRef: string; asymmetrySummary: string }>;
    audienceKnowsMoreThanCharacter?: string[];
    characterKnowsMoreThanAudience?: string[];
    epistemicStatus?: EpistemicStatus;
    confidence?: number;
  }): void => {
    const cleanScene = validSceneSet.has(input.sceneId) ? input.sceneId : defaultSceneId;
    const sc = envelope.scenes.find((s) => s.sceneId === cleanScene);
    const knows = [...new Set(input.knows.filter(Boolean))];
    const doesNotKnow = [...new Set(input.doesNotKnow.filter((x) => Boolean(x) && !knows.includes(x)))];
    out.push({
      stateId: input.stateId,
      characterRef: input.characterRef,
      sceneId: cleanScene,
      ...(input.eventId && validEventIds.has(input.eventId) ? { eventId: input.eventId } : {}),
      knows,
      doesNotKnow,
      misconceptions: [...new Set((input.misconceptions || []).filter(Boolean))],
      informationAsymmetryWith: input.informationAsymmetryWith || [],
      audienceKnowsMoreThanCharacter: [...new Set((input.audienceKnowsMoreThanCharacter || []).filter(Boolean))],
      characterKnowsMoreThanAudience: [...new Set((input.characterKnowsMoreThanAudience || []).filter(Boolean))],
      trace: {
        sourceFactIds: [cleanScene, ...(input.eventId && validEventIds.has(input.eventId) ? [input.eventId] : [])],
        sourceId: sc?.meta.sourceId || defaultSourceId,
        evidenceRefs: dedupeEvidenceRefs(sc?.meta.evidenceRefs ?? fallbackEvidence.slice(0, 2)),
        epistemicStatus: input.epistemicStatus ?? 'CANDIDATE_INFERENCE',
        authorityLevel: 'P5_EVIDENCED_AI_INFERENCE',
        scope: { level: 'scene', scopeId: cleanScene, ...(sc ? { sceneId: sc.sceneId } : {}) },
        version: envelope.envelopeVersion,
        confidence: input.confidence ?? 0.75,
      },
    });
  };

  if (Array.isArray(rawKnowledge)) {
    diag.rawSignals.rawKnowledgeStateCount += rawKnowledge.length;
    for (let idx = 0; idx < rawKnowledge.length; idx += 1) {
      const k = rawKnowledge[idx];
      if (!k || typeof k !== 'object') continue;
      const rec = k as Record<string, unknown>;
      const itemPath = `knowledgeStates[${idx}]`;
      diag.auditObjectKeys(rec, itemPath, KNOWN_KNOWLEDGE_KEYS);

      // 形态 C：fact + holders[]（如 run1_scriptA/call_04）
      if (typeof rec.fact === 'string' && Array.isArray(rec.holders) && rec.holders.length > 0) {
        diag.recordAliasEvent({
          path: itemPath,
          canonicalField: 'characterRef/knows/doesNotKnow',
          sourceField: 'fact+holders[]',
        });
        const factText = rec.fact.trim();
        const gapDesc = asString(rec.gapDescription);
        const holders = rec.holders as Array<Record<string, unknown>>;
        holders.forEach((h, hIdx) => {
          const holderRef = resolveEntityRef(
            asString(h.entityRef) || asString(h.characterRef) || 'UNKNOWN',
            scopedEntities,
            asString(h.acquiredAtScene) || defaultSceneId,
          );
          const holderScene = asString(h.acquiredAtScene) || asString(h.sceneId) || defaultSceneId;
          const holderStatus = asString(h.epistemicStatus).toUpperCase();
          const isUnknownHolder = holderStatus === 'UNKNOWN' || holderStatus === 'UNAWARE' || holderStatus === 'NOT_KNOWN';
          pushState({
            stateId: `${asString(rec.knowledgeId) || `${idPrefix}_${idx + 1}`}_${hIdx + 1}`,
            characterRef: holderRef,
            sceneId: holderScene,
            knows: isUnknownHolder ? [] : [factText],
            doesNotKnow: isUnknownHolder ? [factText] : [],
            informationAsymmetryWith: gapDesc ? [{ otherRef: 'OTHER', asymmetrySummary: gapDesc }] : [],
            epistemicStatus: 'CANDIDATE_INFERENCE',
            confidence: 0.78,
          });
        });
        continue;
      }

      const sceneId = asString(rec.sceneId) || defaultSceneId;
      const charPick = diag.pick(rec, itemPath, 'characterRef', ['entityRef', 'entity', 'displayName', 'entityName']);
      const rawCharRef = asString(charPick.value);
      const characterRef = rawCharRef ? resolveEntityRef(rawCharRef, scopedEntities, sceneId) : 'UNKNOWN';
      if (characterRef === 'UNKNOWN' && !rawCharRef) diag.recordPlaceholder();

      const knowsPick = diag.pick(rec, itemPath, 'knows', ['knownFacts', 'known', 'truthState']);
      const dnkPick = diag.pick(rec, itemPath, 'doesNotKnow', ['unknownFacts', 'unknownOrUncertain', 'unknowns', 'unknown', 'maskingStatus']);
      const knows = asStringArray(knowsPick.value);
      const doesNotKnow = asStringArray(dnkPick.value);
      if (knows.length === 0 && doesNotKnow.length === 0 && asString(rec.description)) {
        // 兼容 run4/call_02 { entity, state: "REVEAL", description }
        knows.push(asString(rec.description));
      }

      const asym: Array<{ otherRef: string; asymmetrySummary: string }> = Array.isArray(rec.informationAsymmetryWith)
        ? (rec.informationAsymmetryWith as Array<Record<string, unknown>>)
            .map((a) => ({
              otherRef: resolveEntityRef(asString(a.otherRef), scopedEntities, sceneId),
              asymmetrySummary: asString(a.asymmetrySummary),
            }))
            .filter((a) => Boolean(a.otherRef && a.asymmetrySummary))
        : [];
      const gapSummary = asString(rec.informationGapSummary) || asString(rec.gapDescription);
      if (gapSummary && asym.length === 0) {
        asym.push({ otherRef: 'OTHER', asymmetrySummary: gapSummary });
      }

      pushState({
        stateId: asString(rec.stateId) || asString(rec.knowledgeId) || `${idPrefix}_${idx + 1}`,
        characterRef,
        sceneId,
        eventId: asString(rec.eventId) || undefined,
        knows,
        doesNotKnow,
        misconceptions: asStringArray(rec.misconceptions),
        informationAsymmetryWith: asym,
        audienceKnowsMoreThanCharacter: asStringArray(rec.audienceKnowsMoreThanCharacter),
        characterKnowsMoreThanAudience: asStringArray(rec.characterKnowsMoreThanAudience),
        epistemicStatus: asEpistemic(rec.epistemicStatus, 'CANDIDATE_INFERENCE'),
        confidence: clampConfidence(rec.confidence, 0.75),
      });
    }
  } else if (rawKnowledge && typeof rawKnowledge === 'object') {
    // 形态 D：按角色 ref/姓名 键索引的对象字典（如 run1/call_01, run1/call_03, run2A/call_02, run4/call_01, run5/call_01）
    const entries = Object.entries(rawKnowledge as Record<string, unknown>);
    diag.rawSignals.rawKnowledgeStateCount += entries.length;
    diag.recordAliasEvent({
      path: 'knowledgeStates',
      canonicalField: 'knowledgeStates[]',
      sourceField: 'knowledgeStates{characterMap}',
    });
    entries.forEach(([key, val], idx) => {
      diag.recordVirtualField(true);
      const characterRef = resolveEntityRef(key, scopedEntities, defaultSceneId);
      if (Array.isArray(val)) {
        pushState({
          stateId: `${idPrefix}_${idx + 1}`,
          characterRef,
          sceneId: defaultSceneId,
          knows: key === 'UNKNOWN' ? [] : asStringArray(val),
          doesNotKnow: key === 'UNKNOWN' ? asStringArray(val) : [],
        });
      } else if (val && typeof val === 'object') {
        const sub = val as Record<string, unknown>;
        const itemPath = `knowledgeStates.${key}`;
        diag.auditObjectKeys(sub, itemPath, KNOWN_KNOWLEDGE_KEYS);
        const knowsPick = diag.pick(sub, itemPath, 'knows', ['known', 'knownFacts', 'truthState']);
        const dnkPick = diag.pick(sub, itemPath, 'doesNotKnow', ['unknown', 'unknowns', 'unknownFacts', 'unknownOrUncertain', 'maskingStatus']);
        pushState({
          stateId: `${idPrefix}_${idx + 1}`,
          characterRef,
          sceneId: asString(sub.sceneId) || defaultSceneId,
          knows: asStringArray(knowsPick.value),
          doesNotKnow: asStringArray(dnkPick.value),
          misconceptions: asStringArray(sub.misconceptions),
        });
      } else if (typeof val === 'string' && val.trim()) {
        pushState({
          stateId: `${idPrefix}_${idx + 1}`,
          characterRef,
          sceneId: defaultSceneId,
          knows: [val.trim()],
          doesNotKnow: [],
        });
      }
    });
  }

  return out;
}

const KNOWN_EMOTION_TRIGGER_KEYS = new Set([
  'triggerId',
  'characterRef',
  'entityRef',
  'targetEntityRef',
  'role',
  'sourceRef',
  'targetRef',
  'sceneId',
  'triggerEventId',
  'relatedEventId',
  'eventId',
  'emotionBefore',
  'emotionAfter',
  'emotion',
  'emotionType',
  'emotionalResponse',
  'onsetType',
  'surfaceExpression',
  'behavioralEvidence',
  'evidenceBasis',
  'underlyingEmotion',
  'triggerEvent',
  'triggerCondition',
  'trigger',
  'description',
  'surfaceMatchesUnderlying',
  'epistemicStatus',
  'confidence',
]);

function sanitizeEmotionTriggers(params: {
  rawTriggers: unknown;
  chunkIndex: number;
  chunkSceneIds: string[];
  events: UnderstoodStoryEvent[];
  envelope: UnifiedStoryFactsEnvelope;
  scopedEntities: ScopedEntitySeed[];
  defaultSourceId: string;
  segEvidence: EvidenceRef[];
  diag: ParseDiagnosticCollector;
}): StoryEmotionTrigger[] {
  const { rawTriggers, chunkIndex, chunkSceneIds, events, envelope, scopedEntities, defaultSourceId, segEvidence, diag } = params;
  const out: StoryEmotionTrigger[] = [];
  const validSceneSet = new Set(envelope.scenes.map((s) => s.sceneId));

  if (Array.isArray(rawTriggers)) {
    rawTriggers.forEach((raw, idx) => {
      if (!raw || typeof raw !== 'object') return;
      const t = raw as Record<string, unknown>;
      const itemPath = `emotionTriggers[${idx}]`;
      diag.auditObjectKeys(t, itemPath, KNOWN_EMOTION_TRIGGER_KEYS);

      const sceneRaw = asString(t.sceneId);
      const sceneId = sceneRaw && validSceneSet.has(sceneRaw) ? sceneRaw : chunkSceneIds[0] || null;
      const evPick = diag.pick(t, itemPath, 'triggerEventId', ['relatedEventId', 'eventId']);
      const triggerEventId = asString(evPick.value) || events.find((e) => e.sceneId === sceneId)?.eventId || events[0]?.eventId || `EV_CHUNK_${chunkIndex}`;
      const charPick = diag.pick(t, itemPath, 'characterRef', ['entityRef', 'targetEntityRef', 'role']);
      const characterRef = resolveEntityRef(asString(charPick.value) || 'UNKNOWN', scopedEntities, sceneId);
      const afterPick = diag.pick(t, itemPath, 'emotionAfter', ['emotion', 'emotionalResponse', 'emotionType']);
      const surfacePick = diag.pick(t, itemPath, 'surfaceExpression', ['behavioralEvidence', 'evidenceBasis', 'description']);
      const underlyingPick = diag.pick(t, itemPath, 'underlyingEmotion', ['emotion', 'emotionalResponse', 'triggerEvent', 'triggerCondition', 'trigger']);
      const sc = envelope.scenes.find((s) => s.sceneId === sceneId);
      const onset = t.onsetType === 'SUDDEN' || t.onsetType === 'GRADUAL' ? t.onsetType : 'UNKNOWN';
      const matchVal: boolean | 'UNKNOWN' =
        t.surfaceMatchesUnderlying === true || t.surfaceMatchesUnderlying === false ? t.surfaceMatchesUnderlying : 'UNKNOWN';
      out.push({
        triggerId: asString(t.triggerId) || `ET_${chunkIndex}_${idx + 1}`,
        characterRef,
        sceneId,
        triggerEventId,
        emotionBefore: asString(t.emotionBefore) || 'UNKNOWN',
        emotionAfter: asString(afterPick.value) || 'UNKNOWN',
        onsetType: onset,
        surfaceExpression: asString(surfacePick.value) || 'UNKNOWN',
        underlyingEmotion: asString(underlyingPick.value) || asString(afterPick.value) || 'UNKNOWN',
        surfaceMatchesUnderlying: matchVal,
        trace: {
          sourceFactIds: [triggerEventId, ...(sceneId ? [sceneId] : [])],
          sourceId: sc?.meta.sourceId || defaultSourceId,
          evidenceRefs: dedupeEvidenceRefs(sc?.meta.evidenceRefs ?? segEvidence),
          epistemicStatus: asEpistemic(t.epistemicStatus, 'CANDIDATE_INFERENCE'),
          authorityLevel: 'P5_EVIDENCED_AI_INFERENCE',
          scope: { level: 'event', scopeId: triggerEventId, ...(sceneId ? { sceneId } : {}) },
          version: envelope.envelopeVersion,
          confidence: clampConfidence(t.confidence, 0.72),
        },
      });
    });
  } else if (rawTriggers && typeof rawTriggers === 'object') {
    diag.recordAliasEvent({
      path: 'emotionTriggers',
      canonicalField: 'emotionTriggers[]',
      sourceField: 'emotionTriggers{map}',
    });
    Object.entries(rawTriggers as Record<string, unknown>).forEach(([k, v], idx) => {
      diag.recordVirtualField(true);
      const desc = asString(v);
      if (!desc) return;
      const isSceneKey = validSceneSet.has(k);
      const sceneId = isSceneKey ? k : chunkSceneIds[0] || null;
      const characterRef = isSceneKey ? 'UNKNOWN' : resolveEntityRef(k, scopedEntities, sceneId);
      const triggerEventId = events.find((e) => e.sceneId === sceneId)?.eventId || events[0]?.eventId || `EV_CHUNK_${chunkIndex}`;
      const sc = envelope.scenes.find((s) => s.sceneId === sceneId);
      out.push({
        triggerId: `ET_${chunkIndex}_${idx + 1}`,
        characterRef,
        sceneId,
        triggerEventId,
        emotionBefore: 'UNKNOWN',
        emotionAfter: desc,
        onsetType: 'UNKNOWN',
        surfaceExpression: desc,
        underlyingEmotion: desc,
        surfaceMatchesUnderlying: 'UNKNOWN',
        trace: {
          sourceFactIds: [triggerEventId, ...(sceneId ? [sceneId] : [])],
          sourceId: sc?.meta.sourceId || defaultSourceId,
          evidenceRefs: dedupeEvidenceRefs(sc?.meta.evidenceRefs ?? segEvidence),
          epistemicStatus: 'CANDIDATE_INFERENCE',
          authorityLevel: 'P5_EVIDENCED_AI_INFERENCE',
          scope: { level: 'event', scopeId: triggerEventId, ...(sceneId ? { sceneId } : {}) },
          version: envelope.envelopeVersion,
          confidence: 0.7,
        },
      });
    });
  }

  return out;
}

function sanitizeUnknownEntries(
  rawUnknowns: unknown,
  idPrefix: string,
  defaultScope: { level: 'scene' | 'work'; scopeId: string; sceneId?: string },
  diag: ParseDiagnosticCollector,
): StoryUnknownEntry[] {
  if (!Array.isArray(rawUnknowns)) return [];
  const knownKeys = new Set(['unknownId', 'category', 'description', 'missingEvidence', 'scope', 'sceneId', 'status', 'epistemicStatus', 'sourceType', 'sourceId']);
  const out: StoryUnknownEntry[] = [];
  rawUnknowns.forEach((u, idx) => {
    if (typeof u === 'string' && u.trim()) {
      diag.recordVirtualField(true);
      diag.recordAliasEvent({
        path: `unknowns[${idx}]`,
        canonicalField: 'unknowns[].description',
        sourceField: 'unknowns[]<string>',
      });
      out.push({
        unknownId: `${idPrefix}_${idx + 1}`,
        category: 'other',
        description: u.trim(),
        missingEvidence: [],
        scope: defaultScope,
        epistemicStatus: 'UNKNOWN',
      });
      return;
    }
    if (!u || typeof u !== 'object') return;
    const rec = u as Record<string, unknown>;
    diag.auditObjectKeys(rec, `unknowns[${idx}]`, knownKeys);
    const desc = asString(rec.description);
    if (!desc) diag.recordPlaceholder();
    const scId = asString(rec.sceneId);
    out.push({
      unknownId: asString(rec.unknownId) || `${idPrefix}_${idx + 1}`,
      category: asString(rec.category) || 'other',
      description: desc || '局部信息不足',
      missingEvidence: asStringArray(rec.missingEvidence),
      scope: scId ? { level: 'scene', scopeId: scId, sceneId: scId } : defaultScope,
      epistemicStatus: 'UNKNOWN',
    });
  });
  return out;
}

function sanitizeAmbiguityEntries(
  rawAmbiguities: unknown,
  idPrefix: string,
  defaultScopes: string[],
  defaultQuestion: string,
  defaultReason: string,
  diag: ParseDiagnosticCollector,
): StoryAmbiguityEntry[] {
  if (!Array.isArray(rawAmbiguities)) return [];
  const knownKeys = new Set([
    'ambiguityId',
    'severity',
    'question',
    'description',
    'aspect',
    'reason',
    'conflictingSignals',
    'possibleInterpretations',
    'candidateInterpretations',
    'interpretations',
    'resolutionPolicy',
    'resolution',
    'affectedScopes',
    'relatedSceneIds',
    'relatedEntityRefs',
    'relatedEntities',
    'involvedEntityRefs',
    'relatedIds',
    'sceneId',
    'scope',
    'targetRef',
    'conflictId',
    'key',
    'retainedAuthoritySide',
    'conflictingCandidateSide',
    'isFormalRelation',
    'epistemicStatus',
    'evidenceRefs',
    'status',
    'requiresUserConfirmation',
  ]);
  const out: StoryAmbiguityEntry[] = [];
  rawAmbiguities.forEach((a, idx) => {
    if (typeof a === 'string' && a.trim()) {
      diag.recordVirtualField(true);
      diag.recordAliasEvent({
        path: `ambiguities[${idx}]`,
        canonicalField: 'ambiguities[].question',
        sourceField: 'ambiguities[]<string>',
      });
      out.push({
        ambiguityId: `${idPrefix}_${idx + 1}`,
        severity: 'SECONDARY',
        question: a.trim(),
        reason: '模型识别到局部剧情歧义，待进一步核验',
        affectedScopes: defaultScopes,
        status: 'OPEN',
        requiresUserConfirmation: false,
      });
      return;
    }
    if (!a || typeof a !== 'object') return;
    const rec = a as Record<string, unknown>;
    const itemPath = `ambiguities[${idx}]`;
    diag.auditObjectKeys(rec, itemPath, knownKeys);
    const qPick = diag.pick(rec, itemPath, 'question', ['description', 'aspect']);
    const rPick = diag.pick(rec, itemPath, 'reason', [
      'conflictingSignals',
      'possibleInterpretations',
      'candidateInterpretations',
      'interpretations',
      'resolutionPolicy',
      'resolution',
    ]);
    const question = asString(qPick.value) || defaultQuestion;
    if (!asString(qPick.value)) diag.recordPlaceholder();
    const reasonParts = asStringArray(rPick.value);
    const reason = reasonParts.length > 0 ? reasonParts.join('；') : defaultReason;
    const scopesPick = diag.pick(rec, itemPath, 'affectedScopes', [
      'relatedSceneIds',
      'relatedEntityRefs',
      'relatedEntities',
      'involvedEntityRefs',
      'relatedIds',
      'sceneId',
      'targetRef',
    ]);
    const scopeObj = rec.scope && typeof rec.scope === 'object' ? (rec.scope as Record<string, unknown>) : null;
    const scopeFromObj = scopeObj ? [asString(scopeObj.sceneId) || asString(scopeObj.scopeId)].filter(Boolean) : [];
    const affectedScopes = asStringArray(scopesPick.value).length > 0
      ? asStringArray(scopesPick.value)
      : scopeFromObj.length > 0
        ? scopeFromObj
        : defaultScopes;
    out.push({
      ambiguityId: asString(rec.ambiguityId) || `${idPrefix}_${idx + 1}`,
      severity: rec.severity === 'CORE' ? 'CORE' : 'SECONDARY',
      question,
      reason,
      affectedScopes,
      status: rec.status === 'RESOLVED_BY_USER' || rec.status === 'DEFERRED' ? rec.status : 'OPEN',
      requiresUserConfirmation: rec.severity === 'CORE' || rec.requiresUserConfirmation === true,
    });
  });
  return out;
}

// ---- NEW-P1-2：unknowns 与 CORE ambiguities 严格分类器 -----------------------

const SYSTEM_PRESERVED_AMBIGUITY_PREFIXES = ['AMB_SCENE_BIND_', 'AMB_TWIST_TRIGGER_', 'AMB_CONFLICT_'];

/** 真正会改变关键剧情判断、必须由用户二选一拍板的阻断性冲突/歧义特征。 */
const TRUE_CORE_BLOCKING_CONFLICT_RE =
  /(互斥|两种.*身份|矛盾.*身份|身份冲突|是否同一人|同名.*是否为同一|角色归属冲突|替身还是本人|究竟是.{1,16}还是.{1,16}(?:身份|卧底|凶手|主谋|真身|敌方|同伙)|双源冲突|剧本与反推|与用户确认冲突|与既定设定矛盾|自相矛盾|版本冲突|前后设定冲突|覆盖.*用户确认|P[12].*冲突|UNVERIFIED_MACHINE_ASR|未核对.*ASR|无法唯一确定|是否真实发生|反推视觉追踪|视觉实例.*同一|缺少画面证据确认|VI_\d+|CC_\d+|二选一|由用户确认|由用户指定|需要用户指定|需要导演拍板|决定.*主线走向|互斥解释|关键剧情.*矛盾)/;

/** 剧情刻意留白、幕后人物未知、尚未揭示的伏笔、结尾悬念或暂未明说的动机（应归入 unknowns，不得阻断 COMPLETED）。 */
const NARRATIVE_SUSPENSE_OR_UNREVEALED_RE =
  /(幕后|指使者|真凶|更高层级|内应|神秘人|黑手|是否真实存在|编造.*伪证|真实身份.*(?:未知|未明|成谜)|悬念|伏笔|未揭示|尚未揭晓|后续集|留白|未交代|结局.*未知|怀表|动机.*(?:未知|未明|不明)|真实动机|内心想法.*未明|尚未说明原因|过去经历未交代|为何.*未说明|隐情.*未知)/;

/**
 * NEW-P1-2 分类规则：
 * 1. 系统/信封级歧义（双源冲突、多场事件绑定失败、反转触发未知）原样保留；
 * 2. 原始剧本单源且内部一致时：
 *    - 剧情刻意留白/幕后人物未知/伏笔未揭示/结尾悬念/不影响当前剧情的未知动机 → 归入 unknowns；
 *    - 不属于互斥冲突或用户拍板选择的局部未知 → 降级为 SECONDARY（不升级 CORE）；
 *    - 真正会改变关键剧情判断且需要用户选择的互斥冲突（如互斥关键角色身份、与 P2 确认冲突） → 保留 CORE，触发 OPEN_CORE_AMBIGUITY -> NEEDS_REVIEW。
 */
function classifyModelAmbiguities(
  modelAmbiguities: StoryAmbiguityEntry[],
  envelope: UnifiedStoryFactsEnvelope,
): { keptAmbiguities: StoryAmbiguityEntry[]; reclassifiedUnknowns: StoryUnknownEntry[] } {
  const isSingleSourceConsistentScript =
    envelope.sourceSummary.primaryInputKind === 'original_script' && envelope.conflicts.length === 0;
  const keptAmbiguities: StoryAmbiguityEntry[] = [];
  const reclassifiedUnknowns: StoryUnknownEntry[] = [];

  for (const amb of modelAmbiguities) {
    // 系统生成的结构性阻断歧义（如 AMB_SCENE_BIND_* / AMB_TWIST_TRIGGER_*）严禁降级
    if (SYSTEM_PRESERVED_AMBIGUITY_PREFIXES.some((p) => amb.ambiguityId.startsWith(p))) {
      keptAmbiguities.push(amb);
      continue;
    }
    if (!isSingleSourceConsistentScript) {
      keptAmbiguities.push(amb);
      continue;
    }

    const combinedText = `${amb.question} ${amb.reason}`;
    const isTrueCoreConflict = TRUE_CORE_BLOCKING_CONFLICT_RE.test(combinedText);
    const isNarrativeSuspenseOrUnknown = NARRATIVE_SUSPENSE_OR_UNREVEALED_RE.test(combinedText);

    if (isTrueCoreConflict) {
      keptAmbiguities.push(amb);
      continue;
    }

    if (isNarrativeSuspenseOrUnknown) {
      const scopeId = amb.affectedScopes[0] || 'WORK';
      reclassifiedUnknowns.push({
        unknownId: `UNK_SUSPENSE_${amb.ambiguityId}`,
        category: 'narrative_suspense_or_unknown',
        description: `${amb.question}（原说明：${amb.reason}；属于剧情留白/悬念/未揭示信息，按分类规则归入 unknowns）`,
        missingEvidence: ['unrevealed_in_current_script'],
        scope:
          scopeId !== 'WORK' && scopeId.startsWith('SCN_')
            ? { level: 'scene', scopeId, sceneId: scopeId }
            : { level: 'work', scopeId: 'WORK' },
        epistemicStatus: 'UNKNOWN',
      });
      continue;
    }

    if (amb.severity === 'CORE') {
      // 不影响当前剧情理解且不构成互斥拍板冲突的局部未知，不得自动升级 CORE
      keptAmbiguities.push({
        ...amb,
        severity: 'SECONDARY',
        requiresUserConfirmation: false,
      });
      continue;
    }

    keptAmbiguities.push({
      ...amb,
      requiresUserConfirmation: false,
    });
  }

  return { keptAmbiguities, reclassifiedUnknowns };
}

const KNOWN_SEGMENT_KEYS = new Set([
  'segmentId',
  'chunkIndex',
  'chunkCount',
  'segmentIndex',
  'totalSegments',
  'sceneIds',
  'sceneId',
  'sceneRange',
  'title',
  'location',
  'timeOfDay',
  'primaryInputKind',
  'status',
  'narrativeFunction',
  'dramaticFunction',
  'summary',
  'openingState',
  'turningPoint',
  'coreConflict',
  'endingState',
  'presentCharacterRefs',
  'confidence',
]);

async function runLayer2Chunk(params: {
  chunk: PlannedChunk;
  chunkCount: number;
  envelope: UnifiedStoryFactsEnvelope;
  scopedEntities: ScopedEntitySeed[];
  dialogueSpeakerOverride: Map<string, string>;
  priorRollingContext: string[];
  protectedDecisions: Array<{ key: string; authorityLevel: AuthorityLevel; value: unknown; description: string }>;
  activeRoot: string;
  workKey: string;
  scopeDigest: string;
  forceRecompute: boolean;
  modelInvoker: WholeStoryModelInvoker;
  fallbackEvidence: EvidenceRef[];
}): Promise<{ payload: LocalChunkCachedPayload; reusedFromCache: boolean; artifactPath: string }> {
  const {
    chunk,
    chunkCount,
    envelope,
    scopedEntities,
    dialogueSpeakerOverride,
    priorRollingContext,
    protectedDecisions,
    activeRoot,
    workKey,
    scopeDigest,
    forceRecompute,
    modelInvoker,
    fallbackEvidence,
  } = params;

  if (!forceRecompute) {
    const cached = loadStoryChunkCache<LocalChunkCachedPayload>(activeRoot, workKey, chunk.chunkIndex, scopeDigest);
    if (cached && cached.data && Array.isArray(cached.data.events) && cached.data.segment) {
      return { payload: cached.data, reusedFromCache: true, artifactPath: cached.path };
    }
  }

  const sceneSet = new Set(chunk.sceneIds);
  const chunkScenes = envelope.scenes.filter((s) => sceneSet.has(s.sceneId));
  const chunkDialogues = envelope.dialogues.filter((d) => !d.sceneId || sceneSet.has(d.sceneId));
  const chunkActions = envelope.actions.filter((a) => !a.sceneId || sceneSet.has(a.sceneId));
  const chunkEvents = envelope.events.filter((e) => !e.sceneId || sceneSet.has(e.sceneId));
  const chunkUnknowns = envelope.unknowns.filter(
    (u) => !u.scope.sceneId || sceneSet.has(u.scope.sceneId) || u.scope.level === 'work',
  );

  const reqPayload: Record<string, unknown> = {
    chunkIndex: chunk.chunkIndex,
    chunkCount,
    sceneIds: chunk.sceneIds,
    primaryInputKind: envelope.sourceSummary.primaryInputKind,
    priorRollingContext,
    scenes: chunkScenes.map((s) => ({
      sceneId: s.sceneId,
      sceneIndex: s.sceneIndex,
      title: s.title,
      location: s.location,
      timeOfDay: s.timeOfDay,
      rawTextExcerpt: s.rawTextExcerpt,
    })),
    dialogues: chunkDialogues.map((d) => ({
      dialogueId: d.dialogueId,
      sceneId: d.sceneId,
      speakerRef: dialogueSpeakerOverride.get(d.dialogueId) ?? d.speakerRef,
      speakerEpistemicStatus: d.speakerEpistemicStatus,
      deliveryCue: d.deliveryCue ?? null,
      text: d.text,
      verificationStatus: d.verificationStatus ?? 'SCRIPT_ORIGINAL',
      asrUncertain: d.verificationStatus === 'UNVERIFIED_MACHINE_ASR',
    })),
    actions: chunkActions.map((a) => ({
      actionId: a.actionId,
      sceneId: a.sceneId,
      actorRef: a.actorRef,
      actorEpistemicStatus: a.actorEpistemicStatus,
      ...(a.targetRef ? { targetRef: a.targetRef } : {}),
      ...(a.mentionedCharacterRefs?.length ? { mentionedCharacterRefs: a.mentionedCharacterRefs } : {}),
      description: a.description,
    })),
    events: chunkEvents.map((e) => ({
      eventId: e.eventId,
      sceneId: e.sceneId,
      eventType: e.eventType,
      description: e.description,
      participants: e.participants,
      dialogueIds: e.dialogueIds,
      temporalPrecedesEventIds: e.temporalPrecedesEventIds,
    })),
    scopedEntities: scopedEntities.map((e) => ({
      entityRef: e.entityRef,
      entityKind: e.entityKind,
      displayName: e.displayName,
      sceneScopedIdentityKey: e.sceneScopedIdentityKey,
      roleHint: e.roleHint ?? null,
    })),
    characterRelations: envelope.characterRelations.map((r) => ({
      relationId: r.relationId,
      fromRef: r.fromRef,
      toRef: r.toRef,
      relationType: r.relationType,
      description: r.description,
      isFormalRelation: r.isFormalRelation,
    })),
    protectedUserConfirmations: protectedDecisions,
    knownUnknowns: chunkUnknowns.map((u) => ({
      unknownId: u.unknownId,
      category: u.category,
      description: u.description,
    })),
  };

  const systemInstruction = [
    '你是 AIstudio 专业影视导演剧情理解引擎（S1 · Layer 2 局部场次/窗口理解）。',
    '请严格基于输入事实理解当前分片内每个事件的发生经过、直接原因、后果、对白语境潜台词（包括隐瞒、试探、欺骗、反话、言行矛盾）、人物已知/未知信息状态与剧情层面情绪触发点。',
    '【硬约束】',
    '1. 严禁把 entityKind=VISUAL_INSTANCE 或 IDENTITY_CANDIDATE 升级为正式角色；',
    '2. 严禁把未经人工核对的 UNVERIFIED_MACHINE_ASR 对白标为已确认 FACT；',
    '3. 当 primaryInputKind=reverse_video 时，rollingSummary 与事件描述严禁把未核对 ASR、未确认说话人或不可观察的人物动机写成既定事实，必须显式使用“疑似/推测/未核对ASR/未知”等限定；',
    '4. 严禁覆写 protectedUserConfirmations 中的 P1/P2 用户确认；',
    '5. 关键事实缺失时必须保留 UNKNOWN 或 null，禁止编造；剧情刻意留白、幕后人物未知、尚未揭示的伏笔、结尾悬念与暂未明说的动机默认放 localUnknowns，不得标为 CORE localAmbiguities；仅互斥且需用户二选一拍板的关键冲突才允许标 CORE；',
    '6. 严格输出纯 JSON 对象，所有顶层键和嵌套字段名必须与下方规范 Schema 完全一致。',
    '',
    buildS1StageSchemaPromptBlock('LOCAL_CHUNK'),
  ].join('\n');

  const prompt = `请理解第 ${chunk.chunkIndex + 1}/${chunkCount} 分片（场次：${chunk.sceneIds.join('、')}）的完整剧情含义：\n${JSON.stringify(reqPayload, null, 2)}`;

  let resp: WholeStoryModelResponse;
  try {
    resp = await modelInvoker({
      stage: 'LOCAL_CHUNK',
      activeRoot,
      workId: envelope.identity.workId,
      chunkIndex: chunk.chunkIndex,
      chunkCount,
      sceneIds: chunk.sceneIds,
      systemInstruction,
      prompt,
      jsonMode: true,
      payload: reqPayload,
    });
  } catch (err) {
    throw wrapStageInvocationError(
      `S1 Layer2 分片 ${chunk.chunkId} 模型调用失败：${err instanceof Error ? err.message : String(err)}`,
      err,
      'LOCAL_CHUNK',
      chunk.chunkIndex,
    );
  }

  // 独立留存原始模型响应审计文件（严禁只保存 sanitize 后对象）
  const rawResponseArtifact = persistStoryRawModelResponse(
    activeRoot,
    workKey,
    envelope.identity.runId,
    'LOCAL_CHUNK',
    resp.engine,
    resp.text,
    chunk.chunkIndex,
  );

  const parsed = parseLooseJson<Record<string, unknown>>(resp.text);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`S1 Layer2 分片 ${chunk.chunkId} 模型输出无法解析为有效 JSON（拒绝伪造结果）`);
  }

  const diag = new ParseDiagnosticCollector('LOCAL_CHUNK', resp.engine, chunk.chunkIndex, rawResponseArtifact.artifactPath);
  const L2_TOP_KEYS = new Set([
    'rollingSummary',
    'globalImpactDetected',
    'segment',
    'events',
    'dialogueSubtexts',
    'knowledgeStates',
    'emotionTriggers',
    'localUnknowns',
    'localAmbiguities',
  ]);
  diag.auditObjectKeys(parsed, 'L2', L2_TOP_KEYS);

  const { events, sceneBindingAmbiguities } = sanitizeChunkEvents(
    parsed.events,
    chunk.sceneIds,
    envelope,
    scopedEntities,
    dialogueSpeakerOverride,
    fallbackEvidence,
    diag,
  );
  const dialogueSubtexts = sanitizeDialogueSubtexts(
    parsed.dialogueSubtexts,
    chunkDialogues,
    dialogueSpeakerOverride,
    envelope,
    diag,
  );

  const rawSeg =
    parsed.segment && typeof parsed.segment === 'object'
      ? (parsed.segment as Record<string, unknown>)
      : typeof parsed.segment === 'string'
        ? { title: parsed.segment }
        : {};
  if (parsed.segment && typeof parsed.segment === 'object') {
    diag.auditObjectKeys(rawSeg, 'segment', KNOWN_SEGMENT_KEYS);
  }
  const segEvidence = dedupeEvidenceRefs([
    ...chunkScenes.flatMap((s) => s.meta.evidenceRefs),
    ...events.flatMap((e) => e.trace.evidenceRefs),
    ...fallbackEvidence,
  ]).slice(0, 8);
  const defaultSourceId = envelope.sourceSummary.sources[0]?.sourceId || envelope.envelopeId;

  const segFnPick = diag.pick(rawSeg, 'segment', 'narrativeFunction', ['dramaticFunction', 'summary']);
  const segTurnPick = diag.pick(rawSeg, 'segment', 'turningPoint', ['coreConflict']);

  const segment: NarrativeSegmentNode = {
    segmentId: asString(rawSeg.segmentId) || `SEG_${String(chunk.chunkIndex + 1).padStart(2, '0')}`,
    chunkIndex: chunk.chunkIndex,
    title: asString(rawSeg.title) || chunkScenes.map((s) => s.title).join(' / ') || chunk.chunkId,
    sceneIds: chunk.sceneIds,
    eventIds: events.map((e) => e.eventId),
    narrativeFunction: asString(segFnPick.value) || '推进阶段性剧情',
    openingState: asString(rawSeg.openingState) || '场次起始状态',
    turningPoint: asString(segTurnPick.value) || '场次关键转折',
    endingState: asString(rawSeg.endingState) || '场次结束状态',
    dialogueSubtexts,
    trace: {
      sourceFactIds: [...chunk.sceneIds, ...events.map((e) => e.eventId)],
      sourceId: chunkScenes[0]?.meta.sourceId || defaultSourceId,
      evidenceRefs: segEvidence,
      epistemicStatus: segEvidence.length > 0 ? 'CANDIDATE_INFERENCE' : 'UNKNOWN',
      authorityLevel: 'P5_EVIDENCED_AI_INFERENCE',
      scope: { level: 'scene', scopeId: chunk.sceneIds[0] || chunk.chunkId, sceneId: chunk.sceneIds[0] },
      version: envelope.envelopeVersion,
      confidence: clampConfidence(rawSeg.confidence, 0.78),
    },
  };

  const validEventIds = new Set(events.map((e) => e.eventId));
  const knowledgeStates = sanitizeKnowledgeStates({
    rawKnowledge: parsed.knowledgeStates,
    defaultSceneId: chunk.sceneIds[0] || 'WORK',
    idPrefix: `KS_${chunk.chunkIndex}`,
    envelope,
    scopedEntities,
    validEventIds,
    defaultSourceId,
    fallbackEvidence: segEvidence,
    diag,
  });

  const emotionTriggers = sanitizeEmotionTriggers({
    rawTriggers: parsed.emotionTriggers,
    chunkIndex: chunk.chunkIndex,
    chunkSceneIds: chunk.sceneIds,
    events,
    envelope,
    scopedEntities,
    defaultSourceId,
    segEvidence,
    diag,
  });

  const localUnknowns = sanitizeUnknownEntries(
    parsed.localUnknowns,
    `UNK_L2_${chunk.chunkIndex}`,
    {
      level: 'scene',
      scopeId: chunk.sceneIds[0] || 'WORK',
      ...(chunk.sceneIds[0] && chunk.sceneIds[0] !== 'WORK' ? { sceneId: chunk.sceneIds[0] } : {}),
    },
    diag,
  );

  const localAmbiguities = [
    ...sanitizeAmbiguityEntries(
      parsed.localAmbiguities,
      `AMB_L2_${chunk.chunkIndex}`,
      chunk.sceneIds,
      '局部剧情存在歧义，待确认',
      '缺少充分证据',
      diag,
    ),
    ...sceneBindingAmbiguities,
  ];

  const globalImpactDetected =
    parsed.globalImpactDetected === true ||
    (typeof parsed.globalImpactDetected === 'string' && parsed.globalImpactDetected.trim().length > 0 && parsed.globalImpactDetected.toLowerCase() !== 'false');

  const payload: LocalChunkCachedPayload = {
    chunkIndex: chunk.chunkIndex,
    chunkId: chunk.chunkId,
    sceneIds: chunk.sceneIds,
    scopeDigest,
    modelEngine: resp.engine,
    processedAt: new Date().toISOString(),
    rollingSummary: asString(parsed.rollingSummary) || `${segment.title}：${segment.endingState}`,
    globalImpactDetected,
    events,
    segment,
    knowledgeStates,
    emotionTriggers,
    localUnknowns,
    localAmbiguities,
    parseDiagnostics: diag.finalize(),
    rawResponseArtifact,
    modelExecution: buildStageModelExecutionRecord('LOCAL_CHUNK', resp, chunk.chunkIndex),
  };

  const artifactPath = persistStoryChunkCache(activeRoot, workKey, chunk.chunkIndex, scopeDigest, payload);
  return { payload, reusedFromCache: false, artifactPath };
}

// ---- Layer 3：跨场景关系、演变与反转推理 ------------------------------------

const KNOWN_L3_TOP_KEYS = new Set([
  'eventRelations',
  'relationshipEvolution',
  'knowledgeStates',
  'plotTwists',
  'unknowns',
  'ambiguities',
]);

const KNOWN_EVENT_REL_KEYS = new Set([
  'relationId',
  'sourceEventId',
  'fromEventId',
  'targetEventId',
  'toEventId',
  'relationType',
  'rationale',
  'description',
  'explanation',
  'reasoning',
  'evidence',
  'evidenceRefs',
  'isTemporalOnly',
  'isFormalRelation',
  'fromSceneId',
  'toSceneId',
  'sceneIds',
  'epistemicStatus',
  'confidence',
]);

const KNOWN_REL_EVO_KEYS = new Set([
  'evolutionId',
  'relationId',
  'baseRelationId',
  'fromRef',
  'toRef',
  'entities',
  'isFormalRelation',
  'stageSceneId',
  'turningSceneId',
  'triggerEventId',
  'beforeState',
  'initialState',
  'previousState',
  'initialRelationType',
  'afterState',
  'currentState',
  'evolvedState',
  'evolution',
  'changeType',
  'trajectory',
  'evolutionSteps',
  'stageChanges',
  'tensionLevel',
  'impactOnSubsequentPlot',
  'plotImpact',
  'narrativeImpact',
  'description',
  'explanation',
  'epistemicStatus',
  'confidence',
]);

const KNOWN_PLOT_TWIST_KEYS = new Set([
  'itemId',
  'twistId',
  'kind',
  'type',
  'twistType',
  'sceneId',
  'revealedAtScene',
  'triggerEventId',
  'relatedEventIds',
  'summary',
  'description',
  'priorExpectation',
  'newTruth',
  'affectedCharacterRefs',
  'foreshadowing',
  'foreshadowingRefs',
  'epistemicStatus',
  'confidence',
]);

function mapTwistKind(raw: string): PlotTwistOrRevelation['kind'] {
  const upper = raw.trim().toUpperCase();
  if (upper === 'TWIST' || upper === 'REVELATION' || upper === 'FORESHADOW_PAYOFF' || upper === 'SUSPENSE_HOLD') {
    return upper;
  }
  if (/FORESHADOW/.test(upper)) return 'FORESHADOW_PAYOFF';
  if (/SUSPENSE|HIDDEN|CLIFFHANGER/.test(upper)) return 'SUSPENSE_HOLD';
  if (/REVERSAL|BETRAYAL|TWIST|FLIP/.test(upper)) return 'TWIST';
  return 'REVELATION';
}

function extractTwistContrastFromSummary(summary: string): { priorExpectation: string; newTruth: string } {
  const clean = summary.trim();
  if (!clean) return { priorExpectation: 'UNKNOWN', newTruth: 'UNKNOWN' };

  const notBut = clean.match(/^(.{2,80}?)(?:并非|不是)(.{2,80}?)[，,；;]\s*(?:而是|实为|只是|实则)(.+)$/);
  if (notBut) {
    return {
      priorExpectation: `${notBut[1]}${notBut[2]}`.trim(),
      newTruth: notBut[3].trim(),
    };
  }
  const surfaceTruth = clean.match(/^表面(.{2,80}?)(?:被发现|实为|实则|竟是)(.+)$/);
  if (surfaceTruth) {
    return {
      priorExpectation: `表面${surfaceTruth[1]}`.trim(),
      newTruth: surfaceTruth[2].trim(),
    };
  }
  return { priorExpectation: 'UNKNOWN', newTruth: 'UNKNOWN' };
}

async function runLayer3CrossScene(params: {
  envelope: UnifiedStoryFactsEnvelope;
  chunkOutputs: LocalChunkCachedPayload[];
  scopedEntities: ScopedEntitySeed[];
  protectedDecisions: Array<{ key: string; authorityLevel: AuthorityLevel; value: unknown; description: string }>;
  activeRoot: string;
  workKey: string;
  modelInvoker: WholeStoryModelInvoker;
  fallbackEvidence: EvidenceRef[];
}): Promise<CrossSceneReasoningOutput> {
  const {
    envelope,
    chunkOutputs,
    scopedEntities,
    protectedDecisions,
    activeRoot,
    workKey,
    modelInvoker,
    fallbackEvidence,
  } = params;

  const allEvents = chunkOutputs.flatMap((c) => c.events);
  const eventById = new Map(allEvents.map((e) => [e.eventId, e]));
  const sceneById = new Map(envelope.scenes.map((s) => [s.sceneId, s]));
  const visualOrCandidateIds = new Set([
    ...envelope.visualCharacterInstances.map((v) => v.visualInstanceId),
    ...envelope.characterIdentityCandidates.map((c) => c.candidateId),
  ]);
  const defaultSourceId = envelope.sourceSummary.sources[0]?.sourceId || envelope.envelopeId;
  const isPureReverse =
    envelope.sourceSummary.primaryInputKind === 'reverse_video' &&
    !envelope.sourceSummary.sources.some((s) => s.sourceType === 'reverse_plot_understanding');

  const reqPayload: Record<string, unknown> = {
    primaryInputKind: envelope.sourceSummary.primaryInputKind,
    chunks: chunkOutputs.map((c) => ({
      chunkIndex: c.chunkIndex,
      sceneIds: c.sceneIds,
      rollingSummary: c.rollingSummary,
      events: c.events.map((e) => ({
        eventId: e.eventId,
        sceneId: e.sceneId,
        whatHappened: e.whatHappened,
        participants: e.participants,
        directCause: e.directCause.summary,
        dramaticTags: e.dramaticTags,
      })),
      dialogueSubtexts: c.segment.dialogueSubtexts.map((d) => ({
        dialogueId: d.dialogueId,
        sceneId: d.sceneId,
        speakerRef: d.speakerRef,
        literalText: d.literalText,
        trueIntent: d.trueIntent,
        deceptionOrConcealmentType: d.deceptionOrConcealmentType,
      })),
    })),
    scopedEntities: scopedEntities.map((e) => ({
      entityRef: e.entityRef,
      entityKind: e.entityKind,
      displayName: e.displayName,
      sceneScopedIdentityKey: e.sceneScopedIdentityKey,
      roleHint: e.roleHint ?? null,
    })),
    characterRelations: envelope.characterRelations,
    conflicts: envelope.conflicts,
    unknowns: envelope.unknowns,
    protectedUserConfirmations: protectedDecisions,
  };

  const systemInstruction = [
    '你是 AIstudio 专业影视导演剧情理解引擎（S1 · Layer 3 跨场因果与人物关系演变推理）。',
    '请综合所有分片，推断事件关系（严格区分 BEFORE 时间先后 与 CAUSES/ENABLES/REVEALS/CONTRADICTS/ESCALATES/RESOLVES/FORESHADOWS/PAYS_OFF）、人物关系跨场变化及对后续剧情的影响、跨场信息差、反转与伏笔回收。',
    '【铁律】',
    '1. 绝不把镜头或事件的时间先后（BEFORE）直接推断为因果关系（CAUSES）；缺乏直接因果证据（特别是纯反推视频输入且无明确剧情因果证据）时必须标 BEFORE 且 isTemporalOnly=true；',
    '2. 涉及 VISUAL_INSTANCE / IDENTITY_CANDIDATE 的关系必须标记 isFormalRelation=false；',
    '3. plotTwists 必须准确填写 triggerEventId（引用 events 中的真实 eventId）；若无法唯一确定触发事件请填 null，禁止胡乱绑定到最后一个事件；',
    '4. 严格区分 unknowns 与 CORE ambiguities：剧情刻意留白、幕后人物未知、未揭示伏笔、结尾悬念及不影响当前理解的未知动机必须登记在 unknowns；只有双源冲突、互斥关键角色身份、与用户确认冲突或必须用户二选一拍板的未决分支才允许进入 CORE ambiguities；',
    '5. 严格输出纯 JSON 对象，所有顶层键和嵌套字段名必须与下方规范 Schema 完全一致。',
    '',
    buildS1StageSchemaPromptBlock('CROSS_SCENE'),
  ].join('\n');

  const prompt = `请综合全片 ${chunkOutputs.length} 个分片执行跨场景推理：\n${JSON.stringify(reqPayload, null, 2)}`;

  let resp: WholeStoryModelResponse;
  try {
    resp = await modelInvoker({
      stage: 'CROSS_SCENE',
      activeRoot,
      workId: envelope.identity.workId,
      systemInstruction,
      prompt,
      jsonMode: true,
      payload: reqPayload,
    });
  } catch (err) {
    throw wrapStageInvocationError(
      `S1 Layer3 跨场推理模型调用失败：${err instanceof Error ? err.message : String(err)}`,
      err,
      'CROSS_SCENE',
    );
  }

  const rawResponseArtifact = persistStoryRawModelResponse(
    activeRoot,
    workKey,
    envelope.identity.runId,
    'CROSS_SCENE',
    resp.engine,
    resp.text,
  );

  const parsed = parseLooseJson<Record<string, unknown>>(resp.text);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('S1 Layer3 跨场推理模型输出无法解析为有效 JSON（拒绝伪造结果）');
  }

  const diag = new ParseDiagnosticCollector('CROSS_SCENE', resp.engine, undefined, rawResponseArtifact.artifactPath);
  diag.auditObjectKeys(parsed, 'L3', KNOWN_L3_TOP_KEYS);

  const unknowns: StoryUnknownEntry[] = sanitizeUnknownEntries(
    parsed.unknowns,
    'UNK_L3',
    { level: 'work', scopeId: 'WORK' },
    diag,
  );
  const unknownIdSet = new Set(unknowns.map((u) => u.unknownId));

  // 1) 事件关系：规范字段 + 历史别名兼容 + 防伪因果护栏 + 三元组去重（BUG-1 + BUG-3.3 + BUG-6）
  const rawRels = Array.isArray(parsed.eventRelations)
    ? (parsed.eventRelations as Array<Record<string, unknown>>)
    : [];
  diag.rawSignals.rawEventRelationCount = rawRels.length;

  const eventRelations: UnderstoodEventRelation[] = [];
  const relationByTriple = new Map<string, UnderstoodEventRelation>();
  const causalDowngradeAudits: CausalDowngradeAuditRecord[] = [];
  const CAUSAL_ASSERTION_IN_RATIONALE_RE = /(直接导致|从而导致|因此导致|致使|直接触发了|促成了?.*交付|通过.*布置.*导致)/;

  for (let i = 0; i < rawRels.length; i += 1) {
    const r = rawRels[i];
    if (!r || typeof r !== 'object') continue;
    const itemPath = `eventRelations[${i}]`;
    diag.auditObjectKeys(r, itemPath, KNOWN_EVENT_REL_KEYS);

    const srcPick = diag.pick(r, itemPath, 'sourceEventId', ['fromEventId']);
    const tgtPick = diag.pick(r, itemPath, 'targetEventId', ['toEventId']);
    const sourceEventId = asString(srcPick.value);
    const targetEventId = asString(tgtPick.value);
    if (!sourceEventId || !targetEventId || sourceEventId === targetEventId) continue;
    if (!eventById.has(sourceEventId) || !eventById.has(targetEventId)) continue;

    const srcEv = eventById.get(sourceEventId)!;
    const tgtEv = eventById.get(targetEventId)!;
    const rawRelType = asString(r.relationType).toUpperCase();
    const originalRelType: StoryEventRelationType = VALID_RELATION_TYPES.has(rawRelType as StoryEventRelationType)
      ? (rawRelType as StoryEventRelationType)
      : 'BEFORE';
    let relType: StoryEventRelationType = originalRelType;
    let isTemporalOnly = r.isTemporalOnly === true || relType === 'BEFORE';

    const rationalePick = diag.pick(r, itemPath, 'rationale', ['description', 'explanation', 'reasoning', 'evidence']);
    const rationale = asStringArray(rationalePick.value).join('；');
    const evidenceRefs = dedupeEvidenceRefs([...srcEv.trace.evidenceRefs, ...tgtEv.trace.evidenceRefs]);

    const hasObservedCausalFact = envelope.events.some(
      (ev) => ev.eventId === sourceEventId && ev.causalRelations.some((cr) => cr.targetEventId === targetEventId),
    );

    const originalEpistemic: EpistemicStatus = asEpistemic(r.epistemicStatus, 'CANDIDATE_INFERENCE');
    const relationId = asString(r.relationId) || `EREL_${String(eventRelations.length + 1).padStart(2, '0')}`;

    // 铁律护栏（BUG-3.3 + NEW-P1-3A）：
    // 1. 禁止把纯时间先后、无证据理由、或纯反推视频无因果实证的关系标成 CAUSES；
    // 2. 降级为 BEFORE 后，不得在 rationale 中继续保留未证实因果断言，也不得用 FACT 标识该降级因果边；
    // 3. 即使模型直接输出 BEFORE，在纯反推无因果实证下若 rationale 夹带未证实因果断言，同样剥离并留存审计。
    const looksTemporalOnly =
      isTemporalOnly ||
      !rationale ||
      evidenceRefs.length === 0 ||
      (/先后|紧接着|随后出现|时间顺序/.test(rationale) && !/因为|导致|促使|触发|为了|由于/.test(rationale));
    const shouldDowngradeCausal =
      (relType === 'CAUSES' && (looksTemporalOnly || (isPureReverse && !hasObservedCausalFact))) ||
      (relType === 'BEFORE' && isPureReverse && !hasObservedCausalFact && CAUSAL_ASSERTION_IN_RATIONALE_RE.test(rationale));

    let causalDowngradeAudit: CausalDowngradeAuditRecord | undefined;
    let finalRationale = rationale || (relType === 'BEFORE' ? '时间轴先后发生' : '基于跨场证据推断');
    let epistemicStatus: EpistemicStatus =
      relType === 'BEFORE' ? 'FACT' : originalEpistemic;

    if (shouldDowngradeCausal) {
      relType = 'BEFORE';
      isTemporalOnly = true;
      const guardId = `UNK_CAUSAL_GUARD_${sourceEventId}_${targetEventId}`;
      const downgradeReason =
        isPureReverse && !hasObservedCausalFact
          ? `纯反推视频输入下，事件 ${sourceEventId} 与 ${targetEventId} 缺少独立剧情因果实证，已降级保持为时间先后（BEFORE）并移除未证实因果断言`
          : `事件 ${sourceEventId} 与 ${targetEventId} 缺少独立因果证据，已降级保持为时间先后（BEFORE）并移除未证实因果断言`;
      const sanitizedTemporalRationale = `时间轴先后顺序（${sourceEventId} 先于 ${targetEventId}；原因果推断缺乏独立证据已移除，详见审计 ${guardId}）`;

      causalDowngradeAudit = {
        auditId: `CAUDIT_${sourceEventId}_${targetEventId}`,
        relationId,
        sourceEventId,
        targetEventId,
        originalRelationType: originalRelType,
        downgradedRelationType: 'BEFORE',
        originalEpistemicStatus: originalEpistemic,
        downgradedEpistemicStatus: 'UNKNOWN',
        originalRationale: rationale,
        sanitizedRationale: sanitizedTemporalRationale,
        reason: downgradeReason,
        unknownId: guardId,
      };
      causalDowngradeAudits.push(causalDowngradeAudit);

      finalRationale = sanitizedTemporalRationale;
      // NEW-P1-3A：降级后的边严禁继续用 FACT 表达该因果关系
      epistemicStatus = 'UNKNOWN';

      if (!unknownIdSet.has(guardId)) {
        unknownIdSet.add(guardId);
        unknowns.push({
          unknownId: guardId,
          category: 'plot_causality',
          description: `${downgradeReason}（原模型措辞已归档至 causalDowngradeAudit：${rationale.slice(0, 120)}）`,
          missingEvidence: ['causal_evidence'],
          scope: { level: 'event', scopeId: targetEventId },
          epistemicStatus: 'UNKNOWN',
        });
      }
    }

    const finalEvidenceRefs = evidenceRefs.length > 0 ? evidenceRefs : fallbackEvidence.slice(0, 2);

    // BUG-3.3 & BUG-6 & NEW-P1-3A：按 (sourceEventId, targetEventId, relationType) 三元组精准去重，
    // 合并降级边时严禁将未证实的原始因果措辞回填到 existing.rationale
    const tripleKey = `${sourceEventId}::${targetEventId}::${relType}`;
    const existing = relationByTriple.get(tripleKey);
    if (existing) {
      existing.trace.evidenceRefs = dedupeEvidenceRefs([...existing.trace.evidenceRefs, ...finalEvidenceRefs]);
      if (causalDowngradeAudit) {
        existing.causalDowngradeAudit = causalDowngradeAudit;
        existing.isTemporalOnly = true;
        if (CAUSAL_ASSERTION_IN_RATIONALE_RE.test(existing.rationale)) {
          existing.rationale = causalDowngradeAudit.sanitizedRationale;
        }
        existing.trace.epistemicStatus = 'UNKNOWN';
      }
      continue;
    }

    const relNode: UnderstoodEventRelation = {
      relationId,
      sourceEventId,
      targetEventId,
      relationType: relType,
      rationale: finalRationale,
      isTemporalOnly,
      ...(causalDowngradeAudit ? { causalDowngradeAudit } : {}),
      trace: {
        sourceFactIds: [sourceEventId, targetEventId],
        sourceId: srcEv.trace.sourceId || defaultSourceId,
        evidenceRefs: finalEvidenceRefs,
        epistemicStatus,
        authorityLevel:
          relType === 'BEFORE' && !causalDowngradeAudit ? srcEv.trace.authorityLevel : 'P5_EVIDENCED_AI_INFERENCE',
        scope: { level: 'event', scopeId: `${sourceEventId}->${targetEventId}` },
        version: envelope.envelopeVersion,
        confidence: clampConfidence(
          r.confidence,
          causalDowngradeAudit ? 0.5 : relType === 'BEFORE' ? 0.95 : 0.75,
        ),
      },
    };
    relationByTriple.set(tripleKey, relNode);
    eventRelations.push(relNode);
  }

  // 2) 人物关系演变：兼容 initialState/trajectory[]/plotImpact/entities[]
  const rawRelEvos = Array.isArray(parsed.relationshipEvolution)
    ? (parsed.relationshipEvolution as Array<Record<string, unknown>>)
    : [];
  diag.rawSignals.rawRelationshipEvolutionCount = rawRelEvos.length;

  const relationshipEvolution: RelationshipEvolutionNode[] = rawRelEvos.map((re, idx) => {
    const itemPath = `relationshipEvolution[${idx}]`;
    diag.auditObjectKeys(re, itemPath, KNOWN_REL_EVO_KEYS);

    const entitiesArr = Array.isArray(re.entities) ? asStringArray(re.entities) : [];
    const trajPick = diag.pick(re, itemPath, 'trajectory', ['evolutionSteps', 'stageChanges']);
    const trajArr = Array.isArray(trajPick.value)
      ? (trajPick.value as Array<Record<string, unknown>>).filter((x) => x && typeof x === 'object')
      : [];

    // 从 stageSceneId / turningSceneId / trajectory 末节点提取真实转折场次
    const stagePick = diag.pick(re, itemPath, 'stageSceneId', ['turningSceneId']);
    let stageSceneId = asString(stagePick.value);
    if (!stageSceneId || !sceneById.has(stageSceneId)) {
      const trajScene = [...trajArr]
        .reverse()
        .map((step) => asString(step.sceneId))
        .find((sid) => sid && sceneById.has(sid));
      if (trajScene) {
        stageSceneId = trajScene;
        diag.recordAliasEvent({
          path: itemPath,
          canonicalField: 'stageSceneId',
          sourceField: 'trajectory[].sceneId',
        });
      }
    }
    if (!stageSceneId) stageSceneId = envelope.scenes[0]?.sceneId || 'WORK';

    let fromRaw = asString(re.fromRef);
    let toRaw = asString(re.toRef);
    if ((!fromRaw || !toRaw) && entitiesArr.length >= 2) {
      if (!fromRaw) fromRaw = entitiesArr[0];
      if (!toRaw) toRaw = entitiesArr[1];
      diag.recordAliasEvent({
        path: itemPath,
        canonicalField: 'fromRef/toRef',
        sourceField: 'entities[]',
      });
    }
    const fromRef = fromRaw ? resolveEntityRef(fromRaw, scopedEntities, stageSceneId) : 'UNKNOWN';
    const toRef = toRaw ? resolveEntityRef(toRaw, scopedEntities, stageSceneId) : 'UNKNOWN';
    const involvesVisual = visualOrCandidateIds.has(fromRef) || visualOrCandidateIds.has(toRef);
    const sc = sceneById.get(stageSceneId);

    const beforePick = diag.pick(re, itemPath, 'beforeState', ['initialState', 'previousState', 'initialRelationType']);
    const afterPick = diag.pick(re, itemPath, 'afterState', ['currentState', 'evolvedState', 'evolution', 'changeType']);
    const impactPick = diag.pick(re, itemPath, 'impactOnSubsequentPlot', [
      'plotImpact',
      'narrativeImpact',
      'description',
      'explanation',
    ]);

    let beforeState = asString(beforePick.value);
    let afterState = asString(afterPick.value);
    if (!afterState && trajArr.length > 0) {
      const formattedSteps = trajArr
        .map((st) => {
          const sid = asString(st.sceneId);
          const stateText = asString(st.state) || asString(st.status) || asString(st.change);
          return sid && stateText ? `${sid}:${stateText}` : stateText;
        })
        .filter(Boolean);
      if (formattedSteps.length > 0) {
        afterState = formattedSteps.join(' → ');
        diag.recordAliasEvent({
          path: itemPath,
          canonicalField: 'afterState',
          sourceField: 'trajectory[].state',
        });
      }
    }
    if (!beforeState && trajArr.length > 1) {
      const firstState = asString(trajArr[0].state) || asString(trajArr[0].status);
      if (firstState) beforeState = firstState;
    }
    if (!beforeState) diag.recordPlaceholder();
    if (!afterState) diag.recordPlaceholder();

    const impactText = asString(impactPick.value) || '待后续剧情进一步揭示';
    const tensionLevel = mapTensionLevel(asString(re.tensionLevel) || `${afterState} ${impactText}`);
    const trigEvId = asString(re.triggerEventId);

    return {
      evolutionId: asString(re.evolutionId) || asString(re.relationId) || `REVO_${String(idx + 1).padStart(2, '0')}`,
      fromRef,
      toRef,
      isFormalRelation: involvesVisual ? false : re.isFormalRelation !== false,
      stageSceneId,
      ...(trigEvId && eventById.has(trigEvId) ? { triggerEventId: trigEvId } : {}),
      beforeState: beforeState || 'UNKNOWN',
      afterState: afterState || 'UNKNOWN',
      tensionLevel,
      impactOnSubsequentPlot: impactText,
      trace: {
        sourceFactIds: [stageSceneId, fromRef, toRef],
        sourceId: sc?.meta.sourceId || defaultSourceId,
        evidenceRefs: dedupeEvidenceRefs(sc?.meta.evidenceRefs ?? fallbackEvidence.slice(0, 3)),
        epistemicStatus: involvesVisual ? 'CANDIDATE_INFERENCE' : asEpistemic(re.epistemicStatus, 'CANDIDATE_INFERENCE'),
        authorityLevel: 'P5_EVIDENCED_AI_INFERENCE',
        scope: { level: 'character', scopeId: `${fromRef}->${toRef}`, ...(sc ? { sceneId: sc.sceneId } : {}) },
        version: envelope.envelopeVersion,
        confidence: clampConfidence(re.confidence, involvesVisual ? 0.5 : 0.78),
      },
    };
  });

  // 3) 跨场补充信息状态：复用统一 sanitizeKnowledgeStates
  const knowledgeStates = sanitizeKnowledgeStates({
    rawKnowledge: parsed.knowledgeStates,
    defaultSceneId: envelope.scenes[0]?.sceneId || 'WORK',
    idPrefix: 'KS_L3',
    envelope,
    scopedEntities,
    validEventIds: new Set(eventById.keys()),
    defaultSourceId,
    fallbackEvidence,
    diag,
  });

  // 4) 反转与伏笔：BUG-1 字段兼容 + BUG-3.2 严格 triggerEventId 绑定（严禁默认绑到最后一个事件）
  const rawTwists = Array.isArray(parsed.plotTwists)
    ? (parsed.plotTwists as Array<Record<string, unknown>>)
    : [];
  diag.rawSignals.rawPlotTwistCount = rawTwists.length;

  const twistBindingAmbiguities: StoryAmbiguityEntry[] = [];
  const plotTwists: PlotTwistOrRevelation[] = rawTwists.map((t, idx) => {
    const itemPath = `plotTwists[${idx}]`;
    diag.auditObjectKeys(t, itemPath, KNOWN_PLOT_TWIST_KEYS);

    const idPick = diag.pick(t, itemPath, 'itemId', ['twistId']);
    const itemId = asString(idPick.value) || `TWIST_${String(idx + 1).padStart(2, '0')}`;
    const kindPick = diag.pick(t, itemPath, 'kind', ['type', 'twistType']);
    const kind = mapTwistKind(asString(kindPick.value));

    const summaryPick = diag.pick(t, itemPath, 'summary', ['description']);
    const summary = asString(summaryPick.value) || '关键剧情揭示';
    if (!asString(summaryPick.value)) diag.recordPlaceholder();

    const rawScene = asString(t.sceneId);
    const rawRevealedScene = asString(t.revealedAtScene);
    const validScene = rawScene && sceneById.has(rawScene) ? rawScene : null;
    const validRevealedScene = rawRevealedScene && sceneById.has(rawRevealedScene) ? rawRevealedScene : null;
    const candidateSceneId = validScene ?? validRevealedScene;
    if (!validScene && validRevealedScene) {
      diag.recordAliasEvent({
        path: itemPath,
        canonicalField: 'sceneId',
        sourceField: 'revealedAtScene',
      });
    }

    // 严格 triggerEventId 解析顺序（BUG-3.2）：
    // (1) 模型显式给出且存在于 eventById
    // (2) 未给出时，仅在 sceneId / revealedAtScene 内唯一候选事件时绑定
    // (3) 0 个或多个候选时禁止默认最后事件，显式标 UNKNOWN 并产生 OPEN 歧义
    const rawTrig = asString(t.triggerEventId);
    let triggerEventId: string;
    if (rawTrig && eventById.has(rawTrig)) {
      triggerEventId = rawTrig;
    } else {
      const byScene = validScene ? allEvents.filter((e) => e.sceneId === validScene) : [];
      const byRevealed = validRevealedScene ? allEvents.filter((e) => e.sceneId === validRevealedScene) : [];
      if (byScene.length === 1) {
        triggerEventId = byScene[0].eventId;
      } else if (byScene.length === 0 && byRevealed.length === 1) {
        triggerEventId = byRevealed[0].eventId;
      } else {
        triggerEventId = 'UNKNOWN';
        const candidateList = byScene.length > 1 ? byScene : byRevealed;
        twistBindingAmbiguities.push({
          ambiguityId: `AMB_TWIST_TRIGGER_${itemId}`,
          severity: 'CORE',
          question: `反转/伏笔 ${itemId} 缺少可唯一绑定的触发事件（triggerEventId）`,
          reason:
            candidateList.length > 1
              ? `模型未提供有效 triggerEventId，且场次 ${candidateSceneId ?? 'UNKNOWN'} 内存在 ${candidateList.length} 个候选事件（${candidateList.map((e) => e.eventId).join('、')}），已保持 UNKNOWN 避免误绑`
              : `模型未提供有效 triggerEventId，且场次 ${candidateSceneId ?? 'UNKNOWN'} 无唯一可绑定事件，已保持 UNKNOWN 避免默认误绑到末尾事件`,
          affectedScopes: candidateSceneId ? [candidateSceneId, itemId] : ['WORK', itemId],
          status: 'OPEN',
          requiresUserConfirmation: true,
        });
      }
    }

    const trigEv = triggerEventId !== 'UNKNOWN' ? eventById.get(triggerEventId) : undefined;
    const finalSceneId = candidateSceneId ?? trigEv?.sceneId ?? null;
    const matchedScene = finalSceneId ? sceneById.get(finalSceneId) : undefined;

    const contrast = extractTwistContrastFromSummary(summary);
    const priorExpectation = asString(t.priorExpectation) || contrast.priorExpectation;
    const newTruth = asString(t.newTruth) || contrast.newTruth;

    const affectedRefs = asStringArray(t.affectedCharacterRefs).map((ref) =>
      resolveEntityRef(ref, scopedEntities, finalSceneId || 'WORK'),
    );

    const traceEvidence = dedupeEvidenceRefs(
      trigEv?.trace.evidenceRefs ?? matchedScene?.meta.evidenceRefs ?? fallbackEvidence.slice(0, 3),
    );

    return {
      itemId,
      kind,
      sceneId: finalSceneId,
      triggerEventId,
      summary,
      priorExpectation,
      newTruth,
      affectedCharacterRefs: affectedRefs,
      trace: {
        sourceFactIds: [
          ...(triggerEventId !== 'UNKNOWN' ? [triggerEventId] : []),
          ...(finalSceneId ? [finalSceneId] : []),
        ],
        sourceId: trigEv?.trace.sourceId || matchedScene?.meta.sourceId || defaultSourceId,
        evidenceRefs: traceEvidence,
        epistemicStatus: triggerEventId === 'UNKNOWN' ? 'UNKNOWN' : asEpistemic(t.epistemicStatus, 'CANDIDATE_INFERENCE'),
        authorityLevel: 'P5_EVIDENCED_AI_INFERENCE',
        scope: {
          level: triggerEventId !== 'UNKNOWN' ? 'event' : finalSceneId ? 'scene' : 'work',
          scopeId: triggerEventId !== 'UNKNOWN' ? triggerEventId : finalSceneId || 'WORK',
          ...(finalSceneId ? { sceneId: finalSceneId } : {}),
        },
        version: envelope.envelopeVersion,
        confidence: clampConfidence(t.confidence, triggerEventId === 'UNKNOWN' ? 0.55 : 0.78),
      },
    };
  });

  const ambiguities: StoryAmbiguityEntry[] = [
    ...sanitizeAmbiguityEntries(
      parsed.ambiguities,
      'AMB_L3',
      ['WORK'],
      '跨场剧情逻辑存在歧义',
      '跨场证据不完整',
      diag,
    ),
    ...twistBindingAmbiguities,
  ];

  return {
    eventRelations,
    relationshipEvolution,
    knowledgeStates,
    plotTwists,
    unknowns,
    ambiguities,
    causalDowngradeAudits,
    modelEngine: resp.engine,
    parseDiagnostics: diag.finalize(),
    rawResponseArtifact,
    modelExecution: buildStageModelExecutionRecord('CROSS_SCENE', resp),
  };
}

// ---- Layer 4：全局故事综合 --------------------------------------------------

const KNOWN_L4_TOP_KEYS = new Set(['overview', 'arcs', 'characterProfiles', 'unknowns', 'ambiguities']);

const KNOWN_OVERVIEW_KEYS = new Set([
  'logline',
  'backgroundAndSetting',
  'settingBackground',
  'backgroundSetting',
  'setting',
  'background',
  'corePremise',
  'premise',
  'narrativeFunction',
  'mainPlotline',
  'mainPlot',
  'mainLine',
  'subPlotlines',
  'subPlots',
  'subplots',
  'dramaticStructure',
  'narrativeStructure',
  'narrativeFlow',
  'structure',
  'episodeContinuity',
  'episodeTransition',
  'episodeTransitions',
  'sceneFunctions',
  'sceneNarrativeRoles',
  'sceneRoles',
  'workDisplayName',
  'projectDisplayName',
  'epistemicStatus',
  'confidence',
]);

const KNOWN_ARC_KEYS = new Set([
  'arcId',
  'arcType',
  'category',
  'title',
  'summary',
  'description',
  'protagonistRefs',
  'involvedEntityRefs',
  'goalEvolution',
  'stages',
  'progression',
  'narrativeArc',
  'turningEventIds',
  'sceneIds',
  'outcome',
  'endState',
  'status',
  'currentStatus',
  'epistemicNote',
  'epistemicStatus',
  'confidence',
]);

const KNOWN_PROFILE_KEYS = new Set([
  'entityRef',
  'entityKind',
  'displayName',
  'sceneScopedIdentityKey',
  'roleHint',
  'sceneIds',
  'keyScenes',
  'currentGoal',
  'goal',
  'target',
  'goals',
  'goalsAndEvolution',
  'goalsAndChanges',
  'goalEvolution',
  'goalChanges',
  'coreConflicts',
  'coreConflict',
  'conflicts',
  'trueAttitudes',
  'attitudes',
  'attitude',
  'surfaceAttitude',
  'trueAttitude',
  'innerAttitude',
  'motives',
  'motivation',
  'epistemicNotes',
  'epistemicStatus',
  'confidence',
]);

function flattenValueToText(val: unknown): string {
  if (typeof val === 'string') return val.trim();
  if (Array.isArray(val)) {
    return val
      .map((item) => flattenValueToText(item))
      .filter(Boolean)
      .join('；');
  }
  if (val && typeof val === 'object') {
    const rec = val as Record<string, unknown>;
    const title = asString(rec.title);
    const summary = asString(rec.summary) || asString(rec.description);
    if (title && summary) return `${title}：${summary}`;
    return Object.entries(rec)
      .map(([k, v]) => {
        const txt = flattenValueToText(v);
        return txt ? `${k}: ${txt}` : '';
      })
      .filter(Boolean)
      .join('；');
  }
  return '';
}

function mapArcType(raw: string): StoryArc['arcType'] {
  const upper = raw.trim().toUpperCase();
  if (upper === 'MAIN' || upper === 'SUBPLOT' || upper === 'CHARACTER') return upper;
  if (/SUB|RELATION|CLUE|SIDE|SECONDARY/.test(upper)) return 'SUBPLOT';
  if (/CHAR|PROTAGONIST|PERSON/.test(upper)) return 'CHARACTER';
  return 'MAIN';
}

async function runLayer4GlobalSynthesis(params: {
  envelope: UnifiedStoryFactsEnvelope;
  chunkOutputs: LocalChunkCachedPayload[];
  crossScene: CrossSceneReasoningOutput;
  scopedEntities: ScopedEntitySeed[];
  protectedDecisions: Array<{ key: string; authorityLevel: AuthorityLevel; value: unknown; description: string }>;
  activeRoot: string;
  workKey: string;
  modelInvoker: WholeStoryModelInvoker;
  fallbackEvidence: EvidenceRef[];
}): Promise<GlobalSynthesisOutput> {
  const {
    envelope,
    chunkOutputs,
    crossScene,
    scopedEntities,
    protectedDecisions,
    activeRoot,
    workKey,
    modelInvoker,
    fallbackEvidence,
  } = params;

  const defaultSourceId = envelope.sourceSummary.sources[0]?.sourceId || envelope.envelopeId;
  const visualIds = new Set(envelope.visualCharacterInstances.map((v) => v.visualInstanceId));
  const candidateIds = new Set(envelope.characterIdentityCandidates.map((c) => c.candidateId));

  const reqPayload: Record<string, unknown> = {
    workDisplayName: envelope.identity.workDisplayName,
    projectDisplayName: envelope.identity.projectDisplayName,
    primaryInputKind: envelope.sourceSummary.primaryInputKind,
    totalScenes: envelope.scenes.length,
    totalChunks: chunkOutputs.length,
    scenes: envelope.scenes.map((s) => ({
      sceneId: s.sceneId,
      sceneIndex: s.sceneIndex,
      title: s.title,
      location: s.location,
      timeOfDay: s.timeOfDay,
    })),
    chunkSummaries: chunkOutputs.map((c) => ({
      chunkIndex: c.chunkIndex,
      sceneIds: c.sceneIds,
      rollingSummary: c.rollingSummary,
      narrativeFunction: c.segment.narrativeFunction,
      eventCount: c.events.length,
    })),
    eventRelations: crossScene.eventRelations.map((r) => ({
      sourceEventId: r.sourceEventId,
      targetEventId: r.targetEventId,
      relationType: r.relationType,
      isTemporalOnly: r.isTemporalOnly,
    })),
    relationshipEvolution: crossScene.relationshipEvolution.map((r) => ({
      fromRef: r.fromRef,
      toRef: r.toRef,
      beforeState: r.beforeState,
      afterState: r.afterState,
      impactOnSubsequentPlot: r.impactOnSubsequentPlot,
    })),
    plotTwists: crossScene.plotTwists.map((t) => ({
      kind: t.kind,
      summary: t.summary,
      newTruth: t.newTruth,
    })),
    scopedEntities: scopedEntities.map((e) => ({
      entityRef: e.entityRef,
      entityKind: e.entityKind,
      displayName: e.displayName,
      sceneScopedIdentityKey: e.sceneScopedIdentityKey,
      sceneIds: e.sceneIds,
      roleHint: e.roleHint ?? null,
    })),
    conflicts: envelope.conflicts,
    unknowns: envelope.unknowns,
    protectedUserConfirmations: protectedDecisions,
  };

  const systemInstruction = [
    '你是 AIstudio 专业影视导演剧情理解引擎（S1 · Layer 4 全局故事综合）。',
    '请整合全片全部场次与分片，输出全局故事总览（背景设定、主线、支线、起因/发展/冲突/高潮/结果、集间衔接、各场景叙事作用）、故事弧线与完整人物画像（目标及其变化、核心冲突、表面/真实态度、动机）。',
    '【铁律】',
    '1. 严格保留 scopedEntities 中每个实体的 entityKind 与 sceneScopedIdentityKey：禁止升级 VISUAL_INSTANCE / IDENTITY_CANDIDATE 为正式角色，禁止把不同 sceneScopedIdentityKey 的同名角色合并；',
    '2. 当 primaryInputKind=reverse_video 时，overview 的全部字段（logline / mainPlotline / dramaticStructure / subPlotlines / sceneFunctions）与 characterProfiles 严禁把未观察到的第三方职业身份（如调查人员/警察/杀手）、未证实交易或组织关系、未证实动机、未观察因果、候选身份或未核对 ASR 写成既定事实，必须逐句显式使用“疑似/推测/待核实/未知”限定；',
    '3. 严禁覆盖 protectedUserConfirmations 中的 P1/P2 用户确认；',
    '4. 剧情刻意留白、幕后人物未知、尚未揭示的伏笔、结尾悬念与暂未明说的动机保持 UNKNOWN 并登记在 unknowns，不得标为 CORE ambiguities；',
    '5. 严格输出纯 JSON 对象，所有顶层键和嵌套字段名必须与下方规范 Schema 完全一致。',
    '',
    buildS1StageSchemaPromptBlock('GLOBAL_SYNTHESIS'),
  ].join('\n');

  const prompt = `请对作品《${envelope.identity.workDisplayName}》完成全局剧情综合（覆盖全部 ${chunkOutputs.length} 个分片）：\n${JSON.stringify(reqPayload, null, 2)}`;

  let resp: WholeStoryModelResponse;
  try {
    resp = await modelInvoker({
      stage: 'GLOBAL_SYNTHESIS',
      activeRoot,
      workId: envelope.identity.workId,
      systemInstruction,
      prompt,
      jsonMode: true,
      payload: reqPayload,
    });
  } catch (err) {
    throw wrapStageInvocationError(
      `S1 Layer4 全局综合模型调用失败：${err instanceof Error ? err.message : String(err)}`,
      err,
      'GLOBAL_SYNTHESIS',
    );
  }

  const rawResponseArtifact = persistStoryRawModelResponse(
    activeRoot,
    workKey,
    envelope.identity.runId,
    'GLOBAL_SYNTHESIS',
    resp.engine,
    resp.text,
  );

  const parsed = parseLooseJson<Record<string, unknown>>(resp.text);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('S1 Layer4 全局综合模型输出无法解析为有效 JSON（拒绝伪造结果）');
  }

  const diag = new ParseDiagnosticCollector('GLOBAL_SYNTHESIS', resp.engine, undefined, rawResponseArtifact.artifactPath);
  diag.auditObjectKeys(parsed, 'L4', KNOWN_L4_TOP_KEYS);

  // 1) Overview 规范字段与别名兼容
  const rawOv = (parsed.overview && typeof parsed.overview === 'object'
    ? parsed.overview
    : {}) as Record<string, unknown>;
  diag.auditObjectKeys(rawOv, 'overview', KNOWN_OVERVIEW_KEYS);

  const bgPick = diag.pick(rawOv, 'overview', 'backgroundAndSetting', [
    'settingBackground',
    'backgroundSetting',
    'setting',
    'background',
  ]);
  const mainPlotPick = diag.pick(rawOv, 'overview', 'mainPlotline', ['mainPlot', 'mainLine']);
  const subPlotPick = diag.pick(rawOv, 'overview', 'subPlotlines', ['subPlots', 'subplots']);
  const dramaticPick = diag.pick(rawOv, 'overview', 'dramaticStructure', [
    'narrativeStructure',
    'narrativeFlow',
    'structure',
  ]);
  const contPick = diag.pick(rawOv, 'overview', 'episodeContinuity', ['episodeTransition', 'episodeTransitions']);
  const sceneFnsPick = diag.pick(rawOv, 'overview', 'sceneFunctions', ['sceneNarrativeRoles', 'sceneRoles']);

  const rawDramatic =
    dramaticPick.value && typeof dramaticPick.value === 'object' && !Array.isArray(dramaticPick.value)
      ? (dramaticPick.value as Record<string, unknown>)
      : {};
  const setupPick = diag.pick(rawDramatic, 'overview.dramaticStructure', 'setup', [
    'cause',
    'incitingIncident',
    'origin',
  ]);
  const devPick = diag.pick(rawDramatic, 'overview.dramaticStructure', 'development', ['risingAction']);
  const conflictPick = diag.pick(rawDramatic, 'overview.dramaticStructure', 'conflict', []);
  const climaxPick = diag.pick(rawDramatic, 'overview.dramaticStructure', 'climax', []);
  const resPick = diag.pick(rawDramatic, 'overview.dramaticStructure', 'resolution', ['result', 'outcome']);

  const setupText = flattenValueToText(setupPick.value) || 'UNKNOWN';
  const devText = flattenValueToText(devPick.value) || 'UNKNOWN';
  const conflictText = flattenValueToText(conflictPick.value) || 'UNKNOWN';
  const climaxText = flattenValueToText(climaxPick.value) || 'UNKNOWN';
  const resolutionText = flattenValueToText(resPick.value) || 'UNKNOWN';

  const premisePick = diag.pick(rawOv, 'overview', 'corePremise', ['premise', 'narrativeFunction']);
  let corePremise = flattenValueToText(premisePick.value);
  if (!corePremise && setupText !== 'UNKNOWN') {
    corePremise = setupText;
    diag.recordAliasEvent({
      path: 'overview',
      canonicalField: 'corePremise',
      sourceField: 'dramaticStructure.setup',
    });
  }

  // subPlotlines 兼容字符串数组与 { title, summary }[] 对象数组
  const subPlotlines: string[] = Array.isArray(subPlotPick.value)
    ? (subPlotPick.value as unknown[]).map((sp) => flattenValueToText(sp)).filter(Boolean)
    : typeof subPlotPick.value === 'string' && subPlotPick.value.trim()
      ? [subPlotPick.value.trim()]
      : [];

  // episodeContinuity 兼容字符串与对象
  let episodeContinuity: StoryOverview['episodeContinuity'];
  if (typeof contPick.value === 'string' && contPick.value.trim()) {
    const t = contPick.value.trim();
    episodeContinuity = {
      previousEpisodeLink: null,
      nextEpisodeHook: t,
      continuityNotes: [t],
    };
  } else if (contPick.value && typeof contPick.value === 'object' && !Array.isArray(contPick.value)) {
    const rawCont = contPick.value as Record<string, unknown>;
    episodeContinuity = {
      previousEpisodeLink: rawCont.previousEpisodeLink ? asString(rawCont.previousEpisodeLink) : null,
      nextEpisodeHook: rawCont.nextEpisodeHook ? asString(rawCont.nextEpisodeHook) : null,
      continuityNotes: asStringArray(rawCont.continuityNotes),
    };
  } else {
    episodeContinuity = {
      previousEpisodeLink: null,
      nextEpisodeHook: null,
      continuityNotes: [],
    };
  }

  // sceneFunctions 兼容顶层数组、对象映射 { SCN_01: '...' }，以及嵌套在 narrativeStructure.sceneFunctions
  const rawSceneFnsSource = sceneFnsPick.value ?? rawDramatic.sceneFunctions;
  if (!sceneFnsPick.value && rawDramatic.sceneFunctions) {
    diag.recordAliasEvent({
      path: 'overview',
      canonicalField: 'sceneFunctions',
      sourceField: 'narrativeStructure.sceneFunctions',
    });
  }
  const sceneFnMap = new Map<string, { narrativeRole: string; storyContribution: string }>();
  if (Array.isArray(rawSceneFnsSource)) {
    for (const item of rawSceneFnsSource) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const sid = asString(rec.sceneId);
      if (!sid) continue;
      const role = asString(rec.narrativeRole) || asString(rec.narrativeFunction);
      const contrib = asString(rec.storyContribution) || asString(rec.narrativeFunction) || asString(rec.title);
      sceneFnMap.set(sid, {
        narrativeRole: role || '叙事推进',
        storyContribution: contrib || role || '',
      });
    }
  } else if (rawSceneFnsSource && typeof rawSceneFnsSource === 'object') {
    for (const [sid, val] of Object.entries(rawSceneFnsSource as Record<string, unknown>)) {
      const txt = flattenValueToText(val);
      if (!txt) continue;
      sceneFnMap.set(sid, {
        narrativeRole: txt,
        storyContribution: txt,
      });
    }
  }

  const sceneFunctions = envelope.scenes.map((sc) => {
    const hit = sceneFnMap.get(sc.sceneId);
    return {
      sceneId: sc.sceneId,
      narrativeRole: hit?.narrativeRole || '叙事推进',
      storyContribution: hit?.storyContribution || sc.title,
      evidenceRefs: dedupeEvidenceRefs(sc.meta.evidenceRefs),
    };
  });

  const mainPlotline = flattenValueToText(mainPlotPick.value) || chunkOutputs.map((c) => c.rollingSummary).join(' → ');
  const logline =
    asString(rawOv.logline) ||
    (mainPlotline ? mainPlotline.slice(0, 100) : `《${envelope.identity.workDisplayName}》全剧剧情理解`);

  const overview: StoryOverview = {
    logline,
    backgroundAndSetting: flattenValueToText(bgPick.value) || 'UNKNOWN',
    corePremise: corePremise || 'UNKNOWN',
    mainPlotline,
    subPlotlines,
    dramaticStructure: {
      setup: setupText,
      development: devText,
      conflict: conflictText,
      climax: climaxText,
      resolution: resolutionText,
    },
    episodeContinuity,
    sceneFunctions,
    trace: {
      sourceFactIds: envelope.scenes.length > 0 ? envelope.scenes.map((s) => s.sceneId) : [envelope.envelopeId],
      sourceId: defaultSourceId,
      evidenceRefs: fallbackEvidence,
      epistemicStatus: asEpistemic(rawOv.epistemicStatus, 'CANDIDATE_INFERENCE'),
      authorityLevel: 'P5_EVIDENCED_AI_INFERENCE',
      scope: { level: 'work', scopeId: 'WORK' },
      version: envelope.envelopeVersion,
      confidence: clampConfidence(rawOv.confidence, 0.8),
    },
  };

  // 2) Arcs 规范字段与别名兼容
  const rawArcs = Array.isArray(parsed.arcs) ? (parsed.arcs as Array<Record<string, unknown>>) : [];
  const arcs: StoryArc[] = rawArcs.map((a, idx) => {
    const itemPath = `arcs[${idx}]`;
    diag.auditObjectKeys(a, itemPath, KNOWN_ARC_KEYS);

    const typePick = diag.pick(a, itemPath, 'arcType', ['category']);
    const titlePick = diag.pick(a, itemPath, 'title', ['summary', 'description']);
    const protagPick = diag.pick(a, itemPath, 'protagonistRefs', ['involvedEntityRefs']);
    const evoPick = diag.pick(a, itemPath, 'goalEvolution', ['stages', 'progression', 'narrativeArc']);

    let goalEvolution: StoryArc['goalEvolution'] = [];
    if (Array.isArray(evoPick.value)) {
      goalEvolution = (evoPick.value as unknown[])
        .map((g, gIdx): StoryArc['goalEvolution'][number] | null => {
          if (typeof g === 'string' && g.trim()) {
            const scMatch = g.match(/SCN_\d+/);
            return {
              sceneId: scMatch?.[0] || envelope.scenes[Math.min(gIdx, Math.max(0, envelope.scenes.length - 1))]?.sceneId || 'WORK',
              goal: g.trim(),
              status: 'PURSUING',
            };
          }
          if (g && typeof g === 'object') {
            const rec = g as Record<string, unknown>;
            const st = asString(rec.status).toUpperCase();
            const validStatus: StoryArc['goalEvolution'][number]['status'] =
              st === 'PURSUING' || st === 'BLOCKED' || st === 'SHIFTED' || st === 'ACHIEVED' || st === 'FAILED'
                ? st
                : 'UNKNOWN';
            return {
              sceneId: asString(rec.sceneId) || envelope.scenes[0]?.sceneId || 'WORK',
              goal: asString(rec.goal) || asString(rec.summary) || asString(rec.description) || 'UNKNOWN',
              status: validStatus,
            };
          }
          return null;
        })
        .filter((x): x is StoryArc['goalEvolution'][number] => x !== null);
    } else if (typeof evoPick.value === 'string' && evoPick.value.trim()) {
      goalEvolution = [
        {
          sceneId: envelope.scenes[0]?.sceneId || 'WORK',
          goal: evoPick.value.trim(),
          status: 'PURSUING',
        },
      ];
    }

    const turningEventIds = asStringArray(a.turningEventIds);
    return {
      arcId: asString(a.arcId) || `ARC_${String(idx + 1).padStart(2, '0')}`,
      arcType: mapArcType(asString(typePick.value)),
      title: asString(titlePick.value) || `故事线 ${idx + 1}`,
      protagonistRefs: asStringArray(protagPick.value),
      goalEvolution,
      turningEventIds,
      trace: {
        sourceFactIds: turningEventIds.length > 0 ? turningEventIds : ['WORK'],
        sourceId: defaultSourceId,
        evidenceRefs: fallbackEvidence.slice(0, 6),
        epistemicStatus: asEpistemic(a.epistemicStatus, 'CANDIDATE_INFERENCE'),
        authorityLevel: 'P5_EVIDENCED_AI_INFERENCE',
        scope: { level: 'work', scopeId: 'WORK' },
        version: envelope.envelopeVersion,
        confidence: clampConfidence(a.confidence, 0.78),
      },
    };
  });

  // 3) 人物画像：严格以 scopedEntities 为基准 + 完整别名映射 + 视觉实例/同名隔离保护
  const rawProfiles = Array.isArray(parsed.characterProfiles)
    ? (parsed.characterProfiles as Array<Record<string, unknown>>)
    : [];
  const profileByScopedKey = new Map<string, Record<string, unknown>>();
  const profileByRef = new Map<string, Record<string, unknown>>();
  const profileByName = new Map<string, Record<string, unknown>[]>();
  for (const rp of rawProfiles) {
    if (!rp || typeof rp !== 'object') continue;
    const sk = asString(rp.sceneScopedIdentityKey);
    const er = asString(rp.entityRef);
    const dn = asString(rp.displayName);
    if (sk) profileByScopedKey.set(sk, rp);
    if (er && !profileByRef.has(er)) profileByRef.set(er, rp);
    if (dn) {
      const list = profileByName.get(dn) ?? [];
      list.push(rp);
      profileByName.set(dn, list);
    }
  }

  const characterProfiles: UnderstoodCharacterProfile[] = scopedEntities.map((seed, seedIdx) => {
    const byName = profileByName.get(seed.displayName);
    const modelProfile =
      profileByScopedKey.get(seed.sceneScopedIdentityKey) ??
      profileByRef.get(seed.entityRef) ??
      (byName && byName.length === 1 && seed.entityKind === 'FORMAL_CHARACTER' ? byName[0] : undefined) ??
      {};
    const itemPath = `characterProfiles[${seedIdx}:${seed.entityRef}]`;
    if (Object.keys(modelProfile).length > 0) {
      diag.auditObjectKeys(modelProfile, itemPath, KNOWN_PROFILE_KEYS);
    }

    // 铁律：视觉实例 / 身份候选绝不可被模型改成 FORMAL_CHARACTER
    const enforcedKind: StoryEntityKind = visualIds.has(seed.entityRef)
      ? 'VISUAL_INSTANCE'
      : candidateIds.has(seed.entityRef)
        ? 'IDENTITY_CANDIDATE'
        : seed.entityKind;

    // currentGoal 兼容规范对象、字符串、goal/target/goals/goalsAndEvolution/goalsAndChanges/goalEvolution
    const goalPick = diag.pick(modelProfile, itemPath, 'currentGoal', [
      'goal',
      'target',
      'goals',
      'goalsAndEvolution',
      'goalsAndChanges',
      'goalEvolution',
    ]);
    let goalSummary: string | null = null;
    let goalEpistemic: EpistemicStatus = 'CANDIDATE_INFERENCE';
    const derivedGoalChanges: UnderstoodCharacterProfile['goalChanges'] = [];

    if (typeof goalPick.value === 'string' && goalPick.value.trim()) {
      const g = goalPick.value.trim();
      goalSummary = g.toUpperCase() === 'UNKNOWN' ? null : g;
    } else if (Array.isArray(goalPick.value)) {
      const joined = goalPick.value.map((x) => flattenValueToText(x)).filter(Boolean).join('；');
      goalSummary = joined || null;
    } else if (goalPick.value && typeof goalPick.value === 'object') {
      const gObj = goalPick.value as Record<string, unknown>;
      const initialGoal = asString(gObj.initialGoal) || asString(gObj.initial) || asString(gObj.primary);
      const evolution = asString(gObj.evolution) || asString(gObj.changes) || asString(gObj.laterGoal);
      const canonicalSum = asString(gObj.summary) || asString(gObj.goal);
      goalSummary = canonicalSum || initialGoal || flattenValueToText(gObj) || null;
      goalEpistemic = asEpistemic(gObj.epistemicStatus, 'CANDIDATE_INFERENCE');
      if (initialGoal && evolution) {
        derivedGoalChanges.push({
          sceneId: seed.sceneIds[0] || 'WORK',
          beforeGoal: initialGoal,
          afterGoal: evolution,
          epistemicStatus: 'CANDIDATE_INFERENCE',
        });
      }
    }

    const goalChanges: UnderstoodCharacterProfile['goalChanges'] = Array.isArray(modelProfile.goalChanges)
      ? (modelProfile.goalChanges as Array<Record<string, unknown>>).map((gc) => ({
          sceneId: asString(gc.sceneId) || seed.sceneIds[0] || 'WORK',
          ...(asString(gc.triggerEventId) ? { triggerEventId: asString(gc.triggerEventId) } : {}),
          beforeGoal: asString(gc.beforeGoal) || 'UNKNOWN',
          afterGoal: asString(gc.afterGoal) || 'UNKNOWN',
          epistemicStatus: asEpistemic(gc.epistemicStatus, 'CANDIDATE_INFERENCE'),
        }))
      : derivedGoalChanges;

    // coreConflicts 兼容数组与单字符串 coreConflict / conflicts
    const conflictsPick = diag.pick(modelProfile, itemPath, 'coreConflicts', ['coreConflict', 'conflicts']);
    const coreConflicts = asStringArray(conflictsPick.value);

    // trueAttitudes 兼容规范数组、attitudes、attitude:{surface,truth}、以及顶层 surfaceAttitude + trueAttitude/innerAttitude
    const attPick = diag.pick(modelProfile, itemPath, 'trueAttitudes', ['attitudes', 'attitude']);
    let trueAttitudes: UnderstoodCharacterProfile['trueAttitudes'] = [];
    if (Array.isArray(attPick.value)) {
      trueAttitudes = (attPick.value as unknown[])
        .map((ta): UnderstoodCharacterProfile['trueAttitudes'][number] | null => {
          if (typeof ta === 'string' && ta.trim()) {
            return {
              targetRef: 'WORK',
              surfaceAttitude: 'UNKNOWN',
              trueAttitude: ta.trim(),
              evidenceRefs: seed.evidenceRefs.slice(0, 3),
              epistemicStatus: 'CANDIDATE_INFERENCE',
            };
          }
          if (ta && typeof ta === 'object') {
            const rec = ta as Record<string, unknown>;
            return {
              targetRef: asString(rec.targetRef) || asString(rec.target) || 'WORK',
              surfaceAttitude: asString(rec.surfaceAttitude) || asString(rec.surface) || 'UNKNOWN',
              trueAttitude: asString(rec.trueAttitude) || asString(rec.innerAttitude) || asString(rec.truth) || 'UNKNOWN',
              evidenceRefs: seed.evidenceRefs.slice(0, 3),
              epistemicStatus: asEpistemic(rec.epistemicStatus, 'CANDIDATE_INFERENCE'),
            };
          }
          return null;
        })
        .filter((x): x is UnderstoodCharacterProfile['trueAttitudes'][number] => x !== null);
    } else if (attPick.value && typeof attPick.value === 'object') {
      const attObj = attPick.value as Record<string, unknown>;
      const surf = asString(attObj.surfaceAttitude) || asString(attObj.surface) || 'UNKNOWN';
      const tru = asString(attObj.trueAttitude) || asString(attObj.truth) || asString(attObj.inner) || 'UNKNOWN';
      if (surf !== 'UNKNOWN' || tru !== 'UNKNOWN') {
        trueAttitudes.push({
          targetRef: 'WORK',
          surfaceAttitude: surf,
          trueAttitude: tru,
          evidenceRefs: seed.evidenceRefs.slice(0, 3),
          epistemicStatus: tru === 'UNKNOWN' ? 'UNKNOWN' : 'CANDIDATE_INFERENCE',
        });
      }
    } else {
      const topSurf = asString(modelProfile.surfaceAttitude);
      const topTrue = asString(modelProfile.trueAttitude) || asString(modelProfile.innerAttitude);
      if (topSurf || topTrue) {
        diag.recordAliasEvent({
          path: itemPath,
          canonicalField: 'trueAttitudes[]',
          sourceField: 'surfaceAttitude+trueAttitude',
        });
        trueAttitudes.push({
          targetRef: 'WORK',
          surfaceAttitude: topSurf || 'UNKNOWN',
          trueAttitude: topTrue || 'UNKNOWN',
          evidenceRefs: seed.evidenceRefs.slice(0, 3),
          epistemicStatus: topTrue && topTrue.toUpperCase() !== 'UNKNOWN' ? 'CANDIDATE_INFERENCE' : 'UNKNOWN',
        });
      }
    }

    // motives 兼容规范数组、字符串数组、以及单字符串 motivation
    const motivesPick = diag.pick(modelProfile, itemPath, 'motives', ['motivation']);
    let motives: UnderstoodCharacterProfile['motives'] = [];
    if (Array.isArray(motivesPick.value)) {
      motives = (motivesPick.value as unknown[])
        .map((m): UnderstoodCharacterProfile['motives'][number] | null => {
          if (typeof m === 'string' && m.trim()) {
            return {
              motive: m.trim(),
              epistemicStatus: 'CANDIDATE_INFERENCE',
              evidenceRefs: seed.evidenceRefs.slice(0, 3),
            };
          }
          if (m && typeof m === 'object') {
            const rec = m as Record<string, unknown>;
            const txt = asString(rec.motive) || asString(rec.description) || asString(rec.summary);
            if (!txt) return null;
            return {
              motive: txt,
              epistemicStatus: asEpistemic(rec.epistemicStatus, 'CANDIDATE_INFERENCE'),
              evidenceRefs: seed.evidenceRefs.slice(0, 3),
            };
          }
          return null;
        })
        .filter((x): x is UnderstoodCharacterProfile['motives'][number] => x !== null);
    } else if (typeof motivesPick.value === 'string' && motivesPick.value.trim()) {
      const txt = motivesPick.value.trim();
      if (txt.toUpperCase() !== 'UNKNOWN') {
        motives = [
          {
            motive: txt,
            epistemicStatus: 'CANDIDATE_INFERENCE',
            evidenceRefs: seed.evidenceRefs.slice(0, 3),
          },
        ];
      }
    }

    // 统计原始响应中包含有效目标或动机的人物数量（用于 Layer 5 反空洞校验）
    if (goalPick.value !== undefined || motivesPick.value !== undefined) {
      const hasRawGoal = Boolean(flattenValueToText(goalPick.value) && flattenValueToText(goalPick.value).toUpperCase() !== 'UNKNOWN');
      const hasRawMotive = Boolean(flattenValueToText(motivesPick.value) && flattenValueToText(motivesPick.value).toUpperCase() !== 'UNKNOWN');
      if (hasRawGoal || hasRawMotive) {
        diag.rawSignals.rawCharacterProfileWithGoalOrMotiveCount += 1;
      }
    }

    // 视觉实例/身份候选的目标与动机绝不升格为 FACT
    const safeGoalStatus: EpistemicStatus =
      !goalSummary
        ? 'UNKNOWN'
        : enforcedKind === 'VISUAL_INSTANCE' || enforcedKind === 'IDENTITY_CANDIDATE'
          ? 'CANDIDATE_INFERENCE'
          : goalEpistemic;
    if (enforcedKind === 'VISUAL_INSTANCE' || enforcedKind === 'IDENTITY_CANDIDATE') {
      motives = motives.map((m) => ({
        ...m,
        epistemicStatus: m.epistemicStatus === 'FACT' ? 'CANDIDATE_INFERENCE' : m.epistemicStatus,
      }));
    }

    return {
      entityRef: seed.entityRef,
      entityKind: enforcedKind,
      displayName: seed.displayName,
      sceneScopedIdentityKey: seed.sceneScopedIdentityKey,
      currentGoal: {
        summary: goalSummary,
        epistemicStatus: safeGoalStatus,
      },
      goalChanges,
      coreConflicts,
      trueAttitudes,
      motives,
      trace: {
        sourceFactIds: [seed.originalRef],
        sourceId: seed.sourceId,
        evidenceRefs: seed.evidenceRefs.length > 0 ? seed.evidenceRefs : fallbackEvidence.slice(0, 2),
        epistemicStatus: enforcedKind === 'FORMAL_CHARACTER' ? seed.epistemicStatus : 'CANDIDATE_INFERENCE',
        authorityLevel: seed.authorityLevel,
        scope: { level: 'character', scopeId: seed.sceneScopedIdentityKey },
        version: envelope.envelopeVersion,
        confidence: clampConfidence(modelProfile.confidence, enforcedKind === 'FORMAL_CHARACTER' ? 0.85 : 0.55),
      },
    };
  });

  const unknowns = sanitizeUnknownEntries(
    parsed.unknowns,
    'UNK_L4',
    { level: 'work', scopeId: 'WORK' },
    diag,
  );
  const ambiguities = sanitizeAmbiguityEntries(
    parsed.ambiguities,
    'AMB_L4',
    ['WORK'],
    '全局剧情存在待确认歧义',
    '证据不足或冲突',
    diag,
  );

  return {
    overview,
    arcs,
    characterProfiles,
    unknowns,
    ambiguities,
    modelEngine: resp.engine,
    parseDiagnostics: diag.finalize(),
    rawResponseArtifact,
    modelExecution: buildStageModelExecutionRecord('GLOBAL_SYNTHESIS', resp),
  };
}

// ---- 主执行器（Layer 1 -> Layer 2 -> Layer 3 -> Layer 4 -> Layer 5） --------

async function handleWholeStoryUnderstanding(ctx: SkillExecutionContext): Promise<SkillResult> {
  const manifest = wholeStoryUnderstandingManifest();

  // Layer 1：解析统一事实信封
  let envelope: UnifiedStoryFactsEnvelope | null = null;
  if (isValidFactsEnvelope(ctx.inputs.factsEnvelope)) {
    envelope = ctx.inputs.factsEnvelope;
  } else if (ctx.inputs.workIdentity && typeof ctx.inputs.workIdentity === 'object') {
    try {
      envelope = loadLatestFactsEnvelope(ctx.inputs.workIdentity as ResolvedWorkIdentity);
    } catch (err) {
      return failResult(
        manifest,
        `加载统一事实信封失败：${err instanceof Error ? err.message : String(err)}`,
        'INVALID_CONTEXT',
        1,
      );
    }
  }

  if (!envelope) {
    return failResult(
      manifest,
      '缺少有效 UnifiedStoryFactsEnvelope，S1 禁止绕过统一事实适配直接猜测剧情',
      'INPUT_MISSING',
      1,
    );
  }

  if (envelope.scenes.length === 0 && envelope.events.length === 0 && envelope.dialogues.length === 0) {
    return insufficientEvidenceResult(
      manifest,
      '统一事实信封中缺少任何有效场次、事件或对白证据，无法进行全剧理解',
      envelope.sourceSummary.sources.map((s) => `${s.sourceType}:${s.label}`),
      0,
    );
  }

  const workKey = envelope.identity.workId || envelope.identity.auditKey || ctx.itemId;
  const maxScenesPerChunkRaw = Number(ctx.inputs.maxScenesPerChunk ?? 3);
  const maxScenesPerChunk = Number.isFinite(maxScenesPerChunkRaw)
    ? Math.min(10, Math.max(1, Math.floor(maxScenesPerChunkRaw)))
    : 3;
  const forceGlobalReeval = ctx.inputs.forceGlobalReeval === true;
  const rawScopes = Array.isArray(ctx.inputs.targetScopes)
    ? ctx.inputs.targetScopes
    : Array.isArray(ctx.inputs.affectedScopes)
      ? ctx.inputs.affectedScopes
      : null;
  const targetScopes = rawScopes ? new Set(rawScopes.map(String)) : null;

  const modelInvoker: WholeStoryModelInvoker =
    typeof ctx.inputs.modelInvoker === 'function'
      ? (ctx.inputs.modelInvoker as WholeStoryModelInvoker)
      : defaultWholeStoryModelInvoker;

  const { entities: scopedEntities, dialogueSpeakerOverride, disambiguationUnknowns } =
    buildScopedEntityDirectory(envelope);
  const plannedChunks = buildChunkPlan(envelope, maxScenesPerChunk);
  const protectedDecisions = extractProtectedUserDecisions(envelope);
  const fallbackEvidence = collectFallbackWorkEvidence(envelope);
  const priorGraph = loadLatestStoryUnderstandingGraph(ctx.activeRoot, workKey);

  // Layer 2：按分片执行局部理解（未受影响分片直接复用缓存，0 模型调用）
  const chunkOutputs: LocalChunkCachedPayload[] = [];
  const chunkRecords: StoryChunkRecord[] = [];
  const priorRollingContext: string[] = [];
  let rollingContextHash = 'ROOT';
  let freshChunkCount = 0;
  let reusedChunkCount = 0;
  let anyChunkDetectedGlobalImpact = false;

  try {
    for (const chunk of plannedChunks) {
      const chunkScopeDigest = sha256String(
        JSON.stringify({
          chunkId: chunk.chunkId,
          sceneDigestSignature: chunk.sceneDigestSignature,
          charactersDigest: envelope.scopeDigests.CHARACTERS || '',
          settingsDigest: envelope.scopeDigests.SETTINGS || '',
          activeConfirmations: envelope.confirmationsApplied.activeConfirmationIds,
          precedingContextHash: rollingContextHash,
        }),
      );

      const hitTargetScope = targetScopes ? chunk.sceneIds.some((id) => targetScopes.has(id)) : false;
      const forceChunkRecompute = forceGlobalReeval && (hitTargetScope || !targetScopes);

      const res = await runLayer2Chunk({
        chunk,
        chunkCount: plannedChunks.length,
        envelope,
        scopedEntities,
        dialogueSpeakerOverride,
        priorRollingContext: [...priorRollingContext],
        protectedDecisions,
        activeRoot: ctx.activeRoot,
        workKey,
        scopeDigest: chunkScopeDigest,
        forceRecompute: forceChunkRecompute,
        modelInvoker,
        fallbackEvidence,
      });

      chunkOutputs.push(res.payload);
      chunkRecords.push({
        chunkId: chunk.chunkId,
        chunkIndex: chunk.chunkIndex,
        sceneIds: chunk.sceneIds,
        scopeDigest: chunkScopeDigest,
        reusedFromCache: res.reusedFromCache,
        modelEngine: res.payload.modelEngine,
        chunkArtifactPath: res.artifactPath,
        processedAt: res.payload.processedAt,
      });

      if (res.reusedFromCache) reusedChunkCount += 1;
      else freshChunkCount += 1;

      if (res.payload.globalImpactDetected) anyChunkDetectedGlobalImpact = true;
      priorRollingContext.push(`[${chunk.sceneIds.join(',')}] ${res.payload.rollingSummary}`);
      rollingContextHash = sha256String(priorRollingContext.join('\n'));
    }

    // Layer 3：跨场景关系推理
    const crossScene = await runLayer3CrossScene({
      envelope,
      chunkOutputs,
      scopedEntities,
      protectedDecisions,
      activeRoot: ctx.activeRoot,
      workKey,
      modelInvoker,
      fallbackEvidence,
    });

    // Layer 4：全局故事综合
    const globalSynth = await runLayer4GlobalSynthesis({
      envelope,
      chunkOutputs,
      crossScene,
      scopedEntities,
      protectedDecisions,
      activeRoot: ctx.activeRoot,
      workKey,
      modelInvoker,
      fallbackEvidence,
    });

    // 合并 13 个核心区块
    const now = new Date().toISOString();
    const graphVersion = (priorGraph?.graphVersion ?? 0) + 1;

    // 汇总未知项（去重，绝不隐藏）
    const unknownMap = new Map<string, StoryUnknownEntry>();
    for (const u of envelope.unknowns) {
      unknownMap.set(u.unknownId, {
        unknownId: u.unknownId,
        category: u.category,
        description: u.description,
        missingEvidence: u.missingEvidence,
        scope: u.scope,
        epistemicStatus: 'UNKNOWN',
      });
    }
    for (const u of [
      ...disambiguationUnknowns,
      ...chunkOutputs.flatMap((c) => c.localUnknowns),
      ...crossScene.unknowns,
      ...globalSynth.unknowns,
    ]) {
      if (!unknownMap.has(u.unknownId)) unknownMap.set(u.unknownId, u);
    }

    // 汇总歧义项并应用 NEW-P1-2 分类规则（信封级歧义原样保留；模型产出的剧情留白/悬念路由至 unknowns，真正互斥冲突保留 CORE）
    const modelAmbiguitiesClassified = classifyModelAmbiguities(
      [
        ...chunkOutputs.flatMap((c) => c.localAmbiguities),
        ...crossScene.ambiguities,
        ...globalSynth.ambiguities,
      ],
      envelope,
    );
    for (const u of modelAmbiguitiesClassified.reclassifiedUnknowns) {
      if (!unknownMap.has(u.unknownId)) unknownMap.set(u.unknownId, u);
    }

    const ambMap = new Map<string, StoryAmbiguityEntry>();
    for (const a of envelope.ambiguities) {
      ambMap.set(a.ambiguityId, {
        ambiguityId: a.ambiguityId,
        severity: a.severity,
        question: a.question,
        reason: a.reason,
        affectedScopes: a.affectedScopes,
        status: a.status,
        requiresUserConfirmation: a.severity === 'CORE' && a.status === 'OPEN',
      });
    }
    for (const a of modelAmbiguitiesClassified.keptAmbiguities) {
      if (!ambMap.has(a.ambiguityId)) ambMap.set(a.ambiguityId, a);
    }

    // 汇总双源冲突与用户确认保护冲突（绝不静默吞掉冲突）
    const conflicts: StoryConflictEntry[] = envelope.conflicts.map((c) => ({
      conflictId: c.conflictId,
      key: c.key,
      description: c.description,
      retainedAuthority: c.retainedSide.authorityLevel,
      conflictingAuthority: c.conflictingSide.authorityLevel,
      retainedValue: c.retainedSide.value,
      conflictingValue: c.conflictingSide.value,
      resolution: c.resolution,
      requiresUserConfirmation: true,
    }));

    const allEvents = chunkOutputs.flatMap((c) => c.events);
    const allSegments = chunkOutputs.map((c) => c.segment);
    const allKnowledgeStates = [
      ...chunkOutputs.flatMap((c) => c.knowledgeStates),
      ...crossScene.knowledgeStates,
    ];
    const allEmotionTriggers = chunkOutputs.flatMap((c) => c.emotionTriggers);

    const rawModelResponseArtifacts: RawModelResponseArtifactRecord[] = [
      ...chunkOutputs.map((c) => c.rawResponseArtifact).filter((x): x is RawModelResponseArtifactRecord => Boolean(x)),
      ...(crossScene.rawResponseArtifact ? [crossScene.rawResponseArtifact] : []),
      ...(globalSynth.rawResponseArtifact ? [globalSynth.rawResponseArtifact] : []),
    ];
    const stageParseDiagnostics: StageParseDiagnostics[] = [
      ...chunkOutputs.map((c) => c.parseDiagnostics).filter((x): x is StageParseDiagnostics => Boolean(x)),
      ...(crossScene.parseDiagnostics ? [crossScene.parseDiagnostics] : []),
      ...(globalSynth.parseDiagnostics ? [globalSynth.parseDiagnostics] : []),
    ];
    const stageModelExecutions: ModelStageExecutionRecord[] = [
      ...chunkOutputs.map(
        (c) =>
          c.modelExecution ??
          buildStageModelExecutionRecord('LOCAL_CHUNK', { text: '', engine: c.modelEngine }, c.chunkIndex),
      ),
      crossScene.modelExecution,
      globalSynth.modelExecution,
    ];
    const modelExecutionTelemetry = buildModelDegradationTelemetry(stageModelExecutions);

    const draftGraph: StoryUnderstandingGraph = {
      schemaVersion: STORY_GRAPH_SCHEMA_VERSION,
      graphId: `sug_${envelope.identity.workId}_v${graphVersion}`,
      graphVersion,
      createdAt: now,
      updatedAt: now,
      StoryOverview: globalSynth.overview,
      StoryArcs: globalSynth.arcs,
      StoryEvents: allEvents,
      EventRelations: crossScene.eventRelations,
      CharacterProfiles: globalSynth.characterProfiles,
      CharacterKnowledgeStates: allKnowledgeStates,
      RelationshipEvolution: crossScene.relationshipEvolution,
      NarrativeSegments: allSegments,
      PlotTwistsAndRevelations: crossScene.plotTwists,
      EmotionTriggers: allEmotionTriggers,
      UnknownsAndAmbiguities: {
        unknowns: [...unknownMap.values()],
        ambiguities: [...ambMap.values()],
        conflicts,
      },
      EvidenceLineage: {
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
        sourceArtifacts: envelope.sourceSummary.sources,
        chunkRecords,
        rawModelResponseArtifacts,
        stageParseDiagnostics,
        modelExecutionTelemetry,
        ...(crossScene.causalDowngradeAudits.length > 0
          ? { causalDowngradeAudits: crossScene.causalDowngradeAudits }
          : {}),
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
          characterConsistencyOk: false,
          eventRelationConsistencyOk: false,
          timelineConsistencyOk: false,
          knowledgeConsistencyOk: false,
          plotContinuityOk: false,
          evidenceGroundingOk: false,
          noVisualAutoPromotionOk: false,
          noTemporalAsCausalOk: false,
          userConfirmationsPreservedOk: false,
          unverifiedAsrNotFactOk: false,
        },
      },
    };

    // Layer 5：确定性质量校验（含 schemaIntegrity 与 semanticCompleteness 反空洞检查）与独立持久化
    const validation = validateStoryUnderstandingGraph(draftGraph, envelope, stageParseDiagnostics);
    draftGraph.ValidationResults = validation;

    const persisted = persistStoryUnderstandingGraph(ctx.activeRoot, workKey, draftGraph);

    const evidenceSummary = [
      `envelope:${envelope.envelopeId}`,
      `graph:${persisted.versionedPath}`,
      ...envelope.sourceSummary.sources.map((s) => `${s.sourceType}:${s.label}#${s.sha256.slice(0, 12)}`),
    ];

    const statusSummary = {
      recommendedStatus: validation.recommendedStatus,
      totalChunks: plannedChunks.length,
      freshChunksComputed: freshChunkCount,
      reusedCachedChunks: reusedChunkCount,
      globalReevaluated: true,
      anyChunkDetectedGlobalImpact,
      eventCount: draftGraph.StoryEvents.length,
      relationCount: draftGraph.EventRelations.length,
      characterProfileCount: draftGraph.CharacterProfiles.length,
      unknownCount: draftGraph.UnknownsAndAmbiguities.unknowns.length,
      openCoreAmbiguityCount: draftGraph.UnknownsAndAmbiguities.ambiguities.filter(
        (a) => a.severity === 'CORE' && a.status === 'OPEN',
      ).length,
      conflictCount: draftGraph.UnknownsAndAmbiguities.conflicts.length,
      rawModelResponseArtifactCount: rawModelResponseArtifacts.length,
      schemaIntegrity: validation.schemaIntegrity,
      semanticCompleteness: validation.semanticCompleteness,
      degradedFromPrimaryModel: validation.degradedFromPrimaryModel ?? false,
      modelDegradation: validation.modelDegradation,
      reverseNarrativeAudit: validation.reverseNarrativeAudit,
      causalDowngradeCount: crossScene.causalDowngradeAudits.length,
      modelEngines: [...new Set([...chunkRecords.map((r) => r.modelEngine), crossScene.modelEngine, globalSynth.modelEngine])],
    };

    const outputPayload = {
      storyUnderstandingGraph: draftGraph,
      graphPath: persisted.versionedPath,
      latestPath: persisted.latestPath,
      pipelineDir: persisted.pipelineDir,
      statusSummary,
    };

    const modelRef = globalSynth.modelEngine;

    if (validation.recommendedStatus === 'INSUFFICIENT_EVIDENCE') {
      const r = insufficientEvidenceResult(
        manifest,
        '剧情理解校验判定证据不足，无法形成可靠全剧结论',
        evidenceSummary,
        0.2,
      );
      r.output = outputPayload;
      r.modelRef = modelRef;
      return r;
    }

    if (validation.recommendedStatus === 'FAILED') {
      const failedChecks = validation.checks.filter((c) => !c.passed && c.severity === 'ERROR').map((c) => c.message);
      const r = failResult(
        manifest,
        `S1 Layer5 质量校验不通过：${failedChecks.join('；')}`,
        'STORY_VALIDATION_FAILED',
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
        `全剧理解已完成但存在待用户确认或语义复核项（${warnings.join('；')}），已阻断下游继续生成`,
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
      reason: `S1 五层完整剧情理解通过（共 ${plannedChunks.length} 分片，新算 ${freshChunkCount} / 复用 ${reusedChunkCount}，结构与反空洞语义完整性校验通过）`,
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
        ...(stageErr.failedChunkIndex !== undefined ? { failedChunkIndex: stageErr.failedChunkIndex } : {}),
      };
    }
    return r;
  }
}

export function wholeStoryUnderstandingManifest(): SkillManifest {
  return {
    skillId: WHOLE_STORY_UNDERSTANDING_SKILL_ID,
    name: 'S1 完整剧情理解',
    version: WHOLE_STORY_UNDERSTANDING_VERSION,
    zone: 'executable',
    domain: 'director-story-understanding',
    responsibility:
      '基于 UnifiedStoryFactsEnvelope 执行五层完整剧情理解（全剧结构/事件因果/人物目标与信息差/潜台词与欺骗/反转伏笔/情绪触发点/未知与冲突），输出 13 节可回溯 StoryUnderstandingGraph。',
    tags: ['whole-story-understanding', 'v2-s1-story'],
    capabilities: ['story.understanding', 'story.whole_understanding'],
    applicableConditions: ['具备 UnifiedStoryFactsEnvelope（剧本或反推视频事实信封均可）'],
    executionMethod: [
      'Layer 1：输入事实完整性检查、同名跨场防误合并、长剧本无截断分段规划与未受影响分片缓存复用',
      'Layer 2：按分片调用 AIstudio 统一 TextAI 通道执行局部场景事件、潜台词/欺骗/言行矛盾、信息差与情绪触发点理解',
      'Layer 3：跨场景因果/非因果关系推理（严格隔离 BEFORE 与 CAUSES）、人物关系演变与反转伏笔',
      'Layer 4：全局故事总览、主支线弧线、作用域安全的人物画像与双源冲突/未知聚合（保护 P1/P2 用户确认）',
      'Layer 5：确定性质量校验与独立持久化（_director_kernel/<workId>/director_pipeline/story_understanding/）',
    ],
    evidenceRequirements: [],
    inputs: {
      factsEnvelope: {
        type: 'object',
        required: false,
        description: 'UnifiedStoryFactsEnvelope 统一剧情事实信封（缺省时按 workIdentity 读取最新持久化信封）',
      },
      targetScopes: {
        type: 'array',
        required: false,
        description: '受局部修改影响的场次作用域列表，用于精准复用未受影响分片缓存',
      },
      maxScenesPerChunk: {
        type: 'number',
        required: false,
        description: '长剧本分段理解每片最大场次数（默认 3，绝不截断）',
      },
      forceGlobalReeval: {
        type: 'boolean',
        required: false,
        description: '强制触发全局因果/关系重评估',
      },
    },
    outputs: {
      storyUnderstandingGraph: {
        type: 'object',
        required: true,
        description: '完整 13 节剧情理解图谱（StoryUnderstandingGraph）',
      },
      graphPath: {
        type: 'string',
        required: true,
        description: '独立版本化落盘文件路径',
      },
      statusSummary: {
        type: 'object',
        required: true,
        description: '分片复用、模型引擎与校验统计摘要',
      },
    },
    dependsOn: [],
    status: 'active',
    enabled: true,
    source: {
      kind: 'builtin',
      ref: 'server/director/skills/whole-story-understanding.skill.ts',
    },
    failurePolicy: {
      onFailure: 'FAILED',
      onInsufficientEvidence: 'INSUFFICIENT_EVIDENCE',
      onNeedsReview: 'NEEDS_REVIEW',
      maxRetries: 1,
      allowSkipOnFailure: false,
    },
    metadata: {
      stage: 'V2-A3',
      skillCode: 'S1',
      isolatedFromDefaultReverseChain: true,
      storageZone: '_director_kernel/<workId>/director_pipeline/story_understanding/',
    },
    handler: handleWholeStoryUnderstanding,
  };
}
