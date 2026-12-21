<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { isTauri, resolveImageUrl, saveImageBlob, saveImageFile, shareImageBlob, shareImageFile } from "../platform";
import { needsImageModify, pageImageBlob, pageImageDataUrl, resolvePageImageUrl } from "../imageModify";
import {
  aiConfig,
  aiConfigured,
  aiTranslationKey,
  getAiTranslation,
  mergeAiTranslation,
  prepareAiImage,
  setAiTranslation,
  translateAiImage,
  type AiBlock,
} from "../aiTranslate";
import { getSource } from "../sources";
import {
  BOOK_READER_FIELDS,
  getBookReaderSettings,
  getProgress,
  isOnShelf,
  setBookReaderSettings,
  setProgress,
  settings,
  toggleShelf,
  updateSettings,
  type AppSettings,
} from "../store";
import ReaderSettings from "../components/ReaderSettings.vue";
import { immersiveSupported, releaseReaderImmersive, setReaderImmersive } from "../immersive";
import { setNativeKeepAwake, setNativeOrientation, setNativeVolumeKeys } from "../nativeReader";
import { registerBackHandler } from "../back";
import { cancelDownloadTask, downloadChapter, downloadKey, downloading, enqueueDownloads, getDownload, getDownloadTask, isDownloaded, removeDownload } from "../downloads";
import { extractCoverRgb } from "../coverColor";
import type { Chapter, PageImage } from "../types";
import Icon from "../components/Icon.vue";
import SourceSwitchSheet from "../components/SourceSwitchSheet.vue";
import { LOCAL_SOURCE_ID } from "../local";
import type { ChapterHint, SwitchOutcome } from "../switchSource";
import { detectLightPage, enhancePageImage } from "../imageEnhance";
import {
  recordChapterFinished,
  recordPageView,
  recordReadingSeconds,
  type StatsBookRef,
} from "../stats";

const props = defineProps<{
  sourceId: string;
  mangaId: string;
  mangaTitle: string;
  chapter: Chapter;
  chapters: Chapter[];
  coverUrl?: string;
}>();
const emit = defineEmits<{
  back: [];
  changeChapter: [chapter: Chapter];
  /** 智能换源成功：父层把阅读器换成新源对位话 */
  switchSource: [outcome: SwitchOutcome];
}>();

/* 每本独立设置：eff = 全局设置合并本书覆盖（模式/方向/页间距/背景/滤镜），
 * 阅读器内所有设置读取走 eff；写入时本书字段在开启独立设置后只写本书。 */
const bookOverride = computed(() =>
  getBookReaderSettings(props.sourceId, props.mangaId),
);
const hasBookOverride = computed(
  () => !!bookOverride.value && Object.keys(bookOverride.value).length > 0,
);
const eff = computed<AppSettings>(() => ({ ...settings, ...bookOverride.value }));
function updateReader(patch: Partial<AppSettings>) {
  if (!hasBookOverride.value) {
    updateSettings(patch);
    return;
  }
  const bookPatch: Record<string, unknown> = {};
  const globalPatch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if ((BOOK_READER_FIELDS as readonly string[]).includes(k)) bookPatch[k] = v;
    else globalPatch[k] = v;
  }
  if (Object.keys(bookPatch).length) {
    setBookReaderSettings(props.sourceId, props.mangaId, bookPatch);
  }
  if (Object.keys(globalPatch).length) {
    updateSettings(globalPatch as Partial<AppSettings>);
  }
}

/* 智能暗色逐页底色判定 / 画质增强结果，按 chapterId:页码 存；
 * 只处理当前页附近窗口（见下方 scheduleTone/scheduleEnhance）。 */
const lightPages = ref<Record<string, boolean>>({});
const enhancedUrls = ref<Record<string, string>>({});
const enhanceFailed = ref<Record<string, boolean>>({});
/** 设置里按住对比：临时显示原图 */
const compareOriginal = ref(false);
const enhanceState = computed<"off" | "processing" | "ready" | "failed">(() => {
  if (eff.value.imageEnhance === "off") return "off";
  const key = pageKey(activeChapter.value.id, pageIndex.value);
  if (enhancedUrls.value[key]) return "ready";
  if (enhanceFailed.value[key]) return "failed";
  return "processing";
});
/** 单页图片加载失败原因（chapterId:页码 -> 原因）：显示占位+重试，不黑屏 */
const failedPages = ref<Record<string, string>>({});
function pageKey(chapterId: string, i: number) {
  return `${chapterId}:${i}`;
}

/* 当前话：跨话瀑布流滚动跨段时内部切换并 emit 同步父层，
 * props.chapter 只作外部入口（详情/目录/换源跳入）。 */
const activeChapter = ref<Chapter>(props.chapter);
let loadedForKey = "";
function readerKey(chapterId: string) {
  return `${props.sourceId}:${props.mangaId}:${chapterId}`;
}

type Mode = "scroll" | "page";
// 阅读模式来自阅读设置（默认模式），阅读器内切换也会写回设置
const mode = computed<Mode>(() => eff.value.readerMode);
const showSettings = ref(false);
// 设置面板打开时，返回键先关面板
let unregisterSettings: (() => void) | undefined;
watch(showSettings, (open) => {
  if (!open) compareOriginal.value = false;
  unregisterSettings?.();
  unregisterSettings = open
    ? registerBackHandler(() => { showSettings.value = false; return true; })
    : undefined;
});

/* 章节目录抽屉 */
const showToc = ref(false);
const tocReversed = ref((() => {
  try { return localStorage.getItem("manga-reader:toc-reversed") === "1"; }
  catch { return false; }
})());
const tocListEl = ref<HTMLElement | null>(null);
const tocReadIds = ref<Set<string>>(new Set());
let unregisterToc: (() => void) | undefined;
watch(showToc, (open) => {
  unregisterToc?.();
  unregisterToc = open
    ? registerBackHandler(() => { showToc.value = false; return true; })
    : undefined;
  if (!open && eff.value.immersiveMode) barsVisible.value = false;
});
const tocChapters = computed(() =>
  tocReversed.value ? [...props.chapters].reverse() : props.chapters,
);
function scrollTocToCurrent() {
  nextTick(() => {
    const list = tocListEl.value;
    const cur = list?.querySelector<HTMLElement>("[data-toc-current='1']");
    if (list && cur) {
      list.scrollTop = Math.max(0, cur.offsetTop - list.clientHeight / 2 + cur.clientHeight / 2);
    }
  });
}
/* 动态取色统一：封面主色写入阅读器根节点 --reader-rgb，
   顶栏/底栏/目录弹层共用同一套变量；失败为空回退风格色（CSS 默认值）。
   进阅读器即取色（coverColor 按 URL 缓存），换话不重取、不闪；
   换漫画（coverUrl 变）时保留旧色直到新色回来，避免闪回风格色。 */
const coverRgb = ref("");
let coverColorToken = 0;
function loadCoverColor() {
  const mine = ++coverColorToken;
  const cover = props.coverUrl;
  void extractCoverRgb(cover).then((rgb) => {
    if (mine === coverColorToken && cover === props.coverUrl) coverRgb.value = rgb;
  });
}
watch(() => props.coverUrl, loadCoverColor);
const readerStyle = computed(() =>
  coverRgb.value ? { "--reader-rgb": coverRgb.value } : {},
);
const tocPanelStyle = computed(() => ({
  ...(tocDragY.value ? { transform: `translateY(${tocDragY.value}px)`, transition: "none" } : {}),
}));
function openToc() {
  tocReadIds.value = readSet();
  showToc.value = true;
  barsVisible.value = true;
  scrollTocToCurrent();
  window.setTimeout(scrollTocToCurrent, 80);
}
function toggleTocOrder() {
  tocReversed.value = !tocReversed.value;
  try { localStorage.setItem("manga-reader:toc-reversed", tocReversed.value ? "1" : "0"); }
  catch { /* 存储不可用时静默 */ }
  scrollTocToCurrent();
}
/** 已读集合预计算：目录每行调用 findIndex 是 O(n²)，上千话时打开目录卡 */
const tocReadSet = computed(() => {
  const set = new Set(tocReadIds.value);
  if (chapterIdx.value > 0) {
    for (let i = 0; i < chapterIdx.value; i++) set.add(props.chapters[i].id);
  }
  set.delete(activeChapter.value.id);
  return set;
});
function tocIsRead(c: Chapter): boolean {
  return tocReadSet.value.has(c.id);
}
function tocSub(c: Chapter): string {
  return [
    c.volume ? `第 ${c.volume} 卷` : "",
    c.pageCount ? `${c.pageCount} 页` : "",
    c.group ?? "",
    c.language ?? "",
  ].filter(Boolean).join(" · ");
}
function jumpToChapter(c: Chapter) {
  showToc.value = false;
  if (c.id !== activeChapter.value.id) goToChapter(c);
}
/** 目录行副文案：优先发布日期（照参考图 2026/8/1），无日期回退卷/页数等 */
function tocDate(c: Chapter): string {
  if (c.date) {
    const d = new Date(c.date);
    if (!Number.isNaN(d.getTime())) {
      return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
    }
    return c.date;
  }
  return tocSub(c);
}
/* 目录行下载：复用整话离线下载；已下载再点删除记录（与详情页一致） */
async function onTocDownload(c: Chapter) {
  const key = downloadKey(props.sourceId, props.mangaId, c.id);
  if (downloading[key]) {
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
      mangaTitle: props.mangaTitle,
      coverUrl: props.coverUrl,
      chapter: c,
      chapterTitle: chapterLabel(c),
    });
    showToast(`已下载 ${rec.pages.length} 页，可离线阅读`);
  } catch (e) {
    showToast(e instanceof Error ? e.message : String(e));
  }
}
/* 目录弹层下滑关闭：拖把手/标题区，跟手下移，过阈值关闭 */
const tocDragY = ref(0);
let tocDragStartY = 0;
let tocDragging = false;
function onTocDragStart(e: TouchEvent) {
  tocDragging = true;
  tocDragStartY = e.touches[0].clientY;
  tocDragY.value = 0;
}
function onTocDragMove(e: TouchEvent) {
  if (!tocDragging) return;
  tocDragY.value = Math.max(0, e.touches[0].clientY - tocDragStartY);
}
function onTocDragEnd() {
  if (!tocDragging) return;
  tocDragging = false;
  // 目录弹层下滑过阈值关闭
  if (tocDragY.value > 80) showToc.value = false;
  tocDragY.value = 0;
}

/* 跨话瀑布流段模型：条漫时下一话预加载成一段接在当前话下方，
 * 滚动跨段即切换当前话；保留上一段可回滚，更远的段修剪并补偿滚动。
 * pageUrls/rawPages/originalUrls 始终指向当前段，翻页模式逻辑不变。 */
interface ReaderSegment {
  chapter: Chapter;
  raw: PageImage[];
  urls: string[];
  originals: string[];
  status: "loading" | "ready" | "error";
  error: string;
  /** 外部跳入的首段不显示话间分隔条 */
  initial: boolean;
}
const segments = ref<ReaderSegment[]>([]);
/* 段必须 reactive 创建：load/resolveSegment 持有的是段对象本身，
 * 直接改 seg.urls/seg.status 若绕过代理不触发响应——pageUrls 计算属性
 * 会缓存空数组（翻页模式 1/0 黑屏），条漫模板直读 segments 才看得到图。 */
function makeSegment(chapter: Chapter, initial: boolean): ReaderSegment {
  return reactive<ReaderSegment>({
    chapter, raw: [], urls: [], originals: [],
    status: "loading", error: "", initial,
  });
}
const activeSegment = computed(() =>
  segments.value.find((seg) => seg.chapter.id === activeChapter.value.id),
);
const pageUrls = computed<string[]>({
  get: () => activeSegment.value?.urls ?? [],
  set: (v) => { if (activeSegment.value) activeSegment.value.urls = v; },
});
const rawPages = computed<PageImage[]>({
  get: () => activeSegment.value?.raw ?? [],
  set: (v) => { if (activeSegment.value) activeSegment.value.raw = v; },
});
const originalUrls = computed<string[]>({
  get: () => activeSegment.value?.originals ?? [],
  set: (v) => { if (activeSegment.value) activeSegment.value.originals = v; },
});
const pageIndex = ref(0);
const loading = ref(true);
const error = ref("");
const barsVisible = ref(true);
const scrollRoot = ref<HTMLElement | null>(null);
const toast = ref("");
let toastTimer: number | undefined;
function showToast(msg: string) {
  toast.value = msg;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toast.value = ""), 3200);
}
/* 长按菜单 / 双击缩放状态 */
const longPressIndex = ref<number | null>(null);
const longPressChapterId = ref<string | undefined>(undefined);
const savingImage = ref(false);
let unregisterMenu: (() => void) | undefined;
watch(longPressIndex, (v) => {
  unregisterMenu?.();
  unregisterMenu = v !== null
    ? registerBackHandler(() => { longPressIndex.value = null; return true; })
    : undefined;
});
const zoomScale = ref(1);
const zoomX = ref(0);
const zoomY = ref(0);
const zoomOrigin = ref("50% 50%");
/** 缩放动画中才开 transition：以前 .reader-zoomed 把 transition 关掉，
 * 放大瞬间跳变、只有还原有动画，就是双击不顺滑的主因。 */
const zoomAnimating = ref(false);
const zoomWrapEl = ref<HTMLElement | null>(null);
let zoomAnimTimer: number | undefined;
function animateZoomTo(scale: number, x = zoomX.value, y = zoomY.value) {
  zoomAnimating.value = true;
  zoomScale.value = scale; zoomX.value = x; zoomY.value = y;
  window.clearTimeout(zoomAnimTimer);
  zoomAnimTimer = window.setTimeout(() => (zoomAnimating.value = false), 320);
}
function resetZoom(animate = false) {
  if (animate && zoomScale.value > 1) animateZoomTo(1, 0, 0);
  else { zoomScale.value = 1; zoomX.value = 0; zoomY.value = 0; zoomAnimating.value = false; }
}
/** 平移钳制：不让图被拖出屏幕只剩黑边 */
function clampPan(x: number, y: number): [number, number] {
  const mx = ((zoomScale.value - 1) * window.innerWidth) / 2 + 40;
  const my = ((zoomScale.value - 1) * window.innerHeight) / 2 + 40;
  return [Math.max(-mx, Math.min(mx, x)), Math.max(-my, Math.min(my, y))];
}
watch([pageIndex, mode, () => activeChapter.value.id], () => resetZoom());
watch(() => eff.value.disableZoom, (off) => { if (off) resetZoom(); });
let observer: IntersectionObserver | null = null;

