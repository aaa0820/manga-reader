<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { getSource } from "../sources";
import {
  getProgress, isOnShelf, patchProgress, shelfItem, store,
  toggleItemCategory, toggleShelf,
} from "../store";
import {
  downloadChapter, downloadKey, downloading, isDownloaded, removeDownload,
} from "../downloads";
import type { Chapter, MangaDetail } from "../types";
import CachedImage from "../components/CachedImage.vue";
import Icon from "../components/Icon.vue";

const props = defineProps<{ sourceId: string; mangaId: string }>();
const emit = defineEmits<{
  back: [];
  read: [chapter: Chapter, chapters: Chapter[], mangaTitle: string, coverUrl?: string];
}>();

const detail = ref<MangaDetail | null>(null);
const chapters = ref<Chapter[]>([]);
const loading = ref(true);
const error = ref("");
const reversed = ref(false);
const descExpanded = ref(false);

const displayChapters = computed(() =>
  reversed.value ? [...chapters.value].reverse() : chapters.value,
);
const progress = computed(() => getProgress(props.sourceId, props.mangaId));
const onShelf = computed(() => isOnShelf(props.sourceId, props.mangaId));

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

const descLong = computed(() => (detail.value?.description?.length ?? 0) > 140);

function chapterLabel(c: Chapter): string {
  const num = c.number ? `第 ${c.number} 话` : "";
  return [num, c.title].filter(Boolean).join(" ") || "无标题章节";
}

