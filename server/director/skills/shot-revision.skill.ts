/**
 * 局部 AI 导演 · 单镜头提示词修订技能（阶段三批 1）。
 *
 * 定位：统一 AI 导演在「单镜头提示词编辑」场景下的可执行技能。
 * - 只处理当前镜头、当前一类提示词（静态首帧 / 完整动态）。
 * - 依据作品上下文、邻镜信息与用户修改意图，产出修改方案（不落盘）。
 * - 通道不可用时返回 INSUFFICIENT_EVIDENCE，绝不伪造 AI 修改结果。
 *
 * 纪律：
 * - 不重写其他镜头；不修改用户要求保留的要素。
 * - 关联影响只做提示，不越权改其他内容。
 * - 本技能不直接写持久化；方案经前端人工确认后，由既有版本机制落盘。
 */

import { callStudioTextAI } from '../../ai-channel.ts';
import { parseLooseJson } from './robust-json.ts';
import type {
  SkillExecutionContext,
  SkillManifest,
  SkillResult,
} from '../skill-types.ts';

export const SHOT_REVISION_SKILL_ID = 'executable:shot-prompt-revision';

export type PromptTarget = 'static' | 'dynamic';

export interface ShotRevisionProposal {
  revisedPrompt: string;
  preserved: string[];
  changeNotes: string;
  risks: string[];
  /** AI 对用户意图的复述（阶段三批 2 新增，缺失时后端用确定性边界兜底）。 */
  intentUnderstanding?: {
    changing: string[];
    preserving: string[];
    notTouching: string[];
  };
}

interface RevisionInput {
  shot: Record<string, unknown>;
  neighbors: Record<string, unknown>[];
  workContext: Record<string, unknown>;
  targetPrompt: PromptTarget;
  requestText: string;
  constraints: string[];
  /** 阶段三批 2：后端解析出的结构化修改边界（必须逐条遵守）。 */
  boundary?: {
    mustChange?: Array<{ description: string; evidence?: string }>;
    mustPreserve?: Array<{ description: string; evidence?: string }>;
    notAuthorized?: Array<{ description: string; evidence?: string }>;
    structureLocked?: boolean;
    dialogueLocked?: boolean;
  };
}

const PROMPT_RESPONSIBILITY: Record<PromptTarget, string> = {
  static:
    '静态首帧图片提示词：只关注人物身份与外观、服装、场景环境、构图、光线、色彩、视觉风格等需要稳定保持的参考信息。不要写入动作过程、表情变化、镜头运动、对白节奏等动态内容。',
  dynamic:
    '完整动态视频提示词：只关注人物动作、表情变化、镜头运动、动作节奏、情绪变化、人物与环境互动、对白及其完整性、镜头内部时间关系。不要把静态外观设定重复堆砌成静态描述。',
};

function describeShot(shot: Record<string, unknown>): string {
  const lines = [
    `画面描述：${String(shot.sceneDescription ?? '')}`,
    `人物与场景要求：${String(shot.characterAndSceneReq ?? shot.cameraAndLight ?? '')}`,
    `台词：${String(shot.dialogue ?? '无台词')}`,
    `声音/音效：${String(shot.audioAndSfx ?? '')}`,
    `前后衔接：${String(shot.continuityNote ?? '')}`,
    `静态首帧提示词：${String(shot.imagePrompt ?? '')}`,
    `完整动态提示词：${String(shot.copyReadyPrompt || shot.videoPrompt || '')}`,
  ];
  return lines.filter((l) => !l.endsWith('：')).join('\n');
}

