import { useEffect, useState, useCallback } from 'react';
import {
  FolderPlus,
  CheckCircle2,
  AlertTriangle,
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
  Menu,
  PanelLeft,
  PanelRight,
  ChevronDown,
} from 'lucide-react';
import {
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
import CanvasBoard from './components/CanvasBoard.tsx';
import ProjectProgressBoard from './components/ProjectProgressBoard.tsx';
import FolderImportModal from './components/FolderImportModal.tsx';
import AssetReclassifyModal from './components/AssetReclassifyModal.tsx';
import { DocWorkspace, StoryboardCsvView, VideoGalleryView } from './components/StepWorkspaces.tsx';
import { LedgerView, AuditView, McpGuideView } from './components/LedgerAndMcpViews.tsx';
import type { AssetLinkageItem, ProjectDetail, ProjectSummary, S7Protocol, SystemInfo } from './types.ts';

type TopTab = 'workbench' | 'ledger' | 'audit' | 'mcp';

interface PreviewFileState {
  rel: string;
  title: string;
  kind: 'text' | 'image' | 'video' | 'audio' | 'other';
  content?: string;
  loading?: boolean;
  error?: string;
}

export default function App() {
  const params = new URLSearchParams(window.location.search);
  const initialViewer = params.get('mode') === 'viewer';
  const urlProject = params.get('project') || '';

  const [viewerMode, setViewerMode] = useState(initialViewer);
  const [topTab, setTopTab] = useState<TopTab>('workbench');
  const [sys, setSys] = useState<SystemInfo | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProject, setActiveProject] = useState(urlProject);
  const [projData, setProjData] = useState<ProjectDetail | null>(null);
  const [activeStep, setActiveStep] = useState(initialViewer ? 'S8' : 'S4');
  const [activeEpisode, setActiveEpisode] = useState<string>('ALL');
  const [inboxFilter, setInboxFilter] = useState<'all' | 'pending' | 'recorded'>('all');

  const [showNewModal, setShowNewModal] = useState(false);
  const [appendImportMode, setAppendImportMode] = useState(false);
  const [previewFile, setPreviewFile] = useState<PreviewFileState | null>(null);
  const [mountTarget, setMountTarget] = useState<{ rel: string; taskId: string } | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deletingProject, setDeletingProject] = useState(false);

  const [navMenuOpen, setNavMenuOpen] = useState(false);
  const [stepsDrawerOpen, setStepsDrawerOpen] = useState(false);
  const [inboxDrawerOpen, setInboxDrawerOpen] = useState(false);

  const [waiveModal, setWaiveModal] = useState(false);
  const [waiveForm, setWaiveForm] = useState({ reason: '', risk: '', fixBy: '下个版本补齐' });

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
    if (activeProject) {
      loadProject(activeProject).catch(() => {});
    }
  }, [activeProject, loadProject]);

  // 实时监听本地剧库变更并热更新
  useEffect(() => {
    return subscribeEvents((evt) => {
      loadMeta().catch(() => {});
      if (evt.name && evt.name === activeProject && !evt.rel) {
        // 可能来自删除事件，重新校验当前剧目
        loadProject(activeProject).catch(() => setProjData(null));
        return;
      }
      if (activeProject && (!evt.project || evt.project === activeProject)) {
        loadProject(activeProject).catch(() => {});
        if (evt.rel) notify(`已热更新：${evt.rel}`);
      }
    });
  }, [activeProject, loadMeta, loadProject, notify]);

  const steps = sys?.steps || [];
  const stepMeta = steps.find((s) => s.id === activeStep);
  const stepLint = projData?.lintReports?.[activeStep] || { step: activeStep, passed: true, issues: [] };
  const dirKey = stepMeta?.dir?.split('/')[0] || '00_立项';
  const rawStepFiles = projData?.byDir?.[dirKey] || [];
  const episodes = projData?.episodes || [];
  const isEpisodeScopedStep = ['S3', 'S5', 'S6', 'S7', 'S8'].includes(activeStep);
  const stepFiles =
    isEpisodeScopedStep && activeEpisode !== 'ALL'
      ? (() => {
          const epNum = Number(activeEpisode.replace(/^EP0*/i, ''));
          const epRe = new RegExp(`(?:^|[\\/_-])ep0*${epNum}(?=$|[\\/_.\\-])`, 'i');
          const matched = rawStepFiles.filter((f) => epRe.test(f.rel));
          return matched;
        })()
      : rawStepFiles;
  const linkageAlerts = (projData?.assetLinkage?.items || []).filter((it) => it.status !== 'synced');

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

  async function handleCreateBlankProject(name: string, initialScript: string) {
    const res = await apiPost<{ ok: boolean; name: string; currentStep: string }>('/api/projects', {
      name,
      initialScript,
    });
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
        ? `，立项回填 ${res.summary.extractedPitchFields.length} 项字段`
        : '';
    const prefix = res.appended ? `已向 ${res.name} 追加导入` : `已无损导入 ${res.name}`;
    notify(
      `${prefix}：归入步骤 ${res.summary.matchedCount} 项，遗留资料留档 ${res.summary.recordedCount} 项${pitchInfo}`,
    );
  }

  async function handleReclassify(payload: ReclassifyPayload) {
    if (!activeProject) return;
    const r = await apiReclassifyFile(activeProject, payload);
    await loadProject(activeProject);
    notify(`已更新归属：${r.newRel}`);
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
      notify(`已彻底删除并清空剧目 ${target}`);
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
      setPreviewFile({ rel, title, kind: 'text', loading: true });
      try {
        const d = await apiGet<{ rel: string; content: string }>(
          `/api/projects/${encodeURIComponent(activeProject)}/file?rel=${encodeURIComponent(rel)}`,
        );
        setPreviewFile({ rel, title, kind: 'text', content: d.content, loading: false });
      } catch (e) {
        setPreviewFile({
          rel,
          title,
          kind: 'text',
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
  ) {
    if (!activeProject) return;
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
        notify(`${stepToUse} 已通过人工终审，解锁下一步`);
      } else if (action === 'waive_step') {
        notify(`${stepToUse} 已登记人工 WAIVE 放行`);
      } else if (action === 'integrate_recorded') {
        setInboxFilter('pending');
        notify('已派发给 Agent 吸收整理该留档文件');
      } else {
        notify('指令已写入 .pipeline/inbox.json，等待 Agent 执行');
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : '提交失败');
    }
  }

  async function handleCompleteTask(taskId: string) {
    if (!activeProject) return;
    await apiPost(`/api/projects/${encodeURIComponent(activeProject)}/inbox/${encodeURIComponent(taskId)}/complete`, {});
    await loadProject(activeProject);
    notify('已将该指令标为完成');
  }

  async function handleSaveVersion(rel: string, content: string, stepId: string, reason: string) {
    if (!activeProject) return;
    const r = await apiPost<{ ok: boolean; newRel: string }>(
      `/api/projects/${encodeURIComponent(activeProject)}/file/save-version`,
      { rel, content, stepId, reason },
    );
    await loadProject(activeProject);
    notify(`已存新版本：${r.newRel}`);
  }

  async function handleStar(groupKey: string, rel: string) {
    if (!activeProject) return;
    await apiPost(`/api/projects/${encodeURIComponent(activeProject)}/star`, {
      groupKey,
      rel,
      stepId: activeStep,
    });
    await loadProject(activeProject);
    notify(`已选定 ★采用：${rel.split('/').pop()}，并登记下游待复审`);
  }

  async function handleUpload(targetDir: string, file: File) {
    if (!activeProject) return;
    try {
      await apiUpload(activeProject, targetDir, file);
      await loadProject(activeProject);
      notify(`已同步至 ${targetDir}/${file.name}`);
    } catch (e) {
      notify(e instanceof Error ? e.message : '上传失败');
    }
  }

  async function handleSwitchS7Protocol(protocol: S7Protocol) {
    if (!activeProject) return;
    await apiPost(`/api/projects/${encodeURIComponent(activeProject)}/protocol`, { protocol });
    await loadProject(activeProject);
    notify(
      protocol === 'doubao-five-part'
        ? '已切换至豆包五段式协议（已放开 200 字限制并同步简报）'
        : '已切换至通用精简双轨协议（单镜 ≤200 / 多镜 ≤400 字）',
    );
  }

  function copyShareLink() {
    const base = window.location.origin;
    const url = `${base}/?project=${encodeURIComponent(activeProject)}&mode=viewer`;
    navigator.clipboard.writeText(url);
    setCopiedShare(true);
    setTimeout(() => setCopiedShare(false), 2000);
    notify('已复制全员只读审片链接');
  }

  const NAV_ITEMS: [TopTab, string][] = [
    ['workbench', '导演工作台'],
    ['ledger', '流程台账'],
    ['audit', '审核记录'],
    ['mcp', 'Agent 技能包'],
  ];
  const activeNavLabel = NAV_ITEMS.find(([id]) => id === topTab)?.[1] || '导演工作台';
  const agentStatus = projData?.outbox?.status || 'idle';

  const renderStepsSidebarContent = (onPicked?: () => void) => (
    <>
      <div className="space-y-1 select-none">
        <div className="px-2.5 pb-2 text-xs text-zinc-500 font-medium">
          制片八步流 · {viewerMode ? '只读预览' : '单步单交付'}
        </div>
        {steps.map((s) => {
          const gate = projData?.state?.stepGates?.[s.id];
          const lintCount = projData?.lintReports?.[s.id]?.issues?.length || 0;
          const isActive = activeStep === s.id;

          return (
            <button
              key={s.id}
              onClick={() => {
                setActiveStep(s.id);
                onPicked?.();
              }}
              className={`w-full text-left px-3 py-2.5 rounded-md border transition-colors ${
                isActive
                  ? 'bg-zinc-900 border-zinc-700 text-zinc-100'
                  : 'bg-transparent border-transparent text-zinc-400 hover:bg-zinc-900/50 hover:text-zinc-200'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium whitespace-nowrap">
                  <span className="font-mono text-xs text-zinc-500 mr-1.5">{s.id}</span>
                  {s.name}
                </span>
                {gate === 'PASS' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                ) : gate === 'WAIVE' ? (
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                ) : lintCount > 0 ? (
                  <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                ) : null}
              </div>
              <div className="mt-1 flex items-center gap-1.5 text-[11px] text-zinc-500">
                <span>{s.mode}</span>
                <span aria-hidden="true">·</span>
                <span
                  className={
                    gate === 'PASS'
                      ? 'text-emerald-400'
                      : gate === 'WAIVE'
                        ? 'text-amber-400'
                        : lintCount > 0
                          ? 'text-rose-400'
                          : 'text-zinc-500'
                  }
                >
                  {gate === 'PASS'
                    ? '已锁定'
                    : gate === 'WAIVE'
                      ? 'WAIVE'
                      : lintCount > 0
                        ? `${lintCount} 项待修`
                        : '进行中'}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* 底部目录与预览共享工具 */}
      <div className="pt-4 mt-4 border-t border-zinc-800 space-y-2.5 text-xs select-none">
        <div className="text-zinc-400 leading-relaxed">
          <div className="text-zinc-300 font-medium">
            {sys?.root.isPrimary ? '主剧库已挂载' : '本地沙盒剧库'}
          </div>
          <div className="font-mono text-[11px] text-zinc-500 truncate mt-0.5" title={sys?.root.activeRoot}>
            {sys?.root.activeRoot}
          </div>
        </div>
        {activeProject && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <button
                onClick={copyShareLink}
                className="flex-1 h-8 px-2.5 inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-800 bg-[#09090B] hover:bg-zinc-900 text-xs text-zinc-200 whitespace-nowrap"
              >
                {copiedShare ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Share2 className="w-3.5 h-3.5" />}
                {copiedShare ? '已复制链接' : '审片链接'}
              </button>
              <button
                onClick={() => {
                  setViewerMode(!viewerMode);
                  if (!viewerMode) setActiveStep('S8');
                  onPicked?.();
                }}
                title="切换全员只读审片视角"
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
                  title="删除并清空当前剧本及所有关联资产"
                  className="h-8 px-2.5 inline-flex items-center justify-center gap-1 rounded-md border border-zinc-800 bg-[#09090B] hover:bg-rose-950/60 hover:border-rose-800 text-xs text-zinc-400 hover:text-rose-300 whitespace-nowrap transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  删除
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden flex flex-col bg-[#09090B] text-zinc-100">
      {/* 严格 3 区顶栏：品牌+剧目面包屑 — 4个单行导航（窄屏折叠菜单可达） — 1个主按钮 */}
      <header className="h-14 px-3 sm:px-6 border-b border-zinc-800/90 bg-[#09090B] flex items-center justify-between gap-3 sm:gap-6 sticky top-0 z-30 select-none">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <span className="text-sm font-bold tracking-tight text-zinc-100 whitespace-nowrap shrink-0">
            AI 短剧导演台
          </span>
          <span className="text-zinc-700" aria-hidden="true">/</span>
          <select
            aria-label="选择当前短剧项目"
            value={activeProject}
            onChange={(e) => setActiveProject(e.target.value)}
            className="h-8 max-w-[140px] sm:max-w-[200px] bg-[#111114] border border-zinc-800 rounded-md px-2 text-xs font-medium text-zinc-100 truncate focus:outline-none focus:border-amber-500"
          >
            {projects.length === 0 && <option value="">暂无剧目</option>}
            {projects.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        {/* 宽屏：4个单行主导航 */}
        <nav className="hidden lg:flex items-center gap-6 text-xs font-medium">
          {NAV_ITEMS.map(([id, label]) => (
            <button
              key={id}
              onClick={() => setTopTab(id)}
              className={`h-14 inline-flex items-center border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                topTab === id
                  ? 'border-amber-500 text-zinc-100'
                  : 'border-transparent text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        {/* 窄屏（含 750px 预览）：下拉导航菜单，确保 4 个入口全部可达 */}
        <div className="relative lg:hidden shrink-0">
          <button
            type="button"
            onClick={() => setNavMenuOpen((v) => !v)}
            aria-expanded={navMenuOpen}
            aria-label="切换导演台视图"
            className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-[#111114] hover:bg-zinc-900 text-xs font-medium text-zinc-100 whitespace-nowrap"
          >
            <Menu className="w-3.5 h-3.5 text-amber-400" />
            <span>{activeNavLabel}</span>
            <ChevronDown className="w-3 h-3 text-zinc-400" />
          </button>
          {navMenuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setNavMenuOpen(false)} />
              <div className="absolute right-0 mt-1.5 z-50 w-44 rounded-lg border border-zinc-700 bg-[#111114] shadow-2xl py-1">
                {NAV_ITEMS.map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setTopTab(id);
                      setNavMenuOpen(false);
                    }}
                    className={`w-full text-left px-3.5 py-2 text-xs transition-colors flex items-center justify-between ${
                      topTab === id
                        ? 'bg-zinc-800/90 text-amber-300 font-semibold'
                        : 'text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100'
                    }`}
                  >
                    <span>{label}</span>
                    {topTab === id && <Check className="w-3.5 h-3.5 text-amber-400" />}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {!viewerMode ? (
            <button
              onClick={() => {
                setAppendImportMode(false);
                setShowNewModal(true);
              }}
              className="h-9 px-3 sm:px-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">导入文件夹 / 新建</span>
              <span className="sm:hidden">导入/新建</span>
            </button>
          ) : (
            <button
              onClick={() => setViewerMode(false)}
              className="h-9 px-3 sm:px-4 inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-100 text-xs font-medium whitespace-nowrap shrink-0"
            >
              退出只读审片
            </button>
          )}
        </div>
      </header>

      {/* 工作台视图（响应式断点：>=1280px 三栏，1024-1279px 左+中+右抽屉，<1024px 全宽主区+双抽屉） */}
      {topTab === 'workbench' && (
        <div className="flex-1 flex min-h-0 w-full max-w-full overflow-x-hidden">
          {/* 左侧：S1–S8 步骤条（>=1024px 常驻，窄屏通过顶部按钮呼出抽屉） */}
          <aside className="hidden lg:flex lg:w-56 xl:w-60 border-r border-zinc-800/90 bg-[#111114] p-4 flex-col justify-between shrink-0 overflow-y-auto">
            {renderStepsSidebarContent()}
          </aside>

          {/* 中央：当前步骤主工作区（min-w-0 + overflow-x-hidden 杜绝宽表挤压崩塌） */}
          <main className="flex-1 min-w-0 w-full max-w-full overflow-y-auto overflow-x-hidden p-4 sm:p-6 space-y-6">
            {!activeProject || !projData ? (
              <div className="py-24 text-center space-y-3 select-none">
                <p className="text-sm text-zinc-300">尚未选择剧目</p>
                <button
                  onClick={() => setShowNewModal(true)}
                  className="h-9 px-4 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold"
                >
                  新建第一部短剧
                </button>
              </div>
            ) : (
              <>
                {/* 窄屏/中屏抽屉快捷条（xl 以上自动隐藏） */}
                <div className="flex xl:hidden flex-wrap items-center justify-between gap-2 pb-1 select-none">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setStepsDrawerOpen(true)}
                      className="lg:hidden h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-[#111114] hover:bg-zinc-900 text-xs text-zinc-200 whitespace-nowrap"
                    >
                      <PanelLeft className="w-3.5 h-3.5 text-amber-400" />
                      步骤列表 ({activeStep})
                    </button>
                    {!viewerMode && (
                      <button
                        type="button"
                        onClick={() => setInboxDrawerOpen(true)}
                        className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-[#111114] hover:bg-zinc-900 text-xs text-zinc-200 whitespace-nowrap"
                      >
                        <PanelRight className="w-3.5 h-3.5 text-amber-400" />
                        协作信箱
                        {pendingCount + recordedCount > 0 && (
                          <span className="font-mono tabular-nums text-amber-400 font-semibold">
                            {pendingCount + recordedCount}
                          </span>
                        )}
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setTopTab('mcp')}
                    className="text-[11px] text-zinc-400 hover:text-amber-300 underline underline-offset-2 whitespace-nowrap"
                  >
                    Agent 状态：{agentStatus} · 接入指引 →
                  </button>
                </div>

                {/* 顶部项目整体进度看板（S1–S8 分段进度条 + 待处理任务汇总） */}
                <ProjectProgressBoard
                  steps={steps}
                  projData={projData}
                  activeStep={activeStep}
                  viewerMode={viewerMode}
                  onSelectStep={(stepId) => setActiveStep(stepId)}
                  onFocusPendingInbox={() => {
                    setInboxFilter('pending');
                    if (window.innerWidth < 1280) setInboxDrawerOpen(true);
                    notify('已筛选协作信箱中的待处理指令');
                  }}
                  onFocusRecordedInbox={() => {
                    setInboxFilter('recorded');
                    if (window.innerWidth < 1280) setInboxDrawerOpen(true);
                    notify('已筛选协作信箱中的导入留档记录');
                  }}
                />

                {/* 本步交付闭集头 ＋ 人工审核闸门按钮（统一 select-none 只读基线） */}
                <div className="pb-5 border-b border-zinc-800 flex flex-wrap items-start justify-between gap-4 select-none">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-baseline gap-2.5">
                      <h1 className="text-xl font-semibold text-zinc-100">
                        {stepMeta?.id} {stepMeta?.name}
                      </h1>
                      <span className="text-xs text-zinc-500">{stepMeta?.mode}模式</span>
                      <span className="text-zinc-700" aria-hidden="true">·</span>
                      <span className="text-xs font-mono text-zinc-400">{stepMeta?.dir}/</span>
                    </div>
                    <p className="text-xs text-zinc-400">本步交付闭集：{stepMeta?.deliver}</p>
                    {isEpisodeScopedStep && episodes.length > 0 && (
                      <div className="pt-2 flex flex-wrap items-center gap-2">
                        <span className="text-[11px] text-zinc-500">分集视图</span>
                        <div className="inline-flex p-0.5 rounded-md bg-[#111114] border border-zinc-800">
                          <button
                            type="button"
                            onClick={() => setActiveEpisode('ALL')}
                            className={`px-2.5 py-1 rounded text-[11px] font-mono transition-colors whitespace-nowrap ${
                              activeEpisode === 'ALL'
                                ? 'bg-zinc-800 text-zinc-100 font-medium'
                                : 'text-zinc-400 hover:text-zinc-200'
                            }`}
                          >
                            全剧 ({rawStepFiles.length})
                          </button>
                          {episodes.map((ep) => (
                            <button
                              key={ep}
                              type="button"
                              onClick={() => setActiveEpisode(ep)}
                              className={`px-2.5 py-1 rounded text-[11px] font-mono transition-colors whitespace-nowrap ${
                                activeEpisode === ep
                                  ? 'bg-amber-500 text-zinc-950 font-semibold'
                                  : 'text-zinc-400 hover:text-zinc-200'
                              }`}
                            >
                              {ep}
                            </button>
                          ))}
                        </div>
                        {activeEpisode !== 'ALL' && (
                          <span className="text-[11px] font-mono text-zinc-500 tabular-nums">
                            当前筛选命中 {stepFiles.length} 个文件
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {!viewerMode && (
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <div className="flex items-center gap-2">
                        {!stepLint.passed && (
                          <button
                            onClick={() => setWaiveModal(true)}
                            className="h-9 px-3.5 rounded-md border border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 text-xs font-medium whitespace-nowrap"
                          >
                            人工 WAIVE 放行
                          </button>
                        )}
                        <button
                          disabled={!stepLint.passed}
                          title={
                            stepLint.passed
                              ? '机审已通过，可锁定本步并解锁下一步'
                              : `当前有 ${stepLint.issues.length} 条机审红灯未修，需修完或点左侧「人工 WAIVE 放行」`
                          }
                          onClick={() => sendInbox('approve_step', { file: stepMeta?.dir }, { note: '人工终审通过' })}
                          className={`h-9 px-4 rounded-md text-xs font-semibold whitespace-nowrap transition-colors ${
                            stepLint.passed
                              ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                              : 'bg-zinc-800 text-zinc-400 cursor-not-allowed'
                          }`}
                        >
                          终审 PASS → 下一步
                        </button>
                      </div>
                      {!stepLint.passed && (
                        <span className="text-[11px] text-rose-400/90">
                          PASS 已锁定：请先修完下方 {stepLint.issues.length} 条机审项或点击 WAIVE
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* 16-审核.md 机审拦截清单 */}
                {stepLint.issues.length > 0 && (
                  <div className="p-4 rounded-lg border border-rose-900/80 bg-rose-950/20 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-semibold text-rose-300">
                        <ShieldAlert className="w-4 h-4" />
                        机审闸门拦截：{stepLint.issues.length} 条硬规则未过
                        {stepLint.checkedFiles && stepLint.checkedFiles.length > 1
                          ? `（已批量核查 ${stepLint.checkedFiles.length} 个最新版本）`
                          : '（不过审不放行）'}
                      </div>
                      {!viewerMode && (
                        <button
                          onClick={() =>
                            sendInbox(
                              'reject_and_revise',
                              { file: stepLint.issues[0].loc },
                              {
                                reason: `机审 ${stepLint.issues.length} 项未过`,
                                fix_request: stepLint.issues
                                  .map((i) => `[${i.code}] ${i.loc}: ${i.problem} -> ${i.fix}`)
                                  .join('\n'),
                              },
                            )
                          }
                          className="h-8 px-3 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium whitespace-nowrap"
                        >
                          打包退回反重力修
                        </button>
                      )}
                    </div>
                    <div className="divide-y divide-rose-950/80">
                      {stepLint.issues.map((it, i) => (
                        <div key={i} className="py-2 text-xs space-y-0.5">
                          <div className="flex flex-wrap items-baseline gap-2">
                            <span className="font-mono font-semibold text-rose-400">FAIL {it.code}</span>
                            <span className="font-mono text-zinc-400">{it.loc}</span>
                            <span className="text-zinc-100">{it.problem}</span>
                          </div>
                          <div className="text-zinc-400">改法：{it.fix}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* S4 资产锁 → S5/S6/S7 下游引用与变更波及提示条 */}
                {['S5', 'S6', 'S7'].includes(activeStep) && linkageAlerts.length > 0 && (
                  <div className="p-4 rounded-lg border border-amber-800/70 bg-amber-950/20 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
                        <Link2 className="w-4 h-4 shrink-0" />
                        资产锁波及联动：检测到 {linkageAlerts.length} 项上游资产未锁或已更新
                      </div>
                      {!viewerMode && (
                        <button
                          type="button"
                          onClick={() =>
                            sendInbox(
                              'sync_asset_linkage',
                              { file: stepMeta?.dir || '04_视频/' },
                              {
                                reason: `S4 资产锁波及同步（${linkageAlerts.length} 项）`,
                                instruction: linkageAlerts
                                  .map(
                                    (it) =>
                                      `[${it.status === 'unlocked' ? '未锁★' : '上游已改'}] ${it.entityLabel}（最新★：${it.starRel || '未锁'}）-> 波及：${it.downstreamFiles.map((d) => d.rel).join('、')}`,
                                  )
                                  .join('\n'),
                              },
                            )
                          }
                          className="h-8 px-3 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold whitespace-nowrap shrink-0"
                        >
                          派发 Agent 按最新 ★ 资产同步复核
                        </button>
                      )}
                    </div>
                    <div className="divide-y divide-amber-900/40">
                      {linkageAlerts.map((item) => (
                        <div key={item.entityKey} className="py-2 flex flex-wrap items-baseline justify-between gap-2 text-xs">
                          <div className="space-y-0.5">
                            <div className="flex flex-wrap items-baseline gap-2">
                              <span
                                className={
                                  item.status === 'unlocked'
                                    ? 'font-mono font-semibold text-rose-400'
                                    : 'font-mono font-semibold text-amber-400'
                                }
                              >
                                {item.status === 'unlocked' ? '未锁 ★' : '上游已改'}
                              </span>
                              <span className="font-mono text-zinc-100">{item.entityLabel}</span>
                              <span className="text-zinc-500" aria-hidden="true">·</span>
                              <span className="text-zinc-300">{item.suggestion}</span>
                            </div>
                            <div className="font-mono text-[11px] text-zinc-500">
                              波及：{item.downstreamFiles.map((d) => `${d.step} ${d.rel}`).join(' · ')}
                            </div>
                          </div>
                          {item.status === 'unlocked' && (
                            <button
                              type="button"
                              onClick={() => setActiveStep('S4')}
                              className="text-xs text-amber-400 hover:text-amber-300 underline underline-offset-2 whitespace-nowrap shrink-0"
                            >
                              去 S4 锁定参考图
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* 按 S1–S8 切换对应工作台 */}
                {['S1', 'S2', 'S3'].includes(activeStep) && (
                  <DocWorkspace
                    project={activeProject}
                    stepId={activeStep}
                    files={stepFiles}
                    agentStatus={agentStatus}
                    viewerMode={viewerMode}
                    s1Decisions={sys?.s1Decisions}
                    onSaveVersion={handleSaveVersion}
                    onRequestRevise={(file, fix) =>
                      sendInbox('reject_and_revise', { file }, { reason: '人工审稿退回', fix_request: fix })
                    }
                    onOpenMcpGuide={() => setTopTab('mcp')}
                    onNotify={notify}
                    onRefresh={() => loadProject(activeProject)}
                  />
                )}

                {activeStep === 'S4' && (
                  <div className="space-y-8">
                    <CanvasBoard
                      project={activeProject}
                      stepId="S4"
                      files={stepFiles}
                      stars={projData.state.stars || {}}
                      assetMeta={projData.state.assetMeta || {}}
                      aspectRatio={projData.aspectRatio}
                      aspectLabel={projData.aspectLabel}
                      agentStatus={agentStatus}
                      viewerMode={viewerMode}
                      onStar={handleStar}
                      onReject={(rel, fix) =>
                        sendInbox('reject_and_revise', { file: rel }, { reason: '资产参考图退回', fix_request: fix })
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
                      onOpenMcpGuide={() => setTopTab('mcp')}
                    />
                    <div className="pt-6 border-t border-zinc-800/80 space-y-3">
                      <h3 className="text-base font-semibold text-zinc-100 select-none">资产文字锁与清单</h3>
                      <DocWorkspace
                        project={activeProject}
                        stepId="S4"
                        files={stepFiles}
                        agentStatus={agentStatus}
                        viewerMode={viewerMode}
                        onSaveVersion={handleSaveVersion}
                        onRequestRevise={(file, fix) =>
                          sendInbox('reject_and_revise', { file }, { reason: '资产清单修订', fix_request: fix })
                        }
                        onOpenMcpGuide={() => setTopTab('mcp')}
                        onNotify={notify}
                        onRefresh={() => loadProject(activeProject)}
                      />
                    </div>
                  </div>
                )}

                {activeStep === 'S5' && (
                  <StoryboardCsvView
                    project={activeProject}
                    files={stepFiles}
                    agentStatus={agentStatus}
                    viewerMode={viewerMode}
                    onSaveVersion={handleSaveVersion}
                    onRequestRevise={(file, fix) =>
                      sendInbox('reject_and_revise', { file }, { reason: '分镜表镜级人工批注打回', fix_request: fix })
                    }
                    onOpenMcpGuide={() => setTopTab('mcp')}
                  />
                )}

                {activeStep === 'S6' && (
                  <CanvasBoard
                    project={activeProject}
                    stepId="S6"
                    files={stepFiles.filter((f) => f.rel.startsWith('03_分镜/图/'))}
                    stars={projData.state.stars || {}}
                    assetMeta={projData.state.assetMeta || {}}
                    aspectRatio={projData.aspectRatio}
                    aspectLabel={projData.aspectLabel}
                    agentStatus={agentStatus}
                    viewerMode={viewerMode}
                    onStar={handleStar}
                    onReject={(rel, fix) =>
                      sendInbox('reject_and_revise', { file: rel }, { reason: '分镜关键帧退回', fix_request: fix })
                    }
                    onRequestGen={(instruction) =>
                      sendInbox('request_generate', { file: '03_分镜/图/' }, { instruction })
                    }
                    onUpload={handleUpload}
                    onReclassify={handleReclassify}
                    onOpenMcpGuide={() => setTopTab('mcp')}
                  />
                )}

                {activeStep === 'S7' && (
                  <div className="space-y-8">
                    <DocWorkspace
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
                      onRequestRevise={(file, fix) =>
                        sendInbox('reject_and_revise', { file }, { reason: '视频提示词修订', fix_request: fix })
                      }
                      onOpenMcpGuide={() => setTopTab('mcp')}
                      onNotify={notify}
                      onRefresh={() => loadProject(activeProject)}
                    />
                    <VideoGalleryView
                      project={activeProject}
                      stepId="S7"
                      files={stepFiles}
                      assetMeta={projData.state.assetMeta || {}}
                      agentStatus={agentStatus}
                      viewerMode={viewerMode}
                      onUpload={handleUpload}
                      onReclassify={handleReclassify}
                      onRequestGen={(instruction) =>
                        sendInbox('request_generate', { file: '04_视频/' }, { instruction })
                      }
                      onOpenMcpGuide={() => setTopTab('mcp')}
                    />
                  </div>
                )}

                {activeStep === 'S8' && (
                  <VideoGalleryView
                    project={activeProject}
                    stepId="S8"
                    files={stepFiles}
                    assetMeta={projData.state.assetMeta || {}}
                    agentStatus={agentStatus}
                    viewerMode={viewerMode}
                    onUpload={handleUpload}
                    onReclassify={handleReclassify}
                    onOpenMcpGuide={() => setTopTab('mcp')}
                  />
                )}
              </>
            )}
          </main>

          {/* 右侧：通用 Agent 双向协作信箱（>=1280px 常驻，窄屏通过顶部按钮呼出抽屉） */}
          {!viewerMode && activeProject && projData && (
            <aside className="hidden xl:flex xl:w-80 border-l border-zinc-800/90 bg-[#111114] p-4 flex-col gap-4 shrink-0 overflow-y-auto">
              <div className="pb-4 border-b border-zinc-800 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-zinc-200">Agent 协作状态</span>
                  <span className="font-mono text-zinc-400">{projData.outbox?.status || 'idle'}</span>
                </div>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  {projData.outbox?.message || '等待导演台派发任务'}
                </p>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(
                        `请先读取 ${activeProject} 的导演台实时简报（MCP 调 director_get_brief 或直接读 .pipeline/context_brief.md）与待办队列，按当前步骤角色契约执行并落盘新版本。`,
                      );
                      notify('已复制通用 Agent 唤醒口令');
                    }}
                    className="flex-1 h-8 inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-800 bg-[#09090B] hover:bg-zinc-900 text-xs text-zinc-200 transition-colors"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    复制唤醒口令
                  </button>
                  <button
                    onClick={() => setTopTab('mcp')}
                    className="h-8 px-2.5 inline-flex items-center justify-center rounded-md border border-zinc-800 bg-[#09090B] hover:bg-zinc-900 text-xs text-amber-400 whitespace-nowrap"
                  >
                    看简报
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-300 whitespace-nowrap">
                  <Send className="w-3.5 h-3.5 text-zinc-500" />
                  指令信箱
                  <span className="font-mono tabular-nums text-amber-400 ml-0.5">
                    {pendingCount + recordedCount}
                  </span>
                </div>
                <div className="inline-flex p-0.5 rounded bg-[#09090B] border border-zinc-800 text-[11px] shrink-0">
                  <button
                    onClick={() => setInboxFilter('all')}
                    className={`px-2 py-0.5 rounded whitespace-nowrap ${
                      effectiveInboxFilter === 'all' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                    }`}
                  >
                    全部
                  </button>
                  <button
                    onClick={() => setInboxFilter('pending')}
                    className={`px-2 py-0.5 rounded whitespace-nowrap ${
                      effectiveInboxFilter === 'pending' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                    }`}
                  >
                    待办{pendingCount > 0 ? ` ${pendingCount}` : ''}
                  </button>
                  {totalRecordedHistory > 0 && (
                    <button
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
                  <div className="py-8 text-center text-xs text-zinc-500 select-none">
                    {effectiveInboxFilter === 'recorded' ? '当前无导入留档提示' : '当前无待处理指令'}
                  </div>
                ) : (
                  visibleTasks.slice(0, 40).map((t) => {
                    const isRecorded = isRecordedTask(t);
                    const targetFile = t.target?.file || '';
                    const stepLabel = t.step === 'UNASSIGNED' ? '遗留资料' : t.step;

                    if (isRecorded) {
                      return (
                        <div
                          key={t.id}
                          className={`p-3 rounded-md border text-xs space-y-2 ${
                            t.status === 'pending'
                              ? 'bg-[#09090B] border-amber-500/35'
                              : 'bg-[#09090B]/50 border-zinc-800/70 opacity-65'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-medium text-zinc-100 truncate">
                                <span className="font-mono text-amber-400 mr-1.5">{stepLabel}</span>
                                {t.payload?.category || '遗留资料'}
                              </div>
                              {targetFile && (
                                <div
                                  className="font-mono text-[11px] text-zinc-400 truncate mt-0.5"
                                  title={targetFile}
                                >
                                  {targetFile}
                                </div>
                              )}
                            </div>
                            <span
                              className={`shrink-0 text-[11px] font-medium ${
                                t.status === 'pending' ? 'text-amber-400' : 'text-emerald-400'
                              }`}
                            >
                              {t.status === 'pending' ? 'recorded' : t.payload?.mounted_to ? '已挂载' : '已确认'}
                            </span>
                          </div>

                          <p className="text-[11px] text-zinc-300 leading-relaxed">
                            <span className="text-zinc-500">适用位置：</span>
                            {t.payload?.mounted_to
                              ? `已作为独立资产挂载至 ${t.payload.mounted_to}`
                              : t.payload?.usage_hint || t.payload?.note || '遗留资料已完整留档，可指派 Agent 吸收或挂载为独立资产'}
                          </p>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-1 border-t border-zinc-800/80 text-[11px]">
                            {targetFile && (
                              <button
                                type="button"
                                onClick={() =>
                                  openPreviewFile(t.payload?.mounted_to || targetFile, t.payload?.category || targetFile)
                                }
                                className="inline-flex items-center gap-1 text-zinc-300 hover:text-zinc-100 underline underline-offset-2"
                              >
                                <FileSearch className="w-3 h-3" />
                                预览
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
                                    <FolderInput className="w-3 h-3" />
                                    作为独立资产挂载
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    sendInbox(
                                      'integrate_recorded',
                                      { file: targetFile, originalRel: t.target?.originalRel },
                                      {
                                        instruction: `请读取遗留资料文件 ${targetFile}（分类：${t.payload?.category || '遗留资料'}；用途：${t.payload?.usage_hint || ''}），将其有效信息吸收并整合到 ${stepLabel === '遗留资料' ? activeStep : stepLabel} 对应主文档的新版本中，保留原留档不动。`,
                                      },
                                      stepLabel === '遗留资料' ? activeStep : stepLabel,
                                    )
                                  }
                                  className="inline-flex items-center gap-1 text-amber-400 hover:text-amber-300 underline underline-offset-2"
                                >
                                  <Bot className="w-3 h-3" />
                                  指派 Agent 吸收
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleCompleteTask(t.id)}
                                  className="text-zinc-400 hover:text-zinc-200 underline underline-offset-2"
                                >
                                  确认已阅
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
                        className={`p-3 rounded-md border text-xs space-y-1.5 ${
                          t.status === 'pending'
                            ? 'bg-[#09090B] border-zinc-700'
                            : 'bg-[#09090B]/50 border-zinc-800/70 opacity-65'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-medium text-zinc-200">
                            {t.step} · {t.action}
                          </span>
                          <span className={t.status === 'pending' ? 'text-amber-400 font-medium' : 'text-emerald-400'}>
                            {t.status === 'pending' ? '待处理' : '已完成'}
                          </span>
                        </div>
                        {targetFile && (
                          <div className="font-mono text-[11px] text-zinc-500 truncate" title={targetFile}>
                            {targetFile}
                          </div>
                        )}
                        <p className="text-zinc-300 leading-relaxed whitespace-pre-wrap">
                          {t.payload?.instruction || t.payload?.fix_request || t.payload?.reason || t.payload?.note}
                        </p>
                        {t.status === 'pending' && (
                          <button
                            onClick={() => handleCompleteTask(t.id)}
                            className="pt-1 text-[11px] text-zinc-400 hover:text-emerald-400 underline underline-offset-2"
                          >
                            手动标记已处理
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </aside>
          )}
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

      {/* 窄屏/中屏：右侧 Agent 协作信箱抽屉 */}
      {inboxDrawerOpen && !viewerMode && activeProject && projData && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex justify-end xl:hidden"
          onClick={() => setInboxDrawerOpen(false)}
        >
          <aside
            className="w-80 max-w-[90vw] h-full bg-[#111114] border-l border-zinc-800 p-4 flex flex-col gap-4 overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-zinc-800 select-none">
              <span className="text-xs font-semibold text-zinc-200">Agent 协作信箱</span>
              <button
                type="button"
                onClick={() => setInboxDrawerOpen(false)}
                aria-label="关闭协作信箱"
                className="h-7 w-7 inline-flex items-center justify-center rounded border border-zinc-800 text-zinc-400 hover:text-zinc-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="pb-3 border-b border-zinc-800 space-y-2 select-none">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-zinc-200">协作状态</span>
                <span className="font-mono text-zinc-400">{agentStatus}</span>
              </div>
              <p className="text-xs text-zinc-400 leading-relaxed">
                {projData.outbox?.message || '等待导演台派发任务'}
              </p>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(
                      `请先读取 ${activeProject} 的导演台实时简报（MCP 调 director_get_brief 或直接读 .pipeline/context_brief.md）与待办队列，按当前步骤角色契约执行并落盘新版本。`,
                    );
                    notify('已复制通用 Agent 唤醒口令');
                  }}
                  className="flex-1 h-8 inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-800 bg-[#09090B] hover:bg-zinc-900 text-xs text-zinc-200"
                >
                  <Copy className="w-3.5 h-3.5" />
                  复制唤醒口令
                </button>
                <button
                  onClick={() => {
                    setInboxDrawerOpen(false);
                    setTopTab('mcp');
                  }}
                  className="h-8 px-2.5 inline-flex items-center justify-center rounded-md border border-zinc-800 bg-[#09090B] hover:bg-zinc-900 text-xs text-amber-400 whitespace-nowrap"
                >
                  看简报
                </button>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 select-none">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-300">
                <Send className="w-3.5 h-3.5 text-zinc-500" />
                指令队列 <span className="font-mono text-amber-400">{pendingCount + recordedCount}</span>
              </div>
              <div className="inline-flex p-0.5 rounded bg-[#09090B] border border-zinc-800 text-[11px]">
                <button
                  onClick={() => setInboxFilter('all')}
                  className={`px-2 py-0.5 rounded ${effectiveInboxFilter === 'all' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500'}`}
                >
                  全部
                </button>
                <button
                  onClick={() => setInboxFilter('pending')}
                  className={`px-2 py-0.5 rounded ${effectiveInboxFilter === 'pending' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500'}`}
                >
                  待办{pendingCount > 0 ? ` ${pendingCount}` : ''}
                </button>
                {totalRecordedHistory > 0 && (
                  <button
                    onClick={() => setInboxFilter('recorded')}
                    className={`px-2 py-0.5 rounded ${effectiveInboxFilter === 'recorded' ? 'bg-zinc-800 text-amber-300' : 'text-zinc-500'}`}
                  >
                    留档{recordedCount > 0 ? ` ${recordedCount}` : ''}
                  </button>
                )}
              </div>
            </div>
            <div className="space-y-2.5 flex-1 overflow-y-auto">
              {visibleTasks.length === 0 ? (
                <div className="py-8 text-center text-xs text-zinc-500 select-none">
                  {effectiveInboxFilter === 'recorded' ? '当前无导入留档提示' : '当前无待处理指令'}
                </div>
              ) : (
                visibleTasks.slice(0, 40).map((t) => {
                  const targetFile = t.target?.file || '';
                  return (
                    <div
                      key={t.id}
                      className={`p-3 rounded-md border text-xs space-y-1.5 ${
                        t.status === 'pending' ? 'bg-[#09090B] border-zinc-700' : 'bg-[#09090B]/50 border-zinc-800/70 opacity-65'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-medium text-zinc-200 truncate">
                          {t.step} · {t.action}
                        </span>
                        <span className={t.status === 'pending' ? 'text-amber-400 font-medium shrink-0' : 'text-emerald-400 shrink-0'}>
                          {t.status === 'pending' ? '待处理' : '已完成'}
                        </span>
                      </div>
                      {targetFile && (
                        <div className="font-mono text-[11px] text-zinc-500 truncate" title={targetFile}>
                          {targetFile}
                        </div>
                      )}
                      <p className="text-zinc-300 leading-relaxed whitespace-pre-wrap">
                        {t.payload?.instruction || t.payload?.fix_request || t.payload?.usage_hint || t.payload?.reason || t.payload?.note}
                      </p>
                      {t.status === 'pending' && (
                        <button
                          onClick={() => handleCompleteTask(t.id)}
                          className="pt-1 text-[11px] text-zinc-400 hover:text-emerald-400 underline underline-offset-2"
                        >
                          手动标记已处理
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
                reason: `同步资产锁 ${item.entityLabel}`,
                instruction: `${item.suggestion}；涉及文件：${item.downstreamFiles.map((d) => d.rel).join('、')}`,
              },
            );
          }}
        />
      )}
      {topTab === 'mcp' && <McpGuideView sys={sys} activeProject={activeProject} projData={projData} />}

      {/* 导入本地剧目文件夹 / 新建剧目弹窗 */}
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

      {/* 信箱遗留资料 → 作为独立资产挂载弹窗 */}
      {mountTarget && (
        <AssetReclassifyModal
          mode="mount"
          rel={mountTarget.rel}
          taskId={mountTarget.taskId}
          onClose={() => setMountTarget(null)}
          onSubmit={handleReclassify}
        />
      )}

      {/* 删除并清空当前剧目确认弹窗 */}
      {deleteConfirmOpen && activeProject && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => !deletingProject && setDeleteConfirmOpen(false)}
        >
          <div
            className="w-full max-w-md p-6 rounded-lg bg-[#111114] border border-rose-900/80 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h3 className="text-base font-semibold text-rose-400">删除并清空剧目 {activeProject}</h3>
              <p className="text-xs text-zinc-400 leading-relaxed">
                将彻底删除该剧目目录下的全部立项、剧本、资产库、分镜、视频片段与协作台账（共{' '}
                <span className="font-mono text-zinc-200">{projData?.files?.length || 0}</span> 个文件），此操作不可撤销。如需备份，请先点击下方打包下载。
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-800">
              <button
                type="button"
                onClick={handleDownloadProject}
                className="h-9 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-[#09090B] hover:bg-zinc-900 text-xs text-zinc-200"
              >
                <Download className="w-3.5 h-3.5 text-amber-400" />
                先打包 ZIP 备份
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
                  确认删除并清空
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 留档文件快速预览弹窗 */}
      {previewFile && (
        <div
          className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4"
          onClick={() => setPreviewFile(null)}
        >
          <div
            className="w-full max-w-3xl max-h-[85vh] flex flex-col rounded-lg bg-[#111114] border border-zinc-800 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-zinc-800 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-zinc-100 truncate">{previewFile.title}</div>
                <div className="font-mono text-[11px] text-zinc-400 truncate mt-0.5">{previewFile.rel}</div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(previewFile.rel);
                    notify('已复制文件相对路径');
                  }}
                  className="h-8 px-2.5 inline-flex items-center gap-1 rounded border border-zinc-700 bg-[#09090B] hover:bg-zinc-800 text-xs text-zinc-200"
                >
                  <Copy className="w-3.5 h-3.5" />
                  复制路径
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewFile(null)}
                  aria-label="关闭文件预览"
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
                  正在读取留档文件…
                </div>
              ) : previewFile.error ? (
                <div className="py-12 text-center text-xs text-rose-400">{previewFile.error}</div>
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
                  <p className="text-xs text-zinc-300">该格式暂不支持浏览器内直显，但已完整原样保存在本地剧库中。</p>
                  <p className="text-xs font-mono text-amber-400">{previewFile.rel}</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 人工 WAIVE 放行弹窗 */}
      {waiveModal && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-md p-6 rounded-lg bg-[#111114] border border-amber-500/50 space-y-4">
            <div>
              <h3 className="text-base font-semibold text-amber-400">人工带问题放行（WAIVE）</h3>
              <p className="text-xs text-zinc-400 mt-1">
                按流程铁律，WAIVE 只能由导演本人填明原因与风险后解锁，系统会自动写入 00_立项/审核记录.md。
              </p>
            </div>
            <input
              value={waiveForm.reason}
              onChange={(e) => setWaiveForm({ ...waiveForm, reason: e.target.value })}
              placeholder="豁免原因（必填）"
              className="w-full h-9 bg-[#09090B] border border-zinc-800 rounded-md px-3 text-sm text-zinc-100 focus:outline-none focus:border-amber-500"
            />
            <input
              value={waiveForm.risk}
              onChange={(e) => setWaiveForm({ ...waiveForm, risk: e.target.value })}
              placeholder="接受的下游风险（必填）"
              className="w-full h-9 bg-[#09090B] border border-zinc-800 rounded-md px-3 text-sm text-zinc-100 focus:outline-none focus:border-amber-500"
            />
            <input
              value={waiveForm.fixBy}
              onChange={(e) => setWaiveForm({ ...waiveForm, fixBy: e.target.value })}
              placeholder="计划何时补修"
              className="w-full h-9 bg-[#09090B] border border-zinc-800 rounded-md px-3 text-sm text-zinc-100 focus:outline-none focus:border-amber-500"
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setWaiveModal(false)}
                className="h-9 px-4 rounded-md border border-zinc-800 text-xs text-zinc-300 hover:bg-zinc-900"
              >
                取消
              </button>
              <button
                disabled={!waiveForm.reason.trim() || !waiveForm.risk.trim()}
                onClick={async () => {
                  await sendInbox('waive_step', { file: stepMeta?.dir }, waiveForm);
                  setWaiveModal(false);
                }}
                className="h-9 px-4 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold"
              >
                本人确认 WAIVE 放行
              </button>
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
