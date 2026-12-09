import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const REVERSE_SAFE_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;

export type ReverseStorageMode = 'auto' | 'local' | 'cloud';

export type ReverseStorageDurability =
  | 'host_persistent'
  | 'ephemeral_overlay_unsafe'
  | 'cloud_unconfigured_blocked';

export interface ReverseStorageStatus {
  checkedAt: string;
  requestedMode: ReverseStorageMode;
  activeAdapter: 'local_fs';
  resolvedRootDir: string;
  usedEnvOverride: boolean;
  envVarName: 'REVERSE_LAB_DATA_DIR' | 'DRAMA_ROOT' | 'DEFAULT_SANDBOX';
  isCloudRun: boolean;
  cloudRunService?: string;
  cloudRunRevision?: string;
  mountFsType: string;
  mountPoint: string;
  isEphemeralFs: boolean;
  durability: ReverseStorageDurability;
  cloudPersistenceReady: boolean;
  firestoreConfigured: boolean;
  gcsConfigured: boolean;
  overallPersistenceStatus: 'LOCAL_PERSISTENT' | 'BLOCKED';
  coldStartSafe: boolean;
  warningLevel: 'none' | 'critical';
  warningMessage: string;
  recommendedAction: string;
}

export interface ReverseStoredFileInfo {
  relPath: string;
  sizeBytes: number;
  sha256: string;
  mtimeIso: string;
}

export interface ReverseIntegrityIssue {
  itemId: string;
  severity: 'error' | 'warn';
  code:
    | 'id_mismatch'
    | 'missing_analysis_json'
    | 'missing_v1_baseline'
    | 'missing_snapshot_file'
    | 'missing_media_file'
    | 'empty_media_file'
    | 'cross_item_media_ref'
    | 'orphan_file_on_disk';
  relPath?: string;
  detail: string;
}

export interface ReverseItemIntegritySummary {
  itemId: string;
  title: string;
  versionCount: number;
  snapshotFilesOnDisk: number;
  hasV1Baseline: boolean;
  shotCount: number;
  referencedMediaCount: number;
  verifiedMediaCount: number;
  diskFileCount: number;
  diskTotalBytes: number;
  status: 'pass' | 'warn' | 'fail';
  issues: ReverseIntegrityIssue[];
}

export interface ReverseStorageIntegrityReport {
  checkedAt: string;
  storageStatus: ReverseStorageStatus;
  totalItems: number;
  passedItems: number;
  warnItems: number;
  failedItems: number;
  totalErrors: number;
  totalWarnings: number;
  overallStatus: 'pass' | 'warn' | 'fail';
  items: ReverseItemIntegritySummary[];
}

export interface ReverseIntegrityTargetItem {
  id: string;
  title: string;
  videoRel?: string;
  contactSheetRel?: string;
  adaptiveContactSheetRel?: string;
  audioTrackRel?: string;
  shots?: Array<{ clipId?: string; shotId?: string }>;
  versions?: Array<{ versionId: string; versionNumber: number; source?: string }>;
  testGenerationRuns?: Array<{
    runId: string;
    manifestRel?: string;
    shots?: Array<{ clipId: string; imageRel?: string; usedReferenceImages?: string[]; status?: string }>;
  }>;
  videoGenerationRuns?: Array<{
    runId: string;
    manifestRel?: string;
    shots?: Array<{
      clipId: string;
      videoRel?: string;
      referenceImageRel?: string;
      usedReferenceImages?: string[];
      decodeProbe?: { previewFrameRel?: string };
      stage?: string;
    }>;
  }>;
}

export class ReverseStorageModeBlockedError extends Error {
  statusCode = 503;
  code = 'CLOUD_PERSISTENCE_NOT_CONFIGURED';
  constructor(message: string) {
    super(message);
    this.name = 'ReverseStorageModeBlockedError';
  }
}

export function assertSafeReverseStorageId(id: string): string {
  const trimmed = String(id || '').trim();
  if (!REVERSE_SAFE_ID_RE.test(trimmed)) {
    throw new Error(`非法的作品档案 ID: ${trimmed || '(空)'}`);
  }
  return trimmed;
}

export function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function sha256File(absPath: string): string {
  return sha256Buffer(fs.readFileSync(absPath));
}

