<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { getSource } from "../sources";
import {
  getProgress, isOnShelf, patchProgress, shelfItem, store,
  toggleItemCategory, toggleShelf,
} from "../store";
import {
  downloadChapter, downloadKey, downloading, isDownloaded, removeDownload,
} from "../downloads";
import { extractCoverRgb } from "../coverColor";
import { isTauri } from "../platform";
import type { Chapter, MangaDetail, MangaSummary } from "../types";
import CachedImage from "../components/CachedImage.vue";
import Icon from "../components/Icon.vue";
import { registerBackHandler } from "../back";

const props = defineProps<{ sourceId: string; mangaId: string }>();
const emit = defineEmits<{
  back: [];
  read: [chapter: Chapter, chapters: Chapter[], mangaTitle: string, coverUrl?: string];
  /** 点建议里的漫画，进它的详情（返回回本页） */
  open: [sourceId: string, mangaId: string];
  /** 点标签/查看推荐，去搜索页（返回回本页） */
  search: [sourceId: string, keyword: string];
}>();

const detail = ref<MangaDetail | null>(null);
const chapters = ref<Chapter[]>([]);
const loading = ref(true);
const error = ref("");
const descExpanded = ref(false);
const menuOpen = ref(false);
/** 封面主色 "r, g, b"，空 = 回退风格色 */
const coverRgb = ref("");
/** 同源推荐（explore 第一分区），源没有/加载失败则为空、整块隐藏 */
const recommendations = ref<MangaSummary[]>([]);
const recommendSection = ref("");

/* 章节顺序：默认倒序（最新话在前，照 Mihon），选择持久化 */
const ORDER_KEY = "detailChapterReversed";
const reversed = ref((() => {
  try { return localStorage.getItem(ORDER_KEY) !== "0"; } catch { return true; }
})());
function toggleOrder() {
  reversed.value = !reversed.value;
  try { localStorage.setItem(ORDER_KEY, reversed.value ? "1" : "0"); } catch { /* 静默 */ }
}
let unregisterMenu: (() => void) | undefined;
watch(menuOpen, (open) => {
  unregisterMenu?.();
  unregisterMenu = open
    ? registerBackHandler(() => { menuOpen.value = false; return true; })
    : undefined;
});
onBeforeUnmount(() => {
  unregisterMenu?.();
  clearTimeout(toastTimer);
});

const displayChapters = computed(() =>
  reversed.value ? [...chapters.value].reverse() : chapters.value,
);
const progress = computed(() => getProgress(props.sourceId, props.mangaId));
const onShelf = computed(() => isOnShelf(props.sourceId, props.mangaId));
const sourceName = computed(() => {
  try { return getSource(props.sourceId).name; } catch { return ""; }
});

/** 进度章节及之前的都算已读（列表变灰），进度章本身高亮。 */
const progressIdx = computed(() =>
  progress.value
    ? chapters.value.findIndex((c) => c.id === progress.value!.chapterId)
    : -1,
);
const chapterIndexById = computed(
  () => new Map(chapters.value.map((c, i) => [c.id, i])),
);
function chapterState(c: Chapter): "read" | "current" | "unread" {
  if (progressIdx.value < 0) return "unread";
  const idx = chapterIndexById.value.get(c.id) ?? -1;
  if (idx === progressIdx.value) return "current";
  return idx >= 0 && idx < progressIdx.value ? "read" : "unread";
}
const unreadCount = computed(
  () => chapters.value.filter((c) => chapterState(c) === "unread").length,
);

const STATUS_LABEL: Record<string, string> = {
  ongoing: "连载中",
  completed: "已完结",
  hiatus: "休刊中",
  cancelled: "已取消",
};
const statusLabel = computed(() =>
  detail.value?.status
    ? (STATUS_LABEL[detail.value.status] ?? detail.value.status)
    : "",
);

const descLong = computed(() => (detail.value?.description?.length ?? 0) > 110);

