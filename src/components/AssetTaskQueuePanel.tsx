import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
  RotateCcw,
  XCircle,
} from 'lucide-react';
import {
  apiCancelAssetTask,
  apiListAssetTasks,
  apiRetryAssetTasks,
  subscribeEvents,
  type AssetGenerationTaskView,
  type AssetTaskStatus,
  type AssetTaskSummaryView,
} from '../api.ts';

interface AssetTaskQueuePanelProps {
  project: string;
  compact?: boolean;
  onTasksChange?: (tasks: AssetGenerationTaskView[], summary: AssetTaskSummaryView) => void;
  onTaskSucceeded?: (task: AssetGenerationTaskView) => void;
  onNotify?: (msg: string) => void;
}

export function taskStatusLabel(status: AssetTaskStatus): { label: string; badge: string } {
  switch (status) {
    case 'pending':
      return { label: '待排队', badge: 'bg-zinc-800 border-zinc-700 text-zinc-300' };
    case 'queued':
      return { label: '排队中', badge: 'bg-cyan-500/15 border-cyan-400/45 text-cyan-200' };
    case 'running':
      return { label: '生成中', badge: 'bg-amber-500/20 border-amber-400/60 text-amber-200' };
    case 'succeeded':
      return { label: '已成功', badge: 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200' };
    case 'failed':
      return { label: '失败', badge: 'bg-rose-500/20 border-rose-400/50 text-rose-200' };
    case 'interrupted':
      return { label: '重启中断', badge: 'bg-orange-500/20 border-orange-400/50 text-orange-200' };
    case 'cancelled':
      return { label: '已取消', badge: 'bg-zinc-900 border-zinc-700 text-zinc-400' };
  }
}

export default function AssetTaskQueuePanel({
  project,
  compact = false,
  onTasksChange,
  onTaskSucceeded,
  onNotify,
}: AssetTaskQueuePanelProps) {
  const [tasks, setTasks] = useState<AssetGenerationTaskView[]>([]);
  const [summary, setSummary] = useState<AssetTaskSummaryView | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const seenSucceededRef = useRef<Set<string>>(new Set());

  const pullTasks = useCallback(async () => {
    if (!project) return;
    try {
      const res = await apiListAssetTasks(project);
      setTasks(res.tasks);
      setSummary(res.summary);
      onTasksChange?.(res.tasks, res.summary);

      // 检测新完成的任务并通知父级刷新真实磁盘图片
      for (const t of res.tasks) {
        if (t.status === 'succeeded' && !seenSucceededRef.current.has(t.taskId)) {
          seenSucceededRef.current.add(t.taskId);
          onTaskSucceeded?.(t);
        }
      }
    } catch {
      // ignore transient network error
    }
  }, [project, onTasksChange, onTaskSucceeded]);

  // 切换项目时先初始化已成功集合，避免历史成功触发重复通知
  useEffect(() => {
    seenSucceededRef.current = new Set();
    if (!project) return;
    let alive = true;
    void apiListAssetTasks(project)
      .then((res) => {
        if (!alive) return;
        for (const t of res.tasks) {
          if (t.status === 'succeeded') seenSucceededRef.current.add(t.taskId);
        }
        setTasks(res.tasks);
        setSummary(res.summary);
        onTasksChange?.(res.tasks, res.summary);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [project]);

  // 订阅服务端 SSE 实时同步（AI 导演台与专业工作台共享）
  useEffect(() => {
    if (!project) return;
    const unsub = subscribeEvents((evt) => {
      if (evt.event === 'asset-task-update' || evt.event === 'fs-change') {
        const p = (evt as { project?: string }).project;
        if (!p || p === project) {
          void pullTasks();
        }
      }
    });
    return unsub;
  }, [project, pullTasks]);

  // 有活跃任务时 2.5 秒轮询兜底（切换页面、刷新页面后也能立刻同步）
  useEffect(() => {
    if (!project || !summary || summary.activeCount === 0) return;
    const timer = setInterval(() => {
      void pullTasks();
    }, 2500);
    return () => clearInterval(timer);
  }, [project, summary?.activeCount, pullTasks]);

  if (!project || !summary || summary.total === 0) {
    return null;
  }

  const recentTasks = [...tasks].reverse().slice(0, compact ? 6 : 12);
  const failedOrInterrupted = summary.failed + summary.interrupted;

  async function handleRetryAllFailed() {
    if (busyAction) return;
    setBusyAction(true);
    try {
      const res = await apiRetryAssetTasks(project);
      setTasks(res.tasks);
      setSummary(res.summary);
      onTasksChange?.(res.tasks, res.summary);
      onNotify?.(`已将 ${res.retried.length} 个失败/中断任务重新加入后台队列`);
    } catch (e) {
      onNotify?.(e instanceof Error ? e.message : '批量重试失败');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleRetryOne(taskId: string) {
    if (busyAction) return;
    setBusyAction(true);
    try {
      const res = await apiRetryAssetTasks(project, { taskId });
      setTasks(res.tasks);
      setSummary(res.summary);
      onTasksChange?.(res.tasks, res.summary);
      onNotify?.('已重新提交到后台队列');
    } catch (e) {
      onNotify?.(e instanceof Error ? e.message : '重试失败');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleCancelOne(taskId: string) {
    if (busyAction) return;
    setBusyAction(true);
    try {
      const res = await apiCancelAssetTask(project, taskId);
      setTasks(res.tasks);
      setSummary(res.summary);
      onTasksChange?.(res.tasks, res.summary);
      onNotify?.('已取消排队任务');
    } catch (e) {
      onNotify?.(e instanceof Error ? e.message : '取消失败');
    } finally {
      setBusyAction(false);
    }
  }

  return (
    <div className="rounded-2xl border border-zinc-800/90 bg-[#0F111A]/90 p-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap text-xs">
          {summary.activeCount > 0 ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400 shrink-0" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          )}
          <span className="font-semibold text-zinc-100">后台生图任务队列</span>
          <span className="text-[11px] text-zinc-400">
            进行中 <strong className="text-amber-300">{summary.running}</strong> · 排队{' '}
            <strong className="text-cyan-300">{summary.queued + summary.pending}</strong> · 成功{' '}
            <strong className="text-emerald-300">{summary.succeeded}</strong>
            {failedOrInterrupted > 0 && (
              <>
                {' '}
                · 失败/中断 <strong className="text-rose-300">{failedOrInterrupted}</strong>
              </>
            )}
            <span className="text-zinc-500 ml-1.5">（并发上限 {summary.concurrency}，切换页面不中断）</span>
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {failedOrInterrupted > 0 && (
            <button
              type="button"
              disabled={busyAction}
              onClick={() => void handleRetryAllFailed()}
              className="h-7 px-2.5 rounded-md border border-rose-500/45 bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-50 text-rose-200 text-[11px] font-medium inline-flex items-center gap-1"
            >
              <RotateCcw className="w-3 h-3" />
              重试全部失败 ({failedOrInterrupted})
            </button>
          )}
          <button
            type="button"
            onClick={() => void pullTasks()}
            title="刷新任务状态"
            className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-zinc-800 text-zinc-400 hover:text-zinc-100"
          >
            <RefreshCw className="w-3 h-3" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-44 overflow-y-auto pr-0.5">
        {recentTasks.map((t) => {
          const st = taskStatusLabel(t.status);
          return (
            <div
              key={t.taskId}
              className="rounded-lg border border-zinc-800/80 bg-[#12141E] px-2.5 py-2 flex items-start justify-between gap-2 text-[11px]"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-mono text-[10px] text-amber-300">{t.assetId}</span>
                  <span className="font-medium text-zinc-200 truncate">{t.assetName}</span>
                  <span className={`px-1.5 py-0.2 rounded border text-[10px] ${st.badge}`}>{st.label}</span>
                </div>
                {t.error && (
                  <div className="text-[10px] text-rose-300/90 line-clamp-2 flex items-start gap-1">
                    <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                    <span>{t.error}</span>
                  </div>
                )}
                {t.status === 'succeeded' && t.resultPath && (
                  <div className="text-[10px] text-emerald-300/80 truncate">已落盘：{t.resultPath.split('/').pop()}</div>
                )}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {(t.status === 'queued' || t.status === 'pending') && (
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() => void handleCancelOne(t.taskId)}
                    title="取消排队"
                    className="h-6 px-1.5 rounded border border-zinc-700 hover:border-zinc-500 text-zinc-400 hover:text-zinc-200 text-[10px] inline-flex items-center gap-0.5"
                  >
                    <XCircle className="w-3 h-3" />
                    取消
                  </button>
                )}
                {(t.status === 'failed' || t.status === 'interrupted' || t.status === 'cancelled') && (
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() => void handleRetryOne(t.taskId)}
                    title="重试此项"
                    className="h-6 px-1.5 rounded border border-amber-500/45 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 text-[10px] inline-flex items-center gap-0.5"
                  >
                    <RotateCcw className="w-3 h-3" />
                    重试
                  </button>
                )}
                {t.status === 'running' && <Clock className="w-3.5 h-3.5 text-amber-400 animate-pulse" />}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
