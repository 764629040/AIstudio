/**
 * AI 导演 · 统一剧情事实信封（UnifiedStoryFactsEnvelope）与权威/证据双维度契约（V2 阶段 A2）。
 *
 * 核心原则：
 * 1. 权威等级（AuthorityLevel: P1..P6）与证据状态（EpistemicStatus: FACT / CANDIDATE_INFERENCE / UNKNOWN）
 *    是严格独立的两个维度，绝不合并、绝不互相替代；
 * 2. 所有重要事实都必须携带完整的来源追踪元数据：
 *    epistemicStatus, authorityLevel, sourceType, sourceId, evidenceRefs, version, scope, confidence；
 * 3. 反推视觉人物实例（VI）与身份候选（CC）永不自动升级为正式人物或正式关系；
 * 4. 镜头先后顺序（BEFORE）永不自动升级为因果关系（CAUSES）；
 * 5. 缺证据保持 UNKNOWN，原始剧本与反推冲突时保留双方来源，绝不静默覆盖。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ResolvedWorkIdentity, WorkKind } from './project-identity.ts';

export const FACTS_ENVELOPE_SCHEMA_VERSION = 'aistudio.story_facts_envelope.v2' as const;

// ---- 双独立维度：证据状态 vs 权威等级 ---------------------------------------

/** 证据状态维度（是否被直接证据支撑）：独立于权威等级。 */
export type EpistemicStatus = 'FACT' | 'CANDIDATE_INFERENCE' | 'UNKNOWN';

/**
 * 权威优先级维度（冲突裁决与覆盖保护用）：
 * P1 当前明确用户意图 > P2 用户确认 > P3 原始剧本及正式素材 > P4 反推直接观察 > P5 有证据的 AI 推断 > P6 低证据猜测
 */
export type AuthorityLevel =
  | 'P1_CURRENT_USER_INTENT'
  | 'P2_USER_CONFIRMATION'
  | 'P3_ORIGINAL_SCRIPT_OR_OFFICIAL_ASSET'
  | 'P4_REVERSE_DIRECT_OBSERVATION'
  | 'P5_EVIDENCED_AI_INFERENCE'
  | 'P6_LOW_EVIDENCE_GUESS';

export const AUTHORITY_RANK: Record<AuthorityLevel, number> = {
  P1_CURRENT_USER_INTENT: 1,
  P2_USER_CONFIRMATION: 2,
  P3_ORIGINAL_SCRIPT_OR_OFFICIAL_ASSET: 3,
  P4_REVERSE_DIRECT_OBSERVATION: 4,
  P5_EVIDENCED_AI_INFERENCE: 5,
  P6_LOW_EVIDENCE_GUESS: 6,
};

/** 比较两个权威等级：返回负数表示 a 优先级高于 b，0 表示同级，正数表示 b 更高。 */
export function compareAuthority(a: AuthorityLevel, b: AuthorityLevel): number {
  return AUTHORITY_RANK[a] - AUTHORITY_RANK[b];
}

/**
 * 判定 incoming 权威等级是否允许覆盖 existing：
 * - P1 可以更新 P1 或任何低优先级（最新用户指令优先于旧确认）；
 * - P2 可以更新 P2..P6（用户确认优先于剧本/反推/AI推断）；
 * - P4（反推）绝不允许静默覆盖 P3（原始剧本）或 P1/P2（用户确认）；
 * - P5/P6（AI 推断/猜测）绝不允许静默覆盖 P1/P2/P3/P4。
 */
