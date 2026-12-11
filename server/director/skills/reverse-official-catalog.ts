/**
 * P0-C · 官方反推技能目录（第一批 9 项的完整契约）。
 *
 * 已实现并接入调度的 9 项在各自 skill 文件中注册；本文件只登记
 * 仍缺展示级视听语言判断、尚未实现执行器的 1 项。
 * 它状态为 disabled，能被发现，但不会被调度器当成可执行能力。
 *
 * P0-C3 已把人物连续性从 disabled 契约升级为真实技能；这里不再保留其占位。
 *
 * 注意：不能把 default 区 17 个导演 Markdown 冒充反推内置技能；
 * 这些条目的 domain 明确为 reverse-analysis，source 为 builtin。
 */

import type { SkillManifest } from '../skill-types.ts';

const VERSION = '0.1.0';
const DOMAIN = 'reverse-analysis';

function blockedManifest(params: {
  skillId: string;
  name: string;
  responsibility: string;
  capabilities: string[];
  applicableConditions: string[];
  executionMethod: string[];
  evidenceRequirements: string[];
  blockedBy: string;
  plannedInputs: SkillManifest['inputs'];
  plannedOutputs: SkillManifest['outputs'];
}): SkillManifest {
  return {
    skillId: params.skillId,
    name: params.name,
    version: VERSION,
    zone: 'executable',
    responsibility: params.responsibility,
    tags: ['reverse-analysis', params.skillId.split(':').pop() || ''],
    inputs: params.plannedInputs,
    outputs: params.plannedOutputs,
    dependsOn: [],
    status: 'disabled',
    source: { kind: 'builtin', ref: `server/director/skills/reverse-official-catalog.ts#${params.skillId}` },
    handler: undefined,
    domain: DOMAIN,
    capabilities: params.capabilities,
    applicableConditions: params.applicableConditions,
    executionMethod: params.executionMethod,
    evidenceRequirements: params.evidenceRequirements,
    failurePolicy: {
      onFailure: 'FAILED',
      onInsufficientEvidence: 'INSUFFICIENT_EVIDENCE',
      onNeedsReview: 'NEEDS_REVIEW',
    },
    enabled: false,
    metadata: {
      origin: 'builtin-reverse',
      stage: 'P0-C',
      official: true,
      implemented: false,
      blockedBy: params.blockedBy,
    },
  };
}

export function reverseOfficialBlockedManifests(): SkillManifest[] {
  return [
    blockedManifest({
      skillId: 'executable:reverse-audiovisual-language-analysis',
      name: '景别/构图/运镜/剪辑节奏/声画关系分析',
      responsibility: '输出镜头级视听语言证据（景别、构图、运镜、剪辑节奏与声画关系），无法确认的景别/构图保留 UNKNOWN。',
      capabilities: ['reverse.audiovisual_language', 'reverse.cinematography'],
      applicableConditions: ['已有镜头结构与关键帧', '需要视听语言层分析'],
      executionMethod: ['读取镜头时长与转场', '计算剪辑节奏', '对关键帧做构图/景别判断', '标注证据等级'],
      evidenceRequirements: ['镜头结构', '关键帧', '转场类型'],
      blockedBy: '景别/构图需要视觉模型；当前仅能计算剪辑节奏，不足以宣称完成视听语言分析。',
      plannedInputs: {
        structurePath: { type: 'string', required: true, description: '镜头结构路径' },
      },
      plannedOutputs: {
        languagePath: { type: 'string', required: true, description: '视听语言结果路径' },
      },
    }),
  ];
}
