import { useEffect, useState, useCallback } from 'react';
import {
  FolderPlus,
  CheckCircle2,
  XCircle,
  Share2,
  Send,
  Eye,
  ShieldAlert,
  Copy,
  Check,
  X,
  FileSearch,
  Bot,
  Loader2,
  Download,
  Trash2,
  FolderInput,
  Link2,
  PanelLeft,
  PanelRight,
  ChevronDown,
  ChevronUp,
  Laptop,
  AlertTriangle,
  HelpCircle,
  Info,
  MoreHorizontal,
  RotateCcw,
  ArrowLeft,
  ArrowRight,
  Sparkles,
  Zap,
} from 'lucide-react';
import {
  apiAiFixLint,
  apiDeleteProject,
  apiGet,
  apiPost,
  apiReclassifyFile,
  apiUpload,
  exportProjectUrl,
  mediaUrl,
  subscribeEvents,
  type FolderImportResponse,
  type ReclassifyPayload,
} from './api.ts';
import { recordAiEdit } from './utils/aiEditTracker.ts';
import CanvasBoard from './components/CanvasBoard.tsx';
import InfoHint from './components/InfoHint.tsx';
import ProjectProgressBoard from './components/ProjectProgressBoard.tsx';
import FolderImportModal, { type CreateProjectPayload } from './components/FolderImportModal.tsx';
import AssetReclassifyModal from './components/AssetReclassifyModal.tsx';
import MarkdownRenderer from './components/MarkdownRenderer.tsx';
import S6ShotKeyframesBoard from './components/S6ShotKeyframesBoard.tsx';
import { DocWorkspace, StoryboardCsvView, VideoGalleryView } from './components/StepWorkspaces.tsx';
import { LedgerView, AuditView, SettingsConnectModal, AiChannelConfigModal } from './components/LedgerAndMcpViews.tsx';
import SkillEvolutionView from './components/SkillEvolutionView.tsx';
import ReverseLabView from './components/ReverseLabView.tsx';
import GuidedDirectorView from './components/GuidedDirectorView.tsx';
import L2StoryView from './components/L2StoryView.tsx';
import AssetTaskQueuePanel from './components/AssetTaskQueuePanel.tsx';
import StageAdvisorDrawer from './components/StageAdvisorDrawer.tsx';
import SelectionAiToolbar from './components/SelectionAiToolbar.tsx';
import type {
  AiChannelConfigView,
  AssetLinkageItem,
  ProjectDetail,
  ProjectSummary,
  S7Protocol,
  StepStatus4,
  SystemInfo,
} from './types.ts';

type TopTab = 'workbench' | 'ledger' | 'audit' | 'evolution' | 'reverse' | 'guided';

interface PreviewFileState {
  rel: string;
  title: string;
  kind: 'text' | 'markdown' | 'image' | 'video' | 'audio' | 'other';
  content?: string;
  loading?: boolean;
  error?: string;
}

const ACTION_LABEL: Record<string, string> = {
  reject_and_revise: '修改意见',
  request_generate: '生成请求',
  sync_asset_linkage: '素材同步',
  integrate_recorded: '资料整理',
  approve_step: '步骤完成',
  revert_step: '打回重做',
  waive_step: '跳过检查',
  import_recorded: '导入留档',
};

const CORE_S1_FIELD_SET = new Set(['暂定片名', '组合逻辑（一句）', '集数 × 单集时长', '画幅 / 平台']);

