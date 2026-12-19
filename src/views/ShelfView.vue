<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from "vue";
import { getProgress, settings, store, toggleShelf, updateSettings } from "../store";
import { resolveImageUrl } from "../platform";
import { getSource } from "../sources";
import type { Chapter, ShelfItem } from "../types";
import MangaCard from "../components/MangaCard.vue";
import CachedImage from "../components/CachedImage.vue";
import EmptyState from "../components/EmptyState.vue";
import Icon from "../components/Icon.vue";

const emit = defineEmits<{
  open: [sourceId: string, mangaId: string];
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

function progressBadge(sourceId: string, mangaId: string): string | undefined {
  const p = getProgress(sourceId, mangaId);
  return p ? p.chapterTitle : undefined;
}

function progressText(item: ShelfItem): string {
  const p = getProgress(item.sourceId, item.mangaId);
  if (!p) return "还没开始读";
  const page = p.pageTotal ? ` · 第 ${p.pageIndex + 1}/${p.pageTotal} 页` : "";
  return `读到 ${p.chapterTitle}${page}`;
}

function progressPercent(item: ShelfItem): number | undefined {
  const p = getProgress(item.sourceId, item.mangaId);
  if (!p?.chapterTotal || p.chapterIndex === undefined) return undefined;
  return Math.min(100, Math.round(((p.chapterIndex + 1) / p.chapterTotal) * 100));
}

/** 分类筛选：all 全部 / none 未分类 / 分类 id */
const activeCategory = ref<string>("all");
const filteredShelf = computed(() => {
  if (activeCategory.value === "all") return sortedShelf.value;
  if (activeCategory.value === "none") {
    return sortedShelf.value.filter((i) => !i.categoryIds?.length);
  }
  return sortedShelf.value.filter((i) =>
    i.categoryIds?.includes(activeCategory.value),
  );
});
function categoryCount(id: string): number {
  if (id === "all") return store.shelf.length;
  if (id === "none") return store.shelf.filter((i) => !i.categoryIds?.length).length;
  return store.shelf.filter((i) => i.categoryIds?.includes(id)).length;
}

/** 书架排序（设置页可调）：最近添加 / 最近阅读 / 名称 */
const sortedShelf = computed(() => {
  const list = [...store.shelf];
  if (settings.shelfSort === "title") {
    list.sort((a, b) => a.title.localeCompare(b.title, "zh"));
  } else if (settings.shelfSort === "recent") {
    const at = (i: (typeof list)[number]) =>
      getProgress(i.sourceId, i.mangaId)?.updatedAt ?? i.addedAt;
    list.sort((a, b) => at(b) - at(a));
  } else {
    list.sort((a, b) => b.addedAt - a.addedAt);
  }
  return list;
});

function sourceName(id: string): string {
  try {
    return getSource(id).name;
  } catch {
    return id;
  }
}

/* ---------- 布局切换（网格 / 3D 立体 / 双排流动，参考 AzukiReader-Next） ---------- */
const layouts = [
  { id: "grid", label: "网格" },
  { id: "coverflow", label: "3D 立体" },
  { id: "flow", label: "双排流动" },
] as const;

/* ---------- 3D 立体：居中大封面 + 两侧景深，无限循环 ---------- */
const cfIndex = ref(0);
watch(activeCategory, () => (cfIndex.value = 0));
watch(
  () => filteredShelf.value.length,
  (n) => {
    if (cfIndex.value >= n) cfIndex.value = Math.max(0, n - 1);
  },
);

const cfCurrent = computed(() => filteredShelf.value[cfIndex.value]);

/* 当前封面主色 -> 整页背景晕染；取色失败回退风格色（--primary-rgb） */
const cfRgb = ref<string>("");
const cfRgbPrev = ref<string>("");
const colorCache = new Map<string, string>();
let colorToken = 0;
async function extractCoverColor(item: ShelfItem | undefined) {
  const mine = ++colorToken;
  if (!item?.coverUrl) { cfRgbPrev.value = cfRgb.value; cfRgb.value = ""; return; }
  const cached = colorCache.get(item.coverUrl);
  if (cached !== undefined) {
    cfRgbPrev.value = cfRgb.value; cfRgb.value = cached; return;
  }
  try {
    const url = await resolveImageUrl(item.coverUrl);
    const img = new Image();
    img.crossOrigin = "anonymous";
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("cover load failed"));
      img.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = 24; canvas.height = 32;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("no 2d context");
    ctx.drawImage(img, 0, 0, 24, 32);
    const data = ctx.getImageData(0, 0, 24, 32).data; // 跨域污染时抛错 -> 回退
    let r = 0, g = 0, b = 0, w = 0;
    for (let i = 0; i < data.length; i += 4) {
      const [pr, pg, pb, pa] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
      if (pa < 200) continue;
      const max = Math.max(pr, pg, pb), min = Math.min(pr, pg, pb);
      const sat = max === 0 ? 0 : (max - min) / max;
      const weight = 0.25 + sat * 2; // 偏向鲜艳像素，避免被白底/黑字拉灰
      r += pr * weight; g += pg * weight; b += pb * weight; w += weight;
    }
    if (!w) throw new Error("no pixels");
    const rgb = `${Math.round(r / w)}, ${Math.round(g / w)}, ${Math.round(b / w)}`;
    colorCache.set(item.coverUrl, rgb);
    if (mine === colorToken) { cfRgbPrev.value = cfRgb.value; cfRgb.value = rgb; }
  } catch {
    colorCache.set(item.coverUrl, "");
    if (mine === colorToken) { cfRgbPrev.value = cfRgb.value; cfRgb.value = ""; }
  }
}
watch(cfCurrent, (item) => void extractCoverColor(item), { immediate: true });
function cfBgStyle(rgb: string) {
  const c = rgb || "var(--primary-rgb)";
  return {
    "--cf-rgb": c,
    background:
      `radial-gradient(120% 55% at 50% 0%, rgba(${c}, 0.5), rgba(${c}, 0) 70%),` +
      `linear-gradient(180deg, rgba(${c}, 0.38) 0%, rgba(${c}, 0.14) 42%, rgba(var(--bg-rgb), 0) 78%)`,
  };
}

