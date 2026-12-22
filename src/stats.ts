import { computed, reactive } from "vue";
import { settings } from "./store";

/**
 * 阅读统计：只记录本机真实阅读行为，不联网、不上报。
 *
 * 口径：
 * - 时长：阅读器打开且页面在前台（document visible）的时间，
 *   每 5 秒结算一次；切后台/锁屏不计，单次结算封顶防睡眠误计。
 * - 页数：本次打开一话里实际显示过的不同页（初始页也算，
 *   来回翻同一页不重复计；重新打开同一话再计）。
 * - 话数：读到最后一页算读完一话；同一本书同一话只计一次
 *   （总话数与排行），但按天的话数在读完当天计。
 * 统计从功能上线后开始累计，之前的阅读没有记录、不会倒推。
 */

export const READING_STATS_KEY = "manga-reader:reading-stats";

export interface StatsDay {
  seconds: number;
  pages: number;
  chapters: number;
  /** 逐小时秒数（24 项，从本版开始记，旧数据为空） */
  hours?: number[];
  /** 当天阅读字数（小说，从本版开始记） */
  words?: number;
  /** 当天读过的书 key（从本版开始记） */
  bookKeys?: string[];
}

export interface StatsBook {
  sourceId: string;
  mangaId: string;
  title: string;
  coverUrl?: string;
  seconds: number;
  pages: number;
  /** 已读完的话 id（去重，总话数 = 长度） */
  finishedChapters: string[];
  lastReadAt: number;
  author?: string;
  words?: number;
  /** 逐日秒数（从本版开始记，用于周期排行/作者云） */
  daySeconds?: Record<string, number>;
}

export interface ReadingStats {
  days: Record<string, StatsDay>;
  books: Record<string, StatsBook>;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function emptyStats(): ReadingStats {
  return { days: {}, books: {} };
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

/** 净化外部数据（备份导入/手改 localStorage）：坏条目丢弃，数值钳制。 */
export function sanitizeReadingStats(raw: unknown): ReadingStats {
  const out = emptyStats();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const src = raw as Record<string, unknown>;
  if (src.days && typeof src.days === "object" && !Array.isArray(src.days)) {
    for (const [day, v] of Object.entries(src.days as Record<string, unknown>)) {
      if (!DAY_RE.test(day) || !v || typeof v !== "object") continue;
      const d = v as Record<string, unknown>;
      const entry: StatsDay = {
        seconds: Math.min(num(d.seconds), 366 * 86400),
        pages: Math.min(Math.floor(num(d.pages)), 10_000_000),
        chapters: Math.min(Math.floor(num(d.chapters)), 1_000_000),
        hours: Array.isArray(d.hours) ? Array.from({length:24},(_,i)=>Math.min(num((d.hours as unknown[])[i]),86400)) : undefined,
        words: Math.min(Math.floor(num(d.words)), 100_000_000) || undefined,
        bookKeys: Array.isArray(d.bookKeys) ? [...new Set(d.bookKeys.filter((x):x is string=>typeof x==="string"))].slice(0,5000) : undefined,
      };
      if (entry.seconds || entry.pages || entry.chapters) out.days[day] = entry;
    }
  }
  if (src.books && typeof src.books === "object" && !Array.isArray(src.books)) {
    for (const v of Object.values(src.books as Record<string, unknown>)) {
      if (!v || typeof v !== "object") continue;
      const b = v as Record<string, unknown>;
      if (typeof b.sourceId !== "string" || !b.sourceId) continue;
      if (typeof b.mangaId !== "string" || !b.mangaId) continue;
      if (typeof b.title !== "string" || !b.title) continue;
      const finished = Array.isArray(b.finishedChapters)
        ? [...new Set(b.finishedChapters.filter((x): x is string => typeof x === "string"))]
            .slice(-5000)
        : [];
      const book: StatsBook = {
        sourceId: b.sourceId,
        mangaId: b.mangaId,
        title: b.title,
        coverUrl: typeof b.coverUrl === "string" ? b.coverUrl : undefined,
        seconds: Math.min(num(b.seconds), 3660 * 86400),
        pages: Math.min(Math.floor(num(b.pages)), 10_000_000),
        finishedChapters: finished,
        lastReadAt: num(b.lastReadAt),
        author: typeof b.author === "string" && b.author ? b.author : undefined,
        words: Math.min(Math.floor(num(b.words)), 100_000_000) || undefined,
        daySeconds: b.daySeconds && typeof b.daySeconds === "object" && !Array.isArray(b.daySeconds)
          ? Object.fromEntries(Object.entries(b.daySeconds as Record<string,unknown>).filter(([k,v])=>DAY_RE.test(k)&&num(v)>0).map(([k,v])=>[k,Math.min(num(v),86400)]))
          : undefined,
      };
      if (book.seconds || book.pages || book.finishedChapters.length) {
        out.books[`${book.sourceId}:${book.mangaId}`] = book;
      }
    }
  }
  return out;
}

function loadStats(): ReadingStats {
  try {
    const raw = localStorage.getItem(READING_STATS_KEY);
    return raw ? sanitizeReadingStats(JSON.parse(raw)) : emptyStats();
  } catch {
    return emptyStats();
  }
}

export const readingStats = reactive<ReadingStats>(loadStats());

// 防抖落盘：每页/每5秒全量 stringify 太贵，合并 3 秒写一次，切后台/关页立即 flush
let persistTimer: ReturnType<typeof setTimeout> | undefined;
function flushPersist() {
  clearTimeout(persistTimer); persistTimer = undefined;
  try { localStorage.setItem(READING_STATS_KEY, JSON.stringify(readingStats)); } catch {}
}
function persist() {
  if (persistTimer) return;
  persistTimer = setTimeout(flushPersist, 3000);
}
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushPersist(); });
  window.addEventListener("pagehide", flushPersist);
}

