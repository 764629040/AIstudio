import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Copy,
  Download,
  FileText,
  Film,
  FolderInput,
  FolderOpen,
  History,
  Image as ImageIcon,
  Layers,
  Lightbulb,
  Loader2,
  Lock,
  MapPin,
  Package,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Star,
  Table2,
  Users,
  Video,
  Wand2,
  X,
} from 'lucide-react';
import {
  GuidedApiError,
  apiAdoptAssetVersion,
  apiEnqueueAssetTasks,
  apiGet,
  apiGetGuidedState,
  apiGuidedConfirmScript,
  apiGuidedExtractAssets,
  apiGuidedIdea,
  apiGuidedPreferStory,
  apiGuidedRefineStories,
  apiGuidedReviseScript,
  apiGuidedSelectStory,
  apiPost,
  apiRetryAssetTasks,
  exportProjectUrl,
  mediaUrl,
  type AssetGenerationTaskView,
  type AssetTaskSummaryView,
  type AssetTaskType,
  type GuidedCharacterItemView,
  type GuidedChatMessageView,
  type GuidedDiscoveredAssetGroupView,
  type GuidedLintReportView,
  type GuidedMediaFileView,
  type GuidedPropItemView,
  type GuidedSceneItemView,
  type GuidedScriptConfirmStatus,
  type GuidedSessionStateView,
  type GuidedStageId,
  type GuidedStarAdoptionView,
  type GuidedStateResponse,
  type GuidedStoryDirectionView,
} from '../api.ts';
import AssetTaskQueuePanel, { taskStatusLabel } from './AssetTaskQueuePanel.tsx';
import Stage5ProductionWorkspace from './Stage5ProductionWorkspace.tsx';
import MarkdownRenderer from './MarkdownRenderer.tsx';
import type { ProjectSummary } from '../types.ts';

interface GuidedDirectorViewProps {
  projects: ProjectSummary[];
  activeProject: string;
  onSelectProject: (name: string) => void;
  onProjectCreated: (name: string) => Promise<void>;
  onSwitchToWorkbench: (stepId?: string) => void;
  onNotify: (msg: string) => void;
}

interface StageMeta {
  id: GuidedStageId;
  index: number;
  label: string;
  shortDesc: string;
  icon: typeof Lightbulb;
}

const FIVE_STAGES: StageMeta[] = [
  { id: 'idea', index: 1, label: '聊想法', shortDesc: '说清想拍什么短剧', icon: Lightbulb },
  { id: 'story', index: 2, label: '选故事', shortDesc: '对比讨论并确定方向', icon: BookOpen },
  { id: 'script', index: 3, label: '看剧本', shortDesc: '修改并确认第 1 集', icon: FileText },
  { id: 'character', index: 4, label: '定角色', shortDesc: '角色/场景/道具批量生图', icon: Users },
  { id: 'shooting', index: 5, label: '准备拍摄', shortDesc: '分镜、提示词包与成片', icon: Clapperboard },
];

const EXAMPLE_IDEAS = [
  '我想制作一部搞笑的云南土匪题材短剧，主角是一个胆小怕事、但特别会耍小聪明的人。',
  '我想拍一部都市反转微电影：被辞退的程序员回老家摆摊卖炒饭，结果前老板深夜来买饭求他回去。',
  '我想做一个温馨又带点反转的亲情短剧：总是嫌女儿烦的退休老爸，偷偷学拍短视频只为记住她爱吃的菜。',
];

type DisplayStageStatus = '未开始' | '进行中' | '等待确认' | '待重新确认' | '已完成';

/** 与后端一致的明确剧本确认意图判定：仅匹配明确肯定句，严格排除含修改/转折词的句子 */
function isExplicitScriptConfirmIntent(raw: string): boolean {
  const text = String(raw || '').trim();
  if (!text || text.length > 40) return false;
  const reviseGuard =
    /但是|不过|再改|修改|调整|换成|增加|删掉|加上|不够|差点|太|有点|能不能|可以再|帮我改|重写|加强|突出|多一点|少一点|觉得还|有问题|\?|？/;
  if (reviseGuard.test(text)) return false;
  const confirmPattern =
    /^(剧本)?(可以了|没问题了?|挺好的?|就这版吧?|定稿了?|确认(这个版本|剧本|通过|完成)?|我确认(这个版本|这版|剧本)?|通过了?|可以进入下一步了?|进入下一步吧?|进入定角色吧?|开始定角色吧?|好，?可以了|行，?就这样吧?)[！!。.~～]*$/;
  return confirmPattern.test(text);
}

function getScriptConfirmLabel(status: GuidedScriptConfirmStatus | undefined): {
  label: string;
  tone: string;
} {
  switch (status) {
    case 'confirmed':
      return {
        label: '已确认',
        tone: 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200',
      };
    case 'needs_reconfirm':
      return {
        label: '修改后待重新确认',
        tone: 'bg-amber-500/25 border-amber-400/60 text-amber-200',
      };
    case 'pending_confirm':
      return {
        label: '等待用户确认',
        tone: 'bg-amber-500/20 border-amber-400/50 text-amber-200',
      };
    default:
      return {
        label: '正在创作',
        tone: 'bg-cyan-500/15 border-cyan-400/45 text-cyan-200',
      };
  }
}

function getDisplayStageStatus(
  stageId: GuidedStageId,
  guided: GuidedSessionStateView | null,
  artifacts: GuidedStateResponse['artifacts'] | null,
  isNewDraft: boolean,
): DisplayStageStatus {
  if (isNewDraft || !guided) {
    return stageId === 'idea' ? '进行中' : '未开始';
  }
  if (stageId === 'idea') {
    if (guided.stageStatus.idea === 'done') return '已完成';
    if (guided.pitchRel) return '进行中';
    return '未开始';
  }
  if (stageId === 'story') {
    if (guided.confirmedStoryId || guided.selectedStoryId || guided.stageStatus.story === 'done') return '已完成';
    if (guided.storyDirections.length > 0) return '等待确认';
    return '未开始';
  }
  if (stageId === 'script') {
    if (!guided.scriptRel) return '未开始';
    const st = guided.scriptConfirmation?.status;
    if (st === 'confirmed') return '已完成';
    if (st === 'needs_reconfirm') return '待重新确认';
    return '等待确认';
  }
  if (stageId === 'character') {
    const imgTotal = (artifacts?.characterImageCount ?? 0) + (artifacts?.sceneImageCount ?? 0);
    if (imgTotal > 0 || guided.extractedAssets) return '进行中';
    return '未开始';
  }
  if (stageId === 'shooting') {
    const hasShooting =
      (artifacts?.storyboardFileCount ?? 0) > 0 ||
      (artifacts?.shootingAssets?.keyframeImages?.length ?? 0) > 0 ||
      (artifacts?.shootingAssets?.videoClips?.length ?? 0) > 0 ||
      (artifacts?.shootingAssets?.finalClips?.length ?? 0) > 0;
    return hasShooting ? '进行中' : '未开始';
  }
  return '未开始';
}

function statusBadgeStyle(status: DisplayStageStatus): string {
  switch (status) {
    case '已完成':
      return 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300';
    case '等待确认':
    case '待重新确认':
      return 'bg-amber-500/20 border-amber-400/50 text-amber-200';
    case '进行中':
      return 'bg-cyan-500/15 border-cyan-400/45 text-cyan-200';
    default:
      return 'bg-zinc-900/70 border-zinc-800 text-zinc-500';
  }
}

function extractSimplePitchPairs(pitchMd: string): { key: string; value: string }[] {
  const wanted = ['暂定片名', '题材组合', '组合逻辑（一句）', '基调', '集数 × 单集时长', '画幅 / 平台', '视觉风格'];
  const map = new Map<string, string>();
  for (const line of (pitchMd || '').split(/\r?\n/)) {
    const m = line.match(/^\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|(?:\s*([^|]*?)\s*\|)?$/);
    if (!m) continue;
    const c1 = m[1].trim();
    const c2 = m[2].trim();
    const c3 = m[3]?.trim();
    if (wanted.includes(c1) && c2) map.set(c1, c2);
    if (c3 !== undefined && wanted.includes(c2) && c3) map.set(c2, c3);
  }
  return wanted.filter((k) => map.has(k)).map((k) => ({ key: k, value: map.get(k) || '' }));
}

function matchAssetImages(
  images: GuidedMediaFileView[],
  assetId: string,
  assetName: string,
): GuidedMediaFileView[] {
  const idLower = assetId.trim().toLowerCase();
  const nameLower = assetName.trim().toLowerCase();
  return images.filter((img) => {
    const n = img.name.toLowerCase();
    return (idLower && n.includes(idLower)) || (nameLower && nameLower.length >= 2 && n.includes(nameLower));
  });
}

/** P1-2：优先读取项目共享 .pipeline/state.json 的 stars 选定定稿图，而非默认最新图 */
function resolveAdoptedAssetImage(
  assetId: string,
  images: GuidedMediaFileView[],
  stars: Record<string, GuidedStarAdoptionView> | undefined,
): {
  adoptedImg: GuidedMediaFileView | null;
  starGroupKey: string;
} {
  const starEntries = Object.entries(stars || {});
  const relSet = new Set(images.map((x) => x.rel));
  const matched =
    starEntries.find(([, s]) => s?.rel && relSet.has(s.rel)) ||
    starEntries.find(([k]) => k.toUpperCase().startsWith(`${assetId.toUpperCase()}_`) || k.toUpperCase() === assetId.toUpperCase());
  const adoptedRel = matched?.[1]?.rel && relSet.has(matched[1].rel) ? matched[1].rel : null;
  const adoptedImg = adoptedRel ? images.find((x) => x.rel === adoptedRel) || null : null;
  const defaultKey = images[0]
    ? images[0].name.replace(/_v\d+.*$/i, '').replace(/\.[^.]+$/, '')
    : assetId;
  return {
    adoptedImg,
    starGroupKey: matched?.[0] || defaultKey,
  };
}

interface ParsedShotCard {
  id: string;
  title: string;
  shotScale: string;
  cameraMove: string;
  visual: string;
  dialogue: string;
  duration: string;
  prompt: string;
  missingFields: string[];
}

function parseSimpleShotsFromRaw(raw: string): ParsedShotCard[] {
  if (!raw.trim()) return [];
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const buildCards = (headers: string[], rows: string[][]): ParsedShotCard[] => {
    const findIdx = (re: RegExp) => headers.findIndex((h) => re.test(h));
    const idIdx = findIdx(/镜号|编号|shot|id/i);
    const scaleIdx = findIdx(/景别|scale/i);
    const camIdx = findIdx(/运镜|机位|camera/i);
    const visualIdx = findIdx(/画面|内容|动作|描述|visual/i);
    const dlgIdx = findIdx(/台词|对白|旁白|声音|dialogue/i);
    const durIdx = findIdx(/时长|秒|duration/i);
    const promptIdx = findIdx(/提示词|prompt/i);

    const out: ParsedShotCard[] = [];
    for (const cells of rows) {
      if (cells.every((c) => !c || /^[-:]+$/.test(c))) continue;
      const id = (idIdx >= 0 ? cells[idIdx] : '') || `SH${String(out.length + 1).padStart(2, '0')}`;
      const shotScale = scaleIdx >= 0 ? cells[scaleIdx] || '' : '';
      const cameraMove = camIdx >= 0 ? cells[camIdx] || '' : '';
      const visual = visualIdx >= 0 ? cells[visualIdx] || '' : cells[1] || '';
      const dialogue = dlgIdx >= 0 ? cells[dlgIdx] || '' : '';
      const duration = durIdx >= 0 ? cells[durIdx] || '' : '';
      const prompt = promptIdx >= 0 ? cells[promptIdx] || '' : visual;
      const missingFields: string[] = [];
      if (!visual.trim()) missingFields.push('画面内容描述');
      out.push({
        id,
        title: `镜头 ${id}`,
        shotScale,
        cameraMove,
        visual,
        dialogue,
        duration,
        prompt,
        missingFields,
      });
    }
    return out;
  };

  // Markdown table
  const tableLines = lines.filter((l) => l.startsWith('|') && l.endsWith('|'));
  if (tableLines.length >= 3) {
    const splitRow = (row: string) =>
      row
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim());
    return buildCards(
      splitRow(tableLines[0]),
      tableLines.slice(2).map(splitRow),
    );
  }

  // CSV fallback
  if (lines.length >= 2 && lines[0].includes(',')) {
    const splitCsv = (row: string) => row.split(',').map((c) => c.replace(/^"|"$/g, '').trim());
    return buildCards(splitCsv(lines[0]), lines.slice(1).map(splitCsv));
  }

  return [];
}

