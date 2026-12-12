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

export interface UnderstoodEventRelation {
  relationId: string;
  sourceEventId: string;
  targetEventId: string;
  relationType: StoryEventRelationType;
  rationale: string;
  /** true 表示仅反映时间先后顺序，绝非因果边。 */
  isTemporalOnly: boolean;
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
}

// 13. ValidationResults
export interface StoryValidationCheckItem {
  code: string;
  passed: boolean;
  severity: 'ERROR' | 'WARN' | 'INFO';
  message: string;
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

// ---- 第五层：确定性质量校验与复核（Layer 5） -------------------------------

export function validateStoryUnderstandingGraph(
  graph: StoryUnderstandingGraph,
  envelope: UnifiedStoryFactsEnvelope,
): StoryValidationResults {
  const checks: StoryValidationCheckItem[] = [];
  const validEventIds = new Set(graph.StoryEvents.map((e) => e.eventId));
  const validSceneIds = new Set(envelope.scenes.map((s) => s.sceneId));
  const visualIds = new Set(envelope.visualCharacterInstances.map((v) => v.visualInstanceId));
  const candidateIds = new Set(envelope.characterIdentityCandidates.map((c) => c.candidateId));
  const unverifiedAsrDialogueIds = new Set(
    envelope.dialogues
      .filter((d) => d.verificationStatus === 'UNVERIFIED_MACHINE_ASR')
      .map((d) => d.dialogueId),
  );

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

  // 2. 禁止将纯时间先后当成无证据因果
  const badCausal = graph.EventRelations.filter(
    (r) =>
      r.relationType === 'CAUSES' &&
      (r.isTemporalOnly ||
        r.trace.evidenceRefs.length === 0 ||
        !r.rationale.trim() ||
        /先后|紧接着|随后出现/.test(r.rationale) && r.trace.epistemicStatus === 'FACT'),
  );
  const noTemporalAsCausalOk = badCausal.length === 0;
  checks.push({
    code: 'NO_TEMPORAL_AS_CAUSAL',
    passed: noTemporalAsCausalOk,
    severity: noTemporalAsCausalOk ? 'INFO' : 'ERROR',
    message: noTemporalAsCausalOk
      ? '事件因果边均具备独立证据与理由，未将时间先后冒充因果'
      : `检测到 ${badCausal.length} 条无依据因果边：${badCausal.map((r) => r.relationId).join('、')}`,
  });

  // 3. 事件关系引用完整性与无自环检查
  const brokenRel = graph.EventRelations.filter(
    (r) => !validEventIds.has(r.sourceEventId) || !validEventIds.has(r.targetEventId) || r.sourceEventId === r.targetEventId,
  );
  const eventRelationConsistencyOk = brokenRel.length === 0;
  checks.push({
    code: 'EVENT_RELATION_CONSISTENCY',
    passed: eventRelationConsistencyOk,
    severity: eventRelationConsistencyOk ? 'INFO' : 'ERROR',
    message: eventRelationConsistencyOk
      ? `全部 ${graph.EventRelations.length} 条事件关系引用完整且无自环`
      : `存在 ${brokenRel.length} 条无效或自环事件关系`,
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

  // 5. 时间线与场次归属一致性
  const badSceneRef = graph.StoryEvents.filter((e) => e.sceneId && validSceneIds.size > 0 && !validSceneIds.has(e.sceneId));
  const timelineConsistencyOk = badSceneRef.length === 0;
  checks.push({
    code: 'TIMELINE_CONSISTENCY',
    passed: timelineConsistencyOk,
    severity: timelineConsistencyOk ? 'INFO' : 'ERROR',
    message: timelineConsistencyOk ? '全部剧情事件场次归属与事实时间线一致' : `发现 ${badSceneRef.length} 条越界场次引用`,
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

  // 10. 剧情连续性与未知/冲突复核判定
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
  let recommendedStatus: StoryValidationResults['recommendedStatus'] = 'COMPLETED';
  if (envelope.scenes.length === 0 && envelope.events.length === 0 && envelope.dialogues.length === 0) {
    recommendedStatus = 'INSUFFICIENT_EVIDENCE';
  } else if (hasHardError) {
    recommendedStatus = 'FAILED';
  } else if (!plotContinuityOk) {
    recommendedStatus = 'INSUFFICIENT_EVIDENCE';
  } else if (hasOpenCoreAmbiguity || hasUnresolvedConflict || !knowledgeConsistencyOk) {
    recommendedStatus = 'NEEDS_REVIEW';
  }

  return {
    passed: !hasHardError && plotContinuityOk,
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
