/**
 * WebDAV 同步：把整份备份 JSON 同步到用户自己的 WebDAV 服务器
 * （坚果云 / Nextcloud / Alist 等），多设备共用一份 manga-reader-backup.json。
 *
 * - 服务器地址/账号/密码只存本机 localStorage 的独立键，不进备份文件，
 *   恢复备份也不会冲掉本机同步配置；密码只在请求头里以 Basic 认证发送。
 * - 手动同步：与上次同步的基线（本地内容哈希 + 云端导出时间）对比，
 *   只有一边变了就同步那一边；两边都变了（或首次同步无基线）算冲突，
 *   以时间新者为准并提示（云端较新覆盖本机前先让用户确认）。
 * - 打开自动拉取：仅当本机自上次同步后没改动、云端有新备份时才拉取覆盖；
 *   有冲突不自动覆盖，提示去设置里手动同步（同一冲突只提示一次）。
 * - 请求走 platform.httpRequest：Tauri 下 Rust 代抓无 CORS 问题；
 *   浏览器预览受 CORS 限制，多数服务器会拦，属预期降级。
 */
import { reactive } from "vue";
import { applyBackup, buildBackup, parseBackup, type BackupFile } from "./backup";
import { httpRequest } from "./platform";

const CONFIG_KEY = "manga-reader:webdav";
export const WEBDAV_FILE_NAME = "manga-reader-backup.json";

export interface WebdavConfig {
  /** 服务器目录地址（或直接填备份文件完整地址，以 .json 结尾） */
  url: string;
  username: string;
  password: string;
  /** 打开 App 时自动拉取云端新备份 */
  autoPull: boolean;
  /* 以下为同步基线/状态，本机记录，不进备份 */
  lastSyncAt: number;
  /** 上次同步成功时本地备份内容的哈希（判断本机是否改动） */
  lastSyncHash: string;
  /** 上次同步成功时云端备份的导出时间 ISO（判断云端是否改动） */
  lastRemoteExportedAt: string;
  lastError: string;
  /** 已提示过的冲突云端导出时间，避免每次打开都弹提示 */
  lastConflictRemoteAt: string;
}

const DEFAULTS: WebdavConfig = {
  url: "",
  username: "",
  password: "",
  autoPull: false,
  lastSyncAt: 0,
  lastSyncHash: "",
  lastRemoteExportedAt: "",
  lastError: "",
  lastConflictRemoteAt: "",
};

function loadConfig(): WebdavConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<WebdavConfig>;
    return {
      url: typeof parsed.url === "string" ? parsed.url : "",
      username: typeof parsed.username === "string" ? parsed.username : "",
      password: typeof parsed.password === "string" ? parsed.password : "",
      autoPull: parsed.autoPull === true,
      lastSyncAt: typeof parsed.lastSyncAt === "number" ? parsed.lastSyncAt : 0,
      lastSyncHash: typeof parsed.lastSyncHash === "string" ? parsed.lastSyncHash : "",
      lastRemoteExportedAt:
        typeof parsed.lastRemoteExportedAt === "string" ? parsed.lastRemoteExportedAt : "",
      lastError: typeof parsed.lastError === "string" ? parsed.lastError : "",
      lastConflictRemoteAt:
        typeof parsed.lastConflictRemoteAt === "string" ? parsed.lastConflictRemoteAt : "",
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export const webdav = reactive<WebdavConfig>(loadConfig());

/** 同步进行中标记（设置页按钮禁用/文案用） */
export const webdavState = reactive({ busy: false });

function saveConfig() {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(webdav));
  } catch {
    /* 存储失败静默，不阻塞同步本身 */
  }
}

/** 更新配置；换服务器/账号时旧基线作废，避免拿旧服务器的基线误判冲突。 */
export function updateWebdavConfig(patch: Partial<WebdavConfig>) {
  const serverChanged =
    (patch.url !== undefined && patch.url.trim() !== webdav.url) ||
    (patch.username !== undefined && patch.username.trim() !== webdav.username);
  Object.assign(webdav, patch);
  if (serverChanged) {
    webdav.lastSyncHash = "";
    webdav.lastRemoteExportedAt = "";
    webdav.lastConflictRemoteAt = "";
  }
  saveConfig();
}

export function webdavConfigured(): boolean {
  return !!webdav.url.trim();
}

/* ---------- 地址与认证 ---------- */

