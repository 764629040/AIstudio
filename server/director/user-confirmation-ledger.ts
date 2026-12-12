/**
 * AI 导演 · 用户意图保护、确认账本（UserConfirmationLedger）与关键歧义门禁（V2 阶段 A2）。
 *
 * 核心铁律：
 * 1. 权威等级（P1..P6）与证据状态（FACT / CANDIDATE_INFERENCE / UNKNOWN）严格分离；
 * 2. 账本只增不删：用户修改产生新版本（SUPERSEDED 旧版），撤销保留完整历史并标 REVOKED；
 * 3. 后续模型分析或重新分析（P4/P5/P6）绝不能静默覆盖 P1/P2 用户确认，冲突必须落账可追溯；
 * 4. 最新明确用户指令（P1）优先于旧确认（P2）；
 * 5. 歧义处理：每集首次生成最多集中提出 3 条核心歧义；任何受未确认核心歧义影响的下游任务必须阻断，
 *    次要歧义可暂存，绝不允许为了跑通流水线而自动猜测。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  canOverrideAuthority,
  computeEnvelopeScopeDigests,
  evaluateEnvelopeIntegrity,
  type AuthorityLevel,
  type EpistemicStatus,
  type EvidenceRef,
  type FactScope,
  type FactSourceType,
  type UnifiedAmbiguityItem,
  type UnifiedFactConflict,
  type UnifiedStoryFactsEnvelope,
} from './facts-envelope.ts';
import type { ResolvedWorkIdentity } from './project-identity.ts';

export const CONFIRMATION_LEDGER_SCHEMA_VERSION = 'aistudio.user_confirmation_ledger.v2' as const;

/** 每集首次生成时，主动集中提出的关键歧义上限。 */
export const MAX_PROACTIVE_CORE_AMBIGUITIES = 3;

export type ConfirmationCategory =
  | 'plot_fact'
  | 'character_relation'
  | 'dialogue'
  | 'emotion'
  | 'creative_decision'
  | 'ambiguity_resolution';

export type ConfirmationStatus = 'ACTIVE' | 'SUPERSEDED' | 'REVOKED';

export interface UserConfirmationRecord {
  recordId: string;
  /** 业务目标键（如 `plot:EV_01`、`relation:林晚->顾沉`、`dialogue:DLG_02`、`emotion:SCN_02`、`ambiguity:AMB_01`）。 */
  key: string;
  category: ConfirmationCategory;
  projectId: string;
  workId: string;
  workVersion: string;
  /** 同一 key 下单调递增版本号（1, 2, 3...）。 */
  version: number;
  status: ConfirmationStatus;
  /** 权威维度：仅允许 P1（当前明确用户意图）或 P2（用户确认）。 */
  authorityLevel: 'P1_CURRENT_USER_INTENT' | 'P2_USER_CONFIRMATION';
  /** 证据维度：独立于 authorityLevel，绝不合并。 */
  epistemicStatus: EpistemicStatus;
  scope: FactScope;
  /** 用户确认/指定的内容值。 */
  value: unknown;
  confirmedAt: string;
  source: 'user_direct_instruction' | 'user_confirmation';
  changeReason: string;
  previousRecordId?: string;
  revokedAt?: string;
  revokeReason?: string;
  evidenceRefs?: EvidenceRef[];
}

export interface ConfirmationConflictLogEntry {
  conflictId: string;
  key: string;
  protectedRecordId: string;
  protectedAuthority: AuthorityLevel;
  protectedValue: unknown;
  incomingAuthority: AuthorityLevel;
  incomingEpistemicStatus: EpistemicStatus;
  incomingSourceType: FactSourceType;
  incomingSourceId: string;
  incomingValue: unknown;
  outcome: 'BLOCKED_LOWER_AUTHORITY_OVERWRITE';
  reason: string;
  detectedAt: string;
}

export type ConfirmationLedgerEventType = 'CONFIRM' | 'USER_INTENT_UPDATE' | 'SUPERSEDE' | 'REVOKE';

