import { resolveImageUrl } from "./platform";

/**
 * 封面主色提取（书架 3D 背景、阅读器目录弹层共用）。
 * 返回 "r, g, b" 字符串，可直接拼 rgba(...)；失败返回 ""，调用方回退风格色。
 * 按 coverUrl 缓存结果（含失败），并发请求去重，避免重复解码。
 */
const cache = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();

export function extractCoverRgb(coverUrl: string | undefined): Promise<string> {
  if (!coverUrl) return Promise.resolve("");
  const cached = cache.get(coverUrl);
  if (cached !== undefined) return Promise.resolve(cached);
  const existing = inflight.get(coverUrl);
  if (existing) return existing;
  const task = (async () => {
    try {
      const rgb = await sampleCover(coverUrl);
      cache.set(coverUrl, rgb);
      return rgb;
    } catch {
      cache.set(coverUrl, "");
      return "";
    } finally {
      inflight.delete(coverUrl);
    }
  })();
  inflight.set(coverUrl, task);
  return task;
}

async function sampleCover(coverUrl: string): Promise<string> {
  const url = await resolveImageUrl(coverUrl);
  const img = new Image();
  img.crossOrigin = "anonymous";
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("cover load failed"));
    img.src = url;
  });
  const canvas = document.createElement("canvas");
  canvas.width = 24;
  canvas.height = 32;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("no 2d context");
  ctx.drawImage(img, 0, 0, 24, 32);
  const data = ctx.getImageData(0, 0, 24, 32).data; // 跨域污染时抛错 -> 回退
  let r = 0, g = 0, b = 0, w = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [pr, pg, pb, pa] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
    if (pa < 200) continue;
    const max = Math.max(pr, pg, pb), min = Math.min(pr, pg, pb);
    const sat = max === 0 ? 0 : (max - min) / max;
    if (sat < 0.16) continue; // 白底/灰黑像素不参与，避免主色被拉灰
    const weight = sat * sat * 6 + sat; // 饱和度平方加权，蓝天这类鲜艳色占主导
    r += pr * weight; g += pg * weight; b += pb * weight; w += weight;
  }
  if (!w) throw new Error("no pixels");
  // 提饱和 + 亮度拉到中明区，晕染更鲜亮不发灰
  let [hr, hg, hb] = [r / w / 255, g / w / 255, b / w / 255];
  const mx = Math.max(hr, hg, hb), mn = Math.min(hr, hg, hb);
  let h = 0;
  const d = mx - mn;
  if (d) {
    if (mx === hr) h = ((hg - hb) / d) % 6;
    else if (mx === hg) h = (hb - hr) / d + 2;
    else h = (hr - hg) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  let l = (mx + mn) / 2;
  let sat2 = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  sat2 = Math.min(0.85, sat2 * 1.45 + 0.08);
  l = Math.min(0.62, Math.max(0.46, l));
  const c2 = (1 - Math.abs(2 * l - 1)) * sat2;
  const x = c2 * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c2 / 2;
  const seg = Math.floor(h / 60) % 6;
  const trip = [[c2, x, 0], [x, c2, 0], [0, c2, x], [0, x, c2], [x, 0, c2], [c2, 0, x]][seg];
  return trip.map((v) => Math.round((v + m) * 255)).join(", ");
}
