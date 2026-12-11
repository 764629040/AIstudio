/**
 * 局部 AI 导演 · 修改后跨字段一致性复核（阶段三批 2 · P0）。
 *
 * 定位：shot-prompt-revision 的下游技能，不产出可用提示词。
 * - 读取本次修改后的目标字段，与同一镜头的其他字段做语义比对；
 * - 发现冲突时只给「问题 + 影响 + 建议」，是否修改另一字段由用户另行确认；
 * - 通道不可用时返回 INSUFFICIENT_EVIDENCE，绝不伪造「未发现问题」。
 */

import { SHOT_REVISION_SKILL_ID, type ShotRevisionProposal } from './shot-revision.skill.ts';
import { runConsistencyAI, type ConsistencyReport } from './consistency-core.ts';
import type { SkillExecutionContext, SkillManifest, SkillResult } from '../skill-types.ts';

export const CROSSFIELD_SKILL_ID = 'executable:shot-crossfield-check';

const VERSION = '1.0.0';

function envelope(status: SkillResult['status'], reason: string, extra: Partial<SkillResult> = {}): SkillResult {
  return {
    status,
    skillId: CROSSFIELD_SKILL_ID,
    version: VERSION,
    reason,
    inputSummary: { keys: ['shot', 'targetPrompt', 'revisedPrompt'], sources: ['当前镜头', '目标字段', '上游修订方案'] },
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
  const target = (inputs.targetPrompt === 'static' ? 'static' : 'dynamic') as 'static' | 'dynamic';
  const upstreamRevision = ctx.upstream[SHOT_REVISION_SKILL_ID] as ShotRevisionProposal | undefined;

  if (!shot || typeof shot !== 'object') {
    return envelope('FAILED', '缺少当前镜头上下文，无法复核跨字段一致性');
  }
  if (!upstreamRevision?.revisedPrompt) {
    return envelope('INSUFFICIENT_EVIDENCE', '上游修订技能未产出可用方案，无法复核跨字段一致性');
  }

  const originalText = String(
    target === 'static' ? shot.imagePrompt ?? '' : shot.copyReadyPrompt ?? shot.videoPrompt ?? '',
  );

  let report: ConsistencyReport;
  try {
    report = await runConsistencyAI(String(inputs.activeRoot ?? ctx.activeRoot), {
      mode: 'post_revision',
      target,
      shot,
      neighbors: (inputs.neighbors as Record<string, unknown>[]) ?? [],
      workContext: (inputs.workContext as Record<string, unknown>) ?? {},
      originalText,
      revisedText: upstreamRevision.revisedPrompt,
      requestText: String(inputs.requestText ?? ''),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return envelope('INSUFFICIENT_EVIDENCE', `跨字段一致性判断失败：${reason}`, {
      evidence: [],
      confidence: 0,
    });
  }

  const needsHuman = report.overall !== 'CONSISTENT';
  const fields = new Set<string>();
  for (const f of report.findings) for (const x of f.fields) fields.add(x);

  return {
    status: 'SUCCEEDED',
    skillId: CROSSFIELD_SKILL_ID,
    version: VERSION,
    reason: report.clean
      ? '本次修改未发现跨字段冲突'
      : `本次修改可能影响 ${report.findings.length} 处其他字段表述，已给出建议，未擅自修改`,
    inputSummary: {
      keys: ['shot', 'targetPrompt', 'revisedPrompt'],
      sources: ['当前镜头', '目标字段', '上游修订方案'],
    },
    output: report,
    evidence: [...fields].slice(0, 6),
    confidence: report.overall === 'INSUFFICIENT_EVIDENCE' ? 0.25 : 0.6,
    humanReview: needsHuman
      ? { required: true, state: 'pending', note: '跨字段一致性存在需要人工判断的表述' }
      : { required: false, state: 'not_required' },
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 0,
  };
}

export function crossfieldCheckManifest(): SkillManifest {
  return {
    skillId: CROSSFIELD_SKILL_ID,
    name: '修改后跨字段一致性复核',
    version: VERSION,
    zone: 'executable',
    responsibility: '在单镜头提示词修订完成后，语义比对该镜头其他字段是否变成旧状态残留，只报告问题与建议。',
    tags: ['shot_crossfield', 'static', 'dynamic'],
    inputs: {
      shot: { type: 'object', required: true, description: '当前镜头完整字段' },
      targetPrompt: { type: 'string', required: true, description: '本次修改的目标字段 static|dynamic' },
      requestText: { type: 'string', required: false, description: '用户原话' },
      neighbors: { type: 'array', required: false, description: '相邻镜头上下文' },
      workContext: { type: 'object', required: false, description: '作品级创作上下文' },
    },
    outputs: {
      report: { type: 'object', required: true, description: '一致性报告（问题/影响/建议）' },
    },
    dependsOn: [SHOT_REVISION_SKILL_ID],
    status: 'active',
    source: { kind: 'builtin', ref: 'server/director/skills/crossfield-check.skill.ts' },
    handler: handle,
  };
}
