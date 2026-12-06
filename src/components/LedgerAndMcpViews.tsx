import { useEffect, useState } from 'react';
import {
  Copy,
  Check,
  FolderTree,
  ShieldCheck,
  AlertTriangle,
  Download,
  Link2,
  X,
  ChevronDown,
  ChevronUp,
  Code2,
  BookOpen,
  Laptop,
  Zap,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { apiGet, apiSaveAiChannel, apiTestAiChannel, exportSkillBundleUrl } from '../api.ts';
import type {
  AiChannelConfigView,
  AssetLinkageItem,
  ProjectDetail,
  SkillFileEntry,
  StepStatus4,
  SystemInfo,
} from '../types.ts';
import MarkdownRenderer from './MarkdownRenderer.tsx';

export function LedgerView({ projData }: { projData: ProjectDetail }) {
  const [tab, setTab] = useState<'flowStatus' | 'progress' | 'changeLog' | 'canvasBoard' | 'tree'>('flowStatus');
  const [rawMode, setRawMode] = useState(false);

  const tabs: { id: typeof tab; label: string }[] = [
    { id: 'flowStatus', label: '流程状态' },
    { id: 'progress', label: '进度概览' },
    { id: 'changeLog', label: '变更记录' },
    { id: 'canvasBoard', label: '画布选图' },
    { id: 'tree', label: `项目文件 (${projData.files.length})` },
  ];

  const activeContent = tab === 'tree' ? '' : projData.ledgers[tab] || '暂无内容';

  return (
    <div className="max-w-5xl mx-auto p-6 space-y-5">
      <div className="flex flex-wrap items-baseline justify-between gap-4 pb-4 border-b border-zinc-800">
        <div>
          <h2 className="text-lg font-semibold text-zinc-100">流程台账</h2>
          <p className="text-xs text-zinc-400 mt-1 select-none">
            当前剧目《{projData.name.replace(/^《|》$/g, '')}》的每一步进度、修改记录和选图结果都会自动保存，随时可回看。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex p-0.5 rounded-md bg-[#111114] border border-zinc-800 flex-wrap">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setTab(t.id);
                  setRawMode(false);
                }}
                className={`px-3 py-1.5 rounded text-xs transition-colors whitespace-nowrap ${
                  tab === t.id ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          {tab !== 'tree' && (
            <button
              type="button"
              onClick={() => setRawMode((v) => !v)}
              className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-[#111114] hover:border-zinc-700 text-xs text-zinc-400 hover:text-zinc-200 whitespace-nowrap"
            >
              {rawMode ? <BookOpen className="w-3.5 h-3.5" /> : <Code2 className="w-3.5 h-3.5" />}
              {rawMode ? '阅读视图' : '查看原文'}
            </button>
          )}
        </div>
      </div>

      {tab === 'tree' ? (
        <div className="rounded-lg border border-zinc-800 bg-[#111114] overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="border-b border-zinc-800 bg-zinc-900/70 text-zinc-400">
                <th className="px-4 py-2.5 font-medium">文件位置</th>
                <th className="px-4 py-2.5 font-medium text-right">大小</th>
                <th className="px-4 py-2.5 font-medium text-right">最近更新</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70 font-mono">
              {projData.files.map((f) => (
                <tr key={f.rel} className="hover:bg-zinc-900/40">
                  <td className="px-4 py-2 text-zinc-200 flex items-center gap-2">
                    <FolderTree className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                    <span className="truncate">{f.rel}</span>
                  </td>
                  <td className="px-4 py-2 text-right text-zinc-400 tabular-nums whitespace-nowrap">
                    {f.size > 1024 * 1024 ? `${(f.size / 1024 / 1024).toFixed(2)} MB` : `${Math.max(1, Math.round(f.size / 1024))} KB`}
                  </td>
                  <td className="px-4 py-2 text-right text-zinc-400 tabular-nums whitespace-nowrap">
                    {new Date(f.mtime).toLocaleString('zh-CN', { hour12: false })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : rawMode ? (
        <pre className="p-5 rounded-lg border border-zinc-800 bg-[#111114] font-mono text-xs leading-relaxed text-zinc-300 overflow-x-auto whitespace-pre-wrap">
          {activeContent}
        </pre>
      ) : (
        <div className="p-6 rounded-lg border border-zinc-800 bg-[#111114]">
          <MarkdownRenderer content={activeContent} readOnly />
        </div>
      )}
    </div>
  );
}

const STEP_NAMES: Record<string, string> = {
  S1: '立项',
  S2: '故事骨架',
  S3: '剧本与场次',
  S4: '角色场景资产',
  S5: '分镜表',
  S6: '分镜图',
  S7: '视频提示词',
  S8: '成片合集',
};

export function AuditView({
  projData,
  viewerMode = false,
  onSyncLinkage,
  onJumpStep,
}: {
  projData: ProjectDetail;
  viewerMode?: boolean;
  onSyncLinkage?: (item: AssetLinkageItem) => Promise<void>;
  onJumpStep?: (stepId: string) => void;
}) {
  const [rawAudit, setRawAudit] = useState(false);

  const stepIds = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8'];
  const stepStatuses = projData.stepStatuses || {};

  // 只统计已开始且未完成步骤的活跃拦截项
  let activeIssueTotal = 0;
  const stepCards = stepIds.map((sid) => {
    const rep = projData.lintReports[sid];
    const started = rep?.started !== false;
    const issueCount = started ? rep?.issues?.length || 0 : 0;
    const gate = projData.state.stepGates?.[sid];
    const status4: StepStatus4 = stepStatuses[sid] || (gate === 'PASS' || gate === 'WAIVE' ? '已完成' : '未开始');

    // 互斥 3 档审核结论（外加 未开始 / 进行中），绝不同时出现「通过 + 拦截」
    let verdict: '未开始' | '进行中' | '通过' | '通过但有提示' | '拦截' = '未开始';
    let detailText = '尚未开始';
    let tone: 'zinc' | 'emerald' | 'amber' | 'rose' = 'zinc';

    if (status4 === '未开始' && !gate) {
      verdict = '未开始';
      detailText = '尚未开始';
      tone = 'zinc';
    } else if (gate === 'PASS' && issueCount === 0) {
      verdict = '通过';
      detailText = '已完成';
      tone = 'emerald';
    } else if ((gate === 'PASS' || gate === 'WAIVE') && issueCount > 0) {
      verdict = '通过但有提示';
      detailText = `已放行 · ${issueCount} 条提示`;
      tone = 'amber';
    } else if (gate === 'WAIVE') {
      verdict = '通过但有提示';
      detailText = '跳过检查并记录原因';
      tone = 'amber';
    } else if (issueCount > 0 || gate === 'FAIL') {
      verdict = '拦截';
      detailText = issueCount > 0 ? `${issueCount} 项需修改` : '已退回修改';
      tone = 'rose';
      activeIssueTotal += issueCount;
    } else {
      verdict = '进行中';
      detailText = '当前检查正常';
      tone = 'zinc';
    }

    return { sid, name: STEP_NAMES[sid] || sid, verdict, detailText, tone };
  });

  const linkage = projData.assetLinkage;
  const linkageAlerts = (linkage?.unlockedCount || 0) + (linkage?.staleCount || 0);

  return (
    <div className="max-w-5xl mx-auto p-6 space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-4 pb-4 border-b border-zinc-800">
        <div>
          <h2 className="text-lg font-semibold text-zinc-100">审核记录与项目体检</h2>
          <p className="text-xs text-zinc-400 mt-1 select-none">
            自动检查已开始步骤的必填项与一致性，并同步核查定稿角色/场景在分镜和提示词中的引用是否一致。
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs font-mono tabular-nums">
          {activeIssueTotal === 0 ? (
            <span className="inline-flex items-center gap-1.5 text-emerald-400">
              <ShieldCheck className="w-4 h-4" /> 当前 0 项拦截
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-rose-400">
              <AlertTriangle className="w-4 h-4" /> {activeIssueTotal} 项待修改
            </span>
          )}
          <span className="text-zinc-700" aria-hidden="true">·</span>
          <span className={linkageAlerts > 0 ? 'text-amber-400' : 'text-zinc-400'}>
            素材同步 {linkageAlerts > 0 ? `${linkageAlerts} 项需复核` : '正常'}
          </span>
        </div>
      </div>

      {/* 各步骤互斥结论卡片 */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {stepCards.map((c) => {
          const verdictColor =
            c.tone === 'emerald'
              ? 'text-emerald-400'
              : c.tone === 'amber'
                ? 'text-amber-400'
                : c.tone === 'rose'
                  ? 'text-rose-400'
                  : 'text-zinc-400';
          return (
            <button
              key={c.sid}
              type="button"
              onClick={() => onJumpStep?.(c.sid)}
              className="text-left p-3.5 rounded-lg border border-zinc-800 bg-[#111114] hover:border-zinc-700 transition-colors space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-zinc-200 truncate">
                  <span className="font-mono text-zinc-400 mr-1">{c.sid}</span>
                  {c.name}
                </span>
                <span className={`font-medium shrink-0 ${verdictColor}`}>{c.verdict}</span>
              </div>
              <div className="text-[11px] text-zinc-500">{c.detailText}</div>
            </button>
          );
        })}
      </div>

      {/* 资产锁 → 下游分镜/提示词波及核查表 */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold text-zinc-200 inline-flex items-center gap-1.5">
            <Link2 className="w-4 h-4 text-amber-400" />
            定稿角色 / 场景与下游分镜核查
          </h3>
          {linkage && (
            <div className="text-xs text-zinc-400 font-mono tabular-nums">
              已检出引用 {linkage.totalLinked} 项
              <span className="mx-1.5 text-zinc-700">·</span>
              <span className={linkage.unlockedCount > 0 ? 'text-rose-400' : 'text-zinc-400'}>
                未选定稿 {linkage.unlockedCount}
              </span>
              <span className="mx-1.5 text-zinc-700">·</span>
              <span className={linkage.staleCount > 0 ? 'text-amber-400' : 'text-zinc-400'}>
                定稿已更新待复核 {linkage.staleCount}
              </span>
              <span className="mx-1.5 text-zinc-700">·</span>
              <span className="text-emerald-400">已同步 {linkage.syncedCount}</span>
            </div>
          )}
        </div>

        {!linkage || linkage.items.length === 0 ? (
          <div className="p-4 rounded-lg border border-zinc-800 bg-[#111114] text-xs text-zinc-500 select-none">
            分镜表和视频提示词中暂未出现角色或场景编号引用，做到 S4/S5 后会自动核查一致性。
          </div>
        ) : (
          <div className="rounded-lg border border-zinc-800 bg-[#111114] overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-zinc-800 bg-zinc-900/70 text-zinc-400">
                  <th className="px-4 py-2.5 font-medium whitespace-nowrap">角色 / 场景</th>
                  <th className="px-4 py-2.5 font-medium whitespace-nowrap">同步状态</th>
                  <th className="px-4 py-2.5 font-medium">当前定稿参考图</th>
                  <th className="px-4 py-2.5 font-medium">引用位置</th>
                  {!viewerMode && <th className="px-4 py-2.5 font-medium text-right whitespace-nowrap">操作</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {linkage.items.map((item) => (
                  <tr key={item.entityKey} className="hover:bg-zinc-900/40">
                    <td className="px-4 py-2.5 font-mono text-zinc-100 whitespace-nowrap">{item.entityLabel}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <span
                        className={
                          item.status === 'unlocked'
                            ? 'text-rose-400 font-medium'
                            : item.status === 'stale'
                              ? 'text-amber-400 font-medium'
                              : 'text-emerald-400'
                        }
                      >
                        {item.status === 'unlocked'
                          ? '未选定稿'
                          : item.status === 'stale'
                            ? '定稿已改待复核'
                            : '已同步'}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-zinc-400 max-w-xs truncate" title={item.starRel || ''}>
                      {item.starRel || '未标记'}
                    </td>
                    <td className="px-4 py-2.5 text-zinc-300">
                      {item.downstreamFiles.map((d) => `${d.step} ${d.rel}`).join(' · ')}
                    </td>
                    {!viewerMode && (
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        {item.status === 'unlocked' && onJumpStep && (
                          <button
                            type="button"
                            onClick={() => onJumpStep('S4')}
                            className="text-amber-400 hover:text-amber-300 underline underline-offset-2"
                          >
                            去 S4 定稿
                          </button>
                        )}
                        {item.status === 'stale' && onSyncLinkage && (
                          <button
                            type="button"
                            onClick={() => onSyncLinkage(item)}
                            className="text-amber-400 hover:text-amber-300 underline underline-offset-2"
                          >
                            交给本地助手同步
                          </button>
                        )}
                        {item.status === 'synced' && <span className="text-zinc-600">—</span>}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 历史审核记录（默认 Markdown 渲染，可选查看原文） */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-zinc-200">历史审核记录</h3>
          <button
            type="button"
            onClick={() => setRawAudit((v) => !v)}
            className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-zinc-800 bg-[#111114] hover:border-zinc-700 text-[11px] text-zinc-400 hover:text-zinc-200"
          >
            {rawAudit ? <BookOpen className="w-3 h-3" /> : <Code2 className="w-3 h-3" />}
            {rawAudit ? '阅读视图' : '查看原文'}
          </button>
        </div>
        {rawAudit ? (
          <pre className="p-5 rounded-lg border border-zinc-800 bg-[#111114] font-mono text-xs leading-relaxed text-zinc-300 overflow-x-auto whitespace-pre-wrap">
            {projData.ledgers.auditLog || '暂无审核记录'}
          </pre>
        ) : (
          <div className="p-5 rounded-lg border border-zinc-800 bg-[#111114]">
            <MarkdownRenderer content={projData.ledgers.auditLog || '暂无审核记录'} readOnly />
          </div>
        )}
      </div>
    </div>
  );
}


/**
 * 接入我的电脑 · 设置弹窗（面向小白的 3 步向导 + 默认折叠的开发者/MCP 高级区）
 */
export function SettingsConnectModal({
  sys,
  activeProject,
  projData,
  onClose,
}: {
  sys: SystemInfo | null;
  activeProject: string;
  projData: ProjectDetail | null;
  onClose: () => void;
}) {
  const [assistantTab, setAssistantTab] = useState<'doubao' | 'antigravity' | 'ide'>('doubao');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [skillFiles, setSkillFiles] = useState<SkillFileEntry[]>([]);
  const [activeSkillRel, setActiveSkillRel] = useState('SKILL.md');
  const [copiedKey, setCopiedKey] = useState('');

  useEffect(() => {
    if (!showAdvanced || skillFiles.length > 0) return;
    apiGet<{ skillRoot: string; files: SkillFileEntry[] }>('/api/skills/bundle')
      .then((d) => setSkillFiles(d.files || []))
      .catch(() => {});
  }, [showAdvanced, skillFiles.length]);

  const dramaName = activeProject || '当前剧目';
  const activeRoot = sys?.root.activeRoot || '';

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        'short-drama-director': {
          command: 'node',
          args: [sys?.mcpScriptPath || '/你的本地路径/server/mcp-server.mjs'],
          env: {
            DRAMA_ROOT: activeRoot || '/你的本地剧库路径',
          },
        },
      },
    },
    null,
    2,
  );

  const mcpToolsRef = [
    { name: 'director_list_projects', role: '列出剧库项目与各剧待处理指令数' },
    { name: 'director_get_brief', role: '读取实时引导简报（含角色契约、定稿参考图与拦截提示）' },
    { name: 'director_get_inbox', role: '领取导演台派发的待办指令与退回批注' },
    { name: 'director_run_lint', role: '运行同源检查，修完拦截项再交付' },
    { name: 'director_save_version', role: '自动递增版本号保存并同步刷新检查结果' },
    { name: 'director_report_progress', role: '向工作台实时回传执行进度' },
    { name: 'director_complete_task', role: '标记任务完成并自动刷新导演台画面' },
    { name: 'director_get_evolution_queue', role: '读取「技能进化中心」全局待吸收队列与技能库列表' },
    { name: 'director_claim_evolution_task', role: '认领待吸收进化任务，防止重复处理' },
    { name: 'director_apply_skill_evolution', role: '自动备份旧版后安全写入提纯后的技能规范' },
    { name: 'director_complete_evolution', role: '提交进化吸收结论与净化说明并刷新前端' },
  ];

  const assistantGuides: Record<
    'doubao' | 'antigravity' | 'ide',
    { label: string; desc: string; copyPrompt: string }
  > = {
    doubao: {
      label: '豆包桌面端',
      desc: '把第 1 步下载的技能包导入豆包，再把下面这句话发给它，它就会自动读取你在导演台里的备注并把结果放回对应步骤。',
      copyPrompt: `请帮我处理《${dramaName.replace(/^《|》$/g, '')}》在导演台里的最新任务：先阅读项目目录里的引导简报和待办信箱，按我的批注修改文案或生成图片，保存为新版本即可。`,
    },
    antigravity: {
      label: 'Antigravity',
      desc: '支持自动读写与检查闭环。先在下方「高级设置」里复制配置，再把这句话发给助手即可自动接单。',
      copyPrompt: `请读取导演台里《${dramaName.replace(/^《|》$/g, '')}》的最新引导简报和待办任务，按要求完成修改或出图，检查无拦截后回报完成。`,
    },
    ide: {
      label: 'Cursor / Claude Code',
      desc: '适合习惯用代码编辑器协作的创作者，导入技能包或粘贴 MCP 配置后即可自动协同。',
      copyPrompt: `请阅读 short-drama-director 技能说明，读取《${dramaName.replace(/^《|》$/g, '')}》的导演台待办指令与当前进度，按批注产出新版本并完成检查。`,
    },
  };

  const curGuide = assistantGuides[assistantTab];
  const activeSkill = skillFiles.find((f) => f.rel === activeSkillRel) || skillFiles[0];

  function copyText(key: string, text: string) {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(''), 2000);
  }

  function handleDownloadSkillZip() {
    const a = document.createElement('a');
    a.href = exportSkillBundleUrl();
    a.download = 'short-drama-director-skill.zip';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-xl border border-zinc-800 bg-[#111114] shadow-2xl overflow-hidden">
        {/* 顶栏 */}
        <div className="px-6 py-4 border-b border-zinc-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <Laptop className="w-4 h-4 text-amber-400 shrink-0" />
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">接入我的电脑（本地 AI 助手）</h2>
              <p className="text-[11px] text-zinc-400 mt-0.5 select-none">
                不接本地助手也能在导演台完整写剧本和管进度；接入后，生图、改稿、出视频都能一键交给本地助手自动完成。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="h-8 w-8 inline-flex items-center justify-center rounded-md border border-zinc-800 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 内容区 */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          <div className="p-4 rounded-lg border border-zinc-800 bg-[#09090B] flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1 min-w-0 flex-1">
              <div className="text-xs font-semibold text-zinc-100 flex items-center gap-1.5">
                <Zap className="w-3.5 h-3.5 text-amber-400" />
                AI 调试通道（直连本地网关文字对话 & 生图）
              </div>
              <p className="text-xs text-zinc-400 leading-relaxed select-none">
                {sys?.aiChannel?.enabled
                  ? `当前已启用：${sys.aiChannel.label}（${sys.aiChannel.provider === 'openai-compatible' ? sys.aiChannel.baseUrl : 'Gemini'} · 文本 ${sys.aiChannel.textModel} / 生图 ${sys.aiChannel.imageModel}）`
                  : '未启用本地调试通道，在线 AI 对话与生图需要配置 GEMINI_API_KEY 或通过下方本地助手完成。'}
              </p>
            </div>
          </div>

          {/* 第 1 步 */}
          <div className="p-4 rounded-lg border border-zinc-800 bg-[#09090B] flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1 min-w-0 flex-1">
              <div className="text-xs font-semibold text-zinc-100">第 1 步 · 下载通用技能包</div>
              <p className="text-xs text-zinc-400 leading-relaxed select-none">
                下载后导入你的本地 AI 助手，助手就能读懂导演台的 8 步流程和你的每一条修改备注。
              </p>
            </div>
            <button
              type="button"
              onClick={handleDownloadSkillZip}
              className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              下载技能包 (.zip)
            </button>
          </div>

          {/* 第 2 步 */}
          <div className="p-4 rounded-lg border border-zinc-800 bg-[#09090B] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-zinc-100">第 2 步 · 选择你正在用的本地助手</div>
              <div className="inline-flex p-0.5 rounded-md bg-[#111114] border border-zinc-800">
                {(
                  [
                    ['doubao', '豆包桌面端'],
                    ['antigravity', 'Antigravity'],
                    ['ide', 'Cursor / Claude'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setAssistantTab(id)}
                    className={`px-2.5 py-1 rounded text-xs transition-colors whitespace-nowrap ${
                      assistantTab === id ? 'bg-amber-500 text-zinc-950 font-semibold' : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <p className="text-xs text-zinc-400 leading-relaxed select-none">{curGuide.desc}</p>

            <div className="p-3 rounded-md border border-zinc-800 bg-[#111114] text-xs leading-relaxed text-zinc-200">
              {curGuide.copyPrompt}
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => copyText('guidePrompt', curGuide.copyPrompt)}
                className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold"
              >
                {copiedKey === 'guidePrompt' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey === 'guidePrompt' ? '已复制' : '复制这句话发给助手'}
              </button>
            </div>
          </div>

          {/* 第 3 步 */}
          <div className="p-4 rounded-lg border border-zinc-800 bg-[#09090B] space-y-1">
            <div className="text-xs font-semibold text-zinc-100">第 3 步 · 回到导演台自动同步</div>
            <p className="text-xs text-zinc-400 leading-relaxed select-none">
              本地助手改完稿或生成新图片后，导演台会自动刷新显示，你可以直接在这里对比选图、点通过或继续写备注。
            </p>
          </div>

          {/* 开发者 / 高级设置（默认折叠） */}
          <div className="rounded-lg border border-zinc-800 bg-[#09090B] overflow-hidden">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="w-full px-4 py-3 flex items-center justify-between text-xs text-zinc-400 hover:text-zinc-200 transition-colors"
            >
              <span>高级设置（开发者 · 本地目录 / MCP 配置 / 技能源码）</span>
              {showAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>

            {showAdvanced && (
              <div className="px-4 pb-4 pt-2 border-t border-zinc-800/80 space-y-5">
                {activeRoot && (
                  <div className="text-xs space-y-1">
                    <div className="text-zinc-400">本地剧库根目录</div>
                    <div className="px-3 py-2 rounded bg-[#111114] border border-zinc-800 font-mono text-[11px] text-zinc-300 break-all">
                      {activeRoot}
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-zinc-300 font-medium">MCP 配置片段（mcp_config.json）</span>
                    <button
                      type="button"
                      onClick={() => copyText('mcp', mcpSnippet)}
                      className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-zinc-700 bg-[#111114] hover:bg-zinc-800 text-[11px] text-zinc-200"
                    >
                      {copiedKey === 'mcp' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      {copiedKey === 'mcp' ? '已复制' : '复制配置'}
                    </button>
                  </div>
                  <pre className="p-3 rounded bg-[#111114] border border-zinc-800 font-mono text-[11px] text-zinc-300 overflow-x-auto">
                    {mcpSnippet}
                  </pre>

                  <div className="rounded border border-zinc-800 bg-[#111114] overflow-x-auto">
                    <table className="w-full text-[11px] text-left">
                      <thead>
                        <tr className="border-b border-zinc-800 text-zinc-400 bg-zinc-900/50">
                          <th className="px-3 py-2 font-medium whitespace-nowrap">工具名</th>
                          <th className="px-3 py-2 font-medium">作用</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-800/70">
                        {mcpToolsRef.map((t) => (
                          <tr key={t.name}>
                            <td className="px-3 py-1.5 font-mono text-amber-400 whitespace-nowrap">{t.name}</td>
                            <td className="px-3 py-1.5 text-zinc-300">{t.role}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {projData?.contextBrief && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="text-zinc-300 font-medium">实时引导简报预览</span>
                      <button
                        type="button"
                        onClick={() => copyText('brief', projData.contextBrief)}
                        className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-zinc-700 bg-[#111114] hover:bg-zinc-800 text-[11px] text-zinc-200"
                      >
                        {copiedKey === 'brief' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                        {copiedKey === 'brief' ? '已复制' : '复制简报'}
                      </button>
                    </div>
                    <div className="p-3.5 rounded bg-[#111114] border border-zinc-800 max-h-60 overflow-y-auto">
                      <MarkdownRenderer content={projData.contextBrief} readOnly />
                    </div>
                  </div>
                )}

                {skillFiles.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs text-zinc-300 font-medium">内置技能包文件</div>
                    <div className="flex flex-wrap gap-1.5">
                      {skillFiles.map((sf) => (
                        <button
                          key={sf.rel}
                          type="button"
                          onClick={() => setActiveSkillRel(sf.rel)}
                          className={`h-7 px-2.5 rounded text-[11px] font-mono transition-colors ${
                            activeSkill?.rel === sf.rel
                              ? 'bg-zinc-800 text-zinc-100 border border-zinc-600'
                              : 'bg-[#111114] text-zinc-400 border border-zinc-800 hover:text-zinc-200'
                          }`}
                        >
                          {sf.title}
                        </button>
                      ))}
                    </div>
                    {activeSkill && (
                      <div className="p-3.5 rounded bg-[#111114] border border-zinc-800 max-h-64 overflow-y-auto">
                        <MarkdownRenderer content={activeSkill.content} readOnly />
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * AI 调试通道配置弹窗：一键接入本地 Antigravity CLI OpenAI 兼容网关（127.0.0.1:18765）或自定义通道
 */
export function AiChannelConfigModal({
  initialChannel,
  onSaved,
  onClose,
  onNotify,
}: {
  initialChannel?: AiChannelConfigView;
  onSaved: (channel: AiChannelConfigView) => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}) {
  const [enabled, setEnabled] = useState(initialChannel?.enabled ?? true);
  const [provider, setProvider] = useState<'openai-compatible' | 'gemini'>(
    initialChannel?.provider || 'openai-compatible',
  );
  const [label, setLabel] = useState(initialChannel?.label || 'Antigravity CLI 本地调试网关');
  const [baseUrl, setBaseUrl] = useState(initialChannel?.baseUrl || 'http://127.0.0.1:18765');
  const [apiKey, setApiKey] = useState(initialChannel?.hasApiKey ? '__KEEP__' : '');
  const [textModel, setTextModel] = useState(initialChannel?.textModel || 'gemini-4-carbon-low');
  const [imageModel, setImageModel] = useState(initialChannel?.imageModel || 'agy-image-generator');
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    latencyMs: number;
    models: string[];
    error?: string;
  } | null>(null);

  function fillAgyGatewayPreset() {
    setEnabled(true);
    setProvider('openai-compatible');
    setLabel('Antigravity CLI 本地调试网关');
    setBaseUrl('http://127.0.0.1:18765');
    setApiKey('');
    setTextModel('gemini-4-carbon-low');
    setImageModel('agy-image-generator');
    setTestResult(null);
  }

  async function handleTest() {
    setTesting(true);
    try {
      const res = await apiTestAiChannel({
        provider,
        baseUrl,
        apiKey,
        textModel,
        imageModel,
      });
      setTestResult(res);
    } catch (e) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        models: [],
        error: e instanceof Error ? e.message : '测活失败',
      });
    } finally {
      setTesting(false);
    }
  }

  async function handleSave() {
    setSaving(true);
    try {
      const res = await apiSaveAiChannel({
        enabled,
        provider,
        label,
        baseUrl,
        apiKey,
        textModel,
        imageModel,
      });
      onSaved(res.channel);
      onNotify('AI 调试通道配置已保存生效');
      onClose();
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl max-h-[88vh] flex flex-col rounded-xl border border-zinc-800 bg-[#111114] shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-zinc-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <Zap className="w-4 h-4 text-amber-400 shrink-0" />
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">AI 调试通道（文本顾问 + 直连生图）</h2>
              <p className="text-[11px] text-zinc-400 mt-0.5 select-none">
                配置后，全局悬浮 AI 顾问、S1 起草、审稿改版及 S4/S6 立即出图将优先走此处配置的通道。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="h-8 w-8 inline-flex items-center justify-center rounded-md border border-zinc-800 text-zinc-400 hover:text-zinc-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-lg border border-zinc-800 bg-[#09090B]">
            <label className="inline-flex items-center gap-2 cursor-pointer text-zinc-200 font-medium">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="rounded border-zinc-600 accent-amber-500"
              />
              启用导演台直连 AI 通道
            </label>
            <button
              type="button"
              onClick={fillAgyGatewayPreset}
              className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 text-[11px] text-amber-300 hover:bg-amber-500/25"
            >
              <Zap className="w-3 h-3" />
              一键填入本地网关 (127.0.0.1:18765)
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-zinc-400">协议类型</label>
              <select
                value={provider}
                onChange={(e) => setProvider(e.target.value as 'openai-compatible' | 'gemini')}
                className="w-full h-9 rounded-md px-2.5 text-xs spotlight-input"
              >
                <option value="openai-compatible">OpenAI 兼容（本地调试网关 / 中转）</option>
                <option value="gemini">Google Gemini 原生</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-zinc-400">通道名称</label>
              <input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                className="w-full h-9 rounded-md px-3 text-xs spotlight-input"
                placeholder="Antigravity CLI 本地调试网关"
              />
            </div>
          </div>

          {provider === 'openai-compatible' && (
            <div className="space-y-1">
              <label className="text-zinc-400">网关地址 Base URL（支持自动补全 /v1）</label>
              <input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                className="w-full h-9 rounded-md px-3 text-xs font-mono spotlight-input"
                placeholder="http://127.0.0.1:18765"
              />
            </div>
          )}

          <div className="space-y-1">
            <label className="text-zinc-400">
              API Key{provider === 'openai-compatible' ? '（本地 18765 网关留空即可）' : '（留空则回退服务端 GEMINI_API_KEY）'}
            </label>
            <input
              type="password"
              value={apiKey === '__KEEP__' ? '' : apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={
                apiKey === '__KEEP__'
                  ? `已保存 (${initialChannel?.apiKeyMask || '已加密'})，留空保持不变`
                  : provider === 'openai-compatible'
                    ? '本地网关无需填写'
                    : 'AIza...'
              }
              className="w-full h-9 rounded-md px-3 text-xs font-mono spotlight-input"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-zinc-400">文本对话模型</label>
              <input
                value={textModel}
                onChange={(e) => setTextModel(e.target.value)}
                className="w-full h-9 rounded-md px-3 text-xs font-mono spotlight-input"
                placeholder="gemini-4-carbon-low"
              />
            </div>
            <div className="space-y-1">
              <label className="text-zinc-400">调试生图模型</label>
              <input
                value={imageModel}
                onChange={(e) => setImageModel(e.target.value)}
                className="w-full h-9 rounded-md px-3 text-xs font-mono spotlight-input"
                placeholder="agy-image-generator"
              />
            </div>
          </div>

          {testResult && (
            <div
              className={`p-3 rounded-lg border text-xs space-y-2 ${
                testResult.ok
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                  : 'border-rose-500/35 bg-rose-500/10 text-rose-200'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold">
                  {testResult.ok ? `连接正常 · 延迟 ${testResult.latencyMs} ms` : '连接失败'}
                </span>
                {testResult.models.length > 0 && (
                  <span className="text-[11px] opacity-80">检测到 {testResult.models.length} 个模型</span>
                )}
              </div>
              {testResult.error && <div className="text-[11px] break-all">{testResult.error}</div>}
              {testResult.models.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-1">
                  {testResult.models.slice(0, 12).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => {
                        if (m.includes('image')) setImageModel(m);
                        else setTextModel(m);
                      }}
                      className="px-2 py-0.5 rounded border border-emerald-400/30 bg-black/25 font-mono text-[10px] hover:border-amber-400"
                      title="点击设为当前文本/生图模型"
                    >
                      {m}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="px-6 py-3.5 border-t border-zinc-800 flex items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTest()}
            className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded-md border border-zinc-700 text-xs text-zinc-200 hover:bg-zinc-900"
          >
            {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            测试连通性
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-3.5 rounded-md border border-zinc-800 text-xs text-zinc-300 hover:bg-zinc-900"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              保存通道配置
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
