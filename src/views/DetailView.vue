<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { getSource } from "../sources";
import { getProgress, isOnShelf, toggleShelf } from "../store";
import type { Chapter, MangaDetail } from "../types";
import CachedImage from "../components/CachedImage.vue";

const props = defineProps<{ sourceId: string; mangaId: string }>();
const emit = defineEmits<{
  back: [];
  read: [chapter: Chapter, chapters: Chapter[], mangaTitle: string];
}>();

const detail = ref<MangaDetail | null>(null);
const chapters = ref<Chapter[]>([]);
const loading = ref(true);
const error = ref("");
const reversed = ref(false);

const displayChapters = computed(() =>
  reversed.value ? [...chapters.value].reverse() : chapters.value,
);
const progress = computed(() => getProgress(props.sourceId, props.mangaId));
const onShelf = computed(() => isOnShelf(props.sourceId, props.mangaId));

function chapterLabel(c: Chapter): string {
  const num = c.number ? `第 ${c.number} 话` : "";
  return [num, c.title].filter(Boolean).join(" ") || "无标题章节";
}

async function load() {
  loading.value = true;
  error.value = "";
  try {
    const source = getSource(props.sourceId);
    const [d, ch] = await Promise.all([
      source.detail(props.mangaId),
      source.chapters(props.mangaId),
    ]);
    detail.value = d;
    chapters.value = ch;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}

function toggle() {
  if (!detail.value) return;
  toggleShelf({
    sourceId: props.sourceId,
    mangaId: props.mangaId,
    title: detail.value.title,
    coverUrl: detail.value.coverUrl,
  });
}

function continueReading() {
  const p = progress.value;
  const target = p
    ? chapters.value.find((c) => c.id === p.chapterId) ?? chapters.value[0]
    : chapters.value[0];
  if (target && detail.value) emit("read", target, chapters.value, detail.value.title);
}

onMounted(load);
</script>

<template>
  <div class="page">
    <button style="margin-bottom: 14px" @click="emit('back')">← 返回</button>

    <div v-if="loading" class="loading">加载中…</div>
    <div v-else-if="error" class="error-box">
      <p>加载失败：{{ error }}</p>
      <button @click="load">重试</button>
    </div>
    <template v-else-if="detail">
      <div class="detail-head">
        <div class="cover">
          <CachedImage v-if="detail.coverUrl" :src="detail.coverUrl" :alt="detail.title" />
        </div>
        <div>
          <h1>{{ detail.title }}</h1>
          <div class="meta">
            {{ detail.author ?? "作者未知" }}
            <span v-if="detail.status"> · {{ detail.status }}</span>
            · {{ getSource(sourceId).name }}
          </div>
          <div class="desc">{{ detail.description || "暂无简介" }}</div>
          <div v-if="detail.tags?.length" class="tags">
            <span v-for="t in detail.tags" :key="t">{{ t }}</span>
          </div>
        </div>
      </div>

      <div class="detail-actions">
        <button class="primary" :disabled="chapters.length === 0" @click="continueReading">
          {{ progress ? `继续阅读（${progress.chapterTitle}）` : "开始阅读" }}
        </button>
        <button @click="toggle">{{ onShelf ? "移出书架" : "加入书架" }}</button>
      </div>

      <div class="chapter-head">
        <strong>章节（{{ chapters.length }}）</strong>
        <button @click="reversed = !reversed">{{ reversed ? "正序" : "倒序" }}</button>
      </div>
      <div v-if="chapters.length === 0" class="empty">
        这个源下暂时没有可读章节（可能只有外链章节，或暂无中文/英文翻译）。
      </div>
      <div v-else class="chapter-list">
        <button
          v-for="c in displayChapters"
          :key="c.id"
          class="chapter-item"
          :class="{ read: progress?.chapterId === c.id }"
          @click="emit('read', c, chapters, detail.title)"
        >
          <span>{{ chapterLabel(c) }}</span>
          <span class="ch-sub">
            <template v-if="c.group">{{ c.group }} · </template>
            <template v-if="c.language">{{ c.language }} · </template>
            <template v-if="c.pageCount">{{ c.pageCount }} 页</template>
          </span>
        </button>
      </div>
    </template>
  </div>
</template>
