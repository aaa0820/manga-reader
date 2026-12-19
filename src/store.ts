import { reactive } from "vue";
import type { ReadingProgress, ShelfItem } from "./types";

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
});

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
  store.progress[progressKey(p.sourceId, p.mangaId)] = {
    ...p,
    updatedAt: Date.now(),
  };
  save(PROGRESS_KEY, store.progress);
}

/* ---------- 应用设置（主题 / 首页源） ---------- */

export interface AppSettings {
  theme: "light" | "dark";
  /** 首页展示哪个源的发现页；空 = 第一个有 explore 的源 */
  homeSourceId: string;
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

export const settings = reactive<AppSettings>({
  theme: "light",
  homeSourceId: "",
  readerMode: legacyReaderMode ?? "scroll",
  pageDirection: "ltr",
  tapToTurn: true,
  pageGap: 0,
  preloadPages: 3,
  keepScreenOn: true,
  volumeKeyTurn: true,
  ...load<Partial<AppSettings>>(SETTINGS_KEY, {}),
});

export function updateSettings(patch: Partial<AppSettings>) {
  Object.assign(settings, patch);
  save(SETTINGS_KEY, settings);
}

export function applyTheme() {
  document.documentElement.dataset.theme = settings.theme;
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
