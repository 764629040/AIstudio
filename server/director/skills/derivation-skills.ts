/**
 * 派生型可执行技能（阶段 B/C）。
 *
 * 这些技能不直接调用生成模型，而是对上游剧情理解结果做确定性归纳：
 * - character-analysis：人物出场与段落归属。
 * - dialogue-analysis：对白承载段落与台词证据。
 * - emotion-continuity：段落间情绪连续性检查。
 * - synthesis：汇总各技能输出为完整分析结果。
 *
 * 输入只来自上游技能输出；不读取其他作品上下文。
 */

import type {
  SkillExecutionContext,
  SkillManifest,
  SkillResult,
} from '../skill-types.ts';
import { STORY_SKILL_ID } from './story-understanding.skill.ts';

interface StoryOutput {
  segments?: Array<{
    segmentId: string;
    mainCharacters?: string[];
    dialogueSummary?: string;
    emotionalState?: string;
    summary?: string;
  }>;
  relations?: unknown[];
  overallStorySummary?: string;
}

function storyOutput(ctx: SkillExecutionContext): StoryOutput {
  const up = ctx.upstream[STORY_SKILL_ID] as StoryOutput | undefined;
  return up ?? {};
}

// ---- 人物分析 -----------------------------------------------------------------

const CHARACTER_SKILL_ID = 'executable:character-analysis';

async function handleCharacterAnalysis(ctx: SkillExecutionContext): Promise<SkillResult> {
  const { segments = [] } = storyOutput(ctx);
  const characterSet = new Map<string, string[]>();
  for (const seg of segments) {
    for (const c of seg.mainCharacters ?? []) {
      const list = characterSet.get(c) ?? [];
      list.push(seg.segmentId);
      characterSet.set(c, list);
    }
  }
  const characters = [...characterSet.entries()].map(([name, segmentsIn]) => ({
    name,
    appearsIn: segmentsIn,
  }));
  return {
    status: 'SUCCEEDED',
    skillId: CHARACTER_SKILL_ID,
    version: '1.0.0',
    reason: '人物出场归属归纳完成',
    inputSummary: { keys: ['story-output'], sources: ['剧情理解上游结果'] },
    output: { characters, characterCount: characters.length },
    evidence: segments.map((s) => s.segmentId),
    confidence: segments.length > 0 ? 0.8 : 0.3,
    humanReview: { required: false, state: 'not_required' },
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 0,
  };
}

// ---- 对白分析 -----------------------------------------------------------------

const DIALOGUE_SKILL_ID = 'executable:dialogue-analysis';

async function handleDialogueAnalysis(ctx: SkillExecutionContext): Promise<SkillResult> {
  const { segments = [] } = storyOutput(ctx);
  const dialogueSegments = segments
    .filter((s) => (s.dialogueSummary ?? '').trim().length > 0)
    .map((s) => ({ segmentId: s.segmentId, dialogue: s.dialogueSummary }));
  return {
    status: 'SUCCEEDED',
    skillId: DIALOGUE_SKILL_ID,
    version: '1.0.0',
    reason: '对白承载段落归纳完成',
    inputSummary: { keys: ['story-output'], sources: ['剧情理解上游结果'] },
    output: {
      hasDialogue: dialogueSegments.length > 0,
      dialogueSegments,
    },
    evidence: dialogueSegments.map((d) => d.segmentId),
    confidence: dialogueSegments.length > 0 ? 0.8 : 0.4,
    humanReview: { required: false, state: 'not_required' },
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 0,
  };
}

// ---- 情绪连续性 ----------------------------------------------------------------

const EMOTION_SKILL_ID = 'executable:emotion-continuity';

async function handleEmotionContinuity(ctx: SkillExecutionContext): Promise<SkillResult> {
  const { segments = [] } = storyOutput(ctx);
  const breaks: { from: string; to: string; reason: string }[] = [];
  for (let i = 1; i < segments.length; i += 1) {
    const prev = segments[i - 1];
    const cur = segments[i];
    const a = (prev.emotionalState ?? '').trim();
    const b = (cur.emotionalState ?? '').trim();
    if (a && b && a !== b) {
      // 仅做确定性标记：情绪状态词不同即记录为潜在断点，交人工/后续技能复核。
      breaks.push({ from: prev.segmentId, to: cur.segmentId, reason: `情绪状态由「${a}」转为「${b}」` });
    }
  }
  return {
    status: 'SUCCEEDED',
    skillId: EMOTION_SKILL_ID,
    version: '1.0.0',
    reason: '段落情绪连续性检查完成',
    inputSummary: { keys: ['story-output'], sources: ['剧情理解上游结果'] },
    output: {
      continuity: breaks.length === 0 ? 'continuous' : 'needs_review',
      breaks,
    },
    evidence: segments.map((s) => s.segmentId),
    confidence: segments.length > 1 ? 0.7 : 0.4,
    humanReview: { required: breaks.length > 0, state: breaks.length > 0 ? 'pending' : 'not_required' },
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 0,
  };
}