export default function App() {
  const params = new URLSearchParams(window.location.search);
  const initialViewer = params.get('mode') === 'viewer';
  const urlProject = params.get('project') || '';
  // 内部诊断开关：仅显式带 ?debug_l2=1 时挂载 L2 诊断页；普通用户导航/菜单/业务流程均无入口，默认不渲染。
  const debugL2 = params.get('debug_l2') === '1';
  const savedProject = (() => {
    try {
      return localStorage.getItem('aistudio_active_project_v1') || '';
    } catch {
      return '';
    }
  })();

  const [viewerMode, setViewerMode] = useState(initialViewer);
  const [topTab, setTopTab] = useState<TopTab>(initialViewer ? 'workbench' : 'guided');
  const [sys, setSys] = useState<SystemInfo | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProject, setActiveProject] = useState(urlProject || savedProject);
  const [projData, setProjData] = useState<ProjectDetail | null>(null);
  const [activeStep, setActiveStep] = useState(initialViewer ? 'S8' : 'S1');
  const [activeEpisode, setActiveEpisode] = useState<string>('ALL');
  const [inboxFilter, setInboxFilter] = useState<'all' | 'pending' | 'recorded'>('all');

  const [showNewModal, setShowNewModal] = useState(false);
  const [appendImportMode, setAppendImportMode] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [aiChannelOpen, setAiChannelOpen] = useState(false);
  const [aiChannelOverride, setAiChannelOverride] = useState<AiChannelConfigView | undefined>(undefined);
  const activeAiChannel = aiChannelOverride || sys?.aiChannel;
  const [previewFile, setPreviewFile] = useState<PreviewFileState | null>(null);
  const [mountTarget, setMountTarget] = useState<{ rel: string; taskId: string } | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deletingProject, setDeletingProject] = useState(false);

  const [navMenuOpen, setNavMenuOpen] = useState(false);
  const [stepsDrawerOpen, setStepsDrawerOpen] = useState(false);
  const [inboxDrawerOpen, setInboxDrawerOpen] = useState(false);
  const [goalHoverOpen, setGoalHoverOpen] = useState(false);
  const [goalPinnedOpen, setGoalPinnedOpen] = useState(false);
  const [completedInfoOpen, setCompletedInfoOpen] = useState(false);
  const [revertingStep, setRevertingStep] = useState(false);
  const [revertModalOpen, setRevertModalOpen] = useState(false);
  const [revertNote, setRevertNote] = useState('');

  // 通过本步二次确认弹窗 & 跳过检查弹窗
  const [approveConfirmOpen, setApproveConfirmOpen] = useState(false);
  const [approvingStep, setApprovingStep] = useState(false);
  const [waiveModal, setWaiveModal] = useState(false);
  const [waiveForm, setWaiveForm] = useState({ reason: '', risk: '', fixBy: '下个版本补齐' });

  // S1 缺项点击跳转定位、折叠态警告控制 & 报错详情折叠
  const [focusFieldKey, setFocusFieldKey] = useState<string | null>(null);
  const [focusFieldNonce, setFocusFieldNonce] = useState(0);
  const [s1ExtrasExpanded, setS1ExtrasExpanded] = useState(false);
  const [showIssueTechDetails, setShowIssueTechDetails] = useState(false);
  const [aiFixingLint, setAiFixingLint] = useState(false);

  async function handleAiFixCurrentStepLint() {
    if (!activeProject || aiFixingLint) return;
    setAiFixingLint(true);
    try {
      const res = await apiAiFixLint(activeProject, { stepId: activeStep });
      for (const f of res.fixedFiles || []) {
        recordAiEdit(activeProject, f.rel, {
          before: f.before,
          after: f.after,
          stepId: activeStep,
          source: `${activeStep} 在线 AI 质检修复`,
        });
      }
      await loadProject(activeProject);
      if (res.remainingCount === 0) {
        notify(`在线 AI 已修复全部 ${res.fixedCount} 项质检问题（修改处已高亮标注）`);
      } else {
        notify(`在线 AI 已修复 ${res.fixedCount} 项，仍有 ${res.remainingCount} 项需进一步调整`);
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : '在线 AI 自动修复失败，请检查 AI 调试通道');
    } finally {
      setAiFixingLint(false);
    }
  }

  const [copiedShare, setCopiedShare] = useState(false);
  const [toast, setToast] = useState('');

  const notify = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  const loadMeta = useCallback(async () => {
    const [s, p] = await Promise.all([
      apiGet<SystemInfo>('/api/system'),
      apiGet<{ projects: ProjectSummary[] }>('/api/projects'),
    ]);
    setSys(s);
    setProjects(p.projects || []);
    setActiveProject((prev) => prev || p.projects?.[0]?.name || '');
  }, []);

  const loadProject = useCallback(async (name: string) => {
    if (!name) return;
    const d = await apiGet<ProjectDetail>(`/api/projects/${encodeURIComponent(name)}/state`);
    setProjData(d);
  }, []);

  useEffect(() => {
    loadMeta().catch(() => {});
  }, [loadMeta]);

  useEffect(() => {
    setActiveEpisode('ALL');
    setShowIssueTechDetails(false);
    setS1ExtrasExpanded(false);
    if (activeProject) {
      try {
        localStorage.setItem('aistudio_active_project_v1', activeProject);
      } catch {
        // ignore storage error
      }
      loadProject(activeProject).catch(() => {});
    } else {
      setProjData(null);
    }
  }, [activeProject, loadProject]);

  // 实时监听本地剧库变更并热更新（自动保存静默刷新，不弹嘈杂提示）
  useEffect(() => {
    return subscribeEvents((evt) => {
      loadMeta().catch(() => {});
      if (evt.name && evt.name === activeProject && !evt.rel) {
        loadProject(activeProject).catch(() => setProjData(null));
        return;
      }
      if (activeProject && (!evt.project || evt.project === activeProject)) {
        loadProject(activeProject).catch(() => {});
        if (evt.rel && !evt.autosave) {
          notify(`已同步最新文件：${evt.rel.split('/').pop()}`);
        }
      }
    });
  }, [activeProject, loadMeta, loadProject, notify]);

  const steps = sys?.steps || [];
  const stepMeta = steps.find((s) => s.id === activeStep);
  const stepIdx = steps.findIndex((s) => s.id === activeStep);
  const nextStepMeta = stepIdx >= 0 && stepIdx < steps.length - 1 ? steps[stepIdx + 1] : null;
  const stepLint = projData?.lintReports?.[activeStep] || { step: activeStep, passed: true, started: true, issues: [] };
  const dirKey = stepMeta?.dir?.split('/')[0] || '00_立项';
  const rawStepFiles = projData?.byDir?.[dirKey] || [];
  const episodes = projData?.episodes || [];
  const isEpisodeScopedStep = ['S3', 'S5', 'S6', 'S7', 'S8'].includes(activeStep);
  const stepFiles =
    isEpisodeScopedStep && activeEpisode !== 'ALL'
      ? (() => {
          const epNum = Number(activeEpisode.replace(/^EP0*/i, ''));
          const epRe = new RegExp(`(?:^|[\\/_-])ep0*${epNum}(?=$|[\\/_.\\-])`, 'i');
          return rawStepFiles.filter((f) => epRe.test(f.rel));
        })()
      : rawStepFiles;

  /* 「全剧（N）」带单位的真实中文计数：按各步骤真实实体去重统计，统一口径 */
  const allScopeCountLabel = (() => {
    if (!isEpisodeScopedStep) return '全剧';
    const uniqLogicUnits = (list: typeof rawStepFiles) => {
      const keys = new Set<string>();
      for (const f of list) {
        const clean = f.rel.replace(/_v\d+(?=\.[^.]+$)/i, '').replace(/\.[^.]+$/, '');
        keys.add(clean);
      }
      return keys.size;
    };
    if (activeStep === 'S3') {
      const scriptFiles = rawStepFiles.filter((f) => !/骨架|大纲/.test(f.name) && ['.md', '.txt'].includes(f.ext));
      const n = episodes.length > 0 ? episodes.length : uniqLogicUnits(scriptFiles);
      return `全剧 ${n} 集`;
    }
    if (activeStep === 'S5') {
      const boards = rawStepFiles.filter(
        (f) => !f.rel.startsWith('03_分镜/图/') && ['.md', '.csv'].includes(f.ext),
      );
      return `全剧 ${uniqLogicUnits(boards)} 份分镜表`;
    }
    if (activeStep === 'S6') {
      const shots = rawStepFiles.filter(
        (f) => f.rel.startsWith('03_分镜/图/') && ['.png', '.jpg', '.jpeg', '.webp'].includes(f.ext),
      );
      return `全剧 ${uniqLogicUnits(shots)} 镜`;
    }
    if (activeStep === 'S7') {
      const videos = rawStepFiles.filter((f) => ['.mp4', '.mov', '.webm'].includes(f.ext));
      if (videos.length > 0) return `全剧 ${uniqLogicUnits(videos)} 段视频`;
      const prompts = rawStepFiles.filter((f) => ['.md', '.txt'].includes(f.ext));
      return `全剧 ${uniqLogicUnits(prompts)} 组提示词`;
    }
    if (activeStep === 'S8') {
      const finals = rawStepFiles.filter(
        (f) => f.rel.startsWith('05_成片/') && ['.mp4', '.mov', '.webm'].includes(f.ext),
      );
      return `全剧 ${finals.length} 段成片`;
    }
    return `全剧 ${rawStepFiles.length} 项`;
  })();

  /* S8 完成前置：至少要有 1 段成片，否则「完成本步」禁用并给原因（P0-2） */
  const s8FinalClipCount =
    activeStep === 'S8'
      ? (projData?.files || []).filter(
          (f) => f.rel.startsWith('05_成片/') && ['.mp4', '.mov', '.webm'].includes(f.ext),
        ).length
      : 0;
  const s8BlockedReason =
    activeStep === 'S8' && s8FinalClipCount === 0 ? '至少要有 1 段成片，才能完成本步' : '';
  const canPassStep = stepLint.passed && !s8BlockedReason;

  const isReadmeRel = (rel?: string) => /^readme(\.(md|txt|markdown))?$/i.test((rel || '').split('/').pop() || '');
  const allTasks = (projData?.inbox?.tasks || []).filter((t) => {
    const isRec = t.category === 'recorded' || t.action === 'import_recorded';
    return !isRec || !isReadmeRel(t.target?.file || t.target?.originalRel);
  });
  const isRecordedTask = (t: (typeof allTasks)[number]) =>
    t.category === 'recorded' || t.action === 'import_recorded';
  const pendingCount = allTasks.filter((t) => t.status === 'pending' && !isRecordedTask(t)).length;
  const recordedCount = allTasks.filter((t) => isRecordedTask(t) && t.status === 'pending').length;
  const totalRecordedHistory = allTasks.filter(isRecordedTask).length;
  const effectiveInboxFilter = inboxFilter === 'recorded' && totalRecordedHistory === 0 ? 'all' : inboxFilter;
  const visibleTasks =
    effectiveInboxFilter === 'pending'
      ? allTasks.filter((t) => t.status === 'pending' && !isRecordedTask(t))
      : effectiveInboxFilter === 'recorded'
        ? allTasks.filter(isRecordedTask)
        : allTasks;

  // 顶栏计数：已完成步骤数 & 活跃待修总数
  const completedStepCount = steps.filter((s) => projData?.stepStatuses?.[s.id] === '已完成').length;
  const totalActiveAlerts = Object.entries(projData?.lintReports || {}).reduce((acc, [sid, rep]) => {
    const status4 = projData?.stepStatuses?.[sid];
    if (status4 === '未开始' || status4 === '已完成' || rep.started === false) return acc;
    return acc + (rep.issues?.length || 0);
  }, 0);
  const activeStepStatus: StepStatus4 = projData?.stepStatuses?.[activeStep] || '未开始';
  const isActiveStepCompleted = activeStepStatus === '已完成';

  // S1 未展开其余 13 项前不展示这 13 项的红/黄警告，仅校验并提示核心 4 项
  const visibleStepIssues =
    activeStep === 'S1' && !s1ExtrasExpanded
      ? stepLint.issues.filter((it) => !it.fieldName || CORE_S1_FIELD_SET.has(it.fieldName))
      : stepLint.issues;
  const s1MissingFieldIssues =
    activeStep === 'S1' ? visibleStepIssues.filter((it) => Boolean(it.fieldName)) : [];
  const otherIssues =
    activeStep === 'S1' ? visibleStepIssues.filter((it) => !it.fieldName) : visibleStepIssues;

  function jumpToS1Field(fieldName: string) {
    setFocusFieldKey(fieldName);
    setFocusFieldNonce((n) => n + 1);
  }

  async function handleCreateBlankProject(payload: CreateProjectPayload) {
    const res = await apiPost<{ ok: boolean; name: string; currentStep: string }>('/api/projects', payload);
    setShowNewModal(false);
    setAppendImportMode(false);
    setActiveProject(res.name);
    setActiveStep(res.currentStep);
    setTopTab('workbench');
    await loadMeta();
    await loadProject(res.name);
    notify(`已创建剧目 ${res.name}`);
  }

  async function handleFolderImported(res: FolderImportResponse) {
    setShowNewModal(false);
    setAppendImportMode(false);
    setActiveProject(res.name);
    setActiveStep(res.currentStep || 'S1');
    setTopTab('workbench');
    if (res.summary.recordedCount > 0) {
      setInboxFilter('recorded');
    } else {
      setInboxFilter('all');
    }
    await loadMeta();
    await loadProject(res.name);
    const pitchInfo =
      res.summary.extractedPitchFields.length > 0
        ? `，已回填 ${res.summary.extractedPitchFields.length} 项立项信息`
        : '';
    const prefix = res.appended ? `已向 ${res.name} 追加导入` : `已导入 ${res.name}`;
    notify(`${prefix}：归入步骤 ${res.summary.matchedCount} 项，留档 ${res.summary.recordedCount} 项${pitchInfo}`);
  }

  async function handleReclassify(payload: ReclassifyPayload) {
    if (!activeProject) return;
    const r = await apiReclassifyFile(activeProject, payload);
    await loadProject(activeProject);
    notify(`已更新位置：${r.newRel}`);
  }

  function handleDownloadProject() {
    if (!activeProject) return;
    const a = document.createElement('a');
    a.href = exportProjectUrl(activeProject);
    a.download = `${activeProject}.zip`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    notify(`正在打包下载 ${activeProject}.zip`);
  }

  async function handleDeleteProject() {
    if (!activeProject) return;
    setDeletingProject(true);
    try {
      const target = activeProject;
      await apiDeleteProject(target);
      setDeleteConfirmOpen(false);
      const p = await apiGet<{ projects: ProjectSummary[] }>('/api/projects');
      const remaining = p.projects || [];
      setProjects(remaining);
      const nextProj = remaining[0]?.name || '';
      setActiveProject(nextProj);
      if (nextProj) {
        await loadProject(nextProj);
      } else {
        setProjData(null);
      }
      notify(`已删除剧目 ${target}`);
    } catch (e) {
      notify(e instanceof Error ? e.message : '删除剧目失败');
    } finally {
      setDeletingProject(false);
    }
  }

  async function openPreviewFile(rel: string, title: string) {
    if (!activeProject || !rel) return;
    const lower = rel.toLowerCase();
    const dot = lower.lastIndexOf('.');
    const ext = dot >= 0 ? lower.slice(dot) : '';

    if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
      setPreviewFile({ rel, title, kind: 'image' });
      return;
    }
    if (['.mp4', '.mov', '.webm'].includes(ext)) {
      setPreviewFile({ rel, title, kind: 'video' });
      return;
    }
    if (['.mp3', '.wav', '.m4a', '.aac', '.flac'].includes(ext)) {
      setPreviewFile({ rel, title, kind: 'audio' });
      return;
    }
    if (['.md', '.txt', '.csv', '.json'].includes(ext)) {
      const kind = ext === '.md' ? 'markdown' : 'text';
      setPreviewFile({ rel, title, kind, loading: true });
      try {
        const d = await apiGet<{ rel: string; content: string }>(
          `/api/projects/${encodeURIComponent(activeProject)}/file?rel=${encodeURIComponent(rel)}`,
        );
        setPreviewFile({ rel, title, kind, content: d.content, loading: false });
      } catch (e) {
        setPreviewFile({
          rel,
          title,
          kind,
          loading: false,
          error: e instanceof Error ? e.message : '读取文件失败',
        });
      }
      return;
    }
    setPreviewFile({ rel, title, kind: 'other' });
  }

  async function sendInbox(
    action: string,
    target: { file?: string; originalRel?: string },
    payload: Record<string, string>,
    stepOverride?: string,
  ): Promise<boolean> {
    if (!activeProject) return false;
    const stepToUse = stepOverride || activeStep;
    try {
      await apiPost(`/api/projects/${encodeURIComponent(activeProject)}/inbox`, {
        step: stepToUse,
        action,
        target,
        payload,
      });
      await loadProject(activeProject);
      if (action === 'approve_step') {
        const idx = steps.findIndex((s) => s.id === stepToUse);
        if (idx >= 0 && idx < steps.length - 1) setActiveStep(steps[idx + 1].id);
        notify(`${stepToUse} 已完成，进入下一步`);
      } else if (action === 'revert_step') {
        notify(`${stepToUse} 已打回重做，可继续修改`);
      } else if (action === 'waive_step') {
        const idx = steps.findIndex((s) => s.id === stepToUse);
        if (idx >= 0 && idx < steps.length - 1) setActiveStep(steps[idx + 1].id);
        notify(`${stepToUse} 已记录原因并进入下一步`);
      } else if (action === 'integrate_recorded') {
        setInboxFilter('pending');
        notify('已加入待办，本地助手接单后会自动整理');
      } else {
        notify('已发给本地助手，可在右上角「更多 › 协作信箱」查看');
      }
      return true;
    } catch (e) {
      notify(e instanceof Error ? e.message : '操作失败，请稍后重试');
      return false;
    }
  }

  async function handleCompleteTask(taskId: string) {
    if (!activeProject) return;
    await apiPost(`/api/projects/${encodeURIComponent(activeProject)}/inbox/${encodeURIComponent(taskId)}/complete`, {});
    await loadProject(activeProject);
    notify('已标为已处理');
  }

  async function handleSaveVersion(rel: string, content: string, stepId: string, reason: string) {
    if (!activeProject) return;
    const r = await apiPost<{ ok: boolean; newRel: string }>(
      `/api/projects/${encodeURIComponent(activeProject)}/file/save-version`,
      { rel, content, stepId, reason },
    );
    await loadProject(activeProject);
    notify(`已保存新版本：${r.newRel.split('/').pop()}`);
  }

  async function handleStar(groupKey: string, rel: string) {
    if (!activeProject) return;
    await apiPost(`/api/projects/${encodeURIComponent(activeProject)}/star`, {
      groupKey,
      rel,
      stepId: activeStep,
    });
    await loadProject(activeProject);
    notify(`已定稿采用：${rel.split('/').pop()}`);
  }

  async function handleUpload(targetDir: string, file: File) {
    if (!activeProject) return;
    try {
      await apiUpload(activeProject, targetDir, file);
      await loadProject(activeProject);
      notify(`已上传：${file.name}`);
    } catch (e) {
      notify(e instanceof Error ? e.message : '上传失败');
    }
  }

  async function handleSwitchS7Protocol(protocol: S7Protocol) {
    if (!activeProject) return;
    await apiPost(`/api/projects/${encodeURIComponent(activeProject)}/protocol`, { protocol });
    await loadProject(activeProject);
    notify(protocol === 'doubao-five-part' ? '已切换至豆包五段式格式' : '已切换至通用精简格式');
  }

  function copyShareLink() {
    const base = window.location.origin;
    const url = `${base}/?project=${encodeURIComponent(activeProject)}&mode=viewer`;
    navigator.clipboard.writeText(url);
    setCopiedShare(true);
    setTimeout(() => setCopiedShare(false), 2000);
    notify('已复制只读审片链接');
  }

  const agentStatus = projData?.outbox?.status || 'idle';
  const agentStatusLabel =
    agentStatus === 'idle' ? '本地助手未连接' : agentStatus === 'working' ? '本地助手处理中' : '本地助手已连接';
  const canonicalCurrentStep = projData?.state?.currentStep || 'S1';

  const renderStepsSidebarContent = (onPicked?: () => void) => {
    const hasProject = Boolean(activeProject && projData);
    return (
      <>
        <div className="space-y-1 select-none">
          <div className="px-2.5 pb-2 text-[11px] text-zinc-600 font-medium">
            制片 8 步{viewerMode ? ' · 只读' : ''}
          </div>
          {steps.map((s) => {
            const status4: StepStatus4 = hasProject ? projData?.stepStatuses?.[s.id] || '未开始' : '未开始';
            const rep = hasProject ? projData?.lintReports?.[s.id] : undefined;
            const issues = status4 === '待修' && rep?.started !== false ? rep?.issues?.length || 0 : 0;
            const isActive = hasProject && activeStep === s.id;
            const isCanonical = hasProject && s.id === canonicalCurrentStep && status4 === '进行中';

            const statusColor =
              status4 === '已完成'
                ? 'text-emerald-400/85'
                : status4 === '待修'
                  ? 'text-rose-400'
                  : status4 === '进行中'
                    ? 'text-amber-400'
                    : 'text-zinc-600';

            return (
              <button
                key={s.id}
                type="button"
                disabled={!hasProject}
                onClick={() => {
                  if (!hasProject) return;
                  setActiveStep(s.id);
                  setGoalPinnedOpen(false);
                  setGoalHoverOpen(false);
                  setCompletedInfoOpen(false);
                  onPicked?.();
                }}
                className={`w-full text-left px-3 py-2 rounded-md border transition-colors ${
                  !hasProject
                    ? 'border-transparent text-zinc-600 cursor-not-allowed'
                    : isActive
                      ? 'bg-[#15151C] border-zinc-700/80 text-zinc-100'
                      : 'bg-transparent border-transparent text-zinc-500 hover:bg-zinc-900/50 hover:text-zinc-200'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-medium whitespace-nowrap truncate">
                    <span className="font-mono text-[11px] text-zinc-600 mr-1.5">{s.id}</span>
                    {s.name}
                  </span>
                  {status4 === '已完成' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500/85 shrink-0" />
                  ) : status4 === '待修' ? (
                    <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                  ) : null}
                </div>
                <div className="mt-0.5 flex items-center justify-between text-[11px]">
                  <span className={statusColor}>
                    {status4 === '待修' && issues > 0 ? `待修 (${issues})` : status4}
                  </span>
                  {isCanonical && (
                    <span className="text-[10px] text-amber-400/80">当前</span>
                  )}
                </div>
              </button>
            );
          })}
        </div>

        {/* 底部剧目操作（不再暴露任何本地系统目录路径） */}
        {hasProject && (
          <div className="pt-4 mt-4 border-t border-zinc-800 space-y-2 text-xs select-none">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={copyShareLink}
                className="flex-1 h-8 px-2.5 inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-800 bg-[#09090B] hover:bg-zinc-900 text-xs text-zinc-200 whitespace-nowrap"
              >
                {copiedShare ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Share2 className="w-3.5 h-3.5" />}
                {copiedShare ? '已复制链接' : '审片链接'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setViewerMode(!viewerMode);
                  if (!viewerMode) setActiveStep('S8');
                  onPicked?.();
                }}
                title="切换只读审片视角"
                className="h-8 px-2.5 inline-flex items-center justify-center rounded-md border border-zinc-800 bg-[#09090B] hover:bg-zinc-900 text-zinc-300"
              >
                <Eye className="w-3.5 h-3.5" />
              </button>
            </div>
            {!viewerMode && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleDownloadProject}
                  className="flex-1 h-8 px-2 inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-800 bg-[#09090B] hover:bg-zinc-900 text-xs text-zinc-200 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5 text-amber-400" />
                  打包下载
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDeleteConfirmOpen(true);
                    onPicked?.();
                  }}
                  title="删除当前剧目"
                  className="h-8 px-2.5 inline-flex items-center justify-center gap-1 rounded-md border border-zinc-800 bg-[#09090B] hover:bg-rose-950/60 hover:border-rose-800 text-xs text-zinc-400 hover:text-rose-300 whitespace-nowrap transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  删除
                </button>
              </div>
            )}
          </div>
        )}
      </>
    );
  };

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden flex flex-col bg-[#030305] text-zinc-100">
      {/* 自适应顶栏：支持窄屏优雅换行，彻底避免项目名称与导航按钮重叠或被挤出可视区 */}
      <header className="min-h-13 py-1.5 px-3 sm:px-5 border-b border-zinc-900/60 bg-[#050507]/95 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 sticky top-0 z-30 select-none">
        <div className="flex items-center gap-2 min-w-0 flex-1 basis-[210px]">
          {topTab === 'workbench' && activeProject && projData && (
            <button
              type="button"
              onClick={() => setStepsDrawerOpen(true)}
              aria-label="打开制片步骤"
              className="lg:hidden h-8 px-2 inline-flex items-center gap-1 rounded-md border border-zinc-900 bg-[#0A0A0E] hover:bg-zinc-900 text-xs text-zinc-400 shrink-0"
            >
              <PanelLeft className="w-3.5 h-3.5 text-amber-400/80" />
              <span className="font-mono">{activeStep}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setTopTab(viewerMode ? 'workbench' : 'guided')}
            className="text-sm font-semibold tracking-tight text-zinc-200 hover:text-white whitespace-nowrap shrink-0 transition-colors"
          >
            AI 短剧导演台
          </button>
          <span className="text-zinc-800 shrink-0" aria-hidden="true">/</span>
          <select
            aria-label="选择当前短剧项目"
            value={activeProject}
            onChange={(e) => setActiveProject(e.target.value)}
            className="h-8 min-w-[110px] w-full max-w-[220px] bg-[#0A0A0E] border border-zinc-800 hover:border-zinc-700 rounded-md px-2 text-xs font-medium text-zinc-200 truncate focus:outline-none focus:border-amber-400"
          >
            {projects.length === 0 && <option value="">暂无剧目</option>}
            {projects.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap justify-end shrink-0 max-w-full">
          {/* 主模式清晰切换：AI 导演（默认） / 专业工作台（原 S1-S8） / 爆款反推 */}
          {!viewerMode && (
            <button
              type="button"
              onClick={() => setTopTab('guided')}
              className={`h-8 px-2.5 sm:px-3 inline-flex items-center gap-1.5 rounded-md border text-xs font-medium whitespace-nowrap transition-colors ${
                topTab === 'guided'
                  ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                  : 'border-zinc-800/90 bg-[#111116] hover:border-zinc-700 hover:text-zinc-100 text-zinc-300'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
              <span>AI 导演</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setTopTab('workbench');
              if (activeProject) void loadProject(activeProject);
            }}
            className={`h-8 px-2.5 sm:px-3 inline-flex items-center gap-1.5 rounded-md border text-xs font-medium whitespace-nowrap transition-colors ${
              topTab === 'workbench'
                ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                : 'border-zinc-800/90 bg-[#111116] hover:border-zinc-700 hover:text-zinc-100 text-zinc-300'
            }`}
          >
            <span>专业工作台</span>
          </button>
          <button
            type="button"
            onClick={() => setTopTab(topTab === 'reverse' ? 'guided' : 'reverse')}
            className={`h-8 px-2.5 sm:px-3 inline-flex items-center gap-1.5 rounded-md border text-xs font-medium whitespace-nowrap transition-colors ${
              topTab === 'reverse'
                ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                : 'border-zinc-800/90 bg-[#111116] hover:border-amber-500/50 hover:text-amber-200 text-zinc-300'
            }`}
          >
            <span>爆款反推</span>
          </button>

          {/* 统一「更多」菜单：悬停预显条目，避免黑盒入口；点击展开操作 */}
          <div className="relative group/navmore">
            <button
              type="button"
              onClick={() => setNavMenuOpen((v) => !v)}
              aria-expanded={navMenuOpen}
              aria-label="更多功能（流程台账、审核记录、协作信箱、接入电脑）"
              title="包含：流程台账 · 审核记录 · 协作信箱 · 接入电脑"
              className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md border border-zinc-800/90 bg-[#111116] hover:border-zinc-700 hover:text-zinc-100 text-xs text-zinc-400 whitespace-nowrap transition-colors"
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
              <span>更多</span>
              {!viewerMode && pendingCount + recordedCount + totalActiveAlerts > 0 && (
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
              )}
            </button>
            {!navMenuOpen && (
              <div
                role="tooltip"
                className="pointer-events-none opacity-0 group-hover/navmore:opacity-100 transition-opacity duration-150 absolute right-0 top-full mt-1.5 z-40 px-2.5 py-1.5 rounded-md border border-zinc-700 bg-[#0D0D12] shadow-xl text-[11px] text-zinc-300 whitespace-nowrap"
              >
                流程台账 · 审核记录 · 协作信箱 · 接入电脑
              </div>
            )}
            {navMenuOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setNavMenuOpen(false)} />
                <div className="absolute right-0 mt-1.5 z-50 w-48 rounded-lg border border-zinc-800 bg-[#111116] shadow-2xl py-1 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setTopTab('workbench');
                      setNavMenuOpen(false);
                    }}
                    className={`w-full text-left px-3.5 py-2 flex items-center justify-between hover:bg-zinc-900 ${
                      topTab === 'workbench' ? 'text-amber-300 font-medium' : 'text-zinc-300'
                    }`}
                  >
                    <span>导演工作台</span>
                    {topTab === 'workbench' && <Check className="w-3.5 h-3.5 text-amber-400" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTopTab('ledger');
                      setNavMenuOpen(false);
                    }}
                    className={`w-full text-left px-3.5 py-2 flex items-center justify-between hover:bg-zinc-900 ${
                      topTab === 'ledger' ? 'text-amber-300 font-medium' : 'text-zinc-300'
                    }`}
                  >
                    <span>流程台账</span>
                    {projData && (
                      <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
                        {completedStepCount}/{steps.length || 8}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTopTab('audit');
                      setNavMenuOpen(false);
                    }}
                    className={`w-full text-left px-3.5 py-2 flex items-center justify-between hover:bg-zinc-900 ${
                      topTab === 'audit' ? 'text-amber-300 font-medium' : 'text-zinc-300'
                    }`}
                  >
                    <span>审核记录</span>
                    {projData && totalActiveAlerts > 0 && (
                      <span className="font-mono text-[11px] text-rose-400 tabular-nums">{totalActiveAlerts}</span>
                    )}
                  </button>
                  {!viewerMode && activeProject && projData && (
                    <button
                      type="button"
                      onClick={() => {
                        setNavMenuOpen(false);
                        setInboxDrawerOpen(true);
                      }}
                      className="w-full text-left px-3.5 py-2 flex items-center justify-between text-zinc-300 hover:bg-zinc-900"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <PanelRight className="w-3.5 h-3.5 text-zinc-500" />
                        协作信箱
                      </span>
                      {pendingCount + recordedCount > 0 && (
                        <span className="font-mono text-[11px] text-amber-400 tabular-nums">
                          {pendingCount + recordedCount}
                        </span>
                      )}
                    </button>
                  )}
                  {!viewerMode && (
                    <div className="my-1 pt-1 border-t border-zinc-800/80">
                      <button
                        type="button"
                        onClick={() => {
                          setTopTab('evolution');
                          setNavMenuOpen(false);
                        }}
                        className={`w-full text-left px-3.5 py-2 flex items-center justify-between hover:bg-zinc-900 ${
                          topTab === 'evolution' ? 'text-amber-300 font-medium' : 'text-zinc-300'
                        }`}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                          技能进化中心
                        </span>
                        {topTab === 'evolution' && <Check className="w-3.5 h-3.5 text-amber-400" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setNavMenuOpen(false);
                          setAiChannelOpen(true);
                        }}
                        className="w-full text-left px-3.5 py-2 flex items-center justify-between text-zinc-300 hover:bg-zinc-900"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <Zap className="w-3.5 h-3.5 text-amber-400" />
                          AI 调试通道
                        </span>
                        <span
                          className={`text-[10px] ${
                            activeAiChannel?.enabled ? 'text-emerald-400' : 'text-zinc-500'
                          }`}
                        >
                          {activeAiChannel?.enabled ? '已启用' : '未启用'}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setNavMenuOpen(false);
                          setSettingsOpen(true);
                        }}
                        className="w-full text-left px-3.5 py-2 flex items-center gap-1.5 text-zinc-300 hover:bg-zinc-900"
                      >
                        <Laptop className="w-3.5 h-3.5 text-zinc-500" />
                        接入电脑
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>

          {!viewerMode ? (
            <button
              type="button"
              onClick={() => {
                setAppendImportMode(false);
                setShowNewModal(true);
              }}
              className="h-8 px-3 sm:px-3.5 inline-flex items-center gap-1.5 rounded-md border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 text-xs font-medium whitespace-nowrap shrink-0 transition-colors"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">新建 / 导入</span>
              <span className="sm:hidden">新建</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setViewerMode(false)}
              className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-100 text-xs font-medium whitespace-nowrap shrink-0"
            >
              退出只读审片
            </button>
          )}
        </div>
      </header>

      {/* 工作台视图：外围侧栏整体压暗，中央聚光灯编辑卡清晰浮起 */}
      {topTab === 'workbench' && (
        <div className="flex-1 flex min-h-0 w-full max-w-full overflow-x-hidden">
          <aside className="hidden lg:flex lg:w-52 xl:w-56 border-r border-zinc-900/60 bg-[#050507] p-3.5 flex-col justify-between shrink-0 overflow-y-auto opacity-55 hover:opacity-100 transition-opacity duration-200">
            {renderStepsSidebarContent()}
          </aside>

          <main className="flex-1 min-w-0 w-full max-w-full overflow-y-auto overflow-x-hidden p-4 sm:p-6">
            <div className="max-w-4xl mx-auto space-y-5 min-w-0">
              {!activeProject || !projData ? (
                <div className="py-24 text-center space-y-4 select-none">
                  <div className="space-y-1.5">
                    <h2 className="text-base font-semibold text-zinc-100">还没有正在制作的短剧</h2>
                    <p className="text-xs text-zinc-400">
                      新建一部空白短剧，或直接把电脑上已有的剧目文件夹导入进来。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowNewModal(true)}
                    className="h-9 px-5 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold"
                  >
                    新建第一部短剧
                  </button>
                </div>
              ) : (
                <>
                  {/* 暗化极静进度条（折叠态保留「S2 故事骨架 · 进行中」+「1/8」与悬停直显） */}
                  <ProjectProgressBoard
                    steps={steps}
                    projData={projData}
                    activeStep={activeStep}
                    viewerMode={viewerMode}
                    onSelectStep={(stepId) => {
                      setActiveStep(stepId);
                      setGoalPinnedOpen(false);
                      setGoalHoverOpen(false);
                      setCompletedInfoOpen(false);
                    }}
                    onFocusPendingInbox={() => {
                      setInboxFilter('pending');
                      setInboxDrawerOpen(true);
                    }}
                    onFocusRecordedInbox={() => {
                      setInboxFilter('recorded');
                      setInboxDrawerOpen(true);
                    }}
                  />

                  {/* 本步标题与操作区：悬停 ⓘ 朝右侧浮出，点击 ⓘ 在标题下文档流内嵌展开，绝不遮挡首屏第一行表单 */}
                  <div className="pb-4 border-b border-zinc-900 space-y-3 select-none">
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div className="min-w-0 space-y-2">
                        <div
                          className="relative inline-flex items-center gap-2"
                          onMouseEnter={() => setGoalHoverOpen(true)}
                          onMouseLeave={() => setGoalHoverOpen(false)}
                        >
                          <button
                            type="button"
                            onClick={() => setGoalPinnedOpen((v) => !v)}
                            aria-expanded={goalHoverOpen || goalPinnedOpen}
                            aria-label={`${stepMeta?.id} ${stepMeta?.name} 交付说明`}
                            className="inline-flex items-center gap-2 text-left group focus:outline-none"
                          >
                            <h1 className="text-xl font-semibold tracking-tight text-zinc-50 group-hover:text-amber-200 transition-colors">
                              {stepMeta?.id} {stepMeta?.name}
                            </h1>
                            <span
                              title="悬停或点击查看本步模式、输出目录与交付闭集"
                              className={`inline-flex items-center justify-center w-5 h-5 rounded-full transition-colors shrink-0 ${
                                goalPinnedOpen
                                  ? 'text-amber-300 bg-zinc-800/90'
                                  : 'text-zinc-500 group-hover:text-amber-300 group-hover:bg-zinc-800/80'
                              }`}
                            >
                              <Info className="w-3.5 h-3.5" />
                            </span>
                          </button>

                          {/* 悬停态：右侧浮层（宽屏在标题右侧，绝不下垂遮挡第一行输入；窄屏上方浮出） */}
                          {goalHoverOpen && !goalPinnedOpen && stepMeta && (
                            <div
                              role="tooltip"
                              className="pointer-events-none absolute left-0 bottom-full mb-2 md:bottom-auto md:mb-0 md:left-full md:ml-3 md:top-1/2 md:-translate-y-1/2 z-40 w-80 p-3 rounded-lg border border-zinc-700/90 bg-[#0D0E14] shadow-2xl space-y-1.5 text-[11px] leading-relaxed"
                            >
                              <div className="flex items-center justify-between gap-2 pb-1 border-b border-zinc-800/90">
                                <span className="font-medium text-zinc-200">
                                  {stepMeta.id} {stepMeta.name}
                                </span>
                                <span
                                  className={
                                    activeStepStatus === '已完成'
                                      ? 'text-emerald-400'
                                      : activeStepStatus === '待修'
                                        ? 'text-rose-400'
                                        : activeStepStatus === '进行中'
                                          ? 'text-amber-400'
                                          : 'text-zinc-500'
                                  }
                                >
                                  {activeStepStatus}
                                </span>
                              </div>
                              <div className="flex items-baseline gap-2">
                                <span className="text-zinc-500 shrink-0 w-14">工作模式</span>
                                <span className="text-zinc-200">{viewerMode ? '只读审片模式' : '共创模式'}</span>
                              </div>
                              <div className="flex items-baseline gap-2">
                                <span className="text-zinc-500 shrink-0 w-14">输出目录</span>
                                <span className="font-mono text-amber-300/90">{stepMeta.dir}/</span>
                              </div>
                              <div className="flex items-baseline gap-2">
                                <span className="text-zinc-500 shrink-0 w-14">交付闭集</span>
                                <span className="text-zinc-200">{stepMeta.deliver}</span>
                              </div>
                            </div>
                          )}
                        </div>

                        {isEpisodeScopedStep && episodes.length > 0 && (
                          <div className="flex flex-wrap items-center gap-2">
                            <div className="inline-flex p-0.5 rounded-md bg-[#111116] border border-zinc-800/80">
                              <button
                                type="button"
                                onClick={() => setActiveEpisode('ALL')}
                                className={`px-2.5 py-1 rounded text-[11px] font-mono transition-colors whitespace-nowrap ${
                                  activeEpisode === 'ALL'
                                    ? 'bg-zinc-800 text-zinc-100 font-medium'
                                    : 'text-zinc-500 hover:text-zinc-200'
                                }`}
                              >
                                {allScopeCountLabel}
                              </button>
                              {episodes.map((ep) => (
                                <button
                                  key={ep}
                                  type="button"
                                  onClick={() => setActiveEpisode(ep)}
                                  className={`px-2.5 py-1 rounded text-[11px] font-mono transition-colors whitespace-nowrap ${
                                    activeEpisode === ep
                                      ? 'bg-amber-500 text-zinc-950 font-semibold'
                                      : 'text-zinc-500 hover:text-zinc-200'
                                  }`}
                                >
                                  {ep}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>

                      {!viewerMode && (
                        <div className="flex flex-col items-end gap-1.5 shrink-0">
                          {isActiveStepCompleted ? (
                            <div className="relative flex flex-wrap items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setCompletedInfoOpen((v) => !v)}
                                aria-expanded={completedInfoOpen}
                                className="h-9 px-3 inline-flex items-center gap-1.5 rounded-md border border-emerald-700/50 bg-emerald-950/30 text-emerald-300/90 text-xs font-medium whitespace-nowrap select-none cursor-default"
                              >
                                <Check className="w-3.5 h-3.5" />
                                本步已通过
                              </button>
                              {nextStepMeta ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCompletedInfoOpen(false);
                                    setActiveStep(nextStepMeta.id);
                                  }}
                                  className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold whitespace-nowrap transition-colors"
                                >
                                  进入下一步 →
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={handleDownloadProject}
                                  className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold whitespace-nowrap transition-colors"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                  打包下载
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={revertingStep}
                                onClick={async () => {
                                  setCompletedInfoOpen(false);
                                  setRevertingStep(true);
                                  try {
                                    await sendInbox('revert_step', { file: stepMeta?.dir }, { note: '打回重做' });
                                  } finally {
                                    setRevertingStep(false);
                                  }
                                }}
                                className="h-9 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-[#0E0E13] hover:border-amber-500/60 hover:text-amber-300 disabled:opacity-50 text-zinc-400 text-xs whitespace-nowrap transition-colors"
                              >
                                {revertingStep ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <RotateCcw className="w-3.5 h-3.5" />
                                )}
                                打回重做
                              </button>

                              {completedInfoOpen && stepMeta && (
                                <>
                                  <div className="fixed inset-0 z-40" onClick={() => setCompletedInfoOpen(false)} />
                                  <div className="absolute right-0 top-full mt-2 z-50 w-72 p-3.5 rounded-lg border border-emerald-700/70 bg-[#12141C] shadow-2xl space-y-2.5 text-left">
                                    <div className="flex items-start justify-between gap-2">
                                      <div className="text-xs font-semibold text-emerald-300">
                                        {stepMeta.id} {stepMeta.name} 已通过
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => setCompletedInfoOpen(false)}
                                        className="text-zinc-500 hover:text-zinc-200"
                                      >
                                        <X className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                    <p className="text-xs text-zinc-300 leading-relaxed">
                                      {nextStepMeta
                                        ? `本步已完成，可以直接去 ${nextStepMeta.id} ${nextStepMeta.name}，或者点「打回重做」继续修改本步。`
                                        : '全部 8 步已完成，可点「打包下载」导出成片与工程文件，或点「打回重做」。'}
                                    </p>
                                    {nextStepMeta && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setCompletedInfoOpen(false);
                                          setActiveStep(nextStepMeta.id);
                                        }}
                                        className="w-full h-8 px-3 inline-flex items-center justify-center gap-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors"
                                      >
                                        进入下一步 →
                                      </button>
                                    )}
                                  </div>
                                </>
                              )}
                            </div>
                          ) : (
                            <>
                              <div className="flex flex-wrap items-center justify-end gap-2">
                                {!stepLint.passed && visibleStepIssues.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => setWaiveModal(true)}
                                    className="h-9 px-3.5 rounded-md border border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 text-xs font-medium whitespace-nowrap"
                                  >
                                    跳过检查并记录原因
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={!canPassStep}
                                  onClick={() => {
                                    if (!canPassStep) return;
                                    setApproveConfirmOpen(true);
                                  }}
                                  className={`h-9 px-4 rounded-md text-xs font-semibold whitespace-nowrap transition-colors ${
                                    canPassStep
                                      ? 'bg-amber-500 hover:bg-amber-400 text-zinc-950'
                                      : 'bg-zinc-800/80 text-zinc-500 cursor-not-allowed'
                                  }`}
                                >
                                  {nextStepMeta ? '下一步 →' : '完成本步 →'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRevertNote('');
                                    setRevertModalOpen(true);
                                  }}
                                  className="h-9 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-[#0E0E13] hover:border-amber-500/60 hover:text-amber-300 text-zinc-400 text-xs whitespace-nowrap transition-colors"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                  打回重做
                                </button>
                              </div>
                              {!canPassStep && (
                                <div className="flex justify-end">
                                  {visibleStepIssues.length > 0 ? (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (s1MissingFieldIssues[0]?.fieldName) {
                                          jumpToS1Field(s1MissingFieldIssues[0].fieldName);
                                        } else {
                                          document
                                            .getElementById('step-issue-banner')
                                            ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                        }
                                      }}
                                      className="text-[11px] text-amber-400/90 hover:text-amber-300 hover:underline underline-offset-2 text-right leading-relaxed max-w-[280px]"
                                    >
                                      {s8BlockedReason || `还有 ${visibleStepIssues.length} 项未填或待改，点这里定位`}
                                    </button>
                                  ) : (
                                    <p className="text-[11px] text-amber-400/90 text-right leading-relaxed max-w-[280px]">
                                      {s8BlockedReason || '暂不可通过'}
                                    </p>
                                  )}
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {/* 点击 ⓘ 固定态：在文档流内嵌展开，自然下推页面内容，绝对零遮挡 */}
                    {goalPinnedOpen && stepMeta && (
                      <div className="px-3.5 py-2.5 rounded-lg border border-zinc-800 bg-[#0D0E14] flex flex-wrap items-center justify-between gap-3 text-[11px] leading-relaxed">
                        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-zinc-300">
                          <span>
                            <span className="text-zinc-500 mr-1.5">模式</span>
                            {viewerMode ? '只读审片' : '共创'}
                          </span>
                          <span>
                            <span className="text-zinc-500 mr-1.5">目录</span>
                            <span className="font-mono text-amber-300/90">{stepMeta.dir}/</span>
                          </span>
                          <span>
                            <span className="text-zinc-500 mr-1.5">交付闭集</span>
                            {stepMeta.deliver}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setGoalPinnedOpen(false)}
                          aria-label="收起本步说明"
                          className="text-zinc-500 hover:text-zinc-200 shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* 自然语言待修提示条（S1 折叠态下不展示未展开 13 项的红/黄警告） */}
                  {visibleStepIssues.length > 0 && (
                    <div
                      id="step-issue-banner"
                      className="p-4 rounded-lg border border-rose-900/70 bg-rose-950/20 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs font-semibold text-rose-300 select-none">
                          <ShieldAlert className="w-4 h-4 shrink-0" />
                          {s1MissingFieldIssues.length > 0 && otherIssues.length === 0
                            ? `还差 ${s1MissingFieldIssues.length} 项未填（点击可直接跳到对应输入框）`
                            : `本步还有 ${visibleStepIssues.length} 项待补充或修改`}
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setShowIssueTechDetails((v) => !v)}
                            className="h-7 px-2 inline-flex items-center gap-1 rounded border border-rose-900/70 text-[11px] text-zinc-400 hover:text-zinc-200"
                          >
                            {showIssueTechDetails ? '收起详情' : '详情'}
                            {showIssueTechDetails ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                          </button>
                          {!viewerMode && (
                            <>
                              <button
                                type="button"
                                disabled={aiFixingLint}
                                onClick={() => void handleAiFixCurrentStepLint()}
                                className="h-7 px-3 inline-flex items-center gap-1 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-amber-500/40 text-zinc-950 text-xs font-semibold whitespace-nowrap transition-colors"
                              >
                                {aiFixingLint ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Zap className="w-3.5 h-3.5" />
                                )}
                                {aiFixingLint ? 'AI 修复中…' : 'AI 直接修'}
                              </button>
                              <button
                                type="button"
                                disabled={aiFixingLint}
                                onClick={() =>
                                  sendInbox(
                                    'reject_and_revise',
                                    { file: visibleStepIssues[0].loc },
                                    {
                                      reason: `本步 ${visibleStepIssues.length} 项待修改`,
                                      fix_request: visibleStepIssues
                                        .map((i) => `${i.problem}（建议：${i.fix}）`)
                                        .join('\n'),
                                    },
                                  )
                                }
                                className="h-7 px-2.5 rounded-md border border-rose-500/50 bg-rose-950/50 hover:bg-rose-900/60 text-rose-200 text-xs font-medium whitespace-nowrap"
                              >
                                交给本地助手
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {/* S1 缺失字段：自然语言一行列出 + 可点击直跳 */}
                      {s1MissingFieldIssues.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="text-zinc-400 select-none">点击补填：</span>
                          {s1MissingFieldIssues.map((it, i) => (
                            <button
                              key={`${it.fieldName}-${i}`}
                              type="button"
                              onClick={() => it.fieldName && jumpToS1Field(it.fieldName)}
                              className="px-2.5 py-1 rounded border border-rose-800/80 bg-[#111114] hover:border-amber-400 hover:text-amber-300 text-zinc-100 transition-colors"
                            >
                              {it.fieldName}
                            </button>
                          ))}
                        </div>
                      )}

                      {/* 非字段类待修项：自然语言问题 + 建议改法 */}
                      {otherIssues.length > 0 && (
                        <div className="divide-y divide-rose-950/70">
                          {otherIssues.map((it, i) => (
                            <div key={i} className="py-2 text-xs space-y-0.5">
                              <div className="text-zinc-100">{it.problem}</div>
                              <div className="text-zinc-400">建议改法：{it.fix}</div>
                              {showIssueTechDetails && (
                                <div className="font-mono text-[11px] text-zinc-500 pt-0.5">
                                  [{it.code}] {it.loc}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {/* S1 展开详情时才显示技术规则与定位 */}
                      {showIssueTechDetails && s1MissingFieldIssues.length > 0 && (
                        <div className="pt-2 border-t border-rose-950/70 space-y-1 font-mono text-[11px] text-zinc-500">
                          {s1MissingFieldIssues.map((it, i) => (
                            <div key={i}>
                              [{it.code}] {it.loc} · {it.problem}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* S4 资产引用条（P2-G）：仅在真正阻塞当前步时出警示与跳转；非阻塞或已满足时仅留一行浅灰「引用的资产：...」且无跳转箭头 */}
                  {['S5', 'S6', 'S7'].includes(activeStep) && (projData?.assetLinkage?.items?.length || 0) > 0 && (() => {
                    const allItems = projData?.assetLinkage?.items || [];
                    const stepScopedItems = allItems.filter((it) =>
                      it.downstreamFiles.some((d) => d.step === activeStep),
                    );
                    const refItems = stepScopedItems.length > 0 ? stepScopedItems : allItems;
                    const s7HasMissingRefLint =
                      activeStep === 'S7' && stepLint.issues.some((it) => it.code === 'H4');

                    // S5 文本拆镜不被 S4 定稿图阻塞；S6 出关键帧依赖 S4 定稿图；S7 仅在定稿已更新或缺失参考图绑定(H4)时才视为阻塞
                    const blockingAlerts =
                      activeStep === 'S5'
                        ? []
                        : activeStep === 'S6'
                          ? refItems.filter((it) => it.status !== 'synced')
                          : refItems.filter(
                              (it) => it.status === 'stale' || (it.status === 'unlocked' && s7HasMissingRefLint),
                            );

                    if (blockingAlerts.length === 0) {
                      const names = refItems.map((it) => it.entityLabel).join('、');
                      return (
                        <div className="px-3 py-1.5 rounded-md border border-zinc-800/60 bg-[#0B0C11]/70 flex items-center gap-2 text-xs text-zinc-500 select-none">
                          <Link2 className="w-3.5 h-3.5 text-zinc-600 shrink-0" />
                          <span className="truncate">引用的资产：{names}</span>
                        </div>
                      );
                    }

                    const unlockedIds = blockingAlerts
                      .filter((it) => it.status === 'unlocked')
                      .map((it) => it.entityLabel.split(/\s+/)[0] || it.entityLabel);
                    const outdatedIds = blockingAlerts
                      .filter((it) => it.status !== 'unlocked')
                      .map((it) => it.entityLabel.split(/\s+/)[0] || it.entityLabel);
                    const summaryParts: string[] = [];
                    if (unlockedIds.length > 0) summaryParts.push(`${unlockedIds.join('、')} 待定稿`);
                    if (outdatedIds.length > 0) summaryParts.push(`${outdatedIds.join('、')} 定稿已更新`);
                    return (
                      <div className="px-3 py-1.5 rounded-md border border-zinc-800/80 bg-[#0B0C11] flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400 select-none">
                        <div className="flex items-center gap-2 min-w-0">
                          <Link2 className="w-3.5 h-3.5 text-amber-400/80 shrink-0" />
                          <span className="truncate">{summaryParts.join(' · ')}</span>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          {unlockedIds.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setActiveStep('S4')}
                              className="text-amber-400 hover:text-amber-300 hover:underline underline-offset-2 whitespace-nowrap"
                            >
                              去 S4 →
                            </button>
                          )}
                          {!viewerMode && outdatedIds.length > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                sendInbox(
                                  'sync_asset_linkage',
                                  { file: stepMeta?.dir || '04_视频/' },
                                  {
                                    reason: `同步更新角色/场景参考图（${blockingAlerts.length} 项）`,
                                    instruction: blockingAlerts
                                      .map(
                                        (it) =>
                                          `[${it.status === 'unlocked' ? '未定稿' : '定稿已更新'}] ${it.entityLabel}（定稿图：${it.starRel || '未选'}）-> 涉及：${it.downstreamFiles.map((d) => d.rel).join('、')}`,
                                      )
                                      .join('\n'),
                                  },
                                )
                              }
                              className="text-zinc-300 hover:text-amber-300 hover:underline underline-offset-2 whitespace-nowrap"
                            >
                              同步助手
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })()}

                  {/* 按 S1–S8 切换对应工作台（显式 key 按剧目+步骤隔离实例，彻底杜绝 S1/S2/S3 切换错位） */}
                  {['S1', 'S2', 'S3'].includes(activeStep) && (
                    <DocWorkspace
                      key={`${activeProject}::${activeStep}`}
                      project={activeProject}
                      stepId={activeStep}
                      files={stepFiles}
                      allProjectFiles={projData.files}
                      stars={projData.state.stars || {}}
                      agentStatus={agentStatus}
                      viewerMode={viewerMode}
                      s1Decisions={sys?.s1Decisions}
                      exampleFields={projData.state.exampleFields || []}
                      manualFields={projData.state.manualFields || []}
                      focusFieldKey={focusFieldKey || undefined}
                      focusFieldNonce={focusFieldNonce}
                      onS1ExtrasExpandedChange={activeStep === 'S1' ? setS1ExtrasExpanded : undefined}
                      onSaveVersion={handleSaveVersion}
                      onRequestRevise={async (file, fix) => {
                        await sendInbox('reject_and_revise', { file }, { reason: '人工审稿修改意见', fix_request: fix });
                      }}
                      onOpenMcpGuide={() => setSettingsOpen(true)}
                      onNotify={notify}
                      onRefresh={() => loadProject(activeProject)}
                    />
                  )}

                  {activeStep === 'S4' && (
                    <div className="space-y-6">
                      {/* 跨页面共享的后台生图任务队列：从 AI 导演台启动的任务在专业工作台 S4 实时同步 */}
                      <AssetTaskQueuePanel
                        project={activeProject}
                        onTaskSucceeded={() => {
                          void loadProject(activeProject);
                        }}
                        onNotify={notify}
                      />
                      {/* S4 首屏优先展示角色与场景资产卡片，参考图对比区下置且空态折叠为单行 */}
                      <div className="space-y-3">
                        <div className="inline-flex items-center gap-2 select-none">
                          <h3 className="text-base font-semibold text-zinc-100">角色与场景资产卡片</h3>
                          <InfoHint
                            title="资产卡片使用说明"
                            lines={[
                              '悬停卡片可快速预览文字锁、禁忌词与空间锚点。',
                              '点击任意卡片会在右侧固定展开完整设定栏，方便逐条核对。',
                            ]}
                          />
                        </div>
                        <DocWorkspace
                          key={`${activeProject}::S4::doc`}
                          project={activeProject}
                          stepId="S4"
                          files={stepFiles}
                          allProjectFiles={projData.files}
                          stars={projData.state.stars || {}}
                          agentStatus={agentStatus}
                          viewerMode={viewerMode}
                          onSaveVersion={handleSaveVersion}
                          onRequestRevise={async (file, fix) => {
                            await sendInbox('reject_and_revise', { file }, { reason: '角色场景设定修订', fix_request: fix });
                          }}
                          onOpenMcpGuide={() => setSettingsOpen(true)}
                          onNotify={notify}
                          onRefresh={() => loadProject(activeProject)}
                        />
                      </div>

                      <div className="pt-5 border-t border-zinc-800/80">
                        <CanvasBoard
                          key={`${activeProject}::S4::canvas`}
                          project={activeProject}
                          stepId="S4"
                          files={stepFiles}
                          stars={projData.state.stars || {}}
                          assetMeta={projData.state.assetMeta || {}}
                          aspectRatio={projData.aspectRatio}
                          aspectLabel={projData.aspectLabel}
                          agentStatus={agentStatus}
                          aiChannelEnabled={activeAiChannel?.enabled ?? true}
                          viewerMode={viewerMode}
                          onStar={handleStar}
                          onReject={(rel, fix) =>
                            sendInbox('reject_and_revise', { file: rel }, { reason: '参考图重画要求', fix_request: fix })
                          }
                          onRequestGen={(instruction) =>
                            sendInbox('request_generate', { file: '02_资产/' }, { instruction })
                          }
                          onUpload={handleUpload}
                          onReclassify={handleReclassify}
                          onOpenAppendImport={() => {
                            setAppendImportMode(true);
                            setShowNewModal(true);
                          }}
                          onOpenMcpGuide={() => setSettingsOpen(true)}
                          onRefresh={() => loadProject(activeProject)}
                          onNotify={notify}
                        />
                      </div>
                    </div>
                  )}

                  {activeStep === 'S5' && (
                    <StoryboardCsvView
                      key={`${activeProject}::S5`}
                      project={activeProject}
                      files={stepFiles}
                      allProjectFiles={projData.files}
                      stars={projData.state.stars || {}}
                      aspectRatio={projData.aspectRatio}
                      agentStatus={agentStatus}
                      viewerMode={viewerMode}
                      onSaveVersion={handleSaveVersion}
                      onRequestRevise={async (file, fix) => {
                        await sendInbox('reject_and_revise', { file }, { reason: '分镜表修改备注', fix_request: fix });
                      }}
                      onOpenMcpGuide={() => setSettingsOpen(true)}
                      onRefresh={() => loadProject(activeProject)}
                    />
                  )}

                  {activeStep === 'S6' && (
                    <S6ShotKeyframesBoard
                      key={`${activeProject}::S6`}
                      project={activeProject}
                      files={stepFiles.filter((f) => f.rel.startsWith('03_分镜/图/'))}
                      allProjectFiles={projData.files}
                      stars={projData.state.stars || {}}
                      assetMeta={projData.state.assetMeta || {}}
                      aspectRatio={projData.aspectRatio}
                      aspectLabel={projData.aspectLabel}
                      aiChannelEnabled={activeAiChannel?.enabled ?? true}
                      viewerMode={viewerMode}
                      onStar={handleStar}
                      onReject={(rel, fix) =>
                        sendInbox('reject_and_revise', { file: rel }, { reason: '分镜关键帧重画要求', fix_request: fix })
                      }
                      onRequestGen={(instruction) =>
                        sendInbox('request_generate', { file: '03_分镜/图/' }, { instruction })
                      }
                      onUpload={handleUpload}
                      onReclassify={handleReclassify}
                      onRefresh={() => loadProject(activeProject)}
                      onNotify={notify}
                    />
                  )}

                  {activeStep === 'S7' && (
                    <div className="space-y-8">
                      <DocWorkspace
                        key={`${activeProject}::S7::doc`}
                        project={activeProject}
                        stepId="S7"
                        files={stepFiles}
                        allProjectFiles={projData.files}
                        stars={projData.state.stars || {}}
                        agentStatus={agentStatus}
                        viewerMode={viewerMode}
                        s7Protocol={projData.state.s7Protocol || 'doubao-five-part'}
                        onSwitchS7Protocol={handleSwitchS7Protocol}
                        onSaveVersion={handleSaveVersion}
                        onRequestRevise={async (file, fix) => {
                          await sendInbox('reject_and_revise', { file }, { reason: '视频提示词修订', fix_request: fix });
                        }}
                        onOpenMcpGuide={() => setSettingsOpen(true)}
                        onNotify={notify}
                        onRefresh={() => loadProject(activeProject)}
                      />
                      <VideoGalleryView
                        key={`${activeProject}::S7::video`}
                        project={activeProject}
                        stepId="S7"
                        files={stepFiles}
                        allProjectFiles={projData.files}
                        aspectLabel={projData.aspectLabel}
                        assetMeta={projData.state.assetMeta || {}}
                        agentStatus={agentStatus}
                        viewerMode={viewerMode}
                        onUpload={handleUpload}
                        onReclassify={handleReclassify}
                        onRequestGen={(instruction) =>
                          sendInbox('request_generate', { file: '04_视频/' }, { instruction })
                        }
                        onOpenMcpGuide={() => setSettingsOpen(true)}
                        onJumpStep={(sid) => setActiveStep(sid)}
                        onNotify={notify}
                        onRefresh={() => loadProject(activeProject)}
                      />
                    </div>
                  )}

                  {activeStep === 'S8' && (
                    <VideoGalleryView
                      key={`${activeProject}::S8`}
                      project={activeProject}
                      stepId="S8"
                      files={stepFiles}
                      allProjectFiles={projData.files}
                      aspectLabel={projData.aspectLabel}
                      assetMeta={projData.state.assetMeta || {}}
                      agentStatus={agentStatus}
                      viewerMode={viewerMode}
                      onUpload={handleUpload}
                      onReclassify={handleReclassify}
                      onOpenMcpGuide={() => setSettingsOpen(true)}
                      onJumpStep={(sid) => setActiveStep(sid)}
                      onNotify={notify}
                      onRefresh={() => loadProject(activeProject)}
                    />
                  )}
                </>
              )}
            </div>
          </main>
        </div>
      )}

      {/* 窄屏：左侧步骤抽屉 */}
      {stepsDrawerOpen && topTab === 'workbench' && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex lg:hidden"
          onClick={() => setStepsDrawerOpen(false)}
        >
          <aside
            className="w-72 max-w-[85vw] h-full bg-[#111114] border-r border-zinc-800 p-4 flex flex-col justify-between overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 mb-2 border-b border-zinc-800 select-none">
              <span className="text-xs font-semibold text-zinc-200">选择制片步骤</span>
              <button
                type="button"
                onClick={() => setStepsDrawerOpen(false)}
                aria-label="关闭步骤列表"
                className="h-7 w-7 inline-flex items-center justify-center rounded border border-zinc-800 text-zinc-400 hover:text-zinc-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 flex flex-col justify-between">
              {renderStepsSidebarContent(() => setStepsDrawerOpen(false))}
            </div>
          </aside>
        </div>
      )}

      {/* 右侧协作信箱抽屉（全端默认收起，点击「协作信箱」展开，不挤占主工作区） */}
      {inboxDrawerOpen && !viewerMode && activeProject && projData && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex justify-end"
          onClick={() => setInboxDrawerOpen(false)}
        >
          <aside
            className="w-96 max-w-[92vw] h-full bg-[#111114] border-l border-zinc-800 p-5 flex flex-col gap-4 overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-zinc-800 select-none">
              <span className="text-sm font-semibold text-zinc-100">协作信箱</span>
              <button
                type="button"
                onClick={() => setInboxDrawerOpen(false)}
                aria-label="关闭协作信箱"
                className="h-7 w-7 inline-flex items-center justify-center rounded border border-zinc-800 text-zinc-400 hover:text-zinc-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* 本地助手状态（大白话，无英文 idle / 唤醒口令黑话） */}
            <div className="p-3.5 rounded-lg border border-zinc-800 bg-[#09090B] space-y-2.5 select-none">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-zinc-200">{agentStatusLabel}</span>
                <span className={agentStatus === 'idle' ? 'text-zinc-500' : 'text-emerald-400'}>
                  {agentStatus === 'idle' ? '待接入' : '在线'}
                </span>
              </div>
              <p className="text-[11px] text-zinc-400 leading-relaxed">
                {agentStatus === 'idle'
                  ? '你在导演台写下的修改备注都会暂存在这里；接入本地 AI 助手后，它会自动领取并把新版传回。'
                  : projData.outbox?.message || '本地助手已就绪，正在等待你的修改意见。'}
              </p>
              <button
                type="button"
                onClick={() => {
                  setInboxDrawerOpen(false);
                  setSettingsOpen(true);
                }}
                className="w-full h-8 inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-700 bg-[#111114] hover:border-amber-500/60 hover:text-amber-300 text-xs text-zinc-200 transition-colors"
              >
                <Laptop className="w-3.5 h-3.5 text-amber-400" />
                接入我的电脑（3 步向导）
              </button>
            </div>

            <div className="flex items-center justify-between gap-2 select-none">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-300 whitespace-nowrap">
                <Send className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                <span>待办与留档</span>
                <span className="font-mono tabular-nums text-amber-400">{pendingCount + recordedCount}</span>
              </div>
              <div className="inline-flex p-0.5 rounded bg-[#09090B] border border-zinc-800 text-[11px] shrink-0">
                <button
                  type="button"
                  onClick={() => setInboxFilter('all')}
                  className={`px-2 py-0.5 rounded whitespace-nowrap ${
                    effectiveInboxFilter === 'all' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                  }`}
                >
                  全部
                </button>
                <button
                  type="button"
                  onClick={() => setInboxFilter('pending')}
                  className={`px-2 py-0.5 rounded whitespace-nowrap ${
                    effectiveInboxFilter === 'pending' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                  }`}
                >
                  待办{pendingCount > 0 ? ` ${pendingCount}` : ''}
                </button>
                {totalRecordedHistory > 0 && (
                  <button
                    type="button"
                    onClick={() => setInboxFilter('recorded')}
                    className={`px-2 py-0.5 rounded whitespace-nowrap ${
                      effectiveInboxFilter === 'recorded' ? 'bg-zinc-800 text-amber-300' : 'text-zinc-500 hover:text-zinc-300'
                    }`}
                  >
                    留档{recordedCount > 0 ? ` ${recordedCount}` : ''}
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-2.5 flex-1 overflow-y-auto">
              {visibleTasks.length === 0 ? (
                <div className="py-10 text-center text-xs text-zinc-500 select-none">
                  {effectiveInboxFilter === 'recorded' ? '当前没有导入留档资料' : '当前没有待处理的修改意见'}
                </div>
              ) : (
                visibleTasks.slice(0, 40).map((t) => {
                  const isRecorded = isRecordedTask(t);
                  const targetFile = t.target?.file || '';
                  const stepLabel = t.step === 'UNASSIGNED' ? '留档资料' : t.step;
                  const actionLabel = ACTION_LABEL[t.action] || '协作记录';

                  if (isRecorded) {
                    return (
                      <div
                        key={t.id}
                        className={`p-3.5 rounded-lg border text-xs space-y-2 ${
                          t.status === 'pending'
                            ? 'bg-[#09090B] border-amber-500/35'
                            : 'bg-[#09090B]/50 border-zinc-800/70 opacity-65'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="font-medium text-zinc-100 truncate">
                              <span className="font-mono text-amber-400 mr-1.5">{stepLabel}</span>
                              {t.payload?.category || '导入资料'}
                            </div>
                            {targetFile && (
                              <div className="font-mono text-[11px] text-zinc-500 truncate mt-0.5" title={targetFile}>
                                {targetFile.split('/').pop()}
                              </div>
                            )}
                          </div>
                          <span
                            className={`shrink-0 text-[11px] font-medium ${
                              t.status === 'pending' ? 'text-amber-400' : 'text-emerald-400'
                            }`}
                          >
                            {t.status === 'pending' ? '留档' : t.payload?.mounted_to ? '已挂载' : '已确认'}
                          </span>
                        </div>

                        <p className="text-[11px] text-zinc-300 leading-relaxed break-words">
                          {t.payload?.mounted_to
                            ? `已归入：${t.payload.mounted_to}`
                            : t.payload?.usage_hint || t.payload?.note || '已完整留档，可随时查看或归入对应步骤'}
                        </p>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-2 border-t border-zinc-800/80 text-[11px]">
                          {targetFile && (
                            <button
                              type="button"
                              onClick={() =>
                                openPreviewFile(t.payload?.mounted_to || targetFile, t.payload?.category || targetFile)
                              }
                              className="inline-flex items-center gap-1 text-zinc-300 hover:text-zinc-100 underline underline-offset-2"
                            >
                              <FileSearch className="w-3 h-3 shrink-0" />
                              查看
                            </button>
                          )}
                          {t.status === 'pending' && (
                            <>
                              {targetFile && (
                                <button
                                  type="button"
                                  onClick={() => setMountTarget({ rel: targetFile, taskId: t.id })}
                                  className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 underline underline-offset-2"
                                >
                                  <FolderInput className="w-3 h-3 shrink-0" />
                                  归入资产
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  sendInbox(
                                    'integrate_recorded',
                                    { file: targetFile, originalRel: t.target?.originalRel },
                                    {
                                      instruction: `请读取留档文件 ${targetFile}（${t.payload?.category || '资料'}），将其中的有用内容吸收整合到 ${stepLabel === '留档资料' ? activeStep : stepLabel} 文档中。`,
                                    },
                                    stepLabel === '留档资料' ? activeStep : stepLabel,
                                  )
                                }
                                className="inline-flex items-center gap-1 text-amber-400 hover:text-amber-300 underline underline-offset-2"
                              >
                                <Bot className="w-3 h-3 shrink-0" />
                                交给助手整理
                              </button>
                              <button
                                type="button"
                                onClick={() => handleCompleteTask(t.id)}
                                className="text-zinc-400 hover:text-zinc-200 underline underline-offset-2"
                              >
                                标为已阅
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={t.id}
                      className={`p-3.5 rounded-lg border text-xs space-y-1.5 ${
                        t.status === 'pending'
                          ? 'bg-[#09090B] border-zinc-700'
                          : 'bg-[#09090B]/50 border-zinc-800/70 opacity-65'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-zinc-200 truncate min-w-0">
                          <span className="font-mono text-zinc-400 mr-1.5">{t.step}</span>
                          {actionLabel}
                        </span>
                        <span
                          className={`shrink-0 text-[11px] font-medium ${
                            t.status === 'pending' ? 'text-amber-400' : 'text-emerald-400'
                          }`}
                        >
                          {t.status === 'pending' ? '待处理' : '已完成'}
                        </span>
                      </div>
                      {targetFile && (
                        <div className="font-mono text-[11px] text-zinc-500 truncate" title={targetFile}>
                          {targetFile.split('/').pop()}
                        </div>
                      )}
                      <p className="text-zinc-300 leading-relaxed whitespace-pre-wrap break-words">
                        {t.payload?.instruction || t.payload?.fix_request || t.payload?.reason || t.payload?.note}
                      </p>
                      {t.status === 'pending' && (
                        <button
                          type="button"
                          onClick={() => handleCompleteTask(t.id)}
                          className="pt-1 text-[11px] text-zinc-400 hover:text-emerald-400 underline underline-offset-2"
                        >
                          标为已处理
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        </div>
      )}

      {topTab === 'ledger' && projData && <LedgerView projData={projData} />}
      {topTab === 'ledger' && !projData && (
        <div className="py-24 text-center text-xs text-zinc-500 select-none">请先新建或选择一个剧目查看流程台账</div>
      )}

      {topTab === 'audit' && projData && (
        <AuditView
          projData={projData}
          viewerMode={viewerMode}
          onJumpStep={(sid) => {
            setActiveStep(sid);
            setTopTab('workbench');
          }}
          onSyncLinkage={async (item: AssetLinkageItem) => {
            await sendInbox(
              'sync_asset_linkage',
              { file: item.downstreamFiles[0]?.rel || '04_视频/' },
              {
                reason: `同步参考图 ${item.entityLabel}`,
                instruction: `${item.suggestion}；涉及文件：${item.downstreamFiles.map((d) => d.rel).join('、')}`,
              },
            );
          }}
        />
      )}
      {topTab === 'audit' && !projData && (
        <div className="py-24 text-center text-xs text-zinc-500 select-none">请先新建或选择一个剧目查看审核记录</div>
      )}

      {topTab === 'guided' && !viewerMode && (
        <GuidedDirectorView
          projects={projects}
          activeProject={activeProject}
          onSelectProject={(name) => setActiveProject(name)}
          onProjectCreated={async (name) => {
            await loadMeta();
            setActiveProject(name);
            await loadProject(name);
          }}
          onSwitchToWorkbench={(stepId) => {
            if (stepId) setActiveStep(stepId);
            if (activeProject) void loadProject(activeProject);
            setTopTab('workbench');
          }}
          onNotify={notify}
        />
      )}

      {topTab === 'evolution' && <SkillEvolutionView onNotify={notify} />}

      {topTab === 'reverse' && (
        <ReverseLabView
          onNotify={notify}
          onOpenProject={async (projName) => {
            await loadMeta();
            setActiveProject(projName);
            await loadProject(projName);
            setActiveStep('S1');
            setTopTab('workbench');
          }}
        />
      )}

      {/* L2 剧情段落独立查看页已对普通用户关闭；导航、菜单、业务流程与 URL 直达均无入口。
          后端引擎、模型、历史结果与调试代码保留；仅内部诊断通过 ?debug_l2=1 显式挂载。 */}
      {debugL2 && (
        <div className="fixed inset-0 z-[70] bg-[#050507]">
          <L2StoryView onNotify={notify} />
        </div>
      )}

      {/* AI 调试通道配置弹窗 */}
      {aiChannelOpen && (
        <AiChannelConfigModal
          initialChannel={activeAiChannel}
          onSaved={(ch) => setAiChannelOverride(ch)}
          onClose={() => setAiChannelOpen(false)}
          onNotify={notify}
        />
      )}

      {/* 全局悬浮 AI 专业顾问（随 S1–S8 自动切换工种角色并统筹全剧） */}
      {!viewerMode && topTab === 'workbench' && activeProject && projData && (
        <>
          <StageAdvisorDrawer
            project={activeProject}
            stepId={activeStep}
            files={projData.files}
            aspectRatio={projData.aspectRatio}
            pendingLintCount={totalActiveAlerts}
            aiEngineLabel={
              activeAiChannel?.enabled
                ? `${activeAiChannel.label} · ${activeAiChannel.textModel}`
                : '未启用调试通道（可在更多中配置）'
            }
            onJumpStep={(sid) => setActiveStep(sid)}
            onSaveVersion={handleSaveVersion}
            onRefresh={() => loadProject(activeProject)}
            onNotify={notify}
            onOpenAiChannel={() => setAiChannelOpen(true)}
          />
          <SelectionAiToolbar
            project={activeProject}
            stepId={activeStep}
            disabled={viewerMode}
            onNotify={notify}
          />
        </>
      )}

      {/* 接入我的电脑 · 设置弹窗（3 步向导 + 折叠高级区） */}
      {settingsOpen && (
        <SettingsConnectModal
          sys={sys}
          activeProject={activeProject}
          projData={projData}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {/* 新建一部剧 / 导入本地剧目文件夹弹窗 */}
      {showNewModal && (
        <FolderImportModal
          activeProject={activeProject}
          initialAppendMode={appendImportMode}
          onClose={() => {
            setShowNewModal(false);
            setAppendImportMode(false);
          }}
          onCreateBlank={handleCreateBlankProject}
          onFolderImported={handleFolderImported}
        />
      )}

      {/* 留档资料 → 归入独立资产弹窗 */}
      {mountTarget && (
        <AssetReclassifyModal
          mode="mount"
          rel={mountTarget.rel}
          taskId={mountTarget.taskId}
          onClose={() => setMountTarget(null)}
          onSubmit={handleReclassify}
        />
      )}

      {/* 通过本步二次确认弹窗（防误触直接锁步） */}
      {approveConfirmOpen && stepMeta && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => !approvingStep && setApproveConfirmOpen(false)}
        >
          <div
            className="w-full max-w-md p-6 rounded-xl bg-[#111114] border border-emerald-700/60 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h3 className="text-base font-semibold text-zinc-100">
                确认通过 {stepMeta.id} {stepMeta.name}？
              </h3>
              <p className="text-xs text-zinc-400 leading-relaxed select-none">
                确认后将标记本步为「已完成」并写入审核记录
                {nextStepMeta ? `，随即进入下一步「${nextStepMeta.id} ${nextStepMeta.name}」` : ''}。
                之后如果还想调整，随时可以点「打回重做」。
              </p>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-zinc-800">
              <button
                type="button"
                disabled={approvingStep}
                onClick={() => setApproveConfirmOpen(false)}
                className="h-9 px-4 rounded-md border border-zinc-800 text-xs text-zinc-300 hover:bg-zinc-900"
              >
                再检查一下
              </button>
              <button
                type="button"
                disabled={approvingStep}
                onClick={async () => {
                  setApprovingStep(true);
                  try {
                    const ok = await sendInbox('approve_step', { file: stepMeta.dir }, { note: '人工确认通过' });
                    if (ok) setApproveConfirmOpen(false);
                  } finally {
                    setApprovingStep(false);
                  }
                }}
                className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:bg-zinc-800 text-white text-xs font-semibold"
              >
                {approvingStep && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {nextStepMeta ? '确认通过并进入下一步' : '确认终审完成'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 打回重做弹窗（全 8 步统一可用：进行中步骤可写返工意见或退回修改） */}
      {revertModalOpen && stepMeta && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => !revertingStep && setRevertModalOpen(false)}
        >
          <div
            className="w-full max-w-md p-6 rounded-xl bg-[#161822] border border-amber-500/50 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-zinc-100">
                打回重做 · {stepMeta.id} {stepMeta.name}
              </h3>
              <p className="text-xs text-zinc-400 leading-relaxed select-none">
                写下这一步需要重改的地方（可选），系统会记入协作信箱并将本步状态设为重做。
              </p>
            </div>
            <textarea
              value={revertNote}
              onChange={(e) => setRevertNote(e.target.value)}
              rows={3}
              placeholder="例：开篇冲突不够直接，重做一版更紧凑的"
              className="w-full rounded-md px-3 py-2 text-sm spotlight-input"
            />
            <div className="flex justify-end gap-2 pt-2 border-t border-zinc-800">
              <button
                type="button"
                disabled={revertingStep}
                onClick={() => setRevertModalOpen(false)}
                className="h-9 px-4 rounded-md border border-zinc-800 text-xs text-zinc-300 hover:bg-zinc-900"
              >
                取消
              </button>
              <button
                type="button"
                disabled={revertingStep}
                onClick={async () => {
                  setRevertingStep(true);
                  try {
                    const note = revertNote.trim();
                    if (note) {
                      await sendInbox(
                        'reject_and_revise',
                        { file: stepMeta.dir },
                        { reason: `${stepMeta.id} 打回重做`, fix_request: note },
                      );
                    }
                    await sendInbox('revert_step', { file: stepMeta.dir }, { note: note || '打回重做' });
                    setRevertModalOpen(false);
                  } finally {
                    setRevertingStep(false);
                  }
                }}
                className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 text-xs font-semibold"
              >
                {revertingStep && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                确认打回重做
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 跳过检查并记录原因弹窗（纯大白话，无 WAIVE 黑话） */}
      {waiveModal && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => setWaiveModal(false)}
        >
          <div
            className="w-full max-w-md p-6 rounded-xl bg-[#111114] border border-amber-500/50 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-base font-semibold text-amber-300">跳过检查并记录原因</h3>
                <p className="text-xs text-zinc-400 mt-1 leading-relaxed select-none">
                  本步还有未通过的检查项。如果确认要先往下推进，请写明原因和后续补齐计划，系统会自动记入审核记录。
                </p>
              </div>
            </div>
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-xs text-zinc-300">为什么要先跳过？（必填）</label>
                <input
                  value={waiveForm.reason}
                  onChange={(e) => setWaiveForm({ ...waiveForm, reason: e.target.value })}
                  placeholder="例：先快速试跑大纲，晚点再补齐发行节奏"
                  className="w-full h-9 rounded-md px-3 text-sm spotlight-input"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-zinc-300">可能影响什么？（必填）</label>
                <input
                  value={waiveForm.risk}
                  onChange={(e) => setWaiveForm({ ...waiveForm, risk: e.target.value })}
                  placeholder="例：后续分集时长可能需要再微调"
                  className="w-full h-9 rounded-md px-3 text-sm spotlight-input"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-zinc-300">计划什么时候补齐</label>
                <input
                  value={waiveForm.fixBy}
                  onChange={(e) => setWaiveForm({ ...waiveForm, fixBy: e.target.value })}
                  placeholder="例：写完第 1 集后补齐"
                  className="w-full h-9 rounded-md px-3 text-sm spotlight-input"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-zinc-800">
              <button
                type="button"
                onClick={() => setWaiveModal(false)}
                className="h-9 px-4 rounded-md border border-zinc-800 text-xs text-zinc-300 hover:bg-zinc-900"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!waiveForm.reason.trim() || !waiveForm.risk.trim()}
                onClick={async () => {
                  const ok = await sendInbox('waive_step', { file: stepMeta?.dir }, waiveForm);
                  if (ok) setWaiveModal(false);
                }}
                className="h-9 px-4 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold"
              >
                确认跳过并进入下一步
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 删除并清空当前剧目确认弹窗 */}
      {deleteConfirmOpen && activeProject && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => !deletingProject && setDeleteConfirmOpen(false)}
        >
          <div
            className="w-full max-w-md p-6 rounded-xl bg-[#111114] border border-rose-900/80 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h3 className="text-base font-semibold text-rose-400">删除剧目 {activeProject}</h3>
              <p className="text-xs text-zinc-400 leading-relaxed select-none">
                将删除该剧目下的全部立项、剧本、图片、分镜与视频（共{' '}
                <span className="font-mono text-zinc-200">{projData?.files?.length || 0}</span> 个文件），此操作不可撤销。如需保留请先打包下载。
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-800">
              <button
                type="button"
                onClick={handleDownloadProject}
                className="h-9 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-[#09090B] hover:bg-zinc-900 text-xs text-zinc-200"
              >
                <Download className="w-3.5 h-3.5 text-amber-400" />
                先打包备份
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={deletingProject}
                  onClick={() => setDeleteConfirmOpen(false)}
                  className="h-9 px-4 rounded-md border border-zinc-800 text-xs text-zinc-300 hover:bg-zinc-900"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={deletingProject}
                  onClick={handleDeleteProject}
                  className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md bg-rose-600 hover:bg-rose-500 disabled:bg-zinc-800 disabled:text-zinc-500 text-xs font-semibold text-white"
                >
                  {deletingProject && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  确认删除
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 留档文件快速预览弹窗（.md 走 MarkdownRenderer，杜绝源码裸奔） */}
      {previewFile && (
        <div
          className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4"
          onClick={() => setPreviewFile(null)}
        >
          <div
            className="w-full max-w-3xl max-h-[85vh] flex flex-col rounded-xl bg-[#111114] border border-zinc-800 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-zinc-800 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-zinc-100 truncate">{previewFile.title}</div>
                <div className="font-mono text-[11px] text-zinc-500 truncate mt-0.5">{previewFile.rel}</div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(previewFile.rel);
                    notify('已复制文件名');
                  }}
                  className="h-8 px-2.5 inline-flex items-center gap-1 rounded border border-zinc-700 bg-[#09090B] hover:bg-zinc-800 text-xs text-zinc-200"
                >
                  <Copy className="w-3.5 h-3.5" />
                  复制路径
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewFile(null)}
                  aria-label="关闭预览"
                  className="h-8 w-8 inline-flex items-center justify-center rounded border border-zinc-800 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-5 overflow-auto flex-1 bg-[#09090B]">
              {previewFile.loading ? (
                <div className="py-16 flex items-center justify-center gap-2 text-xs text-zinc-400">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  正在读取文件…
                </div>
              ) : previewFile.error ? (
                <div className="py-12 text-center text-xs text-rose-400">{previewFile.error}</div>
              ) : previewFile.kind === 'markdown' ? (
                <MarkdownRenderer content={previewFile.content || '（空文件）'} readOnly />
              ) : previewFile.kind === 'text' ? (
                <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-zinc-200">
                  {previewFile.content || '（空文件）'}
                </pre>
              ) : previewFile.kind === 'image' ? (
                <div className="flex justify-center">
                  <img
                    src={mediaUrl(activeProject, previewFile.rel)}
                    alt={previewFile.rel}
                    referrerPolicy="no-referrer"
                    className="max-h-[65vh] rounded border border-zinc-800 object-contain"
                  />
                </div>
              ) : previewFile.kind === 'video' ? (
                <video
                  controls
                  className="w-full max-h-[65vh] rounded bg-black"
                  src={mediaUrl(activeProject, previewFile.rel)}
                />
              ) : previewFile.kind === 'audio' ? (
                <div className="py-10 flex flex-col items-center gap-3">
                  <audio controls className="w-full max-w-md" src={mediaUrl(activeProject, previewFile.rel)} />
                  <span className="text-xs font-mono text-zinc-400">{previewFile.rel}</span>
                </div>
              ) : (
                <div className="py-12 text-center space-y-2">
                  <p className="text-xs text-zinc-300">该格式暂不支持浏览器内直接预览，已完整保存。</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-md bg-zinc-100 text-zinc-950 text-xs font-medium shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}