export function canOverrideAuthority(incoming: AuthorityLevel, existing: AuthorityLevel): boolean {
  if (incoming === 'P1_CURRENT_USER_INTENT') return true;
  if (incoming === 'P2_USER_CONFIRMATION') {
    return AUTHORITY_RANK[existing] >= AUTHORITY_RANK.P2_USER_CONFIRMATION;
  }
  // P3 正式剧本可更新同级 P3 或更低级 P5/P6，但不得覆写用户 P1/P2
  if (incoming === 'P3_ORIGINAL_SCRIPT_OR_OFFICIAL_ASSET') {
    return AUTHORITY_RANK[existing] >= AUTHORITY_RANK.P3_ORIGINAL_SCRIPT_OR_OFFICIAL_ASSET;
  }
  // P4 反推直接观察、P5 AI 推断、P6 猜测均不得静默覆盖更高权威（尤其是 P1/P2/P3）
  return AUTHORITY_RANK[incoming] < AUTHORITY_RANK[existing];
}

// ---- 来源追踪与作用域 -------------------------------------------------------

export type FactSourceType =
  | 'user_direct_instruction'
  | 'user_confirmation'
  | 'original_script'
  | 'official_asset'
  | 'reverse_analysis_json'
  | 'reverse_shot_boundary'
  | 'reverse_scene_segmentation'
  | 'reverse_dialogue_asr'
  | 'reverse_prosody'
  | 'reverse_story_beat'
  | 'reverse_character_continuity'
  | 'reverse_plot_understanding'
  | 'ai_inference';

export type FactScopeLevel = 'work' | 'scene' | 'shot' | 'character' | 'event' | 'dialogue' | 'setting';

export interface FactScope {
  level: FactScopeLevel;
  /** 标准化作用域键，如 WORK / SCN_01 / S03 / CHAR_lin / EV_01 / DLG_02。 */
  scopeId: string;
  sceneId?: string;
  shotId?: string;
}

export interface EvidenceRef {
  evidenceId: string;
  sourceType: FactSourceType;
  sourceId: string;
  /** 精确位置引用，如 `script.md:L12-L16`、`story_beats.json#EV_01`、`shot:S03@4.2-7.5s`。 */
  locator: string;
  filePath?: string;
  sha256?: string;
  excerpt?: string;
  timeRangeSec?: [number, number];
}

export interface FactRecordMeta {
  epistemicStatus: EpistemicStatus;
  authorityLevel: AuthorityLevel;
  sourceType: FactSourceType;
  sourceId: string;
  evidenceRefs: EvidenceRef[];
  version: number;
  scope: FactScope;
  confidence?: number;
  updatedAt: string;
  unknownReason?: string;
}

export interface SourceArtifactFingerprint {
  sourceId: string;
  sourceType: FactSourceType;
  label: string;
  filePath?: string;
  sha256: string;
  byteLength: number;
  version: string;
  capturedAt: string;
}

// ---- 统一事实实体结构 -------------------------------------------------------

export interface UnifiedShotFact {
  shotId: string;
  shotIndex: number;
  sceneId: string | null;
  startSec: number;
  endSec: number;
  durationSec: number;
  framePath?: string;
  frameSha256?: string;
  meta: FactRecordMeta;
}

export interface UnifiedSceneFact {
  sceneId: string;
  sceneIndex: number;
  title: string;
  location: string | null;
  timeOfDay: string | null;
  startSec?: number;
  endSec?: number;
  shotIds: string[];
  summary?: string;
  rawTextExcerpt?: string;
  contentHash: string;
  meta: FactRecordMeta;
}

/** 正式角色事实（仅来源于原始剧本或 P1/P2 用户确认；反推 VI 永不自动进入此处）。 */
export interface UnifiedCharacterFact {
  characterId: string;
  name: string;
  aliases: string[];
  roleDescription?: string;
  traits: string[];
  meta: FactRecordMeta;
}

/** 反推视觉人物实例（严格隔离于正式角色；promotedToFormalCharacter 恒为 false）。 */
export interface UnifiedVisualInstanceFact {
  visualInstanceId: string;
  shotId: string;
  sceneId: string | null;
  timestampSec: number;
  framePath?: string;
  frameSha256?: string;
  visibilityStatus: string;
  /** 不变式护栏：反推视觉实例永不自动升级为正式角色身份。 */
  promotedToFormalCharacter: false;
  meta: FactRecordMeta;
}

