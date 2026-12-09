import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const requireFromHere = createRequire(import.meta.url);

export type ReverseParseJobStatus =
  | 'resolving'
  | 'metadata_ready'
  | 'awaiting_browser_auth'
  | 'fetching_media'
  | 'media_ready'
  | 'analyzing'
  | 'completed'
  | 'blocked'
  | 'failed';

export type ReverseAcquisitionStage =
  | 'none'
  | 'metadata_only'
  | 'cover_only'
  | 'real_video'
  | 'multimodal_analyzed';

export type ReverseAcquisitionChannel =
  | 'public_http'
  | 'public_browser_render'
  | 'authorized_browser_session'
  | 'local_upload';

export interface ReverseParseTraceStep {
  step: string;
  status: 'info' | 'ok' | 'warn' | 'error';
  detail: string;
  ts: string;
}

export interface ReverseResolvedMetadata {
  awemeId?: string;
  title?: string;
  author?: string;
  coverUrl?: string;
  durationSec?: number;
  stats?: {
    digg?: number;
    comment?: number;
    share?: number;
    collect?: number;
  };
  finalUrl?: string;
}

export interface BrowserAuthStatusInfo {
  publicBrowserEngineAvailable: boolean;
  publicBrowserPath?: string;
  authorizedUserBrowserConnected: boolean;
  cdpEndpoint: string;
  browserVersion?: string;
  openDouyinTabsCount: number;
  environmentType: 'cloud_preview' | 'local_desktop';
  complianceNote: string;
  statusMessage: string;
}

export type ReverseLinkFailureCategory =
  | 'not_found'
  | 'auth_required'
  | 'platform_restricted'
  | 'network_error'
  | 'media_ready';

export interface DouyinBrowserResolveResult {
  outcome: 'media_urls_found' | 'awaiting_browser_auth' | 'blocked' | 'failed';
  failureCategory: ReverseLinkFailureCategory;
  channel: ReverseAcquisitionChannel;
  acquisitionStage: ReverseAcquisitionStage;
  finalUrl: string;
  metadata: ReverseResolvedMetadata;
  mediaUrls: string[];
  reason?: string;
  guidance?: string;
  authReason?: 'captcha' | 'login_required' | 'permission_check';
  trace: ReverseParseTraceStep[];
}

export function isNetworkErrorLike(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /ENOTFOUND|ETIMEDOUT|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|EAI_AGAIN|socket hang up|net::ERR_|Timeout|超时|无法解析域名|fetch failed/i.test(
    msg,
  );
}

export interface BrowserAuthConfig {
  cdpEndpoint: string;
  updatedAt?: string;
}

const DEFAULT_CDP_ENDPOINT = process.env.DOUYIN_AUTHORIZED_CDP_URL?.trim() || 'http://127.0.0.1:9222';

function isPrivateOrBlockedIp(ip: string): boolean {
  const clean = ip.replace(/^::ffff:/i, '');
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(clean)) {
    const low = clean.toLowerCase();
    return low === '::1' || low === '::' || low.startsWith('fc') || low.startsWith('fd') || low.startsWith('fe80');
  }
  return true;
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('链接格式无效，请粘贴完整的 http/https 链接');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http 或 https 公开网页/媒体链接');
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('不支持访问本地或内网地址');
  }
  if (net.isIP(host)) {
    if (isPrivateOrBlockedIp(host)) {
      throw new Error('不支持访问私网或受限 IP 地址');
    }
    return parsed;
  }
  const records = await dns.promises.lookup(host, { all: true }).catch(() => []);
  if (records.length === 0) {
    throw new Error(`无法解析域名：${host}`);
  }
  if (records.some((r) => isPrivateOrBlockedIp(r.address))) {
    throw new Error('该链接解析到受限网络地址，已拒绝请求');
  }
  return parsed;
}

/**
 * 严格限定授权浏览器 CDP 仅允许本机回环地址（127.0.0.1 / localhost），防止 SSRF。
 */
export function assertLoopbackCdpEndpoint(rawEndpoint: string): string {
  const trimmed = String(rawEndpoint || '').trim().replace(/\/+$/, '');
  if (!trimmed) return 'http://127.0.0.1:9222';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('浏览器调试地址格式无效，请使用如 http://127.0.0.1:9222');
  }
  if (parsed.protocol !== 'http:') {
    throw new Error('授权浏览器本机调试地址仅支持 http://127.0.0.1:<端口>');
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error('安全策略限制：仅允许连接本机（127.0.0.1 / localhost）授权浏览器会话，禁止连接远程地址');
  }
  const port = Number(parsed.port || 9222);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('端口号无效（需为 1024–65535）');
  }
  return `http://127.0.0.1:${port}`;
}

export function isDouyinPlaceholderTitle(raw?: string): boolean {
  const text = String(raw || '').trim();
  if (!text) return true;
  return /^(在?抖音[\s\-·]*记录美好生活\d*|抖音|抖音短视频|验证码|安全验证|登录|TikTok|Douyin)$/i.test(text);
}

export function cleanDouyinTitle(raw?: string): string | undefined {
  const cleaned = String(raw || '')
    .replace(/\s*[-|｜]\s*抖音.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || isDouyinPlaceholderTitle(cleaned)) return undefined;
  return cleaned;
}

function browserAuthConfigPath(activeRoot: string): string {
  return path.join(activeRoot, '.director_reverse_lab', '.browser_auth_config.json');
}

export function loadBrowserAuthConfig(activeRoot: string): BrowserAuthConfig {
  const file = browserAuthConfigPath(activeRoot);
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<BrowserAuthConfig>;
      if (parsed.cdpEndpoint) {
        return {
          cdpEndpoint: assertLoopbackCdpEndpoint(parsed.cdpEndpoint),
          updatedAt: parsed.updatedAt,
        };
      }
    } catch {
      // fallback default
    }
  }
  return { cdpEndpoint: DEFAULT_CDP_ENDPOINT };
}

