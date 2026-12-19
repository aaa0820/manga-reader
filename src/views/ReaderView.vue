<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { resolveImageUrl } from "../platform";
import { getSource } from "../sources";
import { getProgress, setProgress } from "../store";
import type { Chapter } from "../types";
import Icon from "../components/Icon.vue";

const props = defineProps<{
  sourceId: string;
  mangaId: string;
  mangaTitle: string;
  chapter: Chapter;
  chapters: Chapter[];
}>();
const emit = defineEmits<{
  back: [];
  changeChapter: [chapter: Chapter];
}>();

type Mode = "scroll" | "page";
const MODE_KEY = "manga-reader:reader-mode";
const mode = ref<Mode>(
  (localStorage.getItem(MODE_KEY) as Mode | null) === "page" ? "page" : "scroll",
);

const pageUrls = ref<string[]>([]);
const pageIndex = ref(0);
const loading = ref(true);
const error = ref("");
const barsVisible = ref(true);
const scrollRoot = ref<HTMLElement | null>(null);
let observer: IntersectionObserver | null = null;

const chapterIdx = computed(() =>
  props.chapters.findIndex((c) => c.id === props.chapter.id),
);
const prevChapter = computed(() =>
  chapterIdx.value > 0 ? props.chapters[chapterIdx.value - 1] : undefined,
);
const nextChapter = computed(() =>
  chapterIdx.value >= 0 && chapterIdx.value < props.chapters.length - 1
    ? props.chapters[chapterIdx.value + 1]
    : undefined,
);

function chapterLabel(c: Chapter): string {
  const num = c.number ? `第 ${c.number} 话` : "";
  return [num, c.title].filter(Boolean).join(" ") || "无标题章节";
}

async function load() {
  loading.value = true;
  error.value = "";
  pageUrls.value = [];
  try {
    const pages = await getSource(props.sourceId).pages(props.chapter.id, props.mangaId);
    // Tauri 下逐页走 Rust 缓存；浏览器下原样直连
    pageUrls.value = await Promise.all(
      pages.map((p) => resolveImageUrl(p.url, p.headers)),
    );
    const saved = getProgress(props.sourceId, props.mangaId);
    pageIndex.value =
      saved && saved.chapterId === props.chapter.id
        ? Math.min(saved.pageIndex, Math.max(pageUrls.value.length - 1, 0))
        : 0;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
  await nextTick();
  setupObserver();
  if (mode.value === "scroll" && pageIndex.value > 0) {
    scrollRoot.value
      ?.querySelector(`[data-index="${pageIndex.value}"]`)
      ?.scrollIntoView();
  } else {
    window.scrollTo(0, 0);
  }
}

function setupObserver() {
  observer?.disconnect();
  if (mode.value !== "scroll" || !scrollRoot.value) return;
  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          pageIndex.value = Number(
            (entry.target as HTMLElement).dataset.index ?? 0,
          );
        }
      }
    },
    { rootMargin: "-40% 0px -55% 0px" },
  );
  scrollRoot.value
    .querySelectorAll("[data-index]")
    .forEach((el) => observer?.observe(el));
}

function setMode(m: Mode) {
  mode.value = m;
  localStorage.setItem(MODE_KEY, m);
  nextTick(() => {
    setupObserver();
    if (m === "scroll" && pageIndex.value > 0) {
      scrollRoot.value
        ?.querySelector(`[data-index="${pageIndex.value}"]`)
        ?.scrollIntoView();
    } else {
      window.scrollTo(0, 0);
    }
  });
}

function toggleMode() {
  setMode(mode.value === "scroll" ? "page" : "scroll");
}

function turnPage(delta: number) {
  const next = pageIndex.value + delta;
  if (next < 0) {
    if (prevChapter.value) emit("changeChapter", prevChapter.value);
    return;
  }
  if (next >= pageUrls.value.length) {
    if (nextChapter.value) emit("changeChapter", nextChapter.value);
    return;
  }
  pageIndex.value = next;
  window.scrollTo(0, 0);
}

