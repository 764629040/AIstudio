import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { GoogleGenAI } from '@google/genai';

const execFileAsync = promisify(execFile);
const FFMPEG_BIN = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
import { extractPitchFieldsFromText } from './importer.ts';
import {
  pickLatestLogicalUnitFiles,
  FORBIDDEN_EMOTIONS,
  RELATIVE_DIRS,
  EMPTY_BUZZWORDS,
  type LintReport,
} from './linter.ts';

export type AiChannelProvider = 'openai-compatible' | 'gemini';

export interface AiChannelConfig {
  enabled: boolean;
  provider: AiChannelProvider;
  label: string;
  baseUrl: string;
  apiKey: string;
  textModel: string;
  imageModel: string;
  updatedAt?: string;
}

export interface AiChannelPublicView extends Omit<AiChannelConfig, 'apiKey'> {
  hasApiKey: boolean;
  apiKeyMask: string;
  hasEnvGeminiKey: boolean;
}

export const DEFAULT_LOCAL_DEBUG_CHANNEL: AiChannelConfig = {
  enabled: true,
  provider: 'openai-compatible',
  label: 'Antigravity CLI 本地调试网关',
  baseUrl: process.env.AGY_GATEWAY_URL?.trim() || 'http://127.0.0.1:18765',
  apiKey: '',
  textModel: process.env.AGY_TEXT_MODEL?.trim() || 'gemini-4-carbon-low',
  imageModel: process.env.AGY_IMAGE_MODEL?.trim() || 'agy-image-generator',
};

function configFilePath(activeRoot: string): string {
  return path.join(activeRoot, '.studio_ai_channel.json');
}

export function loadAiChannelConfig(activeRoot: string): AiChannelConfig {
  const file = configFilePath(activeRoot);
  if (!fs.existsSync(file)) {
    return { ...DEFAULT_LOCAL_DEBUG_CHANNEL };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<AiChannelConfig>;
    return {
      enabled: raw.enabled ?? DEFAULT_LOCAL_DEBUG_CHANNEL.enabled,
      provider: raw.provider === 'gemini' ? 'gemini' : 'openai-compatible',
      label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : DEFAULT_LOCAL_DEBUG_CHANNEL.label,
      baseUrl: typeof raw.baseUrl === 'string' && raw.baseUrl.trim() ? raw.baseUrl.trim() : DEFAULT_LOCAL_DEBUG_CHANNEL.baseUrl,
      apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '',
      textModel: typeof raw.textModel === 'string' && raw.textModel.trim() ? raw.textModel.trim() : DEFAULT_LOCAL_DEBUG_CHANNEL.textModel,
      imageModel: typeof raw.imageModel === 'string' && raw.imageModel.trim() ? raw.imageModel.trim() : DEFAULT_LOCAL_DEBUG_CHANNEL.imageModel,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined,
    };
  } catch {
    return { ...DEFAULT_LOCAL_DEBUG_CHANNEL };
  }
}

export function saveAiChannelConfig(activeRoot: string, patch: Partial<AiChannelConfig>): AiChannelConfig {
  const current = loadAiChannelConfig(activeRoot);
  const next: AiChannelConfig = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled,
    provider: patch.provider === 'gemini' ? 'gemini' : patch.provider === 'openai-compatible' ? 'openai-compatible' : current.provider,
    label: typeof patch.label === 'string' && patch.label.trim() ? patch.label.trim() : current.label,
    baseUrl: typeof patch.baseUrl === 'string' ? patch.baseUrl.trim().replace(/\/+$/, '') : current.baseUrl,
    apiKey: patch.apiKey !== undefined ? (patch.apiKey === '__KEEP__' ? current.apiKey : String(patch.apiKey).trim()) : current.apiKey,
    textModel: typeof patch.textModel === 'string' && patch.textModel.trim() ? patch.textModel.trim() : current.textModel,
    imageModel: typeof patch.imageModel === 'string' && patch.imageModel.trim() ? patch.imageModel.trim() : current.imageModel,
    updatedAt: new Date().toISOString(),
  };
  fs.mkdirSync(activeRoot, { recursive: true });
  fs.writeFileSync(configFilePath(activeRoot), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

export function toPublicAiChannelView(cfg: AiChannelConfig): AiChannelPublicView {
  const mask = cfg.apiKey
    ? cfg.apiKey.length <= 8
      ? '****'
      : `${cfg.apiKey.slice(0, 4)}****${cfg.apiKey.slice(-4)}`
    : '';
  return {
    enabled: cfg.enabled,
    provider: cfg.provider,
    label: cfg.label,
    baseUrl: cfg.baseUrl,
    textModel: cfg.textModel,
    imageModel: cfg.imageModel,
    updatedAt: cfg.updatedAt,
    hasApiKey: Boolean(cfg.apiKey),
    apiKeyMask: mask,
    hasEnvGeminiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
  };
}

/**
 * 使用 node:http / node:https 直连请求，绕过全局 HTTP_PROXY（防止 127.0.0.1 被代理拦截返回 502）。
 */
function directHttpRequest(
  rawUrl: string,
  options: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string; timeoutMs?: number },
): Promise<{ status: number; buffer: Buffer; contentType: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(rawUrl);
    const client = parsed.protocol === 'https:' ? https : http;
    const reqHeaders: Record<string, string> = { ...(options.headers || {}) };
    if (options.body !== undefined) {
      reqHeaders['Content-Length'] = String(Buffer.byteLength(options.body, 'utf8'));
    }
    const req = client.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: options.method || 'GET',
        headers: reqHeaders,
        timeout: options.timeoutMs ?? 180000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            buffer: Buffer.concat(chunks),
            contentType: String(res.headers['content-type'] || ''),
          });
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`请求超时（>${Math.round((options.timeoutMs ?? 180000) / 1000)}s）`));
    });
    req.on('error', reject);
    if (options.body) {
      req.write(options.body);
    }
    req.end();
  });
}

function buildGatewayEndpoint(baseUrl: string, endpoint: string): string {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  const cleanPath = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  if (cleanBase.endsWith('/v1') && cleanPath.startsWith('/v1/')) {
    return `${cleanBase}${cleanPath.slice(3)}`;
  }
  return `${cleanBase}${cleanPath}`;
}

export async function testAiChannelConnection(
  activeRoot: string,
  override?: Partial<AiChannelConfig>,
): Promise<{
  ok: boolean;
  provider: AiChannelProvider;
  latencyMs: number;
  models: string[];
  gatewayInfo?: Record<string, unknown>;
  error?: string;
}> {
  const baseCfg = loadAiChannelConfig(activeRoot);
  const cfg: AiChannelConfig = {
    ...baseCfg,
    ...override,
    apiKey: override?.apiKey === '__KEEP__' ? baseCfg.apiKey : override?.apiKey ?? baseCfg.apiKey,
  };
  const t0 = Date.now();

  if (cfg.provider === 'gemini') {
    const key = cfg.apiKey || process.env.GEMINI_API_KEY?.trim() || '';
    if (!key) {
      return { ok: false, provider: 'gemini', latencyMs: 0, models: [], error: '未填 Gemini API Key 且环境变量 GEMINI_API_KEY 为空' };
    }
    return {
      ok: true,
      provider: 'gemini',
      latencyMs: Date.now() - t0,
      models: [resolveGeminiTextModel(cfg)],
    };
  }

  if (!cfg.baseUrl) {
    return { ok: false, provider: 'openai-compatible', latencyMs: 0, models: [], error: '请填写调试网关 Base URL' };
  }

  try {
    let gatewayInfo: Record<string, unknown> | undefined;
    const healthRoot = cfg.baseUrl.replace(/\/v1\/?$/, '').replace(/\/+$/, '');
    try {
      const hRes = await directHttpRequest(`${healthRoot}/health`, { timeoutMs: 5000 });
      if (hRes.status >= 200 && hRes.status < 300) {
        gatewayInfo = JSON.parse(hRes.buffer.toString('utf8')) as Record<string, unknown>;
      }
    } catch {
      // 标准 OpenAI 兼容服务可能无 /health，继续测 /v1/models
    }

    const headers: Record<string, string> = {};
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
    const mUrl = buildGatewayEndpoint(cfg.baseUrl, '/v1/models');
    const mRes = await directHttpRequest(mUrl, { headers, timeoutMs: 8000 });
    if (mRes.status < 200 || mRes.status >= 300) {
      throw new Error(`HTTP ${mRes.status}: ${mRes.buffer.toString('utf8').slice(0, 240)}`);
    }
    const parsed = JSON.parse(mRes.buffer.toString('utf8')) as { data?: { id?: string }[] };
    const models = Array.isArray(parsed.data)
      ? parsed.data.map((m) => String(m.id || '')).filter(Boolean)
      : [];
    return {
      ok: true,
      provider: 'openai-compatible',
      latencyMs: Date.now() - t0,
      models,
      gatewayInfo,
    };
  } catch (e) {
    return {
      ok: false,
      provider: 'openai-compatible',
      latencyMs: Date.now() - t0,
      models: [],
      error: e instanceof Error ? e.message : '连接调试通道失败',
    };
  }
}

export function cleanModelJsonOutput(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/i);
  if (fenced) return fenced[1].trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed.replace(/^```[a-z]*\r?\n?/i, '').replace(/\r?\n?```$/, '').trim();
}

function isLocalGatewayUnreachableError(err: unknown, baseUrl: string): boolean {
  const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(baseUrl.trim());
  if (!isLocal) return false;
  const msg = err instanceof Error ? err.message : String(err || '');
  return /ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|connect ECONN/i.test(msg);
}

function resolveGeminiTextModel(cfg: AiChannelConfig): string {
  const configured = cfg.provider === 'gemini' && cfg.textModel ? cfg.textModel.trim() : '';
  const envModel = process.env.GEMINI_MODEL?.trim() || '';
  const candidate = configured || envModel || 'gemini-4-hydrogen';
  // 屏蔽已废弃旧模型名（含 gemini-1.5 / 2.0 / 2.5），自动映射至受支持模型
  if (/^gemini-(1\.5|2\.0|2\.5|pro\b)/i.test(candidate)) return 'gemini-4-hydrogen';
  return candidate;
}

export type GeminiErrorCategory =
  | 'RATE_LIMITED'
  | 'SERVICE_UNAVAILABLE'
  | 'SERVER_ERROR'
  | 'GATEWAY_TIMEOUT'
  | 'DEADLINE_EXCEEDED'
  | 'NETWORK_ERROR'
  | 'AUTH_ERROR'
  | 'QUOTA_EXCEEDED'
  | 'UNKNOWN_ERROR';

export interface GeminiFallbackAttempt {
  model: string;
  attempt: number;
  durationMs: number;
  errorCategory: GeminiErrorCategory;
  statusCode?: number;
  message?: string;
}

export interface GeminiFallbackTrace {
  primaryModel: string;
  usedModel: string;
  degraded: boolean;
  attempts: GeminiFallbackAttempt[];
  succeeded?: boolean;
  totalDurationMs?: number;
}

export interface StudioTextAIResult {
  text: string;
  engine: string;
  fallbackTrace?: GeminiFallbackTrace;
}

export interface GeminiErrorWithFallbackTrace extends Error {
  fallbackTrace?: GeminiFallbackTrace;
}

export type GeminiGenerateContentTransport = (params: {
  geminiKey: string;
  model: string;
  contents: unknown;
  config: Record<string, unknown>;
}) => Promise<{ text?: string }>;

let geminiGenerateContentTransportOverride: GeminiGenerateContentTransport | null = null;

/**
 * 仅供离线测试注入底层 Gemini generateContent 桩，生产环境恒为 null（走真实 GoogleGenAI SDK）。
 */
export function setGeminiGenerateContentTransportForTest(
  transport: GeminiGenerateContentTransport | null,
): void {
  geminiGenerateContentTransportOverride = transport;
}

export function getFallbackTraceFromError(err: unknown): GeminiFallbackTrace | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const trace = (err as { fallbackTrace?: unknown }).fallbackTrace;
  if (!trace || typeof trace !== 'object') return undefined;
  const rec = trace as Partial<GeminiFallbackTrace>;
  if (typeof rec.primaryModel !== 'string' || !Array.isArray(rec.attempts)) return undefined;
  return trace as GeminiFallbackTrace;
}

function attachFallbackTraceToError(err: unknown, trace: GeminiFallbackTrace): void {
  if (!err || typeof err !== 'object') return;
  try {
    (err as GeminiErrorWithFallbackTrace).fallbackTrace = trace;
  } catch {
    // 忽略不可扩展或冻结对象，保持原有异常处理行为不变
  }
}

