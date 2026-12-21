<script setup lang="ts">
import { computed, onActivated, onMounted, ref } from "vue";
import { t } from "../i18n";
import { listSources } from "../sources";
import type { ExploreSection, MangaSource, MangaSummary } from "../types";
import MangaCard from "../components/MangaCard.vue";
import EmptyState from "../components/EmptyState.vue";
import Icon from "../components/Icon.vue";
import { coverBlurred, filterByPrivacy } from "../privacy";
import { settings } from "../store";

/**
 * 多源最新混排：各启用源的「最新/更新」分区聚合到一页，
 * 按源轮流交错排（一个源不霸屏），卡片标注来源源。
 * 区别于更新流（书架新话）：这里是源站最新上架/更新的漫画。
 * 没有最新分区的源用第一个发现分区；没有发现页的源用空关键词搜索兜底。
 */
const emit = defineEmits<{
  open: [sourceId: string, mangaId: string];
  back: [];
  goRepo: [];
}>();

const CONCURRENCY = 4;
const TIMEOUT_MS = 45_000;
const PER_SOURCE_LIMIT = 30;
const LATEST_RE = /最新|更新|最近|新上|new|latest|recent|update/i;

interface SourceLatest {
  source: MangaSource;
  /** 实际用的分区名（界面标注每个源取的是哪一页） */
  sectionTitle: string;
  status: "loading" | "done" | "error";
  items: MangaSummary[];
  error: string;
}

const groups = ref<SourceLatest[]>([]);
const doneCount = ref(0);
const loading = computed(
  () => groups.value.length > 0 && doneCount.value < groups.value.length,
);
const failed = computed(() => groups.value.filter((g) => g.status === "error"));

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("请求超时")), ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

/** 给一个源挑「最新」分区：标题命中最新/更新优先，其次第一个非分类/排行榜分区 */
function pickSection(source: MangaSource): { section: ExploreSection; category: number } | null {
  const sections = source.explore ?? [];
  if (!sections.length) return null;
  const latest = sections.find((s) => LATEST_RE.test(s.title));
  const section =
    latest ??
    sections.find((s) => !/分类|排行|榜/.test(s.title)) ??
    sections[0];
  // 分类型分区（如排行榜周期/分类里带「最新」项）挑命中最新的一项
  let category = 0;
  if (section.categories?.length) {
    const i = section.categories.findIndex((c) => LATEST_RE.test(c));
    if (i >= 0) category = i;
  }
  return { section, category };
}

async function loadGroup(group: SourceLatest, seq: number) {
  group.status = "loading";
  group.error = "";
  try {
    const picked = pickSection(group.source);
    let items: MangaSummary[];
    if (picked) {
      group.sectionTitle = picked.section.categories?.length
        ? `${picked.section.title} · ${picked.section.categories[picked.category]}`
        : picked.section.title;
      const r = await withTimeout(
        picked.section.load(1, picked.category),
        TIMEOUT_MS,
      );
      items = r.items ?? (r.parts ?? []).flatMap((p) => p.items);
    } else {
      group.sectionTitle = "热门";
      items = await withTimeout(group.source.search(""), TIMEOUT_MS);
    }
    if (seq !== loadSeq) return;
    const seen = new Set<string>();
    group.items = items
      .map((m) => ({ ...m, sourceId: group.source.id }))
      .filter((m) => {
        if (seen.has(m.id)) return false;
        seen.add(m.id);
        return true;
      })
      .slice(0, PER_SOURCE_LIMIT);
    group.status = "done";
  } catch (e) {
    if (seq !== loadSeq) return;
    group.items = [];
    group.status = "error";
    group.error = e instanceof Error ? e.message : String(e);
  } finally {
    if (seq === loadSeq) doneCount.value++;
  }
}

let loadSeq = 0;
async function loadAll() {
  const seq = ++loadSeq;
  const sources = listSources(settings.contentMode);
  groups.value = sources.map((source) => ({
    source,
    sectionTitle: "",
    status: "loading" as const,
    items: [],
    error: "",
  }));
  doneCount.value = 0;
  const queue = [...groups.value];
  const workers = Array.from(
    { length: Math.min(CONCURRENCY, queue.length) },
    async () => {
      for (let g = queue.shift(); g; g = queue.shift()) {
        if (seq !== loadSeq) return;
        await loadGroup(g, seq);
      }
    },
  );
  await Promise.all(workers);
}

async function retryGroup(group: SourceLatest) {
  if (group.status === "loading") return;
  doneCount.value = Math.max(0, doneCount.value - 1);
  await loadGroup(group, loadSeq);
}