/** 翻页模式：左/右三分之一翻页，中间切换工具栏。滚动模式：点按切换工具栏。 */
function onReaderClick(e: MouseEvent) {
  if (mode.value === "page") {
    const x = e.clientX / window.innerWidth;
    if (x < 0.33) return turnPage(-1);
    if (x > 0.67) return turnPage(1);
  }
  barsVisible.value = !barsVisible.value;
}

function seekTo(value: number) {
  const idx = Math.min(Math.max(value - 1, 0), pageUrls.value.length - 1);
  pageIndex.value = idx;
  if (mode.value === "scroll") {
    scrollRoot.value
      ?.querySelector(`[data-index="${idx}"]`)
      ?.scrollIntoView();
  }
}

function onKeydown(e: KeyboardEvent) {
  if (mode.value !== "page") return;
  if (e.key === "ArrowRight" || e.key === " ") turnPage(1);
  if (e.key === "ArrowLeft") turnPage(-1);
}

watch(pageIndex, (idx) => {
  setProgress({
    sourceId: props.sourceId,
    mangaId: props.mangaId,
    chapterId: props.chapter.id,
    chapterTitle: chapterLabel(props.chapter),
    pageIndex: idx,
  });
});

watch(() => props.chapter.id, load);

onMounted(() => {
  load();
  window.addEventListener("keydown", onKeydown);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  window.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <div class="reader">
    <div class="reader-bar top" :class="{ 'hidden-top': !barsVisible }">
      <button class="icon-btn" aria-label="返回" @click="emit('back')">
        <Icon name="back" :size="23" />
      </button>
      <div class="r-titles">
        <div class="r-manga">{{ mangaTitle }}</div>
        <div class="r-chapter">{{ chapterLabel(chapter) }}</div>
      </div>
      <button class="mode-btn" @click="toggleMode">
        <Icon :name="mode === 'scroll' ? 'page' : 'scroll'" :size="17" />
        {{ mode === "scroll" ? "左右翻页" : "上下滚动" }}
      </button>
    </div>

    <div v-if="loading" class="reader-state">
      <div class="spinner" style="margin: 0 auto 16px"></div>
      加载图片中…
    </div>
    <div v-else-if="error" class="reader-state">
      <p>这一话加载失败：{{ error }}</p>
      <button class="btn-tonal" @click="load">重试</button>
    </div>

    <template v-else>
      <div
        v-if="mode === 'scroll'"
        ref="scrollRoot"
        class="reader-scroll"
        @click="onReaderClick"
      >
        <img
          v-for="(url, i) in pageUrls"
          :key="i"
          :src="url"
          :data-index="i"
          :alt="`第 ${i + 1} 页`"
          :loading="i < 3 ? 'eager' : 'lazy'"
        />
      </div>
      <div v-else class="reader-page" @click="onReaderClick">
        <img :src="pageUrls[pageIndex]" :alt="`第 ${pageIndex + 1} 页`" />
      </div>

      <div class="reader-bar bottom" :class="{ 'hidden-bottom': !barsVisible }">
        <button
          class="icon-btn"
          aria-label="上一话"
          :disabled="!prevChapter"
          @click="prevChapter && emit('changeChapter', prevChapter)"
        >
          <Icon name="prev" :size="22" />
        </button>
        <span class="page-label">{{ pageIndex + 1 }} / {{ pageUrls.length }}</span>
        <input
          class="reader-slider"
          type="range"
          min="1"
          :max="Math.max(pageUrls.length, 1)"
          :value="pageIndex + 1"
          aria-label="阅读进度"
          @input="seekTo(Number(($event.target as HTMLInputElement).value))"
        />
        <button
          class="icon-btn"
          aria-label="下一话"
          :disabled="!nextChapter"
          @click="nextChapter && emit('changeChapter', nextChapter)"
        >
          <Icon name="next" :size="22" />
        </button>
      </div>
    </template>
  </div>
</template>
