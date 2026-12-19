<script setup lang="ts">
import { ref } from "vue";
import type { Chapter } from "./types";
import ShelfView from "./views/ShelfView.vue";
import SearchView from "./views/SearchView.vue";
import DetailView from "./views/DetailView.vue";
import ReaderView from "./views/ReaderView.vue";

/**
 * 里程碑 1 用简单的状态机做页面切换，不引入路由库；
 * 页面变多（设置、源管理、下载）后再评估 vue-router。
 */
type Route =
  | { name: "shelf" }
  | { name: "search" }
  | { name: "detail"; sourceId: string; mangaId: string; from: "shelf" | "search" }
  | {
      name: "reader";
      sourceId: string;
      mangaId: string;
      mangaTitle: string;
      chapter: Chapter;
      chapters: Chapter[];
    };

const route = ref<Route>({ name: "shelf" });

function openDetail(sourceId: string, mangaId: string, from: "shelf" | "search") {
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
    @back="route = { name: 'detail', sourceId: route.sourceId, mangaId: route.mangaId, from: 'shelf' }"
    @change-chapter="(c) => route.name === 'reader' && (route = { ...route, chapter: c })"
  />

  <div v-else class="app-shell">
    <header class="topbar">
      <div class="brand">漫读 <small>暂定名</small></div>
      <nav>
        <button
          :class="{ active: route.name === 'shelf' }"
          @click="route = { name: 'shelf' }"
        >
          书架
        </button>
        <button
          :class="{ active: route.name === 'search' }"
          @click="route = { name: 'search' }"
        >
          发现
        </button>
      </nav>
    </header>

    <ShelfView
      v-if="route.name === 'shelf'"
      @open="(s, m) => openDetail(s, m, 'shelf')"
      @go-search="route = { name: 'search' }"
    />
    <SearchView
      v-else-if="route.name === 'search'"
      @open="(s, m) => openDetail(s, m, 'search')"
    />
    <DetailView
      v-else-if="route.name === 'detail'"
      :key="`${route.sourceId}:${route.mangaId}`"
      :source-id="route.sourceId"
      :manga-id="route.mangaId"
      @back="route = { name: route.from }"
      @read="openReader"
    />
  </div>
</template>
