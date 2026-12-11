/**
 * 剧情理解证据采集（阶段 B）。
 *
 * 从原视频提取可回溯证据：
 * - 每个 L1 镜头抽一张代表帧（中点时刻）。
 * - 提取音轨用于独立转写。
 *
 * 本模块只读原视频，不修改 L1、analysis.json 或任何历史产物；
 * 抽取结果写入导演证据目录，按作品隔离。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ShotRecord } from '../../l2/l1-types.ts';

const execFileAsync = promisify(execFile);

export interface CollectedFrame {
  shotId: string;
  /** 帧文件绝对路径。 */
  framePath: string;
  /** 抽取时刻（秒）。 */
  atSec: number;
}

export interface CollectedAudio {
  audioPath: string;
  mimeType: string;
  durationSec: number;
  /** base64 载荷（供通道上传；大文件调用方按需读取）。 */
  readBase64(): string;
}

/** 抽取单镜头代表帧。 */
async function extractShotFrame(videoPath: string, atSec: number, outPath: string): Promise<void> {
  await execFileAsync('ffmpeg', [
    '-hide_banner',
    '-loglevel', 'error',
    '-ss', atSec.toFixed(3),
    '-i', videoPath,
    '-frames:v', '1',
    '-vf', "scale='min(480,iw)':-2",
    '-q:v', '4',
    '-y',
    outPath,
  ]);
}

/**
 * 批量抽取镜头代表帧。
 * @returns 成功抽取的帧清单；失败镜头不抛断整体流程，记录空路径。
 */
export async function collectShotFrames(
  videoPath: string,
  shots: ShotRecord[],
  outDir: string,
): Promise<CollectedFrame[]> {
  fs.mkdirSync(outDir, { recursive: true });
  const out: CollectedFrame[] = [];
  for (const shot of shots) {
    const atSec = Number(((shot.startTime + shot.endTime) / 2).toFixed(3));
    const framePath = path.join(outDir, `${shot.shotId}.jpg`);
    try {
      await extractShotFrame(videoPath, atSec, framePath);
      out.push({ shotId: shot.shotId, framePath, atSec });
    } catch (err) {
      out.push({ shotId: shot.shotId, framePath: '', atSec });
      // 单帧失败不阻断；证据不足由上层在结果置信度中体现。
      void err;
    }
  }
  return out;
}

/** 探测视频时长与是否含音频流。 */
export async function probeMedia(videoPath: string): Promise<{ duration: number; hasAudio: boolean }> {
  const { stdout } = await execFileAsync('ffprobe', [
    '-hide_banner',
    '-show_entries',
    'stream=codec_type:format=duration',
    '-of', 'json',
    videoPath,
  ]);
  const parsed = JSON.parse(stdout) as {
    streams?: { codec_type?: string }[];
    format?: { duration?: string };
  };
  const hasAudio = (parsed.streams ?? []).some((s) => s.codec_type === 'audio');
  const duration = Number(parsed.format?.duration ?? '0');
  return { duration: Number.isFinite(duration) ? duration : 0, hasAudio };
}

/** 提取音轨为 m4a（16kHz 单声道），返回路径与读取器。 */
export async function extractAudioTrack(
  videoPath: string,
  outDir: string,
  baseName: string,
): Promise<CollectedAudio | null> {
  fs.mkdirSync(outDir, { recursive: true });
  const audioPath = path.join(outDir, `${baseName}.m4a`);
  try {
    await execFileAsync('ffmpeg', [
      '-hide_banner',
      '-loglevel', 'error',
      '-i', videoPath,
      '-vn',
      '-ac', '1',
      '-ar', '16000',
      '-c:a', 'aac',
      '-b:a', '64k',
      '-y',
      audioPath,
    ]);
    if (!fs.existsSync(audioPath) || fs.statSync(audioPath).size === 0) return null;
    return {
      audioPath,
      mimeType: 'audio/mp4',
      durationSec: 0,
      readBase64: () => fs.readFileSync(audioPath).toString('base64'),
    };
  } catch {
    return null;
  }
}
