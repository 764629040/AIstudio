import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Flame,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  Send,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import { apiInlineRewrite } from '../api.ts';

type EditableEl = HTMLTextAreaElement | HTMLInputElement;
type RewriteAction = 'polish' | 'expand' | 'shorten' | 'dramatize' | 'custom';

interface SelectionSnapshot {
  el: EditableEl;
  start: number;
  end: number;
  selectedText: string;
  contextText: string;
  fieldLabel: string;
  top: number;
  left: number;
}

interface SelectionAiToolbarProps {
  project: string;
  stepId: string;
  disabled?: boolean;
  onNotify?: (msg: string) => void;
}

function isEligibleEditable(target: EventTarget | null): target is EditableEl {
  if (!target || !(target instanceof HTMLElement)) return false;
  if (target.closest('[data-no-ai-select="true"]')) return false;
  if (target instanceof HTMLTextAreaElement) {
    return !target.readOnly && !target.disabled;
  }
  if (target instanceof HTMLInputElement) {
    const t = (target.type || 'text').toLowerCase();
    if (!['text', 'search', ''].includes(t)) return false;
    return !target.readOnly && !target.disabled;
  }
  return false;
}

function inferFieldLabel(el: EditableEl): string {
  const attr = el.getAttribute('data-field-label') || el.getAttribute('aria-label');
  if (attr) return attr.trim();
  const placeholder = el.getAttribute('placeholder') || '';
  const m = placeholder.match(/「([^」]+)」/);
  if (m) return m[1];
  const row = el.closest('.grid');
  const label = row?.querySelector('label');
  if (label?.textContent?.trim()) return label.textContent.trim();
  return '';
}

function setNativeEditableValue(el: EditableEl, nextValue: string, selStart: number, selEnd: number): void {
  const proto = el instanceof HTMLTextAreaElement
    ? window.HTMLTextAreaElement.prototype
    : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.focus();
  try {
    el.setSelectionRange(selStart, selEnd);
  } catch {
    // ignore unsupported input types
  }
}

