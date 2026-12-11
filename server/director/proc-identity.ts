/**
 * 整体导演 · E1-C 进程与主机身份读取（B-01 切片 1）。
 *
 * 契约来源：E1C-17（Amd07）§1.3a / §1.4 / §1.8、E1C-09 v6 关键规则 2a / 2b / 10。
 *
 * 硬约束：
 * - 本模块只读系统信息，不写任何文件，不碰作品目录。
 * - 身份判定只用"完整 hostId + pid + pidStartTime"，`hh16` 只作关联键与一致性交叉校验。
 * - 不得以 mtime / ctime / 文件年龄 / 锁龄 / 心跳推断进程死亡（R-46）。
 * - 启动时间读不到（精度 unknown）或只能读到秒且同秒无法判等 → UNVERIFIABLE，不得判活也不得判死。
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';

export type StartPrecision = 'ms' | 's' | 'unknown';

export interface HostIdentity {
  /** 原始 hostId（未规范化，用于审计与内容字段）。 */
  hostId: string | null;
  /** 规范化后的 hostId：去首尾空白 → 去 `-` → 小写 → 去内部空白。 */
  normalized: string | null;
  /** `sha256(UTF8(normalized))` 前 16 位小写十六进制；仅作关联键。 */
  hash16: string | null;
}

export type OwnerState = 'ALIVE' | 'DEAD' | 'UNVERIFIABLE';

export interface OwnerVerdict {
  state: OwnerState;
  reason: string;
}

const ISO_MS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function isIsoMs(value: unknown): value is string {
  return typeof value === 'string' && ISO_MS_RE.test(value);
}

/**
 * 规范化 hostId。规范化后为空、含控制字符或不可打印字符 → 视为缺失（null），
 * 等同 UNKNOWN，走不可验证路径（不得降级为"猜测同机"）。
 */
export function normalizeHostId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const joined = trimmed.replace(/-/g, '').replace(/\s+/g, '').toLowerCase();
  if (!joined) return null;
  for (const ch of joined) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x21 || code === 0x7f) return null;
  }
  return joined;
}

/** `hh16 = lowerhex(sha256(UTF8(normalized)))[0:16]`，64 bit，仅作关联键。 */
export function hostHash16(rawHostId: string | null | undefined): string | null {
  const normalized = normalizeHostId(rawHostId);
  if (!normalized) return null;
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16);
}

/**
 * 读取本机身份。只认操作系统提供的主机名，不接受环境变量注入口，
 * 以免"改一个变量就能变成另一台机"。
 */
export function readHostIdentity(): HostIdentity {
  const raw = os.hostname();
  const normalized = normalizeHostId(raw);
  return { hostId: raw || null, normalized, hash16: hostHash16(raw) };
}

/** `YYYY-MM-DDTHH:MM:SS.sssZ` → `YYYYMMDDTHHMMSSmmm`（UTC，18 字符）。 */
export function toCompactStamp(iso: string | 'UNKNOWN'): string | null {
  if (iso === 'UNKNOWN') return '00000000T000000000';
  if (!isIsoMs(iso)) return null;
  const parts = [iso.slice(0, 4), iso.slice(5, 7), iso.slice(8, 10), 'T',
    iso.slice(11, 13), iso.slice(14, 16), iso.slice(17, 19), iso.slice(20, 23)].join('');
  return parts.length === 18 ? parts : null;
}

/** 紧凑 stamp 反解回 ISO；`00000000T000000000` → UNKNOWN。 */
export function parseCompactStamp(stamp: string): { iso: string | 'UNKNOWN'; msKnown: boolean } | null {
  if (!/^\d{8}T\d{9}$/.test(stamp)) return null;
  if (stamp === '00000000T000000000') return { iso: 'UNKNOWN', msKnown: false };
  const y = stamp.slice(0, 4);
  const mo = stamp.slice(4, 6);
  const d = stamp.slice(6, 8);
  const h = stamp.slice(9, 11);
  const mi = stamp.slice(11, 13);
  const s = stamp.slice(13, 15);
  const ms = stamp.slice(15, 18);
  return { iso: `${y}-${mo}-${d}T${h}:${mi}:${s}.${ms}Z`, msKnown: true };
}

/**
 * 读取真实 OS 进程启动时间（不是文件创建时间、不是当前时间）：
 * - Linux：`/proc/<pid>/stat` 第 22 字段 starttime（自 boot 的 clock ticks）+ `/proc/stat` btime；
 * - macOS / 其他：`ps -p <pid> -o lstart=`，强制 `LC_ALL=C` 避免本地化月份解析失败。
 * 两条路径都只有秒级可证明精度，统一返回 `precision: 's'`；读不到 → `unknown`。
 */
