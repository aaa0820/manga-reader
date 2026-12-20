<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from "vue";
import { getSource, listSources } from "../sources";
import { loadStoredSources } from "../sources/venera";
import {
  ACCENTS,
  clearHistory,
  createCategory,
  deleteCategory,
  renameCategory,
  setCategoryHidden,
  settings,
  setAccent,
  setWallpaperImage,
  wallpaperImage,
  setHomeSource,
  setTheme,
  store,
  updateSettings,
} from "../store";
import {
  applyBackup,
  backupFileName,
  buildBackup,
  parseBackup,
  type BackupFile,
} from "../backup";
import {
  clearImageCache,
  exportBackupFile,
  imageCacheStats,
  isTauri,
  type CacheStats,
} from "../platform";
import {
  cancelDownloadTask,
  cancelQueuedDownloads,
  clearDownloads,
  clearFailedDownloads,
  downloadQueue,
  downloadQueueState,
  downloads,
  kickDownloadQueue,
  removeDownload,
  retryAllFailedDownloads,
  retryDownloadTask,
  setDownloadQueuePaused,
  type DownloadTask,
} from "../downloads";
import {
  forceDownloadWebdav,
  forceUploadWebdav,
  syncWebdav,
  testWebdav,
  updateWebdavConfig,
  webdav,
  webdavConfigured,
  webdavState,
  type PullConfirmInfo,
} from "../webdav";
import { exportChapterCbz } from "../exportCbz";
import {
  aiConfig,
  aiConfigured,
  aiTranslationCount,
  clearAiTranslations,
  testAiConnection,
  updateAiConfig,
} from "../aiTranslate";
import type { DownloadedChapter } from "../downloads";
import ReaderSettings from "../components/ReaderSettings.vue";
import LocalImport from "../components/LocalImport.vue";
import CachedImage from "../components/CachedImage.vue";
import {
  assignBookToSeries,
  autoGroupLocalBooks,
  createLocalSeries,
  deleteLocalBook,
  localBooks,
  localSeries,
  LOCAL_SOURCE_ID,
  parseVolumeTitle,
  seriesOfBook,
} from "../local";
import Icon from "../components/Icon.vue";
import { formatDuration, statsStreak, statsToday } from "../stats";
import { registerBackHandler } from "../back";
import { t } from "../i18n";
import {
  disableLock,
  lockNow,
  lockState,
  setAutoLockMinutes,
  setLockPassword,
  verifyLockPassword,
  type AutoLockMinutes,
} from "../appLock";
import {
  APP_BUILD_ID,
  APP_BUILD_NUMBER,
  APP_COMMIT,
  APP_VERSION,
  appUpdateState,
  checkAppUpdate,
} from "../appUpdate";
import {
  checkProgressText,
  checkShelfUpdates,
  checkingUpdates,
  lastCheckResults,
  lastCheckedAt,
  unreadFeedCount,
} from "../updates";
import {
  notificationPermission,
  requestNotificationPermission,
  type NotifyPermission,
} from "../notify";

/**
 * 设置页：参考图式分组列表（浅灰底、分组小标题、白卡大圆角、
 * 左边彩色圆角方图标、右边当前值 + ›），功能参考 Mihon 的设置分类。
 * 每个入口点进去都有真实功能，不做假占位。
 */
const emit = defineEmits<{
  open: [sourceId: string, mangaId: string];
  goSources: [];
  goShelf: [];
  goHistory: []; goFeed: []; goStats: [];
}>();

type Sub = "appearanceHome" | "reader" | "shelfHistory" | "privacy" | "aiTranslate" | "backupStorage" | "about";
const sub = ref<Sub | null>(null);

const TITLES = computed<Record<Sub, { title: string; sub: string }>>(() => ({
  appearanceHome: { title: t("settings.appearance"), sub: t("settings.appearanceSub") },
  reader: { title: t("settings.reader"), sub: "翻页方式、显示与加载" },
  shelfHistory: { title: t("settings.shelfHistory"), sub: "书架、历史、更新检查与下载" },
  privacy: { title: t("settings.privacy"), sub: "启动密码、关键词屏蔽、隐藏分类与 NSFW 安全模式" },
  aiTranslate: { title: "AI 翻译", sub: "自备视觉模型接口，整页/框选翻译" },
  backupStorage: { title: t("settings.backup"), sub: "备份恢复、图片缓存与本地数据" },
  about: { title: t("settings.about"), sub: "版本、更新检查与软件说明" },
}));

// 二级页打开时，返回键先回设置列表（确认弹窗打开时先关弹窗）
let unregisterBack: (() => void) | undefined;
watch(sub, (v) => {
  unregisterBack?.();
  unregisterBack = v
    ? registerBackHandler(() => {
        if (confirmState.value) { confirmState.value = null; settlePullConfirm(false); }
        else sub.value = null;
        window.scrollTo(0, 0);
        return true;
      })
    : undefined;
});
onBeforeUnmount(() => unregisterBack?.());

function openSub(c: Sub) {
  sub.value = c;
  window.scrollTo(0, 0);
  if (c === "backupStorage") void refreshStorage();
  if (c === "shelfHistory") void refreshNotifyPerm();
}
function backToList() {
  sub.value = null;
  window.scrollTo(0, 0);
}

/* ---------- 通用：确认弹窗 / 轻提示 ---------- */
const confirmState = ref<{
  title: string;
  desc: string;
  actionLabel: string;
  danger?: boolean;
  run: () => void | Promise<void>;
} | null>(null);
const toast = ref("");
let toastTimer: ReturnType<typeof setTimeout> | undefined;
function showToast(msg: string) {
  toast.value = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ""), msg.length > 24 ? 4600 : 2600);
}
async function runConfirm() {
  const c = confirmState.value;
  confirmState.value = null;
  if (!c) return;
  try {
    await c.run();
  } catch (e) {
    showToast(`操作失败：${e instanceof Error ? e.message : String(e)}`);
  }
}

/* ---------- 摘要值 ---------- */
const accentName = computed(
  () => ACCENTS.find((a) => a.id === settings.accent)?.name ?? "雾蓝",
);
const exploreSources = computed(() => listSources().filter((s) => s.explore?.length));
const homeSourceName = computed(() => {
  const picked = exploreSources.value.find((s) => s.id === settings.homeSourceId);
  return picked?.name ?? exploreSources.value[0]?.name ?? "—";
});
const effectiveHomeSourceId = computed(
  () =>
    exploreSources.value.find((s) => s.id === settings.homeSourceId)?.id ??
    exploreSources.value[0]?.id,
);
const shelfCount = computed(() => store.shelf.length);
const historyCount = computed(() => Object.keys(store.progress).length);
const storedSourceCount = computed(() => {
  void listSources(); // 依赖 sourcesVersion，源增删后刷新
  return loadStoredSources().length;
});
const sourceSummary = computed(() => {
  void listSources(); // 依赖 sourcesVersion，源增删/启停后刷新
  const custom = loadStoredSources();
  const enabled = custom.filter((s) => s.enabled).length;
  return custom.length
    ? `${custom.length} 个 · ${enabled} 启用`
    : "未添加源";
});
const shelfSortLabel = computed(
  () =>
    ({ added: "最近添加", recent: "最近阅读", title: "名称" })[settings.shelfSort],
);
const readerSummary = computed(
  () =>
    `${settings.readerMode === "scroll" ? "上下滚动" : "左右翻页"} · ${
      settings.pageDirection === "ltr" ? "左→右" : "右→左"
    }`,
);

/* ---------- 检查更新（书架新章节） ----------
 * 实现在 updates.ts，与 Feed 更新流页共用状态：新话会写入更新流，
 * 哪边发起检查都一样，这里只展示逐本结果。 */
