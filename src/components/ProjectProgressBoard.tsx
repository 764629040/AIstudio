import { useState } from 'react';
import type { ProjectDetail, StepMeta } from '../types.ts';

interface ProjectProgressBoardProps {
  steps: StepMeta[];
  projData: ProjectDetail;
  activeStep: string;
  viewerMode: boolean;
  onSelectStep: (stepId: string) => void;
  onFocusPendingInbox: () => void;
  onFocusRecordedInbox?: () => void;
}

export default function ProjectProgressBoard({
  steps,
  projData,
  activeStep,
  viewerMode,
  onSelectStep,
  onFocusPendingInbox,
  onFocusRecordedInbox,
}: ProjectProgressBoardProps) {
  const [hoveredStepId, setHoveredStepId] = useState<string | null>(null);

  const stepGates = projData.state.stepGates || {};
  const lintReports = projData.lintReports || {};

  let passedCount = 0;
  let waivedCount = 0;
  let lintStepCount = 0;
  let totalLintIssues = 0;
  let firstLintStepId: string | null = null;

  const segments = steps.map((step) => {
    const gate = stepGates[step.id];
    const issues = lintReports[step.id]?.issues?.length || 0;
    totalLintIssues += issues;

    if (issues > 0 && !firstLintStepId) {
      firstLintStepId = step.id;
    }

    let status: 'pass' | 'waive' | 'fail' | 'active' | 'idle' = 'idle';
    let statusLabel = '未开始';

    if (gate === 'PASS') {
      passedCount += 1;
      status = 'pass';
      statusLabel = '已通过 PASS';
    } else if (gate === 'WAIVE') {
      waivedCount += 1;
      status = 'waive';
      statusLabel = '带问题放行 WAIVE';
    } else if (issues > 0 || gate === 'FAIL') {
      lintStepCount += 1;
      status = 'fail';
      statusLabel = issues > 0 ? `机审待修（${issues} 项）` : '已退回待修';
    } else if (step.id === activeStep || step.id === projData.state.currentStep) {
      status = 'active';
      statusLabel = '待终审';
    }

    return {
      step,
      status,
      statusLabel,
      issues,
      isCurrent: step.id === activeStep,
    };
  });

  const totalSteps = steps.length || 8;
  const completedSteps = passedCount + waivedCount;
  const completionPercent = Math.round((completedSteps / totalSteps) * 100);

  const isReadmeRel = (rel?: string) => /^readme(\.(md|txt|markdown))?$/i.test((rel || '').split('/').pop() || '');
  const pendingInboxCount = (projData.inbox?.tasks || []).filter(
    (t) => t.status === 'pending' && t.action !== 'import_recorded' && t.category !== 'recorded',
  ).length;
  const recordedNoticeCount = (projData.inbox?.tasks || []).filter(
    (t) =>
      t.status === 'pending' &&
      (t.action === 'import_recorded' || t.category === 'recorded') &&
      !isReadmeRel(t.target?.file || t.target?.originalRel),
  ).length;
  const totalPendingTasks = pendingInboxCount + totalLintIssues;

  return (
    <section
      aria-label="项目整体进度看板"
      className="p-4 rounded-lg border border-zinc-800 bg-[#111114] space-y-4 min-w-0 max-w-full select-none"
    >
      {/* 上行：左为 S1–S8 完成比例与分项构成，右为剩余待处理任务汇总 */}
      <div className="flex flex-wrap items-start justify-between gap-4 min-w-0">
        <div className="space-y-1">
          <div className="flex flex-wrap items-baseline gap-2.5">
            <span className="text-xs font-medium text-zinc-400">项目整体进度</span>
            <span className="text-xl font-semibold font-mono tabular-nums text-zinc-100">
              {completionPercent}%
            </span>
            <span className="text-xs font-mono tabular-nums text-zinc-400">
              {completedSteps} / {totalSteps} 步完成
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
            <span className="text-emerald-400 font-mono tabular-nums">通过 {passedCount}</span>
            <span className="text-zinc-700" aria-hidden="true">·</span>
            <span className={waivedCount > 0 ? 'text-amber-400 font-mono tabular-nums' : 'text-zinc-500 font-mono tabular-nums'}>
              WAIVE {waivedCount}
            </span>
            <span className="text-zinc-700" aria-hidden="true">·</span>
            <span className={lintStepCount > 0 ? 'text-rose-400 font-mono tabular-nums' : 'text-zinc-500 font-mono tabular-nums'}>
              待修步骤 {lintStepCount}
            </span>
          </div>
        </div>

        {/* 右侧：待处理任务总数 + 反重力待办 / 机审待修明细 */}
        <div className="flex flex-col sm:items-end gap-1">
          <div className="flex items-baseline gap-2">
            <span className="text-xs text-zinc-400">剩余待处理任务</span>
            <span
              className={`text-xl font-semibold font-mono tabular-nums ${
                totalPendingTasks > 0 ? 'text-amber-400' : 'text-emerald-400'
              }`}
            >
              {totalPendingTasks}
            </span>
            <span className="text-xs text-zinc-500">项</span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {!viewerMode ? (
              <button
                type="button"
                onClick={onFocusPendingInbox}
                className={`font-mono tabular-nums underline-offset-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded ${
                  pendingInboxCount > 0
                    ? 'text-zinc-200 hover:text-amber-400 hover:underline'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                反重力待办 {pendingInboxCount}
              </button>
            ) : (
              <span className="font-mono tabular-nums text-zinc-500">
                反重力待办 {pendingInboxCount}
              </span>
            )}
            <span className="text-zinc-700" aria-hidden="true">·</span>
            {firstLintStepId ? (
              <button
                type="button"
                onClick={() => onSelectStep(firstLintStepId!)}
                className="font-mono tabular-nums text-rose-400 hover:text-rose-300 hover:underline underline-offset-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded"
              >
                机审待修 {totalLintIssues}
              </button>
            ) : (
              <span className="font-mono tabular-nums text-emerald-400">
                机审待修 0
              </span>
            )}
            {recordedNoticeCount > 0 && !viewerMode && onFocusRecordedInbox && (
              <>
                <span className="text-zinc-700" aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={onFocusRecordedInbox}
                  className="font-mono tabular-nums text-amber-400 hover:text-amber-300 hover:underline underline-offset-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded"
                >
                  导入留档 {recordedNoticeCount}
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* 下行：S1–S8 分段式交互进度条（带鼠标悬停/键盘聚焦浮层） */}
      <div className="space-y-2 min-w-0">
        <div
          className="grid grid-cols-4 md:grid-cols-8 gap-1.5 min-w-0"
          role="list"
          aria-label="S1 至 S8 制片步骤进度条"
        >
          {segments.map(({ step, status, statusLabel, issues, isCurrent }, idx) => {
            const barClass =
              status === 'pass'
                ? 'bg-emerald-500'
                : status === 'waive'
                  ? 'bg-amber-500'
                  : status === 'fail'
                    ? 'bg-rose-500'
                    : status === 'active'
                      ? 'bg-zinc-400'
                      : 'bg-zinc-800';

            const labelClass = isCurrent
              ? 'text-zinc-100 font-semibold'
              : status === 'pass'
                ? 'text-zinc-300'
                : status === 'waive'
                  ? 'text-amber-300'
                  : status === 'fail'
                    ? 'text-rose-300'
                    : 'text-zinc-500';

            const statusColorClass =
              status === 'pass'
                ? 'text-emerald-400'
                : status === 'waive'
                  ? 'text-amber-400'
                  : status === 'fail'
                    ? 'text-rose-400'
                    : status === 'active'
                      ? 'text-zinc-200'
                      : 'text-zinc-400';

            const isHovered = hoveredStepId === step.id;
            const alignClass =
              idx <= 1
                ? 'left-0'
                : idx >= segments.length - 2
                  ? 'right-0'
                  : 'left-1/2 -translate-x-1/2';

            return (
              <div key={step.id} className="relative min-w-0">
                <button
                  type="button"
                  onClick={() => onSelectStep(step.id)}
                  onMouseEnter={() => setHoveredStepId(step.id)}
                  onMouseLeave={() => setHoveredStepId((prev) => (prev === step.id ? null : prev))}
                  onFocus={() => setHoveredStepId(step.id)}
                  onBlur={() => setHoveredStepId((prev) => (prev === step.id ? null : prev))}
                  aria-current={isCurrent ? 'step' : undefined}
                  aria-describedby={isHovered ? `step-tooltip-${step.id}` : undefined}
                  className={`w-full group text-left py-1.5 px-2 rounded-md border transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                    isCurrent
                      ? 'border-zinc-500 bg-zinc-900/90'
                      : 'border-transparent hover:border-zinc-700 hover:bg-zinc-900/70'
                  }`}
                >
                  <div
                    className={`h-1.5 w-full rounded-sm transition-all duration-150 group-hover:brightness-115 ${barClass}`}
                  />
                  <div className="mt-1.5 flex items-center justify-between gap-1 text-[11px] leading-tight">
                    <span className={`truncate whitespace-nowrap ${labelClass}`}>
                      <span className="font-mono mr-1">{step.id}</span>
                      {step.name}
                    </span>
                    {status === 'waive' && (
                      <span className="text-[10px] font-mono text-amber-400 shrink-0">W</span>
                    )}
                    {status === 'fail' && issues > 0 && (
                      <span className="text-[10px] font-mono tabular-nums text-rose-400 shrink-0">
                        {issues}
                      </span>
                    )}
                  </div>
                </button>

                {/* 悬停详情浮层：显示步骤名称、状态说明与交付物要求 */}
                <div
                  id={`step-tooltip-${step.id}`}
                  role="tooltip"
                  className={`pointer-events-none absolute top-full mt-2 z-40 w-72 p-3 rounded-lg border border-zinc-700 bg-[#09090B] shadow-2xl transition-all duration-150 ${alignClass} ${
                    isHovered ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-1 invisible'
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2 pb-2 border-b border-zinc-800/90">
                    <span className="text-xs font-semibold text-zinc-100">
                      {step.id} {step.name} -{' '}
                      <span className={statusColorClass}>{statusLabel}</span>
                    </span>
                  </div>
                  <div className="pt-2 space-y-1.5">
                    <div className="text-[11px] leading-relaxed text-zinc-300">
                      <span className="text-zinc-500">交付物要求：</span>
                      {step.deliver}
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-zinc-500 pt-0.5">
                      <span>
                        {step.mode}模式 · <span className="font-mono">{step.dir}/</span>
                      </span>
                      <span className="text-zinc-400">
                        {isCurrent ? '当前步骤' : '点击跳转'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

