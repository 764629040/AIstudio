/**
 * P0-C3 · 本地人物视觉观测器调用层。
 *
 * 只调用本机 macOS Vision（系统框架），不访问云端、不读取模型配置、不接语义模型。
 * 检测结果只是「画面里出现了一个人体/人脸区域」，不是姓名、角色、关系或身份。
 * 如果本机没有 swift/Vision，返回 available=false；调用方必须记录能力缺口，不能补假框。
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.join(HERE, 'character-vision.swift');

export interface CharacterVisionInputImage {
  imageId: string;
  path: string;
}

export interface CharacterVisionBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CharacterVisionDetection {
  detectionId: string;
  kind: 'HUMAN' | 'FACE_ONLY';
  bbox: CharacterVisionBBox;
  confidence: number;
  faceVisible: boolean;
  faceBox?: CharacterVisionBBox | null;
  faceCaptureQuality?: number | null;
  meanRgb: [number, number, number];
  colorHistogram: number[];
  faceFeaturePrintAvailable: boolean;
  bodyFeaturePrintAvailable: boolean;
  source: string;
}

export interface CharacterVisionImage {
  imageId: string;
  path: string;
  width: number;
  height: number;
  status: 'OK' | 'FRAME_DECODE_FAILED' | 'VISION_REQUEST_FAILED';
  error?: string | null;
  detections: CharacterVisionDetection[];
}

export interface CharacterVisionPair {
  a: string;
  b: string;
  faceDistance?: number | null;
  bodyDistance?: number | null;
}

export interface CharacterVisionResult {
  schemaVersion: string;
  engine: string;
  engineVersion: string;
  available: boolean;
  reason?: string | null;
  images: CharacterVisionImage[];
  featurePairs: CharacterVisionPair[];
  processMs: number;
  stderr?: string;
}

export async function runLocalCharacterVision(
  images: CharacterVisionInputImage[],
): Promise<CharacterVisionResult> {
  const started = Date.now();
  if (process.platform !== 'darwin') {
    return {
      schemaVersion: 'p0c3.character_vision.v1',
      engine: 'macos-vision',
      engineVersion: 'UNAVAILABLE',
      available: false,
      reason: 'ONLY_MACOS_VISION',
      images: [],
      featurePairs: [],
      processMs: Date.now() - started,
    };
  }
  if (!fs.existsSync(SCRIPT_PATH)) {
    return {
      schemaVersion: 'p0c3.character_vision.v1',
      engine: 'macos-vision',
      engineVersion: 'UNAVAILABLE',
      available: false,
      reason: 'VISION_SCRIPT_NOT_FOUND',
      images: [],
      featurePairs: [],
      processMs: Date.now() - started,
    };
  }

  const inputPath = path.join(
    os.tmpdir(),
    `p0c3_character_vision_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.json`,
  );
  fs.writeFileSync(inputPath, JSON.stringify({ images }), 'utf8');
  try {
    const { stdout, stderr } = await execFileAsync('swift', [SCRIPT_PATH, inputPath], {
      maxBuffer: 64 * 1024 * 1024,
      timeout: 180_000,
      encoding: 'utf8',
    });
    const trimmed = stdout.trim();
    const parsed = JSON.parse(trimmed) as Omit<CharacterVisionResult, 'processMs' | 'stderr'>;
    return {
      ...parsed,
      processMs: Date.now() - started,
      stderr: stderr ? stderr.slice(0, 4000) : undefined,
    };
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stderr?: string; killed?: boolean };
    return {
      schemaVersion: 'p0c3.character_vision.v1',
      engine: 'macos-vision',
      engineVersion: 'PROCESS_FAILED',
      available: false,
      reason:
        e.code === 'ENOENT'
          ? 'SWIFT_NOT_FOUND'
          : e.killed
            ? 'VISION_TIMEOUT'
            : 'VISION_PROCESS_FAILED',
      images: [],
      featurePairs: [],
      processMs: Date.now() - started,
      stderr: String(e.stderr || e.message || '').slice(0, 4000),
    };
  } finally {
    try {
      fs.unlinkSync(inputPath);
    } catch {
      // 临时文件清理失败不影响结果。
    }
  }
}

/** 几何证据：只计算画面中的相对位置/大小，不代表身份。 */
export function boxAreaRatio(box: CharacterVisionBBox): number {
  return Math.max(0, Math.min(1, box.width)) * Math.max(0, Math.min(1, box.height));
}

export function boxCenter(box: CharacterVisionBBox): { x: number; y: number } {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

export function boxTouchesFrameEdge(box: CharacterVisionBBox, epsilon = 0.01): boolean {
  return box.x <= epsilon || box.y <= epsilon || box.x + box.width >= 1 - epsilon || box.y + box.height >= 1 - epsilon;
}

export function screenRegion(box: CharacterVisionBBox): 'LEFT' | 'CENTER' | 'RIGHT' {
  const cx = box.x + box.width / 2;
  if (cx < 0.333) return 'LEFT';
  if (cx > 0.667) return 'RIGHT';
  return 'CENTER';
}
