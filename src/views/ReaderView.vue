<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { resolveImageUrl } from "../platform";
import { getSource } from "../sources";
import { getProgress, setProgress, settings, updateSettings } from "../store";
import ReaderSettings from "../components/ReaderSettings.vue";
import { registerBackHandler } from "../back";
import type { Chapter } from "../types";
import Icon from "../components/Icon.vue";

const props = defineProps<{
  sourceId: string;
  mangaId: string;
  mangaTitle: string;
  chapter: Chapter;
  chapters: Chapter[];
  coverUrl?: string;
}>();
const emit = defineEmits<{
  back: [];
  changeChapter: [chapter: Chapter];
}>();

type Mode = "scroll" | "page";
// 阅读模式来自阅读设置（默认模式），阅读器内切换也会写回设置
const mode = computed<Mode>(() => settings.readerMode);
const showSettings = ref(false);
// 设置面板打开时，返回键先关面板
let unregisterSettings: (() => void) | undefined;
watch(showSettings, (open) => {
  unregisterSettings?.();
  unregisterSettings = open
    ? registerBackHandler(() => { showSettings.value = false; return true; })
    : undefined;
});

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
  updateSettings({ readerMode: m });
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

/** 进度滑杆填充比例（主色段） */
const sliderPercent = computed(() =>
  pageUrls.value.length > 1
    ? (pageIndex.value / (pageUrls.value.length - 1)) * 100
    : 100,
);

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

/**
 * 翻页模式：左/右三分之一翻页（方向按设置：右→左时点左侧下一页），
 * 中间切换工具栏；点击翻页关闭时点按只切换工具栏。滚动模式同理。
 */
