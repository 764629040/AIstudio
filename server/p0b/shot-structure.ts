/**
 * P0-B · 镜头结构还原（真实 FFmpeg 检测 → 候选点/确认边界/模糊边界三分类）。
 *
 * 与旧实现（reverse-lab.ts:2197-2236）的关键差异：
 * - 旧实现把 `gt(scene,0.26)` 的命中直接当镜头、把 `gt(scene,0.14)` 当「动作峰」，
 *   并用 `d > 0.2` 丢弃短段，导致 shotDurs 之和小于视频总时长、覆盖不完整；
 * - 本模块保留全部时间片段（短镜头打 very_short 标记而不是删除），输出
 *   candidates / confirmedBoundaries / reviewBoundaries 三套对象，并做覆盖与重叠校验；
 * - 淡入淡出/叠化：由「1.2 秒内 ≥3 个中等分值点、且无强峰」识别为 gradual_transition，
 *   不再当普通硬切。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type {
  BoundaryCandidate,
  P0bShot,
  ShotStructure,
} from './types.ts';

const execFileAsync = promisify(execFile);
const FFMPEG = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH?.trim() || 'ffprobe';

export interface VideoProbe {
  durationSec: number;
  fps: number;
  frameCount: number;
  width: number;
  height: number;
  hasAudio: boolean;
  sizeBytes: number;
  sha256: string;
}

export async function probeVideo(videoPath: string): Promise<VideoProbe> {
  const { stdout } = await execFileAsync(FFPROBE, [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,width,height,r_frame_rate,nb_frames:format=duration,size',
    '-of', 'json',
    videoPath,
  ]);
  const info = JSON.parse(stdout || '{}') as {
    streams?: Array<{ codec_type?: string; width?: number; height?: number; r_frame_rate?: string; nb_frames?: string }>;
    format?: { duration?: string; size?: string };
  };
  const streams = info.streams || [];
  const v = streams.find((s) => s.codec_type === 'video') || {};
  const durationSec = Number(info.format?.duration || 0);
  if (!Number.isFinite(durationSec) || durationSec <= 0.1) throw new Error('无法读取有效视频时长');
  let fps = 30;
  if (v.r_frame_rate?.includes('/')) {
    const [a, b] = v.r_frame_rate.split('/').map(Number);
    if (a > 0 && b > 0) fps = Math.round((a / b) * 1000) / 1000;
  }
  const frameCount = Number(v.nb_frames) || Math.round(durationSec * fps);
  const buf = fs.readFileSync(videoPath);
  return {
    durationSec,
    fps,
    frameCount,
    width: Number(v.width || 0),
    height: Number(v.height || 0),
    hasAudio: streams.some((s) => s.codec_type === 'audio'),
    sizeBytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  };
}

interface RawPoint {
  timeSec: number;
  sceneScore: number;
  scdetScore: number;
}

function parseSceneMetadata(file: string): RawPoint[] {
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, 'utf8');
  const points: RawPoint[] = [];
  const blocks = text.split('frame:').filter((b) => b.trim());
  for (const block of blocks) {
    const t = block.match(/pts_time:([0-9.]+)/);
    const s = block.match(/lavfi\.scene_score=([0-9.]+)/);
    if (!t || !s) continue;
    const timeSec = Number(t[1]);
    const sceneScore = Number(s[1]);
    if (!Number.isFinite(timeSec) || !Number.isFinite(sceneScore)) continue;
    points.push({ timeSec, sceneScore, scdetScore: 0 });
  }
  return points;
}

/** 一次扫描得到所有 scene score ≥ 0.03 的变化点。 */
async function scanSceneScores(videoPath: string): Promise<RawPoint[]> {
  const tmp = path.join(os.tmpdir(), `p0b_scene_${process.pid}_${Date.now()}.txt`);
  await execFileAsync(FFMPEG, [
    '-hide_banner',
    '-i', videoPath,
    '-vf', `select='gt(scene,0.03)',metadata=print:file=${tmp}`,
    '-an',
    '-f', 'null',
    '-',
  ], { maxBuffer: 16 * 1024 * 1024, timeout: 120000 });
  const points = parseSceneMetadata(tmp);
  fs.rmSync(tmp, { force: true });
  return points;
}