/** 反推人物身份候选（CC_xxx，最多为 CANDIDATE_INFERENCE，永不自动当作正式人物关系）。 */
export interface UnifiedIdentityCandidateFact {
  candidateId: string;
  visualInstanceIds: string[];
  /** 不变式护栏：除非用户显式 P1/P2 确认，否则不得绑定为正式角色名。 */
  boundFormalCharacterId: string | null;
  meta: FactRecordMeta;
}

export interface UnifiedRelationFact {
  relationId: string;
  fromRef: string;
  toRef: string;
  relationType: string;
  description: string;
  /** true 表示正式角色关系（仅来自 P1/P2/P3）；false 表示反推连续性/共现候选。 */
  isFormalRelation: boolean;
  meta: FactRecordMeta;
}

export interface UnifiedDialogueFact {
  dialogueId: string;
  sceneId: string | null;
  shotIds: string[];
  speakerRef: string | null;
  speakerEpistemicStatus: EpistemicStatus;
  text: string;
  deliveryCue?: string | null;
  startSec?: number;
  endSec?: number;
  /** 对白核验状态：区分原始剧本、人工核对确认、未经人工核对的机器 ASR 转写。 */
  verificationStatus?: 'SCRIPT_ORIGINAL' | 'HUMAN_VERIFIED' | 'UNVERIFIED_MACHINE_ASR';
  /** 机器 ASR 来源与不确定性说明（仅反推 ASR 场景存在）。 */
  asrMeta?: {
    machineGenerated: boolean;
    humanVerified: boolean;
    engine?: string;
    uncertaintyNote?: string;
  };
  meta: FactRecordMeta;
}

export interface UnifiedActionFact {
  actionId: string;
  sceneId: string | null;
  shotIds: string[];
  actorRef: string | null;
  actorEpistemicStatus: EpistemicStatus;
  description: string;
  targetRef?: string | null;
  /** 动作文本中提及（含引号内或非主语/非直接承受者）的人物引用，严格区分于动作执行者 actorRef。 */
  mentionedCharacterRefs?: string[];
  startSec?: number;
  endSec?: number;
  meta: FactRecordMeta;
}

export interface UnifiedEventFact {
  eventId: string;
  sceneId: string | null;
  shotIds: string[];
  eventType: string;
  description: string;
  participants: string[];
  dialogueIds: string[];
  startSec?: number;
  endSec?: number;
  /** 仅当有直接剧本/用户证据时才记录因果；镜头先后只允许记为 temporalPrecedes。 */
  temporalPrecedesEventIds: string[];
  causalRelations: Array<{
    targetEventId: string;
    relationType: 'BEFORE' | 'CAUSES' | 'ENABLES' | 'REVEALS' | 'CONFLICTS' | 'UNKNOWN';
    epistemicStatus: EpistemicStatus;
    evidenceRefs: EvidenceRef[];
  }>;
  meta: FactRecordMeta;
}

export interface UnifiedUserSettingFact {
  settingId: string;
  key: string;
  value: unknown;
  description: string;
  meta: FactRecordMeta;
}

export interface UnifiedUnknownItem {
  unknownId: string;
  category: 'audio' | 'speaker' | 'character_identity' | 'character_relation' | 'plot_causality' | 'timeline' | 'other';
  scope: FactScope;
  description: string;
  missingEvidence: string[];
  epistemicStatus: 'UNKNOWN';
  sourceType: FactSourceType;
  sourceId: string;
}

export interface UnifiedAmbiguityItem {
  ambiguityId: string;
  /** CORE 影响核心剧情，必须由用户确认或阻断相关任务；SECONDARY 不影响当前任务可暂存。 */
  severity: 'CORE' | 'SECONDARY';
  question: string;
  reason: string;
  affectedScopes: string[];
  /** 受此歧义阻断的能力标签（空数组表示影响整个故事理解/创作下游）。 */
  blockingCapabilities: string[];
  candidateOptions?: string[];
  status: 'OPEN' | 'RESOLVED_BY_USER' | 'DEFERRED';
  resolvedByConfirmationId?: string;
  evidenceRefs: EvidenceRef[];
}

