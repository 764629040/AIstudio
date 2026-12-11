/**
 * P0-C2 · 官方内置技能：剧情事件与叙事结构分析。
 *
 * 本技能只做两件事：
 * 1. 确定性层：从真实镜头/场景/对白证据组织「候选事件」、时间关系与「候选段落」；
 * 2. 语义层：没有可用语义模型时明确 BLOCKED，不用规则模拟剧情理解成功。
 *
 * 关键边界：
 * - 镜头/场景是结构，不等于剧情事件；
 * - 时间先后不等于因果；
 * - 对白候选只记录台词与语用线索，不确认说话人、动机、潜台词；
 * - 无对白时只生成画面变化候选，不伪造对白事件；
 * - CANDIDATE / NEEDS_REVIEW 永不自动升级为 CONFIRMED。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { SceneStructure, ShotStructure } from '../../p0b/types.ts';
import type { SkillExecutionContext, SkillManifest, SkillResult } from '../skill-types.ts';
import { manifestBase, readJson, resolveItemWorkDir, result, upstreamOutput, writeJson } from './reverse-skill-common.ts';
import { assertVideoInItem } from './reverse-audio-common.ts';
import { REVERSE_DIALOGUE_SKILL_ID } from './reverse-dialogue-context.skill.ts';
import { REVERSE_PROSODY_SKILL_ID } from './reverse-prosody-performance.skill.ts';
import { REVERSE_SCENE_SKILL_ID } from './reverse-scene-segmentation.skill.ts';
import { REVERSE_SHOT_SKILL_ID } from './reverse-shot-boundary.skill.ts';

export const REVERSE_STORY_BEAT_SKILL_ID = 'executable:reverse-story-beat-analysis';
const VERSION = '1.0.0';

type StoryStatus = 'CONFIRMED' | 'CANDIDATE' | 'NEEDS_REVIEW' | 'BLOCKED_SEMANTIC_MODEL' | 'UNKNOWN';
type RelationType = 'BEFORE' | 'CAUSES' | 'ENABLES' | 'REVEALS' | 'CONTRADICTS' | 'ESCALATES' | 'RESOLVES' | 'PARALLELS' | 'UNKNOWN';
type TimeBounds = 'IN_BOUNDS' | 'OUT_OF_BOUNDS';
type CueType = 'QUESTION' | 'REFUSAL' | 'PROMISE' | 'REVEAL' | 'THREAT' | 'CONFLICT' | 'STATEMENT';

interface DialogueEvidence {
  dialogueId: string;
  startSec: number;
  endSec: number;
  text: string;
  speakerId?: string | null;
  speakerStatus?: string;
  linkedShotIds?: string[];
  linkedSceneId?: string | null;
  literalMeaning?: string;
  contextualMeaning?: string | null;
  inferredSubtext?: string | null;
  status?: string;
  timeBounds?: string;
  evidenceRefs?: string[];
}

interface StoryEvent {
  eventId: string;
  eventType: string;
  description: string;
  participants: string[];
  actions: string[];
  consequences: string[];
  startTime: number;
  endTime: number;
  shotIds: string[];
  sceneIds: string[];
  dialogueIds: string[];
  evidenceRefs: string[];
  causalRelations: string[];
  confidence: number;
  status: StoryStatus;
  unknowns: string[];
  semanticStatus: 'BLOCKED_SEMANTIC_MODEL' | 'CANDIDATE_ONLY';
  timeBounds: TimeBounds;
  cueTypes?: CueType[];
  invalidEvidenceRefs?: string[];
}

interface StoryRelation {
  relationId: string;
  sourceEventId: string;
  targetEventId: string;
  relationType: RelationType;
  evidenceRefs: string[];
  confidence: number;
  status: StoryStatus;
  note?: string;
}

interface StoryBeat {
  beatId: string;
  title: string;
  eventIds: string[];
  startTime: number;
  endTime: number;
  narrativeFunction: string;
  openingCondition: string;
  turningPoint: string;
  endingCondition: string;
  characterChanges: string[];
  conflictChanges: string[];
  informationChanges: string[];
  evidenceRefs: string[];
  confidence: number;
  status: StoryStatus;
  unknowns: string[];
  boundaryBasis: string;
  containsCrossSceneEvent: boolean;
}

function safePath(itemDir: string, raw: unknown): string {
  const value = String(raw || '').trim();
  if (!value) return '';
  const abs = path.resolve(value);
  if (abs !== itemDir && !abs.startsWith(itemDir + path.sep)) return '';
  return abs;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function cueTypes(text: string): CueType[] {
  const cues: CueType[] = [];
  if (/[？?]/.test(text) || /(吗|呢|为什么|凭什么|是不是|要不要|愿不愿意|好不好)/.test(text)) cues.push('QUESTION');
  if (/(不愿意|不想|拒绝|别|不许|不能)/.test(text)) cues.push('REFUSAL');
  if (/(答应|保证|一定|我会|愿意)/.test(text)) cues.push('PROMISE');
  if (/(其实|原来|真相|发现|没想到|知道)/.test(text)) cues.push('REVEAL');
  if (/(威胁|否则|不然|小心|等着|警告)/.test(text)) cues.push('THREAT');
  if (/(闭嘴|滚|恨|吵|打|骂|冲突)/.test(text)) cues.push('CONFLICT');
  return cues.length > 0 ? cues : ['STATEMENT'];
}

function eventTypeForCues(cues: CueType[]): string {
  if (cues.length > 1) return 'DIALOGUE_MULTI_CUE_CANDIDATE';
  return `DIALOGUE_${cues[0]}_CANDIDATE`;
}

async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/** 关系图校验：非法引用、自引用、重复关系、环。生成层会先校验再落盘。 */
export function validateStoryGraph(
  events: Array<{ eventId: string }>,
  relations: StoryRelation[],
): { pass: boolean; issues: string[] } {
  const issues: string[] = [];
  const ids = new Set(events.map((e) => e.eventId));
  const seen = new Set<string>();
  for (const r of relations) {
    if (!ids.has(r.sourceEventId)) issues.push(`MISSING_SOURCE:${r.relationId}:${r.sourceEventId}`);
    if (!ids.has(r.targetEventId)) issues.push(`MISSING_TARGET:${r.relationId}:${r.targetEventId}`);
    if (r.sourceEventId === r.targetEventId) issues.push(`SELF_REFERENCE:${r.relationId}`);
    const key = `${r.sourceEventId}->${r.targetEventId}:${r.relationType}`;
    if (seen.has(key)) issues.push(`DUPLICATE_RELATION:${key}`);
    seen.add(key);
  }
  const graph = new Map<string, string[]>();
  for (const r of relations) {
    if (!ids.has(r.sourceEventId) || !ids.has(r.targetEventId) || r.sourceEventId === r.targetEventId) continue;
    const list = graph.get(r.sourceEventId) || [];
    list.push(r.targetEventId);
    graph.set(r.sourceEventId, list);
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const dfs = (id: string): void => {
    if (visiting.has(id)) {
      issues.push(`RELATION_CYCLE:${id}`);
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    for (const next of graph.get(id) || []) dfs(next);
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of graph.keys()) dfs(id);
  return { pass: issues.length === 0, issues };
}

async function handle(ctx: SkillExecutionContext): Promise<SkillResult> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const base = {
    skillId: REVERSE_STORY_BEAT_SKILL_ID,
    version: VERSION,
    startedAt,
    inputSummary: {
      keys: ['video', 'shots', 'scenes', 'dialogue', 'prosody'],
      sources: [String(ctx.inputs.outDir || '')],
    },
  };
  const dirs = resolveItemWorkDir(ctx);
  if (!dirs) {
    return result(manifest, 'FAILED', 'outDir 缺失或越出当前作品目录', {
      ...base,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }

  let videoPath: string;
  try {
    videoPath = assertVideoInItem(dirs.itemDir, String(ctx.inputs.videoPath || ''));
  } catch (err) {
    return result(manifest, 'FAILED', err instanceof Error ? err.message : String(err), {
      ...base,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }

  const shot = upstreamOutput(ctx, REVERSE_SHOT_SKILL_ID);
  const scene = upstreamOutput(ctx, REVERSE_SCENE_SKILL_ID);
  const dialogue = upstreamOutput(ctx, REVERSE_DIALOGUE_SKILL_ID);
  const prosody = upstreamOutput(ctx, REVERSE_PROSODY_SKILL_ID);

  const structurePath = safePath(
    dirs.itemDir,
    ctx.inputs.structurePath || shot?.structurePath,
  );
  const scenesPath = safePath(dirs.itemDir, ctx.inputs.scenesPath || scene?.scenesPath);
  const dialoguePath = safePath(dirs.itemDir, ctx.inputs.dialoguePath || dialogue?.dialoguePath);
  const prosodyPath = safePath(dirs.itemDir, ctx.inputs.prosodyPath || prosody?.prosodyPath);

  const structure = structurePath ? readJson<ShotStructure>(structurePath) : null;
  if (!structure || !Array.isArray(structure.shots) || structure.shots.length === 0) {
    return result(manifest, 'FAILED', '没有有效镜头结构，无法组织剧情事件', {
      ...base,
      output: { storyPath: null, eventCount: 0, relationCount: 0, beatCount: 0 },
      evidence: structurePath ? [structurePath] : [],
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }
  const scenes = scenesPath ? readJson<SceneStructure>(scenesPath) : null;
  if (!scenes || !Array.isArray(scenes.scenes) || scenes.scenes.length === 0) {
    return result(manifest, 'INSUFFICIENT_EVIDENCE', '没有有效场景结构，无法建立事件与场景的映射', {
      ...base,
      output: { storyPath: null, eventCount: 0, relationCount: 0, beatCount: 0 },
      evidence: [structurePath],
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }

  const dialogueDoc = dialoguePath
    ? readJson<{ dialogue?: DialogueEvidence[]; audio?: Record<string, unknown>; asr?: Record<string, unknown> }>(dialoguePath)
    : null;
  const prosodyDoc = prosodyPath ? readJson<{ shots?: unknown[]; evidenceLevel?: Record<string, unknown> }>(prosodyPath) : null;
  const dialogueLines = Array.isArray(dialogueDoc?.dialogue) ? dialogueDoc!.dialogue! : [];
  const audioSha256 = String(dialogue?.audioSha256 || dialogueDoc?.audio?.sha256 || '');
  const videoSha256 = await sha256File(videoPath);
  const durationSec = structure.durationSec;

  const shotById = new Map(structure.shots.map((s) => [s.shotId, s]));
  const sceneByShot = new Map<string, string>();
  for (const sc of scenes.scenes) for (const shotId of sc.shotIds) sceneByShot.set(shotId, sc.sceneId);
  const sceneById = new Map(scenes.scenes.map((sc) => [sc.sceneId, sc]));
  const dialogueIdSet = new Set(dialogueLines.map((d) => d.dialogueId));

  const events: StoryEvent[] = [];
  const invalidRefsAll: string[] = [];
  const duplicateDialogueIds: string[] = [];
  const seenDialogueIds = new Set<string>();

  const shotsInRange = (startSec: number, endSec: number): string[] =>
    structure.shots
      .filter((s) => Math.min(endSec, s.endSec) - Math.max(startSec, s.startSec) > 0.05)
      .map((s) => s.shotId);

  for (const d of dialogueLines) {
    if (!d || !d.text || !Number.isFinite(d.startSec) || !Number.isFinite(d.endSec)) continue;
    if (seenDialogueIds.has(d.dialogueId)) duplicateDialogueIds.push(d.dialogueId);
    seenDialogueIds.add(d.dialogueId);

    const outOfBounds =
      d.startSec < -0.01 || d.endSec > durationSec + 0.01 || d.endSec <= d.startSec;
    const startSec = round3(Math.max(0, Math.min(durationSec, d.startSec)));
    const endSec = round3(Math.max(startSec + 0.01, Math.min(durationSec, d.endSec)));
    const rawShotIds = Array.isArray(d.linkedShotIds) ? d.linkedShotIds : [];
    const validShotIds = rawShotIds.filter((id) => shotById.has(id));
    const invalidShotIds = rawShotIds.filter((id) => !shotById.has(id));
    const fallbackShotIds = validShotIds.length > 0 ? [] : shotsInRange(startSec, endSec);
    const shotIds = validShotIds.length > 0 ? validShotIds : fallbackShotIds;
    const sceneIds = [...new Set(shotIds.map((id) => sceneByShot.get(id)).filter((v): v is string => Boolean(v)))];
    if (d.linkedSceneId && sceneById.has(d.linkedSceneId) && !sceneIds.includes(d.linkedSceneId)) {
      sceneIds.push(d.linkedSceneId);
    }
    const invalidSceneIds = d.linkedSceneId && !sceneById.has(d.linkedSceneId) ? [d.linkedSceneId] : [];
    const cues = cueTypes(d.text);
    const invalid = [...invalidShotIds.map((id) => `shot:${id}`), ...invalidSceneIds.map((id) => `scene:${id}`)];
    if (invalid.length) invalidRefsAll.push(...invalid);
    const evidenceRefs = [
      `dialogue:${d.dialogueId}`,
      `structure:${path.basename(structurePath)}`,
      `video:sha256:${videoSha256}`,
      ...(audioSha256 ? [`audio:sha256:${audioSha256}`] : []),
      ...shotIds.map((id) => `shot:${id}`),
      ...sceneIds.map((id) => `scene:${id}`),
    ];
    events.push({
      eventId: `E${String(events.length + 1).padStart(2, '0')}`,
      eventType: eventTypeForCues(cues),
      description: `台词候选：「${d.text}」；语用线索 ${cues.join('/')}，实际行为与剧情含义未确认。`,
      participants: [],
      actions: ['UTTERANCE', ...cues.map((c) => `CUE:${c}`)],
      consequences: [],
      startTime: startSec,
      endTime: endSec,
      shotIds,
      sceneIds,
      dialogueIds: [d.dialogueId],
      evidenceRefs,
      causalRelations: [],
      confidence: 0.45,
      status: invalid.length || outOfBounds || shotIds.length === 0 ? 'NEEDS_REVIEW' : 'CANDIDATE',
      unknowns: [
        'SPEAKER_IDENTITY',
        'INTENT',
        'SUBTEXT',
        'CAUSAL_MEANING',
        'NARRATIVE_FUNCTION',
        ...(invalid.length ? ['INVALID_EVIDENCE_REF'] : []),
        ...(outOfBounds ? ['TIME_OUT_OF_BOUNDS'] : []),
      ],
      semanticStatus: 'BLOCKED_SEMANTIC_MODEL',
      timeBounds: outOfBounds ? 'OUT_OF_BOUNDS' : 'IN_BOUNDS',
      cueTypes: cues,
      ...(invalid.length ? { invalidEvidenceRefs: invalid } : {}),
    });
  }

  // 没有对白事件时，才用画面变化候选兜底；不把镜头/场景本身冒充剧情事件。
  let visualEventCount = 0;
  if (events.length === 0) {
    const orderedScenes = [...scenes.scenes].sort((a, b) => a.startSec - b.startSec);
    for (let i = 0; i < orderedScenes.length; i += 1) {
      const sc = orderedScenes[i];
      const next = orderedScenes[i + 1];
      if (next) {
        const boundary = round3(next.startSec);
        const startSec = round3(Math.max(0, boundary - 0.25));
        const endSec = round3(Math.min(durationSec, Math.max(boundary + 0.25, startSec + 0.01)));
        const shotIds = [
          ...sc.shotIds.slice(-1),
          ...next.shotIds.slice(0, 1),
        ].filter((id) => shotById.has(id));
        const sceneIds = [sc.sceneId, next.sceneId];
        events.push({
          eventId: `E${String(events.length + 1).padStart(2, '0')}`,
          eventType: 'VISUAL_SCENE_TRANSITION_CANDIDATE',
          description: `画面场景边界候选：${sc.sceneId} → ${next.sceneId}；叙事含义未确认。`,
          participants: [],
          actions: ['VISUAL_SCENE_CHANGE'],
          consequences: [],
          startTime: startSec,
          endTime: endSec,
          shotIds,
          sceneIds,
          dialogueIds: [],
          evidenceRefs: [
            `structure:${path.basename(structurePath)}`,
            `video:sha256:${videoSha256}`,
            ...shotIds.map((id) => `shot:${id}`),
            ...sceneIds.map((id) => `scene:${id}`),
          ],
          causalRelations: [],
          confidence: 0.35,
          status: 'CANDIDATE',
          unknowns: ['STORY_MEANING', 'PARTICIPANTS', 'INTENT', 'CAUSAL_MEANING'],
          semanticStatus: 'CANDIDATE_ONLY',
          timeBounds: 'IN_BOUNDS',
        });
        visualEventCount += 1;
      }
    }
    if (events.length === 0) {
      const first = orderedScenes[0];
      const firstShot = shotById.get(first.shotIds[0]);
      const startSec = round3(first.startSec);
      const endSec = round3(Math.min(durationSec, Math.max(first.endSec, startSec + 0.01)));
      events.push({
        eventId: 'E01',
        eventType: 'VISUAL_SCENE_OPENING_CANDIDATE',
        description: `画面开场候选：${first.sceneId}；剧情含义未确认。`,
        participants: [],
        actions: ['VISUAL_PRESENCE'],
        consequences: [],
        startTime: startSec,
        endTime: endSec,
        shotIds: first.shotIds.filter((id) => shotById.has(id)),
        sceneIds: [first.sceneId],
        dialogueIds: [],
        evidenceRefs: [
          `structure:${path.basename(structurePath)}`,
          `video:sha256:${videoSha256}`,
          ...first.shotIds.filter((id) => shotById.has(id)).map((id) => `shot:${id}`),
          `scene:${first.sceneId}`,
        ],
        causalRelations: [],
        confidence: 0.3,
        status: 'CANDIDATE',
        unknowns: ['STORY_MEANING', 'PARTICIPANTS', 'INTENT', 'CAUSAL_MEANING'],
        semanticStatus: 'CANDIDATE_ONLY',
        timeBounds: 'IN_BOUNDS',
        ...(firstShot ? {} : {}),
      });
      visualEventCount += 1;
    }
  }

  // 事件关系：只声明有证据的时间先后；重叠但无因果证据时明确 UNKNOWN。
  const relations: StoryRelation[] = [];
  const sortedEvents = [...events].sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime);
  for (let i = 0; i < sortedEvents.length; i += 1) {
    const a = sortedEvents[i];
    for (let j = i + 1; j < sortedEvents.length; j += 1) {
      const b = sortedEvents[j];
      if (a.eventId === b.eventId) continue;
      if (a.endTime <= b.startTime + 0.05) {
        if (j !== i + 1) continue;
        const relation: StoryRelation = {
          relationId: `R${String(relations.length + 1).padStart(2, '0')}`,
          sourceEventId: a.eventId,
          targetEventId: b.eventId,
          relationType: 'BEFORE',
          evidenceRefs: [...a.evidenceRefs.slice(0, 1), ...b.evidenceRefs.slice(0, 1)],
          confidence: 0.75,
          status: 'CONFIRMED',
          note: '仅由时间轴先后支持，不构成因果结论',
        };
        relations.push(relation);
        a.causalRelations.push(relation.relationId);
      } else if (a.startTime < b.endTime && b.startTime < a.endTime) {
        if (relations.some((r) => r.relationType === 'UNKNOWN' && ((r.sourceEventId === a.eventId && r.targetEventId === b.eventId) || (r.sourceEventId === b.eventId && r.targetEventId === a.eventId)))) continue;
        const relation: StoryRelation = {
          relationId: `R${String(relations.length + 1).padStart(2, '0')}`,
          sourceEventId: a.eventId,
          targetEventId: b.eventId,
          relationType: 'UNKNOWN',
          evidenceRefs: [...a.evidenceRefs.slice(0, 1), ...b.evidenceRefs.slice(0, 1)],
          confidence: 0.2,
          status: 'UNKNOWN',
          note: '时间重叠，但没有因果/并列/反转证据',
        };
        relations.push(relation);
        a.causalRelations.push(relation.relationId);
      }
    }
  }

  // 同一 dialogueId 产生多个事件：证据冲突，不升级为事实。
  const eventByDialogue = new Map<string, StoryEvent[]>();
  for (const e of events) {
    for (const id of e.dialogueIds) {
      const list = eventByDialogue.get(id) || [];
      list.push(e);
      eventByDialogue.set(id, list);
    }
  }
  for (const [dialogueId, list] of eventByDialogue) {
    if (list.length > 1) {
      for (const e of list) {
        e.status = 'NEEDS_REVIEW';
        if (!e.unknowns.includes('EVIDENCE_CONFLICT')) e.unknowns.push('EVIDENCE_CONFLICT');
      }
      const a = list[0];
      const b = list[1];
      relations.push({
        relationId: `R${String(relations.length + 1).padStart(2, '0')}`,
        sourceEventId: a.eventId,
        targetEventId: b.eventId,
        relationType: 'CONTRADICTS',
        evidenceRefs: [`dialogue:${dialogueId}`],
        confidence: 0.3,
        status: 'NEEDS_REVIEW',
        note: '同一对白 ID 出现多个候选事件，需人工确认',
      });
    }
  }

  const graphValidation = validateStoryGraph(events, relations);
  if (!graphValidation.pass) {
    // 生成层不应产生非法图；若产生，保留问题并整体退回人工复核。
    for (const e of events) {
      e.status = 'NEEDS_REVIEW';
      if (!e.unknowns.includes('RELATION_GRAPH_INVALID')) e.unknowns.push('RELATION_GRAPH_INVALID');
    }
  }

  const allEventTimesInBounds = events.every((e) => e.timeBounds === 'IN_BOUNDS');
  const evidenceRefsValid = invalidRefsAll.length === 0;
  const eventStatusCounts = {
    confirmed: events.filter((e) => e.status === 'CONFIRMED').length,
    candidate: events.filter((e) => e.status === 'CANDIDATE').length,
    needsReview: events.filter((e) => e.status === 'NEEDS_REVIEW').length,
    unknown: events.filter((e) => e.status === 'UNKNOWN').length,
  };

  // 候选段落：边界只来自场景边界；叙事功能/转折点未确认前全部是 CANDIDATE。
  const beats: StoryBeat[] = [];
  for (const sc of [...scenes.scenes].sort((a, b) => a.startSec - b.startSec)) {
    const eventIds = events
      .filter((e) => e.sceneIds.includes(sc.sceneId))
      .map((e) => e.eventId);
    if (eventIds.length === 0) continue;
    const eventObjects = events.filter((e) => eventIds.includes(e.eventId));
    const containsCrossSceneEvent = eventObjects.some((e) => e.startTime < sc.startSec - 0.01 || e.endTime > sc.endSec + 0.01);
    beats.push({
      beatId: `B${String(beats.length + 1).padStart(2, '0')}`,
      title: `候选段落 ${sc.sceneId}`,
      eventIds,
      startTime: round3(sc.startSec),
      endTime: round3(sc.endSec),
      narrativeFunction: 'UNKNOWN',
      openingCondition: 'UNKNOWN',
      turningPoint: 'UNKNOWN',
      endingCondition: 'UNKNOWN',
      characterChanges: [],
      conflictChanges: [],
      informationChanges: [],
      evidenceRefs: [
        `scene:${sc.sceneId}`,
        `structure:${path.basename(structurePath)}`,
        ...eventObjects.flatMap((e) => e.evidenceRefs.slice(0, 1)),
      ],
      confidence: 0.3,
      status: 'CANDIDATE',
      unknowns: [
        'NARRATIVE_FUNCTION',
        'TURNING_POINT',
        'OPENING_CONDITION',
        'ENDING_CONDITION',
        'CHARACTER_CHANGE',
        'CONFLICT_CHANGE',
        'INFORMATION_CHANGE',
        'PARAGRAPH_BOUNDARY_EVIDENCE',
        ...(containsCrossSceneEvent ? ['CROSS_SCENE_EVENT'] : []),
      ],
      boundaryBasis: 'SCENE_BOUNDARY_ONLY',
      containsCrossSceneEvent,
    });
  }

  const storyDir = path.join(dirs.outDir, 'story-beats');
  fs.mkdirSync(storyDir, { recursive: true });
  const storyPath = path.join(storyDir, 'story_beats.json');
  const document = {
    schemaVersion: 'p0c2.story_beats.v1',
    generatedAt: new Date().toISOString(),
    itemId: ctx.itemId,
    taskId: ctx.taskId,
    status:
      graphValidation.pass && allEventTimesInBounds && evidenceRefsValid && duplicateDialogueIds.length === 0
        ? 'SUCCEEDED_WITH_SEMANTIC_BLOCKED'
        : 'NEEDS_REVIEW',
    source: {
      videoPath,
      videoRel: String(ctx.inputs.videoRel || path.basename(videoPath)),
      videoSha256,
      durationSec,
      hasAudio: structure.hasAudio,
      structurePath,
      scenesPath,
      dialoguePath: dialoguePath || null,
      prosodyPath: prosodyPath || null,
    },
    inputs: {
      shotCount: structure.shots.length,
      sceneCount: scenes.scenes.length,
      dialogueCount: dialogueLines.length,
      prosodyShotCount: Array.isArray(prosodyDoc?.shots) ? prosodyDoc!.shots!.length : 0,
      dialogueAvailable: dialogueLines.length > 0,
      audioSha256: audioSha256 || null,
    },
    events,
    relations,
    beats,
    validation: {
      eventCount: events.length,
      relationCount: relations.length,
      beatCount: beats.length,
      dialogueEventCount: events.filter((e) => e.eventType.startsWith('DIALOGUE_')).length,
      visualEventCount,
      candidateEventCount: eventStatusCounts.candidate,
      confirmedEventCount: eventStatusCounts.confirmed,
      needsReviewEventCount: eventStatusCounts.needsReview,
      allEventsHaveEvidence: events.every((e) => e.evidenceRefs.length > 0),
      allEventTimesInBounds,
      evidenceRefsValid,
      relationsValid: graphValidation.pass,
      noRelationCycle: !graphValidation.issues.some((x) => x.startsWith('RELATION_CYCLE')),
      beatsCandidateOnly: beats.every((b) => b.status === 'CANDIDATE'),
      semanticStatus: 'BLOCKED_SEMANTIC_MODEL',
      issues: graphValidation.issues,
    },
    unknowns: {
      unresolvedEventCount: events.filter((e) => e.status !== 'CONFIRMED').length,
      unresolvedRelationCount: relations.filter((r) => r.status !== 'CONFIRMED').length,
      candidateBeatCount: beats.filter((b) => b.status === 'CANDIDATE').length,
      speakerUnknownCount: dialogueLines.filter((d) => !d.speakerId || d.speakerStatus === 'UNKNOWN').length,
      semanticBlockedCount: dialogueLines.filter((d) => d.contextualMeaning === null || d.inferredSubtext === null).length,
      duplicateDialogueIds,
      invalidEvidenceRefs: invalidRefsAll,
      note: '事件/段落都是证据候选；说话人、动机、冲突、反转与叙事功能未被语义模型确认，不得当成事实。',
    },
    semantic: {
      status: 'BLOCKED_SEMANTIC_MODEL',
      modelCalled: false,
      reason: '本阶段不调用语义模型；事件类型只来自台词线索与画面变化候选，不构成剧情理解。',
      requires: ['行为意义', '对话作用', '人物目标/关系变化', '冲突形成/升级/解除', '信息揭示/反转', '事件因果', '段落叙事功能'],
    },
    evidenceRefs: [
      `video:sha256:${videoSha256}`,
      `structure:${path.basename(structurePath)}`,
      `scenes:${path.basename(scenesPath)}`,
      ...(dialoguePath ? [`dialogue:${path.basename(dialoguePath)}`] : []),
      ...(prosodyPath ? [`prosody:${path.basename(prosodyPath)}`] : []),
    ],
  };
  writeJson(storyPath, document);

  const summary = {
    storyPath,
    eventCount: events.length,
    relationCount: relations.length,
    beatCount: beats.length,
    dialogueEventCount: document.validation.dialogueEventCount,
    visualEventCount,
    candidateEventCount: document.validation.candidateEventCount,
    confirmedEventCount: document.validation.confirmedEventCount,
    needsReviewEventCount: document.validation.needsReviewEventCount,
    semanticStatus: 'BLOCKED_SEMANTIC_MODEL',
    videoSha256,
  };
  const status: SkillResult['status'] = document.status === 'SUCCEEDED_WITH_SEMANTIC_BLOCKED' ? 'SUCCEEDED' : 'NEEDS_REVIEW';
  const out = result(
    manifest,
    status,
    status === 'SUCCEEDED'
      ? `已组织 ${events.length} 个候选事件 / ${relations.length} 条关系 / ${beats.length} 个候选段落；语义模型未调用（BLOCKED）`
      : `已组织候选，但有 ${graphValidation.issues.length || invalidRefsAll.length || (allEventTimesInBounds ? 0 : 1)} 项证据/关系问题，需人工复核`,
    {
      ...base,
      output: summary,
      evidence: [storyPath, structurePath, scenesPath, ...(dialoguePath ? [dialoguePath] : [])],
      confidence: 0.5,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    },
  );
  writeJson(path.join(dirs.outDir, 'skill-story-beat-analysis.json'), { document, result: out });
  return out;
}

const manifest = manifestBase({
  skillId: REVERSE_STORY_BEAT_SKILL_ID,
  name: '剧情事件与叙事结构分析（确定性候选 + 语义阻塞）',
  version: VERSION,
  responsibility:
    '从真实镜头/场景/对白/声学证据组织候选剧情事件、时间关系和候选叙事段落；不把镜头/场景/时间先后当成剧情理解，语义模型不可用时明确 BLOCKED。',
  domain: 'reverse-analysis',
  capabilities: ['reverse.story_beat', 'reverse.narrative_structure', 'reverse.event_graph'],
  tags: ['reverse-analysis', 'reverse.story_beat', 'reverse-full-analysis'],
  dependsOn: [REVERSE_SHOT_SKILL_ID, REVERSE_SCENE_SKILL_ID],
  consumes: [REVERSE_DIALOGUE_SKILL_ID, REVERSE_PROSODY_SKILL_ID],
  inputs: {
    videoPath: { type: 'string', required: true, description: '当前作品目录内原视频绝对路径' },
    outDir: { type: 'string', required: true, description: '技能输出目录' },
    structurePath: { type: 'string', required: false, description: '可选：镜头结构路径（必须在作品目录内）' },
    scenesPath: { type: 'string', required: false, description: '可选：场景结构路径（必须在作品目录内）' },
    dialoguePath: { type: 'string', required: false, description: '可选：对白结果路径（缺失时只做画面候选）' },
    prosodyPath: { type: 'string', required: false, description: '可选：声学结果路径（只作证据引用，不推断情绪）' },
  },
  outputs: {
    storyPath: { type: 'string', required: true, description: 'story_beats.json 路径' },
    eventCount: { type: 'number', required: true, description: '候选事件数' },
    relationCount: { type: 'number', required: true, description: '事件关系数' },
    beatCount: { type: 'number', required: true, description: '候选段落数' },
    semanticStatus: { type: 'string', required: true, description: '语义层状态' },
    videoSha256: { type: 'string', required: true, description: '原视频 SHA-256' },
  },
  applicableConditions: ['已有真实镜头与场景结构', '需要对已拍摄视频组织事件/段落候选'],
  executionMethod: [
    '读取镜头/场景/对白/声学产物',
    '组织台词与画面变化候选',
    '建立事件到 shot/scene/dialogue 的证据映射',
    '生成时间先后关系并校验非法引用/环',
    '按场景边界生成候选段落',
    '语义层保持 BLOCKED，不伪造剧情理解',
  ],
  evidenceRequirements: ['镜头 structure.json', '场景 scenes.json', '对白/ASR 可选', '声学可选', '原视频 SHA-256'],
  handler: handle,
  metadata: {
    official: true,
    stage: 'P0-C2',
    executor: 'deterministic-evidence-graph',
    semanticInference: 'BLOCKED_WHEN_MODEL_UNAVAILABLE',
    deterministic: true,
  },
});

export function reverseStoryBeatManifest(): SkillManifest {
  return manifest;
}
