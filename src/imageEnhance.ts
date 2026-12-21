/**
 * 画质增强 + 智能暗色的逐页图像分析（全部前端 canvas，不依赖模型）。
 *
 * 画质增强不是 AI 模型超分（Real-CUGAN/Waifu2x 那类需要模型权重与
 * 推理运行时，WebView 里跑不动也不该假装）：它做的是真实可落地的三步——
 * 1. 高质量插值：从原图（绕过阅读页降采样）用浏览器高质量平滑
 *    缩放到显示目标宽，低清页最多放大 2 倍；
 * 2. 保边降噪：与半尺寸再放大得到的模糊版逐像素比较，小差异
 *    （JPEG 噪点/网点毛边）向模糊版靠拢，大差异（描边/文字）保留原样；
 * 3. 反锐化（unsharp mask）：把原图与模糊版的差按强度加回去，
 *    边缘更 crisp，不引入模型幻觉细节。
 * 处理结果转 object URL 缓存（LRU 上限 40 页，淘汰时 revoke；
 * 条漫已滚过的页还挂在 DOM 里，上限太小会把它们淘汰成裂图），
 * 只处理当前页附近窗口，逐页串行并分行让出主线程，不拖滚动/翻页。
 *
 * 智能暗色：把页面缩到小图统计底色——边框主色亮度、浅色像素占比、
 * 平均亮度。白底黑字页（边框亮 + 浅色占大头）判定为浅色页，
 * 阅读器只对这类页反色；黑底/彩漫整页铺色不反，避免把彩页翻成负片。
 *
 * 像素读取走 platform.imageDataUrl（Rust 读缓存转 data URL），
 * asset 协议无 CORS 头、直接画 <img> 会污染 canvas，这是唯一可读通道。
 */
import { pageImageDataUrl } from "./imageModify";
import type { PageImage } from "./types";

export type EnhanceLevel = "light" | "strong";

/* ---------- 智能暗色：底色检测 ---------- */

export interface PageTone {
  /** 边框主色亮度 0~1 */
  borderLum: number;
  /** 浅色低饱和像素占比 0~1 */
  lightFrac: number;
  /** 平均亮度 0~1 */
  meanLum: number;
  /** 是否浅色底页面（适合反色适配深色） */
  isLight: boolean;
}

/**
 * 纯像素统计（可单测）：边框取四边 2px 帧的亮度中位近似（分桶众数），
 * 浅色像素 = 亮度 >0.75 且饱和度 <0.35（白纸/米黄纸都算，彩色高光不算）。
 * 判定门槛偏保守：边框要亮、浅色要占大头、整体不能太暗，
 * 宁可漏反一页，也不要把彩漫/黑底页翻成负片。
 */
export function classifyPagePixels(
  data: Uint8ClampedArray,
  w: number,
  h: number,
): PageTone {
  const lumAt = (i: number) =>
    (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
  const buckets = new Array<number>(16).fill(0);
  let borderN = 0;
  const sampleBorder = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    if (data[i + 3] < 10) return;
    buckets[Math.min(15, Math.floor(lumAt(i) * 16))]++;
    borderN++;
  };
  for (let x = 0; x < w; x++) {
    sampleBorder(x, 0);
    if (h > 2) sampleBorder(x, 1);
    sampleBorder(x, h - 1);
    if (h > 3) sampleBorder(x, h - 2);
  }
  for (let y = 2; y < h - 2; y++) {
    sampleBorder(0, y);
    if (w > 2) sampleBorder(1, y);
    sampleBorder(w - 1, y);
    if (w > 3) sampleBorder(w - 2, y);
  }
  let borderLum = 1;
  if (borderN) {
    let best = -1;
    for (let b = 0; b < 16; b++) {
      if (buckets[b] > best) {
        best = buckets[b];
        borderLum = (b + 0.5) / 16;
      }
    }
  }
  let light = 0;
  let total = 0;
  let lumSum = 0;
  for (let i = 0; i < w * h * 4; i += 4) {
    if (data[i + 3] < 10) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const lum = lumAt(i);
    const max = Math.max(r, g, b);
    const sat = max === 0 ? 0 : (max - Math.min(r, g, b)) / max;
    if (lum > 0.75 && sat < 0.35) light++;
    lumSum += lum;
    total++;
  }
  const lightFrac = total ? light / total : 0;
  const meanLum = total ? lumSum / total : 1;
  return {
    borderLum,
    lightFrac,
    meanLum,
    isLight: borderLum > 0.78 && lightFrac > 0.35 && meanLum > 0.52,
  };
}

