<script setup lang="ts">
import { computed, onDeactivated, ref } from "vue";
import { t } from "../i18n";
import { store } from "../store";
import { getSource } from "../sources";
import type { Chapter } from "../types";
import CachedImage from "../components/CachedImage.vue";
import EmptyState from "../components/EmptyState.vue";
import Icon from "../components/Icon.vue";
import {
  checkProgressText,
  checkShelfUpdates,
  checkingUpdates,
  isFeedEntryUnread,
  lastCheckResults,
  lastCheckedAt,
  markAllFeedRead,
  markFeedEntryRead,
  unreadFeedCount,
  visibleFeedEntries,
  type UpdateFeedEntry,
} from "../updates";

/**
 * Feed 更新流：检查更新发现的新话按发现时间排列（今天/昨天/日期分组），
 * 未读带圆点与「新」徽标，点一条直达该话阅读，点书图标进详情。
 * 入口在首页快捷面板（带未读数徽标）；检查与设置页共用同一状态。
 */
const emit = defineEmits<{
  open: [sourceId: string, mangaId: string];
  back: [];
  goShelf: [];
  read: [
    sourceId: string,
    mangaId: string,
    mangaTitle: string,
    coverUrl: string | undefined,
    chapter: Chapter,
    chapters: Chapter[],
  ];
}>();

const filter = ref<"all" | "unread">("all");
const entries = computed(() =>
  filter.value === "unread"
    ? visibleFeedEntries.value.filter(isFeedEntryUnread)
    : visibleFeedEntries.value,
);

function dayLabel(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOf(today) - startOf(d)) / 86400000);
  if (diffDays <= 0) return "今天";
  if (diffDays === 1) return "昨天";
  const year = d.getFullYear() === today.getFullYear() ? "" : `${d.getFullYear()}年`;
  return `${year}${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 按发现日期分组（条目本身已是发现时间倒序） */
const groups = computed(() => {
  const out: { label: string; items: UpdateFeedEntry[] }[] = [];
  for (const e of entries.value) {
    const label = dayLabel(e.discoveredAt);
    const last = out[out.length - 1];
    if (last?.label === label) last.items.push(e);
    else out.push({ label, items: [e] });
  }
  return out;
});

function sourceName(id: string): string {
  try {
    return getSource(id).name;
  } catch {
    return id;
  }
}

const lastCheckedLabel = computed(() => {
  if (!lastCheckedAt.value) return "还没检查过";
  const d = new Date(lastCheckedAt.value);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `上次检查 ${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
});

const failedCount = computed(
  () => lastCheckResults.value.filter((r) => r.error).length,
);

const toast = ref("");
let toastTimer: ReturnType<typeof setTimeout> | undefined;
function showToast(msg: string) {
  toast.value = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ""), 2600);
}

async function onCheck() {
  const outcome = await checkShelfUpdates();
  if (!outcome) return;
  showToast(
    outcome.newTotal > 0
      ? `发现 ${outcome.newTotal} 话新章节${outcome.autoQueued ? `，已自动加入下载队列 ${outcome.autoQueued} 话` : ""}`
      : outcome.failed
        ? `检查完成，${outcome.failed} 本失败（源站问题）`
        : "检查完成，暂无新章节",
  );
}

/* ---------- 点开直达新话 ---------- */
const busyId = ref("");
const error = ref("");
async function readEntry(e: UpdateFeedEntry) {
  if (busyId.value) return;
  busyId.value = e.id;
  error.value = "";
  try {
    const chapters = await getSource(e.sourceId).chapters(e.mangaId);
    const chapter =
      chapters.find((c) => c.id === e.chapterId) ??
      chapters[Math.min(e.chapterIndex, chapters.length - 1)];
    if (!chapter) throw new Error("这个源下没有可读章节");
    markFeedEntryRead(e.id);
    emit("read", e.sourceId, e.mangaId, e.title, e.coverUrl, chapter, chapters);
  } catch (err) {
    error.value = `打开失败：${err instanceof Error ? err.message : String(err)}`;
  } finally {
    busyId.value = "";
  }
}

onDeactivated(() => {
  error.value = "";
  toast.value = "";
});
</script>

