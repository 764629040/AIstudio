/**
 * 局部 AI 导演 · 结构化意图边界（阶段三批 2 · P0）。
 *
 * 目标：把用户一句自然语言拆成三类可校验的边界，交给后续 AI 修改与后端校验共用：
 *  - mustChange：用户明确要求改变的内容（本次唯一允许变化的范围）。
 *  - mustPreserve：用户明确要求保持不变的内容，以及人物身份/服装/站位等默认锁定项。
 *  - notAuthorized：用户没提、也不应顺手改的内容（默认保持不变）。
 *
 * 纪律：
 * - 本层是确定性解析（规则 + 目标字段语义默认），不额外调用大模型，也不写入任何作品数据；
 * - 只产出「边界声明」，不产出提示词；真正的改写仍由 shot-prompt-revision 技能完成；
 * - 解析结果进入审计与提案记录，供后端校验与人工查看，不能只停留在提示词里。
 */

import type { PromptTarget } from './skills/shot-revision.skill.ts';

/** 可识别的修改维度。 */
export type BoundaryCategory =
  | 'background'
  | 'weather'
  | 'lighting'
  | 'expression'
  | 'emotion'
  | 'action'
  | 'camera'
  | 'dialogue'
  | 'costume'
  | 'identity'
  | 'blocking'
  | 'structure'
  | 'other';

export interface BoundaryItem {
  /** 涉及字段（本次一律是目标提示词，跨字段由一致性检查负责）。 */
  field: PromptTarget | 'shot';
  category: BoundaryCategory;
  /** 面向用户的人话描述。 */
  description: string;
  /** 判定依据（用户原话片段或默认规则说明）。 */
  evidence: string;
}

export interface ShotIntentBoundary {
  target: PromptTarget;
  mustChange: BoundaryItem[];
  mustPreserve: BoundaryItem[];
  notAuthorized: BoundaryItem[];
  /** 允许写入的字段（唯一）。 */
  writableFields: PromptTarget[];
  /** 本轮禁止写入的字段。 */
  lockedFields: PromptTarget[];
  /** 镜头数量/分段结构是否锁定。 */
  structureLocked: boolean;
  /** 对白是否锁定（逐字保留）。 */
  dialogueLocked: boolean;
  /** 原始用户输入。 */
  requestText: string;
}

const CATEGORY_LABEL: Record<BoundaryCategory, string> = {
  background: '背景环境',
  weather: '天气与空气状态',
  lighting: '光线与色彩',
  expression: '人物表情',
  emotion: '人物情绪',
  action: '人物动作',
  camera: '镜头运动与构图',
  dialogue: '对白/台词',
  costume: '服装与随身物',
  identity: '人物身份与外貌',
  blocking: '人物站位',
  structure: '镜头数量与结构',
  other: '其他画面元素',
};

interface CategoryRule {
  category: BoundaryCategory;
  pattern: RegExp;
}

/** 维度识别词表：只用于「归类用户提到的内容」，不用于判断改写是否正确。 */
const CATEGORY_RULES: CategoryRule[] = [
  { category: 'structure', pattern: /镜头数|镜头结构|多镜|单镜|合并|拆分|删镜|分段|镜头数量/ },
  { category: 'dialogue', pattern: /对白|台词|字幕|独白|旁白/ },
  { category: 'identity', pattern: /人物|长相|面容|脸|发型|身份|年龄|外貌|体态/ },
  { category: 'costume', pattern: /服装|衣服|外套|夹克|风衣|毛衣|T恤|衬衫|西装|工装|针织|背包|随身/ },
  { category: 'blocking', pattern: /站位|位置|画面左|画面右|前景|偏左|偏右/ },
  { category: 'expression', pattern: /表情|神态|眼神|瞳孔|眉眼|嘴角|法令纹/ },
  { category: 'emotion', pattern: /情绪|心情|心理|释怀|压抑|愤怒|紧张|悲伤|开心|委屈/ },
  { category: 'action', pattern: /动作|走位|手势|转身|迈步|松手|挣脱|抬手|推门|低头|抬头/ },
  { category: 'camera', pattern: /镜头运动|运镜|推拉|摇|机位|构图|景别|特写|中景|全景/ },
  { category: 'lighting', pattern: /光线|光|灯|色温|逆光|暖|冷色|夕阳|晨光/ },
  { category: 'weather', pattern: /天气|下雨|雨|雪|雾|阴天|晴|水汽|潮湿/ },
  { category: 'background', pattern: /背景|环境|场景|街|巷|室内|窗外|天台|站台|天空|地面|墙面/ },
];

const PRESERVE_VERB = /(不要变|不变|不能变|别改|不要改|别动|不要动|不能动|保留|保持|原样|维持|不变动|都不要)/;
const CHANGE_VERB = /(只改|只修改|只动|仅改|只要改|换成|改成|改为|替换|变成|调整成|转成)/;
const STRUCTURE_CHANGE_HINT = /(合并|拆成|拆分为|删掉?镜头|减少镜头|加一个镜头|改成单镜|单镜头呈现|压缩成一段)/;
const DIALOGUE_CHANGE_HINT = /(改台词|换台词|改对白|删掉?这句|缩短台词|重写独白|替换台词)/;

/**
 * 按标点把用户原话切成小句。
 * 注意不按「、」切：中文枚举（如「人物、表情、动作、服装全部保持不变」）的保留动词
 * 往往只出现在枚举末尾，拆开会让前半段失去约束语义。
 */
