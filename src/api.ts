export async function apiGet<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || res.statusText);
  }
  return res.json() as Promise<T>;
}

export async function apiPost<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || res.statusText);
  }
  return res.json() as Promise<T>;
}

export async function apiUpload(project: string, targetDir: string, file: File): Promise<{ ok: boolean; rel: string }> {
  const fd = new FormData();
  fd.append('targetDir', targetDir);
  fd.append('fileName', file.name);
  fd.append('file', file);
  const res = await fetch(`/api/projects/${encodeURIComponent(project)}/upload`, {
    method: 'POST',
    body: fd,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || '上传失败');
  }
  return res.json();
}

export interface FolderImportResponse {
  ok: boolean;
  name: string;
  currentStep: string;
  appended?: boolean;
  summary: {
    totalFiles: number;
    matchedCount: number;
    recordedCount: number;
    extractedPitchFields: string[];
    recordedItems?: {
      destRel: string;
      originalRel: string;
      step: string;
      categoryLabel: string;
      usageHint: string;
    }[];
  };
}

export async function apiImportFolder(formData: FormData): Promise<FolderImportResponse> {
  const res = await fetch('/api/projects/import-folder', {
    method: 'POST',
    body: formData,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || '文件夹导入失败');
  }
  return res.json() as Promise<FolderImportResponse>;
}

export async function apiDeleteProject(project: string): Promise<{ ok: boolean; deleted: string }> {
  const res = await fetch(`/api/projects/${encodeURIComponent(project)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || '删除剧目失败');
  }
  return res.json() as Promise<{ ok: boolean; deleted: string }>;
}

export function exportProjectUrl(project: string): string {
  return `/api/projects/${encodeURIComponent(project)}/export`;
}

export function exportSkillBundleUrl(): string {
  return '/api/skills/export';
}

export interface ReclassifyPayload {
  rel: string;
  targetDir: string;
  newName?: string;
  entityName?: string;
  roleTag?: string;
  note?: string;
  applyEntityPrefix?: boolean;
  taskId?: string;
}

export async function apiReclassifyFile(
  project: string,
  payload: ReclassifyPayload,
): Promise<{ ok: boolean; oldRel: string; newRel: string }> {
  return apiPost<{ ok: boolean; oldRel: string; newRel: string }>(
    `/api/projects/${encodeURIComponent(project)}/files/reclassify`,
    payload,
  );
}

export function mediaUrl(project: string, rel: string): string {
  return `/api/media/${encodeURIComponent(project)}/${rel
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;
}

export interface FsChangeEvent {
  event?: string;
  project?: string;
  name?: string;
  rel?: string;
  autosave?: boolean;
  ts?: number;
}

export function subscribeEvents(onChange: (evt: FsChangeEvent) => void): () => void {
  const es = new EventSource('/api/events');
  const handler = (e: MessageEvent) => {
    try {
      onChange(JSON.parse(e.data) as FsChangeEvent);
    } catch {
      onChange({});
    }
  };
  es.addEventListener('fs-change', handler);
  es.addEventListener('project-created', handler);
  es.addEventListener('project-deleted', handler);
  return () => es.close();
}

export async function apiEnqueueEvolution(payload: {
  sourceType: string;
  category: string;
  rawInput: string;
  userGoal: string;
  files?: File[];
}): Promise<{ ok: boolean }> {
  const fd = new FormData();
  fd.append('sourceType', payload.sourceType);
  fd.append('category', payload.category);
  fd.append('rawInput', payload.rawInput);
  fd.append('userGoal', payload.userGoal);
  for (const f of payload.files || []) {
    fd.append('files', f);
  }
  const res = await fetch('/api/evolution/enqueue', { method: 'POST', body: fd });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || '提交进进化队列失败');
  }
  return res.json();
}

export async function apiGetAiChannel() {
  return apiGet<{
    ok: boolean;
    channel: import('./types.ts').AiChannelConfigView;
  }>('/api/ai-channel');
}

export async function apiSaveAiChannel(payload: {
  enabled?: boolean;
  provider?: 'openai-compatible' | 'gemini';
  label?: string;
  baseUrl?: string;
  apiKey?: string;
  textModel?: string;
  imageModel?: string;
}) {
  return apiPost<{
    ok: boolean;
    channel: import('./types.ts').AiChannelConfigView;
  }>('/api/ai-channel', payload);
}

export async function apiTestAiChannel(payload?: {
  provider?: 'openai-compatible' | 'gemini';
  baseUrl?: string;
  apiKey?: string;
  textModel?: string;
  imageModel?: string;
}) {
  return apiPost<{
    ok: boolean;
    provider: 'openai-compatible' | 'gemini';
    latencyMs: number;
    models: string[];
    gatewayInfo?: Record<string, unknown>;
    error?: string;
  }>('/api/ai-channel/test', payload || {});
}

export async function apiStageBrainstorm(
  project: string,
  payload: {
    stepId: string;
    activeRel?: string;
    currentDoc?: string;
    messages: { role: 'user' | 'assistant'; text: string }[];
  },
) {
  return apiPost<import('./types.ts').StageBrainstormResponse>(
    `/api/projects/${encodeURIComponent(project)}/stage-brainstorm`,
    payload,
  );
}

export async function apiGenerateImageDebug(
  project: string,
  payload: {
    stepId: 'S4' | 'S6';
    targetDir?: string;
    filePrefix?: string;
    prompt: string;
    aspectRatio?: '16:9' | '9:16' | 'auto';
    refRels?: string[];
  },
) {
  return apiPost<{ ok: boolean; rels: string[]; engine: string }>(
    `/api/projects/${encodeURIComponent(project)}/generate-image-debug`,
    payload,
  );
}

export async function apiInlineRewrite(
  project: string,
  payload: {
    stepId: string;
    fieldLabel?: string;
    selectedText: string;
    contextText?: string;
    action: 'polish' | 'expand' | 'shorten' | 'dramatize' | 'custom';
    customInstruction?: string;
  },
) {
  return apiPost<{ ok: boolean; rewritten: string; engine: string }>(
    `/api/projects/${encodeURIComponent(project)}/inline-rewrite`,
    payload,
  );
}

export async function apiAiFixLint(
  project: string,
  payload: { stepId: string },
) {
  return apiPost<{
    ok: boolean;
    stepId: string;
    engine: string;
    fixedCount: number;
    remainingCount: number;
    message?: string;
    fixedFiles: {
      rel: string;
      before: string;
      after: string;
      beforeIssueCount: number;
      afterIssueCount: number;
    }[];
  }>(`/api/projects/${encodeURIComponent(project)}/ai-fix-lint`, payload);
}

export interface ReverseAnalysisFactView {
  category: string;
  timestamp?: string;
  content: string;
}

export interface ReverseAnalysisNoteView {
  aspect: string;
  content: string;
}

