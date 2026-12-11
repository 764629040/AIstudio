/**
 * P0-C3 · 官方内置技能：人物身份与跨镜头连续性分析。
 *
 * 本技能只做「确定性视觉证据层」：
 * - 从真实镜头关键帧调用本机 macOS Vision，发现人体/人脸视觉实例；
 * - 记录每个实例对应的 shot/scene/时间/帧路径/框/可见属性和颜色/特征打印证据；
 * - 组织跨镜头连续性候选，严格区分：
 *   CharacterIdentityCandidate（身份候选，不是姓名/角色）
 *   CharacterAppearanceState（某实例的外观状态）
 *   CharacterContinuityRelation（两个实例之间的连续性关系）
 * - 所有身份结论最多 CANDIDATE；没有真实人脸识别/人工确认，绝不升级为 CONFIRMED。
 *
 * 本技能不调用语义模型、不访问云端视觉 API、不读取模型配置，也不修改 P0-C2 产物。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { SceneStructure, ShotStructure } from '../../p0b/types.ts';
import {
  boxAreaRatio,
  boxCenter,
  boxTouchesFrameEdge,
  runLocalCharacterVision,
  screenRegion,
  type CharacterVisionBBox,
  type CharacterVisionPair,
  type CharacterVisionResult,
} from '../../p0b/character-vision.ts';
import type { SkillExecutionContext, SkillManifest, SkillResult } from '../skill-types.ts';
import { manifestBase, readJson, resolveItemWorkDir, result, upstreamOutput, writeJson } from './reverse-skill-common.ts';
import { assertVideoInItem } from './reverse-audio-common.ts';
import { REVERSE_SCENE_SKILL_ID } from './reverse-scene-segmentation.skill.ts';
import { REVERSE_SHOT_SKILL_ID } from './reverse-shot-boundary.skill.ts';
import { REVERSE_STORY_BEAT_SKILL_ID } from './reverse-story-beat-analysis.skill.ts';

export const REVERSE_CHARACTER_CONTINUITY_SKILL_ID = 'executable:reverse-character-continuity-analysis';
const VERSION = '1.0.0';

export type CharacterInstanceStatus = 'CANDIDATE' | 'NEEDS_REVIEW' | 'UNKNOWN';
export type CharacterIdentityStatus = 'CONFIRMED' | 'CANDIDATE' | 'NEEDS_REVIEW' | 'REJECTED' | 'UNKNOWN';
export type CharacterContinuityRelationType =
  | 'SAME_CHARACTER_CANDIDATE'
  | 'POSSIBLE_REAPPEARANCE'
  | 'APPEARANCE_CHANGE'
  | 'CLOTHING_CHANGE'
  | 'POSITION_CONTINUITY'
  | 'TEMPORAL_CONTINUITY'
  | 'IDENTITY_CONFLICT'
  | 'UNKNOWN';

export type CharacterVisibilityStatus =
  | 'HUMAN_RECT_VISIBLE'
  | 'PARTIAL_HUMAN_RECT_VISIBLE'
  | 'FACE_ONLY_VISIBLE'
  | 'TOO_SMALL'
  | 'UNKNOWN';

export type CharacterOcclusionStatus = 'PARTIAL_FRAME' | 'UNKNOWN';

export interface CharacterBoundingBox extends CharacterVisionBBox {
  coordinateSpace: 'NORMALIZED_ORIGIN_BOTTOM_LEFT';
  pixel: CharacterVisionBBox;
}

export interface CharacterAppearanceFeatures {
  source: string;
  colorHistogram: number[];
  meanRgb: [number, number, number];
  boxAspect: number;
  areaRatio: number;
  faceFeaturePrintAvailable: boolean;
  bodyFeaturePrintAvailable: boolean;
  faceCaptureQuality: number | null;
}

export interface CharacterVisibleAttributes {
  screenRegion: 'LEFT' | 'CENTER' | 'RIGHT';
  screenPosition: { x: number; y: number };
  boxAreaRatio: number;
  estimatedScale: 'SMALL' | 'MEDIUM' | 'LARGE';
  faceVisible: boolean;
  faceBox: CharacterVisionBBox | null;
  edgeContact: boolean;
  imageWidth: number;
  imageHeight: number;
}

export interface CharacterVisualInstance {
  visualInstanceId: string;
  visionRef: string;
  imageId: string;
  shotId: string;
  shotIndex: number;
  sceneId: string;
  timestamp: number;
  framePath: string;
  frameRel: string;
  frameSha256: string;
  boundingBox: CharacterBoundingBox;
  appearanceFeatures: CharacterAppearanceFeatures;
  visibleAttributes: CharacterVisibleAttributes;
  occlusionStatus: CharacterOcclusionStatus;
  visibilityStatus: CharacterVisibilityStatus;
  confidence: number;
  status: CharacterInstanceStatus;
  unknowns: string[];
  evidenceRefs: string[];
}

export interface CharacterAppearanceState {
  stateId: string;
  visualInstanceId: string;
  shotId: string;
  sceneId: string;
  timestamp: number;
  clothing: 'UNKNOWN';
  hairstyle: 'UNKNOWN';
  accessories: string[];
  bodyOrientation: 'UNKNOWN';
  pose: 'UNKNOWN';
  screenPosition: 'LEFT' | 'CENTER' | 'RIGHT';
  visibleCondition: CharacterVisibilityStatus;
  evidenceRefs: string[];
  confidence: number;
  status: CharacterInstanceStatus;
}

export interface CharacterIdentityCandidate {
  characterCandidateId: string;
  visualInstanceIds: string[];
  associatedShotIds: string[];
  identityEvidence: string[];
  contradictingEvidence: string[];
  confidence: number;
  status: CharacterIdentityStatus;
  unknowns: string[];
}

export interface CharacterContinuityRelation {
  relationId: string;
  sourceVisualInstanceId: string;
  targetVisualInstanceId: string;
  relationType: CharacterContinuityRelationType;
  evidenceRefs: string[];
  contradictingEvidence: string[];
  confidence: number;
  status: CharacterIdentityStatus;
  unknowns: string[];
  note?: string;
}

export interface CharacterContinuityDocument {
  schemaVersion: 'p0c3.character_continuity.v1';
  generatedAt: string;
  itemId: string;
  taskId: string;
  status: 'SUCCEEDED_WITH_IDENTITY_UNRESOLVED' | 'BLOCKED_CAPABILITY_UNAVAILABLE' | 'NEEDS_REVIEW';
  source: {
    videoPath: string;
    videoRel: string;
    videoSha256: string;
    durationSec: number;
    hasAudio: boolean;
    structurePath: string;
    scenesPath: string | null;
    storyPath: string | null;
    storySha256Before: string | null;
    storySha256After: string | null;
    storyReadOnly: boolean;
  };
  capability: {
    engine: string;
    version: string;
    available: boolean;
    status: 'AVAILABLE' | 'AVAILABLE_ZERO_DETECTIONS' | 'BLOCKED_CAPABILITY_UNAVAILABLE' | 'NOT_INVOKED_NO_VALID_FRAMES';
    reason: string | null;
    semanticModelUsed: false;
    cloudVisionApiUsed: false;
    externalDependencyAdded: false;
    faceIdentityRecognition: false;
    personDetection: boolean;
    notes: string[];
  };
  inputs: {
    shotCount: number;
    sceneCount: number;
    expectedFrameCount: number;
    processedFrameCount: number;
    decodedFrameCount: number;
    storyAvailable: boolean;
  };
  frames: Array<{
    imageId: string;
    shotId: string;
    frameRel: string;
    framePath: string;
    timestamp: number;
    width: number;
    height: number;
    status: 'OK' | 'FRAME_NOT_FOUND' | 'FRAME_DECODE_FAILED' | 'VISION_REQUEST_FAILED' | 'FRAME_PATH_OUTSIDE_ITEM' | 'NO_KEYFRAME';
    sha256: string | null;
    error: string | null;
  }>;
  instances: CharacterVisualInstance[];
  appearanceStates: CharacterAppearanceState[];
  identityCandidates: CharacterIdentityCandidate[];
  relations: CharacterContinuityRelation[];
  validation: {
    instanceCount: number;
    appearanceStateCount: number;
    identityCandidateCount: number;
    relationCount: number;
    allInstancesHaveFrameEvidence: boolean;
    allFramePathsExist: boolean;
    allFrameHashesValid: boolean;
    allInstanceTimesInBounds: boolean;
    bboxesValid: boolean;
    relationsValid: boolean;
    candidateRefsValid: boolean;
    evidenceTraceable: boolean;
    identityNeverConfirmed: boolean;
    candidateOnly: boolean;
    detectorAvailable: boolean;
    processedFrameCount: number;
    expectedFrameCount: number;
    frameEvidencePassRate: number;
    storyReadOnly: boolean;
    issues: string[];
  };
  unknowns: Record<string, unknown>;
  semantic: {
    status: 'NOT_IMPLEMENTED';
    modelCalled: false;
    reason: string;
    requires: string[];
  };
  evidenceRefs: string[];
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function safePath(itemDir: string, raw: unknown): string {
  const value = String(raw || '').trim();
  if (!value) return '';
  const inside = (candidate: string): boolean => candidate === itemDir || candidate.startsWith(itemDir + path.sep);
  if (path.isAbsolute(value)) {
    const abs = path.resolve(value);
    return inside(abs) ? abs : '';
  }
  // 兼容两种历史约定：相对作品目录（shots/S01.jpg）和相对反推库（ITEM/shots/S01.jpg）。
  const candidates = [
    path.resolve(itemDir, value),
    path.resolve(path.dirname(itemDir), value),
    path.resolve(itemDir, value.replace(new RegExp(`^${path.basename(itemDir)}[\\/]`), '')),
  ];
  for (const candidate of candidates) {
    if (inside(candidate) && fs.existsSync(candidate)) return candidate;
  }
  return candidates.find(inside) || '';
}

function resolveFramePath(itemDir: string, structurePath: string, raw: unknown): string {
  const value = String(raw || '').trim();
  if (!value) return '';
  const inside = (candidate: string): boolean => candidate === itemDir || candidate.startsWith(itemDir + path.sep);
  if (path.isAbsolute(value)) {
    const abs = path.resolve(value);
    return inside(abs) ? abs : '';
  }
  const withoutItem = value.replace(new RegExp(`^${path.basename(itemDir)}[\\/]`), '');
  const structureDir = path.dirname(structurePath);
  const candidates = [
    path.resolve(itemDir, value),
    path.resolve(itemDir, withoutItem),
    path.resolve(structureDir, withoutItem),
    path.resolve(structureDir, 'shots', path.basename(value)),
    path.resolve(path.dirname(itemDir), value),
  ];
  for (const candidate of candidates) {
    if (inside(candidate) && fs.existsSync(candidate)) return candidate;
  }
  return candidates.find(inside) || '';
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

function frameTimestamp(shot: { startSec: number; endSec: number; durationSec: number }, frameRel: string): number {
  const name = path.basename(frameRel).toLowerCase();
  if (name.includes('_in')) return round3(shot.startSec + Math.min(0.35, shot.durationSec * 0.2));
  if (name.includes('_out')) return round3(shot.endSec - Math.min(0.35, shot.durationSec * 0.2));
  return round3(shot.startSec + shot.durationSec * 0.5);
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/** Vision 的框可能因像素取整略微越过画面边界；裁剪到 [0,1] 是画面坐标修正，不是补框。 */
function clipNormalizedBox(box: CharacterVisionBBox): CharacterVisionBBox {
  const x = Math.max(0, Math.min(1, box.x));
  const y = Math.max(0, Math.min(1, box.y));
  const width = Math.max(0, Math.min(1 - x, box.width));
  const height = Math.max(0, Math.min(1 - y, box.height));
  return { x, y, width, height };
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na <= 0 || nb <= 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

export function createFeaturePairIndex(pairs: CharacterVisionPair[]): Map<string, CharacterVisionPair> {
  const map = new Map<string, CharacterVisionPair>();
  for (const pair of pairs) {
    if (!pair.a || !pair.b) continue;
    map.set(pairKey(pair.a, pair.b), pair);
  }
  return map;
}

export interface ContinuityAssociationResult {
  relations: CharacterContinuityRelation[];
  identityCandidates: CharacterIdentityCandidate[];
}

interface AppearanceComparison {
  distance: number | null;
  similarity: number;
  basis: 'FACE_FEATURE_PRINT' | 'BODY_FEATURE_PRINT' | 'COLOR_HISTOGRAM_FALLBACK' | 'NONE';
  faceDistance: number | null;
  bodyDistance: number | null;
}

function compareAppearance(
  a: CharacterVisualInstance,
  b: CharacterVisualInstance,
  pairIndex: Map<string, CharacterVisionPair>,
): AppearanceComparison {
  const pair = pairIndex.get(pairKey(a.visionRef, b.visionRef));
  const faceDistance =
    pair && typeof pair.faceDistance === 'number' && a.appearanceFeatures.faceFeaturePrintAvailable && b.appearanceFeatures.faceFeaturePrintAvailable
      ? pair.faceDistance
      : null;
  const bodyDistance =
    pair && typeof pair.bodyDistance === 'number' && a.appearanceFeatures.bodyFeaturePrintAvailable && b.appearanceFeatures.bodyFeaturePrintAvailable
      ? pair.bodyDistance
      : null;
  if (faceDistance !== null) {
    return {
      distance: faceDistance,
      similarity: clamp01(1 - faceDistance),
      basis: 'FACE_FEATURE_PRINT',
      faceDistance,
      bodyDistance,
    };
  }
  if (bodyDistance !== null) {
    return {
      distance: bodyDistance,
      similarity: clamp01(1 - bodyDistance),
      basis: 'BODY_FEATURE_PRINT',
      faceDistance,
      bodyDistance,
    };
  }
  const colorSim = cosineSimilarity(a.appearanceFeatures.colorHistogram, b.appearanceFeatures.colorHistogram);
  return {
    distance: clamp01(1 - colorSim),
    similarity: clamp01(colorSim),
    basis: 'COLOR_HISTOGRAM_FALLBACK',
    faceDistance,
    bodyDistance,
  };
}

function relationStatusFor(score: number, conflict: boolean): CharacterIdentityStatus {
  if (conflict) return 'NEEDS_REVIEW';
  return 'CANDIDATE';
}

/**
 * 跨镜头连续性候选。
 *
 * 证据来源只有：
 * - Vision 人脸/人体裁剪的特征打印距离；
 * - 颜色直方图（仅候选排序补充）；
 * - 时间差、同场景、画面位置、相对大小。
 *
 * 从不把外观相似度当身份；所有 SAME_CHARACTER 最多 CANDIDATE。
 */
export function associateCharacterInstances(
  instances: CharacterVisualInstance[],
  pairs: CharacterVisionPair[] = [],
): ContinuityAssociationResult {
  const pairIndex = createFeaturePairIndex(pairs);
  const byId = new Map(instances.map((i) => [i.visualInstanceId, i]));
  const candidates: Array<{
    source: CharacterVisualInstance;
    target: CharacterVisualInstance;
    comparison: AppearanceComparison;
    score: number;
    gap: number;
    sameScene: boolean;
    adjacent: boolean;
    positionDelta: number;
    relationType: CharacterContinuityRelationType;
    status: CharacterIdentityStatus;
    conflict: boolean;
    note?: string;
  }> = [];

  for (let i = 0; i < instances.length; i += 1) {
    const a = instances[i];
    for (let j = i + 1; j < instances.length; j += 1) {
      const b = instances[j];
      if (a.visualInstanceId === b.visualInstanceId) continue;
      // 同一镜头的两个实例不能凭外观合并成“同一人物”；只保留为歧义证据。
      if (a.shotId === b.shotId) continue;
      const gap = Math.abs(a.timestamp - b.timestamp);
      const sameScene = a.sceneId !== 'UNKNOWN' && a.sceneId === b.sceneId;
      const adjacent = Math.abs(a.shotIndex - b.shotIndex) <= 1;
      const ca = boxCenter(a.boundingBox);
      const cb = boxCenter(b.boundingBox);
      const positionDelta = Math.sqrt((ca.x - cb.x) ** 2 + (ca.y - cb.y) ** 2);
      const comparison = compareAppearance(a, b, pairIndex);
      const temporalScore = 1 / (1 + gap / 3);
      const sceneScore = sameScene ? 1 : 0.45;
      const positionScore = 1 - Math.min(1, positionDelta);
      const score = round4(
        0.55 * comparison.similarity +
        0.2 * sceneScore +
        0.15 * temporalScore +
        0.1 * positionScore,
      );

      let relationType: CharacterContinuityRelationType | null = null;
      let status: CharacterIdentityStatus = 'UNKNOWN';
      let conflict = false;
      let note: string | undefined;

      const faceStrong = comparison.basis === 'FACE_FEATURE_PRINT' && comparison.distance !== null && comparison.distance <= 0.36;
      const facePossible = comparison.basis === 'FACE_FEATURE_PRINT' && comparison.distance !== null && comparison.distance <= 0.5;
      const bodyStrong = comparison.basis === 'BODY_FEATURE_PRINT' && comparison.distance !== null && comparison.distance <= 0.42;
      const bodyPossible = comparison.basis === 'BODY_FEATURE_PRINT' && comparison.distance !== null && comparison.distance <= 0.55;

      const identityEligible =
        a.visibilityStatus !== 'TOO_SMALL' &&
        b.visibilityStatus !== 'TOO_SMALL' &&
        a.visibilityStatus !== 'UNKNOWN' &&
        b.visibilityStatus !== 'UNKNOWN';
      if (faceStrong && identityEligible) {
        relationType = 'SAME_CHARACTER_CANDIDATE';
        status = relationStatusFor(score, false);
        note = '人脸特征打印距离低，但人脸识别/人工确认未执行；只能作为候选。';
      } else if (faceStrong && !identityEligible) {
        relationType = 'UNKNOWN';
        status = 'UNKNOWN';
        note = '人脸特征接近，但至少一方过小/不可识别，禁止进入身份候选。';
      } else if (facePossible) {
        relationType = 'POSSIBLE_REAPPEARANCE';
        status = 'CANDIDATE';
        note = '人脸特征有一定相似性，但角度/光线/遮挡未排除；保留为可能重现。';
      } else if (bodyStrong && adjacent && sameScene) {
        relationType = 'POSITION_CONTINUITY';
        status = 'CANDIDATE';
        note = '人体裁剪视觉特征接近且同场景邻镜；可能是服装/构图相似，不是身份确认。';
      } else if (bodyPossible && adjacent) {
        relationType = 'POSITION_CONTINUITY';
        status = 'CANDIDATE';
        note = '邻镜人体特征中等相似；保留候选。';
      } else if (sameScene && adjacent && positionDelta <= 0.3) {
        relationType = 'POSITION_CONTINUITY';
        status = 'CANDIDATE';
        note = '同场景邻镜画面位置连续；只是位置证据，不是身份证据。';
      }

      if (
        relationType &&
        comparison.basis === 'FACE_FEATURE_PRINT' &&
        comparison.distance !== null &&
        comparison.distance <= 0.36 &&
        comparison.bodyDistance !== null &&
        comparison.bodyDistance >= 0.65
      ) {
        conflict = true;
        status = 'NEEDS_REVIEW';
        candidates.push({
          source: a,
          target: b,
          comparison,
          score,
          gap,
          sameScene,
          adjacent,
          positionDelta,
          relationType: 'APPEARANCE_CHANGE',
          status: 'NEEDS_REVIEW',
          conflict: true,
          note: '人脸特征接近但人体裁剪差异大；可能是服装/光照/角度变化，也可能是不同人物，需人工复核。',
        });
      }

      if (
        comparison.basis === 'FACE_FEATURE_PRINT' &&
        comparison.distance !== null &&
        comparison.distance >= 0.7 &&
        sameScene &&
        adjacent &&
        positionDelta <= 0.3
      ) {
        relationType = 'IDENTITY_CONFLICT';
        status = 'NEEDS_REVIEW';
        conflict = true;
        note = '同场景邻镜位置接近但人脸特征差异大；存在身份冲突，不能合并。';
      }

      if (!relationType && comparison.basis === 'COLOR_HISTOGRAM_FALLBACK' && comparison.similarity >= 0.9 && adjacent) {
        relationType = 'UNKNOWN';
        status = 'UNKNOWN';
        note = '只有颜色直方图，缺少可比较的人脸/人体特征；不推断身份。';
      }

      if (relationType) {
        candidates.push({
          source: a,
          target: b,
          comparison,
          score,
          gap,
          sameScene,
          adjacent,
          positionDelta,
          relationType,
          status,
          conflict,
          note,
        });
      }
    }
  }

  // 限制每个实例的候选数量，避免人群场景产生不可读的关系爆炸；排序依据是证据分数而非身份结论。
  const perInstance = new Map<string, number>();
  const kept: typeof candidates = [];
  const sorted = candidates.sort((a, b) => b.score - a.score);
  for (const c of sorted) {
    const n1 = perInstance.get(c.source.visualInstanceId) || 0;
    const n2 = perInstance.get(c.target.visualInstanceId) || 0;
    const isStrong = c.relationType === 'SAME_CHARACTER_CANDIDATE' || c.status === 'NEEDS_REVIEW';
    if (!isStrong && (n1 >= 2 || n2 >= 2)) continue;
    kept.push(c);
    perInstance.set(c.source.visualInstanceId, n1 + 1);
    perInstance.set(c.target.visualInstanceId, n2 + 1);
  }

  const relations: CharacterContinuityRelation[] = kept.map((c, index) => ({
    relationId: `CR${String(index + 1).padStart(2, '0')}`,
    sourceVisualInstanceId: c.source.visualInstanceId,
    targetVisualInstanceId: c.target.visualInstanceId,
    relationType: c.relationType,
    evidenceRefs: [
      `frame:${c.source.framePath}`,
      `frame:${c.target.framePath}`,
      `shot:${c.source.shotId}`,
      `shot:${c.target.shotId}`,
      `appearance:basis:${c.comparison.basis}`,
      `appearance:distance:${c.comparison.distance === null ? 'UNKNOWN' : round4(c.comparison.distance)}`,
      `time:gapSec:${round3(c.gap)}`,
      `scene:same:${c.sameScene}`,
      `position:delta:${round4(c.positionDelta)}`,
    ],
    contradictingEvidence: c.conflict
      ? [`appearance:bodyDistance:${c.comparison.bodyDistance === null ? 'UNKNOWN' : round4(c.comparison.bodyDistance)}`]
      : [],
    confidence: round4(Math.max(0.2, Math.min(0.62, c.score))),
    status: c.status,
    unknowns: [
      'TRUE_IDENTITY',
      'NAME',
      'SOCIAL_RELATION',
      'STORY_ROLE',
      'MOTIVE',
      ...(c.comparison.basis === 'FACE_FEATURE_PRINT' ? [] : ['FACE_RECOGNITION_UNAVAILABLE']),
      ...(c.conflict ? ['EVIDENCE_CONFLICT'] : []),
    ],
    ...(c.note ? { note: c.note } : {}),
  }));

  // 身份候选只由“人脸特征强相似 + 跨镜头”的关系连通分量产生；人体/颜色不进入身份聚类。
  const parent = new Map<string, string>();
  for (const i of instances) parent.set(i.visualInstanceId, i.visualInstanceId);
  const find = (x: string): string => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let cur = x;
    while (parent.get(cur) !== cur) {
      const next = parent.get(cur)!;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const union = (a: string, b: string): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };
  for (const rel of relations) {
    if (rel.relationType !== 'SAME_CHARACTER_CANDIDATE') continue;
    if (rel.status === 'CONFIRMED') continue;
    union(rel.sourceVisualInstanceId, rel.targetVisualInstanceId);
  }
  const groups = new Map<string, string[]>();
  for (const i of instances) {
    const root = find(i.visualInstanceId);
    const list = groups.get(root) || [];
    list.push(i.visualInstanceId);
    groups.set(root, list);
  }
  const identityCandidates: CharacterIdentityCandidate[] = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const ids = list.sort();
    const rels = relations.filter(
      (r) =>
        r.relationType === 'SAME_CHARACTER_CANDIDATE' &&
        ids.includes(r.sourceVisualInstanceId) &&
        ids.includes(r.targetVisualInstanceId),
    );
    const conflicts = relations.filter(
      (r) =>
        (r.relationType === 'APPEARANCE_CHANGE' || r.relationType === 'IDENTITY_CONFLICT') &&
        ids.includes(r.sourceVisualInstanceId) &&
        ids.includes(r.targetVisualInstanceId),
    );
    const score = rels.length
      ? rels.reduce((sum, r) => sum + r.confidence, 0) / rels.length
      : 0;
    identityCandidates.push({
      characterCandidateId: `CC${String(identityCandidates.length + 1).padStart(2, '0')}`,
      visualInstanceIds: ids,
      associatedShotIds: [...new Set(ids.map((id) => byId.get(id)!.shotId))].sort(),
      identityEvidence: rels.map(
        (r) => `${r.relationId}:${r.relationType}@${r.confidence};${r.evidenceRefs.find((e) => e.startsWith('appearance:distance')) || 'distance=UNKNOWN'}`,
      ),
      contradictingEvidence: conflicts.flatMap((r) => [`${r.relationId}:${r.relationType}`, ...r.contradictingEvidence]),
      confidence: round4(Math.max(0.2, Math.min(0.59, score))),
      status: conflicts.length ? 'NEEDS_REVIEW' : 'CANDIDATE',
      unknowns: [
        'TRUE_IDENTITY',
        'PERSON_NAME',
        'SOCIAL_RELATION',
        'STORY_ROLE',
        'MOTIVE',
        'FACE_RECOGNITION_UNAVAILABLE',
        'MANUAL_CONFIRMATION_REQUIRED',
      ],
    });
  }

  return { relations, identityCandidates };
}

