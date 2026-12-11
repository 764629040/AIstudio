/**
 * 局部 AI 导演 · 修改边界后端校验（阶段三批 2 · P0）。
 *
 * 为什么必须有这一层：
 * 大模型在提示词里「承诺不越权」不等于不会越权（第三阶段批 1 的 T02 就是人物保住了、
 * 但把三镜结构的静态帧合并成一帧，还删了眨眼与瞳孔光点）。因此提案生成后必须在后端
 * 用原始数据复核一遍，越权提案不得直接应用。
 *
 * 检查口径：
 * - 确定性检查（可复现、可离线测试）：镜头分段结构、时间点、对白完整性、受保护要素残留、
 *   未授权维度被删除、末段截断。
 * - 语义一致性不在本文件判断，交给 consistency 技能（避免用字符串包含关系冒充语义判断）。
 *
 * 本文件只读：不写作品、不改提案、不产生快照。
 */

import type { PromptTarget } from './skills/shot-revision.skill.ts';
import type { BoundaryCategory, BoundaryItem, ShotIntentBoundary } from './shot-intent.ts';

export type BoundaryViolationCode =
  | 'SHOT_STRUCTURE_COLLAPSED'
  | 'SHOT_TIMING_CHANGED'
  | 'DIALOGUE_LOST'
  | 'PRESERVED_ELEMENT_LOST'
  | 'UNAUTHORIZED_FIELD_CHANGE'
  | 'CONTENT_TRUNCATED';

export type BoundaryLevel = 'FAIL' | 'NEEDS_REVIEW';

export interface BoundaryViolation {
  code: BoundaryViolationCode;
  level: BoundaryLevel;
  field: PromptTarget;
  category: BoundaryCategory;
  /** 原始描述片段。 */
  before: string;
  /** 修改后描述片段（被删除时为空）。 */
  after: string;
  reason: string;
  suggestion: string;
}

export interface BoundaryStats {
  segmentsBefore: number;
  segmentsAfter: number;
  timeRangesBefore: number;
  timeRangesAfter: number;
  charsBefore: number;
  charsAfter: number;
  dialogueSentences: number;
  dialogueKept: number;
}

export interface BoundaryReport {
  status: 'OK' | 'NEEDS_REVIEW' | 'FAIL';
  target: PromptTarget;
  checkedAt: string;
  mustChange: BoundaryItem[];
  mustPreserve: BoundaryItem[];
  notAuthorized: BoundaryItem[];
  violations: BoundaryViolation[];
  stats: BoundaryStats;
  /** 给人看的一句话结论。 */
  summary: string;
}

const SEGMENT_RE = /(?:第[一二三四五六七八九十百]+镜|镜头\s*\d+|第\s*\d+\s*镜)/g;
const TIME_RANGE_RE = /(\d+(?:\.\d+)?)\s*[-–—~至]\s*(\d+(?:\.\d+)?)\s*秒/g;

/** 受保护维度的锚点词：用于判断「原本写明的要素是否被抹掉」，不用于判断语义冲突。 */
const PROTECT_TOKENS: Partial<Record<BoundaryCategory, string[]>> = {
  identity: ['短发', '长发', '马尾', '卷发', '寸头', '青年', '男子', '女性', '少年', '女孩', '中年', '老年', '东亚', '岁'],
  costume: ['夹克', '风衣', '毛衣', 'T恤', '衬衫', '西装', '工装', '针织', '制服', '外套', '卫衣', '双肩包', '背包', '裙'],
  blocking: ['画面中央', '画面左侧', '画面右侧', '前景', '偏左', '偏右', '中央偏', '北侧', '南侧'],
  expression: ['眨眼', '瞳孔', '下颌', '嘴角', '眉眼', '眉心', '表情', '呼吸', '肩线', '指尖', '眼神'],
  action: ['挣脱', '攥', '松手', '迈步', '转身', '推门', '抬手', '低头', '抬头', '抽离', '抽手', '走近'],
};

