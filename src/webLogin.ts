import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./platform";
import {
  clearLegadoCookies, legadoHasCookies, legadoWebLoginInfo,
  parseLegadoJson, setLegadoWebCookies,
} from "./sources/legado";
import type { StoredSource } from "./sources/venera";

/**
 * 网页登录 / 过验证（Legado 同款思路）：
 * 源声明了 loginUrl 才有入口；全屏 WebView 打开源站（UA 与书源请求
 * 一致，cf_clearance 绑 UA+IP），用户过 Cloudflare 人机验证/登录后
 * 点「完成」，cookie 回填进该源 cookie jar（持久化），后续搜索/目录/
 * 正文请求自动带上。loginUi 表单不渲染，统一走 WebView 更通用。
 */

export interface WebLoginTarget {
  url: string;
  userAgent: string;
  name: string;
}

/** 该源是否支持网页登录（Legado 源且声明 loginUrl） */
export function webLoginTarget(stored: StoredSource): WebLoginTarget | null {
  if (stored.kind !== "legado") return null;
  const json = parseLegadoJson(stored.code);
  return json ? legadoWebLoginInfo(json) : null;
}

/** 该源是否已存有登录/验证 cookie */
export function hasWebCookies(stored: StoredSource): boolean {
  if (stored.kind !== "legado") return false;
  const json = parseLegadoJson(stored.code);
  return json ? legadoHasCookies(json) : false;
}

/**
 * 打开 WebView 过验证/登录。返回存入的 cookie 条数；用户取消返回 -1。
 * 没拿到 cookie（还没过验证就点完成）返回 0，调用方提示重试。
 */
export async function openWebLogin(stored: StoredSource): Promise<number> {
  const target = webLoginTarget(stored);
  if (!target) throw new Error("这个源没有声明网页登录地址");
  if (!isTauri) throw new Error("网页登录需要在 App 内使用");
  const res = await invoke<{ cancelled: boolean; url?: string; cookies: string }>(
    "plugin:apk-installer|web_login_open",
    { payload: { url: target.url, userAgent: target.userAgent, title: `${target.name} · 网页登录` } },
  );
  if (res.cancelled) return -1;
  const json = parseLegadoJson(stored.code);
  if (!json || !res.cookies.trim()) return 0;
  setLegadoWebCookies(json, res.url || target.url, res.cookies);
  return res.cookies.split(";").filter((p) => p.includes("=")).length;
}

/** 清除该源登录/验证 cookie（jar + WebView 两边都清） */
export async function clearWebCookies(stored: StoredSource): Promise<void> {
  const target = webLoginTarget(stored);
  const json = parseLegadoJson(stored.code);
  if (json) clearLegadoCookies(json);
  if (isTauri && target) {
    try {
      await invoke("plugin:apk-installer|web_cookies_clear", {
        payload: { url: target.url },
      });
    } catch { /* WebView cookie 清失败不阻塞，jar 已清 */ }
  }
}
