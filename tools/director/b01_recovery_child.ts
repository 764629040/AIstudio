/**
 * B-01 恢复子进程（恢复中途崩溃注入）。
 * 用法：npx tsx tools/director/b01_recovery_child.ts <root> <killStage|none>
 */
import fs from 'node:fs';
import path from 'node:path';

import { recoverPublish } from '../../server/director/publish.ts';
import { buildAllocIdentity, readRunState, withCtrlLock } from '../../server/director/ownership.ts';
import { readHostIdentity } from '../../server/director/proc-identity.ts';

const BASELINE = '/tmp/e1c-b01-baseline-20261211';
const [root, stage = 'none'] = process.argv.slice(2);
if (!root || !path.resolve(root).startsWith(path.resolve(BASELINE))) process.exit(3);
if (!fs.existsSync(path.join(BASELINE, 'BASELINE.json'))) process.exit(3);

const host = readHostIdentity();
const run = readRunState(root);
if (!host.hostId || !run) process.exit(3);
const holderId = `rec-child-${process.pid}`;
const identity = buildAllocIdentity({ hostId: host.hostId, holderId, runId: run.runId });

function crashIf(target: string): void {
  if (stage === target) {
    process.stdout.write(`{"killed":"${target}"}`);
    process.kill(process.pid, 'SIGKILL');
  }
}

withCtrlLock(root, { holderId, runId: run.runId }, () => {
  const out = recoverPublish({
    root,
    run,
    guard: { runId: run.runId, epoch: run.epoch },
    identity,
    hooks: { duringRecovery: (step) => crashIf(step) },
  });
  process.stdout.write(JSON.stringify({ actions: out.actions.length, blocked: out.blocked }));
});