/* 页面布局：双页 / 自动（横屏双页、竖屏单页） */
const viewport = ref({ w: window.innerWidth, h: window.innerHeight });
function onResize() { viewport.value = { w: window.innerWidth, h: window.innerHeight }; }
const effectiveDouble = computed(() =>
  (eff.value.pageLayout === "double" ||
  (eff.value.pageLayout === "auto" && viewport.value.w > viewport.value.h)),
);
/* 双页左右顺序：右到左时后一页在左；反向双页再互换 */
const spreadReversed = computed(
  () => (eff.value.pageDirection === "rtl") !== eff.value.reverseDoublePage,
);

/* 图片原始尺寸：判断宽图（拆分双页 / 旋转横向图片） */
const imageDims = ref<Record<string, { w: number; h: number }>>({});
function recordDims(i: number, img: HTMLImageElement, chapterId: string = activeChapter.value.id) {
  if (!img.naturalWidth || !img.naturalHeight) return;
  const key = `${chapterId}:${i}`;
  const old = imageDims.value[key];
  // 同尺寸不重复写：条漫每页 load 都展开新对象会触发整列图片重渲染
  if (old && old.w === img.naturalWidth && old.h === img.naturalHeight) return;
  // 原地写单个键：展开新对象会让所有读 imageDims 的计算属性全量重跑，
  // 邻页 load 恰好发生在拖动中时就是一帧卡顿
  if (Object.keys(imageDims.value).length > 800) imageDims.value = {};
  imageDims.value[key] = { w: img.naturalWidth, h: img.naturalHeight };
}
function isWide(i: number): boolean {
  const d = imageDims.value[`${activeChapter.value.id}:${i}`];
  return !!d && d.w > d.h * 1.15;
}
/* 拆分双页当前显示第几半（0 = 先看的一半） */
const splitHalf = ref(0);
const splitActive = computed(() =>
  mode.value === "page" && eff.value.splitWidePages && !effectiveDouble.value &&
  isWide(pageIndex.value),
);
const rotateActive = computed(() =>
  mode.value === "page" && eff.value.rotateWidePages && !effectiveDouble.value &&
  !splitActive.value && isWide(pageIndex.value),
);
/* 普通单页（适应屏幕）：三页轨道，邻页预先渲染在 DOM 里，
   拖动时邻页跟手露出、翻页后节点按页码 key 复用不重挂载。
   旧实现只有当前页一层，拖动露黑底，松手整块重挂载+新图解码/绘制，
   就是左右划「卡」的来源。双页/拆分/旋转/非适应屏幕仍走单层。 */
const plainTrack = computed(() =>
  mode.value === "page" && !effectiveDouble.value && !splitActive.value &&
  !rotateActive.value && eff.value.zoomMode === "screen",
);
const trackIndices = computed(() =>
  [pageIndex.value - 1, pageIndex.value, pageIndex.value + 1]
    .filter((i) => i >= 0 && i < pageUrls.value.length),
);
function slideTransform(i: number): string {
  const off = i - pageIndex.value;
  const sign = eff.value.pageDirection === "rtl" ? -1 : 1;
  return `translate3d(${off * sign * 100}%, 0, 0)`;
}
/** 拆分时先看哪一半：右到左先看右半，反向双页互换；返回 true 表示显示右半 */
const splitShowsRight = computed(() => {
  const firstIsRight = (eff.value.pageDirection === "rtl") !== eff.value.reverseDoublePage;
  return splitHalf.value === 0 ? firstIsRight : !firstIsRight;
});
const splitWrapStyle = computed(() => {
  const d = imageDims.value[`${activeChapter.value.id}:${pageIndex.value}`];
  if (!d) return {};
  const aspect = d.w / 2 / d.h;
  const base: Record<string, string> = { aspectRatio: `${aspect}` };
  if (eff.value.zoomMode === "width") base.width = "100%";
  else if (eff.value.zoomMode === "height") { base.height = "100dvh"; base.width = `calc(100dvh * ${aspect})`; }
  else if (eff.value.zoomMode === "original") base.width = `${Math.round(d.w / 2)}px`;
  else base.width = `min(100vw, calc(100dvh * ${aspect}))`;
  return base;
});
const rotateWrapStyle = computed(() => {
  const d = imageDims.value[`${activeChapter.value.id}:${pageIndex.value}`];
  if (!d) return {};
  const aspect = d.h / d.w;
  const base: Record<string, string> = { aspectRatio: `${aspect}` };
  if (eff.value.zoomMode === "width") base.width = "100%";
  else if (eff.value.zoomMode === "height") { base.height = "100dvh"; base.width = `calc(100dvh * ${aspect})`; }
  else if (eff.value.zoomMode === "original") base.width = `${d.h}px`;
  else base.width = `min(100vw, calc(100dvh * ${aspect}))`;
  return base;
});
const rotateImgStyle = computed(() => {
  const d = imageDims.value[`${activeChapter.value.id}:${pageIndex.value}`];
  return d ? { width: `${(d.w / d.h) * 100}%` } : {};
});

/* 滤镜：逐页计算。手动反色全页反；智能暗色只反检测为白底的页
 * （黑底/彩页不动），两者同开以手动反色为准不重复反。 */
function buildFilter(invert: boolean): string | undefined {
  const parts: string[] = [];
  if (invert) parts.push("invert(1)", "hue-rotate(180deg)");
  if (eff.value.readerBrightness !== 100) parts.push(`brightness(${eff.value.readerBrightness}%)`);
  if (eff.value.readerContrast !== 100) parts.push(`contrast(${eff.value.readerContrast}%)`);
  if (eff.value.readerGrayscale) parts.push("grayscale(1)");
  if (eff.value.readerEyeCare) parts.push("sepia(0.45)", "saturate(0.85)");
  return parts.length ? parts.join(" ") : undefined;
}
function pageFilter(chapterId: string | undefined, i: number): string | undefined {
  const smart =
    eff.value.smartDark &&
    !eff.value.readerInvert &&
    !!lightPages.value[pageKey(chapterId ?? activeChapter.value.id, i)];
  return buildFilter(eff.value.readerInvert || smart);
}

/* 显示图源：画质增强结果优先（原图插值+降噪+锐化），
 * 其次裁边/降采样变体。 */
function segDisplayUrl(seg: ReaderSegment, i: number): string {
  if (!compareOriginal.value) {
    const en = enhancedUrls.value[pageKey(seg.chapter.id, i)];
    if (en) return en;
  }
  return seg.urls[i] || "";
}
function activeDisplayUrl(i: number): string {
  const enhanced = compareOriginal.value ? "" : enhancedUrls.value[pageKey(activeChapter.value.id, i)];
  if (enhanced) return enhanced;
  return pageUrls.value[i] || "";
}

/* 当前页附近窗口：智能暗色检测与画质增强只处理这一段，
 * 逐页串行，翻页/换话/改设置即作废上一轮，避免整话排队算图。 */
function windowIndices(): number[] {
  const len = rawPages.value.length;
  const from = Math.max(0, pageIndex.value - 1);
  const to = Math.min(len - 1, pageIndex.value + Math.max(eff.value.preloadPages, 2) + 1);
  const out: number[] = [];
  for (let i = from; i <= to; i++) out.push(i);
  return out;
}
let toneToken = 0;
async function scheduleTone() {
  const token = ++toneToken;
  if (!eff.value.smartDark || eff.value.readerInvert) return;
  const chapterId = activeChapter.value.id;
  for (const i of windowIndices()) {
    if (token !== toneToken) return;
    const key = pageKey(chapterId, i);
    if (key in lightPages.value) continue;
    const raw = rawPages.value[i];
    if (!raw) continue;
    const light = await detectLightPage(raw);
    if (token !== toneToken) return;
    if (light !== null) lightPages.value[key] = light;
  }
}
let enhanceToken = 0;
async function scheduleEnhance() {
  const token = ++enhanceToken;
  const level = eff.value.imageEnhance;
  if (level === "off") return;
  const chapterId = activeChapter.value.id;
  // 当前页最先处理：以前从上一页开始串行，用户开增强半天看不到效果
  const order = [pageIndex.value, ...windowIndices().filter((i) => i !== pageIndex.value)];
  for (const i of order) {
    if (token !== enhanceToken) return;
    const key = pageKey(chapterId, i);
    if (enhancedUrls.value[key]) continue;
    const raw = rawPages.value[i];
    if (!raw) continue;
    // 目标宽=显示宽 2 倍（放大看也清晰）：以前与降采样同宽，增强完和原图一样糊
    const target = Math.min(2400, readerMaxWidth() * 2);
    const url = await enhancePageImage(raw, level, target);
    if (token !== enhanceToken || eff.value.imageEnhance !== level) return;
    if (url) { enhancedUrls.value[key] = url; delete enhanceFailed.value[key]; }
    else enhanceFailed.value[key] = true;
  }
}
watch(
  [() => eff.value.smartDark, () => eff.value.readerInvert, pageIndex,
   () => activeChapter.value.id, () => rawPages.value.length],
  () => { void scheduleTone(); },
);
watch(
  [() => eff.value.imageEnhance, pageIndex,
   () => activeChapter.value.id, () => rawPages.value.length],
  ([level], [prevLevel]) => {
    // 关掉或换强度：旧结果先撤下（模块缓存还在，切回来秒恢复）
    if (level === "off" || level !== prevLevel) { enhancedUrls.value = {}; enhanceFailed.value = {}; compareOriginal.value = false; }
    void scheduleEnhance();
  },
);

/* 翻页动画方向 */
const turnDirection = ref(1);

const chapterIdx = computed(() =>
  props.chapters.findIndex((c) => c.id === activeChapter.value.id),
);
const prevChapter = computed(() =>
  chapterIdx.value > 0 ? props.chapters[chapterIdx.value - 1] : undefined,
);
const nextChapter = computed(() =>
  chapterIdx.value >= 0 && chapterIdx.value < props.chapters.length - 1
    ? props.chapters[chapterIdx.value + 1]
    : undefined,
);

function chapterLabel(c: Chapter): string {
  const num = c.number ? `第 ${c.number} 话` : "";
  return [num, c.title].filter(Boolean).join(" ") || "无标题章节";
}

/* 智能换源：加载失败时一键去其他源找同名书，对位当前话 */
const showSwitch = ref(false);
const switchHint = computed<ChapterHint>(() => ({
  number: activeChapter.value.number,
  title: activeChapter.value.title,
  index: chapterIdx.value >= 0 ? chapterIdx.value : undefined,
  total: props.chapters.length,
  pageIndex: pageIndex.value,
}));
function onSwitched(outcome: SwitchOutcome) {
  showSwitch.value = false;
  emit("switchSource", outcome);
}

/** 未解析页的占位图（1x1 透明），避免 WebView 直连原 URL 被防盗链拦 */
const PAGE_PLACEHOLDER =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
let loadToken = 0;

/** 已下载章节优先用本地记录的页列表，图片命中磁盘缓存可离线读 */
async function fetchChapterPages(chapter: Chapter): Promise<PageImage[]> {
  const downloaded = getDownload(props.sourceId, props.mangaId, chapter.id);
  const pages = downloaded?.pages.length
    ? downloaded.pages
    : await Promise.race([
        getSource(props.sourceId).pages(chapter.id, props.mangaId),
        new Promise<never>((_, reject) =>
          window.setTimeout(
            () => reject(new Error("这一话加载超时（源站无响应或被限流），可重试或换个源看")),
            60000,
          ),
        ),
      ]);
  if (!pages.length) {
    throw new Error("这一话没有页面图片（源返回了空列表，可能需登录或章节已下架）");
  }
  return pages;
}

/* 阅读页降采样目标宽：约屏宽×2（DPR 封顶 2）、上限 1440。
 * 原图 2000~3000px 时解码位图/GPU 纹理按原尺寸算，滑动掉帧；
 * 降采样后纹理内存降到 1/4 以下。 */
function readerMaxWidth(): number {
  return Math.min(
    1440,
    Math.max(720, Math.round(window.innerWidth * Math.min(window.devicePixelRatio || 1, 2))),
  );
}

/**
 * 解析一页显示图：源声明改写（解扰）时走改写管线，改写失败
 * 回退原图并提示一次（不崩、不黑屏，图可能是乱序的）；
 * 原图也拿不到才抛错落失败占位。
 */
let modifyWarnedFor = "";
async function resolveDisplayPage(page: PageImage, maxWidth: number): Promise<string> {
  const withTimeout = (p: Promise<string>) =>
    Promise.race([
      p,
      new Promise<never>((_, reject) =>
        window.setTimeout(() => reject(new Error("图片加载超时（源站无响应或被限流）")), 45000),
      ),
    ]);
  if (!needsImageModify(page)) {
    return withTimeout(resolveImageUrl(page.url, page.headers, maxWidth, true));
  }
  try {
    return await withTimeout(resolvePageImageUrl(page, maxWidth, true));
  } catch (e) {
    // onResponse 加密图没有可回退的原图（原图是密文），
    // 直接抛错落失败占位重试，不假装显示原图
    if (page.onResponse) throw e;
    const warnKey = `${props.sourceId}:${props.mangaId}`;
    if (modifyWarnedFor !== warnKey) {
      modifyWarnedFor = warnKey;
      showToast(`图片解扰失败，已显示原图：${e instanceof Error ? e.message : String(e)}`);
    }
    return withTimeout(resolveImageUrl(page.url, page.headers, maxWidth, true));
  }
}

/**
 * 渐进解析一段：先解析 priorityStart 附近几页就返回（打开/接续不等待整话），
 * 其余后台并发 3 补齐。段被修剪/换书后自动停。
 */
