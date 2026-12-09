import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  MessageSquarePlus,
  Sparkles,
  Eye,
  MoreHorizontal,
  ChevronDown,
  ChevronUp,
  History,
  Info,
  LayoutGrid,
  List,
  Layers,
  Table2,
  Clapperboard,
  ArrowRight,
  FolderInput,
} from 'lucide-react';
import { apiGet, apiPost, mediaUrl, type ReclassifyPayload } from '../api.ts';
import {
  AI_EDIT_EVENT,
  acknowledgeAiEditKey,
  clearAiEditRecord,
  computeLineDiff,
  countDiffChanges,
  getAiEditRecord,
  type AiEditRecord,
} from '../utils/aiEditTracker.ts';
import AssetReclassifyModal from './AssetReclassifyModal.tsx';
import InfoHint from './InfoHint.tsx';
import MarkdownRenderer from './MarkdownRenderer.tsx';
import S4AssetCardsView from './S4AssetCardsView.tsx';
import S5StoryboardStudio from './S5StoryboardStudio.tsx';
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

const CORE_S1_FIELDS = new Set(['暂定片名', '组合逻辑（一句）', '集数 × 单集时长', '画幅 / 平台']);

const S1_FIELD_PLACEHOLDERS: Record<string, string> = {
  暂定片名: '填写这部短剧的名字',
  题材组合: '例：都市悬疑 × 强反转',
  '组合逻辑（一句）': '用一句话说清主角遇到什么事、最后有什么反转',
  受众: '例：18–35 岁喜欢反转剧情的短视频观众',
  基调: '例：节奏紧凑、情绪克制、结尾留钩',
  '集数 × 单集时长': '例：1集 × 90秒',
  更新节奏: '例：先做完第 1 集试水',
  '画幅 / 平台': '例：9:16 竖屏 / 抖音',
  '画面基座（拟真/半漫/卡通/混合）': '例：拟真电影基座 / 半漫风格',
  '混搭容忍度（允许跨基座 / 同基座内变体）': '例：同基座内统一画风',
  视觉风格: '例：夜景冷暖对比、电影浅景深',
  '语言 / 旁白 / 字幕': '例：普通话 / 无旁白 / 加字幕',
  制作方式: '例：AI 生成图生视频为主',
  '产能（每周集数 / 每镜重生成次数）': '例：每镜 2–3 次抽卡',
  合规红线: '例：无真人肖像、无真实品牌、无擦边',
  交付终点: '例：到成片',
  '参考作品 ×3（各参考点）': '例：写 1–3 部你喜欢的片子及参考亮点',
};

interface DocWorkspaceProps {
  project: string;
  stepId: string;
  files: FileEntry[];
  allProjectFiles?: FileEntry[];
  stars?: Record<string, StarAdoption>;
  exampleFields?: string[];
  manualFields?: string[];
  focusFieldKey?: string;
  focusFieldNonce?: number;
  agentStatus?: string;
  viewerMode: boolean;
  s1Decisions?: DecisionQuestion[];
  s7Protocol?: S7Protocol;
  onSwitchS7Protocol?: (protocol: S7Protocol) => Promise<void>;
  onS1ExtrasExpandedChange?: (expanded: boolean) => void;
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

function stripMdFormatting(val: string): string {
  return val
    .replace(/^\*\*|\*\*$/g, '')
    .replace(/^__|__$/g, '')
    .replace(/^`|`$/g, '')
    .trim();
}

function sanitizePitchMarkdown(md: string): string {
  return md.replace(/\s*[·・•\-–—]?\s*自动保存验证[A-Za-z0-9_-]*/g, '');
}

const SPOTLIGHT_CARD_CLASS = 'rounded-xl spotlight-card overflow-hidden';

const SPOTLIGHT_INPUT_CLASS = 'spotlight-input';

function getLogicalStem(fileName: string): string {
  return fileName
    .replace(/\.(md|txt|csv|json)$/i, '')
    .replace(/_v\d+$/i, '')
    .trim();
}

function splitFrontMeta(md: string): { rawMetaLines: string[]; metaLines: string[]; body: string } {
  const lines = md.split(/\r?\n/);
  const rawMetaLines: string[] = [];
  const metaLines: string[] = [];
  const bodyLines: string[] = [];
  const metaRe = /^\s*>\s*(?:状态|锁定时间|上游依据|本版改了什么|版本|创建时间|生成时间)\s*[:：]/;
  let seenNonMetaBody = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!seenNonMetaBody && metaRe.test(line)) {
      rawMetaLines.push(line);
      metaLines.push(line.replace(/^\s*>\s*/, '').trim());
      continue;
    }
    if (!seenNonMetaBody && (/^\s*#\s+/.test(line) || line.trim() === '')) {
      bodyLines.push(line);
      continue;
    }
    seenNonMetaBody = true;
    bodyLines.push(line);
  }

  return {
    rawMetaLines,
    metaLines,
    body: bodyLines.join('\n').replace(/^\n+/, ''),
  };
}

type StructuredDocBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'kv'; prefix: string; boldLabel: boolean; label: string; sep: string; value: string }
  | { type: 'speaker'; label: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'code'; lang: string; value: string }
  | { type: 'quote'; value: string }
  | { type: 'paragraph'; prefix: string; value: string }
  | { type: 'hr' };

function stripInlineMd(text: string): string {
  return text.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1');
}

function isMdSepRow(line: string): boolean {
  const t = line.trim();
  if (!t.includes('|')) return false;
  const cells = t
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function splitMdRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function parseStructuredDoc(cleanBody: string): StructuredDocBlock[] {
  const lines = (cleanBody || '').split(/\r?\n/);
  const blocks: StructuredDocBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const t = rawLine.trim();
    if (!t) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (t.startsWith('```')) {
      const lang = t.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', lang, value: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Headings (# .. ####)
    const hMatch = t.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      blocks.push({
        type: 'heading',
        level: hMatch[1].length,
        text: stripInlineMd(hMatch[2].trim()),
      });
      i += 1;
      continue;
    }

    // Markdown table
    if (t.includes('|') && i + 1 < lines.length && isMdSepRow(lines[i + 1])) {
      const headers = splitMdRow(t).map((h) => stripInlineMd(h));
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length) {
        const rl = lines[i].trim();
        if (!rl || !rl.includes('|') || isMdSepRow(rl)) break;
        const cells = splitMdRow(rl);
        rows.push(headers.map((_, idx) => stripInlineMd(cells[idx] ?? '')));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Blockquote inside body
    if (t.startsWith('>')) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(stripInlineMd(lines[i].trim().replace(/^>\s?/, '')));
        i += 1;
      }
      blocks.push({ type: 'quote', value: qLines.join('\n') });
      continue;
    }

    // Bold key-value: "- **Label**：Val" | "1. **Label**：Val" | "**Label**：Val"
    const boldKv = t.match(/^((?:[-*•]|\d+\.)\s+)?\*\*([^*]{1,40})\*\*\s*([:：])\s*(.*)$/);
    if (boldKv) {
      blocks.push({
        type: 'kv',
        prefix: boldKv[1] || '',
        boldLabel: true,
        label: boldKv[2].trim(),
        sep: boldKv[3],
        value: stripInlineMd(boldKv[4] || ''),
      });
      i += 1;
      continue;
    }

    // Plain list key-value: "- 阅读稿：..." | "- 配音稿：..."
    const plainKv = t.match(/^((?:[-*•]|\d+\.)\s+)([^:：\n]{1,24})([:：])\s*(.*)$/);
    if (plainKv) {
      blocks.push({
        type: 'kv',
        prefix: plainKv[1],
        boldLabel: false,
        label: stripInlineMd(plainKv[2].trim()),
        sep: plainKv[3],
        value: stripInlineMd(plainKv[4] || ''),
      });
      i += 1;
      continue;
    }

    // Standalone bold speaker line: "**陈九**"
    const speakerMatch = t.match(/^\*\*([^*]{1,24})\*\*$/);
    if (speakerMatch) {
      blocks.push({ type: 'speaker', label: speakerMatch[1].trim() });
      i += 1;
      continue;
    }

    // Plain list item without colon
    const listMatch = t.match(/^((?:[-*•]|\d+\.)\s+)(.+)$/);
    if (listMatch) {
      blocks.push({
        type: 'paragraph',
        prefix: listMatch[1],
        value: stripInlineMd(listMatch[2].trim()),
      });
      i += 1;
      continue;
    }

    // Plain paragraph (group consecutive plain lines)
    const pLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        cur.startsWith('#') ||
        cur.startsWith('>') ||
        cur.startsWith('```') ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(cur) ||
        /^((?:[-*•]|\d+\.)\s+)?\*\*[^*]{1,40}\*\*\s*[:：]/.test(cur) ||
        /^((?:[-*•]|\d+\.)\s+)/.test(cur) ||
        /^\*\*[^*]{1,24}\*\*$/.test(cur) ||
        (cur.includes('|') && i + 1 < lines.length && isMdSepRow(lines[i + 1]))
      ) {
        break;
      }
      pLines.push(stripInlineMd(cur));
      i += 1;
    }
    blocks.push({ type: 'paragraph', prefix: '', value: pLines.join('\n') });
  }

  return blocks;
}

function serializeStructuredDoc(rawMetaLines: string[], blocks: StructuredDocBlock[]): string {
  const out: string[] = [];
  if (rawMetaLines.length > 0) {
    out.push(rawMetaLines.join('\n'));
  }

  blocks.forEach((b, idx) => {
    const prev = idx > 0 ? blocks[idx - 1] : null;
    const isTightList =
      (b.type === 'kv' && b.prefix && prev?.type === 'kv' && prev.prefix) ||
      (b.type === 'kv' && b.prefix && prev?.type === 'speaker') ||
      (b.type === 'paragraph' && b.prefix && prev?.type === 'paragraph' && prev.prefix);

    let serialized = '';
    if (b.type === 'heading') {
      serialized = `${'#'.repeat(b.level)} ${b.text}`;
    } else if (b.type === 'kv') {
      const labelPart = b.boldLabel ? `**${b.label}**` : b.label;
      serialized = `${b.prefix}${labelPart}${b.sep}${b.value}`;
    } else if (b.type === 'speaker') {
      serialized = `**${b.label}**`;
    } else if (b.type === 'table') {
      const head = `| ${b.headers.join(' | ')} |`;
      const sep = `|${b.headers.map(() => '---').join('|')}|`;
      const rows = b.rows.map((r) => `| ${r.map((c) => c.replace(/\|/g, '｜').replace(/\r?\n/g, ' ')).join(' | ')} |`);
      serialized = [head, sep, ...rows].join('\n');
    } else if (b.type === 'code') {
      serialized = `\`\`\`${b.lang}\n${b.value}\n\`\`\``;
    } else if (b.type === 'quote') {
      serialized = b.value
        .split(/\r?\n/)
        .map((l) => `> ${l}`)
        .join('\n');
    } else if (b.type === 'hr') {
      serialized = '---';
    } else {
      serialized = `${b.prefix}${b.value}`;
    }

    if (out.length === 0) {
      out.push(serialized);
    } else if (isTightList) {
      out[out.length - 1] = `${out[out.length - 1]}\n${serialized}`;
    } else {
      out.push(serialized);
    }
  });

  return `${out.join('\n\n')}\n`;
}

