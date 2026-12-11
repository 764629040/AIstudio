/**
 * P0-A 端到端真实验证（独立测试根，不写正式剧库）。
 *
 * 1. 用 ffmpeg 按生产同款参数从「新下载的视频」抽独立音轨 audio_track.mp3，计算 SHA256
 * 2. 走 callStudioAudioTranscribeAI（真实 AI Hub 网关 / SenseVoice）得到带时间戳的对白
 * 3. 按对白时间戳回抽视频画面帧，供人工核对声画对应
 * 4. 尝试跑完整反推流水线 analyzeVideoIntoReverseLab，产出 audioIncluded 证据
 *
 * 运行：npx tsx tools/reverse/run_p0a_e2e.ts <视频路径>
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

import { callStudioAudioTranscribeAI } from '../../server/ai-channel.ts';
import { analyzeVideoIntoReverseLab } from '../../server/reverse-lab.ts';

const VIDEO = process.argv[2] || '/tmp/p0a/short_src.mp4';
const REAL_ROOT = '/Volumes/SD/VSCode/豆包/AI 短剧';
const TEST_ROOT = path.join(os.tmpdir(), 'p0a-test-root');
const EVID_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/evidence/p0a');

function log(step: string, detail: string): void {
  console.log(`[${new Date().toISOString()}] ${step} — ${detail}`);
}

async function main(): Promise<void> {
  fs.mkdirSync(EVID_DIR, { recursive: true });
  fs.mkdirSync(TEST_ROOT, { recursive: true });
  // 独立测试根复用真实通道配置（只读复制，不动正式剧库）
  fs.copyFileSync(
    path.join(REAL_ROOT, '.studio_ai_channel.json'),
    path.join(TEST_ROOT, '.studio_ai_channel.json'),
  );
  const textModelOverride = process.env.P0A_TEXT_MODEL?.trim();
  if (textModelOverride) {
    const cfgPath = path.join(TEST_ROOT, '.studio_ai_channel.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Record<string, unknown>;
    cfg.textModel = textModelOverride;
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
    log('通道', `测试根 textModel 覆盖为 ${textModelOverride}（仅测试根，未改产品配置）`);
  }

  const dur = Number(
    execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', VIDEO])
      .toString()
      .trim(),
  );
  log('视频', `${path.basename(VIDEO)} 时长 ${dur.toFixed(2)}s`);

  // 1) 生产同款抽轨
  const audioPath = path.join(TEST_ROOT, 'audio_track.mp3');
  execFileSync('ffmpeg', [
    '-hide_banner', '-y', '-i', VIDEO,
    '-vn', '-t', String(Math.min(dur, 240)),
    '-ac', '1', '-ar', '16000', '-b:a', '64k',
    audioPath,
  ]);
  const audioBuf = fs.readFileSync(audioPath);
  const sha256 = crypto.createHash('sha256').update(audioBuf).digest('hex');
  const audioDur = Number(
    execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', audioPath])
      .toString()
      .trim(),
  );
  log('音轨', `${path.basename(audioPath)} ${audioBuf.length} bytes / ${audioDur.toFixed(2)}s / sha256=${sha256}`);

  // 2) 真实转写
  const t0 = Date.now();
  const transcript = await callStudioAudioTranscribeAI({
    activeRoot: TEST_ROOT,
    audioBase64: audioBuf.toString('base64'),
    mimeType: 'audio/mp3',
    durationSec: audioDur,
    audioLocalPath: audioPath,
    audioRelPath: 'p0a-test-root/audio_track.mp3',
    audioSha256: sha256,
    audioBytes: audioBuf.length,
  });
  log(
    '转写完成',
    `引擎=${transcript.engine} 时间戳来源=${transcript.timestampSource} 段落=${transcript.segments.length} 耗时=${(Date.now() - t0) / 1000}s`,
  );
  transcript.segments.slice(0, 12).forEach((s) => {
    console.log(`  ${s.timeRange} [${s.type}/${s.confidence}] ${s.text}`);
  });

  // 3) 按对白时间戳回抽画面帧（声画对应证据）
  const frameDir = path.join(EVID_DIR, 'frames');
  fs.mkdirSync(frameDir, { recursive: true });
  const picked = transcript.segments.slice(0, 3);
  picked.forEach((s, i) => {
    const mid = Math.max(0, (s.startSec + s.endSec) / 2);
    execFileSync('ffmpeg', [
      '-hide_banner', '-y', '-ss', mid.toFixed(2), '-i', VIDEO,
      '-frames:v', '1', '-vf', 'scale=480:-2', path.join(frameDir, `seg${i + 1}_${mid.toFixed(1)}s.jpg`),
    ]);
  });
  log('画面回抽', `${picked.length} 帧 → docs/evidence/p0a/frames/`);

  const audioEvidence = {
    stage: 'P0-A',
    ranAt: new Date().toISOString(),
    video: { path: VIDEO, durationSec: Number(dur.toFixed(2)) },
    audioTrack: { path: audioPath, bytes: audioBuf.length, durationSec: Number(audioDur.toFixed(2)), sha256 },
    engine: transcript.engine,
    timestampSource: transcript.timestampSource,
    attempts: transcript.attempts,
    segmentCount: transcript.segments.length,
    segments: transcript.segments.slice(0, 20),
    rawTranscript: transcript.rawTranscript,
    elapsedSec: (Date.now() - t0) / 1000,
    frameCrossCheck: picked.map((s, i) => ({ seg: i + 1, timeRange: s.timeRange, text: s.text, frame: `frames/seg${i + 1}_${((s.startSec + s.endSec) / 2).toFixed(1)}s.jpg` })),
  };
  fs.writeFileSync(path.join(EVID_DIR, 'p0a_e2e_audio.json'), JSON.stringify(audioEvidence, null, 2), 'utf8');

  // 4) 完整反推流水线
  let pipeline: Record<string, unknown>;
  try {
    const out = await analyzeVideoIntoReverseLab(TEST_ROOT, {
      uploadedVideoPath: VIDEO,
      uploadedOriginalName: path.basename(VIDEO),
      titleHint: 'P0A 端到端测试视频',
      onProgress: (e) => {
        if (e.traceStep) console.log(`  · ${e.traceStep.step} [${e.traceStep.status}] ${e.traceStep.detail}`);
      },
    });
    const item = out.item;
    pipeline = {
      ok: true,
      itemId: item.id,
      evidence: item.deepAnalysis?.evidence,
      audioTranscriptSegments: item.deepAnalysis?.audioTranscript?.segments?.length,
      shots: item.shots?.length,
    };
    log('流水线', `成功 itemId=${item.id} audioIncluded=${item.deepAnalysis?.evidence?.audioIncluded}`);
  } catch (err) {
    pipeline = { ok: false, error: err instanceof Error ? err.message : String(err) };
    log('流水线', `失败：${pipeline.error}`);
  }
  fs.writeFileSync(
    path.join(EVID_DIR, 'p0a_e2e_pipeline.json'),
    JSON.stringify({ stage: 'P0-A', ranAt: new Date().toISOString(), result: pipeline }, null, 2),
    'utf8',
  );
  console.log('\n证据已写入 docs/evidence/p0a/');
}

void main();