/* 顶部/底部「更多」菜单（布局切换、排序、详情、移出书架） */
const openMenu = ref<"" | "top" | "book">("");
function pickLayout(id: "grid" | "coverflow" | "flow") {
  updateSettings({ shelfLayout: id });
  openMenu.value = "";
}
function pickSort(id: "added" | "recent" | "title") {
  updateSettings({ shelfSort: id });
  openMenu.value = "";
}
function removeCurrent() {
  const item = cfCurrent.value;
  openMenu.value = "";
  if (item) toggleShelf(item);
}
/* 全部藏书展开区：点按切换，上滑展开 / 下滑收起 */
const cfListOpen = ref(false);
let cfListTouchY: number | null = null;
function onCfListTouchStart(e: TouchEvent) {
  cfListTouchY = e.touches[0]?.clientY ?? null;
}
function onCfListTouchEnd(e: TouchEvent) {
  if (cfListTouchY === null) return;
  const endY = e.changedTouches[0]?.clientY ?? cfListTouchY;
  if (cfListTouchY - endY > 36) cfListOpen.value = true;
  else if (endY - cfListTouchY > 36) cfListOpen.value = false;
  cfListTouchY = null;
}

/** 指示点窗口：最多 7 个，当前居中滑动 */
const cfDots = computed(() => {
  const n = filteredShelf.value.length;
  if (n <= 7) return Array.from({ length: n }, (_, i) => i);
  const start = Math.min(Math.max(0, cfIndex.value - 3), n - 7);
  return Array.from({ length: 7 }, (_, i) => start + i);
});

/** 只渲染居中 ±3 本；数量多时首尾循环，少时不重复同一本 */
const cfEntries = computed(() => {
  const list = filteredShelf.value;
  const n = list.length;
  if (!n) return [];
  const entries: { item: ShelfItem; offset: number; index: number }[] = [];
  if (n <= 7) {
    list.forEach((item, index) =>
      entries.push({ item, index, offset: index - cfIndex.value }),
    );
  } else {
    for (let offset = -3; offset <= 3; offset++) {
      const index = (cfIndex.value + offset + n) % n;
      entries.push({ item: list[index], index, offset });
    }
  }
  return entries;
});

