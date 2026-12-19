<script setup lang="ts">
import SourceManager from "../components/SourceManager.vue";

/** 源管理页（底栏独立入口）：标题、筛选、源卡片都在 SourceManager 内；插件仓库为独立页。 */
const emit = defineEmits<{ goRepo: [] }>();
</script>

<template>
  <div class="page sources-page">
    <SourceManager @go-repo="emit('goRepo')" />
  </div>
</template>
