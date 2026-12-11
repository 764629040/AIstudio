/**
 * P0-B 单样本全链路：
 *   镜头结构 → 场景层 → 音频证据 → 导演理解（可选本机 agy 通道）→ ProductionPlan
 *
 * 用法：
 *   npx tsx tools/p0b/run_sample.ts --sample .p0b_lab/s1 [--understanding agy|off]
 */
import fs from 'node:fs';
import path from 'node:path';

import { detectShotStructure, ensureShotKeyframes } from '../../server/p0b/shot-structure.ts';
import { buildScenes } from '../../server/p0b/scene-structure.ts';
import { buildAudioEvidence } from '../../server/p0b/audio-evidence.ts';
import { runUnderstanding } from '../../server/p0b/understanding.ts';
import { buildProductionPlan } from '../../server/p0b/production-plan.ts';
import { generateWithAgy } from './agy-channel.ts';
import type { ShotStructure, SceneStructure, AudioEvidence, UnderstandingResult } from '../../server/p0b/types.ts';

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

function readOr<T>(file: string): T | null {
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

async function main() {
  const labDir = path.resolve(arg('sample') || '');
  if (!fs.existsSync(path.join(labDir, 'source.mp4'))) throw new Error(`缺少 ${labDir}/source.mp4`);
  const sampleId = path.basename(labDir);
  const mode = arg('understanding') || 'off';

  const forceStructure = arg('structure') === 'force';
  let structure = forceStructure ? null : readOr<ShotStructure>(path.join(labDir, 'structure.json'));
  if (!structure) {
    structure = (await detectShotStructure(path.join(labDir, 'source.mp4'), sampleId, labDir)).structure;
    console.log('[structure] 新检测完成');
  } else {
    console.log('[structure] 复用已有结果');
  }

  const repaired = await ensureShotKeyframes(path.join(labDir, 'source.mp4'), structure.shots, path.join(labDir, 'shots'), `${sampleId}/shots`);
  if (repaired) {
    fs.writeFileSync(path.join(labDir, 'structure.json'), JSON.stringify(structure, null, 2), 'utf8');
    console.log(`[keyframes] 补齐 ${repaired} 个缺失镜头帧`);
  }

  const sceneStructure: SceneStructure = buildScenes(structure);
  fs.writeFileSync(path.join(labDir, 'scenes.json'), JSON.stringify(sceneStructure, null, 2), 'utf8');
  // 场景归属写回结构文件，保证镜头表与场景表可交叉回溯
  fs.writeFileSync(path.join(labDir, 'structure.json'), JSON.stringify(structure, null, 2), 'utf8');
  console.log(`[scenes] ${sceneStructure.scenes.length} 个场景，校验 ${sceneStructure.validation.pass ? 'PASS' : 'FAIL'}`);

  let audio = readOr<AudioEvidence>(path.join(labDir, 'audio_evidence.json'));
  if (!audio) {
    audio = await buildAudioEvidence({
      sampleId,
      videoPath: path.join(labDir, 'source.mp4'),
      outDir: labDir,
      durationSec: structure.durationSec,
      shots: structure.shots,
      hasAudio: structure.hasAudio,
    });
    console.log(`[audio] ASR ${audio.asr.segments.length} 段，${audio.asr.engine}`);
  } else {
    console.log('[audio] 复用已有结果');
  }

  let understanding = readOr<UnderstandingResult>(path.join(labDir, 'understanding.json'));
  if (mode === 'agy') {
    understanding = await runUnderstanding({
      structure,
      scenes: sceneStructure.scenes,
      audio,
      labDir,
      generate: (prompt) => generateWithAgy(prompt, path.dirname(labDir)),
    });
    console.log(`[understanding] ${understanding.status} / ${understanding.beats.length} beats / ${understanding.engine}`);
  } else if (!understanding) {
    understanding = null;
  }

  const plan = buildProductionPlan({ structure, scenes: sceneStructure.scenes, audio, understanding });
  fs.writeFileSync(path.join(labDir, 'production_plan.json'), JSON.stringify(plan, null, 2), 'utf8');

  console.log(
    JSON.stringify(
      {
        sampleId,
        durationSec: structure.durationSec,
        shots: structure.shots.length,
        scenes: sceneStructure.scenes.length,
        asrSegments: audio.asr.segments.length,
        understanding: understanding ? { status: understanding.status, beats: understanding.beats.length, engine: understanding.engine } : null,
        plan: {
          storyShots: plan.storyShots.length,
          tasks: plan.generationTasks.length,
          assets: plan.assets.length,
          validation: plan.validation.pass,
          cycles: plan.validation.cycles.length,
          missing: plan.validation.missingAssets.length + plan.validation.missingInputs.length,
          maxParallelWidth: plan.metrics.maxParallelWidth,
          gaps: plan.gaps,
        },
      },
      null,
      2,
    ),
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