function chapterLabel(c: Chapter): string {
  const num = c.number ? `第 ${c.number} 话` : "";
  return [num, c.title].filter(Boolean).join(" ") || "无标题章节";
}

/** 章节副文案：优先发布日期（近 7 天相对时间，其余 2026/8/1），无日期回退组/语言/页数 */
function chapterSub(c: Chapter): string {
  if (c.date) {
    const d = new Date(c.date);
    if (!Number.isNaN(d.getTime())) {
      const days = Math.floor((Date.now() - d.getTime()) / 86400000);
      if (days <= 0) return "今天";
      if (days === 1) return "昨天";
      if (days <= 7) return `${days} 天前`;
      return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
    }
    return c.date;
  }
  return [
    c.group,
    c.language ? c.language.toUpperCase() : undefined,
    c.pageCount ? `${c.pageCount} 页` : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** 最新一话的更新时间（操作行第二项）；源不给日期则为空、不造假 */
const latestUpdate = computed(() => {
  let latest = 0;
  for (const c of chapters.value) {
    if (!c.date) continue;
    const t = new Date(c.date).getTime();
    if (!Number.isNaN(t) && t > latest) latest = t;
  }
  if (!latest) return "";
  const days = Math.floor((Date.now() - latest) / 86400000);
  if (days <= 0) return "今天";
  if (days === 1) return "昨天";
  if (days < 30) return `${days} 天前`;
  if (days < 365) return `${Math.floor(days / 30)} 个月前`;
  return `${Math.floor(days / 365)} 年前`;
});

/** 已读百分比（有进度且知道总话数时） */
const readPercent = computed(() => {
  if (progressIdx.value < 0 || !chapters.value.length) return "";
  return `${Math.round(((progressIdx.value + 1) / chapters.value.length) * 100)}%`;
});

/** 源站原网页链接：优先漫画页，其次源主页；源没提供则为空、按钮置灰 */
const sourceWebUrl = computed<string | undefined>(() => {
  try {
    const src = getSource(props.sourceId);
    const url = src.mangaWebUrl?.(props.mangaId) ?? src.webUrl;
    return url && /^https?:\/\//.test(url) ? url : undefined;
  } catch {
    return undefined;
  }
});

async function load() {
  loading.value = true;
  error.value = "";
  menuOpen.value = false;
  try {
    const source = getSource(props.sourceId);
    const [d, ch] = await Promise.all([
      source.detail(props.mangaId),
      source.chapters(props.mangaId),
    ]);
    detail.value = d;
    chapters.value = ch;
    // 给旧进度记录补漫画名/封面/总话数，历史页才能完整展示（不改排序）
    if (getProgress(props.sourceId, props.mangaId)) {
      patchProgress(props.sourceId, props.mangaId, {
        mangaTitle: d.title,
        coverUrl: d.coverUrl,
        chapterTotal: ch.length || undefined,
      });
    }
    void loadCoverColor(d.coverUrl);
    void loadRecommendations();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}

async function loadCoverColor(coverUrl?: string) {
  coverRgb.value = await extractCoverRgb(coverUrl);
}

/**
 * 建议：源没有「相关推荐」接口，用同源 explore 第一分区（热门等），
 * 标题下标注分区名，不冒充相关推荐；没有 explore/失败/为空整块隐藏。
 */
async function loadRecommendations() {
  recommendations.value = [];
  recommendSection.value = "";
  try {
    const section = getSource(props.sourceId).explore?.[0];
    if (!section) return;
    const r = await section.load(1);
    const items = r.items ?? (r.parts ?? []).flatMap((p) => p.items);
    const seen = new Set<string>();
    recommendations.value = items
      .filter((m) => {
        if (m.id === props.mangaId || seen.has(m.id)) return false;
        seen.add(m.id);
        return true;
      })
      .slice(0, 12);
    if (recommendations.value.length) recommendSection.value = section.title;
  } catch {
    recommendations.value = [];
  }
}

function toggle() {
  if (!detail.value) return;
  toggleShelf({
    sourceId: props.sourceId,
    mangaId: props.mangaId,
    title: detail.value.title,
    coverUrl: detail.value.coverUrl,
  });
  showToast(onShelf.value ? "已加入书架" : "已移出书架");
}

/** 继续阅读目标：有进度跳进度话，无进度从第一话（chapters 已排成旧→新） */
const continueChapter = computed<Chapter | undefined>(() => {
  const p = progress.value;
  return p
    ? chapters.value.find((c) => c.id === p.chapterId) ?? chapters.value[0]
    : chapters.value[0];
});

function continueReading() {
  if (continueChapter.value && detail.value)
    emit("read", continueChapter.value, chapters.value, detail.value.title, detail.value.coverUrl);
}

const itemCategories = computed(
  () => shelfItem(props.sourceId, props.mangaId)?.categoryIds ?? [],
);

async function openSourceWeb() {
  menuOpen.value = false;
  const url = sourceWebUrl.value;
  if (!url) {
    showToast("该源未提供原网页链接");
    return;
  }
  if (!isTauri) {
    window.open(url, "_blank", "noopener");
    return;
  }
  // 与阅读器一致：Tauri 无 opener 插件，复制链接粘贴到浏览器打开
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = url;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  showToast("原网页链接已复制，粘贴到浏览器打开");
}

/* ---------- 章节离线下载 ---------- */
const toast = ref("");
let toastTimer: ReturnType<typeof setTimeout> | undefined;
function showToast(msg: string) {
  toast.value = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ""), 2600);
}
async function onDownload(c: Chapter) {
  if (!detail.value) return;
  if (downloading[downloadKey(props.sourceId, props.mangaId, c.id)]) return;
  if (isDownloaded(props.sourceId, props.mangaId, c.id)) {
    removeDownload(downloadKey(props.sourceId, props.mangaId, c.id));
    showToast("已删除这一话的下载记录");
    return;
  }
  try {
    const rec = await downloadChapter({
      sourceId: props.sourceId,
      mangaId: props.mangaId,
      mangaTitle: detail.value.title,
      coverUrl: detail.value.coverUrl,
      chapter: c,
      chapterTitle: chapterLabel(c),
    });
    showToast(`已下载 ${rec.pages.length} 页，可离线阅读`);
  } catch (e) {
    showToast(e instanceof Error ? e.message : String(e));
  }
}
/** 顶栏下载：下继续阅读那一话（无进度下第一话） */
function downloadContinue() {
  if (continueChapter.value) void onDownload(continueChapter.value);
}
const continueDownloaded = computed(
  () =>
    !!continueChapter.value &&
    isDownloaded(props.sourceId, props.mangaId, continueChapter.value.id),
);

onMounted(load);
</script>

<template>
  <div
    class="detail-page"
    :style="coverRgb ? { '--detail-rgb': coverRgb } : undefined"
    @click="menuOpen = false"
  >
    <!-- 顶部：封面模糊背景 + 取色渐变 -->
    <div class="detail-hero2">
      <div v-if="detail?.coverUrl" class="detail-hero-bg" aria-hidden="true">
        <CachedImage :src="detail.coverUrl" loading="eager" />
      </div>
      <div class="detail-hero-shade" aria-hidden="true"></div>

      <div class="detail-topbar2">
        <button class="detail-icon-btn" aria-label="返回" @click="emit('back')">
          <Icon name="back" :size="23" />
        </button>
        <span class="spacer"></span>
        <button
          v-if="detail && chapters.length"
          class="detail-icon-btn"
          :aria-label="continueDownloaded ? '继续阅读话已下载，点按删除' : '下载继续阅读话'"
          :title="continueChapter ? `下载${chapterLabel(continueChapter)}` : '下载'"
          @click="downloadContinue"
        >
          <Icon :name="continueDownloaded ? 'check' : 'download'" :size="22" />
        </button>
        <div v-if="detail" class="detail-menu-wrap">
          <button
            class="detail-icon-btn"
            aria-label="更多"
            @click.stop="menuOpen = !menuOpen"
          >
            <Icon name="moreVertical" :size="22" />
          </button>
          <div v-if="menuOpen" class="detail-menu" @click.stop>
            <button @click="load"><Icon name="refresh" :size="18" />刷新详情</button>
            <button :disabled="!sourceWebUrl" @click="openSourceWeb">
              <Icon name="globe" :size="18" />原网页
            </button>
          </div>
        </div>
      </div>

      <div v-if="detail" class="detail-head2">
        <div class="detail-cover2">
          <span class="cover-placeholder"><Icon name="book" :size="36" /></span>
          <CachedImage v-if="detail.coverUrl" :src="detail.coverUrl" :alt="detail.title" loading="eager" />
        </div>
        <div class="detail-info2">
          <h1>{{ detail.title }}</h1>
          <div class="detail-meta2">
            <span class="detail-meta-line">
              <Icon name="info" :size="15" />{{ detail.author ?? "作者未知" }}
            </span>
            <span class="detail-meta-line">
              <Icon name="clock" :size="15" />
              <template v-if="statusLabel">{{ statusLabel }} · </template>{{ sourceName }}
            </span>
          </div>
        </div>
      </div>
    </div>

    <div v-if="loading" class="spinner" aria-label="加载中"></div>

    <div v-else-if="error" class="empty-state error-state">
      <div class="empty-icon"><Icon name="alert" :size="34" /></div>
      <div class="empty-title">加载失败</div>
      <p>{{ error }}</p>
      <button class="btn-tonal" @click="load">重试</button>
    </div>

    <template v-else-if="detail">
      <div class="detail-body">
        <!-- 操作行：书架 / 更新或进度 / 进度记录 / 原网页 -->
        <div class="detail-ops">
          <button class="detail-op" :class="{ on: onShelf }" @click="toggle">
            <Icon name="heart" :size="23" :filled="onShelf" />
            <span>{{ onShelf ? "已在书架" : "添加到书架" }}</span>
          </button>
          <div class="detail-op static">
            <Icon name="clock" :size="23" />
            <span>{{ latestUpdate || (readPercent ? `已读 ${readPercent}` : `${chapters.length} 话`) }}</span>
          </div>
          <button
            class="detail-op"
            :disabled="!chapters.length"
            :title="progress ? `继续 ${progress.chapterTitle}` : '从第一话开始'"
            @click="continueReading"
          >
            <Icon name="history" :size="23" />
            <span>进度记录</span>
          </button>
          <button
            class="detail-op"
            :class="{ on: !!sourceWebUrl }"
            :disabled="!sourceWebUrl"
            @click="openSourceWeb"
          >
            <Icon name="globe" :size="23" />
            <span>原网页</span>
          </button>
        </div>

        <button
          class="detail-read-btn"
          :disabled="chapters.length === 0"
          @click="continueReading"
        >
          <Icon name="play" :size="19" />
          <span>{{ progress ? `继续阅读 ${progress.chapterTitle}` : "开始阅读" }}</span>
        </button>

        <div v-if="onShelf && store.categories.length" class="detail-categories">
          <span class="detail-categories-label">分类</span>
          <button
            v-for="c in store.categories" :key="c.id"
            class="chip" :class="{ active: itemCategories.includes(c.id) }"
            @click="toggleItemCategory(props.sourceId, props.mangaId, c.id)"
          >{{ c.name }}</button>
        </div>

        <div v-if="detail.description" class="desc-block">
          <p class="desc-text" :class="{ clamped: descLong && !descExpanded }">
            {{ detail.description }}
          </p>
          <button
            v-if="descLong"
            class="desc-toggle2"
            :aria-label="descExpanded ? '收起简介' : '展开简介'"
            @click="descExpanded = !descExpanded"
          >
            <Icon :name="descExpanded ? 'chevronUp' : 'chevronDown'" :size="20" />
          </button>
        </div>

        <div v-if="detail.tags?.length" class="detail-tags">
          <button
            v-for="t in detail.tags" :key="t"
            @click="emit('search', props.sourceId, t)"
          >{{ t }}</button>
        </div>

        <!-- 建议：同源 explore 推荐，标注分区名 -->
        <template v-if="recommendations.length">
          <div class="detail-rec-head">
            <h2>建议</h2>
            <span class="detail-rec-sub">同源 · {{ recommendSection }}</span>
            <span class="spacer"></span>
            <button
              class="detail-rec-arrow"
              aria-label="查看更多推荐"
              @click="emit('search', props.sourceId, '')"
            >
              <Icon name="chevronRight" :size="20" />
            </button>
          </div>
          <div class="detail-rec-row">
            <button
              v-for="m in recommendations"
              :key="`${m.sourceId}:${m.id}`"
              class="detail-rec-card"
              @click="emit('open', m.sourceId, m.id)"
            >
              <span class="detail-rec-cover">
                <span class="cover-placeholder"><Icon name="book" :size="26" /></span>
                <CachedImage v-if="m.coverUrl" :src="m.coverUrl" :alt="m.title" />
              </span>
              <span class="detail-rec-title">{{ m.title }}</span>
            </button>
          </div>
          <button class="detail-rec-more" @click="emit('search', props.sourceId, '')">
            查看推荐 <Icon name="chevronRight" :size="17" />
          </button>
        </template>

        <!-- 章节 -->
        <div class="detail-ch-head">
          <h2>共 {{ chapters.length }} 章</h2>
          <span v-if="unreadCount && progress" class="detail-ch-sub">{{ unreadCount }} 话未读</span>
          <span class="spacer"></span>
          <div v-if="chapters.length > 1" class="detail-order-seg" role="group" aria-label="章节顺序">
            <button :class="{ active: !reversed }" @click="reversed && toggleOrder()">正序</button>
            <button :class="{ active: reversed }" @click="!reversed && toggleOrder()">倒序</button>
          </div>
        </div>

        <div v-if="chapters.length === 0" class="empty-state empty-state-compact">
          <div class="empty-icon"><Icon name="layers" :size="34" /></div>
          <div class="empty-title">暂时没有可读章节</div>
          <p>这个源下可能只有外链章节，或暂无中文/英文翻译。</p>
        </div>

        <div v-else class="detail-ch-list">
          <button
            v-for="c in displayChapters"
            :key="c.id"
            class="detail-ch-item"
            :class="chapterState(c)"
            @click="emit('read', c, chapters, detail.title, detail.coverUrl)"
          >
            <span
              class="detail-ch-dot"
              :class="{ hide: chapterState(c) === 'read' }"
              aria-hidden="true"
            ></span>
            <span class="detail-ch-main">
              <span class="detail-ch-title">
                {{ chapterLabel(c) }}
                <span v-if="chapterState(c) === 'current'" class="detail-ch-badge">正在读</span>
              </span>
              <span v-if="chapterSub(c)" class="detail-ch-sub2">{{ chapterSub(c) }}</span>
            </span>
            <span
              class="detail-ch-download"
              :class="{ done: isDownloaded(props.sourceId, props.mangaId, c.id) }"
              role="button"
              :aria-label="isDownloaded(props.sourceId, props.mangaId, c.id) ? '已下载，点按删除' : '下载这一话'"
              @click.stop="onDownload(c)"
            >
              <span
                v-if="downloading[downloadKey(props.sourceId, props.mangaId, c.id)]"
                class="detail-ch-progress"
              >{{ downloading[downloadKey(props.sourceId, props.mangaId, c.id)] }}</span>
              <Icon
                v-else
                :name="isDownloaded(props.sourceId, props.mangaId, c.id) ? 'check' : 'download'"
                :size="18"
              />
            </span>
          </button>
        </div>
      </div>
    </template>
    <div v-if="toast" class="app-toast">{{ toast }}</div>
  </div>
</template>
