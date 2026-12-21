<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from "vue";
import { t } from "../i18n";
import { getProgress, settings, store, toggleShelf, updateSettings } from "../store";
import { extractCoverRgb } from "../coverColor";
import { getSource } from "../sources";
import type { Chapter, ShelfItem } from "../types";
import MangaCard from "../components/MangaCard.vue";
import CachedImage from "../components/CachedImage.vue";
import EmptyState from "../components/EmptyState.vue";
import LocalImport from "../components/LocalImport.vue";
import Icon from "../components/Icon.vue";
import { formatDuration, statsStreak, statsToday } from "../stats";
import { registerBackHandler } from "../back";
import {
  assignBookToSeries,
  dissolveLocalSeries,
  localBook,
  localSeries,
  LOCAL_SOURCE_ID,
  moveBookInSeries,
  renameLocalSeries,
  seriesBooks,
  seriesOfBook,
  sortSeriesByVolume,
  volumeLabelOf,
  type LocalSeries,
} from "../local";

const emit = defineEmits<{
  open: [sourceId: string, mangaId: string];
  goSearch: [];
  goStats: [];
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
/* 隐藏分类：默认不显示（分类 chip 与其专属漫画都不露），
 * 点「显示隐藏分类」后本次打开期间可见；离开书架再回来恢复隐藏 */
const showHiddenCategories = ref(false);
const hiddenCategoryIds = computed(
  () => new Set(store.categories.filter((c) => c.hidden).map((c) => c.id)),
);
const hasHiddenCategories = computed(() => hiddenCategoryIds.value.size > 0);
const visibleCategories = computed(() =>
  store.categories.filter((c) => showHiddenCategories.value || !c.hidden),
);
/** 只归在隐藏分类里的书（同时也在可见分类/未分类的不算隐藏） */
function isHiddenShelfItem(item: ShelfItem): boolean {
  if (showHiddenCategories.value || !item.categoryIds?.length) return false;
  return item.categoryIds.every((id) => hiddenCategoryIds.value.has(id));
}
const visibleShelf = computed(() => sortedShelf.value.filter((i) => !isHiddenShelfItem(i)));
const filteredShelf = computed(() => {
  if (activeCategory.value === "all") return visibleShelf.value;
  if (activeCategory.value === "none") {
    return visibleShelf.value.filter((i) => !i.categoryIds?.length);
  }
  return visibleShelf.value.filter((i) =>
    i.categoryIds?.includes(activeCategory.value),
  );
});
function categoryCount(id: string): number {
  if (id === "all") return visibleShelf.value.length;
  if (id === "none") return visibleShelf.value.filter((i) => !i.categoryIds?.length).length;
  return visibleShelf.value.filter((i) => i.categoryIds?.includes(id)).length;
}

/* ---------- 本地系列合集：同系列本地书合并成一张系列卡 ---------- */
interface ShelfEntry {
  key: string;
  title: string;
  coverUrl?: string;
  /** 单本书条目 */
  item?: ShelfItem;
  /** 系列条目（items 为当前筛选下在架的各卷，按系列内顺序） */
  series?: LocalSeries;
  items: ShelfItem[];
}
function toEntries(list: ShelfItem[]): ShelfEntry[] {
  const seriesPresent = new Map<string, ShelfItem[]>();
  for (const item of list) {
    if (item.sourceId !== LOCAL_SOURCE_ID) continue;
    const series = seriesOfBook(item.mangaId);
    if (!series) continue;
    const arr = seriesPresent.get(series.id) ?? [];
    arr.push(item);
    seriesPresent.set(series.id, arr);
  }
  const entries: ShelfEntry[] = [];
  const emitted = new Set<string>();
  for (const item of list) {
    const series = item.sourceId === LOCAL_SOURCE_ID ? seriesOfBook(item.mangaId) : undefined;
    const volumes = series ? seriesPresent.get(series.id) ?? [] : [];
    if (series && volumes.length >= 2) {
      if (emitted.has(series.id)) continue;
      emitted.add(series.id);
      const items = [...volumes].sort(
        (a, b) => series.bookIds.indexOf(a.mangaId) - series.bookIds.indexOf(b.mangaId),
      );
      entries.push({
        key: `series:${series.id}`,
        title: series.name,
        coverUrl: items[0]?.coverUrl,
        series,
        items,
      });
    } else {
      entries.push({
        key: `${item.sourceId}:${item.mangaId}`,
        title: item.title,
        coverUrl: item.coverUrl,
        item,
        items: [item],
      });
    }
  }
  return entries;
}
const filteredEntries = computed(() => toEntries(filteredShelf.value));
const visibleEntries = computed(() => toEntries(visibleShelf.value));

function entrySub(entry: ShelfEntry): string {
  return entry.series
    ? `本地漫画 · 合集 ${entry.items.length} 卷`
    : sourceName(entry.items[0].sourceId);
}
function entryBadge(entry: ShelfEntry): string | undefined {
  if (!entry.series) {
    return progressBadge(entry.items[0].sourceId, entry.items[0].mangaId);
  }
  const reading = entryContinueItem(entry);
  const badge = progressBadge(reading.sourceId, reading.mangaId);
  return badge ?? `${entry.items.length} 卷`;
}
function entryHasProgress(entry: ShelfEntry): boolean {
  return entry.items.some((i) => getProgress(i.sourceId, i.mangaId));
}
/** 系列继续阅读落点：最近读的那卷，没读过则第一卷 */
function entryContinueItem(entry: ShelfEntry): ShelfItem {
  let best = entry.items[0];
  let bestAt = -1;
  for (const item of entry.items) {
    const at = getProgress(item.sourceId, item.mangaId)?.updatedAt ?? -1;
    if (at > bestAt) {
      bestAt = at;
      best = item;
    }
  }
  return best;
}
function entryProgressText(entry: ShelfEntry): string {
  if (!entry.series) return progressText(entry.items[0]);
  if (!entryHasProgress(entry)) return `合集 ${entry.items.length} 卷 · 还没开始读`;
  const item = entryContinueItem(entry);
  const book = localBook(item.mangaId);
  const vol = book ? volumeLabelOf(book) : undefined;
  return `合集 ${entry.items.length} 卷 · 读到${vol ? ` ${vol}` : `《${item.title}》`} · ${progressText(item)}`;
}
function entryProgressPercent(entry: ShelfEntry): number | undefined {
  if (!entry.series) return progressPercent(entry.items[0]);
  if (!entryHasProgress(entry)) return undefined;
  let done = 0;
  let total = 0;
  for (const item of entry.items) {
    const chapters = localBook(item.mangaId)?.chapterCount ?? 0;
    const p = getProgress(item.sourceId, item.mangaId);
    total += p?.chapterTotal ?? chapters;
    if (p && p.chapterIndex !== undefined) done += p.chapterIndex + 1;
  }
  if (!total) return undefined;
  return Math.min(100, Math.round((done / total) * 100));
}

function toggleShowHidden() {
  showHiddenCategories.value = !showHiddenCategories.value;
  // 收起隐藏分类时，若正看着某个隐藏分类，回到全部
  if (
    !showHiddenCategories.value &&
    hiddenCategoryIds.value.has(activeCategory.value)
  ) activeCategory.value = "all";
}

function itemKind(i: ShelfItem) {
  if (i.kind) return i.kind;
  try { return getSource(i.sourceId).type ?? "comic"; } catch { return "comic"; }
}
const modeShelf = computed(() => store.shelf.filter((i) => itemKind(i) === settings.contentMode));
/** 书架排序（设置页可调）：最近添加 / 最近阅读 / 名称 */
const sortedShelf = computed(() => {
  const list = [...modeShelf.value];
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
  () => filteredEntries.value.length,
  (n) => {
    if (cfIndex.value >= n) cfIndex.value = Math.max(0, n - 1);
  },
);

const cfCurrent = computed(() => filteredEntries.value[cfIndex.value]);

/** 大封面主角：最近阅读的那本（系列取最近读的卷所在合集），没读过取第一本 */
const heroEntry = computed<ShelfEntry | undefined>(() => {
  let best: ShelfEntry | undefined;
  let bestAt = -1;
  for (const entry of filteredEntries.value) {
    for (const item of entry.items) {
      const at = getProgress(item.sourceId, item.mangaId)?.updatedAt ?? -1;
      if (at > bestAt) { bestAt = at; best = entry; }
    }
  }
  return best ?? filteredEntries.value[0];
});
/** 当前大封面展示的书：3D 布局跟随滑动居中，其余布局固定最近阅读 */
const displayEntry = computed(() =>
  settings.shelfLayout === "coverflow" ? cfCurrent.value : heroEntry.value,
);

/* 当前封面主色 -> 整页背景晕染；取色失败回退风格色（--primary-rgb） */
const cfRgb = ref<string>("");
const cfRgbPrev = ref<string>("");
let colorToken = 0;
let cfPrevTimer: number | undefined;
async function extractCoverColor(item: { coverUrl?: string } | undefined) {
  const mine = ++colorToken;
  const rgb = await extractCoverRgb(item?.coverUrl);
  if (mine !== colorToken) return;
  cfRgbPrev.value = cfRgb.value;
  cfRgb.value = rgb;
  // 交叉淡入结束后清掉旧层，避免两层全屏背景常驻合成
  window.clearTimeout(cfPrevTimer);
  cfPrevTimer = window.setTimeout(() => {
    if (mine === colorToken) cfRgbPrev.value = "";
  }, 650);
}
watch(displayEntry, (item) => void extractCoverColor(item), { immediate: true });
function cfBgStyle(rgb: string) {
  const c = rgb || "var(--primary-rgb)";
  return {
    "--cf-rgb": c,
    background:
      // 光晕并入同一层渐变栈，不再用两个超大伪元素层单独动画
      `radial-gradient(70vmax 70vmax at 12% -18%, rgba(${c}, 0.34), rgba(${c}, 0) 65%),` +
      `radial-gradient(55vmax 55vmax at 92% 22%, rgba(${c}, 0.24), rgba(${c}, 0) 65%),` +
      `radial-gradient(120% 55% at 50% 0%, rgba(${c}, 0.62), rgba(${c}, 0) 70%),` +
      `linear-gradient(180deg, rgba(${c}, 0.5) 0%, rgba(${c}, 0.2) 42%, rgba(var(--bg-rgb), 0) 78%)`,
  };
}

/* 顶部/底部「更多」菜单（布局切换、排序、详情、移出书架） */
const openMenu = ref<"" | "top" | "book">("");
let unregisterMenu: (() => void) | undefined;
watch(openMenu, (v) => {
  unregisterMenu?.();
  unregisterMenu = v
    ? registerBackHandler(() => { openMenu.value = ""; return true; })
    : undefined;
});
onBeforeUnmount(() => unregisterMenu?.());
// 当前筛选分类被删掉时回全部，避免悬空筛选只剩空状态
watch(
  () => store.categories.map((c) => c.id).join(","),
  () => {
    if (
      activeCategory.value !== "all" && activeCategory.value !== "none" &&
      !store.categories.some((c) => c.id === activeCategory.value)
    ) activeCategory.value = "all";
  },
);
function pickLayout(id: "grid" | "coverflow" | "flow") {
  updateSettings({ shelfLayout: id });
  openMenu.value = "";
  // 切到网格/双排时展开全部藏书，立刻能看到所选布局
  if (id !== "coverflow") cfListOpen.value = true;
}
function pickSort(id: "added" | "recent" | "title") {
  updateSettings({ shelfSort: id });
  openMenu.value = "";
}
function removeCurrent() {
  const entry = displayEntry.value;
  openMenu.value = "";
  if (entry?.item) toggleShelf(entry.item);
}
function dissolveCurrent() {
  const entry = displayEntry.value;
  openMenu.value = "";
  if (entry?.series) dissolveLocalSeries(entry.series.id);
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
  const n = filteredEntries.value.length;
  if (n <= 7) return Array.from({ length: n }, (_, i) => i);
  const start = Math.min(Math.max(0, cfIndex.value - 3), n - 7);
  return Array.from({ length: 7 }, (_, i) => start + i);
});

/** 只渲染居中 ±2 本（性能：少两张大图合成层）；数量多时首尾循环，少时不重复同一本 */
const cfEntries = computed(() => {
  const list = filteredEntries.value;
  const n = list.length;
  if (!n) return [];
  const entries: { item: ShelfEntry; offset: number; index: number }[] = [];
  if (n <= 5) {
    list.forEach((item, index) =>
      entries.push({ item, index, offset: index - cfIndex.value }),
    );
  } else {
    for (let offset = -2; offset <= 2; offset++) {
      const index = (cfIndex.value + offset + n) % n;
      entries.push({ item: list[index], index, offset });
    }
  }
  return entries;
});

function cfGo(delta: number) {
  const n = filteredEntries.value.length;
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
    opacity: 1 - abs * 0.22,
  };
}

