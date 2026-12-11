/**
 * L2 剧情段落层 · 独立持久化与版本管理（阶段 2）。
 *
 * 存储约束：
 * - L2 数据独立保存在反推库根目录下的 `l2_store/<sourceVideoId>/`，与 `analysis.json`、
 *   `review_findings.json` 平级但互不覆盖。
 * - 每次分析形成独立版本记录，旧版永久保留，不直接覆盖。
 * - 按 sourceVideoId 完全隔离；非法/跨目录路径直接拒绝。
 * - 原子落盘（临时文件 + rename），保存失败不产生半成品记录。
 * - 通过 L1 指纹识别过期：L1 变更后，旧 L2 标记 stale，历史版本仍可读取。
 *
 * 不引入 Firestore / GCS 等云端依赖；不改变正式剧库路径与现有数据位置。
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  assertSafeReverseStorageId,
  resolveReverseLabRootDir,
} from '../reverse-storage.ts';
import type { L2AnalysisRecord } from './l2-schema';

export interface L2IndexEntry {
  analysisId: string;
  sourceVideoId: string;
  version: number;
  createdAt: string;
  segmentCount: number;
  relationCount: number;
  overallStorySummary: string;
  l1Fingerprint: string;
  stale: boolean;
}

function l2StoreRoot(activeRoot: string): string {
  const { rootDir } = resolveReverseLabRootDir(activeRoot);
  return path.join(rootDir, 'l2_store');
}

function l2StoreDir(activeRoot: string, sourceVideoId: string): string {
  assertSafeReverseStorageId(sourceVideoId);
  const dir = path.join(l2StoreRoot(activeRoot), sourceVideoId);
  const root = l2StoreRoot(activeRoot);
  if (!dir.startsWith(root + path.sep)) {
    throw new Error(`非法 sourceVideoId 路径：${sourceVideoId}`);
  }
  return dir;
}

/** 原子写入：先写临时文件再 rename，避免半截 JSON。 */
function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function indexPath(activeRoot: string, sourceVideoId: string): string {
  return path.join(l2StoreDir(activeRoot, sourceVideoId), 'index.json');
}

function readIndex(activeRoot: string, sourceVideoId: string): L2IndexEntry[] {
  const file = indexPath(activeRoot, sourceVideoId);
  if (!fs.existsSync(file)) return [];
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { entries?: L2IndexEntry[] };
  return Array.isArray(raw.entries) ? raw.entries : [];
}

function writeIndex(activeRoot: string, sourceVideoId: string, entries: L2IndexEntry[]): void {
  atomicWriteJson(indexPath(activeRoot, sourceVideoId), { entries, updatedAt: new Date().toISOString() });
}

function toIndexEntry(record: L2AnalysisRecord, stale: boolean): L2IndexEntry {
  return {
    analysisId: record.analysisId,
    sourceVideoId: record.sourceVideoId,
    version: record.version,
    createdAt: record.createdAt,
    segmentCount: record.segments.length,
    relationCount: record.relations.length,
    overallStorySummary: record.overallStorySummary,
    l1Fingerprint: record.l1Fingerprint,
    stale,
  };
}

/** 判断记录是否相对当前 L1 指纹过期。 */
export function isStale(record: L2AnalysisRecord, currentL1Fingerprint: string): boolean {
  return record.l1Fingerprint !== currentL1Fingerprint;
}

/** 保存一份 L2 分析记录（独立版本，追加到索引，不删除旧版本）。 */
export function saveL2Analysis(activeRoot: string, record: L2AnalysisRecord): L2AnalysisRecord {
  assertSafeReverseStorageId(record.sourceVideoId);
  const dir = l2StoreDir(activeRoot, record.sourceVideoId);
  const file = path.join(dir, `${record.analysisId}.json`);

  const entries = readIndex(activeRoot, record.sourceVideoId).filter((e) => e.analysisId !== record.analysisId);
  entries.push(toIndexEntry(record, Boolean(record.stale)));
  entries.sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  atomicWriteJson(file, record);
  writeIndex(activeRoot, record.sourceVideoId, entries);
  return record;
}

/** 列出某 sourceVideoId 的全部历史版本（按时间升序）。可传入当前 L1 指纹回填 stale。 */
export function listL2Analyses(activeRoot: string, sourceVideoId: string, currentL1Fingerprint?: string): L2IndexEntry[] {
  assertSafeReverseStorageId(sourceVideoId);
  const entries = readIndex(activeRoot, sourceVideoId);
  return entries.map((e) => ({
    ...e,
    stale: currentL1Fingerprint ? e.l1Fingerprint !== currentL1Fingerprint : e.stale,
  }));
}

/** 读取指定版本；不存在返回 null。回填 stale 标记。 */
export function loadL2Analysis(
  activeRoot: string,
  sourceVideoId: string,
  analysisId: string,
  currentL1Fingerprint?: string,
): L2AnalysisRecord | null {
  assertSafeReverseStorageId(sourceVideoId);
  const dir = l2StoreDir(activeRoot, sourceVideoId);
  const file = path.join(dir, `${analysisId}.json`);
  if (!fs.existsSync(file)) return null;
  const record = JSON.parse(fs.readFileSync(file, 'utf8')) as L2AnalysisRecord;
  if (record.sourceVideoId !== sourceVideoId) {
    throw new Error(`L2 记录 sourceVideoId 不一致（${record.sourceVideoId} !== ${sourceVideoId}）`);
  }
  record.stale = currentL1Fingerprint ? record.l1Fingerprint !== currentL1Fingerprint : Boolean(record.stale);
  return record;
}

/** 读取最近一个版本；不存在返回 null。 */
export function latestL2Analysis(
  activeRoot: string,
  sourceVideoId: string,
  currentL1Fingerprint?: string,
): L2AnalysisRecord | null {
  const entries = listL2Analyses(activeRoot, sourceVideoId, currentL1Fingerprint);
  const latest = entries[entries.length - 1];
  if (!latest) return null;
  return loadL2Analysis(activeRoot, sourceVideoId, latest.analysisId, currentL1Fingerprint);
}

/** 列出 l2_store 下所有已有 L2 记录所属的 sourceVideoId（用于隔离清单）。 */
export function listL2SourceVideoIds(activeRoot: string): string[] {
  const root = l2StoreRoot(activeRoot);
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}
