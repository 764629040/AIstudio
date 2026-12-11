import fs from 'node:fs';
import path from 'node:path';
import { buildRegistry } from '../../server/director/skill-registry.ts';

const lab = process.env.P0C1_LAB || '.p0c1_lab';
const registry = buildRegistry(lab);
const manifests = registry
  .list((m) => m.domain === 'reverse-analysis')
  .sort((a, b) => a.skillId.localeCompare(b.skillId))
  .map((m) => ({
    skillId: m.skillId,
    name: m.name,
    version: m.version,
    status: m.status,
    enabled: m.enabled,
    domain: m.domain,
    capabilities: m.capabilities,
    tags: m.tags,
    inputs: m.inputs,
    outputs: m.outputs,
    dependsOn: m.dependsOn,
    consumes: m.consumes || [],
    evidenceRequirements: m.evidenceRequirements,
    failurePolicy: m.failurePolicy,
    source: m.source,
    metadata: m.metadata,
    hasHandler: typeof m.handler === 'function',
  }));
const out = {
  schemaVersion: 'p0c1.registry.v1',
  generatedAt: new Date().toISOString(),
  lab: path.resolve(lab),
  total: manifests.length,
  active: manifests.filter((m) => m.status !== 'disabled' && m.enabled !== false).length,
  disabled: manifests.filter((m) => m.status === 'disabled' || m.enabled === false).length,
  manifests,
};
fs.writeFileSync('docs/evidence/p0c1/p0c1_registry.json', JSON.stringify(out, null, 2));
console.log(JSON.stringify({ total: out.total, active: out.active, disabled: out.disabled }, null, 2));
