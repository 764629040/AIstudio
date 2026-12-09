import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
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
  apiGetSkillLearningOverview,
  apiProposeDirectorAdaptation,
  apiRejectDirectorProposal,
  apiRetrySkillLearningTask,
  apiRollbackLearnedSkill,
  apiSetLearnedSkillStatus,
  apiTriggerSkillLearning,
  type DirectorWorkspaceStateView,
  type ReverseAdaptationProposalView,
  type ReverseLabItemView,
  type SkillLearningOverviewView,
} from '../api';

interface ReverseDirectorPanelProps {
  activeItem: ReverseLabItemView;
  onItemUpdated: (item: ReverseLabItemView) => void;
  onNotify: (msg: string) => void;
}

const QUICK_PROMPTS = [
  '把男主改成四十岁的中年男人，穿现代工装，其他剧情、女主、场景和对白都保持不变。',
  '只把结尾改得更有悬念和余韵，人物、前面镜头和对白保持不变。',
  '保留故事、人物和对白，只增强开场第一个镜头的视觉吸引力。',
];

export default function ReverseDirectorPanel({
  activeItem,
  onItemUpdated,
  onNotify,
}: ReverseDirectorPanelProps) {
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
    setUserInput('');
    setGraphExpanded(false);
    setAuditExpanded(false);
    setChatExpanded(false);
    void loadWorkspace(activeItem.id);
    void loadSkillOverview();
  }, [activeItem.id, loadWorkspace, loadSkillOverview]);

  const directorGraph = workspace?.directorGraph || activeItem.directorGraph || null;
  const pendingProposals = workspace?.pendingProposals || [];
  const activeProposal: ReverseAdaptationProposalView | null = pendingProposals[0] || null;
  const chatHistory = workspace?.workspaceContext?.chatHistory || [];
  const latestAssistantMsg = [...chatHistory].reverse().find((m) => m.role === 'assistant') || null;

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
      {/* 主区：AI 改编导演输入与精准修改 */}
      <div className="p-5 space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5 flex-wrap">
              <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
              <h3 className="text-base font-semibold text-zinc-100">AI 改编导演</h3>
              <span
                data-testid="isolated-context-badge"
                className="text-xs text-zinc-500 font-mono tabular-nums"
              >
                独立上下文 · v{activeItem.currentVersionNumber || 1}
              </span>
            </div>
            <p className="text-xs text-zinc-400">
              直接用大白话说想改什么，系统只改受影响的人物与镜头，先对比差异再确认保存。
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={extractingGraph}
              onClick={() => void handleExtractGraph()}
              data-testid="btn-extract-director-graph"
              className="h-9 px-3 rounded-lg border border-zinc-700/80 hover:border-amber-400/50 text-xs text-zinc-200 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              {extractingGraph ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5 text-zinc-400" />}
              {directorGraph ? '刷新作品理解' : '建立作品理解'}
            </button>
            {directorGraph && (
              <button
                type="button"
                onClick={() => setGraphExpanded((v) => !v)}
                data-testid="btn-toggle-director-graph"
                className="h-9 px-3 rounded-lg border border-zinc-800 hover:border-zinc-600 text-xs text-zinc-300 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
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

          {/* 快捷示例（精简为清晰可点击提示） */}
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

        {/* AI 导演最近一条简明结论（完整记录默认折叠） */}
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

        {/* 待确认修改草案：先看结论与影响范围 → 清晰红绿 Diff → 明确确认/取消 */}
        {activeProposal && (
          <div
            data-testid="director-proposal-diff-card"
            className="rounded-xl border border-cyan-500/40 bg-[#0A1019] p-5 space-y-4"
          >
            {/* 头部：一眼看懂改什么 + 清晰操作按钮 */}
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

            {/* 简明影响范围摘要（3 列干净文本，无嵌套小卡片） */}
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

            {/* 约束校验与调用技能（默认折叠成一行，点击展开专业详情） */}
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

            {/* 字段级 Before / After Diff（舒适字号 + 清晰左右对比） */}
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

      {/* 可展开区：原作品结构化理解（默认收起，避免与作品首页重复堆字） */}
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

      {/* 底部极简技能状态条（低调沉底，不抢主操作焦点，按需展开管理） */}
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
