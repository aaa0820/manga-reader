/**
 * 分镜检测（Guided View）+ 气泡放大（Bubble Zoom）的图像分析。
 *
 * 全部前端 canvas 完成，不依赖模型：
 * - 分镜：把页面缩到 ~400px 宽做二值化（与边框主色差异大的像素算「墨」），
 *   再递归 XY-cut——在区域内找贯穿整宽/整高的空白沟（行/列墨迹占比≈0），
 *   沿最宽的沟切开递归，直到切不动为止，叶子即格子。
 *   白沟、黑沟（边框主色自动判定）都能切；满幅出血、格子重叠、
 *   无边框页切不出 ≥2 格时返回空数组，阅读器回退整页显示。
 * - 气泡：点按处对非墨像素做洪水填充。对话气泡内腔被描边围住，
 *   填充区域有限且不漫到页边；点在背景/画面上填充会漫满整页被拒绝。
 *
 * 像素读取走 platform.imageDataUrl（Rust 读缓存转 data URL），
 * asset 协议无 CORS 头、直接画 <img> 会污染 canvas，这是唯一可读通道。
 * 分析结果按原图 URL 缓存（墨迹图 + 格子），翻回上一页/点气泡不重算。
 */
import { imageDataUrl } from "./platform";

/** 归一化矩形（0~1，相对原图宽高） */
export interface PanelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface PageAnalysis {
  w: number;
  h: number;
  /** 1 = 墨（与页面底色差异大），0 = 空白 */
  ink: Uint8Array;
  /** 未排序的格子（归一化），<2 表示检测失败回退整页 */
  panels: PanelRect[];
}

const ANALYSIS_WIDTH = 400;
const ANALYSIS_MAX_HEIGHT = 1400;
const cache = new Map<string, Promise<PageAnalysis | null>>();
const CACHE_MAX = 24;

/* ---------- 二值化 ---------- */

/**
 * 边框主色作底色：漫画页边距/沟槽基本是纯白或纯黑，
 * 取四边像素分桶众数的平均色；与底色色距大的像素算墨。
 * 彩漫靠色距也能分（饱和色离白底远），灰度网点与白底色距小会被当空白——
 * 这正是想要的：网点背景不该堵住空白沟判定。
 */
export function binarizePage(data: Uint8ClampedArray, w: number, h: number): Uint8Array {
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  const sample = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    if (data[i + 3] < 10) return;
    const key = ((data[i] >> 5) << 6) | ((data[i + 1] >> 5) << 3) | (data[i + 2] >> 5);
    const cur = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    cur.n++;
    cur.r += data[i];
    cur.g += data[i + 1];
    cur.b += data[i + 2];
    buckets.set(key, cur);
  };
  for (let x = 0; x < w; x += 2) { sample(x, 0); sample(x, h - 1); }
  for (let y = 0; y < h; y += 2) { sample(0, y); sample(w - 1, y); }
  let bg = { r: 255, g: 255, b: 255 };
  let best = -1;
  for (const v of buckets.values()) {
    if (v.n > best) { best = v.n; bg = { r: v.r / v.n, g: v.g / v.n, b: v.b / v.n }; }
  }
  const ink = new Uint8Array(w * h);
  // 色距阈值：JPEG 噪点/浅网点在 30 以内，描边文字通常 >100
  const TH2 = 48 * 48;
  for (let p = 0, i = 0; p < w * h; p++, i += 4) {
    if (data[i + 3] < 10) continue;
    const dr = data[i] - bg.r, dg = data[i + 1] - bg.g, db = data[i + 2] - bg.b;
    if (dr * dr + dg * dg + db * db > TH2) ink[p] = 1;
  }
  return ink;
}

/* ---------- XY-cut 分镜 ---------- */

interface Box { x0: number; y0: number; x1: number; y1: number }

/** 把区域收缩到墨迹包围盒；全空白返回 null */
function trimToInk(ink: Uint8Array, w: number, box: Box): Box | null {
  let { x0, y0, x1, y1 } = box;
  const rowHasInk = (y: number) => {
    for (let x = x0; x < x1; x++) if (ink[y * w + x]) return true;
    return false;
  };
  const colHasInk = (x: number) => {
    for (let y = y0; y < y1; y++) if (ink[y * w + x]) return true;
    return false;
  };
  while (y0 < y1 && !rowHasInk(y0)) y0++;
  while (y1 > y0 && !rowHasInk(y1 - 1)) y1--;
  while (x0 < x1 && !colHasInk(x0)) x0++;
  while (x1 > x0 && !colHasInk(x1 - 1)) x1--;
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : null;
}

/**
 * 在区域内找最宽的空白沟带。horizontal=true 找横沟（整行近空白），
 * 返回沟带 [start, end)（分析图坐标）；沟太窄或切出的块太小则不算。
 * 近空白容忍少量墨迹：气泡尾巴、拟声词偶尔探进沟里，不该堵死切分。
 */
