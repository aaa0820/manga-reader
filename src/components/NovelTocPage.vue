<script setup lang="ts">
/**
 * 小说目录页（照 Legado 目录图）：目录/书签双页签、搜索、当前章高亮对勾、
 * 已读变灰、未缓存云图标、已缓存章字数、底部当前章胶囊计数。
 * 阅读器内与详情页「目录」卡共用同一份，不复制第二份实现。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import type { Chapter } from "../types";
import Icon from "./Icon.vue";
import { applyReplaceRules } from "../replaceRules";
import {
  bookBookmarks, deleteBookmark, formatWordCount, recordWordCount,
  wcKey, wordCounts, type Bookmark,
} from "../bookmarks";

const props = defineProps<{
  sourceId: string;
  mangaId: string;
  mangaTitle: string;
  sourceName: string;
  chapters: Chapter[];
  /** 当前/进度章 id；详情页无进度时为空（不高亮，底部胶囊回退第一章） */
  currentChapterId?: string;
}>();
const emit = defineEmits<{
  close: [];
  select: [chapter: Chapter];
  jumpBookmark: [bookmark: Bookmark];
}>();

const query = ref("");
/* 正序/倒序：默认正序（旧→新），选择持久化；详情页下方列表已撤，顺序切换只在这里 */
const ORDER_KEY = "novelTocReversed";
const reversed = ref((() => {
  try { return localStorage.getItem(ORDER_KEY) === "1"; } catch { return false; }
})());
function toggleOrder() {
  reversed.value = !reversed.value;
  try { localStorage.setItem(ORDER_KEY, reversed.value ? "1" : "0"); } catch { /* 静默 */ }
}
const tab = ref<"toc" | "bookmark">("toc");
const listEl = ref<HTMLElement | null>(null);
const toast = ref("");
let toastTimer: ReturnType<typeof setTimeout> | undefined;
function showToast(m: string) {
  toast.value = m;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ""), 2600);
}

function cleanTitle(t: string): string {
  return applyReplaceRules(t, { bookName: props.mangaTitle, sourceName: props.sourceName, kind: "title" });
}

const currentIdx = computed(() =>
  props.currentChapterId
    ? props.chapters.findIndex((c) => c.id === props.currentChapterId)
    : -1,
);
const capsuleIdx = computed(() => (currentIdx.value >= 0 ? currentIdx.value : 0));
const capsuleChapter = computed(() => props.chapters[capsuleIdx.value]);

/* 章节缓存（下载=缓存正文，目录云图标=未缓存）；打开时补算已缓存章字数，
   不为字数批量请求未缓存章 */
const cacheKey = (cid: string) =>
  `manga-reader:novel-cache:${props.sourceId}:${props.mangaId}:${cid}`;
const cachedIds = ref<Set<string>>(new Set());
function refreshCached() {
  // 只扫 key 名判缓存，不逐章读全文；仅缺字数的章才读一次补算
  const prefix = `manga-reader:novel-cache:${props.sourceId}:${props.mangaId}:`;
  const s = new Set<string>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(prefix)) s.add(k.slice(prefix.length));
    }
  } catch {}
  for (const c of props.chapters) {
    if (s.has(c.id) && !wordCounts[wcKey(props.sourceId, props.mangaId, c.id)]) {
      try {
        const raw = localStorage.getItem(cacheKey(c.id));
        if (raw) recordWordCount(props.sourceId, props.mangaId, c.id, JSON.parse(raw));
      } catch {}
    }
  }
  cachedIds.value = s;
}

const tocChapters = computed(() => {
  const list = props.chapters
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => !query.value || c.title.includes(query.value));
  return reversed.value ? list.reverse() : list;
});
const myBookmarks = computed(() =>
  bookBookmarks(props.sourceId, props.mangaId).filter(
    (b) =>
      !query.value ||
      b.chapterName.includes(query.value) ||
      b.bookText.includes(query.value) ||
      b.content.includes(query.value),
  ),
);

