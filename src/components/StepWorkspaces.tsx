import { useEffect, useMemo, useState } from 'react';
import {
  Save,
  Send,
  Upload,
  Film,
  Plus,
  SlidersHorizontal,
  Wand2,
  ClipboardCheck,
  Loader2,
  X,
  Copy,
  Check,
  Image as ImageIcon,
  Pencil,
} from 'lucide-react';
import { apiGet, apiPost, mediaUrl, type ReclassifyPayload } from '../api.ts';
import AssetReclassifyModal from './AssetReclassifyModal.tsx';
import type { AssetMetaEntry, DecisionQuestion, FileEntry, S7Protocol } from '../types.ts';

interface DocWorkspaceProps {
  project: string;
  stepId: string;
  files: FileEntry[];
  viewerMode: boolean;
  s1Decisions?: DecisionQuestion[];
  s7Protocol?: S7Protocol;
  onSwitchS7Protocol?: (protocol: S7Protocol) => Promise<void>;
  onSaveVersion: (rel: string, content: string, stepId: string, reason: string) => Promise<void>;
  onRequestRevise: (file: string, fixRequest: string) => Promise<void>;
  onNotify: (msg: string) => void;
  onRefresh: () => Promise<void>;
}

interface ParsedFieldRow {
  key: string;
  value: string;
}

function parseS1Table(md: string): ParsedFieldRow[] {
  return md
    .split(/\r?\n/)
    .filter((l) => l.trim().startsWith('|') && !l.includes('---') && !l.includes('| 字段 |'))
    .map((line) => {
      const cells = line.split('|').map((s) => s.trim());
      return { key: cells[1] || '', value: cells[2] || '' };
    })
    .filter((r) => r.key.length > 0);
}

function applyS1TableToMarkdown(md: string, rows: ParsedFieldRow[]): string {
  const map = new Map(rows.map((r) => [r.key, r.value]));
  return md
    .split(/\r?\n/)
    .map((line) => {
      if (line.trim().startsWith('|') && !line.includes('---') && !line.includes('| 字段 |')) {
        const cells = line.split('|').map((s) => s.trim());
        const key = cells[1];
        if (key && map.has(key)) {
          return `| ${key} | ${map.get(key)} |`;
        }
      }
      return line;
    })
    .join('\n');
}

function inferRefRole(relPath: string): string {
  if (relPath.includes('03_分镜/图/')) return '首帧 / 分镜关键帧';
  if (relPath.includes('02_资产/角色/')) return '角色一致性参考';
  if (relPath.includes('02_资产/场景/')) return '场景空间与光色参考';
  if (relPath.includes('02_资产/道具/')) return '道具细节参考';
  if (relPath.includes('02_资产/动物/')) return '动物角色参考';
  return '绑定参考图';
}

function MappingThumb({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div className="w-16 h-20 rounded bg-zinc-900 border border-zinc-800 flex items-center justify-center text-zinc-600 shrink-0">
        <ImageIcon className="w-4 h-4" />
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="w-16 h-20 rounded object-cover bg-black border border-zinc-800 shrink-0"
    />
  );
}

