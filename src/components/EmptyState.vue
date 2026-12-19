<script setup lang="ts">
import Icon from "./Icon.vue";

/**
 * 大空状态（参考图风格）：中央大圆角方块主色渐变 + 图标 + 柔和光晕，
 * 下方大标题 + 说明。书架/历史空状态共用。
 */
defineProps<{
  icon: string;
  title: string;
  desc: string;
  actionLabel?: string;
}>();
const emit = defineEmits<{ action: [] }>();
</script>

<template>
  <div class="big-empty">
    <div class="big-empty-tile" aria-hidden="true">
      <Icon :name="icon" :size="58" />
    </div>
    <div class="big-empty-title">{{ title }}</div>
    <p class="big-empty-desc">{{ desc }}</p>
    <button v-if="actionLabel" class="btn-primary" @click="emit('action')">
      <Icon name="compass" :size="19" />{{ actionLabel }}
    </button>
  </div>
</template>
