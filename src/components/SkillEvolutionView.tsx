import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import {
  Check,
  Copy,
  FileCode2,
  ImagePlus,
  Loader2,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { apiEnqueueEvolution, apiGet, apiPost, subscribeEvents } from '../api.ts';
import type { EvolutionStateResponse } from '../types.ts';
import MarkdownRenderer from './MarkdownRenderer.tsx';

const SOURCE_TYPES = [
  { id: 'link', label: '抖音 / 网页链接' },
  { id: 'prompt_sample', label: '参考样片 + 原提示词' },
  { id: 'skill_repo', label: 'GitHub / 外部 Skill' },
  { id: 'screenshot_note', label: '纯文字描述 / 截图笔记' },
];

const CATEGORIES = [
  { id: 'auto', label: '自动识别分流' },
  { id: 'story', label: '剧本骨架 / 去 AI 味' },
  { id: 'action_vfx', label: '打斗运镜 / 特效物理' },
  { id: 'emotional', label: '情感微表演 / 话轮台词' },
  { id: 'literary', label: '文艺光影 / 群像留白' },
  { id: 'adapter', label: '平台格式适配器 (LibTV/豆包)' },
];

export default function SkillEvolutionView({ onNotify }: { onNotify?: (msg: string) => void }) {
  const [data, setData] = useState<EvolutionStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [sourceType, setSourceType] = useState('link');
  const [category, setCategory] = useState('auto');
  const [rawInput, setRawInput] = useState('');
  const [userGoal, setUserGoal] = useState('');
  const [files, setFiles] = useState<File[]>([]);

  const [subTab, setSubTab] = useState<'queue' | 'history' | 'skills'>('queue');
  const [selectedSkillRel, setSelectedSkillRel] = useState('SKILL.md');
  const [copiedKey, setCopiedKey] = useState('');
  const [rollingBackId, setRollingBackId] = useState('');

  const loadState = useCallback(async () => {
    try {
      const res = await apiGet<EvolutionStateResponse>('/api/evolution/state');
      setData(res);
      if (res.skillFiles.length > 0) {
        setSelectedSkillRel((prev) =>
          res.skillFiles.some((f) => f.rel === prev) ? prev : res.skillFiles[0].rel,
        );
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadState().catch(() => {});
    return subscribeEvents((evt) => {
      if (evt.project === '__evolution__' || evt.project === '__skill__') {
        loadState().catch(() => {});
      }
    });
  }, [loadState]);

  async function handleSubmit() {
    if (!rawInput.trim() && files.length === 0) {
      onNotify?.('请先粘贴链接/提示词，或上传一张参考图');
      return;
    }
    setSubmitting(true);
    try {
      await apiEnqueueEvolution({ sourceType, category, rawInput, userGoal, files });
      setRawInput('');
      setUserGoal('');
      setFiles([]);
      await loadState();
      setSubTab('queue');
      onNotify?.('已投入进化队列，等待后台 Agent 吸收净化');
    } catch (e) {
      onNotify?.(e instanceof Error ? e.message : '提交失败');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRollback(historyId: string) {
    setRollingBackId(historyId);
    try {
      await apiPost('/api/evolution/rollback', { historyId });
      await loadState();
      onNotify?.('已恢复到本次改动前的技能快照');
    } catch (e) {
      onNotify?.(e instanceof Error ? e.message : '回滚失败');
    } finally {
      setRollingBackId('');
    }
  }

  function handleFilePick(e: ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(e.target.files || []);
    if (picked.length > 0) {
      setFiles((prev) => [...prev, ...picked].slice(0, 6));
    }
    e.target.value = '';
  }

  function copyText(key: string, text: string) {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(''), 1800);
    onNotify?.('已复制');
  }

  const pendingCount = (data?.queue || []).filter((t) => t.status === 'pending' || t.status === 'processing').length;
  const activeSkillFile = (data?.skillFiles || []).find((f) => f.rel === selectedSkillRel) || data?.skillFiles?.[0];

  const loopPrompt = data
    ? `请连接短剧导演台（MCP 或运行 CLI: node "${data.cliScriptPath}" list-pending），检查是否有 pending 的技能进化任务。\n如有待吸收条目：逐条认领后阅读原文/链接/截图，按 short-drama-director/references/sample-absorb.md 提纯成去重、无版权敏感词、无空洞形容词的中文技法规则，调用 director_apply_skill_evolution（或 CLI apply）备份后写入对应 library/ 或 references/ 文件，最后调用 director_complete_evolution 回传摘要与净化说明。`
    : '';

  return (
    <div className="max-w-6xl mx-auto p-6 space-y-6">
      {/* 头部摘要 */}
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-zinc-800">
        <div>
          <div className="flex items-center gap-2.5">
            <Sparkles className="w-4 h-4 text-amber-400" />
            <h2 className="text-lg font-semibold text-zinc-100">技能持续进化中心</h2>
            {pendingCount > 0 && (
              <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30 tabular-nums">
                待后台吸收 {pendingCount} 条
              </span>
            )}
          </div>
          <p className="text-xs text-zinc-400 mt-1 select-none">
            扔进网上的好样片、抖音口令、爆款提示词或开源 Skill，后台 Agent 会自动去水净化、防重合并并安全写入你的核心技能库。
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => loadState()}
            className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-[#111114] hover:border-zinc-700 text-xs text-zinc-300"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新状态
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* 左侧：投喂区 + 后台循环对接卡 */}
        <div className="lg:col-span-5 space-y-4">
          <div className="p-4 rounded-lg border border-zinc-800 bg-[#111114] space-y-3.5">
            <div className="text-xs font-semibold text-zinc-100">1. 投喂好样片 / 提示词 / 新技能</div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">来源形态</label>
                <select
                  value={sourceType}
                  onChange={(e) => setSourceType(e.target.value)}
                  className="w-full h-8 px-2 rounded border border-zinc-800 bg-[#09090B] text-xs text-zinc-200 focus:outline-none focus:border-zinc-600"
                >
                  {SOURCE_TYPES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">期望归类</label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full h-8 px-2 rounded border border-zinc-800 bg-[#09090B] text-xs text-zinc-200 focus:outline-none focus:border-zinc-600"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-zinc-400">粘贴链接 / 提示词原文 / 技能内容</label>
              <textarea
                rows={6}
                value={rawInput}
                onChange={(e) => setRawInput(e.target.value)}
                placeholder="直接粘贴：抖音分享口令、GitHub 技能地址、别人公开的 Seedance 运镜提示词、或你总结的踩坑规律..."
                className="w-full p-3 rounded-md border border-zinc-800 bg-[#09090B] text-xs leading-relaxed text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-zinc-600"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-zinc-400">导演意图备注（可选）</label>
              <input
                type="text"
                value={userGoal}
                onChange={(e) => setUserGoal(e.target.value)}
                placeholder="例如：只学它前 15 秒的环绕打斗节奏，剔除血腥和 CG 词"
                className="w-full h-8 px-3 rounded border border-zinc-800 bg-[#09090B] text-xs text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-zinc-600"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <label className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded border border-zinc-800 bg-[#09090B] hover:border-zinc-700 text-xs text-zinc-300 cursor-pointer">
                <ImagePlus className="w-3.5 h-3.5 text-zinc-400" />
                附带参考截图 ({files.length}/6)
                <input type="file" accept="image/*" multiple className="hidden" onChange={handleFilePick} />
              </label>

              <button
                type="button"
                disabled={submitting}
                onClick={handleSubmit}
                className="h-8 px-3.5 inline-flex items-center gap-1.5 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 text-xs font-semibold transition-colors"
              >
                {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                投入进化队列
              </button>
            </div>

            {files.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {files.map((f, idx) => (
                  <span
                    key={`${f.name}-${idx}`}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-300"
                  >
                    <span className="truncate max-w-[140px]">{f.name}</span>
                    <button
                      type="button"
                      onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                      className="text-zinc-500 hover:text-rose-400"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* 后台持续循环连接指南 */}
          {data && (
            <div className="p-4 rounded-lg border border-zinc-800 bg-[#111114] space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-zinc-100">2. 后台 Agent 自动巡检循环</span>
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-400 border border-zinc-800">
                  {data.isPrimarySkill ? '主技能库直连' : '本地内置技能'}
                </span>
              </div>
              <div className="text-[11px] text-zinc-400 leading-relaxed">
                技能目录：<span className="font-mono text-zinc-300 break-all">{data.skillRoot}</span>
              </div>
              <div className="p-2.5 rounded border border-zinc-800 bg-[#09090B] font-mono text-[11px] text-zinc-300 whitespace-pre-wrap leading-relaxed">
                {loopPrompt}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-zinc-500">支持 Antigravity `/schedule` 定时循环或对话单次唤醒</span>
                <button
                  type="button"
                  onClick={() => copyText('loopPrompt', loopPrompt)}
                  className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-200 shrink-0"
                >
                  {copiedKey === 'loopPrompt' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  {copiedKey === 'loopPrompt' ? '已复制' : '复制巡检指令'}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* 右侧：队列 / 进化净化日志 / 技能库直览 */}
        <div className="lg:col-span-7 space-y-4">
          <div className="inline-flex p-0.5 rounded-md bg-[#111114] border border-zinc-800">
            {[
              { id: 'queue' as const, label: `进化队列 (${data?.queue.length || 0})` },
              { id: 'history' as const, label: `净化与版本快照 (${data?.history.length || 0})` },
              { id: 'skills' as const, label: `当前技能库 (${data?.skillFiles.length || 0})` },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={`px-3 py-1.5 rounded text-xs transition-colors ${
                  subTab === t.id ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {subTab === 'queue' && (
            <div className="space-y-3">
              {(data?.queue || []).length === 0 ? (
                <div className="p-10 rounded-lg border border-dashed border-zinc-800 text-center text-xs text-zinc-500">
                  队列暂无投喂。左侧粘贴任何样片提示词或外部 Skill，即可开始持续进化。
                </div>
              ) : (
                data!.queue.map((item) => (
                  <div key={item.id} className="p-4 rounded-lg border border-zinc-800 bg-[#111114] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-[11px]">
                        <span
                          className={`px-2 py-0.5 rounded font-medium ${
                            item.status === 'done'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : item.status === 'processing'
                                ? 'bg-sky-500/15 text-sky-300'
                                : item.status === 'rejected'
                                  ? 'bg-rose-500/15 text-rose-300'
                                  : 'bg-amber-500/15 text-amber-300'
                          }`}
                        >
                          {item.status === 'done'
                            ? '已吸收净化'
                            : item.status === 'processing'
                              ? '后台提纯中'
                              : item.status === 'rejected'
                                ? '未采纳'
                                : '等待巡检'}
                        </span>
                        <span className="text-zinc-400">{item.category}</span>
                        <span className="font-mono text-zinc-500">{item.createdAt}</span>
                      </div>
                      <span className="font-mono text-[10px] text-zinc-600">{item.id}</span>
                    </div>

                    {item.userGoal && <div className="text-xs text-amber-300/90">意图：{item.userGoal}</div>}
                    <pre className="p-2.5 rounded bg-[#09090B] border border-zinc-800/80 text-xs text-zinc-300 whitespace-pre-wrap break-all max-h-28 overflow-y-auto">
                      {item.rawInput}
                    </pre>

                    {item.attachments.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {item.attachments.map((att) => (
                          <img
                            key={att}
                            src={`/api/evolution/media/${att}`}
                            alt={att}
                            className="w-16 h-16 object-cover rounded border border-zinc-800"
                          />
                        ))}
                      </div>
                    )}

                    {item.resultSummary && (
                      <div className="p-2.5 rounded bg-emerald-950/20 border border-emerald-900/40 text-xs text-emerald-200/90 space-y-1">
                        <div>吸收结论：{item.resultSummary}</div>
                        {item.purifiedNotes && <div className="text-[11px] text-zinc-400">净化处理：{item.purifiedNotes}</div>}
                        {item.updatedFiles.length > 0 && (
                          <div className="text-[11px] font-mono text-emerald-300/80">
                            写入：{item.updatedFiles.join('、')}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {subTab === 'history' && (
            <div className="space-y-3">
              {(data?.history || []).length === 0 ? (
                <div className="p-10 rounded-lg border border-dashed border-zinc-800 text-center text-xs text-zinc-500">
                  暂无进化修改快照记录。每次后台写入技能库都会自动留底备份，支持随时一键回滚。
                </div>
              ) : (
                data!.history.map((h) => (
                  <div key={h.id} className="p-4 rounded-lg border border-zinc-800 bg-[#111114] flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-mono text-amber-300">{h.targetRel}</span>
                        <span className="text-[11px] text-zinc-500">{h.createdAt}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-400">
                          {h.action === 'rollback' ? '已回滚' : `${h.linesAfter} 行`}
                        </span>
                      </div>
                      <div className="text-xs text-zinc-200">{h.changeSummary}</div>
                      {h.purifiedNotes && <div className="text-[11px] text-zinc-400">净化：{h.purifiedNotes}</div>}
                    </div>
                    {h.backupRel && h.action === 'apply' && (
                      <button
                        type="button"
                        disabled={rollingBackId === h.id}
                        onClick={() => handleRollback(h.id)}
                        className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-zinc-700 bg-[#09090B] hover:border-amber-500/50 text-[11px] text-zinc-200 shrink-0"
                      >
                        <RotateCcw className="w-3 h-3" />
                        {rollingBackId === h.id ? '回滚中...' : '恢复此改动前'}
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {subTab === 'skills' && (
            <div className="rounded-lg border border-zinc-800 bg-[#111114] p-4 space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {(data?.skillFiles || []).map((sf) => (
                  <button
                    key={sf.rel}
                    type="button"
                    onClick={() => setSelectedSkillRel(sf.rel)}
                    className={`h-7 px-2.5 inline-flex items-center gap-1.5 rounded text-[11px] font-mono transition-colors ${
                      activeSkillFile?.rel === sf.rel
                        ? 'bg-zinc-800 text-zinc-100 border border-zinc-600'
                        : 'bg-[#09090B] text-zinc-400 border border-zinc-800 hover:text-zinc-200'
                    }`}
                  >
                    <FileCode2 className="w-3 h-3" />
                    {sf.rel} ({sf.lines}行)
                  </button>
                ))}
              </div>
              {activeSkillFile && (
                <div className="p-4 rounded border border-zinc-800 bg-[#09090B] max-h-[540px] overflow-y-auto">
                  <MarkdownRenderer content={activeSkillFile.content} readOnly />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
