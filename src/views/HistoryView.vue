<script setup lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { deleteProgress, store } from "../store";
import { getSource } from "../sources";
import type { Chapter } from "../types";
import CachedImage from "../components/CachedImage.vue";
import EmptyState from "../components/EmptyState.vue";
import Icon from "../components/Icon.vue";

/**
 * 阅读历史（参考图风格）：顶部大标题，
 * 最近阅读 coverflow 横滑（中间大封面、两侧露边缩小变暗、倒影），
 * 下方继续阅读信息 + 黑色大胶囊按钮，再下面是全部历史列表。
 * 数据来自本地进度记录；旧记录缺漫画名/封面/总话数时降级显示。
 */
const emit = defineEmits<{
  open: [sourceId: string, mangaId: string];
  back: [];
  goSearch: [];
  read: [
    sourceId: string,
    mangaId: string,
    mangaTitle: string,
    coverUrl: string | undefined,
    chapter: Chapter,
    chapters: Chapter[],
  ];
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
        title: p.mangaTitle ?? onShelf?.title ?? p.chapterTitle,
        coverUrl: p.coverUrl ?? onShelf?.coverUrl,
        sourceName,
      };
    }),
);
type Item = (typeof items.value)[number];

/** coverflow 只放最近 10 部，全部记录在下方列表里 */
const flowItems = computed(() => items.value.slice(0, 10));
const activeIdx = ref(0);
const active = computed<Item | undefined>(
  () => flowItems.value[Math.min(activeIdx.value, flowItems.value.length - 1)],
);

/** 整体进度百分比：有总话数才算（话内页数有则细化），没有返回 null */
function percent(item: Item): number | null {
  if (!item.chapterTotal || item.chapterIndex == null) return null;
  const inChapter =
    item.pageTotal && item.pageTotal > 0
      ? Math.min(item.pageIndex / item.pageTotal, 1)
      : 0;
  const ratio = (item.chapterIndex + inChapter) / item.chapterTotal;
  return Math.max(0, Math.min(100, Math.round(ratio * 100)));
}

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

/* ---------- coverflow 横滑 ---------- */
const track = ref<HTMLElement | null>(null);
let raf = 0;

/** 按与中心的距离缩放/变暗每张封面，并更新当前项 */
function updateFlow() {
  const el = track.value;
  if (!el) return;
  const center = el.scrollLeft + el.clientWidth / 2;
  let best = 0;
  let bestDist = Infinity;
  Array.from(el.children).forEach((child, i) => {
    const c = child as HTMLElement;
    const dist = Math.abs(c.offsetLeft + c.offsetWidth / 2 - center);
    const ratio = Math.min(dist / Math.max(c.offsetWidth, 1), 1.6);
    const scale = 1 - ratio * 0.16;
    const cover = c.firstElementChild as HTMLElement | null;
    if (cover) {
      cover.style.transform = `scale(${scale.toFixed(3)})`;
      cover.style.filter = `brightness(${(1 - ratio * 0.28).toFixed(3)})`;
      cover.style.opacity = `${(1 - ratio * 0.18).toFixed(3)}`;
    }
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  });
  activeIdx.value = best;
}
function onScroll() {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(updateFlow);
}
function scrollToIdx(i: number, smooth = true) {
  const el = track.value;
  const child = el?.children[i] as HTMLElement | undefined;
  if (!el || !child) return;
  el.scrollTo({
    left: child.offsetLeft + child.offsetWidth / 2 - el.clientWidth / 2,
    behavior: smooth ? "smooth" : "auto",
  });
}
function onSlideClick(i: number, item: Item) {
  if (i !== activeIdx.value) scrollToIdx(i);
  else void continueRead(item);
}
onMounted(() => nextTick(updateFlow));
onActivated(() => nextTick(updateFlow));
watch(
  () => flowItems.value.length,
  () => nextTick(updateFlow),
);

/* ---------- 继续阅读 / 删除 ---------- */
const busyKey = ref("");
const error = ref("");
async function continueRead(item: Item) {
  const key = `${item.sourceId}:${item.mangaId}`;
  if (busyKey.value) return;
  busyKey.value = key;
  error.value = "";
  try {
    const chapters = await getSource(item.sourceId).chapters(item.mangaId);
    const chapter =
      chapters.find((c) => c.id === item.chapterId) ?? chapters[0];
    if (!chapter) throw new Error("这个源下没有可读章节");
    emit("read", item.sourceId, item.mangaId, item.title, item.coverUrl, chapter, chapters);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busyKey.value = "";
  }
}

