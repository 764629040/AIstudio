import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowRight,
  AudioLines,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Copy,
  CopyPlus,
  Download,
  Edit3,
  Eye,
  Film,
  Flame,
  FlaskConical,
  Globe,
  GripHorizontal,
  HardDrive,
  History,
  Image as ImageIcon,
  Layers,
  Link2,
  Loader2,
  Lock,
  Maximize2,
  Megaphone,
  Pencil,
  Play,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
  Video,
  Volume2,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import {
  apiAnalyzeReverseVideo,
  apiApplyLocalPromptDraft,
  apiApplyReverseShots,
  apiAttachLocalVideoToReverseJob,
  apiAuditReverseConsistency,
  apiClearReverseChat,
  apiConfirmPublishKit,
  apiCreateReverseSnapshot,
  apiDeleteIndependentSkill,
  apiDeleteReverseItem,
  apiDiagnoseReverseMediaChannels,
  apiDuplicateReverseItem,
  apiGeneratePublishKit,
  apiGenerateSingleShotImage,
  apiGenerateSingleShotVideo,
  apiGetGlobalReview,
  apiGetReverseBrowserAuthStatus,
  apiGetReverseLab,
  apiGetReverseLinkJob,
  apiGetReverseStorageIntegrity,
  apiGetReverseStorageStatus,
  apiGetShotMediaStates,
  apiListLocalPromptDrafts,
  apiOriginalAdaptReverseItem,
  apiProposeLocalPrompt,
  apiRejectLocalPromptDraft,
  apiRemixFromReverse,
  apiRestoreReverseBackupZip,
  apiRestoreReverseShots,
  apiRestoreReverseVersion,
  apiResumeReverseLinkJobWithBrowser,
  apiReverseAiAssist,
  apiRunGlobalReview,
  apiSaveIndependentSkill,
  apiSaveReverseBrowserAuthConfig,
  apiStartReverseLinkJob,
  apiTestGenerateReverseShots,
  apiTestGenerateReverseVideos,
  apiUpdateGlobalReviewIssue,
  apiUpdatePublishKit,
  apiUpdateReverseItem,
  getReverseBackupExportUrl,
  PublishKitOverwriteBlockedClientError,
  ReverseLinkBlockedClientError,
  type BrowserAuthStatusView,
  type GlobalDirectorReviewReportView,
  type GlobalReviewIssueView,
  type IndependentSkillView,
  type LinkInspectResultView,
  type LocalPromptEditDraftView,
  type LocalPromptTargetView,
  type MediaChannelDiagnosticReportView,
  type ReverseAcquisitionStageView,
  type ReverseChatMessageView,
  type ReverseCreativeBriefView,
  type ReverseLabItemView,
  type ReverseLinkFailureCategoryView,
  type ReverseParseJobStatusView,
  type ReverseParseJobView,
  type ReversePublishKitView,
  type ReverseRemixIdeaView,
  type ReverseShotItemView,
  type ReverseShotPatchView,
  type ReverseStorageIntegrityReportView,
  type ReverseStorageStatusView,
  type ReviewIssueStatusView,
  type SingleShotMediaStateView,
} from '../api.ts';
import ReverseDirectorPanel from './ReverseDirectorPanel.tsx';
import {
  assessShotFrame,
  parseShotStartSec,
  type FrameValidity,
} from '../utils/shotFrameValidity.ts';

interface ReverseLabViewProps {
  onNotify: (msg: string) => void;
  onOpenProject: (projectName: string) => Promise<void>;
}

type DetailTab = 'shots' | 'publish' | 'pro';

const DEFAULT_WELCOME_FOLLOWUPS = [
  '按这个作品的结构，帮我换一个新故事',
  '把背景改成现代农村，人物换一组',
  '把第 3 个镜头改得更有悬念',
  '加强冲突并重新设计结尾',
];

function createWelcomeMessage(itemTitle?: string): ReverseChatMessageView {
  return {
    id: 'welcome',
    role: 'assistant',
    createdAt: '',
    text: itemTitle
      ? `你好！当前正在创作《${itemTitle}》。不用懂分镜或提示词术语，直接用大白话说你想怎么改（比如换一个新故事、把背景改成现代农村、把第 3 个镜头改得更有悬念，或只改男主衣服），我会精准改动对应段落，已锁定的镜头绝不乱动！`
      : '你好！直接用大白话告诉我你想怎么改编这条作品，我会帮你改好对应镜头，你确认后再应用并自动保存版本。',
    followUps: DEFAULT_WELCOME_FOLLOWUPS,
  };
}

function formatFullProductionPack(item: ReverseLabItemView): string {
  const lines: string[] = [
    `# ${item.title}`,
    `画幅与规格：${item.productionPlan?.targetFormat || `${item.probe.width}×${item.probe.height}`}`,
    item.creativeBrief?.corePremise ? `核心故事：${item.creativeBrief.corePremise}` : '',
    '',
  ].filter(Boolean);

  item.shots.forEach((s, idx) => {
    lines.push(`==================== 第 ${idx + 1} 段 · ${s.shotId} ====================`);
    if (s.sceneDescription) lines.push(`【画面描述】${s.sceneDescription}`);
    if (s.characterAndSceneReq) lines.push(`【人物与场景要求】${s.characterAndSceneReq}`);
    if (s.imagePrompt) lines.push(`【图片生成提示词】${s.imagePrompt}`);
    lines.push(`【视频生成提示词】\n${s.copyReadyPrompt || s.videoPrompt}`);
    if (s.dialogue) lines.push(`【台词/字幕】${s.dialogue}`);
    if (s.audioAndSfx) lines.push(`【声音与音效】${s.audioAndSfx}`);
    if (s.continuityNote) lines.push(`【镜头连续性】${s.continuityNote}`);
    if (s.editUsageNote) lines.push(`【剪辑拼接】${s.editUsageNote}`);
    lines.push('');
  });
  return lines.join('\n').trim();
}