function onReaderClick(e: MouseEvent) {
  if (showSettings.value) return;
  if (mode.value === "page" && settings.tapToTurn) {
    const x = e.clientX / window.innerWidth;
    const rtl = settings.pageDirection === "rtl";
    if (x < 0.33) return turnPage(rtl ? 1 : -1);
    if (x > 0.67) return turnPage(rtl ? -1 : 1);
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
  const rtl = settings.pageDirection === "rtl";
  // 音量键翻页：前端能捕获到才生效（部分安卓 WebView 会先被系统拦截）
  if (settings.volumeKeyTurn &&
      ["AudioVolumeDown", "VolumeDown", "AudioVolumeUp", "VolumeUp"].includes(e.key)) {
    e.preventDefault();
    const delta = e.key.endsWith("Down") ? 1 : -1;
    if (mode.value === "page") turnPage(delta);
    else window.scrollBy({ top: delta * window.innerHeight * 0.85, behavior: "smooth" });
    return;
  }
  if (mode.value !== "page") return;
  if (e.key === " " || e.key === "PageDown") turnPage(1);
  else if (e.key === "PageUp") turnPage(-1);
  else if (e.key === "ArrowRight") turnPage(rtl ? -1 : 1);
  else if (e.key === "ArrowLeft") turnPage(rtl ? 1 : -1);
}

watch([pageIndex, pageUrls], ([idx]) => {
  if (!pageUrls.value.length) return;
  setProgress({
    sourceId: props.sourceId,
    mangaId: props.mangaId,
    chapterId: props.chapter.id,
    chapterTitle: chapterLabel(props.chapter),
    pageIndex: idx,
    mangaTitle: props.mangaTitle,
    coverUrl: props.coverUrl,
    chapterIndex: chapterIdx.value >= 0 ? chapterIdx.value : undefined,
    chapterTotal: props.chapters.length || undefined,
    pageTotal: pageUrls.value.length || undefined,
  });
});

/** 预加载：提前解码当前页之后的 N 页（Tauri 下图片已全量缓存到本地）。 */
const preloaded = new Set<string>();
function preload() {
  const n = settings.preloadPages;
  for (let i = pageIndex.value + 1; i <= pageIndex.value + n && i < pageUrls.value.length; i++) {
    const url = pageUrls.value[i];
    if (!url || preloaded.has(url)) continue;
    preloaded.add(url);
    const img = new Image();
    img.src = url;
    img.decode?.().catch(() => {});
  }
}
watch([pageIndex, pageUrls, () => settings.preloadPages], preload);

/* 保持屏幕常亮：WakeLock API，WebView 不支持时静默失效 */
let wakeLock: { release: () => Promise<void> } | null = null;
async function syncWakeLock() {
  try {
    if (settings.keepScreenOn && document.visibilityState === "visible" && !wakeLock) {
      const nav = navigator as Navigator & {
        wakeLock?: { request: (t: string) => Promise<{ release: () => Promise<void> }> };
      };
      wakeLock = (await nav.wakeLock?.request("screen")) ?? null;
    } else if (!settings.keepScreenOn && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    wakeLock = null;
  }
}
watch(() => settings.keepScreenOn, syncWakeLock);
function onVisibility() {
  if (document.visibilityState === "visible") {
    wakeLock = null; // 切后台后锁会被系统释放，回来重新申请
    syncWakeLock();
  }
}

watch(mode, (m) => {
  nextTick(() => {
    setupObserver();
    if (m === "scroll" && pageIndex.value > 0) {
      scrollRoot.value
        ?.querySelector(`[data-index="${pageIndex.value}"]`)
        ?.scrollIntoView();
    } else if (m === "page") {
      window.scrollTo(0, 0);
    }
  });
});

watch(() => props.chapter.id, load);

onMounted(() => {
  load();
  window.addEventListener("keydown", onKeydown);
  document.addEventListener("visibilitychange", onVisibility);
  syncWakeLock();
});
onBeforeUnmount(() => {
  observer?.disconnect();
  window.removeEventListener("keydown", onKeydown);
  document.removeEventListener("visibilitychange", onVisibility);
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  unregisterSettings?.();
});
</script>

<template>
  <div class="reader">
    <div class="reader-bar top" :class="{ 'hidden-top': !barsVisible }">
      <button class="reader-round-btn" aria-label="返回" @click="emit('back')">
        <Icon name="back" :size="22" />
      </button>
      <div class="r-titles">
        <div class="r-manga">{{ mangaTitle }}</div>
        <div class="r-chapter">{{ chapterLabel(chapter) }}</div>
      </div>
      <button
        class="reader-round-btn"
        :aria-label="mode === 'scroll' ? '切换到左右翻页' : '切换到上下滚动'"
        :title="mode === 'scroll' ? '左右翻页' : '上下滚动'"
        @click="toggleMode"
      >
        <Icon :name="mode === 'scroll' ? 'page' : 'scroll'" :size="20" />
      </button>
      <button class="reader-round-btn" aria-label="阅读设置"
        @click="showSettings = !showSettings; barsVisible = true">
        <Icon name="settings" :size="20" />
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
        :style="{ gap: `${settings.pageGap}px` }"
        @click="onReaderClick"
      >
        <img
          v-for="(url, i) in pageUrls"
          :key="i"
          :src="url"
          :data-index="i"
          :alt="`第 ${i + 1} 页`"
          :loading="i <= pageIndex + settings.preloadPages ? 'eager' : 'lazy'"
        />
      </div>
      <div v-else class="reader-page" @click="onReaderClick">
        <img :src="pageUrls[pageIndex]" :alt="`第 ${pageIndex + 1} 页`" />
      </div>

      <div class="reader-bar bottom" :class="{ 'hidden-bottom': !barsVisible }">
        <div class="reader-bottom-row">
          <button
            class="reader-round-btn"
            aria-label="上一话"
            :disabled="!prevChapter"
            @click="prevChapter && emit('changeChapter', prevChapter)"
          >
            <Icon name="prev" :size="21" />
          </button>
          <span class="page-label">{{ pageIndex + 1 }} / {{ pageUrls.length }}</span>
          <input
            class="reader-slider"
            type="range"
            min="1"
            :max="Math.max(pageUrls.length, 1)"
            :value="pageIndex + 1"
            :style="{
              background: `linear-gradient(to right, var(--primary) ${sliderPercent}%, rgba(255,255,255,0.28) ${sliderPercent}%)`,
            }"
            aria-label="阅读进度"
            @input="seekTo(Number(($event.target as HTMLInputElement).value))"
          />
          <button
            class="reader-round-btn"
            aria-label="下一话"
            :disabled="!nextChapter"
            @click="nextChapter && emit('changeChapter', nextChapter)"
          >
            <Icon name="next" :size="21" />
          </button>
        </div>
        <div class="reader-quick-row">
          <div class="reader-chip" role="group" aria-label="阅读模式">
            <button :class="{ active: mode === 'scroll' }" @click="setMode('scroll')">
              上下滚动
            </button>
            <button :class="{ active: mode === 'page' }" @click="setMode('page')">
              左右翻页
            </button>
          </div>
          <div class="reader-chip" role="group" aria-label="翻页方向">
            <button
              :class="{ active: settings.pageDirection === 'ltr' }"
              @click="updateSettings({ pageDirection: 'ltr' })"
            >
              左→右
            </button>
            <button
              :class="{ active: settings.pageDirection === 'rtl' }"
              @click="updateSettings({ pageDirection: 'rtl' })"
            >
              右→左
            </button>
          </div>
        </div>
      </div>
    </template>

    <div v-if="showSettings" class="reader-settings-mask" @click="showSettings = false">
      <div class="reader-settings-panel" @click.stop>
        <div class="reader-settings-grip" aria-hidden="true"></div>
        <div class="reader-settings-head">
          <span>阅读设置</span>
          <button class="reader-round-btn small" aria-label="关闭" @click="showSettings = false">
            <Icon name="x" :size="18" />
          </button>
        </div>
        <ReaderSettings />
      </div>
    </div>
  </div>
</template>
