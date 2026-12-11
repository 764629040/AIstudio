/**
 * P0-C · 反推官方技能调度入口。
 *
 * 唯一职责：把「视频 → 官方技能发现 → 总控技能 → 子技能 → 汇总 → 审计」串起来。
 * 不直接写镜头/场景算法，算法在各技能 handler 内；本文件不复制业务逻辑。
 *
 * 调度依赖由 SkillManifest.dependsOn 声明，经现有 DirectorKernel + Dispatcher 执行；
 * 不按关键词匹配技能，也不把 Markdown 方法论当可执行技能。
 */

import fs from 'node:fs';
import path from 'node:path';

import { createReverseStorageAdapter, resolveReverseLabRootDir } from '../reverse-storage.ts';
import { buildWorkContext, runTask } from './kernel.ts';
import { buildRegistry, type SkillRegistry } from './skill-registry.ts';
import { planTask } from './dispatcher.ts';
import type { SkillManifest } from './skill-types.ts';
import { REVERSE_FULL_ANALYSIS_SKILL_ID } from './skills/reverse-finished-video-analysis.skill.ts';
import {
  REVERSE_PLOT_EVENT_SKILL_ID,
  type PlotEventDocument,
  type PlotModelInvoker,
} from './skills/reverse-plot-event-understanding.skill.ts';

export interface ReverseSkillStepSummary {
  skillId: string;
  name: string;
  status: string;
  reason: string;
  confidence: number;
  durationMs: number;
  evidenceCount: number;
  selectionReason: string;
}

export interface ReverseSkillRunSummary {
  schemaVersion: 'p0c.reverse_skill_run.v1';
  runId: string;
  taskId: string;
  itemId: string;
  activeRoot: string;
  status: 'COMPLETED' | 'BLOCKED' | 'FAILED' | 'REVIEW_REQUIRED';
  startedAt: string;
  finishedAt: string;
  videoPath: string;
  outDir: string;
  auditDir: string;
  runManifestPath: string;
  discoveredSkills: Array<{
    skillId: string;
    name: string;
    status: string;
    implemented: boolean;
    blockedBy?: string;
  }>;
  plan: { rationale: string; steps: Array<{ skillId: string; reason: string; dependsOn: string[] }> };
  steps: ReverseSkillStepSummary[];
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
    plotUnderstandingPath?: string;
    plotEventCount?: number;
    plotWindowCount?: number;
    plotRelationCount?: number;
    audioSha256?: string;
    resultPath?: string;
    finalPath?: string;
  };
  error?: string;
}

export interface ReverseSkillRunResult {
  summary: ReverseSkillRunSummary;
  reverseResult: unknown | null;
}