const checking = checkingUpdates;
const checkProgress = checkProgressText;
const updateResults = lastCheckResults;
const lastCheckedLabel = computed(() => {
  if (!lastCheckedAt.value) return "还没检查过";
  const d = new Date(lastCheckedAt.value);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `上次 ${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
});

async function checkUpdates() {
  const outcome = await checkShelfUpdates();
  if (!outcome) return;
  showToast(
    outcome.newTotal > 0
      ? `发现 ${outcome.newTotal} 话新章节${outcome.autoQueued ? `，已自动加入下载队列 ${outcome.autoQueued} 话` : ""}`
      : outcome.failed
        ? `检查完成，${outcome.failed} 本失败（源站问题）`
        : "检查完成，暂无新章节",
  );
}

/* ---------- 追更自动检查 + 新话通知 ---------- */
const notifyPerm = ref<NotifyPermission>("prompt");
async function refreshNotifyPerm() {
  notifyPerm.value = await notificationPermission();
}
async function toggleAutoCheck() {
  const next = !settings.autoCheckShelfUpdates;
  updateSettings({ autoCheckShelfUpdates: next });
  if (next) {
    showToast("已开启：打开 App 时自动检查书架新话（6 小时内不重复查）");
    if (settings.notifyNewChapters) await refreshNotifyPerm();
  }
}
async function toggleNotifyNew() {
  if (settings.notifyNewChapters) {
    updateSettings({ notifyNewChapters: false });
    return;
  }
  // 打开时当场请求系统通知权限；被拒/不支持则保持关闭并说明退路
  const perm = await requestNotificationPermission();
  notifyPerm.value = perm;
  if (perm === "granted") {
    updateSettings({ notifyNewChapters: true });
    showToast("已开启：自动检查发现新话时发系统通知");
  } else if (perm === "unsupported") {
    showToast("当前环境不支持系统通知，发现新话时会在 App 内提示");
  } else {
    showToast("通知权限未授予，发现新话时会在 App 内提示；可在系统设置里允许通知后重试");
  }
}
const notifyPermLabel = computed(() =>
  notifyPerm.value === "granted"
    ? "系统通知已授权"
    : notifyPerm.value === "unsupported"
      ? "当前环境不支持系统通知，退 App 内提示"
      : "未授权时退 App 内提示，打开开关会请求权限",
);

/* ---------- 备份与恢复 ---------- */
const exporting = ref(false);
async function exportBackup() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const content = JSON.stringify(buildBackup(), null, 2);
    const filename = backupFileName();
    const path = await exportBackupFile(filename, content);
    if (path) {
      showToast(`备份已保存：${path}`);
    } else {
      // 浏览器预览：Blob 下载
      const url = URL.createObjectURL(
        new Blob([content], { type: "application/json" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      showToast("备份文件已开始下载");
    }
  } catch (e) {
    showToast(`导出失败：${e instanceof Error ? e.message : String(e)}`);
  } finally {
    exporting.value = false;
  }
}

const fileInput = ref<HTMLInputElement | null>(null);
async function onImportFile(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  let backup: BackupFile;
  try {
    backup = parseBackup(await file.text());
  } catch (e) {
    showToast(e instanceof Error ? e.message : "备份文件无法解析");
    return;
  }
  confirmState.value = {
    title: "恢复这份备份？",
    desc:
      `导出时间 ${new Date(backup.exportedAt).toLocaleString()}，含书架 ${backup.shelf.length} 部、` +
      `历史 ${Object.keys(backup.progress).length} 条、漫画源 ${backup.sources.length} 个。` +
      "恢复会整体覆盖当前书架、历史、设置与源，无法撤销。",
    actionLabel: "覆盖恢复",
    danger: true,
    run: () => {
      applyBackup(backup);
      showToast("恢复完成");
    },
  };
}

/* ---------- WebDAV 同步 ----------
 * 配置（地址/账号/密码）只存本机独立键，不进备份；输入框先放本地 ref，
 * 失焦或点同步/测试时才提交，换服务器/账号会作废旧同步基线。 */
const davUrl = ref(webdav.url);
const davUsername = ref(webdav.username);
const davPassword = ref(webdav.password);
const davShowPassword = ref(false);
function commitDavConfig() {
  updateWebdavConfig({
    url: davUrl.value.trim(),
    username: davUsername.value.trim(),
    password: davPassword.value,
  });
}
const davBusy = computed(() => webdavState.busy);
const davStatus = computed(() => {
  if (davBusy.value) return "同步中…";
  if (!webdavConfigured()) return "未配置";
  if (webdav.lastError) return `上次失败：${webdav.lastError}`;
  if (!webdav.lastSyncAt) return "已配置，还没同步过";
  const d = new Date(webdav.lastSyncAt);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `上次同步 ${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
});
function toggleDavAutoPull() {
  commitDavConfig();
  updateWebdavConfig({ autoPull: !webdav.autoPull });
  showToast(
    webdav.autoPull
      ? "已开启：打开 App 时自动拉取云端新备份（本机改动过则不覆盖）"
      : "已关闭打开自动拉取",
  );
}
/* 冲突且云端较新时，同步流程等这个确认（取消/返回键都要结算 Promise） */
let pullConfirmResolve: ((ok: boolean) => void) | null = null;
function settlePullConfirm(ok: boolean) {
  pullConfirmResolve?.(ok);
  pullConfirmResolve = null;
}
function confirmDavPull(info: PullConfirmInfo): Promise<boolean> {
  const fmt = (ms: number) =>
    ms ? new Date(ms).toLocaleString() : "未知时间";
  return new Promise((resolve) => {
    pullConfirmResolve = resolve;
    confirmState.value = {
      title: "云端备份较新，覆盖本机？",
      desc:
        `本机与云端都有改动。云端备份导出于 ${fmt(info.remoteExportedAtMs)}，` +
        `本机最近活动 ${fmt(info.localDataMs)}，按时间新者为准将用云端覆盖本机` +
        `（书架 ${info.shelfCount} 部、历史 ${info.historyCount} 条、源 ${info.sourceCount} 个）。` +
        "本机未上传的改动会丢失；想保留本机请取消后用「上传覆盖」。",
      actionLabel: "用云端覆盖",
      danger: true,
      run: () => settlePullConfirm(true),
    };
  });
}
async function runDav(action: () => Promise<string>) {
  commitDavConfig();
  if (!webdavConfigured()) {
    showToast("先填 WebDAV 服务器地址");
    return;
  }
  try {
    showToast(await action());
  } catch (e) {
    showToast(e instanceof Error ? e.message : String(e));
  }
}
const testDav = () => runDav(testWebdav);
const syncDav = () =>
  runDav(async () => (await syncWebdav({ confirmPull: confirmDavPull })).message);
function askForceUploadDav() {
  commitDavConfig();
  if (!webdavConfigured()) return showToast("先填 WebDAV 服务器地址");
  confirmState.value = {
    title: "上传覆盖云端？",
    desc: "将用本机当前数据覆盖云端备份，其他设备之后同步会拿到这份。云端旧备份无法恢复。",
    actionLabel: "上传覆盖",
    run: async () => showToast(await forceUploadWebdav()),
  };
}
function askForceDownloadDav() {
  commitDavConfig();
  if (!webdavConfigured()) return showToast("先填 WebDAV 服务器地址");
  confirmState.value = {
    title: "下载覆盖本机？",
    desc: "将用云端备份整体覆盖本机书架、历史、设置与源，本机未上传的改动会丢失，无法撤销。同步配置（地址/账号/密码）保留本机的。",
    actionLabel: "下载覆盖",
    danger: true,
    run: async () => showToast(await forceDownloadWebdav()),
  };
}

/* ---------- AI 翻译 ----------
 * 配置（地址/Key/模型）只存本机独立键，不进备份；输入框先放本地 ref，
 * 失焦或点测试时才提交（与 WebDAV 同一套路）。 */
const aiUrl = ref(aiConfig.baseUrl);
const aiKey = ref(aiConfig.apiKey);
const aiModel = ref(aiConfig.model);
const aiTargetLang = ref(aiConfig.targetLang);
const aiSourceLang = ref(aiConfig.sourceLang);
const aiShowKey = ref(false);
const aiTesting = ref(false);
const aiTestResult = ref("");
function commitAiConfig() {
  updateAiConfig({
    baseUrl: aiUrl.value.trim(),
    apiKey: aiKey.value.trim(),
    model: aiModel.value.trim(),
    targetLang: aiTargetLang.value.trim() || "简体中文",
    sourceLang: aiSourceLang.value.trim() || "自动检测",
  });
}
const aiCacheCount = computed(() => aiTranslationCount());
async function testAi() {
  commitAiConfig();
  if (!aiConfigured()) {
    showToast("先填接口地址和模型名");
    return;
  }
  aiTesting.value = true;
  aiTestResult.value = "";
  try {
    aiTestResult.value = await testAiConnection();
    showToast("AI 接口连接成功");
  } catch (e) {
    aiTestResult.value = e instanceof Error ? e.message : String(e);
    showToast("AI 接口连接失败，看下方说明");
  } finally {
    aiTesting.value = false;
  }
}
function askClearAiCache() {
  confirmState.value = {
    title: "清空译文缓存？",
    desc: `将删除已缓存的 ${aiCacheCount.value} 页译文，之后看这些页要重新翻译（重新花额度）。接口配置不受影响。`,
    actionLabel: "清空缓存",
    danger: true,
    run: () => {
      clearAiTranslations();
      showToast("译文缓存已清空");
    },
  };
}

/* ---------- 存储与缓存 ---------- */
const cacheStats = ref<CacheStats | null>(null);
const cacheLoading = ref(false);
const localBytes = ref(0);
function measureLocalStorage(): number {
  let bytes = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      // localStorage 按 UTF-16 存，粗估每字符 2 字节
      bytes += (k.length + (localStorage.getItem(k)?.length ?? 0)) * 2;
    }
  } catch { /* 隐私模式等 */ }
  return bytes;
}
async function refreshStorage() {
  localBytes.value = measureLocalStorage();
  if (!isTauri) {
    cacheStats.value = null;
    return;
  }
  cacheLoading.value = true;
  try {
    cacheStats.value = await imageCacheStats();
  } catch {
    cacheStats.value = null;
  } finally {
    cacheLoading.value = false;
  }
}
function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
const storageSummary = computed(() =>
  cacheStats.value
    ? `图片缓存 ${fmtBytes(cacheStats.value.bytes)}`
    : `本地数据 ${fmtBytes(localBytes.value)}`,
);
function askClearCache() {
  confirmState.value = {
    title: "清空图片缓存？",
    desc: "已缓存的封面和章节图片会被删除，之后浏览会重新下载。书架、历史和源不受影响。",
    actionLabel: "清空缓存",
    danger: true,
    run: async () => {
      const freed = await clearImageCache();
      await refreshStorage();
      showToast(freed == null ? "当前环境没有本地图片缓存" : `已释放 ${fmtBytes(freed)}`);
    },
  };
}
function askClearHistory() {
  confirmState.value = {
    title: "清空历史记录？",
    desc: `将删除全部 ${historyCount.value} 条阅读进度记录，书架收藏不受影响，无法撤销。`,
    actionLabel: "清空历史",
    danger: true,
    run: () => {
      clearHistory();
      showToast("历史记录已清空");
    },
  };
}

/* ---------- 关于 ---------- */
const REPO_URL = "https://github.com/aaa0820/manga-reader";
async function copyRepoUrl() {
  try {
    await navigator.clipboard.writeText(REPO_URL);
    showToast("仓库地址已复制");
  } catch {
    showToast(REPO_URL);
  }
}

/* ---------- 壁纸 / 液态玻璃 ---------- */
const WALLPAPERS = [
  { id: "none", name: "无" },
  { id: "aurora", name: "极光" },
  { id: "sunset", name: "晚霞" },
  { id: "ocean", name: "深海" },
  { id: "forest", name: "森野" },
  { id: "custom", name: "自定义" },
] as const;
const wallpaperInput = ref<HTMLInputElement | null>(null);
async function onWallpaperFile(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  try {
    // 压到长边 1600 的 JPEG 再存，避免原图撑爆 localStorage
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    setWallpaperImage(canvas.toDataURL("image/jpeg", 0.82));
    updateSettings({ wallpaper: "custom" });
    showToast("自定义壁纸已设置（只存本机，不进备份）");
  } catch {
    showToast("这张图片读不了，换一张试试");
  }
}
function pickWallpaper(id: (typeof WALLPAPERS)[number]["id"]) {
  if (id === "custom" && !wallpaperImage.value) {
    wallpaperInput.value?.click();
    return;
  }
  updateSettings({ wallpaper: id });
}
function resetGlass() {
  updateSettings({
    glassBlur: 18, glassOpacity: 36, glassSaturation: 160,
    glassHighlight: 65, cornerRadius: 18,
  });
  showToast("液态玻璃已恢复默认");
}

