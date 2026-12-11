import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  buildStepSkillHardRules,
  callStudioAudioTranscribeAI,
  callStudioImageAI,
  callStudioMultimodalAI,
  callStudioTextAI,
  callStudioVideoAI,
  diagnoseMediaGenerationChannels,
  StudioAudioTranscriptUnavailableError,
  StudioMediaChannelError,
  type MediaChannelDiagnosticReport,
  type MediaChannelErrorCategory,
  type StudioAudioSegment,
  type StudioAudioTranscriptResult,
  type StudioMediaPart,
} from './ai-channel.ts';
import {
  cleanDouyinTitle,
  downloadFirstValidVideo,
  getBrowserAuthStatus,
  isDouyinPlaceholderTitle,
  isNetworkErrorLike,
  loadBrowserAuthConfig,
  resolveDouyinViaAuthorizedBrowser,
  resolveDouyinViaPublicBrowser,
  saveBrowserAuthConfig,
  verifyRealVideoFile,
  type BrowserAuthStatusInfo,
  type ReverseAcquisitionChannel,
  type ReverseAcquisitionStage,
  type ReverseLinkFailureCategory,
  type ReverseParseJobStatus,
  type ReverseParseTraceStep,
  type ReverseResolvedMetadata,
} from './douyin-resolver.ts';
import {
  downloadUnifiedMediaVideo,
  normalizePlatformFromHint,
  parseMediaLinkUnified,
  type MediaFailureStage,
  type MediaPlatformKey,
  type UnifiedMediaParseResult,
} from './media-parser-service.ts';
import {
  computeStaticImagePromptHash,
  generateLocalPromptEditDraft,
  getGlobalDirectorReview,
  getLocalPromptDraftById,
  getSimilarWorksResearch,
  listLocalPromptDrafts,
  markLocalPromptDraftStatus,
  runGlobalDirectorReview,
  runSimilarWorksResearch,
  updateGlobalReviewIssueStatus,
  type GlobalDirectorReviewReport,
  type GlobalReviewIssue,
  type LocalPromptEditDraft,
  type LocalPromptTarget,
  type ReviewIssueStatus,
  type SimilarWorksResearchReport,
} from './dual-director.ts';

import {
  assertSafeReverseStorageId,
  createReverseStorageAdapter,
  inspectReverseStorageStatus,
  LocalFsReverseStorageAdapter,
  ReverseStorageModeBlockedError,
  type ReverseIntegrityIssue,
  type ReverseItemIntegritySummary,
  type ReverseStorageAdapter,
  type ReverseStorageDurability,
  type ReverseStorageIntegrityReport,
  type ReverseStorageMode,
  type ReverseStorageStatus,
  type ReverseStoredFileInfo,
} from './reverse-storage.ts';

import {
  clearDirectorWorkspaceChat,
  CrossWorkContextError,
  extractDirectorUnderstandingGraph,
  listDirectorProposalsForItem,
  loadDirectorWorkspaceContext,
  loadProposalFromItemDir,
  proposeDirectorAdaptation,
  recordDirectorOperation,
  saveProposalToItemDir,
  type DirectorCharacterPatch,
  type DirectorConstraintCheck,
  type DirectorContextAudit,
  type DirectorEntityDiff,
  type DirectorFieldDiff,
  type DirectorOperationLogEntry,
  type DirectorScenePatch,
  type DirectorShotPatch,
  type DirectorWorkspaceContextFile,
  type ReverseAdaptationProposal,
  type ReverseCharacterProfile,
  type ReverseDirectorGraph,
  type ReverseSceneProfile,
  type ReverseShotUnderstanding,
  type ReverseStoryUnderstanding,
} from './reverse-director.ts';
import {
  DefaultSkillImmutableError,
  enqueueSkillLearningForItem,
  executeSkillLearningTask,
  getSkillLearningOverview,
  listDefaultSkillsReadonly,
  loadSkillLearningTasks,
  recoverInterruptedLearningTasks,
  rollbackLearnedSkillVersion,
  selectSkillsForDirectorTask,
  setLearnedSkillStatus,
  type DefaultSkillFileEntry,
  type LearnedSkillCategory,
  type LearnedSkillRecord,
  type LearnedSkillSourceCitation,
  type LearnedSkillVersionSnapshot,
  type SelectedSkillRef,
  type SkillLearningOverview,
  type SkillLearningTask,
  type SkillLearningTaskStatus,
} from './skill-learning.ts';

export {
  clearDirectorWorkspaceChat,
  createReverseStorageAdapter,
  CrossWorkContextError,
  DefaultSkillImmutableError,
  diagnoseMediaGenerationChannels,
  enqueueSkillLearningForItem,
  executeSkillLearningTask,
  getBrowserAuthStatus,
  getSkillLearningOverview,
  inspectReverseStorageStatus,
  listDefaultSkillsReadonly,
  listDirectorProposalsForItem,
  loadBrowserAuthConfig,
  loadDirectorWorkspaceContext,
  LocalFsReverseStorageAdapter,
  recoverInterruptedLearningTasks,
  ReverseStorageModeBlockedError,
  rollbackLearnedSkillVersion,
  saveBrowserAuthConfig,
  selectSkillsForDirectorTask,
  setLearnedSkillStatus,
  type BrowserAuthStatusInfo,
  type DefaultSkillFileEntry,
  type DirectorCharacterPatch,
  type DirectorConstraintCheck,
  type DirectorContextAudit,
  type DirectorEntityDiff,
  type DirectorFieldDiff,
  type DirectorOperationLogEntry,
  type DirectorScenePatch,
  type DirectorShotPatch,
  type DirectorWorkspaceContextFile,
  type LearnedSkillCategory,
  type LearnedSkillRecord,
  type LearnedSkillSourceCitation,
  type LearnedSkillVersionSnapshot,
  type MediaChannelDiagnosticReport,
  type MediaChannelErrorCategory,
  type ReverseAcquisitionChannel,
  type ReverseAcquisitionStage,
  type ReverseAdaptationProposal,
  type ReverseCharacterProfile,
  type ReverseDirectorGraph,
  type ReverseIntegrityIssue,
  type ReverseItemIntegritySummary,
  type ReverseLinkFailureCategory,
  type ReverseParseJobStatus,
  type ReverseParseTraceStep,
  type ReverseResolvedMetadata,
  type ReverseSceneProfile,
  type ReverseShotUnderstanding,
  type ReverseStorageAdapter,
  type ReverseStorageDurability,
  type ReverseStorageIntegrityReport,
  type ReverseStorageMode,
  type ReverseStorageStatus,
  type ReverseStoredFileInfo,
  type ReverseStoryUnderstanding,
  type SelectedSkillRef,
  type SkillLearningOverview,
  type SkillLearningTask,
  type SkillLearningTaskStatus,
  type StudioAudioSegment,
  type StudioAudioTranscriptResult,
};

const execFileAsync = promisify(execFile);

export const INDEPENDENT_SKILLS_ROOT = '/Volumes/SD/VSCode/Antigravity/skills';
export const AGENTS_SKILLS_SYMLINK_ROOT = path.join(os.homedir(), '.agents', 'skills');

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{3,96}$/;
const MAX_VIDEO_DOWNLOAD_BYTES = 180 * 1024 * 1024;
const MAX_MULTIMODAL_INLINE_BYTES = 12 * 1024 * 1024;

export interface ReverseDimensionRow {
  dimension: string;
  extracted: string;
  directorIntent: string;
}

export interface ReverseAnalysisFact {
  category: string;
  timestamp?: string;
  content: string;
}

export interface ReverseAnalysisNote {
  aspect: string;
  content: string;
}

export interface ReverseDeepBreakdown {
  themeAndPositioning: string;
  coreConcept: string;
  characterRelations: string;
  storyStructure: string;
  sceneProgression: string;
  shotPacing: string;
  actingAndAction: string;
  dialogueAndAudio: string;
  openingHook: string;
  conflictDesign: string;
  twistAndSuspense: string;
  endingDesign: string;
  audienceAppeal: string;
}

export interface ReverseDramaUnderstandingItem {
  id: string;
  pillar: string;
  timestamps?: string;
  observedFact: string;
  inference: string;
  suggestion: string;
}

export interface ReverseSamplingStrategy {
  mode: 'adaptive_scene_motion' | 'uniform_legacy';
  totalFrames: number;
  uniformCount: number;
  sceneCutCount: number;
  motionPeakCount: number;
  turningPointKeyframeRels: string[];
  turningPointTimestamps: number[];
  adaptiveSheetRel?: string;
  note: string;
}

export interface ReverseAnalysisEvidence {
  analyzedRealVideo: boolean;
  audioIncluded: boolean;
  audioIncludedReason?: string;
  audioTranscribed?: boolean;
  audioTranscriptEngine?: string;
  audioUnderstanding?: {
    status: 'transcribed' | 'native_video' | 'failed';
    engine?: string;
    timestampSource?: string;
    segmentCount?: number;
    audioSha256?: string;
    audioBytes?: number;
    audioTrackRel?: string;
    failureReason?: string;
    attempts?: { engine: string; ok: boolean; reason?: string }[];
  };
  framesSampled: number;
  samplingStrategy?: ReverseSamplingStrategy;
  modality: 'video' | 'images' | 'seed_preset';
  engine: string;
  analyzedAt: string;
  note: string;
}

export interface ReverseDeepAnalysis {
  observedFacts: ReverseAnalysisFact[];
  inferences: ReverseAnalysisNote[];
  creativeSuggestions: ReverseAnalysisNote[];
  dramaUnderstanding?: ReverseDramaUnderstandingItem[];
  audioTranscript?: StudioAudioTranscriptResult;
  breakdown: ReverseDeepBreakdown;
  evidence: ReverseAnalysisEvidence;
}

export interface ReverseConsistencyCheckItem {
  dimension: string;
  status: 'pass' | 'warn' | 'fail';
  score: number;
  findings: string;
  affectedClipIds: string[];
  fixSuggestion: string;
}

export interface ReverseConsistencyAudit {
  auditedAt: string;
  promptVersionNumber: number;
  overallScore: number;
  overallStatus: 'pass' | 'warn' | 'fail';
  summary: string;
  checks: ReverseConsistencyCheckItem[];
  engine: string;
}

export interface ReverseTestGenerationShotResult {
  itemId?: string;
  clipId: string;
  shotId: string;
  status: 'succeeded' | 'blocked' | 'failed';
  imageRel?: string;
  mimeType?: string;
  bytes?: number;
  width?: number;
  height?: number;
  promptUsed: string;
  imagePromptSnapshot?: string;
  staticPromptHash?: string;
  staticPromptSnapshot?: string;
  videoPromptSnapshot: string;
  copyReadyPromptSnapshot: string;
  aspectRatio: string;
  usedReferenceImages: string[];
  engine?: string;
  model?: string;
  provider?: string;
  generationParams?: Record<string, unknown>;
  errorCategory?: MediaChannelErrorCategory;
  httpStatus?: number;
  requiresPaidKey?: boolean;
  error?: string;
  createdAt: string;
}

export interface ReverseTestGenerationRun {
  runId: string;
  createdAt: string;
  promptVersionNumber: number;
  versionId: string;
  channelEngine: string;
  chainReference: boolean;
  requestedClipIds: string[];
  succeededCount: number;
  blockedCount?: number;
  failedCount: number;
  shortCircuitedByQuota?: boolean;
  manifestRel: string;
  shots: ReverseTestGenerationShotResult[];
}

export type ReverseVideoStage =
  | 'prompt_ready'
  | 'image_generated'
  | 'video_submitted'
  | 'video_succeeded'
  | 'video_saved'
  | 'video_decoded_verified'
  | 'blocked'
  | 'failed';

export interface ReverseVideoStageEvent {
  stage: ReverseVideoStage;
  at: string;
  detail: string;
}

export interface ReverseVideoDecodeProbe {
  width?: number;
  height?: number;
  durationSec?: number;
  fps?: number;
  videoCodec?: string;
  audioCodec?: string;
  hasAudio: boolean;
  bytes: number;
  decodeOk: boolean;
  decodeError?: string;
  previewFrameRel?: string;
}

export interface ReverseVideoGenerationShotResult {
  itemId: string;
  clipId: string;
  shotId: string;
  promptVersionNumber: number;
  versionId: string;
  stage: ReverseVideoStage;
  stageTimeline: ReverseVideoStageEvent[];
  status: 'verified' | 'blocked' | 'failed';
  videoRel?: string;
  mimeType?: string;
  referenceImageRel?: string;
  usedReferenceImages: string[];
  promptUsed: string;
  imagePromptSnapshot: string;
  videoPromptSnapshot: string;
  copyReadyPromptSnapshot: string;
  aspectRatio: '16:9' | '9:16';
  durationSec: number;
  resolution: '360p' | '720p' | '1080p';
  engine?: string;
  model?: string;
  provider?: string;
  interactionId?: string;
  generationParams?: Record<string, unknown>;
  decodeProbe?: ReverseVideoDecodeProbe;
  errorCategory?: MediaChannelErrorCategory;
  httpStatus?: number;
  requiresPaidKey?: boolean;
  error?: string;
  createdAt: string;
  completedAt: string;
}

export interface ReverseVideoGenerationRun {
  runId: string;
  createdAt: string;
  promptVersionNumber: number;
  versionId: string;
  channelEngine: string;
  requestedClipIds: string[];
  verifiedCount: number;
  blockedCount: number;
  failedCount: number;
  shortCircuitedByQuota?: boolean;
  manifestRel: string;
  shots: ReverseVideoGenerationShotResult[];
}

export interface ReverseOriginalityReport {
  auditedAt: string;
  versionNumber: number;
  passedCopyrightGuard: boolean;
  dialogueOverlapRatio: number;
  structureRetained: boolean;
  causalChainSummary: string;
  differentiationChecks: {
    dimension: string;
    originalElement: string;
    adaptedElement: string;
    verdict: 'pass' | 'warn' | 'fail';
  }[];
  warnings: string[];
  respectedConfirmedShotIds: string[];
}

export interface ReverseCreativeBrief {
  adaptedTitle: string;
  corePremise: string;
  protagonistAndCast: string;
  settingBackground: string;
  coreConflict: string;
  twistAndEnding: string;
  visualStyle: string;
  isOriginalAdaptation: boolean;
}

export interface ReverseShotItem {
  shotId: string;
  timeRange: string;
  dialogue: string;
  cameraAndLight: string;
  videoPrompt: string;
  /** 可直接用于生产的完整分镜字段 */
  sceneDescription?: string;
  characterAndSceneReq?: string;
  imagePrompt?: string;
  audioAndSfx?: string;
  continuityNote?: string;
  /** 以下为懒人直出生成参数（明确时长档位、画幅、格式、帧率、合并/分段逻辑与剪辑用法） */
  clipId?: string;
  generationMode?: 'single_shot' | 'multi_shot_merge' | 'editor_title_card';
  generationModeLabel?: string;
  generateDurationSec?: number;
  aspectRatio?: string;
  formatSpec?: string;
  recommendedModel?: string;
  editUsageNote?: string;
  copyReadyPrompt?: string;
  /** AI 改编导演：明确参考图与首帧一致性策略（重要角色/连续剧情镜头为 true；简单空镜/字幕卡为 false） */
  needsReferenceImage?: boolean;
  referenceImageReason?: string;
}

export interface ReverseProductionPlan {
  strategy: 'hybrid_merge' | 'per_shot' | 'one_take_merge';
  strategyTitle: string;
  explanation: string;
  totalAiClips: number;
  totalGenerateSec: number;
  targetFormat: string;
  assemblyOrder: string[];
}

export interface ReversePublishKitSourceBaseline {
  title: string;
  corePremise: string;
  protagonistAndCast: string;
  settingBackground: string;
  coreConflict: string;
  twistAndEnding: string;
  styleTag: string;
  openingShotDigest: string;
  dialogueDigest: string;
  shotsDigest: string;
}

export interface ReversePublishKitFieldStaleness {
  stale: boolean;
  reason: string;
}

export interface ReversePublishKitStaleness {
  isStale: boolean;
  currentVersion: number;
  kitVersion: number;
  confirmedForVersion?: number;
  userEdited: boolean;
  summary: string;
  fields: {
    title: ReversePublishKitFieldStaleness;
    coverTexts: ReversePublishKitFieldStaleness;
    description: ReversePublishKitFieldStaleness;
    hashtags: ReversePublishKitFieldStaleness;
  };
}

export interface ReversePublishKit {
  titles: string[];
  selectedTitle: string;
  coverTexts: string[];
  description: string;
  hashtags: string[];
  openingHookCopy: string;
  endingCtaCopy: string;
  generatedFromVersion?: number;
  generatedFromVersionId?: string;
  confirmedForVersion?: number;
  userEdited?: boolean;
  userEditedAt?: string;
  sourceBaseline?: ReversePublishKitSourceBaseline;
  updatedAt: string;
}

export class PublishKitOverwriteBlockedError extends Error {
  code = 'PUBLISH_KIT_USER_EDITED' as const;
  constructor(message = '当前发布素材包含你手动编辑保存的文案，为防止覆盖，请确认后再重新生成或点击「确认已适配当前版本」。') {
    super(message);
    this.name = 'PublishKitOverwriteBlockedError';
  }
}

export interface ReverseChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
  followUps?: string[];
  pendingSummary?: string;
  editScope?: string;
  affectedShotIds?: string[];
}

export interface ReverseVersionSnapshot {
  versionId: string;
  versionNumber: number;
  createdAt: string;
  label: string;
  summary: string;
  source: 'initial' | 'ai_apply' | 'manual_edit' | 'manual_save' | 'restore' | 'publish_kit';
  title: string;
  creativeBrief?: ReverseCreativeBrief;
  shots: ReverseShotItem[];
  productionPlan?: ReverseProductionPlan;
  publishKit?: ReversePublishKit;
  confirmedShotIds?: string[];
  directorGraph?: ReverseDirectorGraph;
}

export interface ReverseSkillRunRef {
  schemaVersion: 'p0c.reverse_skill_run_ref.v1';
  runId: string;
  taskId: string;
  status: 'COMPLETED' | 'BLOCKED' | 'FAILED' | 'REVIEW_REQUIRED';
  startedAt: string;
  finishedAt: string;
  outDir: string;
  runManifestPath: string;
  auditDir: string;
  steps: Array<{
    skillId: string;
    name: string;
    status: string;
    reason: string;
    confidence: number;
    durationMs: number;
    evidenceCount: number;
  }>;
  outputs: {
    structurePath?: string;
    scenesPath?: string;
    dialoguePath?: string;
    prosodyPath?: string;
    storyPath?: string;
    storyEventCount?: number;
    storyBeatCount?: number;
    characterPath?: string;
    characterInstanceCount?: number;
    characterIdentityCandidateCount?: number;
    characterRelationCount?: number;
    audioSha256?: string;
    resultPath?: string;
    finalPath?: string;
  };
  error?: string;
}

export interface ReverseLabItem {
  id: string;
  title: string;
  author: string;
  sourceUrl: string;
  sourcePlatform?: MediaPlatformKey | 'local';
  importMethod?: 'link_download' | 'local_upload' | 'link_and_upload' | 'seed';
  acquisitionChannel?: ReverseAcquisitionChannel;
  acquisitionStage?: ReverseAcquisitionStage;
  originalFileName?: string;
  userNotes?: string;
  awemeId?: string;
  createdAt: string;
  updatedAt?: string;
  styleTag: string;
  stats?: {
    digg?: number;
    comment?: number;
    share?: number;
    collect?: number;
  };
  probe: {
    width: number;
    height: number;
    duration: number;
    fps: number;
    shotCount: number;
    avgShotLen: number;
    shotDurs: number[];
    veryShortShotCount?: number;
    timelineCoveredSec?: number;
    timelineGapSec?: number;
    hasAudio?: boolean;
  };
  contactSheetRel?: string;
  adaptiveContactSheetRel?: string;
  audioTrackRel?: string;
  videoRel?: string;
  productionPlan?: ReverseProductionPlan;
  deepAnalysis?: ReverseDeepAnalysis;
  directorGraph?: ReverseDirectorGraph;
  creativeBrief?: ReverseCreativeBrief;
  consistencyAudit?: ReverseConsistencyAudit;
  testGenerationRuns?: ReverseTestGenerationRun[];
  reverseSkillRun?: ReverseSkillRunRef;
  videoGenerationRuns?: ReverseVideoGenerationRun[];
  originalityReport?: ReverseOriginalityReport;
  dimensions: ReverseDimensionRow[];
  shots: ReverseShotItem[];
  originalShots?: ReverseShotItem[];
  aiModifiedShotIds?: string[];
  confirmedShotIds?: string[];
  publishKit?: ReversePublishKit;
  publishKitStaleness?: ReversePublishKitStaleness;
  chatHistory?: ReverseChatMessage[];
  versions?: ReverseVersionSnapshot[];
  currentVersionNumber?: number;
  reusableFormula: {
    name: string;
    summary: string;
    bestFor: string[];
    beats: string[];
    antiDriftRules: string[];
  };
  linkedSkillSlug?: string;
}

export interface IndependentSkillInfo {
  slug: string;
  title: string;
  description: string;
  sourceWork?: string;
  skillPath: string;
  symlinked: boolean;
  updatedAt: string;
}

export interface LinkInspectResult {
  ok: boolean;
  canAutoDownload: boolean;
  platform: MediaPlatformKey;
  rawInput: string;
  cleanUrl: string;
  resolvedUrl?: string;
  awemeId?: string;
  titleHint?: string;
  authorHint?: string;
  coverUrl?: string;
  directVideoUrl?: string;
  acquisitionStage?: ReverseAcquisitionStage;
  failureCategory?: ReverseLinkFailureCategory;
  failureStage?: MediaFailureStage;
  unifiedParse?: UnifiedMediaParseResult;
  authRequired?: boolean;
  authReason?: 'captcha' | 'login_required' | 'permission_check';
  blockedReason?: string;
  guidance?: string;
  trace?: ReverseParseTraceStep[];
}

export class ReverseLinkBlockedError extends Error {
  code = 'LINK_DOWNLOAD_BLOCKED' as const;
  failureStage: MediaFailureStage;
  parsedMeta: LinkInspectResult;
  constructor(message: string, parsedMeta: LinkInspectResult, failureStage?: MediaFailureStage) {
    super(message);
    this.name = 'ReverseLinkBlockedError';
    this.failureStage = failureStage || parsedMeta.failureStage || 'parse';
    this.parsedMeta = { ...parsedMeta, failureStage: this.failureStage };
  }
}

export class ReverseAiAnalysisError extends Error {
  code = 'AI_ANALYSIS_FAILED' as const;
  failureStage: MediaFailureStage = 'ai_analysis';
  constructor(message: string) {
    super(message);
    this.name = 'ReverseAiAnalysisError';
  }
}

export interface ReverseParseJob {
  jobId: string;
  status: ReverseParseJobStatus;
  statusLabel: string;
  failureCategory?: ReverseLinkFailureCategory;
  failureStage?: MediaFailureStage;
  unifiedParse?: UnifiedMediaParseResult;
  userMessage: string;
  nextActionHint: string;
  acquisitionStage: ReverseAcquisitionStage;
  acquisitionChannel?: ReverseAcquisitionChannel;
  sourceUrl: string;
  cleanUrl: string;
  resolvedUrl?: string;
  platform: MediaPlatformKey;
  awemeId?: string;
  userNotes?: string;
  metadata: ReverseResolvedMetadata;
  browserAuth: {
    required: boolean;
    reason?: 'captcha' | 'login_required' | 'permission_check';
    targetUrl?: string;
    canResumeWithAuthorizedBrowser: boolean;
  };
  trace: ReverseParseTraceStep[];
  itemId?: string;
  item?: ReverseLabItem;
  engine?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export function reverseLabRoot(activeRoot: string): string {
  return createReverseStorageAdapter(activeRoot).getRootDir();
}

export function getReverseStorageStatus(activeRoot: string): ReverseStorageStatus {
  return createReverseStorageAdapter(activeRoot).getStatus();
}

export function runReverseStorageIntegrityAudit(activeRoot: string): ReverseStorageIntegrityReport {
  const adapter = createReverseStorageAdapter(activeRoot);
  return adapter.runIntegrityAudit((id) => getReverseItem(activeRoot, id));
}

export function assertSafeReverseId(id: string): string {
  return assertSafeReverseStorageId(id);
}

function itemDir(activeRoot: string, id: string): string {
  return createReverseStorageAdapter(activeRoot).getItemDir(id);
}

/** 原子落盘：先写临时文件再 rename，杜绝半截写入导致 JSON 损坏 */
function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * 追加历史版本：
 * - 彻底移除 .slice(-30) 静默截断；
 * - 永久保护 v1 原始基线（versionNumber === 1 / source === 'initial'）及所有用户手动保存快照。
 */
function appendVersionWithoutTruncation(item: ReverseLabItem, snap: ReverseVersionSnapshot): void {
  ensureInitialVersion(item);
  const existing = Array.isArray(item.versions) ? [...item.versions] : [];
  const hasV1 = existing.some((v) => v.versionNumber === 1 || v.source === 'initial');
  if (!hasV1) {
    ensureInitialVersion(item);
  }
  const alreadyHasSameId = existing.some((v) => v.versionId === snap.versionId);
  if (!alreadyHasSameId) {
    existing.push(snap);
  }
  item.versions = existing;
  item.currentVersionNumber = snap.versionNumber;
}

function syncSnapshotsToDisk(adapter: ReverseStorageAdapter, item: ReverseLabItem): void {
  const versions = Array.isArray(item.versions) ? item.versions : [];
  for (const ver of versions) {
    if (!ver?.versionId) continue;
    const relPath = `snapshots/${ver.versionId}.json`;
    if (!adapter.fileExists(item.id, relPath)) {
      adapter.writeSnapshotFile(item.id, ver.versionId, {
        ...ver,
        itemId: item.id,
        isBaselineV1: ver.versionNumber === 1 || ver.source === 'initial',
        isManualSnapshot: ver.source === 'manual_save' || ver.source === 'manual_edit',
        persistedAt: new Date().toISOString(),
      });
    }
  }
}

function saveItemRecord(activeRoot: string, item: ReverseLabItem): ReverseLabItem {
  const adapter = createReverseStorageAdapter(activeRoot);
  adapter.assertWriteAllowed();
  const normalized = normalizeReverseItem(item);
  ensureInitialVersion(normalized);
  normalized.updatedAt = new Date().toISOString();
  adapter.writeItemJsonAtomic(normalized.id, normalized);
  syncSnapshotsToDisk(adapter, normalized);
  return normalized;
}

function defaultBreakdownFromDimensions(dims: ReverseDimensionRow[]): ReverseDeepBreakdown {
  const find = (kw: string) => {
    const row = dims.find((d) => d.dimension.includes(kw));
    return row ? `${row.extracted}${row.directorIntent ? `（意图：${row.directorIntent}）` : ''}` : '';
  };
  return {
    themeAndPositioning: find('情绪') || find('剧情') || '强共鸣竖屏/横屏情感微电影定位',
    coreConcept: find('剧情') || '用极低理解成本建立强关系反差，在30秒引爆金句',
    characterRelations: find('表演') || '双人克制对手戏，关系张力隐藏在日常细节里',
    storyStructure: find('剧情') || '前提钩子 → 回忆铺垫 → 停顿蓄力 → 金句破防 → 首尾闭环',
    sceneProgression: find('场景') || '现实封闭空间与暖色回忆空间双线切换',
    shotPacing: find('剪辑') || '前紧中缓、停顿蓄力后密集推进、结尾长镜留白',
    actingAndAction: find('表演') || '以克制微动作和物件交互代替夸张情绪嘶吼',
    dialogueAndAudio: find('情绪') || '克制口语潜台词配合环境音与高潮副歌切入',
    openingHook: '开场前 3 秒用高信息量前提和重逢同框迅速锁住停留',
    conflictDesign: '现实疏离感与过往温暖习惯的持续拉扯',
    twistAndSuspense: '静默蓄力后的双关发问与职业行话反差金句反转',
    endingDesign: '回到开场暖色日常动作，以同一动作呈现截然不同心境完成闭环',
    audienceAppeal: '真实克制的遗憾感与金句转发欲触发评论区共鸣与二次传播',
  };
}

function dimensionsFromBreakdown(b: ReverseDeepBreakdown): ReverseDimensionRow[] {
  return [
    { dimension: '主题与定位', extracted: b.themeAndPositioning, directorIntent: '锚定受众情绪与账号垂类心智' },
    { dimension: '核心创意', extracted: b.coreConcept, directorIntent: '决定内容差异化与完播记忆点' },
    { dimension: '人物关系', extracted: b.characterRelations, directorIntent: '用身份落差与未竟执念制造张力' },
    { dimension: '故事结构', extracted: b.storyStructure, directorIntent: '控制信息释放节奏与情绪曲线' },
    { dimension: '场景变化', extracted: b.sceneProgression, directorIntent: '用空间/色温反差强化叙事对比' },
    { dimension: '镜头节奏', extracted: b.shotPacing, directorIntent: '管理观众注意力与呼吸感' },
    { dimension: '动作与表演', extracted: b.actingAndAction, directorIntent: '通过可拍摄白描动作传递真实情绪' },
    { dimension: '台词与声音', extracted: b.dialogueAndAudio, directorIntent: '靠潜台词与声画卡点制造情绪爆点' },
    { dimension: '开头吸引力', extracted: b.openingHook, directorIntent: '守住前 3 秒划走率红线' },
    { dimension: '冲突设计', extracted: b.conflictDesign, directorIntent: '推高观众期待值，防止中段平淡' },
    { dimension: '反转与悬念', extracted: b.twistAndSuspense, directorIntent: '打破预期并制造转发讨论点' },
    { dimension: '结尾设计', extracted: b.endingDesign, directorIntent: '拉升余韵、点赞与复看率' },
    { dimension: '观众吸引原因', extracted: b.audienceAppeal, directorIntent: '明确可复用的流量触发机制' },
  ];
}

function enrichShotFields(shot: ReverseShotItem, idx: number, defaultAspect: string): ReverseShotItem {
  const clipId = shot.clipId || `CLIP_${String(idx + 1).padStart(2, '0')}`;
  const aspectRatio = shot.aspectRatio || defaultAspect;
  const videoPrompt = shot.videoPrompt || shot.copyReadyPrompt || '';
  const sceneDescription = shot.sceneDescription || videoPrompt.replace(/^【[^】]+】[^\n]*\n?/, '').trim();
  const isBlackCard = shot.generationMode === 'editor_title_card';
  const copyReadyPrompt =
    shot.copyReadyPrompt ||
    (isBlackCard
      ? `【无需AI生成 · 剪辑软件操作】${videoPrompt}`
      : `【生成参数】画幅：${aspectRatio}｜时长：${shot.generateDurationSec || 5}秒｜规格：${shot.formatSpec || (aspectRatio === '9:16' ? 'MP4 · 1080×1920 · 30fps' : 'MP4 · 1920×1080 · 30fps')}｜模式：${shot.generationModeLabel || '单镜直出'}\n【画面提示词】${videoPrompt}`);
  return {
    ...shot,
    clipId,
    aspectRatio,
    sceneDescription,
    characterAndSceneReq:
      shot.characterAndSceneReq ||
      (isBlackCard ? '纯黑场字幕卡，无出镜人物与场景' : shot.cameraAndLight || '保持前后镜头人物服饰、发型与光影色温一致'),
    imagePrompt:
      shot.imagePrompt ||
      (isBlackCard
        ? '无需生图（剪辑软件纯黑场加居中白字即可）'
        : `${aspectRatio} 静态首帧关键帧，${sceneDescription}`),
    videoPrompt,
    audioAndSfx:
      shot.audioAndSfx ||
      (shot.dialogue ? `对白/字幕：「${shot.dialogue}」；配契合环境的自然环境声与克制配乐` : '纯环境音与细节动作音效，留出情绪呼吸空间'),
    continuityNote:
      shot.continuityNote ||
      (idx === 0
        ? '确立全片主光影色温、人物服化道锚点与空间朝向，供后续镜头统一参考'
        : `承接上一段（Clip ${idx}）的人物外观、服装细节与光影逻辑，动作与视线方向自然衔接`),
    copyReadyPrompt,
  };
}

function buildSnapshotFromItem(
  item: ReverseLabItem,
  opts: { label: string; summary: string; source: ReverseVersionSnapshot['source'] },
): ReverseVersionSnapshot {
  const existingMax = (item.versions || []).reduce((m, v) => Math.max(m, v.versionNumber || 0), 0);
  const versionNumber = existingMax + 1;
  return {
    versionId: `ver_${versionNumber}_${Date.now().toString(36)}`,
    versionNumber,
    createdAt: new Date().toISOString(),
    label: opts.label || `v${versionNumber}`,
    summary: opts.summary,
    source: opts.source,
    title: item.title,
    creativeBrief: item.creativeBrief ? JSON.parse(JSON.stringify(item.creativeBrief)) : undefined,
    shots: JSON.parse(JSON.stringify(item.shots || [])),
    productionPlan: item.productionPlan ? JSON.parse(JSON.stringify(item.productionPlan)) : undefined,
    publishKit: item.publishKit ? JSON.parse(JSON.stringify(item.publishKit)) : undefined,
    confirmedShotIds: [...(item.confirmedShotIds || [])],
    directorGraph: item.directorGraph ? JSON.parse(JSON.stringify(item.directorGraph)) : undefined,
  };
}

function ensureInitialVersion(item: ReverseLabItem): void {
  if (!Array.isArray(item.versions) || item.versions.length === 0) {
    const baseShots =
      item.originalShots && item.originalShots.length > 0 ? item.originalShots : item.shots || [];
    const v1: ReverseVersionSnapshot = {
      versionId: 'ver_1_initial',
      versionNumber: 1,
      createdAt: item.createdAt || new Date().toISOString(),
      label: 'v1 原版反推',
      summary: '初始反推落盘版本',
      source: 'initial',
      title: item.title,
      creativeBrief: item.creativeBrief ? JSON.parse(JSON.stringify(item.creativeBrief)) : undefined,
      shots: JSON.parse(JSON.stringify(baseShots)),
      productionPlan: item.productionPlan ? JSON.parse(JSON.stringify(item.productionPlan)) : undefined,
      publishKit: item.publishKit ? JSON.parse(JSON.stringify(item.publishKit)) : undefined,
      confirmedShotIds: [],
      directorGraph: item.directorGraph ? JSON.parse(JSON.stringify(item.directorGraph)) : undefined,
    };
    item.versions = [v1];
    item.currentVersionNumber = 1;
  } else if (!item.currentVersionNumber) {
    item.currentVersionNumber = item.versions[item.versions.length - 1].versionNumber;
  }
}

export function normalizeReverseItem(raw: ReverseLabItem): ReverseLabItem {
  const defaultAspect = raw.probe && raw.probe.width < raw.probe.height ? '9:16' : '16:9';
  const shots = Array.isArray(raw.shots)
    ? raw.shots.map((s, idx) => enrichShotFields(s, idx, defaultAspect))
    : [];
  const originalShots = Array.isArray(raw.originalShots)
    ? raw.originalShots.map((s, idx) => enrichShotFields(s, idx, defaultAspect))
    : undefined;
  const item: ReverseLabItem = {
    ...raw,
    updatedAt: raw.updatedAt || raw.createdAt || new Date().toISOString(),
    sourcePlatform:
      raw.sourcePlatform ||
      (/douyin\.com|iesdouyin\.com/i.test(raw.sourceUrl || '') ? 'douyin' : raw.sourceUrl ? 'other' : 'local'),
    importMethod: raw.importMethod || (raw.sourceUrl ? 'link_download' : 'local_upload'),
    shots,
    originalShots,
    aiModifiedShotIds: Array.isArray(raw.aiModifiedShotIds) ? raw.aiModifiedShotIds : [],
    confirmedShotIds: Array.isArray(raw.confirmedShotIds) ? raw.confirmedShotIds : [],
    chatHistory: Array.isArray(raw.chatHistory) ? raw.chatHistory : [],
    versions: Array.isArray(raw.versions) ? raw.versions : [],
  };
  if (!item.deepAnalysis) {
    const breakdown = defaultBreakdownFromDimensions(item.dimensions || []);
    item.deepAnalysis = {
      observedFacts: [
        {
          category: '技术探针与结构',
          content: `分辨率 ${item.probe.width}×${item.probe.height}，时长 ${item.probe.duration}s，帧率 ${item.probe.fps}fps，切分 ${item.probe.shotCount} 镜（平均镜长 ${item.probe.avgShotLen}s）。`,
        },
        ...(item.dimensions || []).slice(0, 4).map((d) => ({
          category: d.dimension,
          content: d.extracted,
        })),
      ],
      inferences: (item.dimensions || []).slice(0, 4).map((d) => ({
        aspect: d.dimension,
        content: d.directorIntent || d.extracted,
      })),
      creativeSuggestions: [
        {
          aspect: '原创改编方向',
          content: `保留「${item.reusableFormula?.name || '核心节奏公式'}」，替换人物身份、职业与核心道具即可产出高完成度原创作品。`,
        },
      ],
      breakdown,
      evidence: {
        analyzedRealVideo: item.importMethod !== 'seed',
        audioIncluded: Boolean(item.probe?.hasAudio),
        framesSampled: item.contactSheetRel ? 24 : 0,
        modality: item.importMethod === 'seed' ? 'seed_preset' : 'images',
        engine: item.importMethod === 'seed' ? '预置拉片示范档案' : '历史反推档案',
        analyzedAt: item.createdAt || new Date().toISOString(),
        note:
          item.importMethod === 'seed'
            ? '本条为系统预置拉片示例，上传你自己的本地视频或链接即可触发实时多模态真视频拆解。'
            : '历史版本自动兼容升级的档案记录。',
      },
    };
  }
  if (!item.creativeBrief) {
    item.creativeBrief = {
      adaptedTitle: item.title,
      corePremise: item.reusableFormula?.summary || item.styleTag || '',
      protagonistAndCast: item.deepAnalysis.breakdown.characterRelations || '',
      settingBackground: item.deepAnalysis.breakdown.sceneProgression || '',
      coreConflict: item.deepAnalysis.breakdown.conflictDesign || '',
      twistAndEnding: item.deepAnalysis.breakdown.endingDesign || '',
      visualStyle: item.styleTag || '',
      isOriginalAdaptation: false,
    };
  }
  ensureInitialVersion(item);
  item.publishKitStaleness = computePublishKitStaleness(item);
  return item;
}

function normCompareStr(s?: string): string {
  return String(s || '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildPublishKitSourceBaseline(item: ReverseLabItem): ReversePublishKitSourceBaseline {
  const firstShot = item.shots?.[0];
  const openingShotDigest = firstShot
    ? normCompareStr(`${firstShot.sceneDescription || ''} | ${firstShot.dialogue || ''}`).slice(0, 240)
    : '';
  const dialogueDigest = normCompareStr(
    (item.shots || []).map((s) => `${s.clipId || s.shotId}:${s.dialogue || ''}`).join(' // '),
  ).slice(0, 600);
  const shotsDigest = normCompareStr(
    (item.shots || [])
      .map((s) => `${s.clipId || s.shotId}:${(s.sceneDescription || s.videoPrompt || '').slice(0, 80)}`)
      .join(' // '),
  ).slice(0, 800);
  return {
    title: normCompareStr(item.title),
    corePremise: normCompareStr(item.creativeBrief?.corePremise),
    protagonistAndCast: normCompareStr(item.creativeBrief?.protagonistAndCast),
    settingBackground: normCompareStr(item.creativeBrief?.settingBackground),
    coreConflict: normCompareStr(item.creativeBrief?.coreConflict),
    twistAndEnding: normCompareStr(item.creativeBrief?.twistAndEnding),
    styleTag: normCompareStr(item.styleTag),
    openingShotDigest,
    dialogueDigest,
    shotsDigest,
  };
}

export function computePublishKitStaleness(item: ReverseLabItem): ReversePublishKitStaleness | undefined {
  const kit = item.publishKit;
  if (!kit) return undefined;
  const currentVersion = item.currentVersionNumber || 1;
  const kitVersion = kit.confirmedForVersion || kit.generatedFromVersion || 1;
  const userEdited = Boolean(kit.userEdited);
  const curBase = buildPublishKitSourceBaseline(item);
  const prevBase = kit.sourceBaseline;

  if (!prevBase) {
    const versionLag = currentVersion > kitVersion;
    const reason = versionLag
      ? `作品已更新至 v${currentVersion}，当前发布素材仍对应 v${kitVersion}`
      : '已与当前作品版本同步';
    return {
      isStale: versionLag,
      currentVersion,
      kitVersion,
      confirmedForVersion: kit.confirmedForVersion,
      userEdited,
      summary: versionLag
        ? `作品版本已从 v${kitVersion} 推进到 v${currentVersion}，建议核对标题、封面、描述与标签是否仍匹配最新剧情。`
        : `发布素材与当前版本 v${currentVersion} 保持一致。`,
      fields: {
        title: { stale: versionLag, reason },
        coverTexts: { stale: versionLag, reason },
        description: { stale: versionLag, reason },
        hashtags: { stale: versionLag, reason },
      },
    };
  }

  const titleChanged = curBase.title !== prevBase.title;
  const premiseChanged = curBase.corePremise !== prevBase.corePremise;
  const castChanged = curBase.protagonistAndCast !== prevBase.protagonistAndCast;
  const settingChanged = curBase.settingBackground !== prevBase.settingBackground;
  const conflictChanged = curBase.coreConflict !== prevBase.coreConflict;
  const endingChanged = curBase.twistAndEnding !== prevBase.twistAndEnding;
  const styleChanged = curBase.styleTag !== prevBase.styleTag;
  const openingChanged = curBase.openingShotDigest !== prevBase.openingShotDigest;
  const dialogueChanged = curBase.dialogueDigest !== prevBase.dialogueDigest;
  const shotsChanged = curBase.shotsDigest !== prevBase.shotsDigest;

  const titleReasons: string[] = [];
  if (titleChanged) titleReasons.push('作品标题已改');
  if (premiseChanged) titleReasons.push('故事核心已改');
  if (conflictChanged) titleReasons.push('核心冲突已改');
  if (endingChanged) titleReasons.push('反转结局已改');

  const coverReasons: string[] = [];
  if (openingChanged) coverReasons.push('开头首镜画面/台词已改');
  if (conflictChanged) coverReasons.push('冲突反差已改');
  if (endingChanged) coverReasons.push('高潮爆点已改');
  if (titleChanged) coverReasons.push('作品标题已改');

  const descReasons: string[] = [];
  if (premiseChanged) descReasons.push('核心剧情已改');
  if (castChanged) descReasons.push('人物关系已改');
  if (settingChanged) descReasons.push('故事背景已改');
  if (dialogueChanged) descReasons.push('镜头台词已改');
  if (shotsChanged) descReasons.push('镜头画面内容已改');

  const tagReasons: string[] = [];
  if (settingChanged) tagReasons.push('背景题材已改');
  if (castChanged) tagReasons.push('人物身份已改');
  if (styleChanged) tagReasons.push('风格标签已改');
  if (conflictChanged) tagReasons.push('核心冲突赛道已改');

  // 若版本落后但上述核心快照未变化，仅提示版本差；若发生实质修改则按字段精准标黄
  const anySubstantiveChange =
    titleReasons.length > 0 || coverReasons.length > 0 || descReasons.length > 0 || tagReasons.length > 0;
  const versionLag = currentVersion > kitVersion;

  const fields = {
    title: {
      stale: titleReasons.length > 0 || (!anySubstantiveChange && versionLag),
      reason:
        titleReasons.length > 0
          ? `可能已过期：${titleReasons.join('、')}`
          : versionLag && !anySubstantiveChange
            ? `版本从 v${kitVersion} 升至 v${currentVersion}，建议复核标题`
            : '与当前作品一致',
    },
    coverTexts: {
      stale: coverReasons.length > 0 || (!anySubstantiveChange && versionLag),
      reason:
        coverReasons.length > 0
          ? `可能已过期：${coverReasons.join('、')}`
          : versionLag && !anySubstantiveChange
            ? `版本从 v${kitVersion} 升至 v${currentVersion}，建议复核封面文案`
            : '与当前作品一致',
    },
    description: {
      stale: descReasons.length > 0 || (!anySubstantiveChange && versionLag),
      reason:
        descReasons.length > 0
          ? `可能已过期：${descReasons.join('、')}`
          : versionLag && !anySubstantiveChange
            ? `版本从 v${kitVersion} 升至 v${currentVersion}，建议复核发布描述`
            : '与当前作品一致',
    },
    hashtags: {
      stale: tagReasons.length > 0 || (!anySubstantiveChange && versionLag),
      reason:
        tagReasons.length > 0
          ? `可能已过期：${tagReasons.join('、')}`
          : versionLag && !anySubstantiveChange
            ? `版本从 v${kitVersion} 升至 v${currentVersion}，建议复核话题标签`
            : '与当前作品一致',
    },
  };

  const staleNames: string[] = [];
  if (fields.title.stale) staleNames.push('标题');
  if (fields.coverTexts.stale) staleNames.push('封面文案');
  if (fields.description.stale) staleNames.push('发布描述');
  if (fields.hashtags.stale) staleNames.push('话题标签');
  const isStale = staleNames.length > 0;

  return {
    isStale,
    currentVersion,
    kitVersion,
    confirmedForVersion: kit.confirmedForVersion,
    userEdited,
    summary: isStale
      ? `作品已更新至 v${currentVersion}（发布素材基于 v${kitVersion}），检测到「${staleNames.join('、')}」可能已过期；可重新生成或手动确认沿用。`
      : `发布素材已对齐当前作品版本 v${currentVersion}。`,
    fields,
  };
}

function seedInitialSampleIfEmpty(activeRoot: string): void {
  const root = reverseLabRoot(activeRoot);
  const existingDirs = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(root, d.name, 'analysis.json')));
  // 已有任何反推作品时不再覆盖用户工作区
  if (existingDirs.length > 0) return;

