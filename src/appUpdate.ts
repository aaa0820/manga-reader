import { reactive } from "vue";
import { httpGet } from "./platform";
import { settings } from "./store";

/**
 * 应用内更新检查：优先读滚动 Release「latest」里的 version.json 资产
 * （CI 每轮成功构建随 APK 一起发布，见 .github/workflows/build.yml），
 * 走固定直链下载、不经 GitHub API——API 未登录限流 60 次/小时/IP，
 * 挂 VPN 共享出口基本必被限（真机 v1.0.212 就是这么卡死的：
 * 检查抛「限流」、下载按钮不出现，用户没法更新）。
 * version.json 拿不到时退到 API 查 Release / Actions；
 * 全失败也返回 unknown 信息让界面给「直接下载最新版」按钮，
 * 下载本身走固定直链、不依赖 API，不能因为查不到版本号就堵死更新。
 * 当前构建的 run id 由 CI 在打包时注入 VITE_APP_BUILD_ID，
 * 本地开发为 0：此时只报告最新构建信息，不误报「有新版」。
 * App 内更新：Rust 流式下载固定直链 APK（进度事件+取消+大小/哈希校验），
 * 再由本地插件调系统安装器覆盖安装；复制直链只作兜底。
 */
// CI 打包时注入 VITE_APP_VERSION=1.0.<run_number>（与 APK versionName 一致）；本地开发回退到仓库版本
export const APP_VERSION = String(import.meta.env.VITE_APP_VERSION ?? "1.0.1");
export const APP_BUILD_ID = Number(import.meta.env.VITE_APP_BUILD_ID ?? 0) || 0;
export const APP_BUILD_NUMBER = Number(import.meta.env.VITE_APP_BUILD_NUMBER ?? 0) || 0;
export const APP_COMMIT = String(import.meta.env.VITE_APP_COMMIT ?? "").slice(0, 7);
const REPO = "aaa0820/manga-reader";
export const REPO_URL = `https://github.com/${REPO}`;

const STATE_KEY = "manga-reader:app-update";
const AUTO_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface AppUpdateInfo {
  kind: "release" | "build";
  /** release: 版本号；build: Build #run_number */
  label: string;
  url: string;
  publishedAt: string;
  /** 是否确认比当前新（本地开发构建无法确认时为 false） */
  isNewer: boolean;
  /** APK 资产大小（字节），下载完对照校验；没有时为 0 */
  assetSize?: number;
  /** APK 资产 sha256（GitHub digest 字段），下载完对照校验 */
  assetDigest?: string;
  /** 查不到版本号（限流/断网）：isNewer 置 true 只为放行下载按钮，
   *  界面须明说版本未知，自动检查不得据此提示「有新版」 */
  unknown?: boolean;
  /** unknown 时的原因（中文，给界面显示） */
  unknownReason?: string;
}

interface Persisted {
  lastCheckAt: number;
  dismissedKey: string;
  latest?: AppUpdateInfo;
}

function loadPersisted(): Persisted {
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<Persisted>;
      return {
        lastCheckAt: typeof p.lastCheckAt === "number" ? p.lastCheckAt : 0,
        dismissedKey: typeof p.dismissedKey === "string" ? p.dismissedKey : "",
        latest: p.latest,
      };
    }
  } catch { /* 坏数据当没查过 */ }
  return { lastCheckAt: 0, dismissedKey: "" };
}

const persisted = loadPersisted();
{
  const cached = persisted.latest;
  const cachedBuild = cached
    ? Number(cached.label.replace(/^#/, "")) || 0
    : 0;
  if (
    cached &&
    APP_BUILD_NUMBER > 0 &&
    cachedBuild > 0 &&
    cachedBuild < APP_BUILD_NUMBER
  ) {
    persisted.latest = undefined;
    persisted.lastCheckAt = 0;
  }
}

export const appUpdateState = reactive({
  checking: false,
  lastCheckAt: persisted.lastCheckAt,
  latest: (persisted.latest ?? null) as AppUpdateInfo | null,
  error: "",
});

function persist() {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify({
      lastCheckAt: appUpdateState.lastCheckAt,
      dismissedKey: persisted.dismissedKey,
      latest: appUpdateState.latest ?? undefined,
    } satisfies Persisted));
  } catch { /* 静默 */ }
}

function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.replace(/^v/i, "").split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

async function getJson(url: string): Promise<{ status: number; data: unknown }> {
  const { status, body } = await httpGet(url, {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  });
  let data: unknown = null;
  try { data = JSON.parse(body); } catch { /* 非 JSON 时 data 为 null */ }
  return { status, data };
}

const VERSION_JSON_URL = `${REPO_URL}/releases/download/latest/version.json`;
const APK_DIRECT_URL = `${REPO_URL}/releases/download/latest/manga-reader-arm64.apk`;

