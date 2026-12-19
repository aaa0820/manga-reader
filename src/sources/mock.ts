import type { Chapter, MangaDetail, MangaSource, MangaSummary, PageImage } from "../types";

/**
 * 本地演示源：纯模拟数据（虚构作品 + 程序生成的占位页），
 * 无网络时也能完整跑通搜索 → 详情 → 阅读流程，方便开发调试。
 */

interface MockManga {
  id: string;
  title: string;
  author: string;
  status: string;
  description: string;
  hue: number;
  chapterCount: number;
}

const CATALOG: MockManga[] = [
  { id: "mock-1", title: "星港的信使", author: "演示作者 A", status: "ongoing", description: "虚构作品：在轨道星港之间送信的少年，与一封没有收件人的信。（本地演示数据）", hue: 210, chapterCount: 12 },
  { id: "mock-2", title: "山茶花食堂", author: "演示作者 B", status: "ongoing", description: "虚构作品：开在坡道尽头的小食堂，只在雨天营业。（本地演示数据）", hue: 340, chapterCount: 8 },
  { id: "mock-3", title: "纸飞机俱乐部", author: "演示作者 C", status: "completed", description: "虚构作品：放学后天台上的纸飞机比赛，输的人负责打扫教室。（本地演示数据）", hue: 120, chapterCount: 20 },
  { id: "mock-4", title: "深海邮局", author: "演示作者 D", status: "ongoing", description: "虚构作品：海底三千米的邮局，处理沉船里捞上来的旧信。（本地演示数据）", hue: 190, chapterCount: 6 },
  { id: "mock-5", title: "猫的事务所", author: "演示作者 E", status: "ongoing", description: "虚构作品：一只猫开的侦探事务所，委托人也都是猫。（本地演示数据）", hue: 35, chapterCount: 15 },
  { id: "mock-6", title: "雪原列车", author: "演示作者 F", status: "hiatus", description: "虚构作品：每年只发一班的雪原列车，乘客们各自带着秘密。（本地演示数据）", hue: 260, chapterCount: 4 },
];

function placeholderSvg(hue: number, label: string, sub: string, w = 800, h = 1200): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0" stop-color="hsl(${hue},55%,72%)"/>` +
    `<stop offset="1" stop-color="hsl(${(hue + 40) % 360},55%,42%)"/>` +
    `</linearGradient></defs>` +
    `<rect width="${w}" height="${h}" fill="url(#g)"/>` +
    `<text x="50%" y="46%" font-size="54" fill="#fff" text-anchor="middle" font-family="sans-serif">${label}</text>` +
    `<text x="50%" y="54%" font-size="30" fill="rgba(255,255,255,.85)" text-anchor="middle" font-family="sans-serif">${sub}</text>` +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function toSummary(m: MockManga): MangaSummary {
  return {
    id: m.id,
    sourceId: "mock",
    title: m.title,
    author: m.author,
    status: m.status,
    coverUrl: placeholderSvg(m.hue, m.title, m.author, 480, 680),
  };
}

function find(id: string): MockManga {
  const m = CATALOG.find((x) => x.id === id);
  if (!m) throw new Error(`演示源里没有这部漫画：${id}`);
  return m;
}

export const mockSource: MangaSource = {
  id: "mock",
  name: "本地演示",
  description: "虚构作品与占位页，无网络也能跑通全流程",

  explore: [
    {
      title: "推荐",
      async load() {
        return { items: CATALOG.map(toSummary), hasMore: false };
      },
    },
  ],

  async search(keyword) {
    const kw = keyword.trim();
    return CATALOG.filter((m) => !kw || m.title.includes(kw) || m.author.includes(kw)).map(toSummary);
  },

  async detail(mangaId) {
    const m = find(mangaId);
    const detail: MangaDetail = {
      ...toSummary(m),
      description: m.description,
      tags: ["演示", "虚构"],
    };
    return detail;
  },

  async chapters(mangaId) {
    const m = find(mangaId);
    return Array.from({ length: m.chapterCount }, (_, i): Chapter => ({
      id: `${m.id}-ch-${i + 1}`,
      title: `第 ${i + 1} 话`,
      number: String(i + 1),
      language: "zh",
      pageCount: 8,
    }));
  },

  async pages(chapterId) {
    const match = chapterId.match(/^(mock-\d+)-ch-(\d+)$/);
    if (!match) throw new Error(`演示源里没有这一话：${chapterId}`);
    const m = find(match[1]);
    const chapterNo = match[2];
    return Array.from({ length: 8 }, (_, i): PageImage => ({
      url: placeholderSvg(m.hue, `${m.title}`, `第 ${chapterNo} 话 · 第 ${i + 1} 页（演示占位图）`),
    }));
  },
};
