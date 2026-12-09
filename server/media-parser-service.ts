import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { assertSafePublicUrl, verifyRealVideoFile, isNetworkErrorLike } from './douyin-resolver.ts';

const execFileAsync = promisify(execFile);

export type MediaPlatformKey =
  | 'douyin'
  | 'bilibili'
  | 'kuaishou'
  | 'xiaohongshu'
  | 'xigua'
  | 'other';

export type UnifiedParseStatus =
  | 'ok'
  | 'image_album'
  | 'risk_control'
  | 'not_found'
  | 'unsupported'
  | 'service_unavailable'
  | 'failed';

export type MediaFailureStage = 'parse' | 'download' | 'ai_analysis';

export interface UnifiedParseAttempt {
  engine: 'media-parser' | 'yt-dlp' | 'download';
  status: 'ok' | 'fallback' | 'blocked' | 'failed';
  code?: string;
  detail: string;
  ts: string;
}

export interface UnifiedMediaParseResult {
  platform: MediaPlatformKey;
  platformLabel: string;
  sourceUrl: string;
  title: string | null;
  author: string | null;
  description: string | null;
  coverUrl: string | null;
  videoUrl: string | null;
  audioUrl: string | null;
  duration: number | null;
  imageList: string[];
  videoList: string[];
  referer: string | null;
  parseStatus: UnifiedParseStatus;
  errorCode: string | null;
  errorMessage: string | null;
  missingFields: string[];
  parserEngine: 'media-parser' | 'yt-dlp' | 'none';
  failureStage?: MediaFailureStage;
  videoId?: string | null;
  attemptTrace: UnifiedParseAttempt[];
}

export interface MediaParserServiceStatus {
  running: boolean;
  healthy: boolean;
  pid: number | null;
  port: number;
  baseUrl: string;
  vendorDir: string;
  pythonBin: string | null;
  ytDlpBin: string | null;
  ytDlpAvailable: boolean;
  databasePath: string;
  apiOnly: boolean;
  pinnedCommit: string;
  license: string;
  restartCount: number;
  lastError: string | null;
  startedAt: string | null;
  supportedPlatforms: string[];
}

export interface DownloadParsedMediaResult {
  ok: boolean;
  failureStage?: 'download';
  errorCode?: string;
  errorMessage?: string;
  usedUrl?: string;
  refererUsed?: string | null;
  mergedAudio?: boolean;
  probe?: ReturnType<typeof verifyRealVideoFile>;
  trace: UnifiedParseAttempt[];
}

const PROJECT_ROOT = process.cwd();
const VENDOR_DIR = path.resolve(PROJECT_ROOT, 'vendor', 'media-parser');
const PIN_META_PATH = path.join(VENDOR_DIR, 'UPSTREAM_PIN.json');
const DEFAULT_PARSER_PORT = Number(process.env.MEDIA_PARSER_PORT || 18051);
const MAX_RESTARTS_IN_WINDOW = 3;
const RESTART_WINDOW_MS = 120_000;

interface UpstreamPinMeta {
  pinnedCommit?: string;
  license?: string;
}

function readUpstreamPin(): UpstreamPinMeta {
  try {
    if (fs.existsSync(PIN_META_PATH)) {
      return JSON.parse(fs.readFileSync(PIN_META_PATH, 'utf8')) as UpstreamPinMeta;
    }
  } catch {
    // ignore
  }
  return {
    pinnedCommit: 'b333adceb2ab1c5b7e9867a59772f807efc6fbbd',
    license: 'MIT',
  };
}

