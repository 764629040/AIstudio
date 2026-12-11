/**
 * L1 数据读取器（TS 侧只读）。
 *
 * 阶段 1 的 L1 引擎由 Python 实现，落盘在项目根 `tools/l1/output/<sourceVideoId>/l1.json`。
 * 本模块只负责读取与计算指纹，不重新检测切点，也不修改 L1 记录。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256Buffer } from '../reverse-storage.ts';
import type { L1AnalysisRecord } from './l1-types';

/** 从 server/l2/ 回到项目根。 */
export function projectRootFromL2Module(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
}

export function l1OutputDir(projectRoot: string): string {
  return path.join(projectRoot, 'tools', 'l1', 'output');
}

/** 读取指定 sourceVideoId 的 L1 记录；不存在或结构不符时抛出明确错误。 */
export function loadL1Analysis(projectRoot: string, sourceVideoId: string): L1AnalysisRecord {
  const file = path.join(l1OutputDir(projectRoot), sourceVideoId, 'l1.json');
  if (!fs.existsSync(file)) {
    throw new Error(`未找到 L1 记录：${file}`);
  }
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as L1AnalysisRecord;
  if (raw.layer !== 'L1_raw_shots' || !Array.isArray(raw.shots)) {
    throw new Error(`L1 记录结构不符（${sourceVideoId}）：缺少 shots 或 layer 标记错误`);
  }
  if (raw.sourceVideoId !== sourceVideoId) {
    throw new Error(`L1 记录 sourceVideoId 不一致（${raw.sourceVideoId} !== ${sourceVideoId}）`);
  }
  return raw;
}

/** 计算 L1 数据指纹：canonical JSON（按键排序）的 sha256。 */
export function computeL1Fingerprint(l1: L1AnalysisRecord): string {
  const canonical = JSON.stringify(l1, Object.keys(l1).sort());
  return sha256Buffer(Buffer.from(canonical, 'utf8'));
}
