<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { Chapter } from "./types";
import HomeView from "./views/HomeView.vue";
import ShelfView from "./views/ShelfView.vue";
import SearchView from "./views/SearchView.vue";
import HistoryView from "./views/HistoryView.vue";
import SettingsView from "./views/SettingsView.vue";
import DetailView from "./views/DetailView.vue";
import ReaderView from "./views/ReaderView.vue";
import Icon from "./components/Icon.vue";
import { consumeBackByOverlay } from "./back";
import { isTauri } from "./platform";

/**
 * 简单状态机做页面切换，不引入路由库。
 * 底栏：首页 / 书架 / 历史 / 设置（宽屏变侧边栏）；
 * 搜索、详情、阅读器为叠加页，不显示底栏。
 */
type Tab = "home" | "shelf" | "history" | "settings";
type Route =
  | { name: Tab }
  | { name: "search"; sourceId: string; keyword: string; from: Tab }
  | { name: "detail"; sourceId: string; mangaId: string; from: Tab | "search" }
  | {
      name: "reader";
      sourceId: string;
      mangaId: string;
      mangaTitle: string;
      chapter: Chapter;
      chapters: Chapter[];
      from: Tab | "search";
    };

const route = ref<Route>({ name: "home" });

const tabs: { name: Tab; label: string; icon: string }[] = [
  { name: "home", label: "首页", icon: "home" },
  { name: "shelf", label: "书架", icon: "book" },
  { name: "history", label: "历史", icon: "history" },
  { name: "settings", label: "设置", icon: "settings" },
];

const showNav = computed(() =>
  ["home", "shelf", "history", "settings"].includes(route.value.name),
);

function openDetail(sourceId: string, mangaId: string, from: Tab | "search") {
  route.value = { name: "detail", sourceId, mangaId, from };
  window.scrollTo(0, 0);
}

function openSearch(sourceId: string, keyword: string, from: Tab) {
  route.value = { name: "search", sourceId, keyword, from };
  window.scrollTo(0, 0);
}

function backFromDetail(from: Tab | "search") {
  route.value = from === "search"
    ? { name: "search", sourceId: "", keyword: "", from: "home" }
    : { name: from };
}

/* ---------- 层级返回（安卓返回键/手势、桌面 Esc） ---------- */
const toast = ref("");
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let lastHomeBackAt = 0;

function showToast(msg: string) {
  toast.value = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ""), 2000);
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
 * → 非首页 Tab 回首页 → 首页 2 秒内再按一次退出。
 * 页面内返回按钮走各自的 emit，不经过这里，不冲突。
 */
function goBack() {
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
      route.value = { name: r.from };
      break;
    case "shelf":
    case "history":
    case "settings":
      route.value = { name: "home" };
      break;
    case "home": {
      const now = Date.now();
      if (now - lastHomeBackAt < 2000) {
        void exitApp();
      } else {
        lastHomeBackAt = now;
        showToast("再按一次退出");
      }
      break;
    }
  }
}

/**
 * 安卓返回键/手势：WebView 有历史记录时先退历史。压一个陷阱状态，
 * popstate 时执行层级返回并重新压回，这样返回键永远被我们接管，
 * 真正退出走 Tauri exit API。桌面端 Esc 同理。
 */
function onPopState() {
  history.pushState({ mangaReaderTrap: true }, "");
  goBack();
}
function onKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") goBack();
}
onMounted(() => {
  history.pushState({ mangaReaderTrap: true }, "");
  window.addEventListener("popstate", onPopState);
  window.addEventListener("keydown", onKeydown);
});
onBeforeUnmount(() => {
  window.removeEventListener("popstate", onPopState);
  window.removeEventListener("keydown", onKeydown);
  clearTimeout(toastTimer);
});

function openReader(chapter: Chapter, chapters: Chapter[], mangaTitle: string) {
  if (route.value.name !== "detail") return;
  route.value = {
    name: "reader",
    sourceId: route.value.sourceId,
    mangaId: route.value.mangaId,
    mangaTitle,
    chapter,
    chapters,
    from: route.value.from,
  };
  window.scrollTo(0, 0);
}
</script>

<template>
  <ReaderView
    v-if="route.name === 'reader'"
    :source-id="route.sourceId"
    :manga-id="route.mangaId"
    :manga-title="route.mangaTitle"
    :chapter="route.chapter"
    :chapters="route.chapters"
    @back="route = { name: 'detail', sourceId: route.sourceId, mangaId: route.mangaId, from: route.from }"
    @change-chapter="(c) => route.name === 'reader' && (route = { ...route, chapter: c })"
  />

  <div v-else class="app-shell">
    <main class="app-main" :class="{ 'no-nav': !showNav }">
      <KeepAlive>
        <HomeView
          v-if="route.name === 'home'"
          @open="(s, m) => openDetail(s, m, 'home')"
          @search="(s, k) => openSearch(s, k, 'home')"
          @go-history="route = { name: 'history' }"
        />
        <ShelfView
          v-else-if="route.name === 'shelf'"
          @open="(s, m) => openDetail(s, m, 'shelf')"
          @go-search="route = { name: 'home' }"
        />
        <HistoryView
          v-else-if="route.name === 'history'"
          @open="(s, m) => openDetail(s, m, 'history')"
          @go-search="route = { name: 'home' }"
        />
        <SettingsView v-else-if="route.name === 'settings'" />
      </KeepAlive>
      <SearchView
        v-if="route.name === 'search'"
        :key="`${route.sourceId}:${route.keyword}`"
        :initial-source-id="route.sourceId || undefined"
        :initial-keyword="route.keyword"
        @open="(s, m) => openDetail(s, m, 'search')"
        @back="route = { name: route.from }"
      />
      <DetailView
        v-else-if="route.name === 'detail'"
        :key="`${route.sourceId}:${route.mangaId}`"
        :source-id="route.sourceId"
        :manga-id="route.mangaId"
        @back="backFromDetail(route.from)"
        @read="openReader"
      />
    </main>

    <nav v-if="showNav" class="bottom-nav">
      <button
        v-for="t in tabs"
        :key="t.name"
        class="nav-item"
        :class="{ active: route.name === t.name }"
        @click="route = { name: t.name }"
      >
        <span class="nav-pill"><Icon :name="t.icon" :size="23" /></span>
        <span>{{ t.label }}</span>
      </button>
    </nav>
  </div>

  <div v-if="toast" class="app-toast">{{ toast }}</div>
</template>
