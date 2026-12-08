import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { callStudioImageAI } from './ai-channel.ts';
import {
  loadGuidedProjectState,
  runGuidedGenerateAssetImage,
  withKeyLock,
  writeAndVerify,
} from './guided-director.ts';
import { recordGeneratedStoryboardImage } from './shot-production.ts';

export type AssetTaskType = 'character' | 'scene' | 'prop' | 'storyboard';

export type AssetTaskStatus =
  | 'pending'
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export interface AssetGenerationTask {
  taskId: string;
  projectName: string;
  assetId: string;
  assetType: AssetTaskType;
  assetName: string;
  episodeId?: string;
  shotId?: string;
  refImageRels?: string[];
  prompt: string;
  aspectRatio: '9:16' | '16:9';
  sourceScriptVersion: string;
  status: AssetTaskStatus;
  progress: number;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  resultPath?: string;
  resultBytes?: number;
  resultSha256?: string;
  engine?: string;
  error?: string;
}

export interface AssetTaskSummary {
  total: number;
  pending: number;
  queued: number;
  running: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  interrupted: number;
  activeCount: number;
  concurrency: number;
}

export interface AssetTaskStoreFile {
  version: 1;
  updatedAt: string;
  tasks: AssetGenerationTask[];
}

export interface EnqueueAssetItemInput {
  assetId: string;
  assetType: AssetTaskType;
  assetName: string;
  episodeId?: string;
  shotId?: string;
  refImageRels?: string[];
  prompt: string;
  aspectRatio?: '9:16' | '16:9';
}

export type AssetTaskExecutor = (
  activeRoot: string,
  task: AssetGenerationTask,
) => Promise<{
  rel: string;
  bytes: number;
  sha256: string;
  engine: string;
  sourceScriptVersion: string;
}>;

const TASKS_REL = '.pipeline/asset-tasks.json';
const projectTaskLocks = new Map<string, Promise<void>>();

export function getAssetTaskConcurrency(): number {
  const n = Number(process.env.ASSET_TASK_CONCURRENCY || '2');
  if (!Number.isFinite(n) || n < 1) return 2;
  return Math.min(4, Math.floor(n));
}

function safeProjectDir(activeRoot: string, projectName: string): string {
  const root = path.resolve(activeRoot);
  const safeName = path.basename(projectName.trim());
  if (!safeName || safeName === '.' || safeName === '..') {
    throw new Error('非法的项目名称');
  }
  const pDir = path.resolve(root, safeName);
  if (!pDir.startsWith(root + path.sep)) {
    throw new Error('安全拦截：检测到越权路径访问');
  }
  return pDir;
}

function readTaskStore(pDir: string): AssetTaskStoreFile {
  const abs = path.join(pDir, TASKS_REL);
  if (!fs.existsSync(abs)) {
    return { version: 1, updatedAt: new Date().toISOString(), tasks: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(abs, 'utf8')) as Partial<AssetTaskStoreFile>;
    return {
      version: 1,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
    };
  } catch {
    return { version: 1, updatedAt: new Date().toISOString(), tasks: [] };
  }
}

function saveTaskStore(pDir: string, store: AssetTaskStoreFile): void {
  store.updatedAt = new Date().toISOString();
  // 最多保留最近 200 条任务记录，避免文件无限膨胀
  if (store.tasks.length > 200) {
    store.tasks = store.tasks.slice(-200);
  }
  writeAndVerify(pDir, TASKS_REL, `${JSON.stringify(store, null, 2)}\n`);
}

export function computeTaskSummary(tasks: AssetGenerationTask[]): AssetTaskSummary {
  const summary: AssetTaskSummary = {
    total: tasks.length,
    pending: 0,
    queued: 0,
    running: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    interrupted: 0,
    activeCount: 0,
    concurrency: getAssetTaskConcurrency(),
  };
  for (const t of tasks) {
    if (t.status in summary) {
      summary[t.status] += 1;
    }
  }
  summary.activeCount = summary.pending + summary.queued + summary.running;
  return summary;
}

