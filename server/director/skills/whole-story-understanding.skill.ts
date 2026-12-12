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
import { callStudioTextAI } from '../../ai-channel.ts';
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
  STORY_GRAPH_SCHEMA_VERSION,
  loadLatestStoryUnderstandingGraph,
  loadStoryChunkCache,
  persistStoryChunkCache,
  persistStoryUnderstandingGraph,
  validateStoryUnderstandingGraph,
  type CharacterKnowledgeState,
  type DialogueSubtextAnalysis,
  type NarrativeSegmentNode,
  type PlotTwistOrRevelation,
  type RelationshipEvolutionNode,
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
}

export type WholeStoryModelInvoker = (req: WholeStoryModelRequest) => Promise<WholeStoryModelResponse>;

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
}

interface CrossSceneReasoningOutput {
  eventRelations: UnderstoodEventRelation[];
  relationshipEvolution: RelationshipEvolutionNode[];
  knowledgeStates: CharacterKnowledgeState[];
  plotTwists: PlotTwistOrRevelation[];
  unknowns: StoryUnknownEntry[];
  ambiguities: StoryAmbiguityEntry[];
  modelEngine: string;
}

interface GlobalSynthesisOutput {
  overview: StoryOverview;
  arcs: StoryArc[];
  characterProfiles: UnderstoodCharacterProfile[];
  unknowns: StoryUnknownEntry[];
  ambiguities: StoryAmbiguityEntry[];
  modelEngine: string;
}

// ---- 辅助工具 ---------------------------------------------------------------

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
  if (!Array.isArray(v)) return [];
  return v.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean);
}