<template>
  <div class="page feed-page">
    <div class="page-head-lg page-head-back">
      <button class="round-btn" aria-label="返回首页" @click="emit('back')">
        <Icon name="back" :size="22" />
      </button>
      <div class="feed-head-main">
        <h1>{{ t("page.feed") }}</h1>
        <p>
          {{ checkingUpdates ? checkProgressText : lastCheckedLabel }}
          <template v-if="unreadFeedCount"> · {{ unreadFeedCount }} 话未读</template>
        </p>
      </div>
      <button
        class="btn-tonal feed-check-btn"
        :disabled="checkingUpdates || !store.shelf.length"
        @click="onCheck"
      >
        <Icon name="refresh" :size="16" :class="{ spinning: checkingUpdates }" />
        {{ checkingUpdates ? "检查中" : "检查更新" }}
      </button>
    </div>

    <EmptyState
      v-if="!store.shelf.length"
      icon="bell"
      title="书架还是空的"
      desc="先收藏几部漫画，检查更新发现的新话会出现在这里"
      action-label="去书架看看"
      @action="emit('goShelf')"
    />
    <EmptyState
      v-else-if="!visibleFeedEntries.length"
      icon="bell"
      title="还没有新话"
      :desc="
        lastCheckedAt
          ? '书架漫画更新后，新章节会出现在这里，点开直接读'
          : '点右上角检查更新，书架漫画的新章节会出现在这里'
      "
      :action-label="checkingUpdates ? undefined : '立即检查'"
      @action="onCheck"
    />

    <template v-else>
      <div class="feed-toolbar">
        <div class="chip-row feed-filter">
          <button
            class="chip"
            :class="{ active: filter === 'all' }"
            @click="filter = 'all'"
          >
            全部 {{ visibleFeedEntries.length }}
          </button>
          <button
            class="chip"
            :class="{ active: filter === 'unread' }"
            @click="filter = 'unread'"
          >
            未读 {{ unreadFeedCount }}
          </button>
        </div>
        <button
          v-if="unreadFeedCount"
          class="feed-mark-all"
          @click="markAllFeedRead()"
        >
          全部标为已读
        </button>
      </div>

      <p v-if="failedCount && !checkingUpdates" class="feed-failed-note">
        上次检查有 {{ failedCount }} 本失败（源站限流或失效），稍后再检查一次
      </p>
      <p v-if="error" class="manager-msg feed-error">{{ error }}</p>

      <p v-if="!entries.length" class="feed-empty-note">未读的新话都看完了</p>

      <template v-for="g in groups" :key="g.label">
        <div class="feed-day">{{ g.label }}</div>
        <div class="feed-list">
          <div
            v-for="e in g.items"
            :key="e.id"
            class="feed-item"
            :class="{ unread: isFeedEntryUnread(e) }"
          >
            <button
              class="feed-item-main"
              :disabled="!!busyId"
              :aria-label="`读 ${e.title} ${e.chapterTitle}`"
              @click="readEntry(e)"
            >
              <span class="thumb">
                <span class="cover-placeholder"><Icon name="book" :size="20" /></span>
                <CachedImage
                  v-if="e.coverUrl"
                  :src="e.coverUrl"
                  :alt="e.title"
                  loading="lazy"
                  :max-width="160"
                />
                <span v-if="isFeedEntryUnread(e)" class="feed-new-badge">新</span>
              </span>
              <span class="h-main">
                <span class="h-title">
                  <span v-if="isFeedEntryUnread(e)" class="feed-unread-dot"></span>
                  {{ e.title }}
                </span>
                <span class="h-sub" style="display: block">
                  {{ e.chapterTitle }} · {{ sourceName(e.sourceId) }}
                  <template v-if="e.chapterDate"> · {{ e.chapterDate }}</template>
                </span>
              </span>
              <span class="feed-item-side">
                {{ busyId === e.id ? "打开中…" : `共 ${e.chapterTotal} 话` }}
              </span>
            </button>
            <button
              class="feed-detail-btn"
              :aria-label="`${e.title} 详情`"
              @click="emit('open', e.sourceId, e.mangaId)"
            >
              <Icon name="chevronRight" :size="18" />
            </button>
          </div>
        </div>
      </template>
    </template>

    <div v-if="toast" class="app-toast">{{ toast }}</div>
  </div>
</template>
