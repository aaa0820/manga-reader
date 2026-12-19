<script setup lang="ts">
import { computed, ref } from "vue";
import type { Chapter } from "./types";
import ShelfView from "./views/ShelfView.vue";
import SearchView from "./views/SearchView.vue";
import HistoryView from "./views/HistoryView.vue";
import DetailView from "./views/DetailView.vue";
import ReaderView from "./views/ReaderView.vue";
import Icon from "./components/Icon.vue";

/**
 * 简单状态机做页面切换，不引入路由库。
 * Mihon 式导航：书架 / 浏览 / 历史 三个底栏标签（宽屏变侧边栏），
 * 详情页与阅读器不显示底栏。
 */
type Tab = "shelf" | "search" | "history";
type Route =
  | { name: Tab }
  | { name: "detail"; sourceId: string; mangaId: string; from: Tab }
  | {
      name: "reader";
      sourceId: string;
      mangaId: string;
      mangaTitle: string;
      chapter: Chapter;
      chapters: Chapter[];
      from: Tab;
    };

const route = ref<Route>({ name: "shelf" });

const tabs: { name: Tab; label: string; icon: string }[] = [
  { name: "shelf", label: "书架", icon: "book" },
  { name: "search", label: "浏览", icon: "compass" },
  { name: "history", label: "历史", icon: "history" },
];

const showNav = computed(
  () => route.value.name === "shelf" || route.value.name === "search" || route.value.name === "history",
);

function openDetail(sourceId: string, mangaId: string, from: Tab) {
  route.value = { name: "detail", sourceId, mangaId, from };
  window.scrollTo(0, 0);
}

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
      <ShelfView
        v-if="route.name === 'shelf'"
        @open="(s, m) => openDetail(s, m, 'shelf')"
        @go-search="route = { name: 'search' }"
      />
      <SearchView
        v-else-if="route.name === 'search'"
        @open="(s, m) => openDetail(s, m, 'search')"
      />
      <HistoryView
        v-else-if="route.name === 'history'"
        @open="(s, m) => openDetail(s, m, 'history')"
        @go-search="route = { name: 'search' }"
      />
      <DetailView
        v-else-if="route.name === 'detail'"
        :key="`${route.sourceId}:${route.mangaId}`"
        :source-id="route.sourceId"
        :manga-id="route.mangaId"
        @back="route = { name: route.from }"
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
</template>
