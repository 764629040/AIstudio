/**
 * P0-C 导演读取验证：反推条目上的 reverseSkillRun 结果能否被导演工作区读取。
 * 只读已存在的真实运行产物，不重跑 FFmpeg。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getDirectorWorkspaceForReverseItem } from '../../server/reverse-lab.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, '../..');
const lab = process.env.P0C_LAB || path.join(PROJECT, '.p0c_lab/p0c_evidence_run');
const itemId = 'P0C_S3';
const itemDir = path.join(lab, '.director_reverse_lab', itemId);
const latest = JSON.parse(fs.readFileSync(path.join(itemDir, 'skills/latest.json'), 'utf8'));
const summary = JSON.parse(fs.readFileSync(latest.runManifestPath, 'utf8'));

const analysisPath = path.join(itemDir, 'analysis.json');
const item = {
  id: itemId,
  title: 'P0C 真实素材测试',
  author: 'local',
  sourceUrl: '',
  sourcePlatform: 'local',
  createdAt: new Date().toISOString(),
  styleTag: 'P0C test',
  probe: { width: 0, height: 0, duration: 150.144, fps: 0, shotCount: 323, avgShotLen: 0.46, shotDurs: [] },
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
fs.writeFileSync(analysisPath, JSON.stringify(item, null, 2), 'utf8');

const workspace = getDirectorWorkspaceForReverseItem(lab, itemId);
const result = workspace.reverseResult as { shots?: unknown[]; scenes?: unknown[] } | null;
const output = {
  generatedAt: new Date().toISOString(),
  lab,
  itemId,
  reverseSkillRunStatus: workspace.reverseSkillRun?.status,
  reverseResultReadable: Boolean(result),
  resultShotCount: Array.isArray(result?.shots) ? result.shots.length : 0,
  resultSceneCount: Array.isArray(result?.scenes) ? result.scenes.length : 0,
  pass:
    workspace.reverseSkillRun?.status === 'COMPLETED' &&
    Array.isArray(result?.shots) &&
    result.shots.length === 323 &&
    Array.isArray(result?.scenes) &&
    result.scenes.length === 203,
};
fs.writeFileSync(path.join(lab, 'p0c_director_read.json'), JSON.stringify(output, null, 2), 'utf8');
console.log(JSON.stringify(output, null, 2));
if (!output.pass) process.exitCode = 1;
