/**
 * 离线下载：整话图片逐页走 Rust cache_image 落盘缓存，
 * 下载记录（页 URL + 请求头）存 localStorage。
 * 阅读器打开已下载章节时优先用记录里的页列表，图片命中本地缓存，
 * 没网也能读（Tauri 环境；浏览器预览只记录 URL，不落盘）。
 *
 * 批量下载走持久化队列：任务（排队/下载中/失败）存 localStorage，
 * App 重启后未完成的自动续跑（暂停状态也保留）；同时下载的话数
 * 受 settings.downloadConcurrency 限制，单话内逐页串行，避免
 * 把源站打到限流。取消在页与页之间生效（正在抓的那一页抓完才停）。
 */
import { reactive } from "vue";
import { isTauri, resolveImageUrl, storeCachedImage, trimImageCache } from "./platform";
import { networkInfo } from "./nativeReader";
import { needsImageModify, pageImageBlob, resolvePageImageUrl } from "./imageModify";
import { getSource } from "./sources";
import { settings } from "./store";
import type { Chapter, PageImage } from "./types";

export interface DownloadedChapter {
  sourceId: string;
  mangaId: string;
  mangaTitle: string;
  coverUrl?: string;
  chapterId: string;
  chapterTitle: string;
  pages: PageImage[];
  downloadedAt: number;
}

const KEY = "manga-reader:downloads";
const QUEUE_KEY = "manga-reader:download-queue";

function load(): Record<string, DownloadedChapter> {
  try {
    const raw = localStorage.getItem(KEY);
    const v = raw ? JSON.parse(raw) : {};
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

export const downloads = reactive<Record<string, DownloadedChapter>>(load());

function persist(): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(downloads));
    return true;
  } catch {
    return false;
  }
}

export function downloadKey(sourceId: string, mangaId: string, chapterId: string) {
  return `${sourceId}:${mangaId}:${chapterId}`;
}

export function getDownload(
  sourceId: string,
  mangaId: string,
  chapterId: string,
): DownloadedChapter | undefined {
  return downloads[downloadKey(sourceId, mangaId, chapterId)];
}

export function isDownloaded(sourceId: string, mangaId: string, chapterId: string) {
  return !!getDownload(sourceId, mangaId, chapterId);
}

/** 正在排队/下载的章节 key -> 进度文案，界面据此显示转圈/百分比 */
export const downloading = reactive<Record<string, string>>({});

/* ---------- 下载队列 ---------- */

export type DownloadTaskStatus = "queued" | "downloading" | "failed";

export interface DownloadTask {
  key: string;
  sourceId: string;
  mangaId: string;
  mangaTitle: string;
  coverUrl?: string;
  chapter: Chapter;
  chapterTitle: string;
  status: DownloadTaskStatus;
  /** 已完成页数 / 总页数（总页数拿到页列表后才有） */
  donePages: number;
  totalPages: number;
  /** 失败原因（status=failed 时） */
  error?: string;
  /** 自动下载新话加入的（界面标注用） */
  auto?: boolean;
  addedAt: number;
}

export interface DownloadRequest {
  sourceId: string;
  mangaId: string;
  mangaTitle: string;
  coverUrl?: string;
  chapter: Chapter;
  chapterTitle: string;
  auto?: boolean;
}

function isTask(v: unknown): v is DownloadTask {
  if (!v || typeof v !== "object") return false;
  const t = v as Record<string, unknown>;
  const ch = t.chapter as Record<string, unknown> | null;
  return (
    typeof t.key === "string" &&
    typeof t.sourceId === "string" &&
    typeof t.mangaId === "string" &&
    typeof t.mangaTitle === "string" &&
    typeof t.chapterTitle === "string" &&
    !!ch && typeof ch === "object" &&
    typeof ch.id === "string" && typeof ch.title === "string"
  );
}

function loadQueue(): { paused: boolean; tasks: DownloadTask[] } {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return { paused: false, tasks: [] };
    const v = JSON.parse(raw) as { paused?: unknown; tasks?: unknown };
    const tasks = Array.isArray(v?.tasks) ? v.tasks.filter(isTask) : [];
    for (const t of tasks) {
      // 上次退出时正在下载的，回来重新排队（已缓存的页会命中本地缓存，快进）
      if (t.status === "downloading") t.status = "queued";
      if (t.status !== "queued" && t.status !== "failed") t.status = "queued";
      t.donePages = typeof t.donePages === "number" ? t.donePages : 0;
      t.totalPages = typeof t.totalPages === "number" ? t.totalPages : 0;
      t.addedAt = typeof t.addedAt === "number" ? t.addedAt : Date.now();
    }
    return { paused: v?.paused === true, tasks };
  } catch {
    return { paused: false, tasks: [] };
  }
}

