/**
 * 源声明的图片改写（Venera onImageLoad 的 onResponse / modifyImage /
 * descrambleNum）。onResponse 是字节变换（加密图解密），在像素改写
 * 之前执行；封面通道的 onResponse 在 platform.resolveImageUrl。
 *
 * 典型场景：禁漫类站点正文图被切成横条乱序下发，源在 onImageLoad 里
 * 逐图声明条带数（descrambleNum）或 modifyImage 脚本，宿主取图后
 * 解码、按条带逆序重排再编码，阅读/下载校验/分享/AI 翻译看到的
 * 都是解扰后的图。保存单页与 CBZ 导出在 Rust 侧用同一条带算法
 * （descrambleNum）；只有脚本没有条带数的源，保存/CBZ 走前端
 * 改写后落盘（save_binary_file）。
 *
 * 通用实现，不写死任何源 key：凡 PageImage 带 modifyImage 脚本或
 * descrambleNum>1 都生效。GIF 直通（canvas 会冻成首帧，源也不会
 * 对动图声明解扰）；封面不经过这里，不改。
 *
 * 性能：改写并发上限 2、结果 object URL LRU 缓存（键带条带数/
 * 脚本哈希/目标宽），大图（960x2249 级）canvas drawImage 条带
 * 拷贝是 GPU/合成器活，不逐像素算；失败抛错由调用方回退原图。
 */
import {
  applyOnResponse, fetchImageBytes, imageDataUrl, imageMimeOf, resolveImageUrl,
} from "./platform";
import type { PageImage } from "./types";

export interface ImageModifySpec {
  modifyImage?: string;
  descrambleNum?: number;
}

export function modifySpecOf(page: PageImage): ImageModifySpec {
  return { modifyImage: page.modifyImage, descrambleNum: page.descrambleNum };
}

function isGifUrl(url: string): boolean {
  return /\.gif($|[?#])/i.test(url);
}

/**
 * 这页是否需要改写。onResponse 字节变换（加密图解密）最先执行，
 * GIF 也不豁免；条带解扰/脚本改写对 GIF 直通（canvas 冻首帧）。
 */
export function needsImageModify(page: PageImage): boolean {
  if (page.onResponse) return true;
  if (isGifUrl(page.url)) return false;
  return (page.descrambleNum ?? 0) > 1 || !!page.modifyImage?.trim();
}

/** 是否有像素级改写（条带/脚本），与 onResponse 字节变换区分。 */
function needsPixelModify(page: PageImage): boolean {
  if (isGifUrl(page.url)) return false;
  return (page.descrambleNum ?? 0) > 1 || !!page.modifyImage?.trim();
}

/**
 * 条带切分（与禁漫 modifyImage 脚本同公式）：等高条带，
 * 高度余数并入最后一条。返回每条的 [start, end) 纵坐标。
 */
export function stripBlocks(height: number, num: number): { start: number; end: number }[] {
  const blockSize = Math.floor(height / num);
  const remainder = height % num;
  const blocks: { start: number; end: number }[] = [];
  for (let i = 0; i < num; i++) {
    const start = i * blockSize;
    const end = start + blockSize + (i === num - 1 ? remainder : 0);
    blocks.push({ start, end });
  }
  return blocks;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const timer = window.setTimeout(() => reject(new Error("图片解码超时")), 20000);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error("图片解码失败"));
    };
    img.src = src;
  });
}

/**
 * Venera modifyImage 脚本的 Image shim：脚本拿到的是带
 * width/height 的图对象，用 Image.empty(w,h) 建画布、
 * fillImageRangeAt(dx,dy,src,sx,sy,w,h) 把源图区域贴过来，
 * 最后 return 结果图。内部就是一张 canvas。
 */
