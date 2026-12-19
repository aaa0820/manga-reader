<script setup lang="ts">
import { getProgress, store } from "../store";
import { getSource } from "../sources";
import MangaCard from "../components/MangaCard.vue";
import Icon from "../components/Icon.vue";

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
    <div class="page-head">
      <h1>书架</h1>
      <span v-if="store.shelf.length" class="head-sub">{{ store.shelf.length }} 部</span>
    </div>

    <div v-if="store.shelf.length === 0" class="empty-state">
      <div class="empty-icon"><Icon name="book" :size="36" /></div>
      <div class="empty-title">书架还是空的</div>
      <p>去浏览页找一部漫画，在详情页点「加入书架」，就会出现在这里。</p>
      <button class="btn-primary" @click="emit('goSearch')">
        <Icon name="compass" :size="19" />去发现漫画
      </button>
    </div>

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
