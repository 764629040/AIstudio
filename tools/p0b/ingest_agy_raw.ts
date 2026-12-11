/**
 * 把已捕获的 agy 原始输出（同一 prompt、同一模型、真实读帧）回灌成 understanding.json。
 * 用途：agy 账户额度耗尽后，仍保留此前真实运行的证据，而不是伪造结果。
 * 用法：npx tsx tools/p0b/ingest_agy_raw.ts --sample .p0b_lab/s1 --raw /tmp/agy_s1_out.txt
 */
import fs from 'node:fs';
import path from 'node:path';

import { validateBeats, extractJson } from '../../server/p0b/understanding.ts';
import type { AudioEvidence, ShotStructure, UnderstandingResult } from '../../server/p0b/types.ts';

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const labDir = path.resolve(arg('sample') || '');
const rawPath = path.resolve(arg('raw') || '');
const structure = JSON.parse(fs.readFileSync(path.join(labDir, 'structure.json'), 'utf8')) as ShotStructure;
const audio = JSON.parse(fs.readFileSync(path.join(labDir, 'audio_evidence.json'), 'utf8')) as AudioEvidence;
const blocks = JSON.parse(fs.readFileSync(path.join(labDir, 'understanding_blocks.json'), 'utf8'));

const envelope = fs.readFileSync(rawPath, 'utf8').trim();
let response = envelope;
try {
  const parsed = JSON.parse(envelope.split('\n').filter(Boolean).pop() as string);
  if (parsed && typeof parsed.response === 'string') response = parsed.response;
} catch {
  // 已经是纯文本
}

const json = extractJson(response);
if (!json) throw new Error('原始输出中找不到 JSON');

const validated = validateBeats(json, { structure, audio, blocks, labDir });
const result: UnderstandingResult = {
  sampleId: structure.sampleId,
  engine: 'agy:claude-sonnet-5-5-medium (captured run)',
  modality: 'vision+asr',
  status: validated.beats.length ? 'COMPLETED' : 'BLOCKED',
  beats: validated.beats,
  characterGraph: validated.graph,
  globalNotes: [
    `证据来源：agy 真实运行输出 ${path.basename(rawPath)}（读本地关键帧 + ASR 文本 + 音频信号表）`,
    ...validated.notes,
  ],
  createdAt: new Date().toISOString(),
};
fs.writeFileSync(path.join(labDir, 'understanding_raw.txt'), response, 'utf8');
fs.writeFileSync(path.join(labDir, 'understanding.json'), JSON.stringify(result, null, 2), 'utf8');
console.log(JSON.stringify({ status: result.status, beats: result.beats.length, graph: result.characterGraph.length }, null, 2));