/** scdet 分值补充：用来区分「硬切」与「快速运镜」。 */
async function scanScdetScores(videoPath: string): Promise<Array<{ timeSec: number; score: number }>> {
  try {
    const { stderr } = await execFileAsync(FFMPEG, [
      '-hide_banner', '-i', videoPath, '-vf', 'scdet=threshold=4', '-an', '-f', 'null', '-',
    ], { maxBuffer: 16 * 1024 * 1024, timeout: 120000 });
    return [...stderr.matchAll(/lavfi\.scd\.score:\s*([0-9.]+),\s*lavfi\.scd\.time:\s*([0-9.]+)/g)].map((m) => ({
      score: Number(m[1]),
      timeSec: Number(m[2]),
    }));
  } catch {
    return [];
  }
}

function nearestScore(list: Array<{ timeSec: number; score: number }>, t: number): number {
  let best = 0;
  for (const p of list) {
    if (Math.abs(p.timeSec - t) <= 0.06 && p.score > best) best = p.score;
  }
  return Math.round(best * 10) / 10;
}

/**
 * 候选点分类（纯函数，可离线测试）。
 * 判定顺序：
 *  1) 1.2s 内 ≥3 个 0.03–0.30 的点且无强峰 → 叠化/淡入淡出（gradual_transition）；
 *  2) 孤立强峰 ≥0.30 → 确认硬切；
 *  3) 0.18–0.30 孤立 → 模糊边界（needs_review）；
 *  4) 其余 → 运动候选（rejected_motion）。
 */
/** scdet 点（可能只出现在该列表里） */
export interface ScdetPoint {
  timeSec: number;
  score: number;
}

interface UnionPoint {
  timeSec: number;
  sceneScore: number;
  scdetScore: number;
}

function mergeNearby(list: UnionPoint[], gapSec: number): UnionPoint[] {
  const out: UnionPoint[] = [];
  for (const p of list) {
    const last = out[out.length - 1];
    if (last && p.timeSec - last.timeSec <= gapSec) {
      if (p.sceneScore > last.sceneScore || p.scdetScore > last.scdetScore) {
        out[out.length - 1] = {
          timeSec: p.sceneScore >= last.sceneScore ? p.timeSec : last.timeSec,
          sceneScore: Math.max(last.sceneScore, p.sceneScore),
          scdetScore: Math.max(last.scdetScore, p.scdetScore),
        };
      }
    } else {
      out.push({ ...p });
    }
  }
  return out;
}

/**
 * 候选点分类（纯函数，可离线测试）。
 *
 * 证据来源两路互补：
 * - `ffmpeg scene`：单帧画面差，对叠化/快切都能出分，但手持运动会持续产出 0.08–0.13 的噪声；
 * - `ffmpeg scdet`：基于帧块 MAE 的切换检测，对运动更稳，但对低分辨率片源分值整体偏低。
 *
 * 判定：
 *  1) 相邻 ≤0.1s 的 scdet 点视为同一转场（真实叠化会连续多帧命中；快切间隔 ≥0.15s 不会被并）；
 *     该组内 scene 分未达硬切、但组内 ≥2 帧 → 叠化/淡入淡出（confirmed，confidence 较低）。
 *  2) scene ≥0.30 或 scdet ≥8 → 确认硬切。
 *  3) scene ≥0.12 或 scdet ≥5.5 → 模糊边界（needs_review，不并入镜头）。
 *  4) 其余 → 运动候选（rejected_motion）。
 */
