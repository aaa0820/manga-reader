import { reactive } from "vue";
import { isTauri, tauriInvoke, LOCAL_URL_PREFIX } from "./platform";
import { deleteProgress, isOnShelf, store, toggleShelf } from "./store";
import type { Chapter, MangaDetail, MangaSource, MangaSummary, PageImage } from "./types";

/**
 * 本地漫画：导入 CBZ/ZIP/EPUB/7Z/CB7、图片多选/文件夹、PDF 进本地库。
 *
 * 实现方式是做一个 id="local" 的伪源复用详情/阅读器/历史链路：
 * 书架条目 sourceId="local"、mangaId=bookId，与在线书混排；
 * getSource("local") 返回 localSource（不进 listSources，首页/搜索不出现）。
 * 文件本体在 Rust 侧 app_data/local-books/<bookId>/，manifest.json 存
 * 章节/页表；前端 localStorage 只存书目摘要。
 * PDF 在前端用 pdf.js 逐页渲染成 JPEG 再走同一条导入通道，
 * 不依赖原生 PDF 库，安卓/桌面一致。
 */

export const LOCAL_SOURCE_ID = "local";
const BOOKS_KEY = "manga-reader:local-books";

export interface LocalBookSummary {
  id: string;
  title: string;
  author?: string;
  /** 系列名（ComicInfo Series / EPUB calibre:series），合集自动归组用 */
  seriesName?: string;
  /** 卷号（ComicInfo Volume / EPUB series_index），系列内排序用 */
  volume?: string;
  coverUrl: string;
  format: string;
  chapterCount: number;
  pageCount: number;
  bytes: number;
  addedAt: number;
}

interface LocalManifest {
  id: string;
  title: string;
  series?: string | null;
  volume?: string | null;
  author: string | null;
  description: string | null;
  tags: string[];
  cover: string;
  format: string;
  chapters: { id: string; title: string; pages: string[] }[];
  page_count: number;
  bytes: number;
  added_at: number;
}

