<script setup lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from "vue";
import { displayGroupsOf, listSources, UNGROUPED } from "../sources";
import { loadStoredSources } from "../sources/venera";
import { loadGroupOverrides } from "../sourceCheck";
import { ACCENTS, homeSourceIdFor, settings, setAccent, setContentMode, setHomeSource, setTheme } from "../store";
import type { MangaSummary } from "../types";
import MangaCard from "../components/MangaCard.vue";
import HomeCarousel from "../components/HomeCarousel.vue";
import Icon from "../components/Icon.vue";
import { registerBackHandler } from "../back";
import { coverBlurred, filterByPrivacy } from "../privacy";
import { unreadFeedCount } from "../updates";
import { getPageCache, setPageCache } from "../pageCache";

const emit = defineEmits<{
  open: [sourceId: string, mangaId: string];
  search: [sourceId: string, keyword: string];
  goHistory: []; goFeed: []; goLatest: [];
  goSources: [];
  goRepo: [];
}>();

const sources = computed(() => listSources(settings.contentMode));
/**
 * 切源弹层按分组展示（源管理里分好的组在这里也要看得见、找得到）：
 * 此前弹层是平铺列表，分组信息完全不显示，用户反馈「分类后在切换
 * 那边不显示」。多分组源在每个组出现；没有命名分组时保持平铺。
 */
const pickerGroups = computed(() => {
  const overrides = loadGroupOverrides();
  const storedByKey = new Map(loadStoredSources().map((x) => [x.key, x]));
  const groups = new Map<string, typeof sources.value>();
  for (const src of sources.value) {
    const stored = storedByKey.get(src.id.replace(/^venera:/, ""));
    const names = stored ? displayGroupsOf(stored, overrides) : [UNGROUPED];
    for (const g of names) {
      const list = groups.get(g) ?? [];
      list.push(src);
      groups.set(g, list);
    }
  }
  const named = [...groups.keys()].some((g) => g !== UNGROUPED);
  if (!named) return [{ name: "", list: sources.value }];
  return [...groups.entries()]
    .sort(([a], [b]) => (a === UNGROUPED ? 1 : b === UNGROUPED ? -1 : a.localeCompare(b, "zh")))
    .map(([name, list]) => ({ name, list }));
});
const allSourceCount = computed(() => listSources().length);
const isNovel = computed(() => settings.contentMode === "novel");
const modeLabel = computed(() => isNovel.value ? "小说" : "漫画");
const sourceLabel = computed(() => isNovel.value ? "书源" : "漫画源");

/** 当前首页源：设置里选的（且有 explore），否则第一个有 explore 的插件源；无源时 undefined */
const current = computed(() => {
  const picked = sources.value.find((s) => s.id === homeSourceIdFor(settings.contentMode));
  if (picked?.explore?.length) return picked;
  return sources.value.find((s) => s.explore?.length) ?? sources.value[0];
});
const sections = computed(() => current.value?.explore ?? []);

/** 首页源指向已删除的源（如旧演示源）时，自动改记为第一个插件源（优先有 explore 的） */
watch(
  [sources, () => homeSourceIdFor(settings.contentMode)],
  ([list, pickedId]) => {
    if (!pickedId || !list.length) return;
    if (list.some((s) => s.id === pickedId)) return;
    setHomeSource((list.find((s) => s.explore?.length) ?? list[0]).id);
  },
  { immediate: true },
);

const sectionIdx = ref(0);
const sectionsExpanded = ref(false);
const categoryIdx = ref(0);
watch(sections, (list) => {
  if (sectionIdx.value >= list.length) sectionIdx.value = Math.max(0, list.length - 1);
});
const section = computed(() => sections.value[sectionIdx.value]);
watch(section, (sec) => {
  const n = sec?.categories?.length ?? 0;
  if (categoryIdx.value >= n) categoryIdx.value = 0;
});