function parseS1Table(md: string): ParsedFieldRow[] {
  return md
    .split(/\r?\n/)
    .filter((l) => l.trim().startsWith('|') && !l.includes('---') && !l.includes('| 字段 |'))
    .map((line) => {
      const cells = line.split('|').map((s) => s.trim());
      return { key: stripMdFormatting(cells[1] || ''), value: stripMdFormatting(cells[2] || '') };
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
        const key = stripMdFormatting(cells[1] || '');
        if (key && map.has(key)) {
          const cleanVal = (map.get(key) || '').replace(/\|/g, '｜').replace(/\r?\n/g, ' ');
          return `| ${key} | ${cleanVal} |`;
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

  const exactPath = allImageFiles.find((f) => clean.includes(f.rel) || clean.includes(f.name));
  if (exactPath) return exactPath;

  const starredRels = new Set(Object.values(stars).map((s) => s.rel));
  const pickBest = (candidates: FileEntry[]) => {
    if (candidates.length === 0) return null;
    const starHit = candidates.find((c) => starredRels.has(c.rel));
    if (starHit) return starHit;
    return [...candidates].sort((a, b) => b.mtime - a.mtime)[0];
  };

  const assetMatch = clean.match(/\b((?:CH|SCN|SC|PR|AN)\d{2,4})\b/i);
  if (assetMatch) {
    const code = assetMatch[1].toLowerCase();
    const hits = allImageFiles.filter((f) => f.name.toLowerCase().includes(code) || f.rel.toLowerCase().includes(code));
    const best = pickBest(hits);
    if (best) return best;
  }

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
            const roleCell = nonSlotCells[1] || (matchedImg ? inferRefRole(matchedImg.rel) : '参考图映射');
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

const STEP_STARTER_LABELS: Record<string, string> = {
  S2: '创建空白故事骨架',
  S3: '创建空白第 1 集剧本',
  S4: '创建空白资产清单',
  S5: '创建空白分镜表',
  S7: '创建空白视频提示词单',
};

export function DocWorkspace({
  project,
  stepId,
  files,
  allProjectFiles = [],
  stars = {},
  exampleFields = [],
  manualFields = [],
  focusFieldKey = '',
  focusFieldNonce = 0,
  agentStatus = 'idle',
  viewerMode,
  s1Decisions = [],
  s7Protocol = 'doubao-five-part',
  onSwitchS7Protocol,
  onS1ExtrasExpandedChange,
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
      filtered = pitchDocs.sort(
        (a, b) => Number(b.name.includes('立项卡')) - Number(a.name.includes('立项卡')) || b.mtime - a.mtime,
      );
    } else if (stepId === 'S2') {
      filtered = all
        .filter((f) => f.name.includes('骨架') || f.name.includes('大纲') || f.name.includes('梗概'))
        .sort((a, b) => b.mtime - a.mtime);
    } else if (stepId === 'S3') {
      const scripts = all.filter((f) => !f.name.includes('骨架') && !f.name.includes('大纲') && !f.name.includes('梗概'));
      filtered = scripts.sort(
        (a, b) => Number(b.name.includes('剧本')) - Number(a.name.includes('剧本')) || b.mtime - a.mtime,
      );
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
  const [loadingFile, setLoadingFile] = useState(Boolean(textFiles[0]?.rel));
  const [dirty, setDirty] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState('');
  const [externalChanged, setExternalChanged] = useState(false);
  const [aiCmd, setAiCmd] = useState('');
  const [groupNotes, setGroupNotes] = useState<Record<string, string>>({});
  // S1 字段级个人备注（本地持久化，字段旁仅留小圆点，悬停显示内容）
  const [openNoteFields, setOpenNoteFields] = useState<Record<string, boolean>>({});
  const [fieldNotes, setFieldNotes] = useState<Record<string, string>>({});
  const [savedFieldNotes, setSavedFieldNotes] = useState<Record<string, string>>({});
  const [showAllS1Fields, setShowAllS1Fields] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [showTechInfoModal, setShowTechInfoModal] = useState(false);
  const [autoFilling, setAutoFilling] = useState(false);
  const [creatingStarter, setCreatingStarter] = useState(false);
  const [reviseEngine, setReviseEngine] = useState<'cloud' | 'local'>('cloud');

  // S1 默认表单，其余步骤默认渲染阅读视图（绝不默认裸奔 Markdown 源码）
  const [docMode, setDocMode] = useState<'form' | 'rendered' | 'edit'>(stepId === 'S1' ? 'form' : 'rendered');
  // S4 资产卡片默认九宫格卡片视图，可一键切列表视图
  const [s4ViewMode, setS4ViewMode] = useState<'cards' | 'list'>('cards');
  // S7 提示词卡片内嵌展开全文状态
  const [expandedS7Groups, setExpandedS7Groups] = useState<Record<string, boolean>>({});
  const [showDecisionModal, setShowDecisionModal] = useState(false);
  const [decisionPicks, setDecisionPicks] = useState<Record<string, string>>({});
  const [aiBusy, setAiBusy] = useState(false);
  const [semanticAudit, setSemanticAudit] = useState<string>('');
  const isSpecReadOnly = Boolean(selectedRel && isReferenceOrSpecDoc(selectedRel));

  useEffect(() => {
    if (stepId === 'S1') {
      onS1ExtrasExpandedChange?.(showAllS1Fields);
    }
  }, [stepId, showAllS1Fields, onS1ExtrasExpandedChange]);

  const fieldNotesStorageKey = `director_field_notes::${project}::${stepId}`;
  useEffect(() => {
    try {
      const rawSaved = localStorage.getItem(fieldNotesStorageKey);
      setSavedFieldNotes(rawSaved ? JSON.parse(rawSaved) : {});
    } catch {
      setSavedFieldNotes({});
    }
    setOpenNoteFields({});
    setFieldNotes({});
  }, [fieldNotesStorageKey]);

  const latestPrimaryFiles = useMemo(() => {
    const seen = new Set<string>();
    const out: FileEntry[] = [];
    for (const f of primaryFiles) {
      const stem = getLogicalStem(f.name);
      if (!seen.has(stem)) {
        seen.add(stem);
        out.push(f);
      }
    }
    return out;
  }, [primaryFiles]);

  const historicalFiles = useMemo(() => {
    const latestSet = new Set(latestPrimaryFiles.map((f) => f.rel));
    return primaryFiles.filter((f) => !latestSet.has(f.rel));
  }, [primaryFiles, latestPrimaryFiles]);

  const isViewingHistorical = Boolean(selectedRel && historicalFiles.some((f) => f.rel === selectedRel));
  const { rawMetaLines: frontRawMetaLines, metaLines: frontMetaLines, body: cleanMarkdownBody } = useMemo(
    () => splitFrontMeta(content),
    [content],
  );
  const structuredBlocks = useMemo(() => parseStructuredDoc(cleanMarkdownBody), [cleanMarkdownBody]);

  // AI 顾问写回后的修改追踪（阅读态 Diff + 编辑态高亮单元框）
  const [aiEditRecord, setAiEditRecord] = useState<AiEditRecord | null>(null);
  const [showAiDiff, setShowAiDiff] = useState(true);
  const [expandedBeforeKeys, setExpandedBeforeKeys] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const syncRecord = () => {
      setAiEditRecord(getAiEditRecord(project, selectedRel));
    };
    syncRecord();
    window.addEventListener(AI_EDIT_EVENT, syncRecord);
    return () => window.removeEventListener(AI_EDIT_EVENT, syncRecord);
  }, [project, selectedRel]);

  const aiDiffLines = useMemo(() => {
    if (!aiEditRecord) return [];
    const beforeBody = splitFrontMeta(aiEditRecord.before).body;
    return computeLineDiff(beforeBody, cleanMarkdownBody);
  }, [aiEditRecord, cleanMarkdownBody]);

  const aiDiffStats = useMemo(() => countDiffChanges(aiDiffLines), [aiDiffLines]);
  const hasActiveAiDiff = Boolean(aiEditRecord && aiDiffStats.added + aiDiffStats.removed > 0);

  const aiModifiedS1Map = useMemo(() => {
    const map = new Map<string, string>();
    if (!aiEditRecord || stepId !== 'S1') return map;
    const ack = new Set(aiEditRecord.acknowledgedKeys || []);
    const beforeRows = parseS1Table(aiEditRecord.before);
    const beforeMap = new Map(beforeRows.map((r) => [r.key, r.value]));
    for (const row of parseS1Table(content)) {
      const k = `s1:${row.key}`;
      if (ack.has(k)) continue;
      const prev = beforeMap.get(row.key) ?? '';
      if (prev.trim() !== row.value.trim()) {
        map.set(row.key, prev);
      }
    }
    return map;
  }, [aiEditRecord, stepId, content]);

  const aiModifiedBlockMap = useMemo(() => {
    const map = new Map<string, string>();
    if (!aiEditRecord || stepId === 'S1') return map;
    const ack = new Set(aiEditRecord.acknowledgedKeys || []);
    const beforeBlocks = parseStructuredDoc(splitFrontMeta(aiEditRecord.before).body);
    const beforeKvByLabel = new Map<string, string>();
    beforeBlocks.forEach((b) => {
      if (b.type === 'kv') beforeKvByLabel.set(b.label, b.value);
    });
    structuredBlocks.forEach((b, idx) => {
      if (b.type === 'kv') {
        const k = `kv:${b.label}`;
        if (ack.has(k)) return;
        const prev = beforeKvByLabel.get(b.label) ?? '';
        if (prev.trim() !== b.value.trim()) {
          map.set(k, prev);
        }
      } else if (b.type === 'paragraph' || b.type === 'quote' || b.type === 'code') {
        const k = `blk:${idx}`;
        if (ack.has(k)) return;
        const pb = beforeBlocks[idx];
        const prev = pb && (pb.type === 'paragraph' || pb.type === 'quote' || pb.type === 'code') ? pb.value : '';
        if (prev.trim() !== b.value.trim()) {
          map.set(k, prev);
        }
      }
    });
    return map;
  }, [aiEditRecord, stepId, structuredBlocks]);

  const handleRevertAllAiEdit = useCallback(async () => {
    if (!aiEditRecord || !selectedRel) return;
    const beforeMd = aiEditRecord.before;
    setContent(beforeMd);
    setDirty(true);
    clearAiEditRecord(project, selectedRel);
    await apiPost(`/api/projects/${encodeURIComponent(project)}/file/autosave`, {
      rel: selectedRel,
      content: beforeMd,
      stepId,
    });
    setDirty(false);
    await onRefresh();
    onNotify('已撤回至 AI 修改前的版本');
  }, [aiEditRecord, selectedRel, project, stepId, onRefresh, onNotify]);

  function updateStructuredBlock(blockIdx: number, updater: (b: StructuredDocBlock) => StructuredDocBlock) {
    const nextBlocks = structuredBlocks.map((b, idx) => (idx === blockIdx ? updater(b) : b));
    const nextMd = serializeStructuredDoc(frontRawMetaLines, nextBlocks);
    setContent(nextMd);
    setDirty(true);
    scheduleAutoSave(nextMd);
  }

  const loadedKeyRef = useRef('');
  const pullSeqRef = useRef(0);
  const dirtyRef = useRef(false);
  const contentRef = useRef('');
  const selectedRelRef = useRef('');
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fieldInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  dirtyRef.current = dirty;
  contentRef.current = content;
  selectedRelRef.current = selectedRel;

  const selectedMtime = useMemo(
    () => textFiles.find((f) => f.rel === selectedRel)?.mtime ?? 0,
    [textFiles, selectedRel],
  );

  const flushAutoSave = useCallback(
    async (explicitContent?: string, confirmedFields?: string[]) => {
      const targetRel = selectedRelRef.current;
      const rawBody = explicitContent ?? contentRef.current;
      const body = stepId === 'S1' ? sanitizePitchMarkdown(rawBody) : rawBody;
      if (!targetRel || viewerMode || isReferenceOrSpecDoc(targetRel)) return;
      if (!explicitContent && !dirtyRef.current) return;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      setSavingDraft(true);
      try {
        const res = await apiPost<{ ok: boolean; savedAt: string }>(
          `/api/projects/${encodeURIComponent(project)}/file/autosave`,
          { rel: targetRel, content: body, stepId, confirmedFields },
        );
        setDirty(false);
        setExternalChanged(false);
        setLastSavedAt(res.savedAt || new Date().toTimeString().slice(0, 5));
        await onRefresh();
      } catch {
        // Keep dirty true so user never loses edits on transient error
      } finally {
        setSavingDraft(false);
      }
    },
    [project, stepId, viewerMode, onRefresh],
  );

  // 切步骤时重置为本步专属视图并立即切到本步主交付文件
  useEffect(() => {
    setDocMode(stepId === 'S1' ? 'form' : 'rendered');
    setS4ViewMode('cards');
    setExpandedS7Groups({});
    setSemanticAudit('');
    setMoreMenuOpen(false);
    setLastSavedAt('');
    const first = textFiles[0]?.rel || '';
    setSelectedRel(first);
  }, [stepId, project]);

  // 当本步文件列表变化时同步默认选中
  useEffect(() => {
    if (textFiles.length && !textFiles.some((f) => f.rel === selectedRel)) {
      setSelectedRel(textFiles[0].rel);
    } else if (!textFiles.length) {
      setSelectedRel('');
    }
  }, [textFiles, selectedRel]);

  // 组件卸载时如果还有未落盘修改，立即自动保存
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (dirtyRef.current && selectedRelRef.current && !isReferenceOrSpecDoc(selectedRelRef.current)) {
        const finalBody = stepId === 'S1' ? sanitizePitchMarkdown(contentRef.current) : contentRef.current;
        void fetch(`/api/projects/${encodeURIComponent(project)}/file/autosave`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rel: selectedRelRef.current, content: finalBody, stepId }),
          keepalive: true,
        });
      }
    };
  }, [project, stepId]);

  const scheduleAutoSave = useCallback(
    (nextText: string, confirmedFields?: string[]) => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        void flushAutoSave(nextText, confirmedFields);
      }, 750);
    },
    [flushAutoSave],
  );

  async function pullSelectedFile(force = false) {
    const seq = ++pullSeqRef.current;
    if (!selectedRel) {
      setContent('');
      setLoadingFile(false);
      setDirty(false);
      setExternalChanged(false);
      loadedKeyRef.current = '';
      return;
    }
    const key = `${project}::${selectedRel}`;
    const isSameFile = loadedKeyRef.current === key;
    if (!force && isSameFile && dirtyRef.current) {
      setExternalChanged(true);
      return;
    }
    if (!isSameFile) {
      // 切换文件瞬间立刻标记读取中并清掉旧文件内容，避免慢请求返回前错显上一步内容或闪现空态
      setLoadingFile(true);
      setContent('');
      setDirty(false);
      setExternalChanged(false);
    }
    try {
      const d = await apiGet<{ rel: string; content: string }>(
        `/api/projects/${encodeURIComponent(project)}/file?rel=${encodeURIComponent(selectedRel)}`,
      );
      // 请求序号校验：丢弃过期响应，彻底杜绝 S1→S2 / S2→S3 竞态串页
      if (seq !== pullSeqRef.current) return;
      setContent(d.content);
      setDirty(false);
      setExternalChanged(false);
      loadedKeyRef.current = key;
    } catch {
      // ignore transient read failure
    } finally {
      if (seq === pullSeqRef.current) {
        setLoadingFile(false);
      }
    }
  }

  useEffect(() => {
    pullSelectedFile(false);
  }, [project, selectedRel, selectedMtime]);

  // 响应顶部错误提示「点击直接跳到该字段」
  useEffect(() => {
    if (stepId !== 'S1' || !focusFieldKey) return;
    setDocMode('form');
    if (!CORE_S1_FIELDS.has(focusFieldKey)) {
      setShowAllS1Fields(true);
    }
    setTimeout(() => {
      const el = fieldInputRefs.current[focusFieldKey];
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.focus();
      }
    }, 80);
  }, [stepId, focusFieldKey, focusFieldNonce]);

  const s1Rows = useMemo(() => (stepId === 'S1' ? parseS1Table(content) : []), [stepId, content]);
  const s1ExampleSet = useMemo(() => new Set(exampleFields), [exampleFields]);
  const s1ManualSet = useMemo(() => new Set(manualFields), [manualFields]);
  const s1CoreRows = useMemo(() => s1Rows.filter((r) => CORE_S1_FIELDS.has(r.key)), [s1Rows]);
  const s1ExtraRows = useMemo(() => s1Rows.filter((r) => !CORE_S1_FIELDS.has(r.key)), [s1Rows]);
  const s1CoreEmptyCount = useMemo(() => s1CoreRows.filter((r) => !r.value.trim()).length, [s1CoreRows]);
  const s1ExtraEmptyCount = useMemo(() => s1ExtraRows.filter((r) => !r.value.trim()).length, [s1ExtraRows]);
  const s1EmptyCount = useMemo(() => s1Rows.filter((r) => !r.value.trim()).length, [s1Rows]);
  const ideaValue = useMemo(() => s1Rows.find((r) => r.key === '组合逻辑（一句）')?.value || '', [s1Rows]);

  const [copiedGrp, setCopiedGrp] = useState('');

  // S7 提示词单解析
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

  async function handleAutoFillPitch() {
    if (!selectedRel) return;
    setAutoFilling(true);
    try {
      // 先确保当前已输入的核心 4 项落盘
      if (dirtyRef.current) {
        await flushAutoSave(contentRef.current);
      }
      const overwriteAiDrafts = s1ExtraEmptyCount === 0 && s1ExampleSet.size > 0;
      const res = await apiPost<{ ok: boolean; content: string; filledFields: string[] }>(
        `/api/projects/${encodeURIComponent(project)}/auto-fill-pitch`,
        { idea: ideaValue, rel: selectedRel, overwriteAiDrafts },
      );
      setContent(res.content);
      setDirty(false);
      setShowAllS1Fields(true);
      onS1ExtrasExpandedChange?.(true);
      await onRefresh();
      onNotify(
        res.filledFields.length > 0
          ? `AI 已起草 ${res.filledFields.length} 项设定（标有「AI 起草」，人工改过的项不会被覆盖）`
          : '其余设定均已为人工填写，未覆盖任何手动内容',
      );
    } catch (e) {
      onNotify(e instanceof Error ? e.message : 'AI 起草失败');
    } finally {
      setAutoFilling(false);
    }
  }

  async function handleCreateStarter() {
    setCreatingStarter(true);
    try {
      const res = await apiPost<{ ok: boolean; rel: string }>(
        `/api/projects/${encodeURIComponent(project)}/step-starter`,
        { stepId },
      );
      await onRefresh();
      if (res.rel) {
        setSelectedRel(res.rel);
        setDocMode('edit');
      }
      onNotify('已创建空白起步文档，可直接开始填写');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '创建失败');
    } finally {
      setCreatingStarter(false);
    }
  }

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
        onNotify('AI 审稿建议已生成');
      } else if (res.newRel) {
        setAiCmd('');
        setDirty(false);
        setExternalChanged(false);
        setSelectedRel(res.newRel);
        await onRefresh();
        onNotify('已生成修改后的新版本');
      }
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '当前未配置在线模型，请点「交给本地助手改」');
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
    await flushAutoSave(updatedMd, Object.keys(decisionPicks));
    setShowDecisionModal(false);
    onNotify('已更新所选画风与画幅设置');
  }

  function savePersonalFieldNote(fieldKey: string, text: string) {
    const trimmed = text.trim();
    setSavedFieldNotes((prev) => {
      const next = { ...prev };
      if (trimmed) next[fieldKey] = trimmed;
      else delete next[fieldKey];
      try {
        localStorage.setItem(fieldNotesStorageKey, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
    setOpenNoteFields((prev) => ({ ...prev, [fieldKey]: false }));
  }

  const renderS1FieldRow = (row: ParsedFieldRow, displayIndex: number) => {
    const isCore = CORE_S1_FIELDS.has(row.key);
    const isExample = s1ExampleSet.has(row.key);
    const isManual = s1ManualSet.has(row.key) || (!isExample && !isCore && Boolean(row.value.trim()));
    const showOriginBadge = !isCore && (isExample || isManual);
    const noteOpen = Boolean(openNoteFields[row.key]);
    const savedNote = savedFieldNotes[row.key] || '';
    const noteVal = fieldNotes[row.key] ?? savedNote;
    const isFocusedMissing = focusFieldKey === row.key;

    return (
      <div
        key={row.key}
        className={`px-5 py-3.5 space-y-2 border-l-[3px] transition-colors ${
          isFocusedMissing
            ? 'border-l-amber-400 bg-amber-500/10'
            : 'border-l-transparent focus-within:border-l-amber-400 focus-within:bg-[#2d334a]/75'
        }`}
      >
        {showOriginBadge && (
          <div className="flex justify-end -mb-1 select-none">
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                isExample
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                  : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
              }`}
            >
              {isExample ? 'AI 起草' : '人工已改'}
            </span>
          </div>
        )}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
          <div className="md:col-span-4 flex items-center gap-2 select-none min-w-0">
            <span className="font-mono text-[11px] text-zinc-400 tabular-nums w-5 shrink-0">
              {String(displayIndex).padStart(2, '0')}
            </span>
            <label className="text-xs font-medium text-zinc-100 truncate">{row.key}</label>
            {aiModifiedS1Map.has(row.key) && (
              <span className="px-1.5 py-0.5 rounded border border-cyan-400/50 bg-cyan-500/15 text-[10px] font-medium text-cyan-200 shrink-0">
                AI 已改
              </span>
            )}
            {isCore && isExample && (
              <span className="px-1.5 py-0.5 rounded border border-amber-500/40 bg-amber-500/10 text-[10px] font-medium text-amber-300 shrink-0">
                AI 起草
              </span>
            )}
            {savedNote && (
              <span className="relative group inline-flex items-center shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setFieldNotes((prev) => ({ ...prev, [row.key]: savedNote }));
                    setOpenNoteFields((prev) => ({ ...prev, [row.key]: !prev[row.key] }));
                  }}
                  aria-label={`查看或修改「${row.key}」的备注`}
                  className="w-2.5 h-2.5 rounded-full bg-amber-400 hover:bg-amber-300 ring-2 ring-amber-400/25 transition-transform hover:scale-110"
                />
                <span
                  role="tooltip"
                  className="pointer-events-none opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 absolute left-1/2 -translate-x-1/2 bottom-full mb-2 z-40 w-60 p-2.5 rounded-lg border border-zinc-700 bg-[#0B0B0F] text-[11px] leading-relaxed text-zinc-200 shadow-2xl whitespace-pre-wrap"
                >
                  {savedNote}
                </span>
              </span>
            )}
          </div>
          <div className="md:col-span-8 flex items-center gap-2 min-w-0">
            <div className="relative flex-1 min-w-0 group/s1input">
              {!viewerMode && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-0 top-0 bottom-0 w-[5px] rounded-l-[3px] bg-amber-400 opacity-0 group-focus-within/s1input:opacity-100 shadow-[0_0_10px_rgba(251,191,36,0.8)] transition-opacity z-10"
                />
              )}
              <input
                ref={(el) => {
                  fieldInputRefs.current[row.key] = el;
                }}
                data-field-label={row.key}
                value={row.value}
                readOnly={viewerMode}
                placeholder={S1_FIELD_PLACEHOLDERS[row.key] || '点击填写…'}
                onChange={(e) => {
                  const val = e.target.value;
                  if (aiModifiedS1Map.has(row.key) && selectedRel) {
                    acknowledgeAiEditKey(project, selectedRel, `s1:${row.key}`);
                  }
                  const next = s1Rows.map((r) => (r.key === row.key ? { ...r, value: val } : r));
                  const nextMd = applyS1TableToMarkdown(content, next);
                  setContent(nextMd);
                  setDirty(true);
                  scheduleAutoSave(nextMd, [row.key]);
                }}
                onBlur={() => {
                  if (dirtyRef.current) {
                    void flushAutoSave(contentRef.current, [row.key]);
                  }
                }}
                className={`w-full h-9 rounded-md px-3 text-sm transition-colors ${
                  viewerMode
                    ? 'bg-transparent border border-transparent text-zinc-200 select-none focus:outline-none'
                    : aiModifiedS1Map.has(row.key)
                      ? `${SPOTLIGHT_INPUT_CLASS} !border-cyan-400/75 !bg-cyan-500/[0.11] ring-1 ring-cyan-400/35`
                      : SPOTLIGHT_INPUT_CLASS
                }`}
              />
            </div>
            {!viewerMode && (
              <button
                type="button"
                onClick={() => {
                  setFieldNotes((prev) => ({ ...prev, [row.key]: savedNote }));
                  setOpenNoteFields((prev) => ({ ...prev, [row.key]: !prev[row.key] }));
                }}
                title={savedNote ? `已有备注：${savedNote}` : `给「${row.key}」写条备注`}
                className={`h-9 px-2.5 inline-flex items-center gap-1 rounded-md border text-[11px] whitespace-nowrap shrink-0 transition-colors ${
                  noteOpen
                    ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                    : 'border-zinc-700/70 bg-[#1a1e2c] text-zinc-400 hover:text-zinc-100 hover:border-zinc-500'
                }`}
              >
                <MessageSquarePlus className="w-3.5 h-3.5" />
                备注
              </button>
            )}
          </div>
        </div>

        {!viewerMode && noteOpen && (
          <div className="md:pl-[33.333%] flex items-center gap-2 pt-1">
            <div className="relative flex-1 min-w-0 group/s1note">
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-0 top-0 bottom-0 w-[5px] rounded-l-[3px] bg-amber-400 opacity-0 group-focus-within/s1note:opacity-100 shadow-[0_0_10px_rgba(251,191,36,0.8)] transition-opacity z-10"
              />
              <input
                value={noteVal}
                onChange={(e) => setFieldNotes((prev) => ({ ...prev, [row.key]: e.target.value }))}
                placeholder="这里写 AI 没注意到的点（只有你看得到）"
                className={`w-full h-8 rounded-md px-2.5 text-xs ${SPOTLIGHT_INPUT_CLASS}`}
              />
            </div>
            <button
              type="button"
              disabled={!noteVal.trim() && !savedNote}
              onClick={() => {
                savePersonalFieldNote(row.key, noteVal);
                onNotify(noteVal.trim() ? '已记下备注' : '已清除备注');
              }}
              className="h-8 px-3 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 disabled:cursor-not-allowed text-zinc-950 text-[11px] font-semibold whitespace-nowrap shrink-0"
            >
              记下
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <section className="space-y-4 min-w-0">
      {/* 极简工具栏：仅保留多文件切换（同名历史版本统一收纳到「更多 › 版本历史」），空闲时不显示辅助小字 */}
      {selectedRel && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            {latestPrimaryFiles.length > 1 &&
              latestPrimaryFiles.map((f) => {
                const stem = getLogicalStem(f.name);
                const selectedStem = getLogicalStem(selectedRel.split('/').pop() || '');
                const active = selectedStem === stem && !isSpecReadOnly;
                return (
                  <button
                    key={f.rel}
                    onClick={async () => {
                      if (dirtyRef.current) await flushAutoSave();
                      setSelectedRel(f.rel);
                    }}
                    className={`h-8 px-3 rounded-md text-xs transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-zinc-800 text-zinc-100 border border-amber-500/60 font-medium'
                        : 'bg-[#111116] text-zinc-400 border border-zinc-800/80 hover:text-zinc-100'
                    }`}
                  >
                    {stem}
                  </button>
                );
              })}

            {(isViewingHistorical || isSpecReadOnly) && latestPrimaryFiles[0] && (
              <button
                type="button"
                onClick={async () => {
                  if (dirtyRef.current) await flushAutoSave();
                  setSelectedRel(latestPrimaryFiles[0].rel);
                }}
                className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 text-xs text-amber-300 hover:bg-amber-500/20 whitespace-nowrap"
              >
                {isSpecReadOnly ? '正在查看参考说明 · 返回当前稿' : '正在查看历史版本 · 返回最新版'}
              </button>
            )}

            {/* S4 资产清单：清晰标注「视图」分组，与下方「筛选」胶囊区分 */}
            {stepId === 'S4' && !isSpecReadOnly && (
              <div className="inline-flex items-center gap-2">
                <span className="text-[11px] font-medium text-zinc-500">视图</span>
                <div className="inline-flex p-0.5 rounded-md bg-[#111116] border border-zinc-800/80">
                  <button
                    type="button"
                    onClick={async () => {
                      if (dirtyRef.current) await flushAutoSave();
                      setDocMode('rendered');
                      setS4ViewMode('cards');
                    }}
                    className={`px-2.5 py-1 rounded text-xs inline-flex items-center gap-1 transition-colors whitespace-nowrap ${
                      docMode === 'rendered' && s4ViewMode === 'cards'
                        ? 'bg-zinc-800 text-zinc-100 font-medium'
                        : 'text-zinc-500 hover:text-zinc-200'
                    }`}
                  >
                    <LayoutGrid className="w-3 h-3" />
                    卡片
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (dirtyRef.current) await flushAutoSave();
                      setDocMode('rendered');
                      setS4ViewMode('list');
                    }}
                    className={`px-2.5 py-1 rounded text-xs inline-flex items-center gap-1 transition-colors whitespace-nowrap ${
                      docMode === 'rendered' && s4ViewMode === 'list'
                        ? 'bg-zinc-800 text-zinc-100 font-medium'
                        : 'text-zinc-500 hover:text-zinc-200'
                    }`}
                  >
                    <List className="w-3 h-3" />
                    列表
                  </button>
                  {!viewerMode && (
                    <button
                      type="button"
                      onClick={() => setDocMode('edit')}
                      className={`px-2.5 py-1 rounded text-xs inline-flex items-center gap-1 transition-colors whitespace-nowrap ${
                        docMode === 'edit' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-500 hover:text-zinc-200'
                      }`}
                    >
                      <Pencil className="w-3 h-3" />
                      编辑
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* 非 S1/S4 可编辑文档：默认渲染阅读，按需切编辑 */}
            {stepId !== 'S1' && stepId !== 'S4' && !isSpecReadOnly && !viewerMode && (
              <div className="inline-flex p-0.5 rounded-md bg-[#111116] border border-zinc-800/80">
                <button
                  type="button"
                  onClick={async () => {
                    if (dirtyRef.current) await flushAutoSave();
                    setDocMode('rendered');
                  }}
                  className={`px-2.5 py-1 rounded text-xs inline-flex items-center gap-1 transition-colors whitespace-nowrap ${
                    docMode === 'rendered' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-500 hover:text-zinc-200'
                  }`}
                >
                  <Eye className="w-3 h-3" />
                  阅读
                </button>
                <button
                  type="button"
                  onClick={() => setDocMode('edit')}
                  className={`px-2.5 py-1 rounded text-xs inline-flex items-center gap-1 transition-colors whitespace-nowrap ${
                    docMode === 'edit' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-500 hover:text-zinc-200'
                  }`}
                >
                  <Pencil className="w-3 h-3" />
                  编辑
                </button>
              </div>
            )}
          </div>

          {/* 右侧：仅在真正保存/已保存时显示微弱反馈 + 悬停可见内含项的「更多」 */}
          <div className="flex items-center gap-2 shrink-0 select-none ml-auto">
            {!viewerMode && !isSpecReadOnly && (savingDraft || lastSavedAt) && (
              <span className="text-[11px] font-mono tabular-nums text-zinc-500">
                {savingDraft ? '正在保存…' : `已自动保存 · ${lastSavedAt}`}
              </span>
            )}

            {!viewerMode && (() => {
              const morePreviewItems: string[] = [];
              if (!isSpecReadOnly && stepId === 'S1' && s1EmptyCount > 0) morePreviewItems.push('一键补全');
              if (!isSpecReadOnly && stepId === 'S1' && s1Decisions.length > 0) morePreviewItems.push('画风画幅');
              if (!isSpecReadOnly && stepId === 'S1') morePreviewItems.push('文档视图');
              if (!isSpecReadOnly) {
                morePreviewItems.push('AI 审稿', '另存快照');
              }
              if (primaryFiles.length > 1 || referenceFiles.length > 0) morePreviewItems.push('版本历史');
              morePreviewItems.push('技术信息');

              return (
                <div className="relative group/docmore">
                  <button
                    type="button"
                    onClick={() => setMoreMenuOpen((v) => !v)}
                    aria-label={`更多操作（含 ${morePreviewItems.join('、')}）`}
                    className="h-8 px-2.5 inline-flex items-center gap-1 rounded-md border border-zinc-800/90 bg-[#111116] hover:bg-zinc-900 text-xs text-zinc-400 hover:text-zinc-200 whitespace-nowrap transition-colors"
                  >
                    <MoreHorizontal className="w-3.5 h-3.5" />
                    更多
                  </button>
                  {!moreMenuOpen && (
                    <div
                      role="tooltip"
                      className="pointer-events-none opacity-0 group-hover/docmore:opacity-100 transition-opacity duration-150 absolute right-0 top-full mt-1.5 z-40 px-2.5 py-1.5 rounded-md border border-zinc-700 bg-[#0B0C11] text-[11px] text-zinc-300 shadow-xl whitespace-nowrap"
                    >
                      内含：{morePreviewItems.join(' · ')}
                    </div>
                  )}
                  {moreMenuOpen && (
                    <>
                      <div className="fixed inset-0 z-40" onClick={() => setMoreMenuOpen(false)} />
                      <div className="absolute right-0 mt-1.5 z-50 w-56 rounded-lg border border-zinc-700 bg-[#111116] shadow-2xl py-1 text-xs">
                      {!isSpecReadOnly && stepId === 'S1' && s1EmptyCount > 0 && (
                        <button
                          type="button"
                          disabled={autoFilling}
                          onClick={() => {
                            setMoreMenuOpen(false);
                            void handleAutoFillPitch();
                          }}
                          className="w-full text-left px-3.5 py-2 text-amber-300 hover:bg-zinc-900 flex items-center gap-2 disabled:opacity-50"
                        >
                          <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                          一键补全其余项
                        </button>
                      )}
                      {!isSpecReadOnly && stepId === 'S1' && s1Decisions.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            setShowDecisionModal(true);
                          }}
                          className="w-full text-left px-3.5 py-2 text-zinc-200 hover:bg-zinc-900 flex items-center gap-2"
                        >
                          <SlidersHorizontal className="w-3.5 h-3.5 text-amber-400" />
                          快捷选择画风与画幅
                        </button>
                      )}
                      {!isSpecReadOnly && stepId === 'S1' && (
                        <button
                          type="button"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            setDocMode((m) => (m === 'form' ? 'rendered' : 'form'));
                          }}
                          className="w-full text-left px-3.5 py-2 text-zinc-200 hover:bg-zinc-900 flex items-center gap-2"
                        >
                          <Eye className="w-3.5 h-3.5 text-zinc-400" />
                          {docMode === 'form' ? '切换成文档阅读视图' : '返回表单填写'}
                        </button>
                      )}
                      {!isSpecReadOnly && (
                        <>
                          <button
                            type="button"
                            disabled={aiBusy}
                            onClick={() => {
                              setMoreMenuOpen(false);
                              void runGeminiAssist('audit');
                            }}
                            className="w-full text-left px-3.5 py-2 text-zinc-200 hover:bg-zinc-900 flex items-center gap-2 disabled:opacity-50"
                          >
                            <ClipboardCheck className="w-3.5 h-3.5 text-emerald-400" />
                            AI 帮我审稿
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              setMoreMenuOpen(false);
                              await onSaveVersion(selectedRel, content, stepId, '保留历史快照');
                              setDirty(false);
                              setExternalChanged(false);
                            }}
                            className="w-full text-left px-3.5 py-2 text-zinc-200 hover:bg-zinc-900 flex items-center gap-2"
                          >
                            <Save className="w-3.5 h-3.5 text-amber-400" />
                            另存一份新版本快照
                          </button>
                        </>
                      )}

                      {/* 版本历史（含历史版本与只读参考文档） */}
                      {(primaryFiles.length > 1 || referenceFiles.length > 0) && (
                        <div className="my-1 pt-1 border-t border-zinc-800">
                          <div className="px-3.5 py-1 text-[10px] font-medium text-zinc-500 flex items-center gap-1.5">
                            <History className="w-3 h-3" />
                            版本历史
                          </div>
                          {primaryFiles.map((f, idx) => (
                            <button
                              key={f.rel}
                              type="button"
                              onClick={async () => {
                                setMoreMenuOpen(false);
                                if (dirtyRef.current) await flushAutoSave();
                                setSelectedRel(f.rel);
                              }}
                              className={`w-full text-left px-3.5 py-1.5 flex items-center justify-between gap-2 hover:bg-zinc-900 ${
                                selectedRel === f.rel ? 'text-amber-300 font-medium' : 'text-zinc-300'
                              }`}
                            >
                              <span className="truncate">{f.name.replace(/\.(md|txt)$/i, '')}</span>
                              {idx === 0 && <span className="text-[10px] text-zinc-500 shrink-0">最新</span>}
                            </button>
                          ))}
                          {referenceFiles.map((f) => (
                            <button
                              key={f.rel}
                              type="button"
                              onClick={async () => {
                                setMoreMenuOpen(false);
                                if (dirtyRef.current) await flushAutoSave();
                                setSelectedRel(f.rel);
                              }}
                              className={`w-full text-left px-3.5 py-1.5 flex items-center justify-between gap-2 hover:bg-zinc-900 ${
                                selectedRel === f.rel ? 'text-amber-300 font-medium' : 'text-zinc-400'
                              }`}
                            >
                              <span className="truncate inline-flex items-center gap-1">
                                <Lock className="w-3 h-3 text-zinc-500 shrink-0" />
                                {f.name.replace(/\.(md|txt)$/i, '')}
                              </span>
                              <span className="text-[10px] text-zinc-500 shrink-0">参考</span>
                            </button>
                          ))}
                        </div>
                      )}

                      {/* 技术信息（原文件路径与上游依据，仅点开才看） */}
                      <div className="my-1 pt-1 border-t border-zinc-800">
                        <button
                          type="button"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            setShowTechInfoModal(true);
                          }}
                          className="w-full text-left px-3.5 py-2 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900 flex items-center gap-2"
                        >
                          <Info className="w-3.5 h-3.5 text-zinc-500" />
                          技术信息
                        </button>
                      </div>
                      </div>
                    </>
                  )}
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* 外部热更新防丢字提醒条 */}
      {externalChanged && (
        <div className="px-3.5 py-2.5 rounded-md border border-amber-700/70 bg-amber-950/30 flex flex-wrap items-center justify-between gap-2 text-xs select-none">
          <span className="text-amber-200">检测到本地文件已有外部更新，已保留你当前的修改以防覆盖。</span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => pullSelectedFile(true)}
              className="h-7 px-2.5 inline-flex items-center gap-1 rounded bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold whitespace-nowrap"
            >
              <RefreshCw className="w-3 h-3" />
              拉取最新内容
            </button>
            <button
              type="button"
              onClick={() => setExternalChanged(false)}
              className="h-7 px-2.5 rounded border border-zinc-700 text-zinc-300 hover:bg-zinc-800 whitespace-nowrap"
            >
              保留当前草稿
            </button>
          </div>
        </div>
      )}

      {/* S7 视频生成协议切换 + 贴图对位卡 */}
      {stepId === 'S7' && (
        <div className="space-y-4">
          <div className="p-3.5 rounded-lg border border-zinc-800 bg-[#111114] flex flex-wrap items-center justify-between gap-3 select-none">
            <div className="inline-flex items-center gap-2 min-w-0">
              <span className="text-xs font-semibold text-zinc-200">视频提示词写法</span>
              <InfoHint
                title="长描述版 vs 短描述版"
                lines={[
                  '长描述版（豆包五段式）：画面更细，适合复杂镜头；不卡 200 字上限，只检查空词与参考图绑定。',
                  '短描述版（精简双轨）：更快更省，适合单镜；单镜不超过 200 字、多镜不超过 400 字。',
                ]}
              />
            </div>
            {!viewerMode && onSwitchS7Protocol && (
              <div className="inline-flex p-0.5 rounded-md bg-[#09090B] border border-zinc-800 shrink-0">
                <button
                  type="button"
                  onClick={() => onSwitchS7Protocol('doubao-five-part')}
                  title="画面更细，适合复杂镜头（对应豆包五段式）"
                  className={`px-3 py-1.5 rounded text-xs transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
                    s7Protocol === 'doubao-five-part'
                      ? 'bg-amber-500 text-zinc-950 font-semibold'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <span>长描述版</span>
                  <span className="text-[10px] opacity-75 hidden sm:inline">画面更细，适合复杂镜头</span>
                </button>
                <button
                  type="button"
                  onClick={() => onSwitchS7Protocol('compact')}
                  title="更快更省，适合单镜（对应精简双轨）"
                  className={`px-3 py-1.5 rounded text-xs transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
                    s7Protocol === 'compact'
                      ? 'bg-amber-500 text-zinc-950 font-semibold'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <span>短描述版</span>
                  <span className="text-[10px] opacity-75 hidden sm:inline">更快更省，适合单镜</span>
                </button>
              </div>
            )}
          </div>

          {promptGroups.length > 0 && (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              {promptGroups.map((g) => {
                const mappingText = g.refs.map((r) => `${r.slot} = ${r.fileName}（${r.role}）`).join('\n');
                const copyWithMapping = `【参考图顺序】\n${mappingText}\n\n${g.bodyOnly}`;
                const copiedPrompt = copiedGrp === `${g.key}_prompt`;
                const copiedAll = copiedGrp === `${g.key}_all`;

                return (
                  <div key={g.key} className="p-4 rounded-lg bg-[#111114] border border-zinc-800 space-y-3">
                    <div className="flex items-start justify-between gap-2 select-none">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-zinc-100 truncate">{g.title}</div>
                        <div className="text-[11px] text-zinc-500 mt-0.5">
                          {g.isMulti ? '多镜组' : '单镜组'}
                          <span className="mx-1.5" aria-hidden="true">·</span>
                          <span className={`font-mono tabular-nums ${g.over ? 'text-rose-400 font-semibold' : 'text-emerald-400'}`}>
                            {s7Protocol === 'compact' ? `${g.len} / ${g.limit} 字` : `${g.len} 字`}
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
                            onNotify('已复制提示词正文');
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
                            onNotify('已复制参考图顺序与提示词');
                          }}
                          className="h-7 px-2.5 inline-flex items-center gap-1 rounded bg-zinc-100 hover:bg-white text-zinc-950 text-[11px] font-semibold whitespace-nowrap"
                        >
                          {copiedAll ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                          含贴图复制
                        </button>
                      </div>
                    </div>

                    {g.refs.length > 0 ? (
                      <div className="pt-2 border-t border-zinc-800/80 space-y-2 select-none">
                        <div className="text-[11px] font-medium text-zinc-400">参考图对位顺序</div>
                        <div className="flex flex-wrap gap-3">
                          {g.refs.map((r) => (
                            <div key={r.slot} className="flex items-center gap-2.5 min-w-[190px]">
                              {r.rel ? (
                                <MappingThumb src={mediaUrl(project, r.rel)} alt={r.fileName} />
                              ) : (
                                <div className="w-16 h-20 rounded bg-zinc-900 border border-zinc-800 flex flex-col items-center justify-center text-zinc-500 px-1 text-center shrink-0">
                                  <ImageIcon className="w-4 h-4 mb-1" />
                                  <span className="text-[10px] leading-tight">外链图</span>
                                </div>
                              )}
                              <div className="min-w-0 space-y-0.5">
                                <div className="text-xs font-mono font-semibold text-amber-400">{r.slot}</div>
                                <div className="text-xs text-zinc-200 truncate max-w-[150px]" title={r.fileName}>
                                  {r.fileName}
                                </div>
                                <div className="text-[11px] text-zinc-500 truncate max-w-[150px]">{r.role}</div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div className="pt-2 border-t border-zinc-800/80 text-[11px] text-rose-400 select-none">
                        还没绑定参考图，请在提示词里补充需要用到的角色图或分镜图。
                      </div>
                    )}

                    {/* 提示词正文：卡内折叠预览 + 展开全文，避免页面下方再重复渲染一整份全文 */}
                    {g.bodyOnly && (() => {
                      const isExpanded = Boolean(expandedS7Groups[g.key]);
                      return (
                        <div className="pt-2.5 border-t border-zinc-800/80 space-y-1.5">
                          <div className="flex items-center justify-between gap-2 select-none">
                            <span className="text-[11px] font-medium text-zinc-400">提示词正文</span>
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedS7Groups((prev) => ({ ...prev, [g.key]: !prev[g.key] }))
                              }
                              className="inline-flex items-center gap-1 text-[11px] text-amber-400 hover:text-amber-300 transition-colors"
                            >
                              {isExpanded ? (
                                <>
                                  收起全文
                                  <ChevronUp className="w-3 h-3" />
                                </>
                              ) : (
                                <>
                                  展开全文
                                  <ChevronDown className="w-3 h-3" />
                                </>
                              )}
                            </button>
                          </div>
                          <div className="relative rounded-md bg-[#0C0D12] border border-zinc-800/80 px-3 py-2 overflow-hidden">
                            <div
                              className={`prompt-body text-xs text-zinc-200 leading-[1.75] whitespace-pre-wrap selectable ${
                                isExpanded ? '' : 'line-clamp-3'
                              }`}
                            >
                              {g.bodyOnly}
                            </div>
                            {!isExpanded && g.bodyOnly.length > 90 && (
                              <div
                                aria-hidden="true"
                                className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-gradient-to-t from-[#0C0D12] via-[#0C0D12]/65 to-transparent"
                              />
                            )}
                          </div>
                        </div>
                      );
                    })()}

                    {!viewerMode && !isSpecReadOnly && (
                      <div className="pt-2.5 border-t border-zinc-800/80 flex items-center gap-2">
                        <input
                          value={groupNotes[g.key] || ''}
                          onChange={(e) => setGroupNotes((prev) => ({ ...prev, [g.key]: e.target.value }))}
                          placeholder={`对 ${g.title.split('｜')[0]} 补充修改备注…`}
                          className={`flex-1 min-w-0 h-8 rounded px-2.5 text-xs ${SPOTLIGHT_INPUT_CLASS}`}
                        />
                        <button
                          type="button"
                          disabled={!(groupNotes[g.key] || '').trim()}
                          title={!(groupNotes[g.key] || '').trim() ? '先写一句备注再发给助手' : '按组发送修改备注'}
                          onClick={async () => {
                            const note = (groupNotes[g.key] || '').trim();
                            if (!note) return;
                            await onRequestRevise(selectedRel, `[${g.title.split('｜')[0]}] ${note}`);
                            setGroupNotes((prev) => ({ ...prev, [g.key]: '' }));
                          }}
                          className="h-8 px-2.5 inline-flex items-center gap-1 rounded border border-rose-800/70 bg-rose-950/40 hover:bg-rose-900/60 disabled:border-zinc-800 disabled:bg-zinc-900 disabled:text-zinc-500 disabled:cursor-not-allowed text-[11px] text-rose-200 whitespace-nowrap shrink-0 transition-colors"
                        >
                          <MessageSquarePlus className="w-3 h-3" />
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

      {/* 文档主体区 */}
      {!selectedRel ? (
        <div className="py-12 px-6 text-center rounded-lg border border-dashed border-zinc-800 bg-[#111114]/60 space-y-3 select-none">
          <p className="text-sm text-zinc-200">这一步还没有创建内容</p>
          <p className="text-xs text-zinc-400">
            你可以直接点下方按钮新建空白起步稿开始写，或交给已接入的本地助手自动生成。
          </p>
          {!viewerMode && STEP_STARTER_LABELS[stepId] && (
            <button
              type="button"
              disabled={creatingStarter}
              onClick={handleCreateStarter}
              className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold transition-colors"
            >
              {creatingStarter ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              {STEP_STARTER_LABELS[stepId]}
            </button>
          )}
        </div>
      ) : isSpecReadOnly ? (
        /* 规范/参考文档：统一只读渲染层（绝不进 textarea、绝不裸奔源码） */
        <div className="rounded-xl border border-zinc-800 bg-[#0d0d11] overflow-hidden select-none">
          <div className="px-4 py-2.5 border-b border-zinc-800/90 bg-zinc-900/40 flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-zinc-300">
              <Lock className="w-3.5 h-3.5 text-zinc-400" />
              只读参考说明
            </span>
          </div>
          <div className="p-5 max-h-[540px] overflow-y-auto">
            <MarkdownRenderer content={cleanMarkdownBody || content} readOnly />
          </div>
        </div>
      ) : stepId === 'S1' && docMode === 'form' && s1Rows.length > 0 ? (
        /* S1 聚光灯立项表单卡：核心 4 项常驻；未展开其余 13 项时不报红/黄警告；底部主按钮交 AI 起草且保护人工已改项 */
        <div className={SPOTLIGHT_CARD_CLASS}>
          <div className="px-5 py-3 spotlight-card-header flex flex-wrap items-center justify-between gap-2 text-xs select-none">
            <div className="inline-flex items-center gap-2">
              <span className="font-semibold text-zinc-50">立项核心信息</span>
              <InfoHint
                title="立项填写方式"
                lines={[
                  '先填下方 4 项必填，点「先填这 4 项，其余 13 项交 AI 起草」即可自动起草其余设定。',
                  '你手动改过的任意字段都会标为「人工已改」，后续 AI 起草绝不会覆盖。',
                ]}
              />
              {showAllS1Fields && s1EmptyCount > 0 ? (
                <span className="text-amber-400 font-normal">还有 {s1EmptyCount} 项待填</span>
              ) : !showAllS1Fields && s1CoreEmptyCount > 0 ? (
                <span className="text-amber-400 font-normal">核心 4 项还差 {s1CoreEmptyCount} 项</span>
              ) : null}
            </div>
          </div>

          <div className="divide-y divide-zinc-700/45">
            {s1CoreRows.map((row, i) => renderS1FieldRow(row, i + 1))}
          </div>

          {s1ExtraRows.length > 0 && (
            <div className="border-t border-zinc-700/50">
              <div className="px-5 py-3 bg-[#1d2130] flex flex-wrap items-center justify-between gap-2.5 select-none">
                {!viewerMode && (
                  <button
                    type="button"
                    disabled={autoFilling}
                    onClick={handleAutoFillPitch}
                    className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-zinc-950 text-xs font-semibold whitespace-nowrap transition-colors"
                  >
                    {autoFilling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                    {`先填这 4 项，其余 ${s1ExtraRows.length} 项交 AI 起草`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowAllS1Fields((v) => !v)}
                  className="h-9 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-700/80 bg-[#141724] hover:bg-[#24293c] text-xs text-zinc-200 hover:text-white transition-colors whitespace-nowrap ml-auto"
                >
                  <span>
                    {showAllS1Fields
                      ? '收起其余详细设定'
                      : `展开其余 ${s1ExtraRows.length} 项详细设定`}
                  </span>
                  {showAllS1Fields ? <ChevronUp className="w-4 h-4 text-zinc-400" /> : <ChevronDown className="w-4 h-4 text-zinc-400" />}
                </button>
              </div>
              {showAllS1Fields && (
                <div className="divide-y divide-zinc-700/45 border-t border-zinc-700/50">
                  {s1ExtraRows.map((row, i) => renderS1FieldRow(row, s1CoreRows.length + i + 1))}
                </div>
              )}
            </div>
          )}
        </div>
      ) : docMode === 'rendered' || viewerMode ? (
        stepId === 'S4' ? (
          /* S4 角色/场景资产九宫格卡片视图（支持卡片↔列表切换、悬停详情、点击定格） */
          <S4AssetCardsView
            project={project}
            markdown={cleanMarkdownBody || content}
            loading={loadingFile || (Boolean(selectedRel) && loadedKeyRef.current !== `${project}::${selectedRel}`)}
            viewMode={s4ViewMode}
            allImageFiles={allImageFiles}
            stars={stars}
            onSwitchToEdit={!viewerMode ? () => setDocMode('edit') : undefined}
          />
        ) : stepId === 'S7' && promptGroups.length > 0 ? (
          /* S7 阅读模式已由上方 GRP 分组卡片完整呈现，此处不再重复渲染一遍全文 */
          null
        ) : (
          /* S2/S3 及兜底阅读视图：零源码裸奔、零上游路径噪音，并支持 AI 修改 Diff 高亮对比 */
          <div className={SPOTLIGHT_CARD_CLASS}>
            {hasActiveAiDiff && aiEditRecord && (
              <div className="px-5 py-2.5 border-b border-cyan-400/25 bg-cyan-500/[0.08] flex items-center justify-between gap-2 flex-wrap select-none">
                <div className="flex items-center gap-2 text-xs text-cyan-100">
                  <Sparkles className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
                  <span className="font-medium">{aiEditRecord.source} 刚修改了本页</span>
                  <span className="text-[11px] text-emerald-300">+{aiDiffStats.added} 行</span>
                  {aiDiffStats.removed > 0 && (
                    <span className="text-[11px] text-rose-300">-{aiDiffStats.removed} 行</span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowAiDiff((v) => !v)}
                    className={`h-7 px-2.5 rounded-md border text-[11px] font-medium transition-colors ${
                      showAiDiff
                        ? 'border-cyan-400/50 bg-cyan-500/20 text-cyan-100'
                        : 'border-zinc-700 bg-zinc-900/60 text-zinc-300 hover:text-zinc-100'
                    }`}
                  >
                    {showAiDiff ? '纯净阅读' : '查看修改对比'}
                  </button>
                  {!viewerMode && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleRevertAllAiEdit()}
                        className="h-7 px-2.5 rounded-md border border-zinc-700 bg-zinc-900/60 text-[11px] text-zinc-300 hover:text-rose-200 hover:border-rose-500/40"
                      >
                        撤回改前
                      </button>
                      <button
                        type="button"
                        onClick={() => selectedRel && clearAiEditRecord(project, selectedRel)}
                        className="h-7 px-2.5 rounded-md bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/40 text-[11px] text-cyan-100 font-medium"
                      >
                        确认已读
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
            <div className="p-6">
              {hasActiveAiDiff && showAiDiff ? (
                <div className="space-y-1 text-sm leading-relaxed">
                  {aiDiffLines.map((line, idx) => {
                    if (!line.text.trim()) {
                      return <div key={idx} className="h-2" />;
                    }
                    if (line.type === 'remove') {
                      return (
                        <div
                          key={idx}
                          className="flex items-start gap-2 rounded-md px-3 py-1 bg-rose-500/12 border-l-2 border-rose-400/80 text-rose-200/85 line-through"
                        >
                          <span className="font-mono text-xs text-rose-400 select-none shrink-0 mt-0.5">−</span>
                          <span className="whitespace-pre-wrap">{stripInlineMd(line.text)}</span>
                        </div>
                      );
                    }
                    if (line.type === 'add') {
                      return (
                        <div
                          key={idx}
                          className="flex items-start gap-2 rounded-md px-3 py-1.5 bg-emerald-500/14 border-l-2 border-emerald-400 text-emerald-50"
                        >
                          <span className="font-mono text-xs text-emerald-400 select-none shrink-0 mt-0.5">+</span>
                          <span className="whitespace-pre-wrap">{stripInlineMd(line.text)}</span>
                        </div>
                      );
                    }
                    return (
                      <div key={idx} className="px-3 py-0.5 text-zinc-300 whitespace-pre-wrap">
                        {stripInlineMd(line.text)}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <MarkdownRenderer content={cleanMarkdownBody || content} readOnly />
              )}
            </div>
          </div>
        )
      ) : (
        /* S2/S3/S4/S7 结构化可视化表单编辑视图：AI 修改过的单元框自动区别色高亮 + 任意框划选可触发浮动 AI 精修条 */
        <div className={SPOTLIGHT_CARD_CLASS}>
          {hasActiveAiDiff && aiEditRecord && (
            <div className="px-5 py-2.5 border-b border-cyan-400/25 bg-cyan-500/[0.08] flex items-center justify-between gap-2 flex-wrap select-none">
              <div className="flex items-center gap-2 text-xs text-cyan-100">
                <Sparkles className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
                <span>
                  青色高亮框为 <strong className="text-cyan-200">{aiEditRecord.source}</strong> 刚修改的单元（选中任意框内文字可继续 AI 局部润色）
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleRevertAllAiEdit()}
                  className="h-7 px-2.5 rounded-md border border-zinc-700 bg-zinc-900/60 text-[11px] text-zinc-300 hover:text-rose-200 hover:border-rose-500/40"
                >
                  整页撤回
                </button>
                <button
                  type="button"
                  onClick={() => selectedRel && clearAiEditRecord(project, selectedRel)}
                  className="h-7 px-2.5 rounded-md bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/40 text-[11px] text-cyan-100 font-medium"
                >
                  全部已读
                </button>
              </div>
            </div>
          )}
          <div className="p-5 sm:p-6 space-y-4">
            {structuredBlocks.length === 0 ? (
              <textarea
                value={cleanMarkdownBody}
                readOnly={viewerMode}
                placeholder="在此输入正文内容…"
                onChange={(e) => {
                  const prefix = frontRawMetaLines.length ? `${frontRawMetaLines.join('\n')}\n\n` : '';
                  const nextMd = `${prefix}${e.target.value}`;
                  setContent(nextMd);
                  setDirty(true);
                  scheduleAutoSave(nextMd);
                }}
                onBlur={() => {
                  if (dirtyRef.current) void flushAutoSave(contentRef.current);
                }}
                rows={10}
                className={`w-full rounded-md px-3.5 py-2.5 text-sm leading-relaxed ${SPOTLIGHT_INPUT_CLASS}`}
              />
            ) : (
              structuredBlocks.map((block, bIdx) => {
                if (block.type === 'heading') {
                  if (block.level === 1) {
                    return (
                      <div
                        key={bIdx}
                        className="pb-2.5 border-b border-zinc-700/60 text-base font-semibold text-zinc-100 select-none"
                      >
                        {block.text}
                      </div>
                    );
                  }
                  if (block.level === 2) {
                    return (
                      <div
                        key={bIdx}
                        className="pt-2 text-sm font-semibold text-zinc-100 select-none"
                      >
                        {block.text}
                      </div>
                    );
                  }
                  return (
                    <div
                      key={bIdx}
                      className="pt-1 text-xs font-semibold text-amber-300 select-none"
                    >
                      {block.text}
                    </div>
                  );
                }

                if (block.type === 'speaker') {
                  return (
                    <div
                      key={bIdx}
                      className="pt-2 text-xs font-semibold text-amber-300 select-none"
                    >
                      {block.label}
                    </div>
                  );
                }

                if (block.type === 'hr') {
                  return <hr key={bIdx} className="border-zinc-700/60 my-2 select-none" />;
                }

                if (block.type === 'kv') {
                  const rows = Math.max(2, Math.min(6, Math.ceil((block.value.length || 1) / 36)));
                  const blockKey = `kv:${block.label}`;
                  const isAiMod = aiModifiedBlockMap.has(blockKey);
                  const beforeVal = aiModifiedBlockMap.get(blockKey) ?? '';
                  const showBefore = Boolean(expandedBeforeKeys[blockKey]);
                  return (
                    <div key={bIdx} className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-start">
                      <div className="md:col-span-3 md:pt-2 flex items-center gap-1.5 flex-wrap select-none">
                        <label className="text-xs font-medium text-zinc-300">
                          {block.label}
                        </label>
                        {isAiMod && (
                          <span className="px-1.5 py-0.5 rounded border border-cyan-400/50 bg-cyan-500/15 text-[10px] font-medium text-cyan-200">
                            AI 已改
                          </span>
                        )}
                      </div>
                      <div className="md:col-span-9 min-w-0 space-y-1.5">
                        <textarea
                          data-field-label={block.label}
                          value={block.value}
                          readOnly={viewerMode}
                          rows={rows}
                          placeholder={`填写「${block.label}」…`}
                          onChange={(e) => {
                            const val = e.target.value.replace(/\r?\n/g, ' ');
                            if (isAiMod && selectedRel) {
                              acknowledgeAiEditKey(project, selectedRel, blockKey);
                            }
                            updateStructuredBlock(bIdx, (cur) => (cur.type === 'kv' ? { ...cur, value: val } : cur));
                          }}
                          onBlur={() => {
                            if (dirtyRef.current) void flushAutoSave(contentRef.current);
                          }}
                          className={`w-full rounded-md px-3 py-2 text-sm leading-relaxed resize-y transition-colors ${
                            isAiMod
                              ? `${SPOTLIGHT_INPUT_CLASS} !border-cyan-400/75 !bg-cyan-500/[0.11] ring-1 ring-cyan-400/35 shadow-[0_0_22px_-10px_rgba(34,211,238,0.45)]`
                              : SPOTLIGHT_INPUT_CLASS
                          }`}
                        />
                        {isAiMod && !viewerMode && (
                          <div className="flex items-center justify-between gap-2 text-[11px] select-none">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedBeforeKeys((prev) => ({ ...prev, [blockKey]: !prev[blockKey] }))
                              }
                              className="text-cyan-300/90 hover:text-cyan-200 underline underline-offset-2"
                            >
                              {showBefore ? '收起改前原文' : '查看改前原文'}
                            </button>
                            <div className="flex items-center gap-2">
                              {beforeVal && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    updateStructuredBlock(bIdx, (cur) =>
                                      cur.type === 'kv' ? { ...cur, value: beforeVal } : cur,
                                    );
                                    if (selectedRel) acknowledgeAiEditKey(project, selectedRel, blockKey);
                                  }}
                                  className="text-zinc-400 hover:text-rose-300"
                                >
                                  还原此框
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => selectedRel && acknowledgeAiEditKey(project, selectedRel, blockKey)}
                                className="inline-flex items-center gap-0.5 text-cyan-200 hover:text-white"
                              >
                                <Check className="w-3 h-3" />
                                已读
                              </button>
                            </div>
                          </div>
                        )}
                        {isAiMod && showBefore && (
                          <div className="rounded-md bg-rose-500/10 border border-rose-500/25 px-3 py-1.5 text-xs text-rose-200/85 line-through whitespace-pre-wrap">
                            {beforeVal || '（改前为空）'}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                }

                if (block.type === 'table') {
                  return (
                    <div key={bIdx} className="w-full overflow-x-auto rounded-lg border border-zinc-700/60 bg-[#141620]">
                      <table className="w-full text-xs text-left border-collapse">
                        <thead>
                          <tr className="border-b border-zinc-700/60 bg-[#252736] text-zinc-300 select-none">
                            {block.headers.map((h, hi) => (
                              <th key={hi} className="px-3 py-2 font-medium whitespace-nowrap">
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-800/70">
                          {block.rows.map((r, ri) => (
                            <tr key={ri}>
                              {block.headers.map((_, ci) => (
                                <td key={ci} className="p-1.5">
                                  <input
                                    value={r[ci] ?? ''}
                                    readOnly={viewerMode}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      updateStructuredBlock(bIdx, (cur) => {
                                        if (cur.type !== 'table') return cur;
                                        const nextRows = cur.rows.map((row, rowIndex) =>
                                          rowIndex === ri
                                            ? row.map((cell, colIndex) => (colIndex === ci ? val : cell))
                                            : row,
                                        );
                                        return { ...cur, rows: nextRows };
                                      });
                                    }}
                                    onBlur={() => {
                                      if (dirtyRef.current) void flushAutoSave(contentRef.current);
                                    }}
                                    className={`w-full h-8 rounded px-2.5 text-xs ${SPOTLIGHT_INPUT_CLASS}`}
                                  />
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  );
                }

                if (block.type === 'code' || block.type === 'quote' || block.type === 'paragraph') {
                  const textVal = block.value;
                  const lineCount = textVal.split(/\r?\n/).length;
                  const rows = Math.max(2, Math.min(12, Math.max(lineCount, Math.ceil((textVal.length || 1) / 48))));
                  const blockKey = `blk:${bIdx}`;
                  const isAiMod = aiModifiedBlockMap.has(blockKey);
                  const beforeVal = aiModifiedBlockMap.get(blockKey) ?? '';
                  const showBefore = Boolean(expandedBeforeKeys[blockKey]);
                  return (
                    <div key={bIdx} className="min-w-0 space-y-1.5">
                      {isAiMod && (
                        <div className="flex items-center justify-between gap-2 text-[11px] select-none">
                          <span className="px-1.5 py-0.5 rounded border border-cyan-400/50 bg-cyan-500/15 text-[10px] font-medium text-cyan-200">
                            AI 已改段落
                          </span>
                          {!viewerMode && (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedBeforeKeys((prev) => ({ ...prev, [blockKey]: !prev[blockKey] }))
                                }
                                className="text-cyan-300/90 hover:text-cyan-200 underline underline-offset-2"
                              >
                                {showBefore ? '收起改前原文' : '查看改前原文'}
                              </button>
                              {beforeVal && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    updateStructuredBlock(bIdx, (cur) =>
                                      cur.type === 'code' || cur.type === 'quote' || cur.type === 'paragraph'
                                        ? { ...cur, value: beforeVal }
                                        : cur,
                                    );
                                    if (selectedRel) acknowledgeAiEditKey(project, selectedRel, blockKey);
                                  }}
                                  className="text-zinc-400 hover:text-rose-300"
                                >
                                  还原此框
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => selectedRel && acknowledgeAiEditKey(project, selectedRel, blockKey)}
                                className="inline-flex items-center gap-0.5 text-cyan-200 hover:text-white"
                              >
                                <Check className="w-3 h-3" />
                                已读
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                      <textarea
                        value={textVal}
                        readOnly={viewerMode}
                        rows={rows}
                        placeholder="在此输入内容…"
                        onChange={(e) => {
                          const val = e.target.value;
                          if (isAiMod && selectedRel) {
                            acknowledgeAiEditKey(project, selectedRel, blockKey);
                          }
                          updateStructuredBlock(bIdx, (cur) => {
                            if (cur.type === 'code' || cur.type === 'quote' || cur.type === 'paragraph') {
                              return { ...cur, value: val };
                            }
                            return cur;
                          });
                        }}
                        onBlur={() => {
                          if (dirtyRef.current) void flushAutoSave(contentRef.current);
                        }}
                        className={`w-full rounded-md px-3.5 py-2.5 text-sm leading-relaxed resize-y transition-colors ${
                          isAiMod
                            ? `${SPOTLIGHT_INPUT_CLASS} !border-cyan-400/75 !bg-cyan-500/[0.11] ring-1 ring-cyan-400/35 shadow-[0_0_22px_-10px_rgba(34,211,238,0.45)]`
                            : SPOTLIGHT_INPUT_CLASS
                        }`}
                      />
                      {isAiMod && showBefore && (
                        <div className="rounded-md bg-rose-500/10 border border-rose-500/25 px-3 py-1.5 text-xs text-rose-200/85 line-through whitespace-pre-wrap">
                          {beforeVal || '（改前为空）'}
                        </div>
                      )}
                    </div>
                  );
                }

                return null;
              })
            )}
          </div>
        </div>
      )}

      {/* AI 审稿结果区（Markdown 渲染） */}
      {semanticAudit && (
        <div className="p-4 rounded-lg bg-[#111114] border border-zinc-700 space-y-2.5 select-none">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-emerald-400">AI 审稿建议</span>
            <button onClick={() => setSemanticAudit('')} className="text-zinc-500 hover:text-zinc-300">
              <X className="w-4 h-4" />
            </button>
          </div>
          <MarkdownRenderer content={semanticAudit} readOnly />
        </div>
      )}

      {/* 底部修改意见条：合并为单一「改一版」按钮 + 执行方切换（默认云端 AI 快改） */}
      {!viewerMode && selectedRel && !isSpecReadOnly && (stepId !== 'S1' || showAllS1Fields) && (
        <div className="space-y-2 pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={aiCmd}
              onChange={(e) => setAiCmd(e.target.value)}
              placeholder="对整篇有修改想法？写在这里（例：把第一场节奏再收紧一点）"
              className={`flex-1 min-w-[200px] h-10 rounded-md px-3.5 text-sm ${SPOTLIGHT_INPUT_CLASS}`}
            />
            <button
              type="button"
              disabled={!aiCmd.trim() || (reviseEngine === 'cloud' && aiBusy)}
              onClick={async () => {
                if (!aiCmd.trim()) return;
                if (reviseEngine === 'cloud') {
                  await runGeminiAssist('revise');
                } else {
                  await onRequestRevise(selectedRel, aiCmd.trim());
                  setAiCmd('');
                }
              }}
              className="h-10 px-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 disabled:cursor-not-allowed text-zinc-950 text-xs font-semibold whitespace-nowrap transition-colors"
            >
              {reviseEngine === 'cloud' && aiBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : reviseEngine === 'cloud' ? (
                <Wand2 className="w-3.5 h-3.5" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              {stepId === 'S2'
                ? '重写故事骨架'
                : stepId === 'S3'
                  ? '重写剧本'
                  : stepId === 'S4'
                    ? '重做资产清单'
                    : stepId === 'S7'
                      ? '重写提示词'
                      : stepId === 'S1'
                        ? '重拟立项'
                        : '重新生成一版'}
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] select-none">
            <div className="inline-flex items-center gap-1.5">
              <div className="inline-flex p-0.5 rounded-md bg-[#111116] border border-zinc-800">
                <button
                  type="button"
                  onClick={() => setReviseEngine('cloud')}
                  title="几秒钟出新版，适合先看效果、快速试方向；改得不满意可以再改。"
                  className={`px-2 py-0.5 rounded text-[11px] transition-colors whitespace-nowrap ${
                    reviseEngine === 'cloud'
                      ? 'bg-zinc-800 text-zinc-100 font-medium'
                      : 'text-zinc-500 hover:text-zinc-200'
                  }`}
                >
                  由云端 AI 改（快）
                </button>
                <button
                  type="button"
                  onClick={() => setReviseEngine('local')}
                  title="用你自己电脑上的模型改，慢一些，但能改到细节、可随时撤回。"
                  className={`px-2 py-0.5 rounded text-[11px] transition-colors whitespace-nowrap ${
                    reviseEngine === 'local'
                      ? 'bg-zinc-800 text-zinc-100 font-medium'
                      : 'text-zinc-500 hover:text-zinc-200'
                  }`}
                >
                  由本地助手改（慢，可控）
                </button>
              </div>
            </div>
            {reviseEngine === 'local' && agentStatus === 'idle' && onOpenMcpGuide && (
              <button
                type="button"
                onClick={onOpenMcpGuide}
                className="text-amber-400 hover:text-amber-300 underline underline-offset-2 whitespace-nowrap shrink-0"
              >
                本地助手未连接 · 点此接入我的电脑 →
              </button>
            )}
          </div>
        </div>
      )}

      {/* S1 快捷决策卡弹窗 */}
      {showDecisionModal && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-xl max-h-[85vh] overflow-y-auto p-6 rounded-lg bg-[#111114] border border-zinc-800 space-y-5">
            <div className="flex items-start justify-between select-none">
              <div>
                <h4 className="text-base font-semibold text-zinc-100">快捷选择画风与画幅</h4>
                <p className="text-xs text-zinc-400 mt-1">点选后自动填入立项卡并保存。</p>
              </div>
              <button onClick={() => setShowDecisionModal(false)} className="text-zinc-500 hover:text-zinc-300">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-4">
              {s1Decisions.map((q) => (
                <div key={q.id} className="space-y-2">
                  <div className="text-xs font-semibold text-zinc-200 select-none">{q.title}</div>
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
                应用到立项卡
              </button>
            </div>
          </div>
        </div>
      )}
      {/* 技术信息弹窗（仅从「更多 › 技术信息」打开，主界面不暴露路径与元数据） */}
      {showTechInfoModal && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => setShowTechInfoModal(false)}
        >
          <div
            className="w-full max-w-lg p-6 rounded-xl bg-[#111116] border border-zinc-800 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 select-none">
              <h4 className="text-sm font-semibold text-zinc-100">技术信息</h4>
              <button
                type="button"
                onClick={() => setShowTechInfoModal(false)}
                className="text-zinc-500 hover:text-zinc-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div className="space-y-1">
                <div className="text-zinc-500">当前文件位置</div>
                <div className="px-3 py-2 rounded-md bg-[#09090B] border border-zinc-800 font-mono text-zinc-300 break-all">
                  {selectedRel}
                </div>
              </div>
              {frontMetaLines.length > 0 && (
                <div className="space-y-1">
                  <div className="text-zinc-500">文档上游依据与元信息</div>
                  <div className="px-3 py-2 rounded-md bg-[#09090B] border border-zinc-800 space-y-1 font-mono text-[11px] text-zinc-400">
                    {frontMetaLines.map((line, idx) => (
                      <div key={idx}>{line}</div>
                    ))}
                  </div>
                </div>
              )}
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
  allProjectFiles?: FileEntry[];
  stars?: Record<string, StarAdoption>;
  aspectRatio?: '16:9' | '9:16' | 'auto';
  agentStatus?: string;
  viewerMode: boolean;
  onSaveVersion: (rel: string, content: string, stepId: string, reason: string) => Promise<void>;
  onRequestRevise?: (file: string, fixRequest: string) => Promise<void>;
  onOpenMcpGuide?: () => void;
  onRefresh?: () => Promise<void>;
}

export function StoryboardCsvView({
  project,
  files,
  allProjectFiles = [],
  stars = {},
  aspectRatio = '9:16',
  agentStatus = 'idle',
  viewerMode,
  onSaveVersion,
  onRequestRevise,
  onOpenMcpGuide,
  onRefresh,
}: StoryboardCsvViewProps) {
  const boardFiles = useMemo(
    () =>
      files
        .filter((f) => !f.rel.startsWith('03_分镜/图/') && (f.ext === '.csv' || f.ext === '.md') && !/^readme/i.test(f.name))
        .sort((a, b) => Number(b.name.includes('分镜')) - Number(a.name.includes('分镜')) || b.mtime - a.mtime),
    [files],
  );

  // 将「分镜表」与「生成组分配表」自动合并为单一 S5 入口，绝不并排堆两个生硬文件名 tab
  const storyboardFiles = useMemo(() => {
    const main = boardFiles.filter((f) => !f.name.includes('生成组'));
    return main.length > 0 ? main : boardFiles;
  }, [boardFiles]);

  const latestStoryboardFiles = useMemo(() => {
    const seen = new Set<string>();
    const out: FileEntry[] = [];
    for (const f of storyboardFiles) {
      const stem = getLogicalStem(f.name);
      if (!seen.has(stem)) {
        seen.add(stem);
        out.push(f);
      }
    }
    return out;
  }, [storyboardFiles]);

  const groupAllocFile = useMemo(
    () => boardFiles.find((f) => f.name.includes('生成组')) || null,
    [boardFiles],
  );

  const [selectedRel, setSelectedRel] = useState(latestStoryboardFiles[0]?.rel || '');
  const [raw, setRaw] = useState('');
  const [groupAllocRaw, setGroupAllocRaw] = useState('');
  // S5 统一视图子页签：默认「分镜横卡」（图+文+拖拽排序+底栏粗剪时间线），按需切「时间线粗剪」「生成组」「表格精编」
  const [s5Tab, setS5Tab] = useState<'cards' | 'timeline' | 'groups' | 'table'>('cards');
  const [tableSubMode, setTableSubMode] = useState<'table' | 'raw'>('table');
  const [dirty, setDirty] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState('');
  const [externalChanged, setExternalChanged] = useState(false);
  const [shotNotes, setShotNotes] = useState<Record<string, string>>({});
  const [openShotNotes, setOpenShotNotes] = useState<Record<string, boolean>>({});
  const [creatingStarter, setCreatingStarter] = useState(false);

  const loadedKeyRef = useRef('');
  const pullSeqRef = useRef(0);
  const dirtyRef = useRef(false);
  const rawRef = useRef('');
  const selectedRelRef = useRef('');
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  dirtyRef.current = dirty;
  rawRef.current = raw;
  selectedRelRef.current = selectedRel;

  const selectedMtime = useMemo(
    () => boardFiles.find((f) => f.rel === selectedRel)?.mtime ?? 0,
    [boardFiles, selectedRel],
  );
  const isMd = selectedRel.toLowerCase().endsWith('.md');

  const flushBoardSave = useCallback(
    async (explicitRaw?: string) => {
      const target = selectedRelRef.current;
      const body = explicitRaw ?? rawRef.current;
      if (!target || viewerMode) return;
      if (!explicitRaw && !dirtyRef.current) return;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      setSavingDraft(true);
      try {
        const res = await apiPost<{ ok: boolean; savedAt: string }>(
          `/api/projects/${encodeURIComponent(project)}/file/autosave`,
          { rel: target, content: body, stepId: 'S5' },
        );
        setDirty(false);
        setExternalChanged(false);
        setLastSavedAt(res.savedAt || new Date().toTimeString().slice(0, 5));
        if (onRefresh) await onRefresh();
      } catch {
        // retain dirty flag
      } finally {
        setSavingDraft(false);
      }
    },
    [project, viewerMode, onRefresh],
  );

  const scheduleBoardSave = useCallback(
    (nextRaw: string) => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        void flushBoardSave(nextRaw);
      }, 750);
    },
    [flushBoardSave],
  );

  useEffect(() => {
    setShotNotes({});
    setOpenShotNotes({});
  }, [project, selectedRel]);

  useEffect(() => {
    if (latestStoryboardFiles.length && !latestStoryboardFiles.some((f) => f.rel === selectedRel)) {
      setSelectedRel(latestStoryboardFiles[0].rel);
    } else if (!latestStoryboardFiles.length) {
      setSelectedRel('');
    }
  }, [latestStoryboardFiles, selectedRel]);

  async function pullBoardFile(force = false) {
    const seq = ++pullSeqRef.current;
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
      if (seq !== pullSeqRef.current) return;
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

  // 同步加载生成组分配表（若存在）用于「生成组」子页签统一展示
  useEffect(() => {
    let active = true;
    if (!groupAllocFile) {
      setGroupAllocRaw('');
      return;
    }
    apiGet<{ rel: string; content: string }>(
      `/api/projects/${encodeURIComponent(project)}/file?rel=${encodeURIComponent(groupAllocFile.rel)}`,
    )
      .then((d) => {
        if (active) setGroupAllocRaw(d.content || '');
      })
      .catch(() => {
        if (active) setGroupAllocRaw('');
      });
    return () => {
      active = false;
    };
  }, [project, groupAllocFile?.rel, groupAllocFile?.mtime]);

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

  // 解析「生成组」数据：优先读取独立生成组分配表，若无则自动按分镜表「生成组号」聚合成卡片
  const derivedGroups = useMemo(() => {
    if (groupAllocRaw.trim()) {
      const isAllocMd = (groupAllocFile?.rel || '').toLowerCase().endsWith('.md');
      let gHeaders: string[] = [];
      let gRows: string[][] = [];
      if (isAllocMd) {
        const tbl = extractFirstStoryboardMdTable(groupAllocRaw);
        gHeaders = tbl?.headers || [];
        gRows = tbl?.rows || [];
      } else {
        const lines = groupAllocRaw.split(/\r?\n/).filter((l) => l.trim().length > 0).map((l) => l.split(','));
        gHeaders = lines[0] || [];
        gRows = lines.slice(1);
      }
      if (gHeaders.length > 0 && gRows.length > 0) {
        return { headers: gHeaders, rows: gRows, fromAllocFile: true };
      }
    }
    const grpIdx = headers.findIndex((h) => h.includes('生成组') || h.includes('组号'));
    const shotIdx = headers.findIndex((h) => h === '镜号' || h.includes('镜号') || h.includes('镜头'));
    const durIdx = headers.findIndex((h) => h.includes('时长') || h.includes('秒'));
    const actIdx = headers.findIndex((h) => h.includes('画面') || h.includes('动作') || h.includes('台词'));
    const map = new Map<string, { shots: string[]; dur: number; summary: string[] }>();
    bodyRows.forEach((r, idx) => {
      const gKey = (grpIdx >= 0 ? r[grpIdx] : '')?.trim() || `GRP${String(idx + 1).padStart(2, '0')}`;
      const shotId = (shotIdx >= 0 ? r[shotIdx] : '')?.trim() || `镜${idx + 1}`;
      const m = String(durIdx >= 0 ? r[durIdx] || '' : '').match(/(\d+(?:\.\d+)?)/);
      const sec = m ? Number(m[1]) : 3;
      const desc = (actIdx >= 0 ? r[actIdx] : '')?.trim() || '';
      const cur = map.get(gKey) || { shots: [], dur: 0, summary: [] };
      cur.shots.push(shotId);
      cur.dur += sec;
      if (desc) cur.summary.push(desc);
      map.set(gKey, cur);
    });
    const rows = Array.from(map.entries()).map(([gKey, info]) => [
      gKey,
      info.shots.length > 1 ? '多镜连续组' : '单镜组',
      info.shots.join(' + '),
      `${Number.isInteger(info.dur) ? info.dur : info.dur.toFixed(1)}s`,
      info.summary.slice(0, 2).join(' / ') || '按分镜节奏生成',
    ]);
    return {
      headers: ['生成组号', '组类型', '包含镜号', '组总时长', '核心画面'],
      rows,
      fromAllocFile: false,
    };
  }, [groupAllocRaw, groupAllocFile, headers, bodyRows]);

  // 将核心四列（镜号 / 时长 / 景别 / 台词）重排到最前以便横向滚动时固定
  const orderedColIndices = useMemo(() => {
    if (headers.length === 0) return [];
    const pickIdx = (preds: ((h: string) => boolean)[]) => {
      for (const p of preds) {
        const idx = headers.findIndex(p);
        if (idx >= 0) return idx;
      }
      return -1;
    };
    const coreCandidates = [
      pickIdx([(h) => h === '镜号' || h.includes('镜号') || h.includes('生成组号')]),
      pickIdx([(h) => h.includes('单镜时长') || h.includes('时长') || h.includes('秒数')]),
      pickIdx([(h) => h.includes('景别') || h.includes('组类型')]),
      pickIdx([(h) => h === '台词' || h.includes('台词') || h.includes('包含镜号')]),
    ].filter((idx, i, arr) => idx >= 0 && arr.indexOf(idx) === i);

    const rest = headers.map((_, idx) => idx).filter((idx) => !coreCandidates.includes(idx));
    return [...coreCandidates, ...rest];
  }, [headers]);

  const pinnedCount = Math.min(4, orderedColIndices.length);

  function serializeRows(nextBody: string[][]): string {
    if (isMd && mdTable) {
      return replaceMdTableInRaw(raw, mdTable, nextBody);
    }
    return [headers.join(','), ...nextBody.map((r) => r.join(','))].join('\n');
  }

  function updateCell(rowIdx: number, colIdx: number, val: string) {
    let nextRaw = '';
    if (isMd && mdTable) {
      const cleanVal = val.replace(/\|/g, '｜').replace(/\r?\n/g, ' ');
      const nextBody = bodyRows.map((r, ri) =>
        ri === rowIdx ? headers.map((_, ci) => (ci === colIdx ? cleanVal : r[ci] ?? '')) : r,
      );
      nextRaw = replaceMdTableInRaw(raw, mdTable, nextBody);
    } else {
      const cleanVal = val.replace(/,/g, '，').replace(/\r?\n/g, ' ');
      const nextBody = bodyRows.map((r, ri) =>
        ri === rowIdx ? headers.map((_, ci) => (ci === colIdx ? cleanVal : r[ci] ?? '')) : r,
      );
      nextRaw = [headers.join(','), ...nextBody.map((r) => r.join(','))].join('\n');
    }
    setRaw(nextRaw);
    setDirty(true);
    scheduleBoardSave(nextRaw);
  }

  function reorderRows(fromIdx: number, toIdx: number) {
    if (viewerMode || fromIdx === toIdx) return;
    if (fromIdx < 0 || toIdx < 0 || fromIdx >= bodyRows.length || toIdx >= bodyRows.length) return;
    const nextBody = [...bodyRows];
    const [moved] = nextBody.splice(fromIdx, 1);
    nextBody.splice(toIdx, 0, moved);
    const nextRaw = serializeRows(nextBody);
    setRaw(nextRaw);
    setDirty(true);
    void flushBoardSave(nextRaw);
  }

  function addEmptyRow() {
    if (!headers.length) return;
    const newRow = headers.map((h) => {
      if (h.includes('段号') || h.includes('场号')) return 'SEG01';
      if (h.includes('生成组') || h.includes('组号')) return 'GRP02';
      if (h.includes('镜号') || h.includes('镜头')) return `s01_k${String(bodyRows.length + 1).padStart(2, '0')}`;
      if (h.includes('时长')) return '4';
      if (h.includes('景别')) return '中景';
      if (h.includes('运镜') || h.includes('机位')) return '固定';
      return '';
    });
    const nextRaw =
      isMd && mdTable ? replaceMdTableInRaw(raw, mdTable, [...bodyRows, newRow]) : [raw.trim(), newRow.join(',')].join('\n');
    setRaw(nextRaw);
    setDirty(true);
    void flushBoardSave(nextRaw);
  }

  // 固定列宽与桌面端左偏移，确保表头吸顶 + 核心 4 列固定不遮挡
  const STICKY_COL_WIDTHS = [96, 68, 84, 152];
  const STICKY_LEFT_CLASSES = ['left-0', 'lg:left-[96px]', 'lg:left-[164px]', 'lg:left-[248px]'];

  return (
    <section className="space-y-4 min-w-0 max-w-full">
      {/* 统一 S5 顶部工具栏：默认「分镜横卡」，并整合「时间线粗剪」「生成组」「表格精编」 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          {latestStoryboardFiles.length > 1 &&
            latestStoryboardFiles.map((f) => (
              <button
                key={f.rel}
                type="button"
                onClick={async () => {
                  if (dirtyRef.current) await flushBoardSave();
                  setSelectedRel(f.rel);
                }}
                className={`h-8 px-3 rounded-md text-xs transition-colors whitespace-nowrap ${
                  selectedRel === f.rel
                    ? 'bg-zinc-800 text-zinc-100 border border-amber-500/60 font-medium'
                    : 'bg-[#111114] text-zinc-400 border border-zinc-800 hover:text-zinc-200'
                }`}
              >
                {getLogicalStem(f.name)}
              </button>
            ))}

          <div className="inline-flex flex-wrap max-w-full p-0.5 rounded-md bg-[#111116] border border-zinc-800/90 select-none">
            <button
              type="button"
              onClick={() => setS5Tab('cards')}
              className={`px-2.5 py-1 rounded text-xs inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                s5Tab === 'cards' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              分镜横卡
            </button>
            <button
              type="button"
              onClick={() => setS5Tab('timeline')}
              className={`px-2.5 py-1 rounded text-xs inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                s5Tab === 'timeline' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Clapperboard className="w-3.5 h-3.5" />
              时间线粗剪
            </button>
            <button
              type="button"
              onClick={() => setS5Tab('groups')}
              className={`px-2.5 py-1 rounded text-xs inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                s5Tab === 'groups' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              生成组
              <span className="font-mono text-[10px] text-zinc-500">{derivedGroups.rows.length}</span>
            </button>
            <button
              type="button"
              onClick={() => setS5Tab('table')}
              className={`px-2.5 py-1 rounded text-xs inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                s5Tab === 'table' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Table2 className="w-3.5 h-3.5" />
              高级制作数据（表格）
            </button>
          </div>

          {totalSec !== null && (
            <span className="text-xs text-zinc-400 font-mono tabular-nums ml-1 select-none">
              {bodyRows.length} 镜 · 共 {Number.isInteger(totalSec) ? totalSec : totalSec.toFixed(1)} 秒
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {!viewerMode && selectedRel && (savingDraft || lastSavedAt) && (
            <span className="text-[11px] font-mono tabular-nums text-zinc-500 select-none">
              {savingDraft ? '正在保存…' : `已自动保存 · ${lastSavedAt}`}
            </span>
          )}

          {s5Tab === 'table' && (
            <div className="inline-flex p-0.5 rounded-md bg-[#111114] border border-zinc-800">
              <button
                type="button"
                onClick={() => setTableSubMode('table')}
                className={`px-2.5 py-1 rounded text-xs whitespace-nowrap ${
                  tableSubMode === 'table' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400'
                }`}
              >
                表格
              </button>
              <button
                type="button"
                onClick={() => setTableSubMode('raw')}
                className={`px-2.5 py-1 rounded text-xs whitespace-nowrap ${
                  tableSubMode === 'raw' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400'
                }`}
              >
                源码
              </button>
            </div>
          )}

          {!viewerMode && selectedRel && (
            <>
              {headers.length > 0 && (
                <button
                  type="button"
                  onClick={addEmptyRow}
                  className="h-8 px-3 inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-[#111114] hover:bg-zinc-800 text-xs text-zinc-200 whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" /> 加一镜
                </button>
              )}
              <button
                type="button"
                onClick={async () => {
                  await onSaveVersion(selectedRel, raw, 'S5', '分镜表保存快照');
                  setDirty(false);
                  setExternalChanged(false);
                }}
                className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-[#111114] hover:bg-zinc-800 text-xs text-zinc-200 whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5 text-amber-400" />
                另存新版
              </button>
            </>
          )}
        </div>
      </div>

      {externalChanged && (
        <div className="px-3.5 py-2.5 rounded-md border border-amber-700/70 bg-amber-950/30 flex flex-wrap items-center justify-between gap-2 text-xs select-none">
          <span className="text-amber-200">检测到分镜文件有外部更新，已保留你的未保存草稿。</span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => pullBoardFile(true)}
              className="h-7 px-2.5 inline-flex items-center gap-1 rounded bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold whitespace-nowrap"
            >
              <RefreshCw className="w-3 h-3" />
              拉取最新
            </button>
            <button
              type="button"
              onClick={() => setExternalChanged(false)}
              className="h-7 px-2.5 rounded border border-zinc-700 text-zinc-300 hover:bg-zinc-800 whitespace-nowrap"
            >
              继续编辑
            </button>
          </div>
        </div>
      )}

      {!selectedRel ? (
        <div className="py-12 px-6 text-center rounded-lg border border-dashed border-zinc-800 bg-[#111114]/60 space-y-3 select-none">
          <p className="text-sm text-zinc-200">这一步还没有分镜表</p>
          <p className="text-xs text-zinc-400">可点击下方创建空白分镜表，或交给本地助手根据剧本拆解。</p>
          {!viewerMode && (
            <button
              type="button"
              disabled={creatingStarter}
              onClick={async () => {
                setCreatingStarter(true);
                try {
                  const res = await apiPost<{ ok: boolean; rel: string }>(
                    `/api/projects/${encodeURIComponent(project)}/step-starter`,
                    { stepId: 'S5' },
                  );
                  if (onRefresh) await onRefresh();
                  if (res.rel) setSelectedRel(res.rel);
                } finally {
                  setCreatingStarter(false);
                }
              }}
              className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold"
            >
              {creatingStarter ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              创建空白分镜表
            </button>
          )}
        </div>
      ) : s5Tab === 'cards' || s5Tab === 'timeline' ? (
        <S5StoryboardStudio
          project={project}
          headers={headers}
          bodyRows={bodyRows}
          mode={s5Tab}
          allProjectFiles={allProjectFiles.length ? allProjectFiles : files}
          stars={stars}
          aspectRatio={aspectRatio}
          viewerMode={viewerMode}
          onUpdateCell={updateCell}
          onReorderRows={reorderRows}
          onSendShotNote={
            onRequestRevise
              ? async (shotId, note) => {
                  await onRequestRevise(selectedRel, `[${shotId}] ${note}`);
                }
              : undefined
          }
        />
      ) : s5Tab === 'groups' ? (
        /* 生成组卡片视图：自动合并生成组分配表与分镜组号，一眼看清每组包含镜号与时长 */
        <div className="space-y-3">
          {derivedGroups.rows.length === 0 ? (
            <div className="rounded-xl spotlight-card p-8 text-center text-xs text-zinc-400 select-none">
              暂无生成组记录，请先在「分镜横卡」或「表格精编」中填写生成组号。
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {derivedGroups.rows.map((row, rIdx) => {
                const groupTitle = row[0] || `GRP${String(rIdx + 1).padStart(2, '0')}`;
                const groupType = row[1] || '生成组';
                return (
                  <article key={`${groupTitle}-${rIdx}`} className="rounded-xl spotlight-card p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-2 pb-2 border-b border-zinc-700/50 select-none">
                      <span className="font-mono text-sm font-semibold text-amber-300">{groupTitle}</span>
                      <span className="text-[11px] text-zinc-400">{groupType}</span>
                    </div>
                    <div className="space-y-1.5 text-xs">
                      {derivedGroups.headers.slice(2).map((h, idx) => {
                        const val = row[idx + 2] || '—';
                        return (
                          <div key={h} className="grid grid-cols-12 gap-2 items-start">
                            <span className="col-span-4 text-zinc-500 select-none">{h}</span>
                            <span className="col-span-8 text-zinc-200 leading-relaxed break-words">{val}</span>
                          </div>
                        );
                      })}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      ) : tableSubMode === 'raw' || headers.length === 0 ? (
        <div className={`${SPOTLIGHT_CARD_CLASS} p-3`}>
          <textarea
            value={raw}
            readOnly={viewerMode}
            onChange={(e) => {
              setRaw(e.target.value);
              setDirty(true);
              scheduleBoardSave(e.target.value);
            }}
            onBlur={() => {
              if (dirtyRef.current) void flushBoardSave(rawRef.current);
            }}
            rows={18}
            spellCheck={false}
            className={`w-full rounded-md p-3.5 font-mono text-xs leading-relaxed ${SPOTLIGHT_INPUT_CLASS}`}
          />
        </div>
      ) : (
        (() => {
          const idColIdx = headers.findIndex(
            (h) => h.includes('镜号') || h.includes('生成组号') || h.includes('组号') || h.includes('镜头'),
          );
          const filledNotes = Object.entries(shotNotes).filter(([, v]) => v.trim().length > 0);
          return (
            <div className="space-y-2.5 min-w-0 max-w-full">
              {!viewerMode && onRequestRevise && filledNotes.length > 0 && (
                <div className="px-3.5 py-2 rounded-md border border-zinc-800 bg-[#111116] flex flex-wrap items-center justify-between gap-2 text-[11px] select-none">
                  <span className="text-zinc-300">已写 {filledNotes.length} 条逐镜修改备注</span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={async () => {
                        const summary = filledNotes.map(([k, note]) => `[${k}] ${note.trim()}`).join('\n');
                        await onRequestRevise(selectedRel, `分镜逐镜修改备注（共 ${filledNotes.length} 处）：\n${summary}`);
                        setShotNotes({});
                      }}
                      className="h-7 px-2.5 inline-flex items-center gap-1 rounded bg-rose-600 hover:bg-rose-500 text-white font-medium whitespace-nowrap transition-colors"
                    >
                      <MessageSquarePlus className="w-3 h-3" />
                      打包发给助手 ({filledNotes.length})
                    </button>
                    {agentStatus === 'idle' && onOpenMcpGuide && (
                      <button
                        type="button"
                        onClick={onOpenMcpGuide}
                        className="text-amber-400 hover:text-amber-300 underline underline-offset-2 whitespace-nowrap"
                      >
                        接入我的电脑 →
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className={`w-full max-w-full max-h-[64vh] overflow-auto storyboard-scroll ${SPOTLIGHT_CARD_CLASS}`}>
                <table className="w-full text-xs text-left border-collapse">
                  <thead className="sticky top-0 z-30">
                    <tr className="border-b border-zinc-800 bg-[#18181D] text-zinc-300 select-none">
                      {orderedColIndices.map((ci, orderPos) => {
                        const h = headers[ci];
                        const isPinnedFirst = orderPos === 0;
                        const isPinnedDesktop = orderPos < pinnedCount;
                        const widthPx = isPinnedDesktop ? STICKY_COL_WIDTHS[orderPos] : undefined;
                        return (
                          <th
                            key={ci}
                            style={widthPx ? { minWidth: widthPx, width: widthPx } : undefined}
                            className={`px-3 py-2.5 font-medium whitespace-nowrap bg-[#18181D] ${
                              isPinnedFirst
                                ? 'sticky left-0 z-40 border-r border-zinc-800/80'
                                : isPinnedDesktop
                                  ? `lg:sticky ${STICKY_LEFT_CLASSES[orderPos]} lg:z-40 ${
                                      orderPos === pinnedCount - 1 ? 'lg:border-r lg:border-zinc-700' : ''
                                    }`
                                  : ''
                            }`}
                          >
                            {h}
                          </th>
                        );
                      })}
                      {!viewerMode && (
                        <th className="px-3 py-2.5 font-medium whitespace-nowrap text-amber-300 border-l border-zinc-800 bg-[#18181D]">
                          ＋备注（发给助手）
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {bodyRows.map((r, ri) => {
                      const rowId = (idColIdx >= 0 ? r[idColIdx] : '') || `第${ri + 1}行`;
                      const noteKey = `${rowId}`;
                      const curNote = shotNotes[noteKey] || '';
                      const noteOpen = Boolean(openShotNotes[noteKey] || curNote);
                      return (
                        <tr key={ri} className="hover:bg-zinc-900/35">
                          {orderedColIndices.map((ci, orderPos) => {
                            const h = headers[ci];
                            const isPinnedFirst = orderPos === 0;
                            const isPinnedDesktop = orderPos < pinnedCount;
                            const widthPx = isPinnedDesktop ? STICKY_COL_WIDTHS[orderPos] : undefined;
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
                              <td
                                key={ci}
                                style={widthPx ? { minWidth: widthPx, width: widthPx } : undefined}
                                className={`p-1.5 align-top ${
                                  isPinnedFirst
                                    ? 'sticky left-0 z-20 bg-[#111114] border-r border-zinc-800/80'
                                    : isPinnedDesktop
                                      ? `lg:sticky ${STICKY_LEFT_CLASSES[orderPos]} lg:z-20 lg:bg-[#111114] ${
                                          orderPos === pinnedCount - 1 ? 'lg:border-r lg:border-zinc-700' : ''
                                        }`
                                      : ''
                                }`}
                              >
                                <input
                                  value={r[ci] ?? ''}
                                  readOnly={viewerMode}
                                  onChange={(e) => updateCell(ri, ci, e.target.value)}
                                  onBlur={() => {
                                    if (dirtyRef.current) void flushBoardSave(rawRef.current);
                                  }}
                                  className={`h-8 rounded px-2 text-xs ${SPOTLIGHT_INPUT_CLASS} ${
                                    isIdCol
                                      ? 'w-full font-mono'
                                      : widthPx
                                        ? 'w-full'
                                        : isNum
                                          ? 'w-16 font-mono tabular-nums text-right'
                                          : isWide
                                            ? 'w-56'
                                            : 'w-28'
                                  }`}
                                />
                              </td>
                            );
                          })}
                          {!viewerMode && (
                            <td className="p-1.5 align-top border-l border-zinc-800/80 bg-[#0d0d11]">
                              {!noteOpen ? (
                                <button
                                  type="button"
                                  onClick={() => setOpenShotNotes((prev) => ({ ...prev, [noteKey]: true }))}
                                  className="h-8 px-2.5 inline-flex items-center gap-1 rounded border border-zinc-800 bg-[#111114] hover:border-amber-500/60 text-zinc-300 hover:text-amber-300 text-[11px] whitespace-nowrap"
                                >
                                  <MessageSquarePlus className="w-3 h-3" />
                                  ＋备注
                                </button>
                              ) : (
                                <div className="flex items-center gap-1.5 w-60">
                                  <input
                                    value={curNote}
                                    onChange={(e) =>
                                      setShotNotes((prev) => ({
                                        ...prev,
                                        [noteKey]: e.target.value,
                                      }))
                                    }
                                    placeholder="这里写 AI 没注意到的点…"
                                    className={`flex-1 min-w-0 h-8 rounded px-2 text-xs ${SPOTLIGHT_INPUT_CLASS}`}
                                  />
                                  {onRequestRevise && (
                                    <button
                                      type="button"
                                      disabled={!curNote.trim()}
                                      title={!curNote.trim() ? '请先输入备注内容' : `发送 ${rowId} 的修改备注给助手`}
                                      onClick={async () => {
                                        if (!curNote.trim()) return;
                                        await onRequestRevise(selectedRel, `[${rowId}] ${curNote.trim()}`);
                                        setShotNotes((prev) => ({ ...prev, [noteKey]: '' }));
                                        setOpenShotNotes((prev) => ({ ...prev, [noteKey]: false }));
                                      }}
                                      className="h-8 px-2 rounded bg-rose-600/90 hover:bg-rose-500 disabled:bg-zinc-800 disabled:text-zinc-500 disabled:cursor-not-allowed text-[11px] font-medium text-white whitespace-nowrap shrink-0"
                                    >
                                      发送
                                    </button>
                                  )}
                                </div>
                              )}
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
  allProjectFiles?: FileEntry[];
  aspectLabel?: string;
  assetMeta?: Record<string, AssetMetaEntry>;
  agentStatus?: string;
  viewerMode: boolean;
  onUpload: (targetDir: string, file: File) => void;
  onRequestGen?: (instruction: string) => void;
  onReclassify?: (payload: ReclassifyPayload) => Promise<void>;
  onOpenMcpGuide?: () => void;
  onJumpStep?: (stepId: string) => void;
  onNotify?: (msg: string) => void;
  onRefresh?: () => Promise<void>;
}

export function VideoGalleryView({
  project,
  stepId,
  files,
  allProjectFiles = [],
  aspectLabel = '9:16 竖屏',
  assetMeta = {},
  agentStatus = 'idle',
  viewerMode,
  onUpload,
  onRequestGen,
  onReclassify,
  onOpenMcpGuide,
  onJumpStep,
  onNotify,
  onRefresh,
}: VideoGalleryViewProps) {
  const videos = files.filter((f) => ['.mp4', '.mov', '.webm'].includes(f.ext));
  const s7Videos = useMemo(
    () => allProjectFiles.filter((f) => f.rel.startsWith('04_视频/') && ['.mp4', '.mov', '.webm'].includes(f.ext)),
    [allProjectFiles],
  );
  const [promptNote, setPromptNote] = useState('');
  const [editVideoTarget, setEditVideoTarget] = useState<FileEntry | null>(null);
  const [importingS7, setImportingS7] = useState(false);
  const targetDir = stepId === 'S8' ? '05_成片' : '04_视频';

  async function handleImportFromS7() {
    setImportingS7(true);
    try {
      const res = await apiPost<{ ok: boolean; imported: string[]; skipped: number; message: string }>(
        `/api/projects/${encodeURIComponent(project)}/import-s7-clips`,
        {},
      );
      if (onNotify) onNotify(res.message || '已完成 S7 片段检查');
      if (res.imported.length > 0 && onRefresh) await onRefresh();
    } catch (e) {
      if (onNotify) onNotify(e instanceof Error ? e.message : '汇入 S7 片段失败');
    } finally {
      setImportingS7(false);
    }
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-zinc-800/80 select-none">
        <div className="inline-flex items-center gap-2 min-w-0">
          <h3 className="text-base font-semibold text-zinc-100">
            {stepId === 'S8' ? '成片在线审片' : '视频片段库'}
          </h3>
          <InfoHint
            title={stepId === 'S8' ? '成片在线审片' : '视频片段库'}
            lines={
              stepId === 'S8'
                ? [
                    '把 S7 片段拼剪或导入最终成片后，把只读审片链接发给团队即可在线审片。',
                    '成片规格参考：单集 60–120 秒 · H.264 MP4 ≥ 8Mbps / 24–30fps。',
                  ]
                : [
                    '提示词确认无误后发给本地助手生成视频，或直接导入已生成好的视频片段。',
                  ]
            }
          />
        </div>

        {!viewerMode && (
          <div className="flex items-center gap-2 shrink-0">
            {stepId === 'S8' && s7Videos.length > 0 && (
              <button
                type="button"
                disabled={importingS7}
                onClick={handleImportFromS7}
                className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded-md border border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/20 disabled:opacity-50 text-xs font-medium text-amber-300 whitespace-nowrap transition-colors"
              >
                {importingS7 ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FolderInput className="w-3.5 h-3.5" />}
                从 S7 汇入片段 ({s7Videos.length})
              </button>
            )}
            <label className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs font-medium text-zinc-200 cursor-pointer whitespace-nowrap">
              <Upload className="w-3.5 h-3.5" />
              导入视频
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
          </div>
        )}
      </div>

      {!viewerMode && stepId === 'S7' && onRequestGen && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <input
              value={promptNote}
              onChange={(e) => setPromptNote(e.target.value)}
              placeholder="写明要生成的分组编号（例：第 1 组提示词已确认，请按参考图生成 11 秒视频）"
              className={`flex-1 min-w-[200px] h-10 rounded-md px-3.5 text-sm ${SPOTLIGHT_INPUT_CLASS}`}
            />
            <button
              disabled={!promptNote.trim()}
              title={!promptNote.trim() ? '请先在左侧写明要生成的分组与要求' : '发送生视频任务给本地助手'}
              onClick={() => {
                if (promptNote.trim()) {
                  onRequestGen(promptNote.trim());
                  setPromptNote('');
                }
              }}
              className="h-10 px-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-400 disabled:cursor-not-allowed text-zinc-950 text-xs font-semibold whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              交给本地助手生成视频
            </button>
          </div>
          {agentStatus === 'idle' && onOpenMcpGuide && (
            <div className="flex justify-end text-[11px] select-none">
              <button
                type="button"
                onClick={onOpenMcpGuide}
                className="text-amber-400 hover:text-amber-300 underline underline-offset-2 whitespace-nowrap shrink-0"
              >
                本地助手未连接 · 点此接入我的电脑 →
              </button>
            </div>
          )}
        </div>
      )}

      {videos.length === 0 ? (
        stepId === 'S8' ? (
          <div className="py-12 px-6 text-center rounded-xl spotlight-card space-y-4 select-none">
            <Film className="w-8 h-8 mx-auto text-zinc-500" />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-zinc-100">还没有上传最终成片</p>
              <p className="text-xs text-zinc-400 max-w-md mx-auto leading-relaxed">
                {s7Videos.length > 0
                  ? `检测到 S7 已有 ${s7Videos.length} 段已生成视频片段，可直接一键汇入成片区，或导入剪辑完成后的最终成片。`
                  : 'S7 暂无已生成视频片段，请先去 S7 生成视频片段，或直接上传本地剪辑好的成片。'}
              </p>
            </div>

            {!viewerMode && (
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                {s7Videos.length > 0 ? (
                  <button
                    type="button"
                    disabled={importingS7}
                    onClick={handleImportFromS7}
                    className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-zinc-950 text-xs font-semibold transition-colors"
                  >
                    {importingS7 ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FolderInput className="w-3.5 h-3.5" />}
                    从 S7 已生成片段自动汇入（{s7Videos.length} 段）
                  </button>
                ) : (
                  <>
                    {onJumpStep && (
                      <button
                        type="button"
                        onClick={() => onJumpStep('S7')}
                        className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold transition-colors"
                      >
                        先去 S7 生成视频片段
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={importingS7}
                      onClick={handleImportFromS7}
                      className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-[#141620] hover:bg-zinc-800 text-xs text-zinc-300 transition-colors"
                    >
                      {importingS7 ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FolderInput className="w-3.5 h-3.5" />}
                      从 S7 已生成片段自动汇入
                    </button>
                  </>
                )}
              </div>
            )}

            <div className="pt-3 border-t border-zinc-700/50 text-[11px] font-mono text-zinc-400">
              成片规格参考：单集 60–120 秒 · {aspectLabel || '9:16 竖屏'} · H.264 MP4 ≥ 8Mbps / 24–30fps
            </div>
          </div>
        ) : (
          <div className="py-16 px-6 text-center rounded-lg border border-dashed border-zinc-800 bg-[#111114]/60 space-y-2 select-none">
            <Film className="w-7 h-7 mx-auto text-zinc-600" />
            <p className="text-sm text-zinc-300">还没有视频片段</p>
            <p className="text-xs text-zinc-500">点击右上角「导入视频」上传 .mp4 / .mov / .webm 文件即可在线播放。</p>
          </div>
        )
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
                <div className="px-4 py-3 flex items-center justify-between gap-2 text-xs border-t border-zinc-800/80 select-none">
                  <div className="min-w-0">
                    <div className="font-mono text-zinc-200 truncate">{v.name}</div>
                    {(meta?.entityName || meta?.note) && (
                      <div className="text-[11px] text-zinc-400 truncate mt-0.5">
                        {meta.entityName ? `归属 ${meta.entityName}` : ''}
                        {meta.entityName && meta.note ? ' · ' : ''}
                        {meta.note || ''}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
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
                    <span className="font-mono text-zinc-500 tabular-nums">
                      {(v.size / (1024 * 1024)).toFixed(1)} MB
                    </span>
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
