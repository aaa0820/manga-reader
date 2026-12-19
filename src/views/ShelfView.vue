<script setup lang="ts">
import { getProgress, store } from "../store";
import { getSource } from "../sources";
import MangaCard from "../components/MangaCard.vue";
import EmptyState from "../components/EmptyState.vue";

const emit = defineEmits<{
  open: [sourceId: string, mangaId: string];
  goSearch: [];
}>();

function progressBadge(sourceId: string, mangaId: string): string | undefined {
  const p = getProgress(sourceId, mangaId);
  return p ? p.chapterTitle : undefined;
}

function sourceName(id: string): string {
  try {
    return getSource(id).name;
  } catch {
    return id;
  }
}
</script>

<template>
  <div class="page">
    <div class="page-head-lg">
      <h1>我的书架</h1>
      <p>
        {{
          store.shelf.length
            ? `共 ${store.shelf.length} 部 · 在详情页点爱心，喜欢的漫画会出现在这里`
            : "在详情页点爱心，喜欢的漫画会出现在这里"
        }}
      </p>
    </div>

    <EmptyState
      v-if="store.shelf.length === 0"
      icon="heart"
      title="还没有收藏"
      desc="在详情页点按爱心，喜欢的漫画会收进这面海报墙"
      action-label="去发现漫画"
      @action="emit('goSearch')"
    />

    <div v-else class="manga-grid">
      <MangaCard
        v-for="item in store.shelf"
        :key="`${item.sourceId}:${item.mangaId}`"
        :title="item.title"
        :cover-url="item.coverUrl"
        :sub="sourceName(item.sourceId)"
        :badge="progressBadge(item.sourceId, item.mangaId)"
        @open="emit('open', item.sourceId, item.mangaId)"
      />
    </div>
  </div>
</template>