export function classifyCandidates(
  points: RawPoint[],
  scdet: ScdetPoint[] = [],
  opts: { fastCut?: boolean } = {},
): BoundaryCandidate[] {
  const confirmScdet = opts.fastCut ? 6 : 8;
  const reviewScdet = opts.fastCut ? 5 : 5.5;
  const union: UnionPoint[] = points
    .filter((p) => Number.isFinite(p.timeSec) && p.timeSec > 0)
    .map((p) => ({ timeSec: p.timeSec, sceneScore: p.sceneScore, scdetScore: p.scdetScore || nearestScore(scdet, p.timeSec) }));
  for (const s of scdet) {
    if (!Number.isFinite(s.timeSec) || s.timeSec <= 0) continue;
    if (union.some((u) => Math.abs(u.timeSec - s.timeSec) <= 0.06)) continue;
    union.push({ timeSec: s.timeSec, sceneScore: 0, scdetScore: s.score });
  }
  const sorted = union.sort((a, b) => a.timeSec - b.timeSec);

  // 直接按时间间隔分组：≤0.1s 视为同一转场（叠化会连续多帧命中，不能先合并掉）
  const groups: UnionPoint[][] = [];
  let cur: UnionPoint[] = [];
  for (const p of sorted) {
    const spanCap = 0.35;
    if (
      !cur.length ||
      (p.timeSec - cur[cur.length - 1].timeSec <= 0.1 && p.timeSec - cur[0].timeSec <= spanCap)
    ) {
      cur.push(p);
    } else {
      groups.push(cur);
      cur = [p];
    }
  }
  if (cur.length) groups.push(cur);

  const out: BoundaryCandidate[] = [];
  for (const g of groups) {
    const peak = g.reduce((a, b) => (b.scdetScore >= a.scdetScore ? b : a), g[0]);
    const scenePeak = Math.max(...g.map((x) => x.sceneScore));
    const scdetPeak = Math.max(...g.map((x) => x.scdetScore));
    const timeSec = Math.round(peak.timeSec * 1000) / 1000;
    const spread = g.length > 1 ? g[g.length - 1].timeSec - g[0].timeSec : 0;
    const base = { timeSec, sceneScore: Math.round(scenePeak * 1000) / 1000, scdetScore: Math.round(scdetPeak * 10) / 10 };

    if (g.length >= 2 && scenePeak < 0.35) {
      out.push({
        ...base,
        kind: 'gradual_transition',
        decision: 'confirmed_cut',
        confidence: 0.55,
        basis: `${g.length} 个连续帧点（跨度 ${spread.toFixed(2)}s，scene 峰值 ${scenePeak.toFixed(2)}），判定叠化/淡入淡出`,
      });
    } else if (scenePeak >= 0.3 || scdetPeak >= confirmScdet) {
      out.push({
        ...base,
        kind: 'hard_cut',
        decision: 'confirmed_cut',
        confidence: Math.min(0.99, 0.6 + Math.max(scenePeak, scdetPeak / 30) * 0.4),
        basis: `scene ${scenePeak.toFixed(2)} / scdet ${scdetPeak}，判定硬切`,
      });
    } else if (scenePeak >= 0.12 || scdetPeak >= reviewScdet) {
      out.push({
        ...base,
        kind: 'hard_cut',
        decision: 'needs_review',
        confidence: 0.45,
        basis: `scene ${scenePeak.toFixed(2)} / scdet ${scdetPeak} 介于运镜与剪辑之间，保留为模糊边界`,
      });
    } else {
      out.push({
        ...base,
        kind: 'motion_candidate',
        decision: 'rejected_motion',
        confidence: 0.2,
        basis: `scene ${scenePeak.toFixed(2)} / scdet ${scdetPeak} 低于剪辑阈值，判定为画面内运动/光线变化`,
      });
    }
  }
  return out.sort((a, b) => a.timeSec - b.timeSec);
}

export interface BuildShotsResult {
  shots: P0bShot[];
  coverage: ShotStructure['coverage'];
  absorbedNotes: string[];
}