/* 横滑切换：拖动跟手位移，松手过阈值翻一本，拖动后抑制 click。
   位移直接写 DOM transform 并 rAF 节流，不经响应式，避免每帧整页重渲染 */
const cfDragging = ref(false);
const cfInnerEl = ref<HTMLElement | null>(null);
let dragStartX: number | null = null;
let dragX = 0;
let dragMoved = false;
let dragRaf = 0;
function applyDragTransform() {
  dragRaf = 0;
  if (cfInnerEl.value) {
    cfInnerEl.value.style.transform = `translateX(${dragX * 0.35}px)`;
  }
}
function onCfPointerDown(e: PointerEvent) {
  dragStartX = e.clientX;
  dragMoved = false;
  dragX = 0;
  cfDragging.value = true;
}
function onCfPointerMove(e: PointerEvent) {
  if (dragStartX === null) return;
  dragX = e.clientX - dragStartX;
  if (Math.abs(dragX) > 8) dragMoved = true;
  if (!dragRaf) dragRaf = requestAnimationFrame(applyDragTransform);
}
function onCfPointerUp() {
  if (dragStartX === null) return;
  if (dragX <= -48) cfGo(1);
  else if (dragX >= 48) cfGo(-1);
  dragStartX = null;
  dragX = 0;
  if (dragRaf) cancelAnimationFrame(dragRaf);
  dragRaf = 0;
  cfDragging.value = false;
  // 先摘 dragging 类再回位，让 inner 的 transition 接管平滑回弹
  cfInnerEl.value?.classList.remove("dragging");
  if (cfInnerEl.value) cfInnerEl.value.style.transform = "translateX(0px)";
}
function onCfCardClick(index: number, offset: number) {
  if (dragMoved) return;
  const entry = filteredEntries.value[index];
  if (!entry) return;
  if (offset === 0) openEntry(entry);
  else cfIndex.value = index;
}