export interface CharacterGraphValidation {
  pass: boolean;
  issues: string[];
  candidateRefsValid: boolean;
  relationsValid: boolean;
  evidenceTraceable: boolean;
}

/** 结构校验：非法实例引用、非法时间/框、重复关系、身份候选被冒充 CONFIRMED。 */
export function validateCharacterContinuityGraph(params: {
  instances: CharacterVisualInstance[];
  identityCandidates: CharacterIdentityCandidate[];
  relations: CharacterContinuityRelation[];
  durationSec?: number;
}): CharacterGraphValidation {
  const issues: string[] = [];
  const ids = new Set<string>();
  const shotIds = new Set<string>();
  let evidenceTraceable = true;
  for (const i of params.instances) {
    if (!i.visualInstanceId) issues.push('INSTANCE_WITHOUT_ID');
    if (ids.has(i.visualInstanceId)) issues.push(`DUPLICATE_INSTANCE_ID:${i.visualInstanceId}`);
    ids.add(i.visualInstanceId);
    shotIds.add(i.shotId);
    if (!i.shotId) issues.push(`INSTANCE_WITHOUT_SHOT:${i.visualInstanceId}`);
    if (!i.framePath) issues.push(`INSTANCE_WITHOUT_FRAME:${i.visualInstanceId}`);
    if (!Number.isFinite(i.timestamp) || i.timestamp < -0.01) issues.push(`INVALID_TIMESTAMP:${i.visualInstanceId}`);
    if (params.durationSec !== undefined && i.timestamp > params.durationSec + 0.01) {
      issues.push(`TIME_OUT_OF_BOUNDS:${i.visualInstanceId}`);
    }
    const b = i.boundingBox;
    if (
      !Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.width) || !Number.isFinite(b.height) ||
      b.x < -0.001 || b.y < -0.001 || b.width <= 0 || b.height <= 0 ||
      b.x + b.width > 1.001 || b.y + b.height > 1.001
    ) {
      issues.push(`INVALID_BBOX:${i.visualInstanceId}`);
    }
    if (i.evidenceRefs.length === 0) issues.push(`INSTANCE_WITHOUT_EVIDENCE:${i.visualInstanceId}`);
    const frameRef = i.evidenceRefs.find((r) => r.startsWith('frame:') && !r.startsWith('frame:sha256:'));
    if (!frameRef || !fs.existsSync(frameRef.slice('frame:'.length))) {
      issues.push(`EVIDENCE_FRAME_NOT_TRACEABLE:${i.visualInstanceId}`);
      evidenceTraceable = false;
    }
    if (!i.evidenceRefs.includes(`shot:${i.shotId}`)) {
      issues.push(`EVIDENCE_SHOT_NOT_TRACEABLE:${i.visualInstanceId}`);
      evidenceTraceable = false;
    }
  }

  let relationsValid = true;
  const seenRelations = new Set<string>();
  for (const r of params.relations) {
    if (!ids.has(r.sourceVisualInstanceId)) {
      issues.push(`MISSING_SOURCE:${r.relationId}:${r.sourceVisualInstanceId}`);
      relationsValid = false;
    }
    if (!ids.has(r.targetVisualInstanceId)) {
      issues.push(`MISSING_TARGET:${r.relationId}:${r.targetVisualInstanceId}`);
      relationsValid = false;
    }
    if (r.sourceVisualInstanceId === r.targetVisualInstanceId) {
      issues.push(`SELF_REFERENCE:${r.relationId}`);
      relationsValid = false;
    }
    const key = `${r.sourceVisualInstanceId}|${r.targetVisualInstanceId}|${r.relationType}`;
    if (seenRelations.has(key)) {
      issues.push(`DUPLICATE_RELATION:${r.relationId}`);
      relationsValid = false;
    }
    seenRelations.add(key);
    if (!Number.isFinite(r.confidence) || r.confidence < 0 || r.confidence > 1) {
      issues.push(`INVALID_RELATION_CONFIDENCE:${r.relationId}`);
    }
    if (r.status === 'CONFIRMED' && r.relationType !== 'TEMPORAL_CONTINUITY') {
      issues.push(`RELATION_IDENTITY_CONFIRMED:${r.relationId}`);
      relationsValid = false;
    }
  }

  let candidateRefsValid = true;
  const candidateIds = new Set<string>();
  for (const c of params.identityCandidates) {
    if (candidateIds.has(c.characterCandidateId)) issues.push(`DUPLICATE_CANDIDATE_ID:${c.characterCandidateId}`);
    candidateIds.add(c.characterCandidateId);
    if (c.visualInstanceIds.length < 2) issues.push(`CANDIDATE_TOO_SMALL:${c.characterCandidateId}`);
    for (const id of c.visualInstanceIds) {
      if (!ids.has(id)) {
        issues.push(`MISSING_CANDIDATE_INSTANCE:${c.characterCandidateId}:${id}`);
        candidateRefsValid = false;
      }
    }
    if (c.status === 'CONFIRMED') {
      issues.push(`IDENTITY_CONFIRMED_WITHOUT_FACE_RECOGNITION:${c.characterCandidateId}`);
      candidateRefsValid = false;
    }
  }

  return {
    pass: issues.length === 0,
    issues,
    candidateRefsValid,
    relationsValid,
    evidenceTraceable,
  };
}

