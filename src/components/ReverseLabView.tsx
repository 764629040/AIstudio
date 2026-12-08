import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRight,
  BookmarkPlus,
  Check,
  Clapperboard,
  Copy,
  Film,
  Flame,
  GripHorizontal,
  Layers,
  Link2,
  Loader2,
  Puzzle,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import {
  apiAnalyzeReverseVideo,
  apiApplyReverseShots,
  apiDeleteIndependentSkill,
  apiDeleteReverseItem,
  apiGetReverseLab,
  apiRemixFromReverse,
  apiRestoreReverseShots,
  apiReverseAiAssist,
  apiSaveIndependentSkill,
  type IndependentSkillView,
  type ReverseLabItemView,
  type ReverseRemixIdeaView,
  type ReverseShotPatchView,
} from '../api.ts';

interface ReverseLabViewProps {
  onNotify: (msg: string) => void;
  onOpenProject: (projectName: string) => Promise<void>;
}

type DetailTab = 'shots' | 'remix' | 'pro';

export default function ReverseLabView({ onNotify, onOpenProject }: ReverseLabViewProps) {
  const [items, setItems] = useState<ReverseLabItemView[]>([]);
  const [skills, setSkills] = useState<IndependentSkillView[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string>('');
  // 默认首屏直接看「直接复制生成」，专业底料收进次级页签不打扰小白
  const [detailTab, setDetailTab] = useState<DetailTab>('shots');

  // 新建反推表单
  const [sourceUrl, setSourceUrl] = useState('');
  const [userNotes, setUserNotes] = useState('');
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [analyzing, setAnalyzing] = useState(false);

  // 提示词复制 / 技能沉淀 / 还原
  const [savingSkill, setSavingSkill] = useState(false);
  const [copiedShotId, setCopiedShotId] = useState<string>('');
  const [applyingShots, setApplyingShots] = useState(false);
  const [restoringShots, setRestoringShots] = useState(false);

  // 换题材另建新剧表单
  const [remixProjectName, setRemixProjectName] = useState('');
  const [remixPremise, setRemixPremise] = useState('');
  const [remixTwist, setRemixTwist] = useState('');
  const [remixPunchline, setRemixPunchline] = useState('');
  const [remixSkillMode, setRemixSkillMode] = useState<'independent' | 'default'>('independent');
  const [remixSkillSlug, setRemixSkillSlug] = useState<string>('');
  const [remixAspect, setRemixAspect] = useState<'16:9' | '9:16'>('16:9');
  const [remixing, setRemixing] = useState(false);

  // AI 帮想 3 个引流选题
  const [ideasLoading, setIdeasLoading] = useState(false);
  const [aiIdeas, setAiIdeas] = useState<ReverseRemixIdeaView[]>([]);

  // 爆款反推专属悬浮「AI 改词助手」（非模态可拖拽，改完一键替换到左边！）
  const [advisorOpen, setAdvisorOpen] = useState(false);
  const [advisorPos, setAdvisorPos] = useState<{ x: number; y: number } | null>(null);
  const advisorRef = useRef<HTMLElement | null>(null);
  const advisorScrollRef = useRef<HTMLDivElement | null>(null);
  const [advisorInput, setAdvisorInput] = useState('');
  const [advisorBusy, setAdvisorBusy] = useState(false);
  const [advisorMessages, setAdvisorMessages] = useState<
    { role: 'user' | 'assistant'; text: string; followUps?: string[] }[]
  >([
    {
      role: 'assistant',
      text: '你好！不用管旁边那些专业名词，直接告诉我你想把这条视频改成什么样（比如“剧情对话不变，只换男主的样貌和衣服”或“全部改成 9:16 竖屏”），我改好后你点一下「替换到左边」，就能直接复制去生视频！',
      followUps: [
        '女主衣服对话不变，只把男主换成短发黑夹克帅哥',
        '把全部提示词改成 9:16 竖屏抖音格式',
        '把画风从 3D 动画改成真人电影实拍',
      ],
    },
  ]);
  const [pendingShots, setPendingShots] = useState<ReverseShotPatchView[] | null>(null);
  const [pendingSummary, setPendingSummary] = useState('');
  const [advisorDraftRemix, setAdvisorDraftRemix] = useState<ReverseRemixIdeaView | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiGetReverseLab();
      setItems(res.items || []);
      setSkills(res.independentSkills || []);
      if (res.items?.length && !selectedId) {
        setSelectedId(res.items[0].id);
      }
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '加载爆款反推库失败');
    } finally {
      setLoading(false);
    }
  }, [onNotify, selectedId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeItem = items.find((x) => x.id === selectedId) || items[0] || null;
  const modifiedSet = new Set(activeItem?.aiModifiedShotIds || []);

  useEffect(() => {
    if (!activeItem) return;
    if (activeItem.linkedSkillSlug) {
      setRemixSkillSlug(activeItem.linkedSkillSlug);
      setRemixSkillMode('independent');
    } else if (skills[0]) {
      setRemixSkillSlug(skills[0].slug);
    }
    setRemixAspect(activeItem.probe.width >= activeItem.probe.height ? '16:9' : '9:16');
  }, [activeItem?.id, activeItem?.linkedSkillSlug, skills]);

  useEffect(() => {
    if (advisorOpen && advisorScrollRef.current) {
      advisorScrollRef.current.scrollTop = advisorScrollRef.current.scrollHeight;
    }
  }, [advisorMessages, advisorOpen]);

  function startAdvisorDrag(e: React.MouseEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest('button')) return;
    const rect = advisorRef.current?.getBoundingClientRect();
    if (!rect) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = rect.left;
    const origY = rect.top;
    const onMove = (ev: MouseEvent) => {
      const w = advisorRef.current?.offsetWidth || 420;
      const nx = Math.max(8, Math.min(window.innerWidth - w - 8, origX + (ev.clientX - startX)));
      const ny = Math.max(52, Math.min(window.innerHeight - 120, origY + (ev.clientY - startY)));
      setAdvisorPos({ x: nx, y: ny });
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  async function handleAnalyze() {
    if ((!sourceUrl.trim() && !videoFile) || analyzing) return;
    setAnalyzing(true);
    try {
      const res = await apiAnalyzeReverseVideo({
        sourceUrl: sourceUrl.trim() || undefined,
        userNotes: userNotes.trim() || undefined,
        videoFile,
      });
      setSourceUrl('');
      setUserNotes('');
      setVideoFile(null);
      await loadData();
      setSelectedId(res.item.id);
      setDetailTab('shots');
      onNotify(`已反推完成，直接可复制提示词生成：${res.item.title}`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '反推分析失败');
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleApplyPendingShots() {
    if (!activeItem || !pendingShots || pendingShots.length === 0 || applyingShots) return;
    setApplyingShots(true);
    try {
      const res = await apiApplyReverseShots(activeItem.id, pendingShots);
      setItems((prev) => prev.map((it) => (it.id === res.item.id ? res.item : it)));
      setPendingShots(null);
      setPendingSummary('');
      setDetailTab('shots');
      onNotify(`已将 AI 改好的 ${pendingShots.length} 条提示词替换到左边（青色高亮框可直接复制）`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '替换左侧提示词失败');
    } finally {
      setApplyingShots(false);
    }
  }

  async function handleRestoreOriginalShots() {
    if (!activeItem || restoringShots) return;
    setRestoringShots(true);
    try {
      const res = await apiRestoreReverseShots(activeItem.id);
      setItems((prev) => prev.map((it) => (it.id === res.item.id ? res.item : it)));
      onNotify('已恢复为最初的原版反推提示词');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '恢复原版失败');
    } finally {
      setRestoringShots(false);
    }
  }

  async function handleSaveAsSkill() {
    if (!activeItem || savingSkill) return;
    setSavingSkill(true);
    try {
      const res = await apiSaveIndependentSkill(activeItem.id, {
        title: activeItem.reusableFormula.name,
      });
      await loadData();
      setRemixSkillSlug(res.skill.slug);
      setRemixSkillMode('independent');
      onNotify(`已沉淀为独立专项技能「${res.skill.slug}」（未改动默认技能）`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '保存独立技能失败');
    } finally {
      setSavingSkill(false);
    }
  }

  async function handleDeleteSkill(slug: string) {
    try {
      await apiDeleteIndependentSkill(slug);
      await loadData();
      onNotify(`已删除独立专项技能「${slug}」`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '删除失败');
    }
  }

  async function handleDeleteItem(id: string) {
    try {
      await apiDeleteReverseItem(id);
      if (selectedId === id) setSelectedId('');
      await loadData();
      onNotify('已移除该条反推档案');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '删除失败');
    }
  }

  function applyIdeaToForm(idea: ReverseRemixIdeaView) {
    setRemixProjectName(idea.projectName || '');
    setRemixPremise(idea.newPremise || '');
    setRemixTwist(idea.relationTwist || '');
    setRemixPunchline(idea.punchlineHint || '');
    setDetailTab('remix');
    onNotify(`已一键填入选题《${idea.projectName}》`);
  }

  async function handleGenerateIdeas() {
    if (!activeItem || ideasLoading) return;
    setIdeasLoading(true);
    try {
      const res = await apiReverseAiAssist({ itemId: activeItem.id, mode: 'ideas' });
      setAiIdeas(res.ideas || []);
      onNotify(res.reply || '已生成 3 套引流选题');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : 'AI 生成选题失败');
    } finally {
      setIdeasLoading(false);
    }
  }

  async function sendAdvisorTurn(text: string) {
    const trimmed = text.trim();
    if (!trimmed || !activeItem || advisorBusy) return;
    const nextHist = [...advisorMessages, { role: 'user' as const, text: trimmed }];
    setAdvisorMessages(nextHist);
    setAdvisorInput('');
    setAdvisorBusy(true);
    try {
      const res = await apiReverseAiAssist({
        itemId: activeItem.id,
        mode: 'chat',
        messages: nextHist.map((m) => ({ role: m.role, text: m.text })),
      });
      setAdvisorMessages((prev) => [
        ...prev,
        { role: 'assistant', text: res.reply, followUps: res.followUps },
      ]);
      if (res.updatedShots && res.updatedShots.length > 0) {
        setPendingShots(res.updatedShots);
        setPendingSummary(res.updatedSummary || `已改好 ${res.updatedShots.length} 条提示词`);
      }
      if (res.draftRemix) setAdvisorDraftRemix(res.draftRemix);
    } catch (e) {
      setAdvisorMessages((prev) => [
        ...prev,
        { role: 'assistant', text: e instanceof Error ? e.message : 'AI 暂时无响应，请检查调试通道' },
      ]);
    } finally {
      setAdvisorBusy(false);
    }
  }

  async function handleRemix() {
    if (!activeItem || !remixProjectName.trim() || !remixPremise.trim() || remixing) return;
    setRemixing(true);
    try {
      const res = await apiRemixFromReverse({
        itemId: activeItem.id,
        projectName: remixProjectName.trim(),
        newPremise: remixPremise.trim(),
        relationTwist: remixTwist.trim() || undefined,
        punchlineHint: remixPunchline.trim() || undefined,
        skillMode: remixSkillMode,
        skillSlug: remixSkillMode === 'independent' ? remixSkillSlug || activeItem.linkedSkillSlug : undefined,
        aspectRatio: remixAspect,
      });
      onNotify(
        `已生成新剧《${res.projectName}》（${res.usedSkillMode === 'independent' ? `独立技能 ${res.usedSkillSlug}` : '默认技能'}）`,
      );
      await onOpenProject(res.projectName);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '复用建剧失败');
    } finally {
      setRemixing(false);
    }
  }

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-5 space-y-5">
      {/* 顶栏：极简采集条 */}
      <section className="rounded-2xl spotlight-card p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <Flame className="w-4 h-4 text-amber-400" />
            <h2 className="text-base font-semibold text-zinc-100">爆款反推 · 复制即生成</h2>
            <span className="text-xs text-zinc-400 hidden sm:inline">
              粘贴爆款链接 → 跟右下角 AI 聊天改词 → 一键复制提示词去生视频
            </span>
          </div>
          {activeItem && (
            <button
              type="button"
              onClick={() => setAdvisorOpen(true)}
              className="h-8 px-3 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-200 text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Sparkles className="w-3.5 h-3.5" />
              找 AI 帮我改词
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-center">
          <div className="lg:col-span-6 relative">
            <Link2 className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder="粘贴抖音分享口令或链接（如 https://v.douyin.com/...）"
              className="w-full h-9 rounded-lg pl-8 pr-3 text-xs spotlight-input"
            />
          </div>
          <div className="lg:col-span-2">
            <input
              type="text"
              value={userNotes}
              onChange={(e) => setUserNotes(e.target.value)}
              placeholder="可选：补充台词/想法"
              className="w-full h-9 rounded-lg px-3 text-xs spotlight-input"
            />
          </div>
          <div className="lg:col-span-2">
            <label className="h-9 px-3 rounded-lg border border-zinc-700/80 bg-[#151824] hover:border-zinc-500 text-xs text-zinc-300 flex items-center justify-center gap-1.5 cursor-pointer truncate">
              <Upload className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              <span className="truncate">{videoFile ? videoFile.name : '或传本地 MP4'}</span>
              <input
                type="file"
                accept="video/mp4,video/*"
                className="hidden"
                onChange={(e) => setVideoFile(e.target.files?.[0] || null)}
              />
            </label>
          </div>
          <div className="lg:col-span-2">
            <button
              type="button"
              disabled={analyzing || (!sourceUrl.trim() && !videoFile)}
              onClick={() => void handleAnalyze()}
              className="w-full h-9 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
            >
              {analyzing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
              {analyzing ? '反推生成中…' : '解析并出提示词'}
            </button>
          </div>
        </div>
      </section>

      {/* 主体：精简左栏作品列表 + 右侧直接复制生成区 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <aside className="lg:col-span-3 space-y-3">
          <div className="rounded-2xl spotlight-card p-3.5 space-y-2.5">
            <div className="text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5">
              <Film className="w-3.5 h-3.5 text-amber-400" />
              已反推作品（{items.length}）
            </div>
            {loading ? (
              <div className="py-6 flex items-center justify-center gap-2 text-xs text-zinc-500">
                <Loader2 className="w-4 h-4 animate-spin" />
                加载中…
              </div>
            ) : (
              <div className="space-y-2">
                {items.map((it) => {
                  const active = activeItem?.id === it.id;
                  return (
                    <div
                      key={it.id}
                      onClick={() => setSelectedId(it.id)}
                      className={`p-3 rounded-xl border cursor-pointer transition-all space-y-1 ${
                        active
                          ? 'border-amber-400/60 bg-amber-500/10'
                          : 'border-zinc-800/90 bg-[#12141E]/70 hover:border-zinc-700'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-xs font-semibold text-zinc-100 line-clamp-2">{it.title}</div>
                        {items.length > 1 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteItem(it.id);
                            }}
                            className="text-zinc-500 hover:text-rose-400 shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="text-[11px] text-zinc-400">
                        {it.author} · {it.probe.duration}s · {it.shots.length} 段
                      </div>
                      {(it.aiModifiedShotIds?.length || 0) > 0 && (
                        <span className="inline-block px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-400/40 text-[10px] text-cyan-200">
                          AI 已按你的要求改过 {it.aiModifiedShotIds?.length} 段
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </aside>

        {/* 右侧主区 */}
        <section className="lg:col-span-9 space-y-4">
          {!activeItem ? (
            <div className="rounded-2xl spotlight-card p-12 text-center text-xs text-zinc-500">
              请在左侧选择一条作品
            </div>
          ) : (
            <div className="rounded-2xl spotlight-card overflow-hidden">
              {/* 简洁顶部标签：默认首屏就是「直接复制生成」 */}
              <div className="px-4 py-3 border-b border-zinc-800/90 flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setDetailTab('shots')}
                    className={`h-8 px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                      detailTab === 'shots'
                        ? 'bg-amber-500 text-zinc-950'
                        : 'text-zinc-300 hover:text-zinc-100 hover:bg-zinc-900/60'
                    }`}
                  >
                    <Clapperboard className="w-3.5 h-3.5" />
                    直接复制生成（{activeItem.shots.length} 段）
                  </button>
                  <button
                    type="button"
                    onClick={() => setDetailTab('remix')}
                    className={`h-8 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                      detailTab === 'remix'
                        ? 'bg-cyan-500/20 border border-cyan-400/50 text-cyan-100'
                        : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900/60'
                    }`}
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    换新题材建剧
                  </button>
                  <button
                    type="button"
                    onClick={() => setDetailTab('pro')}
                    className={`h-8 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                      detailTab === 'pro'
                        ? 'bg-zinc-800 border border-zinc-600 text-zinc-100'
                        : 'text-zinc-500 hover:text-zinc-200 hover:bg-zinc-900/60'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    专业底料（AI 参考）
                  </button>
                </div>

                {(activeItem.aiModifiedShotIds?.length || 0) > 0 && (
                  <button
                    type="button"
                    disabled={restoringShots}
                    onClick={() => void handleRestoreOriginalShots()}
                    className="h-7 px-2.5 rounded-md border border-zinc-700 text-[11px] text-zinc-300 hover:text-rose-200 hover:border-rose-500/40 inline-flex items-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" />
                    恢复原版提示词
                  </button>
                )}
              </div>

              {/* 页签 1（默认首屏）：小白懒人直出提示词卡 */}
              {detailTab === 'shots' && (
                <div className="p-4 sm:p-5 space-y-4">
                  {/* 一句话说清怎么生成、怎么拼 */}
                  {activeItem.productionPlan && (
                    <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.07] p-3.5 flex items-start justify-between gap-3 flex-wrap">
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="text-xs font-semibold text-amber-200">
                          怎么生成最省事：{activeItem.productionPlan.strategyTitle}
                        </div>
                        <div className="text-[11px] text-zinc-300 leading-relaxed">
                          按顺序把下面 {activeItem.productionPlan.totalAiClips} 条提示词复制去生视频（统一选{' '}
                          <span className="font-mono text-amber-200">{activeItem.productionPlan.targetFormat}</span>
                          ），生完拖进剪映按顺序拼起来就行。想换主角长相/衣服/画幅？点右下角找 AI 直接改！
                        </div>
                      </div>
                    </div>
                  )}

                  {/* 每条可直接复制的卡片 */}
                  <div className="space-y-3">
                    {activeItem.shots.map((s, idx) => {
                      const copyText = s.copyReadyPrompt || s.videoPrompt;
                      const isBlackCard = s.generationMode === 'editor_title_card';
                      const isModified = modifiedSet.has(s.clipId || s.shotId);
                      return (
                        <div
                          key={s.clipId || s.shotId || idx}
                          className={`rounded-xl border p-4 space-y-2.5 transition-all ${
                            isModified
                              ? 'border-cyan-400/75 bg-cyan-500/[0.09] ring-1 ring-cyan-400/30'
                              : isBlackCard
                                ? 'border-zinc-700/70 bg-zinc-900/50'
                                : 'border-zinc-800/90 bg-[#10121B]/85'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-2 flex-wrap text-xs">
                              <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-mono font-semibold">
                                {s.shotId}
                              </span>
                              {s.generationModeLabel && (
                                <span
                                  className={`px-2 py-0.5 rounded text-[11px] font-medium border ${
                                    isBlackCard
                                      ? 'border-zinc-600 bg-zinc-800 text-zinc-300'
                                      : 'border-emerald-400/45 bg-emerald-500/15 text-emerald-200'
                                  }`}
                                >
                                  {s.generationModeLabel}
                                </span>
                              )}
                              {s.aspectRatio && (
                                <span className="px-2 py-0.5 rounded bg-zinc-800 text-zinc-100 font-mono text-[11px]">
                                  比例 {s.aspectRatio}
                                </span>
                              )}
                              {s.formatSpec && (
                                <span className="text-[11px] text-zinc-400 font-mono">{s.formatSpec}</span>
                              )}
                              {isModified && (
                                <span className="px-2 py-0.5 rounded border border-cyan-400/60 bg-cyan-500/20 text-[10px] font-semibold text-cyan-100">
                                  ✨ AI 已按你要求改好
                                </span>
                              )}
                            </div>

                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard.writeText(copyText);
                                setCopiedShotId(s.shotId);
                                setTimeout(() => setCopiedShotId(''), 1500);
                              }}
                              className="h-8 px-3.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
                            >
                              {copiedShotId === s.shotId ? (
                                <Check className="w-3.5 h-3.5" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                              {copiedShotId === s.shotId ? '已复制，去粘贴生成' : '一键复制去生成'}
                            </button>
                          </div>

                          <div className="text-xs text-amber-100/90">对话/字幕：{s.dialogue}</div>
                          {s.editUsageNote && (
                            <div className="text-[11px] text-cyan-200/90">✂️ {s.editUsageNote}</div>
                          )}

                          <div className="rounded-lg bg-[#090B11] border border-zinc-800/80 p-3 text-xs text-zinc-100 leading-relaxed whitespace-pre-wrap select-text">
                            {copyText}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 页签 2：换新题材另建一部新剧 */}
              {detailTab === 'remix' && (
                <div className="p-5 space-y-4">
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="text-xs font-semibold text-amber-200 inline-flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                        想换个全新故事拍？点一下让 AI 给你出 3 个抖音引流点子
                      </div>
                      <button
                        type="button"
                        disabled={ideasLoading}
                        onClick={() => void handleGenerateIdeas()}
                        className="h-7 px-3 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        {ideasLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
                        {ideasLoading ? 'AI 构思中…' : 'AI 帮我想 3 个点子'}
                      </button>
                    </div>
                    {aiIdeas.length > 0 && (
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                        {aiIdeas.map((idea, idx) => (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => applyIdeaToForm(idea)}
                            className="text-left rounded-lg border border-amber-500/25 bg-[#10121B]/90 hover:border-amber-400/70 p-3 space-y-1.5 transition-colors"
                          >
                            <div className="text-xs font-semibold text-amber-200 line-clamp-1">{idea.projectName}</div>
                            <div className="text-[11px] text-zinc-300 line-clamp-2">{idea.newPremise}</div>
                            <div className="text-[10px] text-cyan-300/90 line-clamp-1">金句：{idea.punchlineHint}</div>
                            <div className="text-[10px] text-zinc-500 pt-0.5">点击填入 →</div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl border border-cyan-500/30 bg-cyan-500/[0.07] p-3.5 space-y-2">
                    <div className="text-xs font-semibold text-cyan-100">使用哪套技能生成（可做 A/B 对比，不污染默认技能）</div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setRemixSkillMode('independent')}
                        className={`h-8 px-3 rounded-lg text-xs font-medium border ${
                          remixSkillMode === 'independent'
                            ? 'border-cyan-400 bg-cyan-500/25 text-cyan-50'
                            : 'border-zinc-700 bg-zinc-900/60 text-zinc-400'
                        }`}
                      >
                        用本爆款独立技能
                      </button>
                      <button
                        type="button"
                        onClick={() => setRemixSkillMode('default')}
                        className={`h-8 px-3 rounded-lg text-xs font-medium border ${
                          remixSkillMode === 'default'
                            ? 'border-amber-400 bg-amber-500/25 text-amber-50'
                            : 'border-zinc-700 bg-zinc-900/60 text-zinc-400'
                        }`}
                      >
                        只用默认核心技能
                      </button>
                      {remixSkillMode === 'independent' && skills.length > 0 && (
                        <select
                          value={remixSkillSlug}
                          onChange={(e) => setRemixSkillSlug(e.target.value)}
                          className="h-8 rounded-lg px-2.5 text-xs spotlight-input"
                        >
                          {skills.map((s) => (
                            <option key={s.slug} value={s.slug}>
                              {s.title}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <input
                      type="text"
                      value={remixProjectName}
                      onChange={(e) => setRemixProjectName(e.target.value)}
                      placeholder="新剧名，如：深夜急诊室的挂号单"
                      className="w-full h-9 rounded-lg px-3 text-xs spotlight-input"
                    />
                    <div className="flex items-center gap-2">
                      {(['16:9', '9:16'] as const).map((ar) => (
                        <button
                          key={ar}
                          type="button"
                          onClick={() => setRemixAspect(ar)}
                          className={`flex-1 h-9 rounded-lg border text-xs font-medium ${
                            remixAspect === ar
                              ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                              : 'border-zinc-700 bg-zinc-900/60 text-zinc-400'
                          }`}
                        >
                          {ar === '16:9' ? '16:9 横屏' : '9:16 竖屏'}
                        </button>
                      ))}
                    </div>
                  </div>

                  <textarea
                    rows={3}
                    value={remixPremise}
                    onChange={(e) => setRemixPremise(e.target.value)}
                    placeholder="简单描述你的新故事和人物关系…"
                    className="w-full rounded-lg px-3 py-2 text-xs spotlight-input"
                  />

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <input
                      type="text"
                      value={remixTwist}
                      onChange={(e) => setRemixTwist(e.target.value)}
                      placeholder="可选：回忆小物件（如创可贴铁盒）"
                      className="w-full h-9 rounded-lg px-3 text-xs spotlight-input"
                    />
                    <input
                      type="text"
                      value={remixPunchline}
                      onChange={(e) => setRemixPunchline(e.target.value)}
                      placeholder="可选：结尾破防金句"
                      className="w-full h-9 rounded-lg px-3 text-xs spotlight-input"
                    />
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={remixing || !remixProjectName.trim() || !remixPremise.trim()}
                      onClick={() => void handleRemix()}
                      className="h-9 px-4 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      {remixing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowRight className="w-3.5 h-3.5" />}
                      {remixing ? '建剧中…' : '一键建剧并进工作台'}
                    </button>
                  </div>
                </div>
              )}

              {/* 页签 3（收纳给 AI 看的专业底料）：24 格画片、九大维度、公式、独立技能池 */}
              {detailTab === 'pro' && (
                <div className="p-5 space-y-5">
                  <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 px-3.5 py-2.5 text-xs text-zinc-400">
                    这一页是后台喂给 AI 看的专业拆解底料（24 格画片、九维拆解、独立技能），你平时不用看，直接去「直接复制生成」让 AI 帮你改词即可。
                  </div>

                  {activeItem.contactSheetRel && (
                    <div className="rounded-xl overflow-hidden border border-zinc-800 bg-black/50">
                      <img
                        src={`/api/reverse-lab/media/${activeItem.contactSheetRel}`}
                        alt={`${activeItem.title} 抽帧总览`}
                        className="w-full h-auto block"
                      />
                    </div>
                  )}

                  {/* 独立专项技能管理 */}
                  <div className="rounded-xl border border-cyan-500/25 bg-cyan-500/[0.05] p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="text-xs font-semibold text-cyan-100 inline-flex items-center gap-1.5">
                        <Puzzle className="w-3.5 h-3.5 text-cyan-300" />
                        独立专项技能池（不膨胀默认核心技能）
                      </div>
                      <button
                        type="button"
                        disabled={savingSkill}
                        onClick={() => void handleSaveAsSkill()}
                        className="h-7 px-3 rounded-md border border-cyan-400/50 bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-100 text-xs font-medium inline-flex items-center gap-1"
                      >
                        {savingSkill ? <Loader2 className="w-3 h-3 animate-spin" /> : <BookmarkPlus className="w-3 h-3" />}
                        {activeItem.linkedSkillSlug ? '更新独立技能' : '存为独立新技能'}
                      </button>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      {skills.map((sk) => (
                        <div
                          key={sk.slug}
                          className="rounded-lg border border-cyan-500/20 bg-[#10121B]/80 p-2.5 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-cyan-100 truncate">{sk.title}</div>
                            <div className="font-mono text-[10px] text-zinc-400 truncate">{sk.slug}</div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleDeleteSkill(sk.slug)}
                            className="text-zinc-500 hover:text-rose-400 shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* 九大维度表 */}
                  <div className="overflow-x-auto rounded-xl border border-zinc-800">
                    <table className="w-full text-xs text-left border-collapse">
                      <thead>
                        <tr className="border-b border-zinc-800 bg-zinc-900/60 text-zinc-400">
                          <th className="py-2.5 px-3 w-28 font-medium">维度</th>
                          <th className="py-2.5 px-3 font-medium">提取内容</th>
                          <th className="py-2.5 px-3 w-56 font-medium">制作意图</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-800/70">
                        {activeItem.dimensions.map((d, i) => (
                          <tr key={i} className="align-top">
                            <td className="py-2.5 px-3 font-semibold text-amber-300 whitespace-nowrap">{d.dimension}</td>
                            <td className="py-2.5 px-3 text-zinc-200 leading-relaxed">{d.extracted}</td>
                            <td className="py-2.5 px-3 text-zinc-400 leading-relaxed">{d.directorIntent}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* 右下角悬浮「AI 改词助手」（直接修改左侧 Clip 提示词，一键替换后即可复制去生成） */}
      {activeItem &&
        createPortal(
          !advisorOpen ? (
            <button
              type="button"
              onClick={() => setAdvisorOpen(true)}
              className="fixed bottom-6 right-6 z-40 h-11 pl-3.5 pr-4 inline-flex items-center gap-2.5 rounded-full bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold shadow-[0_14px_34px_rgba(245,158,11,0.34)] transition-all hover:scale-[1.03]"
            >
              <Sparkles className="w-4 h-4 shrink-0" />
              <span className="flex flex-col items-start leading-tight text-left">
                <span className="text-[11px] font-bold">AI 改词助手</span>
                <span className="text-[10px] opacity-80 font-medium">聊天直接改左边提示词</span>
              </span>
            </button>
          ) : (
            <aside
              ref={advisorRef}
              data-overlay-panel
              data-no-ai-select="true"
              style={advisorPos ? { left: `${advisorPos.x}px`, top: `${advisorPos.y}px` } : { right: '20px', bottom: '20px' }}
              className="fixed w-[min(420px,calc(100vw-24px))] h-[min(70vh,620px)] rounded-2xl border border-zinc-700/80 shadow-[0_24px_72px_rgba(0,0,0,0.78)] flex flex-col overflow-hidden"
            >
              <div
                onMouseDown={startAdvisorDrag}
                title="按住拖动位置"
                className="px-4 py-3 border-b border-zinc-800 bg-[#11131C]/90 flex items-center justify-between gap-2 select-none cursor-grab active:cursor-grabbing"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <GripHorizontal className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                  <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-zinc-100 truncate">AI 改词助手（改完直接替到左边）</div>
                    <div className="text-[10px] text-zinc-400 truncate">当前作品：{activeItem.title}</div>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setAdvisorMessages([
                        {
                          role: 'assistant',
                          text: '已重置。直接说你想怎么改（换样貌服装 / 改 9:16 竖屏 / 换实拍风格），我改完你一键替到左边就能复制！',
                          followUps: [
                            '女主衣服对话不变，只把男主换成短发黑夹克帅哥',
                            '把全部提示词改成 9:16 竖屏抖音格式',
                            '把画风从 3D 动画改成真人电影实拍',
                          ],
                        },
                      ]);
                      setPendingShots(null);
                      setPendingSummary('');
                      setAdvisorDraftRemix(null);
                    }}
                    title="重置对话"
                    className="h-7 w-7 inline-flex items-center justify-center rounded border border-zinc-800 text-zinc-400 hover:text-zinc-100"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setAdvisorOpen(false)}
                    className="h-7 px-2 inline-flex items-center gap-1 rounded border border-zinc-800 text-[11px] text-zinc-400 hover:text-zinc-100"
                  >
                    收起
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div ref={advisorScrollRef} className="flex-1 min-h-[180px] overflow-y-auto p-3.5 space-y-3">
                {advisorMessages.map((m, idx) => (
                  <div key={idx} className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'} gap-1.5`}>
                    <div
                      className={`max-w-[92%] rounded-xl px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap ${
                        m.role === 'user'
                          ? 'bg-amber-500/15 border border-amber-500/40 text-amber-50'
                          : 'bg-[#171925] border border-zinc-800 text-zinc-200'
                      }`}
                    >
                      {m.text}
                    </div>
                    {m.role === 'assistant' && m.followUps && m.followUps.length > 0 && idx === advisorMessages.length - 1 && !advisorBusy && (
                      <div className="flex flex-wrap gap-1.5">
                        {m.followUps.map((chip) => (
                          <button
                            key={chip}
                            type="button"
                            onClick={() => void sendAdvisorTurn(chip)}
                            className="px-2.5 py-1 rounded-full border border-zinc-700/80 bg-[#12141E] hover:border-amber-500/60 hover:text-amber-300 text-[11px] text-zinc-300 text-left"
                          >
                            {chip}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
                {advisorBusy && (
                  <div className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-[#171925] border border-zinc-800 text-xs text-zinc-400">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
                    AI 正在按你的要求重写左侧提示词…
                  </div>
                )}
              </div>

              {/* AI 改好的提示词：一键替换到左边！ */}
              {pendingShots && pendingShots.length > 0 && (
                <div className="shrink-0 px-3.5 py-2.5 border-t border-cyan-400/35 bg-cyan-500/[0.12] flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-cyan-100 truncate">
                      ✨ {pendingSummary || `已改好 ${pendingShots.length} 条提示词`}
                    </div>
                    <div className="text-[10px] text-cyan-200/80 truncate">
                      涉及：{pendingShots.map((s) => s.clipId || s.shotId).join('、')}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={applyingShots}
                    onClick={() => void handleApplyPendingShots()}
                    className="h-8 px-3 rounded-lg bg-cyan-400 hover:bg-cyan-300 disabled:opacity-50 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    {applyingShots ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                    一键替换到左边
                  </button>
                </div>
              )}

              {advisorDraftRemix && !pendingShots && (
                <div className="shrink-0 px-3.5 py-2 border-t border-amber-500/25 bg-amber-500/[0.08] flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold text-amber-200 truncate">
                      新剧点子：《{advisorDraftRemix.projectName}》
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => applyIdeaToForm(advisorDraftRemix)}
                    className="h-7 px-2.5 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 text-[11px] font-semibold whitespace-nowrap shrink-0"
                  >
                    填入建剧表单
                  </button>
                </div>
              )}

              <div className="shrink-0 p-3 border-t border-zinc-800 bg-[#0D0E14] flex items-center gap-2">
                <input
                  value={advisorInput}
                  onChange={(e) => setAdvisorInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void sendAdvisorTurn(advisorInput);
                    }
                  }}
                  placeholder="直接说怎么改，如：只改男主衣服和长相，其他不变…"
                  className="flex-1 min-w-0 h-9 rounded-md px-3 text-xs spotlight-input"
                />
                <button
                  type="button"
                  disabled={!advisorInput.trim() || advisorBusy}
                  onClick={() => void sendAdvisorTurn(advisorInput)}
                  className="h-9 px-3 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1 shrink-0"
                >
                  <Send className="w-3.5 h-3.5" />
                  发送
                </button>
              </div>
            </aside>
          ),
          document.body,
        )}
    </div>
  );
}
