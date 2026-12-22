/**
 * 小说书签 + 章节字数（照 Legado Bookmark 字段）。
 * Bookmark: bookName/bookAuthor/chapterIndex/chapterPos/chapterName/bookText/content
 * 本地扩展 sourceId/mangaId/chapterId 定位、time 时间。
 * 字数：读过/缓存过的章按正文纯文本统计持久化，未缓存不显示、不为字数批量请求。
 */
import { reactive, watch } from "vue";

export interface Bookmark {
  id: string;
  bookName: string;
  bookAuthor: string;
  chapterIndex: number;
  chapterPos: number; // 段落下标
  chapterName: string;
  bookText: string; // 段落摘录
  content: string; // 备注
  sourceId: string;
  mangaId: string;
  chapterId: string;
  time: number;
}

const BM_KEY = "manga-reader:bookmarks";
const WC_KEY = "manga-reader:chapter-wordcounts";

function loadBookmarks(): Bookmark[] {
  try {
    const raw = localStorage.getItem(BM_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter(b => b && b.chapterId) : [];
  } catch { return []; }
}
export const bookmarks = reactive<Bookmark[]>(loadBookmarks());
watch(bookmarks, () => {
  try { localStorage.setItem(BM_KEY, JSON.stringify(bookmarks)); } catch {}
}, { deep: true });

export function addBookmark(b: Omit<Bookmark, "id" | "time">): Bookmark {
  const bm: Bookmark = { ...b, id: `bm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, time: Date.now() };
  bookmarks.unshift(bm);
  return bm;
}
export function deleteBookmark(id: string) {
  const i = bookmarks.findIndex(b => b.id === id);
  if (i >= 0) bookmarks.splice(i, 1);
}
export function bookBookmarks(sourceId: string, mangaId: string): Bookmark[] {
  return bookmarks.filter(b => b.sourceId === sourceId && b.mangaId === mangaId)
    .sort((a, b) => a.chapterIndex - b.chapterIndex || a.chapterPos - b.chapterPos);
}
export function replaceBookmarks(list: unknown) {
  if (!Array.isArray(list)) return;
  bookmarks.splice(0, bookmarks.length, ...list.filter((b): b is Bookmark =>
    !!b && typeof b === "object" && typeof (b as Bookmark).chapterId === "string"));
}

/* ---------- 章节字数 ---------- */
function loadWordCounts(): Record<string, number> {
  try {
    const raw = localStorage.getItem(WC_KEY);
    const obj = raw ? JSON.parse(raw) : {};
    return obj && typeof obj === "object" ? obj : {};
  } catch { return {}; }
}
export const wordCounts = reactive<Record<string, number>>(loadWordCounts());
// 防抖：打开目录逐章补字数时避免每章全量 stringify（O(N²)）
let wcTimer: ReturnType<typeof setTimeout> | undefined;
watch(wordCounts, () => {
  clearTimeout(wcTimer);
  wcTimer = setTimeout(() => {
    try { localStorage.setItem(WC_KEY, JSON.stringify(wordCounts)); } catch {}
  }, 800);
}, { deep: true });

export const wcKey = (sourceId: string, mangaId: string, chapterId: string) =>
  `${sourceId}:${mangaId}:${chapterId}`;

/** 正文段落（可含富文本标记）→ 纯文本字数（去标记、去空白）。 */
export function countWords(paras: string[]): number {
  return paras.reduce((n, p) => n + p.replace(/<[^>]*>/g, "").replace(/\s/g, "").length, 0);
}
export function recordWordCount(sourceId: string, mangaId: string, chapterId: string, paras: string[]) {
  const n = countWords(paras);
  if (n > 0) wordCounts[wcKey(sourceId, mangaId, chapterId)] = n;
}
/** 照图格式：5907字 / 1万字 / 1.2万字 */
export function formatWordCount(n: number): string {
  if (n < 10000) return `${n}字`;
  const w = n / 10000;
  return `${Number.isInteger(w) ? w : w.toFixed(1)}万字`;
}
