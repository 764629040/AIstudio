/**
 * P0-C · 官方反推技能公共工具。
 *
 * 只做三件事：
 * 1. 把技能输出目录限制在当前作品目录内（禁止跨作品/路径穿越）；
 * 2. 统一构造 SkillResult 信封（证据、置信度、人工确认状态）；
 * 3. 读取上游技能输出，缺证据时明确返回 INSUFFICIENT_EVIDENCE，不伪造。
 */

import fs from 'node:fs';
import path from 'node:path';

import { createReverseStorageAdapter } from '../../reverse-storage.ts';
import type { SkillExecutionContext, SkillManifest, SkillResult } from '../skill-types.ts';

export function resolveItemWorkDir(ctx: SkillExecutionContext): { itemDir: string; outDir: string } | null {
  const itemDir = createReverseStorageAdapter(ctx.activeRoot).getItemDir(ctx.itemId);
  const raw = String(ctx.inputs.outDir || '').trim();
  if (!raw) return null;
  const outDir = path.resolve(raw);
  if (outDir !== itemDir && !outDir.startsWith(itemDir + path.sep)) return null;
  fs.mkdirSync(outDir, { recursive: true });
  return { itemDir, outDir };
}

export function result(
  manifest: SkillManifest,
  status: SkillResult['status'],
  reason: string,
  extra: Partial<SkillResult> = {},
): SkillResult {
  const now = new Date().toISOString();
  return {
    status,
    skillId: manifest.skillId,
    version: manifest.version,
    reason,
    inputSummary: { keys: [], sources: [] },
    evidence: [],
    confidence: 0,
    humanReview:
      status === 'SUCCEEDED' || status === 'FAILED'
        ? { required: false, state: 'not_required' }
        : { required: true, state: 'pending', note: reason },
    startedAt: now,
    finishedAt: now,
    durationMs: 0,
    ...extra,
  };
}

export function readJson<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

export function upstreamOutput(
  ctx: SkillExecutionContext,
  skillId: string,
): Record<string, unknown> | null {
  const value = ctx.upstream[skillId];
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

export function manifestBase(params: {
  skillId: string;
  name: string;
  version: string;
  responsibility: string;
  domain: string;
  capabilities: string[];
  tags: string[];
  dependsOn: string[];
  consumes?: string[];
  inputs: SkillManifest['inputs'];
  outputs: SkillManifest['outputs'];
  applicableConditions: string[];
  executionMethod: string[];
  evidenceRequirements: string[];
  handler: SkillManifest['handler'];
  metadata?: Record<string, unknown>;
  status?: SkillManifest['status'];
}): SkillManifest {
  return {
    skillId: params.skillId,
    name: params.name,
    version: params.version,
    zone: 'executable',
    responsibility: params.responsibility,
    tags: params.tags,
    inputs: params.inputs,
    outputs: params.outputs,
    dependsOn: params.dependsOn,
    consumes: params.consumes,
    status: params.status ?? 'active',
    source: {
      kind: 'builtin',
      ref: `server/director/skills/${params.skillId.replace(/^executable:/, '')}.skill.ts`,
    },
    handler: params.handler,
    domain: params.domain,
    capabilities: params.capabilities,
    applicableConditions: params.applicableConditions,
    executionMethod: params.executionMethod,
    evidenceRequirements: params.evidenceRequirements,
    failurePolicy: {
      onFailure: 'FAILED',
      onInsufficientEvidence: 'INSUFFICIENT_EVIDENCE',
      onNeedsReview: 'NEEDS_REVIEW',
    },
    enabled: true,
    metadata: { origin: 'builtin-reverse', stage: 'P0-C', ...params.metadata },
  };
}