/* ---------- 系列展开面板：各卷列表 + 整理 ---------- */
const expandedSeriesId = ref("");
const expandedSeries = computed(() =>
  localSeries.find((x) => x.id === expandedSeriesId.value),
);
const expandedVolumes = computed(() =>
  expandedSeries.value ? seriesBooks(expandedSeries.value) : [],
);
const seriesNameDraft = ref("");
let unregisterSheet: (() => void) | undefined;
watch(expandedSeriesId, (id) => {
  unregisterSheet?.();
  seriesNameDraft.value = expandedSeries.value?.name ?? "";
  unregisterSheet = id
    ? registerBackHandler(() => { expandedSeriesId.value = ""; return true; })
    : undefined;
});
onBeforeUnmount(() => unregisterSheet?.());
// 系列被解散/删空时自动关面板
watch(expandedSeries, (series) => {
  if (expandedSeriesId.value && !series) expandedSeriesId.value = "";
});
function openEntry(entry: ShelfEntry) {
  if (entry.series) expandedSeriesId.value = entry.series.id;
  else if (entry.item) emit("open", entry.item.sourceId, entry.item.mangaId);
}
function commitSeriesName() {
  const series = expandedSeries.value;
  if (!series) return;
  if (!renameLocalSeries(series.id, seriesNameDraft.value)) {
    seriesNameDraft.value = series.name;
  }
}
function openVolume(bookId: string) {
  expandedSeriesId.value = "";
  emit("open", LOCAL_SOURCE_ID, bookId);
}
function volumeProgressText(bookId: string): string {
  const p = getProgress(LOCAL_SOURCE_ID, bookId);
  if (!p) return "还没开始读";
  const page = p.pageTotal ? ` · 第 ${p.pageIndex + 1}/${p.pageTotal} 页` : "";
  return `读到 ${p.chapterTitle}${page}`;
}

