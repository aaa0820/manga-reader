import { ref } from "vue";
import type { MangaSource, SourceType } from "../types";
import { customSources } from "./venera";
import { LOCAL_SOURCE_ID, localSource } from "../local";

/**
 * 漫画源注册表：软件本身不带任何源与漫画内容，
 * 只有用户在插件仓库/源管理里自行添加的 JS 插件源（启用中的）。
 */

/** 源列表变化时自增，界面据此刷新 */
export const sourcesVersion = ref(0);
export function bumpSources() { sourcesVersion.value++; }

/* ---------- 置顶（本地持久化） ---------- */

const PIN_KEY = "manga-reader.pinned-sources.v1";

function loadIdList(key: string): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown;
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function saveIdList(key: string, list: string[]) {
  try { localStorage.setItem(key, JSON.stringify(list)); } catch { /* 存储不可用时仅本次生效 */ }
}

let pinnedCache: string[] | null = null;
/** 置顶源 id（按置顶先后排序）；插件源 id 形如 venera:<key> */
export function pinnedSourceIds(): string[] {
  if (!pinnedCache) pinnedCache = loadIdList(PIN_KEY);
  return pinnedCache;
}
export function isPinnedSource(id: string): boolean {
  return pinnedSourceIds().includes(id);
}
/** 切换置顶，返回切换后是否置顶 */
export function togglePinnedSource(id: string): boolean {
  const list = [...pinnedSourceIds()];
  const i = list.indexOf(id);
  if (i >= 0) list.splice(i, 1);
  else list.push(id);
  pinnedCache = list;
  saveIdList(PIN_KEY, list);
  bumpSources();
  return i < 0;
}

/** 备份恢复用：整体替换置顶列表 */
export function replacePinnedSources(ids: string[]) {
  pinnedCache = [...ids];
  saveIdList(PIN_KEY, pinnedCache);
}

/** 启用中的插件源：置顶排前（按置顶顺序），其余保持添加顺序 */
export function listSources(type?: SourceType): MangaSource[] {
  void sourcesVersion.value;
  const all = customSources().filter((s) => !type || (s.type ?? "comic") === type);
  const pinned = pinnedSourceIds();
  if (!pinned.length) return all;
  const rank = (id: string) => {
    const i = pinned.indexOf(id);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  return all
    .map((s, i) => ({ s, i }))
    .sort((a, b) => rank(a.s.id) - rank(b.s.id) || a.i - b.i)
    .map((x) => x.s);
}

export function getSource(id: string): MangaSource {
  // 本地漫画伪源：不进 listSources（首页/搜索/源管理不出现），
  // 但详情/阅读器/历史/书架按 sourceId 取源时能拿到它
  if (id === LOCAL_SOURCE_ID) return localSource;
  const source = listSources().find((s) => s.id === id);
  if (!source) throw new Error(`未知的漫画源：${id}（可能已被删除或停用）`);
  return source;
}