const toneCache = new Map<string, Promise<boolean | null>>();
const TONE_CACHE_MAX = 300;

/** 检测一页是否浅色底；失败返回 null（调用方不反色）。按原图 URL 缓存。 */
export function detectLightPage(page: PageImage): Promise<boolean | null> {
  const url = page.url;
  const hit = toneCache.get(url);
  if (hit) return hit;
  const task = (async (): Promise<boolean | null> => {
    try {
      const img = await loadImage(await pageImageDataUrl(page));
      const w = Math.min(96, img.naturalWidth || 96);
      const h = Math.max(
        1,
        Math.min(192, Math.round(((img.naturalHeight || w) * w) / (img.naturalWidth || w))),
      );
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h).data;
      return classifyPagePixels(data, w, h).isLight;
    } catch {
      return null;
    }
  })();
  if (toneCache.size >= TONE_CACHE_MAX) {
    const oldest = toneCache.keys().next().value;
    if (oldest !== undefined) toneCache.delete(oldest);
  }
  toneCache.set(url, task);
  // 失败不长期缓存：网络/缓存未就绪是暂时的，下次翻回来再试
  void task.then((v) => {
    if (v === null && toneCache.get(url) === task) toneCache.delete(url);
  });
  return task;
}

/* ---------- 画质增强：插值 + 保边降噪 + 反锐化 ---------- */

const PARAMS: Record<EnhanceLevel, { denoise: number; sharpen: number }> = {
  light: { denoise: 0.55, sharpen: 0.9 },
  strong: { denoise: 0.8, sharpen: 1.7 },
};
/** 处理后像素上限：条漫长图/超大页不整页进内存逐像素算 */
const MAX_PIXELS = 6_000_000;
const MAX_HEIGHT = 6144;

const enhanceCache = new Map<string, Promise<string | null>>();
const ENHANCE_CACHE_MAX = 40;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const timer = window.setTimeout(() => reject(new Error("image load timeout")), 20000);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error("image load failed"));
    };
    img.src = src;
  });
}

/**
 * 保边降噪 + 反锐化的逐像素核心（可单测，in-place 修改 data）。
 * blur 为同尺寸模糊版像素，out = blur + diff × gain(diff)：
 * diff 小（噪点）gain<1 向 blur 靠拢降噪，diff 大（边缘）
 * gain>1 把差放大锐化。不能先降噪再无条件加回 diff×sharpen，
 * 那样小噪点会被锐化重新放大，降噪等于白做。
 */
export function denoiseSharpen(
  data: Uint8ClampedArray,
  blur: Uint8ClampedArray,
  level: EnhanceLevel,
  rowStart = 0,
  rowEnd = Number.POSITIVE_INFINITY,
  width = 0,
): void {
  const { denoise, sharpen } = PARAMS[level];
  const start = width ? rowStart * width * 4 : 0;
  const end = width
    ? Math.min(data.length, rowEnd * width * 4)
    : data.length;
  for (let i = start; i < end; i += 4) {
    for (let c = 0; c < 3; c++) {
      const diff = data[i + c] - blur[i + c];
      // 保边权重：diff≈0 时最强降噪，diff 超过 ~16 迅速衰减转为锐化
      const edge = 1 / (1 + (diff / 16) * (diff / 16));
      const gain = 1 - denoise * edge + sharpen * (1 - edge);
      // 轻微对比拉伸（S 曲线近似）：黑更黑白更白，糊页立刻可感知
      const v = blur[i + c] + diff * gain;
      const contrast = level === "strong" ? 0.14 : 0.07;
      data[i + c] = v + (v - 128) * contrast;
    }
  }
}

