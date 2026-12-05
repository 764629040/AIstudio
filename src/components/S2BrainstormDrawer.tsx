import { useEffect, useRef, useState } from 'react';
import { Check, Loader2, MessageCircle, Send, Sparkles, X } from 'lucide-react';
import { apiPost } from '../api.ts';

interface ChatMsg {
  role: 'user' | 'assistant';
  text: string;
  followUps?: string[];
  isError?: boolean;
}

interface SkeletonDraft {
  oneLine: string;
  gate1: string;
  gate2: string;
  gate3: string;
  act1: string;
  act2: string;
  act3: string;
}

interface S2BrainstormDrawerProps {
  project: string;
  currentDoc: string;
  frontRawMetaLines: string[];
  onApplyToDoc: (nextMd: string) => Promise<void>;
  onNotify: (msg: string) => void;
  onOpenChange?: (open: boolean) => void;
}

const INITIAL_FOLLOWUPS = [
  '主角有隐藏身份，开场先被人轻视',
  '现在卡在中间怎么把冲突升级',
  '想要一个意想不到的结尾反转',
];

function extractExistingDraft(doc: string): SkeletonDraft | null {
  if (!doc.trim()) return null;
  const pick = (re: RegExp) => {
    const m = doc.match(re);
    return m ? m[1].replace(/\*\*|`/g, '').trim() : '';
  };
  const oneLine = pick(/(?:一句话故事|故事核心)\s*[：:]\s*(.+)/);
  const gate1 = pick(/(?:门槛\s*1|人物与目标|主角想要什么)\s*[：:]\s*(.+)/);
  const gate2 = pick(/(?:门槛\s*2|阻碍与冲突|卡在哪)\s*[：:]\s*(.+)/);
  const gate3 = pick(/(?:门槛\s*3|反转与结局|怎么反转)\s*[：:]\s*(.+)/);
  const act1 = pick(/(?:第一段|开场钩子|0[–-]15s)[^\n：:]*[：:]\s*(.+)/);
  const act2 = pick(/(?:第二段|冲突升级|15[–-]60s)[^\n：:]*[：:]\s*(.+)/);
  const act3 = pick(/(?:第三段|高潮反转|60[–-]90s)[^\n：:]*[：:]\s*(.+)/);
  if (!oneLine && !gate1 && !act1) return null;
  return { oneLine, gate1, gate2, gate3, act1, act2, act3 };
}

function formatDraftToMarkdown(project: string, frontRawMetaLines: string[], draft: SkeletonDraft): string {
  const cleanTitle = project.replace(/^《|》$/g, '');
  const metaHeader =
    frontRawMetaLines.length > 0
      ? `${frontRawMetaLines.join('\n')}\n\n`
      : `> 状态：进行中 v01\n> 上游依据：00_立项/\n\n`;
  return `${metaHeader}# 故事骨架｜《${cleanTitle}》

## 一句话故事
- **一句话故事**：${draft.oneLine || '待补充'}

## 故事三门槛
- **门槛1（主角是谁、想要什么、卡在哪）**：${draft.gate1 || '待补充'}
- **门槛2（障碍与冲突升级）**：${draft.gate2 || '待补充'}
- **门槛3（结局反转与钩子）**：${draft.gate3 || '待补充'}

## 三段结构
- **第一段（0–15s 强钩子开场）**：${draft.act1 || '待补充'}
- **第二段（15–60s 冲突升级与拉扯）**：${draft.act2 || '待补充'}
- **第三段（60–90s 高潮反转与留钩）**：${draft.act3 || '待补充'}
`;
}

export default function S2BrainstormDrawer({
  project,
  currentDoc,
  frontRawMetaLines,
  onApplyToDoc,
  onNotify,
  onOpenChange,
}: S2BrainstormDrawerProps) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMsg[]>([
    {
      role: 'assistant',
      text: '先不用管格式，随便聊聊就行！你现在脑子里最想写个什么样的故事？比如主角想要什么、卡在哪一幕，或者结尾想怎么反转？',
      followUps: INITIAL_FOLLOWUPS,
    },
  ]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const [appliedOnce, setAppliedOnce] = useState(false);
  const [draft, setDraft] = useState<SkeletonDraft | null>(() => extractExistingDraft(currentDoc));
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    onOpenChange?.(open);
  }, [open, onOpenChange]);

  useEffect(() => {
    return () => {
      onOpenChange?.(false);
    };
  }, [onOpenChange]);

  useEffect(() => {
    setDraft((prev) => prev || extractExistingDraft(currentDoc));
  }, [currentDoc]);

  useEffect(() => {
    if (open && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, open]);

  async function sendTurn(userText: string) {
    const trimmed = userText.trim();
    if (!trimmed || busy) return;
    const nextHistory: ChatMsg[] = [...messages, { role: 'user', text: trimmed }];
    setMessages(nextHistory);
    setInput('');
    setBusy(true);
    setAppliedOnce(false);
    try {
      const res = await apiPost<{
        ok: boolean;
        reply: string;
        followUps?: string[];
        draft?: SkeletonDraft;
      }>(`/api/projects/${encodeURIComponent(project)}/s2-brainstorm`, {
        messages: nextHistory.filter((m) => !m.isError).map((m) => ({ role: m.role, text: m.text })),
        currentDoc,
      });
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: res.reply || '收到！我们可以顺着这个方向继续往深处挖。你希望冲突怎么升级？',
          followUps: Array.isArray(res.followUps) ? res.followUps : [],
        },
      ]);
      if (res.draft) {
        setDraft(res.draft);
      }
    } catch (e) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: e instanceof Error ? e.message : '云端 AI 暂时无法响应，请稍后重试。',
          isError: true,
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  async function handleWriteBack() {
    if (!draft || applying) return;
    setApplying(true);
    try {
      const nextMd = formatDraftToMarkdown(project, frontRawMetaLines, draft);
      await onApplyToDoc(nextMd);
      setAppliedOnce(true);
      onNotify('已将聊出的故事骨架写回正文并自动保存');
    } finally {
      setApplying(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="fixed bottom-6 right-6 z-40 h-11 px-4 inline-flex items-center gap-2 rounded-full bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold shadow-[0_12px_32px_rgba(245,158,11,0.32)] transition-all hover:scale-[1.02]"
      >
        <MessageCircle className="w-4 h-4" />
        和 AI 把故事聊出来
      </button>
    );
  }

  return (
    <>
      {/*
        遮罩：抽屉打开时把主内容压到后面。
        不用模糊也足够 —— 只需要挡住「透过去看见正文」的错乱感。
      */}
      <div
        data-overlay-scrim
        aria-hidden="true"
        onClick={() => setOpen(false)}
      />
      <aside
        aria-label="和 AI 把故事聊出来"
        data-overlay-panel
        className="fixed inset-y-0 right-0 z-50 w-full sm:w-[420px] bg-[#0B0C12] border-l border-zinc-800 shadow-2xl flex flex-col"
      >
      {/* 顶部栏 */}
      <div className="px-4 py-3 border-b border-zinc-800 bg-[#11131C] flex items-center justify-between gap-2 select-none">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
          <span className="text-sm font-semibold text-zinc-100 truncate">和 AI 把故事聊出来</span>
        </div>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="h-7 px-2 inline-flex items-center gap-1 rounded border border-zinc-800 text-[11px] text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900"
        >
          收起
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 对话区 */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-3.5">
        {messages.map((m, idx) => (
          <div key={idx} className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'} gap-1.5`}>
            <div
              className={`max-w-[90%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                m.role === 'user'
                  ? 'bg-amber-500/15 border border-amber-500/40 text-amber-50'
                  : m.isError
                    ? 'bg-rose-950/40 border border-rose-800/70 text-rose-200'
                    : 'bg-[#171925] border border-zinc-800 text-zinc-200'
              }`}
            >
              {m.text}
            </div>
            {m.role === 'assistant' && m.followUps && m.followUps.length > 0 && idx === messages.length - 1 && !busy && (
              <div className="flex flex-wrap gap-1.5 pt-0.5 max-w-full">
                {m.followUps.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => void sendTurn(chip)}
                    className="px-2.5 py-1 rounded-full border border-zinc-700/80 bg-[#12141E] hover:border-amber-500/60 hover:text-amber-300 text-[11px] text-zinc-300 transition-colors text-left"
                  >
                    {chip}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
        {busy && (
          <div className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-[#171925] border border-zinc-800 text-xs text-zinc-400">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
            AI 正在顺着你的想法整理骨架…
          </div>
        )}
      </div>

      {/* 实时骨架草稿预览区（点「写回文档」才落到正文） */}
      <div className="border-t border-zinc-800 bg-[#10121B] p-3.5 space-y-2.5 max-h-[38vh] overflow-y-auto">
        <div className="flex items-center justify-between gap-2 select-none">
          <span className="text-xs font-semibold text-zinc-200">当前骨架草稿预览</span>
          <button
            type="button"
            disabled={!draft || applying}
            onClick={() => void handleWriteBack()}
            className="h-7 px-3 inline-flex items-center gap-1 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-[11px] font-semibold whitespace-nowrap transition-colors"
          >
            {applying ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : appliedOnce ? (
              <Check className="w-3 h-3" />
            ) : null}
            {appliedOnce ? '已写回文档' : '写回文档'}
          </button>
        </div>

        {draft ? (
          <div className="space-y-1.5 text-[11px] leading-relaxed text-zinc-300 rounded-lg bg-[#0B0C12] border border-zinc-800/80 p-2.5">
            <div>
              <span className="text-amber-400 font-medium">一句话故事：</span>
              {draft.oneLine || '—'}
            </div>
            <div className="grid grid-cols-1 gap-1 pt-1 border-t border-zinc-800/70">
              <div><span className="text-zinc-500">门槛1：</span>{draft.gate1 || '—'}</div>
              <div><span className="text-zinc-500">门槛2：</span>{draft.gate2 || '—'}</div>
              <div><span className="text-zinc-500">门槛3：</span>{draft.gate3 || '—'}</div>
            </div>
            <div className="grid grid-cols-1 gap-1 pt-1 border-t border-zinc-800/70">
              <div><span className="text-zinc-500">第一段：</span>{draft.act1 || '—'}</div>
              <div><span className="text-zinc-500">第二段：</span>{draft.act2 || '—'}</div>
              <div><span className="text-zinc-500">第三段：</span>{draft.act3 || '—'}</div>
            </div>
          </div>
        ) : (
          <div className="rounded-lg bg-[#0B0C12] border border-zinc-800/80 p-2.5 text-[11px] text-zinc-500 select-none">
            聊一两句后，这里会实时生成故事骨架草稿，满意再点「写回文档」。
          </div>
        )}
      </div>

      {/* 输入栏 */}
      <div className="p-3 border-t border-zinc-800 bg-[#0D0E14] flex items-center gap-2">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void sendTurn(input);
            }
          }}
          placeholder="说说你脑子里的模糊想法…"
          className="flex-1 min-w-0 h-9 rounded-md px-3 text-xs spotlight-input"
        />
        <button
          type="button"
          disabled={!input.trim() || busy}
          onClick={() => void sendTurn(input)}
          className="h-9 px-3.5 inline-flex items-center gap-1 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold shrink-0"
        >
          <Send className="w-3.5 h-3.5" />
          发送
        </button>
      </div>
      </aside>
    </>
  );
}
