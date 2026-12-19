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
  accent: "wulan",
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