function findGutter(
  ink: Uint8Array, w: number, h: number, box: Box, horizontal: boolean,
): [number, number] | null {
  const span = horizontal ? box.x1 - box.x0 : box.y1 - box.y0;
  const from = horizontal ? box.y0 : box.x0;
  const to = horizontal ? box.y1 : box.x1;
  const pageSpan = horizontal ? h : w;
  const minGutter = Math.max(3, Math.round(pageSpan * 0.007));
  const minPart = Math.max(10, Math.round(pageSpan * 0.035));
  const maxInk = Math.max(1, Math.floor(span * 0.004));
  let bestBand: [number, number] | null = null;
  let runStart = -1;
  for (let p = from; p <= to; p++) {
    let blank = false;
    if (p < to) {
      let count = 0;
      if (horizontal) {
        for (let x = box.x0; x < box.x1 && count <= maxInk; x++) count += ink[p * w + x];
      } else {
        for (let y = box.y0; y < box.y1 && count <= maxInk; y++) count += ink[y * w + p];
      }
      blank = count <= maxInk;
    }
    if (blank && runStart < 0) runStart = p;
    if (!blank && runStart >= 0) {
      const band: [number, number] = [runStart, p];
      const wideEnough = band[1] - band[0] >= minGutter;
      const partsBigEnough = band[0] - from >= minPart && to - band[1] >= minPart;
      if (wideEnough && partsBigEnough &&
          (!bestBand || band[1] - band[0] > bestBand[1] - bestBand[0])) {
        bestBand = band;
      }
      runStart = -1;
    }
  }
  return bestBand;
}

function xyCut(ink: Uint8Array, w: number, h: number, box: Box, depth: number, out: Box[]) {
  const trimmed = trimToInk(ink, w, box);
  if (!trimmed) return;
  if (depth < 6 && out.length < 30) {
    // 先横切（行间沟通常最宽），切不动再竖切
    const hg = findGutter(ink, w, h, trimmed, true);
    if (hg) {
      xyCut(ink, w, h, { ...trimmed, y1: hg[0] }, depth + 1, out);
      xyCut(ink, w, h, { ...trimmed, y0: hg[1] }, depth + 1, out);
      return;
    }
    const vg = findGutter(ink, w, h, trimmed, false);
    if (vg) {
      xyCut(ink, w, h, { ...trimmed, x1: vg[0] }, depth + 1, out);
      xyCut(ink, w, h, { ...trimmed, x0: vg[1] }, depth + 1, out);
      return;
    }
  }
  out.push(trimmed);
}

export function detectPanelsInInk(ink: Uint8Array, w: number, h: number): PanelRect[] {
  const boxes: Box[] = [];
  xyCut(ink, w, h, { x0: 0, y0: 0, x1: w, y1: h }, 0, boxes);
  const padX = w * 0.012, padY = h * 0.008;
  const panels = boxes
    .filter((b) => (b.x1 - b.x0) / w >= 0.05 && (b.y1 - b.y0) / h >= 0.03)
    .map((b) => {
      const x = Math.max(0, b.x0 - padX) / w;
      const y = Math.max(0, b.y0 - padY) / h;
      return {
        x,
        y,
        w: Math.min(1, (b.x1 + padX) / w) - x,
        h: Math.min(1, (b.y1 + padY) / h) - y,
      };
    });
  if (panels.length < 2) return [];
  // 一格几乎占满整页 = 没切开（满幅/出血页），回退整页
  if (panels.some((p) => p.w * p.h > 0.92)) return [];
  return panels;
}

/** 阅读顺序：按纵向重叠分组（行），行内按方向排（日漫右到左） */
export function sortPanels(panels: PanelRect[], rtl: boolean): PanelRect[] {
  const rows: PanelRect[][] = [];
  for (const p of [...panels].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows.find((r) => {
      const top = Math.min(...r.map((q) => q.y));
      const bottom = Math.max(...r.map((q) => q.y + q.h));
      const overlap = Math.min(bottom, p.y + p.h) - Math.max(top, p.y);
      return overlap > Math.min(p.h, bottom - top) * 0.4;
    });
    if (row) row.push(p);
    else rows.push([p]);
  }
  return rows.flatMap((r) => r.sort((a, b) => (rtl ? b.x - a.x : a.x - b.x)));
}

/* ---------- 气泡洪水填充 ---------- */

