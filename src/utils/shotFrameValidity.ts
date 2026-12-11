/**
 * 镜头原片帧有效性评估（纯前端，只读，不改动正式作品与解析结果）。
 *
 * 背景：`editor_title_card` 只是 AI 给出的语义分类（剪辑字幕卡），不能据此直接认定原片没有可用画面。
 * 本模块把「语义分类」与「实际画面可用性」分离：对标记为字幕卡的镜头，解码其在原片对应时间点的帧，
 * 采样亮度与非黑像素占比，判定为：
 *  - valid  有效画面：显示原片缩略图；
 *  - black  纯黑屏 / 无有效画面：显示字幕卡占位；
 *  - unknown 无法确定（解码失败 / 取不到帧 / 画布被污染）：降级预览，不伪造画面内容。
 */

export type FrameValidity = 'valid' | 'black' | 'unknown';

/** 亮度低于该值视为暗像素（0–255）。 */
const BLACK_LUMA = 28;
/** 非黑像素占比达到该阈值即视为有效画面；低于则按黑屏字幕卡处理。 */
const NON_BLACK_RATIO = 0.06;
/** 单帧解码超时，超时按 unknown 降级。 */
const DEFAULT_TIMEOUT_MS = 6000;

/**
 * 解析镜头 timeRange 为原片 seek 秒数。
 * 兼容「分:秒」与「秒:百分秒」标签（超出原片时长时按秒:百分秒回退）。
 */
export function parseShotStartSec(
  range: string | undefined,
  durationSec: number,
  idx: number,
): number {
  if (!range) return Math.max(0.4, idx * 4);
  const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : Number.POSITIVE_INFINITY;
  const m = range.match(/(\d+):(\d+(?:\.\d+)?)/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    let sec = a * 60 + b;
    if (sec > safeDuration) sec = a + b / 100; // 标签实为「秒:百分秒」
    return sec + 0.4;
  }
  const sMatch = range.match(/(\d+(?:\.\d+)?)/);
  if (sMatch) return Number(sMatch[1]) + 0.4;
  return Math.max(0.4, idx * 4);
}

/**
 * 解码原片指定时间点帧并判断有效性。
 * 同一来源、同一时间点只做一次评估；任何失败路径都回退到 unknown，不抛错、不伪造。
 */
export function assessShotFrame(
  videoUrl: string,
  seekSec: number,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<FrameValidity> {
  return new Promise((resolve) => {
    if (!videoUrl) {
      resolve('unknown');
      return;
    }

    const video = document.createElement('video');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
    };

    const done = (result: FrameValidity) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    timer = setTimeout(() => done('unknown'), timeoutMs);

    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.crossOrigin = 'anonymous';
    video.onerror = () => done('unknown');

    video.onloadedmetadata = () => {
      try {
        video.currentTime = Math.max(0, seekSec);
      } catch {
        done('unknown');
      }
    };

    video.onseeked = () => {
      try {
        if (!ctx || video.videoWidth === 0 || video.videoHeight === 0) {
          done('unknown');
          return;
        }
        canvas.width = 32;
        canvas.height = 18;
        ctx.drawImage(video, 0, 0, 32, 18);
        const data = ctx.getImageData(0, 0, 32, 18).data;
        let nonBlack = 0;
        let total = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          total += 1;
          if (luma >= BLACK_LUMA) nonBlack += 1;
        }
        const ratio = total > 0 ? nonBlack / total : 0;
        done(ratio >= NON_BLACK_RATIO ? 'valid' : 'black');
      } catch {
        // 画布被污染 / 解码异常：降级，不伪造画面
        done('unknown');
      }
    };

    video.src = videoUrl;
  });
}
