import { isAndroid, isTauri } from "./platform";

/**
 * 沉浸式：原生隐藏/恢复状态栏与导航栏（参考 Legado/Mihon：
 * WindowInsetsController + 边缘滑动临时唤出 transient）。
 * 走本地插件 apk-installer 的 set_immersive 命令（与 App 内更新同一插件）。
 * Web/桌面环境不支持：immersiveSupported=false，调用静默返回 false，
 * 界面开关处明说只在安卓 App 内生效，不假装生效。
 *
 * 两层仲裁，避免进出阅读器时系统栏闪烁：
 * - 全 App 层：设置「沉浸式全屏」总开关（默认开），阅读器外全程藏双栏；
 * - 阅读器层：小说「隐藏状态栏/导航栏」、漫画「全屏沉浸」独立管阅读时，
 *   菜单打开时系统栏出现。阅读器内以阅读器层为准（总开关关了也不影响阅读沉浸），
 *   退出阅读器释放覆盖、回落全 App 状态，同状态不重复下发原生命令。
 */
export const immersiveSupported = isTauri && isAndroid;

interface Bars { hideStatus: boolean; hideNav: boolean }
let current: Bars = { hideStatus: false, hideNav: false };
let failed = false;
let appDesired: Bars = { hideStatus: false, hideNav: false };
let readerOverride: Bars | null = null;

async function applyBars(target: Bars, force = false): Promise<boolean> {
  if (!immersiveSupported || failed) return false;
  if (!force && current.hideStatus === target.hideStatus && current.hideNav === target.hideNav) {
    return true;
  }
  current = { ...target };
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("plugin:apk-installer|set_immersive", {
      payload: { hideStatus: target.hideStatus, hideNav: target.hideNav },
    });
    return true;
  } catch {
    // 命令不存在（旧包/插件没编进去）：静默降级，后续不再重试刷屏
    failed = true;
    current = { hideStatus: false, hideNav: false };
    return false;
  }
}

function applyEffective(force = false): Promise<boolean> {
  return applyBars(readerOverride ?? appDesired, force);
}

/** 全 App 沉浸总开关（App 层调用，路由/设置变化时同步） */
export function setAppImmersive(on: boolean): Promise<boolean> {
  appDesired = { hideStatus: on, hideNav: on };
  return readerOverride ? Promise.resolve(true) : applyEffective();
}

/** 阅读器内沉浸状态（菜单开/关、阅读器开关变化时同步） */
export function setReaderImmersive(hideStatus: boolean, hideNav: boolean): Promise<boolean> {
  readerOverride = { hideStatus, hideNav };
  return applyEffective();
}

/** 退出阅读器：释放覆盖，回落全 App 状态（同为藏栏时不下发、不闪） */
export function releaseReaderImmersive(): Promise<boolean> {
  readerOverride = null;
  return applyEffective();
}

/** 切后台：恢复系统栏（期望状态保留，回前台 refresh 重新藏） */
export function suspendImmersive(): Promise<boolean> {
  return applyBars({ hideStatus: false, hideNav: false });
}

/** 回前台：原生沉浸可能被系统重置，强制按期望状态重新下发 */
export function refreshImmersive(): Promise<boolean> {
  return applyEffective(true);
}
