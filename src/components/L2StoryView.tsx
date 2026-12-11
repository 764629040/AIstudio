import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  apiGetL1Shots,
  apiGetL2Analyses,
  apiGetL2Analysis,
  apiGetL2Videos,
  apiPostL2Analysis,
  type L2IndexEntryView,
  type L2RecordView,
  type L2SegmentView,
  type L2ShotView,
  type L2VideoSummary,
} from '../api.ts';

const RELATION_LABEL: Record<string, string> = {
  causal: '因果',
  emotional_continuity: '情绪连续',
  temporal_continuity: '时间连续',
  location_transition: '场景变化',
  contrast: '剧情对照',
  escalation: '冲突升级',
  reversal: '剧情反转',
  unknown: '关系待定',
};

const REVIEW_LABEL: Record<string, { label: string; badge: string }> = {
  pending_review: { label: '待确认', badge: 'bg-amber-500/15 border-amber-500/50 text-amber-300' },
  confirmed: { label: '已确认', badge: 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300' },
  disputed: { label: '有争议', badge: 'bg-rose-500/15 border-rose-500/50 text-rose-300' },
  auto: { label: '自动判断', badge: 'bg-zinc-500/15 border-zinc-500/50 text-zinc-300' },
};

function formatTime(sec: number): string {
  if (!Number.isFinite(sec)) return '--';
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
}

function confidenceBadge(confidence: number): string {
  if (confidence >= 0.75) return 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300';
  if (confidence >= 0.55) return 'bg-amber-500/15 border-amber-500/50 text-amber-300';
  return 'bg-rose-500/15 border-rose-500/50 text-rose-300';
}

interface Props {
  onNotify?: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

// 独立 L2 查看页已对普通用户关闭；仅内部诊断通过 ?debug_l2=1 显式开启。
const DEBUG_L2_VIEW = new URLSearchParams(window.location.search).get('debug_l2') === '1';

/**
 * L2 剧情段落层 · 内部诊断查看界面（普通用户入口已关闭）。
 * 只读展示剧情段落、段落关联镜头与段落关系；不展示 shotId/JSON/算法阈值，不接入生成按钮。
 * 后端引擎、数据模型、历史结果保留在 server/l2/，由 AI 导演 Skill 内部按需调用。
 */
export default function L2StoryView({ onNotify }: Props) {
  if (!DEBUG_L2_VIEW) return null;
  const [videos, setVideos] = useState<L2VideoSummary[]>([]);
  const [loadingVideos, setLoadingVideos] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [entries, setEntries] = useState<L2IndexEntryView[]>([]);
  const [record, setRecord] = useState<L2RecordView | null>(null);
  const [l1Shots, setL1Shots] = useState<L2ShotView[]>([]);
  const [loadingRecord, setLoadingRecord] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [expandedSegment, setExpandedSegment] = useState<string | null>(null);

  const refreshVideos = useCallback(async () => {
    setLoadingVideos(true);
    try {
      const res = await apiGetL2Videos();
      setVideos(res.videos);
    } catch (e) {
      onNotify?.(e instanceof Error ? e.message : '读取视频清单失败', 'error');
    } finally {
      setLoadingVideos(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void refreshVideos();
  }, [refreshVideos]);

  const loadRecord = useCallback(async (sourceVideoId: string, analysisId: string) => {
    setLoadingRecord(true);
    try {
      const [analysisRes, shotsRes] = await Promise.all([
        apiGetL2Analysis(sourceVideoId, analysisId),
        apiGetL1Shots(sourceVideoId),
      ]);
      setRecord(analysisRes.record);
      setL1Shots(shotsRes.l1.shots);
    } catch (e) {
      onNotify?.(e instanceof Error ? e.message : '读取剧情分析失败', 'error');
    } finally {
      setLoadingRecord(false);
    }
  }, [onNotify]);

  const selectVideo = useCallback(async (sourceVideoId: string) => {
    setSelectedId(sourceVideoId);
    setRecord(null);
    setEntries([]);
    setExpandedSegment(null);
    try {
      const [entriesRes, shotsRes] = await Promise.all([
        apiGetL2Analyses(sourceVideoId),
        apiGetL1Shots(sourceVideoId),
      ]);
      setEntries(entriesRes.entries);
      setL1Shots(shotsRes.l1.shots);
      const latest = entriesRes.entries[entriesRes.entries.length - 1];
      if (latest) {
        await loadRecord(sourceVideoId, latest.analysisId);
      }
    } catch (e) {
      onNotify?.(e instanceof Error ? e.message : '读取历史版本失败', 'error');
    }
  }, [loadRecord, onNotify]);

  const runAnalysis = useCallback(async () => {
    if (!selectedId) return;
    setAnalyzing(true);
    try {
      const res = await apiPostL2Analysis(selectedId);
      setRecord(res.record);
      await selectVideo(selectedId);
      onNotify?.('剧情段落分析已完成', 'success');
    } catch (e) {
      onNotify?.(e instanceof Error ? e.message : '剧情分析失败', 'error');
    } finally {
      setAnalyzing(false);
    }
  }, [selectedId, selectVideo, onNotify]);

  const shotById = useMemo(() => new Map(l1Shots.map((s) => [s.shotId, s])), [l1Shots]);
  const segmentById = useMemo(() => new Map((record?.segments ?? []).map((s) => [s.segmentId, s])), [record]);

  const segmentShotRanges = useCallback(
    (segment: L2SegmentView) => segment.relatedShotIds.map((id) => shotById.get(id)).filter((s): s is L2ShotView => Boolean(s)),
    [shotById],
  );

  return (
    <div className="flex h-full gap-4 p-4">
      {/* 左侧：视频清单 */}
      <aside className="w-72 shrink-0 flex flex-col rounded-xl border border-zinc-800 bg-zinc-900/60">
        <div className="px-4 py-3 border-b border-zinc-800">
          <h2 className="text-sm font-medium text-zinc-100">剧情段落分析</h2>
          <p className="text-xs text-zinc-500 mt-0.5">基于原始镜头时间线归纳剧情</p>
        </div>
        <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
          {loadingVideos && <p className="text-xs text-zinc-500 px-2 py-3">加载中…</p>}
          {!loadingVideos && videos.length === 0 && (
            <p className="text-xs text-zinc-500 px-2 py-3">暂无可分析的原始镜头记录</p>
          )}
          {videos.map((v) => {
            const active = v.sourceVideoId === selectedId;
            const latest = v.latest;
            return (
              <button
                key={v.sourceVideoId}
                onClick={() => void selectVideo(v.sourceVideoId)}
                className={`w-full text-left rounded-lg border px-3 py-2.5 transition-colors ${
                  active ? 'border-amber-500/50 bg-amber-500/10' : 'border-zinc-800 bg-zinc-900/40 hover:border-zinc-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm text-zinc-100 truncate">{v.sourceVideoId}</span>
                  {latest?.stale && (
                    <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded border border-rose-500/50 text-rose-300">已过期</span>
                  )}
                </div>
                <div className="mt-1 flex items-center gap-2 text-[11px] text-zinc-500">
                  <span>{formatTime(v.duration)}</span>
                  <span>·</span>
                  <span>{v.shotCount} 个原始镜头</span>
                </div>
                <div className="mt-1 text-[11px] text-zinc-400 line-clamp-1">
                  {latest ? latest.overallStorySummary || '已生成分析' : '尚未分析'}
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* 右侧：段落详情 */}
      <section className="flex-1 min-w-0 flex flex-col rounded-xl border border-zinc-800 bg-zinc-900/60 overflow-hidden">
        {!selectedId && (
          <div className="flex-1 flex items-center justify-center text-sm text-zinc-500">
            从左侧选择一条视频查看剧情段落
          </div>
        )}

        {selectedId && (
          <div className="flex-1 flex flex-col overflow-hidden">
            <div className="px-5 py-3 border-b border-zinc-800 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-medium text-zinc-100 truncate">{selectedId}</h3>
                <p className="text-xs text-zinc-500 mt-0.5">
                  {record ? `第 ${record.version} 版 · ${record.segments.length} 个剧情段落` : '尚未生成分析'}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {entries.length > 1 && (
                  <select
                    value={record?.analysisId ?? ''}
                    onChange={(e) => {
                      const aid = e.target.value;
                      if (aid) void loadRecord(selectedId, aid);
                    }}
                    className="text-xs bg-zinc-800 border border-zinc-700 rounded-md px-2 py-1.5 text-zinc-200"
                  >
                    {entries.map((en) => (
                      <option key={en.analysisId} value={en.analysisId}>
                        第 {en.version} 版（{new Date(en.createdAt).toLocaleString()}）{en.stale ? ' · 已过期' : ''}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  onClick={() => void runAnalysis()}
                  disabled={analyzing}
                  className="text-xs px-3 py-1.5 rounded-md border border-amber-500/50 text-amber-300 hover:bg-amber-500/10 disabled:opacity-50"
                >
                  {analyzing ? '分析中…' : record ? '重新分析' : '开始分析'}
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {record?.stale && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                  当前原始镜头（L1）已更新，本分析为旧版本结果，仅供参考。
                </div>
              )}

              {loadingRecord && <p className="text-xs text-zinc-500">读取中…</p>}

              {!loadingRecord && record && (
                <>
                  {record.overallStorySummary && (
                    <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 px-4 py-3">
                      <div className="text-xs text-zinc-500 mb-1.5">整体剧情</div>
                      <p className="text-sm text-zinc-200 leading-relaxed">{record.overallStorySummary}</p>
                    </div>
                  )}

                  <div className="space-y-3">
                    {record.segments.map((seg, idx) => {
                      const review = REVIEW_LABEL[seg.reviewStatus] ?? REVIEW_LABEL.auto;
                      const ranges = segmentShotRanges(seg);
                      const expanded = expandedSegment === seg.segmentId;
                      return (
                        <div key={seg.segmentId} className="rounded-lg border border-zinc-800 bg-zinc-900/50">
                          <button
                            onClick={() => setExpandedSegment(expanded ? null : seg.segmentId)}
                            className="w-full text-left px-4 py-3"
                          >
                            <div className="flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <span className="text-xs text-zinc-500 mr-2">段落 {idx + 1}</span>
                                <span className="text-sm font-medium text-zinc-100">{seg.title}</span>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <span className="text-xs text-zinc-400 tabular-nums">
                                  {formatTime(seg.startTime)} – {formatTime(seg.endTime)}
                                </span>
                                <span className={`text-[10px] px-1.5 py-0.5 rounded border ${review.badge}`}>{review.label}</span>
                              </div>
                            </div>
                            <p className="mt-1.5 text-sm text-zinc-300 leading-relaxed line-clamp-2">{seg.summary}</p>
                          </button>

                          {expanded && (
                            <div className="px-4 pb-3 space-y-2.5 border-t border-zinc-800 pt-3">
                              {seg.mainCharacters.length > 0 && (
                                <DetailRow label="人物" items={seg.mainCharacters} />
                              )}
                              {seg.locations.length > 0 && <DetailRow label="场景" items={seg.locations} />}
                              {seg.keyActions.length > 0 && <DetailRow label="核心动作" items={seg.keyActions} />}
                              {seg.dialogueSummary && (
                                <div>
                                  <div className="text-xs text-zinc-500">对白概述</div>
                                  <p className="text-sm text-zinc-300">{seg.dialogueSummary}</p>
                                </div>
                              )}
                              {seg.emotionalState && <DetailRow label="情绪状态" text={seg.emotionalState} />}
                              {seg.dramaticFunction && <DetailRow label="剧情作用" text={seg.dramaticFunction} />}
                              {seg.entryCondition && <DetailRow label="进入时状态" text={seg.entryCondition} />}
                              {seg.exitCondition && <DetailRow label="离开时状态" text={seg.exitCondition} />}
                              {seg.transitionToNext && <DetailRow label="与下段衔接" text={seg.transitionToNext} />}

                              <div>
                                <div className="text-xs text-zinc-500 mb-1.5">关联的原始镜头</div>
                                <div className="flex flex-wrap gap-1.5">
                                  {ranges.map((shot) => (
                                    <span
                                      key={shot.shotId}
                                      className="text-[11px] px-2 py-1 rounded-md border border-zinc-700 bg-zinc-800/60 text-zinc-300 tabular-nums"
                                    >
                                      {formatTime(shot.startTime)} – {formatTime(shot.endTime)}
                                      <span className="text-zinc-500"> · {shot.transitionType}</span>
                                    </span>
                                  ))}
                                  {ranges.length === 0 && <span className="text-xs text-zinc-500">未关联到镜头</span>}
                                </div>
                              </div>

                              <div className="flex items-center gap-2 text-[11px] text-zinc-500">
                                <span>判断置信度</span>
                                <span className={`px-1.5 py-0.5 rounded border ${confidenceBadge(seg.confidence)}`}>
                                  {Math.round(seg.confidence * 100)}%
                                </span>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {record.relations.length > 0 && (
                    <div>
                      <h4 className="text-sm font-medium text-zinc-100 mb-2">段落关系</h4>
                      <div className="space-y-2">
                        {record.relations.map((rel) => {
                          const source = segmentById.get(rel.sourceSegmentId);
                          const target = segmentById.get(rel.targetSegmentId);
                          return (
                            <div key={rel.relationId} className="rounded-lg border border-zinc-800 bg-zinc-900/50 px-4 py-3">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-sm text-zinc-200">{source?.title ?? rel.sourceSegmentId}</span>
                                <span className="text-zinc-500">→</span>
                                <span className="text-sm text-zinc-200">{target?.title ?? rel.targetSegmentId}</span>
                                <span className="text-[10px] px-1.5 py-0.5 rounded border border-zinc-700 text-zinc-300">
                                  {RELATION_LABEL[rel.relationType] ?? rel.relationType}
                                </span>
                              </div>
                              {rel.explanation && <p className="mt-1.5 text-sm text-zinc-300">{rel.explanation}</p>}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {record.unresolvedQuestions.length > 0 && (
                    <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-4 py-3">
                      <div className="text-xs text-amber-300 mb-1.5">待确认的问题</div>
                      <ul className="space-y-1">
                        {record.unresolvedQuestions.map((q, i) => (
                          <li key={i} className="text-sm text-zinc-300">· {q}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {record.warnings.length > 0 && (
                    <div className="rounded-lg border border-zinc-800 px-4 py-3">
                      <div className="text-xs text-zinc-500 mb-1.5">提示</div>
                      <ul className="space-y-1">
                        {record.warnings.map((w, i) => (
                          <li key={i} className="text-sm text-zinc-400">· {w}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function DetailRow({ label, items, text }: { label: string; items?: string[]; text?: string }) {
  return (
    <div>
      <div className="text-xs text-zinc-500">{label}</div>
      <p className="text-sm text-zinc-300">
        {items && items.length > 0 ? items.join('、') : text ?? ''}
      </p>
    </div>
  );
}
