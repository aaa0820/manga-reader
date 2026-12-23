<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { Chapter } from "./types";
import HomeView from "./views/HomeView.vue";
import ShelfView from "./views/ShelfView.vue";
// 非首屏视图懒加载：冷启动只解析首页/书架，阅读器/设置等进入时再加载（idle 预加载见 onMounted）
const SearchView = defineAsyncComponent(() => import("./views/SearchView.vue"));
const HistoryView = defineAsyncComponent(() => import("./views/HistoryView.vue"));
const FeedView = defineAsyncComponent(() => import("./views/FeedView.vue"));
const LatestView = defineAsyncComponent(() => import("./views/LatestView.vue"));
const StatsView = defineAsyncComponent(() => import("./views/StatsView.vue"));
const SettingsView = defineAsyncComponent(() => import("./views/SettingsView.vue"));
const SourcesView = defineAsyncComponent(() => import("./views/SourcesView.vue"));
const SourceRepoView = defineAsyncComponent(() => import("./views/SourceRepoView.vue"));
const DetailView = defineAsyncComponent(() => import("./views/DetailView.vue"));
const ReaderView = defineAsyncComponent(() => import("./views/ReaderView.vue"));
const NovelReaderView = defineAsyncComponent(() => import("./views/NovelReaderView.vue"));
import Icon from "./components/Icon.vue";
import { consumeBackByOverlay } from "./back";
import { isAndroid, isTauri } from "./platform";
import { homeSourceIdFor, settings, setTheme } from "./store";
import { t } from "./i18n";
import LockScreen from "./components/LockScreen.vue";
import WelcomePage from "./components/WelcomePage.vue";
import { closeWelcomeReview, welcomeState } from "./firstLaunch";
import { installAutoLock, lockNow, lockState } from "./appLock";
import { maybeAutoCheckAppUpdate, snoozeUpdatePopup, updatePopupState } from "./appUpdate";
import UpdatePopup from "./components/UpdatePopup.vue";
import { getSource, listSources } from "./sources";
import type { SwitchOutcome } from "./switchSource";
import { maybeAutoPullWebdav } from "./webdav";
import { maybeAutoCheckShelfUpdates } from "./updates";
import { refreshImmersive, setAppImmersive, suspendImmersive } from "./immersive";
import { trimCacheToLimit } from "./downloads";
import { buildBackup } from "./backup";
import { exportBackupFile } from "./platform";

/**
 * 简单状态机做页面切换，不引入路由库。
 * 底栏：首页 / 书架 / 源管理 / 设置（宽屏变侧边栏）；
 * 历史与更新流从首页快捷面板进入，返回回首页；
 * 搜索、详情、阅读器、插件仓库为叠加页，不显示底栏；插件仓库返回回源管理。
 */
type Tab = "home" | "shelf" | "sources" | "settings";
/** 可作为详情/搜索/阅读器来处的页面：底栏四页 + 面板进入的历史/更新流 */
type Page = Tab | "history" | "feed" | "latest" | "stats";
/** 详情页来处：底栏/历史页、搜索页，或另一个详情页（点「建议」进的，返回回上一本） */
type DetailFrom =
  | Page
  | "search"
  | { name: "detail"; sourceId: string; mangaId: string; from: DetailFrom }
  | {
      name: "search"; sourceId: string; keyword: string;
      from: Page | Extract<DetailFrom, { name: "detail" }>;
    };
type Route =
  | { name: Page }
  | { name: "sourceRepo" }
  | { name: "search"; sourceId: string; keyword: string; from: Page | Extract<DetailFrom, { name: "detail" }> }
  | { name: "detail"; sourceId: string; mangaId: string; from: DetailFrom }
  | {
      name: "reader";
      sourceId: string;
      mangaId: string;
      mangaTitle: string;
      chapter: Chapter;
      chapters: Chapter[];
      coverUrl?: string;
      from: DetailFrom;
    };

const route = ref<Route>({ name: settings.startPage === "shelf" ? "shelf" : "home" });