async function defaultAssetTaskExecutor(
  activeRoot: string,
  task: AssetGenerationTask,
): Promise<{
  rel: string;
  bytes: number;
  sha256: string;
  engine: string;
  sourceScriptVersion: string;
}> {
  if (task.assetType === 'storyboard') {
    const pDir = safeProjectDir(activeRoot, task.projectName);
    const ep = (task.episodeId || 'ep01').replace(/[^a-zA-Z0-9_-]/g, '');
    const sid = (task.shotId || task.assetId).replace(/[^a-zA-Z0-9_-]/g, '');
    const refAbsPaths: string[] = [];
    for (const rel of (task.refImageRels || []).slice(0, 3)) {
      const full = path.resolve(pDir, rel);
      if (full.startsWith(pDir + path.sep) && fs.existsSync(full)) {
        refAbsPaths.push(full);
      }
    }
    const size = task.aspectRatio === '16:9' ? '1792x1024' : '1024x1792';
    const imgRes = await callStudioImageAI({
      activeRoot,
      prompt: task.prompt,
      size,
      refImageAbsPaths: refAbsPaths,
      count: 1,
    });
    const firstBuf = imgRes.buffers?.[0];
    if (!firstBuf || firstBuf.length === 0) {
      throw new Error('分镜生图服务未返回有效图片数据');
    }
    const destDir = path.join(pDir, '03_分镜/图');
    fs.mkdirSync(destDir, { recursive: true });
    const prefix = `${ep}_${sid}`;
    const existing = fs.readdirSync(destDir).filter((f) => f.startsWith(`${prefix}_v`));
    const vNum = String(existing.length + 1).padStart(2, '0');
    const rel = `03_分镜/图/${prefix}_v${vNum}.png`;
    const absPath = path.join(pDir, rel);
    const tmpPath = `${absPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
    try {
      fs.writeFileSync(tmpPath, firstBuf);
      fs.renameSync(tmpPath, absPath);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
      throw err;
    }
    const readBack = fs.readFileSync(absPath);
    if (!readBack || readBack.length === 0) {
      throw new Error(`分镜图落盘校验失败：${rel} 为空`);
    }
    const sha256 = crypto.createHash('sha256').update(readBack).digest('hex');
    await recordGeneratedStoryboardImage(activeRoot, task.projectName, {
      shotId: task.shotId || task.assetId,
      rel,
      prompt: task.prompt,
      engine: imgRes.engine,
    });
    return {
      rel,
      bytes: readBack.length,
      sha256,
      engine: imgRes.engine,
      sourceScriptVersion: task.sourceScriptVersion || 'v01',
    };
  }

  const res = await runGuidedGenerateAssetImage(activeRoot, {
    project: task.projectName,
    assetType: task.assetType,
    assetId: task.assetId,
    assetName: task.assetName,
    prompt: task.prompt,
    aspectRatio: task.aspectRatio,
  });
  return {
    rel: res.rel,
    bytes: res.bytes,
    sha256: res.sha256,
    engine: res.engine,
    sourceScriptVersion: res.sourceScriptVersion,
  };
}

/**
 * 统一的进程级后台调度器：任务归属项目磁盘，完全脱离前端页面生命周期。
 */
class AssetTaskScheduler {
  private queue: { activeRoot: string; projectName: string; taskId: string }[] = [];
  private runningCount = 0;
  private onUpdateCb: ((projectName: string, task: AssetGenerationTask) => void) | null = null;
  private executor: AssetTaskExecutor = defaultAssetTaskExecutor;

  setOnUpdate(cb: (projectName: string, task: AssetGenerationTask) => void) {
    this.onUpdateCb = cb;
  }

  /** 仅用于自动化测试注入可控执行器（不调用真实付费模型），生产默认走 defaultAssetTaskExecutor */
  setExecutorForTest(exec: AssetTaskExecutor | null) {
    this.executor = exec || defaultAssetTaskExecutor;
  }

  push(activeRoot: string, projectName: string, taskId: string) {
    if (this.queue.some((q) => q.taskId === taskId && q.projectName === projectName)) return;
    this.queue.push({ activeRoot, projectName, taskId });
    this.drain();
  }

  drain() {
    const maxConcurrency = getAssetTaskConcurrency();
    while (this.runningCount < maxConcurrency && this.queue.length > 0) {
      const next = this.queue.shift()!;
      this.runningCount += 1;
      void this.runOne(next.activeRoot, next.projectName, next.taskId).finally(() => {
        this.runningCount = Math.max(0, this.runningCount - 1);
        this.drain();
      });
    }
  }

  private async runOne(activeRoot: string, projectName: string, taskId: string) {
    const pDir = safeProjectDir(activeRoot, projectName);
    let taskSnapshot: AssetGenerationTask | null = null;

    // 1. 原子切换到 running
    await withKeyLock(projectTaskLocks, pDir, async () => {
      const store = readTaskStore(pDir);
      const t = store.tasks.find((x) => x.taskId === taskId);
      if (!t || (t.status !== 'pending' && t.status !== 'queued')) {
        return;
      }
      const now = new Date().toISOString();
      t.status = 'running';
      t.progress = 20;
      t.startedAt = now;
      t.updatedAt = now;
      t.error = undefined;
      saveTaskStore(pDir, store);
      taskSnapshot = { ...t };
    });

    if (!taskSnapshot) return;
    this.onUpdateCb?.(projectName, taskSnapshot);

    // 2. 执行真实生图（脱离任何 HTTP 请求和前端页面生命周期）
    try {
      const result = await this.executor(activeRoot, taskSnapshot);
      // 3. 强制回读磁盘校验图片文件确实存在且非空，严禁伪造成功
      const absResult = path.resolve(pDir, result.rel);
      if (!absResult.startsWith(pDir + path.sep) || !fs.existsSync(absResult)) {
        throw new Error(`磁盘核验失败：生成结果文件不存在 (${result.rel})`);
      }
      const stat = fs.statSync(absResult);
      if (!stat.isFile() || stat.size <= 0) {
        throw new Error(`磁盘核验失败：生成结果文件为空 (${result.rel})`);
      }

      let doneTask: AssetGenerationTask | null = null;
      await withKeyLock(projectTaskLocks, pDir, async () => {
        const store = readTaskStore(pDir);
        const t = store.tasks.find((x) => x.taskId === taskId);
        if (!t) return;
        const now = new Date().toISOString();
        t.status = 'succeeded';
        t.progress = 100;
        t.finishedAt = now;
        t.updatedAt = now;
        t.resultPath = result.rel;
        t.resultBytes = stat.size;
        t.resultSha256 = result.sha256;
        t.engine = result.engine;
        t.sourceScriptVersion = result.sourceScriptVersion || t.sourceScriptVersion;
        t.error = undefined;
        saveTaskStore(pDir, store);
        doneTask = { ...t };
      });
      if (doneTask) this.onUpdateCb?.(projectName, doneTask);
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : '资产生成失败';
      let failedTask: AssetGenerationTask | null = null;
      await withKeyLock(projectTaskLocks, pDir, async () => {
        const store = readTaskStore(pDir);
        const t = store.tasks.find((x) => x.taskId === taskId);
        if (!t) return;
        const now = new Date().toISOString();
        t.status = 'failed';
        t.progress = 0;
        t.finishedAt = now;
        t.updatedAt = now;
        t.error = errMsg;
        saveTaskStore(pDir, store);
        failedTask = { ...t };
      });
      if (failedTask) this.onUpdateCb?.(projectName, failedTask);
    }
  }
}

export const assetTaskScheduler = new AssetTaskScheduler();

/**
 * 批量或单项提交资产生成任务进入服务端持久化队列。
 * 特性：校验剧本确认门槛、按 project+assetType+assetId 防重复提交、有限并发后台执行。
 */
export async function enqueueAssetTasks(
  activeRoot: string,
  projectName: string,
  items: EnqueueAssetItemInput[],
): Promise<{
  projectName: string;
  created: AssetGenerationTask[];
  skippedDuplicates: { assetId: string; assetType: AssetTaskType; existingTaskId: string }[];
  tasks: AssetGenerationTask[];
  summary: AssetTaskSummary;
}> {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('请至少选择一个待生成的资产');
  }
  const pDir = safeProjectDir(activeRoot, projectName);
  if (!fs.existsSync(pDir)) {
    throw new Error(`找不到项目目录：${projectName}`);
  }

  const loaded = loadGuidedProjectState(activeRoot, projectName);
  const guided = loaded.guided;
  if (!guided) {
    throw new Error('未找到项目的引导导演状态');
  }
  if (guided.scriptConfirmation?.status !== 'confirmed') {
    throw new Error(
      '当前剧本尚未确认，暂未解锁正式资产图生成。请先在第 3 步确认当前版本剧本后再发起单个或批量生图。',
    );
  }

  const created: AssetGenerationTask[] = [];
  const skippedDuplicates: { assetId: string; assetType: AssetTaskType; existingTaskId: string }[] = [];
  let allTasks: AssetGenerationTask[] = [];

  await withKeyLock(projectTaskLocks, pDir, async () => {
    const store = readTaskStore(pDir);
    const now = new Date().toISOString();

    for (const raw of items) {
      const assetId = String(raw.assetId || '').trim();
      const assetName = String(raw.assetName || '').trim() || assetId;
      const prompt = String(raw.prompt || '').trim();
      const assetType: AssetTaskType =
        raw.assetType === 'scene'
          ? 'scene'
          : raw.assetType === 'prop'
            ? 'prop'
            : raw.assetType === 'storyboard'
              ? 'storyboard'
              : 'character';
      if (!assetId || !prompt) continue;

      // 防重复提交：同一资产已有活跃任务（pending/queued/running）时不重复创建
      const existingActive = store.tasks.find(
        (t) =>
          t.assetId === assetId &&
          t.assetType === assetType &&
          (t.status === 'pending' || t.status === 'queued' || t.status === 'running'),
      );
      if (existingActive) {
        skippedDuplicates.push({ assetId, assetType, existingTaskId: existingActive.taskId });
        continue;
      }

      const task: AssetGenerationTask = {
        taskId: `atask_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
        projectName: guided.projectName,
        assetId,
        assetType,
        assetName,
        episodeId: raw.episodeId || (assetType === 'storyboard' ? 'ep01' : undefined),
        shotId: raw.shotId || (assetType === 'storyboard' ? assetId : undefined),
        refImageRels: Array.isArray(raw.refImageRels) ? raw.refImageRels.slice(0, 3) : undefined,
        prompt,
        aspectRatio: raw.aspectRatio === '16:9' ? '16:9' : raw.aspectRatio === '9:16' ? '9:16' : guided.aspectRatio || '9:16',
        sourceScriptVersion: loaded.artifacts.currentScriptVersion || 'v01',
        status: 'queued',
        progress: 5,
        createdAt: now,
        updatedAt: now,
      };
      store.tasks.push(task);
      created.push(task);
    }

    if (created.length > 0) {
      saveTaskStore(pDir, store);
    }
    allTasks = [...store.tasks];
  });

  // 入队后台调度（异步执行，立即返回 HTTP 响应，脱离前端请求生命周期）
  for (const t of created) {
    assetTaskScheduler.push(activeRoot, projectName, t.taskId);
  }

  return {
    projectName: guided.projectName,
    created,
    skippedDuplicates,
    tasks: allTasks,
    summary: computeTaskSummary(allTasks),
  };
}