export interface ReverseDeepBreakdownView {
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

export interface ReverseDramaUnderstandingItemView {
  id: string;
  pillar: string;
  timestamps?: string;
  observedFact: string;
  inference: string;
  suggestion: string;
}

export interface ReverseSamplingStrategyView {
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

export interface StudioAudioSegmentView {
  startSec: number;
  endSec: number;
  timeRange?: string;
  type: 'dialogue' | 'narration' | 'bgm' | 'ambient_sfx';
  speaker?: string;
  text: string;
  confidence?: 'high' | 'medium' | 'low';
  verificationNote?: string;
}

export interface StudioAudioTranscriptView {
  rawTranscript?: string;
  segments: StudioAudioSegmentView[];
  audioSummary?: {
    hasDialogue: boolean;
    hasNarration: boolean;
    bgmStyle: string;
    ambientFeatures: string;
  };
  engine: string;
  verifiedAt?: string;
}

export interface ReverseAnalysisEvidenceView {
  analyzedRealVideo: boolean;
  audioIncluded: boolean;
  audioTranscribed?: boolean;
  audioTranscriptEngine?: string;
  framesSampled: number;
  samplingStrategy?: ReverseSamplingStrategyView;
  modality: 'video' | 'images' | 'seed_preset';
  engine: string;
  analyzedAt: string;
  note: string;
}

export interface ReverseDeepAnalysisView {
  observedFacts: ReverseAnalysisFactView[];
  inferences: ReverseAnalysisNoteView[];
  creativeSuggestions: ReverseAnalysisNoteView[];
  dramaUnderstanding?: ReverseDramaUnderstandingItemView[];
  audioTranscript?: StudioAudioTranscriptView;
  breakdown: ReverseDeepBreakdownView;
  evidence: ReverseAnalysisEvidenceView;
}

export interface ReverseConsistencyCheckItemView {
  dimension: string;
  status: 'pass' | 'warn' | 'fail';
  score: number;
  findings: string;
  affectedClipIds: string[];
  fixSuggestion: string;
}

export interface ReverseConsistencyAuditView {
  auditedAt: string;
  promptVersionNumber: number;
  overallScore: number;
  overallStatus: 'pass' | 'warn' | 'fail';
  summary: string;
  checks: ReverseConsistencyCheckItemView[];
  engine: string;
}

// ============================== 全局 AI 导演审片（只读） ==============================

export type ReviewSeverityView = 'notice' | 'warning' | 'critical';
export type ReviewCategoryView =
  | 'story_logic'
  | 'character'
  | 'emotion'
  | 'continuity'
  | 'scene'
  | 'prop'
  | 'shot_transition'
  | 'image_video_consistency'
  | 'generation_feasibility';
export type ReviewPromptTypeView = 'image' | 'video' | 'both' | 'none';
export type ReviewConfidenceView = 'high' | 'medium' | 'low';
export type ReviewFindingStatusView = 'open' | 'resolved_by_user' | 'ignored' | 'stale';

export interface ReviewFindingView {
  findingId: string;
  reverseItemId: string;
  shotIds: string[];
  severity: ReviewSeverityView;
  category: ReviewCategoryView;
  title: string;
  description: string;
  evidence: string;
  impact: string;
  suggestion: string;
  relatedPromptType: ReviewPromptTypeView;
  confidence: ReviewConfidenceView;
  status: ReviewFindingStatusView;
  sourceVersion: number;
  createdAt: string;
}

export interface ReviewSourceSnapshotView {
  promptVersionNumber: number;
  analysisHash: string;
  intentHash: string;
  shotsHash: string;
  imagePromptHashes: Record<string, string>;
  videoPromptHashes: Record<string, string>;
}

export interface ReviewReportView {
  itemId: string;
  itemTitle: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  checkedAt?: string;
  engine?: string;
  overallSummary: string;
  openCount: number;
  criticalCount: number;
  warningCount: number;
  noticeCount: number;
  sourceSnapshot: ReviewSourceSnapshotView | null;
  findings: ReviewFindingView[];
  lastError?: string;
}

export type MediaChannelErrorCategoryView =
  | 'model_not_found'
  | 'billing_not_enabled'
  | 'quota_zero'
  | 'temporary_overload'
  | 'gateway_unreachable'
  | 'auth_invalid'
  | 'not_configured'
  | 'unknown';

export interface MediaChannelDiagnosticReportView {
  checkedAt: string;
  localGateway: {
    enabled: boolean;
    provider: 'openai-compatible' | 'gemini';
    baseUrl: string;
    configuredImageModel: string;
    reachable: boolean;
    errorCategory?: MediaChannelErrorCategoryView;
    error?: string;
    availableModels: string[];
    latencyMs: number;
  };
  gemini: {
    hasEnvKey: boolean;
    hasPanelKey: boolean;
    activeKeySource: 'panel' | 'env' | 'none';
    imageModel: string;
    imageModelVerified: boolean;
    imageModelExists?: boolean;
    imageModelCheckErrorCategory?: MediaChannelErrorCategoryView;
    imageModelCheckNote: string;
    videoModel: string;
    videoModelVerified: boolean;
    videoModelExists?: boolean;
    videoModelCheckErrorCategory?: MediaChannelErrorCategoryView;
    videoModelCheckNote: string;
    paidKeyRequiredForImageAndVideo: boolean;
    lastImageRun?: {
      at: string;
      provider: string;
      model: string;
      status: 'ok' | 'blocked' | 'error';
      errorCategory?: MediaChannelErrorCategoryView;
      httpStatus?: number;
      requiresPaidKey?: boolean;
      message: string;
    };
    lastVideoRun?: {
      at: string;
      provider: string;
      model: string;
      status: 'ok' | 'blocked' | 'error';
      errorCategory?: MediaChannelErrorCategoryView;
      httpStatus?: number;
      requiresPaidKey?: boolean;
      message: string;
    };
  };
  seedanceVideoChannel: {
    configured: boolean;
    baseUrlConfigured: boolean;
    apiKeyConfigured: boolean;
    model?: string;
    endpointHost?: string;
    note: string;
  };
  summary: {
    imageChannelReady: boolean;
    videoChannelReady: boolean;
    blockingReason?: string;
    recommendedAction: string;
  };
}

export interface ReverseTestGenerationShotResultView {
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
  videoPromptSnapshot: string;
  copyReadyPromptSnapshot: string;
  aspectRatio: string;
  usedReferenceImages: string[];
  engine?: string;
  model?: string;
  provider?: string;
  generationParams?: Record<string, unknown>;
  errorCategory?: MediaChannelErrorCategoryView;
  httpStatus?: number;
  requiresPaidKey?: boolean;
  error?: string;
  createdAt: string;
}

export interface ReverseTestGenerationRunView {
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
  shots: ReverseTestGenerationShotResultView[];
}

export type ReverseVideoStageView =
  | 'prompt_ready'
  | 'image_generated'
  | 'video_submitted'
  | 'video_succeeded'
  | 'video_saved'
  | 'video_decoded_verified'
  | 'blocked'
  | 'failed';

export interface ReverseVideoGenerationShotResultView {
  itemId: string;
  clipId: string;
  shotId: string;
  promptVersionNumber: number;
  versionId: string;
  stage: ReverseVideoStageView;
  stageTimeline: { stage: ReverseVideoStageView; at: string; detail: string }[];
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
  decodeProbe?: {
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
  };
  errorCategory?: MediaChannelErrorCategoryView;
  httpStatus?: number;
  requiresPaidKey?: boolean;
  error?: string;
  createdAt: string;
  completedAt: string;
}

export interface ReverseVideoGenerationRunView {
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
  shots: ReverseVideoGenerationShotResultView[];
}

export interface ReverseOriginalityReportView {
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

export interface ReverseCreativeBriefView {
  adaptedTitle: string;
  corePremise: string;
  protagonistAndCast: string;
  settingBackground: string;
  coreConflict: string;
  twistAndEnding: string;
  visualStyle: string;
  isOriginalAdaptation: boolean;
}

export interface ReverseShotItemView {
  shotId: string;
  timeRange: string;
  dialogue: string;
  cameraAndLight: string;
  videoPrompt: string;
  sceneDescription?: string;
  characterAndSceneReq?: string;
  imagePrompt?: string;
  audioAndSfx?: string;
  continuityNote?: string;
  clipId?: string;
  generationMode?: 'single_shot' | 'multi_shot_merge' | 'editor_title_card';
  generationModeLabel?: string;
  generateDurationSec?: number;
  aspectRatio?: string;
  formatSpec?: string;
  recommendedModel?: string;
  editUsageNote?: string;
  copyReadyPrompt?: string;
  needsReferenceImage?: boolean;
  referenceImageReason?: string;
}

export interface ReverseProductionPlanView {
  strategy: 'hybrid_merge' | 'per_shot' | 'one_take_merge';
  strategyTitle: string;
  explanation: string;
  totalAiClips: number;
  totalGenerateSec: number;
  targetFormat: string;
  assemblyOrder: string[];
}

export interface ReversePublishKitFieldStalenessView {
  stale: boolean;
  reason: string;
}

export interface ReversePublishKitStalenessView {
  isStale: boolean;
  currentVersion: number;
  kitVersion: number;
  confirmedForVersion?: number;
  userEdited: boolean;
  summary: string;
  fields: {
    title: ReversePublishKitFieldStalenessView;
    coverTexts: ReversePublishKitFieldStalenessView;
    description: ReversePublishKitFieldStalenessView;
    hashtags: ReversePublishKitFieldStalenessView;
  };
}

export interface ReversePublishKitView {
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
  updatedAt: string;
}

export class PublishKitOverwriteBlockedClientError extends Error {
  code = 'PUBLISH_KIT_USER_EDITED' as const;
  constructor(message = '当前发布素材包含你手动编辑保存的文案，请确认后再重新生成或选择手动确认沿用。') {
    super(message);
    this.name = 'PublishKitOverwriteBlockedClientError';
  }
}

export interface ReverseChatMessageView {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
  followUps?: string[];
  pendingSummary?: string;
  editScope?: string;
  affectedShotIds?: string[];
}

export interface ReverseVersionSnapshotView {
  versionId: string;
  versionNumber: number;
  createdAt: string;
  label: string;
  summary: string;
  source: 'initial' | 'ai_apply' | 'manual_edit' | 'manual_save' | 'restore' | 'publish_kit';
  title: string;
  creativeBrief?: ReverseCreativeBriefView;
  shots: ReverseShotItemView[];
  productionPlan?: ReverseProductionPlanView;
  publishKit?: ReversePublishKitView;
  confirmedShotIds?: string[];
}

export interface ReverseLabItemView {
  id: string;
  title: string;
  author: string;
  sourceUrl: string;
  sourcePlatform?: 'douyin' | 'local' | 'other';
  importMethod?: 'link_download' | 'local_upload' | 'link_and_upload' | 'seed';
  acquisitionChannel?: ReverseAcquisitionChannelView;
  acquisitionStage?: ReverseAcquisitionStageView;
  originalFileName?: string;
  userNotes?: string;
  awemeId?: string;
  createdAt: string;
  updatedAt?: string;
  styleTag: string;
  stats?: { digg?: number; comment?: number; share?: number; collect?: number };
  probe: {
    width: number;
    height: number;
    duration: number;
    fps: number;
    shotCount: number;
    avgShotLen: number;
    shotDurs: number[];
    hasAudio?: boolean;
  };
  contactSheetRel?: string;
  adaptiveContactSheetRel?: string;
  audioTrackRel?: string;
  videoRel?: string;
  productionPlan?: ReverseProductionPlanView;
  deepAnalysis?: ReverseDeepAnalysisView;
  directorGraph?: ReverseDirectorGraphView;
  creativeBrief?: ReverseCreativeBriefView;
  consistencyAudit?: ReverseConsistencyAuditView;
  testGenerationRuns?: ReverseTestGenerationRunView[];
  videoGenerationRuns?: ReverseVideoGenerationRunView[];
  originalityReport?: ReverseOriginalityReportView;
  dimensions: { dimension: string; extracted: string; directorIntent: string }[];
  shots: ReverseShotItemView[];
  originalShots?: ReverseShotItemView[];
  aiModifiedShotIds?: string[];
  confirmedShotIds?: string[];
  publishKit?: ReversePublishKitView;
  publishKitStaleness?: ReversePublishKitStalenessView;
  chatHistory?: ReverseChatMessageView[];
  versions?: ReverseVersionSnapshotView[];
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

export type ReverseParseJobStatusView =
  | 'resolving'
  | 'metadata_ready'
  | 'awaiting_browser_auth'
  | 'fetching_media'
  | 'media_ready'
  | 'analyzing'
  | 'completed'
  | 'blocked'
  | 'failed';

export type ReverseAcquisitionStageView =
  | 'none'
  | 'metadata_only'
  | 'cover_only'
  | 'real_video'
  | 'multimodal_analyzed';

export type ReverseAcquisitionChannelView =
  | 'public_http'
  | 'public_browser_render'
  | 'authorized_browser_session'
  | 'local_upload';

export interface ReverseParseTraceStepView {
  step: string;
  status: 'info' | 'ok' | 'warn' | 'error';
  detail: string;
  ts: string;
}

export interface BrowserAuthStatusView {
  publicBrowserEngineAvailable: boolean;
  publicBrowserPath?: string;
  authorizedUserBrowserConnected: boolean;
  cdpEndpoint: string;
  browserVersion?: string;
  openDouyinTabsCount: number;
  environmentType: 'cloud_preview' | 'local_desktop';
  complianceNote: string;
  statusMessage: string;
}

export type ReverseLinkFailureCategoryView =
  | 'not_found'
  | 'auth_required'
  | 'platform_restricted'
  | 'network_error'
  | 'media_ready';

export interface ReverseParseJobView {
  jobId: string;
  status: ReverseParseJobStatusView;
  statusLabel: string;
  userMessage: string;
  nextActionHint: string;
  acquisitionStage: ReverseAcquisitionStageView;
  acquisitionChannel?: ReverseAcquisitionChannelView;
  failureCategory?: ReverseLinkFailureCategoryView;
  failureStage?: 'parse' | 'download' | 'ai_analysis';
  unifiedParse?: {
    platform: string;
    platformLabel: string;
    parseStatus: string;
    parserEngine: string;
    imageList: string[];
    errorCode: string | null;
    errorMessage: string | null;
  };
  sourceUrl: string;
  cleanUrl: string;
  resolvedUrl?: string;
  platform: 'douyin' | 'bilibili' | 'kuaishou' | 'xiaohongshu' | 'xigua' | 'other';
  awemeId?: string;
  userNotes?: string;
  metadata: {
    awemeId?: string;
    title?: string;
    author?: string;
    coverUrl?: string;
    durationSec?: number;
    stats?: { digg?: number; comment?: number; share?: number; collect?: number };
    finalUrl?: string;
  };
  browserAuth: {
    required: boolean;
    reason?: 'captcha' | 'login_required' | 'permission_check';
    targetUrl?: string;
    canResumeWithAuthorizedBrowser: boolean;
  };
  trace: ReverseParseTraceStepView[];
  itemId?: string;
  item?: ReverseLabItemView;
  engine?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface LinkInspectResultView {
  ok: boolean;
  canAutoDownload: boolean;
  platform: 'douyin' | 'other';
  rawInput: string;
  cleanUrl: string;
  resolvedUrl?: string;
  awemeId?: string;
  titleHint?: string;
  authorHint?: string;
  coverUrl?: string;
  directVideoUrl?: string;
  acquisitionStage?: ReverseAcquisitionStageView;
  failureCategory?: ReverseLinkFailureCategoryView;
  authRequired?: boolean;
  authReason?: 'captcha' | 'login_required' | 'permission_check';
  blockedReason?: string;
  guidance?: string;
  trace?: ReverseParseTraceStepView[];
}

export class ReverseLinkBlockedClientError extends Error {
  code = 'LINK_DOWNLOAD_BLOCKED';
  parsedMeta?: LinkInspectResultView;
  constructor(message: string, parsedMeta?: LinkInspectResultView) {
    super(message);
    this.name = 'ReverseLinkBlockedClientError';
    this.parsedMeta = parsedMeta;
  }
}

export interface ReverseRemixIdeaView {
  projectName: string;
  newPremise: string;
  relationTwist: string;
  punchlineHint: string;
  whyViral: string;
}

export interface IndependentSkillView {
  slug: string;
  title: string;
  description: string;
  sourceWork?: string;
  skillPath: string;
  symlinked: boolean;
  updatedAt: string;
}

export async function apiGetReverseLab() {
  return apiGet<{
    ok: boolean;
    items: ReverseLabItemView[];
    independentSkills: IndependentSkillView[];
  }>('/api/reverse-lab/items');
}

export async function apiInspectReverseLink(sourceUrl: string) {
  return apiPost<{ ok: boolean; result: LinkInspectResultView }>('/api/reverse-lab/inspect-link', {
    sourceUrl,
  });
}

export async function apiGetReverseBrowserAuthStatus() {
  return apiGet<{ ok: boolean; status: BrowserAuthStatusView }>('/api/reverse-lab/browser-auth/status');
}

export async function apiSaveReverseBrowserAuthConfig(cdpEndpoint: string) {
  return apiPost<{ ok: boolean; status: BrowserAuthStatusView }>('/api/reverse-lab/browser-auth/config', {
    cdpEndpoint,
  });
}

export async function apiStartReverseLinkJob(payload: {
  sourceUrl: string;
  userNotes?: string;
  preferAuthorizedBrowser?: boolean;
}) {
  return apiPost<{ ok: boolean; job: ReverseParseJobView }>('/api/reverse-lab/jobs/from-link', payload);
}

export async function apiGetReverseLinkJob(jobId: string) {
  return apiGet<{ ok: boolean; job: ReverseParseJobView }>(`/api/reverse-lab/jobs/${encodeURIComponent(jobId)}`);
}

export async function apiResumeReverseLinkJobWithBrowser(jobId: string) {
  return apiPost<{ ok: boolean; job: ReverseParseJobView }>(
    `/api/reverse-lab/jobs/${encodeURIComponent(jobId)}/resume-with-browser`,
    {},
  );
}

export async function apiAttachLocalVideoToReverseJob(jobId: string, videoFile: File) {
  const fd = new FormData();
  fd.append('video', videoFile);
  const res = await fetch(`/api/reverse-lab/jobs/${encodeURIComponent(jobId)}/attach-local-video`, {
    method: 'POST',
    body: fd,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || '上传本地视频失败');
  }
  return res.json() as Promise<{ ok: boolean; job: ReverseParseJobView }>;
}

export async function apiAnalyzeReverseVideo(payload: {
  sourceUrl?: string;
  titleHint?: string;
  authorHint?: string;
  userNotes?: string;
  videoFile?: File | null;
}) {
  const fd = new FormData();
  if (payload.sourceUrl) fd.append('sourceUrl', payload.sourceUrl);
  if (payload.titleHint) fd.append('titleHint', payload.titleHint);
  if (payload.authorHint) fd.append('authorHint', payload.authorHint);
  if (payload.userNotes) fd.append('userNotes', payload.userNotes);
  if (payload.videoFile) fd.append('video', payload.videoFile);
  const res = await fetch('/api/reverse-lab/analyze', { method: 'POST', body: fd });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as {
      error?: string;
      code?: string;
      parsedMeta?: LinkInspectResultView;
    };
    if (res.status === 422 && err.code === 'LINK_DOWNLOAD_BLOCKED') {
      throw new ReverseLinkBlockedClientError(err.error || '平台拦截视频下载，请上传本地视频', err.parsedMeta);
    }
    throw new Error(err.error || '爆款反推分析失败');
  }
  return res.json() as Promise<{ ok: boolean; item: ReverseLabItemView; engine: string }>;
}

export async function apiUpdateReverseItem(
  id: string,
  patch: {
    title?: string;
    userNotes?: string;
    creativeBrief?: Partial<ReverseCreativeBriefView>;
    confirmedShotIds?: string[];
    shots?: ReverseShotItemView[];
    createSnapshot?: boolean;
    snapshotLabel?: string;
    snapshotSummary?: string;
  },
) {
  const res = await fetch(`/api/reverse-lab/items/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || '保存作品修改失败');
  }
  return res.json() as Promise<{ ok: boolean; item: ReverseLabItemView }>;
}

export async function apiDuplicateReverseItem(id: string, title?: string) {
  return apiPost<{ ok: boolean; item: ReverseLabItemView }>(
    `/api/reverse-lab/items/${encodeURIComponent(id)}/duplicate`,
    { title },
  );
}

export async function apiCreateReverseSnapshot(id: string, payload?: { label?: string; summary?: string }) {
  return apiPost<{ ok: boolean; item: ReverseLabItemView }>(
    `/api/reverse-lab/items/${encodeURIComponent(id)}/snapshots`,
    payload || {},
  );
}

export async function apiRestoreReverseVersion(id: string, versionId: string) {
  return apiPost<{ ok: boolean; item: ReverseLabItemView }>(
    `/api/reverse-lab/items/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/restore`,
    {},
  );
}

export async function apiClearReverseChat(id: string) {
  return apiPost<{ ok: boolean; item: ReverseLabItemView }>(
    `/api/reverse-lab/items/${encodeURIComponent(id)}/chat/clear`,
    {},
  );
}

export async function apiGeneratePublishKit(
  id: string,
  payload?: { platform?: string; accountTone?: string; forceOverwrite?: boolean },
) {
  const res = await fetch(`/api/reverse-lab/items/${encodeURIComponent(id)}/publish-kit/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    if (res.status === 409 && err.code === 'PUBLISH_KIT_USER_EDITED') {
      throw new PublishKitOverwriteBlockedClientError(err.error);
    }
    throw new Error(err.error || '生成发布素材失败');
  }
  return res.json() as Promise<{ ok: boolean; item: ReverseLabItemView; publishKit: ReversePublishKitView; engine: string }>;
}

export async function apiUpdatePublishKit(id: string, patch: Partial<ReversePublishKitView>) {
  const res = await fetch(`/api/reverse-lab/items/${encodeURIComponent(id)}/publish-kit`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || '保存发布素材失败');
  }
  return res.json() as Promise<{ ok: boolean; item: ReverseLabItemView }>;
}

export async function apiConfirmPublishKit(id: string) {
  return apiPost<{ ok: boolean; item: ReverseLabItemView }>(
    `/api/reverse-lab/items/${encodeURIComponent(id)}/publish-kit/confirm`,
    {},
  );
}

export async function apiAuditReverseConsistency(id: string) {
  return apiPost<{ ok: boolean; item: ReverseLabItemView; audit: ReverseConsistencyAuditView; engine: string }>(
    `/api/reverse-lab/items/${encodeURIComponent(id)}/consistency-audit`,
    {},
  );
}

export async function apiGetDirectorReview(id: string) {
  return apiGet<{ ok: boolean; report: ReviewReportView | null }>(
    `/api/reverse-lab/items/${encodeURIComponent(id)}/director-review`,
  );
}

export async function apiRunDirectorReview(id: string) {
  return apiPost<{ ok: boolean; report: ReviewReportView }>(
    `/api/reverse-lab/items/${encodeURIComponent(id)}/director-review`,
    {},
  );
}

export async function apiUpdateDirectorReviewFinding(
  id: string,
  findingId: string,
  status: 'resolved_by_user' | 'ignored',
) {
  const res = await fetch(
    `/api/reverse-lab/items/${encodeURIComponent(id)}/director-review/findings/${encodeURIComponent(findingId)}`,
    { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }) },
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || res.statusText);
  }
  return res.json() as Promise<{ ok: boolean; report: ReviewReportView | null }>;
}

