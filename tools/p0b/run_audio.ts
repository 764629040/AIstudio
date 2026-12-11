/** P0-B 音频证据 CLI：npx tsx tools/p0b/run_audio.ts --sample .p0b_lab/s1 */
import fs from 'node:fs';
import path from 'node:path';

import { buildAudioEvidence } from '../../server/p0b/audio-evidence.ts';
import type { ShotStructure } from '../../server/p0b/types.ts';

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function main() {
  const dir = path.resolve(arg('sample') || '');
  const structure = JSON.parse(fs.readFileSync(path.join(dir, 'structure.json'), 'utf8')) as ShotStructure;
  const t0 = Date.now();
  const audio = await buildAudioEvidence({
    sampleId: structure.sampleId,
    videoPath: path.join(dir, 'source.mp4'),
    outDir: dir,
    durationSec: structure.durationSec,
    shots: structure.shots,
    hasAudio: structure.hasAudio,
  });
  console.log(
    JSON.stringify(
      {
        sampleId: structure.sampleId,
        hasAudio: structure.hasAudio,
        asrEngine: audio.asr.engine,
        asrAvailable: audio.asr.available,
        segments: audio.asr.segments.length,
        timestampSource: audio.asr.timestampSource,
        prosodyShots: audio.prosody.shots.length,
        evidenceLevel: audio.evidenceLevel,
        failure: audio.asr.failureReason,
        elapsedMs: Date.now() - t0,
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