export function listProjectAssetTasks(
  activeRoot: string,
  projectName: string,
): {
  projectName: string;
  tasks: AssetGenerationTask[];
  summary: AssetTaskSummary;
} {
  const pDir = safeProjectDir(activeRoot, projectName);
  if (!fs.existsSync(pDir)) {
    return { projectName, tasks: [], summary: computeTaskSummary([]) };
  }
  const store = readTaskStore(pDir);
  return {
    projectName: path.basename(pDir),
    tasks: store.tasks,
    summary: computeTaskSummary(store.tasks),
  };
}

export async function cancelAssetTask(
  activeRoot: string,
  projectName: string,
  taskId: string,
): Promise<{ task: AssetGenerationTask; tasks: AssetGenerationTask[]; summary: AssetTaskSummary }> {
  const pDir = safeProjectDir(activeRoot, projectName);
  let updated: AssetGenerationTask | null = null;
  let allTasks: AssetGenerationTask[] = [];
  await withKeyLock(projectTaskLocks, pDir, async () => {
    const store = readTaskStore(pDir);
    const t = store.tasks.find((x) => x.taskId === taskId);
    if (!t) throw new Error(`找不到任务：${taskId}`);
    if (t.status !== 'pending' && t.status !== 'queued') {
      throw new Error(`任务当前状态为「${t.status}」，仅排队中的任务可直接取消`);
    }
    const now = new Date().toISOString();
    t.status = 'cancelled';
    t.progress = 0;
    t.finishedAt = now;
    t.updatedAt = now;
    saveTaskStore(pDir, store);
    updated = { ...t };
    allTasks = [...store.tasks];
  });
  return { task: updated!, tasks: allTasks, summary: computeTaskSummary(allTasks) };
}

