/**
 * AI 导演统一能力出口（阶段 A–D）。
 * 业务入口只通过本模块使用导演核心，不直接拼装 Markdown 技能文本。
 */

export { SkillRegistry, buildRegistry, registerExecutableSkill } from './skill-registry.ts';
export { invokeSkill, succeedResult } from './skill-runtime.ts';
export { DirectorAuditStore, loadAuditTask, recoverPendingTasks, type AuditTaskFile } from './skill-audit.ts';
export { runDirectorTask, planTask, sortPlanSteps, MAX_REPLAN_COUNT, MAX_STEP_RETRIES } from './dispatcher.ts';
export { planGoal, resolveGoalCapabilities, evaluateManifestEligibility, createKernelReplanner } from './kernel-planner.ts';
export {
  DirectorKernel,
  executeGoal,
  buildWorkContext,
  resolveContextIdentity,
  getConfirmationLedger,
  adaptProjectFacts,
  adaptReverseFacts,
  runTask,
  capabilities,
} from './kernel.ts';
export {
  ProjectIdentityResolver,
  ProjectIdentityError,
  assertSafeDisplayName,
  assertSafeStorageId,
  assertWithinRoot,
  generateProjectId,
  generateWorkId,
  generateRunId,
  type ResolvedWorkIdentity,
  type ProjectIdentityRecord,
  type ProjectWorkRecord,
  type ResolveProjectOptions,
  type ResolveWorkOptions,
} from './project-identity.ts';
export {
  FACTS_ENVELOPE_SCHEMA_VERSION,
  AUTHORITY_RANK,
  compareAuthority,
  canOverrideAuthority,
  computeEnvelopeScopeDigests,
  evaluateEnvelopeIntegrity,
  diffEnvelopeScopes,
  persistFactsEnvelope,
  loadLatestFactsEnvelope,
  sha256String,
  sha256File,
  type EpistemicStatus,
  type AuthorityLevel,
  type FactSourceType,
  type FactScope,
  type EvidenceRef,
  type FactRecordMeta,
  type UnifiedStoryFactsEnvelope,
  type UnifiedAmbiguityItem,
  type UnifiedFactConflict,
  type UnifiedUnknownItem,
  type EnvelopeIntegrityChecks,
} from './facts-envelope.ts';
export {
  ProjectFactsAdapter,
  ReverseFactsAdapter,
  mergeScriptAndReverseEnvelopes,
  createAiInferenceMeta,
  type ProjectScriptInput,
  type ReverseArtifactsInput,
} from './facts-adapters.ts';
export {
  UserConfirmationLedger,
  evaluateAmbiguitiesForGoal,
  MAX_PROACTIVE_CORE_AMBIGUITIES,
  type UserConfirmationRecord,
  type ConfirmationLedgerEvent,
  type ConfirmationCategory,
  type ConfirmationStatus,
  type ConfirmationConflictLogEntry,
  type IncomingAnalysisFact,
  type AmbiguityGateResult,
} from './user-confirmation-ledger.ts';
export {
  STORY_GRAPH_SCHEMA_VERSION,
  validateStoryUnderstandingGraph,
  resolveStoryPipelineDir,
  persistStoryChunkCache,
  loadStoryChunkCache,
  persistStoryUnderstandingGraph,
  loadLatestStoryUnderstandingGraph,
  type StoryUnderstandingGraph,
  type StoryOverview,
  type StoryArc,
  type UnderstoodStoryEvent,
  type UnderstoodEventRelation,
  type UnderstoodCharacterProfile,
  type CharacterKnowledgeState,
  type RelationshipEvolutionNode,
  type DialogueSubtextAnalysis,
  type NarrativeSegmentNode,
  type PlotTwistOrRevelation,
  type StoryEmotionTrigger,
  type StoryUnknownEntry,
  type StoryAmbiguityEntry,
  type StoryConflictEntry,
  type StoryChunkRecord,
  type StoryValidationResults,
  type StoryTraceMeta,
} from './story-understanding-graph.ts';
export { registerBuiltinExecutableSkills } from './register-builtin.ts';
export {
  loadActiveModelProfiles,
  planGenerationUnits,
  type ModelCapabilityProfile,
  type GenerationUnit,
} from './model-profiles.ts';
export { STORY_SKILL_ID, storyUnderstandingManifest } from './skills/story-understanding.skill.ts';
export {
  WHOLE_STORY_UNDERSTANDING_SKILL_ID,
  WHOLE_STORY_UNDERSTANDING_VERSION,
  wholeStoryUnderstandingManifest,
  defaultWholeStoryModelInvoker,
  type WholeStoryModelStage,
  type WholeStoryModelRequest,
  type WholeStoryModelResponse,
  type WholeStoryModelInvoker,
} from './skills/whole-story-understanding.skill.ts';
export { DERIVED_SKILL_MANIFESTS, DERIVED_SKILL_IDS } from './skills/derivation-skills.ts';
export type {
  DirectorTask,
  DirectorPlan,
  PlanStep,
  SkippedPlanStep,
  ReplanRecord,
  SkillManifest,
  SkillResult,
  SkillOutcomeStatus,
  SkillExecutionContext,
  AuditStepRecord,
  TaskMeta,
} from './skill-types.ts';
export type {
  DirectorGoalSpec,
  DirectorGoalType,
  DirectorInputType,
  ArtifactStateEntry,
  GoalPlanOutput,
  ManifestEligibility,
} from './kernel-planner.ts';
export type { ExecuteGoalOptions, ExecuteGoalOutput, WorkContext } from './kernel.ts';