/** 本地日期键 YYYY-MM-DD（按用户时区，不用 UTC 免得半夜串天） */
export function dayKey(at: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

export interface StatsBookRef {
  sourceId: string;
  mangaId: string;
  title: string;
  coverUrl?: string;
  author?: string;
}

function touchBook(ref: StatsBookRef, now: number): StatsBook {
  const key = `${ref.sourceId}:${ref.mangaId}`;
  let book = readingStats.books[key];
  if (!book) {
    book = {
      sourceId: ref.sourceId,
      mangaId: ref.mangaId,
      title: ref.title,
      coverUrl: ref.coverUrl,
      seconds: 0,
      pages: 0,
      finishedChapters: [],
      lastReadAt: now,
      author: ref.author,
    };
    readingStats.books[key] = book;
  } else {
    if (ref.title) book.title = ref.title;
    if (ref.coverUrl) book.coverUrl = ref.coverUrl;
    if (ref.author) book.author = ref.author;
    book.lastReadAt = Math.max(book.lastReadAt, now);
  }
  return book;
}

function touchDay(now: number): StatsDay {
  const key = dayKey(new Date(now));
  let day = readingStats.days[key];
  if (!day) {
    day = { seconds: 0, pages: 0, chapters: 0 };
    readingStats.days[key] = day;
  }
  return day;
}

/** 结算一段前台阅读时长（秒，可带小数；内部取整到 0.1 秒防误差累积）。 */
export function recordReadingSeconds(ref: StatsBookRef, seconds: number) {
  if (settings.incognito) return;
  if (!Number.isFinite(seconds) || seconds <= 0) return;
  const capped = Math.min(seconds, 3600);
  const now = Date.now();
  const day = touchDay(now);
  day.seconds += capped;
  if (!day.hours) day.hours = Array(24).fill(0);
  day.hours[new Date(now).getHours()] += capped;
  const key = `${ref.sourceId}:${ref.mangaId}`;
  if (!day.bookKeys) day.bookKeys = [];
  if (!day.bookKeys.includes(key)) day.bookKeys.push(key);
  const book = touchBook(ref, now);
  book.seconds += capped;
  if (!book.daySeconds) book.daySeconds = {};
  const dk = dayKey(new Date(now));
  book.daySeconds[dk] = (book.daySeconds[dk] ?? 0) + capped;
  persist();
}

/** 记录看过一页（调用方负责同一话内去重）。 */
export function recordPageView(ref: StatsBookRef) {
  if (settings.incognito) return;
  const now = Date.now();
  touchDay(now).pages += 1;
  touchBook(ref, now).pages += 1;
  persist();
}

/** 记录阅读字数（小说段落实际读到时调用；漫画无字数不调用）。 */
export function recordWords(ref: StatsBookRef, words: number) {
  if (settings.incognito) return;
  if (!Number.isFinite(words) || words <= 0) return;
  const now = Date.now();
  const day = touchDay(now);
  day.words = (day.words ?? 0) + Math.floor(words);
  const book = touchBook(ref, now);
  book.words = (book.words ?? 0) + Math.floor(words);
  persist();
}

/** 记录读完一话；同一本书同一话重复读完不重复计。返回是否新计入。 */
export function recordChapterFinished(ref: StatsBookRef, chapterId: string): boolean {
  if (settings.incognito) return false;
  const now = Date.now();
  const book = touchBook(ref, now);
  if (book.finishedChapters.includes(chapterId)) {
    persist();
    return false;
  }
  book.finishedChapters = [...book.finishedChapters, chapterId].slice(-5000);
  touchDay(now).chapters += 1;
  persist();
  return true;
}

/** 清空全部阅读统计（统计页两段确认后调用）。 */
export function clearReadingStats() {
  readingStats.days = {};
  readingStats.books = {};
  persist();
}

/** 备份恢复：整体替换（旧备份没有统计时调用方不传、保留本机）。 */
export function replaceReadingStats(raw: unknown) {
  const clean = sanitizeReadingStats(raw);
  readingStats.days = clean.days;
  readingStats.books = clean.books;
  persist();
}

/* ---------- 汇总（统计页用） ---------- */

function sumDays(keys: string[]): StatsDay {
  const out: StatsDay = { seconds: 0, pages: 0, chapters: 0 };
  for (const k of keys) {
    const d = readingStats.days[k];
    if (!d) continue;
    out.seconds += d.seconds;
    out.pages += d.pages;
    out.chapters += d.chapters;
  }
  return out;
}

/** 最近 n 天（含今天）的日期键，旧→新 */
export function recentDayKeys(n: number): string[] {
  const out: string[] = [];
  const today = new Date();
  for (let i = n - 1; i >= 0; i--) {
    out.push(dayKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - i)));
  }
  return out;
}

