<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { resolveImageUrl } from "../platform";
import { getSource } from "../sources";
import { getProgress, setProgress } from "../store";
import type { Chapter } from "../types";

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
    const pages = await getSource(props.sourceId).pages(props.chapter.id);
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
  nextTick(setupObserver);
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

function onPageClick(e: MouseEvent) {
  const x = e.clientX / window.innerWidth;
  if (x < 0.35) turnPage(-1);
  else if (x > 0.65) turnPage(1);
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
    <div class="reader-bar">
      <button @click="emit('back')">← 返回</button>
      <div class="r-title">{{ mangaTitle }} · {{ chapterLabel(chapter) }}</div>
      <button :class="{ active: mode === 'scroll' }" @click="setMode('scroll')">上下滚动</button>
      <button :class="{ active: mode === 'page' }" @click="setMode('page')">左右翻页</button>
    </div>

    <div v-if="loading" class="loading">加载图片中…</div>
    <div v-else-if="error" class="error-box">
      <p>这一话加载失败：{{ error }}</p>
      <button @click="load">重试</button>
    </div>
    <template v-else>
      <div v-if="mode === 'scroll'" ref="scrollRoot" class="reader-scroll">
        <img
          v-for="(url, i) in pageUrls"
          :key="i"
          :src="url"
          :data-index="i"
          :alt="`第 ${i + 1} 页`"
          :loading="i < 3 ? 'eager' : 'lazy'"
        />
      </div>
      <div v-else class="reader-page" @click="onPageClick">
        <img :src="pageUrls[pageIndex]" :alt="`第 ${pageIndex + 1} 页`" />
      </div>

      <div class="reader-foot">
        <button :disabled="!prevChapter" @click="prevChapter && emit('changeChapter', prevChapter)">
          上一话
        </button>
        <span>{{ pageIndex + 1 }} / {{ pageUrls.length }} 页</span>
        <button :disabled="!nextChapter" @click="nextChapter && emit('changeChapter', nextChapter)">
          下一话
        </button>
      </div>
    </template>
  </div>
</template>