// ---- 汇总 ---------------------------------------------------------------------

const SYNTHESIS_SKILL_ID = 'executable:synthesis';

async function handleSynthesis(ctx: SkillExecutionContext): Promise<SkillResult> {
  const story = storyOutput(ctx);
  const characters = ctx.upstream[CHARACTER_SKILL_ID];
  const dialogue = ctx.upstream[DIALOGUE_SKILL_ID];
  const emotion = ctx.upstream[EMOTION_SKILL_ID];
  return {
    status: 'SUCCEEDED',
    skillId: SYNTHESIS_SKILL_ID,
    version: '1.0.0',
    reason: '全链路分析结果汇总完成',
    inputSummary: { keys: ['upstream'], sources: ['剧情/人物/对白/情绪技能输出'] },
    output: {
      overallStorySummary: story.overallStorySummary,
      segments: story.segments,
      relations: story.relations,
      characters,
      dialogue,
      emotion,
    },
    evidence: [],
    confidence: 0.7,
    humanReview: { required: false, state: 'not_required' },
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 0,
  };
}

// ---- 清单注册 ------------------------------------------------------------------

export const DERIVED_SKILL_MANIFESTS: SkillManifest[] = [
  {
    skillId: CHARACTER_SKILL_ID,
    name: '人物出场分析',
    version: '1.0.0',
    zone: 'executable',
    responsibility: '归纳人物在剧情段落中的出场归属。',
    tags: ['reverse_analysis', 'character'],
    inputs: {},
    outputs: { characters: { type: 'array', required: true, description: '人物及出场段落' } },
    dependsOn: [STORY_SKILL_ID],
    status: 'active',
    source: { kind: 'builtin', ref: 'server/director/skills/derivation-skills.ts' },
    handler: handleCharacterAnalysis,
  },
  {
    skillId: DIALOGUE_SKILL_ID,
    name: '对白分析',
    version: '1.0.0',
    zone: 'executable',
    responsibility: '提取承载对白的剧情段落与台词证据。',
    tags: ['reverse_analysis', 'dialogue'],
    inputs: {},
    outputs: { dialogueSegments: { type: 'array', required: true, description: '对白段落清单' } },
    dependsOn: [STORY_SKILL_ID],
    status: 'active',
    source: { kind: 'builtin', ref: 'server/director/skills/derivation-skills.ts' },
    handler: handleDialogueAnalysis,
  },
  {
    skillId: EMOTION_SKILL_ID,
    name: '情绪连续性检查',
    version: '1.0.0',
    zone: 'executable',
    responsibility: '检查相邻段落情绪状态衔接，标记潜在断点。',
    tags: ['reverse_analysis', 'emotion'],
    inputs: {},
    outputs: { continuity: { type: 'string', required: true, description: '连续/待复核' } },
    dependsOn: [STORY_SKILL_ID],
    status: 'active',
    source: { kind: 'builtin', ref: 'server/director/skills/derivation-skills.ts' },
    handler: handleEmotionContinuity,
  },
  {
    skillId: SYNTHESIS_SKILL_ID,
    name: '分析结果汇总',
    version: '1.0.0',
    zone: 'executable',
    responsibility: '汇总剧情、人物、对白、情绪各技能输出为完整分析结果。',
    tags: ['reverse_analysis', 'synthesis'],
    inputs: {},
    outputs: { report: { type: 'object', required: true, description: '汇总报告对象' } },
    dependsOn: [STORY_SKILL_ID, CHARACTER_SKILL_ID, DIALOGUE_SKILL_ID, EMOTION_SKILL_ID],
    status: 'active',
    source: { kind: 'builtin', ref: 'server/director/skills/derivation-skills.ts' },
    handler: handleSynthesis,
  },
];

export const DERIVED_SKILL_IDS = {
  character: CHARACTER_SKILL_ID,
  dialogue: DIALOGUE_SKILL_ID,
  emotion: EMOTION_SKILL_ID,
  synthesis: SYNTHESIS_SKILL_ID,
};
