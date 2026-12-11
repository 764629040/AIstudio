/**
 * 模型结构化输出稳健解析（阶段 B）。
 *
 * 背景：上游网关偶发 64KB stdout 截断、utf-8 解码异常；模型也可能夹带围栏/说明文字。
 * 策略：
 * 1. 提取所有平衡配对 JSON 对象；
 * 2. 逐个尝试 parse；
 * 3. 仍失败时对截断文本做最小修复（闭合未结束的字符串/数组/对象）后再试；
 * 4. 全部失败返回 null，由上层判 INSUFFICIENT_EVIDENCE / FAILED，不伪造结果。
 */

/** 提取平衡配对的 JSON 对象字符串（容忍字符串内花括号与尾部多余文本）。 */
export function extractAllJsonObjects(text: string): string[] {
  const trimmed = text.trim();
  const results: string[] = [];
  let searchFrom = 0;
  for (;;) {
    const first = trimmed.indexOf('{', searchFrom);
    if (first < 0) break;
    let depth = 0;
    let inStr = false;
    let esc = false;
    let end = -1;
    for (let i = first; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) break;
    results.push(trimmed.slice(first, end + 1));
    searchFrom = end + 1;
  }
  return results;
}

/** 递归查找第一个含目标键的对象。 */
export function findObjectWithKey(obj: unknown, key: string): Record<string, unknown> | null {
  if (!obj || typeof obj !== 'object') return null;
  const record = obj as Record<string, unknown>;
  if (Array.isArray(record[key])) return record;
  for (const value of Object.values(record)) {
    const nested = findObjectWithKey(value, key);
    if (nested) return nested;
  }
  return null;
}

/** 最小修复：截断的字符串/括号补全。 */
function repairTruncatedJson(text: string): string {
  let out = text;
  // 未闭合字符串
  const openQuotes = (out.match(/(?<!\\)"/g) ?? []).length;
  if (openQuotes % 2 === 1) out += '"';
  // 由内向外补闭合括号
  const stack: string[] = [];
  let inStr = false;
  let esc = false;
  for (const ch of out) {
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' || ch === ']') stack.pop();
  }
  while (stack.length > 0) {
    const opener = stack.pop();
    out += opener === '{' ? '}' : ']';
  }
  return out;
}

/**
 * 宽松解析。返回解析出的对象；无法解析返回 null。
 * @param requireKey 若提供，要求结果对象含该键（如 segments）。
 */
export function parseLooseJson<T = Record<string, unknown>>(
  text: string,
  requireKey?: string,
): T | null {
  const tryParse = (s: string): T | null => {
    try {
      return JSON.parse(s) as T;
    } catch {
      return null;
    }
  };

  const direct = tryParse(text);
  if (direct && (!requireKey || (direct as Record<string, unknown>)[requireKey])) return direct;

  for (const candidate of extractAllJsonObjects(text)) {
    const parsed = tryParse(candidate);
    if (parsed && (!requireKey || (parsed as Record<string, unknown>)[requireKey])) return parsed;
  }

  const repaired = repairTruncatedJson(text);
  const repairedDirect = tryParse(repaired);
  if (repairedDirect && (!requireKey || (repairedDirect as Record<string, unknown>)[requireKey])) {
    return repairedDirect;
  }
  for (const candidate of extractAllJsonObjects(repaired)) {
    const parsed = tryParse(candidate);
    if (parsed && (!requireKey || (parsed as Record<string, unknown>)[requireKey])) return parsed;
  }
  return null;
}