function formatFullPublishKit(kit: ReversePublishKitView): string {
  return [
    `【作品标题】${kit.selectedTitle || kit.titles[0] || ''}`,
    kit.coverTexts.length > 0 ? `【封面大字文案】${kit.coverTexts.join(' / ')}` : '',
    kit.openingHookCopy ? `【开头吸引文案】${kit.openingHookCopy}` : '',
    kit.description ? `【发布描述】\n${kit.description}` : '',
    kit.hashtags.length > 0 ? `【推荐标签】${kit.hashtags.join(' ')}` : '',
    kit.endingCtaCopy ? `【结尾互动引导】${kit.endingCtaCopy}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function formatShortTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

const ACQUISITION_STAGE_LABELS: Record<ReverseAcquisitionStageView, string> = {
  none: '当前产物：尚未取得视频',
  metadata_only: '当前产物：仅获取作品元信息（未分析）',
  cover_only: '当前产物：仅获取封面（非完整视频）',
  real_video: '当前产物：已取得真实 MP4 视频',
  multimodal_analyzed: '当前产物：已完成真实视频多模态分析',
};

const FAILURE_CATEGORY_BADGES: Record<ReverseLinkFailureCategoryView, { label: string; cls: string }> = {
  media_ready: {
    label: '分类：真实媒体获取成功',
    cls: 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200',
  },
  not_found: {
    label: '分类：作品不存在或已下架',
    cls: 'border-rose-500/45 bg-rose-500/15 text-rose-200',
  },
  auth_required: {
    label: '分类：需要登录或人机验证',
    cls: 'border-amber-500/50 bg-amber-500/15 text-amber-200',
  },
  platform_restricted: {
    label: '分类：平台访问限制',
    cls: 'border-orange-500/45 bg-orange-500/15 text-orange-200',
  },
  network_error: {
    label: '分类：网络或目标地址异常',
    cls: 'border-rose-500/45 bg-rose-500/15 text-rose-200',
  },
};

const AUDIO_TYPE_BADGES: Record<string, { label: string; cls: string }> = {
  dialogue: { label: '对白', cls: 'border-amber-400/45 bg-amber-500/15 text-amber-200' },
  narration: { label: '旁白', cls: 'border-cyan-400/45 bg-cyan-500/15 text-cyan-200' },
  bgm: { label: '背景音乐', cls: 'border-violet-400/45 bg-violet-500/15 text-violet-200' },
  ambient_sfx: { label: '环境音', cls: 'border-emerald-400/45 bg-emerald-500/15 text-emerald-200' },
};

const PARSE_STATE_DISPLAY: Record<
  ReverseParseJobStatusView,
  {
    badge: string;
    stepRank: number;
    running: boolean;
    tone: 'cyan' | 'amber' | 'emerald' | 'rose';
    realtimeSummary: string;
  }
> = {
  resolving: {
    badge: '1/6 · 解析链接中',
    stepRank: 1,
    running: true,
    tone: 'cyan',
    realtimeSummary: '正在跟随抖音分享短链跳转、识别作品 ID 并通过公开浏览器引擎打开目标作品页…',
  },
  metadata_ready: {
    badge: '2/6 · 已取得作品信息',
    stepRank: 2,
    running: true,
    tone: 'cyan',
    realtimeSummary: '已提取作品标题、作者与时长，正在定位网页中可播放的真实 MP4 视频流…',
  },
  awaiting_browser_auth: {
    badge: '暂停 · 等待抖音验证',
    stepRank: 2,
    running: false,
    tone: 'amber',
    realtimeSummary: '检测到平台访问受限（人机验证或登录门槛），系统已按安全规范暂停，等待你在浏览器窗口完成验证。',
  },
  fetching_media: {
    badge: '3/6 · 下载真实视频中',
    stepRank: 3,
    running: true,
    tone: 'cyan',
    realtimeSummary: '已定位真实视频 CDN 流地址，正在下载完整 MP4 媒体文件（含音轨）…',
  },
  media_ready: {
    badge: '4/6 · 真实 MP4 校验完成',
    stepRank: 4,
    running: true,
    tone: 'cyan',
    realtimeSummary: '真实 MP4 已落盘并通过音画轨校验（分辨率 / 时长 / 音轨），准备抽帧并送入多模态 AI 观看…',
  },
  analyzing: {
    badge: '5/6 · 多模态看片拆解中',
    stepRank: 5,
    running: true,
    tone: 'cyan',
    realtimeSummary: '多模态 AI 正在逐帧观看真实画面并听取原视频台词与音效，生成 13 维深度拆解与 6 段生产方案…',
  },
  completed: {
    badge: '6/6 · 真实视频反推完成',
    stepRank: 6,
    running: false,
    tone: 'emerald',
    realtimeSummary: '已完成真实视频多模态拆解并生成可直接复制的 6 段生产方案。',
  },
  blocked: {
    badge: '受限 · 平台拒绝公开访问',
    stepRank: 2,
    running: false,
    tone: 'rose',
    realtimeSummary: '平台拒绝公开访问该作品（可能已删除、设为私密或作者限制权限），绝不会根据标题猜测内容。',
  },
  failed: {
    badge: '异常 · 本次解析未完成',
    stepRank: 1,
    running: false,
    tone: 'rose',
    realtimeSummary: '本次自动获取或分析过程遇到异常，你可以一键重试或使用本地 MP4 备用入口继续。',
  },
};

const PARSE_PIPELINE_NODES: { key: string; label: string; rank: number }[] = [
  { key: 'resolving', label: '1. 解析链接', rank: 1 },
  { key: 'metadata_ready', label: '2. 作品信息', rank: 2 },
  { key: 'fetching_media', label: '3. 下载 MP4', rank: 3 },
  { key: 'media_ready', label: '4. 音画校验', rank: 4 },
  { key: 'analyzing', label: '5. 多模态拆解', rank: 5 },
  { key: 'completed', label: '6. 生成方案', rank: 6 },
];

interface ReverseParseStatusPanelProps {
  job: ReverseParseJobView;
  browserAuthStatus: BrowserAuthStatusView | null;
  resumingJob: boolean;
  retryingPublic: boolean;
  showTrace: boolean;
  copiedKey: string;
  onToggleTrace: () => void;
  onDismiss: () => void;
  onCopyUrl: (url: string) => void;
  onResumeAfterAuth: () => void;
  onRetryPublic: () => void;
  onOpenBrowserConfig: () => void;
  onPickLocalVideo: () => void;
  onJumpToTab: (tab: DetailTab) => void;
}

function ReverseParseStatusPanel({
  job,
  browserAuthStatus,
  resumingJob,
  retryingPublic,
  showTrace,
  copiedKey,
  onToggleTrace,
  onDismiss,
  onCopyUrl,
  onResumeAfterAuth,
  onRetryPublic,
  onOpenBrowserConfig,
  onPickLocalVideo,
  onJumpToTab,
}: ReverseParseStatusPanelProps) {
  const [embedExpanded, setEmbedExpanded] = useState(false);
  const [embedReloadKey, setEmbedReloadKey] = useState(0);

  const meta = PARSE_STATE_DISPLAY[job.status] || PARSE_STATE_DISPLAY.resolving;
  const targetVerifyUrl = job.browserAuth.targetUrl || job.resolvedUrl || job.cleanUrl || job.sourceUrl;
  const authReasonLabel =
    job.browserAuth.reason === 'captcha'
      ? '触发抖音人机/滑块安全验证'
      : job.browserAuth.reason === 'login_required'
        ? '该作品要求登录后播放'
        : '平台要求完成浏览器访问验证';

  const containerToneClass =
    meta.tone === 'emerald'
      ? 'border-emerald-500/45 bg-emerald-500/[0.08]'
      : meta.tone === 'amber'
        ? 'border-amber-500/55 bg-amber-500/[0.10]'
        : meta.tone === 'rose'
          ? 'border-rose-500/45 bg-rose-500/[0.08]'
          : 'border-cyan-500/40 bg-cyan-500/[0.07]';

  const latestTrace = job.trace.length > 0 ? job.trace[job.trace.length - 1] : null;

  return (
    <div className={`rounded-xl border p-3.5 sm:p-4 space-y-3 ${containerToneClass}`}>
      {/* 顶部状态头：明确状态机名称 + 产物阶段语义 + 操作开关 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          {meta.running ? (
            <Loader2 className="w-4 h-4 text-cyan-300 animate-spin shrink-0" />
          ) : job.status === 'completed' ? (
            <Check className="w-4 h-4 text-emerald-300 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" />
          )}
          <span className="text-xs font-semibold text-zinc-100">{job.statusLabel}</span>
          <span className="text-[10px] px-2 py-0.5 rounded bg-zinc-950/75 border border-zinc-700/90 text-zinc-200 font-medium">
            {meta.badge}
          </span>
          <span className="text-[10px] px-2 py-0.5 rounded bg-zinc-900/80 border border-zinc-700/70 text-zinc-300">
            {ACQUISITION_STAGE_LABELS[job.acquisitionStage]}
          </span>
          {job.failureCategory && FAILURE_CATEGORY_BADGES[job.failureCategory] && (
            <span
              className={`text-[10px] px-2 py-0.5 rounded border font-medium ${FAILURE_CATEGORY_BADGES[job.failureCategory].cls}`}
            >
              {FAILURE_CATEGORY_BADGES[job.failureCategory].label}
            </span>
          )}
          {job.failureStage && (
            <span className="text-[11px] font-medium text-rose-300">
              {job.failureStage === 'parse'
                ? '阶段：链接解析失败'
                : job.failureStage === 'download'
                  ? '阶段：真实视频下载失败'
                  : '阶段：AI 多模态分析失败'}
            </span>
          )}
          {job.unifiedParse?.parseStatus === 'image_album' && job.unifiedParse.imageList.length > 0 && (
            <span className="text-[11px] text-amber-300">
              图集作品（{job.unifiedParse.imageList.length} 张图片，无视频流）
            </span>
          )}
          {job.awemeId && <span className="text-[10px] text-zinc-400">作品 ID：{job.awemeId}</span>}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleTrace}
            className="text-[11px] text-zinc-300 hover:text-zinc-100 px-2 py-0.5 rounded border border-zinc-700/80 bg-zinc-900/50"
          >
            {showTrace ? '隐藏链路日志' : `查看链路日志（${job.trace.length}）`}
          </button>
          {!meta.running && (
            <button
              type="button"
              onClick={onDismiss}
              className="p-1 rounded text-zinc-400 hover:text-zinc-100"
              title="关闭状态面板"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* 6 节点状态机流水线进度条（取代笼统加载条） */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-1.5 text-[10px]">
        {PARSE_PIPELINE_NODES.map((node) => {
          const isDone = job.status === 'completed' || meta.stepRank > node.rank;
          const isActive = meta.running && meta.stepRank === node.rank;
          const isPausedHere =
            !meta.running &&
            job.status !== 'completed' &&
            meta.stepRank === node.rank;
          const displayLabel =
            node.key === 'metadata_ready' && job.status === 'awaiting_browser_auth'
              ? '2. 等待浏览器验证'
              : node.label;
          return (
            <div
              key={node.key}
              className={`rounded-lg px-2 py-1.5 border flex items-center justify-center gap-1 truncate transition-colors ${
                isDone
                  ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                  : isActive
                    ? 'border-cyan-400/70 bg-cyan-500/20 text-cyan-100 font-semibold'
                    : isPausedHere
                      ? job.status === 'awaiting_browser_auth'
                        ? 'border-amber-400/70 bg-amber-500/20 text-amber-100 font-semibold'
                        : 'border-rose-400/70 bg-rose-500/20 text-rose-100 font-semibold'
                      : 'border-zinc-800 bg-zinc-900/60 text-zinc-500'
              }`}
            >
              {isDone ? (
                <Check className="w-3 h-3 shrink-0" />
              ) : isActive ? (
                <Loader2 className="w-3 h-3 animate-spin shrink-0" />
              ) : isPausedHere ? (
                <AlertTriangle className="w-3 h-3 shrink-0" />
              ) : null}
              <span className="truncate">{displayLabel}</span>
            </div>
          );
        })}
      </div>

      {/* 实时进度说明与已识别作品元信息 */}
      <div className="rounded-lg border border-zinc-800/80 bg-[#0D1018]/80 px-3 py-2.5 space-y-1.5 text-xs">
        <div className="text-zinc-100 leading-relaxed font-medium">
          {job.userMessage || meta.realtimeSummary}
        </div>
        {job.nextActionHint && (
          <div className="text-[11px] text-zinc-300 leading-relaxed">
            下一步指引：{job.nextActionHint}
          </div>
        )}
        {meta.running && latestTrace && (
          <div className="text-[11px] text-cyan-200/85 leading-relaxed">
            实时步骤：{latestTrace.detail}
          </div>
        )}
        {(job.metadata.title || job.metadata.author || job.metadata.durationSec || job.item?.probe) && (
          <div className="text-[11px] text-zinc-300/90 flex flex-wrap gap-x-3 gap-y-1 pt-1 border-t border-zinc-800/80">
            {job.metadata.title && <span>作品：{job.metadata.title}</span>}
            {job.metadata.author && <span>作者：{job.metadata.author}</span>}
            {job.metadata.durationSec ? <span>时长：{job.metadata.durationSec}s</span> : null}
            {job.item?.probe && (
              <span className="text-emerald-300">
                真实视频：{job.item.probe.width}×{job.item.probe.height} ·{' '}
                {job.item.probe.duration.toFixed(1)}s · {Math.round(job.item.probe.fps)}fps
                {job.item.probe.hasAudio ? ' · 含音轨' : ''}
              </span>
            )}
          </div>
        )}
      </div>

      {/* 专用视图：awaiting_browser_auth 受限验证引导面板 + 嵌入浏览器验证窗口 + 完成验证后重试 */}
      {job.status === 'awaiting_browser_auth' && (
        <div
          data-testid="awaiting-browser-auth-panel"
          className="rounded-xl border border-amber-500/45 bg-[#12141E] p-3.5 space-y-3"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-1">
              <div className="text-xs font-semibold text-amber-200 inline-flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0" />
                解析受限 · 请在浏览器窗口完成抖音验证（{authReasonLabel}）
              </div>
              <div className="text-[11px] text-zinc-300 leading-relaxed">
                系统严格遵守安全与合规边界：绝不读取或复制浏览器 Cookie、绝不伪造登录身份、绝不自动绕过验证码。请在嵌入验证窗口或你的本机授权浏览器中完成抖音正常验证，再点击「完成验证后重试」。
              </div>
            </div>
            <span className="text-[10px] px-2 py-0.5 rounded border border-zinc-700 bg-zinc-900 text-zinc-300 shrink-0">
              {browserAuthStatus?.authorizedUserBrowserConnected
                ? `本机授权浏览器已连接（${browserAuthStatus.browserVersion || 'Chrome'}）`
                : browserAuthStatus?.environmentType === 'cloud_preview'
                  ? '云端预览环境（可重试公开解析或上传 MP4）'
                  : '本机授权浏览器未连接'}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
            <div className="rounded-lg border border-zinc-800 bg-[#0D1018] px-3 py-2 text-zinc-300">
              <span className="text-amber-300 font-semibold">第 1 步：</span>
              点击下方「展开嵌入验证窗口」或「复制验证链接」在你的浏览器中打开目标作品，完成滑块验证或登录并确认可正常播放。
            </div>
            <div className="rounded-lg border border-zinc-800 bg-[#0D1018] px-3 py-2 text-zinc-300">
              <span className="text-amber-300 font-semibold">第 2 步：</span>
              验证通过后点击下方 <span className="text-amber-200 font-medium">「完成验证后重试」</span>，自动继续提取真实 MP4 并执行多模态拆解。
            </div>
          </div>

          {/* awaiting_browser_auth 明确操作入口（置于首屏可视区域，不需滚动） */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={resumingJob || retryingPublic}
              onClick={onResumeAfterAuth}
              className="h-8 px-3.5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5 shadow-[0_4px_14px_rgba(245,158,11,0.25)]"
            >
              {resumingJob ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              完成验证后重试
            </button>
            <button
              type="button"
              disabled={resumingJob || retryingPublic}
              onClick={onRetryPublic}
              className="h-8 px-3 rounded-lg border border-zinc-700 bg-[#151824] hover:border-cyan-400/60 text-xs text-zinc-100 inline-flex items-center gap-1.5"
            >
              {retryingPublic ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5 text-cyan-400" />}
              重新尝试公开解析
            </button>
            <button
              type="button"
              onClick={onOpenBrowserConfig}
              className="h-8 px-3 rounded-lg border border-zinc-700 bg-[#151824] hover:border-amber-400/60 text-xs text-zinc-200 inline-flex items-center gap-1.5"
            >
              <Globe className="w-3.5 h-3.5 text-zinc-400" />
              配置本机授权浏览器
            </button>
            <button
              type="button"
              onClick={onPickLocalVideo}
              className="h-8 px-3 rounded-lg border border-amber-500/45 bg-amber-500/15 hover:bg-amber-500/25 text-amber-100 text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Upload className="w-3.5 h-3.5" />
              备用：上传本地 MP4 继续
            </button>
          </div>

          {/* 嵌入的浏览器验证窗口（带地址栏、复制链接、按需展开/刷新控制，避免平台禁止内嵌时首屏出现大白框） */}
          {targetVerifyUrl && (
            <div className="rounded-lg border border-zinc-700/80 bg-[#090B11] overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#141724]">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <Globe className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="text-[11px] text-zinc-300 truncate font-mono" title={targetVerifyUrl}>
                    {targetVerifyUrl}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onCopyUrl(targetVerifyUrl)}
                    className="h-7 px-2.5 rounded border border-zinc-700 bg-zinc-900 hover:border-amber-400/60 text-[11px] text-zinc-200 inline-flex items-center gap-1"
                  >
                    <Copy className="w-3 h-3 text-amber-400" />
                    {copiedKey === 'auth-target-url' ? '已复制' : '复制验证链接'}
                  </button>
                  {embedExpanded && (
                    <button
                      type="button"
                      onClick={() => setEmbedReloadKey((k) => k + 1)}
                      className="h-7 px-2 rounded border border-zinc-700 bg-zinc-900 hover:border-zinc-500 text-[11px] text-zinc-300 inline-flex items-center gap-1"
                      title="刷新内嵌验证窗口"
                    >
                      <RefreshCw className="w-3 h-3" />
                      刷新窗口
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setEmbedExpanded((v) => !v)}
                    className="h-7 px-2.5 rounded border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-[11px] text-amber-200 inline-flex items-center gap-1"
                  >
                    {embedExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                    {embedExpanded ? '收起嵌入窗口' : '展开嵌入验证窗口'}
                  </button>
                </div>
              </div>
              {embedExpanded && (
                <div className="border-t border-zinc-800">
                  <iframe
                    key={`${targetVerifyUrl}-${embedReloadKey}`}
                    src={targetVerifyUrl}
                    title="抖音验证嵌入浏览器窗口"
                    sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                    referrerPolicy="no-referrer"
                    className="w-full h-[260px] bg-[#0B0E17] border-0"
                  />
                  <div className="px-3 py-1.5 bg-[#10131D] border-t border-zinc-800/90 text-[11px] text-zinc-400 leading-relaxed">
                    提示：部分抖音页面设置了安全策略（frame-ancestors）限制跨站嵌入；若窗口空白，请点击上方「复制验证链接」在你本机浏览器完成验证，再点「完成验证后重试」。
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 其他状态的明确下一步引导按钮（blocked / failed / completed） */}
      {(job.status === 'blocked' || job.status === 'failed') && (
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <button
            type="button"
            disabled={retryingPublic}
            onClick={onRetryPublic}
            className="h-8 px-3.5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            {retryingPublic ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            重新解析该链接
          </button>
          {targetVerifyUrl && (
            <button
              type="button"
              onClick={() => onCopyUrl(targetVerifyUrl)}
              className="h-8 px-3 rounded-lg border border-zinc-700 bg-[#151824] hover:border-amber-400/60 text-xs text-zinc-100 inline-flex items-center gap-1.5"
            >
              <Copy className="w-3.5 h-3.5 text-amber-400" />
              复制原链接核对
            </button>
          )}
          <button
            type="button"
            onClick={onPickLocalVideo}
            className="h-8 px-3 rounded-lg border border-amber-500/50 bg-amber-500/15 hover:bg-amber-500/25 text-amber-100 text-xs font-medium inline-flex items-center gap-1.5"
          >
            <Upload className="w-3.5 h-3.5" />
            备用：上传本地 MP4 继续反推
          </button>
        </div>
      )}

      {job.status === 'completed' && (
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <button
            type="button"
            onClick={() => onJumpToTab('shots')}
            className="h-8 px-3 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Clapperboard className="w-3.5 h-3.5" />
            查看 6 段生产方案
          </button>
          <button
            type="button"
            onClick={() => onJumpToTab('pro')}
            className="h-8 px-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-100 text-xs font-medium inline-flex items-center gap-1.5"
          >
            <Eye className="w-3.5 h-3.5" />
            查看真实视频多模态拆解
          </button>
        </div>
      )}

      {showTrace && job.trace.length > 0 && (
        <div className="rounded-lg border border-zinc-800 bg-[#0B0D14] p-2.5 space-y-1 max-h-44 overflow-y-auto text-[11px] font-mono">
          {job.trace.map((t, i) => (
            <div key={`${t.step}-${i}`} className="flex items-start gap-2">
              <span
                className={
                  t.status === 'ok'
                    ? 'text-emerald-400'
                    : t.status === 'warn'
                      ? 'text-amber-400'
                      : t.status === 'error'
                        ? 'text-rose-400'
                        : 'text-cyan-400'
                }
              >
                [{t.status.toUpperCase()}]
              </span>
              <span className="text-zinc-300 break-all">{t.detail}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function ReverseLabView({ onNotify, onOpenProject }: ReverseLabViewProps) {
  const [items, setItems] = useState<ReverseLabItemView[]>([]);
  const [skills, setSkills] = useState<IndependentSkillView[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string>('');
  const [detailTab, setDetailTab] = useState<DetailTab>('shots');

  // 新建反推表单、可靠链接解析状态机 & 授权浏览器会话状态
  const [sourceUrl, setSourceUrl] = useState('');
  const [userNotes, setUserNotes] = useState('');
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [parseJob, setParseJob] = useState<ReverseParseJobView | null>(null);
  const [showParseTrace, setShowParseTrace] = useState(false);
  const [browserAuthStatus, setBrowserAuthStatus] = useState<BrowserAuthStatusView | null>(null);
  const [showBrowserAuthPanel, setShowBrowserAuthPanel] = useState(false);
  const [cdpEndpointDraft, setCdpEndpointDraft] = useState('http://127.0.0.1:9222');
  const [savingBrowserAuth, setSavingBrowserAuth] = useState(false);
  const [resumingJob, setResumingJob] = useState(false);
  const [retryingPublicJob, setRetryingPublicJob] = useState(false);
  const [blockedLinkNotice, setBlockedLinkNotice] = useState<{
    message: string;
    meta?: LinkInspectResultView;
  } | null>(null);
  const fallbackFileInputRef = useRef<HTMLInputElement | null>(null);
  const completedJobIdsRef = useRef<Set<string>>(new Set());

  // 作品操作状态（标题编辑、版本管理、复制、二次确认删除）
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [savingTitle, setSavingTitle] = useState(false);
  const [savingSnapshot, setSavingSnapshot] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [restoringVersionId, setRestoringVersionId] = useState('');
  const [duplicatingId, setDuplicatingId] = useState('');
  const [deleteConfirmItem, setDeleteConfirmItem] = useState<ReverseLabItemView | null>(null);
  const [deletingItem, setDeletingItem] = useState(false);

  // 六段式卡片：复制、锁定、默认折叠展开、单段内联编辑、图片提示词展开
  const [copiedKey, setCopiedKey] = useState<string>('');
  const [expandedShotKeys, setExpandedShotKeys] = useState<Record<string, boolean>>({});
  const [expandedImagePromptKeys, setExpandedImagePromptKeys] = useState<Record<string, boolean>>({});
  const [showFullOverviewAnalysis, setShowFullOverviewAnalysis] = useState(false);
  const [editingShotIdx, setEditingShotIdx] = useState<number | null>(null);
  const [shotDraft, setShotDraft] = useState<ReverseShotItemView | null>(null);
  const [savingShotEdit, setSavingShotEdit] = useState(false);
  const [applyingShots, setApplyingShots] = useState(false);
  const [restoringShots, setRestoringShots] = useState(false);

  // 账号发布素材（P0-6 + P1-1 版本关联与防覆盖保护）
  const [generatingPublishKit, setGeneratingPublishKit] = useState(false);
  const [savingPublishKit, setSavingPublishKit] = useState(false);
  const [confirmingPublishKit, setConfirmingPublishKit] = useState(false);
  const [publishOverwriteConfirm, setPublishOverwriteConfirm] = useState(false);
  const [publishPlatform, setPublishPlatform] = useState('抖音短视频');
  const [publishDraft, setPublishDraft] = useState<ReversePublishKitView | null>(null);

  // 质量验证与原创改编面板（P0-2 一致性审计/真实试生成 + P0-3 深度原创改编 + 图片放大预览）
  const [activeQualityTool, setActiveQualityTool] = useState<'none' | 'audit' | 'testgen' | 'adapt'>('none');
  const [auditingConsistency, setAuditingConsistency] = useState(false);
  const [testGenerating, setTestGenerating] = useState(false);
  const [videoGenerating, setVideoGenerating] = useState(false);
  const [channelDiag, setChannelDiag] = useState<MediaChannelDiagnosticReportView | null>(null);
  const [diagnosingChannels, setDiagnosingChannels] = useState(false);
  const [testGenChainRef, setTestGenChainRef] = useState(true);
  const [adaptingOriginal, setAdaptingOriginal] = useState(false);
  const [adaptRelationship, setAdaptRelationship] = useState('');
  const [adaptSetting, setAdaptSetting] = useState('');
  const [adaptConflict, setAdaptConflict] = useState('');
  const [adaptEndingHint, setAdaptEndingHint] = useState('');
  const [lightboxImage, setLightboxImage] = useState<{
    src: string;
    caption: string;
    kind?: 'image' | 'video';
    staleNote?: string;
    historyCount?: number;
  } | null>(null);

  // 字幕卡镜头的原片帧有效性（valid / black / unknown）：语义分类不等于画面可用，仅用于选择缩略图来源。
  const [frameValidity, setFrameValidity] = useState<Record<string, FrameValidity>>({});

  // 双层 AI 导演（全局审片 + 局部提示词 AI）与镜头卡片一键生成/悬停预览状态
  const [globalReview, setGlobalReview] = useState<GlobalDirectorReviewReportView | null>(null);
  const [runningGlobalReview, setRunningGlobalReview] = useState(false);
  const [shotMediaStates, setShotMediaStates] = useState<Record<string, SingleShotMediaStateView>>({});
  const [shotGenInFlight, setShotGenInFlight] = useState<Record<string, 'image' | 'video'>>({});
  const shotGenInFlightRef = useRef<Set<string>>(new Set());
  const [shotGenNotice, setShotGenNotice] = useState<Record<string, { tone: 'warn' | 'error' | 'ok'; text: string }>>({});
  const [localDrafts, setLocalDrafts] = useState<LocalPromptEditDraftView[]>([]);
  const [openLocalAiBox, setOpenLocalAiBox] = useState<{ clipId: string; target: LocalPromptTargetView } | null>(null);
  const [localAiInput, setLocalAiInput] = useState('');
  const [localAiProposing, setLocalAiProposing] = useState(false);
  const [localAiApplyingId, setLocalAiApplyingId] = useState('');
  const [expandedIssueDrawerShots, setExpandedIssueDrawerShots] = useState<Record<string, boolean>>({});
  const [hoverPreview, setHoverPreview] = useState<{
    kind: 'image' | 'video';
    src: string;
    caption: string;
    staleNote?: string;
    top: number;
    left: number;
  } | null>(null);

  // 专业底料区中的高级建剧与技能折叠区（保留已有能力不删除）
  const [showAdvancedRemix, setShowAdvancedRemix] = useState(false);
  const [savingSkill, setSavingSkill] = useState(false);
  const [remixProjectName, setRemixProjectName] = useState('');
  const [remixPremise, setRemixPremise] = useState('');
  const [remixTwist, setRemixTwist] = useState('');
  const [remixPunchline, setRemixPunchline] = useState('');
  const [remixSkillMode, setRemixSkillMode] = useState<'independent' | 'default'>('independent');
  const [remixSkillSlug, setRemixSkillSlug] = useState<string>('');
  const [remixAspect, setRemixAspect] = useState<'16:9' | '9:16'>('16:9');
  const [remixing, setRemixing] = useState(false);
  const [ideasLoading, setIdeasLoading] = useState(false);
  const [aiIdeas, setAiIdeas] = useState<ReverseRemixIdeaView[]>([]);

  // 单一主入口：AI 创作与改词助手（按作品严格隔离并持久化聊天记录）
  const [advisorOpen, setAdvisorOpen] = useState(false);
  const [advisorPos, setAdvisorPos] = useState<{ x: number; y: number } | null>(null);
  const advisorRef = useRef<HTMLElement | null>(null);
  const advisorScrollRef = useRef<HTMLDivElement | null>(null);
  const [advisorInput, setAdvisorInput] = useState('');
  const [advisorBusy, setAdvisorBusy] = useState(false);
  const [advisorMessages, setAdvisorMessages] = useState<ReverseChatMessageView[]>([]);
  const [pendingPatchItemId, setPendingPatchItemId] = useState<string>('');
  const [pendingShots, setPendingShots] = useState<ReverseShotPatchView[] | null>(null);
  const [pendingBrief, setPendingBrief] = useState<Partial<ReverseCreativeBriefView> | null>(null);
  const [pendingSummary, setPendingSummary] = useState('');
  const [pendingScope, setPendingScope] = useState('');
  const [advisorDraftRemix, setAdvisorDraftRemix] = useState<ReverseRemixIdeaView | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiGetReverseLab();
      const list = res.items || [];
      setItems(list);
      setSkills(res.independentSkills || []);
      setSelectedId((prev) => {
        if (prev && list.some((x) => x.id === prev)) return prev;
        return list[0]?.id || '';
      });
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '加载爆款反推库失败');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  const loadBrowserAuth = useCallback(async () => {
    try {
      const res = await apiGetReverseBrowserAuthStatus();
      if (res.status) {
        setBrowserAuthStatus(res.status);
        setCdpEndpointDraft(res.status.cdpEndpoint || 'http://127.0.0.1:9222');
      }
    } catch {
      // ignore non-fatal browser status probe error
    }
  }, []);

  // 持久化存储安全状态、只读完整性自检与完整 ZIP 备份恢复
  const [storageStatus, setStorageStatus] = useState<ReverseStorageStatusView | null>(null);
  const [integrityReport, setIntegrityReport] = useState<ReverseStorageIntegrityReportView | null>(null);
  const [checkingIntegrity, setCheckingIntegrity] = useState(false);
  const [restoringZip, setRestoringZip] = useState(false);
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);

  const loadStorageStatus = useCallback(async () => {
    try {
      const res = await apiGetReverseStorageStatus();
      if (res.status) setStorageStatus(res.status);
    } catch {
      // ignore transient probe error
    }
  }, []);

  const handleRunIntegrityCheck = useCallback(async () => {
    setCheckingIntegrity(true);
    try {
      const res = await apiGetReverseStorageIntegrity();
      setIntegrityReport(res.report);
      if (res.report.storageStatus) setStorageStatus(res.report.storageStatus);
      onNotify(
        res.report.overallStatus === 'pass'
          ? `完整性对账通过：共 ${res.report.totalItems} 部作品，0 错误`
          : `完整性对账完成：${res.report.totalErrors} 项错误，${res.report.totalWarnings} 项警告`,
      );
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '只读完整性对账失败');
    } finally {
      setCheckingIntegrity(false);
    }
  }, [onNotify]);

  const handleRestoreZipFile = useCallback(
    async (file: File) => {
      setRestoringZip(true);
      try {
        const res = await apiRestoreReverseBackupZip(file, 'reject');
        await loadData();
        await loadStorageStatus();
        onNotify(
          `SHA-256 校验恢复成功：共恢复 ${res.result.totalRestoredItems} 部作品（${res.result.totalVerifiedFiles} 个文件哈希全部一致）`,
        );
      } catch (e) {
        onNotify(e instanceof Error ? e.message : '备份恢复失败（已有作品未受影响）');
      } finally {
        setRestoringZip(false);
        if (backupFileInputRef.current) backupFileInputRef.current.value = '';
      }
    },
    [loadData, loadStorageStatus, onNotify],
  );

  useEffect(() => {
    void loadData();
    void loadBrowserAuth();
    void loadStorageStatus();
  }, [loadData, loadBrowserAuth, loadStorageStatus]);

  const isJobRunning = Boolean(
    parseJob &&
      ['resolving', 'metadata_ready', 'fetching_media', 'media_ready', 'analyzing'].includes(parseJob.status),
  );

  // 轮询正在进行的链接解析状态机任务
  useEffect(() => {
    if (!parseJob || !isJobRunning) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      try {
        const res = await apiGetReverseLinkJob(parseJob.jobId);
        if (cancelled || !res.job) return;
        setParseJob(res.job);
        if (res.job.status === 'completed' && res.job.item) {
          if (!completedJobIdsRef.current.has(res.job.jobId)) {
            completedJobIdsRef.current.add(res.job.jobId);
            replaceActiveItemInList(res.job.item);
            setSelectedId(res.job.item.id);
            setDetailTab('shots');
            setSourceUrl('');
            setUserNotes('');
            setVideoFile(null);
            onNotify(`已完成抖音真实视频反推：${res.job.item.title}（${res.job.item.shots.length} 段可直接生产）`);
          }
        }
      } catch {
        // transient poll error, retry on next tick
      }
    }, 1200);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [parseJob?.jobId, isJobRunning, onNotify]);

  const activeItem = items.find((x) => x.id === selectedId) || items[0] || null;
  const modifiedSet = new Set(activeItem?.aiModifiedShotIds || []);
  const confirmedSet = new Set(activeItem?.confirmedShotIds || []);

  // 对字幕卡镜头做原片帧有效性评估：已有视频/参考图的镜头优先走生成链路，无需回退原片帧。
  useEffect(() => {
    setFrameValidity({});
    if (!activeItem?.videoRel) return;
    const videoUrl = `/api/reverse-lab/media/${activeItem.videoRel}`;
    const durationSec = activeItem.probe?.duration ?? Number.POSITIVE_INFINITY;
    let cancelled = false;

    activeItem.shots.forEach((shot, idx) => {
      const shotKey = shot.clipId || shot.shotId || `SHOT_${idx + 1}`;
      if (shot.generationMode !== 'editor_title_card') return;
      const mediaState = shotMediaStates[shotKey];
      if (mediaState?.hasVerifiedVideo || mediaState?.hasReferenceImage) return;
      const seekSec = parseShotStartSec(shot.timeRange, durationSec, idx);
      void assessShotFrame(videoUrl, seekSec).then((result) => {
        if (cancelled) return;
        setFrameValidity((prev) => ({ ...prev, [shotKey]: result }));
      });
    });

    return () => {
      cancelled = true;
    };
  }, [activeItem?.id, activeItem?.videoRel, shotMediaStates]);

  // 严格作品隔离：切换作品时，同步加载该作品的持久化聊天记录与草稿，彻底清空上一部作品的未应用补丁！
  useEffect(() => {
    if (!activeItem) {
      setAdvisorMessages([]);
      setPublishDraft(null);
      return;
    }
    const savedHistory = activeItem.chatHistory && activeItem.chatHistory.length > 0
      ? activeItem.chatHistory
      : [createWelcomeMessage(activeItem.title)];
    setAdvisorMessages(savedHistory);
    setPendingShots(null);
    setPendingBrief(null);
    setPendingSummary('');
    setPendingScope('');
    setPendingPatchItemId('');
    setAdvisorDraftRemix(null);
    setEditingTitle(false);
    setTitleDraft(activeItem.title);
    setEditingShotIdx(null);
    setShotDraft(null);
    setExpandedShotKeys({});
    setShowFullOverviewAnalysis(false);
    setActiveQualityTool('none');
    setVersionsOpen(false);
    setAiIdeas([]);
    setPublishOverwriteConfirm(false);
    setPublishDraft(activeItem.publishKit ? JSON.parse(JSON.stringify(activeItem.publishKit)) : null);

    if (activeItem.linkedSkillSlug) {
      setRemixSkillSlug(activeItem.linkedSkillSlug);
      setRemixSkillMode('independent');
    } else if (skills[0]) {
      setRemixSkillSlug(skills[0].slug);
    }
    setRemixAspect(activeItem.probe.width >= activeItem.probe.height ? '16:9' : '9:16');
  }, [activeItem?.id]);

  // 当同一作品的 publishKit 被重新生成时同步草稿
  useEffect(() => {
    if (activeItem?.publishKit) {
      setPublishDraft(JSON.parse(JSON.stringify(activeItem.publishKit)));
    }
  }, [activeItem?.publishKit?.updatedAt]);

  useEffect(() => {
    if (advisorOpen && advisorScrollRef.current) {
      advisorScrollRef.current.scrollTop = advisorScrollRef.current.scrollHeight;
    }
  }, [advisorMessages, advisorOpen]);

  const refreshDualDirectorState = useCallback(async (itemId: string) => {
    if (!itemId) return;
    try {
      const [revRes, mediaRes, draftsRes] = await Promise.all([
        apiGetGlobalReview(itemId).catch(() => ({ ok: false, review: null })),
        apiGetShotMediaStates(itemId).catch(() => ({ ok: false, states: {} })),
        apiListLocalPromptDrafts(itemId).catch(() => ({ ok: false, drafts: [] })),
      ]);
      setGlobalReview(revRes.review || null);
      setShotMediaStates(mediaRes.states || {});
      setLocalDrafts(draftsRes.drafts || []);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    setGlobalReview(null);
    setShotMediaStates({});
    setShotGenNotice({});
    setLocalDrafts([]);
    setOpenLocalAiBox(null);
    setLocalAiInput('');
    setExpandedIssueDrawerShots({});
    setHoverPreview(null);
    if (activeItem?.id) {
      void refreshDualDirectorState(activeItem.id);
    }
  }, [activeItem?.id, refreshDualDirectorState]);

  useEffect(() => {
    if (activeItem?.id) {
      void refreshDualDirectorState(activeItem.id);
    }
  }, [activeItem?.currentVersionNumber, activeItem?.updatedAt, activeItem?.id, refreshDualDirectorState]);

  function replaceActiveItemInList(updated: ReverseLabItemView) {
    setItems((prev) => {
      const exists = prev.some((it) => it.id === updated.id);
      const next = exists ? prev.map((it) => (it.id === updated.id ? updated : it)) : [updated, ...prev];
      return next.sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''));
    });
  }

  async function handleRunGlobalReview() {
    if (!activeItem || runningGlobalReview) return;
    setRunningGlobalReview(true);
    try {
      const res = await apiRunGlobalReview(activeItem.id);
      setGlobalReview(res.review);
      const openCount = (res.review.issues || []).filter((i) => i.status === 'open').length;
      onNotify(`全局审片完成：共标记 ${openCount} 项待留意点（只读审片，未改动任何正式提示词）`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '全局审片失败');
    } finally {
      setRunningGlobalReview(false);
    }
  }

  async function handleUpdateGlobalReviewIssue(issueId: string, status: ReviewIssueStatusView) {
    if (!activeItem) return;
    try {
      const res = await apiUpdateGlobalReviewIssue(activeItem.id, issueId, status);
      setGlobalReview(res.review);
      onNotify(status === 'resolved' ? '已标记该问题为已处理' : status === 'ignored' ? '已忽略该提醒（不阻止生成）' : '已重新打开该问题');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '更新审片标记失败');
    }
  }

  function handleJumpToShot(clipId: string, promptTarget?: LocalPromptTargetView) {
    setDetailTab('shots');
    setExpandedShotKeys((prev) => ({ ...prev, [clipId]: true }));
    if (promptTarget) {
      setOpenLocalAiBox({ clipId, target: promptTarget });
      setLocalAiInput('');
      if (promptTarget === 'image') {
        setExpandedImagePromptKeys((prev) => ({ ...prev, [clipId]: true }));
      }
    }
    window.setTimeout(() => {
      const el = document.querySelector(`[data-testid="shot-card-${clipId}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
  }

  async function handleProposeLocalPrompt(clipId: string, target: LocalPromptTargetView) {
    if (!activeItem || localAiProposing || !localAiInput.trim()) return;
    setLocalAiProposing(true);
    try {
      const res = await apiProposeLocalPrompt(activeItem.id, {
        clipId,
        target,
        instruction: localAiInput.trim(),
      });
      setLocalDrafts((prev) => [
        res.draft,
        ...prev.filter((d) => !(d.clipId === clipId && d.target === target && d.status === 'pending')),
      ]);
      onNotify(`已生成 ${clipId} 的${target === 'video' ? '动态视频' : '静态首帧图片'}修改预览，请核对后再确认保存`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '生成局部提示词预览失败');
    } finally {
      setLocalAiProposing(false);
    }
  }

  async function handleApplyLocalPromptDraft(draft: LocalPromptEditDraftView) {
    if (!activeItem || localAiApplyingId) return;
    setLocalAiApplyingId(draft.draftId);
    try {
      const res = await apiApplyLocalPromptDraft(activeItem.id, draft.draftId);
      replaceActiveItemInList(res.item);
      setLocalDrafts((prev) => prev.map((d) => (d.draftId === draft.draftId ? res.draft : d)));
      setLocalAiInput('');
      setOpenLocalAiBox(null);
      await refreshDualDirectorState(activeItem.id);
      onNotify(
        `已保存 ${draft.clipId} 的${draft.target === 'video' ? '动态视频提示词' : '静态首帧图片提示词'}（已存 v${res.item.currentVersionNumber}，其余镜头未动）`,
      );
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '保存局部提示词失败');
    } finally {
      setLocalAiApplyingId('');
    }
  }

  async function handleRejectLocalPromptDraft(draft: LocalPromptEditDraftView) {
    if (!activeItem) return;
    try {
      const res = await apiRejectLocalPromptDraft(activeItem.id, draft.draftId);
      setLocalDrafts((prev) => prev.map((d) => (d.draftId === draft.draftId ? res.draft : d)));
      onNotify('已取消本次局部提示词修改，原文未改动');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '取消修改失败');
    }
  }

  async function handleUnifiedShotGenerate(shotKey: string, isConfirmed: boolean) {
    if (!activeItem) return;
    if (isConfirmed) {
      onNotify(`镜头 ${shotKey} 已锁定，请先解锁后再生成参考图或视频`);
      return;
    }
    const lockId = `${activeItem.id}::${shotKey}`;
    if (shotGenInFlightRef.current.has(lockId)) return;

    const st = shotMediaStates[shotKey];
    const shouldGenerateImage = !st?.hasReferenceImage || st.referenceImageIsStale;
    const stage: 'image' | 'video' = shouldGenerateImage ? 'image' : 'video';

    shotGenInFlightRef.current.add(lockId);
    setShotGenInFlight((prev) => ({ ...prev, [shotKey]: stage }));
    setShotGenNotice((prev) => {
      const next = { ...prev };
      delete next[shotKey];
      return next;
    });

    try {
      if (stage === 'image') {
        const res = await apiGenerateSingleShotImage(activeItem.id, shotKey);
        replaceActiveItemInList(res.item);
        setShotMediaStates(res.mediaStates || {});
        if (res.shotResult?.status === 'succeeded') {
          setShotGenNotice((prev) => ({
            ...prev,
            [shotKey]: { tone: 'ok', text: '参考图已生成并绑定，现在可一键「生成视频」。' },
          }));
          onNotify(`镜头 ${shotKey} 参考图生成成功`);
        } else {
          const msg = res.shotResult?.error || '真实生图通道暂不可用（BLOCKED），未伪造结果';
          setShotGenNotice((prev) => ({
            ...prev,
            [shotKey]: { tone: 'warn', text: `生图受限：${msg}` },
          }));
          onNotify(`镜头 ${shotKey} 生图未完成：${msg}`);
        }
      } else {
        const res = await apiGenerateSingleShotVideo(activeItem.id, shotKey, { resolution: '720p' });
        replaceActiveItemInList(res.item);
        setShotMediaStates(res.mediaStates || {});
        if (res.shotResult?.status === 'verified') {
          setShotGenNotice((prev) => ({
            ...prev,
            [shotKey]: { tone: 'ok', text: '真实视频生成并通过解码校验，点击左侧缩略图可播放。' },
          }));
          onNotify(`镜头 ${shotKey} 视频生成成功`);
        } else {
          const msg = res.shotResult?.error || '真实视频通道暂不可用（BLOCKED），已保留当前参考图';
          setShotGenNotice((prev) => ({
            ...prev,
            [shotKey]: { tone: 'warn', text: `生视频受限（已保留参考图）：${msg}` },
          }));
          onNotify(`镜头 ${shotKey} 视频未完成：${msg}`);
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : '生成失败';
      setShotGenNotice((prev) => ({
        ...prev,
        [shotKey]: { tone: 'error', text: msg },
      }));
      onNotify(msg);
    } finally {
      shotGenInFlightRef.current.delete(lockId);
      setShotGenInFlight((prev) => {
        const next = { ...prev };
        delete next[shotKey];
        return next;
      });
    }
  }

  function handleThumbMouseEnter(
    e: React.MouseEvent<HTMLElement>,
    data: { kind: 'image' | 'video'; src: string; caption: string; staleNote?: string },
  ) {
    const rect = e.currentTarget.getBoundingClientRect();
    const previewW = 360;
    const previewH = 260;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // 锚定在缩略图左缘，上下智能避让视口边界，绝不挤压卡片布局且绝不遮挡右侧操作按钮区
    const left = Math.max(12, Math.min(rect.left, vw - previewW - 16));
    const preferBelow = rect.bottom + previewH + 16 <= vh;
    const top = preferBelow ? rect.bottom + 8 : Math.max(12, rect.top - previewH - 8);
    setHoverPreview({ ...data, top, left });
  }

  function handleThumbMouseLeave() {
    setHoverPreview(null);
  }

  function copyWithFeedback(key: string, text: string, label: string) {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    onNotify(`已复制${label}`);
    setTimeout(() => setCopiedKey((cur) => (cur === key ? '' : cur)), 1600);
  }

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
      const w = advisorRef.current?.offsetWidth || 430;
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

  async function handleSaveBrowserAuthConfig() {
    if (savingBrowserAuth) return;
    setSavingBrowserAuth(true);
    try {
      const res = await apiSaveReverseBrowserAuthConfig(cdpEndpointDraft.trim() || 'http://127.0.0.1:9222');
      setBrowserAuthStatus(res.status);
      onNotify(
        res.status.authorizedUserBrowserConnected
          ? `已连接你的本机授权浏览器（${res.status.browserVersion || 'Chrome'}）`
          : '已保存地址，但暂未检测到本机授权浏览器端口在线',
      );
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '保存浏览器授权配置失败');
    } finally {
      setSavingBrowserAuth(false);
    }
  }

  async function handleResumeParseJobWithBrowser() {
    if (!parseJob || resumingJob) return;
    setResumingJob(true);
    try {
      const res = await apiResumeReverseLinkJobWithBrowser(parseJob.jobId);
      setParseJob(res.job);
      onNotify('已提交「完成验证后重试」，正在继续获取真实视频…');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '继续解析失败');
    } finally {
      setResumingJob(false);
    }
  }

  async function handleRetryParseJobPublic() {
    if (!parseJob || retryingPublicJob) return;
    const retryUrl = parseJob.sourceUrl || parseJob.cleanUrl || sourceUrl.trim();
    if (!retryUrl) return;
    setRetryingPublicJob(true);
    try {
      const res = await apiStartReverseLinkJob({
        sourceUrl: retryUrl,
        userNotes: userNotes.trim() || undefined,
        preferAuthorizedBrowser: false,
      });
      setParseJob(res.job);
      onNotify('已重新发起抖音链接解析任务…');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '重新解析失败');
    } finally {
      setRetryingPublicJob(false);
    }
  }

  async function handleAttachLocalVideoToJob(file: File) {
    if (!parseJob) {
      void handleAnalyze(file);
      return;
    }
    setBlockedLinkNotice(null);
    try {
      const res = await apiAttachLocalVideoToReverseJob(parseJob.jobId, file);
      setParseJob(res.job);
      setVideoFile(null);
      onNotify('已关联本地视频并保留已解析的作品信息，正在进行真视频多模态分析…');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '关联本地视频失败');
    }
  }

  async function handleAnalyze(overrideFile?: File | null) {
    const fileToUse = overrideFile !== undefined ? overrideFile : videoFile;
    if ((!sourceUrl.trim() && !fileToUse) || analyzing || isJobRunning) return;

    // 优先主路径：直接粘贴链接（无本地文件）→ 走可靠链接解析状态机（自动获取真实抖音视频 + 多模态分析）
    if (sourceUrl.trim() && !fileToUse) {
      setBlockedLinkNotice(null);
      setShowParseTrace(false);
      try {
        const res = await apiStartReverseLinkJob({
          sourceUrl: sourceUrl.trim(),
          userNotes: userNotes.trim() || undefined,
          preferAuthorizedBrowser: false,
        });
        setParseJob(res.job);
        onNotify('已开始解析抖音链接并自动获取真实视频…');
      } catch (e) {
        onNotify(e instanceof Error ? e.message : '发起链接解析失败');
      }
      return;
    }

    // 备用入口：用户主动上传本地 MP4
    setAnalyzing(true);
    setBlockedLinkNotice(null);
    setParseJob(null);
    try {
      const res = await apiAnalyzeReverseVideo({
        sourceUrl: sourceUrl.trim() || undefined,
        titleHint: blockedLinkNotice?.meta?.titleHint,
        authorHint: blockedLinkNotice?.meta?.authorHint,
        userNotes: userNotes.trim() || undefined,
        videoFile: fileToUse || null,
      });
      setSourceUrl('');
      setUserNotes('');
      setVideoFile(null);
      setBlockedLinkNotice(null);
      replaceActiveItemInList(res.item);
      setSelectedId(res.item.id);
      setDetailTab('shots');
      onNotify(`已完成真视频多模态反推：${res.item.title}（${res.item.shots.length} 段可直接生产）`);
    } catch (e) {
      if (e instanceof ReverseLinkBlockedClientError) {
        setBlockedLinkNotice({ message: e.message, meta: e.parsedMeta });
        onNotify('平台拦截了直连下载，请通过授权浏览器或上传本地 MP4 继续');
      } else {
        onNotify(e instanceof Error ? e.message : '反推分析失败');
      }
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleSaveTitle() {
    if (!activeItem || !titleDraft.trim() || savingTitle) return;
    setSavingTitle(true);
    try {
      const res = await apiUpdateReverseItem(activeItem.id, { title: titleDraft.trim() });
      replaceActiveItemInList(res.item);
      setEditingTitle(false);
      onNotify('已保存作品标题');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '保存标题失败');
    } finally {
      setSavingTitle(false);
    }
  }

  async function handleToggleConfirmShot(shotKey: string) {
    if (!activeItem) return;
    const next = new Set(activeItem.confirmedShotIds || []);
    const willLock = !next.has(shotKey);
    if (willLock) next.add(shotKey);
    else next.delete(shotKey);
    try {
      const res = await apiUpdateReverseItem(activeItem.id, { confirmedShotIds: [...next] });
      replaceActiveItemInList(res.item);
      onNotify(willLock ? `已确认锁定 ${shotKey}（后续 AI 改词将保护本段不被覆盖）` : `已解除 ${shotKey} 的锁定`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '更新锁定状态失败');
    }
  }

  async function handleSaveShotInlineEdit() {
    if (!activeItem || editingShotIdx === null || !shotDraft || savingShotEdit) return;
    setSavingShotEdit(true);
    try {
      const nextShots = activeItem.shots.map((s, idx) => (idx === editingShotIdx ? shotDraft : s));
      const res = await apiUpdateReverseItem(activeItem.id, {
        shots: nextShots,
        createSnapshot: true,
        snapshotSummary: `手动微调了 ${shotDraft.shotId}`,
      });
      replaceActiveItemInList(res.item);
      setEditingShotIdx(null);
      setShotDraft(null);
      onNotify(`已保存 ${shotDraft.shotId} 的修改并自动留存新版本`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '保存镜头修改失败');
    } finally {
      setSavingShotEdit(false);
    }
  }

  async function handleManualSnapshot() {
    if (!activeItem || savingSnapshot) return;
    setSavingSnapshot(true);
    try {
      const res = await apiCreateReverseSnapshot(activeItem.id, {
        summary: `手动存档（共 ${activeItem.shots.length} 段${activeItem.publishKit ? ' + 发布素材' : ''}）`,
      });
      replaceActiveItemInList(res.item);
      onNotify(`已保存作品版本 v${res.item.currentVersionNumber || res.item.versions?.length || 1}`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '保存版本失败');
    } finally {
      setSavingSnapshot(false);
    }
  }

  async function handleRestoreVersion(versionId: string, label: string) {
    if (!activeItem || restoringVersionId) return;
    setRestoringVersionId(versionId);
    try {
      const res = await apiRestoreReverseVersion(activeItem.id, versionId);
      replaceActiveItemInList(res.item);
      setVersionsOpen(false);
      onNotify(`已恢复到「${label}」（当前自动记录为 v${res.item.currentVersionNumber}，随时可再次回切）`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '恢复历史版本失败');
    } finally {
      setRestoringVersionId('');
    }
  }

  async function handleDuplicateItem(id: string) {
    if (duplicatingId) return;
    setDuplicatingId(id);
    try {
      const res = await apiDuplicateReverseItem(id);
      replaceActiveItemInList(res.item);
      setSelectedId(res.item.id);
      onNotify(`已复制出独立新作品：《${res.item.title}》`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '复制作品失败');
    } finally {
      setDuplicatingId('');
    }
  }

  async function handleConfirmDeleteItem() {
    if (!deleteConfirmItem || deletingItem) return;
    setDeletingItem(true);
    try {
      await apiDeleteReverseItem(deleteConfirmItem.id);
      const removedId = deleteConfirmItem.id;
      setDeleteConfirmItem(null);
      if (selectedId === removedId) setSelectedId('');
      await loadData();
      onNotify(`已删除作品《${deleteConfirmItem.title}》`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '删除失败');
    } finally {
      setDeletingItem(false);
    }
  }

  async function handleApplyPendingChanges() {
    if (!activeItem || applyingShots) return;
    if (pendingPatchItemId && pendingPatchItemId !== activeItem.id) {
      onNotify('当前已切换到其他作品，为防串改已拦截本次应用，请重新与 AI 确认');
      setPendingShots(null);
      setPendingBrief(null);
      return;
    }
    if ((!pendingShots || pendingShots.length === 0) && !pendingBrief) return;
    setApplyingShots(true);
    try {
      const res = await apiApplyReverseShots(activeItem.id, {
        updatedShots: pendingShots || [],
        summary: pendingSummary || undefined,
        updatedCreativeBrief: pendingBrief,
        respectConfirmed: true,
      });
      replaceActiveItemInList(res.item);
      setPendingShots(null);
      setPendingBrief(null);
      setPendingSummary('');
      setPendingScope('');
      setPendingPatchItemId('');
      setDetailTab('shots');
      const skippedHint =
        res.skippedConfirmedShotIds?.length > 0
          ? `（已保护未改动锁定段：${res.skippedConfirmedShotIds.join('、')}）`
          : '';
      onNotify(
        `已应用并自动存档为 v${res.item.currentVersionNumber}：更新 ${res.appliedShotIds.length} 段${skippedHint}`,
      );
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '应用修改失败');
    } finally {
      setApplyingShots(false);
    }
  }

  async function handleRestoreOriginalShots() {
    if (!activeItem || restoringShots) return;
    setRestoringShots(true);
    try {
      const res = await apiRestoreReverseShots(activeItem.id);
      replaceActiveItemInList(res.item);
      onNotify('已恢复为最初原版内容，并保留恢复前版本记录');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '恢复原版失败');
    } finally {
      setRestoringShots(false);
    }
  }

  async function handleGeneratePublishKit(forceOverwrite = false) {
    if (!activeItem || generatingPublishKit) return;
    setGeneratingPublishKit(true);
    try {
      const res = await apiGeneratePublishKit(activeItem.id, {
        platform: publishPlatform,
        forceOverwrite,
      });
      replaceActiveItemInList(res.item);
      setPublishDraft(JSON.parse(JSON.stringify(res.publishKit)));
      setPublishOverwriteConfirm(false);
      onNotify(`已按当前版本 v${res.item.currentVersionNumber || 1} 生成账号发布素材，可直接复制使用`);
    } catch (e) {
      if (e instanceof PublishKitOverwriteBlockedClientError) {
        setPublishOverwriteConfirm(true);
        onNotify('已拦截覆盖：当前发布素材包含你的手动编辑，请确认是否覆盖或直接沿用');
      } else {
        onNotify(e instanceof Error ? e.message : '生成发布素材失败');
      }
    } finally {
      setGeneratingPublishKit(false);
    }
  }

  async function handleSavePublishDraft() {
    if (!activeItem || !publishDraft || savingPublishKit) return;
    setSavingPublishKit(true);
    try {
      const res = await apiUpdatePublishKit(activeItem.id, publishDraft);
      replaceActiveItemInList(res.item);
      setPublishOverwriteConfirm(false);
      onNotify('已保存账号发布素材修改（已开启手动文案防覆盖保护）');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '保存发布素材失败');
    } finally {
      setSavingPublishKit(false);
    }
  }

  async function handleConfirmPublishKitCurrentVersion() {
    if (!activeItem || confirmingPublishKit) return;
    setConfirmingPublishKit(true);
    try {
      const res = await apiConfirmPublishKit(activeItem.id);
      replaceActiveItemInList(res.item);
      setPublishOverwriteConfirm(false);
      onNotify(`已确认当前发布文案适配作品 v${res.item.currentVersionNumber || 1}（未修改你的文案内容）`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '确认发布素材版本失败');
    } finally {
      setConfirmingPublishKit(false);
    }
  }

  async function handleRunConsistencyAudit() {
    if (!activeItem || auditingConsistency) return;
    setAuditingConsistency(true);
    setActiveQualityTool('audit');
    try {
      const res = await apiAuditReverseConsistency(activeItem.id);
      replaceActiveItemInList(res.item);
      onNotify(`已完成 9 项六段一致性审计：综合 ${res.audit.overallScore} 分`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '六段一致性审计失败');
    } finally {
      setAuditingConsistency(false);
    }
  }

  async function handleDiagnoseMediaChannels() {
    if (diagnosingChannels) return;
    setDiagnosingChannels(true);
    try {
      const res = await apiDiagnoseReverseMediaChannels();
      setChannelDiag(res.report);
      onNotify(
        res.report.summary.blockingReason
          ? `通道诊断完成（受限）：${res.report.summary.blockingReason}`
          : '真实生图/生视频通道诊断完成',
      );
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '通道诊断失败');
    } finally {
      setDiagnosingChannels(false);
    }
  }

  async function handleRunTestGenerateShots() {
    if (!activeItem || testGenerating) return;
    setTestGenerating(true);
    setActiveQualityTool('testgen');
    try {
      const res = await apiTestGenerateReverseShots(activeItem.id, {
        chainReference: testGenChainRef,
      });
      replaceActiveItemInList(res.item);
      const blockedCount = res.run.blockedCount || 0;
      onNotify(
        res.run.succeededCount > 0
          ? `真实通道生图完成：成功 ${res.run.succeededCount} 镜，受限 ${blockedCount} 镜，失败 ${res.run.failedCount} 镜`
          : blockedCount > 0
            ? `生图通道受限（BLOCKED ${blockedCount} 镜，已停止无意义重试，请查看配额原因）`
            : `试生成未产出图片（真实通道返回失败 ${res.run.failedCount} 镜，请查看具体原因）`,
      );
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '真实通道试生成失败');
    } finally {
      setTestGenerating(false);
    }
  }

  async function handleRunTestGenerateVideos() {
    if (!activeItem || videoGenerating) return;
    setVideoGenerating(true);
    setActiveQualityTool('testgen');
    try {
      const res = await apiTestGenerateReverseVideos(activeItem.id, {
        clipIds: ['CLIP_01', 'CLIP_02', 'CLIP_03'],
        resolution: '720p',
      });
      replaceActiveItemInList(res.item);
      onNotify(
        res.run.verifiedCount > 0
          ? `真实视频生成并解码校验通过 ${res.run.verifiedCount}/${res.run.shots.length} 镜`
          : res.run.blockedCount > 0
            ? `真实视频通道受限（BLOCKED ${res.run.blockedCount} 镜，未伪造视频）`
            : `真实视频生成未通过解码校验（失败 ${res.run.failedCount} 镜）`,
      );
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '真实视频生成失败');
    } finally {
      setVideoGenerating(false);
    }
  }

  async function handleRunOriginalAdaptation() {
    if (!activeItem || adaptingOriginal) return;
    if (!adaptRelationship.trim() || !adaptSetting.trim() || !adaptConflict.trim()) {
      onNotify('请填写新人物关系、新故事背景与新核心冲突，确保真正原创重构');
      return;
    }
    setAdaptingOriginal(true);
    try {
      const res = await apiOriginalAdaptReverseItem(activeItem.id, {
        newRelationship: adaptRelationship.trim(),
        newSetting: adaptSetting.trim(),
        newConflict: adaptConflict.trim(),
        newEndingHint: adaptEndingHint.trim() || undefined,
        respectConfirmed: true,
      });
      replaceActiveItemInList(res.item);
      const lockedNote =
        res.skippedConfirmedShotIds.length > 0
          ? `（已保护未动锁定镜头：${res.skippedConfirmedShotIds.join('、')}）`
          : '';
      onNotify(
        `已完成深度原创改编并存档为 v${res.item.currentVersionNumber}，更新 ${res.appliedShotIds.length} 段${lockedNote}`,
      );
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '深度原创改编失败');
    } finally {
      setAdaptingOriginal(false);
    }
  }

  async function sendAdvisorTurn(text: string) {
    const trimmed = text.trim();
    if (!trimmed || !activeItem || advisorBusy) return;
    const targetItemId = activeItem.id;
    const userMsg: ReverseChatMessageView = {
      id: `local_u_${Date.now()}`,
      role: 'user',
      text: trimmed,
      createdAt: new Date().toISOString(),
    };
    const nextHist = [...advisorMessages.filter((m) => m.id !== 'welcome'), userMsg];
    setAdvisorMessages([...advisorMessages, userMsg]);
    setAdvisorInput('');
    setAdvisorBusy(true);
    try {
      const res = await apiReverseAiAssist({
        itemId: targetItemId,
        mode: 'chat',
        messages: nextHist.map((m) => ({ role: m.role, text: m.text })),
      });
      if (res.chatHistory && res.chatHistory.length > 0) {
        setAdvisorMessages(res.chatHistory);
        setItems((prev) =>
          prev.map((it) => (it.id === targetItemId ? { ...it, chatHistory: res.chatHistory } : it)),
        );
      } else {
        setAdvisorMessages((prev) => [
          ...prev,
          {
            id: `local_a_${Date.now()}`,
            role: 'assistant',
            text: res.reply,
            createdAt: new Date().toISOString(),
            followUps: res.followUps,
          },
        ]);
      }
      if ((res.updatedShots && res.updatedShots.length > 0) || res.updatedCreativeBrief) {
        setPendingPatchItemId(targetItemId);
        setPendingShots(res.updatedShots || []);
        setPendingBrief(res.updatedCreativeBrief || null);
        setPendingSummary(
          res.updatedSummary ||
            (res.updatedShots?.length ? `已改好 ${res.updatedShots.length} 段内容` : '已更新故事改编方案'),
        );
        setPendingScope(res.editScope || '');
      }
      if (res.draftRemix) setAdvisorDraftRemix(res.draftRemix);
    } catch (e) {
      setAdvisorMessages((prev) => [
        ...prev,
        {
          id: `local_err_${Date.now()}`,
          role: 'assistant',
          createdAt: new Date().toISOString(),
          text: e instanceof Error ? e.message : 'AI 暂时无响应，请检查 AI 通道配置',
        },
      ]);
    } finally {
      setAdvisorBusy(false);
    }
  }

  async function handleResetAdvisorChat() {
    if (!activeItem) return;
    try {
      const res = await apiClearReverseChat(activeItem.id);
      replaceActiveItemInList(res.item);
      setAdvisorMessages([createWelcomeMessage(activeItem.title)]);
      setPendingShots(null);
      setPendingBrief(null);
      setPendingSummary('');
      setPendingScope('');
      setAdvisorDraftRemix(null);
      onNotify('已清空本作品的对话记录');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '清空对话失败');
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

  function applyIdeaToForm(idea: ReverseRemixIdeaView) {
    setRemixProjectName(idea.projectName || '');
    setRemixPremise(idea.newPremise || '');
    setRemixTwist(idea.relationTwist || '');
    setRemixPunchline(idea.punchlineHint || '');
    setDetailTab('pro');
    setShowAdvancedRemix(true);
    onNotify(`已一键填入选题《${idea.projectName}》`);
  }

  async function handleGenerateIdeas() {
    if (!activeItem || ideasLoading) return;
    setIdeasLoading(true);
    try {
      const res = await apiReverseAiAssist({ itemId: activeItem.id, mode: 'ideas' });
      setAiIdeas(res.ideas || []);
      onNotify(res.reply || '已生成 3 套原创选题');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : 'AI 生成选题失败');
    } finally {
      setIdeasLoading(false);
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
      onNotify(`已生成新剧《${res.projectName}》`);
      await onOpenProject(res.projectName);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '复用建剧失败');
    } finally {
      setRemixing(false);
    }
  }

  const publishStaleness = activeItem?.publishKitStaleness || null;
  const isPublishStale =
    publishStaleness !== null
      ? publishStaleness.isStale
      : Boolean(activeItem?.publishKit?.generatedFromVersion) &&
        Boolean(activeItem?.currentVersionNumber) &&
        (activeItem?.publishKit?.generatedFromVersion || 0) < (activeItem?.currentVersionNumber || 1);

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 pt-5 pb-28 space-y-5">
      {/* 顶栏：极简导入条（主入口：直接粘贴抖音链接自动取视频；备用入口：上传本地 MP4） */}
      <section className="rounded-2xl spotlight-card p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <Flame className="w-4 h-4 text-amber-400" />
            <h2 className="text-base font-semibold text-zinc-100">爆款反推 · 账号内容生产台</h2>
            <span className="text-xs text-zinc-300 hidden xl:inline">
              粘贴抖音 / B站 / 快手 / 小红书链接 → 自动拉取真实视频并多模态拆解 → AI 改编导演精准改稿
            </span>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <a
              href={getReverseBackupExportUrl()}
              download
              className="h-8 px-2.5 rounded-lg border border-zinc-700 bg-[#151824] hover:border-amber-400/60 text-[11px] font-medium text-zinc-200 inline-flex items-center gap-1.5 transition-colors"
              title="导出全部爆款反推作品、历史快照、媒体文件与 SHA-256 清单"
            >
              <Download className="w-3.5 h-3.5 text-amber-400" />
              导出完整 ZIP
            </a>
            <button
              type="button"
              disabled={restoringZip}
              onClick={() => backupFileInputRef.current?.click()}
              className="h-8 px-2.5 rounded-lg border border-zinc-700 bg-[#151824] hover:border-cyan-400/60 text-[11px] font-medium text-zinc-200 inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
              title="隔离校验 SHA-256 并以默认非覆盖模式恢复备份 ZIP"
            >
              {restoringZip ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5 text-cyan-400" />}
              校验恢复 ZIP
            </button>
            <input
              ref={backupFileInputRef}
              type="file"
              accept=".zip,application/zip"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleRestoreZipFile(f);
              }}
            />
            <button
              type="button"
              onClick={() => {
                setShowBrowserAuthPanel((v) => !v);
                void loadBrowserAuth();
              }}
              className={`h-8 px-2.5 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1.5 transition-colors ${
                browserAuthStatus?.authorizedUserBrowserConnected
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/15'
                  : browserAuthStatus?.publicBrowserEngineAvailable
                    ? 'border-cyan-500/35 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/15'
                    : 'border-zinc-700 bg-[#151824] text-zinc-300 hover:border-zinc-500'
              }`}
            >
              <Globe className="w-3.5 h-3.5" />
              {browserAuthStatus?.authorizedUserBrowserConnected
                ? '授权浏览器已连接'
                : browserAuthStatus?.publicBrowserEngineAvailable
                  ? '公开解析引擎就绪'
                  : '浏览器解析状态'}
            </button>
            {activeItem && (
              <button
                type="button"
                onClick={() => setAdvisorOpen(true)}
                className="h-8 px-3.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Wand2 className="w-3.5 h-3.5" />
                跟 AI 聊着改编 / 改镜头
              </button>
            )}
          </div>
        </div>

        {/* Cloud Run 临时盘持续风险告警（未接入 Firestore+GCS 前绝不隐瞒，提供即时 ZIP 备份与只读自检入口） */}
        {storageStatus && !storageStatus.coldStartSafe && (
          <div className="rounded-xl border border-rose-500/50 bg-rose-500/10 px-3.5 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 text-xs">
            <div className="flex items-start gap-2.5 min-w-0">
              <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5 min-w-0">
                <div className="font-semibold text-rose-200 flex items-center gap-2 flex-wrap">
                  <span>持久化状态：BLOCKED（临时容器盘 {storageStatus.mountFsType} · 容器冷启动后数据可能丢失）</span>
                </div>
                <div className="text-[11px] text-rose-100/85 leading-relaxed">
                  {storageStatus.warningMessage}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              <a
                href={getReverseBackupExportUrl()}
                download
                className="h-7 px-3 rounded-lg bg-rose-500 hover:bg-rose-400 text-zinc-950 text-[11px] font-semibold inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                立即导出完整 ZIP
              </a>
              <button
                type="button"
                disabled={checkingIntegrity}
                onClick={() => void handleRunIntegrityCheck()}
                className="h-7 px-2.5 rounded-lg border border-rose-400/40 bg-[#151824] hover:border-rose-300 text-[11px] text-rose-100 inline-flex items-center gap-1.5"
              >
                {checkingIntegrity ? <Loader2 className="w-3 h-3 animate-spin" /> : <HardDrive className="w-3 h-3" />}
                完整性自检
              </button>
            </div>
          </div>
        )}

        {integrityReport && (
          <div className="rounded-xl border border-zinc-700/80 bg-[#0F121B] px-3.5 py-2.5 text-[11px] flex items-center justify-between gap-3 flex-wrap">
            <div className="text-zinc-200">
              只读完整性对账：共 <span className="font-semibold">{integrityReport.totalItems}</span> 部作品 · 通过{' '}
              <span className="text-emerald-300 font-semibold">{integrityReport.passedItems}</span> · 警告{' '}
              <span className="text-amber-300 font-semibold">{integrityReport.totalWarnings}</span> · 错误{' '}
              <span className="text-rose-300 font-semibold">{integrityReport.totalErrors}</span>
            </div>
            <button
              type="button"
              onClick={() => setIntegrityReport(null)}
              className="text-zinc-400 hover:text-zinc-200 inline-flex items-center gap-1"
            >
              <X className="w-3.5 h-3.5" />
              收起
            </button>
          </div>
        )}

        {/* 浏览器会话与合规状态面板（折叠展开） */}
        {showBrowserAuthPanel && browserAuthStatus && (
          <div className="rounded-xl border border-zinc-700/80 bg-[#0F121B] p-3.5 space-y-2.5 text-xs">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="font-semibold text-zinc-100 inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  抖音链接解析引擎 &amp; 授权浏览器会话状态
                </div>
                <div className="text-[11px] text-zinc-300 leading-relaxed">{browserAuthStatus.statusMessage}</div>
              </div>
              <button
                type="button"
                onClick={() => setShowBrowserAuthPanel(false)}
                className="p-1 rounded text-zinc-500 hover:text-zinc-200"
                title="收起"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
              <div className="rounded-lg border border-zinc-800 bg-[#141724] px-3 py-2 space-y-0.5">
                <div className="text-zinc-400">1. 公开作品浏览器引擎（无需登录）</div>
                <div className={browserAuthStatus.publicBrowserEngineAvailable ? 'text-emerald-300 font-medium' : 'text-rose-300'}>
                  {browserAuthStatus.publicBrowserEngineAvailable
                    ? '已就绪 · 可直接打开公开抖音链接提取真实 MP4'
                    : '未检测到可用运行时'}
                </div>
              </div>
              <div className="rounded-lg border border-zinc-800 bg-[#141724] px-3 py-2 space-y-0.5">
                <div className="text-zinc-400">2. 用户本机授权浏览器会话（处理需登录/验证作品）</div>
                <div className={browserAuthStatus.authorizedUserBrowserConnected ? 'text-emerald-300 font-medium' : 'text-amber-300'}>
                  {browserAuthStatus.authorizedUserBrowserConnected
                    ? `已连接（${browserAuthStatus.browserVersion || 'Chrome'} · 抖音标签页 ${browserAuthStatus.openDouyinTabsCount} 个）`
                    : browserAuthStatus.environmentType === 'cloud_preview'
                      ? '云端预览环境无法直连你本机 Chrome（公开作品仍可直接解析）'
                      : '未连接（可选：本机开启 Chrome 调试端口后连接）'}
                </div>
              </div>
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-0.5">
              <input
                type="text"
                value={cdpEndpointDraft}
                onChange={(e) => setCdpEndpointDraft(e.target.value)}
                placeholder="仅限本机地址：http://127.0.0.1:9222"
                className="flex-1 h-8 rounded-lg px-2.5 text-[11px] spotlight-input"
              />
              <button
                type="button"
                disabled={savingBrowserAuth}
                onClick={() => void handleSaveBrowserAuthConfig()}
                className="h-8 px-3 rounded-lg border border-zinc-700 bg-zinc-800/80 hover:border-amber-400/60 text-[11px] text-zinc-100 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                {savingBrowserAuth ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                检测并保存本机连接
              </button>
            </div>
            <div className="text-[11px] text-zinc-400 leading-relaxed">{browserAuthStatus.complianceNote}</div>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-center">
          <div className="lg:col-span-5 relative">
            <Link2 className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={sourceUrl}
              onChange={(e) => {
                setSourceUrl(e.target.value);
                if (blockedLinkNotice) setBlockedLinkNotice(null);
              }}
              placeholder="直接粘贴抖音 / B站 / 快手 / 小红书分享口令或公开链接（自动解析真实视频）"
              className="w-full h-9 rounded-lg pl-8 pr-3 text-xs spotlight-input"
            />
          </div>
          <div className="lg:col-span-3">
            <input
              type="text"
              value={userNotes}
              onChange={(e) => setUserNotes(e.target.value)}
              placeholder="可选：你的改编方向或补充说明（如想拍现代农村版）"
              className="w-full h-9 rounded-lg px-3 text-xs spotlight-input"
            />
          </div>
          <div className="lg:col-span-2">
            <label
              title="备用入口：若平台要求登录/限制访问，可直接上传已保存的本地视频"
              className="h-9 px-3 rounded-lg border border-zinc-700/80 bg-[#151824] hover:border-amber-400/60 text-xs text-zinc-200 flex items-center justify-center gap-1.5 cursor-pointer truncate"
            >
              <Upload className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span className="truncate">{videoFile ? videoFile.name : '备用：上传 MP4'}</span>
              <input
                type="file"
                accept="video/mp4,video/quicktime,video/webm,video/*"
                className="hidden"
                onChange={(e) => setVideoFile(e.target.files?.[0] || null)}
              />
            </label>
          </div>
          <div className="lg:col-span-2">
            <button
              type="button"
              disabled={analyzing || isJobRunning || (!sourceUrl.trim() && !videoFile)}
              onClick={() => void handleAnalyze()}
              className="w-full h-9 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
            >
              {analyzing || isJobRunning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
              {isJobRunning
                ? parseJob?.statusLabel || '解析处理中…'
                : analyzing
                  ? 'AI 看片拆解中…'
                  : '解析并反推'}
            </button>
          </div>
        </div>

        {/* 可靠链接解析状态机实时状态组件（含 awaiting_browser_auth 验证引导与各阶段下一步按钮） */}
        {parseJob && (
          <ReverseParseStatusPanel
            job={parseJob}
            browserAuthStatus={browserAuthStatus}
            resumingJob={resumingJob}
            retryingPublic={retryingPublicJob}
            showTrace={showParseTrace}
            copiedKey={copiedKey}
            onToggleTrace={() => setShowParseTrace((v) => !v)}
            onDismiss={() => setParseJob(null)}
            onCopyUrl={(url) =>
              copyWithFeedback(
                'auth-target-url',
                url,
                '原作品链接（请粘贴到你的浏览器打开并完成正常验证）',
              )
            }
            onResumeAfterAuth={() => void handleResumeParseJobWithBrowser()}
            onRetryPublic={() => void handleRetryParseJobPublic()}
            onOpenBrowserConfig={() => {
              setShowBrowserAuthPanel(true);
              void loadBrowserAuth();
            }}
            onPickLocalVideo={() => fallbackFileInputRef.current?.click()}
            onJumpToTab={(tab) => setDetailTab(tab)}
          />
        )}

        {/* 兼容同步接口降级提示 */}
        {blockedLinkNotice && !parseJob && (
          <div className="rounded-xl border border-amber-500/45 bg-amber-500/[0.09] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="text-xs font-semibold text-amber-200 inline-flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                平台拦截了直接下载，为避免凭标题猜测，请通过授权浏览器或上传本地视频继续
              </div>
              <div className="text-[11px] text-zinc-300 leading-relaxed">{blockedLinkNotice.message}</div>
              {(blockedLinkNotice.meta?.cleanUrl || blockedLinkNotice.meta?.titleHint || blockedLinkNotice.meta?.awemeId) && (
                <div className="text-[11px] text-amber-100/80 flex flex-wrap gap-x-3 gap-y-0.5 pt-0.5">
                  {blockedLinkNotice.meta.titleHint && <span>已识别标题：{blockedLinkNotice.meta.titleHint}</span>}
                  {blockedLinkNotice.meta.authorHint && <span>作者：{blockedLinkNotice.meta.authorHint}</span>}
                  {blockedLinkNotice.meta.awemeId && <span>作品 ID：{blockedLinkNotice.meta.awemeId}</span>}
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={analyzing}
                onClick={() => fallbackFileInputRef.current?.click()}
                className="h-8 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" />
                上传本地视频继续反推
              </button>
              <button
                type="button"
                onClick={() => setBlockedLinkNotice(null)}
                className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-zinc-700 text-zinc-400 hover:text-zinc-100"
                title="关闭提示"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        <input
          ref={fallbackFileInputRef}
          type="file"
          accept="video/mp4,video/quicktime,video/webm,video/*"
          className="hidden"
          onChange={(e) => {
            const picked = e.target.files?.[0] || null;
            if (picked) {
              if (parseJob) void handleAttachLocalVideoToJob(picked);
              else void handleAnalyze(picked);
            }
            e.target.value = '';
          }}
        />
      </section>

      {/* 主体：左侧独立作品历史管理 + 右侧主工作区 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <aside className="lg:col-span-3 space-y-3">
          <div className="rounded-2xl spotlight-card p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5">
                <Film className="w-3.5 h-3.5 text-amber-400" />
                我的创作作品（{items.length}）
              </div>
              <span className="text-[10px] text-zinc-500">数据独立保存</span>
            </div>

            {loading ? (
              <div className="py-6 flex items-center justify-center gap-2 text-xs text-zinc-500">
                <Loader2 className="w-4 h-4 animate-spin" />
                加载中…
              </div>
            ) : items.length === 0 ? (
              <div className="py-6 text-center text-xs text-zinc-500">
                还没有作品，在上方粘贴链接或上传本地视频即可开始。
              </div>
            ) : (
              <div className="space-y-2 max-h-[68vh] overflow-y-auto pr-0.5">
                {items.map((it) => {
                  const active = activeItem?.id === it.id;
                  return (
                    <div
                      key={it.id}
                      onClick={() => setSelectedId(it.id)}
                      className={`p-3 rounded-xl border cursor-pointer transition-all space-y-1.5 ${
                        active
                          ? 'border-amber-400/65 bg-amber-500/10'
                          : 'border-zinc-800/90 bg-[#12141E]/70 hover:border-zinc-700'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-xs font-semibold text-zinc-100 line-clamp-2 leading-snug">
                          {it.title}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={duplicatingId === it.id}
                            title="复制为独立新作品"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDuplicateItem(it.id);
                            }}
                            className="p-1 rounded text-zinc-500 hover:text-cyan-300 hover:bg-zinc-800/80"
                          >
                            {duplicatingId === it.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <CopyPlus className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            title="删除该作品（需二次确认）"
                            onClick={(e) => {
                              e.stopPropagation();
                              setDeleteConfirmItem(it);
                            }}
                            className="p-1 rounded text-zinc-500 hover:text-rose-400 hover:bg-zinc-800/80"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="text-[11px] text-zinc-400 flex items-center justify-between gap-1">
                        <span className="truncate">
                          {it.author} · {it.probe.duration}s · {it.shots.length} 段
                        </span>
                        <span className="font-mono text-[10px] text-zinc-500 shrink-0">
                          v{it.currentVersionNumber || it.versions?.length || 1}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {it.creativeBrief?.isOriginalAdaptation && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-400/35 text-[10px] text-emerald-200">
                            已原创改编
                          </span>
                        )}
                        {(it.aiModifiedShotIds?.length || 0) > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-400/35 text-[10px] text-cyan-200">
                            改过 {it.aiModifiedShotIds?.length} 段
                          </span>
                        )}
                        {it.publishKit && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-400/35 text-[10px] text-amber-200">
                            含发布文案
                          </span>
                        )}
                      </div>
                      {it.updatedAt && (
                        <div className="text-[10px] text-zinc-500">更新于 {formatShortTime(it.updatedAt)}</div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </aside>

        {/* 右侧主工作区 */}
        <section className="lg:col-span-9 space-y-4">
          {!activeItem ? (
            <div className="rounded-2xl spotlight-card p-12 text-center text-xs text-zinc-500">
              请在左侧选择一条作品，或在上方导入新的参考视频
            </div>
          ) : (
            <div className="rounded-2xl spotlight-card overflow-hidden">
              {/* 作品首页概览：封面 + 标题 + 一句话故事 + 关键数量 + AI 核心结论 */}
              {(() => {
                const dg = activeItem.directorGraph;
                const charCount = dg?.characters?.length ?? null;
                const sceneCount = dg?.scenes?.length ?? null;
                const shotCount = activeItem.shots.length;
                const lockedCount = activeItem.confirmedShotIds?.length || 0;
                const versionNum = activeItem.currentVersionNumber || 1;
                const adaptStatusLabel = activeItem.creativeBrief?.isOriginalAdaptation
                  ? `原创改编版 · v${versionNum}`
                  : versionNum > 1 || (activeItem.aiModifiedShotIds?.length || 0) > 0
                    ? `定向改编中 · v${versionNum}`
                    : `原版反推 · v${versionNum}`;
                const storyOneLiner =
                  dg?.story?.premise ||
                  activeItem.creativeBrief?.corePremise ||
                  activeItem.reusableFormula?.summary ||
                  '已完成真实视频结构拆解，可直接在下方与 AI 改编导演对话微调。';
                const coreConclusion =
                  dg?.story?.openingHookReason ||
                  activeItem.reusableFormula?.summary ||
                  activeItem.productionPlan?.strategyTitle ||
                  '';
                const coverSheetRel = activeItem.adaptiveContactSheetRel || activeItem.contactSheetRel;

                return (
                  <div
                    data-testid="work-overview-hero"
                    className="p-5 border-b border-zinc-800/90 bg-[#10121C]/85 space-y-4"
                  >
                    <div className="flex flex-col sm:flex-row items-start gap-5">
                      {/* 作品视频封面 */}
                      <div className="w-full sm:w-44 aspect-video rounded-lg overflow-hidden border border-zinc-800 bg-[#0A0C12] shrink-0 relative">
                        {activeItem.videoRel ? (
                          <video
                            src={`/api/reverse-lab/media/${activeItem.videoRel}#t=0.5`}
                            preload="metadata"
                            muted
                            playsInline
                            className="w-full h-full object-cover"
                          />
                        ) : coverSheetRel ? (
                          <img
                            src={`/api/reverse-lab/media/${coverSheetRel}`}
                            alt={activeItem.title}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover cursor-zoom-in"
                            onClick={() =>
                              setLightboxImage({
                                src: `/api/reverse-lab/media/${coverSheetRel}`,
                                caption: `${activeItem.title} · 关键帧参考`,
                              })
                            }
                          />
                        ) : (
                          <div className="w-full h-full flex flex-col items-center justify-center gap-1 text-zinc-600 text-xs">
                            <Film className="w-5 h-5" />
                            <span>暂无封面</span>
                          </div>
                        )}
                      </div>

                      {/* 作品核心摘要与操作 */}
                      <div className="min-w-0 flex-1 space-y-2.5">
                        <div className="flex items-start justify-between gap-3 flex-wrap">
                          <div className="min-w-0 flex-1">
                            {editingTitle ? (
                              <div className="flex items-center gap-2">
                                <input
                                  type="text"
                                  value={titleDraft}
                                  onChange={(e) => setTitleDraft(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') void handleSaveTitle();
                                    if (e.key === 'Escape') {
                                      setEditingTitle(false);
                                      setTitleDraft(activeItem.title);
                                    }
                                  }}
                                  className="h-9 px-3 rounded-lg text-base font-semibold spotlight-input flex-1 max-w-md"
                                  autoFocus
                                />
                                <button
                                  type="button"
                                  disabled={savingTitle}
                                  onClick={() => void handleSaveTitle()}
                                  className="h-9 px-3 rounded-lg bg-amber-500 text-zinc-950 text-xs font-semibold"
                                >
                                  {savingTitle ? '保存中…' : '保存'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingTitle(false);
                                    setTitleDraft(activeItem.title);
                                  }}
                                  className="h-9 px-2.5 rounded-lg border border-zinc-700 text-xs text-zinc-400"
                                >
                                  取消
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-2 min-w-0">
                                <h2 className="text-base sm:text-lg font-semibold text-zinc-100 truncate">
                                  {activeItem.title}
                                </h2>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setTitleDraft(activeItem.title);
                                    setEditingTitle(true);
                                  }}
                                  title="重命名作品"
                                  className="p-1 rounded text-zinc-500 hover:text-amber-300 shrink-0"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                          </div>

                          {/* 版本控制操作 */}
                          <div className="flex items-center gap-2 flex-wrap shrink-0">
                            <button
                              type="button"
                              disabled={savingSnapshot}
                              onClick={() => void handleManualSnapshot()}
                              className="h-8 px-3 rounded-lg border border-zinc-700/90 bg-[#151824] hover:border-amber-400/60 text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                            >
                              {savingSnapshot ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Save className="w-3.5 h-3.5 text-amber-400" />
                              )}
                              保存版本
                            </button>
                            <button
                              type="button"
                              onClick={() => setVersionsOpen((v) => !v)}
                              className={`h-8 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${
                                versionsOpen
                                  ? 'border-amber-400/60 bg-amber-500/15 text-amber-200'
                                  : 'border-zinc-700/90 bg-[#151824] hover:border-zinc-500 text-zinc-200'
                              }`}
                            >
                              <History className="w-3.5 h-3.5" />
                              历史版本 ({activeItem.versions?.length || 1})
                            </button>
                            {(activeItem.aiModifiedShotIds?.length || 0) > 0 && (
                              <button
                                type="button"
                                disabled={restoringShots}
                                onClick={() => void handleRestoreOriginalShots()}
                                className="h-8 px-2.5 rounded-lg border border-zinc-700 text-xs text-zinc-300 hover:text-rose-200 hover:border-rose-500/40 inline-flex items-center gap-1 whitespace-nowrap"
                              >
                                <RotateCcw className="w-3 h-3" />
                                恢复原版
                              </button>
                            )}
                          </div>
                        </div>

                        {/* 一句话故事概括 */}
                        <p className="text-sm text-zinc-200 leading-relaxed line-clamp-2">{storyOneLiner}</p>

                        {/* 关键结构数量与状态（干净无框分隔，拒绝标签堆砌） */}
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-zinc-400 tabular-nums">
                          <span>人物 {charCount !== null ? `${charCount} 位` : '待提取'}</span>
                          <span aria-hidden="true" className="text-zinc-600">·</span>
                          <span>场景 {sceneCount !== null ? `${sceneCount} 处` : '待提取'}</span>
                          <span aria-hidden="true" className="text-zinc-600">·</span>
                          <span>镜头 {shotCount} 段</span>
                          {lockedCount > 0 && (
                            <>
                              <span aria-hidden="true" className="text-zinc-600">·</span>
                              <span className="text-emerald-300">已锁定 {lockedCount} 段</span>
                            </>
                          )}
                          <span aria-hidden="true" className="text-zinc-600">·</span>
                          <span className="text-amber-300/90">{adaptStatusLabel}</span>
                          <span aria-hidden="true" className="text-zinc-600">·</span>
                          <span className="font-mono">
                            {activeItem.probe.width}×{activeItem.probe.height} / {activeItem.probe.duration}s
                          </span>
                        </div>

                        {/* AI 导演核心结论（一行精炼提示，完整报告默认收起） */}
                        {coreConclusion && coreConclusion !== storyOneLiner && (
                          <div className="text-xs text-zinc-400 leading-relaxed pt-1 border-t border-zinc-800/70">
                            <span className="text-zinc-300 font-medium">导演核心判断：</span>
                            {coreConclusion}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* 展开的历史版本时间线（可查看并恢复到任意历史版本） */}
              {versionsOpen && (
                <div className="px-4 sm:px-5 py-3.5 border-b border-zinc-800/90 bg-[#0D0F18] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-zinc-200">
                      本作品历史版本（点击任意版本可恢复，且不会丢失当前内容）
                    </div>
                    <button
                      type="button"
                      onClick={() => setVersionsOpen(false)}
                      className="text-xs text-zinc-400 hover:text-zinc-200"
                    >
                      收起
                    </button>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-56 overflow-y-auto">
                    {[...(activeItem.versions || [])].reverse().map((v) => {
                      const isCurrent = v.versionNumber === activeItem.currentVersionNumber;
                      return (
                        <div
                          key={v.versionId}
                          className={`rounded-lg border p-2.5 flex items-center justify-between gap-2 ${
                            isCurrent
                              ? 'border-amber-400/50 bg-amber-500/10'
                              : 'border-zinc-800 bg-[#131622]'
                          }`}
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="text-xs font-medium text-zinc-100 flex items-center gap-1.5">
                              <span className="truncate">{v.label}</span>
                              {isCurrent && (
                                <span className="px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-200 text-[10px]">
                                  当前
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-zinc-400 truncate">{v.summary}</div>
                            <div className="text-[10px] text-zinc-500">
                              {formatShortTime(v.createdAt)} · {v.shots?.length || 0} 段
                            </div>
                          </div>
                          {!isCurrent && (
                            <button
                              type="button"
                              disabled={Boolean(restoringVersionId)}
                              onClick={() => void handleRestoreVersion(v.versionId, v.label)}
                              className="h-7 px-2.5 rounded-md border border-zinc-700 hover:border-amber-400/60 hover:text-amber-200 text-[11px] text-zinc-300 shrink-0"
                            >
                              {restoringVersionId === v.versionId ? '恢复中…' : '恢复此版本'}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 三页签主导航：生产方案 / 发布素材 / 深度拆解与底料 */}
              <div className="px-4 sm:px-5 py-3 border-b border-zinc-800/90 flex items-center justify-between gap-2 flex-wrap">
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
                    直接生产方案（{activeItem.shots.length} 段）
                  </button>
                  <button
                    type="button"
                    onClick={() => setDetailTab('publish')}
                    className={`h-8 px-3.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                      detailTab === 'publish'
                        ? 'bg-emerald-500/20 border border-emerald-400/50 text-emerald-100'
                        : 'text-zinc-300 hover:text-zinc-100 hover:bg-zinc-900/60'
                    }`}
                  >
                    <Megaphone className="w-3.5 h-3.5" />
                    账号发布素材
                    {isPublishStale ? (
                      <span
                        title="作品已更新，请核对发布素材是否过期"
                        className="px-1.5 py-0.2 rounded bg-amber-500/25 border border-amber-400/50 text-[10px] text-amber-200"
                      >
                        需同步
                      </span>
                    ) : activeItem.publishKit ? (
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    ) : null}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDetailTab('pro')}
                    className={`h-8 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                      detailTab === 'pro'
                        ? 'bg-zinc-800 border border-zinc-600 text-zinc-100'
                        : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/60'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    深度拆解与底料
                  </button>
                </div>

                {detailTab === 'shots' && (
                  <button
                    type="button"
                    onClick={() =>
                      copyWithFeedback('all_pack', formatFullProductionPack(activeItem), '全套 6 段完整生产方案')
                    }
                    className="h-8 px-3 rounded-lg border border-amber-400/45 bg-amber-500/10 hover:bg-amber-500/20 text-amber-200 text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    {copiedKey === 'all_pack' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedKey === 'all_pack' ? '已复制整套方案' : '一键复制全套方案'}
                  </button>
                )}
              </div>

              {/* 页签 1（默认首屏）：可直接用于生产的六段式方案 */}
              {detailTab === 'shots' && (
                <div className="p-4 sm:p-5 space-y-4">
                  {/* 全局 AI 创作助手（导演改稿 + 全局只读审片 + 抖音同类作品研究 + 轻量全局技能状态） */}
                  <ReverseDirectorPanel
                    activeItem={activeItem}
                    onItemUpdated={replaceActiveItemInList}
                    onNotify={onNotify}
                    globalReview={globalReview}
                    runningGlobalReview={runningGlobalReview}
                    onRunGlobalReview={handleRunGlobalReview}
                    onUpdateReviewIssue={handleUpdateGlobalReviewIssue}
                    onJumpToShot={handleJumpToShot}
                  />

                  {/* 完整分析报告与质检工具条（默认收起，保持页面清爽，点击随时展开） */}
                  <div className="rounded-xl border border-zinc-800/80 bg-[#0E1018] px-4 py-3 space-y-3">
                    <div className="flex items-center justify-between gap-3 flex-wrap">
                      <button
                        type="button"
                        onClick={() => setShowFullOverviewAnalysis((v) => !v)}
                        data-testid="btn-toggle-full-analysis"
                        className="text-xs font-medium text-zinc-300 hover:text-zinc-100 inline-flex items-center gap-1.5"
                      >
                        <span>{showFullOverviewAnalysis ? '收起完整分析与生产说明' : '展开完整分析与质检工具'}</span>
                        {showFullOverviewAnalysis ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>

                      <div className="flex items-center gap-2 flex-wrap text-xs">
                        <button
                          type="button"
                          onClick={() => {
                            setShowFullOverviewAnalysis(true);
                            setActiveQualityTool((cur) => (cur === 'audit' ? 'none' : 'audit'));
                          }}
                          className={`h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                            activeQualityTool === 'audit'
                              ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-100'
                              : 'border-zinc-800 text-zinc-300 hover:border-zinc-600'
                          }`}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5 text-cyan-300" />
                          一致性审计
                          {activeItem.consistencyAudit && (
                            <span className="font-mono tabular-nums text-cyan-200">
                              {activeItem.consistencyAudit.overallScore}分
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setShowFullOverviewAnalysis(true);
                            setActiveQualityTool((cur) => (cur === 'testgen' ? 'none' : 'testgen'));
                          }}
                          className={`h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                            activeQualityTool === 'testgen'
                              ? 'border-emerald-400/60 bg-emerald-500/15 text-emerald-100'
                              : 'border-zinc-800 text-zinc-300 hover:border-zinc-600'
                          }`}
                        >
                          <FlaskConical className="w-3.5 h-3.5 text-emerald-300" />
                          试生成
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setShowFullOverviewAnalysis(true);
                            setActiveQualityTool((cur) => (cur === 'adapt' ? 'none' : 'adapt'));
                          }}
                          className={`h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                            activeQualityTool === 'adapt'
                              ? 'border-amber-400/60 bg-amber-500/15 text-amber-100'
                              : 'border-zinc-800 text-zinc-300 hover:border-zinc-600'
                          }`}
                        >
                          <Wand2 className="w-3.5 h-3.5 text-amber-300" />
                          整片原创改编
                        </button>
                      </div>
                    </div>

                    {showFullOverviewAnalysis && (
                      <div className="pt-3 border-t border-zinc-800/80 space-y-3">
                        {activeItem.creativeBrief?.corePremise && (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2 text-[13px] text-zinc-300 leading-relaxed">
                            <div>
                              <span className="text-zinc-500">故事梗概：</span>
                              {activeItem.creativeBrief.corePremise}
                            </div>
                            {activeItem.creativeBrief.protagonistAndCast && (
                              <div>
                                <span className="text-zinc-500">人物设定：</span>
                                {activeItem.creativeBrief.protagonistAndCast}
                              </div>
                            )}
                            {activeItem.creativeBrief.settingBackground && (
                              <div>
                                <span className="text-zinc-500">场景背景：</span>
                                {activeItem.creativeBrief.settingBackground}
                              </div>
                            )}
                            {activeItem.creativeBrief.twistAndEnding && (
                              <div>
                                <span className="text-zinc-500">反转结尾：</span>
                                {activeItem.creativeBrief.twistAndEnding}
                              </div>
                            )}
                          </div>
                        )}
                        {activeItem.productionPlan && (
                          <div className="flex items-center justify-between gap-2 flex-wrap pt-2 border-t border-zinc-800/70 text-xs text-zinc-400">
                            <span>
                              生产策略：{activeItem.productionPlan.strategyTitle} · {activeItem.productionPlan.totalAiClips} 段 ·{' '}
                              <span className="font-mono text-zinc-300">{activeItem.productionPlan.targetFormat}</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => setAdvisorOpen(true)}
                              className="text-amber-300 hover:text-amber-200"
                            >
                              打开自由对话顾问 →
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {/* 质量工具展开容器（保留全部已有功能） */}
                    {activeQualityTool !== 'none' && (
                      <div className="pt-2 space-y-3">

                      {/* 面板 A：P0-2 六段式 9 维一致性审计 */}
                      {activeQualityTool === 'audit' && (
                        <div className="rounded-xl border border-cyan-500/35 bg-[#0D1019] p-3.5 space-y-3">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="space-y-0.5">
                              <div className="text-xs font-semibold text-cyan-100">
                                CLIP_01–CLIP_06 完整提示词 9 维一致性核查
                              </div>
                              <div className="text-[11px] text-zinc-300">
                                逐项检查人物、服装、场景、道具、镜头动作衔接、台词匹配、声音设计、单镜时长与六段连续性。
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={auditingConsistency}
                              onClick={() => void handleRunConsistencyAudit()}
                              className="h-8 px-3 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:bg-zinc-800 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
                            >
                              {auditingConsistency ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                              {auditingConsistency ? '正在核查 9 维…' : activeItem.consistencyAudit ? '重新核查当前版本' : '开始 9 维一致性核查'}
                            </button>
                          </div>
                          {activeItem.consistencyAudit && (
                            <div className="space-y-2.5">
                              <div className="rounded-lg border border-zinc-800 bg-[#121623] px-3 py-2 text-xs text-zinc-200 flex items-center justify-between gap-2 flex-wrap">
                                <span>{activeItem.consistencyAudit.summary}</span>
                                <span className="font-mono text-[11px] text-cyan-300">
                                  v{activeItem.consistencyAudit.promptVersionNumber} · {activeItem.consistencyAudit.overallScore}分 · {activeItem.consistencyAudit.engine}
                                </span>
                              </div>
                              <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                                {activeItem.consistencyAudit.checks.map((ck) => (
                                  <div
                                    key={ck.dimension}
                                    className="rounded-lg border border-zinc-800 bg-[#121623] p-2.5 space-y-1 text-xs"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="font-semibold text-zinc-100">{ck.dimension}</span>
                                      <span
                                        className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
                                          ck.status === 'pass'
                                            ? 'bg-emerald-500/15 text-emerald-200 border border-emerald-500/35'
                                            : ck.status === 'warn'
                                              ? 'bg-amber-500/15 text-amber-200 border border-amber-500/35'
                                              : 'bg-rose-500/15 text-rose-200 border border-rose-500/35'
                                        }`}
                                      >
                                        {ck.score}分
                                      </span>
                                    </div>
                                    <div className="text-[11px] text-zinc-200 leading-relaxed">{ck.findings}</div>
                                    {ck.affectedClipIds.length > 0 && (
                                      <div className="text-[11px] text-amber-300">涉及：{ck.affectedClipIds.join('、')}</div>
                                    )}
                                    <div className="text-[11px] text-zinc-400">建议：{ck.fixSuggestion}</div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      {/* 面板 B：P0-2 真实生成通道试生成 */}
                      {activeQualityTool === 'testgen' && (
                        <div className="rounded-xl border border-emerald-500/35 bg-[#0D1019] p-3.5 space-y-3">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="space-y-0.5">
                              <div className="text-xs font-semibold text-emerald-100">
                                真实生成通道关键帧试生成（保存原始结果、提示词版本与镜头映射）
                              </div>
                              <div className="text-[11px] text-zinc-300">
                                默认抽取开头、中段转折与高潮/收尾 3 个代表镜头调用真实生图通道；不伪造任何结果。
                              </div>
                            </div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <label className="text-[11px] text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={testGenChainRef}
                                  onChange={(e) => setTestGenChainRef(e.target.checked)}
                                  className="accent-emerald-400"
                                />
                                首镜参考图链式锁定一致性
                              </label>
                              <button
                                type="button"
                                disabled={diagnosingChannels}
                                onClick={() => void handleDiagnoseMediaChannels()}
                                className="h-8 px-2.5 rounded-lg border border-zinc-700 hover:border-cyan-400/60 bg-zinc-900 text-zinc-200 text-xs inline-flex items-center gap-1.5"
                              >
                                {diagnosingChannels ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                                {diagnosingChannels ? '诊断通道…' : '检测通道配额'}
                              </button>
                              <button
                                type="button"
                                disabled={testGenerating}
                                onClick={() => void handleRunTestGenerateShots()}
                                className="h-8 px-3 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:bg-zinc-800 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
                              >
                                {testGenerating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FlaskConical className="w-3.5 h-3.5" />}
                                {testGenerating ? '真实通道生图中…' : '生成关键帧图'}
                              </button>
                              <button
                                type="button"
                                disabled={videoGenerating}
                                onClick={() => void handleRunTestGenerateVideos()}
                                className="h-8 px-3 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:bg-zinc-800 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
                              >
                                {videoGenerating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                                {videoGenerating ? '真实视频生成中…' : '生成前3镜视频'}
                              </button>
                            </div>
                          </div>

                          {channelDiag && (
                            <div className="rounded-lg border border-zinc-800 bg-[#121623] p-2.5 text-[11px] space-y-1 text-zinc-300">
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <span className="font-semibold text-zinc-100">
                                  通道诊断：本地网关 {channelDiag.localGateway.reachable ? '在线' : '离线'} · Gemini 生图({channelDiag.gemini.imageModel}) / 生视频({channelDiag.gemini.videoModel})
                                </span>
                                <span className={channelDiag.summary.blockingReason ? 'text-amber-300' : 'text-emerald-300'}>
                                  {channelDiag.summary.blockingReason ? 'BLOCKED' : 'READY'}
                                </span>
                              </div>
                              {channelDiag.summary.blockingReason && (
                                <div className="text-amber-200">{channelDiag.summary.blockingReason}</div>
                              )}
                              <div className="text-zinc-400">{channelDiag.summary.recommendedAction}</div>
                            </div>
                          )}

                          {(activeItem.testGenerationRuns || []).slice(0, 2).map((run) => (
                            <div key={run.runId} className="rounded-lg border border-zinc-800 bg-[#121623] p-3 space-y-2.5">
                              <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] text-zinc-300">
                                <span>
                                  生图批次 <span className="font-mono text-zinc-100">{run.runId}</span> · 提示词版本{' '}
                                  <span className="font-mono text-amber-300">v{run.promptVersionNumber}</span> · 通道{' '}
                                  <span className="font-mono text-emerald-300">{run.channelEngine}</span>
                                </span>
                                <span>
                                  成功 {run.succeededCount} / 受限 {run.blockedCount || 0} / 失败 {run.failedCount} · {formatShortTime(run.createdAt)}
                                </span>
                              </div>
                              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                                {run.shots.map((sr) => (
                                  <div
                                    key={`${run.runId}_${sr.clipId}`}
                                    className="rounded-lg border border-zinc-800 bg-[#0B0E17] p-2 space-y-1.5"
                                  >
                                    <div className="flex items-center justify-between text-[11px]">
                                      <span className="font-mono font-semibold text-amber-300">{sr.clipId}</span>
                                      <span
                                        className={
                                          sr.status === 'succeeded'
                                            ? 'text-emerald-300'
                                            : sr.status === 'blocked'
                                              ? 'text-amber-300'
                                              : 'text-rose-300'
                                        }
                                      >
                                        {sr.status === 'succeeded'
                                          ? `${sr.width || '?'}×${sr.height || '?'} · ${Math.round((sr.bytes || 0) / 1024)}KB`
                                          : sr.status === 'blocked'
                                            ? `BLOCKED (${sr.errorCategory || 'quota'})`
                                            : '通道失败'}
                                      </span>
                                    </div>
                                    {sr.status === 'succeeded' && sr.imageRel ? (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setLightboxImage({
                                            src: `/api/reverse-lab/media/${sr.imageRel}`,
                                            caption: `${sr.clipId}（v${run.promptVersionNumber} · ${sr.engine || run.channelEngine}）`,
                                          })
                                        }
                                        className="block w-full overflow-hidden rounded border border-zinc-800 hover:border-emerald-400/60"
                                      >
                                        <img
                                          src={`/api/reverse-lab/media/${sr.imageRel}`}
                                          alt={`${sr.clipId} 试生成关键帧`}
                                          className="w-full h-40 object-contain bg-black"
                                        />
                                      </button>
                                    ) : (
                                      <div className="rounded border border-rose-500/35 bg-rose-500/10 p-2 text-[11px] text-rose-200 leading-relaxed">
                                        {sr.error || '真实通道未返回图像'}
                                      </div>
                                    )}
                                    {sr.usedReferenceImages.length > 0 && (
                                      <div className="text-[10px] text-cyan-300">
                                        已串联参考图：{sr.usedReferenceImages.length} 张
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          ))}

                          {(activeItem.videoGenerationRuns || []).slice(0, 2).map((vrun) => (
                            <div key={vrun.runId} className="rounded-lg border border-cyan-500/30 bg-[#121623] p-3 space-y-2.5">
                              <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] text-zinc-300">
                                <span>
                                  视频批次 <span className="font-mono text-zinc-100">{vrun.runId}</span> · 提示词版本{' '}
                                  <span className="font-mono text-amber-300">v{vrun.promptVersionNumber}</span> · 通道{' '}
                                  <span className="font-mono text-cyan-300">{vrun.channelEngine}</span>
                                </span>
                                <span>
                                  解码校验通过 {vrun.verifiedCount} / 受限 {vrun.blockedCount} / 失败 {vrun.failedCount} ·{' '}
                                  {formatShortTime(vrun.createdAt)}
                                </span>
                              </div>
                              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                                {vrun.shots.map((vs) => (
                                  <div
                                    key={`${vrun.runId}_${vs.clipId}`}
                                    className="rounded-lg border border-zinc-800 bg-[#0B0E17] p-2 space-y-1.5"
                                  >
                                    <div className="flex items-center justify-between text-[11px]">
                                      <span className="font-mono font-semibold text-cyan-300">{vs.clipId}</span>
                                      <span
                                        className={
                                          vs.status === 'verified'
                                            ? 'text-emerald-300'
                                            : vs.status === 'blocked'
                                              ? 'text-amber-300'
                                              : 'text-rose-300'
                                        }
                                      >
                                        {vs.status === 'verified'
                                          ? `解码通过 · ${vs.decodeProbe?.width || '?'}×${vs.decodeProbe?.height || '?'} · ${vs.decodeProbe?.durationSec || '?'}s`
                                          : vs.status === 'blocked'
                                            ? `BLOCKED (${vs.errorCategory || vs.stage})`
                                            : `失败 (${vs.stage})`}
                                      </span>
                                    </div>
                                    {vs.status === 'verified' && vs.videoRel ? (
                                      <video
                                        controls
                                        preload="metadata"
                                        src={`/api/reverse-lab/media/${vs.videoRel}`}
                                        className="w-full h-40 rounded border border-zinc-800 bg-black"
                                      />
                                    ) : (
                                      <div className="rounded border border-amber-500/35 bg-amber-500/10 p-2 text-[11px] text-amber-100 leading-relaxed">
                                        <div>当前阶段：{vs.stage}</div>
                                        <div>{vs.error || '未产出可解码视频'}</div>
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* 面板 C：P0-3 独立深度原创改编与版权/洗稿核查 */}
                      {activeQualityTool === 'adapt' && (
                        <div className="rounded-xl border border-amber-500/35 bg-[#0D1019] p-3.5 space-y-3">
                          <div className="space-y-0.5">
                            <div className="text-xs font-semibold text-amber-200">
                              独立深度原创改编（提炼结构机制，重构人物/背景/冲突/高潮与结局）
                            </div>
                            <div className="text-[11px] text-zinc-300">
                              严格禁止仅换人名地名与复制原台词；若已有「确认锁定」的镜头（当前锁定 {confirmedSet.size} 段），改编时将自动保持原样不被破坏。
                            </div>
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                            <input
                              type="text"
                              value={adaptRelationship}
                              onChange={(e) => setAdaptRelationship(e.target.value)}
                              placeholder="新人物关系（必填，如：深夜急诊科严厉主任与倔强规培生）"
                              className="h-9 rounded-lg px-3 text-xs spotlight-input"
                            />
                            <input
                              type="text"
                              value={adaptSetting}
                              onChange={(e) => setAdaptSetting(e.target.value)}
                              placeholder="新故事背景（必填，如：台风夜停电启用备用电源的县医院急诊室）"
                              className="h-9 rounded-lg px-3 text-xs spotlight-input"
                            />
                            <input
                              type="text"
                              value={adaptConflict}
                              onChange={(e) => setAdaptConflict(e.target.value)}
                              placeholder="新核心冲突（必填，如：规培生擅自改抢救顺序引发主任震怒）"
                              className="h-9 rounded-lg px-3 text-xs spotlight-input"
                            />
                            <input
                              type="text"
                              value={adaptEndingHint}
                              onChange={(e) => setAdaptEndingHint(e.target.value)}
                              placeholder="可选：新反转或结尾情绪冲击方向"
                              className="h-9 rounded-lg px-3 text-xs spotlight-input"
                            />
                          </div>
                          <div className="flex justify-end">
                            <button
                              type="button"
                              disabled={
                                adaptingOriginal ||
                                !adaptRelationship.trim() ||
                                !adaptSetting.trim() ||
                                !adaptConflict.trim()
                              }
                              onClick={() => void handleRunOriginalAdaptation()}
                              className="h-8 px-3.5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
                            >
                              {adaptingOriginal ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
                              {adaptingOriginal ? '正在原创重构六段方案…' : '生成全新原创改编方案并存档'}
                            </button>
                          </div>

                          {activeItem.originalityReport && (
                            <div className="rounded-lg border border-zinc-800 bg-[#121623] p-3 space-y-2 text-xs">
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <div className="font-semibold text-zinc-100 inline-flex items-center gap-2">
                                  <span>原创性与反洗稿核查报告（v{activeItem.originalityReport.versionNumber}）</span>
                                  <span
                                    className={`px-2 py-0.5 rounded text-[10px] border ${
                                      activeItem.originalityReport.passedCopyrightGuard
                                        ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                                        : 'border-amber-500/45 bg-amber-500/15 text-amber-200'
                                    }`}
                                  >
                                    {activeItem.originalityReport.passedCopyrightGuard ? '通过原创与版权保护核查' : '存在局部相似风险，建议微调'}
                                  </span>
                                </div>
                                <span className="font-mono text-[11px] text-zinc-300">
                                  台词4字重合率：{(activeItem.originalityReport.dialogueOverlapRatio * 100).toFixed(1)}%
                                </span>
                              </div>
                              <div className="text-[11px] text-zinc-200 leading-relaxed">
                                <span className="text-zinc-400">新故事完整因果链：</span>
                                {activeItem.originalityReport.causalChainSummary}
                              </div>
                              {activeItem.originalityReport.differentiationChecks.length > 0 && (
                                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                                  {activeItem.originalityReport.differentiationChecks.map((d, i) => (
                                    <div key={i} className="rounded border border-zinc-800 bg-[#0D1019] p-2 space-y-0.5 text-[11px]">
                                      <div className="font-semibold text-amber-200">{d.dimension}</div>
                                      <div className="text-zinc-400">原结构参考：{d.originalElement}</div>
                                      <div className="text-zinc-100">新原创设计：{d.adaptedElement}</div>
                                    </div>
                                  ))}
                                </div>
                              )}
                              {activeItem.originalityReport.warnings.length > 0 && (
                                <div className="text-[11px] text-amber-300">
                                  提醒：{activeItem.originalityReport.warnings.join('；')}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                      </div>
                    )}
                  </div>

                  {/* 镜头列表（默认精简卡片，点击展开完整提示词与生产细节） */}
                  <div className="space-y-3" data-testid="reverse-shot-list">
                    <div className="flex items-center justify-between gap-2 px-1">
                      <div className="text-xs font-medium text-zinc-400 tabular-nums">
                        分镜生产列表 · 共 {activeItem.shots.length} 段（点击任意镜头展开完整提示词与细节）
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const allOpen = activeItem.shots.every((sh, i) => {
                            const k = sh.clipId || sh.shotId || `SHOT_${i + 1}`;
                            return Boolean(expandedShotKeys[k]);
                          });
                          if (allOpen) {
                            setExpandedShotKeys({});
                          } else {
                            const next: Record<string, boolean> = {};
                            activeItem.shots.forEach((sh, i) => {
                              next[sh.clipId || sh.shotId || `SHOT_${i + 1}`] = true;
                            });
                            setExpandedShotKeys(next);
                          }
                        }}
                        className="text-xs text-zinc-400 hover:text-zinc-200 transition-colors"
                      >
                        {activeItem.shots.every((sh, i) => Boolean(expandedShotKeys[sh.clipId || sh.shotId || `SHOT_${i + 1}`]))
                          ? '全部收起'
                          : '全部展开'}
                      </button>
                    </div>
                    {activeItem.shots.map((s, idx) => {
                      const shotKey = s.clipId || s.shotId || `SHOT_${idx + 1}`;
                      const copyText = s.copyReadyPrompt || s.videoPrompt;
                      const isBlackCard = s.generationMode === 'editor_title_card';
                      const isModified = modifiedSet.has(shotKey);
                      const isConfirmed = confirmedSet.has(shotKey);
                      const isEditingThis = editingShotIdx === idx;
                      const isExpanded = Boolean(expandedShotKeys[shotKey]) || isEditingThis;
                      const shotLink = activeItem.directorGraph?.shotLinks?.find(
                        (l) => l.clipId === shotKey || l.shotId === s.shotId,
                      );
                      const charNames = (shotLink?.characterIds || [])
                        .map(
                          (cid) =>
                            activeItem.directorGraph?.characters?.find((c) => c.characterId === cid)?.name || cid,
                        )
                        .filter(Boolean);
                      const sceneName = shotLink?.sceneId
                        ? activeItem.directorGraph?.scenes?.find((sc) => sc.sceneId === shotLink.sceneId)?.name || ''
                        : '';
                      const mediaState = shotMediaStates[shotKey];
                      const inFlightStage = shotGenInFlight[shotKey] || mediaState?.busyStage || null;
                      const shotOpenIssues: GlobalReviewIssueView[] = (globalReview?.issues || []).filter(
                        (iss) => iss.clipId === shotKey && iss.status === 'open',
                      );
                      const shotAllIssues: GlobalReviewIssueView[] = (globalReview?.issues || []).filter(
                        (iss) => iss.clipId === shotKey,
                      );
                      const highestSeverity = shotOpenIssues.some((i) => i.severity === 'red')
                        ? 'red'
                        : shotOpenIssues.some((i) => i.severity === 'orange')
                          ? 'orange'
                          : shotOpenIssues.length > 0
                            ? 'yellow'
                            : null;
                      const anyOpenIssueStale = shotOpenIssues.some((i) => i.isStale);
                      const issueDrawerOpen = Boolean(expandedIssueDrawerShots[shotKey]);

                      const latestGenShot = activeItem.testGenerationRuns?.[0]?.shots?.find(
                        (gs) => (gs.clipId || gs.shotId) === shotKey && gs.status === 'succeeded' && gs.imageRel,
                      );
                      const refImageRel = mediaState?.referenceImageRel || latestGenShot?.imageRel || '';
                      const hasValidRefImage = Boolean(mediaState?.hasReferenceImage && !mediaState.referenceImageIsStale);
                      const hasStaleRefImage = Boolean(mediaState?.hasReferenceImage && mediaState.referenceImageIsStale);
                      const hasVideo = Boolean(mediaState?.hasVerifiedVideo && mediaState.videoRel);

                      const parseStartSec = (range?: string): number => {
                        if (!range) return Math.max(0.4, idx * 4);
                        const m = range.match(/(\d+):(\d+(?:\.\d+)?)/);
                        if (m) return Number(m[1]) * 60 + Number(m[2]) + 0.4;
                        const sMatch = range.match(/(\d+(?:\.\d+)?)/);
                        if (sMatch) return Number(sMatch[1]) + 0.4;
                        return Math.max(0.4, idx * 4);
                      };

                      // 统一预览媒资优先级：1. 已生成视频 2. 已生成参考图 3. 原视频对应帧 4. 空占位（空占位绝不触发悬停放大）
                      const previewMedia: {
                        kind: 'image' | 'video';
                        src: string;
                        caption: string;
                        staleNote?: string;
                        historyCount?: number;
                      } | null = hasVideo && mediaState?.videoRel
                        ? {
                            kind: 'video',
                            src: `/api/reverse-lab/media/${mediaState.videoRel}`,
                            caption: `${shotKey} · 生成视频预览`,
                            historyCount: mediaState.referenceImageHistoryCount,
                          }
                        : refImageRel
                          ? {
                              kind: 'image',
                              src: `/api/reverse-lab/media/${refImageRel}`,
                              caption: `${shotKey} · 静态首帧参考图`,
                              staleNote: hasStaleRefImage ? '静态提示词已修改，旧参考图可能过期，建议重绘' : undefined,
                              historyCount: mediaState?.referenceImageHistoryCount,
                            }
                          : activeItem.videoRel && (!isBlackCard || frameValidity[shotKey] === 'valid')
                            ? {
                                kind: 'video',
                                src: `/api/reverse-lab/media/${activeItem.videoRel}#t=${parseStartSec(s.timeRange)}`,
                                caption: `${shotKey} · 原片参考片段（${s.timeRange || `第 ${idx + 1} 段`}）`,
                              }
                            : null;

                      // 统一单按钮文案与样式（同一时刻只显示一个生成按钮，绝不并排两个）
                      const genBtnLabel =
                        inFlightStage === 'image'
                          ? '生图中…'
                          : inFlightStage === 'video'
                            ? '生视频中…'
                            : hasStaleRefImage
                              ? '重绘参考图'
                              : hasVideo
                                ? '重生成视频'
                                : hasValidRefImage
                                  ? mediaState?.latestVideoStatus === 'failed' || mediaState?.latestVideoStatus === 'blocked'
                                    ? '重试生视频'
                                    : '生成视频'
                                  : mediaState?.latestImageStatus === 'failed' || mediaState?.latestImageStatus === 'blocked'
                                    ? '重试生图'
                                    : '生成参考图';

                      const inlineMediaFeedback =
                        shotGenNotice[shotKey] ||
                        (hasStaleRefImage
                          ? {
                              tone: 'warn' as const,
                              text: '静态图片提示词已更新，旧参考图已标为过期（历史版本已保留），请点击「重绘参考图」。',
                            }
                          : mediaState?.latestVideoError && hasValidRefImage
                            ? {
                                tone: 'warn' as const,
                                text: `上次生视频未完成（已保留参考图）：${mediaState.latestVideoError}`,
                              }
                            : mediaState?.latestImageError && !mediaState?.hasReferenceImage
                              ? {
                                  tone: 'warn' as const,
                                  text: `上次生图受限：${mediaState.latestImageError}`,
                                }
                              : null);

                      const statusText = isConfirmed
                        ? '已确认锁定'
                        : hasVideo
                          ? '已生成视频'
                          : hasStaleRefImage
                            ? '参考图已过期'
                            : hasValidRefImage
                              ? '参考图就绪'
                              : isModified
                                ? 'AI 已更新'
                                : isBlackCard
                                  ? '剪辑字幕卡'
                                  : '待生产';

                      return (
                        <div
                          key={shotKey}
                          data-testid={`shot-card-${shotKey}`}
                          className={`rounded-xl border transition-colors ${
                            isConfirmed
                              ? 'border-emerald-500/45 bg-emerald-500/[0.04]'
                              : highestSeverity === 'red'
                                ? 'border-rose-500/50 bg-rose-500/[0.03]'
                                : isModified
                                  ? 'border-cyan-500/50 bg-cyan-500/[0.05]'
                                  : 'border-zinc-800/90 bg-[#10121B]/90'
                          }`}
                        >
                          {/* 默认精简行：统一缩略图预览位 + 编号时间 + 问题标记 + 一句话画面 + 人物/场景 + 固定操作区（含单按钮生成入口） */}
                          <div className="p-4 flex flex-col sm:flex-row items-start gap-4">
                            {/* 左侧统一素材预览位（悬停平滑放大，点击/触摸打开完整预览弹层；空占位不触发悬停放大） */}
                            <button
                              type="button"
                              data-testid={`shot-thumb-${shotKey}`}
                              onMouseEnter={(e) => {
                                if (!previewMedia) return;
                                // 对生成视频若有静态预览帧，悬停用图片展示更顺滑，点击仍播放完整视频
                                const hoverSrc =
                                  hasVideo && mediaState?.videoPreviewFrameRel
                                    ? `/api/reverse-lab/media/${mediaState.videoPreviewFrameRel}`
                                    : previewMedia.src;
                                const hoverKind =
                                  hasVideo && mediaState?.videoPreviewFrameRel ? 'image' : previewMedia.kind;
                                handleThumbMouseEnter(e, {
                                  kind: hoverKind,
                                  src: hoverSrc,
                                  caption: previewMedia.caption,
                                  staleNote: previewMedia.staleNote,
                                });
                              }}
                              onMouseLeave={handleThumbMouseLeave}
                              onClick={() => {
                                handleThumbMouseLeave();
                                if (previewMedia) {
                                  setLightboxImage(previewMedia);
                                } else {
                                  setExpandedShotKeys((prev) => ({
                                    ...prev,
                                    [shotKey]: !prev[shotKey],
                                  }));
                                }
                              }}
                              className="w-full sm:w-32 aspect-video rounded-lg overflow-hidden border border-zinc-800 hover:border-amber-400/60 bg-[#090B11] shrink-0 relative text-left transition-colors group"
                              title={previewMedia ? '悬停放大预览 · 点击打开完整预览' : '点击展开镜头详情'}
                            >
                              {hasVideo && mediaState?.videoPreviewFrameRel ? (
                                <>
                                  <img
                                    src={`/api/reverse-lab/media/${mediaState.videoPreviewFrameRel}`}
                                    alt={`${shotKey} 视频预览`}
                                    referrerPolicy="no-referrer"
                                    className="w-full h-full object-cover"
                                  />
                                  <span className="absolute bottom-1.5 right-1.5 w-6 h-6 rounded-full bg-black/75 border border-white/25 flex items-center justify-center text-white">
                                    <Play className="w-3 h-3 fill-current ml-0.5" />
                                  </span>
                                </>
                              ) : hasVideo && mediaState?.videoRel ? (
                                <>
                                  <video
                                    src={`/api/reverse-lab/media/${mediaState.videoRel}#t=0.2`}
                                    preload="metadata"
                                    muted
                                    playsInline
                                    className="w-full h-full object-cover"
                                  />
                                  <span className="absolute bottom-1.5 right-1.5 w-6 h-6 rounded-full bg-black/75 border border-white/25 flex items-center justify-center text-white">
                                    <Play className="w-3 h-3 fill-current ml-0.5" />
                                  </span>
                                </>
                              ) : refImageRel ? (
                                <>
                                  <img
                                    src={`/api/reverse-lab/media/${refImageRel}`}
                                    alt={shotKey}
                                    referrerPolicy="no-referrer"
                                    className="w-full h-full object-cover"
                                  />
                                  {hasStaleRefImage && (
                                    <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-amber-500/90 text-zinc-950 text-[10px] font-semibold">
                                      过期
                                    </span>
                                  )}
                                </>
                              ) : activeItem.videoRel && (!isBlackCard || frameValidity[shotKey] === 'valid') ? (
                                <video
                                  src={`/api/reverse-lab/media/${activeItem.videoRel}#t=${parseStartSec(s.timeRange)}`}
                                  preload="metadata"
                                  muted
                                  playsInline
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <div className="w-full h-full flex flex-col items-center justify-center gap-1 text-zinc-500 text-xs">
                                  <Film className="w-4 h-4" />
                                  <span className="font-mono">{isBlackCard ? '字幕卡' : shotKey}</span>
                                </div>
                              )}
                            </button>

                            {/* 中央主信息（精简高可读 + 醒目可点击问题标记） */}
                            <div className="min-w-0 flex-1 space-y-2">
                              <div className="flex items-center gap-2.5 flex-wrap text-xs">
                                <span className="font-mono font-semibold text-amber-300 tabular-nums">
                                  第 {idx + 1} 段 · {s.clipId || s.shotId}
                                </span>
                                {s.timeRange && (
                                  <>
                                    <span aria-hidden="true" className="text-zinc-600">·</span>
                                    <span className="font-mono text-zinc-400 tabular-nums">{s.timeRange}</span>
                                  </>
                                )}
                                <span aria-hidden="true" className="text-zinc-600">·</span>
                                <span
                                  className={
                                    isConfirmed
                                      ? 'text-emerald-300 font-medium'
                                      : hasStaleRefImage
                                        ? 'text-amber-300 font-medium'
                                        : hasVideo || hasValidRefImage
                                          ? 'text-emerald-300 font-medium'
                                          : isModified
                                            ? 'text-cyan-300 font-medium'
                                            : 'text-zinc-400'
                                  }
                                >
                                  {statusText}
                                </span>

                                {/* 镜头问题标记（黄/橙/红三级提醒，点击展开详情，不阻止用户生成） */}
                                {highestSeverity && (
                                  <button
                                    type="button"
                                    data-testid={`shot-issues-badge-${shotKey}`}
                                    onClick={() =>
                                      setExpandedIssueDrawerShots((prev) => ({
                                        ...prev,
                                        [shotKey]: !prev[shotKey],
                                      }))
                                    }
                                    className={`h-6 px-2 rounded-md border text-[11px] font-medium inline-flex items-center gap-1.5 transition-colors ${
                                      highestSeverity === 'red'
                                        ? 'border-rose-500/55 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                                        : highestSeverity === 'orange'
                                          ? 'border-orange-500/55 bg-orange-500/15 text-orange-200 hover:bg-orange-500/25'
                                          : 'border-amber-400/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                                    }`}
                                    title="点击查看全局 AI 审片标记详情（仅为提醒，不阻止生成）"
                                  >
                                    <span
                                      className={`w-2 h-2 rounded-full ${
                                        highestSeverity === 'red'
                                          ? 'bg-rose-400'
                                          : highestSeverity === 'orange'
                                            ? 'bg-orange-400'
                                            : 'bg-amber-300'
                                      }`}
                                    />
                                    <span>
                                      {highestSeverity === 'red'
                                        ? '明显冲突'
                                        : highestSeverity === 'orange'
                                          ? '连续性风险'
                                          : '值得留意'}{' '}
                                      ({shotOpenIssues.length})
                                    </span>
                                    {anyOpenIssueStale && <span className="opacity-80">·过期</span>}
                                  </button>
                                )}
                              </div>

                              {/* 一句话画面描述 */}
                              <p
                                onClick={() =>
                                  setExpandedShotKeys((prev) => ({
                                    ...prev,
                                    [shotKey]: !prev[shotKey],
                                  }))
                                }
                                className="text-sm text-zinc-100 leading-relaxed line-clamp-2 cursor-pointer"
                              >
                                {s.sceneDescription || s.videoPrompt || '暂无画面描述'}
                              </p>

                              {/* 主要人物与场景（干净单行） */}
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400">
                                <span>
                                  人物：{charNames.length > 0 ? charNames.join('、') : isBlackCard ? '无（字幕卡）' : '未标注'}
                                </span>
                                <span aria-hidden="true" className="text-zinc-600">·</span>
                                <span className="truncate max-w-md">
                                  场景：{sceneName || (isBlackCard ? '纯黑底字幕' : s.characterAndSceneReq?.slice(0, 28) || '同原场景')}
                                </span>
                              </div>

                              {/* 单行生产状态反馈（参考图过期或真实通道受限/失败时就地提示） */}
                              {inlineMediaFeedback && (
                                <div
                                  data-testid={`shot-media-notice-${shotKey}`}
                                  className={`text-xs leading-relaxed ${
                                    inlineMediaFeedback.tone === 'ok'
                                      ? 'text-emerald-300'
                                      : inlineMediaFeedback.tone === 'error'
                                        ? 'text-rose-300'
                                        : 'text-amber-300/95'
                                  }`}
                                >
                                  {inlineMediaFeedback.text}
                                </div>
                              )}
                            </div>

                            {/* 右侧固定操作区：单按钮一键生成 + 锁定 + 复制词 + 详情 */}
                            <div className="flex items-center gap-2 shrink-0 self-end sm:self-center flex-wrap justify-end">
                              {!isBlackCard && (
                                <button
                                  type="button"
                                  data-testid={`btn-shot-gen-${shotKey}`}
                                  disabled={Boolean(inFlightStage) || isConfirmed}
                                  onClick={() => void handleUnifiedShotGenerate(shotKey, isConfirmed)}
                                  title={
                                    isConfirmed
                                      ? '镜头已锁定，请先解锁再生成'
                                      : hasStaleRefImage
                                        ? '静态提示词已修改，请先重新生成参考图'
                                        : hasValidRefImage
                                          ? '基于当前有效参考图和动态提示词生成视频'
                                          : '基于静态首帧图片提示词生成参考图'
                                  }
                                  className={`h-8 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-50 ${
                                    hasStaleRefImage
                                      ? 'border border-amber-400/60 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200'
                                      : hasValidRefImage
                                        ? 'bg-cyan-400 hover:bg-cyan-300 text-zinc-950'
                                        : 'border border-cyan-400/50 bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-200'
                                  }`}
                                >
                                  {inFlightStage ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : hasValidRefImage ? (
                                    <Video className="w-3.5 h-3.5" />
                                  ) : (
                                    <ImageIcon className="w-3.5 h-3.5" />
                                  )}
                                  {genBtnLabel}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void handleToggleConfirmShot(shotKey)}
                                className={`h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1 transition-colors whitespace-nowrap ${
                                  isConfirmed
                                    ? 'border-emerald-400/60 bg-emerald-500/15 text-emerald-100'
                                    : 'border-zinc-800 text-zinc-300 hover:border-zinc-600'
                                }`}
                                title="锁定后 AI 修改其他镜头或一键生成时不会覆盖本段"
                              >
                                {isConfirmed ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                                {isConfirmed ? '已锁定' : '锁定'}
                              </button>
                              <button
                                type="button"
                                onClick={() => copyWithFeedback(`video_${shotKey}`, copyText, `第 ${idx + 1} 段视频提示词`)}
                                className="h-8 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                              >
                                {copiedKey === `video_${shotKey}` ? (
                                  <Check className="w-3.5 h-3.5" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                                {copiedKey === `video_${shotKey}` ? '已复制' : '复制词'}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedShotKeys((prev) => ({
                                    ...prev,
                                    [shotKey]: !prev[shotKey],
                                  }))
                                }
                                data-testid={`btn-expand-shot-${shotKey}`}
                                className="h-8 px-2.5 rounded-lg border border-zinc-800 hover:border-zinc-600 text-xs text-zinc-300 inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                              >
                                {isExpanded ? '收起' : '详情'}
                                {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                              </button>
                            </div>
                          </div>

                          {/* 镜头审片问题详情抽屉（点击卡片上的问题标记展开） */}
                          {issueDrawerOpen && shotAllIssues.length > 0 && (
                            <div
                              data-testid={`shot-issues-drawer-${shotKey}`}
                              className="px-4 pb-3.5 pt-3 border-t border-zinc-800/80 bg-[#0C0E16] space-y-2.5 text-xs"
                            >
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <span className="text-zinc-300 font-medium">
                                  全局 AI 审片标记（{shotOpenIssues.length} 项待处理）
                                  <span className="text-zinc-500 font-normal ml-2">
                                    颜色仅为提醒，不代表事实结论，你可随时忽略并继续生成
                                  </span>
                                </span>
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    disabled={runningGlobalReview}
                                    onClick={() => void handleRunGlobalReview()}
                                    className="text-cyan-300 hover:text-cyan-200 inline-flex items-center gap-1"
                                  >
                                    {runningGlobalReview ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                                    重新检查
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedIssueDrawerShots((prev) => ({ ...prev, [shotKey]: false }))
                                    }
                                    className="text-zinc-400 hover:text-zinc-200"
                                  >
                                    收起
                                  </button>
                                </div>
                              </div>
                              <div className="space-y-2">
                                {shotAllIssues.map((iss) => (
                                  <div
                                    key={iss.issueId}
                                    className={`rounded-lg border p-3 space-y-1.5 ${
                                      iss.status !== 'open'
                                        ? 'border-zinc-800 bg-[#0A0C12] opacity-65'
                                        : iss.severity === 'red'
                                          ? 'border-rose-500/35 bg-rose-950/15'
                                          : iss.severity === 'orange'
                                            ? 'border-orange-500/35 bg-orange-950/15'
                                            : 'border-amber-500/30 bg-amber-950/15'
                                    }`}
                                  >
                                    <div className="flex items-center justify-between gap-2 flex-wrap">
                                      <div className="flex items-center gap-2 flex-wrap">
                                        <span
                                          className={`w-2 h-2 rounded-full ${
                                            iss.severity === 'red'
                                              ? 'bg-rose-400'
                                              : iss.severity === 'orange'
                                                ? 'bg-orange-400'
                                                : 'bg-amber-300'
                                          }`}
                                        />
                                        <span className="font-medium text-zinc-100">{iss.locationLabel}</span>
                                        <span className="text-zinc-500">· {iss.dimension}</span>
                                        <span className="text-zinc-500">
                                          · 置信度 {iss.confidence} ({Math.round(iss.confidenceScore > 1 ? iss.confidenceScore : (iss.confidenceScore || 0.7) * 100)}%)
                                        </span>
                                        {iss.isStale && <span className="text-amber-300">· 提示词已更新(可能过期)</span>}
                                      </div>
                                      <div className="flex items-center gap-2">
                                        <button
                                          type="button"
                                          onClick={() =>
                                            handleJumpToShot(
                                              shotKey,
                                              iss.promptTarget === 'image' ? 'image' : 'video',
                                            )
                                          }
                                          className="h-6 px-2 rounded border border-amber-400/40 text-amber-200 hover:bg-amber-500/15"
                                        >
                                          去改{iss.promptTarget === 'image' ? '静态图片词' : '动态视频词'}
                                        </button>
                                        {iss.status !== 'resolved' && (
                                          <button
                                            type="button"
                                            onClick={() => void handleUpdateGlobalReviewIssue(iss.issueId, 'resolved')}
                                            className="h-6 px-2 rounded border border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/15"
                                          >
                                            已处理
                                          </button>
                                        )}
                                        {iss.status !== 'ignored' && (
                                          <button
                                            type="button"
                                            onClick={() => void handleUpdateGlobalReviewIssue(iss.issueId, 'ignored')}
                                            className="h-6 px-2 rounded border border-zinc-700 text-zinc-300 hover:text-white"
                                          >
                                            忽略
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                    <div className="text-zinc-100 leading-relaxed">{iss.description}</div>
                                    <div className="text-zinc-400 leading-relaxed">
                                      <span className="text-zinc-500">AI 依据：</span>
                                      {iss.evidence}
                                    </div>
                                    <div className="text-zinc-400 leading-relaxed">
                                      <span className="text-zinc-500">可能影响：</span>
                                      {iss.impact}
                                    </div>
                                    <div className="text-cyan-200/90 leading-relaxed">
                                      <span className="text-zinc-500">建议方向：</span>
                                      {iss.suggestion}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* 展开区：完整画面、动作表情、运镜、对白、音效、参考图策略、图片/视频提示词与双局部 AI 微调 */}
                          {isExpanded && (
                            <div className="px-4 pb-4 pt-3 border-t border-zinc-800/80 space-y-4">
                              {isEditingThis && shotDraft ? (
                                <div className="rounded-xl border border-amber-400/40 bg-[#0C0E16] p-4 space-y-3">
                                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                    <label className="space-y-1">
                                      <span className="text-xs text-zinc-400">画面描述</span>
                                      <textarea
                                        rows={2}
                                        value={shotDraft.sceneDescription || ''}
                                        onChange={(e) => setShotDraft({ ...shotDraft, sceneDescription: e.target.value })}
                                        className="w-full rounded-lg px-3 py-2 text-xs spotlight-input"
                                      />
                                    </label>
                                    <label className="space-y-1">
                                      <span className="text-xs text-zinc-400">人物与场景要求</span>
                                      <textarea
                                        rows={2}
                                        value={shotDraft.characterAndSceneReq || ''}
                                        onChange={(e) => setShotDraft({ ...shotDraft, characterAndSceneReq: e.target.value })}
                                        className="w-full rounded-lg px-3 py-2 text-xs spotlight-input"
                                      />
                                    </label>
                                    <label className="space-y-1">
                                      <span className="text-xs text-zinc-400">台词 / 字幕</span>
                                      <input
                                        type="text"
                                        value={shotDraft.dialogue || ''}
                                        onChange={(e) => setShotDraft({ ...shotDraft, dialogue: e.target.value })}
                                        className="w-full h-9 rounded-lg px-3 text-xs spotlight-input"
                                      />
                                    </label>
                                    <label className="space-y-1">
                                      <span className="text-xs text-zinc-400">声音与音效要求</span>
                                      <input
                                        type="text"
                                        value={shotDraft.audioAndSfx || ''}
                                        onChange={(e) => setShotDraft({ ...shotDraft, audioAndSfx: e.target.value })}
                                        className="w-full h-9 rounded-lg px-3 text-xs spotlight-input"
                                      />
                                    </label>
                                  </div>
                                  <label className="block space-y-1">
                                    <span className="text-xs text-zinc-400">镜头连续性要求</span>
                                    <input
                                      type="text"
                                      value={shotDraft.continuityNote || ''}
                                      onChange={(e) => setShotDraft({ ...shotDraft, continuityNote: e.target.value })}
                                      className="w-full h-9 rounded-lg px-3 text-xs spotlight-input"
                                    />
                                  </label>
                                  <label className="block space-y-1">
                                    <span className="text-xs text-zinc-400">静态首帧图片提示词</span>
                                    <textarea
                                      rows={2}
                                      value={shotDraft.imagePrompt || ''}
                                      onChange={(e) => setShotDraft({ ...shotDraft, imagePrompt: e.target.value })}
                                      className="w-full rounded-lg px-3 py-2 text-xs spotlight-input"
                                    />
                                  </label>
                                  <label className="block space-y-1">
                                    <span className="text-xs text-zinc-400">完整动态视频提示词</span>
                                    <textarea
                                      rows={3}
                                      value={shotDraft.copyReadyPrompt || shotDraft.videoPrompt || ''}
                                      onChange={(e) =>
                                        setShotDraft({
                                          ...shotDraft,
                                          copyReadyPrompt: e.target.value,
                                          videoPrompt: e.target.value,
                                        })
                                      }
                                      className="w-full rounded-lg px-3 py-2 text-xs spotlight-input"
                                    />
                                  </label>
                                  <div className="flex justify-end gap-2 pt-1">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingShotIdx(null);
                                        setShotDraft(null);
                                      }}
                                      className="h-8 px-3 rounded-lg border border-zinc-700 text-xs text-zinc-400"
                                    >
                                      取消
                                    </button>
                                    <button
                                      type="button"
                                      disabled={savingShotEdit}
                                      onClick={() => void handleSaveShotInlineEdit()}
                                      className="h-8 px-3.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold"
                                    >
                                      {savingShotEdit ? '保存中…' : '保存并留存版本'}
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <>
                                  {/* 完整结构化镜头信息 */}
                                  <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2.5 text-[13px] leading-relaxed">
                                    {s.sceneDescription && (
                                      <div className="md:col-span-2 text-zinc-200">
                                        <span className="text-zinc-500">完整画面：</span>
                                        {s.sceneDescription}
                                      </div>
                                    )}
                                    {(shotLink?.characterActions || shotLink?.expressions) && (
                                      <div className="text-zinc-300">
                                        <span className="text-zinc-500">人物动作与表情：</span>
                                        {[shotLink.characterActions, shotLink.expressions].filter(Boolean).join('；')}
                                      </div>
                                    )}
                                    {(shotLink?.cameraMovement || s.cameraAndLight) && (
                                      <div className="text-zinc-300">
                                        <span className="text-zinc-500">镜头运动与光线：</span>
                                        {[shotLink?.shotSize, shotLink?.cameraMovement, s.cameraAndLight]
                                          .filter(Boolean)
                                          .join(' · ')}
                                      </div>
                                    )}
                                    <div className="text-amber-100/95">
                                      <span className="text-zinc-500">对白 / 字幕：</span>
                                      {s.dialogue || '无台词'}
                                    </div>
                                    {s.audioAndSfx && (
                                      <div className="text-zinc-300">
                                        <span className="text-zinc-500">音效与配乐：</span>
                                        {s.audioAndSfx}
                                      </div>
                                    )}
                                    {s.characterAndSceneReq && (
                                      <div className="text-zinc-300">
                                        <span className="text-zinc-500">人物与场景要求：</span>
                                        {s.characterAndSceneReq}
                                      </div>
                                    )}
                                    {s.continuityNote && (
                                      <div className="text-zinc-300">
                                        <span className="text-zinc-500">前后衔接：</span>
                                        {s.continuityNote}
                                      </div>
                                    )}
                                  </div>

                                  {/* 参考图策略 + 手动微调入口 */}
                                  <div className="flex items-center justify-between gap-3 flex-wrap pt-2 border-t border-zinc-800/70 text-xs">
                                    <div className="text-zinc-400">
                                      {!isBlackCard ? (
                                        s.needsReferenceImage === false ? (
                                          <span>
                                            参考图策略：无需参考图
                                            {s.referenceImageReason ? `（${s.referenceImageReason}）` : ''}
                                          </span>
                                        ) : (
                                          <span className="text-cyan-200">
                                            参考图策略：建议绑定参考图
                                            {s.referenceImageReason ? `（${s.referenceImageReason}）` : ''}
                                          </span>
                                        )
                                      ) : (
                                        <span>剪辑字幕卡（无需生图）</span>
                                      )}
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingShotIdx(idx);
                                        setShotDraft({ ...s });
                                      }}
                                      className="text-zinc-400 hover:text-amber-200 inline-flex items-center gap-1"
                                    >
                                      <Edit3 className="w-3.5 h-3.5" />
                                      手动微调本段
                                    </button>
                                  </div>

                                  {/* 动态视频提示词 + 独立局部 AI 修改入口 */}
                                  {(() => {
                                    const isVideoAiOpen =
                                      openLocalAiBox?.clipId === shotKey && openLocalAiBox?.target === 'video';
                                    const pendingVideoDraft = localDrafts.find(
                                      (d) => d.clipId === shotKey && d.target === 'video' && d.status === 'pending',
                                    );
                                    return (
                                      <div className="rounded-lg bg-[#090B11] border border-zinc-800/80 p-3.5 space-y-2.5">
                                        <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                                          <span className="font-medium text-amber-300">
                                            {isBlackCard ? '字幕卡剪辑说明' : '动态视频提示词（动作 / 表情 / 运镜 / 对白 / 音效）'}
                                          </span>
                                          <div className="flex items-center gap-3">
                                            {!isBlackCard && (
                                              <button
                                                type="button"
                                                data-testid={`btn-local-ai-video-${shotKey}`}
                                                onClick={() => {
                                                  if (isVideoAiOpen) {
                                                    setOpenLocalAiBox(null);
                                                  } else {
                                                    setOpenLocalAiBox({ clipId: shotKey, target: 'video' });
                                                    setLocalAiInput('');
                                                  }
                                                }}
                                                className={`inline-flex items-center gap-1 transition-colors ${
                                                  isVideoAiOpen ? 'text-cyan-300 font-medium' : 'text-zinc-300 hover:text-cyan-300'
                                                }`}
                                              >
                                                <Sparkles className="w-3.5 h-3.5" />
                                                {isVideoAiOpen ? '收起 AI 修改' : 'AI 改动态词'}
                                              </button>
                                            )}
                                            <button
                                              type="button"
                                              onClick={() =>
                                                copyWithFeedback(`video_${shotKey}`, copyText, `第 ${idx + 1} 段动态视频提示词`)
                                              }
                                              className="text-zinc-400 hover:text-amber-200 inline-flex items-center gap-1"
                                            >
                                              {copiedKey === `video_${shotKey}` ? (
                                                <Check className="w-3.5 h-3.5 text-emerald-400" />
                                              ) : (
                                                <Copy className="w-3.5 h-3.5" />
                                              )}
                                              复制视频词
                                            </button>
                                          </div>
                                        </div>

                                        <div className="text-[13px] text-zinc-100 leading-relaxed whitespace-pre-wrap select-text">
                                          {copyText}
                                        </div>

                                        {isVideoAiOpen && (
                                          <div
                                            data-testid={`local-ai-box-video-${shotKey}`}
                                            className="pt-2.5 border-t border-zinc-800/80 space-y-2.5"
                                          >
                                            <div className="flex items-center gap-2">
                                              <input
                                                type="text"
                                                value={localAiInput}
                                                onChange={(e) => setLocalAiInput(e.target.value)}
                                                onKeyDown={(e) => {
                                                  if (e.key === 'Enter' && localAiInput.trim()) {
                                                    e.preventDefault();
                                                    void handleProposeLocalPrompt(shotKey, 'video');
                                                  }
                                                }}
                                                data-testid={`local-ai-input-video-${shotKey}`}
                                                placeholder="只改本条动态词：例如“放慢推镜，让角色停顿一秒再抬头，对白和服装保持不变”"
                                                className="flex-1 h-8 rounded-lg px-3 text-xs spotlight-input"
                                              />
                                              <button
                                                type="button"
                                                disabled={localAiProposing || !localAiInput.trim()}
                                                onClick={() => void handleProposeLocalPrompt(shotKey, 'video')}
                                                data-testid={`btn-local-ai-propose-video-${shotKey}`}
                                                className="h-8 px-3 rounded-lg bg-cyan-400 hover:bg-cyan-300 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                                              >
                                                {localAiProposing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                                                预览修改
                                              </button>
                                            </div>
                                            <div className="text-[11px] text-zinc-500">
                                              严格隔离：只修改当前镜头的动态视频提示词，绝不触碰静态图片词及其他镜头。
                                            </div>
                                          </div>
                                        )}

                                        {pendingVideoDraft && (
                                          <div
                                            data-testid={`local-ai-preview-video-${shotKey}`}
                                            className="rounded-lg border border-cyan-500/40 bg-[#0B111C] p-3 space-y-2.5 text-xs"
                                          >
                                            <div className="flex items-center justify-between gap-2 flex-wrap">
                                              <span className="text-cyan-200 font-medium">
                                                局部动态词修改预览：{pendingVideoDraft.changeSummary}
                                              </span>
                                              <div className="flex items-center gap-2">
                                                <button
                                                  type="button"
                                                  onClick={() => void handleRejectLocalPromptDraft(pendingVideoDraft)}
                                                  className="h-7 px-2.5 rounded border border-zinc-700 text-zinc-300 hover:text-white"
                                                >
                                                  取消
                                                </button>
                                                <button
                                                  type="button"
                                                  disabled={localAiApplyingId === pendingVideoDraft.draftId}
                                                  onClick={() => void handleApplyLocalPromptDraft(pendingVideoDraft)}
                                                  data-testid={`btn-local-ai-apply-video-${shotKey}`}
                                                  className="h-7 px-3 rounded bg-cyan-400 hover:bg-cyan-300 text-zinc-950 font-semibold inline-flex items-center gap-1"
                                                >
                                                  {localAiApplyingId === pendingVideoDraft.draftId ? (
                                                    <Loader2 className="w-3 h-3 animate-spin" />
                                                  ) : (
                                                    <Check className="w-3 h-3" />
                                                  )}
                                                  确认保存
                                                </button>
                                              </div>
                                            </div>
                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                                              <div className="rounded border border-rose-500/20 bg-rose-950/15 p-2.5 text-rose-100/85 whitespace-pre-wrap leading-relaxed">
                                                <div className="text-[11px] text-rose-300 mb-1">修改前</div>
                                                {pendingVideoDraft.beforePrompt}
                                              </div>
                                              <div className="rounded border border-emerald-500/25 bg-emerald-950/15 p-2.5 text-emerald-50 whitespace-pre-wrap leading-relaxed">
                                                <div className="text-[11px] text-emerald-300 mb-1">修改后</div>
                                                {pendingVideoDraft.afterPrompt}
                                              </div>
                                            </div>
                                            <div className="text-[11px] text-zinc-400">
                                              保持未动：{pendingVideoDraft.preservedSummary}
                                            </div>
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })()}

                                  {/* 静态首帧图片提示词 + 独立局部 AI 修改入口 */}
                                  {s.imagePrompt && !isBlackCard && (() => {
                                    const isImageAiOpen =
                                      openLocalAiBox?.clipId === shotKey && openLocalAiBox?.target === 'image';
                                    const pendingImageDraft = localDrafts.find(
                                      (d) => d.clipId === shotKey && d.target === 'image' && d.status === 'pending',
                                    );
                                    return (
                                      <div className="rounded-lg border border-zinc-800/80 bg-[#0D1018] p-3.5 space-y-2.5">
                                        <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setExpandedImagePromptKeys((prev) => ({
                                                ...prev,
                                                [shotKey]: !(prev[shotKey] ?? true),
                                              }))
                                            }
                                            className="text-zinc-200 hover:text-amber-200 inline-flex items-center gap-1.5 font-medium"
                                          >
                                            <ImageIcon className="w-3.5 h-3.5 text-amber-400/80" />
                                            <span>静态首帧图片提示词（外貌 / 服装 / 场景 / 构图 / 光线）</span>
                                            {(expandedImagePromptKeys[shotKey] ?? true) ? (
                                              <ChevronUp className="w-3.5 h-3.5" />
                                            ) : (
                                              <ChevronDown className="w-3.5 h-3.5" />
                                            )}
                                          </button>
                                          <div className="flex items-center gap-3">
                                            <button
                                              type="button"
                                              data-testid={`btn-local-ai-image-${shotKey}`}
                                              onClick={() => {
                                                setExpandedImagePromptKeys((prev) => ({ ...prev, [shotKey]: true }));
                                                if (isImageAiOpen) {
                                                  setOpenLocalAiBox(null);
                                                } else {
                                                  setOpenLocalAiBox({ clipId: shotKey, target: 'image' });
                                                  setLocalAiInput('');
                                                }
                                              }}
                                              className={`inline-flex items-center gap-1 transition-colors ${
                                                isImageAiOpen ? 'text-cyan-300 font-medium' : 'text-zinc-300 hover:text-cyan-300'
                                              }`}
                                            >
                                              <Sparkles className="w-3.5 h-3.5" />
                                              {isImageAiOpen ? '收起 AI 修改' : 'AI 改静态词'}
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() =>
                                                copyWithFeedback(`img_${shotKey}`, s.imagePrompt || '', `第 ${idx + 1} 段静态图片提示词`)
                                              }
                                              className="text-zinc-400 hover:text-amber-200 inline-flex items-center gap-1"
                                            >
                                              {copiedKey === `img_${shotKey}` ? (
                                                <Check className="w-3.5 h-3.5 text-emerald-400" />
                                              ) : (
                                                <Copy className="w-3.5 h-3.5" />
                                              )}
                                              复制图片词
                                            </button>
                                          </div>
                                        </div>

                                        {(expandedImagePromptKeys[shotKey] ?? true) && (
                                          <div className="text-[13px] text-zinc-300 leading-relaxed whitespace-pre-wrap select-text">
                                            {s.imagePrompt}
                                          </div>
                                        )}

                                        {isImageAiOpen && (
                                          <div
                                            data-testid={`local-ai-box-image-${shotKey}`}
                                            className="pt-2.5 border-t border-zinc-800/80 space-y-2.5"
                                          >
                                            <div className="flex items-center gap-2">
                                              <input
                                                type="text"
                                                value={localAiInput}
                                                onChange={(e) => setLocalAiInput(e.target.value)}
                                                onKeyDown={(e) => {
                                                  if (e.key === 'Enter' && localAiInput.trim()) {
                                                    e.preventDefault();
                                                    void handleProposeLocalPrompt(shotKey, 'image');
                                                  }
                                                }}
                                                data-testid={`local-ai-input-image-${shotKey}`}
                                                placeholder="只改本条静态词：例如“光线改成冷调阴天窗光，服装和构图保持不变”"
                                                className="flex-1 h-8 rounded-lg px-3 text-xs spotlight-input"
                                              />
                                              <button
                                                type="button"
                                                disabled={localAiProposing || !localAiInput.trim()}
                                                onClick={() => void handleProposeLocalPrompt(shotKey, 'image')}
                                                data-testid={`btn-local-ai-propose-image-${shotKey}`}
                                                className="h-8 px-3 rounded-lg bg-cyan-400 hover:bg-cyan-300 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                                              >
                                                {localAiProposing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                                                预览修改
                                              </button>
                                            </div>
                                            <div className="text-[11px] text-zinc-500">
                                              严格隔离：只修改当前镜头的静态首帧图片提示词，绝不改动态视频词及其他镜头；保存后旧参考图会自动标为过期。
                                            </div>
                                          </div>
                                        )}

                                        {pendingImageDraft && (
                                          <div
                                            data-testid={`local-ai-preview-image-${shotKey}`}
                                            className="rounded-lg border border-cyan-500/40 bg-[#0B111C] p-3 space-y-2.5 text-xs"
                                          >
                                            <div className="flex items-center justify-between gap-2 flex-wrap">
                                              <span className="text-cyan-200 font-medium">
                                                局部静态词修改预览：{pendingImageDraft.changeSummary}
                                              </span>
                                              <div className="flex items-center gap-2">
                                                <button
                                                  type="button"
                                                  onClick={() => void handleRejectLocalPromptDraft(pendingImageDraft)}
                                                  className="h-7 px-2.5 rounded border border-zinc-700 text-zinc-300 hover:text-white"
                                                >
                                                  取消
                                                </button>
                                                <button
                                                  type="button"
                                                  disabled={localAiApplyingId === pendingImageDraft.draftId}
                                                  onClick={() => void handleApplyLocalPromptDraft(pendingImageDraft)}
                                                  data-testid={`btn-local-ai-apply-image-${shotKey}`}
                                                  className="h-7 px-3 rounded bg-cyan-400 hover:bg-cyan-300 text-zinc-950 font-semibold inline-flex items-center gap-1"
                                                >
                                                  {localAiApplyingId === pendingImageDraft.draftId ? (
                                                    <Loader2 className="w-3 h-3 animate-spin" />
                                                  ) : (
                                                    <Check className="w-3 h-3" />
                                                  )}
                                                  确认保存
                                                </button>
                                              </div>
                                            </div>
                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                                              <div className="rounded border border-rose-500/20 bg-rose-950/15 p-2.5 text-rose-100/85 whitespace-pre-wrap leading-relaxed">
                                                <div className="text-[11px] text-rose-300 mb-1">修改前</div>
                                                {pendingImageDraft.beforePrompt}
                                              </div>
                                              <div className="rounded border border-emerald-500/25 bg-emerald-950/15 p-2.5 text-emerald-50 whitespace-pre-wrap leading-relaxed">
                                                <div className="text-[11px] text-emerald-300 mb-1">修改后</div>
                                                {pendingImageDraft.afterPrompt}
                                              </div>
                                            </div>
                                            <div className="text-[11px] text-zinc-400">
                                              保持未动：{pendingImageDraft.preservedSummary}
                                            </div>
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })()}
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 页签 2（P0-6 + P1-1）：账号发布素材（版本关联、逐字段过期检查、手动编辑防覆盖保护） */}
              {detailTab === 'publish' && (
                <div className="p-4 sm:p-5 space-y-4">
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] p-4 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-1">
                        <div className="text-xs font-semibold text-emerald-100 flex items-center gap-2 flex-wrap">
                          <span>账号发布素材（严格关联当前作品版本，绝不静默覆盖手动文案）</span>
                          {publishDraft?.generatedFromVersion && (
                            <span className="px-2 py-0.5 rounded bg-zinc-900/80 border border-zinc-700 text-[10px] font-mono text-zinc-200">
                              生成基线 v{publishDraft.generatedFromVersion}
                            </span>
                          )}
                          {publishDraft?.confirmedForVersion && (
                            <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-[10px] font-mono text-emerald-200">
                              已确认适配 v{publishDraft.confirmedForVersion}
                            </span>
                          )}
                          {publishDraft?.userEdited && (
                            <span className="px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/40 text-[10px] text-cyan-200">
                              含手动编辑（防覆盖保护）
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-zinc-200">
                          本工具只负责生成和复制发布文案，不会未经授权自动发布到任何外部平台。
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 flex-wrap">
                        <select
                          value={publishPlatform}
                          onChange={(e) => setPublishPlatform(e.target.value)}
                          className="h-8 rounded-lg px-2.5 text-xs spotlight-input"
                        >
                          <option value="抖音短视频">抖音短视频</option>
                          <option value="视频号">微信视频号</option>
                          <option value="小红书视频">小红书视频</option>
                          <option value="快手短剧">快手短剧</option>
                        </select>
                        <button
                          type="button"
                          disabled={generatingPublishKit}
                          onClick={() => void handleGeneratePublishKit(false)}
                          className="h-8 px-3.5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
                        >
                          {generatingPublishKit ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <RefreshCw className="w-3.5 h-3.5" />
                          )}
                          {generatingPublishKit
                            ? '生成中…'
                            : publishDraft
                              ? '按当前版本重新生成'
                              : '一键生成发布素材'}
                        </button>
                      </div>
                    </div>

                    {/* P1-1：作品发生实质性修改后的逐字段过期检测与手动确认沿用 */}
                    {isPublishStale && publishDraft && (
                      <div className="rounded-lg border border-amber-500/45 bg-amber-500/10 p-3 space-y-2.5">
                        <div className="flex items-start justify-between gap-3 flex-wrap">
                          <div className="space-y-0.5">
                            <div className="text-xs font-semibold text-amber-200 inline-flex items-center gap-1.5">
                              <ShieldAlert className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                              {publishStaleness?.summary ||
                                `作品已更新到 v${activeItem.currentVersionNumber}，请核对下方 4 项发布文案是否需要同步`}
                            </div>
                            <div className="text-[11px] text-zinc-200">
                              你可以点击「按当前版本重新生成」，或核对无误后点击「手动确认沿用至 v{activeItem.currentVersionNumber || 1}」（绝不改动你手写的文案）。
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={confirmingPublishKit}
                            onClick={() => void handleConfirmPublishKitCurrentVersion()}
                            className="h-8 px-3 rounded-lg border border-amber-400/60 bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 text-xs font-medium inline-flex items-center gap-1.5 shrink-0"
                          >
                            {confirmingPublishKit ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                            手动确认沿用至 v{activeItem.currentVersionNumber || 1}
                          </button>
                        </div>
                        {publishStaleness && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-[11px]">
                            {(
                              [
                                ['标题', publishStaleness.fields.title],
                                ['封面文案', publishStaleness.fields.coverTexts],
                                ['发布描述', publishStaleness.fields.description],
                                ['话题标签', publishStaleness.fields.hashtags],
                              ] as const
                            ).map(([label, st]) => (
                              <div
                                key={label}
                                className={`rounded-lg border px-2.5 py-2 space-y-0.5 ${
                                  st.stale
                                    ? 'border-amber-400/50 bg-[#181410] text-amber-100'
                                    : 'border-emerald-500/30 bg-[#101815] text-emerald-200'
                                }`}
                              >
                                <div className="font-semibold flex items-center justify-between">
                                  <span>{label}</span>
                                  <span>{st.stale ? '可能已过期' : '仍可用'}</span>
                                </div>
                                <div className="text-zinc-300 leading-snug">{st.reason}</div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* P1-1：严禁静默覆盖用户已编辑文案的明确二次确认条 */}
                    {publishOverwriteConfirm && (
                      <div className="rounded-lg border border-rose-500/50 bg-rose-500/12 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="text-xs text-rose-100 leading-relaxed">
                          检测到你曾手动编辑并保存过发布素材。为防止丢失你的手工文案，已暂停覆盖。请明确选择：
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => setPublishOverwriteConfirm(false)}
                            className="h-8 px-3 rounded-lg border border-zinc-600 bg-zinc-900 text-zinc-100 text-xs"
                          >
                            保留我的手动编辑
                          </button>
                          <button
                            type="button"
                            disabled={generatingPublishKit}
                            onClick={() => void handleGeneratePublishKit(true)}
                            className="h-8 px-3 rounded-lg bg-rose-500 hover:bg-rose-400 text-white text-xs font-semibold"
                          >
                            确认覆盖并重新生成
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {!publishDraft ? (
                    <div className="rounded-xl border border-dashed border-zinc-800 p-10 text-center space-y-2">
                      <div className="text-xs text-zinc-200 font-medium">还没有生成本作品的账号发布素材</div>
                      <div className="text-xs text-zinc-400">
                        点右上角「一键生成发布素材」，AI 会按你当前改好的故事和台词，一次性写好标题、封面字、发布描述、标签与结尾互动引导。
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="text-xs text-zinc-300">
                          更新于 {formatShortTime(publishDraft.updatedAt)}
                          {publishDraft.generatedFromVersion ? ` · 生成于作品 v${publishDraft.generatedFromVersion}` : ''}
                          {publishDraft.userEdited ? ' · 已含你的手动修改' : ''}
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={savingPublishKit}
                            onClick={() => void handleSavePublishDraft()}
                            className="h-8 px-3 rounded-lg border border-zinc-700 bg-[#151824] hover:border-amber-400/60 text-xs text-zinc-100 inline-flex items-center gap-1.5"
                          >
                            {savingPublishKit ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                            保存修改
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              copyWithFeedback('publish_all', formatFullPublishKit(publishDraft), '整套发布文案')
                            }
                            className="h-8 px-3.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
                          >
                            {copiedKey === 'publish_all' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                            {copiedKey === 'publish_all' ? '已复制整套文案' : '一键复制整套发布文案'}
                          </button>
                        </div>
                      </div>

                      {/* 1. 作品标题 */}
                      <div className="rounded-xl border border-zinc-800 bg-[#10121C] p-4 space-y-2.5">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-zinc-100">作品标题（点选备选或直接编辑）</span>
                          <button
                            type="button"
                            onClick={() => copyWithFeedback('pub_title', publishDraft.selectedTitle, '作品标题')}
                            className="text-[11px] text-amber-300 hover:text-amber-200 inline-flex items-center gap-1"
                          >
                            <Copy className="w-3 h-3" />
                            复制标题
                          </button>
                        </div>
                        <input
                          type="text"
                          value={publishDraft.selectedTitle}
                          onChange={(e) => setPublishDraft({ ...publishDraft, selectedTitle: e.target.value })}
                          className="w-full h-9 rounded-lg px-3 text-xs spotlight-input"
                        />
                        {publishDraft.titles.length > 1 && (
                          <div className="flex flex-wrap gap-1.5">
                            {publishDraft.titles.map((t, i) => (
                              <button
                                key={i}
                                type="button"
                                onClick={() => setPublishDraft({ ...publishDraft, selectedTitle: t })}
                                className={`px-2.5 py-1 rounded-lg border text-[11px] text-left transition-colors ${
                                  publishDraft.selectedTitle === t
                                    ? 'border-amber-400/60 bg-amber-500/15 text-amber-100'
                                    : 'border-zinc-800 bg-zinc-900/60 text-zinc-300 hover:border-zinc-600'
                                }`}
                              >
                                {t}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* 2. 封面文案 + 开头吸引文案 */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                        <div className="rounded-xl border border-zinc-800 bg-[#10121C] p-4 space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-zinc-100">视频封面大字文案</span>
                            <button
                              type="button"
                              onClick={() =>
                                copyWithFeedback('pub_cover', publishDraft.coverTexts.join('\n'), '封面文案')
                              }
                              className="text-[11px] text-amber-300 hover:text-amber-200 inline-flex items-center gap-1"
                            >
                              <Copy className="w-3 h-3" />
                              复制
                            </button>
                          </div>
                          <textarea
                            rows={3}
                            value={publishDraft.coverTexts.join('\n')}
                            onChange={(e) =>
                              setPublishDraft({
                                ...publishDraft,
                                coverTexts: e.target.value.split('\n').map((s) => s.trim()).filter(Boolean),
                              })
                            }
                            placeholder="每行一条封面大字文案"
                            className="w-full rounded-lg px-3 py-2 text-xs spotlight-input"
                          />
                        </div>

                        <div className="rounded-xl border border-zinc-800 bg-[#10121C] p-4 space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-zinc-100">开头吸引观众文案（前 3 秒钩子）</span>
                            <button
                              type="button"
                              onClick={() =>
                                copyWithFeedback('pub_hook', publishDraft.openingHookCopy, '开头吸引文案')
                              }
                              className="text-[11px] text-amber-300 hover:text-amber-200 inline-flex items-center gap-1"
                            >
                              <Copy className="w-3 h-3" />
                              复制
                            </button>
                          </div>
                          <textarea
                            rows={3}
                            value={publishDraft.openingHookCopy}
                            onChange={(e) => setPublishDraft({ ...publishDraft, openingHookCopy: e.target.value })}
                            className="w-full rounded-lg px-3 py-2 text-xs spotlight-input"
                          />
                        </div>
                      </div>

                      {/* 3. 发布描述 + 结尾互动引导 */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                        <div className="rounded-xl border border-zinc-800 bg-[#10121C] p-4 space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-zinc-100">发布正文描述</span>
                            <button
                              type="button"
                              onClick={() => copyWithFeedback('pub_desc', publishDraft.description, '发布描述')}
                              className="text-[11px] text-amber-300 hover:text-amber-200 inline-flex items-center gap-1"
                            >
                              <Copy className="w-3 h-3" />
                              复制
                            </button>
                          </div>
                          <textarea
                            rows={4}
                            value={publishDraft.description}
                            onChange={(e) => setPublishDraft({ ...publishDraft, description: e.target.value })}
                            className="w-full rounded-lg px-3 py-2 text-xs spotlight-input"
                          />
                        </div>

                        <div className="rounded-xl border border-zinc-800 bg-[#10121C] p-4 space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-zinc-100">结尾互动引导（评论区钩子）</span>
                            <button
                              type="button"
                              onClick={() => copyWithFeedback('pub_cta', publishDraft.endingCtaCopy, '结尾互动引导')}
                              className="text-[11px] text-amber-300 hover:text-amber-200 inline-flex items-center gap-1"
                            >
                              <Copy className="w-3 h-3" />
                              复制
                            </button>
                          </div>
                          <textarea
                            rows={4}
                            value={publishDraft.endingCtaCopy}
                            onChange={(e) => setPublishDraft({ ...publishDraft, endingCtaCopy: e.target.value })}
                            className="w-full rounded-lg px-3 py-2 text-xs spotlight-input"
                          />
                        </div>
                      </div>

                      {/* 4. 适合的标签建议 */}
                      <div className="rounded-xl border border-zinc-800 bg-[#10121C] p-4 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-zinc-100">推荐标签建议</span>
                          <button
                            type="button"
                            onClick={() =>
                              copyWithFeedback('pub_tags', publishDraft.hashtags.join(' '), '推荐标签')
                            }
                            className="text-[11px] text-amber-300 hover:text-amber-200 inline-flex items-center gap-1"
                          >
                            <Copy className="w-3 h-3" />
                            复制全部标签
                          </button>
                        </div>
                        <input
                          type="text"
                          value={publishDraft.hashtags.join(' ')}
                          onChange={(e) =>
                            setPublishDraft({
                              ...publishDraft,
                              hashtags: e.target.value
                                .split(/\s+/)
                                .map((t) => t.trim())
                                .filter(Boolean),
                            })
                          }
                          placeholder="#短剧 #情感反转 #原创故事"
                          className="w-full h-9 rounded-lg px-3 text-xs spotlight-input"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* 页签 3（P0-1 + P1-3）：真实多模态深度反向分析（自适应抽帧 + 独立音轨转写 + 10项短剧理解 + 事实/推断/建议严格分离） */}
              {detailTab === 'pro' && (
                <div className="p-4 sm:p-5 space-y-5">
                  {/* 分析依据与证据声明 */}
                  {activeItem.deepAnalysis?.evidence && (
                    <div className="rounded-xl border border-zinc-700/80 bg-[#111420] p-4 flex items-start justify-between gap-3 flex-wrap">
                      <div className="space-y-1.5 text-xs">
                        <div className="font-semibold text-zinc-100 flex items-center gap-2 flex-wrap">
                          <Video className="w-4 h-4 text-amber-400" />
                          <span>多模态分析证据链</span>
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                              activeItem.deepAnalysis.evidence.analyzedRealVideo
                                ? 'bg-emerald-500/15 text-emerald-200 border border-emerald-400/40'
                                : 'bg-zinc-800 text-zinc-300'
                            }`}
                          >
                            {activeItem.deepAnalysis.evidence.analyzedRealVideo ? '真实观看视频画面分析' : '预置示范样本'}
                          </span>
                          {activeItem.deepAnalysis.evidence.samplingStrategy && (
                            <span className="px-2 py-0.5 rounded text-[11px] bg-cyan-500/15 text-cyan-200 border border-cyan-500/35">
                              自适应抽帧 {activeItem.deepAnalysis.evidence.samplingStrategy.totalFrames} 帧（切镜{' '}
                              {activeItem.deepAnalysis.evidence.samplingStrategy.sceneCutCount} + 动作{' '}
                              {activeItem.deepAnalysis.evidence.samplingStrategy.motionPeakCount}）
                            </span>
                          )}
                          {activeItem.deepAnalysis.evidence.audioTranscribed && (
                            <span className="px-2 py-0.5 rounded text-[11px] bg-amber-500/15 text-amber-200 border border-amber-500/35">
                              已独立音轨转写与时间戳校验
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-zinc-200 leading-relaxed">
                          {activeItem.deepAnalysis.evidence.note}
                        </div>
                      </div>
                      <div className="text-xs text-zinc-300 font-mono">
                        引擎：{activeItem.deepAnalysis.evidence.engine}
                      </div>
                    </div>
                  )}

                  {/* 原始参考视频清晰预览 + 自适应关键帧总览（支持点击大图放大） */}
                  {(activeItem.videoRel || activeItem.adaptiveContactSheetRel || activeItem.contactSheetRel) && (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      {activeItem.videoRel && (
                        <div className="rounded-xl overflow-hidden border border-zinc-700/80 bg-[#0A0C12] p-3 space-y-2">
                          <div className="text-xs font-medium text-zinc-200 flex items-center justify-between">
                            <span>原始参考视频预览</span>
                            <span className="font-mono text-[11px] text-zinc-400">
                              {activeItem.probe.width}×{activeItem.probe.height} · {activeItem.probe.duration}s
                            </span>
                          </div>
                          <video
                            controls
                            preload="metadata"
                            src={`/api/reverse-lab/media/${activeItem.videoRel}`}
                            className="w-full max-h-[420px] rounded-lg bg-black object-contain"
                          />
                        </div>
                      )}
                      {(activeItem.adaptiveContactSheetRel || activeItem.contactSheetRel) && (
                        <div className="rounded-xl overflow-hidden border border-zinc-700/80 bg-[#0A0C12] p-3 space-y-2">
                          <div className="text-xs font-medium text-zinc-200 flex items-center justify-between gap-2">
                            <span>
                              {activeItem.adaptiveContactSheetRel
                                ? `自适应场景/动作抽帧总览（${activeItem.deepAnalysis?.evidence?.samplingStrategy?.totalFrames || activeItem.deepAnalysis?.evidence?.framesSampled || 24} 帧）`
                                : '关键帧节奏总览'}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setLightboxImage({
                                  src: `/api/reverse-lab/media/${activeItem.adaptiveContactSheetRel || activeItem.contactSheetRel}`,
                                  caption: `${activeItem.title} · 抽帧总览`,
                                })
                              }
                              className="text-[11px] text-amber-300 hover:text-amber-200 inline-flex items-center gap-1"
                            >
                              <Maximize2 className="w-3 h-3" />
                              放大查看
                            </button>
                          </div>
                          <img
                            src={`/api/reverse-lab/media/${activeItem.adaptiveContactSheetRel || activeItem.contactSheetRel}`}
                            alt={`${activeItem.title} 自适应抽帧总览`}
                            onClick={() =>
                              setLightboxImage({
                                src: `/api/reverse-lab/media/${activeItem.adaptiveContactSheetRel || activeItem.contactSheetRel}`,
                                caption: `${activeItem.title} · 自适应抽帧总览`,
                              })
                            }
                            className="w-full max-h-[420px] object-contain rounded-lg bg-black block cursor-zoom-in"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {/* 关键转折高清补充帧（自适应抽帧产物，点击可放大） */}
                  {(activeItem.deepAnalysis?.evidence?.samplingStrategy?.turningPointKeyframeRels?.length || 0) > 0 && (
                    <div className="rounded-xl border border-zinc-700/80 bg-[#10131E] p-3.5 space-y-2.5">
                      <div className="text-xs font-semibold text-zinc-100">
                        关键转折高清补充帧（点击单帧放大核查人物/服装/道具细节）
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                        {activeItem.deepAnalysis!.evidence.samplingStrategy!.turningPointKeyframeRels.map((rel, idx) => {
                          const ts = activeItem.deepAnalysis!.evidence.samplingStrategy!.turningPointTimestamps?.[idx];
                          return (
                            <button
                              key={rel}
                              type="button"
                              onClick={() =>
                                setLightboxImage({
                                  src: `/api/reverse-lab/media/${rel}`,
                                  caption: `关键帧 #${idx + 1}${typeof ts === 'number' ? ` · ${ts.toFixed(2)}s` : ''}`,
                                })
                              }
                              className="rounded-lg overflow-hidden border border-zinc-700/80 hover:border-amber-400/70 bg-black text-left"
                            >
                              <img
                                src={`/api/reverse-lab/media/${rel}`}
                                alt={`关键转折帧 ${idx + 1}`}
                                className="w-full h-24 object-contain bg-black"
                              />
                              <div className="px-2 py-1 text-[11px] font-mono text-zinc-200 bg-[#141824] flex items-center justify-between">
                                <span>KF#{idx + 1}</span>
                                <span>{typeof ts === 'number' ? `${ts.toFixed(1)}s` : ''}</span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* P0-1：独立音轨播放 + 带时间戳的音轨转写校验表（区分对白/旁白/BGM/环境音） */}
                  {(activeItem.audioTrackRel || activeItem.deepAnalysis?.audioTranscript) && (
                    <div className="rounded-xl border border-zinc-700/80 bg-[#10131E] p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="text-xs font-semibold text-zinc-100 inline-flex items-center gap-2">
                          <AudioLines className="w-4 h-4 text-amber-400" />
                          <span>独立音轨转写与时间戳校验（区分对白 / 旁白 / BGM / 环境音）</span>
                        </div>
                        {activeItem.deepAnalysis?.audioTranscript?.engine && (
                          <span className="font-mono text-[11px] text-zinc-400">
                            {activeItem.deepAnalysis.audioTranscript.engine}
                          </span>
                        )}
                      </div>
                      {activeItem.audioTrackRel && (
                        <div className="flex items-center gap-3 flex-wrap">
                          <span className="text-xs text-zinc-300 inline-flex items-center gap-1">
                            <Volume2 className="w-3.5 h-3.5 text-cyan-400" />
                            原视频独立音轨：
                          </span>
                          <audio
                            controls
                            preload="metadata"
                            src={`/api/reverse-lab/media/${activeItem.audioTrackRel}`}
                            className="h-8 flex-1 min-w-[220px]"
                          />
                        </div>
                      )}
                      {activeItem.deepAnalysis?.audioTranscript?.audioSummary && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs text-zinc-200 leading-relaxed rounded-lg border border-zinc-800 bg-[#0B0E17] px-3 py-2.5">
                          <div>
                            <span className="text-amber-300 font-semibold">人声构成：</span>
                            {activeItem.deepAnalysis.audioTranscript.audioSummary.hasDialogue ? '含角色对白' : '无明显对白'}
                            {' · '}
                            {activeItem.deepAnalysis.audioTranscript.audioSummary.hasNarration ? '含旁白/独白' : '无旁白'}
                          </div>
                          <div>
                            <span className="text-violet-300 font-semibold">背景音乐：</span>
                            {activeItem.deepAnalysis.audioTranscript.audioSummary.bgmStyle || '—'}
                          </div>
                          <div className="md:col-span-2">
                            <span className="text-emerald-300 font-semibold">环境音/音效特征：</span>
                            {activeItem.deepAnalysis.audioTranscript.audioSummary.ambientFeatures || '—'}
                          </div>
                        </div>
                      )}
                      {(activeItem.deepAnalysis?.audioTranscript?.segments?.length || 0) > 0 && (
                        <div className="overflow-x-auto rounded-lg border border-zinc-800">
                          <table className="w-full text-xs text-left border-collapse">
                            <thead>
                              <tr className="border-b border-zinc-800 bg-zinc-900/70 text-zinc-300">
                                <th className="py-2 px-3 w-28 font-medium">时间戳</th>
                                <th className="py-2 px-3 w-24 font-medium">声音类型</th>
                                <th className="py-2 px-3 w-32 font-medium">说话人/校验</th>
                                <th className="py-2 px-3 font-medium">逐字转写 / 声音事实</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-zinc-800/70">
                              {activeItem.deepAnalysis!.audioTranscript!.segments.map((seg, idx) => {
                                const badge = AUDIO_TYPE_BADGES[seg.type] || AUDIO_TYPE_BADGES.dialogue;
                                return (
                                  <tr key={idx} className="align-top bg-[#0D1019]/70">
                                    <td className="py-2 px-3 font-mono text-zinc-300 whitespace-nowrap">
                                      {seg.timeRange || `${seg.startSec.toFixed(1)}s–${seg.endSec.toFixed(1)}s`}
                                    </td>
                                    <td className="py-2 px-3 whitespace-nowrap">
                                      <span className={`px-2 py-0.5 rounded border text-[11px] font-medium ${badge.cls}`}>
                                        {badge.label}
                                      </span>
                                    </td>
                                    <td className="py-2 px-3 text-zinc-300">
                                      {seg.speaker || '—'}
                                      {seg.verificationNote ? ` · ${seg.verificationNote}` : ''}
                                    </td>
                                    <td className="py-2 px-3 text-zinc-100 leading-relaxed">{seg.text}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}

                  {/* P0-1：10 项真实短剧深度理解（每项严格区分 观察事实 / AI推断 / 创作建议） */}
                  {(activeItem.deepAnalysis?.dramaUnderstanding?.length || 0) > 0 && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="text-sm font-semibold text-zinc-100">
                          10 项真实短剧深度理解（逐项严格区分：观察事实 / AI 推断 / 创作建议）
                        </div>
                        <span className="text-xs text-zinc-300">
                          绿色 = 仅视频实际观察事实 · 蓝色 = AI 推断 · 琥珀 = 原创建议
                        </span>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                        {activeItem.deepAnalysis!.dramaUnderstanding!.map((item10, idx) => (
                          <div
                            key={item10.id || idx}
                            className="rounded-xl border border-zinc-700/85 bg-[#10131E] p-4 space-y-2.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-zinc-100">
                                {idx + 1}. {item10.pillar}
                              </span>
                              {item10.timestamps && (
                                <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-300">
                                  {item10.timestamps}
                                </span>
                              )}
                            </div>
                            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/[0.06] px-3 py-2 text-xs text-zinc-100 leading-relaxed">
                              <span className="text-emerald-300 font-semibold">【实际观察事实】</span>
                              {item10.observedFact}
                            </div>
                            <div className="rounded-lg border border-cyan-500/30 bg-cyan-500/[0.06] px-3 py-2 text-xs text-zinc-100 leading-relaxed">
                              <span className="text-cyan-300 font-semibold">【AI 推断】</span>
                              {item10.inference}
                            </div>
                            <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.06] px-3 py-2 text-xs text-zinc-100 leading-relaxed">
                              <span className="text-amber-300 font-semibold">【创作建议】</span>
                              {item10.suggestion}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* 三层严格分离汇总：观察到的视频事实 vs AI 推断 vs AI 创作建议（高对比可读版） */}
                  {activeItem.deepAnalysis && (
                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                      <div className="rounded-xl border border-emerald-500/35 bg-[#0E1615] p-4 space-y-2.5">
                        <div className="text-xs font-semibold text-emerald-200">
                          1. 视频实际观察到的内容（事实）
                        </div>
                        <div className="space-y-2.5">
                          {(activeItem.deepAnalysis.observedFacts || []).map((f, i) => (
                            <div key={i} className="text-xs text-zinc-100 leading-relaxed">
                              <span className="text-emerald-300 font-semibold">
                                [{f.category}
                                {f.timestamp ? ` · ${f.timestamp}` : ''}]
                              </span>{' '}
                              {f.content}
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="rounded-xl border border-cyan-500/35 bg-[#0E141B] p-4 space-y-2.5">
                        <div className="text-xs font-semibold text-cyan-200">2. AI 对内容的推断（非画面直述）</div>
                        <div className="space-y-2.5">
                          {(activeItem.deepAnalysis.inferences || []).map((inf, i) => (
                            <div key={i} className="text-xs text-zinc-100 leading-relaxed">
                              <span className="text-cyan-300 font-semibold">{inf.aspect}：</span>
                              {inf.content}
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="rounded-xl border border-amber-500/35 bg-[#17130D] p-4 space-y-2.5">
                        <div className="text-xs font-semibold text-amber-200">3. AI 提出的原创创作建议</div>
                        <div className="space-y-2.5">
                          {(activeItem.deepAnalysis.creativeSuggestions || []).map((sug, i) => (
                            <div key={i} className="text-xs text-zinc-100 leading-relaxed">
                              <span className="text-amber-300 font-semibold">{sug.aspect}：</span>
                              {sug.content}
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* 完整 13 维深度拆解表（提升文字对比度与行距） */}
                  {activeItem.deepAnalysis?.breakdown && (
                    <div className="overflow-x-auto rounded-xl border border-zinc-700/80 bg-[#0E111A]">
                      <table className="w-full text-xs text-left border-collapse">
                        <thead>
                          <tr className="border-b border-zinc-700/80 bg-zinc-900/80 text-zinc-200">
                            <th className="py-3 px-3.5 w-40 font-semibold">深度分析维度</th>
                            <th className="py-3 px-3.5 font-semibold">拆解结论</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-800/80">
                          {[
                            ['作品主题与定位', activeItem.deepAnalysis.breakdown.themeAndPositioning],
                            ['核心创意', activeItem.deepAnalysis.breakdown.coreConcept],
                            ['人物关系', activeItem.deepAnalysis.breakdown.characterRelations],
                            ['故事结构', activeItem.deepAnalysis.breakdown.storyStructure],
                            ['场景变化', activeItem.deepAnalysis.breakdown.sceneProgression],
                            ['镜头节奏', activeItem.deepAnalysis.breakdown.shotPacing],
                            ['人物动作与表演', activeItem.deepAnalysis.breakdown.actingAndAction],
                            ['台词和声音', activeItem.deepAnalysis.breakdown.dialogueAndAudio],
                            ['开头吸引力', activeItem.deepAnalysis.breakdown.openingHook],
                            ['冲突设计', activeItem.deepAnalysis.breakdown.conflictDesign],
                            ['反转与悬念', activeItem.deepAnalysis.breakdown.twistAndSuspense],
                            ['结尾设计', activeItem.deepAnalysis.breakdown.endingDesign],
                            ['吸引目标观众的原因', activeItem.deepAnalysis.breakdown.audienceAppeal],
                          ].map(([label, val]) => (
                            <tr key={label} className="align-top hover:bg-zinc-900/40">
                              <td className="py-3 px-3.5 font-semibold text-amber-300 whitespace-nowrap">{label}</td>
                              <td className="py-3 px-3.5 text-zinc-100 leading-relaxed">{val || '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {/* 折叠收纳既有进阶工具（独立技能池 + 换新题材新建正式剧库项目），保留成果不抢主屏 */}
                  <div className="rounded-xl border border-zinc-800 bg-[#10121B] overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setShowAdvancedRemix((v) => !v)}
                      className="w-full px-4 py-3 flex items-center justify-between text-xs font-semibold text-zinc-300 hover:bg-zinc-900/60"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Puzzle className="w-3.5 h-3.5 text-cyan-400" />
                        进阶：沉淀独立技能 & 导出为工作台新剧（可选）
                      </span>
                      {showAdvancedRemix ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>

                    {showAdvancedRemix && (
                      <div className="p-4 border-t border-zinc-800 space-y-4">
                        <div className="rounded-xl border border-cyan-500/25 bg-cyan-500/[0.04] p-3.5 space-y-3">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="text-xs font-semibold text-cyan-100">独立专项技能池</div>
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
                          {skills.length > 0 && (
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
                          )}
                        </div>

                        <div className="space-y-3">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5">
                              <Wand2 className="w-3.5 h-3.5 text-amber-400" />
                              按此公式另建一部专业工作台新剧
                            </div>
                            <button
                              type="button"
                              disabled={ideasLoading}
                              onClick={() => void handleGenerateIdeas()}
                              className="h-7 px-3 rounded-md bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 text-xs font-medium inline-flex items-center gap-1.5"
                            >
                              {ideasLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                              AI 帮我想 3 个选题
                            </button>
                          </div>

                          {aiIdeas.length > 0 && (
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                              {aiIdeas.map((idea, idx) => (
                                <button
                                  key={idx}
                                  type="button"
                                  onClick={() => applyIdeaToForm(idea)}
                                  className="text-left rounded-lg border border-amber-500/25 bg-[#10121B]/90 hover:border-amber-400/70 p-3 space-y-1"
                                >
                                  <div className="text-xs font-semibold text-amber-200 line-clamp-1">{idea.projectName}</div>
                                  <div className="text-[11px] text-zinc-300 line-clamp-2">{idea.newPremise}</div>
                                  <div className="text-[10px] text-cyan-300/90 line-clamp-1">金句：{idea.punchlineHint}</div>
                                </button>
                              ))}
                            </div>
                          )}

                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                            <input
                              type="text"
                              value={remixProjectName}
                              onChange={(e) => setRemixProjectName(e.target.value)}
                              placeholder="新剧名"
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
                            rows={2}
                            value={remixPremise}
                            onChange={(e) => setRemixPremise(e.target.value)}
                            placeholder="新故事与人物关系…"
                            className="w-full rounded-lg px-3 py-2 text-xs spotlight-input"
                          />
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                            <input
                              type="text"
                              value={remixTwist}
                              onChange={(e) => setRemixTwist(e.target.value)}
                              placeholder="可选：核心物件/线索"
                              className="w-full h-9 rounded-lg px-3 text-xs spotlight-input"
                            />
                            <input
                              type="text"
                              value={remixPunchline}
                              onChange={(e) => setRemixPunchline(e.target.value)}
                              placeholder="可选：结尾金句"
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
                              {remixing ? '建剧中…' : '建剧并进工作台'}
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* 删除前明确二次确认弹层 */}
      {deleteConfirmItem &&
        createPortal(
          <div className="fixed inset-0 z-[120] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
            <div
              data-overlay-panel
              className="w-full max-w-md rounded-2xl border border-zinc-700/90 p-5 space-y-4 shadow-[0_24px_64px_rgba(0,0,0,0.85)]"
            >
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-xl bg-rose-500/15 border border-rose-400/40 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-4 h-4 text-rose-400" />
                </div>
                <div className="space-y-1 min-w-0">
                  <div className="text-sm font-semibold text-zinc-100">确认删除这部反推作品？</div>
                  <div className="text-xs text-zinc-300 leading-relaxed">
                    即将永久删除《{deleteConfirmItem.title}》及其保存的原视频、历史版本、对话记录与发布素材。此操作不会影响正式剧库中的其他剧目。
                  </div>
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={deletingItem}
                  onClick={() => setDeleteConfirmItem(null)}
                  className="h-9 px-4 rounded-lg border border-zinc-700 text-xs text-zinc-300 hover:text-zinc-100"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={deletingItem}
                  onClick={() => void handleConfirmDeleteItem()}
                  className="h-9 px-4 rounded-lg bg-rose-500 hover:bg-rose-400 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  {deletingItem ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                  {deletingItem ? '删除中…' : '确认永久删除'}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* 缩略图悬停平滑放大浮层（独立固定层，绝不撑开卡片布局，绝不遮挡右侧操作按钮） */}
      {hoverPreview &&
        createPortal(
          <div
            data-testid="shot-hover-preview"
            style={{ top: `${hoverPreview.top}px`, left: `${hoverPreview.left}px` }}
            className="fixed z-[115] pointer-events-none w-[360px] max-w-[calc(100vw-24px)] rounded-xl border border-zinc-700/90 bg-[#0A0C14]/95 p-2 shadow-[0_20px_54px_rgba(0,0,0,0.85)] transition-opacity duration-150"
          >
            <div className="rounded-lg overflow-hidden bg-black flex items-center justify-center max-h-[220px]">
              {hoverPreview.kind === 'video' ? (
                <video
                  src={hoverPreview.src}
                  muted
                  playsInline
                  preload="metadata"
                  className="max-w-full max-h-[220px] w-auto h-auto object-contain"
                />
              ) : (
                <img
                  src={hoverPreview.src}
                  alt={hoverPreview.caption}
                  referrerPolicy="no-referrer"
                  className="max-w-full max-h-[220px] w-auto h-auto object-contain"
                />
              )}
            </div>
            <div className="pt-1.5 px-1 flex items-center justify-between gap-2 text-[11px]">
              <span className="text-zinc-200 truncate">{hoverPreview.caption}</span>
              <span className="text-zinc-500 shrink-0">点击完整查看</span>
            </div>
            {hoverPreview.staleNote && (
              <div className="px-1 pt-0.5 text-[11px] text-amber-300">{hoverPreview.staleNote}</div>
            )}
          </div>,
          document.body,
        )}

      {/* 完整图片 / 视频预览灯箱（支持桌面点击、触控板与触摸屏） */}
      {lightboxImage &&
        createPortal(
          <div
            data-testid="shot-media-lightbox"
            onClick={() => setLightboxImage(null)}
            className="fixed inset-0 z-[130] bg-black/85 backdrop-blur-sm flex flex-col items-center justify-center p-4 gap-3"
          >
            <div className="flex items-center justify-between w-full max-w-5xl text-xs text-zinc-200 gap-3">
              <div className="min-w-0 flex items-center gap-2.5 flex-wrap">
                <span className="font-medium truncate">{lightboxImage.caption}</span>
                {lightboxImage.staleNote && (
                  <span className="text-amber-300">· {lightboxImage.staleNote}</span>
                )}
                {lightboxImage.historyCount && lightboxImage.historyCount > 1 && (
                  <span className="text-zinc-400">· 历史共 {lightboxImage.historyCount} 版参考图已保留</span>
                )}
              </div>
              <button
                type="button"
                data-testid="btn-close-lightbox"
                onClick={() => setLightboxImage(null)}
                className="h-8 px-3 rounded-lg border border-zinc-700 bg-zinc-900 hover:text-white inline-flex items-center gap-1 shrink-0"
              >
                <X className="w-3.5 h-3.5" />
                关闭预览
              </button>
            </div>
            {lightboxImage.kind === 'video' ? (
              <video
                src={lightboxImage.src}
                controls
                autoPlay
                playsInline
                onClick={(e) => e.stopPropagation()}
                className="max-w-5xl max-h-[82vh] w-auto h-auto rounded-xl border border-zinc-700 bg-black"
              />
            ) : (
              <img
                src={lightboxImage.src}
                alt={lightboxImage.caption}
                onClick={(e) => e.stopPropagation()}
                className="max-w-5xl max-h-[82vh] w-auto h-auto object-contain rounded-xl border border-zinc-700 bg-black"
              />
            )}
          </div>,
          document.body,
        )}

      {/* 单一 AI 对话主入口：悬浮「AI 创作与改词助手」（底栏已留白 pb-28，确保不遮挡底部操作按钮） */}
      {activeItem &&
        createPortal(
          !advisorOpen ? (
            <button
              type="button"
              onClick={() => setAdvisorOpen(true)}
              className="fixed bottom-5 right-5 z-40 h-10 px-4 inline-flex items-center gap-2 rounded-full bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold shadow-lg transition-colors"
            >
              <Wand2 className="w-4 h-4 shrink-0" />
              <span className="font-bold">AI 创作与改词助手</span>
            </button>
          ) : (
            <aside
              ref={advisorRef}
              data-overlay-panel
              data-no-ai-select="true"
              style={advisorPos ? { left: `${advisorPos.x}px`, top: `${advisorPos.y}px` } : { right: '20px', bottom: '20px' }}
              className="fixed w-[min(430px,calc(100vw-24px))] h-[min(74vh,640px)] rounded-2xl border border-zinc-700/80 shadow-[0_24px_72px_rgba(0,0,0,0.78)] flex flex-col overflow-hidden"
            >
              <div
                onMouseDown={startAdvisorDrag}
                title="按住拖动位置"
                className="px-4 py-3 border-b border-zinc-800 bg-[#11131C]/95 flex items-center justify-between gap-2 select-none cursor-grab active:cursor-grabbing"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <GripHorizontal className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                  <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-zinc-100 truncate">AI 创作与改词助手</div>
                    <div className="text-[10px] text-zinc-400 truncate">
                      当前作品：{activeItem.title}
                      {confirmedSet.size > 0 ? ` · 已锁定 ${confirmedSet.size} 段` : ''}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleResetAdvisorChat()}
                    title="清空本作品对话历史"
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
                  <div key={m.id || idx} className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'} gap-1.5`}>
                    <div
                      className={`max-w-[92%] rounded-xl px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap ${
                        m.role === 'user'
                          ? 'bg-amber-500/15 border border-amber-500/40 text-amber-50'
                          : 'bg-[#171925] border border-zinc-800 text-zinc-200'
                      }`}
                    >
                      {m.text}
                    </div>
                    {m.role === 'assistant' &&
                      m.followUps &&
                      m.followUps.length > 0 &&
                      idx === advisorMessages.length - 1 &&
                      !advisorBusy && (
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
                    AI 正在按你的要求改写对应段落…
                  </div>
                )}
              </div>

              {/* AI 改好的待确认修改卡：明确列出受影响段落，点击才应用并存版本 */}
              {((pendingShots && pendingShots.length > 0) || pendingBrief) && (
                <div className="shrink-0 px-3.5 py-2.5 border-t border-cyan-400/35 bg-cyan-500/[0.12] flex items-center justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs font-semibold text-cyan-100 truncate">
                      {pendingSummary || `已准备 ${pendingShots?.length || 0} 段修改`}
                    </div>
                    <div className="text-[10px] text-cyan-200/85 truncate">
                      {pendingShots && pendingShots.length > 0
                        ? `仅改动：${pendingShots.map((s) => s.clipId || s.shotId).join('、')}`
                        : '更新故事定位'}
                      {pendingScope ? ` · ${pendingScope}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={applyingShots}
                    onClick={() => void handleApplyPendingChanges()}
                    className="h-8 px-3 rounded-lg bg-cyan-400 hover:bg-cyan-300 disabled:opacity-50 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    {applyingShots ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                    应用并存新版本
                  </button>
                </div>
              )}

              {advisorDraftRemix && !(pendingShots && pendingShots.length > 0) && (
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
                  placeholder="直接说想法，如：把第3个镜头改得更有悬念 / 换个农村故事…"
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
