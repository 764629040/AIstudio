/**
 * 整体导演 · E1-A 确定性抽取底座。
 *
 * 只做「代码能算出来的事实」，不调用 AI、不做语义判断：
 * - 13 镜镜号 / 起止时间 / 时长（由 probe.shotDurs 累计）
 * - CLIP 级 timeRange（`SS:CC` 专用解析）与 CLIP↔原片镜头映射
 * - 对白原文逐字（string + 证据 + 指纹，不包装成语义字段）
 * - 原始提示词快照（只读引用，原样保存）
 * - 素材只读保护（读前/读后 sha256 校验）
 *
 * 写入范围：调用方指定的输出目录（E1 阶段为测试副本 director/ 或证据目录），
 * 本模块**从不**写入作品目录，也不修改 analysis.json。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { getReverseItem, type ReverseLabItem } from '../reverse-lab.ts';
import { createReverseStorageAdapter, sha256Buffer } from '../reverse-storage.ts';
import {
  formatSSCC,
  parseTimeRangeSSCC,
  validateShotTimeline,
  type TimelineCheck,
} from './work-model-timecode.ts';

export const E1A_STAGE = 'E1-A' as const;
export const KIND_RULE_ID = 'kind-rule@1';

export type DialogueKind =
  | { source: 'rule'; value: 'dialogue' | 'subtitle' | 'narration'; ruleId: string }
  | {
      source: 'ai';
      value: 'dialogue' | 'subtitle' | 'narration';
      confidence: number;
      evidence: E1AEvidenceRef[];
      rationale?: string;
    };

export interface E1AEvidenceRef {
  kind: 'l1_shot' | 'prompt' | 'transcript';
  ref: string;
  timeRange?: string;
  note?: string;
}

export interface E1AShot {
  shotIndex: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  startTimeCode: string;
  endTimeCode: string;
  clipId: string | null;
  clipStartSec: number | null;
  clipEndSec: number | null;
}

export interface E1AClip {
  clipId: string;
  shotIdRaw: string;
  shotIndexes: number[];
  rawTimeRange: string;
  startSec: number;
  endSec: number;
  generationMode: string | null;
  generateDurationSec: number | null;
  dialogueRaw: string;
  prompts: { imagePrompt: string; videoPrompt: string; copyReadyPrompt: string };
}

export interface E1ADialogueLine {
  lineId: string;
  clipId: string;
  shotIdRaw: string;
  text: string;
  textEvidence: E1AEvidenceRef[];
  textSourceFingerprint: string;
  startSec: number;
  endSec: number;
  timingPrecision: 'approximate' | 'unknown';
  kind: DialogueKind | null;
}

export interface E1ADialogueAnnotation {
  annotationId: string;
  clipId: string;
  shotIdRaw: string;
  text: string;
  textEvidence: E1AEvidenceRef[];
  textSourceFingerprint: string;
  reason: 'no_speech_by_rule';
  ruleId: string;
}

export interface E1ADeterministicBase {
  stage: typeof E1A_STAGE;
  itemId: string;
  itemTitle: string;
  generatedAt: string;
  source: {
    analysisJsonPath: string;
    analysisJsonSha256: string;
    probe: {
      width: number;
      height: number;
      duration: number;
      fps: number;
      shotCount: number;
      shotDurs: number[];
    };
  };
  shots: E1AShot[];
  clips: E1AClip[];
  dialogueLines: E1ADialogueLine[];
  dialogueAnnotations: E1ADialogueAnnotation[];
  ruleUndetermined: { clipId: string; lineId: string; reason: 'kind_rule_no_match' }[];
  checks: {
    timeCode: { ok: boolean; failures: { clipId: string; code: string; detail: string }[] };
    timeline: TimelineCheck;
    coverageComplete: boolean;
    shotCountMatchesProbe: boolean;
  };
  notes: string[];
}

export function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function analysisJsonPathOf(activeRoot: string, itemId: string): string {
  const adapter = createReverseStorageAdapter(activeRoot);
  return path.join(adapter.getItemDir(itemId), 'analysis.json');
}

export function fingerprintAnalysisJson(activeRoot: string, itemId: string): string {
  const file = analysisJsonPathOf(activeRoot, itemId);
  return sha256Buffer(fs.readFileSync(file));
}

/** 作品目录树指纹：逐文件 sha256 + 相对路径，排序后整体 md5。 */
export function fingerprintItemTree(activeRoot: string, itemId: string): { fingerprint: string; fileCount: number } {
  const adapter = createReverseStorageAdapter(activeRoot);
  const dir = adapter.getItemDir(itemId);
  const rows: string[] = [];
  const walk = (rel: string): void => {
    const abs = rel ? path.join(dir, rel) : dir;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const childRel = rel ? path.join(rel, entry.name) : entry.name;
      if (entry.isDirectory()) walk(childRel);
      else if (entry.isFile()) {
        const sha = sha256Buffer(fs.readFileSync(path.join(dir, childRel)));
        rows.push(`${childRel.split(path.sep).join('/')}:${sha}`);
      }
    }
  };
  walk('');
  rows.sort();
  const fingerprint = crypto.createHash('md5').update(rows.join('\n'), 'utf8').digest('hex');
  return { fingerprint, fileCount: rows.length };
}