async function handleRevision(ctx: SkillExecutionContext): Promise<SkillResult> {
  const inputs = ctx.inputs as unknown as RevisionInput;
  const { shot, neighbors, workContext, targetPrompt, requestText, constraints, boundary } = inputs;

  if (!shot || typeof shot !== 'object') {
    return {
      status: 'FAILED',
      skillId: SHOT_REVISION_SKILL_ID,
      version: '1.0.0',
      reason: '缺少当前镜头上下文，无法生成修订方案',
      inputSummary: { keys: [], sources: [] },
      evidence: [],
      confidence: 0,
      humanReview: { required: false, state: 'not_required' },
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 0,
    };
  }

  const systemInstruction = `你是统一 AI 导演在单个镜头提示词编辑场景下的局部导演。面向不懂专业制作的创作者，结论要具体、可核对。

【本次只负责一类提示词】
${PROMPT_RESPONSIBILITY[targetPrompt === 'dynamic' ? 'dynamic' : 'static']}

【修改纪律（必须遵守）】
1. 只产出目标提示词的修改后文本；不要改动人物身份、服装、场景、对白等用户要求保留的要素。
2. 若用户明确说某类内容不变，最终文本中必须原样保留对应信息，不得借优化之名重写。
3. 不得修改其他镜头；若本次调整可能影响邻镜连续性或后续表演状态，只在 risks 中提示，不要擅自改动其他内容。
4. 不为凑长度添加无意义形容词；不得破坏人物、场景与前后镜连续性。
5. 不得合并或拆分镜头分段，不得删除原文已有的画面细节（站位、眼神、瞳孔光点、眨眼等）。
6. 只输出纯 JSON 对象，不要 markdown 代码围栏。

输出 JSON 结构：
{
  "intentUnderstanding": {
    "changing": ["你理解用户要改的内容"],
    "preserving": ["你必须原样保留的内容"],
    "notTouching": ["用户没授权、你也不会动的内容"]
  },
  "revisedPrompt": "修改后的目标提示词全文（可直接使用，不得用省略号）",
  "preserved": ["本次明确保持不变的要素，逐条列出"],
  "changeNotes": "大白话说明改了什么、为什么这样改（2-4 句）",
  "risks": ["可能影响连续性或后续镜头的提示；无则为空数组"]
}`;

  /** 把后端解析出的边界转成模型必须逐条遵守的硬约束（写进提示词，但仍以后端复核为准）。 */
  const boundaryBlock = (() => {
    if (!boundary) return '';
    const list = (arr?: Array<{ description: string; evidence?: string }>) =>
      arr && arr.length ? arr.map((i) => i.description).join('、') : '无';
    const lines = [
      '',
      '【本次修改的授权边界（后端已登记，越界提案会被驳回）】',
      `允许修改：${list(boundary.mustChange)}`,
      `必须原样保留：${list(boundary.mustPreserve)}`,
      `未授权、一律不动：${list(boundary.notAuthorized)}`,
      boundary.structureLocked
        ? '镜头数量与分段结构锁定：不得合并多个分段为一帧、不得增删分段、不得改动原时间点数量。'
        : '',
      boundary.dialogueLocked ? '对白锁定：原句必须逐字保留，不得删句、截断或改写成别的台词。' : '',
      '除「允许修改」范围内的句子外，其余文字必须逐字保留原文，不得以「规范化」「压缩」「整理成可定帧」为由重写或删除细节。',
    ];
    return lines.filter(Boolean).join('\n');
  })();

  const neighborText = (neighbors ?? [])
    .map((n, i) => `邻镜${i + 1}：${describeShot(n)}`)
    .join('\n\n');

  const prompt = `【作品上下文】
标题：${String(workContext.title ?? '')}
故事设定：${String(workContext.corePremise ?? '')}
人物：${String(workContext.protagonistAndCast ?? '')}
背景：${String(workContext.settingBackground ?? '')}
冲突：${String(workContext.coreConflict ?? '')}
风格：${String(workContext.visualStyle ?? '')}

【当前镜头】
${describeShot(shot)}

【相邻镜头】
${neighborText || '无'}

【用户修改要求】
${requestText}

【附加约束】
${(constraints ?? []).join('；') || '无'}
${boundaryBlock}

请按系统纪律生成修订方案 JSON。`;

  let aiText: string;
  try {
    const aiRes = await callStudioTextAI({
      activeRoot: ctx.activeRoot,
      systemInstruction,
      prompt,
      jsonMode: true,
    });
    aiText = aiRes.text;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      status: 'INSUFFICIENT_EVIDENCE',
      skillId: SHOT_REVISION_SKILL_ID,
      version: '1.0.0',
      reason: `AI 通道当前不可用，无法生成真实修订方案：${reason}`,
      inputSummary: { keys: ['requestText', 'targetPrompt'], sources: ['用户意图', '目标提示词类型'] },
      evidence: [],
      confidence: 0,
      humanReview: { required: false, state: 'not_required' },
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 0,
    };
  }

  const parsed = parseLooseJson<Record<string, unknown>>(aiText);
  const revisedPrompt = typeof parsed?.revisedPrompt === 'string' ? parsed.revisedPrompt.trim() : '';
  if (!revisedPrompt) {
    return {
      status: 'FAILED',
      skillId: SHOT_REVISION_SKILL_ID,
      version: '1.0.0',
      reason: 'AI 返回内容缺少可用的修订提示词，未生成方案',
      inputSummary: { keys: ['requestText'], sources: ['用户意图'] },
      evidence: [],
      confidence: 0,
      humanReview: { required: false, state: 'not_required' },
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 0,
    };
  }

  const intentRaw = parsed?.intentUnderstanding as Record<string, unknown> | undefined;
  const toList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);

  const proposal: ShotRevisionProposal = {
    revisedPrompt,
    preserved: Array.isArray(parsed?.preserved) ? parsed.preserved.map(String) : [],
    changeNotes: typeof parsed?.changeNotes === 'string' ? parsed.changeNotes : '',
    risks: Array.isArray(parsed?.risks) ? parsed.risks.map(String) : [],
    intentUnderstanding: intentRaw
      ? {
          changing: toList(intentRaw.changing),
          preserving: toList(intentRaw.preserving),
          notTouching: toList(intentRaw.notTouching),
        }
      : undefined,
  };

  return {
    status: 'SUCCEEDED',
    skillId: SHOT_REVISION_SKILL_ID,
    version: '1.0.0',
    reason: '局部修订方案已生成，待人工确认后应用',
    inputSummary: { keys: ['shot', 'targetPrompt', 'requestText'], sources: ['当前镜头', '目标提示词类型', '用户意图'] },
    output: proposal,
    evidence: [String(shot.shotId ?? shot.clipId ?? '')].filter(Boolean),
    confidence: 0.6,
    humanReview: { required: true, state: 'pending', note: '修订方案需用户确认后才应用' },
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 0,
  };
}

export function shotRevisionManifest(): SkillManifest {
  return {
    skillId: SHOT_REVISION_SKILL_ID,
    name: '单镜头提示词局部修订',
    version: '1.0.0',
    zone: 'executable',
    responsibility: '在统一导演调度下，针对单个镜头的静态或动态提示词生成局部修订方案。',
    tags: ['shot_revision', 'static', 'dynamic', 'static_prompt', 'dynamic_prompt'],
    inputs: {
      shot: { type: 'object', required: true, description: '当前镜头完整字段' },
      targetPrompt: { type: 'string', required: true, description: 'static | dynamic' },
      requestText: { type: 'string', required: true, description: '用户自然语言修改要求' },
    },
    outputs: {
      proposal: { type: 'object', required: true, description: '修订方案（修订后文本/保留项/说明/风险）' },
    },
    dependsOn: [],
    status: 'active',
    source: { kind: 'builtin', ref: 'server/director/skills/shot-revision.skill.ts' },
    handler: handleRevision,
  };
}