function escapeRegExpLiteral(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 将底层异常信息清洗为安全错误摘要：
 * - 严禁返回 API Key、Authorization Header、完整请求头、完整请求正文、用户隐私数据及含凭证的 URL 参数。
 */
export function sanitizeGeminiErrorMessage(raw: string, secretsToMask: string[] = []): string {
  let text = String(raw || '');
  if (!text) return '';

  // 1) 显式运行时密钥精确替换
  const dynamicSecrets = [
    ...secretsToMask,
    process.env.GEMINI_API_KEY?.trim() || '',
    process.env.GOOGLE_API_KEY?.trim() || '',
  ].filter((s) => s && s.length >= 6);
  for (const secret of dynamicSecrets) {
    text = text.replace(new RegExp(escapeRegExpLiteral(secret), 'g'), '[REDACTED_API_KEY]');
  }

  // 2) 剥离完整请求头块与完整请求正文块（避免误泄露 prompt/payload/headers）
  text = text.replace(
    /["']?(?:request[_-\s]?)?headers["']?\s*[:=]\s*\{[\s\S]*?\}/gi,
    'headers=[REDACTED_HEADERS]',
  );
  text = text.replace(
    /["']?\b(?:request[_-]?)?(?:body|payload|contents|messages|systemInstruction|prompt)\b["']?\s*[:=]\s*(?:\{[\s\S]*|\[[\s\S]*|"[^"]*"|'[^']*')/gi,
    '[REDACTED_REQUEST_BODY]',
  );

  // 3) 脱敏 URL 中的 userinfo 与含凭证的查询参数
  text = text.replace(/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1[REDACTED]@');
  text = text.replace(
    /([?&](?:key|api_?key|token|access_?token|refresh_?token|id_?token|auth|authorization|signature|sig|secret|password|pwd|session|client_?secret|x-goog-api-key|x-api-key)=)[^&\s"'<>)}\]]+/gi,
    '$1[REDACTED]',
  );

  // 4) 脱敏 Authorization / Bearer / Basic / Cookie / API Key 键值
  text = text.replace(
    /\bauthorization\s*[:=]\s*["']?(?:bearer|basic|token)\s+[^\s"',;}\])]+["']?/gi,
    'Authorization: [REDACTED]',
  );
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, 'Bearer [REDACTED]');
  text = text.replace(/\bBasic\s+[A-Za-z0-9+/=]{8,}/gi, 'Basic [REDACTED]');
  text = text.replace(
    /\b(?:x-goog-api-key|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|session[_-]?token|set-cookie|cookie)\s*[:=]\s*["']?[^\s"',;}\])]+["']?/gi,
    '[REDACTED_CREDENTIAL]',
  );
  text = text.replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, '[REDACTED_API_KEY]');
  text = text.replace(/\bsk-(?:proj-)?[0-9A-Za-z_-]{16,}\b/g, '[REDACTED_API_KEY]');

  // 5) 脱敏常见用户隐私数据（邮箱、手机号、身份证号）
  text = text.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]');
  text = text.replace(/(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g, '[REDACTED_ID]');
  text = text.replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '[REDACTED_PHONE]');
  text = text.replace(/(?:\+\d{1,3}[-.\s]?)\(?\d{2,4}\)?[-.\s]\d{3,4}[-.\s]\d{4}\b/g, '[REDACTED_PHONE]');

  // 6) 折叠空白并限制摘要长度
  text = text.replace(/\s+/g, ' ').trim();
  const MAX_SUMMARY_LEN = 220;
  if (text.length > MAX_SUMMARY_LEN) {
    text = `${text.slice(0, MAX_SUMMARY_LEN - 1)}…`;
  }
  return text;
}

function asValidHttpStatus(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isInteger(val) && val >= 100 && val <= 599) {
    return val;
  }
  return undefined;
}

function extractHttpStatusCode(err: unknown): number | undefined {
  if (err && typeof err === 'object') {
    const e = err as Record<string, unknown>;
    const direct =
      asValidHttpStatus(e.status) ??
      asValidHttpStatus(e.statusCode) ??
      asValidHttpStatus((e.response as Record<string, unknown> | undefined)?.status) ??
      asValidHttpStatus((e.response as Record<string, unknown> | undefined)?.statusCode) ??
      asValidHttpStatus((e.error as Record<string, unknown> | undefined)?.code) ??
      asValidHttpStatus((e.cause as Record<string, unknown> | undefined)?.status) ??
      asValidHttpStatus((e.cause as Record<string, unknown> | undefined)?.statusCode);
    if (direct !== undefined) return direct;
  }

  // 仅从明确的 HTTP/API 状态码语法中提取，禁止把普通数字误认为 HTTP 状态码
  const msg = err instanceof Error ? err.message : String(err || '');
  const patterns = [
    /\bgot\s+status:\s*(4\d\d|5\d\d)\b/i,
    /\bHTTP\s*(?:status\s*)?(4\d\d|5\d\d)\b/i,
    /\bstatus(?:\s*code)?\s*[:=]\s*(4\d\d|5\d\d)\b/i,
    /"code"\s*:\s*(4\d\d|5\d\d)\b/,
    /\[(4\d\d|5\d\d)\s+[A-Za-z]/,
    /\b(401|403|408|429|500|502|503|504)\s+(?:Unauthorized|Forbidden|Request\s+Timeout|Too\s+Many\s+Requests|Internal\s+Server\s+Error|Bad\s+Gateway|Service\s+Unavailable|Gateway\s+Timeout)\b/i,
  ];
  for (const re of patterns) {
    const m = msg.match(re);
    if (m) {
      const code = Number(m[1]);
      if (Number.isInteger(code) && code >= 400 && code <= 599) return code;
    }
  }
  return undefined;
}

function extractApiStatusString(err: unknown): string {
  if (err && typeof err === 'object') {
    const e = err as Record<string, unknown>;
    const nested = (e.error as Record<string, unknown> | undefined)?.status;
    if (typeof nested === 'string' && nested.trim()) return nested.trim().toUpperCase();
    if (typeof e.status === 'string' && e.status.trim()) return e.status.trim().toUpperCase();
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  const m = msg.match(/"status"\s*:\s*"([A-Z_]+)"/);
  return m ? m[1] : '';
}

function extractNodeErrorCode(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const e = err as Record<string, unknown>;
  if (typeof e.code === 'string' && e.code.trim()) return e.code.trim().toUpperCase();
  const cause = e.cause as Record<string, unknown> | undefined;
  if (cause && typeof cause.code === 'string' && cause.code.trim()) {
    return cause.code.trim().toUpperCase();
  }
  return '';
}

const EXPLICIT_QUOTA_RE =
  /QUOTA_EXCEEDED|quota\s+exceeded|exceeded\s+(?:your\s+)?(?:current\s+)?quota|insufficient[_\s]+quota|daily\s+limit\s+exceeded|billing\s+(?:not\s+enabled|disabled|limit)|GenerateRequestsPerDay|free_tier_requests|配额耗尽|配额不足/i;

const EXPLICIT_AUTH_RE =
  /\b(UNAUTHENTICATED|PERMISSION_DENIED|API_KEY_INVALID|INVALID_API_KEY)\b|API\s+key\s+not\s+valid|invalid\s+api\s+key|authentication\s+failed|invalid\s+credentials|unauthorized|forbidden|认证失败|权限不足/i;

const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ECONNABORTED',
  'ERR_SOCKET_CLOSED',
  'UND_ERR_SOCKET',
]);

const TIMEOUT_CODES = new Set([
  'ETIMEDOUT',
  'ESOCKETTIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

/**
 * 严格基于真实错误对象分类底层失败原因（禁止依据耗时猜测，缺少状态码时不伪造 HTTP 码）。
 */
export function classifyGeminiError(err: unknown): {
  errorCategory: GeminiErrorCategory;
  statusCode?: number;
} {
  const errName = err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err || '');
  const statusCode = extractHttpStatusCode(err);
  const apiStatus = extractApiStatusString(err);
  const nodeCode = extractNodeErrorCode(err);

  // 0) 模型响应解析错误 / 空响应不得伪装为 HTTP 错误
  if (
    statusCode === undefined &&
    (err instanceof SyntaxError || errName === 'SyntaxError' || /Gemini 模型 \(.+\) 返回空响应/.test(msg))
  ) {
    return { errorCategory: 'UNKNOWN_ERROR' };
  }

  // 1) 认证与权限错误（401/403 或明确认证/权限错误信号，绝不伪装为限流）
  if (
    statusCode === 401 ||
    statusCode === 403 ||
    apiStatus === 'UNAUTHENTICATED' ||
    apiStatus === 'PERMISSION_DENIED' ||
    EXPLICIT_AUTH_RE.test(msg)
  ) {
    return { errorCategory: 'AUTH_ERROR', ...(statusCode !== undefined ? { statusCode } : {}) };
  }

  // 2) 明确配额耗尽 vs HTTP 429 限流（429 不自动等价于配额耗尽）
  if (EXPLICIT_QUOTA_RE.test(msg) || apiStatus === 'QUOTA_EXCEEDED') {
    return { errorCategory: 'QUOTA_EXCEEDED', ...(statusCode !== undefined ? { statusCode } : {}) };
  }
  if (statusCode === 429) {
    return { errorCategory: 'RATE_LIMITED', statusCode: 429 };
  }

  // 3) 明确的 HTTP 5xx 状态码（504 必须在泛超时规则之前识别，避免误归类为 DEADLINE_EXCEEDED）
  if (statusCode === 504) {
    return { errorCategory: 'GATEWAY_TIMEOUT', statusCode: 504 };
  }
  if (statusCode === 503) {
    return { errorCategory: 'SERVICE_UNAVAILABLE', statusCode: 503 };
  }
  if (statusCode === 500) {
    return { errorCategory: 'SERVER_ERROR', statusCode: 500 };
  }

  // 4) 请求超时（明确超时信号，不按耗时猜测）
  if (
    statusCode === 408 ||
    apiStatus === 'DEADLINE_EXCEEDED' ||
    TIMEOUT_CODES.has(nodeCode) ||
    errName === 'TimeoutError' ||
    errName === 'AbortError' ||
    /\b(GEMINI_CALL_TIMEOUT|DEADLINE_EXCEEDED)\b|\b(?:request\s+)?timed?\s*out\b|请求超时/i.test(msg)
  ) {
    return { errorCategory: 'DEADLINE_EXCEEDED', ...(statusCode !== undefined ? { statusCode } : {}) };
  }

  // 5) 明确的 gRPC UNAVAILABLE（不伪造 503 状态码）
  if (apiStatus === 'UNAVAILABLE' || /\bUNAVAILABLE\b|service\s+unavailable/i.test(msg)) {
    return { errorCategory: 'SERVICE_UNAVAILABLE', ...(statusCode !== undefined ? { statusCode } : {}) };
  }

  // 6) 网络连接错误
  if (
    NETWORK_CODES.has(nodeCode) ||
    (statusCode === undefined &&
      /\b(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EPIPE|ECONNABORTED|fetch failed|socket hang up|network error|getaddrinfo)\b/i.test(
        msg,
      ))
  ) {
    return { errorCategory: 'NETWORK_ERROR' };
  }

  // 7) 其余无法可靠归类或缺少 HTTP 状态码的异常一律保持 UNKNOWN_ERROR
  return { errorCategory: 'UNKNOWN_ERROR', ...(statusCode !== undefined ? { statusCode } : {}) };
}

function isTransientGeminiError(err: unknown): boolean {
  const status = extractHttpStatusCode(err);
  if (status === 503 || status === 429 || status === 500 || status === 504) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  return /\b(503|429|500|504)\b|UNAVAILABLE|RESOURCE_EXHAUSTED|DEADLINE_EXCEEDED|GEMINI_CALL_TIMEOUT|high demand|overloaded|try again later|timed out/i.test(msg);
}

export async function generateGeminiContentWithResilience(params: {
  geminiKey: string;
  primaryModel: string;
  contents: unknown;
  config: Record<string, unknown>;
  perCallTimeoutMs?: number;
}): Promise<{ text: string; usedModel: string; fallbackTrace: GeminiFallbackTrace }> {
  const transport = geminiGenerateContentTransportOverride;
  const ai = transport
    ? null
    : new GoogleGenAI({
        apiKey: params.geminiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
  const candidates = Array.from(
    new Set([params.primaryModel, 'gemini-4-hydrogen', 'gemini-3.1-flash-lite'].filter(Boolean)),
  );
  const primaryModel = candidates[0] || params.primaryModel;
  const timeoutMs = params.perCallTimeoutMs ?? 40_000;
  const overallStartedAt = Date.now();
  let lastErr: unknown;
  const errSummary: string[] = [];
  const attempts: GeminiFallbackAttempt[] = [];

  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    const maxAttempts = i === candidates.length - 1 ? 2 : 1;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const attemptStartedAt = Date.now();
      try {
        const generatePromise = transport
          ? transport({
              geminiKey: params.geminiKey,
              model,
              contents: params.contents,
              config: params.config,
            })
          : ai!.models.generateContent({
              model,
              contents: params.contents as never,
              config: params.config as never,
            });
        const resp = await Promise.race([
          generatePromise,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`GEMINI_CALL_TIMEOUT (${model} 超过 ${Math.round(timeoutMs / 1000)}s 未响应)`)),
              timeoutMs,
            );
          }),
        ]);
        const raw = (resp.text || '').trim();
        if (!raw) throw new Error(`Gemini 模型 (${model}) 返回空响应`);
        const fallbackTrace: GeminiFallbackTrace = {
          primaryModel,
          usedModel: model,
          degraded: model !== primaryModel,
          attempts,
          succeeded: true,
          totalDurationMs: Date.now() - overallStartedAt,
        };
        return { text: raw, usedModel: model, fallbackTrace };
      } catch (err) {
        lastErr = err;
        const durationMs = Date.now() - attemptStartedAt;
        const rawMsg = err instanceof Error ? err.message : String(err || '');
        const safeMsg = sanitizeGeminiErrorMessage(rawMsg, [params.geminiKey]);
        const { errorCategory, statusCode } = classifyGeminiError(err);
        attempts.push({
          model,
          attempt: attempt + 1,
          durationMs,
          errorCategory,
          ...(statusCode !== undefined ? { statusCode } : {}),
          ...(safeMsg ? { message: safeMsg } : {}),
        });
        errSummary.push(`${model}#${attempt + 1}: ${safeMsg.slice(0, 180)}`);
        if (!isTransientGeminiError(err)) {
          const failedTrace: GeminiFallbackTrace = {
            primaryModel,
            usedModel: '',
            degraded: attempts.some((a) => a.model !== primaryModel),
            attempts,
            succeeded: false,
            totalDurationMs: Date.now() - overallStartedAt,
          };
          attachFallbackTraceToError(err, failedTrace);
          throw err;
        }
        if (attempt + 1 < maxAttempts) {
          await new Promise((r) => setTimeout(r, 2000));
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  }
  const failedTrace: GeminiFallbackTrace = {
    primaryModel,
    usedModel: '',
    degraded: attempts.some((a) => a.model !== primaryModel),
    attempts,
    succeeded: false,
    totalDurationMs: Date.now() - overallStartedAt,
  };
  const lastMsg = lastErr instanceof Error ? lastErr.message : String(lastErr || '');
  if (/\b429\b|RESOURCE_EXHAUSTED/i.test(lastMsg) || extractHttpStatusCode(lastErr) === 429) {
    const finalErr = new Error(`Gemini 文本模型触发限流/配额耗尽（429）：${errSummary.join(' | ')}`);
    attachFallbackTraceToError(finalErr, failedTrace);
    throw finalErr;
  }
  if (isTransientGeminiError(lastErr)) {
    const finalErr = new Error(`Gemini AI 模型暂时高峰拥堵（503/超时），请稍候重试：${errSummary.join(' | ')}`);
    attachFallbackTraceToError(finalErr, failedTrace);
    throw finalErr;
  }
  const finalErr =
    lastErr instanceof Error ? lastErr : new Error(`Gemini 模型调用失败：${errSummary.join(' | ')}`);
  attachFallbackTraceToError(finalErr, failedTrace);
  throw finalErr;
}

/**
 * 统一请求构造函数（唯一来源）。
 *
 * 预算判断必须复用本函数生成的**实际 HTTP body**：
 * 调用方不得另外拼一份「近似 body」做字节估算，否则预检与发送会分叉。
 *
 * body 组成（openai-compatible 分支）：
 *   { model, stream:false, messages:[{role:'system',content},{role:'user',content}] }
 * 不含 HTTP 头、URL、TLS 开销。
 */
export interface PreparedStudioTextRequest {
  channel: 'openai-compatible' | 'gemini';
  /** 可测量时为实际发送的完整 body；Gemini SDK 通道无法给出，为 null。 */
  body: string | null;
  bodyBytes: number;
  breakdown: { system: number; user: number; model: number; framing: number; total: number };
  model: string;
  jsonMode: boolean;
  endpoint?: string;
  headers?: Record<string, string>;
  engineLabel: string;
}

export function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