/* ---------- 启动密码 / 隐私锁 ----------
 * 哈希只存本机独立键，不进备份；忘记密码无后门（界面明示）。 */
const lockPasswordInput = ref("");
const lockPasswordConfirm = ref("");
const lockCurrentInput = ref("");
async function enableOrChangeLock() {
  const pw = lockPasswordInput.value;
  if (pw.length < 4) return showToast("密码至少 4 位");
  if (pw !== lockPasswordConfirm.value) return showToast("两次输入的密码不一致");
  if (lockState.enabled && !(await verifyLockPassword(lockCurrentInput.value))) {
    return showToast("当前密码不对");
  }
  await setLockPassword(pw);
  lockPasswordInput.value = lockPasswordConfirm.value = lockCurrentInput.value = "";
  showToast(lockState.enabled ? "启动密码已设置，下次打开/切后台回来需解锁" : "已设置");
}
async function askDisableLock() {
  if (!(await verifyLockPassword(lockCurrentInput.value))) {
    return showToast("先在上方输入当前密码，再点关闭");
  }
  confirmState.value = {
    title: "关闭启动密码？",
    desc: "关闭后打开 App 不再需要密码，隐藏分类等隐私设置不受影响。",
    actionLabel: "关闭密码",
    run: async () => {
      await disableLock(lockCurrentInput.value);
      lockCurrentInput.value = "";
      showToast("启动密码已关闭");
    },
  };
}
const AUTO_LOCK_OPTIONS: { value: AutoLockMinutes; label: string }[] = [
  { value: 0, label: "切后台即锁" },
  { value: 1, label: "1 分钟" },
  { value: 5, label: "5 分钟" },
  { value: 15, label: "15 分钟" },
  { value: -1, label: "仅启动时" },
];

/* ---------- 应用更新检查 ---------- */
const updateInfo = computed(() => appUpdateState.latest);
const updateStatusLabel = computed(() => {
  if (appUpdateState.checking) return t("update.checking");
  const info = updateInfo.value;
  if (!info) return appUpdateState.lastCheckAt ? t("update.latest") : "还没检查过";
  if (info.isNewer) {
    return info.kind === "release"
      ? t("update.available", { v: info.label.startsWith("#") ? `Build ${info.label}` : `v${info.label}` })
      : t("update.newBuild", { n: info.label });
  }
  return info.kind === "release"
    ? `最新版 ${info.label.startsWith("#") ? `Build ${info.label}` : `v${info.label}`}，${t("update.latest")}`
    : `最新构建 Build #${info.label}${APP_BUILD_ID ? `，${t("update.latest")}` : "（当前为本地构建，无法比新旧）"}`;
});
async function runAppUpdateCheck() {
  try {
    const info = await checkAppUpdate();
    showToast(info.isNewer ? updateStatusLabel.value : t("update.latest"));
  } catch (e) {
    showToast(t("update.failed", { e: e instanceof Error ? e.message : String(e) }));
  }
}
async function openUpdatePage() {
  const url = updateInfo.value?.url ?? REPO_URL;
  if (!isTauri) {
    window.open(url, "_blank", "noopener");
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    showToast("下载页地址已复制，粘贴到浏览器打开");
  } catch {
    showToast(url);
  }
}

onMounted(() => {
  localBytes.value = measureLocalStorage();
  if (isTauri) void refreshStorage();
});
// KeepAlive 缓存下 onMounted 只跑一次，回来时刷新占用数据
onActivated(() => {
  localBytes.value = measureLocalStorage();
  if (isTauri) void refreshStorage();
});
onDeactivated(() => { confirmState.value = null; settlePullConfirm(false); });

/* ---------- 下载管理 ---------- */
const downloadList = computed(() =>
  Object.entries(downloads)
    .map(([key, rec]) => ({ key, ...rec }))
    .sort((a, b) => b.downloadedAt - a.downloadedAt),
);
const downloadSummary = computed(() => {
  const chapters = downloadList.value.length;
  const pages = downloadList.value.reduce((n, r) => n + r.pages.length, 0);
  return chapters ? `${chapters} 话 · ${pages} 页` : "还没有下载";
});
const queueDownloading = computed(
  () => downloadQueue.filter((t) => t.status === "downloading"),
);
const queueWaiting = computed(
  () => downloadQueue.filter((t) => t.status === "queued"),
);
const queueFailed = computed(
  () => downloadQueue.filter((t) => t.status === "failed"),
);
const queueSummary = computed(() => {
  if (!downloadQueue.length) return "队列是空的";
  const parts = [
    queueDownloading.value.length ? `下载中 ${queueDownloading.value.length}` : "",
    queueWaiting.value.length ? `排队 ${queueWaiting.value.length}` : "",
    queueFailed.value.length ? `失败 ${queueFailed.value.length}` : "",
    downloadQueueState.paused ? "已暂停" : "",
  ].filter(Boolean);
  return parts.join(" · ");
});
function taskStatusLabel(t: DownloadTask): string {
  if (t.status === "queued") return downloadQueueState.paused ? "排队中（队列已暂停）" : "排队中";
  if (t.status === "failed") return `失败：${t.error ?? "未知错误"}`;
  return t.totalPages ? `下载中 ${t.donePages}/${t.totalPages} 页` : "获取页列表…";
}
function taskPercent(t: DownloadTask): number {
  if (t.status !== "downloading" || !t.totalPages) return 0;
  return Math.min(100, Math.round((t.donePages / t.totalPages) * 100));
}
function askCancelQueued() {
  confirmState.value = {
    title: "取消全部排队任务？",
    desc: `将取消 ${queueWaiting.value.length} 话排队中的下载，正在下载和失败待重试的不受影响。`,
    actionLabel: "全部取消",
    danger: true,
    run: () => showToast(`已取消 ${cancelQueuedDownloads()} 话排队任务`),
  };
}
function askClearDownloads() {
  confirmState.value = {
    title: "删除全部下载记录？",
    desc: "已下载章节的记录会被删除，图片文件仍留在图片缓存里（可在存储与缓存里清空）。",
    actionLabel: "全部删除",
    danger: true,
    run: () => {
      clearDownloads();
      showToast("下载记录已清空");
    },
  };
}

/* ---------- 下载导出 CBZ ---------- */
const exportingKey = ref("");
const exportingAll = ref(false);
async function exportOneCbz(rec: DownloadedChapter & { key: string }) {
  if (exportingKey.value || exportingAll.value) return;
  exportingKey.value = rec.key;
  try {
    const path = await exportChapterCbz(rec);
    showToast(`CBZ 已导出：${path}`);
  } catch (e) {
    showToast(`导出失败：${e instanceof Error ? e.message : String(e)}`);
  } finally {
    exportingKey.value = "";
  }
}
async function exportAllCbz() {
  if (exportingAll.value || exportingKey.value || !downloadList.value.length) return;
  exportingAll.value = true;
  let ok = 0;
  const total = downloadList.value.length;
  try {
    for (const rec of downloadList.value) {
      exportingKey.value = rec.key;
      showToast(`正在导出 CBZ…${ok + 1}/${total}`);
      try {
        await exportChapterCbz(rec);
        ok++;
      } catch {
        /* 单话失败继续其余，最后汇总 */
      }
    }
    showToast(
      ok === total
        ? `已导出 ${ok} 话 CBZ 到下载目录`
        : `导出完成：成功 ${ok}/${total} 话，失败的可能是图片已被清缓存且源站连不上`,
    );
  } finally {
    exportingKey.value = "";
    exportingAll.value = false;
  }
}

/* ---------- 本地漫画管理 ---------- */
const localTotalBytes = computed(() =>
  localBooks.reduce((n, b) => n + b.bytes, 0),
);
function runAutoGroup() {
  const changed = autoGroupLocalBooks(true);
  showToast(
    changed
      ? `已归组 ${changed} 个系列，书架里合并成合集卡`
      : "没有可自动归组的同系列本地书",
  );
}
function onAssignSeries(bookId: string, title: string, value: string) {
  if (value === "__new") {
    const series = createLocalSeries(parseVolumeTitle(title).base || title, [bookId]);
    showToast(series ? `已新建系列「${series.name}」，其他卷选这个系列即可并入` : "新建系列失败");
  } else if (value === "") {
    assignBookToSeries(bookId, null);
    showToast("已移出合集");
  } else {
    assignBookToSeries(bookId, value);
    showToast("已归入合集");
  }
}
function askDeleteLocalBook(id: string, title: string) {
  confirmState.value = {
    title: `删除本地漫画《${title}》？`,
    desc: "导入的文件、书架条目和阅读进度会一起删除，无法撤销。原文件不受影响。",
    actionLabel: "删除",
    danger: true,
    run: async () => {
      await deleteLocalBook(id);
      showToast("本地漫画已删除");
    },
  };
}

/* ---------- 书架分类管理 ---------- */
const newCategoryName = ref("");
const renamingId = ref<string | null>(null);
const renameText = ref("");
function addCategory() {
  const cat = createCategory(newCategoryName.value);
  if (!cat) {
    showToast(newCategoryName.value.trim() ? "已有同名分类" : "先输入分类名");
    return;
  }
  newCategoryName.value = "";
  showToast(`已创建分类「${cat.name}」`);
}
function startRename(id: string, name: string) {
  renamingId.value = id;
  renameText.value = name;
}
function commitRename() {
  if (!renamingId.value) return;
  if (!renameCategory(renamingId.value, renameText.value)) {
    showToast("分类名为空或与已有分类重名");
    return;
  }
  renamingId.value = null;
  showToast("分类已重命名");
}
function askDeleteCategory(id: string, name: string) {
  confirmState.value = {
    title: `删除分类「${name}」？`,
    desc: "分类里的漫画会保留在书架，只是移出这个分类。",
    actionLabel: "删除分类",
    danger: true,
    run: () => {
      deleteCategory(id);
      showToast("分类已删除");
    },
  };
}
function categoryCount(id: string): number {
  return store.shelf.filter((i) => i.categoryIds?.includes(id)).length;
}

