<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { isTauri, resolveImageUrl, saveImageFile } from "../platform";
import { getSource } from "../sources";
import { getProgress, isOnShelf, setProgress, settings, toggleShelf, updateSettings } from "../store";
import ReaderSettings from "../components/ReaderSettings.vue";
import { registerBackHandler } from "../back";
import { downloadChapter, downloadKey, downloading, getDownload, isDownloaded, removeDownload } from "../downloads";
import { extractCoverRgb } from "../coverColor";
import type { Chapter, PageImage } from "../types";
import Icon from "../components/Icon.vue";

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
}>();

type Mode = "scroll" | "page";
// 阅读模式来自阅读设置（默认模式），阅读器内切换也会写回设置
const mode = computed<Mode>(() => settings.readerMode);
const showSettings = ref(false);
// 设置面板打开时，返回键先关面板
let unregisterSettings: (() => void) | undefined;
watch(showSettings, (open) => {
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
  if (!open && settings.immersiveMode) barsVisible.value = false;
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
  set.delete(props.chapter.id);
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
  if (c.id !== props.chapter.id) emit("changeChapter", c);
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
  if (tocDragY.value > 80) showToc.value = false;
  tocDragY.value = 0;
}

const pageUrls = ref<string[]>([]);
const pageIndex = ref(0);
const loading = ref(true);
const error = ref("");
const barsVisible = ref(true);
const scrollRoot = ref<HTMLElement | null>(null);
const rawPages = ref<PageImage[]>([]);
const originalUrls = ref<string[]>([]);
const toast = ref("");
let toastTimer: number | undefined;
function showToast(msg: string) {
  toast.value = msg;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toast.value = ""), 3200);
}
/* 长按菜单 / 双击缩放状态 */
const longPressIndex = ref<number | null>(null);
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
function resetZoom() { zoomScale.value = 1; zoomX.value = 0; zoomY.value = 0; }
watch([pageIndex, mode, () => props.chapter.id], resetZoom);
watch(() => settings.disableZoom, (off) => { if (off) resetZoom(); });
let observer: IntersectionObserver | null = null;

/* 页面布局：双页 / 自动（横屏双页、竖屏单页） */
const viewport = ref({ w: window.innerWidth, h: window.innerHeight });
function onResize() { viewport.value = { w: window.innerWidth, h: window.innerHeight }; }
const effectiveDouble = computed(() =>
  settings.pageLayout === "double" ||
  (settings.pageLayout === "auto" && viewport.value.w > viewport.value.h),
);
/* 双页左右顺序：右到左时后一页在左；反向双页再互换 */
const spreadReversed = computed(
  () => (settings.pageDirection === "rtl") !== settings.reverseDoublePage,
);

/* 图片原始尺寸：判断宽图（拆分双页 / 旋转横向图片） */
const imageDims = ref<Record<number, { w: number; h: number }>>({});
function recordDims(i: number, img: HTMLImageElement) {
  if (!img.naturalWidth || !img.naturalHeight) return;
  const old = imageDims.value[i];
  // 同尺寸不重复写：条漫每页 load 都展开新对象会触发整列图片重渲染
  if (old && old.w === img.naturalWidth && old.h === img.naturalHeight) return;
  // 原地写单个键：展开新对象会让所有读 imageDims 的计算属性全量重跑，
  // 邻页 load 恰好发生在拖动中时就是一帧卡顿
  imageDims.value[i] = { w: img.naturalWidth, h: img.naturalHeight };
}
function isWide(i: number): boolean {
  const d = imageDims.value[i];
  return !!d && d.w > d.h * 1.15;
}
/* 拆分双页当前显示第几半（0 = 先看的一半） */
const splitHalf = ref(0);
const splitActive = computed(() =>
  mode.value === "page" && settings.splitWidePages && !effectiveDouble.value &&
  isWide(pageIndex.value),
);
const rotateActive = computed(() =>
  mode.value === "page" && settings.rotateWidePages && !effectiveDouble.value &&
  !splitActive.value && isWide(pageIndex.value),
);
/* 普通单页（适应屏幕）：三页轨道，邻页预先渲染在 DOM 里，
   拖动时邻页跟手露出、翻页后节点按页码 key 复用不重挂载。
   旧实现只有当前页一层，拖动露黑底，松手整块重挂载+新图解码/绘制，
   就是左右划「卡」的来源。双页/拆分/旋转/非适应屏幕仍走单层。 */
