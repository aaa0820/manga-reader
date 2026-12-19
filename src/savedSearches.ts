import { reactive } from "vue";

/**
 * 保存搜索：收藏关键词 + 搜索范围（全部源 / 某个源），
 * 搜索页点一下按原范围一键重搜。随备份/WebDAV 同步。
 */

/** 聚合搜索（全部源）的伪源 id，与 SearchView 共用 */
export const ALL_SEARCH_SOURCE_ID = "__all__";

export interface SavedSearch {
  id: string;
  keyword: string;
  /** ALL_SEARCH_SOURCE_ID = 全部源聚合搜；否则为具体源 id */
  sourceId: string;
  createdAt: number;
}

const KEY = "manga-reader:saved-searches";
const MAX = 100;

export function sanitizeSavedSearches(raw: unknown): SavedSearch[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedSearch[] = [];
  const seen = new Set<string>();
  for (const v of raw) {
    if (!v || typeof v !== "object") continue;
    const r = v as Record<string, unknown>;
    const keyword = typeof r.keyword === "string" ? r.keyword.trim() : "";
    const sourceId = typeof r.sourceId === "string" && r.sourceId ? r.sourceId : "";
    if (!keyword || !sourceId) continue;
    const dedupeKey = `${sourceId}\n${keyword.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({
      id: typeof r.id === "string" && r.id ? r.id : `ss-${out.length}-${keyword}`,
      keyword,
      sourceId,
      createdAt:
        typeof r.createdAt === "number" && Number.isFinite(r.createdAt)
          ? r.createdAt
          : 0,
    });
    if (out.length >= MAX) break;
  }
  return out;
}

function load(): SavedSearch[] {
  try {
    return sanitizeSavedSearches(JSON.parse(localStorage.getItem(KEY) ?? "[]"));
  } catch {
    return [];
  }
}

/** 已保存搜索（新保存的在前） */
export const savedSearches = reactive<SavedSearch[]>(load());

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(savedSearches));
  } catch {
    /* 存储不可用时仅本次生效 */
  }
}

export function findSavedSearch(
  keyword: string,
  sourceId: string,
): SavedSearch | undefined {
  const kw = keyword.trim().toLowerCase();
  return savedSearches.find(
    (s) => s.sourceId === sourceId && s.keyword.toLowerCase() === kw,
  );
}

export function isSearchSaved(keyword: string, sourceId: string): boolean {
  return !!findSavedSearch(keyword, sourceId);
}

/** 保存一条搜索；已存在同范围同词则不重复加。返回是否新增。 */
export function addSavedSearch(keyword: string, sourceId: string): boolean {
  const kw = keyword.trim();
  if (!kw || !sourceId || findSavedSearch(kw, sourceId)) return false;
  savedSearches.unshift({
    id: `ss-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    keyword: kw,
    sourceId,
    createdAt: Date.now(),
  });
  if (savedSearches.length > MAX) savedSearches.length = MAX;
  persist();
  return true;
}

export function removeSavedSearch(id: string) {
  const i = savedSearches.findIndex((s) => s.id === id);
  if (i < 0) return;
  savedSearches.splice(i, 1);
  persist();
}

/** 备份恢复：整体替换（旧备份没有时调用方保留本机，不调用这里）。 */
export function replaceSavedSearches(list: SavedSearch[]) {
  savedSearches.splice(0, savedSearches.length, ...sanitizeSavedSearches(list));
  persist();
}
