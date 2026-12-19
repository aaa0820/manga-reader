/**
 * 离线下载：整话图片逐页走 Rust cache_image 落盘缓存，
 * 下载记录（页 URL + 请求头）存 localStorage。
 * 阅读器打开已下载章节时优先用记录里的页列表，图片命中本地缓存，
 * 没网也能读（Tauri 环境；浏览器预览只记录 URL，不落盘）。
 */
import { reactive } from "vue";
import { isTauri, resolveImageUrl } from "./platform";
import { getSource } from "./sources";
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

/** 正在下载的章节 key -> 进度文案，界面据此显示转圈/百分比 */
export const downloading = reactive<Record<string, string>>({});

/**
 * 下载整话：拉页列表后逐页缓存图片（串行，避免触发源站限流）。
 * 任一页缓存失败（Tauri 下 resolveImageUrl 回退原 URL 视为失败）则报错，
 * 不写记录，避免「已下载」但离线打不开。
 */
export async function downloadChapter(args: {
  sourceId: string;
  mangaId: string;
  mangaTitle: string;
  coverUrl?: string;
  chapter: Chapter;
  chapterTitle: string;
}): Promise<DownloadedChapter> {
  const key = downloadKey(args.sourceId, args.mangaId, args.chapter.id);
  if (downloading[key]) throw new Error("这一话正在下载");
  downloading[key] = "获取页列表…";
  try {
    const pages = await getSource(args.sourceId).pages(args.chapter.id, args.mangaId);
    if (!pages.length) throw new Error("这一话没有图片");
    for (const [i, page] of pages.entries()) {
      downloading[key] = `下载 ${i + 1}/${pages.length}`;
      const resolved = await resolveImageUrl(page.url, page.headers);
      if (isTauri && resolved === page.url && !page.url.startsWith("data:")) {
        throw new Error(`第 ${i + 1} 页图片下载失败（源站拦截或网络问题）`);
      }
    }
    const record: DownloadedChapter = {
      sourceId: args.sourceId,
      mangaId: args.mangaId,
      mangaTitle: args.mangaTitle,
      coverUrl: args.coverUrl,
      chapterId: args.chapter.id,
      chapterTitle: args.chapterTitle,
      pages,
      downloadedAt: Date.now(),
    };
    downloads[key] = record;
    if (!persist()) {
      delete downloads[key];
      throw new Error("下载记录保存失败：本地存储空间不足，请清理缓存后重试");
    }
    return record;
  } finally {
    delete downloading[key];
  }
}

export function removeDownload(key: string) {
  delete downloads[key];
  persist();
}

export function clearDownloads() {
  for (const k of Object.keys(downloads)) delete downloads[k];
  persist();
}

/** 备份恢复用：整体替换下载记录（图片文件本身不在备份里，恢复后需重新下载图片）。 */
export function replaceDownloads(records: Record<string, DownloadedChapter>) {
  for (const k of Object.keys(downloads)) delete downloads[k];
  Object.assign(downloads, records);
  persist();
}