const plainTrack = computed(() =>
  mode.value === "page" && !effectiveDouble.value && !splitActive.value &&
  !rotateActive.value && settings.zoomMode === "screen",
);
const trackIndices = computed(() =>
  [pageIndex.value - 1, pageIndex.value, pageIndex.value + 1]
    .filter((i) => i >= 0 && i < pageUrls.value.length),
);
function slideTransform(i: number): string {
  const off = i - pageIndex.value;
  const sign = settings.pageDirection === "rtl" ? -1 : 1;
  return `translate3d(${off * sign * 100}%, 0, 0)`;
}
/** 拆分时先看哪一半：右到左先看右半，反向双页互换；返回 true 表示显示右半 */
const splitShowsRight = computed(() => {
  const firstIsRight = (settings.pageDirection === "rtl") !== settings.reverseDoublePage;
  return splitHalf.value === 0 ? firstIsRight : !firstIsRight;
});
const splitWrapStyle = computed(() => {
  const d = imageDims.value[pageIndex.value];
  if (!d) return {};
  const aspect = d.w / 2 / d.h;
  const base: Record<string, string> = { aspectRatio: `${aspect}` };
  if (settings.zoomMode === "width") base.width = "100%";
  else if (settings.zoomMode === "height") { base.height = "100dvh"; base.width = `calc(100dvh * ${aspect})`; }
  else if (settings.zoomMode === "original") base.width = `${Math.round(d.w / 2)}px`;
  else base.width = `min(100vw, calc(100dvh * ${aspect}))`;
  return base;
});
const rotateWrapStyle = computed(() => {
  const d = imageDims.value[pageIndex.value];
  if (!d) return {};
  const aspect = d.h / d.w;
  const base: Record<string, string> = { aspectRatio: `${aspect}` };
  if (settings.zoomMode === "width") base.width = "100%";
  else if (settings.zoomMode === "height") { base.height = "100dvh"; base.width = `calc(100dvh * ${aspect})`; }
  else if (settings.zoomMode === "original") base.width = `${d.h}px`;
  else base.width = `min(100vw, calc(100dvh * ${aspect}))`;
  return base;
});
const rotateImgStyle = computed(() => {
  const d = imageDims.value[pageIndex.value];
  return d ? { width: `${(d.w / d.h) * 100}%` } : {};
});

/* 滤镜：作用于全部阅读图片 */
const imageFilter = computed(() => {
  const parts: string[] = [];
  if (settings.readerInvert) parts.push("invert(1)", "hue-rotate(180deg)");
  if (settings.readerBrightness !== 100) parts.push(`brightness(${settings.readerBrightness}%)`);
  if (settings.readerContrast !== 100) parts.push(`contrast(${settings.readerContrast}%)`);
  if (settings.readerGrayscale) parts.push("grayscale(1)");
  if (settings.readerEyeCare) parts.push("sepia(0.45)", "saturate(0.85)");
  return parts.length ? parts.join(" ") : undefined;
});

/* 翻页动画方向 */
const turnDirection = ref(1);

