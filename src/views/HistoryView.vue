<script setup lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from "vue";
import { t } from "../i18n";
import { deleteProgress, settings, store } from "../store";
import { getSource } from "../sources";
import type { Chapter } from "../types";
import CachedImage from "../components/CachedImage.vue";
import EmptyState from "../components/EmptyState.vue";
import Icon from "../components/Icon.vue";

/**
 * 阅读历史（参考图风格）：顶部大标题，
 * 最近阅读 coverflow 横滑（中间大封面、两侧露边缩小变淡、落地影），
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

const items = computed(() => {
  // 书架先建索引，避免每条历史线性扫书架（O(n²)）
  const shelfMap = new Map(store.shelf.map((i) => [`${i.sourceId}:${i.mangaId}`, i]));
  return Object.values(store.progress)
    .filter((p) => {
      let kind = p.kind;
      if (!kind) { try { kind = getSource(p.sourceId).type; } catch { kind = "comic"; } }
      return (kind ?? "comic") === settings.contentMode;
    })
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((p) => {
      const onShelf = shelfMap.get(`${p.sourceId}:${p.mangaId}`);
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
    });
});
type Item = (typeof items.value)[number];

/** coverflow 只放最近 10 部，全部记录在下方列表里 */
const flowItems = computed(() => items.value.slice(0, 10));
const activeIdx = ref(0);
const active = computed<Item | undefined>(
  () => flowItems.value[Math.min(activeIdx.value, flowItems.value.length - 1)],
);

/**
 * 进度百分比：进度条紧跟「第 X 页 / 共 Y 页」，算的是本话页进度
 * （第 3/78 页 ≈ 4%）；旧的全书比例在第 1 话时恒为 0%，看着像坏了。
 * 没有总页数时退回全书话数比例，都没有返回 null。
 */
