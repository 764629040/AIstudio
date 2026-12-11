/**
 * P0-B 离线自动化测试：只测纯函数与结构校验，不依赖网络/模型。
 * 运行：npx tsx tools/p0b/run_p0b_tests.ts
 */
import fs from 'node:fs';
import path from 'node:path';

import { classifyCandidates, buildShots } from '../../server/p0b/shot-structure.ts';
import { buildScenes, signatureDistance } from '../../server/p0b/scene-structure.ts';
import { buildProductionPlan, detectCycles, validateProductionPlan } from '../../server/p0b/production-plan.ts';
import { validateBeats } from '../../server/p0b/understanding.ts';
import type { AudioEvidence, P0bShot, ProductionPlan, ShotStructure } from '../../server/p0b/types.ts';

let pass = 0;
let fail = 0;
const results: Array<{ name: string; ok: boolean; detail: string }> = [];

function check(name: string, ok: boolean, detail = '') {
  results.push({ name, ok, detail });
  if (ok) pass++;
  else fail++;
}

const sig = (r: number, g: number, b: number, lum = 0.5) => {
  const a = new Array(28).fill(0);
  for (let i = 0; i < 9; i++) {
    a[i * 3] = r;
    a[i * 3 + 1] = g;
    a[i * 3 + 2] = b;
  }
  a[27] = lum;
  return a;
};

function makeStructure(count = 6): ShotStructure {
  const shots: P0bShot[] = [];
  for (let i = 0; i < count; i++) {
    shots.push({
      shotId: `S${String(i + 1).padStart(2, '0')}`,
      index: i + 1,
      startSec: i * 2,
      endSec: (i + 1) * 2,
      durationSec: 2,
      startFrame: i * 60,
      endFrame: (i + 1) * 60,
      inBoundary: i === 0 ? 'start' : 'hard_cut',
      outBoundary: i === count - 1 ? 'end' : 'hard_cut',
      sceneId: null,
      flags: [],
      visualSignature: i < 3 ? sig(0.8, 0.1, 0.1) : sig(0.1, 0.2, 0.8),
      keyframeRels: [`lab/shots/S${String(i + 1).padStart(2, '0')}_mid.jpg`],
      absorbedCandidateIndexes: [],
      mergeNotes: [],
    });
  }
  const durationSec = count * 2;
  return {
    sampleId: 'synthetic',
    sourceRel: 'source.mp4',
    durationSec,
    fps: 30,
    frameCount: count * 60,
    width: 720,
    height: 1280,
    hasAudio: false,
    analysis: {
      generatedAt: new Date().toISOString(),
      candidateCount: 0,
      confirmedCutCount: 0,
      needsReviewCount: 0,
      rejectedMotionCount: 0,
      candidates: [],
      confirmedBoundaries: [],
      reviewBoundaries: [],
    },
    shots,
    coverage: {
      coveredSec: durationSec,
      durationSec,
      gapSec: 0,
      overlapSec: 0,
      coversFullTimeline: true,
      veryShortShotCount: 0,
      minShotSec: 2,
      maxShotSec: 2,
      avgShotSec: 2,
    },
    validation: { pass: true, checks: [] },
  };
}

const emptyAudio: AudioEvidence = {
  sampleId: 'synthetic',
  audioRel: '',
  audioSha256: '',
  audioBytes: 0,
  durationSec: 12,
  asr: { available: false, engine: 'none', timestampSource: 'unknown', segments: [], failureReason: '无音轨' },
  prosody: { method: 'none', shots: [] },
  evidenceLevel: { transcriptText: 'BLOCKED', wordTimestamps: 'NONE', prosodySignals: 'BLOCKED', emotionInference: 'NOT_CLAIMED' },
};