export function sanitizeRelPath(relPath: string): string {
  const norm = path.posix.normalize(String(relPath || '').replace(/\\/g, '/')).replace(/^\/+/, '');
  if (!norm || norm === '.' || norm === '..' || norm.startsWith('../') || norm.includes('/../')) {
    throw new Error(`非法相对路径: ${relPath}`);
  }
  return norm;
}

/**
 * 读取 Linux /proc/mounts 真实挂载点信息，严禁根据目录名猜测持久化能力。
 */
export function detectMountInfoForPath(targetPath: string): { fsType: string; mountPoint: string } {
  const abs = path.resolve(targetPath);
  if (process.platform !== 'linux' || !fs.existsSync('/proc/mounts')) {
    return { fsType: process.platform === 'darwin' ? 'apfs_or_host' : 'host_fs', mountPoint: path.parse(abs).root };
  }
  try {
    const lines = fs.readFileSync('/proc/mounts', 'utf8').split('\n').filter(Boolean);
    let bestMount = '/';
    let bestFs = 'unknown';
    for (const line of lines) {
      const parts = line.split(/\s+/);
      if (parts.length < 3) continue;
      const mountPoint = parts[1].replace(/\\040/g, ' ');
      const fsType = parts[2];
      const matches =
        mountPoint === '/' ||
        abs === mountPoint ||
        abs.startsWith(mountPoint.endsWith('/') ? mountPoint : `${mountPoint}/`);
      if (matches && mountPoint.length >= bestMount.length) {
        bestMount = mountPoint;
        bestFs = fsType;
      }
    }
    return { fsType: bestFs, mountPoint: bestMount };
  } catch {
    return { fsType: 'unknown', mountPoint: '/' };
  }
}

export function parseRequestedStorageMode(): ReverseStorageMode {
  const raw = String(process.env.REVERSE_LAB_STORAGE_MODE || 'auto').trim().toLowerCase();
  if (raw === 'local' || raw === 'cloud' || raw === 'auto') return raw;
  return 'auto';
}

export function resolveReverseLabRootDir(activeRoot: string): {
  rootDir: string;
  usedEnvOverride: boolean;
  envVarName: 'REVERSE_LAB_DATA_DIR' | 'DRAMA_ROOT' | 'DEFAULT_SANDBOX';
} {
  const override = String(process.env.REVERSE_LAB_DATA_DIR || '').trim();
  if (override) {
    return {
      rootDir: path.resolve(override),
      usedEnvOverride: true,
      envVarName: 'REVERSE_LAB_DATA_DIR',
    };
  }
  const hasDramaRootEnv = Boolean(String(process.env.DRAMA_ROOT || '').trim());
  return {
    rootDir: path.resolve(activeRoot, '.director_reverse_lab'),
    usedEnvOverride: false,
    envVarName: hasDramaRootEnv ? 'DRAMA_ROOT' : 'DEFAULT_SANDBOX',
  };
}