export default function SelectionAiToolbar({
  project,
  stepId,
  disabled = false,
  onNotify,
}: SelectionAiToolbarProps) {
  const [snap, setSnap] = useState<SelectionSnapshot | null>(null);
  const [busyAction, setBusyAction] = useState<RewriteAction | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [customPrompt, setCustomPrompt] = useState('');
  const [preview, setPreview] = useState<{
    action: RewriteAction;
    rewritten: string;
    engine: string;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const toolbarRef = useRef<HTMLDivElement | null>(null);

  const dismiss = useCallback(() => {
    setSnap(null);
    setBusyAction(null);
    setCustomOpen(false);
    setCustomPrompt('');
    setPreview(null);
    setErrorMsg('');
  }, []);

  useEffect(() => {
    dismiss();
  }, [project, stepId, disabled, dismiss]);

  useEffect(() => {
    if (disabled || !project) return;

    const captureSelection = (target: EventTarget | null) => {
      if (!isEligibleEditable(target)) return;
      const start = target.selectionStart ?? 0;
      const end = target.selectionEnd ?? 0;
      if (end <= start) return;
      const selected = target.value.slice(start, end).trim();
      if (selected.length < 2) return;

      const rect = target.getBoundingClientRect();
      const vw = window.innerWidth;
      const estWidth = 370;
      const left = Math.max(12, Math.min(vw - estWidth - 12, rect.left + Math.min(rect.width * 0.25, 160)));
      const top = Math.max(60, rect.top - 48);

      setSnap({
        el: target,
        start,
        end,
        selectedText: target.value.slice(start, end),
        contextText: target.value,
        fieldLabel: inferFieldLabel(target),
        top,
        left,
      });
      setPreview(null);
      setErrorMsg('');
    };

    const onMouseUp = (e: MouseEvent) => {
      if (toolbarRef.current?.contains(e.target as Node)) return;
      window.setTimeout(() => captureSelection(document.activeElement), 10);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (toolbarRef.current?.contains(e.target as Node)) return;
      if (e.key === 'Escape') {
        dismiss();
        return;
      }
      if (e.shiftKey || e.metaKey || e.ctrlKey) {
        captureSelection(e.target);
      }
    };

    const onMouseDown = (e: MouseEvent) => {
      if (toolbarRef.current?.contains(e.target as Node)) return;
      if (snap && e.target !== snap.el) {
        dismiss();
      }
    };

    document.addEventListener('mouseup', onMouseUp, true);
    document.addEventListener('keyup', onKeyUp, true);
    document.addEventListener('mousedown', onMouseDown, true);
    return () => {
      document.removeEventListener('mouseup', onMouseUp, true);
      document.removeEventListener('keyup', onKeyUp, true);
      document.removeEventListener('mousedown', onMouseDown, true);
    };
  }, [disabled, project, snap, dismiss]);

  async function runRewrite(action: RewriteAction, customText?: string) {
    if (!snap || busyAction) return;
    setBusyAction(action);
    setErrorMsg('');
    setPreview(null);
    try {
      const res = await apiInlineRewrite(project, {
        stepId,
        fieldLabel: snap.fieldLabel,
        selectedText: snap.selectedText,
        contextText: snap.contextText,
        action,
        customInstruction: customText,
      });
      setPreview({
        action,
        rewritten: res.rewritten,
        engine: res.engine,
      });
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'AI 优化失败');
    } finally {
      setBusyAction(null);
    }
  }

  function applyReplacement() {
    if (!snap || !preview) return;
    const current = snap.el.value;
    const before = current.slice(0, snap.start);
    const after = current.slice(snap.end);
    const nextVal = `${before}${preview.rewritten}${after}`;
    setNativeEditableValue(snap.el, nextVal, snap.start, snap.start + preview.rewritten.length);
    onNotify?.(`已原地替换${snap.fieldLabel ? `「${snap.fieldLabel}」` : ''}选中内容`);
    dismiss();
  }

  if (!snap || disabled) return null;

  const panelTop = preview || customOpen || errorMsg
    ? Math.max(56, Math.min(window.innerHeight - 280, snap.top))
    : snap.top;

  return createPortal(
    <div
      ref={toolbarRef}
      data-no-ai-select="true"
      style={{ top: `${panelTop}px`, left: `${snap.left}px` }}
      className="fixed z-[120] max-w-[460px] rounded-xl border border-amber-400/40 bg-[#121520]/95 backdrop-blur-2xl shadow-[0_18px_48px_rgba(0,0,0,0.75)] text-zinc-100 select-none"
    >
      {/* 顶部快捷操作条 */}
      <div className="px-2 py-1.5 flex items-center gap-1 flex-wrap">
        <span className="inline-flex items-center gap-1 px-1.5 text-[11px] font-semibold text-amber-300">
          <Sparkles className="w-3.5 h-3.5" />
          AI 精修
        </span>
        <span className="h-3.5 w-px bg-zinc-700/80 mx-0.5" />

        <button
          type="button"
          disabled={Boolean(busyAction)}
          onClick={() => void runRewrite('polish')}
          className="h-7 px-2 inline-flex items-center gap-1 rounded-md text-[11px] font-medium text-zinc-200 hover:bg-amber-500/20 hover:text-amber-200 disabled:opacity-50 transition-colors"
        >
          {busyAction === 'polish' ? <Loader2 className="w-3 h-3 animate-spin text-amber-300" /> : <Wand2 className="w-3 h-3 text-amber-300" />}
          润色
        </button>

        <button
          type="button"
          disabled={Boolean(busyAction)}
          onClick={() => void runRewrite('expand')}
          className="h-7 px-2 inline-flex items-center gap-1 rounded-md text-[11px] font-medium text-zinc-200 hover:bg-cyan-500/20 hover:text-cyan-200 disabled:opacity-50 transition-colors"
        >
          {busyAction === 'expand' ? <Loader2 className="w-3 h-3 animate-spin text-cyan-300" /> : <Maximize2 className="w-3 h-3 text-cyan-300" />}
          扩写
        </button>

        <button
          type="button"
          disabled={Boolean(busyAction)}
          onClick={() => void runRewrite('shorten')}
          className="h-7 px-2 inline-flex items-center gap-1 rounded-md text-[11px] font-medium text-zinc-200 hover:bg-emerald-500/20 hover:text-emerald-200 disabled:opacity-50 transition-colors"
        >
          {busyAction === 'shorten' ? <Loader2 className="w-3 h-3 animate-spin text-emerald-300" /> : <Minimize2 className="w-3 h-3 text-emerald-300" />}
          精简
        </button>

        <button
          type="button"
          disabled={Boolean(busyAction)}
          onClick={() => void runRewrite('dramatize')}
          className="h-7 px-2 inline-flex items-center gap-1 rounded-md text-[11px] font-medium text-zinc-200 hover:bg-rose-500/20 hover:text-rose-200 disabled:opacity-50 transition-colors"
        >
          {busyAction === 'dramatize' ? <Loader2 className="w-3 h-3 animate-spin text-rose-300" /> : <Flame className="w-3 h-3 text-rose-300" />}
          强冲突
        </button>

        <button
          type="button"
          disabled={Boolean(busyAction)}
          onClick={() => setCustomOpen((v) => !v)}
          className={`h-7 px-2 inline-flex items-center gap-1 rounded-md text-[11px] font-medium transition-colors ${
            customOpen ? 'bg-amber-500/25 text-amber-200' : 'text-zinc-300 hover:bg-zinc-800'
          }`}
        >
          自定义
        </button>

        <button
          type="button"
          onClick={dismiss}
          title="关闭"
          className="ml-auto h-6 w-6 inline-flex items-center justify-center rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 自定义指令输入行 */}
      {customOpen && (
        <div className="px-2.5 pb-2 pt-1 border-t border-zinc-800/80 flex items-center gap-1.5">
          <input
            type="text"
            value={customPrompt}
            onChange={(e) => setCustomPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && customPrompt.trim()) {
                e.preventDefault();
                void runRewrite('custom', customPrompt.trim());
              }
            }}
            placeholder="输入改写要求，如：改成更狠辣的古风台词…"
            className="flex-1 min-w-0 h-8 rounded-md px-2.5 text-xs bg-[#0B0D14] border border-zinc-700 text-zinc-100 focus:outline-none focus:border-amber-400/70"
            autoFocus
          />
          <button
            type="button"
            disabled={!customPrompt.trim() || Boolean(busyAction)}
            onClick={() => void runRewrite('custom', customPrompt.trim())}
            className="h-8 px-2.5 inline-flex items-center gap-1 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold shrink-0"
          >
            {busyAction === 'custom' ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
            改写
          </button>
        </div>
      )}

      {/* 错误提示 */}
      {errorMsg && (
        <div className="px-3 py-2 border-t border-rose-500/30 bg-rose-950/35 text-[11px] text-rose-200">
          {errorMsg}
        </div>
      )}

      {/* AI 优化对比预览 */}
      {preview && (
        <div className="p-3 border-t border-zinc-800/90 space-y-2.5 bg-[#0D1018]/90 rounded-b-xl">
          <div className="space-y-1.5 text-xs leading-relaxed">
            <div className="rounded-md bg-rose-500/10 border border-rose-500/25 px-2.5 py-1.5 text-rose-200/85 line-through max-h-20 overflow-y-auto whitespace-pre-wrap select-text">
              {snap.selectedText}
            </div>
            <div className="rounded-md bg-emerald-500/12 border border-emerald-400/35 px-2.5 py-1.5 text-emerald-100 max-h-36 overflow-y-auto whitespace-pre-wrap select-text">
              {preview.rewritten}
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-zinc-500 truncate">{preview.engine}</span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() => void runRewrite(preview.action, customPrompt.trim() || undefined)}
                className="h-7 px-2 inline-flex items-center gap-1 rounded-md border border-zinc-700 text-[11px] text-zinc-300 hover:bg-zinc-800"
              >
                <RefreshCw className="w-3 h-3" />
                换一版
              </button>
              <button
                type="button"
                onClick={applyReplacement}
                className="h-7 px-3 inline-flex items-center gap-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-[11px] font-semibold"
              >
                <Check className="w-3.5 h-3.5" />
                原地替换
              </button>
            </div>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}