export function saveBrowserAuthConfig(activeRoot: string, cdpEndpoint: string): BrowserAuthConfig {
  const safeEndpoint = assertLoopbackCdpEndpoint(cdpEndpoint);
  const next: BrowserAuthConfig = {
    cdpEndpoint: safeEndpoint,
    updatedAt: new Date().toISOString(),
  };
  const file = browserAuthConfigPath(activeRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

type PlaywrightLike = {
  chromium: {
    executablePath(): string;
    launch(opts?: Record<string, unknown>): Promise<{
      newContext(opts?: Record<string, unknown>): Promise<any>;
      close(): Promise<void>;
    }>;
    connectOverCDP(endpoint: string, opts?: Record<string, unknown>): Promise<{
      contexts(): any[];
      close(): Promise<void>;
    }>;
  };
};

let cachedPlaywright: PlaywrightLike | null | undefined;

export function loadPlaywrightCore(): PlaywrightLike | null {
  if (cachedPlaywright !== undefined) return cachedPlaywright;
  const candidates = [
    process.env.PLAYWRIGHT_CORE_PATH?.trim(),
    'playwright-core',
    'playwright',
    '/usr/local/share/bun-global/node_modules/playwright-core',
    '/usr/local/lib/node_modules/playwright-core',
  ].filter(Boolean) as string[];

  for (const modPath of candidates) {
    try {
      const mod = requireFromHere(modPath) as PlaywrightLike;
      if (typeof mod?.chromium?.launch === 'function') {
        cachedPlaywright = mod;
        return mod;
      }
    } catch {
      // try next candidate
    }
  }
  cachedPlaywright = null;
  return null;
}

function loopbackHttpGetJson(urlStr: string, timeoutMs = 1500): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || 80,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
            reject(new Error(`HTTP ${res.statusCode}`));
            return;
          }
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

/**
 * 检测当前服务器环境的真实浏览器能力：
 * 1) 服务器内置公开页面渲染浏览器（用于执行公开网页 JS、不登录不窃取 Cookie）
 * 2) 用户本机已授权的浏览器会话（仅在用户本机启动并显式开放 127.0.0.1 CDP 端口时连接）
 */
export async function getBrowserAuthStatus(activeRoot: string): Promise<BrowserAuthStatusInfo> {
  const cfg = loadBrowserAuthConfig(activeRoot);
  const pw = loadPlaywrightCore();
  let publicBrowserPath: string | undefined;
  let publicBrowserEngineAvailable = false;
  if (pw) {
    try {
      const exe = pw.chromium.executablePath();
      if (exe && fs.existsSync(exe)) {
        publicBrowserPath = exe;
        publicBrowserEngineAvailable = true;
      } else {
        const browsersRoot = process.env.PLAYWRIGHT_BROWSERS_PATH || '/ms-playwright';
        const fallbackCandidates = [
          path.join(browsersRoot, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
        ];
        if (fs.existsSync(browsersRoot)) {
          for (const entry of fs.readdirSync(browsersRoot)) {
            if (entry.startsWith('chromium_headless_shell-')) {
              fallbackCandidates.push(
                path.join(browsersRoot, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
              );
            } else if (entry.startsWith('chromium-')) {
              fallbackCandidates.push(path.join(browsersRoot, entry, 'chrome-linux64', 'chrome'));
            }
          }
        }
        const found = fallbackCandidates.find((p) => fs.existsSync(p));
        if (found) {
          publicBrowserPath = found;
          publicBrowserEngineAvailable = true;
        }
      }
    } catch {
      publicBrowserEngineAvailable = false;
    }
  }

  let authorizedUserBrowserConnected = false;
  let browserVersion: string | undefined;
  let openDouyinTabsCount = 0;

  try {
    const versionInfo = (await loopbackHttpGetJson(`${cfg.cdpEndpoint}/json/version`, 1200)) as {
      Browser?: string;
    };
    authorizedUserBrowserConnected = true;
    browserVersion = versionInfo?.Browser || 'Chromium (Authorized CDP)';
    try {
      const targets = (await loopbackHttpGetJson(`${cfg.cdpEndpoint}/json/list`, 1200)) as {
        type?: string;
        url?: string;
      }[];
      if (Array.isArray(targets)) {
        openDouyinTabsCount = targets.filter(
          (t) => t.type === 'page' && /douyin\.com|iesdouyin\.com/i.test(String(t.url || '')),
        ).length;
      }
    } catch {
      // optional tab count
    }
  } catch {
    authorizedUserBrowserConnected = false;
  }

  const isCloudContainer = Boolean(
    process.env.K_SERVICE ||
      process.env.CLOUD_RUN_JOB ||
      (fs.existsSync('/.dockerenv') && !authorizedUserBrowserConnected),
  );
  const environmentType: 'cloud_preview' | 'local_desktop' = isCloudContainer ? 'cloud_preview' : 'local_desktop';

  const statusMessage = authorizedUserBrowserConnected
    ? `已连接你的本机授权浏览器（${browserVersion || 'Chrome'}），检测到 ${openDouyinTabsCount} 个抖音标签页；遇到需登录/验证的作品时可在你的浏览器中正常验证后继续。`
    : publicBrowserEngineAvailable
      ? isCloudContainer
        ? '服务器内置公开浏览器引擎已就绪（可直接解析公开抖音作品）。当前运行在云端预览环境，无法直连你本机电脑浏览器；若某作品强制要求登录/验证码，可先保存本地 MP4 上传继续。'
        : '服务器内置公开浏览器引擎已就绪（可直接解析公开抖音作品）。如需处理仅登录可见或触发验证的作品，可在本机连接你的授权浏览器会话。'
      : '未检测到可用浏览器引擎，仅支持公开直链与本地 MP4 上传。';

  return {
    publicBrowserEngineAvailable,
    publicBrowserPath,
    authorizedUserBrowserConnected,
    cdpEndpoint: cfg.cdpEndpoint,
    browserVersion,
    openDouyinTabsCount,
    environmentType,
    complianceNote:
      '安全与合规边界：绝不读取或复制浏览器 Cookie、绝不伪造登录身份、绝不绕过验证码或付费墙；遇到平台验证时只暂停并由你在浏览器中正常完成。',
    statusMessage,
  };
}

function normalizeCandidateMediaUrls(rawUrls: string[]): string[] {
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const raw of rawUrls) {
    const u = String(raw || '').trim();
    if (!u || !/^https?:\/\//i.test(u)) continue;
    if (u.includes('uuu_265.mp4') || u.startsWith('blob:')) continue;
    if (seen.has(u)) continue;
    seen.add(u);
    valid.push(u);
  }
  // 优先直接视频 CDN（zjcdn / douyinvod / bytecdn），其次 /aweme/v1/play
  return valid.sort((a, b) => {
    const score = (x: string) =>
      /zjcdn\.com|douyinvod\.com|bytecdn|toutiaovod/i.test(x) ? 0 : /\/aweme\/v1\/play/i.test(x) ? 1 : 2;
    return score(a) - score(b);
  });
}

async function extractFromDouyinPage(
  page: any,
  targetUrl: string,
  expectedAwemeId: string | undefined,
  channel: ReverseAcquisitionChannel,
  trace: ReverseParseTraceStep[],
): Promise<DouyinBrowserResolveResult> {
  const pushTrace = (step: string, status: ReverseParseTraceStep['status'], detail: string) => {
    trace.push({ step, status, detail, ts: new Date().toISOString() });
  };

  const captured: {
    detailMeta: ReverseResolvedMetadata | null;
    detailPlayUrls: string[];
    detailReceived: boolean;
    detailHttpStatus?: number;
    detailNull: boolean;
    detailStatusCode?: number;
    detailStatusMsg?: string;
    detailFilterReason?: string;
    isImageNote?: boolean;
  } = {
    detailMeta: null,
    detailPlayUrls: [],
    detailReceived: false,
    detailNull: false,
  };

  const onResponse = async (res: any) => {
    try {
      const u = String(res.url() || '');
      if (u.includes('/aweme/v1/web/aweme/detail')) {
        captured.detailReceived = true;
        captured.detailHttpStatus = typeof res.status === 'function' ? Number(res.status()) : undefined;
        const j = (await res.json().catch(() => null)) as Record<string, any> | null;
        if (!j) return;
        if (typeof j.status_code === 'number') captured.detailStatusCode = j.status_code;
        if (typeof j.status_msg === 'string' && j.status_msg) captured.detailStatusMsg = j.status_msg;
        const fd = j.filter_detail;
        if (fd && typeof fd === 'object') {
          const reasonParts = [fd.notice, fd.detail_msg, fd.filter_reason].filter(Boolean);
          if (reasonParts.length > 0) captured.detailFilterReason = reasonParts.join(' / ');
        }
        const d = j.aweme_detail;
        if (!d) {
          captured.detailNull = true;
        } else {
          captured.detailNull = false;
          const playList: string[] = [
            ...(Array.isArray(d.video?.play_addr?.url_list) ? d.video.play_addr.url_list : []),
            ...(Array.isArray(d.video?.play_addr_h264?.url_list) ? d.video.play_addr_h264.url_list : []),
            ...(Array.isArray(d.video?.download_addr?.url_list) ? d.video.download_addr.url_list : []),
          ];
          if (playList.length === 0 && (d.aweme_type === 68 || (Array.isArray(d.images) && d.images.length > 0))) {
            captured.isImageNote = true;
          }
          captured.detailPlayUrls = normalizeCandidateMediaUrls([...captured.detailPlayUrls, ...playList]);
          captured.detailMeta = {
            awemeId: String(d.aweme_id || expectedAwemeId || ''),
            title: cleanDouyinTitle(d.desc) || d.desc || undefined,
            author: d.author?.nickname || undefined,
            coverUrl: d.video?.cover?.url_list?.[0] || d.video?.origin_cover?.url_list?.[0] || undefined,
            durationSec: typeof d.duration === 'number' && d.duration > 0 ? Number((d.duration / 1000).toFixed(2)) : undefined,
            stats: d.statistics
              ? {
                  digg: Number(d.statistics.digg_count || 0),
                  comment: Number(d.statistics.comment_count || 0),
                  share: Number(d.statistics.share_count || 0),
                  collect: Number(d.statistics.collect_count || 0),
                }
              : undefined,
          };
        }
      } else {
        const headers = typeof res.headers === 'function' ? res.headers() : {};
        const ct = String(headers?.['content-type'] || '').toLowerCase();
        const cl = Number(headers?.['content-length'] || 0);
        if (
          (ct.includes('video/mp4') || /douyinvod\.com|zjcdn\.com/i.test(u)) &&
          !u.includes('uuu_265.mp4') &&
          (cl === 0 || cl > 250_000) &&
          res.status() >= 200 &&
          res.status() < 300
        ) {
          captured.detailPlayUrls = normalizeCandidateMediaUrls([...captured.detailPlayUrls, u]);
        }
      }
    } catch {
      // ignore non-json responses
    }
  };

  page.on('response', onResponse);

  try {
    pushTrace(
      'open_browser_page',
      'info',
      channel === 'authorized_browser_session'
        ? `正在通过你授权的浏览器打开作品页：${targetUrl}`
        : `正在通过公开页面浏览器引擎加载作品页：${targetUrl}`,
    );

    const navResponse = await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
    const navHttpStatus = navResponse ? Number(navResponse.status()) : 200;

    // 等待视频元素或详情接口或明确状态提示（不存在/私密/可见人机验证弹窗）出现
    await page
      .waitForFunction(
        () => {
          const text = (document.body?.innerText || '').slice(0, 1800);
          if (
            /请完成下列验证|拖动滑块|安全验证|旋转图片|视频不见了|该作品已删除|作品不存在|该视频不存在|作品已设为私密|仅好友可见|暂无权限查看/i.test(
              text,
            )
          ) {
            return true;
          }
          const visibleCaptchaEl = Array.from(
            document.querySelectorAll('#captcha_container, .captcha_verify_container'),
          ).some((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 120 && r.height > 120;
          });
          if (visibleCaptchaEl) return true;
          const vids = Array.from(document.querySelectorAll('video'));
          return vids.some((v) => {
            const srcs = [v.currentSrc, v.src, ...Array.from(v.querySelectorAll('source')).map((s) => s.src)];
            return srcs.some((s) => s && /^https?:/.test(s) && !s.includes('uuu_265.mp4') && !s.startsWith('blob:'));
          });
        },
        { timeout: 20000 },
      )
      .catch(() => {});

    // 稍等 1.5s 让 /aweme/detail 与 DOM 标题/作者稳定
    await new Promise((r) => setTimeout(r, 1500));

    const domInfo = (await page.evaluate(() => {
      const vids = Array.from(document.querySelectorAll('video'));
      const srcs = vids.flatMap((v) => [
        v.currentSrc,
        v.src,
        ...Array.from(v.querySelectorAll('source')).map((s) => s.src),
      ]);
      const bodyText = (document.body?.innerText || '').slice(0, 2400);
      const visibleCaptchaBox = Array.from(
        document.querySelectorAll('#captcha_container, .captcha_verify_container'),
      ).some((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 120 && r.height > 120;
      });
      const visibleVerifyIframe = Array.from(document.querySelectorAll('iframe')).some((f) => {
        const s = String((f as HTMLIFrameElement).src || '');
        if (!/verify/i.test(s) || /nocaptcha/i.test(s)) return false;
        const r = f.getBoundingClientRect();
        return r.width > 120 && r.height > 120;
      });
      const hasCaptcha =
        /请完成下列验证|拖动滑块|安全验证|旋转图片/i.test(bodyText) || visibleCaptchaBox || visibleVerifyIframe;
      const isNotFound =
        /视频不见了|该作品已删除|作品不存在|该视频不存在|无法找到该视频|页面不存在|内容已删除|已失效|你访问的页面不存在/i.test(
          bodyText,
        );
      const isPrivateOrRestricted =
        /作品已设为私密|仅好友可见|暂无权限查看|作者已隐藏|私密作品|无权限查看|当前地区不可用|暂不可查看/i.test(
          bodyText,
        );
      const poster = vids.map((v) => v.poster).find((p) => p && /^https?:/.test(p)) || '';
      const ogImage =
        (document.querySelector('meta[property="og:image"]') as HTMLMetaElement | null)?.content || '';
      return {
        finalUrl: location.href,
        title: document.title,
        srcs,
        bodyText,
        hasCaptcha,
        isNotFound,
        isPrivateOrRestricted,
        coverUrl: poster || ogImage || '',
      };
    })) as {
      finalUrl: string;
      title: string;
      srcs: string[];
      bodyText: string;
      hasCaptcha: boolean;
      isNotFound: boolean;
      isPrivateOrRestricted: boolean;
      coverUrl: string;
    };

    const detailMeta = captured.detailMeta;
    const finalUrl = domInfo.finalUrl || targetUrl;
    const finalIdMatch = finalUrl.match(/(?:video|note|slides)\/(\d{10,24})/i);
    const resolvedAwemeId = detailMeta?.awemeId || finalIdMatch?.[1] || expectedAwemeId;
    const mergedMediaUrls = normalizeCandidateMediaUrls([...captured.detailPlayUrls, ...(domInfo.srcs || [])]);
    const cleanTitle = detailMeta?.title || cleanDouyinTitle(domInfo.title);
    const mergedMeta: ReverseResolvedMetadata = {
      awemeId: resolvedAwemeId,
      title: cleanTitle,
      author: detailMeta?.author,
      coverUrl: detailMeta?.coverUrl || domInfo.coverUrl || undefined,
      durationSec: detailMeta?.durationSec,
      stats: detailMeta?.stats,
      finalUrl,
    };

    // 1) 优先判定「作品不存在 / 已删除」（不可混入登录验证状态！）
    const filterText = `${captured.detailFilterReason || ''} ${captured.detailStatusMsg || ''}`.trim();
    const detailExplicitNotFound =
      captured.detailHttpStatus === 404 ||
      navHttpStatus === 404 ||
      /not.?exist|deleted|已删除|不存在|不见了|invalid|filter/i.test(filterText) ||
      (captured.detailReceived && captured.detailNull && !domInfo.hasCaptcha && !domInfo.isPrivateOrRestricted);

    if ((domInfo.isNotFound || detailExplicitNotFound) && mergedMediaUrls.length === 0) {
      const reasonDetail = filterText || (domInfo.isNotFound ? '页面明确提示视频不见了或已删除' : '抖音详情接口返回空作品（aweme_detail=null）');
      pushTrace('work_not_found', 'error', `作品不存在或已失效：${reasonDetail}`);
      return {
        outcome: 'blocked',
        failureCategory: 'not_found',
        channel,
        acquisitionStage: 'none',
        finalUrl,
        metadata: { ...mergedMeta, awemeId: expectedAwemeId || resolvedAwemeId },
        mediaUrls: [],
        reason: `作品不存在或已删除（ID: ${expectedAwemeId || resolvedAwemeId || '未知'}，详情：${reasonDetail}）。`,
        guidance: '请核对抖音链接是否已失效、被作者删除或复制不完整；如作品已下架，请更换有效作品链接。',
        trace,
      };
    }

    // 2) 明确私密/受限/纯图文（非登录验证，不误报 awaiting_browser_auth）
    if (
      (domInfo.isPrivateOrRestricted ||
        captured.isImageNote ||
        (captured.detailReceived && captured.detailStatusCode !== undefined && captured.detailStatusCode !== 0)) &&
      mergedMediaUrls.length === 0
    ) {
      const detailReason = captured.isImageNote
        ? '该链接为抖音纯图文笔记（不含可下载视频流）'
        : filterText || '作品已设为私密、仅好友可见或平台限制公开访问';
      pushTrace('platform_restricted', 'error', `平台访问限制：${detailReason}`);
      return {
        outcome: 'blocked',
        failureCategory: 'platform_restricted',
        channel,
        acquisitionStage: mergedMeta.coverUrl ? 'cover_only' : mergedMeta.title ? 'metadata_only' : 'none',
        finalUrl,
        metadata: mergedMeta,
        mediaUrls: [],
        reason: `平台访问限制：${detailReason}，无法获取真实视频内容。`,
        guidance: captured.isImageNote
          ? '爆款反推需要视频作品（MP4），请换一条视频作品链接或上传本地 MP4。'
          : '请确认链接为公开可播视频；若仅对你可见，可保存本地 MP4 后上传继续。',
        trace,
      };
    }

    // 3) 严格核对目标 ID，避免落到抖音推荐页误抓别的视频
    if (expectedAwemeId && !finalUrl.includes(expectedAwemeId) && !detailMeta?.awemeId) {
      const hasMatchingUrl = mergedMediaUrls.some((u) => u.includes(expectedAwemeId));
      if (!hasMatchingUrl) {
        const hasLoginOnLanding = /扫码登录|登录后继续|请先登录|手机号登录/i.test(domInfo.bodyText);
        if (domInfo.hasCaptcha || hasLoginOnLanding) {
          pushTrace(
            'verify_target_match',
            'warn',
            `落地页跳转到 ${finalUrl} 且出现登录/验证提示，未定位到目标作品 ID ${expectedAwemeId}。`,
          );
          return {
            outcome: 'awaiting_browser_auth',
            failureCategory: 'auth_required',
            channel,
            acquisitionStage: mergedMeta.title ? 'metadata_only' : 'none',
            finalUrl,
            metadata: { ...mergedMeta, awemeId: expectedAwemeId },
            mediaUrls: [],
            authReason: domInfo.hasCaptcha ? 'captcha' : 'login_required',
            reason: `抖音要求登录或安全验证后才能访问目标作品（ID: ${expectedAwemeId}），当前已跳转至 ${finalUrl}。`,
            guidance:
              '请在你已登录的浏览器中打开该抖音作品完成验证；若已连接本机授权浏览器请点击「已完成验证，继续解析」，或保存本地 MP4 上传继续。',
            trace,
          };
        }
        pushTrace(
          'verify_target_match_redirect',
          'error',
          `落地页被重定向至 ${finalUrl}（目标 ID ${expectedAwemeId} 未命中且无登录弹窗），判定为作品不可访问或平台限制。`,
        );
        return {
          outcome: 'blocked',
          failureCategory: /404|notfound/i.test(finalUrl) ? 'not_found' : 'platform_restricted',
          channel,
          acquisitionStage: 'none',
          finalUrl,
          metadata: { ...mergedMeta, awemeId: expectedAwemeId },
          mediaUrls: [],
          reason: `目标作品（ID: ${expectedAwemeId}）被抖音重定向至其他页面（${finalUrl}），可能作品不存在、已失效或受平台访问限制。`,
          guidance: '请先在抖音 App 或浏览器确认该链接仍可正常打开；如可观看可保存本地 MP4 上传继续。',
          trace,
        };
      }
    }

    // 4) 成功提取真实视频流
    if (mergedMediaUrls.length > 0) {
      pushTrace(
        'browser_media_extracted',
        'ok',
        `已在正常网页中取得作品信息${cleanTitle ? `「${cleanTitle.slice(0, 36)}」` : ''}及 ${mergedMediaUrls.length} 条真实视频流地址。`,
      );
      return {
        outcome: 'media_urls_found',
        failureCategory: 'media_ready',
        channel,
        acquisitionStage: 'metadata_only',
        finalUrl,
        metadata: mergedMeta,
        mediaUrls: mergedMediaUrls,
        trace,
      };
    }

    // 5) 明确的人机验证码 / 登录墙
    if (domInfo.hasCaptcha) {
      pushTrace('platform_captcha_detected', 'warn', '页面出现抖音正常人机/滑块验证，按安全原则暂停自动获取（绝不绕过验证码）。');
      return {
        outcome: 'awaiting_browser_auth',
        failureCategory: 'auth_required',
        channel,
        acquisitionStage: mergedMeta.coverUrl ? 'cover_only' : mergedMeta.title ? 'metadata_only' : 'none',
        finalUrl,
        metadata: mergedMeta,
        mediaUrls: [],
        authReason: 'captcha',
        reason: '抖音网页端触发了人机安全验证，系统已暂停自动获取（绝不尝试绕过验证）。',
        guidance:
          '请在你自己的浏览器中正常打开该作品并完成验证；若已连接本机授权浏览器，验证完成后点击「继续解析」，或直接将视频保存为本地 MP4 上传。',
        trace,
      };
    }

    const hasLoginGate = /扫码登录|登录后继续|请先登录|手机号登录/i.test(domInfo.bodyText);
    if (hasLoginGate) {
      pushTrace('platform_login_gate', 'warn', '页面要求登录后才能查看/播放该作品，暂停并引导用户授权浏览器登录。');
      return {
        outcome: 'awaiting_browser_auth',
        failureCategory: 'auth_required',
        channel,
        acquisitionStage: mergedMeta.coverUrl ? 'cover_only' : mergedMeta.title ? 'metadata_only' : 'none',
        finalUrl,
        metadata: mergedMeta,
        mediaUrls: [],
        authReason: 'login_required',
        reason: '该抖音作品当前要求登录后访问，服务器未登录会话无法直接播放视频流。',
        guidance:
          '请在你已登录抖音的浏览器中打开该链接确认可正常播放；如已连接本机授权浏览器请点「继续解析」，或保存本地 MP4 后上传继续。',
        trace,
      };
    }

    pushTrace('no_media_found', 'warn', '页面已完成加载但未暴露可直接读取的视频流地址（可能为图文作品或平台访问限制）。');
    return {
      outcome: 'blocked',
      failureCategory: 'platform_restricted',
      channel,
      acquisitionStage: mergedMeta.coverUrl ? 'cover_only' : mergedMeta.title ? 'metadata_only' : 'none',
      finalUrl,
      metadata: mergedMeta,
      mediaUrls: [],
      reason: '页面加载后未获取到可下载的视频流（该链接可能为纯图文笔记，或平台限制了当前地区/会话的媒体播放）。',
      guidance: '请确认原作品为公开视频而非纯图文；如能在手机/浏览器观看，可保存本地 MP4 上传进行真实多模态反推。',
      trace,
    };
  } finally {
    page.off?.('response', onResponse);
  }
}

/**
 * 方案 A：使用服务器内置公开浏览器引擎打开标准公开抖音作品页（原生 UA、不登录、不绕过验证码）。
 */
export async function resolveDouyinViaPublicBrowser(params: {
  targetUrl: string;
  awemeId?: string;
}): Promise<DouyinBrowserResolveResult> {
  const trace: ReverseParseTraceStep[] = [];
  const pw = loadPlaywrightCore();
  if (!pw) {
    return {
      outcome: 'failed',
      failureCategory: 'platform_restricted',
      channel: 'public_browser_render',
      acquisitionStage: 'none',
      finalUrl: params.targetUrl,
      metadata: { awemeId: params.awemeId, finalUrl: params.targetUrl },
      mediaUrls: [],
      reason: '服务器未安装可用浏览器引擎，无法执行抖音公开页面脚本。',
      guidance: '请连接本机授权浏览器或直接上传本地 MP4 视频。',
      trace: [
        {
          step: 'check_browser_engine',
          status: 'error',
          detail: '未检测到 playwright-core / Chromium 运行时',
          ts: new Date().toISOString(),
        },
      ],
    };
  }

  // 若已知 awemeId，优先使用稳定的 iesdouyin 分享页入口自动跳转到标准 douyin.com/video/<id>
  const canonicalUrl = params.awemeId
    ? `https://www.iesdouyin.com/share/video/${params.awemeId}/`
    : params.targetUrl;

  try {
    await assertSafePublicUrl(canonicalUrl);
  } catch (e) {
    const msg = e instanceof Error ? e.message : '链接无法访问';
    trace.push({ step: 'url_preflight_error', status: 'error', detail: msg, ts: new Date().toISOString() });
    return {
      outcome: 'failed',
      failureCategory: isNetworkErrorLike(e) ? 'network_error' : 'platform_restricted',
      channel: 'public_browser_render',
      acquisitionStage: 'none',
      finalUrl: canonicalUrl,
      metadata: { awemeId: params.awemeId, finalUrl: canonicalUrl },
      mediaUrls: [],
      reason: `链接网络预检失败：${msg}`,
      guidance: '请检查链接域名拼写或网络连接后重试。',
      trace,
    };
  }

  let browser: any;
  try {
    browser = await pw.chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
    });
    const page = await context.newPage();
    try {
      return await extractFromDouyinPage(page, canonicalUrl, params.awemeId, 'public_browser_render', trace);
    } finally {
      await context.close().catch(() => {});
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : '公开浏览器解析失败';
    const isNet = isNetworkErrorLike(e);
    trace.push({ step: 'public_browser_error', status: 'error', detail: msg, ts: new Date().toISOString() });
    return {
      outcome: 'failed',
      failureCategory: isNet ? 'network_error' : 'platform_restricted',
      channel: 'public_browser_render',
      acquisitionStage: 'none',
      finalUrl: canonicalUrl,
      metadata: { awemeId: params.awemeId, finalUrl: canonicalUrl },
      mediaUrls: [],
      reason: isNet ? `网络异常：${msg}` : `公开页面浏览器解析异常：${msg}`,
      guidance: isNet
        ? '请检查网络连接或稍后重试，也可使用本地 MP4 上传备用入口。'
        : '可点击重试，或使用已授权的本机浏览器 / 本地 MP4 备用入口。',
      trace,
    };
  } finally {
    await browser?.close?.().catch(() => {});
  }
}

/**
 * 方案 B：在用户显式授权且已连接本机浏览器会话（127.0.0.1 CDP）时，
 * 复用用户正常浏览器打开作品页读取公开可播放画面与元信息：
 * - 绝不读取/导出 Cookie
 * - 绝不伪造身份
 * - 绝不自动绕过验证码或登录墙；遇到验证则保留页面或暂停提示用户在浏览器中完成验证。
 */
export async function resolveDouyinViaAuthorizedBrowser(
  activeRoot: string,
  params: {
    targetUrl: string;
    awemeId?: string;
    keepOpenOnAuthRequired?: boolean;
  },
): Promise<DouyinBrowserResolveResult> {
  const trace: ReverseParseTraceStep[] = [];
  const cfg = loadBrowserAuthConfig(activeRoot);
  const pw = loadPlaywrightCore();
  if (!pw) {
    return {
      outcome: 'awaiting_browser_auth',
      failureCategory: 'auth_required',
      channel: 'authorized_browser_session',
      acquisitionStage: 'none',
      finalUrl: params.targetUrl,
      metadata: { awemeId: params.awemeId, finalUrl: params.targetUrl },
      mediaUrls: [],
      authReason: 'permission_check',
      reason: '当前运行环境缺少浏览器连接驱动，无法接管本机授权浏览器会话。',
      guidance: '请保存本地 MP4 视频后点击上传继续，系统会自动保留已解析的作品链接与元信息。',
      trace,
    };
  }

  const canonicalUrl = params.awemeId
    ? `https://www.douyin.com/video/${params.awemeId}`
    : params.targetUrl;

  await assertSafePublicUrl(canonicalUrl);

  let browser: any;
  let openedPage: any = null;
  let shouldKeepTabOpen = false;
  try {
    trace.push({
      step: 'connect_authorized_browser',
      status: 'info',
      detail: `正在连接用户本机授权浏览器会话（${cfg.cdpEndpoint}，只读页面，绝不读取 Cookie）`,
      ts: new Date().toISOString(),
    });
    browser = await pw.chromium.connectOverCDP(cfg.cdpEndpoint, { timeout: 3500 });
    const contexts = browser.contexts();
    const ctx = contexts[0];
    if (!ctx) {
      throw new Error('未找到可用的浏览器上下文，请确保你的浏览器已打开至少一个普通窗口');
    }

    // 优先检查用户是否已经在浏览器里打开了该作品页（例如刚在浏览器里完成了登录或验证）
    const existingPages: any[] = typeof ctx.pages === 'function' ? ctx.pages() : [];
    const matchedTab = params.awemeId
      ? existingPages.find((p) => String(p.url?.() || '').includes(params.awemeId!))
      : null;

    if (matchedTab) {
      trace.push({
        step: 'reuse_verified_tab',
        status: 'ok',
        detail: `检测到你的授权浏览器中已打开目标作品页（ID: ${params.awemeId}），直接读取已验证页面内容。`,
        ts: new Date().toISOString(),
      });
      const res = await extractFromDouyinPage(
        matchedTab,
        String(matchedTab.url() || canonicalUrl),
        params.awemeId,
        'authorized_browser_session',
        trace,
      );
      return res;
    }

    openedPage = await ctx.newPage();
    const res = await extractFromDouyinPage(
      openedPage,
      canonicalUrl,
      params.awemeId,
      'authorized_browser_session',
      trace,
    );
    if (res.outcome === 'awaiting_browser_auth' && params.keepOpenOnAuthRequired) {
      // 保留该标签页方便用户直接在浏览器里完成登录/验证，不要强行关闭
      shouldKeepTabOpen = true;
    }
    return res;
  } catch (e) {
    const msg = e instanceof Error ? e.message : '连接本机授权浏览器失败';
    trace.push({
      step: 'authorized_browser_unavailable',
      status: 'warn',
      detail: `未连接到本机授权浏览器：${msg}`,
      ts: new Date().toISOString(),
    });
    return {
      outcome: 'awaiting_browser_auth',
      failureCategory: 'auth_required',
      channel: 'authorized_browser_session',
      acquisitionStage: 'none',
      finalUrl: canonicalUrl,
      metadata: { awemeId: params.awemeId, finalUrl: canonicalUrl },
      mediaUrls: [],
      authReason: 'login_required',
      reason: '当前未连接到你的授权浏览器会话，无法使用你的正常登录态继续读取该作品。',
      guidance:
        '请先在上方「浏览器授权会话」查看连接状态（云端预览环境请直接使用备用入口：保存本地 MP4 上传，已解析的作品 ID 与链接会自动保留）。',
      trace,
    };
  } finally {
    if (openedPage && !shouldKeepTabOpen) {
      await openedPage.close().catch(() => {});
    }
    // connectOverCDP 下 close() 仅断开 CDP 客户端连接，不关闭用户浏览器本身
    await browser?.close?.().catch(() => {});
  }
}

function downloadStreamToFile(
  rawUrl: string,
  destPath: string,
  opts: { referer?: string; maxBytes?: number; timeoutMs?: number; maxRedirects?: number } = {},
): Promise<{ finalUrl: string; bytes: number; contentType: string }> {
  const maxBytes = opts.maxBytes ?? 180 * 1024 * 1024;
  const timeoutMs = opts.timeoutMs ?? 45000;
  const maxRedirects = opts.maxRedirects ?? 5;

  const attempt = async (
    currentUrl: string,
    redirectsLeft: number,
  ): Promise<{ finalUrl: string; bytes: number; contentType: string }> => {
    const parsed = await assertSafePublicUrl(currentUrl);
    return new Promise((resolve, reject) => {
      const client = parsed.protocol === 'https:' ? https : http;
      const req = client.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
          path: `${parsed.pathname}${parsed.search}`,
          method: 'GET',
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            Referer: opts.referer || 'https://www.douyin.com/',
            Accept: 'video/mp4,video/*;q=0.9,*/*;q=0.8',
          },
          timeout: timeoutMs,
        },
        (res) => {
          const status = res.statusCode || 0;
          const loc = res.headers.location;
          if (status >= 300 && status < 400 && loc) {
            res.resume();
            if (redirectsLeft <= 0) {
              reject(new Error('视频流跳转次数过多'));
              return;
            }
            let nextUrl: string;
            try {
              nextUrl = new URL(loc, currentUrl).toString();
            } catch {
              reject(new Error('视频流跳转地址无效'));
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
          if (/text\/html|application\/json/i.test(contentType)) {
            res.resume();
            reject(new Error(`媒体地址返回了非视频内容（${contentType}）`));
            return;
          }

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
              cleanup(new Error(`视频文件超过允许上限（>${Math.round(maxBytes / 1024 / 1024)}MB）`));
              return;
            }
            out.write(chunk);
          });
          res.on('error', (err) => cleanup(err));
          res.on('end', () => {
            if (failed) return;
            out.end(() => {
              if (bytes < 16 * 1024) {
                cleanup(new Error(`下载的视频体积异常过小（仅 ${bytes} 字节），非有效视频流`));
                return;
              }
              fs.renameSync(tmpPath, destPath);
              resolve({ finalUrl: currentUrl, bytes, contentType });
            });
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('视频流下载超时')));
      req.on('error', reject);
      req.end();
    });
  };

  return attempt(rawUrl, maxRedirects);
}