export interface ConfirmationLedgerEvent {
  eventId: string;
  eventType: ConfirmationLedgerEventType;
  key: string;
  targetRecordId: string;
  replacedByRecordId?: string;
  at: string;
  reason: string;
}

export interface ConfirmationLedgerFile {
  schemaVersion: typeof CONFIRMATION_LEDGER_SCHEMA_VERSION;
  projectId: string;
  workId: string;
  ledgerVersion: number;
  updatedAt: string;
  /** 不可变原始确认记录（只追加，绝不原地改写任何已写入记录）。 */
  records: UserConfirmationRecord[];
  /** 不可变追加式生命周期事件流（CONFIRM / USER_INTENT_UPDATE / SUPERSEDE / REVOKE）。 */
  events: ConfirmationLedgerEvent[];
  conflictLog: ConfirmationConflictLogEntry[];
}

export interface WriteConfirmationInput {
  key: string;
  category: ConfirmationCategory;
  value: unknown;
  scope: FactScope;
  workVersion?: string;
  changeReason: string;
  /** 默认 FACT；允许用户显式记录仍待核实的创作临时决定。 */
  epistemicStatus?: EpistemicStatus;
  evidenceRefs?: EvidenceRef[];
}

export interface IncomingAnalysisFact {
  key: string;
  value: unknown;
  authorityLevel: AuthorityLevel;
  epistemicStatus: EpistemicStatus;
  sourceType: FactSourceType;
  sourceId: string;
  scope: FactScope;
  evidenceRefs?: EvidenceRef[];
}