function loadBooks(): LocalBookSummary[] {
  try {
    const raw = JSON.parse(localStorage.getItem(BOOKS_KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (b): b is LocalBookSummary =>
        !!b && typeof b === "object" &&
        typeof (b as LocalBookSummary).id === "string" &&
        typeof (b as LocalBookSummary).title === "string",
    );
  } catch {
    return [];
  }
}

export const localBooks = reactive<LocalBookSummary[]>(loadBooks());

function saveBooks() {
  try {
    localStorage.setItem(BOOKS_KEY, JSON.stringify(localBooks));
  } catch {
    /* 存不下时仅本次会话可见 */
  }
}

export function localBook(id: string): LocalBookSummary | undefined {
  return localBooks.find((b) => b.id === id);
}

/* ---------- 本地书合集 / 系列收纳 ----------
 *
 * 同系列的本地书在书架合并成一张系列卡，点开展开看各卷。
 * 归组三路：导入时按 ComicInfo/EPUB 的系列名+卷号、按书名里的卷号
 * （第X卷 / Vol.X / 尾号 / 上中下册）自动归组；设置页可手动把书
 * 归到已有/新建系列；展开面板里可改名、按卷号排序、上下移、移出、解散。
 * 手动移出/解散的书记入 autoOptOut，不再被自动归组合并回去
 * （设置页「自动归组」可清除标记重新归组）。
 * 系列只引用 bookId，书文件本体不动；随备份导出（文件不在备份里，
 * 换设备恢复后引用不到的卷自动剔除）。
 */

export interface LocalSeries {
  id: string;
  name: string;
  /** 卷的 bookId，数组顺序即系列内展示顺序（可手动上下移） */
  bookIds: string[];
  createdAt: number;
  updatedAt: number;
}

const SERIES_KEY = "manga-reader:local-series";

interface SeriesState {
  series: LocalSeries[];
  autoOptOut: string[];
}

export function sanitizeLocalSeries(raw: unknown): SeriesState {
  const empty: SeriesState = { series: [], autoOptOut: [] };
  if (!raw || typeof raw !== "object") return empty;
  const obj = raw as Record<string, unknown>;
  const seenBooks = new Set<string>();
  const series: LocalSeries[] = [];
  if (Array.isArray(obj.series)) {
    for (const item of obj.series) {
      if (!item || typeof item !== "object") continue;
      const s = item as Record<string, unknown>;
      if (typeof s.id !== "string" || typeof s.name !== "string" || !s.name.trim()) continue;
      if (!Array.isArray(s.bookIds)) continue;
      const bookIds = s.bookIds.filter(
        (id): id is string =>
          typeof id === "string" && !seenBooks.has(id) && (seenBooks.add(id), true),
      );
      if (!bookIds.length) continue;
      series.push({
        id: s.id,
        name: s.name.trim(),
        bookIds,
        createdAt: typeof s.createdAt === "number" ? s.createdAt : Date.now(),
        updatedAt: typeof s.updatedAt === "number" ? s.updatedAt : Date.now(),
      });
    }
  }
  const autoOptOut = Array.isArray(obj.autoOptOut)
    ? [...new Set(obj.autoOptOut.filter((id): id is string => typeof id === "string"))]
    : [];
  return { series, autoOptOut };
}

function loadSeriesState(): SeriesState {
  try {
    return sanitizeLocalSeries(JSON.parse(localStorage.getItem(SERIES_KEY) ?? "null"));
  } catch {
    return { series: [], autoOptOut: [] };
  }
}

export const localSeriesState = reactive<SeriesState>(loadSeriesState());
export const localSeries = localSeriesState.series;

function saveSeries() {
  try {
    localStorage.setItem(SERIES_KEY, JSON.stringify(localSeriesState));
  } catch {
    /* 存不下时仅本次会话可见 */
  }
}

export function seriesOfBook(bookId: string): LocalSeries | undefined {
  return localSeries.find((s) => s.bookIds.includes(bookId));
}

export function seriesById(id: string): LocalSeries | undefined {
  return localSeries.find((s) => s.id === id);
}

/** 系列内各卷（按 bookIds 顺序，引用不到的书跳过） */
export function seriesBooks(series: LocalSeries): LocalBookSummary[] {
  return series.bookIds
    .map((id) => localBook(id))
    .filter((b): b is LocalBookSummary => !!b);
}

const CN_DIGITS: Record<string, number> = {
  零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5,
  六: 6, 七: 7, 八: 8, 九: 9,
};
function parseCnNumber(text: string): number | null {
  if (!text) return null;
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text);
  let result = 0;
  let current = 0;
  for (const ch of text) {
    if (ch in CN_DIGITS) current = CN_DIGITS[ch];
    else if (ch === "十") {
      result += (current || 1) * 10;
      current = 0;
    } else if (ch === "百") {
      result += (current || 1) * 100;
      current = 0;
    } else return null;
  }
  return result + current;
}

export interface ParsedVolume {
  /** 去掉卷号后的系列名 */
  base: string;
  /** 卷号数值（排序用），识别不到为 null */
  volume: number | null;
  /** 展示用卷标，如「第 3 卷」 */
  label?: string;
}

