/**
 * P0-B · 音频证据层。
 *
 * 只声明真实做到的层级：
 * - ASR 文本：本地 SenseVoice 逐窗识别，真实；
 * - 时间戳：来自 VAD/等长窗口切片边界，不是词级时间戳（网关不返回词级）；
 * - 语调/情绪：只给响度、静音比、基频中位数/波动等信号级证据，不宣称「听出了情绪」。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { callStudioAudioTranscribeAI } from '../ai-channel.ts';
import type { AudioEvidence, AsrSegmentEvidence, P0bShot, ShotProsody } from './types.ts';

const execFileAsync = promisify(execFile);
const FFMPEG = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
const DEFAULT_CHANNEL_ROOT = '/Volumes/SD/VSCode/豆包/AI 短剧';

export interface AudioPrep {
  audioRel: string;
  audioAbs: string;
  wavAbs: string;
  sha256: string;
  bytes: number;
}

/** 抽独立音轨（mp3，供 ASR；wav 16k mono，供信号分析）。 */
export async function prepareAudio(videoPath: string, outDir: string): Promise<AudioPrep | null> {
  const audioAbs = path.join(outDir, 'audio_track.mp3');
  const wavAbs = path.join(outDir, 'audio_track_16k.wav');
  try {
    await execFileAsync(FFMPEG, ['-hide_banner', '-y', '-i', videoPath, '-vn', '-ac', '2', '-ar', '44100', '-b:a', '128k', audioAbs], { timeout: 60000 });
    await execFileAsync(FFMPEG, ['-hide_banner', '-y', '-i', videoPath, '-vn', '-ac', '1', '-ar', '16000', '-f', 'wav', wavAbs], { timeout: 60000 });
  } catch {
    return null;
  }
  if (!fs.existsSync(audioAbs) || fs.statSync(audioAbs).size < 1024) return null;
  const buf = fs.readFileSync(audioAbs);
  return {
    audioRel: 'audio_track.mp3',
    audioAbs,
    wavAbs,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    bytes: buf.length,
  };
}

export interface PcmData {
  sampleRate: number;
  samples: Int16Array;
}

export function readWavPcm(file: string): PcmData {
  const buf = fs.readFileSync(file);
  // 44 字节标准 PCM wav 头（ffmpeg 输出固定）
  const sampleRate = buf.readUInt32LE(24);
  const dataOffset = 44;
  const n = Math.floor((buf.length - dataOffset) / 2);
  const samples = new Int16Array(n);
  for (let i = 0; i < n; i++) samples[i] = buf.readInt16LE(dataOffset + i * 2);
  return { sampleRate, samples };
}

function dbOf(rms: number): number {
  return rms > 0 ? 20 * Math.log10(rms / 32768) : -120;
}

/** 基频估计（自相关，60–500Hz），返回中位数/标准差；无可靠人声时为 null。 */
export function estimateF0(samples: Int16Array, sampleRate: number): { median: number | null; std: number | null; voicedRatio: number } {
  const frame = Math.round(sampleRate * 0.025);
  const hop = Math.round(sampleRate * 0.01);
  const minLag = Math.floor(sampleRate / 500);
  const maxLag = Math.floor(sampleRate / 60);
  const values: number[] = [];
  let frames = 0;
  for (let start = 0; start + frame + maxLag < samples.length; start += hop) {
    frames++;
    let rms = 0;
    for (let i = 0; i < frame; i++) rms += samples[start + i] * samples[start + i];
    rms = Math.sqrt(rms / frame);
    if (rms < 3000) continue; // 静音/气声不进基频统计
    let bestLag = 0;
    let best = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let corr = 0;
      let e1 = 0;
      let e2 = 0;
      for (let i = 0; i < frame; i++) {
        const a = samples[start + i];
        const b = samples[start + i + lag];
        corr += a * b;
        e1 += a * a;
        e2 += b * b;
      }
      const norm = corr / (Math.sqrt(e1 * e2) + 1e-9);
      if (norm > best) {
        best = norm;
        bestLag = lag;
      }
    }
    if (best > 0.6 && bestLag > 0) values.push(sampleRate / bestLag);
  }
  if (values.length < 8) return { median: null, std: null, voicedRatio: values.length / Math.max(1, frames) };
  const sorted = [...values].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const std = Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length);
  return { median: Math.round(median * 10) / 10, std: Math.round(std * 10) / 10, voicedRatio: values.length / Math.max(1, frames) };
}

