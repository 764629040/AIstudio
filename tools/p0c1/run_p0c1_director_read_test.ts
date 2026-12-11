/** P0-C1 导演读取验证：反推条目上的 reverseSkillRun 与包含对白/声学的 reverse_result 能否被导演工作区读取。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getDirectorWorkspaceForReverseItem } from '../../server/reverse-lab.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, '../..');
const lab = process.env.P0C1_LAB || path.join(PROJECT, '.p0c1_lab');
const itemId = 'P0C1_CN';
const itemDir = path.join(lab, '.director_reverse_lab', itemId);
const latest = JSON.parse(fs.readFileSync(path.join(itemDir, 'skills/latest.json'), 'utf8'));
const summary = JSON.parse(fs.readFileSync(latest.runManifestPath, 'utf8'));
const item = {
  id: itemId,
  title: 'P0-C1 中文对白短剧测试',
  author: 'local',
  sourceUrl: '',
  sourcePlatform: 'local',
  createdAt: new Date().toISOString(),
  styleTag: 'P0-C1 test',
  probe: { width: 0, height: 0, duration: 32.669, fps: 0, shotCount: 13, avgShotLen: 2.51, shotDurs: [] },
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
      skillId: s.skillId,
      name: s.name,
      status: s.status,
      reason: s.reason,
      confidence: s.confidence,
      durationMs: s.durationMs,
      evidenceCount: s.evidenceCount,
    })),
    outputs: summary.outputs,
  },
};
fs.writeFileSync(path.join(itemDir, 'analysis.json'), JSON.stringify(item, null, 2), 'utf8');
const workspace = getDirectorWorkspaceForReverseItem(lab, itemId);
const result = workspace.reverseResult as {
  shots?: unknown[];
  scenes?: unknown[];
  analysis?: { dialogue?: { count?: number }; prosody?: { shotCount?: number; emotionInference?: string } };
} | null;
const output = {
  generatedAt: new Date().toISOString(),
  lab,
  itemId,
  reverseSkillRunStatus: workspace.reverseSkillRun?.status,
  reverseResultReadable: Boolean(result),
  resultShotCount: Array.isArray(result?.shots) ? result.shots.length : 0,
  resultSceneCount: Array.isArray(result?.scenes) ? result.scenes.length : 0,
  dialogueCount: result?.analysis?.dialogue?.count ?? 0,
  prosodyShotCount: result?.analysis?.prosody?.shotCount ?? 0,
  emotionInference: result?.analysis?.prosody?.emotionInference ?? '',
  pass:
    workspace.reverseSkillRun?.status === 'REVIEW_REQUIRED' &&
    Array.isArray(result?.shots) &&
    result.shots.length === 13 &&
    Array.isArray(result?.scenes) &&
    result.scenes.length === 4 &&
    result?.analysis?.dialogue?.count === 5 &&
    result?.analysis?.prosody?.shotCount === 13 &&
    result?.analysis?.prosody?.emotionInference === 'NOT_CLAIMED',
};
const evidenceDir = path.resolve('docs/evidence/p0c1');
fs.mkdirSync(evidenceDir, { recursive: true });
fs.writeFileSync(path.join(evidenceDir, 'p0c1_director_read.json'), JSON.stringify(output, null, 2));
console.log(JSON.stringify(output, null, 2));
if (!output.pass) process.exitCode = 1;