/* ---------- 屏蔽与隐私 ---------- */
const newBlockedKeyword = ref("");
const nsfwModeLabel = computed(() =>
  settings.nsfwSafeMode === "blur" ? "模糊封面"
  : settings.nsfwSafeMode === "hide" ? "直接隐藏" : "关闭",
);
function addBlockedKeyword() {
  const word = newBlockedKeyword.value.trim();
  if (!word) { showToast("先输入要屏蔽的词"); return; }
  if (settings.blockedKeywords.some((w) => w.toLowerCase() === word.toLowerCase())) {
    showToast("这个词已经在屏蔽列表里");
    return;
  }
  updateSettings({ blockedKeywords: [...settings.blockedKeywords, word] });
  newBlockedKeyword.value = "";
  showToast(`已屏蔽「${word}」，首页/搜索不再显示命中的漫画`);
}
function removeBlockedKeyword(word: string) {
  updateSettings({
    blockedKeywords: settings.blockedKeywords.filter((w) => w !== word),
  });
}
function toggleCategoryHidden(id: string, name: string, hidden: boolean) {
  setCategoryHidden(id, !hidden);
  showToast(hidden ? `分类「${name}」已取消隐藏` : `分类「${name}」已隐藏，书架需手动显示`);
}

/* ---------- 一级菜单定义 ---------- */
interface MenuRow {
  icon: string;
  color: string;
  title: string;
  /** 标题下方 12px 灰字说明（参考图式），长摘要放这里不挤右侧 */
  sub: string;
  /** 右侧当前值小字，保持短，不截断 */
  value?: string;
  action: () => void;
}
const groups = computed<{ title: string; rows: MenuRow[] }[]>(() => [
  {
    title: t("settings.group.personal"),
    rows: [
      {
        icon: "palette", color: "#7a4fe0", title: t("settings.appearance"),
        sub: `风格色 · 深浅色 · 首页源 ${homeSourceName.value}`,
        value: `${accentName.value} · ${settings.theme === "light" ? "浅色" : "深色"}`,
        action: () => openSub("appearanceHome"),
      },
      {
        icon: "scroll", color: "#0f8a6d", title: t("settings.reader"),
        sub: "阅读模式 · 翻页 · 滤镜",
        value: readerSummary.value,
        action: () => openSub("reader"),
      },
    ],
  },
  {
    title: t("settings.group.shelf"),
    rows: [
      {
        icon: "book", color: "#f2994a", title: t("settings.shelfHistory"),
        sub: `历史 ${historyCount.value} 条 · ${checking.value ? "检查更新中…" : downloadQueue.length ? `下载队列 ${queueSummary.value}` : downloadSummary.value}`,
        value: `${shelfCount.value} 部`,
        action: () => openSub("shelfHistory"),
      },
      {
        icon: "chart", color: "#2f9e6e", title: t("settings.stats"),
        sub: `今日 ${formatDuration(statsToday.value.seconds)} · ${statsToday.value.pages} 页 · 连续 ${statsStreak.value} 天`,
        value: statsToday.value.seconds ? formatDuration(statsToday.value.seconds) : "未读",
        action: () => emit("goStats"),
      },
      {
        icon: "eyeOff", color: "#5b6b7f", title: t("settings.privacy"),
        sub: `启动密码${lockState.enabled ? "已开启" : "未开启"} · 屏蔽词 ${settings.blockedKeywords.length} 个 · 安全模式${nsfwModeLabel.value}`,
        value: lockState.enabled ? "已锁定保护" : settings.nsfwSafeMode === "off" ? "未开启" : nsfwModeLabel.value,
        action: () => openSub("privacy"),
      },
    ],
  },
  {
    title: t("settings.group.services"),
    rows: [
      {
        icon: "layers", color: "#00a8a8", title: t("settings.sources"),
        sub: "添加 · 启停 · 插件仓库",
        value: sourceSummary.value,
        action: () => emit("goSources"),
      },
      {
        icon: "sparkles", color: "#d6336c", title: "AI 翻译",
        sub: aiConfigured() ? `整页/框选 · 已缓存 ${aiCacheCount.value} 页译文` : "自备视觉模型接口 · 整页/框选翻译",
        value: aiConfigured() ? aiConfig.model : "未配置",
        action: () => openSub("aiTranslate"),
      },
      {
        icon: "cloud", color: "#2f80ed", title: t("settings.backup"),
        sub: `导出导入 · WebDAV ${webdavConfigured() ? (webdav.autoPull ? "自动拉取开" : "已配置") : "未配置"}`,
        value: storageSummary.value,
        action: () => openSub("backupStorage"),
      },
      {
        icon: "info", color: "#828282", title: t("settings.about"),
        sub: updateInfo.value?.isNewer ? updateStatusLabel.value : "版本、更新检查与开源信息",
        value: updateInfo.value?.isNewer ? "有新版" : `v${APP_VERSION}`,
        action: () => openSub("about"),
      },
    ],
  },
]);
</script>

