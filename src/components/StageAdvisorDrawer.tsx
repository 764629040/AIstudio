import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  GripHorizontal,
  Loader2,
  Maximize2,
  Minimize2,
  RotateCcw,
  Send,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import { apiGenerateImageDebug, apiGet, apiPost, apiStageBrainstorm } from '../api.ts';
import { recordAiEdit } from '../utils/aiEditTracker.ts';
import type {
  FileEntry,
  StageBrainstormDraft,
  StageGlobalAlert,
  StageSkeletonDraft,
} from '../types.ts';

interface ChatMsg {
  role: 'user' | 'assistant';
  text: string;
  followUps?: string[];
  isError?: boolean;
}

interface StageRoleUiMeta {
  roleTitle: string;
  pillText: string;
  subtitle: string;
  placeholder: string;
  opening: string;
  initialFollowUps: string[];
  writeBtnText: string;
}

const STAGE_ROLE_UI: Record<string, StageRoleUiMeta> = {
  S1: {
    roleTitle: '制片人兼总策划',
    pillText: '制片策划 · 聊立项',
    subtitle: '专注 S1 立项字段与可行性，同步统筹全局画风与集数',
    placeholder: '聊聊题材、卖点、画幅或集数时长想法…',
    opening: '我是 S1 制片人兼总策划。现在专心聊立项：你想拍什么反差/爽点？目标几集、什么画幅？我可以帮你把立项设定补齐并提前避坑。',
    initialFollowUps: ['打磨一句话核心组合逻辑', '评估当前题材集数与画风风险', '帮我补齐其余立项空白项'],
    writeBtnText: '应用到立项卡',
  },
  S2: {
    roleTitle: '首席剧本架构师',
    pillText: '故事架构 · 聊骨架',
    subtitle: '专注 S2 一句话故事与三门槛，对照 S1 立项防偏题',
    placeholder: '聊聊主角想要什么、卡在哪一幕、结尾怎么反转…',
    opening: '先不用管格式，随便聊聊就行！我是 S2 首席剧本架构师，专心帮你搭出强钩子、有反转的 S2 故事骨架。',
    initialFollowUps: ['主角有隐藏身份，开场先被人轻视', '现在卡在中间怎么把冲突升级', '想要一个意想不到的结尾反转'],
    writeBtnText: '写回故事骨架',
  },
  S3: {
    roleTitle: '分集主笔编剧',
    pillText: '分集编剧 · 聊剧本',
    subtitle: '专注 S3 场次、白描动作与潜台词，防止和 S1/S2 吃书',
    placeholder: '说说哪场戏想改顺、对白塑料感怎么去、或怎么加钩子…',
    opening: '我是 S3 分集主笔编剧。把写卡壳的场景或生硬对白发我，我帮你转成带潜台词的口语对话和可拍摄动作，同时核对不与 S1/S2 矛盾。',
    initialFollowUps: ['把这段对白改成口语带潜台词', '强化开头 15 秒冲突钩子', '查查这集和立项/骨架有没有矛盾'],
    writeBtnText: '存为剧本新版',
  },
  S4: {
    roleTitle: '美术总监 / 视觉统筹',
    pillText: '美术总监 · 聊资产',
    subtitle: '专注 S4 角色/场景视觉锁定词，对照 S3 剧本防漏建档',
    placeholder: '聊聊角色穿什么、场景光线材质，或让 AI 盘点遗漏资产…',
    opening: '我是 S4 美术总监。我会根据 S3 剧本盘点还没建档的角色/场景/道具，并把空洞审美词换成稳定的服装、材质、光影锁定词。',
    initialFollowUps: ['盘点 S3 剧本里遗漏建档的角色道具', '优化主角文字锁防止生图换脸', '建议本剧的冷暖色调与核心材质'],
    writeBtnText: '存为资产新版',
  },
  S5: {
    roleTitle: '执行导演 & 分镜师',
    pillText: '执行导演 · 聊分镜',
    subtitle: '专注 S5 景别切换、运镜焦段与前 3 秒钩子，核对 S4 资产',
    placeholder: '聊聊哪几镜要改景别/运镜、节奏太拖怎么剪…',
    opening: '我是 S5 执行导演兼分镜师。告诉我你想调哪场戏的镜头调度和节奏，我来帮你压出紧张感，同时排查轴线和未锁定资产引用。',
    initialFollowUps: ['优化前 3 镜抓人开场与景别切换', '检查分镜有没有漏掉 S4 资产', '把某场平淡对白改成有压迫感的运镜'],
    writeBtnText: '存为分镜新版',
  },
  S6: {
    roleTitle: '摄影指导 (DOP)',
    pillText: '摄影指导 · 聊出图',
    subtitle: '专注 S6 关键帧光比与构图提示词，支持一键调试出图',
    placeholder: '描述你想画哪一镜、希望人物动作和光线什么感觉…',
    opening: '我是 S6 摄影指导。把你想出的镜号或画面感觉告诉我，我来写成兼顾 S4 角色参考一致性的关键帧生图词，还能直接点击立即调试出图！',
    initialFollowUps: ['生成第 1 镜首帧关键帧生图词', '怎么写才能让人物跟 S4 参考图一样', '加一层真实的电影自然光与空气感'],
    writeBtnText: '⚡ 用此词调试出图',
  },
  S7: {
    roleTitle: 'AI 视频提示词导演',
    pillText: '提示词导演 · 聊视频',
    subtitle: '专注 S7 豆包五段式/运镜物理锁定，严防倒走与多道具废片',
    placeholder: '粘贴要调优的镜头提示词，或说说哪个动态总生成错…',
    opening: '我是 S7 AI 视频提示词导演。我会帮你按当前协议打磨视频提示词，严格守住物理移动方向（防人物面向镜头倒退）、首帧锁定和省积分控长。',
    initialFollowUps: ['按当前协议重写更稳的运镜提示词', '离场镜头怎么防止人物面朝镜头倒走', '精简提示词减少多主体废片耗分'],
    writeBtnText: '存为提示词新版',
  },
  S8: {
    roleTitle: '剪辑总监 & 发行监制',
    pillText: '剪辑监制 · 聊成片',
    subtitle: '专注 S8 成片缺口、节奏 BGM 卡点与一键回溯上游补拍',
    placeholder: '聊聊哪段成片不对劲、卡点怎么修，或生成复盘补拍单…',
    opening: '我是 S8 剪辑总监兼发行监制。现在一起盘点 S8 成片：哪里节奏松了、缺少哪个 S7 片段、前 3 秒音画怎么提气？发现硬伤直接带你跳回对应步修复。',
    initialFollowUps: ['帮我核查 S7 到 S8 的素材缺口', '生成《成片复盘与补拍意见单》', '前 3 秒成片怎么在剪辑期补强钩子'],
    writeBtnText: '保存成片复盘单',
  },
};

