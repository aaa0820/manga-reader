import { isAndroid, isTauri } from "./platform";

/**
 * 阅读器原生能力（本地插件 apk-installer 新增命令）：
 * - 保持常亮：FLAG_KEEP_SCREEN_ON（替 WebView WakeLock 静默失效）
 * - 方向锁定：Activity.requestedOrientation（替 screen.orientation.lock）
 * - 音量键拦截：WebView OnKeyListener 消费音量键并以插件事件回传，
 *   前端收到后翻页，系统音量不再被改（替 JS keydown 可能被系统先吃）
 * - 网络类型：ConnectivityManager 判 WiFi（下载仅 WiFi 用）
 * Web/桌面环境：调用静默返回 false，调用方回退 Web API，不假装生效。
 */
export const nativeReaderSupported = isTauri && isAndroid;

async function invokePlugin<T>(cmd: string, payload?: Record<string, unknown>): Promise<T | null> {
  if (!nativeReaderSupported) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<T>(`plugin:apk-installer|${cmd}`, payload ? { payload } : {});
  } catch {
    return null;
  }
}

export async function setNativeKeepAwake(enabled: boolean): Promise<boolean> {
  return (await invokePlugin("set_keep_awake", { enabled })) !== null;
}

export async function setNativeOrientation(
  mode: "auto" | "portrait" | "landscape",
): Promise<boolean> {
  return (await invokePlugin("set_orientation", { mode })) !== null;
}

let volumeListenerReady = false;
/** 开关音量键原生拦截；首次开启时注册插件事件并转发为 window 事件 */
export async function setNativeVolumeKeys(enabled: boolean): Promise<boolean> {
  const ok = (await invokePlugin("set_volume_keys", { enabled })) !== null;
  if (ok && enabled && !volumeListenerReady) {
    volumeListenerReady = true;
    try {
      const { addPluginListener } = await import("@tauri-apps/api/core");
      await addPluginListener<{ direction: number }>(
        "apk-installer",
        "volume-key",
        (e) => {
          window.dispatchEvent(
            new CustomEvent("native-volume-key", { detail: e.direction }),
          );
        },
      );
    } catch {
      volumeListenerReady = false;
    }
  }
  return ok;
}

export interface NetworkInfo {
  connected: boolean;
  wifi: boolean;
  metered: boolean;
}

/** 网络类型；Web 环境无法可靠判断，返回 null（调用方按放行处理并在界面明说） */
export async function networkInfo(): Promise<NetworkInfo | null> {
  return invokePlugin<NetworkInfo>("network_info");
}
