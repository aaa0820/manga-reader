<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from "vue";
import { listSources } from "../sources";
import yomariIcon from "../assets/yomari-icon.png";
import { immersiveSupported } from "../immersive";
import { loadStoredSources } from "../sources/venera";
import {
  ACCENTS,
  createCategory,
  deleteCategory,
  renameCategory,
  setCategoryHidden,
  settings,
  setAccent,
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
  downloadWifiWait,
  kickDownloadQueue,
  protectedDownloadUrls,
  trimCacheToLimit,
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
import { openWelcomeReview } from "../firstLaunch";
import { STATEMENT_SECTIONS } from "../statement";
import ReaderSettings from "../components/ReaderSettings.vue";
import ProfilePage from "../components/ProfilePage.vue";
import { avatarPreset, displayBadges, levelInfo, profile } from "../profile";
import { formatDuration, readingStats } from "../stats";
import { bookmarks, deleteBookmark } from "../bookmarks";
import { localBooks } from "../local";
import Icon from "../components/Icon.vue";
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
  APP_VERSION,
  appUpdateState,
  cancelUpdateDownload,
  checkAppUpdate,
  downloadAndInstallUpdate,
  installDownloadedUpdate,
  maybeShowUpdatePopup,
  openAboutRequest,
  openInstallSettings,
  updateDownloadState,
} from "../appUpdate";
import {
  checkProgressText,
  checkShelfUpdates,
  checkingUpdates,
  lastCheckResults,
  lastCheckedAt,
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
  goStats: [];
  goHistory: [];
}>();

type Sub = "profile" | "notes" | "authors" | "categories" | "appearanceHome" | "reader" | "shelfHistory" | "downloads" | "privacy" | "aiTranslate" | "syncBackup" | "storage" | "about" | "help" | "changelog" | "statement";
const sub = ref<Sub | null>(null);
/** 声明全文页标题：隐私政策/用户协议共用同一份声明，标题随入口 */
const statementTitle = ref("隐私政策与用户协议");
function openStatement(title: string) {
  statementTitle.value = title;
  openSub("statement");
}

const TITLES = computed<Record<Sub, { title: string }>>(() => ({
  profile: { title: "我的" },
  notes: { title: "笔记" },
  authors: { title: "作者管理" },
  categories: { title: "分类管理" },
  appearanceHome: { title: t("settings.appearance") },
  reader: { title: "漫画阅读设置" },
  shelfHistory: { title: t("settings.shelfHistory") },
  downloads: { title: "下载管理" },
  privacy: { title: t("settings.privacy") },
  aiTranslate: { title: "AI 翻译" },
  syncBackup: { title: "同步与备份" },
  storage: { title: "存储与缓存" },
  about: { title: t("settings.about") },
  help: { title: "帮助中心" },
  changelog: { title: "更新日志" },
  statement: { title: statementTitle.value },
}));

// 二级页打开时，返回键先回设置列表（确认弹窗打开时先关弹窗）
let unregisterBack: (() => void) | undefined;
watch(sub, (v) => {
  unregisterBack?.();
  unregisterBack = v
    ? registerBackHandler(() => {
        if (confirmState.value) { confirmState.value = null; settlePullConfirm(false); }
        // 关于的子页（帮助/更新日志/声明）返回回关于，其余回我的列表
        else sub.value = ["help", "changelog", "statement"].includes(sub.value ?? "") ? "about" : null;
        window.scrollTo(0, 0);
        return true;
      })
    : undefined;
});
onBeforeUnmount(() => unregisterBack?.());

function openSub(c: Sub) {
  sub.value = c;
  window.scrollTo(0, 0);
  if (c === "storage") void refreshStorage();
  if (c === "syncBackup") davExpanded.value = true;
  if (c === "shelfHistory") void refreshNotifyPerm();
}
function backToList() {
  sub.value = ["help", "changelog", "statement"].includes(sub.value ?? "") ? "about" : null;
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
function toggleAppImmersive() {
  updateSettings({ appImmersive: !settings.appImmersive });
  if (!immersiveSupported) showToast("沉浸式全屏只在安卓 App 内生效");
}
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
const shelfCount = computed(() => store.shelf.length);
const historyCount = computed(() => Object.keys(store.progress).length);
const storedSourceCount = computed(() => {
  void listSources(); // 依赖 sourcesVersion，源增删后刷新
  return loadStoredSources().length;
});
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
    showToast(`已开启：打开 App 时自动检查书架新话（${settings.updateCheckIntervalH} 小时内不重复查）`);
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

/* ---------- 备份与恢复 ---------- */
const exporting = ref(false);
/* 上次备份时间（手动导出/自动备份，存本机）：同步卡副标题与自动备份行真显示 */
const lastBackupAt = ref(0);
function refreshLastBackup() {
  let v = 0;
  try {
    v = Math.max(
      Number(localStorage.getItem("manga-reader:last-manual-backup")) || 0,
      Number(localStorage.getItem("manga-reader:last-auto-backup")) || 0,
    );
  } catch { /* 忽略 */ }
  lastBackupAt.value = v;
}
refreshLastBackup();
async function exportBackup() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const content = JSON.stringify(buildBackup(), null, 2);
    const filename = backupFileName();
    const path = await exportBackupFile(filename, content);
    try { localStorage.setItem("manga-reader:last-manual-backup", String(Date.now())); } catch { /* 忽略 */ }
    refreshLastBackup();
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
const davExpanded = ref(false);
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
const AI_TARGET_PRESETS = ["简体中文", "繁体中文", "English", "日本語"];
const AI_SOURCE_PRESETS = ["自动检测", "日本語", "English", "한국어"];
const aiTargetLang = ref(aiConfig.targetLang);
const aiSourceLang = ref(aiConfig.sourceLang);
const aiTargetCustom = ref(!AI_TARGET_PRESETS.includes(aiConfig.targetLang));
const aiSourceCustom = ref(!AI_SOURCE_PRESETS.includes(aiConfig.sourceLang));
function pickAiTargetLang(lang: string) {
  aiTargetCustom.value = false;
  aiTargetLang.value = lang;
  commitAiConfig();
}
function pickAiSourceLang(lang: string) {
  aiSourceCustom.value = false;
  aiSourceLang.value = lang;
  commitAiConfig();
}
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
const novelCacheCount = ref(0);
function refreshNovelCacheCount() {
  let n = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      if (localStorage.key(i)?.startsWith("manga-reader:novel-cache:")) n++;
    }
  } catch { /* 忽略 */ }
  novelCacheCount.value = n;
}
function askClearNovelCache() {
  confirmState.value = {
    title: "清空小说章节缓存？",
    desc: "已缓存的小说正文会被删除，之后打开要重新联网加载。书架、进度和书签不受影响。",
    actionLabel: "清空",
    danger: true,
    run: () => {
      const keys: string[] = [];
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k?.startsWith("manga-reader:novel-cache:")) keys.push(k);
        }
        keys.forEach((k) => localStorage.removeItem(k));
      } catch { /* 忽略 */ }
      refreshNovelCacheCount();
      showToast(`已清空 ${keys.length} 章缓存`);
    },
  };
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
    desc: "已缓存的封面和浏览图片会被删除，之后浏览会重新下载。已下载章节的图片保留，离线还能看。",
    actionLabel: "清空缓存",
    danger: true,
    run: async () => {
      const freed = await clearImageCache(protectedDownloadUrls());
      await refreshStorage();
      showToast(freed == null ? "当前环境没有本地图片缓存" : `已释放 ${fmtBytes(freed)}`);
    },
  };
}

/* ---------- 关于 ---------- */
const REPO_URL = "https://github.com/aaa0820/yomari";