function cfGo(delta: number) {
  const n = filteredShelf.value.length;
  if (n < 2) return;
  cfIndex.value = (cfIndex.value + delta + n) % n;
}

function cfStyle(offset: number) {
  const abs = Math.abs(offset);
  return {
    transform:
      `translate(-50%, -50%) translateX(${offset * 58}%) ` +
      `translateZ(${-abs * 130}px) rotateY(${offset * -32}deg) scale(${1 - abs * 0.07})`,
    zIndex: 10 - abs,
    opacity: abs >= 3 ? 0.45 : 1 - abs * 0.16,
  };
}

/* 横滑切换：拖动跟手位移，松手过阈值翻一本，拖动后抑制 click */
const dragX = ref(0);
const cfDragging = ref(false);
let dragStartX: number | null = null;
let dragMoved = false;
function onCfPointerDown(e: PointerEvent) {
  dragStartX = e.clientX;
  dragMoved = false;
  dragX.value = 0;
  cfDragging.value = true;
}
function onCfPointerMove(e: PointerEvent) {
  if (dragStartX === null) return;
  dragX.value = e.clientX - dragStartX;
  if (Math.abs(dragX.value) > 8) dragMoved = true;
}
function onCfPointerUp() {
  if (dragStartX === null) return;
  if (dragX.value <= -48) cfGo(1);
  else if (dragX.value >= 48) cfGo(-1);
  dragStartX = null;
  dragX.value = 0;
  cfDragging.value = false;
}
function onCfCardClick(index: number, offset: number) {
  if (dragMoved) return;
  const item = filteredShelf.value[index];
  if (!item) return;
  if (offset === 0) emit("open", item.sourceId, item.mangaId);
  else cfIndex.value = index;
}

/* 继续阅读：有进度直达阅读器（同历史页），没进度进详情选话 */
const busyKey = ref("");
const readError = ref("");
async function continueRead(item: ShelfItem) {
  const p = getProgress(item.sourceId, item.mangaId);
  if (!p) {
    emit("open", item.sourceId, item.mangaId);
    return;
  }
  const key = `${item.sourceId}:${item.mangaId}`;
  if (busyKey.value) return;
  busyKey.value = key;
  readError.value = "";
  try {
    const chapters = await getSource(item.sourceId).chapters(item.mangaId);
    const chapter = chapters.find((c) => c.id === p.chapterId) ?? chapters[0];
    if (!chapter) throw new Error("这个源下没有可读章节");
    emit("read", item.sourceId, item.mangaId, item.title, item.coverUrl, chapter, chapters);
  } catch (e) {
    readError.value = e instanceof Error ? e.message : String(e);
  } finally {
    busyKey.value = "";
  }
}

/* ---------- 双排流动：上下两排反向匀速无缝滚动 ---------- */
/** 每排封面序列：奇偶分排、封顶 20 本、不足 8 本重复补齐撑满宽度 */
function flowSequence(parity: number): ShelfItem[] {
  const list = filteredShelf.value;
  let row = list.filter((_, i) => i % 2 === parity).slice(0, 20);
  if (!row.length) row = list.slice(0, 1);
  const seq: ShelfItem[] = [];
  while (seq.length < 8 && row.length) seq.push(...row);
  return seq.slice(0, Math.max(8, row.length));
}
const flowRowA = computed(() => flowSequence(0));
const flowRowB = computed(() => flowSequence(1));
function flowDuration(seq: ShelfItem[]): string {
  return `${Math.max(28, seq.length * 4.5)}s`;
}

/* 动画暂停：触摸/悬停、页面切走（KeepAlive 停用）、App 进后台 */
const flowTouchPaused = ref(false);
const pageActive = ref(true);
const docVisible = ref(typeof document === "undefined" || !document.hidden);
const flowPaused = computed(
  () => flowTouchPaused.value || !pageActive.value || !docVisible.value,
);
/* 3D 动态（浮动/光泽/光晕）暂停：切走页面、App 进后台、拖动中 */
const cfAnimPaused = computed(
  () => cfDragging.value || !pageActive.value || !docVisible.value,
);
function onVisibility() {
  docVisible.value = !document.hidden;
}
onMounted(() => document.addEventListener("visibilitychange", onVisibility));
onBeforeUnmount(() => document.removeEventListener("visibilitychange", onVisibility));
onActivated(() => (pageActive.value = true));
onDeactivated(() => (pageActive.value = false));
</script>