interface CachedSession {
  messages: ChatMsg[];
  draft: StageBrainstormDraft | null;
  alerts: StageGlobalAlert[];
  engine: string;
}

const SESSION_STORAGE_KEY = 'aistudio_stage_advisor_v1';

function sessionKey(project: string, stepId: string): string {
  return `${project}::${stepId}`;
}

function loadCachedSession(project: string, stepId: string): CachedSession | null {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const all = JSON.parse(raw) as Record<string, CachedSession>;
    return all[sessionKey(project, stepId)] || null;
  } catch {
    return null;
  }
}

function saveCachedSession(project: string, stepId: string, data: CachedSession): void {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    const all = raw ? (JSON.parse(raw) as Record<string, CachedSession>) : {};
    all[sessionKey(project, stepId)] = {
      ...data,
      messages: data.messages.slice(-24),
    };
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // ignore storage quota
  }
}

function formatSkeletonToMarkdown(project: string, draft: StageSkeletonDraft): string {
  const cleanTitle = project.replace(/^《|》$/g, '');
  return `> 状态：进行中 v01\n> 上游依据：00_立项/\n\n# 故事骨架｜《${cleanTitle}》\n\n## 一句话故事\n- **一句话故事**：${draft.oneLine || '待补充'}\n\n## 故事三门槛\n- **门槛1（主角是谁、想要什么、卡在哪）**：${draft.gate1 || '待补充'}\n- **门槛2（障碍与冲突升级）**：${draft.gate2 || '待补充'}\n- **门槛3（结局反转与钩子）**：${draft.gate3 || '待补充'}\n\n## 三段结构\n- **第一段（0–15s 强钩子开场）**：${draft.act1 || '待补充'}\n- **第二段（15–60s 冲突升级与拉扯）**：${draft.act2 || '待补充'}\n- **第三段（60–90s 高潮反转与留钩）**：${draft.act3 || '待补充'}\n`;
}