/* 全 App 沉浸（设置总开关，默认开）：阅读器外藏状态栏+导航栏，边缘滑临时唤出。
   阅读器内由阅读器自己的沉浸开关接管（immersive.ts 两层仲裁），
   这里只在非阅读器路由同步，避免进出阅读器系统栏闪烁。 */
watch(
  [() => route.value.name, () => settings.appImmersive],
  ([name, on]) => { if (name !== "reader") void setAppImmersive(on); },
  { immediate: true },
);

/** 小说源走 NovelReaderView（书架/历史续读同样按源类型分流） */
const isNovelRoute = computed(() => {
  if (route.value.name !== "reader") return false;
  try { return getSource(route.value.sourceId).type === "novel"; }
  catch { return false; }
});

const tabs = computed<{ name: Tab; label: string; icon: string }[]>(() => [
  { name: "home", label: t("nav.home"), icon: "home" },
  { name: "shelf", label: t("nav.shelf"), icon: "book" },
  { name: "sources", label: t("nav.sources"), icon: "layers" },
  { name: "settings", label: t("nav.settings"), icon: "user" },
]);

const showNav = computed(() =>
  ["home", "shelf", "sources", "settings"].includes(route.value.name),
);

function openDetail(sourceId: string, mangaId: string, from: DetailFrom) {
  route.value = { name: "detail", sourceId, mangaId, from };
  window.scrollTo(0, 0);
}

function openSearch(sourceId: string, keyword: string, from: Page) {
  route.value = { name: "search", sourceId, keyword, from };
  window.scrollTo(0, 0);
}

/** 当前首页源（与 HomeView 同一规则）：设置里选的且有 explore，否则第一个有 explore 的源 */
const currentHomeSourceId = computed(() => {
  const all = listSources(settings.contentMode);
  const picked = all.find((s) => s.id === homeSourceIdFor(settings.contentMode));
  if (picked?.explore?.length) return picked.id;
  return (all.find((s) => s.explore?.length) ?? all[0])?.id ?? "";
});

/** 底栏右侧圆形搜索按钮：带当前首页源打开搜索，返回回当前页 */
function openSearchFromNav() {
  if (!showNav.value) return;
  openSearch(currentHomeSourceId.value, "", route.value.name as Tab);
}

function backFromDetail(from: DetailFrom) {
  route.value =
    from === "search"
      ? { name: "search", sourceId: "", keyword: "", from: "home" }
      : typeof from === "object" && from.name === "detail"
        ? { name: "detail", sourceId: from.sourceId, mangaId: from.mangaId, from: from.from }
        : typeof from === "object"
          ? { name: "search", sourceId: from.sourceId, keyword: from.keyword, from: from.from }
          : { name: from };
}

/** 详情页内跳转（建议/标签搜索）：记下当前详情，返回时回本页 */
function openFromDetail(sourceId: string, mangaId: string) {
  const r = route.value;
  if (r.name !== "detail") return;
  openDetail(sourceId, mangaId, {
    name: "detail", sourceId: r.sourceId, mangaId: r.mangaId, from: r.from,
  });
}
function searchFromDetail(sourceId: string, keyword: string) {
  const r = route.value;
  if (r.name !== "detail") return;
  route.value = {
    name: "search", sourceId, keyword,
    from: { name: "detail", sourceId: r.sourceId, mangaId: r.mangaId, from: r.from },
  };
  window.scrollTo(0, 0);
}
function openFromSearch(
  sourceId: string,
  mangaId: string,
  searchSourceId?: string,
  keyword?: string,
) {
  const r = route.value;
  if (r.name !== "search") return;
  // 记搜索页当下状态（含全部源模式/改过的关键词），详情返回时原样恢复
  openDetail(sourceId, mangaId, {
    name: "search",
    sourceId: searchSourceId ?? r.sourceId,
    keyword: keyword ?? r.keyword,
    from: r.from,
  });
}
function backFromSearch() {
  const r = route.value;
  if (r.name !== "search") return;
  route.value =
    typeof r.from === "object"
      ? { name: "detail", sourceId: r.from.sourceId, mangaId: r.from.mangaId, from: r.from.from }
      : { name: r.from };
}

