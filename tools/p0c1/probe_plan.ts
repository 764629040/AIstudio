import { registerBuiltinExecutableSkills } from '../../server/director/register-builtin.ts';
import { buildRegistry } from '../../server/director/skill-registry.ts';
import { planTask } from '../../server/director/dispatcher.ts';

registerBuiltinExecutableSkills();
const registry = buildRegistry(process.env.P0C1_LAB || '.p0c1_lab');
const official = registry.list((m) => m.domain === 'reverse-analysis');
console.log('official', official.length);
for (const m of official) console.log(m.status, m.enabled, m.skillId, 'depends=', m.dependsOn.join(','), 'consumes=', (m.consumes || []).join(','));
const plan = planTask(registry, { taskId: 'probe', taskType: 'reverse_full_analysis', intent: 'probe', constraints: ['reverse-analysis', 'reverse-full-analysis'], inputs: {} } as any);
console.log('PLAN', plan.steps.map((s) => s.skillId).join('\n'));