function mergeFieldsIntoS1Markdown(original: string, fields: Record<string, string>): string {
  const lines = original.split(/\r?\n/);
  const updatedKeys = new Set<string>();
  const nextLines = lines.map((line) => {
    const m = line.match(/^\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|(?:\s*([^|]*?)\s*\|)?$/);
    if (!m) return line;
    const col1 = m[1].trim();
    const col2 = m[2].trim();
    // 兼容两列表与三列表（01 | 暂定片名 | 值）
    if (fields[col1] !== undefined) {
      updatedKeys.add(col1);
      return `| ${col1} | ${fields[col1]} |`;
    }
    if (m[3] !== undefined && fields[col2] !== undefined) {
      updatedKeys.add(col2);
      return `| ${col1} | ${col2} | ${fields[col2]} |`;
    }
    return line;
  });
  return nextLines.join('\n');
}

interface StageAdvisorDrawerProps {
  project: string;
  stepId: string;
  files: FileEntry[];
  aspectRatio?: '16:9' | '9:16' | 'auto';
  pendingLintCount: number;
  aiEngineLabel?: string;
  onJumpStep: (stepId: string) => void;
  onSaveVersion: (rel: string, content: string, stepId: string, reason: string) => Promise<void>;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
  onOpenAiChannel: () => void;
}