export async function apiDiagnoseReverseMediaChannels() {
  return apiGet<{ ok: boolean; report: MediaChannelDiagnosticReportView }>('/api/reverse-lab/media-channels/status');
}

export async function apiTestGenerateReverseShots(
  id: string,
  payload?: { clipIds?: string[]; chainReference?: boolean; useSourceKeyframeRef?: boolean },
) {
  return apiPost<{ ok: boolean; item: ReverseLabItemView; run: ReverseTestGenerationRunView }>(
    `/api/reverse-lab/items/${encodeURIComponent(id)}/test-generate`,
    payload || {},
  );
}

export async function apiTestGenerateReverseVideos(
  id: string,
  payload?: { clipIds?: string[]; resolution?: '360p' | '720p' | '1080p'; referenceImageRunId?: string },
) {
  return apiPost<{ ok: boolean; item: ReverseLabItemView; run: ReverseVideoGenerationRunView }>(
    `/api/reverse-lab/items/${encodeURIComponent(id)}/test-generate-videos`,
    payload || {},
  );
}

export async function apiOriginalAdaptReverseItem(
  id: string,
  payload: {
    newRelationship: string;
    newSetting: string;
    newConflict: string;
    newEndingHint?: string;
    visualStyleHint?: string;
    respectConfirmed?: boolean;
  },
) {
  return apiPost<{
    ok: boolean;
    item: ReverseLabItemView;
    originalityReport: ReverseOriginalityReportView;
    appliedShotIds: string[];
    skippedConfirmedShotIds: string[];
    engine: string;
  }>(`/api/reverse-lab/items/${encodeURIComponent(id)}/original-adapt`, payload);
}

