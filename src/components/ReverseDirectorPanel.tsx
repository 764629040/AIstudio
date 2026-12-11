import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Copy,
  Eye,
  FileDiff,
  GitBranch,
  Layers,
  Loader2,
  MapPin,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  User,
  X,
  XCircle,
} from 'lucide-react';
import {
  apiApplyDirectorProposal,
  apiClearDirectorChat,
  apiExtractDirectorGraph,
  apiGetDirectorWorkspace,
  apiGetSimilarWorksResearch,
  apiGetSkillLearningOverview,
  apiProposeDirectorAdaptation,
  apiRejectDirectorProposal,
  apiRetrySkillLearningTask,
  apiRollbackLearnedSkill,
  apiRunSimilarWorksResearch,
  apiSetLearnedSkillStatus,
  apiTriggerSkillLearning,
  type DirectorWorkspaceStateView,
  type GlobalDirectorReviewReportView,
  type ReverseAdaptationProposalView,
  type ReverseLabItemView,
  type ReviewIssueSeverityView,
  type ReviewIssueStatusView,
  type SimilarWorksResearchReportView,
  type SkillLearningOverviewView,
} from '../api';

interface ReverseDirectorPanelProps {
  activeItem: ReverseLabItemView;
  onItemUpdated: (item: ReverseLabItemView) => void;
  onNotify: (msg: string) => void;
  globalReview?: GlobalDirectorReviewReportView | null;
  runningGlobalReview?: boolean;
  onRunGlobalReview?: () => Promise<void>;
  onUpdateReviewIssue?: (issueId: string, status: ReviewIssueStatusView) => Promise<void>;
  onJumpToShot?: (clipId: string, promptTarget?: 'video' | 'image') => void;
}

const QUICK_PROMPTS = [
  '把男主改成四十岁的中年男人，穿现代工装，其他剧情、女主、场景和对白都保持不变。',
  '只把结尾改得更有悬念和余韵，人物、前面镜头和对白保持不变。',
  '保留故事、人物和对白，只增强开场第一个镜头的视觉吸引力。',
];

const SEVERITY_META: Record<
  ReviewIssueSeverityView,
  { label: string; dotClass: string; textClass: string; borderClass: string }
> = {
  red: {
    label: '明显冲突',
    dotClass: 'bg-rose-400',
    textClass: 'text-rose-300',
    borderClass: 'border-rose-500/35 bg-rose-950/15',
  },
  orange: {
    label: '连续性风险',
    dotClass: 'bg-orange-400',
    textClass: 'text-orange-300',
    borderClass: 'border-orange-500/35 bg-orange-950/15',
  },
  yellow: {
    label: '值得留意',
    dotClass: 'bg-amber-300',
    textClass: 'text-amber-200',
    borderClass: 'border-amber-500/30 bg-amber-950/15',
  },
};

