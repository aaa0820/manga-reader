import { reactive, ref } from "vue";
import type { ReadingProgress, ShelfCategory, ShelfItem, SourceType } from "./types";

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

/** 隐藏/取消隐藏分类：隐藏后书架默认不显示，需手动点「显示隐藏分类」才出现。 */
export function setCategoryHidden(id: string, hidden: boolean) {
  store.categories = store.categories.map((c) =>
    c.id === id ? { ...c, hidden: hidden || undefined } : c,
  );
  save(CATEGORIES_KEY, store.categories);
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
  if (settings.incognito) return; // 无痕模式不记历史进度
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

/**
 * 智能换源迁移：书架条目换成新源同名书（分类/加入时间保留，
 * 目标已在书架则合并分类去重），阅读进度移到新源对位话
 * （目标已有进度时保留话序更靠后的那份），旧进度删除。
 * wasOnShelf=false 时不凭空加书架，只迁进度。
 */
export function migrateMangaIdentity(
  from: { sourceId: string; mangaId: string },
  to: Omit<ShelfItem, "addedAt" | "categoryIds">,
  progress: Omit<ReadingProgress, "updatedAt"> | undefined,
  wasOnShelf: boolean,
) {
  const oldItem = shelfItem(from.sourceId, from.mangaId);
  if (oldItem || wasOnShelf) {
    const existing = shelfItem(to.sourceId, to.mangaId);
    const categoryIds = [
      ...new Set([...(existing?.categoryIds ?? []), ...(oldItem?.categoryIds ?? [])]),
    ];
    store.shelf = store.shelf.filter(
      (i) =>
        !(i.sourceId === from.sourceId && i.mangaId === from.mangaId) &&
        !(i.sourceId === to.sourceId && i.mangaId === to.mangaId),
    );
    store.shelf = [
      {
        ...to,
        addedAt: existing?.addedAt ?? oldItem?.addedAt ?? Date.now(),
        categoryIds: categoryIds.length ? categoryIds : undefined,
      },
      ...store.shelf,
    ];
    save(SHELF_KEY, store.shelf);
  }
  if (progress) {
    const existing = getProgress(to.sourceId, to.mangaId);
    const keepExisting =
      existing &&
      (existing.chapterIndex ?? -1) > (progress.chapterIndex ?? -1);
    if (!keepExisting) {
      store.progress[progressKey(to.sourceId, to.mangaId)] = {
        ...progress,
        updatedAt: Date.now(),
      };
    }
  }
  // 新源没对位到章节（progress 为空）时保留旧进度，不因换源把记录弄丢
  if (progress && !(from.sourceId === to.sourceId && from.mangaId === to.mangaId)) {
    delete store.progress[progressKey(from.sourceId, from.mangaId)];
  }
  save(PROGRESS_KEY, store.progress);
  // 每本独立阅读设置跟随换源迁移（目标已有则保留目标的）
  const fromKey = progressKey(from.sourceId, from.mangaId);
  const toKey = progressKey(to.sourceId, to.mangaId);
  if (fromKey !== toKey && bookReaderSettings[fromKey]) {
    if (!bookReaderSettings[toKey]) bookReaderSettings[toKey] = bookReaderSettings[fromKey];
    delete bookReaderSettings[fromKey];
    save(BOOK_READER_KEY, bookReaderSettings);
  }
}

/* ---------- 应用设置（主题 / 首页源） ---------- */

export interface AppSettings {
  theme: "light" | "dark";
  /** 主题色（风格）id，见 ACCENTS */
  accent: string;
  /** 首页展示哪个源的发现页；空 = 第一个有 explore 的源 */
  homeSourceId: string;
  /** 小说体系上次首页书源 */
  novelHomeSourceId: string;
  /** 当前体系：漫画 / 小说（两套源、书架、历史分开） */
  contentMode: SourceType;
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
  /** 打开 App（及切回前台且距上次检查较久）时自动检查书架更新 */
  autoCheckShelfUpdates: boolean;
  /** 检查发现新话时发系统通知（需系统通知权限；无权限退应用内提示） */
  notifyNewChapters: boolean;
  /** 检查更新发现新话时自动加入下载队列 */
  autoDownloadNewChapters: boolean;
  /** 同时下载的话数（1-3，单话内逐页串行） */
  downloadConcurrency: number;
  /** 仅 WiFi 下载（原生判网络类型；非 WiFi 时队列等待） */
  downloadWifiOnly: boolean;
  /** 读完一话后删除其下载记录（图片缓存随后可被上限淘汰） */
  deleteDownloadAfterRead: boolean;
  /** 图片缓存上限 MB，0=不限（超限按最旧淘汰，已下载章节图片受保护） */
  imageCacheLimitMb: number;
  /** 自动备份间隔天数，0=关（打开 App 时到期写一份到下载目录） */
  autoBackupDays: number;
  /** 启动页：首页 / 书架 */
  startPage: "home" | "shelf";
  /** 漫画阅读器屏幕方向 */
  readerOrientation: "auto" | "portrait" | "landscape";
  /** 无痕模式：阅读不记历史进度与统计（照 Mihon） */
  incognito: boolean;
  /** 阅读时预下载后面几话，0=关 */
  downloadAhead: number;
  /** 书架更新自动检查最小间隔（小时） */
  updateCheckIntervalH: number;
  /** 关键词屏蔽：标题/作者/标签命中即在首页/搜索隐藏 */
  blockedKeywords: string[];
  /** NSFW 安全模式：关闭 / 成人内容模糊封面 / 成人内容直接隐藏 */
  nsfwSafeMode: "off" | "blur" | "hide";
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
  /** 跨话瀑布流：条漫滚近话尾时预加载下一话并无缝接在下方（需自动下一话开启） */
  crossChapterScroll: boolean;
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
  /** 夜间遮罩调光：黑色遮罩不透明度 %（0 = 关，上限 80），压暗页面亮度 */
  nightShade: number;
  /** 画质增强：高质量插值+保边降噪+反锐化（非 AI 模型超分） */
  imageEnhance: "off" | "light" | "strong";
  /** 智能暗色：检测底色，白底页自动反色、黑底/彩页不动 */
  smartDark: boolean;
  /* 界面语言 / 液态玻璃 / 应用更新 */
  /** 界面语言：核心文案中英切换 */
  language: "zh" | "en";
  /** 液态玻璃：毛玻璃模糊半径 px */
  glassBlur: number;
  /** 液态玻璃：玻璃底不透明度 %（越低越透） */
  glassOpacity: number;
  /** 液态玻璃：透出颜色的饱和度 % */
  glassSaturation: number;
  /** 液态玻璃：顶部高光强度 % */
  glassHighlight: number;
  /** 卡片圆角 px（玻璃圆润程度） */
  cornerRadius: number;
  /** 启动时自动检查应用更新（每天最多一次，只提示不自动装） */
  autoCheckAppUpdate: boolean;
  /** 沉浸式全屏总开关：阅读器外也隐藏状态栏+导航栏（边缘滑临时唤出），默认开；
   *  阅读器内仍由小说隐藏状态栏/导航栏、漫画全屏沉浸独立控制 */
  appImmersive: boolean;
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
    nsfwSafeMode: ["off", "blur", "hide"],
    imageEnhance: ["off", "light", "strong"],
    language: ["zh", "en"],
    startPage: ["home", "shelf"],
    readerOrientation: ["auto", "portrait", "landscape"],
    contentMode: ["comic", "novel"],
  };
  const nums: Record<string, [number, number]> = {
    shelfColumns: [0, 8], readerImageWidth: [30, 100], pageGap: [0, 64],
    preloadPages: [0, 20], autoScrollSpeed: [5, 500],
    downloadConcurrency: [1, 3],
    imageCacheLimitMb: [0, 8192], autoBackupDays: [0, 30], downloadAhead: [0, 10], updateCheckIntervalH: [1, 168],
    readerBrightness: [30, 200], readerContrast: [30, 200], nightShade: [0, 80],
    glassBlur: [0, 40], glassOpacity: [8, 92],
    glassSaturation: [80, 240], glassHighlight: [0, 100], cornerRadius: [8, 36],
  };
  const bools = [
    "homeCarousel", "shelfShowProgress", "autoCheckShelfUpdates",
    "notifyNewChapters", "autoDownloadNewChapters",
    "doublePage", "tapToTurn",
    "keepScreenOn", "volumeKeyTurn", "showPageNumber", "immersiveMode",
    "invertTapZones", "longPressSave", "autoScroll", "trimBorders",
    "autoNextChapter", "crossChapterScroll", "skipReadChapters", "showProgressBar", "doubleTapZoom",
    "pageTurnAnimation", "reverseDoublePage", "disableZoom",
    "splitWidePages", "rotateWidePages", "readerGrayscale", "readerEyeCare",
    "readerInvert", "smartDark", "autoCheckAppUpdate", "appImmersive",
    "downloadWifiOnly", "deleteDownloadAfterRead", "incognito",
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
  if (Array.isArray(src.blockedKeywords)) {
    out.blockedKeywords = [
      ...new Set(
        src.blockedKeywords
          .filter((w): w is string => typeof w === "string")
          .map((w) => w.trim())
          .filter(Boolean),
      ),
    ].slice(0, 200);
  }
  if (typeof src.accent === "string") out.accent = src.accent;
  if (typeof src.homeSourceId === "string") out.homeSourceId = src.homeSourceId;
  if (typeof src.novelHomeSourceId === "string") out.novelHomeSourceId = src.novelHomeSourceId;
  return out as Partial<AppSettings>;
}

export const settings = reactive<AppSettings>({
  theme: "light",
  accent: "wulan",
  homeSourceId: "",
  novelHomeSourceId: "",
  contentMode: "comic",
  homeCarousel: true,
  shelfSort: "added",
  shelfLayout: "grid",
  shelfColumns: 0,
  shelfShowProgress: true,
  autoCheckShelfUpdates: false,
  notifyNewChapters: false, // 照 Mihon 默认关，未授权时默认开是半假
  autoDownloadNewChapters: false,
  downloadConcurrency: 2,
  downloadWifiOnly: false,
  deleteDownloadAfterRead: false,
  imageCacheLimitMb: 2048, // 照 Venera 默认上限防缓存无限涨
  autoBackupDays: 0,
  startPage: "home",
  readerOrientation: "auto",
  incognito: false,
  downloadAhead: 0,
  updateCheckIntervalH: 6,
  blockedKeywords: [],
  nsfwSafeMode: "off",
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
  crossChapterScroll: true,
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
  nightShade: 0,
  imageEnhance: "off",
  smartDark: false,
  language: "zh",
  glassBlur: 18,
  glassOpacity: 36,
  glassSaturation: 160,
  glassHighlight: 65,
  cornerRadius: 18,
  autoCheckAppUpdate: true,
  appImmersive: true,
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

const APPEARANCE_FIELDS = [
  "language", "glassBlur", "glassOpacity",
  "glassSaturation", "glassHighlight", "cornerRadius",
] as const;
export function updateSettings(patch: Partial<AppSettings>) {
  Object.assign(settings, patch);
  saveSettingsSoon();
  if (APPEARANCE_FIELDS.some((f) => f in patch)) applyTheme();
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
  root.lang = settings.language === "en" ? "en" : "zh-CN";
  // 液态玻璃参数 → CSS 变量（底栏/快捷面板/顶胶囊/弹层共用）
  const dark = settings.theme === "dark";
  const op = settings.glassOpacity / 100;
  root.style.setProperty("--glass-blur",
    `blur(${settings.glassBlur}px) saturate(${settings.glassSaturation / 100})`);
  root.style.setProperty("--nav-glass-bg",
    dark ? `rgba(24, 28, 38, ${op})` : `rgba(255, 255, 255, ${op})`);
  root.style.setProperty("--quick-bg",
    dark ? `rgba(18, 22, 30, ${Math.min(0.95, op * 0.9)})`
         : `rgba(255, 255, 255, ${Math.min(0.95, op * 0.85)})`);
  root.style.setProperty("--quick-card",
    dark ? `rgba(255, 255, 255, ${Math.min(0.6, op * 0.4)})`
         : `rgba(255, 255, 255, ${Math.min(0.92, op + 0.12)})`);
  root.style.setProperty("--nav-glass-highlight",
    `rgba(255, 255, 255, ${(settings.glassHighlight / 100) * (dark ? 0.22 : 0.85)})`);
  root.style.setProperty("--radius", `${settings.cornerRadius}px`);
  root.style.setProperty("--radius-s", `${Math.max(6, settings.cornerRadius - 4)}px`);
  root.style.setProperty("--radius-l", `${settings.cornerRadius + 4}px`);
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

export function setHomeSource(id: string, type: SourceType = settings.contentMode) {
  if (type === "novel") settings.novelHomeSourceId = id;
  else settings.homeSourceId = id;
  save(SETTINGS_KEY, settings);
}
export function setContentMode(mode: SourceType) {
  settings.contentMode = mode;
  save(SETTINGS_KEY, settings);
}
export function homeSourceIdFor(mode: SourceType): string {
  return mode === "novel" ? settings.novelHomeSourceId : settings.homeSourceId;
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

/* ---------- 每本独立阅读设置 ----------
 * 按 sourceId:mangaId 存覆盖项（模式/方向/页间距/背景/滤镜），
 * 阅读器内开启后该书的这些项与全局设置脱钩；清除后回退全局。
 * 其余阅读设置（点按区、预加载、自动滚动等）仍走全局，不按书记。 */
export type BookReaderSettings = Partial<
  Pick<
    AppSettings,
    | "readerMode"
    | "pageDirection"
    | "pageGap"
    | "readerBg"
    | "readerBrightness"
    | "readerContrast"
    | "readerGrayscale"
    | "readerEyeCare"
    | "readerInvert"
    | "nightShade"
    | "imageEnhance"
    | "smartDark"
  >
>;

export const BOOK_READER_FIELDS = [
  "readerMode",
  "pageDirection",
  "pageGap",
  "readerBg",
  "readerBrightness",
  "readerContrast",
  "readerGrayscale",
  "readerEyeCare",
  "readerInvert",
  "nightShade",
  "imageEnhance",
  "smartDark",
] as const satisfies readonly (keyof BookReaderSettings)[];

const BOOK_READER_KEY = "manga-reader:book-reader-settings";

export function sanitizeBookReaderSettings(
  raw: unknown,
): Record<string, BookReaderSettings> {
  const out: Record<string, BookReaderSettings> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const clean = sanitizeSettings(value as Partial<AppSettings>);
    const picked: Record<string, unknown> = {};
    for (const f of BOOK_READER_FIELDS) {
      if (clean[f] !== undefined) picked[f] = clean[f];
    }
    if (Object.keys(picked).length) out[key] = picked as BookReaderSettings;
  }
  return out;
}

export const bookReaderSettings = reactive<Record<string, BookReaderSettings>>(
  sanitizeBookReaderSettings(load<unknown>(BOOK_READER_KEY, {})),
);

export function getBookReaderSettings(
  sourceId: string,
  mangaId: string,
): BookReaderSettings | undefined {
  return bookReaderSettings[progressKey(sourceId, mangaId)];
}

/** 写入/合并本书覆盖项（只接受 BOOK_READER_FIELDS 内的合法值）。 */
export function setBookReaderSettings(
  sourceId: string,
  mangaId: string,
  patch: BookReaderSettings,
) {
  const key = progressKey(sourceId, mangaId);
  const merged = sanitizeBookReaderSettings({
    [key]: { ...bookReaderSettings[key], ...patch },
  })[key];
  if (merged) bookReaderSettings[key] = merged;
  else delete bookReaderSettings[key];
  save(BOOK_READER_KEY, bookReaderSettings);
}

/** 清除本书独立设置，回到全局设置。 */
export function clearBookReaderSettings(sourceId: string, mangaId: string) {
  delete bookReaderSettings[progressKey(sourceId, mangaId)];
  save(BOOK_READER_KEY, bookReaderSettings);
}

/** 备份恢复：整体替换每本独立设置。 */
export function replaceBookReaderSettings(
  all: Record<string, BookReaderSettings>,
) {
  const clean = sanitizeBookReaderSettings(all);
  for (const k of Object.keys(bookReaderSettings)) delete bookReaderSettings[k];
  Object.assign(bookReaderSettings, clean);
  save(BOOK_READER_KEY, bookReaderSettings);
}
