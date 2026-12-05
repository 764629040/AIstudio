import { useEffect, useState } from 'react';
import { Copy, Check, FolderTree, ShieldCheck, AlertTriangle, Download, Link2 } from 'lucide-react';
import { apiGet, exportSkillBundleUrl } from '../api.ts';
import type { AssetLinkageItem, ProjectDetail, SkillFileEntry, SystemInfo } from '../types.ts';

export function LedgerView({ projData }: { projData: ProjectDetail }) {
  const [tab, setTab] = useState<'flowStatus' | 'progress' | 'changeLog' | 'canvasBoard' | 'tree'>('flowStatus');

  const tabs: { id: typeof tab; label: string }[] = [
    { id: 'flowStatus', label: '流程状态.md' },
    { id: 'progress', label: '进度.md' },
    { id: 'changeLog', label: '变更记录.md' },
    { id: 'canvasBoard', label: '画布板.md' },
    { id: 'tree', label: `本地文件树 (${projData.files.length})` },
  ];

  return (
    <div className="max-w-5xl mx-auto p-6 space-y-5">
      <div className="flex flex-wrap items-baseline justify-between gap-4 pb-4 border-b border-zinc-800">
        <div>
          <h2 className="text-lg font-semibold text-zinc-100">流程台账与本地剧库文件</h2>
          <p className="text-xs text-zinc-400 mt-1">
            所有 Markdown、CSV 与图片视频均以真实本地文件存放在 <span className="font-mono text-zinc-300">{projData.root.activeRoot}/{projData.name}/</span>
          </p>
        </div>
        <div className="inline-flex p-0.5 rounded-md bg-[#111114] border border-zinc-800 flex-wrap">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`px-3 py-1.5 rounded text-xs transition-colors whitespace-nowrap ${
                tab === t.id ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {tab === 'tree' ? (
        <div className="rounded-lg border border-zinc-800 bg-[#111114] overflow-hidden">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="border-b border-zinc-800 bg-zinc-900/70 text-zinc-400">
                <th className="px-4 py-2.5 font-medium">相对路径</th>
                <th className="px-4 py-2.5 font-medium text-right">大小</th>
                <th className="px-4 py-2.5 font-medium text-right">最近修改</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70 font-mono">
              {projData.files.map((f) => (
                <tr key={f.rel} className="hover:bg-zinc-900/40">
                  <td className="px-4 py-2 text-zinc-200 flex items-center gap-2">
                    <FolderTree className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                    {f.rel}
                  </td>
                  <td className="px-4 py-2 text-right text-zinc-400 tabular-nums">
                    {f.size > 1024 * 1024 ? `${(f.size / 1024 / 1024).toFixed(2)} MB` : `${Math.max(1, Math.round(f.size / 1024))} KB`}
                  </td>
                  <td className="px-4 py-2 text-right text-zinc-400 tabular-nums">
                    {new Date(f.mtime).toLocaleString('zh-CN', { hour12: false })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <pre className="p-5 rounded-lg border border-zinc-800 bg-[#111114] font-mono text-xs leading-relaxed text-zinc-200 overflow-x-auto whitespace-pre-wrap">
          {projData.ledgers[tab] || '暂无内容'}
        </pre>
      )}
    </div>
  );
}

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
  const reports = Object.values(projData.lintReports);
  const totalIssues = reports.reduce((acc, r) => acc + r.issues.length, 0);
  const linkage = projData.assetLinkage;
  const linkageAlerts = (linkage?.unlockedCount || 0) + (linkage?.staleCount || 0);

  return (
    <div className="max-w-5xl mx-auto p-6 space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-4 pb-4 border-b border-zinc-800">
        <div>
          <h2 className="text-lg font-semibold text-zinc-100">全局机审体检与资产波及核查（16-审核.md）</h2>
          <p className="text-xs text-zinc-400 mt-1">
            代码级自动校验覆盖 A1 / C3 / C8 / E2 / E10–E16 / H3 / H4 / H8，并同步核查 S4 ★采用资产与下游分镜/提示词一致性。
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs font-mono tabular-nums">
          {totalIssues === 0 ? (
            <span className="inline-flex items-center gap-1.5 text-emerald-400">
              <ShieldCheck className="w-4 h-4" /> 机审 0 拦截
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-rose-400">
              <AlertTriangle className="w-4 h-4" /> 机审 {totalIssues} 项待修
            </span>
          )}
          <span className="text-zinc-700" aria-hidden="true">·</span>
          <span className={linkageAlerts > 0 ? 'text-amber-400' : 'text-zinc-400'}>
            资产联动 {linkageAlerts > 0 ? `${linkageAlerts} 项需复核` : '已同步'}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
        {['S1', 'S2', 'S3', 'S4', 'S5', 'S7'].map((sid) => {
          const rep = projData.lintReports[sid];
          const gate = projData.state.stepGates?.[sid];
          const issueCount = rep?.issues.length || 0;
          return (
            <div key={sid} className="p-3.5 rounded-lg border border-zinc-800 bg-[#111114] space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-mono font-semibold text-zinc-200">{sid}</span>
                <span
                  className={
                    gate === 'PASS'
                      ? 'text-emerald-400'
                      : gate === 'WAIVE'
                        ? 'text-amber-400'
                        : gate === 'FAIL'
                          ? 'text-rose-400'
                          : 'text-zinc-500'
                  }
                >
                  {gate || '进行中'}
                </span>
              </div>
              <div className={`text-xs font-mono tabular-nums ${issueCount > 0 ? 'text-rose-400' : 'text-zinc-400'}`}>
                {issueCount > 0 ? `${issueCount} 项拦截` : '机审通过'}
              </div>
            </div>
          );
        })}
      </div>

      {/* S4 资产锁 → 下游分镜/提示词波及核查表 */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold text-zinc-200 inline-flex items-center gap-1.5">
            <Link2 className="w-4 h-4 text-amber-400" />
            S4 资产锁 → 下游分镜与提示词引用核查
          </h3>
          {linkage && (
            <div className="text-xs text-zinc-400 font-mono tabular-nums">
              已检出引用 {linkage.totalLinked} 项
              <span className="mx-1.5 text-zinc-700">·</span>
              <span className={linkage.unlockedCount > 0 ? 'text-rose-400' : 'text-zinc-400'}>
                未锁★ {linkage.unlockedCount}
              </span>
              <span className="mx-1.5 text-zinc-700">·</span>
              <span className={linkage.staleCount > 0 ? 'text-amber-400' : 'text-zinc-400'}>
                上游已改待复核 {linkage.staleCount}
              </span>
              <span className="mx-1.5 text-zinc-700">·</span>
              <span className="text-emerald-400">已同步 {linkage.syncedCount}</span>
            </div>
          )}
        </div>

        {!linkage || linkage.items.length === 0 ? (
          <div className="p-4 rounded-lg border border-zinc-800 bg-[#111114] text-xs text-zinc-500">
            当前分镜表或视频提示词中尚未检测到角色/场景编号（如 CH001、SCN001）或已命名的 S4 资产引用。
          </div>
        ) : (
          <div className="rounded-lg border border-zinc-800 bg-[#111114] overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-zinc-800 bg-zinc-900/70 text-zinc-400">
                  <th className="px-4 py-2.5 font-medium whitespace-nowrap">资产实体</th>
                  <th className="px-4 py-2.5 font-medium whitespace-nowrap">联动状态</th>
                  <th className="px-4 py-2.5 font-medium">当前 ★采用参考图</th>
                  <th className="px-4 py-2.5 font-medium">下游波及文件</th>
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
                          ? '未锁 ★'
                          : item.status === 'stale'
                            ? '上游已改待复核'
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
                            去 S4 锁图
                          </button>
                        )}
                        {item.status === 'stale' && onSyncLinkage && (
                          <button
                            type="button"
                            onClick={() => onSyncLinkage(item)}
                            className="text-amber-400 hover:text-amber-300 underline underline-offset-2"
                          >
                            派发 Agent 同步复核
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

      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-zinc-200">00_立项/审核记录.md（含 WAIVE 登记台账）</h3>
        <pre className="p-5 rounded-lg border border-zinc-800 bg-[#111114] font-mono text-xs leading-relaxed text-zinc-200 overflow-x-auto whitespace-pre-wrap">
          {projData.ledgers.auditLog || '暂无审核记录'}
        </pre>
      </div>
    </div>
  );
}

export function McpGuideView({
  sys,
  activeProject,
  projData,
}: {
  sys: SystemInfo | null;
  activeProject: string;
  projData: ProjectDetail | null;
}) {
  const [agentTab, setAgentTab] = useState<'antigravity' | 'doubao' | 'ide'>('antigravity');
  const [skillFiles, setSkillFiles] = useState<SkillFileEntry[]>([]);
  const [activeSkillRel, setActiveSkillRel] = useState('SKILL.md');
  const [copiedKey, setCopiedKey] = useState('');

  useEffect(() => {
    apiGet<{ skillRoot: string; files: SkillFileEntry[] }>('/api/skills/bundle')
      .then((d) => setSkillFiles(d.files || []))
      .catch(() => {});
  }, []);

  const dramaName = activeProject || '《雾锁镇雄》';
  const activeRoot = sys?.root.activeRoot || '/Volumes/SD/VSCode/豆包/AI 短剧';

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        'short-drama-director': {
          command: 'node',
          args: [sys?.mcpScriptPath || '/你的本地路径/server/mcp-server.mjs'],
          env: {
            DRAMA_ROOT: '/Volumes/SD/VSCode/豆包/AI 短剧',
          },
        },
      },
    },
    null,
    2,
  );

  const mcpToolsRef = [
    { name: 'director_list_projects', role: '列出剧库项目与各剧待处理 Web 指令数' },
    { name: 'director_get_brief', role: '读取实时引导简报（含角色契约、★采用锁、资产波及提醒、机审红灯）' },
    { name: 'director_get_inbox', role: '领走导演台派发的待办指令、退回批注与遗留资料吸收任务' },
    { name: 'director_run_lint', role: '调用导演台同源机审内核自检 S1/S3/S5/S7，修完红灯再交付' },
    { name: 'director_save_version', role: '自动递增 _v01→_v02 保存新版本、登记变更记录并同步返回机审结果' },
    { name: 'director_report_progress', role: '向 Web 工作台实时回传执行状态（热更新显示）' },
    { name: 'director_complete_task', role: '标记任务完成并登记产出文件，自动刷新导演台画布' },
  ];

  const agentGuides: Record<'antigravity' | 'doubao' | 'ide', { title: string; summary: string; prompt: string }> = {
    antigravity: {
      title: '谷歌反重力（Google Antigravity · 7 工具 MCP 闭环 + 薄技能）',
      summary: '通过 MCP 直连导演台：拉简报 → 领任务 → 用 director_save_version 只增不改落盘并同步机审 → 0 拦截后回报完成。',
      prompt: `请调用 MCP 工具 director_get_brief 和 director_get_inbox 读取 ${dramaName} 的导演台实时引导简报与待办指令，遵循薄技能包 short-drama-director 执行；落盘新版本时使用 director_save_version（自动递增版本号并同步机审），确认 0 拦截后调用 director_complete_task。`,
    },
    doubao: {
      title: '豆包本地 Agent（纯文件总线 + 原生五段式生视频）',
      summary: '无需 MCP：让豆包直接挂载导出的 short-drama-director 技能包，开工先读 .pipeline/context_brief.md 即可看懂人工在导演台的所有操作引导；S7 自动切换豆包五段式协议不冲突。',
      prompt: `请先读取本地剧库 ${activeRoot}/${dramaName}/.pipeline/context_brief.md 与 inbox.json，严格按当前步骤角色契约和我在导演台的批注修改或生成素材，新版本只增不改落盘到原目录即可，导演台会自动热更新与机审。`,
    },
    ide: {
      title: 'Cursor / Claude Code / OpenClaw 等通用 Agent',
      summary: '支持 7 工具 MCP 闭环（含自检与安全写版本）或纯文件总线两种方式，共享同一份薄技能与实时引导简报。',
      prompt: `阅读技能包 short-drama-director/SKILL.md，再读取 ${activeRoot}/${dramaName}/.pipeline/context_brief.md 与 inbox.json，按待办指令和资产波及提醒产出新版本（优先调用 director_save_version 与 director_run_lint），0 拦截后回写完成。`,
    },
  };

  const curGuide = agentGuides[agentTab];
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
    <div className="max-w-5xl mx-auto p-6 space-y-8">
      <div className="pb-4 border-b border-zinc-800 flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl">
          <h2 className="text-lg font-semibold text-zinc-100">导演台附加技能包与多 Agent 通用接入</h2>
          <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
            架构原则：<strong className="text-zinc-200">导演台是主体</strong>（负责机审、版本递增、资产波及检查、选图画布与贴图对位卡），
            <strong className="text-zinc-200">技能包是轻量化附加件</strong>——无论接入谷歌反重力、豆包还是 Cursor / Claude Code，都通过同一份薄技能与 7 工具 MCP 闭环协同。
          </p>
        </div>
        <button
          type="button"
          onClick={handleDownloadSkillZip}
          className="h-9 px-4 inline-flex items-center gap-2 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
        >
          <Download className="w-3.5 h-3.5" />
          导出通用 Skill 包 (.zip)
        </button>
      </div>

      {/* 1. 多 Agent 接入切换 */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-zinc-100">1. 选择你的本地 Agent 获取对接方式</h3>
          <div className="inline-flex p-0.5 rounded-md bg-[#111114] border border-zinc-800">
            {(
              [
                ['antigravity', '谷歌反重力 MCP'],
                ['doubao', '豆包本地 Agent'],
                ['ide', 'Cursor / Claude Code'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setAgentTab(id)}
                className={`px-3 py-1.5 rounded text-xs transition-colors whitespace-nowrap ${
                  agentTab === id ? 'bg-amber-500 text-zinc-950 font-semibold' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="p-4 rounded-lg border border-zinc-800 bg-[#111114] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold text-zinc-100">{curGuide.title}</div>
              <p className="text-xs text-zinc-400 mt-0.5">{curGuide.summary}</p>
            </div>
            <button
              type="button"
              onClick={() => copyText('wake', curGuide.prompt)}
              className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold shrink-0"
            >
              {copiedKey === 'wake' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedKey === 'wake' ? '已复制口令' : '复制一键唤醒口令'}
            </button>
          </div>
          <div className="p-3 rounded bg-[#09090B] border border-zinc-800/90 text-xs leading-relaxed text-zinc-200">
            {curGuide.prompt}
          </div>

          {agentTab !== 'doubao' && (
            <div className="space-y-3 pt-3 border-t border-zinc-800/80">
              <div className="flex items-center justify-between text-xs">
                <span className="text-zinc-400 font-mono">mcp_config.json（7 工具全闭环：含 director_run_lint 自检与 director_save_version 安全递增落盘）</span>
                <button
                  type="button"
                  onClick={() => copyText('mcp', mcpSnippet)}
                  className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-zinc-700 bg-[#09090B] hover:bg-zinc-800 text-[11px] text-zinc-200 whitespace-nowrap shrink-0"
                >
                  {copiedKey === 'mcp' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  {copiedKey === 'mcp' ? '已复制' : '复制 MCP 配置'}
                </button>
              </div>
              <pre className="p-3 rounded bg-[#09090B] border border-zinc-800/90 font-mono text-[11px] text-zinc-300 overflow-x-auto">
                {mcpSnippet}
              </pre>
              <div className="rounded border border-zinc-800/90 bg-[#09090B] overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead>
                    <tr className="border-b border-zinc-800 text-zinc-400 bg-zinc-900/50">
                      <th className="px-3 py-2 font-medium whitespace-nowrap">MCP 工具名</th>
                      <th className="px-3 py-2 font-medium">闭环职责</th>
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
          )}
        </div>
      </section>

      {/* 2. 实时 Agent 引导上下文简报预览 */}
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-zinc-100">
              2. Agent 实时看到的导演台引导简报（<span className="font-mono text-amber-400">.pipeline/context_brief.md</span>）
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              你在导演台每点一次「采用」「切换协议」「退回批注」，导演台都会自动刷新这份简报，让任意 Agent 一步看明白。
            </p>
          </div>
          {projData?.contextBrief && (
            <button
              type="button"
              onClick={() => copyText('brief', projData.contextBrief)}
              className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-[#111114] hover:bg-zinc-800 text-xs text-zinc-200"
            >
              {copiedKey === 'brief' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedKey === 'brief' ? '已复制简报' : '复制当前简报'}
            </button>
          )}
        </div>
        <pre className="p-4 rounded-lg border border-zinc-800 bg-[#111114] font-mono text-xs leading-relaxed text-zinc-200 overflow-x-auto whitespace-pre-wrap">
          {projData?.contextBrief || '请先在顶部选择一个剧目以查看实时引导简报。'}
        </pre>
      </section>

      {/* 3. 内置附加技能包浏览器 */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-zinc-100">
              3. 内置附加薄技能包（<span className="font-mono text-zinc-300">skills/short-drama-director/</span>）
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              已瘦身去重：总纲 ≤100 行，彻底剥离手工台账与硬性字数打架，按需挂载 S7 模型适配器。
            </p>
          </div>
          {activeSkill && (
            <button
              type="button"
              onClick={() => copyText('skill', activeSkill.content)}
              className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-[#111114] hover:bg-zinc-800 text-xs text-zinc-200"
            >
              {copiedKey === 'skill' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedKey === 'skill' ? '已复制文件' : `复制 ${activeSkill.rel}`}
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-1.5">
          {skillFiles.map((sf) => (
            <button
              key={sf.rel}
              type="button"
              onClick={() => setActiveSkillRel(sf.rel)}
              className={`h-8 px-3 rounded-md text-xs font-mono transition-colors ${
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
          <div className="rounded-lg border border-zinc-800 bg-[#111114] overflow-hidden">
            <div className="px-4 py-2 border-b border-zinc-800 bg-zinc-900/60 flex items-center justify-between text-[11px] text-zinc-400">
              <span className="font-mono text-zinc-300">skills/short-drama-director/{activeSkill.rel}</span>
              <span>{activeSkill.role}</span>
            </div>
            <pre className="p-4 font-mono text-xs leading-relaxed text-zinc-200 overflow-x-auto whitespace-pre-wrap">
              {activeSkill.content}
            </pre>
          </div>
        )}
      </section>
    </div>
  );
}
