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
  animation: "cover" | "micro" | "slide" | "simulation" | "scroll" | "none";
  autoSpeed: number;
  /** 阅读设置页（与界面排版分开） */
  keepAwake: boolean;
  volumeKeys: boolean;
  justify: boolean;
  showBrightness: boolean;
  longPressSelect: boolean;
  clickTurn: boolean;
  showSubbar: boolean;
  swipeThreshold: number;
  menuOpacity: number;
  animSpeed: "fast" | "standard" | "slow" | "elegant";
  orientation: "auto" | "portrait" | "landscape";
  /** 沉浸式：菜单隐藏时藏状态栏（默认开，照 Legado） */
  hideStatusBar: boolean;
  /** 沉浸式：菜单隐藏时藏导航栏（默认开） */
  hideNavBar: boolean;
  /** 朗读引擎：空=系统默认引擎，包名=指定系统引擎，http:<id>=在线引擎（Legado HttpTTS） */
  ttsEngine: string;
  /** 朗读：发音人名称（空=引擎默认/中文优先） */
  ttsVoice: string;
  /** 朗读语速 0.5-2 */
  ttsRate: number;
  /** 朗读音调 0.5-2 */
  ttsPitch: number;
  /** 朗读完一章自动下一章 */
  ttsAutoNext: boolean;
  /** 朗读设置（照 Legado）：忽略音频焦点，允许与其他应用同时播放 */
  ttsIgnoreAudioFocus: boolean;
  /** 来电期间暂停朗读（需读取手机状态权限） */
  ttsPauseOnCall: boolean;
  /** 朗读服务唤醒锁 */
  ttsWakeLock: boolean;
  /** 媒体按钮：上一首/下一首=上一段/下一段，双击下一首=下一章 */
  ttsMediaButtons: boolean;
  /** 按页朗读：读完当前页再翻页（关=按段跟随） */
  ttsByPage: boolean;
  /** 朗读悬浮窗（需悬浮窗权限） */
  ttsFloating: boolean;
  /** 流式播放音频（仅在线引擎有效，边下边播；关=整段下完再播） */
  ttsStream: boolean;
  /** 跟随系统语速（Legado ttsFollowSys 默认开：不覆盖系统 TTS 语速/音调） */
  ttsFollowSys: boolean;
  /** 正文字体：系统 / 宋体 / 导入字体 */
  fontFamily: "system" | "serif" | "custom";
  /** 导入字体名（文件存 IndexedDB，见 novelFont.ts） */
  customFontName: string;
  /** 正文左右边距 px */
  margin: number;
  /** 页眉（章节名+时钟） */
  showHeader: boolean;
  /** 页脚（进度+页码） */
  showFooter: boolean;
  /** 读本章时后台缓存下一章正文 */
  autoCacheNext: boolean;
  /** 阅读背景：预设色 / 自定义背景图（图存 IndexedDB，见 novelBg.ts，不进备份） */
  bgMode: "preset" | "image";
  /** 自定义背景图名 */
  bgImageName: string;
  /** 背景图平均亮度 0-1（文字颜色自动适配用） */
  bgLuminance: number;
  /** 背景图遮罩强度 0-80（越大文字越好读、图越淡） */
  bgDim: number;
  /** 背景图上文字颜色：自动按亮度 / 深色 / 浅色 */
  bgText: "auto" | "dark" | "light";
  /** 长按选字菜单隐藏项（逗号分隔 key，照 Legado 菜单配置；空=全显示） */
  selMenuHidden: string;
  /** 自动亮度（照 Legado brightnessAuto 默认开）：开=跟随系统、不加遮罩，亮度滑杆禁用 */
  brightnessAuto: boolean;
  /** 共用布局（照 Legado shareLayout）：开=所有背景同一布局，关=每个背景单独记布局 */
  shareLayout: boolean;
  /** 首行缩进字数 0-4（Legado paragraphIndentCount，默认 2） */
  indentChars: number;
  /** 朗读定时（照 MD3 ReadAloudTimerSheet）：按分钟 / 按章节，0=关闭 */
  ttsTimerMode: "minute" | "chapter";
  ttsTimerMinutes: number;
  ttsTimerChapters: number;
  ttsTimerFinishChapter: boolean;
  /** 多角色朗读（照 MD3 useMultiSpeaker/multiRoleCast 简化版）：对话句用对话发音人 */
  ttsMultiRole: boolean;
  ttsDialogueVoice: string;
}

