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

async function invoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export interface HttpResponse {
  status: number;
  body: string;
}

/** GET 请求，可带自定义头。Tauri 下由 Rust 代抓，浏览器下用 fetch。 */
export async function httpGet(
  url: string,
  headers: Record<string, string> = {},
): Promise<HttpResponse> {
  if (isTauri) {
    return invoke<HttpResponse>("http_get", { url, headers });
  }
  const res = await fetch(url, { headers });
  return { status: res.status, body: await res.text() };
}

export async function httpGetJson<T>(
  url: string,
  headers: Record<string, string> = {},
): Promise<T> {
  const { status, body } = await httpGet(url, headers);
  if (status < 200 || status >= 300) {
    throw new Error(`请求失败（HTTP ${status}）：${url}`);
  }
  return JSON.parse(body) as T;
}

/**
 * 把图片 URL 换成可直接给 <img> 用的地址。
 * Tauri 下先让 Rust 把图片缓存到本地，再用 asset 协议显示；
 * 失败或浏览器环境则原样返回（data: URI 直接返回）。
 */
export async function resolveImageUrl(
  url: string,
  headers: Record<string, string> = {},
): Promise<string> {
  if (!isTauri || url.startsWith("data:")) return url;
  try {
    const localPath = await invoke<string>("cache_image", { url, headers });
    const { convertFileSrc } = await import("@tauri-apps/api/core");
    return convertFileSrc(localPath);
  } catch {
    return url;
  }
}
