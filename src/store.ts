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
}

export const settings = reactive<AppSettings>({
  theme: "light",
  homeSourceId: "",
  ...load<Partial<AppSettings>>(SETTINGS_KEY, {}),
});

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