/* ---------- 层级返回（安卓返回键/手势、桌面 Esc） ---------- */
const toast = ref("");
let toastAction: (() => void) | null = null;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let lastHomeBackAt = 0;

function showToast(msg: string, action?: () => void) {
  toast.value = msg;
  toastAction = action ?? null;
  clearTimeout(toastTimer);
  // 同步结果这类长提示多停一会儿，短提示保持 2 秒
  toastTimer = setTimeout(() => { toast.value = ""; toastAction = null; }, msg.length > 24 ? 4200 : 2000);
}
function onToastClick() {
  const action = toastAction;
  toast.value = "";
  toastAction = null;
  action?.();
}

async function exitApp() {
  if (isTauri) {
    try {
      const { exit } = await import("@tauri-apps/api/app");
      await exit(0);
      return;
    } catch { /* 权限未生效时走下面的兜底 */ }
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().close();
      return;
    } catch { /* ignore */ }
  }
  window.close();
}

/**
 * 返回层级：浮层（抽屉/设置面板）→ 阅读器回详情 → 详情/搜索回来处
 * → 书架/源管理/设置/历史回首页 → 首页 2 秒内再按一次退出。
 * 页面内返回按钮走各自的 emit，不经过这里，不冲突。
 */
function goBack() {
  if (lockState.locked) return; // 锁屏时返回键不穿透到下层页面
  if (welcomeState.show) {
    // 介绍页：重看可返回关闭；首次打开必须勾选声明点「开始使用」，返回不跳过
    closeWelcomeReview();
    return;
  }
  if (updatePopupState.show) {
    snoozeUpdatePopup(); // 返回关更新弹窗 = 稍后，当天不再弹
    return;
  }
  if (consumeBackByOverlay()) return;
  const r = route.value;
  switch (r.name) {
    case "reader":
      route.value = { name: "detail", sourceId: r.sourceId, mangaId: r.mangaId, from: r.from };
      break;
    case "detail":
      backFromDetail(r.from);
      break;
    case "search":
      backFromSearch();
      break;
    case "sourceRepo":
      route.value = { name: "sources" };
      break;
    case "shelf":
    case "sources":
    case "settings":
    case "history":
    case "feed":
    case "latest":
      route.value = { name: "home" };
      break;
    case "stats":
      // 统计页从设置进入，返回回设置
      route.value = { name: "settings" };
      break;
    case "home": {
      const now = Date.now();
      if (now - lastHomeBackAt < 2000) {
        void exitApp();
      } else {
        lastHomeBackAt = now;
        showToast(t("app.exitAgain"));
      }
      break;
    }
  }
}

/**
 * 安卓返回键/手势：必须在原生层拦截，否则系统直接 finish Activity
 * （真机实测：history 陷阱接不住，一按返回就回桌面）。
 * Tauri 2.9+ 官方 API onBackButtonPress 注册后接管默认行为：
 * 不再自动退历史/关闭，全部转发到这里的层级逻辑，
 * 只有首页二次确认时才走 exit API 真正退出。
 * history 陷阱仅作桌面/浏览器预览与注册失败时的兜底，
 * 且与原生事件做跨来源去重，避免同一次返回触发两次层级。
 */
let nativeBackListener: { unregister: () => Promise<void> } | undefined;
let lastNativeBackAt = 0;
let lastPopStateBackAt = 0;