export function inspectReverseStorageStatus(activeRoot: string): ReverseStorageStatus {
  const requestedMode = parseRequestedStorageMode();
  const { rootDir, usedEnvOverride, envVarName } = resolveReverseLabRootDir(activeRoot);
  const isCloudRun = Boolean(process.env.K_SERVICE || process.env.K_REVISION);
  const mount = detectMountInfoForPath(rootDir);
  const isEphemeralFs = ['overlay', 'tmpfs', 'ramfs'].includes(mount.fsType.toLowerCase());

  const firestoreConfigured = false; // 阶段 1+2 未授权接入 Firestore
  const gcsConfigured = false; // 阶段 1+2 未授权接入 GCS
  const cloudPersistenceReady = firestoreConfigured && gcsConfigured;

  if (requestedMode === 'cloud' && !cloudPersistenceReady) {
    return {
      checkedAt: new Date().toISOString(),
      requestedMode,
      activeAdapter: 'local_fs',
      resolvedRootDir: rootDir,
      usedEnvOverride,
      envVarName,
      isCloudRun,
      cloudRunService: process.env.K_SERVICE || undefined,
      cloudRunRevision: process.env.K_REVISION || undefined,
      mountFsType: mount.fsType,
      mountPoint: mount.mountPoint,
      isEphemeralFs,
      durability: 'cloud_unconfigured_blocked',
      cloudPersistenceReady: false,
      firestoreConfigured,
      gcsConfigured,
      overallPersistenceStatus: 'BLOCKED',
      coldStartSafe: false,
      warningLevel: 'critical',
      warningMessage:
        '已要求 cloud 持久化模式，但 Firestore 与 Google Cloud Storage 尚未授权配置，已拒绝静默降级至临时目录。',
      recommendedAction:
        '请完成 Firestore + GCS 云端持久化授权配置，或在本地宿主机环境切换为 REVERSE_LAB_STORAGE_MODE=local 并配置 REVERSE_LAB_DATA_DIR。',
    };
  }

  if (isCloudRun || isEphemeralFs) {
    return {
      checkedAt: new Date().toISOString(),
      requestedMode,
      activeAdapter: 'local_fs',
      resolvedRootDir: rootDir,
      usedEnvOverride,
      envVarName,
      isCloudRun,
      cloudRunService: process.env.K_SERVICE || undefined,
      cloudRunRevision: process.env.K_REVISION || undefined,
      mountFsType: mount.fsType,
      mountPoint: mount.mountPoint,
      isEphemeralFs,
      durability: 'ephemeral_overlay_unsafe',
      cloudPersistenceReady: false,
      firestoreConfigured,
      gcsConfigured,
      overallPersistenceStatus: 'BLOCKED',
      coldStartSafe: false,
      warningLevel: 'critical',
      warningMessage: `当前运行在临时容器文件系统（${mount.fsType} @ ${mount.mountPoint}），尚未接入 Firestore + GCS 云端持久化。容器冷启动或重建后反推作品与媒体文件可能丢失！`,
      recommendedAction:
        '请随时点击「导出完整 ZIP 备份（含 SHA-256 清单）」下载本地留存；待完成 Firestore + GCS 授权并经真实冷启动验收后才具备云端持久化保障。',
    };
  }

  return {
    checkedAt: new Date().toISOString(),
    requestedMode,
    activeAdapter: 'local_fs',
    resolvedRootDir: rootDir,
    usedEnvOverride,
    envVarName,
    isCloudRun: false,
    mountFsType: mount.fsType,
    mountPoint: mount.mountPoint,
    isEphemeralFs: false,
    durability: 'host_persistent',
    cloudPersistenceReady: false,
    firestoreConfigured,
    gcsConfigured,
    overallPersistenceStatus: 'LOCAL_PERSISTENT',
    coldStartSafe: true,
    warningLevel: 'none',
    warningMessage: '',
    recommendedAction: usedEnvOverride
      ? `已启用宿主机独立持久化目录（REVERSE_LAB_DATA_DIR=${rootDir}），建议定期导出完整 ZIP 备份。`
      : `当前使用宿主机本地目录（${rootDir}），可通过 REVERSE_LAB_DATA_DIR 指定独立外置数据盘。`,
  };
}

/**
 * 统一存储适配层接口：
 * 阶段 1+2 实现 LocalFsReverseStorageAdapter；后续阶段 4 将新增 CloudFirestoreGcsAdapter 实现同一契约。
 */
export interface ReverseStorageAdapter {
  getRootDir(): string;
  getStatus(): ReverseStorageStatus;
  assertWriteAllowed(): void;
  listItemIds(): string[];
  hasItem(itemId: string): boolean;
  getItemDir(itemId: string): string;
  readItemJson<T>(itemId: string): T | null;
  writeItemJsonAtomic(itemId: string, data: unknown): void;
  writeSnapshotFile(
    itemId: string,
    versionId: string,
    snapshot: unknown,
  ): { relPath: string; sha256: string; sizeBytes: number };
  listSnapshotFiles(itemId: string): string[];
  readSnapshotFile<T>(itemId: string, versionId: string): T | null;
  listItemFiles(itemId: string): ReverseStoredFileInfo[];
  fileExists(itemId: string, relPath: string): boolean;
  readFileBuffer(itemId: string, relPath: string): Buffer;
  writeFileAtomic(itemId: string, relPath: string, data: Buffer | string): { relPath: string; sizeBytes: number; sha256: string };
  copyItemDirectoryTree(
    srcItemId: string,
    dstItemId: string,
    opts?: { excludeAnalysisJson?: boolean; includeSubdirs?: boolean },
  ): string[];
  deleteItemDirectory(itemId: string): boolean;
  commitStagedItemAtomic(stagedDir: string, targetItemId: string): void;
  runIntegrityAudit(loadItem: (itemId: string) => ReverseIntegrityTargetItem | null): ReverseStorageIntegrityReport;
}