function chapterSub(c: Chapter): string {
  return [
    c.group,
    c.language ? c.language.toUpperCase() : undefined,
    c.pageCount ? `${c.pageCount} 页` : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}

async function load() {
  loading.value = true;
  error.value = "";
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
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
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
}

function continueReading() {
  // chapters 已由源适配层排成阅读顺序（旧→新）：无进度从第一话开始，
  // 有进度跳到进度话（找不到则回退第一话）。
  const p = progress.value;
  const target = p
    ? chapters.value.find((c) => c.id === p.chapterId) ?? chapters.value[0]
    : chapters.value[0];
  if (target && detail.value)
    emit("read", target, chapters.value, detail.value.title, detail.value.coverUrl);
}

const itemCategories = computed(
  () => shelfItem(props.sourceId, props.mangaId)?.categoryIds ?? [],
);

/* ---------- 章节离线下载 ---------- */
const downloadToast = ref("");
let downloadToastTimer: ReturnType<typeof setTimeout> | undefined;
function showDownloadToast(msg: string) {
  downloadToast.value = msg;
  clearTimeout(downloadToastTimer);
  downloadToastTimer = setTimeout(() => (downloadToast.value = ""), 2600);
}
async function onDownload(c: Chapter) {
  if (!detail.value) return;
  if (isDownloaded(props.sourceId, props.mangaId, c.id)) {
    removeDownload(downloadKey(props.sourceId, props.mangaId, c.id));
    showDownloadToast("已删除这一话的下载记录");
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
    showDownloadToast(`已下载 ${rec.pages.length} 页，可离线阅读`);
  } catch (e) {
    showDownloadToast(e instanceof Error ? e.message : String(e));
  }
}

onMounted(load);
</script>

<template>
  <div>
    <div class="detail-topbar">
      <button class="icon-btn" aria-label="返回" @click="emit('back')">
        <Icon name="back" :size="23" />
      </button>
      <span class="topbar-title">{{ detail?.title ?? "漫画详情" }}</span>
      <button
        v-if="detail"
        class="icon-btn topbar-action"
        :class="{ on: onShelf }"
        :aria-label="onShelf ? '移出书架' : '加入书架'"
        @click="toggle"
      >
        <Icon name="heart" :size="21" />
      </button>
    </div>

    <div v-if="loading" class="spinner" aria-label="加载中"></div>

    <div v-else-if="error" class="empty-state error-state">
      <div class="empty-icon"><Icon name="alert" :size="34" /></div>
      <div class="empty-title">加载失败</div>
      <p>{{ error }}</p>
      <button class="btn-tonal" @click="load">重试</button>
    </div>

    <template v-else-if="detail">
      <div class="detail-hero">
        <div class="detail-head">
          <div class="cover">
            <span class="cover-placeholder"><Icon name="book" :size="40" /></span>
            <CachedImage v-if="detail.coverUrl" :src="detail.coverUrl" :alt="detail.title" loading="eager" />
          </div>
          <div class="detail-info">
            <h1>{{ detail.title }}</h1>
            <div class="meta">
              <div>{{ detail.author ?? "作者未知" }}</div>
              <div>
                <span v-if="statusLabel">{{ statusLabel }} · </span>
                <span class="meta-source">{{ getSource(sourceId).name }}</span>
              </div>
              <div v-if="chapters.length">共 {{ chapters.length }} 话</div>
            </div>
          </div>
        </div>

        <div class="detail-actions">
          <button
            class="action-main"
            :disabled="chapters.length === 0"
            @click="continueReading"
          >
            <Icon name="play" :size="20" />
            <span>{{ progress ? `继续 ${progress.chapterTitle}` : "开始阅读" }}</span>
          </button>
          <button class="action-icon" :class="{ on: onShelf }" @click="toggle">
            <Icon name="heart" :size="21" />
            <span>{{ onShelf ? "已在书架" : "加入书架" }}</span>
          </button>
        </div>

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
            class="desc-toggle"
            @click="descExpanded = !descExpanded"
          >
            {{ descExpanded ? "收起" : "展开" }}
          </button>
        </div>

        <div v-if="detail.tags?.length" class="tags">
          <span v-for="t in detail.tags" :key="t">{{ t }}</span>
        </div>
      </div>

      <div class="page chapter-section">
        <div class="chapter-head">
          <h2>章节</h2>
          <span class="ch-count">{{ chapters.length }} 话</span>
          <span class="spacer"></span>
          <button v-if="chapters.length > 1" class="sort-btn" @click="reversed = !reversed">
            <Icon name="sort" :size="18" />{{ reversed ? "倒序" : "正序" }}
          </button>
        </div>

        <div v-if="chapters.length === 0" class="empty-state empty-state-compact">
          <div class="empty-icon"><Icon name="layers" :size="34" /></div>
          <div class="empty-title">暂时没有可读章节</div>
          <p>这个源下可能只有外链章节，或暂无中文/英文翻译。</p>
        </div>

        <div v-else class="chapter-list">
          <button
            v-for="c in displayChapters"
            :key="c.id"
            class="chapter-item"
            :class="chapterState(c)"
            @click="emit('read', c, chapters, detail.title, detail.coverUrl)"
          >
            <span class="ch-main">
              <span class="ch-title" style="display: block">{{ chapterLabel(c) }}</span>
              <span v-if="chapterSub(c)" class="ch-sub" style="display: block">
                {{ chapterSub(c) }}
              </span>
            </span>
            <span
              class="ch-download"
              :class="{ done: isDownloaded(props.sourceId, props.mangaId, c.id) }"
              role="button"
              :aria-label="isDownloaded(props.sourceId, props.mangaId, c.id) ? '已下载，点按删除' : '下载这一话'"
              @click.stop="onDownload(c)"
            >
              <span v-if="downloading[downloadKey(props.sourceId, props.mangaId, c.id)]" class="ch-download-progress">
                {{ downloading[downloadKey(props.sourceId, props.mangaId, c.id)] }}
              </span>
              <Icon v-else :name="isDownloaded(props.sourceId, props.mangaId, c.id) ? 'check' : 'download'" :size="19" />
            </span>
            <span v-if="chapterState(c) === 'current'" class="ch-dot" aria-label="读到这里"></span>
            <span v-else-if="chapterState(c) === 'read'" class="ch-state">
              <Icon name="check" :size="18" />
            </span>
          </button>
        </div>
      </div>
    </template>
    <div v-if="downloadToast" class="app-toast">{{ downloadToast }}</div>
  </div>
</template>
