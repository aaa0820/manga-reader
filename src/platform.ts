/**
 * 平台层：同一套前端代码跑在 Tauri（安卓/桌面）和普通浏览器（预览）里。
 *
 * Tauri 环境下，网络请求走 Rust 核心命令 http_get（可带自定义请求头，
 * 解决防盗链），图片走 cache_image 落盘缓存；浏览器环境自动降级为
 * 普通 fetch / 直连图片 URL。
 */

interface TauriWindow extends Window {
  __TAURI_INTERNALS__?: unknown;
}

export const isTauri =
  typeof window !== "undefined" &&
  (window as TauriWindow).__TAURI_INTERNALS__ !== undefined;

export const isAndroid =
  typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

async function invoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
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

/** 通用请求（源插件用）：任意方法 + 文本 body，返回状态/响应头/body。 */
export async function httpRequest(
  method: string,
  url: string,
  headers: Record<string, unknown> = {},
  body?: string,
): Promise<HttpResponse> {
  const h = await normalizeHeaders(headers);
  if (isTauri) {
    return invoke<HttpResponse>("http_request", { method, url, headers: h, body: body ?? null });
  }
  const res = await fetch(url, { method, headers: h, body });
  const respHeaders: Record<string, string> = {};
  res.headers.forEach((v, k) => (respHeaders[k] = v));
  return { status: res.status, body: await res.text(), headers: respHeaders };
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

export async function httpGetJson<T>(
  url: string,
  headers: Record<string, unknown> = {},
): Promise<T> {
  const { status, body, headers: respHeaders } = await httpGet(url, {
    Accept: "application/json",
    ...headers,
  });
  let host = url;
  try {
    host = new URL(url).host;
  } catch {
    /* 保持原样 */
  }
  if (status === 403 || status === 429) {
    throw new Error(
      `${host} 拒绝了请求（HTTP ${status}），多半是被站点拦截或限流：稍后再试，或关 VPN/换网络、换一个源。`,
    );
  }
  if (status < 200 || status >= 300) {
    throw new Error(`请求失败（HTTP ${status}，${host}），请稍后重试或换一个源。`);
  }
  // 被反爬/地区封锁时常返回 200 的 HTML 挑战页，直接 JSON.parse 只会报
  // "Unexpected token '<'"，用户看不懂；先按 content-type 和 body 形状拦下。
  const contentType = (respHeaders?.["content-type"] ?? "").toLowerCase();
  const trimmed = body.trimStart();
  if ((contentType && !contentType.includes("json")) || trimmed.startsWith("<")) {
    throw new Error(
      `${host} 返回的不是数据（像是拦截/验证页面），可能被站点按 IP 或网络拦截：关 VPN/换网络重试，或换一个源。`,
    );
  }
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new Error(`${host} 返回的数据无法解析，请稍后重试或换一个源。`);
  }
}

/**
 * 把图片 URL 换成可直接给 <img> 用的地址。
 * Tauri 下先让 Rust 把图片缓存到本地，再用 asset 协议显示；
 * 失败或浏览器环境则原样返回（data: URI 直接返回）。
 */
/** 同一 URL 的并发请求合并，避免列表页多图重复下载 */
const inflight = new Map<string, Promise<string>>();

const APP_UA =
  "MangaReader/0.1.0 (open-source manga reader; +https://github.com/aaa0820/manga-reader)";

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

export function resolveImageUrl(
  url: string,
  headers: Record<string, unknown> = {},
): Promise<string> {
  if (!isTauri || url.startsWith("data:")) return Promise.resolve(url);
  const existing = inflight.get(url);
  if (existing) return existing;
  const task = (async () => {
    try {
      const h = withImageUa(url, await normalizeHeaders(headers));
      const localPath = await invoke<string>("cache_image", { url, headers: h });
      const { convertFileSrc } = await import("@tauri-apps/api/core");
      return convertFileSrc(localPath);
    } catch {
      return url;
    } finally {
      inflight.delete(url);
    }
  })();
  inflight.set(url, task);
  return task;
}