/**
 * 增强一页，返回 object URL；失败/动图返回 null（调用方回退原图）。
 * targetWidth 为显示目标宽（阅读页降采样宽）：低清页放大到它（≤2 倍），
 * 高清页缩到它再锐化——源头用原图，不吃降采样变体的二次损失。
 */
export function enhancePageImage(
  page: PageImage,
  level: EnhanceLevel,
  targetWidth: number,
): Promise<string | null> {
  const url = page.url;
  const key = `${level}|${targetWidth}|${url}|${page.onResponse ? 1 : 0}|${page.descrambleNum ?? 0}|${page.modifyImage?.length ?? 0}`;
  const hit = enhanceCache.get(key);
  if (hit) {
    // LRU：命中挪到队尾
    enhanceCache.delete(key);
    enhanceCache.set(key, hit);
    return hit;
  }
  const task = (async (): Promise<string | null> => {
    try {
      if (/\.gif($|\?)/i.test(url)) return null; // 动图 canvas 会冻成首帧
      const dataUrl = await pageImageDataUrl(page);
      if (dataUrl.startsWith("data:image/gif")) return null;
      const img = await loadImage(dataUrl);
      const ow = img.naturalWidth;
      const oh = img.naturalHeight;
      if (!ow || !oh) return null;
      // 目标尺寸：宽向 targetWidth 靠（放大 ≤2 倍），再受像素/高度上限约束
      let scale = Math.min(targetWidth / ow, 2);
      scale = Math.min(scale, Math.sqrt(MAX_PIXELS / (ow * oh)), MAX_HEIGHT / oh);
      const w = Math.max(1, Math.round(ow * scale));
      const h = Math.max(1, Math.round(oh * scale));

      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, w, h);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, w, h);

      // 模糊版：缩到半尺寸再放大回来（双线性），即降噪/锐化的参照
      const small = document.createElement("canvas");
      small.width = Math.max(1, Math.round(w / 2));
      small.height = Math.max(1, Math.round(h / 2));
      const sctx = small.getContext("2d");
      const blurCanvas = document.createElement("canvas");
      blurCanvas.width = w;
      blurCanvas.height = h;
      const bctx = blurCanvas.getContext("2d", { willReadFrequently: true });
      if (!sctx || !bctx) return null;
      sctx.imageSmoothingEnabled = true;
      sctx.imageSmoothingQuality = "high";
      sctx.drawImage(canvas, 0, 0, small.width, small.height);
      bctx.imageSmoothingEnabled = true;
      bctx.imageSmoothingQuality = "high";
      bctx.drawImage(small, 0, 0, w, h);

      const imageData = ctx.getImageData(0, 0, w, h);
      const blurData = bctx.getImageData(0, 0, w, h).data;
      // 分行处理并让出主线程：整页逐像素在手机上是几百毫秒级，
      // 一口气算完会卡翻页/滚动动画
      const ROWS_PER_CHUNK = 160;
      for (let y = 0; y < h; y += ROWS_PER_CHUNK) {
        denoiseSharpen(
          imageData.data,
          blurData,
          level,
          y,
          Math.min(h, y + ROWS_PER_CHUNK),
          w,
        );
        if (y + ROWS_PER_CHUNK < h) {
          await new Promise((r) => window.setTimeout(r, 0));
        }
      }
      ctx.putImageData(imageData, 0, 0);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.95),
      );
      if (!blob) return null;
      return URL.createObjectURL(blob);
    } catch {
      return null;
    }
  })();
  enhanceCache.set(key, task);
  // LRU 淘汰：结果是整页 object URL，不设上限会把内存吃光
  while (enhanceCache.size > ENHANCE_CACHE_MAX) {
    const oldest = enhanceCache.keys().next().value;
    if (oldest === undefined || oldest === key) break;
    const evicted = enhanceCache.get(oldest);
    enhanceCache.delete(oldest);
    void evicted?.then((u) => {
      if (u) URL.revokeObjectURL(u);
    });
  }
  // 失败不长期缓存，下次翻回来再试
  void task.then((v) => {
    if (v === null && enhanceCache.get(key) === task) enhanceCache.delete(key);
  });
  return task;
}