function splitClauses(text: string): string[] {
  return text
    .split(/[，。；;！？!?\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function categoriesIn(clause: string): BoundaryCategory[] {
  const out: BoundaryCategory[] = [];
  for (const rule of CATEGORY_RULES) {
    if (rule.pattern.test(clause) && !out.includes(rule.category)) out.push(rule.category);
  }
  return out;
}

function pushItem(list: BoundaryItem[], target: PromptTarget, category: BoundaryCategory, evidence: string): void {
  const exists = list.find((i) => i.category === category);
  if (exists) {
    if (!exists.evidence.includes(evidence)) exists.evidence = `${exists.evidence}；${evidence}`;
    return;
  }
  list.push({
    field: target,
    category,
    description: CATEGORY_LABEL[category],
    evidence,
  });
}

/** static 目标默认锁定的维度：静态帧不承载动作过程与表情变化，也不应改人物外观。 */
const STATIC_LOCKED: BoundaryCategory[] = [
  'action',
  'expression',
  'emotion',
  'dialogue',
  'camera',
  'structure',
  'identity',
  'costume',
  'blocking',
];

export interface BuildBoundaryInput {
  requestText: string;
  target: PromptTarget;
  /** 当前镜头（用于识别是否存在多镜头结构、是否有对白）。 */
  shot: Record<string, unknown>;
}

/**
 * 构造意图边界。
 * 解析顺序：显式「只改 X」→ mustChange；显式「X 不变/保留」→ mustPreserve；
 * 其余被提到的维度 → notAuthorized；再叠加目标字段语义默认锁定项。
 */
export function buildShotIntentBoundary(input: BuildBoundaryInput): ShotIntentBoundary {
  const requestText = String(input.requestText || '');
  const target: PromptTarget = input.target === 'static' ? 'static' : 'dynamic';

  const mustChange: BoundaryItem[] = [];
  const mustPreserve: BoundaryItem[] = [];
  const mentioned: BoundaryCategory[] = [];

  // 逐个「短句」判定：带「改」动词 → mustChange；带「保留/不变」动词 → mustPreserve。
  // 枚举式保留（人物、表情、动作、服装全部保持不变）因为不按「、」切分，能整体命中保留动词。
  for (const clause of splitClauses(requestText.replace(/[。！？!?\n；;]+/g, '，'))) {
    const cats = categoriesIn(clause);
    for (const c of cats) if (!mentioned.includes(c)) mentioned.push(c);

    if (CHANGE_VERB.test(clause)) {
      for (const c of cats) pushItem(mustChange, target, c, clause);
      continue;
    }
    if (PRESERVE_VERB.test(clause)) {
      if (cats.length === 0) pushItem(mustPreserve, target, 'other', clause);
      for (const c of cats) pushItem(mustPreserve, target, c, clause);
    }
  }

  // 目标字段语义默认：static 不承载动态内容；dynamic 不承载静态外观重写。
  const notAuthorized: BoundaryItem[] = [];
  const defaults: BoundaryCategory[] = target === 'static' ? STATIC_LOCKED : ['identity', 'costume'];

  for (const c of defaults) {
    if (mustChange.some((i) => i.category === c)) continue;
    if (mustPreserve.some((i) => i.category === c)) continue;
    notAuthorized.push({
      field: target,
      category: c,
      description: CATEGORY_LABEL[c],
      evidence: target === 'static' ? '静态首帧默认不写动作/表情/镜头运动' : '动态改写默认不重设人物外观',
    });
  }

  // 用户在「只改」语境之外提到的维度，一律视为未授权修改（默认保持不变）。
  for (const c of mentioned) {
    if (mustChange.some((i) => i.category === c)) continue;
    if (mustPreserve.some((i) => i.category === c)) continue;
    if (notAuthorized.some((i) => i.category === c)) continue;
    notAuthorized.push({
      field: target,
      category: c,
      description: CATEGORY_LABEL[c],
      evidence: '用户未要求修改该维度',
    });
  }

  // 兜底：任何一次修改都必须锁住镜头数量与结构，除非用户明确要求改结构。
  const structureLocked = !STRUCTURE_CHANGE_HINT.test(requestText);
  const dialogueLocked = !DIALOGUE_CHANGE_HINT.test(requestText);
  const hasDialogue = Boolean(String(input.shot.dialogue || '').trim());

  if (structureLocked) pushItem(mustPreserve, target, 'structure', '镜头数量与分段结构默认锁定');
  if (dialogueLocked && hasDialogue) pushItem(mustPreserve, target, 'dialogue', '原对白默认逐字保留');

  return {
    target,
    mustChange,
    mustPreserve,
    notAuthorized,
    writableFields: [target],
    lockedFields: [target === 'static' ? 'dynamic' : 'static'],
    structureLocked,
    dialogueLocked,
    requestText,
  };
}

/** 供审计/提案记录使用的一句话摘要。 */
export function summarizeBoundary(b: ShotIntentBoundary): string {
  const fmt = (l: BoundaryItem[]) => (l.length ? l.map((i) => i.description).join('、') : '无');
  return `改：${fmt(b.mustChange)}｜保：${fmt(b.mustPreserve)}｜未授权：${fmt(b.notAuthorized)}`;
}