export function computeShotProsody(wav: PcmData, shots: P0bShot[], asr: AsrSegmentEvidence[]): ShotProsody[] {
  return shots.map((shot) => {
    const start = Math.floor(shot.startSec * wav.sampleRate);
    const end = Math.min(wav.samples.length, Math.floor(shot.endSec * wav.sampleRate));
    let sumSq = 0;
    let voiced = 0;
    let speechSamples = 0;
    const threshold = 3000;
    for (let i = start; i < end; i++) {
      const v = wav.samples[i];
      sumSq += v * v;
      if (Math.abs(v) > threshold) speechSamples++;
      voiced++;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, voiced));
    const f0 = estimateF0(wav.samples.slice(start, end), wav.sampleRate);
    const lines = asr.filter((a) => a.endSec > shot.startSec && a.startSec < shot.endSec);
    const chars = lines.reduce((s, l) => s + l.text.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').length, 0);
    return {
      shotId: shot.shotId,
      rmsDb: Math.round(dbOf(rms) * 10) / 10,
      silenceRatio: Math.round((1 - speechSamples / Math.max(1, voiced)) * 1000) / 1000,
      f0MedianHz: f0.median,
      f0StdHz: f0.std,
      speechRate: shot.durationSec > 0.2 && chars ? Math.round((chars / shot.durationSec) * 100) / 100 : null,
      voicedRatio: Math.round(f0.voicedRatio * 1000) / 1000,
    };
  });
}


export interface RangeVs {
  startSec: number;
  endSec: number;
  durationSec: number;
  textChars: number;
  rmsDb: number;
  f0MedianHz: number | null;
  f0StdHz: number | null;
  voicedRatio: number;
  silenceRatio: number;
  pauseCount: number;
  silenceIntervals: Array<{ startSec: number; endSec: number; durationSec: number }>;
  speechRate: number | null;
  pitchTrend: { direction: 'RISING' | 'FALLING' | 'STABLE' | 'UNKNOWN'; deltaHz: number | null; points: Array<number | null> };
  volumeTrend: { direction: 'RISING' | 'FALLING' | 'STABLE' | 'UNKNOWN'; deltaDb: number | null; points: number[] };
  status: 'REAL_SIGNAL' | 'INSUFFICIENT_VOICED_SIGNAL';
}

/**
 * 对任意时间范围做真实声学分析。
 * 只返回信号级事实（RMS/F0/静音/停顿）与由信号直接得出的速度/趋势；
 * 不在这里推断情绪，情绪必须由上层显式标注 NOT_CLAIMED 或另有证据。
 */