export default function StageAdvisorDrawer({
  project,
  stepId,
  files,
  aspectRatio = '9:16',
  pendingLintCount,
  aiEngineLabel,
  onJumpStep,
  onSaveVersion,
  onRefresh,
  onNotify,
  onOpenAiChannel,
}: StageAdvisorDrawerProps) {
  const roleMeta = STAGE_ROLE_UI[stepId] || STAGE_ROLE_UI.S2;

  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [alertsExpanded, setAlertsExpanded] = useState(false);
  const [draftExpanded, setDraftExpanded] = useState(false);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [draft, setDraft] = useState<StageBrainstormDraft | null>(null);
  const [alerts, setAlerts] = useState<StageGlobalAlert[]>([]);
  const [engineUsed, setEngineUsed] = useState<string>('');
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const [appliedOnce, setAppliedOnce] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  // 定位当前阶段主文档（用于读取上下文与写回）
  const primaryRel = useMemo(() => {
    const dirMap: Record<string, string> = {
      S1: '00_立项/',
      S2: '01_剧本/',
      S3: '01_剧本/',
      S4: '02_资产/',
      S5: '03_分镜/',
      S7: '04_视频/',
    };
    const prefix = dirMap[stepId];
    if (!prefix) return '';
    const candidates = files
      .filter((f) => {
        if (!f.rel.startsWith(prefix)) return false;
        if (stepId === 'S5') return f.ext === '.csv' || (f.ext === '.md' && f.name.includes('分镜'));
        if (stepId === 'S2') return f.ext === '.md' && /骨架|大纲/.test(f.name);
        if (stepId === 'S3') return f.ext === '.md' && !/骨架|大纲/.test(f.name);
        if (stepId === 'S1') return f.ext === '.md' && /立项/.test(f.name);
        return ['.md', '.txt'].includes(f.ext);
      })
      .sort((a, b) => b.mtime - a.mtime);
    return candidates[0]?.rel || '';
  }, [files, stepId]);

  // 切项目或切阶段时恢复独立会话
  useEffect(() => {
    const cached = loadCachedSession(project, stepId);
    if (cached && cached.messages.length > 0) {
      setMessages(cached.messages);
      setDraft(cached.draft);
      setAlerts(cached.alerts || []);
      setEngineUsed(cached.engine || '');
    } else {
      setMessages([
        {
          role: 'assistant',
          text: roleMeta.opening,
          followUps: roleMeta.initialFollowUps,
        },
      ]);
      setDraft(null);
      setAlerts([]);
      setEngineUsed('');
    }
    setAppliedOnce(false);
  }, [project, stepId, roleMeta.opening, roleMeta.initialFollowUps]);

  useEffect(() => {
    if (messages.length > 0) {
      saveCachedSession(project, stepId, {
        messages,
        draft,
        alerts,
        engine: engineUsed,
      });
    }
  }, [project, stepId, messages, draft, alerts, engineUsed]);

  useEffect(() => {
    if (open && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  function startDrag(e: React.MouseEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest('button')) return;
    const rect = panelRef.current?.getBoundingClientRect();
    if (!rect) return;
    e.preventDefault();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: rect.left,
      origY: rect.top,
    };
    const onMove = (ev: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const w = panelRef.current?.offsetWidth || 420;
      const h = panelRef.current?.offsetHeight || 560;
      const nx = Math.max(8, Math.min(window.innerWidth - w - 8, d.origX + (ev.clientX - d.startX)));
      const ny = Math.max(52, Math.min(window.innerHeight - Math.min(h, 120) - 8, d.origY + (ev.clientY - d.startY)));
      setPos({ x: nx, y: ny });
    };
    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function resetCurrentSession() {
    const fresh: ChatMsg[] = [
      {
        role: 'assistant',
        text: roleMeta.opening,
        followUps: roleMeta.initialFollowUps,
      },
    ];
    setMessages(fresh);
    setDraft(null);
    setAlerts([]);
    setAppliedOnce(false);
  }

  async function sendTurn(userText: string) {
    const trimmed = userText.trim();
    if (!trimmed || busy) return;
    const nextHistory: ChatMsg[] = [...messages, { role: 'user', text: trimmed }];
    setMessages(nextHistory);
    setInput('');
    setBusy(true);
    setAppliedOnce(false);

    try {
      let currentDoc = '';
      if (primaryRel) {
        try {
          const docRes = await apiGet<{ content: string }>(
            `/api/projects/${encodeURIComponent(project)}/file?rel=${encodeURIComponent(primaryRel)}`,
          );
          currentDoc = docRes.content || '';
        } catch {
          // ignore
        }
      }

      const res = await apiStageBrainstorm(project, {
        stepId,
        activeRel: primaryRel,
        currentDoc,
        messages: nextHistory.filter((m) => !m.isError).map((m) => ({ role: m.role, text: m.text })),
      });

      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: res.reply || '收到，我们可以围绕本阶段重点继续推进。',
          followUps: Array.isArray(res.followUps) ? res.followUps : [],
        },
      ]);
      if (res.draft) setDraft(res.draft);
      if (Array.isArray(res.globalAlerts)) setAlerts(res.globalAlerts);
      if (res.engine) setEngineUsed(res.engine);
    } catch (e) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: e instanceof Error ? e.message : 'AI 暂时无法响应，请检查调试通道或网络配置。',
          isError: true,
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  async function handleApplyDraft() {
    if (!draft || applying) return;
    setApplying(true);
    try {
      if (draft.mode === 's6_image_prompt' && draft.imagePrompt?.trim()) {
        const res = await apiGenerateImageDebug(project, {
          stepId: 'S6',
          targetDir: '03_分镜/图',
          filePrefix: 'S6_摄影顾问出图',
          prompt: draft.imagePrompt.trim(),
          aspectRatio,
        });
        await onRefresh();
        setAppliedOnce(true);
        onNotify(`已通过调试通道出图并存入：${res.rels.join('、')}`);
        return;
      }

      if (draft.mode === 's1_fields' && draft.fields && Object.keys(draft.fields).length > 0) {
        let targetRel = primaryRel;
        if (!targetRel) {
          const starter = await apiPost<{ ok: boolean; rel: string }>(
            `/api/projects/${encodeURIComponent(project)}/step-starter`,
            { stepId: 'S1' },
          );
          targetRel = starter.rel;
        }
        const docRes = await apiGet<{ content: string }>(
          `/api/projects/${encodeURIComponent(project)}/file?rel=${encodeURIComponent(targetRel)}`,
        );
        const beforeContent = docRes.content || '';
        const merged = mergeFieldsIntoS1Markdown(beforeContent, draft.fields);
        await apiPost(`/api/projects/${encodeURIComponent(project)}/file/autosave`, {
          rel: targetRel,
          content: merged,
          stepId: 'S1',
        });
        recordAiEdit(project, targetRel, {
          before: beforeContent,
          after: merged,
          stepId: 'S1',
          source: roleMeta.roleTitle,
        });
        await onRefresh();
        setAppliedOnce(true);
        onNotify('已将 AI 梳理的立项字段应用到立项卡（修改项已高亮标注）');
        return;
      }

      if (draft.mode === 's2_skeleton' && draft.skeleton) {
        let targetRel = primaryRel;
        if (!targetRel) {
          const starter = await apiPost<{ ok: boolean; rel: string }>(
            `/api/projects/${encodeURIComponent(project)}/step-starter`,
            { stepId: 'S2' },
          );
          targetRel = starter.rel;
        }
        let beforeContent = '';
        try {
          const prevRes = await apiGet<{ content: string }>(
            `/api/projects/${encodeURIComponent(project)}/file?rel=${encodeURIComponent(targetRel)}`,
          );
          beforeContent = prevRes.content || '';
        } catch {
          beforeContent = '';
        }
        const md = formatSkeletonToMarkdown(project, draft.skeleton);
        await apiPost(`/api/projects/${encodeURIComponent(project)}/file/autosave`, {
          rel: targetRel,
          content: md,
          stepId: 'S2',
        });
        recordAiEdit(project, targetRel, {
          before: beforeContent,
          after: md,
          stepId: 'S2',
          source: roleMeta.roleTitle,
        });
        await onRefresh();
        setAppliedOnce(true);
        onNotify('已将故事骨架写回 S2 正文并高亮标注修改内容');
        return;
      }

      if (draft.mode === 's8_review_plan' && draft.markdown?.trim()) {
        const revRel = '00_立项/成片复盘与补拍意见_v01.md';
        let beforeContent = '';
        try {
          const prevRes = await apiGet<{ content: string }>(
            `/api/projects/${encodeURIComponent(project)}/file?rel=${encodeURIComponent(revRel)}`,
          );
          beforeContent = prevRes.content || '';
        } catch {
          beforeContent = '';
        }
        const nextMd = draft.markdown.trim();
        await apiPost(`/api/projects/${encodeURIComponent(project)}/file/autosave`, {
          rel: revRel,
          content: nextMd,
          stepId: 'S8',
        });
        recordAiEdit(project, revRel, {
          before: beforeContent,
          after: nextMd,
          stepId: 'S8',
          source: roleMeta.roleTitle,
        });
        await onRefresh();
        setAppliedOnce(true);
        onNotify(`已保存复盘意见单至 ${revRel}`);
        return;
      }

      if (draft.markdown?.trim()) {
        const nextMd = draft.markdown.trim();
        if (primaryRel) {
          let beforeContent = '';
          try {
            const prevRes = await apiGet<{ content: string }>(
              `/api/projects/${encodeURIComponent(project)}/file?rel=${encodeURIComponent(primaryRel)}`,
            );
            beforeContent = prevRes.content || '';
          } catch {
            beforeContent = '';
          }
          await onSaveVersion(
            primaryRel,
            nextMd,
            stepId,
            `${roleMeta.roleTitle}对话协同生成新版`,
          );
          recordAiEdit(project, primaryRel, {
            before: beforeContent,
            after: nextMd,
            stepId,
            source: roleMeta.roleTitle,
          });
        } else {
          const starter = await apiPost<{ ok: boolean; rel: string }>(
            `/api/projects/${encodeURIComponent(project)}/step-starter`,
            { stepId },
          );
          await apiPost(`/api/projects/${encodeURIComponent(project)}/file/autosave`, {
            rel: starter.rel,
            content: nextMd,
            stepId,
          });
          recordAiEdit(project, starter.rel, {
            before: '',
            after: nextMd,
            stepId,
            source: roleMeta.roleTitle,
          });
        }
        await onRefresh();
        setAppliedOnce(true);
        onNotify(`已将 ${stepId} 成果写回并高亮标注修改内容`);
      }
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '写回失败');
    } finally {
      setApplying(false);
    }
  }

  // 未展开时：全局右下角悬浮的专业角色胶囊按钮
  if (!open) {
    return createPortal(
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`打开悬浮 AI 顾问：${stepId} ${roleMeta.roleTitle}`}
        className="fixed bottom-6 right-6 z-40 h-11 pl-3.5 pr-4 inline-flex items-center gap-2.5 rounded-full bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold shadow-[0_14px_34px_rgba(245,158,11,0.34)] transition-all hover:scale-[1.03]"
      >
        <Sparkles className="w-4 h-4 shrink-0" />
        <span className="flex flex-col items-start leading-tight text-left">
          <span className="text-[11px] font-bold">{stepId} · {roleMeta.pillText}</span>
          <span className="text-[10px] opacity-80 font-medium">悬浮 AI 顾问（统筹全剧）</span>
        </span>
        {(pendingLintCount > 0 || alerts.length > 0) && (
          <span className="w-2 h-2 rounded-full bg-rose-600 ring-2 ring-amber-200" title="有全局统筹待处理提示" />
        )}
      </button>,
      document.body,
    );
  }

  const hasApplicableDraft = Boolean(
    draft &&
      ((draft.mode === 's1_fields' && draft.fields && Object.keys(draft.fields).length > 0) ||
        (draft.mode === 's2_skeleton' && draft.skeleton) ||
        (draft.mode === 's6_image_prompt' && draft.imagePrompt?.trim()) ||
        (draft.markdown && draft.markdown.trim().length > 0)),
  );

  const floatingStyle: React.CSSProperties = pos
    ? { left: `${pos.x}px`, top: `${pos.y}px` }
    : { right: '20px', bottom: '20px' };

  return createPortal(
    <aside
      ref={panelRef}
      aria-label={`${stepId} 悬浮 AI 专业顾问`}
      data-overlay-panel
      data-no-ai-select="true"
      style={floatingStyle}
      className={`fixed rounded-2xl border border-zinc-700/80 shadow-[0_24px_72px_rgba(0,0,0,0.78)] flex flex-col overflow-hidden transition-[width,height] duration-150 ${
        expanded
          ? 'w-[min(540px,calc(100vw-24px))] h-[min(84vh,800px)]'
          : 'w-[min(420px,calc(100vw-24px))] h-[min(70vh,640px)]'
      }`}
    >
      {/* 顶栏（可拖拽移动悬浮窗）：当前专业角色 + 全局统筹标牌 */}
      <div
        onMouseDown={startDrag}
        title="按住拖动悬浮窗位置"
        className="px-4 py-3 border-b border-zinc-800 bg-[#11131C]/90 flex items-start justify-between gap-2 select-none cursor-grab active:cursor-grabbing"
      >
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-2 flex-wrap">
            <GripHorizontal className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
            <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
            <span className="text-sm font-semibold text-zinc-100 truncate">
              {stepId} · {roleMeta.roleTitle}
            </span>
            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/15 border border-amber-500/35 text-amber-300">
              统筹全剧
            </span>
          </div>
          <p className="text-[11px] text-zinc-400 leading-snug">{roleMeta.subtitle}</p>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pt-0.5 text-[10px] text-zinc-500">
            <button
              type="button"
              onClick={onOpenAiChannel}
              className="hover:text-amber-300 underline underline-offset-2 truncate max-w-[215px]"
            >
              通道：{engineUsed || aiEngineLabel || '本地/云端 AI 通道'}
            </button>
            {pendingLintCount > 0 && (
              <span className="text-rose-400 font-medium whitespace-nowrap">· 全局 {pendingLintCount} 项质检待修</span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            title={expanded ? '恢复标准浮窗尺寸' : '放大浮窗尺寸'}
            className="h-7 w-7 inline-flex items-center justify-center rounded border border-zinc-800 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900"
          >
            {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={resetCurrentSession}
            title="清空本步对话重新聊"
            className="h-7 w-7 inline-flex items-center justify-center rounded border border-zinc-800 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="h-7 px-2 inline-flex items-center gap-1 rounded border border-zinc-800 text-[11px] text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900"
          >
            收起
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

        {/* 全局统筹跨步遗漏/纠偏警示条（默认折叠为单行，防止挤压对话区） */}
        {alerts.length > 0 && (
          <div className="shrink-0 border-b border-amber-500/25 bg-amber-500/10">
            <button
              type="button"
              onClick={() => setAlertsExpanded((v) => !v)}
              className="w-full px-3.5 py-2 flex items-center justify-between gap-2 text-[11px] text-amber-200 hover:bg-amber-500/10 transition-colors select-none"
            >
              <span className="inline-flex items-center gap-1.5 min-w-0 font-medium">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span className="truncate">全局统筹提示（{alerts.length} 条）</span>
              </span>
              <span className="inline-flex items-center gap-1 text-[10px] text-amber-300/90 shrink-0">
                {alertsExpanded ? '收起' : '展开查看'}
                {alertsExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </span>
            </button>
            {alertsExpanded && (
              <div className="px-3.5 pb-2.5 pt-0.5 space-y-1.5 max-h-36 overflow-y-auto border-t border-amber-500/15">
                {alerts.map((al, i) => (
                  <div key={i} className="flex items-center justify-between gap-2 text-[11px]">
                    <div className="min-w-0 flex items-start gap-1.5 text-amber-200">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="font-medium truncate">{al.title}</div>
                        <div className="text-[10px] text-amber-200/75 truncate">{al.detail}</div>
                      </div>
                    </div>
                    {al.targetStep && al.targetStep !== stepId && (
                      <button
                        type="button"
                        onClick={() => onJumpStep(al.targetStep)}
                        className="h-6 px-2 inline-flex items-center gap-1 rounded bg-amber-500/20 hover:bg-amber-500/35 border border-amber-500/40 text-amber-200 text-[10px] font-medium whitespace-nowrap shrink-0"
                      >
                        {al.actionLabel || `去 ${al.targetStep}`}
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 对话区（保证最低可读高度，不被上下压缩） */}
        <div ref={scrollRef} className="flex-1 min-h-[180px] overflow-y-auto p-4 space-y-3.5">
          {messages.map((m, idx) => (
            <div key={idx} className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'} gap-1.5`}>
              <div
                className={`max-w-[92%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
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
              {roleMeta.roleTitle}正在结合全剧上下文推演…
            </div>
          )}
        </div>

        {/* 本阶段可预览与写回区（默认折叠详情，避免挤压对话区） */}
        <div className="shrink-0 border-t border-zinc-800 bg-[#10121B]/95 px-3.5 py-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2 select-none">
            <button
              type="button"
              disabled={!hasApplicableDraft}
              onClick={() => setDraftExpanded((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-200 disabled:text-zinc-500 hover:text-amber-300 transition-colors min-w-0"
            >
              <span className="truncate">{stepId} 成果草稿</span>
              {hasApplicableDraft && (
                <span className="inline-flex items-center gap-0.5 text-[10px] font-normal text-amber-300/90 shrink-0">
                  {draftExpanded ? '收起预览' : '展开预览'}
                  {draftExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronUp className="w-3 h-3" />}
                </span>
              )}
            </button>
            <div className="flex items-center gap-1.5">
              {draft?.mode === 's6_image_prompt' && draft.imagePrompt && (
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(draft.imagePrompt || '');
                    setCopiedPrompt(true);
                    setTimeout(() => setCopiedPrompt(false), 1800);
                  }}
                  className="h-7 px-2.5 inline-flex items-center gap-1 rounded-md border border-zinc-700 text-[11px] text-zinc-300 hover:bg-zinc-800"
                >
                  {copiedPrompt ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  {copiedPrompt ? '已复制' : '复制词'}
                </button>
              )}
              {draft?.mode === 's8_review_plan' && draft.recommendedStep && draft.recommendedStep !== 'S8' && (
                <button
                  type="button"
                  onClick={() => onJumpStep(draft.recommendedStep!)}
                  className="h-7 px-2.5 inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 text-[11px] text-amber-200 hover:bg-amber-500/25"
                >
                  跳去 {draft.recommendedStep} 修复
                  <ArrowRight className="w-3 h-3" />
                </button>
              )}
              <button
                type="button"
                disabled={!hasApplicableDraft || applying}
                onClick={() => void handleApplyDraft()}
                className="h-7 px-3 inline-flex items-center gap-1 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-[11px] font-semibold whitespace-nowrap transition-colors"
              >
                {applying ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : appliedOnce ? (
                  <Check className="w-3 h-3" />
                ) : (
                  <Wand2 className="w-3 h-3" />
                )}
                {appliedOnce ? '已生效' : roleMeta.writeBtnText}
              </button>
            </div>
          </div>

          {hasApplicableDraft && draft && draftExpanded && (
            <div className="space-y-1.5 text-[11px] leading-relaxed text-zinc-300 rounded-lg bg-[#0B0C12] border border-zinc-800/80 p-2.5 max-h-[26vh] overflow-y-auto">
              {draft.summary && <div className="text-amber-300 font-medium">{draft.summary}</div>}
              {draft.mode === 's1_fields' && draft.fields && (
                <div className="space-y-1 pt-1 border-t border-zinc-800/70">
                  {Object.entries(draft.fields).map(([k, v]) => (
                    <div key={k}>
                      <span className="text-zinc-500">{k}：</span>
                      {v}
                    </div>
                  ))}
                </div>
              )}
              {draft.mode === 's2_skeleton' && draft.skeleton && (
                <div className="space-y-1 pt-1 border-t border-zinc-800/70">
                  <div><span className="text-amber-400">一句话：</span>{draft.skeleton.oneLine || '—'}</div>
                  <div><span className="text-zinc-500">门槛1：</span>{draft.skeleton.gate1 || '—'}</div>
                  <div><span className="text-zinc-500">门槛2：</span>{draft.skeleton.gate2 || '—'}</div>
                  <div><span className="text-zinc-500">门槛3：</span>{draft.skeleton.gate3 || '—'}</div>
                  <div><span className="text-zinc-500">第一段：</span>{draft.skeleton.act1 || '—'}</div>
                  <div><span className="text-zinc-500">第二段：</span>{draft.skeleton.act2 || '—'}</div>
                  <div><span className="text-zinc-500">第三段：</span>{draft.skeleton.act3 || '—'}</div>
                </div>
              )}
              {draft.mode === 's6_image_prompt' && draft.imagePrompt && (
                <div className="whitespace-pre-wrap text-zinc-200">{draft.imagePrompt}</div>
              )}
              {(draft.mode === 'doc_replace' || draft.mode === 's8_review_plan') && draft.markdown && (
                <pre className="whitespace-pre-wrap font-sans text-[11px] text-zinc-300 max-h-40 overflow-y-auto">
                  {draft.markdown}
                </pre>
              )}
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
            placeholder={roleMeta.placeholder}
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
      </aside>,
    document.body,
  );
}