function jump(dir: 1 | -1) {
  const el = listEl.value;
  if (!el) return;
  el.scrollBy({ top: dir * el.clientHeight * 0.8, behavior: "smooth" });
}

/* 全屏覆盖：锁背景滚动，关闭后详情页滚动位置原样保留 */
let prevBodyOverflow = "";
onMounted(async () => {
  prevBodyOverflow = document.body.style.overflow;
  document.body.style.overflow = "hidden";
  refreshCached();
  await nextTick();
  listEl.value?.querySelector(".current")?.scrollIntoView({ block: "center" });
});
onBeforeUnmount(() => {
  document.body.style.overflow = prevBodyOverflow;
  clearTimeout(toastTimer);
});
</script>

<template>
  <div class="novel-toc-page">
    <div class="novel-toc-head">
      <button aria-label="返回" @click="emit('close')"><Icon name="back" :size="22" /></button>
      <strong>目录</strong><span class="spacer"></span>
      <span class="novel-toc-count">共 {{ chapters.length }} 章</span>
      <button v-if="chapters.length > 1" class="novel-toc-order" :aria-label="reversed ? '当前倒序，点按切正序' : '当前正序，点按切倒序'" @click="toggleOrder">{{ reversed ? "倒序" : "正序" }}</button>
    </div>
    <div class="novel-toc-search"><Icon name="search" :size="18" />
      <input v-model="query" placeholder="搜索" aria-label="搜索目录或书签"></div>
    <div class="novel-toc-tab">
      <button :class="{ on: tab === 'toc' }" @click="tab = 'toc'">目录</button>
      <button :class="{ on: tab === 'bookmark' }" @click="tab = 'bookmark'">书签</button>
    </div>
    <div v-if="tab === 'toc'" ref="listEl" class="novel-toc-list">
      <button v-for="{ c, i } in tocChapters" :key="c.id"
        :class="{ current: c.id === currentChapterId, read: currentIdx >= 0 && i < currentIdx }"
        @click="emit('select', c)">
        <span class="novel-toc-main">
          <span class="novel-toc-title">{{ cleanTitle(c.title) }}</span>
          <span v-if="wordCounts[wcKey(sourceId, mangaId, c.id)]" class="novel-toc-words">{{ formatWordCount(wordCounts[wcKey(sourceId, mangaId, c.id)]) }}</span>
        </span>
        <Icon v-if="c.id === currentChapterId" name="check" :size="19" />
        <Icon v-else-if="!cachedIds.has(c.id) && !wordCounts[wcKey(sourceId, mangaId, c.id)]" name="cloud" :size="19" />
      </button>
      <p v-if="!tocChapters.length" class="novel-state">没找到章节</p>
    </div>
    <div v-else class="novel-toc-list">
      <div v-for="b in myBookmarks" :key="b.id" class="novel-bm-row">
        <div class="novel-bm-main" role="button" @click="emit('jumpBookmark', b)">
          <span class="novel-bm-ch">{{ cleanTitle(b.chapterName) }}</span>
          <span v-if="b.content" class="novel-bm-note">{{ b.content }}</span>
          <span class="novel-bm-text">{{ b.bookText }}</span>
          <span class="novel-bm-time">{{ new Date(b.time).toLocaleString() }}</span>
        </div>
        <button class="novel-bm-del" aria-label="删除书签" @click="deleteBookmark(b.id); showToast('书签已删除')"><Icon name="trash" :size="18" /></button>
      </div>
      <p v-if="!myBookmarks.length" class="novel-state">还没有书签，阅读时点右上角「…」添加书签</p>
    </div>
    <div class="novel-toc-foot">
      <span v-if="capsuleChapter" class="novel-toc-cur">{{ cleanTitle(capsuleChapter.title) }}({{ capsuleIdx + 1 }}/{{ chapters.length }})</span>
      <span v-else class="novel-toc-cur">暂无章节</span>
      <button aria-label="向上翻目录" @click="jump(-1)"><Icon name="chevronUp" :size="20" /></button>
      <button aria-label="向下翻目录" @click="jump(1)"><Icon name="chevronDown" :size="20" /></button>
    </div>
    <div v-if="toast" class="novel-toc-toast">{{ toast }}</div>
  </div>