export const statsToday = computed(() => sumDays([dayKey()]));
export const statsLast7Days = computed(() => sumDays(recentDayKeys(7)));
export const statsTotal = computed<StatsDay & { books: number; activeDays: number }>(() => {
  const total = sumDays(Object.keys(readingStats.days));
  return {
    ...total,
    books: Object.keys(readingStats.books).length,
    activeDays: Object.keys(readingStats.days).length,
  };
});

/** 连续阅读天数：今天读过从今天往前数，没读过但昨天读过从昨天往前数（不立刻清零）。 */
export const statsStreak = computed(() => {
  const has = (offset: number) => {
    const d = new Date();
    const key = dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - offset));
    const day = readingStats.days[key];
    return !!day && (day.seconds > 0 || day.pages > 0);
  };
  let start = has(0) ? 0 : has(1) ? 1 : -1;
  if (start < 0) return 0;
  let streak = 0;
  while (has(start + streak)) streak++;
  return streak;
});

/** 历史最长连续天数 */
export const statsLongestStreak = computed(() => {
  const keys = Object.keys(readingStats.days)
    .filter((k) => {
      const d = readingStats.days[k];
      return d.seconds > 0 || d.pages > 0;
    })
    .sort();
  let best = 0;
  let run = 0;
  let prev = "";
  for (const k of keys) {
    const [y, m, d] = k.split("-").map(Number);
    const prevKey = dayKey(new Date(y, m - 1, d - 1));
    run = prev === prevKey ? run + 1 : 1;
    prev = k;
    if (run > best) best = run;
  }
  return best;
});

/** 排行：按阅读时长降序（时长相同比页数），取前 n 本 */
export const statsRanking = computed<StatsBook[]>(() =>
  Object.values(readingStats.books)
    .sort((a, b) => b.seconds - a.seconds || b.pages - a.pages || b.lastReadAt - a.lastReadAt)
    .slice(0, 10),
);

/** 最近 7 天逐日（旧→新），统计页柱状图用 */
export const statsWeekBars = computed(() =>
  recentDayKeys(7).map((key) => {
    const d = readingStats.days[key];
    const [, m, day] = key.split("-").map(Number);
    return {
      key,
      label: `${m}/${day}`,
      seconds: d?.seconds ?? 0,
      pages: d?.pages ?? 0,
      chapters: d?.chapters ?? 0,
      isToday: key === dayKey(),
    };
  }),
);

/** 时长文案：<1 分钟显示秒，<1 小时显示分钟，之后 X 小时 Y 分 */
export function formatDuration(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return `${s} 秒`;
  const minutes = Math.floor(s / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}