export function readPidStartTime(pid: number): { iso: string | 'UNKNOWN'; precision: StartPrecision } {
  if (!Number.isInteger(pid) || pid <= 0) return { iso: 'UNKNOWN', precision: 'unknown' };
  const fromProc = readProcStartTime(pid);
  if (fromProc) return fromProc;
  try {
    const out = execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!out) return { iso: 'UNKNOWN', precision: 'unknown' };
    const ms = Date.parse(out);
    if (!Number.isFinite(ms)) return { iso: 'UNKNOWN', precision: 'unknown' };
    return { iso: new Date(Math.floor(ms / 1000) * 1000).toISOString(), precision: 's' };
  } catch {
    return { iso: 'UNKNOWN', precision: 'unknown' };
  }
}

function readProcStartTime(pid: number): { iso: string; precision: StartPrecision } | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const close = stat.lastIndexOf(')');
    if (close < 0) return null;
    const fields = stat.slice(close + 2).trim().split(/\s+/);
    const startTicks = Number(fields[19]); // 第 22 字段，去掉前 19 项后的下标 19
    if (!Number.isFinite(startTicks)) return null;
    const bootLine = fs.readFileSync('/proc/stat', 'utf8').split('\n').find((l) => l.startsWith('btime '));
    const btime = Number((bootLine || '').split(/\s+/)[1]);
    if (!Number.isFinite(btime)) return null;
    const hz = 100; // Linux 默认 USER_HZ
    const ms = (btime + startTicks / hz) * 1000;
    return { iso: new Date(Math.floor(ms / 1000) * 1000).toISOString(), precision: 's' };
  } catch {
    return null;
  }
}

function probePid(pid: number): 'absent' | 'present' | 'unknown' {
  try {
    process.kill(pid, 0);
    return 'present';
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') return 'absent';
    if (code === 'EPERM') return 'present'; // 存在但属其他用户
    return 'unknown'; // 未知错误不得当作死亡
  }
}

/**
 * Amd06 I1–I8 死亡证明。
 *
 * 前置：调用方必须已完成 claim 四道闸门（内容完整、五项一致、完整 hostId、同机），
 * 并显式传入 `sameHostVerified: true`；否则一律 UNVERIFIABLE，不得判死。
 *
 * 只做时序比较：pid 消失 / 启动时间不等 / 无法证明，三种结论；不引入任何年龄推断。
 */
export function judgeOwner(input: {
  pid: number;
  pidStartTime: string;
  pidStartPrecision: StartPrecision;
  sameHostVerified: boolean;
}): OwnerVerdict {
  const { pid, pidStartTime, pidStartPrecision } = input;

  if (input.sameHostVerified !== true) {
    return { state: 'UNVERIFIABLE', reason: 'same_host_not_verified' };
  }

  const presence = probePid(pid);
  if (presence === 'unknown') return { state: 'UNVERIFIABLE', reason: 'pid_probe_unknown' };
  if (presence === 'absent') return { state: 'DEAD', reason: 'pid_absent_esrch' };

  if (pidStartPrecision === 'unknown' || pidStartTime === 'UNKNOWN' || !isIsoMs(pidStartTime)) {
    return { state: 'UNVERIFIABLE', reason: 'start_time_unknown' };
  }

  const live = readPidStartTime(pid);
  if (live.precision === 'unknown' || live.iso === 'UNKNOWN') {
    return { state: 'UNVERIFIABLE', reason: 'live_start_unreadable' };
  }

  const claimMs = new Date(pidStartTime).getTime();
  const liveMs = new Date(live.iso).getTime();
  if (!Number.isFinite(claimMs) || !Number.isFinite(liveMs)) {
    return { state: 'UNVERIFIABLE', reason: 'start_time_unparseable' };
  }

  // 精度对齐：任一侧只有秒精度时只能在秒级比较；秒级相等不足以判活，也不足以判死。
  const coarser = pidStartPrecision === 'ms' && live.precision === 'ms' ? 'ms' : 's';
  const sameAtCoarse = coarser === 'ms'
    ? claimMs === liveMs
    : Math.floor(claimMs / 1000) === Math.floor(liveMs / 1000);

  if (!sameAtCoarse) return { state: 'DEAD', reason: 'pid_reused_start_mismatch' };
  if (coarser === 'ms') return { state: 'ALIVE', reason: 'pid_and_start_match' };
  // 只有秒级相等：既不能证明同一个进程，也不能否定它 → 不可判定
  return { state: 'UNVERIFIABLE', reason: 'second_precision_equal' };
}