export interface ModelWriteGuardResult {
  accepted: boolean;
  reason: string;
  protectedRecord?: UserConfirmationRecord;
  conflict?: ConfirmationConflictLogEntry;
}

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function stableEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export class UserConfirmationLedger {
  readonly identity: ResolvedWorkIdentity;
  readonly filePath: string;
  private data: ConfirmationLedgerFile;

  constructor(identity: ResolvedWorkIdentity) {
    this.identity = identity;
    this.filePath = path.join(identity.workStorageDir, 'confirmations', 'ledger.json');
    this.data = this.loadFromDisk();
  }

  private loadFromDisk(): ConfirmationLedgerFile {
    if (!fs.existsSync(this.filePath)) {
      return {
        schemaVersion: CONFIRMATION_LEDGER_SCHEMA_VERSION,
        projectId: this.identity.projectId,
        workId: this.identity.workId,
        ledgerVersion: 0,
        updatedAt: new Date().toISOString(),
        records: [],
        events: [],
        conflictLog: [],
      };
    }
    const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<ConfirmationLedgerFile>;
    if (parsed.projectId !== this.identity.projectId || parsed.workId !== this.identity.workId) {
      throw new Error(
        `确认账本隔离拦截：账本归属 (${parsed.projectId}/${parsed.workId}) 与当前作品 (${this.identity.projectId}/${this.identity.workId}) 不一致`,
      );
    }
    return {
      schemaVersion: CONFIRMATION_LEDGER_SCHEMA_VERSION,
      projectId: parsed.projectId,
      workId: parsed.workId,
      ledgerVersion: Number(parsed.ledgerVersion ?? 0),
      updatedAt: parsed.updatedAt ?? new Date().toISOString(),
      records: Array.isArray(parsed.records) ? parsed.records : [],
      events: Array.isArray(parsed.events) ? parsed.events : [],
      conflictLog: Array.isArray(parsed.conflictLog) ? parsed.conflictLog : [],
    };
  }

  private persist(): void {
    this.data.updatedAt = new Date().toISOString();
    atomicWriteJson(this.filePath, this.data);
  }

  /**
   * 依据不可变追加事件流 events[] 计算每条原始记录的当前有效视图（绝不原地修改原始记录）。
   * 向后兼容不含 events[] 的历史文件。
   */
  private materializeView(raw: UserConfirmationRecord): UserConfirmationRecord {
    const view: UserConfirmationRecord = { ...raw };
    for (const ev of this.data.events) {
      if (ev.targetRecordId !== raw.recordId) continue;
      if (ev.eventType === 'SUPERSEDE') {
        view.status = 'SUPERSEDED';
      } else if (ev.eventType === 'REVOKE') {
        view.status = 'REVOKED';
        view.revokedAt = ev.at;
        view.revokeReason = ev.reason;
      }
    }
    return view;
  }

  get ledgerVersion(): number {
    return this.data.ledgerVersion;
  }

  /** 获取当前全部有效（ACTIVE）确认记录视图。 */
  listActive(): UserConfirmationRecord[] {
    return this.data.records.map((r) => this.materializeView(r)).filter((r) => r.status === 'ACTIVE');
  }

  /** 获取全部历史记录视图（包含 ACTIVE / SUPERSEDED / REVOKED，原始记录本身永不被改写）。 */
  listHistory(key?: string): UserConfirmationRecord[] {
    const rows = key ? this.data.records.filter((r) => r.key === key) : this.data.records;
    return rows.map((r) => this.materializeView(r));
  }

  /** 获取磁盘上的不可变原始记录快照（审计验真：撤销或新版本不会修改原记录字节）。 */
  listImmutableRecords(key?: string): UserConfirmationRecord[] {
    const rows = key ? this.data.records.filter((r) => r.key === key) : this.data.records;
    return rows.map((r) => ({ ...r }));
  }

  /** 获取不可变追加生命周期事件流（CONFIRM / USER_INTENT_UPDATE / SUPERSEDE / REVOKE）。 */
  listEvents(key?: string): ConfirmationLedgerEvent[] {
    const rows = key ? this.data.events.filter((e) => e.key === key) : this.data.events;
    return rows.map((e) => ({ ...e }));
  }

  /** 查询指定 key 当前生效记录。 */
  getActive(key: string): UserConfirmationRecord | null {
    const found = this.listActive().find((r) => r.key === key);
    return found ? { ...found } : null;
  }

  /** 读取冲突追踪日志。 */
  listConflicts(): ConfirmationConflictLogEntry[] {
    return this.data.conflictLog.map((c) => ({ ...c }));
  }

  /**
   * 写入一条用户确认（P2_USER_CONFIRMATION）。
   * 若同 key 已有旧 ACTIVE 记录，绝不原地修改旧记录，而是追加 SUPERSEDE 事件并追加 version+1 新记录。
   */
  confirm(input: WriteConfirmationInput): UserConfirmationRecord {
    return this.appendRecord(input, 'P2_USER_CONFIRMATION', 'user_confirmation');
  }

  /**
   * 写入最新明确用户指令（P1_CURRENT_USER_INTENT）。
   * P1 优先于任何旧确认（P2 或旧 P1），通过追加 SUPERSEDE 事件使旧版失效，原始记录保持不可变。
   */
  applyUserIntent(input: WriteConfirmationInput): UserConfirmationRecord {
    return this.appendRecord(input, 'P1_CURRENT_USER_INTENT', 'user_direct_instruction');
  }

  private appendRecord(
    input: WriteConfirmationInput,
    authorityLevel: 'P1_CURRENT_USER_INTENT' | 'P2_USER_CONFIRMATION',
    source: 'user_direct_instruction' | 'user_confirmation',
  ): UserConfirmationRecord {
    const key = String(input.key || '').trim();
    if (!key) throw new Error('确认记录 key 不能为空');
    const now = new Date().toISOString();

    const prevRecords = this.data.records.filter((r) => r.key === key);
    const prevActive = prevRecords.map((r) => this.materializeView(r)).find((r) => r.status === 'ACTIVE');
    const maxVersion = prevRecords.reduce((acc, r) => Math.max(acc, r.version), 0);

    const record: UserConfirmationRecord = {
      recordId: `ucr_${crypto.randomBytes(6).toString('hex')}`,
      key,
      category: input.category,
      projectId: this.identity.projectId,
      workId: this.identity.workId,
      workVersion: input.workVersion || `run:${this.identity.runId}`,
      version: maxVersion + 1,
      status: 'ACTIVE',
      authorityLevel,
      epistemicStatus: input.epistemicStatus ?? 'FACT',
      scope: input.scope,
      value: input.value,
      confirmedAt: now,
      source,
      changeReason: input.changeReason,
      ...(prevActive ? { previousRecordId: prevActive.recordId } : {}),
      ...(input.evidenceRefs?.length ? { evidenceRefs: input.evidenceRefs } : {}),
    };

    // 严格只追加：先追加原始记录，再追加生命周期事件，不改写任何历史记录对象
    this.data.records.push(record);
    if (prevActive) {
      this.data.events.push({
        eventId: `uce_${crypto.randomBytes(5).toString('hex')}`,
        eventType: 'SUPERSEDE',
        key,
        targetRecordId: prevActive.recordId,
        replacedByRecordId: record.recordId,
        at: now,
        reason: input.changeReason,
      });
    }
    this.data.events.push({
      eventId: `uce_${crypto.randomBytes(5).toString('hex')}`,
      eventType: authorityLevel === 'P1_CURRENT_USER_INTENT' ? 'USER_INTENT_UPDATE' : 'CONFIRM',
      key,
      targetRecordId: record.recordId,
      at: now,
      reason: input.changeReason,
    });
    this.data.ledgerVersion += 1;
    this.persist();
    return this.materializeView(record);
  }

  /**
   * 撤销一条确认（不可变追加事件机制）：
   * 绝不物理删除，也绝不原地改写原始确认记录；仅向 events[] 追加一条 REVOKE 不可变事件。
   */
  revoke(keyOrRecordId: string, revokeReason: string): UserConfirmationRecord {
    const activeViews = this.listActive();
    const target = activeViews.find((r) => r.recordId === keyOrRecordId || r.key === keyOrRecordId);
    if (!target) {
      throw new Error(`未找到可撤销的有效确认记录：${keyOrRecordId}`);
    }
    const now = new Date().toISOString();
    const reason = revokeReason || '用户主动撤销确认';
    this.data.events.push({
      eventId: `uce_${crypto.randomBytes(5).toString('hex')}`,
      eventType: 'REVOKE',
      key: target.key,
      targetRecordId: target.recordId,
      at: now,
      reason,
    });
    this.data.ledgerVersion += 1;
    this.persist();
    const rawOriginal = this.data.records.find((r) => r.recordId === target.recordId)!;
    return this.materializeView(rawOriginal);
  }

  /**
   * 守卫后续模型分析/反推重分析写入：
   * 若同 key 已被用户 P1/P2 确认，且低权威（P3/P4/P5/P6）分析试图写入不同值，
   * 严格拦截覆盖并把冲突落盘到 conflictLog[]，确保用户确认永不被静默改写。
   */
  guardIncomingAnalysisFact(incoming: IncomingAnalysisFact): ModelWriteGuardResult {
    const active = this.getActive(incoming.key);
    if (!active) {
      return { accepted: true, reason: '该键尚无生效的用户确认，允许写入' };
    }
    if (stableEqual(active.value, incoming.value)) {
      return {
        accepted: true,
        reason: '分析结果与用户已确认值一致，无冲突',
        protectedRecord: active,
      };
    }
    if (!canOverrideAuthority(incoming.authorityLevel, active.authorityLevel)) {
      const conflict: ConfirmationConflictLogEntry = {
        conflictId: `uconf_${crypto.randomBytes(5).toString('hex')}`,
        key: incoming.key,
        protectedRecordId: active.recordId,
        protectedAuthority: active.authorityLevel,
        protectedValue: active.value,
        incomingAuthority: incoming.authorityLevel,
        incomingEpistemicStatus: incoming.epistemicStatus,
        incomingSourceType: incoming.sourceType,
        incomingSourceId: incoming.sourceId,
        incomingValue: incoming.value,
        outcome: 'BLOCKED_LOWER_AUTHORITY_OVERWRITE',
        reason: `拦截低权威（${incoming.authorityLevel}）对已确认（${active.authorityLevel}）键值「${incoming.key}」的静默覆盖`,
        detectedAt: new Date().toISOString(),
      };
      this.data.conflictLog.push(conflict);
      this.persist();
      return {
        accepted: false,
        reason: conflict.reason,
        protectedRecord: active,
        conflict,
      };
    }
    return {
      accepted: true,
      reason: `高权威（${incoming.authorityLevel}）允许更新`,
      protectedRecord: active,
    };
  }

  /**
   * 把当前有效用户确认投影到 UnifiedStoryFactsEnvelope：
   * - 保护已确认的对白、人物关系、剧情事实、用户设定不被重新分析静默改写；
   * - 将对应的已确认歧义标记为 RESOLVED_BY_USER；
   * - 将拦截到的模型冲突同步记录进 envelope.conflicts[] 供 DirectorKernel 与审计追溯。
   */
  applyToEnvelope(
    envelope: UnifiedStoryFactsEnvelope,
    incomingCandidates: IncomingAnalysisFact[] = [],
  ): {
    envelope: UnifiedStoryFactsEnvelope;
    affectedScopes: string[];
    blockedOverrides: ConfirmationConflictLogEntry[];
  } {
    const cloned: UnifiedStoryFactsEnvelope = JSON.parse(JSON.stringify(envelope)) as UnifiedStoryFactsEnvelope;
    const activeRecords = this.listActive();
    const affectedScopeSet = new Set<string>();
    const blockedOverrides: ConfirmationConflictLogEntry[] = [];
    const now = new Date().toISOString();

    const recordConflictOnEnvelope = (
      conf: ConfirmationConflictLogEntry,
      scope: FactScope,
      incomingEv: EvidenceRef[] = [],
    ): void => {
      blockedOverrides.push(conf);
      const envConflict: UnifiedFactConflict = {
        conflictId: conf.conflictId,
        key: conf.key,
        scope,
        description: conf.reason,
        retainedSide: {
          value: conf.protectedValue,
          authorityLevel: conf.protectedAuthority,
          epistemicStatus: 'FACT',
          sourceType: conf.protectedAuthority === 'P1_CURRENT_USER_INTENT' ? 'user_direct_instruction' : 'user_confirmation',
          sourceId: conf.protectedRecordId,
          evidenceRefs: [],
        },
        conflictingSide: {
          value: conf.incomingValue,
          authorityLevel: conf.incomingAuthority,
          epistemicStatus: conf.incomingEpistemicStatus,
          sourceType: conf.incomingSourceType,
          sourceId: conf.incomingSourceId,
          evidenceRefs: incomingEv,
        },
        resolution: 'BLOCKED_LOWER_AUTHORITY_OVERWRITE',
        detectedAt: conf.detectedAt,
      };
      if (!cloned.conflicts.some((c) => c.conflictId === envConflict.conflictId)) {
        cloned.conflicts.push(envConflict);
      }
    };

    // 1. 校验任何随本轮分析产生的候选写入是否试图覆盖用户确认
    for (const cand of incomingCandidates) {
      const check = this.guardIncomingAnalysisFact(cand);
      if (!check.accepted && check.conflict) {
        recordConflictOnEnvelope(check.conflict, cand.scope, cand.evidenceRefs ?? []);
      }
    }

    // 2. 把活跃 P1/P2 确认应用到信封实体，若信封现有 P3/P4/P5 内容与用户确认不一致，保留用户确认并记录冲突追溯
    for (const rec of activeRecords) {
      const targetScopeId = rec.scope.sceneId || rec.scope.scopeId;
      if (targetScopeId) affectedScopeSet.add(targetScopeId);

      // 2a. 歧义确认（ambiguity:<ambiguityId>）
      if (rec.category === 'ambiguity_resolution' || rec.key.startsWith('ambiguity:')) {
        const ambId = rec.key.replace(/^ambiguity:/, '');
        const amb = cloned.ambiguities.find((a) => a.ambiguityId === ambId);
        if (amb) {
          amb.status = 'RESOLVED_BY_USER';
          amb.resolvedByConfirmationId = rec.recordId;
        }
        continue;
      }

      // 2b. 对白确认/改词（dialogue:<dialogueId>）
      if (rec.category === 'dialogue' || rec.key.startsWith('dialogue:')) {
        const dlgId = rec.key.replace(/^dialogue:/, '');
        const dlg = cloned.dialogues.find((d) => d.dialogueId === dlgId);
        const valText = typeof rec.value === 'string' ? rec.value : String((rec.value as Record<string, unknown>)?.text ?? '');
        if (dlg && valText) {
          if (dlg.text !== valText && !canOverrideAuthority(dlg.meta.authorityLevel, rec.authorityLevel)) {
            const guard = this.guardIncomingAnalysisFact({
              key: rec.key,
              value: dlg.text,
              authorityLevel: dlg.meta.authorityLevel,
              epistemicStatus: dlg.meta.epistemicStatus,
              sourceType: dlg.meta.sourceType,
              sourceId: dlg.meta.sourceId,
              scope: dlg.meta.scope,
              evidenceRefs: dlg.meta.evidenceRefs,
            });
            if (!guard.accepted && guard.conflict) {
              recordConflictOnEnvelope(guard.conflict, dlg.meta.scope, dlg.meta.evidenceRefs);
            }
          }
          dlg.text = valText;
          dlg.meta.authorityLevel = rec.authorityLevel;
          dlg.meta.epistemicStatus = rec.epistemicStatus;
          dlg.meta.sourceType = rec.source;
          dlg.meta.sourceId = rec.recordId;
          dlg.meta.version = rec.version;
          dlg.meta.updatedAt = now;
        }
        continue;
      }

      // 2c. 人物关系确认（relation:<from>-><to> 或 relation:<relationId>）
      if (rec.category === 'character_relation' || rec.key.startsWith('relation:')) {
        const relKey = rec.key.replace(/^relation:/, '');
        const existing = cloned.characterRelations.find(
          (r) => r.relationId === relKey || `${r.fromRef}->${r.toRef}` === relKey,
        );
        const desc = typeof rec.value === 'string' ? rec.value : JSON.stringify(rec.value);
        if (existing) {
          if (existing.description !== desc && !canOverrideAuthority(existing.meta.authorityLevel, rec.authorityLevel)) {
            const guard = this.guardIncomingAnalysisFact({
              key: rec.key,
              value: existing.description,
              authorityLevel: existing.meta.authorityLevel,
              epistemicStatus: existing.meta.epistemicStatus,
              sourceType: existing.meta.sourceType,
              sourceId: existing.meta.sourceId,
              scope: existing.meta.scope,
              evidenceRefs: existing.meta.evidenceRefs,
            });
            if (!guard.accepted && guard.conflict) {
              recordConflictOnEnvelope(guard.conflict, existing.meta.scope, existing.meta.evidenceRefs);
            }
          }
          existing.relationType = desc;
          existing.description = desc;
          existing.isFormalRelation = true;
          existing.meta.authorityLevel = rec.authorityLevel;
          existing.meta.epistemicStatus = rec.epistemicStatus;
          existing.meta.sourceType = rec.source;
          existing.meta.sourceId = rec.recordId;
          existing.meta.version = rec.version;
          existing.meta.updatedAt = now;
        } else {
          const [fromRef, toRef] = relKey.includes('->') ? relKey.split('->').map((s) => s.trim()) : [relKey, 'UNKNOWN'];
          cloned.characterRelations.push({
            relationId: `REL_UCR_${rec.recordId}`,
            fromRef,
            toRef,
            relationType: desc,
            description: desc,
            isFormalRelation: true,
            meta: {
              epistemicStatus: rec.epistemicStatus,
              authorityLevel: rec.authorityLevel,
              sourceType: rec.source,
              sourceId: rec.recordId,
              evidenceRefs: rec.evidenceRefs ?? [],
              version: rec.version,
              scope: rec.scope,
              updatedAt: now,
            },
          });
        }
        continue;
      }

      // 2d. 剧情事实 / 情绪 / 创作决定：写入或更新 explicitUserSettings（且若命中已有 event 则保护）
      if (rec.category === 'plot_fact' || rec.key.startsWith('plot:')) {
        const evId = rec.key.replace(/^plot:/, '');
        const evItem = cloned.events.find((e) => e.eventId === evId);
        const valDesc = typeof rec.value === 'string' ? rec.value : JSON.stringify(rec.value);
        if (evItem) {
          if (evItem.description !== valDesc && !canOverrideAuthority(evItem.meta.authorityLevel, rec.authorityLevel)) {
            const guard = this.guardIncomingAnalysisFact({
              key: rec.key,
              value: evItem.description,
              authorityLevel: evItem.meta.authorityLevel,
              epistemicStatus: evItem.meta.epistemicStatus,
              sourceType: evItem.meta.sourceType,
              sourceId: evItem.meta.sourceId,
              scope: evItem.meta.scope,
              evidenceRefs: evItem.meta.evidenceRefs,
            });
            if (!guard.accepted && guard.conflict) {
              recordConflictOnEnvelope(guard.conflict, evItem.meta.scope, evItem.meta.evidenceRefs);
            }
          }
          evItem.description = valDesc;
          evItem.meta.authorityLevel = rec.authorityLevel;
          evItem.meta.epistemicStatus = rec.epistemicStatus;
          evItem.meta.sourceType = rec.source;
          evItem.meta.sourceId = rec.recordId;
          evItem.meta.version = rec.version;
          evItem.meta.updatedAt = now;
        }
      }

      // 同步写入用户显式设定视图，保证导演技能清晰读取用户确认
      const existingSetting = cloned.explicitUserSettings.find((s) => s.key === rec.key);
      if (existingSetting) {
        existingSetting.value = rec.value;
        existingSetting.description = rec.changeReason;
        existingSetting.meta.authorityLevel = rec.authorityLevel;
        existingSetting.meta.epistemicStatus = rec.epistemicStatus;
        existingSetting.meta.sourceType = rec.source;
        existingSetting.meta.sourceId = rec.recordId;
        existingSetting.meta.version = rec.version;
        existingSetting.meta.updatedAt = now;
      } else {
        cloned.explicitUserSettings.push({
          settingId: `SET_${rec.recordId}`,
          key: rec.key,
          value: rec.value,
          description: rec.changeReason,
          meta: {
            epistemicStatus: rec.epistemicStatus,
            authorityLevel: rec.authorityLevel,
            sourceType: rec.source,
            sourceId: rec.recordId,
            evidenceRefs: rec.evidenceRefs ?? [],
            version: rec.version,
            scope: rec.scope,
            updatedAt: now,
          },
        });
      }
    }

    cloned.updatedAt = now;
    cloned.confirmationsApplied = {
      ledgerVersion: this.data.ledgerVersion,
      activeConfirmationIds: activeRecords.map((r) => r.recordId),
      rejectedOverrideCount: blockedOverrides.length,
    };
    cloned.scopeDigests = computeEnvelopeScopeDigests(cloned);
    cloned.integrityChecks = evaluateEnvelopeIntegrity(cloned);

    return {
      envelope: cloned,
      affectedScopes: [...affectedScopeSet],
      blockedOverrides,
    };
  }
}