/** 规范化服务器地址：没写协议按 https；返回备份文件与所在目录的完整 URL。 */
export function webdavUrls(): { fileUrl: string; dirUrl: string } {
  let raw = webdav.url.trim();
  if (!raw) throw new Error("还没填 WebDAV 服务器地址。");
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("WebDAV 地址格式不对，请检查（例如 https://dav.example.com/dav/）。");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error("WebDAV 地址只支持 http/https。");
  }
  const path = u.pathname.replace(/\/+$/, "");
  if (/\.json$/i.test(path)) {
    u.pathname = path;
    const dir = new URL(u.toString());
    dir.pathname = path.slice(0, path.lastIndexOf("/") + 1) || "/";
    return { fileUrl: u.toString(), dirUrl: dir.toString() };
  }
  u.pathname = `${path}/${WEBDAV_FILE_NAME}`;
  const dir = new URL(u.toString());
  dir.pathname = `${path}/`;
  return { fileUrl: u.toString(), dirUrl: dir.toString() };
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  if (webdav.username || webdav.password) {
    // btoa 只吃 Latin1，账号密码可能含中文，先转 UTF-8 字节
    const bytes = new TextEncoder().encode(`${webdav.username}:${webdav.password}`);
    let bin = "";
    bytes.forEach((b) => (bin += String.fromCharCode(b)));
    headers.Authorization = `Basic ${btoa(bin)}`;
  }
  return headers;
}

function httpError(status: number, headers?: Record<string, string>): Error {
  const challenge = (headers?.["www-authenticate"] ?? "").toLowerCase();
  if (status === 401 || status === 403) {
    if (challenge.includes("digest")) {
      return new Error(
        "服务器要求 Digest 认证，暂不支持；请在服务器上改用 Basic/应用密码后重试。",
      );
    }
    return new Error(`账号或密码不对，或没有该目录权限（HTTP ${status}）。`);
  }
  if (status === 404) return new Error("服务器上找不到这个路径，请检查地址是否填对（HTTP 404）。");
  if (status === 507) return new Error("云端存储空间不足（HTTP 507）。");
  return new Error(`WebDAV 请求失败（HTTP ${status}）。`);
}

async function dav(
  method: string,
  url: string,
  headers: Record<string, string> = {},
  body?: string,
) {
  try {
    return await httpRequest(method, url, authHeaders(headers), body);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`连不上 WebDAV 服务器：${msg}`);
  }
}

/* ---------- 内容哈希与本地数据时间 ---------- */

/** 备份内容哈希（去掉导出时间）：判断本机自上次同步后是否改动。 */
function backupHash(backup: BackupFile): string {
  const text = JSON.stringify({ ...backup, exportedAt: "" });
  let fnv = 0x811c9dc5;
  let djb = 5381;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    fnv = Math.imul(fnv ^ c, 0x01000193);
    djb = Math.imul(djb, 33) ^ c;
  }
  return `${text.length}:${(fnv >>> 0).toString(36)}:${(djb >>> 0).toString(36)}`;
}

/**
 * 本机数据的最近活动时间（冲突时与云端导出时间比新旧）：
 * 取进度/书架/源/更新流/下载里最晚的时间戳；纯改设置没有时间戳，
 * 这种改动在冲突时可能被云端覆盖，手动同步的确认提示里会说明。
 */
function localDataTime(backup: BackupFile): number {
  let t = 0;
  for (const p of Object.values(backup.progress)) t = Math.max(t, p.updatedAt || 0);
  for (const i of backup.shelf) t = Math.max(t, i.addedAt || 0);
  for (const s of backup.sources) t = Math.max(t, s.addedAt || 0);
  for (const e of backup.updateFeed ?? []) t = Math.max(t, e.discoveredAt || 0);
  for (const d of Object.values(backup.downloads ?? {})) {
    t = Math.max(t, d.downloadedAt || 0);
  }
  return t;
}

function isLocalEmpty(backup: BackupFile): boolean {
  return (
    backup.shelf.length === 0 &&
    Object.keys(backup.progress).length === 0 &&
    backup.sources.length === 0
  );
}

