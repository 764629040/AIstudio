/**
 * B-01 崩溃注入受控子进程。
 *
 * 用法：npx tsx tools/director/b01_alloc_child.ts <root> <stage> [baseSeq]
 *
 * 在指定阶段用 SIGKILL 杀掉自己，用来演练 C0–C5 崩溃窗口。
 * 只允许在已登记基线内运行；不自带清理、不写正式剧库。
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  allocateVersion,
  acquireRunOwnership,
  buildAllocIdentity,
  withCtrlLock,
} from '../../server/director/ownership.ts';
import { readHostIdentity } from '../../server/director/proc-identity.ts';

const BASELINE = '/tmp/e1c-b01-baseline-20261211';

const [root, stage = 'none', baseSeqRaw = '0'] = process.argv.slice(2);

if (!root || !path.resolve(root).startsWith(path.resolve(BASELINE))) {
  process.stderr.write('拒绝执行：root 不在已登记基线内\n');
  process.exit(3);
}
if (!fs.existsSync(path.join(BASELINE, 'BASELINE.json'))) {
  process.stderr.write('拒绝执行：基线清单缺失\n');
  process.exit(3);
}

const host = readHostIdentity();
if (!host.hostId) {
  process.stderr.write('hostId 不可得\n');
  process.exit(3);
}

const runId = 'run-b01-crash';
const holderId = `child-${process.pid}`;
const identity = buildAllocIdentity({ hostId: host.hostId, holderId, runId });

function crashIf(target: string): void {
  if (stage === target) {
    process.stdout.write(`{"stage":"${target}","pid":${process.pid}}`);
    process.kill(process.pid, 'SIGKILL');
  }
}

withCtrlLock(root, { holderId, runId }, () => {
  const { run } = acquireRunOwnership({ root, runId, workId: 'work-b01-crash', holderId, identity });
  allocateVersion({
    root,
    run,
    baseSeq: Number(baseSeqRaw),
    identity,
    inputSha256: 'a'.repeat(64),
    hooks: {
      afterClaimCreated: {
        afterOpen: () => crashIf('claim_after_open'),
        afterWrite: () => crashIf('claim_after_write'),
        afterFileSync: () => crashIf('claim_after_file_sync'),
        afterDirSync: () => crashIf('claim_after_dir_sync'),
      },
      beforeTmpWrite: () => crashIf('tmp_before_write'),
      afterTmpWrite: () => crashIf('tmp_after_write'),
      afterTmpFsync: () => crashIf('tmp_after_fsync'),
      afterIntentRename: () => crashIf('intent_after_rename'),
    },
  });
});

process.stdout.write('{"stage":"none","completed":true}');