/** 帮助中心：常见问题（真内容，与 App 实际功能对应） */
const FAQ: { q: string; a: string }[] = [
  {
    q: "怎么添加漫画源 / 小说书源？",
    a: "Yomari 不内置任何源。到底栏「源管理」，点右上角地球进「插件仓库」，添加你信任的源库地址后安装源；也可以在源管理里粘贴源的 JSON 或链接导入。漫画源兼容 Venera JS 源，小说书源兼容 Legado 书源 JSON。只添加你信任的来源。",
  },
  {
    q: "漫画和小说怎么切换？",
    a: "点首页顶部胶囊打开快捷面板，选「切换小说 / 切换漫画」。两个体系的书架、历史、源和阅读器完全分开，互不影响。",
  },
  {
    q: "怎么更新 App？",
    a: "打开 App 会自动检查（可在关于里关），有新版会弹窗提醒，点「立即更新」在 App 内下载并覆盖安装，书架和设置都保留，不要先卸载。也可以在「我的 → 关于 → 检查更新」手动查；查不到版本号时可复制直链用浏览器下载。",
  },
  {
    q: "怎么备份和换机恢复？",
    a: "「我的 → 同步」里可导出本地备份文件、导入恢复，也可配置 WebDAV 同步。备份包含书架、进度、源和设置；本地漫画文件和下载图片不在备份里。备份可能含源的登录状态，只自己保管，不要发给别人。",
  },
  {
    q: "朗读声音不对怎么办？",
    a: "系统朗读默认用系统默认引擎、不挑发音人、跟随系统语速，和系统设置一致。在小说阅读菜单进「朗读 → 引擎」，可导入在线朗读（HttpTTS）规则换声音；注意在线引擎会把朗读文字发送到规则的服务器，只导入你信任的规则。",
  },
  {
    q: "封面或图片加载不出来？",
    a: "多半是源站防盗链、限流或网络问题。先下拉刷新、换个网络试试；还不行在详情页用「换源」搜同名书，或到源管理里校验源是否失效。源站本身挂了只能等源恢复或换源。",
  },
  {
    q: "本地书怎么导入？",
    a: "书架右上角点「+」导入：漫画支持 CBZ/ZIP/7Z、图片、PDF、图片型 EPUB；小说支持 TXT、EPUB。导入后进对应体系的书架，可离线看。",
  },
  {
    q: "等级怎么升级？",
    a: "等级按累计阅读时长计算，漫画和小说都算，看得越久等级越高。在「我的」点头像或等级卡可看当前等级、距下一级还差多久和成就徽章。账号是本地的，不用注册登录。",
  },
  {
    q: "隐私锁密码忘了怎么办？",
    a: "密码只保存在本机且经过哈希，没有找回后门。忘了只能清除 App 数据重来，所以开隐私锁前请务必记牢，并先导出一份备份。",
  },
];
const openFaq = ref(-1);

/** 更新日志：本版 + 近几版真记录 */
const CHANGELOG: { version: string; date: string; items: string[] }[] = [
  {
    version: `v${APP_VERSION}（本版）`,
    date: "",
    items: [
      "「我的」页重构：本地账号、阅读等级与成就、同步/笔记双卡",
      "首次打开介绍与使用声明，老用户升级不打扰",
      "检测到新版弹窗提醒，可立即更新、稍后或跳过此版本",
      "关于页重做：帮助中心、更新日志、隐私政策与用户协议",
      "二级设置页与一级风格统一，风格色选择器重做",
      "修复插件仓库转场残影，右上角 × 直接退出",
      "修复部分书源 POST 请求丢参数",
    ],
  },
  {
    version: "v1.0.225",
    date: "2026-12-22",
    items: [
      "朗读专注页照参考重做，背景随封面动态取色，进度可拖动跳段",
      "阅读统计页重做：日/周/月/年/总、趋势、作者云、排行榜、阅读时段",
      "封面更清晰：网格与轮播大图升级，失败自动回退原图",
      "小说阅读时长与字数计入统计",
      "源卡左滑删除（两段确认）",
    ],
  },
  {
    version: "v1.0.223",
    date: "2026-12-22",
    items: [
      "删掉发音人列表与多角色，朗读用引擎默认声音",
      "修复详情页加载时顶部泛蓝",
      "源管理菜单靠下时向上展开，删除按钮不再被挡",
      "设置页风格统一，首屏体积与解析耗时大幅优化",
    ],
  },
  {
    version: "v1.0.219",
    date: "2026-12-22",
    items: [
      "App 内更新不再受 GitHub 接口限流影响",
      "朗读沉浸页排版收紧，设置改四页签",
      "清理旧版残留的发音人设置，系统默认声音对齐",
    ],
  },
  {
    version: "v1.0.215",
    date: "2026-12-22",
    items: [
      "修复小说封面不加载（补齐防盗链请求头）",
      "阅读菜单、界面面板、朗读页整体缩小更紧凑",
      "修复朗读页封面不显示、当前句截断、底部按钮点不动",
    ],
  },
  {
    version: "v1.0.212",
    date: "2026-12-22",
    items: [
      "朗读对齐 Legado：系统默认声音 + 在线引擎导入",
      "长按选字菜单：替换、复制、书签、朗读、字典、搜索",
      "本地 TXT/EPUB 文字书导入",
      "书源分组与一键校验",
    ],
  },
];
const APK_URL = `${REPO_URL}/releases/download/latest/manga-reader-arm64.apk`;
async function copyRepoUrl() {
  try {
    await navigator.clipboard.writeText(REPO_URL);
    showToast("仓库地址已复制");
  } catch {
    showToast(REPO_URL);
  }
}

/* ---------- 外观恢复默认（页头右上角，照 Koreplay 二级页） ---------- */
function resetAppearance() {
  confirmState.value = {
    title: "恢复默认外观？",
    desc: "主题、风格色、语言、沉浸式全屏、启动页、液态玻璃和首页轮播都会回到默认。",
    actionLabel: "恢复默认",
    run: () => {
      setTheme("light");
      setAccent("wulan");
      updateSettings({
        language: "zh", appImmersive: true, startPage: "home", homeCarousel: true,
        glassBlur: 18, glassOpacity: 36, glassSaturation: 160,
        glassHighlight: 65, cornerRadius: 18,
      });
      showToast("外观已恢复默认");
    },
  };
}

/* ---------- 液态玻璃 ---------- */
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
  const wasEnabled = lockState.enabled;
  await setLockPassword(pw);
  lockPasswordInput.value = lockPasswordConfirm.value = lockCurrentInput.value = "";
  showToast(wasEnabled ? "密码已修改" : "隐私锁已开启，下次打开/切后台回来需解锁");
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
  if (info.unknown) return `${info.unknownReason ?? "查不到版本号"}，可直接下载最新版`;
  if (info.isNewer) {
    return info.kind === "release"
      ? t("update.available", { v: info.label.startsWith("#") ? `Build ${info.label}` : `v${info.label}` })
      : t("update.newBuild", { n: info.label });
  }
  return APP_BUILD_ID ? t("update.latest") : "本地构建，无法比新旧";
});
async function runAppUpdateCheck() {
  try {
    const info = await checkAppUpdate();
    // 手动查到新版弹同款更新弹窗；限流查不到/已最新不弹窗，只提示
    if (maybeShowUpdatePopup(info, true)) return;
    showToast(info.unknown ? updateStatusLabel.value : t("update.latest"));
  } catch (e) {
    showToast(t("update.failed", { e: e instanceof Error ? e.message : String(e) }));
  }
}
async function copyUpdateLink() {
  const url = APK_URL;
  if (!isTauri) {
    window.open(url, "_blank", "noopener");
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    showToast("APK 直链已复制，粘贴到浏览器打开");
  } catch {
    showToast(url);
  }
}
async function startUpdateDownload() {
  try {
    await downloadAndInstallUpdate();
    if (updateDownloadState.phase === "needPermission") {
      showToast("先允许 Yomari 安装未知应用，回来点继续安装");
    }
  } catch (e) {
    showToast(e instanceof Error ? e.message : String(e));
  }
}
async function continueInstall() {
  try {
    await installDownloadedUpdate();
    if (updateDownloadState.phase === "needPermission") {
      showToast("还没允许安装未知应用");
    }
  } catch (e) {
    showToast(e instanceof Error ? e.message : String(e));
  }
}
async function goInstallSettings() {
  try {
    await openInstallSettings();
  } catch (e) {
    showToast(e instanceof Error ? e.message : String(e));
  }
}

