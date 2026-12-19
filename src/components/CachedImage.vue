<script setup lang="ts">
import { ref, watch } from "vue";
import { resolveImageUrl } from "../platform";

/**
 * 走 Rust 缓存通道的图片（封面等）。
 * Tauri 下先由 cache_image 落盘再用 asset 协议显示，避免 WebView
 * 直连图床失败（防盗链/网络策略）；浏览器预览环境原样直连。
 * 缓存图加载失败时回退一次原 URL，再失败就隐藏图片，
 * 让外层占位图标露出来——绝不把 alt 标题文字渲染成裂图字。
 */
const props = defineProps<{
  src?: string;
  /** 仅作无障碍标签，永不渲染为 alt 文字（裂图时 alt 会铺满封面位） */
  alt?: string;
  headers?: Record<string, string>;
}>();

const displaySrc = ref<string | undefined>(undefined);
const failed = ref(false);
let token = 0;

watch(
  () => props.src,
  async (src) => {
    const mine = ++token;
    displaySrc.value = undefined;
    failed.value = false;
    if (!src) return;
    const resolved = await resolveImageUrl(src, props.headers);
    if (mine === token) displaySrc.value = resolved;
  },
  { immediate: true },
);

function onError() {
  if (props.src && displaySrc.value !== props.src) {
    displaySrc.value = props.src;
  } else {
    failed.value = true;
  }
}
</script>

<template>
  <img
    v-if="displaySrc && !failed"
    :src="displaySrc"
    alt=""
    :aria-label="alt || undefined"
    @error="onError"
  />
</template>
