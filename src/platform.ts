/**
 * 平台层：同一套前端代码跑在 Tauri（安卓/桌面）和普通浏览器（预览）里。
 *
 * Tauri 环境下，网络请求走 Rust 核心命令 http_get（可带自定义请求头，
 * 解决防盗链），图片走 cache_image 落盘缓存；浏览器环境自动降级为
 * 普通 fetch / 直连图片 URL。
 */

import { lookupImageConfig, type ImageOnResponse } from "./imageConfig";

interface TauriWindow extends Window {
  __TAURI_INTERNALS__?: unknown;
}

export const isTauri =
  typeof window !== "undefined" &&
  (window as TauriWindow).__TAURI_INTERNALS__ !== undefined;

export const isAndroid =
  typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

/** Promise 超时（换源/最新/搜索共用一份，原三处各抄一份） */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("请求超时")), ms);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

async function invoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

/** 本地漫画等模块调用 Rust 命令的统一入口（浏览器预览直接抛错）。 */
export async function tauriInvoke<T>(
  cmd: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  if (!isTauri) throw new Error("本地漫画需要在 App 内使用");
  return invoke<T>(cmd, args);
}

/** 本地漫画图片 URL：local://<bookId>/pages/c000/p0001.jpg */
export const LOCAL_URL_PREFIX = "local://";
export function isLocalUrl(url: string): boolean {
  return url.startsWith(LOCAL_URL_PREFIX);
}
export function localRel(url: string): string {
  return url.slice(LOCAL_URL_PREFIX.length);
}

export interface HttpResponse {
  status: number;
  body: string;
  headers?: Record<string, string>;
}

/**
 * headers 规范化：源插件可能传非字符串值（数字、数组，甚至未 await 的
 * Promise），直接传给 Rust 会在反序列化时报
 * "invalid type: map, expected a string"。统一转成字符串、过滤空值。
 */
export async function normalizeHeaders(
  headers: Record<string, unknown> = {},
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [name, raw] of Object.entries(headers ?? {})) {
    if (!name.trim()) continue;
    let value: unknown = raw;
    if (value != null && typeof (value as { then?: unknown }).then === "function") {
      value = await (value as Promise<unknown>).catch(() => null);
    }
    if (value == null) continue;
    if (Array.isArray(value)) value = value.filter((v) => v != null).join(", ");
    else if (typeof value === "object") value = JSON.stringify(value);
    const s = String(value).trim();
    if (s) out[name] = s;
  }
  return out;
}

/**
 * 通用请求（源插件用）：任意方法 + 文本 body，返回状态/响应头/body。
 * timeoutMs 可选：默认走 Rust 客户端 30 秒；AI 翻译等慢接口传更长。
 */
export async function httpRequest(
  method: string,
  url: string,
  headers: Record<string, unknown> = {},
  body?: string,
  options: { timeoutMs?: number } = {},
): Promise<HttpResponse> {
  const h = await normalizeHeaders(headers);
  if (isTauri) {
    return invoke<HttpResponse>("http_request", {
      method,
      url,
      headers: h,
      body: body ?? null,
      timeoutSecs: options.timeoutMs
        ? Math.min(300, Math.max(5, Math.round(options.timeoutMs / 1000)))
        : null,
    });
  }
  const controller = options.timeoutMs ? new AbortController() : undefined;
  const timer = controller
    ? window.setTimeout(() => controller.abort(), options.timeoutMs)
    : undefined;
  try {
    const res = await fetch(url, { method, headers: h, body, signal: controller?.signal });
    const respHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => (respHeaders[k] = v));
    return { status: res.status, body: await res.text(), headers: respHeaders };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      throw new Error(`请求超时（${Math.round((options.timeoutMs ?? 0) / 1000)} 秒）`);
    }
    throw e;
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * 安卓原生网络栈请求（HttpURLConnection，BoringSSL/Conscrypt TLS）。
 * Cloudflare 的 cf_clearance 绑 UA+IP，也看 TLS 指纹：Rust rustls 的
 * JA3 与 Chrome 差太远，带 cf_clearance 也可能 403（哔哩轻小说真机）。
 * 带验证 cookie 的书源请求走这条，与 WebView 同属安卓原生栈。
 * 非 Tauri/失败时抛错，调用方回退 httpRequest。
 */