const items = ref<MangaSummary[]>([]);
const parts = ref<{ title: string; items: MangaSummary[] }[]>([]);
const page = ref(0);
const maxPage = ref<number | undefined>(undefined);
const hasMore = ref(false);
const loading = ref(false);
const loadingMore = ref(false);
const error = ref("");
const showPicker = ref(false);
const showQuick = ref(false);
// 底部弹层/快捷面板打开时，返回键先关浮层（后开的先关）
let unregisterOverlay: (() => void) | undefined;
watch([showPicker, showQuick], ([picker, quick]) => {
  unregisterOverlay?.();
  unregisterOverlay = picker || quick
    ? registerBackHandler(() => {
        if (showQuick.value) showQuick.value = false;
        else showPicker.value = false;
        return true;
      })
    : undefined;
});
onBeforeUnmount(() => unregisterOverlay?.());

/** 快捷入口「切换」：漫画/小说两体系互切，首页源切到该体系上次用的源 */
function switchMode() {
  showQuick.value = false;
  setContentMode(isNovel.value ? "comic" : "novel");
  sectionIdx.value = 0; categoryIdx.value = 0;
  window.scrollTo({ top: 0 });
}
function quickAction(fn: () => void) {
  showQuick.value = false;
  fn();
}
let loadSeq = 0;

/* 返回秒开：分区数据+滚动位置会话缓存（详情返回首页不重新请求） */
interface HomeCache {
  items: MangaSummary[]; parts: { title: string; items: MangaSummary[] }[];
  page: number; maxPage?: number; hasMore: boolean; scrollY: number;
}
const homeKey = () => `home:${current.value?.id ?? ""}:${sectionIdx.value}:${categoryIdx.value}`;
let savedScrollY = 0;
function saveHomeCache() {
  if (!current.value || (!items.value.length && !parts.value.length)) return;
  setPageCache(homeKey(), {
    items: items.value, parts: parts.value, page: page.value,
    maxPage: maxPage.value, hasMore: hasMore.value, scrollY: savedScrollY,
  } satisfies HomeCache);
  setPageCache("home:last", { sourceId: current.value.id, sectionIdx: sectionIdx.value, categoryIdx: categoryIdx.value });
}
function restoreHomeCache(): boolean {
  const c = getPageCache<HomeCache>(homeKey());
  if (!c) return false;
  items.value = c.items; parts.value = c.parts; page.value = c.page;
  maxPage.value = c.maxPage; hasMore.value = c.hasMore; error.value = "";
  savedScrollY = c.scrollY;
  void nextTick(() => window.scrollTo(0, c.scrollY));
  return true;
}
function onHomeScroll() { savedScrollY = window.scrollY; }

/* 屏蔽与隐私：关键词命中/成人隐藏的先过滤，轮播与网格共用过滤结果 */
const visibleItems = computed(() => filterByPrivacy(items.value, current.value?.adult));
const visibleParts = computed(() =>
  parts.value.map((p) => ({ title: p.title, ...filterByPrivacy(p.items, current.value?.adult) })),
);
const privacyHiddenCount = computed(
  () =>
    visibleItems.value.hiddenCount +
    visibleParts.value.reduce((n, p) => n + p.hiddenCount, 0),
);

/** 轮播取当前分区前几本：普通列表取 items，分组型取第一个分组；
 *  安全模式模糊时成人条目不进全幅轮播（大图模糊也不合适，直接排除） */
const carouselItems = computed(() => {
  const list = visibleItems.value.visible.length
    ? visibleItems.value.visible
    : (visibleParts.value[0]?.visible ?? []);
  return list.filter((m) => !coverBlurred(m, current.value?.adult));
});
const carouselKey = computed(
  () => `${current.value?.id ?? ""}:${sectionIdx.value}:${categoryIdx.value}`,
);
/** 有足够封面可轮播（或正在加载分区）时用全幅大图布局，否则回退顶部栏+源名 */
const heroMode = computed(
  () =>
    settings.homeCarousel &&
    sections.value.length > 0 &&
    (loading.value ||
      carouselItems.value.filter((m) => m.coverUrl).slice(0, 5).length >= 2),
);

