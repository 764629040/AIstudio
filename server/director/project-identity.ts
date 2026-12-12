/**
 * AI 导演 · 项目身份与作品身份解析器（ProjectIdentityResolver · V2 阶段 A2）。
 *
 * 核心契约：
 * 1. 支持中文项目名、中文作品名与中文目录，绝不通过放松路径安全换取中文支持；
 * 2. 严格分离 projectId / workId / runId 三个层级：
 *    - projectId（prj_...）：项目级不可变唯一身份，项目重命名后保持不变；
 *    - workId（wrk_...）：同一项目下各作品/分集/反推条目的独立身份，绝不串读；
 *    - runId（run_...）：同一作品每次执行批次的独立追踪号；
 * 3. 所有存储路径均经过边界校验（禁止 `..`、斜杠、空字节、控制字符与目录逃逸）；
 * 4. 兼容现有 DirectorKernel 与反推工作台（reverseItem）。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertSafeReverseStorageId, resolveReverseLabRootDir } from '../reverse-storage.ts';

export const IDENTITY_SCHEMA_VERSION = 'aistudio.project_identity.v2' as const;
export const PROJECT_MARKER_FILENAME = '.director_identity.json' as const;

const RESERVED_OS_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

export type IdentityErrorCode =
  | 'INVALID_NAME'
  | 'INVALID_ID'
  | 'PATH_TRAVERSAL'
  | 'IDENTITY_CONFLICT'
  | 'PROJECT_NOT_FOUND'
  | 'WORK_NOT_FOUND'
  | 'CROSS_WORK_ACCESS';

export class ProjectIdentityError extends Error {
  readonly code: IdentityErrorCode;
  readonly detail?: Record<string, unknown>;
  constructor(code: IdentityErrorCode, message: string, detail?: Record<string, unknown>) {
    super(message);
    this.name = 'ProjectIdentityError';
    this.code = code;
    this.detail = detail;
  }
}

export type WorkKind = 'original_script' | 'reverse_video' | 'hybrid';

export interface ProjectWorkRecord {
  workId: string;
  projectId: string;
  displayName: string;
  workKind: WorkKind;
  /** 可选绑定的反推工作台 itemId（兼容现有反推体系）。 */
  reverseItemId?: string;
  /** 可选绑定的脚本/作品相对路径（位于项目目录内）。 */
  relativePath?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectIdentityRecord {
  schemaVersion: typeof IDENTITY_SCHEMA_VERSION;
  projectId: string;
  displayName: string;
  /** 相对于 activeRoot 的目录名（支持中文目录名，已做路径安全校验）。 */
  directoryName: string;
  previousNames: Array<{ name: string; renamedAt: string }>;
  works: Record<string, ProjectWorkRecord>;
  createdAt: string;
  updatedAt: string;
}

export interface IdentityRegistryFile {
  schemaVersion: typeof IDENTITY_SCHEMA_VERSION;
  updatedAt: string;
  projects: Record<string, ProjectIdentityRecord>;
}

export interface ResolvedWorkIdentity {
  projectId: string;
  workId: string;
  runId: string;
  projectDisplayName: string;
  workDisplayName: string;
  workKind: WorkKind;
  directoryName: string;
  projectDirPath: string;
  /** 专属于该 (projectId, workId) 的隔离存储目录（ASCII 安全路径，绝不串读）。 */
  workStorageDir: string;
  /** 兼容现有审计/内核的 ASCII 安全归属键。 */
  auditKey: string;
  reverseItemId?: string;
}

// ---- 严格路径与名称安全校验 -------------------------------------------------

/**
 * 校验展示名/目录名：允许中文、字母、数字、常见书名号与标点，
 * 但严格拦截路径穿越、路径分隔符、空字节、控制字符与系统保留名。
 */
