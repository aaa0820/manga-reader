import { reactive } from "vue";
import type { ReadingProgress, ShelfCategory, ShelfItem } from "./types";

/**
 * 本地数据层（书架 + 阅读进度）。
 *
 * 里程碑 1 先用 localStorage 持久化；接口按「存储抽象」写，
 * 下一里程碑换成 Rust 侧 SQLite 时只需替换 load/save 实现，
 * 上层调用不变。
 */

const SHELF_KEY = "manga-reader:shelf";
const SETTINGS_KEY = "manga-reader:settings";
const PROGRESS_KEY = "manga-reader:progress";
const CATEGORIES_KEY = "manga-reader:categories";

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 存储满/隐私模式等情况下静默失败，不阻塞阅读
  }
}

export const store = reactive({
  shelf: load<ShelfItem[]>(SHELF_KEY, []),
  progress: load<Record<string, ReadingProgress>>(PROGRESS_KEY, {}),
  categories: load<ShelfCategory[]>(CATEGORIES_KEY, []),
});

/* ---------- 书架分类 ---------- */

export function createCategory(name: string): ShelfCategory | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  if (store.categories.some((c) => c.name === trimmed)) return null;
  const cat: ShelfCategory = {
    id: `cat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name: trimmed,
    createdAt: Date.now(),
  };
  store.categories = [...store.categories, cat];
  save(CATEGORIES_KEY, store.categories);
  return cat;
}

export function renameCategory(id: string, name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  if (store.categories.some((c) => c.id !== id && c.name === trimmed)) return false;
  store.categories = store.categories.map((c) =>
    c.id === id ? { ...c, name: trimmed } : c,
  );
  save(CATEGORIES_KEY, store.categories);
  return true;
}

/** 删除分类：漫画本身保留，只是从该分类移出。 */
export function deleteCategory(id: string) {
  store.categories = store.categories.filter((c) => c.id !== id);
  store.shelf = store.shelf.map((i) =>
    i.categoryIds?.includes(id)
      ? { ...i, categoryIds: i.categoryIds.filter((x) => x !== id) }
      : i,
  );
  save(CATEGORIES_KEY, store.categories);
  save(SHELF_KEY, store.shelf);
}

export function shelfItem(sourceId: string, mangaId: string) {
  return store.shelf.find((i) => i.sourceId === sourceId && i.mangaId === mangaId);
}

/** 给书架漫画切换某个分类的归属（详情页用）。 */
export function toggleItemCategory(sourceId: string, mangaId: string, categoryId: string) {
  store.shelf = store.shelf.map((i) => {
    if (i.sourceId !== sourceId || i.mangaId !== mangaId) return i;
    const ids = i.categoryIds ?? [];
    return {
      ...i,
      categoryIds: ids.includes(categoryId)
        ? ids.filter((x) => x !== categoryId)
        : [...ids, categoryId],
    };
  });
  save(SHELF_KEY, store.shelf);
}

function progressKey(sourceId: string, mangaId: string) {
  return `${sourceId}:${mangaId}`;
}

export function isOnShelf(sourceId: string, mangaId: string): boolean {
  return store.shelf.some((i) => i.sourceId === sourceId && i.mangaId === mangaId);
}

export function toggleShelf(item: Omit<ShelfItem, "addedAt">) {
  if (isOnShelf(item.sourceId, item.mangaId)) {
    store.shelf = store.shelf.filter(
      (i) => !(i.sourceId === item.sourceId && i.mangaId === item.mangaId),
    );
  } else {
    store.shelf = [{ ...item, addedAt: Date.now() }, ...store.shelf];
  }
  save(SHELF_KEY, store.shelf);
}

export function getProgress(
  sourceId: string,
  mangaId: string,
): ReadingProgress | undefined {
  return store.progress[progressKey(sourceId, mangaId)];
}

export function setProgress(p: Omit<ReadingProgress, "updatedAt">) {
  const old = store.progress[progressKey(p.sourceId, p.mangaId)];
  store.progress[progressKey(p.sourceId, p.mangaId)] = {
    // 保留旧记录里的展示字段，避免新写入没带时把漫画名/封面冲掉
    mangaTitle: old?.mangaTitle,
    coverUrl: old?.coverUrl,
    ...p,
    updatedAt: Date.now(),
  };
  save(PROGRESS_KEY, store.progress);
}

/** 给已有进度补展示字段（漫画名/封面/总话数），不改变最近阅读排序。 */
export function patchProgress(
  sourceId: string,
  mangaId: string,
  patch: Partial<ReadingProgress>,
) {
  const key = progressKey(sourceId, mangaId);
  const old = store.progress[key];
  if (!old) return;
  store.progress[key] = { ...old, ...patch, updatedAt: old.updatedAt };
  save(PROGRESS_KEY, store.progress);
}

export function deleteProgress(sourceId: string, mangaId: string) {
  delete store.progress[progressKey(sourceId, mangaId)];
  save(PROGRESS_KEY, store.progress);
}

/* ---------- 应用设置（主题 / 首页源） ---------- */

export interface AppSettings {
  theme: "light" | "dark";
  /** 主题色（风格）id，见 ACCENTS */
  accent: string;
  /** 首页展示哪个源的发现页；空 = 第一个有 explore 的源 */
  homeSourceId: string;
  /** 首页顶部全幅轮播开关；关掉后首页直接从分区网格开始 */
  homeCarousel: boolean;
  /** 书架排序：最近添加 / 最近阅读 / 名称 */
  shelfSort: "added" | "recent" | "title";
  /** 书架布局：网格 / 3D 立体 / 双排流动（参考 AzukiReader-Next） */
  shelfLayout: "grid" | "coverflow" | "flow";
  /** 书架网格列数：0 = 自动（跟随屏幕宽度） */
  shelfColumns: number;
  /** 书架卡片显示阅读进度徽标 */
  shelfShowProgress: boolean;
  /** 阅读器背景色 */
  readerBg: "black" | "white" | "gray";
  /** 翻页模式双页并排（宽屏/平板） */
  doublePage: boolean;
  /** 滚动模式图片宽度百分比 */
  readerImageWidth: number;
  /** 翻页模式图片适配：适宽 / 适高 */
  pageFit: "width" | "height";
  /* 阅读设置 */
  /** 默认阅读模式：上下滚动 / 左右翻页 */
  readerMode: "scroll" | "page";
  /** 翻页方向：ltr 左→右，rtl 右→左（日漫习惯，点左侧下一页） */
  pageDirection: "ltr" | "rtl";
  /** 点击左右区域翻页 */
  tapToTurn: boolean;
  /** 滚动模式页间间距（px） */
  pageGap: number;
  /** 图片预加载页数（提前解码当前页之后的 N 页） */
  preloadPages: number;
  /** 阅读时保持屏幕常亮（WakeLock API，WebView 不支持时自动失效） */
  keepScreenOn: boolean;
  /** 音量键翻页（前端能捕获到按键时生效） */
  volumeKeyTurn: boolean;
  /* Mihon 式阅读实用项 */
  /** 阅读器角落显示页码 */
  showPageNumber: boolean;
  /** 全屏沉浸：默认隐藏工具栏，点中间唤出并自动再隐藏 */
  immersiveMode: boolean;
  /** 点击区域反转：左右点击翻页方向互换 */
  invertTapZones: boolean;
  /** 长按图片弹出保存/复制链接菜单 */
  longPressSave: boolean;
  /** 条漫自动慢滚 */
  autoScroll: boolean;
  /** 自动滚动速度（px/秒） */
  autoScrollSpeed: number;
  /** 图片自动裁掉四周白边（前端 canvas 处理，失败回退原图） */
  trimBorders: boolean;
  /** 读完自动进入下一话 */
  autoNextChapter: boolean;
  /** 自动进入下一话时跳过已读完的章节 */
  skipReadChapters: boolean;
  /** 底栏阅读进度条显示 */
  showProgressBar: boolean;
  /** 翻页模式双击放大/还原 */
  doubleTapZoom: boolean;
  /* Mihon 阅读器面板：阅读模式页 */
  /** 点按区域布局（单页式）：默认 / L 形 / Kindle / 两侧 / 左右 / 关闭 */
  tapZoneLayout: "default" | "l" | "kindle" | "sides" | "leftright" | "off";
  /** 反转点按区域：无 / 左右 / 上下 / 全部 */
  invertTapAxis: "none" | "horizontal" | "vertical" | "both";
  /** 缩放模式：适应屏幕 / 适应宽度 / 适应高度 / 原始大小 */
  zoomMode: "screen" | "width" | "height" | "original";
  /** 页面布局：单页 / 双页 / 自动（横屏双页、竖屏单页） */
  pageLayout: "single" | "double" | "auto";
  /** 翻页动画 */
  pageTurnAnimation: boolean;
  /** 反向双页：双页左右顺序互换 */
  reverseDoublePage: boolean;
  /** 禁用缩放（双击放大失效） */
  disableZoom: boolean;
  /** 拆分双页：宽图拆左右两半依次看（单页式） */
  splitWidePages: boolean;
  /** 旋转横向图片：宽图旋转 90° 显示（单页式） */
  rotateWidePages: boolean;
  /* Mihon 阅读器面板：滤镜页 */
  /** 亮度（%） */
  readerBrightness: number;
  /** 对比度（%） */
  readerContrast: number;
  /** 灰度 */
  readerGrayscale: boolean;
  /** 护眼（暖色） */
  readerEyeCare: boolean;
  /** 反色（夜间看白底漫画） */
  readerInvert: boolean;
}

const legacyReaderMode = (() => {
  try {
    return localStorage.getItem("manga-reader:reader-mode") === "page"
      ? ("page" as const)
      : undefined;
  } catch {
    return undefined;
  }
})();

const loadedSettings = sanitizeSettings(load<Partial<AppSettings>>(SETTINGS_KEY, {}));

/** 设置值净化：手改 localStorage/导入旧备份带进非法枚举或 NaN 时回退默认，
 *  避免 readerMode 等字段变成未知值后界面空白。只保留已知字段的合法值。 */
export function sanitizeSettings(raw: Partial<AppSettings>): Partial<AppSettings> {
  const out: Record<string, unknown> = {};
  const src = (raw ?? {}) as Record<string, unknown>;
  const enums: Record<string, string[]> = {
    theme: ["light", "dark"],
    shelfSort: ["added", "recent", "title"],
    shelfLayout: ["grid", "coverflow", "flow"],
    readerBg: ["black", "white", "gray"],
    pageFit: ["width", "height"],
    readerMode: ["scroll", "page"],
    pageDirection: ["ltr", "rtl"],
    tapZoneLayout: ["default", "l", "kindle", "sides", "leftright", "off"],
    invertTapAxis: ["none", "horizontal", "vertical", "both"],
    zoomMode: ["screen", "width", "height", "original"],
    pageLayout: ["single", "double", "auto"],
  };
  const nums: Record<string, [number, number]> = {
    shelfColumns: [0, 8], readerImageWidth: [30, 100], pageGap: [0, 64],
    preloadPages: [0, 20], autoScrollSpeed: [5, 500],
    readerBrightness: [30, 200], readerContrast: [30, 200],
  };
  const bools = [
    "homeCarousel", "shelfShowProgress", "doublePage", "tapToTurn",
    "keepScreenOn", "volumeKeyTurn", "showPageNumber", "immersiveMode",
    "invertTapZones", "longPressSave", "autoScroll", "trimBorders",
    "autoNextChapter", "skipReadChapters", "showProgressBar", "doubleTapZoom",
    "pageTurnAnimation", "reverseDoublePage", "disableZoom",
    "splitWidePages", "rotateWidePages", "readerGrayscale", "readerEyeCare",
    "readerInvert",
  ];
  for (const [k, allowed] of Object.entries(enums)) {
    if (typeof src[k] === "string" && allowed.includes(src[k] as string)) out[k] = src[k];
  }
  for (const [k, [min, max]] of Object.entries(nums)) {
    if (typeof src[k] === "number" && Number.isFinite(src[k])) {
      out[k] = Math.min(max, Math.max(min, src[k] as number));
    }
  }
  for (const k of bools) if (typeof src[k] === "boolean") out[k] = src[k];
  if (typeof src.accent === "string") out.accent = src.accent;
  if (typeof src.homeSourceId === "string") out.homeSourceId = src.homeSourceId;
  return out as Partial<AppSettings>;
}

export const settings = reactive<AppSettings>({
  theme: "light",
  accent: "wulan",
  homeSourceId: "",
  homeCarousel: true,
  shelfSort: "added",
  shelfLayout: "grid",
  shelfColumns: 0,
  shelfShowProgress: true,
  readerBg: "black",
  doublePage: false,
  readerImageWidth: 100,
  pageFit: "width",
  readerMode: legacyReaderMode ?? "scroll",
  pageDirection: "ltr",
  tapToTurn: true,
  pageGap: 0,
  preloadPages: 3,
  keepScreenOn: true,
  volumeKeyTurn: true,
  showPageNumber: true,
  immersiveMode: false,
  invertTapZones: false,
  longPressSave: true,
  autoScroll: false,
  autoScrollSpeed: 60,
  trimBorders: false,
  autoNextChapter: true,
  skipReadChapters: false,
  showProgressBar: true,
  doubleTapZoom: true,
  // 旧设置迁移：双页开关/图片适配/点击翻页/点击反转映射到新字段
  tapZoneLayout: loadedSettings.tapToTurn === false ? "off" : "default",
  invertTapAxis: loadedSettings.invertTapZones ? "horizontal" : "none",
  zoomMode: loadedSettings.pageFit === "height" ? "height" : loadedSettings.pageFit === "width" ? "width" : "screen",
  pageLayout: loadedSettings.doublePage ? "double" : "single",
  pageTurnAnimation: true,
  reverseDoublePage: false,
  disableZoom: false,
  splitWidePages: false,
  rotateWidePages: false,
  readerBrightness: 100,
  readerContrast: 100,
  readerGrayscale: false,
  readerEyeCare: false,
  readerInvert: false,
  ...loadedSettings,
});

let settingsSaveTimer: ReturnType<typeof setTimeout> | undefined;
function saveSettingsSoon() {
  // 滤镜滑杆拖动时 updateSettings 每帧触发，防抖后再写 localStorage
  clearTimeout(settingsSaveTimer);
  settingsSaveTimer = setTimeout(() => save(SETTINGS_KEY, settings), 250);
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    clearTimeout(settingsSaveTimer);
    save(SETTINGS_KEY, settings);
  });
}

export function updateSettings(patch: Partial<AppSettings>) {
  Object.assign(settings, patch);
  saveSettingsSoon();
}

/* ---------- 主题色（风格） ---------- */

export interface AccentDef {
  id: string;
  name: string;
  light: { primary: string; onPrimary: string; container: string; rgb: string };
  dark: { primary: string; onPrimary: string; container: string; rgb: string };
}

/** 快捷面板「风格」里的几套主色，浅/深色各一份，点选即全局生效。 */
export const ACCENTS: AccentDef[] = [
  {
    id: "wulan", name: "雾蓝",
    light: { primary: "#2f7bff", onPrimary: "#ffffff", container: "#e3eeff", rgb: "47, 123, 255" },
    dark: { primary: "#8ab8ff", onPrimary: "#0b2a5b", container: "rgba(138, 184, 255, 0.16)", rgb: "138, 184, 255" },
  },
  {
    id: "naiyou", name: "奶油",
    light: { primary: "#c96a2c", onPrimary: "#ffffff", container: "#fbeadd", rgb: "201, 106, 44" },
    dark: { primary: "#f0a56b", onPrimary: "#4a2408", container: "rgba(240, 165, 107, 0.16)", rgb: "240, 165, 107" },
  },
  {
    id: "liuguang", name: "流光",
    light: { primary: "#9a7420", onPrimary: "#ffffff", container: "#f3ead2", rgb: "154, 116, 32" },
    dark: { primary: "#d9b45c", onPrimary: "#3d2c05", container: "rgba(217, 180, 92, 0.16)", rgb: "217, 180, 92" },
  },
  {
    id: "qingci", name: "青瓷",
    light: { primary: "#0f8a6d", onPrimary: "#ffffff", container: "#dcf2ec", rgb: "15, 138, 109" },
    dark: { primary: "#5cc9ae", onPrimary: "#053b2e", container: "rgba(92, 201, 174, 0.16)", rgb: "92, 201, 174" },
  },
  {
    id: "mitao", name: "蜜桃",
    light: { primary: "#f2604c", onPrimary: "#ffffff", container: "#ffe6e1", rgb: "242, 96, 76" },
    dark: { primary: "#ff9a8a", onPrimary: "#571a10", container: "rgba(255, 154, 138, 0.16)", rgb: "255, 154, 138" },
  },
  {
    id: "hualang", name: "画廊",
    light: { primary: "#d92b2b", onPrimary: "#ffffff", container: "#fde3e3", rgb: "217, 43, 43" },
    dark: { primary: "#ff8585", onPrimary: "#570d0d", container: "rgba(255, 133, 133, 0.16)", rgb: "255, 133, 133" },
  },
  {
    id: "ziluolan", name: "紫罗兰",
    light: { primary: "#7a4fe0", onPrimary: "#ffffff", container: "#ece4fd", rgb: "122, 79, 224" },
    dark: { primary: "#b79aff", onPrimary: "#2c1470", container: "rgba(183, 154, 255, 0.16)", rgb: "183, 154, 255" },
  },
];

export function applyTheme() {
  const root = document.documentElement;
  root.dataset.theme = settings.theme;
  const accent = ACCENTS.find((a) => a.id === settings.accent) ?? ACCENTS[0];
  const c = settings.theme === "dark" ? accent.dark : accent.light;
  root.style.setProperty("--primary", c.primary);
  root.style.setProperty("--on-primary", c.onPrimary);
  root.style.setProperty("--primary-container", c.container);
  root.style.setProperty("--primary-rgb", c.rgb);
  root.style.setProperty(
    "--primary-shadow",
    `0 6px 18px rgba(${c.rgb}, ${settings.theme === "dark" ? 0.22 : 0.32})`,
  );
}

export function setAccent(id: string) {
  settings.accent = id;
  save(SETTINGS_KEY, settings);
  applyTheme();
}

export function setTheme(theme: AppSettings["theme"]) {
  settings.theme = theme;
  save(SETTINGS_KEY, settings);
  applyTheme();
}

export function setHomeSource(id: string) {
  settings.homeSourceId = id;
  save(SETTINGS_KEY, settings);
}

/** 清空全部阅读历史（进度记录），书架不受影响。 */
export function clearHistory() {
  store.progress = {};
  save(PROGRESS_KEY, store.progress);
}

/** 备份恢复：整体替换书架/进度/设置并持久化（调用方负责先校验格式）。 */
export function replaceLocalData(data: {
  shelf: ShelfItem[];
  progress: Record<string, ReadingProgress>;
  settings: Partial<AppSettings>;
  categories?: ShelfCategory[];
}) {
  store.shelf = data.shelf;
  store.progress = data.progress;
  if (data.categories) {
    store.categories = data.categories;
    save(CATEGORIES_KEY, store.categories);
  }
  Object.assign(settings, sanitizeSettings(data.settings));
  save(SHELF_KEY, store.shelf);
  save(PROGRESS_KEY, store.progress);
  save(SETTINGS_KEY, settings);
  applyTheme();
}