// ---- 歧义门禁（Ambiguity Gate） --------------------------------------------

export interface AmbiguityGateResult {
  /** 是否存在未确认核心歧义导致当前任务必须阻断。 */
  blocked: boolean;
  /** 本次直接阻断当前任务的核心歧义列表。 */
  blockingAmbiguities: UnifiedAmbiguityItem[];
  /** 每集首次生成时，主动集中向用户提出的关键歧义（严格 <= 3 条）。 */
  promptedCoreAmbiguities: UnifiedAmbiguityItem[];
  /** 超出首次 3 条上限的其余未确认核心歧义（仍须在相关任务前确认或阻断）。 */
  queuedCoreAmbiguities: UnifiedAmbiguityItem[];
  /** 不影响当前任务的次要歧义（暂存，不阻断当前执行）。 */
  deferredSecondaryAmbiguities: UnifiedAmbiguityItem[];
  summary: string;
}

/**
 * 评估当前统一事实包中的歧义对目标任务的影响：
 * - 已由用户确认账本解决的歧义不再阻断；
 * - 首次生成时，最多集中向用户提出 3 条核心歧义（MAX_PROACTIVE_CORE_AMBIGUITIES = 3）；
 * - 任何影响当前任务能力或作用域的未确认 CORE 歧义都会明确阻断任务，绝不猜测继续执行；
 * - 不影响当前任务的 SECONDARY 歧义进入 deferredSecondaryAmbiguities 暂存。
 */