/**
 * 项目前缀规则（确定性）：
 * - 含「字幕」→ subtitle
 * - 含「旁白」「独白」→ narration
 * - 其余（含中文引号对白）→ dialogue
 * - 空文本 → null（不产生对白行）
 * 规则无法判定 → null，并记为 `ruleUndetermined`（由 E1-B/C 进 openQuestions）。
 */
export function classifyDialogueKindByRule(text: string): DialogueKind | null {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  if (raw.includes('字幕')) {
    return { source: 'rule', value: 'subtitle', ruleId: KIND_RULE_ID };
  }
  if (raw.includes('旁白') || raw.includes('独白')) {
    return { source: 'rule', value: 'narration', ruleId: KIND_RULE_ID };
  }
  if (raw.includes('「') || raw.includes('“')) {
    return { source: 'rule', value: 'dialogue', ruleId: KIND_RULE_ID };
  }
  return null;
}

/**
 * 规则命中「本条无台词」：原文明确声明该镜头没有对白/台词。
 * 这类文本是对白轨道的**缺席说明**，不是对白内容，不能生成 DialogueLine，
 * 但原文必须逐字保留在 `dialogueAnnotations` 中（不得删除）。
 */
export function detectNoSpeechByRule(text: string): boolean {
  const raw = String(text ?? '').trim();
  if (!raw) return false;
  return /无台词|无同期台词|无对白/.test(raw);
}

/**
 * 抽取确定性底座。
 * @throws 当作品不存在，或 CLIP 时间码无法解析（`TIME_CODE_UNPARSEABLE` 硬失败，不静默修正）
 */
