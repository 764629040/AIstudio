/**
 * 整体导演 · E1-B 分片 AI 理解核心。
 *
 * 三条铁律：
 * 1. 预算判据 = 实际发往网关的完整 HTTP body 的 UTF-8 字节数，
 *    且预检与发送复用同一个由 `prepareStudioTextRequest` 生成的字符串。
 * 2. 每片独立真实调用、独立审计（技能版本/模型标识/耗时/重试次数/字节数）。
 * 3. 超预算不调用：按完整镜头边界继续分片；拆不动返回 `UNABLE_TO_CHUNK_SAFELY`。
 *
 * 本模块不做跨片归并（E1-C），不做整片 L2 调用（超预算记 skipped(too_large)）。
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  prepareStudioTextRequest,
  sendPreparedStudioTextRequest,
  type PreparedStudioTextRequest,
} from '../ai-channel.ts';
import crypto from 'node:crypto';
import { parseLooseJson } from './skills/robust-json.ts';
import type { E1ADeterministicBase } from './work-model-deterministic.ts';

export const E1B_BUDGET_BYTES = 12288;
export const E1B_MAX_ATTEMPTS = 3; // 首次 + 最多 2 次重试
export const E1B_SKILL_ID = 'work-model-extract';
export const E1B_SKILL_VERSION = '1.0.0';

export type ChunkStatus = 'SUCCEEDED' | 'FAILED' | 'UNABLE_TO_CHUNK_SAFELY' | 'SKIPPED';

/** 分片单元：一个 CLIP 及其覆盖的完整镜头。 */
export interface ExtractChunk {
  chunkId: string;
  clipId: string;
  /** 由哪一片降级拆分而来（失败片按镜头重试时记录）。 */
  degradedFrom?: string;
  shotIndexes: number[];
  shotIds: string[];
  payload: Record<string, unknown>;
}

export interface PreparedChunkRequest {
  chunk: ExtractChunk;
  /** 唯一请求构造函数的产物；预算预检与实际发送都只用这一个对象。 */
  prepared: PreparedStudioTextRequest;
  systemInstruction: string;
  prompt: string;
  body: string | null;
  bodySha256: string;
  bodyBytes: number;
  breakdown: { system: number; user: number; model: number; framing: number; total: number };
  model: string;
  engineLabel: string;
  channel: 'openai-compatible' | 'gemini';
  overBudget: boolean;
}

function clipPayload(base: E1ADeterministicBase, clipId: string): Record<string, unknown> {
  const clip = base.clips.find((c) => c.clipId === clipId);
  if (!clip) throw new Error(`未知 CLIP：${clipId}`);
  const shots = base.shots.filter((s) => s.clipId === clipId);
  const lines = base.dialogueLines.filter((l) => l.clipId === clipId);
  const annotations = base.dialogueAnnotations.filter((a) => a.clipId === clipId);
  return {
    clipId,
    timeRange: clip.rawTimeRange,
    generationMode: clip.generationMode,
    generateDurationSec: clip.generateDurationSec,
    shots: shots.map((s) => ({
      shotId: `S${String(s.shotIndex).padStart(2, '0')}`,
      shotIndex: s.shotIndex,
      startSec: s.startSec,
      endSec: s.endSec,
    })),
    dialogueLines: lines.map((l) => ({ lineId: l.lineId, text: l.text, timingPrecision: l.timingPrecision, kind: l.kind })),
    dialogueAnnotations: annotations.map((a) => ({ annotationId: a.annotationId, text: a.text, reason: a.reason })),
    prompts: clip.prompts,
  };
}