export class LocalFsReverseStorageAdapter implements ReverseStorageAdapter {
  private readonly activeRoot: string;
  private readonly rootDir: string;

  constructor(activeRoot: string) {
    this.activeRoot = activeRoot;
    this.rootDir = resolveReverseLabRootDir(activeRoot).rootDir;
  }

  getRootDir(): string {
    fs.mkdirSync(this.rootDir, { recursive: true });
    return this.rootDir;
  }

  getStatus(): ReverseStorageStatus {
    return inspectReverseStorageStatus(this.activeRoot);
  }

  /**
   * 若显式配置 REVERSE_LAB_STORAGE_MODE=cloud 但云端未就绪，禁止静默降级写入临时目录。
   */
  assertWriteAllowed(): void {
    const st = this.getStatus();
    if (st.durability === 'cloud_unconfigured_blocked') {
      throw new ReverseStorageModeBlockedError(st.warningMessage);
    }
  }

  getItemDir(itemId: string): string {
    const safeId = assertSafeReverseStorageId(itemId);
    const root = this.getRootDir();
    const resolved = path.resolve(root, safeId);
    if (!resolved.startsWith(root + path.sep)) {
      throw new Error('非法作品路径越界');
    }
    return resolved;
  }

  private resolveItemSubPath(itemId: string, relPath: string): { safeRel: string; abs: string } {
    const dir = this.getItemDir(itemId);
    const safeRel = sanitizeRelPath(relPath);
    const abs = path.resolve(dir, safeRel);
    if (!abs.startsWith(dir + path.sep)) {
      throw new Error(`非法作品内部路径越界: ${relPath}`);
    }
    return { safeRel, abs };
  }