/**
 * 校验落盘 MP4 是否包含真实视频轨，严禁把 HTML 错误页或损坏流当成真实视频。
 */
export function verifyRealVideoFile(videoPath: string): {
  valid: boolean;
  width: number;
  height: number;
  durationSec: number;
  hasAudio: boolean;
  videoCodec: string;
  audioCodec: string;
  sizeBytes: number;
  error?: string;
} {
  if (!fs.existsSync(videoPath)) {
    return { valid: false, width: 0, height: 0, durationSec: 0, hasAudio: false, videoCodec: '', audioCodec: '', sizeBytes: 0, error: '视频文件不存在' };
  }
  const sizeBytes = fs.statSync(videoPath).size;
  const ffprobeBin = fs.existsSync('/usr/bin/ffprobe')
    ? '/usr/bin/ffprobe'
    : fs.existsSync('/opt/homebrew/bin/ffprobe')
      ? '/opt/homebrew/bin/ffprobe'
      : 'ffprobe';
  try {
    const out = execFileSync(
      ffprobeBin,
      ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height', '-of', 'json', videoPath],
      { encoding: 'utf8', timeout: 15000 },
    );
    const parsed = JSON.parse(out) as {
      streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number }[];
      format?: { duration?: string };
    };
    const vStream = parsed.streams?.find((s) => s.codec_type === 'video');
    const aStream = parsed.streams?.find((s) => s.codec_type === 'audio');
    const durationSec = Number(parsed.format?.duration || 0);
    if (!vStream || !vStream.width || !vStream.height || durationSec <= 0.1) {
      return {
        valid: false,
        width: 0,
        height: 0,
        durationSec,
        hasAudio: Boolean(aStream),
        videoCodec: vStream?.codec_name || '',
        audioCodec: aStream?.codec_name || '',
        sizeBytes,
        error: 'ffprobe 未检测到有效视频画面轨或有效时长',
      };
    }
    return {
      valid: true,
      width: Number(vStream.width),
      height: Number(vStream.height),
      durationSec: Number(durationSec.toFixed(2)),
      hasAudio: Boolean(aStream),
      videoCodec: vStream.codec_name || 'h264',
      audioCodec: aStream?.codec_name || '',
      sizeBytes,
    };
  } catch (e) {
    return {
      valid: false,
      width: 0,
      height: 0,
      durationSec: 0,
      hasAudio: false,
      videoCodec: '',
      audioCodec: '',
      sizeBytes,
      error: e instanceof Error ? e.message : 'ffprobe 校验失败',
    };
  }
}

