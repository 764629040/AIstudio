/**
 * P0-B 调试通道适配：把 Antigravity CLI（agy）当成本机可用的多模态分析通道。
 *
 * 为什么不用应用内 AI 通道：当前应用通道声明 `imageModel: none`，且 18765 网关只转发
 * 文本（image_url 会被丢弃），无法真正看到关键帧。这里让 agy 以文件读取方式打开真实帧，
 * 每条结论都必须回引帧路径，避免「假装看过画面」。
 *
 * 该脚本只用于 P0-B 测试取证，不修改应用全局模型配置。
 */
import { execFile } from 'node:child_process';

const AGY_BIN = process.env.P0B_AGY_BIN || '/Users/mrhuang/.gemini/bin/agy';
const MODEL = process.env.P0B_AGY_MODEL || 'claude-sonnet-5-5-medium';
const TIMEOUT_MS = Number(process.env.P0B_AGY_TIMEOUT_MS || 400000);

export async function generateWithAgy(prompt: string, addDir: string): Promise<{ text: string; engine: string }> {
  const args = [
    '--dangerously-skip-permissions',
    '--add-dir', addDir,
    '-p', prompt,
    '--model', MODEL,
    '--print-timeout', `${Math.round(TIMEOUT_MS / 1000) - 20}s`,
    '--output-format', 'json',
  ];
  const stdout = await new Promise<string>((resolve, reject) => {
    execFile(
      AGY_BIN,
      args,
      { cwd: addDir, maxBuffer: 32 * 1024 * 1024, timeout: TIMEOUT_MS },
      (err, out, errText) => {
        if (out && out.trim()) resolve(out);
        else reject(new Error(`agy 失败：${err?.message || '无输出'} / stderr=${String(errText || '').slice(-300)}`));
      },
    );
  });

  // agy 会把结果放在最后一行 JSON 的 response 字段（即使 print timeout 也会返回已生成部分）
  const lines = stdout.split('\n').filter((l) => l.trim().startsWith('{'));
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const obj = JSON.parse(lines[i]) as { response?: string; error?: string; status?: string };
      if (typeof obj.response === 'string' && obj.response.trim()) {
        return { text: obj.response, engine: `agy ${MODEL}（${obj.status || 'unknown'}）` };
      }
    } catch {
      // 不是结果行，继续向前找
    }
  }
  throw new Error(`agy 未返回可解析结果：${stdout.slice(-400)}`);
}