const confirmDelete = ref(false);
let confirmTimer: ReturnType<typeof setTimeout> | undefined;
function onDelete(item: Item) {
  if (!confirmDelete.value) {
    confirmDelete.value = true;
    clearTimeout(confirmTimer);
    confirmTimer = setTimeout(() => (confirmDelete.value = false), 2600);
    return;
  }
  clearTimeout(confirmTimer);
  confirmDelete.value = false;
  deleteProgress(item.sourceId, item.mangaId);
  nextTick(updateFlow);
}
watch(activeIdx, () => (confirmDelete.value = false));
onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  clearTimeout(confirmTimer);
});
</script>

<template>
  <div class="page">
    <div class="page-head-lg page-head-back">
      <button class="round-btn" aria-label="返回首页" @click="emit('back')">
        <Icon name="back" :size="22" />
      </button>
      <div>
        <h1>阅读历史</h1>
        <p v-if="items.length">{{ items.length }} 条记录 · 接着上次的进度继续看</p>
        <p v-else>读过的漫画会出现在这里</p>
      </div>
    </div>

    <EmptyState
      v-if="items.length === 0"
      icon="history"
      title="还没有阅读记录"
      desc="读过的漫画会出现在这里，方便接着上次的进度继续看"
      action-label="去搜索漫画"
      @action="emit('goSearch')"
    />

    <template v-else>
      <!-- coverflow -->
      <div ref="track" class="history-flow" @scroll.passive="onScroll">
        <button
          v-for="(item, i) in flowItems"
          :key="`${item.sourceId}:${item.mangaId}`"
          class="flow-slide"
          :aria-label="item.title"
          @click="onSlideClick(i, item)"
        >
          <span class="flow-cover">
            <span class="cover-placeholder"><Icon name="book" :size="44" /></span>
            <CachedImage v-if="item.coverUrl" :src="item.coverUrl" :alt="item.title" />
          </span>
        </button>
      </div>

      <div v-if="active" class="history-meta">
        <div class="history-meta-tag">
          <span class="meta-dot"></span>继续阅读
          <span class="meta-time">· {{ timeLabel(active.updatedAt) }}</span>
        </div>
        <div class="history-meta-title">{{ active.title }}</div>
        <div class="history-meta-chapter">{{ active.chapterTitle }}</div>
        <div class="history-meta-sub">
          {{ active.sourceName }} · 第 {{ active.pageIndex + 1 }} 页<template
            v-if="active.pageTotal"
          > / 共 {{ active.pageTotal }} 页</template>
        </div>

        <div v-if="percent(active) != null" class="history-progress">
          <span class="progress-track">
            <span class="progress-fill" :style="{ width: `${percent(active)}%` }"></span>
          </span>
          <span class="progress-label">{{ percent(active) }}%</span>
        </div>

        <div class="history-actions">
          <button
            class="history-continue"
            :disabled="!!busyKey"
            @click="continueRead(active)"
          >
            <Icon name="play" :size="20" />
            {{ busyKey ? "打开中…" : "继续阅读" }}
          </button>
          <button
            class="history-delete"
            :class="{ confirm: confirmDelete }"
            :aria-label="confirmDelete ? '确认删除这条历史' : '删除这条历史'"
            @click="onDelete(active)"
          >
            <template v-if="confirmDelete">确认删除</template>
            <Icon v-else name="trash" :size="21" />
          </button>
        </div>
        <p v-if="error" class="manager-msg history-error">{{ error }}</p>

        <div v-if="flowItems.length > 1" class="carousel-dots history-dots">
          <button
            v-for="(item, i) in flowItems"
            :key="`${item.sourceId}:${item.mangaId}`"
            class="carousel-dot"
            :class="{ active: i === activeIdx }"
            :aria-label="`第 ${i + 1} 部`"
            @click="scrollToIdx(i)"
          ></button>
        </div>
      </div>

      <!-- 全部列表 -->
      <div class="history-list-head">
        <h2>继续阅读</h2>
        <span class="list-head-sub">还没看完的</span>
        <span class="spacer"></span>
        <span class="list-head-count">{{ items.length }} 部</span>
      </div>
      <div class="history-list">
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
    </template>
  </div>
</template>