/** 由确认边界构建镜头（纯函数）：不丢短镜头，覆盖整个时间轴。 */
export function buildShots(
  durationSec: number,
  fps: number,
  confirmed: BoundaryCandidate[],
  allCandidates: BoundaryCandidate[],
): BuildShotsResult {
  const cuts = confirmed
    .filter((c) => c.decision === 'confirmed_cut' && c.timeSec > 0.05 && c.timeSec < durationSec - 0.05)
    .sort((a, b) => a.timeSec - b.timeSec);
  // 去重：两个确认点在 0.1s 内合并（保留更强的一个）
  const dedup: BoundaryCandidate[] = [];
  for (const c of cuts) {
    const last = dedup[dedup.length - 1];
    if (last && c.timeSec - last.timeSec < 0.1) {
      if (c.confidence > last.confidence) dedup[dedup.length - 1] = c;
    } else dedup.push(c);
  }

  const bounds: Array<{ t: number; kind: 'start' | 'hard_cut' | 'gradual_transition' | 'end' }> = [
    { t: 0, kind: 'start' },
    ...dedup.map((c) => ({ t: c.timeSec, kind: c.kind as 'hard_cut' | 'gradual_transition' })),
    { t: durationSec, kind: 'end' as const },
  ];

  const absorbedNotes: string[] = [];
  const shots: P0bShot[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const startSec = bounds[i].t;
    const endSec = bounds[i + 1].t;
    const duration = Math.round((endSec - startSec) * 1000) / 1000;
    if (duration <= 0.001) continue;
    const index = shots.length + 1;
    const inside = allCandidates.filter(
      (c) => c.decision !== 'confirmed_cut' && c.timeSec > startSec + 0.02 && c.timeSec < endSec - 0.02,
    );
    const absorbed = inside.filter((c) => c.sceneScore >= 0.18);
    const flags: P0bShot['flags'] = [];
    if (duration < 0.2) flags.push('very_short');
    if (bounds[i].kind === 'hard_cut' && confirmed.find((c) => Math.abs(c.timeSec - startSec) < 0.01)?.decision === 'needs_review') {
      flags.push('weak_in');
    }
    if (bounds[i].kind === 'gradual_transition') flags.push('gradual_in');
    if (bounds[i + 1].kind === 'gradual_transition') flags.push('gradual_out');
    if (absorbed.length) flags.push('unresolved_candidate_inside');
    if (absorbed.length) {
      flags.push('merged_candidates');
      absorbedNotes.push(
        `S${String(index).padStart(2, '0')} 内有 ${absorbed.length} 个 0.18+ 画面变化点未作为独立镜头：${absorbed
          .map((c) => `${c.timeSec}s(${c.sceneScore})`)
          .join('、')}（判定为镜头内部变化，待人工复核）`,
      );
    }
    const inKind = bounds[i].kind;
    const outKind = bounds[i + 1].kind;
    shots.push({
      shotId: `S${String(index).padStart(2, '0')}`,
      index,
      startSec: Math.round(startSec * 1000) / 1000,
      endSec: Math.round(endSec * 1000) / 1000,
      durationSec: duration,
      startFrame: Math.round(startSec * fps),
      endFrame: Math.round(endSec * fps),
      inBoundary: inKind === 'end' ? 'hard_cut' : inKind,
      outBoundary: outKind === 'start' ? 'hard_cut' : outKind,
      sceneId: null,
      flags,
      visualSignature: null,
      keyframeRels: [],
      absorbedCandidateIndexes: absorbed.map((c) => allCandidates.indexOf(c)),
      mergeNotes: absorbed.map(
        (c) => `吸收 ${c.timeSec}s（分值 ${c.sceneScore}，${c.decision}），合并理由：分值未达确认阈值且时长/语义不足以独立成镜`,
      ),
    });
  }

  const coveredSec = shots.reduce((s, x) => s + x.durationSec, 0);
  const minShot = shots.length ? Math.min(...shots.map((s) => s.durationSec)) : 0;
  const maxShot = shots.length ? Math.max(...shots.map((s) => s.durationSec)) : 0;
  const coverage = {
    coveredSec: Math.round(coveredSec * 1000) / 1000,
    durationSec: Math.round(durationSec * 1000) / 1000,
    gapSec: Math.max(0, Math.round((durationSec - coveredSec) * 1000) / 1000),
    overlapSec: 0,
    coversFullTimeline: Math.abs(coveredSec - durationSec) <= 0.05,
    veryShortShotCount: shots.filter((s) => s.flags.includes('very_short')).length,
    minShotSec: minShot,
    maxShotSec: maxShot,
    avgShotSec: shots.length ? Math.round((durationSec / shots.length) * 100) / 100 : 0,
  };
  return { shots, coverage, absorbedNotes };
}