/**
 * 依次尝试多个候选真实媒体 URL，下载并通过 ffprobe 验证真实 MP4 音画轨。
 */
export async function downloadFirstValidVideo(
  candidateUrls: string[],
  destPath: string,
  trace: ReverseParseTraceStep[],
): Promise<{
  ok: boolean;
  failureCategory: ReverseLinkFailureCategory;
  usedUrl?: string;
  bytes?: number;
  contentType?: string;
  probe?: ReturnType<typeof verifyRealVideoFile>;
  error?: string;
}> {
  const urls = normalizeCandidateMediaUrls(candidateUrls);
  if (urls.length === 0) {
    return { ok: false, failureCategory: 'platform_restricted', error: '没有可下载的候选视频流地址' };
  }
  let lastError = '所有视频流镜像均不可用';
  let sawNetworkErr = false;
  let sawNotFoundErr = false;
  for (let i = 0; i < Math.min(urls.length, 4); i++) {
    const u = urls[i];
    try {
      const dl = await downloadStreamToFile(u, destPath, { referer: 'https://www.douyin.com/' });
      const check = verifyRealVideoFile(destPath);
      if (!check.valid) {
        try {
          if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
        } catch {
          // ignore
        }
        lastError = check.error || '下载内容未通过视频轨校验';
        trace.push({
          step: `media_mirror_${i + 1}`,
          status: 'warn',
          detail: `候选流 #${i + 1} 未通过 ffprobe 校验：${lastError}`,
          ts: new Date().toISOString(),
        });
        continue;
      }
      trace.push({
        step: `media_mirror_${i + 1}`,
        status: 'ok',
        detail: `成功获取真实视频流（${(check.sizeBytes / 1024 / 1024).toFixed(2)} MB，${check.width}×${check.height}，${check.durationSec}s，${check.videoCodec}${check.hasAudio ? ` + ${check.audioCodec}` : ' 无音轨'}）`,
        ts: new Date().toISOString(),
      });
      return {
        ok: true,
        failureCategory: 'media_ready',
        usedUrl: dl.finalUrl,
        bytes: dl.bytes,
        contentType: dl.contentType,
        probe: check,
      };
    } catch (e) {
      lastError = e instanceof Error ? e.message : '视频下载失败';
      if (isNetworkErrorLike(e)) sawNetworkErr = true;
      if (/HTTP 404/i.test(lastError)) sawNotFoundErr = true;
      trace.push({
        step: `media_mirror_${i + 1}`,
        status: 'warn',
        detail: `候选流 #${i + 1} 获取失败：${lastError}`,
        ts: new Date().toISOString(),
      });
    }
  }
  return {
    ok: false,
    failureCategory: sawNetworkErr ? 'network_error' : sawNotFoundErr ? 'not_found' : 'platform_restricted',
    error: lastError,
  };
}