function onNativeBack() {
  const now = Date.now();
  if (now - lastPopStateBackAt < 500) return; // 同一次返回已被 popstate 处理
  lastNativeBackAt = now;
  goBack();
}
function onPopState() {
  history.pushState({ mangaReaderTrap: true }, "");
  const now = Date.now();
  if (now - lastNativeBackAt < 500) return; // 同一次返回已被原生事件处理
  lastPopStateBackAt = now;
  goBack();
}
function installHistoryTrap() {
  history.pushState({ mangaReaderTrap: true }, "");
  window.addEventListener("popstate", onPopState);
}
/* ---------- 桌面快捷键 ----------
 * Ctrl/Cmd+1..4 切底栏、Ctrl/Cmd+K 或 / 搜索、Ctrl/Cmd+, 设置、
 * ? 快捷键说明、F 全屏、T 深浅色、L 立即锁定（已设锁时）、Esc 返回。
 * 输入框/文本域聚焦时不拦截（Esc 除外）；阅读器内的翻页键在 ReaderView。 */
const showShortcuts = ref(false);
function isTypingTarget(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT" || el.isContentEditable);
}
function onKeydown(e: KeyboardEvent) {
  if (lockState.locked) return; // 锁屏时只认密码框
  if (welcomeState.show) {
    if (e.key === "Escape") closeWelcomeReview();
    return; // 介绍页期间快捷键不穿透
  }
  if (updatePopupState.show) {
    if (e.key === "Escape") snoozeUpdatePopup();
    return; // 更新弹窗期间快捷键不穿透
  }
  if (e.key === "Escape") {
    if (showShortcuts.value) { showShortcuts.value = false; return; }
    goBack();
    return;
  }
  if (isTypingTarget(e)) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && ["1", "2", "3", "4"].includes(e.key)) {
    e.preventDefault();
    route.value = { name: tabs.value[Number(e.key) - 1].name };
  } else if (mod && e.key.toLowerCase() === "k") {
    e.preventDefault();
    openSearch(currentHomeSourceId.value, "", showNav.value ? (route.value.name as Tab) : "home");
  } else if (mod && e.key === ",") {
    e.preventDefault();
    route.value = { name: "settings" };
  } else if (!mod && !e.altKey) {
    if (e.key === "/" && route.value.name !== "reader") {
      e.preventDefault();
      openSearch(currentHomeSourceId.value, "", showNav.value ? (route.value.name as Tab) : "home");
    } else if (e.key === "?") {
      showShortcuts.value = !showShortcuts.value;
    } else if (e.key.toLowerCase() === "f") {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      else void document.documentElement.requestFullscreen?.().catch(() => {});
    } else if (e.key.toLowerCase() === "t") {
      setTheme(settings.theme === "light" ? "dark" : "light");
    } else if (e.key.toLowerCase() === "l" && lockState.enabled) {
      lockNow();
    }
  }
}

/* 自动备份（设置间隔天数）：打开 App 时到期就写一份固定名备份到下载目录，
   覆盖上一份；失败静默下次再试。Web 环境不自动下载文件。 */
async function maybeAutoBackup() {
  const days = settings.autoBackupDays;
  if (!days || !isTauri) return;
  const KEY = "manga-reader:last-auto-backup";
  let last = 0;
  try { last = Number(localStorage.getItem(KEY)) || 0; } catch { /* 忽略 */ }
  if (Date.now() - last < days * 24 * 3600 * 1000) return;
  try {
    const path = await exportBackupFile(
      "manga-reader-auto-backup.json",
      JSON.stringify(buildBackup()),
    );
    if (path) {
      try { localStorage.setItem(KEY, String(Date.now())); } catch { /* 忽略 */ }
    }
  } catch { /* 失败下次打开再试 */ }
}