/** 读 Release 里的 version.json（固定直链，不经 API、不限流）。
 *  旧 Release 没这个资产时返回 null，调用方退到 API。 */
async function checkViaVersionJson(): Promise<AppUpdateInfo | null> {
  const { status, body } = await httpGet(VERSION_JSON_URL);
  if (status !== 200) return null;
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(body) as Record<string, unknown>;
  } catch {
    return null;
  }
  const buildNumber = Number(data.buildNumber ?? 0) || 0;
  const runId = Number(data.runId ?? 0) || 0;
  const version = String(data.version ?? "");
  if (!buildNumber && !runId && !version) return null;
  const isNewer =
    buildNumber && APP_BUILD_NUMBER
      ? buildNumber > APP_BUILD_NUMBER
      : runId && APP_BUILD_ID
        ? runId > APP_BUILD_ID
        : version
          ? compareVersions(version, APP_VERSION) > 0
          : false;
  return {
    kind: "release",
    label: buildNumber ? `#${buildNumber}` : version.replace(/^v/i, ""),
    url: APK_DIRECT_URL,
    publishedAt: String(data.publishedAt ?? ""),
    isNewer,
    assetSize: Number(data.size ?? 0) || 0,
    assetDigest: String(data.sha256 ?? ""),
  };
}

