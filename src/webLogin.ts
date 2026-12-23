import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./platform";
import {
  clearLegadoCookies, legadoHasCookies, legadoWebLoginInfo,
  parseLegadoJson, setLegadoWebCookies,
} from "./sources/legado";
import {
  clearJsWebCookies, jsHasWebCookies, jsWebLoginInfo, setJsWebCookies,
  type StoredSource,
} from "./sources/venera";

/**
 * 网页登录 / 过验证（Legado 同款思路）：
 * 源声明了 loginUrl 才有入口（Legado 书源 JSON 的 loginUrl 字段，
 * 或 JS 源类的 loginUrl 字面量）；全屏 WebView 打开源站（用设备一致
 * 的默认 UA，不塞源声明的桌面 UA——桌面 UA 与安卓平台/client hints
 * 矛盾，CF 判定异常陷入验证循环），用户过 Cloudflare 人机验证/登录
 * 后点「完成」，cookie 与 WebView 实际 UA 一起回填保存（cf_clearance
 * 绑 UA+IP，后续带 cookie 请求强制用该 UA），后续搜索/目录/正文/
 * 图片请求自动带上。loginUi 表单不渲染，统一走 WebView 更通用。
 */

export interface WebLoginTarget {
  url: string;
  userAgent: string;
  name: string;
}

/** 该源是否支持网页登录（声明了 loginUrl 的 Legado / JS 源） */
export function webLoginTarget(stored: StoredSource): WebLoginTarget | null {
  if (stored.kind === "legado") {
    const json = parseLegadoJson(stored.code);
    return json ? legadoWebLoginInfo(json) : null;
  }
  return jsWebLoginInfo(stored);
}

/** 该源是否已存有登录/验证 cookie */
export function hasWebCookies(stored: StoredSource): boolean {
  if (stored.kind === "legado") {
    const json = parseLegadoJson(stored.code);
    return json ? legadoHasCookies(json) : false;
  }
  return jsHasWebCookies(stored);
}

export interface WebLoginResult {
  /** 存入的 cookie 条数 */
  count: number;
  /** 是否抓到 cf_clearance（过 CF 的关键 cookie，只报有无不报值） */
  hasCfClearance: boolean;
}

/**
 * 打开 WebView 过验证/登录。用户取消返回 null；
 * 没拿到 cookie（还没过验证就点完成）count=0，调用方提示重试。
 */
export async function openWebLogin(
  stored: StoredSource,
): Promise<WebLoginResult | null> {
  const target = webLoginTarget(stored);
  if (!target) throw new Error("这个源没有声明网页登录地址");
  if (!isTauri) throw new Error("网页登录需要在 App 内使用");
  const res = await invoke<{
    cancelled: boolean; url?: string; cookies: string; userAgent?: string;
  }>(
    "plugin:apk-installer|web_login_open",
    // 不传 userAgent：原生侧用设备一致 UA 并回传实际值
    { payload: { url: target.url, title: `${target.name} · 网页登录` } },
  );
  if (res.cancelled) return null;
  const cookies = res.cookies.trim();
  if (!cookies) return { count: 0, hasCfClearance: false };
  const url = res.url || target.url;
  if (stored.kind === "legado") {
    const json = parseLegadoJson(stored.code);
    if (!json) return { count: 0, hasCfClearance: false };
    setLegadoWebCookies(json, url, cookies, res.userAgent);
  } else {
    setJsWebCookies(stored, url, cookies, res.userAgent);
  }
  const names = cookies.split(";")
    .map((p) => p.split("=")[0]?.trim().toLowerCase())
    .filter(Boolean);
  return {
    count: names.length,
    hasCfClearance: names.includes("cf_clearance"),
  };
}

/** 清除该源登录/验证 cookie（jar + WebView 两边都清） */
export async function clearWebCookies(stored: StoredSource): Promise<void> {
  const target = webLoginTarget(stored);
  if (stored.kind === "legado") {
    const json = parseLegadoJson(stored.code);
    if (json) clearLegadoCookies(json);
  } else {
    clearJsWebCookies(stored);
  }
  if (isTauri && target) {
    try {
      await invoke("plugin:apk-installer|web_cookies_clear", {
        payload: { url: target.url },
      });
    } catch { /* WebView cookie 清失败不阻塞，jar 已清 */ }
  }
}