class ShimImage {
  width: number;
  height: number;
  canvas: HTMLCanvasElement;
  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.width = canvas.width;
    this.height = canvas.height;
  }
  static empty(width: number, height: number): ShimImage {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    return new ShimImage(canvas);
  }
  fillImageRangeAt(
    dx: number,
    dy: number,
    src: ShimImage,
    sx: number,
    sy: number,
    w: number,
    h: number,
  ): void {
    const ctx = this.canvas.getContext("2d");
    if (!ctx || !src?.canvas) return;
    ctx.drawImage(src.canvas, sx, sy, w, h, dx, dy, w, h);
  }
}

function canvasOf(img: HTMLImageElement): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 不可用");
  ctx.drawImage(img, 0, 0);
  return canvas;
}

/** 按条带数逆序重排（descrambleNum 直排路径）。 */
function descrambleCanvas(source: HTMLCanvasElement, num: number): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = source.width;
  out.height = source.height;
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("canvas 不可用");
  const blocks = stripBlocks(source.height, num);
  let y = 0;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const { start, end } = blocks[i];
    const h = end - start;
    if (h > 0) ctx.drawImage(source, 0, start, source.width, h, 0, y, source.width, h);
    y += h;
  }
  return out;
}

/** 执行源的 modifyImage 脚本（通用路径，兼容其他 Venera 源）。 */
function runModifyScript(source: HTMLCanvasElement, script: string): HTMLCanvasElement {
  // 脚本形态：`let modifyImage = (image) => {...}`（Venera 约定），
  // 也容忍直接给函数表达式。Image 全局换成 shim。
  const factory = new Function(
    "Image",
    `"use strict";\n${script}\nreturn typeof modifyImage === "function" ? modifyImage : null;`,
  ) as (imageClass: typeof ShimImage) => ((image: ShimImage) => ShimImage) | null;
  const fn = factory(ShimImage);
  if (!fn) throw new Error("modifyImage 脚本没有定义 modifyImage 函数");
  const result = fn(new ShimImage(source));
  if (!result?.canvas || !result.width || !result.height) {
    throw new Error("modifyImage 脚本返回了无效图片");
  }
  return result.canvas;
}

function downscale(canvas: HTMLCanvasElement, maxWidth?: number): HTMLCanvasElement {
  if (!maxWidth || canvas.width <= maxWidth) return canvas;
  const scale = maxWidth / canvas.width;
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(canvas.width * scale));
  out.height = Math.max(1, Math.round(canvas.height * scale));
  const ctx = out.getContext("2d");
  if (!ctx) return canvas;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(canvas, 0, 0, out.width, out.height);
  return out;
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("图片编码失败"))),
      mime,
      0.95,
    );
  });
}

function outputMime(dataUrl: string): string {
  // PNG 保留透明通道；其余（webp/jpg 等）转 JPEG，体积与兼容性均衡
  return dataUrl.startsWith("data:image/png") ? "image/png" : "image/jpeg";
}

/**
 * 改写一张 data URL 图片，返回 Blob。descrambleNum 优先直排
 * （快且与 Rust 保存/CBZ 同算法），没有条带数才跑脚本。
 * GIF / 无声明原样返回原图 Blob。
 */
export async function modifyImageBlob(
  dataUrl: string,
  spec: ImageModifySpec,
  maxWidth?: number,
): Promise<Blob> {
  if (dataUrl.startsWith("data:image/gif")) {
    return (await fetch(dataUrl)).blob();
  }
  const img = await loadImage(dataUrl);
  if (!img.naturalWidth || !img.naturalHeight) throw new Error("图片尺寸无效");
  const source = canvasOf(img);
  let result: HTMLCanvasElement;
  if ((spec.descrambleNum ?? 0) > 1) {
    result = descrambleCanvas(source, Math.floor(spec.descrambleNum!));
  } else if (spec.modifyImage?.trim()) {
    result = runModifyScript(source, spec.modifyImage);
  } else {
    result = source;
  }
  return canvasToBlob(downscale(result, maxWidth), outputMime(dataUrl));
}

/* ---------- 并发闸 + 结果缓存 ---------- */

let running = 0;
const waiters: (() => void)[] = [];
async function withModifySlot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 2) await new Promise<void>((r) => waiters.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiters.shift()?.();
  }
}