/** 按 CLIP 生成分片计划：一个 CLIP = 一个完整镜头边界。 */
export function buildChunkPlan(base: E1ADeterministicBase): ExtractChunk[] {
  return base.clips.map((clip, idx) => {
    const shotIds = base.shots.filter((s) => s.clipId === clip.clipId).map((s) => `S${String(s.shotIndex).padStart(2, '0')}`);
    return {
      chunkId: `CH_${String(idx + 1).padStart(2, '0')}`,
      clipId: clip.clipId,
      shotIndexes: base.shots.filter((s) => s.clipId === clip.clipId).map((s) => s.shotIndex),
      shotIds,
      payload: clipPayload(base, clip.clipId),
    };
  });
}

const SYSTEM_PROMPT = [
  '你是影视分片理解器。本分片只提供文本事实（镜头时间、对白原文、画面/视频提示词），没有图片。',
  '只依据给定文本归纳，禁止想象分片外的镜头、人物或道具，禁止补写画面上没有的东西。',
  '每条结论必须带 evidence 数组（至少 1 项），证据必须能被核对，统一写成以下三种之一：',
  '  1) "镜头 S02：1.60-4.30 秒"；2) "视频提示词：<原文片段>"；3) "对白原文：<原文片段>"。',
  '给不出 evidence 的结论不要输出；不确定就写进 openQuestions。',
  '输出 JSON：',
  '{"shots":[{"shotId":"S01","observedFacts":[{"claim":"","evidence":["镜头 S01：0.00-1.60 秒"]}],"characters":[{"name":"","appearance":"","confidence":0.8,"evidence":["视频提示词：<片段>"]}],"scene":{"location":"","timeOfDay":"","keyProps":[{"prop":"","confidence":0.8,"evidence":["视频提示词：<片段>"]}]},"actions":[""],"emotionalBeat":"","confidence":0.8}],"continuity":[{"from":"S01","to":"S02","anchor":"","confidence":0.8,"evidence":["镜头 S01/S02"]}],"openQuestions":[{"question":"","why":""}],"warnings":[]}',
  'shotId 必须取自本分片给定的镜头列表（形如 S01）；confidence 取 0-1；evidence 不得为空数组。',
].join('\n');

/** 构造并测量某一片的真实请求（唯一来源：prepareStudioTextRequest）。 */
export function prepareChunkRequest(activeRoot: string, chunk: ExtractChunk): PreparedChunkRequest {
  const prompt = [
    `分片：${chunk.chunkId}（CLIP ${chunk.clipId}，覆盖镜头 ${chunk.shotIds.join('/')}）`,
    '分片事实 JSON：',
    JSON.stringify(chunk.payload),
    '请只针对上述分片输出理解 JSON。',
  ].join('\n');
  const prepared = prepareStudioTextRequest({
    activeRoot,
    systemInstruction: SYSTEM_PROMPT,
    prompt,
    jsonMode: true,
  });
  return {
    chunk,
    prepared,
    systemInstruction: SYSTEM_PROMPT,
    prompt,
    body: prepared.body,
    bodySha256: prepared.body ? crypto.createHash('sha256').update(prepared.body, 'utf8').digest('hex') : '',
    bodyBytes: prepared.bodyBytes,
    breakdown: prepared.breakdown,
    model: prepared.model,
    engineLabel: prepared.engineLabel,
    channel: prepared.channel,
    overBudget: prepared.channel !== 'openai-compatible' || prepared.bodyBytes > E1B_BUDGET_BYTES,
  };
}

/** 超预算时按完整镜头边界再分片（同一 CLIP 的描述随子片保留，重复而非删除）。 */
export function splitChunkByShots(chunk: ExtractChunk): ExtractChunk[] {
  if (chunk.shotIds.length <= 1) return [];
  return chunk.shotIds.map((shotId, i) => ({
    chunkId: `${chunk.chunkId}.${i + 1}`,
    clipId: chunk.clipId,
    shotIndexes: [chunk.shotIndexes[i]],
    shotIds: [shotId],
    payload: { ...chunk.payload, shots: (chunk.payload.shots as unknown[]).slice(i, i + 1) },
  }));
}

// ---- 输出契约 ---------------------------------------------------------------

