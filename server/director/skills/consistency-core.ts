/**
 * 局部 AI 导演 · 跨字段一致性语义判断内核（阶段三批 2）。
 *
 * 用途：
 * - 修改后复核（shot-crossfield-check）：本次改了动态，同一镜头静态首帧/画面描述是否因此变得不合理；
 * - 独立检查（shot-consistency-check）：用户只说「检查」，不生成新提示词。
 *
 * 纪律（对应产品原则）：
 * - 冲突判定必须来自语义理解（整句、人物关系、动作主体、剧情上下文），不得用关键词包含关系代替；
 * - 本内核只产出「报告」，不产出可用提示词，也不写任何作品数据；
 * - 只读当前镜头与其邻镜，不跨作品读取剧情。
 */

import { callStudioTextAI } from '../../ai-channel.ts';
import { parseLooseJson } from './robust-json.ts';

export type ConsistencyLevel = 'CONFLICT' | 'POTENTIAL_CONFLICT' | 'CONSISTENT' | 'INSUFFICIENT_EVIDENCE';

export interface ConsistencyFinding {
  level: Exclude<ConsistencyLevel, 'CONSISTENT'> | 'CONSISTENT';
  /** 问题归类，便于界面展示：动作状态/人物外观/情绪/时间/对白/空间关系/结构。 */
  category: string;
  /** 涉及字段：imagePrompt / videoPrompt / copyReadyPrompt / sceneDescription / dialogue / continuity */
  fields: string[];
  /** 原描述（逐字引用）。 */
  before: string;
  /** 冲突描述（逐字引用）。 */
  after: string;
  reason: string;
  /** 影响范围：是否影响实际生成、影响哪个环节。 */
  scope: string;
  suggestion: string;
  needsHuman: boolean;
}

export interface ConsistencySuggestion {
  /** 建议修正的字段（另一类提示词）。 */
  target: 'static' | 'dynamic';
  /** 建议的完整替换文本。 */
  suggestedText: string;
  reason: string;
}

export interface ConsistencyReport {
  overall: ConsistencyLevel;
  findings: ConsistencyFinding[];
  checkedFields: string[];
  /** 一句话结论。 */
  summary: string;
  suggestion?: ConsistencySuggestion;
  /** 是否为「未发现问题」的干净结果。 */
  clean: boolean;
}

export interface CheckPromptInput {
  mode: 'post_revision' | 'check_only';
  target: 'static' | 'dynamic';
  shot: Record<string, unknown>;
  neighbors: Record<string, unknown>[];
  workContext: Record<string, unknown>;
  /** 修改模式：本次修改后的目标文本。 */
  revisedText?: string;
  /** 修改模式：本次修改前的目标文本。 */
  originalText?: string;
  /** 用户原话（检查模式可能是「检查一下…」，修改模式是修改要求）。 */
  requestText?: string;
}

