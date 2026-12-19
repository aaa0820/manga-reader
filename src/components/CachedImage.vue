<script setup lang="ts">
import { ref, watch } from "vue";
import { resolveImageUrl } from "../platform";

/**
 * 走 Rust 缓存通道的图片（封面等）。
 * Tauri 下先由 cache_image 落盘再用 asset 协议显示，避免 WebView
 * 直连图床失败（防盗链/网络策略）；浏览器预览环境原样直连。
 * 缓存图加载失败时回退一次原 URL。
 */
const props = defineProps<{
  src?: string;
  alt?: string;
  headers?: Record<string, string>;
}>();

const displaySrc = ref<string | undefined>(undefined);
let token = 0;

watch(
  () => props.src,
  async (src) => {
    const mine = ++token;
    displaySrc.value = undefined;
    if (!src) return;
    const resolved = await resolveImageUrl(src, props.headers);
    if (mine === token) displaySrc.value = resolved;
  },
  { immediate: true },
);

function onError() {
  if (props.src && displaySrc.value !== props.src) {
    displaySrc.value = props.src;
  }
}
</script>

<template>
  <img v-if="displaySrc" :src="displaySrc" :alt="alt ?? ''" @error="onError" />
</template>