function asEpistemic(v: unknown, fallback: EpistemicStatus = 'CANDIDATE_INFERENCE'): EpistemicStatus {
  if (v === 'FACT' || v === 'CANDIDATE_INFERENCE' || v === 'UNKNOWN') return v;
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

// ---- Layer 1：输入事实检查、同名防误合并与分段规划 --------------------------

function buildScopedEntityDirectory(envelope: UnifiedStoryFactsEnvelope): {
  entities: ScopedEntitySeed[];
  dialogueSpeakerOverride: Map<string, string>;
  disambiguationUnknowns: StoryUnknownEntry[];
} {
  const entities: ScopedEntitySeed[] = [];
  const dialogueSpeakerOverride = new Map<string, string>();
  const disambiguationUnknowns: StoryUnknownEntry[] = [];

  // 统计重名正式角色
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

  // 检查是否存在跨场同名且带不同职业/身份标注、又无跨场同一性证据的说话人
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

  // 反推视觉人物实例（VI）：严禁升级为 FORMAL_CHARACTER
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

  // 反推身份候选（CC）：严禁升级为 FORMAL_CHARACTER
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

// ---- Layer 2：局部场景/窗口理解 ---------------------------------------------

function sanitizeChunkEvents(
  rawEvents: unknown,
  chunkSceneIds: string[],
  envelope: UnifiedStoryFactsEnvelope,
  dialogueSpeakerOverride: Map<string, string>,
  fallbackEvidence: EvidenceRef[],
): UnderstoodStoryEvent[] {
  const sceneSet = new Set(chunkSceneIds);
  const envEventsInChunk = envelope.events.filter((e) => !e.sceneId || sceneSet.has(e.sceneId));
  const envScenesInChunk = envelope.scenes.filter((s) => sceneSet.has(s.sceneId));
  const isScriptPrimary =
    envelope.sourceSummary.primaryInputKind === 'original_script' ||
    envelope.sourceSummary.primaryInputKind === 'hybrid';
  const defaultSourceId = envelope.sourceSummary.sources[0]?.sourceId || envelope.envelopeId;

  const list = Array.isArray(rawEvents) ? (rawEvents as Array<Record<string, unknown>>) : [];
  const understood: UnderstoodStoryEvent[] = [];

  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    const rawEventId = asString(item.eventId) || `SEV_${chunkSceneIds[0] || 'WORK'}_${String(i + 1).padStart(2, '0')}`;
    const rawSceneId = asString(item.sceneId) || (chunkSceneIds[0] === 'WORK' ? null : chunkSceneIds[0] ?? null);
    const validSceneId =
      rawSceneId && envelope.scenes.some((s) => s.sceneId === rawSceneId)
        ? rawSceneId
        : chunkSceneIds[0] !== 'WORK' && envelope.scenes.some((s) => s.sceneId === chunkSceneIds[0])
          ? chunkSceneIds[0]
          : null;

    const sourceEventIds = asStringArray(item.sourceEventIds);
    const matchedEnvEvents = envEventsInChunk.filter((e) => sourceEventIds.includes(e.eventId));
    const matchedScene = envScenesInChunk.find((s) => s.sceneId === validSceneId) ?? envScenesInChunk[0];
    const evidenceRefs = dedupeEvidenceRefs([
      ...matchedEnvEvents.flatMap((e) => e.meta.evidenceRefs),
      ...(matchedScene ? matchedScene.meta.evidenceRefs : []),
      ...(matchedEnvEvents.length === 0 && !matchedScene ? fallbackEvidence : []),
    ]);

    const rawTags = asStringArray(item.dramaticTags).filter((t): t is StoryEventDramaticTag =>
      VALID_DRAMATIC_TAGS.has(t as StoryEventDramaticTag),
    );
    const rawClass = asString(item.factClassification) as StoryFactClassification;
    const factClassification: StoryFactClassification =
      rawClass === 'DIRECT_OBSERVATION' || rawClass === 'SCRIPT_FACT' || rawClass === 'AI_INFERENCE' || rawClass === 'UNKNOWN'
        ? rawClass
        : isScriptPrimary
          ? 'SCRIPT_FACT'
          : 'DIRECT_OBSERVATION';

    const directCauseObj = (item.directCause && typeof item.directCause === 'object'
      ? item.directCause
      : {}) as Record<string, unknown>;
    const causeSummary = asString(directCauseObj.summary) || null;
    const causeEpistemic = causeSummary
      ? asEpistemic(directCauseObj.epistemicStatus, 'CANDIDATE_INFERENCE')
      : 'UNKNOWN';

    const participants = asStringArray(item.participants).map((p) => {
      // 若该场次存在同名拆分覆盖，保持作用域身份一致
      const hitDlg = envelope.dialogues.find(
        (d) => d.sceneId === validSceneId && d.speakerRef === p && dialogueSpeakerOverride.has(d.dialogueId),
      );
      return hitDlg ? dialogueSpeakerOverride.get(hitDlg.dialogueId)! : p;
    });

    const epistemicStatus: EpistemicStatus =
      evidenceRefs.length === 0
        ? 'UNKNOWN'
        : asEpistemic(item.epistemicStatus, factClassification === 'AI_INFERENCE' ? 'CANDIDATE_INFERENCE' : 'FACT');

    understood.push({
      eventId: rawEventId,
      sourceEventIds: sourceEventIds.length > 0 ? sourceEventIds : matchedEnvEvents.map((e) => e.eventId),
      sceneId: validSceneId,
      timeWindow: asString(item.timeWindow) || (matchedScene?.startSec !== undefined && matchedScene?.endSec !== undefined
        ? `${matchedScene.startSec.toFixed(1)}s-${matchedScene.endSec.toFixed(1)}s`
        : matchedScene?.timeOfDay || 'UNKNOWN'),
      whatHappened: asString(item.whatHappened) || matchedEnvEvents[0]?.description || matchedScene?.title || '未记录事件详情',
      participants: [...new Set(participants)],
      directCause: {
        summary: causeSummary,
        epistemicStatus: causeEpistemic,
        evidenceRefs: causeSummary ? evidenceRefs.slice(0, 4) : [],
      },
      consequences: asStringArray(item.consequences),
      downstreamImpact: asString(item.downstreamImpact) || '待跨场综合评估',
      dramaticTags: rawTags.length > 0 ? rawTags : ['SETUP'],
      factClassification,
      trace: {
        sourceFactIds: sourceEventIds.length > 0 ? sourceEventIds : validSceneId ? [validSceneId] : [envelope.envelopeId],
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

  return understood;
}

function sanitizeDialogueSubtexts(
  rawSubtexts: unknown,
  chunkDialogues: UnifiedDialogueFact[],
  dialogueSpeakerOverride: Map<string, string>,
  envelope: UnifiedStoryFactsEnvelope,
): DialogueSubtextAnalysis[] {
  const byId = new Map(chunkDialogues.map((d) => [d.dialogueId, d]));
  const list = Array.isArray(rawSubtexts) ? (rawSubtexts as Array<Record<string, unknown>>) : [];
  const results: DialogueSubtextAnalysis[] = [];
  const covered = new Set<string>();

  for (const item of list) {
    const dlgId = asString(item.dialogueId);
    const srcDlg = byId.get(dlgId);
    if (!srcDlg) continue;
    covered.add(dlgId);

    const isUnverifiedAsr = srcDlg.verificationStatus === 'UNVERIFIED_MACHINE_ASR';
    const rawGapType = asString(item.deceptionOrConcealmentType) as SubtextIntentGapType;
    const gapType: SubtextIntentGapType = VALID_SUBTEXT_TYPES.has(rawGapType) ? rawGapType : 'UNKNOWN';
    const surfaceVsIntentGap: boolean | 'UNKNOWN' =
      item.surfaceVsIntentGap === true || item.surfaceVsIntentGap === false
        ? item.surfaceVsIntentGap
        : gapType === 'DECEPTION' || gapType === 'CONCEALMENT' || gapType === 'PROBING' || gapType === 'EVASION' || gapType === 'IRONY'
          ? true
          : gapType === 'NONE'
            ? false
            : 'UNKNOWN';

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
      contextualMeaning: asString(item.contextualMeaning) || srcDlg.text,
      trueIntent: item.trueIntent === null ? null : asString(item.trueIntent) || null,
      surfaceVsIntentGap,
      deceptionOrConcealmentType: gapType,
      actionContradiction: item.actionContradiction ? asString(item.actionContradiction) : null,
      verificationStatus: srcDlg.verificationStatus,
      trace: {
        sourceFactIds: [srcDlg.dialogueId],
        sourceId: srcDlg.meta.sourceId,
        evidenceRefs: dedupeEvidenceRefs(srcDlg.meta.evidenceRefs),
        epistemicStatus: finalEpistemic,
        authorityLevel: isUnverifiedAsr ? 'P5_EVIDENCED_AI_INFERENCE' : 'P5_EVIDENCED_AI_INFERENCE',
        scope: { level: 'dialogue', scopeId: srcDlg.dialogueId, ...(srcDlg.sceneId ? { sceneId: srcDlg.sceneId } : {}) },
        version: envelope.envelopeVersion,
        confidence: clampConfidence(item.confidence, isUnverifiedAsr ? 0.55 : 0.78),
      },
    });
  }

  // 若模型漏掉了部分对白，以低侵入未知占位补齐，绝不丢失原始证据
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
    '3. 严禁覆写 protectedUserConfirmations 中的 P1/P2 用户确认；',
    '4. 关键事实缺失时必须保留 UNKNOWN，禁止编造；',
    '5. 严格输出纯 JSON 对象，包含 rollingSummary, globalImpactDetected, segment, events, dialogueSubtexts, knowledgeStates, emotionTriggers, localUnknowns, localAmbiguities。',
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
    throw new Error(`S1 Layer2 分片 ${chunk.chunkId} 模型调用失败：${err instanceof Error ? err.message : String(err)}`);
  }

  const parsed = parseLooseJson<Record<string, unknown>>(resp.text);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`S1 Layer2 分片 ${chunk.chunkId} 模型输出无法解析为有效 JSON（拒绝伪造结果）`);
  }

  const events = sanitizeChunkEvents(
    parsed.events,
    chunk.sceneIds,
    envelope,
    dialogueSpeakerOverride,
    fallbackEvidence,
  );
  const dialogueSubtexts = sanitizeDialogueSubtexts(
    parsed.dialogueSubtexts,
    chunkDialogues,
    dialogueSpeakerOverride,
    envelope,
  );

  const rawSeg = (parsed.segment && typeof parsed.segment === 'object'
    ? parsed.segment
    : {}) as Record<string, unknown>;
  const segEvidence = dedupeEvidenceRefs([
    ...chunkScenes.flatMap((s) => s.meta.evidenceRefs),
    ...events.flatMap((e) => e.trace.evidenceRefs),
    ...fallbackEvidence,
  ]).slice(0, 8);
  const defaultSourceId = envelope.sourceSummary.sources[0]?.sourceId || envelope.envelopeId;

  const segment: NarrativeSegmentNode = {
    segmentId: asString(rawSeg.segmentId) || `SEG_${String(chunk.chunkIndex + 1).padStart(2, '0')}`,
    chunkIndex: chunk.chunkIndex,
    title: asString(rawSeg.title) || chunkScenes.map((s) => s.title).join(' / ') || chunk.chunkId,
    sceneIds: chunk.sceneIds,
    eventIds: events.map((e) => e.eventId),
    narrativeFunction: asString(rawSeg.narrativeFunction) || '推进阶段性剧情',
    openingState: asString(rawSeg.openingState) || '场次起始状态',
    turningPoint: asString(rawSeg.turningPoint) || '场次关键转折',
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

  const rawKnowledge = Array.isArray(parsed.knowledgeStates)
    ? (parsed.knowledgeStates as Array<Record<string, unknown>>)
    : [];
  const knowledgeStates: CharacterKnowledgeState[] = rawKnowledge.map((k, idx) => {
    const sceneId = asString(k.sceneId) || chunk.sceneIds[0] || 'WORK';
    const sc = chunkScenes.find((s) => s.sceneId === sceneId) ?? chunkScenes[0];
    const knows = asStringArray(k.knows);
    const doesNotKnow = asStringArray(k.doesNotKnow).filter((x) => !knows.includes(x));
    const asym = Array.isArray(k.informationAsymmetryWith)
      ? (k.informationAsymmetryWith as Array<Record<string, unknown>>)
          .map((a) => ({
            otherRef: asString(a.otherRef),
            asymmetrySummary: asString(a.asymmetrySummary),
          }))
          .filter((a) => Boolean(a.otherRef && a.asymmetrySummary))
      : [];
    return {
      stateId: asString(k.stateId) || `KS_${chunk.chunkIndex}_${idx + 1}`,
      characterRef: asString(k.characterRef) || 'UNKNOWN',
      sceneId,
      ...(asString(k.eventId) ? { eventId: asString(k.eventId) } : {}),
      knows,
      doesNotKnow,
      misconceptions: asStringArray(k.misconceptions),
      informationAsymmetryWith: asym,
      audienceKnowsMoreThanCharacter: asStringArray(k.audienceKnowsMoreThanCharacter),
      characterKnowsMoreThanAudience: asStringArray(k.characterKnowsMoreThanAudience),
      trace: {
        sourceFactIds: [sceneId, ...(asString(k.eventId) ? [asString(k.eventId)] : [])],
        sourceId: sc?.meta.sourceId || defaultSourceId,
        evidenceRefs: dedupeEvidenceRefs(sc?.meta.evidenceRefs ?? segEvidence),
        epistemicStatus: asEpistemic(k.epistemicStatus, 'CANDIDATE_INFERENCE'),
        authorityLevel: 'P5_EVIDENCED_AI_INFERENCE',
        scope: { level: 'scene', scopeId: sceneId, sceneId },
        version: envelope.envelopeVersion,
        confidence: clampConfidence(k.confidence, 0.75),
      },
    };
  });

  const rawTriggers = Array.isArray(parsed.emotionTriggers)
    ? (parsed.emotionTriggers as Array<Record<string, unknown>>)
    : [];
  const emotionTriggers: StoryEmotionTrigger[] = rawTriggers.map((t, idx) => {
    const sceneId = asString(t.sceneId) || chunk.sceneIds[0] || null;
    const triggerEventId = asString(t.triggerEventId) || events[0]?.eventId || `EV_CHUNK_${chunk.chunkIndex}`;
    const sc = chunkScenes.find((s) => s.sceneId === sceneId) ?? chunkScenes[0];
    const onset = t.onsetType === 'SUDDEN' || t.onsetType === 'GRADUAL' ? t.onsetType : 'UNKNOWN';
    const matchVal: boolean | 'UNKNOWN' =
      t.surfaceMatchesUnderlying === true || t.surfaceMatchesUnderlying === false
        ? t.surfaceMatchesUnderlying
        : 'UNKNOWN';
    return {
      triggerId: asString(t.triggerId) || `ET_${chunk.chunkIndex}_${idx + 1}`,
      characterRef: asString(t.characterRef) || 'UNKNOWN',
      sceneId,
      triggerEventId,
      emotionBefore: asString(t.emotionBefore) || 'UNKNOWN',
      emotionAfter: asString(t.emotionAfter) || 'UNKNOWN',
      onsetType: onset,
      surfaceExpression: asString(t.surfaceExpression) || 'UNKNOWN',
      underlyingEmotion: asString(t.underlyingEmotion) || 'UNKNOWN',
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
    };
  });

  const localUnknowns: StoryUnknownEntry[] = Array.isArray(parsed.localUnknowns)
    ? (parsed.localUnknowns as Array<Record<string, unknown>>).map((u, idx) => ({
        unknownId: asString(u.unknownId) || `UNK_L2_${chunk.chunkIndex}_${idx + 1}`,
        category: asString(u.category) || 'other',
        description: asString(u.description) || '局部信息不足',
        missingEvidence: asStringArray(u.missingEvidence),
        scope: {
          level: 'scene',
          scopeId: chunk.sceneIds[0] || 'WORK',
          ...(chunk.sceneIds[0] && chunk.sceneIds[0] !== 'WORK' ? { sceneId: chunk.sceneIds[0] } : {}),
        },
        epistemicStatus: 'UNKNOWN',
      }))
    : [];

  const localAmbiguities: StoryAmbiguityEntry[] = Array.isArray(parsed.localAmbiguities)
    ? (parsed.localAmbiguities as Array<Record<string, unknown>>).map((a, idx) => ({
        ambiguityId: asString(a.ambiguityId) || `AMB_L2_${chunk.chunkIndex}_${idx + 1}`,
        severity: a.severity === 'CORE' ? 'CORE' : 'SECONDARY',
        question: asString(a.question) || '局部剧情存在歧义，待确认',
        reason: asString(a.reason) || '缺少充分证据',
        affectedScopes: asStringArray(a.affectedScopes).length > 0 ? asStringArray(a.affectedScopes) : chunk.sceneIds,
        status: a.status === 'RESOLVED_BY_USER' || a.status === 'DEFERRED' ? a.status : 'OPEN',
        requiresUserConfirmation: a.severity === 'CORE' || a.requiresUserConfirmation === true,
      }))
    : [];

  const payload: LocalChunkCachedPayload = {
    chunkIndex: chunk.chunkIndex,
    chunkId: chunk.chunkId,
    sceneIds: chunk.sceneIds,
    scopeDigest,
    modelEngine: resp.engine,
    processedAt: new Date().toISOString(),
    rollingSummary: asString(parsed.rollingSummary) || `${segment.title}：${segment.endingState}`,
    globalImpactDetected: parsed.globalImpactDetected === true,
    events,
    segment,
    knowledgeStates,
    emotionTriggers,
    localUnknowns,
    localAmbiguities,
  };

  const artifactPath = persistStoryChunkCache(activeRoot, workKey, chunk.chunkIndex, scopeDigest, payload);
  return { payload, reusedFromCache: false, artifactPath };
}

// ---- Layer 3：跨场景关系、演变与反转推理 ------------------------------------

async function runLayer3CrossScene(params: {
  envelope: UnifiedStoryFactsEnvelope;
  chunkOutputs: LocalChunkCachedPayload[];
  scopedEntities: ScopedEntitySeed[];
  protectedDecisions: Array<{ key: string; authorityLevel: AuthorityLevel; value: unknown; description: string }>;
  activeRoot: string;
  modelInvoker: WholeStoryModelInvoker;
  fallbackEvidence: EvidenceRef[];
}): Promise<CrossSceneReasoningOutput> {
  const { envelope, chunkOutputs, scopedEntities, protectedDecisions, activeRoot, modelInvoker, fallbackEvidence } =
    params;

  const allEvents = chunkOutputs.flatMap((c) => c.events);
  const eventById = new Map(allEvents.map((e) => [e.eventId, e]));
  const visualOrCandidateIds = new Set([
    ...envelope.visualCharacterInstances.map((v) => v.visualInstanceId),
    ...envelope.characterIdentityCandidates.map((c) => c.candidateId),
  ]);
  const defaultSourceId = envelope.sourceSummary.sources[0]?.sourceId || envelope.envelopeId;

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
    '1. 绝不把镜头或事件的时间先后（BEFORE）直接推断为因果关系（CAUSES）；缺乏直接因果证据时必须标 BEFORE 且 isTemporalOnly=true；',
    '2. 涉及 VISUAL_INSTANCE / IDENTITY_CANDIDATE 的关系必须标记 isFormalRelation=false；',
    '3. 存在双源冲突或关键事实未知时必须诚实登记 unknowns/ambiguities，绝不臆造真相；',
    '4. 严格输出纯 JSON 对象，包含 eventRelations, relationshipEvolution, knowledgeStates, plotTwists, unknowns, ambiguities。',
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
    throw new Error(`S1 Layer3 跨场推理模型调用失败：${err instanceof Error ? err.message : String(err)}`);
  }

  const parsed = parseLooseJson<Record<string, unknown>>(resp.text);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('S1 Layer3 跨场推理模型输出无法解析为有效 JSON（拒绝伪造结果）');
  }

  const unknowns: StoryUnknownEntry[] = Array.isArray(parsed.unknowns)
    ? (parsed.unknowns as Array<Record<string, unknown>>).map((u, idx) => ({
        unknownId: asString(u.unknownId) || `UNK_L3_${idx + 1}`,
        category: asString(u.category) || 'plot_causality',
        description: asString(u.description) || '跨场因果证据不足',
        missingEvidence: asStringArray(u.missingEvidence),
        scope: { level: 'work', scopeId: 'WORK' },
        epistemicStatus: 'UNKNOWN',
      }))
    : [];

  // 事件关系防伪因果清洗
  const rawRels = Array.isArray(parsed.eventRelations)
    ? (parsed.eventRelations as Array<Record<string, unknown>>)
    : [];
  const eventRelations: UnderstoodEventRelation[] = [];
  for (let i = 0; i < rawRels.length; i += 1) {
    const r = rawRels[i];
    const sourceEventId = asString(r.sourceEventId);
    const targetEventId = asString(r.targetEventId);
    if (!sourceEventId || !targetEventId || sourceEventId === targetEventId) continue;
    if (!eventById.has(sourceEventId) || !eventById.has(targetEventId)) continue;

    const srcEv = eventById.get(sourceEventId)!;
    const tgtEv = eventById.get(targetEventId)!;
    let relType: StoryEventRelationType = VALID_RELATION_TYPES.has(asString(r.relationType) as StoryEventRelationType)
      ? (asString(r.relationType) as StoryEventRelationType)
      : 'BEFORE';
    let isTemporalOnly = r.isTemporalOnly === true || relType === 'BEFORE';
    const rationale = asString(r.rationale);
    const evidenceRefs = dedupeEvidenceRefs([...srcEv.trace.evidenceRefs, ...tgtEv.trace.evidenceRefs]);

    // 铁律护栏：禁止把纯时间先后或无证据理由标成 CAUSES
    const looksTemporalOnly =
      isTemporalOnly ||
      !rationale ||
      evidenceRefs.length === 0 ||
      (/先后|紧接着|随后出现|时间顺序/.test(rationale) && !/因为|导致|促使|触发|为了|由于/.test(rationale));
    if (relType === 'CAUSES' && looksTemporalOnly) {
      relType = 'BEFORE';
      isTemporalOnly = true;
      unknowns.push({
        unknownId: `UNK_CAUSAL_GUARD_${sourceEventId}_${targetEventId}`,
        category: 'plot_causality',
        description: `事件 ${sourceEventId} 与 ${targetEventId} 缺少独立因果证据，已降级保持为时间先后（BEFORE）`,
        missingEvidence: ['causal_evidence'],
        scope: { level: 'event', scopeId: targetEventId },
        epistemicStatus: 'UNKNOWN',
      });
    }

    const epistemicStatus: EpistemicStatus =
      relType === 'BEFORE'
        ? 'FACT'
        : asEpistemic(r.epistemicStatus, 'CANDIDATE_INFERENCE');

    eventRelations.push({
      relationId: asString(r.relationId) || `EREL_${String(i + 1).padStart(2, '0')}`,
      sourceEventId,
      targetEventId,
      relationType: relType,
      rationale: rationale || (relType === 'BEFORE' ? '时间轴先后发生' : '基于跨场证据推断'),
      isTemporalOnly,
      trace: {
        sourceFactIds: [sourceEventId, targetEventId],
        sourceId: srcEv.trace.sourceId || defaultSourceId,
        evidenceRefs: evidenceRefs.length > 0 ? evidenceRefs : fallbackEvidence.slice(0, 2),
        epistemicStatus,
        authorityLevel: relType === 'BEFORE' ? srcEv.trace.authorityLevel : 'P5_EVIDENCED_AI_INFERENCE',
        scope: { level: 'event', scopeId: `${sourceEventId}->${targetEventId}` },
        version: envelope.envelopeVersion,
        confidence: clampConfidence(r.confidence, relType === 'BEFORE' ? 0.95 : 0.75),
      },
    });
  }

  // 人物关系演变
  const rawRelEvos = Array.isArray(parsed.relationshipEvolution)
    ? (parsed.relationshipEvolution as Array<Record<string, unknown>>)
    : [];
  const relationshipEvolution: RelationshipEvolutionNode[] = rawRelEvos.map((re, idx) => {
    const fromRef = asString(re.fromRef) || 'UNKNOWN';
    const toRef = asString(re.toRef) || 'UNKNOWN';
    const involvesVisual = visualOrCandidateIds.has(fromRef) || visualOrCandidateIds.has(toRef);
    const stageSceneId = asString(re.stageSceneId) || envelope.scenes[0]?.sceneId || 'WORK';
    const sc = envelope.scenes.find((s) => s.sceneId === stageSceneId);
    const rawTension = asString(re.tensionLevel);
    const tensionLevel: RelationshipEvolutionNode['tensionLevel'] =
      rawTension === 'LOW' || rawTension === 'MEDIUM' || rawTension === 'HIGH' || rawTension === 'BREAKING'
        ? rawTension
        : 'UNKNOWN';

    return {
      evolutionId: asString(re.evolutionId) || `REVO_${String(idx + 1).padStart(2, '0')}`,
      fromRef,
      toRef,
      isFormalRelation: involvesVisual ? false : re.isFormalRelation !== false,
      stageSceneId,
      ...(asString(re.triggerEventId) && eventById.has(asString(re.triggerEventId))
        ? { triggerEventId: asString(re.triggerEventId) }
        : {}),
      beforeState: asString(re.beforeState) || 'UNKNOWN',
      afterState: asString(re.afterState) || 'UNKNOWN',
      tensionLevel,
      impactOnSubsequentPlot: asString(re.impactOnSubsequentPlot) || '待后续剧情进一步揭示',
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

  // 跨场补充信息状态
  const rawKs = Array.isArray(parsed.knowledgeStates)
    ? (parsed.knowledgeStates as Array<Record<string, unknown>>)
    : [];
  const knowledgeStates: CharacterKnowledgeState[] = rawKs.map((k, idx) => {
    const sceneId = asString(k.sceneId) || envelope.scenes[0]?.sceneId || 'WORK';
    const sc = envelope.scenes.find((s) => s.sceneId === sceneId);
    const knows = asStringArray(k.knows);
    const doesNotKnow = asStringArray(k.doesNotKnow).filter((x) => !knows.includes(x));
    const asym = Array.isArray(k.informationAsymmetryWith)
      ? (k.informationAsymmetryWith as Array<Record<string, unknown>>)
          .map((a) => ({ otherRef: asString(a.otherRef), asymmetrySummary: asString(a.asymmetrySummary) }))
          .filter((a) => Boolean(a.otherRef && a.asymmetrySummary))
      : [];
    return {
      stateId: asString(k.stateId) || `KS_L3_${idx + 1}`,
      characterRef: asString(k.characterRef) || 'UNKNOWN',
      sceneId,
      ...(asString(k.eventId) && eventById.has(asString(k.eventId)) ? { eventId: asString(k.eventId) } : {}),
      knows,
      doesNotKnow,
      misconceptions: asStringArray(k.misconceptions),
      informationAsymmetryWith: asym,
      audienceKnowsMoreThanCharacter: asStringArray(k.audienceKnowsMoreThanCharacter),
      characterKnowsMoreThanAudience: asStringArray(k.characterKnowsMoreThanAudience),
      trace: {
        sourceFactIds: [sceneId],
        sourceId: sc?.meta.sourceId || defaultSourceId,
        evidenceRefs: dedupeEvidenceRefs(sc?.meta.evidenceRefs ?? fallbackEvidence.slice(0, 2)),
        epistemicStatus: asEpistemic(k.epistemicStatus, 'CANDIDATE_INFERENCE'),
        authorityLevel: 'P5_EVIDENCED_AI_INFERENCE',
        scope: { level: 'scene', scopeId: sceneId, ...(sc ? { sceneId: sc.sceneId } : {}) },
        version: envelope.envelopeVersion,
        confidence: clampConfidence(k.confidence, 0.76),
      },
    };
  });

  // 反转与伏笔
  const rawTwists = Array.isArray(parsed.plotTwists)
    ? (parsed.plotTwists as Array<Record<string, unknown>>)
    : [];
  const plotTwists: PlotTwistOrRevelation[] = rawTwists.map((t, idx) => {
    const triggerEventId =
      asString(t.triggerEventId) && eventById.has(asString(t.triggerEventId))
        ? asString(t.triggerEventId)
        : allEvents[allEvents.length - 1]?.eventId || 'EV_UNKNOWN';
    const trigEv = eventById.get(triggerEventId);
    const kind =
      t.kind === 'TWIST' || t.kind === 'REVELATION' || t.kind === 'FORESHADOW_PAYOFF' || t.kind === 'SUSPENSE_HOLD'
        ? t.kind
        : 'REVELATION';
    return {
      itemId: asString(t.itemId) || `TWIST_${String(idx + 1).padStart(2, '0')}`,
      kind,
      sceneId: asString(t.sceneId) || trigEv?.sceneId || null,
      triggerEventId,
      summary: asString(t.summary) || '关键剧情揭示',
      priorExpectation: asString(t.priorExpectation) || '此前预期',
      newTruth: asString(t.newTruth) || '揭示的新事实',
      affectedCharacterRefs: asStringArray(t.affectedCharacterRefs),
      trace: {
        sourceFactIds: [triggerEventId],
        sourceId: trigEv?.trace.sourceId || defaultSourceId,
        evidenceRefs: dedupeEvidenceRefs(trigEv?.trace.evidenceRefs ?? fallbackEvidence.slice(0, 3)),
        epistemicStatus: asEpistemic(t.epistemicStatus, 'CANDIDATE_INFERENCE'),
        authorityLevel: 'P5_EVIDENCED_AI_INFERENCE',
        scope: { level: 'event', scopeId: triggerEventId, ...(trigEv?.sceneId ? { sceneId: trigEv.sceneId } : {}) },
        version: envelope.envelopeVersion,
        confidence: clampConfidence(t.confidence, 0.78),
      },
    };
  });

  const ambiguities: StoryAmbiguityEntry[] = Array.isArray(parsed.ambiguities)
    ? (parsed.ambiguities as Array<Record<string, unknown>>).map((a, idx) => ({
        ambiguityId: asString(a.ambiguityId) || `AMB_L3_${idx + 1}`,
        severity: a.severity === 'CORE' ? 'CORE' : 'SECONDARY',
        question: asString(a.question) || '跨场剧情逻辑存在歧义',
        reason: asString(a.reason) || '跨场证据不完整',
        affectedScopes: asStringArray(a.affectedScopes),
        status: a.status === 'RESOLVED_BY_USER' || a.status === 'DEFERRED' ? a.status : 'OPEN',
        requiresUserConfirmation: a.severity === 'CORE' || a.requiresUserConfirmation === true,
      }))
    : [];

  return {
    eventRelations,
    relationshipEvolution,
    knowledgeStates,
    plotTwists,
    unknowns,
    ambiguities,
    modelEngine: resp.engine,
  };
}

// ---- Layer 4：全局故事综合 --------------------------------------------------

async function runLayer4GlobalSynthesis(params: {
  envelope: UnifiedStoryFactsEnvelope;
  chunkOutputs: LocalChunkCachedPayload[];
  crossScene: CrossSceneReasoningOutput;
  scopedEntities: ScopedEntitySeed[];
  protectedDecisions: Array<{ key: string; authorityLevel: AuthorityLevel; value: unknown; description: string }>;
  activeRoot: string;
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
    '2. 严禁覆盖 protectedUserConfirmations 中的 P1/P2 用户确认；',
    '3. 关键未知事实保持 UNKNOWN，不给出确定性 FACT 幻觉结论；',
    '4. 严格输出纯 JSON 对象，包含 overview, arcs, characterProfiles, unknowns, ambiguities。',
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
    throw new Error(`S1 Layer4 全局综合模型调用失败：${err instanceof Error ? err.message : String(err)}`);
  }

  const parsed = parseLooseJson<Record<string, unknown>>(resp.text);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('S1 Layer4 全局综合模型输出无法解析为有效 JSON（拒绝伪造结果）');
  }

  const rawOv = (parsed.overview && typeof parsed.overview === 'object'
    ? parsed.overview
    : {}) as Record<string, unknown>;
  const rawDramatic = (rawOv.dramaticStructure && typeof rawOv.dramaticStructure === 'object'
    ? rawOv.dramaticStructure
    : {}) as Record<string, unknown>;
  const rawCont = (rawOv.episodeContinuity && typeof rawOv.episodeContinuity === 'object'
    ? rawOv.episodeContinuity
    : {}) as Record<string, unknown>;
  const rawSceneFns = Array.isArray(rawOv.sceneFunctions)
    ? (rawOv.sceneFunctions as Array<Record<string, unknown>>)
    : [];

  const sceneFunctions = envelope.scenes.map((sc) => {
    const hit = rawSceneFns.find((f) => asString(f.sceneId) === sc.sceneId);
    return {
      sceneId: sc.sceneId,
      narrativeRole: asString(hit?.narrativeRole) || '叙事推进',
      storyContribution: asString(hit?.storyContribution) || sc.title,
      evidenceRefs: dedupeEvidenceRefs(sc.meta.evidenceRefs),
    };
  });

  const overview: StoryOverview = {
    logline: asString(rawOv.logline) || `《${envelope.identity.workDisplayName}》全剧剧情理解`,
    backgroundAndSetting: asString(rawOv.backgroundAndSetting) || 'UNKNOWN',
    corePremise: asString(rawOv.corePremise) || 'UNKNOWN',
    mainPlotline: asString(rawOv.mainPlotline) || chunkOutputs.map((c) => c.rollingSummary).join(' → '),
    subPlotlines: asStringArray(rawOv.subPlotlines),
    dramaticStructure: {
      setup: asString(rawDramatic.setup) || 'UNKNOWN',
      development: asString(rawDramatic.development) || 'UNKNOWN',
      conflict: asString(rawDramatic.conflict) || 'UNKNOWN',
      climax: asString(rawDramatic.climax) || 'UNKNOWN',
      resolution: asString(rawDramatic.resolution) || 'UNKNOWN',
    },
    episodeContinuity: {
      previousEpisodeLink: rawCont.previousEpisodeLink ? asString(rawCont.previousEpisodeLink) : null,
      nextEpisodeHook: rawCont.nextEpisodeHook ? asString(rawCont.nextEpisodeHook) : null,
      continuityNotes: asStringArray(rawCont.continuityNotes),
    },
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

  const rawArcs = Array.isArray(parsed.arcs) ? (parsed.arcs as Array<Record<string, unknown>>) : [];
  const arcs: StoryArc[] = rawArcs.map((a, idx) => {
    const arcType = a.arcType === 'MAIN' || a.arcType === 'SUBPLOT' || a.arcType === 'CHARACTER' ? a.arcType : 'MAIN';
    const goalEvolution = Array.isArray(a.goalEvolution)
      ? (a.goalEvolution as Array<Record<string, unknown>>).map((g) => {
          const st = asString(g.status);
          const validStatus: StoryArc['goalEvolution'][number]['status'] =
            st === 'PURSUING' || st === 'BLOCKED' || st === 'SHIFTED' || st === 'ACHIEVED' || st === 'FAILED'
              ? st
              : 'UNKNOWN';
          return {
            sceneId: asString(g.sceneId) || envelope.scenes[0]?.sceneId || 'WORK',
            goal: asString(g.goal) || 'UNKNOWN',
            status: validStatus,
          };
        })
      : [];
    return {
      arcId: asString(a.arcId) || `ARC_${String(idx + 1).padStart(2, '0')}`,
      arcType,
      title: asString(a.title) || `故事线 ${idx + 1}`,
      protagonistRefs: asStringArray(a.protagonistRefs),
      goalEvolution,
      turningEventIds: asStringArray(a.turningEventIds),
      trace: {
        sourceFactIds: asStringArray(a.turningEventIds).length > 0 ? asStringArray(a.turningEventIds) : ['WORK'],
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

  // 人物画像：严格以 scopedEntities 为基准，防视觉实例升级 & 防同名跨场误合并
  const rawProfiles = Array.isArray(parsed.characterProfiles)
    ? (parsed.characterProfiles as Array<Record<string, unknown>>)
    : [];
  const profileByScopedKey = new Map<string, Record<string, unknown>>();
  const profileByRef = new Map<string, Record<string, unknown>>();
  for (const rp of rawProfiles) {
    const sk = asString(rp.sceneScopedIdentityKey);
    const er = asString(rp.entityRef);
    if (sk) profileByScopedKey.set(sk, rp);
    if (er && !profileByRef.has(er)) profileByRef.set(er, rp);
  }

  const characterProfiles: UnderstoodCharacterProfile[] = scopedEntities.map((seed) => {
    const modelProfile =
      profileByScopedKey.get(seed.sceneScopedIdentityKey) ??
      profileByRef.get(seed.entityRef) ??
      {};

    // 铁律：视觉实例 / 身份候选绝不可被模型改成 FORMAL_CHARACTER
    const enforcedKind: StoryEntityKind = visualIds.has(seed.entityRef)
      ? 'VISUAL_INSTANCE'
      : candidateIds.has(seed.entityRef)
        ? 'IDENTITY_CANDIDATE'
        : seed.entityKind;

    const rawGoal = (modelProfile.currentGoal && typeof modelProfile.currentGoal === 'object'
      ? modelProfile.currentGoal
      : {}) as Record<string, unknown>;
    const goalSummary = enforcedKind === 'VISUAL_INSTANCE' || enforcedKind === 'IDENTITY_CANDIDATE'
      ? (asString(rawGoal.summary) || null)
      : (asString(rawGoal.summary) || null);

    const goalChanges = Array.isArray(modelProfile.goalChanges)
      ? (modelProfile.goalChanges as Array<Record<string, unknown>>).map((gc) => ({
          sceneId: asString(gc.sceneId) || seed.sceneIds[0] || 'WORK',
          ...(asString(gc.triggerEventId) ? { triggerEventId: asString(gc.triggerEventId) } : {}),
          beforeGoal: asString(gc.beforeGoal) || 'UNKNOWN',
          afterGoal: asString(gc.afterGoal) || 'UNKNOWN',
          epistemicStatus: asEpistemic(gc.epistemicStatus, 'CANDIDATE_INFERENCE'),
        }))
      : [];

    const trueAttitudes = Array.isArray(modelProfile.trueAttitudes)
      ? (modelProfile.trueAttitudes as Array<Record<string, unknown>>).map((ta) => ({
          targetRef: asString(ta.targetRef) || 'UNKNOWN',
          surfaceAttitude: asString(ta.surfaceAttitude) || 'UNKNOWN',
          trueAttitude: asString(ta.trueAttitude) || 'UNKNOWN',
          evidenceRefs: seed.evidenceRefs.slice(0, 3),
          epistemicStatus: asEpistemic(ta.epistemicStatus, 'CANDIDATE_INFERENCE'),
        }))
      : [];

    const motives = Array.isArray(modelProfile.motives)
      ? (modelProfile.motives as Array<Record<string, unknown>>).map((m) => ({
          motive: asString(m.motive) || 'UNKNOWN',
          epistemicStatus: asEpistemic(m.epistemicStatus, 'CANDIDATE_INFERENCE'),
          evidenceRefs: seed.evidenceRefs.slice(0, 3),
        }))
      : [];

    return {
      entityRef: seed.entityRef,
      entityKind: enforcedKind,
      displayName: seed.displayName,
      sceneScopedIdentityKey: seed.sceneScopedIdentityKey,
      currentGoal: {
        summary: goalSummary,
        epistemicStatus: goalSummary ? asEpistemic(rawGoal.epistemicStatus, 'CANDIDATE_INFERENCE') : 'UNKNOWN',
      },
      goalChanges,
      coreConflicts: asStringArray(modelProfile.coreConflicts),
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

  const unknowns: StoryUnknownEntry[] = Array.isArray(parsed.unknowns)
    ? (parsed.unknowns as Array<Record<string, unknown>>).map((u, idx) => ({
        unknownId: asString(u.unknownId) || `UNK_L4_${idx + 1}`,
        category: asString(u.category) || 'other',
        description: asString(u.description) || '全局信息不完整',
        missingEvidence: asStringArray(u.missingEvidence),
        scope: { level: 'work', scopeId: 'WORK' },
        epistemicStatus: 'UNKNOWN',
      }))
    : [];

  const ambiguities: StoryAmbiguityEntry[] = Array.isArray(parsed.ambiguities)
    ? (parsed.ambiguities as Array<Record<string, unknown>>).map((a, idx) => ({
        ambiguityId: asString(a.ambiguityId) || `AMB_L4_${idx + 1}`,
        severity: a.severity === 'CORE' ? 'CORE' : 'SECONDARY',
        question: asString(a.question) || '全局剧情存在待确认歧义',
        reason: asString(a.reason) || '证据不足或冲突',
        affectedScopes: asStringArray(a.affectedScopes),
        status: a.status === 'RESOLVED_BY_USER' || a.status === 'DEFERRED' ? a.status : 'OPEN',
        requiresUserConfirmation: a.severity === 'CORE' || a.requiresUserConfirmation === true,
      }))
    : [];

  return {
    overview,
    arcs,
    characterProfiles,
    unknowns,
    ambiguities,
    modelEngine: resp.engine,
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

      // 若调用方指定了 targetScopes 且未命中当前分片，允许复用同 digest 缓存；若命中且 forceGlobalReeval 则重算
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

    // 汇总歧义项（去重）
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
    for (const a of [
      ...chunkOutputs.flatMap((c) => c.localAmbiguities),
      ...crossScene.ambiguities,
      ...globalSynth.ambiguities,
    ]) {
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

    // Layer 5：确定性质量校验与独立持久化
    const validation = validateStoryUnderstandingGraph(draftGraph, envelope);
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
        `全剧理解已完成但存在待用户确认项（${warnings.join('；')}），已阻断下游继续生成`,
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
      reason: `S1 五层完整剧情理解通过（共 ${plannedChunks.length} 分片，新算 ${freshChunkCount} / 复用 ${reusedChunkCount}，校验 10 项全通过）`,
    });
    r.modelRef = modelRef;
    return r;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = /无法解析为有效 JSON/.test(message) ? 'MODEL_INVALID_JSON' : 'MODEL_INVOCATION_FAILED';
    return failResult(manifest, message, code, 1);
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
