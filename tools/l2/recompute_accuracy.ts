/**
 * 离线重算 L2 评估：读取 tools/l2/output/<id>/l2.json 作为预测，与人工标注比对。
 * 不调用 AI、不落盘新分析；用于在评估口径调整后复核准确率。
 *
 * 运行：npx tsx tools/l2/recompute_accuracy.ts
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateL2 } from '../../server/l2/l2-evaluate.ts';
import { loadL1Analysis } from '../../server/l2/l1-reader.ts';
import type { L2AnalysisRecord } from '../../server/l2/l2-schema.ts';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ANNOTATION_FILE = path.join(PROJECT_ROOT, 'tools', 'l2', 'testset', 'annotations.json');
const OUTPUT_DIR = path.join(PROJECT_ROOT, 'tools', 'l2', 'output');

function main(): void {
  const annotations = JSON.parse(fs.readFileSync(ANNOTATION_FILE, 'utf8'));
  const predictions: Record<string, L2AnalysisRecord> = {};
  const l1ShotPools: Record<string, string[]> = {};

  for (const video of annotations.videos) {
    const id = video.sourceVideoId;
    const recordFile = path.join(OUTPUT_DIR, id, 'l2.json');
    if (!fs.existsSync(recordFile)) continue;
    predictions[id] = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
    const l1 = loadL1Analysis(PROJECT_ROOT, id);
    l1ShotPools[id] = l1.shots.map((s) => s.shotId);
  }

  const evaluation = evaluateL2(annotations, predictions, l1ShotPools);
  const report = {
    generatedAt: new Date().toISOString(),
    mode: 'offline-recompute',
    videoStatus: Object.fromEntries(
      annotations.videos.map((v: { sourceVideoId: string }) => [
        v.sourceVideoId,
        predictions[v.sourceVideoId] ? { status: 'ok' } : { status: 'blocked', error: '无落盘记录' },
      ]),
    ),
    overall: evaluation.overall,
    byVideo: evaluation.byVideo,
  };
  fs.writeFileSync(path.join(OUTPUT_DIR, 'accuracy.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(evaluation.overall, null, 2));
  for (const v of evaluation.byVideo) {
    console.log(
      v.sourceVideoId,
      `tp/fn/fp=${v.boundary.tp}/${v.boundary.fn}/${v.boundary.fp}`,
      `bias=${v.boundary.meanBiasSec}`,
      `assocF1=${v.association.meanShotF1}`,
      `rel=${v.relation.accuracy}`,
      `invalid=${v.invalidShotRefs}`,
    );
  }
}

main();