function buildAppearanceState(instance: CharacterVisualInstance): CharacterAppearanceState {
  return {
    stateId: `AS${instance.visualInstanceId.replace(/^VI/, '')}`,
    visualInstanceId: instance.visualInstanceId,
    shotId: instance.shotId,
    sceneId: instance.sceneId,
    timestamp: instance.timestamp,
    clothing: 'UNKNOWN',
    hairstyle: 'UNKNOWN',
    accessories: [],
    bodyOrientation: 'UNKNOWN',
    pose: 'UNKNOWN',
    screenPosition: instance.visibleAttributes.screenRegion,
    visibleCondition: instance.visibilityStatus,
    evidenceRefs: instance.evidenceRefs,
    confidence: instance.confidence,
    status: instance.status,
  };
}

async function handle(ctx: SkillExecutionContext): Promise<SkillResult> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const base = {
    skillId: REVERSE_CHARACTER_CONTINUITY_SKILL_ID,
    version: VERSION,
    startedAt,
    inputSummary: {
      keys: ['video', 'shots', 'scenes', 'story?'],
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
  const story = upstreamOutput(ctx, REVERSE_STORY_BEAT_SKILL_ID);
  const structurePath = safePath(dirs.itemDir, ctx.inputs.structurePath || shot?.structurePath);
  const scenesPath = safePath(dirs.itemDir, ctx.inputs.scenesPath || scene?.scenesPath);
  const storyPath = safePath(dirs.itemDir, ctx.inputs.storyPath || story?.storyPath);
  const structure = structurePath ? readJson<ShotStructure>(structurePath) : null;
  if (!structure || !Array.isArray(structure.shots) || structure.shots.length === 0) {
    return result(manifest, 'FAILED', '没有有效镜头结构，无法建立人物视觉实例的镜头/时间归属', {
      ...base,
      output: { characterPath: null, instanceCount: 0, identityCandidateCount: 0, relationCount: 0 },
      evidence: structurePath ? [structurePath] : [],
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }
  const scenes = scenesPath ? readJson<SceneStructure>(scenesPath) : null;
  const sceneByShot = new Map<string, string>();
  for (const sc of scenes?.scenes || []) for (const shotId of sc.shotIds) sceneByShot.set(shotId, sc.sceneId);
  const storyShaBefore = storyPath && fs.existsSync(storyPath) ? await sha256File(storyPath) : null;
  const videoSha256 = await sha256File(videoPath);

  const expectedFrames: Array<{
    imageId: string;
    shotId: string;
    shotIndex: number;
    frameRel: string;
    framePath: string;
    timestamp: number;
  }> = [];
  const frameEntries: CharacterContinuityDocument['frames'] = [];
  const frameErrors: Array<{ shotId: string; frameRel: string; status: string; error: string }> = [];

  for (const s of structure.shots) {
    const rels = Array.isArray(s.keyframeRels) ? s.keyframeRels : [];
    if (rels.length === 0) {
      frameErrors.push({ shotId: s.shotId, frameRel: '', status: 'NO_KEYFRAME', error: '镜头没有有效关键帧' });
      frameEntries.push({
        imageId: `${s.shotId}:none`,
        shotId: s.shotId,
        frameRel: '',
        framePath: '',
        timestamp: round3(s.startSec + s.durationSec / 2),
        width: 0,
        height: 0,
        status: 'NO_KEYFRAME',
        sha256: null,
        error: '镜头没有有效关键帧',
      });
      continue;
    }
    for (const rel of rels) {
      const abs = resolveFramePath(dirs.itemDir, structurePath, rel);
      const timestamp = frameTimestamp(s, rel);
      if (!abs) {
        frameErrors.push({ shotId: s.shotId, frameRel: rel, status: 'FRAME_PATH_OUTSIDE_ITEM', error: '关键帧路径越出当前作品目录' });
        frameEntries.push({
          imageId: `${s.shotId}:${path.basename(rel)}`,
          shotId: s.shotId,
          frameRel: rel,
          framePath: '',
          timestamp,
          width: 0,
          height: 0,
          status: 'FRAME_PATH_OUTSIDE_ITEM',
          sha256: null,
          error: '关键帧路径越出当前作品目录',
        });
        continue;
      }
      if (!fs.existsSync(abs) || fs.statSync(abs).size <= 0) {
        frameErrors.push({ shotId: s.shotId, frameRel: rel, status: 'FRAME_NOT_FOUND', error: '关键帧文件不存在或为空' });
        frameEntries.push({
          imageId: `${s.shotId}:${path.basename(rel)}`,
          shotId: s.shotId,
          frameRel: rel,
          framePath: abs,
          timestamp,
          width: 0,
          height: 0,
          status: 'FRAME_NOT_FOUND',
          sha256: null,
          error: '关键帧文件不存在或为空',
        });
        continue;
      }
      const imageId = `${s.shotId}:${path.basename(rel)}`;
      expectedFrames.push({
        imageId,
        shotId: s.shotId,
        shotIndex: s.index,
        frameRel: rel,
        framePath: abs,
        timestamp,
      });
    }
  }

  const forceDetectorUnavailable = process.env.P0C3_FORCE_DETECTOR_UNAVAILABLE === '1';
  let vision: CharacterVisionResult | null = null;
  if (!forceDetectorUnavailable && expectedFrames.length > 0) {
    vision = await runLocalCharacterVision(
      expectedFrames.map((f) => ({ imageId: f.imageId, path: f.framePath })),
    );
  }

  const capabilityStatus: CharacterContinuityDocument['capability']['status'] = forceDetectorUnavailable
    ? 'BLOCKED_CAPABILITY_UNAVAILABLE'
    : expectedFrames.length === 0
      ? 'NOT_INVOKED_NO_VALID_FRAMES'
      : vision?.available
        ? 'AVAILABLE'
        : 'BLOCKED_CAPABILITY_UNAVAILABLE';
  const capabilityReason = forceDetectorUnavailable
    ? 'P0C3_FORCE_DETECTOR_UNAVAILABLE=1：测试/运维故障注入，未调用检测器'
    : expectedFrames.length === 0
      ? '没有可读取的关键帧，未调用人物检测器'
      : vision?.available
        ? null
        : String(vision?.reason || 'DETECTOR_UNAVAILABLE');

  const frameShaByPath = new Map<string, string>();
  for (const frame of expectedFrames) {
    if (!frameShaByPath.has(frame.framePath)) {
      frameShaByPath.set(frame.framePath, await sha256File(frame.framePath));
    }
  }

  const instances: CharacterVisualInstance[] = [];
  let processedFrameCount = 0;
  let decodedFrameCount = 0;
  let zeroDetectionFrameCount = 0;
  const visionByImage = new Map<string, NonNullable<CharacterVisionResult>['images'][number]>();
  if (vision?.available) {
    for (const image of vision.images) visionByImage.set(image.imageId, image);
  }

  for (const frame of expectedFrames) {
    const image = visionByImage.get(frame.imageId);
    const sha = frameShaByPath.get(frame.framePath) || null;
    if (!image) {
      frameEntries.push({
        imageId: frame.imageId,
        shotId: frame.shotId,
        frameRel: frame.frameRel,
        framePath: frame.framePath,
        timestamp: frame.timestamp,
        width: 0,
        height: 0,
        status: capabilityStatus === 'BLOCKED_CAPABILITY_UNAVAILABLE' ? 'VISION_REQUEST_FAILED' : 'FRAME_DECODE_FAILED',
        sha256: sha,
        error: capabilityStatus === 'BLOCKED_CAPABILITY_UNAVAILABLE' ? '人物检测器不可用，未对帧执行检测' : '没有检测结果',
      });
      if (capabilityStatus === 'BLOCKED_CAPABILITY_UNAVAILABLE') {
        frameErrors.push({ shotId: frame.shotId, frameRel: frame.frameRel, status: 'VISION_REQUEST_FAILED', error: '人物检测器不可用' });
      }
      continue;
    }
    processedFrameCount += 1;
    if (image.status !== 'OK') {
      const status = image.status;
      frameEntries.push({
        imageId: frame.imageId,
        shotId: frame.shotId,
        frameRel: frame.frameRel,
        framePath: frame.framePath,
        timestamp: frame.timestamp,
        width: image.width,
        height: image.height,
        status,
        sha256: sha,
        error: image.error || status,
      });
      frameErrors.push({ shotId: frame.shotId, frameRel: frame.frameRel, status, error: image.error || status });
      continue;
    }
    decodedFrameCount += 1;
    if (image.detections.length === 0) zeroDetectionFrameCount += 1;
    frameEntries.push({
      imageId: frame.imageId,
      shotId: frame.shotId,
      frameRel: frame.frameRel,
      framePath: frame.framePath,
      timestamp: frame.timestamp,
      width: image.width,
      height: image.height,
      status: 'OK',
      sha256: sha,
      error: null,
    });

    for (const detection of image.detections) {
      const b = clipNormalizedBox(detection.bbox);
      const area = boxAreaRatio(b);
      const edge = boxTouchesFrameEdge(b);
      const visibility: CharacterVisibilityStatus =
        area < 0.012
          ? 'TOO_SMALL'
          : detection.kind === 'FACE_ONLY'
            ? 'FACE_ONLY_VISIBLE'
            : edge
              ? 'PARTIAL_HUMAN_RECT_VISIBLE'
              : 'HUMAN_RECT_VISIBLE';
      const status: CharacterInstanceStatus =
        detection.confidence < 0.4 || area < 0.012 ? 'NEEDS_REVIEW' : 'CANDIDATE';
      const pixelBox = {
        x: round3(b.x * image.width),
        y: round3((1 - (b.y + b.height)) * image.height),
        width: round3(b.width * image.width),
        height: round3(b.height * image.height),
      };
      const evidenceRefs = [
        `frame:${frame.framePath}`,
        `frame:sha256:${sha || 'UNKNOWN'}`,
        `shot:${frame.shotId}`,
        `scene:${sceneByShot.get(frame.shotId) || 'UNKNOWN'}`,
        `video:sha256:${videoSha256}`,
        `detector:macos-vision:${detection.source}`,
      ];
      const unknowns = [
        'TRUE_IDENTITY',
        'PERSON_NAME',
        'SOCIAL_RELATION',
        'STORY_ROLE',
        'MOTIVE',
        'BODY_ORIENTATION',
        'POSE',
        'OCCLUSION_DETAIL',
        'CLOTHING_ATTRIBUTE',
        'HAIRSTYLE_ATTRIBUTE',
        'ACCESSORY_ATTRIBUTE',
        ...(detection.faceVisible ? [] : ['FACE_NOT_VISIBLE']),
        ...(area < 0.012 ? ['TOO_SMALL'] : []),
        ...(edge ? ['PARTIAL_FRAME'] : []),
        ...(detection.confidence < 0.4 ? ['LOW_DETECTION_CONFIDENCE'] : []),
        ...(detection.faceFeaturePrintAvailable || detection.bodyFeaturePrintAvailable ? [] : ['FEATURE_PRINT_UNAVAILABLE']),
      ];
      instances.push({
        visualInstanceId: `VI${String(instances.length + 1).padStart(3, '0')}`,
        visionRef: `${frame.imageId}:${detection.detectionId}`,
        imageId: frame.imageId,
        shotId: frame.shotId,
        shotIndex: frame.shotIndex,
        sceneId: sceneByShot.get(frame.shotId) || 'UNKNOWN',
        timestamp: frame.timestamp,
        framePath: frame.framePath,
        frameRel: frame.frameRel,
        frameSha256: sha || 'UNKNOWN',
        boundingBox: {
          x: round4(b.x),
          y: round4(b.y),
          width: round4(b.width),
          height: round4(b.height),
          coordinateSpace: 'NORMALIZED_ORIGIN_BOTTOM_LEFT',
          pixel: pixelBox,
        },
        appearanceFeatures: {
          source: 'MACOS_VISION_CROP_COLOR_AND_FEATURE_PRINT',
          colorHistogram: detection.colorHistogram,
          meanRgb: detection.meanRgb,
          boxAspect: b.height > 0 ? round4(b.width / b.height) : 0,
          areaRatio: round4(area),
          faceFeaturePrintAvailable: detection.faceFeaturePrintAvailable,
          bodyFeaturePrintAvailable: detection.bodyFeaturePrintAvailable,
          faceCaptureQuality: detection.faceCaptureQuality ?? null,
        },
        visibleAttributes: {
          screenRegion: screenRegion(b),
          screenPosition: {
            x: round4(b.x + b.width / 2),
            y: round4(b.y + b.height / 2),
          },
          boxAreaRatio: round4(area),
          estimatedScale: area < 0.03 ? 'SMALL' : area < 0.15 ? 'MEDIUM' : 'LARGE',
          faceVisible: detection.faceVisible,
          faceBox: detection.faceBox || null,
          edgeContact: edge,
          imageWidth: image.width,
          imageHeight: image.height,
        },
        occlusionStatus: edge ? 'PARTIAL_FRAME' : 'UNKNOWN',
        visibilityStatus: visibility,
        confidence: round4(detection.confidence),
        status,
        unknowns,
        evidenceRefs,
      });
    }
  }

  // 无检测器/检测器失败时仍允许合法空结果，但绝不能补人物实例。
  const association =
    instances.length > 0
      ? associateCharacterInstances(instances, vision?.featurePairs || [])
      : { relations: [], identityCandidates: [] };

  const graphValidation = validateCharacterContinuityGraph({
    instances,
    identityCandidates: association.identityCandidates,
    relations: association.relations,
    durationSec: structure.durationSec,
  });

  const allFramePathsExist = instances.every((i) => fs.existsSync(i.framePath));
  const allFrameHashesValid = instances.every((i) => {
    if (i.frameSha256 === 'UNKNOWN') return false;
    return frameShaByPath.get(i.framePath) === i.frameSha256;
  });
  const shotById = new Map(structure.shots.map((s) => [s.shotId, s]));
  const allInstanceTimesInBounds = instances.every((i) => {
    const s = shotById.get(i.shotId);
    if (!s) return false;
    return i.timestamp >= s.startSec - 0.05 && i.timestamp <= s.endSec + 0.05 && i.timestamp <= structure.durationSec + 0.01;
  });
  const appearanceStates = instances.map(buildAppearanceState);
  const storyReadOnly = storyShaBefore === null ? true : storyPath !== null && fs.existsSync(storyPath) && (await sha256File(storyPath)) === storyShaBefore;
  const frameEvidencePassRate = expectedFrames.length > 0 ? round4(decodedFrameCount / expectedFrames.length) : 0;
  const identityNeverConfirmed =
    association.identityCandidates.every((c) => c.status !== 'CONFIRMED') &&
    association.relations.every((r) => r.status !== 'CONFIRMED' || r.relationType === 'TEMPORAL_CONTINUITY');
  const candidateOnly = association.identityCandidates.every((c) => c.status === 'CANDIDATE' || c.status === 'NEEDS_REVIEW' || c.status === 'UNKNOWN');

  const issues = [
    ...graphValidation.issues,
    ...(allFramePathsExist ? [] : ['FRAME_PATH_NOT_FOUND']),
    ...(allFrameHashesValid ? [] : ['FRAME_HASH_MISMATCH']),
    ...(allInstanceTimesInBounds ? [] : ['INSTANCE_TIME_OUT_OF_BOUNDS']),
    ...(storyReadOnly ? [] : ['P0C2_STORY_MUTATED']),
    ...frameErrors.map((e) => `${e.status}:${e.shotId}:${e.frameRel}`),
  ];
  const documentStatus: CharacterContinuityDocument['status'] =
    capabilityStatus === 'BLOCKED_CAPABILITY_UNAVAILABLE'
      ? 'BLOCKED_CAPABILITY_UNAVAILABLE'
      : issues.length > 0
        ? 'NEEDS_REVIEW'
        : 'SUCCEEDED_WITH_IDENTITY_UNRESOLVED';

  const document: CharacterContinuityDocument = {
    schemaVersion: 'p0c3.character_continuity.v1',
    generatedAt: new Date().toISOString(),
    itemId: ctx.itemId,
    taskId: ctx.taskId,
    status: documentStatus,
    source: {
      videoPath,
      videoRel: String(ctx.inputs.videoRel || path.basename(videoPath)),
      videoSha256,
      durationSec: structure.durationSec,
      hasAudio: structure.hasAudio,
      structurePath,
      scenesPath: scenesPath || null,
      storyPath: storyPath || null,
      storySha256Before: storyShaBefore,
      storySha256After: storyPath && fs.existsSync(storyPath) ? await sha256File(storyPath) : null,
      storyReadOnly,
    },
    capability: {
      engine: String(vision?.engine || 'macos-vision'),
      version: String(vision?.engineVersion || 'NOT_INVOKED'),
      available: Boolean(vision?.available) && !forceDetectorUnavailable,
      status: capabilityStatus,
      reason: capabilityReason,
      semanticModelUsed: false,
      cloudVisionApiUsed: false,
      externalDependencyAdded: false,
      faceIdentityRecognition: false,
      personDetection: Boolean(vision?.available) && !forceDetectorUnavailable,
      notes: [
        '使用本机 macOS Vision 的 VNDetectHumanRectanglesRequest / VNDetectFaceRectanglesRequest。',
        '颜色直方图和 VNGenerateImageFeaturePrint 只用于候选比较，不用于姓名/角色/身份确认。',
        '没有接入云端视觉 API、语义模型或新的第三方依赖。',
      ],
    },
    inputs: {
      shotCount: structure.shots.length,
      sceneCount: scenes?.scenes.length || 0,
      expectedFrameCount: expectedFrames.length,
      processedFrameCount,
      decodedFrameCount,
      storyAvailable: Boolean(story && storyPath && fs.existsSync(storyPath)),
    },
    frames: frameEntries,
    instances,
    appearanceStates,
    identityCandidates: association.identityCandidates,
    relations: association.relations,
    validation: {
      instanceCount: instances.length,
      appearanceStateCount: appearanceStates.length,
      identityCandidateCount: association.identityCandidates.length,
      relationCount: association.relations.length,
      allInstancesHaveFrameEvidence: instances.every((i) => i.evidenceRefs.some((e) => e.startsWith('frame:'))),
      allFramePathsExist,
      allFrameHashesValid,
      allInstanceTimesInBounds,
      bboxesValid: instances.every((i) => {
        const b = i.boundingBox;
        return b.x >= 0 && b.y >= 0 && b.width > 0 && b.height > 0 && b.x + b.width <= 1.001 && b.y + b.height <= 1.001;
      }),
      relationsValid: graphValidation.relationsValid,
      candidateRefsValid: graphValidation.candidateRefsValid,
      evidenceTraceable: graphValidation.evidenceTraceable,
      identityNeverConfirmed,
      candidateOnly,
      detectorAvailable: Boolean(vision?.available) && !forceDetectorUnavailable,
      processedFrameCount,
      expectedFrameCount: expectedFrames.length,
      frameEvidencePassRate,
      storyReadOnly,
      issues,
    },
    unknowns: {
      identitySemanticStatus: 'NOT_IMPLEMENTED',
      detectorCapability: capabilityStatus,
      detectorReason: capabilityReason,
      frameCount: frameEntries.length,
      expectedFrameCount: expectedFrames.length,
      processedFrameCount,
      decodedFrameCount,
      zeroDetectionFrameCount,
      missingFrameCount: frameErrors.filter((e) => e.status === 'FRAME_NOT_FOUND').length,
      decodeFailedCount: frameErrors.filter((e) => e.status === 'FRAME_DECODE_FAILED').length,
      visionFailedCount: frameErrors.filter((e) => e.status === 'VISION_REQUEST_FAILED').length,
      visualInstanceCount: instances.length,
      instancesWithFaceCount: instances.filter((i) => i.visibleAttributes.faceVisible).length,
      instancesWithoutFaceCount: instances.filter((i) => !i.visibleAttributes.faceVisible).length,
      instancesTooSmallCount: instances.filter((i) => i.visibilityStatus === 'TOO_SMALL').length,
      instancesPartialFrameCount: instances.filter((i) => i.occlusionStatus === 'PARTIAL_FRAME').length,
      identityCandidateCount: association.identityCandidates.length,
      identityConfirmedCount: association.identityCandidates.filter((c) => c.status === 'CONFIRMED').length,
      relationsNeedsReviewCount: association.relations.filter((r) => r.status === 'NEEDS_REVIEW').length,
      instancesWithoutIdentityCandidateCount: instances.filter(
        (i) => !association.identityCandidates.some((c) => c.visualInstanceIds.includes(i.visualInstanceId)),
      ).length,
      unresolvedIdentityCount: instances.length,
      candidateCannotBeUpgraded: true,
      note:
        '人物视觉实例是检测候选，不是姓名/角色；身份候选、外观状态和连续性关系分开保存。没有真实人脸识别或人工确认时保留 CANDIDATE/NEEDS_REVIEW/UNKNOWN。',
    },
    semantic: {
      status: 'NOT_IMPLEMENTED',
      modelCalled: false,
      reason: '本阶段只做确定性视觉证据与候选组织；人物姓名、社会关系、剧情角色、动机、性格和身份变化未判定。',
      requires: [
        '真实人脸识别/人体重识别能力或人工身份标注',
        '跨镜头服装/道具/发型的人工或模型确认',
        '说话人与画面人物的独立绑定证据',
        '人物姓名/社会关系/剧情角色的语义证据',
      ],
    },
    evidenceRefs: [
      `video:sha256:${videoSha256}`,
      `structure:${path.basename(structurePath)}`,
      ...(scenesPath ? [`scenes:${path.basename(scenesPath)}`] : []),
      ...(storyPath ? [`story:${path.basename(storyPath)}:sha256:${storyShaBefore || 'UNKNOWN'}`] : []),
      ...(vision?.available ? [`detector:${vision.engine}:${vision.engineVersion}`] : []),
    ],
  };

  const characterDir = path.join(dirs.outDir, 'character-continuity');
  fs.mkdirSync(characterDir, { recursive: true });
  const characterPath = path.join(characterDir, 'character_continuity.json');
  writeJson(characterPath, document);

  const summary = {
    characterPath,
    instanceCount: instances.length,
    identityCandidateCount: association.identityCandidates.length,
    relationCount: association.relations.length,
    appearanceStateCount: appearanceStates.length,
    capabilityStatus,
    detectorAvailable: Boolean(vision?.available) && !forceDetectorUnavailable,
    decodedFrameCount,
    expectedFrameCount: expectedFrames.length,
    zeroDetectionFrameCount,
    frameErrorCount: frameErrors.length,
    videoSha256,
    storyReadOnly,
    evidenceTraceable: graphValidation.evidenceTraceable,
    identitySemanticStatus: 'NOT_IMPLEMENTED',
  };
  const skillStatus: SkillResult['status'] =
    documentStatus === 'NEEDS_REVIEW' ? 'NEEDS_REVIEW' : 'SUCCEEDED';
  const out = result(
    manifest,
    skillStatus,
    documentStatus === 'BLOCKED_CAPABILITY_UNAVAILABLE'
      ? `人物检测能力不可用（${capabilityReason}），已输出合法空实例与能力缺口，不伪造人物`
      : documentStatus === 'NEEDS_REVIEW'
        ? `已生成 ${instances.length} 个人物视觉实例，但有 ${issues.length} 项帧/引用问题需人工复核`
        : `已生成 ${instances.length} 个人物视觉实例 / ${association.identityCandidates.length} 个身份候选 / ${association.relations.length} 条连续性关系；身份语义仍 NOT_IMPLEMENTED`,
    {
      ...base,
      output: summary,
      evidence: [
        characterPath,
        structurePath,
        ...(scenesPath ? [scenesPath] : []),
        ...(storyPath ? [storyPath] : []),
        ...(vision?.available ? [characterPath] : []),
      ],
      confidence: instances.length > 0 ? 0.55 : 0.2,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    },
  );
  writeJson(path.join(dirs.outDir, 'skill-character-continuity.json'), { document, result: out });
  return out;
}

const manifest = manifestBase({
  skillId: REVERSE_CHARACTER_CONTINUITY_SKILL_ID,
  name: '人物身份与跨镜头连续性分析（视觉实例候选 + 身份语义阻塞）',
  version: VERSION,
  responsibility:
    '从真实视频关键帧发现人物视觉实例，建立跨镜头连续性候选，分离身份候选/外观状态/连续性关系；不使用外观相似度冒充身份，不接入语义模型。',
  domain: 'reverse-analysis',
  capabilities: ['reverse.character_continuity', 'reverse.character_visual_instances', 'reverse.identity_candidates'],
  tags: ['reverse-analysis', 'reverse.character_continuity', 'reverse-full-analysis'],
  dependsOn: [REVERSE_SHOT_SKILL_ID, REVERSE_SCENE_SKILL_ID],
  consumes: [REVERSE_STORY_BEAT_SKILL_ID],
  inputs: {
    videoPath: { type: 'string', required: true, description: '当前作品目录内原视频绝对路径' },
    outDir: { type: 'string', required: true, description: '技能输出目录' },
    structurePath: { type: 'string', required: false, description: '可选：镜头结构路径（必须在作品目录内）' },
    scenesPath: { type: 'string', required: false, description: '可选：场景结构路径（必须在作品目录内）' },
    storyPath: { type: 'string', required: false, description: '可选：P0-C2 剧情事件路径，只读，不修改' },
  },
  outputs: {
    characterPath: { type: 'string', required: true, description: 'character_continuity.json 路径' },
    instanceCount: { type: 'number', required: true, description: '人物视觉实例数' },
    identityCandidateCount: { type: 'number', required: true, description: '身份候选数' },
    relationCount: { type: 'number', required: true, description: '连续性关系数' },
    capabilityStatus: { type: 'string', required: true, description: '检测能力状态' },
    detectorAvailable: { type: 'boolean', required: true, description: '检测器是否真实可用' },
    videoSha256: { type: 'string', required: true, description: '原视频 SHA-256' },
  },
  applicableConditions: ['已有真实镜头结构', '关键帧可由本机 Vision 解码', '允许人物检测能力不可用时输出 BLOCKED'],
  executionMethod: [
    '读取镜头/场景与真实关键帧路径',
    '校验帧存在性与 SHA-256',
    '调用本机 macOS Vision 检测人体/人脸',
    '建立人物视觉实例与外观状态',
    '比较跨镜头视觉特征并生成连续性候选',
    '校验非法引用/时间/框并写 character_continuity.json',
    '身份语义保持 NOT_IMPLEMENTED，不冒充身份识别',
  ],
  evidenceRequirements: ['真实镜头 structure.json', '关键帧 JPEG 路径', '帧 SHA-256', '视频 SHA-256', '场景 scenes.json 可选', 'P0-C2 story_beats.json 可选只读'],
  handler: handle,
  metadata: {
    official: true,
    stage: 'P0-C3',
    executor: 'macos-vision-deterministic-candidate-graph',
    semanticInference: 'NOT_IMPLEMENTED',
    identityRecognition: false,
    cloudApi: false,
    deterministic: true,
  },
});

export function reverseCharacterContinuityManifest(): SkillManifest {
  return manifest;
}