  listItemIds(): string[] {
    const root = this.getRootDir();
    const ids: string[] = [];
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !REVERSE_SAFE_ID_RE.test(entry.name)) continue;
      if (entry.name.startsWith('.')) continue;
      if (!fs.existsSync(path.join(root, entry.name, 'analysis.json'))) continue;
      ids.push(entry.name);
    }
    return ids.sort();
  }

  hasItem(itemId: string): boolean {
    try {
      const dir = this.getItemDir(itemId);
      return fs.existsSync(path.join(dir, 'analysis.json'));
    } catch {
      return false;
    }
  }

  readItemJson<T>(itemId: string): T | null {
    try {
      const dir = this.getItemDir(itemId);
      const metaPath = path.join(dir, 'analysis.json');
      if (!fs.existsSync(metaPath)) return null;
      return JSON.parse(fs.readFileSync(metaPath, 'utf8')) as T;
    } catch {
      return null;
    }
  }

  writeItemJsonAtomic(itemId: string, data: unknown): void {
    this.assertWriteAllowed();
    const dir = this.getItemDir(itemId);
    fs.mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, 'analysis.json');
    const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  }

  writeSnapshotFile(
    itemId: string,
    versionId: string,
    snapshot: unknown,
  ): { relPath: string; sha256: string; sizeBytes: number } {
    this.assertWriteAllowed();
    const safeVer = assertSafeReverseStorageId(versionId);
    const relPath = `snapshots/${safeVer}.json`;
    const payload = Buffer.from(JSON.stringify(snapshot, null, 2), 'utf8');
    return this.writeFileAtomic(itemId, relPath, payload);
  }

  listSnapshotFiles(itemId: string): string[] {
    const dir = this.getItemDir(itemId);
    const snapDir = path.join(dir, 'snapshots');
    if (!fs.existsSync(snapDir)) return [];
    return fs
      .readdirSync(snapDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.json') && !e.name.includes('.tmp.'))
      .map((e) => `snapshots/${e.name}`)
      .sort();
  }

  readSnapshotFile<T>(itemId: string, versionId: string): T | null {
    try {
      const safeVer = assertSafeReverseStorageId(versionId);
      const { abs } = this.resolveItemSubPath(itemId, `snapshots/${safeVer}.json`);
      if (!fs.existsSync(abs)) return null;
      return JSON.parse(fs.readFileSync(abs, 'utf8')) as T;
    } catch {
      return null;
    }
  }

  listItemFiles(itemId: string): ReverseStoredFileInfo[] {
    const dir = this.getItemDir(itemId);
    if (!fs.existsSync(dir)) return [];
    const results: ReverseStoredFileInfo[] = [];
    const walk = (cur: string) => {
      for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
        if (entry.name.includes('.tmp.')) continue;
        const full = path.join(cur, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          const stat = fs.statSync(full);
          const relPath = path.relative(dir, full).split(path.sep).join('/');
          results.push({
            relPath,
            sizeBytes: stat.size,
            sha256: sha256File(full),
            mtimeIso: stat.mtime.toISOString(),
          });
        }
      }
    };
    walk(dir);
    return results.sort((a, b) => a.relPath.localeCompare(b.relPath));
  }

  fileExists(itemId: string, relPath: string): boolean {
    try {
      const { abs } = this.resolveItemSubPath(itemId, relPath);
      return fs.existsSync(abs) && fs.statSync(abs).isFile();
    } catch {
      return false;
    }
  }

  readFileBuffer(itemId: string, relPath: string): Buffer {
    const { abs } = this.resolveItemSubPath(itemId, relPath);
    return fs.readFileSync(abs);
  }

  writeFileAtomic(
    itemId: string,
    relPath: string,
    data: Buffer | string,
  ): { relPath: string; sizeBytes: number; sha256: string } {
    this.assertWriteAllowed();
    const { safeRel, abs } = this.resolveItemSubPath(itemId, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const tmpPath = `${abs}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
    fs.writeFileSync(tmpPath, buf);
    fs.renameSync(tmpPath, abs);
    return {
      relPath: safeRel,
      sizeBytes: buf.length,
      sha256: sha256Buffer(buf),
    };
  }

  /**
   * 完整递归复制作品目录（包含 snapshots/、test_gen/、video_gen/ 等全部子目录），
   * 自动忽略临时文件（.tmp.）。
   */
  copyItemDirectoryTree(
    srcItemId: string,
    dstItemId: string,
    opts?: { excludeAnalysisJson?: boolean; includeSubdirs?: boolean },
  ): string[] {
    this.assertWriteAllowed();
    const srcDir = this.getItemDir(srcItemId);
    const dstDir = this.getItemDir(dstItemId);
    if (!fs.existsSync(srcDir)) {
      throw new Error(`源作品目录不存在: ${srcItemId}`);
    }
    fs.mkdirSync(dstDir, { recursive: true });
    const copied: string[] = [];
    const includeSubdirs = opts?.includeSubdirs !== false;

    const walkCopy = (relDir: string) => {
      const curSrc = relDir ? path.join(srcDir, relDir) : srcDir;
      const curDst = relDir ? path.join(dstDir, relDir) : dstDir;
      fs.mkdirSync(curDst, { recursive: true });
      for (const entry of fs.readdirSync(curSrc, { withFileTypes: true })) {
        if (entry.name.includes('.tmp.') || entry.name.endsWith('.tmp')) continue;
        const relEntry = relDir ? `${relDir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (includeSubdirs) walkCopy(relEntry);
          continue;
        }
        if (!entry.isFile()) continue;
        if (opts?.excludeAnalysisJson && relEntry === 'analysis.json') continue;
        const srcFile = path.join(curSrc, entry.name);
        const dstFile = path.join(curDst, entry.name);
        fs.copyFileSync(srcFile, dstFile);
        copied.push(relEntry);
      }
    };
    walkCopy('');
    return copied.sort();
  }

  deleteItemDirectory(itemId: string): boolean {
    const dir = this.getItemDir(itemId);
    if (!fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  }

  /**
   * 原子提交：先将隔离校验通过的目录复制到同一父目录下的隐藏暂存目录，再执行同文件系统 renameSync 原子切换。
   */
  commitStagedItemAtomic(stagedDir: string, targetItemId: string): void {
    this.assertWriteAllowed();
    const targetDir = this.getItemDir(targetItemId);
    const root = this.getRootDir();
    const parentStage = path.join(
      root,
      `.restore_stage_${targetItemId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    );
    try {
      fs.cpSync(stagedDir, parentStage, { recursive: true });
      if (fs.existsSync(targetDir)) {
        throw new Error(`目标作品 ${targetItemId} 已存在，拒绝覆盖提交`);
      }
      fs.renameSync(parentStage, targetDir);
    } catch (err) {
      try {
        if (fs.existsSync(parentStage)) fs.rmSync(parentStage, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
  }

  /**
   * 只读完整性对账：
   * 核查每个作品的 ID、v1 基线、独立 snapshots/、所有媒体相对路径（source/抽帧/音轨/test_gen/video_gen），
   * 检测缺失文件、零字节损坏文件与跨作品路径泄漏。绝不修改或删除任何文件。
   */
  runIntegrityAudit(loadItem: (itemId: string) => ReverseIntegrityTargetItem | null): ReverseStorageIntegrityReport {
    const storageStatus = this.getStatus();
    const root = this.getRootDir();
    const rawDirs = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && REVERSE_SAFE_ID_RE.test(d.name))
      .map((d) => d.name)
      .sort();

    const itemReports: ReverseItemIntegritySummary[] = [];

    for (const dirId of rawDirs) {
      const issues: ReverseIntegrityIssue[] = [];
      const item = loadItem(dirId);
      const diskFiles = this.listItemFiles(dirId);
      const diskTotalBytes = diskFiles.reduce((acc, f) => acc + f.sizeBytes, 0);

      if (!item) {
        issues.push({
          itemId: dirId,
          severity: 'error',
          code: 'missing_analysis_json',
          relPath: 'analysis.json',
          detail: '目录存在但缺少有效 analysis.json',
        });
        itemReports.push({
          itemId: dirId,
          title: dirId,
          versionCount: 0,
          snapshotFilesOnDisk: 0,
          hasV1Baseline: false,
          shotCount: 0,
          referencedMediaCount: 0,
          verifiedMediaCount: 0,
          diskFileCount: diskFiles.length,
          diskTotalBytes,
          status: 'fail',
          issues,
        });
        continue;
      }

      if (item.id !== dirId) {
        issues.push({
          itemId: dirId,
          severity: 'error',
          code: 'id_mismatch',
          relPath: 'analysis.json',
          detail: `目录名 (${dirId}) 与 analysis.json 内部 id (${item.id}) 不一致`,
        });
      }

      const versions = Array.isArray(item.versions) ? item.versions : [];
      const hasV1 = versions.some((v) => v.versionNumber === 1 || v.source === 'initial');
      if (!hasV1) {
        issues.push({
          itemId: dirId,
          severity: 'error',
          code: 'missing_v1_baseline',
          detail: '历史版本链缺少 v1 原始基线版本',
        });
      }

      const snapFiles = this.listSnapshotFiles(dirId);
      const snapSet = new Set(snapFiles);
      for (const ver of versions) {
        if (!ver.versionId) continue;
        const expectedSnap = `snapshots/${ver.versionId}.json`;
        if (!snapSet.has(expectedSnap)) {
          issues.push({
            itemId: dirId,
            severity: 'warn',
            code: 'missing_snapshot_file',
            relPath: expectedSnap,
            detail: `历史版本 ${ver.versionId} 尚未独立落盘至 snapshots/（兼容旧数据，下次保存将自动补写）`,
          });
        }
      }

      const mediaRefs: Array<{ label: string; rel: string }> = [];
      const addRef = (label: string, val?: string) => {
        if (typeof val === 'string' && val.trim()) {
          mediaRefs.push({ label, rel: val.trim() });
        }
      };
      addRef('videoRel', item.videoRel);
      addRef('contactSheetRel', item.contactSheetRel);
      addRef('adaptiveContactSheetRel', item.adaptiveContactSheetRel);
      addRef('audioTrackRel', item.audioTrackRel);

      for (const run of item.testGenerationRuns || []) {
        addRef(`test_gen[${run.runId}].manifest`, run.manifestRel);
        for (const s of run.shots || []) {
          addRef(`test_gen[${run.runId}].${s.clipId}`, s.imageRel);
          for (const refImg of s.usedReferenceImages || []) {
            addRef(`test_gen[${run.runId}].${s.clipId}.ref`, refImg);
          }
        }
      }
      for (const run of item.videoGenerationRuns || []) {
        addRef(`video_gen[${run.runId}].manifest`, run.manifestRel);
        for (const s of run.shots || []) {
          addRef(`video_gen[${run.runId}].${s.clipId}.video`, s.videoRel);
          addRef(`video_gen[${run.runId}].${s.clipId}.refImage`, s.referenceImageRel);
          addRef(`video_gen[${run.runId}].${s.clipId}.frame`, s.decodeProbe?.previewFrameRel);
          for (const refImg of s.usedReferenceImages || []) {
            addRef(`video_gen[${run.runId}].${s.clipId}.ref`, refImg);
          }
        }
      }

      let verifiedMediaCount = 0;
      for (const ref of mediaRefs) {
        const normalized = ref.rel.replace(/\\/g, '/').replace(/^\/+/, '');
        const slashIdx = normalized.indexOf('/');
        const refOwnerId = slashIdx > 0 ? normalized.slice(0, slashIdx) : '';
        const innerRel = slashIdx > 0 ? normalized.slice(slashIdx + 1) : normalized;

        if (refOwnerId && refOwnerId !== dirId) {
          issues.push({
            itemId: dirId,
            severity: 'error',
            code: 'cross_item_media_ref',
            relPath: normalized,
            detail: `${ref.label} 存在跨作品路径引用：指向 ${refOwnerId} 而非当前作品 ${dirId}`,
          });
          continue;
        }

        const absPath = path.resolve(root, dirId, innerRel);
        if (!absPath.startsWith(path.resolve(root, dirId) + path.sep) || !fs.existsSync(absPath)) {
          issues.push({
            itemId: dirId,
            severity: 'error',
            code: 'missing_media_file',
            relPath: normalized,
            detail: `${ref.label} 指向的媒体文件不存在：${normalized}`,
          });
          continue;
        }

        const stat = fs.statSync(absPath);
        if (stat.size <= 0) {
          issues.push({
            itemId: dirId,
            severity: 'error',
            code: 'empty_media_file',
            relPath: normalized,
            detail: `${ref.label} 指向的媒体文件为空（0 bytes）：${normalized}`,
          });
          continue;
        }
        verifiedMediaCount += 1;
      }

      const hasError = issues.some((i) => i.severity === 'error');
      const hasWarn = issues.some((i) => i.severity === 'warn');
      itemReports.push({
        itemId: dirId,
        title: item.title,
        versionCount: versions.length,
        snapshotFilesOnDisk: snapFiles.length,
        hasV1Baseline: hasV1,
        shotCount: Array.isArray(item.shots) ? item.shots.length : 0,
        referencedMediaCount: mediaRefs.length,
        verifiedMediaCount,
        diskFileCount: diskFiles.length,
        diskTotalBytes,
        status: hasError ? 'fail' : hasWarn ? 'warn' : 'pass',
        issues,
      });
    }

    const totalErrors = itemReports.reduce(
      (sum, it) => sum + it.issues.filter((x) => x.severity === 'error').length,
      0,
    );
    const totalWarnings = itemReports.reduce(
      (sum, it) => sum + it.issues.filter((x) => x.severity === 'warn').length,
      0,
    );

    return {
      checkedAt: new Date().toISOString(),
      storageStatus,
      totalItems: itemReports.length,
      passedItems: itemReports.filter((i) => i.status === 'pass').length,
      warnItems: itemReports.filter((i) => i.status === 'warn').length,
      failedItems: itemReports.filter((i) => i.status === 'fail').length,
      totalErrors,
      totalWarnings,
      overallStatus: totalErrors > 0 ? 'fail' : totalWarnings > 0 ? 'warn' : 'pass',
      items: itemReports,
    };
  }
}

export function createReverseStorageAdapter(activeRoot: string): LocalFsReverseStorageAdapter {
  return new LocalFsReverseStorageAdapter(activeRoot);
}