function percent(item: Item): number | null {
  if (item.pageTotal && item.pageTotal > 0) {
    const ratio = Math.min((item.pageIndex + 1) / item.pageTotal, 1);
    return Math.max(0, Math.min(100, Math.round(ratio * 100)));
  }
  if (!item.chapterTotal || item.chapterIndex == null) return null;
  const ratio = (item.chapterIndex + 1) / item.chapterTotal;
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

/* ---------- coverflow 横滑 ----------
 * 流畅要点：滚动帧里只写 transform/opacity（纯合成），不写 filter
 * （brightness 每帧整图重绘，叠上旧 -webkit-box-reflect 倒影更贵，
 * 已在 CSS 去掉）；slide 几何（offsetLeft/Width）缓存，滚动帧不读
 * layout 属性触发回流；远离中心且量化值没变的 slide 跳过写样式。 */
const track = ref<HTMLElement | null>(null);
let raf = 0;
let slideGeom: { center: number; width: number }[] = [];
let lastWritten: string[] = [];

function measureFlow() {
  const el = track.value;
  if (!el) return;
  slideGeom = Array.from(el.children).map((child) => {
    const c = child as HTMLElement;
    return { center: c.offsetLeft + c.offsetWidth / 2, width: Math.max(c.offsetWidth, 1) };
  });
  lastWritten = [];
}

/** 按与中心的距离缩放/变淡每张封面，并更新当前项 */
function updateFlow() {
  const el = track.value;
  if (!el) return;
  if (slideGeom.length !== el.children.length) measureFlow();
  const center = el.scrollLeft + el.clientWidth / 2;
  let best = 0;
  let bestDist = Infinity;
  slideGeom.forEach((g, i) => {
    const dist = Math.abs(g.center - center);
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
    // 超出约 2.2 个 slide 宽的完全在屏外，样式保持上次即可
    if (dist > g.width * 2.2 && lastWritten[i]) return;
    const ratio = Math.min(dist / g.width, 1.6);
    const key = `${(1 - ratio * 0.16).toFixed(3)}|${(1 - ratio * 0.22).toFixed(3)}`;
    if (key === lastWritten[i]) return;
    lastWritten[i] = key;
    const cover = el.children[i]?.firstElementChild as HTMLElement | null;
    if (cover) {
      const [scale, opacity] = key.split("|");
      cover.style.transform = `scale(${scale})`;
      cover.style.opacity = opacity;
    }
  });
  if (activeIdx.value !== best) activeIdx.value = best;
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
  if (consumeSuppressedClick()) return;
  if (selectMode.value) {
    toggleSelect(item);
    if (i !== activeIdx.value) scrollToIdx(i);
    return;
  }
  if (i !== activeIdx.value) scrollToIdx(i);
  else void continueRead(item);
}
function remeasureAndUpdate() {
  slideGeom = [];
  void nextTick(updateFlow);
}
onMounted(() => {
  remeasureAndUpdate();
  window.addEventListener("resize", remeasureAndUpdate);
});
onActivated(remeasureAndUpdate);
onDeactivated(() => { confirmDelete.value = false; confirmClear.value = false; exitSelectMode(); });

/* 清空全部历史：顶栏垃圾桶两段确认（原在设置，现归历史页） */
const confirmClear = ref(false);
let clearTimer: ReturnType<typeof setTimeout> | undefined;
function onClearAll() {
  if (!confirmClear.value) {
    confirmClear.value = true;
    clearTimeout(clearTimer);
    clearTimer = setTimeout(() => (confirmClear.value = false), 3000);
    return;
  }
  clearTimeout(clearTimer);
  confirmClear.value = false;
  exitSelectMode();
  for (const item of items.value) deleteProgress(item.sourceId, item.mangaId); // 只清当前体系
}
watch(() => flowItems.value.length, remeasureAndUpdate);

/* ---------- 多选删除 ----------
 * 入口：顶栏「选择」按钮，或长按列表条目（自动勾上长按那条）。
 * 多选时点条目/封面只切换勾选；底栏全选、取消、删除选中（两段确认）。
 * 清空全部仍是顶栏垃圾桶，单条删除仍在继续阅读按钮旁。 */
const selectMode = ref(false);
const selectedKeys = ref<Set<string>>(new Set());
const confirmBatchDelete = ref(false);
let batchTimer: ReturnType<typeof setTimeout> | undefined;
const itemKey = (item: Item) => `${item.sourceId}:${item.mangaId}`;
const allSelected = computed(
  () => items.value.length > 0 && selectedKeys.value.size === items.value.length,
);
function enterSelectMode(item?: Item) {
  selectMode.value = true;
  confirmDelete.value = false;
  confirmClear.value = false;
  selectedKeys.value = new Set(item ? [itemKey(item)] : []);
}
function exitSelectMode() {
  confirmClear.value = false;
  selectMode.value = false;
  selectedKeys.value = new Set();
  confirmBatchDelete.value = false;
  clearTimeout(batchTimer);
}
/* 多选时大封面区收起（列表直接顶上来）；退出后 coverflow 重挂，
   恢复到原来那张并重新量几何 */
watch(selectMode, (on) => {
  if (on) return;
  void nextTick(() => {
    measureFlow();
    scrollToIdx(activeIdx.value, false);
    updateFlow();
  });
});
function toggleSelect(item: Item) {
  const next = new Set(selectedKeys.value);
  const key = itemKey(item);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  selectedKeys.value = next;
  confirmBatchDelete.value = false;
}
function toggleSelectAll() {
  selectedKeys.value = allSelected.value
    ? new Set()
    : new Set(items.value.map(itemKey));
  confirmBatchDelete.value = false;
}
function onBatchDelete() {
  if (!selectedKeys.value.size) return;
  if (!confirmBatchDelete.value) {
    confirmBatchDelete.value = true;
    clearTimeout(batchTimer);
    batchTimer = setTimeout(() => (confirmBatchDelete.value = false), 3000);
    return;
  }
  const picked = items.value.filter((i) => selectedKeys.value.has(itemKey(i)));
  exitSelectMode();
  for (const item of picked) deleteProgress(item.sourceId, item.mangaId);
  nextTick(updateFlow);
}
/* 长按进多选：500ms 触发，移动/松手取消；触发后吞掉随后的 click */
let pressTimer: ReturnType<typeof setTimeout> | undefined;
let pressStart = { x: 0, y: 0 };
let suppressClick = false;
function onPressStart(e: PointerEvent, item: Item) {
  if (selectMode.value) return;
  pressStart = { x: e.clientX, y: e.clientY };
  clearTimeout(pressTimer);
  pressTimer = setTimeout(() => {
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 400);
    enterSelectMode(item);
    if (navigator.vibrate) navigator.vibrate(10);
  }, 500);
}
function onPressMove(e: PointerEvent) {
  if (Math.hypot(e.clientX - pressStart.x, e.clientY - pressStart.y) > 10)
    clearTimeout(pressTimer);
}
function onPressEnd() {
  clearTimeout(pressTimer);
}
function consumeSuppressedClick(): boolean {
  if (!suppressClick) return false;
  suppressClick = false;
  return true;
}
function onItemClick(item: Item) {
  if (consumeSuppressedClick()) return;
  if (selectMode.value) toggleSelect(item);
  else emit("open", item.sourceId, item.mangaId);
}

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
  clearTimeout(clearTimer);
  clearTimeout(batchTimer);
  clearTimeout(pressTimer);
  window.removeEventListener("resize", remeasureAndUpdate);
});
</script>