export function analyzePcmRange(
  wav: PcmData,
  startSec: number,
  endSec: number,
  text = '',
): RangeVs {
  const durationSec = Math.max(0, endSec - startSec);
  const start = Math.max(0, Math.floor(startSec * wav.sampleRate));
  const end = Math.min(wav.samples.length, Math.floor(endSec * wav.sampleRate));
  const slice = wav.samples.slice(start, end);
  const n = slice.length;

  let sumSq = 0;
  let speechSamples = 0;
  let silenceRun = 0;
  const silenceIntervals: Array<{ startSec: number; endSec: number; durationSec: number }> = [];
  for (let i = 0; i < n; i += 1) {
    const v = slice[i];
    sumSq += v * v;
    if (Math.abs(v) >= 3000) {
      speechSamples += 1;
      silenceRun = 0;
    } else {
      silenceRun += 1;
      const minRun = Math.round(wav.sampleRate * 0.18);
      if (silenceRun === minRun) {
        const runStart = i - minRun + 1;
        silenceIntervals.push({
          startSec: Math.round((startSec + runStart / wav.sampleRate) * 1000) / 1000,
          endSec: Math.round((startSec + (i + 1) / wav.sampleRate) * 1000) / 1000,
          durationSec: Math.round((minRun / wav.sampleRate) * 1000) / 1000,
        });
      } else if (silenceRun > minRun && silenceIntervals.length) {
        const last = silenceIntervals[silenceIntervals.length - 1];
        if (Math.abs((startSec + i / wav.sampleRate) - last.endSec) < 0.002) {
          last.endSec = Math.round((startSec + (i + 1) / wav.sampleRate) * 1000) / 1000;
          last.durationSec = Math.round((last.endSec - last.startSec) * 1000) / 1000;
        }
      }
    }
  }

  const rms = Math.sqrt(sumSq / Math.max(1, n));
  const f0 = estimateF0(slice, wav.sampleRate);
  const chars = text.replace(/[^\p{Script=Han}\p{L}\d]/gu, '').length;

  const windowSec = Math.max(0.25, durationSec / 6);
  const volumePoints: number[] = [];
  for (let t = startSec; t < endSec - 0.05; t += windowSec) {
    const a = Math.floor(t * wav.sampleRate);
    const b = Math.min(wav.samples.length, Math.floor((t + windowSec) * wav.sampleRate));
    let s = 0;
    let count = 0;
    for (let i = a; i < b; i += 1) {
      s += wav.samples[i] * wav.samples[i];
      count += 1;
    }
    volumePoints.push(Math.round(dbOf(Math.sqrt(s / Math.max(1, count))) * 10) / 10);
  }

  const pitchPoints: Array<number | null> = [];
  const thirds = [0, 1, 2].map((i) => {
    const t0 = startSec + (durationSec * i) / 3;
    const t1 = startSec + (durationSec * (i + 1)) / 3;
    const a = Math.floor(t0 * wav.sampleRate);
    const b = Math.min(wav.samples.length, Math.floor(t1 * wav.sampleRate));
    const f = estimateF0(wav.samples.slice(a, b), wav.sampleRate);
    pitchPoints.push(f.median);
    return f.median;
  });

  const firstVol = volumePoints[0];
  const lastVol = volumePoints[volumePoints.length - 1];
  const deltaDb = firstVol !== undefined && lastVol !== undefined ? Math.round((lastVol - firstVol) * 10) / 10 : null;
  const volumeDirection = deltaDb === null ? 'UNKNOWN' : deltaDb >= 3 ? 'RISING' : deltaDb <= -3 ? 'FALLING' : 'STABLE';
  const validPitch = thirds.filter((v): v is number => typeof v === 'number');
  const deltaHz =
    validPitch.length >= 2
      ? Math.round((validPitch[validPitch.length - 1] - validPitch[0]) * 10) / 10
      : null;
  const pitchDirection =
    deltaHz === null ? 'UNKNOWN' : deltaHz >= 20 ? 'RISING' : deltaHz <= -20 ? 'FALLING' : 'STABLE';

  return {
    startSec: Math.round(startSec * 1000) / 1000,
    endSec: Math.round(endSec * 1000) / 1000,
    durationSec: Math.round(durationSec * 1000) / 1000,
    textChars: chars,
    rmsDb: Math.round(dbOf(rms) * 10) / 10,
    f0MedianHz: f0.median,
    f0StdHz: f0.std,
    voicedRatio: Math.round(f0.voicedRatio * 1000) / 1000,
    silenceRatio: Math.round((1 - speechSamples / Math.max(1, n)) * 1000) / 1000,
    pauseCount: silenceIntervals.length,
    silenceIntervals,
    speechRate:
      durationSec > 0.2 && chars > 0 ? Math.round((chars / durationSec) * 100) / 100 : null,
    pitchTrend: { direction: pitchDirection, deltaHz, points: pitchPoints },
    volumeTrend: { direction: volumeDirection, deltaDb, points: volumePoints },
    status: f0.median !== null && f0.voicedRatio >= 0.05 ? 'REAL_SIGNAL' : 'INSUFFICIENT_VOICED_SIGNAL',
  };
}

