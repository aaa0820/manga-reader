import { isTauri } from "./platform";

/**
 * 系统通知（追更新话提醒）。
 *
 * App 内走 Tauri 官方 notification 插件（安卓/桌面系统通知栏，
 * 安卓 13+ 需用户授予通知权限）；浏览器预览退 Web Notification API。
 * 两条通道都不可用/未授权时返回 false，调用方退应用内 toast 提示，
 * 不静默吞掉。通知只带书名/话名文本：封面是远程图（带防盗链头），
 * 系统通知的 largeIcon 只认本地资源，硬塞远程 URL 在安卓上不显示，
 * 故不带封面，点开 App 后更新流里有封面。
 */

export type NotifyPermission = "granted" | "denied" | "prompt" | "unsupported";

export async function notificationPermission(): Promise<NotifyPermission> {
  if (isTauri) {
    try {
      const { isPermissionGranted } = await import(
        "@tauri-apps/plugin-notification"
      );
      return (await isPermissionGranted()) ? "granted" : "prompt";
    } catch {
      return "unsupported";
    }
  }
  if (typeof Notification === "undefined") return "unsupported";
  return Notification.permission === "default"
    ? "prompt"
    : Notification.permission;
}

/** 请求通知权限（必须由用户手势触发，如打开设置开关时）。 */
export async function requestNotificationPermission(): Promise<NotifyPermission> {
  if (isTauri) {
    try {
      const { isPermissionGranted, requestPermission } = await import(
        "@tauri-apps/plugin-notification"
      );
      if (await isPermissionGranted()) return "granted";
      const state = await requestPermission();
      return state === "granted" ? "granted" : "denied";
    } catch {
      return "unsupported";
    }
  }
  if (typeof Notification === "undefined") return "unsupported";
  try {
    const state = await Notification.requestPermission();
    return state === "default" ? "prompt" : state;
  } catch {
    return "unsupported";
  }
}

/**
 * 发一条系统通知。已授权才发（不擅自弹权限框——自动检查在后台跑，
 * 弹框会打断阅读；权限在设置里开开关时请求）。
 * 返回是否真的发出了，false 时调用方做应用内提示。
 */
export async function sendSystemNotification(
  title: string,
  body: string,
): Promise<boolean> {
  if (isTauri) {
    try {
      const { isPermissionGranted, sendNotification } = await import(
        "@tauri-apps/plugin-notification"
      );
      if (!(await isPermissionGranted())) return false;
      sendNotification({ title, body, group: "manga-updates" });
      return true;
    } catch {
      return false;
    }
  }
  if (typeof Notification === "undefined" || Notification.permission !== "granted") {
    return false;
  }
  try {
    new Notification(title, { body });
    return true;
  } catch {
    return false;
  }
}