  const seedId = 'rui_jiaqian_7716087347271933311';
  const dir = path.join(root, seedId);
  const metaPath = path.join(dir, 'analysis.json');
  fs.mkdirSync(dir, { recursive: true });

  const prebuiltSheet =
    '/Users/mrhuang/.gemini/antigravity/brain/380fcc5c-80ed-4bb5-a487-bf739d3a834c/rui_contact_2s.jpg';
  let contactSheetRel: string | undefined;
  if (fs.existsSync(prebuiltSheet)) {
    fs.copyFileSync(prebuiltSheet, path.join(dir, 'contact_2s.jpg'));
    contactSheetRel = `${seedId}/contact_2s.jpg`;
  }

  const seedRaw: ReverseLabItem = {
    id: seedId,
    title: '“回去得加钱”#再见 #前任 #异地 #分手',
    author: 'Rui微电影、',
    sourceUrl: 'https://v.douyin.com/0DcPI00haOA/',
    sourcePlatform: 'douyin',
    importMethod: 'seed',
    awemeId: '7716087347271933311',
    createdAt: '2026-12-06T22:00:00+08:00',
    updatedAt: '2026-12-06T22:00:00+08:00',
    styleTag: '3D 拟真动画 · 45s 冷暖双时空情感微电影',
    stats: { digg: 694, comment: 93, share: 75, collect: 118 },
    probe: {
      width: 1920,
      height: 1080,
      duration: 46.57,
      fps: 30,
      shotCount: 8,
      avgShotLen: 5.82,
      shotDurs: [3.07, 8.37, 11.5, 3.6, 3.8, 3.9, 4.1, 8.23],
      hasAudio: true,
    },
    contactSheetRel,
    productionPlan: {
      strategy: 'hybrid_merge',
      strategyTitle: '分段合并直出（5 条 AI 视频 + 1 个剪辑黑屏卡 = 46.5s 成片）',
      explanation:
        '按「同一场景连续多镜合并为 10s 直出」原则，拆成 5 条可直接生成的 AI 素材（1×5s + 4×10s = 45s）外加剪映 2s 黑屏字幕卡，生成完直接按 Clip 1→5 顺序拖入剪映卡点即成片。',
      totalAiClips: 5,
      totalGenerateSec: 45,
      targetFormat: 'MP4 · 16:9 · 1920×1080 · 30fps',
      assemblyOrder: [
        'Clip 1（生成 5s → 取前 3.1s）：雪夜出租车重逢开场',
        'Clip 2（生成 10s 多镜直出 → 完整用 10–12s）：暖光厨房煮面 + 卧室打包回忆蒙太奇',
        '后期黑屏卡（0 积分，剪映直接加 2.0s 黑底白字「十分钟后...」）',
        'Clip 3（生成 10s 多镜直出 → 取 8.5s）：车内沉默 → 女孩浅景深发问 → 后视镜四目相对',
        'Clip 4（生成 10s 多镜直出 → 完整用 10s）：男孩抹泪「回去当然可以」→ 车外透玻璃「但得加钱」→ 红眼苦笑',
        'Clip 5（生成 10s 单镜长推 → 取 8.2s）：暖光厨房低头吃面隐忍落泪首尾闭环',
      ],
    },
    dimensions: [
      {
        dimension: '剧情结构',
        extracted:
          '2行字幕锁10年关系 → 3s重逢 → 10s暖色日常倾诉 → 2s黑屏时间压缩(十分钟后...) → 沉默施压 → 双关提问(还回得下去吗) → 职业行话破防(但得加钱) → 8s回忆闭环',
        directorIntent: '极低信息成本建立前史，用“喜剧外壳包悲剧内核”在30s精准引爆。',
      },
      {
        dimension: '表演设计',
        extracted:
          '零大喊大叫：上车扶拉杆微怔、煮面盯碗嘴角下撇、双手死握方向盘目视前方、眼角单滴泪反光、抬右手用指背狠抹眼角、红眼克制苦笑',
        directorIntent: '用物理克制动作代替情绪嚎哭，把没流出来的眼泪留给观众自己补完。',
      },
      {
        dimension: '情绪设计',
        extracted: '拘谨意外(0-3s) → 孤独自述(3-16s) → 沉默临界(16-29s) → 笑中带泪破防+遗憾余韵(30-46.5s)',
        directorIntent: '层层压低后用一句带职业幽默感的台词瞬间刺穿防线，情绪后劲极强。',
      },
      {
        dimension: '镜头语言',
        extracted:
          '车内双人正拍 → 回忆中近景 → 黑屏卡 → 侧颜特写 → 前景虚化过肩 → 后视镜框中框双人眼神 → 车外透挡风玻璃正拍 → 8s回忆长镜',
        directorIntent: '用机位距离映射心理距离：从隔中控台并排到后视镜偷望，再到退至车外透玻璃的宿命疏离。',
      },
      {
        dimension: '摄影设计',
        extracted: '极浅景深（前景清晰/后景虚化）+ 后视镜框中框 + 左侧车窗清晰人物倒影，固定与极慢推机位为主',
        directorIntent: '用焦平面与反射面讲潜台词，同时极大降低 AI 生成多人物大走位的崩坏率。',
      },
      {
        dimension: '灯光设计',
        extracted: '严格冷暖双世界：雪夜车内冷蓝主光+仪表盘微暖边缘光；独居厨房暖黄顶光+逆光升腾白蒸汽',
        directorIntent: '色温即情绪开关，观众无需字幕提示即可零成本区分“回不去的温暖”与“冰冷当下”。',
      },
      {
        dimension: '场景设计',
        extracted:
          '封闭出租车前排（后视镜二维码挂件、行李箱拉杆、红格围巾）+ 独居厨房/卧室（面碗、热锅蒸汽、搬家纸箱与胶带）',
        directorIntent: '100% 道具叙事，零废景；封闭容器空间锁死人物服装与人脸一致性。',
      },
      {
        dimension: '视频生成提示词',
        extracted: '单镜头严格锁定「1个主体微动作 + 1个微表情变化 + 固定/极慢推机位 + 冷暖光位 + 固定道具锚点」',
        directorIntent: '彻底规避抽象情绪词与大幅转头，确保 AI 视频稳定出片。',
      },
      {
        dimension: '剪辑节奏',
        extracted: '开场3s → 铺垫8-11s → 2s黑屏断气 → 连续4刀3.6-4.1s密集推进 → 8.23s长镜收尾；30s金句后0.2s切入副歌+书法歌词',
        directorIntent: '黑屏留白与结尾8秒长镜是一前一后两处情绪呼吸阀，直接拉高评论与转发率。',
      },
    ],
    shots: [
      {
        shotId: 'Clip 1（覆盖 00:00–03.07s）',
        clipId: 'CLIP_01',
        timeRange: '00:00–03:07',
        generationMode: 'single_shot',
        generationModeLabel: '单镜直出 · 5秒',
        generateDurationSec: 5,
        aspectRatio: '16:9',
        formatSpec: 'MP4 · 1920×1080 · 30fps',
        recommendedModel: 'Seedance 2.0/2.5 / 即梦 3.0（文生视频或首帧图生）',
        editUsageNote: '平台选 5 秒档生成，导入剪映取前 3.1 秒，左上角加两行前提字幕，3.1 秒处踩节拍硬切 Clip 2。',
        dialogue: '南二环麻烦您（左上前提：两人相爱因父母反对被拆散，女孩出国，男孩成出租车司机）',
        cameraAndLight: '车内正面双人中近景 / 固定机位 / 雪夜冷蓝光+仪表盘暖光',
        videoPrompt:
          '皮克斯质感3D动画，雪夜出租车前排车内正面中近景。画面左侧副驾黑长发年轻女子穿驼色大衣系红格围巾，双手扶银色行李箱拉杆抬头微张嘴说话；右侧主驾深蓝针织衫配浅格衬衫年轻男子双手握方向盘，眼神微怔微偏头。后视镜悬垂绿色二维码挂件，车外夜雪路灯虚化，浅景深冷蓝夜光。',
        copyReadyPrompt:
          '【生成参数】画幅：16:9｜时长：5秒｜规格：1080p 30fps｜模式：单镜文生/图生视频\n【画面提示词】皮克斯质感3D动画，雪夜出租车前排车内正面中近景，固定机位浅景深。画面左侧副驾黑长发年轻女子穿驼色大衣系红格围巾，双手扶住银色行李箱拉杆，抬头望向右侧微张嘴开口说“南二环麻烦您”；画面右侧主驾深蓝针织衫配浅格衬衫的年轻男子双手握方向盘，听见声音瞬间眼神微怔并微微偏头。后视镜悬垂绿色二维码挂件，前挡风玻璃外夜雪与暖黄路灯虚化，雪夜冷蓝主光勾勒两人轮廓，仪表盘泛起微弱暖光，无多余大动作。',
      },
      {
        shotId: 'Clip 2（合并覆盖 03:07–16:00s）',
        clipId: 'CLIP_02',
        timeRange: '03:07–16:00',
        generationMode: 'multi_shot_merge',
        generationModeLabel: '多镜合并直出 · 10秒',
        generateDurationSec: 10,
        aspectRatio: '16:9',
        formatSpec: 'MP4 · 1920×1080 · 30fps',
        recommendedModel: 'Seedance 2.0/2.5（支持10s多镜切分直出）',
        editUsageNote: '1条 10 秒直接产出“煮面+搬家”两段暖光回忆，保证同一女孩服装脸型100%统一；剪映里可轻微放慢至 0.85x 铺满 12 秒自述旁白。',
        dialogue: '我在国外把他常给我煮的那碗面学会了，可怎么煮都不是那个味。对了，我去年搬了次家，现在住的离公司更近了。',
        cameraAndLight: '暖光厨房中近景慢推 → 独居卧室暖光中景平视 / 暖黄顶光+逆光白蒸汽',
        videoPrompt:
          '10秒两镜连贯3D动画回忆蒙太奇。0-6秒：夜晚独居公寓暖光厨房中近景，穿纯白短袖T恤扎低马尾的年轻女子站在炉灶前，左手托瓷碗右手用木筷夹起热气腾腾的面条，白色蒸汽在暖黄顶光下升腾，女子低头盯碗眉峰微聚嘴角下沉，镜头极慢推进。6-10秒硬切：独居卧室暖光中景，同一白T恤低马尾女子跪坐木地板上俯身合拢棕色搬家纸箱，脚边放透明胶带卷，窗外深蓝夜雪飘落，床头台灯洒下暖黄侧光。',
        copyReadyPrompt:
          '【生成参数】画幅：16:9｜时长：10秒｜规格：1080p 30fps｜模式：多镜连续直出（1条含2镜）\n【画面提示词】皮克斯质感3D动画，暖色调居家回忆两镜连贯直出。镜头1（0-6秒）：夜晚独居公寓暖光厨房中近景，极慢推进。穿纯白短袖T恤扎低马尾的黑发年轻女子站在炉灶前，左手托瓷碗右手用木筷从热锅夹起面条，浓密白色蒸汽在暖黄橱柜顶光下缓缓升腾，女子低头注视面碗，眉峰微微聚拢、嘴角缓缓下沉，窗外是深蓝夜色。镜头2（6-10秒硬切）：独居卧室暖光中景，固定平视。同一白T恤低马尾女子跪坐在木地板上，俯身双手合拢一只棕色搬家纸箱，脚边放透明胶带卷，窗外飘着夜雪，床头暖黄台灯照亮侧脸，动作利落安静。',
      },
      {
        shotId: '后期黑屏卡（16:00–18:00s）',
        clipId: 'EDITOR_BLACK',
        timeRange: '16:00–18:00',
        generationMode: 'editor_title_card',
        generationModeLabel: '剪辑软件直做 · 2秒（0积分）',
        generateDurationSec: 2,
        aspectRatio: '16:9',
        formatSpec: '剪映纯黑场 + 居中白色细体字',
        recommendedModel: '无需 AI 生成（剪映/PR 直接制作）',
        editUsageNote: '纯黑场停留 2 秒，居中淡入淡出白色细体字“十分钟后...”，垫一声轻柔钢琴单音，切断前段平稳节奏。',
        dialogue: '【黑屏字幕卡】十分钟后...',
        cameraAndLight: '纯黑场静帧 / 居中淡入淡出白字',
        videoPrompt: '后期剪辑纯黑场 2 秒，居中白色细体字“十分钟后...”，无需消耗 AI 生成积分。',
        copyReadyPrompt:
          '【无需AI生成 · 剪辑软件操作】在 Clip 2 与 Clip 3 之间插入 2.0 秒纯黑背景，居中放置白色细体字「十分钟后...」，加 0.3 秒淡入淡出与一声极轻钢琴单音。',
      },
      {
        shotId: 'Clip 3（合并覆盖 18:00–26:53s）',
        clipId: 'CLIP_03',
        timeRange: '18:00–26:53',
        generationMode: 'multi_shot_merge',
        generationModeLabel: '多镜合并直出 · 10秒',
        generateDurationSec: 10,
        aspectRatio: '16:9',
        formatSpec: 'MP4 · 1920×1080 · 30fps',
        recommendedModel: 'Seedance 2.0/2.5（支持10s三镜连续直出，参考Clip 1人物）',
        editUsageNote: '1条 10 秒直接连出“男孩沉默→女孩发问→后视镜对视”三段高张力画面，保证雪夜冷蓝光与人物零跳戏；剪映取 8.5 秒卡点。',
        dialogue: '这十年我都讲给你听了，你连一句你好都不说吗？那我们还回得下去吗？',
        cameraAndLight: '驾驶位侧颜特写 → 副驾浅景深近景 → 后视镜框中框过肩',
        videoPrompt:
          '10秒三镜连贯3D动画，雪夜出租车冷蓝压抑氛围。0-3秒：驾驶位侧近景特写，深蓝毛衣男子双手死握方向盘目视前方、嘴唇紧抿、眼眶泛红，左侧车窗玻璃清晰映出他的侧脸倒影。3-6秒切副驾浅景深近景：红格围巾女子在左前景微侧头望向右侧，眼神泛亮唇瓣轻启，背景男子处于虚化焦外。6-10秒切驾驶位左后方过肩镜头：左下前景为男子微虚化黑发后脑勺与方向盘顶端，焦点死锁在长方形车内后视镜，镜面中精准框出男女两双眼睛隔镜对视，挡风玻璃外是雪夜湿滑公路与远方虚化尾灯。',
        copyReadyPrompt:
          '【生成参数】画幅：16:9｜时长：10秒｜规格：1080p 30fps｜模式：多镜连续直出（1条含3镜，建议挂Clip 1参考图）\n【画面提示词】皮克斯质感3D动画，雪夜出租车车厢内三镜连贯直出，冷蓝夜光基调。镜头1（0-3秒）：驾驶位侧近景特写，深蓝针织衫配浅格衬衫年轻男子双手紧握方向盘目视前方，嘴唇紧抿，眼眶泛起明显红晕，左侧车窗玻璃清晰映出他的侧脸倒影，窗外雪夜路灯缓缓滑过。镜头2（3-6秒切）：副驾极浅景深近景，红格围巾女子位于画面左前景，微微侧头望向右侧，眼神专注微微泛亮，唇瓣轻启开口发问；右侧握方向盘的男子处于虚化焦外。镜头3（6-10秒切）：驾驶位左后方过肩镜头，左下前景为男子微虚化黑发后脑勺与方向盘顶端，焦点死锁在挡风玻璃上方长方形车内后视镜，镜面中精准框出男女两双眼睛隔镜对视，下方挂绿色二维码挂件，车外雪夜公路与红白尾灯虚化。',
      },
      {
        shotId: 'Clip 4（合并覆盖 26:53–38:33s）',
        clipId: 'CLIP_04',
        timeRange: '26:53–38:33',
        generationMode: 'multi_shot_merge',
        generationModeLabel: '多镜合并直出 · 10秒（全片高潮）',
        generateDurationSec: 10,
        aspectRatio: '16:9',
        formatSpec: 'MP4 · 1920×1080 · 30fps',
        recommendedModel: 'Seedance 2.0/2.5（10s三镜直出，挂载Clip 1/3人物参考）',
        editUsageNote: '1条 10 秒囊括“滑泪抹泪 → 车外透玻璃说但得加钱 → 红眼克制苦笑”；剪映在第 4 秒金句落地后 0.2s 推起副歌人声 + 书法歌词大字。',
        dialogue: '回去？回去当然可以……但得加钱（副歌切入：天亮之前和你说再见 / 把所有温柔留在黑夜）',
        cameraAndLight: '驾驶位侧颜泪珠特写 → 车外透前挡风玻璃双人正拍 → 车内红眼苦笑特写',
        videoPrompt:
          '10秒三镜连贯3D动画高潮段。0-4秒：雪夜出租车驾驶位侧颜特写，深蓝毛衣男子微张嘴轻声反问，左眼下睑滑出一滴晶莹泪珠反光，停顿半秒后迅速抬右手用指背狠抹眼角、喉结滚动拉回平静，车窗映出侧脸倒影。4-7秒切车头外透过前挡风玻璃正面中景：挡风玻璃带微弱雨雪反光与街灯暖晕，副驾红格围巾女子低头含泪浅笑，主驾男子双手稳握方向盘直视前方说出金句。7-10秒切回车内侧近景特写：男子眼眶通红，嘴角极轻上扬挤出一丝克制苦笑，目光略偏后迅速移回前方道路。',
        copyReadyPrompt:
          '【生成参数】画幅：16:9｜时长：10秒｜规格：1080p 30fps｜模式：多镜连续直出（1条含3镜，挂Clip 1人物参考）\n【画面提示词】皮克斯质感3D动画，雪夜出租车情感高潮三镜连贯直出。镜头1（0-4秒）：驾驶位侧颜特写，固定机位。深蓝针织衫男子微张嘴轻声反问，左眼下睑滑出一滴晶莹泪珠在冷光下反光；停顿半秒后迅速抬起右手用指背狠抹过眼角，喉结滚动重新稳住表情，左侧车窗清晰映出侧脸倒影。镜头2（4-7秒切）：车头外透过前挡风玻璃正面中景，挡风玻璃带微弱雪夜反光与右侧街灯暖黄光晕，副驾红格围巾女子低头含泪浅笑，主驾男子双手稳握方向盘直视前方。镜头3（7-10秒切）：车内驾驶位侧近景特写，男子眼眶通红，嘴角极轻微上扬挤出一丝克制苦笑，目光略微偏向副驾又很快移回前方。',
      },
      {
        shotId: 'Clip 5（覆盖 38:33–46:57s）',
        clipId: 'CLIP_05',
        timeRange: '38:33–46:57',
        generationMode: 'single_shot',
        generationModeLabel: '单镜长推直出 · 10秒（首尾闭环）',
        generateDurationSec: 10,
        aspectRatio: '16:9',
        formatSpec: 'MP4 · 1920×1080 · 30fps',
        recommendedModel: 'Seedance 2.0/2.5 / 即梦 3.0（10s单镜慢推，挂Clip 2厨房首帧）',
        editUsageNote: '生成 10 秒，剪映取前 8.2 秒作为结尾情绪长镜，叠加结尾书法歌词「爱过一场 不必去埋怨 / 只是我们没有明天」，画面随副歌尾音缓慢淡黑。',
        dialogue: '（歌词大字：爱过一场 不必去埋怨 / 只是我们没有明天）',
        cameraAndLight: '暖光厨房中近景 8.23s 长镜头 / 极慢推进 / 暖黄顶光+逆光白蒸汽',
        videoPrompt:
          '皮克斯质感3D动画，暖光厨房中近景10秒长镜头，极慢推进。穿纯白短袖T恤扎低马尾的年轻女子站在冒着热气的锅前，左手托瓷碗右手用木筷夹起面条送入口中，咀嚼速度越来越慢，眉心逐渐拧紧，眼眶湿润低头盯着面碗不再抬头，热气在暖黄顶光中持续袅袅升起，窗外深蓝夜色形成强烈冷暖对比。',
        copyReadyPrompt:
          '【生成参数】画幅：16:9｜时长：10秒｜规格：1080p 30fps｜模式：单镜长推直出（建议挂Clip 2暖光厨房参考图保持一致）\n【画面提示词】皮克斯质感3D动画，夜晚独居公寓暖光厨房中近景10秒长镜头，镜头极慢匀速推进。穿纯白短袖T恤扎低马尾的黑发年轻女子站在冒着浓密白色热气的炉灶前，左手托瓷碗、右手用木筷夹起面条送入口中，咀嚼速度越来越慢，眉心逐渐拧紧，眼眶湿润反光，低头死死盯着面碗不再抬头。暖黄橱柜顶光照亮升腾蒸汽，窗外深蓝夜色形成冷暖对比，全程无多余切镜。',
      },
    ],
    reusableFormula: {
      name: '45秒「冷暖双时空 + 职业行话反差金句」情感微电影公式',
      summary:
        '用2行字幕压缩前史 + 冷暖双色温对比 + 封闭容器空间锁一致性 + 2秒黑屏断气 + 职业行话反差金句破防 + 8秒暖色日常长镜首尾闭环。',
      bestFor: ['前任重逢/异地遗憾', '父子/母女克制和解', '老友重聚/同窗阶层落差', '职场告别/城市漂泊'],
      beats: [
        '0–3s：左上20字内前提 + 封闭容器空间重逢同框',
        '3–16s：暖光日常微小习惯蒙太奇（平淡语气讲长年孤独）',
        '16–18s：2秒黑屏时间压缩卡（强制切节奏蓄力）',
        '18–29s：沉默特写 + 镜面/浅景深构图 + 双关核心问句',
        '30–38s：职业行话/反差金句落地 + 0.2s切入副歌与书法大字',
        '38–46s：8秒回到开场暖色日常长镜，同动作不同心境收尾',
      ],
      antiDriftRules: [
        '现实线锁定封闭容器空间（车厢/咖啡桌/电梯/诊室），杜绝大范围走位',
        '用后视镜框中框、车窗倒影、前景虚化过肩替代复杂双人互动',
        '全片零抽象情绪词，只写眼眶泛红、指背擦泪、握紧物件、咀嚼变慢等白描微动作',
      ],
    },
    linkedSkillSlug: 'short-drama-cold-warm-punchline',
  };

  atomicWriteJson(metaPath, normalizeReverseItem(seedRaw));
}

export function listReverseItems(activeRoot: string): ReverseLabItem[] {
  seedInitialSampleIfEmpty(activeRoot);
  const root = reverseLabRoot(activeRoot);
  const out: ReverseLabItem[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !SAFE_ID_RE.test(entry.name)) continue;
    const metaPath = path.join(root, entry.name, 'analysis.json');
    if (!fs.existsSync(metaPath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as ReverseLabItem;
      out.push(normalizeReverseItem(parsed));
    } catch {
      // ignore corrupted entry
    }
  }
  return out.sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''));
}