export const NOVEL_SETTINGS_KEY = "manga-reader:novel-reader";

export const NOVEL_BGS = [
  { name: "米纸", bg: "#f7f1e3", fg: "#33302a" },
  { name: "纯白", bg: "#ffffff", fg: "#1c1c1e" },
  { name: "护眼", bg: "#dcead8", fg: "#2c3a2c" },
  { name: "浅蓝", bg: "#e3ecf7", fg: "#2b3644" },
  { name: "浅粉", bg: "#f9e8e4", fg: "#42302c" },
  { name: "羊皮", bg: "#efe0c0", fg: "#3d3220" },
  { name: "夜间", bg: "#16181d", fg: "#b8bcc4" },
] as const;

/** 夜间预设（菜单「夜间」开关与背景图变暗都以它为准） */
export const NOVEL_NIGHT_BG = "#16181d";

export const NOVEL_DEFAULTS: NovelReaderSettings = {
  fontSize: 20,
  lineHeight: 1.6,
  paraGap: 0.5,
  indent: true,
  bg: NOVEL_BGS[0].bg,
  mode: "page",
  letterSpacing: 0,
  fontWeight: 400,
  brightnessShade: 0,
  animation: "cover",
  autoSpeed: 40,
  keepAwake: false,
  volumeKeys: true,
  justify: true,
  showBrightness: true,
  longPressSelect: true,
  clickTurn: true,
  showSubbar: true,
  swipeThreshold: 26,
  menuOpacity: 100,
  animSpeed: "standard",
  orientation: "auto",
  hideStatusBar: true,
  hideNavBar: true,
  ttsEngine: "",
  ttsVoice: "",
  ttsRate: 1,
  ttsPitch: 1,
  ttsAutoNext: true,
  ttsIgnoreAudioFocus: false,
  ttsPauseOnCall: false,
  ttsWakeLock: false,
  ttsMediaButtons: true,
  ttsByPage: false,
  ttsFloating: false,
  ttsStream: false,
  ttsFollowSys: true,
  fontFamily: "system",
  customFontName: "",
  margin: 18,
  showHeader: true,
  showFooter: true,
  autoCacheNext: false,
  bgMode: "preset",
  bgImageName: "",
  bgLuminance: 0.5,
  bgDim: 35,
  bgText: "auto",
  selMenuHidden: "",
  brightnessAuto: true,
  shareLayout: false,
  indentChars: 2,
  ttsTimerMode: "minute",
  ttsTimerMinutes: 0,
  ttsTimerChapters: 0,
  ttsTimerFinishChapter: false,
  ttsMultiRole: false,
  ttsDialogueVoice: "",
};

