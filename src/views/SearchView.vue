<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { bumpSources, getSource, listSources } from "../sources";
import {
  addSourceFromUrl, fetchRepoIndex, loadStoredSources,
  removeStoredSource, setStoredSourceEnabled,
  type RepoEntry, type StoredSource,
} from "../sources/venera";
import type { MangaSummary } from "../types";
import MangaCard from "../components/MangaCard.vue";
import Icon from "../components/Icon.vue";

const emit = defineEmits<{
  open: [sourceId: string, mangaId: string];
}>();

const sources = computed(() => listSources());
const sourceId = ref(sources.value[0].id);

// ---- 源管理 ----
const showManager = ref(false);
const storedList = ref<StoredSource[]>(loadStoredSources());
const addUrl = ref("");
const repoUrl = ref("");
const repoEntries = ref<RepoEntry[]>([]);
const repoResolve = ref<((e: RepoEntry) => string) | null>(null);
const managerBusy = ref(false);
const managerMsg = ref("");

function refreshStored() {
  storedList.value = loadStoredSources();
  bumpSources();
  if (!sources.value.some((x) => x.id === sourceId.value)) sourceId.value = sources.value[0].id;
}
async function addByUrl(url: string) {
  if (!url.trim()) return;
  managerBusy.value = true; managerMsg.value = "";
  try {
    const added = await addSourceFromUrl(url.trim());
    managerMsg.value = `已添加源「${added.name}」v${added.version}`;
    addUrl.value = "";
    refreshStored();
  } catch (e) {
    managerMsg.value = e instanceof Error ? e.message : String(e);
  } finally { managerBusy.value = false; }
}
async function loadRepo() {
  if (!repoUrl.value.trim()) return;
  managerBusy.value = true; managerMsg.value = "";
  try {
    const r = await fetchRepoIndex(repoUrl.value.trim());
    repoEntries.value = r.entries;
    repoResolve.value = r.resolve;
    managerMsg.value = `源库共 ${r.entries.length} 个源，点「添加」逐个安装`;
  } catch (e) {
    managerMsg.value = e instanceof Error ? e.message : String(e);
  } finally { managerBusy.value = false; }
}
function toggleStored(s: StoredSource) {
  setStoredSourceEnabled(s.key, !s.enabled);
  refreshStored();
}
function deleteStored(s: StoredSource) {
  removeStoredSource(s.key);
  managerMsg.value = `已删除源「${s.name}」`;
  refreshStored();
}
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

function clearKeyword() {
  keyword.value = "";
  runSearch();
}

onMounted(runSearch);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <h1>浏览</h1>
    </div>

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

    <div class="chip-row">
      <button
        v-for="s in sources"
        :key="s.id"
        class="chip"
        :class="{ active: s.id === sourceId }"
        @click="switchSource(s.id)"
      >
        <Icon v-if="s.id === sourceId" name="check" :size="16" />{{ s.name }}
      </button>
    </div>
    <p class="source-note">{{ getSource(sourceId).description }}。软件本身不带漫画内容，源由用户自行添加。
      <button class="link-btn" @click="showManager = !showManager">{{ showManager ? "收起源管理" : "源管理" }}</button>
    </p>

    <div v-if="showManager" class="source-manager">
      <div class="manager-row">
        <input v-model="addUrl" type="url" placeholder="粘贴单个源 .js 文件的 URL" />
        <button class="btn-tonal" :disabled="managerBusy" @click="addByUrl(addUrl)">添加源</button>
      </div>
      <div class="manager-row">
        <input v-model="repoUrl" type="url" placeholder="粘贴源配置库 index.json 的 URL" />
        <button class="btn-tonal" :disabled="managerBusy" @click="loadRepo">加载源库</button>
      </div>
      <p v-if="managerMsg" class="manager-msg">{{ managerMsg }}</p>
      <div v-if="repoEntries.length" class="manager-list">
        <div v-for="e in repoEntries" :key="e.key ?? e.name" class="manager-item">
          <div class="manager-item-main">
            <span>{{ e.name }}</span>
            <small>v{{ e.version ?? "?" }}{{ e.description ? " · " + e.description : "" }}</small>
          </div>
          <button class="btn-tonal" :disabled="managerBusy" @click="repoResolve && addByUrl(repoResolve(e))">添加</button>
        </div>
      </div>
      <div v-if="storedList.length" class="manager-list">
        <div class="manager-title">已添加的源</div>
        <div v-for="s in storedList" :key="s.key" class="manager-item">
          <div class="manager-item-main">
            <span>{{ s.name }}</span>
            <small>v{{ s.version || "?" }} · {{ s.enabled ? "已启用" : "已停用" }}</small>
          </div>
          <button class="btn-tonal" @click="toggleStored(s)">{{ s.enabled ? "停用" : "启用" }}</button>
          <button class="btn-tonal danger" @click="deleteStored(s)">删除</button>
        </div>
      </div>
      <p class="manager-note">只添加可信来源的源：源代码会在本机运行并联网请求漫画站点。</p>
    </div>

    <div v-if="loading" class="manga-grid" aria-label="加载中">
      <div v-for="i in 9" :key="i" class="skeleton">
        <div class="cover" style="position: relative; aspect-ratio: 3 / 4.2; border-radius: 12px"></div>
        <div class="sk-line"></div>
        <div class="sk-line short"></div>
      </div>
    </div>

    <div v-else-if="error" class="empty-state error-state">
      <div class="empty-icon"><Icon name="alert" :size="34" /></div>
      <div class="empty-title">加载失败</div>
      <p>{{ error }}</p>
      <p>可能是网络问题。可以重试，或切换到「本地演示」源先看界面流程。</p>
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
  </div>
</template>
