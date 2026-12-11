/**
 * 分片剧情理解 Skill（E1-B）。
 *
 * 只是 `server/director/work-model-extract.ts` 的注册表外壳：
 * 分片计划、预算门、真实调用、审计、断点恢复都在核心模块，避免两份实现分叉。
 *
 * 入参：
 * - basePath：E1-A 确定性底座 JSON 路径
 * - outDir：本片账本与分片产物目录（不得指向作品目录）
 * - resume：是否增量补片
 */

import { extractE1ADeterministicBase, type E1ADeterministicBase } from '../work-model-deterministic.ts';
import {
  E1B_SKILL_ID,
  E1B_SKILL_VERSION,
  runWorkModelExtract,
  type ExtractRunLedger,
} from '../work-model-extract.ts';
import { failResult, succeedResult } from '../skill-runtime.ts';
import type { SkillExecutionContext, SkillManifest, SkillResult } from '../skill-types.ts';
import fs from 'node:fs';

export function workModelExtractManifest(): SkillManifest {
  return {
    skillId: E1B_SKILL_ID,
    name: '分片剧情理解（WorkModel 分片）',
    version: E1B_SKILL_VERSION,
    zone: 'executable',
    responsibility: '按 CLIP/镜头边界分片，逐片做真实 AI 理解，产出带 provenance 与审计的 WorkModel 片段',
    tags: ['work-model-extract', 'work-model', 'chunked-understanding'],
    inputs: {
      basePath: { type: 'string', required: true, description: 'E1-A 确定性底座 JSON 路径' },
      outDir: { type: 'string', required: true, description: '分片产物与账本输出目录' },
      resume: { type: 'boolean', required: false, description: '增量补片' },
    },
    outputs: {
      ledger: { type: 'object', required: true, description: '逐片审计账本' },
    },
    dependsOn: [],
    status: 'active',
    source: { kind: 'builtin', ref: 'server/director/work-model-extract.ts' },
    handler: async (ctx: SkillExecutionContext): Promise<SkillResult> => {
      const manifest = workModelExtractManifest();
      const basePath = String(ctx.inputs.basePath ?? '');
      const outDir = String(ctx.inputs.outDir ?? '');
      let base: E1ADeterministicBase;
      try {
        base = fs.existsSync(basePath)
          ? (JSON.parse(fs.readFileSync(basePath, 'utf8')) as E1ADeterministicBase)
          : extractE1ADeterministicBase(ctx.activeRoot, ctx.itemId);
      } catch (err) {
        return failResult(manifest, `底座不可用：${err instanceof Error ? err.message : String(err)}`, 'BASE_UNAVAILABLE', 1);
      }
      try {
        const ledger: ExtractRunLedger = await runWorkModelExtract({
          activeRoot: ctx.activeRoot,
          itemId: ctx.itemId,
          base,
          outDir,
          resume: Boolean(ctx.inputs.resume),
        });
        const okChunks = ledger.chunks.filter((c) => c.status === 'SUCCEEDED');
        const badChunks = ledger.chunks.filter((c) => c.status !== 'SUCCEEDED');
        const result = succeedResult(manifest, {
          output: ledger,
          evidence: okChunks.map((c) => `${c.chunkId}:${c.outputPath ?? 'ledger'}`),
          confidence: okChunks.length ? Math.min(0.95, 0.6 + 0.3 * (okChunks.length / ledger.chunks.length)) : 0,
          reason: `分片 ${okChunks.length}/${ledger.chunks.length} 成功，模型 ${okChunks[0]?.modelRef ?? '未知'}`,
          humanReview: { required: true, state: 'pending', note: 'AI 语义结论需人工复核' },
        });
        result.modelRef = okChunks[0]?.modelRef;
        if (badChunks.length) result.reason += `；失败/跳过：${badChunks.map((c) => `${c.chunkId}(${c.status})`).join(', ')}`;
        return result;
      } catch (err) {
        return failResult(manifest, err instanceof Error ? err.message : String(err), 'EXTRACT_FAILED', 1);
      }
    },
  };
}