const SYSTEM_INSTRUCTION = `你是剪辑与生成提示词的一致性审看导演。你的任务是判断同一个镜头里不同提示词之间是否存在语义冲突，而不是重写提示词。

【判断纪律】
1. 必须读完整句、人物关系、动作主体与剧情上下文，禁止用关键词包含关系下结论。
   例如「挣脱」与「松手」可能冲突（同一只手不可能既被猛拉又被轻放），也可能不冲突（先挣脱再松手的分段动作）。
2. 只报告真实存在的问题；没有问题就返回 CONSISTENT，不要为了填满结果编造问题。
3. 每条问题必须逐字引用两边的原始描述，不能概括、不能改写。
4. 允许提出修复建议，但不得输出「已修改好的提示词」之外的任何行动；你没有修改权限。
5. 证据不足（例如字段为空、描述过于笼统无法判断）时用 INSUFFICIENT_EVIDENCE，不要猜。
6. 只输出纯 JSON，不要 markdown 代码围栏。
7. 修改后复核模式（模式标注为「修改后复核」）下，你必须逐个回答：另一类提示词里是否仍留着本次已被改掉的旧动作/旧状态。
   只要存在旧状态残留（例如动态已改成「缓慢松手」，静态还写着「用力挣脱」），overall 就不能是 CONSISTENT，
   应在 findings 里写清两边原文，并给出 suggestedFix 指向另一字段的完整替换文本。

【检查项】
- 静态首帧与动态正文/交付词之间的动作状态是否一致（起始状态与结束状态）；
- 人物姿态、表情、情绪描述是否互相打架；
- 场景、人物位置与动态行为是否矛盾（例如静态写着「站在台阶上」，动态写「从车里下来」）；
- 对白出现的时间点与动作是否冲突（例如边说话边做需要闭嘴的动作）；
- 本次修改是否让另一类字段变成旧状态残留。

输出 JSON：
{
  "overall": "CONFLICT | POTENTIAL_CONFLICT | CONSISTENT | INSUFFICIENT_EVIDENCE",
  "findings": [
    {
      "level": "CONFLICT | POTENTIAL_CONFLICT | INSUFFICIENT_EVIDENCE",
      "category": "动作状态 | 人物外观 | 情绪 | 时间关系 | 对白 | 空间关系 | 结构",
      "fields": ["imagePrompt", "copyReadyPrompt"],
      "before": "逐字引用字段A的原文",
      "after": "逐字引用字段B的原文",
      "reason": "为什么冲突（要讲清动作/人物/因果）",
      "scope": "是否影响实际生成，影响哪个环节",
      "suggestion": "具体怎么改，改哪一边",
      "needsHuman": true
    }
  ],
  "summary": "一句话结论；无问题时写「本次检查未发现明显问题。」",
  "suggestedFix": {
    "target": "static | dynamic",
    "suggestedText": "建议替换成完整的字段全文（仅在确实需要修改另一字段时提供，否则省略）",
    "reason": "为什么建议这样改"
  }
}`;

function fieldBlock(label: string, text: unknown): string {
  const v = String(text ?? '').trim();
  return `【${label}】\n${v || '（空）'}`;
}

export function buildConsistencyPrompt(input: CheckPromptInput): string {
  const shot = input.shot;
  const neighbors = (input.neighbors ?? [])
    .map(
      (n, i) =>
        `邻镜${i + 1}：画面描述=${String(n.sceneDescription ?? '')}｜静态=${String(n.imagePrompt ?? '')}｜动态=${String(
          n.copyReadyPrompt || n.videoPrompt || '',
        )}`,
    )
    .join('\n');

  const post = input.mode === 'post_revision';
  const revised = String(input.revisedText ?? '').trim();
  // 修改后复核：目标字段必须以「修改后全文」出现，否则模型会拿旧文本互相比对，得出「一致」的假结论。
  const staticBlock =
    post && input.target === 'static'
      ? fieldBlock('静态首帧提示词 imagePrompt（本次修改后，以此为准）', revised)
      : fieldBlock('静态首帧提示词 imagePrompt（未修改，保持原文）', shot.imagePrompt);
  const dynamicBlock =
    post && input.target === 'dynamic'
      ? fieldBlock('完整动态提示词 copyReadyPrompt / videoPrompt（本次修改后，以此为准）', revised)
      : fieldBlock('完整动态提示词 copyReadyPrompt / videoPrompt（未修改，保持原文）', shot.copyReadyPrompt || shot.videoPrompt);

  const work = input.workContext;
  return `【作品上下文】
标题：${String(work.title ?? '')}
故事设定：${String(work.corePremise ?? '')}
人物：${String(work.protagonistAndCast ?? '')}
背景：${String(work.settingBackground ?? '')}
风格：${String(work.visualStyle ?? '')}

【当前镜头 ${String(shot.clipId ?? shot.shotId ?? '')}】
${fieldBlock('画面描述', shot.sceneDescription)}
${fieldBlock('人物与场景要求', shot.characterAndSceneReq ?? shot.cameraAndLight)}
${fieldBlock('台词', shot.dialogue || '无台词')}
${fieldBlock('前后衔接', shot.continuityNote)}
${staticBlock}
${dynamicBlock}

【相邻镜头】
${neighbors || '无'}

【本次任务】
模式：${post ? '修改后复核' : '只检查'}
用户原话：${String(input.requestText ?? '')}
本次修改目标字段：${input.target === 'static' ? '静态首帧 imagePrompt' : '动态提示词 copyReadyPrompt / videoPrompt'}
${post ? fieldBlock('本次修改前的目标字段原文（仅供对比，已不再生效）', input.originalText) : ''}
${post ? '请以标注「本次修改后，以此为准」的字段为准，判断它是否与另一类提示词、画面描述、台词时间关系发生冲突；不要把修改前的旧文本当成现状。' : '请直接判断当前各字段之间是否一致，不要提出改写后的完整文本以外的行动。'}

按系统纪律输出 JSON。`;
}