export function extractE1ADeterministicBase(activeRoot: string, itemId: string): E1ADeterministicBase {
  const item: ReverseLabItem | null = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error(`作品不存在：${itemId}`);

  const analysisPath = analysisJsonPathOf(activeRoot, itemId);
  const analysisSha = sha256Buffer(fs.readFileSync(analysisPath));

  const shotDurs = Array.isArray(item.probe?.shotDurs) ? item.probe.shotDurs : [];
  const duration = Number(item.probe?.duration ?? 0);
  const notes: string[] = [];

  if (item.probe?.shotCount !== shotDurs.length) {
    notes.push(`probe.shotCount=${item.probe?.shotCount} 与 shotDurs=${shotDurs.length} 不一致，以 shotDurs 为准`);
  }
  if (!shotDurs.length) {
    throw new Error('probe.shotDurs 为空，无法建立 13 镜时间线');
  }

  // 1) CLIP 时间码解析（硬失败）
  const clipFailures: { clipId: string; code: string; detail: string }[] = [];
  const parsedClips: { clip: ReverseLabItem['shots'][number]; startSec: number; endSec: number }[] = [];
  for (const clip of item.shots ?? []) {
    const parsed = parseTimeRangeSSCC(clip.timeRange);
    if (!parsed.ok) {
      clipFailures.push({
        clipId: clip.clipId || clip.shotId,
        code: parsed.code,
        detail: parsed.detail,
      });
      continue;
    }
    parsedClips.push({ clip, startSec: parsed.range.startSec, endSec: parsed.range.endSec });
  }
  if (clipFailures.length) {
    const first = clipFailures[0];
    throw new Error(`${first.code}：${first.clipId} ${first.detail}`);
  }

  // 2) 13 镜时间线（shotDurs 累计）
  const boundariesCenti: number[] = [0];
  let acc = 0;
  for (const d of shotDurs) {
    acc += Math.round(Number(d) * 100);
    boundariesCenti.push(acc);
  }

  // 3) 镜头 → CLIP 映射（按起点落在哪个 CLIP 区间）
  const shots: E1AShot[] = [];
  for (let i = 0; i < shotDurs.length; i += 1) {
    const startCenti = boundariesCenti[i];
    const endCenti = boundariesCenti[i + 1];
    const owner =
      parsedClips.find((c) => {
        const s = Math.round(c.startSec * 100);
        const e = Math.round(c.endSec * 100);
        return startCenti >= s - 1 && startCenti < e;
      }) ?? parsedClips[parsedClips.length - 1];
    shots.push({
      shotIndex: i + 1,
      startSec: startCenti / 100,
      endSec: endCenti / 100,
      durationSec: Math.round(Number(shotDurs[i]) * 100) / 100,
      startTimeCode: formatSSCC(startCenti / 100),
      endTimeCode: formatSSCC(endCenti / 100),
      clipId: owner?.clip.clipId ?? null,
      clipStartSec: owner?.startSec ?? null,
      clipEndSec: owner?.endSec ?? null,
    });
  }

  const clips: E1AClip[] = parsedClips.map(({ clip, startSec, endSec }) => ({
    clipId: clip.clipId || clip.shotId,
    shotIdRaw: clip.shotId,
    shotIndexes: shots.filter((s) => s.clipId === (clip.clipId || clip.shotId)).map((s) => s.shotIndex),
    rawTimeRange: clip.timeRange,
    startSec,
    endSec,
    generationMode: clip.generationMode ?? null,
    generateDurationSec: clip.generateDurationSec ?? null,
    dialogueRaw: String(clip.dialogue ?? ''),
    prompts: {
      imagePrompt: String(clip.imagePrompt ?? ''),
      videoPrompt: String(clip.videoPrompt ?? ''),
      copyReadyPrompt: String(clip.copyReadyPrompt ?? ''),
    },
  }));

  // 4) 对白原文逐字（D2：不造逐句时间，标 approximate）
  const dialogueLines: E1ADialogueLine[] = [];
  const dialogueAnnotations: E1ADialogueAnnotation[] = [];
  const ruleUndetermined: { clipId: string; lineId: string; reason: 'kind_rule_no_match' }[] = [];
  clips.forEach((clip, idx) => {
    const rawText = clip.dialogueRaw;
    if (!String(rawText).trim()) return;
    const evidence: E1AEvidenceRef[] = [
      { kind: 'prompt', ref: `${clip.clipId}#dialogue`, timeRange: clip.rawTimeRange, note: 'analysis.json 原文' },
    ];
    if (detectNoSpeechByRule(rawText)) {
      dialogueAnnotations.push({
        annotationId: `DA_${String(idx + 1).padStart(2, '0')}`,
        clipId: clip.clipId,
        shotIdRaw: clip.shotIdRaw,
        text: rawText,
        textEvidence: evidence,
        textSourceFingerprint: sha256Text(rawText),
        reason: 'no_speech_by_rule',
        ruleId: KIND_RULE_ID,
      });
      return;
    }
    const lineId = `DL_${String(idx + 1).padStart(2, '0')}`;
    const kind = classifyDialogueKindByRule(rawText);
    dialogueLines.push({
      lineId,
      clipId: clip.clipId,
      shotIdRaw: clip.shotIdRaw,
      text: rawText,
      textEvidence: evidence,
      textSourceFingerprint: sha256Text(rawText),
      startSec: clip.startSec,
      endSec: clip.endSec,
      timingPrecision: 'approximate',
      kind,
    });
    if (kind === null) {
      ruleUndetermined.push({ clipId: clip.clipId, lineId, reason: 'kind_rule_no_match' });
    }
  });

  // 5) 交叉校验
  const timeline = validateShotTimeline(
    shotDurs,
    duration,
    parsedClips.map((c) => ({ clipId: c.clip.clipId || c.clip.shotId, startSec: c.startSec, endSec: c.endSec })),
  );
  const coverageComplete =
    shots.length === shotDurs.length &&
    shots.every((s) => s.clipId !== null) &&
    timeline.ok;

  return {
    stage: E1A_STAGE,
    itemId: item.id,
    itemTitle: item.title,
    generatedAt: new Date().toISOString(),
    source: {
      analysisJsonPath: analysisPath,
      analysisJsonSha256: analysisSha,
      probe: {
        width: Number(item.probe?.width ?? 0),
        height: Number(item.probe?.height ?? 0),
        duration,
        fps: Number(item.probe?.fps ?? 0),
        shotCount: Number(item.probe?.shotCount ?? 0),
        shotDurs: shotDurs.map((d) => Math.round(Number(d) * 100) / 100),
      },
    },
    shots,
    clips,
    dialogueLines,
    dialogueAnnotations,
    ruleUndetermined,
    checks: {
      timeCode: { ok: clipFailures.length === 0, failures: clipFailures },
      timeline,
      coverageComplete,
      shotCountMatchesProbe: Number(item.probe?.shotCount ?? 0) === shotDurs.length,
    },
    notes,
  };
}

/** 素材只读断言：读前读后指纹必须一致。 */
export function assertItemUnchanged(activeRoot: string, itemId: string, beforeSha: string): void {
  const after = fingerprintAnalysisJson(activeRoot, itemId);
  if (after !== beforeSha) {
    throw new Error(`素材被修改：analysis.json sha256 ${beforeSha} → ${after}`);
  }
}

/** 原子写出底座 JSON（只允许写到调用方给定目录）。 */
export function writeDeterministicBase(outDir: string, base: E1ADeterministicBase): string {
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, 'e1a_deterministic_base.json');
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(base, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return file;
}