export async function nativeHttpRequest(
  method: string,
  url: string,
  headers: Record<string, unknown> = {},
  body?: string,
): Promise<HttpResponse> {
  if (!isTauri) throw new Error("原生通道仅 App 内可用");
  const h = await normalizeHeaders(headers);
  return invoke<HttpResponse>("plugin:apk-installer|web_fetch", {
    payload: { method, url, headers: h, body: body ?? null },
  });
}

/** GET 请求，可带自定义头。Tauri 下由 Rust 代抓，浏览器下用 fetch。 */
export async function httpGet(
  url: string,
  headers: Record<string, unknown> = {},
): Promise<HttpResponse> {
  const h = await normalizeHeaders(headers);
  if (isTauri) {
    return invoke<HttpResponse>("http_get", { url, headers: h });
  }
  const res = await fetch(url, { headers: h });
  const respHeaders: Record<string, string> = {};
  res.headers.forEach((v, k) => (respHeaders[k] = v));
  return { status: res.status, body: await res.text(), headers: respHeaders };
}


/**
 * 把图片 URL 换成可直接给 <img> 用的地址。
 * Tauri 下先让 Rust 把图片缓存到本地，再用 asset 协议显示；
 * 失败或浏览器环境则原样返回（data: URI 直接返回）。
 * maxWidth 给定时 Rust 返回降采样变体（阅读页滑动流畅用），
 * 原图仍完整落盘，离线/保存/取色不受影响。
 */
/** 同一 URL 的并发请求合并，避免列表页多图重复下载 */
const inflight = new Map<string, Promise<string>>();
/** onResponse 变换封面的 object URL 缓存（LRU 64） */
const transformedCoverCache = new Map<string, Promise<string>>();

/**
 * 带 cf_clearance 的请求强制用网页登录 WebView 的实际 UA：
 * cf_clearance 绑 UA+IP，源 header 自拼的桌面 UA 与安卓 WebView
 * 过验证时的 UA 不一致，cookie 拿回来也 403；与桌面 UA 配套的
 * sec-ch-ua*（含 platform=Windows）一并删，免得与移动 UA 矛盾。
 * 无 cf_clearance 或没保存 WebView UA 时原样返回。
 */
export function applyWebLoginUa(
  headers: Record<string, string>, cookie: string, webLoginUa?: string,
): Record<string, string> {
  if (!webLoginUa || !/(^|;\s*)cf_clearance=/.test(cookie)) return headers;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const lk = k.toLowerCase();
    if (lk === "user-agent" || lk.startsWith("sec-ch-ua")) continue;
    out[k] = v;
  }
  out["User-Agent"] = webLoginUa;
  return out;
}

const APP_UA =
  "MangaReader/1.0.0 (open-source manga reader; +https://github.com/aaa0820/yomari)";

/**
 * MangaDex 图片域名（uploads 封面、at-home 章节图）会把浏览器样式
 * UA 当机器人拦截：302 跳挑战页。Rust 默认桌面 Chrome UA 和 WebView
 * 直连都会中招，封面全裂。调用方没自设 UA 时，给这些域名补应用 UA。
 * 在通道层做，书架/历史里存的旧封面 URL 也能救回来。
 */
function withImageUa(url: string, h: Record<string, string>): Record<string, string> {
  if (Object.keys(h).some((k) => k.toLowerCase() === "user-agent")) return h;
  try {
    const host = new URL(url).hostname;
    if (host === "mangadex.org" || host.endsWith(".mangadex.org") || host.endsWith(".mangadex.network")) {
      return { ...h, "User-Agent": APP_UA };
    }
  } catch {
    /* URL 不合法时原样交给 Rust 报错 */
  }
  return h;
}