async function loadFirst(force = false) {
  const sec = section.value;
  items.value = [];
  parts.value = [];
  page.value = 0;
  maxPage.value = undefined;
  hasMore.value = false;
  error.value = "";
  if (!sec) return;
  if (!force && restoreHomeCache()) return;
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
    savedScrollY = 0;
    saveHomeCache();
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
    saveHomeCache();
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
  saveHomeCache();
  sectionIdx.value = i;
  categoryIdx.value = 0;
  loadFirst();
}

function pickCategory(i: number) {
  if (categoryIdx.value === i) return;
  saveHomeCache();
  categoryIdx.value = i;
  loadFirst();
}

watch(() => current.value?.id, (id, old) => {
  if (!old || id === old) return;
  if (items.value.length || parts.value.length) {
    setPageCache(`home:${old}:${sectionIdx.value}:${categoryIdx.value}`, {
      items: items.value, parts: parts.value, page: page.value,
      maxPage: maxPage.value, hasMore: hasMore.value, scrollY: savedScrollY,
    } satisfies HomeCache);
  }
  sectionIdx.value = 0;
  categoryIdx.value = 0;
  loadFirst();
});

// 源列表变化（如刚在设置里加了源）时，若当前无内容则重试
onActivated(() => {
  if (!items.value.length && !parts.value.length && !loading.value) loadFirst();
});
onDeactivated(() => { showQuick.value = false; showPicker.value = false; saveHomeCache(); });
onBeforeUnmount(() => { saveHomeCache(); window.removeEventListener("scroll", onHomeScroll); });
onMounted(() => {
  window.addEventListener("scroll", onHomeScroll, { passive: true });
  // 返回首页：恢复上次源/分区/分类，再走缓存（无缓存才请求）
  const last = getPageCache<{ sourceId: string; sectionIdx: number; categoryIdx: number }>("home:last");
  if (last && last.sourceId === current.value?.id) {
    sectionIdx.value = Math.min(last.sectionIdx, Math.max(0, sections.value.length - 1));
    categoryIdx.value = last.categoryIdx;
  }
  void loadFirst();
});
</script>