function clamp(n: unknown, min: number, max: number, fallback: number): number {
  const v = typeof n === "number" ? n : Number(n);
  return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

/** 只保留小说自己的字段并钳制范围；混入的漫画字段一律丢弃 */
export function sanitizeNovelSettings(raw: unknown): NovelReaderSettings {
  const src = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    fontSize: clamp(src.fontSize, 12, 32, NOVEL_DEFAULTS.fontSize),
    lineHeight: clamp(src.lineHeight, 1.3, 2.3, NOVEL_DEFAULTS.lineHeight),
    paraGap: clamp(src.paraGap, 0, 2, NOVEL_DEFAULTS.paraGap),
    indent: typeof src.indent === "boolean" ? src.indent : NOVEL_DEFAULTS.indent,
    bg: NOVEL_BGS.some((b) => b.bg === src.bg) ? (src.bg as string) : NOVEL_DEFAULTS.bg,
    mode: src.animation ? (src.animation === "scroll" ? "scroll" : "page") : (src.mode === "scroll" ? "scroll" : "page"),
    letterSpacing: clamp(src.letterSpacing, -1, 2, 0),
    fontWeight: clamp(src.fontWeight, 100, 900, 400),
    brightnessShade: clamp(src.brightnessShade, 0, 80, 0),
    animation: ["cover","micro","slide","simulation","scroll","none"].includes(src.animation as string)
      ? src.animation as NovelReaderSettings["animation"]
      : (src.mode === "scroll" ? "scroll" : "cover"),
    autoSpeed: clamp(src.autoSpeed, 10, 120, 40),
    keepAwake: src.keepAwake === true,
    volumeKeys: src.volumeKeys !== false,
    justify: src.justify !== false,
    showBrightness: src.showBrightness !== false,
    longPressSelect: src.longPressSelect !== false,
    clickTurn: src.clickTurn !== false,
    showSubbar: src.showSubbar !== false,
    swipeThreshold: clamp(src.swipeThreshold, 10, 80, 26),
    menuOpacity: clamp(src.menuOpacity, 60, 100, 100),
    animSpeed: ["fast","standard","slow","elegant"].includes(src.animSpeed as string) ? src.animSpeed as NovelReaderSettings["animSpeed"] : "standard",
    orientation: ["auto","portrait","landscape"].includes(src.orientation as string) ? src.orientation as NovelReaderSettings["orientation"] : "auto",
    hideStatusBar: src.hideStatusBar !== false,
    hideNavBar: src.hideNavBar !== false,
    ttsEngine: typeof src.ttsEngine === "string" ? src.ttsEngine : "",
    ttsVoice: typeof src.ttsVoice === "string" ? src.ttsVoice : "",
    ttsRate: clamp(src.ttsRate, 0.5, 2, 1),
    ttsPitch: clamp(src.ttsPitch, 0.5, 2, 1),
    ttsAutoNext: src.ttsAutoNext !== false,
    ttsIgnoreAudioFocus: src.ttsIgnoreAudioFocus === true,
    ttsPauseOnCall: src.ttsPauseOnCall === true,
    ttsWakeLock: src.ttsWakeLock === true,
    ttsMediaButtons: src.ttsMediaButtons !== false,
    ttsByPage: src.ttsByPage === true,
    ttsFloating: src.ttsFloating === true,
    ttsStream: src.ttsStream === true,
    ttsFollowSys: src.ttsFollowSys !== false,
    fontFamily: ["system", "serif", "custom"].includes(src.fontFamily as string)
      ? src.fontFamily as NovelReaderSettings["fontFamily"] : "system",
    customFontName: typeof src.customFontName === "string" ? src.customFontName.slice(0, 80) : "",
    margin: clamp(src.margin, 8, 40, 18),
    showHeader: src.showHeader !== false,
    showFooter: src.showFooter !== false,
    autoCacheNext: src.autoCacheNext === true,
    bgMode: src.bgMode === "image" ? "image" : "preset",
    bgImageName: typeof src.bgImageName === "string" ? src.bgImageName.slice(0, 40) : "",
    bgLuminance: clamp(src.bgLuminance, 0, 1, 0.5),
    bgDim: clamp(src.bgDim, 0, 80, 35),
    bgText: ["auto", "dark", "light"].includes(src.bgText as string)
      ? src.bgText as NovelReaderSettings["bgText"] : "auto",
    selMenuHidden: typeof src.selMenuHidden === "string" ? src.selMenuHidden.slice(0, 120) : "",
    // 老用户已手动调过亮度遮罩的，迁移为手动（不突然变自动）
    brightnessAuto: typeof src.brightnessAuto === "boolean" ? src.brightnessAuto
      : !(typeof src.brightnessShade === "number" && src.brightnessShade > 0),
    shareLayout: src.shareLayout === true,
    indentChars: clamp(src.indentChars, 0, 4, typeof src.indent === "boolean" && !src.indent ? 0 : 2),
    ttsTimerMode: src.ttsTimerMode === "chapter" ? "chapter" : "minute",
    ttsTimerMinutes: clamp(src.ttsTimerMinutes, 0, 300, 0),
    ttsTimerChapters: clamp(src.ttsTimerChapters, 0, 50, 0),
    ttsTimerFinishChapter: src.ttsTimerFinishChapter === true,
    ttsMultiRole: src.ttsMultiRole === true,
    ttsDialogueVoice: typeof src.ttsDialogueVoice === "string" ? src.ttsDialogueVoice.slice(0, 120) : "",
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
    // 旧默认行高 1.75 太疏（Legado 约 1.5、Readest CJK 1.6），只迁移一次
    if (raw && raw.lineHeight === 1.75 && !localStorage.getItem(NOVEL_SETTINGS_KEY + ":lh16")) {
      raw.lineHeight = 1.6;
      localStorage.setItem(NOVEL_SETTINGS_KEY + ":lh16", "1");
    }
    // 旧版朗读会自动把默认引擎包名和挑中的中文发音人（如 bdotts_4154）写进设置，
    // 残留后即使界面选「系统默认」也仍用那个发音人，声音和阅读对不上。
    // Legado 从不指定引擎包名/发音人/音调、ttsFollowSys 默认开：一次性清回该默认
    // （在线引擎 http: 保留），之后用户手动选的引擎/发音人正常持久化不再清。
    if (raw && !localStorage.getItem(NOVEL_SETTINGS_KEY + ":tts-legado1")) {
      if (typeof raw.ttsEngine === "string" && !raw.ttsEngine.startsWith("http:")) raw.ttsEngine = "";
      raw.ttsVoice = "";
      raw.ttsDialogueVoice = "";
      raw.ttsMultiRole = false;
      raw.ttsFollowSys = true;
      raw.ttsRate = 1;
      raw.ttsPitch = 1;
      localStorage.setItem(NOVEL_SETTINGS_KEY + ":tts-legado1", "1");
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
  const next = { ...novelSettings, ...patch };
  if (patch.indentChars !== undefined) next.indent = patch.indentChars > 0;
  else if (patch.indent !== undefined) next.indentChars = patch.indent ? 2 : 0;
  Object.assign(novelSettings, sanitizeNovelSettings(next));
}

/** 共用布局关时：每个背景单独记排版布局（照 Legado shareLayout 语义） */
const LAYOUT_FIELDS = ["fontSize", "letterSpacing", "lineHeight", "paraGap", "fontWeight", "margin", "indentChars"] as const;
const LAYOUT_KEY = "manga-reader:novel-layout-by-bg";
export function switchNovelBg(bg: string) {
  const old = novelSettings.bg;
  if (old === bg) { updateNovelSettings({ bg, bgMode: "preset" }); return; }
  if (!novelSettings.shareLayout) {
    try {
      const map = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}") as Record<string, Record<string, number>>;
      map[old] = Object.fromEntries(LAYOUT_FIELDS.map((k) => [k, novelSettings[k]]));
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(map));
      const saved = map[bg];
      updateNovelSettings({ bg, bgMode: "preset", ...(saved ?? {}) });
      return;
    } catch { /* 存不下就只切背景 */ }
  }
  updateNovelSettings({ bg, bgMode: "preset" });
}