async function resolveSegment(
  seg: ReaderSegment,
  priorityStart: number,
  isAlive: () => boolean,
) {
  const pages = seg.raw;
  if (!seg.urls.length) {
    seg.urls = pages.map(() => PAGE_PLACEHOLDER);
    seg.originals = pages.map(() => PAGE_PLACEHOLDER);
  }
  const maxWidth = readerMaxWidth();
  const resolveOne = async (i: number) => {
    const key = pageKey(seg.chapter.id, i);
    try {
      // strict + 45 秒超时：抓图失败/挂死都落到失败占位可重试。
      // 以前失败回退原 URL 直连（防盗链必裂）且 img 无 @error，
      // 挂死则整话停在 loading——两种都是用户看到的黑屏。
      const resolved = await resolveDisplayPage(pages[i], maxWidth);
      if (!isAlive() || !segments.value.includes(seg)) return;
      seg.originals[i] = resolved;
      if (seg.urls[i] === PAGE_PLACEHOLDER) seg.urls[i] = resolved;
      delete failedPages.value[key];
    } catch (e) {
      if (!isAlive() || !segments.value.includes(seg)) return;
      failedPages.value[key] = e instanceof Error ? e.message : String(e);
    }
  };
  const start = Math.max(0, priorityStart - 1);
  const priorityEnd = Math.min(
    pages.length,
    priorityStart + Math.max(eff.value.preloadPages, 2) + 1,
  );
  const priority: number[] = [];
  for (let i = start; i < priorityEnd; i++) priority.push(i);
  await Promise.all(priority.map(resolveOne));
  const rest = pages.map((_, i) => i).filter((i) => i < start || i >= priorityEnd);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(3, rest.length) }, async () => {
    while (cursor < rest.length && isAlive() && segments.value.includes(seg)) {
      await resolveOne(rest[cursor++]);
    }
  });
  void Promise.all(workers).then(() => {
    if (isAlive() && seg.chapter.id === activeChapter.value.id && eff.value.trimBorders) {
      void applyTrim();
    }
  });
  if (!rest.length && seg.chapter.id === activeChapter.value.id && eff.value.trimBorders) {
    void applyTrim();
  }
}

/** 单页重试：清失败标记，重新走严格解析（失败再落回占位） */
async function retryPage(seg: ReaderSegment, i: number) {
  const raw = seg.raw[i];
  if (!raw) return;
  const key = pageKey(seg.chapter.id, i);
  delete failedPages.value[key];
  seg.urls[i] = PAGE_PLACEHOLDER;
  seg.originals[i] = PAGE_PLACEHOLDER;
  try {
    const resolved = await resolveDisplayPage(raw, readerMaxWidth());
    if (!segments.value.includes(seg)) return;
    seg.originals[i] = resolved;
    seg.urls[i] = resolved;
  } catch (e) {
    if (!segments.value.includes(seg)) return;
    failedPages.value[key] = e instanceof Error ? e.message : String(e);
  }
}
function retryActivePage(i: number) {
  const seg = activeSegment.value;
  if (seg) void retryPage(seg, i);
}
/** img 本体加载失败（asset 文件损坏/直连被拦等）：增强图先撤下回退原图，
 * 原图也失败则标失败占位。占位图本身不触发。 */
function onImgError(chapterId: string, i: number, ev: Event) {
  const img = ev.target as HTMLImageElement;
  if (!img.src || img.src.startsWith("data:image/gif")) return;
  const key = pageKey(chapterId, i);
  if (enhancedUrls.value[key] && img.src === enhancedUrls.value[key]) {
    delete enhancedUrls.value[key];
    return;
  }
  if (!failedPages.value[key]) {
    failedPages.value[key] = "图片显示失败（文件损坏或被站点拦截）";
  }
}
/** 当前页是否还在解析中（占位图且未失败）：翻页模式显示转圈，不黑屏 */
const activePagePending = computed(() => {
  const url = pageUrls.value[pageIndex.value];
  return !!url && url === PAGE_PLACEHOLDER && !failedPages.value[pageKey(activeChapter.value.id, pageIndex.value)];
});
const activePageFailed = computed(
  () => failedPages.value[pageKey(activeChapter.value.id, pageIndex.value)] ?? "",
);

async function load(chapter: Chapter = props.chapter) {
  const token = ++loadToken;
  loading.value = true;
  error.value = "";
  activeChapter.value = chapter;
  loadedForKey = readerKey(chapter.id);
  const seg = makeSegment(chapter, true);
  segments.value = [seg];
  pageIndex.value = 0;
  splitHalf.value = 0;
  preloaded.clear();
  try {
    seg.raw = await fetchChapterPages(chapter);
    if (token !== loadToken) return;
    const saved = getProgress(props.sourceId, props.mangaId);
    pageIndex.value =
      saved && saved.chapterId === chapter.id
        ? Math.min(saved.pageIndex, Math.max(seg.raw.length - 1, 0))
        : 0;
    // 页列表拿到就先进阅读器，图片后台逐页解析（占位转圈/失败重试）。
    // 以前 await 优先页解析完才关 loading：源站限流时抓图重试最长
    // 数分钟，整话停在黑屏+1/0，用户以为坏了。
    seg.urls = seg.raw.map(() => PAGE_PLACEHOLDER);
    seg.originals = seg.raw.map(() => PAGE_PLACEHOLDER);
    seg.status = "ready";
    loading.value = false;
    void resolveSegment(seg, pageIndex.value, () => token === loadToken);
    queueProgress(pageIndex.value);
    endTriggeredFor = "";
    userScrolled = false;
    await nextTick();
    setupObserver();
    if (mode.value === "scroll" && pageIndex.value > 0) {
      scrollToPage(pageIndex.value);
    } else {
      window.scrollTo(0, 0);
    }
    maybePreloadNext();
    // 预下载后面几话（设置 downloadAhead）：进下载队列，已下载/已排队自动跳过
    if (settings.downloadAhead > 0) {
      const idx = props.chapters.findIndex((c) => c.id === chapter.id);
      if (idx >= 0) {
        enqueueDownloads(props.chapters.slice(idx + 1, idx + 1 + settings.downloadAhead).map((c) => ({
          sourceId: props.sourceId, mangaId: props.mangaId, mangaTitle: props.mangaTitle,
          coverUrl: props.coverUrl, chapter: c, chapterTitle: c.title, auto: true,
        })));
      }
    }
  } catch (e) {
    if (token !== loadToken) return;
    seg.status = "error";
    seg.error = e instanceof Error ? e.message : String(e);
    error.value = seg.error;
    loading.value = false;
  }
}

/* ---------- 跨话瀑布流：预加载下一话接在下方 ---------- */
const waterfallOn = computed(
  () => mode.value === "scroll" && eff.value.crossChapterScroll && eff.value.autoNextChapter,
);
const lastSegment = computed(() => segments.value[segments.value.length - 1]);
/** 最后一段已是全书最后一话时显示话尾提示 */
const showEndFooter = computed(() => {
  const last = lastSegment.value;
  if (mode.value !== "scroll" || !last || last.status !== "ready") return false;
  const idx = props.chapters.findIndex((c) => c.id === last.chapter.id);
  return idx >= 0 && idx >= props.chapters.length - 1;
});
let preloadNextFor = "";
async function preloadNextSegment() {
  if (!waterfallOn.value || loading.value || error.value) return;
  const last = lastSegment.value;
  if (!last || last.status !== "ready") return;
  const lastIdx = props.chapters.findIndex((c) => c.id === last.chapter.id);
  const target = autoNextTargetFrom(lastIdx);
  if (!target) return;
  if (segments.value.some((seg) => seg.chapter.id === target.id)) return;
  if (preloadNextFor === target.id) return;
  preloadNextFor = target.id;
  const seg = makeSegment(target, false);
  segments.value = [...segments.value, seg];
  const token = loadToken;
  try {
    seg.raw = await fetchChapterPages(target);
    if (token !== loadToken || !segments.value.includes(seg)) return;
    seg.urls = seg.raw.map(() => PAGE_PLACEHOLDER);
    seg.originals = seg.raw.map(() => PAGE_PLACEHOLDER);
    seg.status = "ready";
    void resolveSegment(seg, 0, () => token === loadToken);
    await nextTick();
    setupObserver();
  } catch (e) {
    if (token !== loadToken || !segments.value.includes(seg)) return;
    seg.status = "error";
    seg.error = e instanceof Error ? e.message : String(e);
  } finally {
    if (preloadNextFor === target.id) preloadNextFor = "";
  }
}
function retryNextSegment(seg: ReaderSegment) {
  segments.value = segments.value.filter((x) => x !== seg);
  void preloadNextSegment();
}
/** 滚近当前话尾（剩最后几页）就预加载下一话，短话打开即预加载 */
function maybePreloadNext() {
  if (!waterfallOn.value || !pageUrls.value.length) return;
  const remaining = pageUrls.value.length - 1 - pageIndex.value;
  if (remaining <= Math.max(5, eff.value.preloadPages + 2)) {
    void preloadNextSegment();
  }
}
watch(pageIndex, maybePreloadNext);
watch(waterfallOn, (on) => { if (on) maybePreloadNext(); });

function segmentRaw(chapterId: string | undefined, idx: number): PageImage | undefined {
  const seg = segments.value.find((x) => x.chapter.id === chapterId);
  return seg?.raw[idx] ?? rawPages.value[idx];
}
function segmentOriginal(chapterId: string | undefined, idx: number): string {
  const seg = segments.value.find((x) => x.chapter.id === chapterId);
  return seg?.originals[idx] || seg?.urls[idx] || pageUrls.value[idx] || "";
}
function imgLoading(seg: ReaderSegment, i: number): "eager" | "lazy" {
  if (seg.chapter.id === activeChapter.value.id) {
    return i <= pageIndex.value + eff.value.preloadPages ? "eager" : "lazy";
  }
  // 下一段前几页提前解码，滚过去不白屏；上一段已看过保持 lazy
  const activeIdx = segments.value.findIndex((x) => x.chapter.id === activeChapter.value.id);
  const segIdx = segments.value.indexOf(seg);
  return segIdx > activeIdx && i <= Math.max(eff.value.preloadPages, 2) ? "eager" : "lazy";
}
function segElement(chapterId: string): HTMLElement | null {
  if (!scrollRoot.value) return null;
  for (const el of scrollRoot.value.querySelectorAll<HTMLElement>("[data-seg-chapter]")) {
    if (el.dataset.segChapter === chapterId) return el;
  }
  return null;
}
function scrollToPage(idx: number) {
  const segEl = segElement(activeChapter.value.id);
  segEl
    ?.querySelector(`[data-index="${idx}"]`)
    ?.scrollIntoView();
}

/** 激活已预加载的段（目录/上下话按钮跳到已接好的下一话时不重拉） */
function activateSegment(seg: ReaderSegment, page = 0) {
  activeChapter.value = seg.chapter;
  loadedForKey = readerKey(seg.chapter.id);
  pageIndex.value = page;
  splitHalf.value = 0;
  endTriggeredFor = "";
  emit("changeChapter", seg.chapter);
  nextTick(() => {
    setupObserver();
    if (mode.value === "scroll") {
      if (page > 0) scrollToPage(page);
      else segElement(seg.chapter.id)?.scrollIntoView();
    } else {
      window.scrollTo(0, 0);
    }
  });
  if (eff.value.trimBorders) void applyTrim();
  maybePreloadNext();
}
function goToChapter(c: Chapter) {
  if (c.id === activeChapter.value.id) return;
  const seg = segments.value.find((x) => x.chapter.id === c.id && x.status === "ready");
  if (seg) activateSegment(seg);
  else emit("changeChapter", c);
}

/** 修剪离当前段太远的段（只留上一段/当前/下一段），上方修剪补偿滚动位置 */
let suppressObserverUntil = 0;
function pruneSegments() {
  let compensation = 0;
  while (segments.value.findIndex((x) => x.chapter.id === activeChapter.value.id) > 1) {
    const first = segments.value[0];
    const el = segElement(first.chapter.id);
    if (el) compensation += el.offsetHeight + eff.value.pageGap;
    segments.value = segments.value.slice(1);
  }
  const activeIdx = segments.value.findIndex((x) => x.chapter.id === activeChapter.value.id);
  if (activeIdx >= 0 && segments.value.length > activeIdx + 2) {
    segments.value = segments.value.slice(0, activeIdx + 2);
  }
  if (compensation > 0) {
    suppressObserverUntil = Date.now() + 200;
    nextTick(() => window.scrollBy(0, -compensation));
  }
}

function setupObserver() {
  observer?.disconnect();
  if (mode.value !== "scroll" || !scrollRoot.value) return;
  observer = new IntersectionObserver(
    (entries) => {
      if (Date.now() < suppressObserverUntil) return;
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const el = entry.target as HTMLElement;
        const chapterId = el.dataset.chapter;
        const idx = Number(el.dataset.index ?? 0);
        const seg = segments.value.find((x) => x.chapter.id === chapterId);
        if (!seg || seg.status !== "ready") continue;
        if (seg.chapter.id !== activeChapter.value.id) {
          // 滚动跨段：切换当前话，顶栏/进度/目录随之更新，父层同步
          activeChapter.value = seg.chapter;
          loadedForKey = readerKey(seg.chapter.id);
          endTriggeredFor = "";
          emit("changeChapter", seg.chapter);
          pruneSegments();
          if (eff.value.trimBorders) void applyTrim();
        }
        pageIndex.value = idx;
        maybePreloadNext();
      }
    },
    { rootMargin: "-40% 0px -55% 0px" },
  );
  scrollRoot.value
    .querySelectorAll("[data-chapter][data-index]")
    .forEach((el) => observer?.observe(el));
}

/* 失败占位 div 替换 img 后重新挂观察器，进度跟踪不断 */
watch(
  () => Object.keys(failedPages.value).length,
  () => { if (mode.value === "scroll") nextTick(setupObserver); },
);

function setMode(m: Mode) {
  updateReader({ readerMode: m });
  nextTick(() => {
    setupObserver();
    if (m === "scroll") {
      scrollToPage(pageIndex.value);
      maybePreloadNext();
    } else {
      window.scrollTo(0, 0);
    }
  });
}

function toggleMode() {
  setMode(mode.value === "scroll" ? "page" : "scroll");
}

/** 进度滑杆填充比例（主色段） */
const sliderPercent = computed(() =>
  pageUrls.value.length > 1
    ? (pageIndex.value / (pageUrls.value.length - 1)) * 100
    : 100,
);
/** 单页右到左时进度胶囊镜像：总页数在左、当前页在右、填充从右往左长 */
const progressRtl = computed(
  () => mode.value === "page" && eff.value.pageDirection === "rtl",
);

