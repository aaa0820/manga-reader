import { reactive } from "vue";
import { httpGet } from "./platform";
import { settings } from "./store";
import {
  compareVersions,
  isUpdateNewerThanCurrent,
  shouldShowUpdate,
  updateInfoKey,
} from "./appUpdateLogic";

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
const REPO = "aaa0820/yomari";
export const REPO_URL = `https://github.com/${REPO}`;

const STATE_KEY = "manga-reader:app-update";
const AUTO_CHECK_INTERVAL_MS = 0; // 每次启动都查：version.json 只有一百多字节，24h 间隔会让新版迟迟不弹

export interface AppUpdateInfo {
  kind: "release" | "build";
  /** release: 版本号；build: Build #run_number */
  label: string;
  /** 完整版本号（如 1.0.226），弹窗展示用；旧缓存可能没有 */
  version?: string;
  /** 更新说明（version.json 的 notes / Release 说明）；没有就不编，弹窗显示版本信息 */
  notes?: string;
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
  /** 旧版 toast 已提示过的版本（迁移为「跳过」，不再弹窗骚扰同一版本） */
  dismissedKey: string;
  /** 用户点「跳过此版本」的版本 key，下个版本再弹 */
  skippedKey: string;
  /** 用户点「稍后」的版本 key + 本地日期（YYYY-MM-DD），当天不再弹 */
  snoozedKey: string;
  snoozedOn: string;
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
        skippedKey: typeof p.skippedKey === "string" ? p.skippedKey : "",
        snoozedKey: typeof p.snoozedKey === "string" ? p.snoozedKey : "",
        snoozedOn: typeof p.snoozedOn === "string" ? p.snoozedOn : "",
        latest: p.latest,
      };
    }
  } catch { /* 坏数据当没查过 */ }
  return { lastCheckAt: 0, dismissedKey: "", skippedKey: "", snoozedKey: "", snoozedOn: "" };
}

const persisted = loadPersisted();
{
  // 缓存的 latest 是旧版本 App 在更新前查到的，isNewer 是当时的判定：
  // 装上新版后必须按当前构建号重判。相等/更旧一律清掉并允许立即重查，
  // 否则同版本会误报「发现新版本」（v1.0.244 真机 bug：缓存 #244 在
  // 已装 244 后仍弹窗，且自动检查优先弹缓存、24h 内不联网核对）。
  const cached = persisted.latest;
  if (cached && APP_BUILD_NUMBER > 0) {
    if (isUpdateNewerThanCurrent(cached, APP_BUILD_NUMBER, APP_VERSION)) {
      cached.isNewer = true;
    } else {
      persisted.latest = undefined;
      persisted.lastCheckAt = 0;
    }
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
      skippedKey: persisted.skippedKey,
      snoozedKey: persisted.snoozedKey,
      snoozedOn: persisted.snoozedOn,
      latest: appUpdateState.latest ?? undefined,
    } satisfies Persisted));
  } catch { /* 静默 */ }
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
const APK_DIRECT_URL = `${REPO_URL}/releases/download/latest/yomari-arm64.apk`;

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
  const notes = String(data.notes ?? data.releaseNotes ?? "").trim();
  return {
    kind: "release",
    label: buildNumber ? `#${buildNumber}` : version.replace(/^v/i, ""),
    version: version.replace(/^v/i, "") || (buildNumber ? `1.0.${buildNumber}` : ""),
    notes: notes || undefined,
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
        // Release 说明去掉 CI 写的 run_id/直链样板行，剩下的才是真说明
        const notes = body
          .split("\n")
          .filter((l) => !/^run_id:/.test(l.trim()) && !l.includes("固定直链"))
          .join("\n")
          .trim();
        const info: AppUpdateInfo = {
          kind: "release",
          label: buildNo ? `#${buildNo}` : tag.replace(/^v/i, ""),
          version: buildNo ? `1.0.${buildNo}` : tag.replace(/^v/i, ""),
          notes: notes || undefined,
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
  return updateInfoKey(info);
}

/* ---------- 更新弹窗 ----------
 * 自动检查发现新版弹窗提醒（版本号/大小/说明）：
 * 「立即更新」走 App 内下载安装；「稍后」当天不再弹同一版本；
 * 「跳过此版本」记住该版本不再弹，下个版本再弹。
 * 手动检查也弹同款（用户主动查的，不受稍后/跳过限制）。
 * 限流/查不到（unknown）不弹窗，界面明说原因即可。 */
export const updatePopupState = reactive({
  show: false,
  info: null as AppUpdateInfo | null,
});

function todayKey(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 是否该为这个版本弹窗（manual=手动检查，忽略稍后/跳过；
 *  同版本/旧版本永不弹，判定按当前构建号重算、不信缓存 isNewer） */
export function shouldShowUpdatePopup(info: AppUpdateInfo, manual = false): boolean {
  return shouldShowUpdate(info, {
    manual,
    currentBuildNumber: APP_BUILD_NUMBER,
    currentVersion: APP_VERSION,
    skippedKey: persisted.skippedKey,
    dismissedKey: persisted.dismissedKey,
    snoozedKey: persisted.snoozedKey,
    snoozedOn: persisted.snoozedOn,
    today: todayKey(),
  });
}

/** 满足条件就弹窗，返回是否已弹 */
export function maybeShowUpdatePopup(info: AppUpdateInfo, manual = false): boolean {
  if (!shouldShowUpdatePopup(info, manual)) return false;
  updatePopupState.info = info;
  updatePopupState.show = true;
  return true;
}

/** 「稍后」/返回键关闭：当天不再弹同一版本，明天打开还会提醒 */
export function snoozeUpdatePopup() {
  const info = updatePopupState.info;
  if (info) {
    persisted.snoozedKey = infoKey(info);
    persisted.snoozedOn = todayKey();
    persist();
  }
  updatePopupState.show = false;
}

/** 「跳过此版本」：这个版本不再弹，下个版本再弹 */
export function skipUpdatePopup() {
  const info = updatePopupState.info;
  if (info) {
    persisted.skippedKey = infoKey(info);
    persist();
  }
  updatePopupState.show = false;
}

/** 无条件关弹窗（安装器已调起等场景，不记稍后/跳过） */
export function closeUpdatePopup() {
  updatePopupState.show = false;
}

/** 启动自动检查（设置开启时每次启动联网查）：
 *  缓存里已有新版且没被稍后/跳过时直接弹窗（稍后过的次日也靠这条再弹）；
 *  发现新版弹窗，失败/限流静默不弹。 */
export async function maybeAutoCheckAppUpdate() {
  if (!settings.autoCheckAppUpdate) return;
  const cached = appUpdateState.latest;
  if (cached && maybeShowUpdatePopup(cached)) return;
  if (Date.now() - appUpdateState.lastCheckAt < AUTO_CHECK_INTERVAL_MS) return;
  try {
    const info = await checkAppUpdate();
    maybeShowUpdatePopup(info);
  } catch { /* 自动检查失败不打扰，手动检查时再报错 */ }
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
  if (updateDownloadState.phase === "downloading") return;
  // 下载前先联网刷新版本信息：缓存的 latest 可能已落后于 Release 的 latest 包，
  // 拿旧大小/哈希校验新包必然对不上（v244 缓存 #248、包已是 #249 时真机复现）。
  let info = appUpdateState.latest;
  try { info = await checkAppUpdate(); } catch { /* 刷新失败用缓存继续 */ }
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
