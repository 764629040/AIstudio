/** P0-C2 注册表快照：确认剧情技能 active、builtin、official、有真实 handler。 */
import fs from 'node:fs';
import path from 'node:path';

import { registerBuiltinExecutableSkills } from '../../server/director/register-builtin.ts';
import { buildRegistry } from '../../server/director/skill-registry.ts';

const activeRoot = path.resolve(process.env.P0C2_LAB || '.p0c2_lab');
registerBuiltinExecutableSkills();
const registry = buildRegistry(activeRoot);
const reverse = registry.list((m) => m.domain === 'reverse-analysis').map((m) => ({
  skillId: m.skillId,
  name: m.name,
  status: m.status,
  enabled: m.enabled,
  source: m.source,
  handler: typeof m.handler,
  tags: m.tags,
  capabilities: m.capabilities,
  dependsOn: m.dependsOn,
  consumes: m.consumes,
  metadata: m.metadata,
}));
const story = registry.get('executable:reverse-story-beat-analysis');
const output = {
  schemaVersion: 'p0c2.registry.v1',
  generatedAt: new Date().toISOString(),
  total: reverse.length,
  active: reverse.filter((m) => m.status !== 'disabled' && m.enabled !== false).length,
  disabled: reverse.filter((m) => m.status === 'disabled').length,
  reverse,
  story: reverse.find((m) => m.skillId === 'executable:reverse-story-beat-analysis'),
  storySourceRef: story?.source?.ref,
};
const evidenceDir = path.resolve('docs/evidence/p0c2');
fs.mkdirSync(evidenceDir, { recursive: true });
fs.writeFileSync(path.join(evidenceDir, 'p0c2_registry.json'), JSON.stringify(output, null, 2));
console.log(JSON.stringify({ total: output.total, active: output.active, disabled: output.disabled, story: output.story?.status, sourceRef: output.storySourceRef }, null, 2));
