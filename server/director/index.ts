/**
 * AI 导演统一能力出口（阶段 A–D）。
 * 业务入口只通过本模块使用导演核心，不直接拼装 Markdown 技能文本。
 */

export { SkillRegistry, buildRegistry, registerExecutableSkill } from './skill-registry.ts';
export { invokeSkill, succeedResult } from './skill-runtime.ts';
export { DirectorAuditStore, loadAuditTask, recoverPendingTasks } from './skill-audit.ts';
export { runDirectorTask, planTask } from './dispatcher.ts';
export { registerBuiltinExecutableSkills } from './register-builtin.ts';
export {
  loadActiveModelProfiles,
  planGenerationUnits,
  type ModelCapabilityProfile,
  type GenerationUnit,
} from './model-profiles.ts';
export { STORY_SKILL_ID, storyUnderstandingManifest } from './skills/story-understanding.skill.ts';
export { DERIVED_SKILL_MANIFESTS, DERIVED_SKILL_IDS } from './skills/derivation-skills.ts';
export type {
  DirectorTask,
  DirectorPlan,
  PlanStep,
  SkillManifest,
  SkillResult,
  SkillOutcomeStatus,
  SkillExecutionContext,
  AuditStepRecord,
  TaskMeta,
} from './skill-types.ts';
