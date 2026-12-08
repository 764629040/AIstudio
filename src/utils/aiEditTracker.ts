export interface AiEditRecord {
  before: string;
  after: string;
  stepId: string;
  source: string;
  at: number;
  acknowledgedKeys: string[];
}

const STORAGE_KEY = 'aistudio_ai_edit_records_v1';
export const AI_EDIT_EVENT = 'aistudio:ai-edit-updated';

function recordKey(project: string, rel: string): string {
  return `${project}::${rel}`;
}

function readAll(): Record<string, AiEditRecord> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, AiEditRecord>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeAll(all: Record<string, AiEditRecord>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // ignore quota error
  }
  window.dispatchEvent(new CustomEvent(AI_EDIT_EVENT));
}

export function recordAiEdit(
  project: string,
  rel: string,
  data: { before: string; after: string; stepId: string; source: string },
): void {
  if (!project || !rel) return;
  if (data.before.trim() === data.after.trim()) return;
  const all = readAll();
  all[recordKey(project, rel)] = {
    before: data.before,
    after: data.after,
    stepId: data.stepId,
    source: data.source,
    at: Date.now(),
    acknowledgedKeys: [],
  };
  writeAll(all);
}

export function getAiEditRecord(project: string, rel: string): AiEditRecord | null {
  if (!project || !rel) return null;
  const all = readAll();
  return all[recordKey(project, rel)] || null;
}

export function acknowledgeAiEditKey(project: string, rel: string, blockKey: string): void {
  if (!project || !rel || !blockKey) return;
  const all = readAll();
  const key = recordKey(project, rel);
  const rec = all[key];
  if (!rec) return;
  if (!rec.acknowledgedKeys.includes(blockKey)) {
    rec.acknowledgedKeys = [...rec.acknowledgedKeys, blockKey];
    writeAll(all);
  }
}

export function clearAiEditRecord(project: string, rel: string): void {
  if (!project || !rel) return;
  const all = readAll();
  const key = recordKey(project, rel);
  if (all[key]) {
    delete all[key];
    writeAll(all);
  }
}

export interface DiffLineItem {
  type: 'equal' | 'add' | 'remove';
  text: string;
}

/**
 * 轻量 LCS 行级 Diff，用于阅读界面清晰展示 AI 改写前后的增删对比。
 */
export function computeLineDiff(beforeText: string, afterText: string): DiffLineItem[] {
  const a = beforeText.split(/\r?\n/);
  const b = afterText.split(/\r?\n/);
  const m = a.length;
  const n = b.length;

  // 超长文档快速降级为逐行比对，防止 O(m*n) 卡顿
  if (m * n > 90000) {
    const out: DiffLineItem[] = [];
    const maxLen = Math.max(m, n);
    for (let i = 0; i < maxLen; i++) {
      const la = a[i];
      const lb = b[i];
      if (la === lb && la !== undefined) {
        out.push({ type: 'equal', text: la });
      } else {
        if (la !== undefined) out.push({ type: 'remove', text: la });
        if (lb !== undefined) out.push({ type: 'add', text: lb });
      }
    }
    return out;
  }

  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const out: DiffLineItem[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ type: 'equal', text: a[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: 'remove', text: a[i] });
      i += 1;
    } else {
      out.push({ type: 'add', text: b[j] });
      j += 1;
    }
  }
  while (i < m) {
    out.push({ type: 'remove', text: a[i] });
    i += 1;
  }
  while (j < n) {
    out.push({ type: 'add', text: b[j] });
    j += 1;
  }
  return out;
}

export function countDiffChanges(diff: DiffLineItem[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const item of diff) {
    if (item.type === 'add' && item.text.trim()) added += 1;
    if (item.type === 'remove' && item.text.trim()) removed += 1;
  }
  return { added, removed };
}