function countMatches(text: string, re: RegExp): number {
  const m = String(text || '').match(re);
  return m ? m.length : 0;
}

function normalize(text: string): string {
  return String(text || '').replace(/\s+/g, '');
}

/** 从镜头对白字段拆出需要逐字保留的句子。 */
export function extractDialogueSentences(dialogue: string): string[] {
  const raw = String(dialogue || '')
    .replace(/【[^】]*】/g, '')
    .replace(/[「」“”"']/g, '')
    .trim();
  if (!raw) return [];
  return raw
    .split(/[。！？!?\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 5);
}

function tokenPresent(text: string, token: string): boolean {
  return normalize(text).includes(normalize(token));
}

function snippet(text: string, token: string): string {
  const idx = normalize(text).indexOf(normalize(token));
  if (idx < 0) return '';
  const src = normalize(text);
  return src.slice(Math.max(0, idx - 8), Math.min(src.length, idx + token.length + 8));
}

export interface ValidateBoundaryInput {
  shot: Record<string, unknown>;
  target: PromptTarget;
  originalText: string;
  revisedText: string;
  boundary: ShotIntentBoundary;
}

/**
 * 校验修订文本是否越过用户授权边界。
 * 只要出现 FAIL 或 NEEDS_REVIEW，提案就不得直接应用（由应用层硬拦截）。
 */
export function validateRevisionBoundary(input: ValidateBoundaryInput): BoundaryReport {
  const { shot, target, originalText, revisedText, boundary } = input;
  const before = String(originalText || '');
  const after = String(revisedText || '');
  const violations: BoundaryViolation[] = [];

  const segmentsBefore = countMatches(before, SEGMENT_RE);
  const segmentsAfter = countMatches(after, SEGMENT_RE);
  const timeRangesBefore = countMatches(before, TIME_RANGE_RE);
  const timeRangesAfter = countMatches(after, TIME_RANGE_RE);

  // 1) 镜头结构：原有多镜结构不得被合并成单帧/单段
  if (boundary.structureLocked && segmentsBefore >= 2 && segmentsAfter < segmentsBefore) {
    violations.push({
      code: 'SHOT_STRUCTURE_COLLAPSED',
      level: 'FAIL',
      field: target,
      category: 'structure',
      before: `原文本包含 ${segmentsBefore} 个镜头分段`,
      after: `修改后只剩 ${segmentsAfter} 个镜头分段`,
      reason: '用户只授权修改指定内容，未授权改变镜头数量与分段结构',
      suggestion: '保留原有分段数量与顺序，只在被授权的分段内改写；若确实需要合并，请先单独提出并等待确认',
    });
  }

  // 2) 时间点：分段时间码数量不应减少
  if (boundary.structureLocked && timeRangesBefore >= 2 && timeRangesAfter < timeRangesBefore) {
    violations.push({
      code: 'SHOT_TIMING_CHANGED',
      level: 'NEEDS_REVIEW',
      field: target,
      category: 'structure',
      before: `原有 ${timeRangesBefore} 段时间码`,
      after: `修改后 ${timeRangesAfter} 段时间码`,
      reason: '时间点数量减少会改变镜头内部时间关系',
      suggestion: '保持原有时间点数量与起止值，仅改写对应段落的描述',
    });
  }

  // 3) 对白：只校验「原文确实承载」的对白句子。
  //    静态首帧提示词常常不含台词，若一刀切要求出现全部台词，会把合法修订误判成删句。
  const allDialogueSentences = extractDialogueSentences(String(shot.dialogue ?? ''));
  const dialoguesInField = allDialogueSentences.filter((s) => normalize(before).includes(normalize(s)));
  let dialogueKept = 0;
  for (const sentence of dialoguesInField) {
    if (normalize(after).includes(normalize(sentence))) dialogueKept += 1;
    else {
      violations.push({
        code: 'DIALOGUE_LOST',
        level: 'FAIL',
        field: target,
        category: 'dialogue',
        before: sentence,
        after: '',
        reason: '原对白在修改后文本中缺失，属于删句或改写',
        suggestion: '把原句完整写回目标提示词，并保留原有的说话人/字幕说明',
      });
    }
  }

  // 4) 受保护要素残留（用户要求保留 or 未授权改动）：原本写明的锚点不得被抹掉
  const protectedCats = new Set<BoundaryCategory>([
    ...boundary.mustPreserve.map((i) => i.category),
    ...boundary.notAuthorized.map((i) => i.category),
  ]);
  for (const [cat, tokens] of Object.entries(PROTECT_TOKENS) as Array<[BoundaryCategory, string[]]>) {
    if (!protectedCats.has(cat)) continue;
    const beforeTokens = tokens.filter((t) => tokenPresent(before, t));
    const lost = beforeTokens.filter((t) => !tokenPresent(after, t));
    if (lost.length === 0) continue;
    const isPreserve = boundary.mustPreserve.some((i) => i.category === cat);
    violations.push({
      code: isPreserve ? 'PRESERVED_ELEMENT_LOST' : 'UNAUTHORIZED_FIELD_CHANGE',
      level: 'NEEDS_REVIEW',
      field: target,
      category: cat,
      before: lost.map((t) => snippet(before, t) || t).join(' / '),
      after: '',
      reason: isPreserve
        ? `用户要求保留「${cat}」相关要素，但修改后文本中已缺失：${lost.join('、')}`
        : `用户未授权修改「${cat}」，但修改后文本删除了原有描述：${lost.join('、')}`,
      suggestion: isPreserve
        ? `把 ${lost.join('、')} 对应的原始描述原样写回，不要以「优化」为由改写`
        : `恢复 ${lost.join('、')} 的原始描述；若确需删除，请单独提出并等待确认`,
    });
  }

  // 5) 截断：末段以省略号收尾或缺少原有段落标题
  const ellipsisTail = /(…|\.\.\.)\s*$/.test(after.trim());
  const sectionLost = ['【画面提示词】', '【台词/声音】'].filter(
    (s) => before.includes(s) && !after.includes(s),
  );
  if (ellipsisTail || sectionLost.length > 0) {
    violations.push({
      code: 'CONTENT_TRUNCATED',
      level: 'FAIL',
      field: target,
      category: 'other',
      before: sectionLost.length ? `原有段落：${sectionLost.join('、')}` : '原文完整结尾',
      after: ellipsisTail ? '修改后以省略号收尾' : `缺少段落：${sectionLost.join('、')}`,
      reason: '提示词必须可直接使用，缺段或用省略号代替内容会导致生成失败',
      suggestion: '补全完整文本，保留原有段落标题结构，不得用省略号省略内容',
    });
  }

  const status: BoundaryReport['status'] =
    violations.some((v) => v.level === 'FAIL')
      ? 'FAIL'
      : violations.length > 0
        ? 'NEEDS_REVIEW'
        : 'OK';

  const summary =
    status === 'OK'
      ? '未发现越权修改：目标范围与保留项均符合用户授权。'
      : `发现 ${violations.length} 处越权或越界风险${status === 'FAIL' ? '（不可直接应用）' : '（需人工判断，暂不可应用）'}。`;

  return {
    status,
    target,
    checkedAt: new Date().toISOString(),
    mustChange: boundary.mustChange,
    mustPreserve: boundary.mustPreserve,
    notAuthorized: boundary.notAuthorized,
    violations,
    stats: {
      segmentsBefore,
      segmentsAfter,
      timeRangesBefore,
      timeRangesAfter,
      charsBefore: before.length,
      charsAfter: after.length,
      dialogueSentences: dialoguesInField.length,
      dialogueKept,
    },
    summary,
  };
}
