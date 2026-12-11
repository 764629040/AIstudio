/**
 * P0-C1 自动化验收：注册 / 发现 / 调度 / 真实执行 / 失败分支 / 审计。
 * 所有素材与输出都在 P0C1_LAB 指向的独立目录，不写正式剧库。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { runDirectorTask } from '../../server/director/dispatcher.ts';
import { registerBuiltinExecutableSkills } from '../../server/director/register-builtin.ts';
import { runReverseSkillPipeline } from '../../server/director/reverse-skill-pipeline.ts';
import { buildRegistry } from '../../server/director/skill-registry.ts';
import {
  REVERSE_DIALOGUE_SKILL_ID,
} from '../../server/director/skills/reverse-dialogue-context.skill.ts';
import {
  REVERSE_PROSODY_SKILL_ID,
} from '../../server/director/skills/reverse-prosody-performance.skill.ts';
import { REVERSE_FULL_ANALYSIS_SKILL_ID } from '../../server/director/skills/reverse-finished-video-analysis.skill.ts';
import { REVERSE_SYNTHESIS_SKILL_ID } from '../../server/director/skills/reverse-result-synthesis.skill.ts';
import { REVERSE_SCENE_SKILL_ID } from '../../server/director/skills/reverse-scene-segmentation.skill.ts';
import { REVERSE_SHOT_SKILL_ID } from '../../server/director/skills/reverse-shot-boundary.skill.ts';

const activeRoot = path.resolve(process.env.P0C1_LAB || '.p0c1_lab');
const itemId = 'P0C1_CN';
const itemDir = path.join(activeRoot, '.director_reverse_lab', itemId);
const sourceVideo = path.join(itemDir, 'source.mp4');

interface Check { id: string; pass: boolean; detail: string; }
const checks: Check[] = [];
function check(id: string, pass: boolean, detail: string): void {
  checks.push({ id, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id} :: ${detail}`);
}
function readJson(p: string): any {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}
function stepOf(run: any, skillId: string): any {
  return run.summary.steps.find((s: any) => s.skillId === skillId);
}

if (!fs.existsSync(sourceVideo)) throw new Error(`缺少测试素材：${sourceVideo}`);
registerBuiltinExecutableSkills();

// 1) 注册与发现
const registry = buildRegistry(activeRoot);
const official = registry.list((m) => m.domain === 'reverse-analysis');
const active = official.filter((m) => m.status !== 'disabled' && m.enabled !== false);
check('official.catalog.count', official.length === 9, `official=${official.length} active=${active.length} disabled=${official.length - active.length}`);
check('official.catalog.active6.disabled3', active.length === 6 && official.length - active.length === 3, `active=${active.length} disabled=${official.length - active.length}`);
for (const [id, label] of [
  [REVERSE_DIALOGUE_SKILL_ID, 'dialogue'],
  [REVERSE_PROSODY_SKILL_ID, 'prosody'],
] as const) {
  const m = registry.get(id);
  check(`manifest.${label}.exists`, Boolean(m), id);
  check(`manifest.${label}.domain`, m?.domain === 'reverse-analysis', String(m?.domain));
  check(`manifest.${label}.builtin`, m?.source?.kind === 'builtin', String(m?.source?.kind));
  check(`manifest.${label}.official`, m?.metadata?.official === true, JSON.stringify(m?.metadata?.official));
  check(`manifest.${label}.handler`, typeof m?.handler === 'function', typeof m?.handler);
  check(`manifest.${label}.enabled`, m?.status === 'active' && m?.enabled !== false, `${m?.status}/${m?.enabled}`);
  check(`manifest.${label}.contract`, Boolean(m?.inputs && m?.outputs && m?.evidenceRequirements && m?.failurePolicy), 'inputs/outputs/evidence/failure');
}

// 2) 调度计划
const { planTask } = await import('../../server/director/dispatcher.ts');
const plan = planTask(registry, {
  taskId: 'p0c1_plan_probe',
  itemId,
  taskType: 'reverse_full_analysis',
  intent: 'plan probe',
  constraints: ['reverse-analysis', 'reverse-full-analysis'],
  inputs: { activeRoot },
} as any);
const order = plan.steps.map((s) => s.skillId);
const idx = (id: string) => order.indexOf(id);
check('plan.has.dialogue', idx(REVERSE_DIALOGUE_SKILL_ID) >= 0, order.join(' -> '));
check('plan.has.prosody', idx(REVERSE_PROSODY_SKILL_ID) >= 0, order.join(' -> '));
check('plan.dialogue.before.synthesis', idx(REVERSE_DIALOGUE_SKILL_ID) < idx(REVERSE_SYNTHESIS_SKILL_ID), `${idx(REVERSE_DIALOGUE_SKILL_ID)} < ${idx(REVERSE_SYNTHESIS_SKILL_ID)}`);
check('plan.prosody.before.synthesis', idx(REVERSE_PROSODY_SKILL_ID) < idx(REVERSE_SYNTHESIS_SKILL_ID), `${idx(REVERSE_PROSODY_SKILL_ID)} < ${idx(REVERSE_SYNTHESIS_SKILL_ID)}`);
check('plan.synthesis.before.controller', idx(REVERSE_SYNTHESIS_SKILL_ID) < idx(REVERSE_FULL_ANALYSIS_SKILL_ID), `${idx(REVERSE_SYNTHESIS_SKILL_ID)} < ${idx(REVERSE_FULL_ANALYSIS_SKILL_ID)}`);

// 3) 真实链：shot -> scene -> dialogue -> prosody -> synthesis -> controller
const run = await runReverseSkillPipeline(activeRoot, {
  itemId,
  videoPath: sourceVideo,
  videoRel: `${itemId}/source.mp4`,
  analysisGoal: 'full_film_structure',
});
const outDir = run.summary.outDir;
const dialoguePath = String(run.summary.outputs.dialoguePath || '');
const prosodyPath = String(run.summary.outputs.prosodyPath || '');
const resultPath = String(run.summary.outputs.resultPath || '');
const finalPath = String(run.summary.outputs.finalPath || '');
const shot = stepOf(run, REVERSE_SHOT_SKILL_ID);
const scene = stepOf(run, REVERSE_SCENE_SKILL_ID);
const dialogueStep = stepOf(run, REVERSE_DIALOGUE_SKILL_ID);
const prosodyStep = stepOf(run, REVERSE_PROSODY_SKILL_ID);
const synthesisStep = stepOf(run, REVERSE_SYNTHESIS_SKILL_ID);
const controllerStep = stepOf(run, REVERSE_FULL_ANALYSIS_SKILL_ID);
check('chain.all6.steps', [shot, scene, dialogueStep, prosodyStep, synthesisStep, controllerStep].every(Boolean), run.summary.steps.map((s: any) => s.skillId).join(' -> '));
check('chain.dialogue.executed', dialogueStep?.status === 'SUCCEEDED', `${dialogueStep?.status} ${dialogueStep?.reason}`);
check('chain.prosody.executed', prosodyStep?.status === 'SUCCEEDED', `${prosodyStep?.status} ${prosodyStep?.reason}`);
check('chain.synthesis.executed', synthesisStep?.status === 'SUCCEEDED', `${synthesisStep?.status} ${synthesisStep?.reason}`);
check('chain.requires.review', run.summary.status === 'REVIEW_REQUIRED' && controllerStep?.status === 'NEEDS_REVIEW', `${run.summary.status} / ${controllerStep?.status}`);

const dialogue = readJson(dialoguePath);
const prosody = readJson(prosodyPath);
const result = readJson(resultPath);
const final = readJson(finalPath);
const dialogueLines = dialogue.dialogue || [];
const shotIds = new Set((readJson(String(run.summary.outputs.structurePath))).shots.map((s: any) => s.shotId));
check('dialogue.real.asr.count', dialogue.asr?.available === true && dialogue.asr?.segmentCount >= 1, `${dialogue.asr?.engine} segments=${dialogue.asr?.segmentCount}`);
check('dialogue.audio.sha256', /^[0-9a-f]{64}$/.test(String(dialogue.audio?.sha256 || '')), String(dialogue.audio?.sha256 || ''));
check('dialogue.records.structured', dialogueLines.length >= 1 && dialogueLines.every((d: any) => d.dialogueId && Number.isFinite(d.startSec) && Number.isFinite(d.endSec) && d.text), `count=${dialogueLines.length}`);
check('dialogue.shot.map.complete', dialogueLines.every((d: any) => d.linkedShotIds.length > 0 && d.linkedShotIds.every((id: string) => shotIds.has(id))), 'all linkedShotIds exist in structure');
check('dialogue.time.in.bounds', dialogueLines.every((d: any) => d.timeBounds === 'IN_BOUNDS' && d.startSec >= 0 && d.endSec <= 32.670), `bad=${dialogueLines.filter((d: any) => d.timeBounds !== 'IN_BOUNDS').length}`);
check('dialogue.speaker.unknown.not.invented', dialogueLines.every((d: any) => d.speakerId === null && d.speakerStatus === 'UNKNOWN' && d.speakerConfidence === 0), 'speakerId=null / UNKNOWN');
check('dialogue.subtext.blocked.not.invented', dialogueLines.every((d: any) => d.contextualMeaning === null && d.inferredSubtext === null && d.semanticStatus === 'BLOCKED_SEMANTIC_MODEL'), 'context/subtext=null / BLOCKED');
check('dialogue.status.review', dialogueLines.every((d: any) => d.status === 'NEEDS_REVIEW'), `NEEDS_REVIEW=${dialogueLines.filter((d: any) => d.status === 'NEEDS_REVIEW').length}`);

check('prosody.evidence.layers', prosody.evidenceLevel?.acousticSignal === 'REAL' && prosody.evidenceLevel?.performanceInterpretation === 'DERIVED_FROM_SIGNAL' && prosody.evidenceLevel?.emotionInference === 'NOT_CLAIMED', JSON.stringify(prosody.evidenceLevel));
check('prosody.shot.signals', Array.isArray(prosody.shots) && prosody.shots.length === 13, `shots=${prosody.shots?.length}`);
check('prosody.dialogue.real.signal', prosody.dialogue.length === dialogueLines.length && prosody.dialogue.every((d: any) => d.status === 'REAL_SIGNAL'), `dialogue=${prosody.dialogue.length}`);
check('prosody.has.f0.rms.silence.speechRate', Number.isFinite(prosody.overall?.rmsDb) && Number.isFinite(prosody.overall?.f0MedianHz) && Number.isFinite(prosody.overall?.silenceRatio) && Number.isFinite(prosody.overall?.speechRate), JSON.stringify({ rmsDb: prosody.overall?.rmsDb, f0: prosody.overall?.f0MedianHz, silence: prosody.overall?.silenceRatio, speechRate: prosody.overall?.speechRate }));
check('prosody.emotion.not.claimed', prosody.dialogue.every((d: any) => d.emotion?.status === 'NOT_CLAIMED') && String(prosody.emotionInference?.status) === 'NOT_CLAIMED', 'no emotion label emitted');

check('synthesis.consumed.dialogue', result.analysis?.dialogue?.count === dialogueLines.length && result.analysis?.dialogue?.audioSha256 === dialogue.audio?.sha256, `count=${result.analysis?.dialogue?.count}`);
check('synthesis.consumed.prosody', result.analysis?.prosody?.shotCount === prosody.shots.length && result.analysis?.prosody?.emotionInference === 'NOT_CLAIMED', `shotCount=${result.analysis?.prosody?.shotCount}`);
check('synthesis.validation.audio', result.validation?.dialogueShotMapComplete === true && result.validation?.dialogueTimeInBounds === true && result.validation?.prosodySignalReal === true && result.validation?.emotionNotClaimed === true, JSON.stringify({ map: result.validation?.dialogueShotMapComplete, bounds: result.validation?.dialogueTimeInBounds, signal: result.validation?.prosodySignalReal, emotion: result.validation?.emotionNotClaimed }));
check('controller.counts.dialogue', final.counts?.dialogues === dialogueLines.length && final.counts?.prosodyShots === prosody.shots.length, JSON.stringify(final.counts));
check('controller.gaps.declared', final.status === 'NEEDS_REVIEW' && Array.isArray(final.gaps) && final.gaps.length >= 3, `status=${final.status} gaps=${final.gaps?.length}`);

const auditPath = path.join(run.summary.auditDir, `task-${run.summary.taskId}.json`);
check('audit.record.exists', fs.existsSync(auditPath), auditPath);
if (fs.existsSync(auditPath)) {
  const audit = readJson(auditPath);
  check('audit.record.has.6.steps', Array.isArray(audit.steps) && audit.steps.length === 6, `steps=${audit.steps?.length}`);
}

// 4) 失败分支：无音轨
const noAudioId = 'P0C1_NOAUDIO';
const noAudioDir = path.join(activeRoot, '.director_reverse_lab', noAudioId);
const noAudioVideo = path.join(noAudioDir, 'source.mp4');
fs.mkdirSync(noAudioDir, { recursive: true });
if (!fs.existsSync(noAudioVideo)) {
  execFileSync('ffmpeg', ['-y', '-i', sourceVideo, '-an', '-c', 'copy', noAudioVideo], { stdio: 'ignore' });
}
const noAudioRun = await runReverseSkillPipeline(activeRoot, {
  itemId: noAudioId,
  videoPath: noAudioVideo,
  videoRel: `${noAudioId}/source.mp4`,
  analysisGoal: 'full_film_structure',
});
const noAudioDialogueStep = stepOf(noAudioRun, REVERSE_DIALOGUE_SKILL_ID);
const noAudioDialoguePath = String(noAudioRun.summary.outputs.dialoguePath || '');
const noAudioDoc = noAudioDialoguePath && fs.existsSync(noAudioDialoguePath) ? readJson(noAudioDialoguePath) : null;
check('failure.no_audio.dialogue.insufficient', noAudioDialogueStep?.status === 'INSUFFICIENT_EVIDENCE' && noAudioDoc?.failure === 'NO_AUDIO', `${noAudioDialogueStep?.status} / ${noAudioDoc?.failure}`);
check('failure.no_audio.blocks.synthesis', ['BLOCKED', 'REVIEW_REQUIRED'].includes(noAudioRun.summary.status) && stepOf(noAudioRun, REVERSE_SYNTHESIS_SKILL_ID)?.status !== 'SUCCEEDED', `summary=${noAudioRun.summary.status} synthesis=${stepOf(noAudioRun, REVERSE_SYNTHESIS_SKILL_ID)?.status}`);

// 5) 失败分支：ASR 通道不可用（本地网关 18765 的 audio 路由返回 400）
const badChannelRoot = '/tmp/p0c1_bad_channel';
fs.mkdirSync(badChannelRoot, { recursive: true });
fs.writeFileSync(path.join(badChannelRoot, '.studio_ai_channel.json'), JSON.stringify({
  provider: 'openai-compatible',
  baseUrl: 'http://127.0.0.1:18765/v1',
  apiKey: 'p0c1-test-key',
  enabled: true,
  textModel: 'auto',
}, null, 2));
const prevChannelRoot = process.env.STUDIO_ASR_CHANNEL_ROOT;
const asrDownId = 'P0C1_ASRDN';
const asrDownDir = path.join(activeRoot, '.director_reverse_lab', asrDownId);
const asrDownVideo = path.join(asrDownDir, 'source.mp4');
fs.mkdirSync(asrDownDir, { recursive: true });
if (!fs.existsSync(asrDownVideo)) fs.copyFileSync(sourceVideo, asrDownVideo);
process.env.STUDIO_ASR_CHANNEL_ROOT = badChannelRoot;
let asrDownRun: any;
try {
  asrDownRun = await runReverseSkillPipeline(activeRoot, {
    itemId: asrDownId,
    videoPath: asrDownVideo,
    videoRel: `${asrDownId}/source.mp4`,
    analysisGoal: 'full_film_structure',
  });
} finally {
  if (prevChannelRoot === undefined) delete process.env.STUDIO_ASR_CHANNEL_ROOT;
  else process.env.STUDIO_ASR_CHANNEL_ROOT = prevChannelRoot;
}
const asrDownDialogueStep = stepOf(asrDownRun, REVERSE_DIALOGUE_SKILL_ID);
const asrDownDialoguePath = String(asrDownRun.summary.outputs.dialoguePath || '');
const asrDownDoc = asrDownDialoguePath && fs.existsSync(asrDownDialoguePath) ? readJson(asrDownDialoguePath) : null;
check('failure.asr_unavailable.dialogue.insufficient', asrDownDialogueStep?.status === 'INSUFFICIENT_EVIDENCE' && asrDownDoc?.failure === 'ASR_UNAVAILABLE_OR_EMPTY', `${asrDownDialogueStep?.status} / ${asrDownDoc?.failure}`);
check('failure.asr_unavailable.reason.real', String(asrDownDialogueStep?.reason || '').includes('ASR'), String(asrDownDialogueStep?.reason || ''));

// 6) 失败分支：WAV 损坏（严格走 Dispatcher）
const badWavId = 'P0C1_BADWAV';
const badWavDir = path.join(activeRoot, '.director_reverse_lab', badWavId);
const badWavVideo = path.join(badWavDir, 'source.mp4');
fs.mkdirSync(badWavDir, { recursive: true });
if (!fs.existsSync(badWavVideo)) fs.copyFileSync(sourceVideo, badWavVideo);
const badWavPath = path.join(badWavDir, 'broken_16k.wav');
fs.writeFileSync(badWavPath, 'NOT_A_WAV_FILE');
const badOutDir = path.join(badWavDir, 'skills', `run_badwav_${Date.now()}`);
const badTask = await runDirectorTask({
  taskId: `p0c1_badwav_${Date.now()}`,
  itemId: badWavId,
  taskType: 'p0c1_bad_wav',
  intent: 'verify wav decode failure',
  constraints: ['reverse.prosody'],
  inputs: {
    activeRoot,
    videoPath: badWavVideo,
    videoRel: `${badWavId}/source.mp4`,
    outDir: badOutDir,
    audioWavPath: badWavPath,
    structurePath: String(run.summary.outputs.structurePath || ''),
  },
} as any);
const badProsodyStep = badTask.steps.find((s: any) => s.skillId === REVERSE_PROSODY_SKILL_ID)?.result;
const badProsodyOutput = badProsodyStep?.output as any;
const badProsodyPath = String(badProsodyOutput?.prosodyPath || '');
const badProsodyDoc = badProsodyPath && fs.existsSync(badProsodyPath) ? readJson(badProsodyPath) : null;
check('failure.bad_wav.failed', badProsodyStep?.status === 'FAILED' && badProsodyDoc?.failure === 'WAV_DECODE_FAILED', `${badProsodyStep?.status} / ${badProsodyDoc?.failure}`);

// 汇总
const summary = {
  schemaVersion: 'p0c1.tests.v1',
  generatedAt: new Date().toISOString(),
  projectRoot: process.cwd(),
  activeRoot,
  itemId,
  mainRun: {
    runId: run.summary.runId,
    taskId: run.summary.taskId,
    status: run.summary.status,
    outDir,
    outputs: run.summary.outputs,
    steps: run.summary.steps.map((s: any) => ({ skillId: s.skillId, status: s.status, reason: s.reason, durationMs: s.durationMs })),
  },
  failureRuns: {
    noAudio: { runId: noAudioRun.summary.runId, status: noAudioRun.summary.status, dialogue: noAudioDialogueStep?.status, failure: noAudioDoc?.failure },
    asrUnavailable: { runId: asrDownRun.summary.runId, status: asrDownRun.summary.status, dialogue: asrDownDialogueStep?.status, failure: asrDownDoc?.failure },
    badWav: { status: badTask.finalStatus, prosody: badProsodyStep?.status, failure: badProsodyDoc?.failure },
  },
  checks,
  total: checks.length,
  passed: checks.filter((c) => c.pass).length,
  failed: checks.filter((c) => !c.pass).length,
};
const evidenceDir = path.resolve('docs/evidence/p0c1');
fs.mkdirSync(evidenceDir, { recursive: true });
fs.writeFileSync(path.join(evidenceDir, 'p0c1_tests.json'), JSON.stringify(summary, null, 2));
fs.writeFileSync(path.join(evidenceDir, 'p0c1_run_summary.json'), JSON.stringify(run.summary, null, 2));
console.log(`SUMMARY ${summary.passed}/${summary.total} passed`);
if (summary.failed > 0) process.exitCode = 1;
