import fs from 'node:fs';
import path from 'node:path';
import { registerBuiltinExecutableSkills } from '../../server/director/register-builtin.ts';
import { planTask } from '../../server/director/dispatcher.ts';
import { buildRegistry } from '../../server/director/skill-registry.ts';
import { getDirectorWorkspaceForReverseItem } from '../../server/reverse-lab.ts';
import { REVERSE_CHARACTER_CONTINUITY_SKILL_ID } from '../../server/director/skills/reverse-character-continuity-analysis.skill.ts';

const ROOT = path.resolve('.');
const LAB = path.join(ROOT, '.p0c3_lab');
const ITEM_ROOT = path.join(LAB, '.director_reverse_lab');
const OUT = path.join(ROOT, 'docs/evidence/p0c3');
fs.mkdirSync(OUT, { recursive: true });
const read = (p: string): any => JSON.parse(fs.readFileSync(p, 'utf8'));
const write = (p: string, d: unknown): void => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(d, null, 2)); };
function latest(item: string): { itemId: string; manifestPath: string; runDir: string; manifest: any } {
  const l = read(path.join(ITEM_ROOT, item, 'skills', 'latest.json'));
  const manifestPath = l.runManifestPath as string;
  return { itemId: item, manifestPath, runDir: path.dirname(manifestPath), manifest: read(manifestPath) };
}
function record(item: { itemId: string; manifestPath: string; manifest: any }, title: string): void {
  const videoRel = `${item.itemId}/source.mp4`;
  const r = {
    id: item.itemId,
    title,
    author: 'local',
    sourceUrl: '',
    sourcePlatform: 'local',
    createdAt: item.manifest.startedAt,
    updatedAt: item.manifest.finishedAt,
    videoRel,
    probe: { width: 420, height: 234, duration: item.manifest.outputs ? 0 : 0, fps: 25, shotCount: 0, avgShotLen: 0, shotDurs: [] },
    currentVersionNumber: 1,
    versions: [],
    reverseSkillRun: {
      schemaVersion: 'p0c.reverse_skill_run_ref.v1',
      runId: item.manifest.runId,
      taskId: item.manifest.taskId,
      status: item.manifest.status,
      startedAt: item.manifest.startedAt,
      finishedAt: item.manifest.finishedAt,
      outDir: item.manifest.outDir,
      runManifestPath: item.manifestPath,
      auditDir: item.manifest.auditDir,
      steps: item.manifest.steps.map((s: any) => ({ skillId: s.skillId, name: s.name, status: s.status, reason: s.reason, confidence: s.confidence, durationMs: s.durationMs, evidenceCount: s.evidenceCount })),
      outputs: item.manifest.outputs,
    },
  };
  write(path.join(ITEM_ROOT, item.itemId, 'analysis.json'), r);
}

registerBuiltinExecutableSkills();
const registry = buildRegistry(LAB);
const official = registry.list((m) => m.domain === 'reverse-analysis');
const active = official.filter((m) => m.status !== 'disabled' && m.enabled !== false);
const disabled = official.filter((m) => m.status === 'disabled' || m.enabled === false);
const plan = planTask(registry, {
  taskId: 'p0c3_evidence_plan', itemId: 'P0C3_PLAN', taskType: 'reverse_full_analysis',
  intent: '人物身份与跨镜头连续性', constraints: ['reverse-analysis', 'reverse-full-analysis'], inputs: {},
} as any);
write(path.join(OUT, 'p0c3_registry.json'), {
  schemaVersion: 'p0c3.registry.v1',
  generatedAt: new Date().toISOString(),
  total: official.length,
  active: active.length,
  disabled: disabled.length,
  skills: official.map((m) => ({
    skillId: m.skillId, name: m.name, domain: m.domain, status: m.status, enabled: m.enabled !== false,
    official: m.metadata?.official === true, sourceKind: m.source.kind, sourceRef: m.source.ref,
    handlerType: typeof m.handler, dependsOn: m.dependsOn, capabilities: m.capabilities,
    inputs: Object.keys(m.inputs || {}), outputs: Object.keys(m.outputs || {}),
    evidenceRequirements: m.evidenceRequirements, failurePolicy: m.failurePolicy,
  })),
  plan: { steps: plan.steps.map((s) => ({ skillId: s.skillId, reason: s.reason, dependsOn: s.dependsOn })) },
});

const a = latest('P0C3_A');
const b = latest('P0C3_B2');
record(a, 'P0-C3 真实视频 A（ATing 无音轨副本）');
record(b, 'P0-C3 真实视频 B（云南续集 15 秒片段）');
const reads: any = {};
for (const item of [a, b]) {
  const w = getDirectorWorkspaceForReverseItem(LAB, item.itemId);
  const result: any = w.reverseResult;
  reads[item.itemId] = {
    itemId: w.itemId,
    itemTitle: w.itemTitle,
    runId: w.reverseSkillRun?.runId,
    status: w.reverseSkillRun?.status,
    resultPath: item.manifest.outputs?.resultPath,
    analysisKeys: Object.keys(result?.analysis || {}),
    characterInstanceCount: result?.analysis?.characterVisualInstances?.length || 0,
    identityCandidateCount: result?.analysis?.characterIdentityCandidates?.length || 0,
    relationCount: result?.analysis?.characterContinuityRelations?.length || 0,
    appearanceStateCount: result?.analysis?.characterAppearanceStates?.length || 0,
    validationCharacterContinuity: result?.validation?.characterContinuity,
    unknownsCharacterContinuityStatus: result?.unknowns?.characterContinuity?.identitySemanticStatus,
    reverseRunCharacterOutputs: w.reverseSkillRun?.outputs?.characterPath ? {
      characterPath: w.reverseSkillRun.outputs.characterPath,
      instanceCount: w.reverseSkillRun.outputs.characterInstanceCount,
      identityCandidateCount: w.reverseSkillRun.outputs.characterIdentityCandidateCount,
      relationCount: w.reverseSkillRun.outputs.characterRelationCount,
    } : null,
  };
}
write(path.join(OUT, 'p0c3_director_read.json'), { schemaVersion: 'p0c3.director_read.v1', generatedAt: new Date().toISOString(), items: reads });

const business: any = {};
for (const item of [a, b]) {
  const auditFiles = fs.existsSync(item.manifest.auditDir) ? fs.readdirSync(item.manifest.auditDir).map((f) => path.join(item.manifest.auditDir, f)) : [];
  business[item.itemId] = {
    runId: item.manifest.runId,
    taskId: item.manifest.taskId,
    status: item.manifest.status,
    steps: item.manifest.steps.map((s: any) => ({ skillId: s.skillId, status: s.status, reason: s.reason })),
    auditDir: item.manifest.auditDir,
    auditFileCount: auditFiles.length,
    auditFiles,
    outputs: item.manifest.outputs,
  };
}
write(path.join(OUT, 'p0c3_business_closure.json'), { schemaVersion: 'p0c3.business_closure.v1', generatedAt: new Date().toISOString(), items: business });
console.log('written', path.join(OUT, 'p0c3_registry.json'), path.join(OUT, 'p0c3_director_read.json'), path.join(OUT, 'p0c3_business_closure.json'));