<template>
  <div class="page settings-page">
    <!-- 一级：分组菜单（参考图样式） -->
    <template v-if="!sub">
      <div class="page-head-lg">
        <h1>{{ t("settings.title") }}</h1>
        <p>{{ t("settings.sub") }}</p>
      </div>
      <template v-for="g in groups" :key="g.title">
        <div class="set-menu-group-title">{{ g.title }}</div>
        <section class="set-menu-card">
          <button
            v-for="row in g.rows"
            :key="row.title"
            class="set-menu-row"
            @click="row.action()"
          >
            <span class="set-menu-icon" :style="{ background: row.color }">
              <Icon :name="row.icon" :size="19" />
            </span>
            <span class="set-menu-main">
              <span class="set-menu-title">{{ row.title }}</span>
              <small class="set-menu-sub">{{ row.sub }}</small>
            </span>
            <span v-if="row.value" class="set-menu-value">{{ row.value }}</span>
            <Icon name="chevronRight" :size="16" class="set-menu-chev" />
          </button>
        </section>
      </template>
    </template>

    <!-- 二级页 -->
    <template v-else>
      <div class="set-sub-head">
        <button class="round-btn set-sub-back" aria-label="返回设置" @click="backToList">
          <Icon name="back" :size="19" />
        </button>
        <div class="set-sub-head-main">
          <h1>{{ TITLES[sub].title }}</h1>
          <p>{{ TITLES[sub].sub }}</p>
        </div>
      </div>

      <!-- 外观与首页 -->
      <template v-if="sub === 'appearanceHome'">
        <div class="set-group-title">主题</div>
        <section class="set-card">
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon :name="settings.theme === 'light' ? 'sun' : 'moon'" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">主题</span>
              <small>{{ settings.theme === "light" ? "浅色 · 清爽明亮" : "深色 · 夜间护眼" }}</small>
            </span>
            <div class="segmented">
              <button :class="{ active: settings.theme === 'light' }" @click="setTheme('light')">浅色</button>
              <button :class="{ active: settings.theme === 'dark' }" @click="setTheme('dark')">深色</button>
            </div>
          </div>
          <div class="set-row set-row-col">
            <div class="set-row-head">
              <span class="set-icon"><Icon name="palette" :size="18" /></span>
              <span class="set-main">
                <span class="set-title">风格色</span>
                <small>当前 {{ accentName }} · 全局主色，与快捷入口共用</small>
              </span>
            </div>
            <div class="quick-styles settings-styles">
              <button
                v-for="a in ACCENTS"
                :key="a.id"
                class="quick-style"
                :class="{ active: settings.accent === a.id }"
                :aria-label="`风格 ${a.name}`"
                @click="setAccent(a.id)"
              >
                <span
                  class="quick-style-dot"
                  :style="{
                    background: `linear-gradient(135deg, var(--surface) 50%, ${
                      settings.theme === 'dark' ? a.dark.primary : a.light.primary
                    } 50%)`,
                  }"
                ></span>
                <span class="quick-style-name">{{ a.name }}</span>
              </button>
            </div>
          </div>
        </section>

        <div class="set-group-title">{{ t("settings.language") }}</div>
        <section class="set-card">
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon name="globe" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">{{ t("settings.language") }}</span>
              <small>{{ t("settings.languageSub") }}</small>
            </span>
            <div class="segmented">
              <button :class="{ active: settings.language === 'zh' }"
                @click="updateSettings({ language: 'zh' })">中文</button>
              <button :class="{ active: settings.language === 'en' }"
                @click="updateSettings({ language: 'en' })">English</button>
            </div>
          </div>
        </section>

        <div class="set-group-title">背景壁纸</div>
        <section class="set-card">
          <div class="wallpaper-grid">
            <button
              v-for="w in WALLPAPERS" :key="w.id"
              class="wallpaper-item" :class="{ active: settings.wallpaper === w.id }"
              @click="pickWallpaper(w.id)"
            >
              <span class="wallpaper-thumb" :class="`wallpaper-${w.id}`"
                :style="w.id === 'custom' && wallpaperImage ? { backgroundImage: `url(${wallpaperImage})` } : {}"></span>
              <span>{{ w.name }}</span>
            </button>
          </div>
          <input ref="wallpaperInput" type="file" accept="image/*" hidden @change="onWallpaperFile" />
          <div v-if="settings.wallpaper === 'custom'" class="set-row">
            <span class="set-main"><span class="set-title">自定义图片</span>
              <small>只存本机、不进备份，换设备需重新选</small></span>
            <button class="btn-tonal" @click="wallpaperInput?.click()">换一张</button>
            <button class="btn-tonal" @click="setWallpaperImage(''); updateSettings({ wallpaper: 'none' })">移除</button>
          </div>
          <div v-if="settings.wallpaper !== 'none'" class="set-row set-row-col">
            <div class="set-row-head">
              <span class="set-main"><span class="set-title">壁纸压暗</span>
                <small>压暗背景保证文字可读</small></span>
              <span class="set-value">{{ settings.wallpaperDim }}%</span>
            </div>
            <input class="glass-slider" type="range" min="0" max="70" step="1"
              :value="settings.wallpaperDim" aria-label="壁纸压暗"
              @input="updateSettings({ wallpaperDim: Number(($event.target as HTMLInputElement).value) })" />
          </div>
        </section>

        <div class="set-group-title">液态玻璃</div>
        <section class="set-card">
          <div class="set-row set-row-col">
            <div class="set-row-head">
              <span class="set-main"><span class="set-title">模糊半径</span>
                <small>底栏、快捷面板、弹层的毛玻璃模糊</small></span>
              <span class="set-value">{{ settings.glassBlur }}px</span>
            </div>
            <input class="glass-slider" type="range" min="0" max="40" step="1"
              :value="settings.glassBlur" aria-label="玻璃模糊半径"
              @input="updateSettings({ glassBlur: Number(($event.target as HTMLInputElement).value) })" />
          </div>
          <div class="set-row set-row-col">
            <div class="set-row-head">
              <span class="set-main"><span class="set-title">玻璃透明度</span>
                <small>数值越小越透，壁纸/封面透出越多</small></span>
              <span class="set-value">{{ settings.glassOpacity }}%</span>
            </div>
            <input class="glass-slider" type="range" min="8" max="92" step="1"
              :value="settings.glassOpacity" aria-label="玻璃透明度"
              @input="updateSettings({ glassOpacity: Number(($event.target as HTMLInputElement).value) })" />
          </div>
          <div class="set-row set-row-col">
            <div class="set-row-head">
              <span class="set-main"><span class="set-title">透色饱和度</span>
                <small>透出的颜色鲜艳程度</small></span>
              <span class="set-value">{{ settings.glassSaturation }}%</span>
            </div>
            <input class="glass-slider" type="range" min="80" max="240" step="5"
              :value="settings.glassSaturation" aria-label="玻璃饱和度"
              @input="updateSettings({ glassSaturation: Number(($event.target as HTMLInputElement).value) })" />
          </div>
          <div class="set-row set-row-col">
            <div class="set-row-head">
              <span class="set-main"><span class="set-title">边缘高光</span>
                <small>玻璃顶部反光强度</small></span>
              <span class="set-value">{{ settings.glassHighlight }}%</span>
            </div>
            <input class="glass-slider" type="range" min="0" max="100" step="1"
              :value="settings.glassHighlight" aria-label="玻璃高光"
              @input="updateSettings({ glassHighlight: Number(($event.target as HTMLInputElement).value) })" />
          </div>
          <div class="set-row set-row-col">
            <div class="set-row-head">
              <span class="set-main"><span class="set-title">卡片圆角</span>
                <small>全局卡片圆润程度</small></span>
              <span class="set-value">{{ settings.cornerRadius }}px</span>
            </div>
            <input class="glass-slider" type="range" min="8" max="36" step="1"
              :value="settings.cornerRadius" aria-label="卡片圆角"
              @input="updateSettings({ cornerRadius: Number(($event.target as HTMLInputElement).value) })" />
          </div>
          <div class="set-row">
            <span class="set-main"><span class="set-title">恢复默认玻璃</span>
              <small>模糊 18 · 透明度 36% · 饱和 160%</small></span>
            <button class="btn-tonal" @click="resetGlass">恢复</button>
          </div>
        </section>

        <div class="set-group-title">首页展示源</div>
        <section class="set-menu-card">
          <button
            v-for="s in exploreSources"
            :key="s.id"
            class="set-menu-row"
            @click="setHomeSource(s.id)"
          >
            <span class="set-menu-icon" style="background: #e84393"><Icon name="grid" :size="19" /></span>
            <span class="set-menu-main"><span class="set-menu-title set-menu-title-ellipsis">{{ s.name }}</span></span>
            <span v-if="effectiveHomeSourceId === s.id" class="set-menu-value set-menu-value-accent">当前</span>
            <Icon v-if="effectiveHomeSourceId === s.id" name="check" :size="16" class="set-menu-check" />
          </button>
          <p v-if="!exploreSources.length" class="set-note">还没有带发现页的源，去源管理添加。</p>
        </section>
        <div class="set-group-title">轮播</div>
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon"><Icon name="image" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">顶部大图轮播</span>
              <small>关掉后首页直接从分区网格开始</small>
            </span>
            <button
              class="switch" :class="{ on: settings.homeCarousel }" role="switch"
              :aria-checked="settings.homeCarousel" aria-label="顶部大图轮播"
              @click="updateSettings({ homeCarousel: !settings.homeCarousel })"
            >
              <span class="switch-thumb"></span>
            </button>
          </div>
        </section>
      </template>

      <!-- 阅读设置 -->
      <template v-else-if="sub === 'reader'">
        <section class="set-card">
          <ReaderSettings grouped />
          <p class="set-note">阅读器底栏点齿轮也能快速调整。</p>
        </section>
      </template>

      <!-- 书架与历史 -->
      <template v-else-if="sub === 'shelfHistory'">
        <div class="set-group-title">书架设置</div>
        <section class="set-card">
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon name="sort" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">书架排序</span>
              <small>共 {{ shelfCount }} 部收藏</small>
            </span>
            <div class="segmented">
              <button :class="{ active: settings.shelfSort === 'added' }"
                @click="updateSettings({ shelfSort: 'added' })">最近添加</button>
              <button :class="{ active: settings.shelfSort === 'recent' }"
                @click="updateSettings({ shelfSort: 'recent' })">最近阅读</button>
              <button :class="{ active: settings.shelfSort === 'title' }"
                @click="updateSettings({ shelfSort: 'title' })">名称</button>
            </div>
          </div>
        </section>
        <div class="set-group-title">显示</div>
        <section class="set-card">
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon name="layers" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">书架布局</span>
              <small>网格 / 3D 立体居中 / 双排反向流动</small>
            </span>
            <div class="segmented">
              <button :class="{ active: settings.shelfLayout === 'grid' }"
                @click="updateSettings({ shelfLayout: 'grid' })">网格</button>
              <button :class="{ active: settings.shelfLayout === 'coverflow' }"
                @click="updateSettings({ shelfLayout: 'coverflow' })">3D 立体</button>
              <button :class="{ active: settings.shelfLayout === 'flow' }"
                @click="updateSettings({ shelfLayout: 'flow' })">双排流动</button>
            </div>
          </div>
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon name="grid" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">网格列数</span>
              <small>仅网格布局，自动跟随屏幕宽度</small>
            </span>
            <div class="segmented">
              <button :class="{ active: settings.shelfColumns === 0 }"
                @click="updateSettings({ shelfColumns: 0 })">自动</button>
              <button v-for="n in [2, 3, 4]" :key="n"
                :class="{ active: settings.shelfColumns === n }"
                @click="updateSettings({ shelfColumns: n })">{{ n }} 列</button>
            </div>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="clock" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">显示阅读进度</span>
              <small>封面上显示读到哪一话</small>
            </span>
            <button class="switch" :class="{ on: settings.shelfShowProgress }" role="switch"
              :aria-checked="settings.shelfShowProgress" aria-label="显示阅读进度"
              @click="updateSettings({ shelfShowProgress: !settings.shelfShowProgress })">
              <span class="switch-thumb"></span>
            </button>
          </div>
        </section>

        <div class="set-group-title">分类</div>
        <section class="set-card">
          <div v-for="c in store.categories" :key="c.id" class="set-row">
            <span class="set-icon"><Icon name="layers" :size="18" /></span>
            <span class="set-main">
              <input
                v-if="renamingId === c.id" v-model="renameText"
                class="set-inline-input" aria-label="分类新名称"
                @keyup.enter="commitRename"
              />
              <span v-else class="set-title">{{ c.name }}</span>
              <small>{{ categoryCount(c.id) }} 部</small>
            </span>
            <button v-if="renamingId === c.id" class="btn-tonal" @click="commitRename">保存</button>
            <template v-else>
              <button class="btn-tonal" @click="startRename(c.id, c.name)">重命名</button>
              <button class="btn-tonal set-danger-btn" @click="askDeleteCategory(c.id, c.name)">删除</button>
            </template>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="grid" :size="18" /></span>
            <span class="set-main">
              <input
                v-model="newCategoryName" class="set-inline-input"
                placeholder="新分类名，如：追更中" aria-label="新分类名"
                @keyup.enter="addCategory"
              />
            </span>
            <button class="btn-tonal" @click="addCategory">新建</button>
          </div>
          <p class="set-note">在漫画详情页点分类标签即可归类，书架页顶部按分类筛选。</p>
        </section>

        <section class="set-menu-card set-menu-card-gap">
          <button class="set-menu-row" @click="emit('goShelf')">
            <span class="set-menu-icon" style="background: #f2994a"><Icon name="book" :size="19" /></span>
            <span class="set-menu-title">打开书架</span>
            <span class="set-menu-value">{{ shelfCount }} 部</span>
            <Icon name="chevronRight" :size="16" class="set-menu-chev" />
          </button>
        </section>
        <div class="set-group-title">历史记录</div>
        <section class="set-menu-card">
          <button class="set-menu-row" @click="emit('goHistory')">
            <span class="set-menu-icon" style="background: #2f7bff"><Icon name="history" :size="19" /></span>
            <span class="set-menu-title">打开历史记录</span>
            <span class="set-menu-value">{{ historyCount }} 条</span>
            <Icon name="chevronRight" :size="16" class="set-menu-chev" />
          </button>
        </section>
        <section class="set-card set-menu-card-gap">
          <div class="set-row">
            <span class="set-icon"><Icon name="trash" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">清空历史记录</span>
              <small>删除全部阅读进度，书架不受影响</small>
            </span>
            <button class="btn-tonal set-danger-btn" :disabled="!historyCount" @click="askClearHistory">
              清空
            </button>
          </div>
        </section>
        <div class="set-group-title">本地漫画</div>
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon"><Icon name="upload" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">导入本地漫画</span>
              <small>CBZ / ZIP / EPUB / 7Z / CB7 / PDF / 多选图片 / 图片文件夹，导入后进书架与在线书混排</small>
            </span>
            <LocalImport variant="row" />
          </div>
          <p class="set-note">
            文件复制到 App 本地库离线阅读，断点续读与在线书一致。
            CBZ/7Z 内子文件夹自动分章，ComicInfo.xml 的书名/作者会自动识别。
            图片型 EPUB 按书内页序导入并识别书名/作者（带 DRM 的不支持）；
            PDF 逐页渲染成图片导入（加密 PDF 不支持）。
            同系列的本地书（书名带第X卷/Vol.X，或 ComicInfo/EPUB 带系列名）
            会在书架自动合并成一张合集卡，点开看各卷；下方每本也可手动归组。
          </p>
          <div v-if="localBooks.length >= 2" class="set-row">
            <span class="set-icon"><Icon name="layers" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">自动归组同系列</span>
              <small>{{ localSeries.length ? `已有 ${localSeries.length} 个合集` : "还没有合集" }} · 按系列名/卷号重新合并（会撤销之前的移出/解散）</small>
            </span>
            <button class="btn-tonal" @click="runAutoGroup">归组</button>
          </div>
        </section>
        <section v-if="localBooks.length" class="set-menu-card set-menu-card-gap">
          <div v-for="b in localBooks" :key="b.id" class="set-menu-row set-menu-row-static">
            <span class="set-local-cover">
              <CachedImage :src="b.coverUrl" :alt="b.title" />
            </span>
            <span class="set-menu-main">
              <span class="set-menu-title set-menu-title-ellipsis">{{ b.title }}</span>
              <small class="set-menu-sub">
                {{ b.format.toUpperCase() }} · {{ b.chapterCount }} 章 · {{ b.pageCount }} 页 · {{ fmtBytes(b.bytes) }}
              </small>
              <select
                class="set-series-select"
                aria-label="归入系列合集"
                :value="seriesOfBook(b.id)?.id ?? ''"
                @change="onAssignSeries(b.id, b.title, ($event.target as HTMLSelectElement).value)"
              >
                <option value="">未归组</option>
                <option v-for="sr in localSeries" :key="sr.id" :value="sr.id">
                  合集：{{ sr.name }}（{{ sr.bookIds.length }} 卷）
                </option>
                <option value="__new">＋ 新建系列…</option>
              </select>
            </span>
            <button class="btn-tonal" @click="emit('open', LOCAL_SOURCE_ID, b.id)">打开</button>
            <button class="btn-tonal set-danger-btn" @click="askDeleteLocalBook(b.id, b.title)">删除</button>
          </div>
        </section>
        <p v-else class="set-note set-note-standalone">还没有本地漫画，导入后会出现在这里管理。</p>

        <div class="set-group-title">检查更新</div>
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon"><Icon name="bell" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">书架更新检查</span>
              <small>{{ checking ? checkProgress : `${lastCheckedLabel} · 共 ${shelfCount} 部` }}</small>
            </span>
            <button class="btn-tonal" :disabled="checking || !shelfCount" @click="checkUpdates">
              {{ checking ? "检查中" : "开始检查" }}
            </button>
          </div>
          <p class="set-note">
            逐本向源站拉章节列表，与上次记录的话数对比。源站限流或失效的会单独标出，
            不影响其他书。首次检查只建立基准（有阅读进度的按进度话数对比）。
          </p>
          <button class="set-row set-row-btn" @click="emit('goFeed')">
            <span class="set-icon"><Icon name="bell" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">打开更新流</span>
              <small>{{ unreadFeedCount ? `${unreadFeedCount} 话未读，点开直接读新话` : "新话按发现时间排列，点开直接读" }}</small>
            </span>
            <Icon name="chevronRight" :size="16" class="set-menu-chev" />
          </button>
          <div class="set-row">
            <span class="set-icon"><Icon name="download" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">自动下载新话</span>
              <small>检查更新发现新章节时自动加入下载队列（首次建基准不下）</small>
            </span>
            <button class="switch" :class="{ on: settings.autoDownloadNewChapters }" role="switch"
              :aria-checked="settings.autoDownloadNewChapters" aria-label="自动下载新话"
              @click="updateSettings({ autoDownloadNewChapters: !settings.autoDownloadNewChapters })">
              <span class="switch-thumb"></span>
            </button>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="refresh" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">打开自动检查更新</span>
              <small>打开 App 或切回前台时后台检查书架新话，6 小时内不重复查；App 被杀期间不会自己查，下次打开补查</small>
            </span>
            <button class="switch" :class="{ on: settings.autoCheckShelfUpdates }" role="switch"
              :aria-checked="settings.autoCheckShelfUpdates" aria-label="打开自动检查更新"
              @click="toggleAutoCheck">
              <span class="switch-thumb"></span>
            </button>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="bell" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">新话系统通知</span>
              <small>自动检查发现新话时发系统通知（书名+话名，封面在更新流里看）；{{ notifyPermLabel }}</small>
            </span>
            <button class="switch" :class="{ on: settings.notifyNewChapters }" role="switch"
              :aria-checked="settings.notifyNewChapters" aria-label="新话系统通知"
              @click="toggleNotifyNew">
              <span class="switch-thumb"></span>
            </button>
          </div>
        </section>
        <section v-if="updateResults.length" class="set-menu-card set-menu-card-gap">
          <button
            v-for="r in updateResults"
            :key="`${r.sourceId}:${r.mangaId}`"
            class="set-menu-row"
            @click="emit('open', r.sourceId, r.mangaId)"
          >
            <span
              class="set-menu-icon"
              :style="{ background: r.error ? '#828282' : r.newCount ? '#eb5757' : '#27ae60' }"
            >
              <Icon :name="r.error ? 'alert' : r.newCount ? 'bell' : 'check'" :size="19" />
            </span>
            <span class="set-menu-title set-menu-title-ellipsis">{{ r.title }}</span>
            <span class="set-menu-value" :class="{ 'set-menu-value-accent': !!r.newCount }">
              {{
                r.error ? "检查失败"
                : r.baseline ? `共 ${r.total} 话 · 已记基准`
                : r.newCount ? `+${r.newCount} 话新章节`
                : `共 ${r.total} 话 · 无更新`
              }}
            </span>
            <Icon name="chevronRight" :size="16" class="set-menu-chev" />
          </button>
        </section>
        <p v-else-if="!shelfCount" class="set-note set-note-standalone">
          书架是空的，先在详情页点爱心收藏几部再来检查。
        </p>
        <div class="set-group-title">下载管理</div>
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon"><Icon name="download" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">下载队列</span>
              <small>{{ queueSummary }} · 详情页可多选批量下载</small>
            </span>
            <button
              v-if="downloadQueue.length"
              class="btn-tonal"
              @click="setDownloadQueuePaused(!downloadQueueState.paused); showToast(downloadQueueState.paused ? '队列已暂停，正在下载的下完当前话后停' : '队列已继续')"
            >
              {{ downloadQueueState.paused ? "继续" : "暂停" }}
            </button>
          </div>
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon name="layers" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">同时下载</span>
              <small>话数越多越快，也越容易触发源站限流</small>
            </span>
            <div class="segmented">
              <button v-for="n in [1, 2, 3]" :key="n"
                :class="{ active: settings.downloadConcurrency === n }"
                @click="updateSettings({ downloadConcurrency: n }); kickDownloadQueue()">{{ n }} 话</button>
            </div>
          </div>
          <div v-if="queueFailed.length || queueWaiting.length" class="set-row dl-queue-actions">
            <button
              v-if="queueFailed.length" class="btn-tonal"
              @click="showToast(`已重试 ${retryAllFailedDownloads()} 话失败任务`)"
            >
              重试全部失败（{{ queueFailed.length }}）
            </button>
            <button
              v-if="queueFailed.length" class="btn-tonal set-danger-btn"
              @click="showToast(`已清除 ${clearFailedDownloads()} 话失败记录`)"
            >
              清除失败
            </button>
            <button
              v-if="queueWaiting.length" class="btn-tonal set-danger-btn"
              @click="askCancelQueued"
            >
              取消排队（{{ queueWaiting.length }}）
            </button>
          </div>
          <p class="set-note">
            队列会保存，关掉 App 再打开自动续跑（暂停状态也保留）。取消在当前页抓完后生效。
            下载的整话图片存在本地缓存里，阅读器打开已下载章节优先读本地，没网也能看。
          </p>
        </section>
        <section v-if="downloadQueue.length" class="set-menu-card set-menu-card-gap">
          <div v-for="t in downloadQueue" :key="t.key" class="set-menu-row set-menu-row-static dl-task-row">
            <span
              class="set-menu-icon"
              :style="{ background: t.status === 'failed' ? '#eb5757' : t.status === 'downloading' ? '#2f80ed' : '#828282' }"
            >
              <Icon :name="t.status === 'failed' ? 'alert' : 'download'" :size="19" />
            </span>
            <span class="set-menu-main">
              <span class="set-menu-title set-menu-title-ellipsis">
                {{ t.mangaTitle }}<template v-if="t.auto"> · 自动</template>
              </span>
              <small class="set-menu-sub">{{ t.chapterTitle }} · {{ taskStatusLabel(t) }}</small>
              <span v-if="t.status === 'downloading'" class="dl-progress" aria-hidden="true">
                <span class="dl-progress-fill" :style="{ width: `${taskPercent(t)}%` }"></span>
              </span>
            </span>
            <button
              v-if="t.status === 'failed'" class="btn-tonal"
              @click="retryDownloadTask(t.key)"
            >
              重试
            </button>
            <button
              class="btn-tonal set-danger-btn"
              @click="cancelDownloadTask(t.key); showToast(t.status === 'downloading' ? '正在取消，当前页抓完后停' : '已取消这一话')"
            >
              {{ t.status === "failed" ? "移除" : "取消" }}
            </button>
          </div>
        </section>
        <section class="set-card set-menu-card-gap">
          <div class="set-row">
            <span class="set-icon"><Icon name="check" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">已下载章节</span>
              <small>{{ downloadSummary }}</small>
            </span>
            <button
              v-if="downloadList.length > 1"
              class="btn-tonal" :disabled="exportingAll || !!exportingKey"
              @click="exportAllCbz"
            >
              {{ exportingAll ? "导出中…" : "全部导出 CBZ" }}
            </button>
            <button
              class="btn-tonal set-danger-btn" :disabled="!downloadList.length"
              @click="askClearDownloads"
            >
              全部删除
            </button>
          </div>
          <p class="set-note">
            导出 CBZ 把已下载整话打包成通用漫画文件（含 ComicInfo 元数据）存到下载目录，
            可再导入本地漫画或给其他阅读器用。删除记录不会删图片文件，图片占用在「备份与存储」里清理。
          </p>
        </section>
        <section v-if="downloadList.length" class="set-menu-card set-menu-card-gap">
          <div v-for="r in downloadList" :key="r.key" class="set-menu-row set-menu-row-static">
            <span class="set-menu-icon" style="background: #9b51e0"><Icon name="download" :size="19" /></span>
            <span class="set-menu-title set-menu-title-ellipsis">
              {{ r.mangaTitle }}
              <small class="set-menu-sub">{{ r.chapterTitle }} · {{ r.pages.length }} 页</small>
            </span>
            <button class="btn-tonal" @click="emit('open', r.sourceId, r.mangaId)">打开</button>
            <button
              class="btn-tonal" :disabled="exportingAll || !!exportingKey"
              @click="exportOneCbz(r)"
            >
              {{ exportingKey === r.key ? "导出中…" : "导出 CBZ" }}
            </button>
            <button class="btn-tonal set-danger-btn" @click="removeDownload(r.key); showToast('已删除下载记录')">删除</button>
          </div>
        </section>
      </template>

      <!-- 屏蔽与隐私 -->
      <template v-else-if="sub === 'privacy'">
        <div class="set-group-title">启动密码 / 隐私锁</div>
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon"><Icon name="shield" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">{{ lockState.enabled ? "已开启" : "未开启" }}</span>
              <small>{{ lockState.enabled ? "打开 App 或切后台回来需输密码" : "设一个密码，防别人随手翻看" }}</small>
            </span>
            <button v-if="lockState.enabled" class="btn-tonal" @click="lockNow">立即锁定</button>
          </div>
          <div v-if="lockState.enabled" class="set-row set-row-col">
            <span class="set-main"><span class="set-title">当前密码</span>
              <small>改密码或关闭前先验证</small></span>
            <input v-model="lockCurrentInput" class="set-inline-input lock-pw-input"
              type="password" autocomplete="current-password" placeholder="输入当前密码" aria-label="当前密码" />
          </div>
          <div class="set-row set-row-col">
            <span class="set-main"><span class="set-title">{{ lockState.enabled ? "新密码" : "设置密码" }}</span>
              <small>至少 4 位，建议用数字+字母</small></span>
            <input v-model="lockPasswordInput" class="set-inline-input lock-pw-input"
              type="password" autocomplete="new-password" placeholder="输入密码" aria-label="新密码" />
            <input v-model="lockPasswordConfirm" class="set-inline-input lock-pw-input"
              type="password" autocomplete="new-password" placeholder="再输入一次" aria-label="确认密码"
              @keyup.enter="enableOrChangeLock" />
          </div>
          <div class="set-row">
            <span class="set-main"><small>密码只存加盐哈希在本机，不进备份；忘记只能清除应用数据。</small></span>
            <button v-if="lockState.enabled" class="btn-tonal set-danger-btn" @click="askDisableLock">关闭</button>
            <button class="btn-primary" @click="enableOrChangeLock">{{ lockState.enabled ? "改密码" : "开启" }}</button>
          </div>
          <div v-if="lockState.enabled" class="set-row set-row-stack">
            <span class="set-icon"><Icon name="clock" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">自动锁定</span>
              <small>切到后台多久后回来要重新解锁</small>
            </span>
            <div class="segmented segmented-wrap">
              <button v-for="o in AUTO_LOCK_OPTIONS" :key="o.value"
                :class="{ active: lockState.autoLockMinutes === o.value }"
                @click="setAutoLockMinutes(o.value)">{{ o.label }}</button>
            </div>
          </div>
        </section>

        <div class="set-group-title">NSFW 安全模式</div>
        <section class="set-card">
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon name="shield" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">成人内容处理</span>
              <small>当前{{ nsfwModeLabel }} · 作用于首页与搜索</small>
            </span>
            <div class="segmented">
              <button :class="{ active: settings.nsfwSafeMode === 'off' }"
                @click="updateSettings({ nsfwSafeMode: 'off' })">关闭</button>
              <button :class="{ active: settings.nsfwSafeMode === 'blur' }"
                @click="updateSettings({ nsfwSafeMode: 'blur' })">模糊封面</button>
              <button :class="{ active: settings.nsfwSafeMode === 'hide' }"
                @click="updateSettings({ nsfwSafeMode: 'hide' })">直接隐藏</button>
            </div>
          </div>
          <p class="set-note">
            成人内容按三路判定：源声明或你在源管理里手动标记的成人源、
            条目自带的成人标记、标签含 NSFW/成人/R18 等词。
            模糊封面时仍可点进详情；书架与历史不受影响（用下方隐藏分类）。
          </p>
        </section>

        <div class="set-group-title">关键词屏蔽</div>
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon"><Icon name="eyeOff" :size="18" /></span>
            <span class="set-main">
              <input
                v-model="newBlockedKeyword" class="set-inline-input"
                placeholder="输入要屏蔽的词，如某个题材/作者" aria-label="屏蔽词"
                @keyup.enter="addBlockedKeyword"
              />
            </span>
            <button class="btn-tonal" @click="addBlockedKeyword">添加</button>
          </div>
          <div v-if="settings.blockedKeywords.length" class="blocked-chips">
            <span v-for="w in settings.blockedKeywords" :key="w" class="blocked-chip">
              {{ w }}
              <button :aria-label="`移除屏蔽词 ${w}`" @click="removeBlockedKeyword(w)">
                <Icon name="x" :size="13" />
              </button>
            </span>
          </div>
          <p class="set-note">
            标题、作者或标签命中任一屏蔽词的漫画，在首页与搜索里直接隐藏
            （不区分大小写）。已收藏到书架的不会被删。
          </p>
        </section>

        <div class="set-group-title">隐藏分类</div>
        <section class="set-card">
          <div v-for="c in store.categories" :key="c.id" class="set-row">
            <span class="set-icon"><Icon :name="c.hidden ? 'eyeOff' : 'layers'" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">{{ c.name }}</span>
              <small>{{ categoryCount(c.id) }} 部{{ c.hidden ? " · 已隐藏" : "" }}</small>
            </span>
            <button
              class="switch" :class="{ on: !!c.hidden }" role="switch"
              :aria-checked="!!c.hidden" :aria-label="`隐藏分类 ${c.name}`"
              @click="toggleCategoryHidden(c.id, c.name, !!c.hidden)"
            >
              <span class="switch-thumb"></span>
            </button>
          </div>
          <p v-if="!store.categories.length" class="set-note">
            还没有书架分类，先在「书架与历史」里新建分类，再回来隐藏。
          </p>
          <p v-else class="set-note">
            隐藏后书架默认不显示该分类，只归在隐藏分类里的漫画也不会出现在「全部」；
            在书架点「显示隐藏分类」可临时查看，离开书架自动恢复隐藏。
          </p>
        </section>
      </template>

      <!-- AI 翻译 -->
      <template v-else-if="sub === 'aiTranslate'">
        <div class="set-group-title">接口（OpenAI 兼容，自备）</div>
        <section class="set-card">
          <div class="set-row set-row-col">
            <span class="set-main">
              <span class="set-title">接口地址</span>
              <small>填到 /v1 为止，如 https://api.openai.com/v1；本地接口填 http://localhost:11434/v1</small>
            </span>
            <input
              v-model="aiUrl" class="set-inline-input" type="url"
              placeholder="https://api.openai.com/v1" autocomplete="url"
              autocapitalize="off" spellcheck="false" aria-label="AI 接口地址"
              @change="commitAiConfig"
            />
          </div>
          <div class="set-row set-row-col">
            <span class="set-main">
              <span class="set-title">API Key</span>
              <small>只存本机，不进备份、不随 WebDAV 同步；本地接口可留空</small>
            </span>
            <span class="dav-password-row">
              <input
                v-model="aiKey" class="set-inline-input"
                :type="aiShowKey ? 'text' : 'password'"
                placeholder="sk-…" autocomplete="off"
                autocapitalize="off" spellcheck="false" aria-label="AI API Key"
                @change="commitAiConfig"
              />
              <button class="btn-tonal dav-small-btn" @click="aiShowKey = !aiShowKey">
                {{ aiShowKey ? "隐藏" : "显示" }}
              </button>
            </span>
          </div>
          <div class="set-row set-row-col">
            <span class="set-main">
              <span class="set-title">模型</span>
              <small>必须是能看图的视觉模型，如 gpt-4o-mini、qwen-vl-max、glm-4v-flash</small>
            </span>
            <input
              v-model="aiModel" class="set-inline-input" type="text"
              placeholder="gpt-4o-mini" autocomplete="off"
              autocapitalize="off" spellcheck="false" aria-label="AI 模型名"
              @change="commitAiConfig"
            />
          </div>
          <div class="dav-actions">
            <button class="btn-primary dav-sync-btn" :disabled="aiTesting" @click="testAi">
              {{ aiTesting ? "测试中…" : "测试连接" }}
            </button>
          </div>
          <p v-if="aiTestResult" class="set-note">{{ aiTestResult }}</p>
        </section>
        <div class="set-group-title">语言</div>
        <section class="set-card">
          <div class="set-row set-row-col">
            <span class="set-main">
              <span class="set-title">目标语言</span>
              <small>译文语言；换语言后已缓存页会按新语言重译</small>
            </span>
            <div class="segmented">
              <button
                v-for="lang in ['简体中文', '繁体中文', 'English', '日本語']" :key="lang"
                :class="{ active: aiTargetLang === lang }"
                @click="aiTargetLang = lang; commitAiConfig()"
              >{{ lang }}</button>
            </div>
            <input
              v-model="aiTargetLang" class="set-inline-input" type="text"
              placeholder="或手填，如 한국어" aria-label="目标语言"
              @change="commitAiConfig"
            />
          </div>
          <div class="set-row set-row-col">
            <span class="set-main">
              <span class="set-title">源语言</span>
              <small>自动检测即可；写死（如日语）识别更稳</small>
            </span>
            <input
              v-model="aiSourceLang" class="set-inline-input" type="text"
              placeholder="自动检测" aria-label="源语言"
              @change="commitAiConfig"
            />
          </div>
        </section>
        <p class="set-note set-note-standalone">
          用法：阅读时点底栏的星光按钮翻译整页，译文按气泡位置盖回原图；
          覆盖层里可框选一块区域单独翻译、切换看原文、重新翻译。
          翻译时整页图片会发送到你填的接口服务器，按你的额度计费；
          译文按页缓存在本机（随备份同步，Key 不进备份），翻回来不重复花钱。
          气泡位置是模型估的，偶尔对不齐属正常，可框选那一块重译。
        </p>
        <div class="set-group-title">译文缓存</div>
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon"><Icon name="database" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">已缓存译文</span>
              <small>{{ aiCacheCount }} 页 · 最多保留 400 页，超了删最旧的</small>
            </span>
            <button
              class="btn-tonal set-danger-btn" :disabled="!aiCacheCount"
              @click="askClearAiCache"
            >
              清空
            </button>
          </div>
        </section>
      </template>

      <!-- 备份与存储 -->
      <template v-else-if="sub === 'backupStorage'">
        <div class="set-group-title">备份与恢复</div>
        <section class="set-menu-card">
          <button class="set-menu-row" :disabled="exporting" @click="exportBackup">
            <span class="set-menu-icon" style="background: #2f80ed"><Icon name="download" :size="19" /></span>
            <span class="set-menu-title">导出备份</span>
            <span class="set-menu-value">书架 {{ shelfCount }} · 历史 {{ historyCount }} · 源 {{ storedSourceCount }}</span>
            <Icon name="chevronRight" :size="16" class="set-menu-chev" />
          </button>
          <button class="set-menu-row" @click="fileInput?.click()">
            <span class="set-menu-icon" style="background: #27ae60"><Icon name="upload" :size="19" /></span>
            <span class="set-menu-title">导入恢复</span>
            <span class="set-menu-value">选择 JSON 文件</span>
            <Icon name="chevronRight" :size="16" class="set-menu-chev" />
          </button>
        </section>
        <input
          ref="fileInput" type="file" accept="application/json,.json"
          class="set-file-input" @change="onImportFile"
        />
        <p class="set-note set-note-standalone">
          备份包含书架、阅读历史、全部设置和已添加的漫画源（含源代码与源设置），
          导出为一个 JSON 文件{{ isTauri ? "保存到下载目录" : "下载到本地" }}。
          备份里可能含源站登录状态等本地数据，只自己保管，不要外传。
          导入会先校验格式，确认后整体覆盖当前数据。下载记录会随备份恢复，但已下载的图片文件和本地漫画文件不在备份里，换设备后需重新下载/重新导入。AI 译文缓存随备份同步，但 AI 接口的 Key 只存本机、不进备份。
        </p>
        <div class="set-group-title">WebDAV 同步</div>
        <section class="set-card">
          <div class="set-row set-row-col">
            <span class="set-main">
              <span class="set-title">服务器地址</span>
              <small>目录地址即可，备份存为 manga-reader-backup.json</small>
            </span>
            <input
              v-model="davUrl" class="set-inline-input" type="url"
              placeholder="https://dav.example.com/dav/" autocomplete="url"
              autocapitalize="off" spellcheck="false" aria-label="WebDAV 服务器地址"
              @change="commitDavConfig"
            />
          </div>
          <div class="set-row set-row-col">
            <span class="set-main"><span class="set-title">账号</span></span>
            <input
              v-model="davUsername" class="set-inline-input" type="text"
              placeholder="WebDAV 账号" autocomplete="username"
              autocapitalize="off" spellcheck="false" aria-label="WebDAV 账号"
              @change="commitDavConfig"
            />
          </div>
          <div class="set-row set-row-col">
            <span class="set-main">
              <span class="set-title">密码</span>
              <small>只存本机，不进备份文件；坚果云等请用应用密码</small>
            </span>
            <span class="dav-password-row">
              <input
                v-model="davPassword" class="set-inline-input"
                :type="davShowPassword ? 'text' : 'password'"
                placeholder="WebDAV 密码 / 应用密码" autocomplete="current-password"
                aria-label="WebDAV 密码" @change="commitDavConfig"
              />
              <button class="btn-tonal dav-small-btn" @click="davShowPassword = !davShowPassword">
                {{ davShowPassword ? "隐藏" : "显示" }}
              </button>
            </span>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="refresh" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">打开自动拉取</span>
              <small>云端有新备份且本机没改动时，打开 App 自动同步下来</small>
            </span>
            <button
              class="switch" :class="{ on: webdav.autoPull }" role="switch"
              :aria-checked="webdav.autoPull" aria-label="打开自动拉取"
              @click="toggleDavAutoPull"
            >
              <span class="switch-thumb"></span>
            </button>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="cloud" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">同步状态</span>
              <small>{{ davStatus }}</small>
            </span>
          </div>
          <div class="dav-actions">
            <button class="btn-primary dav-sync-btn" :disabled="davBusy" @click="syncDav">
              {{ davBusy ? "同步中…" : "立即同步" }}
            </button>
            <button class="btn-tonal" :disabled="davBusy" @click="testDav">测试连接</button>
          </div>
          <div class="dav-actions">
            <button class="btn-tonal" :disabled="davBusy" @click="askForceUploadDav">上传覆盖云端</button>
            <button class="btn-tonal" :disabled="davBusy" @click="askForceDownloadDav">下载覆盖本机</button>
          </div>
        </section>
        <p class="set-note set-note-standalone">
          同步的是整份备份（书架、历史、设置、源），多台设备填同一个 WebDAV 目录即可。
          只有一边改动时自动同步那一边；两边都改动以时间新者为准并提示，云端覆盖本机前会先确认。
          本地漫画与已下载图片文件不在备份里，不随同步传输。
        </p>
        <div class="set-group-title">存储与缓存</div>
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon"><Icon name="image" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">图片缓存</span>
              <small>
                {{
                  !isTauri ? "浏览器预览没有本地缓存，装 App 后才有"
                  : cacheLoading ? "正在统计…"
                  : cacheStats ? `${cacheStats.files} 个文件 · 封面与章节图片`
                  : "统计失败"
                }}
              </small>
            </span>
            <span class="set-value">{{ cacheStats ? fmtBytes(cacheStats.bytes) : "—" }}</span>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="book" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">本地漫画</span>
              <small>{{ localBooks.length }} 本导入文件（在「书架与历史」里管理删除）</small>
            </span>
            <span class="set-value">{{ fmtBytes(localTotalBytes) }}</span>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="database" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">本地数据</span>
              <small>书架 {{ shelfCount }} 部 · 历史 {{ historyCount }} 条 · 源 {{ storedSourceCount }} 个（含源代码）</small>
            </span>
            <span class="set-value">{{ fmtBytes(localBytes) }}</span>
          </div>
        </section>
        <section class="set-card set-menu-card-gap">
          <div class="set-row">
            <span class="set-icon"><Icon name="trash" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">清空图片缓存</span>
              <small>之后浏览会重新下载图片</small>
            </span>
            <button
              class="btn-tonal set-danger-btn"
              :disabled="!isTauri || !cacheStats?.bytes"
              @click="askClearCache"
            >
              清空
            </button>
          </div>
        </section>
      </template>

      <!-- 关于 -->
      <template v-else>
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon set-icon-solid"><Icon name="book" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">漫读（暂定）</span>
              <small>开源跨平台漫画阅读器</small>
            </span>
            <span class="set-value">v{{ APP_VERSION }}{{ APP_BUILD_NUMBER ? ` · Build #${APP_BUILD_NUMBER}` : "" }}{{ APP_COMMIT ? ` · ${APP_COMMIT}` : "" }}</span>
          </div>
          <p class="set-note">
            Tauri 2 + Rust + Vue 3。软件本身不带漫画内容，漫画源为用户自行添加的
            JS 插件，兼容 Venera 源格式。
          </p>
        </section>

        <div class="set-group-title">{{ t("update.check") }}</div>
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon"><Icon name="refresh" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">{{ updateStatusLabel }}</span>
              <small v-if="updateInfo?.publishedAt">发布于 {{ new Date(updateInfo.publishedAt).toLocaleString() }} · 只提示，不自动安装</small>
              <small v-else>查 GitHub Release 最新版，APK 直链下载免登录</small>
            </span>
            <button class="btn-tonal" :disabled="appUpdateState.checking" @click="runAppUpdateCheck">
              {{ appUpdateState.checking ? t("update.checking") : "检查" }}
            </button>
          </div>
          <div v-if="updateInfo" class="set-row">
            <span class="set-main"><span class="set-title">{{ t("update.open") }}</span>
              <small class="set-url-ellipsis">{{ updateInfo.url }}</small></span>
            <button class="btn-tonal" @click="openUpdatePage">打开</button>
          </div>
          <p v-if="updateInfo?.notes" class="set-note">{{ updateInfo.notes }}</p>
          <div class="set-row">
            <span class="set-icon"><Icon name="bell" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">自动检查更新</span>
              <small>打开 App 时每天最多查一次，有新版才提示</small>
            </span>
            <button class="switch" :class="{ on: settings.autoCheckAppUpdate }" role="switch"
              :aria-checked="settings.autoCheckAppUpdate" aria-label="自动检查更新"
              @click="updateSettings({ autoCheckAppUpdate: !settings.autoCheckAppUpdate })">
              <span class="switch-thumb"></span>
            </button>
          </div>
          <p class="set-note">桌面快捷键：按 ? 查看全部（Ctrl/⌘+1–4 切页、Ctrl/⌘+K 搜索、阅读器 ←→/空格翻页、[ ] 换话、M/C/S 模式/目录/设置）。</p>
        </section>

        <section class="set-menu-card set-menu-card-gap">
          <button class="set-menu-row" @click="copyRepoUrl">
            <span class="set-menu-icon" style="background: #333333"><Icon name="layers" :size="19" /></span>
            <span class="set-menu-title">开源仓库</span>
            <span class="set-menu-value">aaa0820/manga-reader</span>
            <Icon name="chevronRight" :size="16" class="set-menu-chev" />
          </button>
        </section>
        <p class="set-note set-note-standalone">点「开源仓库」复制 GitHub 地址：{{ REPO_URL }}</p>
      </template>
    </template>

    <!-- 确认弹窗 -->
    <div v-if="confirmState" class="set-confirm-mask" @click.self="confirmState = null; settlePullConfirm(false)">
      <div class="set-confirm" role="alertdialog" :aria-label="confirmState.title">
        <h2>{{ confirmState.title }}</h2>
        <p>{{ confirmState.desc }}</p>
        <div class="set-confirm-actions">
          <button class="btn-tonal" @click="confirmState = null; settlePullConfirm(false)">取消</button>
          <button
            class="btn-primary"
            :class="{ 'set-confirm-danger': confirmState.danger }"
            @click="runConfirm"
          >
            {{ confirmState.actionLabel }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="toast" class="app-toast">{{ toast }}</div>
  </div>
</template>
