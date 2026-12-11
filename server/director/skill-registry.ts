/**
 * AI 导演 · 技能注册与发现（阶段 A.1）。
 *
 * 统一管理四个分区：
 * - default：官方只读 Markdown 方法论（read_only，无可执行处理器）。
 * - learned：自学习技能（active/disabled，带版本与来源追溯，隔离存放）。
 * - independent：独立配方 Markdown（read_only 资料）。
 * - executable：进程内真实可执行技能（本阶段 AI 导演核心）。
 *
 * 注册表不做关键词正则选技；匹配只基于清单声明的 tags/职责/依赖。
 */

import { listDefaultSkillsReadonly, loadLearnedSkillsRegistry } from '../skill-learning.ts';
import { listIndependentSkills } from '../reverse-lab.ts';
import { registerBuiltinExecutableSkills } from './register-builtin.ts';
import type {
  DirectorTask,
  SkillManifest,
  SkillStatus,
} from './skill-types.ts';

/** 可执行技能注册台（进程内，非持久化）。 */
const executableRegistry = new Map<string, SkillManifest>();

/**
 * 发现文件侧技能：default 区 + learned 区 + independent 区。
 * @param activeRoot 当前业务根（解析 learned 区隔离目录用）。
 */
export function discoverFileSkills(activeRoot: string): SkillManifest[] {
  const out: SkillManifest[] = [];

  // 区 A：官方只读
  const def = listDefaultSkillsReadonly();
  for (const f of def.files) {
    out.push({
      skillId: f.skillId,
      name: f.title,
      version: '1.0.0',
      zone: 'default',
      responsibility: f.summary,
      tags: ['methodology'],
      inputs: {},
      outputs: {},
      dependsOn: [],
      status: 'read_only',
      source: { kind: 'file', ref: f.relPath },
    });
  }

  // 区 B：自学习（隔离、版本、来源追溯）
  const learned = loadLearnedSkillsRegistry(activeRoot);
  for (const s of learned.skills) {
    const latest = s.versions[s.versions.length - 1];
    out.push({
      skillId: s.skillId,
      name: s.name,
      version: `v${s.currentVersion}`,
      zone: 'learned',
      responsibility: s.summary,
      tags: [s.category, ...s.applicableConditions].filter(Boolean),
      inputs: {},
      outputs: {},
      dependsOn: [],
      status: s.status === 'disabled' ? 'disabled' : 'active',
      source: { kind: 'record', ref: `skills/${s.slug}/v${s.currentVersion}.json` },
      provenance: {
        originTaskId: s.sources[0]?.itemId,
        materialRef: s.sources[0]?.itemTitle,
        previousVersion:
          s.versions.length > 1 ? `v${s.versions[s.versions.length - 2].version}` : undefined,
        retired: s.status === 'disabled',
      },
      // 自学习方法论尚未接入执行适配器：无 handler，运行时返回 NOT_IMPLEMENTED。
      handler: undefined,
    });
    void latest;
  }

  // 区 C：独立配方
  for (const ind of listIndependentSkills()) {
    out.push({
      skillId: `independent:${ind.slug}`,
      name: ind.title,
      version: '1.0.0',
      zone: 'independent',
      responsibility: ind.description,
      tags: ['director-recipe'],
      inputs: {},
      outputs: {},
      dependsOn: [],
      status: 'read_only',
      source: { kind: 'file', ref: ind.skillPath },
    });
  }

  return out;
}

/** 注册进程内可执行技能。重复注册同 skillId 会覆盖 executable 清单。 */
export function registerExecutableSkill(manifest: SkillManifest): void {
  if (manifest.zone !== 'executable') {
    throw new Error(`registerExecutableSkill 仅接受 executable 分区，收到 ${manifest.zone}`);
  }
  if (manifest.status === 'active' && !manifest.handler) {
    throw new Error(`可执行技能 ${manifest.skillId} 必须提供 handler；未实现的技能请标记 disabled`);
  }
  executableRegistry.set(manifest.skillId, manifest);
}

/** 一次性注册多个可执行技能。 */
export function registerExecutableSkills(manifests: SkillManifest[]): void {
  for (const m of manifests) registerExecutableSkill(m);
}

/** 组合注册表：文件侧发现结果 + 进程内可执行清单。 */
export function buildRegistry(activeRoot: string): SkillRegistry {
  registerBuiltinExecutableSkills();
  const file = discoverFileSkills(activeRoot);
  const exec = [...executableRegistry.values()];
  return new SkillRegistry([...file, ...exec]);
}

export class SkillRegistry {
  private byId = new Map<string, SkillManifest>();

  constructor(manifests: SkillManifest[]) {
    for (const m of manifests) this.byId.set(m.skillId, m);
  }

  get(skillId: string): SkillManifest | undefined {
    return this.byId.get(skillId);
  }

  has(skillId: string): boolean {
    return this.byId.has(skillId);
  }

  list(filter?: (m: SkillManifest) => boolean): SkillManifest[] {
    const all = [...this.byId.values()];
    return filter ? all.filter(filter) : all;
  }

  /** 按能力标签交集匹配；仅返回 active/read_only 且非 disabled 的清单。 */
  matchByTags(tags: string[]): SkillManifest[] {
    const wanted = new Set(tags.map((t) => t.toLowerCase()));
    return this.list((m) => m.status !== 'disabled' && m.enabled !== false).filter((m) =>
      m.tags.some((t) => wanted.has(t.toLowerCase())),
    );
  }

  /** 按业务域发现技能（P0-C：官方反推 / 导演执行 / 学习型分区共享同一注册表）。 */
  listByDomain(domain: string): SkillManifest[] {
    return this.list((m) => m.domain === domain && m.status !== 'disabled' && m.enabled !== false);
  }

  /** 列出所有声明了某能力的技能（用于总控技能读取可用子技能，不做关键词撞库）。 */
  listByCapability(capability: string): SkillManifest[] {
    return this.list((m) =>
      m.status !== 'disabled' &&
      m.enabled !== false &&
      (m.capabilities || []).some((c) => c.toLowerCase() === capability.toLowerCase()),
    );
  }

  /**
   * 依据任务类型与意图做能力匹配（清单声明式，不做正文正则撞库）。
   * 返回候选清单及其匹配上的标签，供调度器决策。
   */
  candidatesForTask(task: DirectorTask): { manifest: SkillManifest; matchedTags: string[] }[] {
    const tagSet = new Set<string>();
    for (const c of task.constraints) tagSet.add(c.toLowerCase());
    tagSet.add(task.taskType.toLowerCase());
    const matched: { manifest: SkillManifest; matchedTags: string[] }[] = [];
    for (const m of this.list((x) => x.status !== 'disabled' && x.enabled !== false)) {
      const hit = m.tags.filter((t) => tagSet.has(t.toLowerCase()));
      if (hit.length > 0) matched.push({ manifest: m, matchedTags: hit });
    }
    return matched;
  }
}

/** 供测试/审计使用：状态合法性校验。 */
export function isValidStatus(s: string): s is SkillStatus {
  return s === 'active' || s === 'disabled' || s === 'read_only';
}
