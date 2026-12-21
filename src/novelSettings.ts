import { reactive, watch } from "vue";

/**
 * 小说阅读设置：与漫画阅读设置（store.ts 的 AppSettings / manga-reader:settings）
 * 完全分开——独立类型、独立存储 key、独立默认值，互不共用字段。
 * 设置页「小说阅读设置」与小说阅读器内排版弹层共用这一份状态。
 */
export interface NovelReaderSettings {
  /** 字号 px */
  fontSize: number;
  /** 行距倍数 */
  lineHeight: number;
  /** 段距 em */
  paraGap: number;
  /** 首行缩进两字 */
  indent: boolean;
  /** 背景色（NOVEL_BGS 之一的 bg 值） */
  bg: string;
  /** 阅读模式：滚动 / 翻页（与漫画 readerMode 无关） */
  mode: "scroll" | "page";
  letterSpacing: number;
  fontWeight: number;
  /** 亮度遮罩 0-80（越大越暗） */
  brightnessShade: number;
  animation: "cover" | "slide" | "simulation" | "scroll" | "none";
  autoSpeed: number;
}

export const NOVEL_SETTINGS_KEY = "manga-reader:novel-reader";

export const NOVEL_BGS = [
  { name: "米纸", bg: "#f7f1e3", fg: "#33302a" },
  { name: "纯白", bg: "#ffffff", fg: "#1c1c1e" },
  { name: "护眼", bg: "#dcead8", fg: "#2c3a2c" },
  { name: "夜间", bg: "#16181d", fg: "#b8bcc4" },
] as const;

export const NOVEL_DEFAULTS: NovelReaderSettings = {
  fontSize: 19,
  lineHeight: 1.75,
  paraGap: 0.5,
  indent: true,
  bg: NOVEL_BGS[0].bg,
  mode: "page",
  letterSpacing: 0,
  fontWeight: 400,
  brightnessShade: 0,
  animation: "cover",
  autoSpeed: 40,
};

function clamp(n: unknown, min: number, max: number, fallback: number): number {
  const v = typeof n === "number" ? n : Number(n);
  return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

/** 只保留小说自己的字段并钳制范围；混入的漫画字段一律丢弃 */
export function sanitizeNovelSettings(raw: unknown): NovelReaderSettings {
  const src = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    fontSize: clamp(src.fontSize, 15, 28, NOVEL_DEFAULTS.fontSize),
    lineHeight: clamp(src.lineHeight, 1.3, 2.3, NOVEL_DEFAULTS.lineHeight),
    paraGap: clamp(src.paraGap, 0, 2, NOVEL_DEFAULTS.paraGap),
    indent: typeof src.indent === "boolean" ? src.indent : NOVEL_DEFAULTS.indent,
    bg: NOVEL_BGS.some((b) => b.bg === src.bg) ? (src.bg as string) : NOVEL_DEFAULTS.bg,
    mode: src.animation ? (src.animation === "scroll" ? "scroll" : "page") : (src.mode === "page" ? "page" : "scroll"),
    letterSpacing: clamp(src.letterSpacing, 0, 4, 0),
    fontWeight: clamp(src.fontWeight, 300, 700, 400),
    brightnessShade: clamp(src.brightnessShade, 0, 80, 0),
    animation: ["cover","slide","simulation","scroll","none"].includes(src.animation as string)
      ? src.animation as NovelReaderSettings["animation"]
      : (src.mode === "scroll" ? "scroll" : "cover"),
    autoSpeed: clamp(src.autoSpeed, 10, 120, 40),
  };
}

function load(): NovelReaderSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(NOVEL_SETTINGS_KEY) ?? "{}");
    // 旧默认段距 0.9 太疏（参考图 0.5），只迁移一次
    if (raw && raw.paraGap === 0.9 && !localStorage.getItem(NOVEL_SETTINGS_KEY + ":para05")) {
      raw.paraGap = 0.5;
      localStorage.setItem(NOVEL_SETTINGS_KEY + ":para05", "1");
    }
    return sanitizeNovelSettings(raw);
  } catch {
    return { ...NOVEL_DEFAULTS };
  }
}

export const novelSettings = reactive<NovelReaderSettings>(load());

watch(
  novelSettings,
  (v) => {
    try { localStorage.setItem(NOVEL_SETTINGS_KEY, JSON.stringify({ ...v })); } catch { /* 忽略 */ }
  },
  { deep: true },
);

export function updateNovelSettings(patch: Partial<NovelReaderSettings>) {
  Object.assign(novelSettings, sanitizeNovelSettings({ ...novelSettings, ...patch }));
}

export function resetNovelSettings() {
  Object.assign(novelSettings, { ...NOVEL_DEFAULTS });
}

export function novelTheme() {
  return NOVEL_BGS.find((b) => b.bg === novelSettings.bg) ?? NOVEL_BGS[0];
}