export function resetNovelSettings() {
  Object.assign(novelSettings, { ...NOVEL_DEFAULTS });
}

export function novelTheme() {
  return NOVEL_BGS.find((b) => b.bg === novelSettings.bg) ?? NOVEL_BGS[0];
}

/**
 * 阅读页有效配色：预设模式用预设色；背景图模式文字按 bgText/亮度适配，
 * 夜间预设 + 背景图时背景额外变暗、文字强制浅色（夜间优先）。
 */
export function novelEffectiveTheme(hasImage: boolean) {
  const preset = novelTheme();
  const night = preset.bg === NOVEL_NIGHT_BG;
  if (novelSettings.bgMode !== "image" || !hasImage) {
    return { bg: preset.bg, fg: preset.fg, image: false, night, dim: 0, mask: "#000000" };
  }
  const darkText = night ? false
    : novelSettings.bgText === "dark" ? true
    : novelSettings.bgText === "light" ? false
    : novelSettings.bgLuminance > 0.55;
  return {
    bg: preset.bg,
    fg: darkText ? "#23201b" : "#f2f0ea",
    image: true,
    night,
    dim: Math.min(85, novelSettings.bgDim + (night ? 45 : 0)),
    mask: darkText ? "#ffffff" : "#000000",
  };
}

/** 正文字体栈（DOM 与 canvas 测宽/绘制共用，保证分页一致） */
export function novelFontStack(): string {
  if (novelSettings.fontFamily === "custom" && novelSettings.customFontName) {
    return `"MangaReaderCustomFont", "Noto Sans SC", sans-serif`;
  }
  if (novelSettings.fontFamily === "serif") {
    return `"Noto Serif SC", "Songti SC", "STSong", serif`;
  }
  return `-apple-system, Roboto, "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif`;
}
