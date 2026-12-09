import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import {
  getReverseItem,
  listReverseItems,
  type ReverseLabItem,
  type ReverseTestGenerationRun,
  type ReverseVideoGenerationRun,
} from './reverse-lab.ts';
import {
  assertSafeReverseStorageId,
  createReverseStorageAdapter,
  sanitizeRelPath,
  sha256Buffer,
  sha256File,
  type ReverseStorageDurability,
  type ReverseStorageMode,
} from './reverse-storage.ts';

export interface ReverseBackupItemEntry {
  itemId: string;
  title: string;
  currentVersionNumber: number;
  versionIds: string[];
  shotClipIds: string[];
  confirmedShotIds: string[];
  hasPublishKit: boolean;
  publishKitSourceVersion?: number;
  fileCount: number;
  totalBytes: number;
}

export interface ReverseBackupFileEntry {
  archivePath: string;
  itemId: string;
  logicalRelPath: string;
  sizeBytes: number;
  sha256: string;
}

export interface ReverseBackupManifest {
  manifestVersion: 1;
  exportedAt: string;
  scope: 'all' | 'single';
  sourceStorageMode: ReverseStorageMode;
  sourceDurability: ReverseStorageDurability;
  totalItems: number;
  totalFiles: number;
  totalBytes: number;
  items: ReverseBackupItemEntry[];
  files: ReverseBackupFileEntry[];
}

export type ReverseRestoreConflictPolicy = 'reject' | 'rename_copy';

export interface ReverseRestoreItemResult {
  sourceItemId: string;
  restoredItemId: string;
  renamed: boolean;
  title: string;
  versionCount: number;
  shotCount: number;
  verifiedFileCount: number;
  allHashesVerified: boolean;
}

export interface ReverseRestoreResult {
  restoredAt: string;
  conflictPolicy: ReverseRestoreConflictPolicy;
  totalRestoredItems: number;
  totalVerifiedFiles: number;
  allHashesVerified: boolean;
  items: ReverseRestoreItemResult[];
}

export class ReverseBackupVerificationError extends Error {
  statusCode = 422;
  code = 'BACKUP_VERIFICATION_FAILED';
  details: string[];
  constructor(message: string, details: string[] = []) {
    super(message);
    this.name = 'ReverseBackupVerificationError';
    this.details = details;
  }
}

export class ReverseBackupConflictError extends Error {
  statusCode = 409;
  code = 'BACKUP_RESTORE_CONFLICT';
  conflictingItemIds: string[];
  constructor(conflictingItemIds: string[]) {
    super(
      `目标存储中已存在同名作品（${conflictingItemIds.join('、')}），默认非覆盖策略已拒绝恢复以保护已有作品。`,
    );
    this.name = 'ReverseBackupConflictError';
    this.conflictingItemIds = conflictingItemIds;
  }
}

function rewriteRelPathOwner(rel: string | undefined, oldId: string, newId: string): string | undefined {
  if (!rel || typeof rel !== 'string') return rel;
  const norm = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm) return rel;
  if (norm.startsWith(`${oldId}/`)) return `${newId}/${norm.slice(oldId.length + 1)}`;
  const slashIdx = norm.indexOf('/');
  if (slashIdx > 0) return `${newId}/${norm.slice(slashIdx + 1)}`;
  return `${newId}/${norm}`;
}

/**
 * 只读导出爆款反推完整 ZIP 备份（含元数据、六段方案、全量历史版本独立 snapshots、手动修改、发布素材、全部媒体文件及 SHA-256 清单）。
 * 绝不修改源目录中任何文件。
 */