const chapterIdx = computed(() =>
  props.chapters.findIndex((c) => c.id === props.chapter.id),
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

/** 未解析页的占位图（1x1 透明），避免 WebView 直连原 URL 被防盗链拦 */
const PAGE_PLACEHOLDER =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
let loadToken = 0;

async function load() {
  const token = ++loadToken;
  loading.value = true;
  error.value = "";
  pageUrls.value = [];
  originalUrls.value = [];
  imageDims.value = {};
  splitHalf.value = 0;
  preloaded.clear();
  try {
    // 已下载章节优先用本地记录的页列表，图片命中磁盘缓存可离线读
    const downloaded = getDownload(props.sourceId, props.mangaId, props.chapter.id);
    const pages = downloaded?.pages.length
      ? downloaded.pages
      : await getSource(props.sourceId).pages(props.chapter.id, props.mangaId);
    if (token !== loadToken) return;
    if (!pages.length) throw new Error("这一话没有页面图片（源返回了空列表，可能需登录或章节已下架）");
    rawPages.value = pages;
    const saved = getProgress(props.sourceId, props.mangaId);
    pageIndex.value =
      saved && saved.chapterId === props.chapter.id
        ? Math.min(saved.pageIndex, Math.max(pages.length - 1, 0))
        : 0;
    // 渐进解析：先解析当前页附近几页就打开阅读器，其余后台并发补齐。
    // 旧实现 Promise.all 等整话图片全部走完 Rust 缓存才显示，
    // 一话几十页时打开要等很久，是阅读器最明显的卡顿来源。
    pageUrls.value = pages.map(() => PAGE_PLACEHOLDER);
    originalUrls.value = pages.map(() => PAGE_PLACEHOLDER);
    // 阅读页降采样目标宽：约屏宽×2（DPR 封顶 2）、上限 1440。
    // 原图 2000~3000px 时三页轨道的解码位图/GPU 纹理按原尺寸算，
    // 左右划跟手掉帧；降采样后纹理内存降到 1/4 以下。
    const readerMaxWidth = Math.min(
      1440,
      Math.max(720, Math.round(window.innerWidth * Math.min(window.devicePixelRatio || 1, 2))),
    );
    const resolveOne = async (i: number) => {
      const resolved = await resolveImageUrl(pages[i].url, pages[i].headers, readerMaxWidth);
      if (token !== loadToken) return;
      originalUrls.value[i] = resolved;
      if (pageUrls.value[i] === PAGE_PLACEHOLDER) pageUrls.value[i] = resolved;
    };
    const start = Math.max(0, pageIndex.value - 1);
    const priorityEnd = Math.min(
      pages.length,
      pageIndex.value + Math.max(settings.preloadPages, 2) + 1,
    );
    const priority: number[] = [];
    for (let i = start; i < priorityEnd; i++) priority.push(i);
    await Promise.all(priority.map(resolveOne));
    if (token !== loadToken) return;
    loading.value = false;
    queueProgress(pageIndex.value);
    endTriggeredFor = "";
    userScrolled = false;
    await nextTick();
    setupObserver();
    if (mode.value === "scroll" && pageIndex.value > 0) {
      scrollRoot.value
        ?.querySelector(`[data-index="${pageIndex.value}"]`)
        ?.scrollIntoView();
    } else {
      window.scrollTo(0, 0);
    }
    // 后台补齐其余页（并发 3，避免打爆源站/本地缓存通道）
    const rest = pages.map((_, i) => i).filter((i) => i < start || i >= priorityEnd);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(3, rest.length) }, async () => {
      while (cursor < rest.length && token === loadToken) {
        await resolveOne(rest[cursor++]);
      }
    });
    void Promise.all(workers).then(() => {
      if (token === loadToken && settings.trimBorders) void applyTrim();
    });
    if (settings.trimBorders && !rest.length) void applyTrim();
  } catch (e) {
    if (token !== loadToken) return;
    error.value = e instanceof Error ? e.message : String(e);
    loading.value = false;
  }
}

function setupObserver() {
  observer?.disconnect();
  if (mode.value !== "scroll" || !scrollRoot.value) return;
  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          pageIndex.value = Number(
            (entry.target as HTMLElement).dataset.index ?? 0,
          );
        }
      }
    },
    { rootMargin: "-40% 0px -55% 0px" },
  );
  scrollRoot.value
    .querySelectorAll("[data-index]")
    .forEach((el) => observer?.observe(el));
}