function specKey(page: PageImage): string {
  const script = page.modifyImage ?? "";
  let h = 0;
  for (let i = 0; i < script.length; i += 31) h = (h * 33 + script.charCodeAt(i)) | 0;
  return `${page.onResponse ? 1 : 0}|${page.descrambleNum ?? 0}|${script.length}:${h}`;
}

/**
 * 取一页的原始图片 Blob：有 onResponse 时取原始字节（密文）
 * 在 JS 侧变换；没有时走 imageDataUrl（Rust 缓存原图）。
 * 变换结果校验图片魔数，非图片抛错不显示坏图。
 */
async function pageRawBlob(page: PageImage): Promise<Blob> {
  if (page.onResponse) {
    const raw = await fetchImageBytes(page.url, page.headers ?? {});
    const plain = await applyOnResponse(page.onResponse, raw);
    return new Blob([plain as BlobPart], { type: imageMimeOf(plain) });
  }
  const dataUrl = await imageDataUrl(page.url, page.headers ?? {});
  return (await fetch(dataUrl)).blob();
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("图片读取失败"));
    reader.readAsDataURL(blob);
  });
}

const objectUrlCache = new Map<string, Promise<string>>();
const OBJECT_URL_CACHE_MAX = 48;

/**
 * 阅读页取图：无改写声明走原通道（Rust 缓存+降采样）；
 * 有声明则取原图 data URL（命中 Rust 磁盘缓存，离线可读）、
 * 改写后转 object URL。失败抛错，调用方回退原图并提示。
 */
export function resolvePageImageUrl(
  page: PageImage,
  maxWidth?: number,
  strict = false,
): Promise<string> {
  if (!needsImageModify(page)) {
    return resolveImageUrl(page.url, page.headers, maxWidth, strict);
  }
  const key = `${page.url}|${maxWidth ?? 0}|${specKey(page)}`;
  const hit = objectUrlCache.get(key);
  if (hit) {
    objectUrlCache.delete(key);
    objectUrlCache.set(key, hit);
    return hit;
  }
  const task = withModifySlot(async () => {
    const rawBlob = await pageRawBlob(page);
    // 只有 onResponse 变换、无像素改写：变换后原图直出，
    // 不经 canvas 重编码（保画质/动图）；有条带/脚本才改写，
    // maxWidth 降采样在改写时一并做。
    if (!needsPixelModify(page)) return URL.createObjectURL(rawBlob);
    const dataUrl = await blobToDataUrl(rawBlob);
    const blob = await modifyImageBlob(dataUrl, modifySpecOf(page), maxWidth);
    return URL.createObjectURL(blob);
  });
  objectUrlCache.set(key, task);
  while (objectUrlCache.size > OBJECT_URL_CACHE_MAX) {
    const oldest = objectUrlCache.keys().next().value;
    if (oldest === undefined || oldest === key) break;
    const evicted = objectUrlCache.get(oldest);
    objectUrlCache.delete(oldest);
    void evicted?.then((u) => URL.revokeObjectURL(u)).catch(() => undefined);
  }
  // 失败不长期缓存，下次翻回来再试
  void task.catch(() => {
    if (objectUrlCache.get(key) === task) objectUrlCache.delete(key);
  });
  return task;
}

/** 改写后的整页 Blob（分享/保存脚本型源/CBZ 前端打包/下载落盘用）。 */
export async function pageImageBlob(page: PageImage): Promise<Blob> {
  const rawBlob = await pageRawBlob(page);
  if (!needsPixelModify(page)) return rawBlob;
  const dataUrl = await blobToDataUrl(rawBlob);
  return withModifySlot(() => modifyImageBlob(dataUrl, modifySpecOf(page)));
}

/** 改写后的 data URL（AI 翻译/画质增强/智能暗色取像素用）。 */
export async function pageImageDataUrl(page: PageImage): Promise<string> {
  const blob = await pageImageBlob(page);
  return blobToDataUrl(blob);
}
