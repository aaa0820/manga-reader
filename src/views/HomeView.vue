<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { listSources } from "../sources";
import { settings, setHomeSource } from "../store";
import type { MangaSummary } from "../types";
import MangaCard from "../components/MangaCard.vue";
import HomeCarousel from "../components/HomeCarousel.vue";
import Icon from "../components/Icon.vue";
import { registerBackHandler } from "../back";

const emit = defineEmits<{
  open: [sourceId: string, mangaId: string];
  search: [sourceId: string, keyword: string];
  goHistory: [];
}>();

const sources = computed(() => listSources());

/** 当前首页源：设置里选的（且有 explore），否则第一个有 explore 的源 */
const current = computed(() => {
  const picked = sources.value.find((s) => s.id === settings.homeSourceId);
  if (picked?.explore?.length) return picked;
  return sources.value.find((s) => s.explore?.length) ?? sources.value[0];
});
const sections = computed(() => current.value.explore ?? []);

const sectionIdx = ref(0);
const categoryIdx = ref(0);
const section = computed(() => sections.value[sectionIdx.value]);

const items = ref<MangaSummary[]>([]);
const parts = ref<{ title: string; items: MangaSummary[] }[]>([]);
const page = ref(0);
const maxPage = ref<number | undefined>(undefined);
const hasMore = ref(false);
const loading = ref(false);
const loadingMore = ref(false);
const error = ref("");
const showPicker = ref(false);
// 抽屉打开时，返回键先关抽屉
let unregisterPicker: (() => void) | undefined;
watch(showPicker, (open) => {
  unregisterPicker?.();
  unregisterPicker = open
    ? registerBackHandler(() => { showPicker.value = false; return true; })
    : undefined;
});
onBeforeUnmount(() => unregisterPicker?.());
let loadSeq = 0;

/** 轮播取当前分区前几本：普通列表取 items，分组型取第一个分组 */
const carouselItems = computed(() =>
  items.value.length ? items.value : (parts.value[0]?.items ?? []),
);
const carouselKey = computed(
  () => `${current.value.id}:${sectionIdx.value}:${categoryIdx.value}`,
);
/** 有足够封面可轮播（或正在加载分区）时用全幅大图布局，否则回退顶部栏+源名 */
const heroMode = computed(
  () =>
    sections.value.length > 0 &&
    (loading.value ||
      carouselItems.value.filter((m) => m.coverUrl).slice(0, 5).length >= 2),
);