export default function ReverseDirectorPanel({
  activeItem,
  onItemUpdated,
  onNotify,
  globalReview = null,
  runningGlobalReview = false,
  onRunGlobalReview,
  onUpdateReviewIssue,
  onJumpToShot,
}: ReverseDirectorPanelProps) {
  const [assistantTab, setAssistantTab] = useState<'adapt' | 'review' | 'similar'>('adapt');
  const [workspace, setWorkspace] = useState<DirectorWorkspaceStateView | null>(null);
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [extractingGraph, setExtractingGraph] = useState(false);
  const [proposing, setProposing] = useState(false);
  const [applyingId, setApplyingId] = useState('');
  const [rejectingId, setRejectingId] = useState('');
  const [userInput, setUserInput] = useState('');
  const [copiedId, setCopiedId] = useState('');

  // 渐进式展开控制：默认收起细节，优先呈现清晰结论与核心操作
  const [graphExpanded, setGraphExpanded] = useState(false);
  const [graphSubTab, setGraphSubTab] = useState<'characters' | 'scenes' | 'story'>('characters');
  const [auditExpanded, setAuditExpanded] = useState(false);
  const [chatExpanded, setChatExpanded] = useState(false);

  // 全局审片展开控制（默认简洁概览，点击展开细节）
  const [intentExpanded, setIntentExpanded] = useState(false);
  const [issuesExpanded, setIssuesExpanded] = useState(false);
  const [expandedIssueId, setExpandedIssueId] = useState('');
  const [updatingIssueId, setUpdatingIssueId] = useState('');

  // 抖音同类作品研究（独立隔离，绝不污染当前作品事实）
  const [similarReport, setSimilarReport] = useState<SimilarWorksResearchReportView | null>(null);
  const [similarUrlsDraft, setSimilarUrlsDraft] = useState('');
  const [runningSimilar, setRunningSimilar] = useState(false);
  const [similarRefsExpanded, setSimilarRefsExpanded] = useState(true);

  // 轻量化全局技能状态（默认低调收起）
  const [skillOverview, setSkillOverview] = useState<SkillLearningOverviewView | null>(null);
  const [skillsExpanded, setSkillsExpanded] = useState(false);
  const [triggeringLearn, setTriggeringLearn] = useState(false);
  const [retryingTaskId, setRetryingTaskId] = useState('');

  const loadWorkspace = useCallback(async (itemId: string) => {
    setLoadingWorkspace(true);
    try {
      const res = await apiGetDirectorWorkspace(itemId);
      setWorkspace(res.workspace);
    } catch {
      setWorkspace(null);
    } finally {
      setLoadingWorkspace(false);
    }
  }, []);

  const loadSimilarReport = useCallback(async (itemId: string) => {
    try {
      const res = await apiGetSimilarWorksResearch(itemId);
      setSimilarReport(res.research || null);
    } catch {
      setSimilarReport(null);
    }
  }, []);

  const loadSkillOverview = useCallback(async () => {
    try {
      const res = await apiGetSkillLearningOverview();
      setSkillOverview(res.overview);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    setWorkspace(null);
    setSimilarReport(null);
    setSimilarUrlsDraft('');
    setUserInput('');
    setGraphExpanded(false);
    setAuditExpanded(false);
    setChatExpanded(false);
    setIntentExpanded(false);
    setIssuesExpanded(false);
    setExpandedIssueId('');
    void loadWorkspace(activeItem.id);
    void loadSimilarReport(activeItem.id);
    void loadSkillOverview();
  }, [activeItem.id, loadWorkspace, loadSimilarReport, loadSkillOverview]);

  const directorGraph = workspace?.directorGraph || activeItem.directorGraph || null;
  const pendingProposals = workspace?.pendingProposals || [];
  const activeProposal: ReverseAdaptationProposalView | null = pendingProposals[0] || null;
  const chatHistory = workspace?.workspaceContext?.chatHistory || [];
  const latestAssistantMsg = [...chatHistory].reverse().find((m) => m.role === 'assistant') || null;

  const openIssues = (globalReview?.issues || []).filter((i) => i.status === 'open');
  const redCount = openIssues.filter((i) => i.severity === 'red').length;
  const orangeCount = openIssues.filter((i) => i.severity === 'orange').length;
  const yellowCount = openIssues.filter((i) => i.severity === 'yellow').length;

  async function handleExtractGraph() {
    if (extractingGraph) return;
    setExtractingGraph(true);
    try {
      const res = await apiExtractDirectorGraph(activeItem.id);
      onItemUpdated(res.item);
      await loadWorkspace(activeItem.id);
      setGraphExpanded(true);
      onNotify(
        `已完成原作品理解（${res.directorGraph.characters.length} 人物 · ${res.directorGraph.scenes.length} 场景 · ${res.directorGraph.shotLinks.length} 镜头）`,
      );
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '提取原作品理解图谱失败');
    } finally {
      setExtractingGraph(false);
    }
  }

  async function handlePropose(rawPrompt?: string) {
    const text = (rawPrompt ?? userInput).trim();
    if (!text || proposing) return;
    setProposing(true);
    try {
      const res = await apiProposeDirectorAdaptation(activeItem.id, text);
      if (res.autoBuiltGraph) {
        onItemUpdated(res.item);
      }
      setUserInput('');
      setAuditExpanded(false);
      await loadWorkspace(activeItem.id);
      await loadSkillOverview();
      onNotify(
        `已生成修改预览（影响 ${res.proposal.impactPlan.affectedClipIds.length} 个镜头），请核对差异后再确认应用`,
      );
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '生成修改草案失败');
    } finally {
      setProposing(false);
    }
  }

  async function handleApplyProposal(proposalId: string) {
    if (applyingId) return;
    setApplyingId(proposalId);
    try {
      const res = await apiApplyDirectorProposal(activeItem.id, proposalId);
      onItemUpdated(res.item);
      await loadWorkspace(activeItem.id);
      onNotify(
        `已应用修改并存档 v${res.item.currentVersionNumber}（同步 ${res.appliedShotIds.length} 个镜头），随时可回退历史版本`,
      );
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '确认应用修改失败');
    } finally {
      setApplyingId('');
    }
  }

  async function handleRejectProposal(proposalId: string) {
    if (rejectingId) return;
    setRejectingId(proposalId);
    try {
      await apiRejectDirectorProposal(activeItem.id, proposalId);
      await loadWorkspace(activeItem.id);
      onNotify('已取消本次修改草案，原作品未做改动');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '取消草案失败');
    } finally {
      setRejectingId('');
    }
  }

  async function handleClearChat() {
    try {
      await apiClearDirectorChat(activeItem.id);
      await loadWorkspace(activeItem.id);
      setChatExpanded(false);
      onNotify('已清空本作品对话记录');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '清空对话失败');
    }
  }

  async function handleRunSimilarResearch() {
    if (runningSimilar) return;
    setRunningSimilar(true);
    try {
      const urls = similarUrlsDraft
        .split(/[\n,\s]+/)
        .map((x) => x.trim())
        .filter((x) => /^https?:\/\//i.test(x))
        .slice(0, 3);
      const res = await apiRunSimilarWorksResearch(activeItem.id, {
        referenceUrls: urls.length > 0 ? urls : undefined,
      });
      setSimilarReport(res.research);
      setSimilarRefsExpanded(true);
      onNotify(
        res.research.references.length > 0
          ? `已完成同类作品研究（真实核验 ${res.research.references.length} 条参考链接）`
          : '已完成题材画像提取；抖音公开自动检索受平台限制，可粘贴真实抖音链接进行对照',
      );
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '同类作品研究失败');
    } finally {
      setRunningSimilar(false);
    }
  }

  async function handleIssueStatusClick(issueId: string, status: ReviewIssueStatusView) {
    if (!onUpdateReviewIssue || updatingIssueId) return;
    setUpdatingIssueId(issueId);
    try {
      await onUpdateReviewIssue(issueId, status);
    } finally {
      setUpdatingIssueId('');
    }
  }

  async function handleTriggerLearn() {
    if (triggeringLearn) return;
    setTriggeringLearn(true);
    try {
      const res = await apiTriggerSkillLearning(activeItem.id, { force: true, awaitCompletion: false });
      onNotify(
        res.deduplicated
          ? '本作品当前版本已提炼过技能，无需重复学习'
          : '已在后台开始提炼可复用导演方法',
      );
      window.setTimeout(() => void loadSkillOverview(), 2000);
      await loadSkillOverview();
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '触发后台技能学习失败');
    } finally {
      setTriggeringLearn(false);
    }
  }

  async function handleRetryTask(taskId: string) {
    if (retryingTaskId) return;
    setRetryingTaskId(taskId);
    try {
      await apiRetrySkillLearningTask(taskId);
      onNotify('已重新提交学习任务');
      window.setTimeout(() => void loadSkillOverview(), 2500);
      await loadSkillOverview();
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '重试失败');
    } finally {
      setRetryingTaskId('');
    }
  }

  async function handleToggleSkillStatus(skillId: string, current: 'active' | 'disabled') {
    try {
      const next = current === 'active' ? 'disabled' : 'active';
      await apiSetLearnedSkillStatus(skillId, next);
      await loadSkillOverview();
      onNotify(next === 'disabled' ? '已停用该自学习技能' : '已重新启用该自学习技能');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '切换技能状态失败');
    }
  }

  async function handleRollbackSkill(skillId: string, targetVersion: number) {
    try {
      await apiRollbackLearnedSkill(skillId, targetVersion);
      await loadSkillOverview();
      onNotify(`已将该技能回退至 v${targetVersion}`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '回退技能版本失败');
    }
  }

  async function copyText(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      window.setTimeout(() => setCopiedId((prev) => (prev === key ? '' : prev)), 1600);
      onNotify('已复制到剪贴板');
    } catch {
      onNotify('复制失败，请手动选中复制');
    }
  }

  const allAuditPassed =
    activeProposal && activeProposal.constraintAudit.length > 0
      ? activeProposal.constraintAudit.every((c) => c.passed)
      : true;

  return (
    <div
      className="rounded-xl border border-zinc-800/90 bg-[#11131C]/95 divide-y divide-zinc-800/80"
      data-testid="reverse-director-panel"
    >
      {/* 顶栏：统一全局 AI 创作助手（三合一干净分段切换：导演改稿 / 全局审片 / 同类研究） */}
      <div className="px-5 py-3.5 flex items-center justify-between gap-3 flex-wrap bg-[#0E1018]">
        <div className="flex items-center gap-2.5 flex-wrap">
          <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
          <h3 className="text-base font-semibold text-zinc-100">全局 AI 创作助手</h3>
          <span
            data-testid="isolated-context-badge"
            className="text-xs text-zinc-500 font-mono tabular-nums"
          >
            独立上下文 · v{activeItem.currentVersionNumber || 1}
          </span>
        </div>

        <div className="flex items-center gap-1 p-1 rounded-lg bg-[#161926] border border-zinc-800/80 text-xs">
          <button
            type="button"
            onClick={() => setAssistantTab('adapt')}
            data-testid="tab-director-adapt"
            className={`h-7 px-3 rounded-md font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              assistantTab === 'adapt'
                ? 'bg-zinc-800 text-zinc-100'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-400" />
            导演改稿
          </button>
          <button
            type="button"
            onClick={() => setAssistantTab('review')}
            data-testid="tab-director-review"
            className={`h-7 px-3 rounded-md font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              assistantTab === 'review'
                ? 'bg-zinc-800 text-zinc-100'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Eye className="w-3.5 h-3.5 text-cyan-300" />
            全局审片
            {openIssues.length > 0 && (
              <span className="font-mono tabular-nums text-[11px] text-amber-300">
                ({openIssues.length})
              </span>
            )}
            {globalReview?.isStale && (
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400" title="提示词已更新，审片结果可能过期" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setAssistantTab('similar')}
            data-testid="tab-director-similar"
            className={`h-7 px-3 rounded-md font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              assistantTab === 'similar'
                ? 'bg-zinc-800 text-zinc-100'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Compass className="w-3.5 h-3.5 text-emerald-300" />
            同类研究
          </button>
        </div>
      </div>

      {/* 页签 1：导演改稿（原有核心功能完整保留） */}
      {assistantTab === 'adapt' && (
        <div className="p-5 space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <p className="text-xs text-zinc-400">
              直接用大白话说想改什么，系统只改受影响的人物与镜头，先对比差异再确认保存；单条镜头微调可展开镜头使用「局部提示词 AI」。
            </p>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={extractingGraph}
                onClick={() => void handleExtractGraph()}
                data-testid="btn-extract-director-graph"
                className="h-8 px-3 rounded-lg border border-zinc-700/80 hover:border-amber-400/50 text-xs text-zinc-200 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                {extractingGraph ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5 text-zinc-400" />}
                {directorGraph ? '刷新作品理解' : '建立作品理解'}
              </button>
              {directorGraph && (
                <button
                  type="button"
                  onClick={() => setGraphExpanded((v) => !v)}
                  data-testid="btn-toggle-director-graph"
                  className="h-8 px-3 rounded-lg border border-zinc-800 hover:border-zinc-600 text-xs text-zinc-300 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <Layers className="w-3.5 h-3.5 text-amber-400/80" />
                  <span>
                    人物与场景（{directorGraph.characters.length}/{directorGraph.scenes.length}）
                  </span>
                  {graphExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>
              )}
            </div>
          </div>

          {/* 指令输入区 */}
          <div className="space-y-2.5">
            <div className="flex items-stretch gap-2.5">
              <textarea
                rows={2}
                value={userInput}
                onChange={(e) => setUserInput(e.target.value)}
                data-testid="director-request-input"
                placeholder="例如：把男主改成四十岁的中年男人，穿现代工装，其他剧情、女主、场景和对白都保持不变。"
                className="flex-1 rounded-lg px-3.5 py-2.5 text-sm leading-relaxed spotlight-input resize-none"
              />
              <button
                type="button"
                disabled={proposing || !userInput.trim()}
                onClick={() => void handlePropose()}
                data-testid="btn-director-propose"
                className="px-4 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-sm font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 transition-colors whitespace-nowrap"
              >
                {proposing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                {proposing ? '生成预览中…' : '预览修改'}
              </button>
            </div>

            <div className="flex items-center gap-2 flex-wrap text-xs text-zinc-500">
              <span className="shrink-0">试试这样说：</span>
              {QUICK_PROMPTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={proposing}
                  onClick={() => setUserInput(q)}
                  className="text-left text-zinc-400 hover:text-amber-200 underline decoration-zinc-700 hover:decoration-amber-400/60 underline-offset-4 transition-colors"
                >
                  {q.length > 26 ? `${q.slice(0, 26)}…` : q}
                </button>
              ))}
            </div>
          </div>

          {/* AI 导演最近一条简明结论 */}
          {loadingWorkspace && !directorGraph ? (
            <div className="text-xs text-zinc-400 inline-flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
              正在读取当前作品上下文…
            </div>
          ) : latestAssistantMsg ? (
            <div className="rounded-lg bg-[#0B0D14] border border-zinc-800/80 px-4 py-3 space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="text-sm text-zinc-200 leading-relaxed">
                  <span className="text-amber-300 font-medium mr-1.5">AI 导演结论：</span>
                  {latestAssistantMsg.text}
                </div>
                <div className="flex items-center gap-2 shrink-0 text-xs">
                  {chatHistory.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setChatExpanded((v) => !v)}
                      className="text-zinc-400 hover:text-zinc-200 whitespace-nowrap"
                    >
                      {chatExpanded ? '收起记录' : `记录 (${chatHistory.length})`}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleClearChat()}
                    title="仅清空本作品对话"
                    className="text-zinc-500 hover:text-zinc-200 inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <RotateCcw className="w-3 h-3" />
                    清空
                  </button>
                </div>
              </div>
              {chatExpanded && chatHistory.length > 1 && (
                <div className="pt-2 border-t border-zinc-800/80 max-h-44 overflow-y-auto space-y-2 text-xs">
                  {chatHistory.slice(-8).map((m) => (
                    <div key={m.id} className="leading-relaxed">
                      <span className={m.role === 'user' ? 'text-amber-300 font-medium' : 'text-cyan-300 font-medium'}>
                        {m.role === 'user' ? '你：' : '导演：'}
                      </span>
                      <span className="text-zinc-300">{m.text}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}

          {/* 待确认修改草案 */}
          {activeProposal && (
            <div
              data-testid="director-proposal-diff-card"
              className="rounded-xl border border-cyan-500/40 bg-[#0A1019] p-5 space-y-4"
            >
              <div className="flex items-start justify-between gap-4 flex-wrap pb-4 border-b border-zinc-800/90">
                <div className="space-y-1.5 min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-xs text-cyan-300 font-medium">
                    <FileDiff className="w-4 h-4 shrink-0" />
                    <span>待确认修改预览</span>
                    <span className="text-zinc-500">·</span>
                    <span className="text-zinc-400 font-normal">确认前不会改动原作品</span>
                  </div>
                  <div className="text-base font-medium text-zinc-100 leading-snug">
                    {activeProposal.intentAnalysis.summary}
                  </div>
                </div>
                <div className="flex items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    disabled={Boolean(rejectingId) || Boolean(applyingId)}
                    onClick={() => void handleRejectProposal(activeProposal.proposalId)}
                    data-testid="btn-reject-proposal"
                    className="h-9 px-3.5 rounded-lg border border-zinc-700 hover:border-zinc-500 text-xs font-medium text-zinc-300 hover:text-white inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    <X className="w-3.5 h-3.5" />
                    取消修改
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(applyingId)}
                    onClick={() => void handleApplyProposal(activeProposal.proposalId)}
                    data-testid="btn-apply-proposal"
                    className="h-9 px-4 rounded-lg bg-cyan-400 hover:bg-cyan-300 disabled:opacity-50 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    {applyingId === activeProposal.proposalId ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Check className="w-3.5 h-3.5" />
                    )}
                    确认应用修改
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                <div className="space-y-1">
                  <div className="text-zinc-500">同步修改的对象</div>
                  <div className="text-zinc-100 leading-relaxed">
                    {[
                      ...activeProposal.impactPlan.affectedCharacterIds,
                      ...activeProposal.impactPlan.affectedSceneIds,
                    ].join('、') || '仅指定镜头'}
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="text-zinc-500">受影响镜头（{activeProposal.impactPlan.affectedClipIds.length} 段）</div>
                  <div className="text-amber-200 font-mono tabular-nums leading-relaxed">
                    {activeProposal.impactPlan.affectedClipIds.join('、') || '无'}
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="text-zinc-500">保持未动</div>
                  <div className="text-emerald-300 leading-relaxed">
                    {activeProposal.impactPlan.unaffectedEntities.join('、') || '其余内容保持原样'}
                  </div>
                </div>
              </div>

              <div className="pt-3 border-t border-zinc-800/80 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                  <div className="flex items-center gap-2 text-zinc-300">
                    {allAuditPassed ? (
                      <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                    )}
                    <span>
                      {allAuditPassed ? '保留约束校验通过' : '部分约束需人工复核'}
                      <span className="text-zinc-500 mx-1.5">·</span>
                      参考 {activeProposal.skillsUsed.length} 项导演技能
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAuditExpanded((v) => !v)}
                    className="text-zinc-400 hover:text-zinc-200 inline-flex items-center gap-1"
                  >
                    {auditExpanded ? '收起审计详情' : '查看审计与技能'}
                    {auditExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                </div>

                {auditExpanded && (
                  <div className="rounded-lg bg-[#0D131F] border border-zinc-800/80 p-3.5 space-y-2.5 text-xs">
                    {activeProposal.constraintAudit.length > 0 && (
                      <div className="space-y-1.5">
                        {activeProposal.constraintAudit.map((ck, i) => (
                          <div key={i} className="flex items-start gap-2">
                            {ck.passed ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                            ) : (
                              <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                            )}
                            <span className={ck.passed ? 'text-zinc-200' : 'text-rose-200'}>
                              <strong className="font-medium">{ck.constraint}：</strong>
                              {ck.detail}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                    {activeProposal.impactPlan.impactChain.length > 0 && (
                      <div className="text-zinc-400 pt-2 border-t border-zinc-800/70">
                        联动链路：{activeProposal.impactPlan.impactChain.join(' ｜ ')}
                      </div>
                    )}
                    <div className="text-zinc-400 pt-1">
                      本次参考技能：
                      {activeProposal.skillsUsed
                        .map((sk) => `${sk.name}（${sk.zone === 'default' ? '默认' : `自学习 v${sk.version || 1}`}）`)
                        .join(' · ') || '无'}
                    </div>
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-zinc-800/80 space-y-3">
                <div className="text-xs font-semibold text-zinc-200">
                  修改前后对比（{activeProposal.diffs.length} 处对象变更）
                </div>
                {activeProposal.diffs.length === 0 ? (
                  <div className="text-xs text-zinc-400">本次草案无字段差异。</div>
                ) : (
                  <div className="space-y-4 max-h-[460px] overflow-y-auto pr-1">
                    {activeProposal.diffs.map((ed) => (
                      <div
                        key={`${ed.entityType}_${ed.entityId}`}
                        className="space-y-2.5 pb-4 border-b border-zinc-800/70 last:border-b-0 last:pb-0"
                      >
                        <div className="text-sm font-medium text-amber-200">{ed.entityLabel}</div>
                        <div className="space-y-3">
                          {ed.fields.map((f) => (
                            <div key={f.field} className="space-y-1.5">
                              <div className="text-xs text-zinc-400 font-medium">{f.label}</div>
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[13px] leading-relaxed">
                                <div className="rounded-lg border border-rose-500/20 bg-rose-950/15 px-3 py-2.5 text-rose-100/85 whitespace-pre-wrap">
                                  <div className="text-xs text-rose-300/90 font-medium mb-1">修改前</div>
                                  {f.before}
                                </div>
                                <div className="rounded-lg border border-emerald-500/25 bg-emerald-950/15 px-3 py-2.5 text-emerald-50 whitespace-pre-wrap">
                                  <div className="text-xs text-emerald-300 font-medium mb-1">修改后</div>
                                  {f.after}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {activeProposal.intentAnalysis.unverifiedQuestions.length > 0 && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <strong>待确认：</strong>
                    {activeProposal.intentAnalysis.unverifiedQuestions.join('；')}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 页签 2：全局 AI 只读审片（绝不改正式提示词，绝不阻塞生成） */}
      {assistantTab === 'review' && (
        <div className="p-5 space-y-4" data-testid="global-review-panel">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="space-y-1 min-w-0 flex-1">
              <div className="text-sm font-medium text-zinc-100">
                全片一致性与逻辑审片（只读标记 · 尊重你的改编意图）
              </div>
              <p className="text-xs text-zinc-400 leading-relaxed">
                全局 AI 会通读原片理解、人物场景设定、你的明确改编要求与全部静/动态提示词，只在镜头上标记值得留意之处，绝不自动改写正式提示词，也不会阻止你生成参考图或视频。
              </p>
            </div>
            <button
              type="button"
              disabled={runningGlobalReview || !onRunGlobalReview}
              onClick={() => onRunGlobalReview && void onRunGlobalReview()}
              data-testid="btn-run-global-review"
              className="h-9 px-4 rounded-lg bg-cyan-400 hover:bg-cyan-300 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap transition-colors"
            >
              {runningGlobalReview ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Eye className="w-3.5 h-3.5" />}
              {runningGlobalReview ? '正在全片审片…' : globalReview ? '重新检查最新提示词' : '开始全局审片'}
            </button>
          </div>

          {!globalReview ? (
            <div className="rounded-lg border border-zinc-800/80 bg-[#0B0D14] px-4 py-4 text-xs text-zinc-400 leading-relaxed">
              尚未执行全局审片。点击右上角「开始全局审片」，AI 会从剧情因果、高潮反转、人物动机、情绪过渡、相邻镜头衔接、静态首帧与动态视频匹配度等 11 个维度进行只读审查，并在下方对应镜头卡片上显示醒目问题标记。
            </div>
          ) : (
            <div className="space-y-3.5">
              {/* 过期提醒条 */}
              {globalReview.isStale && (
                <div
                  data-testid="global-review-stale-banner"
                  className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 flex items-center justify-between gap-3 flex-wrap text-xs"
                >
                  <div className="flex items-center gap-2 text-amber-200">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>{globalReview.staleReason || '部分镜头提示词在审片后已更新，当前标记可能过期。'}</span>
                  </div>
                  <button
                    type="button"
                    disabled={runningGlobalReview || !onRunGlobalReview}
                    onClick={() => onRunGlobalReview && void onRunGlobalReview()}
                    className="h-7 px-3 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold whitespace-nowrap"
                  >
                    立即重新检查
                  </button>
                </div>
              )}

              {/* 默认简洁审片摘要（少字、清晰、可执行） */}
              <div className="rounded-lg border border-zinc-800/90 bg-[#0B0D14] p-4 space-y-3">
                <div className="text-sm text-zinc-100 leading-relaxed">
                  {globalReview.overallAssessment}
                </div>

                {/* 问题数量与重点镜头（干净无框分隔，拒绝 pill 堆砌） */}
                <div className="flex items-center flex-wrap gap-x-3 gap-y-1.5 text-xs text-zinc-300 tabular-nums pt-2 border-t border-zinc-800/70">
                  <span>
                    待处理 <strong className="text-zinc-100">{openIssues.length}</strong> 项
                    <span className="text-zinc-500">（共 {globalReview.issues.length} 项）</span>
                  </span>
                  <span aria-hidden="true" className="text-zinc-700">·</span>
                  <span className="inline-flex items-center gap-1.5 text-rose-300">
                    <span className="w-2 h-2 rounded-full bg-rose-400" />
                    明显冲突 {redCount}
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-orange-300">
                    <span className="w-2 h-2 rounded-full bg-orange-400" />
                    连续性风险 {orangeCount}
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-amber-200">
                    <span className="w-2 h-2 rounded-full bg-amber-300" />
                    值得留意 {yellowCount}
                  </span>
                  <span aria-hidden="true" className="text-zinc-700">·</span>
                  <span className="text-zinc-500 font-mono">基线 v{globalReview.reviewedVersionNumber}</span>
                </div>

                {globalReview.focusClipIds.length > 0 && (
                  <div className="flex items-center gap-2 flex-wrap text-xs">
                    <span className="text-zinc-500">重点关注镜头：</span>
                    {globalReview.focusClipIds.map((cid) => (
                      <button
                        key={cid}
                        type="button"
                        onClick={() => onJumpToShot?.(cid)}
                        className="font-mono text-amber-300 hover:text-amber-200 underline decoration-amber-400/50 underline-offset-4"
                      >
                        {cid}
                      </button>
                    ))}
                  </div>
                )}

                {globalReview.topSuggestions.length > 0 && (
                  <div className="space-y-1 pt-2 border-t border-zinc-800/70 text-xs text-zinc-300">
                    <div className="text-zinc-500">优先建议：</div>
                    <ol className="list-decimal list-inside space-y-1 leading-relaxed">
                      {globalReview.topSuggestions.slice(0, 3).map((sug, i) => (
                        <li key={i}>{sug}</li>
                      ))}
                    </ol>
                  </div>
                )}
              </div>

              {/* 可展开：用户改编意图识别 + 完整问题清单 */}
              <div className="flex items-center gap-4 flex-wrap text-xs">
                <button
                  type="button"
                  onClick={() => setIssuesExpanded((v) => !v)}
                  data-testid="btn-toggle-review-issues"
                  className="text-cyan-300 hover:text-cyan-200 inline-flex items-center gap-1 font-medium"
                >
                  {issuesExpanded ? '收起问题清单' : `展开全部问题清单（${globalReview.issues.length}）`}
                  {issuesExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={() => setIntentExpanded((v) => !v)}
                  className="text-zinc-400 hover:text-zinc-200 inline-flex items-center gap-1"
                >
                  {intentExpanded ? '收起改编意图核对' : '查看 AI 识别的用户改编意图'}
                  {intentExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>
              </div>

              {intentExpanded && (
                <div className="rounded-lg border border-zinc-800 bg-[#0D1018] p-3.5 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="space-y-1">
                    <div className="text-emerald-300 font-medium">已尊重的用户明确改编（不判错）</div>
                    {globalReview.intentAwareness.explicitUserChanges.length > 0 ? (
                      <ul className="space-y-1 text-zinc-300 leading-relaxed">
                        {globalReview.intentAwareness.explicitUserChanges.map((x, i) => (
                          <li key={i}>· {x}</li>
                        ))}
                      </ul>
                    ) : (
                      <div className="text-zinc-500">当前版本无额外用户定向改编记录</div>
                    )}
                  </div>
                  <div className="space-y-1">
                    <div className="text-zinc-300 font-medium">应保持不变的原片要素</div>
                    {globalReview.intentAwareness.explicitUserPreservations.length > 0 ? (
                      <ul className="space-y-1 text-zinc-400 leading-relaxed">
                        {globalReview.intentAwareness.explicitUserPreservations.map((x, i) => (
                          <li key={i}>· {x}</li>
                        ))}
                      </ul>
                    ) : (
                      <div className="text-zinc-500">按原片核心叙事与人物设定核查</div>
                    )}
                  </div>
                </div>
              )}

              {issuesExpanded && (
                <div className="space-y-2.5 max-h-[360px] overflow-y-auto pr-1">
                  {globalReview.issues.length === 0 ? (
                    <div className="text-xs text-emerald-300">未发现明显风险，当前各镜头衔接与提示词状态良好。</div>
                  ) : (
                    globalReview.issues.map((iss) => {
                      const sev = SEVERITY_META[iss.severity] || SEVERITY_META.yellow;
                      const isOpen = expandedIssueId === iss.issueId;
                      return (
                        <div
                          key={iss.issueId}
                          className={`rounded-lg border p-3 text-xs space-y-2 ${
                            iss.status === 'open' ? sev.borderClass : 'border-zinc-800 bg-[#0D0F17] opacity-70'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <button
                              type="button"
                              onClick={() => setExpandedIssueId((cur) => (cur === iss.issueId ? '' : iss.issueId))}
                              className="text-left min-w-0 flex-1 space-y-0.5"
                            >
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className={`w-2 h-2 rounded-full shrink-0 ${sev.dotClass}`} />
                                <span className={`font-medium ${sev.textClass}`}>{sev.label}</span>
                                <span className="font-mono text-zinc-200">{iss.clipId}</span>
                                <span className="text-zinc-500">· {iss.dimension}</span>
                                {iss.isStale && <span className="text-amber-300">· 已过期</span>}
                                {iss.status !== 'open' && (
                                  <span className="text-zinc-400">
                                    · {iss.status === 'resolved' ? '已处理' : '已忽略'}
                                  </span>
                                )}
                              </div>
                              <div className="text-zinc-200 leading-relaxed">{iss.description}</div>
                            </button>
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() =>
                                  onJumpToShot?.(
                                    iss.clipId,
                                    iss.promptTarget === 'image' ? 'image' : 'video',
                                  )
                                }
                                className="text-amber-300 hover:text-amber-200 whitespace-nowrap"
                              >
                                定位镜头 →
                              </button>
                            </div>
                          </div>

                          {isOpen && (
                            <div className="pt-2 border-t border-zinc-800/80 space-y-1.5 text-zinc-300 leading-relaxed">
                              <div>
                                <span className="text-zinc-500">问题位置：</span>
                                {iss.locationLabel}
                              </div>
                              <div>
                                <span className="text-zinc-500">AI 依据：</span>
                                {iss.evidence}
                              </div>
                              <div>
                                <span className="text-zinc-500">可能影响：</span>
                                {iss.impact}
                              </div>
                              <div>
                                <span className="text-zinc-500">建议方向：</span>
                                {iss.suggestion}
                              </div>
                              <div className="flex items-center justify-between gap-2 pt-1.5 flex-wrap">
                                <span className="text-zinc-500">
                                  置信度：{iss.confidence} ({Math.round(iss.confidenceScore > 1 ? iss.confidenceScore : (iss.confidenceScore || 0.7) * 100)}%) · 仅为提醒，不阻止生成
                                </span>
                                <div className="flex items-center gap-2">
                                  {iss.status !== 'resolved' && (
                                    <button
                                      type="button"
                                      disabled={updatingIssueId === iss.issueId}
                                      onClick={() => void handleIssueStatusClick(iss.issueId, 'resolved')}
                                      className="h-7 px-2.5 rounded border border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/15"
                                    >
                                      标记已处理
                                    </button>
                                  )}
                                  {iss.status !== 'ignored' && (
                                    <button
                                      type="button"
                                      disabled={updatingIssueId === iss.issueId}
                                      onClick={() => void handleIssueStatusClick(iss.issueId, 'ignored')}
                                      className="h-7 px-2.5 rounded border border-zinc-700 text-zinc-300 hover:text-white"
                                    >
                                      忽略
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 页签 3：抖音同类作品研究（严禁编造，严格数据隔离） */}
      {assistantTab === 'similar' && (
        <div className="p-5 space-y-4" data-testid="similar-works-panel">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="space-y-1 min-w-0 flex-1">
              <div className="text-sm font-medium text-zinc-100">
                抖音同类作品结构研究（真实链接核验 · 严格数据隔离）
              </div>
              <p className="text-xs text-zinc-400 leading-relaxed">
                基于当前作品真实分析提取题材与情绪钩子，尝试免费公开检索或解析你粘贴的 1–3 条真实抖音同类作品链接，对照开场、高潮与结尾节奏。绝不编造未核验作品，研究记录独立存放，不修改当前作品。
              </p>
            </div>
            <button
              type="button"
              disabled={runningSimilar}
              onClick={() => void handleRunSimilarResearch()}
              data-testid="btn-run-similar-works"
              className="h-9 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap transition-colors"
            >
              {runningSimilar ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Compass className="w-3.5 h-3.5" />}
              {runningSimilar ? '研究中…' : similarReport ? '重新研究' : '开始同类研究'}
            </button>
          </div>

          <textarea
            rows={2}
            value={similarUrlsDraft}
            onChange={(e) => setSimilarUrlsDraft(e.target.value)}
            data-testid="similar-works-urls-input"
            placeholder="可选：粘贴 1–3 条真实抖音公开作品链接（每行一条），将由本地解析引擎真实核验并与当前作品对照；留空则仅执行免费公开检索。"
            className="w-full rounded-lg px-3.5 py-2 text-xs leading-relaxed spotlight-input resize-none"
          />

          {similarReport && (
            <div className="space-y-3.5 text-xs">
              {/* 题材画像 */}
              <div className="rounded-lg border border-zinc-800 bg-[#0B0D14] p-3.5 space-y-2">
                <div className="flex items-center gap-2 flex-wrap text-zinc-200">
                  <span className="font-medium text-emerald-300">{similarReport.profile.genre}</span>
                  <span className="text-zinc-600">·</span>
                  <span>{similarReport.profile.storyType}</span>
                  <span className="text-zinc-600">·</span>
                  <span className="text-zinc-400">受众：{similarReport.profile.targetAudience}</span>
                </div>
                <div className="text-zinc-300 leading-relaxed">
                  <span className="text-zinc-500">核心冲突与情绪钩子：</span>
                  {similarReport.profile.coreConflict}
                  {similarReport.profile.emotionalHooks.length > 0
                    ? `（${similarReport.profile.emotionalHooks.join(' / ')}）`
                    : ''}
                </div>
              </div>

              {/* 公开检索真实状态（如 BLOCKED 明确呈现原因） */}
              <div
                data-testid="similar-auto-discovery-status"
                className={`rounded-lg border px-3.5 py-2.5 leading-relaxed ${
                  similarReport.autoDiscovery.status === 'blocked'
                    ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                    : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                }`}
              >
                <span className="font-semibold">
                  免费公开自动发现：{similarReport.autoDiscovery.status.toUpperCase()}
                </span>
                {' — '}
                {similarReport.autoDiscovery.blockedReason || similarReport.autoDiscovery.note}
              </div>

              {/* 真实核验的参考作品对照 */}
              {similarReport.references.length > 0 && (
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => setSimilarRefsExpanded((v) => !v)}
                    className="text-zinc-300 hover:text-zinc-100 font-medium inline-flex items-center gap-1"
                  >
                    已核验参考作品（{similarReport.references.length} 条）
                    {similarRefsExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                  {similarRefsExpanded && (
                    <div className="space-y-2.5">
                      {similarReport.references.map((ref, idx) => (
                        <div
                          key={`${ref.sourceUrl}_${idx}`}
                          className="rounded-lg border border-zinc-800 bg-[#0D1018] p-3.5 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="font-medium text-zinc-100">
                              {ref.title || ref.sourceUrl}
                              {ref.author ? <span className="text-zinc-400 font-normal"> · {ref.author}</span> : null}
                            </span>
                            <span className="font-mono text-[11px] text-zinc-400">
                              {ref.platformLabel} · 依据：{ref.analysisBasis}
                            </span>
                          </div>
                          {ref.contrastWithCurrentWork && (
                            <div className="text-zinc-200 leading-relaxed">{ref.contrastWithCurrentWork}</div>
                          )}
                          {ref.structuralBreakdown && (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1.5 border-t border-zinc-800/70 text-zinc-300">
                              <div>
                                <span className="text-zinc-500">开场钩子：</span>
                                {ref.structuralBreakdown.openingHook}
                              </div>
                              <div>
                                <span className="text-zinc-500">高潮与反转：</span>
                                {ref.structuralBreakdown.climaxAndTwist}
                              </div>
                            </div>
                          )}
                          {ref.missingDataNotes.length > 0 && (
                            <div className="text-amber-300/90">
                              缺失信息说明：{ref.missingDataNotes.join('；')}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* 总结与创作建议 */}
              <div className="rounded-lg border border-zinc-800 bg-[#0B0D14] p-3.5 space-y-2">
                <div className="text-zinc-200 leading-relaxed">{similarReport.overallComparisonSummary}</div>
                {similarReport.actionableSuggestionsForCurrentWork.length > 0 && (
                  <ul className="space-y-1 text-zinc-300 leading-relaxed pt-1 border-t border-zinc-800/70">
                    {similarReport.actionableSuggestionsForCurrentWork.map((s, i) => (
                      <li key={i}>· {s}</li>
                    ))}
                  </ul>
                )}
                <div className="text-[11px] text-zinc-500 pt-1">{similarReport.isolationNotice}</div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 可展开区：原作品结构化理解（默认收起） */}
      {directorGraph && graphExpanded && (
        <div className="p-5 bg-[#0D0F18] space-y-4" data-testid="director-graph-details">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1 p-1 rounded-lg bg-[#141724] text-xs">
              <button
                type="button"
                onClick={() => setGraphSubTab('characters')}
                className={`px-3 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5 transition-colors ${
                  graphSubTab === 'characters' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <User className="w-3.5 h-3.5" />
                人物 ({directorGraph.characters.length})
              </button>
              <button
                type="button"
                onClick={() => setGraphSubTab('scenes')}
                className={`px-3 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5 transition-colors ${
                  graphSubTab === 'scenes' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <MapPin className="w-3.5 h-3.5" />
                场景 ({directorGraph.scenes.length})
              </button>
              <button
                type="button"
                onClick={() => setGraphSubTab('story')}
                className={`px-3 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5 transition-colors ${
                  graphSubTab === 'story' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <GitBranch className="w-3.5 h-3.5" />
                故事脉络
              </button>
            </div>
            <button
              type="button"
              onClick={() => setGraphExpanded(false)}
              className="text-xs text-zinc-400 hover:text-zinc-200"
            >
              收起
            </button>
          </div>

          {graphSubTab === 'characters' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {directorGraph.characters.map((ch) => (
                <div
                  key={ch.characterId}
                  className="rounded-lg border border-zinc-800/90 bg-[#11131C] p-4 space-y-2.5 text-[13px]"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <div className="font-semibold text-zinc-100">
                      {ch.name} <span className="text-zinc-400 font-normal text-xs">· {ch.role}</span>
                    </div>
                    <span className="text-xs font-mono text-zinc-500">
                      出场 {ch.appearingClipIds.join('、') || '无'}
                    </span>
                  </div>
                  <div className="space-y-1 text-zinc-300 leading-relaxed">
                    <div>
                      <span className="text-zinc-500">形象：</span>
                      {ch.ageFeel} · {ch.appearance} · {ch.hairstyle}
                    </div>
                    <div>
                      <span className="text-zinc-500">服装：</span>
                      {ch.costume}
                    </div>
                  </div>
                  {ch.referenceImagePrompt && (
                    <div className="pt-2 border-t border-zinc-800/80 space-y-1">
                      <div className="flex items-center justify-between text-xs text-zinc-400">
                        <span>角色定妆参考图提示词</span>
                        <button
                          type="button"
                          onClick={() => void copyText(`ref_${ch.characterId}`, ch.referenceImagePrompt)}
                          className="inline-flex items-center gap-1 text-amber-300 hover:text-amber-200"
                        >
                          {copiedId === `ref_${ch.characterId}` ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          复制
                        </button>
                      </div>
                      <div className="text-xs text-zinc-300 leading-relaxed">{ch.referenceImagePrompt}</div>
                    </div>
                  )}
                  {ch.unverifiedFields.length > 0 && (
                    <div className="text-xs text-amber-300/90">待确认：{ch.unverifiedFields.join('；')}</div>
                  )}
                </div>
              ))}
            </div>
          )}

          {graphSubTab === 'scenes' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {directorGraph.scenes.map((sc) => (
                <div
                  key={sc.sceneId}
                  className="rounded-lg border border-zinc-800/90 bg-[#11131C] p-4 space-y-2 text-[13px] text-zinc-300"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-semibold text-zinc-100">{sc.name}</span>
                    <span className="text-xs font-mono text-zinc-500">{sc.appearingClipIds.join('、')}</span>
                  </div>
                  <div className="leading-relaxed">
                    <span className="text-zinc-500">环境：</span>
                    {sc.timeAndEnvironment}
                  </div>
                  <div className="leading-relaxed">
                    <span className="text-zinc-500">布局与站位：</span>
                    {sc.spatialLayout}（{sc.characterPositions}）
                  </div>
                  {sc.keyProps.length > 0 && (
                    <div>
                      <span className="text-zinc-500">关键道具：</span>
                      {sc.keyProps.join('、')}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {graphSubTab === 'story' && (
            <div className="space-y-3 text-[13px] text-zinc-300 leading-relaxed">
              <div className="text-zinc-100">{directorGraph.story.premise}</div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-zinc-800/80">
                <div>
                  <span className="text-zinc-500">起因：</span>
                  {directorGraph.story.cause}
                </div>
                <div>
                  <span className="text-zinc-500">发展：</span>
                  {directorGraph.story.development}
                </div>
                <div>
                  <span className="text-zinc-500">冲突：</span>
                  {directorGraph.story.conflict}
                </div>
                <div>
                  <span className="text-zinc-500">结果：</span>
                  {directorGraph.story.result}
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-zinc-800/80">
                <div>
                  <span className="text-zinc-500">开头吸引点：</span>
                  {directorGraph.story.openingHookReason}
                </div>
                <div>
                  <span className="text-zinc-500">结尾留存点：</span>
                  {directorGraph.story.endingRetentionReason}
                </div>
              </div>
              {directorGraph.story.unverifiedItems.length > 0 && (
                <div className="text-xs text-amber-300/90 pt-1">
                  原视频未呈现（待确认）：{directorGraph.story.unverifiedItems.join('；')}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 底部极简技能状态条 */}
      {skillOverview && (
        <div className="px-5 py-3 bg-[#0D0F18]/70 space-y-3">
          <div className="flex items-center justify-between gap-3 flex-wrap text-xs text-zinc-400">
            <div className="flex items-center gap-2 flex-wrap tabular-nums">
              <BookOpen className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
              <span>导演技能库</span>
              <span aria-hidden="true" className="text-zinc-600">·</span>
              <span>默认 {skillOverview.defaultSkillsCount} 项（只读）</span>
              <span aria-hidden="true" className="text-zinc-600">·</span>
              <span className="text-zinc-300">
                已学习 {skillOverview.learnedSkillsCount} 项（启用 {skillOverview.activeLearnedSkillsCount}）
              </span>
              {skillOverview.taskStats.running > 0 && (
                <>
                  <span aria-hidden="true" className="text-zinc-600">·</span>
                  <span className="inline-flex items-center gap-1 text-amber-300">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    后台学习中
                  </span>
                </>
              )}
              {skillOverview.taskStats.failed > 0 && (
                <>
                  <span aria-hidden="true" className="text-zinc-600">·</span>
                  <span className="text-rose-300">{skillOverview.taskStats.failed} 项待重试</span>
                </>
              )}
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <button
                type="button"
                disabled={triggeringLearn}
                onClick={() => void handleTriggerLearn()}
                className="text-zinc-400 hover:text-amber-300 inline-flex items-center gap-1 transition-colors"
              >
                {triggeringLearn ? <Loader2 className="w-3 h-3 animate-spin" /> : null}
                提炼本作品方法
              </button>
              <button
                type="button"
                onClick={() => setSkillsExpanded((v) => !v)}
                className="text-zinc-400 hover:text-zinc-200 inline-flex items-center gap-1 transition-colors"
              >
                {skillsExpanded ? '收起' : '管理技能'}
                {skillsExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          {skillsExpanded && (
            <div className="pt-3 border-t border-zinc-800/80 grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
              <div className="space-y-2">
                <div className="font-medium text-zinc-300">已学习方法（独立保存，不改默认技能）</div>
                {skillOverview.learnedSkills.length === 0 ? (
                  <div className="text-zinc-500">暂无已学习技能；完成新作品反推后会在后台自动提炼。</div>
                ) : (
                  <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                    {skillOverview.learnedSkills.slice(0, 8).map((sk) => (
                      <div
                        key={sk.skillId}
                        className="rounded-lg border border-zinc-800 bg-[#11131C] p-3 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="font-medium text-zinc-100 truncate">
                            {sk.name}{' '}
                            <span className="text-zinc-500 font-normal">
                              v{sk.currentVersion} · {sk.category}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            {sk.versions.length > 1 && (
                              <button
                                type="button"
                                onClick={() => void handleRollbackSkill(sk.skillId, 1)}
                                className="text-zinc-400 hover:text-amber-300"
                              >
                                回退v1
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleToggleSkillStatus(sk.skillId, sk.status)}
                              className={sk.status === 'active' ? 'text-emerald-300' : 'text-zinc-500'}
                            >
                              {sk.status === 'active' ? '已启用' : '已停用'}
                            </button>
                          </div>
                        </div>
                        <div className="text-zinc-400 line-clamp-2 leading-relaxed">{sk.summary}</div>
                        <div className="text-zinc-500">
                          来源：{sk.sources.map((s) => s.itemTitle).join('、')} · 调用 {sk.usageCount} 次
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <div className="font-medium text-zinc-300">后台学习任务</div>
                {skillOverview.recentTasks.length === 0 ? (
                  <div className="text-zinc-500">暂无任务记录。</div>
                ) : (
                  <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                    {skillOverview.recentTasks.slice(0, 6).map((t) => (
                      <div
                        key={t.taskId}
                        className="rounded-lg border border-zinc-800 bg-[#11131C] p-3 flex items-start justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="text-zinc-200 truncate">
                            {t.itemTitle}{' '}
                            <span
                              className={
                                t.status === 'completed'
                                  ? 'text-emerald-300'
                                  : t.status === 'failed'
                                    ? 'text-rose-300'
                                    : 'text-amber-300'
                              }
                            >
                              · {t.status}
                            </span>
                          </div>
                          <div className="text-zinc-400 line-clamp-2">
                            {t.error ? `失败原因：${t.error}` : t.resultSummary}
                          </div>
                        </div>
                        {t.status === 'failed' && (
                          <button
                            type="button"
                            disabled={retryingTaskId === t.taskId}
                            onClick={() => void handleRetryTask(t.taskId)}
                            className="px-2.5 py-1 rounded border border-amber-400/40 text-amber-200 hover:bg-amber-500/15 shrink-0"
                          >
                            {retryingTaskId === t.taskId ? '重试中…' : '重试'}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
