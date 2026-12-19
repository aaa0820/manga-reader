import { httpGetJson } from "../platform";
import type { Chapter, MangaDetail, MangaSource, MangaSummary, PageImage } from "../types";

/**
 * 演示源：MangaDex 官方公开 API（https://api.mangadex.org）。
 * 读取接口免登录；遵守其限速（约 5 请求/秒、at-home 40 次/分钟），
 * 章节署名汉化组。仅作演示与接口验证，不内置任何盗版源。
 */

const API = "https://api.mangadex.org";

/**
 * MangaDex 会把浏览器样式的 UA 当机器人拦截（返回挑战页 HTML，
 * 前端 JSON.parse 直接报 "Unexpected token '<'"）。内置源必须带
 * 明确的应用 UA；Rust 层默认的桌面 Chrome UA 不能用在这里。
 * （浏览器预览环境 fetch 设不了 UA，会被忽略，用浏览器自身 UA。）
 */
const MD_HEADERS = {
  Accept: "application/json",
  "User-Agent":
    "MangaReader/0.1.0 (open-source manga reader; +https://github.com/aaa0820/manga-reader)",
};

function mdGet<T>(url: string): Promise<T> {
  return httpGetJson<T>(url, MD_HEADERS);
}
const UPLOADS = "https://uploads.mangadex.org";

interface LocalizedText {
  [lang: string]: string | undefined;
}

interface Relationship {
  type: string;
  id: string;
  attributes?: Record<string, unknown>;
}

interface MangaEntity {
  id: string;
  attributes: {
    title: LocalizedText;
    altTitles: LocalizedText[];
    description: LocalizedText;
    status?: string;
    tags?: { attributes: { name: LocalizedText } }[];
  };
  relationships: Relationship[];
}

function pickText(text: LocalizedText | undefined): string {
  if (!text) return "";
  for (const lang of ["zh", "zh-hk", "ja", "en"]) {
    if (text[lang]) return text[lang] as string;
  }
  const first = Object.values(text).find(Boolean);
  return first ?? "";
}

function coverUrl(manga: MangaEntity): string | undefined {
  const cover = manga.relationships.find((r) => r.type === "cover_art");
  const fileName = cover?.attributes?.fileName as string | undefined;
  return fileName ? `${UPLOADS}/covers/${manga.id}/${fileName}.256.jpg` : undefined;
}

function authorName(manga: MangaEntity): string | undefined {
  const author = manga.relationships.find((r) => r.type === "author");
  return author?.attributes?.name as string | undefined;
}

function toSummary(manga: MangaEntity): MangaSummary {
  return {
    id: manga.id,
    sourceId: "mangadex",
    title: pickText(manga.attributes.title) || "（无标题）",
    coverUrl: coverUrl(manga),
    author: authorName(manga),
    status: manga.attributes.status,
  };
}

const RATING_PARAMS =
  "contentRating[]=safe&contentRating[]=suggestive";

async function listManga(order: string, page: number, keyword = "") {
  const limit = 24;
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String((page - 1) * limit),
  });
  if (keyword.trim()) params.set("title", keyword.trim());
  const url =
    `${API}/manga?${params}&${order}&${RATING_PARAMS}` +
    `&includes[]=cover_art&includes[]=author&hasAvailableChapters=true`;
  const data = await mdGet<{ data: MangaEntity[]; total: number }>(url);
  return { items: data.data.map(toSummary), total: data.total, limit };
}

export const mangadexSource: MangaSource = {
  id: "mangadex",
  name: "MangaDex（演示）",
  description: "MangaDex 官方公开 API，免登录演示源",
  webUrl: "https://mangadex.org",
  mangaWebUrl: (mangaId) => `https://mangadex.org/title/${mangaId}`,

  explore: [
    {
      title: "热门",
      async load(page) {
        const r = await listManga("order[followedCount]=desc", page);
        return { items: r.items, maxPage: Math.ceil(r.total / r.limit) };
      },
    },
    {
      title: "最近更新",
      async load(page) {
        const r = await listManga("order[latestUploadedChapter]=desc", page);
        return { items: r.items, maxPage: Math.ceil(r.total / r.limit) };
      },
    },
  ],

  async search(keyword, page = 1) {
    const order = keyword.trim()
      ? "order[relevance]=desc"
      : "order[followedCount]=desc";
    return (await listManga(order, page, keyword)).items;
  },

  async detail(mangaId) {
    const url = `${API}/manga/${mangaId}?includes[]=cover_art&includes[]=author`;
    const data = await mdGet<{ data: MangaEntity }>(url);
    const manga = data.data;
    const detail: MangaDetail = {
      ...toSummary(manga),
      description: pickText(manga.attributes.description),
      tags: (manga.attributes.tags ?? [])
        .map((t) => pickText(t.attributes.name))
        .filter(Boolean)
        .slice(0, 12),
    };
    return detail;
  },

  async chapters(mangaId) {
    const chapters: Chapter[] = [];
    const limit = 500;
    let offset = 0;
    // feed 一次最多 500 条，长篇连载需要翻页拉全
    for (;;) {
      const url =
        `${API}/manga/${mangaId}/feed?limit=${limit}&offset=${offset}` +
        `&order[volume]=asc&order[chapter]=asc` +
        `&translatedLanguage[]=zh&translatedLanguage[]=zh-hk&translatedLanguage[]=en` +
        `&${RATING_PARAMS}&includes[]=scanlation_group`;
      const data = await mdGet<{
        data: {
          id: string;
          attributes: {
            volume: string | null;
            chapter: string | null;
            title: string | null;
            translatedLanguage: string;
            pages: number;
            externalUrl: string | null;
            publishAt?: string | null;
            readableAt?: string | null;
          };
          relationships: Relationship[];
        }[];
        total: number;
      }>(url);
      for (const c of data.data) {
        // 外链章节（跳转到官方站）没有页面图片，跳过
        if (c.attributes.externalUrl || c.attributes.pages === 0) continue;
        const group = c.relationships.find((r) => r.type === "scanlation_group");
        chapters.push({
          id: c.id,
          title: c.attributes.title || "",
          number: c.attributes.chapter ?? undefined,
          volume: c.attributes.volume ?? undefined,
          language: c.attributes.translatedLanguage,
          pageCount: c.attributes.pages,
          group: group?.attributes?.name as string | undefined,
          date: c.attributes.publishAt ?? c.attributes.readableAt ?? undefined,
        });
      }
      offset += data.data.length;
      if (offset >= data.total || data.data.length === 0) break;
    }
    return chapters;
  },

  async pages(chapterId) {
    const data = await mdGet<{
      baseUrl: string;
      chapter: { hash: string; data: string[]; dataSaver: string[] };
    }>(`${API}/at-home/server/${chapterId}`);
    // dataSaver 是压缩版，体积小、加载快，移动网络更友好
    const files = data.chapter.dataSaver.length
      ? data.chapter.dataSaver
      : data.chapter.data;
    const quality = data.chapter.dataSaver.length ? "data-saver" : "data";
    return files.map<PageImage>((file) => ({
      url: `${data.baseUrl}/${quality}/${data.chapter.hash}/${file}`,
      // at-home 图片域名同样拦浏览器 UA，必须带应用 UA
      headers: { "User-Agent": MD_HEADERS["User-Agent"] },
    }));
  },
};
