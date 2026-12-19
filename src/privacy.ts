import { settings } from "./store";
import type { MangaSummary } from "./types";

/**
 * 屏蔽与隐私判定（首页/搜索共用）：
 * - 关键词屏蔽：标题/作者/状态/标签命中任一屏蔽词即隐藏（不区分大小写、子串匹配）
 * - NSFW 安全模式：成人内容（源标记成人、条目 adult 标记、或标签/状态含成人词）
 *   按设置模糊封面或直接隐藏。书架/历史是用户自己收藏的，不在此过滤
 *   （书架隐私走隐藏分类）。
 */

type Blockable = Pick<MangaSummary, "title" | "author" | "status" | "tags" | "adult">;

const ADULT_WORDS = [
  "nsfw", "adult", "r18", "r-18", "18+", "成人", "限制级", "里番", "本子", "h漫",
];

function haystack(m: Blockable): string {
  return [m.title, m.author ?? "", m.status ?? "", ...(m.tags ?? [])]
    .join(" ")
    .toLowerCase();
}

/** 命中用户屏蔽词（标题/作者/状态/标签） */
export function isBlocked(m: Blockable): boolean {
  const words = settings.blockedKeywords;
  if (!words.length) return false;
  const hay = haystack(m);
  return words.some((w) => w && hay.includes(w.toLowerCase()));
}

/** 成人内容判定：源标记 / 条目标记 / 标签状态含成人词（标题不参与，避免误伤） */
export function isAdultContent(m: Blockable, sourceAdult?: boolean): boolean {
  if (sourceAdult || m.adult) return true;
  const hay = [m.status ?? "", ...(m.tags ?? [])].join(" ").toLowerCase();
  return ADULT_WORDS.some((w) => hay.includes(w));
}

/** 安全模式下是否直接隐藏（屏蔽词命中，或成人内容且模式=隐藏） */
export function isHiddenByPrivacy(m: Blockable, sourceAdult?: boolean): boolean {
  if (isBlocked(m)) return true;
  return settings.nsfwSafeMode === "hide" && isAdultContent(m, sourceAdult);
}

/** 安全模式下封面是否模糊（模式=模糊且成人内容） */
export function coverBlurred(m: Blockable, sourceAdult?: boolean): boolean {
  return settings.nsfwSafeMode === "blur" && isAdultContent(m, sourceAdult);
}

/** 过滤列表，返回可见项与被隐藏数量（界面提示「已隐藏 N 本」用） */
export function filterByPrivacy<T extends Blockable>(
  items: T[],
  sourceAdult?: boolean,
): { visible: T[]; hiddenCount: number } {
  const visible = items.filter((m) => !isHiddenByPrivacy(m, sourceAdult));
  return { visible, hiddenCount: items.length - visible.length };
}
