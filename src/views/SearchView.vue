<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { withTimeout } from "../platform";
import { t } from "../i18n";
import { settings } from "../store";
import { getSource, listSources } from "../sources";
import type { MangaSummary } from "../types";
import MangaCard from "../components/MangaCard.vue";
import Icon from "../components/Icon.vue";
import { coverBlurred, filterByPrivacy } from "../privacy";
import {
  addSavedSearch,
  ALL_SEARCH_SOURCE_ID,
  findSavedSearch,
  removeSavedSearch,
  savedSearches,
  type SavedSearch,
} from "../savedSearches";

const props = defineProps<{ initialSourceId?: string; initialKeyword?: string }>();
const emit = defineEmits<{
  /** searchSourceId/keyword 为当前搜索状态（全部源模式为 ALL_ID），详情返回时恢复 */
  open: [sourceId: string, mangaId: string, searchSourceId: string, keyword: string];
  back: [];
  goRepo: [];
}>();

/** 聚合搜索的伪源 id：所有启用源同时搜 */
const ALL_ID = ALL_SEARCH_SOURCE_ID;
const MODE_KEY = "manga-reader.search-source.v1";
const AGG_CONCURRENCY = 4;
const AGG_TIMEOUT_MS = 45_000;

const sources = computed(() => listSources(settings.contentMode));
const canAggregate = computed(() => sources.value.length >= 2);

function initialSelection(): string {
  if (props.initialSourceId === ALL_ID && canAggregate.value) return ALL_ID;
  // 带关键词进来（标签搜索等）尊重指定源；空关键词进来（底栏/首页搜索）
  // 恢复上次选择，上次选了全部源就直接聚合搜
  if (!props.initialKeyword && canAggregate.value) {
    try {
      if (localStorage.getItem(MODE_KEY) === ALL_ID) return ALL_ID;
    } catch { /* 存储不可用时忽略 */ }
  }
  return sources.value.some((s) => s.id === props.initialSourceId)
    ? props.initialSourceId!
    : (sources.value[0]?.id ?? "");
}

const sourceId = ref(initialSelection());
const isAll = computed(() => sourceId.value === ALL_ID);
const isNovel = computed(() => settings.contentMode === "novel");
/* 源说明（Legado 书源 comment 可能几千字）：默认折叠两行，点展开看全文 */
const noteExpanded = ref(false);
const currentDescription = computed(
  () => sources.value.find((s) => s.id === sourceId.value)?.description?.trim() ?? "",
);
const descriptionLong = computed(() => currentDescription.value.length > 90);
const keyword = ref(props.initialKeyword ?? "");

/* ---------- 单源搜索 ---------- */
const results = ref<MangaSummary[]>([]);
const loading = ref(false);
const error = ref("");

/* ---------- 聚合搜索：按源分组，结果陆续上屏 ---------- */
interface SourceGroup {
  sourceId: string;
  sourceName: string;
  status: "loading" | "done" | "error";
  items: MangaSummary[];
  error: string;
}
const groups = ref<SourceGroup[]>([]);
const aggDone = ref(0);
const aggTotal = computed(() => groups.value.length);
const aggFailed = computed(() => groups.value.filter((g) => g.status === "error").length);
/* 屏蔽与隐私过滤后的可见结果（计数/空状态都按可见数） */
function groupVisible(g: SourceGroup) {
  return filterByPrivacy(g.items, sources.value.find((s) => s.id === g.sourceId)?.adult);
}
const aggFound = computed(() =>
  groups.value.reduce((n, g) => n + groupVisible(g).visible.length, 0),
);
const aggHidden = computed(() =>
  groups.value.reduce((n, g) => n + groupVisible(g).hiddenCount, 0),
);
const singleSourceAdult = computed(
  () => sources.value.find((s) => s.id === sourceId.value)?.adult,
);
const visibleResults = computed(() => filterByPrivacy(results.value, singleSourceAdult.value));
const aggLoading = computed(() => isAll.value && aggDone.value < aggTotal.value);
const aggProgress = computed(() =>
  aggTotal.value ? Math.round((aggDone.value / aggTotal.value) * 100) : 0,
);