/** 混排：各源轮流出一本交错排；屏蔽/成人隐藏的先过滤 */
const mixed = computed(() => {
  const perSource = groups.value.map((g) => ({
    group: g,
    visible: filterByPrivacy(g.items, g.source.adult).visible,
  }));
  const out: { manga: MangaSummary; sourceName: string; adult?: boolean }[] = [];
  const max = Math.max(0, ...perSource.map((p) => p.visible.length));
  for (let i = 0; i < max; i++) {
    for (const p of perSource) {
      const manga = p.visible[i];
      if (manga) out.push({ manga, sourceName: p.group.source.name, adult: p.group.source.adult });
    }
  }
  return out;
});
const hiddenCount = computed(() =>
  groups.value.reduce(
    (n, g) => n + filterByPrivacy(g.items, g.source.adult).hiddenCount,
    0,
  ),
);
const progress = computed(() =>
  groups.value.length
    ? Math.round((doneCount.value / groups.value.length) * 100)
    : 0,
);

onMounted(loadAll);
// KeepAlive 回来时源可能增减：源数对不上就重拉
onActivated(() => {
  if (!loading.value && groups.value.length !== listSources(settings.contentMode).length) void loadAll();
});
</script>

<template>
  <div class="page latest-page">
    <div class="page-head-lg page-head-back">
      <button class="round-btn" aria-label="返回首页" @click="emit('back')">
        <Icon name="back" :size="22" />
      </button>
      <div class="feed-head-main">
        <h1>{{ t("page.latest") }}</h1>
        <p>
          <template v-if="loading">
            正在拉取…已完成 {{ doneCount }}/{{ groups.length }} 个源
          </template>
          <template v-else-if="groups.length">
            {{ groups.length }} 个源的最新更新混排 · 共 {{ mixed.length }} 本
          </template>
          <template v-else>各源最新更新聚合到一页</template>
        </p>
      </div>
      <button
        v-if="groups.length"
        class="btn-tonal feed-check-btn"
        :disabled="loading"
        @click="loadAll"
      >
        <Icon name="refresh" :size="16" :class="{ spinning: loading }" />
        {{ loading ? "拉取中" : "刷新" }}
      </button>
    </div>

    <EmptyState
      v-if="!groups.length"
      icon="compass"
      title="还没有漫画源"
      desc="去插件仓库安装源后，这里会聚合各源的最新更新"
      action-label="去插件仓库安装"
      @action="emit('goRepo')"
    />

    <template v-else>
      <div v-if="loading" class="agg-progress" role="status">
        <div class="agg-progress-bar"><span :style="{ width: `${progress}%` }"></span></div>
      </div>

      <div v-if="mixed.length" class="manga-grid">
        <MangaCard
          v-for="{ manga, sourceName, adult } in mixed"
          :key="`${manga.sourceId}:${manga.id}`"
          :title="manga.title"
          :cover-url="manga.coverUrl"
          :sub="manga.author ? `${sourceName} · ${manga.author}` : sourceName"
          :blurred="coverBlurred(manga, adult)"
          @open="emit('open', manga.sourceId, manga.id)"
        />
      </div>

      <div
        v-else-if="!loading"
        class="empty-state empty-state-compact"
      >
        <div class="empty-icon"><Icon name="compass" :size="34" /></div>
        <div class="empty-title">各源暂时都没有最新内容</div>
        <p v-if="hiddenCount">
          另有 {{ hiddenCount }} 本被屏蔽设置隐藏，可在设置 → 屏蔽与隐私里调整。
        </p>
        <p v-else>可能是源站暂时无数据或网络被拦截，稍后刷新试试。</p>
        <button class="btn-tonal" @click="loadAll">重试</button>
      </div>

      <p v-if="hiddenCount && mixed.length" class="privacy-hidden-note">
        已按屏蔽与隐私设置隐藏 {{ hiddenCount }} 本
      </p>

      <!-- 每个源取的分区与失败情况，失败可单独重试 -->
      <section class="latest-sources">
        <div v-for="g in groups" :key="g.source.id" class="latest-source-row">
          <span class="latest-source-main">
            <span class="latest-source-name">{{ g.source.name }}</span>
            <small>
              <template v-if="g.status === 'loading'">拉取中…</template>
              <template v-else-if="g.status === 'done'">
                {{ g.sectionTitle }} · {{ g.items.length }} 本
              </template>
              <template v-else class="latest-source-error">
                失败：{{ g.error }}
              </template>
            </small>
          </span>
          <button
            v-if="g.status === 'error'"
            class="btn-tonal agg-retry"
            @click="retryGroup(g)"
          >
            重试
          </button>
        </div>
        <p v-if="failed.length && !loading" class="latest-note">
          {{ failed.length }} 个源没拉到（源站限流/地区封锁常见），不影响其他源的混排。
        </p>
      </section>
    </template>
  </div>
</template>
