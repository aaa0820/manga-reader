<script setup lang="ts">
import { getProgress, store } from "../store";
import { getSource } from "../sources";
import CachedImage from "../components/CachedImage.vue";

const emit = defineEmits<{
  open: [sourceId: string, mangaId: string];
  goSearch: [];
}>();

function progressLabel(sourceId: string, mangaId: string): string {
  const p = getProgress(sourceId, mangaId);
  return p ? `读到 ${p.chapterTitle}` : "还没开始读";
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
    <div v-if="store.shelf.length === 0" class="empty">
      <p>书架还是空的。</p>
      <p>去发现页找一部漫画，点「加入书架」就会出现在这里。</p>
      <button class="primary" style="margin-top: 14px" @click="emit('goSearch')">
        去发现漫画
      </button>
    </div>
    <div v-else class="manga-grid">
      <div
        v-for="item in store.shelf"
        :key="`${item.sourceId}:${item.mangaId}`"
        class="manga-card"
        @click="emit('open', item.sourceId, item.mangaId)"
      >
        <div class="cover">
          <CachedImage v-if="item.coverUrl" :src="item.coverUrl" :alt="item.title" loading="lazy" />
        </div>
        <div class="title">{{ item.title }}</div>
        <div class="sub">{{ sourceName(item.sourceId) }} · {{ progressLabel(item.sourceId, item.mangaId) }}</div>
      </div>
    </div>
  </div>
</template>
