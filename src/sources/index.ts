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

/* ---------- 自定义顺序（源管理拖拽排序，漫画/小说共用一份 id 顺序） ----------
 * 此前有「置顶」与添加顺序两套排序，容易打架；现统一为纯自定义顺序：
 * 旧置顶源按置顶先后迁移到最前，之后拖到哪算哪。首页切源弹层、
 * 快捷面板源卡、聚合搜索、最新混排都走 listSources，自动按此顺序。
 * 新装源不在顺序表里，排末尾；更新源 id 不变，顺序不丢；卸载时清理。 */

const PIN_KEY = "manga-reader.pinned-sources.v1";
const ORDER_KEY = "manga-reader.source-order.v1";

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

let orderCache: string[] | null = null;
/** 自定义顺序 id 列表（venera:<key>）；首次读取时把旧置顶迁移到最前 */
export function sourceOrderIds(): string[] {
  if (!orderCache) {
    orderCache = loadIdList(ORDER_KEY);
    if (!orderCache.length) {
      const pinned = loadIdList(PIN_KEY);
      if (pinned.length) {
        orderCache = pinned;
        saveIdList(ORDER_KEY, orderCache);
      }
    }
  }
  return orderCache;
}

/** 保存新顺序（拖拽落位/移到最前时调用） */
export function setSourceOrder(ids: string[]) {
  orderCache = [...new Set(ids)];
  saveIdList(ORDER_KEY, orderCache);
  bumpSources();
}

/** 卸载源时从顺序表清理 */
export function removeFromSourceOrder(id: string) {
  if (!sourceOrderIds().includes(id)) return;
  orderCache = orderCache!.filter((x) => x !== id);
  saveIdList(ORDER_KEY, orderCache);
  bumpSources();
}

/** 按自定义顺序排序；不在表里的（新装源）排末尾并保持原相对顺序 */
export function sortBySourceOrder<T extends { id: string }>(list: T[]): T[] {
  const order = sourceOrderIds();
  if (!order.length) return list;
  const rank = (id: string) => {
    const i = order.indexOf(id);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  return list
    .map((x, i) => ({ x, i }))
    .sort((a, b) => rank(a.x.id) - rank(b.x.id) || a.i - b.i)
    .map(({ x }) => x);
}

/* 旧置顶接口保留给备份兼容：导出顺序表，导入旧备份的置顶则排到最前 */
export function pinnedSourceIds(): string[] {
  return sourceOrderIds();
}
export function isPinnedSource(_id: string): boolean {
  return false;
}
export function togglePinnedSource(_id: string): boolean {
  return false;
}
export function replacePinnedSources(ids: string[]) {
  const rest = sourceOrderIds().filter((id) => !ids.includes(id));
  setSourceOrder([...ids, ...rest]);
}

/** 启用中的插件源，按自定义顺序 */
export function listSources(type?: SourceType): MangaSource[] {
  void sourcesVersion.value;
  const all = customSources().filter((s) => !type || (s.type ?? "comic") === type);
  return sortBySourceOrder(all);
}

/* 书源分组/校验工具（实现在 ../sourceCheck，这里增量转发方便统一从 sources 取） */
export {
  UNGROUPED, displayGroupsOf, sourceGroupsOf,
  type CheckStatus, type SourceCheckResult,
} from "../sourceCheck";

export function getSource(id: string): MangaSource {
  // 本地漫画伪源：不进 listSources（首页/搜索/源管理不出现），
  // 但详情/阅读器/历史/书架按 sourceId 取源时能拿到它
  if (id === LOCAL_SOURCE_ID) return localSource;
  const source = listSources().find((s) => s.id === id);
  if (!source) throw new Error(`未知的漫画源：${id}（可能已被删除或停用）`);
  return source;
}
