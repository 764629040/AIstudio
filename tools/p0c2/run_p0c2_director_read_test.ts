/** P0-C2 导演读取验证：导演工作区能否读取剧情事件/关系/段落候选。 */
import fs from 'node:fs';
import path from 'node:path';

import { getDirectorWorkspaceForReverseItem } from '../../server/reverse-lab.ts';

const activeRoot = path.resolve(process.env.P0C2_LAB || '.p0c2_lab');
const itemId = 'P0C2_CN';
const itemDir = path.join(activeRoot, '.director_reverse_lab', itemId);
const latest = JSON.parse(fs.readFileSync(path.join(itemDir, 'skills/latest.json'), 'utf8'));
const summary = JSON.parse(fs.readFileSync(latest.runManifestPath, 'utf8'));
const story = JSON.parse(fs.readFileSync(summary.outputs.storyPath, 'utf8'));
const item = {
  id: itemId,
  title: 'P0-C2 剧情事件真实短剧测试',
  author: 'local',
  sourceUrl: '',
  sourcePlatform: 'local',
  createdAt: new Date().toISOString(),
  styleTag: 'P0-C2 test',
  probe: {
    width: 0, height: 0, duration: story.source.durationSec, fps: 0,
    shotCount: story.inputs.shotCount,
    avgShotLen: story.source.durationSec / Math.max(1, story.inputs.shotCount),
    shotDurs: [],
  },
  videoRel: `${itemId}/source.mp4`,
  reverseSkillRun: {
    schemaVersion: 'p0c.reverse_skill_run_ref.v1',
    runId: summary.runId,
    taskId: summary.taskId,
    status: summary.status,
    startedAt: summary.startedAt,
    finishedAt: summary.finishedAt,
    outDir: summary.outDir,
    runManifestPath: summary.runManifestPath,
    auditDir: summary.auditDir,
    steps: summary.steps.map((s: Record<string, unknown>) => ({
      skillId: s.skillId, name: s.name, status: s.status, reason: s.reason,
      confidence: s.confidence, durationMs: s.durationMs, evidenceCount: s.evidenceCount,
    })),
    outputs: summary.outputs,
  },
};
fs.writeFileSync(path.join(itemDir, 'analysis.json'), JSON.stringify(item, null, 2), 'utf8');
const workspace = getDirectorWorkspaceForReverseItem(activeRoot, itemId);
const result = workspace.reverseResult as {
  shots?: unknown[];
  scenes?: unknown[];
  analysis?: { storyEvents?: unknown[]; storyRelations?: unknown[]; storyBeats?: unknown[]; story?: { semanticStatus?: string } };
} | null;
const output = {
  generatedAt: new Date().toISOString(),
  lab: activeRoot,
  itemId,
  reverseSkillRunStatus: workspace.reverseSkillRun?.status,
  reverseResultReadable: Boolean(result),
  resultShotCount: Array.isArray(result?.shots) ? result.shots.length : 0,
  resultSceneCount: Array.isArray(result?.scenes) ? result.scenes.length : 0,
  storyEventCount: result?.analysis?.storyEvents?.length ?? 0,
  storyRelationCount: result?.analysis?.storyRelations?.length ?? 0,
  storyBeatCount: result?.analysis?.storyBeats?.length ?? 0,
  storySemanticStatus: result?.analysis?.story?.semanticStatus ?? '',
  storyOutputPath: summary.outputs.storyPath,
  pass:
    workspace.reverseSkillRun?.status === 'REVIEW_REQUIRED' &&
    Array.isArray(result?.shots) && result.shots.length === story.inputs.shotCount &&
    Array.isArray(result?.scenes) && result.scenes.length === story.inputs.sceneCount &&
    result?.analysis?.storyEvents?.length === story.events.length &&
    result?.analysis?.storyRelations?.length === story.relations.length &&
    result?.analysis?.storyBeats?.length === story.beats.length &&
    result?.analysis?.story?.semanticStatus === 'BLOCKED_SEMANTIC_MODEL',
};
const evidenceDir = path.resolve('docs/evidence/p0c2');
fs.mkdirSync(evidenceDir, { recursive: true });
fs.writeFileSync(path.join(evidenceDir, 'p0c2_director_read.json'), JSON.stringify(output, null, 2));
console.log(JSON.stringify(output, null, 2));
if (!output.pass) process.exitCode = 1;