/**
 * 查源注册的图片配置（onThumbnailLoad 的防盗链头/改写 URL）。
 * 调用方自带 headers 时以调用方为准（阅读页已带 onImageLoad 的头），
 * 只在没带时补注册表里的；改写 URL 始终生效。
 * 协议相对 URL（//host/...）补 https，源站 HTML 里很常见。
 */
function withRegisteredConfig(
  url: string,
  headers: Record<string, unknown>,
): { url: string; headers: Record<string, unknown>; onResponse?: ImageOnResponse } {
  let u = url.startsWith("//") ? `https:${url}` : url;
  const cfg = lookupImageConfig(url) ?? lookupImageConfig(u);
  if (!cfg) return { url: u, headers };
  if (cfg.url) u = cfg.url.startsWith("//") ? `https:${cfg.url}` : cfg.url;
  const hasOwn = Object.keys(headers ?? {}).length > 0;
  return {
    url: u,
    headers: hasOwn ? headers : (cfg.headers ?? headers),
    onResponse: cfg.onResponse,
  };
}

/** 按文件头魔数猜图片 MIME；不是图片返回空串。 */
export function imageMimeOf(b: Uint8Array): string {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "image/gif";
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) return "image/webp";
  if (b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return "image/avif";
  if (b.length >= 2 && b[0] === 0x42 && b[1] === 0x4d) return "image/bmp";
  return "";
}

function base64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function bytesToBase64(bytes: Uint8Array): Promise<string> {
  return blobToBase64(new Blob([bytes as BlobPart]));
}

/**
 * 取图片原始字节（不校验是不是图片）：加密图源的密文过不了
 * Rust cache_image 的魔数校验，onResponse 变换前必须走这里。
 * Tauri 下 Rust 代抓（带防盗链头、限并发、403 退避与 cache_image
 * 同通道）以 base64 回传；浏览器预览 fetch。
 * 不查注册表变换：调用方决定变换（正文页自带 onResponse，
 * 封面通道在 resolveImageUrl/imageDataUrl 内变换）。
 */