/** 2fps、32×18 RGB 抽样，用于同址/换景判断与镜头指纹（一次 ffmpeg 解码）。 */
export async function extractVisualSignatures(
  videoPath: string,
  durationSec: number,
  shots: P0bShot[],
): Promise<{ sampledFrames: number; perShot: Record<string, number[]> }> {
  const W = 32;
  const H = 18;
  const fps = 2;
  const buf = await execFileAsync(FFMPEG, [
    '-hide_banner', '-i', videoPath, '-an',
    '-vf', `fps=${fps},scale=${W}:${H}:flags=area`,
    '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-',
  ], { maxBuffer: 64 * 1024 * 1024, timeout: 180000, encoding: 'buffer' });
  const data = buf.stdout as unknown as Buffer;
  const frameSize = W * H * 3;
  const frames = Math.floor(data.length / frameSize);
  const perShotSum: Record<string, { sum: number[]; n: number }> = {};
  for (const s of shots) perShotSum[s.shotId] = { sum: new Array(28).fill(0), n: 0 };

  for (let f = 0; f < frames; f++) {
    const t = f / fps;
    const shot = shots.find((s) => t >= s.startSec && t < s.endSec) || shots[shots.length - 1];
    if (!shot) continue;
    const off = f * frameSize;
    const sig = new Array(28).fill(0);
    // 3×3 网格均值
    for (let gy = 0; gy < 3; gy++) {
      for (let gx = 0; gx < 3; gx++) {
        const x0 = Math.floor((gx * W) / 3);
        const x1 = Math.floor(((gx + 1) * W) / 3);
        const y0 = Math.floor((gy * H) / 3);
        const y1 = Math.floor(((gy + 1) * H) / 3);
        let r = 0, g = 0, b = 0, n = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const p = off + (y * W + x) * 3;
            r += data[p];
            g += data[p + 1];
            b += data[p + 2];
            n++;
          }
        }
        const cell = gy * 3 + gx;
        sig[cell * 3] = r / n / 255;
        sig[cell * 3 + 1] = g / n / 255;
        sig[cell * 3 + 2] = b / n / 255;
      }
    }
    // 整体亮度
    let lum = 0;
    for (let i = 0; i < frameSize; i += 3) lum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    sig[27] = lum / (W * H) / 255;
    const bucket = perShotSum[shot.shotId];
    for (let k = 0; k < sig.length; k++) bucket.sum[k] += sig[k];
    bucket.n++;
  }

  const perShot: Record<string, number[]> = {};
  for (const s of shots) {
    const b = perShotSum[s.shotId];
    if (b.n > 0) s.visualSignature = b.sum.map((v) => Math.round((v / b.n) * 1000) / 1000);
    perShot[s.shotId] = s.visualSignature || [];
  }
  return { sampledFrames: frames, perShot };
}

