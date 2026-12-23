import { isAndroid, isTauri } from "./platform";

/**
 * 原生仿真翻页（Kotlin PageCurlView 覆盖层）：
 * 前端空闲时把整页位图（renderPageBitmap 的 canvas 导出 dataURL）预送
 * 原生缓存，翻页动画期间原生层画三张整页位图+渐变（硬件加速），
 * 结束回告 commit/cancel，前端负责分页与切页。
 * 位图没准备好/原生不可用一律返回 fallback，调用方走旧 canvas 版。
 */
export const nativeCurlSupported = isTauri && isAndroid;

async function invokePlugin<T>(cmd: string, payload?: Record<string, unknown>): Promise<T | null> {
  if (!nativeCurlSupported) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<T>(`plugin:apk-installer|${cmd}`, payload ? { payload } : {});
  } catch {
    return null;
  }
}

/** 原生侧已缓存的位图 key（prepare 回报为准，淘汰后自动对账） */
const preparedKeys = new Set<string>();
export const curlPrepared = (key: string) => preparedKeys.has(key);

/** 空闲预送位图；只送原生还没有的，单次最多 4 张防 invoke 载荷过大 */
export async function curlPrepare(pages: { key: string; data: string }[]): Promise<void> {
  const missing = pages.filter((p) => !preparedKeys.has(p.key)).slice(0, 4);
  if (!missing.length) return;
  const res = await invokePlugin<{ keys: string[] }>("curl_prepare", { pages: missing });
  if (res?.keys) {
    preparedKeys.clear();
    for (const k of res.keys) preparedKeys.add(k);
  }
}

export interface CurlBeginOpts {
  frontKey: string;
  underKey: string;
  dir: 1 | -1;
  cornerTop: boolean;
  rectLeft: number;
  rectW: number;
  rectH: number;
  cssW: number;
  bgColor: string;
  durationMs: number;
}

export type CurlResult = "commit" | "cancel" | "fallback";

/** 点按翻页：原生跑完整动画后 resolve；fallback=没跑起来，调用方走 canvas */
export async function curlTap(opts: CurlBeginOpts): Promise<CurlResult> {
  const res = await invokePlugin<{ ok: boolean; result?: string }>("curl_begin", {
    ...opts,
    mode: "tap",
  });
  return res?.result === "commit" ? "commit" : "fallback";
}

/** 跟手开始：ok=true 原生覆盖层已接管，后续 curlMove 转发位移 */
export async function curlDragBegin(opts: CurlBeginOpts): Promise<boolean> {
  const res = await invokePlugin<{ ok: boolean }>("curl_begin", { ...opts, mode: "drag" });
  return !!res?.ok;
}

/** 转发手指位移（css px，相对按下点）；不等待结果，丢一帧无妨 */
export function curlMove(dx: number, dy: number): void {
  void invokePlugin("curl_move", { dx, dy });
}

/** 松手收尾：原生动画结束 resolve commit/cancel */
export async function curlEnd(commit: boolean, durationMs: number): Promise<CurlResult> {
  const res = await invokePlugin<{ ok: boolean; result?: string }>("curl_end", {
    commit,
    durationMs,
  });
  return res?.result === "commit" ? "commit" : res?.result === "cancel" ? "cancel" : "fallback";
}

/** 前端切页完成、DOM 已换新页后撤覆盖层 */
export function curlDismiss(): void {
  void invokePlugin("curl_dismiss");
}

/** 异常中断立即撤层（切章/卸载/拖拽方向翻转） */
export function curlCancel(): void {
  void invokePlugin("curl_cancel");
}
