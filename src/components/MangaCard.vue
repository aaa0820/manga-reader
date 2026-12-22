<script setup lang="ts">
import CachedImage from "./CachedImage.vue";
import Icon from "./Icon.vue";
import { hiResCover } from "../coverUrl";

/** 封面网格卡片（书架/浏览共用），Mihon 式：封面 + 下方两行标题。 */
defineProps<{
  title: string;
  coverUrl?: string;
  sub?: string;
  badge?: string;
  /** NSFW 安全模式：封面模糊 + 18+ 角标（仍可点进详情） */
  blurred?: boolean;
}>();
const emit = defineEmits<{ open: [] }>();
</script>

<template>
  <button class="manga-card" @click="emit('open')">
    <span class="cover" :class="{ 'cover-blurred': blurred }">
      <span class="cover-placeholder"><Icon name="book" :size="34" /></span>
      <CachedImage v-if="coverUrl" :src="hiResCover(coverUrl, 512)" :fallback-src="coverUrl" :alt="title" loading="lazy" :max-width="512" />
      <span v-if="blurred" class="cover-adult-badge">18+</span>
      <span v-if="badge" class="cover-badge">{{ badge }}</span>
    </span>
    <span class="card-title">{{ title }}</span>
    <span v-if="sub" class="card-sub">{{ sub }}</span>
  </button>
</template>