/** 给代表镜头抽展示关键帧（≤60 镜全抽中点；更多镜头只抽代表集）。 */
export async function extractShotKeyframes(
  videoPath: string,
  shots: P0bShot[],
  outDir: string,
  relPrefix: string,
  widths = 420,
): Promise<number> {
  // 每个镜头至少一张 mid 帧：镜头表、场景指纹和生成计划都要能回引真实画面。
  // 长视频只对抽样子集追加 in/out 帧，控制 ffmpeg 调用量（≤600 镜）。
  const maxMidShots = 600;
  const extraIdx = new Set<number>();
  if (shots.length > 60) {
    for (let i = 0; i < 12 && i < shots.length; i++) extraIdx.add(i);
    for (let i = Math.max(0, shots.length - 8); i < shots.length; i++) extraIdx.add(i);
    for (let i = 0; i < 24; i++) extraIdx.add(Math.round((i * (shots.length - 1)) / 23));
  }
  const selected = shots.length <= maxMidShots ? shots : shots.filter((s) => extraIdx.has(s.index - 1));
  const width = shots.length > 200 ? 260 : widths;
  fs.mkdirSync(outDir, { recursive: true });
  let count = 0;
  for (const shot of selected) {
    const mids = [shot.startSec + shot.durationSec * 0.5];
    if (extraIdx.has(shot.index - 1) && shot.durationSec >= 1.2) {
      mids.push(shot.startSec + Math.min(0.35, shot.durationSec * 0.2));
      mids.push(shot.endSec - Math.min(0.35, shot.durationSec * 0.2));
    }
    for (let k = 0; k < mids.length; k++) {
      const name = `${shot.shotId}_${k === 0 ? 'mid' : k === 1 ? 'in' : 'out'}.jpg`;
      const abs = path.join(outDir, name);
      try {
        await execFileAsync(FFMPEG, [
          '-hide_banner', '-y', '-ss', mids[k].toFixed(3), '-i', videoPath,
          '-frames:v', '1', '-vf', `scale='min(${width},iw)':-2`, '-q:v', '3', abs,
        ], { timeout: 30000 });
        shot.keyframeRels.push(`${relPrefix}/${name}`);
        count++;
      } catch {
        // 片尾/极短镜头的精确时间点可能落空，回退到镜头头部的安全位置再抽一次
        const fallback = Math.max(0, shot.startSec + 0.02);
        try {
          await execFileAsync(FFMPEG, [
            '-hide_banner', '-y', '-ss', fallback.toFixed(3), '-i', videoPath,
            '-frames:v', '1', '-vf', `scale='min(${width},iw)':-2`, '-q:v', '3', abs,
          ], { timeout: 30000 });
          shot.keyframeRels.push(`${relPrefix}/${name}`);
          count++;
        } catch {
          // 仍失败则保持无帧，由计划校验暴露为证据缺口
        }
      }
    }
  }
  return count;
}

/**
 * 补齐缺失的关键帧：输入侧 seek 失败时改用输出侧精确 seek（片尾镜头常见）。
 * 只补 mid 帧，供镜头表/计划回引真实画面。
 */
export async function ensureShotKeyframes(
  videoPath: string,
  shots: P0bShot[],
  outDir: string,
  relPrefix: string,
): Promise<number> {
  fs.mkdirSync(outDir, { recursive: true });
  let count = 0;
  for (const shot of shots) {
    if (shot.keyframeRels.length) continue;
    const name = `${shot.shotId}_mid.jpg`;
    const abs = path.join(outDir, name);
    const t = Math.max(0, shot.startSec + Math.max(0.02, shot.durationSec * 0.4));
    try {
      await execFileAsync(FFMPEG, [
        '-hide_banner', '-y', '-i', videoPath, '-ss', t.toFixed(3),
        '-frames:v', '1', '-vf', "scale='min(260,iw)':-2", '-q:v', '3', abs,
      ], { timeout: 30000 });
      shot.keyframeRels.push(`${relPrefix}/${name}`);
      count++;
    } catch {
      // 容器时长可能比视频流略长（片尾最后一帧之后无画面），退到片尾可解码帧
      try {
        await execFileAsync(FFMPEG, [
          '-hide_banner', '-y', '-sseof', '-0.25', '-i', videoPath,
          '-frames:v', '1', '-vf', "scale='min(260,iw)':-2", '-q:v', '3', abs,
        ], { timeout: 30000 });
        shot.keyframeRels.push(`${relPrefix}/${name}`);
        count++;
      } catch {
        // 仍失败则保持无帧，交由计划校验暴露
      }
    }
  }
  return count;
}

