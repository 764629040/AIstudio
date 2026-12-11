/**
 * 局部 AI 导演 · 独立一致性检查技能（阶段三批 2 · P1）。
 *
 * 与「修改技能」的根本区别：
 * - 不产出 revisedPrompt，也不要求产出可用提示词；
 * - 不创建提案、不写作品、不产生版本快照；
 * - 结论可以（而且经常应该）是「本次检查未发现明显问题」。
 *
 * 这让「用户只要检查」不再需要伪装成一次修改。
 */

import { runConsistencyAI, type ConsistencyReport } from './consistency-core.ts';
import type { SkillExecutionContext, SkillManifest, SkillResult } from '../skill-types.ts';

export const CONSISTENCY_CHECK_SKILL_ID = 'executable:shot-consistency-check';

const VERSION = '1.0.0';

function envelope(status: SkillResult['status'], reason: string, extra: Partial<SkillResult> = {}): SkillResult {
  return {
    status,
    skillId: CONSISTENCY_CHECK_SKILL_ID,
    version: VERSION,
    reason,
    inputSummary: { keys: ['shot', 'checkTarget'], sources: ['当前镜头', '本次检查范围'] },
    evidence: [],
    confidence: 0,
    humanReview: { required: false, state: 'not_required' },
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 0,
    ...extra,
  };
}

async function handle(ctx: SkillExecutionContext): Promise<SkillResult> {
  const inputs = ctx.inputs as Record<string, unknown>;
  const shot = inputs.shot as Record<string, unknown> | undefined;
  if (!shot || typeof shot !== 'object') {
    return envelope('FAILED', '缺少当前镜头上下文，无法执行一致性检查');
  }

  const checkTarget = inputs.checkTarget === 'dynamic' ? 'dynamic' : 'static';

  let report: ConsistencyReport;
  try {
    report = await runConsistencyAI(String(inputs.activeRoot ?? ctx.activeRoot), {
      mode: 'check_only',
      target: checkTarget,
      shot,
      neighbors: (inputs.neighbors as Record<string, unknown>[]) ?? [],
      workContext: (inputs.workContext as Record<string, unknown>) ?? {},
      requestText: String(inputs.requestText ?? ''),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return envelope('INSUFFICIENT_EVIDENCE', `一致性检查未能完成：${reason}`);
  }

  return {
    status: 'SUCCEEDED',
    skillId: CONSISTENCY_CHECK_SKILL_ID,
    version: VERSION,
    reason: report.clean ? '本次检查未发现明显问题' : `发现 ${report.findings.length} 处一致性问题`,
    inputSummary: {
      keys: ['shot', 'checkTarget', 'requestText'],
      sources: ['当前镜头', '检查范围', '用户原话'],
    },
    output: report,
    evidence: (report.checkedFields.length ? report.checkedFields : ['imagePrompt', 'copyReadyPrompt']).slice(0, 6),
    confidence: report.overall === 'INSUFFICIENT_EVIDENCE' ? 0.25 : 0.6,
    humanReview:
      report.overall === 'CONFLICT' || report.overall === 'POTENTIAL_CONFLICT'
        ? { required: true, state: 'pending', note: '检查结果建议人工确认后再决定是否修改' }
        : { required: false, state: 'not_required' },
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 0,
  };
}

export function consistencyCheckManifest(): SkillManifest {
  return {
    skillId: CONSISTENCY_CHECK_SKILL_ID,
    name: '单镜头一致性检查（只读）',
    version: VERSION,
    zone: 'executable',
    responsibility: '只读检查单镜头内静态/动态/画面描述/对白的一致性，不生成修订提示词，不写作品。',
    tags: ['shot_check', 'check_only'],
    inputs: {
      shot: { type: 'object', required: true, description: '当前镜头完整字段' },
      requestText: { type: 'string', required: false, description: '用户检查要求' },
      checkTarget: { type: 'string', required: false, description: '检查关注字段 static|dynamic' },
      neighbors: { type: 'array', required: false, description: '相邻镜头上下文' },
      workContext: { type: 'object', required: false, description: '作品级创作上下文' },
    },
    outputs: {
      report: { type: 'object', required: true, description: '一致性检查报告（无修订提示词）' },
    },
    dependsOn: [],
    status: 'active',
    source: { kind: 'builtin', ref: 'server/director/skills/consistency-check.skill.ts' },
    handler: handle,
  };
}