/** 把 AI 返回文本解析成结构化报告；解析失败返回 null，由调用方判定失败。 */
export function parseConsistencyReport(text: string): ConsistencyReport | null {
  const parsed = parseLooseJson<Record<string, unknown>>(text);
  if (!parsed) return null;
  const rawFindings = Array.isArray(parsed.findings) ? parsed.findings : [];
  const findings: ConsistencyFinding[] = rawFindings
    .map((f) => {
      const o = f as Record<string, unknown>;
      const level = String(o.level ?? '').toUpperCase();
      if (!['CONFLICT', 'POTENTIAL_CONFLICT', 'INSUFFICIENT_EVIDENCE', 'CONSISTENT'].includes(level)) return null;
      return {
        level: level as ConsistencyFinding['level'],
        category: String(o.category ?? '未归类'),
        fields: Array.isArray(o.fields) ? o.fields.map(String) : [],
        before: String(o.before ?? ''),
        after: String(o.after ?? ''),
        reason: String(o.reason ?? ''),
        scope: String(o.scope ?? ''),
        suggestion: String(o.suggestion ?? ''),
        needsHuman: o.needsHuman === true,
      } as ConsistencyFinding;
    })
    .filter((f): f is ConsistencyFinding => Boolean(f));

  const overallRaw = String(parsed.overall ?? '').toUpperCase();
  const overall: ConsistencyLevel = ['CONFLICT', 'POTENTIAL_CONFLICT', 'CONSISTENT', 'INSUFFICIENT_EVIDENCE'].includes(
    overallRaw,
  )
    ? (overallRaw as ConsistencyLevel)
    : findings.some((f) => f.level === 'CONFLICT')
      ? 'CONFLICT'
      : findings.some((f) => f.level === 'POTENTIAL_CONFLICT')
        ? 'POTENTIAL_CONFLICT'
        : 'CONSISTENT';

  let suggestion: ConsistencySuggestion | undefined;
  const fix = parsed.suggestedFix as Record<string, unknown> | undefined;
  if (fix && typeof fix.suggestedText === 'string' && fix.suggestedText.trim().length > 20) {
    suggestion = {
      target: fix.target === 'dynamic' ? 'dynamic' : 'static',
      suggestedText: fix.suggestedText.trim(),
      reason: String(fix.reason ?? ''),
    };
  }

  return {
    overall,
    findings,
    checkedFields: Array.isArray(parsed.checkedFields) ? parsed.checkedFields.map(String) : [],
    summary: String(parsed.summary ?? '').trim(),
    suggestion,
    clean: overall === 'CONSISTENT' && findings.length === 0,
  };
}

/** 统一调用真实 AI 通道做语义判断；失败抛出，由技能层转成 INSUFFICIENT_EVIDENCE。 */
export async function runConsistencyAI(activeRoot: string, input: CheckPromptInput): Promise<ConsistencyReport> {
  const res = await callStudioTextAI({
    activeRoot,
    systemInstruction: SYSTEM_INSTRUCTION,
    prompt: buildConsistencyPrompt(input),
    jsonMode: true,
  });
  const report = parseConsistencyReport(res.text);
  if (!report) {
    throw new Error(`一致性检查返回内容不是可解析的报告（长度 ${res.text.length} 字符）`);
  }
  return report;
}