export async function retryAssetTasks(
  activeRoot: string,
  projectName: string,
  opts: { taskId?: string; assetType?: AssetTaskType } = {},
): Promise<{
  projectName: string;
  retried: AssetGenerationTask[];
  tasks: AssetGenerationTask[];
  summary: AssetTaskSummary;
}> {
  const pDir = safeProjectDir(activeRoot, projectName);
  const store = readTaskStore(pDir);
  const candidates = opts.taskId
    ? store.tasks.filter((t) => t.taskId === opts.taskId)
    : store.tasks.filter(
        (t) =>
          (t.status === 'failed' || t.status === 'interrupted') &&
          (!opts.assetType || t.assetType === opts.assetType),
      );

  // 对同一资产只取最新一条失败记录去重试
  const latestByAsset = new Map<string, AssetGenerationTask>();
  for (const t of candidates) {
    latestByAsset.set(`${t.assetType}:${t.assetId}`, t);
  }
  const toEnqueue: EnqueueAssetItemInput[] = Array.from(latestByAsset.values()).map((t) => ({
    assetId: t.assetId,
    assetType: t.assetType,
    assetName: t.assetName,
    episodeId: t.episodeId,
    shotId: t.shotId,
    refImageRels: t.refImageRels,
    prompt: t.prompt,
    aspectRatio: t.aspectRatio,
  }));

  if (toEnqueue.length === 0) {
    return {
      projectName: path.basename(pDir),
      retried: [],
      tasks: store.tasks,
      summary: computeTaskSummary(store.tasks),
    };
  }

  const res = await enqueueAssetTasks(activeRoot, projectName, toEnqueue);
  return {
    projectName: res.projectName,
    retried: res.created,
    tasks: res.tasks,
    summary: res.summary,
  };
}