function resolvePythonBin(): string | null {
  const candidates = [
    process.env.MEDIA_PARSER_PYTHON?.trim(),
    path.join(VENDOR_DIR, '.venv', 'bin', 'python3'),
    path.join(VENDOR_DIR, '.venv', 'bin', 'python'),
    path.join(VENDOR_DIR, '.venv', 'Scripts', 'python.exe'),
    '/usr/bin/python3',
    '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3',
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function resolveYtDlpBin(): string | null {
  const candidates = [
    process.env.YTDLP_BIN?.trim(),
    path.join(VENDOR_DIR, '.venv', 'bin', 'yt-dlp'),
    path.join(VENDOR_DIR, '.venv', 'Scripts', 'yt-dlp.exe'),
    '/opt/homebrew/bin/yt-dlp',
    '/usr/local/bin/yt-dlp',
    '/usr/bin/yt-dlp',
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function resolveFfmpegBin(): string {
  const candidates = ['/usr/bin/ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return 'ffmpeg';
}

function resolveDatabasePath(activeRoot?: string): string {
  if (process.env.MEDIA_PARSER_DB_PATH?.trim()) {
    return path.resolve(process.env.MEDIA_PARSER_DB_PATH.trim());
  }
  const baseRoot = activeRoot
    ? path.resolve(activeRoot, '.director_reverse_lab', '_media_parser')
    : path.resolve(PROJECT_ROOT, 'drama_library', '.director_reverse_lab', '_media_parser');
  return path.join(baseRoot, 'media_parser.db');
}

export function normalizePlatformFromHint(rawPlatform?: string | null, url?: string | null): {
  key: MediaPlatformKey;
  label: string;
} {
  const p = String(rawPlatform || '').trim().toLowerCase();
  const u = String(url || '').trim().toLowerCase();

  if (p.includes('抖音') || p.includes('douyin') || /douyin\.com|iesdouyin\.com|douyinvod\.com/i.test(u)) {
    return { key: 'douyin', label: '抖音' };
  }
  if (p.includes('哔哩') || p.includes('bili') || /bilibili\.com|b23\.tv|bilivideo\.com|hdslb\.com/i.test(u)) {
    return { key: 'bilibili', label: '哔哩哔哩' };
  }
  if (p.includes('快手') || p.includes('kuaishou') || /kuaishou\.com|chenzhongtech\.com|kwimgs\.com|kwaicdn\.com/i.test(u)) {
    return { key: 'kuaishou', label: '快手' };
  }
  if (p.includes('小红书') || p.includes('xiaohongshu') || p.includes('xhs') || /xiaohongshu\.com|xhslink\.com|xhscdn\.com/i.test(u)) {
    return { key: 'xiaohongshu', label: '小红书' };
  }
  if (p.includes('西瓜') || p.includes('xigua') || /ixigua\.com/i.test(u)) {
    return { key: 'xigua', label: '西瓜视频' };
  }
  return { key: 'other', label: rawPlatform?.trim() || '其他平台' };
}

export function getPlatformReferer(platform: MediaPlatformKey, url?: string | null): string | null {
  const u = String(url || '').toLowerCase();
  if (platform === 'bilibili' || /bilibili\.com|bilivideo\.com|bilivideo\.cn|hdslb\.com|b23\.tv/i.test(u)) {
    return 'https://www.bilibili.com/';
  }
  if (platform === 'douyin' || /douyin\.com|iesdouyin\.com|douyinvod\.com|zjcdn\.com/i.test(u)) {
    return 'https://www.douyin.com/';
  }
  if (platform === 'kuaishou' || /kuaishou\.com|kwimgs\.com|kwaicdn\.com/i.test(u)) {
    return 'https://www.kuaishou.com/';
  }
  if (platform === 'xiaohongshu' || /xiaohongshu\.com|xhslink\.com|xhscdn\.com/i.test(u)) {
    return 'https://www.xiaohongshu.com/';
  }
  if (platform === 'xigua' || /ixigua\.com/i.test(u)) {
    return 'https://www.ixigua.com/';
  }
  return null;
}

function computeMissingFields(res: {
  title: string | null;
  author: string | null;
  description: string | null;
  coverUrl: string | null;
  videoUrl: string | null;
  audioUrl: string | null;
  duration: number | null;
  imageList: string[];
  referer: string | null;
}): string[] {
  const missing: string[] = [];
  if (!res.title) missing.push('title');
  if (!res.author) missing.push('author');
  if (!res.description) missing.push('description');
  if (!res.coverUrl) missing.push('coverUrl');
  if (!res.videoUrl) missing.push('videoUrl');
  if (!res.audioUrl) missing.push('audioUrl');
  if (res.duration === null || res.duration === undefined) missing.push('duration');
  if (!res.imageList.length) missing.push('imageList');
  if (!res.referer) missing.push('referer');
  return missing;
}

function loopbackJsonRequest(
  port: number,
  pathname: string,
  opts: { method?: 'GET' | 'POST'; body?: unknown; timeoutMs?: number } = {},
): Promise<{ status: number; data: Record<string, any> | null; rawText: string }> {
  const method = opts.method || 'GET';
  const timeoutMs = opts.timeoutMs ?? 25_000;
  const payload = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: pathname,
        method,
        timeout: timeoutMs,
        headers: payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
            }
          : undefined,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const rawText = Buffer.concat(chunks).toString('utf8');
          let data: Record<string, any> | null = null;
          try {
            data = JSON.parse(rawText) as Record<string, any>;
          } catch {
            data = null;
          }
          resolve({ status: res.statusCode || 0, data, rawText });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error(`media-parser 请求超时（>${timeoutMs}ms）`)));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// ==================== 本地解析服务生命周期管理（零人工启动、退出即回收） ====================

class LocalMediaParserManager {
  private child: ChildProcess | null = null;
  private startPromise: Promise<boolean> | null = null;
  private port: number = DEFAULT_PARSER_PORT;
  private databasePath: string = resolveDatabasePath();
  private startedAt: string | null = null;
  private lastError: string | null = null;
  private restartTimestamps: number[] = [];
  private shuttingDown = false;
  private hooksRegistered = false;

  private registerExitHooks(): void {
    if (this.hooksRegistered) return;
    this.hooksRegistered = true;
    const cleanup = () => {
      this.stopSync();
    };
    process.once('exit', cleanup);
    process.once('SIGINT', () => {
      this.stopSync();
      process.exit(0);
    });
    process.once('SIGTERM', () => {
      this.stopSync();
      process.exit(0);
    });
  }

  public async checkHealth(timeoutMs = 1500): Promise<boolean> {
    try {
      const resp = await loopbackJsonRequest(this.port, '/api/health', { method: 'GET', timeoutMs });
      return resp.status === 200 && resp.data?.status === 'ok';
    } catch {
      return false;
    }
  }

  public async ensureReady(activeRoot?: string): Promise<boolean> {
    if (this.shuttingDown) return false;
    if (activeRoot) {
      this.databasePath = resolveDatabasePath(activeRoot);
    }

    if (await this.checkHealth(1200)) {
      return true;
    }

    if (this.startPromise) {
      return this.startPromise;
    }

    this.startPromise = this.spawnAndWait().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async spawnAndWait(): Promise<boolean> {
    this.registerExitHooks();

    if (!fs.existsSync(path.join(VENDOR_DIR, 'app.py'))) {
      this.lastError = `未找到本地解析引擎源码：${VENDOR_DIR}/app.py`;
      return false;
    }
    const pythonBin = resolvePythonBin();
    if (!pythonBin) {
      this.lastError = '未找到可用 Python 3 运行时（请确认 vendor/media-parser/.venv 或 python3 已安装）';
      return false;
    }

    const now = Date.now();
    this.restartTimestamps = this.restartTimestamps.filter((ts) => now - ts < RESTART_WINDOW_MS);
    if (this.restartTimestamps.length >= MAX_RESTARTS_IN_WINDOW) {
      this.lastError = `本地解析服务短时间内重启次数已达上限（${MAX_RESTARTS_IN_WINDOW} 次），暂停自动拉起并改用备用内核`;
      return false;
    }
    this.restartTimestamps.push(now);

    try {
      fs.mkdirSync(path.dirname(this.databasePath), { recursive: true });
    } catch (e) {
      this.lastError = `无法创建解析服务 SQLite 目录：${e instanceof Error ? e.message : String(e)}`;
      return false;
    }

    // 若旧子进程仍存活但无响应，先回收
    if (this.child && this.child.exitCode === null && !this.child.killed) {
      try {
        this.child.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.child = null;
    }

    const bootScript = `from app import create_app; create_app().run(host='127.0.0.1', port=${this.port}, use_reloader=False, threaded=True)`;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      API_ONLY: 'true',
      DATABASE_PATH: this.databasePath,
      PYTHONUNBUFFERED: '1',
      FLASK_ENV: 'production',
    };

    let stderrBuf = '';
    const proc = spawn(pythonBin, ['-c', bootScript], {
      cwd: VENDOR_DIR,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = proc;

    proc.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (stderrBuf.length < 4000) stderrBuf += text;
    });
    proc.on('exit', (code, signal) => {
      if (this.child === proc) {
        this.child = null;
      }
      if (!this.shuttingDown && code !== 0) {
        this.lastError = `media-parser 进程异常退出（code=${code ?? 'null'}, signal=${signal ?? 'null'}）${stderrBuf ? `: ${stderrBuf.trim().slice(-240)}` : ''}`;
      }
    });
    proc.on('error', (err) => {
      this.lastError = `启动 media-parser 失败：${err.message}`;
    });

    // 轮询健康检查，最长等待 10 秒
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) {
        this.lastError = this.lastError || `media-parser 启动后提前退出（code=${proc.exitCode}）`;
        return false;
      }
      if (await this.checkHealth(1000)) {
        this.startedAt = new Date().toISOString();
        this.lastError = null;
        return true;
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    this.lastError = `media-parser 启动超时（端口 ${this.port} 未通过 /api/health 检查）`;
    return false;
  }

  public stopSync(): void {
    this.shuttingDown = true;
    const proc = this.child;
    this.child = null;
    if (proc && proc.exitCode === null && !proc.killed) {
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
  }

  public async stopGracefully(): Promise<void> {
    this.shuttingDown = true;
    const proc = this.child;
    this.child = null;
    if (!proc || proc.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve();
      }, 2000);
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        proc.kill('SIGTERM');
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  }

  public getPort(): number {
    return this.port;
  }

  public async getStatus(activeRoot?: string): Promise<MediaParserServiceStatus> {
    if (activeRoot) {
      this.databasePath = resolveDatabasePath(activeRoot);
    }
    const healthy = await this.checkHealth(1200);
    const pin = readUpstreamPin();
    const ytDlpBin = resolveYtDlpBin();
    return {
      running: Boolean((this.child && this.child.exitCode === null) || healthy),
      healthy,
      pid: this.child && this.child.exitCode === null ? this.child.pid ?? null : null,
      port: this.port,
      baseUrl: `http://127.0.0.1:${this.port}`,
      vendorDir: VENDOR_DIR,
      pythonBin: resolvePythonBin(),
      ytDlpBin,
      ytDlpAvailable: Boolean(ytDlpBin),
      databasePath: this.databasePath,
      apiOnly: true,
      pinnedCommit: pin.pinnedCommit || 'b333adceb2ab1c5b7e9867a59772f807efc6fbbd',
      license: pin.license || 'MIT',
      restartCount: this.restartTimestamps.length,
      lastError: this.lastError,
      startedAt: this.startedAt,
      supportedPlatforms: ['抖音', '哔哩哔哩', '快手', '小红书', '西瓜视频'],
    };
  }
}

const parserManager = new LocalMediaParserManager();

export async function warmUpMediaParserService(activeRoot: string): Promise<void> {
  try {
    const ok = await parserManager.ensureReady(activeRoot);
    if (ok) {
      console.log(
        `[media-parser] 本地解析引擎已自动就绪 (API_ONLY=true, http://127.0.0.1:${parserManager.getPort()})`,
      );
    } else {
      const status = await parserManager.getStatus(activeRoot);
      console.warn(
        `[media-parser] 启动未就绪，将在需要时自动降级到备用内核 (${status.lastError || 'unknown'})`,
      );
    }
  } catch (e) {
    console.warn(`[media-parser] 后台预热异常: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export async function getMediaParserServiceStatus(activeRoot?: string): Promise<MediaParserServiceStatus> {
  return parserManager.getStatus(activeRoot);
}

export function stopMediaParserService(): void {
  parserManager.stopSync();
}

// ==================== 主内核调用：media-parser (API_ONLY) ====================

function extractAuthorName(rawAuthor: unknown): string | null {
  if (!rawAuthor) return null;
  if (typeof rawAuthor === 'string') {
    const s = rawAuthor.trim();
    return s || null;
  }
  if (typeof rawAuthor === 'object') {
    const obj = rawAuthor as Record<string, unknown>;
    const nick = String(obj.nickname || obj.name || obj.author || '').trim();
    return nick || null;
  }
  return null;
}

function extractImageUrls(rawList: unknown): string[] {
  if (!Array.isArray(rawList)) return [];
  const urls: string[] = [];
  for (const item of rawList) {
    if (typeof item === 'string' && /^https?:\/\//i.test(item.trim())) {
      urls.push(item.trim());
    } else if (item && typeof item === 'object') {
      const u = String((item as Record<string, unknown>).url || '').trim();
      if (/^https?:\/\//i.test(u)) urls.push(u);
    }
  }
  return Array.from(new Set(urls));
}

function extractVideoUrls(primary: unknown, list: unknown): { videoUrl: string | null; videoList: string[] } {
  const candidates: string[] = [];
  if (typeof primary === 'string' && /^https?:\/\//i.test(primary.trim())) {
    candidates.push(primary.trim());
  }
  if (Array.isArray(list)) {
    for (const item of list) {
      if (typeof item === 'string' && /^https?:\/\//i.test(item.trim())) {
        candidates.push(item.trim());
      }
    }
  }
  const deduped = Array.from(new Set(candidates));
  return {
    videoUrl: deduped[0] || null,
    videoList: deduped,
  };
}

function classifyMediaParserError(
  errorCode: string | null,
  message: string,
  platform: MediaPlatformKey,
): { parseStatus: UnifiedParseStatus; errorCode: string; errorMessage: string } {
  const code = String(errorCode || '').toUpperCase();
  const msg = String(message || '').trim();

  if (
    code.includes('COOKIE') ||
    code.includes('LOGIN') ||
    code.includes('CAPTCHA') ||
    code.includes('RISK') ||
    code.includes('RATE_LIMIT') ||
    /cookie|风控|安全校验|登录|验证码/i.test(msg)
  ) {
    const platformHint =
      platform === 'xiaohongshu'
        ? '小红书当前触发平台风控/登录校验（需有效 Cookie 才能提取媒体流），已明确中止解析，绝不猜测或虚构内容。请保存本地 MP4 后上传继续分析。'
        : platform === 'kuaishou'
          ? '快手当前触发安全校验/Cookie 验证，无法匿名拉取该链接。请更换公开可访问链接，或保存本地 MP4 后上传继续分析。'
          : `目标平台触发访问风控或登录校验（${code || 'RISK_CONTROL'}）：${msg || '需要验证后访问'}。请保存本地 MP4 上传继续。`;
    return {
      parseStatus: 'risk_control',
      errorCode: code || 'PLATFORM_RISK_CONTROL',
      errorMessage: platformHint,
    };
  }

  if (
    code === 'MEDIA_DELETED_OR_PRIVATE' ||
    code === 'MEDIA_NOT_FOUND' ||
    /不存在|已删除|私密|下架|失效/i.test(msg)
  ) {
    return {
      parseStatus: 'not_found',
      errorCode: code || 'MEDIA_NOT_FOUND',
      errorMessage: msg || '目标作品不存在、已被作者删除或设为私密，无法获取媒体流。',
    };
  }

  if (code === 'PLATFORM_NOT_SUPPORTED' || /尚未支持|不支持/i.test(msg)) {
    return {
      parseStatus: 'unsupported',
      errorCode: code || 'PLATFORM_NOT_SUPPORTED',
      errorMessage: msg || '当前主解析内核暂不支持该链接域名。',
    };
  }

  if (code === 'NO_MEDIA_IN_CONTENT') {
    return {
      parseStatus: 'failed',
      errorCode: code,
      errorMessage: msg || '该链接仅包含纯文本内容，不包含可下载的视频或图片资源。',
    };
  }

  return {
    parseStatus: 'failed',
    errorCode: code || 'PARSE_FAILED',
    errorMessage: msg || '主解析引擎未能提取有效媒体地址。',
  };
}

async function parseViaLocalMediaParser(
  activeRoot: string,
  rawUrl: string,
  trace: UnifiedParseAttempt[],
): Promise<UnifiedMediaParseResult> {
  const hintedPlatform = normalizePlatformFromHint(null, rawUrl);
  const ready = await parserManager.ensureReady(activeRoot);
  if (!ready) {
    const status = await parserManager.getStatus(activeRoot);
    const msg = status.lastError || '本地 media-parser 服务未能启动';
    trace.push({
      engine: 'media-parser',
      status: 'failed',
      code: 'SERVICE_UNAVAILABLE',
      detail: msg,
      ts: new Date().toISOString(),
    });
    const base = {
      platform: hintedPlatform.key,
      platformLabel: hintedPlatform.label,
      sourceUrl: rawUrl,
      title: null,
      author: null,
      description: null,
      coverUrl: null,
      videoUrl: null,
      audioUrl: null,
      duration: null,
      imageList: [],
      videoList: [],
      referer: getPlatformReferer(hintedPlatform.key, rawUrl),
    };
    return {
      ...base,
      parseStatus: 'service_unavailable',
      errorCode: 'SERVICE_UNAVAILABLE',
      errorMessage: msg,
      missingFields: computeMissingFields(base),
      parserEngine: 'media-parser',
      failureStage: 'parse',
      attemptTrace: trace,
    };
  }

  try {
    const resp = await loopbackJsonRequest(parserManager.getPort(), '/api/parse', {
      method: 'POST',
      body: { url: rawUrl },
      timeoutMs: 28_000,
    });
    const body = resp.data || {};
    const data = (body.data && typeof body.data === 'object' ? body.data : null) as Record<string, any> | null;
    const platformInfo = normalizePlatformFromHint(data?.platform, rawUrl);
    const isOk = resp.status >= 200 && resp.status < 300 && Boolean(data);

    if (!isOk || !data) {
      const classified = classifyMediaParserError(
        typeof body.error_code === 'string' ? body.error_code : null,
        typeof body.message === 'string' ? body.message : `HTTP ${resp.status}`,
        platformInfo.key,
      );
      trace.push({
        engine: 'media-parser',
        status: classified.parseStatus === 'risk_control' || classified.parseStatus === 'not_found' ? 'blocked' : 'failed',
        code: classified.errorCode,
        detail: `${platformInfo.label} 解析返回 HTTP ${resp.status} (${classified.errorCode}): ${classified.errorMessage}`,
        ts: new Date().toISOString(),
      });
      const base = {
        platform: platformInfo.key,
        platformLabel: platformInfo.label,
        sourceUrl: rawUrl,
        title: null,
        author: null,
        description: null,
        coverUrl: null,
        videoUrl: null,
        audioUrl: null,
        duration: null,
        imageList: [],
        videoList: [],
        referer: getPlatformReferer(platformInfo.key, rawUrl),
      };
      return {
        ...base,
        parseStatus: classified.parseStatus,
        errorCode: classified.errorCode,
        errorMessage: classified.errorMessage,
        missingFields: computeMissingFields(base),
        parserEngine: 'media-parser',
        failureStage: 'parse',
        attemptTrace: trace,
      };
    }

    const { videoUrl, videoList } = extractVideoUrls(data.video_url, data.video_list);
    const imageList = extractImageUrls(data.image_list);
    const audioUrl =
      typeof data.audio_url === 'string' && /^https?:\/\//i.test(data.audio_url.trim())
        ? data.audio_url.trim()
        : null;
    const coverUrl =
      typeof data.cover_url === 'string' && /^https?:\/\//i.test(data.cover_url.trim())
        ? data.cover_url.trim()
        : imageList[0] || null;
    const title = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : null;
    const description = typeof data.desc === 'string' && data.desc.trim() ? data.desc.trim() : null;
    const author = extractAuthorName(data.author);
    const rawDuration =
      typeof data.duration === 'number'
        ? data.duration
        : typeof data.full_duration === 'number'
          ? data.full_duration
          : null;
    const duration = rawDuration !== null && Number.isFinite(rawDuration) && rawDuration > 0 ? Number(rawDuration) : null;
    const referer = getPlatformReferer(platformInfo.key, videoUrl || rawUrl);
    const videoId = typeof data.video_id === 'string' && data.video_id.trim() ? data.video_id.trim() : null;

    const base = {
      platform: platformInfo.key,
      platformLabel: platformInfo.label,
      sourceUrl: rawUrl,
      title,
      author,
      description,
      coverUrl,
      videoUrl,
      audioUrl,
      duration,
      imageList,
      videoList,
      referer,
    };

    // 图集作品明确识别（如快手图集：无 videoUrl 但有 imageList）
    if (!videoUrl && imageList.length > 0) {
      const albumMsg = `识别为${platformInfo.label}图集作品（共 ${imageList.length} 张图片${audioUrl ? ' + 背景音频' : ''}），不含可下载的视频流，未伪造视频分析。`;
      trace.push({
        engine: 'media-parser',
        status: 'blocked',
        code: 'IMAGE_ALBUM_NO_VIDEO',
        detail: albumMsg,
        ts: new Date().toISOString(),
      });
      return {
        ...base,
        parseStatus: 'image_album',
        errorCode: 'IMAGE_ALBUM_NO_VIDEO',
        errorMessage: albumMsg,
        missingFields: computeMissingFields(base),
        parserEngine: 'media-parser',
        failureStage: 'parse',
        videoId,
        attemptTrace: trace,
      };
    }

    if (!videoUrl) {
      const noVidMsg = `${platformInfo.label}链接解析成功但未返回视频流地址（可能为纯音频或受限内容）。`;
      trace.push({
        engine: 'media-parser',
        status: 'failed',
        code: 'NO_VIDEO_URL',
        detail: noVidMsg,
        ts: new Date().toISOString(),
      });
      return {
        ...base,
        parseStatus: 'failed',
        errorCode: 'NO_VIDEO_URL',
        errorMessage: noVidMsg,
        missingFields: computeMissingFields(base),
        parserEngine: 'media-parser',
        failureStage: 'parse',
        videoId,
        attemptTrace: trace,
      };
    }

    trace.push({
      engine: 'media-parser',
      status: 'ok',
      detail: `${platformInfo.label} 解析成功：标题「${(title || '未提供').slice(0, 40)}」，作者=${author || '未知'}，视频流=${videoList.length} 条${audioUrl ? '，含独立音轨' : ''}${referer ? `，Referer=${referer}` : ''}`,
      ts: new Date().toISOString(),
    });

    return {
      ...base,
      parseStatus: 'ok',
      errorCode: null,
      errorMessage: null,
      missingFields: computeMissingFields(base),
      parserEngine: 'media-parser',
      videoId,
      attemptTrace: trace,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    trace.push({
      engine: 'media-parser',
      status: 'failed',
      code: 'MEDIA_PARSER_REQUEST_ERROR',
      detail: `调用本地 media-parser 异常：${msg}`,
      ts: new Date().toISOString(),
    });
    const base = {
      platform: hintedPlatform.key,
      platformLabel: hintedPlatform.label,
      sourceUrl: rawUrl,
      title: null,
      author: null,
      description: null,
      coverUrl: null,
      videoUrl: null,
      audioUrl: null,
      duration: null,
      imageList: [],
      videoList: [],
      referer: getPlatformReferer(hintedPlatform.key, rawUrl),
    };
    return {
      ...base,
      parseStatus: 'service_unavailable',
      errorCode: 'MEDIA_PARSER_REQUEST_ERROR',
      errorMessage: msg,
      missingFields: computeMissingFields(base),
      parserEngine: 'media-parser',
      failureStage: 'parse',
      attemptTrace: trace,
    };
  }
}

// ==================== 备用内核调用：yt-dlp ====================

async function parseViaYtDlp(rawUrl: string, trace: UnifiedParseAttempt[]): Promise<UnifiedMediaParseResult> {
  const hintedPlatform = normalizePlatformFromHint(null, rawUrl);
  const ytDlpBin = resolveYtDlpBin();
  if (!ytDlpBin) {
    const msg = '备用内核 yt-dlp 未安装';
    trace.push({
      engine: 'yt-dlp',
      status: 'failed',
      code: 'YTDLP_NOT_INSTALLED',
      detail: msg,
      ts: new Date().toISOString(),
    });
    const base = {
      platform: hintedPlatform.key,
      platformLabel: hintedPlatform.label,
      sourceUrl: rawUrl,
      title: null,
      author: null,
      description: null,
      coverUrl: null,
      videoUrl: null,
      audioUrl: null,
      duration: null,
      imageList: [],
      videoList: [],
      referer: getPlatformReferer(hintedPlatform.key, rawUrl),
    };
    return {
      ...base,
      parseStatus: 'service_unavailable',
      errorCode: 'YTDLP_NOT_INSTALLED',
      errorMessage: msg,
      missingFields: computeMissingFields(base),
      parserEngine: 'yt-dlp',
      failureStage: 'parse',
      attemptTrace: trace,
    };
  }

  try {
    const { stdout } = await execFileAsync(
      ytDlpBin,
      ['--dump-single-json', '--no-warnings', '--no-playlist', '--socket-timeout', '15', rawUrl],
      { timeout: 30_000, maxBuffer: 12 * 1024 * 1024 },
    );
    const info = JSON.parse(stdout) as Record<string, any>;
    const platformInfo = normalizePlatformFromHint(info.extractor_key || info.extractor, info.webpage_url || rawUrl);

    const formats: Array<Record<string, any>> = Array.isArray(info.formats) ? info.formats : [];
    // 优先选择带音画合一的 MP4，其次选择高画质视频 + 独立音轨（如 B站 DASH）
    const combinedMp4 = formats
      .filter((f) => f.url && f.vcodec && f.vcodec !== 'none' && f.acodec && f.acodec !== 'none' && f.ext === 'mp4')
      .sort((a, b) => (Number(b.height || 0) - Number(a.height || 0)) || (Number(b.tbr || 0) - Number(a.tbr || 0)));
    const videoOnly = formats
      .filter((f) => f.url && f.vcodec && f.vcodec !== 'none' && (!f.acodec || f.acodec === 'none'))
      .sort((a, b) => (Number(b.height || 0) - Number(a.height || 0)) || (Number(b.tbr || 0) - Number(a.tbr || 0)));
    const audioOnly = formats
      .filter((f) => f.url && f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none'))
      .sort((a, b) => Number(b.abr || b.tbr || 0) - Number(a.abr || a.tbr || 0));

    const directUrl =
      combinedMp4[0]?.url ||
      (typeof info.url === 'string' && /^https?:\/\//i.test(info.url) ? info.url : null) ||
      videoOnly[0]?.url ||
      null;
    const videoList = Array.from(
      new Set(
        [directUrl, ...combinedMp4.slice(0, 3).map((f) => f.url), ...videoOnly.slice(0, 2).map((f) => f.url)].filter(
          (u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u),
        ),
      ),
    );
    const audioUrl = !combinedMp4[0]?.url && audioOnly[0]?.url ? String(audioOnly[0].url) : null;
    const referer =
      (typeof info.http_headers?.Referer === 'string' && info.http_headers.Referer) ||
      getPlatformReferer(platformInfo.key, directUrl || rawUrl);

    const title = typeof info.title === 'string' && info.title.trim() ? info.title.trim() : null;
    const author =
      (typeof info.uploader === 'string' && info.uploader.trim()) ||
      (typeof info.channel === 'string' && info.channel.trim()) ||
      null;
    const description = typeof info.description === 'string' && info.description.trim() ? info.description.trim() : null;
    const coverUrl = typeof info.thumbnail === 'string' && /^https?:\/\//i.test(info.thumbnail) ? info.thumbnail : null;
    const duration = typeof info.duration === 'number' && info.duration > 0 ? Number(info.duration.toFixed(2)) : null;

    const base = {
      platform: platformInfo.key,
      platformLabel: platformInfo.label,
      sourceUrl: rawUrl,
      title,
      author,
      description,
      coverUrl,
      videoUrl: directUrl,
      audioUrl,
      duration,
      imageList: [],
      videoList,
      referer,
    };

    if (!directUrl) {
      const msg = '备用内核 yt-dlp 未能提取到可下载的视频直链';
      trace.push({
        engine: 'yt-dlp',
        status: 'failed',
        code: 'YTDLP_NO_VIDEO_URL',
        detail: msg,
        ts: new Date().toISOString(),
      });
      return {
        ...base,
        parseStatus: 'failed',
        errorCode: 'YTDLP_NO_VIDEO_URL',
        errorMessage: msg,
        missingFields: computeMissingFields(base),
        parserEngine: 'yt-dlp',
        failureStage: 'parse',
        videoId: typeof info.id === 'string' ? info.id : null,
        attemptTrace: trace,
      };
    }

    trace.push({
      engine: 'yt-dlp',
      status: 'ok',
      detail: `备用内核 yt-dlp 解析成功：平台=${platformInfo.label}，标题「${(title || '未提供').slice(0, 40)}」${duration ? `，时长=${duration}s` : ''}`,
      ts: new Date().toISOString(),
    });

    return {
      ...base,
      parseStatus: 'ok',
      errorCode: null,
      errorMessage: null,
      missingFields: computeMissingFields(base),
      parserEngine: 'yt-dlp',
      videoId: typeof info.id === 'string' ? info.id : null,
      attemptTrace: trace,
    };
  } catch (e) {
    const rawMsg =
      (e && typeof e === 'object' && 'stderr' in e && typeof (e as any).stderr === 'string' && (e as any).stderr.trim()) ||
      (e instanceof Error ? e.message : String(e));
    const cleanMsg = rawMsg.split('\n').slice(-2).join(' ').trim().slice(0, 260);
    const isRisk = /cookies|fresh cookies|login|412|captcha|sign in/i.test(cleanMsg);
    const isNotFound = /404|not found|deleted|unavailable|removed/i.test(cleanMsg);
    const status: UnifiedParseStatus = isRisk ? 'risk_control' : isNotFound ? 'not_found' : 'failed';
    const code = isRisk ? 'YTDLP_RISK_CONTROL' : isNotFound ? 'YTDLP_NOT_FOUND' : 'YTDLP_PARSE_FAILED';
    trace.push({
      engine: 'yt-dlp',
      status: isRisk || isNotFound ? 'blocked' : 'failed',
      code,
      detail: `备用内核 yt-dlp 失败 (${code}): ${cleanMsg}`,
      ts: new Date().toISOString(),
    });
    const base = {
      platform: hintedPlatform.key,
      platformLabel: hintedPlatform.label,
      sourceUrl: rawUrl,
      title: null,
      author: null,
      description: null,
      coverUrl: null,
      videoUrl: null,
      audioUrl: null,
      duration: null,
      imageList: [],
      videoList: [],
      referer: getPlatformReferer(hintedPlatform.key, rawUrl),
    };
    return {
      ...base,
      parseStatus: status,
      errorCode: code,
      errorMessage: cleanMsg,
      missingFields: computeMissingFields(base),
      parserEngine: 'yt-dlp',
      failureStage: 'parse',
      attemptTrace: trace,
    };
  }
}

// ==================== 统一解析入口（自动选择内核 + 有界备用降级，无需小白手工切换） ====================

export async function parseMediaLinkUnified(
  activeRoot: string,
  rawInput: string,
  opts: {
    /** 仅内部诊断/验证降级路径使用，正常业务流程始终为 auto */
    preferredEngine?: 'auto' | 'media-parser' | 'yt-dlp';
  } = {},
): Promise<UnifiedMediaParseResult> {
  const trace: UnifiedParseAttempt[] = [];
  const urlMatch = String(rawInput || '').trim().match(/https?:\/\/[^\s"'<>]+/i);
  const cleanUrl = urlMatch ? urlMatch[0].replace(/[，。；！？、）】》]+$/, '') : '';
  const mode = opts.preferredEngine || 'auto';

  if (!cleanUrl) {
    const base = {
      platform: 'other' as MediaPlatformKey,
      platformLabel: '未知平台',
      sourceUrl: String(rawInput || '').trim(),
      title: null,
      author: null,
      description: null,
      coverUrl: null,
      videoUrl: null,
      audioUrl: null,
      duration: null,
      imageList: [],
      videoList: [],
      referer: null,
    };
    return {
      ...base,
      parseStatus: 'failed',
      errorCode: 'INVALID_URL',
      errorMessage: '未在输入内容中识别到有效的 http/https 作品链接',
      missingFields: computeMissingFields(base),
      parserEngine: 'none',
      failureStage: 'parse',
      attemptTrace: trace,
    };
  }

  // 安全预检，拒绝内网/私网地址
  try {
    await assertSafePublicUrl(cleanUrl);
  } catch (e) {
    const msg = e instanceof Error ? e.message : '链接未通过公网安全校验';
    const hinted = normalizePlatformFromHint(null, cleanUrl);
    const base = {
      platform: hinted.key,
      platformLabel: hinted.label,
      sourceUrl: cleanUrl,
      title: null,
      author: null,
      description: null,
      coverUrl: null,
      videoUrl: null,
      audioUrl: null,
      duration: null,
      imageList: [],
      videoList: [],
      referer: getPlatformReferer(hinted.key, cleanUrl),
    };
    return {
      ...base,
      parseStatus: 'failed',
      errorCode: 'UNSAFE_OR_UNREACHABLE_URL',
      errorMessage: msg,
      missingFields: computeMissingFields(base),
      parserEngine: 'none',
      failureStage: 'parse',
      attemptTrace: trace,
    };
  }

  if (mode === 'yt-dlp') {
    trace.push({
      engine: 'media-parser',
      status: 'fallback',
      code: 'DIAGNOSTIC_SKIP_PRIMARY',
      detail: '诊断模式跳过主内核，直接验证备用内核 yt-dlp',
      ts: new Date().toISOString(),
    });
    return parseViaYtDlp(cleanUrl, trace);
  }

  // 1. 优先主内核：本地自动托管的 media-parser (API_ONLY)
  const primary = await parseViaLocalMediaParser(activeRoot, cleanUrl, trace);
  if (primary.parseStatus === 'ok' || mode === 'media-parser') {
    return primary;
  }

  // 明确业务终止态（图集、风控 Cookie 墙、已删除/私密作品）不无意义重试；
  // 仅当主内核服务不可用、平台不支持或通用解析失败时自动降级到 yt-dlp（有界单次降级，绝不无限重试）
  const shouldFallbackToYtDlp =
    primary.parseStatus === 'service_unavailable' ||
    primary.parseStatus === 'unsupported' ||
    primary.parseStatus === 'failed';

  if (!shouldFallbackToYtDlp) {
    return primary;
  }

  trace.push({
    engine: 'media-parser',
    status: 'fallback',
    code: primary.errorCode || primary.parseStatus.toUpperCase(),
    detail: `主内核未返回视频流（${primary.parseStatus}），自动降级尝试备用内核 yt-dlp（单次有界降级）`,
    ts: new Date().toISOString(),
  });

  const backup = await parseViaYtDlp(cleanUrl, trace);
  if (backup.parseStatus === 'ok') {
    return backup;
  }

  // 两者都失败时，保留更有语义的主内核错误（如 primary 为 failed 且 yt-dlp 未安装）
  if (backup.errorCode === 'YTDLP_NOT_INSTALLED') {
    return { ...primary, attemptTrace: trace };
  }
  return {
    ...backup,
    errorMessage: `主解析引擎（${primary.errorCode || primary.parseStatus}）与备用引擎 yt-dlp（${backup.errorCode || backup.parseStatus}）均未能提取真实视频流：${primary.errorMessage || backup.errorMessage}`,
    attemptTrace: trace,
  };
}

// ==================== 真实媒体下载器（支持平台 Referer + DASH 音画合并 + ffprobe 强校验） ====================

function streamDownloadToPath(
  rawUrl: string,
  destPath: string,
  opts: { referer?: string | null; maxBytes?: number; timeoutMs?: number; maxRedirects?: number } = {},
): Promise<{ finalUrl: string; bytes: number; contentType: string }> {
  const maxBytes = opts.maxBytes ?? 200 * 1024 * 1024;
  const timeoutMs = opts.timeoutMs ?? 45_000;
  const maxRedirects = opts.maxRedirects ?? 6;

  const attempt = async (
    currentUrl: string,
    redirectsLeft: number,
  ): Promise<{ finalUrl: string; bytes: number; contentType: string }> => {
    const parsed = await assertSafePublicUrl(currentUrl);
    return new Promise((resolve, reject) => {
      const client = parsed.protocol === 'https:' ? https : http;
      const headers: Record<string, string> = {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: '*/*',
      };
      if (opts.referer) {
        headers.Referer = opts.referer;
        try {
          headers.Origin = new URL(opts.referer).origin;
        } catch {
          // ignore
        }
      }

      const req = client.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
          path: `${parsed.pathname}${parsed.search}`,
          method: 'GET',
          headers,
          timeout: timeoutMs,
        },
        (res) => {
          const status = res.statusCode || 0;
          const loc = res.headers.location;
          if (status >= 300 && status < 400 && loc) {
            res.resume();
            if (redirectsLeft <= 0) {
              reject(new Error('媒体地址重定向次数过多'));
              return;
            }
            let nextUrl: string;
            try {
              nextUrl = new URL(loc, currentUrl).toString();
            } catch {
              reject(new Error('媒体跳转地址格式无效'));
              return;
            }
            attempt(nextUrl, redirectsLeft - 1).then(resolve, reject);
            return;
          }

          if (status < 200 || status >= 300) {
            res.resume();
            reject(new Error(`媒体 CDN 返回 HTTP ${status}`));
            return;
          }

          const contentType = String(res.headers['content-type'] || '');
          if (/text\/html|application\/json|application\/xml/i.test(contentType)) {
            res.resume();
            reject(new Error(`媒体地址返回了非音视频内容（${contentType}）`));
            return;
          }

          fs.mkdirSync(path.dirname(destPath), { recursive: true });
          const tmpPath = `${destPath}.part.${process.pid}.${Date.now()}`;
          const out = fs.createWriteStream(tmpPath);
          let bytes = 0;
          let failed = false;

          const cleanup = (err: Error) => {
            if (failed) return;
            failed = true;
            out.destroy();
            try {
              if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
            } catch {
              // ignore
            }
            reject(err);
          };

          res.on('data', (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > maxBytes) {
              req.destroy();
              cleanup(new Error(`媒体文件超过上限（>${Math.round(maxBytes / 1024 / 1024)}MB）`));
              return;
            }
            out.write(chunk);
          });
          res.on('error', (err) => cleanup(err));
          res.on('end', () => {
            if (failed) return;
            out.end(() => {
              if (bytes < 10 * 1024) {
                cleanup(new Error(`下载的文件过小（仅 ${bytes} 字节），非有效媒体流`));
                return;
              }
              fs.renameSync(tmpPath, destPath);
              resolve({ finalUrl: currentUrl, bytes, contentType });
            });
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('媒体流下载超时')));
      req.on('error', reject);
      req.end();
    });
  };

  return attempt(rawUrl, maxRedirects);
}

export async function downloadUnifiedMediaVideo(
  parsed: UnifiedMediaParseResult,
  destPath: string,
): Promise<DownloadParsedMediaResult> {
  const trace: UnifiedParseAttempt[] = [];
  const candidates = Array.from(
    new Set([parsed.videoUrl, ...parsed.videoList].filter((u): u is string => Boolean(u && /^https?:\/\//i.test(u)))),
  ).slice(0, 3);

  if (candidates.length === 0) {
    return {
      ok: false,
      failureStage: 'download',
      errorCode: 'NO_DOWNLOADABLE_VIDEO_URL',
      errorMessage: '解析结果中没有可下载的视频流地址',
      trace,
    };
  }

  const referer = parsed.referer || getPlatformReferer(parsed.platform, candidates[0]);
  let lastError = '所有视频流镜像下载失败';

  for (let i = 0; i < candidates.length; i++) {
    const candidateUrl = candidates[i];
    try {
      const dl = await streamDownloadToPath(candidateUrl, destPath, { referer });
      let probe = verifyRealVideoFile(destPath);

      if (!probe.valid) {
        try {
          if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
        } catch {
          // ignore
        }
        lastError = probe.error || '下载文件未通过 ffprobe 视频轨校验';
        trace.push({
          engine: 'download',
          status: 'failed',
          code: 'FFPROBE_INVALID',
          detail: `视频流 #${i + 1} 未通过 ffprobe 校验：${lastError}`,
          ts: new Date().toISOString(),
        });
        continue;
      }

      // 若下载的 DASH 视频无音轨且解析提供了独立 audioUrl（如部分 B 站视频），自动下载音频并用 ffmpeg 封装
      let mergedAudio = false;
      if (!probe.hasAudio && parsed.audioUrl) {
        const audioTmp = `${destPath}.audio.tmp`;
        const muxTmp = `${destPath}.mux.mp4`;
        try {
          await streamDownloadToPath(parsed.audioUrl, audioTmp, { referer, timeoutMs: 30_000 });
          await execFileAsync(
            resolveFfmpegBin(),
            ['-y', '-i', destPath, '-i', audioTmp, '-c:v', 'copy', '-c:a', 'aac', '-shortest', muxTmp],
            { timeout: 45_000 },
          );
          const mergedProbe = verifyRealVideoFile(muxTmp);
          if (mergedProbe.valid && mergedProbe.hasAudio) {
            fs.renameSync(muxTmp, destPath);
            probe = mergedProbe;
            mergedAudio = true;
          }
        } catch {
          // 音频合并失败时保留已验证的视频轨，不丢弃真实视频
        } finally {
          for (const f of [audioTmp, muxTmp]) {
            try {
              if (fs.existsSync(f)) fs.unlinkSync(f);
            } catch {
              // ignore
            }
          }
        }
      }

      trace.push({
        engine: 'download',
        status: 'ok',
        detail: `下载并校验真实视频成功（${(probe.sizeBytes / 1024 / 1024).toFixed(2)} MB，${probe.width}×${probe.height}，${probe.durationSec}s，${probe.videoCodec}${probe.hasAudio ? ` + ${probe.audioCodec}` : ' 无音轨'}${referer ? `，Referer=${referer}` : ''}${mergedAudio ? '，已合并独立音轨' : ''}）`,
        ts: new Date().toISOString(),
      });

      return {
        ok: true,
        usedUrl: dl.finalUrl,
        refererUsed: referer,
        mergedAudio,
        probe,
        trace,
      };
    } catch (e) {
      lastError = e instanceof Error ? e.message : '视频下载异常';
      trace.push({
        engine: 'download',
        status: 'failed',
        code: isNetworkErrorLike(e) ? 'DOWNLOAD_NETWORK_ERROR' : 'DOWNLOAD_HTTP_ERROR',
        detail: `视频流 #${i + 1} 下载失败：${lastError}`,
        ts: new Date().toISOString(),
      });
    }
  }

  return {
    ok: false,
    failureStage: 'download',
    errorCode: 'MEDIA_DOWNLOAD_FAILED',
    errorMessage: `链接解析成功，但真实视频下载失败（${lastError}）`,
    refererUsed: referer,
    trace,
  };
}