/* ---------- 顶栏收藏 / 底栏图标行 ---------- */
const onShelf = computed(() => isOnShelf(props.sourceId, props.mangaId));
function toggleBookmark() {
  const was = onShelf.value;
  toggleShelf({
    sourceId: props.sourceId,
    mangaId: props.mangaId,
    title: props.mangaTitle,
    coverUrl: props.coverUrl,
  });
  showToast(was ? "已移出书架" : "已加入书架");
}
/** 源站原网页链接：优先漫画页，其次源主页；源没提供则为空 */
const sourceWebUrl = computed<string | undefined>(() => {
  try {
    const src = getSource(props.sourceId);
    const url = src.mangaWebUrl?.(props.mangaId) ?? src.webUrl;
    return url && /^https?:\/\//.test(url) ? url : undefined;
  } catch {
    return undefined;
  }
});
async function openSourceWeb() {
  const url = sourceWebUrl.value;
  if (!url) {
    showToast("该源未提供原网页链接");
    return;
  }
  if (!isTauri) {
    window.open(url, "_blank", "noopener");
    return;
  }
  // Tauri WebView 内直接跳转会丢掉阅读状态且无 opener 插件：复制链接，
  // 用户粘贴到浏览器打开。攒更新打包时可评估加 opener 插件真打开。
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
function toggleTrim() {
  updateReader({ trimBorders: !eff.value.trimBorders });
  showToast(eff.value.trimBorders ? "裁剪边缘已开" : "裁剪边缘已关");
}
function toggleModeWithToast() {
  toggleMode();
  showToast(mode.value === "scroll" ? "上下滚动（条漫）" : "左右翻页（单页）");
}


/* ---------- 已读章节记录（跳过已读用） ---------- */
const READ_KEY = "manga-reader:read-chapters";
function readSet(): Set<string> {
  try {
    const all = JSON.parse(localStorage.getItem(READ_KEY) ?? "{}") as Record<string, string[]>;
    return new Set(all[`${props.sourceId}:${props.mangaId}`] ?? []);
  } catch { return new Set(); }
}
function markChapterRead(id: string) {
  try {
    const all = JSON.parse(localStorage.getItem(READ_KEY) ?? "{}") as Record<string, string[]>;
    const key = `${props.sourceId}:${props.mangaId}`;
    const list = all[key] ?? [];
    if (!list.includes(id)) {
      all[key] = [...list, id].slice(-2000);
      localStorage.setItem(READ_KEY, JSON.stringify(all));
    }
  } catch { /* 存储不可用时静默 */ }
}
let markedReadFor = "";
watch([pageIndex, pageUrls, () => activeChapter.value.id], ([idx]) => {
  if (
    pageUrls.value.length &&
    idx >= pageUrls.value.length - 1 &&
    markedReadFor !== activeChapter.value.id
  ) {
    markedReadFor = activeChapter.value.id;
    markChapterRead(activeChapter.value.id);
    recordChapterFinished(statsRef(), activeChapter.value.id);
    // 读完删除下载（设置开启时）：删记录，图片缓存随后可被上限淘汰
    if (settings.deleteDownloadAfterRead &&
        isDownloaded(props.sourceId, props.mangaId, activeChapter.value.id)) {
      removeDownload(downloadKey(props.sourceId, props.mangaId, activeChapter.value.id));
    }
  }
});
/** 自动下一话的目标：开启跳过已读时找后面第一话未读完的 */
function autoNextTargetFrom(fromIdx: number): Chapter | undefined {
  if (fromIdx < 0) return undefined;
  if (!eff.value.skipReadChapters) return props.chapters[fromIdx + 1];
  const read = readSet();
  for (let i = fromIdx + 1; i < props.chapters.length; i++) {
    if (!read.has(props.chapters[i].id)) return props.chapters[i];
  }
  return undefined;
}
function autoNextTarget(): Chapter | undefined {
  return autoNextTargetFrom(chapterIdx.value);
}
let endTriggeredFor = "";
let userScrolled = false;
function reachChapterEnd() {
  if (!eff.value.autoNextChapter || endTriggeredFor === activeChapter.value.id) return;
  // 瀑布流开启时下一话已接在下方（或正在加载/失败待重试），滚过去即可，不跳话
  if (waterfallOn.value) {
    void preloadNextSegment();
    return;
  }
  const target = autoNextTarget();
  if (!target) return;
  endTriggeredFor = activeChapter.value.id;
  goToChapter(target);
}

/* ---------- 图片裁边（前端 canvas，失败回退原图） ---------- */
const trimCache = new Map<string, string | null>();
let trimToken = 0;
async function cropWhiteBorders(url: string): Promise<string | null> {
  if (trimCache.has(url)) return trimCache.get(url) ?? null;
  const result = await new Promise<string | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    const timer = window.setTimeout(() => resolve(null), 10000);
    img.onload = () => {
      window.clearTimeout(timer);
      try {
        const W = img.naturalWidth, H = img.naturalHeight;
        if (!W || !H) return resolve(null);
        const aw = Math.min(240, W);
        const ah = Math.max(1, Math.round((H * aw) / W));
        const ac = document.createElement("canvas");
        ac.width = aw; ac.height = ah;
        const actx = ac.getContext("2d", { willReadFrequently: true });
        if (!actx) return resolve(null);
        actx.drawImage(img, 0, 0, aw, ah);
        const data = actx.getImageData(0, 0, aw, ah).data; // 跨域污染时抛错 -> 回退
        let minX = aw, minY = ah, maxX = -1, maxY = -1;
        for (let y = 0; y < ah; y++) {
          for (let x = 0; x < aw; x++) {
            const i = (y * aw + x) * 4;
            const nearWhite = data[i] > 242 && data[i + 1] > 242 && data[i + 2] > 242;
            if (data[i + 3] > 10 && !nearWhite) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        if (maxX < 0) return resolve(null);
        // 白边占比太小就不裁，避免白白重编码降质
        if ((maxX - minX + 1) / aw > 0.98 && (maxY - minY + 1) / ah > 0.98) {
          return resolve(null);
        }
        const sx = Math.max(0, Math.floor((minX / aw) * W) - 2);
        const sy = Math.max(0, Math.floor((minY / ah) * H) - 2);
        const sw = Math.min(W - sx, Math.ceil(((maxX - minX + 1) / aw) * W) + 4);
        const sh = Math.min(H - sy, Math.ceil(((maxY - minY + 1) / ah) * H) + 4);
        const scale = Math.min(1, 1600 / sw);
        const c = document.createElement("canvas");
        c.width = Math.round(sw * scale);
        c.height = Math.round(sh * scale);
        const ctx = c.getContext("2d");
        if (!ctx) return resolve(null);
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
        resolve(c.toDataURL("image/jpeg", 0.92));
      } catch { resolve(null); }
    };
    img.onerror = () => { window.clearTimeout(timer); resolve(null); };
    img.src = url;
  });
  // 裁边结果是整页 data URL，缓存不设上限会把内存吃光；只留最近 40 页
  if (trimCache.size >= 40) {
    const oldest = trimCache.keys().next().value;
    if (oldest !== undefined) trimCache.delete(oldest);
  }
  trimCache.set(url, result);
  return result;
}
async function applyTrim() {
  const token = ++trimToken;
  const urls = [...originalUrls.value];
  for (let i = 0; i < urls.length; i++) {
    if (token !== trimToken || !eff.value.trimBorders) return;
    if (!urls[i] || urls[i] === PAGE_PLACEHOLDER) continue;
    const cropped = await cropWhiteBorders(urls[i]);
    if (cropped && token === trimToken && eff.value.trimBorders) {
      // 原地替换单页，避免整数组换新触发全部图片重渲染/预加载重跑
      pageUrls.value[i] = cropped;
    }
    // 让出一帧，canvas 裁边不连续占住主线程拖滚动
    await new Promise((r) => window.setTimeout(r, 0));
  }
}
watch(() => eff.value.trimBorders, (on) => {
  trimToken++;
  if (on) void applyTrim();
  else pageUrls.value = [...originalUrls.value];
});

/* ---------- 左右滑动翻页（单页模式，跟手） ----------
   拖动位移直写 DOM transform + rAF 节流，不走响应式，避免每帧整页重渲染；
   工具栏毛玻璃在拖动期间临时关闭（.reader-swiping），免得压在移动大图上每帧重模糊。 */
const pageContentEl = ref<HTMLElement | null>(null);
const swipeDragging = ref(false);
let swipe: { x: number; y: number; t: number; dx: number; base: number; w: number; active: boolean; raf: number } | null = null;
function swipeApply(dx: number) {
  const el = pageContentEl.value;
  if (el) el.style.transform = dx ? `translate3d(${dx}px,0,0)` : "";
}
function swipeReset(animate: boolean) {
  const el = pageContentEl.value;
  if (!el) return;
  if (animate) {
    el.style.transition = "transform 0.18s cubic-bezier(0.22,1,0.36,1)";
    swipeApply(0);
    window.setTimeout(() => { el.style.transition = ""; }, 190);
  } else {
    el.style.transition = "";
    swipeApply(0);
  }
}
let swipeSettling = false;
function onSwipeDown(e: PointerEvent) {
  if (swipeSettling) return;
  if (mode.value !== "page" || zoomScale.value > 1 || showSettings.value || showToc.value) return;
  swipe = { x: e.clientX, y: e.clientY, t: performance.now(), dx: 0, base: 0, w: window.innerWidth, active: false, raf: 0 };
}
function onSwipeMove(e: PointerEvent) {
  if (!swipe) return;
  // 合并事件取最新点：高刷屏 pointermove 可达 120Hz+，
  // 逐个处理只会让位移落后手指一截
  const coalesced = e.getCoalescedEvents?.();
  const last = coalesced?.length ? coalesced[coalesced.length - 1] : e;
  const rawDx = last.clientX - swipe.x;
  if (!swipe.active) {
    const dy = last.clientY - swipe.y;
    if (Math.abs(rawDx) < 8 || Math.abs(rawDx) < Math.abs(dy) * 1.4) return;
    swipe.active = true;
    // 激活阈值那几 px 不计入位移：否则页面先不动、激活瞬间跳 8px，像卡了一下
    swipe.base = rawDx;
    swipeDragging.value = true;
    window.clearTimeout(longPressTimer);
    const el = pageContentEl.value;
    if (el) el.style.transition = "none";
  }
  // 首/末页方向加阻尼，拖不动的感觉而不是硬拽
  const rtl = eff.value.pageDirection === "rtl";
  const towardNext = rtl ? rawDx > 0 : rawDx < 0;
  const atEdge = towardNext
    ? pageIndex.value >= pageUrls.value.length - 1 && !splitActive.value
    : pageIndex.value <= 0 && !splitActive.value;
  const dx = rawDx - swipe.base;
  swipe.dx = atEdge ? dx * 0.35 : dx;
  if (!swipe.raf) {
    swipe.raf = requestAnimationFrame(() => {
      if (swipe) { swipe.raf = 0; swipeApply(swipe.dx); }
    });
  }
}
function onSwipeUp() {
  if (!swipe) return;
  const { dx, active, t, w: swipeW } = swipe;
  if (swipe.raf) cancelAnimationFrame(swipe.raf);
  swipe = null;
  if (!active) return;
  swipeDragging.value = false;
  suppressClickUntil = Date.now() + 350;
  const dt = Math.max(performance.now() - t, 1);
  const velocity = Math.abs(dx) / dt; // px/ms
  const rtl = eff.value.pageDirection === "rtl";
  const delta = (rtl ? dx > 0 : dx < 0) ? 1 : -1;
  if (Math.abs(dx) > swipeW * 0.16 || (Math.abs(dx) > 40 && velocity > 0.4)) {
    const el = pageContentEl.value;
    const canSlide = plainTrack.value && el &&
      pageIndex.value + delta >= 0 && pageIndex.value + delta < pageUrls.value.length;
    if (canSlide) {
      // 先把轨道滑满一屏再切页码：邻页已在 DOM 里绘制好，
      // 切页只是节点复用+transform 归零，无重挂载、无黑底跳切
      swipeSettling = true;
      el.style.transition = "transform 0.18s cubic-bezier(0.22,1,0.36,1)";
      swipeApply((dx > 0 ? 1 : -1) * swipeW);
      window.setTimeout(() => {
        turnPage(delta);
        swipeReset(false);
        swipeSettling = false;
      }, 185);
    } else {
      swipeReset(false);
      turnPage(delta);
    }
  } else {
    swipeReset(true);
  }
}

/* ---------- 长按保存 / 复制链接 ---------- */
let longPressTimer: number | undefined;
let pressStart: { x: number; y: number } | null = null;
let suppressClickUntil = 0;
function onPointerDown(e: PointerEvent) {
  pauseAutoScroll();
  onSwipeDown(e);
  pressStart = { x: e.clientX, y: e.clientY };
  if (zoomScale.value > 1) {
    panStart = { x: e.clientX, y: e.clientY, tx: zoomX.value, ty: zoomY.value, cx: zoomX.value, cy: zoomY.value, moved: false, raf: 0 };
  }
  if (!eff.value.longPressSave || showSettings.value || showToc.value) return;
  const img = (e.target as HTMLElement).closest("img");
  if (!img) return;
  const idx = Number(img.dataset.index ?? pageIndex.value);
  const chapterId = img.dataset.chapter;
  window.clearTimeout(longPressTimer);
  longPressTimer = window.setTimeout(() => {
    longPressIndex.value = idx;
    longPressChapterId.value = chapterId;
    suppressClickUntil = Date.now() + 600;
    navigator.vibrate?.(30);
  }, 600);
}
function onPointerMove(e: PointerEvent) {
  onSwipeMove(e);
  if (longPressTimer !== undefined && pressStart &&
      (e.clientX - pressStart.x) ** 2 + (e.clientY - pressStart.y) ** 2 > 144) {
    window.clearTimeout(longPressTimer);
    longPressTimer = undefined;
  }
  if (panStart && zoomScale.value > 1) {
    // 合并事件+rAF+直写 DOM transform：走响应式每帧整页重渲染是拖动发涩主因
    const coalesced = e.getCoalescedEvents?.();
    const last = coalesced?.length ? coalesced[coalesced.length - 1] : e;
    const dx = last.clientX - panStart.x;
    const dy = last.clientY - panStart.y;
    if (Math.hypot(dx, dy) > 5) panStart.moved = true;
    const [cx, cy] = clampPan(panStart.tx + dx, panStart.ty + dy);
    panStart.cx = cx; panStart.cy = cy;
    if (!panStart.raf) {
      panStart.raf = requestAnimationFrame(() => {
        if (!panStart) return;
        panStart.raf = 0;
        const el = zoomWrapEl.value;
        if (el) el.style.transform = `translate3d(${panStart.cx}px, ${panStart.cy}px, 0) scale(${zoomScale.value})`;
      });
    }
  }
}
let panStart: { x: number; y: number; tx: number; ty: number; cx: number; cy: number; moved: boolean; raf: number } | null = null;
function onPointerUp() {
  onSwipeUp();
  window.clearTimeout(longPressTimer);
  pressStart = null;
  if (panStart) {
    if (panStart.raf) cancelAnimationFrame(panStart.raf);
    // 松手才把位移提交回响应式（与 DOM 直写值一致，无跳变）
    zoomX.value = panStart.cx; zoomY.value = panStart.cy;
    if (panStart.moved) suppressClickUntil = Date.now() + 400;
  }
  panStart = null;
}
async function saveLongPressed() {
  const idx = longPressIndex.value;
  if (idx === null || savingImage.value) return;
  const raw = segmentRaw(longPressChapterId.value, idx);
  if (!raw) return;
  savingImage.value = true;
  try {
    const segChapter = segments.value.find((x) => x.chapter.id === longPressChapterId.value)?.chapter;
    const name = `${props.mangaTitle}-${chapterLabel(segChapter ?? activeChapter.value)}-p${idx + 1}`;
    // 解扰/解密页保存处理后的图：纯条带数走 Rust 同算法，
    // modifyImage 脚本或 onResponse 加密图前端变换成 Blob 落盘
    // （Rust 直接抓只会拿到密文/乱序原图）
    const path = needsImageModify(raw)
      && (raw.onResponse || !(raw.descrambleNum && raw.descrambleNum > 1))
      ? await saveImageBlob(await pageImageBlob(raw), name)
      : await saveImageFile(raw.url, raw.headers ?? {}, name, raw.descrambleNum);
    showToast(`已保存：${path}`);
    longPressIndex.value = null;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    savingImage.value = false;
  }
}
async function copyLongPressedLink() {
  const idx = longPressIndex.value;
  const raw = idx === null ? undefined : segmentRaw(longPressChapterId.value, idx);
  if (!raw) return;
  try {
    await navigator.clipboard.writeText(raw.url);
    showToast("图片链接已复制");
  } catch {
    const ta = document.createElement("textarea");
    ta.value = raw.url;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    showToast("图片链接已复制");
  }
  longPressIndex.value = null;
}

/* ---------- 分享当前页 ---------- */
const sharing = ref(false);
async function doSharePage(raw: PageImage, idx: number, chapter: Chapter) {
  if (sharing.value) return;
  sharing.value = true;
  try {
    const name = `${props.mangaTitle}-${chapterLabel(chapter)}-p${idx + 1}`;
    const text = `《${props.mangaTitle}》${chapterLabel(chapter)} 第 ${idx + 1} 页`;
    // 解扰/解密页分享处理后的图，不分享乱序/密文原图与原链接
    const result = needsImageModify(raw)
      ? await shareImageBlob(await pageImageBlob(raw), name, text)
      : await shareImageFile(raw.url, raw.headers ?? {}, name, text);
    if (result === "shared-link") showToast("此环境不支持分享图片，已分享图片链接");
    else if (result === "saved") showToast("此环境不支持系统分享，图片已保存到本地，可从下载目录分享");
    // shared / cancelled 不打扰
    return result;
  } catch (e) {
    showToast(e instanceof Error ? `分享失败：${e.message}` : "分享失败，可改用保存图片");
    return undefined;
  } finally {
    sharing.value = false;
  }
}
function shareCurrentPage() {
  const raw = rawPages.value[pageIndex.value];
  if (!raw) { showToast("这一页还没加载出来"); return; }
  void doSharePage(raw, pageIndex.value, activeChapter.value);
}
async function shareLongPressed() {
  const idx = longPressIndex.value;
  const raw = idx === null ? undefined : segmentRaw(longPressChapterId.value, idx);
  if (!raw || idx === null) return;
  const segChapter = segments.value.find((x) => x.chapter.id === longPressChapterId.value)?.chapter;
  const result = await doSharePage(raw, idx, segChapter ?? activeChapter.value);
  if (result && result !== "cancelled") longPressIndex.value = null;
}

/* ---------- AI 翻译（整页 / 框选） ----------
 * 覆盖层独立显示当前页原图，译文块按气泡位置盖回去；不改动原阅读布局，
 * 条漫/翻页/双页下都能用。译文按页缓存（aiTranslate.ts），
 * 关掉覆盖层时请求继续跑完并落缓存，翻回来直接看。 */
interface AiSnapshot {
  chapterId: string;
  chapterTitle: string;
  page: number;
  raw: PageImage;
  imgSrc: string;
  cacheKey: string;
}
const aiOpen = ref(false);
const aiLoading = ref(false);
const aiError = ref("");
const aiBlocks = ref<AiBlock[]>([]);
const aiPositioned = ref(true);
const aiFromCache = ref(false);
const aiShowOriginal = ref(false);
const aiSelected = ref<number | null>(null);
const aiCropMode = ref(false);
const aiCropRect = ref<{ x: number; y: number; w: number; h: number } | null>(null);
const aiSnap = ref<AiSnapshot | null>(null);
let aiInFlightKey = "";
let unregisterAi: (() => void) | undefined;
watch(aiOpen, (open) => {
  unregisterAi?.();
  unregisterAi = open
    ? registerBackHandler(() => {
        if (aiCropMode.value) { aiCropMode.value = false; aiCropRect.value = null; }
        else aiOpen.value = false;
        return true;
      })
    : undefined;
});
/** 当前页是否已有译文缓存（底栏按钮高亮用，读响应式缓存自动刷新） */
const aiCachedCurrent = computed(() => {
  const raw = rawPages.value[pageIndex.value];
  if (!raw) return false;
  return !!getAiTranslation(
    aiTranslationKey(props.sourceId, props.mangaId, activeChapter.value.id, pageIndex.value, raw.url),
  );
});
const aiWrapStyle = computed<Record<string, string>>(() => {
  const snap = aiSnap.value;
  const d = snap ? imageDims.value[`${snap.chapterId}:${snap.page}`] : undefined;
  const aspect = d ? d.w / d.h : 0.72;
  return {
    aspectRatio: `${aspect}`,
    "--ai-aspect": `${aspect}`,
  };
});
function aiBlockStyle(b: AiBlock): Record<string, string> {
  return {
    left: `${b.x * 100}%`,
    top: `${b.y * 100}%`,
    width: `${b.w * 100}%`,
    minHeight: `${b.h * 100}%`,
  };
}
function openAiTranslateFor(chapterId: string, page: number, raw: PageImage, chapter: Chapter) {
  if (!aiConfigured()) {
    showToast("还没配置 AI 翻译：去设置→服务与存储→AI 翻译，填接口地址、Key 和视觉模型");
    return;
  }
  const imgSrc =
    segmentOriginal(chapterId, page) !== PAGE_PLACEHOLDER
      ? segmentOriginal(chapterId, page)
      : raw.url;
  aiSnap.value = {
    chapterId,
    chapterTitle: chapterLabel(chapter),
    page,
    raw,
    imgSrc,
    cacheKey: aiTranslationKey(props.sourceId, props.mangaId, chapterId, page, raw.url),
  };
  aiOpen.value = true;
  aiShowOriginal.value = false;
  aiSelected.value = null;
  aiCropMode.value = false;
  aiCropRect.value = null;
  aiError.value = "";
  const cached = getAiTranslation(aiSnap.value.cacheKey);
  if (cached) {
    aiBlocks.value = cached.blocks;
    aiPositioned.value = cached.positioned;
    aiFromCache.value = true;
    aiLoading.value = aiInFlightKey === aiSnap.value.cacheKey;
    return;
  }
  aiBlocks.value = [];
  aiFromCache.value = false;
  void runAiTranslate(false);
}
function openAiTranslate() {
  const raw = rawPages.value[pageIndex.value];
  if (!raw) { showToast("这一页还没加载出来"); return; }
  openAiTranslateFor(activeChapter.value.id, pageIndex.value, raw, activeChapter.value);
}
function openAiTranslateLongPressed() {
  const idx = longPressIndex.value;
  const raw = idx === null ? undefined : segmentRaw(longPressChapterId.value, idx);
  if (!raw || idx === null) return;
  const segChapter =
    segments.value.find((x) => x.chapter.id === longPressChapterId.value)?.chapter ??
    activeChapter.value;
  longPressIndex.value = null;
  openAiTranslateFor(segChapter.id, idx, raw, segChapter);
}
async function runAiTranslate(force: boolean) {
  const snap = aiSnap.value;
  if (!snap || aiInFlightKey === snap.cacheKey) return;
  if (!force && getAiTranslation(snap.cacheKey)) return;
  aiInFlightKey = snap.cacheKey;
  aiLoading.value = true;
  aiError.value = "";
  try {
    const dataUrl = await pageImageDataUrl(snap.raw);
    const jpeg = await prepareAiImage(dataUrl);
    const result = await translateAiImage(jpeg, false);
    setAiTranslation(snap.cacheKey, {
      blocks: result.blocks,
      model: aiConfig.model.trim(),
      targetLang: aiConfig.targetLang,
      updatedAt: Date.now(),
      positioned: result.positioned,
    });
    if (aiSnap.value?.cacheKey === snap.cacheKey) {
      aiBlocks.value = result.blocks;
      aiPositioned.value = result.positioned;
      aiFromCache.value = false;
      aiSelected.value = null;
      if (!result.blocks.length) showToast("这页没识别到文字");
      else if (!result.positioned) showToast("模型没返回气泡位置，译文整段放在页底");
    }
  } catch (e) {
    if (aiSnap.value?.cacheKey === snap.cacheKey && aiOpen.value) {
      aiError.value = e instanceof Error ? e.message : String(e);
    } else {
      showToast(`AI 翻译失败：${e instanceof Error ? e.message : String(e)}`);
    }
  } finally {
    if (aiInFlightKey === snap.cacheKey) aiInFlightKey = "";
    if (aiSnap.value?.cacheKey === snap.cacheKey) aiLoading.value = false;
  }
}
/* 框选：覆盖层图上拖出矩形，松手裁剪翻译，坐标映射回整页并入缓存 */
let aiCropStart: { x: number; y: number } | null = null;
function cancelAiCrop() {
  aiCropStart = null;
  aiCropRect.value = null;
  aiCropMode.value = false;
}
function aiWrapFraction(e: PointerEvent): { x: number; y: number } | null {
  const wrap = (e.currentTarget as HTMLElement).closest(".reader-ai-wrap") as HTMLElement | null;
  if (!wrap) return null;
  const r = wrap.getBoundingClientRect();
  return {
    x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
    y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
  };
}
function onAiPointerDown(e: PointerEvent) {
  if (!aiCropMode.value || aiLoading.value) return;
  const p = aiWrapFraction(e);
  if (!p) return;
  aiCropStart = p;
  aiCropRect.value = { x: p.x, y: p.y, w: 0, h: 0 };
  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
}
function onAiPointerMove(e: PointerEvent) {
  if (!aiCropMode.value || !aiCropStart) return;
  const p = aiWrapFraction(e);
  if (!p) return;
  aiCropRect.value = {
    x: Math.min(aiCropStart.x, p.x),
    y: Math.min(aiCropStart.y, p.y),
    w: Math.abs(p.x - aiCropStart.x),
    h: Math.abs(p.y - aiCropStart.y),
  };
}
async function onAiPointerUp() {
  if (!aiCropMode.value || !aiCropStart) return;
  aiCropStart = null;
  const rect = aiCropRect.value;
  const snap = aiSnap.value;
  aiCropMode.value = false;
  if (!rect || !snap || rect.w < 0.04 || rect.h < 0.03) {
    aiCropRect.value = null;
    if (rect) showToast("框选太小了，拖大一点再试");
    return;
  }
  aiLoading.value = true;
  aiError.value = "";
  try {
    const dataUrl = await pageImageDataUrl(snap.raw);
    const jpeg = await prepareAiImage(dataUrl, rect);
    const result = await translateAiImage(jpeg, true);
    const mapped = result.blocks.map((b) => ({
      ...b,
      x: rect.x + b.x * rect.w,
      y: rect.y + b.y * rect.h,
      w: b.w * rect.w,
      h: b.h * rect.h,
    }));
    const entry = mergeAiTranslation(snap.cacheKey, mapped, result.positioned);
    if (aiSnap.value?.cacheKey === snap.cacheKey) {
      aiBlocks.value = entry.blocks;
      aiPositioned.value = entry.positioned;
      aiFromCache.value = false;
      aiShowOriginal.value = false;
      showToast(mapped.length ? `框选译出 ${mapped.length} 块，已并入本页译文` : "框选区域没识别到文字");
    }
  } catch (e) {
    if (aiSnap.value?.cacheKey === snap.cacheKey && aiOpen.value) {
      aiError.value = e instanceof Error ? e.message : String(e);
    } else {
      showToast(`框选翻译失败：${e instanceof Error ? e.message : String(e)}`);
    }
  } finally {
    aiCropRect.value = null;
    if (aiSnap.value?.cacheKey === snap.cacheKey) aiLoading.value = false;
  }
}

/* ---------- 自动滚动（条漫） ---------- */
let pauseUntil = 0;
function pauseAutoScroll() { pauseUntil = Date.now() + 2500; }
let autoScrollTimer: number | undefined;
function syncAutoScrollTimer() {
  const need = eff.value.autoScroll && mode.value === "scroll";
  if (need && autoScrollTimer === undefined) {
    autoScrollTimer = window.setInterval(autoScrollTick, 50);
  } else if (!need && autoScrollTimer !== undefined) {
    window.clearInterval(autoScrollTimer);
    autoScrollTimer = undefined;
  }
}
watch([() => eff.value.autoScroll, mode], syncAutoScrollTimer);
function autoScrollTick() {
  if (!eff.value.autoScroll || mode.value !== "scroll" || loading.value || aiOpen.value ||
      showSettings.value || showToc.value || longPressIndex.value !== null || Date.now() < pauseUntil) return;
  const doc = document.documentElement;
  const atBottom = window.scrollY + window.innerHeight >= doc.scrollHeight - 4;
  if (atBottom) { reachChapterEnd(); return; }
  userScrolled = true;
  window.scrollBy(0, (eff.value.autoScrollSpeed * 50) / 1000);
}
let bottomTimer: number | undefined;
function onWindowScroll() {
  if (mode.value !== "scroll" || !userScrolled || loading.value) return;
  const doc = document.documentElement;
  const atBottom = window.scrollY + window.innerHeight >= doc.scrollHeight - 4;
  window.clearTimeout(bottomTimer);
  if (atBottom && pageIndex.value >= pageUrls.value.length - 1) {
    bottomTimer = window.setTimeout(reachChapterEnd, 900);
  }
}

/* ---------- 全屏沉浸 ---------- */
let barHideTimer: number | undefined;
function scheduleBarAutoHide() {
  window.clearTimeout(barHideTimer);
  if (eff.value.immersiveMode && barsVisible.value && !showSettings.value && !showToc.value &&
      longPressIndex.value === null) {
    barHideTimer = window.setTimeout(() => (barsVisible.value = false), 3000);
  }
}
watch([barsVisible, showSettings, showToc, longPressIndex], scheduleBarAutoHide);
/* 沉浸式真做（原生藏状态栏+导航栏，边缘滑动临时唤出）；
   菜单/设置/目录打开时系统栏出现，关菜单再藏。Web 环境退回浏览器全屏。 */
function syncImmersive() {
  const hide = eff.value.immersiveMode && !barsVisible.value && !showSettings.value && !showToc.value;
  if (immersiveSupported) { void setReaderImmersive(hide, hide); return; }
  if (hide) document.documentElement.requestFullscreen?.().catch(() => {});
  else if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
}
watch([barsVisible, showSettings, showToc], syncImmersive);
watch(() => eff.value.immersiveMode, (on) => {
  barsVisible.value = !on;
  syncImmersive();
});
watch(showSettings, (open) => {
  if (!open && eff.value.immersiveMode) barsVisible.value = false;
});

function turnPage(delta: number) {
  turnDirection.value = delta >= 0 ? 1 : -1;
  // 拆分双页：宽图先翻另一半，再翻到下一页
  if (splitActive.value) {
    if (delta > 0 && splitHalf.value === 0) { splitHalf.value = 1; window.scrollTo(0, 0); return; }
    if (delta < 0 && splitHalf.value === 1) { splitHalf.value = 0; window.scrollTo(0, 0); return; }
  }
  // 双页并排时一次翻两页
  const step = effectiveDouble.value ? delta * 2 : delta;
  const next = pageIndex.value + step;
  if (next < 0) {
    if (prevChapter.value) goToChapter(prevChapter.value);
    return;
  }
  if (next >= pageUrls.value.length) {
    if (effectiveDouble.value && pageIndex.value + 1 < pageUrls.value.length) {
      pageIndex.value = pageUrls.value.length - 1;
      splitHalf.value = 0;
      window.scrollTo(0, 0);
      return;
    }
    reachChapterEnd();
    return;
  }
  pageIndex.value = next;
  // 向后翻到宽图时直接看后一半
  splitHalf.value = delta < 0 && eff.value.splitWidePages && isWide(next) ? 1 : 0;
  window.scrollTo(0, 0);
  // 三页轨道不重挂载，CSS animation 不会重触发；点按翻页用 WAAPI 补位移动画
  // （滑动翻页已滑满一屏，swipeSettling 时跳过）
  if (plainTrack.value && eff.value.pageTurnAnimation && !swipeSettling) {
    const el = pageContentEl.value;
    if (el) {
      const sign = (eff.value.pageDirection === "rtl" ? -1 : 1) * (delta >= 0 ? 1 : -1);
      el.animate(
        [
          { transform: `translate3d(${sign * 26}px, 0, 0)`, opacity: 0.55 },
          { transform: "translate3d(0, 0, 0)", opacity: 1 },
        ],
        { duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    }
  }
}

/**
 * 翻页模式：左/右三分之一翻页（方向按设置，点击反转时互换），
 * 中间切换工具栏；双击缩放开启时单击延迟判定，双击放大/还原。
 */
let pendingTapTimer: number | undefined;
let lastTapAt = 0;
function toggleZoom(e: MouseEvent) {
  if (zoomScale.value > 1) { resetZoom(true); return; }
  // 缩放中心=点击点（按 wrap 实际矩形换算 px，图片留黑边时也准）
  const rect = zoomWrapEl.value?.getBoundingClientRect();
  zoomOrigin.value = rect
    ? `${e.clientX - rect.left}px ${e.clientY - rect.top}px`
    : `${(e.clientX / window.innerWidth) * 100}% ${(e.clientY / window.innerHeight) * 100}%`;
  animateZoomTo(2.5, 0, 0);
}
/**
 * 点按区域判定（单页式）。坐标先按阅读方向镜像（右到左时左右互换），
 * 再按反转设置翻转，最后按布局判定：返回 1 下一页 / -1 上一页 / 0 工具栏。
 * 布局在「左到右」坐标系下定义：左侧 = 上一页，右侧 = 下一页。
 */
function tapAction(e: MouseEvent): number {
  let x = e.clientX / window.innerWidth;
  let y = e.clientY / window.innerHeight;
  if (eff.value.pageDirection === "rtl") x = 1 - x;
  if (eff.value.invertTapAxis === "horizontal" || eff.value.invertTapAxis === "both") x = 1 - x;
  if (eff.value.invertTapAxis === "vertical" || eff.value.invertTapAxis === "both") y = 1 - y;
  switch (eff.value.tapZoneLayout) {
    case "off":
      return 0;
    case "l":
      // L 形：右侧 + 底部条 = 下一页，左上 = 上一页
      if (x > 0.67 || y > 0.8) return 1;
      if (x < 0.33 && y < 0.65) return -1;
      return 0;
    case "kindle":
      // Kindle：顶部唤出工具栏，左边缘上一页，其余大面积下一页
      if (y < 0.12) return 0;
      if (x < 0.18) return -1;
      if (x > 0.35) return 1;
      return 0;
    case "sides":
      if (x < 0.18) return -1;
      if (x > 0.82) return 1;
      return 0;
    case "leftright":
      if (x < 0.46) return -1;
      if (x > 0.54) return 1;
      return 0;
    default:
      if (x < 0.33) return -1;
      if (x > 0.67) return 1;
      return 0;
  }
}
function doTap(e: MouseEvent) {
  if (zoomScale.value > 1) return;
  if (mode.value === "page" && eff.value.tapZoneLayout !== "off") {
    const action = tapAction(e);
    if (action !== 0) return turnPage(action);
  }
  barsVisible.value = !barsVisible.value;
}
function handleReaderTap(e: MouseEvent) {
  if (showSettings.value || showToc.value || longPressIndex.value !== null) return;
  if (Date.now() < suppressClickUntil) return;
  if (mode.value === "page" && eff.value.doubleTapZoom && !eff.value.disableZoom) {
    // 翻页区点按立即翻页，不等双击判定（旧实现每下都延迟 280ms，是翻页发卡的主因）；
    // 只有中间区（工具栏/缩放）才等双击。连点侧边就是连翻，符合预期。
    if (zoomScale.value > 1) {
      // 已放大：任意位置双击复位，单击不翻页不切栏
      const now = Date.now();
      if (now - lastTapAt < 300) { lastTapAt = 0; toggleZoom(e); }
      else lastTapAt = now;
      return;
    }
    if (eff.value.tapZoneLayout !== "off" && tapAction(e) !== 0) {
      window.clearTimeout(pendingTapTimer);
      lastTapAt = 0;
      doTap(e);
      return;
    }
    const now = Date.now();
    if (now - lastTapAt < 300) {
      window.clearTimeout(pendingTapTimer);
      lastTapAt = 0;
      toggleZoom(e);
      return;
    }
    lastTapAt = now;
    window.clearTimeout(pendingTapTimer);
    pendingTapTimer = window.setTimeout(() => doTap(e), 260);
    return;
  }
  doTap(e);
}

function seekTo(value: number) {
  if (!pageUrls.value.length) return;
  const idx = Math.min(Math.max(value - 1, 0), pageUrls.value.length - 1);
  pageIndex.value = idx;
  splitHalf.value = 0;
  if (mode.value === "scroll") scrollToPage(idx);
}

function onKeydown(e: KeyboardEvent) {
  if (aiOpen.value) {
    if (e.key === "Escape") {
      if (aiCropMode.value) { aiCropMode.value = false; aiCropRect.value = null; }
      else aiOpen.value = false;
    }
    return;
  }
  const rtl = eff.value.pageDirection === "rtl";
  // 音量键翻页：前端能捕获到才生效（部分安卓 WebView 会先被系统拦截）
  if (eff.value.volumeKeyTurn &&
      ["AudioVolumeDown", "VolumeDown", "AudioVolumeUp", "VolumeUp"].includes(e.key)) {
    e.preventDefault();
    const delta = e.key.endsWith("Down") ? 1 : -1;
    if (mode.value === "page") turnPage(delta);
    else window.scrollBy({ top: delta * window.innerHeight * 0.85, behavior: "smooth" });
    return;
  }
  // 桌面快捷键全套（输入框聚焦时不拦截，Esc 由 App 层级返回处理）
  const target = e.target as HTMLElement | null;
  if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" || target.isContentEditable)) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return; // 全局组合键归 App
  const key = e.key;
  const lower = key.toLowerCase();
  if (key === "Home") { e.preventDefault(); seekTo(1); return; }
  if (key === "End") { e.preventDefault(); seekTo(pageUrls.value.length); return; }
  if (key === "[") { if (prevChapter.value) goToChapter(prevChapter.value); return; }
  if (key === "]") { if (nextChapter.value) goToChapter(nextChapter.value); return; }
  if (lower === "m") { toggleModeWithToast(); return; }
  if (lower === "c") { showToc.value ? (showToc.value = false) : openToc(); return; }
  if (lower === "s") { showSettings.value = !showSettings.value; return; }
  if (lower === "b") { toggleBookmark(); return; }
  if (key === "+" || key === "=") {
    animateZoomTo(Math.min(4, +(zoomScale.value + 0.25).toFixed(2))); return;
  }
  if (key === "-" || key === "_") {
    const next = Math.max(1, +(zoomScale.value - 0.25).toFixed(2));
    if (next === 1) resetZoom(true); else animateZoomTo(next);
    return;
  }
  if (key === "0") { resetZoom(true); return; }
  if (mode.value === "scroll") {
    if (key === "ArrowDown" || key === " " || key === "PageDown") {
      e.preventDefault();
      window.scrollBy({ top: window.innerHeight * 0.85, behavior: "smooth" });
    } else if (key === "ArrowUp" || key === "PageUp") {
      e.preventDefault();
      window.scrollBy({ top: -window.innerHeight * 0.85, behavior: "smooth" });
    }
    return;
  }
  if ([" ", "PageDown", "PageUp", "ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(key)) e.preventDefault();
  if (key === " " || key === "PageDown" || key === "ArrowDown") turnPage(1);
  else if (key === "PageUp" || key === "ArrowUp") turnPage(-1);
  else if (key === "ArrowRight") turnPage(rtl ? -1 : 1);
  else if (key === "ArrowLeft") turnPage(rtl ? 1 : -1);
}

/* ---------- 阅读统计（时长/页数） ----------
 * 时长：前台可见时每 5 秒结算实际流逝（单次封顶 15 秒，
 * 切后台/锁屏/睡眠不误计）；页数：本话实际显示过的不同页，
 * 初始页计 1 页、来回翻不重复，换话重新计。 */
function statsRef(): StatsBookRef {
  return {
    sourceId: props.sourceId,
    mangaId: props.mangaId,
    title: props.mangaTitle,
    coverUrl: props.coverUrl,
  };
}
let statsLastTickAt = 0;
let statsTimer: number | undefined;
const statsSeenPages = new Set<number>();
let statsSeenChapterKey = "";
function settleReadingTime() {
  const now = Date.now();
  if (statsLastTickAt && document.visibilityState === "visible" && !error.value && pageUrls.value.length) {
    const elapsed = (now - statsLastTickAt) / 1000;
    // 间隔异常大（睡眠/切后台回来）只计一个结算周期，不把离开时间算进去
    if (elapsed > 0) recordReadingSeconds(statsRef(), Math.min(elapsed, 15));
  }
  statsLastTickAt = now;
}
function countStatsPage(idx: number) {
  if (loading.value || error.value || !pageUrls.value.length) return;
  const chapterKey = `${props.sourceId}:${props.mangaId}:${activeChapter.value.id}`;
  if (chapterKey !== statsSeenChapterKey) {
    statsSeenChapterKey = chapterKey;
    statsSeenPages.clear();
  }
  if (idx < 0 || idx >= pageUrls.value.length || statsSeenPages.has(idx)) return;
  statsSeenPages.add(idx);
  recordPageView(statsRef());
  // 双页模式同屏第二页也算看过
  if (effectiveDouble.value && idx + 1 < pageUrls.value.length && !statsSeenPages.has(idx + 1)) {
    statsSeenPages.add(idx + 1);
    recordPageView(statsRef());
  }
}
watch(pageIndex, countStatsPage);
watch(() => activeChapter.value.id, () => countStatsPage(pageIndex.value));
watch(loading, (isLoading) => {
  if (!isLoading) countStatsPage(pageIndex.value);
});

let progressTimer: number | undefined;
let pendingProgress: Parameters<typeof setProgress>[0] | null = null;
function flushProgress() {
  window.clearTimeout(progressTimer);
  if (pendingProgress) {
    setProgress(pendingProgress);
    pendingProgress = null;
  }
}
function queueProgress(idx: number) {
  if (!pageUrls.value.length) return;
  // 防抖落盘：条漫滚动时 pageIndex 频繁变化，旧实现每次都把整份
  // 进度 JSON 写 localStorage，滚动帧率被同步写入拖住。
  pendingProgress = {
    sourceId: props.sourceId,
    mangaId: props.mangaId,
    chapterId: activeChapter.value.id,
    chapterTitle: chapterLabel(activeChapter.value),
    pageIndex: idx,
    mangaTitle: props.mangaTitle,
    coverUrl: props.coverUrl,
    chapterIndex: chapterIdx.value >= 0 ? chapterIdx.value : undefined,
    chapterTotal: props.chapters.length || undefined,
    pageTotal: pageUrls.value.length || undefined,
  };
  window.clearTimeout(progressTimer);
  progressTimer = window.setTimeout(flushProgress, 400);
}
watch(pageIndex, (idx) => {
  if (!loading.value) queueProgress(idx);
});
watch(() => activeChapter.value.id, () => {
  if (!loading.value) queueProgress(pageIndex.value);
});

/** 预加载预解码：前后相邻页都备好，解码后的 Image 保留引用——
    旧实现只存 URL 集合，Image 对象被回收后解码位图也可能被丢，翻页还要重解码大图。 */
const preloaded = new Map<string, HTMLImageElement>();
function preload() {
  const ahead = eff.value.preloadPages;
  const step = effectiveDouble.value ? 2 : 1;
  const want: number[] = [];
  for (let i = pageIndex.value + step; i <= pageIndex.value + ahead + step && i < pageUrls.value.length; i++) want.push(i);
  for (let i = pageIndex.value - 1; i >= Math.max(pageIndex.value - 2, 0); i--) want.push(i);
  const keep = new Set<string>();
  for (const i of want) {
    const url = pageUrls.value[i];
    if (!url || url === PAGE_PLACEHOLDER) continue;
    keep.add(url);
    if (preloaded.has(url)) continue;
    const img = new Image();
    img.decoding = "async";
    img.onload = () => { recordDims(i, img); img.decode?.().catch(() => {}); };
    img.src = url;
    preloaded.set(url, img);
  }
  // 只留相邻窗口内的解码位图，远了释放，免得整话大图常驻内存
  const cur = pageUrls.value[pageIndex.value];
  for (const url of [...preloaded.keys()]) {
    if (!keep.has(url) && url !== cur) preloaded.delete(url);
  }
}
watch([pageIndex, pageUrls, () => eff.value.preloadPages], preload);

/* 保持屏幕常亮：优先原生 FLAG_KEEP_SCREEN_ON，Web 环境回退 WakeLock API */
let wakeLock: { release: () => Promise<void> } | null = null;
async function syncWakeLock() {
  if (await setNativeKeepAwake(eff.value.keepScreenOn)) return;
  try {
    if (eff.value.keepScreenOn && document.visibilityState === "visible" && !wakeLock) {
      const nav = navigator as Navigator & {
        wakeLock?: { request: (t: string) => Promise<{ release: () => Promise<void> }> };
      };
      wakeLock = (await nav.wakeLock?.request("screen")) ?? null;
    } else if (!eff.value.keepScreenOn && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    wakeLock = null;
  }
}
watch(() => eff.value.keepScreenOn, syncWakeLock);
/* 方向锁定（原生 requestedOrientation）+ 音量键原生拦截 */
watch(() => settings.readerOrientation, (m) => void setNativeOrientation(m), { immediate: true });
watch(() => eff.value.volumeKeyTurn, (on) => void setNativeVolumeKeys(on), { immediate: true });
function onNativeVolumeKey(e: Event) {
  if (!eff.value.volumeKeyTurn) return;
  const delta = (e as CustomEvent<number>).detail >= 0 ? 1 : -1;
  if (mode.value === "page") turnPage(delta);
  else window.scrollBy({ top: delta * window.innerHeight * 0.85, behavior: "smooth" });
}
function onVisibility() {
  if (document.visibilityState !== "visible") {
    settleReadingTime();
    statsLastTickAt = 0;
    // 切后台恢复系统栏由 App 层统一 suspend，这里不重复动
  }
  if (document.visibilityState === "visible") {
    statsLastTickAt = Date.now();
    wakeLock = null; // 切后台后锁会被系统释放，回来重新申请
    syncWakeLock();
    syncImmersive();
  }
}

watch(mode, (m) => {
  nextTick(() => {
    setupObserver();
    if (m === "scroll") {
      scrollToPage(pageIndex.value);
      maybePreloadNext();
    } else if (m === "page") {
      window.scrollTo(0, 0);
    }
  });
});

// 换话或智能换源（源/书变了但话 id 可能恰好同名）都要重新加载；
 // 瀑布流跨段/段激活已内部切换并 emit 同步父层，props 回声不重拉
watch(
  () => [props.sourceId, props.mangaId, props.chapter.id] as const,
  ([sourceId, mangaId, chapterId]) => {
    if (`${sourceId}:${mangaId}:${chapterId}` === loadedForKey) return;
    void load(props.chapter);
  },
);

onMounted(() => {
  loadCoverColor();
  load();
  if (eff.value.immersiveMode) barsVisible.value = false;
  syncImmersive();
  syncAutoScrollTimer();
  window.addEventListener("scroll", onWindowScroll, { passive: true });
  window.addEventListener("keydown", onKeydown);
  window.addEventListener("native-volume-key", onNativeVolumeKey);
  window.addEventListener("resize", onResize);
  document.addEventListener("visibilitychange", onVisibility);
  statsLastTickAt = Date.now();
  statsTimer = window.setInterval(settleReadingTime, 5000);
  syncWakeLock();
});
onBeforeUnmount(() => {
  settleReadingTime();
  window.clearInterval(statsTimer);
  flushProgress();
  loadToken++;
  observer?.disconnect();
  window.clearInterval(autoScrollTimer);
  window.clearTimeout(barHideTimer);
  window.clearTimeout(bottomTimer);
  window.clearTimeout(longPressTimer);
  window.clearTimeout(pendingTapTimer);
  window.removeEventListener("scroll", onWindowScroll);
  void releaseReaderImmersive();
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  unregisterMenu?.();
  window.removeEventListener("keydown", onKeydown);
  window.removeEventListener("native-volume-key", onNativeVolumeKey);
  window.removeEventListener("resize", onResize);
  document.removeEventListener("visibilitychange", onVisibility);
  void setNativeKeepAwake(false);
  void setNativeOrientation("auto");
  void setNativeVolumeKeys(false);
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  unregisterSettings?.();
  unregisterToc?.();
  unregisterAi?.();
});
</script>

<template>
  <div class="reader" :class="[`reader-bg-${eff.readerBg}`, { 'reader-immersive': eff.immersiveMode, 'reader-is-swiping': swipeDragging }]" :style="readerStyle">
    <div class="reader-bar top" :class="{ 'hidden-top': !barsVisible }">
      <button class="reader-round-btn" aria-label="返回" @click="emit('back')">
        <Icon name="back" :size="22" />
      </button>
      <div class="r-titles">
        <div class="r-manga">{{ mangaTitle }}</div>
        <div class="r-chapter">{{ chapterLabel(activeChapter) }}</div>
      </div>
      <button
        class="reader-round-btn"
        aria-label="分享当前页"
        title="分享当前页"
        :disabled="sharing || loading || !!error || !pageUrls.length"
        @click="shareCurrentPage"
      >
        <Icon name="share" :size="20" />
      </button>
      <button
        class="reader-round-btn reader-bookmark"
        :class="{ on: onShelf }"
        :aria-label="onShelf ? '移出书架' : '加入书架'"
        :aria-pressed="onShelf"
        :title="onShelf ? '已在书架，点按移出' : '加入书架'"
        @click="toggleBookmark"
      >
        <Icon name="bookmark" :size="21" :filled="onShelf" />
      </button>
    </div>

    <!-- 夜间遮罩调光：盖在页面上压暗亮度，不挡点按；工具栏/弹层在遮罩之上不受影响 -->
    <div
      v-if="eff.nightShade > 0"
      class="reader-night-shade"
      :style="{ opacity: eff.nightShade / 100 }"
      aria-hidden="true"
    ></div>

    <div v-if="loading" class="reader-state">
      <div class="spinner" style="margin: 0 auto 16px"></div>
      加载图片中…
    </div>
    <div v-else-if="error" class="reader-state">
      <p>这一话加载失败：{{ error }}</p>
      <button class="btn-tonal" @click="load(activeChapter)">重试</button>
      <button
        v-if="props.sourceId !== LOCAL_SOURCE_ID"
        class="btn-tonal"
        @click="showSwitch = true"
      >
        <Icon name="swap" :size="17" />换个源看
      </button>
    </div>

    <div v-else-if="!pageUrls.length" class="reader-state">
      <p>这一话没有页面图片（源返回了空列表，可能需登录、章节已下架或源站限流）</p>
      <button class="btn-tonal" @click="load(activeChapter)">重试</button>
      <button
        v-if="props.sourceId !== LOCAL_SOURCE_ID"
        class="btn-tonal"
        @click="showSwitch = true"
      >
        <Icon name="swap" :size="17" />换个源看
      </button>
    </div>

    <template v-else>
      <div
        v-if="mode === 'scroll'"
        ref="scrollRoot"
        class="reader-scroll"
        :style="{ gap: `${eff.pageGap}px` }"
        @click="handleReaderTap"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @wheel="pauseAutoScroll(); userScrolled = true"
        @touchstart.passive="pauseAutoScroll(); userScrolled = true"
        @contextmenu.prevent
      >
        <div
          v-for="seg in segments"
          :key="seg.chapter.id"
          class="reader-segment"
          :data-seg-chapter="seg.chapter.id"
          :style="{ gap: `${eff.pageGap}px` }"
        >
          <div v-if="!seg.initial" class="reader-chapter-divider">
            <span class="reader-chapter-divider-line"></span>
            <span class="reader-chapter-divider-label">{{ chapterLabel(seg.chapter) }}</span>
            <span class="reader-chapter-divider-line"></span>
          </div>
          <template v-if="seg.status === 'ready'">
            <template v-for="(url, i) in seg.urls" :key="i">
              <div
                v-if="failedPages[`${seg.chapter.id}:${i}`]"
                class="reader-page-failed"
                :data-index="i"
                :data-chapter="seg.chapter.id"
                :style="{ width: `${eff.readerImageWidth}%`, margin: '0 auto' }"
              >
                <p>第 {{ i + 1 }} 页加载失败</p>
                <p class="reader-page-failed-reason">{{ failedPages[`${seg.chapter.id}:${i}`] }}</p>
                <button class="btn-tonal" @click.stop="retryPage(seg, i)">重试这一页</button>
                <button
                  v-if="props.sourceId !== LOCAL_SOURCE_ID"
                  class="btn-tonal"
                  @click.stop="showSwitch = true"
                >
                  <Icon name="swap" :size="17" />换个源看
                </button>
              </div>
              <img
                v-else
                :src="segDisplayUrl(seg, i)"
                :data-index="i"
                :data-chapter="seg.chapter.id"
                alt=""
                draggable="false"
                :loading="imgLoading(seg, i)"
                :class="{ 'reader-page-pending': url.startsWith('data:image/gif') }"
                :style="{ width: `${eff.readerImageWidth}%`, margin: '0 auto', filter: pageFilter(seg.chapter.id, i) }"
                @load="recordDims(i, $event.target as HTMLImageElement, seg.chapter.id)"
                @error="onImgError(seg.chapter.id, i, $event)"
              />
            </template>
          </template>
          <div v-else-if="seg.status === 'loading'" class="reader-next-state">
            <div class="spinner" style="margin: 0 auto 12px"></div>
            下一话加载中…
          </div>
          <div v-else class="reader-next-state">
            <p>下一话加载失败：{{ seg.error }}</p>
            <button class="btn-tonal" @click.stop="retryNextSegment(seg)">重试</button>
          </div>
        </div>
        <div v-if="showEndFooter" class="reader-next-state reader-end-state">
          已经是最后一话
        </div>
      </div>
      <div
        v-else
        class="reader-page"
        :class="[`reader-zoom-${eff.zoomMode}`, { 'reader-zoomed': zoomScale > 1, 'reader-swiping': swipeDragging, 'reader-track-mode': plainTrack }]"
        @click="handleReaderTap"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @contextmenu.prevent
      >
        <div
          ref="zoomWrapEl"
          class="reader-zoom-wrap"
          :class="{ 'zoom-animating': zoomAnimating }"
          :style="{
            transform: `translate3d(${zoomX}px, ${zoomY}px, 0) scale(${zoomScale})`,
            transformOrigin: zoomOrigin,
          }"
        >
          <div
            ref="pageContentEl"
            :key="plainTrack ? 'plain-track' : `${pageIndex}-${splitHalf}`"
            class="reader-page-content"
            :class="!plainTrack && eff.pageTurnAnimation
              ? (turnDirection >= 0 ? 'reader-anim-next' : 'reader-anim-prev')
              : ''"
          >
            <div
              v-if="effectiveDouble"
              class="reader-spread"
              :class="{ rtl: spreadReversed }"
            >
              <img :src="activeDisplayUrl(pageIndex)" :data-index="pageIndex" :data-chapter="activeChapter.id" alt="" draggable="false" decoding="async"
                :style="{ filter: pageFilter(activeChapter.id, pageIndex) }"
                @load="recordDims(pageIndex, $event.target as HTMLImageElement)"
                @error="onImgError(activeChapter.id, pageIndex, $event)" />
              <img v-if="pageUrls[pageIndex + 1]" :src="activeDisplayUrl(pageIndex + 1)" :data-index="pageIndex + 1" :data-chapter="activeChapter.id" alt="" draggable="false" decoding="async"
                :style="{ filter: pageFilter(activeChapter.id, pageIndex + 1) }"
                @load="recordDims(pageIndex + 1, $event.target as HTMLImageElement)"
                @error="onImgError(activeChapter.id, pageIndex + 1, $event)" />
            </div>
            <div v-else-if="splitActive" class="reader-split-wrap" :style="splitWrapStyle">
              <img :src="activeDisplayUrl(pageIndex)" :data-index="pageIndex" :data-chapter="activeChapter.id" alt="" draggable="false"
                class="reader-split-img"
                :style="{ filter: pageFilter(activeChapter.id, pageIndex), transform: splitShowsRight ? 'translateX(-50%)' : 'none' }"
                @load="recordDims(pageIndex, $event.target as HTMLImageElement)"
                @error="onImgError(activeChapter.id, pageIndex, $event)" />
            </div>
            <div v-else-if="rotateActive" class="reader-rotate-wrap" :style="rotateWrapStyle">
              <img :src="activeDisplayUrl(pageIndex)" :data-index="pageIndex" :data-chapter="activeChapter.id" alt="" draggable="false"
                class="reader-rotate-img"
                :style="{ ...rotateImgStyle, filter: pageFilter(activeChapter.id, pageIndex) }"
                @load="recordDims(pageIndex, $event.target as HTMLImageElement)"
                @error="onImgError(activeChapter.id, pageIndex, $event)" />
            </div>
            <div v-else-if="plainTrack" class="reader-track">
              <div
                v-for="i in trackIndices"
                :key="i"
                class="reader-slide"
                :style="{ transform: slideTransform(i) }"
              >
                <img :src="activeDisplayUrl(i)" :data-index="i" :data-chapter="activeChapter.id" alt="" draggable="false" decoding="async"
                  :fetchpriority="i === pageIndex ? 'high' : 'low'"
                  :style="{ filter: pageFilter(activeChapter.id, i) }"
                  @load="recordDims(i, $event.target as HTMLImageElement)"
                @error="onImgError(activeChapter.id, i, $event)" />
              </div>
            </div>
            <img v-else :src="activeDisplayUrl(pageIndex)" :data-index="pageIndex" :data-chapter="activeChapter.id" alt="" draggable="false" decoding="async" fetchpriority="high"
              :style="{ filter: pageFilter(activeChapter.id, pageIndex) }"
              @load="recordDims(pageIndex, $event.target as HTMLImageElement)"
                @error="onImgError(activeChapter.id, pageIndex, $event)" />
          </div>
        </div>
      </div>

      <!-- 翻页模式当前页状态：解析中转圈 / 失败重试，永不纯黑屏 -->
      <div v-if="mode === 'page' && (activePagePending || activePageFailed)" class="reader-page-state">
        <template v-if="activePageFailed">
          <p>第 {{ pageIndex + 1 }} 页加载失败</p>
          <p class="reader-page-failed-reason">{{ activePageFailed }}</p>
          <button class="btn-tonal" @click.stop="retryActivePage(pageIndex)">重试这一页</button>
          <button
            v-if="props.sourceId !== LOCAL_SOURCE_ID"
            class="btn-tonal"
            @click.stop="showSwitch = true"
          >
            <Icon name="swap" :size="17" />换个源看
          </button>
        </template>
        <template v-else>
          <div class="spinner" style="margin: 0 auto 14px"></div>
          <p>第 {{ pageIndex + 1 }} 页加载中…</p>
        </template>
      </div>

      <div class="reader-bar bottom" :class="{ 'hidden-bottom': !barsVisible }">
        <div class="reader-progress-row">
          <button
            class="reader-round-btn reader-chapter-btn"
            aria-label="上一话"
            title="上一话"
            :disabled="!prevChapter"
            @click="prevChapter && goToChapter(prevChapter)"
          >
            <Icon name="skipPrev" :size="21" />
          </button>
          <div class="reader-progress-capsule" :class="{ rtl: progressRtl }">
            <span v-if="eff.showPageNumber" class="reader-progress-num">
              {{ progressRtl ? pageUrls.length : pageIndex + 1 }}
            </span>
            <input
              v-if="eff.showProgressBar"
              class="reader-slider"
              :class="{ flipped: progressRtl }"
              type="range"
              min="1"
              :max="Math.max(pageUrls.length, 1)"
              :value="pageIndex + 1"
              :style="{
                background: `linear-gradient(to right, rgba(var(--reader-rgb), 0.55) ${sliderPercent}%, transparent ${sliderPercent}%), radial-gradient(circle, rgba(var(--reader-rgb), 0.45) 1.6px, transparent 1.7px)`,
                backgroundSize: '100% 100%, 11px 100%',
                backgroundRepeat: 'no-repeat, repeat-x',
                backgroundPosition: '0 50%, 0 50%',
              }"
              aria-label="阅读进度，拖动跳页"
              @input="seekTo(Number(($event.target as HTMLInputElement).value))"
            />
            <span v-else class="reader-progress-fill">
              {{ pageIndex + 1 }} / {{ pageUrls.length }}
            </span>
            <span v-if="eff.showPageNumber" class="reader-progress-num">
              {{ progressRtl ? pageIndex + 1 : pageUrls.length }}
            </span>
          </div>
          <button
            class="reader-round-btn reader-chapter-btn"
            aria-label="下一话"
            title="下一话"
            :disabled="!nextChapter"
            @click="nextChapter && goToChapter(nextChapter)"
          >
            <Icon name="skipNext" :size="21" />
          </button>
        </div>
        <div class="reader-icon-row">
          <button class="reader-icon-btn" aria-label="目录" title="目录" @click="openToc">
            <Icon name="toc" :size="23" />
          </button>
          <button
            class="reader-icon-btn"
            :class="{ dim: !sourceWebUrl }"
            :aria-disabled="!sourceWebUrl"
            aria-label="原网页"
            :title="sourceWebUrl ? '原网页（复制链接）' : '该源未提供原网页链接'"
            @click="openSourceWeb"
          >
            <Icon name="globe" :size="23" />
          </button>
          <button
            class="reader-icon-btn"
            :class="{ on: eff.trimBorders }"
            :aria-pressed="eff.trimBorders"
            aria-label="裁剪边缘"
            :title="eff.trimBorders ? '裁剪边缘：开' : '裁剪边缘：关'"
            @click="toggleTrim"
          >
            <Icon name="crop" :size="22" />
          </button>
          <button
            class="reader-icon-btn"
            :aria-label="mode === 'scroll' ? '阅读模式：上下滚动，点按切左右翻页' : '阅读模式：左右翻页，点按切上下滚动'"
            :title="mode === 'scroll' ? '上下滚动，点按切左右翻页' : '左右翻页，点按切上下滚动'"
            @click="toggleModeWithToast"
          >
            <Icon name="bookOpen" :size="23" />
          </button>
          <button
            class="reader-icon-btn"
            :class="{ on: aiCachedCurrent }"
            aria-label="AI 翻译这一页"
            :title="aiCachedCurrent ? 'AI 翻译（本页已有译文）' : 'AI 翻译这一页'"
            @click="openAiTranslate"
          >
            <Icon name="sparkles" :size="22" />
          </button>
          <button
            class="reader-icon-btn"
            aria-label="阅读设置"
            title="阅读设置"
            @click="showSettings = !showSettings; barsVisible = true"
          >
            <Icon name="settings" :size="22" />
          </button>
        </div>
      </div>
    </template>


    <div
      v-if="eff.showPageNumber && !loading && !error && pageUrls.length"
      class="reader-page-badge"
      :class="{ 'badge-raised': barsVisible }"
    >
      {{ pageIndex + 1 }} / {{ pageUrls.length }}
    </div>
    <div v-if="toast" class="app-toast">{{ toast }}</div>

    <div v-if="longPressIndex !== null" class="reader-settings-mask" @click="longPressIndex = null">
      <div class="reader-settings-panel reader-longpress-panel" @click.stop>
        <div class="reader-settings-grip" aria-hidden="true"></div>
        <div class="reader-settings-head">
          <span>第 {{ longPressIndex + 1 }} 页</span>
          <button class="reader-round-btn small" aria-label="关闭" @click="longPressIndex = null">
            <Icon name="x" :size="18" />
          </button>
        </div>
        <button class="reader-menu-item" :disabled="sharing" @click="shareLongPressed">
          <Icon name="share" :size="20" />
          {{ sharing ? "分享中…" : "分享图片" }}
        </button>
        <button class="reader-menu-item" :disabled="savingImage" @click="saveLongPressed">
          <Icon name="download" :size="20" />
          {{ savingImage ? "保存中…" : "保存图片" }}
        </button>
        <button class="reader-menu-item" @click="copyLongPressedLink">
          <Icon name="layers" :size="20" />
          复制图片链接
        </button>
        <button class="reader-menu-item" @click="openAiTranslateLongPressed">
          <Icon name="sparkles" :size="20" />
          AI 翻译这一页
        </button>
        <button class="reader-menu-item" @click="longPressIndex = null">
          <Icon name="x" :size="20" />
          取消
        </button>
      </div>
    </div>

    <Transition name="reader-sheet">
    <div v-if="showToc" class="reader-toc-mask" @click="showToc = false">
      <div
        class="reader-toc-panel"
        :style="tocPanelStyle"
        @click.stop
      >
        <div
          class="reader-toc-grip-zone"
          @touchstart.passive="onTocDragStart"
          @touchmove.passive="onTocDragMove"
          @touchend="onTocDragEnd"
          @touchcancel="onTocDragEnd"
        >
          <div class="reader-toc-grip" aria-hidden="true"></div>
          <div class="reader-toc-head">
            <span class="reader-toc-title">目录</span>
            <span class="reader-toc-count">共 {{ chapters.length }} 话</span>
            <span style="flex: 1"></span>
            <button v-if="chapters.length > 1" class="reader-toc-sort" @click="toggleTocOrder">
              <Icon name="sort" :size="16" />{{ tocReversed ? "倒序" : "正序" }}
            </button>
            <button class="reader-toc-close" aria-label="关闭目录" @click="showToc = false">
              <Icon name="x" :size="17" />
            </button>
          </div>
        </div>
        <div ref="tocListEl" class="reader-toc-list">
          <div
            v-for="c in tocChapters"
            :key="c.id"
            class="reader-toc-item"
            :class="{ current: c.id === activeChapter.id, read: tocIsRead(c) }"
            :data-toc-current="c.id === activeChapter.id ? '1' : undefined"
            role="button"
            tabindex="0"
            @click="jumpToChapter(c)"
            @keydown.enter="jumpToChapter(c)"
          >
            <span class="reader-toc-dot" :class="{ hidden: tocIsRead(c) }" aria-hidden="true"></span>
            <span class="reader-toc-main">
              <span class="reader-toc-name">{{ chapterLabel(c) }}</span>
              <small v-if="tocDate(c)">{{ tocDate(c) }}</small>
            </span>
            <span v-if="c.id === activeChapter.id" class="reader-toc-badge">正在读</span>
            <button
              v-if="sourceId !== 'local'"
              class="reader-toc-download"
              :class="{ done: isDownloaded(sourceId, mangaId, c.id), busy: !!downloading[downloadKey(sourceId, mangaId, c.id)] }"
              :aria-label="isDownloaded(sourceId, mangaId, c.id) ? '已下载，点按删除' : '下载这一话'"
              :title="downloading[downloadKey(sourceId, mangaId, c.id)] || (isDownloaded(sourceId, mangaId, c.id) ? '已下载' : '下载这一话')"
              @click.stop="onTocDownload(c)"
            >
              <span v-if="downloading[downloadKey(sourceId, mangaId, c.id)]" class="reader-toc-spinner" aria-hidden="true"></span>
              <Icon v-else :name="isDownloaded(sourceId, mangaId, c.id) ? 'check' : 'download'" :size="20" />
            </button>
          </div>
          <p v-if="chapters.length === 0" class="reader-toc-empty">暂无章节</p>
        </div>
      </div>
    </div>

    </Transition>


    <Transition name="reader-sheet">
    <div v-if="showSettings" class="reader-settings-mask" @click="showSettings = false">
      <div class="reader-settings-panel" @click.stop>
        <div class="reader-settings-grip" aria-hidden="true"></div>
        <ReaderSettings
          tabbed
          :source-id="sourceId"
          :manga-id="mangaId"
          :manga-title="mangaTitle"
          :enhance-state="enhanceState"
          @close="showSettings = false"
          @compare-original="compareOriginal = $event"
        />
      </div>
    </div>
    </Transition>

    <!-- AI 翻译覆盖层：原图 + 译文块按气泡位置覆盖，可框选补译 -->
    <Transition name="reader-fade">
      <div v-if="aiOpen && aiSnap" class="reader-ai-mask" role="dialog" aria-label="AI 翻译">
        <div class="reader-ai-head">
          <div class="reader-ai-title">
            <span>AI 翻译 · 第 {{ aiSnap.page + 1 }} 页</span>
            <small>
              {{ aiLoading ? "翻译中…" : aiBlocks.length ? `${aiBlocks.length} 块译文${aiFromCache ? "（缓存）" : ""} · ${aiConfig.model}` : aiConfig.model }}
            </small>
          </div>
          <button
            class="reader-ai-pill" :class="{ on: aiShowOriginal }"
            :disabled="!aiBlocks.length"
            @click="aiShowOriginal = !aiShowOriginal; aiSelected = null"
          >{{ aiShowOriginal ? "看译文" : "看原文" }}</button>
          <button
            class="reader-ai-pill" :class="{ on: aiCropMode }"
            :disabled="aiLoading"
            @click="aiCropMode = !aiCropMode; aiCropRect = null; aiSelected = null"
          >框选</button>
          <button
            class="reader-ai-pill" :disabled="aiLoading"
            @click="runAiTranslate(true)"
          >重译</button>
          <button class="reader-round-btn small" aria-label="关闭 AI 翻译" @click="aiOpen = false">
            <Icon name="x" :size="18" />
          </button>
        </div>
        <div class="reader-ai-stage">
          <div
            class="reader-ai-wrap"
            :class="{ 'ai-cropping': aiCropMode }"
            :style="aiWrapStyle"
            @pointerdown="onAiPointerDown"
            @pointermove="onAiPointerMove"
            @pointerup="onAiPointerUp"
            @pointercancel="cancelAiCrop"
          >
            <img
              :src="aiSnap.imgSrc" alt="" draggable="false" class="reader-ai-img"
              @load="recordDims(aiSnap.page, $event.target as HTMLImageElement, aiSnap.chapterId)"
            />
            <template v-if="!aiShowOriginal">
              <button
                v-for="(b, i) in aiBlocks" :key="i"
                class="reader-ai-block"
                :class="{ selected: aiSelected === i }"
                :style="aiBlockStyle(b)"
                @click.stop="aiSelected = aiSelected === i ? null : i"
              >{{ b.translation }}</button>
            </template>
            <div
              v-if="aiCropRect"
              class="reader-ai-crop-rect"
              :style="{
                left: `${aiCropRect.x * 100}%`, top: `${aiCropRect.y * 100}%`,
                width: `${aiCropRect.w * 100}%`, height: `${aiCropRect.h * 100}%`,
              }"
            ></div>
            <div v-if="aiLoading" class="reader-ai-loading">
              <div class="spinner" style="margin: 0 auto 12px"></div>
              AI 翻译中…整页发给 {{ aiConfig.model }}，关掉也会译完存缓存
            </div>
          </div>
        </div>
        <div class="reader-ai-foot">
          <p v-if="aiError" class="reader-ai-error">
            翻译失败：{{ aiError }}
            <button class="link-btn" @click="runAiTranslate(true)">重试</button>
          </p>
          <p v-else-if="aiCropMode">在图上拖出要翻译的区域，松手开始框选翻译</p>
          <p v-else-if="aiSelected !== null && aiBlocks[aiSelected]" class="reader-ai-selected">
            <span v-if="aiBlocks[aiSelected].original">{{ aiBlocks[aiSelected].original }} → </span>{{ aiBlocks[aiSelected].translation }}
          </p>
          <p v-else-if="!aiLoading && !aiBlocks.length">这页没识别到文字，可框选一块再试，或点重译</p>
          <p v-else>点译文块看原文对照 · 位置不准就框选那一块重译</p>
        </div>
      </div>
    </Transition>

    <SourceSwitchSheet
      v-if="showSwitch"
      :current-source-id="props.sourceId"
      :manga-id="props.mangaId"
      :title="props.mangaTitle"
      :hint="switchHint"
      @close="showSwitch = false"
      @switched="onSwitched"
    />
  </div>
</template>
