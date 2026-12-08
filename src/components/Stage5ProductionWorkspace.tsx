import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Copy,
  Download,
  FileCode2,
  FileText,
  Film,
  GripVertical,
  Image as ImageIcon,
  Link2,
  Loader2,
  Pencil,
  Play,
  RefreshCw,
  Save,
  Sparkles,
  Table2,
  Video,
} from 'lucide-react';
import {
  apiBatchStoryboardImages,
  apiBindVideoToShot,
  apiConfirmStoryboard,
  apiExportFinalCutMp4,
  apiGeneratePromptPack,
  apiGenerateStoryboard,
  apiGetShotProduction,
  apiSaveFinalCutOrder,
  apiUpdatePromptPackShot,
  apiUpdateShotText,
  mediaUrl,
  type ShotProductionRecordView,
  type ShotProductionResponse,
} from '../api.ts';
import AssetTaskQueuePanel from './AssetTaskQueuePanel.tsx';

interface Stage5ProductionWorkspaceProps {
  project: string;
  isScriptConfirmed: boolean;
  storyboardFiles: string[];
  storyboardTableRaw: string;
  onSwitchToWorkbench: (stepId?: string) => void;
  onRefreshParent: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export default function Stage5ProductionWorkspace({
  project,
  isScriptConfirmed,
  storyboardFiles,
  storyboardTableRaw,
  onSwitchToWorkbench,
  onRefreshParent,
  onNotify,
}: Stage5ProductionWorkspaceProps) {
  const [subTab, setSubTab] = useState<'storyboard' | 'prompt_pack' | 'final_cut'>('storyboard');
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<ShotProductionResponse | null>(null);
  const [busyMsg, setBusyMsg] = useState('');
  const [confirmRegenOpen, setConfirmRegenOpen] = useState(false);
  const [advancedTableOpen, setAdvancedTableOpen] = useState(false);

  // 单镜局部编辑状态
  const [editingShotId, setEditingShotId] = useState<string>('');
  const [editVisual, setEditVisual] = useState('');
  const [editDialogue, setEditDialogue] = useState('');
  const [editScale, setEditScale] = useState('');
  const [editCamera, setEditCamera] = useState('');

  // 提示词包单镜编辑 & 复制状态
  const [editingPromptShotId, setEditingPromptShotId] = useState('');
  const [editVideoPrompt, setEditVideoPrompt] = useState('');
  const [editImagePrompt, setEditImagePrompt] = useState('');
  const [copiedKey, setCopiedKey] = useState('');

  // 成片工作区：拖拽排序 + 纳入/移出 + 连续播放 + 真实 MP4 导出
  const [localOrderIds, setLocalOrderIds] = useState<string[]>([]);
  const [localExcludedIds, setLocalExcludedIds] = useState<string[]>([]);
  const [orderDirty, setOrderDirty] = useState(false);
  const [dragShotId, setDragShotId] = useState<string | null>(null);
  const [playingIndex, setPlayingIndex] = useState(0);
  const [autoPlayCut, setAutoPlayCut] = useState(false);
  const [bindTargetShot, setBindTargetShot] = useState<Record<string, string>>({});
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const pullData = useCallback(async () => {
    if (!project) return;
    setLoading(true);
    try {
      const res = await apiGetShotProduction(project);
      setData(res);
      setLocalOrderIds(res.store.finalCut.orderedShotIds || res.store.shots.map((s) => s.shotId));
      setLocalExcludedIds(res.store.finalCut.excludedShotIds || []);
      setOrderDirty(false);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '读取镜头生产状态失败');
    } finally {
      setLoading(false);
    }
  }, [project, onNotify]);

  useEffect(() => {
    void pullData();
  }, [pullData]);

  const store = data?.store || null;
  const shots = store?.shots || [];
  const unassignedVideos = data?.unassignedVideos || [];

  const orderedShotsForCut = useMemo(() => {
    const map = new Map(shots.map((s) => [s.shotId, s]));
    const ids = localOrderIds.length > 0 ? localOrderIds : shots.map((s) => s.shotId);
    const out: ShotProductionRecordView[] = [];
    for (const id of ids) {
      const s = map.get(id);
      if (s) out.push(s);
    }
    for (const s of shots) {
      if (!ids.includes(s.shotId)) out.push(s);
    }
    return out;
  }, [shots, localOrderIds]);

  const playableFinalShots = useMemo(() => {
    const excl = new Set(localExcludedIds);
    return orderedShotsForCut.filter((s) => !excl.has(s.shotId) && Boolean(s.activeVideoRel));
  }, [orderedShotsForCut, localExcludedIds]);

