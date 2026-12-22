<script lang="ts">
// 全局共享一个 IntersectionObserver（几百张封面不再各建一个）
const sharedCallbacks = new WeakMap<Element, () => void>();
let sharedObserver: IntersectionObserver | null = null;
function observeOnce(el: Element, cb: () => void) {
  if (typeof IntersectionObserver === "undefined") { cb(); return; }
  sharedCallbacks.set(el, cb);
  sharedObserver ??= new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) {
      sharedObserver?.unobserve(e.target);
      sharedCallbacks.get(e.target)?.();
      sharedCallbacks.delete(e.target);
    }
  }, { rootMargin: "300px 0px" });
  sharedObserver.observe(el);
}
export function unobserveOnce(el: Element) {
  sharedObserver?.unobserve(el); sharedCallbacks.delete(el);
}
export { observeOnce };
</script>
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { resolveImageUrl } from "../platform";

/**
 * 走 Rust 缓存通道的图片（封面等）。
 * Tauri 下先由 cache_image 落盘再用 asset 协议显示，避免 WebView
 * 直连图床失败（防盗链/网络策略）；浏览器预览环境原样直连。
 * 缓存图加载失败时回退一次原 URL，再失败就隐藏图片，
 * 让外层占位图标露出来——绝不把 alt 标题文字渲染成裂图字。
 *
 * 懒解析：默认等图片接近视口（IntersectionObserver，提前 300px）
 * 才走缓存通道下载。否则首页/书架一屏几十张封面会同时发起
 * cache_image，屏外封面也全量下载，滚动和首屏都被拖慢。
 * 轮播/详情大图传 loading="eager" 立即解析。
 */
const props = withDefaults(
  defineProps<{
    src?: string;
    /** 仅作无障碍标签，永不渲染为 alt 文字（裂图时 alt 会铺满封面位） */
    alt?: string;
    headers?: Record<string, string>;
    loading?: "lazy" | "eager";
    /** 降采样目标宽（Rust 生成变体）：大封面横滑/3D 等合成贵场景传，
     *  避免原图大纹理参与每帧合成；不传则原图。 */
    maxWidth?: number;
    /** 高清改写 URL 加载失败时回退的原 URL */
    fallbackSrc?: string;
  }>(),
  { loading: "lazy" },
);

const displaySrc = ref<string | undefined>(undefined);
const failed = ref(false);
const imgEl = ref<HTMLImageElement | null>(null);
let token = 0;
let visible = props.loading === "eager";

async function resolve(src: string | undefined) {
  const mine = ++token;
  displaySrc.value = undefined;
  failed.value = false;
  if (!src || !visible) return;
  const resolved = await resolveImageUrl(src, props.headers, props.maxWidth);
  if (mine === token) displaySrc.value = resolved;
}

watch([() => props.src, () => props.headers, () => props.maxWidth], () => void resolve(props.src), { immediate: true });

onMounted(() => {
  if (visible || !imgEl.value || typeof IntersectionObserver === "undefined") {
    if (!visible) {
      visible = true;
      void resolve(props.src);
    }
    return;
  }
  observeOnce(imgEl.value, () => { visible = true; void resolve(props.src); });
});
onBeforeUnmount(() => {
  token++;
  if (imgEl.value) unobserveOnce(imgEl.value);
});

let triedFallback = false;
watch(() => props.src, () => { triedFallback = false; });
async function onError() {
  if (props.src && displaySrc.value !== props.src) {
    displaySrc.value = props.src;
  } else if (props.fallbackSrc && props.fallbackSrc !== props.src && !triedFallback) {
    // 高清改写 URL 不存在/被拒：回退原图，封面不能改没
    triedFallback = true;
    displaySrc.value = await resolveImageUrl(props.fallbackSrc, props.headers, props.maxWidth);
  } else {
    failed.value = true;
  }
}
</script>

<template>
  <img
    ref="imgEl"
    :src="displaySrc"
    alt=""
    :aria-label="alt || undefined"
    :loading="loading"
    decoding="async"
    draggable="false"
    :style="failed || !displaySrc ? { visibility: 'hidden' } : undefined"
    @error="onError"
  />
</template>