export async function fetchImageBytes(
  url: string,
  headers: Record<string, unknown> = {},
): Promise<Uint8Array> {
  const u = url.startsWith("//") ? `https:${url}` : url;
  if (isTauri) {
    const h = withImageUa(u, await normalizeHeaders(headers));
    const b64 = await invoke<string>("fetch_bytes_base64", { url: u, headers: h });
    return base64ToBytes(b64);
  }
  const h = await normalizeHeaders(headers);
  const res = await fetch(u, { headers: h });
  if (!res.ok) throw new Error(`下载图片失败 ${u}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * 把变换后的明文图片写进 Rust 图片缓存（按 URL 索引，与
 * cache_image 同一文件）：下载/封面变换后落盘，重启后无
 * onResponse 函数也能命中明文缓存离线显示。浏览器预览无缓存，
 * 返回 false。明文不是图片时 Rust 拒绝并抛错。
 */
export async function storeCachedImage(url: string, bytes: Uint8Array): Promise<boolean> {
  if (!isTauri) return false;
  const u = url.startsWith("//") ? `https:${url}` : url;
  await invoke("store_cached_image", { url: u, dataBase64: await bytesToBase64(bytes) });
  return true;
}

/** 执行源的 onResponse 字节变换并校验结果是图片。 */
export async function applyOnResponse(
  onResponse: ImageOnResponse,
  bytes: Uint8Array,
): Promise<Uint8Array> {
  const input = bytes.buffer.slice(
    bytes.byteOffset, bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  const out = await onResponse(input);
  const result = out instanceof Uint8Array ? out : new Uint8Array(out);
  if (!imageMimeOf(result)) {
    throw new Error("图片变换（onResponse）后仍不是图片，可能是源规则失效或密钥已更换");
  }
  return result;
}

export function resolveImageUrl(
  url: string,
  headers: Record<string, unknown> = {},
  maxWidth?: number,
  strict = false,
): Promise<string> {
  if (isLocalUrl(url)) {
    if (!isTauri) return Promise.resolve(url);
    return (async () => {
      try {
        const localPath = await invoke<string>("local_image_path", {
          rel: localRel(url),
          maxWidth: maxWidth ?? null,
        });
        const { convertFileSrc } = await import("@tauri-apps/api/core");
        return convertFileSrc(localPath);
      } catch (e) {
        // strict（阅读页）：失败必须抛给调用方显示占位重试，
        // 不能把 local:// 原样塞给 img——WebView 显示不了就是黑屏。
        if (strict) throw e instanceof Error ? e : new Error(String(e));
        return url;
      }
    })();
  }
  if (url.startsWith("data:")) return Promise.resolve(url);
  const reg = withRegisteredConfig(url, headers);
  url = reg.url;
  headers = reg.headers;
  // 封面 onResponse 变换（加密图）：取原始字节在 JS 侧变换成
  // blob 显示，明文顺手落 Rust 缓存，重启后无函数也能命中。
  // maxWidth 降采样对变换图不做（原图显示，封面尺寸本就不大）。
  if (reg.onResponse) {
    const onResponse = reg.onResponse;
    const key = `onresp|${url}|${JSON.stringify(headers)}`;
    const hit = transformedCoverCache.get(key);
    if (hit) return hit;
    const task = (async () => {
      const raw = await fetchImageBytes(url, headers);
      const plain = await applyOnResponse(onResponse, raw);
      void storeCachedImage(url, plain).catch(() => undefined);
      return URL.createObjectURL(
        new Blob([plain as BlobPart], { type: imageMimeOf(plain) }),
      );
    })();
    transformedCoverCache.set(key, task);
    while (transformedCoverCache.size > 64) {
      const oldest = transformedCoverCache.keys().next().value;
      if (oldest === undefined || oldest === key) break;
      const evicted = transformedCoverCache.get(oldest);
      transformedCoverCache.delete(oldest);
      void evicted?.then((u) => URL.revokeObjectURL(u)).catch(() => undefined);
    }
    void task.catch(() => {
      if (transformedCoverCache.get(key) === task) transformedCoverCache.delete(key);
    });
    return strict ? task : task.catch(() => url);
  }
  if (!isTauri) return Promise.resolve(url);
  const task = (async () => {
    const h = withImageUa(url, await normalizeHeaders(headers));
    // 去重键带请求头：同一 URL 不同防盗链头不能串结果
    const key = `${url}|${maxWidth ?? 0}|${strict ? 1 : 0}|${JSON.stringify(h)}`;
    const existing = inflight.get(key);
    if (existing) return existing;
    const inner = (async () => {
      try {
        const localPath = await invoke<string>("cache_image", { url, headers: h, maxWidth: maxWidth ?? null });
        const { convertFileSrc } = await import("@tauri-apps/api/core");
        return convertFileSrc(localPath);
      } catch (e) {
        // strict（阅读页）：缓存抓图失败（403/限流/拦截页）抛错，
        // 调用方显示失败占位+重试。非 strict（封面等）回退直连原 URL，
        // CachedImage 有自己的 error 兜底。以前阅读页也回退原 URL，
        // 防盗链图在 WebView 里加载失败又没 @error 处理，就是整页黑屏。
        if (strict) throw e instanceof Error ? e : new Error(String(e));
        return url;
      } finally {
        inflight.delete(key);
      }
    })();
    inflight.set(key, inner);
    return inner;
  })();
  return task;
}

/**
 * 把图片读成 data URL（封面取色用）。
 * Tauri 下由 Rust 读已缓存文件返回——asset 协议响应不带 CORS 头，
 * 前端 img crossOrigin 加载会失败、不带又污染 canvas，fetch 还被
 * CSP connect-src 拦，data URL 是唯一同源可读像素的通道。
 * 浏览器预览走 fetch + FileReader（跨域无 CORS 时会抛，调用方回退）。
 */
export async function imageDataUrl(
  url: string,
  headers: Record<string, unknown> = {},
): Promise<string> {
  if (url.startsWith("data:")) return url;
  if (isTauri && isLocalUrl(url)) {
    return invoke<string>("local_image_data_url", { rel: localRel(url) });
  }
  const reg = withRegisteredConfig(url, headers);
  url = reg.url;
  headers = reg.headers;
  if (reg.onResponse) {
    const plain = await applyOnResponse(
      reg.onResponse, await fetchImageBytes(url, headers),
    );
    return `data:${imageMimeOf(plain)};base64,${await bytesToBase64(plain)}`;
  }
  if (isTauri) {
    const h = withImageUa(url, await normalizeHeaders(headers));
    return invoke<string>("image_data_url", { url, headers: h });
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载图片失败（HTTP ${res.status}）`);
  const blob = await res.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("read blob failed"));
    reader.readAsDataURL(blob);
  });
}