<template>
  <div class="page" :class="{ 'shelf-page-cf': settings.shelfLayout === 'coverflow' && store.shelf.length, 'shelf-anim-paused': cfAnimPaused }">
    <!-- 3D 布局：当前封面主色晕染整页，切换书籍交叉淡入 -->
    <template v-if="settings.shelfLayout === 'coverflow' && store.shelf.length">
      <div v-if="cfRgbPrev" class="shelf-cf-bg" :style="cfBgStyle(cfRgbPrev)"></div>
      <div :key="cfRgb" class="shelf-cf-bg shelf-cf-bg-in" :style="cfBgStyle(cfRgb)"></div>
    </template>

    <div
      v-if="settings.shelfLayout === 'coverflow' && store.shelf.length"
      class="shelf-cf-head"
    >
      <h1>书架</h1>
      <div class="shelf-cf-head-actions">
        <button class="shelf-round-btn" aria-label="搜索漫画" @click="emit('goSearch')">
          <Icon name="search" :size="23" />
        </button>
        <div class="shelf-menu-wrap">
          <button
            class="shelf-round-btn" aria-label="更多"
            @click="openMenu = openMenu === 'top' ? '' : 'top'"
          >
            <Icon name="moreVertical" :size="23" />
          </button>
          <div v-if="openMenu === 'top'" class="shelf-menu">
            <button @click="pickLayout('grid')">网格布局</button>
            <button @click="pickLayout('flow')">双排流动</button>
            <div class="shelf-menu-sep"></div>
            <button @click="pickSort('added')">按最近添加</button>
            <button @click="pickSort('recent')">按最近阅读</button>
            <button @click="pickSort('title')">按名称</button>
          </div>
        </div>
      </div>
    </div>

    <div v-else class="page-head-lg">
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

    <template v-else>
      <div v-if="settings.shelfLayout !== 'coverflow'" class="shelf-toolbar">
        <div class="segmented shelf-layout-switch" role="tablist" aria-label="书架布局">
          <button
            v-for="l in layouts"
            :key="l.id"
            role="tab"
            :aria-selected="settings.shelfLayout === l.id"
            :class="{ active: settings.shelfLayout === l.id }"
            @click="updateSettings({ shelfLayout: l.id })"
          >{{ l.label }}</button>
        </div>
      </div>

      <div v-if="store.categories.length" class="chip-row shelf-cat-row">
        <button class="chip" :class="{ active: activeCategory === 'all' }"
          @click="activeCategory = 'all'">全部 {{ categoryCount('all') }}</button>
        <button
          v-for="c in store.categories" :key="c.id"
          class="chip" :class="{ active: activeCategory === c.id }"
          @click="activeCategory = c.id"
        >{{ c.name }} {{ categoryCount(c.id) }}</button>
        <button class="chip" :class="{ active: activeCategory === 'none' }"
          @click="activeCategory = 'none'">未分类 {{ categoryCount('none') }}</button>
      </div>

      <EmptyState
        v-if="filteredShelf.length === 0"
        icon="book"
        title="这个分类还没有漫画"
        desc="在漫画详情页可以把已收藏的漫画归到分类里"
      />

      <!-- 网格 -->
      <div
        v-else-if="settings.shelfLayout === 'grid'"
        class="manga-grid"
        :style="settings.shelfColumns ? { gridTemplateColumns: `repeat(${settings.shelfColumns}, 1fr)` } : undefined"
      >
        <MangaCard
          v-for="item in filteredShelf"
          :key="`${item.sourceId}:${item.mangaId}`"
          :title="item.title"
          :cover-url="item.coverUrl"
          :sub="sourceName(item.sourceId)"
          :badge="settings.shelfShowProgress ? progressBadge(item.sourceId, item.mangaId) : undefined"
          @open="emit('open', item.sourceId, item.mangaId)"
        />
      </div>

      <!-- 3D 立体 -->
      <div v-else-if="settings.shelfLayout === 'coverflow'" class="shelf-cf">
        <div
          class="shelf-cf-stage"
          tabindex="0"
          aria-label="3D 书架，左右滑动切换，点中间封面打开"
          @pointerdown="onCfPointerDown"
          @pointermove="onCfPointerMove"
          @pointerup="onCfPointerUp"
          @pointercancel="onCfPointerUp"
          @keydown.left="cfGo(-1)"
          @keydown.right="cfGo(1)"
        >
          <div
            class="shelf-cf-inner"
            :class="{ dragging: cfDragging }"
            :style="{ transform: `translateX(${dragX * 0.35}px)` }"
          >
            <button
              v-for="e in cfEntries"
              :key="`${e.item.sourceId}:${e.item.mangaId}`"
              class="shelf-cf-card"
              :class="{ center: e.offset === 0 }"
              :style="cfStyle(e.offset)"
              :aria-label="e.item.title"
              @click="onCfCardClick(e.index, e.offset)"
            >
              <span class="shelf-cf-cover">
                <CachedImage
                  :src="e.item.coverUrl"
                  :alt="e.item.title"
                  :loading="e.offset === 0 ? 'eager' : 'lazy'"
                />
                <span v-if="!e.item.coverUrl" class="shelf-cover-fallback">
                  <Icon name="book" :size="40" />
                </span>
                <span class="shelf-cf-shine" aria-hidden="true"></span>
              </span>
            </button>
          </div>
        </div>

        <div v-if="cfCurrent" class="shelf-cf-info">
          <h2 :key="`t-${cfIndex}`" class="shelf-cf-info-in">{{ cfCurrent.title }}</h2>
          <p :key="`p-${cfIndex}`" class="shelf-cf-info-in shelf-cf-info-in-delay">
            {{ sourceName(cfCurrent.sourceId) }} ·
            {{ progressPercent(cfCurrent) !== undefined
              ? `已读 ${progressPercent(cfCurrent)}%`
              : progressText(cfCurrent) }}
          </p>
          <div class="shelf-cf-actions">
            <button
              class="shelf-cf-read"
              :disabled="busyKey !== ''"
              @click="continueRead(cfCurrent)"
            >
              <Icon name="bookOpen" :size="20" />
              {{ busyKey ? "加载中…" : getProgress(cfCurrent.sourceId, cfCurrent.mangaId) ? "继续阅读" : "开始阅读" }}
            </button>
            <div class="shelf-menu-wrap">
              <button
                class="shelf-round-btn" aria-label="这本书的更多操作"
                @click="openMenu = openMenu === 'book' ? '' : 'book'"
              >
                <Icon name="moreHorizontal" :size="23" />
              </button>
              <div v-if="openMenu === 'book'" class="shelf-menu shelf-menu-up">
                <button @click="openMenu = ''; emit('open', cfCurrent.sourceId, cfCurrent.mangaId)">查看详情</button>
                <button class="danger" @click="removeCurrent">移出书架</button>
              </div>
            </div>
          </div>
          <p v-if="readError" class="shelf-read-error">{{ readError }}</p>
          <div class="shelf-cf-dots" aria-hidden="true">
            <span
              v-for="i in cfDots" :key="i"
              :class="{ active: i === cfIndex }"
            ></span>
          </div>
        </div>

        <!-- 全部藏书：上滑/点展开露出列表，页面滚动浏览 -->
        <div class="shelf-cf-all">
          <button
            class="shelf-cf-all-head"
            :aria-expanded="cfListOpen"
            @click="cfListOpen = !cfListOpen"
            @touchstart.passive="onCfListTouchStart"
            @touchend.passive="onCfListTouchEnd"
          >
            <Icon name="bookOpen" :size="21" />
            <span>全部藏书</span>
            <span class="shelf-cf-all-count">{{ filteredShelf.length }}</span>
            <Icon :name="cfListOpen ? 'chevronDown' : 'chevronUp'" :size="20" />
          </button>
          <div class="shelf-cf-all-body" :class="{ open: cfListOpen }">
            <div class="shelf-cf-all-inner">
              <div class="shelf-list">
                <button
                  v-for="(item, i) in filteredShelf"
                  :key="`${item.sourceId}:${item.mangaId}`"
                  class="shelf-list-row"
                  :class="{ current: i === cfIndex }"
                  @click="emit('open', item.sourceId, item.mangaId)"
                >
                  <span class="shelf-list-cover">
                    <CachedImage :src="item.coverUrl" :alt="item.title" />
                    <span v-if="!item.coverUrl" class="shelf-cover-fallback">
                      <Icon name="book" :size="22" />
                    </span>
                  </span>
                  <span class="shelf-list-main">
                    <span class="shelf-list-title">{{ item.title }}</span>
                    <small>
                      {{ sourceName(item.sourceId) }} ·
                      {{ progressPercent(item) !== undefined
                        ? `已读 ${progressPercent(item)}%`
                        : progressText(item) }}
                    </small>
                    <span
                      v-if="settings.shelfShowProgress && progressPercent(item) !== undefined"
                      class="shelf-progress-bar"
                    >
                      <span :style="{ width: `${progressPercent(item)}%` }"></span>
                    </span>
                  </span>
                  <span v-if="i === cfIndex" class="shelf-list-current">正在看</span>
                  <Icon v-else name="chevronRight" :size="18" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 双排流动 + 书目列表 -->
      <div v-else class="shelf-flow-wrap">
        <div
          class="shelf-flow"
          :class="{ paused: flowPaused }"
          @touchstart.passive="flowTouchPaused = true"
          @touchend.passive="flowTouchPaused = false"
          @touchcancel.passive="flowTouchPaused = false"
          @mouseenter="flowTouchPaused = true"
          @mouseleave="flowTouchPaused = false"
        >
          <div class="shelf-flow-row">
            <div
              class="shelf-flow-track"
              :style="{ animationDuration: flowDuration(flowRowA) }"
            >
              <template v-for="copy in 2" :key="copy">
                <button
                  v-for="(item, i) in flowRowA"
                  :key="`${copy}-${i}-${item.sourceId}:${item.mangaId}`"
                  class="shelf-flow-cover"
                  :aria-label="item.title"
                  @click="emit('open', item.sourceId, item.mangaId)"
                >
                  <CachedImage :src="item.coverUrl" :alt="item.title" />
                  <span v-if="!item.coverUrl" class="shelf-cover-fallback">
                    <Icon name="book" :size="28" />
                  </span>
                </button>
              </template>
            </div>
          </div>
          <div class="shelf-flow-row">
            <div
              class="shelf-flow-track reverse"
              :style="{ animationDuration: flowDuration(flowRowB) }"
            >
              <template v-for="copy in 2" :key="copy">
                <button
                  v-for="(item, i) in flowRowB"
                  :key="`${copy}-${i}-${item.sourceId}:${item.mangaId}`"
                  class="shelf-flow-cover"
                  :aria-label="item.title"
                  @click="emit('open', item.sourceId, item.mangaId)"
                >
                  <CachedImage :src="item.coverUrl" :alt="item.title" />
                  <span v-if="!item.coverUrl" class="shelf-cover-fallback">
                    <Icon name="book" :size="28" />
                  </span>
                </button>
              </template>
            </div>
          </div>
        </div>

        <div class="shelf-list">
          <button
            v-for="item in filteredShelf"
            :key="`${item.sourceId}:${item.mangaId}`"
            class="shelf-list-row"
            @click="emit('open', item.sourceId, item.mangaId)"
          >
            <span class="shelf-list-cover">
              <CachedImage :src="item.coverUrl" :alt="item.title" />
              <span v-if="!item.coverUrl" class="shelf-cover-fallback">
                <Icon name="book" :size="22" />
              </span>
            </span>
            <span class="shelf-list-main">
              <span class="shelf-list-title">{{ item.title }}</span>
              <small>{{ sourceName(item.sourceId) }} · {{ progressText(item) }}</small>
              <span
                v-if="settings.shelfShowProgress && progressPercent(item) !== undefined"
                class="shelf-progress-bar"
              >
                <span :style="{ width: `${progressPercent(item)}%` }"></span>
              </span>
            </span>
            <Icon name="chevronRight" :size="18" />
          </button>
        </div>
      </div>
    </template>
  </div>
</template>