export function DocWorkspace({
  project,
  stepId,
  files,
  viewerMode,
  s1Decisions = [],
  s7Protocol = 'doubao-five-part',
  onSwitchS7Protocol,
  onSaveVersion,
  onRequestRevise,
  onNotify,
  onRefresh,
}: DocWorkspaceProps) {
  const textFiles = useMemo(() => {
    const allowedExts = stepId === 'S4' ? ['.md', '.txt', '.json'] : ['.md', '.txt'];
    const all = files.filter((f) => allowedExts.includes(f.ext));
    if (stepId === 'S1') {
      const pitchDocs = all.filter((f) => f.name.includes('立项'));
      // 确保立项卡排在首位，默认展示 17 字段立项表单
      return pitchDocs.sort((a, b) => Number(b.name.includes('立项卡')) - Number(a.name.includes('立项卡')));
    }
    if (stepId === 'S2') {
      return all.filter((f) => f.name.includes('骨架') || f.name.includes('大纲') || f.name.includes('梗概'));
    }
    if (stepId === 'S3') {
      const scripts = all.filter((f) => !f.name.includes('骨架') && !f.name.includes('大纲') && !f.name.includes('梗概'));
      return scripts.sort((a, b) => Number(b.name.includes('剧本')) - Number(a.name.includes('剧本')));
    }
    return all;
  }, [files, stepId]);

  const [selectedRel, setSelectedRel] = useState(textFiles[0]?.rel || '');
  const [content, setContent] = useState('');
  const [reason, setReason] = useState('');
  const [aiCmd, setAiCmd] = useState('');
  const [s1ViewMode, setS1ViewMode] = useState<'form' | 'raw'>(stepId === 'S1' ? 'form' : 'raw');
  const [showDecisionModal, setShowDecisionModal] = useState(false);
  const [decisionPicks, setDecisionPicks] = useState<Record<string, string>>({});
  const [aiBusy, setAiBusy] = useState(false);
  const [semanticAudit, setSemanticAudit] = useState<string>('');

  useEffect(() => {
    setS1ViewMode(stepId === 'S1' ? 'form' : 'raw');
    setSemanticAudit('');
  }, [stepId]);

  useEffect(() => {
    if (textFiles.length && !textFiles.some((f) => f.rel === selectedRel)) {
      setSelectedRel(textFiles[0].rel);
    } else if (!textFiles.length) {
      setSelectedRel('');
    }
  }, [textFiles, selectedRel]);

  useEffect(() => {
    if (!selectedRel) {
      setContent('');
      return;
    }
    let cancelled = false;
    apiGet<{ rel: string; content: string }>(
      `/api/projects/${encodeURIComponent(project)}/file?rel=${encodeURIComponent(selectedRel)}`,
    )
      .then((d) => {
        if (!cancelled) setContent(d.content);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [project, selectedRel, files]);

  const s1Rows = useMemo(() => (stepId === 'S1' ? parseS1Table(content) : []), [stepId, content]);

  const [copiedGrp, setCopiedGrp] = useState('');

  // S7 提示词单解析：每组字数 + 绑定参考图清单（生成《贴图对位卡》）
  const promptGroups = useMemo(() => {
    if (stepId !== 'S7') return [];
    const blocks = content.split(/(?=^##\s+GRP)/m).filter((b) => b.trim().startsWith('## GRP'));
    return blocks.map((block, idx) => {
      const title = (block.split('\n')[0] || `GRP0${idx + 1}`).replace(/^##\s*/, '').trim();
      const isMulti = block.includes('多镜') || /\d+-\d+s/.test(block);
      const limit = isMulti ? 400 : 200;
      const bodyOnly = block
        .split('\n')
        .filter((l) => !l.startsWith('##') && !l.startsWith('- **') && !l.startsWith('---'))
        .join('\n')
        .trim();
      const len = bodyOnly.replace(/[#>*`|\-\s]/g, '').length;
      const refs = Array.from(block.matchAll(/`([^`]+\.(?:jpg|jpeg|png|webp))`/gi)).map((m, rIdx) => ({
        slot: `<图片${rIdx + 1}>`,
        rel: m[1],
        fileName: m[1].split('/').pop() || m[1],
        role: inferRefRole(m[1]),
      }));
      return {
        key: `grp_${idx}`,
        title,
        isMulti,
        limit,
        len,
        over: s7Protocol === 'compact' && len > limit,
        bodyOnly,
        refs,
      };
    });
  }, [stepId, content, s7Protocol]);

  async function runGeminiAssist(mode: 'revise' | 'audit') {
    if (!selectedRel) return;
    if (mode === 'revise' && !aiCmd.trim()) return;
    setAiBusy(true);
    try {
      const res = await apiPost<{ ok: boolean; newRel?: string; report?: string }>(
        `/api/projects/${encodeURIComponent(project)}/ai-assist`,
        {
          stepId,
          rel: selectedRel,
          instruction: aiCmd.trim() || '按短剧流程标准做语义审稿',
          mode,
        },
      );
      if (mode === 'audit' && res.report) {
        setSemanticAudit(res.report);
        onNotify('AI 语义审稿已完成');
      } else if (res.newRel) {
        setAiCmd('');
        setSelectedRel(res.newRel);
        await onRefresh();
        onNotify(`AI 试跑改版已落盘：${res.newRel}`);
      }
    } catch (e) {
      onNotify(e instanceof Error ? e.message : 'AI 执行失败');
    } finally {
      setAiBusy(false);
    }
  }

  async function applyDecisions() {
    if (!selectedRel || Object.keys(decisionPicks).length === 0) return;
    const nextRows = s1Rows.map((r) => ({
      key: r.key,
      value: decisionPicks[r.key] ?? r.value,
    }));
    const updatedMd = applyS1TableToMarkdown(content, nextRows);
    setContent(updatedMd);
    await onSaveVersion(selectedRel, updatedMd, 'S1', '立项引导选项卡拍板更新');
    setShowDecisionModal(false);
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 flex-wrap">
          {textFiles.map((f) => (
            <button
              key={f.rel}
              onClick={() => setSelectedRel(f.rel)}
              className={`h-8 px-3 rounded-md text-xs font-mono transition-colors whitespace-nowrap ${
                selectedRel === f.rel
                  ? 'bg-zinc-800 text-zinc-100 border border-zinc-600'
                  : 'bg-[#111114] text-zinc-400 border border-zinc-800 hover:text-zinc-200'
              }`}
            >
              {f.name}
            </button>
          ))}
          {stepId === 'S1' && textFiles.length > 0 && (
            <div className="ml-2 inline-flex p-0.5 rounded-md bg-[#111114] border border-zinc-800">
              <button
                onClick={() => setS1ViewMode('form')}
                className={`px-2.5 py-1 rounded text-xs transition-colors ${
                  s1ViewMode === 'form' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                17 字段表单
              </button>
              <button
                onClick={() => setS1ViewMode('raw')}
                className={`px-2.5 py-1 rounded text-xs transition-colors ${
                  s1ViewMode === 'raw' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Markdown 原文
              </button>
            </div>
          )}
        </div>

        {!viewerMode && selectedRel && (
          <div className="flex items-center gap-2 flex-wrap">
            {stepId === 'S1' && s1Decisions.length > 0 && (
              <button
                onClick={() => setShowDecisionModal(true)}
                className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-[#111114] hover:bg-zinc-800 text-xs text-zinc-200 whitespace-nowrap"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-amber-400" />
                引导决策卡
              </button>
            )}
            <button
              onClick={() => runGeminiAssist('audit')}
              disabled={aiBusy}
              className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-[#111114] hover:bg-zinc-800 text-xs text-zinc-200 whitespace-nowrap disabled:opacity-50"
            >
              {aiBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ClipboardCheck className="w-3.5 h-3.5 text-emerald-400" />}
              AI 语义审稿
            </button>
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="改动说明（选填）"
              className="h-8 w-40 bg-[#111114] border border-zinc-800 rounded-md px-2.5 text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500"
            />
            <button
              onClick={async () => {
                await onSaveVersion(selectedRel, content, stepId, reason);
                setReason('');
              }}
              className="h-8 px-3.5 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold whitespace-nowrap transition-colors"
            >
              <Save className="w-3.5 h-3.5" />
              存为新版本
            </button>
          </div>
        )}
      </div>

      {/* S7 模型协议切换 + 原生《贴图对位卡》 */}
      {stepId === 'S7' && (
        <div className="space-y-4">
          <div className="p-3.5 rounded-lg border border-zinc-800 bg-[#111114] flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-zinc-200">
                S7 视频生成协议（内容制片层与模型调用层解耦）
              </div>
              <div className="text-[11px] text-zinc-400">
                {s7Protocol === 'doubao-five-part'
                  ? '豆包五段式协议：兼容宿主 doubao-creative-video 长提示词，不卡 200 字上限，只严检空词、#色号与参考图绑定。'
                  : '通用精简双轨：单镜 ≤200 字 / 多镜 ≤400 字，适合 Seedance / Kling / Flow 等精简指令模型。'}
              </div>
            </div>
            {!viewerMode && onSwitchS7Protocol && (
              <div className="inline-flex p-0.5 rounded-md bg-[#09090B] border border-zinc-800 shrink-0">
                <button
                  type="button"
                  onClick={() => onSwitchS7Protocol('doubao-five-part')}
                  className={`px-3 py-1.5 rounded text-xs transition-colors whitespace-nowrap ${
                    s7Protocol === 'doubao-five-part'
                      ? 'bg-amber-500 text-zinc-950 font-semibold'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  豆包五段式协议
                </button>
                <button
                  type="button"
                  onClick={() => onSwitchS7Protocol('compact')}
                  className={`px-3 py-1.5 rounded text-xs transition-colors whitespace-nowrap ${
                    s7Protocol === 'compact'
                      ? 'bg-amber-500 text-zinc-950 font-semibold'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  通用精简双轨
                </button>
              </div>
            )}
          </div>

          {promptGroups.length > 0 && (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              {promptGroups.map((g) => {
                const mappingText = g.refs
                  .map((r) => `${r.slot} = ${r.fileName}（${r.role}）`)
                  .join('\n');
                const copyWithMapping = `【贴图对位顺序】\n${mappingText}\n\n${g.bodyOnly}`;
                const copiedPrompt = copiedGrp === `${g.key}_prompt`;
                const copiedAll = copiedGrp === `${g.key}_all`;

                return (
                  <div
                    key={g.key}
                    className="p-4 rounded-lg bg-[#111114] border border-zinc-800 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-zinc-100 truncate">{g.title}</div>
                        <div className="text-[11px] text-zinc-500 mt-0.5">
                          {g.isMulti ? '多镜组 · 1 秒级时间戳分段' : '单镜组 · 核心动作特写'}
                          <span className="mx-1.5" aria-hidden="true">·</span>
                          <span className={`font-mono tabular-nums ${g.over ? 'text-rose-400 font-semibold' : 'text-emerald-400'}`}>
                            {s7Protocol === 'compact' ? `${g.len} / ${g.limit} 字` : `正文 ${g.len} 字（五段式不限字）`}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(g.bodyOnly);
                            setCopiedGrp(`${g.key}_prompt`);
                            setTimeout(() => setCopiedGrp(''), 1800);
                            onNotify(`已复制 ${g.title.split('｜')[0]} 提示词正文`);
                          }}
                          className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-zinc-700 bg-[#09090B] hover:bg-zinc-800 text-[11px] text-zinc-200 whitespace-nowrap"
                        >
                          {copiedPrompt ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                          复制提示词
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(copyWithMapping);
                            setCopiedGrp(`${g.key}_all`);
                            setTimeout(() => setCopiedGrp(''), 1800);
                            onNotify(`已复制 ${g.title.split('｜')[0]} 贴图对位卡＋提示词`);
                          }}
                          className="h-7 px-2.5 inline-flex items-center gap-1 rounded bg-zinc-100 hover:bg-white text-zinc-950 text-[11px] font-semibold whitespace-nowrap"
                        >
                          {copiedAll ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                          含对位复制
                        </button>
                      </div>
                    </div>

                    {s7Protocol === 'compact' && (
                      <div className="h-1 w-full rounded-full bg-zinc-800 overflow-hidden">
                        <div
                          className={`h-full transition-all ${g.over ? 'bg-rose-500' : 'bg-emerald-500'}`}
                          style={{ width: `${Math.min(100, Math.round((g.len / g.limit) * 100))}%` }}
                        />
                      </div>
                    )}

                    {/* 贴图对位卡缩略图条 */}
                    {g.refs.length > 0 ? (
                      <div className="pt-2 border-t border-zinc-800/80 space-y-2">
                        <div className="text-[11px] font-medium text-zinc-400">
                          贴图对位卡（手工贴入画布时按序上传，杜绝找错缩略图）
                        </div>
                        <div className="flex flex-wrap gap-3">
                          {g.refs.map((r) => (
                            <div key={r.slot} className="flex items-center gap-2.5 min-w-[200px]">
                              <MappingThumb src={mediaUrl(project, r.rel)} alt={r.fileName} />
                              <div className="min-w-0 space-y-0.5">
                                <div className="text-xs font-mono font-semibold text-amber-400">{r.slot}</div>
                                <div className="text-xs font-mono text-zinc-200 truncate max-w-[160px]" title={r.fileName}>
                                  {r.fileName}
                                </div>
                                <div className="text-[11px] text-zinc-500">{r.role}</div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div className="pt-2 border-t border-zinc-800/80 text-[11px] text-rose-400">
                        未检测到绑定的参考图路径，请在下方提示词组头补充反引号图片路径。
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {!selectedRel ? (
        <div className="py-12 text-center rounded-lg border border-dashed border-zinc-800 text-xs text-zinc-500">
          该步骤尚无文档文件，请先由本地 Agent 生成或新建项目模板。
        </div>
      ) : stepId === 'S1' && s1ViewMode === 'form' && s1Rows.length > 0 ? (
        <div className="rounded-lg border border-zinc-800 bg-[#111114] divide-y divide-zinc-800/80">
          {s1Rows.map((row, idx) => (
            <div key={row.key} className="grid grid-cols-1 md:grid-cols-12 gap-3 px-4 py-2.5 items-center">
              <div className="md:col-span-4 flex items-baseline gap-2">
                <span className="font-mono text-[11px] text-zinc-500 tabular-nums w-5">
                  {String(idx + 1).padStart(2, '0')}
                </span>
                <label className="text-xs font-medium text-zinc-300">{row.key}</label>
              </div>
              <div className="md:col-span-8">
                <input
                  value={row.value}
                  readOnly={viewerMode}
                  onChange={(e) => {
                    const next = s1Rows.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r));
                    setContent(applyS1TableToMarkdown(content, next));
                  }}
                  className="w-full h-8 bg-[#09090B] border border-zinc-800 rounded px-2.5 text-sm text-zinc-100 focus:outline-none focus:border-amber-500"
                />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <textarea
          value={content}
          readOnly={viewerMode}
          onChange={(e) => setContent(e.target.value)}
          rows={18}
          spellCheck={false}
          className="w-full rounded-lg bg-[#111114] border border-zinc-800 p-4 font-mono text-[13px] leading-relaxed text-zinc-100 focus:outline-none focus:border-amber-500"
        />
      )}

      {/* AI 语义审稿结果区 */}
      {semanticAudit && (
        <div className="p-4 rounded-lg bg-[#111114] border border-zinc-700 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-emerald-400">AI 语义审稿意见（故事 / 白描 / 可视化校验）</span>
            <button onClick={() => setSemanticAudit('')} className="text-zinc-500 hover:text-zinc-300">
              <X className="w-4 h-4" />
            </button>
          </div>
          <pre className="whitespace-pre-wrap text-xs leading-relaxed text-zinc-200 font-sans">{semanticAudit}</pre>
        </div>
      )}

      {/* 底部协作改版条：同时支持派发本地反重力信箱 & 平台即时试跑 */}
      {!viewerMode && selectedRel && (
        <div className="flex flex-wrap items-center gap-2 pt-2">
          <input
            value={aiCmd}
            onChange={(e) => setAiCmd(e.target.value)}
            placeholder="输入修改批注或提示词微调意见（例：把第 1 场配音稿再压短到 10 字以内，强化供桌暗格悬念）"
            className="flex-1 min-w-[260px] h-10 bg-[#111114] border border-zinc-800 rounded-md px-3.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500"
          />
          <button
            disabled={!aiCmd.trim() || aiBusy}
            onClick={() => runGeminiAssist('revise')}
            className="h-10 px-3.5 inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 disabled:opacity-40 text-xs font-medium text-zinc-100 whitespace-nowrap transition-colors"
          >
            {aiBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5 text-amber-400" />}
            即时试跑出新版
          </button>
          <button
            disabled={!aiCmd.trim()}
            onClick={async () => {
              await onRequestRevise(selectedRel, aiCmd.trim());
              setAiCmd('');
            }}
            className="h-10 px-4 inline-flex items-center gap-1.5 rounded-md bg-zinc-100 hover:bg-white disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold whitespace-nowrap transition-colors"
          >
            <Send className="w-3.5 h-3.5" />
            派发反重力改版
          </button>
        </div>
      )}

      {/* S1 18-决策点引导选项卡弹窗 */}
      {showDecisionModal && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-xl max-h-[85vh] overflow-y-auto p-6 rounded-lg bg-[#111114] border border-zinc-800 space-y-5">
            <div className="flex items-start justify-between">
              <div>
                <h4 className="text-base font-semibold text-zinc-100">S1 立项引导决策卡</h4>
                <p className="text-xs text-zinc-400 mt-1">勾选后直接回写 17 字段立项卡并递增新版本，绝不覆盖旧版。</p>
              </div>
              <button onClick={() => setShowDecisionModal(false)} className="text-zinc-500 hover:text-zinc-300">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-4">
              {s1Decisions.map((q) => (
                <div key={q.id} className="space-y-2">
                  <div className="text-xs font-semibold text-zinc-200">{q.title}</div>
                  <div className="grid grid-cols-1 gap-2">
                    {q.options.map((opt) => {
                      const picked = decisionPicks[q.field] === opt.label;
                      return (
                        <button
                          key={opt.label}
                          onClick={() => setDecisionPicks({ ...decisionPicks, [q.field]: opt.label })}
                          className={`text-left p-3 rounded-md border transition-colors ${
                            picked
                              ? 'border-amber-500 bg-amber-500/10'
                              : 'border-zinc-800 bg-[#09090B] hover:border-zinc-700'
                          }`}
                        >
                          <div className="text-xs font-medium text-zinc-100">{opt.label}</div>
                          <div className="text-[11px] text-zinc-400 mt-0.5">{opt.effect}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-zinc-800">
              <button
                onClick={() => setShowDecisionModal(false)}
                className="h-9 px-4 rounded-md border border-zinc-800 text-xs text-zinc-300 hover:bg-zinc-900"
              >
                取消
              </button>
              <button
                onClick={applyDecisions}
                className="h-9 px-4 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold"
              >
                写入立项卡并存新版
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

interface StoryboardCsvViewProps {
  project: string;
  files: FileEntry[];
  viewerMode: boolean;
  onSaveVersion: (rel: string, content: string, stepId: string, reason: string) => Promise<void>;
}

export function StoryboardCsvView({ project, files, viewerMode, onSaveVersion }: StoryboardCsvViewProps) {
  const csvFiles = useMemo(() => files.filter((f) => f.ext === '.csv'), [files]);
  const [selectedRel, setSelectedRel] = useState(csvFiles[0]?.rel || '');
  const [raw, setRaw] = useState('');
  const [viewMode, setViewMode] = useState<'table' | 'raw'>('table');
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (csvFiles.length && !csvFiles.some((f) => f.rel === selectedRel)) {
      setSelectedRel(csvFiles[0].rel);
    }
  }, [csvFiles, selectedRel]);

  useEffect(() => {
    if (!selectedRel) return;
    let cancelled = false;
    apiGet<{ rel: string; content: string }>(
      `/api/projects/${encodeURIComponent(project)}/file?rel=${encodeURIComponent(selectedRel)}`,
    )
      .then((d) => {
        if (!cancelled) {
          setRaw(d.content);
          setDirty(false);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [project, selectedRel, files]);

  const rows = useMemo(() => raw.split(/\r?\n/).filter((l) => l.trim().length > 0).map((l) => l.split(',')), [raw]);
  const headers = rows[0] || [];
  const bodyRows = rows.slice(1);

  const totalSec = useMemo(() => {
    const durIdx = headers.indexOf('时长(秒)');
    if (durIdx < 0) return null;
    return bodyRows.reduce((sum, r) => sum + (Number(r[durIdx]) || 0), 0);
  }, [headers, bodyRows]);

  function updateCell(rowIdx: number, colIdx: number, val: string) {
    const cleanVal = val.replace(/,/g, '，').replace(/\r?\n/g, ' ');
    const nextBody = bodyRows.map((r, ri) =>
      ri === rowIdx ? headers.map((_, ci) => (ci === colIdx ? cleanVal : r[ci] ?? '')) : r,
    );
    const nextCsv = [headers.join(','), ...nextBody.map((r) => r.join(','))].join('\n');
    setRaw(nextCsv);
    setDirty(true);
  }

  function addEmptyRow() {
    if (!headers.length) return;
    const newRow = headers.map((h) => {
      if (h === '段号') return 'SEG01';
      if (h === '生成组号') return 'GRP02';
      if (h === '镜号') return `s01_k0${bodyRows.length + 1}`;
      if (h === '时长(秒)') return '4';
      if (h === '景别') return '中景';
      if (h === '机位运镜') return '摇';
      return '';
    });
    setRaw([raw.trim(), newRow.join(',')].join('\n'));
    setDirty(true);
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          {csvFiles.map((f) => (
            <button
              key={f.rel}
              onClick={() => setSelectedRel(f.rel)}
              className={`h-8 px-3 rounded-md text-xs font-mono transition-colors whitespace-nowrap ${
                selectedRel === f.rel
                  ? 'bg-zinc-800 text-zinc-100 border border-zinc-600'
                  : 'bg-[#111114] text-zinc-400 border border-zinc-800 hover:text-zinc-200'
              }`}
            >
              {f.name}
            </button>
          ))}
          {totalSec !== null && (
            <span className="text-xs text-zinc-400 font-mono tabular-nums ml-2">
              {bodyRows.length} 镜 · 累计 {totalSec}s
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex p-0.5 rounded-md bg-[#111114] border border-zinc-800">
            <button
              onClick={() => setViewMode('table')}
              className={`px-2.5 py-1 rounded text-xs ${
                viewMode === 'table' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400'
              }`}
            >
              表格直编
            </button>
            <button
              onClick={() => setViewMode('raw')}
              className={`px-2.5 py-1 rounded text-xs ${
                viewMode === 'raw' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400'
              }`}
            >
              CSV 原文
            </button>
          </div>

          {!viewerMode && (
            <>
              <button
                onClick={addEmptyRow}
                className="h-8 px-3 inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-[#111114] hover:bg-zinc-800 text-xs text-zinc-200 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" /> 加一镜
              </button>
              <button
                onClick={async () => {
                  await onSaveVersion(selectedRel, raw, 'S5', '分镜/生成组表行内修订');
                  setDirty(false);
                }}
                className={`h-8 px-3.5 inline-flex items-center gap-1.5 rounded-md text-xs font-semibold whitespace-nowrap transition-colors ${
                  dirty
                    ? 'bg-amber-500 hover:bg-amber-400 text-zinc-950'
                    : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200'
                }`}
              >
                <Save className="w-3.5 h-3.5" />
                {dirty ? '保存新版本 *' : '存为新版本'}
              </button>
            </>
          )}
        </div>
      </div>

      {viewMode === 'raw' ? (
        <textarea
          value={raw}
          readOnly={viewerMode}
          onChange={(e) => {
            setRaw(e.target.value);
            setDirty(true);
          }}
          rows={16}
          className="w-full rounded-lg bg-[#111114] border border-zinc-800 p-4 font-mono text-xs leading-relaxed text-zinc-100 focus:outline-none focus:border-amber-500"
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-zinc-800 bg-[#111114]">
          <table className="w-full text-xs text-left border-collapse">
            <thead>
              <tr className="border-b border-zinc-800 bg-zinc-900/70 text-zinc-400">
                {headers.map((h, i) => (
                  <th key={i} className="px-3 py-2.5 font-medium whitespace-nowrap">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {bodyRows.map((r, ri) => (
                <tr key={ri} className="hover:bg-zinc-900/40">
                  {headers.map((h, ci) => {
                    const isNum = h.includes('时长') || h.includes('字数');
                    const isWide = h.includes('画面动作') || h.includes('台词') || h.includes('时间落点');
                    return (
                      <td key={ci} className="p-1.5 align-top">
                        <input
                          value={r[ci] ?? ''}
                          readOnly={viewerMode}
                          onChange={(e) => updateCell(ri, ci, e.target.value)}
                          className={`h-8 bg-transparent hover:bg-zinc-900 focus:bg-[#09090B] border border-transparent focus:border-amber-500 rounded px-2 text-xs text-zinc-100 focus:outline-none ${
                            isNum ? 'w-16 font-mono tabular-nums text-right' : isWide ? 'w-56' : 'w-24 font-mono'
                          }`}
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

interface VideoGalleryViewProps {
  project: string;
  stepId: 'S7' | 'S8';
  files: FileEntry[];
  assetMeta?: Record<string, AssetMetaEntry>;
  viewerMode: boolean;
  onUpload: (targetDir: string, file: File) => void;
  onRequestGen?: (instruction: string) => void;
  onReclassify?: (payload: ReclassifyPayload) => Promise<void>;
}

export function VideoGalleryView({
  project,
  stepId,
  files,
  assetMeta = {},
  viewerMode,
  onUpload,
  onRequestGen,
  onReclassify,
}: VideoGalleryViewProps) {
  const videos = files.filter((f) => ['.mp4', '.mov', '.webm'].includes(f.ext));
  const [promptNote, setPromptNote] = useState('');
  const [editVideoTarget, setEditVideoTarget] = useState<FileEntry | null>(null);
  const targetDir = stepId === 'S8' ? '05_成片' : '04_视频';

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-zinc-800/80">
        <div>
          <h3 className="text-base font-semibold text-zinc-100">
            {stepId === 'S8' ? '成片审片室（05_成片/ 实时热同步）' : '视频片段生成库（04_视频/）'}
          </h3>
          <p className="text-xs text-zinc-400 mt-0.5">
            {stepId === 'S8'
              ? '剪映 / PR 导出成片放入本地 05_成片/ 或点击右侧导入，团队成员打开只读链接即可在线拖动审片。'
              : '提示词确认无误后派发给本地 Agent 生视频，素材落盘后直接拖入剪辑软件；若导入位置有误可点「改归属」移动。'}
          </p>
        </div>

        {!viewerMode && (
          <label className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs font-medium text-zinc-200 cursor-pointer whitespace-nowrap shrink-0">
            <Upload className="w-3.5 h-3.5" />
            导入视频到 {targetDir}
            <input
              type="file"
              accept="video/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onUpload(targetDir, file);
                e.target.value = '';
              }}
            />
          </label>
        )}
      </div>

      {!viewerMode && stepId === 'S7' && onRequestGen && (
        <div className="flex flex-wrap items-center gap-2.5">
          <input
            value={promptNote}
            onChange={(e) => setPromptNote(e.target.value)}
            placeholder="输入确认通过的生成组号（例：GRP01 提示词已锁定，请绑定首帧生成 11s 视频落盘至 04_视频/）"
            className="flex-1 min-w-[260px] h-10 bg-[#111114] border border-zinc-800 rounded-md px-3.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500"
          />
          <button
            disabled={!promptNote.trim()}
            onClick={() => {
              if (promptNote.trim()) {
                onRequestGen(promptNote.trim());
                setPromptNote('');
              }
            }}
            className="h-10 px-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold whitespace-nowrap"
          >
            <Send className="w-3.5 h-3.5" />
            派发 Agent 生视频
          </button>
        </div>
      )}

      {videos.length === 0 ? (
        <div className="py-16 px-6 text-center rounded-lg border border-dashed border-zinc-800 bg-[#111114]/60 space-y-2">
          <Film className="w-7 h-7 mx-auto text-zinc-600" />
          <p className="text-sm text-zinc-300">
            {stepId === 'S8' ? '尚未放入剪辑成片' : '尚未生成视频片段'}
          </p>
          <p className="text-xs text-zinc-500">
            把 <span className="font-mono text-zinc-300">.mp4 / .mov / .webm</span> 文件放入本地 <span className="font-mono text-zinc-300">{targetDir}/</span> 目录或上方导入，审片室将秒级热更新。
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {videos.map((v) => {
            const meta = assetMeta[v.rel];
            return (
              <article key={v.rel} className="rounded-lg overflow-hidden border border-zinc-800 bg-[#111114]">
                <video
                  controls
                  preload="metadata"
                  className="w-full max-h-[440px] bg-black"
                  src={`${mediaUrl(project, v.rel)}?t=${v.mtime}`}
                />
                <div className="px-4 py-3 flex items-center justify-between gap-3 text-xs border-t border-zinc-800">
                  <div className="min-w-0">
                    <div className="font-mono text-zinc-100 truncate" title={v.rel}>
                      {v.name}
                    </div>
                    {meta?.entityName && (
                      <div className="text-[11px] text-zinc-400 truncate mt-0.5">
                        归属 {meta.entityName}
                        {meta.note ? ` · ${meta.note}` : ''}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="font-mono tabular-nums text-zinc-400">
                      {(v.size / 1024 / 1024).toFixed(1)} MB
                    </span>
                    {!viewerMode && onReclassify && (
                      <button
                        type="button"
                        onClick={() => setEditVideoTarget(v)}
                        className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-amber-400 whitespace-nowrap"
                      >
                        <Pencil className="w-3 h-3" />
                        改归属
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {editVideoTarget && onReclassify && (
        <AssetReclassifyModal
          mode="edit"
          rel={editVideoTarget.rel}
          currentMeta={assetMeta[editVideoTarget.rel]}
          onClose={() => setEditVideoTarget(null)}
          onSubmit={onReclassify}
        />
      )}
    </section>
  );
}
