<script setup lang="ts">
import { onMounted, ref } from "vue";
import { getSource, sources } from "../sources";
import type { MangaSummary } from "../types";
import CachedImage from "../components/CachedImage.vue";

const emit = defineEmits<{
  open: [sourceId: string, mangaId: string];
}>();

const sourceId = ref(sources[0].id);
const keyword = ref("");
const results = ref<MangaSummary[]>([]);
const loading = ref(false);
const error = ref("");

async function runSearch() {
  loading.value = true;
  error.value = "";
  try {
    results.value = await getSource(sourceId.value).search(keyword.value);
  } catch (e) {
    results.value = [];
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}

function switchSource(id: string) {
  if (sourceId.value === id) return;
  sourceId.value = id;
  runSearch();
}

onMounted(runSearch);
</script>

<template>
  <div class="page">
    <div class="source-chips">
      <button
        v-for="s in sources"
        :key="s.id"
        :class="{ active: s.id === sourceId }"
        @click="switchSource(s.id)"
      >
        {{ s.name }}
      </button>
    </div>
    <p class="source-note">{{ getSource(sourceId).description }}。软件本身不带漫画内容，源由用户自行添加。</p>

    <form class="search-bar" @submit.prevent="runSearch">
      <input v-model="keyword" type="search" placeholder="搜索漫画名，留空看热门" />
      <button class="primary" type="submit" :disabled="loading">搜索</button>
    </form>

    <div v-if="loading" class="loading">加载中…</div>
    <div v-else-if="error" class="error-box">
      <p>没查到：{{ error }}</p>
      <p>可能是网络问题。可以重试，或切换到「本地演示」源先看界面流程。</p>
      <button @click="runSearch">重试</button>
    </div>
    <div v-else-if="results.length === 0" class="empty">没有找到相关漫画，换个关键词试试。</div>
    <div v-else class="manga-grid">
      <div
        v-for="m in results"
        :key="`${m.sourceId}:${m.id}`"
        class="manga-card"
        @click="emit('open', m.sourceId, m.id)"
      >
        <div class="cover">
          <CachedImage v-if="m.coverUrl" :src="m.coverUrl" :alt="m.title" loading="lazy" />
        </div>
        <div class="title">{{ m.title }}</div>
        <div class="sub">{{ m.author ?? "" }}</div>
      </div>
    </div>
  </div>
</template>