function cleanBase(text: string): string {
  return text
    .replace(/[\s\-_·・:：|｜/\\]+$/g, "")
    .replace(/^[\s\-_·・:：|｜/\\]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 从书名解析系列名与卷号：第X卷/册/集/话、Vol.X、#X、尾号、上中下册。 */
export function parseVolumeTitle(title: string): ParsedVolume {
  const raw = title.trim();
  const num = "([0-9]+(?:\\.[0-9]+)?|[零一二两三四五六七八九十百]+)";
  const patterns: { re: RegExp; label: (n: string) => string }[] = [
    { re: new RegExp(`^(.*?)\\s*第\\s*${num}\\s*([卷册集部话回])\\s*$`), label: (n) => `第 ${n} 卷` },
    { re: new RegExp(`^(.*?)\\s*第\\s*${num}\\s*([卷册集部话回])\\b.*$`), label: (n) => `第 ${n} 卷` },
    { re: /^(.*?)[\s\-_·・:：]*\b(?:vol\.?|volume|v)\s*\.?\s*([0-9]+(?:\.[0-9]+)?)\s*$/i, label: (n) => `第 ${n} 卷` },
    { re: /^(.*?)[\s\-_·・:：]*#\s*([0-9]+(?:\.[0-9]+)?)\s*$/, label: (n) => `第 ${n} 卷` },
    { re: /^(.*?)[\s\-_·・:：]*\bno\.?\s*([0-9]+(?:\.[0-9]+)?)\s*$/i, label: (n) => `第 ${n} 卷` },
  ];
  for (const { re, label } of patterns) {
    const m = raw.match(re);
    if (m) {
      const base = cleanBase(m[1]);
      const volume = parseCnNumber(m[2]);
      if (base && volume !== null) return { base, volume, label: label(String(volume)) };
    }
  }
  // 上/中/下（册）：上=1 中=2 下=3，相对顺序够用
  const part = raw.match(/^(.*?)[\s\-_·・:：]*[（(]?\s*(上|中|下)\s*(?:册|卷|部)?\s*[）)]?\s*$/);
  if (part) {
    const base = cleanBase(part[1]);
    if (base) {
      const volume = { 上: 1, 中: 2, 下: 3 }[part[2] as "上" | "中" | "下"];
      return { base, volume, label: `${part[2]}册` };
    }
  }
  // 尾号：「系列名 03」「系列名-3」；四位年份不算卷号
  const tail = raw.match(/^(.*?)[\s\-_·・:：]+0*([0-9]{1,3}(?:\.[0-9]+)?)\s*$/);
  if (tail) {
    const base = cleanBase(tail[1]);
    const volume = Number(tail[2]);
    if (base && Number.isFinite(volume)) {
      return { base, volume, label: `第 ${volume} 卷` };
    }
  }
  return { base: raw, volume: null };
}

/** 一本书的归组键与卷号：优先元数据系列名，其次书名解析。 */
function bookSeriesKey(book: LocalBookSummary): { key: string; name: string; volume: number | null } {
  const parsed = parseVolumeTitle(book.title);
  const name = book.seriesName?.trim() || parsed.base;
  const volume =
    book.volume !== undefined && book.volume !== ""
      ? parseCnNumber(String(book.volume).trim())
      : parsed.volume;
  return { key: name.toLowerCase().replace(/\s+/g, ""), name, volume };
}

export function volumeLabelOf(book: LocalBookSummary): string | undefined {
  if (book.volume) return `第 ${book.volume} 卷`;
  return parseVolumeTitle(book.title).label;
}

function compareVolumes(a: LocalBookSummary, b: LocalBookSummary): number {
  const va = bookSeriesKey(a).volume;
  const vb = bookSeriesKey(b).volume;
  if (va !== null && vb !== null && va !== vb) return va - vb;
  if (va !== null && vb === null) return -1;
  if (va === null && vb !== null) return 1;
  return a.title.localeCompare(b.title, "zh", { numeric: true }) || a.addedAt - b.addedAt;
}

function newSeriesId(): string {
  return `series-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * 自动归组：未归组且未被手动移出过的本地书，按系列名合并；
 * 已有同名系列的直接并入。返回新建/并入的系列数。
 * clearOptOut=true 时先清除「手动移出」标记（设置页手动触发用）。
 */
export function autoGroupLocalBooks(clearOptOut = false): number {
  if (clearOptOut && localSeriesState.autoOptOut.length) {
    localSeriesState.autoOptOut = [];
  }
  const optOut = new Set(localSeriesState.autoOptOut);
  const ungrouped = localBooks.filter((b) => !seriesOfBook(b.id) && !optOut.has(b.id));
  if (!ungrouped.length) {
    saveSeries();
    return 0;
  }
  const groups = new Map<string, { name: string; books: LocalBookSummary[] }>();
  for (const book of ungrouped) {
    const { key, name } = bookSeriesKey(book);
    if (!key) continue;
    const group = groups.get(key) ?? { name, books: [] };
    group.books.push(book);
    groups.set(key, group);
  }
  let changed = 0;
  for (const [key, group] of groups) {
    const existing = localSeries.find(
      (s) => s.name.toLowerCase().replace(/\s+/g, "") === key,
    );
    if (existing) {
      const before = existing.bookIds.length;
      existing.bookIds = [
        ...existing.bookIds,
        ...group.books.map((b) => b.id).filter((id) => !existing.bookIds.includes(id)),
      ];
      // 并入后按卷号重排（手动顺序只在用户上下移后才有意义，自动并入时卷号序更合理）
      const books = seriesBooks(existing).sort(compareVolumes);
      existing.bookIds = books.map((b) => b.id);
      existing.updatedAt = Date.now();
      if (existing.bookIds.length > before) changed++;
    } else if (group.books.length >= 2) {
      const books = [...group.books].sort(compareVolumes);
      localSeries.push({
        id: newSeriesId(),
        name: group.name,
        bookIds: books.map((b) => b.id),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      changed++;
    }
  }
  if (changed || clearOptOut) saveSeries();
  return changed;
}

export function createLocalSeries(name: string, bookIds: string[] = []): LocalSeries | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  const series: LocalSeries = {
    id: newSeriesId(),
    name: trimmed,
    bookIds: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  localSeries.push(series);
  for (const id of bookIds) assignBookToSeries(id, series.id);
  saveSeries();
  return series;
}

export function renameLocalSeries(id: string, name: string): boolean {
  const trimmed = name.trim();
  const series = seriesById(id);
  if (!series || !trimmed) return false;
  series.name = trimmed;
  series.updatedAt = Date.now();
  saveSeries();
  return true;
}

/** 解散系列：书本身保留，各自回书架平铺；并标记不再自动合并回去。 */
export function dissolveLocalSeries(id: string) {
  const series = seriesById(id);
  if (!series) return;
  for (const bookId of series.bookIds) {
    if (!localSeriesState.autoOptOut.includes(bookId)) {
      localSeriesState.autoOptOut.push(bookId);
    }
  }
  localSeries.splice(localSeries.indexOf(series), 1);
  saveSeries();
}

/** 把一本书归到系列（seriesId 为空 = 移出系列、回平铺且不再自动合并）。 */
export function assignBookToSeries(bookId: string, seriesId: string | null) {
  const current = seriesOfBook(bookId);
  if (current && current.id !== seriesId) {
    current.bookIds = current.bookIds.filter((id) => id !== bookId);
    current.updatedAt = Date.now();
    if (!current.bookIds.length) localSeries.splice(localSeries.indexOf(current), 1);
  }
  if (!seriesId) {
    if (!localSeriesState.autoOptOut.includes(bookId)) {
      localSeriesState.autoOptOut.push(bookId);
    }
    saveSeries();
    return;
  }
  localSeriesState.autoOptOut = localSeriesState.autoOptOut.filter((id) => id !== bookId);
  const target = seriesById(seriesId);
  if (target && !target.bookIds.includes(bookId)) {
    target.bookIds.push(bookId);
    const books = seriesBooks(target).sort(compareVolumes);
    target.bookIds = books.map((b) => b.id);
    target.updatedAt = Date.now();
  }
  saveSeries();
}

/** 系列内上下移一卷（dir -1 上移 / +1 下移），顺序持久化。 */
export function moveBookInSeries(seriesId: string, bookId: string, dir: -1 | 1) {
  const series = seriesById(seriesId);
  if (!series) return;
  const i = series.bookIds.indexOf(bookId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= series.bookIds.length) return;
  [series.bookIds[i], series.bookIds[j]] = [series.bookIds[j], series.bookIds[i]];
  series.updatedAt = Date.now();
  saveSeries();
}

/** 系列内按卷号重新排序。 */
export function sortSeriesByVolume(seriesId: string) {
  const series = seriesById(seriesId);
  if (!series) return;
  series.bookIds = seriesBooks(series).sort(compareVolumes).map((b) => b.id);
  series.updatedAt = Date.now();
  saveSeries();
}

/** 备份恢复：整体替换系列（引用不到的卷在展示时跳过，空系列剔除）。 */
export function replaceLocalSeries(raw: unknown) {
  const state = sanitizeLocalSeries(raw);
  localSeriesState.series = state.series;
  localSeriesState.autoOptOut = state.autoOptOut;
  // localSeries 是 state.series 的引用别名，替换后需同步指向
  localSeries.splice(0, localSeries.length, ...state.series);
  localSeriesState.series = localSeries;
  saveSeries();
}

export function exportLocalSeries(): SeriesState {
  return JSON.parse(JSON.stringify(localSeriesState)) as SeriesState;
}

/** 剔除引用已删书的卷与空系列（启动/删书后调用）。 */
function pruneLocalSeries() {
  const alive = new Set(localBooks.map((b) => b.id));
  let dirty = false;
  for (let i = localSeries.length - 1; i >= 0; i--) {
    const before = localSeries[i].bookIds.length;
    localSeries[i].bookIds = localSeries[i].bookIds.filter((id) => alive.has(id));
    if (localSeries[i].bookIds.length !== before) dirty = true;
    if (!localSeries[i].bookIds.length) {
      localSeries.splice(i, 1);
      dirty = true;
    }
  }
  const optBefore = localSeriesState.autoOptOut.length;
  localSeriesState.autoOptOut = localSeriesState.autoOptOut.filter((id) => alive.has(id));
  if (dirty || localSeriesState.autoOptOut.length !== optBefore) saveSeries();
}

// 启动时剔除失效引用，并把已有同系列本地书自动归组
pruneLocalSeries();
autoGroupLocalBooks();

const manifestCache = new Map<string, Promise<LocalManifest>>();
function loadManifest(bookId: string): Promise<LocalManifest> {
  let task = manifestCache.get(bookId);
  if (!task) {
    task = tauriInvoke<LocalManifest>("local_book_manifest", { bookId }).catch((e) => {
      manifestCache.delete(bookId);
      throw e;
    });
    manifestCache.set(bookId, task);
  }
  return task;
}

function summaryOf(m: LocalManifest): LocalBookSummary {
  return {
    id: m.id,
    title: m.title,
    author: m.author ?? undefined,
    seriesName: m.series ?? undefined,
    volume: m.volume ?? undefined,
    coverUrl: LOCAL_URL_PREFIX + m.cover,
    format: m.format,
    chapterCount: m.chapters.length,
    pageCount: m.page_count,
    bytes: m.bytes,
    addedAt: m.added_at,
  };
}

/* ---------- 伪源：详情/章节/页走 manifest ---------- */

export const localSource: MangaSource = {
  id: LOCAL_SOURCE_ID,
  name: "本地漫画",
  description: "导入到本机的 CBZ/ZIP/EPUB/7Z、图片与 PDF",
  async search(keyword: string): Promise<MangaSummary[]> {
    const kw = keyword.trim().toLowerCase();
    return localBooks
      .filter((b) => !kw || b.title.toLowerCase().includes(kw))
      .map((b) => ({
        id: b.id,
        sourceId: LOCAL_SOURCE_ID,
        title: b.title,
        coverUrl: b.coverUrl,
        author: b.author,
        status: "本地",
      }));
  },
  async detail(mangaId: string): Promise<MangaDetail> {
    const m = await loadManifest(mangaId);
    return {
      id: m.id,
      sourceId: LOCAL_SOURCE_ID,
      title: m.title,
      coverUrl: LOCAL_URL_PREFIX + m.cover,
      author: m.author ?? undefined,
      status: `本地 · ${m.format.toUpperCase()}`,
      description:
        m.description ??
        `本地导入的漫画，共 ${m.chapters.length} 章 · ${m.page_count} 页。文件保存在本机，删除入口在设置 → 书架与历史 → 本地漫画。`,
      tags: [
        ...(m.series ? [`系列：${m.series}${m.volume ? ` 第${m.volume}卷` : ""}`] : []),
        ...m.tags,
      ],
    };
  },
  async chapters(mangaId: string): Promise<Chapter[]> {
    const m = await loadManifest(mangaId);
    return m.chapters.map((c) => ({
      id: c.id,
      title: c.title,
      pageCount: c.pages.length,
    }));
  },
  async pages(chapterId: string, mangaId?: string): Promise<PageImage[]> {
    if (!mangaId) throw new Error("本地章节缺少书籍信息");
    const m = await loadManifest(mangaId);
    const chapter = m.chapters.find((c) => c.id === chapterId);
    if (!chapter) throw new Error("本地章节不存在（文件可能已被删除）");
    return chapter.pages.map((rel) => ({ url: LOCAL_URL_PREFIX + rel }));
  },
};

/* ---------- 导入 ---------- */

const ARCHIVE_RE = /\.(cbz|zip|epub|7z|cb7)$/i;
const PDF_RE = /\.pdf$/i;
const IMAGE_RE = /\.(jpe?g|png|webp|gif|avif|bmp)$/i;
const CHUNK = 3 * 1024 * 1024;

export interface ImportProgress {
  /** 正在处理的文件/书名 */
  label: string;
  /** 0-100，整批进度粗估 */
  percent: number;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

async function uploadBlob(
  session: string,
  filename: string,
  blob: Blob,
  onBytes?: (sent: number) => void,
) {
  let sent = 0;
  if (blob.size === 0) {
    await tauriInvoke("local_import_chunk", { session, filename, dataBase64: "" });
    return;
  }
  while (sent < blob.size) {
    const slice = blob.slice(sent, sent + CHUNK);
    const buf = new Uint8Array(await slice.arrayBuffer());
    await tauriInvoke("local_import_chunk", {
      session,
      filename,
      dataBase64: bytesToBase64(buf),
    });
    sent += buf.length;
    onBytes?.(sent);
  }
}

function stem(name: string): string {
  return name.replace(/\.[^.]+$/, "").trim() || name;
}

async function finishBook(
  session: string,
  title: string,
  format: string,
): Promise<LocalBookSummary> {
  const manifest = await tauriInvoke<LocalManifest>("local_import_finish", {
    session,
    title,
    format,
  });
  const summary = summaryOf(manifest);
  localBooks.unshift(summary);
  saveBooks();
  autoGroupLocalBooks();
  manifestCache.set(summary.id, Promise.resolve(manifest));
  if (!isOnShelf(LOCAL_SOURCE_ID, summary.id)) {
    toggleShelf({
      sourceId: LOCAL_SOURCE_ID,
      mangaId: summary.id,
      title: summary.title,
      coverUrl: summary.coverUrl,
    });
  }
  return summary;
}

async function importArchive(file: File, report: (sent: number) => void) {
  const session = await tauriInvoke<string>("local_import_begin");
  try {
    await uploadBlob(session, file.name, file, report);
    const ext = file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "zip";
    return await finishBook(session, stem(file.name), ext);
  } catch (e) {
    await tauriInvoke("local_import_cancel", { session }).catch(() => {});
    throw e;
  }
}

async function importImages(files: File[], report: (sent: number) => void) {
  const session = await tauriInvoke<string>("local_import_begin");
  try {
    // 文件夹导入带 webkitRelativePath（书名/章节/页），保留子目录作章节分组；
    // 普通多选没有路径，全部归一章。标题取顶层文件夹名。
    let title = "";
    let sentTotal = 0;
    for (const file of files) {
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
      const name = rel && rel.includes("/") ? rel : file.name;
      if (!title && rel?.includes("/")) title = rel.split("/")[0];
      await uploadBlob(session, name, file, (sent) => report(sentTotal + sent));
      sentTotal += file.size;
    }
    if (!title) {
      title = files.length === 1 ? stem(files[0].name) : `本地漫画 ${new Date().toLocaleDateString()}`;
    }
    return await finishBook(session, title, "images");
  } catch (e) {
    await tauriInvoke("local_import_cancel", { session }).catch(() => {});
    throw e;
  }
}

/** PDF：pdf.js 逐页渲染成 JPEG（宽约 1600px）再按图片书导入。 */
async function importPdf(
  file: File,
  report: (percentInBook: number) => void,
) {
  const session = await tauriInvoke<string>("local_import_begin");
  try {
    const pdfjs = await import("pdfjs-dist");
    const workerUrl = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
    const data = new Uint8Array(await file.arrayBuffer());
    const doc = await pdfjs.getDocument({ data }).promise;
    if (!doc.numPages) throw new Error("PDF 里没有页面");
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(3, Math.max(1, 1600 / base.width));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("无法渲染 PDF 页面");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.88),
      );
      if (!blob) throw new Error(`PDF 第 ${i} 页渲染失败`);
      await uploadBlob(session, `p${String(i).padStart(4, "0")}.jpg`, blob);
      report(Math.round((i / doc.numPages) * 100));
    }
    await doc.destroy();
    return await finishBook(session, stem(file.name), "pdf");
  } catch (e) {
    await tauriInvoke("local_import_cancel", { session }).catch(() => {});
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(
      /password/i.test(msg) ? "PDF 有密码保护，无法导入" : `PDF 导入失败：${msg}`,
    );
  }
}

/**
 * 批量导入：每个 CBZ/ZIP/EPUB/7Z/CB7/PDF 各成一本书，多选图片合成一本。
 * 返回成功导入的书；个别失败收集错误继续其余，最后统一抛汇总错误
 * （调用方 toast 展示），已成功的书保留。
 */
export async function importLocalFiles(
  files: File[],
  onProgress?: (p: ImportProgress) => void,
): Promise<LocalBookSummary[]> {
  if (!isTauri) throw new Error("本地漫画导入需要在 App 内使用");
  const archives = files.filter((f) => ARCHIVE_RE.test(f.name));
  const pdfs = files.filter((f) => PDF_RE.test(f.name));
  const images = files.filter((f) => IMAGE_RE.test(f.name));
  const unsupported = files.filter(
    (f) => !ARCHIVE_RE.test(f.name) && !PDF_RE.test(f.name) && !IMAGE_RE.test(f.name),
  );
  const jobs: { label: string; bytes: number; run: (r: (n: number) => void) => Promise<LocalBookSummary> }[] = [
    ...archives.map((f) => ({
      label: f.name,
      bytes: f.size,
      run: (r: (n: number) => void) => importArchive(f, r),
    })),
    ...pdfs.map((f) => ({
      label: f.name,
      bytes: f.size,
      // PDF 进度按渲染页数折算成字节数喂给总进度
      run: (r: (n: number) => void) => importPdf(f, (pct) => r((pct / 100) * f.size)),
    })),
  ];
  if (images.length) {
    jobs.push({
      label: `${images.length} 张图片`,
      bytes: images.reduce((n, f) => n + f.size, 0),
      run: (r) => importImages(images, r),
    });
  }
  if (!jobs.length) {
    throw new Error("没有可导入的文件（支持 CBZ/ZIP/EPUB/7Z/CB7、PDF、jpg/png/webp 等图片）");
  }
  const totalBytes = Math.max(1, jobs.reduce((n, j) => n + j.bytes, 0));
  let doneBytes = 0;
  const imported: LocalBookSummary[] = [];
  const errors: string[] = unsupported.map((f) => `${f.name}：格式不支持`);
  for (const job of jobs) {
    onProgress?.({ label: job.label, percent: Math.round((doneBytes / totalBytes) * 100) });
    try {
      imported.push(
        await job.run((sent) =>
          onProgress?.({
            label: job.label,
            percent: Math.min(99, Math.round(((doneBytes + sent) / totalBytes) * 100)),
          }),
        ),
      );
    } catch (e) {
      errors.push(`${job.label}：${e instanceof Error ? e.message : String(e)}`);
    }
    doneBytes += job.bytes;
  }
  onProgress?.({ label: "", percent: 100 });
  if (errors.length) {
    const err = new Error(
      imported.length
        ? `已导入 ${imported.length} 本，${errors.length} 个失败：${errors.join("；")}`
        : errors.join("；"),
    ) as Error & { imported?: LocalBookSummary[] };
    err.imported = imported;
    throw err;
  }
  return imported;
}

/** 删除本地书：文件 + 书目 + 书架条目 + 阅读进度一起清。 */
export async function deleteLocalBook(id: string): Promise<void> {
  await tauriInvoke("local_delete_book", { bookId: id });
  const i = localBooks.findIndex((b) => b.id === id);
  if (i >= 0) localBooks.splice(i, 1);
  saveBooks();
  pruneLocalSeries();
  manifestCache.delete(id);
  if (isOnShelf(LOCAL_SOURCE_ID, id)) {
    const item = store.shelf.find(
      (s) => s.sourceId === LOCAL_SOURCE_ID && s.mangaId === id,
    );
    if (item) toggleShelf(item);
  }
  deleteProgress(LOCAL_SOURCE_ID, id);
}
