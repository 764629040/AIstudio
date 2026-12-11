/**
 * P0-A · 本地 ASR 接入离线验收（不访问外网）。
 *
 * 覆盖：
 * - A-01 ASR 文本清洗（emoji / 事件标记）
 * - A-02 ffmpeg silencedetect 解析
 * - A-03 静音边界切片
 * - A-04 无静音时等长切片覆盖全程
 * - A-05 尾窗口过短并入前段
 * - A-06 窗口数量上限
 * - A-07 本地 ASR 优先：走真实 multipart 上传（本地假服务），返回 vad-window 时间戳与 audioRef.sha256
 * - A-08 audioRef.sha256 与真实音轨文件一致
 * - A-09 fail-closed：本地与 Gemini 都不可用时抛 StudioAudioTranscriptUnavailableError，且记录两次尝试
 *
 * 运行：npx tsx tools/reverse/run_audio_asr_tests.ts
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

import {
  StudioAudioTranscriptUnavailableError,
  callStudioAudioTranscribeAI,
  parseSilenceIntervals,
  planAudioWindows,
  stripAsrNoiseText,
} from '../../server/ai-channel.ts';

const checks: Array<[string, boolean, string]> = [];
function check(name: string, ok: boolean, detail = ''): void {
  checks.push([name, ok, detail]);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'p0a-asr-test-'));
const toneWav = path.join(tmpRoot, 'tone.wav');
execFileSync('ffmpeg', [
  '-hide_banner', '-y',
  '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=6',
  '-ac', '1', '-c:a', 'pcm_s16le', toneWav,
]);

function writeChannelConfig(baseUrl: string, label = 'P0A 测试网关'): void {
  fs.writeFileSync(
    path.join(tmpRoot, '.studio_ai_channel.json'),
    JSON.stringify(
      {
        enabled: true,
        provider: 'openai-compatible',
        label,
        baseUrl,
        apiKey: 'test-key',
        textModel: 'auto',
        imageModel: 'none',
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    'utf8',
  );
}

async function main(): Promise<void> {
  // A-01 文本清洗
  const cleaned = stripAsrNoiseText('🎼你到底是谁？😡 [音乐] 我真的是你爸爸 ');
  check(
    'A-01 ASR 文本清洗',
    cleaned === '你到底是谁？ 我真的是你爸爸' && !/[🎼😡]/.test(cleaned),
    `实际="${cleaned}"`,
  );

  // A-02 静音解析
  const silences = parseSilenceIntervals(
    [
      'silence_start: 3.10',
      'silence_end: 4.20 | silence_duration: 1.10',
      'silence_start: 9.50',
      'silence_end: 10.10',
    ].join('\n'),
  );
  check(
    'A-02 静音区间解析',
    silences.length === 2 && silences[0].start === 3.1 && silences[0].end === 4.2 && silences[1].start === 9.5,
    JSON.stringify(silences),
  );

  // A-03 静音边界切片
  const bySilence = planAudioWindows({
    durationSec: 20,
    silences: [
      { start: 3, end: 4 },
      { start: 9, end: 10 },
    ],
  });
  check(
    'A-03 静音边界切片',
    bySilence.mode === 'silence' &&
      bySilence.windows.length === 3 &&
      bySilence.windows[0].startSec === 0 &&
      bySilence.windows[0].endSec === 3 &&
      bySilence.windows[2].endSec === 20,
    JSON.stringify(bySilence),
  );

  // A-03b 单段过长强制再切（44s 连续人声不得成为单段）
  const longWin = planAudioWindows({ durationSec: 44.1, silences: [] , maxWindowSec: 15 });
  const maxLen = longWin.windows.reduce((m, w) => Math.max(m, w.endSec - w.startSec), 0);
  const splitSilence = planAudioWindows({
    durationSec: 60,
    silences: [{ start: 30, end: 30.4 }],
    maxWindowSec: 15,
  });
  const splitMax = splitSilence.windows.reduce((m, w) => Math.max(m, w.endSec - w.startSec), 0);
  check(
    'A-03b 过长语音段再切',
    maxLen <= 15.01 && splitMax <= 15.01 && splitSilence.mode === 'silence' && splitSilence.windows.length === 4,
    `fixedMax=${maxLen} silenceMax=${splitMax} n=${splitSilence.windows.length} mode=${splitSilence.mode}`,
  );

  // A-04 无静音 → 等长窗口覆盖全程
  const byFixed = planAudioWindows({ durationSec: 61.04, silences: [] });
  const covered = byFixed.windows.length > 0 && byFixed.windows[0].startSec === 0 && byFixed.windows[byFixed.windows.length - 1].endSec === 61.04;
  check(
    'A-04 无静音等长切片',
    byFixed.mode === 'fixed' && byFixed.windows.length === 8 && covered,
    `mode=${byFixed.mode} n=${byFixed.windows.length} last=${byFixed.windows[byFixed.windows.length - 1]?.endSec}`,
  );

  // A-05 尾窗口过短并入前段
  const tail = planAudioWindows({ durationSec: 9, silences: [] });
  check(
    'A-05 尾窗口合并',
    tail.windows.length >= 1 && tail.windows[tail.windows.length - 1].endSec === 9,
    `n=${tail.windows.length}`,
  );

  // A-06 窗口数量上限
  const capped = planAudioWindows({ durationSec: 3600, silences: [], maxWindows: 24 });
  check('A-06 窗口上限', capped.windows.length <= 24, `n=${capped.windows.length}`);

  // A-07 / A-08 本地 ASR 优先（本地假服务，真实 multipart 上传）
  let uploadCount = 0;
  let lastFieldNames = '';
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url?.startsWith('/v1/audio/transcriptions')) {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c as Buffer));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('latin1');
        lastFieldNames = ['name="file"', 'name="model"', 'name="language"']
          .filter((f) => body.includes(f))
          .join(',');
        uploadCount += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ text: '🎼这是一句测试对白。', seconds: 6, model: 'fake-sensevoice' }));
      });
      return;
    }
    res.writeHead(404).end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  writeChannelConfig(`http://127.0.0.1:${port}`);

  const audioBuf = fs.readFileSync(toneWav);
  try {
    const result = await callStudioAudioTranscribeAI({
      activeRoot: tmpRoot,
      audioBase64: audioBuf.toString('base64'),
      mimeType: 'audio/wav',
      durationSec: 6,
      audioLocalPath: toneWav,
      audioRelPath: 'test/audio_track.mp3',
    });
    const expectedSha = crypto.createHash('sha256').update(audioBuf).digest('hex');
    check(
      'A-07 本地 ASR 优先转写',
      result.timestampSource === 'vad-window' &&
        result.segments.length >= 1 &&
        result.rawTranscript.includes('这是一句测试对白') &&
        result.engine.includes('SenseVoice 本地网关') &&
        uploadCount >= 1,
      `segments=${result.segments.length} uploads=${uploadCount} fields=${lastFieldNames} ts=${result.segments[0]?.timeRange}`,
    );
    check(
      'A-08 audioRef sha256 与音轨一致',
      result.audioRef.sha256 === expectedSha && result.audioRef.bytes === audioBuf.length,
      `${result.audioRef.sha256.slice(0, 16)}…`,
    );
    check(
      'A-08b 转写结果不含 emoji',
      !/[\u{1F000}-\u{1FAFF}]/u.test(result.rawTranscript),
      result.rawTranscript,
    );
  } finally {
    server.close();
  }

  // A-09 fail-closed
  writeChannelConfig('http://127.0.0.1:1', 'P0A 不可达网关');
  const prevGemini = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  let failClosedOk = false;
  let failDetail = '';
  try {
    await callStudioAudioTranscribeAI({
      activeRoot: tmpRoot,
      audioBase64: audioBuf.toString('base64'),
      mimeType: 'audio/wav',
      durationSec: 6,
      audioLocalPath: toneWav,
    });
    failDetail = '未抛错（错误）';
  } catch (err) {
    if (err instanceof StudioAudioTranscriptUnavailableError) {
      failClosedOk = !err.attempts.some((a) => a.ok) && err.attempts.length === 2;
      failDetail = err.attempts.map((a) => `${a.engine}:${a.ok ? 'ok' : a.reason}`).join(' | ');
    } else {
      failDetail = `抛错类型错误：${err instanceof Error ? err.name : String(err)}`;
    }
  } finally {
    if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
  }
  check('A-09 无可用 ASR 时 fail-closed', failClosedOk, failDetail);

  fs.rmSync(tmpRoot, { recursive: true, force: true });

  const failed = checks.filter(([, ok]) => !ok);
  const reportDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/evidence/p0a');
  fs.mkdirSync(reportDir, { recursive: true });
  fs.writeFileSync(
    path.join(reportDir, 'p0a_audio_asr_tests.json'),
    JSON.stringify(
      {
        stage: 'P0-A',
        ranAt: new Date().toISOString(),
        total: checks.length,
        passed: checks.length - failed.length,
        failed: failed.length,
        cases: checks.map(([name, ok, detail]) => ({ name, ok, detail })),
      },
      null,
      2,
    ),
    'utf8',
  );
  console.log(`\n合计 ${checks.length} 项，通过 ${checks.length - failed.length}，失败 ${failed.length}`);
  if (failed.length) process.exit(1);
}

void main();