function setMode(m: Mode) {
  updateSettings({ readerMode: m });
  nextTick(() => {
    setupObserver();
    if (m === "scroll" && pageIndex.value > 0) {
      scrollRoot.value
        ?.querySelector(`[data-index="${pageIndex.value}"]`)
        ?.scrollIntoView();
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
  () => mode.value === "page" && settings.pageDirection === "rtl",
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
  updateSettings({ trimBorders: !settings.trimBorders });
  showToast(settings.trimBorders ? "裁剪边缘已开" : "裁剪边缘已关");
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
watch([pageIndex, pageUrls], ([idx]) => {
  if (
    pageUrls.value.length &&
    idx >= pageUrls.value.length - 1 &&
    markedReadFor !== props.chapter.id
  ) {
    markedReadFor = props.chapter.id;
    markChapterRead(props.chapter.id);
  }
});
/** 自动下一话的目标：开启跳过已读时找后面第一话未读完的 */
function autoNextTarget(): Chapter | undefined {
  if (!settings.skipReadChapters) return nextChapter.value;
  const read = readSet();
  for (let i = chapterIdx.value + 1; i < props.chapters.length; i++) {
    if (!read.has(props.chapters[i].id)) return props.chapters[i];
  }
  return undefined;
}
let endTriggeredFor = "";
let userScrolled = false;
function reachChapterEnd() {
  if (!settings.autoNextChapter || endTriggeredFor === props.chapter.id) return;
  const target = autoNextTarget();
  if (!target) return;
  endTriggeredFor = props.chapter.id;
  emit("changeChapter", target);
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
    if (token !== trimToken || !settings.trimBorders) return;
    if (!urls[i] || urls[i] === PAGE_PLACEHOLDER) continue;
    const cropped = await cropWhiteBorders(urls[i]);
    if (cropped && token === trimToken && settings.trimBorders) {
      // 原地替换单页，避免整数组换新触发全部图片重渲染/预加载重跑
      pageUrls.value[i] = cropped;
    }
    // 让出一帧，canvas 裁边不连续占住主线程拖滚动
    await new Promise((r) => window.setTimeout(r, 0));
  }
}
watch(() => settings.trimBorders, (on) => {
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
  const rtl = settings.pageDirection === "rtl";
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
  const rtl = settings.pageDirection === "rtl";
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
    panStart = { x: e.clientX, y: e.clientY, tx: zoomX.value, ty: zoomY.value, moved: false };
  }
  if (!settings.longPressSave || showSettings.value || showToc.value) return;
  const img = (e.target as HTMLElement).closest("img");
  if (!img) return;
  const idx = Number(img.dataset.index ?? pageIndex.value);
  window.clearTimeout(longPressTimer);
  longPressTimer = window.setTimeout(() => {
    longPressIndex.value = idx;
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
    const dx = e.clientX - panStart.x;
    const dy = e.clientY - panStart.y;
    if (Math.hypot(dx, dy) > 5) panStart.moved = true;
    zoomX.value = panStart.tx + dx;
    zoomY.value = panStart.ty + dy;
  }
}
let panStart: { x: number; y: number; tx: number; ty: number; moved: boolean } | null = null;
function onPointerUp() {
  onSwipeUp();
  window.clearTimeout(longPressTimer);
  pressStart = null;
  if (panStart?.moved) suppressClickUntil = Date.now() + 400;
  panStart = null;
}
async function saveLongPressed() {
  const idx = longPressIndex.value;
  if (idx === null || savingImage.value) return;
  const raw = rawPages.value[idx];
  if (!raw) return;
  savingImage.value = true;
  try {
    const name = `${props.mangaTitle}-${chapterLabel(props.chapter)}-p${idx + 1}`;
    const path = await saveImageFile(raw.url, raw.headers ?? {}, name);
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
  const raw = idx === null ? undefined : rawPages.value[idx];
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

/* ---------- 自动滚动（条漫） ---------- */
let pauseUntil = 0;
function pauseAutoScroll() { pauseUntil = Date.now() + 2500; }
let autoScrollTimer: number | undefined;
function syncAutoScrollTimer() {
  const need = settings.autoScroll && mode.value === "scroll";
  if (need && autoScrollTimer === undefined) {
    autoScrollTimer = window.setInterval(autoScrollTick, 50);
  } else if (!need && autoScrollTimer !== undefined) {
    window.clearInterval(autoScrollTimer);
    autoScrollTimer = undefined;
  }
}
watch([() => settings.autoScroll, mode], syncAutoScrollTimer);
function autoScrollTick() {
  if (!settings.autoScroll || mode.value !== "scroll" || loading.value ||
      showSettings.value || showToc.value || longPressIndex.value !== null || Date.now() < pauseUntil) return;
  const doc = document.documentElement;
  const atBottom = window.scrollY + window.innerHeight >= doc.scrollHeight - 4;
  if (atBottom) { reachChapterEnd(); return; }
  userScrolled = true;
  window.scrollBy(0, (settings.autoScrollSpeed * 50) / 1000);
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
  if (settings.immersiveMode && barsVisible.value && !showSettings.value && !showToc.value &&
      longPressIndex.value === null) {
    barHideTimer = window.setTimeout(() => (barsVisible.value = false), 3000);
  }
}
watch([barsVisible, showSettings, showToc, longPressIndex], scheduleBarAutoHide);
watch(() => settings.immersiveMode, (on) => {
  if (on) {
    barsVisible.value = false;
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    barsVisible.value = true;
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  }
});
watch(showSettings, (open) => {
  if (!open && settings.immersiveMode) barsVisible.value = false;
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
    if (prevChapter.value) emit("changeChapter", prevChapter.value);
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
  splitHalf.value = delta < 0 && settings.splitWidePages && isWide(next) ? 1 : 0;
  window.scrollTo(0, 0);
  // 三页轨道不重挂载，CSS animation 不会重触发；点按翻页用 WAAPI 补位移动画
  // （滑动翻页已滑满一屏，swipeSettling 时跳过）
  if (plainTrack.value && settings.pageTurnAnimation && !swipeSettling) {
    const el = pageContentEl.value;
    if (el) {
      const sign = (settings.pageDirection === "rtl" ? -1 : 1) * (delta >= 0 ? 1 : -1);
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
  if (zoomScale.value > 1) { resetZoom(); return; }
  zoomOrigin.value = `${(e.clientX / window.innerWidth) * 100}% ${(e.clientY / window.innerHeight) * 100}%`;
  zoomX.value = 0; zoomY.value = 0;
  zoomScale.value = 2.5;
}
/**
 * 点按区域判定（单页式）。坐标先按阅读方向镜像（右到左时左右互换），
 * 再按反转设置翻转，最后按布局判定：返回 1 下一页 / -1 上一页 / 0 工具栏。
 * 布局在「左到右」坐标系下定义：左侧 = 上一页，右侧 = 下一页。
 */
function tapAction(e: MouseEvent): number {
  let x = e.clientX / window.innerWidth;
  let y = e.clientY / window.innerHeight;
  if (settings.pageDirection === "rtl") x = 1 - x;
  if (settings.invertTapAxis === "horizontal" || settings.invertTapAxis === "both") x = 1 - x;
  if (settings.invertTapAxis === "vertical" || settings.invertTapAxis === "both") y = 1 - y;
  switch (settings.tapZoneLayout) {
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
  if (mode.value === "page" && settings.tapZoneLayout !== "off") {
    const action = tapAction(e);
    if (action !== 0) return turnPage(action);
  }
  barsVisible.value = !barsVisible.value;
}
function onReaderClick(e: MouseEvent) {
  if (showSettings.value || showToc.value || longPressIndex.value !== null) return;
  if (Date.now() < suppressClickUntil) return;
  if (mode.value === "page" && settings.doubleTapZoom && !settings.disableZoom) {
    // 翻页区点按立即翻页，不等双击判定（旧实现每下都延迟 280ms，是翻页发卡的主因）；
    // 只有中间区（工具栏/缩放）才等双击。连点侧边就是连翻，符合预期。
    if (settings.tapZoneLayout !== "off" && tapAction(e) !== 0) {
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
  if (mode.value === "scroll") {
    scrollRoot.value
      ?.querySelector(`[data-index="${idx}"]`)
      ?.scrollIntoView();
  }
}

function onKeydown(e: KeyboardEvent) {
  const rtl = settings.pageDirection === "rtl";
  // 音量键翻页：前端能捕获到才生效（部分安卓 WebView 会先被系统拦截）
  if (settings.volumeKeyTurn &&
      ["AudioVolumeDown", "VolumeDown", "AudioVolumeUp", "VolumeUp"].includes(e.key)) {
    e.preventDefault();
    const delta = e.key.endsWith("Down") ? 1 : -1;
    if (mode.value === "page") turnPage(delta);
    else window.scrollBy({ top: delta * window.innerHeight * 0.85, behavior: "smooth" });
    return;
  }
  if (mode.value !== "page") return;
  if ([" ", "PageDown", "PageUp", "ArrowRight", "ArrowLeft"].includes(e.key)) e.preventDefault();
  if (e.key === " " || e.key === "PageDown") turnPage(1);
  else if (e.key === "PageUp") turnPage(-1);
  else if (e.key === "ArrowRight") turnPage(rtl ? -1 : 1);
  else if (e.key === "ArrowLeft") turnPage(rtl ? 1 : -1);
}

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
    chapterId: props.chapter.id,
    chapterTitle: chapterLabel(props.chapter),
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

/** 预加载预解码：前后相邻页都备好，解码后的 Image 保留引用——
    旧实现只存 URL 集合，Image 对象被回收后解码位图也可能被丢，翻页还要重解码大图。 */
const preloaded = new Map<string, HTMLImageElement>();
function preload() {
  const ahead = settings.preloadPages;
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
watch([pageIndex, pageUrls, () => settings.preloadPages], preload);

/* 保持屏幕常亮：WakeLock API，WebView 不支持时静默失效 */
let wakeLock: { release: () => Promise<void> } | null = null;
async function syncWakeLock() {
  try {
    if (settings.keepScreenOn && document.visibilityState === "visible" && !wakeLock) {
      const nav = navigator as Navigator & {
        wakeLock?: { request: (t: string) => Promise<{ release: () => Promise<void> }> };
      };
      wakeLock = (await nav.wakeLock?.request("screen")) ?? null;
    } else if (!settings.keepScreenOn && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    wakeLock = null;
  }
}
watch(() => settings.keepScreenOn, syncWakeLock);
function onVisibility() {
  if (document.visibilityState === "visible") {
    wakeLock = null; // 切后台后锁会被系统释放，回来重新申请
    syncWakeLock();
  }
}

watch(mode, (m) => {
  nextTick(() => {
    setupObserver();
    if (m === "scroll" && pageIndex.value > 0) {
      scrollRoot.value
        ?.querySelector(`[data-index="${pageIndex.value}"]`)
        ?.scrollIntoView();
    } else if (m === "page") {
      window.scrollTo(0, 0);
    }
  });
});

watch(() => props.chapter.id, load);

onMounted(() => {
  loadCoverColor();
  load();
  if (settings.immersiveMode) {
    barsVisible.value = false;
    document.documentElement.requestFullscreen?.().catch(() => {});
  }
  syncAutoScrollTimer();
  window.addEventListener("scroll", onWindowScroll, { passive: true });
  window.addEventListener("keydown", onKeydown);
  window.addEventListener("resize", onResize);
  document.addEventListener("visibilitychange", onVisibility);
  syncWakeLock();
});
onBeforeUnmount(() => {
  flushProgress();
  loadToken++;
  observer?.disconnect();
  window.clearInterval(autoScrollTimer);
  window.clearTimeout(barHideTimer);
  window.clearTimeout(bottomTimer);
  window.clearTimeout(longPressTimer);
  window.clearTimeout(pendingTapTimer);
  window.removeEventListener("scroll", onWindowScroll);
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  unregisterMenu?.();
  window.removeEventListener("keydown", onKeydown);
  window.removeEventListener("resize", onResize);
  document.removeEventListener("visibilitychange", onVisibility);
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  unregisterSettings?.();
  unregisterToc?.();
});
</script>

<template>
  <div class="reader" :class="[`reader-bg-${settings.readerBg}`, { 'reader-immersive': settings.immersiveMode, 'reader-is-swiping': swipeDragging }]" :style="readerStyle">
    <div class="reader-bar top" :class="{ 'hidden-top': !barsVisible }">
      <button class="reader-round-btn" aria-label="返回" @click="emit('back')">
        <Icon name="back" :size="22" />
      </button>
      <div class="r-titles">
        <div class="r-manga">{{ mangaTitle }}</div>
        <div class="r-chapter">{{ chapterLabel(chapter) }}</div>
      </div>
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

    <div v-if="loading" class="reader-state">
      <div class="spinner" style="margin: 0 auto 16px"></div>
      加载图片中…
    </div>
    <div v-else-if="error" class="reader-state">
      <p>这一话加载失败：{{ error }}</p>
      <button class="btn-tonal" @click="load">重试</button>
    </div>

    <template v-else>
      <div
        v-if="mode === 'scroll'"
        ref="scrollRoot"
        class="reader-scroll"
        :style="{ gap: `${settings.pageGap}px` }"
        @click="onReaderClick"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @wheel="pauseAutoScroll(); userScrolled = true"
        @touchstart.passive="pauseAutoScroll(); userScrolled = true"
        @contextmenu.prevent
      >
        <img
          v-for="(url, i) in pageUrls"
          :key="i"
          :src="url"
          :data-index="i"
          alt=""
          draggable="false"
          :loading="i <= pageIndex + settings.preloadPages ? 'eager' : 'lazy'"
          :style="{ width: `${settings.readerImageWidth}%`, margin: '0 auto', filter: imageFilter }"
          @load="recordDims(i, $event.target as HTMLImageElement)"
        />
      </div>
      <div
        v-else
        class="reader-page"
        :class="[`reader-zoom-${settings.zoomMode}`, { 'reader-zoomed': zoomScale > 1, 'reader-swiping': swipeDragging, 'reader-track-mode': plainTrack }]"
        @click="onReaderClick"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @contextmenu.prevent
      >
        <div
          class="reader-zoom-wrap"
          :style="{
            transform: `translate(${zoomX}px, ${zoomY}px) scale(${zoomScale})`,
            transformOrigin: zoomOrigin,
          }"
        >
          <div
            ref="pageContentEl"
            :key="plainTrack ? 'plain-track' : `${pageIndex}-${splitHalf}`"
            class="reader-page-content"
            :class="!plainTrack && settings.pageTurnAnimation
              ? (turnDirection >= 0 ? 'reader-anim-next' : 'reader-anim-prev')
              : ''"
          >
            <div
              v-if="effectiveDouble"
              class="reader-spread"
              :class="{ rtl: spreadReversed }"
            >
              <img :src="pageUrls[pageIndex]" :data-index="pageIndex" alt="" draggable="false" decoding="async"
                :style="{ filter: imageFilter }"
                @load="recordDims(pageIndex, $event.target as HTMLImageElement)" />
              <img v-if="pageUrls[pageIndex + 1]" :src="pageUrls[pageIndex + 1]" :data-index="pageIndex + 1" alt="" draggable="false" decoding="async"
                :style="{ filter: imageFilter }"
                @load="recordDims(pageIndex + 1, $event.target as HTMLImageElement)" />
            </div>
            <div v-else-if="splitActive" class="reader-split-wrap" :style="splitWrapStyle">
              <img :src="pageUrls[pageIndex]" :data-index="pageIndex" alt="" draggable="false"
                class="reader-split-img"
                :style="{ filter: imageFilter, transform: splitShowsRight ? 'translateX(-50%)' : 'none' }"
                @load="recordDims(pageIndex, $event.target as HTMLImageElement)" />
            </div>
            <div v-else-if="rotateActive" class="reader-rotate-wrap" :style="rotateWrapStyle">
              <img :src="pageUrls[pageIndex]" :data-index="pageIndex" alt="" draggable="false"
                class="reader-rotate-img"
                :style="{ ...rotateImgStyle, filter: imageFilter }"
                @load="recordDims(pageIndex, $event.target as HTMLImageElement)" />
            </div>
            <div v-else-if="plainTrack" class="reader-track">
              <div
                v-for="i in trackIndices"
                :key="i"
                class="reader-slide"
                :style="{ transform: slideTransform(i) }"
              >
                <img :src="pageUrls[i]" :data-index="i" alt="" draggable="false" decoding="async"
                  :fetchpriority="i === pageIndex ? 'high' : 'low'"
                  :style="{ filter: imageFilter }"
                  @load="recordDims(i, $event.target as HTMLImageElement)" />
              </div>
            </div>
            <img v-else :src="pageUrls[pageIndex]" :data-index="pageIndex" alt="" draggable="false" decoding="async" fetchpriority="high"
              :style="{ filter: imageFilter }"
              @load="recordDims(pageIndex, $event.target as HTMLImageElement)" />
          </div>
        </div>
      </div>

      <div class="reader-bar bottom" :class="{ 'hidden-bottom': !barsVisible }">
        <div class="reader-progress-row">
          <button
            class="reader-round-btn reader-chapter-btn"
            aria-label="上一话"
            title="上一话"
            :disabled="!prevChapter"
            @click="prevChapter && emit('changeChapter', prevChapter)"
          >
            <Icon name="skipPrev" :size="21" />
          </button>
          <div class="reader-progress-capsule" :class="{ rtl: progressRtl }">
            <span v-if="settings.showPageNumber" class="reader-progress-num">
              {{ progressRtl ? pageUrls.length : pageIndex + 1 }}
            </span>
            <input
              v-if="settings.showProgressBar"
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
            <span v-if="settings.showPageNumber" class="reader-progress-num">
              {{ progressRtl ? pageIndex + 1 : pageUrls.length }}
            </span>
          </div>
          <button
            class="reader-round-btn reader-chapter-btn"
            aria-label="下一话"
            title="下一话"
            :disabled="!nextChapter"
            @click="nextChapter && emit('changeChapter', nextChapter)"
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
            :class="{ on: settings.trimBorders }"
            :aria-pressed="settings.trimBorders"
            aria-label="裁剪边缘"
            :title="settings.trimBorders ? '裁剪边缘：开' : '裁剪边缘：关'"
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
      v-if="settings.showPageNumber && !loading && !error && pageUrls.length"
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
        <button class="reader-menu-item" :disabled="savingImage" @click="saveLongPressed">
          <Icon name="download" :size="20" />
          {{ savingImage ? "保存中…" : "保存图片" }}
        </button>
        <button class="reader-menu-item" @click="copyLongPressedLink">
          <Icon name="layers" :size="20" />
          复制图片链接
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
            :class="{ current: c.id === chapter.id, read: tocIsRead(c) }"
            :data-toc-current="c.id === chapter.id ? '1' : undefined"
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
            <span v-if="c.id === chapter.id" class="reader-toc-badge">正在读</span>
            <button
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
        <ReaderSettings tabbed @close="showSettings = false" />
      </div>
    </div>
    </Transition>
  </div>
</template>