/**
 * 服务启动恢复策略：
 * - succeeded 保持不变；
 * - running 严禁伪造成功、严禁自动重发扣费，明确标记为 interrupted 待用户手动重试；
 * - pending / queued（尚未开始外部调用）安全重新推入调度队列继续执行。
 */
export async function recoverAssetTasksOnStartup(activeRoot: string): Promise<{
  recoveredQueued: number;
  markedInterrupted: number;
}> {
  const root = path.resolve(activeRoot);
  if (!fs.existsSync(root)) return { recoveredQueued: 0, markedInterrupted: 0 };

  let recoveredQueued = 0;
  let markedInterrupted = 0;

  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const pDir = path.join(root, entry.name);
    const tasksAbs = path.join(pDir, TASKS_REL);
    if (!fs.existsSync(tasksAbs)) continue;

    const toResume: string[] = [];
    await withKeyLock(projectTaskLocks, pDir, async () => {
      const store = readTaskStore(pDir);
      let dirty = false;
      const now = new Date().toISOString();
      for (const t of store.tasks) {
        if (t.status === 'running') {
          t.status = 'interrupted';
          t.progress = 0;
          t.finishedAt = now;
          t.updatedAt = now;
          t.error = '服务重启时生图任务中断，未自动重发以防重复扣费，请确认后点击重试。';
          dirty = true;
          markedInterrupted += 1;
        } else if (t.status === 'pending' || t.status === 'queued') {
          toResume.push(t.taskId);
          recoveredQueued += 1;
        }
      }
      if (dirty) saveTaskStore(pDir, store);
    });

    for (const taskId of toResume) {
      assetTaskScheduler.push(activeRoot, entry.name, taskId);
    }
  }

  return { recoveredQueued, markedInterrupted };
}