/* ---------- 存储与缓存 / 备份导出（Rust 命令，浏览器预览降级） ---------- */

export interface CacheStats {
  bytes: number;
  files: number;
}

/** 图片缓存占用；浏览器预览没有本地缓存目录，返回 null。 */
export async function imageCacheStats(): Promise<CacheStats | null> {
  if (!isTauri) return null;
  return invoke<CacheStats>("cache_stats", {});
}

/** 清空图片缓存（已下载章节图片保留），返回清掉的字节数；浏览器预览返回 null。 */
export async function clearImageCache(protectedUrls: string[] = []): Promise<number | null> {
  if (!isTauri) return null;
  return invoke<number>("clear_image_cache", { protectedUrls });
}

/** 图片缓存上限淘汰（最旧先删，已下载章节图片保留）；浏览器预览返回 null。 */
export async function trimImageCache(
  limitBytes: number,
  protectedUrls: string[] = [],
): Promise<number | null> {
  if (!isTauri || limitBytes <= 0) return null;
  return invoke<number>("trim_image_cache", { limitBytes, protectedUrls });
}

/**
 * 把备份 JSON 写到下载目录（失败回退应用数据目录），返回落盘路径。
 * 浏览器预览返回 null，调用方改走 Blob 下载。
 */
export async function exportBackupFile(
  filename: string,
  content: string,
): Promise<string | null> {
  if (!isTauri) return null;
  return invoke<string>("export_backup_file", { filename, content });
}

/**
 * 长按保存当前页：Tauri 下 Rust 把已缓存图片复制到下载目录
 * （写不了回退应用数据目录 saved-images/），返回落盘路径；
 * 浏览器预览走 fetch + Blob 下载，返回文件名。
 */
