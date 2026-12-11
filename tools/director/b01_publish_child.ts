/**
 * B-01 发布子进程（崩溃/并发注入用）。
 * 用法：npx tsx tools/director/b01_publish_child.ts <root> <killStage|none>
 */
import fs from 'node:fs';
import path from 'node:path';

import { readPointer, publish } from '../../server/director/publish.ts';
import { acquireRunOwnership, buildAllocIdentity, withCtrlLock } from '../../server/director/ownership.ts';
import { readHostIdentity } from '../../server/director/proc-identity.ts';

const BASELINE = '/tmp/e1c-b01-baseline-20261211';
const [root, stage = 'none'] = process.argv.slice(2);
if (!root || !path.resolve(root).startsWith(path.resolve(BASELINE))) {
  process.stderr.write('root 不在登记基线内\n');
  process.exit(3);
}
const host = readHostIdentity();
if (!host.hostId) process.exit(3);

const runId = 'run-pub';
const holderId = `pub-child-${process.pid}`;
const identity = buildAllocIdentity({ hostId: host.hostId, holderId, runId });

function crashIf(target: string): void {
  if (stage === target) {
    process.stdout.write(`{"killed":"${target}"}`);
    process.kill(process.pid, 'SIGKILL');
  }
}

withCtrlLock(root, { holderId, runId }, () => {
  const { run } = acquireRunOwnership({ root, runId, workId: 'work-pub', holderId, identity });
  const baseSeq = readPointer(root).doc?.seq ?? 0;
  const out = publish({
    root,
    run,
    guard: { runId: run.runId, epoch: run.epoch },
    identity,
    baseSeq,
    inputSha256: 'f'.repeat(64),
    payload: { pid: process.pid },
    hooks: {
      afterS1: () => crashIf('afterS1'),
      afterS2: () => crashIf('afterS2'),
      afterV6: () => crashIf('afterV6'),
      afterS3: () => crashIf('afterS3'),
      afterS4: () => crashIf('afterS4'),
      afterCommitOpen: () => crashIf('afterCommitOpen'),
      afterCommitFsync: () => crashIf('afterCommitFsync'),
      afterS5Rename: () => crashIf('afterS5Rename'),
      afterS5Fsync: () => crashIf('afterS5Fsync'),
      beforeS6: () => crashIf('beforeS6'),
    },
  });
  process.stdout.write(JSON.stringify({ status: out.status, pid: process.pid }));
});
