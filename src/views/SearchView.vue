<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { getSource, listSources } from "../sources";
import type { MangaSummary } from "../types";
import MangaCard from "../components/MangaCard.vue";
import Icon from "../components/Icon.vue";

const props = defineProps<{ initialSourceId?: string; initialKeyword?: string }>();
const emit = defineEmits<{
  open: [sourceId: string, mangaId: string];
  back: [];
  goRepo: [];
}>();

const sources = computed(() => listSources());
const sourceId = ref(
  sources.value.some((s) => s.id === props.initialSourceId)
    ? props.initialSourceId!
    : (sources.value[0]?.id ?? ""),
);
const keyword = ref(props.initialKeyword ?? "");
const results = ref<MangaSummary[]>([]);
const loading = ref(false);
const error = ref("");

let searchSeq = 0;
async function runSearch() {
  if (!sourceId.value) { results.value = []; error.value = ""; loading.value = false; return; }
  const seq = ++searchSeq;
  loading.value = true;
  error.value = "";
  try {
    const r = await getSource(sourceId.value).search(keyword.value);
    if (seq !== searchSeq) return; // 已切源/重搜，旧结果不覆盖
    results.value = r;
  } catch (e) {
    if (seq !== searchSeq) return;
    results.value = [];
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (seq === searchSeq) loading.value = false;
  }
}

function switchSource(id: string) {
  if (sourceId.value === id) return;
  sourceId.value = id;
  runSearch();
}

function clearKeyword() {
  keyword.value = "";
  runSearch();
}

onMounted(runSearch);
</script>

<template>
  <div class="page">
    <div class="search-head">
      <button class="icon-btn glass-round-btn" aria-label="返回" @click="emit('back')">
        <Icon name="back" :size="22" />
      </button>
      <div class="search-head-main">
        <h1>搜索</h1>
        <p>在当前漫画源里找书</p>
      </div>
    </div>

    <div v-if="!sources.length" class="empty-state">
      <div class="empty-icon"><Icon name="compass" :size="34" /></div>
      <div class="empty-title">还没有漫画源</div>
      <p>软件本身不带漫画内容，去插件仓库安装一个源就能搜索。</p>
      <button class="btn-tonal" @click="emit('goRepo')">去插件仓库安装</button>
    </div>

    <template v-else>
    <form class="search-box" @submit.prevent="runSearch">
      <Icon name="search" :size="21" />
      <input
        v-model="keyword"
        type="search"
        enterkeyhint="search"
        placeholder="搜索漫画名，留空看热门"
      />
      <button
        v-if="keyword"
        type="button"
        class="clear-btn"
        aria-label="清空搜索"
        @click="clearKeyword"
      >
        <Icon name="x" :size="19" />
      </button>
    </form>

    <div class="chip-row chip-row-scroll">
      <button
        v-for="s in sources"
        :key="s.id"
        class="chip chip-lg"
        :class="{ active: s.id === sourceId }"
        @click="switchSource(s.id)"
      >
        <Icon v-if="s.id === sourceId" name="check" :size="16" />{{ s.name }}
      </button>
    </div>
    <p class="source-note">{{ sources.find((s) => s.id === sourceId)?.description ?? "" }}。软件本身不带漫画内容，源由用户自行添加（源管理 → 插件仓库）。</p>

    <div v-if="loading" class="manga-grid" aria-label="加载中">
      <div v-for="i in 9" :key="i" class="skeleton">
        <div class="cover skeleton-cover"></div>
        <div class="sk-line"></div>
        <div class="sk-line short"></div>
      </div>
    </div>

    <div v-else-if="error" class="empty-state error-state">
      <div class="empty-icon"><Icon name="alert" :size="34" /></div>
      <div class="empty-title">加载失败</div>
      <p>{{ error }}</p>
      <button class="btn-tonal" @click="runSearch">重试</button>
    </div>

    <div v-else-if="results.length === 0" class="empty-state">
      <div class="empty-icon"><Icon name="search" :size="34" /></div>
      <div class="empty-title">没有找到相关漫画</div>
      <p>换个关键词试试，或清空搜索看热门列表。</p>
    </div>

    <div v-else class="manga-grid">
      <MangaCard
        v-for="m in results"
        :key="`${m.sourceId}:${m.id}`"
        :title="m.title"
        :cover-url="m.coverUrl"
        :sub="m.author ?? ''"
        @open="emit('open', m.sourceId, m.id)"
      />
    </div>
    </template>
  </div>
</template>