onMounted(() => {
  refreshNovelCacheCount();
  localBytes.value = measureLocalStorage();
  if (isTauri) void refreshStorage();
});
// KeepAlive 缓存下 onMounted 只跑一次，回来时刷新占用数据
onActivated(() => {
  refreshNovelCacheCount();
  localBytes.value = measureLocalStorage();
  if (isTauri) void refreshStorage();
  // 自动检查提示点开直达关于页更新区
  if (openAboutRequest.pending) {
    openAboutRequest.pending = false;
    sub.value = "about";
  }
});
onDeactivated(() => { confirmState.value = null; settlePullConfirm(false); });

/* ---------- 下载管理 ---------- */
const downloadList = computed(() =>
  Object.entries(downloads)
    .map(([key, rec]) => ({ key, ...rec }))
    .sort((a, b) => b.downloadedAt - a.downloadedAt),
);
const queueWaiting = computed(
  () => downloadQueue.filter((t) => t.status === "queued"),
);
const queueFailed = computed(
  () => downloadQueue.filter((t) => t.status === "failed"),
);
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


/* ---------- 我的页：同步状态 / 笔记 / 作者（真数据） ---------- */
const syncLabel = computed(() => {
  if (webdavState.busy) return "同步中…";
  const fmt = (ts: number, verb: string) => {
    const d = new Date(ts);
    const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    return d.toDateString() === new Date().toDateString()
      ? `今天 ${hm} 已${verb}` : `${d.getMonth() + 1}月${d.getDate()}日 ${hm} 已${verb}`;
  };
  const syncAt = webdav.lastSyncAt || 0;
  if (syncAt && syncAt >= lastBackupAt.value) return fmt(syncAt, "同步");
  if (lastBackupAt.value) return fmt(lastBackupAt.value, "备份");
  return webdavConfigured() ? "从未同步" : "同步与备份";
});
const sortedNotes = computed(() => [...bookmarks].sort((a, b) => b.time - a.time));
const authorRows = computed(() => {
  const map = new Map<string, { name: string; books: Set<string>; seconds: number }>();
  for (const b of Object.values(readingStats.books)) {
    if (!b.author) continue;
    const row = map.get(b.author) ?? { name: b.author, books: new Set<string>(), seconds: 0 };
    row.books.add(b.title); row.seconds += b.seconds; map.set(b.author, row);
  }
  for (const bm of bookmarks) {
    if (!bm.bookAuthor) continue;
    const row = map.get(bm.bookAuthor) ?? { name: bm.bookAuthor, books: new Set<string>(), seconds: 0 };
    row.books.add(bm.bookName); map.set(bm.bookAuthor, row);
  }
  return [...map.values()].sort((a, b) => b.seconds - a.seconds || b.books.size - a.books.size);
});
function noteDate(t: number) {
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/* ---------- 一级菜单定义 ---------- */
interface MenuRow {
  icon: string;
  title: string;
  /** 右侧当前值小字，保持短，不截断 */
  value?: string;
  action: () => void;
}
const groups = computed<{ title: string; rows: MenuRow[] }[]>(() => [
  {
    title: "数据管理",
    rows: [
      {
        icon: "layers", title: "分类管理",
        value: `${store.categories.length} 个`,
        action: () => openSub("categories"),
      },
      {
        icon: "chart", title: "我的阅读",
        value: formatDuration(levelInfo.value.seconds),
        action: () => emit("goStats"),
      },
      {
        icon: "history", title: "阅读历史",
        value: `${historyCount.value} 部`,
        action: () => emit("goHistory"),
      },
      ...(authorRows.value.length ? [{
        icon: "book", title: "作者管理",
        value: `${authorRows.value.length} 位`,
        action: () => openSub("authors"),
      }] : []),
    ],
  },
  {
    title: "外观与阅读",
    rows: [
      {
        icon: "palette", title: t("settings.appearance"),
        value: `${accentName.value} · ${settings.theme === "light" ? "浅色" : "深色"}`,
        action: () => openSub("appearanceHome"),
      },
      {
        icon: "scroll", title: "漫画阅读设置",
        value: readerSummary.value,
        action: () => openSub("reader"),
      },
      {
        icon: "book", title: t("settings.shelfHistory"),
        value: `${shelfCount.value} 部`,
        action: () => openSub("shelfHistory"),
      },
      {
        icon: "sparkles", title: "AI 翻译",
        value: aiConfigured() ? aiConfig.model : "未配置",
        action: () => openSub("aiTranslate"),
      },
    ],
  },
  {
    title: "资源与安全",
    rows: [
      {
        icon: "download", title: "下载管理",
        value: downloadQueue.length ? `队列 ${downloadQueue.length} 话` : downloadList.value.length ? `已下载 ${downloadList.value.length} 话` : "无下载",
        action: () => openSub("downloads"),
      },
      {
        icon: "eyeOff", title: t("settings.privacy"),
        value: lockState.enabled ? "已锁定保护" : settings.nsfwSafeMode === "off" ? "未开启" : nsfwModeLabel.value,
        action: () => openSub("privacy"),
      },
      {
        icon: "database", title: "存储与缓存",
        value: storageSummary.value,
        action: () => openSub("storage"),
      },
      {
        icon: "info", title: t("settings.about"),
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
        <h1>我的</h1>
      </div>
      <!-- 头像昵称行（本地账号，无需登录） -->
      <button class="me-profile-row" @click="openSub('profile')">
        <span class="profile-avatar">
          <img v-if="profile.avatarDataUrl" :src="profile.avatarDataUrl" alt="" />
          <span v-else class="profile-avatar-preset" :style="{ background: `linear-gradient(135deg, ${avatarPreset.from}, ${avatarPreset.to})` }">
            <Icon :name="avatarPreset.icon" :size="26" />
          </span>
        </span>
        <span class="me-profile-name">{{ profile.nickname }}</span>
        <span v-if="displayBadges.badges.length" class="me-badges" aria-label="已解锁成就徽章">
          <span v-for="b in displayBadges.badges" :key="b.id" class="me-badge" :class="[`ach-cat-${b.cat}`, `ach-tier-${b.tier}`]" :title="b.name">
            <Icon :name="b.icon" :size="13" />
          </span>
          <span v-if="displayBadges.more" class="me-badge-more">+{{ displayBadges.more }}</span>
        </span>
        <Icon name="chevronRight" :size="18" class="set-menu-chev me-profile-chev" />
      </button>
      <!-- 等级卡（替代会员卡，假账号为自己开心） -->
      <button class="me-level-card" @click="openSub('profile')">
        <span class="me-level-main">
          <span class="me-level-title">
            <span class="level-badge">Lv.{{ levelInfo.cur.level }}</span>
            {{ levelInfo.cur.title }}
          </span>
          <span class="level-bar"><span :style="{ width: `${Math.round(levelInfo.progress * 100)}%` }"></span></span>
          <span class="account-next">
            <template v-if="levelInfo.isMax">已满级 · 累计阅读 {{ formatDuration(levelInfo.seconds) }}</template>
            <template v-else>累计阅读 {{ formatDuration(levelInfo.seconds) }} · 距 Lv.{{ levelInfo.next!.level }}「{{ levelInfo.next!.title }}」还差 {{ formatDuration(levelInfo.remainSeconds) }}</template>
          </span>
        </span>
        <Icon name="chevronRight" :size="16" class="set-menu-chev" />
      </button>
      <!-- 同步 / 笔记双卡 -->
      <div class="me-dual">
        <button class="me-dual-card" @click="openSub('syncBackup')">
          <Icon name="refresh" :size="22" class="me-dual-icon" />
          <span class="me-dual-main">
            <strong>同步</strong>
            <small>{{ syncLabel }}</small>
          </span>
        </button>
        <button class="me-dual-card" @click="openSub('notes')">
          <Icon name="bookmark" :size="22" class="me-dual-icon" />
          <span class="me-dual-main">
            <strong>笔记</strong>
            <small>{{ bookmarks.length }} 条</small>
          </span>
        </button>
      </div>
      <template v-for="g in groups" :key="g.title">
        <div class="set-menu-group-title me-group-title">{{ g.title }}</div>
        <section class="set-menu-card me-group-card">
          <button
            v-for="row in g.rows"
            :key="row.title"
            class="set-menu-row me-group-row"
            @click="row.action()"
          >
            <span class="set-menu-icon me-group-icon">
              <Icon :name="row.icon" :size="22" />
            </span>
            <span class="set-menu-main">
              <span class="set-menu-title me-group-row-title">{{ row.title }}</span>
            </span>
            <span v-if="row.value" class="set-menu-value me-group-value">{{ row.value }}</span>
            <Icon name="chevronRight" :size="18" class="set-menu-chev me-group-chev" />
          </button>
        </section>
      </template>
    </template>

    <!-- 二级页 -->
    <template v-else>
      <ProfilePage v-if="sub === 'profile'" @back="backToList" @toast="showToast" />
      <template v-else>
      <div class="set-sub-head">
        <button class="round-btn set-sub-back" aria-label="返回设置" @click="backToList">
          <Icon name="back" :size="19" />
        </button>
        <div class="set-sub-head-main">
          <h1>{{ TITLES[sub].title }}</h1>
        </div>
        <button
          v-if="sub === 'appearanceHome'"
          class="set-sub-reset"
          @click="resetAppearance"
        >恢复默认</button>
      </div>



      <!-- 分类管理 -->
      <template v-if="sub === 'categories'">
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
            </span>
            <button v-if="renamingId === c.id" class="btn-tonal" @click="commitRename">保存</button>
            <template v-else>
              <button class="btn-tonal" :aria-pressed="!!c.hidden" @click="toggleCategoryHidden(c.id, c.name, !!c.hidden)">{{ c.hidden ? "已隐藏" : "隐藏" }}</button>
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
        </section>
      </template>

      <!-- 笔记：书签备注真列表 -->
      <template v-else-if="sub === 'notes'">
        <section v-if="sortedNotes.length" class="set-menu-card profile-achievements me-list">
          <div v-for="n in sortedNotes" :key="n.id" class="profile-achievement">
            <span class="profile-achievement-icon"><Icon name="bookmark" :size="18" /></span>
            <button class="profile-achievement-main me-note-main" @click="emit('open', n.sourceId, n.mangaId)">
              <strong>{{ n.bookName }}<small class="me-note-chapter"> {{ n.chapterName }}</small></strong>
              <small class="me-note-text">{{ n.content || n.bookText }}</small>
              <small>{{ noteDate(n.time) }}</small>
            </button>
            <button class="btn-tonal set-danger-btn" @click="deleteBookmark(n.id)">删除</button>
          </div>
        </section>
        <section v-else class="set-card"><p class="set-note set-note-standalone">还没有笔记。小说里长按选字点「书签」，或在目录页加书签，这里就会有。</p></section>
      </template>

      <!-- 作者管理：统计/书签里真有的作者 -->
      <template v-else-if="sub === 'authors'">
        <section class="set-menu-card profile-achievements me-list">
          <div v-for="a in authorRows" :key="a.name" class="profile-achievement">
            <span class="profile-achievement-icon"><Icon name="user" :size="18" /></span>
            <span class="profile-achievement-main">
              <strong>{{ a.name }}</strong>
              <small>{{ [...a.books].join("、") }}</small>
            </span>
            <span class="profile-achievement-state">{{ a.books.size }} 本<span v-if="a.seconds"> · {{ formatDuration(a.seconds) }}</span></span>
          </div>
        </section>
      </template>

      <!-- 外观与首页 -->
      <template v-else-if="sub === 'appearanceHome'">
        <!-- 实时预览卡（照 Koreplay 主题页）：风格色/深浅/圆角/玻璃改动立刻可见 -->
        <section class="appearance-preview" aria-label="外观预览">
          <div class="appearance-preview-head">
            <span>预览</span>
            <span class="appearance-preview-summary">{{ accentName }} · {{ settings.theme === "light" ? "浅色" : "深色" }} · 圆角 {{ settings.cornerRadius }}px</span>
          </div>
          <div class="appearance-preview-body" aria-hidden="true">
            <div class="appearance-preview-covers">
              <div class="appearance-preview-cover">
                <span class="appearance-preview-cover-art art-a"><span class="appearance-preview-badge">更新至 12 话</span></span>
                <span class="appearance-preview-cover-name">正在追更</span>
              </div>
              <div class="appearance-preview-cover">
                <span class="appearance-preview-cover-art art-b"></span>
                <span class="appearance-preview-cover-name">新番</span>
              </div>
              <div class="appearance-preview-cover">
                <span class="appearance-preview-cover-art art-c"></span>
                <span class="appearance-preview-cover-name">书架</span>
              </div>
            </div>
            <div class="appearance-preview-chips">
              <span class="appearance-preview-chip active">全部</span>
              <span class="appearance-preview-chip">漫画</span>
              <span class="appearance-preview-chip">小说</span>
              <span class="switch on appearance-preview-switch"><span class="switch-thumb"></span></span>
            </div>
            <div class="appearance-preview-progress"><span></span></div>
            <div class="appearance-preview-bottom">
              <span class="appearance-preview-read"><Icon name="book" :size="15" />继续阅读</span>
              <span class="appearance-preview-nav">
                <span class="active"><Icon name="home" :size="17" /><small>首页</small></span>
                <span><Icon name="layers" :size="17" /><small>书架</small></span>
                <span><Icon name="user" :size="17" /><small>我的</small></span>
              </span>
            </div>
          </div>
        </section>
        <section class="set-card">
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon :name="settings.theme === 'light' ? 'sun' : 'moon'" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">主题</span>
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
                  :style="{ '--accent': settings.theme === 'dark' ? a.dark.primary : a.light.primary }"
                ><Icon v-if="settings.accent === a.id" name="check" :size="15" /></span>
                <span class="quick-style-name">{{ a.name }}</span>
              </button>
            </div>
          </div>
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon name="globe" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">{{ t("settings.language") }}</span>
            </span>
            <div class="segmented">
              <button :class="{ active: settings.language === 'zh' }"
                @click="updateSettings({ language: 'zh' })">中文</button>
              <button :class="{ active: settings.language === 'en' }"
                @click="updateSettings({ language: 'en' })">English</button>
            </div>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="eyeOff" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">沉浸式全屏</span>
            </span>
            <button
              class="switch" :class="{ on: settings.appImmersive }" role="switch"
              :aria-checked="settings.appImmersive" aria-label="沉浸式全屏"
              @click="toggleAppImmersive"
            >
              <span class="switch-thumb"></span>
            </button>
          </div>
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon name="home" :size="18" /></span>
            <span class="set-main"><span class="set-title">启动页</span></span>
            <div class="segmented">
              <button :class="{ active: settings.startPage === 'home' }" @click="updateSettings({ startPage: 'home' })">首页</button>
              <button :class="{ active: settings.startPage === 'shelf' }" @click="updateSettings({ startPage: 'shelf' })">书架</button>
            </div>
          </div>
        </section>

        <details class="set-details">
          <summary>液态玻璃<span class="set-details-value">模糊 {{ settings.glassBlur }} · 圆角 {{ settings.cornerRadius }}px</span></summary>
        <section class="set-card">
          <div class="set-row set-row-col">
            <div class="set-row-head">
              <span class="set-icon"><Icon name="layers" :size="18" /></span>
              <span class="set-main"><span class="set-title">模糊半径</span>
                </span>
              <span class="set-value">{{ settings.glassBlur }}px</span>
            </div>
            <input class="glass-slider" type="range" min="0" max="40" step="1"
              :value="settings.glassBlur" aria-label="玻璃模糊半径"
              @input="updateSettings({ glassBlur: Number(($event.target as HTMLInputElement).value) })" />
          </div>
          <div class="set-row set-row-col">
            <div class="set-row-head">
              <span class="set-icon"><Icon name="eyeOff" :size="18" /></span>
              <span class="set-main"><span class="set-title">玻璃透明度</span>
                </span>
              <span class="set-value">{{ settings.glassOpacity }}%</span>
            </div>
            <input class="glass-slider" type="range" min="8" max="92" step="1"
              :value="settings.glassOpacity" aria-label="玻璃透明度"
              @input="updateSettings({ glassOpacity: Number(($event.target as HTMLInputElement).value) })" />
          </div>
          <div class="set-row set-row-col">
            <div class="set-row-head">
              <span class="set-icon"><Icon name="palette" :size="18" /></span>
              <span class="set-main"><span class="set-title">透色饱和度</span>
                </span>
              <span class="set-value">{{ settings.glassSaturation }}%</span>
            </div>
            <input class="glass-slider" type="range" min="80" max="240" step="5"
              :value="settings.glassSaturation" aria-label="玻璃饱和度"
              @input="updateSettings({ glassSaturation: Number(($event.target as HTMLInputElement).value) })" />
          </div>
          <div class="set-row set-row-col">
            <div class="set-row-head">
              <span class="set-icon"><Icon name="sparkles" :size="18" /></span>
              <span class="set-main"><span class="set-title">边缘高光</span>
                </span>
              <span class="set-value">{{ settings.glassHighlight }}%</span>
            </div>
            <input class="glass-slider" type="range" min="0" max="100" step="1"
              :value="settings.glassHighlight" aria-label="玻璃高光"
              @input="updateSettings({ glassHighlight: Number(($event.target as HTMLInputElement).value) })" />
          </div>
          <div class="set-row set-row-col">
            <div class="set-row-head">
              <span class="set-icon"><Icon name="grid" :size="18" /></span>
              <span class="set-main"><span class="set-title">卡片圆角</span>
                </span>
              <span class="set-value">{{ settings.cornerRadius }}px</span>
            </div>
            <input class="glass-slider" type="range" min="8" max="36" step="1"
              :value="settings.cornerRadius" aria-label="卡片圆角"
              @input="updateSettings({ cornerRadius: Number(($event.target as HTMLInputElement).value) })" />
          </div>
          <div class="set-row">
            <span class="set-main"><span class="set-title">恢复默认玻璃</span>
              </span>
            <button class="btn-tonal" @click="resetGlass">恢复</button>
          </div>
        </section>
        </details>

        <section class="set-card">
          <div class="set-row">
            <span class="set-icon"><Icon name="image" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">首页顶部大图轮播</span>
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

      <!-- 漫画阅读设置（与小说完全分开） -->
      <template v-else-if="sub === 'reader'">
        <section class="set-card">
          <ReaderSettings grouped />
        </section>
      </template>


      <!-- 书架与历史 -->
      <template v-else-if="sub === 'shelfHistory'">
        <section class="set-card">
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon name="grid" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">网格列数</span>
            </span>
            <div class="segmented segmented-wrap">
              <button :class="{ active: settings.shelfColumns === 0 }"
                @click="updateSettings({ shelfColumns: 0 })">自动</button>
              <button v-for="n in [2, 3, 4, 5]" :key="n"
                :class="{ active: settings.shelfColumns === n }"
                @click="updateSettings({ shelfColumns: n })">{{ n }} 列</button>
            </div>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="clock" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">显示阅读进度</span>
            </span>
            <button class="switch" :class="{ on: settings.shelfShowProgress }" role="switch"
              :aria-checked="settings.shelfShowProgress" aria-label="显示阅读进度"
              @click="updateSettings({ shelfShowProgress: !settings.shelfShowProgress })">
              <span class="switch-thumb"></span>
            </button>
          </div>
        </section>



        <div class="set-group-title">检查更新</div>
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon"><Icon name="bell" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">书架更新检查</span>
            </span>
            <span class="set-value">{{ checking ? checkProgress : lastCheckedLabel }}</span>
            <button class="btn-tonal" :disabled="checking || !shelfCount" @click="checkUpdates">
              {{ checking ? "检查中" : "开始检查" }}
            </button>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="refresh" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">打开自动检查更新</span>
            </span>
            <button class="switch" :class="{ on: settings.autoCheckShelfUpdates }" role="switch"
              :aria-checked="settings.autoCheckShelfUpdates" aria-label="打开自动检查更新"
              @click="toggleAutoCheck">
              <span class="switch-thumb"></span>
            </button>
          </div>
          <div v-if="settings.autoCheckShelfUpdates" class="set-row set-row-stack">
            <span class="set-icon"><Icon name="clock" :size="18" /></span>
            <span class="set-main"><span class="set-title">检查间隔</span></span>
            <div class="segmented segmented-wrap">
              <button v-for="h in [1, 6, 12, 24, 48]" :key="h"
                :class="{ active: settings.updateCheckIntervalH === h }"
                @click="updateSettings({ updateCheckIntervalH: h })">{{ h }} 小时</button>
            </div>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="bell" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">新话系统通知</span>
            </span>
            <span v-if="settings.notifyNewChapters && notifyPerm !== 'granted'" class="set-value">未授权</span>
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
      </template>

      <!-- 下载管理（照 Mihon Downloads 独立页） -->
      <template v-else-if="sub === 'downloads'">
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon"><Icon name="download" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">自动下载新话</span>
            </span>
            <button class="switch" :class="{ on: settings.autoDownloadNewChapters }" role="switch"
              :aria-checked="settings.autoDownloadNewChapters" aria-label="自动下载新话"
              @click="updateSettings({ autoDownloadNewChapters: !settings.autoDownloadNewChapters })">
              <span class="switch-thumb"></span>
            </button>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="download" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">下载队列</span>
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
            </span>
            <div class="segmented">
              <button v-for="n in [1, 2, 3]" :key="n"
                :class="{ active: settings.downloadConcurrency === n }"
                @click="updateSettings({ downloadConcurrency: n }); kickDownloadQueue()">{{ n }} 话</button>
            </div>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="cloud" :size="18" /></span>
            <span class="set-main"><span class="set-title">仅 WiFi 下载</span></span>
            <span v-if="downloadWifiWait.waiting" class="set-value">等 WiFi 中</span>
            <button class="switch" :class="{ on: settings.downloadWifiOnly }" role="switch"
              :aria-checked="settings.downloadWifiOnly" aria-label="仅 WiFi 下载"
              @click="updateSettings({ downloadWifiOnly: !settings.downloadWifiOnly }); kickDownloadQueue(); if (!isTauri) showToast('仅 WiFi 下载只在安卓 App 内生效')">
              <span class="switch-thumb"></span>
            </button>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="check" :size="18" /></span>
            <span class="set-main"><span class="set-title">读完删除下载</span></span>
            <button class="switch" :class="{ on: settings.deleteDownloadAfterRead }" role="switch"
              :aria-checked="settings.deleteDownloadAfterRead" aria-label="读完删除下载"
              @click="updateSettings({ deleteDownloadAfterRead: !settings.deleteDownloadAfterRead })">
              <span class="switch-thumb"></span>
            </button>
          </div>
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon name="next" :size="18" /></span>
            <span class="set-main"><span class="set-title">预下载后面</span></span>
            <div class="segmented">
              <button v-for="n in [0, 1, 3, 5]" :key="n"
                :class="{ active: settings.downloadAhead === n }"
                @click="updateSettings({ downloadAhead: n })">{{ n === 0 ? "关" : `${n} 话` }}</button>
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
        </section>
        <section v-if="downloadList.length" class="set-menu-card set-menu-card-gap">
          <div v-for="r in downloadList" :key="r.key" class="set-menu-row set-menu-row-static">
            <span class="set-menu-icon"><Icon name="download" :size="19" /></span>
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
        <section class="set-card">
          <div v-if="lockState.enabled" class="set-row set-row-col">
            <div class="set-row-head"><span class="set-icon"><Icon name="shield" :size="18" /></span><span class="set-main"><span class="set-title">当前密码</span>
              </span></div>
            <input v-model="lockCurrentInput" class="set-inline-input lock-pw-input"
              type="password" autocomplete="current-password" placeholder="输入当前密码" aria-label="当前密码" />
          </div>
          <div class="set-row set-row-col">
            <div class="set-row-head"><span class="set-icon"><Icon name="shield" :size="18" /></span><span class="set-main"><span class="set-title">{{ lockState.enabled ? "新密码" : "设置密码" }}</span>
              </span><span class="set-value">{{ lockState.enabled ? "已开启" : "未开启" }}</span><button v-if="lockState.enabled" class="btn-tonal" @click="lockNow">立即锁定</button></div>
            <input v-model="lockPasswordInput" class="set-inline-input lock-pw-input"
              type="password" autocomplete="new-password" placeholder="输入密码" aria-label="新密码" />
            <input v-model="lockPasswordConfirm" class="set-inline-input lock-pw-input"
              type="password" autocomplete="new-password" placeholder="再输入一次" aria-label="确认密码"
              @keyup.enter="enableOrChangeLock" />
          </div>
          <p class="set-note lock-warn">密码只存加盐哈希在本机，不进备份；忘记只能清除应用数据。</p>
          <div class="lock-actions">
            <button class="btn-primary lock-main-btn" @click="enableOrChangeLock">{{ lockState.enabled ? "修改密码" : "开启隐私锁" }}</button>
            <button v-if="lockState.enabled" class="btn-tonal set-danger-btn lock-main-btn" @click="askDisableLock">关闭隐私锁</button>
          </div>
          <div v-if="lockState.enabled" class="set-row set-row-stack">
            <span class="set-icon"><Icon name="clock" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">自动锁定</span>
            </span>
            <div class="segmented segmented-wrap">
              <button v-for="o in AUTO_LOCK_OPTIONS" :key="o.value"
                :class="{ active: lockState.autoLockMinutes === o.value }"
                @click="setAutoLockMinutes(o.value)">{{ o.label }}</button>
            </div>
          </div>
        </section>
        <section class="set-card set-menu-card-gap">
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon name="shield" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">无痕模式</span>
            </span>
            <button class="switch" :class="{ on: settings.incognito }" role="switch"
              :aria-checked="settings.incognito" aria-label="无痕模式"
              @click="updateSettings({ incognito: !settings.incognito }); showToast(settings.incognito ? '无痕模式已开：阅读不记历史与统计' : '无痕模式已关')">
              <span class="switch-thumb"></span>
            </button>
          </div>
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon name="eyeOff" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">成人内容处理</span>
            </span>
            <div class="segmented segmented-wrap">
              <button :class="{ active: settings.nsfwSafeMode === 'off' }"
                @click="updateSettings({ nsfwSafeMode: 'off' })">关闭</button>
              <button :class="{ active: settings.nsfwSafeMode === 'blur' }"
                @click="updateSettings({ nsfwSafeMode: 'blur' })">模糊封面</button>
              <button :class="{ active: settings.nsfwSafeMode === 'hide' }"
                @click="updateSettings({ nsfwSafeMode: 'hide' })">直接隐藏</button>
            </div>
          </div>
        </section>

        <section class="set-card">
          <div class="set-row set-row-col">
            <div class="set-row-head"><span class="set-icon"><Icon name="eyeOff" :size="18" /></span><span class="set-main"><span class="set-title">屏蔽词</span></span><span v-if="settings.blockedKeywords.length" class="set-value">{{ settings.blockedKeywords.length }} 个</span></div>
            <div class="blocked-add-row">
              <input
                v-model="newBlockedKeyword" class="set-inline-input"
                placeholder="输入要屏蔽的词，如某个题材/作者" aria-label="屏蔽词"
                @keyup.enter="addBlockedKeyword"
              />
              <button class="btn-tonal" @click="addBlockedKeyword">添加</button>
            </div>
          </div>
          <div v-if="settings.blockedKeywords.length" class="blocked-chips">
            <span v-for="w in settings.blockedKeywords" :key="w" class="blocked-chip">
              {{ w }}
              <button :aria-label="`移除屏蔽词 ${w}`" @click="removeBlockedKeyword(w)">
                <Icon name="x" :size="13" />
              </button>
            </span>
          </div>
        </section>

      </template>

      <!-- AI 翻译 -->
      <template v-else-if="sub === 'aiTranslate'">
        <section class="set-card">
          <div class="set-row set-row-col">
            <div class="set-row-head"><span class="set-icon"><Icon name="globe" :size="18" /></span><span class="set-main">
              <span class="set-title">接口地址</span>
            </span></div>
            <input
              v-model="aiUrl" class="set-inline-input" type="url"
              placeholder="https://api.openai.com/v1" autocomplete="url"
              autocapitalize="off" spellcheck="false" aria-label="AI 接口地址"
              @change="commitAiConfig"
            />
          </div>
          <div class="set-row set-row-col">
            <div class="set-row-head"><span class="set-icon"><Icon name="shield" :size="18" /></span><span class="set-main">
              <span class="set-title">API Key</span>
            </span></div>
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
            <div class="set-row-head"><span class="set-icon"><Icon name="sparkles" :size="18" /></span><span class="set-main">
              <span class="set-title">模型</span>
            </span></div>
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
        <section class="set-card">
          <div class="set-row set-row-col">
            <div class="set-row-head"><span class="set-icon"><Icon name="globe" :size="18" /></span><span class="set-main">
              <span class="set-title">目标语言</span>
            </span></div>
            <div class="segmented ai-lang-segmented">
              <button
                v-for="lang in AI_TARGET_PRESETS" :key="lang"
                :class="{ active: !aiTargetCustom && aiTargetLang === lang }"
                @click="pickAiTargetLang(lang)"
              >{{ lang }}</button>
              <button :class="{ active: aiTargetCustom }" @click="aiTargetCustom = true">自定义</button>
            </div>
            <input
              v-if="aiTargetCustom"
              v-model="aiTargetLang" class="set-inline-input" type="text"
              placeholder="手填目标语言，如 한국어" aria-label="自定义目标语言"
              @change="commitAiConfig"
            />
          </div>
          <div class="set-row set-row-col">
            <div class="set-row-head"><span class="set-icon"><Icon name="globe" :size="18" /></span><span class="set-main">
              <span class="set-title">源语言</span>
            </span></div>
            <div class="segmented ai-lang-segmented">
              <button
                v-for="lang in AI_SOURCE_PRESETS" :key="lang"
                :class="{ active: !aiSourceCustom && aiSourceLang === lang }"
                @click="pickAiSourceLang(lang)"
              >{{ lang }}</button>
              <button :class="{ active: aiSourceCustom }" @click="aiSourceCustom = true">自定义</button>
            </div>
            <input
              v-if="aiSourceCustom"
              v-model="aiSourceLang" class="set-inline-input" type="text"
              placeholder="手填源语言，如 繁體中文" aria-label="自定义源语言"
              @change="commitAiConfig"
            />
          </div>
        </section>
        <p class="set-note set-note-standalone">图片发到你填的接口，按你的额度计费。</p>
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon"><Icon name="database" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">已缓存译文</span>
            </span>
            <span class="set-value">{{ aiCacheCount }} 页</span>
            <button
              class="btn-tonal set-danger-btn" :disabled="!aiCacheCount"
              @click="askClearAiCache"
            >
              清空
            </button>
          </div>
        </section>
      </template>

      <!-- 同步与备份：WebDAV 同步 + 本地备份 + 自动备份同一页 -->
      <template v-else-if="sub === 'syncBackup'">
        <div class="set-group-title">WebDAV 同步</div>
        <section class="set-menu-card">
          <button class="set-menu-row" :aria-expanded="davExpanded" @click="davExpanded = !davExpanded">
            <span class="set-menu-icon"><Icon name="cloud" :size="19" /></span>
            <span class="set-menu-main"><span class="set-menu-title">WebDAV 同步</span></span>
            <span class="set-menu-value">{{ davStatus }}</span>
            <Icon name="chevronRight" :size="16" class="set-menu-chev dav-chev" :class="{ open: davExpanded }" />
          </button>
        </section>
        <section v-if="davExpanded" class="set-card dav-card">
          <div class="set-row set-row-col">
            <div class="set-row-head"><span class="set-icon"><Icon name="cloud" :size="18" /></span><span class="set-main">
              <span class="set-title">服务器地址</span>
            </span></div>
            <input
              v-model="davUrl" class="set-inline-input" type="url"
              placeholder="https://dav.example.com/dav/" autocomplete="url"
              autocapitalize="off" spellcheck="false" aria-label="WebDAV 服务器地址"
              @change="commitDavConfig"
            />
          </div>
          <div class="set-row set-row-col">
            <div class="set-row-head"><span class="set-icon"><Icon name="info" :size="18" /></span><span class="set-main"><span class="set-title">账号</span></span></div>
            <input
              v-model="davUsername" class="set-inline-input" type="text"
              placeholder="WebDAV 账号" autocomplete="username"
              autocapitalize="off" spellcheck="false" aria-label="WebDAV 账号"
              @change="commitDavConfig"
            />
          </div>
          <div class="set-row set-row-col">
            <div class="set-row-head"><span class="set-icon"><Icon name="shield" :size="18" /></span><span class="set-main">
              <span class="set-title">密码</span>
            </span></div>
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
            </span>
            <button
              class="switch" :class="{ on: webdav.autoPull }" role="switch"
              :aria-checked="webdav.autoPull" aria-label="打开自动拉取"
              @click="toggleDavAutoPull"
            >
              <span class="switch-thumb"></span>
            </button>
          </div>
          <div class="dav-actions">
            <button class="btn-primary dav-sync-btn" :disabled="davBusy" @click="syncDav">
              {{ davBusy ? "同步中…" : "立即同步" }}
            </button>
            <button class="btn-tonal" :disabled="davBusy" @click="testDav">测试连接</button>
          </div>
          <details class="set-details-inline">
            <summary>高级：强制覆盖</summary>
            <div class="dav-actions">
              <button class="btn-tonal" :disabled="davBusy" @click="askForceUploadDav">上传覆盖云端</button>
              <button class="btn-tonal" :disabled="davBusy" @click="askForceDownloadDav">下载覆盖本机</button>
            </div>
          </details>
        </section>
        <div class="set-group-title">本地备份</div>
        <section class="set-menu-card">
          <button class="set-menu-row" :disabled="exporting" @click="exportBackup">
            <span class="set-menu-icon"><Icon name="download" :size="19" /></span>
            <span class="set-menu-title">导出备份</span>
            <span class="set-menu-value">书架 {{ shelfCount }} · 历史 {{ historyCount }} · 源 {{ storedSourceCount }}</span>
            <Icon name="chevronRight" :size="16" class="set-menu-chev" />
          </button>
          <button class="set-menu-row" @click="fileInput?.click()">
            <span class="set-menu-icon"><Icon name="upload" :size="19" /></span>
            <span class="set-menu-title">导入恢复</span>
            <span class="set-menu-value">选择 JSON 文件</span>
            <Icon name="chevronRight" :size="16" class="set-menu-chev" />
          </button>
        </section>
        <input
          ref="fileInput" type="file" accept="application/json,.json"
          class="set-file-input" @change="onImportFile"
        />
        <p class="set-note set-note-standalone">备份可能含登录状态，只自己保管。</p>
        <section class="set-card">
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon name="refresh" :size="18" /></span>
            <span class="set-main"><span class="set-title">自动备份</span><small v-if="lastBackupAt">上次备份 {{ new Date(lastBackupAt).getMonth() + 1 }}月{{ new Date(lastBackupAt).getDate() }}日 {{ String(new Date(lastBackupAt).getHours()).padStart(2, "0") }}:{{ String(new Date(lastBackupAt).getMinutes()).padStart(2, "0") }}</small></span>
            <div class="segmented segmented-wrap">
              <button :class="{ active: settings.autoBackupDays === 0 }" @click="updateSettings({ autoBackupDays: 0 })">关</button>
              <button :class="{ active: settings.autoBackupDays === 1 }" @click="updateSettings({ autoBackupDays: 1 }); if (!isTauri) showToast('自动备份只在安卓 App 内生效')">每天</button>
              <button :class="{ active: settings.autoBackupDays === 7 }" @click="updateSettings({ autoBackupDays: 7 }); if (!isTauri) showToast('自动备份只在安卓 App 内生效')">每周</button>
              <button :class="{ active: settings.autoBackupDays === 30 }" @click="updateSettings({ autoBackupDays: 30 }); if (!isTauri) showToast('自动备份只在安卓 App 内生效')">每月</button>
            </div>
          </div>
        </section>
      </template>

      <!-- 存储与缓存 -->
      <template v-else-if="sub === 'storage'">
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon"><Icon name="image" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">图片缓存</span>
            </span>
            <span class="set-value">{{ cacheStats ? fmtBytes(cacheStats.bytes) : "—" }}</span>
            <button
              class="btn-tonal set-danger-btn"
              :disabled="!isTauri || !cacheStats?.bytes"
              @click="askClearCache"
            >
              清空
            </button>
          </div>
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon name="database" :size="18" /></span>
            <span class="set-main"><span class="set-title">图片缓存上限</span></span>
            <div class="segmented segmented-wrap segmented-5">
              <button v-for="mb in [0, 256, 512, 1024, 2048]" :key="mb"
                :class="{ active: settings.imageCacheLimitMb === mb }"
                @click="updateSettings({ imageCacheLimitMb: mb }); void trimCacheToLimit().then(() => refreshStorage())">{{ mb === 0 ? "不限" : mb >= 1024 ? `${mb / 1024}GB` : `${mb}MB` }}</button>
            </div>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="book" :size="18" /></span>
            <span class="set-main"><span class="set-title">小说章节缓存</span></span>
            <span class="set-value">{{ novelCacheCount }} 章</span>
            <button class="btn-tonal set-danger-btn" :disabled="!novelCacheCount" @click="askClearNovelCache">清空</button>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="book" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">本地漫画</span>
            </span>
            <span class="set-value">{{ fmtBytes(localTotalBytes) }}</span>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="database" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">本地数据</span>
            </span>
            <span class="set-value">{{ fmtBytes(localBytes) }}</span>
          </div>
        </section>
      </template>

      <!-- 帮助中心：常见问题手风琴 -->
      <template v-else-if="sub === 'help'">
        <section class="set-card">
          <div v-for="(f, i) in FAQ" :key="f.q" class="faq-item">
            <button class="set-row set-row-btn faq-q" @click="openFaq = openFaq === i ? -1 : i">
              <span class="set-icon"><Icon name="help" :size="18" /></span>
              <span class="set-main"><span class="set-title">{{ f.q }}</span></span>
              <Icon :name="openFaq === i ? 'chevronUp' : 'chevronDown'" :size="16" class="set-menu-chev" />
            </button>
            <p v-if="openFaq === i" class="faq-a">{{ f.a }}</p>
          </div>
        </section>
      </template>

      <!-- 更新日志 -->
      <template v-else-if="sub === 'changelog'">
        <section v-for="c in CHANGELOG" :key="c.version" class="set-card changelog-card">
          <div class="changelog-head">
            <strong>{{ c.version }}</strong>
            <span v-if="c.date">{{ c.date }}</span>
          </div>
          <ul class="changelog-list">
            <li v-for="item in c.items" :key="item">{{ item }}</li>
          </ul>
        </section>
      </template>

      <!-- 隐私政策 / 用户协议：与首次声明同一份全文 -->
      <template v-else-if="sub === 'statement'">
        <section class="set-card statement-card">
          <template v-for="sec in STATEMENT_SECTIONS" :key="sec.title">
            <h3>{{ sec.title }}</h3>
            <p>{{ sec.body }}</p>
          </template>
        </section>
      </template>

      <!-- 关于：照参考图结构，只放真功能 -->
      <template v-else>
        <div class="about-hero">
          <img class="about-logo" :src="yomariIcon" alt="Yomari 图标" />
          <div class="about-name">Yomari</div>
          <div class="about-version">v{{ APP_VERSION }}<template v-if="APP_BUILD_NUMBER"> · Build #{{ APP_BUILD_NUMBER }}</template></div>
        </div>

        <section class="set-card about-card">
          <button class="set-row set-row-btn" @click="openSub('help')">
            <span class="set-icon"><Icon name="help" :size="18" /></span>
            <span class="set-main"><span class="set-title">帮助中心</span></span>
            <Icon name="chevronRight" :size="16" class="set-menu-chev" />
          </button>
          <button class="set-row set-row-btn" @click="openSub('changelog')">
            <span class="set-icon"><Icon name="toc" :size="18" /></span>
            <span class="set-main"><span class="set-title">更新日志</span></span>
            <Icon name="chevronRight" :size="16" class="set-menu-chev" />
          </button>
          <button class="set-row set-row-btn" :disabled="appUpdateState.checking" @click="runAppUpdateCheck">
            <span class="set-icon"><Icon name="refresh" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">检查更新</span>
              <small>{{ appUpdateState.checking ? t("update.checking") : updateStatusLabel }}</small>
            </span>
            <Icon name="chevronRight" :size="16" class="set-menu-chev" />
          </button>
          <div class="set-row">
            <span class="set-icon"><Icon name="bell" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">自动检查更新</span>
              <small>打开 App 时检查，有新版弹窗提醒</small>
            </span>
            <button class="switch" :class="{ on: settings.autoCheckAppUpdate }" role="switch"
              :aria-checked="settings.autoCheckAppUpdate" aria-label="自动检查更新"
              @click="updateSettings({ autoCheckAppUpdate: !settings.autoCheckAppUpdate })">
              <span class="switch-thumb"></span>
            </button>
          </div>
        </section>

        <!-- 有新版/下载中才出现的下载区，与上方检查更新是同一入口 -->
        <section
          v-if="updateInfo?.isNewer || ['downloading', 'needPermission', 'installerOpened', 'failed'].includes(updateDownloadState.phase)"
          class="set-card about-card"
        >
          <div class="set-row">
            <span class="set-icon"><Icon name="download" :size="18" /></span>
            <span class="set-main">
              <span class="set-title">下载新版</span>
              <button class="update-copy-link" @click="copyUpdateLink">复制直链</button>
            </span>
            <button
              v-if="updateDownloadState.phase === 'downloading'"
              class="btn-tonal"
              @click="cancelUpdateDownload"
            >
              取消
            </button>
            <button
              v-else-if="updateDownloadState.phase === 'needPermission'"
              class="btn-primary"
              @click="goInstallSettings"
            >
              去授权
            </button>
            <button
              v-else-if="updateInfo?.isNewer"
              class="btn-primary"
              :disabled="!isTauri"
              @click="startUpdateDownload"
            >
              {{ updateDownloadState.phase === "failed" ? "重试下载" : updateInfo?.unknown ? "下载最新版" : "下载并安装" }}
            </button>
            <span v-else class="set-value">{{ updateInfo ? "已是最新" : "未检查" }}</span>
          </div>
          <div v-if="updateDownloadState.phase === 'downloading'" class="update-progress">
            <div class="update-progress-bar">
              <div
                class="update-progress-fill"
                :style="{ width: `${updateDownloadState.percent}%` }"
              ></div>
            </div>
            <span class="update-progress-text">
              下载中 {{ updateDownloadState.percent }}%
              <template v-if="updateDownloadState.total">
                （{{ fmtBytes(updateDownloadState.downloaded) }} / {{ fmtBytes(updateDownloadState.total) }}）
              </template>
            </span>
          </div>
          <div v-else-if="updateDownloadState.phase === 'needPermission'" class="update-progress">
            <span class="update-progress-text">更新包已下好。允许安装未知应用后回来继续，不用重下。</span>
            <button class="btn-tonal" @click="continueInstall">已授权，继续安装</button>
          </div>
          <div v-else-if="updateDownloadState.phase === 'installerOpened'" class="update-progress">
            <span class="update-progress-text">已调起系统安装器，按提示覆盖安装，数据保留。</span>
          </div>
          <div v-else-if="updateDownloadState.phase === 'failed'" class="update-progress">
            <span class="update-progress-text update-progress-error">{{ updateDownloadState.error }}</span>
          </div>
        </section>

        <section class="set-card about-card">
          <button class="set-row set-row-btn about-repo" @click="copyRepoUrl">
            <span class="set-icon about-repo-icon"><Icon name="globe" :size="18" /></span>
            <span class="set-main"><span class="set-title">开源仓库</span></span>
            <span class="set-value">aaa0820/yomari</span>
            <Icon name="chevronRight" :size="16" class="set-menu-chev" />
          </button>
          <button class="set-row set-row-btn" @click="openWelcomeReview">
            <span class="set-icon"><Icon name="sparkles" :size="18" /></span>
            <span class="set-main"><span class="set-title">介绍与声明</span></span>
            <Icon name="chevronRight" :size="16" class="set-menu-chev" />
          </button>
          <button class="set-row set-row-btn" @click="openStatement('隐私政策')">
            <span class="set-icon"><Icon name="shield" :size="18" /></span>
            <span class="set-main"><span class="set-title">隐私政策</span></span>
            <Icon name="chevronRight" :size="16" class="set-menu-chev" />
          </button>
          <button class="set-row set-row-btn" @click="openStatement('用户协议')">
            <span class="set-icon"><Icon name="fileText" :size="18" /></span>
            <span class="set-main"><span class="set-title">用户协议</span></span>
            <Icon name="chevronRight" :size="16" class="set-menu-chev" />
          </button>
        </section>
      </template>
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