/* 继续阅读：有进度直达阅读器（同历史页），没进度进详情选话 */
const busyKey = ref("");
const readError = ref("");
async function continueRead(entry: ShelfEntry) {
  const item = entryContinueItem(entry);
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
function flowSequence(parity: number): ShelfEntry[] {
  const list = filteredEntries.value;
  let row = list.filter((_, i) => i % 2 === parity).slice(0, 20);
  if (!row.length) row = list.slice(0, 1);
  const seq: ShelfEntry[] = [];
  while (seq.length < 8 && row.length) seq.push(...row);
  return seq.slice(0, Math.max(8, row.length));
}
const flowRowA = computed(() => flowSequence(0));
const flowRowB = computed(() => flowSequence(1));
function flowDuration(seq: ShelfEntry[]): string {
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
onDeactivated(() => {
  pageActive.value = false;
  openMenu.value = "";
  expandedSeriesId.value = "";
  // 离开书架即恢复隐藏，下次进来需重新手动显示
  if (showHiddenCategories.value) toggleShowHidden();
});
</script>

<template>
  <div class="page shelf-page" :class="{ 'shelf-page-cf': visibleShelf.length, 'shelf-anim-paused': cfAnimPaused }">
    <!-- 大封面主色晕染整页，切换书籍交叉淡入 -->
    <template v-if="visibleShelf.length">
      <div v-if="cfRgbPrev" class="shelf-cf-bg" :style="cfBgStyle(cfRgbPrev)"></div>
      <div :key="cfRgb" class="shelf-cf-bg shelf-cf-bg-in" :style="cfBgStyle(cfRgb)"></div>
    </template>

    <div class="shelf-cf-head">
      <h1>{{ t("page.shelfShort") }}</h1>
      <div class="shelf-cf-head-actions">
        <LocalImport variant="round" />
        <div class="shelf-menu-wrap">
          <button
            class="shelf-round-btn" aria-label="更多"
            @click="openMenu = openMenu === 'top' ? '' : 'top'"
          >
            <Icon name="moreVertical" :size="23" />
          </button>
          <div v-if="openMenu === 'top'" class="shelf-menu">
            <button
              v-for="l in layouts" :key="l.id"
              class="shelf-menu-check"
              @click="pickLayout(l.id)"
            >
              <span>{{ l.label }}布局</span>
              <Icon v-if="settings.shelfLayout === l.id" name="check" :size="16" />
            </button>
            <div class="shelf-menu-sep"></div>
            <button class="shelf-menu-check" @click="pickSort('added')">
              <span>按最近添加</span>
              <Icon v-if="settings.shelfSort === 'added'" name="check" :size="16" />
            </button>
            <button class="shelf-menu-check" @click="pickSort('recent')">
              <span>按最近阅读</span>
              <Icon v-if="settings.shelfSort === 'recent'" name="check" :size="16" />
            </button>
            <button class="shelf-menu-check" @click="pickSort('title')">
              <span>按名称</span>
              <Icon v-if="settings.shelfSort === 'title'" name="check" :size="16" />
            </button>
          </div>
        </div>
      </div>
    </div>

    <button class="shelf-stats-card" @click="emit('goStats')">
      <span class="shelf-stats-icon"><Icon name="chart" :size="19" /></span>
      <span class="shelf-stats-main">
        <span class="shelf-stats-title">阅读统计</span>
        <span class="shelf-stats-sub">今日 {{ formatDuration(statsToday.seconds) }} · {{ statsToday.pages }} 页<template v-if="statsStreak"> · 连续 {{ statsStreak }} 天</template></span>
      </span>
      <Icon name="chevronRight" :size="16" class="shelf-stats-chev" />
    </button>

    <template v-if="modeShelf.length === 0">
      <EmptyState
        icon="heart"
        title="还没有收藏"
        desc="在详情页点按爱心收藏"
      />
      <div class="shelf-empty-actions">
        <button class="btn-tonal" @click="emit('goSearch')">
          <Icon name="compass" :size="19" />去发现{{ settings.contentMode === "novel" ? "小说" : "漫画" }}
        </button>
      </div>
    </template>

    <template v-else>
      <div v-if="store.categories.length" class="chip-row shelf-cat-row">
        <button class="chip" :class="{ active: activeCategory === 'all' }"
          @click="activeCategory = 'all'">全部 {{ categoryCount('all') }}</button>
        <button
          v-for="c in visibleCategories" :key="c.id"
          class="chip"
          :class="{ active: activeCategory === c.id, 'shelf-cat-hidden-chip': c.hidden }"
          @click="activeCategory = c.id"
        >{{ c.name }}{{ c.hidden ? " · 隐藏" : "" }} {{ categoryCount(c.id) }}</button>
        <button class="chip" :class="{ active: activeCategory === 'none' }"
          @click="activeCategory = 'none'">未分类 {{ categoryCount('none') }}</button>
        <button
          v-if="hasHiddenCategories"
          class="chip shelf-cat-hidden-chip"
          :aria-pressed="showHiddenCategories"
          @click="toggleShowHidden"
        >{{ showHiddenCategories ? "收起隐藏分类" : "显示隐藏分类" }}</button>
      </div>

      <EmptyState
        v-if="filteredEntries.length === 0"
        icon="book"
        :title="hasHiddenCategories && !showHiddenCategories && activeCategory === 'all' ? '这里没有可见的漫画' : '这个分类还没有漫画'"
        :desc="hasHiddenCategories && !showHiddenCategories && activeCategory === 'all'
          ? '漫画都在隐藏分类里，点上方「显示隐藏分类」查看'
          : '在漫画详情页可以把已收藏的漫画归到分类里'"
      />

      <template v-else>
        <!-- 大封面：3D 布局可滑动切换，其余布局固定最近阅读一本 -->
        <div v-if="settings.shelfLayout === 'coverflow'" class="shelf-cf">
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
            ref="cfInnerEl"
            class="shelf-cf-inner"
            :class="{ dragging: cfDragging }"
          >
            <button
              v-for="e in cfEntries"
              :key="e.item.key"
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
                <span v-if="e.item.series" class="shelf-series-badge">
                  <Icon name="layers" :size="13" />{{ e.item.items.length }} 卷
                </span>
                <span class="shelf-cf-shine" aria-hidden="true"></span>
              </span>
            </button>
          </div>
        </div>

        </div>
        <div v-else-if="displayEntry" class="shelf-hero">
          <button class="shelf-hero-cover" :aria-label="displayEntry.title" @click="openEntry(displayEntry)">
            <CachedImage :src="displayEntry.coverUrl" :alt="displayEntry.title" loading="eager" />
            <span v-if="!displayEntry.coverUrl" class="shelf-cover-fallback">
              <Icon name="book" :size="40" />
            </span>
            <span v-if="displayEntry.series" class="shelf-series-badge">
              <Icon name="layers" :size="13" />{{ displayEntry.items.length }} 卷
            </span>
            <span class="shelf-cf-shine" aria-hidden="true"></span>
          </button>
        </div>

      <div v-if="displayEntry" class="shelf-cf-info">
        <h2 :key="`t-${cfIndex}`" class="shelf-cf-info-in">{{ displayEntry.title }}</h2>
        <p :key="`p-${cfIndex}`" class="shelf-cf-info-in shelf-cf-info-in-delay">
          {{ entrySub(displayEntry) }} ·
          {{ entryProgressPercent(displayEntry) !== undefined
            ? `已读 ${entryProgressPercent(displayEntry)}%`
            : entryProgressText(displayEntry) }}
        </p>
        <div class="shelf-cf-actions">
          <button
            class="shelf-cf-read"
            :disabled="busyKey !== ''"
            @click="continueRead(displayEntry)"
          >
            <Icon name="bookOpen" :size="20" />
            {{ busyKey ? "加载中…" : entryHasProgress(displayEntry) ? "继续阅读" : "开始阅读" }}
          </button>
          <div class="shelf-menu-wrap">
            <button
              class="shelf-round-btn" aria-label="这本书的更多操作"
              @click="openMenu = openMenu === 'book' ? '' : 'book'"
            >
              <Icon name="moreHorizontal" :size="23" />
            </button>
            <div v-if="openMenu === 'book'" class="shelf-menu shelf-menu-up">
              <template v-if="displayEntry.series">
                <button @click="openMenu = ''; openEntry(displayEntry)">查看各卷</button>
                <button class="danger" @click="dissolveCurrent">解散合集</button>
              </template>
              <template v-else>
                <button @click="openMenu = ''; openEntry(displayEntry)">查看详情</button>
                <button class="danger" @click="removeCurrent">移出书架</button>
              </template>
            </div>
          </div>
        </div>
        <p v-if="readError" class="shelf-read-error">{{ readError }}</p>
        <div v-if="settings.shelfLayout === 'coverflow'" class="shelf-cf-dots" aria-hidden="true">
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
          <span class="shelf-cf-all-count">{{ filteredEntries.length }}</span>
          <Icon :name="cfListOpen ? 'chevronDown' : 'chevronUp'" :size="20" />
        </button>
        <div class="shelf-cf-all-body" :class="{ open: cfListOpen }">
          <div class="shelf-cf-all-inner">
      <!-- 网格 -->
      <div
        v-if="settings.shelfLayout === 'grid'"
        class="manga-grid"
        :style="settings.shelfColumns ? { gridTemplateColumns: `repeat(${settings.shelfColumns}, 1fr)` } : undefined"
      >
        <MangaCard
          v-for="entry in filteredEntries"
          :key="entry.key"
          :title="entry.title"
          :cover-url="entry.coverUrl"
          :sub="entrySub(entry)"
          :badge="settings.shelfShowProgress || entry.series ? entryBadge(entry) : undefined"
          @open="openEntry(entry)"
        />
      </div>

            <div v-else-if="settings.shelfLayout === 'coverflow'" class="shelf-list">
              <button
                v-for="(item, i) in filteredEntries"
                :key="item.key"
                class="shelf-list-row"
                :class="{ current: i === cfIndex }"
                @click="openEntry(item)"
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
                    {{ entrySub(item) }} ·
                    {{ entryProgressPercent(item) !== undefined
                      ? `已读 ${entryProgressPercent(item)}%`
                      : entryProgressText(item) }}
                  </small>
                  <span
                    v-if="settings.shelfShowProgress && entryProgressPercent(item) !== undefined"
                    class="shelf-progress-bar"
                  >
                    <span :style="{ width: `${entryProgressPercent(item)}%` }"></span>
                  </span>
                </span>
                <span v-if="i === cfIndex" class="shelf-list-current">正在看</span>
                <Icon v-else name="chevronRight" :size="18" />
              </button>
            </div>
      <!-- 双排流动 + 书目列表 -->
      <div v-else-if="settings.shelfLayout === 'flow'" class="shelf-flow-wrap">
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
                  :key="`${copy}-${i}-${item.key}`"
                  class="shelf-flow-cover"
                  :aria-label="item.title"
                  @click="openEntry(item)"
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
                  :key="`${copy}-${i}-${item.key}`"
                  class="shelf-flow-cover"
                  :aria-label="item.title"
                  @click="openEntry(item)"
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
            v-for="item in filteredEntries"
            :key="item.key"
            class="shelf-list-row"
            @click="openEntry(item)"
          >
            <span class="shelf-list-cover">
              <CachedImage :src="item.coverUrl" :alt="item.title" />
              <span v-if="!item.coverUrl" class="shelf-cover-fallback">
                <Icon name="book" :size="22" />
              </span>
            </span>
            <span class="shelf-list-main">
              <span class="shelf-list-title">{{ item.title }}</span>
              <small>{{ entrySub(item) }} · {{ entryProgressText(item) }}</small>
              <span
                v-if="settings.shelfShowProgress && entryProgressPercent(item) !== undefined"
                class="shelf-progress-bar"
              >
                <span :style="{ width: `${entryProgressPercent(item)}%` }"></span>
              </span>
            </span>
            <Icon name="chevronRight" :size="18" />
          </button>
        </div>
      </div>
          </div>
        </div>
      </div>
      </template>
    </template>

    <!-- 系列展开：各卷列表，可排序/移出/解散 -->
    <div
      v-if="expandedSeries"
      class="sheet-mask"
      @click.self="expandedSeriesId = ''"
    >
      <div class="source-sheet shelf-series-sheet" role="dialog" aria-label="系列各卷">
        <div class="sheet-handle"></div>
        <div class="sheet-head">
          <div class="sheet-head-main">
            <input
              v-model="seriesNameDraft"
              class="shelf-series-name"
              aria-label="系列名"
              @change="commitSeriesName"
              @keyup.enter="($event.target as HTMLInputElement).blur()"
            />
            <p>本地合集 · {{ expandedVolumes.length }} 卷 · 点一卷打开，上下移调整顺序</p>
          </div>
          <button class="sheet-round-btn" aria-label="关闭" @click="expandedSeriesId = ''">
            <Icon name="x" :size="20" />
          </button>
        </div>
        <div class="shelf-series-actions">
          <button class="btn-tonal" @click="sortSeriesByVolume(expandedSeries.id)">
            按卷号排序
          </button>
          <button
            class="btn-tonal set-danger-btn"
            @click="dissolveLocalSeries(expandedSeries.id)"
          >
            解散合集
          </button>
        </div>
        <div class="source-sheet-list shelf-series-list">
          <div
            v-for="(book, i) in expandedVolumes"
            :key="book.id"
            class="shelf-series-row"
          >
            <button class="shelf-series-main" @click="openVolume(book.id)">
              <span class="shelf-list-cover">
                <CachedImage :src="book.coverUrl" :alt="book.title" />
              </span>
              <span class="shelf-list-main">
                <span class="shelf-list-title">
                  <span v-if="volumeLabelOf(book)" class="shelf-series-vol">
                    {{ volumeLabelOf(book) }}
                  </span>
                  {{ book.title }}
                </span>
                <small>
                  {{ book.format.toUpperCase() }} · {{ book.chapterCount }} 章 ·
                  {{ book.pageCount }} 页 · {{ volumeProgressText(book.id) }}
                </small>
              </span>
            </button>
            <span class="shelf-series-ops">
              <button
                class="shelf-series-op" aria-label="上移一卷" :disabled="i === 0"
                @click="moveBookInSeries(expandedSeries.id, book.id, -1)"
              >
                <Icon name="chevronUp" :size="17" />
              </button>
              <button
                class="shelf-series-op" aria-label="下移一卷"
                :disabled="i === expandedVolumes.length - 1"
                @click="moveBookInSeries(expandedSeries.id, book.id, 1)"
              >
                <Icon name="chevronDown" :size="17" />
              </button>
              <button
                class="shelf-series-op" aria-label="移出合集"
                @click="assignBookToSeries(book.id, null)"
              >
                <Icon name="x" :size="16" />
              </button>
            </span>
          </div>
          <p v-if="!expandedVolumes.length" class="shelf-series-empty">
            这个合集里已经没有卷了。
          </p>
        </div>
      </div>
    </div>
  </div>
</template>