export default function GuidedDirectorView({
  projects,
  activeProject,
  onSelectProject,
  onProjectCreated,
  onSwitchToWorkbench,
  onNotify,
}: GuidedDirectorViewProps) {
  const [creatingNew, setCreatingNew] = useState<boolean>(() => !activeProject);
  const [viewStage, setViewStage] = useState<GuidedStageId>('idea');
  const [loadingState, setLoadingState] = useState(false);
  const [stateData, setStateData] = useState<GuidedStateResponse | null>(null);

  // 稳定 requestId（建剧 + 确认故事方向均保留幂等保护）
  const [pendingRequestId, setPendingRequestId] = useState<string>('');
  const [confirmStoryReqId, setConfirmStoryReqId] = useState<string>('');
  const [aspectRatio, setAspectRatio] = useState<'9:16' | '16:9'>('9:16');
  const [localMessages, setLocalMessages] = useState<GuidedChatMessageView[]>([
    {
      role: 'assistant',
      text: '你好，今天想创作一部什么样的短剧？直接告诉我你的想法。',
      stage: 'idea',
      at: new Date().toISOString(),
    },
  ]);

  // 阶段 2：倾向主方案（只表示倾向，绝不锁定，不自动触发剧本生成）+ P0-2 更换方向二次确认
  const [preferredStoryId, setPreferredStoryId] = useState<string | null>(null);
  const [storyExtraNote, setStoryExtraNote] = useState<string>('');
  const [confirmNewSkeletonOpen, setConfirmNewSkeletonOpen] = useState<boolean>(false);
  // P0-1：第 4/5 阶段在总导演对话窗内独立回复（绝不错误路由到改剧本）
  const [stageChatReplies, setStageChatReplies] = useState<GuidedChatMessageView[]>([]);
  // P1-2：设为最终选用（定稿）执行态
  const [adoptingRel, setAdoptingRel] = useState<string>('');

  // 右侧总导演对话与执行态
  const [chatInput, setChatInput] = useState('');
  const [busyText, setBusyText] = useState<string>('');
  const [errorBanner, setErrorBanner] = useState<{
    message: string;
    blockedByLint?: boolean;
    lint?: GuidedLintReportView;
  } | null>(null);
  const [lastFailedAction, setLastFailedAction] = useState<(() => Promise<void>) | null>(null);

  // 阶段 3：剧本视图与历史版本查看
  const [scriptSubTab, setScriptSubTab] = useState<'script' | 'skeleton'>('script');
  const [viewingHistoryRel, setViewingHistoryRel] = useState<string>('');
  const [historyFileContent, setHistoryFileContent] = useState<string>('');
  const [loadingHistoryFile, setLoadingHistoryFile] = useState(false);
  const [showFullPitch, setShowFullPitch] = useState(false);

  // 阶段 4：由服务端持久化队列驱动的资产任务状态（脱离组件生命周期，切页/刷新均同步）
  const [extractingAssets, setExtractingAssets] = useState(false);
  const [enqueuingTasks, setEnqueuingTasks] = useState(false);
  const [assetTasks, setAssetTasks] = useState<AssetGenerationTaskView[]>([]);
  const [, setAssetTaskSummary] = useState<AssetTaskSummaryView | null>(null);
  const [inspectAsset, setInspectAsset] = useState<
    | { type: 'character'; item: GuidedCharacterItemView }
    | { type: 'scene'; item: GuidedSceneItemView }
    | { type: 'prop'; item: GuidedPropItemView }
    | { type: 'discovered'; group: GuidedDiscoveredAssetGroupView }
    | null
  >(null);

  // 第 5 阶段「准备拍摄」内部独立工作区切换（分镜生产 / 完整提示词包 / 成片工作区，绝不混在同一屏）
  const [shootingWorkspace, setShootingWorkspace] = useState<'storyboard' | 'prompt_pack' | 'final_cut'>('storyboard');
  const [clipOrder, setClipOrder] = useState<string[]>([]);
  const [playingClipIndex, setPlayingClipIndex] = useState<number>(0);
  const [autoPlayRoughCut, setAutoPlayRoughCut] = useState<boolean>(false);
  const [shotOrderIds, setShotOrderIds] = useState<string[]>([]);
  const [advancedTableOpen, setAdvancedTableOpen] = useState<boolean>(false);
  const [copiedShotId, setCopiedShotId] = useState<string>('');
  const [importingFinal, setImportingFinal] = useState<boolean>(false);

  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const videoPlayerRef = useRef<HTMLVideoElement | null>(null);

  const fetchGuidedState = useCallback(async (projectName: string, syncStage = true) => {
    if (!projectName) {
      setStateData(null);
      return;
    }
    setLoadingState(true);
    setErrorBanner(null);
    try {
      const res = await apiGetGuidedState(projectName);
      setStateData(res);
      setViewingHistoryRel('');
      setHistoryFileContent('');
      setStageChatReplies([]);
      setConfirmNewSkeletonOpen(false);
      setPreferredStoryId(res.guided?.preferredStoryId ?? res.guided?.confirmedStoryId ?? res.guided?.selectedStoryId ?? null);
      if (syncStage && res.guided) {
        const st = res.guided.currentStage as string;
        setViewStage(st === 'final' ? 'shooting' : ((st as GuidedStageId) || 'idea'));
      }
    } catch (e) {
      setErrorBanner({
        message: e instanceof Error ? e.message : '读取项目进度失败，请稍后重试',
      });
    } finally {
      setLoadingState(false);
    }
  }, []);

  useEffect(() => {
    if (creatingNew) {
      setStateData(null);
      setViewStage('idea');
      setPreferredStoryId(null);
      return;
    }
    if (activeProject) {
      void fetchGuidedState(activeProject, true);
    } else {
      setCreatingNew(true);
      setStateData(null);
      setViewStage('idea');
    }
  }, [activeProject, creatingNew, fetchGuidedState]);

  const guided = creatingNew ? null : stateData?.guided || null;
  const artifacts = creatingNew ? null : stateData?.artifacts || null;

  // 同步阶段 6 成片工作区真实视频列表（合并 05_成片/ 与 04_视频/，绝不用图片伪造视频）
  const allRealVideos = useMemo(() => {
    const finals = artifacts?.shootingAssets?.finalClips || [];
    const clips = artifacts?.shootingAssets?.videoClips || [];
    const seen = new Set<string>();
    const out: (GuidedMediaFileView & { source: 'final' | 'clip' })[] = [];
    for (const f of finals) {
      if (!seen.has(f.rel)) {
        seen.add(f.rel);
        out.push({ ...f, source: 'final' });
      }
    }
    for (const c of clips) {
      if (!seen.has(c.rel)) {
        seen.add(c.rel);
        out.push({ ...c, source: 'clip' });
      }
    }
    return out;
  }, [artifacts?.shootingAssets?.finalClips, artifacts?.shootingAssets?.videoClips]);

  useEffect(() => {
    const rels = allRealVideos.map((c) => c.rel);
    setClipOrder((prev) => {
      const kept = prev.filter((r) => rels.includes(r));
      const added = rels.filter((r) => !kept.includes(r));
      return [...kept, ...added];
    });
  }, [allRealVideos]);

  // 解析阶段 5 分镜卡片并同步排序
  const parsedShots = useMemo(
    () => parseSimpleShotsFromRaw(artifacts?.shootingAssets?.storyboardTableRaw || ''),
    [artifacts?.shootingAssets?.storyboardTableRaw],
  );

  useEffect(() => {
    const ids = parsedShots.map((s) => s.id);
    setShotOrderIds((prev) => {
      const kept = prev.filter((id) => ids.includes(id));
      const added = ids.filter((id) => !kept.includes(id));
      return [...kept, ...added];
    });
  }, [parsedShots]);

  const orderedShots = useMemo(() => {
    const map = new Map(parsedShots.map((s) => [s.id, s]));
    return shotOrderIds.map((id) => map.get(id)).filter((s): s is ParsedShotCard => Boolean(s));
  }, [parsedShots, shotOrderIds]);

  const orderedClips = useMemo(() => {
    const map = new Map(allRealVideos.map((c) => [c.rel, c]));
    return clipOrder
      .map((rel) => map.get(rel))
      .filter((c): c is GuidedMediaFileView & { source: 'final' | 'clip' } => Boolean(c));
  }, [allRealVideos, clipOrder]);

  // 每个资产在服务端持久化任务队列中的最新一条任务
  const latestTaskByAsset = useMemo(() => {
    const map = new Map<string, AssetGenerationTaskView>();
    for (const t of assetTasks) {
      map.set(`${t.assetType}:${t.assetId}`, t);
    }
    return map;
  }, [assetTasks]);

  const displayedMessages = useMemo<GuidedChatMessageView[]>(() => {
    if (creatingNew || !guided || guided.messages.length === 0) {
      return [...localMessages, ...stageChatReplies];
    }
    return [...guided.messages, ...stageChatReplies];
  }, [creatingNew, guided, localMessages, stageChatReplies]);

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [displayedMessages, busyText]);

  function startBrandNewDrama() {
    setCreatingNew(true);
    setStateData(null);
    setViewStage('idea');
    setPendingRequestId('');
    setConfirmStoryReqId('');
    setPreferredStoryId(null);
    setStoryExtraNote('');
    setErrorBanner(null);
    setLastFailedAction(null);
    setViewingHistoryRel('');
    setHistoryFileContent('');
    setLocalMessages([
      {
        role: 'assistant',
        text: '你好，今天想创作一部什么样的短剧？直接告诉我你的想法。',
        stage: 'idea',
        at: new Date().toISOString(),
      },
    ]);
  }

  async function handleInspectScriptVersion(rel: string) {
    if (!guided) return;
    if (rel === guided.scriptRel) {
      setViewingHistoryRel('');
      setHistoryFileContent('');
      return;
    }
    setViewingHistoryRel(rel);
    setLoadingHistoryFile(true);
    try {
      const res = await apiGet<{ rel: string; content: string }>(
        `/api/projects/${encodeURIComponent(guided.projectName)}/file?rel=${encodeURIComponent(rel)}`,
      );
      setHistoryFileContent(res.content || '');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '读取历史版本失败');
      setViewingHistoryRel('');
    } finally {
      setLoadingHistoryFile(false);
    }
  }

  // 阶段 1：提交创意
  async function submitIdea(rawIdea: string, reuseReqId?: string) {
    const idea = rawIdea.trim();
    if (!idea || busyText) return;
    const reqId = reuseReqId || pendingRequestId || `guided_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    setPendingRequestId(reqId);
    setErrorBanner(null);
    setLastFailedAction(null);

    const userMsg: GuidedChatMessageView = {
      role: 'user',
      text: idea,
      stage: 'idea',
      at: new Date().toISOString(),
    };
    const nextLocal = [...localMessages, userMsg];
    setLocalMessages(nextLocal);
    setChatInput('');
    setBusyText('AI 总导演正在理解创意、建立项目并构思 3 个不同方向的故事方案（约需 30–50 秒）…');

    try {
      const res = await apiGuidedIdea({
        idea,
        requestId: reqId,
        aspectRatio,
        messages: nextLocal.map((m) => ({ role: m.role, text: m.text })),
      });

      if (res.status === 'need_clarification') {
        setLocalMessages((prev) => [
          ...prev,
          {
            role: 'assistant',
            text:
              res.reply +
              (res.clarifyQuestions?.length
                ? `\n\n你可以顺手补充：\n${res.clarifyQuestions.map((q, i) => `${i + 1}. ${q}`).join('\n')}`
                : ''),
            stage: 'idea',
            at: new Date().toISOString(),
          },
        ]);
        setPendingRequestId('');
        return;
      }

      if (res.status === 'stories_ready' && res.projectName) {
        setPendingRequestId('');
        setCreatingNew(false);
        await onProjectCreated(res.projectName);
        await fetchGuidedState(res.projectName, true);
        setViewStage('story');
        if (res.pitchLint && !res.pitchLint.passed) {
          setErrorBanner({
            message: `项目 ${res.projectName} 已创建并产出 3 个故事方案，但立项基础信息还有 ${res.pitchLint.issues.length} 处需要补充，尚未自动标为完成。`,
            blockedByLint: true,
            lint: res.pitchLint,
          });
        } else {
          onNotify(`已为你创建项目 ${res.projectName} 并准备好 3 个故事方案`);
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'AI 理解创意或创建项目失败';
      setErrorBanner({ message: msg });
      setLastFailedAction(() => () => submitIdea(idea, reqId));
      setLocalMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: `刚才处理失败了：${msg}。你可以点上方的「重试」，不会重复创建项目。`,
          stage: 'idea',
          at: new Date().toISOString(),
        },
      ]);
    } finally {
      setBusyText('');
    }
  }

  // 阶段 2：点击卡片只切换倾向方向，绝不触发剧本生成
  async function handlePreferStory(story: GuidedStoryDirectionView) {
    if (!guided || busyText) return;
    setPreferredStoryId(story.id);
    setConfirmStoryReqId('');
    try {
      await apiGuidedPreferStory({ project: guided.projectName, storyId: story.id });
    } catch {
      // 持久化失败不影响前端自由切换
    }
  }

  // 阶段 2：自然语言讨论、补充或融合故事方案
  async function submitRefineStories(feedback: string) {
    const text = feedback.trim();
    if (!text || !guided || busyText) return;
    setErrorBanner(null);
    setLastFailedAction(null);
    setChatInput('');
    setBusyText('AI 总导演正在根据你的想法调整/融合故事方案（3 个方案都会保留可随时切换）…');

    try {
      await apiGuidedRefineStories({
        project: guided.projectName,
        feedback: text,
        preferredStoryId,
      });
      setConfirmStoryReqId('');
      await fetchGuidedState(guided.projectName, false);
      setViewStage('story');
      onNotify('已按你的讨论意见更新故事方案，可继续对比或确认');
    } catch (e) {
      const msg = e instanceof Error ? e.message : '调整故事方案失败';
      setErrorBanner({ message: msg });
      setLastFailedAction(() => () => submitRefineStories(text));
    } finally {
      setBusyText('');
    }
  }

  // 阶段 2 -> 阶段 3：用户明确点击「确定这个方向，开始写剧本」才正式生成（带 requestId 幂等保护）
  async function handleConfirmStoryAndWriteScript(reuseReqId?: string) {
    if (!guided || !preferredStoryId || busyText) return;
    const chosen = guided.storyDirections.find((s) => s.id === preferredStoryId);
    if (!chosen) return;

    const reqId =
      reuseReqId || confirmStoryReqId || `confirm_story_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    setConfirmStoryReqId(reqId);
    setErrorBanner(null);
    setLastFailedAction(null);
    setBusyText(`已确认方向「${chosen.title}」，AI 总导演正在撰写故事骨架和第 1 集剧本并做质量把关（约需 40–60 秒）…`);

    try {
      await apiGuidedSelectStory({
        project: guided.projectName,
        storyId: chosen.id,
        customFeedback: storyExtraNote.trim() || undefined,
        requestId: reqId,
      });
      setConfirmStoryReqId('');
      setStoryExtraNote('');
      await fetchGuidedState(guided.projectName, false);
      setViewStage('script');
      setScriptSubTab('script');
      onNotify(`第 1 集剧本已生成并保存到项目 ${guided.projectName}`);
    } catch (e) {
      if (e instanceof GuidedApiError && e.blockedByLint) {
        setErrorBanner({
          message: e.message,
          blockedByLint: true,
          lint: e.lint,
        });
      } else {
        setErrorBanner({
          message: e instanceof Error ? e.message : '生成第 1 集剧本失败',
        });
      }
      setLastFailedAction(() => () => handleConfirmStoryAndWriteScript(reqId));
    } finally {
      setBusyText('');
    }
  }

  // 阶段 3：自然语言修改剧本
  async function submitReviseScript(instruction: string) {
    const text = instruction.trim();
    if (!text || !guided || busyText) return;
    setErrorBanner(null);
    setLastFailedAction(null);
    setChatInput('');
    setBusyText('AI 总导演正在按你的意见改写第 1 集剧本并保存新版本（原版本会完整保留）…');

    try {
      const res = await apiGuidedReviseScript({ project: guided.projectName, instruction: text });
      await fetchGuidedState(guided.projectName, false);
      setViewStage('script');
      setScriptSubTab('script');
      setViewingHistoryRel('');
      setHistoryFileContent('');
      onNotify(`已生成剧本新版 ${res.version}（原版本已完整保留，请审阅后重新确认）`);
    } catch (e) {
      if (e instanceof GuidedApiError && e.blockedByLint) {
        setErrorBanner({
          message: e.message,
          blockedByLint: true,
          lint: e.lint,
        });
      } else {
        setErrorBanner({
          message: e instanceof Error ? e.message : '修改剧本失败',
        });
      }
      setLastFailedAction(() => () => submitReviseScript(text));
    } finally {
      setBusyText('');
    }
  }

  // 阶段 3：正式确认剧本（按钮和总导演自然语言确认共享同一套逻辑）
  async function handleConfirmScript(confirmText?: string) {
    if (!guided || !guided.scriptRel || busyText) return;
    setErrorBanner(null);
    setLastFailedAction(null);
    setChatInput('');
    setBusyText('正在正式确认当前版本剧本并同步状态…');
    try {
      const res = await apiGuidedConfirmScript({
        project: guided.projectName,
        confirmText,
      });
      await fetchGuidedState(guided.projectName, false);
      setViewStage('character');
      onNotify(`已确认剧本 ${res.confirmedVersion}，进入「定角色」工作区`);
    } catch (e) {
      if (e instanceof GuidedApiError && e.blockedByLint) {
        setErrorBanner({
          message: e.message,
          blockedByLint: true,
          lint: e.lint,
        });
      } else {
        setErrorBanner({
          message: e instanceof Error ? e.message : '确认剧本失败',
        });
      }
    } finally {
      setBusyText('');
    }
  }

  // 阶段 4：从当前最新剧本真实提取角色/关系/场景/道具资料（剧本未确认也允许提取查看）
  async function handleExtractAssets() {
    if (!guided || extractingAssets || busyText) return;
    setExtractingAssets(true);
    setErrorBanner(null);
    try {
      const res = await apiGuidedExtractAssets({ project: guided.projectName });
      await fetchGuidedState(guided.projectName, false);
      onNotify(
        `已按剧本 ${res.extractedAssets.sourceScriptVersion} 提取 ${res.extractedAssets.characters.length} 个角色、${res.extractedAssets.scenes.length} 个场景、${res.extractedAssets.props.length} 件道具`,
      );
    } catch (e) {
      setErrorBanner({
        message: e instanceof Error ? e.message : '从剧本提取角色与场景失败',
      });
    } finally {
      setExtractingAssets(false);
    }
  }

  // 阶段 4：提交单个或批量资产到服务端持久化队列（绝不前端串行死等，脱离页面生命周期）
  async function handleEnqueueAssets(
    items: { assetType: AssetTaskType; assetId: string; assetName: string; prompt: string }[],
    label: string,
  ) {
    if (!guided || items.length === 0 || enqueuingTasks) return;
    setEnqueuingTasks(true);
    setErrorBanner(null);
    try {
      const res = await apiEnqueueAssetTasks(
        guided.projectName,
        items.map((it) => ({
          ...it,
          aspectRatio: guided.aspectRatio,
        })),
      );
      setAssetTasks(res.tasks);
      setAssetTaskSummary(res.summary);
      if (res.created.length > 0) {
        onNotify(
          `已将 ${res.created.length} 项（${label}）加入后台生图队列（并发上限 ${res.summary.concurrency}，切换页面不中断）`,
        );
      } else if (res.skippedDuplicates.length > 0) {
        onNotify(`所选 ${res.skippedDuplicates.length} 项已在后台队列中，无需重复提交`);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : '提交后台生图任务失败';
      setErrorBanner({ message: msg });
      onNotify(msg);
    } finally {
      setEnqueuingTasks(false);
    }
  }

  function buildPendingItemsByType(assetType: AssetTaskType) {
    if (!guided?.extractedAssets) return [];
    if (assetType === 'character') {
      return guided.extractedAssets.characters
        .filter((ch) => matchAssetImages(artifacts?.assetImages?.characters || [], ch.id, ch.name).length === 0)
        .map((ch) => ({
          assetType: 'character' as const,
          assetId: ch.id,
          assetName: ch.name,
          prompt: ch.imagePrompt || `${ch.name}，${ch.appearance}，${ch.costume}`,
        }));
    }
    if (assetType === 'scene') {
      return guided.extractedAssets.scenes
        .filter((sc) => matchAssetImages(artifacts?.assetImages?.scenes || [], sc.id, sc.name).length === 0)
        .map((sc) => ({
          assetType: 'scene' as const,
          assetId: sc.id,
          assetName: sc.name,
          prompt: sc.imagePrompt || `${sc.name}，${sc.timeAndPlace}，${sc.atmosphere}`,
        }));
    }
    return guided.extractedAssets.props
      .filter((pr) => matchAssetImages(artifacts?.assetImages?.props || [], pr.id, pr.name).length === 0)
      .map((pr) => ({
        assetType: 'prop' as const,
        assetId: pr.id,
        assetName: pr.name,
        prompt: `${pr.name}，${pr.usage}，${pr.designRequirements}，单件道具高清展示图，干净背景，写实电影光影`,
      }));
  }

  async function handleBatchGenerateByType(assetType: AssetTaskType) {
    const items = buildPendingItemsByType(assetType);
    const typeLabel = assetType === 'character' ? '角色' : assetType === 'scene' ? '场景' : '道具';
    if (items.length === 0) {
      onNotify(`当前所有${typeLabel}均已有生成图，如需重画请点击单卡「再生成一张」`);
      return;
    }
    await handleEnqueueAssets(items, `全部待生成${typeLabel}`);
  }

  async function handleBatchGenerateAll() {
    const items = [
      ...buildPendingItemsByType('character'),
      ...buildPendingItemsByType('scene'),
      ...buildPendingItemsByType('prop'),
    ];
    if (items.length === 0) {
      onNotify('当前项目所有角色、场景、道具均已生成图片');
      return;
    }
    await handleEnqueueAssets(items, '全项目待生成资产');
  }

  async function handleImportS7ToFinal() {
    if (!guided || importingFinal) return;
    setImportingFinal(true);
    try {
      const res = await apiPost<{ ok: boolean; imported: string[]; skipped: number; message: string }>(
        `/api/projects/${encodeURIComponent(guided.projectName)}/import-s7-clips`,
        {},
      );
      onNotify(res.message || '已同步片段到成片区');
      await fetchGuidedState(guided.projectName, false);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '汇入成片区失败');
    } finally {
      setImportingFinal(false);
    }
  }

  // P1-2：设为最终选用（定稿）— 持久化到 .pipeline/state.json 的 stars，AI 导演台与专业工作台共享
  async function handleAdoptAssetImage(groupKey: string, rel: string, label: string) {
    if (!guided || adoptingRel) return;
    setAdoptingRel(rel);
    try {
      await apiAdoptAssetVersion(guided.projectName, { groupKey, rel, stepId: 'S4' });
      await fetchGuidedState(guided.projectName, false);
      onNotify(`已将 ${label} 设为最终选用（定稿），受影响的下游分镜/提示词已标记待复审，旧图完整保留`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '设为最终选用失败');
    } finally {
      setAdoptingRel('');
    }
  }

  // P0-1：严格的五阶段消息路由（第 4、5 阶段绝不调用 submitReviseScript 作为默认兜底）
  function handleSendChat(explicitText?: string) {
    const text = (explicitText ?? chatInput).trim();
    if (!text || busyText) return;

    // 第 1 阶段：创意与立项
    if (creatingNew || !guided || viewStage === 'idea') {
      if (creatingNew || !guided || guided.storyDirections.length === 0) {
        void submitIdea(text);
        return;
      }
      const nowIso = new Date().toISOString();
      setChatInput('');
      setStageChatReplies((prev) => [
        ...prev,
        { role: 'user', text, stage: 'idea', at: nowIso },
        {
          role: 'assistant',
          text: '当前项目立项已完成并产出 3 个故事方案。如果想微调故事方向，请切到第 2 步「选故事」讨论；如果想开一部新短剧，请点右上角「开始新短剧」。本次未修改你的剧本。',
          stage: 'idea',
          at: nowIso,
        },
      ]);
      return;
    }

    // 第 2 阶段：故事方案讨论与融合
    if (viewStage === 'story') {
      void submitRefineStories(text);
      return;
    }

    // 第 3 阶段：剧本讨论、修改与明确确认
    if (viewStage === 'script') {
      if (!guided.scriptRel) {
        const nowIso = new Date().toISOString();
        setChatInput('');
        setStageChatReplies((prev) => [
          ...prev,
          { role: 'user', text, stage: 'script', at: nowIso },
          {
            role: 'assistant',
            text: '当前项目还没有第 1 集剧本，请先在第 2 步「选故事」确认一个故事方向生成剧本。',
            stage: 'script',
            at: nowIso,
          },
        ]);
        return;
      }
      if (isExplicitScriptConfirmIntent(text)) {
        void handleConfirmScript(text);
      } else {
        void submitReviseScript(text);
      }
      return;
    }

    // 第 4 阶段：角色、场景、道具设计与资产修改（严格隔离，绝不误调改剧本！）
    if (viewStage === 'character') {
      const nowIso = new Date().toISOString();
      setChatInput('');
      const isAssetIntent = /角色|人物|服装|造型|外貌|脸|场景|背景|环境|道具|图片|生图|重画|定妆|定稿|选用/.test(text);
      const reply = isAssetIntent
        ? '已收到你在第 4 步「定角色」的资产调整想法。通过对话直接改写单张角色/场景/道具设定与自动重画功能尚未接入，本次**未改动你的正式剧本**，也不会重置 S3 确认状态。\n\n你目前可以直接在中间工作区：\n1. 点击单卡「生成 / 再生成」或顶部「批量生成」；\n2. 点击任意图片下方的「设为最终选用」锁定定稿图；\n3. 若确实需要修改剧情或剧本，请手动切回第 3 步「看剧本」再发送修改要求。'
        : '当前停留在第 4 步「定角色」。请先确认你的意图：你是想调整角色/场景/道具视觉资产，还是想修改第 1 集剧本？为避免误改已确认的成果，本次未修改任何剧本或资产。如需改剧本，请先切到第 3 步「看剧本」。';
      setStageChatReplies((prev) => [
        ...prev,
        { role: 'user', text, stage: 'character', at: nowIso },
        { role: 'assistant', text: reply, stage: 'character', at: nowIso },
      ]);
      return;
    }

    // 第 5 阶段：分镜、分镜图片、镜头视频与成片操作（严格隔离，绝不误调改剧本！）
    if (viewStage === 'shooting') {
      const nowIso = new Date().toISOString();
      setChatInput('');
      const isShootIntent = /分镜|镜头|景别|运镜|机位|画面|关键帧|分镜图|视频|粗剪|成片|排序|导出|提示词/.test(text);
      const reply = isShootIntent
        ? '已收到你在第 5 步「准备拍摄」的分镜/视频/成片指令。通过对话直接修改分镜表、生成分镜图或触发镜头视频的功能尚未接入，本次**未改动你的正式剧本**，也不会重置 S3 确认状态。\n\n你目前可以在中间工作区切换「1. 分镜与单镜生产」或「3. 成片工作区」进行操作；如需修改剧本，请先切回第 3 步「看剧本」。'
        : '当前停留在第 5 步「准备拍摄」。请先明确你是想处理分镜/镜头视频/成片，还是想回到第 3 步修改剧本？为保护已完成成果，本次未改动任何剧本或分镜文件。';
      setStageChatReplies((prev) => [
        ...prev,
        { role: 'user', text, stage: 'shooting', at: nowIso },
        { role: 'assistant', text: reply, stage: 'shooting', at: nowIso },
      ]);
      return;
    }
  }

  const pitchSummaryPairs = useMemo(
    () => extractSimplePitchPairs(artifacts?.pitchContent || ''),
    [artifacts?.pitchContent],
  );

  const quickChips = useMemo(() => {
    if (creatingNew || !guided) {
      return [
        '搞笑的云南土匪短剧，主角胆小又会耍小聪明',
        '都市打工人逆袭，轻松反转风格',
      ];
    }
    if (viewStage === 'story' && guided.storyDirections.length > 0) {
      return [
        '我想以方案一为主，但是增加方案二的设定',
        '主角的性格再突出一些，更搞笑一点',
        '云南本地特色再明显一些',
      ];
    }
    if (viewStage === 'script' && guided.scriptRel) {
      const isConfirmed = guided.scriptConfirmation?.status === 'confirmed';
      return isConfirmed
        ? ['开头 10 秒节奏加快，笑点更密集', '结尾再加一个出人意料的反转']
        : ['剧本可以了，确认这个版本', '主角再胆小一点，嘴硬心虚的反差更强', '结尾再加一个出人意料的反转'];
    }
    return [];
  }, [creatingNew, guided, viewStage]);

  const inputPlaceholder = useMemo(() => {
    if (creatingNew || !guided) return '直接告诉我你想拍什么短剧，例如：搞笑的云南土匪题材…';
    if (viewStage === 'story') {
      return '可继续讨论或融合方案，例如：“以方案一为主，加入方案二的设定”…';
    }
    if (viewStage === 'script' && guided.scriptRel) {
      return '想改剧本直接说；如果满意，可直接说“剧本可以了”或点左侧确认按钮…';
    }
    if (viewStage === 'character') {
      return '如需调整剧本里的角色/场景，直接告诉我改剧本，第 4 步会自动提醒更新…';
    }
    if (viewStage === 'shooting') {
      return '如需调整剧情或台词，随时在这里告诉我…';
    }
    return '跟 AI 总导演说说你的想法…';
  }, [creatingNew, guided, viewStage]);

  const currentScriptText = viewingHistoryRel ? historyFileContent : artifacts?.scriptContent || '';
  const isViewingOldVersion = Boolean(viewingHistoryRel && guided && viewingHistoryRel !== guided.scriptRel);
  const scriptConfirmStatus = guided?.scriptConfirmation?.status;
  const scriptConfirmMeta = getScriptConfirmLabel(scriptConfirmStatus);
  const isScriptConfirmed = scriptConfirmStatus === 'confirmed';
  const preferredStoryObj = useMemo(
    () => guided?.storyDirections.find((s) => s.id === preferredStoryId) || null,
    [guided?.storyDirections, preferredStoryId],
  );

  function moveInList<T>(list: T[], idx: number, delta: -1 | 1): T[] {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= list.length) return list;
    const copy = [...list];
    const [item] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, item);
    return copy;
  }

  return (
    <div className="max-w-[1600px] mx-auto w-full px-3 sm:px-5 py-3 sm:py-4">
      {/* 顶部五阶段进度条 */}
      <div className="mb-3 sm:mb-4 rounded-2xl spotlight-card px-3.5 py-2.5 flex items-center justify-between gap-2.5 flex-wrap">
        <div className="flex items-center gap-1.5 overflow-x-auto max-w-full py-0.5">
          {FIVE_STAGES.map((st, idx) => {
            const stStatus = getDisplayStageStatus(st.id, guided, artifacts, creatingNew);
            const active = viewStage === st.id;
            const Icon = st.icon;
            return (
              <div key={st.id} className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setViewStage(st.id)}
                  className={`h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-all whitespace-nowrap ${
                    active
                      ? 'border-amber-400/70 bg-amber-500/20 text-amber-100 shadow-[0_0_20px_-8px_rgba(251,191,36,0.6)]'
                      : 'border-zinc-800/90 bg-[#12141E]/70 text-zinc-300 hover:border-zinc-700 hover:text-white'
                  }`}
                >
                  <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-amber-300' : 'text-zinc-400'}`} />
                  <span>
                    {st.index}. {st.label}
                  </span>
                  {stStatus === '已完成' && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
                  {(stStatus === '等待确认' || stStatus === '待重新确认') && (
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
                  )}
                </button>
                {idx < FIVE_STAGES.length - 1 && <span className="text-zinc-700 text-xs select-none">›</span>}
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-2 flex-wrap shrink-0">
          <button
            type="button"
            onClick={startBrandNewDrama}
            className="h-8 px-3 rounded-lg border border-amber-400/45 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            开始新短剧
          </button>
          {!creatingNew && guided && (
            <button
              type="button"
              onClick={() => onSwitchToWorkbench()}
              className="h-8 px-3 rounded-lg border border-zinc-700/80 bg-[#141722] hover:border-zinc-500 text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <FolderOpen className="w-3.5 h-3.5 text-zinc-400" />
              专业工作台文件
            </button>
          )}
        </div>
      </div>

      {/* 主体响应式三栏：xl(>=1280) 三栏并排（2.5/6/3.5），中/窄屏自动堆叠，绝不遮挡主内容 */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* ================= 左栏：创作进度与成果 ================= */}
        <aside className="xl:col-span-3 space-y-3 min-w-0">
          {/* 当前项目切换卡 */}
          <div className="rounded-2xl spotlight-card p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5">
                <Film className="w-3.5 h-3.5 text-amber-400" />
                当前项目
              </span>
              {!creatingNew && guided && (
                <button
                  type="button"
                  onClick={() => void fetchGuidedState(guided.projectName, false)}
                  title="从磁盘重新读取最新进度"
                  className="h-6 w-6 inline-flex items-center justify-center rounded border border-zinc-800 text-zinc-400 hover:text-zinc-100"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingState ? 'animate-spin' : ''}`} />
                </button>
              )}
            </div>

            {creatingNew ? (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.07] px-3 py-2 space-y-1">
                <div className="text-xs font-semibold text-amber-200">准备开始一部新短剧</div>
                <div className="text-[11px] text-zinc-400">在总导演对话窗直接说出想法即可建剧。</div>
              </div>
            ) : (
              <div className="space-y-1">
                <div className="text-sm font-semibold text-zinc-100 truncate">
                  {guided?.projectName || activeProject}
                </div>
                {guided?.idea && (
                  <p className="text-[11px] text-zinc-400 line-clamp-2 leading-relaxed">{guided.idea}</p>
                )}
              </div>
            )}

            {projects.length > 0 && (
              <div className="pt-2 border-t border-zinc-800/80 space-y-1">
                <label className="text-[11px] text-zinc-500 block">切换已有短剧</label>
                <select
                  aria-label="切换已有短剧项目"
                  value={creatingNew ? '' : activeProject}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!val) {
                      startBrandNewDrama();
                    } else {
                      setCreatingNew(false);
                      onSelectProject(val);
                    }
                  }}
                  className="w-full h-8 rounded-lg px-2.5 text-xs spotlight-input"
                >
                  <option value="">＋ 新建一部短剧…</option>
                  {projects.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* 五阶段清单 */}
          <div className="rounded-2xl spotlight-card p-3 space-y-1.5">
            <div className="text-xs font-semibold text-zinc-300 px-1 pb-1">五步创作进度</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-1 gap-1.5">
              {FIVE_STAGES.map((st) => {
                const stStatus = getDisplayStageStatus(st.id, guided, artifacts, creatingNew);
                const active = viewStage === st.id;
                const Icon = st.icon;
                return (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => setViewStage(st.id)}
                    className={`w-full text-left rounded-xl border px-3 py-2 transition-all flex items-start justify-between gap-2 ${
                      active
                        ? 'border-amber-400/60 bg-amber-500/12'
                        : 'border-zinc-800/80 bg-[#10121B]/60 hover:border-zinc-700'
                    }`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                        <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-amber-300' : 'text-zinc-400'}`} />
                        <span className="truncate">
                          {st.index}. {st.label}
                        </span>
                      </div>
                      <div className="text-[11px] text-zinc-400 truncate">{st.shortDesc}</div>
                    </div>
                    <span
                      className={`px-1.5 py-0.5 rounded border text-[10px] font-medium whitespace-nowrap shrink-0 ${statusBadgeStyle(stStatus)}`}
                    >
                      {stStatus}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 已有真实成果摘要 */}
          {!creatingNew && guided && (
            <div className="rounded-2xl spotlight-card p-3.5 space-y-2">
              <div className="text-xs font-semibold text-zinc-300">已落盘真实成果</div>
              <div className="space-y-1.5 text-[11px] text-zinc-400">
                <div className="flex items-center justify-between gap-2">
                  <span>立项档案</span>
                  <span className={artifacts?.pitchContent ? 'text-emerald-300' : 'text-zinc-500'}>
                    {artifacts?.pitchContent ? '已落盘' : '未生成'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span>第 1 集剧本</span>
                  <span className={guided.scriptRel ? 'text-emerald-300' : 'text-zinc-500'}>
                    {guided.scriptRel
                      ? `${artifacts?.currentScriptVersion || 'v01'}（${scriptConfirmMeta.label}）`
                      : '未生成'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span>角色/场景图</span>
                  <span
                    className={
                      (artifacts?.characterImageCount ?? 0) + (artifacts?.sceneImageCount ?? 0) > 0
                        ? 'text-emerald-300'
                        : 'text-zinc-500'
                    }
                  >
                    角色 {artifacts?.characterImageCount ?? 0} · 场景 {artifacts?.sceneImageCount ?? 0}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span>分镜与视频</span>
                  <span
                    className={
                      (artifacts?.shootingAssets?.videoClips?.length ?? 0) > 0 ? 'text-emerald-300' : 'text-zinc-500'
                    }
                  >
                    分镜 {artifacts?.storyboardFileCount ?? 0} · 视频 {artifacts?.shootingAssets?.videoClips?.length ?? 0}
                  </span>
                </div>
              </div>
            </div>
          )}
        </aside>

        {/* ================= 中栏：当前阶段核心工作区（宽幅主内容） ================= */}
        <section className="xl:col-span-6 space-y-4 min-w-0">
          {/* 全局错误或 Linter 阻断明确提示条 */}
          {errorBanner && (
            <div className="rounded-2xl border border-rose-500/45 bg-rose-950/40 p-4 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 text-xs text-rose-100">
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <div className="font-semibold">
                      {errorBanner.blockedByLint ? '质量检查未通过，已暂停保存正式版本' : '操作未能完成'}
                    </div>
                    <div className="text-rose-200/90 leading-relaxed">{errorBanner.message}</div>
                  </div>
                </div>
                {lastFailedAction && !busyText && (
                  <button
                    type="button"
                    onClick={() => void lastFailedAction()}
                    className="h-7 px-2.5 rounded-md bg-rose-500 hover:bg-rose-400 text-white text-[11px] font-semibold shrink-0"
                  >
                    重试
                  </button>
                )}
              </div>
              {errorBanner.lint && errorBanner.lint.issues.length > 0 && (
                <div className="rounded-lg bg-black/30 border border-rose-500/25 p-2.5 space-y-1.5 text-[11px] text-rose-100/90">
                  <div className="font-medium text-rose-300">具体需要调整的地方：</div>
                  {errorBanner.lint.issues.slice(0, 5).map((iss, idx) => (
                    <div key={idx} className="leading-relaxed">
                      {idx + 1}. {iss.problem}
                      {iss.fix ? `（建议：${iss.fix}）` : ''}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {loadingState && !creatingNew && (
            <div className="rounded-2xl spotlight-card p-10 flex items-center justify-center gap-2 text-xs text-zinc-400">
              <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
              正在读取项目最新成果…
            </div>
          )}

          {/* ---------- 阶段 1：聊想法 ---------- */}
          {!loadingState && viewStage === 'idea' && (
            <div className="rounded-2xl spotlight-card p-5 space-y-5">
              {creatingNew || !guided || !artifacts?.pitchContent ? (
                <>
                  <div className="space-y-2">
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-400/35 text-[11px] text-amber-200 font-medium">
                      <Sparkles className="w-3.5 h-3.5" />
                      第 1 步 · 聊想法
                    </div>
                    <h1 className="text-lg sm:text-xl font-semibold text-zinc-100 leading-snug">
                      你好，今天想创作一部什么样的短剧？
                    </h1>
                    <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
                      不用懂编剧、分镜或专业术语。直接跟 AI 总导演说一句你的想法，我会帮你建好项目、理清设定，并准备 3 个不同路线的故事供你对比、讨论与融合。
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-xs text-zinc-400">打算发在什么屏幕看？</div>
                    <div className="flex items-center gap-2 flex-wrap">
                      {(['9:16', '16:9'] as const).map((ar) => (
                        <button
                          key={ar}
                          type="button"
                          onClick={() => setAspectRatio(ar)}
                          className={`h-8 px-3 rounded-lg border text-xs font-medium transition-colors ${
                            aspectRatio === ar
                              ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                              : 'border-zinc-800 bg-[#12141E] text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {ar === '9:16' ? '竖屏手机看（9:16 抖音）' : '横屏电影感（16:9）'}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-2 pt-1">
                    <div className="text-xs text-zinc-400">或者直接点一个灵感试试看：</div>
                    <div className="space-y-2">
                      {EXAMPLE_IDEAS.map((ex, i) => (
                        <button
                          key={i}
                          type="button"
                          disabled={Boolean(busyText)}
                          onClick={() => void submitIdea(ex)}
                          className="w-full text-left rounded-xl border border-zinc-800/90 bg-[#11131D]/80 hover:border-amber-400/55 hover:bg-amber-500/[0.06] px-3.5 py-3 text-xs text-zinc-200 leading-relaxed flex items-center justify-between gap-3 transition-colors disabled:opacity-50"
                        >
                          <span>“{ex}”</span>
                          <ArrowRight className="w-4 h-4 text-amber-400 shrink-0" />
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div className="space-y-1">
                      <span className="text-[11px] text-emerald-300 font-medium">✓ 立项信息已自动整理并保存</span>
                      <h2 className="text-base font-semibold text-zinc-100">{guided.projectName}</h2>
                    </div>
                    {guided.storyDirections.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setViewStage('story')}
                        className="h-8 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1"
                      >
                        去看 3 个故事方案
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {guided.idea && (
                    <div className="rounded-xl border border-zinc-800 bg-[#0D0F18]/80 px-3.5 py-2.5 text-xs text-zinc-300">
                      <span className="text-zinc-500">你的原始创意：</span>
                      {guided.idea}
                    </div>
                  )}

                  {pitchSummaryPairs.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {pitchSummaryPairs.map((pair) => (
                        <div
                          key={pair.key}
                          className="rounded-xl border border-zinc-800/80 bg-[#10121B]/70 p-3 space-y-1"
                        >
                          <div className="text-[11px] text-zinc-500">{pair.key}</div>
                          <div className="text-xs text-zinc-100 leading-relaxed">{pair.value}</div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => setShowFullPitch((v) => !v)}
                      className="text-xs text-zinc-400 hover:text-amber-300 underline underline-offset-2"
                    >
                      {showFullPitch ? '收起完整立项文件' : '查看完整立项文件'}
                    </button>
                    {showFullPitch && (
                      <div className="mt-3 rounded-xl border border-zinc-800 bg-[#0B0D14] p-4 max-h-80 overflow-y-auto">
                        <MarkdownRenderer content={artifacts.pitchContent} readOnly />
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* ---------- 阶段 2：选故事（先倾向讨论/融合，再明确确认开始写剧本） ---------- */}
          {!loadingState && viewStage === 'story' && (
            <div className="rounded-2xl spotlight-card p-5 space-y-4">
              <div className="space-y-1">
                <div className="text-xs font-semibold text-amber-300">第 2 步 · 对比、讨论并确认故事方向</div>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  点击任意方案卡片只是选中「当前倾向方向」，不会立即锁死或生成剧本。你可以随时切换对比，并在右侧跟 AI 总导演讨论修改或融合方案（例如“以方案一为主，加上方案二的设定”）；确认满意后，再点底部的「确定这个方向，开始写剧本」。
                </p>
              </div>

              {!guided || guided.storyDirections.length === 0 ? (
                <div className="rounded-xl border border-zinc-800 bg-[#10121B]/70 p-6 text-center space-y-2.5">
                  <div className="text-xs text-zinc-400">
                    {artifacts?.skeletonContent
                      ? '当前项目已有故事骨架（可直接查看或进入第 3 步看剧本）。'
                      : '还没有生成 3 个故事方案，请先在「聊想法」告诉 AI 你的创意。'}
                  </div>
                  {artifacts?.skeletonContent && (
                    <div className="text-left rounded-lg border border-zinc-800 bg-[#0B0D14] p-4 max-h-72 overflow-y-auto">
                      <MarkdownRenderer content={artifacts.skeletonContent} readOnly />
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <div className="space-y-3">
                    {guided.storyDirections.map((story, idx) => {
                      const isPreferred = preferredStoryId === story.id;
                      const isConfirmed = (guided.confirmedStoryId || guided.selectedStoryId) === story.id;
                      return (
                        <div
                          key={story.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => void handlePreferStory(story)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              void handlePreferStory(story);
                            }
                          }}
                          className={`rounded-xl border p-4 space-y-2.5 transition-all cursor-pointer select-none ${
                            isPreferred
                              ? 'border-amber-400/80 bg-amber-500/[0.09] shadow-[0_0_24px_-12px_rgba(251,191,36,0.55)]'
                              : 'border-zinc-800/90 bg-[#10121B]/80 hover:border-zinc-600'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[11px] font-semibold">
                                方案 {idx + 1}
                              </span>
                              <h3 className="text-sm font-semibold text-zinc-100">{story.title}</h3>
                              <span className="px-2 py-0.5 rounded-full border border-zinc-700 bg-zinc-900/70 text-[10px] text-zinc-300">
                                {story.toneTag}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              {isPreferred && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/55 text-[11px] text-amber-200 font-medium">
                                  <Check className="w-3 h-3" />
                                  当前倾向
                                </span>
                              )}
                              {isConfirmed && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/45 text-[11px] text-emerald-200 font-medium">
                                  <CheckCircle2 className="w-3 h-3" />
                                  已用于生成剧本
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="space-y-1.5 text-xs leading-relaxed">
                            <div>
                              <span className="text-zinc-500">故事核心：</span>
                              <span className="text-zinc-200">{story.core}</span>
                            </div>
                            <div>
                              <span className="text-zinc-500">主角特点：</span>
                              <span className="text-zinc-300">{story.protagonist}</span>
                            </div>
                            <div>
                              <span className="text-zinc-500">最大冲突：</span>
                              <span className="text-zinc-300">{story.conflict}</span>
                            </div>
                            <div>
                              <span className="text-zinc-500">故事看点：</span>
                              <span className="text-amber-100/90">{story.highlights}</span>
                            </div>
                            {story.endingHook && (
                              <div>
                                <span className="text-zinc-500">结尾反转：</span>
                                <span className="text-cyan-200/90">{story.endingHook}</span>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* 独立的正式确认区：选方向与正式生成严格分离 */}
                  <div className="rounded-xl border border-amber-400/40 bg-[#131520] p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="text-xs text-zinc-200">
                        {preferredStoryObj ? (
                          <>
                            当前倾向方向：
                            <strong className="text-amber-300">「{preferredStoryObj.title}」</strong>
                            <span className="text-zinc-400 ml-1.5">（点击上方其他方案仍可随时切换，或在右侧继续讨论融合）</span>
                          </>
                        ) : (
                          <span className="text-zinc-400">请先点击上方任意一个故事方案作为主选方向，或在右侧跟总导演讨论调整。</span>
                        )}
                      </div>
                    </div>

                    {preferredStoryObj && (
                      <div className="space-y-2.5">
                        <input
                          type="text"
                          value={storyExtraNote}
                          onChange={(e) => setStoryExtraNote(e.target.value)}
                          disabled={Boolean(busyText)}
                          placeholder="可选：写剧本前还有什么补充要求？（如：开头 10 秒更荒诞、多加点云南方言梗）"
                          className="w-full h-9 rounded-lg px-3 text-xs spotlight-input"
                        />
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="text-[11px] text-zinc-400">
                            只有点击右侧确认按钮，才会正式落盘故事骨架并生成第 1 集剧本。
                          </span>
                          <button
                            type="button"
                            disabled={Boolean(busyText)}
                            onClick={() => {
                              if (guided.skeletonRel || guided.scriptRel) {
                                setConfirmNewSkeletonOpen(true);
                              } else {
                                void handleConfirmStoryAndWriteScript();
                              }
                            }}
                            className="h-9 px-4 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
                          >
                            {busyText ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
                            确定这个方向，开始写剧本
                          </button>
                        </div>

                        {/* P0-2：已有故事骨架/剧本时，更换方向必须明确二次确认并告知会产生新版本、保留旧版 */}
                        {confirmNewSkeletonOpen && (
                          <div className="rounded-xl border border-amber-400/60 bg-amber-500/12 p-3 space-y-2 text-xs">
                            <div className="font-semibold text-amber-200">
                              确认更换故事方向并生成新版本？
                            </div>
                            <p className="text-amber-100/90 leading-relaxed">
                              当前项目已有故事骨架（{guided.skeletonRel || 'v01'}）和剧本（{guided.scriptRel || 'v01'}）。继续后将自动生成<strong>新的独立故事骨架版本</strong>与<strong>新的剧本版本</strong>，所有旧骨架与历史剧本完整保留，绝不会覆盖原有成果。
                            </p>
                            <div className="flex items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setConfirmNewSkeletonOpen(false)}
                                className="h-7 px-3 rounded-md border border-zinc-700 text-zinc-300 hover:text-white text-[11px]"
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                disabled={Boolean(busyText)}
                                onClick={() => {
                                  setConfirmNewSkeletonOpen(false);
                                  void handleConfirmStoryAndWriteScript();
                                }}
                                className="h-7 px-3 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold text-[11px]"
                              >
                                确认生成新版本
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* ---------- 阶段 3：看剧本（明确四种剧本状态 + 确认操作） ---------- */}
          {!loadingState && viewStage === 'script' && (
            <div className="rounded-2xl spotlight-card overflow-hidden">
              <div className="px-4 sm:px-5 py-3 border-b border-zinc-800/90 flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setScriptSubTab('script')}
                    className={`h-8 px-3 rounded-lg text-xs font-semibold transition-colors ${
                      scriptSubTab === 'script'
                        ? 'bg-amber-500 text-zinc-950'
                        : 'text-zinc-300 hover:bg-zinc-900/60'
                    }`}
                  >
                    第 1 集剧本
                  </button>
                  <button
                    type="button"
                    onClick={() => setScriptSubTab('skeleton')}
                    className={`h-8 px-3 rounded-lg text-xs font-medium transition-colors ${
                      scriptSubTab === 'skeleton'
                        ? 'bg-zinc-800 text-zinc-100'
                        : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/60'
                    }`}
                  >
                    故事骨架
                  </button>
                  {guided?.scriptRel && (
                    <span
                      className={`px-2 py-0.5 rounded-full border text-[11px] font-medium ${scriptConfirmMeta.tone}`}
                    >
                      状态：{scriptConfirmMeta.label}
                    </span>
                  )}
                </div>

                {/* 历史版本切换条 */}
                {scriptSubTab === 'script' && guided && guided.scriptHistory.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <History className="w-3.5 h-3.5 text-zinc-500" />
                    {guided.scriptHistory.map((ver) => {
                      const isCurrent = ver.rel === guided.scriptRel;
                      const isActiveView = viewingHistoryRel ? viewingHistoryRel === ver.rel : isCurrent;
                      return (
                        <button
                          key={ver.rel}
                          type="button"
                          onClick={() => void handleInspectScriptVersion(ver.rel)}
                          title={ver.reason}
                          className={`h-7 px-2.5 rounded-md border text-[11px] font-medium transition-colors ${
                            isActiveView
                              ? isCurrent
                                ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-100'
                                : 'border-amber-400/60 bg-amber-500/20 text-amber-100'
                              : 'border-zinc-800 bg-[#10121B] text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {ver.version}
                          {isCurrent ? '（当前）' : '（历史）'}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="p-4 sm:p-5 space-y-3">
                {scriptSubTab === 'skeleton' ? (
                  artifacts?.skeletonContent ? (
                    <MarkdownRenderer content={artifacts.skeletonContent} readOnly />
                  ) : (
                    <div className="py-10 text-center text-xs text-zinc-500">
                      还没有故事骨架，请先在第 2 步确认一个故事方向。
                    </div>
                  )
                ) : !currentScriptText ? (
                  <div className="py-10 text-center space-y-3">
                    <div className="text-xs text-zinc-400">还没有生成第 1 集剧本，先去第 2 步确认故事方向吧。</div>
                    <button
                      type="button"
                      onClick={() => setViewStage('story')}
                      className="h-8 px-3.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold"
                    >
                      去选故事方向
                    </button>
                  </div>
                ) : (
                  <>
                    {scriptConfirmStatus === 'needs_reconfirm' && (
                      <div className="rounded-lg border border-amber-400/45 bg-amber-500/12 px-3.5 py-2 text-xs text-amber-100 flex items-center justify-between gap-2 flex-wrap">
                        <span>
                          当前剧本已修改为新版本（{artifacts?.currentScriptVersion}），旧版确认状态不会自动继承，请审阅后重新确认。
                        </span>
                      </div>
                    )}

                    {isViewingOldVersion && (
                      <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 flex items-center justify-between gap-2 text-xs text-amber-200">
                        <span>你正在查看历史版本（{viewingHistoryRel.split('/').pop()}），当前最新稿不会被覆盖。</span>
                        <button
                          type="button"
                          onClick={() => {
                            setViewingHistoryRel('');
                            setHistoryFileContent('');
                          }}
                          className="underline underline-offset-2 font-medium shrink-0"
                        >
                          回到当前最新版
                        </button>
                      </div>
                    )}

                    {loadingHistoryFile ? (
                      <div className="py-10 flex items-center justify-center gap-2 text-xs text-zinc-400">
                        <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
                        读取历史版本中…
                      </div>
                    ) : (
                      <div className="max-h-[56vh] overflow-y-auto pr-1">
                        <MarkdownRenderer content={currentScriptText} readOnly />
                      </div>
                    )}

                    {/* 底部明确确认操作栏 */}
                    <div className="pt-3 border-t border-zinc-800/80 flex items-center justify-between gap-3 flex-wrap">
                      <div className="text-xs text-zinc-400">
                        {isScriptConfirmed ? (
                          <span className="text-emerald-300">
                            ✓ 已确认当前版本（{guided?.scriptConfirmation?.confirmedVersion || artifacts?.currentScriptVersion}）。若继续对话修改剧本，新版会重新进入待确认。
                          </span>
                        ) : (
                          <span>
                            满意可直接点右侧确认按钮，或在总导演对话窗说“剧本可以了”；想改哪里直接发消息即可。
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        {!isScriptConfirmed && (
                          <button
                            type="button"
                            onClick={() => setViewStage('character')}
                            className="h-8 px-3 rounded-lg border border-zinc-700 hover:border-zinc-500 text-zinc-300 text-xs font-medium"
                          >
                            提前查看第 4 步资料
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={Boolean(busyText) || isViewingOldVersion}
                          onClick={() =>
                            isScriptConfirmed ? setViewStage('character') : void handleConfirmScript()
                          }
                          className={`h-9 px-4 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50 ${
                            isScriptConfirmed
                              ? 'bg-emerald-500/20 border border-emerald-400/50 text-emerald-100 hover:bg-emerald-500/30'
                              : 'bg-amber-500 hover:bg-amber-400 text-zinc-950'
                          }`}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {isScriptConfirmed ? '已确认，进入定角色' : '剧本确认完成，进入定角色'}
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}

          {/* ---------- 阶段 4：定角色（后台队列批量生图 + 跨页面同步 + 可视化资产工作区） ---------- */}
          {!loadingState && viewStage === 'character' && (
            <div className="space-y-4">
              {/* 上游剧本同步、全项目批量生成与确认门槛 */}
              <div className="rounded-2xl spotlight-card p-4 space-y-3">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-zinc-100">第 4 步 · 角色、场景与道具视觉资产工作区</span>
                      {artifacts?.assetSyncStatus === 'synced' && guided?.extractedAssets && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-[11px] text-emerald-300">
                          已同步自剧本 {guided.extractedAssets.sourceScriptVersion}
                        </span>
                      )}
                      {artifacts?.assetSyncStatus === 'stale' && guided?.extractedAssets && (
                        <span className="px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/50 text-[11px] text-amber-200">
                          待更新：当前资料来自旧版 {guided.extractedAssets.sourceScriptVersion}（最新剧本为 {artifacts.currentScriptVersion}）
                        </span>
                      )}
                      {artifacts?.assetSyncStatus === 'none' && (
                        <span className="px-2 py-0.5 rounded-full bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-300">
                          尚未从剧本提取资料
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-zinc-400 leading-relaxed">
                      {guided?.extractedAssets
                        ? `资料来源：${guided.extractedAssets.sourceScriptRel}（${guided.extractedAssets.sourceScriptVersion}） · 提取时间：${new Date(guided.extractedAssets.extractedAt).toLocaleString()}`
                        : '即使第 3 步剧本尚未最终确认，你也可以立即提取并提前查看角色、场景、道具及设计要求。'}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap shrink-0">
                    {guided?.extractedAssets && isScriptConfirmed && (
                      <button
                        type="button"
                        disabled={enqueuingTasks}
                        onClick={() => void handleBatchGenerateAll()}
                        className="h-8 px-3.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        {enqueuingTasks ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                        批量生成全部待生成资产
                      </button>
                    )}
                    {guided?.scriptRel && (
                      <button
                        type="button"
                        disabled={extractingAssets || Boolean(busyText)}
                        onClick={() => void handleExtractAssets()}
                        className="h-8 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        {extractingAssets ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                        {artifacts?.assetSyncStatus === 'stale'
                          ? `按新版 ${artifacts.currentScriptVersion} 更新资料`
                          : guided.extractedAssets
                            ? '重新提取资料'
                            : `提取当前剧本资料 (${artifacts?.currentScriptVersion || 'v01'})`}
                      </button>
                    )}
                    {guided && (
                      <button
                        type="button"
                        onClick={() => onSwitchToWorkbench('S4')}
                        className="h-8 px-3 rounded-lg border border-zinc-700 hover:border-amber-400/50 text-zinc-200 text-xs"
                      >
                        专业工作台 S4
                      </button>
                    )}
                  </div>
                </div>

                {guided?.scriptRel && !isScriptConfirmed && (
                  <div className="rounded-xl border border-amber-500/35 bg-amber-500/[0.08] px-3.5 py-2.5 flex items-center justify-between gap-2 flex-wrap text-xs">
                    <div className="flex items-center gap-2 text-amber-100">
                      <Lock className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                      <span>
                        当前剧本状态为「{scriptConfirmMeta.label}」：你可以自由查看和更新本页全部角色/场景/道具资料；确认剧本后即可解锁单个与批量正式生图。
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setViewStage('script')}
                      className="h-7 px-2.5 rounded-md bg-amber-500/25 hover:bg-amber-500/35 border border-amber-400/50 text-amber-100 font-medium shrink-0"
                    >
                      去第 3 步确认剧本
                    </button>
                  </div>
                )}
              </div>

              {/* 跨页面共享的服务端持久化生图任务队列面板 */}
              {guided && (
                <AssetTaskQueuePanel
                  project={guided.projectName}
                  onTasksChange={(tasks, summary) => {
                    setAssetTasks(tasks);
                    setAssetTaskSummary(summary);
                  }}
                  onTaskSucceeded={() => {
                    void fetchGuidedState(guided.projectName, false);
                  }}
                  onNotify={onNotify}
                />
              )}

              {!guided?.scriptRel ? (
                <div className="rounded-2xl spotlight-card p-8 text-center space-y-3">
                  <div className="text-xs text-zinc-400">还没有第 1 集剧本，请先完成前 3 步再提取角色与场景。</div>
                  <button
                    type="button"
                    onClick={() => setViewStage('story')}
                    className="h-8 px-3.5 rounded-lg bg-amber-500 text-zinc-950 text-xs font-semibold"
                  >
                    回到第 2 步
                  </button>
                </div>
              ) : !guided.extractedAssets ? (
                <div className="space-y-4">
                  {/* P1-1：老项目自动发现磁盘已有资产（角色/场景/道具/待确认归属），无需先提取即可直接查看与设定稿 */}
                  {(() => {
                    const disc = artifacts?.discoveredAssets;
                    const hasDiskAssets = Boolean(
                      disc &&
                        (disc.characters.length > 0 ||
                          disc.scenes.length > 0 ||
                          disc.props.length > 0 ||
                          disc.unassigned.length > 0),
                    );
                    if (!hasDiskAssets || !disc) {
                      return (
                        <div className="rounded-2xl spotlight-card p-8 text-center space-y-3">
                          <div className="text-sm font-medium text-zinc-200">
                            已检测到剧本 {guided.scriptRel}（{artifacts?.currentScriptVersion}）
                          </div>
                          <p className="text-xs text-zinc-400 max-w-md mx-auto leading-relaxed">
                            点击下方按钮，AI 会直接从当前版本剧本中真实提取角色资料、角色关系、场景与关键道具，绝不虚构占位内容。
                          </p>
                          <button
                            type="button"
                            disabled={extractingAssets}
                            onClick={() => void handleExtractAssets()}
                            className="h-9 px-4 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
                          >
                            {extractingAssets ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                            {extractingAssets ? '正在从剧本提取角色与场景…' : '立即提取当前剧本的角色与场景'}
                          </button>
                        </div>
                      );
                    }

                    const renderDiscoveredSection = (
                      title: string,
                      groups: GuidedDiscoveredAssetGroupView[],
                      accent: string,
                    ) => {
                      if (groups.length === 0) return null;
                      return (
                        <div className="rounded-2xl spotlight-card p-4 space-y-3">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <h3 className="text-xs font-semibold text-zinc-200">
                              {title}（自动发现 {groups.length} 组磁盘已有资产）
                            </h3>
                            <span className="text-[11px] text-zinc-500">直接读取磁盘原文件 · 不重复生图 · 不覆盖旧图</span>
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            {groups.map((grp) => {
                              const adopted = grp.adoptedRel
                                ? grp.images.find((x) => x.rel === grp.adoptedRel) || null
                                : null;
                              const cover = adopted || grp.images[0];
                              return (
                                <div
                                  key={`${grp.assetType}:${grp.id}`}
                                  className="rounded-xl border border-zinc-800/90 bg-[#10121B]/80 overflow-hidden flex flex-col"
                                >
                                  <div
                                    onClick={() => setInspectAsset({ type: 'discovered', group: grp })}
                                    className="relative aspect-[16/10] w-full bg-[#090A0F] border-b border-zinc-800/80 flex items-center justify-center overflow-hidden cursor-pointer group"
                                  >
                                    {cover && (
                                      <img
                                        src={mediaUrl(guided.projectName, cover.rel)}
                                        alt={`${grp.id} ${grp.name}`}
                                        className="w-full h-full object-contain group-hover:scale-[1.02] transition-transform"
                                      />
                                    )}
                                    <span className={`absolute top-2 left-2 px-2 py-0.5 rounded bg-black/75 border border-zinc-700 font-mono text-[10px] ${accent}`}>
                                      {grp.id}
                                    </span>
                                    <span
                                      className={`absolute top-2 right-2 px-2 py-0.5 rounded text-[10px] font-medium border inline-flex items-center gap-1 ${
                                        adopted
                                          ? 'bg-amber-500/25 border-amber-400/60 text-amber-200'
                                          : 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                                      }`}
                                    >
                                      {adopted ? (
                                        <>
                                          <Star className="w-2.5 h-2.5 fill-amber-300 text-amber-300" />
                                          已定稿 · {grp.images.length} 版
                                        </>
                                      ) : (
                                        `磁盘已有 ${grp.images.length} 版`
                                      )}
                                    </span>
                                  </div>
                                  <div className="p-3 flex items-center justify-between gap-2 text-xs">
                                    <div className="min-w-0">
                                      <div className="font-semibold text-zinc-100 truncate">{grp.name}</div>
                                      <div className="text-[11px] text-zinc-400 truncate">
                                        {adopted ? `定稿：${adopted.name}` : `最新：${cover?.name || ''}`}
                                      </div>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => setInspectAsset({ type: 'discovered', group: grp })}
                                      className="h-7 px-2.5 rounded-md border border-amber-400/50 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 text-[11px] font-medium shrink-0"
                                    >
                                      查看 / 设定稿
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    };

                    return (
                      <>
                        <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/[0.07] px-4 py-3 flex items-center justify-between gap-2 flex-wrap text-xs">
                          <span className="text-emerald-200">
                            已自动发现项目磁盘中现有的视觉资产：角色 {disc.characters.length} 组 · 场景 {disc.scenes.length} 组 · 道具 {disc.props.length} 组
                            {disc.unassigned.length > 0 ? ` · 待确认归属 ${disc.unassigned.length} 张` : ''}。点击任意卡片可查看历史版本并「设为最终选用」。
                          </span>
                          <button
                            type="button"
                            disabled={extractingAssets}
                            onClick={() => void handleExtractAssets()}
                            className="h-7 px-3 rounded-md border border-zinc-700 hover:border-amber-400/50 text-zinc-200 text-[11px] shrink-0"
                          >
                            {extractingAssets ? '提取中…' : '按需补充剧本文字设定'}
                          </button>
                        </div>

                        {renderDiscoveredSection('角色视觉资产', disc.characters, 'text-amber-300')}
                        {renderDiscoveredSection('场景视觉资产', disc.scenes, 'text-cyan-300')}
                        {renderDiscoveredSection('道具视觉资产', disc.props, 'text-emerald-300')}

                        {disc.unassigned.length > 0 && (
                          <div className="rounded-2xl spotlight-card p-4 space-y-3">
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <h3 className="text-xs font-semibold text-amber-200">
                                待确认归属图片（{disc.unassigned.length} 张）
                              </h3>
                              <span className="text-[11px] text-zinc-400">
                                含双人合图或非标准编号文件，系统绝不猜测映射，原样保留路径
                              </span>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                              {disc.unassigned.map((u) => (
                                <div key={u.rel} className="rounded-xl border border-zinc-800 bg-[#0D0F17] overflow-hidden">
                                  <div className="aspect-[16/10] bg-black flex items-center justify-center overflow-hidden">
                                    <img
                                      src={mediaUrl(guided.projectName, u.rel)}
                                      alt={u.name}
                                      className="w-full h-full object-contain"
                                    />
                                  </div>
                                  <div className="p-2 space-y-0.5 text-[11px]">
                                    <div className="text-zinc-200 truncate" title={u.name}>{u.name}</div>
                                    <div className="text-[10px] text-zinc-500 truncate">{u.rel} · 待确认归属</div>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>
              ) : (
                <>
                  {/* 1. 角色视觉资产卡片网格 */}
                  <div className="rounded-2xl spotlight-card p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <h3 className="text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5">
                        <Users className="w-3.5 h-3.5 text-amber-400" />
                        角色视觉资产（{guided.extractedAssets.characters.length}）
                      </h3>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-zinc-500">来源：{guided.extractedAssets.sourceScriptVersion}</span>
                        <button
                          type="button"
                          disabled={enqueuingTasks || !isScriptConfirmed}
                          onClick={() => void handleBatchGenerateByType('character')}
                          className="h-7 px-2.5 rounded-md border border-amber-400/50 bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-40 text-amber-200 text-[11px] font-medium inline-flex items-center gap-1"
                        >
                          <Sparkles className="w-3 h-3" />
                          批量生成全部待生成角色
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {guided.extractedAssets.characters.map((ch) => {
                        const imgs = matchAssetImages(artifacts?.assetImages?.characters || [], ch.id, ch.name);
                        const { adoptedImg } = resolveAdoptedAssetImage(ch.id, imgs, artifacts?.stars);
                        const cover = adoptedImg || imgs[0];
                        const latestTask = latestTaskByAsset.get(`character:${ch.id}`);
                        const isActiveTask =
                          latestTask &&
                          (latestTask.status === 'pending' || latestTask.status === 'queued' || latestTask.status === 'running');
                        const taskMeta = latestTask ? taskStatusLabel(latestTask.status) : null;
                        return (
                          <div
                            key={ch.id}
                            className="rounded-xl border border-zinc-800/90 bg-[#10121B]/80 overflow-hidden flex flex-col"
                          >
                            <div
                              onClick={() => setInspectAsset({ type: 'character', item: ch })}
                              className="relative aspect-[16/10] w-full bg-[#090A0F] border-b border-zinc-800/80 flex items-center justify-center overflow-hidden cursor-pointer group"
                            >
                              {cover ? (
                                <img
                                  src={mediaUrl(guided.projectName, cover.rel)}
                                  alt={`${ch.id} ${ch.name}`}
                                  className="w-full h-full object-contain group-hover:scale-[1.02] transition-transform"
                                />
                              ) : (
                                <div className="flex flex-col items-center gap-1.5 text-zinc-500 px-4 text-center">
                                  {isActiveTask ? (
                                    <Loader2 className="w-6 h-6 animate-spin text-amber-400" />
                                  ) : (
                                    <ImageIcon className="w-6 h-6 text-zinc-600" />
                                  )}
                                  <span className="text-[11px]">
                                    {isActiveTask ? `后台${taskMeta?.label}…` : '待生成角色定妆图'}
                                  </span>
                                </div>
                              )}
                              <span className="absolute top-2 left-2 px-2 py-0.5 rounded bg-black/75 border border-zinc-700 font-mono text-[10px] text-amber-300">
                                {ch.id}
                              </span>
                              <span
                                className={`absolute top-2 right-2 px-2 py-0.5 rounded text-[10px] font-medium border ${
                                  taskMeta && latestTask?.status !== 'succeeded'
                                    ? taskMeta.badge
                                    : cover
                                      ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                                      : 'bg-zinc-900/85 border-zinc-700 text-zinc-400'
                                }`}
                              >
                                {taskMeta && latestTask?.status !== 'succeeded'
                                  ? taskMeta.label
                                  : cover
                                    ? `已生成 ${imgs.length} 张`
                                    : '待生成'}
                              </span>
                            </div>

                            <div className="p-3.5 space-y-2 flex-1 flex flex-col justify-between">
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setInspectAsset({ type: 'character', item: ch })}
                                    className="text-sm font-semibold text-zinc-100 hover:text-amber-300 text-left truncate"
                                  >
                                    {ch.name}
                                  </button>
                                  <span className="text-[11px] text-zinc-400 shrink-0">{ch.role}</span>
                                </div>
                                <p className="text-[11px] text-zinc-300 line-clamp-2 leading-relaxed">
                                  <span className="text-zinc-500">外貌与服装：</span>
                                  {ch.appearance} {ch.costume}
                                </p>
                                <p className="text-[11px] text-amber-100/85 line-clamp-2 leading-relaxed">
                                  <span className="text-zinc-500">设计要求：</span>
                                  {ch.designRequirements}
                                </p>
                              </div>

                              {(latestTask?.status === 'failed' || latestTask?.status === 'interrupted') && latestTask.error && (
                                <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-2.5 py-1.5 text-[11px] text-rose-200 leading-snug">
                                  {latestTask.status === 'interrupted' ? '任务中断：' : '生成失败：'}
                                  {latestTask.error}
                                </div>
                              )}

                              <div className="pt-2 flex items-center justify-between gap-2 border-t border-zinc-800/70">
                                <button
                                  type="button"
                                  onClick={() => setInspectAsset({ type: 'character', item: ch })}
                                  className="text-[11px] text-zinc-400 hover:text-zinc-100 underline underline-offset-2"
                                >
                                  详情 / 历史版本
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(isActiveTask) || !isScriptConfirmed}
                                  onClick={() =>
                                    void handleEnqueueAssets(
                                      [
                                        {
                                          assetType: 'character',
                                          assetId: ch.id,
                                          assetName: ch.name,
                                          prompt: ch.imagePrompt || `${ch.name}，${ch.appearance}，${ch.costume}`,
                                        },
                                      ],
                                      `角色 ${ch.name}`,
                                    )
                                  }
                                  className="h-7 px-2.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-[11px] font-semibold inline-flex items-center gap-1"
                                >
                                  {isActiveTask ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                                  {isActiveTask
                                    ? taskMeta?.label
                                    : latestTask?.status === 'failed' || latestTask?.status === 'interrupted'
                                      ? '重试生成'
                                      : cover
                                        ? '再生成一张'
                                        : '生成角色图'}
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* 2. 场景视觉资产卡片网格 */}
                  <div className="rounded-2xl spotlight-card p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <h3 className="text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5">
                        <MapPin className="w-3.5 h-3.5 text-cyan-400" />
                        场景视觉资产（{guided.extractedAssets.scenes.length}）
                      </h3>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-zinc-500">来源：{guided.extractedAssets.sourceScriptVersion}</span>
                        <button
                          type="button"
                          disabled={enqueuingTasks || !isScriptConfirmed}
                          onClick={() => void handleBatchGenerateByType('scene')}
                          className="h-7 px-2.5 rounded-md border border-cyan-400/50 bg-cyan-500/15 hover:bg-cyan-500/25 disabled:opacity-40 text-cyan-200 text-[11px] font-medium inline-flex items-center gap-1"
                        >
                          <Sparkles className="w-3 h-3" />
                          批量生成全部待生成场景
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {guided.extractedAssets.scenes.map((sc) => {
                        const imgs = matchAssetImages(artifacts?.assetImages?.scenes || [], sc.id, sc.name);
                        const { adoptedImg } = resolveAdoptedAssetImage(sc.id, imgs, artifacts?.stars);
                        const cover = adoptedImg || imgs[0];
                        const latestTask = latestTaskByAsset.get(`scene:${sc.id}`);
                        const isActiveTask =
                          latestTask &&
                          (latestTask.status === 'pending' || latestTask.status === 'queued' || latestTask.status === 'running');
                        const taskMeta = latestTask ? taskStatusLabel(latestTask.status) : null;
                        return (
                          <div
                            key={sc.id}
                            className="rounded-xl border border-zinc-800/90 bg-[#10121B]/80 overflow-hidden flex flex-col"
                          >
                            <div
                              onClick={() => setInspectAsset({ type: 'scene', item: sc })}
                              className="relative aspect-[16/10] w-full bg-[#090A0F] border-b border-zinc-800/80 flex items-center justify-center overflow-hidden cursor-pointer group"
                            >
                              {cover ? (
                                <img
                                  src={mediaUrl(guided.projectName, cover.rel)}
                                  alt={`${sc.id} ${sc.name}`}
                                  className="w-full h-full object-contain group-hover:scale-[1.02] transition-transform"
                                />
                              ) : (
                                <div className="flex flex-col items-center gap-1.5 text-zinc-500 px-4 text-center">
                                  {isActiveTask ? (
                                    <Loader2 className="w-6 h-6 animate-spin text-cyan-400" />
                                  ) : (
                                    <ImageIcon className="w-6 h-6 text-zinc-600" />
                                  )}
                                  <span className="text-[11px]">
                                    {isActiveTask ? `后台${taskMeta?.label}…` : '待生成场景概念图'}
                                  </span>
                                </div>
                              )}
                              <span className="absolute top-2 left-2 px-2 py-0.5 rounded bg-black/75 border border-zinc-700 font-mono text-[10px] text-cyan-300">
                                {sc.id}
                              </span>
                              <span
                                className={`absolute top-2 right-2 px-2 py-0.5 rounded text-[10px] font-medium border ${
                                  taskMeta && latestTask?.status !== 'succeeded'
                                    ? taskMeta.badge
                                    : cover
                                      ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                                      : 'bg-zinc-900/85 border-zinc-700 text-zinc-400'
                                }`}
                              >
                                {taskMeta && latestTask?.status !== 'succeeded'
                                  ? taskMeta.label
                                  : cover
                                    ? `已生成 ${imgs.length} 张`
                                    : '待生成'}
                              </span>
                            </div>

                            <div className="p-3.5 space-y-2 flex-1 flex flex-col justify-between">
                              <div className="space-y-1.5">
                                <button
                                  type="button"
                                  onClick={() => setInspectAsset({ type: 'scene', item: sc })}
                                  className="text-sm font-semibold text-zinc-100 hover:text-cyan-300 text-left truncate block w-full"
                                >
                                  {sc.name}
                                </button>
                                <p className="text-[11px] text-zinc-400">{sc.timeAndPlace}</p>
                                <p className="text-[11px] text-zinc-300 line-clamp-2 leading-relaxed">
                                  <span className="text-zinc-500">场景设计要求：</span>
                                  {sc.designRequirements}
                                </p>
                              </div>

                              {(latestTask?.status === 'failed' || latestTask?.status === 'interrupted') && latestTask.error && (
                                <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-2.5 py-1.5 text-[11px] text-rose-200 leading-snug">
                                  {latestTask.status === 'interrupted' ? '任务中断：' : '生成失败：'}
                                  {latestTask.error}
                                </div>
                              )}

                              <div className="pt-2 flex items-center justify-between gap-2 border-t border-zinc-800/70">
                                <button
                                  type="button"
                                  onClick={() => setInspectAsset({ type: 'scene', item: sc })}
                                  className="text-[11px] text-zinc-400 hover:text-zinc-100 underline underline-offset-2"
                                >
                                  详情 / 历史版本
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(isActiveTask) || !isScriptConfirmed}
                                  onClick={() =>
                                    void handleEnqueueAssets(
                                      [
                                        {
                                          assetType: 'scene',
                                          assetId: sc.id,
                                          assetName: sc.name,
                                          prompt: sc.imagePrompt || `${sc.name}，${sc.timeAndPlace}，${sc.atmosphere}`,
                                        },
                                      ],
                                      `场景 ${sc.name}`,
                                    )
                                  }
                                  className="h-7 px-2.5 rounded-md bg-cyan-500 hover:bg-cyan-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-[11px] font-semibold inline-flex items-center gap-1"
                                >
                                  {isActiveTask ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                                  {isActiveTask
                                    ? taskMeta?.label
                                    : latestTask?.status === 'failed' || latestTask?.status === 'interrupted'
                                      ? '重试生成'
                                      : cover
                                        ? '再生成一张'
                                        : '生成场景图'}
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* 3. 道具视觉资产（支持单项/批量生成与详情）与角色关系 */}
                  <div className="rounded-2xl spotlight-card p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <h3 className="text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5">
                        <Package className="w-3.5 h-3.5 text-emerald-400" />
                        关键道具资产（{guided.extractedAssets.props.length}）
                      </h3>
                      {guided.extractedAssets.props.length > 0 && (
                        <button
                          type="button"
                          disabled={enqueuingTasks || !isScriptConfirmed}
                          onClick={() => void handleBatchGenerateByType('prop')}
                          className="h-7 px-2.5 rounded-md border border-emerald-400/50 bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-40 text-emerald-200 text-[11px] font-medium inline-flex items-center gap-1"
                        >
                          <Sparkles className="w-3 h-3" />
                          批量生成全部待生成道具
                        </button>
                      )}
                    </div>

                    {guided.extractedAssets.props.length === 0 ? (
                      <div className="text-xs text-zinc-500">当前剧本暂未提取出关键道具。</div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {guided.extractedAssets.props.map((pr) => {
                          const imgs = matchAssetImages(artifacts?.assetImages?.props || [], pr.id, pr.name);
                          const { adoptedImg } = resolveAdoptedAssetImage(pr.id, imgs, artifacts?.stars);
                          const cover = adoptedImg || imgs[0];
                          const latestTask = latestTaskByAsset.get(`prop:${pr.id}`);
                          const isActiveTask =
                            latestTask &&
                            (latestTask.status === 'pending' || latestTask.status === 'queued' || latestTask.status === 'running');
                          const taskMeta = latestTask ? taskStatusLabel(latestTask.status) : null;
                          return (
                            <div
                              key={pr.id}
                              className="rounded-xl border border-zinc-800/90 bg-[#0F111A] p-3 space-y-2 flex flex-col justify-between"
                            >
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setInspectAsset({ type: 'prop', item: pr })}
                                    className="text-xs font-semibold text-zinc-100 hover:text-emerald-300 truncate text-left"
                                  >
                                    <span className="font-mono text-[10px] text-emerald-400 mr-1.5">{pr.id}</span>
                                    {pr.name}
                                  </button>
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] border shrink-0 ${
                                      taskMeta && latestTask?.status !== 'succeeded'
                                        ? taskMeta.badge
                                        : cover
                                          ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                                          : 'bg-zinc-900 border-zinc-700 text-zinc-400'
                                    }`}
                                  >
                                    {taskMeta && latestTask?.status !== 'succeeded'
                                      ? taskMeta.label
                                      : cover
                                        ? `已生成 ${imgs.length} 张`
                                        : '待生成'}
                                  </span>
                                </div>
                                {cover && (
                                  <div
                                    onClick={() => setInspectAsset({ type: 'prop', item: pr })}
                                    className="aspect-[16/9] rounded-lg overflow-hidden bg-black border border-zinc-800 cursor-pointer"
                                  >
                                    <img
                                      src={mediaUrl(guided.projectName, cover.rel)}
                                      alt={pr.name}
                                      className="w-full h-full object-contain"
                                    />
                                  </div>
                                )}
                                <div className="text-[11px] text-zinc-400">{pr.usage}</div>
                                {pr.designRequirements && (
                                  <div className="text-[11px] text-zinc-300">要求：{pr.designRequirements}</div>
                                )}
                                {(latestTask?.status === 'failed' || latestTask?.status === 'interrupted') && latestTask.error && (
                                  <div className="text-[11px] text-rose-300">失败：{latestTask.error}</div>
                                )}
                              </div>

                              <div className="pt-2 border-t border-zinc-800/70 flex items-center justify-between gap-2">
                                <button
                                  type="button"
                                  onClick={() => setInspectAsset({ type: 'prop', item: pr })}
                                  className="text-[11px] text-zinc-400 hover:text-zinc-100 underline underline-offset-2"
                                >
                                  查看详情
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(isActiveTask) || !isScriptConfirmed}
                                  onClick={() =>
                                    void handleEnqueueAssets(
                                      [
                                        {
                                          assetType: 'prop',
                                          assetId: pr.id,
                                          assetName: pr.name,
                                          prompt: `${pr.name}，${pr.usage}，${pr.designRequirements}，单件道具高清展示图，干净背景，写实电影光影`,
                                        },
                                      ],
                                      `道具 ${pr.name}`,
                                    )
                                  }
                                  className="h-7 px-2.5 rounded-md bg-emerald-500 hover:bg-emerald-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-[11px] font-semibold inline-flex items-center gap-1"
                                >
                                  {isActiveTask ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                                  {isActiveTask ? taskMeta?.label : cover ? '再生成一张' : '生成道具图'}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* 4. 角色关系 */}
                  <div className="rounded-2xl spotlight-card p-4 space-y-2.5">
                    <h3 className="text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5 text-amber-400" />
                      角色关系（{guided.extractedAssets.relations.length}）
                    </h3>
                    {guided.extractedAssets.relations.length === 0 ? (
                      <div className="text-xs text-zinc-500">当前剧本暂未提取出显式角色关系。</div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        {guided.extractedAssets.relations.map((r, i) => (
                          <div
                            key={i}
                            className="rounded-lg border border-zinc-800/80 bg-[#0F111A] px-3 py-2 text-xs leading-relaxed"
                          >
                            <div className="font-medium text-amber-200">
                              {r.from} ↔ {r.to}
                            </div>
                            <div className="text-zinc-300 mt-0.5">{r.relation}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* ---------- 第 5 阶段：准备拍摄（P1-1~P1-5 完整生产闭环：分镜与分镜图 / 完整提示词包 / 成片工作区与 MP4 导出） ---------- */}
          {!loadingState && viewStage === 'shooting' && guided && (
            <Stage5ProductionWorkspace
              project={guided.projectName}
              isScriptConfirmed={isScriptConfirmed}
              storyboardFiles={artifacts?.shootingAssets?.storyboardFiles || []}
              storyboardTableRaw={artifacts?.shootingAssets?.storyboardTableRaw || ''}
              onSwitchToWorkbench={onSwitchToWorkbench}
              onRefreshParent={async () => {
                await fetchGuidedState(guided.projectName, false);
              }}
              onNotify={onNotify}
            />
          )}
        </section>

        {/* ================= 右栏：唯一 AI 总导演对话窗（大屏右侧常驻，窄屏不遮挡主区） ================= */}
        <aside className="xl:col-span-3 min-w-0">
          <div className="rounded-2xl spotlight-card flex flex-col h-[460px] xl:h-[calc(100vh-146px)] xl:sticky xl:top-[72px] overflow-hidden">
            <div className="px-4 py-3 border-b border-zinc-800/90 bg-[#11131C]/80 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-7 h-7 rounded-full bg-amber-500/20 border border-amber-400/50 flex items-center justify-center shrink-0">
                  <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-zinc-100 truncate">AI 总导演</div>
                  <div className="text-[11px] text-zinc-400 truncate">
                    {creatingNew || !guided
                      ? '第 1 步 · 聊想法'
                      : `${guided.projectName} · ${FIVE_STAGES.find((s) => s.id === viewStage)?.label || ''}`}
                  </div>
                </div>
              </div>
              <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-[10px] text-emerald-300 shrink-0">
                全程陪跑
              </span>
            </div>

            <div ref={chatScrollRef} className="flex-1 overflow-y-auto p-3.5 space-y-3">
              {displayedMessages.map((m, idx) => (
                <div
                  key={`${m.at}-${idx}`}
                  className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[92%] rounded-2xl px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap break-words ${
                      m.role === 'user'
                        ? 'bg-amber-500/20 border border-amber-400/45 text-amber-50 rounded-br-sm'
                        : 'bg-[#171925] border border-zinc-800 text-zinc-200 rounded-bl-sm'
                    }`}
                  >
                    {m.text}
                  </div>
                </div>
              ))}

              {busyText && (
                <div className="rounded-2xl bg-[#171925] border border-amber-500/30 px-3 py-2.5 text-xs text-amber-100/90 flex items-start gap-2">
                  <Loader2 className="w-4 h-4 animate-spin text-amber-400 shrink-0 mt-0.5" />
                  <span className="leading-relaxed">{busyText}</span>
                </div>
              )}
            </div>

            {quickChips.length > 0 && !busyText && (
              <div className="px-3 pb-2 flex flex-wrap gap-1.5">
                {quickChips.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => handleSendChat(chip)}
                    className="px-2.5 py-1 rounded-full border border-zinc-700/80 bg-[#12141E] hover:border-amber-400/60 hover:text-amber-200 text-[11px] text-zinc-300 text-left transition-colors"
                  >
                    {chip}
                  </button>
                ))}
              </div>
            )}

            <div className="p-3 border-t border-zinc-800/90 bg-[#0D0E14]/90 flex items-end gap-2">
              <textarea
                rows={2}
                value={chatInput}
                disabled={Boolean(busyText)}
                onChange={(e) => setChatInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSendChat();
                  }
                }}
                placeholder={inputPlaceholder}
                className="flex-1 min-w-0 rounded-xl px-3 py-2 text-xs leading-relaxed resize-none spotlight-input disabled:opacity-60"
              />
              <button
                type="button"
                disabled={!chatInput.trim() || Boolean(busyText)}
                onClick={() => handleSendChat()}
                className="h-9 px-3 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1 shrink-0 transition-colors"
              >
                {busyText ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                发送
              </button>
            </div>
          </div>
        </aside>
      </div>

      {/* 阶段 4 独立资产详情抽屉：通过 createPortal 挂载到 document.body，彻底脱离父级层叠上下文，绝不被 AI 输入框或顶栏遮挡 */}
      {inspectAsset &&
        guided &&
        createPortal(
          (() => {
            const isDiscovered = inspectAsset.type === 'discovered';
            const assetType: AssetTaskType = isDiscovered ? inspectAsset.group.assetType : inspectAsset.type;
            const assetId = isDiscovered ? inspectAsset.group.id : inspectAsset.item.id;
            const assetName = isDiscovered ? inspectAsset.group.name : inspectAsset.item.name;
            const typeLabel = assetType === 'character' ? '角色资产' : assetType === 'scene' ? '场景资产' : '道具资产';
            const rawPool =
              assetType === 'character'
                ? artifacts?.assetImages?.characters || []
                : assetType === 'scene'
                  ? artifacts?.assetImages?.scenes || []
                  : artifacts?.assetImages?.props || [];
            const images = isDiscovered
              ? inspectAsset.group.images
              : matchAssetImages(rawPool, assetId, assetName);
            const { adoptedImg, starGroupKey } = resolveAdoptedAssetImage(assetId, images, artifacts?.stars);
            const effectiveStarKey = isDiscovered ? inspectAsset.group.starGroupKey : starGroupKey;
            const relatedTasks = assetTasks
              .filter((t) => t.assetType === assetType && t.assetId === assetId)
              .reverse();
            const latestTask = relatedTasks[0];
            const taskMeta = latestTask ? taskStatusLabel(latestTask.status) : null;
            const promptText = isDiscovered
              ? `${assetId} ${assetName}（磁盘已有历史资产，未绑定新提示词）`
              : inspectAsset.type === 'prop'
                ? `${inspectAsset.item.name}，${inspectAsset.item.usage}，${inspectAsset.item.designRequirements}`
                : inspectAsset.item.imagePrompt;

            return (
              <div
                className="fixed inset-0 z-[120] bg-black/75 backdrop-blur-sm flex justify-end"
                onClick={() => setInspectAsset(null)}
              >
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-label={`${assetId} ${assetName} 详情`}
                  className="w-full max-w-xl h-full bg-[#10121B] border-l border-zinc-700/90 shadow-2xl flex flex-col overflow-hidden"
                  onClick={(e) => e.stopPropagation()}
                >
                  {/* 抽屉固定顶栏 */}
                  <div className="px-5 py-4 border-b border-zinc-800 flex items-start justify-between gap-3 shrink-0 bg-[#121420]">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-mono text-xs">
                          {assetId}
                        </span>
                        <span className="px-2 py-0.5 rounded border border-zinc-700 bg-zinc-900 text-[11px] text-zinc-300">
                          {typeLabel}
                        </span>
                        {taskMeta && (
                          <span className={`px-2 py-0.5 rounded border text-[11px] ${taskMeta.badge}`}>
                            任务：{taskMeta.label}
                          </span>
                        )}
                      </div>
                      <h3 className="text-base font-semibold text-zinc-100 truncate">{assetName}</h3>
                      <div className="text-[11px] text-zinc-400">
                        来源剧本：{guided.extractedAssets?.sourceScriptRel}（{guided.extractedAssets?.sourceScriptVersion}）
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setInspectAsset(null)}
                      aria-label="关闭详情"
                      className="h-8 w-8 rounded-lg border border-zinc-700 text-zinc-300 hover:text-white hover:bg-zinc-800 inline-flex items-center justify-center shrink-0"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {/* 独立滚动内容区（窄窗口下可顺畅滚动，绝不被外部元素覆盖） */}
                  <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs leading-relaxed">
                    {/* 任务状态与真实错误信息 */}
                    {latestTask && (
                      <div className="rounded-xl border border-zinc-800 bg-[#0B0D14] p-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="font-semibold text-zinc-200">最近一次生成任务</span>
                          <span className="font-mono text-[10px] text-zinc-500">{latestTask.taskId}</span>
                        </div>
                        <div className="text-[11px] text-zinc-400">
                          状态：{taskMeta?.label} · 更新于 {new Date(latestTask.updatedAt).toLocaleString()}
                          {latestTask.engine ? ` · 引擎：${latestTask.engine}` : ''}
                        </div>
                        {latestTask.error && (
                          <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-2.5 py-1.5 text-[11px] text-rose-200 flex items-center justify-between gap-2 flex-wrap">
                            <span>{latestTask.error}</span>
                            <button
                              type="button"
                              onClick={() => {
                                void apiRetryAssetTasks(guided.projectName, { taskId: latestTask.taskId })
                                  .then((res) => {
                                    setAssetTasks(res.tasks);
                                    setAssetTaskSummary(res.summary);
                                    onNotify('已重新提交到后台生图队列');
                                  })
                                  .catch((e) => onNotify(e instanceof Error ? e.message : '重试失败'));
                              }}
                              className="h-6 px-2 rounded bg-amber-500 text-zinc-950 font-semibold inline-flex items-center gap-1 shrink-0"
                            >
                              <RotateCcw className="w-3 h-3" />
                              重试
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {/* 已生成图片与历史版本（支持设为最终选用 / 定稿，与专业工作台 stars 同步，绝不删旧图） */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="text-xs font-semibold text-zinc-200">
                          已生成图片与历史版本（共 {images.length} 版）
                        </div>
                        {adoptedImg ? (
                          <span className="text-[11px] text-amber-300 inline-flex items-center gap-1">
                            <Star className="w-3 h-3 fill-amber-300 text-amber-300" />
                            当前最终选用：{adoptedImg.name}
                          </span>
                        ) : (
                          <span className="text-[11px] text-zinc-500">尚未指定最终选用版本（定稿）</span>
                        )}
                      </div>
                      {images.length > 0 ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {images.map((img, i) => {
                            const isAdopted = adoptedImg?.rel === img.rel;
                            const isAdoptingThis = adoptingRel === img.rel;
                            return (
                              <div
                                key={img.rel}
                                className={`rounded-xl overflow-hidden border bg-black flex flex-col ${
                                  isAdopted ? 'border-amber-400/80 shadow-[0_0_20px_-8px_rgba(251,191,36,0.5)]' : 'border-zinc-800'
                                }`}
                              >
                                <img
                                  src={mediaUrl(guided.projectName, img.rel)}
                                  alt={img.name}
                                  className="w-full max-h-56 object-contain"
                                />
                                <div className="p-2 bg-zinc-950 space-y-1.5 border-t border-zinc-900">
                                  <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                                    <span className="truncate" title={img.rel}>{img.name}</span>
                                    <span className="text-[10px] text-zinc-500 shrink-0">{i === 0 ? '最新' : '历史'}</span>
                                  </div>
                                  {isAdopted ? (
                                    <div className="h-7 px-2.5 rounded-md bg-amber-500/20 border border-amber-400/55 text-amber-200 text-[11px] font-medium flex items-center justify-center gap-1">
                                      <Star className="w-3 h-3 fill-amber-300 text-amber-300" />
                                      已设为最终选用（定稿）
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={Boolean(adoptingRel)}
                                      onClick={() => void handleAdoptAssetImage(effectiveStarKey, img.rel, img.name)}
                                      className="w-full h-7 px-2.5 rounded-md border border-zinc-700 hover:border-amber-400/60 hover:text-amber-200 disabled:opacity-50 text-zinc-200 text-[11px] font-medium inline-flex items-center justify-center gap-1 transition-colors"
                                    >
                                      {isAdoptingThis ? (
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                      ) : (
                                        <Star className="w-3 h-3" />
                                      )}
                                      {isAdoptingThis ? '保存中…' : '设为最终选用'}
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="rounded-xl border border-zinc-800 bg-[#0A0C12] py-6 text-center text-xs text-zinc-500">
                          暂未生成图片（当前状态：待生成）
                        </div>
                      )}
                    </div>

                    {/* 参考图片说明 */}
                    <div className="rounded-xl border border-zinc-800/80 bg-[#0B0D14] p-3 space-y-1">
                      <div className="text-[11px] font-medium text-zinc-400">参考图片与上游锚点</div>
                      <div className="text-[11px] text-zinc-300">
                        生成时自动关联项目当前已采用的参考图（共 {images.length} 张已有本资产版本），并锚定来源剧本 {guided.extractedAssets?.sourceScriptVersion}。
                      </div>
                    </div>

                    {/* 详细设定与设计要求 */}
                    <div className="space-y-2">
                      {inspectAsset.type === 'character' && (
                        <>
                          <div>
                            <span className="text-zinc-500">角色定位：</span>
                            <span className="text-zinc-200">{inspectAsset.item.role}</span>
                          </div>
                          <div>
                            <span className="text-zinc-500">外貌特征：</span>
                            <span className="text-zinc-200">{inspectAsset.item.appearance}</span>
                          </div>
                          <div>
                            <span className="text-zinc-500">服装造型：</span>
                            <span className="text-zinc-200">{inspectAsset.item.costume}</span>
                          </div>
                          <div>
                            <span className="text-zinc-500">行为特征：</span>
                            <span className="text-zinc-200">{inspectAsset.item.personality}</span>
                          </div>
                        </>
                      )}
                      {inspectAsset.type === 'scene' && (
                        <>
                          <div>
                            <span className="text-zinc-500">时间与地点：</span>
                            <span className="text-zinc-200">{inspectAsset.item.timeAndPlace}</span>
                          </div>
                          <div>
                            <span className="text-zinc-500">视觉氛围：</span>
                            <span className="text-zinc-200">{inspectAsset.item.atmosphere}</span>
                          </div>
                        </>
                      )}
                      {inspectAsset.type === 'prop' && (
                        <div>
                          <span className="text-zinc-500">剧中用途：</span>
                          <span className="text-zinc-200">{inspectAsset.item.usage}</span>
                        </div>
                      )}
                      {!isDiscovered && (
                        <div>
                          <span className="text-zinc-500">设计要求：</span>
                          <span className="text-amber-100/90">{inspectAsset.item.designRequirements}</span>
                        </div>
                      )}
                      <div className="rounded-lg border border-zinc-800 bg-[#0A0C12] p-3">
                        <div className="text-[11px] text-zinc-500 mb-1">生图提示词 / 来源说明</div>
                        <div className="text-zinc-300 whitespace-pre-wrap break-words">{promptText}</div>
                      </div>
                    </div>

                    {assetType === 'character' && (
                      <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-3.5 py-2.5 text-[11px] text-zinc-400">
                        后续扩展槽位预留：多套服装定妆图、三视图转面图、表情设定图将直接挂接在本角色（{assetId}）下，无需重新建档。
                      </div>
                    )}
                  </div>

                  {/* 抽屉固定底栏 */}
                  <div className="px-5 py-3 border-t border-zinc-800 bg-[#121420] flex items-center justify-between gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setInspectAsset(null)}
                      className="h-8 px-3.5 rounded-lg border border-zinc-700 hover:border-zinc-500 text-zinc-200 text-xs"
                    >
                      关闭并返回资产列表
                    </button>
                    {!isDiscovered && (
                      <button
                        type="button"
                        disabled={!isScriptConfirmed || enqueuingTasks}
                        onClick={() =>
                          void handleEnqueueAssets(
                            [{ assetType, assetId, assetName, prompt: promptText }],
                            `${typeLabel} ${assetName}`,
                          )
                        }
                        className="h-8 px-3.5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        {images.length > 0 ? '再生成一版' : '加入后台生图队列'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })(),
          document.body,
        )}
    </div>
  );
}
