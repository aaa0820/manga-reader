import { reactive } from "vue";

/**
 * 首次打开介绍与声明。
 *
 * 本模块必须在 main.ts 里第一个 import：在其它模块往 localStorage
 * 写任何东西（设置落盘、迁移标记等）之前，先快照判断是不是全新安装。
 * - 已确认过（标记在）：不弹；
 * - 老用户升级（本地已有书架/源/设置等痕迹）：不弹，静默补标记；
 * - 全新安装：弹全屏介绍页，勾选已阅读声明后点「开始使用」才进 App。
 * 「我的 → 关于 → 介绍与声明」可随时重看（review 模式，可关闭）。
 */

export const WELCOME_KEY = "manga-reader:welcome-accepted.v1";

/** 启动时自动写入、不算「用过」的键（迁移标记、设备 id 等） */
const AUTO_KEYS = new Set([
  "manga-reader:novel-reader:tts-legado1",
  "manga-reader:novel-reader:para05",
  "manga-reader:novel-reader:lh16",
  "manga-reader:legado-android-id",
]);

function isMeaningful(raw: string | null): boolean {
  if (!raw) return false;
  const v = raw.trim();
  return v !== "" && v !== "[]" && v !== "{}" && v !== "null" && v !== "false" && v !== "0";
}

/** 本地是否已有使用痕迹（书架/源/设置/进度/统计等任意一份非空数据） */
function hasExistingData(): boolean {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || key === WELCOME_KEY || AUTO_KEYS.has(key)) continue;
      if (!key.startsWith("manga-reader")) continue;
      if (isMeaningful(localStorage.getItem(key))) return true;
    }
  } catch {
    /* 存储不可用时按老用户处理，不挡路 */
    return true;
  }
  return false;
}

function readAccepted(): boolean {
  try {
    return isMeaningful(localStorage.getItem(WELCOME_KEY));
  } catch {
    return true;
  }
}

function persistAccepted() {
  try {
    localStorage.setItem(WELCOME_KEY, JSON.stringify({ at: Date.now() }));
  } catch {
    /* 存不下就下次再判断，不阻塞使用 */
  }
}

const accepted = readAccepted();
const legacyUser = !accepted && hasExistingData();
if (legacyUser) persistAccepted(); // 老用户升级不弹，补标记免得以后清了书架又弹

export const welcomeState = reactive({
  /** 是否显示介绍页（首启或从关于重看） */
  show: !accepted && !legacyUser,
  /** true=从关于里重看（可关闭、按钮是「关闭」）；false=首次打开（须勾选声明） */
  review: false,
});

/** 首次打开点「开始使用」：记标记，进 App，之后不再弹 */
export function acceptWelcome() {
  persistAccepted();
  welcomeState.show = false;
  welcomeState.review = false;
}

/** 关于里重看介绍与声明 */
export function openWelcomeReview() {
  welcomeState.review = true;
  welcomeState.show = true;
}

/** 重看模式关闭（首次打开不走这里，必须勾选后开始使用） */
export function closeWelcomeReview() {
  if (!welcomeState.review) return;
  welcomeState.show = false;
  welcomeState.review = false;
}
