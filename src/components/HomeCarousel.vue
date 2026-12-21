<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from "vue";
import type { MangaSummary } from "../types";
import CachedImage from "./CachedImage.vue";

/**
 * 首页顶部大图轮播：当前分区前几本（漫画/小说共用）。
 * 封面完整显示不裁切：前景 contain 居中（顶部让开胶囊、底部让开标题区），
 * 同图放大模糊垫底填满全幅保留氛围，底部渐变淡出到页面背景，
 * 标题/作者居中在淡出区，指示点居中。
 * 自动轮播约 4 秒，支持手指滑动/鼠标拖动，点按进详情。
 */
const props = defineProps<{
  items: MangaSummary[];
  /** 源/分区/分类变化时传入新值，轮播回到第一张 */
  resetKey: string;
  /** 快捷面板/切源弹层打开时暂停自动轮播，避免半透明面板背后大图跳变 */
  paused?: boolean;
}>();
const emit = defineEmits<{ open: [sourceId: string, mangaId: string] }>();

/**
 * 轮播封面尽量用高清版：MangaDex 封面有 .256/.512 两档缩略图，
 * 源给的常是 .256，拉满全屏会糊，改写成 .512。
 * Komiic 等源封面本身只有约 180px 宽且无大图变体（实测），
 * 靠降低轮播高度减少放大倍数。
 */
function hiResCover(url?: string): string | undefined {
  if (!url) return url;
  return url.replace(/(\.256)(\.(?:jpg|jpeg|png|webp))(?=$|\?)/i, ".512$2");
}

const slides = computed(() =>
  props.items
    .filter((m) => m.coverUrl)
    .slice(0, 5)
    .map((m) => ({ ...m, coverUrl: hiResCover(m.coverUrl) })),
);
const index = ref(0);
const dragX = ref(0);
const dragging = ref(false);

let timer: ReturnType<typeof setInterval> | undefined;
let resumeTimer: ReturnType<typeof setTimeout> | undefined;
let active = true;
let startX = 0;
let startY = 0;
let moved = false;
let pointerId: number | undefined;

const reduceMotion =
  typeof window !== "undefined" &&
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function stopAuto() {
  if (timer) clearInterval(timer);
  timer = undefined;
  if (resumeTimer) clearTimeout(resumeTimer);
  resumeTimer = undefined;
}
function startAuto() {
  stopAuto();
  if (reduceMotion || !active || props.paused || slides.value.length < 2 || document.hidden) return;
  timer = setInterval(() => {
    if (!dragging.value) index.value = (index.value + 1) % slides.value.length;
  }, 4000);
}
function pauseThenResume() {
  stopAuto();
  resumeTimer = setTimeout(startAuto, 6000);
}

watch(
  () => props.resetKey,
  () => {
    index.value = 0;
    dragX.value = 0;
    startAuto();
  },
);
watch(
  () => props.paused,
  (p) => {
    if (p) stopAuto();
    else startAuto();
  },
);
watch(
  () => slides.value.length,
  (n) => {
    if (index.value >= n) index.value = 0;
    startAuto();
  },
);

function onVisibility() {
  if (document.hidden) stopAuto();
  else startAuto();
}
onMounted(() => {
  document.addEventListener("visibilitychange", onVisibility);
  startAuto();
});
onActivated(() => {
  active = true;
  startAuto();
});
onDeactivated(() => {
  active = false;
  stopAuto();
});
onBeforeUnmount(() => {
  document.removeEventListener("visibilitychange", onVisibility);
  stopAuto();
});

function go(i: number) {
  index.value = (i + slides.value.length) % slides.value.length;
  pauseThenResume();
}

function onPointerDown(e: PointerEvent) {
  if (slides.value.length < 2) return;
  pointerId = e.pointerId;
  // 捕获指针：手指滑出轮播区再松开也能收到 pointerup，
  // 否则 dragX 残留会让当前张停在偏移位置、左侧露边
  try {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  } catch { /* 个别 WebView 不支持时忽略 */ }
  startX = e.clientX;
  startY = e.clientY;
  moved = false;
  dragging.value = true;
  dragX.value = 0;
  stopAuto();
}
function onPointerMove(e: PointerEvent) {
  if (!dragging.value || e.pointerId !== pointerId) return;
  const dx = e.clientX - startX;
  const dy = e.clientY - startY;
  // 纵向滚动优先：明显上下滑时放弃横向拖动
  if (!moved && Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 8) {
    dragging.value = false;
    dragX.value = 0;
    pauseThenResume();
    return;
  }
  if (Math.abs(dx) > 6) moved = true;
  if (moved) {
    // 首尾拖动加阻尼
    const atEdge =
      (index.value === 0 && dx > 0) ||
      (index.value === slides.value.length - 1 && dx < 0);
    dragX.value = atEdge ? dx * 0.35 : dx;
  }
}
function onPointerEnd(e: PointerEvent) {
  if (e.pointerId !== pointerId) return;
  pointerId = undefined;
  if (!dragging.value) return;
  dragging.value = false;
  const threshold = 48;
  if (dragX.value <= -threshold && index.value < slides.value.length - 1) index.value++;
  else if (dragX.value >= threshold && index.value > 0) index.value--;
  dragX.value = 0;
  pauseThenResume();
}
function onSlideClick(m: MangaSummary) {
  if (moved) return; // 刚拖动过，不当作点按
  emit("open", m.sourceId, m.id);
}
</script>

<template>
  <div
    v-if="slides.length >= 2"
    class="home-carousel"
    role="region"
    aria-roledescription="轮播"
    aria-label="热门推荐"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerEnd"
    @pointercancel="onPointerEnd"
    @mouseenter="stopAuto"
    @mouseleave="startAuto"
  >
    <div
      class="carousel-track"
      :class="{ dragging }"
      :style="{ transform: `translateX(calc(${-index * 100}% + ${dragX}px))` }"
    >
      <button
        v-for="(m, i) in slides"
        :key="`${m.sourceId}:${m.id}`"
        class="carousel-slide"
        :aria-hidden="i !== index"
        :tabindex="i === index ? 0 : -1"
        :aria-label="m.title"
        @click="onSlideClick(m)"
      >
        <!-- 垫底只要模糊氛围，降采样小图省纹理 -->
        <CachedImage class="carousel-bg" :src="m.coverUrl" loading="eager" :max-width="160" aria-hidden="true" />
        <span class="carousel-fade" aria-hidden="true"></span>
        <CachedImage class="carousel-cover" :src="m.coverUrl" :alt="m.title" loading="eager" />
      </button>
    </div>
    <button
      v-if="slides[index]"
      :key="`meta-${slides[index].sourceId}:${slides[index].id}`"
      class="carousel-meta"
      @click="onSlideClick(slides[index])"
    >
      <span class="carousel-title">{{ slides[index].title }}</span>
      <span class="carousel-author">{{ slides[index].author ?? " " }}</span>
    </button>
    <div class="carousel-dots">
      <button
        v-for="(m, i) in slides"
        :key="`dot-${m.id}`"
        class="carousel-dot"
        :class="{ active: i === index }"
        :aria-label="`第 ${i + 1} 张`"
        @click.stop="go(i)"
        @pointerdown.stop
      ></button>
    </div>
  </div>
</template>