export async function apiDeleteReverseItem(id: string) {
  const res = await fetch(`/api/reverse-lab/items/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('删除反推档案失败');
  return res.json() as Promise<{ ok: boolean }>;
}

export async function apiSaveIndependentSkill(
  itemId: string,
  payload: { slug?: string; title?: string; description?: string },
) {
  return apiPost<{ ok: boolean; skill: IndependentSkillView }>(
    `/api/reverse-lab/items/${encodeURIComponent(itemId)}/save-skill`,
    payload,
  );
}

export async function apiDeleteIndependentSkill(slug: string) {
  const res = await fetch(`/api/reverse-lab/skills/${encodeURIComponent(slug)}`, { method: 'DELETE' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || '删除独立技能失败');
  }
  return res.json() as Promise<{ ok: boolean }>;
}

export async function apiRemixFromReverse(payload: {
  itemId: string;
  projectName: string;
  newPremise: string;
  relationTwist?: string;
  punchlineHint?: string;
  skillMode: 'default' | 'independent';
  skillSlug?: string;
  aspectRatio?: '16:9' | '9:16';
}) {
  return apiPost<{
    ok: boolean;
    projectName: string;
    createdFiles: string[];
    usedSkillMode: 'default' | 'independent';
    usedSkillSlug?: string;
    engine: string;
  }>('/api/reverse-lab/remix', payload);
}

export interface ReverseShotPatchView {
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

export async function apiReverseAiAssist(payload: {
  itemId: string;
  mode: 'ideas' | 'chat';
  messages?: { role: 'user' | 'assistant'; text: string }[];
  directionHint?: string;
}) {
  return apiPost<{
    ok: boolean;
    mode: 'ideas' | 'chat';
    reply: string;
    followUps: string[];
    ideas?: ReverseRemixIdeaView[];
    draftRemix?: ReverseRemixIdeaView | null;
    editScope?: string;
    updatedCreativeBrief?: Partial<ReverseCreativeBriefView> | null;
    updatedShots?: ReverseShotPatchView[] | null;
    updatedSummary?: string;
    affectedShotIds?: string[];
    chatHistory?: ReverseChatMessageView[];
    engine: string;
  }>('/api/reverse-lab/ai-assist', payload);
}

export async function apiApplyReverseShots(
  itemId: string,
  payload: {
    updatedShots: ReverseShotPatchView[];
    summary?: string;
    updatedCreativeBrief?: Partial<ReverseCreativeBriefView> | null;
    respectConfirmed?: boolean;
    allowConfirmedIds?: string[];
  },
) {
  return apiPost<{
    ok: boolean;
    item: ReverseLabItemView;
    appliedShotIds: string[];
    skippedConfirmedShotIds: string[];
  }>(`/api/reverse-lab/items/${encodeURIComponent(itemId)}/apply-shots`, payload);
}

export async function apiRestoreReverseShots(itemId: string) {
  return apiPost<{ ok: boolean; item: ReverseLabItemView }>(
    `/api/reverse-lab/items/${encodeURIComponent(itemId)}/restore-shots`,
    {},
  );
}

// ================= 局部 AI 导演 · 单镜头提示词修订 =================

export interface DirectorSkillRecordView {
  skillId: string;
  status: string;
  reason: string;
  selectionReason: string;
}

export interface DirectorBoundaryViolationView {
  code: string;
  level: 'FAIL' | 'NEEDS_REVIEW';
  field: 'static' | 'dynamic';
  category: string;
  before: string;
  after: string;
  reason: string;
  suggestion: string;
}

export interface DirectorBoundaryView {
  status: 'OK' | 'NEEDS_REVIEW' | 'FAIL';
  target: 'static' | 'dynamic';
  violations: DirectorBoundaryViolationView[];
  summary: string;
}

export interface DirectorConsistencyFindingView {
  level: 'CONFLICT' | 'POTENTIAL_CONFLICT' | 'CONSISTENT' | 'INSUFFICIENT_EVIDENCE';
  category: string;
  fields: string[];
  before: string;
  after: string;
  reason: string;
  scope: string;
  suggestion: string;
  needsHuman: boolean;
}

export interface DirectorConsistencyReportView {
  overall: 'CONFLICT' | 'POTENTIAL_CONFLICT' | 'CONSISTENT' | 'INSUFFICIENT_EVIDENCE';
  findings: DirectorConsistencyFindingView[];
  checkedFields: string[];
  summary: string;
  clean: boolean;
  suggestion?: { target: 'static' | 'dynamic'; suggestedText: string; reason: string } | null;
}

export interface DirectorProposeResultView {
  status: 'COMPLETED' | 'NEEDS_REVIEW' | 'BLOCKED' | 'FAILED';
  proposal: {
    revisedPrompt: string;
    preserved: string[];
    changeNotes: string;
    risks: string[];
    intentUnderstanding?: { changing: string[]; preserving: string[]; notTouching: string[] };
  } | null;
  invokedSkills: DirectorSkillRecordView[];
  blockedReasons: string[];
  blockedReasonText: string;
  planRationale: string;
  proposalId: string | null;
  /** 结构化意图边界：改什么 / 保留什么 / 未授权什么。 */
  intent?: {
    mustChange: string[];
    mustPreserve: string[];
    notAuthorized: string[];
    structureLocked: boolean;
    dialogueLocked: boolean;
  } | null;
  /** 后端越权校验结果：非 OK 时提案不可应用。 */
  boundary?: DirectorBoundaryView | null;
  /** 修改后跨字段一致性复核（只报告，不自动改其他字段）。 */
  crossfield?: DirectorConsistencyReportView | null;
  /** 需要用户单独确认的跨字段修正提案。 */
  crossfieldFixProposalId?: string | null;
}

export interface DirectorCheckResultView {
  status: 'COMPLETED' | 'BLOCKED' | 'FAILED';
  report: DirectorConsistencyReportView | null;
  invokedSkills: DirectorSkillRecordView[];
  blockedReasons: string[];
  blockedReasonText: string;
  planRationale: string;
  readOnly: true;
}

export async function apiDirectorCheckShotConsistency(payload: {
  itemId: string;
  shotKey: string;
  requestText: string;
  checkTarget?: 'static' | 'dynamic';
}) {
  return apiPost<{ ok: boolean } & DirectorCheckResultView>(
    `/api/reverse-lab/items/${encodeURIComponent(payload.itemId)}/director/local/check`,
    { shotKey: payload.shotKey, requestText: payload.requestText, checkTarget: payload.checkTarget ?? 'static' },
  );
}

export async function apiDirectorProposeShotRevision(payload: {
  itemId: string;
  shotKey: string;
  target: 'static' | 'dynamic';
  requestText: string;
}) {
  return apiPost<{ ok: boolean } & DirectorProposeResultView>(
    `/api/reverse-lab/items/${encodeURIComponent(payload.itemId)}/director/local/propose`,
    { shotKey: payload.shotKey, target: payload.target, requestText: payload.requestText },
  );
}

export async function apiDirectorApplyShotRevision(payload: {
  itemId: string;
  shotKey: string;
  target: 'static' | 'dynamic';
  proposalId: string;
}) {
  return apiPost<{
    ok: boolean;
    item: ReverseLabItemView;
    appliedShotIds: string[];
    skippedConfirmedShotIds: string[];
  }>(`/api/reverse-lab/items/${encodeURIComponent(payload.itemId)}/director/local/apply`, payload);
}

// ================= 爆款反推 · AI 改编导演 & 全局技能学习 API =================

export interface ReverseStoryUnderstandingView {
  premise: string;
  background: string;
  cause: string;
  development: string;
  conflict: string;
  result: string;
  characterRelationsSummary: string;
  characterMotivations: { characterId?: string; characterName: string; motivation: string }[];
  suspenseAndTwists: string;
  emotionArc: string;
  openingHookReason: string;
  endingRetentionReason: string;
  unverifiedItems: string[];
}

export interface ReverseCharacterProfileView {
  characterId: string;
  name: string;
  role: string;
  appearance: string;
  ageFeel: string;
  hairstyle: string;
  costume: string;
  bodyFeatures: string;
  personality: string;
  motivation: string;
  relationships: string;
  consistencyNotes: string;
  visualProfile: string;
  referenceImagePrompt: string;
  appearingClipIds: string[];
  unverifiedFields: string[];
}

export interface ReverseSceneProfileView {
  sceneId: string;
  name: string;
  sceneType: string;
  timeAndEnvironment: string;
  spatialLayout: string;
  characterPositions: string;
  spatialRelations: string;
  keyProps: string[];
  spatialContinuity: string;
  scenePrompt: string;
  appearingClipIds: string[];
}

export interface ReverseShotUnderstandingView {
  clipId: string;
  shotId: string;
  characterIds: string[];
  sceneId: string;
  props: string[];
  shotSize: string;
  cameraAngle: string;
  cameraMovement: string;
  characterActions: string;
  expressions: string;
  eyeline: string;
  dialogue: string;
  narration: string;
  subtitles: string;
  ambientSound: string;
  musicAndEmotion: string;
  relationToPrevNext: string;
  needsReferenceImage: boolean;
  referenceImageReason: string;
}

export interface ReverseDirectorGraphView {
  schemaVersion: 1;
  extractedAt: string;
  engine: string;
  groundedFromVersion: number;
  story: ReverseStoryUnderstandingView;
  characters: ReverseCharacterProfileView[];
  scenes: ReverseSceneProfileView[];
  shotLinks: ReverseShotUnderstandingView[];
}

export interface SelectedSkillRefView {
  zone: 'default' | 'learned';
  skillId: string;
  name: string;
  category: string;
  version?: number;
  reason: string;
  sourceItemIds?: string[];
}

export interface DirectorFieldDiffView {
  field: string;
  label: string;
  before: string;
  after: string;
}

export interface DirectorEntityDiffView {
  entityType: 'character' | 'scene' | 'brief' | 'shot';
  entityId: string;
  entityLabel: string;
  fields: DirectorFieldDiffView[];
}

export interface DirectorConstraintCheckView {
  constraint: string;
  passed: boolean;
  detail: string;
}

export interface ReverseAdaptationProposalView {
  proposalId: string;
  itemId: string;
  itemTitle: string;
  baseVersionNumber: number;
  status: 'pending' | 'applied' | 'rejected';
  createdAt: string;
  appliedAt?: string;
  appliedVersionId?: string;
  appliedVersionNumber?: number;
  rejectedAt?: string;
  userRequest: string;
  reply: string;
  engine: string;
  intentAnalysis: {
    summary: string;
    editScope: string;
    targetEntities: string[];
    requestedChanges: string[];
    preservedConstraints: string[];
    unverifiedQuestions: string[];
  };
  impactPlan: {
    affectedCharacterIds: string[];
    affectedSceneIds: string[];
    affectedClipIds: string[];
    unaffectedEntities: string[];
    impactChain: string[];
    interactionChecks: string[];
    sideEffectExplanations: string[];
  };
  diffs: DirectorEntityDiffView[];
  constraintAudit: DirectorConstraintCheckView[];
  contextAudit: {
    itemId: string;
    itemTitle: string;
    baseVersionNumber: number;
    includedStoryUnderstanding: boolean;
    includedCharacterIds: string[];
    includedSceneIds: string[];
    includedClipIds: string[];
    includedObservedFactsCount: number;
    includedChatTurns: number;
    otherItemIdsIncluded: string[];
    skillsUsed: SelectedSkillRefView[];
  };
  skillsUsed: SelectedSkillRefView[];
  followUps: string[];
}

export interface DirectorWorkspaceStateView {
  itemId: string;
  itemTitle: string;
  currentVersionNumber: number;
  directorGraph: ReverseDirectorGraphView | null;
  pendingProposals: ReverseAdaptationProposalView[];
  recentProposals: ReverseAdaptationProposalView[];
  workspaceContext: {
    itemId: string;
    updatedAt: string;
    chatHistory: {
      id: string;
      role: 'user' | 'assistant';
      text: string;
      createdAt: string;
      proposalId?: string;
      affectedShotIds?: string[];
      followUps?: string[];
    }[];
    operations: {
      operationId: string;
      itemId: string;
      type: string;
      summary: string;
      proposalId?: string;
      engine?: string;
      createdAt: string;
    }[];
  };
}

export interface LearnedSkillRecordView {
  skillId: string;
  slug: string;
  zone: 'learned';
  name: string;
  category: string;
  status: 'active' | 'disabled';
  currentVersion: number;
  summary: string;
  applicableConditions: string[];
  executionMethod: string[];
  antiPatterns: string[];
  qualityScore: number;
  usageCount: number;
  sources: { itemId: string; itemTitle: string; extractedAt: string; evidenceSummary: string }[];
  versions: { version: number; createdAt: string; changeType: string; changeNote: string; sourceItemId: string; sourceItemTitle: string }[];
  createdAt: string;
  updatedAt: string;
}

export interface SkillLearningTaskView {
  taskId: string;
  itemId: string;
  itemTitle: string;
  trigger: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  attempts: number;
  createdSkillIds: string[];
  updatedSkillIds: string[];
  skippedDuplicates: string[];
  resultSummary: string;
  engine?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface SkillLearningOverviewView {
  defaultSkillsRoot: string;
  defaultSkillsCount: number;
  defaultSkillsReadonly: true;
  learnedSkillsRoot: string;
  learnedSkillsCount: number;
  activeLearnedSkillsCount: number;
  learnedSkills: LearnedSkillRecordView[];
  recentTasks: SkillLearningTaskView[];
  taskStats: {
    pending: number;
    running: number;
    completed: number;
    failed: number;
  };
}

export async function apiGetDirectorWorkspace(itemId: string) {
  return apiGet<{ ok: boolean; workspace: DirectorWorkspaceStateView }>(
    `/api/reverse-lab/items/${encodeURIComponent(itemId)}/director/workspace`,
  );
}

export async function apiExtractDirectorGraph(itemId: string) {
  return apiPost<{ ok: boolean; item: ReverseLabItemView; directorGraph: ReverseDirectorGraphView; engine: string }>(
    `/api/reverse-lab/items/${encodeURIComponent(itemId)}/director/extract-graph`,
    { upgradeShotPrompts: true },
  );
}

export async function apiProposeDirectorAdaptation(itemId: string, userRequest: string) {
  return apiPost<{
    ok: boolean;
    item: ReverseLabItemView;
    proposal: ReverseAdaptationProposalView;
    workspaceContext: DirectorWorkspaceStateView['workspaceContext'];
    autoBuiltGraph: boolean;
  }>(`/api/reverse-lab/items/${encodeURIComponent(itemId)}/director/propose`, { userRequest });
}

export async function apiApplyDirectorProposal(itemId: string, proposalId: string) {
  return apiPost<{
    ok: boolean;
    item: ReverseLabItemView;
    proposal: ReverseAdaptationProposalView;
    appliedCharacterIds: string[];
    appliedSceneIds: string[];
    appliedShotIds: string[];
    skippedConfirmedShotIds: string[];
  }>(`/api/reverse-lab/items/${encodeURIComponent(itemId)}/director/proposals/${encodeURIComponent(proposalId)}/apply`, {});
}

export async function apiRejectDirectorProposal(itemId: string, proposalId: string) {
  return apiPost<{ ok: boolean; proposal: ReverseAdaptationProposalView }>(
    `/api/reverse-lab/items/${encodeURIComponent(itemId)}/director/proposals/${encodeURIComponent(proposalId)}/reject`,
    {},
  );
}

export async function apiClearDirectorChat(itemId: string) {
  return apiPost<{ ok: boolean; workspaceContext: DirectorWorkspaceStateView['workspaceContext'] }>(
    `/api/reverse-lab/items/${encodeURIComponent(itemId)}/director/chat/clear`,
    {},
  );
}

export async function apiGetSkillLearningOverview() {
  return apiGet<{ ok: boolean; overview: SkillLearningOverviewView }>('/api/reverse-lab/skill-learning/overview');
}

export async function apiTriggerSkillLearning(itemId: string, opts?: { force?: boolean; awaitCompletion?: boolean }) {
  return apiPost<{ ok: boolean; task: SkillLearningTaskView; deduplicated: boolean }>(
    `/api/reverse-lab/skill-learning/learn/${encodeURIComponent(itemId)}`,
    opts || {},
  );
}

export async function apiRetrySkillLearningTask(taskId: string) {
  return apiPost<{ ok: boolean; task: SkillLearningTaskView }>(
    `/api/reverse-lab/skill-learning/tasks/${encodeURIComponent(taskId)}/retry`,
    {},
  );
}

export async function apiSetLearnedSkillStatus(skillId: string, status: 'active' | 'disabled') {
  const res = await fetch(`/api/reverse-lab/skill-learning/learned/${encodeURIComponent(skillId)}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || '更新学习技能状态失败');
  }
  return res.json() as Promise<{ ok: boolean; skill: LearnedSkillRecordView }>;
}

