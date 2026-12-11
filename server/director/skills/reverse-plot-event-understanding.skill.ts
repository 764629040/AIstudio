/**
 * 剧情事件理解 Skill（官方反推 · 事件—人物—证据绑定）。
 *
 * 定位：
 * - 这是官方可注册、可调度、可审计的技能，不是一段临时 Prompt；
 * - 多模态模型只负责按场景窗口观察可见事件，事件 ID、时间、引用、校验全部由确定性程序完成；
 * - 第一阶段只做「谁/在什么时间/哪些镜头/做了什么/对象是什么/可见状态变化/对白引用/证据/未知」，
 *   不生成 CAUSES / REACTS_TO / REVEALS / TURNS / 动机 / 性格 / 正式人物身份。
 *
 * 证据边界：
 * - 人物只能引用 P0-C3 的 VI 视觉实例或 UNKNOWN；CC 只能作为 identityRef 候选；
 * - 模型若给出姓名/角色名/社会关系，一律丢弃，不写入产物；
 * - 没有证据的结论不得标记为已确认；置信度不能把 CANDIDATE 升级为事实。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { callStudioMultimodalAI } from '../../ai-channel.ts';
import type { P0bShot, SceneStructure, ShotStructure } from '../../p0b/types.ts';
import type { SkillExecutionContext, SkillManifest, SkillResult } from '../skill-types.ts';
import { manifestBase, readJson, resolveItemWorkDir, result, upstreamOutput, writeJson } from './reverse-skill-common.ts';
import { assertVideoInItem } from './reverse-audio-common.ts';
import { parseLooseJson } from './robust-json.ts';
import { REVERSE_CHARACTER_CONTINUITY_SKILL_ID } from './reverse-character-continuity-analysis.skill.ts';
import { REVERSE_DIALOGUE_SKILL_ID } from './reverse-dialogue-context.skill.ts';
import { REVERSE_SCENE_SKILL_ID } from './reverse-scene-segmentation.skill.ts';
import { REVERSE_SHOT_SKILL_ID } from './reverse-shot-boundary.skill.ts';

export const REVERSE_PLOT_EVENT_SKILL_ID = 'executable:reverse-plot-event-understanding';
const VERSION = '1.0.0';
const SCHEMA_VERSION = 'plot_event_understanding.v1';
const PROMPT_VERSION = 'plot-event-window-v1';
const MAX_SHOTS_PER_WINDOW = 8;
const MAX_SEC_PER_WINDOW = 20;
const MAX_FRAMES_PER_WINDOW = 8;
const execFileAsync = promisify(execFile);

const VISUAL_EVENT_TYPES = new Set([
  'VISIBLE_ACTION',
  'DIALOGUE_ACTION',
  'INTERACTION',
  'STATE_CHANGE',
  'SCENE_CHANGE',
  'UNKNOWN',
]);

const ACTOR_ROLES = new Set(['AGENT', 'PATIENT', 'SPEAKER', 'OBSERVER', 'UNKNOWN']);
const CAUSAL_MARKERS = /因为|所以|导致|为了|动机|打算|想要|目的是|因此|从而|引发了|造成了/;

export interface PlotModelRequest {
  activeRoot: string;
  systemInstruction: string;
  prompt: string;
  mediaParts: Array<{ mimeType: string; dataBase64: string; label?: string }>;
  jsonMode?: boolean;
}

export type PlotModelInvoker = (req: PlotModelRequest) => Promise<{ text: string; engine: string; modality?: string }>;

const defaultModelInvoker: PlotModelInvoker = (req) => callStudioMultimodalAI(req);

interface DialogueLine {
  dialogueId: string;
  startSec: number;
  endSec: number;
  text: string;
  speakerStatus?: string;
  linkedShotIds?: string[];
  linkedSceneId?: string | null;
  status?: string;
  timeBounds?: string;
  evidenceRefs?: string[];
}

interface CharacterInstanceLite {
  visualInstanceId: string;
  shotId: string;
  sceneId?: string;
  timestamp: number;
  boundingBox?: Record<string, unknown>;
  visibilityStatus?: string;
  status?: string;
  evidenceRefs?: string[];
}

interface CharacterCandidateLite {
  characterCandidateId: string;
  visualInstanceIds: string[];
  status?: string;
  confidence?: number;
}

interface CharacterDocLite {
  instances?: CharacterInstanceLite[];
  identityCandidates?: CharacterCandidateLite[];
  validation?: Record<string, unknown>;
  unknowns?: Record<string, unknown>;
}

interface FrameRef {
  shotId: string;
  imageId: string;
  framePath: string;
  frameRel: string;
  timestamp: number;
  sha256: string;
}

interface PlotWindowSeed {
  windowId: string;
  sceneId: string;
  shots: P0bShot[];
  shotIds: string[];
  startSec: number;
  endSec: number;
}

interface PlotWindow extends PlotWindowSeed {
  frameRefs: FrameRef[];
  dialogueRefs: string[];
  actorCandidates: Array<{
    visualInstanceId: string;
    shotId: string;
    timestamp: number;
    visibilityStatus: string;
    status: string;
  }>;
  identityCandidates: Array<{ characterCandidateId: string; visualInstanceIds: string[] }>;
  modelStatus: 'SUCCEEDED' | 'FAILED';
  modelRef: string;
  modelError: string | null;
  eventCount: number;
}

interface PlotActor {
  actorRef: string;
  identityRef: string | null;
  role: 'AGENT' | 'PATIENT' | 'SPEAKER' | 'OBSERVER' | 'UNKNOWN';
  label: string;
  evidenceRefs: string[];
}

interface PlotEvent {
  eventId: string;
  windowId: string;
  eventType: string;
  description: string;
  startSec: number;
  endSec: number;
  timeRange: string;
  shotIds: string[];
  sceneIds: string[];
  actors: PlotActor[];
  action: string;
  object: string;
  stateChanges: string[];
  dialogueRefs: string[];
  evidenceRefs: string[];
  observedFacts: string[];
  inferences: string[];
  unknowns: string[];
  evidenceLevel: 'MODEL_OBSERVED' | 'INSUFFICIENT_EVIDENCE';
  reviewStatus: 'CANDIDATE' | 'NEEDS_REVIEW';
  confidence: number;
}

interface PlotRelation {
  relationId: string;
  sourceEventId: string;
  targetEventId: string;
  relationType: 'PRECEDES';
  evidenceRefs: string[];
  confidence: number;
  status: 'CANDIDATE';
  note: string;
}

interface PlotEventValidation {
  pass: boolean;
  windowsCoverShots: boolean;
  allShotIdsValid: boolean;
  allSceneIdsValid: boolean;
  allFrameRefsValid: boolean;
  allDialogueRefsValid: boolean;
  allActorRefsValid: boolean;
  allEventTimesInBounds: boolean;
  allEventsHaveEvidence: boolean;
  noCausalRelations: boolean;
  identityNeverConfirmed: boolean;
  schemaValid: boolean;
  evidenceTraceable: boolean;
  issues: string[];
}

export interface PlotEventDocument {
  schemaVersion: typeof SCHEMA_VERSION;
  generatedAt: string;
  itemId: string;
  taskId: string;
  runId: string;
  status: 'SUCCEEDED_WITH_CANDIDATES' | 'NEEDS_REVIEW' | 'INSUFFICIENT_EVIDENCE' | 'FAILED';
  source: {
    videoPath: string;
    videoRel: string;
    videoSha256: string;
    durationSec: number;
    hasAudio: boolean;
    structurePath: string;
    scenesPath: string;
    dialoguePath: string | null;
    characterPath: string | null;
  };
  header: {
    itemId: string;
    runId: string;
    videoSha256: string;
    schemaVersion: string;
    promptVersion: string;
    modelInfo: Array<{ windowId: string; engine: string; modality?: string }>;
    createdAt: string;
  };
  windows: PlotWindow[];
  events: PlotEvent[];
  relations: PlotRelation[];
  unknowns: {
    identityStatus: 'NOT_IMPLEMENTED';
    speakerStatus: 'UNKNOWN_WITHOUT_EVIDENCE';
    causalRelations: 'NOT_IMPLEMENTED';
    motivation: 'NOT_IMPLEMENTED';
    storyRole: 'NOT_IMPLEMENTED';
    modelLimitations: string[];
  };
  validation: PlotEventValidation;
  lineage: {
    inputs: Array<{ path: string; role: string }>;
    promptVersion: string;
    modelRefs: string[];
    modelCallCount: number;
    humanReviewHistory: Array<{ at: string; state: string; note: string }>;
  };
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function toStringValue(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => toStringValue(v))
    .filter((v) => v.length > 0);
}

function normalizeShotId(value: unknown): string {
  return toStringValue(value).replace(/^#+/, '').replace(/^\[|\]$/g, '').trim();
}

function normalizeShotIds(value: unknown): string[] {
  return toStringArray(value).map(normalizeShotId).filter((v) => v.length > 0);
}

function safeItemPath(itemDir: string, raw: unknown): string {
  const value = toStringValue(raw);
  if (!value) return '';
  const abs = path.resolve(value);
  if (abs !== itemDir && !abs.startsWith(itemDir + path.sep)) return '';
  return abs;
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

function frameTimestamp(shot: P0bShot, rel: string): number {
  const name = path.basename(rel).toLowerCase();
  if (name.includes('start')) return round3(shot.startSec + 0.05);
  if (name.includes('end')) return round3(Math.max(shot.startSec, shot.endSec - 0.05));
  return round3((shot.startSec + shot.endSec) / 2);
}

function resolveFramePath(itemDir: string, structurePath: string, rel: string): string {
  const raw = rel.trim();
  if (!raw) return '';
  const candidates = path.isAbsolute(raw)
    ? [path.resolve(raw)]
    : [
        // P0-C 的 keyframeRels 常写成 `<itemId>/shots/<file>.jpg`，真实文件在
        // 本次运行的 shot-boundary/shots 下；优先用它，避免把 itemId 当目录。
        path.resolve(path.dirname(structurePath), 'shots', path.basename(raw)),
        path.resolve(path.dirname(structurePath), raw),
        path.resolve(itemDir, raw),
      ];
  for (const cand of candidates) {
    if (cand !== itemDir && !cand.startsWith(itemDir + path.sep)) continue;
    if (fs.existsSync(cand) && fs.statSync(cand).size > 0) return cand;
  }
  return '';
}

async function extractFrame(videoPath: string, atSec: number, outPath: string): Promise<void> {
  await execFileAsync('ffmpeg', [
    '-hide_banner',
    '-loglevel', 'error',
    '-ss', atSec.toFixed(3),
    '-i', videoPath,
    '-frames:v', '1',
    '-vf', "scale='min(480,iw)':-2",
    '-q:v', '4',
    '-y',
    outPath,
  ]);
}

function buildWindowSeeds(structure: ShotStructure, scenes: SceneStructure): PlotWindowSeed[] {
  const shotById = new Map(structure.shots.map((s) => [s.shotId, s]));
  const orderedScenes = [...(scenes.scenes || [])].sort((a, b) => a.startSec - b.startSec);
  const seeds: PlotWindowSeed[] = [];
  for (const scene of orderedScenes) {
    const shots = (scene.shotIds || [])
      .map((id) => shotById.get(id))
      .filter((s): s is P0bShot => Boolean(s));
    if (shots.length === 0) continue;
    let current: P0bShot[] = [];
    const flush = () => {
      if (current.length === 0) return;
      seeds.push({
        windowId: `W${String(seeds.length + 1).padStart(2, '0')}`,
        sceneId: scene.sceneId,
        shots: current,
        shotIds: current.map((s) => s.shotId),
        startSec: round3(Math.min(...current.map((s) => s.startSec))),
        endSec: round3(Math.max(...current.map((s) => s.endSec))),
      });
      current = [];
    };
    for (const shot of shots) {
      const wouldExceed =
        current.length > 0 &&
        (current.length >= MAX_SHOTS_PER_WINDOW ||
          shot.endSec - current[0].startSec > MAX_SEC_PER_WINDOW);
      if (wouldExceed) flush();
      current.push(shot);
    }
    flush();
  }
  if (seeds.length === 0) {
    const shots = [...structure.shots].sort((a, b) => a.index - b.index);
    let current: P0bShot[] = [];
    const flush = () => {
      if (current.length === 0) return;
      seeds.push({
        windowId: `W${String(seeds.length + 1).padStart(2, '0')}`,
        sceneId: 'UNKNOWN',
        shots: current,
        shotIds: current.map((s) => s.shotId),
        startSec: round3(Math.min(...current.map((s) => s.startSec))),
        endSec: round3(Math.max(...current.map((s) => s.endSec))),
      });
      current = [];
    };
    for (const shot of shots) {
      if (current.length > 0 && current.length >= MAX_SHOTS_PER_WINDOW) flush();
      current.push(shot);
    }
    flush();
  }
  return seeds;
}

function dialogueForWindow(window: PlotWindowSeed, lines: DialogueLine[]): DialogueLine[] {
  return lines.filter((d) => {
    if (!Number.isFinite(d.startSec) || !Number.isFinite(d.endSec)) return false;
    const timeOverlap = Math.min(window.endSec, d.endSec) - Math.max(window.startSec, d.startSec) > 0.05;
    const shotOverlap = Array.isArray(d.linkedShotIds) && d.linkedShotIds.some((id) => window.shotIds.includes(id));
    return timeOverlap || shotOverlap;
  });
}

function buildWindowPrompt(
  window: PlotWindow,
  structure: ShotStructure,
  dialogueLines: DialogueLine[],
): string {
  const shots = window.shots.map((s) => ({
    shotId: s.shotId,
    startSec: s.startSec,
    endSec: s.endSec,
    durationSec: s.durationSec,
  }));
  const actors = window.actorCandidates.map((a) => ({
    actorRef: a.visualInstanceId,
    shotId: a.shotId,
    timestamp: a.timestamp,
    visibility: a.visibilityStatus,
    status: a.status,
  }));
  const candidates = window.identityCandidates.map((c) => ({
    identityRef: c.characterCandidateId,
    visualInstanceIds: c.visualInstanceIds,
  }));
  const dialogue = dialogueLines.map((d) => ({
    dialogueRef: d.dialogueId,
    startSec: d.startSec,
    endSec: d.endSec,
    text: d.text,
    speakerStatus: d.speakerStatus || 'UNKNOWN',
  }));

  return [
    `分析窗口：${window.windowId}；场景：${window.sceneId}；时间：${window.startSec}-${window.endSec}s；视频总长：${structure.durationSec}s。`,
    `窗口镜头：${JSON.stringify(shots)}`,
    `可用人物视觉实例：${JSON.stringify(actors)}`,
    `可用人物身份候选（只能作为 identityRef，不是正式身份）：${JSON.stringify(candidates)}`,
    `可用对白（ASR 转写，说话人可能是 UNKNOWN）：${JSON.stringify(dialogue)}`,
    '',
    '只依据画面中真实可见的动作和对白填写；看不清、被遮挡、无法判断人物是谁时写 UNKNOWN。',
    '不得输出人物姓名、角色名、社会关系、动机、心理、因果、剧情转折。',
    '每个事件必须引用窗口内真实 shotIds；actors 只能使用上面列出的 actorRef 或 UNKNOWN。',
    '输出纯 JSON：',
    '{"events":[{"windowId":"W01","eventType":"VISIBLE_ACTION|DIALOGUE_ACTION|INTERACTION|STATE_CHANGE|SCENE_CHANGE|UNKNOWN","shotIds":["S01"],"startSec":number,"endSec":number,"actors":[{"actorRef":"VI001|UNKNOWN","identityRef":"CC01|null","role":"AGENT|PATIENT|SPEAKER|OBSERVER|UNKNOWN"}],"action":"string","object":"string","stateChanges":["string"],"dialogueRefs":["D01"],"observedFacts":["string"],"inferences":["string"],"unknowns":["string"],"confidence":number}]}',
    '没有可见事件时返回 {"events":[]}；不要为了凑数编造事件。',
  ].join('\n');
}

interface RawEvent {
  windowId?: unknown;
  eventType?: unknown;
  shotIds?: unknown;
  shotId?: unknown;
  sceneIds?: unknown;
  startSec?: unknown;
  endSec?: unknown;
  actors?: unknown;
  action?: unknown;
  object?: unknown;
  stateChanges?: unknown;
  dialogueRefs?: unknown;
  observedFacts?: unknown;
  inferences?: unknown;
  unknowns?: unknown;
  confidence?: unknown;
}

function actorRole(value: unknown): PlotActor['role'] {
  const raw = toStringValue(value).toUpperCase();
  return ACTOR_ROLES.has(raw) ? (raw as PlotActor['role']) : 'UNKNOWN';
}

function normalizeEventType(value: unknown): string {
  const raw = toStringValue(value).toUpperCase();
  return VISUAL_EVENT_TYPES.has(raw) ? raw : 'UNKNOWN';
}

function actorsForEvent(params: {
  raw: unknown;
  window: PlotWindow;
  viSet: Set<string>;
  ccSet: Set<string>;
  frameRefs: FrameRef[];
  shotIds: string[];
}): { actors: PlotActor[]; issues: string[]; valid: boolean } {
  const issues: string[] = [];
  let valid = true;
  const rawList = Array.isArray(params.raw) ? params.raw : [];
  const actors: PlotActor[] = [];
  const windowVi = new Set(params.window.actorCandidates.map((a) => a.visualInstanceId));
  const shotSet = new Set(params.shotIds);

  for (const rawActor of rawList) {
    if (!rawActor || typeof rawActor !== 'object') continue;
    const record = rawActor as Record<string, unknown>;
    const rawRef = toStringValue(record.actorRef) || toStringValue(record.visualInstanceId);
    const hasName = Boolean(toStringValue(record.name) || toStringValue(record.characterName) || toStringValue(record.roleName));
    if (hasName) issues.push('MODEL_ACTOR_NAME_IGNORED');

    let actorRef = 'UNKNOWN';
    let identityRef: string | null = null;
    if (rawRef === 'UNKNOWN') {
      actorRef = 'UNKNOWN';
    } else if (rawRef.startsWith('VI') && params.viSet.has(rawRef) && windowVi.has(rawRef)) {
      actorRef = rawRef;
      const instance = params.window.actorCandidates.find((a) => a.visualInstanceId === rawRef);
      if (!instance || !shotSet.has(instance.shotId)) {
        issues.push(`ACTOR_OUTSIDE_WINDOW:${rawRef}`);
        valid = false;
      }
    } else if (rawRef.startsWith('CC') && params.ccSet.has(rawRef)) {
      // CC 只能作为身份候选，不能替换 actorRef 成为正式身份。
      identityRef = rawRef;
      actorRef = 'UNKNOWN';
      issues.push(`IDENTITY_CANDIDATE_NOT_ACTOR:${rawRef}`);
    } else {
      actorRef = 'UNKNOWN';
      issues.push(`UNKNOWN_OR_INVALID_ACTOR:${rawRef || '(empty)'}`);
      valid = false;
    }

    const evidenceRefs = actorRef === 'UNKNOWN'
      ? []
      : [
          `character:${actorRef}`,
          `shot:${params.window.actorCandidates.find((a) => a.visualInstanceId === actorRef)?.shotId || 'UNKNOWN'}`,
          ...params.frameRefs
            .filter((f) => f.shotId === params.window.actorCandidates.find((a) => a.visualInstanceId === actorRef)?.shotId)
            .map((f) => `frame:${f.framePath}`),
        ];
    actors.push({
      actorRef,
      identityRef,
      role: actorRole(record.role),
      label: actorRef === 'UNKNOWN' ? '未知人物' : `人物实例 ${actorRef}（身份未确认）`,
      evidenceRefs,
    });
  }

  if (actors.length === 0) {
    actors.push({
      actorRef: 'UNKNOWN',
      identityRef: null,
      role: 'UNKNOWN',
      label: '未知人物',
      evidenceRefs: [],
    });
    // 人物无法确认是允许结果，不得因此让事件变成“结构错误”；
    // 只在 actorRef 非法、越窗时记问题。
  }
  return { actors, issues, valid };
}

function normalizeEvidenceText(value: unknown): string[] {
  return toStringArray(value).filter((v) => !CAUSAL_MARKERS.test(v));
}

function eventFromRaw(params: {
  raw: RawEvent;
  window: PlotWindow;
  structure: ShotStructure;
  shotById: Map<string, P0bShot>;
  sceneByShot: Map<string, string>;
  dialogueSet: Set<string>;
  viSet: Set<string>;
  ccSet: Set<string>;
}): { event: PlotEvent | null; issues: string[] } {
  const issues: string[] = [];
  const windowId = toStringValue(params.raw.windowId);
  if (windowId && windowId !== params.window.windowId) {
    return { event: null, issues: [`WINDOW_MISMATCH:${windowId}`] };
  }
  const shotIds = normalizeShotIds(params.raw.shotIds ?? params.raw.shotId);
  if (shotIds.length === 0) return { event: null, issues: ['EVENT_WITHOUT_SHOT'] };
  const invalidShots = shotIds.filter((id) => !params.window.shotIds.includes(id) || !params.shotById.has(id));
  if (invalidShots.length > 0) {
    return { event: null, issues: invalidShots.map((id) => `INVALID_EVENT_SHOT:${id}`) };
  }
  const eventShots = shotIds.map((id) => params.shotById.get(id)!).sort((a, b) => a.index - b.index);
  const derivedStart = round3(Math.min(...eventShots.map((s) => s.startSec)));
  const derivedEnd = round3(Math.max(...eventShots.map((s) => s.endSec)));
  let startSec = typeof params.raw.startSec === 'number' ? params.raw.startSec : derivedStart;
  let endSec = typeof params.raw.endSec === 'number' ? params.raw.endSec : derivedEnd;
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec)) {
    return { event: null, issues: ['EVENT_TIME_NOT_NUMERIC'] };
  }
  if (startSec < 0 || endSec > params.structure.durationSec + 0.01 || endSec <= startSec) {
    return { event: null, issues: [`EVENT_TIME_OUT_OF_BOUNDS:${startSec}-${endSec}`] };
  }
  if (startSec < params.window.startSec - 0.05 || endSec > params.window.endSec + 0.05) {
    // 事件应由窗口内镜头支撑；允许极小的取整误差，但不允许跨出窗口冒充窗口事件。
    return { event: null, issues: [`EVENT_TIME_OUTSIDE_WINDOW:${startSec}-${endSec}`] };
  }
  startSec = round3(Math.max(0, startSec));
  endSec = round3(Math.min(params.structure.durationSec, endSec));
  const shotUnionStart = Math.min(...eventShots.map((s) => s.startSec));
  const shotUnionEnd = Math.max(...eventShots.map((s) => s.endSec));
  if (endSec <= shotUnionStart || startSec >= shotUnionEnd) {
    return { event: null, issues: [`EVENT_TIME_NOT_COVERED_BY_SHOTS:${startSec}-${endSec}`] };
  }

  const rawSceneIds = toStringArray(params.raw.sceneIds);
  const sceneIds = [...new Set(shotIds.map((id) => params.sceneByShot.get(id)).filter((v): v is string => Boolean(v)))];
  for (const sid of rawSceneIds) {
    if (!sceneIds.includes(sid)) issues.push(`MODEL_SCENE_IGNORED:${sid}`);
  }

  const frameRefs = params.window.frameRefs.filter((f) => shotIds.includes(f.shotId));
  const dialogueRefs = toStringArray(params.raw.dialogueRefs).filter((id) => {
    if (!params.dialogueSet.has(id)) {
      issues.push(`INVALID_DIALOGUE_REF:${id}`);
      return false;
    }
    return true;
  });
  const actorResult = actorsForEvent({
    raw: params.raw.actors,
    window: params.window,
    viSet: params.viSet,
    ccSet: params.ccSet,
    frameRefs,
    shotIds,
  });
  issues.push(...actorResult.issues);

  const observedFacts = normalizeEvidenceText(params.raw.observedFacts);
  const inferences = normalizeEvidenceText(params.raw.inferences);
  if (toStringArray(params.raw.inferences).length > inferences.length) {
    issues.push('PROHIBITED_CAUSAL_INFERENCE_DROPPED');
  }
  const action = toStringValue(params.raw.action) || '未识别动作';
  const object = toStringValue(params.raw.object) || 'UNKNOWN';
  const stateChanges = normalizeEvidenceText(params.raw.stateChanges);
  if (!action || action === '未识别动作') issues.push('ACTION_UNKNOWN');

  const evidenceRefs = [
    ...shotIds.map((id) => `shot:${id}`),
    ...sceneIds.map((id) => `scene:${id}`),
    ...frameRefs.map((f) => `frame:${f.framePath}`),
    ...frameRefs.map((f) => `frame:sha256:${f.sha256}`),
    ...dialogueRefs.map((id) => `dialogue:${id}`),
    ...actorResult.actors.filter((a) => a.actorRef !== 'UNKNOWN').map((a) => `character:${a.actorRef}`),
  ];
  const evidenceLevel: PlotEvent['evidenceLevel'] =
    frameRefs.length > 0 || dialogueRefs.length > 0 ? 'MODEL_OBSERVED' : 'INSUFFICIENT_EVIDENCE';
  const unknowns = [
    'TRUE_IDENTITY',
    'PERSON_NAME',
    'SOCIAL_RELATION',
    'STORY_ROLE',
    'MOTIVE',
    'CAUSAL_MEANING',
    ...toStringArray(params.raw.unknowns),
    ...(actorResult.actors.some((a) => a.actorRef === 'UNKNOWN') ? ['ACTOR_IDENTITY_UNKNOWN'] : []),
    ...(evidenceLevel === 'INSUFFICIENT_EVIDENCE' ? ['NO_VISUAL_OR_DIALOGUE_EVIDENCE'] : []),
  ];

  const rawConfidence = typeof params.raw.confidence === 'number' ? params.raw.confidence : 0.5;
  const confidence = Math.min(1, Math.max(0, rawConfidence));
  return {
    event: {
      eventId: '', // 由调用方按顺序分配，模型不能自造 ID。
      windowId: params.window.windowId,
      eventType: normalizeEventType(params.raw.eventType),
      description: `${actorResult.actors.map((a) => a.label).join('、')}：${action}${object !== 'UNKNOWN' ? `（对象：${object}）` : ''}`,
      startSec,
      endSec,
      timeRange: `${startSec}-${endSec}s`,
      shotIds,
      sceneIds,
      actors: actorResult.actors,
      action,
      object,
      stateChanges,
      dialogueRefs,
      evidenceRefs,
      observedFacts: observedFacts.length > 0 ? observedFacts : [`${action}${object !== 'UNKNOWN' ? `（${object}）` : ''}`],
      inferences,
      unknowns: [...new Set(unknowns)],
      evidenceLevel,
      reviewStatus: issues.length > 0 ? 'NEEDS_REVIEW' : 'CANDIDATE',
      confidence,
    },
    issues,
  };
}

function validateDocument(params: {
  document: PlotEventDocument;
  structure: ShotStructure;
  scenes: SceneStructure;
  shotIds: Set<string>;
  sceneIds: Set<string>;
  framePaths: Set<string>;
  dialogueIds: Set<string>;
  viIds: Set<string>;
}): PlotEventValidation {
  const issues = [...params.document.validation.issues];
  const eventIds = new Set(params.document.events.map((e) => e.eventId));
  const coveredShots = new Set(params.document.windows.flatMap((w) => w.shotIds));
  let allShotIdsValid = true;
  let allSceneIdsValid = true;
  let allFrameRefsValid = true;
  let allDialogueRefsValid = true;
  let allActorRefsValid = true;
  let allEventTimesInBounds = true;
  let allEventsHaveEvidence = true;
  let noCausalRelations = true;
  let identityNeverConfirmed = true;

  for (const event of params.document.events) {
    for (const id of event.shotIds) if (!params.shotIds.has(id)) { allShotIdsValid = false; issues.push(`MISSING_SHOT:${event.eventId}:${id}`); }
    for (const id of event.sceneIds) if (!params.sceneIds.has(id)) { allSceneIdsValid = false; issues.push(`MISSING_SCENE:${event.eventId}:${id}`); }
    if (event.startSec < 0 || event.endSec > params.structure.durationSec + 0.01 || event.endSec <= event.startSec) {
      allEventTimesInBounds = false;
      issues.push(`TIME_OUT_OF_BOUNDS:${event.eventId}`);
    }
    if (event.evidenceRefs.length === 0 || event.evidenceLevel === 'INSUFFICIENT_EVIDENCE') {
      allEventsHaveEvidence = false;
      issues.push(`EVIDENCE_MISSING:${event.eventId}`);
    }
    for (const ref of event.evidenceRefs) {
      if (ref.startsWith('frame:')) {
        const p = ref.replace(/^frame:/, '');
        if (!p.startsWith('sha256:') && !params.framePaths.has(p)) { allFrameRefsValid = false; issues.push(`FRAME_REF_NOT_TRACEABLE:${event.eventId}:${p}`); }
      }
      if (ref.startsWith('dialogue:') && !params.dialogueIds.has(ref.replace(/^dialogue:/, ''))) {
        allDialogueRefsValid = false;
        issues.push(`DIALOGUE_REF_NOT_TRACEABLE:${event.eventId}:${ref}`);
      }
      if (ref.startsWith('character:')) {
        const id = ref.replace(/^character:/, '');
        if (!params.viIds.has(id)) { allActorRefsValid = false; issues.push(`ACTOR_REF_NOT_TRACEABLE:${event.eventId}:${id}`); }
      }
    }
    if (event.actors.some((a) => a.identityRef && a.identityRef.startsWith('CC') && a.label.includes('正式'))) {
      identityNeverConfirmed = false;
      issues.push(`IDENTITY_UPGRADED:${event.eventId}`);
    }
  }
  for (const rel of params.document.relations) {
    if (rel.relationType !== 'PRECEDES') { noCausalRelations = false; issues.push(`PROHIBITED_RELATION:${rel.relationId}:${rel.relationType}`); }
    if (!eventIds.has(rel.sourceEventId) || !eventIds.has(rel.targetEventId)) { issues.push(`RELATION_EVENT_MISSING:${rel.relationId}`); }
  }
  if (params.document.relations.some((r) => r.relationType !== 'PRECEDES')) noCausalRelations = false;

  const windowsCoverShots = [...params.shotIds].every((id) => coveredShots.has(id));
  if (!windowsCoverShots) issues.push('WINDOW_COVERAGE_INCOMPLETE');

  const schemaValid =
    params.document.events.every((e) =>
      e.eventId &&
      e.shotIds.length > 0 &&
      e.actors.length > 0 &&
      e.action.length > 0 &&
      Number.isFinite(e.startSec) &&
      Number.isFinite(e.endSec) &&
      e.confidence >= 0 &&
      e.confidence <= 1,
    );
  const pass =
    issues.length === 0 &&
    windowsCoverShots &&
    allShotIdsValid &&
    allSceneIdsValid &&
    allFrameRefsValid &&
    allDialogueRefsValid &&
    allActorRefsValid &&
    allEventTimesInBounds &&
    allEventsHaveEvidence &&
    noCausalRelations &&
    identityNeverConfirmed &&
    schemaValid;
  return {
    pass,
    windowsCoverShots,
    allShotIdsValid,
    allSceneIdsValid,
    allFrameRefsValid,
    allDialogueRefsValid,
    allActorRefsValid,
    allEventTimesInBounds,
    allEventsHaveEvidence,
    noCausalRelations,
    identityNeverConfirmed,
    schemaValid,
    evidenceTraceable: allFrameRefsValid && allDialogueRefsValid && allActorRefsValid,
    issues: [...new Set(issues)],
  };
}

function buildEmptyDocument(params: {
  itemId: string;
  taskId: string;
  runId: string;
  videoPath: string;
  videoRel: string;
  videoSha256: string;
  durationSec: number;
  hasAudio: boolean;
  structurePath: string;
  scenesPath: string;
  dialoguePath: string | null;
  characterPath: string | null;
  status: PlotEventDocument['status'];
  reason: string;
}): PlotEventDocument {
  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    itemId: params.itemId,
    taskId: params.taskId,
    runId: params.runId,
    status: params.status,
    source: {
      videoPath: params.videoPath,
      videoRel: params.videoRel,
      videoSha256: params.videoSha256,
      durationSec: params.durationSec,
      hasAudio: params.hasAudio,
      structurePath: params.structurePath,
      scenesPath: params.scenesPath,
      dialoguePath: params.dialoguePath,
      characterPath: params.characterPath,
    },
    header: {
      itemId: params.itemId,
      runId: params.runId,
      videoSha256: params.videoSha256,
      schemaVersion: SCHEMA_VERSION,
      promptVersion: PROMPT_VERSION,
      modelInfo: [],
      createdAt: new Date().toISOString(),
    },
    windows: [],
    events: [],
    relations: [],
    unknowns: {
      identityStatus: 'NOT_IMPLEMENTED',
      speakerStatus: 'UNKNOWN_WITHOUT_EVIDENCE',
      causalRelations: 'NOT_IMPLEMENTED',
      motivation: 'NOT_IMPLEMENTED',
      storyRole: 'NOT_IMPLEMENTED',
      modelLimitations: [params.reason],
    },
    validation: {
      pass: false,
      windowsCoverShots: false,
      allShotIdsValid: false,
      allSceneIdsValid: false,
      allFrameRefsValid: false,
      allDialogueRefsValid: false,
      allActorRefsValid: false,
      allEventTimesInBounds: false,
      allEventsHaveEvidence: false,
      noCausalRelations: true,
      identityNeverConfirmed: true,
      schemaValid: false,
      evidenceTraceable: false,
      issues: [params.reason],
    },
    lineage: {
      inputs: [
        { path: params.structurePath, role: 'shot-structure' },
        { path: params.scenesPath, role: 'scene-structure' },
        ...(params.dialoguePath ? [{ path: params.dialoguePath, role: 'dialogue-context' }] : []),
        ...(params.characterPath ? [{ path: params.characterPath, role: 'character-continuity' }] : []),
      ],
      promptVersion: PROMPT_VERSION,
      modelRefs: [],
      modelCallCount: 0,
      humanReviewHistory: [],
    },
  };
}

async function handle(ctx: SkillExecutionContext): Promise<SkillResult> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const base = {
    skillId: REVERSE_PLOT_EVENT_SKILL_ID,
    version: VERSION,
    startedAt,
    inputSummary: {
      keys: ['videoPath', 'outDir', 'runId', 'structurePath', 'scenesPath', 'dialoguePath', 'characterPath'],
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
  const character = upstreamOutput(ctx, REVERSE_CHARACTER_CONTINUITY_SKILL_ID);
  const structurePath = safeItemPath(dirs.itemDir, ctx.inputs.structurePath || shot?.structurePath);
  const scenesPath = safeItemPath(dirs.itemDir, ctx.inputs.scenesPath || scene?.scenesPath);
  const dialoguePath = safeItemPath(dirs.itemDir, ctx.inputs.dialoguePath || dialogue?.dialoguePath);
  const characterPath = safeItemPath(dirs.itemDir, ctx.inputs.characterPath || character?.characterPath);
  const structure = structurePath ? readJson<ShotStructure>(structurePath) : null;
  const scenes = scenesPath ? readJson<SceneStructure>(scenesPath) : null;
  const videoSha256 = await sha256File(videoPath);
  const runId = toStringValue(ctx.inputs.runId) || ctx.taskId;
  const dialogueDoc = dialoguePath ? readJson<{ dialogue?: DialogueLine[] }>(dialoguePath) : null;
  const characterDoc = characterPath ? readJson<CharacterDocLite>(characterPath) : null;
  const dialogueLines = Array.isArray(dialogueDoc?.dialogue) ? dialogueDoc!.dialogue! : [];
  const instances = Array.isArray(characterDoc?.instances) ? characterDoc!.instances! : [];
  const candidates = Array.isArray(characterDoc?.identityCandidates) ? characterDoc!.identityCandidates! : [];

  const empty = (
    status: PlotEventDocument['status'],
    reason: string,
  ): PlotEventDocument =>
    buildEmptyDocument({
      itemId: ctx.itemId,
      taskId: ctx.taskId,
      runId,
      videoPath,
      videoRel: String(ctx.inputs.videoRel || path.basename(videoPath)),
      videoSha256,
      durationSec: structure?.durationSec || 0,
      hasAudio: Boolean(structure?.hasAudio),
      structurePath,
      scenesPath,
      dialoguePath: dialoguePath || null,
      characterPath: characterPath || null,
      status,
      reason,
    });

  if (!structure || structure.shots.length === 0) {
    const doc = empty('INSUFFICIENT_EVIDENCE', 'NO_SHOT_STRUCTURE');
    const plotDir = path.join(dirs.outDir, 'plot-event-understanding');
    const plotPath = path.join(plotDir, 'plot_understanding.json');
    writeJson(plotPath, doc);
    return result(manifest, 'INSUFFICIENT_EVIDENCE', '没有有效镜头结构，无法按窗口理解剧情事件', {
      ...base,
      output: { plotUnderstandingPath: plotPath, eventCount: 0, windowCount: 0 },
      evidence: structurePath ? [structurePath] : [],
      confidence: 0,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }
  if (!scenes || scenes.scenes.length === 0) {
    const doc = empty('INSUFFICIENT_EVIDENCE', 'NO_SCENE_STRUCTURE');
    const plotDir = path.join(dirs.outDir, 'plot-event-understanding');
    const plotPath = path.join(plotDir, 'plot_understanding.json');
    writeJson(plotPath, doc);
    return result(manifest, 'INSUFFICIENT_EVIDENCE', '没有有效场景结构，无法按场景窗口组织事件', {
      ...base,
      output: { plotUnderstandingPath: plotPath, eventCount: 0, windowCount: 0 },
      evidence: [structurePath],
      confidence: 0,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }

  const shotById = new Map(structure.shots.map((s) => [s.shotId, s]));
  const sceneByShot = new Map<string, string>();
  for (const sc of scenes.scenes) for (const shotId of sc.shotIds) sceneByShot.set(shotId, sc.sceneId);
  const sceneIds = new Set(scenes.scenes.map((s) => s.sceneId));
  const shotIds = new Set(structure.shots.map((s) => s.shotId));
  const viSet = new Set(instances.map((i) => i.visualInstanceId));
  const ccSet = new Set(candidates.map((c) => c.characterCandidateId));
  const dialogueSet = new Set(dialogueLines.map((d) => d.dialogueId));
  const ccByInstance = new Map<string, string>();
  for (const c of candidates) for (const vi of c.visualInstanceIds || []) ccByInstance.set(vi, c.characterCandidateId);
  const invoker: PlotModelInvoker =
    typeof ctx.inputs.modelInvoker === 'function'
      ? (ctx.inputs.modelInvoker as PlotModelInvoker)
      : defaultModelInvoker;

  const seeds = buildWindowSeeds(structure, scenes);
  const windows: PlotWindow[] = [];
  const events: PlotEvent[] = [];
  const relations: PlotRelation[] = [];
  const issues: string[] = [];
  const modelInfo: Array<{ windowId: string; engine: string; modality?: string }> = [];
  const modelRefs: string[] = [];
  let modelCallCount = 0;
  let frameRefsTotal = 0;

  for (const seed of seeds) {
    const frameCandidates: FrameRef[] = [];
    const frameErrors: string[] = [];
    // 第一轮：每个镜头至少一张；优先中点/起始/结束中的已有关键帧。
    const takeFrame = async (shot: P0bShot, rel: string): Promise<FrameRef | null> => {
      const abs = resolveFramePath(dirs.itemDir, structurePath, rel);
      if (!abs) {
        frameErrors.push(`FRAME_NOT_FOUND:${shot.shotId}:${rel}`);
        return null;
      }
      return {
        shotId: shot.shotId,
        imageId: `${shot.shotId}:${path.basename(abs)}`,
        framePath: abs,
        frameRel: rel,
        timestamp: frameTimestamp(shot, rel),
        sha256: await sha256File(abs),
      };
    };
    for (const shot of seed.shots) {
      const rels = Array.isArray(shot.keyframeRels) ? shot.keyframeRels : [];
      if (rels.length > 0) {
        const ref = await takeFrame(shot, rels[0]);
        if (ref) frameCandidates.push(ref);
      } else {
        const outPath = path.join(dirs.outDir, 'plot-event-understanding', 'frames', `${shot.shotId}_mid.jpg`);
        try {
          await extractFrame(videoPath, (shot.startSec + shot.endSec) / 2, outPath);
          const abs = resolveFramePath(dirs.itemDir, structurePath, outPath);
          if (abs) {
            frameCandidates.push({
              shotId: shot.shotId,
              imageId: `${shot.shotId}:${path.basename(abs)}`,
              framePath: abs,
              frameRel: path.relative(dirs.itemDir, abs).split(path.sep).join('/'),
              timestamp: round3((shot.startSec + shot.endSec) / 2),
              sha256: await sha256File(abs),
            });
          } else {
            frameErrors.push(`FRAME_EXTRACT_OUTSIDE_ITEM:${shot.shotId}`);
          }
        } catch (err) {
          frameErrors.push(`FRAME_EXTRACT_FAILED:${shot.shotId}:${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    // 第二轮：还有额度时补第二张，优先不同镜头。
    if (frameCandidates.length < MAX_FRAMES_PER_WINDOW) {
      for (const shot of seed.shots) {
        if (frameCandidates.length >= MAX_FRAMES_PER_WINDOW) break;
        const rels = Array.isArray(shot.keyframeRels) ? shot.keyframeRels : [];
        if (rels.length < 2) continue;
        const existing = frameCandidates.find((f) => f.shotId === shot.shotId);
        const ref = await takeFrame(shot, rels[1]);
        if (ref && (!existing || ref.framePath !== existing.framePath)) frameCandidates.push(ref);
      }
    }
    const windowFrameRefs = frameCandidates.slice(0, MAX_FRAMES_PER_WINDOW);
    frameRefsTotal += windowFrameRefs.length;
    if (frameErrors.length > 0) issues.push(...frameErrors);
    if (windowFrameRefs.length === 0) {
      issues.push(`WINDOW_WITHOUT_FRAMES:${seed.windowId}`);
    }

    const windowDialogue = dialogueForWindow(seed, dialogueLines);
    const windowActors = instances
      .filter((i) => seed.shotIds.includes(i.shotId))
      .map((i) => ({
        visualInstanceId: i.visualInstanceId,
        shotId: i.shotId,
        timestamp: i.timestamp,
        visibilityStatus: String(i.visibilityStatus || 'UNKNOWN'),
        status: String(i.status || 'UNKNOWN'),
      }));
    const windowCandidates = candidates
      .filter((c) => (c.visualInstanceIds || []).some((vi) => windowActors.some((a) => a.visualInstanceId === vi)))
      .map((c) => ({ characterCandidateId: c.characterCandidateId, visualInstanceIds: c.visualInstanceIds }));

    const window: PlotWindow = {
      ...seed,
      frameRefs: windowFrameRefs,
      dialogueRefs: windowDialogue.map((d) => d.dialogueId),
      actorCandidates: windowActors,
      identityCandidates: windowCandidates,
      modelStatus: 'SUCCEEDED',
      modelRef: '',
      modelError: null,
      eventCount: 0,
    };

    if (windowFrameRefs.length === 0) {
      window.modelStatus = 'FAILED';
      window.modelError = 'NO_FRAMES';
      windows.push(window);
      continue;
    }

    const mediaParts = windowFrameRefs.map((f) => ({
      mimeType: 'image/jpeg',
      dataBase64: fs.readFileSync(f.framePath).toString('base64'),
      label: `${f.shotId}@${f.timestamp}s`,
    }));
    const prompt = buildWindowPrompt(window, structure, windowDialogue);
    try {
      modelCallCount += 1;
      const model = await invoker({
        activeRoot: ctx.activeRoot,
        systemInstruction:
          '你是视频事件观察员。只记录画面中真实可见的动作、人物、对象、状态变化和对白引用；' +
          '不写姓名、角色名、社会关系、动机、心理、因果或剧情转折。证据不足必须写 UNKNOWN。只输出 JSON。',
        prompt,
        mediaParts,
        jsonMode: true,
      });
      window.modelRef = model.engine || 'UNKNOWN_MODEL';
      modelRefs.push(window.modelRef);
      modelInfo.push({ windowId: window.windowId, engine: window.modelRef, modality: model.modality });
      const parsed = parseLooseJson<{ events?: unknown[]; relations?: unknown[] }>(model.text, 'events');
      if (!parsed || !Array.isArray(parsed.events)) {
        window.modelStatus = 'FAILED';
        window.modelError = 'MODEL_JSON_SCHEMA_INVALID';
        issues.push(`MODEL_JSON_SCHEMA_INVALID:${window.windowId}`);
      } else {
        if (Array.isArray(parsed.relations) && parsed.relations.length > 0) {
          issues.push(`PROHIBITED_RELATIONS_DROPPED:${window.windowId}`);
        }
        for (const raw of parsed.events) {
          if (!raw || typeof raw !== 'object') {
            issues.push(`EVENT_NOT_OBJECT:${window.windowId}`);
            continue;
          }
          const normalized = eventFromRaw({
            raw: raw as RawEvent,
            window,
            structure,
            shotById,
            sceneByShot,
            dialogueSet,
            viSet,
            ccSet,
          });
          issues.push(...normalized.issues);
          if (!normalized.event) continue;
          const event = normalized.event;
          event.eventId = `PEV${String(events.length + 1).padStart(3, '0')}`;
          // 模型给出的 CC 只能作为候选身份引用，不能成为正式身份。
          for (const actor of event.actors) {
            if (!actor.identityRef && ccByInstance.has(actor.actorRef)) {
              actor.identityRef = ccByInstance.get(actor.actorRef) || null;
            }
          }
          events.push(event);
          window.eventCount += 1;
        }
      }
    } catch (err) {
      window.modelStatus = 'FAILED';
      window.modelError = err instanceof Error ? err.message : String(err);
      issues.push(`MODEL_CALL_FAILED:${window.windowId}:${window.modelError}`);
    }
    windows.push(window);
  }

  // 只生成时间先后关系，不生成因果/反应/揭示/转折。
  const ordered = events.slice().sort((a, b) => (a.startSec - b.startSec) || (a.endSec - b.endSec));
  for (let i = 1; i < ordered.length; i += 1) {
    const prev = ordered[i - 1];
    const next = ordered[i];
    relations.push({
      relationId: `PREL${String(relations.length + 1).padStart(3, '0')}`,
      sourceEventId: prev.eventId,
      targetEventId: next.eventId,
      relationType: 'PRECEDES',
      evidenceRefs: [...prev.evidenceRefs, ...next.evidenceRefs],
      confidence: 0.5,
      status: 'CANDIDATE',
      note: '仅表示时间先后，不代表因果、动机或转折。',
    });
  }

  const document: PlotEventDocument = {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    itemId: ctx.itemId,
    taskId: ctx.taskId,
    runId,
    status: 'SUCCEEDED_WITH_CANDIDATES',
    source: {
      videoPath,
      videoRel: String(ctx.inputs.videoRel || path.basename(videoPath)),
      videoSha256,
      durationSec: structure.durationSec,
      hasAudio: structure.hasAudio,
      structurePath,
      scenesPath,
      dialoguePath: dialoguePath || null,
      characterPath: characterPath || null,
    },
    header: {
      itemId: ctx.itemId,
      runId,
      videoSha256,
      schemaVersion: SCHEMA_VERSION,
      promptVersion: PROMPT_VERSION,
      modelInfo,
      createdAt: new Date().toISOString(),
    },
    windows,
    events,
    relations,
    unknowns: {
      identityStatus: 'NOT_IMPLEMENTED',
      speakerStatus: 'UNKNOWN_WITHOUT_EVIDENCE',
      causalRelations: 'NOT_IMPLEMENTED',
      motivation: 'NOT_IMPLEMENTED',
      storyRole: 'NOT_IMPLEMENTED',
      modelLimitations: [
        '模型只按窗口帧观察可见动作；单帧可能漏掉快速动作。',
        'ASR 文本可能含识别噪声，不能当作逐字台词。',
        '人物身份、姓名、社会关系、动机、因果、转折均未判定。',
        '没有真实模型调用证据时，MATCH 只能视为事件提取链路，不是语义验收通过。',
      ],
    },
    validation: {
      pass: false,
      windowsCoverShots: false,
      allShotIdsValid: false,
      allSceneIdsValid: false,
      allFrameRefsValid: false,
      allDialogueRefsValid: false,
      allActorRefsValid: false,
      allEventTimesInBounds: false,
      allEventsHaveEvidence: false,
      noCausalRelations: true,
      identityNeverConfirmed: true,
      schemaValid: false,
      evidenceTraceable: false,
      issues,
    },
    lineage: {
      inputs: [
        { path: structurePath, role: 'shot-structure' },
        { path: scenesPath, role: 'scene-structure' },
        ...(dialoguePath ? [{ path: dialoguePath, role: 'dialogue-context' }] : []),
        ...(characterPath ? [{ path: characterPath, role: 'character-continuity' }] : []),
      ],
      promptVersion: PROMPT_VERSION,
      modelRefs,
      modelCallCount,
      humanReviewHistory: [],
    },
  };

  const framePaths = new Set(windows.flatMap((w) => w.frameRefs.map((f) => f.framePath)));
  document.validation = validateDocument({
    document,
    structure,
    scenes,
    shotIds,
    sceneIds,
    framePaths,
    dialogueIds: dialogueSet,
    viIds: viSet,
  });

  if (events.length === 0) {
    document.status = issues.some((i) => i.startsWith('MODEL_CALL_FAILED'))
      ? 'INSUFFICIENT_EVIDENCE'
      : 'INSUFFICIENT_EVIDENCE';
  } else if (!document.validation.pass) {
    document.status = 'NEEDS_REVIEW';
  } else {
    document.status = 'SUCCEEDED_WITH_CANDIDATES';
  }
  if (events.length === 0 && issues.some((i) => i.startsWith('MODEL_JSON_SCHEMA_INVALID'))) {
    document.status = 'FAILED';
  }

  const plotDir = path.join(dirs.outDir, 'plot-event-understanding');
  const plotPath = path.join(plotDir, 'plot_understanding.json');
  writeJson(plotPath, document);

  const skillStatus: SkillResult['status'] =
    document.status === 'SUCCEEDED_WITH_CANDIDATES'
      ? 'SUCCEEDED'
      : document.status === 'FAILED'
        ? 'FAILED'
        : document.status === 'INSUFFICIENT_EVIDENCE'
          ? 'INSUFFICIENT_EVIDENCE'
          : 'NEEDS_REVIEW';
  const confidence = events.length > 0
    ? events.reduce((sum, e) => sum + e.confidence, 0) / events.length
    : 0;
  const out = result(
    manifest,
    skillStatus,
    document.status === 'SUCCEEDED_WITH_CANDIDATES'
      ? `已从 ${windows.length} 个场景窗口提取 ${events.length} 个候选事件，全部带镜头/帧/人物/对白证据；未生成因果/动机/正式身份`
      : document.status === 'NEEDS_REVIEW'
        ? `已提取 ${events.length} 个候选事件，但有 ${document.validation.issues.length} 项引用/时间/证据问题需复核`
        : `未得到可用剧情事件：${document.validation.issues.slice(0, 3).join('；') || '无事件'}`,
    {
      ...base,
      output: {
        plotUnderstandingPath: plotPath,
        windowCount: windows.length,
        eventCount: events.length,
        relationCount: relations.length,
        issueCount: document.validation.issues.length,
        validation: document.validation,
        modelRefs,
        status: document.status,
      },
      evidence: [
        plotPath,
        structurePath,
        scenesPath,
        ...(characterPath ? [characterPath] : []),
        ...(dialoguePath ? [dialoguePath] : []),
        ...windows.flatMap((w) => w.frameRefs.slice(0, 2).map((f) => f.framePath)),
      ].filter(Boolean),
      confidence,
      humanReview: {
        required: events.length > 0,
        state: events.length > 0 ? 'pending' : 'not_required',
        note: '候选事件需人工复核；身份/动机/因果/转折未判定。',
      },
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
      modelRef: modelRefs[0],
    },
  );
  writeJson(path.join(plotDir, 'skill-plot-event-understanding.json'), { document, result: out });
  return out;
}

const manifest = manifestBase({
  skillId: REVERSE_PLOT_EVENT_SKILL_ID,
  name: '剧情事件理解（事件—人物—证据绑定）',
  version: VERSION,
  responsibility:
    '按场景窗口读取真实镜头帧、ASR 对白与人物视觉实例，调用现有多模态通道观察可见事件；后端确定性校验镜头/场景/帧/对白/人物引用，输出可版本化的事件候选与 UNKNOWN，不生成因果、动机、身份或转折。',
  domain: 'reverse-analysis',
  capabilities: [
    'reverse.plot_event_understanding',
    'reverse.event_actor_binding',
    'reverse.visual_event_evidence',
  ],
  tags: ['reverse.plot_event_understanding'],
  dependsOn: [REVERSE_SHOT_SKILL_ID, REVERSE_SCENE_SKILL_ID],
  consumes: [REVERSE_DIALOGUE_SKILL_ID, REVERSE_CHARACTER_CONTINUITY_SKILL_ID],
  inputs: {
    videoPath: { type: 'string', required: true, description: '当前作品目录内原视频绝对路径' },
    outDir: { type: 'string', required: true, description: '技能输出目录' },
    runId: { type: 'string', required: false, description: '本次运行 ID；缺省用 taskId' },
    structurePath: { type: 'string', required: false, description: '镜头结构路径；默认取上游' },
    scenesPath: { type: 'string', required: false, description: '场景结构路径；默认取上游' },
    dialoguePath: { type: 'string', required: false, description: '对白结果路径；无音轨可缺省' },
    characterPath: { type: 'string', required: false, description: '人物视觉实例路径；默认取上游' },
  },
  outputs: {
    plotUnderstandingPath: { type: 'string', required: true, description: 'plot_understanding.json 路径' },
    windowCount: { type: 'number', required: true, description: '场景窗口数' },
    eventCount: { type: 'number', required: true, description: '候选事件数' },
    relationCount: { type: 'number', required: true, description: 'PRECEDES 关系数' },
    validation: { type: 'object', required: true, description: '确定性证据校验结果' },
    status: { type: 'string', required: true, description: '候选/待复核/证据不足状态' },
  },
  applicableConditions: [
    '已有真实镜头结构和场景结构',
    '关键帧可读取或可由 ffmpeg 补齐',
    '多模态通道可用；不可用时明确 INSUFFICIENT_EVIDENCE',
  ],
  executionMethod: [
    '按场景边界切 8 镜/20 秒窗口',
    '每窗口取 4–8 张镜头帧并附 ASR 与 VI 人物候选',
    '调用现有 callStudioMultimodalAI 观察可见事件',
    '后端分配 eventId 并校验 shot/scene/frame/dialogue/VI 引用',
    '只生成 PRECEDES，过滤因果/动机/姓名/正式身份',
    '写 plot_understanding.json 与执行摘要',
  ],
  evidenceRequirements: [
    '真实镜头 structure.json',
    '真实场景 scenes.json',
    '窗口帧路径与 SHA-256',
    '对白 dialogue_context.json 可选',
    '人物 character_continuity.json 的 VI 实例',
    '原视频 SHA-256',
  ],
  handler: handle,
  metadata: {
    official: true,
    stage: 'PLOT-EVENT-V1',
    executor: 'scene-window-multimodal + deterministic-validator',
    semanticModel: 'MULTIMODAL_WINDOW_OBSERVATION',
    causalInference: 'NOT_IMPLEMENTED',
    identityConfirmation: 'NOT_IMPLEMENTED',
    deterministicValidation: true,
  },
});

export function reversePlotEventUnderstandingManifest(): SkillManifest {
  return manifest;
}

/** 测试/离线复核：按 runId 读取，不依赖 latest。 */
export function readPlotEventUnderstanding(
  activeRoot: string,
  itemId: string,
  runId: string,
): PlotEventDocument | null {
  const itemDir = path.join(path.resolve(activeRoot), '.director_reverse_lab', itemId);
  const p = path.join(itemDir, 'skills', `run_${runId}`, 'plot-event-understanding', 'plot_understanding.json');
  return readJson<PlotEventDocument>(p);
}