onMounted(async () => {
  // 首屏后空闲只预加载阅读路径（详情/漫画阅读/小说阅读），进书不闪；
  // 设置/源管理/搜索等低频页按需加载，不在空闲期白解析 ~126KB JS 抢主线程
  const idle = (window as any).requestIdleCallback as ((cb: () => void) => void) | undefined;
  (idle ?? ((cb: () => void) => setTimeout(cb, 800)))(() => {
    void import("./views/DetailView.vue"); void import("./views/ReaderView.vue");
    void import("./views/NovelReaderView.vue");
  });
  void trimCacheToLimit().catch(() => {});
  // 首次打开介绍页期间不跑自动备份/同步/更新提示，进 App 后下次打开再跑
  if (!welcomeState.show) {
    void maybeAutoBackup();
    // WebDAV 打开自动拉取（开启时）：后台跑，不阻塞界面与返回键注册；
    // 只有拉到新备份或有冲突需要手动处理时才弹提示
    void maybeAutoPullWebdav(showToast);
  }
  installAutoLock();
  // 应用更新自动检查（每天最多联网查一次，有新版弹窗提醒；锁屏/介绍页时不弹）
  if (!lockState.locked && !welcomeState.show) {
    void maybeAutoCheckAppUpdate();
  }
  // 追更自动检查（设置开关）：打开时后台查书架新话，6 小时内不重复查；
  // 切回前台时同样补查（App 在后台被挂起期间不会自己查）
  if (!lockState.locked && !welcomeState.show) maybeAutoCheckShelfUpdates(showToast);
  document.addEventListener("visibilitychange", onVisibilityForAutoCheck);
  window.addEventListener("keydown", onKeydown);
  if (isTauri && isAndroid) {
    try {
      const { onBackButtonPress } = await import("@tauri-apps/api/app");
      nativeBackListener = await onBackButtonPress(onNativeBack);
      return; // 原生已接管，不再压 history 陷阱
    } catch {
      /* 注册失败才走下面的兜底 */
    }
  }
  installHistoryTrap();
});
function onVisibilityForAutoCheck() {
  if (document.visibilityState === "visible") {
    // 回前台保持沉浸：原生状态可能被系统重置，强制重新下发
    void refreshImmersive();
    if (!lockState.locked) maybeAutoCheckShelfUpdates(showToast);
  } else {
    void suspendImmersive(); // 切后台恢复系统栏
  }
}
onBeforeUnmount(() => {
  document.removeEventListener("visibilitychange", onVisibilityForAutoCheck);
  window.removeEventListener("popstate", onPopState);
  window.removeEventListener("keydown", onKeydown);
  void nativeBackListener?.unregister().catch(() => {});
  clearTimeout(toastTimer);
});

function openReader(
  chapter: Chapter,
  chapters: Chapter[],
  mangaTitle: string,
  coverUrl?: string,
) {
  if (route.value.name !== "detail") return;
  route.value = {
    name: "reader",
    sourceId: route.value.sourceId,
    mangaId: route.value.mangaId,
    mangaTitle,
    chapter,
    chapters,
    coverUrl,
    from: route.value.from,
  };
  window.scrollTo(0, 0);
}

/** 底栏四页 + 历史：动态组件 + Transition out-in，旧页先完全离场新页才进，
 * 两页永不同帧共存（交叉淡入在安卓 WebView 会留合成残影互相透出）。 */
const pageComponents = {
  home: HomeView, shelf: ShelfView, history: HistoryView, feed: FeedView,
  latest: LatestView, stats: StatsView, sources: SourcesView, settings: SettingsView,
} as const;
const isPageRoute = computed(() => route.value.name in pageComponents);
/** 转场舞台 key：每个路由一格，含插件仓库/搜索/详情等叠加页。
 * 全部路由共用同一个 Transition out-in，旧页完全离场（卸载）后新页才挂载，
 * 进出叠加页也不会两页同帧叠加残影（此前叠加页在 Transition 外，
 * 旧页离场动画与新页进场同帧共存，安卓 WebView 合成层互相透出约 1 秒）。 */