export async function apiRollbackLearnedSkill(skillId: string, targetVersion: number) {
  return apiPost<{ ok: boolean; skill: LearnedSkillRecordView }>(
    `/api/reverse-lab/skill-learning/learned/${encodeURIComponent(skillId)}/rollback`,
    { targetVersion },
  );
}

// ================= 双层 AI 导演 & 镜头一键生成 API =================

export type LocalPromptTargetView = 'video' | 'image';

export interface LocalPromptEditDraftView {
  draftId: string;
  itemId: string;
  clipId: string;
  target: LocalPromptTargetView;
  instruction: string;
  beforePrompt: string;
  afterPrompt: string;
  changeSummary: string;
  preservedSummary: string;
  baseHash: string;
  engine: string;
  status: 'pending' | 'applied' | 'rejected';
  createdAt: string;
  updatedAt: string;
}

export type ReviewIssueSeverityView = 'yellow' | 'orange' | 'red';
export type ReviewIssueStatusView = 'open' | 'resolved' | 'ignored';
export type ReviewIssueConfidenceView = 'high' | 'medium' | 'low';

export interface GlobalReviewIssueView {
  issueId: string;
  clipId: string;
  promptTarget: 'video' | 'image' | 'both';
  severity: ReviewIssueSeverityView;
  dimension: string;
  locationLabel: string;
  description: string;
  evidence: string;
  impact: string;
  suggestion: string;
  confidence: ReviewIssueConfidenceView;
  confidenceScore: number;
  status: ReviewIssueStatusView;
  shotPromptHashAtReview: string;
  isStale?: boolean;
  updatedAt: string;
}

export interface GlobalDirectorReviewReportView {
  reviewId: string;
  itemId: string;
  reviewedVersionNumber: number;
  reviewedAt: string;
  engine: string;
  overallAssessment: string;
  topSuggestions: string[];
  focusClipIds: string[];
  intentAwareness: {
    explicitUserChanges: string[];
    explicitUserPreservations: string[];
    unspecifiedContextNotes: string[];
  };
  workPromptHashAtReview: string;
  issues: GlobalReviewIssueView[];
  isStale?: boolean;
  staleClipIds?: string[];
  staleReason?: string;
}

export interface SimilarWorkReferenceEntryView {
  sourceUrl: string;
  platform: string;
  platformLabel: string;
  title: string | null;
  author: string | null;
  description: string | null;
  coverUrl: string | null;
  videoUrlAvailable: boolean;
  parseStatus: string;
  parserEngine: string;
  analysisBasis: 'real_parsed_media' | 'metadata_only' | 'unavailable';
  missingDataNotes: string[];
  structuralBreakdown?: {
    openingHook: string;
    climaxAndTwist: string;
    characterRelations: string;
    endingDesign: string;
  };
  contrastWithCurrentWork?: string;
  referenceTakeaways?: string[];
}

export interface SimilarWorksResearchReportView {
  researchId: string;
  itemId: string;
  createdAt: string;
  engine: string;
  profile: {
    genre: string;
    storyType: string;
    coreConflict: string;
    targetAudience: string;
    emotionalHooks: string[];
    searchKeywords: string[];
  };
  autoDiscovery: {
    attempted: boolean;
    method: string;
    status: 'succeeded' | 'partial' | 'blocked';
    discoveredCount: number;
    blockedReason?: string;
    note: string;
  };
  references: SimilarWorkReferenceEntryView[];
  overallComparisonSummary: string;
  actionableSuggestionsForCurrentWork: string[];
  isolationNotice: string;
}

export interface SingleShotMediaStateView {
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
  latestImageErrorCategory?: string;
  hasVerifiedVideo: boolean;
  videoRel?: string;
  videoPreviewFrameRel?: string;
  videoRunId?: string;
  videoCreatedAt?: string;
  latestVideoStatus?: 'verified' | 'blocked' | 'failed';
  latestVideoError?: string;
  latestVideoErrorCategory?: string;
  busyStage: 'image' | 'video' | null;
}

export async function apiListLocalPromptDrafts(itemId: string) {
  return apiGet<{ ok: boolean; drafts: LocalPromptEditDraftView[] }>(
    `/api/reverse-lab/items/${encodeURIComponent(itemId)}/local-prompts/drafts`,
  );
}