const loadedQueue = loadQueue();
/** 下载队列（排队在前按加入顺序，失败的留在队里等重试/移除） */
export const downloadQueue = reactive<DownloadTask[]>(loadedQueue.tasks);
/** 队列暂停：不再启动新任务，正在下载的下完当前话后停 */
export const downloadQueueState = reactive({ paused: loadedQueue.paused });

function persistQueue() {
  try {
    localStorage.setItem(
      QUEUE_KEY,
      JSON.stringify({ paused: downloadQueueState.paused, tasks: downloadQueue }),
    );
  } catch {
    // 存不下时队列只在本次运行有效，不阻塞下载本身
  }
}

function syncProgressText(task: DownloadTask) {
  if (task.status === "queued") downloading[task.key] = "排队中";
  else if (task.status === "downloading") {
    downloading[task.key] = task.totalPages
      ? `下载 ${Math.min(task.donePages + 1, task.totalPages)}/${task.totalPages}`
      : "获取页列表…";
  } else delete downloading[task.key];
}
for (const t of downloadQueue) syncProgressText(t);

/** 单话下载的等待者（downloadChapter 的 Promise），按 key 存 */
const waiters = new Map<
  string,
  { resolve: (r: DownloadedChapter) => void; reject: (e: Error) => void }[]
>();
/** 已请求取消的正在下载任务 key */
const cancelRequested = new Set<string>();

function settleWaiters(key: string, rec?: DownloadedChapter, err?: Error) {
  const list = waiters.get(key);
  if (!list) return;
  waiters.delete(key);
  for (const w of list) {
    if (rec) w.resolve(rec);
    else w.reject(err ?? new Error("下载已取消"));
  }
}

function removeTask(task: DownloadTask) {
  const i = downloadQueue.indexOf(task);
  if (i >= 0) downloadQueue.splice(i, 1);
  delete downloading[task.key];
  persistQueue();
}

export function getDownloadTask(
  sourceId: string,
  mangaId: string,
  chapterId: string,
): DownloadTask | undefined {
  const key = downloadKey(sourceId, mangaId, chapterId);
  return downloadQueue.find((t) => t.key === key);
}

export interface EnqueueResult {
  added: number;
  /** 已下载跳过 */
  skippedDownloaded: number;
  /** 已在队列（排队/下载中/失败待重试）跳过 */
  skippedQueued: number;
}

/**
 * 批量加入下载队列：已下载、已在队列的自动跳过并计数。
 * 本地漫画不进队列（文件已在本机）。
 */
export function enqueueDownloads(requests: DownloadRequest[]): EnqueueResult {
  const result: EnqueueResult = { added: 0, skippedDownloaded: 0, skippedQueued: 0 };
  for (const r of requests) {
    if (r.sourceId === "local") continue;
    const key = downloadKey(r.sourceId, r.mangaId, r.chapter.id);
    if (downloads[key]) {
      result.skippedDownloaded++;
      continue;
    }
    if (downloadQueue.some((t) => t.key === key)) {
      result.skippedQueued++;
      continue;
    }
    const task: DownloadTask = {
      key,
      sourceId: r.sourceId,
      mangaId: r.mangaId,
      mangaTitle: r.mangaTitle,
      coverUrl: r.coverUrl,
      chapter: r.chapter,
      chapterTitle: r.chapterTitle,
      status: "queued",
      donePages: 0,
      totalPages: 0,
      auto: r.auto,
      addedAt: Date.now(),
    };
    downloadQueue.push(task);
    syncProgressText(task);
    result.added++;
  }
  if (result.added) {
    persistQueue();
    pumpQueue();
  }
  return result;
}

/** 取消一个任务：排队/失败的直接移除；正在下载的在当前页抓完后停。 */
export function cancelDownloadTask(key: string): boolean {
  const task = downloadQueue.find((t) => t.key === key);
  if (!task) return false;
  if (task.status === "downloading") {
    cancelRequested.add(key);
    downloading[key] = "取消中…";
    return true;
  }
  removeTask(task);
  settleWaiters(key, undefined, new Error("下载已取消"));
  return true;
}

