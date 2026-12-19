import { ref } from "vue";
import type { MangaSource } from "../types";
import { mangadexSource } from "./mangadex";
import { mockSource } from "./mock";
import { customSources } from "./venera";

/** 内置演示源 + 用户添加的 Venera 源（启用中的）。软件本身不带漫画内容。 */
export const builtinSources: MangaSource[] = [mangadexSource, mockSource];

/** 源列表变化时自增，界面据此刷新 */
export const sourcesVersion = ref(0);
export function bumpSources() { sourcesVersion.value++; }

/* ---------- 置顶 / 内置源启停（本地持久化） ---------- */

const PIN_KEY = "manga-reader.pinned-sources.v1";
const DISABLED_BUILTIN_KEY = "manga-reader.disabled-builtin-sources.v1";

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
/** 置顶源 id（按置顶先后排序）；插件源 id 形如 venera:<key>，内置源为其 id */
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

let disabledBuiltinCache: string[] | null = null;
function disabledBuiltinIds(): string[] {
  if (!disabledBuiltinCache) disabledBuiltinCache = loadIdList(DISABLED_BUILTIN_KEY);
  return disabledBuiltinCache;
}
export function isBuiltinEnabled(id: string): boolean {
  return !disabledBuiltinIds().includes(id);
}
export function setBuiltinEnabled(id: string, enabled: boolean) {
  const list = disabledBuiltinIds().filter((x) => x !== id);
  if (!enabled) list.push(id);
  disabledBuiltinCache = list;
  saveIdList(DISABLED_BUILTIN_KEY, list);
  bumpSources();
}

/** 启用中的源：置顶排前（按置顶顺序），其余保持内置→插件的原顺序 */
export function listSources(): MangaSource[] {
  void sourcesVersion.value;
  const all = [
    ...builtinSources.filter((s) => isBuiltinEnabled(s.id)),
    ...customSources(),
  ];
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
  const source = listSources().find((s) => s.id === id);
  if (!source) throw new Error(`未知的漫画源：${id}（可能已被删除或停用）`);
  return source;
}