export function findBubbleInInk(
  ink: Uint8Array, w: number, h: number, nx: number, ny: number,
): PanelRect | null {
  let sx = Math.min(w - 1, Math.max(0, Math.floor(nx * w)));
  let sy = Math.min(h - 1, Math.max(0, Math.floor(ny * h)));
  // 点在文字笔画上时就近找空白种子（螺旋式扩圈，半径上限约 3% 页宽）
  if (ink[sy * w + sx]) {
    let found = false;
    const maxR = Math.max(6, Math.round(w * 0.03));
    for (let r = 1; r <= maxR && !found; r++) {
      for (let dy = -r; dy <= r && !found; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const x = sx + dx, y = sy + dy;
          if (x < 0 || y < 0 || x >= w || y >= h) continue;
          if (!ink[y * w + x]) { sx = x; sy = y; found = true; break; }
        }
      }
    }
    if (!found) return null;
  }
  const seen = new Uint8Array(w * h);
  const stack = [sy * w + sx];
  seen[sy * w + sx] = 1;
  let count = 0;
  let minX = sx, maxX = sx, minY = sy, maxY = sy;
  const touch = { l: false, r: false, t: false, b: false };
  const cap = w * h * 0.3;
  while (stack.length) {
    const p = stack.pop()!;
    count++;
    if (count > cap) return null; // 漫出去了，不是气泡内腔
    const x = p % w, y = (p / w) | 0;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (x === 0) touch.l = true;
    if (x === w - 1) touch.r = true;
    if (y === 0) touch.t = true;
    if (y === h - 1) touch.b = true;
    if (x > 0 && !seen[p - 1] && !ink[p - 1]) { seen[p - 1] = 1; stack.push(p - 1); }
    if (x < w - 1 && !seen[p + 1] && !ink[p + 1]) { seen[p + 1] = 1; stack.push(p + 1); }
    if (y > 0 && !seen[p - w] && !ink[p - w]) { seen[p - w] = 1; stack.push(p - w); }
    if (y < h - 1 && !seen[p + w] && !ink[p + w]) { seen[p + w] = 1; stack.push(p + w); }
  }
  const bw = (maxX - minX + 1) / w;
  const bh = (maxY - minY + 1) / h;
  const touchSides = [touch.l, touch.r, touch.t, touch.b].filter(Boolean).length;
  // 背景填充会贴满多边；气泡被页边裁掉最多贴一边
  if (touchSides >= 2) return null;
  if (bw < 0.03 || bw > 0.75 || bh < 0.02 || bh > 0.55) return null;
  if (count / ((maxX - minX + 1) * (maxY - minY + 1)) < 0.3) return null;
  const padX = w * 0.015, padY = h * 0.01;
  const x = Math.max(0, minX - padX) / w;
  const y = Math.max(0, minY - padY) / h;
  return {
    x,
    y,
    w: Math.min(1, (maxX + 1 + padX) / w) - x,
    h: Math.min(1, (maxY + 1 + padY) / h) - y,
  };
}

/* ---------- 加载与缓存 ---------- */

async function analyze(url: string, headers: Record<string, unknown>): Promise<PageAnalysis | null> {
  try {
    const dataUrl = await imageDataUrl(url, headers);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      const timer = window.setTimeout(() => reject(new Error("timeout")), 15000);
      el.onload = () => { window.clearTimeout(timer); resolve(el); };
      el.onerror = () => { window.clearTimeout(timer); reject(new Error("load failed")); };
      el.src = dataUrl;
    });
    if (!img.naturalWidth || !img.naturalHeight) return null;
    const scale = Math.min(
      ANALYSIS_WIDTH / img.naturalWidth,
      ANALYSIS_MAX_HEIGHT / img.naturalHeight,
      1,
    );
    const w = Math.max(2, Math.round(img.naturalWidth * scale));
    const h = Math.max(2, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    const ink = binarizePage(data, w, h);
    return { w, h, ink, panels: detectPanelsInInk(ink, w, h) };
  } catch {
    return null;
  }
}

function getAnalysis(url: string, headers: Record<string, unknown>): Promise<PageAnalysis | null> {
  let p = cache.get(url);
  if (!p) {
    p = analyze(url, headers);
    cache.set(url, p);
    if (cache.size > CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined && oldest !== url) cache.delete(oldest);
    }
    // 失败不长期缓存：网络恢复后下次进页可重试
    void p.then((r) => { if (!r && cache.get(url) === p) cache.delete(url); });
  }
  return p;
}

/** 检测一页的格子（已按阅读方向排序）；空数组 = 回退整页 */
export async function detectPagePanels(
  url: string,
  headers: Record<string, unknown>,
  rtl: boolean,
): Promise<PanelRect[]> {
  const a = await getAnalysis(url, headers);
  return a ? sortPanels(a.panels, rtl) : [];
}

/** 点按处（归一化坐标）若在对话气泡内，返回气泡矩形；否则 null */
export async function findBubbleAt(
  url: string,
  headers: Record<string, unknown>,
  nx: number,
  ny: number,
): Promise<PanelRect | null> {
  const a = await getAnalysis(url, headers);
  return a ? findBubbleInInk(a.ink, a.w, a.h, nx, ny) : null;
}