export function evaluateAmbiguitiesForGoal(
  envelope: UnifiedStoryFactsEnvelope,
  params: {
    resolvedCapabilities: string[];
    affectedScopes?: string[];
    isFirstEpisodeGeneration?: boolean;
  },
): AmbiguityGateResult {
  const openAmbiguities = envelope.ambiguities.filter((a) => a.status === 'OPEN');
  const openCore = openAmbiguities.filter((a) => a.severity === 'CORE');
  const openSecondary = openAmbiguities.filter((a) => a.severity === 'SECONDARY');

  // 首次生成时，最多集中提出 3 条核心歧义；其余核心歧义排队留待相关任务前确认
  const promptedCoreAmbiguities =
    params.isFirstEpisodeGeneration !== false
      ? openCore.slice(0, MAX_PROACTIVE_CORE_AMBIGUITIES)
      : openCore;
  const queuedCoreAmbiguities =
    params.isFirstEpisodeGeneration !== false
      ? openCore.slice(MAX_PROACTIVE_CORE_AMBIGUITIES)
      : [];

  const targetCaps = new Set(params.resolvedCapabilities.map((c) => c.toLowerCase()));
  const targetScopes = params.affectedScopes && params.affectedScopes.length > 0 ? new Set(params.affectedScopes) : null;

  const affectsGoal = (amb: UnifiedAmbiguityItem): boolean => {
    const capMatch =
      amb.blockingCapabilities.length === 0 ||
      amb.blockingCapabilities.some((c) => targetCaps.has(c.toLowerCase()));
    if (!capMatch) return false;

    if (!targetScopes) return true;
    if (amb.affectedScopes.length === 0 || amb.affectedScopes.includes('WORK')) return true;
    return amb.affectedScopes.some((s) => targetScopes.has(s));
  };

  // 所有影响当前目标的未确认核心歧义（无论是否在前 3 条）都必须阻断相关任务，绝不靠猜测放行
  const blockingAmbiguities = openCore.filter(affectsGoal);
  const deferredSecondaryAmbiguities = openSecondary.map((a) => ({ ...a, status: 'DEFERRED' as const }));

  const blocked = blockingAmbiguities.length > 0;
  const summary = blocked
    ? `存在 ${blockingAmbiguities.length} 条未确认核心剧情歧义（${blockingAmbiguities.map((a) => a.ambiguityId).join('、')}），依法阻断依赖任务等待用户确认`
    : openCore.length > 0
      ? `存在 ${openCore.length} 条未确认核心歧义但不影响当前作用域/能力，本次可继续`
      : deferredSecondaryAmbiguities.length > 0
        ? `无核心歧义；已暂存 ${deferredSecondaryAmbiguities.length} 条次要歧义`
        : '无待确认歧义';

  return {
    blocked,
    blockingAmbiguities,
    promptedCoreAmbiguities,
    queuedCoreAmbiguities,
    deferredSecondaryAmbiguities,
    summary,
  };
}
