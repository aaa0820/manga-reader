<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from "vue";
import type { MangaSummary } from "../types";
import CachedImage from "./CachedImage.vue";

/**
 * 首页顶部大图轮播：当前分区前几本。
 * 封面模糊放大作背景 + 清晰封面卡片 + 标题/作者，底部指示点。
 * 自动轮播约 4 秒，支持手指滑动/鼠标拖动，点按进详情。
 */
const props = defineProps<{
  items: MangaSummary[];
  /** 源/分区/分类变化时传入新值，轮播回到第一张 */
  resetKey: string;
}>();
const emit = defineEmits<{ open: [sourceId: string, mangaId: string] }>();

const slides = computed(() => props.items.filter((m) => m.coverUrl).slice(0, 5));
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
  if (reduceMotion || !active || slides.value.length < 2 || document.hidden) return;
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
        @click="onSlideClick(m)"
      >
        <span class="carousel-bg" aria-hidden="true">
          <CachedImage :src="m.coverUrl" alt="" />
        </span>
        <span class="carousel-shade" aria-hidden="true"></span>
        <span class="carousel-cover">
          <CachedImage :src="m.coverUrl" :alt="m.title" />
        </span>
        <span class="carousel-meta">
          <span class="carousel-rank">No.{{ i + 1 }}</span>
          <span class="carousel-title">{{ m.title }}</span>
          <span v-if="m.author" class="carousel-author">{{ m.author }}</span>
        </span>
      </button>
    </div>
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