/** 重试失败的任务（回到队尾排队）。 */
export function retryDownloadTask(key: string): boolean {
  const task = downloadQueue.find((t) => t.key === key);
  if (!task || task.status !== "failed") return false;
  task.status = "queued";
  task.error = undefined;
  task.donePages = 0;
  task.totalPages = 0;
  // 移到队尾，不插队正在排的
  downloadQueue.splice(downloadQueue.indexOf(task), 1);
  downloadQueue.push(task);
  syncProgressText(task);
  persistQueue();
  pumpQueue();
  return true;
}

export function retryAllFailedDownloads(): number {
  const failed = downloadQueue.filter((t) => t.status === "failed");
  for (const t of failed) retryDownloadTask(t.key);
  return failed.length;
}

/** 取消全部排队中的任务（正在下载的不动，失败的保留等重试）。 */
export function cancelQueuedDownloads(): number {
  const queued = downloadQueue.filter((t) => t.status === "queued");
  for (const t of queued) cancelDownloadTask(t.key);
  return queued.length;
}

/** 清掉全部失败任务记录。 */
export function clearFailedDownloads(): number {
  const failed = downloadQueue.filter((t) => t.status === "failed");
  for (const t of failed) {
    removeTask(t);
    settleWaiters(t.key, undefined, new Error("下载已取消"));
  }
  return failed.length;
}

export function setDownloadQueuePaused(paused: boolean) {
  downloadQueueState.paused = paused;
  persistQueue();
  if (!paused) pumpQueue();
}

/** 并发数调大后手动踢一脚队列，让新名额立刻生效。 */
export function kickDownloadQueue() {
  pumpQueue();
}

function concurrencyLimit(): number {
  const n = Math.round(settings.downloadConcurrency);
  return Number.isFinite(n) ? Math.min(3, Math.max(1, n)) : 2;
}

/** 仅 WiFi 下载时队列是否在等 WiFi（设置页提示用） */
export const downloadWifiWait = reactive({ waiting: false });
let wifiRetryTimer: ReturnType<typeof setTimeout> | undefined;

async function wifiGateOpen(): Promise<boolean> {
  if (!settings.downloadWifiOnly) return true;
  const info = await networkInfo();
  // Web/桌面判不了网络类型：放行，设置页明说只在安卓 App 内生效
  if (!info) return true;
  return info.wifi;
}

function pumpQueue() {
  if (downloadQueueState.paused) return;
  if (settings.downloadWifiOnly) {
    void wifiGateOpen().then((open) => {
      downloadWifiWait.waiting = !open;
      if (open) pumpQueueNow();
      else {
        // 等 WiFi：30 秒后再探，连上 WiFi 后队列自己续跑
        clearTimeout(wifiRetryTimer);
        wifiRetryTimer = setTimeout(pumpQueue, 30000);
      }
    });
    return;
  }
  downloadWifiWait.waiting = false;
  pumpQueueNow();
}

function pumpQueueNow() {
  if (downloadQueueState.paused) return;
  let running = downloadQueue.filter((t) => t.status === "downloading").length;
  for (const task of [...downloadQueue]) {
    if (running >= concurrencyLimit()) break;
    if (task.status !== "queued") continue;
    running++;
    void runTask(task);
  }
}

