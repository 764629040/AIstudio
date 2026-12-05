import { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { ProjectDetail, StepMeta, StepStatus4 } from '../types.ts';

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
  const [expanded, setExpanded] = useState(false);
  const [hoveredStepId, setHoveredStepId] = useState<string | null>(null);
  const [hoveredSegId, setHoveredSegId] = useState<string | null>(null);

  const stepGates = projData.state.stepGates || {};
  const lintReports = projData.lintReports || {};
  const stepStatuses = projData.stepStatuses || {};

  let completedCount = 0;
  let totalActiveIssues = 0;
  let firstIssueStepId: string | null = null;

  const segments = steps.map((step) => {
    const rep = lintReports[step.id];
    const started = rep?.started !== false;
    const issues = started ? rep?.issues?.length || 0 : 0;
    const gate = stepGates[step.id];

    // 严格 4 词：未开始 / 进行中 / 待修 / 已完成
    let status4: StepStatus4 = stepStatuses[step.id] || '未开始';
    if (!stepStatuses[step.id]) {
      if (gate === 'PASS' || gate === 'WAIVE') status4 = '已完成';
      else if (issues > 0 || gate === 'FAIL') status4 = '待修';
      else if (step.id === projData.state.currentStep) status4 = '进行中';
      else status4 = '未开始';
    }

    if (status4 === '已完成') {
      completedCount += 1;
    }
    if (status4 !== '未开始' && status4 !== '已完成' && issues > 0) {
      totalActiveIssues += issues;
      if (!firstIssueStepId) firstIssueStepId = step.id;
    }

    return {
      step,
      status4,
      issues,
      isCurrent: step.id === activeStep,
      isCanonicalActive: step.id === projData.state.currentStep,
    };
  });

  const totalSteps = steps.length || 8;
  // 折叠态固定展示项目当前主进度步骤（如「S2 故事骨架 · 进行中」）与「1/8」
  const canonicalSegment =
    segments.find((s) => s.status4 === '进行中') ||
    segments.find((s) => s.step.id === projData.state.currentStep) ||
    segments.find((s) => s.isCurrent) ||
    segments[0];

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

  return (
    <section
      aria-label="项目进度概览"
      className="rounded-lg border border-zinc-900/70 bg-[#050507] text-zinc-500 min-w-0 max-w-full select-none opacity-55 hover:opacity-100 transition-opacity duration-200"
    >
      {/* 折叠态：保留「S2 故事骨架 · 进行中」+「1/8」+ 8 段可悬停直显步名的微轨道 */}
      <div className="px-3.5 py-2 flex flex-wrap items-center justify-between gap-3 min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 flex-1 min-w-0">
          {canonicalSegment && (
            <button
              type="button"
              onClick={() => onSelectStep(canonicalSegment.step.id)}
              className="inline-flex items-center gap-1.5 text-xs text-zinc-300 hover:text-amber-300 transition-colors shrink-0 whitespace-nowrap"
            >
              <span className="font-mono text-amber-400 font-medium">{canonicalSegment.step.id}</span>
              <span className="font-medium">{canonicalSegment.step.name}</span>
              <span className="text-zinc-600" aria-hidden="true">·</span>
              <span
                className={
                  canonicalSegment.status4 === '已完成'
                    ? 'text-emerald-400'
                    : canonicalSegment.status4 === '待修'
                      ? 'text-rose-400'
                      : canonicalSegment.status4 === '进行中'
                        ? 'text-amber-400'
                        : 'text-zinc-500'
                }
              >
                {canonicalSegment.status4}
              </span>
            </button>
          )}

          <span className="font-mono text-[11px] tabular-nums text-zinc-500 shrink-0">
            {completedCount}/{totalSteps}
          </span>

          <div className="flex items-center gap-1 flex-1 min-w-[112px] max-w-[220px]">
            {segments.map(({ step, status4, isCurrent }) => {
              const segColor =
                status4 === '已完成'
                  ? 'bg-emerald-500/80'
                  : status4 === '待修'
                    ? 'bg-rose-500/85'
                    : status4 === '进行中'
                      ? 'bg-amber-400/90'
                      : 'bg-zinc-800';
              const isSegHovered = hoveredSegId === step.id;
              return (
                <div
                  key={step.id}
                  className="relative flex-1 py-1.5 flex items-center"
                  onMouseEnter={() => setHoveredSegId(step.id)}
                  onMouseLeave={() => setHoveredSegId((prev) => (prev === step.id ? null : prev))}
                >
                  <button
                    type="button"
                    onClick={() => onSelectStep(step.id)}
                    aria-label={`${step.id} ${step.name} · ${status4}`}
                    className={`h-1.5 w-full rounded-sm transition-all ${segColor} ${
                      isCurrent ? 'ring-1 ring-zinc-200/80 scale-y-125' : 'opacity-75 hover:opacity-100'
                    }`}
                  />
                  {isSegHovered && (
                    <div
                      role="tooltip"
                      className="pointer-events-none absolute left-1/2 -translate-x-1/2 top-full mt-1.5 z-40 px-2.5 py-1 rounded-md border border-zinc-700 bg-[#0D0D12] shadow-xl text-[11px] text-zinc-200 whitespace-nowrap"
                    >
                      <span className="font-mono text-zinc-400 mr-1">{step.id}</span>
                      {step.name}
                      <span className="mx-1 text-zinc-600">·</span>
                      <span
                        className={
                          status4 === '已完成'
                            ? 'text-emerald-400'
                            : status4 === '待修'
                              ? 'text-rose-400'
                              : status4 === '进行中'
                                ? 'text-amber-400'
                                : 'text-zinc-500'
                        }
                      >
                        {status4}
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] min-w-0">
            {totalActiveIssues > 0 && firstIssueStepId && (
              <button
                type="button"
                onClick={() => onSelectStep(firstIssueStepId!)}
                className="text-rose-400 hover:text-rose-300 hover:underline underline-offset-4 font-mono tabular-nums"
              >
                待修 {totalActiveIssues} 项
              </button>
            )}
            {pendingInboxCount > 0 && !viewerMode && (
              <button
                type="button"
                onClick={onFocusPendingInbox}
                className="text-amber-400/90 hover:text-amber-300 hover:underline underline-offset-4 font-mono tabular-nums"
              >
                待处理 {pendingInboxCount}
              </button>
            )}
            {recordedNoticeCount > 0 && !viewerMode && onFocusRecordedInbox && (
              <button
                type="button"
                onClick={onFocusRecordedInbox}
                className="text-zinc-400 hover:text-amber-300 hover:underline underline-offset-4 font-mono tabular-nums"
              >
                留档 {recordedNoticeCount}
              </button>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="h-6 px-2 inline-flex items-center gap-1 rounded text-[11px] text-zinc-500 hover:text-zinc-200 hover:bg-zinc-900/70 transition-colors shrink-0"
        >
          {expanded ? (
            <>
              收起 <ChevronUp className="w-3 h-3" />
            </>
          ) : (
            <>
              全流程 <ChevronDown className="w-3 h-3" />
            </>
          )}
        </button>
      </div>

      {/* 展开态：S1–S8 分段式进度卡 */}
      {expanded && (
        <div className="px-3.5 pb-3.5 pt-2.5 border-t border-zinc-900 min-w-0 space-y-2.5">
          <div className="flex items-center justify-between text-[11px] text-zinc-500 font-mono tabular-nums">
            <span>已完成 {completedCount} / {totalSteps} 步</span>
          </div>
          <div
            className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-2 min-w-0"
            role="list"
            aria-label="S1 至 S8 制片步骤进度条"
          >
            {segments.map(({ step, status4, issues, isCurrent }, idx) => {
              const barClass =
                status4 === '已完成'
                  ? 'bg-emerald-500'
                  : status4 === '待修'
                    ? 'bg-rose-500'
                    : status4 === '进行中'
                      ? 'bg-amber-400'
                      : 'bg-zinc-800';

              const labelClass = isCurrent
                ? 'text-zinc-100 font-semibold'
                : status4 === '已完成'
                  ? 'text-zinc-300'
                  : status4 === '待修'
                    ? 'text-rose-300'
                    : status4 === '进行中'
                      ? 'text-amber-200'
                      : 'text-zinc-500';

              const statusColorClass =
                status4 === '已完成'
                  ? 'text-emerald-400'
                  : status4 === '待修'
                    ? 'text-rose-400'
                    : status4 === '进行中'
                      ? 'text-amber-400'
                      : 'text-zinc-500';

              const isHovered = hoveredStepId === step.id;
              const alignClass =
                idx % 4 === 0
                  ? 'left-0'
                  : idx % 4 === 3
                    ? 'right-0'
                    : 'left-1/2 -translate-x-1/2';

              return (
                <div key={step.id} className="relative min-w-0" role="listitem">
                  <button
                    type="button"
                    onClick={() => onSelectStep(step.id)}
                    onMouseEnter={() => setHoveredStepId(step.id)}
                    onMouseLeave={() => setHoveredStepId((prev) => (prev === step.id ? null : prev))}
                    onFocus={() => setHoveredStepId(step.id)}
                    onBlur={() => setHoveredStepId((prev) => (prev === step.id ? null : prev))}
                    aria-current={isCurrent ? 'step' : undefined}
                    aria-describedby={isHovered ? `step-tooltip-${step.id}` : undefined}
                    className={`w-full group text-left py-2 px-2.5 rounded-md border transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                      isCurrent
                        ? 'border-amber-500/60 bg-zinc-900/90'
                        : 'border-zinc-800/70 bg-[#09090C]/70 hover:border-zinc-700 hover:bg-zinc-900/60'
                    }`}
                  >
                    <div className={`h-1.5 w-full rounded-sm transition-all duration-150 ${barClass}`} />
                    <div className="mt-2 flex items-center justify-between gap-1 text-xs leading-tight">
                      <span className={`truncate whitespace-nowrap ${labelClass}`}>
                        <span className="font-mono mr-1">{step.id}</span>
                        {step.name}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-1 text-[11px]">
                      <span className={statusColorClass}>{status4}</span>
                      {status4 === '待修' && issues > 0 && (
                        <span className="font-mono tabular-nums text-rose-400">{issues} 项</span>
                      )}
                    </div>
                  </button>

                  {/* 悬停详情浮层 */}
                  <div
                    id={`step-tooltip-${step.id}`}
                    role="tooltip"
                    className={`pointer-events-none absolute top-full mt-2 z-40 w-64 p-3 rounded-lg border border-zinc-700 bg-[#09090B] shadow-2xl transition-all duration-150 ${alignClass} ${
                      isHovered ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-1 invisible'
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-2 pb-2 border-b border-zinc-800/90">
                      <span className="text-xs font-semibold text-zinc-100">
                        {step.id} {step.name}
                      </span>
                      <span className={`text-[11px] font-medium ${statusColorClass}`}>{status4}</span>
                    </div>
                    <div className="pt-2 space-y-1.5">
                      <div className="text-[11px] leading-relaxed text-zinc-300">
                        <span className="text-zinc-500">本步目标：</span>
                        {step.deliver}
                      </div>
                      <div className="text-[11px] text-zinc-500">
                        {isCurrent ? '正在此步骤工作' : '点击切换到此步骤'}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
