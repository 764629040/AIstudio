import { useEffect, useMemo, useRef, useState } from 'react';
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
  RefreshCw,
  Lock,
  MessageSquareWarning,
} from 'lucide-react';
import { apiGet, apiPost, mediaUrl, type ReclassifyPayload } from '../api.ts';
import AssetReclassifyModal from './AssetReclassifyModal.tsx';
import type { AssetMetaEntry, DecisionQuestion, FileEntry, S7Protocol, StarAdoption } from '../types.ts';

function isReferenceOrSpecDoc(rel: string): boolean {
  const name = (rel.split('/').pop() || '').toLowerCase();
  return (
    name.includes('规范') ||
    name.includes('指南') ||
    name.includes('协议') ||
    name.includes('模板') ||
    name.includes('贴图对照') ||
    name.includes('待审总表') ||
    name.includes('审核总表') ||
    name.includes('说明') ||
    /^readme(\.[a-z0-9]+)?$/i.test(name)
  );
}

interface DocWorkspaceProps {
  project: string;
  stepId: string;
  files: FileEntry[];
  allProjectFiles?: FileEntry[];
  stars?: Record<string, StarAdoption>;
  agentStatus?: string;
  viewerMode: boolean;
  s1Decisions?: DecisionQuestion[];
  s7Protocol?: S7Protocol;
  onSwitchS7Protocol?: (protocol: S7Protocol) => Promise<void>;
  onSaveVersion: (rel: string, content: string, stepId: string, reason: string) => Promise<void>;
  onRequestRevise: (file: string, fixRequest: string) => Promise<void>;
  onOpenMcpGuide?: () => void;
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

function splitMdCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function isMdSepLine(line: string): boolean {
  const t = line.trim();
  if (!t.includes('|')) return false;
  const cells = splitMdCells(t);
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function extractFirstStoryboardMdTable(md: string): {
  headers: string[];
  rows: string[][];
  startLine: number;
  endLine: number;
} | null {
  const lines = md.split(/\r?\n/);
  const keywords = ['镜号', '镜头', '画面动作', '画面', '景别', '生成组', '组号', '时长'];
  let fallback: { headers: string[]; rows: string[][]; startLine: number; endLine: number } | null = null;
  let i = 0;
  while (i < lines.length - 1) {
    const cur = lines[i].trim();
    const next = lines[i + 1]?.trim() || '';
    if (cur.includes('|') && isMdSepLine(next)) {
      const headers = splitMdCells(cur);
      const rows: string[][] = [];
      let j = i + 2;
      while (j < lines.length) {
        const rl = lines[j].trim();
        if (!rl || !rl.includes('|') || isMdSepLine(rl)) break;
        const cells = splitMdCells(rl);
        rows.push(headers.map((_, idx) => cells[idx] ?? ''));
        j += 1;
      }
      if (headers.length >= 2 && rows.length > 0) {
        const candidate = { headers, rows, startLine: i, endLine: j - 1 };
        if (headers.some((h) => keywords.some((kw) => h.includes(kw)))) {
          return candidate;
        }
        if (!fallback) fallback = candidate;
      }
      i = j;
    } else {
      i += 1;
    }
  }
  return fallback;
}

function replaceMdTableInRaw(
  raw: string,
  table: { headers: string[]; startLine: number; endLine: number },
  nextBodyRows: string[][],
): string {
  const lines = raw.split(/\r?\n/);
  const sep = `| ${table.headers.map(() => '---').join(' | ')} |`;
  const headerLine = `| ${table.headers.join(' | ')} |`;
  const bodyLines = nextBodyRows.map(
    (r) => `| ${table.headers.map((_, ci) => (r[ci] ?? '').replace(/\|/g, '｜').replace(/\r?\n/g, ' ')).join(' | ')} |`,
  );
  const before = lines.slice(0, table.startLine);
  const after = lines.slice(table.endLine + 1);
  return [...before, headerLine, sep, ...bodyLines, ...after].join('\n');
}

interface ResolvedRefSlot {
  slot: string;
  rel: string | null;
  fileName: string;
  role: string;
  hint?: string;
}

function resolveLocalImageForToken(
  rawCell: string,
  allImageFiles: FileEntry[],
  stars: Record<string, StarAdoption>,
): FileEntry | null {
  const clean = rawCell.replace(/[`*]/g, '').trim();
  if (!clean) return null;

  // 1. 直接路径或文件名命中
  const exactPath = allImageFiles.find((f) => clean.includes(f.rel) || clean.includes(f.name));
  if (exactPath) return exactPath;

  const starredRels = new Set(Object.values(stars).map((s) => s.rel));
  const pickBest = (candidates: FileEntry[]) => {
    if (candidates.length === 0) return null;
    const starHit = candidates.find((c) => starredRels.has(c.rel));
    if (starHit) return starHit;
    return [...candidates].sort((a, b) => b.mtime - a.mtime)[0];
  };

  // 2. 资产编号命中（CH001 / SCN001 / SC001 / PR001 / AN001）
  const assetMatch = clean.match(/\b((?:CH|SCN|SC|PR|AN)\d{2,4})\b/i);
  if (assetMatch) {
    const code = assetMatch[1].toLowerCase();
    const hits = allImageFiles.filter((f) => f.name.toLowerCase().includes(code) || f.rel.toLowerCase().includes(code));
    const best = pickBest(hits);
    if (best) return best;
  }

  // 3. 分镜号命中（s01_k01 或 k01）
  const shotFullMatch = clean.match(/\b(s\d+_k\d+)\b/i);
  if (shotFullMatch) {
    const token = shotFullMatch[1].toLowerCase();
    const hits = allImageFiles.filter((f) => f.name.toLowerCase().includes(token));
    const best = pickBest(hits);
    if (best) return best;
  }
  const shotShortMatch = clean.match(/(?:^|[\s|/_-])(k\d{2,3})(?=$|[\s|/_.-])/i);
  if (shotShortMatch) {
    const token = shotShortMatch[1].toLowerCase();
    const hits = allImageFiles.filter(
      (f) =>
        f.rel.startsWith('03_分镜/') &&
        new RegExp(`(?:^|[_-])${token}(?=$|[_.-])`, 'i').test(f.name),
    );
    const best = pickBest(hits);
    if (best) return best;
  }

  return null;
}

function extractRefsFromS7Block(
  block: string,
  allImageFiles: FileEntry[],
  stars: Record<string, StarAdoption>,
): ResolvedRefSlot[] {
  const results: ResolvedRefSlot[] = [];
  const seenSlots = new Set<string>();

  // 1. 优先识别反引号包裹的本地图片路径
  const backtickMatches = Array.from(block.matchAll(/`([^`]+\.(?:jpg|jpeg|png|webp))`/gi));
  backtickMatches.forEach((m, idx) => {
    const rel = m[1];
    const slot = `<图片${idx + 1}>`;
    seenSlots.add(slot);
    results.push({
      slot,
      rel,
      fileName: rel.split('/').pop() || rel,
      role: inferRefRole(rel),
    });
  });

  if (results.length > 0) return results;

  // 2. 解析 Markdown 参考图映射表格（适配《云南续集》独立提示词文件：图片 1 / k01 / CH002 / 短链）
  const lines = block.split(/\r?\n/);
  let i = 0;
  while (i < lines.length - 1) {
    const cur = lines[i].trim();
    const next = lines[i + 1]?.trim() || '';
    if (cur.includes('|') && isMdSepLine(next)) {
      const headers = splitMdCells(cur);
      const looksLikeRefTable = headers.some((h) =>
        ['图片', '参考', '槽位', '图号', '素材', '短链', '资产', '贴图', '编号'].some((kw) => h.includes(kw)),
      );
      let j = i + 2;
      while (j < lines.length) {
        const rl = lines[j].trim();
        if (!rl || !rl.includes('|') || isMdSepLine(rl)) break;
        const cells = splitMdCells(rl);
        const joined = cells.join(' ');
        const slotMatch = joined.match(/<图片\s*(\d+)>|@图片\s*(\d+)|图片\s*(\d+)/i);
        if (looksLikeRefTable || slotMatch) {
          const num = slotMatch ? slotMatch[1] || slotMatch[2] || slotMatch[3] : String(results.length + 1);
          const slot = `<图片${num}>`;
          if (!seenSlots.has(slot)) {
            const matchedImg = resolveLocalImageForToken(joined, allImageFiles, stars);
            const urlMatch = joined.match(/https?:\/\/\S+/i);
            const nonSlotCells = cells.filter((c) => c && !/^(?:<|@)?图片\s*\d+>?$/i.test(c) && !/^\d+$/.test(c));
            const labelCell = nonSlotCells[0] || joined.slice(0, 32);
            const roleCell = nonSlotCells[1] || (matchedImg ? inferRefRole(matchedImg.rel) : '表格/短链绑定参考图');
            if (matchedImg || urlMatch || /(?:CH|SCN|SC|PR|AN)\d+|\bk\d{2,3}\b|\.(?:jpg|jpeg|png|webp)/i.test(joined)) {
              seenSlots.add(slot);
              results.push({
                slot,
                rel: matchedImg ? matchedImg.rel : null,
                fileName: matchedImg ? matchedImg.name : labelCell,
                role: roleCell,
                hint: !matchedImg && urlMatch ? urlMatch[0] : undefined,
              });
            }
          }
        }
        j += 1;
      }
      i = j;
    } else {
      i += 1;
    }
  }

  return results;
}

export function DocWorkspace({
  project,
  stepId,
  files,
  allProjectFiles = [],
  stars = {},
  agentStatus = 'idle',
  viewerMode,
  s1Decisions = [],
  s7Protocol = 'doubao-five-part',
  onSwitchS7Protocol,
  onSaveVersion,
  onRequestRevise,
  onOpenMcpGuide,
  onNotify,
  onRefresh,
}: DocWorkspaceProps) {
  const { primaryFiles, referenceFiles, textFiles } = useMemo(() => {
    const allowedExts = stepId === 'S4' ? ['.md', '.txt', '.json'] : ['.md', '.txt'];
    const all = files.filter((f) => allowedExts.includes(f.ext) && !/^readme(\.[a-z0-9]+)?$/i.test(f.name));
    let filtered = all;
    if (stepId === 'S1') {
      const pitchDocs = all.filter((f) => f.name.includes('立项'));
      filtered = pitchDocs.sort((a, b) => Number(b.name.includes('立项卡')) - Number(a.name.includes('立项卡')));
    } else if (stepId === 'S2') {
      filtered = all.filter((f) => f.name.includes('骨架') || f.name.includes('大纲') || f.name.includes('梗概'));
    } else if (stepId === 'S3') {
      const scripts = all.filter((f) => !f.name.includes('骨架') && !f.name.includes('大纲') && !f.name.includes('梗概'));
      filtered = scripts.sort((a, b) => Number(b.name.includes('剧本')) - Number(a.name.includes('剧本')));
    } else if (stepId === 'S7') {
      filtered = [...all].sort((a, b) => {
        const aRef = isReferenceOrSpecDoc(a.rel) ? 1 : 0;
        const bRef = isReferenceOrSpecDoc(b.rel) ? 1 : 0;
        if (aRef !== bRef) return aRef - bRef;
        const aPrompt = a.name.includes('提示词') || /(?:^|[_-])(?:GRP|G)\d+/i.test(a.name) ? 0 : 1;
        const bPrompt = b.name.includes('提示词') || /(?:^|[_-])(?:GRP|G)\d+/i.test(b.name) ? 0 : 1;
        if (aPrompt !== bPrompt) return aPrompt - bPrompt;
        return a.rel.localeCompare(b.rel, 'zh-CN');
      });
    }

    const primary = filtered.filter((f) => !isReferenceOrSpecDoc(f.rel));
    const refs = filtered.filter((f) => isReferenceOrSpecDoc(f.rel));
    return {
      primaryFiles: primary,
      referenceFiles: refs,
      textFiles: [...primary, ...refs],
    };
  }, [files, stepId]);

  const allImageFiles = useMemo(
    () => (allProjectFiles.length ? allProjectFiles : files).filter((f) => ['.png', '.jpg', '.jpeg', '.webp'].includes(f.ext)),
    [allProjectFiles, files],
  );

  const [selectedRel, setSelectedRel] = useState(textFiles[0]?.rel || '');
  const [content, setContent] = useState('');
  const [dirty, setDirty] = useState(false);
  const [externalChanged, setExternalChanged] = useState(false);
  const [reason, setReason] = useState('');
  const [aiCmd, setAiCmd] = useState('');
  const [groupNotes, setGroupNotes] = useState<Record<string, string>>({});
  const [s1ViewMode, setS1ViewMode] = useState<'form' | 'raw'>(stepId === 'S1' ? 'form' : 'raw');
  const [showDecisionModal, setShowDecisionModal] = useState(false);
  const [decisionPicks, setDecisionPicks] = useState<Record<string, string>>({});
  const [aiBusy, setAiBusy] = useState(false);
  const [semanticAudit, setSemanticAudit] = useState<string>('');
  const isSpecReadOnly = Boolean(selectedRel && isReferenceOrSpecDoc(selectedRel));

  const loadedKeyRef = useRef('');
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  const selectedMtime = useMemo(
    () => textFiles.find((f) => f.rel === selectedRel)?.mtime ?? 0,
    [textFiles, selectedRel],
  );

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

  async function pullSelectedFile(force = false) {
    if (!selectedRel) {
      setContent('');
      setDirty(false);
      setExternalChanged(false);
      loadedKeyRef.current = '';
      return;
    }
    const key = `${project}::${selectedRel}`;
    const isSameFile = loadedKeyRef.current === key;
    if (!force && isSameFile && dirtyRef.current) {
      // 未保存草稿保护：绝不因为后台 SSE 热更新冲刷用户正在输入的文字
      setExternalChanged(true);
      return;
    }
    try {
      const d = await apiGet<{ rel: string; content: string }>(
        `/api/projects/${encodeURIComponent(project)}/file?rel=${encodeURIComponent(selectedRel)}`,
      );
      setContent(d.content);
      setDirty(false);
      setExternalChanged(false);
      loadedKeyRef.current = key;
    } catch {
      // ignore transient read failure
    }
  }

  useEffect(() => {
    pullSelectedFile(false);
    // 仅在切换剧目、切换文件、或当前文件磁盘 mtime 真正变化时触发，避免无关 SSE 冲刷编辑框
  }, [project, selectedRel, selectedMtime]);

  const s1Rows = useMemo(() => (stepId === 'S1' ? parseS1Table(content) : []), [stepId, content]);

  const [copiedGrp, setCopiedGrp] = useState('');

  // S7 提示词单解析：同时兼容「单文件多组 ## GRP/## G01」与「每组独立 .md 文件」＋ 表格/短链贴图对位卡
  const promptGroups = useMemo(() => {
    if (stepId !== 'S7' || !content.trim()) return [];
    const multiBlocks = content
      .split(/(?=^#{2,3}\s+(?:GRP|G)\d+\b)/im)
      .filter((b) => /^#{2,3}\s+(?:GRP|G)\d+\b/im.test(b.trim()));

    const rawEntries: { title: string; fullBlock: string; bodyOnly: string }[] = [];
    if (multiBlocks.length > 0) {
      multiBlocks.forEach((block, idx) => {
        const title = (block.split('\n')[0] || `GRP0${idx + 1}`).replace(/^#+\s*/, '').trim();
        const bodyOnly = block
          .split('\n')
          .filter((l) => !l.startsWith('#') && !l.startsWith('- **') && !l.startsWith('---'))
          .join('\n')
          .trim();
        rawEntries.push({ title, fullBlock: block, bodyOnly });
      });
    } else {
      const baseName = selectedRel.split('/').pop() || '提示词单';
      const h1 = content.match(/^#\s+(.+)$/m);
      const title = h1 ? h1[1].trim() : baseName.replace(/\.[^.]+$/, '');
      const promptSec = content.match(
        /^#{2,3}\s+[^\n]*(?:提交模型|Prompt\s*原文|提示词正文|五段式)[^\n]*\r?\n([\s\S]*?)(?=\r?\n^##\s+|\s*$)/im,
      );
      if (promptSec) {
        const bodyOnly = promptSec[1]
          .replace(/```[a-z]*\r?\n?/gi, '')
          .replace(/```/g, '')
          .trim();
        rawEntries.push({ title, fullBlock: content, bodyOnly });
      } else if (
        /【全局基因|【主体|【时间|【表演|【声音|0-0\.5s|0-1s|<图片\d+>|图片\s*1/i.test(content) ||
        /(?:^|[_-])(?:GRP|G)\d+/i.test(baseName)
      ) {
        const bodyOnly = content
          .split('\n')
          .filter((l) => !l.startsWith('#') && !l.trim().startsWith('|') && !l.startsWith('---'))
          .join('\n')
          .trim();
        rawEntries.push({ title, fullBlock: content, bodyOnly });
      }
    }

    return rawEntries.map((entry, idx) => {
      const isMulti = entry.fullBlock.includes('多镜') || /\d+(?:\.\d+)?-\d+(?:\.\d+)?s/i.test(entry.fullBlock);
      const limit = isMulti ? 400 : 200;
      const len = entry.bodyOnly.replace(/[#>*`|\-\s]/g, '').length;
      const refs = extractRefsFromS7Block(entry.fullBlock, allImageFiles, stars);
      return {
        key: `grp_${idx}`,
        title: entry.title,
        isMulti,
        limit,
        len,
        over: s7Protocol === 'compact' && len > limit,
        bodyOnly: entry.bodyOnly,
        refs,
      };
    });
  }, [stepId, content, selectedRel, s7Protocol, allImageFiles, stars]);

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
        setDirty(false);
        setExternalChanged(false);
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
    setDirty(false);
    setExternalChanged(false);
    setShowDecisionModal(false);
  }

  return (
    <section className="space-y-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
          {primaryFiles.map((f) => (
            <button
              key={f.rel}
              onClick={() => setSelectedRel(f.rel)}
              className={`h-8 px-3 rounded-md text-xs font-mono transition-colors whitespace-nowrap ${
                selectedRel === f.rel
                  ? 'bg-zinc-800 text-zinc-100 border border-amber-500/60'
                  : 'bg-[#111114] text-zinc-300 border border-zinc-800 hover:text-zinc-100'
              }`}
            >
              {f.name}
            </button>
          ))}
          {referenceFiles.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap pl-1.5 border-l border-zinc-800/90">
              <span className="text-[11px] text-zinc-500 select-none whitespace-nowrap">规范/参考</span>
              {referenceFiles.map((f) => (
                <button
                  key={f.rel}
                  onClick={() => setSelectedRel(f.rel)}
                  title="只读规范/参考文档（不可直接编辑）"
                  className={`h-8 px-2.5 inline-flex items-center gap-1 rounded-md text-xs font-mono transition-colors whitespace-nowrap ${
                    selectedRel === f.rel
                      ? 'bg-zinc-900 text-zinc-200 border border-zinc-600'
                      : 'bg-[#0c0c0f] text-zinc-500 border border-zinc-800/80 hover:text-zinc-300'
                  }`}
                >
                  <Lock className="w-3 h-3 text-zinc-500" />
                  {f.name}
                </button>
              ))}
            </div>
          )}
          {stepId === 'S1' && textFiles.length > 0 && !isSpecReadOnly && (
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

        {!viewerMode && selectedRel && !isSpecReadOnly && (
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
              className="h-8 w-36 bg-[#09090B] border border-zinc-700/80 rounded-md px-2.5 text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500"
            />
            <button
              onClick={async () => {
                await onSaveVersion(selectedRel, content, stepId, reason);
                setReason('');
                setDirty(false);
                setExternalChanged(false);
              }}
              className="h-8 px-3.5 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold whitespace-nowrap transition-colors"
            >
              <Save className="w-3.5 h-3.5" />
              {dirty ? '存为新版本 *' : '存为新版本'}
            </button>
          </div>
        )}
      </div>

      {/* 外部热更新防丢字提醒条 */}
      {externalChanged && (
        <div className="px-3.5 py-2.5 rounded-md border border-amber-700/70 bg-amber-950/30 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-amber-200">
            本地磁盘上的 <span className="font-mono">{selectedRel}</span> 已有外部更新，已自动保留你未保存的草稿以防丢字。
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => pullSelectedFile(true)}
              className="h-7 px-2.5 inline-flex items-center gap-1 rounded bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold whitespace-nowrap"
            >
              <RefreshCw className="w-3 h-3" />
              拉取最新覆盖草稿
            </button>
            <button
              type="button"
              onClick={() => setExternalChanged(false)}
              className="h-7 px-2.5 rounded border border-zinc-700 text-zinc-300 hover:bg-zinc-800 whitespace-nowrap"
            >
              继续编辑草稿
            </button>
          </div>
        </div>
      )}

      {/* S7 模型协议切换 + 原生《贴图对位卡》 */}
      {stepId === 'S7' && (
        <div className="space-y-4">
          <div className="p-3.5 rounded-lg border border-zinc-800 bg-[#111114] flex flex-wrap items-center justify-between gap-3 select-none">
            <div className="space-y-0.5 min-w-0">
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
                      <div className="pt-2 border-t border-zinc-800/80 space-y-2 select-none">
                        <div className="text-[11px] font-medium text-zinc-400">
                          贴图对位卡（自动关联本剧本地资产/分镜图与表格短链，手工贴入画布按序上传）
                        </div>
                        <div className="flex flex-wrap gap-3">
                          {g.refs.map((r) => (
                            <div key={r.slot} className="flex items-center gap-2.5 min-w-[200px]">
                              {r.rel ? (
                                <MappingThumb src={mediaUrl(project, r.rel)} alt={r.fileName} />
                              ) : (
                                <div className="w-16 h-20 rounded bg-zinc-900 border border-zinc-800 flex flex-col items-center justify-center text-zinc-500 px-1 text-center shrink-0">
                                  <ImageIcon className="w-4 h-4 mb-1" />
                                  <span className="text-[10px] leading-tight">外链/待落盘</span>
                                </div>
                              )}
                              <div className="min-w-0 space-y-0.5">
                                <div className="text-xs font-mono font-semibold text-amber-400">{r.slot}</div>
                                <div className="text-xs font-mono text-zinc-200 truncate max-w-[160px]" title={r.rel || r.fileName}>
                                  {r.fileName}
                                </div>
                                <div className="text-[11px] text-zinc-500 truncate max-w-[160px]" title={r.hint || r.role}>
                                  {r.role}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div className="pt-2 border-t border-zinc-800/80 text-[11px] text-rose-400 select-none">
                        未检测到绑定的参考图路径或表格映射，请补充反引号路径或在参考图表中写明 图片 1 与资产/镜号（如 k01 / CH002）。
                      </div>
                    )}

                    {/* 组级人工批注入口（仅进打回工单，不写进提示词正文） */}
                    {!viewerMode && !isSpecReadOnly && (
                      <div className="pt-2.5 border-t border-zinc-800/80 flex items-center gap-2">
                        <input
                          value={groupNotes[g.key] || ''}
                          onChange={(e) => setGroupNotes((prev) => ({ ...prev, [g.key]: e.target.value }))}
                          placeholder={`针对 ${g.title.split('｜')[0]} 写人工批注（仅进打回工单）`}
                          className="flex-1 min-w-0 h-8 bg-[#09090B] border border-zinc-800 hover:border-zinc-700 rounded px-2.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500"
                        />
                        <button
                          type="button"
                          disabled={!(groupNotes[g.key] || '').trim()}
                          title={!(groupNotes[g.key] || '').trim() ? '先输入本组人工批注再打回' : '按组号精准派发打回工单'}
                          onClick={async () => {
                            const note = (groupNotes[g.key] || '').trim();
                            if (!note) return;
                            await onRequestRevise(selectedRel, `[${g.title.split('｜')[0]}] ${note}`);
                            setGroupNotes((prev) => ({ ...prev, [g.key]: '' }));
                          }}
                          className="h-8 px-2.5 inline-flex items-center gap-1 rounded border border-rose-800/70 bg-rose-950/40 hover:bg-rose-900/60 disabled:border-zinc-800 disabled:bg-zinc-900 disabled:text-zinc-500 disabled:cursor-not-allowed text-[11px] text-rose-200 whitespace-nowrap shrink-0 transition-colors"
                        >
                          <MessageSquareWarning className="w-3 h-3" />
                          按组打回
                        </button>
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
        <div className="py-12 text-center rounded-lg border border-dashed border-zinc-800 text-xs text-zinc-500 select-none">
          该步骤尚无文档文件，请先由本地 Agent 生成或新建项目模板。
        </div>
      ) : isSpecReadOnly ? (
        <div className="rounded-lg border border-zinc-800 bg-[#0d0d10] overflow-hidden select-none">
          <div className="px-4 py-2.5 border-b border-zinc-800/90 bg-zinc-900/50 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-zinc-300">
              <Lock className="w-3.5 h-3.5 text-zinc-400" />
              只读规范 / 参考说明（已锁定防误改）
            </span>
            <span className="font-mono text-[11px] text-zinc-500 truncate">{selectedRel}</span>
          </div>
          <pre className="p-4 max-h-[520px] overflow-y-auto whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-zinc-300 select-none">
            {content || '（空文档）'}
          </pre>
        </div>
      ) : stepId === 'S1' && s1ViewMode === 'form' && s1Rows.length > 0 ? (
        <div className="rounded-lg border border-zinc-700/80 bg-[#111114] overflow-hidden">
          <div className="px-4 py-2 border-b border-zinc-800 bg-zinc-900/60 flex items-center justify-between text-[11px] select-none">
            <span className="inline-flex items-center gap-1.5 font-medium text-amber-300">
              <Pencil className="w-3 h-3" />
              可编辑表单区（填写后点击右上角「存为新版本」）
            </span>
            <span className="font-mono text-zinc-500">{s1Rows.length} 项字段</span>
          </div>
          <div className="divide-y divide-zinc-800/80">
            {s1Rows.map((row, idx) => (
              <div key={row.key} className="grid grid-cols-1 md:grid-cols-12 gap-3 px-4 py-2.5 items-center">
                <div className="md:col-span-4 flex items-baseline gap-2 select-none">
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
                      setDirty(true);
                    }}
                    className="w-full h-8 bg-[#09090B] border border-zinc-700/80 hover:border-zinc-600 rounded px-2.5 text-sm text-zinc-100 focus:outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500/40"
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="rounded-lg border border-zinc-700/80 bg-[#09090B] overflow-hidden">
          <div className="px-4 py-2 border-b border-zinc-800 bg-zinc-900/60 flex flex-wrap items-center justify-between gap-2 text-[11px] select-none">
            <span className="inline-flex items-center gap-1.5 font-medium text-amber-300">
              <Pencil className="w-3 h-3" />
              {viewerMode ? '只读审阅区' : '可编辑正文区（直接修改，存为新版本绝不覆盖旧稿）'}
            </span>
            <span className="font-mono text-zinc-500 truncate">{selectedRel}</span>
          </div>
          <textarea
            value={content}
            readOnly={viewerMode}
            onChange={(e) => {
              setContent(e.target.value);
              setDirty(true);
            }}
            rows={18}
            spellCheck={false}
            className="w-full bg-[#09090B] p-4 font-mono text-[13px] leading-relaxed text-zinc-100 focus:outline-none focus:bg-[#0b0b0e]"
          />
        </div>
      )}

      {/* AI 语义审稿结果区 */}
      {semanticAudit && (
        <div className="p-4 rounded-lg bg-[#111114] border border-zinc-700 space-y-2">
          <div className="flex items-center justify-between select-none">
            <span className="text-xs font-semibold text-emerald-400">AI 语义审稿意见（故事 / 白描 / 可视化校验）</span>
            <button onClick={() => setSemanticAudit('')} className="text-zinc-500 hover:text-zinc-300">
              <X className="w-4 h-4" />
            </button>
          </div>
          <pre className="whitespace-pre-wrap text-xs leading-relaxed text-zinc-200 font-sans select-none">{semanticAudit}</pre>
        </div>
      )}

      {/* 底部协作改版条：同时支持派发本地反重力信箱 & 平台即时试跑 */}
      {!viewerMode && selectedRel && !isSpecReadOnly && (
        <div className="space-y-2 pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={aiCmd}
              onChange={(e) => setAiCmd(e.target.value)}
              placeholder="输入整篇修改批注或提示词微调意见即可启用下方按钮（例：把第 1 场配音稿再压短到 10 字以内）"
              className="flex-1 min-w-[200px] h-10 bg-[#09090B] border border-zinc-700/80 hover:border-zinc-600 rounded-md px-3.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500/40"
            />
            <button
              disabled={!aiCmd.trim() || aiBusy}
              title={!aiCmd.trim() ? '请先在左侧输入修改意见以启用试跑' : '由导演台内置模型即时试跑并另存新版本'}
              onClick={() => runGeminiAssist('revise')}
              className="h-10 px-3.5 inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 disabled:opacity-45 disabled:cursor-not-allowed text-xs font-medium text-zinc-100 whitespace-nowrap transition-colors"
            >
              {aiBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5 text-amber-400" />}
              即时试跑出新版
            </button>
            <button
              disabled={!aiCmd.trim()}
              title={!aiCmd.trim() ? '请先在左侧输入修改意见后再派发给本地 Agent' : '写入 .pipeline/inbox.json 等待本地 Agent 拉取修改'}
              onClick={async () => {
                await onRequestRevise(selectedRel, aiCmd.trim());
                setAiCmd('');
              }}
              className="h-10 px-4 inline-flex items-center gap-1.5 rounded-md bg-zinc-100 hover:bg-white disabled:bg-zinc-800 disabled:text-zinc-400 disabled:cursor-not-allowed text-zinc-950 text-xs font-semibold whitespace-nowrap transition-colors"
            >
              <Send className="w-3.5 h-3.5" />
              派发反重力改版
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400 select-none">
            <span>
              {!aiCmd.trim()
                ? '按钮置灰原因：尚未填写修改批注（输入意见后「即时试跑出新版」与「派发反重力改版」即刻可用）。'
                : '修改意见已就绪：可点击「即时试跑出新版」直接出稿，或「派发反重力改版」写入本地信箱。'}
            </span>
            {agentStatus === 'idle' && onOpenMcpGuide && (
              <button
                type="button"
                onClick={onOpenMcpGuide}
                className="text-amber-400 hover:text-amber-300 underline underline-offset-2 whitespace-nowrap shrink-0"
              >
                本地 Agent 待机（idle）· 查看 MCP / 接入方式 →
              </button>
            )}
          </div>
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
  agentStatus?: string;
  viewerMode: boolean;
  onSaveVersion: (rel: string, content: string, stepId: string, reason: string) => Promise<void>;
  onRequestRevise?: (file: string, fixRequest: string) => Promise<void>;
  onOpenMcpGuide?: () => void;
}

export function StoryboardCsvView({
  project,
  files,
  agentStatus = 'idle',
  viewerMode,
  onSaveVersion,
  onRequestRevise,
  onOpenMcpGuide,
}: StoryboardCsvViewProps) {
  const boardFiles = useMemo(
    () =>
      files
        .filter((f) => !f.rel.startsWith('03_分镜/图/') && (f.ext === '.csv' || f.ext === '.md') && !/^readme/i.test(f.name))
        .sort((a, b) => Number(b.name.includes('分镜')) - Number(a.name.includes('分镜')) || b.mtime - a.mtime),
    [files],
  );
  const [selectedRel, setSelectedRel] = useState(boardFiles[0]?.rel || '');
  const [raw, setRaw] = useState('');
  const [viewMode, setViewMode] = useState<'table' | 'raw'>('table');
  const [dirty, setDirty] = useState(false);
  const [externalChanged, setExternalChanged] = useState(false);
  // 镜级/组级人工批注：仅存界面态并进入打回工单，绝不写进 CSV/MD 影响 AI 生成
  const [shotNotes, setShotNotes] = useState<Record<string, string>>({});

  const loadedKeyRef = useRef('');
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  const selectedMtime = useMemo(
    () => boardFiles.find((f) => f.rel === selectedRel)?.mtime ?? 0,
    [boardFiles, selectedRel],
  );
  const isMd = selectedRel.toLowerCase().endsWith('.md');

  useEffect(() => {
    setShotNotes({});
  }, [project, selectedRel]);

  useEffect(() => {
    if (boardFiles.length && !boardFiles.some((f) => f.rel === selectedRel)) {
      setSelectedRel(boardFiles[0].rel);
    } else if (!boardFiles.length) {
      setSelectedRel('');
    }
  }, [boardFiles, selectedRel]);

  async function pullBoardFile(force = false) {
    if (!selectedRel) {
      setRaw('');
      setDirty(false);
      setExternalChanged(false);
      loadedKeyRef.current = '';
      return;
    }
    const key = `${project}::${selectedRel}`;
    const isSame = loadedKeyRef.current === key;
    if (!force && isSame && dirtyRef.current) {
      setExternalChanged(true);
      return;
    }
    try {
      const d = await apiGet<{ rel: string; content: string }>(
        `/api/projects/${encodeURIComponent(project)}/file?rel=${encodeURIComponent(selectedRel)}`,
      );
      setRaw(d.content);
      setDirty(false);
      setExternalChanged(false);
      loadedKeyRef.current = key;
    } catch {
      // ignore transient error
    }
  }

  useEffect(() => {
    pullBoardFile(false);
  }, [project, selectedRel, selectedMtime]);

  const mdTable = useMemo(() => (isMd ? extractFirstStoryboardMdTable(raw) : null), [isMd, raw]);
  const csvRows = useMemo(
    () => (!isMd ? raw.split(/\r?\n/).filter((l) => l.trim().length > 0).map((l) => l.split(',')) : []),
    [isMd, raw],
  );
  const headers = isMd ? mdTable?.headers || [] : csvRows[0] || [];
  const bodyRows = isMd ? mdTable?.rows || [] : csvRows.slice(1);

  const totalSec = useMemo(() => {
    const durIdx = headers.findIndex((h) => h.includes('时长') || h.includes('秒数'));
    if (durIdx < 0) return null;
    return bodyRows.reduce((sum, r) => {
      const m = String(r[durIdx] || '').match(/(\d+(?:\.\d+)?)/);
      return sum + (m ? Number(m[1]) : 0);
    }, 0);
  }, [headers, bodyRows]);

  function updateCell(rowIdx: number, colIdx: number, val: string) {
    if (isMd && mdTable) {
      const cleanVal = val.replace(/\|/g, '｜').replace(/\r?\n/g, ' ');
      const nextBody = bodyRows.map((r, ri) =>
        ri === rowIdx ? headers.map((_, ci) => (ci === colIdx ? cleanVal : r[ci] ?? '')) : r,
      );
      setRaw(replaceMdTableInRaw(raw, mdTable, nextBody));
      setDirty(true);
      return;
    }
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
      if (h.includes('段号') || h.includes('场号')) return 'SEG01';
      if (h.includes('生成组') || h.includes('组号')) return 'GRP02';
      if (h.includes('镜号') || h.includes('镜头')) return `s01_k${String(bodyRows.length + 1).padStart(2, '0')}`;
      if (h.includes('时长')) return '4';
      if (h.includes('景别')) return '中景';
      if (h.includes('运镜') || h.includes('机位')) return '摇';
      return '';
    });
    if (isMd && mdTable) {
      setRaw(replaceMdTableInRaw(raw, mdTable, [...bodyRows, newRow]));
    } else {
      setRaw([raw.trim(), newRow.join(',')].join('\n'));
    }
    setDirty(true);
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          {boardFiles.map((f) => (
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
              {bodyRows.length} 镜 · 累计 {Number.isInteger(totalSec) ? totalSec : totalSec.toFixed(1)}s
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex p-0.5 rounded-md bg-[#111114] border border-zinc-800">
            <button
              onClick={() => setViewMode('table')}
              className={`px-2.5 py-1 rounded text-xs whitespace-nowrap ${
                viewMode === 'table' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400'
              }`}
            >
              表格直编
            </button>
            <button
              onClick={() => setViewMode('raw')}
              className={`px-2.5 py-1 rounded text-xs whitespace-nowrap ${
                viewMode === 'raw' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400'
              }`}
            >
              {isMd ? 'Markdown 原文' : 'CSV 原文'}
            </button>
          </div>

          {!viewerMode && selectedRel && (
            <>
              {headers.length > 0 && (
                <button
                  onClick={addEmptyRow}
                  className="h-8 px-3 inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-[#111114] hover:bg-zinc-800 text-xs text-zinc-200 whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" /> 加一镜
                </button>
              )}
              <button
                onClick={async () => {
                  await onSaveVersion(selectedRel, raw, 'S5', '分镜/生成组表行内修订');
                  setDirty(false);
                  setExternalChanged(false);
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

      {externalChanged && (
        <div className="px-3.5 py-2.5 rounded-md border border-amber-700/70 bg-amber-950/30 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-amber-200">
            磁盘上的 <span className="font-mono">{selectedRel}</span> 已有外部更新，已锁定当前未保存分镜草稿以防丢字。
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => pullBoardFile(true)}
              className="h-7 px-2.5 inline-flex items-center gap-1 rounded bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold whitespace-nowrap"
            >
              <RefreshCw className="w-3 h-3" />
              拉取最新覆盖草稿
            </button>
            <button
              type="button"
              onClick={() => setExternalChanged(false)}
              className="h-7 px-2.5 rounded border border-zinc-700 text-zinc-300 hover:bg-zinc-800 whitespace-nowrap"
            >
              继续编辑草稿
            </button>
          </div>
        </div>
      )}

      {!selectedRel ? (
        <div className="py-12 text-center rounded-lg border border-dashed border-zinc-800 text-xs text-zinc-500 select-none">
          03_分镜/ 尚无 .csv 或 .md 分镜表文件，请先导入剧目或派发 Agent 生成。
        </div>
      ) : viewMode === 'raw' || headers.length === 0 ? (
        <div className="rounded-lg border border-zinc-700/80 bg-[#09090B] overflow-hidden">
          <div className="px-4 py-2 border-b border-zinc-800 bg-zinc-900/60 flex items-center justify-between text-[11px] select-none">
            <span className="inline-flex items-center gap-1.5 font-medium text-amber-300">
              <Pencil className="w-3 h-3" />
              可编辑源码区（修改后点右上角存为新版本）
            </span>
            <span className="font-mono text-zinc-500 truncate">{selectedRel}</span>
          </div>
          <textarea
            value={raw}
            readOnly={viewerMode}
            onChange={(e) => {
              setRaw(e.target.value);
              setDirty(true);
            }}
            rows={18}
            spellCheck={false}
            className="w-full bg-[#09090B] p-4 font-mono text-xs leading-relaxed text-zinc-100 focus:outline-none"
          />
        </div>
      ) : (
        (() => {
          const idColIdx = headers.findIndex(
            (h) => h.includes('镜号') || h.includes('生成组号') || h.includes('组号') || h.includes('镜头'),
          );
          const filledNotes = Object.entries(shotNotes).filter(([, v]) => v.trim().length > 0);
          return (
            <div className="space-y-3 min-w-0 max-w-full">
              {/* 可编辑标识条 + 镜级人工批注汇总派发 */}
              <div className="px-3.5 py-2 rounded-md border border-zinc-800 bg-[#111114] flex flex-wrap items-center justify-between gap-2 text-[11px] select-none">
                <div className="flex flex-wrap items-center gap-3 text-zinc-400">
                  <span className="inline-flex items-center gap-1 text-amber-300 font-medium">
                    <Pencil className="w-3 h-3" />
                    深色描边单元格可直接编辑
                  </span>
                  <span className="text-zinc-700" aria-hidden="true">·</span>
                  <span>右侧「人工批注」列不写入 CSV/AI 正文，仅用于按镜号生成打回工单</span>
                </div>
                {!viewerMode && onRequestRevise && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={filledNotes.length === 0}
                      title={
                        filledNotes.length === 0
                          ? '在下方表格右侧「人工批注」列填写任意镜号意见后即可打包打回'
                          : `将 ${filledNotes.length} 条镜级批注打包派发给本地 Agent`
                      }
                      onClick={async () => {
                        if (filledNotes.length === 0) return;
                        const summary = filledNotes.map(([k, note]) => `[${k}] ${note.trim()}`).join('\n');
                        await onRequestRevise(selectedRel, `镜级人工批注打回（共 ${filledNotes.length} 处）：\n${summary}`);
                        setShotNotes({});
                      }}
                      className="h-7 px-2.5 inline-flex items-center gap-1 rounded bg-rose-600 hover:bg-rose-500 disabled:bg-zinc-800 disabled:text-zinc-400 disabled:cursor-not-allowed text-white font-medium whitespace-nowrap transition-colors"
                    >
                      <MessageSquareWarning className="w-3 h-3" />
                      打包打回镜级批注{filledNotes.length > 0 ? ` (${filledNotes.length})` : ''}
                    </button>
                    {agentStatus === 'idle' && onOpenMcpGuide && (
                      <button
                        type="button"
                        onClick={onOpenMcpGuide}
                        className="text-amber-400 hover:text-amber-300 underline underline-offset-2 whitespace-nowrap"
                      >
                        Agent 接入方式 →
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div className="w-full max-w-full overflow-x-auto rounded-lg border border-zinc-800 bg-[#111114]">
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="border-b border-zinc-800 bg-zinc-900/80 text-zinc-400 select-none">
                      {headers.map((h, i) => (
                        <th key={i} className="px-3 py-2.5 font-medium whitespace-nowrap">
                          {h}
                        </th>
                      ))}
                      {!viewerMode && (
                        <th className="px-3 py-2.5 font-medium whitespace-nowrap text-amber-300 border-l border-zinc-800 bg-zinc-900/95">
                          人工批注（仅进打回工单）
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {bodyRows.map((r, ri) => {
                      const rowId = (idColIdx >= 0 ? r[idColIdx] : '') || `第${ri + 1}行`;
                      const noteKey = `${rowId}`;
                      const curNote = shotNotes[noteKey] || '';
                      return (
                        <tr key={ri} className="hover:bg-zinc-900/35">
                          {headers.map((h, ci) => {
                            const isIdCol =
                              h === '镜号' ||
                              h === '镜头号' ||
                              h === '段号' ||
                              h === '生成组号' ||
                              h === '组号' ||
                              h === '包含镜号';
                            const isNum = h.includes('时长') || h.includes('字数') || h.includes('秒数');
                            const isWide = h.includes('画面') || h.includes('动作') || h.includes('台词') || h.includes('时间落点');
                            return (
                              <td key={ci} className="p-1.5 align-top">
                                <input
                                  value={r[ci] ?? ''}
                                  readOnly={viewerMode}
                                  onChange={(e) => updateCell(ri, ci, e.target.value)}
                                  className={`h-8 rounded px-2 text-xs focus:outline-none transition-colors ${
                                    isIdCol
                                      ? 'w-24 font-mono text-zinc-300 bg-zinc-900/50 border border-transparent hover:border-zinc-700 focus:bg-[#09090B] focus:border-amber-500'
                                      : `bg-[#09090B] border border-zinc-800/90 hover:border-zinc-600 focus:border-amber-500 focus:ring-1 focus:ring-amber-500/35 text-zinc-100 ${
                                          isNum ? 'w-16 font-mono tabular-nums text-right' : isWide ? 'w-52' : 'w-24'
                                        }`
                                  }`}
                                />
                              </td>
                            );
                          })}
                          {!viewerMode && (
                            <td className="p-1.5 align-top border-l border-zinc-800/80 bg-[#0d0d11]">
                              <div className="flex items-center gap-1.5 w-60">
                                <input
                                  value={curNote}
                                  onChange={(e) =>
                                    setShotNotes((prev) => ({
                                      ...prev,
                                      [noteKey]: e.target.value,
                                    }))
                                  }
                                  placeholder={`批注 ${rowId}（不改表）`}
                                  className="flex-1 min-w-0 h-8 bg-[#09090B] border border-amber-500/30 hover:border-amber-500/60 focus:border-amber-400 rounded px-2 text-xs text-amber-100 placeholder:text-zinc-500 focus:outline-none"
                                />
                                {onRequestRevise && (
                                  <button
                                    type="button"
                                    disabled={!curNote.trim()}
                                    title={!curNote.trim() ? `填写 ${rowId} 批注后可按镜打回` : `仅将 ${rowId} 的人工批注派发为打回工单`}
                                    onClick={async () => {
                                      if (!curNote.trim()) return;
                                      await onRequestRevise(selectedRel, `[${rowId}] ${curNote.trim()}`);
                                      setShotNotes((prev) => ({ ...prev, [noteKey]: '' }));
                                    }}
                                    className="h-8 px-2 rounded bg-rose-600/90 hover:bg-rose-500 disabled:bg-zinc-800 disabled:text-zinc-500 disabled:cursor-not-allowed text-[11px] font-medium text-white whitespace-nowrap shrink-0"
                                  >
                                    打回
                                  </button>
                                )}
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })()
      )}
    </section>
  );
}

interface VideoGalleryViewProps {
  project: string;
  stepId: 'S7' | 'S8';
  files: FileEntry[];
  assetMeta?: Record<string, AssetMetaEntry>;
  agentStatus?: string;
  viewerMode: boolean;
  onUpload: (targetDir: string, file: File) => void;
  onRequestGen?: (instruction: string) => void;
  onReclassify?: (payload: ReclassifyPayload) => Promise<void>;
  onOpenMcpGuide?: () => void;
}

export function VideoGalleryView({
  project,
  stepId,
  files,
  assetMeta = {},
  agentStatus = 'idle',
  viewerMode,
  onUpload,
  onRequestGen,
  onReclassify,
  onOpenMcpGuide,
}: VideoGalleryViewProps) {
  const videos = files.filter((f) => ['.mp4', '.mov', '.webm'].includes(f.ext));
  const [promptNote, setPromptNote] = useState('');
  const [editVideoTarget, setEditVideoTarget] = useState<FileEntry | null>(null);
  const targetDir = stepId === 'S8' ? '05_成片' : '04_视频';

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-zinc-800/80 select-none">
        <div className="min-w-0">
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
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <input
              value={promptNote}
              onChange={(e) => setPromptNote(e.target.value)}
              placeholder="输入确认通过的生成组号即可启用派发（例：GRP01 提示词已锁定，请绑定首帧生成 11s 视频落盘至 04_视频/）"
              className="flex-1 min-w-[200px] h-10 bg-[#09090B] border border-zinc-700/80 hover:border-zinc-600 rounded-md px-3.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500/40"
            />
            <button
              disabled={!promptNote.trim()}
              title={!promptNote.trim() ? '请先输入确认通过的生成组号与生成指令' : '将生视频任务写入 .pipeline/inbox.json'}
              onClick={() => {
                if (promptNote.trim()) {
                  onRequestGen(promptNote.trim());
                  setPromptNote('');
                }
              }}
              className="h-10 px-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-400 disabled:cursor-not-allowed text-zinc-950 text-xs font-semibold whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              派发 Agent 生视频
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400 select-none">
            <span>
              {!promptNote.trim()
                ? '按钮置灰原因：尚未填写要生成的组号与说明（输入后即刻可点击，指令将写入 .pipeline/inbox.json）。'
                : '指令已就绪：点击后写入 .pipeline/inbox.json，由本地 Agent 执行生视频并热同步至下方片库。'}
            </span>
            {agentStatus === 'idle' && onOpenMcpGuide && (
              <button
                type="button"
                onClick={onOpenMcpGuide}
                className="text-amber-400 hover:text-amber-300 underline underline-offset-2 whitespace-nowrap shrink-0"
              >
                本地 Agent 当前待机（idle），查看 MCP / 接入方式 →
              </button>
            )}
          </div>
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