<template>
  <div class="page history-page" :class="{ selecting: selectMode }">
    <div class="page-head-lg page-head-back">
      <button class="round-btn" aria-label="返回首页" @click="emit('back')">
        <Icon name="back" :size="22" />
      </button>
      <div>
        <h1>{{ t("page.history") }}</h1>
        <p v-if="items.length">{{ items.length }} 条记录 · 接着上次的进度继续看</p>
        <p v-else>读过的{{ settings.contentMode === "novel" ? "小说" : "漫画" }}会出现在这里</p>
      </div>
      <span class="spacer"></span>
      <button
        v-if="items.length"
        class="history-select-btn"
        :class="{ active: selectMode }"
        @click="selectMode ? exitSelectMode() : enterSelectMode()"
      >
        {{ selectMode ? "取消" : "管理" }}
      </button>
    </div>

    <EmptyState
      v-if="items.length === 0"
      icon="history"
      title="还没有阅读记录"
      desc="读过的内容会出现在这里，方便接着上次的进度继续看"
      action-label="去搜索"
      @action="emit('goSearch')"
    />

    <template v-else>
      <!-- coverflow（多选时收起，列表顶上来多露几条） -->
      <div v-if="!selectMode" ref="track" class="history-flow" @scroll.passive="onScroll">
        <button
          v-for="(item, i) in flowItems"
          :key="`${item.sourceId}:${item.mangaId}`"
          class="flow-slide"
          :class="{ selected: selectMode && selectedKeys.has(itemKey(item)) }"
          :aria-label="item.title"
          @click="onSlideClick(i, item)"
          @pointerdown="onPressStart($event, item)"
          @pointermove="onPressMove"
          @pointerup="onPressEnd"
          @pointercancel="onPressEnd"
          @contextmenu.prevent
        >
          <span class="flow-cover">
            <span class="cover-placeholder"><Icon name="book" :size="44" /></span>
            <CachedImage v-if="item.coverUrl" :src="item.coverUrl" :alt="item.title" :max-width="640" />
            <span
              v-if="selectMode"
              class="history-check flow-check"
              :class="{ on: selectedKeys.has(itemKey(item)) }"
            >
              <Icon v-if="selectedKeys.has(itemKey(item))" name="check" :size="16" />
            </span>
          </span>
        </button>
      </div>

      <div v-if="active && !selectMode" class="history-meta">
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

        <div v-if="!selectMode" class="history-actions">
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
        <h2>{{ selectMode ? "选择要删除的" : "继续阅读" }}</h2>
        <span v-if="!selectMode" class="list-head-sub">还没看完的</span>
        <span class="spacer"></span>
        <span class="list-head-count">
          {{ selectMode ? `已选 ${selectedKeys.size} / ${items.length}` : `${items.length} 部` }}
        </span>
      </div>
      <div class="history-list">
        <button
          v-for="item in items"
          :key="`${item.sourceId}:${item.mangaId}`"
          class="history-item"
          :class="{ selected: selectMode && selectedKeys.has(itemKey(item)) }"
          @click="onItemClick(item)"
          @pointerdown="onPressStart($event, item)"
          @pointermove="onPressMove"
          @pointerup="onPressEnd"
          @pointercancel="onPressEnd"
          @contextmenu.prevent
        >
          <span
            v-if="selectMode"
            class="history-check"
            :class="{ on: selectedKeys.has(itemKey(item)) }"
          >
            <Icon v-if="selectedKeys.has(itemKey(item))" name="check" :size="14" />
          </span>
          <span class="thumb">
            <span class="cover-placeholder"><Icon name="book" :size="20" /></span>
            <CachedImage v-if="item.coverUrl" :src="item.coverUrl" :alt="item.title" loading="lazy" :max-width="160" />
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

      <!-- 多选底栏 -->
      <div v-if="selectMode" class="history-select-bar">
        <button class="history-select-quick" @click="toggleSelectAll">
          {{ allSelected ? "取消全选" : "全选" }}
        </button>
        <span class="spacer"></span>
        <button
          class="history-select-clear"
          :class="{ confirm: confirmClear }"
          @click="onClearAll"
        >
          {{ confirmClear ? "确认清空全部" : "清空全部" }}
        </button>
        <button
          class="history-select-delete"
          :class="{ confirm: confirmBatchDelete }"
          :disabled="!selectedKeys.size"
          @click="onBatchDelete"
        >
          <Icon name="trash" :size="16" />
          {{ confirmBatchDelete ? `确认删除 ${selectedKeys.size} 条` : "删除所选" }}
        </button>
      </div>
    </template>
  </div>
</template>
