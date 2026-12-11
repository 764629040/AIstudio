/**
 * P0-C1 · 对白/声学技能共享工具。
 *
 * 复用已有能力，不重复实现：
 * - 音轨抽取与 ASR：server/p0b/audio-evidence.ts + ai-channel.ts 的 SenseVoice 链路；
 * - 声学分析：P0-B 的 RMS/F0/静音比能力；
 * - 路径约束：reverse-skill-common.ts 的 outDir 越界校验。
 */

import fs from 'node:fs';
import path from 'node:path';

import { createReverseStorageAdapter } from '../../reverse-storage.ts';
import type { ShotStructure } from '../../p0b/types.ts';
import type { SkillExecutionContext } from '../skill-types.ts';
import { readJson, resolveItemWorkDir } from './reverse-skill-common.ts';

export const DEFAULT_ASR_CHANNEL_ROOT = '/Volumes/SD/VSCode/豆包/AI 短剧';

/** ASR 只读取通道配置，不写正式库；测试条目没有配置时回落到已有正式通道。 */
export function resolveAsrChannelRoot(activeRoot: string): string {
  const fromEnv = process.env.STUDIO_ASR_CHANNEL_ROOT?.trim();
  if (fromEnv) return fromEnv;
  if (fs.existsSync(path.join(activeRoot, '.studio_ai_channel.json'))) return activeRoot;
  return DEFAULT_ASR_CHANNEL_ROOT;
}

export function assertVideoInItem(itemDir: string, videoPath: string): string {
  const resolved = path.resolve(videoPath);
  if (!resolved.startsWith(itemDir + path.sep) || !fs.existsSync(resolved)) {
    throw new Error(`视频不存在或不属于当前作品：${resolved}`);
  }
  return resolved;
}

export function readShotStructure(
  ctx: SkillExecutionContext,
  explicitPath?: string,
): { structurePath: string; structure: ShotStructure } | null {
  const raw = explicitPath || '';
  if (!raw) return null;
  const resolved = path.resolve(raw);
  const structure = readJson<ShotStructure>(resolved);
  if (!structure || !Array.isArray(structure.shots)) return null;
  return { structurePath: resolved, structure };
}

export function itemRelative(activeRoot: string, itemId: string, absPath: string): string {
  const itemDir = createReverseStorageAdapter(activeRoot).getItemDir(itemId);
  const rel = path.relative(itemDir, absPath);
  return rel && !rel.startsWith('..') ? rel.split(path.sep).join('/') : absPath;
}

export function ensureOutDir(ctx: SkillExecutionContext): { itemDir: string; outDir: string } | null {
  return resolveItemWorkDir(ctx);
}