export async function buildAudioEvidence(params: {
  sampleId: string;
  videoPath: string;
  outDir: string;
  durationSec: number;
  shots: P0bShot[];
  hasAudio: boolean;
  channelRoot?: string;
}): Promise<AudioEvidence> {
  const empty: AudioEvidence = {
    sampleId: params.sampleId,
    audioRel: '',
    audioSha256: '',
    audioBytes: 0,
    durationSec: params.durationSec,
    asr: {
      available: false,
      engine: 'none',
      timestampSource: 'unknown',
      failureReason: params.hasAudio ? '音轨抽取失败' : '视频无音轨',
      segments: [],
    },
    prosody: { method: 'ffmpeg 16k mono PCM + 自相关基频 + RMS/静音比', shots: [] },
    evidenceLevel: {
      transcriptText: 'BLOCKED',
      wordTimestamps: 'NONE',
      prosodySignals: 'BLOCKED',
      emotionInference: 'NOT_CLAIMED',
    },
  };

  if (!params.hasAudio) {
    fs.writeFileSync(path.join(params.outDir, 'audio_evidence.json'), JSON.stringify(empty, null, 2), 'utf8');
    return empty;
  }

  const prep = await prepareAudio(params.videoPath, params.outDir);
  if (!prep) {
    fs.writeFileSync(path.join(params.outDir, 'audio_evidence.json'), JSON.stringify(empty, null, 2), 'utf8');
    return empty;
  }

  const result: AudioEvidence = {
    ...empty,
    audioRel: prep.audioRel,
    audioSha256: prep.sha256,
    audioBytes: prep.bytes,
    prosody: { method: 'ffmpeg 16k mono PCM + 自相关基频 + RMS/静音比', shots: [] },
  };

  // 真实 ASR：复用 P0-A 已落地的本地 SenseVoice 链路（只读通道配置，不写正式库）
  try {
    const audioBuffer = fs.readFileSync(prep.audioAbs);
    const transcript = await callStudioAudioTranscribeAI({
      activeRoot: params.channelRoot || DEFAULT_CHANNEL_ROOT,
      audioBase64: audioBuffer.toString('base64'),
      mimeType: 'audio/mp3',
      durationSec: params.durationSec,
      audioLocalPath: prep.audioAbs,
      audioRelPath: `${params.sampleId}/${prep.audioRel}`,
      audioSha256: prep.sha256,
      audioBytes: prep.bytes,
    });
    const segments: AsrSegmentEvidence[] = (transcript.segments || []).map((s, i) => ({
      id: `A${String(i + 1).padStart(2, '0')}`,
      startSec: Math.round(s.startSec * 1000) / 1000,
      endSec: Math.round(s.endSec * 1000) / 1000,
      text: s.text,
      timestampSource: (transcript.timestampSource === 'vad-window' ? 'vad-window' : transcript.timestampSource === 'model-estimate' ? 'model-estimate' : 'unknown'),
      shotIds: params.shots
        .filter((shot) => s.endSec > shot.startSec && s.startSec < shot.endSec)
        .map((shot) => shot.shotId),
    }));
    result.asr = {
      available: segments.length > 0,
      engine: transcript.engine,
      timestampSource: transcript.timestampSource,
      failureReason: segments.length ? undefined : 'ASR 未识别到人声',
      segments,
    };
    result.evidenceLevel.transcriptText = segments.length ? 'REAL' : 'BLOCKED';
    result.evidenceLevel.wordTimestamps = transcript.timestampSource === 'vad-window' ? 'VAD_WINDOW' : 'NONE';
  } catch (err) {
    result.asr.failureReason = err instanceof Error ? err.message : String(err);
  }

  try {
    const wav = readWavPcm(prep.wavAbs);
    result.prosody.shots = computeShotProsody(wav, params.shots, result.asr.segments);
    result.evidenceLevel.prosodySignals = result.prosody.shots.length ? 'REAL' : 'BLOCKED';
    result.evidenceLevel.emotionInference = result.prosody.shots.length ? 'WEAK_SIGNAL_ONLY' : 'NOT_CLAIMED';
  } catch (err) {
    result.prosody = { method: `信号分析失败：${err instanceof Error ? err.message : String(err)}`, shots: [] };
  }

  fs.writeFileSync(path.join(params.outDir, 'audio_evidence.json'), JSON.stringify(result, null, 2), 'utf8');
  return result;
}
