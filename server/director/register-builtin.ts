/**
 * 内置可执行技能统一注册入口。
 * 服务启动与离线测试均可调用，保证注册表中的 executable 分区一致。
 */

import { registerExecutableSkills } from './skill-registry.ts';
import { storyUnderstandingManifest } from './skills/story-understanding.skill.ts';
import { shotRevisionManifest } from './skills/shot-revision.skill.ts';
import { crossfieldCheckManifest } from './skills/crossfield-check.skill.ts';
import { consistencyCheckManifest } from './skills/consistency-check.skill.ts';
import { DERIVED_SKILL_MANIFESTS } from './skills/derivation-skills.ts';
import { workModelExtractManifest } from './skills/work-model-extract.skill.ts';
import { productionPlanVerifyManifest } from './skills/production-plan-verify.skill.ts';
import { reverseFinishedVideoAnalysisManifest } from './skills/reverse-finished-video-analysis.skill.ts';
import { reverseShotBoundaryManifest } from './skills/reverse-shot-boundary.skill.ts';
import { reverseSceneSegmentationManifest } from './skills/reverse-scene-segmentation.skill.ts';
import { reverseDialogueContextManifest } from './skills/reverse-dialogue-context.skill.ts';
import { reverseProsodyPerformanceManifest } from './skills/reverse-prosody-performance.skill.ts';
import { reverseStoryBeatManifest } from './skills/reverse-story-beat-analysis.skill.ts';
import { reverseCharacterContinuityManifest } from './skills/reverse-character-continuity-analysis.skill.ts';
import { reversePlotEventUnderstandingManifest } from './skills/reverse-plot-event-understanding.skill.ts';
import { reverseResultSynthesisManifest } from './skills/reverse-result-synthesis.skill.ts';
import { reverseOfficialBlockedManifests } from './skills/reverse-official-catalog.ts';
import { wholeStoryUnderstandingManifest } from './skills/whole-story-understanding.skill.ts';
import { emotionArcDirectorManifest } from './skills/emotion-arc-director.skill.ts';

let registered = false;

export function registerBuiltinExecutableSkills(): void {
  if (registered) return;
  registerExecutableSkills([
    storyUnderstandingManifest(),
    // V2 阶段 A3：官方 S1 完整剧情理解（由 DirectorKernel 按能力动态调度，绝不进入默认 8 步反推链）
    wholeStoryUnderstandingManifest(),
    // V2 阶段 S2：官方 Emotion Arc Director（由 DirectorKernel 按能力动态调度，绝不进入默认 8 步反推链）
    emotionArcDirectorManifest(),
    shotRevisionManifest(),
    crossfieldCheckManifest(),
    consistencyCheckManifest(),
    workModelExtractManifest(),
    productionPlanVerifyManifest(),
    ...DERIVED_SKILL_MANIFESTS,
    // P0-C/P0-C1/P0-C2/P0-C3/PLOT-EVENT-V1：官方反推内置技能（9 个可执行 + 1 个明确 disabled 的契约占位）
    // 顺序即默认拓扑顺序：镜头/场景 → 对白/声学（可选）→ 剧情事件 → 人物连续性 → 汇总。
    reverseShotBoundaryManifest(),
    reverseSceneSegmentationManifest(),
    reverseDialogueContextManifest(),
    reverseProsodyPerformanceManifest(),
    reverseStoryBeatManifest(),
    reverseCharacterContinuityManifest(),
    // PLOT-EVENT-V1：剧情事件理解，独立官方技能；不进入默认 reverse_full_analysis，
    // 由专用任务 reverse_plot_event_understanding 调度，避免破坏既有全链。
    reversePlotEventUnderstandingManifest(),
    reverseResultSynthesisManifest(),
    reverseFinishedVideoAnalysisManifest(),
    ...reverseOfficialBlockedManifests(),
  ]);
  registered = true;
}
