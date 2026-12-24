<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { getSource } from "../sources";
import {
  getProgress, isOnShelf, patchProgress, shelfItem, store,
  toggleItemCategory, toggleShelf,
} from "../store";
import {
  cancelDownloadTask, downloadChapter, downloadKey, downloading,
  enqueueDownloads, getDownloadTask, isDownloaded, removeDownload,
} from "../downloads";
import { extractCoverRgb } from "../coverColor";
import { deleteLocalBook, LOCAL_SOURCE_ID } from "../local";
import { isTauri } from "../platform";
import type { Chapter, MangaDetail, MangaSummary } from "../types";
import CachedImage from "../components/CachedImage.vue";
import Icon from "../components/Icon.vue";
import SourceSwitchSheet from "../components/SourceSwitchSheet.vue";
import NovelTocPage from "../components/NovelTocPage.vue";
import type { Bookmark } from "../bookmarks";
import type { ChapterHint, SwitchOutcome } from "../switchSource";
import { registerBackHandler } from "../back";
import { getPageCache, setPageCache } from "../pageCache";
import { readingStats, formatDuration } from "../stats";
import { cleanTags } from "../tags";

const props = defineProps<{ sourceId: string; mangaId: string }>();
const emit = defineEmits<{
  back: [];
  read: [chapter: Chapter, chapters: Chapter[], mangaTitle: string, coverUrl?: string];
  /** 点建议里的漫画，进它的详情（返回回本页） */
  open: [sourceId: string, mangaId: string];
  /** 点标签/查看推荐，去搜索页（返回回本页） */
  search: [sourceId: string, keyword: string];
  /** 智能换源成功：父层把详情换成新源同名书（来处不变） */
  switchSource: [outcome: SwitchOutcome];
}>();

const detail = ref<MangaDetail | null>(null);
/** 标签渲染前再清洗一遍：本地书/旧缓存的凌乱标签也受益 */
const detailTags = computed(() => cleanTags(detail.value?.tags));
const chapters = ref<Chapter[]>([]);
const loading = ref(true);
const error = ref("");
const descExpanded = ref(false);
/* 标签默认只显一行（横向溢出隐藏），溢出时才出「展开」；展开后全显可收起 */
const tagsExpanded = ref(false);
const tagsOverflow = ref(false);
const tagsEl = ref<HTMLElement | null>(null);
function measureTags() {
  const el = tagsEl.value;
  if (!el || tagsExpanded.value) return;
  tagsOverflow.value = el.scrollWidth > el.clientWidth + 1;
}
watch(
  () => detail.value?.tags,
  () => {
    tagsExpanded.value = false;
    tagsOverflow.value = false;
    void nextTick(measureTags);
  },
);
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
/* 小说目录页：上方「目录」卡直接进，与阅读器内同一套（NovelTocPage） */
const showToc = ref(false);
let unregisterToc: (() => void) | undefined;
watch(showToc, (open) => {
  unregisterToc?.();
  unregisterToc = open
    ? registerBackHandler(() => { showToc.value = false; return true; })
    : undefined;
});
function tocSelect(c: Chapter) {
  showToc.value = false;
  if (detail.value) emit("read", c, chapters.value, detail.value.title, detail.value.coverUrl);
}
function tocJumpBookmark(b: Bookmark) {
  const c = chapters.value.find((x) => x.id === b.chapterId);
  if (!c || !detail.value) { showToast("这一章不在当前目录里"); return; }
  try { sessionStorage.setItem(`novel-pending-para:${props.sourceId}:${props.mangaId}:${b.chapterId}`, String(b.chapterPos)); } catch {}
  showToc.value = false;
  emit("read", c, chapters.value, detail.value.title, detail.value.coverUrl);
}
onBeforeUnmount(() => {
  saveDetailCache();
  window.removeEventListener("scroll", onDetailScroll);
  window.removeEventListener("resize", measureTags);
  unregisterMenu?.();
  unregisterToc?.();
  unregisterSelect?.();
  clearTimeout(toastTimer);
});

const displayChapters = computed(() =>
  reversed.value ? [...chapters.value].reverse() : chapters.value,
);
/** 章节分组：>60 章每 50 话一组，默认显进度所在组（无进度第一组），不再 241 章全摊。
 * 按话号分桶而非条目序号：特典/附录/单行本等无话号条目会占序号，
 * 按序号切会出现「201-241」组里第一话却是第172话（中间隔了约 28 条特典）。
 * 无话号条目跟随前一话所在组；话号不单调（如按卷重置）或解析不到时回退序号切。 */
