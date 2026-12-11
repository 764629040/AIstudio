/**
 * 阶段 B 重评估脚本：7 条真实视频 × 独立人工标注。
 *
 * 原则：
 * - 不覆盖 tools/l2/output/accuracy.json 与任何历史 L2 记录。
 * - 先尝试通过剧情理解 Skill 跑新鲜分析；AI 通道不可用时如实记 BLOCKED，
 *   不得修改统计口径、删除困难样本或降低验收要求制造 PASS。
 * - 离线部分：读取既有 L2 持久化记录（只读），与标注集比对，作为基线快照。
 *
 * 运行：npx tsx tools/director/evaluate_stage2.ts
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateL2 } from '../../server/l2/l2-evaluate.ts';
import { loadL1Analysis } from '../../server/l2/l1-reader.ts';
import { latestL2Analysis } from '../../server/l2/l2-store.ts';
import type { L2EvaluationInput } from '../../server/l2/l2-evaluate.ts';
import { storyUnderstandingManifest } from '../../server/director/skills/story-understanding.skill.ts';
import type { L2AnalysisRecord } from '../../server/l2/l2-schema.ts';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DRAMA_ROOT = '/Volumes/SD/VSCode/豆包/AI 短剧';
const ANNOTATION_FILE = path.join(PROJECT_ROOT, 'tools', 'l2', 'testset', 'annotations.json');
const OUTPUT_DIR = path.join(PROJECT_ROOT, 'tools', 'director', 'output');

async function preflightChannel(): Promise<{ reachable: boolean; reason: string }> {
  try {
    const { callStudioTextAI } = await import('../../server/ai-channel.ts');
    await callStudioTextAI({
      activeRoot: DRAMA_ROOT,
      systemInstruction: 'ping',
      prompt: 'ping',
      jsonMode: false,
    });
    return { reachable: true, reason: '通道可达' };
  } catch (err) {
    return { reachable: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

async function main(): Promise<void> {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const annotations = JSON.parse(fs.readFileSync(ANNOTATION_FILE, 'utf8')) as {
    toleranceSec: number;
    videos: { sourceVideoId: string; segments: unknown[]; relations: unknown[] }[];
  };

  const channel = await preflightChannel();

  const predictions: Record<string, L2AnalysisRecord> = {};
  const l1ShotPools: Record<string, string[]> = {};
  const videoReports: Array<Record<string, unknown>> = [];

  for (const video of annotations.videos) {
    const id = video.sourceVideoId;

    // 1) 新鲜剧情理解 Skill 运行（不落盘）
    let freshRun: Record<string, unknown>;
    try {
      const manifest = storyUnderstandingManifest();
      const result = await manifest.handler!({
        activeRoot: DRAMA_ROOT,
        itemId: id,
        taskId: `stage2-eval-${id}`,
        inputs: { sourceVideoId: id, persist: false },
        upstream: {},
      });
      freshRun = {
        status: result.status,
        reason: result.reason,
        confidence: result.confidence,
        evidenceCount: result.evidence.length,
      };
    } catch (err) {
      freshRun = { status: 'FAILED', reason: err instanceof Error ? err.message : String(err) };
    }

    // 2) 既有基线记录（只读快照，不覆盖）
    let baseline: Record<string, unknown> = { available: false };
    try {
      const record = latestL2Analysis(DRAMA_ROOT, id);
      if (record) {
        predictions[id] = record;
        baseline = {
          available: true,
          analysisId: record.analysisId,
          version: record.version,
          segmentCount: record.segments.length,
          relationCount: record.relations.length,
        };
      }
      const l1 = loadL1Analysis(PROJECT_ROOT, id);
      l1ShotPools[id] = l1.shots.map((s) => s.shotId);
    } catch (err) {
      baseline = { available: false, reason: err instanceof Error ? err.message : String(err) };
    }

    videoReports.push({ sourceVideoId: id, freshRun, baseline });
    console.log(`${id}: fresh=${freshRun.status} baseline=${JSON.stringify(baseline)}`);
  }

  // 3) 离线基线指标（既有记录 vs 标注集；口径与阶段 1 评估一致，不调整）
  const evaluation = evaluateL2(annotations as unknown as L2EvaluationInput, predictions, l1ShotPools);

  const realMediaPass = videoReports.every((v) => (v.freshRun as { status: string }).status === 'SUCCEEDED');
  const report = {
    generatedAt: new Date().toISOString(),
    environment: channel,
    realMediaAiValidation: realMediaPass ? 'PASS' : 'BLOCKED',
    note: '新鲜剧情理解全部成功前，真实媒体验收不得判 PASS；基线指标仅为历史快照，不计入本阶段验收。',
    videos: videoReports,
    baselineOverall: evaluation.overall,
    baselineByVideo: evaluation.byVideo,
  };

  fs.writeFileSync(
    path.join(OUTPUT_DIR, 'stage2_evaluation.json'),
    JSON.stringify(report, null, 2),
    'utf8',
  );
  console.log('\n基线总体指标：', JSON.stringify(evaluation.overall, null, 2));
  console.log(`真实媒体验收：${report.realMediaAiValidation}`);
}

main().catch((err) => {
  console.error('评估脚本异常：', err);
  process.exit(1);
});
