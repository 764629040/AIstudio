import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { GoogleGenAI } from '@google/genai';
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

function isTransientGeminiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /\b(503|429|500)\b|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|overloaded|try again later/i.test(msg);
}

async function generateGeminiContentWithResilience(params: {
  geminiKey: string;
  primaryModel: string;
  contents: unknown;
  config: Record<string, unknown>;
}): Promise<{ text: string; usedModel: string }> {
  const ai = new GoogleGenAI({
    apiKey: params.geminiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  const candidates = Array.from(
    new Set([params.primaryModel, 'gemini-3.1-flash-lite', 'gemini-4-neon'].filter(Boolean)),
  );
  let lastErr: unknown;
  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const resp = await ai.models.generateContent({
          model,
          contents: params.contents as never,
          config: params.config as never,
        });
        const raw = (resp.text || '').trim();
        if (!raw) throw new Error(`Gemini 模型 (${model}) 返回空响应`);
        return { text: raw, usedModel: model };
      } catch (err) {
        lastErr = err;
        if (!isTransientGeminiError(err)) {
          throw err;
        }
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 1800));
        }
      }
    }
  }
  if (isTransientGeminiError(lastErr)) {
    throw new Error('多模态 AI 模型当前高峰拥堵（503），视频已成功下载，请稍候几秒点击重试即可完成分析');
  }
  throw lastErr instanceof Error ? lastErr : new Error('Gemini 模型暂时繁忙，请稍后重试');
}

export async function callStudioTextAI(params: {
  activeRoot: string;
  systemInstruction: string;
  prompt: string;
  jsonMode?: boolean;
  geminiSchema?: Record<string, unknown>;
}): Promise<{ text: string; engine: string }> {
  const cfg = loadAiChannelConfig(params.activeRoot);
  const geminiKey = (cfg.provider === 'gemini' && cfg.apiKey) || process.env.GEMINI_API_KEY?.trim() || '';

  // 1) 启用了 OpenAI 兼容调试通道
  if (cfg.enabled && cfg.provider === 'openai-compatible' && cfg.baseUrl) {
    try {
      const endpoint = buildGatewayEndpoint(cfg.baseUrl, '/v1/chat/completions');
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
      const sysText = params.jsonMode
        ? `${params.systemInstruction}\n\n严格输出纯 JSON 对象，不要包含 markdown 代码围栏或前后说明。`
        : params.systemInstruction;

      const payload = JSON.stringify({
        model: cfg.textModel || DEFAULT_LOCAL_DEBUG_CHANNEL.textModel,
        stream: false,
        messages: [
          { role: 'system', content: sysText },
          { role: 'user', content: params.prompt },
        ],
      });
      const res = await directHttpRequest(endpoint, {
        method: 'POST',
        headers,
        body: payload,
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
      const parsed = JSON.parse(bodyStr) as {
        choices?: { message?: { content?: string } }[];
      };
      const text = parsed.choices?.[0]?.message?.content?.trim() || '';
      if (!text) throw new Error('调试网关返回空响应');
      return {
        text: params.jsonMode ? cleanModelJsonOutput(text) : text,
        engine: `${cfg.label} (${cfg.textModel})`,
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
  const { text: raw, usedModel } = await generateGeminiContentWithResilience({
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
        timeoutMs: 210000,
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
}

/**
 * 独立音频转写与时间戳校验：优先使用 Gemini 专用转写模型（gemini-3.5-transcribe），
 * 明确区分人物对白（dialogue）、旁白（narration）、背景音乐（bgm）与环境音（ambient_sfx）。
 * 严禁编造未听到的台词。
 */
export async function callStudioAudioTranscribeAI(params: {
  activeRoot: string;
  audioBase64: string;
  mimeType: string;
  durationSec: number;
}): Promise<StudioAudioTranscriptResult> {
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
}): Promise<{ buffers: Buffer[]; mimeType: string; engine: string }> {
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

  // 1) 优先尝试已启用的 OpenAI 兼容生图网关
  if (cfg.enabled && cfg.provider === 'openai-compatible' && cfg.baseUrl) {
    try {
      const endpoint = buildGatewayEndpoint(cfg.baseUrl, '/v1/images/generations');
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

      const body: Record<string, unknown> = {
        model: cfg.imageModel || DEFAULT_LOCAL_DEBUG_CHANNEL.imageModel,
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
      return {
        buffers,
        mimeType: 'image/png',
        engine: `${cfg.label} (${cfg.imageModel})`,
      };
    } catch (gatewayErr) {
      if (!geminiKey || !isLocalGatewayUnreachableError(gatewayErr, cfg.baseUrl)) {
        throw gatewayErr;
      }
    }
  }

  // 2) 当本地调试网关未启动或已选择 Gemini 通道时，调用真实 Gemini 图像生成通道（绝不伪造结果）
  if (!geminiKey) {
    throw new Error('未检测到可用的真实生图通道：本地网关未运行且未配置 GEMINI_API_KEY。');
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
    const rawMsg = e instanceof Error ? e.message : String(e);
    if (/429|RESOURCE_EXHAUSTED|quota/i.test(rawMsg)) {
      throw new Error(
        `真实生图通道受限（Gemini ${imageModel} 返回 429 RESOURCE_EXHAUSTED：当前免费配额 limit=0，需开通计费配额或启动本地生图网关 127.0.0.1:18765）`,
      );
    }
    throw e;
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
    throw new Error(`Gemini 图像模型 (${imageModel}) 未返回有效图片数据`);
  }

  return {
    buffers,
    mimeType,
    engine: `Gemini (${imageModel})`,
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