async function main() {
  // 1. 边界三分类
  const points = [
    { timeSec: 10, sceneScore: 0.5, scdetScore: 0 },
    { timeSec: 20.0, sceneScore: 0.12, scdetScore: 0 },
    { timeSec: 20.04, sceneScore: 0.15, scdetScore: 0 },
    { timeSec: 20.08, sceneScore: 0.18, scdetScore: 0 },
    { timeSec: 30, sceneScore: 0.09, scdetScore: 0 },
    { timeSec: 40, sceneScore: 0.2, scdetScore: 0 },
  ];
  const cands = classifyCandidates(points);
  const hard = cands.find((c) => Math.abs(c.timeSec - 10) < 0.01);
  const gradual = cands.find((c) => Math.abs(c.timeSec - 20.08) < 0.3);
  const motion = cands.find((c) => Math.abs(c.timeSec - 30) < 0.01);
  const review = cands.find((c) => Math.abs(c.timeSec - 40) < 0.01);
  check('硬切被确认', hard?.decision === 'confirmed_cut' && hard.kind === 'hard_cut', JSON.stringify(hard));
  check('叠化被识别为 gradual_transition', gradual?.kind === 'gradual_transition' && gradual.decision === 'confirmed_cut', JSON.stringify(gradual));
  check('运动候选不进入确认边界', motion?.decision === 'rejected_motion', JSON.stringify(motion));
  check('模糊边界保留 needs_review', review?.decision === 'needs_review', JSON.stringify(review));

  // 2. 时间轴覆盖 + 短镜头保留
  const shotsBuild = buildShots(60, 30, [
    { timeSec: 10, sceneScore: 0.5, scdetScore: 20, kind: 'hard_cut', decision: 'confirmed_cut', confidence: 0.9, basis: 't' },
    { timeSec: 10.15, sceneScore: 0.4, scdetScore: 18, kind: 'hard_cut', decision: 'confirmed_cut', confidence: 0.8, basis: 't' },
    { timeSec: 30, sceneScore: 0.45, scdetScore: 15, kind: 'hard_cut', decision: 'confirmed_cut', confidence: 0.9, basis: 't' },
  ], []);
  check('镜头覆盖完整时间轴', shotsBuild.coverage.coversFullTimeline && Math.abs(shotsBuild.coverage.coveredSec - 60) < 0.01, JSON.stringify(shotsBuild.coverage));
  check('短镜头保留并标记', shotsBuild.shots.some((s) => s.durationSec < 0.2 && s.flags.includes('very_short')), JSON.stringify(shotsBuild.shots.map((s) => s.durationSec)));

  // 3. 场景层：同址归并 / 换景拆分 / 短场景不强并
  const structure = makeStructure(6);
  const scenes = buildScenes(structure);
  check('同址镜头归入同一场景', scenes.scenes[0].shotIds.length === 3, JSON.stringify(scenes.scenes.map((s) => s.shotIds)));
  check('换景被拆开', scenes.scenes.length === 2, JSON.stringify(scenes.scenes.map((s) => s.shotIds)));
  check('视觉无法命名地点时保持 UNKNOWN', scenes.scenes.every((s) => s.location.value === 'UNKNOWN'));

  const shortScene = makeStructure(5);
  shortScene.shots[2].visualSignature = sig(0.9, 0.9, 0.1);
  shortScene.shots[2].durationSec = 0.4;
  shortScene.shots[2].endSec = shortScene.shots[2].startSec + 0.4;
  const shortScenes = buildScenes(shortScene);
  check('超短异色场景不强行归并（单独成景）', shortScenes.scenes.length === 3 && shortScenes.scenes[1].shotIds.length === 1, JSON.stringify(shortScenes.scenes.map((s) => [s.shotIds, s.status])));

  // 4. Freestyle scene distance
  check('相同指纹距离为 0', signatureDistance(sig(0.5, 0.5, 0.5), sig(0.5, 0.5, 0.5)) === 0);

  // 5. ProductionPlan：顺序分离 / DAG / 校验
  const plan = buildProductionPlan({ structure, scenes: scenes.scenes, audio: emptyAudio, understanding: null });
  check('storyOrder 连续唯一', plan.validation.checks.find((c) => c.id === 'story_order_unique')?.pass === true);
  check('generationOrder 连续唯一', plan.validation.checks.find((c) => c.id === 'generation_order_unique')?.pass === true);
  check('叙事顺序 ≠ 生产顺序', plan.validation.checks.find((c) => c.id === 'orders_separated')?.pass === true, `${plan.storyOrder} vs ${plan.generationOrder}`);
  check('依赖图无环', plan.validation.cycles.length === 0);
  check('计划整体校验通过', plan.validation.pass, JSON.stringify(plan.validation.checks.filter((c) => !c.pass)));
  check('每个任务都有失败影响', plan.generationTasks.every((t) => t.failureImpact.length > 0 || t.unlocks.length === 0));

  // 6. 失败探针：环 + 缺资产
  const cyclic: ProductionPlan = JSON.parse(JSON.stringify(plan));
  cyclic.generationTasks[0].dependsOn = [cyclic.generationTasks[1].taskId];
  cyclic.generationTasks[1].dependsOn = [cyclic.generationTasks[0].taskId];
  check('循环依赖被识别', detectCycles(cyclic.generationTasks).length > 0, JSON.stringify(detectCycles(cyclic.generationTasks)));

  const missing: ProductionPlan = JSON.parse(JSON.stringify(plan));
  missing.assets = missing.assets.filter((a) => a.kind !== 'character_ref');
  for (const t of missing.generationTasks) t.dependsOn = t.dependsOn.filter((d) => !d.startsWith('A_C'));
  const mv = validateProductionPlan(missing);
  check('缺人物资产被识别', mv.missingAssets.length > 0, JSON.stringify({ assets: missing.assets.map((a) => a.kind), deps: missing.generationTasks.filter((t) => t.kind === 'shot').map((t) => t.dependsOn), missing: mv.missingAssets }));

  // 7. 理解结果校验：伪造帧引用会被剔除
  const raw = {
    beats: [
      {
        beatId: 'B01',
        startSec: 0,
        endSec: 4,
        whatHappens: '测试事件',
        characters: [],
        goals: 'UNKNOWN',
        conflict: 'NONE',
        dialogueLiteral: '无',
        dialogueInContext: 'UNKNOWN',
        expressionType: 'unknown',
        tone: 'UNKNOWN',
        emotion: 'UNKNOWN',
        toneTimeline: [],
        evidence: { shotIds: ['S99'], frameRels: ['not/exist.jpg'], asrIds: ['A99'] },
        uncertainties: [],
        confidence: 0.4,
      },
    ],
  };
  const blocks = [{ blockId: 'B01', startSec: 0, endSec: 4, shotIds: ['S01'], frames: ['lab/shots/S01_mid.jpg'] }];
  const v = validateBeats(raw, { structure, audio: emptyAudio, blocks, labDir: '/tmp' });
  check('伪造 shot/frame/asr 引用被剔除', v.beats[0].evidence.frameRels.length === 0 && v.beats[0].evidence.shotIds.length === 0, JSON.stringify(v.beats[0].evidence));

  const report = {
    generatedAt: new Date().toISOString(),
    pass,
    fail,
    results,
  };
  fs.mkdirSync('docs/evidence/p0b', { recursive: true });
  fs.writeFileSync('docs/evidence/p0b/p0b_unit_tests.json', JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify({ pass, fail, failed: results.filter((r) => !r.ok) }, null, 2));
  if (fail) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