export async function saveImageFile(
  url: string,
  headers: Record<string, unknown>,
  filename: string,
  descrambleNum?: number,
): Promise<string> {
  if (isTauri && isLocalUrl(url)) {
    return invoke<string>("local_save_image", { rel: localRel(url), filename });
  }
  if (isTauri) {
    const h = withImageUa(url, await normalizeHeaders(headers));
    // 条带解扰在 Rust 侧同算法重排后落盘，保存的不是乱序原图
    return invoke<string>("save_image_file", {
      url, headers: h, filename,
      descrambleNum: descrambleNum && descrambleNum > 1 ? Math.floor(descrambleNum) : null,
    });
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载图片失败（HTTP ${res.status}）`);
  const blob = await res.blob();
  const ext = (blob.type.split("/")[1] || "jpg").replace("jpeg", "jpg");
  const name = filename.includes(".") ? filename : `${filename}.${ext}`;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  return name;
}

/* ---------- 分享当前页 ---------- */

export type ShareImageResult = "shared" | "shared-link" | "saved" | "cancelled";

/**
 * 分享一页图片：优先系统分享面板带图片文件（Web Share API，
 * 安卓 WebView 是否支持取决于系统 WebView 版本）；不支持分享文件时
 * 退到分享图片链接（仅 http(s) 原图链接）；再不行保存到本地，
 * 用户可从下载目录/相册自行分享。用户在分享面板取消返回 cancelled。
 * 图片字节经 imageDataUrl 通道取（Tauri 下 Rust 代抓，带防盗链头），
 * 浏览器预览跨域无 CORS 时会抛错，调用方提示改用保存/复制链接。
 */
export async function shareImageFile(
  url: string,
  headers: Record<string, unknown>,
  filename: string,
  text: string,
): Promise<ShareImageResult> {
  const nav = navigator as Navigator & {
    share?: (data: { title?: string; text?: string; url?: string; files?: File[] }) => Promise<void>;
    canShare?: (data: { files?: File[] }) => boolean;
  };
  if (nav.share) {
    try {
      const dataUrl = await imageDataUrl(url, headers);
      const blob = await (await fetch(dataUrl)).blob();
      const ext = (blob.type.split("/")[1] || "jpg").replace("jpeg", "jpg");
      const name = filename.includes(".") ? filename : `${filename}.${ext}`;
      const file = new File([blob], name, { type: blob.type || "image/jpeg" });
      if (!nav.canShare || nav.canShare({ files: [file] })) {
        await nav.share({ title: filename, text, files: [file] });
        return "shared";
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return "cancelled";
      // 取图失败/分享文件被拒：继续走下面的链接/保存兜底
    }
    if (/^https?:\/\//.test(url)) {
      try {
        await nav.share({ title: filename, text, url });
        return "shared-link";
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") return "cancelled";
      }
    }
  }
  await saveImageFile(url, headers, filename);
  return "saved";
}

/* ---------- 前端改写后图片的落盘/分享 ----------
 * 只有 modifyImage 脚本、没有 descrambleNum 的源，Rust 不会改写，
 * 前端 canvas 改写成 Blob 后经这里落盘/分享；CBZ 前端打包同理。 */

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < buf.length; i += CHUNK) {
    bin += String.fromCharCode(...buf.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/** 把前端生成的二进制文件（改写图/CBZ）写到下载目录，返回落盘路径。 */
export async function saveBinaryFile(filename: string, blob: Blob): Promise<string> {
  if (isTauri) {
    return invoke<string>("save_binary_file", {
      filename,
      dataBase64: await blobToBase64(blob),
    });
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  return filename;
}

function blobFileName(filename: string, blob: Blob): string {
  if (filename.includes(".")) return filename;
  const ext = (blob.type.split("/")[1] || "jpg").replace("jpeg", "jpg");
  return `${filename}.${ext}`;
}

/** 保存前端改写后的图片 Blob（脚本型 modifyImage 源用）。 */
export async function saveImageBlob(blob: Blob, filename: string): Promise<string> {
  return saveBinaryFile(blobFileName(filename, blob), blob);
}

/** 分享前端改写后的图片 Blob；不支持文件分享时退到保存本地。 */
export async function shareImageBlob(
  blob: Blob,
  filename: string,
  text: string,
): Promise<ShareImageResult> {
  const nav = navigator as Navigator & {
    share?: (data: { title?: string; text?: string; files?: File[] }) => Promise<void>;
    canShare?: (data: { files?: File[] }) => boolean;
  };
  if (nav.share) {
    try {
      const file = new File([blob], blobFileName(filename, blob), {
        type: blob.type || "image/jpeg",
      });
      if (!nav.canShare || nav.canShare({ files: [file] })) {
        await nav.share({ title: filename, text, files: [file] });
        return "shared";
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return "cancelled";
    }
  }
  await saveImageBlob(blob, filename);
  return "saved";
}
