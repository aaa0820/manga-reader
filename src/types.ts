/**
 * 漫画源插件接口定义。
 *
 * 软件本身不带任何漫画内容；每个漫画源是一个实现 MangaSource 的 JS 插件，
 * 由用户自行添加。后续里程碑会支持从外部文件/URL 加载源，并尽量兼容
 * Venera 的 JS 源格式（在其接口外做一层适配）。
 */

/** 搜索/发现列表里的一部漫画（摘要） */
export interface MangaSummary {
  /** 源内唯一 ID */
  id: string;
  /** 所属源 ID */
  sourceId: string;
  title: string;
  coverUrl?: string;
  author?: string;
  /** 连载状态等简短说明 */
  status?: string;
  /** 标签（源在列表里给时才有；关键词屏蔽/成人判定用） */
  tags?: string[];
  /** 源明确标记为成人内容 */
  adult?: boolean;
  /** 内容类型（本地书漫画/小说混排时逐本标记），缺省按源 type */
  kind?: SourceType;
}

/** 漫画详情 */
export interface MangaDetail extends MangaSummary {
  description?: string;
  tags?: string[];
}

/** 一话/一章 */
export interface Chapter {
  id: string;
  title: string;
  /** 话数（字符串，因为可能有 10.5 这种） */
  number?: string;
  volume?: string;
  /** 翻译语言，如 zh / en */
  language?: string;
  /** 页数（源能提供时） */
  pageCount?: number;
  /** 本章字数（小说源/本地文字书能提供时，目录展示用） */
  wordCount?: number;
  /** 汉化组/发布者（按源站规范需要署名时使用） */
  group?: string;
  /** 发布日期（ISO 字符串或源给的日期文案；源不提供时省略） */
  date?: string;
}

/** 阅读器里的一页图片 */
export interface PageImage {
  url: string;
  /**
   * 拉取图片时需要带的请求头（防盗链 Referer 等）。
   * Tauri 环境下会交给 Rust 核心代抓并缓存；浏览器预览环境无法设置
   * 自定义头，只能直连，个别源可能因此裂图。
   */
  headers?: Record<string, string>;
  /**
   * 源声明的图片改写（Venera onImageLoad 的 modifyImage 脚本）：
   * 脚本里定义 modifyImage(image) 返回改写后的图，宿主提供
   * Image shim（width/height、Image.empty、fillImageRangeAt）执行。
   * 典型用途是禁漫类站点的条带乱序解扰；封面不带此字段。
   */
  modifyImage?: string;
  /**
   * 条带解扰条数（源额外声明的直排参数）：>1 时宿主把图片按
   * 此条数横切后逆序拼接（余数并入最后一条），与 modifyImage
   * 脚本等价但不用执行脚本，保存/CBZ 导出走 Rust 同算法。
   */
  descrambleNum?: number;
  /**
   * 源声明的响应字节变换（Venera onImageLoad 的 onResponse）：
   * 宿主取到原始字节后在 JS 侧调用，返回值当图片字节用。
   * 典型用途是加密图解密（漫蛙2Plus AES-256-CBC）。
   * 函数不可序列化：下载记录里不存它，下载时变换后明文落
   * Rust 图片缓存，记录只留 onResponseDone 标记。
   */
  onResponse?: (
    data: ArrayBuffer,
  ) => ArrayBuffer | Uint8Array | Promise<ArrayBuffer | Uint8Array>;
  /** 下载记录标记：该页已变换、明文在图片缓存里（离线直读） */
  onResponseDone?: boolean;
}

/** 首页发现页的一个分区（如热门 / 最近更新 / 分类 / 排行榜） */
export interface ExploreSection {
  title: string;
  /** 分类型分区：先选分类再加载（如题材列表、排行榜周期） */
  categories?: string[];
  /**
   * 加载一页。page 从 1 开始；category 为 categories 的下标（无分类时忽略）。
   * 返回 items 为平铺列表，parts 为带标题的分组（multiPartPage 型源）；
   * maxPage 未知时省略，hasMore=false 表示没有下一页。
   */
  load(page: number, category?: number): Promise<{
    items?: MangaSummary[];
    parts?: { title: string; items: MangaSummary[] }[];
    maxPage?: number;
    hasMore?: boolean;
  }>;
}

/** 源内容类型：漫画（图片页）/ 小说（文本章）。缺省 comic，旧源不变 */
export type SourceType = "comic" | "novel";

/** 小说一章正文：段落数组（已净化去广告/空行），title 为章名 */
export interface ChapterText {
  title?: string;
  paragraphs: string[];
}

/** 漫画源插件接口：四个核心方法 + 可选的首页发现页 */
export interface MangaSource {
  id: string;
  name: string;
  description: string;
  /** novel 时阅读走 NovelReaderView，pages 不用；缺省 comic */
  type?: SourceType;
  /** 小说源：取一章正文段落。JS 源约定 comic.loadChapter/novel.loadChapter
   *  返回 {title?, paragraphs[] | text}；Legado 书源走 ruleContent */
  chapterText?(chapterId: string, mangaId?: string): Promise<ChapterText>;
  /** 成人源（源声明或用户在源管理手动标记）；NSFW 安全模式据此处理 */
  adult?: boolean;
  /** 源站主页链接（阅读器「原网页」用）；没有的源省略 */
  webUrl?: string;
  /** 某部漫画在源站的页面链接；省略时回退 webUrl */
  mangaWebUrl?(mangaId: string): string | undefined;
  /** 搜索；keyword 为空时返回发现/热门列表 */
  search(keyword: string, page?: number): Promise<MangaSummary[]>;
  /** 漫画详情（不含章节列表） */
  detail(mangaId: string): Promise<MangaDetail>;
  /** 章节列表（按阅读顺序升序） */
  chapters(mangaId: string): Promise<Chapter[]>;
  /** 某一话的全部页面图片 */
  pages(chapterId: string, mangaId?: string): Promise<PageImage[]>;
  /** 首页发现页分区；没有的源首页只能搜索 */
  explore?: ExploreSection[];
}

/** 书架条目 */
export interface ShelfItem {
  sourceId: string;
  mangaId: string;
  title: string;
  coverUrl?: string;
  addedAt: number;
  /** 所属书架分类 id 列表（可多选，空/缺失 = 未分类） */
  categoryIds?: string[];
  /** novel = 小说（书架/历史角标区分），缺省漫画 */
  kind?: SourceType;
}

/** 书架分类 */
export interface ShelfCategory {
  id: string;
  name: string;
  createdAt: number;
  /** 隐藏分类：书架默认不显示该分类及其专属漫画，需手动点「显示隐藏分类」 */
  hidden?: boolean;
}

/** 阅读进度 */
export interface ReadingProgress {
  sourceId: string;
  mangaId: string;
  chapterId: string;
  chapterTitle: string;
  pageIndex: number;
  updatedAt: number;
  /** 以下为历史页展示用，旧记录可能没有，界面需降级显示 */
  mangaTitle?: string;
  coverUrl?: string;
  /** 当前话在章节列表中的下标（0 基）与总话数，用于算整体进度 */
  chapterIndex?: number;
  chapterTotal?: number;
  /** 当前话总页数（小说为本章总段数，pageIndex 为段落下标） */
  pageTotal?: number;
  kind?: SourceType;
}