export async function detectShotStructure(
  videoPath: string,
  sampleId: string,
  outDir: string,
  sourceRel = 'source.mp4',
): Promise<{ structure: ShotStructure; probe: VideoProbe }> {
  const probe = await probeVideo(videoPath);
  const [rawPoints, scdet] = await Promise.all([scanSceneScores(videoPath), scanScdetScores(videoPath)]);
  // 剪辑密度自适应：scdet≥6 的切点中位间隔 <0.7s 视为快剪片，确认阈值下调到 6。
  const scdetCuts = scdet.filter((p) => p.score >= 6).map((p) => p.timeSec).sort((a, b) => a - b);
  const gaps = scdetCuts.slice(1).map((t, i) => t - scdetCuts[i]).sort((a, b) => a - b);
  const medianGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 999;
  const fastCut = scdetCuts.length >= 20 && medianGap < 0.7;
  const candidates = classifyCandidates(rawPoints, scdet, { fastCut });
  const confirmed = candidates.filter((c) => c.decision === 'confirmed_cut');
  const review = candidates.filter((c) => c.decision === 'needs_review');

  const { shots, coverage, absorbedNotes } = buildShots(probe.durationSec, probe.fps, confirmed, candidates);
  const kfDir = path.join(outDir, 'shots');
  const kfCount = await extractShotKeyframes(videoPath, shots, kfDir, `${sampleId}/shots`);
  await extractVisualSignatures(videoPath, probe.durationSec, shots);

  const totalDur = shots.reduce((s, x) => s + x.durationSec, 0);
  const checks: ShotStructure['validation']['checks'] = [
    {
      id: 'timeline_coverage',
      pass: Math.abs(totalDur - probe.durationSec) <= 0.05,
      detail: `镜头时长合计 ${totalDur.toFixed(3)}s / 视频 ${probe.durationSec.toFixed(3)}s，差 ${(probe.durationSec - totalDur).toFixed(3)}s`,
    },
    {
      id: 'no_overlap',
      pass: shots.every((s, i) => (i === 0 ? s.startSec === 0 : Math.abs(s.startSec - shots[i - 1].endSec) < 0.002)),
      detail: '相邻镜头首尾相接，无重叠',
    },
    {
      id: 'boundary_traceable',
      pass: shots.every((s) => s.startFrame >= 0 && s.endFrame <= probe.frameCount + 2),
      detail: '每个镜头都带秒级与帧号起止，可回溯原片',
    },
    {
      id: 'short_shots_flagged_not_dropped',
      pass: shots.every((s) => (s.durationSec < 0.2 ? s.flags.includes('very_short') : true)),
      detail: `短于 0.2s 的镜头 ${coverage.veryShortShotCount} 个，全部保留并标记 very_short`,
    },
    {
      id: 'review_boundaries_declared',
      pass: review.every((r) => !confirmed.some((c) => Math.abs(c.timeSec - r.timeSec) < 0.01)),
      detail: `模糊边界 ${review.length} 个未强行并入确认边界`,
    },
  ];

  const structure: ShotStructure = {
    sampleId,
    sourceRel,
    durationSec: probe.durationSec,
    fps: probe.fps,
    frameCount: probe.frameCount,
    width: probe.width,
    height: probe.height,
    hasAudio: probe.hasAudio,
    analysis: {
      generatedAt: new Date().toISOString(),
      candidateCount: candidates.length,
      confirmedCutCount: confirmed.length,
      needsReviewCount: review.length,
      rejectedMotionCount: candidates.filter((c) => c.decision === 'rejected_motion').length,
      candidates,
      confirmedBoundaries: confirmed.map((c) => c.timeSec),
      reviewBoundaries: review.map((c) => c.timeSec),
    },
    shots,
    coverage,
    validation: {
      pass: checks.every((c) => c.pass),
      checks,
    },
  };
  fs.writeFileSync(path.join(outDir, 'structure.json'), JSON.stringify(structure, null, 2), 'utf8');
  fs.writeFileSync(
    path.join(outDir, 'structure_notes.json'),
    JSON.stringify({ keyframeCount: kfCount, absorbedNotes }, null, 2),
    'utf8',
  );
  return { structure, probe };
}