const routeStageKey = computed(() => {
  const r = route.value;
  if (r.name === "search") return `search:${r.sourceId}:${r.keyword}`;
  if (r.name === "detail") return `detail:${r.sourceId}:${r.mangaId}`;
  return r.name;
});
const pageHandlers = {
  open: (s: string, m: string) => openDetail(s, m, route.value.name as Page),
  search: (s: string, k: string) => openSearch(s, k, route.value.name as Page),
  goHistory: () => (route.value = { name: "history" }),
  goFeed: () => (route.value = { name: "feed" }),
  goLatest: () => (route.value = { name: "latest" }),
  goStats: () => (route.value = { name: "stats" }),
  goSources: () => (route.value = { name: "sources" }),
  goShelf: () => (route.value = { name: "shelf" }),
  goRepo: () => (route.value = { name: "sourceRepo" }),
  goSearch: () => openSearch(currentHomeSourceId.value, "", route.value.name as Page),
  back: () => (route.value = { name: route.value.name === "stats" ? "shelf" : "home" }),
  read: (s: string, m: string, t: string, c: string | undefined, ch: Chapter, chs: Chapter[]) =>
    openReaderFromHistory(
      s, m, t, c, ch, chs,
      route.value.name === "shelf" ? "shelf" : route.value.name === "feed" ? "feed" : "history",
    ),
};

/** 智能换源：详情页原地换成新源同名书，来处不变 */
function switchDetailSource(outcome: SwitchOutcome) {
  const r = route.value;
  if (r.name !== "detail") return;
  route.value = {
    name: "detail",
    sourceId: outcome.sourceId,
    mangaId: outcome.mangaId,
    from: r.from,
  };
  showToast(`已换源，${outcome.matchedBy}`);
  window.scrollTo(0, 0);
}

/** 智能换源：阅读器直达新源对位话；新源无章节则落到它的详情页 */
function switchReaderSource(outcome: SwitchOutcome) {
  const r = route.value;
  if (r.name !== "reader") return;
  if (outcome.chapter) {
    route.value = {
      name: "reader",
      sourceId: outcome.sourceId,
      mangaId: outcome.mangaId,
      mangaTitle: outcome.title,
      chapter: outcome.chapter,
      chapters: outcome.chapters,
      coverUrl: outcome.coverUrl,
      from: r.from,
    };
  } else {
    route.value = {
      name: "detail",
      sourceId: outcome.sourceId,
      mangaId: outcome.mangaId,
      from: r.from,
    };
  }
  showToast(`已换源，${outcome.matchedBy}`);
  window.scrollTo(0, 0);
}

/** 历史页/书架 3D 直接续读（不经详情页），返回时回详情 */
function openReaderFromHistory(
  sourceId: string,
  mangaId: string,
  mangaTitle: string,
  coverUrl: string | undefined,
  chapter: Chapter,
  chapters: Chapter[],
  from: DetailFrom = "history",
) {
  route.value = {
    name: "reader",
    sourceId,
    mangaId,
    mangaTitle,
    chapter,
    chapters,
    coverUrl,
    from,
  };
  window.scrollTo(0, 0);
}
</script>