export function assertSafeDisplayName(raw: string, label = '名称'): string {
  const str = String(raw ?? '');
  if (/[\x00-\x1f\x7f]/.test(str)) {
    throw new ProjectIdentityError('INVALID_NAME', `${label}包含非法控制字符或空字节`, { label });
  }
  const trimmed = str.trim();
  if (!trimmed || trimmed.length > 120) {
    throw new ProjectIdentityError('INVALID_NAME', `${label}不能为空且长度不得超过 120 个字符`, {
      label,
      length: trimmed.length,
    });
  }
  if (trimmed === '.' || trimmed === '..' || trimmed.includes('..')) {
    throw new ProjectIdentityError('PATH_TRAVERSAL', `${label}包含路径穿越片段（..）`, { label, value: trimmed });
  }
  if (/[\\/:*?"<>|]/.test(trimmed)) {
    throw new ProjectIdentityError('PATH_TRAVERSAL', `${label}包含非法路径分隔符或系统保留符号`, {
      label,
      value: trimmed,
    });
  }
  const baseUpper = trimmed.replace(/\.+$/, '').toUpperCase();
  if (RESERVED_OS_NAMES.has(baseUpper)) {
    throw new ProjectIdentityError('INVALID_NAME', `${label}不得使用系统保留名称`, { label, value: trimmed });
  }
  return trimmed;
}

/** 校验稳定存储 ID（ASCII 安全，严格兼容 assertSafeReverseStorageId）。 */
export function assertSafeStorageId(raw: string, label = '标识 ID'): string {
  const value = String(raw ?? '').trim();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new ProjectIdentityError('INVALID_ID', `${label}格式非法：仅允许字母/数字/下划线/短横线（1-128 位）`, {
      label,
      value,
    });
  }
  return assertSafeReverseStorageId(value);
}

/** 校验目标路径严格位于 rootDir 内部，防止任何路径穿越或逃逸。 */
export function assertWithinRoot(rootDir: string, targetPath: string, label = '目标路径'): string {
  const rootAbs = path.resolve(rootDir);
  const targetAbs = path.resolve(targetPath);
  const rel = path.relative(rootAbs, targetAbs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new ProjectIdentityError('PATH_TRAVERSAL', `${label}越出允许根目录范围`, {
      rootAbs,
      targetAbs,
    });
  }
  return targetAbs;
}

/** 生成新的不可变 ID（纯 ASCII 安全）。 */
export function generateProjectId(): string {
  return `prj_${crypto.randomBytes(8).toString('hex')}`;
}

export function generateWorkId(): string {
  return `wrk_${crypto.randomBytes(8).toString('hex')}`;
}