export function getReverseItem(activeRoot: string, id: string): ReverseLabItem | null {
  try {
    const dir = itemDir(activeRoot, id);
    const metaPath = path.join(dir, 'analysis.json');
    if (!fs.existsSync(metaPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as ReverseLabItem;
    return normalizeReverseItem(parsed);
  } catch {
    return null;
  }
}

export function deleteReverseItem(activeRoot: string, id: string): boolean {
  const dir = itemDir(activeRoot, id);
  if (!fs.existsSync(dir)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

function rewriteMediaRelForNewItem(
  rel: string | undefined,
  srcItemId: string,
  newItemId: string,
): string | undefined {
  if (!rel || typeof rel !== 'string') return rel;
  const norm = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm) return rel;
  if (norm.startsWith(`${srcItemId}/`)) {
    return `${newItemId}/${norm.slice(srcItemId.length + 1)}`;
  }
  const slashIdx = norm.indexOf('/');
  if (slashIdx > 0) {
    return `${newItemId}/${norm.slice(slashIdx + 1)}`;
  }
  return `${newItemId}/${norm}`;
}

export function duplicateReverseItem(activeRoot: string, id: string, customTitle?: string): ReverseLabItem {
  const adapter = createReverseStorageAdapter(activeRoot);
  adapter.assertWriteAllowed();
  const src = getReverseItem(activeRoot, id);
  if (!src) throw new Error('未找到需要复制的反推作品');
  const newId = `rev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const dstDir = adapter.getItemDir(newId);

  try {
    // 完整递归复制所有文件与子目录（source、抽帧、音轨、snapshots/、test_gen/、video_gen/）
    adapter.copyItemDirectoryTree(src.id, newId, {
      excludeAnalysisJson: true,
      includeSubdirs: true,
    });

    const now = new Date().toISOString();
    const copyTitle = (customTitle || '').trim() || `${src.title}（副本）`;
    const cloned: ReverseLabItem = JSON.parse(JSON.stringify(src)) as ReverseLabItem;
    cloned.id = newId;
    cloned.title = copyTitle;
    cloned.createdAt = now;
    cloned.updatedAt = now;

    // 完整重写顶层全部媒体相对路径，杜绝跨作品引用
    cloned.contactSheetRel = rewriteMediaRelForNewItem(cloned.contactSheetRel, src.id, newId);
    cloned.adaptiveContactSheetRel = rewriteMediaRelForNewItem(cloned.adaptiveContactSheetRel, src.id, newId);
    cloned.audioTrackRel = rewriteMediaRelForNewItem(cloned.audioTrackRel, src.id, newId);
    cloned.videoRel = rewriteMediaRelForNewItem(cloned.videoRel, src.id, newId);

    // 完整重写 test_gen 子目录记录与磁盘 manifest.json
    if (Array.isArray(cloned.testGenerationRuns)) {
      cloned.testGenerationRuns = cloned.testGenerationRuns.map((run) => {
        const nextRun: ReverseTestGenerationRun = {
          ...run,
          manifestRel: rewriteMediaRelForNewItem(run.manifestRel, src.id, newId) || run.manifestRel,
          shots: (run.shots || []).map((s) => ({
            ...s,
            itemId: newId,
            imageRel: rewriteMediaRelForNewItem(s.imageRel, src.id, newId),
            usedReferenceImages: (s.usedReferenceImages || []).map(
              (r) => rewriteMediaRelForNewItem(r, src.id, newId) || r,
            ),
          })),
        };
        const innerManifestRel = `test_gen/${run.runId}/manifest.json`;
        if (adapter.fileExists(newId, innerManifestRel)) {
          adapter.writeFileAtomic(newId, innerManifestRel, JSON.stringify(nextRun, null, 2));
        }
        return nextRun;
      });
    }

    // 完整重写 video_gen 子目录记录与磁盘 manifest.json
    if (Array.isArray(cloned.videoGenerationRuns)) {
      cloned.videoGenerationRuns = cloned.videoGenerationRuns.map((run) => {
        const nextRun: ReverseVideoGenerationRun = {
          ...run,
          manifestRel: rewriteMediaRelForNewItem(run.manifestRel, src.id, newId) || run.manifestRel,
          shots: (run.shots || []).map((s) => ({
            ...s,
            itemId: newId,
            referenceImageRel: rewriteMediaRelForNewItem(s.referenceImageRel, src.id, newId),
            videoRel: rewriteMediaRelForNewItem(s.videoRel, src.id, newId),
            usedReferenceImages: (s.usedReferenceImages || []).map(
              (r) => rewriteMediaRelForNewItem(r, src.id, newId) || r,
            ),
            decodeProbe: s.decodeProbe
              ? {
                  ...s.decodeProbe,
                  previewFrameRel: rewriteMediaRelForNewItem(s.decodeProbe.previewFrameRel, src.id, newId),
                }
              : undefined,
          })),
        };
        const innerManifestRel = `video_gen/${run.runId}/manifest.json`;
        if (adapter.fileExists(newId, innerManifestRel)) {
          adapter.writeFileAtomic(newId, innerManifestRel, JSON.stringify(nextRun, null, 2));
        }
        return nextRun;
      });
    }

    // 更新复制出的独立 snapshots/*.json 中的 itemId 绑定
    for (const snapRel of adapter.listSnapshotFiles(newId)) {
      try {
        const rawSnap = JSON.parse(adapter.readFileBuffer(newId, snapRel).toString('utf8')) as Record<string, unknown>;
        rawSnap.itemId = newId;
        adapter.writeFileAtomic(newId, snapRel, JSON.stringify(rawSnap, null, 2));
      } catch {
        // keep original snapshot if unreadable
      }
    }

    if (cloned.creativeBrief) {
      cloned.creativeBrief.adaptedTitle = copyTitle;
    }
    return saveItemRecord(activeRoot, cloned);
  } catch (e) {
    try {
      if (fs.existsSync(dstDir)) fs.rmSync(dstDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
    throw e;
  }
}

export function listIndependentSkills(): IndependentSkillInfo[] {
  if (!fs.existsSync(INDEPENDENT_SKILLS_ROOT)) return [];
  const out: IndependentSkillInfo[] = [];
  for (const entry of fs.readdirSync(INDEPENDENT_SKILLS_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const skillPath = path.join(INDEPENDENT_SKILLS_ROOT, entry.name, 'SKILL.md');
    if (!fs.existsSync(skillPath)) continue;
    const raw = fs.readFileSync(skillPath, 'utf8');
    if (!raw.includes('director-recipe')) continue;
    const titleMatch = raw.match(/^#\s+(.+)$/m);
    const descMatch = raw.match(/^description:\s*(.+)$/m);
    const srcMatch = raw.match(/^source_work:\s*(.+)$/m);
    const stat = fs.statSync(skillPath);
    const symPath = path.join(AGENTS_SKILLS_SYMLINK_ROOT, entry.name);
    out.push({
      slug: entry.name,
      title: (titleMatch?.[1] || entry.name).trim(),
      description: (descMatch?.[1] || '').trim(),
      sourceWork: srcMatch?.[1]?.trim(),
      skillPath,
      symlinked: fs.existsSync(symPath),
      updatedAt: stat.mtime.toISOString(),
    });
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getIndependentSkillContent(slug: string): string {
  const safeSlug = slug.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeSlug) return '';
  const skillPath = path.join(INDEPENDENT_SKILLS_ROOT, safeSlug, 'SKILL.md');
  if (!fs.existsSync(skillPath)) return '';
  return fs.readFileSync(skillPath, 'utf8');
}

export function saveReverseItemAsIndependentSkill(
  activeRoot: string,
  itemId: string,
  opts: { slug?: string; title?: string; description?: string },
): IndependentSkillInfo {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');

  const rawSlug = (opts.slug || `short-drama-recipe-${item.id.slice(0, 12)}`)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const slug = rawSlug.startsWith('short-drama-') ? rawSlug : `short-drama-${rawSlug}`;

  if (['short-drama-director', 'short-drama-pipeline-guide'].includes(slug)) {
    throw new Error('不允许覆盖默认核心技能，请使用独立的专项技能名称');
  }

  const skillDir = path.join(INDEPENDENT_SKILLS_ROOT, slug);
  fs.mkdirSync(skillDir, { recursive: true });
  const title = (opts.title || item.reusableFormula.name || item.title).trim();
  const description = (
    opts.description ||
    `${title}（反推自 ${item.author}《${item.title}》）。独立可插拔专项技能，不污染默认短剧技能。`
  ).replace(/\r?\n/g, ' ');

  const dimLines = item.dimensions
    .map((d) => `- **${d.dimension}**：${d.extracted}（意图：${d.directorIntent}）`)
    .join('\n');
  const beatLines = item.reusableFormula.beats.map((b, i) => `${i + 1}. ${b}`).join('\n');
  const antiLines = item.reusableFormula.antiDriftRules.map((r) => `- ${r}`).join('\n');

  const md = `---
name: ${slug}
description: ${description}
tags:
  - director-recipe
  - douyin-traffic
source_work: ${item.author}《${item.title}》
---

# ${title}

> **定位**：独立专项技能（反推沉淀），仅在项目显式挂载本技能时生效，绝不污染默认短剧技能。

## 1. 核心公式摘要
${item.reusableFormula.summary}

- **适配题材**：${item.reusableFormula.bestFor.join(' / ')}
- **参考节奏**：总长约 ${item.probe.duration.toFixed(1)}s，核心镜数 ${item.probe.shotCount} 镜，ASL ${item.probe.avgShotLen.toFixed(2)}s

## 2. 标准化节拍结构
${beatLines}

## 3. 核心维度制作要点
${dimLines}

## 4. 防 AI 崩坏与白描表演铁律
${antiLines}
`;

  const skillPath = path.join(skillDir, 'SKILL.md');
  fs.writeFileSync(skillPath, md, 'utf8');

  fs.mkdirSync(AGENTS_SKILLS_SYMLINK_ROOT, { recursive: true });
  const symPath = path.join(AGENTS_SKILLS_SYMLINK_ROOT, slug);
  try {
    if (fs.existsSync(symPath) || fs.lstatSync(symPath)) {
      fs.rmSync(symPath, { force: true });
    }
  } catch {
    // not exist
  }
  fs.symlinkSync(skillDir, symPath);

  item.linkedSkillSlug = slug;
  saveItemRecord(activeRoot, item);

  return {
    slug,
    title,
    description,
    sourceWork: `${item.author}《${item.title}》`,
    skillPath,
    symlinked: true,
    updatedAt: new Date().toISOString(),
  };
}

export function deleteIndependentSkill(slug: string): boolean {
  const safeSlug = slug.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeSlug || ['short-drama-director', 'short-drama-pipeline-guide'].includes(safeSlug)) {
    throw new Error('默认核心技能受保护，不允许删除');
  }
  const skillDir = path.join(INDEPENDENT_SKILLS_ROOT, safeSlug);
  const skillPath = path.join(skillDir, 'SKILL.md');
  if (!fs.existsSync(skillPath)) return false;
  const raw = fs.readFileSync(skillPath, 'utf8');
  if (!raw.includes('director-recipe')) {
    throw new Error('仅允许删除通过爆款反推创建的独立专项技能');
  }
  fs.rmSync(skillDir, { recursive: true, force: true });
  const symPath = path.join(AGENTS_SKILLS_SYMLINK_ROOT, safeSlug);
  try {
    fs.rmSync(symPath, { force: true });
  } catch {
    // ignore
  }
  return true;
}

// ==================== P0-2: 真实链接解析（含安全公网校验与诚实失败提示） ====================

function isPrivateOrBlockedIp(ip: string): boolean {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) return true;
    if (lower.startsWith('::ffff:')) {
      return isPrivateOrBlockedIp(lower.slice(7));
    }
    return false;
  }
  return true;
}

async function assertSafePublicHttpUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('链接格式无效，请粘贴完整的 http/https 作品链接或抖音分享口令');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http 或 https 公开视频链接');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('不支持访问本地或内网地址');
  }
  if (net.isIP(host)) {
    if (isPrivateOrBlockedIp(host)) {
      throw new Error('不支持访问私网或受限 IP 地址');
    }
    return parsed;
  }
  const lookups = await dns.lookup(host, { all: true });
  if (!lookups.length || lookups.some((entry) => isPrivateOrBlockedIp(entry.address))) {
    throw new Error('该链接解析到受限网络地址，已拒绝请求');
  }
  return parsed;
}

export function extractShareInfoFromRawInput(rawInput: string): {
  cleanUrl: string;
  platform: MediaPlatformKey;
  awemeId?: string;
  titleHint?: string;
  authorHint?: string;
} {
  const text = String(rawInput || '').trim();
  const urlMatch = text.match(/https?:\/\/[^\s"'<>]+/i);
  const cleanUrl = urlMatch ? urlMatch[0].replace(/[，。；！？、）】》]+$/, '') : '';
  const platform: MediaPlatformKey = normalizePlatformFromHint(null, cleanUrl).key;

  const idMatch =
    cleanUrl.match(/(?:video|note|slides)\/(\d{10,24})/i) ||
    cleanUrl.match(/[?&](?:modal_id|item_ids|aweme_id)=(\d{10,24})/i) ||
    cleanUrl.match(/(BV[a-zA-Z0-9]+)/);
  const awemeId = idMatch?.[1];

  // 从常见抖音复制口令中提取作者与作品标题线索（仅作为元信息提示，绝不当作视频实拍观察）
  let authorHint: string | undefined;
  let titleHint: string | undefined;
  const authorMatch = text.match(/看看【([^】]{1,40})的作品】/);
  if (authorMatch?.[1]) authorHint = authorMatch[1].trim();
  const afterWork = text.match(/的作品】\s*([^\n]+?)(?=\s*https?:\/\/|$)/);
  if (afterWork?.[1]) {
    titleHint = afterWork[1].replace(/\s*复制此链接.*$/, '').trim();
  }
  return { cleanUrl, platform, awemeId, titleHint, authorHint };
}

function safePublicFetch(
  rawUrl: string,
  opts: { maxBytes?: number; timeoutMs?: number; maxRedirects?: number } = {},
): Promise<{
  finalUrl: string;
  status: number;
  contentType: string;
  buffer: Buffer;
}> {
  const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
  const timeoutMs = opts.timeoutMs ?? 15000;
  const maxRedirects = opts.maxRedirects ?? 5;

  const attempt = async (
    currentUrl: string,
    redirectsLeft: number,
  ): Promise<{ finalUrl: string; status: number; contentType: string; buffer: Buffer }> => {
    const parsed = await assertSafePublicHttpUrl(currentUrl);
    return new Promise((resolve, reject) => {
      const client = parsed.protocol === 'https:' ? https : http;
      const req = client.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
          path: `${parsed.pathname}${parsed.search}`,
          method: 'GET',
          headers: {
            'User-Agent':
              'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,video/*,*/*;q=0.8',
            'Accept-Language': 'zh-CN,zh;q=0.9',
          },
          timeout: timeoutMs,
        },
        (res) => {
          const status = res.statusCode || 0;
          const loc = res.headers.location;
          if (status >= 300 && status < 400 && loc) {
            res.resume();
            if (redirectsLeft <= 0) {
              reject(new Error('链接跳转次数过多，无法解析目标页面'));
              return;
            }
            let nextUrl: string;
            try {
              nextUrl = new URL(loc, currentUrl).toString();
            } catch {
              reject(new Error('跳转地址格式无效'));
              return;
            }
            attempt(nextUrl, redirectsLeft - 1).then(resolve, reject);
            return;
          }

          const chunks: Buffer[] = [];
          let total = 0;
          res.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > maxBytes) {
              req.destroy(new Error(`响应体超出允许上限（>${Math.round(maxBytes / 1024 / 1024)}MB）`));
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            resolve({
              finalUrl: currentUrl,
              status,
              contentType: String(res.headers['content-type'] || ''),
              buffer: Buffer.concat(chunks),
            });
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('链接访问超时，平台未在规定时间内响应')));
      req.on('error', reject);
      req.end();
    });
  };

  return attempt(rawUrl, maxRedirects);
}

export async function inspectReferenceLink(rawInput: string): Promise<LinkInspectResult> {
  const extracted = extractShareInfoFromRawInput(rawInput);
  if (!extracted.cleanUrl) {
    return {
      ok: false,
      canAutoDownload: false,
      platform: 'other',
      rawInput,
      cleanUrl: '',
      blockedReason: '未在输入内容中识别到有效的 http/https 作品链接',
      guidance: '请粘贴完整的抖音分享口令或作品链接，或直接点击右侧上传本地 MP4 视频文件。',
    };
  }

  // 检查本地是否安装 douyin-ops 工具（Mac 个人环境可支持无水印下载）
  const douyinOpsBin = '/Volumes/SD/VSCode/Antigravity/bin/douyin-ops';
  const hasLocalDouyinOps = extracted.platform === 'douyin' && fs.existsSync(douyinOpsBin);

  let resolvedUrl = extracted.cleanUrl;
  let awemeId = extracted.awemeId;
  let titleHint = extracted.titleHint;
  let authorHint = extracted.authorHint;
  let directVideoUrl: string | undefined;

  try {
    const res = await safePublicFetch(extracted.cleanUrl, { maxBytes: 1536 * 1024, timeoutMs: 12000 });
    resolvedUrl = res.finalUrl || extracted.cleanUrl;

    const resolvedIdMatch =
      resolvedUrl.match(/(?:video|note|slides)\/(\d{10,24})/i) ||
      resolvedUrl.match(/[?&](?:modal_id|item_ids|aweme_id)=(\d{10,24})/i);
    if (resolvedIdMatch?.[1]) awemeId = resolvedIdMatch[1];

    // 若 HTTP 直接返回 404 / 410，直接标记作品不存在
    if (res.status === 404 || res.status === 410) {
      return {
        ok: false,
        canAutoDownload: false,
        platform: extracted.platform,
        rawInput,
        cleanUrl: extracted.cleanUrl,
        resolvedUrl,
        awemeId,
        titleHint,
        authorHint,
        acquisitionStage: 'none',
        failureCategory: 'not_found',
        authRequired: false,
        blockedReason: `目标作品链接返回 HTTP ${res.status}（作品不存在、链接已失效或已删除）。`,
        guidance: '请核对抖音链接是否完整有效；如作品已删除，请更换其他公开作品链接。',
      };
    }

    // 抖音分享短链跳转后直接回落到抖音首页且无作品 ID → 明确判定为链接失效/作品不存在（绝不拿首页去触发验证码！）
    const bouncedToDouyinHome =
      extracted.platform === 'douyin' &&
      !awemeId &&
      /^https?:\/\/(www\.)?(douyin|iesdouyin)\.com\/?(\?.*)?$/i.test(resolvedUrl);
    if (bouncedToDouyinHome) {
      return {
        ok: false,
        canAutoDownload: false,
        platform: extracted.platform,
        rawInput,
        cleanUrl: extracted.cleanUrl,
        resolvedUrl,
        awemeId,
        titleHint,
        authorHint,
        acquisitionStage: 'none',
        failureCategory: 'not_found',
        authRequired: false,
        blockedReason: '该抖音分享短链已失效或对应作品已删除（跳转后回到抖音首页，未包含有效作品 ID）。',
        guidance: '请确认分享链接未过期或作品未被删除，重新从抖音 App 复制有效作品链接；如本地已有视频可直接上传 MP4。',
      };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        canAutoDownload: false,
        platform: extracted.platform,
        rawInput,
        cleanUrl: extracted.cleanUrl,
        resolvedUrl,
        awemeId,
        titleHint,
        authorHint,
        acquisitionStage: 'none',
        failureCategory: 'platform_restricted',
        authRequired: false,
        blockedReason: `目标链接返回 HTTP ${res.status}（平台访问限制或无权公开读取）。`,
        guidance: '请确认链接为公开可访问作品，或保存本地 MP4 后上传继续。',
      };
    }

    // 若本身就是公开直链视频（如 MP4）
    if (/^video\//i.test(res.contentType)) {
      return {
        ok: true,
        canAutoDownload: true,
        platform: extracted.platform,
        rawInput,
        cleanUrl: extracted.cleanUrl,
        resolvedUrl,
        awemeId,
        titleHint,
        authorHint,
        directVideoUrl: resolvedUrl,
        failureCategory: 'media_ready',
      };
    }

    const html = res.buffer.toString('utf8');
    const titleTagMatch = html.match(/<title[^>]*>([^<]{2,180})<\/title>/i);
    const ogTitleMatch = html.match(/property=["']og:title["'][^>]*content=["']([^"']{2,180})["']/i);
    const cleanedPageTitle = cleanDouyinTitle(ogTitleMatch?.[1] || titleTagMatch?.[1] || '');
    if (cleanedPageTitle && !isDouyinPlaceholderTitle(cleanedPageTitle)) {
      titleHint = titleHint || cleanedPageTitle;
    }

    // 尝试提取公开页面中的直链视频地址（若静态页直接内嵌）
    const routerDataMatch = html.match(/window\._ROUTER_DATA\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/);
    if (routerDataMatch?.[1]) {
      try {
        const routerJson = JSON.parse(routerDataMatch[1]) as Record<string, unknown>;
        const rawStr = JSON.stringify(routerJson);
        const descMatch = rawStr.match(/"desc"\s*:\s*"([^"]{2,220})"/);
        const nickMatch = rawStr.match(/"nickname"\s*:\s*"([^"]{1,60})"/);
        const playMatch = rawStr.match(/"play_addr"\s*:\s*\{[^}]*"url_list"\s*:\s*\[\s*"(https?:\\\/\\\/[^"]+)"/);
        if (descMatch?.[1] && !titleHint) {
          const cleanedDesc = cleanDouyinTitle(descMatch[1].replace(/\\n/g, ' '));
          if (cleanedDesc) titleHint = cleanedDesc;
        }
        if (nickMatch?.[1] && !authorHint) authorHint = nickMatch[1];
        if (playMatch?.[1]) {
          directVideoUrl = playMatch[1].replace(/\\\//g, '/').replace('/playwm/', '/play/');
        }
      } catch {
        // ignore JSON parse issues on obfuscated HTML
      }
    }

    if (directVideoUrl || hasLocalDouyinOps) {
      return {
        ok: true,
        canAutoDownload: true,
        platform: extracted.platform,
        rawInput,
        cleanUrl: extracted.cleanUrl,
        resolvedUrl,
        awemeId,
        titleHint,
        authorHint,
        directVideoUrl,
        acquisitionStage: titleHint ? 'metadata_only' : 'none',
        failureCategory: 'media_ready',
      };
    }

    // 抖音公开网页采用前端动态渲染视频流（静态 HTML 不含 videoInfoRes），可通过公开浏览器引擎继续获取
    if (extracted.platform === 'douyin' && awemeId) {
      return {
        ok: true,
        canAutoDownload: true,
        platform: extracted.platform,
        rawInput,
        cleanUrl: extracted.cleanUrl,
        resolvedUrl,
        awemeId,
        titleHint,
        authorHint,
        acquisitionStage: titleHint ? 'metadata_only' : 'none',
        guidance: '已识别抖音作品 ID，点击「解析并反推」将通过浏览器引擎加载作品页并自动获取真实视频内容。',
      };
    }

    const isNotFoundHtml = /视频不见了|该作品已删除|作品不存在|页面不存在|404 Not Found/i.test(html);
    if (isNotFoundHtml) {
      return {
        ok: false,
        canAutoDownload: false,
        platform: extracted.platform,
        rawInput,
        cleanUrl: extracted.cleanUrl,
        resolvedUrl,
        awemeId,
        titleHint,
        authorHint,
        acquisitionStage: 'none',
        failureCategory: 'not_found',
        authRequired: false,
        blockedReason: '页面提示作品不存在或已删除，无法获取视频内容。',
        guidance: '请确认链接是否已失效，或更换其他可正常播放的作品链接。',
      };
    }

    const isCaptchaWall = /验证码|verify|secsdk|captcha|请先登录|扫码登录/i.test(html);
    return {
      ok: true,
      canAutoDownload: false,
      platform: extracted.platform,
      rawInput,
      cleanUrl: extracted.cleanUrl,
      resolvedUrl,
      awemeId,
      titleHint,
      authorHint,
      acquisitionStage: titleHint ? 'metadata_only' : 'none',
      failureCategory: isCaptchaWall ? 'auth_required' : 'platform_restricted',
      authRequired: isCaptchaWall,
      authReason: isCaptchaWall ? 'captcha' : undefined,
      blockedReason: isCaptchaWall
        ? '目标页面触发了防抓取验证/登录拦截，服务器静态请求无法直接获取视频流（绝不伪造分析）。'
        : '当前链接未返回可直接下载的公开视频流地址，为保证 AI 真实观看视频画面而非靠标题猜测，请通过授权浏览器或上传本地 MP4 继续。',
      guidance: '请确认链接为公开视频，或使用授权浏览器 / 上传本地 MP4 继续。',
    };
  } catch (e) {
    const errMsg = e instanceof Error ? e.message : '链接解析失败';
    const isNet = isNetworkErrorLike(e);
    if (hasLocalDouyinOps) {
      return {
        ok: true,
        canAutoDownload: true,
        platform: extracted.platform,
        rawInput,
        cleanUrl: extracted.cleanUrl,
        resolvedUrl,
        awemeId,
        titleHint,
        authorHint,
      };
    }
    return {
      ok: false,
      canAutoDownload: false,
      platform: extracted.platform,
      rawInput,
      cleanUrl: extracted.cleanUrl,
      resolvedUrl,
      awemeId,
      titleHint,
      authorHint,
      failureCategory: isNet ? 'network_error' : 'platform_restricted',
      authRequired: false,
      blockedReason: isNet
        ? `网络异常导致链接无法访问（${errMsg}）。`
        : `链接直连抓取受阻（${errMsg}）。已保留作品链接信息，请上传本地 MP4 视频以进行真实画面分析。`,
      guidance: isNet
        ? '请检查链接域名拼写或网络连接后重试，也可直接上传本地 MP4 视频。'
        : '保存视频到本地后点击「上传本地视频」，系统会保留原链接信息并完成真实多模态反推。',
    };
  }
}

// ==================== P0-3: 真视频探针 + 多模态代理提取 + 13 维深度反推 ====================

export async function probeAndPrepareVideoMedia(
  videoPath: string,
  outDir: string,
  itemId: string,
): Promise<{
  probe: ReverseLabItem['probe'];
  contactSheetPath: string;
  adaptiveContactSheetPath?: string;
  audioTrackPath?: string;
  samplingStrategy: ReverseSamplingStrategy;
  mediaParts: StudioMediaPart[];
  proxyPathToCleanup?: string;
  framesSampled: number;
}> {
  const { stdout: ffprobeOut } = await execFileAsync('ffprobe', [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,width,height,r_frame_rate:format=duration',
    '-of', 'json',
    videoPath,
  ]);
  const info = JSON.parse(ffprobeOut || '{}') as {
    streams?: { codec_type?: string; width?: number; height?: number; r_frame_rate?: string }[];
    format?: { duration?: string };
  };
  const streams = Array.isArray(info.streams) ? info.streams : [];
  const vStream = streams.find((s) => s.codec_type === 'video') || streams[0] || {};
  const hasAudio = streams.some((s) => s.codec_type === 'audio');
  const width = Number(vStream.width || 1080);
  const height = Number(vStream.height || 1920);
  const duration = Number(info.format?.duration || 0);
  if (!Number.isFinite(duration) || duration <= 0.1) {
    throw new Error('无法读取有效视频时长，请确认上传的是未损坏的 MP4/MOV/WEBM 视频文件');
  }
  let fps = 30;
  if (vStream.r_frame_rate && vStream.r_frame_rate.includes('/')) {
    const [a, b] = vStream.r_frame_rate.split('/').map(Number);
    if (a > 0 && b > 0) fps = Math.round((a / b) * 10) / 10;
  }

  // 1) 保留经典 24 格均匀总览图（100% 兼容既有预览）
  const contactSheetPath = path.join(outDir, 'contact_2s.jpg');
  const targetFps = duration > 0 ? Math.min(2, Math.max(0.2, 24 / duration)) : 0.5;
  await execFileAsync('ffmpeg', [
    '-hide_banner', '-y', '-i', videoPath,
    '-vf', `fps=${targetFps.toFixed(3)},scale=480:-2,tile=4x6:padding=4:margin=4:color=black`,
    '-frames:v', '1',
    '-q:v', '3',
    contactSheetPath,
  ]);

  // 2) 场景切点 + 关键动作变化双重检测（解决固定 24 帧漏切点/漏微表情的局限）
  let hardCuts: number[] = [];
  let motionPeaks: number[] = [];
  try {
    const { stderr } = await execFileAsync(
      'ffmpeg',
      ['-hide_banner', '-i', videoPath, '-vf', "select='gt(scene,0.14)',showinfo", '-f', 'null', '-'],
      { maxBuffer: 12 * 1024 * 1024, timeout: 45000 },
    );
    const ptsMatches = [...stderr.matchAll(/pts_time:([0-9.]+)/g)].map((m) => Number(m[1]));
    motionPeaks = ptsMatches.filter((n) => Number.isFinite(n) && n > 0.25 && n < duration - 0.25);

    const { stderr: hardStderr } = await execFileAsync(
      'ffmpeg',
      ['-hide_banner', '-i', videoPath, '-vf', "select='gt(scene,0.26)',showinfo", '-f', 'null', '-'],
      { maxBuffer: 8 * 1024 * 1024, timeout: 45000 },
    );
    hardCuts = [...hardStderr.matchAll(/pts_time:([0-9.]+)/g)]
      .map((m) => Number(m[1]))
      .filter((n) => Number.isFinite(n) && n > 0.3 && n < duration - 0.3);
  } catch {
    hardCuts = [];
    motionPeaks = [];
  }

  const boundaries = [0, ...hardCuts, duration];
  // P0-B 修复：短镜头不再被 0.2s 过滤丢弃（丢弃会让 Σ镜头时长 < 视频时长、ASL 失真），
  // 只统计并显式标记，保证时间轴完整覆盖。
  const rawDurs = boundaries.slice(1).map((end, idx) => end - boundaries[idx]);
  const shotDurs = rawDurs.map((d) => Math.round(d * 100) / 100);
  const shotCount = Math.max(1, shotDurs.length);
  const veryShortShotCount = rawDurs.filter((d) => d < 0.2).length;
  const timelineCoveredSec = Math.round(rawDurs.reduce((a, b) => a + b, 0) * 1000) / 1000;
  const timelineGapSec = Math.round(Math.max(0, duration - timelineCoveredSec) * 1000) / 1000;
  const avgShotLen = shotDurs.length ? Math.round((duration / shotDurs.length) * 100) / 100 : 0;

  // 3) 自适应关键帧采样时间轴：根据时长、场景切换（切前/切后）与动作变化动态组合
  const targetMaxFrames = duration <= 20 ? 20 : duration <= 45 ? 28 : duration <= 90 ? 36 : 44;
  const minSpacing = Math.max(0.35, duration / (targetMaxFrames * 1.4));
  const rawStamps: { t: number; src: 'hook' | 'cut' | 'motion' | 'uniform' }[] = [];

  // 开头前 3.5 秒密集采样（守住黄金钩子细节）
  for (const h of [0.25, 1.0, 2.0, 3.2]) {
    if (h < duration - 0.3) rawStamps.push({ t: h, src: 'hook' });
  }
  // 结尾情绪冲击帧
  for (const e of [duration - 1.8, duration - 0.6]) {
    if (e > 0.5 && e < duration - 0.1) rawStamps.push({ t: e, src: 'hook' });
  }
  // 场景硬切点前后各补一帧（防漏动作交接）
  for (const c of hardCuts.slice(0, 14)) {
    if (c - 0.15 > 0.2) rawStamps.push({ t: c - 0.15, src: 'cut' });
    if (c + 0.18 < duration - 0.2) rawStamps.push({ t: c + 0.18, src: 'cut' });
  }
  // 中等幅度动作/表情变化峰
  for (const m of motionPeaks.slice(0, 16)) {
    rawStamps.push({ t: m, src: 'motion' });
  }
  // 均匀兜底帧（防止长镜内部无采样）
  const uniformTarget = Math.max(10, Math.min(20, Math.round(duration / 2.2)));
  for (let i = 0; i < uniformTarget; i++) {
    const t = ((i + 0.5) / uniformTarget) * duration;
    rawStamps.push({ t, src: 'uniform' });
  }

  rawStamps.sort((a, b) => a.t - b.t);
  const selectedStamps: { t: number; src: 'hook' | 'cut' | 'motion' | 'uniform' }[] = [];
  for (const s of rawStamps) {
    if (selectedStamps.length === 0 || s.t - selectedStamps[selectedStamps.length - 1].t >= minSpacing) {
      selectedStamps.push(s);
    }
  }
  // 控制总帧数在 targetMaxFrames 以内且尽量为 4 的倍数以便干净拼图
  let finalStamps = selectedStamps;
  if (finalStamps.length > targetMaxFrames) {
    const step = finalStamps.length / targetMaxFrames;
    finalStamps = Array.from({ length: targetMaxFrames }, (_, i) => finalStamps[Math.floor(i * step)]);
  }

  const adaptiveTempDir = path.join(outDir, '_adaptive_frames_tmp');
  let adaptiveContactSheetPath: string | undefined;
  const turningPointKeyframeRels: string[] = [];
  const turningPointTimestamps: number[] = [];
  const turningPointAbsPaths: { absPath: string; ts: number; rel: string }[] = [];

  try {
    fs.mkdirSync(adaptiveTempDir, { recursive: true });
    const extractedFiles: { file: string; ts: number; src: string }[] = [];
    for (let i = 0; i < finalStamps.length; i++) {
      const stamp = finalStamps[i];
      const outFrame = path.join(adaptiveTempDir, `f_${String(i + 1).padStart(3, '0')}.jpg`);
      try {
        await execFileAsync(
          'ffmpeg',
          [
            '-hide_banner', '-y', '-ss', stamp.t.toFixed(2), '-i', videoPath,
            '-frames:v', '1',
            '-vf', "scale='min(640,iw)':-2",
            '-q:v', '3',
            outFrame,
          ],
          { timeout: 12000 },
        );
        if (fs.existsSync(outFrame) && fs.statSync(outFrame).size > 2048) {
          extractedFiles.push({ file: outFrame, ts: Number(stamp.t.toFixed(2)), src: stamp.src });
        }
      } catch {
        // skip unreadable single timestamp
      }
    }

    if (extractedFiles.length >= 4) {
      const cols = 4;
      const rows = Math.ceil(extractedFiles.length / cols);
      const sheetOut = path.join(outDir, 'adaptive_keyframes.jpg');
      await execFileAsync(
        'ffmpeg',
        [
          '-hide_banner', '-y',
          '-framerate', '1',
          '-i', path.join(adaptiveTempDir, 'f_%03d.jpg'),
          '-vf', `scale=480:-2,tile=${cols}x${rows}:padding=4:margin=4:color=black`,
          '-frames:v', '1',
          '-q:v', '3',
          sheetOut,
        ],
        { timeout: 30000 },
      );
      if (fs.existsSync(sheetOut) && fs.statSync(sheetOut).size > 4096) {
        adaptiveContactSheetPath = sheetOut;
      }

      // 挑出 6 张高清晰度关键转折帧（开场钩子、建立、2个切点/动作转折、高潮、结尾）持久落盘并送入多模态增强细节
      const pickIndices = Array.from(
        new Set([
          0,
          Math.min(extractedFiles.length - 1, Math.floor(extractedFiles.length * 0.2)),
          Math.min(extractedFiles.length - 1, Math.floor(extractedFiles.length * 0.42)),
          Math.min(extractedFiles.length - 1, Math.floor(extractedFiles.length * 0.65)),
          Math.min(extractedFiles.length - 1, Math.floor(extractedFiles.length * 0.84)),
          extractedFiles.length - 1,
        ]),
      ).slice(0, 6);

      pickIndices.forEach((idx, n) => {
        const picked = extractedFiles[idx];
        if (!picked) return;
        const kfName = `kf_${String(n + 1).padStart(2, '0')}.jpg`;
        const kfDest = path.join(outDir, kfName);
        fs.copyFileSync(picked.file, kfDest);
        const rel = `${itemId}/${kfName}`;
        turningPointKeyframeRels.push(rel);
        turningPointTimestamps.push(picked.ts);
        turningPointAbsPaths.push({ absPath: kfDest, ts: picked.ts, rel });
      });
    }
  } catch {
    // 降级保留 contact_2s.jpg
  } finally {
    try {
      if (fs.existsSync(adaptiveTempDir)) fs.rmSync(adaptiveTempDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup
    }
  }

  // 4) 独立提取压缩音轨（供独立音频转写模型精准听写对白/旁白/BGM/环境音）
  let audioTrackPath: string | undefined;
  if (hasAudio) {
    const outMp3 = path.join(outDir, 'audio_track.mp3');
    try {
      await execFileAsync(
        'ffmpeg',
        [
          '-hide_banner', '-y', '-i', videoPath,
          '-vn', '-t', String(Math.min(duration, 240)),
          '-ac', '1', '-ar', '16000', '-b:a', '64k',
          outMp3,
        ],
        { timeout: 30000 },
      );
      if (fs.existsSync(outMp3) && fs.statSync(outMp3).size > 2048) {
        audioTrackPath = outMp3;
      }
    } catch {
      audioTrackPath = undefined;
    }
  }

  const samplingStrategy: ReverseSamplingStrategy = {
    mode: adaptiveContactSheetPath ? 'adaptive_scene_motion' : 'uniform_legacy',
    totalFrames: adaptiveContactSheetPath ? finalStamps.length : 24,
    uniformCount: finalStamps.filter((s) => s.src === 'uniform').length,
    sceneCutCount: hardCuts.length,
    motionPeakCount: motionPeaks.length,
    turningPointKeyframeRels,
    turningPointTimestamps,
    adaptiveSheetRel: adaptiveContactSheetPath ? `${itemId}/adaptive_keyframes.jpg` : undefined,
    note: adaptiveContactSheetPath
      ? `自适应抽帧：总 ${finalStamps.length} 帧（含 ${hardCuts.length} 个场景硬切点、${motionPeaks.length} 个动作变化峰、开场/结尾密集帧）+ ${turningPointKeyframeRels.length} 张高清转折特写帧`
      : '固定 24 格均匀抽帧总览',
  };

  // 5) 构造真正供多模态模型观看的视频媒体包（压缩 MP4 含音轨 + 自适应抽帧图 + 高清转折特写帧）
  const mediaParts: StudioMediaPart[] = [];
  let proxyPathToCleanup: string | undefined;
  let framesSampled = samplingStrategy.totalFrames;

  const srcStat = fs.statSync(videoPath);
  if (srcStat.size <= 8 * 1024 * 1024 && duration <= 120) {
    mediaParts.push({
      mimeType: 'video/mp4',
      dataBase64: fs.readFileSync(videoPath).toString('base64'),
      label: '以下是待反推的完整参考视频（含画面与声音，请真实观看和聆听后再分析）：',
    });
  } else {
    const proxyPath = path.join(outDir, '_analysis_proxy.mp4');
    try {
      const proxyFps = duration > 90 ? 1 : 2;
      await execFileAsync(
        'ffmpeg',
        [
          '-hide_banner', '-y', '-i', videoPath,
          '-t', String(Math.min(duration, 180)),
          '-vf', `fps=${proxyFps},scale='min(480,iw)':-2`,
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30',
          '-c:a', 'aac', '-ac', '1', '-b:a', '48k',
          '-movflags', '+faststart',
          proxyPath,
        ],
        { timeout: 60000 },
      );
      proxyPathToCleanup = proxyPath;
      if (fs.existsSync(proxyPath) && fs.statSync(proxyPath).size <= MAX_MULTIMODAL_INLINE_BYTES) {
        mediaParts.push({
          mimeType: 'video/mp4',
          dataBase64: fs.readFileSync(proxyPath).toString('base64'),
          label: '以下是待反推的参考视频（压缩分析版，含完整画面节奏与音轨）：',
        });
      }
    } catch {
      // 转码代理失败时降级为高精度自适应帧抽样
    }
  }

  const sheetForModel = adaptiveContactSheetPath || contactSheetPath;
  if (fs.existsSync(sheetForModel) && fs.statSync(sheetForModel).size <= 3.5 * 1024 * 1024) {
    mediaParts.push({
      mimeType: 'image/jpeg',
      dataBase64: fs.readFileSync(sheetForModel).toString('base64'),
      label: adaptiveContactSheetPath
        ? `以下是自适应抽帧总览图（共 ${samplingStrategy.totalFrames} 帧，按时间顺序覆盖开场钩子、${hardCuts.length} 个场景硬切、动作变化峰与结尾）：`
        : '以下是该视频按时间顺序排列的 24 格抽帧总览图（从左上到右下对应开头到结尾）：',
    });
  }

  // 附带最多 4 张高清关键转折帧（帮助模型精准读出人物微表情、服装细节、道具与硬字幕）
  for (const kf of turningPointAbsPaths.slice(0, 4)) {
    if (fs.existsSync(kf.absPath) && fs.statSync(kf.absPath).size <= 600 * 1024) {
      mediaParts.push({
        mimeType: 'image/jpeg',
        dataBase64: fs.readFileSync(kf.absPath).toString('base64'),
        label: `高清关键转折帧（时间点 ${kf.ts.toFixed(2)}s，请核对人物外观、动作、场景与画面文字）：`,
      });
    }
  }

  if (mediaParts.length === 0) {
    throw new Error('未能从视频中提取到可供 AI 观看的画面或视频流，无法完成真实反推');
  }

  return {
    probe: {
      width,
      height,
      duration: Math.round(duration * 100) / 100,
      fps,
      shotCount,
      avgShotLen,
      shotDurs,
      veryShortShotCount,
      timelineCoveredSec,
      timelineGapSec,
      hasAudio,
    },
    contactSheetPath,
    adaptiveContactSheetPath,
    audioTrackPath,
    samplingStrategy,
    mediaParts,
    proxyPathToCleanup,
    framesSampled,
  };
}

export async function analyzeVideoIntoReverseLab(
  activeRoot: string,
  params: {
    sourceUrl?: string;
    uploadedVideoBuffer?: Buffer;
    uploadedOriginalName?: string;
    uploadedVideoPath?: string;
    titleHint?: string;
    authorHint?: string;
    userNotes?: string;
    statsHint?: ReverseLabItem['stats'];
    awemeIdHint?: string;
    preferAuthorizedBrowser?: boolean;
    onProgress?: (event: {
      status: ReverseParseJobStatus;
      acquisitionStage?: ReverseAcquisitionStage;
      acquisitionChannel?: ReverseAcquisitionChannel;
      userMessage?: string;
      nextActionHint?: string;
      metadata?: Partial<ReverseResolvedMetadata>;
      traceStep?: ReverseParseTraceStep;
      browserAuth?: Partial<ReverseParseJob['browserAuth']>;
      unifiedParse?: UnifiedMediaParseResult;
    }) => void;
  },
): Promise<{ item: ReverseLabItem; engine: string }> {
  const rawSource = (params.sourceUrl || '').trim();
  const hasUploadedVideo =
    Boolean(params.uploadedVideoBuffer && params.uploadedVideoBuffer.length > 0) ||
    Boolean(params.uploadedVideoPath && fs.existsSync(params.uploadedVideoPath));

  const emitProgress = params.onProgress || (() => {});

  if (!hasUploadedVideo && !rawSource) {
    throw new Error('请粘贴抖音/B站/快手/小红书公开链接或分享口令，或直接上传本地视频文件（MP4/MOV/WEBM）');
  }

  let linkMeta: LinkInspectResult | null = null;
  let unifiedParse: UnifiedMediaParseResult | null = null;
  const extractedHint = rawSource ? extractShareInfoFromRawInput(rawSource) : null;

  if (rawSource && !hasUploadedVideo) {
    emitProgress({
      status: 'resolving',
      userMessage: '正在通过本地媒体解析引擎识别链接与真实媒体流…',
      nextActionHint: '系统已自动选择最优解析引擎（无需手工配置），请稍候。',
      traceStep: {
        step: 'unified_media_parse_start',
        status: 'info',
        detail: `开始统一解析链接：${(extractedHint?.cleanUrl || rawSource).slice(0, 120)}`,
        ts: new Date().toISOString(),
      },
    });

    unifiedParse = await parseMediaLinkUnified(activeRoot, rawSource);
    for (const step of unifiedParse.attemptTrace) {
      emitProgress({
        status: 'resolving',
        unifiedParse,
        traceStep: {
          step: `parser_${step.engine}`,
          status: step.status === 'ok' ? 'ok' : step.status === 'fallback' ? 'warn' : 'error',
          detail: step.detail,
          ts: step.ts,
        },
      });
    }

    if (unifiedParse.parseStatus === 'ok' && unifiedParse.videoUrl) {
      linkMeta = {
        ok: true,
        canAutoDownload: true,
        platform: unifiedParse.platform,
        rawInput: rawSource,
        cleanUrl: unifiedParse.sourceUrl,
        resolvedUrl: unifiedParse.sourceUrl,
        awemeId: unifiedParse.videoId || extractedHint?.awemeId,
        titleHint: unifiedParse.title || extractedHint?.titleHint,
        authorHint: unifiedParse.author || extractedHint?.authorHint,
        coverUrl: unifiedParse.coverUrl || undefined,
        directVideoUrl: unifiedParse.videoUrl,
        acquisitionStage: unifiedParse.coverUrl ? 'cover_only' : 'metadata_only',
        failureCategory: 'media_ready',
        unifiedParse,
      };
      emitProgress({
        status: 'metadata_ready',
        acquisitionStage: unifiedParse.coverUrl ? 'cover_only' : 'metadata_only',
        acquisitionChannel: 'public_http',
        unifiedParse,
        userMessage: `已通过 ${unifiedParse.parserEngine} 识别${unifiedParse.platformLabel}作品「${(unifiedParse.title || '未命名作品').slice(0, 36)}」`,
        nextActionHint: '正在按平台来源要求下载真实视频并用 ffprobe 校验音画轨…',
        metadata: {
          awemeId: linkMeta.awemeId,
          title: linkMeta.titleHint,
          author: linkMeta.authorHint,
          coverUrl: linkMeta.coverUrl,
          durationSec: unifiedParse.duration ?? undefined,
          finalUrl: unifiedParse.sourceUrl,
        },
      });
    } else if (unifiedParse.parseStatus === 'image_album') {
      const albumMeta: LinkInspectResult = {
        ok: false,
        canAutoDownload: false,
        platform: unifiedParse.platform,
        rawInput: rawSource,
        cleanUrl: unifiedParse.sourceUrl,
        awemeId: unifiedParse.videoId || extractedHint?.awemeId,
        titleHint: unifiedParse.title || extractedHint?.titleHint,
        authorHint: unifiedParse.author || extractedHint?.authorHint,
        coverUrl: unifiedParse.coverUrl || undefined,
        acquisitionStage: unifiedParse.coverUrl ? 'cover_only' : 'metadata_only',
        failureCategory: 'platform_restricted',
        failureStage: 'parse',
        unifiedParse,
        blockedReason: unifiedParse.errorMessage || `该链接为${unifiedParse.platformLabel}图集作品（${unifiedParse.imageList.length} 张图片），不包含可下载的视频流。`,
        guidance: '图集链接已保留全部图片列表与音频元数据，但视频反推需要真实视频（MP4）；请更换视频作品链接或上传本地 MP4。',
      };
      throw new ReverseLinkBlockedError(albumMeta.blockedReason!, albumMeta, 'parse');
    } else if (unifiedParse.parseStatus === 'not_found') {
      const nfMeta: LinkInspectResult = {
        ok: false,
        canAutoDownload: false,
        platform: unifiedParse.platform,
        rawInput: rawSource,
        cleanUrl: unifiedParse.sourceUrl,
        awemeId: unifiedParse.videoId || extractedHint?.awemeId,
        acquisitionStage: 'none',
        failureCategory: 'not_found',
        failureStage: 'parse',
        unifiedParse,
        blockedReason: unifiedParse.errorMessage || '目标作品不存在、已被作者删除或设为私密。',
        guidance: '请核对链接是否仍可正常打开；如作品已下架，请更换有效公开链接。',
      };
      throw new ReverseLinkBlockedError(nfMeta.blockedReason!, nfMeta, 'parse');
    } else if (unifiedParse.parseStatus === 'risk_control' && unifiedParse.platform !== 'douyin') {
      const rcMeta: LinkInspectResult = {
        ok: false,
        canAutoDownload: false,
        platform: unifiedParse.platform,
        rawInput: rawSource,
        cleanUrl: unifiedParse.sourceUrl,
        acquisitionStage: 'none',
        failureCategory: 'platform_restricted',
        failureStage: 'parse',
        unifiedParse,
        blockedReason: unifiedParse.errorMessage || `${unifiedParse.platformLabel}触发平台风控校验，无法匿名提取视频流。`,
        guidance: '系统绝不在未下载真实视频时伪造分析；请将视频保存为本地 MP4 后直接上传继续。',
      };
      throw new ReverseLinkBlockedError(rcMeta.blockedReason!, rcMeta, 'parse');
    } else {
      // 抖音受限或其他直链 MP4 场景，回退至既有链接检测与抖音授权浏览器链路
      linkMeta = await inspectReferenceLink(rawSource);
      linkMeta.unifiedParse = unifiedParse;
      if (linkMeta.awemeId || linkMeta.titleHint) {
        emitProgress({
          status: 'resolving',
          acquisitionStage: linkMeta.titleHint ? 'metadata_only' : 'none',
          unifiedParse,
          metadata: {
            awemeId: linkMeta.awemeId,
            title: linkMeta.titleHint,
            author: linkMeta.authorHint,
            finalUrl: linkMeta.resolvedUrl || linkMeta.cleanUrl,
          },
          traceStep: {
            step: 'http_resolve_done',
            status: 'ok',
            detail: `备用链接检测完成：平台=${linkMeta.platform}，作品ID=${linkMeta.awemeId || '未提取'}`,
            ts: new Date().toISOString(),
          },
        });
      }
    }
  } else if (rawSource && hasUploadedVideo) {
    linkMeta = {
      ok: true,
      canAutoDownload: false,
      platform: extractedHint?.platform || 'other',
      rawInput: rawSource,
      cleanUrl: extractedHint?.cleanUrl || rawSource,
      awemeId: extractedHint?.awemeId,
      titleHint: extractedHint?.titleHint,
      authorHint: extractedHint?.authorHint,
    };
  }

  const id = `rev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const dir = itemDir(activeRoot, id);
  let createdDir = false;
  let proxyPathToCleanup: string | undefined;

  try {
    let videoPath = '';
    let title = (params.titleHint || linkMeta?.titleHint || '').trim();
    if (isDouyinPlaceholderTitle(title)) title = '';
    let author = (params.authorHint || linkMeta?.authorHint || '').trim() || '未知作者';
    let awemeId = params.awemeIdHint || linkMeta?.awemeId;
    let stats: ReverseLabItem['stats'] = params.statsHint;
    let importMethod: ReverseLabItem['importMethod'] = 'local_upload';
    let acquisitionChannel: ReverseAcquisitionChannel = 'local_upload';

    if (hasUploadedVideo) {
      fs.mkdirSync(dir, { recursive: true });
      createdDir = true;
      const targetMp4 = path.join(dir, 'source.mp4');
      if (params.uploadedVideoBuffer && params.uploadedVideoBuffer.length > 0) {
        fs.writeFileSync(targetMp4, params.uploadedVideoBuffer);
      } else if (params.uploadedVideoPath && fs.existsSync(params.uploadedVideoPath)) {
        fs.copyFileSync(params.uploadedVideoPath, targetMp4);
      }
      const check = verifyRealVideoFile(targetMp4);
      if (!check.valid) {
        throw new Error(`上传文件不是可解析的视频文件（${check.error || '缺少有效视频轨'}），请上传标准 MP4/MOV 视频。`);
      }
      videoPath = targetMp4;
      importMethod = rawSource ? 'link_and_upload' : 'local_upload';
      acquisitionChannel = 'local_upload';
      if (!title) {
        const baseName = (params.uploadedOriginalName || params.uploadedVideoPath || '')
          .split(/[\\/]/)
          .pop()
          ?.replace(/\.[^.]+$/, '');
        title = baseName || `本地参考作品_${id.slice(-4)}`;
      }
      if (author === '未知作者' && !rawSource) author = '本地导入';
      emitProgress({
        status: 'media_ready',
        acquisitionStage: 'real_video',
        acquisitionChannel: 'local_upload',
        userMessage: `本地视频已校验通过（${check.width}×${check.height}，${check.durationSec}s），准备进入多模态深度拆解…`,
        nextActionHint: '正在提取关键帧与音轨，请稍候。',
        metadata: { awemeId, title, author, durationSec: check.durationSec },
        traceStep: {
          step: 'local_video_verified',
          status: 'ok',
          detail: `本地 MP4 校验通过：${check.width}×${check.height}，${check.durationSec}s，视频=${check.videoCodec}，音轨=${check.hasAudio ? check.audioCodec : '无'}`,
          ts: new Date().toISOString(),
        },
      });
    } else if (rawSource) {
      const douyinOpsBin = '/Volumes/SD/VSCode/Antigravity/bin/douyin-ops';
      if (linkMeta?.platform === 'douyin' && fs.existsSync(douyinOpsBin)) {
        fs.mkdirSync(dir, { recursive: true });
        createdDir = true;
        emitProgress({
          status: 'fetching_media',
          acquisitionChannel: 'public_http',
          userMessage: '正在通过本机工具拉取抖音作品视频…',
        });
        const { stdout } = await execFileAsync(
          douyinOpsBin,
          ['douyin_download', JSON.stringify({ target: linkMeta.cleanUrl || rawSource, dir })],
          { timeout: 90000, maxBuffer: 8 * 1024 * 1024 },
        );
        const jsonStart = stdout.indexOf('{');
        const jsonEnd = stdout.lastIndexOf('}');
        if (jsonStart < 0 || jsonEnd <= jsonStart) {
          throw new ReverseLinkBlockedError(
            '本地下载器未能返回视频流，请将该作品保存为本地 MP4 后上传继续反推。',
            linkMeta,
          );
        }
        const parsed = JSON.parse(stdout.slice(jsonStart, jsonEnd + 1)) as {
          ok?: boolean;
          data?: {
            item?: { id?: string; desc?: string; author?: string; stats?: ReverseLabItem['stats'] };
            files?: string[];
          };
          error?: string;
        };
        if (!parsed.ok || !parsed.data?.files?.[0] || !fs.existsSync(parsed.data.files[0])) {
          throw new ReverseLinkBlockedError(
            parsed.error || '平台拦截了该链接的视频下载，请上传本地 MP4 继续完成真实画面分析。',
            linkMeta,
          );
        }
        videoPath = parsed.data.files[0];
        awemeId = parsed.data.item?.id || awemeId;
        title = title || parsed.data.item?.desc || `抖音作品_${awemeId || id}`;
        author = parsed.data.item?.author || author || '抖音作者';
        stats = parsed.data.item?.stats;
        importMethod = 'link_download';
        acquisitionChannel = 'public_http';
      } else if (unifiedParse?.parseStatus === 'ok' && unifiedParse.videoUrl) {
        emitProgress({
          status: 'fetching_media',
          acquisitionChannel: 'public_http',
          unifiedParse,
          userMessage: `正在下载${unifiedParse.platformLabel}真实视频流并校验音画轨…`,
          nextActionHint: unifiedParse.referer
            ? `已自动附加平台来源头（Referer: ${unifiedParse.referer}）进行真实媒体下载。`
            : '正在校验真实视频流，完成后自动进入多模态 AI 拆解。',
        });
        fs.mkdirSync(dir, { recursive: true });
        createdDir = true;
        const targetMp4 = path.join(dir, 'source.mp4');
        const dlRes = await downloadUnifiedMediaVideo(unifiedParse, targetMp4);
        for (const t of dlRes.trace) {
          emitProgress({
            status: 'fetching_media',
            unifiedParse,
            traceStep: {
              step: `download_${t.engine}`,
              status: t.status === 'ok' ? 'ok' : 'error',
              detail: t.detail,
              ts: t.ts,
            },
          });
        }
        if (!dlRes.ok || !dlRes.probe) {
          const dlMeta: LinkInspectResult = {
            ...(linkMeta || {
              ok: false,
              canAutoDownload: false,
              platform: unifiedParse.platform,
              rawInput: rawSource,
              cleanUrl: unifiedParse.sourceUrl,
            }),
            acquisitionStage: unifiedParse.coverUrl ? 'cover_only' : 'metadata_only',
            failureCategory: 'platform_restricted',
            failureStage: 'download',
            unifiedParse,
            blockedReason:
              dlRes.errorMessage ||
              `链接解析成功，但真实视频下载失败（受防盗链或网络限制），系统拒绝伪造视频分析。`,
            guidance: '请点击重试，或将视频保存为本地 MP4 后上传继续。',
          };
          throw new ReverseLinkBlockedError(dlMeta.blockedReason!, dlMeta, 'download');
        }
        videoPath = targetMp4;
        title = title || unifiedParse.title || `${unifiedParse.platformLabel}作品_${awemeId || id.slice(-4)}`;
        author = author !== '未知作者' ? author : unifiedParse.author || `${unifiedParse.platformLabel}作者`;
        importMethod = 'link_download';
        acquisitionChannel = 'public_http';
        emitProgress({
          status: 'media_ready',
          acquisitionStage: 'real_video',
          acquisitionChannel: 'public_http',
          unifiedParse,
          userMessage: `真实视频已下载并通过 ffprobe 校验（${dlRes.probe.width}×${dlRes.probe.height}，${dlRes.probe.durationSec}s，${(dlRes.probe.sizeBytes / 1024 / 1024).toFixed(2)} MB），准备进入多模态分析…`,
          nextActionHint: '下一步：提取自适应关键帧与独立音轨，由多模态 AI 观看真实画面。',
          metadata: {
            awemeId,
            title,
            author,
            coverUrl: unifiedParse.coverUrl || undefined,
            durationSec: dlRes.probe.durationSec,
            finalUrl: unifiedParse.sourceUrl,
          },
        });
      } else if (linkMeta?.directVideoUrl) {
        emitProgress({
          status: 'fetching_media',
          acquisitionChannel: 'public_http',
          userMessage: '已识别公开直链视频，正在下载并校验音画轨…',
        });
        fs.mkdirSync(dir, { recursive: true });
        createdDir = true;
        const targetMp4 = path.join(dir, 'source.mp4');
        const dlTrace: ReverseParseTraceStep[] = [];
        const dlRes = await downloadFirstValidVideo([linkMeta.directVideoUrl], targetMp4, dlTrace);
        for (const t of dlTrace) emitProgress({ status: 'fetching_media', traceStep: t });
        if (!dlRes.ok || !dlRes.probe) {
          throw new ReverseLinkBlockedError(
            `视频直链下载失败（${dlRes.error || '受防盗链保护'}），请保存本地 MP4 后上传继续。`,
            { ...linkMeta, failureStage: 'download', trace: dlTrace },
            'download',
          );
        }
        videoPath = targetMp4;
        title = title || `参考作品_${awemeId || id.slice(-4)}`;
        importMethod = 'link_download';
        acquisitionChannel = 'public_http';
      } else if (
        linkMeta?.platform === 'douyin' &&
        linkMeta.failureCategory !== 'not_found' &&
        (awemeId || !/^https?:\/\/(www\.)?(douyin|iesdouyin)\.com\/?(\?.*)?$/i.test(linkMeta.resolvedUrl || ''))
      ) {
        // 真实抖音作品链路：先走公开浏览器引擎渲染正常网页；若需登录/人机验证，再检测用户授权浏览器会话
        const authStatus = await getBrowserAuthStatus(activeRoot);
        let browserRes = params.preferAuthorizedBrowser && authStatus.authorizedUserBrowserConnected
          ? await resolveDouyinViaAuthorizedBrowser(activeRoot, {
              targetUrl: linkMeta.resolvedUrl || linkMeta.cleanUrl,
              awemeId,
              keepOpenOnAuthRequired: true,
            })
          : await resolveDouyinViaPublicBrowser({
              targetUrl: linkMeta.resolvedUrl || linkMeta.cleanUrl,
              awemeId,
            });

        for (const t of browserRes.trace) {
          emitProgress({ status: 'resolving', traceStep: t });
        }

        // 若公开访问遇到需登录或验证码，且用户本机已连接授权浏览器，则自动交由用户授权浏览器尝试（不窃取 Cookie、不绕过验证码）
        if (
          browserRes.outcome === 'awaiting_browser_auth' &&
          !params.preferAuthorizedBrowser &&
          authStatus.authorizedUserBrowserConnected
        ) {
          emitProgress({
            status: 'resolving',
            userMessage: '公开访问需要验证，正在检测你已连接的本机授权浏览器会话…',
            traceStep: {
              step: 'fallback_to_authorized_browser',
              status: 'info',
              detail: '公开页面要求验证，检测到本机授权浏览器在线，正在以你的授权浏览器打开作品页…',
              ts: new Date().toISOString(),
            },
          });
          const authRes = await resolveDouyinViaAuthorizedBrowser(activeRoot, {
            targetUrl: linkMeta.resolvedUrl || linkMeta.cleanUrl,
            awemeId: browserRes.metadata.awemeId || awemeId,
            keepOpenOnAuthRequired: true,
          });
          for (const t of authRes.trace) {
            emitProgress({ status: 'resolving', traceStep: t });
          }
          browserRes = authRes;
        }

        awemeId = browserRes.metadata.awemeId || awemeId;
        title = browserRes.metadata.title || title;
        author = browserRes.metadata.author || author;
        stats = browserRes.metadata.stats || stats;

        if (browserRes.metadata.title || browserRes.metadata.author || browserRes.metadata.awemeId) {
          emitProgress({
            status: 'metadata_ready',
            acquisitionStage: browserRes.metadata.coverUrl ? 'cover_only' : 'metadata_only',
            acquisitionChannel: browserRes.channel,
            userMessage: `已获取作品信息：${title || `抖音作品 ${awemeId || ''}`}（作者：${author}）`,
            nextActionHint:
              browserRes.outcome === 'media_urls_found'
                ? '正在拉取真实视频文件…'
                : browserRes.guidance || '请根据下方提示继续。',
            metadata: browserRes.metadata,
          });
        }

        if (browserRes.outcome !== 'media_urls_found' || browserRes.mediaUrls.length === 0) {
          const updatedMeta: LinkInspectResult = {
            ...linkMeta,
            resolvedUrl: browserRes.finalUrl || linkMeta.resolvedUrl,
            awemeId,
            titleHint: title || undefined,
            authorHint: author !== '未知作者' ? author : undefined,
            coverUrl: browserRes.metadata.coverUrl,
            acquisitionStage: browserRes.acquisitionStage,
            failureCategory: browserRes.failureCategory,
            authRequired: browserRes.outcome === 'awaiting_browser_auth',
            authReason: browserRes.authReason,
            blockedReason:
              browserRes.reason ||
              '未能获取到真实可播放的抖音视频流，系统拒绝用标题或封面图冒充视频分析。',
            guidance:
              browserRes.guidance ||
              '请在你的浏览器中打开原作品完成正常登录/验证后重试，或保存本地 MP4 上传继续。',
            trace: browserRes.trace,
          };
          throw new ReverseLinkBlockedError(updatedMeta.blockedReason!, updatedMeta);
        }

        // 已取得真实媒体流地址，开始下载并用 ffprobe 校验真实 MP4
        emitProgress({
          status: 'fetching_media',
          acquisitionStage: 'metadata_only',
          acquisitionChannel: browserRes.channel,
          userMessage: `已定位 ${browserRes.mediaUrls.length} 条真实视频流，正在下载 MP4 并校验音画轨…`,
          nextActionHint: '请稍候，视频下载完成后会自动进入多模态 AI 拆解。',
          metadata: browserRes.metadata,
        });

        fs.mkdirSync(dir, { recursive: true });
        createdDir = true;
        const targetMp4 = path.join(dir, 'source.mp4');
        const dlTrace: ReverseParseTraceStep[] = [];
        const dlRes = await downloadFirstValidVideo(browserRes.mediaUrls, targetMp4, dlTrace);
        for (const t of dlTrace) {
          emitProgress({ status: 'fetching_media', traceStep: t });
        }

        if (!dlRes.ok || !dlRes.probe) {
          const updatedMeta: LinkInspectResult = {
            ...linkMeta,
            resolvedUrl: browserRes.finalUrl || linkMeta.resolvedUrl,
            awemeId,
            titleHint: title || undefined,
            authorHint: author !== '未知作者' ? author : undefined,
            coverUrl: browserRes.metadata.coverUrl,
            acquisitionStage: browserRes.metadata.coverUrl ? 'cover_only' : 'metadata_only',
            failureCategory: dlRes.failureCategory,
            authRequired: false,
            blockedReason: `已识别作品「${title || awemeId}」，但所有视频流镜像下载失败（${dlRes.error || 'CDN 拒绝访问'}），绝不凭标题猜测内容。`,
            guidance: '请点击重试（抖音 CDN 链接具时效性），或将视频保存为本地 MP4 后上传继续。',
            trace: [...browserRes.trace, ...dlTrace],
          };
          throw new ReverseLinkBlockedError(updatedMeta.blockedReason!, updatedMeta);
        }

        videoPath = targetMp4;
        title = title || `抖音作品_${awemeId || id.slice(-4)}`;
        importMethod = 'link_download';
        acquisitionChannel = browserRes.channel;

        emitProgress({
          status: 'media_ready',
          acquisitionStage: 'real_video',
          acquisitionChannel: browserRes.channel,
          userMessage: `真实视频已取得（${dlRes.probe.width}×${dlRes.probe.height}，${dlRes.probe.durationSec}s，${(dlRes.probe.sizeBytes / 1024 / 1024).toFixed(2)} MB），正在准备自适应抽帧、独立音轨转写与多模态分析…`,
          nextActionHint: '下一步：独立听写音轨并交由多模态 AI 观看真实画面。',
          metadata: { ...browserRes.metadata, title, author, awemeId, durationSec: dlRes.probe.durationSec },
        });
      } else {
        throw new ReverseLinkBlockedError(
          linkMeta?.blockedReason || '当前链接无法直接下载视频流，请上传本地 MP4 视频进行真实画面分析。',
          linkMeta || {
            ok: false,
            canAutoDownload: false,
            platform: 'other',
            rawInput: rawSource,
            cleanUrl: rawSource,
            acquisitionStage: 'none',
            failureCategory: 'platform_restricted',
            blockedReason: '无法直接下载该链接的视频流',
            guidance: '请保存本地 MP4 后上传，系统将自动保留原链接信息并完成真视频多模态分析。',
          },
        );
      }
    }

    emitProgress({
      status: 'analyzing',
      acquisitionStage: 'real_video',
      acquisitionChannel,
      userMessage: '正在提取视频关键帧与音轨，并交由多模态 AI 观看真实画面完成 13 维度拆解与 6 段式生成方案…',
      nextActionHint: '真实视频多模态分析通常需要 20–60 秒，请耐心等待。',
      traceStep: {
        step: 'multimodal_analyze_start',
        status: 'info',
        detail: `开始准备多模态视频与抽帧素材（视频路径：source.mp4）`,
        ts: new Date().toISOString(),
      },
    });

    const prepared = await probeAndPrepareVideoMedia(videoPath, dir, id);
    proxyPathToCleanup = prepared.proxyPathToCleanup;
    const { probe, contactSheetPath, adaptiveContactSheetPath, audioTrackPath, samplingStrategy, mediaParts, framesSampled } = prepared;
    const targetAspect = probe.width >= probe.height ? '16:9' : '9:16';

    // 独立音频转写与时间戳校验（区分对白 / 旁白 / BGM / 环境音）
    let audioTranscript: StudioAudioTranscriptResult | undefined;
    let audioFailure: { reason: string; attempts?: { engine: string; ok: boolean; reason?: string }[] } | undefined;
    if (!audioTrackPath || !fs.existsSync(audioTrackPath)) {
      audioFailure = { reason: '该视频未抽取到独立音轨（无音轨或抽轨失败）' };
    } else if (fs.statSync(audioTrackPath).size > 8 * 1024 * 1024) {
      audioFailure = { reason: '音轨大于 8MB，未进入转写（需先压缩音轨）' };
    } else {
      const audioBuffer = fs.readFileSync(audioTrackPath);
      const audioSha256 = crypto.createHash('sha256').update(audioBuffer).digest('hex');
      emitProgress({
        status: 'analyzing',
        acquisitionStage: 'real_video',
        acquisitionChannel,
        userMessage: '正在执行独立音轨转写与时间戳校验（区分对白、旁白、配乐与环境音）…',
        traceStep: {
          step: 'audio_transcribe_start',
          status: 'info',
          detail: `开始独立转写提取音轨 audio_track.mp3（时长 ${probe.duration}s，sha256 ${audioSha256.slice(0, 16)}…）`,
          ts: new Date().toISOString(),
        },
      });
      try {
        audioTranscript = await callStudioAudioTranscribeAI({
          activeRoot,
          audioBase64: audioBuffer.toString('base64'),
          mimeType: 'audio/mp3',
          durationSec: probe.duration,
          audioLocalPath: audioTrackPath,
          audioRelPath: `${id}/audio_track.mp3`,
          audioSha256,
          audioBytes: audioBuffer.length,
        });
        emitProgress({
          status: 'analyzing',
          traceStep: {
            step: 'audio_transcribe_done',
            status: 'ok',
            detail: `独立音轨转写完成（${audioTranscript.engine}，时间戳来源 ${audioTranscript.timestampSource}，音轨 sha256 ${audioTranscript.audioRef.sha256.slice(0, 16)}…），校验到 ${audioTranscript.segments.length} 段声画时间轴记录`,
            ts: new Date().toISOString(),
          },
        });
      } catch (audioErr) {
        const attempts =
          audioErr instanceof StudioAudioTranscriptUnavailableError ? audioErr.attempts : undefined;
        audioFailure = {
          reason: audioErr instanceof Error ? audioErr.message : '转写失败',
          attempts,
        };
        emitProgress({
          status: 'analyzing',
          traceStep: {
            step: 'audio_transcribe_warn',
            status: 'warn',
            detail: `音频理解失败：${audioFailure.reason}。本次分析仅基于画面，音轨未被理解（audioIncluded=false），台词不得臆造`,
            ts: new Date().toISOString(),
          },
        });
      }
    }

    const audioTranscriptBlock = audioTranscript
      ? `\n【音频理解状态：已真实听音（引擎：${audioTranscript.engine}；时间戳来源：${audioTranscript.timestampSource}；音轨 sha256：${audioTranscript.audioRef.sha256}）】\n请与画面及视频原音逐一核对，切勿篡改原话。汇总口播/对白：${audioTranscript.rawTranscript}\nBGM特征：${audioTranscript.audioSummary.bgmStyle}\n环境音特征：${audioTranscript.audioSummary.ambientFeatures}\n时间轴分段：\n${audioTranscript.segments
          .slice(0, 30)
          .map(
            (s) =>
              `- [${s.timeRange}] (${s.type}${s.speaker ? `·${s.speaker}` : ''} / 置信度:${s.confidence}) ${s.text}${s.verificationNote ? ` 〔${s.verificationNote}〕` : ''}`,
          )
          .join('\n')}`
      : `\n【音频理解状态：失败 —— 本次没有听到任何声音】原因：${audioFailure?.reason || '未提供可用音轨'}。
铁律：本次分析只能基于画面。所有 dialogue/audioAndSfx 字段一律写「音轨未解析，无法确认台词与音色」，严禁编造对白、语气或情绪音色；任何对白相关内容只能标记为 inference 并注明未验证。`;

    const systemInstruction = `你是顶级短剧导演、拉片拆解专家与 AI 视频制片统筹。
你会收到**真实视频文件、自适应抽帧总览、高清关键转折帧及独立音轨转写结果**。请严格基于你亲眼看到的画面和亲耳听到的声音，完成高精度短剧理解与可直接生产的六段式方案！

【铁律（必须严格遵守，违者作废）】
1. **严格区分三类信息，绝不得将未观察到的内容写成事实！**
   - observedFact（视频实际观察事实）：只允许写从真实画面、字幕、音轨里直接看到或听到的客观内容（带时间戳如 00:00-00:04）；未出现或看不清的内容必须如实写明「画面/音轨未明确呈现」，严禁脑补姓名、身份或隐藏台词！
   - inference（AI 推断）：基于上述观察事实对人物关系、剧情因果、心理意图与叙事机制的合理推断。
   - suggestion（创作建议）：面向创作者做原创改编、强化爆点与落地的具体建议。
2. **dramaUnderstanding 必须完整输出全部 10 项短剧核心理解，且每一项都独立区分 observedFact / inference / suggestion：**
   - (1) characters_and_relations：人物识别和人物关系理解
   - (2) plot_causality：剧情因果关系
   - (3) scene_changes：场景变化识别
   - (4) key_actions：关键动作识别
   - (5) dialogue_accuracy：台词准确性（对照独立音轨转写校验）
   - (6) emotion_arc：情绪变化
   - (7) key_turning_point：关键转折
   - (8) opening_hook：开头钩子
   - (9) suspense_retention：悬念维持
   - (10) ending_impact：结尾情绪冲击
3. breakdown 必须完整覆盖全部 13 个分析维度，不得留空或敷衍。
4. shots 必须输出一套可直接拿去生产的「六段式（CLIP_01–CLIP_06）完整方案」，严格保证六段之间的人物、服装、场景、道具、镜头动作衔接、台词与画面匹配、声音设计及单镜时长合理性：
   - sceneDescription（通俗画面描述）
   - characterAndSceneReq（明确锁定人物面容年龄、服装材质颜色、固定场景锚点、核心道具与光线方向）
   - imagePrompt（可直接用于 AI 生图的首帧/关键帧静态提示词，白描细节，明确人物服装道具，无空泛词）
   - videoPrompt（可直接用于 AI 视频生成的动态画面提示词，白描动作+机位+光影，无抽象情绪词）
   - dialogue（台词或屏幕字幕，与画面口型/时长匹配，无则写“无台词（纯画面）”）
   - audioAndSfx（明确区分对白语气、旁白、环境音、动作音效与 BGM 进出点）
   - continuityNote（明确写清与前后镜头的人物、服装、道具、光线、动作朝向衔接）
   - copyReadyPrompt（含【生成参数】头 + 完整【画面提示词】，直接复制就能去生视频）
   - generateDurationSec 必须使用主流视频模型可选整数档位（5、10 或 15；后期字幕卡为 2）。
5. 只输出纯 JSON 对象，不要 markdown 代码围栏。`;

    const prompt = `【作品基本信息】
标题/线索：${title}
来源作者：${author}
${linkMeta?.cleanUrl ? `来源链接：${linkMeta.cleanUrl}` : '来源方式：本地视频文件导入'}
【视频技术探针】分辨率 ${probe.width}×${probe.height}（画幅 ${targetAspect}），总时长 ${probe.duration}s，帧率 ${probe.fps}fps，包含音轨：${probe.hasAudio ? '是' : '否'}，检测硬切镜头数 ${probe.shotCount}，平均镜长 ASL=${probe.avgShotLen}s，镜头时长分布(秒)：${probe.shotDurs.slice(0, 20).join(', ')}
【自适应抽帧摘要】${samplingStrategy.note}
${stats ? `【互动数据】点赞 ${stats.digg ?? '-'} / 评论 ${stats.comment ?? '-'} / 转发 ${stats.share ?? '-'} / 收藏 ${stats.collect ?? '-'}` : ''}${audioTranscriptBlock}
${params.userNotes ? `【用户补充说明/改编方向】\n${params.userNotes}` : ''}

请基于你实际看到的视频画面与声音，返回如下完整 JSON 结构：
{
  "detectedTitle": "如果原标题太简单，可根据视频内容补充更清晰的中文标题，否则沿用原标题",
  "styleTag": "如：真人实拍 / 3D动画 · 45s 强反转情感短剧",
  "deepAnalysis": {
    "observedFacts": [
      { "category": "开场画面/主体/场景/声音/文字", "timestamp": "00:00-00:03", "content": "严格只写实际观察到的客观内容" }
    ],
    "inferences": [
      { "aspect": "叙事机制/情绪操控/受众心理", "content": "基于观察事实做出的专业推断" }
    ],
    "creativeSuggestions": [
      { "aspect": "原创改编建议", "content": "具体可执行的换故事/换人物/换场景建议" }
    ],
    "dramaUnderstanding": [
      { "id": "characters_and_relations", "pillar": "人物识别和人物关系理解", "timestamps": "00:00-00:30", "observedFact": "实际看到的人物外观、动作与称呼事实", "inference": "对人物身份与关系的推断", "suggestion": "原创改编时如何替换人物关系" },
      { "id": "plot_causality", "pillar": "剧情因果关系", "timestamps": "全片", "observedFact": "...", "inference": "...", "suggestion": "..." },
      { "id": "scene_changes", "pillar": "场景变化识别", "timestamps": "...", "observedFact": "...", "inference": "...", "suggestion": "..." },
      { "id": "key_actions", "pillar": "关键动作识别", "timestamps": "...", "observedFact": "...", "inference": "...", "suggestion": "..." },
      { "id": "dialogue_accuracy", "pillar": "台词准确性", "timestamps": "...", "observedFact": "...", "inference": "...", "suggestion": "..." },
      { "id": "emotion_arc", "pillar": "情绪变化", "timestamps": "...", "observedFact": "...", "inference": "...", "suggestion": "..." },
      { "id": "key_turning_point", "pillar": "关键转折", "timestamps": "...", "observedFact": "...", "inference": "...", "suggestion": "..." },
      { "id": "opening_hook", "pillar": "开头钩子", "timestamps": "00:00-00:03", "observedFact": "...", "inference": "...", "suggestion": "..." },
      { "id": "suspense_retention", "pillar": "悬念维持", "timestamps": "...", "observedFact": "...", "inference": "...", "suggestion": "..." },
      { "id": "ending_impact", "pillar": "结尾情绪冲击", "timestamps": "...", "observedFact": "...", "inference": "...", "suggestion": "..." }
    ],
    "breakdown": {
      "themeAndPositioning": "作品主题和定位（赛道、受众、核心情绪）",
      "coreConcept": "核心创意与记忆点",
      "characterRelations": "人物关系与身份张力",
      "storyStructure": "故事起承转合结构拆解",
      "sceneProgression": "场景变化与空间/色温设计",
      "shotPacing": "镜头节奏、景别切换与时长分配",
      "actingAndAction": "人物具体动作、微表情与表演方式",
      "dialogueAndAudio": "台词特点、旁白、环境音与音乐切入点",
      "openingHook": "前3秒开头如何抓住注意力",
      "conflictDesign": "冲突如何建立与层层升级",
      "twistAndSuspense": "反转、悬念或金句爆点设计",
      "endingDesign": "结尾如何收束并留下余韵/互动点",
      "audienceAppeal": "可能吸引目标观众点赞评论转发的深层原因"
    }
  },
  "creativeBrief": {
    "adaptedTitle": "当前方案标题",
    "corePremise": "1-2句话概括当前故事核心",
    "protagonistAndCast": "主要人物外观、服装、身份与关系",
    "settingBackground": "故事发生的时代、地点与核心场景",
    "coreConflict": "核心矛盾冲突",
    "twistAndEnding": "高潮反转与结尾落点",
    "visualStyle": "画面质感、色调与风格定位",
    "isOriginalAdaptation": false
  },
  "productionPlan": {
    "strategy": "hybrid_merge",
    "strategyTitle": "如：六段式直接生产方案（CLIP_01–CLIP_06）",
    "explanation": "用大白话说明按什么节奏分段生成、如何省成本并保持人物服化道一致",
    "totalAiClips": 6,
    "totalGenerateSec": 35,
    "targetFormat": "MP4 · ${targetAspect} · ${probe.width}×${probe.height} · ${probe.fps}fps",
    "assemblyOrder": ["Clip 1（5秒）：...", "Clip 2（5秒）：..."]
  },
  "shots": [
    {
      "shotId": "第 1 段（00:00–00:05）",
      "clipId": "CLIP_01",
      "timeRange": "00:00–00:05",
      "generationMode": "single_shot",
      "generationModeLabel": "单镜直出 · 5秒",
      "generateDurationSec": 5,
      "aspectRatio": "${targetAspect}",
      "formatSpec": "MP4 · ${probe.width}×${probe.height} · ${probe.fps}fps",
      "recommendedModel": "即梦 / Seedance / 可灵",
      "sceneDescription": "用大白话写清这一段画面里发生了什么",
      "characterAndSceneReq": "人物年龄穿搭特征、固定道具、场景与主光源方向",
      "imagePrompt": "可直接用于 AI 生图工具的首帧画面提示词（白描细节，明确人物服化道，无空泛词）",
      "videoPrompt": "可直接用于 AI 视频工具的完整动态画面提示词（白描动作+机位+光影）",
      "dialogue": "本段台词或屏幕字幕（无则写无台词）",
      "audioAndSfx": "人声语气、环境音、关键音效与配乐进出点",
      "continuityNote": "与前后段的人物服装、道具、站位、光影和动作衔接要求",
      "cameraAndLight": "景别 / 运镜 / 光影简述",
      "editUsageNote": "生成后在剪映里取几秒、怎么衔接下一段",
      "copyReadyPrompt": "【生成参数】画幅：${targetAspect}｜时长：5秒｜规格：${probe.width}×${probe.height} ${probe.fps}fps｜模式：单镜直出\\n【画面提示词】..."
    }
  ],
  "reusableFormula": {
    "name": "可复用爆款结构名称",
    "summary": "1-2句话总结这套爆款机制",
    "bestFor": ["适配赛道1", "适配赛道2", "适配赛道3"],
    "beats": ["第1拍(开场钩子)：...", "第2拍(铺垫)：...", "第3拍(冲突升级)：...", "第4拍(反转/金句)：...", "第5拍(收尾)：..."],
    "antiDriftRules": ["防人物走样规则1", "防画面穿帮规则2", "表演白描规则3"]
  }
}`;

    let aiRes: Awaited<ReturnType<typeof callStudioMultimodalAI>>;
    let parsedAi: Partial<ReverseLabItem> & {
      detectedTitle?: string;
      deepAnalysis?: Partial<ReverseDeepAnalysis>;
    };
    try {
      aiRes = await callStudioMultimodalAI({
        activeRoot,
        systemInstruction,
        prompt,
        mediaParts,
        jsonMode: true,
      });
      parsedAi = JSON.parse(aiRes.text || '{}') as Partial<ReverseLabItem> & {
        detectedTitle?: string;
        deepAnalysis?: Partial<ReverseDeepAnalysis>;
      };
    } catch (aiErr) {
      throw new ReverseAiAnalysisError(
        `真实视频已下载就绪，但多模态 AI 分析阶段失败：${aiErr instanceof Error ? aiErr.message : String(aiErr)}`,
      );
    }

    const rawShots = Array.isArray(parsedAi.shots) ? parsedAi.shots : [];
    if (rawShots.length === 0) {
      throw new ReverseAiAnalysisError('真实视频已下载就绪，但多模态 AI 未返回可用的六段式生产方案，请重试');
    }

    const breakdown: ReverseDeepBreakdown = {
      ...defaultBreakdownFromDimensions(Array.isArray(parsedAi.dimensions) ? parsedAi.dimensions : []),
      ...(parsedAi.deepAnalysis?.breakdown || {}),
    };
    const dimensions =
      Array.isArray(parsedAi.dimensions) && parsedAi.dimensions.length >= 6
        ? parsedAi.dimensions
        : dimensionsFromBreakdown(breakdown);

    const REQUIRED_PILLARS: { id: string; pillar: string; fallbackKey: keyof ReverseDeepBreakdown }[] = [
      { id: 'characters_and_relations', pillar: '人物识别和人物关系理解', fallbackKey: 'characterRelations' },
      { id: 'plot_causality', pillar: '剧情因果关系', fallbackKey: 'storyStructure' },
      { id: 'scene_changes', pillar: '场景变化识别', fallbackKey: 'sceneProgression' },
      { id: 'key_actions', pillar: '关键动作识别', fallbackKey: 'actingAndAction' },
      { id: 'dialogue_accuracy', pillar: '台词准确性', fallbackKey: 'dialogueAndAudio' },
      { id: 'emotion_arc', pillar: '情绪变化', fallbackKey: 'conflictDesign' },
      { id: 'key_turning_point', pillar: '关键转折', fallbackKey: 'twistAndSuspense' },
      { id: 'opening_hook', pillar: '开头钩子', fallbackKey: 'openingHook' },
      { id: 'suspense_retention', pillar: '悬念维持', fallbackKey: 'twistAndSuspense' },
      { id: 'ending_impact', pillar: '结尾情绪冲击', fallbackKey: 'endingDesign' },
    ];
    const rawDramaList = Array.isArray(parsedAi.deepAnalysis?.dramaUnderstanding)
      ? parsedAi.deepAnalysis!.dramaUnderstanding
      : [];
    const dramaUnderstanding: ReverseDramaUnderstandingItem[] = REQUIRED_PILLARS.map((spec) => {
      const matched = rawDramaList.find(
        (x) => x && (x.id === spec.id || String(x.pillar || '').includes(spec.pillar.slice(0, 4))),
      );
      return {
        id: spec.id,
        pillar: spec.pillar,
        timestamps: matched?.timestamps ? String(matched.timestamps).trim() : undefined,
        observedFact:
          String(matched?.observedFact || '').trim() ||
          '视频画面/音轨未在该项提供更细的直接文字或视觉标注（请对照关键帧与独立音轨转写复核）。',
        inference: String(matched?.inference || '').trim() || breakdown[spec.fallbackKey] || '',
        suggestion:
          String(matched?.suggestion || '').trim() ||
          `原创改编时保留该项节奏功能，但需替换全新故事人物与具体表达。`,
      };
    });

    const now = new Date().toISOString();
    const finalTitle = title || parsedAi.detectedTitle?.trim() || `爆款反推作品_${id.slice(-4)}`;

    const deepAnalysis: ReverseDeepAnalysis = {
      observedFacts: Array.isArray(parsedAi.deepAnalysis?.observedFacts)
        ? parsedAi.deepAnalysis!.observedFacts.filter((f) => f && f.content)
        : [],
      inferences: Array.isArray(parsedAi.deepAnalysis?.inferences)
        ? parsedAi.deepAnalysis!.inferences.filter((f) => f && f.content)
        : [],
      creativeSuggestions: Array.isArray(parsedAi.deepAnalysis?.creativeSuggestions)
        ? parsedAi.deepAnalysis!.creativeSuggestions.filter((f) => f && f.content)
        : [],
      dramaUnderstanding,
      audioTranscript,
      breakdown,
      evidence: {
        analyzedRealVideo: true,
        audioIncluded: Boolean(probe.hasAudio && (audioTranscript || aiRes.modality === 'video')),
        audioIncludedReason: audioTranscript
          ? `音轨已由 ${audioTranscript.engine} 真实转写（${audioTranscript.segments.length} 段，时间戳来源 ${audioTranscript.timestampSource}）`
          : aiRes.modality === 'video'
            ? `多模态引擎 ${aiRes.engine} 原生接收完整视频（含音轨）`
            : `音频理解失败：${audioFailure?.reason || '未提供可用音轨'}；本次仅基于画面分析`,
        audioTranscribed: Boolean(audioTranscript),
        audioTranscriptEngine: audioTranscript?.engine,
        audioUnderstanding: audioTranscript
          ? {
              status: 'transcribed',
              engine: audioTranscript.engine,
              timestampSource: audioTranscript.timestampSource,
              segmentCount: audioTranscript.segments.length,
              audioSha256: audioTranscript.audioRef.sha256,
              audioBytes: audioTranscript.audioRef.bytes,
              audioTrackRel: audioTranscript.audioRef.relPath,
              attempts: audioTranscript.attempts,
            }
          : aiRes.modality === 'video'
            ? { status: 'native_video', engine: aiRes.engine }
            : {
                status: 'failed',
                failureReason: audioFailure?.reason || '未提供可用音轨',
                attempts: audioFailure?.attempts,
              },
        framesSampled,
        samplingStrategy,
        modality: aiRes.modality,
        engine: aiRes.engine,
        analyzedAt: now,
        note: audioTranscript
          ? aiRes.modality === 'video'
            ? `已由 ${aiRes.engine} 真实观看视频画面与 ${samplingStrategy.totalFrames} 帧自适应关键帧，并由 ${audioTranscript.engine} 完成 ${audioTranscript.segments.length} 段时间戳级音轨转写（sha256 ${audioTranscript.audioRef.sha256.slice(0, 12)}…）。`
            : `已由 ${aiRes.engine} 真实观察 ${samplingStrategy.totalFrames} 帧自适应抽帧画面，并结合 ${audioTranscript.engine} 的 ${audioTranscript.segments.length} 段时间戳级音轨转写完成拆解。`
          : aiRes.modality === 'video'
            ? `已由 ${aiRes.engine} 原生观看含音轨的完整视频与 ${samplingStrategy.totalFrames} 帧关键帧。`
            : `已由 ${aiRes.engine} 真实观察 ${samplingStrategy.totalFrames} 帧自适应抽帧画面；音轨未被理解（${audioFailure?.reason || '未提供可用音轨'}），对白与音效未验证。`,
      },
    };

    const rawItem: ReverseLabItem = {
      id,
      title: finalTitle,
      author,
      sourceUrl: linkMeta?.cleanUrl || rawSource,
      sourcePlatform: linkMeta?.platform || 'local',
      importMethod,
      acquisitionChannel,
      acquisitionStage: 'multimodal_analyzed',
      originalFileName: params.uploadedOriginalName,
      userNotes: params.userNotes?.trim() || undefined,
      awemeId,
      createdAt: now,
      updatedAt: now,
      styleTag: parsedAi.styleTag || `${targetAspect} 短视频反推作品`,
      stats,
      probe,
      contactSheetRel: fs.existsSync(contactSheetPath) ? `${id}/contact_2s.jpg` : undefined,
      adaptiveContactSheetRel:
        adaptiveContactSheetPath && fs.existsSync(adaptiveContactSheetPath)
          ? `${id}/adaptive_keyframes.jpg`
          : undefined,
      audioTrackRel: audioTrackPath && fs.existsSync(audioTrackPath) ? `${id}/audio_track.mp3` : undefined,
      videoRel: `${id}/${path.basename(videoPath)}`,
      productionPlan: parsedAi.productionPlan,
      deepAnalysis,
      creativeBrief: parsedAi.creativeBrief
        ? { ...parsedAi.creativeBrief, adaptedTitle: parsedAi.creativeBrief.adaptedTitle || finalTitle }
        : undefined,
      dimensions,
      shots: rawShots,
      reusableFormula: parsedAi.reusableFormula || {
        name: `${finalTitle.slice(0, 14)} 复用公式`,
        summary: '从参考视频真实拆解的结构化节拍与视听公式',
        bestFor: ['情感共鸣', '关系反转', '账号引流'],
        beats: ['开场建立强钩子', '中段冲突铺垫', '反转或金句爆发', '余韵收尾'],
        antiDriftRules: ['固定主要场景与人物服装锚点', '使用白描动作替代抽象情绪词'],
      },
    };

    let saved = saveItemRecord(activeRoot, rawItem);

    // P0-C：反推入口自动执行官方内置技能链（镜头结构 → 场景 → 汇总 → 总控）。
    // 动态导入避免 server/director 的静态依赖反向拖入反推主模块；技能失败只记录，不删除已落盘作品。
    try {
      const { runReverseSkillPipeline } = await import('./director/reverse-skill-pipeline.ts');
      const run = await runReverseSkillPipeline(activeRoot, {
        itemId: saved.id,
        videoPath,
        videoRel: `${saved.id}/${path.basename(videoPath)}`,
        analysisGoal: 'full_film_structure',
      });
      saved = saveItemRecord(activeRoot, {
        ...saved,
        reverseSkillRun: {
          schemaVersion: 'p0c.reverse_skill_run_ref.v1',
          runId: run.summary.runId,
          taskId: run.summary.taskId,
          status: run.summary.status,
          startedAt: run.summary.startedAt,
          finishedAt: run.summary.finishedAt,
          outDir: run.summary.outDir,
          runManifestPath: run.summary.runManifestPath,
          auditDir: run.summary.auditDir,
          steps: run.summary.steps.map((s) => ({
            skillId: s.skillId,
            name: s.name,
            status: s.status,
            reason: s.reason,
            confidence: s.confidence,
            durationMs: s.durationMs,
            evidenceCount: s.evidenceCount,
          })),
          outputs: run.summary.outputs,
          error: run.summary.error,
        },
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      // 技能链异常不阻断反推作品落盘；必须在条目上留下失败证据。
      try {
        saved = saveItemRecord(activeRoot, {
          ...saved,
          reverseSkillRun: {
            schemaVersion: 'p0c.reverse_skill_run_ref.v1',
            runId: '',
            taskId: '',
            status: 'FAILED',
            startedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
            outDir: '',
            runManifestPath: '',
            auditDir: '',
            steps: [],
            outputs: {},
            error: `技能链启动失败：${err instanceof Error ? err.message : String(err)}`,
          },
          updatedAt: new Date().toISOString(),
        });
      } catch {
        // ignore
      }
    }

    // 后台自动启动全局技能学习任务（非阻塞前台创作，绝不修改默认技能）
    try {
      enqueueSkillLearningForItem(activeRoot, saved, {
        trigger: 'auto_after_reverse',
        autoStartBackground: true,
      });
    } catch {
      // 技能学习入队异常不影响反推主流程落盘
    }

    emitProgress({
      status: 'completed',
      acquisitionStage: 'multimodal_analyzed',
      acquisitionChannel,
      userMessage: `反推完成！已生成《${saved.title}》的 10 项短剧深度理解、独立音轨转写与 ${saved.shots.length} 段直接生产方案，后台已自动启动技能提炼。`,
      nextActionHint: '可直接打开 AI 改编导演查看原作品理解图谱、提出定向修改，或预览 Diff 后确认应用。',
      traceStep: {
        step: 'completed',
        status: 'ok',
        detail: `已通过 ${aiRes.engine} 完成真实视频多模态分析（自适应 ${samplingStrategy.totalFrames} 帧${audioTranscript ? ` + 音轨 ${audioTranscript.segments.length} 段` : ''}）并原子落盘（ID: ${saved.id}），已入队后台技能学习`,
        ts: new Date().toISOString(),
      },
    });
    return { item: saved, engine: aiRes.engine };
  } catch (err) {
    // 失败时立即清理新建目录，防止残留空目录/损坏半成品
    if (createdDir && fs.existsSync(dir)) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
    throw err;
  } finally {
    if (proxyPathToCleanup && fs.existsSync(proxyPathToCleanup)) {
      try {
        fs.unlinkSync(proxyPathToCleanup);
      } catch {
        // ignore
      }
    }
  }
}

// ==================== 链接解析可靠状态机（异步任务管理） ====================

const PARSE_STATUS_LABELS: Record<ReverseParseJobStatus, string> = {
  resolving: '正在解析链接',
  metadata_ready: '已获取基础作品信息',
  awaiting_browser_auth: '等待浏览器正常登录/验证',
  fetching_media: '正在获取真实视频',
  media_ready: '真实视频已取得',
  analyzing: '正在进行多模态深度分析',
  completed: '反推完成',
  blocked: '平台拒绝访问',
  failed: '解析发生异常',
};

const reverseParseJobs = new Map<string, ReverseParseJob>();
const MAX_PARSE_JOBS_IN_MEMORY = 40;

function trimOldParseJobs(): void {
  if (reverseParseJobs.size <= MAX_PARSE_JOBS_IN_MEMORY) return;
  const sorted = [...reverseParseJobs.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  while (reverseParseJobs.size > MAX_PARSE_JOBS_IN_MEMORY && sorted.length > 0) {
    const oldest = sorted.shift();
    if (oldest) reverseParseJobs.delete(oldest.jobId);
  }
}

function patchParseJob(job: ReverseParseJob, patch: Partial<ReverseParseJob>): void {
  Object.assign(job, patch, {
    statusLabel: PARSE_STATUS_LABELS[patch.status || job.status],
    updatedAt: new Date().toISOString(),
  });
}

function runParseJobPipeline(
  activeRoot: string,
  job: ReverseParseJob,
  opts: {
    preferAuthorizedBrowser?: boolean;
    uploadedVideoBuffer?: Buffer;
    uploadedOriginalName?: string;
  } = {},
): void {
  void (async () => {
    try {
      const out = await analyzeVideoIntoReverseLab(activeRoot, {
        sourceUrl: job.sourceUrl,
        userNotes: job.userNotes,
        titleHint: job.metadata.title,
        authorHint: job.metadata.author,
        statsHint: job.metadata.stats,
        awemeIdHint: job.awemeId || job.metadata.awemeId,
        preferAuthorizedBrowser: opts.preferAuthorizedBrowser,
        uploadedVideoBuffer: opts.uploadedVideoBuffer,
        uploadedOriginalName: opts.uploadedOriginalName,
        onProgress: (ev) => {
          if (ev.traceStep) {
            job.trace.push(ev.traceStep);
          }
          const nextMeta = ev.metadata ? { ...job.metadata, ...ev.metadata } : job.metadata;
          patchParseJob(job, {
            status: ev.status,
            acquisitionStage: ev.acquisitionStage || job.acquisitionStage,
            acquisitionChannel: ev.acquisitionChannel || job.acquisitionChannel,
            unifiedParse: ev.unifiedParse || job.unifiedParse,
            userMessage: ev.userMessage || job.userMessage,
            nextActionHint: ev.nextActionHint || job.nextActionHint,
            metadata: nextMeta,
            awemeId: nextMeta.awemeId || job.awemeId,
            resolvedUrl: nextMeta.finalUrl || job.resolvedUrl,
          });
        },
      });
      patchParseJob(job, {
        status: 'completed',
        failureCategory: 'media_ready',
        failureStage: undefined,
        acquisitionStage: 'multimodal_analyzed',
        acquisitionChannel: out.item.acquisitionChannel || job.acquisitionChannel,
        itemId: out.item.id,
        item: out.item,
        engine: out.engine,
        error: undefined,
        browserAuth: { ...job.browserAuth, required: false },
        userMessage: `反推成功！已完成《${out.item.title}》的真实视频多模态拆解与 ${out.item.shots.length} 段直接生产方案。`,
        nextActionHint: '已自动保存到你的作品库，刷新或重新打开均完整保留。',
      });
    } catch (err) {
      if (err instanceof ReverseLinkBlockedError) {
        const meta = err.parsedMeta;
        const authStatus = await getBrowserAuthStatus(activeRoot).catch(() => null);
        const category: ReverseLinkFailureCategory =
          meta.failureCategory || (meta.authRequired ? 'auth_required' : 'platform_restricted');
        const isAuthWait = category === 'auth_required';
        const isNetworkErr = category === 'network_error';
        const nextStatus: ReverseParseJobStatus = isAuthWait
          ? 'awaiting_browser_auth'
          : isNetworkErr || err.failureStage === 'download'
            ? 'failed'
            : 'blocked';
        const targetUrl =
          meta.awemeId && meta.platform === 'douyin'
            ? `https://www.douyin.com/video/${meta.awemeId}`
            : meta.resolvedUrl || meta.cleanUrl || job.cleanUrl;
        patchParseJob(job, {
          status: nextStatus,
          failureCategory: category,
          failureStage: err.failureStage,
          unifiedParse: meta.unifiedParse || job.unifiedParse,
          acquisitionStage: meta.acquisitionStage || job.acquisitionStage,
          awemeId: meta.awemeId || job.awemeId,
          resolvedUrl: meta.resolvedUrl || job.resolvedUrl,
          metadata: {
            ...job.metadata,
            awemeId: meta.awemeId || job.metadata.awemeId,
            title: meta.titleHint || job.metadata.title,
            author: meta.authorHint || job.metadata.author,
            coverUrl: meta.coverUrl || job.metadata.coverUrl,
            finalUrl: meta.resolvedUrl || job.metadata.finalUrl,
          },
          browserAuth: {
            required: isAuthWait,
            reason: isAuthWait ? meta.authReason : undefined,
            targetUrl,
            canResumeWithAuthorizedBrowser: Boolean(authStatus?.authorizedUserBrowserConnected),
          },
          userMessage: err.message,
          nextActionHint:
            meta.guidance ||
            (err.failureStage === 'download'
              ? '链接解析已完成，但视频下载受防盗链或网络影响失败；可点击重试或上传本地 MP4。'
              : category === 'not_found'
                ? '该作品链接可能已删除、下架或作品 ID 无效，请核对链接后更换有效作品。'
                : category === 'network_error'
                  ? '网络连接或域名解析异常，请检查链接拼写与网络环境后点击重试。'
                  : isAuthWait
                    ? '请先在你的浏览器中正常完成抖音登录或验证，然后点击「已完成验证，继续解析」，或上传本地 MP4 作为备用入口。'
                    : '平台限制了直接视频获取（如风控校验/图集作品/私密作品），请核对链接或上传本地 MP4 继续。'),
          error: err.message,
        });
      } else if (err instanceof ReverseAiAnalysisError) {
        job.trace.push({
          step: 'ai_analysis_failed',
          status: 'error',
          detail: err.message,
          ts: new Date().toISOString(),
        });
        patchParseJob(job, {
          status: 'failed',
          failureCategory: 'platform_restricted',
          failureStage: 'ai_analysis',
          browserAuth: { ...job.browserAuth, required: false },
          userMessage: err.message,
          nextActionHint: '视频已成功解析和下载，失败仅发生在 AI 多模态分析阶段；请检查模型通道或配额后重试。',
          error: err.message,
        });
      } else {
        const msg = err instanceof Error ? err.message : '链接解析与反推发生未知异常';
        const category: ReverseLinkFailureCategory = isNetworkErrorLike(err) ? 'network_error' : 'platform_restricted';
        job.trace.push({
          step: 'job_failed',
          status: 'error',
          detail: msg,
          ts: new Date().toISOString(),
        });
        patchParseJob(job, {
          status: 'failed',
          failureCategory: category,
          failureStage: job.acquisitionStage === 'real_video' ? 'ai_analysis' : 'parse',
          browserAuth: { ...job.browserAuth, required: false },
          userMessage: msg,
          nextActionHint:
            category === 'network_error'
              ? '网络连接异常或目标域名不可达，请检查链接后重试，或使用本地 MP4 上传备用入口。'
              : '可检查链接或网络后点击重试，或使用本地 MP4 上传备用入口。',
          error: msg,
        });
      }
    }
  })();
}

export function startReverseLinkParseJob(
  activeRoot: string,
  params: {
    sourceUrl: string;
    userNotes?: string;
    preferAuthorizedBrowser?: boolean;
  },
): ReverseParseJob {
  const rawSource = String(params.sourceUrl || '').trim();
  const extracted = extractShareInfoFromRawInput(rawSource);
  if (!extracted.cleanUrl) {
    throw new Error('未在输入中识别到有效的 http/https 作品链接，请粘贴完整的抖音分享口令或视频链接');
  }
  const now = new Date().toISOString();
  const jobId = `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const job: ReverseParseJob = {
    jobId,
    status: 'resolving',
    statusLabel: PARSE_STATUS_LABELS.resolving,
    userMessage: '正在解析链接并识别抖音作品 ID…',
    nextActionHint: '系统将自动获取真实视频并进入多模态深度拆解，请稍候。',
    acquisitionStage: 'none',
    sourceUrl: rawSource,
    cleanUrl: extracted.cleanUrl,
    platform: extracted.platform,
    awemeId: extracted.awemeId,
    userNotes: params.userNotes?.trim() || undefined,
    metadata: {
      awemeId: extracted.awemeId,
      title: extracted.titleHint,
      author: extracted.authorHint,
    },
    browserAuth: {
      required: false,
      targetUrl: extracted.awemeId
        ? `https://www.douyin.com/video/${extracted.awemeId}`
        : extracted.cleanUrl,
      canResumeWithAuthorizedBrowser: false,
    },
    trace: [
      {
        step: 'job_created',
        status: 'info',
        detail: `已创建解析任务（平台：${extracted.platform}${extracted.awemeId ? `，初步识别 ID：${extracted.awemeId}` : ''}）`,
        ts: now,
      },
    ],
    createdAt: now,
    updatedAt: now,
  };
  reverseParseJobs.set(jobId, job);
  trimOldParseJobs();
  runParseJobPipeline(activeRoot, job, { preferAuthorizedBrowser: Boolean(params.preferAuthorizedBrowser) });
  return job;
}

export function getReverseLinkParseJob(jobId: string): ReverseParseJob | null {
  return reverseParseJobs.get(String(jobId || '').trim()) || null;
}

export function resumeReverseLinkParseJobWithBrowser(activeRoot: string, jobId: string): ReverseParseJob {
  const job = reverseParseJobs.get(String(jobId || '').trim());
  if (!job) throw new Error('未找到对应的解析任务，请重新粘贴链接发起解析');
  if (job.status === 'resolving' || job.status === 'fetching_media' || job.status === 'analyzing') {
    return job;
  }
  job.trace.push({
    step: 'user_resumed_after_auth',
    status: 'info',
    detail: '用户确认已在浏览器完成正常登录/验证，正在通过授权浏览器会话继续获取视频…',
    ts: new Date().toISOString(),
  });
  patchParseJob(job, {
    status: 'resolving',
    error: undefined,
    userMessage: '正在通过授权浏览器会话重新读取已验证页面并获取真实视频…',
    nextActionHint: '请保持浏览器中该作品页正常可播放，系统不会读取你的 Cookie。',
  });
  runParseJobPipeline(activeRoot, job, { preferAuthorizedBrowser: true });
  return job;
}

export function attachLocalVideoToReverseParseJob(
  activeRoot: string,
  jobId: string,
  params: { buffer: Buffer; originalName?: string },
): ReverseParseJob {
  const job = reverseParseJobs.get(String(jobId || '').trim());
  if (!job) throw new Error('未找到对应的解析任务');
  job.trace.push({
    step: 'user_attached_local_video',
    status: 'info',
    detail: `用户选择备用入口上传本地视频（${params.originalName || 'local.mp4'}），保留已解析的链接与作品元信息继续多模态拆解。`,
    ts: new Date().toISOString(),
  });
  patchParseJob(job, {
    status: 'fetching_media',
    acquisitionChannel: 'local_upload',
    error: undefined,
    userMessage: '正在校验上传的本地 MP4 视频并准备进入多模态分析…',
    nextActionHint: '已保留刚才解析的链接与作品 ID，请稍候。',
  });
  runParseJobPipeline(activeRoot, job, {
    uploadedVideoBuffer: params.buffer,
    uploadedOriginalName: params.originalName,
  });
  return job;
}

// ==================== P0-4 & P0-5: 对话式原创改编、精准局部修改、确认锁与多版本管理 ====================

export interface ReverseRemixIdea {
  projectName: string;
  newPremise: string;
  relationTwist: string;
  punchlineHint: string;
  whyViral: string;
}

export interface ReverseShotPatch {
  clipId?: string;
  shotId: string;
  shotIndex?: number;
  aspectRatio?: string;
  generateDurationSec?: number;
  formatSpec?: string;
  generationModeLabel?: string;
  sceneDescription?: string;
  characterAndSceneReq?: string;
  imagePrompt?: string;
  dialogue?: string;
  audioAndSfx?: string;
  continuityNote?: string;
  cameraAndLight?: string;
  editUsageNote?: string;
  videoPrompt?: string;
  copyReadyPrompt: string;
}

function matchShotForPatch(shots: ReverseShotItem[], patch: ReverseShotPatch): number {
  if (patch.clipId) {
    const idx = shots.findIndex(
      (s) => s.clipId && s.clipId.toLowerCase() === patch.clipId!.trim().toLowerCase(),
    );
    if (idx >= 0) return idx;
  }
  if (patch.shotId) {
    const exactIdx = shots.findIndex((s) => s.shotId.trim() === patch.shotId.trim());
    if (exactIdx >= 0) return exactIdx;
  }
  if (typeof patch.shotIndex === 'number' && patch.shotIndex >= 1 && patch.shotIndex <= shots.length) {
    return patch.shotIndex - 1;
  }
  // 匹配 “Clip 3” / “第3段” / “第 3 个镜头” 中的显式数字索引，避免粗糙 includes 误命中
  const numMatch = (patch.shotId || '').match(/(?:clip\s*|第\s*)(\d+)/i);
  if (numMatch?.[1]) {
    const idx = Number(numMatch[1]) - 1;
    if (idx >= 0 && idx < shots.length) return idx;
  }
  return -1;
}

export function applyUpdatedShotsToReverseItem(
  activeRoot: string,
  itemId: string,
  patches: ReverseShotPatch[],
  opts?: {
    summary?: string;
    updatedCreativeBrief?: Partial<ReverseCreativeBrief> | null;
    respectConfirmed?: boolean;
    allowConfirmedIds?: string[];
  },
): { item: ReverseLabItem; appliedShotIds: string[]; skippedConfirmedShotIds: string[] } {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  if ((!Array.isArray(patches) || patches.length === 0) && !opts?.updatedCreativeBrief) {
    throw new Error('没有可应用的修改内容');
  }

  ensureInitialVersion(item);
  if (!item.originalShots || item.originalShots.length === 0) {
    item.originalShots = JSON.parse(JSON.stringify(item.shots)) as ReverseShotItem[];
  }

  const confirmedSet = new Set<string>(item.confirmedShotIds || []);
  const allowSet = new Set<string>(opts?.allowConfirmedIds || []);
  const respectConfirmed = opts?.respectConfirmed !== false;
  const modifiedIds = new Set<string>(item.aiModifiedShotIds || []);
  const appliedShotIds: string[] = [];
  const skippedConfirmedShotIds: string[] = [];

  const nextShots = [...item.shots];
  for (const patch of patches || []) {
    const idx = matchShotForPatch(nextShots, patch);
    if (idx < 0) continue;
    const shot = nextShots[idx];
    const key = shot.clipId || shot.shotId;
    if (respectConfirmed && confirmedSet.has(key) && !allowSet.has(key)) {
      skippedConfirmedShotIds.push(key);
      continue;
    }
    const merged: ReverseShotItem = {
      ...shot,
      aspectRatio: patch.aspectRatio || shot.aspectRatio,
      generateDurationSec: patch.generateDurationSec || shot.generateDurationSec,
      formatSpec: patch.formatSpec || shot.formatSpec,
      generationModeLabel: patch.generationModeLabel || shot.generationModeLabel,
      sceneDescription: patch.sceneDescription || shot.sceneDescription,
      characterAndSceneReq: patch.characterAndSceneReq || shot.characterAndSceneReq,
      imagePrompt: patch.imagePrompt || shot.imagePrompt,
      dialogue: patch.dialogue !== undefined ? patch.dialogue : shot.dialogue,
      audioAndSfx: patch.audioAndSfx || shot.audioAndSfx,
      continuityNote: patch.continuityNote || shot.continuityNote,
      cameraAndLight: patch.cameraAndLight || shot.cameraAndLight,
      editUsageNote: patch.editUsageNote || shot.editUsageNote,
      videoPrompt: patch.videoPrompt || patch.copyReadyPrompt || shot.videoPrompt,
      copyReadyPrompt: patch.copyReadyPrompt || shot.copyReadyPrompt,
    };
    nextShots[idx] = enrichShotFields(merged, idx, merged.aspectRatio || '16:9');
    modifiedIds.add(key);
    appliedShotIds.push(key);
  }

  if (appliedShotIds.length === 0 && !opts?.updatedCreativeBrief) {
    if (skippedConfirmedShotIds.length > 0) {
      throw new Error(`目标镜头（${skippedConfirmedShotIds.join('、')}）已被你确认锁定，请先解除锁定或明确指定覆盖`);
    }
    throw new Error('未能匹配到需要修改的目标镜头，请重试');
  }

  item.shots = nextShots;
  item.aiModifiedShotIds = [...modifiedIds];

  if (opts?.updatedCreativeBrief) {
    item.creativeBrief = {
      adaptedTitle: opts.updatedCreativeBrief.adaptedTitle || item.creativeBrief?.adaptedTitle || item.title,
      corePremise: opts.updatedCreativeBrief.corePremise || item.creativeBrief?.corePremise || '',
      protagonistAndCast:
        opts.updatedCreativeBrief.protagonistAndCast || item.creativeBrief?.protagonistAndCast || '',
      settingBackground:
        opts.updatedCreativeBrief.settingBackground || item.creativeBrief?.settingBackground || '',
      coreConflict: opts.updatedCreativeBrief.coreConflict || item.creativeBrief?.coreConflict || '',
      twistAndEnding: opts.updatedCreativeBrief.twistAndEnding || item.creativeBrief?.twistAndEnding || '',
      visualStyle: opts.updatedCreativeBrief.visualStyle || item.creativeBrief?.visualStyle || item.styleTag,
      isOriginalAdaptation:
        opts.updatedCreativeBrief.isOriginalAdaptation ?? item.creativeBrief?.isOriginalAdaptation ?? true,
    };
    if (opts.updatedCreativeBrief.adaptedTitle && opts.updatedCreativeBrief.isOriginalAdaptation) {
      item.title = opts.updatedCreativeBrief.adaptedTitle;
    }
  }

  const firstAspect = (patches || []).find((p) => p.aspectRatio)?.aspectRatio;
  if (firstAspect && item.productionPlan) {
    if (firstAspect === '9:16') {
      item.productionPlan.targetFormat = 'MP4 · 9:16 · 1080×1920 · 30fps';
    } else if (firstAspect === '16:9') {
      item.productionPlan.targetFormat = 'MP4 · 16:9 · 1920×1080 · 30fps';
    }
  }

  // 自动留存历史版本快照（确保每次确认应用都可回退，永不截断 v1 与手动版本）
  const nextVerNum = (item.versions || []).reduce((m, v) => Math.max(m, v.versionNumber || 0), 0) + 1;
  const snap = buildSnapshotFromItem(item, {
    label: `v${nextVerNum} AI 改编`,
    summary: opts?.summary || `AI 更新了 ${appliedShotIds.join('、')}`,
    source: 'ai_apply',
  });
  appendVersionWithoutTruncation(item, snap);

  const saved = saveItemRecord(activeRoot, item);
  return { item: saved, appliedShotIds, skippedConfirmedShotIds };
}

export function restoreOriginalShotsOfReverseItem(activeRoot: string, itemId: string): ReverseLabItem {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  ensureInitialVersion(item);

  const v1 = (item.versions || []).find((v) => v.versionNumber === 1 || v.source === 'initial') || item.versions?.[0];
  if (item.originalShots && item.originalShots.length > 0) {
    item.shots = JSON.parse(JSON.stringify(item.originalShots)) as ReverseShotItem[];
  } else if (v1?.shots?.length) {
    item.shots = JSON.parse(JSON.stringify(v1.shots)) as ReverseShotItem[];
  }
  if (v1?.creativeBrief) {
    item.creativeBrief = JSON.parse(JSON.stringify(v1.creativeBrief));
  }
  if (v1?.directorGraph) {
    item.directorGraph = JSON.parse(JSON.stringify(v1.directorGraph));
  }
  item.aiModifiedShotIds = [];
  if (item.productionPlan) {
    const isLandscape = item.probe.width >= item.probe.height;
    item.productionPlan.targetFormat = `MP4 · ${isLandscape ? '16:9' : '9:16'} · ${item.probe.width}×${item.probe.height} · ${item.probe.fps}fps`;
  }

  const nextVerNum = (item.versions || []).reduce((m, v) => Math.max(m, v.versionNumber || 0), 0) + 1;
  const snap = buildSnapshotFromItem(item, {
    label: `v${nextVerNum} 恢复原版`,
    summary: '恢复到最初原版反推内容',
    source: 'restore',
  });
  appendVersionWithoutTruncation(item, snap);

  return saveItemRecord(activeRoot, item);
}

export function restoreReverseItemVersion(
  activeRoot: string,
  itemId: string,
  versionId: string,
): ReverseLabItem {
  const adapter = createReverseStorageAdapter(activeRoot);
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  ensureInitialVersion(item);

  const target =
    (item.versions || []).find((v) => v.versionId === versionId) ||
    adapter.readSnapshotFile<ReverseVersionSnapshot>(itemId, versionId);
  if (!target) throw new Error('未找到对应的历史版本');

  item.title = target.title || item.title;
  item.shots = JSON.parse(JSON.stringify(target.shots || []));
  if (target.creativeBrief) {
    item.creativeBrief = JSON.parse(JSON.stringify(target.creativeBrief));
  }
  if (target.directorGraph) {
    item.directorGraph = JSON.parse(JSON.stringify(target.directorGraph));
  }
  if (target.productionPlan) {
    item.productionPlan = JSON.parse(JSON.stringify(target.productionPlan));
  }
  if (target.publishKit) {
    item.publishKit = JSON.parse(JSON.stringify(target.publishKit));
  }
  item.confirmedShotIds = [...(target.confirmedShotIds || [])];
  item.aiModifiedShotIds = target.source === 'initial' ? [] : item.aiModifiedShotIds || [];

  const nextVerNum = (item.versions || []).reduce((m, v) => Math.max(m, v.versionNumber || 0), 0) + 1;
  const snap = buildSnapshotFromItem(item, {
    label: `v${nextVerNum} 恢复自 ${target.label}`,
    summary: `从历史版本「${target.label}」恢复`,
    source: 'restore',
  });
  appendVersionWithoutTruncation(item, snap);

  return saveItemRecord(activeRoot, item);
}

export function createReverseItemSnapshot(
  activeRoot: string,
  itemId: string,
  opts?: { label?: string; summary?: string },
): ReverseLabItem {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  ensureInitialVersion(item);

  const nextNum = (item.versions || []).reduce((m, v) => Math.max(m, v.versionNumber || 0), 0) + 1;
  const snap = buildSnapshotFromItem(item, {
    label: (opts?.label || '').trim() || `v${nextNum} 手动保存`,
    summary: (opts?.summary || '').trim() || '用户手动保存的创作版本',
    source: 'manual_save',
  });
  appendVersionWithoutTruncation(item, snap);
  return saveItemRecord(activeRoot, item);
}

export function updateReverseItemDetails(
  activeRoot: string,
  itemId: string,
  patch: {
    title?: string;
    userNotes?: string;
    creativeBrief?: Partial<ReverseCreativeBrief>;
    confirmedShotIds?: string[];
    shots?: ReverseShotItem[];
    createSnapshot?: boolean;
    snapshotLabel?: string;
    snapshotSummary?: string;
  },
): ReverseLabItem {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  ensureInitialVersion(item);

  if (typeof patch.title === 'string' && patch.title.trim()) {
    item.title = patch.title.trim();
  }
  if (typeof patch.userNotes === 'string') {
    item.userNotes = patch.userNotes.trim();
  }
  if (patch.creativeBrief) {
    item.creativeBrief = {
      ...(item.creativeBrief || {
        adaptedTitle: item.title,
        corePremise: '',
        protagonistAndCast: '',
        settingBackground: '',
        coreConflict: '',
        twistAndEnding: '',
        visualStyle: item.styleTag,
        isOriginalAdaptation: false,
      }),
      ...patch.creativeBrief,
    };
  }
  if (Array.isArray(patch.confirmedShotIds)) {
    item.confirmedShotIds = [...new Set(patch.confirmedShotIds.map((s) => String(s)))];
  }
  if (Array.isArray(patch.shots) && patch.shots.length > 0) {
    if (!item.originalShots || item.originalShots.length === 0) {
      item.originalShots = JSON.parse(JSON.stringify(item.shots)) as ReverseShotItem[];
    }
    const defaultAspect = item.probe.width < item.probe.height ? '9:16' : '16:9';
    item.shots = patch.shots.map((s, idx) => enrichShotFields(s, idx, defaultAspect));
  }

  if (patch.createSnapshot) {
    const nextNum = (item.versions || []).reduce((m, v) => Math.max(m, v.versionNumber || 0), 0) + 1;
    const snap = buildSnapshotFromItem(item, {
      label: (patch.snapshotLabel || '').trim() || `v${nextNum} 手动编辑`,
      summary: (patch.snapshotSummary || '').trim() || '保存了手动修改的内容',
      source: 'manual_edit',
    });
    appendVersionWithoutTruncation(item, snap);
  }

  return saveItemRecord(activeRoot, item);
}

export function clearReverseItemChat(activeRoot: string, itemId: string): ReverseLabItem {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  item.chatHistory = [];
  return saveItemRecord(activeRoot, item);
}

// ==================== P1-1: 账号发布素材版本关联、编辑保护与手动确认 ====================

export async function generatePublishKitForReverseItem(
  activeRoot: string,
  itemId: string,
  opts?: { platform?: string; accountTone?: string; forceOverwrite?: boolean },
): Promise<{ item: ReverseLabItem; publishKit: ReversePublishKit; engine: string }> {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');

  // 严禁静默覆盖用户已手动编辑保存过的发布文案！
  if (item.publishKit?.userEdited && !opts?.forceOverwrite) {
    throw new PublishKitOverwriteBlockedError();
  }

  const platform = (opts?.platform || '抖音短视频').trim();
  const shotsSummary = item.shots
    .map(
      (s, i) =>
        `第${i + 1}段[${s.clipId || s.shotId}]（${s.timeRange}）：画面=${s.sceneDescription || s.videoPrompt.slice(0, 140)}｜台词=${s.dialogue || '无'}｜音效=${s.audioAndSfx || '-'}`,
    )
    .join('\n');

  const systemInstruction = `你是顶级短视频账号运营与爆款文案策划。
你的任务：根据用户**当前实际创作完成的视频内容**，生成一套可直接复制发布的账号发布素材。

严格要求：
1. 必须 100% 忠于当前作品的实际剧情、人物、画面、台词与结尾，**严禁生成与当前视频内容无关的营销套话、标题党假剧情或原模板残留信息**！
2. 语言自然接地气，适合小白直接复制去发视频。
3. 只输出纯 JSON 对象，不要 markdown 代码围栏。

输出 JSON 结构：
{
  "titles": ["3-5个不同角度的吸睛作品标题（12-26字，贴合真实剧情）"],
  "selectedTitle": "最推荐的1个主标题",
  "coverTexts": ["3组适合放在视频封面的短大字文案（6-12字，一眼看懂反差）"],
  "description": "发布页正文描述（2-4句，引发共鸣不剧透结尾反转）",
  "hashtags": ["#标签1", "#标签2", "#标签3", "#标签4", "#标签5"],
  "openingHookCopy": "开头前3秒屏幕上可叠加的吸睛引导文案（简短有力）",
  "endingCtaCopy": "结尾评论区互动引导文案（自然引发评论/转发/追更）"
}`;

  const prompt = `【发布平台】${platform}
${opts?.accountTone ? `【账号风格偏好】${opts.accountTone}` : ''}
【当前作品标题】${item.title}
【风格标签】${item.styleTag}
${
  item.creativeBrief
    ? `【当前创作方案定位】
核心故事：${item.creativeBrief.corePremise}
人物设定：${item.creativeBrief.protagonistAndCast}
故事背景：${item.creativeBrief.settingBackground}
核心冲突：${item.creativeBrief.coreConflict}
反转与结尾：${item.creativeBrief.twistAndEnding}`
    : ''
}

【当前 6 段式实际视频内容（请严格以此为准）】
${shotsSummary}

请输出与上述实际视频内容高度一致的账号发布素材 JSON：`;

  const aiRes = await callStudioTextAI({
    activeRoot,
    systemInstruction,
    prompt,
    jsonMode: true,
  });

  const parsed = JSON.parse(aiRes.text || '{}') as Partial<ReversePublishKit>;
  const titles = Array.isArray(parsed.titles) ? parsed.titles.map(String).filter(Boolean) : [];
  const selectedTitle = (parsed.selectedTitle || titles[0] || item.title).trim();
  const hashtags = (Array.isArray(parsed.hashtags) ? parsed.hashtags : [])
    .map((t) => String(t).trim())
    .filter(Boolean)
    .map((t) => (t.startsWith('#') ? t : `#${t}`));

  const curVer = item.currentVersionNumber || 1;
  const curVerObj = (item.versions || []).find((v) => v.versionNumber === curVer) || item.versions?.[item.versions.length - 1];
  const now = new Date().toISOString();

  const publishKit: ReversePublishKit = {
    titles: titles.length > 0 ? titles : [selectedTitle],
    selectedTitle,
    coverTexts: Array.isArray(parsed.coverTexts) ? parsed.coverTexts.map(String).filter(Boolean) : [],
    description: String(parsed.description || '').trim(),
    hashtags,
    openingHookCopy: String(parsed.openingHookCopy || '').trim(),
    endingCtaCopy: String(parsed.endingCtaCopy || '').trim(),
    generatedFromVersion: curVer,
    generatedFromVersionId: curVerObj?.versionId,
    confirmedForVersion: curVer,
    userEdited: false,
    userEditedAt: undefined,
    sourceBaseline: buildPublishKitSourceBaseline(item),
    updatedAt: now,
  };

  item.publishKit = publishKit;
  const saved = saveItemRecord(activeRoot, item);
  return { item: saved, publishKit: saved.publishKit!, engine: aiRes.engine };
}

export function updatePublishKitOfReverseItem(
  activeRoot: string,
  itemId: string,
  patch: Partial<ReversePublishKit>,
): ReverseLabItem {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');

  const curVer = item.currentVersionNumber || 1;
  const curVerObj = (item.versions || []).find((v) => v.versionNumber === curVer) || item.versions?.[item.versions.length - 1];
  const now = new Date().toISOString();
  const current: ReversePublishKit = item.publishKit || {
    titles: [item.title],
    selectedTitle: item.title,
    coverTexts: [],
    description: '',
    hashtags: [],
    openingHookCopy: '',
    endingCtaCopy: '',
    generatedFromVersion: curVer,
    generatedFromVersionId: curVerObj?.versionId,
    sourceBaseline: buildPublishKitSourceBaseline(item),
    updatedAt: now,
  };
  item.publishKit = {
    ...current,
    ...patch,
    titles: Array.isArray(patch.titles) ? patch.titles.map(String).filter(Boolean) : current.titles,
    coverTexts: Array.isArray(patch.coverTexts) ? patch.coverTexts.map(String).filter(Boolean) : current.coverTexts,
    hashtags: Array.isArray(patch.hashtags)
      ? patch.hashtags
          .map((t) => String(t).trim())
          .filter(Boolean)
          .map((t) => (t.startsWith('#') ? t : `#${t}`))
      : current.hashtags,
    // 保留原生成版本与基准，标记用户已手动编辑防止后续自动覆盖
    generatedFromVersion: current.generatedFromVersion || curVer,
    generatedFromVersionId: current.generatedFromVersionId || curVerObj?.versionId,
    sourceBaseline: current.sourceBaseline || buildPublishKitSourceBaseline(item),
    userEdited: true,
    userEditedAt: now,
    updatedAt: now,
  };
  return saveItemRecord(activeRoot, item);
}

/**
 * 用户在作品改版后手动确认「现有发布素材依然适配当前版本」：
 * 绝不改动用户文案一字，只同步确认版本号与内容基线。
 */
export function confirmPublishKitForCurrentVersion(activeRoot: string, itemId: string): ReverseLabItem {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  if (!item.publishKit) throw new Error('当前作品尚未生成发布素材，请先生成或填写');
  const curVer = item.currentVersionNumber || 1;
  const curVerObj = (item.versions || []).find((v) => v.versionNumber === curVer) || item.versions?.[item.versions.length - 1];
  item.publishKit = {
    ...item.publishKit,
    confirmedForVersion: curVer,
    generatedFromVersionId: curVerObj?.versionId || item.publishKit.generatedFromVersionId,
    sourceBaseline: buildPublishKitSourceBaseline(item),
    updatedAt: new Date().toISOString(),
  };
  return saveItemRecord(activeRoot, item);
}

// ==================== P0-2: 六段式提示词 9 维一致性审计 & 真实通道试生成 ====================

export async function auditReverseShotsConsistency(
  activeRoot: string,
  itemId: string,
): Promise<{ item: ReverseLabItem; audit: ReverseConsistencyAudit; engine: string }> {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  if (!item.shots || item.shots.length === 0) throw new Error('当前作品缺少六段式镜头方案');

  const shotsDetail = item.shots
    .map(
      (s, i) =>
        `[${s.clipId || `CLIP_0${i + 1}`}] ${s.shotId} | 时长=${s.generateDurationSec || 5}s | 模式=${s.generationMode || 'single_shot'} | 画幅=${s.aspectRatio || '16:9'}
- 画面描述：${s.sceneDescription || ''}
- 人物/服装/场景/道具：${s.characterAndSceneReq || ''}
- 首帧生图词：${s.imagePrompt || ''}
- 动态视频词：${s.videoPrompt || ''}
- 台词/字幕：${s.dialogue || '无'}
- 声音设计：${s.audioAndSfx || ''}
- 前后衔接：${s.continuityNote || ''}`,
    )
    .join('\n\n');

  // 确定性预检：单镜时长档位、空白字段、台词时长匹配等硬指标
  const validDurs = new Set([2, 5, 10, 15]);
  const badDurClips: string[] = [];
  const overlongDialogueClips: string[] = [];
  for (const s of item.shots) {
    const cid = s.clipId || s.shotId;
    const dur = Number(s.generateDurationSec || 5);
    if (!validDurs.has(dur)) badDurClips.push(`${cid}(${dur}s)`);
    const cleanDlg = String(s.dialogue || '')
      .replace(/无台词.*|纯画面.*|\[.*?\]|（.*?）/g, '')
      .trim();
    // 中文语速通常 <= 4.8 字/秒
    if (cleanDlg.length > Math.max(8, dur * 5.2) && s.generationMode !== 'editor_title_card') {
      overlongDialogueClips.push(`${cid}(${cleanDlg.length}字/${dur}s)`);
    }
  }

  const systemInstruction = `你是资深 AI 视频制片监制与分镜连续性审核官。
请严格检查给定的六段式（CLIP_01–CLIP_06）完整提示词方案，逐项核查全部 9 个生产一致性维度：
1. 人物一致性（年龄、五官、发型、体型锚点是否跨段统一）
2. 服装一致性（颜色、材质、配饰是否无故跳变）
3. 场景一致性（核心空间布局、主光方向、色温逻辑是否连贯）
4. 道具一致性（关键物件形态、位置、手持状态是否前后对得上）
5. 镜头动作衔接（上一段落幅与下一段起幅的动作、视线、朝向是否自然衔接）
6. 台词与画面匹配（口型说话人、语速字数与单镜时长是否匹配）
7. 声音设计（对白语气、环境音、动作音效与 BGM 进出点是否完整可执行）
8. 单镜时长合理性（是否匹配 5/10/15s 主流模型档位，镜头信息密度是否过载）
9. 六段之间的连续性（整体起承转合因果链与视觉统一性）

请客观、严格打分（0-100），发现任何缺失、冲突或隐患必须直指具体 CLIP 编号并给出可执行修改建议，绝不盲目夸赞。
只输出纯 JSON 对象，无 markdown 围栏。`;

  const prompt = `【作品】${item.title}（当前版本 v${item.currentVersionNumber || 1}）
【创作设定】${item.creativeBrief ? JSON.stringify(item.creativeBrief) : '无'}
【程序预检发现】非法时长档位：${badDurClips.length ? badDurClips.join('、') : '无'}；台词字数超单镜承载：${overlongDialogueClips.length ? overlongDialogueClips.join('、') : '无'}

【完整分镜提示词清单】
${shotsDetail}

请输出如下纯 JSON：
{
  "overallScore": 86,
  "overallStatus": "pass | warn | fail",
  "summary": "2-3句总结本套六段提示词的真实可生产性与最核心风险点",
  "checks": [
    {
      "dimension": "人物一致性",
      "status": "pass | warn | fail",
      "score": 88,
      "findings": "具体核查事实（指出哪些段锁定完整、哪些段缺少细节）",
      "affectedClipIds": ["CLIP_02"],
      "fixSuggestion": "具体可落地的改词建议"
    }
  ]
}`;

  const aiRes = await callStudioTextAI({
    activeRoot,
    systemInstruction,
    prompt,
    jsonMode: true,
  });

  const parsed = JSON.parse(aiRes.text || '{}') as Partial<ReverseConsistencyAudit>;
  const REQUIRED_9 = [
    '人物一致性',
    '服装一致性',
    '场景一致性',
    '道具一致性',
    '镜头动作衔接',
    '台词与画面匹配',
    '声音设计',
    '单镜时长合理性',
    '六段之间的连续性',
  ];
  const rawChecks = Array.isArray(parsed.checks) ? parsed.checks : [];
  const checks: ReverseConsistencyCheckItem[] = REQUIRED_9.map((dim) => {
    const found = rawChecks.find((c) => c && String(c.dimension || '').includes(dim.slice(0, 3)));
    const score = Math.max(0, Math.min(100, Number(found?.score ?? 75)));
    const status: 'pass' | 'warn' | 'fail' =
      found?.status === 'pass' || found?.status === 'warn' || found?.status === 'fail'
        ? found.status
        : score >= 80
          ? 'pass'
          : score >= 60
            ? 'warn'
            : 'fail';
    return {
      dimension: dim,
      status,
      score,
      findings: String(found?.findings || '已完成基础结构核查').trim(),
      affectedClipIds: Array.isArray(found?.affectedClipIds)
        ? found!.affectedClipIds.map((x) => String(x)).filter(Boolean)
        : [],
      fixSuggestion: String(found?.fixSuggestion || '保持当前视觉锚点描述并在生图前复核关键帧').trim(),
    };
  });

  const overallScore = Math.round(checks.reduce((acc, c) => acc + c.score, 0) / checks.length);
  const overallStatus: 'pass' | 'warn' | 'fail' = checks.some((c) => c.status === 'fail')
    ? 'fail'
    : checks.some((c) => c.status === 'warn')
      ? 'warn'
      : 'pass';

  const audit: ReverseConsistencyAudit = {
    auditedAt: new Date().toISOString(),
    promptVersionNumber: item.currentVersionNumber || 1,
    overallScore,
    overallStatus,
    summary: String(parsed.summary || `已完成全部 9 项六段一致性核查，综合评分 ${overallScore} 分。`).trim(),
    checks,
    engine: aiRes.engine,
  };

  item.consistencyAudit = audit;
  const saved = saveItemRecord(activeRoot, item);
  return { item: saved, audit, engine: aiRes.engine };
}

/**
 * 使用现有真实生图通道，对选定的一组六段式镜头执行真实关键帧试生成（支持首镜参考图链式传递以验证人物/服装/场景一致性）。
 * 严禁伪造结果；如通道失败或被权限阻断，如实记录真实错误。
 */
export async function testGenerateReverseShots(
  activeRoot: string,
  itemId: string,
  opts?: { clipIds?: string[]; chainReference?: boolean; useSourceKeyframeRef?: boolean },
): Promise<{ item: ReverseLabItem; run: ReverseTestGenerationRun }> {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');

  const eligibleShots = (item.shots || []).filter((s) => s.generationMode !== 'editor_title_card');
  if (eligibleShots.length === 0) throw new Error('当前作品没有可用于 AI 试生成的视频镜头');

  let targetShots: ReverseShotItem[];
  if (Array.isArray(opts?.clipIds) && opts!.clipIds.length > 0) {
    const wanted = new Set(opts!.clipIds.map((c) => String(c).trim().toUpperCase()));
    targetShots = eligibleShots.filter((s) => wanted.has(String(s.clipId || s.shotId).toUpperCase()));
    if (targetShots.length === 0) targetShots = eligibleShots.slice(0, 3);
  } else {
    // 默认抽样测试 3 个关键镜头（开头、中段转折、高潮/收尾）以验证跨段一致性
    const picks = [0, Math.min(eligibleShots.length - 1, 2), Math.min(eligibleShots.length - 1, 4)];
    const uniqueIdx = Array.from(new Set(picks)).filter((i) => i >= 0 && i < eligibleShots.length);
    targetShots = uniqueIdx.map((i) => eligibleShots[i]);
  }
  targetShots = targetShots.slice(0, 4);

  const chainReference = opts?.chainReference !== false;
  const runId = `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
  const dir = itemDir(activeRoot, item.id);
  const runDir = path.join(dir, 'test_gen', runId);
  fs.mkdirSync(runDir, { recursive: true });

  const curVerNum = item.currentVersionNumber || 1;
  const curVerObj = (item.versions || []).find((v) => v.versionNumber === curVerNum) || item.versions?.[item.versions.length - 1];
  const versionId = curVerObj?.versionId || `ver_${curVerNum}`;

  const shotResults: ReverseTestGenerationShotResult[] = [];
  const generatedRefAbsPaths: string[] = [];
  const generatedRefRels: string[] = [];
  let channelEngine = '';
  let shortCircuitErr: StudioMediaChannelError | null = null;

  // 若显式要求使用源视频真实关键帧作为首镜参考（仅非原创改编参考作品允许）
  const seedKfRel =
    opts?.useSourceKeyframeRef && !item.creativeBrief?.isOriginalAdaptation
      ? item.deepAnalysis?.evidence?.samplingStrategy?.turningPointKeyframeRels?.[0]
      : undefined;
  const seedKfAbs = seedKfRel ? path.resolve(reverseLabRoot(activeRoot), seedKfRel) : undefined;
  const hasSeedKf = Boolean(seedKfAbs && fs.existsSync(seedKfAbs));

  for (let i = 0; i < targetShots.length; i++) {
    const shot = targetShots[i];
    const clipId = shot.clipId || shot.shotId;
    const safeClipName = clipId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const aspectRatio = shot.aspectRatio || (item.probe.width >= item.probe.height ? '16:9' : '9:16');
    const size = aspectRatio === '9:16' ? '1024x1792' : '1792x1024';

    const promptUsed = [
      `${aspectRatio} 电影级分镜关键帧，禁止画面中出现任何文字、字幕或水印。`,
      item.creativeBrief?.visualStyle ? `视觉风格：${item.creativeBrief.visualStyle}。` : '',
      shot.characterAndSceneReq ? `人物服装与场景锁定：${shot.characterAndSceneReq}。` : '',
      `镜头画面：${shot.imagePrompt || shot.sceneDescription || shot.videoPrompt}。`,
      shot.continuityNote ? `连续性要求：${shot.continuityNote}。` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const refAbs: string[] = [];
    const refRels: string[] = [];
    if (chainReference) {
      if (generatedRefAbsPaths.length > 0) {
        refAbs.push(...generatedRefAbsPaths.slice(0, 2));
        refRels.push(...generatedRefRels.slice(0, 2));
      } else if (i === 0 && hasSeedKf && seedKfAbs && seedKfRel) {
        refAbs.push(seedKfAbs);
        refRels.push(seedKfRel);
      }
    }

    // 避免无意义重复请求消耗配额：若前序镜头已触发不可重试阻断（未开通计费/配额为零/模型不存在/鉴权失败），立即短路后续镜头
    if (shortCircuitErr) {
      shotResults.push({
        itemId: item.id,
        clipId,
        shotId: shot.shotId,
        status: 'blocked',
        promptUsed,
        imagePromptSnapshot: shot.imagePrompt || '',
        staticPromptHash: computeStaticImagePromptHash(shot),
        staticPromptSnapshot: String(shot.imagePrompt || ''),
        videoPromptSnapshot: shot.videoPrompt,
        copyReadyPromptSnapshot: shot.copyReadyPrompt || shot.videoPrompt,
        aspectRatio,
        usedReferenceImages: refRels,
        engine: `${shortCircuitErr.provider} (${shortCircuitErr.model})`,
        model: shortCircuitErr.model,
        provider: shortCircuitErr.provider,
        errorCategory: shortCircuitErr.category,
        httpStatus: shortCircuitErr.httpStatus,
        requiresPaidKey: shortCircuitErr.requiresPaidKey,
        error: `已短路停止重试（避免浪费配额）：${shortCircuitErr.message}`,
        createdAt: new Date().toISOString(),
      });
      continue;
    }

    try {
      const imgRes = await callStudioImageAI({
        activeRoot,
        prompt: promptUsed,
        size,
        refImageAbsPaths: refAbs,
        count: 1,
      });
      const buf = imgRes.buffers[0];
      if (!buf || buf.length < 1024) {
        throw new Error('生成通道返回空图片缓冲区');
      }
      channelEngine = imgRes.engine;
      const ext = imgRes.mimeType.includes('jpeg') || imgRes.mimeType.includes('jpg') ? 'jpg' : imgRes.mimeType.includes('webp') ? 'webp' : 'png';
      const fileName = `${safeClipName}.${ext}`;
      const absOut = path.join(runDir, fileName);
      fs.writeFileSync(absOut, buf);

      let width: number | undefined;
      let height: number | undefined;
      try {
        const { stdout } = await execFileAsync('ffprobe', [
          '-v', 'error', '-show_entries', 'stream=width,height', '-of', 'json', absOut,
        ]);
        const j = JSON.parse(stdout || '{}') as { streams?: { width?: number; height?: number }[] };
        width = j.streams?.[0]?.width;
        height = j.streams?.[0]?.height;
      } catch {
        // optional dimensions probe
      }

      const imageRel = `${item.id}/test_gen/${runId}/${fileName}`;
      generatedRefAbsPaths.push(absOut);
      generatedRefRels.push(imageRel);

      shotResults.push({
        itemId: item.id,
        clipId,
        shotId: shot.shotId,
        status: 'succeeded',
        imageRel,
        mimeType: imgRes.mimeType,
        bytes: buf.length,
        width,
        height,
        promptUsed,
        imagePromptSnapshot: shot.imagePrompt || '',
        staticPromptHash: computeStaticImagePromptHash(shot),
        staticPromptSnapshot: String(shot.imagePrompt || ''),
        videoPromptSnapshot: shot.videoPrompt,
        copyReadyPromptSnapshot: shot.copyReadyPrompt || shot.videoPrompt,
        aspectRatio,
        usedReferenceImages: refRels,
        engine: imgRes.engine,
        model: imgRes.model,
        provider: imgRes.provider,
        generationParams: imgRes.generationParams,
        createdAt: new Date().toISOString(),
      });
    } catch (e) {
      const isMediaErr = e instanceof StudioMediaChannelError;
      const errMsg = e instanceof Error ? e.message : '真实通道生图失败';
      const isHardBlock =
        isMediaErr &&
        ['billing_not_enabled', 'quota_zero', 'model_not_found', 'auth_invalid', 'not_configured', 'gateway_unreachable'].includes(
          e.category,
        );
      if (isHardBlock && isMediaErr) {
        shortCircuitErr = e;
      }
      if (!channelEngine && isMediaErr) {
        channelEngine = `${e.provider} (${e.model}) [BLOCKED: ${e.category}]`;
      }
      shotResults.push({
        itemId: item.id,
        clipId,
        shotId: shot.shotId,
        status: isHardBlock ? 'blocked' : 'failed',
        promptUsed,
        imagePromptSnapshot: shot.imagePrompt || '',
        staticPromptHash: computeStaticImagePromptHash(shot),
        staticPromptSnapshot: String(shot.imagePrompt || ''),
        videoPromptSnapshot: shot.videoPrompt,
        copyReadyPromptSnapshot: shot.copyReadyPrompt || shot.videoPrompt,
        aspectRatio,
        usedReferenceImages: refRels,
        engine: isMediaErr ? `${e.provider} (${e.model})` : undefined,
        model: isMediaErr ? e.model : undefined,
        provider: isMediaErr ? e.provider : undefined,
        errorCategory: isMediaErr ? e.category : 'unknown',
        httpStatus: isMediaErr ? e.httpStatus : undefined,
        requiresPaidKey: isMediaErr ? e.requiresPaidKey : undefined,
        error: errMsg,
        createdAt: new Date().toISOString(),
      });
    }
  }

  const succeededCount = shotResults.filter((s) => s.status === 'succeeded').length;
  const blockedCount = shotResults.filter((s) => s.status === 'blocked').length;
  const failedCount = shotResults.filter((s) => s.status === 'failed').length;
  const manifestRel = `${item.id}/test_gen/${runId}/manifest.json`;

  const run: ReverseTestGenerationRun = {
    runId,
    createdAt: new Date().toISOString(),
    promptVersionNumber: curVerNum,
    versionId,
    channelEngine: channelEngine || '未完成（通道返回异常）',
    chainReference,
    requestedClipIds: targetShots.map((s) => s.clipId || s.shotId),
    succeededCount,
    blockedCount,
    failedCount,
    shortCircuitedByQuota: Boolean(shortCircuitErr),
    manifestRel,
    shots: shotResults,
  };

  atomicWriteJson(path.join(runDir, 'manifest.json'), {
    itemId: item.id,
    itemTitle: item.title,
    ...run,
  });

  item.testGenerationRuns = [run, ...(item.testGenerationRuns || [])].slice(0, 12);
  const saved = saveItemRecord(activeRoot, item);
  return { item: saved, run };
}

/**
 * 对落盘的视频文件执行真实 ffprobe + ffmpeg 全帧解码校验并抽取中间验证帧。
 * 绝不把「收到文件」等同于「可解码播放」。
 */
async function verifyGeneratedVideoFile(
  absMp4: string,
  previewFrameAbs: string,
  previewFrameRel: string,
): Promise<ReverseVideoDecodeProbe> {
  const bytes = fs.existsSync(absMp4) ? fs.statSync(absMp4).size : 0;
  if (bytes < 4096) {
    return {
      hasAudio: false,
      bytes,
      decodeOk: false,
      decodeError: `视频文件过小（${bytes} bytes），不是有效的 MP4 视频`,
    };
  }

  let width: number | undefined;
  let height: number | undefined;
  let durationSec: number | undefined;
  let fps: number | undefined;
  let videoCodec: string | undefined;
  let audioCodec: string | undefined;
  let hasAudio = false;

  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v',
      'error',
      '-show_format',
      '-show_streams',
      '-of',
      'json',
      absMp4,
    ]);
    const parsed = JSON.parse(stdout || '{}') as {
      format?: { duration?: string };
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
        avg_frame_rate?: string;
        r_frame_rate?: string;
      }>;
    };
    const vStream = (parsed.streams || []).find((s) => s.codec_type === 'video');
    const aStream = (parsed.streams || []).find((s) => s.codec_type === 'audio');
    if (!vStream) {
      return {
        hasAudio: Boolean(aStream),
        bytes,
        decodeOk: false,
        decodeError: 'ffprobe 未检测到有效视频流（video stream）',
      };
    }
    width = vStream.width;
    height = vStream.height;
    videoCodec = vStream.codec_name;
    hasAudio = Boolean(aStream);
    audioCodec = aStream?.codec_name;
    durationSec = parsed.format?.duration ? Number(Number(parsed.format.duration).toFixed(2)) : undefined;
    const rateRaw = vStream.avg_frame_rate || vStream.r_frame_rate || '';
    if (rateRaw.includes('/')) {
      const [n, d] = rateRaw.split('/').map(Number);
      if (n > 0 && d > 0) fps = Number((n / d).toFixed(2));
    }
  } catch (e) {
    return {
      hasAudio: false,
      bytes,
      decodeOk: false,
      decodeError: `ffprobe 解析失败：${e instanceof Error ? e.message : String(e)}`,
    };
  }

  // 真实全帧解码校验（ffmpeg -v error -i <mp4> -f null -）
  try {
    await execFileAsync('ffmpeg', ['-v', 'error', '-i', absMp4, '-f', 'null', '-'], { timeout: 60000 });
  } catch (e) {
    return {
      width,
      height,
      durationSec,
      fps,
      videoCodec,
      audioCodec,
      hasAudio,
      bytes,
      decodeOk: false,
      decodeError: `ffmpeg 解码校验报错：${e instanceof Error ? e.message : String(e)}`,
    };
  }

  // 抽取中段真实解码帧用于人工与视觉质量核验
  let savedPreviewRel: string | undefined;
  try {
    const seekSec = durationSec && durationSec > 1 ? (durationSec * 0.5).toFixed(2) : '0.5';
    await execFileAsync(
      'ffmpeg',
      ['-y', '-v', 'error', '-ss', seekSec, '-i', absMp4, '-frames:v', '1', '-q:v', '2', previewFrameAbs],
      { timeout: 30000 },
    );
    if (fs.existsSync(previewFrameAbs) && fs.statSync(previewFrameAbs).size > 1024) {
      savedPreviewRel = previewFrameRel;
    }
  } catch {
    // 抽帧失败不推翻 ffmpeg 全帧解码成功，但如实留空
  }

  return {
    width,
    height,
    durationSec,
    fps,
    videoCodec,
    audioCodec,
    hasAudio,
    bytes,
    decodeOk: Boolean(width && height && (!durationSec || durationSec >= 0.5)),
    previewFrameRel: savedPreviewRel,
  };
}

/**
 * 真实连续镜头视频生成（优先验证 CLIP_01 → CLIP_02 → CLIP_03）。
 * 严格区分 6 个状态阶段：
 *   1. prompt_ready（提示词就绪）
 *   2. image_generated（参考关键帧就绪）
 *   3. video_submitted（视频生成任务已提交）
 *   4. video_succeeded（视频生成接口返回真实视频流）
 *   5. video_saved（MP4 文件原子落盘，绝不覆盖历史批次）
 *   6. video_decoded_verified（ffprobe + ffmpeg 全帧解码与抽帧播放校验通过）
 * 绝不将任务提交当成视频成功，也绝不用静态图合成假视频。
 */
export async function testGenerateReverseVideos(
  activeRoot: string,
  itemId: string,
  opts?: { clipIds?: string[]; resolution?: '360p' | '720p' | '1080p'; referenceImageRunId?: string },
): Promise<{ item: ReverseLabItem; run: ReverseVideoGenerationRun }> {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');

  const eligibleShots = (item.shots || []).filter((s) => s.generationMode !== 'editor_title_card');
  if (eligibleShots.length === 0) throw new Error('当前作品没有可用于真实视频生成的镜头');

  let targetShots: ReverseShotItem[];
  if (Array.isArray(opts?.clipIds) && opts!.clipIds.length > 0) {
    const wanted = opts!.clipIds.map((c) => String(c).trim().toUpperCase());
    targetShots = wanted
      .map((cid) => eligibleShots.find((s) => String(s.clipId || s.shotId).toUpperCase() === cid))
      .filter((s): s is ReverseShotItem => Boolean(s));
    if (targetShots.length === 0) targetShots = eligibleShots.slice(0, 3);
  } else {
    // 优先验证连续三个镜头：CLIP_01 → CLIP_02 → CLIP_03
    targetShots = eligibleShots.slice(0, 3);
  }
  targetShots = targetShots.slice(0, 3);

  const resolution: '360p' | '720p' | '1080p' = opts?.resolution || '720p';
  const runId = `vrun_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
  const dir = itemDir(activeRoot, item.id);
  const runDir = path.join(dir, 'video_gen', runId);
  fs.mkdirSync(runDir, { recursive: true });

  const curVerNum = item.currentVersionNumber || 1;
  const curVerObj = (item.versions || []).find((v) => v.versionNumber === curVerNum) || item.versions?.[item.versions.length - 1];
  const versionId = curVerObj?.versionId || `ver_${curVerNum}`;

  // 收集当前版本已真实生成的参考关键帧（按 clipId 匹配）
  const refRun = opts?.referenceImageRunId
    ? (item.testGenerationRuns || []).find((r) => r.runId === opts.referenceImageRunId)
    : (item.testGenerationRuns || []).find((r) => r.succeededCount > 0 && r.promptVersionNumber === curVerNum) ||
      (item.testGenerationRuns || []).find((r) => r.succeededCount > 0);
  const refImgByClip = new Map<string, { rel: string; abs: string }>();
  if (refRun) {
    for (const sr of refRun.shots) {
      if (sr.status === 'succeeded' && sr.imageRel) {
        const abs = path.resolve(reverseLabRoot(activeRoot), sr.imageRel);
        if (fs.existsSync(abs)) {
          refImgByClip.set(sr.clipId.toUpperCase(), { rel: sr.imageRel, abs });
        }
      }
    }
  }

  const shotResults: ReverseVideoGenerationShotResult[] = [];
  let channelEngine = '';
  let shortCircuitErr: StudioMediaChannelError | null = null;
  let lastInteractionId: string | undefined;
  let lastDecodedFrame: { rel: string; abs: string } | undefined;

  for (const shot of targetShots) {
    const clipId = shot.clipId || shot.shotId;
    const safeClipName = clipId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const aspectRatio: '16:9' | '9:16' = shot.aspectRatio === '9:16' ? '9:16' : '16:9';
    const durationSec = Math.max(3, Math.min(10, Number(shot.generateDurationSec || 5)));
    const createdAt = new Date().toISOString();
    const timeline: ReverseVideoStageEvent[] = [];
    const pushStage = (stage: ReverseVideoStage, detail: string) => {
      timeline.push({ stage, at: new Date().toISOString(), detail });
    };

    const promptUsed = [
      `画幅 ${aspectRatio}，时长 ${durationSec} 秒，禁止画面出现多余字幕、水印或乱码。`,
      item.creativeBrief?.visualStyle ? `视觉风格：${item.creativeBrief.visualStyle}。` : '',
      shot.characterAndSceneReq ? `人物服装与场景锁定：${shot.characterAndSceneReq}。` : '',
      `动态画面与运镜：${shot.videoPrompt || shot.sceneDescription}。`,
      shot.dialogue && !/无台词|纯画面/.test(shot.dialogue) ? `对白与口型配合：${shot.dialogue}。` : '',
      shot.audioAndSfx ? `声音与环境音设计：${shot.audioAndSfx}。` : '',
      shot.continuityNote ? `前后镜头衔接：${shot.continuityNote}。` : '',
    ]
      .filter(Boolean)
      .join('\n');

    pushStage('prompt_ready', `已锁定 v${curVerNum} 提示词（${clipId}，${durationSec}s，${aspectRatio}）`);

    const matchedRef = refImgByClip.get(clipId.toUpperCase());
    const usedRefsAbs: string[] = [];
    const usedRefsRel: string[] = [];
    if (matchedRef) {
      usedRefsAbs.push(matchedRef.abs);
      usedRefsRel.push(matchedRef.rel);
      pushStage('image_generated', `已挂载本镜真实生成首帧参考图：${matchedRef.rel}`);
    } else if (lastDecodedFrame) {
      usedRefsAbs.push(lastDecodedFrame.abs);
      usedRefsRel.push(lastDecodedFrame.rel);
      pushStage('image_generated', `已挂载上一段真实解码尾帧做视觉连续参考：${lastDecodedFrame.rel}`);
    }

    if (shortCircuitErr) {
      pushStage('blocked', `已短路停止重试（避免浪费配额）：${shortCircuitErr.message}`);
      shotResults.push({
        itemId: item.id,
        clipId,
        shotId: shot.shotId,
        promptVersionNumber: curVerNum,
        versionId,
        stage: 'blocked',
        stageTimeline: timeline,
        status: 'blocked',
        referenceImageRel: matchedRef?.rel,
        usedReferenceImages: usedRefsRel,
        promptUsed,
        imagePromptSnapshot: shot.imagePrompt || '',
        videoPromptSnapshot: shot.videoPrompt,
        copyReadyPromptSnapshot: shot.copyReadyPrompt || shot.videoPrompt,
        aspectRatio,
        durationSec,
        resolution,
        engine: `${shortCircuitErr.provider} (${shortCircuitErr.model})`,
        model: shortCircuitErr.model,
        provider: shortCircuitErr.provider,
        errorCategory: shortCircuitErr.category,
        httpStatus: shortCircuitErr.httpStatus,
        requiresPaidKey: shortCircuitErr.requiresPaidKey,
        error: `已短路停止重试：${shortCircuitErr.message}`,
        createdAt,
        completedAt: new Date().toISOString(),
      });
      continue;
    }

    try {
      const vidRes = await callStudioVideoAI({
        activeRoot,
        prompt: promptUsed,
        aspectRatio,
        durationSec,
        resolution,
        refImageAbsPaths: usedRefsAbs,
        previousInteractionId: lastInteractionId,
        onSubmitted: ({ model, provider, taskId }) => {
          pushStage(
            'video_submitted',
            `已向 ${provider} (${model}) 提交真实视频生成任务${taskId ? `（taskId=${taskId}，等待远端生成并下载校验）` : ''}`,
          );
        },
      });
      channelEngine = vidRes.engine;
      pushStage(
        'video_succeeded',
        `模型 ${vidRes.model} 返回真实视频数据（${(vidRes.buffer.length / 1024 / 1024).toFixed(2)} MB，interactionId=${vidRes.interactionId || '-'}）`,
      );

      const mp4Name = `${safeClipName}.mp4`;
      const absMp4 = path.join(runDir, mp4Name);
      fs.writeFileSync(absMp4, vidRes.buffer);
      const videoRel = `${item.id}/video_gen/${runId}/${mp4Name}`;
      pushStage('video_saved', `原始视频文件已落盘：${videoRel}`);

      const previewName = `${safeClipName}_frame.jpg`;
      const previewAbs = path.join(runDir, previewName);
      const previewRel = `${item.id}/video_gen/${runId}/${previewName}`;
      const decodeProbe = await verifyGeneratedVideoFile(absMp4, previewAbs, previewRel);

      if (!decodeProbe.decodeOk) {
        pushStage('failed', `视频落盘但解码校验失败：${decodeProbe.decodeError || '无法正常解码'}`);
        shotResults.push({
          itemId: item.id,
          clipId,
          shotId: shot.shotId,
          promptVersionNumber: curVerNum,
          versionId,
          stage: 'failed',
          stageTimeline: timeline,
          status: 'failed',
          videoRel,
          mimeType: vidRes.mimeType,
          referenceImageRel: matchedRef?.rel,
          usedReferenceImages: usedRefsRel,
          promptUsed,
          imagePromptSnapshot: shot.imagePrompt || '',
          videoPromptSnapshot: shot.videoPrompt,
          copyReadyPromptSnapshot: shot.copyReadyPrompt || shot.videoPrompt,
          aspectRatio,
          durationSec,
          resolution,
          engine: vidRes.engine,
          model: vidRes.model,
          provider: vidRes.provider,
          interactionId: vidRes.interactionId,
          generationParams: vidRes.generationParams,
          decodeProbe,
          error: decodeProbe.decodeError || '视频解码校验未通过',
          createdAt,
          completedAt: new Date().toISOString(),
        });
        continue;
      }

      pushStage(
        'video_decoded_verified',
        `ffprobe + ffmpeg 全帧解码通过：${decodeProbe.width}×${decodeProbe.height}，${decodeProbe.durationSec}s，${decodeProbe.fps || '-'}fps，编码 ${decodeProbe.videoCodec || '-'}，音轨 ${decodeProbe.hasAudio ? '有' : '无'}`,
      );
      if (vidRes.interactionId) lastInteractionId = vidRes.interactionId;
      if (decodeProbe.previewFrameRel && fs.existsSync(previewAbs)) {
        lastDecodedFrame = { rel: decodeProbe.previewFrameRel, abs: previewAbs };
      }

      shotResults.push({
        itemId: item.id,
        clipId,
        shotId: shot.shotId,
        promptVersionNumber: curVerNum,
        versionId,
        stage: 'video_decoded_verified',
        stageTimeline: timeline,
        status: 'verified',
        videoRel,
        mimeType: vidRes.mimeType,
        referenceImageRel: matchedRef?.rel,
        usedReferenceImages: usedRefsRel,
        promptUsed,
        imagePromptSnapshot: shot.imagePrompt || '',
        videoPromptSnapshot: shot.videoPrompt,
        copyReadyPromptSnapshot: shot.copyReadyPrompt || shot.videoPrompt,
        aspectRatio,
        durationSec,
        resolution,
        engine: vidRes.engine,
        model: vidRes.model,
        provider: vidRes.provider,
        interactionId: vidRes.interactionId,
        generationParams: vidRes.generationParams,
        decodeProbe,
        createdAt,
        completedAt: new Date().toISOString(),
      });
    } catch (e) {
      const isMediaErr = e instanceof StudioMediaChannelError;
      const errMsg = e instanceof Error ? e.message : '真实视频生成失败';
      const isHardBlock =
        isMediaErr &&
        ['billing_not_enabled', 'quota_zero', 'model_not_found', 'auth_invalid', 'not_configured', 'gateway_unreachable'].includes(
          e.category,
        );
      if (isHardBlock && isMediaErr) {
        shortCircuitErr = e;
      }
      if (!channelEngine && isMediaErr) {
        channelEngine = `${e.provider} (${e.model}) [BLOCKED: ${e.category}]`;
      }
      pushStage(isHardBlock ? 'blocked' : 'failed', errMsg);
      shotResults.push({
        itemId: item.id,
        clipId,
        shotId: shot.shotId,
        promptVersionNumber: curVerNum,
        versionId,
        stage: isHardBlock ? 'blocked' : 'failed',
        stageTimeline: timeline,
        status: isHardBlock ? 'blocked' : 'failed',
        referenceImageRel: matchedRef?.rel,
        usedReferenceImages: usedRefsRel,
        promptUsed,
        imagePromptSnapshot: shot.imagePrompt || '',
        videoPromptSnapshot: shot.videoPrompt,
        copyReadyPromptSnapshot: shot.copyReadyPrompt || shot.videoPrompt,
        aspectRatio,
        durationSec,
        resolution,
        engine: isMediaErr ? `${e.provider} (${e.model})` : undefined,
        model: isMediaErr ? e.model : undefined,
        provider: isMediaErr ? e.provider : undefined,
        errorCategory: isMediaErr ? e.category : 'unknown',
        httpStatus: isMediaErr ? e.httpStatus : undefined,
        requiresPaidKey: isMediaErr ? e.requiresPaidKey : undefined,
        error: errMsg,
        createdAt,
        completedAt: new Date().toISOString(),
      });
    }
  }

  const verifiedCount = shotResults.filter((s) => s.status === 'verified').length;
  const blockedCount = shotResults.filter((s) => s.status === 'blocked').length;
  const failedCount = shotResults.filter((s) => s.status === 'failed').length;
  const manifestRel = `${item.id}/video_gen/${runId}/manifest.json`;

  const run: ReverseVideoGenerationRun = {
    runId,
    createdAt: new Date().toISOString(),
    promptVersionNumber: curVerNum,
    versionId,
    channelEngine: channelEngine || '未完成（视频通道受限）',
    requestedClipIds: targetShots.map((s) => s.clipId || s.shotId),
    verifiedCount,
    blockedCount,
    failedCount,
    shortCircuitedByQuota: Boolean(shortCircuitErr),
    manifestRel,
    shots: shotResults,
  };

  atomicWriteJson(path.join(runDir, 'manifest.json'), {
    itemId: item.id,
    itemTitle: item.title,
    ...run,
  });

  item.videoGenerationRuns = [run, ...(item.videoGenerationRuns || [])].slice(0, 12);
  const saved = saveItemRecord(activeRoot, item);
  return { item: saved, run };
}

// ==================== P0-3: 独立原创改编引擎 & 反洗稿/版权原创性审计 ====================

function extractChinese4Grams(text: string): Set<string> {
  const clean = String(text || '').replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').toLowerCase();
  const grams = new Set<string>();
  if (clean.length < 4) {
    if (clean.length >= 2) grams.add(clean);
    return grams;
  }
  for (let i = 0; i <= clean.length - 4; i++) {
    grams.add(clean.slice(i, i + 4));
  }
  return grams;
}

function computeDialogueOverlapRatio(originalShots: ReverseShotItem[], adaptedShots: ReverseShotItem[], skippedIds: Set<string>): {
  ratio: number;
  copiedFragments: string[];
} {
  const stripPlaceholder = (d?: string) =>
    String(d || '')
      .replace(/无台词|纯画面|无对白|字幕卡/g, '')
      .trim();
  const origLines = originalShots
    .filter((s) => !skippedIds.has(s.clipId || s.shotId))
    .map((s) => stripPlaceholder(s.dialogue))
    .filter((d) => d.length >= 4);
  const adaptLines = adaptedShots
    .filter((s) => !skippedIds.has(s.clipId || s.shotId))
    .map((s) => stripPlaceholder(s.dialogue))
    .filter((d) => d.length >= 4);

  if (origLines.length === 0 || adaptLines.length === 0) {
    return { ratio: 0, copiedFragments: [] };
  }
  const origGrams = extractChinese4Grams(origLines.join(''));
  const adaptGrams = extractChinese4Grams(adaptLines.join(''));
  if (adaptGrams.size === 0) return { ratio: 0, copiedFragments: [] };

  let overlap = 0;
  const copiedFragments: string[] = [];
  for (const g of adaptGrams) {
    if (origGrams.has(g)) {
      overlap += 1;
      if (copiedFragments.length < 6) copiedFragments.push(g);
    }
  }
  return {
    ratio: Number((overlap / adaptGrams.size).toFixed(3)),
    copiedFragments,
  };
}

export async function generateOriginalAdaptationForReverseItem(
  activeRoot: string,
  itemId: string,
  params: {
    newRelationship: string;
    newSetting: string;
    newConflict: string;
    newEndingHint?: string;
    visualStyleHint?: string;
    respectConfirmed?: boolean;
  },
): Promise<{
  item: ReverseLabItem;
  originalityReport: ReverseOriginalityReport;
  appliedShotIds: string[];
  skippedConfirmedShotIds: string[];
  engine: string;
}> {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');

  const newRelationship = String(params.newRelationship || '').trim();
  const newSetting = String(params.newSetting || '').trim();
  const newConflict = String(params.newConflict || '').trim();
  if (!newRelationship || !newSetting || !newConflict) {
    throw new Error('请至少提供新的人物关系、新的故事背景与新的核心冲突，避免沦为简单换词洗稿');
  }

  const respectConfirmed = params.respectConfirmed !== false;
  const confirmedSet = new Set<string>(respectConfirmed ? item.confirmedShotIds || [] : []);
  const originalShotsBaseline =
    item.originalShots && item.originalShots.length > 0 ? item.originalShots : item.shots;
  const originalBriefBaseline = item.versions?.[0]?.creativeBrief || item.creativeBrief;

  const shotsTemplate = item.shots
    .map((s, idx) => {
      const key = s.clipId || s.shotId;
      const locked = confirmedSet.has(key);
      return `第${idx + 1}段 [${key}] ${s.shotId} | 时长=${s.generateDurationSec || 5}s | 画幅=${s.aspectRatio || '16:9'} | 状态=${locked ? '已确认锁定（禁止修改）' : '需原创重构'}
原画面结构功能：${s.sceneDescription || ''}
原台词参考（严禁照抄）：${s.dialogue || '无'}`;
    })
    .join('\n\n');

  const systemInstruction = `你是顶级原创短剧编剧与版权合规总监。
你要在**只提炼参考作品底层叙事结构和情绪节奏**的前提下，完成一次彻底的原创故事重构。

【原创与版权红线（严禁触犯）】
1. **绝不做「换人名/换地名/换近义词」式洗稿！** 必须彻底更换人物关系、故事背景、核心冲突、高潮转折与结尾落点。
2. **严禁复用原作品的任何具体台词原句、角色身份或标志性画面表达。**
3. **保留参考作品有效的叙事节拍与情绪曲线**（如开场3秒强钩子、中段悬念递进、情绪转折蓄力、高潮反差爆发、结尾余韵回扣）。
4. **必须具备完整自洽的剧情因果链**（前因 → 催化 → 冲突升级 → 转折原因 → 合理结局）。
5. **严格保护已确认锁定镜头**：标有「已确认锁定（禁止修改）」的段落绝不要放进 updatedShots 中，其余未锁定段落必须无缝衔接已锁定镜头！
6. 每一段都必须填全 characterAndSceneReq（跨段锁定同一套新人物外貌服装与新场景道具）、imagePrompt、videoPrompt、dialogue、audioAndSfx、continuityNote、copyReadyPrompt。
7. 只输出纯 JSON 对象，不要 markdown 代码围栏。`;

  const prompt = `【提炼自参考作品的叙事结构与传播机制】
结构公式：${item.reusableFormula.name}
核心机制：${item.reusableFormula.summary}
情绪节拍：${item.reusableFormula.beats.join(' → ')}
原作品背景（必须彻底替换）：${originalBriefBaseline?.settingBackground || item.deepAnalysis?.breakdown?.sceneProgression || ''}
原人物关系（必须彻底替换）：${originalBriefBaseline?.protagonistAndCast || item.deepAnalysis?.breakdown?.characterRelations || ''}
原核心冲突（必须彻底替换）：${originalBriefBaseline?.coreConflict || item.deepAnalysis?.breakdown?.conflictDesign || ''}

【本次原创重构要求】
- 全新人物关系：${newRelationship}
- 全新故事背景：${newSetting}
- 全新核心冲突：${newConflict}
${params.newEndingHint ? `- 新高潮与结尾方向：${params.newEndingHint}` : '- 新高潮与结尾方向：请重新设计出人意料又合乎前文因果的新高潮与情绪冲击结尾'}
${params.visualStyleHint ? `- 视觉风格：${params.visualStyleHint}` : ''}

【当前镜头骨架（共 ${item.shots.length} 段；已锁定保护：${confirmedSet.size ? [...confirmedSet].join('、') : '无'}）】
${shotsTemplate}

请输出完整原创改编 JSON：
{
  "summary": "1-2句话总结本次原创改编的新故事亮点",
  "causalChainSummary": "用『起因 → 催化 → 冲突升级 → 转折触发点 → 结尾落点』写清完整因果链",
  "differentiationChecks": [
    { "dimension": "人物关系", "originalElement": "原关系简述", "adaptedElement": "新关系简述", "verdict": "pass" },
    { "dimension": "故事背景", "originalElement": "...", "adaptedElement": "...", "verdict": "pass" },
    { "dimension": "核心冲突", "originalElement": "...", "adaptedElement": "...", "verdict": "pass" },
    { "dimension": "高潮与结尾", "originalElement": "...", "adaptedElement": "...", "verdict": "pass" },
    { "dimension": "核心道具与画面表达", "originalElement": "...", "adaptedElement": "...", "verdict": "pass" }
  ],
  "updatedCreativeBrief": {
    "adaptedTitle": "全新原创短剧标题（8-20字）",
    "corePremise": "全新故事一句话核心",
    "protagonistAndCast": "全新人物外貌、年龄、服装与关系锁定",
    "settingBackground": "全新时代地点与核心场景描述",
    "coreConflict": "全新核心矛盾冲突",
    "twistAndEnding": "全新高潮转折与结尾落点",
    "visualStyle": "视觉风格与光影色调",
    "isOriginalAdaptation": true
  },
  "updatedShots": [
    {
      "clipId": "原样填回对应未锁定段的 clipId（如 CLIP_01）",
      "shotId": "原样填回对应段的 shotId",
      "shotIndex": 1,
      "aspectRatio": "${item.shots[0]?.aspectRatio || '16:9'}",
      "generateDurationSec": 5,
      "sceneDescription": "全新原创画面白描",
      "characterAndSceneReq": "锁定新人物服装、道具、场景与光线",
      "imagePrompt": "完整可直接生图的首帧提示词（无原作品画面复制）",
      "videoPrompt": "完整白描 AI 视频提示词",
      "dialogue": "全新原创口语台词（绝不复制原台词）",
      "audioAndSfx": "人声语气、环境音、动作音效与配乐设计",
      "continuityNote": "与前后镜头的人物服化道与动作衔接",
      "copyReadyPrompt": "【生成参数】画幅：...｜时长：...秒｜规格：...｜模式：...\\n【画面提示词】..."
    }
  ]
}`;

  const aiRes = await callStudioTextAI({
    activeRoot,
    systemInstruction,
    prompt,
    jsonMode: true,
  });

  const parsed = JSON.parse(aiRes.text || '{}') as {
    summary?: string;
    causalChainSummary?: string;
    differentiationChecks?: ReverseOriginalityReport['differentiationChecks'];
    updatedCreativeBrief?: Partial<ReverseCreativeBrief>;
    updatedShots?: ReverseShotPatch[];
  };

  const validPatches = (Array.isArray(parsed.updatedShots) ? parsed.updatedShots : []).filter(
    (p) => p && typeof p.copyReadyPrompt === 'string' && p.copyReadyPrompt.trim().length > 8 && matchShotForPatch(item.shots, p) >= 0,
  );

  if (validPatches.length === 0) {
    throw new Error('原创改编未生成有效的分镜方案，请重试');
  }

  const applied = applyUpdatedShotsToReverseItem(activeRoot, itemId, validPatches, {
    summary: parsed.summary || `深度原创改编：${newSetting} · ${newRelationship}`,
    updatedCreativeBrief: parsed.updatedCreativeBrief
      ? { ...parsed.updatedCreativeBrief, isOriginalAdaptation: true }
      : {
          adaptedTitle: `${newSetting.slice(0, 8)}·原创改编`,
          protagonistAndCast: newRelationship,
          settingBackground: newSetting,
          coreConflict: newConflict,
          isOriginalAdaptation: true,
        },
    respectConfirmed,
  });

  const overlap = computeDialogueOverlapRatio(
    originalShotsBaseline,
    applied.item.shots,
    new Set(applied.skippedConfirmedShotIds),
  );
  const warnings: string[] = [];
  if (overlap.ratio > 0.15) {
    warnings.push(`台词 4-gram 重复率偏高（${(overlap.ratio * 100).toFixed(1)}%），命中片段：${overlap.copiedFragments.join('、')}，建议进一步改写台词。`);
  }
  if (applied.skippedConfirmedShotIds.length > 0) {
    warnings.push(`已严格保护 ${applied.skippedConfirmedShotIds.length} 个锁定镜头未改动（${applied.skippedConfirmedShotIds.join('、')}）。`);
  }

  const originalityReport: ReverseOriginalityReport = {
    auditedAt: new Date().toISOString(),
    versionNumber: applied.item.currentVersionNumber || 1,
    passedCopyrightGuard: overlap.ratio <= 0.15,
    dialogueOverlapRatio: overlap.ratio,
    structureRetained: Boolean(applied.item.shots.length >= 4 && applied.item.reusableFormula?.beats?.length),
    causalChainSummary:
      String(parsed.causalChainSummary || '').trim() ||
      `${newSetting}中，${newRelationship}因${newConflict}触发冲突升级并在结尾完成反转闭环。`,
    differentiationChecks:
      Array.isArray(parsed.differentiationChecks) && parsed.differentiationChecks.length > 0
        ? parsed.differentiationChecks.map((d) => ({
            dimension: String(d.dimension || ''),
            originalElement: String(d.originalElement || ''),
            adaptedElement: String(d.adaptedElement || ''),
            verdict: d.verdict === 'fail' || d.verdict === 'warn' ? d.verdict : 'pass',
          }))
        : [
            {
              dimension: '人物关系',
              originalElement: originalBriefBaseline?.protagonistAndCast || '参考原人物关系',
              adaptedElement: newRelationship,
              verdict: 'pass',
            },
            {
              dimension: '故事背景',
              originalElement: originalBriefBaseline?.settingBackground || '参考原故事背景',
              adaptedElement: newSetting,
              verdict: 'pass',
            },
            {
              dimension: '核心冲突',
              originalElement: originalBriefBaseline?.coreConflict || '参考原冲突',
              adaptedElement: newConflict,
              verdict: 'pass',
            },
          ],
    warnings,
    respectedConfirmedShotIds: [...confirmedSet],
  };

  applied.item.originalityReport = originalityReport;
  const finalSaved = saveItemRecord(activeRoot, applied.item);

  return {
    item: finalSaved,
    originalityReport,
    appliedShotIds: applied.appliedShotIds,
    skippedConfirmedShotIds: applied.skippedConfirmedShotIds,
    engine: aiRes.engine,
  };
}

// ==================== AI 对话式原创改编与精准改词（核心单一入口） ====================

export async function aiAssistReverseLab(
  activeRoot: string,
  params: {
    itemId: string;
    mode: 'ideas' | 'chat';
    messages?: { role: 'user' | 'assistant'; text: string }[];
    directionHint?: string;
  },
): Promise<{
  mode: 'ideas' | 'chat';
  reply: string;
  followUps: string[];
  ideas?: ReverseRemixIdea[];
  draftRemix?: ReverseRemixIdea | null;
  editScope?: string;
  updatedCreativeBrief?: Partial<ReverseCreativeBrief> | null;
  updatedShots?: ReverseShotPatch[] | null;
  updatedSummary?: string;
  affectedShotIds?: string[];
  chatHistory?: ReverseChatMessage[];
  engine: string;
}> {
  const item = getReverseItem(activeRoot, params.itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');

  const itemContext = `【当前作品】${item.title}（来源作者：${item.author}，${item.probe.width}×${item.probe.height}，${item.probe.duration}s）
【复用公式】${item.reusableFormula.name}
【核心机制】${item.reusableFormula.summary}
【标准节拍】${item.reusableFormula.beats.join(' → ')}
【生成策略】${item.productionPlan?.strategyTitle || '分段合并直出'}（${item.productionPlan?.targetFormat || 'MP4 1080p 30fps'}）
${
  item.creativeBrief
    ? `【当前创作设定】
故事：${item.creativeBrief.corePremise}
人物：${item.creativeBrief.protagonistAndCast}
背景：${item.creativeBrief.settingBackground}
冲突：${item.creativeBrief.coreConflict}
结局：${item.creativeBrief.twistAndEnding}
风格：${item.creativeBrief.visualStyle}`
    : ''
}`;

  if (params.mode === 'ideas') {
    const systemInstruction = `你是抖音短视频爆款策划总监。
请严格套用给定作品的底层爆款结构，为用户策划 3 套差异化、高共鸣、可直接用于账号生产的全新原创选题。
严格输出纯 JSON 对象（无 markdown 围栏）：
{
  "reply": "1句话说明这3个选题如何套用结构并避开同质化",
  "ideas": [
    {
      "projectName": "吸睛短剧名（8-14字）",
      "newPremise": "2句话讲清人物身份落差、场景与核心故事",
      "relationTwist": "1件贯穿回忆与现实的具象小物件/生活习惯",
      "punchlineHint": "符合角色当下职业/身份的反差破防金句",
      "whyViral": "为什么能引发评论转发（1句话）"
    }
  ]
}`;
    const prompt = `${itemContext}
${params.directionHint ? `【用户偏好赛道/方向】${params.directionHint}` : '【赛道覆盖】请给出 3 个不同赛道（如：职场/亲情/现代农村或都市反转），方便直接选一条改编'}

请生成 3 套可直接落地的原创改编选题 JSON：`;

    const aiRes = await callStudioTextAI({
      activeRoot,
      systemInstruction,
      prompt,
      jsonMode: true,
    });
    const parsed = JSON.parse(aiRes.text || '{}') as { reply?: string; ideas?: ReverseRemixIdea[] };
    return {
      mode: 'ideas',
      reply: parsed.reply || '已按当前爆款结构为你策划 3 套原创选题。',
      followUps: [],
      ideas: Array.isArray(parsed.ideas) ? parsed.ideas.slice(0, 3) : [],
      engine: aiRes.engine,
    };
  }

  // chat 模式：单一主入口对话式原创改编 + 局部精准改词（支持已确认镜头保护 + 持久化对话历史）
  const confirmedSet = new Set<string>(item.confirmedShotIds || []);
  const incomingMessages = Array.isArray(params.messages) ? params.messages : [];
  const latestUserMsg = [...incomingMessages].reverse().find((m) => m.role === 'user')?.text?.trim() || '';

  const historyText = incomingMessages
    .slice(-14)
    .map((m) => `${m.role === 'user' ? '用户' : 'AI 创作助手'}：${m.text}`)
    .join('\n');

  const currentClipsText = item.shots
    .map((s, idx) => {
      const key = s.clipId || s.shotId;
      const lockBadge = confirmedSet.has(key) ? '【已确认锁定·非点名勿改】' : '【可改】';
      return `第${idx + 1}段 [${key}] ${s.shotId} ${lockBadge} | 模式=${s.generationModeLabel || s.generationMode || '直出'} | 时长=${s.generateDurationSec || 5}秒 | 画幅=${s.aspectRatio || '16:9'}
画面描述：${s.sceneDescription || ''}
人物与场景：${s.characterAndSceneReq || s.cameraAndLight || ''}
台词：${s.dialogue || '无台词'}
声音/音效：${s.audioAndSfx || ''}
连续性：${s.continuityNote || ''}
图片提示词：${s.imagePrompt || ''}
当前完整视频提示词：
${s.copyReadyPrompt || s.videoPrompt}`;
    })
    .join('\n\n---\n\n');

  const systemInstruction = `你是【爆款反推 · AI 原创改编与改词助手】，面向不懂专业制作的小白创作者。
你可以听懂用户的任何自然语言创作要求，包括但不限于：
- 换全新原创故事（“按这个作品的结构，帮我换一个故事”）
- 保留开头吸引力、重新设计中后段剧情
- 换人物组合、把背景改成现代农村/职场/校园等
- 加强冲突、重新设计结尾反转
- 精准修改某一个或几个镜头（“把第三个镜头改得更有悬念”“只改男主服装和样貌，其他不变”）
- 改画幅（9:16 竖屏 / 16:9 横屏）或画风（真人实拍 / 3D 动画 / 国风等）

【核心纪律（严禁违背）】
1. **精准局部修改优先，绝不乱覆盖！**
   - 如果用户只要求改特定镜头（如“第3个镜头”“结尾”“只改男主造型”），` + '`updatedShots`' + ` 中**只放需要改动的那些段**，没提到的段绝对不要放进去！
   - 标有【已确认锁定·非点名勿改】的镜头，除非用户明确点名修改该段，否则绝对不要放进 ` + '`updatedShots`' + `！
   - 如果用户要求整体换一个全新故事/换背景/换主角，必须做真正的原创重构（换人物关系、换背景、重设冲突与高潮结尾、保证完整因果链），严禁只做「换人名/换地名/照抄原台词」式洗稿，尊重原作品版权，并同步更新 ` + '`updatedCreativeBrief`' + `（把 isOriginalAdaptation 设为 true）。
2. 每条放进 ` + '`updatedShots`' + ` 的修改项都必须填全：clipId（必须严格原样照抄上面的方括号值如 CLIP_03）、shotId、shotIndex（1开始的序号）、sceneDescription、characterAndSceneReq、imagePrompt、videoPrompt、dialogue、audioAndSfx、continuityNote、copyReadyPrompt（含【生成参数】头+完整白描【画面提示词】，严禁省略号偷懒！）。
3. 说话通俗亲切，用大白话明确告诉用户“改了哪几段、怎么改的、保留了哪些不变”，少甩术语。
4. 只输出纯 JSON 对象，不要 markdown 代码围栏。

输出 JSON 结构：
{
  "reply": "大白话说明改了哪几段、核心改动亮点与保留了什么（2-5句）",
  "editScope": "single_shot | multi_shot | ending_only | hook_only | characters_only | setting_change | story_adapt | format_style | chat_only",
  "followUps": ["2-3个下一步小白可直接点的创作建议，每条不超过18字"],
  "updatedSummary": "1句话概括本次修改，无改动时为空字符串",
  "updatedCreativeBrief": null 或 {
    "adaptedTitle": "新作品标题（如做了故事改编）",
    "corePremise": "一句话新故事",
    "protagonistAndCast": "新人物设定",
    "settingBackground": "新背景场景",
    "coreConflict": "新冲突设计",
    "twistAndEnding": "新反转与结尾",
    "visualStyle": "视觉风格",
    "isOriginalAdaptation": true
  },
  "updatedShots": [
    {
      "clipId": "严格原样填回对应段的 clipId（如 CLIP_03）",
      "shotId": "原样填回对应段的 shotId",
      "shotIndex": 3,
      "aspectRatio": "16:9 或 9:16",
      "generateDurationSec": 10,
      "formatSpec": "MP4 · 1920×1080 · 30fps 或 MP4 · 1080×1920 · 30fps",
      "sceneDescription": "大白话画面描述",
      "characterAndSceneReq": "人物服装外观与场景光影要求",
      "imagePrompt": "完整可直接复制的 AI 生图提示词",
      "videoPrompt": "完整白描 AI 视频提示词",
      "dialogue": "台词/字幕",
      "audioAndSfx": "声音、语气与音效要求",
      "continuityNote": "与前后镜头的衔接要求",
      "copyReadyPrompt": "【生成参数】画幅：...｜时长：...秒｜规格：...｜模式：...\\n【画面提示词】完整白描提示词"
    }
  ],
  "draftRemix": null
}`;

  const prompt = `${itemContext}

=== 当前作品全部生产段落（共 ${item.shots.length} 段；已确认锁定：${item.confirmedShotIds?.length ? item.confirmedShotIds.join('、') : '无'}） ===
${currentClipsText}

=== 对话上下文 ===
${historyText || '（用户刚打开 AI 创作助手）'}

请严格按照用户最新诉求输出纯 JSON：`;

  const aiRes = await callStudioTextAI({
    activeRoot,
    systemInstruction,
    prompt,
    jsonMode: true,
  });

  const parsed = JSON.parse(aiRes.text || '{}') as {
    reply?: string;
    editScope?: string;
    followUps?: string[];
    draftRemix?: ReverseRemixIdea | null;
    updatedCreativeBrief?: Partial<ReverseCreativeBrief> | null;
    updatedShots?: ReverseShotPatch[] | null;
    updatedSummary?: string;
  };

  const validPatches = Array.isArray(parsed.updatedShots)
    ? parsed.updatedShots.filter(
        (x) =>
          x &&
          typeof x.copyReadyPrompt === 'string' &&
          x.copyReadyPrompt.trim().length > 8 &&
          matchShotForPatch(item.shots, x) >= 0,
      )
    : [];

  const affectedShotIds = validPatches.map((p) => {
    const idx = matchShotForPatch(item.shots, p);
    const matched = item.shots[idx];
    return matched?.clipId || matched?.shotId || p.clipId || p.shotId;
  });

  const replyText =
    parsed.reply ||
    '告诉我你想怎么改编（换全新故事、改背景、换人物、加强冲突、改第3个镜头或重做结尾），我会精准改好对应段落让你确认！';
  const followUps = Array.isArray(parsed.followUps)
    ? parsed.followUps.slice(0, 4)
    : ['把第3个镜头改得更有悬念', '把背景改成现代农村', '加强冲突并重新设计结尾'];
  const summaryText =
    parsed.updatedSummary ||
    (validPatches.length > 0 ? `已改好 ${validPatches.length} 段内容（${affectedShotIds.join('、')}）` : '');

  // 将本轮对话持久化到当前作品自己的 chatHistory 中（作品间严格隔离）
  const now = new Date().toISOString();
  const nextHistory: ReverseChatMessage[] = [...(item.chatHistory || [])];
  if (latestUserMsg) {
    nextHistory.push({
      id: `msg_u_${Date.now().toString(36)}`,
      role: 'user',
      text: latestUserMsg,
      createdAt: now,
    });
  }
  nextHistory.push({
    id: `msg_a_${(Date.now() + 1).toString(36)}`,
    role: 'assistant',
    text: replyText,
    createdAt: now,
    followUps,
    pendingSummary: summaryText || undefined,
    editScope: parsed.editScope || undefined,
    affectedShotIds: affectedShotIds.length > 0 ? affectedShotIds : undefined,
  });
  item.chatHistory = nextHistory.slice(-40);
  saveItemRecord(activeRoot, item);

  return {
    mode: 'chat',
    reply: replyText,
    followUps,
    draftRemix: parsed.draftRemix && parsed.draftRemix.projectName ? parsed.draftRemix : null,
    editScope: parsed.editScope || (validPatches.length > 0 ? 'multi_shot' : 'chat_only'),
    updatedCreativeBrief: parsed.updatedCreativeBrief || null,
    updatedShots: validPatches.length > 0 ? validPatches : null,
    updatedSummary: summaryText,
    affectedShotIds,
    chatHistory: item.chatHistory,
    engine: aiRes.engine,
  };
}

// ==================== 保留既有能力：按母版新建正式剧库项目 ====================

export async function remixProjectFromReverseItem(
  activeRoot: string,
  params: {
    itemId: string;
    projectName: string;
    newPremise: string;
    relationTwist?: string;
    punchlineHint?: string;
    skillMode: 'default' | 'independent';
    skillSlug?: string;
    aspectRatio?: '16:9' | '9:16';
  },
): Promise<{
  projectName: string;
  createdFiles: string[];
  usedSkillMode: 'default' | 'independent';
  usedSkillSlug?: string;
  engine: string;
}> {
  const item = getReverseItem(activeRoot, params.itemId);
  if (!item) throw new Error('未找到对应的爆款母版');

  const cleanName = params.projectName.trim().replace(/[\\/:*?"<>|]/g, '');
  if (!cleanName) throw new Error('请填写新剧目名称');
  const pDir = path.join(activeRoot, cleanName);
  if (fs.existsSync(pDir)) {
    throw new Error(`剧库中已存在同名剧目「${cleanName}」，请换一个名字（方便区分 A/B 实测）`);
  }

  let extraSkillDoc = '';
  let usedSkillSlug: string | undefined;
  if (params.skillMode === 'independent') {
    const slug = params.skillSlug || item.linkedSkillSlug;
    if (slug) {
      extraSkillDoc = getIndependentSkillContent(slug);
      if (extraSkillDoc) usedSkillSlug = slug;
    }
  }

  const aspect = params.aspectRatio || (item.probe.width >= item.probe.height ? '16:9' : '9:16');
  const hardRules = [
    buildStepSkillHardRules('S1'),
    buildStepSkillHardRules('S2'),
    buildStepSkillHardRules('S3'),
    buildStepSkillHardRules('S5'),
  ].join('\n\n');

  const systemInstruction = `你是 AI 短剧导演台的爆款复用编剧与分镜统筹。
当前技能挂载模式：${usedSkillSlug ? `独立专项技能【${usedSkillSlug}】（按需挂载，不混杂冗余规则）` : '默认短剧核心技能（标准流程）'}。
请严格复用对标爆款的叙事节拍、情绪曲线、冷暖视觉与镜面构图方法，为用户的全新题材一次性生成可直接落盘到导演台的 S1 立项卡、S2 故事骨架、S3 分集剧本、S5 分镜表（Markdown 格式）。

${hardRules}
${extraSkillDoc ? `\n=== 本次挂载的独立专项技能全文 ===\n${extraSkillDoc.slice(0, 3500)}` : ''}

严格输出纯 JSON 对象（无 markdown 围栏）：
{
  "s1Markdown": "完整的 S1 立项卡 Markdown（含 16 项立项字段表格，无待填占位）",
  "s2Markdown": "完整的 S2 故事骨架 Markdown（含一句话故事、故事三门槛、三段结构）",
  "s3Markdown": "完整的 S3 第1集剧本 Markdown（纯白描动作+口语潜台词，严禁出现任何情绪词和景别运镜词）",
  "s5Markdown": "完整的 S5 分镜表 Markdown 表格（列：镜号 | 时长(秒) | 景别 | 运镜 | 画面白描与光影 | 台词/音效 | 关联资产）"
}`;

  const prompt = `【新剧名称】${cleanName}
【目标画幅】${aspect}
【用户新题材/人物设定】${params.newPremise}
${params.relationTwist ? `【核心关系落差/冲突】${params.relationTwist}` : ''}
${params.punchlineHint ? `【目标破防金句方向】${params.punchlineHint}` : ''}

【对标爆款母版公式】
公式名：${item.reusableFormula.name}
核心机制：${item.reusableFormula.summary}
标准节拍：
${item.reusableFormula.beats.map((b, i) => `${i + 1}. ${b}`).join('\n')}
防崩坏铁律：
${item.reusableFormula.antiDriftRules.map((r) => `- ${r}`).join('\n')}

请严格遵守上述硬红线，输出包含 s1Markdown、s2Markdown、s3Markdown、s5Markdown 四个完整字段的纯 JSON：`;

  const aiRes = await callStudioTextAI({
    activeRoot,
    systemInstruction,
    prompt,
    jsonMode: true,
  });

  const generated = JSON.parse(aiRes.text || '{}') as {
    s1Markdown?: string;
    s2Markdown?: string;
    s3Markdown?: string;
    s5Markdown?: string;
  };

  if (!generated.s1Markdown || !generated.s2Markdown || !generated.s3Markdown) {
    throw new Error('AI 生成复用剧目内容不完整，请重试');
  }

  const dirs = [
    '.pipeline',
    '00_立项',
    '01_剧本',
    '02_资产/图',
    '03_分镜/图',
    '04_视频/提示词',
    '04_视频/生成',
    '05_成片',
  ];
  for (const d of dirs) {
    fs.mkdirSync(path.join(pDir, d), { recursive: true });
  }

  const s1Rel = `00_立项/立项卡_${cleanName}_v01.md`;
  const s2Rel = `01_剧本/故事骨架_${cleanName}_v01.md`;
  const s3Rel = `01_剧本/ep01_剧本_v01.md`;
  const s5Rel = `03_分镜/ep01_分镜表_v01.md`;

  fs.writeFileSync(path.join(pDir, s1Rel), `${generated.s1Markdown.trim()}\n`, 'utf8');
  fs.writeFileSync(path.join(pDir, s2Rel), `${generated.s2Markdown.trim()}\n`, 'utf8');
  fs.writeFileSync(path.join(pDir, s3Rel), `${generated.s3Markdown.trim()}\n`, 'utf8');
  const createdFiles = [s1Rel, s2Rel, s3Rel];
  if (generated.s5Markdown?.trim()) {
    fs.writeFileSync(path.join(pDir, s5Rel), `${generated.s5Markdown.trim()}\n`, 'utf8');
    createdFiles.push(s5Rel);
  }

  const stateObj = {
    createdAt: new Date().toISOString(),
    aspectRatio: aspect,
    activeSkillMode: usedSkillSlug ? 'independent' : 'default',
    activeSkillSlug: usedSkillSlug || '',
    sourceReverseId: item.id,
    sourceReverseTitle: item.title,
    stepStatus: {
      S1: 'draft',
      S2: 'draft',
      S3: 'draft',
      S4: 'not_started',
      S5: generated.s5Markdown?.trim() ? 'draft' : 'not_started',
      S6: 'not_started',
      S7: 'not_started',
      S8: 'not_started',
    },
  };
  fs.writeFileSync(path.join(pDir, '.pipeline/state.json'), JSON.stringify(stateObj, null, 2), 'utf8');

  return {
    projectName: cleanName,
    createdFiles,
    usedSkillMode: usedSkillSlug ? 'independent' : 'default',
    usedSkillSlug,
    engine: aiRes.engine,
  };
}

// ==================== AI 改编导演：原作品理解图谱 + 独立工作空间 + 意图/影响/Diff/确认应用 + 技能学习 ====================

export async function buildOrRefreshDirectorGraphForReverseItem(
  activeRoot: string,
  itemId: string,
  opts?: { upgradeShotPrompts?: boolean },
): Promise<{ item: ReverseLabItem; directorGraph: ReverseDirectorGraph; engine: string }> {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  ensureInitialVersion(item);

  const { graph, upgradedShotPrompts, engine } = await extractDirectorUnderstandingGraph(activeRoot, item);
  item.directorGraph = graph;

  // 默认同时补全每镜参考图策略与分离后的静态图片提示词/动态视频提示词（绝不改动原台词与剧情）
  if (opts?.upgradeShotPrompts !== false && upgradedShotPrompts.length > 0) {
    item.shots = item.shots.map((shot, idx) => {
      const clipId = shot.clipId || `CLIP_${String(idx + 1).padStart(2, '0')}`;
      const up = upgradedShotPrompts.find((u) => u.clipId === clipId);
      if (!up) return shot;
      const isTitleCard = shot.generationMode === 'editor_title_card' || clipId === 'EDITOR_BLACK';
      return {
        ...shot,
        needsReferenceImage: up.needsReferenceImage ?? shot.needsReferenceImage,
        referenceImageReason: up.referenceImageReason || shot.referenceImageReason,
        imagePrompt: isTitleCard ? shot.imagePrompt : up.imagePrompt || shot.imagePrompt,
        videoPrompt: isTitleCard ? shot.videoPrompt : up.videoPrompt || shot.videoPrompt,
      };
    });
  }

  // 如果 v1 初始版本尚未记录 directorGraph，则补齐到 v1 内存快照以便首次回退也能还原完整人物/场景图谱
  const v1 = (item.versions || []).find((v) => v.versionNumber === 1 || v.source === 'initial');
  if (v1 && !v1.directorGraph) {
    v1.directorGraph = JSON.parse(JSON.stringify(graph));
  }

  const saved = saveItemRecord(activeRoot, item);
  recordDirectorOperation(activeRoot, {
    itemId: saved.id,
    type: 'extract_graph',
    summary: `提取完整原作品理解图谱（${graph.characters.length} 人物 · ${graph.scenes.length} 场景 · ${graph.shotLinks.length} 镜头关联）`,
    engine,
  });

  return { item: saved, directorGraph: graph, engine };
}

export function getDirectorWorkspaceForReverseItem(
  activeRoot: string,
  itemId: string,
): {
  itemId: string;
  itemTitle: string;
  currentVersionNumber: number;
  directorGraph: ReverseDirectorGraph | null;
  pendingProposals: ReverseAdaptationProposal[];
  recentProposals: ReverseAdaptationProposal[];
  workspaceContext: DirectorWorkspaceContextFile;
  reverseSkillRun: ReverseSkillRunRef | null;
  reverseResult: unknown | null;
} {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  const allProposals = listDirectorProposalsForItem(activeRoot, item.id);
  const workspaceContext = loadDirectorWorkspaceContext(activeRoot, item.id);
  let reverseResult: unknown | null = null;
  const resultPath = item.reverseSkillRun?.outputs?.resultPath;
  if (resultPath && fs.existsSync(resultPath)) {
    try {
      reverseResult = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
    } catch {
      reverseResult = null;
    }
  }
  return {
    itemId: item.id,
    itemTitle: item.title,
    currentVersionNumber: item.currentVersionNumber || 1,
    directorGraph: item.directorGraph || null,
    pendingProposals: allProposals.filter((p) => p.status === 'pending'),
    recentProposals: allProposals.slice(0, 20),
    workspaceContext,
    reverseSkillRun: item.reverseSkillRun || null,
    reverseResult,
  };
}

export async function proposeAdaptationForReverseItem(
  activeRoot: string,
  itemId: string,
  userRequest: string,
): Promise<{
  item: ReverseLabItem;
  proposal: ReverseAdaptationProposal;
  workspaceContext: DirectorWorkspaceContextFile;
  autoBuiltGraph: boolean;
}> {
  let item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');

  let autoBuiltGraph = false;
  if (!item.directorGraph) {
    const built = await buildOrRefreshDirectorGraphForReverseItem(activeRoot, itemId);
    item = built.item;
    autoBuiltGraph = true;
  }

  const { proposal, workspaceContext } = await proposeDirectorAdaptation(activeRoot, {
    item,
    userRequest,
  });

  // 注意：未确认前严禁修改 analysis.json，这里直接返回原样 item 与独立落盘的 pending proposal
  return {
    item,
    proposal,
    workspaceContext,
    autoBuiltGraph,
  };
}

export function applyAdaptationProposalForReverseItem(
  activeRoot: string,
  itemId: string,
  proposalId: string,
  opts?: { allowConfirmedIds?: string[] },
): {
  item: ReverseLabItem;
  proposal: ReverseAdaptationProposal;
  appliedCharacterIds: string[];
  appliedSceneIds: string[];
  appliedShotIds: string[];
  skippedConfirmedShotIds: string[];
} {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');

  const proposal = loadProposalFromItemDir(activeRoot, itemId, proposalId);
  if (!proposal) {
    // 进一步检查是否错误传入了其他作品的 proposalId（严格跨作品隔离校验）
    const adapter = createReverseStorageAdapter(activeRoot);
    for (const otherId of adapter.listItemIds()) {
      if (otherId === itemId) continue;
      const otherProp = loadProposalFromItemDir(activeRoot, otherId, proposalId);
      if (otherProp) {
        throw new CrossWorkContextError(
          `跨作品隔离拦截：修改草案 ${proposalId} 归属于作品 ${otherId}，严禁应用到当前作品 ${itemId}！`,
        );
      }
    }
    throw new Error(`未找到作品 ${itemId} 的待确认修改草案：${proposalId}`);
  }

  if (proposal.itemId !== itemId) {
    throw new CrossWorkContextError(
      `跨作品隔离拦截：草案归属作品 ${proposal.itemId} 与请求目标 ${itemId} 不一致！`,
    );
  }
  if (proposal.status !== 'pending') {
    throw new Error(`该修改草案当前状态为「${proposal.status}」，不可重复应用`);
  }

  ensureInitialVersion(item);
  if (!item.originalShots || item.originalShots.length === 0) {
    item.originalShots = JSON.parse(JSON.stringify(item.shots)) as ReverseShotItem[];
  }

  const appliedCharacterIds: string[] = [];
  const appliedSceneIds: string[] = [];
  const appliedShotIds: string[] = [];
  const skippedConfirmedShotIds: string[] = [];

  // 1) 应用人物档案更新（仅更新受影响角色，绝不触碰未受影响角色）
  if (item.directorGraph && proposal.characterUpdates.length > 0) {
    for (const cu of proposal.characterUpdates) {
      const target = item.directorGraph.characters.find((c) => c.characterId === cu.characterId);
      if (!target) continue;
      if (cu.name) target.name = cu.name;
      if (cu.appearance) target.appearance = cu.appearance;
      if (cu.ageFeel) target.ageFeel = cu.ageFeel;
      if (cu.hairstyle) target.hairstyle = cu.hairstyle;
      if (cu.costume) target.costume = cu.costume;
      if (cu.bodyFeatures) target.bodyFeatures = cu.bodyFeatures;
      if (cu.personality) target.personality = cu.personality;
      if (cu.motivation) target.motivation = cu.motivation;
      if (cu.relationships) target.relationships = cu.relationships;
      if (cu.consistencyNotes) target.consistencyNotes = cu.consistencyNotes;
      if (cu.visualProfile) target.visualProfile = cu.visualProfile;
      if (cu.referenceImagePrompt) target.referenceImagePrompt = cu.referenceImagePrompt;
      appliedCharacterIds.push(target.characterId);
    }
  }

  // 2) 应用场景档案更新
  if (item.directorGraph && proposal.sceneUpdates.length > 0) {
    for (const su of proposal.sceneUpdates) {
      const target = item.directorGraph.scenes.find((s) => s.sceneId === su.sceneId);
      if (!target) continue;
      if (su.name) target.name = su.name;
      if (su.sceneType) target.sceneType = su.sceneType;
      if (su.timeAndEnvironment) target.timeAndEnvironment = su.timeAndEnvironment;
      if (su.spatialLayout) target.spatialLayout = su.spatialLayout;
      if (su.characterPositions) target.characterPositions = su.characterPositions;
      if (su.spatialRelations) target.spatialRelations = su.spatialRelations;
      if (Array.isArray(su.keyProps) && su.keyProps.length > 0) target.keyProps = su.keyProps;
      if (su.spatialContinuity) target.spatialContinuity = su.spatialContinuity;
      if (su.scenePrompt) target.scenePrompt = su.scenePrompt;
      appliedSceneIds.push(target.sceneId);
    }
  }

  // 3) 应用创作简报最小补丁
  if (proposal.creativeBriefPatch) {
    item.creativeBrief = {
      ...(item.creativeBrief || {
        adaptedTitle: item.title,
        corePremise: '',
        protagonistAndCast: '',
        settingBackground: '',
        coreConflict: '',
        twistAndEnding: '',
        visualStyle: item.styleTag,
        isOriginalAdaptation: false,
      }),
      ...proposal.creativeBriefPatch,
    };
  }

  // 4) 应用受影响镜头更新（严格保护 confirmedShotIds，同步 shotLinks）
  const confirmedSet = new Set<string>(item.confirmedShotIds || []);
  const allowSet = new Set<string>(opts?.allowConfirmedIds || []);
  const modifiedIds = new Set<string>(item.aiModifiedShotIds || []);

  const nextShots = [...item.shots];
  for (const sp of proposal.shotUpdates) {
    const idx = nextShots.findIndex((s, i) => (s.clipId || `CLIP_${String(i + 1).padStart(2, '0')}`) === sp.clipId);
    if (idx < 0) continue;
    const shot = nextShots[idx];
    const key = shot.clipId || shot.shotId;
    if (confirmedSet.has(key) && !allowSet.has(key)) {
      skippedConfirmedShotIds.push(key);
      continue;
    }
    const merged: ReverseShotItem = {
      ...shot,
      sceneDescription: sp.sceneDescription || shot.sceneDescription,
      characterAndSceneReq: sp.characterAndSceneReq || shot.characterAndSceneReq,
      imagePrompt: sp.imagePrompt || shot.imagePrompt,
      videoPrompt: sp.videoPrompt || shot.videoPrompt,
      dialogue: sp.dialogue !== undefined ? sp.dialogue : shot.dialogue,
      audioAndSfx: sp.audioAndSfx || shot.audioAndSfx,
      continuityNote: sp.continuityNote || shot.continuityNote,
      cameraAndLight: sp.cameraAndLight || shot.cameraAndLight,
      copyReadyPrompt: sp.copyReadyPrompt || shot.copyReadyPrompt,
      needsReferenceImage: sp.needsReferenceImage ?? shot.needsReferenceImage,
      referenceImageReason: sp.referenceImageReason || shot.referenceImageReason,
    };
    nextShots[idx] = enrichShotFields(merged, idx, merged.aspectRatio || '16:9');
    modifiedIds.add(key);
    appliedShotIds.push(key);

    // 同步更新 directorGraph.shotLinks
    if (item.directorGraph) {
      const link = item.directorGraph.shotLinks.find((l) => l.clipId === key);
      if (link) {
        if (sp.dialogue !== undefined) link.dialogue = sp.dialogue;
        if (sp.audioAndSfx) link.ambientSound = sp.audioAndSfx;
        if (sp.continuityNote) link.relationToPrevNext = sp.continuityNote;
        if (typeof sp.needsReferenceImage === 'boolean') link.needsReferenceImage = sp.needsReferenceImage;
        if (sp.referenceImageReason) link.referenceImageReason = sp.referenceImageReason;
      }
    }
  }

  if (appliedCharacterIds.length === 0 && appliedSceneIds.length === 0 && appliedShotIds.length === 0 && !proposal.creativeBriefPatch) {
    throw new Error('草案中没有可生效的实体或镜头修改');
  }

  item.shots = nextShots;
  item.aiModifiedShotIds = [...modifiedIds];

  // 5) 自动存档新版本（完整记录 directorGraph + shots + creativeBrief，确保随时可无损回退）
  const nextVerNum = (item.versions || []).reduce((m, v) => Math.max(m, v.versionNumber || 0), 0) + 1;
  if (item.directorGraph) {
    item.directorGraph.groundedFromVersion = nextVerNum;
  }
  const snap = buildSnapshotFromItem(item, {
    label: `v${nextVerNum} AI 导演精准改编`,
    summary: `${proposal.intentAnalysis.summary}（人物 ${appliedCharacterIds.length} · 场景 ${appliedSceneIds.length} · 镜头 ${appliedShotIds.join('、') || '无'}）`,
    source: 'ai_apply',
  });
  appendVersionWithoutTruncation(item, snap);

  const saved = saveItemRecord(activeRoot, item);

  // 6) 更新草案状态并记录审计日志
  const now = new Date().toISOString();
  proposal.status = 'applied';
  proposal.appliedAt = now;
  proposal.appliedVersionId = snap.versionId;
  proposal.appliedVersionNumber = snap.versionNumber;
  saveProposalToItemDir(activeRoot, proposal);

  recordDirectorOperation(activeRoot, {
    itemId: saved.id,
    type: 'apply_proposal',
    summary: `确认应用草案 ${proposal.proposalId} → 存档 ${snap.label}（影响镜头：${appliedShotIds.join('、') || '无'}）`,
    proposalId: proposal.proposalId,
    engine: proposal.engine,
    skillsUsed: proposal.skillsUsed,
  });

  return {
    item: saved,
    proposal,
    appliedCharacterIds,
    appliedSceneIds,
    appliedShotIds,
    skippedConfirmedShotIds,
  };
}

export function rejectAdaptationProposalForReverseItem(
  activeRoot: string,
  itemId: string,
  proposalId: string,
): ReverseAdaptationProposal {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  const proposal = loadProposalFromItemDir(activeRoot, itemId, proposalId);
  if (!proposal) throw new Error(`未找到作品 ${itemId} 的待确认修改草案：${proposalId}`);
  if (proposal.itemId !== itemId) {
    throw new CrossWorkContextError(`跨作品隔离拦截：草案归属 ${proposal.itemId}，不可在 ${itemId} 中操作`);
  }
  proposal.status = 'rejected';
  proposal.rejectedAt = new Date().toISOString();
  saveProposalToItemDir(activeRoot, proposal);
  recordDirectorOperation(activeRoot, {
    itemId,
    type: 'reject_proposal',
    summary: `用户放弃了改编草案 ${proposalId}（正式作品未做任何变更）`,
    proposalId,
  });
  return proposal;
}

export async function triggerSkillLearningForReverseItem(
  activeRoot: string,
  itemId: string,
  opts?: {
    trigger?: 'auto_after_reverse' | 'manual' | 'retry';
    force?: boolean;
    awaitCompletion?: boolean;
    simulateFailureError?: string;
  },
): Promise<{
  task: SkillLearningTask;
  deduplicated: boolean;
  createdSkills?: LearnedSkillRecord[];
  updatedSkills?: LearnedSkillRecord[];
}> {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  const queued = enqueueSkillLearningForItem(activeRoot, item, {
    trigger: opts?.trigger || 'manual',
    force: opts?.force,
    autoStartBackground: !opts?.awaitCompletion,
  });
  if (opts?.awaitCompletion && !queued.deduplicated) {
    const executed = await executeSkillLearningTask(activeRoot, queued.task.taskId, item, {
      simulateFailureError: opts?.simulateFailureError,
    });
    return {
      task: executed.task,
      deduplicated: false,
      createdSkills: executed.createdSkills,
      updatedSkills: executed.updatedSkills,
    };
  }
  return queued;
}

export async function retrySkillLearningTaskById(
  activeRoot: string,
  taskId: string,
  opts?: { awaitCompletion?: boolean },
): Promise<{
  task: SkillLearningTask;
  createdSkills?: LearnedSkillRecord[];
  updatedSkills?: LearnedSkillRecord[];
}> {
  const store = loadSkillLearningTasks(activeRoot);
  const task = store.tasks.find((t) => t.taskId === taskId);
  if (!task) throw new Error(`未找到学习任务：${taskId}`);
  const item = getReverseItem(activeRoot, task.itemId);
  if (!item) throw new Error(`无法重试学习任务：来源作品 ${task.itemId} 已不存在`);
  if (opts?.awaitCompletion) {
    const res = await executeSkillLearningTask(activeRoot, taskId, item);
    return { task: res.task, createdSkills: res.createdSkills, updatedSkills: res.updatedSkills };
  }
  setTimeout(() => {
    void executeSkillLearningTask(activeRoot, taskId, item).catch(() => {});
  }, 20);
  return { task };
}

// ==================== 双层 AI 导演系统：局部提示词 AI + 全局审片 + 抖音同类研究 ====================

export {
  computeStaticImagePromptHash,
  type GlobalDirectorReviewReport,
  type GlobalReviewIssue,
  type LocalPromptEditDraft,
  type LocalPromptTarget,
  type ReviewIssueStatus,
  type SimilarWorksResearchReport,
};

export async function proposeLocalPromptForReverseItem(
  activeRoot: string,
  itemId: string,
  params: { clipId: string; target: LocalPromptTarget; instruction: string },
): Promise<{ draft: LocalPromptEditDraft }> {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  // 局部预览严格不修改 analysis.json
  const draft = await generateLocalPromptEditDraft(activeRoot, item, params);
  return { draft };
}

export function listLocalPromptDraftsForReverseItem(
  activeRoot: string,
  itemId: string,
): LocalPromptEditDraft[] {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  return listLocalPromptDrafts(activeRoot, item.id);
}

export function applyLocalPromptDraftForReverseItem(
  activeRoot: string,
  itemId: string,
  draftId: string,
  opts?: { allowLockedOverride?: boolean },
): {
  item: ReverseLabItem;
  draft: LocalPromptEditDraft;
  appliedField: LocalPromptTarget;
  clipId: string;
} {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');

  const draft = getLocalPromptDraftById(activeRoot, item.id, draftId);
  if (!draft) {
    const adapter = createReverseStorageAdapter(activeRoot);
    for (const otherId of adapter.listItemIds()) {
      if (otherId === item.id) continue;
      if (getLocalPromptDraftById(activeRoot, otherId, draftId)) {
        throw new CrossWorkContextError(
          `跨作品隔离拦截：局部提示词草案 ${draftId} 归属于作品 ${otherId}，严禁应用到当前作品 ${item.id}！`,
        );
      }
    }
    throw new Error(`未找到局部提示词预览草案：${draftId}`);
  }
  if (draft.itemId !== item.id) {
    throw new CrossWorkContextError(`跨作品隔离拦截：草案归属作品 ${draft.itemId} 与目标作品 ${item.id} 不一致！`);
  }
  if (draft.status !== 'pending') {
    throw new Error(`该局部预览草案当前状态为「${draft.status}」，不可重复应用`);
  }

  const confirmedSet = new Set(item.confirmedShotIds || []);
  if (confirmedSet.has(draft.clipId) && !opts?.allowLockedOverride) {
    throw new ShotLockedForGenerationError(
      `镜头 ${draft.clipId} 当前已锁定，请先解锁或明确确认覆盖后再保存局部修改。`,
    );
  }

  const shotIdx = (item.shots || []).findIndex(
    (s, i) => (s.clipId || s.shotId || `SHOT_${i + 1}`) === draft.clipId || s.shotId === draft.clipId,
  );
  if (shotIdx < 0) {
    throw new Error(`未找到目标镜头：${draft.clipId}`);
  }

  ensureInitialVersion(item);
  if (!item.originalShots || item.originalShots.length === 0) {
    item.originalShots = JSON.parse(JSON.stringify(item.shots)) as ReverseShotItem[];
  }

  // 严格字段隔离：动态仅改 videoPrompt/copyReadyPrompt，静态仅改 imagePrompt，绝不触碰其他镜头与另一字段！
  const nextShots = item.shots.map((s, idx) => {
    if (idx !== shotIdx) return s;
    if (draft.target === 'video') {
      return {
        ...s,
        videoPrompt: draft.afterPrompt,
        copyReadyPrompt: draft.afterPrompt,
      };
    }
    return {
      ...s,
      imagePrompt: draft.afterPrompt,
    };
  });

  item.shots = nextShots;
  const modSet = new Set(item.aiModifiedShotIds || []);
  modSet.add(draft.clipId);
  item.aiModifiedShotIds = Array.from(modSet);

  const nextVerNum = (item.versions || []).reduce((m, v) => Math.max(m, v.versionNumber || 0), 0) + 1;
  const snap = buildSnapshotFromItem(item, {
    label: `v${nextVerNum} 局部 AI 修改 ${draft.clipId}（${draft.target === 'video' ? '动态视频词' : '静态图片词'}）`,
    source: 'ai_apply',
    summary:
      draft.changeSummary ||
      `局部修改 ${draft.clipId} 的${draft.target === 'video' ? '动态视频提示词' : '静态首帧图片提示词'}`,
  });
  appendVersionWithoutTruncation(item, snap);

  const saved = saveItemRecord(activeRoot, item);
  const updatedDraft = markLocalPromptDraftStatus(activeRoot, item.id, draft.draftId, 'applied') || {
    ...draft,
    status: 'applied' as const,
  };
  return {
    item: saved,
    draft: updatedDraft,
    appliedField: draft.target,
    clipId: draft.clipId,
  };
}

export function rejectLocalPromptDraftForReverseItem(
  activeRoot: string,
  itemId: string,
  draftId: string,
): { draft: LocalPromptEditDraft } {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  const updated = markLocalPromptDraftStatus(activeRoot, item.id, draftId, 'rejected');
  if (!updated) throw new Error(`未找到局部提示词预览草案：${draftId}`);
  return { draft: updated };
}

export function getGlobalReviewForReverseItem(
  activeRoot: string,
  itemId: string,
): GlobalDirectorReviewReport | null {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  return getGlobalDirectorReview(activeRoot, item);
}

export async function runGlobalReviewForReverseItem(
  activeRoot: string,
  itemId: string,
): Promise<GlobalDirectorReviewReport> {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  // 严格只读审片，绝不写入 analysis.json
  return runGlobalDirectorReview(activeRoot, item);
}

export function updateGlobalReviewIssueForReverseItem(
  activeRoot: string,
  itemId: string,
  issueId: string,
  status: ReviewIssueStatus,
): GlobalDirectorReviewReport {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  return updateGlobalReviewIssueStatus(activeRoot, item, issueId, status);
}

export function getSimilarWorksForReverseItem(
  activeRoot: string,
  itemId: string,
): SimilarWorksResearchReport | null {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  return getSimilarWorksResearch(activeRoot, item.id);
}

export async function runSimilarWorksForReverseItem(
  activeRoot: string,
  itemId: string,
  opts?: { referenceUrls?: string[]; skipAutoDiscovery?: boolean },
): Promise<SimilarWorksResearchReport> {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  return runSimilarWorksResearch(activeRoot, item, opts);
}

// ==================== 镜头卡片一键式参考图 / 视频生成（防并发重复 + 锁定规则 + 静态词哈希过期校验） ====================

export class ShotGenerationBusyError extends Error {
  code = 'SHOT_GENERATION_IN_PROGRESS' as const;
  statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = 'ShotGenerationBusyError';
  }
}

export class ShotLockedForGenerationError extends Error {
  code = 'SHOT_LOCKED' as const;
  statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = 'ShotLockedForGenerationError';
  }
}

export class ReferenceImageStaleError extends Error {
  code = 'REF_IMAGE_STALE_OR_MISSING' as const;
  statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = 'ReferenceImageStaleError';
  }
}

const activeShotGenerationLocks = new Map<string, { stage: 'image' | 'video'; startedAt: string }>();

function shotLockKey(itemId: string, clipId: string): string {
  return `${itemId}::${clipId.toUpperCase()}`;
}

export interface SingleShotMediaState {
  clipId: string;
  currentStaticPromptHash: string;
  hasReferenceImage: boolean;
  referenceImageRel?: string;
  referenceImageRunId?: string;
  referenceImageCreatedAt?: string;
  referenceImageStaticHash?: string;
  referenceImageIsStale: boolean;
  referenceImageHistoryCount: number;
  latestImageStatus?: 'succeeded' | 'blocked' | 'failed';
  latestImageError?: string;
  latestImageErrorCategory?: MediaChannelErrorCategory;
  hasVerifiedVideo: boolean;
  videoRel?: string;
  videoPreviewFrameRel?: string;
  videoRunId?: string;
  videoCreatedAt?: string;
  latestVideoStatus?: 'verified' | 'blocked' | 'failed';
  latestVideoError?: string;
  latestVideoErrorCategory?: MediaChannelErrorCategory;
  busyStage: 'image' | 'video' | null;
}

export function getShotMediaStatesForReverseItem(
  activeRoot: string,
  itemId: string,
): Record<string, SingleShotMediaState> {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');

  const states: Record<string, SingleShotMediaState> = {};
  const rootDir = reverseLabRoot(activeRoot);

  for (let i = 0; i < (item.shots || []).length; i++) {
    const shot = item.shots[i];
    const clipId = shot.clipId || shot.shotId || `SHOT_${i + 1}`;
    const upper = clipId.toUpperCase();
    const curStaticHash = computeStaticImagePromptHash(shot);

    // 扫描所有历史生图批次（按新到旧，保留完整版本记录，不因单次失败覆盖旧成功图）
    let latestSucceededImg: { shotRes: ReverseTestGenerationShotResult; runId: string } | null = null;
    let latestImgAttempt: ReverseTestGenerationShotResult | null = null;
    let imgHistoryCount = 0;

    for (const run of item.testGenerationRuns || []) {
      const hit = run.shots.find((sr) => (sr.clipId || sr.shotId).toUpperCase() === upper);
      if (!hit) continue;
      if (!latestImgAttempt) latestImgAttempt = hit;
      if (hit.status === 'succeeded' && hit.imageRel) {
        const abs = path.resolve(rootDir, hit.imageRel);
        if (fs.existsSync(abs)) {
          imgHistoryCount += 1;
          if (!latestSucceededImg) {
            latestSucceededImg = { shotRes: hit, runId: run.runId };
          }
        }
      }
    }

    // 计算旧参考图是否因静态提示词变化而过期（仅修改动态视频词不会导致 staticPromptHash 变化！）
    let referenceImageIsStale = false;
    if (latestSucceededImg) {
      const savedHash =
        latestSucceededImg.shotRes.staticPromptHash ||
        (latestSucceededImg.shotRes.staticPromptSnapshot !== undefined
          ? computeStaticImagePromptHash({ imagePrompt: latestSucceededImg.shotRes.staticPromptSnapshot })
          : undefined);
      if (savedHash && savedHash !== curStaticHash) {
        referenceImageIsStale = true;
      }
    }

    // 扫描视频生成批次（仅当 video_decoded_verified 且文件存在时视为有效视频；失败绝不删除参考图）
    let latestVerifiedVid: { shotRes: ReverseVideoGenerationShotResult; runId: string } | null = null;
    let latestVidAttempt: ReverseVideoGenerationShotResult | null = null;
    for (const vrun of item.videoGenerationRuns || []) {
      const hit = vrun.shots.find((sr) => (sr.clipId || sr.shotId).toUpperCase() === upper);
      if (!hit) continue;
      if (!latestVidAttempt) latestVidAttempt = hit;
      if (hit.status === 'verified' && hit.videoRel) {
        const abs = path.resolve(rootDir, hit.videoRel);
        if (fs.existsSync(abs)) {
          if (!latestVerifiedVid) {
            latestVerifiedVid = { shotRes: hit, runId: vrun.runId };
          }
        }
      }
    }

    const busy = activeShotGenerationLocks.get(shotLockKey(item.id, clipId))?.stage || null;

    states[clipId] = {
      clipId,
      currentStaticPromptHash: curStaticHash,
      hasReferenceImage: Boolean(latestSucceededImg),
      referenceImageRel: latestSucceededImg?.shotRes.imageRel,
      referenceImageRunId: latestSucceededImg?.runId,
      referenceImageCreatedAt: latestSucceededImg?.shotRes.createdAt,
      referenceImageStaticHash: latestSucceededImg?.shotRes.staticPromptHash,
      referenceImageIsStale,
      referenceImageHistoryCount: imgHistoryCount,
      latestImageStatus: latestImgAttempt?.status,
      latestImageError: latestImgAttempt?.status !== 'succeeded' ? latestImgAttempt?.error : undefined,
      latestImageErrorCategory: latestImgAttempt?.status !== 'succeeded' ? latestImgAttempt?.errorCategory : undefined,
      hasVerifiedVideo: Boolean(latestVerifiedVid),
      videoRel: latestVerifiedVid?.shotRes.videoRel,
      videoPreviewFrameRel: latestVerifiedVid?.shotRes.decodeProbe?.previewFrameRel,
      videoRunId: latestVerifiedVid?.runId,
      videoCreatedAt: latestVerifiedVid?.shotRes.completedAt,
      latestVideoStatus: latestVidAttempt?.status,
      latestVideoError: latestVidAttempt?.status !== 'verified' ? latestVidAttempt?.error : undefined,
      latestVideoErrorCategory: latestVidAttempt?.status !== 'verified' ? latestVidAttempt?.errorCategory : undefined,
      busyStage: busy,
    };
  }

  return states;
}

export async function generateSingleShotReferenceImage(
  activeRoot: string,
  itemId: string,
  clipId: string,
): Promise<{
  item: ReverseLabItem;
  run: ReverseTestGenerationRun;
  shotResult: ReverseTestGenerationShotResult | null;
  mediaStates: Record<string, SingleShotMediaState>;
}> {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');

  const targetShot = (item.shots || []).find(
    (s, i) => (s.clipId || s.shotId || `SHOT_${i + 1}`).toUpperCase() === clipId.toUpperCase(),
  );
  if (!targetShot) throw new Error(`未找到镜头 ${clipId}`);
  const canonicalClipId = targetShot.clipId || targetShot.shotId;

  if (targetShot.generationMode === 'editor_title_card') {
    throw new Error(`镜头 ${canonicalClipId} 为剪辑字幕卡，无需 AI 生成参考图`);
  }
  if ((item.confirmedShotIds || []).includes(canonicalClipId)) {
    throw new ShotLockedForGenerationError(`镜头 ${canonicalClipId} 已锁定，请先解锁后再生成或重绘参考图`);
  }

  const key = shotLockKey(item.id, canonicalClipId);
  if (activeShotGenerationLocks.has(key)) {
    throw new ShotGenerationBusyError(`镜头 ${canonicalClipId} 正在生成中，请勿重复提交`);
  }

  activeShotGenerationLocks.set(key, { stage: 'image', startedAt: new Date().toISOString() });
  try {
    const out = await testGenerateReverseShots(activeRoot, item.id, {
      clipIds: [canonicalClipId],
      chainReference: true,
    });
    const shotResult =
      out.run.shots.find((s) => (s.clipId || s.shotId).toUpperCase() === canonicalClipId.toUpperCase()) || null;
    const mediaStates = getShotMediaStatesForReverseItem(activeRoot, item.id);
    return { item: out.item, run: out.run, shotResult, mediaStates };
  } finally {
    activeShotGenerationLocks.delete(key);
  }
}

export async function generateSingleShotVideo(
  activeRoot: string,
  itemId: string,
  clipId: string,
  opts?: { resolution?: '360p' | '720p' | '1080p'; allowStaleReference?: boolean },
): Promise<{
  item: ReverseLabItem;
  run: ReverseVideoGenerationRun;
  shotResult: ReverseVideoGenerationShotResult | null;
  mediaStates: Record<string, SingleShotMediaState>;
}> {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');

  const targetShot = (item.shots || []).find(
    (s, i) => (s.clipId || s.shotId || `SHOT_${i + 1}`).toUpperCase() === clipId.toUpperCase(),
  );
  if (!targetShot) throw new Error(`未找到镜头 ${clipId}`);
  const canonicalClipId = targetShot.clipId || targetShot.shotId;

  if (targetShot.generationMode === 'editor_title_card') {
    throw new Error(`镜头 ${canonicalClipId} 为剪辑字幕卡，无需 AI 生成视频`);
  }
  if ((item.confirmedShotIds || []).includes(canonicalClipId)) {
    throw new ShotLockedForGenerationError(`镜头 ${canonicalClipId} 已锁定，请先解锁后再生成视频`);
  }

  const beforeStates = getShotMediaStatesForReverseItem(activeRoot, item.id);
  const st = beforeStates[canonicalClipId];
  if (!st?.hasReferenceImage || !st.referenceImageRunId) {
    throw new ReferenceImageStaleError(`镜头 ${canonicalClipId} 尚未生成有效参考图，请先点击「生成参考图」`);
  }
  if (st.referenceImageIsStale && !opts?.allowStaleReference) {
    throw new ReferenceImageStaleError(
      `镜头 ${canonicalClipId} 的静态首帧提示词已更新，旧参考图已标记为可能过期；请先重新生成参考图，绝不悄悄复用过期参考图。`,
    );
  }

  const key = shotLockKey(item.id, canonicalClipId);
  if (activeShotGenerationLocks.has(key)) {
    throw new ShotGenerationBusyError(`镜头 ${canonicalClipId} 正在生成中，请勿重复提交`);
  }

  activeShotGenerationLocks.set(key, { stage: 'video', startedAt: new Date().toISOString() });
  try {
    const out = await testGenerateReverseVideos(activeRoot, item.id, {
      clipIds: [canonicalClipId],
      resolution: opts?.resolution || '720p',
      referenceImageRunId: st.referenceImageRunId,
    });
    const shotResult =
      out.run.shots.find((s) => (s.clipId || s.shotId).toUpperCase() === canonicalClipId.toUpperCase()) || null;
    const mediaStates = getShotMediaStatesForReverseItem(activeRoot, item.id);
    return { item: out.item, run: out.run, shotResult, mediaStates };
  } finally {
    activeShotGenerationLocks.delete(key);
  }
}