export interface UnifiedFactConflict {
  conflictId: string;
  key: string;
  scope: FactScope;
  description: string;
  retainedSide: {
    value: unknown;
    authorityLevel: AuthorityLevel;
    epistemicStatus: EpistemicStatus;
    sourceType: FactSourceType;
    sourceId: string;
    evidenceRefs: EvidenceRef[];
  };
  conflictingSide: {
    value: unknown;
    authorityLevel: AuthorityLevel;
    epistemicStatus: EpistemicStatus;
    sourceType: FactSourceType;
    sourceId: string;
    evidenceRefs: EvidenceRef[];
  };
  resolution: 'PRESERVED_BOTH_SOURCES' | 'BLOCKED_LOWER_AUTHORITY_OVERWRITE';
  detectedAt: string;
}

export interface EnvelopeIntegrityChecks {
  noVisualInstanceAutoPromoted: boolean;
  noCandidatePromotedToFormalRelation: boolean;
  noTemporalPromotedToCausal: boolean;
  noAiGuessDisguisedAsScriptFact: boolean;
  missingEvidenceKeptUnknown: boolean;
  scriptNotOverwrittenByReverse: boolean;
}

export interface UnifiedStoryFactsEnvelope {
  schemaVersion: typeof FACTS_ENVELOPE_SCHEMA_VERSION;
  envelopeId: string;
  envelopeVersion: number;
  createdAt: string;
  updatedAt: string;
  identity: {
    projectId: string;
    workId: string;
    runId: string;
    projectDisplayName: string;
    workDisplayName: string;
    workKind: WorkKind;
    auditKey: string;
    reverseItemId?: string;
  };
  sourceSummary: {
    primaryInputKind: WorkKind;
    sources: SourceArtifactFingerprint[];
  };
  timeline: {
    hasVideo: boolean;
    hasAudio: boolean;
    durationSec: number | null;
    fps: number | null;
    shots: UnifiedShotFact[];
  };
  scenes: UnifiedSceneFact[];
  characters: UnifiedCharacterFact[];
  visualCharacterInstances: UnifiedVisualInstanceFact[];
  characterIdentityCandidates: UnifiedIdentityCandidateFact[];
  characterRelations: UnifiedRelationFact[];
  dialogues: UnifiedDialogueFact[];
  actions: UnifiedActionFact[];
  events: UnifiedEventFact[];
  explicitUserSettings: UnifiedUserSettingFact[];
  unknowns: UnifiedUnknownItem[];
  ambiguities: UnifiedAmbiguityItem[];
  conflicts: UnifiedFactConflict[];
  confirmationsApplied: {
    ledgerVersion: number;
    activeConfirmationIds: string[];
    rejectedOverrideCount: number;
  };
  /** 各作用域内容指纹（如 SCN_01 / SCN_02 / WORK），用于精确增量失效判定。 */
  scopeDigests: Record<string, string>;
  integrityChecks: EnvelopeIntegrityChecks;
}

// ---- 工具函数：SHA256、自检、作用域指纹与持久化 ----------------------------