<template>
  <LockScreen v-if="lockState.locked" />
  <WelcomePage v-if="welcomeState.show && !lockState.locked" />
  <UpdatePopup v-if="updatePopupState.show && !welcomeState.show && !lockState.locked" />

  <NovelReaderView
    v-if="route.name === 'reader' && isNovelRoute"
    :source-id="route.sourceId"
    :manga-id="route.mangaId"
    :manga-title="route.mangaTitle"
    :chapter="route.chapter"
    :chapters="route.chapters"
    :cover-url="route.coverUrl"
    @back="route = { name: 'detail', sourceId: route.sourceId, mangaId: route.mangaId, from: route.from }"
    @change-chapter="(c) => route.name === 'reader' && (route = { ...route, chapter: c })"
    @switch-source="switchReaderSource"
  />
  <ReaderView
    v-else-if="route.name === 'reader'"
    :source-id="route.sourceId"
    :manga-id="route.mangaId"
    :manga-title="route.mangaTitle"
    :chapter="route.chapter"
    :chapters="route.chapters"
    :cover-url="route.coverUrl"
    @back="route = { name: 'detail', sourceId: route.sourceId, mangaId: route.mangaId, from: route.from }"
    @change-chapter="(c) => route.name === 'reader' && (route = { ...route, chapter: c })"
    @switch-source="switchReaderSource"
  />

  <div v-else class="app-shell">
    <main class="app-main" :class="{ 'no-nav': !showNav }">
      <!-- 全路由同一转场舞台：out-in 保证旧页卸载后新页才挂载，永不叠加 -->
      <Transition name="page" mode="out-in">
        <div :key="routeStageKey" class="route-stage">
          <KeepAlive v-if="isPageRoute">
            <component
              :is="pageComponents[route.name as Page]"
              :key="route.name"
              v-on="pageHandlers"
            />
          </KeepAlive>
          <SourceRepoView
            v-else-if="route.name === 'sourceRepo'"
            @back="route = { name: 'sources' }"
          />
          <SearchView
            v-else-if="route.name === 'search'"
            :key="`${route.sourceId}:${route.keyword}`"
            :initial-source-id="route.sourceId || undefined"
            :initial-keyword="route.keyword"
            @open="openFromSearch"
            @back="backFromSearch"
            @go-repo="route = { name: 'sourceRepo' }"
          />
          <DetailView
            v-else-if="route.name === 'detail'"
            :key="`${route.sourceId}:${route.mangaId}`"
            :source-id="route.sourceId"
            :manga-id="route.mangaId"
            @back="backFromDetail(route.from)"
            @read="openReader"
            @open="openFromDetail"
            @search="searchFromDetail"
            @switch-source="switchDetailSource"
          />
        </div>
      </Transition>
    </main>

    <!-- 底栏胶囊 + 右侧分离的圆形搜索按钮（参考图），随底栏一起显隐 -->
    <Transition name="dock">
    <div v-if="showNav" class="bottom-dock">
      <nav class="bottom-nav">
        <button
          v-for="t in tabs"
          :key="t.name"
          class="nav-item"
          :class="{ active: route.name === t.name }"
          @click="route = { name: t.name }"
        >
          <span class="nav-pill"><Icon :name="t.icon" :size="23" /><span>{{ t.label }}</span></span>
        </button>
      </nav>
      <button class="nav-search-btn" aria-label="搜索" :title="t('nav.search')" @click="openSearchFromNav">
        <Icon name="search" :size="26" />
      </button>
    </div>
    </Transition>
  </div>

  <div v-if="showShortcuts" class="shortcut-mask" @click.self="showShortcuts = false">
    <div class="shortcut-card" role="dialog" :aria-label="t('shortcuts.title')">
      <h2>{{ t("shortcuts.title") }}</h2>
      <dl>
        <div><dt>Ctrl/⌘ + 1–4</dt><dd>{{ t("nav.home") }} / {{ t("nav.shelf") }} / {{ t("nav.sources") }} / {{ t("nav.settings") }}</dd></div>
        <div><dt>Ctrl/⌘ + K 或 /</dt><dd>{{ t("nav.search") }}</dd></div>
        <div><dt>Ctrl/⌘ + ,</dt><dd>{{ t("nav.settings") }}</dd></div>
        <div><dt>Esc</dt><dd>{{ t("common.back") }}</dd></div>
        <div><dt>F / T / L</dt><dd>全屏 / 深浅色 / 立即锁定</dd></div>
        <div><dt>← → 空格 PgUp/PgDn</dt><dd>阅读器翻页（右到左自动镜像）</dd></div>
        <div><dt>↑ ↓</dt><dd>条漫滚动一屏</dd></div>
        <div><dt>Home / End</dt><dd>本话第一页 / 最后一页</dd></div>
        <div><dt>[ ]</dt><dd>上一话 / 下一话</dd></div>
        <div><dt>M / C / S</dt><dd>切换阅读模式 / 目录 / 阅读设置</dd></div>
        <div><dt>+ − 0</dt><dd>放大 / 缩小 / 还原缩放</dd></div>
        <div><dt>B</dt><dd>加入/移出书架</dd></div>
        <div><dt>?</dt><dd>{{ t("shortcuts.title") }}</dd></div>
      </dl>
      <button class="btn-primary" @click="showShortcuts = false">{{ t("common.close") }}</button>
    </div>
  </div>

  <div v-if="toast" class="app-toast" @click="onToastClick">{{ toast }}</div>
</template>