const GROUP_SIZE = 50;
const chapterGroup = ref(-1);
function chapterNumber(c: Chapter): number | null {
  if (c.number && Number.isFinite(Number(c.number))) return Number(c.number);
  const m = c.title?.match(/第\s*(\d+(?:\.\d+)?)\s*[话話章回]/);
  return m ? Number(m[1]) : null;
}
const chapterGroups = computed(() => {
  const list = displayChapters.value;
  if (list.length <= 60) return [];
  const nums = list.map(chapterNumber);
  const parsed = nums.filter((n): n is number => n != null);
  // 话号须基本单调（正序递增/倒序递减）才按话号分桶，否则标签会串组
  const dir = reversed.value ? -1 : 1;
  let monotonic = parsed.length >= list.length * 0.6;
  for (let i = 1; monotonic && i < parsed.length; i++) {
    if ((parsed[i] - parsed[i - 1]) * dir < 0) monotonic = false;
  }
  const groups: { label: string; items: Chapter[] }[] = [];
  if (monotonic) {
    const byBucket = new Map<number, Chapter[]>();
    let bucket = Math.floor((parsed[0] - 1) / GROUP_SIZE);
    list.forEach((c, i) => {
      const n = nums[i];
      if (n != null) bucket = Math.floor((n - 1) / GROUP_SIZE);
      if (!byBucket.has(bucket)) byBucket.set(bucket, []);
      byBucket.get(bucket)!.push(c);
    });
    const maxNum = Math.max(...parsed);
    for (const [b, items] of byBucket) {
      const lo = b * GROUP_SIZE + 1;
      const hi = Math.min((b + 1) * GROUP_SIZE, Math.ceil(maxNum));
      groups.push({ label: `${lo}-${hi}`, items });
    }
    return groups;
  }
  for (let i = 0; i < list.length; i += GROUP_SIZE) {
    groups.push({ label: `${i + 1}-${Math.min(i + GROUP_SIZE, list.length)}`, items: list.slice(i, i + GROUP_SIZE) });
  }
  return groups;
});
const activeGroup = computed(() => {
  const groups = chapterGroups.value;
  if (!groups.length) return -1;
  if (chapterGroup.value >= 0 && chapterGroup.value < groups.length) return chapterGroup.value;
  const pid = progress.value?.chapterId;
  const gi = pid ? groups.findIndex((g) => g.items.some((c) => c.id === pid)) : -1;
  return gi >= 0 ? gi : 0;
});
const visibleChapters = computed(() =>
  chapterGroups.value.length ? chapterGroups.value[activeGroup.value].items : displayChapters.value,
);
watch(reversed, () => { chapterGroup.value = -1; });
const isLocal = computed(() => props.sourceId === LOCAL_SOURCE_ID);
const isNovel = computed(() => {
  try { return getSource(props.sourceId).type === "novel"; } catch { return false; }
});
const progress = computed(() => getProgress(props.sourceId, props.mangaId));
const onShelf = computed(() => isOnShelf(props.sourceId, props.mangaId));
const sourceName = computed(() => {
  try { return getSource(props.sourceId).name; } catch { return ""; }
});
const latestChapterTitle = computed(() => chapters.value[chapters.value.length - 1]?.title ?? "");
const readDuration = computed(() => {
  const b = Object.values(readingStats.books).find(x => x.sourceId === props.sourceId && x.mangaId === props.mangaId);
  return b?.seconds ? formatDuration(b.seconds) : "";
});
/** 全书字数胶囊：优先源标签里的字数（清洗前原始值），其次章节字数求和（覆盖过半才算） */
const wordCountLabel = computed(() => {
  for (const t of detail.value?.tags ?? []) {
    const m = String(t).match(/(?:总?字数|words?)\s*[:：]?\s*([\d,.]+)\s*(万|w)?/i);
    if (m) {
      const n = parseFloat(m[1].replace(/,/g, ""));
      if (n > 0) return `${Math.round(m[2] ? n * 10000 : n)}字`;
    }
  }
  const withWc = chapters.value.filter((c) => c.wordCount);
  if (withWc.length && withWc.length >= chapters.value.length / 2) {
    return `${withWc.reduce((s, c) => s + (c.wordCount ?? 0), 0)}字`;
  }
  return "";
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

/* 返回秒开：详情+章节+推荐+滚动位置会话缓存（阅读器返回不重新请求） */
interface DetailCache {
  detail: MangaDetail; chapters: Chapter[]; coverRgb: string;
  recommendations: MangaSummary[]; recommendSection: string; scrollY: number;
}
const detailKey = () => `detail:${props.sourceId}:${props.mangaId}`;
let savedScrollY = 0;
const detailScrolled = ref(false);
function onDetailScroll() { savedScrollY = window.scrollY; detailScrolled.value = window.scrollY > 40; }
function saveDetailCache() {
  if (!detail.value) return;
  setPageCache(detailKey(), {
    detail: detail.value, chapters: chapters.value, coverRgb: coverRgb.value,
    recommendations: recommendations.value, recommendSection: recommendSection.value,
    scrollY: savedScrollY,
  } satisfies DetailCache);
}

async function load(force = false) {
  menuOpen.value = false;
  if (!force) {
    const c = getPageCache<DetailCache>(detailKey());
    if (c) {
      detail.value = c.detail; chapters.value = c.chapters;
      coverRgb.value = c.coverRgb; recommendations.value = c.recommendations;
      recommendSection.value = c.recommendSection; savedScrollY = c.scrollY;
      error.value = ""; loading.value = false;
      void nextTick(() => window.scrollTo(0, c.scrollY));
      return;
    }
  }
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
    savedScrollY = 0;
    saveDetailCache();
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
  saveDetailCache();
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
    saveDetailCache();
  } catch {
    recommendations.value = [];
  }
}

/* 本地书删除：菜单里两段确认（第一次变「确认删除？」） */
const deleteArmed = ref(false);
async function askDeleteLocal() {
  if (!deleteArmed.value) {
    deleteArmed.value = true;
    showToast("再点一次「删除本地漫画」确认，文件和进度一起删");
    setTimeout(() => (deleteArmed.value = false), 3000);
    return;
  }
  menuOpen.value = false;
  try {
    await deleteLocalBook(props.mangaId);
    emit("back");
  } catch (e) {
    showToast(e instanceof Error ? e.message : String(e));
  }
}

function toggle() {
  if (!detail.value) return;
  toggleShelf({
    sourceId: props.sourceId,
    mangaId: props.mangaId,
    title: detail.value.title,
    coverUrl: detail.value.coverUrl,
    kind: isNovel.value ? "novel" : undefined,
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
  const key = downloadKey(props.sourceId, props.mangaId, c.id);
  if (downloading[key]) {
    // 排队/下载中再点 = 取消这一话
    cancelDownloadTask(key);
    showToast(getDownloadTask(props.sourceId, props.mangaId, c.id) ? "正在取消这一话…" : "已取消这一话的下载");
    return;
  }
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

/* ---------- 批量下载：章节多选 ---------- */
const selectMode = ref(false);
const selectedIds = ref<Set<string>>(new Set());
let unregisterSelect: (() => void) | undefined;
watch(selectMode, (open) => {
  unregisterSelect?.();
  unregisterSelect = open
    ? registerBackHandler(() => { exitSelectMode(); return true; })
    : undefined;
});
function enterSelectMode() {
  selectMode.value = true;
  selectedIds.value = new Set();
}
function exitSelectMode() {
  selectMode.value = false;
  selectedIds.value = new Set();
}
function toggleSelect(c: Chapter) {
  const next = new Set(selectedIds.value);
  if (next.has(c.id)) next.delete(c.id);
  else next.add(c.id);
  selectedIds.value = next;
}
function selectChapters(list: Chapter[]) {
  selectedIds.value = new Set(list.map((c) => c.id));
}
/** 未下载且不在队列的话（全选/未读快捷选都只选这些，省得选完又跳过） */
function downloadable(list: Chapter[]): Chapter[] {
  return list.filter(
    (c) =>
      !isDownloaded(props.sourceId, props.mangaId, c.id) &&
      !getDownloadTask(props.sourceId, props.mangaId, c.id),
  );
}
const selectedDownloadable = computed(() =>
  downloadable(chapters.value.filter((c) => selectedIds.value.has(c.id))),
);
function batchDownload() {
  if (!detail.value || !selectedIds.value.size) return;
  const picked = chapters.value.filter((c) => selectedIds.value.has(c.id));
  const r = enqueueDownloads(
    picked.map((c) => ({
      sourceId: props.sourceId,
      mangaId: props.mangaId,
      mangaTitle: detail.value!.title,
      coverUrl: detail.value!.coverUrl,
      chapter: c,
      chapterTitle: chapterLabel(c),
    })),
  );
  exitSelectMode();
  const skipped = r.skippedDownloaded + r.skippedQueued;
  showToast(
    r.added
      ? `已加入下载队列 ${r.added} 话${skipped ? `，跳过 ${skipped} 话（已下载/已在队列）` : ""}，在设置→下载管理看进度`
      : "选中的都已下载或已在队列里",
  );
}

/* ---------- 智能换源 ---------- */
const showSwitch = ref(false);
/** 详情加载失败时 detail 为空，书名从书架/进度里捞；都没有则弹层里手动输入 */
const knownTitle = computed(
  () =>
    detail.value?.title ??
    shelfItem(props.sourceId, props.mangaId)?.title ??
    progress.value?.mangaTitle ??
    "",
);
/** 对位提示：以进度话为准（没有进度就不带，换源后从第一话/详情开始） */
const switchHint = computed<ChapterHint>(() => {
  const p = progress.value;
  if (!p) return {};
  const idx = chapters.value.findIndex((c) => c.id === p.chapterId);
  const ch = idx >= 0 ? chapters.value[idx] : undefined;
  return {
    number: ch?.number,
    title: ch?.title ?? p.chapterTitle,
    index: idx >= 0 ? idx : p.chapterIndex,
    total: chapters.value.length || p.chapterTotal,
    pageIndex: p.pageIndex,
  };
});
function onSwitched(outcome: SwitchOutcome) {
  showSwitch.value = false;
  emit("switchSource", outcome);
}

onMounted(() => {
  window.addEventListener("scroll", onDetailScroll, { passive: true });
  window.addEventListener("resize", measureTags);
  void load();
});
</script>

<template>
  <div
    class="detail-page"
    :class="{ 'manga-detail-page': !isNovel, 'novel-detail-page': isNovel, scrolled: detailScrolled, 'no-cover-color': !coverRgb }"
    :style="coverRgb ? { '--detail-rgb': coverRgb } : undefined"
    @click="menuOpen = false"
  >
    <!-- 顶部：漫画封面全幅大图（渐隐到正文）；小说封面模糊背景 + 取色渐变 -->
    <div
      class="detail-hero2"
      :class="{ 'manga-detail-hero': !isNovel && !!detail?.coverUrl }"
    >
      <div v-if="detail?.coverUrl" class="detail-hero-bg" aria-hidden="true">
        <CachedImage :src="detail.coverUrl" loading="eager" />
      </div>
      <div class="detail-hero-shade" aria-hidden="true"></div>

      <div class="detail-topbar2">
        <button class="detail-icon-btn" aria-label="返回" @click="emit('back')">
          <Icon name="back" :size="23" />
        </button>
        <span class="spacer"></span>
        <div v-if="detail" class="detail-menu-wrap">
          <button
            class="detail-icon-btn"
            aria-label="更多"
            @click.stop="menuOpen = !menuOpen"
          >
            <Icon name="moreVertical" :size="22" />
          </button>
          <div v-if="menuOpen" class="detail-menu" @click.stop>
            <button @click="load(true)"><Icon name="refresh" :size="18" />刷新详情</button>
            <button v-if="isLocal" @click.stop="askDeleteLocal">
              <Icon name="trash" :size="18" />{{ deleteArmed ? "确认删除？" : "删除本地漫画" }}
            </button>
          </div>
        </div>
      </div>

      <!-- 漫画：标题大字艺术字叠在封面下部渐隐处（照参考图海报标题），图下不再重复 -->
      <h1
        v-if="detail && !isNovel && detail.coverUrl"
        class="detail-title-art"
        :class="{ long: detail.title.length > 12, xlong: detail.title.length > 22 }"
      >{{ detail.title }}</h1>

      <div v-if="detail && isNovel" class="novel-detail-head">
        <div class="novel-detail-cover">
          <span class="cover-placeholder"><Icon name="book" :size="36" /></span>
          <CachedImage v-if="detail.coverUrl" :src="detail.coverUrl" :alt="detail.title" loading="eager" />
        </div>
        <div class="novel-detail-info">
          <h1>{{ detail.title }}</h1>
          <div class="novel-detail-author">{{ detail.author ?? "作者未知" }}<template v-if="statusLabel"> · {{ statusLabel }}</template></div>
          <div v-if="latestChapterTitle" class="novel-detail-latest">最新：{{ latestChapterTitle }}</div>
          <div v-if="readDuration" class="novel-detail-duration">阅读时长: {{ readDuration }}</div>
          <div v-if="wordCountLabel" class="novel-detail-pill">{{ wordCountLabel }}</div>
          <div v-if="detailTags.length" class="novel-detail-pill novel-detail-tagpill">
            <button v-for="t in (tagsExpanded ? detailTags : detailTags.slice(0, 6))" :key="t" @click="emit('search', props.sourceId, t)">{{ t }}</button>
            <button v-if="detailTags.length > 6" @click="tagsExpanded = !tagsExpanded">{{ tagsExpanded ? "收起" : `+${detailTags.length - 6}` }}</button>
          </div>
        </div>
      </div>
    </div>

    <div v-if="loading" class="spinner" aria-label="加载中"></div>

    <div v-else-if="error" class="empty-state error-state">
      <div class="empty-icon"><Icon name="alert" :size="34" /></div>
      <div class="empty-title">加载失败</div>
      <p>{{ error }}</p>
      <button class="btn-tonal" @click="load(true)">重试</button>
      <button v-if="!isLocal" class="btn-tonal" @click="showSwitch = true">
        <Icon name="swap" :size="17" />换个源看
      </button>
    </div>

    <template v-else-if="detail">
      <div class="detail-body" :class="{ 'novel-detail-body': isNovel }">
        <!-- 漫画：标题已叠在封面上（无封面时才落回图下），图下只留元信息一行 -->
        <div v-if="!isNovel" class="detail-head3">
          <h1 v-if="!detail.coverUrl" class="detail-title3">{{ detail.title }}</h1>
          <div class="detail-meta3">
            {{ detail.author ?? "作者未知" }}<template v-if="statusLabel"> · {{ statusLabel }}</template><template v-if="sourceName"> · {{ sourceName }}</template><template v-if="chapters.length"> · 共 {{ chapters.length }} 章</template><template v-if="latestUpdate"> · {{ latestUpdate }}更新</template><template v-if="readPercent"> · 已读 {{ readPercent }}</template>
          </div>
        </div>
        <template v-if="isNovel">
          <div class="novel-detail-cards">
            <button @click="showSwitch = true"><strong>{{ sourceName || "书源" }}</strong><span>书源</span></button>
            <button @click="showToc = true"><strong>{{ chapters.length }} <small>章</small></strong><span>目录</span></button>
            <button @click="showToast(detail.coverUrl ? '暂无更多图片，只有封面' : '暂无图片')"><strong>{{ detail.coverUrl ? "封面" : "暂无图片" }}</strong><span>图库</span></button>
          </div>
          <div v-if="detail.description" class="novel-intro-card">
            <p :class="{ clamped: descLong && !descExpanded }">{{ detail.description }}</p>
            <button v-if="descLong" @click="descExpanded = !descExpanded">{{ descExpanded ? "收起" : "展开" }}</button>
          </div>
        </template>
        <div
          v-if="detail.description && !isNovel && detail.description.trim() !== detail.title.trim()"
          class="desc-block"
        >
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

        <button
          v-if="!isNovel"
          class="detail-read-btn"
          :disabled="chapters.length === 0"
          @click="continueReading"
        >
          <Icon name="play" :size="20" />
          <span>{{ progress ? `继续阅读 ${progress.chapterTitle}` : "开始阅读" }}</span>
        </button>

        <!-- 圆钮排：书架 / 下载继续话 / 智能换源 / 原网页 -->
        <div v-if="!isNovel" class="detail-rounds">
          <button class="detail-round" :class="{ on: onShelf }" @click="toggle">
            <span class="detail-round-btn"><Icon name="heart" :size="23" :filled="onShelf" /></span>
            <span>{{ onShelf ? "已在书架" : "书架" }}</span>
          </button>
          <button
            v-if="chapters.length && !isLocal && !isNovel"
            class="detail-round"
            :class="{ on: continueDownloaded }"
            :title="continueChapter ? `下载${chapterLabel(continueChapter)}` : '下载'"
            @click="downloadContinue"
          >
            <span class="detail-round-btn"><Icon :name="continueDownloaded ? 'check' : 'download'" :size="23" /></span>
            <span>{{ continueDownloaded ? "已下载" : "下载" }}</span>
          </button>
          <button v-if="!isLocal" class="detail-round" @click="showSwitch = true">
            <span class="detail-round-btn"><Icon name="swap" :size="23" /></span>
            <span>换源</span>
          </button>
          <button
            v-if="!isLocal"
            class="detail-round"
            :disabled="!sourceWebUrl"
            @click="openSourceWeb"
          >
            <span class="detail-round-btn"><Icon name="globe" :size="23" /></span>
            <span>原网页</span>
          </button>
        </div>

        <!-- 标签：默认只显一行，溢出才出展开，别占满屏把章节挤下去 -->
        <div v-if="detailTags.length && !isNovel" class="detail-tags-wrap">
          <div
            ref="tagsEl"
            class="detail-tags"
            :class="{ expanded: tagsExpanded }"
          >
            <button
              v-for="t in detailTags" :key="t"
              @click="emit('search', props.sourceId, t)"
            >{{ t }}</button>
          </div>
          <button
            v-if="tagsOverflow || tagsExpanded"
            class="detail-tags-toggle"
            :aria-expanded="tagsExpanded"
            @click="tagsExpanded = !tagsExpanded"
          >
            {{ tagsExpanded ? "收起" : `展开 ${detailTags.length}` }}
            <Icon :name="tagsExpanded ? 'chevronUp' : 'chevronDown'" :size="15" />
          </button>
        </div>

        <div v-if="!isNovel && onShelf && store.categories.length" class="detail-categories">
          <span class="detail-categories-label">分类</span>
          <button
            v-for="c in store.categories" :key="c.id"
            class="chip" :class="{ active: itemCategories.includes(c.id) }"
            @click="toggleItemCategory(props.sourceId, props.mangaId, c.id)"
          >{{ c.name }}{{ c.hidden ? " · 隐藏" : "" }}</button>
        </div>

        <!-- 章节（仅漫画；小说走上方目录卡的 NovelTocPage，详情页不再重复摊列表） -->
        <template v-if="!isNovel">
        <div class="detail-ch-head">
          <h2>共 {{ chapters.length }} 章</h2>
          <span v-if="unreadCount && progress" class="detail-ch-sub">{{ unreadCount }} 话未读</span>
          <span class="spacer"></span>
          <button
            v-if="!isLocal && !isNovel && chapters.length"
            class="detail-select-btn"
            :class="{ active: selectMode }"
            @click="selectMode ? exitSelectMode() : enterSelectMode()"
          >
            <Icon name="download" :size="15" />{{ selectMode ? "取消多选" : "多选下载" }}
          </button>
          <div v-if="chapters.length > 1" class="detail-order-seg" role="group" aria-label="章节顺序">
            <button :class="{ active: !reversed }" @click="reversed && toggleOrder()">正序</button>
            <button :class="{ active: reversed }" @click="!reversed && toggleOrder()">倒序</button>
          </div>
        </div>

        <div v-if="chapters.length === 0" class="empty-state empty-state-compact">
          <div class="empty-icon"><Icon name="layers" :size="34" /></div>
          <div class="empty-title">暂时没有可读章节</div>
          <p>这个源下可能只有外链章节，或暂无中文/英文翻译。</p>
          <button v-if="!isLocal" class="btn-tonal" @click="showSwitch = true">
            <Icon name="swap" :size="17" />换个源看
          </button>
        </div>

        <div v-if="chapterGroups.length" class="detail-ch-groups">
          <button v-for="(g, gi) in chapterGroups" :key="g.label"
            :class="{ active: gi === activeGroup }" @click="chapterGroup = gi">{{ g.label }}</button>
        </div>
        <div v-if="chapters.length" class="detail-ch-list">
          <button
            v-for="c in visibleChapters"
            :key="c.id"
            class="detail-ch-item"
            :class="[chapterState(c), { selected: selectMode && selectedIds.has(c.id) }]"
            @click="selectMode ? toggleSelect(c) : emit('read', c, chapters, detail.title, detail.coverUrl)"
          >
            <span
              v-if="selectMode"
              class="detail-ch-check"
              :class="{ on: selectedIds.has(c.id) }"
              aria-hidden="true"
            >
              <Icon v-if="selectedIds.has(c.id)" name="check" :size="14" />
            </span>
            <span
              v-else
              class="detail-ch-dot"
              :class="{ hide: chapterState(c) === 'read' }"
              aria-hidden="true"
            ></span>
            <span class="detail-ch-main">
              <span class="detail-ch-title">
                <span class="detail-ch-title-text">{{ chapterLabel(c) }}</span>
                <span v-if="chapterState(c) === 'current'" class="detail-ch-badge">正在读</span>
              </span>
              <span v-if="chapterSub(c)" class="detail-ch-sub2">{{ chapterSub(c) }}</span>
            </span>
            <span
              v-if="!isLocal && !isNovel && !selectMode"
              class="detail-ch-download"
              :class="{ done: isDownloaded(props.sourceId, props.mangaId, c.id), failed: getDownloadTask(props.sourceId, props.mangaId, c.id)?.status === 'failed' }"
              role="button"
              :aria-label="downloading[downloadKey(props.sourceId, props.mangaId, c.id)] ? '下载中，点按取消' : isDownloaded(props.sourceId, props.mangaId, c.id) ? '已下载，点按删除' : getDownloadTask(props.sourceId, props.mangaId, c.id)?.status === 'failed' ? '下载失败，点按重试' : '下载这一话'"
              @click.stop="onDownload(c)"
            >
              <span
                v-if="downloading[downloadKey(props.sourceId, props.mangaId, c.id)]"
                class="detail-ch-progress"
              >{{ downloading[downloadKey(props.sourceId, props.mangaId, c.id)] }}</span>
              <Icon
                v-else
                :name="isDownloaded(props.sourceId, props.mangaId, c.id) ? 'check' : getDownloadTask(props.sourceId, props.mangaId, c.id)?.status === 'failed' ? 'refresh' : 'download'"
                :size="18"
              />
            </span>
          </button>
        </div>

        </template>

        <!-- 建议：同源 explore 推荐，标注分区名 -->
        <template v-if="recommendations.length && !isNovel">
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

        <!-- 多选下载底栏 -->
        <div v-if="selectMode" class="detail-select-bar">
          <div class="detail-select-quick">
            <button @click="selectChapters(downloadable(chapters))">全选未下载</button>
            <button @click="selectChapters(downloadable(chapters.filter((c) => chapterState(c) === 'unread')))">未读</button>
            <button @click="selectChapters(downloadable(chapters.slice(-10)))">最新 10 话</button>
            <button :disabled="!selectedIds.size" @click="selectedIds = new Set()">清空</button>
          </div>
          <div class="detail-select-actions">
            <span class="detail-select-count">
              已选 {{ selectedIds.size }} 话<template v-if="selectedIds.size !== selectedDownloadable.length"> · 可下 {{ selectedDownloadable.length }}</template>
            </span>
            <button class="detail-select-cancel" @click="exitSelectMode">取消</button>
            <button
              class="detail-select-go"
              :disabled="!selectedDownloadable.length"
              @click="batchDownload"
            >
              <Icon name="download" :size="17" />下载 {{ selectedDownloadable.length }} 话
            </button>
          </div>
        </div>
      </div>
    </template>
    <div v-if="detail && isNovel" class="novel-detail-bottom">
      <button class="shelf" @click="toggle">{{ onShelf ? "已在书架" : "放入书架" }}</button>
      <button class="read" :disabled="!chapters.length" @click="continueReading">{{ progress ? "继续阅读" : "阅读" }}</button>
    </div>
    <NovelTocPage
      v-if="showToc && detail"
      :source-id="props.sourceId"
      :manga-id="props.mangaId"
      :manga-title="detail.title"
      :source-name="sourceName"
      :chapters="chapters"
      :current-chapter-id="progress?.chapterId"
      @close="showToc = false"
      @select="tocSelect"
      @jump-bookmark="tocJumpBookmark"
    />
    <SourceSwitchSheet
      v-if="showSwitch"
      :current-source-id="props.sourceId"
      :manga-id="props.mangaId"
      :title="knownTitle"
      :hint="switchHint"
      @close="showSwitch = false"
      @switched="onSwitched"
    />
    <div v-if="toast" class="app-toast">{{ toast }}</div>
  </div>
</template>
