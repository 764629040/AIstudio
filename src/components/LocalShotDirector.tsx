import { useState } from 'react';
import { WandSparkles, Loader2, Check, X, ShieldAlert, ScanSearch, ShieldCheck } from 'lucide-react';
import {
  apiDirectorProposeShotRevision,
  apiDirectorApplyShotRevision,
  apiDirectorCheckShotConsistency,
  type DirectorProposeResultView,
  type DirectorCheckResultView,
} from '../api.ts';

interface LocalShotDirectorProps {
  itemId: string;
  shotKey: string;
  target: 'static' | 'dynamic';
  currentPrompt: string;
  onApplied: (item: unknown) => void;
  onNotify: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

const LEVEL_TEXT: Record<string, string> = {
  CONFLICT: '明确矛盾',
  POTENTIAL_CONFLICT: '可能矛盾',
  CONSISTENT: '一致',
  INSUFFICIENT_EVIDENCE: '证据不足',
};

/**
 * 局部 AI 导演：单镜头提示词的局部对话、检查与修订确认区。
 * - 只作用于当前镜头、当前一类提示词；方案未经确认不写盘；
 * - 「只检查」模式不生成修改方案、不写作品、不留新版本；
 * - 内部技能调度与审计记录不向普通用户展示。
 */
export default function LocalShotDirector({
  itemId,
  shotKey,
  target,
  currentPrompt,
  onApplied,
  onNotify,
}: LocalShotDirectorProps) {
  const [open, setOpen] = useState(false);
  const [requestText, setRequestText] = useState('');
  const [busy, setBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyingFix, setApplyingFix] = useState(false);
  const [result, setResult] = useState<DirectorProposeResultView | null>(null);
  const [check, setCheck] = useState<DirectorCheckResultView | null>(null);

  const targetLabel = target === 'static' ? '静态首帧提示词' : '动态视频提示词';
  const boundaryBlocked = result?.boundary?.status && result.boundary.status !== 'OK';
  const fixProposal = result?.crossfield?.suggestion && result.crossfieldFixProposalId ? result.crossfield.suggestion : null;

  async function handlePropose() {
    const text = requestText.trim();
    if (!text || busy) return;
    setBusy(true);
    setResult(null);
    setCheck(null);
    try {
      const res = await apiDirectorProposeShotRevision({ itemId, shotKey, target, requestText: text });
      setResult(res);
    } catch (e) {
      setResult({
        status: 'FAILED',
        proposal: null,
        invokedSkills: [],
        blockedReasons: [e instanceof Error ? e.message : '生成方案失败'],
        blockedReasonText: e instanceof Error ? e.message : '生成方案失败',
        planRationale: '',
        proposalId: null,
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleCheck() {
    const text = requestText.trim() || '检查这个镜头的静态首帧与动态动作是否一致，不要修改任何内容。';
    if (busy) return;
    setBusy(true);
    setResult(null);
    setCheck(null);
    try {
      const res = await apiDirectorCheckShotConsistency({
        itemId,
        shotKey,
        requestText: text,
        checkTarget: target,
      });
      setCheck(res);
    } catch (e) {
      setCheck({
        status: 'FAILED',
        report: null,
        invokedSkills: [],
        blockedReasons: [e instanceof Error ? e.message : '检查失败'],
        blockedReasonText: e instanceof Error ? e.message : '检查失败',
        planRationale: '',
        readOnly: true,
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleApply() {
    if (!result?.proposal || !result.proposalId || applying) return;
    setApplying(true);
    try {
      const res = await apiDirectorApplyShotRevision({
        itemId,
        shotKey,
        target,
        proposalId: result.proposalId,
      });
      onApplied(res.item);
      onNotify('已应用 AI 导演修订，并自动留存新版本', 'success');
      setOpen(false);
      setResult(null);
      setRequestText('');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '应用修订失败', 'error');
    } finally {
      setApplying(false);
    }
  }

  /** 同步修正建议是独立提案：必须由用户在这里单独确认才会写入另一字段。 */
  async function handleApplyFix() {
    const suggestion = fixProposal;
    if (!suggestion || !result?.crossfieldFixProposalId || applyingFix) return;
    setApplyingFix(true);
    try {
      const res = await apiDirectorApplyShotRevision({
        itemId,
        shotKey,
        target: suggestion.target,
        proposalId: result.crossfieldFixProposalId,
      });
      onApplied(res.item);
      onNotify('已按你的确认同步修正另一类提示词', 'success');
      setResult(null);
      setRequestText('');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '应用同步修正失败', 'error');
    } finally {
      setApplyingFix(false);
    }
  }

  function handleReject() {
    setOpen(false);
    setResult(null);
    setCheck(null);
    setRequestText('');
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-zinc-400 hover:text-amber-200 inline-flex items-center gap-1 text-xs"
      >
        <WandSparkles className="w-3.5 h-3.5" />
        AI 导演
      </button>
    );
  }

  return (
    <div className="rounded-lg border border-amber-500/25 bg-amber-500/[0.05] p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium text-amber-100">局部 AI 导演 · 修改{targetLabel}</span>
        <button
          type="button"
          onClick={handleReject}
          className="text-zinc-500 hover:text-zinc-300 inline-flex items-center gap-1"
        >
          <X className="w-3.5 h-3.5" />
          关闭
        </button>
      </div>

      <textarea
        rows={2}
        value={requestText}
        onChange={(e) => setRequestText(e.target.value)}
        placeholder="用大白话说说想怎么改，例如：只改背景，人物、表情、动作、服装和镜头结构都不变；或者：只检查一下前后是否一致，不要改。"
        className="w-full rounded-lg px-3 py-2 text-xs spotlight-input"
      />
      <div className="flex justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleCheck()}
          className="h-8 px-3 rounded-lg border border-zinc-700 hover:border-zinc-500 text-xs text-zinc-300 inline-flex items-center gap-1.5"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ScanSearch className="w-3.5 h-3.5" />}
          只检查一致性
        </button>
        <button
          type="button"
          disabled={busy || !requestText.trim()}
          onClick={() => void handlePropose()}
          className="h-8 px-3.5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <WandSparkles className="w-3.5 h-3.5" />}
          生成修改建议
        </button>
      </div>

      {result && result.status !== 'COMPLETED' && result.status !== 'NEEDS_REVIEW' && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200 space-y-1">
          <div className="inline-flex items-center gap-1.5 font-medium">
            <ShieldAlert className="w-3.5 h-3.5" />
            本次没能生成真实修改方案
          </div>
          <div className="text-rose-100/80">
            {result.blockedReasonText || '通道或证据不足，请稍后再试。'}
          </div>
        </div>
      )}

      {result?.intent && (
        <div className="rounded-lg border border-zinc-700/70 bg-zinc-900/40 p-2.5 text-xs text-zinc-300 space-y-1">
          {result.intent.mustChange.length > 0 && (
            <div>
              <span className="text-zinc-500">我理解的修改目标：</span>
              {result.intent.mustChange.join('、')}
            </div>
          )}
          {result.intent.mustPreserve.length > 0 && (
            <div>
              <span className="text-zinc-500">我承诺保留：</span>
              {result.intent.mustPreserve.join('、')}
            </div>
          )}
          {(result.intent.structureLocked || result.intent.dialogueLocked) && (
            <div className="text-zinc-500">
            已锁定：{result.intent.structureLocked ? '镜头数量与分段结构' : ''}
            {result.intent.structureLocked && result.intent.dialogueLocked ? '、' : ''}
            {result.intent.dialogueLocked ? '原有对白' : ''}
          </div>
          )}
        </div>
      )}

      {boundaryBlocked && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200 space-y-1.5">
          <div className="inline-flex items-center gap-1.5 font-medium">
            <ShieldAlert className="w-3.5 h-3.5" />
            方案越界，已被拦截（不可应用）
          </div>
          <div className="text-rose-100/80">{result?.boundary?.summary}</div>
          {result?.boundary?.violations.map((v, i) => (
            <div key={i} className="rounded-md bg-zinc-900/50 p-2 text-rose-100/90 space-y-1">
              <div>{v.reason}</div>
              {v.before && <div className="text-zinc-400">原文：{v.before}</div>}
              {v.suggestion && <div className="text-zinc-400">建议：{v.suggestion}</div>}
            </div>
          ))}
        </div>
      )}

      {result?.proposal && (
        <div className="space-y-2.5">
          <div className="text-xs text-zinc-300 space-y-1.5">
            <div className="text-zinc-500">修改前：</div>
            <div className="rounded-md bg-zinc-900/60 p-2 text-zinc-400 whitespace-pre-wrap select-text">
              {currentPrompt || '（空）'}
            </div>
            <div className="text-zinc-500">修改后：</div>
            <div className="rounded-md bg-zinc-900/60 p-2 text-zinc-100 whitespace-pre-wrap select-text">
              {result.proposal.revisedPrompt}
            </div>
          </div>

          {result.proposal.changeNotes && (
            <div className="text-xs text-zinc-300">
              <span className="text-zinc-500">修改说明：</span>
              {result.proposal.changeNotes}
            </div>
          )}

          {result.proposal.preserved.length > 0 && (
            <div className="text-xs text-zinc-400">
              <span className="text-zinc-500">保持不变：</span>
              {result.proposal.preserved.join('、')}
            </div>
          )}

          {result.proposal.risks.length > 0 && (
            <div className="text-xs text-amber-200/90 space-y-1">
              <div className="text-zinc-500">需要注意的影响：</div>
              {result.proposal.risks.map((risk, i) => (
                <div key={i}>· {risk}</div>
              ))}
            </div>
          )}

          {result.crossfield && (
            <div className="rounded-lg border border-zinc-700/70 bg-zinc-900/40 p-2.5 text-xs space-y-1.5">
              <div className="inline-flex items-center gap-1.5 font-medium text-zinc-200">
                <ShieldCheck className="w-3.5 h-3.5" />
                另一类提示词是否受影响：
                <span className={result.crossfield.overall === 'CONSISTENT' ? 'text-emerald-300' : 'text-amber-300'}>
                  {LEVEL_TEXT[result.crossfield.overall] ?? result.crossfield.overall}
                </span>
              </div>
              <div className="text-zinc-400">{result.crossfield.summary}</div>
              {result.crossfield.findings
                .filter((f) => f.level === 'CONFLICT' || f.level === 'POTENTIAL_CONFLICT')
                .map((f, i) => (
                  <div key={i} className="rounded-md bg-zinc-900/50 p-2 space-y-1">
                    <div className="text-zinc-200">{f.reason}</div>
                    {f.before && <div className="text-zinc-500">原描述：{f.before}</div>}
                    {f.suggestion && <div className="text-zinc-500">建议：{f.suggestion}</div>}
                  </div>
                ))}
              {result.crossfield.suggestion && (
                <div className="text-zinc-400">
                  这只是建议，我不会自动改。确认后才写入
                  {result.crossfield.suggestion.target === 'static' ? '静态首帧提示词' : '动态提示词'}。
                </div>
              )}
            </div>
          )}

          {fixProposal && (
            <div className="flex justify-end">
              <button
                type="button"
                disabled={applyingFix}
                onClick={() => void handleApplyFix()}
                className="h-8 px-3 rounded-lg border border-amber-500/50 text-xs text-amber-200 inline-flex items-center gap-1.5"
              >
                {applyingFix ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                确认同步修正另一类提示词
              </button>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={handleReject}
              className="h-8 px-3 rounded-lg border border-zinc-700 text-xs text-zinc-400"
            >
              放弃，保留原文
            </button>
            <button
              type="button"
              disabled={applying || Boolean(boundaryBlocked)}
              onClick={() => void handleApply()}
              className="h-8 px-3.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              {applying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              {boundaryBlocked ? '越界方案不可应用' : '确认应用'}
            </button>
          </div>
        </div>
      )}

      {check && (
        <div className="rounded-lg border border-sky-500/30 bg-sky-500/[0.06] p-3 text-xs space-y-1.5">
          <div className="inline-flex items-center gap-1.5 font-medium text-sky-200">
            <ScanSearch className="w-3.5 h-3.5" />
            检查结果（只读，未改动任何内容）
          </div>
          {check.status !== 'COMPLETED' || !check.report ? (
            <div className="text-rose-200">{check.blockedReasonText || '检查未能完成，请稍后再试。'}</div>
          ) : (
            <>
              <div className="text-zinc-300">{check.report.summary}</div>
              {check.report.overall === 'CONSISTENT' && (
                <div className="text-emerald-300">本次检查未发现明显问题。</div>
              )}
              {check.report.findings
                .filter((f) => f.level !== 'CONSISTENT')
                .map((f, i) => (
                  <div key={i} className="rounded-md bg-zinc-900/50 p-2 space-y-1">
                    <div className="text-zinc-200">
                      {LEVEL_TEXT[f.level] ?? f.level} · {f.category}
                    </div>
                    {f.reason && <div className="text-zinc-400">{f.reason}</div>}
                    {f.before && <div className="text-zinc-500">原文：{f.before}</div>}
                    {f.after && <div className="text-zinc-500">对照：{f.after}</div>}
                    {f.suggestion && <div className="text-amber-200/80">建议：{f.suggestion}</div>}
                  </div>
                ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