async function loadFirst() {
  const sec = section.value;
  items.value = [];
  parts.value = [];
  page.value = 0;
  maxPage.value = undefined;
  hasMore.value = false;
  error.value = "";
  if (!sec) return;
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const r = await sec.load(1, categoryIdx.value);
    if (seq !== loadSeq) return;
    items.value = r.items ?? [];
    parts.value = r.parts ?? [];
    page.value = 1;
    maxPage.value = r.maxPage;
    hasMore.value = r.hasMore ?? (r.maxPage != null ? page.value < r.maxPage : false);
  } catch (e) {
    if (seq !== loadSeq) return;
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

async function loadMore() {
  const sec = section.value;
  if (!sec || loading.value || loadingMore.value || !hasMore.value) return;
  const seq = loadSeq;
  loadingMore.value = true;
  try {
    const next = page.value + 1;
    const r = await sec.load(next, categoryIdx.value);
    if (seq !== loadSeq) return;
    if (r.items?.length) {
      const seen = new Set(items.value.map((m) => m.id));
      items.value = [...items.value, ...r.items.filter((m) => !seen.has(m.id))];
    }
    if (r.parts?.length) parts.value = [...parts.value, ...r.parts];
    page.value = next;
    maxPage.value = r.maxPage ?? maxPage.value;
    hasMore.value = r.hasMore ??
      (maxPage.value != null ? page.value < maxPage.value : (r.items?.length ?? 0) > 0);
    if (!r.items?.length && !r.parts?.length) hasMore.value = false;
  } catch (e) {
    if (seq === loadSeq) error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loadingMore.value = false;
  }
}

function pickSource(id: string) {
  const s = sources.value.find((x) => x.id === id);
  showPicker.value = false;
  if (!s) return;
  if (!s.explore?.length) {
    // 只能搜索的源：跳到搜索页
    emit("search", id, "");
    return;
  }
  setHomeSource(id);
  sectionIdx.value = 0;
  categoryIdx.value = 0;
}

function pickSection(i: number) {
  if (sectionIdx.value === i) return;
  sectionIdx.value = i;
  categoryIdx.value = 0;
  loadFirst();
}

function pickCategory(i: number) {
  if (categoryIdx.value === i) return;
  categoryIdx.value = i;
  loadFirst();
}

watch(() => current.value.id, () => {
  sectionIdx.value = 0;
  categoryIdx.value = 0;
  loadFirst();
});

// 源列表变化（如刚在设置里加了源）时，若当前无内容则重试
onActivated(() => {
  if (!items.value.length && !parts.value.length && !loading.value) loadFirst();
});
onMounted(loadFirst);
</script>

<template>
  <div class="page home-page" :class="{ 'home-hero': heroMode }">
    <!-- 顶部浮层：左源名胶囊（点开抽屉换源）+ 右圆形搜索按钮；全幅轮播时浮在大图上 -->
    <div class="home-topbar">
      <button class="home-source-btn" aria-label="选择首页源" @click="showPicker = true">
        <span class="home-source-icon"><Icon name="grid" :size="20" /></span>
        <span class="home-source-name">{{ current.name }}</span>
        <Icon name="chevronDown" :size="16" class="home-source-chev" />
      </button>
      <button class="round-btn home-search-btn" aria-label="搜索" @click="emit('search', current.id, '')">
        <Icon name="search" :size="24" />
      </button>
    </div>

    <div v-if="heroMode && loading" class="carousel-skeleton" aria-hidden="true"></div>
    <HomeCarousel
      v-else-if="heroMode"
      :items="carouselItems"
      :reset-key="carouselKey"
      @open="(sid, mid) => emit('open', sid, mid)"
    />

    <div v-if="sections.length" class="chip-row">
      <button
        v-for="(sec, i) in sections"
        :key="`${i}-${sec.title}`"
        class="chip chip-lg"
        :class="{ active: i === sectionIdx }"
        @click="pickSection(i)"
      >{{ sec.title }}</button>
    </div>
    <div v-if="section?.categories?.length" class="chip-row chip-row-sub">
      <button
        v-for="(c, i) in section.categories"
        :key="c"
        class="chip"
        :class="{ active: i === categoryIdx }"
        @click="pickCategory(i)"
      >{{ c }}</button>
    </div>

    <div v-if="loading" class="manga-grid" aria-label="加载中">
      <div v-for="i in 9" :key="i" class="skeleton">
        <div class="cover" style="position: relative; aspect-ratio: 3 / 4.2; border-radius: 14px"></div>
        <div class="sk-line"></div>
        <div class="sk-line short"></div>
      </div>
    </div>

    <div v-else-if="error && !items.length && !parts.length" class="empty-state error-state">
      <div class="empty-icon"><Icon name="alert" :size="34" /></div>
      <div class="empty-title">加载失败</div>
      <p>{{ error }}</p>
      <button class="btn-tonal" @click="loadFirst">重试</button>
    </div>

    <div v-else-if="!sections.length" class="empty-state">
      <div class="empty-icon"><Icon name="compass" :size="34" /></div>
      <div class="empty-title">这个源没有发现页</div>
      <p>点左上角换一个源，或点右上角搜索找漫画。</p>
    </div>

    <template v-else>
      <template v-if="parts.length">
        <section v-for="(part, pi) in parts" :key="pi" class="home-part">
          <h2 v-if="part.title" class="part-title">{{ part.title }}</h2>
          <div class="manga-grid">
            <MangaCard
              v-for="m in part.items"
              :key="`${m.sourceId}:${m.id}`"
              :title="m.title"
              :cover-url="m.coverUrl"
              :sub="m.author ?? ''"
              @open="emit('open', m.sourceId, m.id)"
            />
          </div>
        </section>
      </template>
      <div v-else-if="items.length" class="manga-grid">
        <MangaCard
          v-for="m in items"
          :key="`${m.sourceId}:${m.id}`"
          :title="m.title"
          :cover-url="m.coverUrl"
          :sub="m.author ?? ''"
          @open="emit('open', m.sourceId, m.id)"
        />
      </div>
      <div v-else class="empty-state">
        <div class="empty-icon"><Icon name="compass" :size="34" /></div>
        <div class="empty-title">这里暂时没有内容</div>
        <p>换个分区或源看看。</p>
      </div>

      <p v-if="error" class="manager-msg">{{ error }}</p>
      <div v-if="hasMore" class="load-more-row">
        <button class="btn-tonal" :disabled="loadingMore" @click="loadMore">
          {{ loadingMore ? "加载中…" : "加载更多" }}
        </button>
      </div>
    </template>

    <!-- 首页源选择抽屉 -->
    <div v-if="showPicker" class="drawer-mask" @click.self="showPicker = false">
      <aside class="drawer">
        <h2>首页内容</h2>
        <p class="drawer-sub">选择首页展示哪个源的推荐、榜单和分类</p>
        <button
          v-for="s in sources"
          :key="s.id"
          class="drawer-item"
          :class="{ active: s.id === current.id, dim: !s.explore?.length }"
          @click="pickSource(s.id)"
        >
          <span class="drawer-item-main">
            <span class="drawer-item-name">{{ s.name }}</span>
            <small v-if="s.explore?.length">{{ s.explore.map((e) => e.title).join(" · ") }}</small>
            <small v-else>这个源只能搜索</small>
          </span>
          <Icon v-if="s.id === current.id" name="check" :size="20" />
        </button>
      </aside>
    </div>
  </div>
</template>