  async function handleGenerateStoryboard(confirmNewVersion = false) {
    if (!project || busyMsg) return;
    setBusyMsg('AI 分镜导演正在根据已确认剧本拆解文字分镜并做结构校验…');
    try {
      const res = await apiGenerateStoryboard(project, { confirmNewVersion });
      setConfirmRegenOpen(false);
      await pullData();
      await onRefreshParent();
      onNotify(`已生成 ${res.shotCount} 个结构化镜头并保存至 ${res.storyboardRel}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : '自动生成文字分镜失败';
      if (msg.includes('二次确认')) {
        setConfirmRegenOpen(true);
      } else {
        onNotify(msg);
      }
    } finally {
      setBusyMsg('');
    }
  }

  async function handleConfirmStoryboard() {
    if (!project || busyMsg) return;
    setBusyMsg('正在确认当前文字分镜…');
    try {
      await apiConfirmStoryboard(project);
      await pullData();
      onNotify('文字分镜已确认！');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '确认文字分镜失败');
    } finally {
      setBusyMsg('');
    }
  }

  async function handleSaveShotEdit(shotId: string) {
    if (!project || busyMsg) return;
    setBusyMsg(`正在保存镜头 ${shotId} 修改…`);
    try {
      await apiUpdateShotText(project, shotId, {
        visual: editVisual,
        dialogue: editDialogue,
        shotScale: editScale,
        cameraMove: editCamera,
      });
      setEditingShotId('');
      await pullData();
      onNotify(`镜头 ${shotId} 已更新（仅该镜标记复审，未影响其他镜头）`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '保存镜头失败');
    } finally {
      setBusyMsg('');
    }
  }

  async function handleBatchImages(shotIds?: string[], forceRegenerate = false) {
    if (!project || busyMsg) return;
    setBusyMsg('正在提交分镜图片任务到后台持久化队列…');
    try {
      const res = await apiBatchStoryboardImages(project, { shotIds, forceRegenerate });
      onNotify(
        res.created.length > 0
          ? `已提交 ${res.created.length} 个分镜图任务进入后台队列（并发上限 ${res.summary.concurrency}）`
          : '所选镜头已在队列中或已有未过期分镜图',
      );
      await pullData();
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '提交分镜图任务失败');
    } finally {
      setBusyMsg('');
    }
  }

  async function handleGeneratePromptPack() {
    if (!project || busyMsg) return;
    setBusyMsg('正在整合已定稿资产与分镜生成完整提示词包（Markdown + JSON）…');
    try {
      const res = await apiGeneratePromptPack(project);
      await pullData();
      onNotify(`完整提示词包 ${res.promptPack.version} 已生成并落盘`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '生成完整提示词包失败');
    } finally {
      setBusyMsg('');
    }
  }

  async function handleSavePromptEdit(shotId: string) {
    if (!project || busyMsg) return;
    setBusyMsg(`正在保存 ${shotId} 提示词修改…`);
    try {
      await apiUpdatePromptPackShot(project, shotId, {
        imagePromptText: editImagePrompt,
        videoPromptText: editVideoPrompt,
      });
      setEditingPromptShotId('');
      await pullData();
      onNotify(`已保存 ${shotId} 提示词`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '保存提示词失败');
    } finally {
      setBusyMsg('');
    }
  }

  async function handleBindVideo(shotId: string, videoRel: string) {
    if (!project || !shotId || !videoRel || busyMsg) return;
    setBusyMsg(`正在将视频绑定到镜头 ${shotId}…`);
    try {
      await apiBindVideoToShot(project, shotId, videoRel);
      await pullData();
      onNotify(`已将视频绑定到镜头 ${shotId}`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '绑定视频失败');
    } finally {
      setBusyMsg('');
    }
  }

  function moveShotInCut(idx: number, delta: -1 | 1) {
    const nextIdx = idx + delta;
    const base = orderedShotsForCut.map((s) => s.shotId);
    if (nextIdx < 0 || nextIdx >= base.length) return;
    const copy = [...base];
    const [item] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, item);
    setLocalOrderIds(copy);
    setOrderDirty(true);
  }

  function handleDropOnShot(targetShotId: string) {
    if (!dragShotId || dragShotId === targetShotId) return;
    const base = orderedShotsForCut.map((s) => s.shotId);
    const fromIdx = base.indexOf(dragShotId);
    const toIdx = base.indexOf(targetShotId);
    if (fromIdx < 0 || toIdx < 0) return;
    const copy = [...base];
    const [moved] = copy.splice(fromIdx, 1);
    copy.splice(toIdx, 0, moved);
    setLocalOrderIds(copy);
    setOrderDirty(true);
    setDragShotId(null);
  }

  function toggleIncludeInCut(shotId: string) {
    setLocalExcludedIds((prev) =>
      prev.includes(shotId) ? prev.filter((id) => id !== shotId) : [...prev, shotId],
    );
    setOrderDirty(true);
  }

  async function handleSaveCutOrder() {
    if (!project || busyMsg) return;
    setBusyMsg('正在持久化保存粗剪排序…');
    try {
      await apiSaveFinalCutOrder(project, {
        orderedShotIds: orderedShotsForCut.map((s) => s.shotId),
        excludedShotIds: localExcludedIds,
      });
      await pullData();
      onNotify('粗剪排序已持久化保存，刷新或重新打开项目不会丢失');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '保存排序失败');
    } finally {
      setBusyMsg('');
    }
  }

  async function handleExportMp4() {
    if (!project || busyMsg) return;
    if (orderDirty) {
      await apiSaveFinalCutOrder(project, {
        orderedShotIds: orderedShotsForCut.map((s) => s.shotId),
        excludedShotIds: localExcludedIds,
      });
    }
    setBusyMsg('正在调用 FFmpeg 标准化转码、顺序合成 MP4 并执行解码校验（约需 10–40 秒）…');
    try {
      const res = await apiExportFinalCutMp4(project);
      await pullData();
      await onRefreshParent();
      onNotify(
        `成片 MP4 导出成功：${res.exportMeta.rel.split('/').pop()}（${res.exportMeta.durationSec}s · ${res.exportMeta.width}×${res.exportMeta.height} · 解码校验通过）`,
      );
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '合成导出 MP4 失败');
    } finally {
      setBusyMsg('');
    }
  }

  return (
    <div className="space-y-4">
      {/* 第五阶段内部三大独立工作区导航条 */}
      <div className="rounded-2xl spotlight-card p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="inline-flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setSubTab('storyboard')}
              className={`h-8 px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                subTab === 'storyboard'
                  ? 'border-amber-400/70 bg-amber-500/20 text-amber-100'
                  : 'border-zinc-800 bg-[#12141E] text-zinc-300 hover:border-zinc-700'
              }`}
            >
              <Clapperboard className="w-3.5 h-3.5 text-amber-300" />
              1. 分镜与分镜图 ({shots.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('prompt_pack')}
              className={`h-8 px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                subTab === 'prompt_pack'
                  ? 'border-cyan-400/70 bg-cyan-500/20 text-cyan-100'
                  : 'border-zinc-800 bg-[#12141E] text-zinc-300 hover:border-zinc-700'
              }`}
            >
              <FileText className="w-3.5 h-3.5 text-cyan-300" />
              2. 完整提示词包
              {store?.promptPack && (
                <span className="font-mono text-[10px] text-cyan-300">{store.promptPack.version}</span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setSubTab('final_cut')}
              className={`h-8 px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                subTab === 'final_cut'
                  ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-100'
                  : 'border-zinc-800 bg-[#12141E] text-zinc-300 hover:border-zinc-700'
              }`}
            >
              <Film className="w-3.5 h-3.5 text-emerald-300" />
              3. 成片工作区 ({playableFinalShots.length} 段)
            </button>
          </div>

          <div className="flex items-center gap-2 text-[11px] text-zinc-500">
            <span>文字分镜 → 分镜图片 → 提示词包 → 镜头视频 → 成片 MP4</span>
            <button
              type="button"
              onClick={() => void pullData()}
              title="刷新生产状态"
              className="h-7 w-7 inline-flex items-center justify-center rounded border border-zinc-800 text-zinc-400 hover:text-white"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {busyMsg && (
          <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-100 flex items-center gap-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-300 shrink-0" />
            <span>{busyMsg}</span>
          </div>
        )}

        {data?.scriptChangedSinceStoryboard && (
          <div className="rounded-xl border border-amber-400/50 bg-amber-500/12 px-3 py-2 text-xs text-amber-100 flex items-center justify-between gap-2 flex-wrap">
            <span>
              检测到第 3 步剧本已更新，当前分镜来源为旧版剧本（{store?.sourceScriptVersion}），建议复核或生成新版分镜。
            </span>
          </div>
        )}
      </div>

      {/* ================= 子工作区 1：文字分镜与批量分镜图片 ================= */}
      {subTab === 'storyboard' && (
        <div className="space-y-4">
          <div className="rounded-2xl spotlight-card p-4 sm:p-5 space-y-4">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-semibold text-zinc-100">文字分镜与批量分镜图片</span>
                  {store?.storyboardVersion && (
                    <span className="px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700 font-mono text-[10px] text-zinc-300">
                      {store.storyboardVersion}
                    </span>
                  )}
                  {store?.storyboardConfirmed && (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/50 text-[10px] text-emerald-200">
                      ✓ 分镜已确认
                    </span>
                  )}
                </div>
                <p className="text-xs text-zinc-400">
                  每个镜头维护独立的文字哈希、分镜图版本与视频绑定；修改单镜文字仅标记本镜过期，绝不误判整集。
                </p>
              </div>

              <div className="flex items-center gap-2 flex-wrap shrink-0">
                <button
                  type="button"
                  disabled={!isScriptConfirmed || Boolean(busyMsg)}
                  onClick={() => void handleGenerateStoryboard(false)}
                  className="h-8 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {shots.length > 0 ? '重新生成新版分镜' : '从正式剧本生成文字分镜'}
                </button>
                {shots.length > 0 && !store?.storyboardConfirmed && (
                  <button
                    type="button"
                    disabled={Boolean(busyMsg)}
                    onClick={() => void handleConfirmStoryboard()}
                    className="h-8 px-3 rounded-lg border border-emerald-500/50 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 text-xs font-medium inline-flex items-center gap-1"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    确认文字分镜
                  </button>
                )}
                {shots.length > 0 && (
                  <button
                    type="button"
                    disabled={!isScriptConfirmed || Boolean(busyMsg)}
                    onClick={() => void handleBatchImages()}
                    className="h-8 px-3 rounded-lg border border-cyan-400/50 bg-cyan-500/15 hover:bg-cyan-500/25 disabled:opacity-40 text-cyan-200 text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    批量生成待生成分镜图
                  </button>
                )}
              </div>
            </div>

            {confirmRegenOpen && (
              <div className="rounded-xl border border-amber-400/60 bg-amber-500/12 p-3 space-y-2 text-xs">
                <div className="font-semibold text-amber-200">确认生成新版本文字分镜？</div>
                <p className="text-amber-100/90">
                  当前分镜已经人工确认。继续将保存为新版本文件（旧版分镜文件完整保留，不会覆盖），请确认是否继续。
                </p>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmRegenOpen(false)}
                    className="h-7 px-3 rounded-md border border-zinc-700 text-zinc-300 text-[11px]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleGenerateStoryboard(true)}
                    className="h-7 px-3 rounded-md bg-amber-500 text-zinc-950 font-semibold text-[11px]"
                  >
                    确认生成新版分镜
                  </button>
                </div>
              </div>
            )}

            {/* 共享持久化任务队列面板（分镜图与角色/场景图共用） */}
            <AssetTaskQueuePanel
              project={project}
              compact
              onTaskSucceeded={() => {
                void pullData();
                void onRefreshParent();
              }}
              onNotify={onNotify}
            />

            {shots.length === 0 ? (
              <div className="rounded-xl border border-zinc-800 bg-[#0E1018] py-10 px-5 text-center space-y-2.5 text-xs text-zinc-400">
                <div>当前项目尚无文字分镜。</div>
                <div>
                  {isScriptConfirmed
                    ? '点击上方「从正式剧本生成文字分镜」，AI 会自动拆解场景、人物动作、景别运镜与台词。'
                    : '请先在第 3 步确认当前版本剧本，再回来一键生成文字分镜。'}
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {shots.map((shot) => {
                  const isEditing = editingShotId === shot.shotId;
                  return (
                    <div
                      key={shot.shotId}
                      className="rounded-xl border border-zinc-800/90 bg-[#10121B]/85 overflow-hidden flex flex-col"
                    >
                      <div className="relative aspect-[16/9] bg-[#08090E] border-b border-zinc-800/80 flex items-center justify-center overflow-hidden">
                        {shot.activeStoryboardImageRel ? (
                          <img
                            src={mediaUrl(project, shot.activeStoryboardImageRel)}
                            alt={shot.shotId}
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <div className="text-[11px] text-zinc-500 flex flex-col items-center gap-1">
                            <ImageIcon className="w-5 h-5 text-zinc-600" />
                            <span>分镜图待生成</span>
                          </div>
                        )}
                        <span className="absolute top-2 left-2 px-2 py-0.5 rounded bg-black/75 border border-zinc-700 font-mono text-[10px] text-amber-300">
                          {shot.episodeId}-{shot.shotId}
                        </span>
                        <span className="absolute top-2 right-2 px-2 py-0.5 rounded bg-black/75 text-[10px] text-zinc-300">
                          {shot.durationSec}s · {shot.shotScale}
                        </span>
                      </div>

                      <div className="p-3.5 space-y-2 flex-1 flex flex-col justify-between text-xs">
                        <div className="space-y-1.5">
                          {/* 三层独立状态 */}
                          <div className="flex flex-wrap gap-1 text-[10px]">
                            <span className="px-1.5 py-0.5 rounded border bg-emerald-500/15 border-emerald-500/35 text-emerald-300">
                              文字分镜：{shot.generationStatus.text === 'done' ? '已完成' : '缺失'}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded border ${
                                shot.generationStatus.image === 'done'
                                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                                  : shot.generationStatus.image === 'stale'
                                    ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                                    : 'bg-zinc-900 border-zinc-700 text-zinc-400'
                              }`}
                            >
                              分镜图：
                              {shot.generationStatus.image === 'done'
                                ? `已生成(${shot.storyboardImagePaths.length}版)`
                                : shot.generationStatus.image === 'stale'
                                  ? '已过期'
                                  : '待生成'}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded border ${
                                shot.generationStatus.video === 'done'
                                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                                  : shot.generationStatus.video === 'stale'
                                    ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                                    : 'bg-zinc-900 border-zinc-700 text-zinc-400'
                              }`}
                            >
                              镜头视频：
                              {shot.generationStatus.video === 'done'
                                ? '已关联'
                                : shot.generationStatus.video === 'stale'
                                  ? '来源过期'
                                  : '待生成'}
                            </span>
                          </div>

                          <div className="text-[11px] text-cyan-200/90">
                            {shot.sceneName} · 运镜：{shot.cameraMove}
                            {shot.characters.length > 0 ? ` · 角色：${shot.characters.join('、')}` : ''}
                          </div>

                          {isEditing ? (
                            <div className="space-y-1.5 pt-1">
                              <textarea
                                rows={2}
                                value={editVisual}
                                onChange={(e) => setEditVisual(e.target.value)}
                                className="w-full rounded-lg px-2.5 py-1.5 text-xs spotlight-input"
                                placeholder="画面描述"
                              />
                              <input
                                type="text"
                                value={editDialogue}
                                onChange={(e) => setEditDialogue(e.target.value)}
                                className="w-full h-8 rounded-lg px-2.5 text-xs spotlight-input"
                                placeholder="台词"
                              />
                              <div className="flex gap-1.5">
                                <input
                                  type="text"
                                  value={editScale}
                                  onChange={(e) => setEditScale(e.target.value)}
                                  className="flex-1 h-7 rounded px-2 text-[11px] spotlight-input"
                                  placeholder="景别"
                                />
                                <input
                                  type="text"
                                  value={editCamera}
                                  onChange={(e) => setEditCamera(e.target.value)}
                                  className="flex-1 h-7 rounded px-2 text-[11px] spotlight-input"
                                  placeholder="运镜"
                                />
                              </div>
                              <div className="flex justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setEditingShotId('')}
                                  className="h-7 px-2.5 rounded border border-zinc-700 text-zinc-300 text-[11px]"
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleSaveShotEdit(shot.shotId)}
                                  className="h-7 px-2.5 rounded bg-amber-500 text-zinc-950 font-semibold text-[11px]"
                                >
                                  保存本镜
                                </button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <p className="text-zinc-200 leading-relaxed">{shot.visual}</p>
                              {shot.dialogue && <p className="text-[11px] text-amber-200/85">台词：{shot.dialogue}</p>}
                              {shot.ambientSound && (
                                <p className="text-[11px] text-zinc-400">环境音：{shot.ambientSound}</p>
                              )}
                            </>
                          )}

                          {shot.adoptedReferenceAssets.length > 0 && (
                            <div className="text-[10px] text-emerald-300/85">
                              已绑定稿参考：{shot.adoptedReferenceAssets.map((r) => `${r.assetId}(${r.assetName})`).join('、')}
                            </div>
                          )}

                          {shot.staleReasons.length > 0 && (
                            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-200 flex items-start gap-1">
                              <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                              <span>{shot.staleReasons.join('；')}</span>
                            </div>
                          )}
                        </div>

                        <div className="pt-2 border-t border-zinc-800/70 flex items-center justify-between gap-2 flex-wrap">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingShotId(shot.shotId);
                              setEditVisual(shot.visual);
                              setEditDialogue(shot.dialogue);
                              setEditScale(shot.shotScale);
                              setEditCamera(shot.cameraMove);
                            }}
                            className="text-[11px] text-zinc-400 hover:text-zinc-100 inline-flex items-center gap-1"
                          >
                            <Pencil className="w-3 h-3" />
                            编辑本镜
                          </button>

                          <button
                            type="button"
                            disabled={!isScriptConfirmed || Boolean(busyMsg)}
                            onClick={() => void handleBatchImages([shot.shotId], true)}
                            className="h-7 px-2.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-[11px] font-semibold inline-flex items-center gap-1"
                          >
                            <ImageIcon className="w-3 h-3" />
                            {shot.activeStoryboardImageRel ? '重画本镜图' : '生成本镜图'}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 高级制作数据（专业分镜表格默认折叠，不阻断普通用户） */}
          <div className="rounded-2xl spotlight-card overflow-hidden">
            <button
              type="button"
              onClick={() => setAdvancedTableOpen((v) => !v)}
              className="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-zinc-900/40"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Table2 className="w-4 h-4 text-zinc-400 shrink-0" />
                <span className="text-xs font-semibold text-zinc-200">高级制作数据（专业分镜表格）</span>
                <span className="text-[11px] text-zinc-500 truncate">默认折叠，供专业精编与外部 Agent 使用</span>
              </div>
              {advancedTableOpen ? <ChevronUp className="w-4 h-4 text-zinc-400" /> : <ChevronDown className="w-4 h-4 text-zinc-400" />}
            </button>
            {advancedTableOpen && (
              <div className="px-4 pb-4 pt-2 border-t border-zinc-800/80 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                  <span className="text-zinc-400">磁盘分镜文件：{storyboardFiles.join('、') || store?.storyboardRel || '暂无'}</span>
                  <button
                    type="button"
                    onClick={() => onSwitchToWorkbench('S5')}
                    className="h-7 px-3 rounded-md border border-zinc-700 hover:border-amber-400/50 text-zinc-200 text-[11px]"
                  >
                    前往专业工作台 S5 精编
                  </button>
                </div>
                {storyboardTableRaw && (
                  <div className="rounded-xl border border-zinc-800 bg-[#0A0C12] p-3 max-h-64 overflow-auto">
                    <pre className="text-[11px] font-mono text-zinc-300 whitespace-pre leading-relaxed">{storyboardTableRaw}</pre>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ================= 子工作区 2：完整提示词包（正式数据模型 + 过期检查 + MD/JSON 导出） ================= */}
      {subTab === 'prompt_pack' && (
        <div className="rounded-2xl spotlight-card p-4 sm:p-5 space-y-4">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-semibold text-zinc-100">完整提示词包（Prompt Pack）</span>
                {store?.promptPack && (
                  <span className="px-2 py-0.5 rounded bg-cyan-500/20 border border-cyan-400/50 font-mono text-[11px] text-cyan-200">
                    {store.promptPack.version}
                  </span>
                )}
              </div>
              <p className="text-xs text-zinc-400">
                仅整合已确认剧本、正式分镜与已定稿（★）参考图，每镜独立可复制、可编辑，支持 Markdown 与 JSON 整集导出，自动识别上游变动过期。
              </p>
            </div>

            <div className="flex items-center gap-2 flex-wrap shrink-0">
              <button
                type="button"
                disabled={!isScriptConfirmed || shots.length === 0 || Boolean(busyMsg)}
                onClick={() => void handleGeneratePromptPack()}
                className="h-8 px-3.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {store?.promptPack ? '重新生成新版提示词包' : '生成完整提示词包'}
              </button>
              {store?.promptPack?.exportMdRel && (
                <a
                  href={mediaUrl(project, store.promptPack.exportMdRel)}
                  download
                  className="h-8 px-3 rounded-lg border border-zinc-700 hover:border-cyan-400/50 text-zinc-200 text-xs inline-flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  导出 Markdown
                </a>
              )}
              {store?.promptPack?.exportJsonRel && (
                <a
                  href={mediaUrl(project, store.promptPack.exportJsonRel)}
                  download
                  className="h-8 px-3 rounded-lg border border-zinc-700 hover:border-cyan-400/50 text-zinc-200 text-xs inline-flex items-center gap-1"
                >
                  <FileCode2 className="w-3.5 h-3.5" />
                  导出 JSON
                </a>
              )}
            </div>
          </div>

          {!store?.promptPack ? (
            <div className="rounded-xl border border-zinc-800 bg-[#0E1018] py-10 px-5 text-center text-xs text-zinc-400">
              尚未生成完整提示词包。请先确认剧本与文字分镜，再点击上方「生成完整提示词包」。
            </div>
          ) : (
            <div className="space-y-3">
              <div className="text-[11px] text-zinc-400">
                来源剧本：{store.promptPack.sourceScriptRel}（{store.promptPack.sourceScriptVersion}） · 来源分镜：
                {store.promptPack.sourceStoryboardRel}（{store.promptPack.sourceStoryboardVersion}）
              </div>

              {store.promptPack.shots.map((item) => {
                const isEditing = editingPromptShotId === item.shotId;
                return (
                  <div
                    key={item.shotId}
                    className={`rounded-xl border p-4 space-y-3 text-xs ${
                      item.stale
                        ? 'border-amber-400/60 bg-amber-500/[0.05]'
                        : 'border-zinc-800/90 bg-[#0F111A]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-mono text-[11px]">
                          {item.episodeId}-{item.shotId}
                        </span>
                        <span className="font-semibold text-zinc-100">{item.sceneName}</span>
                        <span className="text-[11px] text-zinc-400">
                          {item.platformParams.aspectRatio} · {item.platformParams.durationSec}s · {item.platformParams.resolution}
                        </span>
                        {item.stale && (
                          <span className="px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/50 text-[10px] text-amber-200">
                            已过期：{item.staleReasons.join('；')}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(item.imagePromptText);
                            setCopiedKey(`img_${item.shotId}`);
                            onNotify(`已复制 ${item.shotId} 分镜图片提示词`);
                            setTimeout(() => setCopiedKey(''), 1500);
                          }}
                          className="h-7 px-2.5 rounded border border-zinc-700 hover:border-amber-400/50 text-zinc-200 text-[11px] inline-flex items-center gap-1"
                        >
                          {copiedKey === `img_${item.shotId}` ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                          复制生图提示词
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(item.videoPromptText);
                            setCopiedKey(`vid_${item.shotId}`);
                            onNotify(`已复制 ${item.shotId} 完整单镜视频提示词`);
                            setTimeout(() => setCopiedKey(''), 1500);
                          }}
                          className="h-7 px-2.5 rounded bg-amber-500/20 border border-amber-400/50 hover:bg-amber-500/30 text-amber-200 text-[11px] font-medium inline-flex items-center gap-1"
                        >
                          {copiedKey === `vid_${item.shotId}` ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                          复制视频提示词
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingPromptShotId(item.shotId);
                            setEditImagePrompt(item.imagePromptText);
                            setEditVideoPrompt(item.videoPromptText);
                          }}
                          className="h-7 px-2 rounded border border-zinc-800 text-zinc-400 hover:text-white text-[11px]"
                        >
                          编辑
                        </button>
                      </div>
                    </div>

                    {/* 参考图输入顺序 */}
                    <div className="text-[11px] text-zinc-300">
                      <span className="text-zinc-500">参考图顺序：</span>
                      {item.referenceImagesOrdered.length > 0
                        ? item.referenceImagesOrdered.map((r) => `<图${r.index}> ${r.name} (${r.role})`).join(' ｜ ')
                        : '当前无已定稿参考图（仅允许引用已设为最终选用的资产）'}
                    </div>

                    {isEditing ? (
                      <div className="space-y-2">
                        <label className="text-[11px] text-zinc-400 block">分镜图片提示词</label>
                        <textarea
                          rows={3}
                          value={editImagePrompt}
                          onChange={(e) => setEditImagePrompt(e.target.value)}
                          className="w-full rounded-lg p-2.5 text-xs spotlight-input"
                        />
                        <label className="text-[11px] text-zinc-400 block">单镜视频提示词</label>
                        <textarea
                          rows={4}
                          value={editVideoPrompt}
                          onChange={(e) => setEditVideoPrompt(e.target.value)}
                          className="w-full rounded-lg p-2.5 text-xs spotlight-input"
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingPromptShotId('')}
                            className="h-7 px-3 rounded border border-zinc-700 text-zinc-300 text-[11px]"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleSavePromptEdit(item.shotId)}
                            className="h-7 px-3 rounded bg-cyan-500 text-zinc-950 font-semibold text-[11px]"
                          >
                            保存修改
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-zinc-800 bg-[#0A0C12] p-3 whitespace-pre-wrap text-[11px] text-zinc-200 leading-relaxed">
                        {item.videoPromptText}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ================= 子工作区 3：独立成片工作区（拖拽排序持久化 + 真实 FFmpeg MP4 合成导出） ================= */}
      {subTab === 'final_cut' && (
        <div className="space-y-4">
          <div className="rounded-2xl spotlight-card p-4 sm:p-5 space-y-4">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div className="space-y-1">
                <div className="text-sm font-semibold text-zinc-100">成片工作区（粗剪排序持久化与真实 MP4 导出）</div>
                <p className="text-xs text-zinc-400">
                  仅读取真实绑定的镜头视频文件（绝不用图片伪造视频）；支持拖动排序、纳入/移出成片、持久化保存排序并调用本机 FFmpeg 标准化合成真正的 MP4 成片。
                </p>
                <div className="text-[11px] text-zinc-500">
                  FFmpeg 状态：
                  {data?.ffmpeg?.available ? (
                    <span className="text-emerald-300">已就绪（{data.ffmpeg.ffmpegVersion}）</span>
                  ) : (
                    <span className="text-rose-300">{data?.ffmpeg?.hint || '未检测到 FFmpeg'}</span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap shrink-0">
                {orderDirty && (
                  <button
                    type="button"
                    disabled={Boolean(busyMsg)}
                    onClick={() => void handleSaveCutOrder()}
                    className="h-8 px-3 rounded-lg border border-amber-400/60 bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 text-xs font-semibold inline-flex items-center gap-1"
                  >
                    <Save className="w-3.5 h-3.5" />
                    保存粗剪顺序
                  </button>
                )}
                <button
                  type="button"
                  disabled={!data?.ffmpeg?.available || playableFinalShots.length === 0 || Boolean(busyMsg)}
                  onClick={() => void handleExportMp4()}
                  className="h-8 px-3.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Video className="w-3.5 h-3.5" />
                  合成并导出 MP4 成片 ({playableFinalShots.length} 镜)
                </button>
              </div>
            </div>

            {/* 最近一次真实导出的成片 MP4 预览与下载 */}
            {store?.finalCut?.lastExport && (
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/[0.07] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                  <div className="font-semibold text-emerald-200 inline-flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                    最新合成成片：{store.finalCut.lastExport.rel.split('/').pop()}
                    <span className="font-normal text-[11px] text-emerald-100/80">
                      ({store.finalCut.lastExport.durationSec}s · {store.finalCut.lastExport.width}×{store.finalCut.lastExport.height} ·{' '}
                      {store.finalCut.lastExport.videoCodec}/{store.finalCut.lastExport.audioCodec} ·{' '}
                      {(store.finalCut.lastExport.bytes / 1024).toFixed(1)} KB · 解码校验通过)
                    </span>
                  </div>
                  <a
                    href={mediaUrl(project, store.finalCut.lastExport.rel)}
                    download
                    className="h-7 px-3 rounded-md bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-[11px] font-semibold inline-flex items-center gap-1"
                  >
                    <Download className="w-3 h-3" />
                    下载成片 MP4
                  </a>
                </div>
                <video
                  src={mediaUrl(project, store.finalCut.lastExport.rel)}
                  controls
                  className="w-full max-h-[280px] rounded-lg bg-black border border-zinc-800 object-contain"
                />
              </div>
            )}

            {/* 排序预览区 */}
            {playableFinalShots.length === 0 ? (
              <div className="rounded-xl border border-zinc-800 bg-[#0E1018] py-8 px-5 text-center text-xs text-zinc-400 space-y-1.5">
                <div className="text-zinc-200 font-medium">尚无可预览的成片素材（0 段已绑定镜头视频）</div>
                <div>请先在下方将磁盘中真实的 MP4 视频绑定到对应镜头，即可拖动排序、连续预览与合成导出 MP4。</div>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
                <div className="md:col-span-6 rounded-xl overflow-hidden bg-black border border-zinc-800">
                  <video
                    ref={videoRef}
                    key={playableFinalShots[playingIndex]?.activeVideoRel || ''}
                    src={mediaUrl(project, playableFinalShots[playingIndex]?.activeVideoRel || '')}
                    controls
                    onEnded={() => {
                      if (autoPlayCut && playingIndex + 1 < playableFinalShots.length) {
                        setPlayingIndex((i) => i + 1);
                        setTimeout(() => {
                          void videoRef.current?.play().catch(() => {});
                        }, 80);
                      } else {
                        setAutoPlayCut(false);
                      }
                    }}
                    className="w-full max-h-[300px] object-contain"
                  />
                  <div className="px-3 py-2 bg-zinc-950 text-[11px] text-zinc-300 flex items-center justify-between gap-2">
                    <span className="truncate">
                      第 {playingIndex + 1}/{playableFinalShots.length} 镜：{playableFinalShots[playingIndex]?.shotId}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setPlayingIndex(0);
                        setAutoPlayCut(true);
                        setTimeout(() => {
                          void videoRef.current?.play().catch(() => {});
                        }, 60);
                      }}
                      className="h-6 px-2.5 rounded bg-emerald-500/20 border border-emerald-400/50 text-emerald-200 text-[10px] inline-flex items-center gap-1"
                    >
                      <Play className="w-3 h-3" />
                      连续粗剪预览
                    </button>
                  </div>
                </div>

                {/* 拖动排序 + 纳入/移出清单 */}
                <div className="md:col-span-6 space-y-1.5 max-h-[340px] overflow-y-auto pr-1">
                  <div className="text-[11px] text-zinc-400">拖动卡片或点上下按钮调整成片顺序，勾选控制是否纳入成片：</div>
                  {orderedShotsForCut.map((s, idx) => {
                    const excluded = localExcludedIds.includes(s.shotId);
                    const hasVid = Boolean(s.activeVideoRel);
                    return (
                      <div
                        key={s.shotId}
                        draggable
                        onDragStart={() => setDragShotId(s.shotId)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={() => handleDropOnShot(s.shotId)}
                        className={`rounded-lg border px-2.5 py-2 flex items-center justify-between gap-2 text-xs cursor-move ${
                          excluded
                            ? 'border-zinc-800/60 bg-zinc-950/60 opacity-55'
                            : 'border-zinc-800 bg-[#12141E]'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <GripVertical className="w-3.5 h-3.5 text-zinc-600 shrink-0" />
                          <input
                            type="checkbox"
                            checked={!excluded}
                            onChange={() => toggleIncludeInCut(s.shotId)}
                            title="是否纳入成片"
                            className="accent-emerald-500"
                          />
                          <div className="min-w-0">
                            <div className="text-zinc-200 truncate">
                              <span className="font-mono text-amber-300 mr-1.5">{s.shotId}</span>
                              {s.sceneName || s.visual.slice(0, 18)}
                            </div>
                            <div className="text-[10px] text-zinc-500 truncate">
                              {hasVid ? `已绑视频：${s.activeVideoRel?.split('/').pop()}` : '缺失视频（未绑定）'}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveShotInCut(idx, -1)}
                            className="h-6 w-6 rounded border border-zinc-800 inline-flex items-center justify-center disabled:opacity-30"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === orderedShotsForCut.length - 1}
                            onClick={() => moveShotInCut(idx, 1)}
                            className="h-6 w-6 rounded border border-zinc-800 inline-flex items-center justify-center disabled:opacity-30"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 磁盘中待确认归属的视频（支持 UUID 命名视频精确绑定到指定镜头） */}
            {unassignedVideos.length > 0 && (
              <div className="rounded-xl border border-amber-500/35 bg-amber-500/[0.06] p-3.5 space-y-2">
                <div className="text-xs font-semibold text-amber-200 inline-flex items-center gap-1.5">
                  <Link2 className="w-3.5 h-3.5" />
                  待确认归属的磁盘视频（{unassignedVideos.length} 段，不自动猜测）
                </div>
                <div className="space-y-1.5">
                  {unassignedVideos.map((v) => (
                    <div
                      key={v.rel}
                      className="rounded-lg border border-zinc-800 bg-[#10121B] px-3 py-2 flex items-center justify-between gap-2 flex-wrap text-xs"
                    >
                      <span className="text-zinc-300 truncate max-w-[260px]" title={v.rel}>
                        {v.name}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <select
                          value={bindTargetShot[v.rel] || shots[0]?.shotId || ''}
                          onChange={(e) => setBindTargetShot((prev) => ({ ...prev, [v.rel]: e.target.value }))}
                          className="h-7 rounded px-2 text-[11px] spotlight-input"
                        >
                          {shots.length === 0 && <option value="">请先生成分镜</option>}
                          {shots.map((s) => (
                            <option key={s.shotId} value={s.shotId}>
                              绑定到 {s.shotId} ({s.sceneName})
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={shots.length === 0 || Boolean(busyMsg)}
                          onClick={() =>
                            void handleBindVideo(bindTargetShot[v.rel] || shots[0]?.shotId || '', v.rel)
                          }
                          className="h-7 px-2.5 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-zinc-950 font-semibold text-[11px] inline-flex items-center gap-1"
                        >
                          绑定
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
