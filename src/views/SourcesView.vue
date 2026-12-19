<script setup lang="ts">
import { computed } from "vue";
import { listSources } from "../sources";
import SourceManager from "../components/SourceManager.vue";

/** 源管理页（底栏独立入口）：添加、启停、删除与编辑源设置。 */
const sourceCount = computed(() => listSources().length);
</script>

<template>
  <div class="page sources-page">
    <div class="page-head-lg">
      <h1>源管理</h1>
      <p>共 {{ sourceCount }} 个源 · 添加、启停与源设置</p>
    </div>
    <SourceManager />
  </div>
</template>