export function sha256String(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

export function sha256File(filePath: string): { sha256: string; byteLength: number } {
  const buf = fs.readFileSync(filePath);
  return {
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    byteLength: buf.byteLength,
  };
}

/** 计算信封各作用域的确定性 SHA256 指纹（用于判断修改第 2 场时第 1 场完全未变）。 */
export function computeEnvelopeScopeDigests(
  envelope: Pick<
    UnifiedStoryFactsEnvelope,
    'scenes' | 'characters' | 'characterRelations' | 'dialogues' | 'actions' | 'events' | 'explicitUserSettings'
  >,
): Record<string, string> {
  const digests: Record<string, string> = {};

  for (const scene of envelope.scenes) {
    const sceneDialogues = envelope.dialogues
      .filter((d) => d.sceneId === scene.sceneId)
      .map((d) => ({ id: d.dialogueId, speaker: d.speakerRef, text: d.text, cue: d.deliveryCue ?? null }));
    const sceneActions = envelope.actions
      .filter((a) => a.sceneId === scene.sceneId)
      .map((a) => ({ id: a.actionId, actor: a.actorRef, desc: a.description }));
    const sceneEvents = envelope.events
      .filter((e) => e.sceneId === scene.sceneId)
      .map((e) => ({ id: e.eventId, type: e.eventType, desc: e.description, participants: e.participants }));
    const payload = JSON.stringify({
      sceneId: scene.sceneId,
      title: scene.title,
      location: scene.location,
      timeOfDay: scene.timeOfDay,
      shotIds: scene.shotIds,
      dialogues: sceneDialogues,
      actions: sceneActions,
      events: sceneEvents,
    });
    digests[scene.sceneId] = sha256String(payload);
  }

  digests.CHARACTERS = sha256String(
    JSON.stringify({
      characters: envelope.characters.map((c) => ({
        id: c.characterId,
        name: c.name,
        aliases: c.aliases,
        role: c.roleDescription ?? null,
      })),
      relations: envelope.characterRelations.map((r) => ({
        id: r.relationId,
        from: r.fromRef,
        to: r.toRef,
        type: r.relationType,
        formal: r.isFormalRelation,
      })),
    }),
  );

  digests.SETTINGS = sha256String(
    JSON.stringify(envelope.explicitUserSettings.map((s) => ({ key: s.key, value: s.value }))),
  );

  digests.WORK = sha256String(JSON.stringify(digests));
  return digests;
}

/** 确定性校验 6 条防幻觉与来源保护不变式。 */
export function evaluateEnvelopeIntegrity(envelope: UnifiedStoryFactsEnvelope): EnvelopeIntegrityChecks {
  const visualIds = new Set(envelope.visualCharacterInstances.map((v) => v.visualInstanceId));
  const noVisualInstanceAutoPromoted =
    envelope.visualCharacterInstances.every((v) => v.promotedToFormalCharacter === false) &&
    envelope.characters.every((c) => !visualIds.has(c.characterId) && c.meta.sourceType !== 'reverse_character_continuity');

  const candidateIds = new Set(envelope.characterIdentityCandidates.map((c) => c.candidateId));
  const noCandidatePromotedToFormalRelation = envelope.characterRelations.every((r) => {
    if (!r.isFormalRelation) return true;
    return !candidateIds.has(r.fromRef) && !candidateIds.has(r.toRef);
  });

  const noTemporalPromotedToCausal = envelope.events.every((e) =>
    e.causalRelations.every((c) => {
      if (c.relationType !== 'CAUSES') return true;
      return c.epistemicStatus === 'FACT' && c.evidenceRefs.length > 0;
    }),
  );

  const noAiGuessDisguisedAsScriptFact = [
    ...envelope.scenes.map((x) => x.meta),
    ...envelope.characters.map((x) => x.meta),
    ...envelope.dialogues.map((x) => x.meta),
    ...envelope.events.map((x) => x.meta),
  ].every((m) => {
    if (m.sourceType === 'ai_inference') {
      return m.authorityLevel !== 'P3_ORIGINAL_SCRIPT_OR_OFFICIAL_ASSET' && m.epistemicStatus !== 'FACT';
    }
    return true;
  });

  const missingEvidenceKeptUnknown = envelope.unknowns.every((u) => u.epistemicStatus === 'UNKNOWN');

  const scriptNotOverwrittenByReverse = envelope.conflicts.every(
    (c) =>
      !(
        c.conflictingSide.authorityLevel === 'P3_ORIGINAL_SCRIPT_OR_OFFICIAL_ASSET' &&
        (c.retainedSide.authorityLevel === 'P4_REVERSE_DIRECT_OBSERVATION' ||
          c.retainedSide.authorityLevel === 'P5_EVIDENCED_AI_INFERENCE' ||
          c.retainedSide.authorityLevel === 'P6_LOW_EVIDENCE_GUESS')
      ),
  );

  return {
    noVisualInstanceAutoPromoted,
    noCandidatePromotedToFormalRelation,
    noTemporalPromotedToCausal,
    noAiGuessDisguisedAsScriptFact,
    missingEvidenceKeptUnknown,
    scriptNotOverwrittenByReverse,
  };
}

/** 比较两版事实信封，精确返回发生变更的 scope 与未受影响的 scope。 */
export function diffEnvelopeScopes(
  previous: UnifiedStoryFactsEnvelope | null,
  current: UnifiedStoryFactsEnvelope,
): { affectedScopes: string[]; unaffectedScopes: string[]; changedKeys: string[] } {
  if (!previous) {
    const allScenes = current.scenes.map((s) => s.sceneId);
    return {
      affectedScopes: allScenes.length > 0 ? allScenes : ['WORK'],
      unaffectedScopes: [],
      changedKeys: Object.keys(current.scopeDigests),
    };
  }

  const affectedScenes: string[] = [];
  const unaffectedScenes: string[] = [];
  const changedKeys: string[] = [];

  const allSceneIds = new Set([...previous.scenes.map((s) => s.sceneId), ...current.scenes.map((s) => s.sceneId)]);
  for (const sceneId of allSceneIds) {
    if (previous.scopeDigests[sceneId] !== current.scopeDigests[sceneId]) {
      affectedScenes.push(sceneId);
      changedKeys.push(sceneId);
    } else {
      unaffectedScenes.push(sceneId);
    }
  }

  if (previous.scopeDigests.CHARACTERS !== current.scopeDigests.CHARACTERS) {
    changedKeys.push('CHARACTERS');
  }
  if (previous.scopeDigests.SETTINGS !== current.scopeDigests.SETTINGS) {
    changedKeys.push('SETTINGS');
  }

  const affectedScopes =
    affectedScenes.length > 0
      ? affectedScenes
      : changedKeys.length > 0
        ? changedKeys
        : [];

  return {
    affectedScopes,
    unaffectedScopes: unaffectedScenes,
    changedKeys,
  };
}

/** 持久化事实信封到作品隔离目录（保留历史版本，不覆盖历史证据）。 */
export function persistFactsEnvelope(
  identity: ResolvedWorkIdentity,
  envelope: UnifiedStoryFactsEnvelope,
): { versionedPath: string; latestPath: string } {
  const dir = path.join(identity.workStorageDir, 'facts');
  fs.mkdirSync(dir, { recursive: true });
  const versionedPath = path.join(dir, `envelope_v${envelope.envelopeVersion}_${identity.runId}.json`);
  const latestPath = path.join(dir, 'envelope_latest.json');

  const writeAtomic = (p: string, data: unknown): void => {
    const tmp = `${p}.tmp.${process.pid}.${crypto.randomBytes(3).toString('hex')}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, p);
  };

  writeAtomic(versionedPath, envelope);
  writeAtomic(latestPath, envelope);
  return { versionedPath, latestPath };
}

/** 读取作品隔离目录中最近一次持久化的统一事实信封。 */
export function loadLatestFactsEnvelope(identity: ResolvedWorkIdentity): UnifiedStoryFactsEnvelope | null {
  const latestPath = path.join(identity.workStorageDir, 'facts', 'envelope_latest.json');
  if (!fs.existsSync(latestPath)) return null;
  const parsed = JSON.parse(fs.readFileSync(latestPath, 'utf8')) as UnifiedStoryFactsEnvelope;
  if (parsed.identity.projectId !== identity.projectId || parsed.identity.workId !== identity.workId) {
    throw new Error(
      `事实信封隔离拦截：文件归属 (${parsed.identity.projectId}/${parsed.identity.workId}) 与当前作品 (${identity.projectId}/${identity.workId}) 不一致`,
    );
  }
  return parsed;
}