async function runTask(task: DownloadTask) {
  task.status = "downloading";
  task.error = undefined;
  task.donePages = 0;
  task.totalPages = 0;
  syncProgressText(task);
  persistQueue();
  try {
    const pages = await getSource(task.sourceId).pages(task.chapter.id, task.mangaId);
    if (!pages.length) throw new Error("这一话没有图片");
    task.totalPages = pages.length;
    const storedPages: PageImage[] = [];
    for (const [i, page] of pages.entries()) {
      if (cancelRequested.has(task.key)) throw new Error("下载已取消");
      task.donePages = i;
      syncProgressText(task);
      if (page.onResponse) {
        // 加密图：密文过不了 Rust 魔数校验，先取原始字节在
        // JS 侧变换（含条带/脚本像素改写），明文落图片缓存；
        // 记录不存函数/改写声明，只留 onResponseDone，离线
        // 直读缓存明文。变换失败整话报错，不存一话密文。
        const blob = await pageImageBlob(page);
        await storeCachedImage(
          page.url, new Uint8Array(await blob.arrayBuffer()));
        storedPages.push({
          url: page.url,
          headers: page.headers,
          onResponseDone: true,
        });
      } else {
        const resolved = await resolveImageUrl(page.url, page.headers);
        if (isTauri && resolved === page.url && !page.url.startsWith("data:")) {
          throw new Error(`第 ${i + 1} 页图片下载失败（源站拦截或网络问题）`);
        }
        // 解扰页：原图已落磁盘缓存，记录里带条带数/脚本，
        // 离线阅读时前端从缓存原图改写；下载时先实跑一遍改写
        // 验证能解扰（失败让整话下载报错，不存一话乱序图），
        // 结果进会话缓存，打开阅读直接命中
        if (needsImageModify(page)) {
          await resolvePageImageUrl(page);
        }
        storedPages.push(page);
      }
      task.donePages = i + 1;
    }
    if (cancelRequested.has(task.key)) throw new Error("下载已取消");
    const record: DownloadedChapter = {
      sourceId: task.sourceId,
      mangaId: task.mangaId,
      mangaTitle: task.mangaTitle,
      coverUrl: task.coverUrl,
      chapterId: task.chapter.id,
      chapterTitle: task.chapterTitle,
      pages: storedPages,
      downloadedAt: Date.now(),
    };
    downloads[task.key] = record;
    if (!persist()) {
      delete downloads[task.key];
      throw new Error("下载记录保存失败：本地存储空间不足，请清理缓存后重试");
    }
    removeTask(task);
    settleWaiters(task.key, record);
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    if (cancelRequested.has(task.key) || err.message === "下载已取消") {
      removeTask(task);
      settleWaiters(task.key, undefined, new Error("下载已取消"));
    } else {
      task.status = "failed";
      task.error = err.message;
      syncProgressText(task);
      persistQueue();
      settleWaiters(task.key, undefined, err);
    }
  } finally {
    cancelRequested.delete(task.key);
    pumpQueue();
  }
}

/**
 * 下载整话（单话入口，内部走同一队列受并发限制）：
 * 已下载直接返回记录；已在队列则等它下完；失败/取消时 reject。
 */
export function downloadChapter(args: DownloadRequest): Promise<DownloadedChapter> {
  const key = downloadKey(args.sourceId, args.mangaId, args.chapter.id);
  const existing = downloads[key];
  if (existing) return Promise.resolve(existing);
  const task = downloadQueue.find((t) => t.key === key);
  if (task?.status === "failed") retryDownloadTask(key);
  else if (!task) enqueueDownloads([args]);
  return new Promise<DownloadedChapter>((resolve, reject) => {
    const list = waiters.get(key) ?? [];
    list.push({ resolve, reject });
    waiters.set(key, list);
  });
}

export function removeDownload(key: string) {
  delete downloads[key];
  persist();
}

export function clearDownloads() {
  for (const k of Object.keys(downloads)) delete downloads[k];
  persist();
}

/** 备份恢复用：整体替换下载记录（图片文件本身不在备份里，恢复后需重新下载图片）。
 *  队列一并清空，避免恢复后还按旧队列下载。 */
export function replaceDownloads(records: Record<string, DownloadedChapter>) {
  for (const t of [...downloadQueue]) {
    if (t.status === "downloading") cancelRequested.add(t.key);
    else {
      removeTask(t);
      settleWaiters(t.key, undefined, new Error("下载已取消"));
    }
  }
  for (const k of Object.keys(downloads)) delete downloads[k];
  Object.assign(downloads, records);
  persist();
}

/** 已下载章节全部页 URL：清缓存/上限淘汰时保护这些图片不被删 */
export function protectedDownloadUrls(): string[] {
  const urls: string[] = [];
  for (const rec of Object.values(downloads)) {
    for (const page of rec.pages) urls.push(page.url);
  }
  return urls;
}

/** 按设置的图片缓存上限淘汰最旧缓存（已下载章节图片保留） */
export async function trimCacheToLimit(): Promise<number | null> {
  const mb = settings.imageCacheLimitMb;
  if (!mb) return null;
  return trimImageCache(mb * 1024 * 1024, protectedDownloadUrls());
}

// App 启动续跑上次没下完的队列（暂停状态下不跑）
pumpQueue();