<template>
  <div class="page home-page" :class="{ 'home-hero': heroMode }">
    <!-- 顶部浮层：白色高透毛玻璃胶囊（主色大圆四宫格+源名+下拉）；点开快捷面板（面板里源卡切源）。搜索在底栏右侧圆钮 -->
    <div class="home-topbar">
      <div class="home-top-capsule">
        <button
          class="home-source-btn" aria-label="快捷入口"
          @click="allSourceCount ? (showQuick = true) : emit('goRepo')"
        >
          <span class="home-source-icon"><Icon name="grid" :size="20" /></span>
          <span class="home-source-name">{{ current?.name ?? "未添加源" }}</span>
          <Icon name="chevronDown" :size="15" class="home-source-chev" />
        </button>
      </div>
    </div>

    <div v-if="heroMode && loading" class="carousel-skeleton" aria-hidden="true"></div>
    <HomeCarousel
      v-else-if="heroMode"
      :items="carouselItems"
      :reset-key="carouselKey"
      :paused="showQuick || showPicker"
      @open="(sid, mid) => emit('open', sid, mid)"
    />

    <div v-if="sections.length" class="chip-row chip-row-sections" :class="{ expanded: sectionsExpanded }">
      <button
        v-for="(sec, i) in sections"
        :key="`${i}-${sec.title}`"
        class="chip chip-lg"
        :class="{ active: i === sectionIdx }"
        @click="pickSection(i)"
      >{{ sec.title }}</button>
      <button v-if="sections.length > 8" class="chip chip-lg chip-expand"
        @click="sectionsExpanded = !sectionsExpanded">{{ sectionsExpanded ? "收起" : `展开 ${sections.length}` }}</button>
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

    <div v-if="!sources.length" class="empty-state">
      <div class="empty-icon"><Icon name="compass" :size="34" /></div>
      <div class="empty-title">还没有{{ sourceLabel }}</div>
      <p>软件本身不带{{ modeLabel }}内容，去插件仓库安装一个{{ sourceLabel }}就能开始看。</p>
      <button class="btn-tonal" @click="emit('goRepo')">去插件仓库安装</button>
      <button v-if="allSourceCount" class="btn-tonal" @click="switchMode">切换到{{ isNovel ? "漫画" : "小说" }}</button>
    </div>

    <div v-else-if="loading" class="manga-grid" aria-label="加载中">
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
      <button class="btn-tonal" @click="loadFirst(true)">重试</button>
    </div>

    <div v-else-if="!sections.length" class="empty-state">
      <div class="empty-icon"><Icon name="compass" :size="34" /></div>
      <div class="empty-title">这个源没有发现页</div>
      <p>点左上角换一个源，或点底部搜索找{{ modeLabel }}。</p>
    </div>

    <template v-else>
      <template v-if="visibleParts.some((p) => p.visible.length)">
        <section v-for="(part, pi) in visibleParts" :key="pi" class="home-part">
          <h2 v-if="part.title && part.visible.length" class="part-title">{{ part.title }}</h2>
          <div v-if="part.visible.length" class="manga-grid">
            <MangaCard
              v-for="m in part.visible"
              :key="`${m.sourceId}:${m.id}`"
              :title="m.title"
              :cover-url="m.coverUrl"
              :sub="m.author ?? ''"
              :blurred="coverBlurred(m, current?.adult)"
              @open="emit('open', m.sourceId, m.id)"
            />
          </div>
        </section>
      </template>
      <div v-else-if="visibleItems.visible.length" class="manga-grid">
        <MangaCard
          v-for="m in visibleItems.visible"
          :key="`${m.sourceId}:${m.id}`"
          :title="m.title"
          :cover-url="m.coverUrl"
          :sub="m.author ?? ''"
          :blurred="coverBlurred(m, current?.adult)"
          @open="emit('open', m.sourceId, m.id)"
        />
      </div>
      <div v-else class="empty-state">
        <div class="empty-icon"><Icon name="compass" :size="34" /></div>
        <div class="empty-title">这里暂时没有内容</div>
        <p v-if="privacyHiddenCount">
          本页 {{ privacyHiddenCount }} 本已被关键词屏蔽 / NSFW 安全模式隐藏，
          可在设置 → 屏蔽与隐私里调整。
        </p>
        <p v-else>
          「{{ current?.name }}」的「{{ section?.title }}」分区返回了空列表，
          可能是源站暂时无数据、接口变化，或当前网络出口被源站拦截。
        </p>
        <button class="btn-tonal" :disabled="loading" @click="loadFirst(true)">重试</button>
      </div>

      <p v-if="privacyHiddenCount && (visibleItems.visible.length || visibleParts.some((p) => p.visible.length))" class="privacy-hidden-note">
        已按屏蔽与隐私设置隐藏 {{ privacyHiddenCount }} 本
      </p>

      <p v-if="error" class="manager-msg">{{ error }}</p>
      <div v-if="hasMore" class="load-more-row">
        <button class="btn-tonal" :disabled="loadingMore" @click="loadMore">
          {{ loadingMore ? "加载中…" : "加载更多" }}
        </button>
      </div>
    </template>

    <!-- 切换漫画源：底部弹层 -->
    <Teleport to="body">
    <div v-if="showPicker" class="sheet-mask" @click.self="showPicker = false">
      <section class="source-sheet" role="dialog" aria-label="切换源">
        <div class="sheet-handle" aria-hidden="true"></div>
        <div class="sheet-head">
          <div class="sheet-head-main">
            <h2>切换{{ sourceLabel }}</h2>
            <p>共 {{ sources.length }} 个</p>
          </div>
          <button
            class="sheet-round-btn"
            aria-label="源管理"
            @click="showPicker = false; emit('goSources')"
          >
            <Icon name="settings" :size="20" />
          </button>
          <button class="sheet-round-btn" aria-label="关闭" @click="showPicker = false">
            <Icon name="x" :size="20" />
          </button>
        </div>
        <div class="source-sheet-list">
          <template v-for="g in pickerGroups" :key="g.name || 'all'">
          <p v-if="g.name" class="source-sheet-group">{{ g.name }} · {{ g.list.length }}</p>
          <button
            v-for="s in g.list"
            :key="`${g.name}:${s.id}`"
            class="source-sheet-item"
            :class="{ active: s.id === current?.id, dim: !s.explore?.length }"
            @click="pickSource(s.id)"
          >
            <span class="source-sheet-icon"><Icon name="book" :size="22" /></span>
            <span class="source-sheet-main">
              <span class="source-sheet-name">{{ s.name }}</span>
              <small v-if="s.explore?.length">{{ s.explore.map((e) => e.title).join(" · ") }}</small>
              <small v-else>只能搜索 · 点按去搜索</small>
            </span>
            <Icon v-if="s.id === current?.id" name="check" :size="22" class="source-sheet-check" />
          </button>
          </template>
        </div>
      </section>
    </div>
    </Teleport>

    <!-- 快捷入口：高透毛玻璃面板浮在大图上；历史与更新流只在这里进（书架在底栏，不重复放）。
         常驻预渲染只切 class：每次 v-if 新挂载时 backdrop-filter 首帧未生效会闪一下 -->
    <Teleport to="body">
    <div
      class="quick-mask"
      :class="{ open: showQuick }"
      :aria-hidden="!showQuick"
      :inert="!showQuick"
      @click.self="showQuick = false"
    >
      <section class="quick-panel" role="dialog" aria-label="快捷入口">
        <div class="quick-head">
          <span>快捷入口</span>
          <button class="sheet-round-btn" aria-label="关闭" @click="showQuick = false">
            <Icon name="x" :size="17" />
          </button>
        </div>

        <button
          class="quick-source-card"
          @click="showQuick = false; showPicker = true"
        >
          <span class="home-source-icon"><Icon name="grid" :size="16" /></span>
          <span class="quick-source-main">
            <span class="quick-source-name">{{ current?.name ?? "未添加源" }}</span>
            <small>{{ sources.length }} 个{{ sourceLabel }} · 轻点切换{{ sourceLabel }}</small>
          </span>
          <Icon name="chevronRight" :size="18" class="quick-source-chev" />
        </button>

        <div class="quick-grid">
          <button class="quick-item" @click="quickAction(() => emit('goHistory'))">
            <span class="quick-circle"><Icon name="history" :size="19" /></span>历史
          </button>
          <button class="quick-item" @click="quickAction(() => emit('goFeed'))">
            <span class="quick-circle">
              <Icon name="bell" :size="19" />
              <span v-if="unreadFeedCount" class="quick-badge">
                {{ unreadFeedCount > 99 ? "99+" : unreadFeedCount }}
              </span>
            </span>更新
          </button>
          <button class="quick-item" @click="quickAction(() => emit('goLatest'))">
            <span class="quick-circle"><Icon name="sparkles" :size="19" /></span>最新
          </button>
          <button class="quick-item" @click="switchMode">
            <span class="quick-circle"><Icon name="swap" :size="19" /></span>切换{{ isNovel ? "漫画" : "小说" }}
          </button>
          <button class="quick-item" @click="quickAction(() => loadFirst(true))">
            <span class="quick-circle"><Icon name="refresh" :size="19" /></span>刷新
          </button>
          <button
            class="quick-item"
            @click="setTheme(settings.theme === 'light' ? 'dark' : 'light')"
          >
            <span class="quick-circle">
              <Icon :name="settings.theme === 'light' ? 'moon' : 'sun'" :size="19" />
            </span>{{ settings.theme === "light" ? "深色" : "浅色" }}
          </button>
        </div>

        <div class="quick-style-label">风格</div>
        <div class="quick-styles">
          <button
            v-for="a in ACCENTS"
            :key="a.id"
            class="quick-style"
            :class="{ active: settings.accent === a.id }"
            :aria-label="`风格 ${a.name}`"
            @click="setAccent(a.id)"
          >
            <span
              class="quick-style-dot"
              :style="{ '--accent': settings.theme === 'dark' ? a.dark.primary : a.light.primary }"
            ><Icon v-if="settings.accent === a.id" name="check" :size="14" /></span>
            <span class="quick-style-name">{{ a.name }}</span>
          </button>
        </div>
      </section>
    </div>
    </Teleport>
  </div>
</template>
