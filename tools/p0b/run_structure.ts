/**
 * P0-B 结构还原 CLI：对单个测试样本跑真实镜头检测。
 * 用法：npx tsx tools/p0b/run_structure.ts --sample .p0b_lab/s2 --out .p0b_lab/s2
 */
import fs from 'node:fs';
import path from 'node:path';

import { detectShotStructure } from '../../server/p0b/shot-structure.ts';

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function main() {
  const sampleDir = path.resolve(arg('sample') || '');
  if (!fs.existsSync(sampleDir)) throw new Error(`样本目录不存在：${sampleDir}`);
  const outDir = path.resolve(arg('out') || sampleDir);
  const source = path.join(sampleDir, 'source.mp4');
  if (!fs.existsSync(source)) throw new Error(`缺少 ${source}`);
  const sampleId = path.basename(sampleDir);
  const t0 = Date.now();
  const { structure, probe } = await detectShotStructure(source, sampleId, outDir);
  console.log(
    JSON.stringify(
      {
        sampleId,
        sha256: probe.sha256,
        durationSec: probe.durationSec,
        fps: probe.fps,
        shots: structure.shots.length,
        candidates: structure.analysis.candidateCount,
        confirmed: structure.analysis.confirmedCutCount,
        review: structure.analysis.needsReviewCount,
        motion: structure.analysis.rejectedMotionCount,
        coverage: structure.coverage,
        validation: structure.validation.pass,
        elapsedMs: Date.now() - t0,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