export function generateRunId(): string {
  return `run_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

// ---- 持久化读写（原子写） ---------------------------------------------------

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function registryPathOf(activeRoot: string): string {
  const { rootDir } = resolveReverseLabRootDir(activeRoot);
  return path.join(rootDir, '_director_identities', 'registry.json');
}

function workStorageDirOf(activeRoot: string, projectId: string, workId: string): string {
  const safePrj = assertSafeStorageId(projectId, 'projectId');
  const safeWrk = assertSafeStorageId(workId, 'workId');
  const { rootDir } = resolveReverseLabRootDir(activeRoot);
  const target = path.join(rootDir, '_director_v2', safePrj, safeWrk);
  return assertWithinRoot(rootDir, target, '作品隔离存储目录');
}

function loadRegistry(activeRoot: string): IdentityRegistryFile {
  const file = registryPathOf(activeRoot);
  if (!fs.existsSync(file)) {
    return {
      schemaVersion: IDENTITY_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      projects: {},
    };
  }
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<IdentityRegistryFile>;
  return {
    schemaVersion: IDENTITY_SCHEMA_VERSION,
    updatedAt: parsed.updatedAt ?? new Date().toISOString(),
    projects: parsed.projects && typeof parsed.projects === 'object' ? parsed.projects : {},
  };
}

function saveRegistry(activeRoot: string, reg: IdentityRegistryFile): void {
  reg.updatedAt = new Date().toISOString();
  atomicWriteJson(registryPathOf(activeRoot), reg);
}

function readProjectMarker(projectDir: string): ProjectIdentityRecord | null {
  const markerPath = path.join(projectDir, PROJECT_MARKER_FILENAME);
  if (!fs.existsSync(markerPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as Partial<ProjectIdentityRecord>;
    if (!parsed.projectId || !parsed.displayName) return null;
    assertSafeStorageId(parsed.projectId, 'projectId');
    return {
      schemaVersion: IDENTITY_SCHEMA_VERSION,
      projectId: parsed.projectId,
      displayName: parsed.displayName,
      directoryName: parsed.directoryName || path.basename(projectDir),
      previousNames: Array.isArray(parsed.previousNames) ? parsed.previousNames : [],
      works: parsed.works && typeof parsed.works === 'object' ? parsed.works : {},
      createdAt: parsed.createdAt || new Date().toISOString(),
      updatedAt: parsed.updatedAt || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

function writeProjectMarker(projectDir: string, record: ProjectIdentityRecord): void {
  fs.mkdirSync(projectDir, { recursive: true });
  atomicWriteJson(path.join(projectDir, PROJECT_MARKER_FILENAME), record);
}

// ---- 核心解析器 -------------------------------------------------------------

export interface ResolveProjectOptions {
  /** 已知 projectId 时优先按 ID 查找（重命名后同样稳定命中）。 */
  projectId?: string;
  /** 展示名/中文目录名。 */
  displayName?: string;
  /** 显式目录名（缺省时使用 displayName）。 */
  directoryName?: string;
  /** 若项目目录存在或需要落盘 marker，是否写入 `.director_identity.json`（默认 true）。 */
  persistMarker?: boolean;
}

export interface ResolveWorkOptions extends ResolveProjectOptions {
  workId?: string;
  workDisplayName?: string;
  workKind?: WorkKind;
  reverseItemId?: string;
  relativePath?: string;
  /** 显式指定 runId（缺省每次自动生成独立 runId）。 */
  runId?: string;
}

export class ProjectIdentityResolver {
  readonly activeRoot: string;

  constructor(activeRoot: string) {
    const trimmed = String(activeRoot ?? '').trim();
    if (!trimmed) {
      throw new ProjectIdentityError('INVALID_NAME', 'activeRoot 不能为空');
    }
    this.activeRoot = path.resolve(trimmed);
  }

  /**
   * 扫描并校验指定目录是否与已注册的其他项目发生身份冲突（例如两个不同目录声明同一 projectId）。
   */
  private detectDirectoryCollision(
    reg: IdentityRegistryFile,
    projectId: string,
    targetDirName: string,
  ): void {
    const existing = reg.projects[projectId];
    if (!existing || existing.directoryName === targetDirName) return;
    const oldDir = assertWithinRoot(this.activeRoot, path.join(this.activeRoot, existing.directoryName), '旧项目目录');
    const newDir = assertWithinRoot(this.activeRoot, path.join(this.activeRoot, targetDirName), '新项目目录');
    // 若旧目录和新目录同时在磁盘上存在，且两者都有相同 projectId 标记，属于身份冲突（克隆/误复制）
    if (fs.existsSync(oldDir) && fs.existsSync(newDir) && oldDir !== newDir) {
      const oldMarker = readProjectMarker(oldDir);
      const newMarker = readProjectMarker(newDir);
      if (oldMarker?.projectId === projectId && newMarker?.projectId === projectId) {
        throw new ProjectIdentityError(
          'IDENTITY_CONFLICT',
          `检测到项目身份冲突：目录「${existing.directoryName}」与「${targetDirName}」同时声明了相同的 projectId（${projectId}）`,
          { projectId, existingDir: existing.directoryName, collidingDir: targetDirName },
        );
      }
    }
  }

  /**
   * 解析或创建项目身份（支持中文名称、中文目录、外部目录重命名后的自动恢复）。
   */
  resolveProject(options: ResolveProjectOptions): ProjectIdentityRecord {
    const reg = loadRegistry(this.activeRoot);
    const now = new Date().toISOString();

    // 1. 优先通过显式 projectId 查找
    if (options.projectId) {
      const safeId = assertSafeStorageId(options.projectId, 'projectId');
      const existing = reg.projects[safeId];
      if (!existing) {
        throw new ProjectIdentityError('PROJECT_NOT_FOUND', `未找到 projectId=${safeId} 对应的项目记录`, {
          projectId: safeId,
        });
      }
      if (options.directoryName) {
        const safeDirName = assertSafeDisplayName(options.directoryName, '项目目录名');
        this.detectDirectoryCollision(reg, safeId, safeDirName);
      }
      return existing;
    }

    const displayName = assertSafeDisplayName(options.displayName ?? options.directoryName ?? '', '项目名称');
    const directoryName = assertSafeDisplayName(options.directoryName ?? displayName, '项目目录名');
    const projectDir = assertWithinRoot(this.activeRoot, path.join(this.activeRoot, directoryName), '项目目录');

    // 2. 检查磁盘目录中是否已有 .director_identity.json（支持用户外部直接重命名文件夹后不丢身份！）
    const marker = readProjectMarker(projectDir);
    if (marker) {
      this.detectDirectoryCollision(reg, marker.projectId, directoryName);
      const fromReg = reg.projects[marker.projectId];
      const merged: ProjectIdentityRecord = {
        schemaVersion: IDENTITY_SCHEMA_VERSION,
        projectId: marker.projectId,
        displayName,
        directoryName,
        previousNames: [...(fromReg?.previousNames ?? marker.previousNames)],
        works: { ...(fromReg?.works ?? {}), ...(marker.works ?? {}) },
        createdAt: fromReg?.createdAt ?? marker.createdAt,
        updatedAt: now,
      };
      const oldName = fromReg?.displayName ?? marker.displayName;
      if (oldName && oldName !== displayName) {
        if (!merged.previousNames.some((p) => p.name === oldName)) {
          merged.previousNames.push({ name: oldName, renamedAt: now });
        }
      }
      reg.projects[merged.projectId] = merged;
      saveRegistry(this.activeRoot, reg);
      if (options.persistMarker !== false) {
        writeProjectMarker(projectDir, merged);
      }
      return merged;
    }

    // 3. 按当前注册表中的 directoryName / displayName 精确命中
    const matched = Object.values(reg.projects).find(
      (p) => p.directoryName === directoryName || p.displayName === displayName,
    );
    if (matched) {
      // 检查是否与同名不同目录冲突
      if (matched.directoryName !== directoryName) {
        const oldPath = assertWithinRoot(this.activeRoot, path.join(this.activeRoot, matched.directoryName), '已注册项目目录');
        if (fs.existsSync(oldPath)) {
          throw new ProjectIdentityError(
            'IDENTITY_CONFLICT',
            `项目名称「${displayName}」已被目录「${matched.directoryName}」（${matched.projectId}）占用`,
            { existingProjectId: matched.projectId, existingDir: matched.directoryName, requestedDir: directoryName },
          );
        }
      }
      if (options.persistMarker !== false) {
        writeProjectMarker(projectDir, matched);
      }
      return matched;
    }

    // 4. 创建全新项目身份（绝不以展示名直接充当唯一身份）
    const created: ProjectIdentityRecord = {
      schemaVersion: IDENTITY_SCHEMA_VERSION,
      projectId: generateProjectId(),
      displayName,
      directoryName,
      previousNames: [],
      works: {},
      createdAt: now,
      updatedAt: now,
    };
    reg.projects[created.projectId] = created;
    saveRegistry(this.activeRoot, reg);
    if (options.persistMarker !== false) {
      writeProjectMarker(projectDir, created);
    }
    return created;
  }

  /**
   * 重命名项目（可选同步重命名物理目录）：
   * 保证 projectId 和所有下属 workId 绝对不变，并留存历史名称记录。
   */
  renameProject(
    projectId: string,
    newDisplayName: string,
    opts: { renameDirectory?: boolean; newDirectoryName?: string } = {},
  ): ProjectIdentityRecord {
    const safeId = assertSafeStorageId(projectId, 'projectId');
    const safeNewName = assertSafeDisplayName(newDisplayName, '新项目名称');
    const safeNewDirName = assertSafeDisplayName(opts.newDirectoryName ?? safeNewName, '新项目目录名');

    const reg = loadRegistry(this.activeRoot);
    const record = reg.projects[safeId];
    if (!record) {
      throw new ProjectIdentityError('PROJECT_NOT_FOUND', `未找到要重命名的项目：${safeId}`, { projectId: safeId });
    }

    // 冲突检测：不得与其他项目重名或目录撞车
    const conflict = Object.values(reg.projects).find(
      (p) =>
        p.projectId !== safeId &&
        (p.displayName === safeNewName || (opts.renameDirectory !== false && p.directoryName === safeNewDirName)),
    );
    if (conflict) {
      throw new ProjectIdentityError(
        'IDENTITY_CONFLICT',
        `新项目名/目录「${safeNewName}」与现有项目 ${conflict.projectId} 冲突`,
        { projectId: safeId, conflictProjectId: conflict.projectId },
      );
    }

    const oldDir = assertWithinRoot(this.activeRoot, path.join(this.activeRoot, record.directoryName), '原项目目录');
    const newDir = assertWithinRoot(this.activeRoot, path.join(this.activeRoot, safeNewDirName), '新项目目录');

    if (opts.renameDirectory !== false && oldDir !== newDir) {
      if (fs.existsSync(newDir)) {
        throw new ProjectIdentityError('IDENTITY_CONFLICT', `目标目录已存在，拒绝覆盖：${safeNewDirName}`, {
          targetDir: safeNewDirName,
        });
      }
      if (fs.existsSync(oldDir)) {
        fs.renameSync(oldDir, newDir);
      }
      record.directoryName = safeNewDirName;
    }

    const now = new Date().toISOString();
    if (record.displayName !== safeNewName) {
      record.previousNames.push({ name: record.displayName, renamedAt: now });
      record.displayName = safeNewName;
    }
    record.updatedAt = now;

    reg.projects[safeId] = record;
    saveRegistry(this.activeRoot, reg);

    const activeProjectDir = assertWithinRoot(
      this.activeRoot,
      path.join(this.activeRoot, record.directoryName),
      '更新后项目目录',
    );
    if (fs.existsSync(activeProjectDir)) {
      writeProjectMarker(activeProjectDir, record);
    }
    return record;
  }

  /**
   * 解析或创建作品身份（同一项目内不同作品拥有独立 workId，每次执行分配独立 runId）。
   */
  resolveWork(options: ResolveWorkOptions): ResolvedWorkIdentity {
    const project = this.resolveProject(options);
    const reg = loadRegistry(this.activeRoot);
    const liveProject = reg.projects[project.projectId] ?? project;
    const now = new Date().toISOString();

    let work: ProjectWorkRecord | undefined;

    if (options.workId) {
      const safeWorkId = assertSafeStorageId(options.workId, 'workId');
      work = liveProject.works[safeWorkId];
      if (!work) {
        // 严格防串读：检查该 workId 是否属于另一个项目
        const otherOwner = Object.values(reg.projects).find(
          (p) => p.projectId !== liveProject.projectId && Boolean(p.works[safeWorkId]),
        );
        if (otherOwner) {
          throw new ProjectIdentityError(
            'CROSS_WORK_ACCESS',
            `拒绝跨项目访问：workId=${safeWorkId} 归属项目 ${otherOwner.projectId}，而非 ${liveProject.projectId}`,
            { requestedProjectId: liveProject.projectId, ownerProjectId: otherOwner.projectId, workId: safeWorkId },
          );
        }
        throw new ProjectIdentityError('WORK_NOT_FOUND', `项目 ${liveProject.projectId} 下不存在作品 ${safeWorkId}`, {
          projectId: liveProject.projectId,
          workId: safeWorkId,
        });
      }
    } else if (options.reverseItemId) {
      const safeRevId = assertSafeStorageId(options.reverseItemId, 'reverseItemId');
      work = Object.values(liveProject.works).find((w) => w.reverseItemId === safeRevId);
      if (!work) {
        const displayName = assertSafeDisplayName(options.workDisplayName || safeRevId, '作品名称');
        const createdWork: ProjectWorkRecord = {
          workId: generateWorkId(),
          projectId: liveProject.projectId,
          displayName,
          workKind: options.workKind ?? 'reverse_video',
          reverseItemId: safeRevId,
          createdAt: now,
          updatedAt: now,
        };
        liveProject.works[createdWork.workId] = createdWork;
        liveProject.updatedAt = now;
        reg.projects[liveProject.projectId] = liveProject;
        saveRegistry(this.activeRoot, reg);
        work = createdWork;
      }
    } else {
      const workDisplayName = assertSafeDisplayName(options.workDisplayName || '默认作品', '作品名称');
      work = Object.values(liveProject.works).find((w) => w.displayName === workDisplayName);
      if (!work) {
        const createdWork: ProjectWorkRecord = {
          workId: generateWorkId(),
          projectId: liveProject.projectId,
          displayName: workDisplayName,
          workKind: options.workKind ?? 'original_script',
          ...(options.relativePath ? { relativePath: options.relativePath } : {}),
          createdAt: now,
          updatedAt: now,
        };
        liveProject.works[createdWork.workId] = createdWork;
        liveProject.updatedAt = now;
        reg.projects[liveProject.projectId] = liveProject;
        saveRegistry(this.activeRoot, reg);
        work = createdWork;
      }
    }

    const projectDirPath = assertWithinRoot(
      this.activeRoot,
      path.join(this.activeRoot, liveProject.directoryName),
      '项目目录',
    );
    if (options.persistMarker !== false && fs.existsSync(projectDirPath)) {
      writeProjectMarker(projectDirPath, liveProject);
    }

    const runId = options.runId ? assertSafeStorageId(options.runId, 'runId') : generateRunId();
    const workStorageDir = workStorageDirOf(this.activeRoot, liveProject.projectId, work.workId);
    fs.mkdirSync(workStorageDir, { recursive: true });

    // 兼容现有反推体系：若绑定 reverseItemId，auditKey 保持为 reverseItemId；否则使用 ASCII 安全的 workId
    const auditKey = work.reverseItemId ? assertSafeStorageId(work.reverseItemId, 'reverseItemId') : work.workId;

    return {
      projectId: liveProject.projectId,
      workId: work.workId,
      runId,
      projectDisplayName: liveProject.displayName,
      workDisplayName: work.displayName,
      workKind: work.workKind,
      directoryName: liveProject.directoryName,
      projectDirPath,
      workStorageDir,
      auditKey,
      ...(work.reverseItemId ? { reverseItemId: work.reverseItemId } : {}),
    };
  }

  /**
   * 专为兼容现有反推工作台提供的解析入口：把 reverseItemId 映射到稳定 (projectId, workId, runId)，
   * 同时保持 auditKey === itemId，不破坏既有 P0-C/E1-A/Kernel 路径。
   */
  resolveReverseItem(
    reverseItemId: string,
    opts: { projectDisplayName?: string; workDisplayName?: string; runId?: string } = {},
  ): ResolvedWorkIdentity {
    const safeItemId = assertSafeStorageId(reverseItemId, 'reverseItemId');
    return this.resolveWork({
      displayName: opts.projectDisplayName || '_reverse_workbench_projects',
      directoryName: opts.projectDisplayName || '_reverse_workbench_projects',
      workDisplayName: opts.workDisplayName || safeItemId,
      workKind: 'reverse_video',
      reverseItemId: safeItemId,
      persistMarker: false,
      runId: opts.runId,
    });
  }

  /** 校验 workId 确实归属 projectId，阻止任何跨项目/跨作品串读或覆写。 */
  assertWorkOwnership(projectId: string, workId: string): ProjectWorkRecord {
    const safePrj = assertSafeStorageId(projectId, 'projectId');
    const safeWrk = assertSafeStorageId(workId, 'workId');
    const reg = loadRegistry(this.activeRoot);
    const project = reg.projects[safePrj];
    if (!project) {
      throw new ProjectIdentityError('PROJECT_NOT_FOUND', `项目不存在：${safePrj}`, { projectId: safePrj });
    }
    const work = project.works[safeWrk];
    if (!work) {
      throw new ProjectIdentityError(
        'CROSS_WORK_ACCESS',
        `跨作品访问拦截：作品 ${safeWrk} 不属于项目 ${safePrj}`,
        { projectId: safePrj, workId: safeWrk },
      );
    }
    return work;
  }

  /** 读取当前工作区已登记的所有项目身份（只读副本）。 */
  listProjects(): ProjectIdentityRecord[] {
    return Object.values(loadRegistry(this.activeRoot).projects);
  }

  /** 根据 projectId 读取项目身份。 */
  getProject(projectId: string): ProjectIdentityRecord | null {
    const safePrj = assertSafeStorageId(projectId, 'projectId');
    return loadRegistry(this.activeRoot).projects[safePrj] ?? null;
  }

  /** 计算 (projectId, workId) 的隔离存储目录（先做归属权校验）。 */
  getWorkStorageDir(projectId: string, workId: string): string {
    this.assertWorkOwnership(projectId, workId);
    return workStorageDirOf(this.activeRoot, projectId, workId);
  }
}