export async function checkAppUpdate(): Promise<AppUpdateInfo> {
  if (appUpdateState.checking && appUpdateState.latest) return appUpdateState.latest;
  appUpdateState.checking = true;
  appUpdateState.error = "";
  try {
    // 1) version.json 直链优先（不限流）；断网等异常先记下，继续退 API
    let firstError = "";
    try {
      const info = await checkViaVersionJson();
      if (info) {
        appUpdateState.latest = info;
        appUpdateState.lastCheckAt = Date.now();
        persist();
        return info;
      }
    } catch (e) {
      firstError = e instanceof Error ? e.message : String(e);
    }
    // 2) 退到 GitHub API 查滚动 Release「latest」
    const rel = await getJson(`https://api.github.com/repos/${REPO}/releases/latest`);
    if (rel.status === 200 && rel.data && typeof rel.data === "object") {
      const r = rel.data as Record<string, unknown>;
      const tag = String(r.tag_name ?? "");
      if (tag) {
        const body = typeof r.body === "string" ? r.body : "";
        const name = String(r.name ?? "");
        // CI 在说明里写 run_id / Build #N，用它比新旧；正式版 tag 则比版本号
        const runId = Number(body.match(/run_id:\s*(\d+)/)?.[1] ?? 0) || 0;
        const buildNo = name.match(/Build #(\d+)/)?.[1] ?? body.match(/Build #(\d+)/)?.[1];
        const assets = Array.isArray(r.assets) ? (r.assets as Record<string, unknown>[]) : [];
        const apk = assets.find((a) => String(a.name ?? "").endsWith(".apk"));
        const info: AppUpdateInfo = {
          kind: "release",
          label: buildNo ? `#${buildNo}` : tag.replace(/^v/i, ""),
          // 直达 APK 文件，免登录不用解压；没有资产时退回 Release 页
          url: String(apk?.browser_download_url ?? r.html_url ?? `${REPO_URL}/releases`),
          publishedAt: String(r.published_at ?? ""),
          isNewer: runId
            ? APP_BUILD_ID > 0 && runId > APP_BUILD_ID
            : compareVersions(tag, APP_VERSION) > 0,
          assetSize: Number(apk?.size ?? 0) || 0,
          assetDigest: String(apk?.digest ?? ""),
        };
        appUpdateState.latest = info;
        appUpdateState.lastCheckAt = Date.now();
        persist();
        return info;
      }
    }
    // 3) 查不到版本号（多半 API 限流）：不堵死更新，放行直链下载，
    //    界面明说原因；下载走固定直链，装上后系统会判版本、数据保留。
    const reason =
      rel.status === 403 || rel.status === 429
        ? "GitHub 接口限流，查不到版本号"
        : firstError
          ? `查不到版本号（${firstError}）`
          : `查不到版本号（GitHub 返回 HTTP ${rel.status}）`;
    const info: AppUpdateInfo = {
      kind: "release",
      label: "最新版",
      url: APK_DIRECT_URL,
      publishedAt: "",
      isNewer: true,
      unknown: true,
      unknownReason: reason,
    };
    appUpdateState.latest = info;
    appUpdateState.lastCheckAt = Date.now();
    appUpdateState.error = reason;
    persist();
    return info;
  } catch (e) {
    // 连 API 请求本身都发不出去（断网等）：同样放行下载并明说原因，
    // 下载失败时 Rust 侧会给具体中文错误。
    const reason = `查不到版本号（${e instanceof Error ? e.message : String(e)}）`;
    const info: AppUpdateInfo = {
      kind: "release",
      label: "最新版",
      url: APK_DIRECT_URL,
      publishedAt: "",
      isNewer: true,
      unknown: true,
      unknownReason: reason,
    };
    appUpdateState.latest = info;
    appUpdateState.lastCheckAt = Date.now();
    appUpdateState.error = reason;
    persist();
    return info;
  } finally {
    appUpdateState.checking = false;
  }
}

function infoKey(info: AppUpdateInfo): string {
  return `${info.kind}:${info.label}`;
}

/** 启动自动检查（设置开启且距上次 ≥24h）：发现新版才回调提示，失败静默。 */
export async function maybeAutoCheckAppUpdate(notify: (msg: string) => void) {
  if (!settings.autoCheckAppUpdate) return;
  if (Date.now() - appUpdateState.lastCheckAt < AUTO_CHECK_INTERVAL_MS) {
    // 上次已查到新版但还没提示过（比如刚装上就关了）：补提示一次
    const latest = appUpdateState.latest;
    if (latest?.isNewer && !latest.unknown && persisted.dismissedKey !== infoKey(latest)) {
      persisted.dismissedKey = infoKey(latest);
      persist();
      notify(updateMessage(latest));
    }
    return;
  }
  try {
    const info = await checkAppUpdate();
    if (info.isNewer && !info.unknown && persisted.dismissedKey !== infoKey(info)) {
      persisted.dismissedKey = infoKey(info);
      persist();
      notify(updateMessage(info));
    }
  } catch { /* 自动检查失败不打扰，手动检查时再报错 */ }
}

export function updateMessage(info: AppUpdateInfo): string {
  return info.kind === "release"
    ? `有新版 Build ${info.label}，点这里去更新`
    : `有新构建 Build #${info.label}，点这里去更新`;
}

/* ---------- App 内下载安装 ---------- */

/** 自动检查提示点开后直达关于页：App.vue 置位，SettingsView 消费 */
export const openAboutRequest = reactive({ pending: false });

export type UpdateDownloadPhase =
  | "idle"
  | "downloading"
  | "needPermission"
  | "installerOpened"
  | "failed";

export const updateDownloadState = reactive({
  phase: "idle" as UpdateDownloadPhase,
  percent: 0,
  downloaded: 0,
  total: 0,
  error: "",
  /** 已下载校验过的 APK 路径，授权回来继续装不用重下 */
  apkPath: "",
});

let progressUnlisten: (() => void) | null = null;

async function ensureProgressListener() {
  if (progressUnlisten) return;
  const { listen } = await import("@tauri-apps/api/event");
  progressUnlisten = await listen<{ downloaded: number; total: number; percent: number }>(
    "app-update-progress",
    (e) => {
      updateDownloadState.downloaded = e.payload.downloaded;
      updateDownloadState.total = e.payload.total;
      updateDownloadState.percent = e.payload.percent;
    },
  );
}

async function invokeCmd<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

/** 调系统安装器装已下载的 APK；没授权时 phase=needPermission */
export async function installDownloadedUpdate(): Promise<void> {
  if (!updateDownloadState.apkPath) throw new Error("更新包还没下载");
  const res = await invokeCmd<{ status: string }>("plugin:apk-installer|install_apk", {
    payload: { path: updateDownloadState.apkPath },
  });
  updateDownloadState.phase =
    res.status === "need_permission" ? "needPermission" : "installerOpened";
}

/** 打开系统「允许安装未知应用」设置页 */
export async function openInstallSettings(): Promise<void> {
  await invokeCmd("plugin:apk-installer|open_install_settings");
}

/** 下载并安装：进度实时更新到 updateDownloadState，失败 phase=failed 可重试 */
export async function downloadAndInstallUpdate(): Promise<void> {
  const info = appUpdateState.latest;
  if (updateDownloadState.phase === "downloading") return;
  updateDownloadState.phase = "downloading";
  updateDownloadState.percent = 0;
  updateDownloadState.downloaded = 0;
  updateDownloadState.total = info?.assetSize ?? 0;
  updateDownloadState.error = "";
  try {
    await ensureProgressListener();
    const path = await invokeCmd<string>("download_update_apk", {
      expectedSize: info?.assetSize || null,
      expectedSha256: info?.assetDigest || null,
    });
    updateDownloadState.apkPath = path;
    updateDownloadState.percent = 100;
    await installDownloadedUpdate();
  } catch (e) {
    updateDownloadState.phase = "failed";
    updateDownloadState.error = e instanceof Error ? e.message : String(e);
    throw e;
  }
}

export async function cancelUpdateDownload(): Promise<void> {
  try {
    await invokeCmd("cancel_update_download");
  } catch { /* 取消失败不打扰，下载自己会结束 */ }
}