export async function apiProposeLocalPrompt(
  itemId: string,
  payload: { clipId: string; target: LocalPromptTargetView; instruction: string },
) {
  return apiPost<{ ok: boolean; draft: LocalPromptEditDraftView }>(
    `/api/reverse-lab/items/${encodeURIComponent(itemId)}/local-prompts/propose`,
    payload,
  );
}

export async function apiApplyLocalPromptDraft(
  itemId: string,
  draftId: string,
  opts?: { allowLockedOverride?: boolean },
) {
  return apiPost<{
    ok: boolean;
    item: ReverseLabItemView;
    draft: LocalPromptEditDraftView;
    appliedField: LocalPromptTargetView;
    clipId: string;
  }>(
    `/api/reverse-lab/items/${encodeURIComponent(itemId)}/local-prompts/drafts/${encodeURIComponent(draftId)}/apply`,
    opts || {},
  );
}

export async function apiRejectLocalPromptDraft(itemId: string, draftId: string) {
  return apiPost<{ ok: boolean; draft: LocalPromptEditDraftView }>(
    `/api/reverse-lab/items/${encodeURIComponent(itemId)}/local-prompts/drafts/${encodeURIComponent(draftId)}/reject`,
    {},
  );
}

export async function apiGetGlobalReview(itemId: string) {
  return apiGet<{ ok: boolean; review: GlobalDirectorReviewReportView | null }>(
    `/api/reverse-lab/items/${encodeURIComponent(itemId)}/global-review`,
  );
}

export async function apiRunGlobalReview(itemId: string) {
  return apiPost<{ ok: boolean; review: GlobalDirectorReviewReportView }>(
    `/api/reverse-lab/items/${encodeURIComponent(itemId)}/global-review/run`,
    {},
  );
}