</template>

<style scoped>
.novel-toc-page{position:fixed;inset:0;z-index:60;background:var(--bg,#f6f6f6);color:var(--text,#111);display:flex;flex-direction:column}
.novel-toc-head{display:flex;align-items:center;gap:12px;padding:calc(12px + var(--safe-top,0px)) 16px 12px;font-size:17px}
.novel-toc-head button{border:0;background:transparent;color:inherit;display:flex}
.novel-toc-head .spacer{flex:1}
.novel-toc-count{font-size:13px;color:var(--muted,#888)}
.novel-toc-order{border:0;background:var(--surface,#fff);color:inherit;border-radius:999px;padding:6px 14px;font-size:13px;font-weight:600}
.novel-toc-search{margin:0 16px;display:flex;align-items:center;gap:8px;background:var(--surface,#fff);border-radius:14px;padding:11px 14px;color:var(--muted,#888)}
.novel-toc-search input{flex:1;border:0;background:transparent;color:var(--text,#111);font-size:15px;outline:none;min-width:0}
.novel-toc-tab{margin:12px 16px 0;background:var(--surface,#fff);border-radius:14px;padding:5px;display:flex}
.novel-toc-tab button{flex:1;text-align:center;padding:9px;border:0;border-radius:10px;background:transparent;color:inherit;font-size:15px}
.novel-toc-tab button.on{background:color-mix(in srgb,var(--primary,#e5484d) 14%,transparent);color:var(--primary,#e5484d);font-weight:700}
.novel-toc-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.novel-toc-words{font-size:12.5px;color:var(--muted,#888);font-weight:400}
.novel-bm-row{display:flex;align-items:stretch;gap:4px;padding:4px 10px 4px 18px}
.novel-bm-main{cursor:pointer;flex:1;min-width:0;width:auto;display:flex;flex-direction:column;align-items:stretch;gap:3px;text-align:left;border:0;background:transparent;color:inherit;padding:10px 0;font-size:15px}
.novel-bm-ch{font-size:15px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.novel-bm-note{font-size:13px;color:var(--primary,#e5484d)}
.novel-bm-text{font-size:13px;color:var(--muted,#888);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.novel-bm-time{font-size:12px;color:var(--muted,#888)}
.novel-toc-list .novel-bm-del{width:auto;flex:none;border:0;background:transparent;color:var(--muted,#888);padding:0 8px}
.novel-toc-list{flex:1;overflow-y:auto;margin-top:10px;overscroll-behavior:contain}
.novel-toc-list button{content-visibility:auto;contain-intrinsic-size:auto 52px;display:flex;align-items:center;gap:10px;width:100%;text-align:left;border:0;background:transparent;color:inherit;padding:15px 18px;font-size:15px}
.novel-toc-title{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.novel-toc-list button.current{background:color-mix(in srgb,var(--primary,#e5484d) 13%,transparent);color:var(--primary,#e5484d);font-weight:700}
.novel-toc-list button.read{opacity:.45}
.novel-toc-foot{display:flex;gap:10px;align-items:center;padding:10px 16px calc(12px + var(--safe-bottom,0px))}
.novel-toc-cur{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;background:var(--surface,#fff);border-radius:14px;padding:14px;font-size:14px}
.novel-toc-foot button{width:52px;height:48px;border:0;border-radius:14px;background:var(--surface,#fff);color:inherit;display:flex;align-items:center;justify-content:center}
.novel-state{text-align:center;color:var(--muted,#888);font-size:14px;padding:28px 18px;margin:0}
.novel-toc-toast{position:absolute;left:50%;bottom:calc(84px + var(--safe-bottom,0px));transform:translateX(-50%);background:rgba(0,0,0,.78);color:#fff;border-radius:999px;padding:9px 16px;font-size:13.5px;white-space:nowrap;z-index:2}
</style>