function safeRunId(): string {
  return `p0c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function describeDiscovered(registry: SkillRegistry) {
  return registry
    .list((m) => m.domain === 'reverse-analysis')
    .map((m) => ({
      skillId: m.skillId,
      name: m.name,
      status: m.status,
      implemented: Boolean(m.handler) && m.status === 'active' && m.enabled !== false,
      blockedBy: typeof m.metadata?.blockedBy === 'string' ? m.metadata.blockedBy : undefined,
    }))
    .sort((a, b) => a.skillId.localeCompare(b.skillId));
}

function skillName(registry: SkillRegistry, skillId: string): string {
  return registry.get(skillId)?.name || skillId;
}

export function latestReverseSkillRunPath(activeRoot: string, itemId: string): string {
  return path.join(createReverseStorageAdapter(activeRoot).getItemDir(itemId), 'skills', 'latest.json');
}

export function readLatestReverseSkillRun(activeRoot: string, itemId: string): ReverseSkillRunResult | null {
  const latestPath = latestReverseSkillRunPath(activeRoot, itemId);
  if (!fs.existsSync(latestPath)) return null;
  try {
    const pointer = JSON.parse(fs.readFileSync(latestPath, 'utf8')) as { runManifestPath?: string };
    if (!pointer.runManifestPath || !fs.existsSync(pointer.runManifestPath)) return null;
    const summary = JSON.parse(fs.readFileSync(pointer.runManifestPath, 'utf8')) as ReverseSkillRunSummary;
    const resultPath = summary.outputs.resultPath;
    const reverseResult =
      resultPath && fs.existsSync(resultPath) ? JSON.parse(fs.readFileSync(resultPath, 'utf8')) : null;
    return { summary, reverseResult };
  } catch {
    return null;
  }
}

function writeLatest(activeRoot: string, itemId: string, runManifestPath: string): void {
  const latestPath = latestReverseSkillRunPath(activeRoot, itemId);
  fs.mkdirSync(path.dirname(latestPath), { recursive: true });
  const tmp = `${latestPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify({ runManifestPath, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
  fs.renameSync(tmp, latestPath);
}

/**
 * 执行一次反推官方技能链。
 * 失败时保留已产出的上游文件，并写 `_skill_run.json` 记录失败位置；不抛出（调用方决定是否继续主流程）。
 */
export async function runReverseSkillPipeline(
  activeRoot: string,
  params: {
    itemId: string;
    videoPath: string;
    videoRel?: string;
    analysisGoal?: string;
    outDir?: string;
  },
): Promise<ReverseSkillRunResult> {
  const runId = safeRunId();
  const startedAt = new Date().toISOString();
  const adapter = createReverseStorageAdapter(activeRoot);
  const itemDir = adapter.getItemDir(params.itemId);
  const outDir =
    params.outDir && path.resolve(params.outDir).startsWith(itemDir + path.sep)
      ? path.resolve(params.outDir)
      : path.join(itemDir, 'skills', `run_${runId}`);
  fs.mkdirSync(outDir, { recursive: true });

  const registry = buildRegistry(activeRoot);
  const discoveredSkills = describeDiscovered(registry);
  const taskId = `p0c_reverse_skills_${params.itemId}_${Date.now()}`;
  const baseTask = {
    taskId,
    itemId: params.itemId,
    taskType: 'reverse_full_analysis',
    intent: params.analysisGoal || '还原镜头/场景结构并生成导演可读取的反推结果',
    constraints: ['reverse-analysis', 'reverse-full-analysis'],
    inputs: {
      activeRoot,
      videoPath: params.videoPath,
      videoRel: params.videoRel || path.basename(params.videoPath),
      outDir,
      analysisGoal: params.analysisGoal || 'full_film_structure',
    },
  };

  let plan: ReverseSkillRunSummary['plan'] = { rationale: '', steps: [] };
  try {
    const planned = planTask(registry, baseTask);
    plan = {
      rationale: planned.rationale,
      steps: planned.steps.map((s) => ({ skillId: s.skillId, reason: s.reason, dependsOn: s.dependsOn })),
    };
  } catch (err) {
    // 规划失败也要留下可核查记录。
    const summary: ReverseSkillRunSummary = {
      schemaVersion: 'p0c.reverse_skill_run.v1',
      runId,
      taskId,
      itemId: params.itemId,
      activeRoot,
      status: 'FAILED',
      startedAt,
      finishedAt: new Date().toISOString(),
      videoPath: params.videoPath,
      outDir,
      auditDir: '',
      runManifestPath: '',
      discoveredSkills,
      plan,
      steps: [],
      outputs: {},
      error: `技能规划失败：${err instanceof Error ? err.message : String(err)}`,
    };
    const runManifestPath = path.join(outDir, '_skill_run.json');
    fs.writeFileSync(runManifestPath, JSON.stringify(summary, null, 2), 'utf8');
    summary.runManifestPath = runManifestPath;
    fs.writeFileSync(runManifestPath, JSON.stringify(summary, null, 2), 'utf8');
    writeLatest(activeRoot, params.itemId, runManifestPath);
    return { summary, reverseResult: null };
  }

  try {
    const ctx = buildWorkContext({
      mode: 'reverse',
      activeRoot,
      subject: { kind: 'reverseItem', id: params.itemId },
      objective: baseTask.intent,
      params: { pipeline: 'reverse-official', runId },
    });
    const run = await runTask(ctx, baseTask);
    const steps: ReverseSkillStepSummary[] = run.steps.map((s) => ({
      skillId: s.skillId,
      name: skillName(registry, s.skillId),
      status: s.result.status,
      reason: s.result.reason,
      confidence: s.result.confidence,
      durationMs: s.result.durationMs,
      evidenceCount: s.result.evidence.length,
      selectionReason: s.selectionReason,
    }));
    const byId = new Map(run.steps.map((s) => [s.skillId, s.result]));
    const outputs = {
      structurePath: byId.get('executable:reverse-shot-boundary-analysis')?.output
        ? String((byId.get('executable:reverse-shot-boundary-analysis')!.output as Record<string, unknown>).structurePath || '')
        : undefined,
      scenesPath: byId.get('executable:reverse-scene-segmentation')?.output
        ? String((byId.get('executable:reverse-scene-segmentation')!.output as Record<string, unknown>).scenesPath || '')
        : undefined,
      dialoguePath: byId.get('executable:reverse-dialogue-context-analysis')?.output
        ? String((byId.get('executable:reverse-dialogue-context-analysis')!.output as Record<string, unknown>).dialoguePath || '')
        : undefined,
      prosodyPath: byId.get('executable:reverse-prosody-performance-analysis')?.output
        ? String((byId.get('executable:reverse-prosody-performance-analysis')!.output as Record<string, unknown>).prosodyPath || '')
        : undefined,
      storyPath: byId.get('executable:reverse-story-beat-analysis')?.output
        ? String((byId.get('executable:reverse-story-beat-analysis')!.output as Record<string, unknown>).storyPath || '')
        : undefined,
      storyEventCount: byId.get('executable:reverse-story-beat-analysis')?.output
        ? Number((byId.get('executable:reverse-story-beat-analysis')!.output as Record<string, unknown>).eventCount || 0)
        : undefined,
      storyBeatCount: byId.get('executable:reverse-story-beat-analysis')?.output
        ? Number((byId.get('executable:reverse-story-beat-analysis')!.output as Record<string, unknown>).beatCount || 0)
        : undefined,
      characterPath: byId.get('executable:reverse-character-continuity-analysis')?.output
        ? String((byId.get('executable:reverse-character-continuity-analysis')!.output as Record<string, unknown>).characterPath || '')
        : undefined,
      characterInstanceCount: byId.get('executable:reverse-character-continuity-analysis')?.output
        ? Number((byId.get('executable:reverse-character-continuity-analysis')!.output as Record<string, unknown>).instanceCount || 0)
        : undefined,
      characterIdentityCandidateCount: byId.get('executable:reverse-character-continuity-analysis')?.output
        ? Number((byId.get('executable:reverse-character-continuity-analysis')!.output as Record<string, unknown>).identityCandidateCount || 0)
        : undefined,
      characterRelationCount: byId.get('executable:reverse-character-continuity-analysis')?.output
        ? Number((byId.get('executable:reverse-character-continuity-analysis')!.output as Record<string, unknown>).relationCount || 0)
        : undefined,
      plotUnderstandingPath: byId.get(REVERSE_PLOT_EVENT_SKILL_ID)?.output
        ? String((byId.get(REVERSE_PLOT_EVENT_SKILL_ID)!.output as Record<string, unknown>).plotUnderstandingPath || '')
        : undefined,
      plotEventCount: byId.get(REVERSE_PLOT_EVENT_SKILL_ID)?.output
        ? Number((byId.get(REVERSE_PLOT_EVENT_SKILL_ID)!.output as Record<string, unknown>).eventCount || 0)
        : undefined,
      plotWindowCount: byId.get(REVERSE_PLOT_EVENT_SKILL_ID)?.output
        ? Number((byId.get(REVERSE_PLOT_EVENT_SKILL_ID)!.output as Record<string, unknown>).windowCount || 0)
        : undefined,
      plotRelationCount: byId.get(REVERSE_PLOT_EVENT_SKILL_ID)?.output
        ? Number((byId.get(REVERSE_PLOT_EVENT_SKILL_ID)!.output as Record<string, unknown>).relationCount || 0)
        : undefined,
      audioSha256: byId.get('executable:reverse-dialogue-context-analysis')?.output
        ? String((byId.get('executable:reverse-dialogue-context-analysis')!.output as Record<string, unknown>).audioSha256 || '')
        : undefined,
      resultPath: byId.get('executable:reverse-result-synthesis')?.output
        ? String((byId.get('executable:reverse-result-synthesis')!.output as Record<string, unknown>).resultPath || '')
        : undefined,
      finalPath: byId.get(REVERSE_FULL_ANALYSIS_SKILL_ID)?.output
        ? String((byId.get(REVERSE_FULL_ANALYSIS_SKILL_ID)!.output as Record<string, unknown>).finalPath || '')
        : undefined,
    };
    const summary: ReverseSkillRunSummary = {
      schemaVersion: 'p0c.reverse_skill_run.v1',
      runId,
      taskId,
      itemId: params.itemId,
      activeRoot,
      status: run.finalStatus,
      startedAt,
      finishedAt: new Date().toISOString(),
      videoPath: params.videoPath,
      outDir,
      auditDir: path.join(resolveReverseLabRootDir(activeRoot).rootDir, '_director_audit', params.itemId),
      runManifestPath: '',
      discoveredSkills,
      plan,
      steps,
      outputs,
    };
    const runManifestPath = path.join(outDir, '_skill_run.json');
    summary.runManifestPath = runManifestPath;
    fs.writeFileSync(runManifestPath, JSON.stringify(summary, null, 2), 'utf8');
    writeLatest(activeRoot, params.itemId, runManifestPath);
    const reverseResult =
      outputs.resultPath && fs.existsSync(outputs.resultPath)
        ? JSON.parse(fs.readFileSync(outputs.resultPath, 'utf8'))
        : null;
    return { summary, reverseResult };
  } catch (err) {
    const summary: ReverseSkillRunSummary = {
      schemaVersion: 'p0c.reverse_skill_run.v1',
      runId,
      taskId,
      itemId: params.itemId,
      activeRoot,
      status: 'FAILED',
      startedAt,
      finishedAt: new Date().toISOString(),
      videoPath: params.videoPath,
      outDir,
      auditDir: '',
      runManifestPath: '',
      discoveredSkills,
      plan,
      steps: [],
      outputs: {},
      error: `技能执行失败：${err instanceof Error ? err.message : String(err)}`,
    };
    const runManifestPath = path.join(outDir, '_skill_run.json');
    fs.writeFileSync(runManifestPath, JSON.stringify(summary, null, 2), 'utf8');
    summary.runManifestPath = runManifestPath;
    fs.writeFileSync(runManifestPath, JSON.stringify(summary, null, 2), 'utf8');
    writeLatest(activeRoot, params.itemId, runManifestPath);
    return { summary, reverseResult: null };
  }
}

export interface ReversePlotEventRunResult {
  summary: ReverseSkillRunSummary;
  plotDocument: PlotEventDocument | null;
}

/**
 * 专用剧情事件理解执行入口。
 *
 * 通过既有 DirectorKernel + Dispatcher 调度官方技能 reverse-plot-event-understanding；
 * 不改变 reverse_full_analysis 的默认 8 步链，也不触发合成/总控。
 */
export async function runReversePlotEventPipeline(
  activeRoot: string,
  params: {
    itemId: string;
    videoPath: string;
    videoRel?: string;
    outDir?: string;
    runId?: string;
    dialoguePath?: string;
    characterPath?: string;
    analysisGoal?: string;
    modelInvoker?: PlotModelInvoker;
  },
): Promise<ReversePlotEventRunResult> {
  const runId = params.runId || safeRunId();
  const startedAt = new Date().toISOString();
  const adapter = createReverseStorageAdapter(activeRoot);
  const itemDir = adapter.getItemDir(params.itemId);
  const outDir =
    params.outDir && path.resolve(params.outDir).startsWith(itemDir + path.sep)
      ? path.resolve(params.outDir)
      : path.join(itemDir, 'skills', `run_${runId}`);
  fs.mkdirSync(outDir, { recursive: true });

  const registry = buildRegistry(activeRoot);
  const discoveredSkills = describeDiscovered(registry);
  const taskId = `plot_event_${params.itemId}_${Date.now()}`;
  const baseTask = {
    taskId,
    itemId: params.itemId,
    taskType: 'reverse_plot_event_understanding',
    intent: params.analysisGoal || '从真实视频证据中理解可见剧情事件并绑定人物与镜头证据',
    constraints: ['reverse.plot_event_understanding', 'reverse.character_continuity'],
    inputs: {
      activeRoot,
      videoPath: params.videoPath,
      videoRel: params.videoRel || path.basename(params.videoPath),
      outDir,
      runId,
      ...(params.dialoguePath ? { dialoguePath: params.dialoguePath } : {}),
      ...(params.characterPath ? { characterPath: params.characterPath } : {}),
      ...(params.modelInvoker ? { modelInvoker: params.modelInvoker } : {}),
    },
  };

  let plan: ReverseSkillRunSummary['plan'] = { rationale: '', steps: [] };
  try {
    const planned = planTask(registry, baseTask);
    plan = {
      rationale: planned.rationale,
      steps: planned.steps.map((s) => ({ skillId: s.skillId, reason: s.reason, dependsOn: s.dependsOn })),
    };
  } catch (err) {
    const summary: ReverseSkillRunSummary = {
      schemaVersion: 'p0c.reverse_skill_run.v1',
      runId,
      taskId,
      itemId: params.itemId,
      activeRoot,
      status: 'FAILED',
      startedAt,
      finishedAt: new Date().toISOString(),
      videoPath: params.videoPath,
      outDir,
      auditDir: '',
      runManifestPath: '',
      discoveredSkills,
      plan,
      steps: [],
      outputs: {},
      error: `剧情事件技能规划失败：${err instanceof Error ? err.message : String(err)}`,
    };
    const runManifestPath = path.join(outDir, '_skill_run.json');
    fs.writeFileSync(runManifestPath, JSON.stringify(summary, null, 2), 'utf8');
    return { summary, plotDocument: null };
  }

  try {
    const ctx = buildWorkContext({
      mode: 'reverse',
      activeRoot,
      subject: { kind: 'reverseItem', id: params.itemId },
      objective: baseTask.intent,
      params: { pipeline: 'reverse-plot-event', runId },
    });
    const run = await runTask(ctx, baseTask);
    const steps: ReverseSkillStepSummary[] = run.steps.map((s) => ({
      skillId: s.skillId,
      name: skillName(registry, s.skillId),
      status: s.result.status,
      reason: s.result.reason,
      confidence: s.result.confidence,
      durationMs: s.result.durationMs,
      evidenceCount: s.result.evidence.length,
      selectionReason: s.selectionReason,
    }));
    const byId = new Map(run.steps.map((s) => [s.skillId, s.result]));
    const plotOutput = byId.get(REVERSE_PLOT_EVENT_SKILL_ID)?.output as Record<string, unknown> | undefined;
    const outputs = {
      structurePath: byId.get('executable:reverse-shot-boundary-analysis')?.output
        ? String((byId.get('executable:reverse-shot-boundary-analysis')!.output as Record<string, unknown>).structurePath || '')
        : undefined,
      scenesPath: byId.get('executable:reverse-scene-segmentation')?.output
        ? String((byId.get('executable:reverse-scene-segmentation')!.output as Record<string, unknown>).scenesPath || '')
        : undefined,
      characterPath: byId.get('executable:reverse-character-continuity-analysis')?.output
        ? String((byId.get('executable:reverse-character-continuity-analysis')!.output as Record<string, unknown>).characterPath || '')
        : undefined,
      characterInstanceCount: byId.get('executable:reverse-character-continuity-analysis')?.output
        ? Number((byId.get('executable:reverse-character-continuity-analysis')!.output as Record<string, unknown>).instanceCount || 0)
        : undefined,
      plotUnderstandingPath: plotOutput ? String(plotOutput.plotUnderstandingPath || '') : undefined,
      plotEventCount: plotOutput ? Number(plotOutput.eventCount || 0) : undefined,
      plotWindowCount: plotOutput ? Number(plotOutput.windowCount || 0) : undefined,
      plotRelationCount: plotOutput ? Number(plotOutput.relationCount || 0) : undefined,
    };
    const summary: ReverseSkillRunSummary = {
      schemaVersion: 'p0c.reverse_skill_run.v1',
      runId,
      taskId,
      itemId: params.itemId,
      activeRoot,
      status: run.finalStatus,
      startedAt,
      finishedAt: new Date().toISOString(),
      videoPath: params.videoPath,
      outDir,
      auditDir: path.join(resolveReverseLabRootDir(activeRoot).rootDir, '_director_audit', params.itemId),
      runManifestPath: '',
      discoveredSkills,
      plan,
      steps,
      outputs,
    };
    const runManifestPath = path.join(outDir, '_skill_run.json');
    summary.runManifestPath = runManifestPath;
    fs.writeFileSync(runManifestPath, JSON.stringify(summary, null, 2), 'utf8');

    const plotDocument =
      outputs.plotUnderstandingPath && fs.existsSync(outputs.plotUnderstandingPath)
        ? JSON.parse(fs.readFileSync(outputs.plotUnderstandingPath, 'utf8')) as PlotEventDocument
        : null;
    // 该产物只按 runId 访问；不写 latest，避免把旧结果冒充新结果。
    const plotIndexPath = path.join(itemDir, 'skills', 'plot_index.json');
    const existing = fs.existsSync(plotIndexPath)
      ? JSON.parse(fs.readFileSync(plotIndexPath, 'utf8')) as { runs?: unknown[] }
      : { runs: [] };
    const runs = Array.isArray(existing.runs) ? existing.runs : [];
    runs.push({
      runId,
      status: summary.status,
      plotUnderstandingPath: outputs.plotUnderstandingPath || null,
      eventCount: outputs.plotEventCount || 0,
      windowCount: outputs.plotWindowCount || 0,
      createdAt: new Date().toISOString(),
    });
    fs.writeFileSync(plotIndexPath, JSON.stringify({ runs }, null, 2), 'utf8');
    return { summary, plotDocument };
  } catch (err) {
    const summary: ReverseSkillRunSummary = {
      schemaVersion: 'p0c.reverse_skill_run.v1',
      runId,
      taskId,
      itemId: params.itemId,
      activeRoot,
      status: 'FAILED',
      startedAt,
      finishedAt: new Date().toISOString(),
      videoPath: params.videoPath,
      outDir,
      auditDir: '',
      runManifestPath: '',
      discoveredSkills,
      plan,
      steps: [],
      outputs: {},
      error: `剧情事件技能执行失败：${err instanceof Error ? err.message : String(err)}`,
    };
    const runManifestPath = path.join(outDir, '_skill_run.json');
    fs.writeFileSync(runManifestPath, JSON.stringify(summary, null, 2), 'utf8');
    return { summary, plotDocument: null };
  }
}