export async function apiUpdateGlobalReviewIssue(
  itemId: string,
  issueId: string,
  status: ReviewIssueStatusView,
) {
  const res = await fetch(
    `/api/reverse-lab/items/${encodeURIComponent(itemId)}/global-review/issues/${encodeURIComponent(issueId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    },
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || '更新审片问题状态失败');
  }
  return res.json() as Promise<{ ok: boolean; review: GlobalDirectorReviewReportView }>;
}

export async function apiGetSimilarWorksResearch(itemId: string) {
  return apiGet<{ ok: boolean; research: SimilarWorksResearchReportView | null }>(
    `/api/reverse-lab/items/${encodeURIComponent(itemId)}/similar-works`,
  );
}

export async function apiRunSimilarWorksResearch(
  itemId: string,
  payload?: { referenceUrls?: string[]; skipAutoDiscovery?: boolean },
) {
  return apiPost<{ ok: boolean; research: SimilarWorksResearchReportView }>(
    `/api/reverse-lab/items/${encodeURIComponent(itemId)}/similar-works/research`,
    payload || {},
  );
}

export async function apiGetShotMediaStates(itemId: string) {
  return apiGet<{ ok: boolean; states: Record<string, SingleShotMediaStateView> }>(
    `/api/reverse-lab/items/${encodeURIComponent(itemId)}/shot-media-states`,
  );
}

export async function apiGenerateSingleShotImage(itemId: string, clipId: string) {
  return apiPost<{
    ok: boolean;
    item: ReverseLabItemView;
    shotResult: { status: string; error?: string; errorCategory?: string; imageRel?: string } | null;
    mediaStates: Record<string, SingleShotMediaStateView>;
  }>(`/api/reverse-lab/items/${encodeURIComponent(itemId)}/shots/${encodeURIComponent(clipId)}/generate-image`, {});
}

export async function apiGenerateSingleShotVideo(
  itemId: string,
  clipId: string,
  opts?: { resolution?: '360p' | '720p' | '1080p'; allowStaleReference?: boolean },
) {
  return apiPost<{
    ok: boolean;
    item: ReverseLabItemView;
    shotResult: { status: string; error?: string; errorCategory?: string; videoRel?: string; stage?: string } | null;
    mediaStates: Record<string, SingleShotMediaStateView>;
  }>(
    `/api/reverse-lab/items/${encodeURIComponent(itemId)}/shots/${encodeURIComponent(clipId)}/generate-video`,
    opts || {},
  );
}

// ================= AI 引导式导演台（阶段 A/D）API =================

export type GuidedStageId = 'idea' | 'story' | 'script' | 'character' | 'shooting';

export interface GuidedStoryDirectionView {
  id: string;
  title: string;
  toneTag: string;
  core: string;
  protagonist: string;
  conflict: string;
  highlights: string;
  endingHook: string;
}

export interface GuidedChatMessageView {
  role: 'user' | 'assistant';
  text: string;
  stage: GuidedStageId;
  at: string;
}

export interface GuidedScriptVersionMetaView {
  rel: string;
  version: string;
  reason: string;
  at: string;
  bytes: number;
  lintPassed: boolean;
  lintIssueCount: number;
}

export type GuidedScriptConfirmStatus = 'writing' | 'pending_confirm' | 'confirmed' | 'needs_reconfirm';

export interface GuidedScriptConfirmationView {
  status: GuidedScriptConfirmStatus;
  confirmedScriptRel: string | null;
  confirmedVersion: string | null;
  confirmedAt: string | null;
}

export interface GuidedCharacterItemView {
  id: string;
  name: string;
  role: string;
  appearance: string;
  costume: string;
  personality: string;
  designRequirements: string;
  imagePrompt: string;
}

export interface GuidedCharacterRelationView {
  from: string;
  to: string;
  relation: string;
}

export interface GuidedSceneItemView {
  id: string;
  name: string;
  timeAndPlace: string;
  atmosphere: string;
  designRequirements: string;
  imagePrompt: string;
}

export interface GuidedPropItemView {
  id: string;
  name: string;
  usage: string;
  designRequirements: string;
}

export interface GuidedAssetExtractionView {
  sourceScriptRel: string;
  sourceScriptVersion: string;
  sourceScriptSha256: string;
  extractedAt: string;
  characters: GuidedCharacterItemView[];
  relations: GuidedCharacterRelationView[];
  scenes: GuidedSceneItemView[];
  props: GuidedPropItemView[];
}

export interface GuidedMediaFileView {
  rel: string;
  name: string;
  mtime: number;
  bytes: number;
}

export interface GuidedSkeletonVersionMetaView {
  rel: string;
  version: string;
  storyId: string;
  storyTitle: string;
  at: string;
  bytes: number;
}

export interface GuidedDiscoveredAssetGroupView {
  id: string;
  name: string;
  assetType: 'character' | 'scene' | 'prop';
  images: GuidedMediaFileView[];
  adoptedRel: string | null;
  starGroupKey: string;
}

export interface GuidedDiscoveredAssetsView {
  characters: GuidedDiscoveredAssetGroupView[];
  scenes: GuidedDiscoveredAssetGroupView[];
  props: GuidedDiscoveredAssetGroupView[];
  unassigned: (GuidedMediaFileView & { folderType: 'character' | 'scene' | 'prop' })[];
}

export interface GuidedStarAdoptionView {
  rel: string;
  adoptedAt: string;
  stepId: string;
}

export interface GuidedSessionStateView {
  version: 1;
  projectName: string;
  requestId: string;
  idea: string;
  aspectRatio: '9:16' | '16:9';
  currentStage: GuidedStageId;
  stageStatus: Record<GuidedStageId, 'not_started' | 'in_progress' | 'done' | 'planned'>;
  storyDirections: GuidedStoryDirectionView[];
  preferredStoryId?: string | null;
  confirmedStoryId?: string | null;
  selectedStoryId: string | null;
  storyConfirmRequestId?: string;
  pitchRel: string;
  skeletonRel: string;
  skeletonHistory?: GuidedSkeletonVersionMetaView[];
  scriptRel: string;
  scriptHistory: GuidedScriptVersionMetaView[];
  scriptConfirmation?: GuidedScriptConfirmationView;
  extractedAssets?: GuidedAssetExtractionView | null;
  messages: GuidedChatMessageView[];
  updatedAt: string;
}

export interface GuidedLintIssueView {
  code: string;
  loc: string;
  excerpt?: string;
  problem: string;
  fix: string;
}

export interface GuidedLintReportView {
  step: string;
  passed: boolean;
  issues: GuidedLintIssueView[];
}

export interface GuidedStateResponse {
  ok: boolean;
  exists: boolean;
  projectName: string;
  guided: GuidedSessionStateView | null;
  artifacts: {
    pitchContent: string;
    skeletonContent: string;
    scriptContent: string;
    currentScriptVersion: string;
    currentScriptSha256: string;
    scriptLint: GuidedLintReportView | null;
    assetSyncStatus: 'none' | 'synced' | 'stale';
    characterImageCount: number;
    sceneImageCount: number;
    storyboardFileCount: number;
    stars: Record<string, GuidedStarAdoptionView>;
    discoveredAssets: GuidedDiscoveredAssetsView;
    assetImages: {
      characters: GuidedMediaFileView[];
      scenes: GuidedMediaFileView[];
      props: GuidedMediaFileView[];
    };
    shootingAssets: {
      storyboardFiles: string[];
      storyboardRel: string;
      storyboardMtime: number;
      storyboardTableRaw: string;
      keyframeImages: GuidedMediaFileView[];
      videoClips: GuidedMediaFileView[];
      finalClips: GuidedMediaFileView[];
    };
  };
}

export class GuidedApiError extends Error {
  readonly status: number;
  readonly blockedByLint: boolean;
  readonly lint?: GuidedLintReportView;

  constructor(message: string, status: number, blockedByLint = false, lint?: GuidedLintReportView) {
    super(message);
    this.name = 'GuidedApiError';
    this.status = status;
    this.blockedByLint = blockedByLint;
    this.lint = lint;
  }
}

async function guidedPost<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new GuidedApiError(
      data?.error || `请求失败（HTTP ${res.status}）`,
      res.status,
      Boolean(data?.blockedByLint),
      data?.lint,
    );
  }
  return data as T;
}

export async function apiGetGuidedState(project: string): Promise<GuidedStateResponse> {
  return apiGet<GuidedStateResponse>(`/api/guided/state?project=${encodeURIComponent(project)}`);
}

export async function apiGuidedIdea(payload: {
  idea: string;
  projectName?: string;
  requestId?: string;
  aspectRatio?: '9:16' | '16:9';
  messages?: { role: 'user' | 'assistant'; text: string }[];
}) {
  return guidedPost<{
    ok: boolean;
    status: 'need_clarification' | 'stories_ready';
    idempotentHit: boolean;
    reply: string;
    clarifyQuestions?: string[];
    projectName?: string;
    guided?: GuidedSessionStateView;
    pitchLint?: GuidedLintReportView;
    engine: string;
  }>('/api/guided/idea', payload);
}

export async function apiGuidedPreferStory(payload: { project: string; storyId: string | null }) {
  return guidedPost<{
    ok: boolean;
    projectName: string;
    preferredStoryId: string | null;
    guided: GuidedSessionStateView;
  }>('/api/guided/prefer-story', payload);
}

export async function apiGuidedRefineStories(payload: {
  project: string;
  feedback: string;
  preferredStoryId?: string | null;
}) {
  return guidedPost<{
    ok: boolean;
    projectName: string;
    storyDirections: GuidedStoryDirectionView[];
    guided: GuidedSessionStateView;
    reply: string;
    engine: string;
  }>('/api/guided/refine-stories', payload);
}

export async function apiGuidedSelectStory(payload: {
  project: string;
  storyId: string;
  customFeedback?: string;
  requestId?: string;
}) {
  return guidedPost<{
    ok: boolean;
    idempotentHit?: boolean;
    projectName: string;
    selectedStory: GuidedStoryDirectionView;
    scriptContent: string;
    scriptLint: GuidedLintReportView;
    autoRepaired: boolean;
    guided: GuidedSessionStateView;
    reply: string;
    engine: string;
  }>('/api/guided/select-story', payload);
}

export async function apiGuidedReviseScript(payload: { project: string; instruction: string }) {
  return guidedPost<{
    ok: boolean;
    projectName: string;
    previousRel: string;
    newRel: string;
    version: string;
    previousContent: string;
    newContent: string;
    scriptLint: GuidedLintReportView;
    autoRepaired: boolean;
    guided: GuidedSessionStateView;
    reply: string;
    engine: string;
  }>('/api/guided/revise-script', payload);
}

export async function apiGuidedConfirmScript(payload: { project: string; confirmText?: string }) {
  return guidedPost<{
    ok: boolean;
    projectName: string;
    confirmedScriptRel: string;
    confirmedVersion: string;
    guided: GuidedSessionStateView;
    reply: string;
  }>('/api/guided/confirm-script', payload);
}

export async function apiGuidedExtractAssets(payload: { project: string }) {
  return guidedPost<{
    ok: boolean;
    projectName: string;
    extractedAssets: GuidedAssetExtractionView;
    guided: GuidedSessionStateView;
    engine: string;
  }>('/api/guided/extract-assets', payload);
}

export async function apiGuidedGenerateAssetImage(payload: {
  project: string;
  assetType: 'character' | 'scene' | 'prop';
  assetId: string;
  assetName: string;
  prompt: string;
  aspectRatio?: '9:16' | '16:9';
}) {
  return guidedPost<{
    ok: boolean;
    projectName: string;
    assetType: 'character' | 'scene' | 'prop';
    assetId: string;
    rel: string;
    bytes: number;
    sha256: string;
    engine: string;
    sourceScriptVersion: string;
  }>('/api/guided/generate-asset-image', payload);
}

// ================= 统一持久化资产生成任务队列 API（AI 导演台 & 专业工作台共享） =================

export type AssetTaskType = 'character' | 'scene' | 'prop' | 'storyboard';
export type AssetTaskStatus =
  | 'pending'
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export interface AssetGenerationTaskView {
  taskId: string;
  projectName: string;
  assetId: string;
  assetType: AssetTaskType;
  assetName: string;
  prompt: string;
  aspectRatio: '9:16' | '16:9';
  sourceScriptVersion: string;
  status: AssetTaskStatus;
  progress: number;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  resultPath?: string;
  resultBytes?: number;
  resultSha256?: string;
  engine?: string;
  error?: string;
}

export interface AssetTaskSummaryView {
  total: number;
  pending: number;
  queued: number;
  running: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  interrupted: number;
  activeCount: number;
  concurrency: number;
}

export async function apiListAssetTasks(project: string) {
  return apiGet<{
    ok: boolean;
    projectName: string;
    tasks: AssetGenerationTaskView[];
    summary: AssetTaskSummaryView;
  }>(`/api/projects/${encodeURIComponent(project)}/asset-tasks`);
}

export async function apiEnqueueAssetTasks(
  project: string,
  items: {
    assetId: string;
    assetType: AssetTaskType;
    assetName: string;
    prompt: string;
    aspectRatio?: '9:16' | '16:9';
  }[],
) {
  return guidedPost<{
    ok: boolean;
    projectName: string;
    created: AssetGenerationTaskView[];
    skippedDuplicates: { assetId: string; assetType: AssetTaskType; existingTaskId: string }[];
    tasks: AssetGenerationTaskView[];
    summary: AssetTaskSummaryView;
  }>(`/api/projects/${encodeURIComponent(project)}/asset-tasks/enqueue`, { items });
}

export async function apiCancelAssetTask(project: string, taskId: string) {
  return guidedPost<{
    ok: boolean;
    task: AssetGenerationTaskView;
    tasks: AssetGenerationTaskView[];
    summary: AssetTaskSummaryView;
  }>(`/api/projects/${encodeURIComponent(project)}/asset-tasks/${encodeURIComponent(taskId)}/cancel`, {});
}

export async function apiRetryAssetTasks(
  project: string,
  opts: { taskId?: string; assetType?: AssetTaskType } = {},
) {
  return guidedPost<{
    ok: boolean;
    projectName: string;
    retried: AssetGenerationTaskView[];
    tasks: AssetGenerationTaskView[];
    summary: AssetTaskSummaryView;
  }>(`/api/projects/${encodeURIComponent(project)}/asset-tasks/retry`, opts);
}

/** P1-2：复用专业工作台统一的资产定稿星标接口（持久化到 .pipeline/state.json 的 stars，双模式共享并标记下游待复审） */
export async function apiAdoptAssetVersion(
  project: string,
  payload: { groupKey: string; rel: string; stepId?: string },
) {
  return guidedPost<{
    ok: boolean;
    stars: Record<string, GuidedStarAdoptionView>;
  }>(`/api/projects/${encodeURIComponent(project)}/star`, {
    groupKey: payload.groupKey,
    rel: payload.rel,
    stepId: payload.stepId || 'S4',
  });
}

// ================= 第二批核心生产链路 API（P1-1 ~ P1-5） =================

export interface ShotImageVersionView {
  rel: string;
  version: string;
  generatedAt: string;
  sourceShotTextHash: string;
  sourceAssetStarsHash: string;
  prompt: string;
  engine?: string;
}

export interface ShotVideoVersionView {
  rel: string;
  boundAt: string;
  sourceType: 'generated' | 'bound_existing' | 'imported';
  sourceShotTextHash: string;
  sourceImageRel: string | null;
  note?: string;
}

export interface ShotReferenceAssetView {
  assetId: string;
  assetType: 'character' | 'scene' | 'prop';
  assetName: string;
  rel: string;
  starGroupKey: string;
}

export interface ShotProductionRecordView {
  projectId: string;
  episodeId: string;
  shotId: string;
  order: number;
  sceneName: string;
  sceneId: string;
  characters: string[];
  props: string[];
  scriptSegment: string;
  shotScale: string;
  cameraMove: string;
  durationSec: number;
  visual: string;
  action: string;
  dialogue: string;
  ambientSound: string;
  mood: string;
  shotTextHash: string;
  storyboardImagePaths: ShotImageVersionView[];
  activeStoryboardImageRel: string | null;
  adoptedReferenceAssets: ShotReferenceAssetView[];
  videoPaths: ShotVideoVersionView[];
  activeVideoRel: string | null;
  promptPackVersion: string | null;
  generationStatus: {
    text: 'done' | 'missing';
    image: 'not_started' | 'queued' | 'running' | 'done' | 'stale' | 'failed';
    video: 'not_started' | 'done' | 'stale' | 'failed';
  };
  reviewStatus: 'draft' | 'needs_review' | 'approved';
  staleReasons: string[];
  includedInFinalCut: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PromptPackShotItemView {
  episodeId: string;
  shotId: string;
  order: number;
  sceneName: string;
  visualDescription: string;
  characterLocks: { assetId: string; name: string; lockText: string; refRel: string }[];
  sceneLock: { assetId: string; name: string; lockText: string; refRel: string } | null;
  propLocks: { assetId: string; name: string; lockText: string; refRel: string }[];
  referenceImagesOrdered: { index: number; assetId: string; assetType: string; name: string; rel: string; role: string }[];
  actionAndPerformance: string;
  cameraAndComposition: string;
  dialogueAndVoice: string;
  ambientAndSfx: string;
  platformParams: {
    aspectRatio: '9:16' | '16:9';
    durationSec: number;
    fps: number;
    resolution: string;
  };
  continuityConstraints: string;
  negativePrompt: string;
  imagePromptText: string;
  videoPromptText: string;
  sourceScriptVersion: string;
  sourceStoryboardVersion: string;
  stale: boolean;
  staleReasons: string[];
  editedByUser?: boolean;
  updatedAt: string;
}

export interface PromptPackRecordView {
  version: string;
  projectId: string;
  episodeId: string;
  sourceScriptRel: string;
  sourceScriptVersion: string;
  sourceStoryboardRel: string;
  sourceStoryboardVersion: string;
  generatedAt: string;
  updatedAt: string;
  exportMdRel?: string;
  exportJsonRel?: string;
  shots: PromptPackShotItemView[];
}

export interface FinalCutExportMetaView {
  rel: string;
  exportedAt: string;
  bytes: number;
  durationSec: number;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string;
  clipCount: number;
  shotIds: string[];
  decodedVerified: boolean;
}

export interface ShotProductionStoreView {
  version: 1;
  projectId: string;
  episodeId: string;
  sourceScriptRel: string;
  sourceScriptVersion: string;
  sourceScriptSha256: string;
  storyboardRel: string;
  storyboardVersion: string;
  storyboardConfirmed: boolean;
  storyboardHistory: {
    rel: string;
    version: string;
    reason: string;
    sourceScriptVersion: string;
    at: string;
    shotCount: number;
    confirmed?: boolean;
  }[];
  shots: ShotProductionRecordView[];
  promptPack: PromptPackRecordView | null;
  finalCut: {
    orderedShotIds: string[];
    excludedShotIds: string[];
    lastExport: FinalCutExportMetaView | null;
    exportHistory: FinalCutExportMetaView[];
  };
  updatedAt: string;
}

export interface ShotProductionResponse {
  ok: boolean;
  projectName: string;
  scriptChangedSinceStoryboard: boolean;
  store: ShotProductionStoreView;
  unassignedVideos: { rel: string; name: string; bytes: number; mtime: number }[];
  ffmpeg: { available: boolean; ffmpegVersion?: string; ffprobeVersion?: string; hint?: string };
}

export async function apiGetShotProduction(project: string) {
  return apiGet<ShotProductionResponse>(`/api/projects/${encodeURIComponent(project)}/shot-production`);
}

export async function apiGenerateStoryboard(project: string, opts: { confirmNewVersion?: boolean } = {}) {
  return guidedPost<{
    ok: boolean;
    projectName: string;
    storyboardRel: string;
    storyboardVersion: string;
    shotCount: number;
    store: ShotProductionStoreView;
    engine: string;
  }>(`/api/projects/${encodeURIComponent(project)}/storyboard/generate`, opts);
}

export async function apiConfirmStoryboard(project: string) {
  return guidedPost<{ ok: boolean; store: ShotProductionStoreView }>(
    `/api/projects/${encodeURIComponent(project)}/storyboard/confirm`,
    {},
  );
}

export async function apiUpdateShotText(
  project: string,
  shotId: string,
  patch: Partial<Pick<ShotProductionRecordView, 'visual' | 'action' | 'dialogue' | 'shotScale' | 'cameraMove' | 'durationSec' | 'ambientSound' | 'includedInFinalCut'>>,
) {
  return guidedPost<{ ok: boolean; store: ShotProductionStoreView; updatedShot: ShotProductionRecordView }>(
    `/api/projects/${encodeURIComponent(project)}/shots/${encodeURIComponent(shotId)}/update`,
    patch,
  );
}

export async function apiBindVideoToShot(project: string, shotId: string, videoRel: string) {
  return guidedPost<{ ok: boolean; store: ShotProductionStoreView; shot: ShotProductionRecordView }>(
    `/api/projects/${encodeURIComponent(project)}/shots/${encodeURIComponent(shotId)}/bind-video`,
    { videoRel },
  );
}

export async function apiBatchStoryboardImages(
  project: string,
  opts: { shotIds?: string[]; forceRegenerate?: boolean } = {},
) {
  return guidedPost<{
    ok: boolean;
    created: AssetGenerationTaskView[];
    skippedDuplicates: { assetId: string; assetType: AssetTaskType; existingTaskId: string }[];
    tasks: AssetGenerationTaskView[];
    summary: AssetTaskSummaryView;
  }>(`/api/projects/${encodeURIComponent(project)}/storyboard/batch-images`, opts);
}

export async function apiGeneratePromptPack(project: string) {
  return guidedPost<{
    ok: boolean;
    projectName: string;
    promptPack: PromptPackRecordView;
    exportMdRel: string;
    exportJsonRel: string;
  }>(`/api/projects/${encodeURIComponent(project)}/prompt-pack/generate`, {});
}

export async function apiUpdatePromptPackShot(
  project: string,
  shotId: string,
  patch: { imagePromptText?: string; videoPromptText?: string; negativePrompt?: string },
) {
  return guidedPost<{ ok: boolean; promptPack: PromptPackRecordView }>(
    `/api/projects/${encodeURIComponent(project)}/prompt-pack/shots/${encodeURIComponent(shotId)}`,
    patch,
  );
}

export async function apiSaveFinalCutOrder(
  project: string,
  payload: { orderedShotIds: string[]; excludedShotIds: string[] },
) {
  return guidedPost<{ ok: boolean; store: ShotProductionStoreView }>(
    `/api/projects/${encodeURIComponent(project)}/final-cut/order`,
    payload,
  );
}

export async function apiExportFinalCutMp4(project: string) {
  return guidedPost<{
    ok: boolean;
    projectName: string;
    exportMeta: FinalCutExportMetaView;
    store: ShotProductionStoreView;
  }>(`/api/projects/${encodeURIComponent(project)}/final-cut/export-mp4`, {});
}

// ==================== 爆款反推持久化状态、完整性对账与完整 ZIP 备份恢复 ====================

export interface ReverseStorageStatusView {
  checkedAt: string;
  requestedMode: 'auto' | 'local' | 'cloud';
  activeAdapter: 'local_fs';
  resolvedRootDir: string;
  usedEnvOverride: boolean;
  envVarName: 'REVERSE_LAB_DATA_DIR' | 'DRAMA_ROOT' | 'DEFAULT_SANDBOX';
  isCloudRun: boolean;
  cloudRunService?: string;
  cloudRunRevision?: string;
  mountFsType: string;
  mountPoint: string;
  isEphemeralFs: boolean;
  durability: 'host_persistent' | 'ephemeral_overlay_unsafe' | 'cloud_unconfigured_blocked';
  cloudPersistenceReady: boolean;
  firestoreConfigured: boolean;
  gcsConfigured: boolean;
  overallPersistenceStatus: 'LOCAL_PERSISTENT' | 'BLOCKED';
  coldStartSafe: boolean;
  warningLevel: 'none' | 'critical';
  warningMessage: string;
  recommendedAction: string;
}

export interface ReverseStorageIntegrityReportView {
  checkedAt: string;
  storageStatus: ReverseStorageStatusView;
  totalItems: number;
  passedItems: number;
  warnItems: number;
  failedItems: number;
  totalErrors: number;
  totalWarnings: number;
  overallStatus: 'pass' | 'warn' | 'fail';
  items: Array<{
    itemId: string;
    title: string;
    versionCount: number;
    snapshotFilesOnDisk: number;
    hasV1Baseline: boolean;
    shotCount: number;
    referencedMediaCount: number;
    verifiedMediaCount: number;
    diskFileCount: number;
    diskTotalBytes: number;
    status: 'pass' | 'warn' | 'fail';
    issues: Array<{
      itemId: string;
      severity: 'error' | 'warn';
      code: string;
      relPath?: string;
      detail: string;
    }>;
  }>;
}

export interface ReverseRestoreResultView {
  restoredAt: string;
  conflictPolicy: 'reject' | 'rename_copy';
  totalRestoredItems: number;
  totalVerifiedFiles: number;
  allHashesVerified: boolean;
  items: Array<{
    sourceItemId: string;
    restoredItemId: string;
    renamed: boolean;
    title: string;
    versionCount: number;
    shotCount: number;
    verifiedFileCount: number;
    allHashesVerified: boolean;
  }>;
}

export async function apiGetReverseStorageStatus(): Promise<{ ok: boolean; status: ReverseStorageStatusView }> {
  const res = await fetch('/api/reverse-lab/storage/status');
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '检查反推存储状态失败');
  return data;
}

export async function apiGetReverseStorageIntegrity(): Promise<{
  ok: boolean;
  report: ReverseStorageIntegrityReportView;
}> {
  const res = await fetch('/api/reverse-lab/storage/integrity');
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '执行完整性自检失败');
  return data;
}

export function getReverseBackupExportUrl(itemId?: string): string {
  return itemId
    ? `/api/reverse-lab/backup/export?itemId=${encodeURIComponent(itemId)}`
    : '/api/reverse-lab/backup/export';
}

export async function apiRestoreReverseBackupZip(
  file: File,
  conflictPolicy: 'reject' | 'rename_copy' = 'reject',
): Promise<{ ok: boolean; result: ReverseRestoreResultView }> {
  const form = new FormData();
  form.append('backup', file);
  form.append('conflictPolicy', conflictPolicy);
  const res = await fetch('/api/reverse-lab/backup/restore', {
    method: 'POST',
    body: form,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || '备份校验恢复失败');
  }
  return data;
}


// ---- L2 剧情段落层（阶段 2，独立查看，不接入生成流程） ----

export interface L2ShotView {
  shotId: string;
  startTime: number;
  endTime: number;
  duration: number;
  transitionType: string;
  detectionConfidence: number;
  reviewStatus: string;
}

export interface L2LatestSummary {
  analysisId: string;
  version: number;
  createdAt: string;
  segmentCount: number;
  relationCount: number;
  stale: boolean;
  overallStorySummary: string;
}

export interface L2VideoSummary {
  sourceVideoId: string;
  duration: number;
  shotCount: number;
  latest: L2LatestSummary | null;
}

export interface L2IndexEntryView {
  analysisId: string;
  sourceVideoId: string;
  version: number;
  createdAt: string;
  segmentCount: number;
  relationCount: number;
  overallStorySummary: string;
  l1Fingerprint: string;
  stale: boolean;
}

export interface L2SegmentEvidenceView {
  shotIds: string[];
  timeRanges: { start: number; end: number }[];
  notes: string[];
}

export interface L2SegmentView {
  segmentId: string;
  sourceVideoId: string;
  title: string;
  summary: string;
  startTime: number;
  endTime: number;
  duration: number;
  relatedShotIds: string[];
  mainCharacters: string[];
  locations: string[];
  keyActions: string[];
  dialogueSummary: string;
  emotionalState: string;
  dramaticFunction: string;
  entryCondition: string;
  exitCondition: string;
  transitionToNext: string;
  evidence: L2SegmentEvidenceView;
  confidence: number;
  reviewStatus: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface L2RelationView {
  relationId: string;
  sourceSegmentId: string;
  targetSegmentId: string;
  relationType: string;
  explanation: string;
  evidence: string[];
  confidence: number;
}

export interface L2RecordView {
  analysisId: string;
  sourceVideoId: string;
  l1Fingerprint: string;
  l1SnapshotVersion: string;
  segments: L2SegmentView[];
  relations: L2RelationView[];
  overallStorySummary: string;
  unresolvedQuestions: string[];
  warnings: string[];
  modelInfo: { engine: string; model?: string; provider?: string };
  createdAt: string;
  version: number;
  stale?: boolean;
}

export async function apiGetL2Videos(): Promise<{ ok: boolean; videos: L2VideoSummary[] }> {
  return apiGet('/api/l2/videos');
}

export async function apiGetL1Shots(sourceVideoId: string): Promise<{ ok: boolean; l1: { sourceVideoId: string; probe: { fps: number; frameCount: number; duration: number }; shots: L2ShotView[] } }> {
  return apiGet(`/api/l2/l1/${encodeURIComponent(sourceVideoId)}`);
}

export async function apiGetL2Analyses(sourceVideoId: string): Promise<{ ok: boolean; entries: L2IndexEntryView[] }> {
  return apiGet(`/api/l2/analyses/${encodeURIComponent(sourceVideoId)}`);
}

export async function apiGetL2Analysis(sourceVideoId: string, analysisId: string): Promise<{ ok: boolean; record: L2RecordView }> {
  return apiGet(`/api/l2/analyses/${encodeURIComponent(sourceVideoId)}/${encodeURIComponent(analysisId)}`);
}

export async function apiPostL2Analysis(sourceVideoId: string): Promise<{ ok: boolean; record: L2RecordView }> {
  return apiPost(`/api/l2/analyses/${encodeURIComponent(sourceVideoId)}`, {});
}