export interface SourcedAi<T> {
  source: 'ai';
  value: T;
  confidence: number;
  evidence: string[];
  rationale?: string;
}

export interface ChunkShotSemantics {
  shotId: string;
  observedFacts: SourcedAi<string>[];
  characters: { name: string; appearance?: string; confidence: number; evidence: string[] }[];
  scene: { location?: string; timeOfDay?: string; keyProps: { prop: string; confidence: number; evidence: string[] }[] };
  actions: string[];
  emotionalBeat?: string;
  confidence: number;
}

export interface ChunkExtraction {
  chunkId: string;
  clipId: string;
  shots: ChunkShotSemantics[];
  continuity: { from: string; to: string; anchor: string; confidence: number; evidence: string[] }[];
  openQuestions: { question: string; why?: string }[];
  warnings: string[];
}

export interface ChunkValidation {
  ok: boolean;
  issues: string[];
}

function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null;
}

const EVIDENCE_ANCHOR = /镜头|shot|提示词|对白|字幕|画面|S\\d{2}/i;

function strArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
}

/** 归一化 + 确定性校验：非法 shotId、缺证据的语义结论、越界置信度都会被记录。 */
export function normalizeChunkExtraction(raw: unknown, chunk: ExtractChunk): { output: ChunkExtraction; validation: ChunkValidation } {
  const issues: string[] = [];
  const src = (raw ?? {}) as Record<string, unknown>;
  const allowed = new Set(chunk.shotIds);
  const rawShots = Array.isArray(src.shots)
    ? src.shots
    : Array.isArray(raw)
      ? (raw as unknown[])
      : src.shots && typeof src.shots === 'object'
        ? Object.entries(src.shots as Record<string, unknown>).map(([k, v]) => ({ shotId: k, ...(v as object) }))
        : Array.isArray((src.shotUnderstandings as unknown[] | undefined))
          ? (src.shotUnderstandings as unknown[])
          : [];
  const shotsRaw = rawShots;
  const shots: ChunkShotSemantics[] = [];

  for (const item of shotsRaw) {
    const s = (item ?? {}) as Record<string, unknown>;
    const rawId = String(s.shotId ?? '').trim();
    const shotId = allowed.has(rawId)
      ? rawId
      : allowed.has(rawId.toUpperCase())
        ? rawId.toUpperCase()
        : (() => {
            if (!/^[S#]?0*\d{1,2}$/i.test(rawId)) return rawId;
            const n = Number(rawId.replace(/\D/g, ''));
            const candidate = Number.isFinite(n) && n > 0 ? `S${String(n).padStart(2, '0')}` : '';
            return allowed.has(candidate) ? candidate : rawId;
          })();
    if (!allowed.has(shotId)) {
      issues.push(`非法 shotId：${shotId || '<空>'}（分片 ${chunk.chunkId} 只含 ${chunk.shotIds.join('/')}）`);
      continue;
    }
    const facts: SourcedAi<string>[] = [];
    for (const f of Array.isArray(s.observedFacts) ? s.observedFacts : []) {
      const o = (f ?? {}) as Record<string, unknown>;
      const claim = String(o.claim ?? '').trim();
      const evidence = strArray(o.evidence);
      if (!claim) continue;
      if (!evidence.length) issues.push(`${shotId} 观察结论缺证据：${claim.slice(0, 24)}`);
      else if (!evidence.some((e) => EVIDENCE_ANCHOR.test(e))) issues.push(`${shotId} 证据未指向分片事实：${evidence[0].slice(0, 24)}`);
      facts.push({
        source: 'ai',
        value: claim,
        confidence: num(o.confidence) ?? 0.6,
        evidence,
        rationale: typeof o.rationale === 'string' ? o.rationale : undefined,
      });
    }
    const characters = (Array.isArray(s.characters) ? s.characters : []).map((c) => {
      const o = (c ?? {}) as Record<string, unknown>;
      const name = String(o.name ?? '').trim();
      const evidence = strArray(o.evidence);
      if (!name) return null;
      if (!evidence.length) issues.push(`${shotId} 人物缺证据：${name}`);
      return {
        name,
        appearance: typeof o.appearance === 'string' ? o.appearance : undefined,
        confidence: num(o.confidence) ?? 0.6,
        evidence,
      };
    }).filter((c): c is NonNullable<typeof c> => c !== null);
    const sceneRaw = (s.scene ?? {}) as Record<string, unknown>;
    const keyProps = (Array.isArray(sceneRaw.keyProps) ? sceneRaw.keyProps : []).map((p) => {
      const o = (p ?? {}) as Record<string, unknown>;
      const prop = String(o.prop ?? '').trim();
      if (!prop) return null;
      const evidence = strArray(o.evidence);
      if (!evidence.length) issues.push(`${shotId} 道具缺证据：${prop}`);
      return { prop, confidence: num(o.confidence) ?? 0.6, evidence };
    }).filter((p): p is NonNullable<typeof p> => p !== null);

    shots.push({
      shotId,
      observedFacts: facts,
      characters,
      scene: {
        location: typeof sceneRaw.location === 'string' ? sceneRaw.location : undefined,
        timeOfDay: typeof sceneRaw.timeOfDay === 'string' ? sceneRaw.timeOfDay : undefined,
        keyProps,
      },
      actions: strArray(s.actions),
      emotionalBeat: typeof s.emotionalBeat === 'string' ? s.emotionalBeat : undefined,
      confidence: num(s.confidence) ?? 0.6,
    });
  }

  if (shots.length === 0) issues.push(`分片 ${chunk.chunkId} 未返回任何合法镜头理解`);

  const continuity = (Array.isArray(src.continuity) ? src.continuity : []).map((c) => {
    const o = (c ?? {}) as Record<string, unknown>;
    return {
      from: String(o.from ?? ''),
      to: String(o.to ?? ''),
      anchor: String(o.anchor ?? ''),
      confidence: num(o.confidence) ?? 0.6,
      evidence: strArray(o.evidence),
    };
  }).filter((c) => c.from && c.to && c.anchor);

  const openQuestions = (Array.isArray(src.openQuestions) ? src.openQuestions : []).map((q) => {
    const o = (q ?? {}) as Record<string, unknown>;
    return { question: String(o.question ?? '').trim(), why: typeof o.why === 'string' ? o.why : undefined };
  }).filter((q) => q.question.length > 0);

  return {
    output: { chunkId: chunk.chunkId, clipId: chunk.clipId, shots, continuity, openQuestions, warnings: strArray(src.warnings) },
    validation: { ok: issues.length === 0, issues },
  };
}

// ---- 运行与审计 --------------------------------------------------------------

export interface ChunkLedgerEntry {
  chunkId: string;
  clipId: string;
  degradedFrom?: string;
  shotIds: string[];
  skillId: string;
  skillVersion: string;
  modelRef: string;
  channelEngine: string;
  status: ChunkStatus;
  attempts: number;
  durationMs: number;
  requestBytes: number;
  requestBodySha256: string;
  requestBreakdown: { system: number; user: number; model: number; framing: number; total: number };
  budgetBytes: number;
  startedAt: string;
  finishedAt: string;
  validation: ChunkValidation;
  outputPath?: string;
  /** 模型原始响应（审计用，失败尝试也保留最后一次） */
  rawTextPath?: string;
  error?: string;
  retriedErrors: string[];
  resumed?: boolean;
}

export interface ExtractRunLedger {
  runId: string;
  itemId: string;
  stage: 'E1-B';
  skillId: string;
  skillVersion: string;
  budgetBytes: number;
  maxAttempts: number;
  concurrency: 1;
  startedAt: string;
  finishedAt?: string;
  wholeFilmL2?: { status: 'skipped(too_large)' | 'measured'; requestBytes: number; note: string };
  chunks: ChunkLedgerEntry[];
}

export function ledgerPath(outDir: string): string {
  return path.join(outDir, 'e1b_run_ledger.json');
}

export function readLedger(outDir: string): ExtractRunLedger | null {
  const file = ledgerPath(outDir);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8')) as ExtractRunLedger;
}

export function writeLedger(outDir: string, ledger: ExtractRunLedger): void {
  fs.mkdirSync(outDir, { recursive: true });
  const file = ledgerPath(outDir);
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** 可重试判定：超时 / 5xx / 解码错误；业务错误（4xx、空响应、JSON 非法）不重试。 */
export function isRetryable(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/\b40[0-9]\b/.test(msg)) return false;
  return /\b5\d\d\b|timeout|超时|ECONNRESET|ECONNREFUSED|codec can't decode|utf-8|Unexpected end of JSON|返回空响应|EMPTY_STRUCTURED_OUTPUT/i.test(msg);
}

export function wholeFilmRequestBytes(activeRoot: string, base: E1ADeterministicBase): number {
  const payload = {
    itemId: base.itemId,
    title: base.itemTitle,
    clips: base.clips.map((c) => ({
      clipId: c.clipId,
      timeRange: c.rawTimeRange,
      dialogue: c.dialogueRaw,
      prompts: c.prompts,
    })),
  };
  const prepared = prepareStudioTextRequest({
    activeRoot,
    systemInstruction: SYSTEM_PROMPT,
    prompt: ['整片事实 JSON：', JSON.stringify(payload), '请输出整片理解 JSON。'].join('\n'),
    jsonMode: true,
  });
  return prepared.bodyBytes;
}

export interface RunOptions {
  activeRoot: string;
  itemId: string;
  base: E1ADeterministicBase;
  outDir: string;
  runId?: string;
  /** 增量补片：仅执行未成功或失败的片。 */
  resume?: boolean;
  /** 注入调用器便于离线自证；默认走真实网关 `callStudioTextAI`。 */
  invoke?: (prepared: PreparedStudioTextRequest) => Promise<{ text: string; engine: string }>;
  log?: (line: string) => void;
  prepareHooks?: { onPrepared?: (p: PreparedChunkRequest) => void };
  /** 离线自证用：直接注入分片计划，替代默认按 CLIP 生成。 */
  chunkSource?: ExtractChunk[];
}

/**
 * 运行 E1-B：逐片预算门 → 真实调用 → 归一化/校验 → 逐片落盘与审计。
 * 并发固定为 1；整片 L2 只测字节并记 `skipped(too_large)`，永不调用。
 */
export async function runWorkModelExtract(options: RunOptions): Promise<ExtractRunLedger> {
  const { activeRoot, outDir, log } = options;
  const runId = options.runId ?? `e1b-${Date.now()}`;
  const invoke = options.invoke ?? sendPreparedStudioTextRequest;

  fs.mkdirSync(outDir, { recursive: true });
  const previous = options.resume ? readLedger(outDir) : null;
  const doneChunks = new Set<string>(
    (previous?.chunks ?? []).filter((c) => c.status === 'SUCCEEDED').map((c) => c.chunkId),
  );
  // 父片已按镜头降级且子片全部成功时，父片不再重试
  const degradedParents = new Set<string>(
    (previous?.chunks ?? [])
      .filter((c) => c.degradedFrom && c.status === 'SUCCEEDED')
      .map((c) => c.degradedFrom as string),
  );

  const ledger: ExtractRunLedger = {
    runId,
    itemId: options.itemId,
    stage: 'E1-B',
    skillId: E1B_SKILL_ID,
    skillVersion: E1B_SKILL_VERSION,
    budgetBytes: E1B_BUDGET_BYTES,
    maxAttempts: E1B_MAX_ATTEMPTS,
    concurrency: 1,
    startedAt: new Date().toISOString(),
    chunks: [],
  };

  const filmBytes = wholeFilmRequestBytes(activeRoot, options.base);
  ledger.wholeFilmL2 = filmBytes > E1B_BUDGET_BYTES
    ? {
        status: 'skipped(too_large)',
        requestBytes: filmBytes,
        note: `整片请求体 ${filmBytes} 字节 > 预算 ${E1B_BUDGET_BYTES}，按 D3 记录 skipped(too_large)，未截断、未调用`,
      }
    : { status: 'measured', requestBytes: filmBytes, note: '整片请求在预算内，但 E1-B 仍以分片为主，未调用' };
  log?.(`整片 L2 请求体 ${filmBytes} 字节 → ${ledger.wholeFilmL2.status}`);

  const plan = options.chunkSource ?? buildChunkPlan(options.base);
  const queue: ExtractChunk[] = [...plan];
  let newlyCalled = 0;

  while (queue.length) {
    const chunk = queue.shift() as ExtractChunk;
    const prepared = prepareChunkRequest(activeRoot, chunk);
    options.prepareHooks?.onPrepared?.(prepared);

    if (doneChunks.has(chunk.chunkId) || degradedParents.has(chunk.chunkId)) {
      const prev = (previous?.chunks ?? []).find((c) => c.chunkId === chunk.chunkId);
      if (prev) {
        ledger.chunks.push({ ...prev, resumed: true });
        log?.(`跳过已完成分片 ${chunk.chunkId}（断点恢复）`);
      } else {
        const startedAt = new Date().toISOString();
        ledger.chunks.push({
          chunkId: chunk.chunkId,
          clipId: chunk.clipId,
          shotIds: chunk.shotIds,
          skillId: E1B_SKILL_ID,
          skillVersion: E1B_SKILL_VERSION,
          modelRef: prepared.model,
          channelEngine: prepared.engineLabel,
          status: 'SKIPPED',
          attempts: 0,
          durationMs: 0,
          requestBytes: prepared.bodyBytes,
          requestBodySha256: prepared.bodySha256,
          requestBreakdown: prepared.breakdown,
          budgetBytes: E1B_BUDGET_BYTES,
          startedAt,
          finishedAt: startedAt,
          validation: { ok: true, issues: ['父片已按镜头降级，子片全部成功，父片不再重试'] },
          retriedErrors: [],
          resumed: true,
          error: 'DEGRADED_TO_SHOT_LEVEL',
        });
        log?.(`跳过 ${chunk.chunkId}：已按镜头降级（子片全部成功）`);
      }
      continue;
    }

    if (prepared.overBudget) {
      const subChunks = splitChunkByShots(chunk);
      if (subChunks.length === 0) {
        const entry: ChunkLedgerEntry = {
          chunkId: chunk.chunkId,
          clipId: chunk.clipId,
          degradedFrom: chunk.degradedFrom,
          shotIds: chunk.shotIds,
          skillId: E1B_SKILL_ID,
          skillVersion: E1B_SKILL_VERSION,
          modelRef: prepared.model,
          channelEngine: prepared.engineLabel,
          status: 'UNABLE_TO_CHUNK_SAFELY',
          attempts: 0,
          durationMs: 0,
          requestBytes: prepared.bodyBytes,
          requestBodySha256: prepared.bodySha256,
          requestBreakdown: prepared.breakdown,
          budgetBytes: E1B_BUDGET_BYTES,
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          validation: { ok: false, issues: [`请求体 ${prepared.bodyBytes} 字节超预算且已到单镜头边界，无法安全分片`] },
          error: `UNABLE_TO_CHUNK_SAFELY: ${prepared.bodyBytes} > ${E1B_BUDGET_BYTES}`,
          retriedErrors: [],
        };
        ledger.chunks.push(entry);
        log?.(`${chunk.chunkId} UNABLE_TO_CHUNK_SAFELY（${prepared.bodyBytes} 字节）`);
        continue;
      }
      log?.(`${chunk.chunkId} 超预算（${prepared.bodyBytes} 字节），按镜头边界拆为 ${subChunks.length} 片`);
      queue.unshift(...subChunks);
      continue;
    }

    const startedAt = new Date().toISOString();
    const t0 = Date.now();
    let attempts = 0;
    const retriedErrors: string[] = [];
    let output: ChunkExtraction | null = null;
    let validation: ChunkValidation = { ok: false, issues: [] };
    let error: string | undefined;
    let rawTextPath: string | undefined;

    while (attempts < E1B_MAX_ATTEMPTS) {
      attempts += 1;
      try {
        const res = await invoke(prepared.prepared);
        const rawPath = path.join(outDir, `${chunk.chunkId}.raw.txt`);
        fs.writeFileSync(rawPath, res.text, 'utf8');
        rawTextPath = rawPath;
        const parsed = parseLooseJson<Record<string, unknown>>(res.text);
        if (!parsed) throw new Error('模型输出不是可解析 JSON');
        const normalized = normalizeChunkExtraction(parsed, chunk);
        if (normalized.output.shots.length === 0) {
          throw new Error(`EMPTY_STRUCTURED_OUTPUT: 未返回合法镜头（problems: ${normalized.validation.issues.slice(0, 2).join(' / ')}）`);
        }
        output = normalized.output;
        validation = normalized.validation;
        newlyCalled += 1;
        break;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        retriedErrors.push(`#${attempts} ${message.slice(0, 180)}`);
        error = message;
        if (!isRetryable(err) || attempts >= E1B_MAX_ATTEMPTS) break;
        const waitMs = 1500 * attempts;
        log?.(`${chunk.chunkId} 第 ${attempts} 次失败（可重试），等待 ${waitMs}ms：${message.slice(0, 120)}`);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }

    const entry: ChunkLedgerEntry = {
      chunkId: chunk.chunkId,
      clipId: chunk.clipId,
      degradedFrom: chunk.degradedFrom,
      shotIds: chunk.shotIds,
      skillId: E1B_SKILL_ID,
      skillVersion: E1B_SKILL_VERSION,
      modelRef: prepared.model,
      channelEngine: prepared.engineLabel,
      status: output ? 'SUCCEEDED' : 'FAILED',
      attempts,
      durationMs: Date.now() - t0,
      requestBytes: prepared.bodyBytes,
      requestBodySha256: prepared.bodySha256,
      requestBreakdown: prepared.breakdown,
      budgetBytes: E1B_BUDGET_BYTES,
      startedAt,
      finishedAt: new Date().toISOString(),
      validation,
      rawTextPath,
      error: output ? undefined : error,
      retriedErrors,
    };

    if (output) {
      const outFile = path.join(outDir, `${chunk.chunkId}.json`);
      fs.writeFileSync(outFile, JSON.stringify(output, null, 2), 'utf8');
      entry.outputPath = outFile;
      log?.(`${chunk.chunkId} SUCCEEDED（${attempts} 次，${entry.durationMs}ms，${prepared.bodyBytes} 字节，校验${validation.ok ? '通过' : `有 ${validation.issues.length} 条问题`}）`);
    } else {
      log?.(`${chunk.chunkId} FAILED：${error?.slice(0, 160)}`);
    }

    ledger.chunks.push(entry);
    writeLedger(outDir, ledger); // 每片落盘，支持断点恢复
  }

  ledger.finishedAt = new Date().toISOString();
  writeLedger(outDir, ledger);
  if (newlyCalled === 0 && plan.every((c) => ledger.chunks.some((e) => e.chunkId === c.chunkId && e.status === 'SUCCEEDED'))) {
    log?.('全部分片已在账本中成功，本次未发起新调用');
  }
  return ledger;
}
