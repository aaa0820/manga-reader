<script setup lang="ts">
import { computed } from "vue";
import { store } from "../store";
import { getSource } from "../sources";
import CachedImage from "../components/CachedImage.vue";
import Icon from "../components/Icon.vue";

/** 阅读历史：来自本地进度记录，按最近阅读排序。 */
const emit = defineEmits<{
  open: [sourceId: string, mangaId: string];
  goSearch: [];
}>();

const items = computed(() =>
  Object.values(store.progress)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((p) => {
      const onShelf = store.shelf.find(
        (i) => i.sourceId === p.sourceId && i.mangaId === p.mangaId,
      );
      let sourceName = p.sourceId;
      try {
        sourceName = getSource(p.sourceId).name;
      } catch {
        /* 源已移除时显示原始 ID */
      }
      return {
        ...p,
        title: onShelf?.title ?? p.chapterTitle,
        coverUrl: onShelf?.coverUrl,
        sourceName,
      };
    }),
);

function timeLabel(ts: number): string {
  const diff = Date.now() - ts;
  const min = Math.floor(diff / 60000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const day = Math.floor(hour / 24);
  if (day < 30) return `${day} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <h1>历史</h1>
      <span v-if="items.length" class="head-sub">{{ items.length }} 部</span>
    </div>

    <div v-if="items.length === 0" class="empty-state">
      <div class="empty-icon"><Icon name="history" :size="36" /></div>
      <div class="empty-title">还没有阅读记录</div>
      <p>读过的漫画会出现在这里，方便接着上次的进度继续看。</p>
      <button class="btn-primary" @click="emit('goSearch')">
        <Icon name="compass" :size="19" />去首页看漫画
      </button>
    </div>

    <div v-else class="history-list">
      <button
        v-for="item in items"
        :key="`${item.sourceId}:${item.mangaId}`"
        class="history-item"
        @click="emit('open', item.sourceId, item.mangaId)"
      >
        <span class="thumb">
          <span class="cover-placeholder"><Icon name="book" :size="20" /></span>
          <CachedImage v-if="item.coverUrl" :src="item.coverUrl" :alt="item.title" loading="lazy" />
        </span>
        <span class="h-main">
          <span class="h-title">{{ item.title }}</span>
          <span class="h-sub" style="display: block">
            读到 {{ item.chapterTitle }} · 第 {{ item.pageIndex + 1 }} 页 · {{ item.sourceName }}
          </span>
        </span>
        <span class="h-time">{{ timeLabel(item.updatedAt) }}</span>
      </button>
    </div>
  </div>
</template>