let searchSeq = 0;


/** 组内去重（同 id 只留一条） */
function dedupe(items: MangaSummary[]): MangaSummary[] {
  const seen = new Set<string>();
  return items.filter((m) => {
    const k = `${m.sourceId}:${m.id}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

async function runGroup(group: SourceGroup, kw: string, seq: number) {
  group.status = "loading";
  group.error = "";
  try {
    const r = await withTimeout(getSource(group.sourceId).search(kw), AGG_TIMEOUT_MS);
    if (seq !== searchSeq) return;
    group.items = dedupe(r);
    group.status = "done";
  } catch (e) {
    if (seq !== searchSeq) return;
    group.items = [];
    group.status = "error";
    group.error = e instanceof Error ? e.message : String(e);
  } finally {
    if (seq === searchSeq) aggDone.value++;
  }
}

async function runAggregate(seq: number) {
  const kw = keyword.value;
  groups.value = sources.value.map((s) => ({
    sourceId: s.id,
    sourceName: s.name,
    status: "loading" as const,
    items: [],
    error: "",
  }));
  aggDone.value = 0;
  // 并发池：源再多也只同时跑 AGG_CONCURRENCY 个，单源失败/超时不影响其他组
  const queue = [...groups.value];
  const workers = Array.from(
    { length: Math.min(AGG_CONCURRENCY, queue.length) },
    async () => {
      for (let g = queue.shift(); g; g = queue.shift()) {
        if (seq !== searchSeq) return;
        await runGroup(g, kw, seq);
      }
    },
  );
  await Promise.all(workers);
}

/** 聚合模式下单独重试某个失败的源 */
async function retryGroup(group: SourceGroup) {
  if (group.status === "loading") return;
  const seq = searchSeq;
  aggDone.value = Math.max(0, aggDone.value - 1);
  await runGroup(group, keyword.value, seq);
}

async function runSearch() {
  const seq = ++searchSeq;
  if (isAll.value) {
    results.value = [];
    error.value = "";
    loading.value = false;
    await runAggregate(seq);
    return;
  }
  if (!sourceId.value) { results.value = []; error.value = ""; loading.value = false; return; }
  loading.value = true;
  error.value = "";
  try {
    const r = await getSource(sourceId.value).search(keyword.value);
    if (seq !== searchSeq) return; // 已切源/重搜，旧结果不覆盖
    results.value = dedupe(r);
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
  noteExpanded.value = false;
  try { localStorage.setItem(MODE_KEY, id); } catch { /* 忽略 */ }
  runSearch();
}

function clearKeyword() {
  keyword.value = "";
  runSearch();
}

/* ---------- 保存搜索：收藏关键词+范围，一键按原范围重搜 ---------- */
const currentSaved = computed(() =>
  keyword.value.trim() ? findSavedSearch(keyword.value, sourceId.value) : undefined,
);
function toggleSaveSearch() {
  const kw = keyword.value.trim();
  if (!kw) return;
  if (currentSaved.value) removeSavedSearch(currentSaved.value.id);
  else addSavedSearch(kw, sourceId.value);
}
function savedScopeLabel(s: SavedSearch): string {
  if (s.sourceId === ALL_ID) return "全部源";
  return sources.value.find((x) => x.id === s.sourceId)?.name ?? "源已删除";
}
function runSavedSearch(s: SavedSearch) {
  keyword.value = s.keyword;
  // 保存的源已被删除/停用时退到全部源（只有一个源时退到那个源）
  const target =
    s.sourceId === ALL_ID
      ? canAggregate.value
        ? ALL_ID
        : (sources.value[0]?.id ?? "")
      : sources.value.some((x) => x.id === s.sourceId)
        ? s.sourceId
        : canAggregate.value
          ? ALL_ID
          : (sources.value[0]?.id ?? "");
  if (target && target !== sourceId.value) {
    sourceId.value = target;
    try { localStorage.setItem(MODE_KEY, target); } catch { /* 忽略 */ }
  }
  runSearch();
}

function openManga(m: MangaSummary) {
  emit("open", m.sourceId, m.id, sourceId.value, keyword.value);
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
        <h1>{{ t("page.search") }}</h1>
        <p>{{ isAll ? `同时在 ${sources.length} 个源里找书` : isNovel ? "在当前小说书源里找书" : "在当前漫画源里找书" }}</p>
      </div>
    </div>

    <div v-if="!sources.length" class="empty-state">
      <div class="empty-icon"><Icon name="compass" :size="34" /></div>
      <div class="empty-title">{{ isNovel ? "还没有小说书源" : "还没有漫画源" }}</div>
      <p>软件本身不带{{ isNovel ? "小说" : "漫画" }}内容，去插件仓库安装一个源就能搜索。</p>
      <button class="btn-tonal" @click="emit('goRepo')">去插件仓库安装</button>
    </div>

    <template v-else>
    <form class="search-box" @submit.prevent="runSearch">
      <Icon name="search" :size="21" />
      <input
        v-model="keyword"
        type="search"
        enterkeyhint="search"
        :placeholder="isAll ? t('search.placeholderAll') : t('search.placeholder')"
      />
      <button
        v-if="keyword.trim()"
        type="button"
        class="clear-btn save-search-btn"
        :class="{ saved: !!currentSaved }"
        :aria-label="currentSaved ? '取消保存这个搜索' : '保存这个搜索'"
        :title="currentSaved ? '已保存，点按取消' : '保存这个搜索'"
        @click="toggleSaveSearch"
      >
        <Icon name="bookmark" :size="19" :filled="!!currentSaved" />
      </button>
      <button
        v-if="keyword"
        type="button"
        class="clear-btn"
        aria-label="清空搜索"
        @click="clearKeyword"
      >
        <Icon name="x" :size="19" />
      </button>
      <button type="submit" class="search-submit-btn">{{ t("page.search") }}</button>
    </form>

    <div v-if="savedSearches.length" class="saved-search-row">
      <span class="saved-search-label"><Icon name="bookmark" :size="14" />已保存</span>
      <span
        v-for="s in savedSearches"
        :key="s.id"
        class="saved-search-chip"
        :class="{ active: s.id === currentSaved?.id }"
      >
        <button class="saved-search-main" @click="runSavedSearch(s)">
          {{ s.keyword }}<small>{{ savedScopeLabel(s) }}</small>
        </button>
        <button
          class="saved-search-del"
          :aria-label="`删除已保存搜索 ${s.keyword}`"
          @click="removeSavedSearch(s.id)"
        >
          <Icon name="x" :size="13" />
        </button>
      </span>
    </div>

    <div class="chip-row chip-row-scroll">
      <button
        v-if="canAggregate"
        class="chip chip-lg"
        :class="{ active: isAll }"
        @click="switchSource(ALL_ID)"
      >
        <Icon v-if="isAll" name="check" :size="16" />全部源 {{ sources.length }}
      </button>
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
    <p v-if="!isAll && currentDescription" class="source-note">
      <span :class="{ 'source-note-clamp': descriptionLong && !noteExpanded }">{{ currentDescription }}</span>
      <button
        v-if="descriptionLong"
        type="button"
        class="source-note-toggle"
        @click="noteExpanded = !noteExpanded"
      >{{ noteExpanded ? "收起" : "展开" }}</button>
    </p>

    <!-- 聚合搜索：进度 + 按源分组 -->
    <template v-if="isAll">
      <div class="agg-progress" role="status">
        <div class="agg-progress-bar"><span :style="{ width: `${aggProgress}%` }"></span></div>
        <p>
          <template v-if="aggLoading">正在搜索…已完成 {{ aggDone }}/{{ aggTotal }} 个源</template>
          <template v-else>已搜完 {{ aggTotal }} 个源</template>
          · 共 {{ aggFound }} 本<template v-if="aggFailed"> · {{ aggFailed }} 个源失败</template>
        </p>
      </div>

      <section v-for="g in groups" :key="g.sourceId" class="agg-group">
        <div class="agg-group-head">
          <h2>{{ g.sourceName }}</h2>
          <span v-if="g.status === 'loading'" class="agg-group-state">
            <span class="spinner agg-spinner"></span>搜索中
          </span>
          <span v-else-if="g.status === 'done'" class="agg-group-state">{{ groupVisible(g).visible.length }} 本</span>
          <span v-else class="agg-group-state agg-group-error">失败</span>
        </div>
        <div v-if="g.status === 'done' && groupVisible(g).visible.length" class="manga-grid">
          <MangaCard
            v-for="m in groupVisible(g).visible"
            :key="`${m.sourceId}:${m.id}`"
            :title="m.title"
            :cover-url="m.coverUrl"
            :sub="m.author ?? ''"
            :blurred="coverBlurred(m, sources.find((s) => s.id === g.sourceId)?.adult)"
            @open="openManga(m)"
          />
        </div>
        <p v-else-if="g.status === 'done'" class="agg-group-empty">
          {{ groupVisible(g).hiddenCount ? `结果已被屏蔽设置隐藏 ${groupVisible(g).hiddenCount} 本` : "这个源没找到" }}
        </p>
        <div v-else-if="g.status === 'error'" class="agg-group-empty agg-group-error-row">
          <span>{{ g.error }}</span>
          <button class="btn-tonal agg-retry" @click="retryGroup(g)">重试</button>
        </div>
      </section>

      <p v-if="aggHidden && aggFound" class="privacy-hidden-note">
        已按屏蔽与隐私设置隐藏 {{ aggHidden }} 本
      </p>
      <div v-if="!aggLoading && aggFound === 0 && aggFailed < aggTotal" class="empty-state empty-state-compact">
        <div class="empty-icon"><Icon name="search" :size="34" /></div>
        <div class="empty-title">全部源都没找到</div>
        <p>{{ aggHidden ? `另有 ${aggHidden} 本被屏蔽设置隐藏，可在设置 → 屏蔽与隐私里调整。` : "换个关键词试试。" }}</p>
      </div>
    </template>

    <!-- 单源搜索 -->
    <template v-else>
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

    <div v-else-if="visibleResults.visible.length === 0" class="empty-state">
      <div class="empty-icon"><Icon name="search" :size="34" /></div>
      <div class="empty-title">{{ isNovel ? "没有找到相关小说" : "没有找到相关漫画" }}</div>
      <p v-if="visibleResults.hiddenCount">
        {{ visibleResults.hiddenCount }} 本结果已被关键词屏蔽 / NSFW 安全模式隐藏，
        可在设置 → 屏蔽与隐私里调整。
      </p>
      <p v-else>换个关键词试试，或清空搜索看热门列表，或切到「全部源」一起找。</p>
    </div>

    <template v-else>
      <div class="manga-grid">
        <MangaCard
          v-for="m in visibleResults.visible"
          :key="`${m.sourceId}:${m.id}`"
          :title="m.title"
          :cover-url="m.coverUrl"
          :sub="m.author ?? ''"
          :blurred="coverBlurred(m, singleSourceAdult)"
          @open="openManga(m)"
        />
      </div>
      <p v-if="visibleResults.hiddenCount" class="privacy-hidden-note">
        已按屏蔽与隐私设置隐藏 {{ visibleResults.hiddenCount }} 本
      </p>
    </template>
    </template>
    </template>
  </div>
</template>

<style scoped>
.source-note-clamp {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.source-note-toggle {
  color: var(--primary);
  font-size: 12px;
  font-weight: 600;
  padding: 2px 0 2px 6px;
}
.search-submit-btn {
  flex-shrink: 0;
  padding: 10px 18px;
  border-radius: 999px;
  background: var(--primary);
  color: var(--on-primary);
  font-size: 14px;
  font-weight: 700;
  box-shadow: var(--primary-shadow);
}
.search-submit-btn:active { transform: scale(0.96); }
</style>