export function exportReverseLabBackupZip(
  activeRoot: string,
  opts?: { itemId?: string },
): {
  zipBuffer: Buffer;
  fileName: string;
  manifest: ReverseBackupManifest;
  zipSha256: string;
} {
  const adapter = createReverseStorageAdapter(activeRoot);
  const status = adapter.getStatus();

  const itemsToExport: ReverseLabItem[] = [];
  if (opts?.itemId) {
    const safeId = assertSafeReverseStorageId(opts.itemId);
    const found = getReverseItem(activeRoot, safeId);
    if (!found) {
      throw new Error(`未找到要备份的反推作品：${safeId}`);
    }
    itemsToExport.push(found);
  } else {
    itemsToExport.push(...listReverseItems(activeRoot));
  }

  const zip = new AdmZip();
  const manifestItems: ReverseBackupItemEntry[] = [];
  const manifestFiles: ReverseBackupFileEntry[] = [];

  for (const item of itemsToExport) {
    const diskFiles = adapter.listItemFiles(item.id);
    const addedRelSet = new Set<string>();
    let itemFileCount = 0;
    let itemTotalBytes = 0;

    for (const f of diskFiles) {
      const buf = adapter.readFileBuffer(item.id, f.relPath);
      const archivePath = `items/${item.id}/${f.relPath}`;
      zip.addFile(archivePath, buf);
      addedRelSet.add(f.relPath);
      const digest = sha256Buffer(buf);
      manifestFiles.push({
        archivePath,
        itemId: item.id,
        logicalRelPath: f.relPath,
        sizeBytes: buf.length,
        sha256: digest,
      });
      itemFileCount += 1;
      itemTotalBytes += buf.length;
    }

    // 兼容旧数据：若某历史版本尚未独立落盘至 snapshots/，导出时在内存中补齐至归档包（不修改源目录）
    for (const ver of item.versions || []) {
      if (!ver?.versionId) continue;
      const snapRel = `snapshots/${ver.versionId}.json`;
      if (addedRelSet.has(snapRel)) continue;
      const snapBuf = Buffer.from(
        JSON.stringify(
          {
            ...ver,
            itemId: item.id,
            isBaselineV1: ver.versionNumber === 1 || ver.source === 'initial',
            isManualSnapshot: ver.source === 'manual_save' || ver.source === 'manual_edit',
            synthesizedOnExportAt: new Date().toISOString(),
          },
          null,
          2,
        ),
        'utf8',
      );
      const archivePath = `items/${item.id}/${snapRel}`;
      zip.addFile(archivePath, snapBuf);
      addedRelSet.add(snapRel);
      manifestFiles.push({
        archivePath,
        itemId: item.id,
        logicalRelPath: snapRel,
        sizeBytes: snapBuf.length,
        sha256: sha256Buffer(snapBuf),
      });
      itemFileCount += 1;
      itemTotalBytes += snapBuf.length;
    }

    manifestItems.push({
      itemId: item.id,
      title: item.title,
      currentVersionNumber: item.currentVersionNumber || 1,
      versionIds: (item.versions || []).map((v) => v.versionId),
      shotClipIds: (item.shots || []).map((s) => s.clipId || s.shotId),
      confirmedShotIds: [...(item.confirmedShotIds || [])],
      hasPublishKit: Boolean(item.publishKit),
      publishKitSourceVersion: item.publishKit?.generatedFromVersion,
      fileCount: itemFileCount,
      totalBytes: itemTotalBytes,
    });
  }

  manifestFiles.sort((a, b) => a.archivePath.localeCompare(b.archivePath));
  manifestItems.sort((a, b) => a.itemId.localeCompare(b.itemId));

  const manifest: ReverseBackupManifest = {
    manifestVersion: 1,
    exportedAt: new Date().toISOString(),
    scope: opts?.itemId ? 'single' : 'all',
    sourceStorageMode: status.requestedMode,
    sourceDurability: status.durability,
    totalItems: manifestItems.length,
    totalFiles: manifestFiles.length,
    totalBytes: manifestFiles.reduce((acc, f) => acc + f.sizeBytes, 0),
    items: manifestItems,
    files: manifestFiles,
  };

  zip.addFile('backup-manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));
  const zipBuffer = zip.toBuffer();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = opts?.itemId
    ? `reverse-lab-${opts.itemId}-${stamp}.zip`
    : `reverse-lab-full-backup-${stamp}.zip`;

  return {
    zipBuffer,
    fileName,
    manifest,
    zipSha256: sha256Buffer(zipBuffer),
  };
}

function verifyStagedItemReferences(item: ReverseLabItem, stagedItemDir: string, expectedItemId: string): string[] {
  const errs: string[] = [];
  if (item.id !== expectedItemId) {
    errs.push(`作品 ID 不一致：manifest=${expectedItemId}，analysis.json=${item.id}`);
  }
  const checkRel = (label: string, rel?: string) => {
    if (!rel || typeof rel !== 'string' || !rel.trim()) return;
    const norm = rel.replace(/\\/g, '/').replace(/^\/+/, '');
    const slashIdx = norm.indexOf('/');
    const owner = slashIdx > 0 ? norm.slice(0, slashIdx) : '';
    const inner = slashIdx > 0 ? norm.slice(slashIdx + 1) : norm;
    if (owner && owner !== expectedItemId) {
      errs.push(`${label} 存在跨作品路径引用：${norm}（应属于 ${expectedItemId}）`);
      return;
    }
    const abs = path.resolve(stagedItemDir, inner);
    if (!abs.startsWith(stagedItemDir + path.sep) || !fs.existsSync(abs)) {
      errs.push(`${label} 引用的媒体文件在备份包中缺失：${norm}`);
    }
  };

  checkRel('videoRel', item.videoRel);
  checkRel('contactSheetRel', item.contactSheetRel);
  checkRel('adaptiveContactSheetRel', item.adaptiveContactSheetRel);
  checkRel('audioTrackRel', item.audioTrackRel);

  for (const run of item.testGenerationRuns || []) {
    checkRel(`test_gen[${run.runId}].manifestRel`, run.manifestRel);
    for (const s of run.shots || []) {
      checkRel(`test_gen[${run.runId}].${s.clipId}.imageRel`, s.imageRel);
      for (const refImg of s.usedReferenceImages || []) {
        checkRel(`test_gen[${run.runId}].${s.clipId}.usedReferenceImages`, refImg);
      }
    }
  }
  for (const run of item.videoGenerationRuns || []) {
    checkRel(`video_gen[${run.runId}].manifestRel`, run.manifestRel);
    for (const s of run.shots || []) {
      checkRel(`video_gen[${run.runId}].${s.clipId}.videoRel`, s.videoRel);
      checkRel(`video_gen[${run.runId}].${s.clipId}.referenceImageRel`, s.referenceImageRel);
      checkRel(`video_gen[${run.runId}].${s.clipId}.previewFrameRel`, s.decodeProbe?.previewFrameRel);
      for (const refImg of s.usedReferenceImages || []) {
        checkRel(`video_gen[${run.runId}].${s.clipId}.usedReferenceImages`, refImg);
      }
    }
  }
  return errs;
}

function rewriteStagedItemId(stagedItemDir: string, oldId: string, newId: string): void {
  const analysisPath = path.join(stagedItemDir, 'analysis.json');
  const item = JSON.parse(fs.readFileSync(analysisPath, 'utf8')) as ReverseLabItem;
  item.id = newId;
  item.contactSheetRel = rewriteRelPathOwner(item.contactSheetRel, oldId, newId);
  item.adaptiveContactSheetRel = rewriteRelPathOwner(item.adaptiveContactSheetRel, oldId, newId);
  item.audioTrackRel = rewriteRelPathOwner(item.audioTrackRel, oldId, newId);
  item.videoRel = rewriteRelPathOwner(item.videoRel, oldId, newId);

  if (Array.isArray(item.testGenerationRuns)) {
    item.testGenerationRuns = item.testGenerationRuns.map((run) => {
      const nextRun: ReverseTestGenerationRun = {
        ...run,
        manifestRel: rewriteRelPathOwner(run.manifestRel, oldId, newId) || run.manifestRel,
        shots: (run.shots || []).map((s) => ({
          ...s,
          itemId: newId,
          imageRel: rewriteRelPathOwner(s.imageRel, oldId, newId),
          usedReferenceImages: (s.usedReferenceImages || []).map(
            (r) => rewriteRelPathOwner(r, oldId, newId) || r,
          ),
        })),
      };
      const mfAbs = path.join(stagedItemDir, 'test_gen', run.runId, 'manifest.json');
      if (fs.existsSync(mfAbs)) {
        fs.writeFileSync(mfAbs, JSON.stringify(nextRun, null, 2), 'utf8');
      }
      return nextRun;
    });
  }

  if (Array.isArray(item.videoGenerationRuns)) {
    item.videoGenerationRuns = item.videoGenerationRuns.map((run) => {
      const nextRun: ReverseVideoGenerationRun = {
        ...run,
        manifestRel: rewriteRelPathOwner(run.manifestRel, oldId, newId) || run.manifestRel,
        shots: (run.shots || []).map((s) => ({
          ...s,
          itemId: newId,
          referenceImageRel: rewriteRelPathOwner(s.referenceImageRel, oldId, newId),
          videoRel: rewriteRelPathOwner(s.videoRel, oldId, newId),
          usedReferenceImages: (s.usedReferenceImages || []).map(
            (r) => rewriteRelPathOwner(r, oldId, newId) || r,
          ),
          decodeProbe: s.decodeProbe
            ? {
                ...s.decodeProbe,
                previewFrameRel: rewriteRelPathOwner(s.decodeProbe.previewFrameRel, oldId, newId),
              }
            : undefined,
        })),
      };
      const mfAbs = path.join(stagedItemDir, 'video_gen', run.runId, 'manifest.json');
      if (fs.existsSync(mfAbs)) {
        fs.writeFileSync(mfAbs, JSON.stringify(nextRun, null, 2), 'utf8');
      }
      return nextRun;
    });
  }

  const snapDir = path.join(stagedItemDir, 'snapshots');
  if (fs.existsSync(snapDir)) {
    for (const f of fs.readdirSync(snapDir)) {
      if (!f.endsWith('.json')) continue;
      const p = path.join(snapDir, f);
      try {
        const obj = JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, unknown>;
        obj.itemId = newId;
        fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8');
      } catch {
        // leave snapshot untouched if unparseable
      }
    }
  }

  fs.writeFileSync(analysisPath, JSON.stringify(item, null, 2), 'utf8');
}

/**
 * 隔离校验 + SHA-256 逐文件核验 + 默认非覆盖冲突拦截 + 原子提交恢复。
 * 任一步失败都将立即清理隔离目录，绝不影响已有作品。
 */
export function restoreReverseLabBackupZip(
  activeRoot: string,
  zipBuffer: Buffer,
  opts?: { conflictPolicy?: ReverseRestoreConflictPolicy },
): ReverseRestoreResult {
  const adapter = createReverseStorageAdapter(activeRoot);
  adapter.assertWriteAllowed();
  const conflictPolicy: ReverseRestoreConflictPolicy = opts?.conflictPolicy === 'rename_copy' ? 'rename_copy' : 'reject';

  const isolatedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reverse_lab_restore_'));
  const committedIdsForRollback: string[] = [];

  try {
    let zip: AdmZip;
    try {
      zip = new AdmZip(zipBuffer);
    } catch (e) {
      throw new ReverseBackupVerificationError(
        `备份包不是有效的 ZIP 文件：${e instanceof Error ? e.message : String(e)}`,
      );
    }

    const manifestEntry = zip.getEntry('backup-manifest.json');
    if (!manifestEntry) {
      throw new ReverseBackupVerificationError('备份包缺少 backup-manifest.json 清单，已拒绝恢复。');
    }

    let manifest: ReverseBackupManifest;
    try {
      manifest = JSON.parse(manifestEntry.getData().toString('utf8')) as ReverseBackupManifest;
    } catch {
      throw new ReverseBackupVerificationError('backup-manifest.json 无法解析为有效 JSON，已拒绝恢复。');
    }

    if (manifest.manifestVersion !== 1 || !Array.isArray(manifest.items) || !Array.isArray(manifest.files)) {
      throw new ReverseBackupVerificationError('backup-manifest.json 结构不合法或版本不受支持。');
    }
    if (manifest.items.length === 0) {
      throw new ReverseBackupVerificationError('备份清单中不包含任何作品。');
    }

    // 1) 在隔离临时目录解压并逐文件校验 SHA-256 与字节大小
    const verificationErrors: string[] = [];
    const expectedFilesByItem = new Map<string, Array<{ logicalRelPath: string; sha256: string; sizeBytes: number }>>();

    for (const fileMeta of manifest.files) {
      let safeItemId: string;
      let safeRel: string;
      try {
        safeItemId = assertSafeReverseStorageId(fileMeta.itemId);
        safeRel = sanitizeRelPath(fileMeta.logicalRelPath);
      } catch (e) {
        verificationErrors.push(`非法清单路径：${fileMeta.archivePath} (${e instanceof Error ? e.message : String(e)})`);
        continue;
      }
      const expectedArchivePath = `items/${safeItemId}/${safeRel}`;
      if (fileMeta.archivePath !== expectedArchivePath) {
        verificationErrors.push(`清单 archivePath 与 itemId/logicalRelPath 不一致：${fileMeta.archivePath}`);
        continue;
      }

      const entry = zip.getEntry(fileMeta.archivePath);
      if (!entry || entry.isDirectory) {
        verificationErrors.push(`备份包缺失清单声明的文件：${fileMeta.archivePath}`);
        continue;
      }

      const data = entry.getData();
      const actualSha = sha256Buffer(data);
      if (data.length !== fileMeta.sizeBytes) {
        verificationErrors.push(
          `文件字节数不匹配（${fileMeta.archivePath}）：期望 ${fileMeta.sizeBytes}，实际 ${data.length}`,
        );
        continue;
      }
      if (actualSha !== fileMeta.sha256) {
        verificationErrors.push(
          `SHA-256 校验失败（${fileMeta.archivePath}）：期望 ${fileMeta.sha256}，实际 ${actualSha}（文件可能已损坏或被篡改）`,
        );
        continue;
      }

      const destAbs = path.resolve(isolatedDir, 'items', safeItemId, safeRel);
      const itemIsolatedRoot = path.resolve(isolatedDir, 'items', safeItemId);
      if (!destAbs.startsWith(itemIsolatedRoot + path.sep)) {
        verificationErrors.push(`路径越界拦截：${fileMeta.archivePath}`);
        continue;
      }
      fs.mkdirSync(path.dirname(destAbs), { recursive: true });
      fs.writeFileSync(destAbs, data);

      const list = expectedFilesByItem.get(safeItemId) || [];
      list.push({ logicalRelPath: safeRel, sha256: actualSha, sizeBytes: data.length });
      expectedFilesByItem.set(safeItemId, list);
    }

    if (verificationErrors.length > 0) {
      throw new ReverseBackupVerificationError(
        `备份完整性校验未通过（共 ${verificationErrors.length} 项错误），已中止恢复且未改动任何已有作品：${verificationErrors[0]}`,
        verificationErrors,
      );
    }

    // 2) 校验每个作品的 ID、版本链、镜头映射与媒体文件引用完整性
    for (const itemEntry of manifest.items) {
      const safeItemId = assertSafeReverseStorageId(itemEntry.itemId);
      const stagedItemDir = path.resolve(isolatedDir, 'items', safeItemId);
      const analysisPath = path.join(stagedItemDir, 'analysis.json');
      if (!fs.existsSync(analysisPath)) {
        verificationErrors.push(`作品 ${safeItemId} 缺少 analysis.json`);
        continue;
      }
      let parsedItem: ReverseLabItem;
      try {
        parsedItem = JSON.parse(fs.readFileSync(analysisPath, 'utf8')) as ReverseLabItem;
      } catch {
        verificationErrors.push(`作品 ${safeItemId} 的 analysis.json 无法解析`);
        continue;
      }

      const actualVerIds = (parsedItem.versions || []).map((v) => v.versionId);
      for (const vid of itemEntry.versionIds || []) {
        if (!actualVerIds.includes(vid)) {
          verificationErrors.push(`作品 ${safeItemId} 缺失版本记录：${vid}`);
        }
      }
      const actualClipIds = (parsedItem.shots || []).map((s) => s.clipId || s.shotId);
      if (JSON.stringify(actualClipIds) !== JSON.stringify(itemEntry.shotClipIds || [])) {
        verificationErrors.push(`作品 ${safeItemId} 的镜头映射与清单不一致`);
      }

      verificationErrors.push(...verifyStagedItemReferences(parsedItem, stagedItemDir, safeItemId));
    }

    if (verificationErrors.length > 0) {
      throw new ReverseBackupVerificationError(
        `作品结构与关联校验未通过（共 ${verificationErrors.length} 项错误），已中止恢复：${verificationErrors[0]}`,
        verificationErrors,
      );
    }

    // 3) 非覆盖冲突检查（在任何写入之前整体判定）
    const conflicts: string[] = [];
    const targetPlan: Array<{
      sourceItemId: string;
      targetItemId: string;
      renamed: boolean;
      stagedDir: string;
      entry: ReverseBackupItemEntry;
    }> = [];

    for (const itemEntry of manifest.items) {
      const srcId = assertSafeReverseStorageId(itemEntry.itemId);
      const stagedDir = path.resolve(isolatedDir, 'items', srcId);
      const exists = adapter.hasItem(srcId);
      if (exists && conflictPolicy === 'reject') {
        conflicts.push(srcId);
        continue;
      }
      let targetId = srcId;
      let renamed = false;
      if (exists && conflictPolicy === 'rename_copy') {
        targetId = `rev_restored_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        renamed = true;
        rewriteStagedItemId(stagedDir, srcId, targetId);
      }
      targetPlan.push({
        sourceItemId: srcId,
        targetItemId: targetId,
        renamed,
        stagedDir,
        entry: itemEntry,
      });
    }

    if (conflicts.length > 0) {
      throw new ReverseBackupConflictError(conflicts);
    }

    // 4) 逐作品原子提交 + 提交后读回全量 SHA-256 与结构复核
    const restoredItems: ReverseRestoreItemResult[] = [];
    let totalVerifiedFiles = 0;

    for (const plan of targetPlan) {
      // 若发生了 rename_copy，提交前先记录改写后的目标哈希用于提交后复核
      const expectedPostCommitHashes = new Map<string, string>();
      if (plan.renamed) {
        const walkStaged = (cur: string) => {
          for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
            const full = path.join(cur, e.name);
            if (e.isDirectory()) walkStaged(full);
            else if (e.isFile()) {
              const rel = path.relative(plan.stagedDir, full).split(path.sep).join('/');
              expectedPostCommitHashes.set(rel, sha256File(full));
            }
          }
        };
        walkStaged(plan.stagedDir);
      } else {
        for (const f of expectedFilesByItem.get(plan.sourceItemId) || []) {
          expectedPostCommitHashes.set(f.logicalRelPath, f.sha256);
        }
      }

      adapter.commitStagedItemAtomic(plan.stagedDir, plan.targetItemId);
      committedIdsForRollback.push(plan.targetItemId);

      // 读回复核所有文件 SHA-256、ID、版本链与镜头映射
      const committedFiles = adapter.listItemFiles(plan.targetItemId);
      const committedMap = new Map(committedFiles.map((f) => [f.relPath, f.sha256]));
      let verifiedCount = 0;
      for (const [rel, expectedHash] of expectedPostCommitHashes.entries()) {
        const actual = committedMap.get(rel);
        if (!actual || actual !== expectedHash) {
          throw new ReverseBackupVerificationError(
            `提交后读回校验失败：${plan.targetItemId}/${rel} SHA-256 不一致（已回滚本次恢复批次）`,
          );
        }
        verifiedCount += 1;
      }

      const loaded = getReverseItem(activeRoot, plan.targetItemId);
      if (!loaded || loaded.id !== plan.targetItemId) {
        throw new ReverseBackupVerificationError(`提交后无法读回作品 ${plan.targetItemId}`);
      }
      const loadedVerIds = (loaded.versions || []).map((v) => v.versionId);
      for (const vid of plan.entry.versionIds || []) {
        if (!loadedVerIds.includes(vid)) {
          throw new ReverseBackupVerificationError(`提交后版本链缺失 ${vid}`);
        }
      }
      const loadedClipIds = (loaded.shots || []).map((s) => s.clipId || s.shotId);
      if (JSON.stringify(loadedClipIds) !== JSON.stringify(plan.entry.shotClipIds || [])) {
        throw new ReverseBackupVerificationError(`提交后镜头映射不一致：${plan.targetItemId}`);
      }

      totalVerifiedFiles += verifiedCount;
      restoredItems.push({
        sourceItemId: plan.sourceItemId,
        restoredItemId: plan.targetItemId,
        renamed: plan.renamed,
        title: loaded.title,
        versionCount: loadedVerIds.length,
        shotCount: loadedClipIds.length,
        verifiedFileCount: verifiedCount,
        allHashesVerified: true,
      });
    }

    return {
      restoredAt: new Date().toISOString(),
      conflictPolicy,
      totalRestoredItems: restoredItems.length,
      totalVerifiedFiles,
      allHashesVerified: true,
      items: restoredItems,
    };
  } catch (err) {
    // 若多作品恢复中途出错，仅回滚本次新提交的目录，绝不动已有作品
    for (const addedId of committedIdsForRollback) {
      try {
        adapter.deleteItemDirectory(addedId);
      } catch {
        // ignore rollback cleanup error
      }
    }
    throw err;
  } finally {
    try {
      fs.rmSync(isolatedDir, { recursive: true, force: true });
    } catch {
      // ignore temp dir cleanup error
    }
  }
}