export function prepareStudioTextRequest(params: {
  activeRoot: string;
  systemInstruction: string;
  prompt: string;
  jsonMode?: boolean;
}): PreparedStudioTextRequest {
  const cfg = loadAiChannelConfig(params.activeRoot);
  const jsonMode = Boolean(params.jsonMode);

  if (cfg.enabled && cfg.provider === 'openai-compatible' && cfg.baseUrl) {
    const model = cfg.textModel || DEFAULT_LOCAL_DEBUG_CHANNEL.textModel;
    const sysText = jsonMode
      ? `${params.systemInstruction}\n\n严格输出纯 JSON 对象，不要包含 markdown 代码围栏或前后说明。`
      : params.systemInstruction;
    const body = JSON.stringify({
      model,
      stream: false,
      messages: [
        { role: 'system', content: sysText },
        { role: 'user', content: params.prompt },
      ],
    });
    const total = utf8Bytes(body);
    const system = utf8Bytes(sysText);
    const user = utf8Bytes(params.prompt);
    const modelBytes = utf8Bytes(model);
    return {
      channel: 'openai-compatible',
      body,
      bodyBytes: total,
      breakdown: {
        system,
        user,
        model: modelBytes,
        framing: total - system - user - modelBytes,
        total,
      },
      model,
      jsonMode,
      endpoint: buildGatewayEndpoint(cfg.baseUrl, '/v1/chat/completions'),
      headers: cfg.apiKey ? { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` } : { 'Content-Type': 'application/json' },
      engineLabel: `${cfg.label} (${model})`,
    };
  }

  return {
    channel: 'gemini',
    body: null,
    bodyBytes: 0,
    breakdown: { system: 0, user: 0, model: 0, framing: 0, total: 0 },
    model: resolveGeminiTextModel(cfg),
    jsonMode,
    engineLabel: `Gemini (${resolveGeminiTextModel(cfg)})`,
  };
}

/**
 * 发送已测量的请求（唯一发送路径）。
 * 传进来的必须就是 `prepareStudioTextRequest` 返回的那个对象：
 * 预算预检与真实发送共享同一份 body，不允许调用方另拼。
 */
export async function sendPreparedStudioTextRequest(
  prepared: PreparedStudioTextRequest,
): Promise<{ text: string; engine: string }> {
  if (prepared.channel !== 'openai-compatible' || !prepared.body || !prepared.endpoint) {
    throw new Error('BUDGET_UNMEASURABLE_CHANNEL: 当前通道无法测量实际请求体，禁止发请求');
  }
  const res = await directHttpRequest(prepared.endpoint, {
    method: 'POST',
    headers: prepared.headers,
    body: prepared.body,
    timeoutMs: 185000,
  });
  const bodyStr = res.buffer.toString('utf8');
  if (res.status < 200 || res.status >= 300) {
    let errMsg = `调试网关 HTTP ${res.status}`;
    try {
      const j = JSON.parse(bodyStr) as { error?: { message?: string } | string };
      errMsg = typeof j.error === 'string' ? j.error : j.error?.message || errMsg;
    } catch {
      errMsg = `${errMsg}: ${bodyStr.slice(0, 240)}`;
    }
    throw new Error(errMsg);
  }
  const parsed = JSON.parse(bodyStr) as { choices?: { message?: { content?: string } }[] };
  const text = parsed.choices?.[0]?.message?.content?.trim() || '';
  if (!text) throw new Error('调试网关返回空响应');
  return { text, engine: prepared.engineLabel };
}

export async function callStudioTextAI(params: {
  activeRoot: string;
  systemInstruction: string;
  prompt: string;
  jsonMode?: boolean;
  geminiSchema?: Record<string, unknown>;
}): Promise<StudioTextAIResult> {
  const cfg = loadAiChannelConfig(params.activeRoot);
  const geminiKey = (cfg.provider === 'gemini' && cfg.apiKey) || process.env.GEMINI_API_KEY?.trim() || '';

  // 1) 启用了 OpenAI 兼容调试通道
  if (cfg.enabled && cfg.provider === 'openai-compatible' && cfg.baseUrl) {
    try {
      const prepared = prepareStudioTextRequest({
        activeRoot: params.activeRoot,
        systemInstruction: params.systemInstruction,
        prompt: params.prompt,
        jsonMode: params.jsonMode,
      });
      const sent = await sendPreparedStudioTextRequest(prepared);
      return {
        text: params.jsonMode ? cleanModelJsonOutput(sent.text) : sent.text,
        engine: sent.engine,
      };
    } catch (gatewayErr) {
      // 本地调试网关未启动但环境存在 Gemini Key 时，自动切换到真实 Gemini 通道（绝不伪造结果）
      if (!geminiKey || !isLocalGatewayUnreachableError(gatewayErr, cfg.baseUrl)) {
        throw gatewayErr;
      }
    }
  }

  // 2) Gemini 通道（后台秘钥或面板内填入）
  if (!geminiKey) {
    throw new Error('未配置可用的 AI 通道：请在右上角「更多 › AI 调试通道」启用本地调试网关（127.0.0.1:18765）或配置 Gemini Key。');
  }
  const model = resolveGeminiTextModel(cfg);
  const { text: raw, usedModel, fallbackTrace } = await generateGeminiContentWithResilience({
    geminiKey,
    primaryModel: model,
    contents: params.prompt,
    config: {
      systemInstruction: params.systemInstruction,
      ...(params.jsonMode ? { responseMimeType: 'application/json' } : {}),
      ...(params.geminiSchema ? { responseSchema: params.geminiSchema as never } : {}),
    },
  });
  return {
    text: params.jsonMode ? cleanModelJsonOutput(raw) : raw,
    engine: `Gemini (${usedModel})`,
    fallbackTrace,
  };
}

export interface StudioMediaPart {
  mimeType: string;
  dataBase64: string;
  label?: string;
}

/**
 * 真实多模态 AI 调用：支持直接传入压缩后的视频 MP4（含音轨）或抽帧图片，
 * 让模型真实「看到画面、听到声音」，绝不凭标题和文字臆测视频内容。
 */
export async function callStudioMultimodalAI(params: {
  activeRoot: string;
  systemInstruction: string;
  prompt: string;
  mediaParts: StudioMediaPart[];
  jsonMode?: boolean;
}): Promise<{ text: string; engine: string; modality: 'video' | 'images' }> {
  const cfg = loadAiChannelConfig(params.activeRoot);
  const geminiKey = (cfg.provider === 'gemini' && cfg.apiKey) || process.env.GEMINI_API_KEY?.trim() || '';
  const hasVideoOrAudio = params.mediaParts.some((p) => /^(video|audio)\//i.test(p.mimeType));
  const imageParts = params.mediaParts.filter((p) => /^image\//i.test(p.mimeType));

  // 1) 若存在真实视频/音轨且 Gemini 通道可用，优先走 Gemini 原生多模态视频理解（同时看画面 + 听台词音效）
  if (geminiKey && (hasVideoOrAudio || cfg.provider === 'gemini' || !cfg.enabled)) {
    const model = resolveGeminiTextModel(cfg);
    const parts: ({ text: string } | { inlineData: { mimeType: string; data: string } })[] = [];
    for (const mp of params.mediaParts) {
      if (mp.label) parts.push({ text: mp.label });
      parts.push({
        inlineData: {
          mimeType: mp.mimeType,
          data: mp.dataBase64,
        },
      });
    }
    parts.push({ text: params.prompt });

    const { text: raw, usedModel } = await generateGeminiContentWithResilience({
      geminiKey,
      primaryModel: model,
      contents: { parts },
      config: {
        systemInstruction: params.systemInstruction,
        ...(params.jsonMode ? { responseMimeType: 'application/json' } : {}),
      },
    });
    return {
      text: params.jsonMode ? cleanModelJsonOutput(raw) : raw,
      engine: `Gemini (${usedModel})`,
      modality: hasVideoOrAudio ? 'video' : 'images',
    };
  }

  // 2) 若仅配置了 OpenAI 兼容视觉网关，则发送抽帧关键图片进行真实视觉分析
  if (cfg.enabled && cfg.provider === 'openai-compatible' && cfg.baseUrl && imageParts.length > 0) {
    try {
      const endpoint = buildGatewayEndpoint(cfg.baseUrl, '/v1/chat/completions');
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
      const sysText = params.jsonMode
        ? `${params.systemInstruction}\n\n严格输出纯 JSON 对象，不要包含 markdown 代码围栏或前后说明。`
        : params.systemInstruction;

      const userContent: Record<string, unknown>[] = [{ type: 'text', text: params.prompt }];
      for (const img of imageParts.slice(0, 12)) {
        if (img.label) userContent.push({ type: 'text', text: img.label });
        userContent.push({
          type: 'image_url',
          image_url: { url: `data:${img.mimeType};base64,${img.dataBase64}` },
        });
      }

      const res = await directHttpRequest(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: cfg.textModel || DEFAULT_LOCAL_DEBUG_CHANNEL.textModel,
          stream: false,
          messages: [
            { role: 'system', content: sysText },
            { role: 'user', content: userContent },
          ],
        }),
        timeoutMs: Number(process.env.STUDIO_MULTIMODAL_TIMEOUT_MS || 210000),
      });
      const bodyStr = res.buffer.toString('utf8');
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`视觉网关 HTTP ${res.status}: ${bodyStr.slice(0, 220)}`);
      }
      const parsed = JSON.parse(bodyStr) as { choices?: { message?: { content?: string } }[] };
      const text = parsed.choices?.[0]?.message?.content?.trim() || '';
      if (!text) throw new Error('视觉网关返回空响应');
      return {
        text: params.jsonMode ? cleanModelJsonOutput(text) : text,
        engine: `${cfg.label} (${cfg.textModel})`,
        modality: 'images',
      };
    } catch (gatewayErr) {
      if (!geminiKey || !isLocalGatewayUnreachableError(gatewayErr, cfg.baseUrl)) {
        throw gatewayErr;
      }
    }
  }

  // 3) 最终兜底到 Gemini 多模态（如上一步网关不可达）
  if (geminiKey) {
    const model = resolveGeminiTextModel(cfg);
    const parts: ({ text: string } | { inlineData: { mimeType: string; data: string } })[] = [
      ...params.mediaParts.map((mp) => ({
        inlineData: { mimeType: mp.mimeType, data: mp.dataBase64 },
      })),
      { text: params.prompt },
    ];
    const { text: raw, usedModel } = await generateGeminiContentWithResilience({
      geminiKey,
      primaryModel: model,
      contents: { parts },
      config: {
        systemInstruction: params.systemInstruction,
        ...(params.jsonMode ? { responseMimeType: 'application/json' } : {}),
      },
    });
    return {
      text: params.jsonMode ? cleanModelJsonOutput(raw) : raw,
      engine: `Gemini (${usedModel})`,
      modality: hasVideoOrAudio ? 'video' : 'images',
    };
  }

  throw new Error('未配置可用的多模态 AI 通道，无法真实分析视频画面，请在「更多 › AI 调试通道」检查配置。');
}

export interface StudioAudioSegment {
  startSec: number;
  endSec: number;
  timeRange: string;
  type: 'dialogue' | 'narration' | 'bgm' | 'ambient_sfx';
  speaker?: string;
  text: string;
  confidence: 'high' | 'medium' | 'low';
  verificationNote?: string;
}

export interface StudioAudioTranscriptResult {
  rawTranscript: string;
  segments: StudioAudioSegment[];
  audioSummary: {
    hasDialogue: boolean;
    hasNarration: boolean;
    bgmStyle: string;
    ambientFeatures: string;
  };
  engine: string;
  verifiedAt: string;
  /** 时间戳来源：vad-window=由真实音频切片边界推导；model-estimate=大模型自报；none=无时间戳 */
  timestampSource: StudioAudioTimestampSource;
  /** 被转写音轨的可追溯标识（入参未提供时由本模块补齐 sha256） */
  audioRef: StudioAudioRef;
  /** 依次尝试过的引擎与结果，供 fail-closed 记录 */
  attempts: StudioAudioAttempt[];
}

export type StudioAudioTimestampSource = 'vad-window' | 'model-estimate' | 'none';

export interface StudioAudioRef {
  relPath?: string;
  sha256: string;
  bytes: number;
  durationSec: number;
}

export interface StudioAudioAttempt {
  engine: string;
  ok: boolean;
  reason?: string;
  segments?: number;
  elapsedMs?: number;
}

/** 本地 ASR 与 Gemini 备用全部失败时抛出：调用方必须记录「音频未被理解」，不得以画面分析冒充音频理解 */
export class StudioAudioTranscriptUnavailableError extends Error {
  attempts: StudioAudioAttempt[];
  constructor(message: string, attempts: StudioAudioAttempt[]) {
    super(message);
    this.name = 'StudioAudioTranscriptUnavailableError';
    this.attempts = attempts;
  }
}

const STUDIO_ASR_MODEL = process.env.STUDIO_ASR_MODEL?.trim() || 'sensevoice';
const STUDIO_ASR_LANGUAGE = process.env.STUDIO_ASR_LANGUAGE?.trim() || 'zh';
const STUDIO_ASR_WINDOW_SEC = Number(process.env.STUDIO_ASR_WINDOW_SEC || 8);
const STUDIO_ASR_MAX_WINDOW_SEC = Number(process.env.STUDIO_ASR_MAX_WINDOW_SEC || 15);
const STUDIO_ASR_MAX_WINDOWS = Number(process.env.STUDIO_ASR_MAX_WINDOWS || 24);

/** 清掉 SenseVoice 输出中的情感/事件标记与 emoji，只保留真实字面 */
export function stripAsrNoiseText(raw: string): string {
  return String(raw || '')
    .replace(/\[(?:音乐|掌声|笑声|音乐声|MUSIC|APPLAUSE|LAUGHTER|NOISE|BLANK_AUDIO|BGM)\]/gi, ' ')
    .replace(/[\u{1F000}-\u{1FAFF}\u{1F900}-\u{1F9FF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 解析 ffmpeg silencedetect 输出为静音区间 */
export function parseSilenceIntervals(log: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let pending: number | null = null;
  for (const line of String(log || '').split(/\r?\n/)) {
    const s = line.match(/silence_start:\s*(-?[\d.]+)/);
    if (s) {
      pending = Math.max(0, Number(s[1]));
      continue;
    }
    const e = line.match(/silence_end:\s*(-?[\d.]+)/);
    if (e && pending !== null) {
      out.push({ start: pending, end: Number(e[1]) });
      pending = null;
    }
  }
  return out.filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start);
}

/**
 * 把一条音轨切成带绝对时间戳的转写窗口。
 * 优先使用静音边界（更贴近真实说话段落），静音不可用时退化为等长窗口。
 */
export function planAudioWindows(opts: {
  durationSec: number;
  silences: { start: number; end: number }[];
  targetWindowSec?: number;
  maxWindowSec?: number;
  maxWindows?: number;
}): { windows: { startSec: number; endSec: number }[]; mode: 'silence' | 'fixed' } {
  const duration = Math.max(0.2, Number(opts.durationSec) || 0);
  const target = Math.max(2, opts.targetWindowSec ?? STUDIO_ASR_WINDOW_SEC);
  const maxWindow = Math.max(target, opts.maxWindowSec ?? STUDIO_ASR_MAX_WINDOW_SEC);
  const maxWindows = Math.max(1, opts.maxWindows ?? STUDIO_ASR_MAX_WINDOWS);
  const clampSec = (v: number) => Math.max(0, Math.min(duration, v));
  const round2 = (v: number) => Math.round(v * 100) / 100;

  const silences = [...opts.silences]
    .map((s) => ({ start: clampSec(s.start), end: clampSec(s.end) }))
    .sort((a, b) => a.start - b.start);

  const intervals: { startSec: number; endSec: number }[] = [];
  let cursor = 0;
  for (const s of silences) {
    if (s.start > cursor) intervals.push({ startSec: cursor, endSec: s.start });
    cursor = Math.max(cursor, s.end);
  }
  if (duration > cursor) intervals.push({ startSec: cursor, endSec: duration });

  const merged: { startSec: number; endSec: number }[] = [];
  for (const iv of intervals) {
    const last = merged[merged.length - 1];
    if (last && iv.startSec - last.endSec < 0.3) last.endSec = iv.endSec;
    else merged.push({ ...iv });
  }

  const usable = merged
    .filter((iv) => iv.endSec - iv.startSec >= 0.6)
    .map((iv) => ({ startSec: round2(iv.startSec), endSec: round2(iv.endSec) }));

  // 单段过长时强制再切（避免出现 40 秒级"一段"导致时间戳失去意义）
  const splitLong = (list: { startSec: number; endSec: number }[]) =>
    list.flatMap((iv) => {
      const len = iv.endSec - iv.startSec;
      if (len <= maxWindow) return [iv];
      const parts = Math.ceil(len / maxWindow);
      const step = len / parts;
      return Array.from({ length: parts }, (_, i) => ({
        startSec: round2(iv.startSec + i * step),
        endSec: round2(i === parts - 1 ? iv.endSec : iv.startSec + (i + 1) * step),
      }));
    });

  const silenceWindows = splitLong(usable);
  if (usable.length >= 2 && silenceWindows.length <= maxWindows) {
    return { windows: silenceWindows, mode: 'silence' };
  }

  const count = Math.min(maxWindows, Math.max(1, Math.ceil(duration / target)));
  const step = duration / count;
  const windows: { startSec: number; endSec: number }[] = [];
  for (let i = 0; i < count; i += 1) {
    windows.push({ startSec: round2(i * step), endSec: round2(Math.min(duration, (i + 1) * step)) });
  }
  // 尾窗口过短则并入前一段，避免切在半句上
  if (windows.length >= 2) {
    const tail = windows[windows.length - 1];
    if (tail.endSec - tail.startSec < 2) {
      windows.pop();
      windows[windows.length - 1].endSec = round2(duration);
    }
  }
  return { windows, mode: 'fixed' };
}

function formatAudioTime(sec: number): string {
  const clamped = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const m = Math.floor(clamped / 60);
  const s = (clamped % 60).toFixed(1).padStart(4, '0');
  return `${String(m).padStart(2, '0')}:${s}`;
}

function resolveAudioLocalPath(params: {
  audioBase64: string;
  mimeType: string;
  audioLocalPath?: string;
}): { localPath: string; tempPath?: string } {
  if (params.audioLocalPath && fs.existsSync(params.audioLocalPath)) {
    return { localPath: params.audioLocalPath };
  }
  const ext = /wav/i.test(params.mimeType) ? '.wav' : /mp4|m4a/i.test(params.mimeType) ? '.m4a' : '.mp3';
  const tempPath = path.join(os.tmpdir(), `studio-asr-${crypto.randomBytes(6).toString('hex')}${ext}`);
  fs.writeFileSync(tempPath, Buffer.from(params.audioBase64, 'base64'));
  return { localPath: tempPath, tempPath };
}

async function detectSilenceCandidates(
  localPath: string,
): Promise<{ threshold: number; silences: { start: number; end: number }[] }[]> {
  const out: { threshold: number; silences: { start: number; end: number }[] }[] = [];
  for (const threshold of [-30, -26, -22, -18]) {
    try {
      const { stderr } = await execFileAsync(
        FFMPEG_BIN,
        ['-hide_banner', '-i', localPath, '-af', `silencedetect=noise=${threshold}dB:d=0.45`, '-f', 'null', '-'],
        { timeout: 90000, maxBuffer: 8 * 1024 * 1024 },
      );
      const parsed = parseSilenceIntervals(stderr || '');
      if (parsed.length > 0) out.push({ threshold, silences: parsed });
    } catch (err) {
      const stderr = (err as { stderr?: string })?.stderr || '';
      const parsed = parseSilenceIntervals(stderr);
      if (parsed.length > 0) out.push({ threshold, silences: parsed });
    }
  }
  return out;
}

function pickBestAudioPlan(opts: {
  durationSec: number;
  candidates: { threshold: number; silences: { start: number; end: number }[] }[];
}): { windows: { startSec: number; endSec: number }[]; mode: 'silence' | 'fixed'; threshold?: number } {
  const plans = [
    ...opts.candidates.map((c) => ({
      ...planAudioWindows({ durationSec: opts.durationSec, silences: c.silences }),
      threshold: c.threshold,
    })),
    { ...planAudioWindows({ durationSec: opts.durationSec, silences: [] }), threshold: undefined as number | undefined },
  ];
  const score = (p: (typeof plans)[number]) => {
    const maxLen = p.windows.reduce((m, w) => Math.max(m, w.endSec - w.startSec), 0);
    // 先保证没有过长窗口，再优先静音边界，最后比窗口数量
    return [Math.round(maxLen * 10), p.mode === 'silence' ? 0 : 1, p.windows.length] as const;
  };
  plans.sort((a, b) => {
    const sa = score(a);
    const sb = score(b);
    for (let i = 0; i < sa.length; i += 1) if (sa[i] !== sb[i]) return sa[i] - sb[i];
    return 0;
  });
  return plans[0];
}

async function cutAudioWindow(
  localPath: string,
  window: { startSec: number; endSec: number },
  outPath: string,
): Promise<void> {
  await execFileAsync(
    FFMPEG_BIN,
    [
      '-hide_banner', '-y',
      '-ss', window.startSec.toFixed(3),
      '-to', window.endSec.toFixed(3),
      '-i', localPath,
      '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le',
      outPath,
    ],
    { timeout: 60000, maxBuffer: 4 * 1024 * 1024 },
  );
}

async function requestLocalAsrWindow(params: {
  cfg: AiChannelConfig;
  audioBuffer: Buffer;
  fileName: string;
  model: string;
  timeoutMs?: number;
}): Promise<{ text: string; model?: string }> {
  const endpoint = buildGatewayEndpoint(params.cfg.baseUrl, '/v1/audio/transcriptions');
  const form = new FormData();
  const bytes = new Uint8Array(params.audioBuffer.byteLength);
  bytes.set(params.audioBuffer);
  form.append('file', new Blob([bytes], { type: 'audio/wav' }), params.fileName);
  form.append('model', params.model);
  form.append('language', STUDIO_ASR_LANGUAGE);
  const headers: Record<string, string> = {};
  if (params.cfg.apiKey) headers.Authorization = `Bearer ${params.cfg.apiKey}`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: form,
    signal: AbortSignal.timeout(params.timeoutMs ?? 120000),
  });
  const bodyText = await res.text();
  if (!res.ok) {
    throw new Error(`本地 ASR HTTP ${res.status}: ${bodyText.slice(0, 200)}`);
  }
  let parsed: { text?: string; model?: string } = {};
  try {
    parsed = JSON.parse(bodyText) as { text?: string; model?: string };
  } catch {
    throw new Error(`本地 ASR 返回非 JSON：${bodyText.slice(0, 200)}`);
  }
  return { text: String(parsed.text || ''), model: parsed.model };
}

/**
 * 本地 OpenAI 兼容 ASR（SenseVoice）：静音/等长窗口切片 + 逐窗转写，得到带绝对时间戳的对白。
 * 网关 /v1/audio/transcriptions 只返回整段文本，没有词级时间戳，因此时间戳由真实音频切片边界推导。
 */
async function transcribeAudioWithLocalAsr(params: {
  cfg: AiChannelConfig;
  localPath: string;
  durationSec: number;
  audioRef: StudioAudioRef;
}): Promise<StudioAudioTranscriptResult> {
  const t0 = Date.now();
  const candidates = await detectSilenceCandidates(params.localPath);
  const plan = pickBestAudioPlan({ durationSec: params.durationSec, candidates });

  const segments: StudioAudioSegment[] = [];
  const failures: string[] = [];
  const tmpDir = path.join(os.tmpdir(), `studio-asr-win-${crypto.randomBytes(5).toString('hex')}`);
  fs.mkdirSync(tmpDir, { recursive: true });

  try {
    for (let i = 0; i < plan.windows.length; i += 1) {
      const w = plan.windows[i];
      const cutPath = path.join(tmpDir, `w${i}.wav`);
      try {
        await cutAudioWindow(params.localPath, w, cutPath);
        const buf = fs.readFileSync(cutPath);
        if (buf.length < 1024) continue;
        let asrText = '';
        let lastErr: unknown;
        for (let attempt = 0; attempt < 2 && !asrText; attempt += 1) {
          try {
            const res = await requestLocalAsrWindow({
              cfg: params.cfg,
              audioBuffer: buf,
              fileName: `w${i}.wav`,
              model: STUDIO_ASR_MODEL,
            });
            asrText = stripAsrNoiseText(res.text);
          } catch (err) {
            lastErr = err;
          }
        }
        if (!asrText) {
          if (lastErr) failures.push(`窗口${i + 1}: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
          continue;
        }
        const dur = w.endSec - w.startSec;
        segments.push({
          startSec: w.startSec,
          endSec: w.endSec,
          timeRange: `${formatAudioTime(w.startSec)}-${formatAudioTime(w.endSec)}`,
          type: 'dialogue',
          text: asrText,
          confidence: asrText.replace(/[^\p{Script=Han}\p{L}\d]/gu, '').length >= 4 ? 'high' : 'medium',
          verificationNote: `本地 ASR 窗口 ${i + 1}/${plan.windows.length}（${plan.mode === 'silence' ? '静音边界' : '等长窗口'}，${dur.toFixed(1)}s）`,
        });
      } finally {
        fs.rmSync(cutPath, { force: true });
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  if (segments.length === 0) {
    throw new Error(
      failures.length > 0
        ? `本地 ASR 全部窗口失败：${failures.slice(0, 2).join(' | ')}`
        : '本地 ASR 未识别到任何人声内容',
    );
  }

  segments.sort((a, b) => a.startSec - b.startSec);
  const rawTranscript = segments.map((s) => s.text).join(' ');

  return {
    rawTranscript,
    segments,
    audioSummary: {
      hasDialogue: true,
      hasNarration: false,
      bgmStyle: '本地 ASR 不评估配乐（仅识别人声语音）',
      ambientFeatures: '本地 ASR 不评估环境音（仅识别人声语音）',
    },
    engine: `SenseVoice 本地网关 (${STUDIO_ASR_MODEL}) · ${plan.windows.length} 窗口`,
    verifiedAt: new Date().toISOString(),
    timestampSource: 'vad-window',
    audioRef: params.audioRef,
    attempts: [
      {
        engine: `SenseVoice 本地网关 (${STUDIO_ASR_MODEL})`,
        ok: true,
        segments: segments.length,
        elapsedMs: Date.now() - t0,
      },
    ],
  };
}

/**
 * 独立音频转写与时间戳校验：优先本地 SenseVoice（真实听音 + 切片时间戳），
 * 本地不可用时回退 Gemini 专用转写模型；两者都失败则 fail-closed 抛出，不允许静默降级成“只看画面”。
 */
export async function callStudioAudioTranscribeAI(params: {
  activeRoot: string;
  audioBase64: string;
  mimeType: string;
  durationSec: number;
  audioRelPath?: string;
  audioSha256?: string;
  audioBytes?: number;
  audioLocalPath?: string;
}): Promise<StudioAudioTranscriptResult> {
  const cfg = loadAiChannelConfig(params.activeRoot);
  const buffer = Buffer.from(params.audioBase64, 'base64');
  const audioRef: StudioAudioRef = {
    relPath: params.audioRelPath,
    sha256: params.audioSha256 || crypto.createHash('sha256').update(buffer).digest('hex'),
    bytes: params.audioBytes ?? buffer.length,
    durationSec: Math.round(params.durationSec * 100) / 100,
  };
  const attempts: StudioAudioAttempt[] = [];

  // 1) 本地 SenseVoice 优先
  const canUseLocal =
    cfg.enabled && cfg.provider === 'openai-compatible' && Boolean(cfg.baseUrl && cfg.baseUrl.trim());
  if (canUseLocal) {
    const t0 = Date.now();
    let tempPath: string | undefined;
    try {
      const resolved = resolveAudioLocalPath({
        audioBase64: params.audioBase64,
        mimeType: params.mimeType,
        audioLocalPath: params.audioLocalPath,
      });
      tempPath = resolved.tempPath;
      const result = await transcribeAudioWithLocalAsr({
        cfg,
        localPath: resolved.localPath,
        durationSec: params.durationSec,
        audioRef,
      });
      attempts.push({
        engine: `SenseVoice 本地网关 (${STUDIO_ASR_MODEL})`,
        ok: true,
        segments: result.segments.length,
        elapsedMs: Date.now() - t0,
      });
      return { ...result, attempts };
    } catch (err) {
      attempts.push({
        engine: `SenseVoice 本地网关 (${STUDIO_ASR_MODEL})`,
        ok: false,
        reason: err instanceof Error ? err.message : String(err),
        elapsedMs: Date.now() - t0,
      });
    } finally {
      if (tempPath) fs.rmSync(tempPath, { force: true });
    }
  } else {
    attempts.push({
      engine: 'SenseVoice 本地网关',
      ok: false,
      reason: '当前通道未启用 OpenAI 兼容网关，本地 ASR 不可用',
    });
  }

  // 2) Gemini 备用
  const geminiKey = (cfg.provider === 'gemini' && cfg.apiKey) || process.env.GEMINI_API_KEY?.trim() || '';
  if (geminiKey) {
    const t0 = Date.now();
    try {
      const result = await transcribeAudioWithGemini({
        activeRoot: params.activeRoot,
        audioBase64: params.audioBase64,
        mimeType: params.mimeType,
        durationSec: params.durationSec,
      });
      attempts.push({
        engine: result.engine,
        ok: true,
        segments: result.segments.length,
        elapsedMs: Date.now() - t0,
      });
      return {
        ...result,
        timestampSource: 'model-estimate',
        audioRef,
        attempts,
      };
    } catch (err) {
      attempts.push({
        engine: 'Gemini 音频转写',
        ok: false,
        reason: err instanceof Error ? err.message : String(err),
        elapsedMs: Date.now() - t0,
      });
    }
  } else {
    attempts.push({
      engine: 'Gemini 音频转写',
      ok: false,
      reason: '未配置 Gemini 通道密钥（备用路径不可用）',
    });
  }

  throw new StudioAudioTranscriptUnavailableError(
    `音频理解失败：本地 ASR 与 Gemini 均不可用（${attempts.map((a) => `${a.engine}${a.ok ? '✓' : `✗ ${a.reason}`}`).join('；')}）`,
    attempts,
  );
}

/**
 * 独立音频转写与时间戳校验（Gemini 备用路径）：优先使用 Gemini 专用转写模型（gemini-3.5-transcribe），
 * 明确区分人物对白（dialogue）、旁白（narration）、背景音乐（bgm）与环境音（ambient_sfx）。
 * 严禁编造未听到的台词。
 */
async function transcribeAudioWithGemini(params: {
  activeRoot: string;
  audioBase64: string;
  mimeType: string;
  durationSec: number;
}): Promise<Omit<StudioAudioTranscriptResult, 'audioRef' | 'attempts' | 'timestampSource'>> {
  const cfg = loadAiChannelConfig(params.activeRoot);
  const geminiKey = (cfg.provider === 'gemini' && cfg.apiKey) || process.env.GEMINI_API_KEY?.trim() || '';
  if (!geminiKey) {
    throw new Error('缺少 Gemini 通道密钥，无法执行独立音频转写');
  }

  const ai = new GoogleGenAI({
    apiKey: geminiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const systemInstruction = `你是专业影视后期音频听写师与声音剪辑师。
你会收到一条真实短视频的完整提取音轨（总时长约 ${params.durationSec.toFixed(1)} 秒）。
请严格忠实于你实际听到的声音完成逐段转写与时间轴校验，绝不猜测或编造任何未听清的台词！

【分类定义（严格区分）】
- dialogue：画面中角色的实际开口对白（尽量标注说话人特征，如「男声」「女声」「老人」等）
- narration：画外音/旁白/独白解说
- bgm：背景音乐的进入、转折、情绪推高或停顿（简述曲风、乐器、节奏变化）
- ambient_sfx：关键环境音与动作音效（如雨声、脚步、关门、碰撞、叹气、电子提示音等）

【时间戳校验铁律】
1. 所有 startSec / endSec 必须严格落在 [0, ${params.durationSec.toFixed(2)}] 范围内，且 startSec <= endSec。
2. 对白和旁白必须逐字准确转写（听不清处标「[听不清]」，绝不自行补写）。
3. 若全程无对白仅有 BGM/环境音，dialogue 类返回 0 条并在 rawTranscript 写明「无口播/对白」。
4. 严格输出纯 JSON 对象，无 markdown 代码围栏。`;

  const prompt = `请仔细聆听这段 ${params.durationSec.toFixed(1)} 秒音轨，输出如下 JSON：
{
  "rawTranscript": "按时间顺序汇总的全部真实口语对白与旁白纯文本（若无人声写“无口播/对白”）",
  "audioSummary": {
    "hasDialogue": true,
    "hasNarration": false,
    "bgmStyle": "简述背景音乐曲风、配器与情绪进出点（无则写“无明显BGM”）",
    "ambientFeatures": "简述主要环境音与关键动作音效"
  },
  "segments": [
    {
      "startSec": 0.0,
      "endSec": 3.2,
      "timeRange": "00:00.0-00:03.2",
      "type": "dialogue",
      "speaker": "男声/女声/旁白/配乐/环境",
      "text": "实际听到的原话或声音描述",
      "confidence": "high",
      "verificationNote": "声学特征校验说明（如：人声清晰/带轻微混响/与BGM叠加）"
    }
  ]
}`;

  const audioParts = [
    {
      inlineData: {
        mimeType: params.mimeType,
        data: params.audioBase64,
      },
    },
    { text: prompt },
  ];

  const candidates = ['gemini-3.5-transcribe', resolveGeminiTextModel(cfg), 'gemini-3.1-flash-lite'];
  const uniqueCandidates = Array.from(new Set(candidates.filter(Boolean)));
  let rawText = '';
  let usedModel = uniqueCandidates[0];
  let lastErr: unknown;

  for (const model of uniqueCandidates) {
    try {
      const resp = await ai.models.generateContent({
        model,
        contents: { parts: audioParts } as never,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
        } as never,
      });
      const txt = (resp.text || '').trim();
      if (!txt) throw new Error(`音频转写模型 (${model}) 返回空响应`);
      rawText = cleanModelJsonOutput(txt);
      usedModel = model;
      break;
    } catch (err) {
      lastErr = err;
    }
  }

  if (!rawText) {
    throw lastErr instanceof Error ? lastErr : new Error('独立音频转写失败');
  }

  const parsed = JSON.parse(rawText) as {
    rawTranscript?: string;
    audioSummary?: Partial<StudioAudioTranscriptResult['audioSummary']>;
    segments?: Partial<StudioAudioSegment>[];
  };

  const formatTs = (sec: number) => {
    const clamped = Math.max(0, Math.min(params.durationSec, Number.isFinite(sec) ? sec : 0));
    const m = Math.floor(clamped / 60);
    const s = (clamped % 60).toFixed(1).padStart(4, '0');
    return `${String(m).padStart(2, '0')}:${s}`;
  };

  const validTypes = new Set(['dialogue', 'narration', 'bgm', 'ambient_sfx']);
  const segments: StudioAudioSegment[] = (Array.isArray(parsed.segments) ? parsed.segments : [])
    .filter((s) => s && typeof s.text === 'string' && s.text.trim())
    .map((s) => {
      const startSec = Math.max(0, Math.min(params.durationSec, Number(s.startSec ?? 0)));
      const endSec = Math.max(startSec, Math.min(params.durationSec, Number(s.endSec ?? startSec + 1)));
      const rawType = String(s.type || 'dialogue').toLowerCase();
      const type = (validTypes.has(rawType) ? rawType : 'dialogue') as StudioAudioSegment['type'];
      const rawConf = String(s.confidence || 'medium').toLowerCase();
      const confidence = (rawConf === 'high' || rawConf === 'low' ? rawConf : 'medium') as StudioAudioSegment['confidence'];
      return {
        startSec: Number(startSec.toFixed(2)),
        endSec: Number(endSec.toFixed(2)),
        timeRange: `${formatTs(startSec)}-${formatTs(endSec)}`,
        type,
        speaker: s.speaker ? String(s.speaker).trim() : undefined,
        text: String(s.text).trim(),
        confidence,
        verificationNote: s.verificationNote ? String(s.verificationNote).trim() : undefined,
      };
    })
    .sort((a, b) => a.startSec - b.startSec);

  const hasDialogue =
    parsed.audioSummary?.hasDialogue ?? segments.some((s) => s.type === 'dialogue');
  const hasNarration =
    parsed.audioSummary?.hasNarration ?? segments.some((s) => s.type === 'narration');

  return {
    rawTranscript: String(parsed.rawTranscript || '').trim() || (hasDialogue || hasNarration ? segments.filter((s) => s.type === 'dialogue' || s.type === 'narration').map((s) => s.text).join(' ') : '无口播/对白'),
    segments,
    audioSummary: {
      hasDialogue: Boolean(hasDialogue),
      hasNarration: Boolean(hasNarration),
      bgmStyle: String(parsed.audioSummary?.bgmStyle || '').trim() || '未检测到明显配乐特征',
      ambientFeatures: String(parsed.audioSummary?.ambientFeatures || '').trim() || '未检测到显著环境音特征',
    },
    engine: `Gemini (${usedModel})`,
    verifiedAt: new Date().toISOString(),
  };
}

export type MediaChannelErrorCategory =
  | 'model_not_found'
  | 'billing_not_enabled'
  | 'quota_zero'
  | 'temporary_overload'
  | 'gateway_unreachable'
  | 'auth_invalid'
  | 'not_configured'
  | 'unknown';

export interface ClassifiedMediaError {
  category: MediaChannelErrorCategory;
  httpStatus?: number;
  retryable: boolean;
  requiresPaidKey: boolean;
  rawMessage: string;
  userMessage: string;
}

export class StudioMediaChannelError extends Error {
  category: MediaChannelErrorCategory;
  provider: string;
  model: string;
  httpStatus?: number;
  retryable: boolean;
  requiresPaidKey: boolean;
  rawMessage: string;

  constructor(info: {
    message: string;
    category: MediaChannelErrorCategory;
    provider: string;
    model: string;
    httpStatus?: number;
    retryable: boolean;
    requiresPaidKey: boolean;
    rawMessage: string;
  }) {
    super(info.message);
    this.name = 'StudioMediaChannelError';
    this.category = info.category;
    this.provider = info.provider;
    this.model = info.model;
    this.httpStatus = info.httpStatus;
    this.retryable = info.retryable;
    this.requiresPaidKey = info.requiresPaidKey;
    this.rawMessage = info.rawMessage;
  }
}

export const VERIFIED_GEMINI_IMAGE_MODELS = new Set([
  'gemini-3.1-flash-lite-image',
  'gemini-nano-banana-3',
  'gemini-3-pro-image',
]);

export const VERIFIED_GEMINI_VIDEO_MODELS = new Set(['gemini-omni-1.2-flash']);

const lastMediaChannelDiagnostics = new Map<
  'image' | 'video',
  {
    at: string;
    provider: string;
    model: string;
    status: 'ok' | 'blocked' | 'error';
    errorCategory?: MediaChannelErrorCategory;
    httpStatus?: number;
    requiresPaidKey?: boolean;
    message: string;
  }
>();

function extractHttpStatusFromError(err: unknown, rawMsg: string): number | undefined {
  const obj = err as { status?: number; code?: number; response?: { status?: number } } | null;
  if (typeof obj?.status === 'number' && obj.status >= 100) return obj.status;
  if (typeof obj?.code === 'number' && obj.code >= 100 && obj.code < 600) return obj.code;
  if (typeof obj?.response?.status === 'number') return obj.response.status;
  const jsonCode = rawMsg.match(/"code"\s*:\s*(\d{3})/);
  if (jsonCode?.[1]) return Number(jsonCode[1]);
  const httpCode = rawMsg.match(/\bHTTP\s+(\d{3})\b/i);
  if (httpCode?.[1]) return Number(httpCode[1]);
  return undefined;
}

export function classifyGeminiMediaError(err: unknown, model: string): ClassifiedMediaError {
  const errObj = err as { message?: unknown; error?: { message?: unknown } } | null;
  let rawMessage = '未知通道错误';
  if (err instanceof Error && err.message) {
    rawMessage = err.message;
  } else if (typeof errObj?.message === 'string' && errObj.message.trim()) {
    rawMessage = errObj.message;
  } else if (typeof errObj?.error?.message === 'string' && errObj.error.message.trim()) {
    rawMessage = errObj.error.message;
  } else if (typeof err === 'string' && err.trim()) {
    rawMessage = err;
  } else if (err && typeof err === 'object') {
    try {
      rawMessage = JSON.stringify(err);
    } catch {
      rawMessage = String(err);
    }
  }
  const httpStatus = extractHttpStatusFromError(err, rawMessage);

  // 1) 模型不存在（404 NOT_FOUND）
  if (httpStatus === 404 || /NOT_FOUND|models\/[^\s]+ is not found|model.*not found/i.test(rawMessage)) {
    return {
      category: 'model_not_found',
      httpStatus: httpStatus ?? 404,
      retryable: false,
      requiresPaidKey: false,
      rawMessage,
      userMessage: `模型不存在或当前 API 版本不支持该模型（${model}，HTTP 404 NOT_FOUND）。请核对受支持的生图/生视频模型名称。`,
    };
  }

  // 2) 密钥无效或权限不足（401 / 403）
  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    /API_KEY_INVALID|PERMISSION_DENIED|UNAUTHENTICATED|invalid api key/i.test(rawMessage)
  ) {
    return {
      category: 'auth_invalid',
      httpStatus: httpStatus ?? 403,
      retryable: false,
      requiresPaidKey: true,
      rawMessage,
      userMessage: `Gemini API Key 无效或无权访问 ${model}（HTTP ${httpStatus ?? 403}），请在 AI Studio 授权配置有效的付费 API Key。`,
    };
  }

  // 3) 429 RESOURCE_EXHAUSTED：严格区分「免费层未开通计费 / 配额为零（limit: 0）」与「临时限流过载」
  const is429 = httpStatus === 429 || /RESOURCE_EXHAUSTED|\b429\b|exceeded your current quota/i.test(rawMessage);
  if (is429) {
    const hasLimitZero = /\blimit\s*:\s*0\b/i.test(rawMessage);
    const hasFreeTier = /free_tier|FreeTier|billing|plan and billing/i.test(rawMessage);
    if (hasLimitZero && hasFreeTier) {
      return {
        category: 'billing_not_enabled',
        httpStatus: 429,
        retryable: false,
        requiresPaidKey: true,
        rawMessage,
        userMessage: `Gemini ${model} 返回 HTTP 429 RESOURCE_EXHAUSTED（免费层配额 limit=0，未开通计费）。该模型需要已开通计费的付费 Gemini API Key，或启用可用的本地生图网关（127.0.0.1:18765）；已停止无意义重试。`,
      };
    }
    if (hasLimitZero) {
      return {
        category: 'quota_zero',
        httpStatus: 429,
        retryable: false,
        requiresPaidKey: true,
        rawMessage,
        userMessage: `Gemini ${model} 返回 HTTP 429 RESOURCE_EXHAUSTED（当前项目配额上限 limit=0）。请检查配额与计费状态，已停止无意义重试。`,
      };
    }
    return {
      category: 'temporary_overload',
      httpStatus: 429,
      retryable: true,
      requiresPaidKey: false,
      rawMessage,
      userMessage: `Gemini ${model} 触发速率限制或临时过载（HTTP 429，非零配额）。请稍候后再试。`,
    };
  }

  // 4) 503 / 500 临时过载
  if (httpStatus === 503 || httpStatus === 500 || /UNAVAILABLE|overloaded|high demand|try again later/i.test(rawMessage)) {
    return {
      category: 'temporary_overload',
      httpStatus: httpStatus ?? 503,
      retryable: true,
      requiresPaidKey: false,
      rawMessage,
      userMessage: `Gemini ${model} 服务临时过载（HTTP ${httpStatus ?? 503}），请稍候再试。`,
    };
  }

  return {
    category: 'unknown',
    httpStatus,
    retryable: false,
    requiresPaidKey: false,
    rawMessage,
    userMessage: `Gemini ${model} 调用异常：${rawMessage.slice(0, 260)}`,
  };
}

export interface MediaChannelDiagnosticReport {
  checkedAt: string;
  localGateway: {
    enabled: boolean;
    provider: AiChannelProvider;
    baseUrl: string;
    configuredImageModel: string;
    reachable: boolean;
    errorCategory?: MediaChannelErrorCategory;
    error?: string;
    availableModels: string[];
    latencyMs: number;
  };
  gemini: {
    hasEnvKey: boolean;
    hasPanelKey: boolean;
    activeKeySource: 'panel' | 'env' | 'none';
    imageModel: string;
    imageModelVerified: boolean;
    imageModelExists?: boolean;
    imageModelCheckErrorCategory?: MediaChannelErrorCategory;
    imageModelCheckNote: string;
    videoModel: string;
    videoModelVerified: boolean;
    videoModelExists?: boolean;
    videoModelCheckErrorCategory?: MediaChannelErrorCategory;
    videoModelCheckNote: string;
    paidKeyRequiredForImageAndVideo: boolean;
    lastImageRun?: {
      at: string;
      provider: string;
      model: string;
      status: 'ok' | 'blocked' | 'error';
      errorCategory?: MediaChannelErrorCategory;
      httpStatus?: number;
      requiresPaidKey?: boolean;
      message: string;
    };
    lastVideoRun?: {
      at: string;
      provider: string;
      model: string;
      status: 'ok' | 'blocked' | 'error';
      errorCategory?: MediaChannelErrorCategory;
      httpStatus?: number;
      requiresPaidKey?: boolean;
      message: string;
    };
  };
  seedanceVideoChannel: {
    configured: boolean;
    baseUrlConfigured: boolean;
    apiKeyConfigured: boolean;
    model?: string;
    endpointHost?: string;
    note: string;
  };
  summary: {
    imageChannelReady: boolean;
    videoChannelReady: boolean;
    blockingReason?: string;
    recommendedAction: string;
  };
}

/**
 * 零配额消耗的多模态生图/生视频通道诊断：
 * 1) 探测本地生图网关（127.0.0.1:18765 等）是否可达；
 * 2) 检查 Gemini Key 来源、受支持生图/生视频模型配置，并用不消耗生图配额的 models.get 校验模型是否存在（区分 404 模型不存在 vs 401/403 鉴权失败）；
 * 3) 检查是否配置了独立的 Seedance / 外部视频生成通道；
 * 4) 绝不发无意义的生图重试消耗配额。
 */
export async function diagnoseMediaGenerationChannels(activeRoot: string): Promise<MediaChannelDiagnosticReport> {
  const cfg = loadAiChannelConfig(activeRoot);
  const envGeminiKey = process.env.GEMINI_API_KEY?.trim() || '';
  const panelGeminiKey = cfg.provider === 'gemini' ? cfg.apiKey.trim() : '';
  const geminiKey = panelGeminiKey || envGeminiKey;
  const activeKeySource: 'panel' | 'env' | 'none' = panelGeminiKey ? 'panel' : envGeminiKey ? 'env' : 'none';

  // 1) 探测本地/OpenAI 兼容网关（1.5s 短超时，零配额消耗）
  const gwT0 = Date.now();
  let gwReachable = false;
  let gwModels: string[] = [];
  let gwErr = '';
  let gwCategory: MediaChannelErrorCategory | undefined;
  if (cfg.enabled && cfg.provider === 'openai-compatible' && cfg.baseUrl) {
    try {
      const headers: Record<string, string> = {};
      if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
      const mUrl = buildGatewayEndpoint(cfg.baseUrl, '/v1/models');
      const mRes = await directHttpRequest(mUrl, { headers, timeoutMs: 1800 });
      if (mRes.status >= 200 && mRes.status < 300) {
        gwReachable = true;
        try {
          const parsed = JSON.parse(mRes.buffer.toString('utf8')) as { data?: { id?: string }[] };
          gwModels = Array.isArray(parsed.data) ? parsed.data.map((m) => String(m.id || '')).filter(Boolean) : [];
        } catch {
          gwModels = [];
        }
      } else {
        gwCategory = mRes.status === 401 || mRes.status === 403 ? 'auth_invalid' : 'unknown';
        gwErr = `本地网关 HTTP ${mRes.status}`;
      }
    } catch (e) {
      gwCategory = 'gateway_unreachable';
      gwErr = e instanceof Error ? e.message : '连接本地网关失败';
    }
  } else {
    gwCategory = 'not_configured';
    gwErr = cfg.enabled ? '当前未启用 OpenAI 兼容网关' : '本地调试网关已关闭';
  }
  const gwLatencyMs = Date.now() - gwT0;

  // 2) 检查 Gemini 模型配置（绝不静默切换至非生图模型）
  const configuredGeminiImg =
    cfg.provider === 'gemini' && cfg.imageModel && !/^agy-/i.test(cfg.imageModel)
      ? cfg.imageModel.trim()
      : '';
  const imageModel =
    configuredGeminiImg && VERIFIED_GEMINI_IMAGE_MODELS.has(configuredGeminiImg)
      ? configuredGeminiImg
      : 'gemini-3.1-flash-lite-image';
  const videoModel = 'gemini-omni-1.2-flash';

  let imageModelExists: boolean | undefined;
  let imageModelCheckErrorCategory: MediaChannelErrorCategory | undefined;
  let imageModelCheckNote = '未配置 GEMINI_API_KEY';
  let videoModelExists: boolean | undefined;
  let videoModelCheckErrorCategory: MediaChannelErrorCategory | undefined;
  let videoModelCheckNote = '未配置 GEMINI_API_KEY';

  if (geminiKey) {
    const ai = new GoogleGenAI({
      apiKey: geminiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const probeModelMeta = async (modelName: string) => {
      try {
        const meta = await ai.models.get({ model: modelName });
        return {
          exists: true,
          note: `模型元数据校验通过（${meta.name || modelName}，支持真实生成；免费层配额 limit=0 时仍需开通付费计费 Key）`,
        };
      } catch (e) {
        const cls = classifyGeminiMediaError(e, modelName);
        return {
          exists: cls.category !== 'model_not_found',
          category: cls.category,
          note: cls.userMessage,
        };
      }
    };
    const imgProbe = await probeModelMeta(imageModel);
    imageModelExists = imgProbe.exists;
    imageModelCheckErrorCategory = imgProbe.category;
    imageModelCheckNote = imgProbe.note;
    // gemini-omni-1.2-flash 仅通过 Gemini Interactions API (ai.interactions.create) 提供，不在 models.get 列表中，需付费 API Key
    videoModelExists = VERIFIED_GEMINI_VIDEO_MODELS.has(videoModel);
    videoModelCheckErrorCategory = lastMediaChannelDiagnostics.get('video')?.errorCategory;
    videoModelCheckNote =
      lastMediaChannelDiagnostics.get('video')?.message ||
      `已配置受支持的 Gemini Interactions 视频模型（${videoModel}），需开通计费的付费 Gemini API Key 调用 ai.interactions.create`;
  }

  // 3) 检查独立 Seedance / 外部视频生成配置
  const seedanceUrl = process.env.SEEDANCE_VIDEO_API_URL?.trim() || '';
  const seedanceKey = process.env.SEEDANCE_VIDEO_API_KEY?.trim() || '';
  const seedanceModel = process.env.SEEDANCE_VIDEO_MODEL?.trim() || 'doubao-seedance-1-0-pro-250528';
  const seedanceConfigured = Boolean(seedanceUrl && seedanceKey);
  let seedanceHost: string | undefined;
  if (seedanceUrl) {
    try {
      seedanceHost = new URL(seedanceUrl).host;
    } catch {
      seedanceHost = 'invalid-url';
    }
  }

  const lastImageRun = lastMediaChannelDiagnostics.get('image');
  const lastVideoRun = lastMediaChannelDiagnostics.get('video');

  const geminiImageBlocked =
    !geminiKey ||
    imageModelExists === false ||
    imageModelCheckErrorCategory === 'auth_invalid' ||
    lastImageRun?.errorCategory === 'billing_not_enabled' ||
    lastImageRun?.errorCategory === 'quota_zero' ||
    lastImageRun?.errorCategory === 'auth_invalid';
  const geminiVideoBlocked =
    !geminiKey ||
    videoModelExists === false ||
    videoModelCheckErrorCategory === 'auth_invalid' ||
    lastVideoRun?.errorCategory === 'billing_not_enabled' ||
    lastVideoRun?.errorCategory === 'quota_zero' ||
    lastVideoRun?.errorCategory === 'auth_invalid';

  const imageChannelReady = gwReachable || !geminiImageBlocked;
  const videoChannelReady = seedanceConfigured || !geminiVideoBlocked;

  let blockingReason: string | undefined;
  let recommendedAction = '真实生图与视频通道已就绪，可直接执行镜头生成。';
  if (!gwReachable && geminiImageBlocked) {
    blockingReason =
      lastImageRun?.errorCategory === 'billing_not_enabled' || lastImageRun?.errorCategory === 'quota_zero'
        ? `本地生图网关（${cfg.baseUrl}）不可达，且 Gemini ${imageModel} 免费层配额为 0（HTTP 429 RESOURCE_EXHAUSTED，未开通计费）。`
        : !geminiKey
          ? `本地生图网关（${cfg.baseUrl}）不可达，且未配置 GEMINI_API_KEY。`
          : imageModelCheckNote;
    recommendedAction =
      '请在 AI Studio 的付费模型授权入口选择已开通计费的 Gemini API Key（无需在聊天框粘贴密钥），或在本地环境启动 127.0.0.1:18765 生图网关。';
  } else if (!videoChannelReady) {
    blockingReason =
      lastVideoRun?.message ||
      `独立 Seedance 视频 API 未配置，且 Gemini ${videoModel} 同样需要已开通计费的付费 API Key。`;
    recommendedAction =
      '请在 AI Studio 授权配置已开通计费的 Gemini API Key 以启用 gemini-omni-1.2-flash 真实视频生成，或配置 SEEDANCE_VIDEO_API_URL/SEEDANCE_VIDEO_API_KEY。';
  } else if (!gwReachable && geminiKey) {
    recommendedAction =
      `本地生图网关（${cfg.baseUrl}）未运行，将直接走 Gemini ${imageModel} / ${videoModel}（若当前 Key 为免费层，首次请求将精确识别 billing_not_enabled 并停止重试）。`;
  }

  return {
    checkedAt: new Date().toISOString(),
    localGateway: {
      enabled: cfg.enabled,
      provider: cfg.provider,
      baseUrl: cfg.baseUrl,
      configuredImageModel: cfg.imageModel,
      reachable: gwReachable,
      errorCategory: gwCategory,
      error: gwErr || undefined,
      availableModels: gwModels,
      latencyMs: gwLatencyMs,
    },
    gemini: {
      hasEnvKey: Boolean(envGeminiKey),
      hasPanelKey: Boolean(panelGeminiKey),
      activeKeySource,
      imageModel,
      imageModelVerified: VERIFIED_GEMINI_IMAGE_MODELS.has(imageModel),
      imageModelExists,
      imageModelCheckErrorCategory,
      imageModelCheckNote,
      videoModel,
      videoModelVerified: VERIFIED_GEMINI_VIDEO_MODELS.has(videoModel),
      videoModelExists,
      videoModelCheckErrorCategory,
      videoModelCheckNote,
      paidKeyRequiredForImageAndVideo: true,
      lastImageRun,
      lastVideoRun,
    },
    seedanceVideoChannel: {
      configured: seedanceConfigured,
      baseUrlConfigured: Boolean(seedanceUrl),
      apiKeyConfigured: Boolean(seedanceKey),
      model: seedanceConfigured ? seedanceModel : undefined,
      endpointHost: seedanceHost,
      note: seedanceConfigured
        ? `已检测到独立 Seedance 视频生成通道（host=${seedanceHost || 'custom'}，model=${seedanceModel}），真实视频生成将优先调用该通道并严格轮询任务至真实 MP4 下载落盘。`
        : '当前环境未配置独立 Seedance 视频生成服务密钥（仅内置 Seedance 提示词风格规范）；配置 SEEDANCE_VIDEO_API_URL + SEEDANCE_VIDEO_API_KEY + SEEDANCE_VIDEO_MODEL 即可启用，否则将走 Gemini Interactions API (gemini-omni-1.2-flash)。',
    },
    summary: {
      imageChannelReady,
      videoChannelReady,
      blockingReason,
      recommendedAction,
    },
  };
}

function sizeToGeminiAspectRatio(size?: string): '16:9' | '9:16' | '1:1' | '4:3' | '3:4' {
  const s = String(size || '').trim();
  if (s === '16:9' || s === '9:16' || s === '1:1' || s === '4:3' || s === '3:4') return s;
  const m = s.match(/^(\d+)x(\d+)$/i);
  if (m) {
    const w = Number(m[1]);
    const h = Number(m[2]);
    if (w > h * 1.2) return '16:9';
    if (h > w * 1.2) return '9:16';
  }
  return '1:1';
}

export async function callStudioImageAI(params: {
  activeRoot: string;
  prompt: string;
  size?: string;
  refImageAbsPaths?: string[];
  count?: number;
}): Promise<{
  buffers: Buffer[];
  mimeType: string;
  engine: string;
  model: string;
  provider: string;
  generationParams: Record<string, unknown>;
}> {
  const cfg = loadAiChannelConfig(params.activeRoot);
  const geminiKey = (cfg.provider === 'gemini' && cfg.apiKey) || process.env.GEMINI_API_KEY?.trim() || '';

  const refImages: { mimeType: string; dataBase64: string; dataUri: string }[] = [];
  for (const absPath of (params.refImageAbsPaths || []).slice(0, 3)) {
    if (!fs.existsSync(absPath)) continue;
    const ext = path.extname(absPath).toLowerCase().replace('.', '');
    const mimeType = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
    const dataBase64 = fs.readFileSync(absPath).toString('base64');
    refImages.push({ mimeType, dataBase64, dataUri: `data:${mimeType};base64,${dataBase64}` });
  }

  // 1) 优先尝试已启用的 OpenAI 兼容生图网关（保留现有通道与回退机制）
  if (cfg.enabled && cfg.provider === 'openai-compatible' && cfg.baseUrl) {
    const gatewayModel = cfg.imageModel || DEFAULT_LOCAL_DEBUG_CHANNEL.imageModel;
    try {
      const endpoint = buildGatewayEndpoint(cfg.baseUrl, '/v1/images/generations');
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

      const body: Record<string, unknown> = {
        model: gatewayModel,
        prompt: params.prompt,
        n: Math.max(1, Math.min(params.count || 1, 2)),
        size: params.size || '1024x1024',
        response_format: 'url',
      };
      if (refImages.length > 0) {
        body.image = refImages.map((r) => r.dataUri);
      }

      const res = await directHttpRequest(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        timeoutMs: 250000,
      });
      const bodyStr = res.buffer.toString('utf8');
      if (res.status < 200 || res.status >= 300) {
        let errMsg = `生图网关 HTTP ${res.status}`;
        try {
          const j = JSON.parse(bodyStr) as { error?: { message?: string } | string };
          errMsg = typeof j.error === 'string' ? j.error : j.error?.message || errMsg;
        } catch {
          errMsg = `${errMsg}: ${bodyStr.slice(0, 240)}`;
        }
        throw new Error(errMsg);
      }
      const parsed = JSON.parse(bodyStr) as { data?: { url?: string; b64_json?: string }[] };
      const items = Array.isArray(parsed.data) ? parsed.data : [];
      if (items.length === 0) throw new Error('生图网关未返回任何图片结果');

      const buffers: Buffer[] = [];
      for (const item of items) {
        if (item.b64_json) {
          buffers.push(Buffer.from(item.b64_json, 'base64'));
        } else if (item.url) {
          const imgRes = await directHttpRequest(item.url, { timeoutMs: 30000 });
          if (imgRes.status < 200 || imgRes.status >= 300 || imgRes.buffer.length === 0) {
            throw new Error(`拉取生成图片失败: ${item.url}`);
          }
          buffers.push(imgRes.buffer);
        }
      }
      lastMediaChannelDiagnostics.set('image', {
        at: new Date().toISOString(),
        provider: 'openai-compatible',
        model: gatewayModel,
        status: 'ok',
        message: `本地网关生图成功（${buffers.length} 张）`,
      });
      return {
        buffers,
        mimeType: 'image/png',
        engine: `${cfg.label} (${gatewayModel})`,
        model: gatewayModel,
        provider: 'openai-compatible',
        generationParams: {
          size: params.size || '1024x1024',
          count: Math.max(1, Math.min(params.count || 1, 2)),
          refImageCount: refImages.length,
        },
      };
    } catch (gatewayErr) {
      if (!geminiKey || !isLocalGatewayUnreachableError(gatewayErr, cfg.baseUrl)) {
        const rawMsg = gatewayErr instanceof Error ? gatewayErr.message : String(gatewayErr);
        const isUnreachable = isLocalGatewayUnreachableError(gatewayErr, cfg.baseUrl);
        throw new StudioMediaChannelError({
          message: isUnreachable
            ? `本地生图网关（${cfg.baseUrl}）不可达且未配置 GEMINI_API_KEY：${rawMsg}`
            : rawMsg,
          category: isUnreachable ? 'gateway_unreachable' : 'unknown',
          provider: 'openai-compatible',
          model: gatewayModel,
          retryable: false,
          requiresPaidKey: isUnreachable && !geminiKey,
          rawMessage: rawMsg,
        });
      }
    }
  }

  // 2) 当本地调试网关不可达或已选择 Gemini 通道时，调用经过验证的真实 Gemini 图像生成模型（绝不切换至非生图模型，绝不无意义重试）
  if (!geminiKey) {
    throw new StudioMediaChannelError({
      message: '未检测到可用的真实生图通道：本地网关未运行且未配置 GEMINI_API_KEY。',
      category: 'not_configured',
      provider: 'gemini',
      model: 'gemini-3.1-flash-lite-image',
      retryable: false,
      requiresPaidKey: true,
      rawMessage: 'GEMINI_API_KEY is empty and local gateway is unreachable',
    });
  }

  const ai = new GoogleGenAI({
    apiKey: geminiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  const aspectRatio = sizeToGeminiAspectRatio(params.size);
  const configuredGeminiImg =
    cfg.provider === 'gemini' && cfg.imageModel && !/^agy-/i.test(cfg.imageModel)
      ? cfg.imageModel.trim()
      : '';
  // 严禁自动切换到未证明具备生图能力的模型
  if (configuredGeminiImg && !VERIFIED_GEMINI_IMAGE_MODELS.has(configuredGeminiImg)) {
    throw new StudioMediaChannelError({
      message: `配置的图像模型 ${configuredGeminiImg} 未在已验证生图模型列表中（仅允许：${[...VERIFIED_GEMINI_IMAGE_MODELS].join('、')}），拒绝静默降级至非生图模型。`,
      category: 'model_not_found',
      provider: 'gemini',
      model: configuredGeminiImg,
      httpStatus: 400,
      retryable: false,
      requiresPaidKey: false,
      rawMessage: `Unverified image model: ${configuredGeminiImg}`,
    });
  }
  const imageModel = configuredGeminiImg || 'gemini-3.1-flash-lite-image';

  const parts: ({ text: string } | { inlineData: { mimeType: string; data: string } })[] = [];
  for (let i = 0; i < refImages.length; i++) {
    parts.push({
      text: `参考图 ${i + 1}（请严格保持该图中主要人物面容、发型、服装材质与环境色温一致性）：`,
    });
    parts.push({
      inlineData: {
        mimeType: refImages[i].mimeType,
        data: refImages[i].dataBase64,
      },
    });
  }
  parts.push({ text: params.prompt });

  let resp: Awaited<ReturnType<typeof ai.models.generateContent>>;
  try {
    resp = await ai.models.generateContent({
      model: imageModel,
      contents: { parts } as never,
      config: {
        imageConfig: {
          aspectRatio,
        },
      } as never,
    });
  } catch (e) {
    const cls = classifyGeminiMediaError(e, imageModel);
    lastMediaChannelDiagnostics.set('image', {
      at: new Date().toISOString(),
      provider: 'gemini',
      model: imageModel,
      status: cls.retryable ? 'error' : 'blocked',
      errorCategory: cls.category,
      httpStatus: cls.httpStatus,
      requiresPaidKey: cls.requiresPaidKey,
      message: cls.userMessage,
    });
    throw new StudioMediaChannelError({
      message: cls.userMessage,
      category: cls.category,
      provider: 'gemini',
      model: imageModel,
      httpStatus: cls.httpStatus,
      retryable: cls.retryable,
      requiresPaidKey: cls.requiresPaidKey,
      rawMessage: cls.rawMessage,
    });
  }

  const buffers: Buffer[] = [];
  let mimeType = 'image/png';
  const candParts = resp.candidates?.[0]?.content?.parts || [];
  for (const part of candParts as Array<{ thought?: boolean; inlineData?: { data?: string; mimeType?: string } }>) {
    if (part.thought) continue;
    if (part.inlineData?.data) {
      buffers.push(Buffer.from(part.inlineData.data, 'base64'));
      if (part.inlineData.mimeType) mimeType = part.inlineData.mimeType;
    }
  }

  if (buffers.length === 0) {
    throw new StudioMediaChannelError({
      message: `Gemini 图像模型 (${imageModel}) 未返回有效图片数据`,
      category: 'unknown',
      provider: 'gemini',
      model: imageModel,
      retryable: false,
      requiresPaidKey: false,
      rawMessage: 'No inlineData image part returned by Gemini image model',
    });
  }

  lastMediaChannelDiagnostics.set('image', {
    at: new Date().toISOString(),
    provider: 'gemini',
    model: imageModel,
    status: 'ok',
    message: `Gemini (${imageModel}) 真实生图成功（${buffers.length} 张）`,
  });

  return {
    buffers,
    mimeType,
    engine: `Gemini (${imageModel})`,
    model: imageModel,
    provider: 'gemini',
    generationParams: {
      aspectRatio,
      size: params.size || '1792x1024',
      refImageCount: refImages.length,
    },
  };
}

async function callSeedanceVideoChannel(params: {
  apiUrl: string;
  apiKey: string;
  model: string;
  prompt: string;
  aspectRatio: '16:9' | '9:16';
  durationSec: number;
  resolution: '360p' | '720p' | '1080p';
  refImageAbsPaths?: string[];
  onSubmitted?: (info: { model: string; provider: string; taskId?: string }) => void;
}): Promise<{
  buffer: Buffer;
  mimeType: string;
  engine: string;
  model: string;
  provider: string;
  interactionId?: string;
  generationParams: Record<string, unknown>;
}> {
  const cleanUrl = params.apiUrl.replace(/\/+$/, '');
  const isArkTasksApi = /\/contents\/generations\/tasks$/i.test(cleanUrl);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${params.apiKey}`,
  };

  let firstRefDataUri = '';
  for (const absPath of (params.refImageAbsPaths || []).slice(0, 1)) {
    if (!fs.existsSync(absPath)) continue;
    const ext = path.extname(absPath).toLowerCase().replace('.', '');
    const mimeType = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
    firstRefDataUri = `data:${mimeType};base64,${fs.readFileSync(absPath).toString('base64')}`;
  }

  const reqBody: Record<string, unknown> = isArkTasksApi
    ? {
        model: params.model,
        content: [
          {
            type: 'text',
            text: `${params.prompt} --ratio ${params.aspectRatio} --dur ${params.durationSec} --resolution ${params.resolution}`,
          },
          ...(firstRefDataUri
            ? [{ type: 'image_url', image_url: { url: firstRefDataUri } }]
            : []),
        ],
      }
    : {
        model: params.model,
        prompt: params.prompt,
        aspect_ratio: params.aspectRatio,
        duration: params.durationSec,
        resolution: params.resolution,
        ...(firstRefDataUri ? { image: firstRefDataUri } : {}),
      };

  const submitRes = await directHttpRequest(cleanUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(reqBody),
    timeoutMs: 60000,
  });
  const submitText = submitRes.buffer.toString('utf8');
  if (submitRes.status < 200 || submitRes.status >= 300) {
    const cls = classifyGeminiMediaError({ status: submitRes.status, message: submitText }, params.model);
    lastMediaChannelDiagnostics.set('video', {
      at: new Date().toISOString(),
      provider: isArkTasksApi ? 'seedance-ark' : 'seedance-custom',
      model: params.model,
      status: cls.retryable ? 'error' : 'blocked',
      errorCategory: cls.category,
      httpStatus: submitRes.status,
      requiresPaidKey: false,
      message: `Seedance 视频任务提交失败（HTTP ${submitRes.status}）：${submitText.slice(0, 220)}`,
    });
    throw new StudioMediaChannelError({
      message: `Seedance 视频任务提交失败（HTTP ${submitRes.status}）：${submitText.slice(0, 220)}`,
      category: cls.category,
      provider: isArkTasksApi ? 'seedance-ark' : 'seedance-custom',
      model: params.model,
      httpStatus: submitRes.status,
      retryable: cls.retryable,
      requiresPaidKey: false,
      rawMessage: submitText.slice(0, 600),
    });
  }

  let parsedSubmit: Record<string, unknown> = {};
  try {
    parsedSubmit = JSON.parse(submitText) as Record<string, unknown>;
  } catch {
    throw new StudioMediaChannelError({
      message: `Seedance 接口返回非 JSON 响应：${submitText.slice(0, 200)}`,
      category: 'unknown',
      provider: isArkTasksApi ? 'seedance-ark' : 'seedance-custom',
      model: params.model,
      retryable: false,
      requiresPaidKey: false,
      rawMessage: submitText.slice(0, 400),
    });
  }

  const taskId = String(
    parsedSubmit.id || (parsedSubmit.data as { id?: string } | undefined)?.id || '',
  ).trim();
  const providerName = isArkTasksApi ? 'seedance-ark' : 'seedance-custom';
  params.onSubmitted?.({ model: params.model, provider: providerName, taskId: taskId || undefined });

  const extractVideoUrl = (obj: Record<string, unknown>): string => {
    const content = obj.content as { video_url?: string } | undefined;
    const output = obj.output as { video_url?: string } | undefined;
    const dataArr = Array.isArray(obj.data) ? (obj.data as Array<{ url?: string; video_url?: string }>) : [];
    return String(
      content?.video_url ||
        output?.video_url ||
        obj.video_url ||
        obj.url ||
        dataArr[0]?.video_url ||
        dataArr[0]?.url ||
        '',
    ).trim();
  };

  let videoUrl = extractVideoUrl(parsedSubmit);
  let base64Video = String(
    (Array.isArray(parsedSubmit.data) ? (parsedSubmit.data as Array<{ b64_json?: string }>)[0]?.b64_json : '') ||
      '',
  ).trim();

  // 若为异步任务（返回 id 但尚未产出 video_url），严格轮询至终端状态，绝不把提交成功当成视频生成成功
  if (!videoUrl && !base64Video && taskId) {
    const pollUrl = `${cleanUrl}/${encodeURIComponent(taskId)}`;
    const pollDeadline = Date.now() + 300_000;
    while (Date.now() < pollDeadline) {
      await new Promise((r) => setTimeout(r, 4000));
      const pollRes = await directHttpRequest(pollUrl, {
        method: 'GET',
        headers: { Authorization: `Bearer ${params.apiKey}` },
        timeoutMs: 30000,
      });
      const pollStr = pollRes.buffer.toString('utf8');
      if (pollRes.status < 200 || pollRes.status >= 300) {
        throw new StudioMediaChannelError({
          message: `Seedance 任务 ${taskId} 轮询失败（HTTP ${pollRes.status}）：${pollStr.slice(0, 200)}`,
          category: 'unknown',
          provider: providerName,
          model: params.model,
          httpStatus: pollRes.status,
          retryable: true,
          requiresPaidKey: false,
          rawMessage: pollStr.slice(0, 500),
        });
      }
      const pollJson = JSON.parse(pollStr) as Record<string, unknown>;
      const status = String(pollJson.status || '').toLowerCase();
      if (status === 'succeeded' || status === 'completed' || status === 'success') {
        videoUrl = extractVideoUrl(pollJson);
        break;
      }
      if (status === 'failed' || status === 'cancelled' || status === 'canceled' || status === 'expired') {
        const errDetail =
          (pollJson.error as { message?: string } | undefined)?.message ||
          String(pollJson.failure_reason || pollJson.message || status);
        throw new StudioMediaChannelError({
          message: `Seedance 任务 ${taskId} 生成失败（status=${status}）：${errDetail}`,
          category: 'unknown',
          provider: providerName,
          model: params.model,
          retryable: false,
          requiresPaidKey: false,
          rawMessage: pollStr.slice(0, 600),
        });
      }
    }
  }

  let videoBuffer: Buffer | null = null;
  if (base64Video) {
    videoBuffer = Buffer.from(base64Video, 'base64');
  } else if (videoUrl) {
    const dlRes = await directHttpRequest(videoUrl, { timeoutMs: 120000 });
    if (dlRes.status < 200 || dlRes.status >= 300 || dlRes.buffer.length < 4096) {
      throw new StudioMediaChannelError({
        message: `Seedance 任务 ${taskId || '-'} 已返回视频地址，但下载真实 MP4 失败（HTTP ${dlRes.status}，${dlRes.buffer.length} bytes）`,
        category: 'unknown',
        provider: providerName,
        model: params.model,
        httpStatus: dlRes.status,
        retryable: true,
        requiresPaidKey: false,
        rawMessage: `Failed to download Seedance video: HTTP ${dlRes.status}`,
      });
    }
    videoBuffer = dlRes.buffer;
  }

  if (!videoBuffer || videoBuffer.length < 4096) {
    throw new StudioMediaChannelError({
      message: `Seedance 视频任务（taskId=${taskId || '-'}）未产出有效 MP4 文件（任务提交≠生成成功）`,
      category: 'unknown',
      provider: providerName,
      model: params.model,
      retryable: false,
      requiresPaidKey: false,
      rawMessage: 'Seedance task finished or timed out without downloadable video bytes',
    });
  }

  lastMediaChannelDiagnostics.set('video', {
    at: new Date().toISOString(),
    provider: providerName,
    model: params.model,
    status: 'ok',
    message: `Seedance (${params.model}) 真实视频生成并下载成功（${(videoBuffer.length / 1024 / 1024).toFixed(2)} MB）`,
  });

  return {
    buffer: videoBuffer,
    mimeType: 'video/mp4',
    engine: `Seedance (${params.model})`,
    model: params.model,
    provider: providerName,
    interactionId: taskId || undefined,
    generationParams: {
      aspectRatio: params.aspectRatio,
      duration: `${params.durationSec}s`,
      resolution: params.resolution,
      refImageCount: firstRefDataUri ? 1 : 0,
      protocol: isArkTasksApi ? 'volcengine-ark-tasks' : 'compatible-video-api',
    },
  };
}

/**
 * 真实视频生成通道（优先独立 Seedance / Volcengine Ark API，未配置时回退 Gemini Interactions API · gemini-omni-1.2-flash）。
 * 严禁用静态图或假视频冒充视频生成；严格区分「任务提交」「生成成功」「取得真实视频字节」；
 * 遇到配额为零 / 未开通计费 / 模型不存在 / 鉴权失败时立即停止，绝不无意义重试。
 */
export async function callStudioVideoAI(params: {
  activeRoot: string;
  prompt: string;
  aspectRatio?: '16:9' | '9:16';
  durationSec?: number;
  resolution?: '360p' | '720p' | '1080p';
  refImageAbsPaths?: string[];
  previousInteractionId?: string;
  onSubmitted?: (info: { model: string; provider: string; taskId?: string }) => void;
}): Promise<{
  buffer: Buffer;
  mimeType: string;
  engine: string;
  model: string;
  provider: string;
  interactionId?: string;
  generationParams: Record<string, unknown>;
}> {
  const cfg = loadAiChannelConfig(params.activeRoot);
  const aspectRatio: '16:9' | '9:16' = params.aspectRatio === '9:16' ? '9:16' : '16:9';
  const clampedDur = Math.max(3, Math.min(15, Math.round(Number(params.durationSec || 5))));
  const duration = `${clampedDur}s`;
  const resolution = params.resolution || '720p';

  // 1) 若已配置独立 Seedance / Volcengine Ark 视频生成环境变量，优先走真实 Seedance 异步任务通道
  const seedanceUrl = process.env.SEEDANCE_VIDEO_API_URL?.trim() || '';
  const seedanceKey = process.env.SEEDANCE_VIDEO_API_KEY?.trim() || '';
  const seedanceModel = process.env.SEEDANCE_VIDEO_MODEL?.trim() || 'doubao-seedance-1-0-pro-250528';
  if (seedanceUrl && seedanceKey) {
    return callSeedanceVideoChannel({
      apiUrl: seedanceUrl,
      apiKey: seedanceKey,
      model: seedanceModel,
      prompt: params.prompt,
      aspectRatio,
      durationSec: clampedDur,
      resolution,
      refImageAbsPaths: params.refImageAbsPaths,
      onSubmitted: params.onSubmitted,
    });
  }

  // 2) 回退 Gemini Interactions API (gemini-omni-1.2-flash)
  const geminiKey = (cfg.provider === 'gemini' && cfg.apiKey) || process.env.GEMINI_API_KEY?.trim() || '';
  const videoModel = 'gemini-omni-1.2-flash';

  if (!geminiKey) {
    throw new StudioMediaChannelError({
      message: '未配置可用的真实视频生成通道：未配置独立 Seedance 视频接口（SEEDANCE_VIDEO_API_URL/SEEDANCE_VIDEO_API_KEY），且 GEMINI_API_KEY 为空。',
      category: 'not_configured',
      provider: 'gemini',
      model: videoModel,
      retryable: false,
      requiresPaidKey: true,
      rawMessage: 'GEMINI_API_KEY is empty and no Seedance video endpoint is configured',
    });
  }

  const ai = new GoogleGenAI({
    apiKey: geminiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const inputItems: Array<
    | { type: 'image'; mime_type: string; data: string }
    | { type: 'text'; text: string }
  > = [];

  for (const absPath of (params.refImageAbsPaths || []).slice(0, 3)) {
    if (!fs.existsSync(absPath)) continue;
    const ext = path.extname(absPath).toLowerCase().replace('.', '');
    const mime_type = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
    inputItems.push({
      type: 'image',
      mime_type,
      data: fs.readFileSync(absPath).toString('base64'),
    });
  }
  inputItems.push({ type: 'text', text: params.prompt });

  params.onSubmitted?.({ model: videoModel, provider: 'gemini-interactions' });

  let interaction: {
    id?: string;
    output_video?: { data?: string; uri?: string; mime_type?: string } | null;
    steps?: Array<{
      type?: string;
      content?: Array<{ type?: string; data?: string; uri?: string; mime_type?: string }>;
    }>;
  };
  try {
    interaction = (await ai.interactions.create(
      {
        model: videoModel,
        ...(params.previousInteractionId ? { previous_interaction_id: params.previousInteractionId } : {}),
        input: inputItems.length === 1 ? params.prompt : (inputItems as never),
        background: false,
        store: true,
        stream: false,
        response_format: {
          type: 'video',
          aspect_ratio: aspectRatio,
          duration,
          resolution,
        },
      } as never,
      { timeout: 300000 } as never,
    )) as typeof interaction;
  } catch (e) {
    const cls = classifyGeminiMediaError(e, videoModel);
    lastMediaChannelDiagnostics.set('video', {
      at: new Date().toISOString(),
      provider: 'gemini-interactions',
      model: videoModel,
      status: cls.retryable ? 'error' : 'blocked',
      errorCategory: cls.category,
      httpStatus: cls.httpStatus,
      requiresPaidKey: cls.requiresPaidKey,
      message: cls.userMessage,
    });
    throw new StudioMediaChannelError({
      message: cls.userMessage,
      category: cls.category,
      provider: 'gemini-interactions',
      model: videoModel,
      httpStatus: cls.httpStatus,
      retryable: cls.retryable,
      requiresPaidKey: cls.requiresPaidKey,
      rawMessage: cls.rawMessage,
    });
  }

  let videoPart = interaction.output_video || null;
  if (!videoPart && Array.isArray(interaction.steps)) {
    for (const step of interaction.steps) {
      if (step?.type === 'model_output' && Array.isArray(step.content)) {
        const found = step.content.find((c) => c?.type === 'video' && (c.data || c.uri));
        if (found) {
          videoPart = found;
          break;
        }
      }
    }
  }

  let videoBuffer: Buffer | null = null;
  const mimeType = videoPart?.mime_type || 'video/mp4';

  if (videoPart?.data) {
    videoBuffer = Buffer.from(videoPart.data, 'base64');
  } else if (videoPart?.uri) {
    const dlUrl = videoPart.uri.includes('key=')
      ? videoPart.uri
      : `${videoPart.uri}${videoPart.uri.includes('?') ? '&' : '?'}key=${encodeURIComponent(geminiKey)}`;
    const dlRes = await directHttpRequest(dlUrl, { timeoutMs: 120000 });
    if (dlRes.status < 200 || dlRes.status >= 300 || dlRes.buffer.length < 4096) {
      throw new StudioMediaChannelError({
        message: `视频任务已返回 URI，但下载真实 MP4 失败（HTTP ${dlRes.status}，${dlRes.buffer.length} bytes）`,
        category: 'unknown',
        provider: 'gemini-interactions',
        model: videoModel,
        httpStatus: dlRes.status,
        retryable: true,
        requiresPaidKey: false,
        rawMessage: `Failed to download video from URI: HTTP ${dlRes.status}`,
      });
    }
    videoBuffer = dlRes.buffer;
  }

  if (!videoBuffer || videoBuffer.length < 4096) {
    throw new StudioMediaChannelError({
      message: `Gemini 视频模型 (${videoModel}) 未返回有效视频字节数据（任务提交≠生成成功）`,
      category: 'unknown',
      provider: 'gemini-interactions',
      model: videoModel,
      retryable: false,
      requiresPaidKey: false,
      rawMessage: 'Interaction returned without valid video data/uri',
    });
  }

  lastMediaChannelDiagnostics.set('video', {
    at: new Date().toISOString(),
    provider: 'gemini-interactions',
    model: videoModel,
    status: 'ok',
    message: `Gemini (${videoModel}) 真实视频生成成功（${(videoBuffer.length / 1024 / 1024).toFixed(2)} MB）`,
  });

  return {
    buffer: videoBuffer,
    mimeType,
    engine: `Gemini Interactions (${videoModel})`,
    model: videoModel,
    provider: 'gemini-interactions',
    interactionId: interaction.id,
    generationParams: {
      aspectRatio,
      duration,
      resolution,
      refImageCount: Math.min(3, (params.refImageAbsPaths || []).filter((p) => fs.existsSync(p)).length),
      previousInteractionId: params.previousInteractionId || undefined,
    },
  };
}

/**
 * 统一输出符合 short-drama-director 技能与 16-审核.md Linter 机审闸门的硬性红线，
 * 供悬浮 AI 顾问、划选局部润色、以及 AI 一键修复共同遵守，彻底杜绝“AI 写完反被质检拦截”。
 */
export function buildStepSkillHardRules(stepId: string): string {
  const sid = (stepId || 'S2').toUpperCase();
  const emotions = FORBIDDEN_EMOTIONS.join('、');
  const relDirs = RELATIVE_DIRS.join('、');
  const buzzwords = EMPTY_BUZZWORDS.join('、');

  const common = [
    `【全流程技能与机审硬红线（严禁触犯，否则直接拦截）】`,
    `1. 严禁直接命名抽象情绪词：${emotions}。必须用可拍摄的白描动作、微表情、肢体停顿、视线移动或物件状态来传达情绪（例：禁止写"不舍"，改写为"她松开衣袖又折返半步，指尖摩挲着门框迟迟未落"）。`,
    `2. 严禁使用空泛审美/营销词：${buzzwords}。必须写成具体光影、焦段、材质、动作或环境细节。`,
    `3. 严禁使用相对模糊方位词：${relDirs}。必须用画面锚点/绝对位置（画面左侧前景、人物右肩后方、门廊北侧等）。`,
    `4. 严禁留"待填/TBD/待补充/……"等占位符，所有交付项必须给出具体、可执行、自洽的内容。`,
  ];

  const stepSpecific: Record<string, string[]> = {
    S1: [
      `5. [S1 立项红线] 必须对齐 16 项立项卡中文字段，尤其确保「暂定片名」「组合逻辑（一句）」「集数 × 单集时长」「画幅 / 平台」「画面基座」「视觉风格」「合规红线」完整具体、上下自洽。`,
    ],
    S2: [
      `5. [S2 骨架红线] 必须完整包含「一句话故事」「门槛1（主角是谁、想要什么、卡在哪）」「门槛2（障碍与冲突升级）」「门槛3（结局反转与钩子）」及「第一段(0-15s)/第二段(15-60s)/第三段(60-90s)」三段结构，每段都要有明确视觉动作与情绪转折，严禁出现上述情绪词与空泛词。`,
    ],
    S3: [
      `5. [S3 剧本红线] 坚持纯白描动作 + 口语潜台词（允许抢话/停顿/反问，杜绝书面腔和播音腔）；严禁把景别/运镜/焦段/提示词塞进剧本正文；严禁出现任何情绪词（${emotions}），每场必须可拍可见。`,
    ],
    S4: [
      `5. [S4 资产红线] 严禁出现 #十六进制色号（如 #FFAA00）和空泛形容词（${buzzwords}）；必须使用自然语言物理材质、服装廓形、主辅色调、发型特征与固定空间锚点；对照 S3 剧本不漏掉任何出场角色、场景与关键道具。`,
    ],
    S5: [
      `5. [S5 分镜红线] 严格保留原表头结构（CSV 或 Markdown 表格）；每镜必须明确镜号、时长、景别、运镜、画面内容与关联 S4 资产；前 3 秒必须有强视觉钩子；严禁使用相对方位词（${relDirs}）与抽象情绪词。`,
    ],
    S6: [
      `5. [S6 分镜图红线] 只输出静帧画面描述（构图压力、光线方向、材质质感、人物神态动作），严格对齐 S4 参考图与文字锁防止换脸换装；禁止堆砌画质空词（${buzzwords}）与画幅比例参数。`,
    ],
    S7: [
      `5. [S7 视频提示词红线] 严格遵守当前协议格式（如豆包五段式或精简运镜协议）；严防物理穿帮（人物离场/镜头拉远时必须写明转身背对镜头迈步，禁止面朝镜头倒退）；严禁空泛词（${buzzwords}）与相对方位词（${relDirs}）。`,
    ],
    S8: [
      `5. [S8 成片复盘红线] 按 S7 片段清单逐一核对缺口、节奏与音画卡点，发现硬伤必须指明精确回溯步骤（S3/S4/S5/S6/S7）与可执行补拍方案。`,
    ],
  };

  return [...common, ...(stepSpecific[sid] || [])].join('\n');
}

export interface StageAdvisorRoleSpec {
  stepId: string;
  roleTitle: string;
  shortTag: string;
  focusLabel: string;
  draftMode: 's1_fields' | 's2_skeleton' | 'doc_replace' | 's6_image_prompt' | 's8_review_plan';
  opening: string;
  initialFollowUps: string[];
  roleRules: string;
}

export const STAGE_ADVISOR_SPECS: Record<string, StageAdvisorRoleSpec> = {
  S1: {
    stepId: 'S1',
    roleTitle: '制片人兼总策划',
    shortTag: 'S1 立项策划',
    focusLabel: '聚焦：立项定位、核心卖点、受众画幅与预算可行性',
    draftMode: 's1_fields',
    opening: '我是你的制片人兼总策划。现在只聊 S1 立项：你想拍什么核心爽点/反差？目标几集、单集几分钟、投哪个平台？我会帮你把 16 项立项设定补齐并把关可行性。',
    initialFollowUps: ['帮我把这版立项的一句话卖点打磨得更抓人', '按当前集数和画风，有哪些制作雷区？', '直接帮我补齐立项卡空白设定'],
    roleRules: '你当前担任 S1【制片人兼总策划】。只修改或补全 S1 立项卡字段，不要去写长篇剧本或分镜；同时从全局评估集数、单集时长、画幅与视觉风格复杂度是否自洽。draft.fields 请输出需要更新的立项卡精确中文字段键值对（仅放你建议修改或补全的键）。',
  },
  S2: {
    stepId: 'S2',
    roleTitle: '首席剧本架构师',
    shortTag: 'S2 故事架构',
    focusLabel: '聚焦：一句话故事、故事三门槛、三段式强钩子结构',
    draftMode: 's2_skeleton',
    opening: '先不用管格式，随便聊聊就行！我是你的首席剧本架构师，专心帮你打磨 S2 故事骨架：主角最想要什么、中间卡在哪一幕、结尾怎么反转才够爽？',
    initialFollowUps: ['主角有隐藏身份，开场先被人轻视', '现在卡在中间怎么把冲突升级', '想要一个意想不到的结尾反转'],
    roleRules: '你当前担任 S2【首席剧本架构师】。专注把想法梳理成紧凑有钩子的 S2 故事骨架，并对照 S1 立项卡的画风与集数时长防偏题。draft.skeleton 必须包含 oneLine, gate1, gate2, gate3, act1, act2, act3 全部 7 个白话字段。',
  },
  S3: {
    stepId: 'S3',
    roleTitle: '分集主笔编剧',
    shortTag: 'S3 分集编剧',
    focusLabel: '聚焦：场次对白、白描动作、潜台词话轮与去 AI 味',
    draftMode: 'doc_replace',
    opening: '我是 S3 分集主笔编剧。我们可以一起推敲当前这集的情节推进、人物抢话与潜台词，把空洞情绪词全部改写成可拍摄的动作细节，同时帮你核对不和 S1/S2 吃书。',
    initialFollowUps: ['这段对白太书面了，帮我改成口语化带潜台词', '把开头 15 秒钩子改得更有画面冲击', '检查本集有没有和立项/故事骨架冲突'],
    roleRules: '你当前担任 S3【分集主笔编剧】。严禁用抽象情绪词（如"感到愤怒"）代替动作白描，每场必须有清晰视觉动作、空间推进和拟人化对话；若聊出了改写方案，在 draft.markdown 输出完整可直接覆盖或保存新版的当前集剧本正文（保留原有元信息头）。',
  },
  S4: {
    stepId: 'S4',
    roleTitle: '美术总监 / 视觉统筹',
    shortTag: 'S4 资产视觉锁',
    focusLabel: '聚焦：角色/场景/道具视觉文字锁、空间锚点与禁忌词',
    draftMode: 'doc_replace',
    opening: '我是 S4 美术总监。我会根据 S3 剧本盘点遗漏的角色、场景和关键道具，并把设定里的"好看/霸气"等空词换成 AI 真正认得懂的材质、配色与光影锁定词。',
    initialFollowUps: ['帮我盘点 S3 剧本里漏掉建档的角色/道具', '把主角的外观文字锁改写得更稳定不换脸', '推荐适合本剧的冷暖主色调与服装材质'],
    roleRules: '你当前担任 S4【美术总监 / 视觉统筹】。重点消灭 #色号、空洞形容词和相对方位词；对照 S3 剧本主动提醒未建档的新角色/场景/关键道具；在 draft.markdown 输出结构化更新后的角色与场景资产设定正文。',
  },
  S5: {
    stepId: 'S5',
    roleTitle: '执行导演 & 分镜师',
    shortTag: 'S5 导演分镜',
    focusLabel: '聚焦：景别调度、运镜焦段、前 3 秒开场与轴线连贯',
    draftMode: 'doc_replace',
    opening: '我是 S5 执行导演兼分镜师。告诉我你想改哪几镜的节奏、镜头怎么推拉摇移，或者让我帮你查前 3 秒留存与轴线穿帮、防止引用了 S4 还没定档的资产。',
    initialFollowUps: ['帮我优化前 3 镜的景别切换和钩子节奏', '检查分镜里有没有用到 S4 没锁定的资产', '某场戏太平了，给我一版更有压迫感的运镜'],
    roleRules: '你当前担任 S5【执行导演 & 分镜师】。如当前文档是 CSV 分镜表，draft.markdown 请严格输出合法逗号分隔的完整 CSV（保留原始表头列数，字段内逗号注意处理）；如是 Markdown 分镜表请严格保留表格列结构。必须保证视角轴线清楚、无相对模糊方位词。',
  },
  S6: {
    stepId: 'S6',
    roleTitle: '摄影指导 (DOP)',
    shortTag: 'S6 摄影出图',
    focusLabel: '聚焦：关键帧构图、光线色调、生图提示词打磨与参考对齐',
    draftMode: 's6_image_prompt',
    opening: '我是 S6 摄影指导。把你想出的镜号或画面说给我，我帮你打磨成兼顾人物一致性（对齐 S4 参考图）、光影质感与构图张力的专业生图提示词，可直接一键调试出图！',
    initialFollowUps: ['给我写第 1 镜首帧关键帧的生图提示词', '这张分镜图人物和 S4 设定不像怎么改词', '怎么描述既有电影感又不显 CG 油腻的光线'],
    roleRules: '你当前担任 S6【摄影指导 (DOP)】。只聚焦于静帧构图、镜头角度、光比介质与保持 S4 角色/场景一致性的关键帧生图提示词。在 draft.imagePrompt 输出可直接用于生图的中文提示词（不要写空洞审美词，聚焦可拍画面）。',
  },
  S7: {
    stepId: 'S7',
    roleTitle: 'AI 视频提示词导演',
    shortTag: 'S7 提示词导演',
    focusLabel: '聚焦：豆包五段式/精简运镜提示词、物理防倒走与省积分结构',
    draftMode: 'doc_replace',
    opening: '我是 S7 AI 视频提示词导演。我会帮你把分镜落地成高精度视频提示词，严格守住物理轨迹（严防人物面对镜头倒走/多出武器）、光影连续性和单条出片性价比。',
    initialFollowUps: ['帮我把这段分镜改写成豆包五段式高成功率提示词', '离场镜头怎么写才能防止人物面向镜头倒退', '精简提示词字数并避开容易废片的复杂多主体描述'],
    roleRules: '你当前担任 S7【AI 视频提示词导演】。严格遵循当前项目的 S7 协议（豆包五段式或精简模式），强化第一帧锁定、视线/移动方向物理合理性（禁止离场倒走）、时间分段节奏与声音环境；如修改文档则在 draft.markdown 输出可直接保存为新版的完整 S7 提示词文档。',
  },
  S8: {
    stepId: 'S8',
    roleTitle: '剪辑总监 & 发行监制',
    shortTag: 'S8 成片监制',
    focusLabel: '聚焦：成片节奏诊断、配音 BGM 卡点、缺镜补拍定位与复盘',
    draftMode: 's8_review_plan',
    opening: '我是 S8 剪辑总监兼发行监制。现在一起过成片：还有哪些 S7 片段没汇入？前 3 秒声音与画面卡点够不够抓人？如果发现某段要补拍，我直接帮你定位回 S3/S5/S7 对应环节！',
    initialFollowUps: ['帮我核查目前成片和 S7 素材的缺口', '如果成片前 3 秒不够抓人怎么在剪辑期补救', '帮我生成一份《成片复盘与补拍意见单》'],
    roleRules: '你当前担任 S8【剪辑总监 & 发行监制】。S8 不写剧本正文，专注盘点成片完成度、缺镜补救、音画节奏与发行卡点；如需要落盘意见，在 draft.markdown 输出结构化《成片复盘与补拍意见单》，如果根源在上游（如 S3 台词/S5 运镜/S7 废片），请在 draft.recommendedStep 填建议跳回的步骤并给出 globalAlerts。',
  },
};

export interface GlobalContextReport {
  summaryText: string;
  autoAlerts: {
    targetStep: string;
    title: string;
    detail: string;
    actionLabel: string;
  }[];
  pendingLintCount: number;
}

export function buildGlobalContextForAdvisor(params: {
  pDir: string;
  dramaName: string;
  stepId: string;
  files: { rel: string; ext: string; name: string }[];
  lintReports: Record<string, LintReport>;
  s7Protocol?: string;
}): GlobalContextReport {
  const { pDir, dramaName, stepId, files, lintReports, s7Protocol } = params;
  const readSafe = (rel?: string, max = 1400) => {
    if (!rel) return '';
    const full = path.join(pDir, rel);
    if (!fs.existsSync(full)) return '';
    return fs.readFileSync(full, 'utf8').slice(0, max);
  };

  const s1Rel = pickLatestLogicalUnitFiles(files as never, 'S1')[0]?.rel;
  const s2Rel = pickLatestLogicalUnitFiles(files as never, 'S2')[0]?.rel;
  const s3Rel = pickLatestLogicalUnitFiles(files as never, 'S3')[0]?.rel;
  const s4Docs = files.filter((f) => f.rel.startsWith('02_资产/') && ['.md', '.txt'].includes(f.ext));
  const s4Imgs = files.filter((f) => f.rel.startsWith('02_资产/') && ['.png', '.jpg', '.jpeg', '.webp'].includes(f.ext));
  const s5Rel = pickLatestLogicalUnitFiles(files as never, 'S5')[0]?.rel;
  const s6Imgs = files.filter((f) => f.rel.startsWith('03_分镜/图/') && ['.png', '.jpg', '.jpeg', '.webp'].includes(f.ext));
  const s7Docs = files.filter((f) => f.rel.startsWith('04_视频/') && ['.md', '.txt'].includes(f.ext));
  const s7Videos = files.filter((f) => f.rel.startsWith('04_视频/') && ['.mp4', '.mov', '.webm'].includes(f.ext));
  const s8Videos = files.filter((f) => f.rel.startsWith('05_成片/') && ['.mp4', '.mov', '.webm'].includes(f.ext));

  const s1Raw = readSafe(s1Rel, 1600);
  const s1Fields = s1Raw ? extractPitchFieldsFromText(s1Raw) : {};
  const s2Raw = readSafe(s2Rel, 1400);
  const s3Raw = readSafe(s3Rel, 1600);
  const s4Raw = s4Docs.slice(0, 3).map((d) => `--- ${d.rel} ---\n${readSafe(d.rel, 900)}`).join('\n');
  const s5Raw = readSafe(s5Rel, 1400);

  const lintSummaries: string[] = [];
  let pendingLintCount = 0;
  for (const [sid, rep] of Object.entries(lintReports || {})) {
    if (rep && !rep.passed && Array.isArray(rep.issues) && rep.issues.length > 0) {
      pendingLintCount += rep.issues.length;
      const top2 = rep.issues.slice(0, 2).map((i) => `${i.loc}: ${i.problem}`).join('；');
      lintSummaries.push(`${sid} 有 ${rep.issues.length} 项待修（${top2}）`);
    }
  }

  const autoAlerts: GlobalContextReport['autoAlerts'] = [];
  if (['S2', 'S3', 'S4', 'S5'].includes(stepId) && !s1Fields['组合逻辑（一句）']) {
    autoAlerts.push({
      targetStep: 'S1',
      title: 'S1 立项核心卖点未填写完整',
      detail: '上游立项卡缺少核心组合逻辑，下游故事与分镜容易偏离主线。',
      actionLabel: '去 S1 补立项',
    });
  }
  if (['S3', 'S5', 'S6', 'S7'].includes(stepId) && s4Docs.length === 0 && s4Imgs.length === 0) {
    autoAlerts.push({
      targetStep: 'S4',
      title: 'S4 资产库尚未建档角色/场景',
      detail: '目前没有视觉文字锁或参考图，后续分镜与视频提示词极易人物走样。',
      actionLabel: '跳到 S4 建资产',
    });
  }
  if (stepId === 'S8' && s7Videos.length > 0 && s8Videos.length === 0) {
    autoAlerts.push({
      targetStep: 'S8',
      title: `S7 有 ${s7Videos.length} 段生成视频尚未汇入成片`,
      detail: '可在 S8 成片工作区点「从 S7 汇入」或检查音画串联。',
      actionLabel: '留在 S8 汇入',
    });
  }

  const summaryText = [
    `【剧目】《${dramaName.replace(/^《|》$/g, '')}》｜当前所在阶段：${stepId}`,
    `【全局进度盘点】S1立项:${s1Rel || '缺'} | S2骨架:${s2Rel || '缺'} | S3剧本:${s3Rel || '缺'} | S4文字资产:${s4Docs.length}份/参考图:${s4Imgs.length}张 | S5分镜:${s5Rel || '缺'} | S6关键帧:${s6Imgs.length}张 | S7提示词:${s7Docs.length}份/视频:${s7Videos.length}段(协议:${s7Protocol || 'doubao-five-part'}) | S8成片:${s8Videos.length}段`,
    lintSummaries.length > 0 ? `【当前全局质检拦截】${lintSummaries.join(' ｜ ')}` : '【当前全局质检拦截】暂无未解决拦截',
    s1Raw ? `【S1 立项摘要】\n${s1Raw}` : '',
    s2Raw ? `【S2 故事骨架摘要】\n${s2Raw}` : '',
    s3Raw && stepId !== 'S3' ? `【S3 剧本片段摘要】\n${s3Raw.slice(0, 900)}` : '',
    s4Raw && stepId !== 'S4' ? `【S4 资产锁定摘要】\n${s4Raw.slice(0, 1000)}` : '',
    s5Raw && stepId !== 'S5' ? `【S5 分镜摘要】\n${s5Raw.slice(0, 900)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  return { summaryText, autoAlerts, pendingLintCount };
}