function fmtTime(ms: number): string {
  if (!ms) return "未知时间";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/* ---------- 云端读写 ---------- */

interface RemoteBackup {
  backup: BackupFile;
  exportedAtMs: number;
}

/** 拉云端备份；云端还没有文件返回 null，文件损坏/无权限抛错。 */
async function fetchRemote(): Promise<RemoteBackup | null> {
  const { fileUrl } = webdavUrls();
  const res = await dav("GET", fileUrl, { Accept: "application/json" });
  if (res.status === 404) return null;
  if (res.status < 200 || res.status >= 300) throw httpError(res.status, res.headers);
  let backup: BackupFile;
  try {
    backup = parseBackup(res.body);
  } catch (e) {
    throw new Error(
      `云端文件不是有效的 Yomari 备份（${e instanceof Error ? e.message : String(e)}），` +
        "请检查地址是否指向正确目录，或用「上传覆盖」重建。",
    );
  }
  const ms = Date.parse(backup.exportedAt);
  return { backup, exportedAtMs: Number.isFinite(ms) ? ms : 0 };
}

/** 上传本地备份覆盖云端，返回上传的备份（导出时间为现在）。 */
async function uploadLocal(): Promise<BackupFile> {
  const backup = buildBackup();
  const { fileUrl, dirUrl } = webdavUrls();
  const body = JSON.stringify(backup, null, 2);
  const put = () =>
    dav("PUT", fileUrl, { "Content-Type": "application/json" }, body);
  let res = await put();
  if (res.status === 404 || res.status === 409) {
    // 目录不存在：先建目录再重试一次（MKCOL 405 = 已存在，无妨）
    await dav("MKCOL", dirUrl).catch(() => null);
    res = await put();
  }
  if (res.status < 200 || res.status >= 300) throw httpError(res.status, res.headers);
  return backup;
}

/** 同步成功后更新基线：之后靠它判断哪边改动过。 */
function markSynced(localHash: string, remoteExportedAt: string) {
  webdav.lastSyncAt = Date.now();
  webdav.lastSyncHash = localHash;
  webdav.lastRemoteExportedAt = remoteExportedAt;
  webdav.lastError = "";
  webdav.lastConflictRemoteAt = "";
  saveConfig();
}

function applyRemote(remote: RemoteBackup): string {
  applyBackup(remote.backup);
  // 恢复后本地内容可能被规范化（补缺省字段等），基线按恢复后的实际内容记
  markSynced(backupHash(buildBackup()), remote.backup.exportedAt);
  return (
    `已同步云端备份（${fmtTime(remote.exportedAtMs)}导出，书架 ${remote.backup.shelf.length} 部、` +
    `历史 ${Object.keys(remote.backup.progress).length} 条、源 ${remote.backup.sources.length} 个）`
  );
}

async function pushLocal(): Promise<string> {
  const uploaded = await uploadLocal();
  markSynced(backupHash(uploaded), uploaded.exportedAt);
  return `已把本机数据上传到云端（书架 ${uploaded.shelf.length} 部、历史 ${Object.keys(uploaded.progress).length} 条）`;
}

/** 测试连接：PROPFIND 目录；个别服务器不支持 PROPFIND 时退到 HEAD。 */
export async function testWebdav(): Promise<string> {
  const { dirUrl } = webdavUrls();
  let res = await dav("PROPFIND", dirUrl, { Depth: "0" });
  if (res.status === 405 || res.status === 501) {
    res = await dav("HEAD", dirUrl);
  }
  if (res.status === 207 || (res.status >= 200 && res.status < 300)) {
    return "连接成功，账号与目录可用";
  }
  throw httpError(res.status, res.headers);
}

/* ---------- 同步主逻辑 ---------- */

export interface SyncResult {
  action: "uploaded" | "downloaded" | "uptodate" | "conflict" | "skipped";
  message: string;
  /** 是否值得弹提示给用户（自动拉取的静默结果为 false） */
  notify: boolean;
}

export interface PullConfirmInfo {
  remoteExportedAtMs: number;
  localDataMs: number;
  shelfCount: number;
  historyCount: number;
  sourceCount: number;
}

/**
 * 同步一次。
 * auto=true 为打开 App 时的自动拉取：只拉不推，本机改动过就不覆盖。
 * 手动同步时云端较新且会覆盖本机改动，先经 confirmPull 让用户确认。
 */
export async function syncWebdav(options: {
  auto?: boolean;
  confirmPull?: (info: PullConfirmInfo) => Promise<boolean>;
} = {}): Promise<SyncResult> {
  if (webdavState.busy) {
    return { action: "skipped", message: "同步正在进行中", notify: false };
  }
  if (!webdavConfigured()) {
    return { action: "skipped", message: "还没配置 WebDAV", notify: false };
  }
  webdavState.busy = true;
  try {
    const local = buildBackup();
    const localHash = backupHash(local);
    const localChanged = !webdav.lastSyncHash || localHash !== webdav.lastSyncHash;
    const remote = await fetchRemote();

    if (!remote) {
      if (options.auto) {
        return { action: "skipped", message: "云端还没有备份", notify: false };
      }
      return { action: "uploaded", message: await pushLocal(), notify: true };
    }

    const remoteChanged = remote.backup.exportedAt !== webdav.lastRemoteExportedAt;

    if (!localChanged && !remoteChanged) {
      webdav.lastSyncAt = Date.now();
      webdav.lastError = "";
      saveConfig();
      return {
        action: "uptodate",
        message: `已是最新（云端备份 ${fmtTime(remote.exportedAtMs)}）`,
        notify: !options.auto,
      };
    }
    if (localChanged && !remoteChanged) {
      if (options.auto) {
        // 自动模式只拉不推，本机改动留待手动同步上传
        return { action: "skipped", message: "本机有未上传的改动", notify: false };
      }
      return { action: "uploaded", message: await pushLocal(), notify: true };
    }
    if (!localChanged && remoteChanged) {
      return { action: "downloaded", message: applyRemote(remote), notify: true };
    }

    /* 两边都改动（或首次同步无基线）：冲突，以时间新者为准 */
    if (backupHash(remote.backup) === localHash) {
      markSynced(localHash, remote.backup.exportedAt);
      return { action: "uptodate", message: "本机与云端内容相同，已是最新", notify: !options.auto };
    }
    const localMs = localDataTime(local);
    const remoteNewer = remote.exportedAtMs >= localMs;
    if (!remoteNewer) {
      if (options.auto) return conflictSkipped(remote);
      const msg = await pushLocal();
      return {
        action: "uploaded",
        message: `本机数据较新（${fmtTime(localMs)}，云端 ${fmtTime(remote.exportedAtMs)}），${msg}`,
        notify: true,
      };
    }
    // 云端较新：本机为空直接拉（新设备首次同步）；自动模式不覆盖有数据的本机
    if (isLocalEmpty(local)) {
      return { action: "downloaded", message: applyRemote(remote), notify: true };
    }
    if (options.auto) return conflictSkipped(remote);
    const ok = options.confirmPull
      ? await options.confirmPull({
          remoteExportedAtMs: remote.exportedAtMs,
          localDataMs: localMs,
          shelfCount: remote.backup.shelf.length,
          historyCount: Object.keys(remote.backup.progress).length,
          sourceCount: remote.backup.sources.length,
        })
      : false;
    if (!ok) {
      return {
        action: "conflict",
        message: "已取消同步，本机与云端都保留原样；想保留本机可用「上传覆盖」",
        notify: true,
      };
    }
    const msg = applyRemote(remote);
    return {
      action: "downloaded",
      message: `云端备份较新（${fmtTime(remote.exportedAtMs)}，本机 ${fmtTime(localMs)}），${msg}`,
      notify: true,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    webdav.lastError = msg;
    saveConfig();
    if (options.auto) return { action: "skipped", message: msg, notify: false };
    throw e;
  } finally {
    webdavState.busy = false;
  }
}

/** 自动模式遇冲突：不覆盖任何一边，同一冲突只提示一次。 */
function conflictSkipped(remote: RemoteBackup): SyncResult {
  const already = webdav.lastConflictRemoteAt === remote.backup.exportedAt;
  webdav.lastConflictRemoteAt = remote.backup.exportedAt;
  saveConfig();
  return {
    action: "conflict",
    message: "本机与云端都有改动，未自动覆盖；请到设置→备份与存储手动同步",
    notify: !already,
  };
}

/** 强制上传覆盖云端（设置页按钮，调用前 UI 先确认）。 */
export async function forceUploadWebdav(): Promise<string> {
  if (webdavState.busy) throw new Error("同步正在进行中");
  webdavState.busy = true;
  try {
    return await pushLocal();
  } catch (e) {
    webdav.lastError = e instanceof Error ? e.message : String(e);
    saveConfig();
    throw e;
  } finally {
    webdavState.busy = false;
  }
}

/** 强制下载覆盖本机（设置页按钮，调用前 UI 先确认）。 */
export async function forceDownloadWebdav(): Promise<string> {
  if (webdavState.busy) throw new Error("同步正在进行中");
  webdavState.busy = true;
  try {
    const remote = await fetchRemote();
    if (!remote) throw new Error("云端还没有备份文件，先在一台设备上同步上传。");
    return applyRemote(remote);
  } catch (e) {
    webdav.lastError = e instanceof Error ? e.message : String(e);
    saveConfig();
    throw e;
  } finally {
    webdavState.busy = false;
  }
}

/** 打开 App 时的自动拉取：未开启/未配置直接跳过，结果需要提示时回调。 */
export async function maybeAutoPullWebdav(notify: (msg: string) => void) {
  if (!webdav.autoPull || !webdavConfigured()) return;
  const result = await syncWebdav({ auto: true });
  if (result.notify && result.message) notify(result.message);
}
