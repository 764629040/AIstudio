/**
 * AI 导演 · 执行审计、作品隔离与故障恢复（阶段 A.4）。
 *
 * 落盘布局（本地模式，可被 REVERSE_LAB_DATA_DIR 覆盖）：
 *   <反推库根>/_director_audit/<itemId>/task-<taskId>.json
 *
 * 隔离铁律：
 * - 审计记录强绑定 itemId；跨作品读取直接拒绝。
 * - 审计主记录只存输入键名/来源摘要，剧情原文走作品自身数据目录。
 * - 历史记录只追加、不覆盖；重试以新 step 条目保留。
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolveReverseLabRootDir, assertSafeReverseStorageId } from '../reverse-storage.ts';
import type {
  AuditStepRecord,
  ReplanRecord,
  SkillAuditSink,
  TaskMeta,
} from './skill-types.ts';

export interface AuditTaskFile {
  meta: TaskMeta;
  steps: AuditStepRecord[];
  replans: ReplanRecord[];
  updatedAt: string;
}

export class DirectorAuditStore implements SkillAuditSink {
  private readonly labRoot: string;
  readonly itemId: string;
  private readonly taskId: string;
  private readonly filePath: string;
  private file: AuditTaskFile;

  constructor(activeRoot: string, itemId: string, taskId: string) {
    this.itemId = assertSafeReverseStorageId(itemId);
    this.taskId = assertSafeReverseStorageId(taskId);
    this.labRoot = resolveReverseLabRootDir(activeRoot).rootDir;
    const dir = path.join(this.labRoot, '_director_audit', this.itemId);
    fs.mkdirSync(dir, { recursive: true });
    this.filePath = path.join(dir, `task-${this.taskId}.json`);
    if (fs.existsSync(this.filePath)) {
      const loaded = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<AuditTaskFile>;
      this.file = {
        meta: loaded.meta ?? this.emptyMeta(),
        steps: Array.isArray(loaded.steps) ? loaded.steps : [],
        replans: Array.isArray(loaded.replans) ? loaded.replans : [],
        updatedAt: loaded.updatedAt ?? new Date().toISOString(),
      };
    } else {
      this.file = { meta: this.emptyMeta(), steps: [], replans: [], updatedAt: new Date().toISOString() };
    }
  }

  private emptyMeta(): TaskMeta {
    return {
      taskId: this.taskId,
      itemId: this.itemId,
      taskType: '',
      intent: '',
      constraints: [],
      startedAt: new Date().toISOString(),
    };
  }

  private assertIsolation(itemId: string): void {
    if (itemId !== this.itemId) {
      throw new Error(`审计隔离拦截：尝试把作品 ${itemId} 的记录写入作品 ${this.itemId} 的审计文件`);
    }
  }

  recordTaskMeta(meta: TaskMeta): void {
    this.assertIsolation(meta.itemId);
    this.file.meta = { ...this.file.meta, ...meta };
    this.persist();
  }

  recordStep(entry: AuditStepRecord): void {
    this.assertIsolation(entry.itemId);
    const seq = entry.stepSeq > 0 ? entry.stepSeq : this.file.steps.length + 1;
    const normalized: AuditStepRecord = {
      ...entry,
      stepSeq: seq,
      selectionReason: entry.selectionReason || '',
      ...(entry.replannedFrom !== undefined ? { replannedFrom: entry.replannedFrom } : {}),
    };
    this.file.steps.push(normalized);
    this.persist();
  }

  recordReplan(entry: ReplanRecord): void {
    this.file.replans.push({ ...entry });
    this.file.meta.replanCount = this.file.replans.length;
    this.persist();
  }

  /** 任务收尾状态写入。 */
  finalize(finalStatus: NonNullable<TaskMeta['finalStatus']>, extra?: Partial<Pick<TaskMeta, 'replanCount' | 'planRationale' | 'skippedSteps'>>): void {
    this.file.meta.finalStatus = finalStatus;
    this.file.meta.finishedAt = new Date().toISOString();
    if (extra) {
      if (extra.replanCount !== undefined) this.file.meta.replanCount = extra.replanCount;
      if (extra.planRationale !== undefined) this.file.meta.planRationale = extra.planRationale;
      if (extra.skippedSteps !== undefined) this.file.meta.skippedSteps = extra.skippedSteps;
    }
    this.persist();
  }

  private persist(): void {
    this.file.updatedAt = new Date().toISOString();
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.file, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  get auditFilePath(): string {
    return this.filePath;
  }

  get steps(): AuditStepRecord[] {
    return [...this.file.steps];
  }

  get replans(): ReplanRecord[] {
    return [...this.file.replans];
  }

  get meta(): TaskMeta {
    return this.file.meta;
  }
}

/**
 * 加载历史任务审计；跨作品读取抛错。
 */
export function loadAuditTask(activeRoot: string, itemId: string, taskId: string): AuditTaskFile {
  const safeItem = assertSafeReverseStorageId(itemId);
  const safeTask = assertSafeReverseStorageId(taskId);
  const labRoot = resolveReverseLabRootDir(activeRoot).rootDir;
  const filePath = path.join(labRoot, '_director_audit', safeItem, `task-${safeTask}.json`);
  if (!fs.existsSync(filePath)) throw new Error(`审计记录不存在：${filePath}`);
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as AuditTaskFile;
  if (parsed.meta.itemId !== safeItem) {
    throw new Error('审计隔离拦截：记录归属作品与请求作品不一致');
  }
  return parsed;
}

/**
 * 故障恢复：列出所有未收尾（finalStatus 为空）的历史任务。
 * 服务重启后调度器据此把遗留 RUNNING 步骤标记为 interrupted，避免假成功。
 */
export function recoverPendingTasks(activeRoot: string): {
  itemId: string;
  taskId: string;
  stuckStepCount: number;
}[] {
  const labRoot = resolveReverseLabRootDir(activeRoot).rootDir;
  const auditRoot = path.join(labRoot, '_director_audit');
  if (!fs.existsSync(auditRoot)) return [];
  const pending: { itemId: string; taskId: string; stuckStepCount: number }[] = [];
  for (const itemDir of fs.readdirSync(auditRoot, { withFileTypes: true })) {
    if (!itemDir.isDirectory()) continue;
    const itemPath = path.join(auditRoot, itemDir.name);
    for (const f of fs.readdirSync(itemPath, { withFileTypes: true })) {
      if (!f.isFile() || !f.name.startsWith('task-') || !f.name.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(itemPath, f.name), 'utf8')) as AuditTaskFile;
        if (!parsed.meta.finalStatus) {
          const stuck = parsed.steps.filter((s) => s.result.status === 'RUNNING').length;
          pending.push({ itemId: itemDir.name, taskId: parsed.meta.taskId, stuckStepCount: stuck });
        }
      } catch {
        // 损坏记录不阻塞恢复流程，列入待排查。
        pending.push({ itemId: itemDir.name, taskId: f.name, stuckStepCount: -1 });
      }
    }
  }
  return pending;
}
