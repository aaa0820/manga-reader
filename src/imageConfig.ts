/**
 * 图片加载配置注册表：源的 onThumbnailLoad/onImageLoad 给封面等图片
 * 附带的请求头（防盗链 Referer 等）、改写后的 URL 与响应字节变换
 * （onResponse，如加密图解密）。
 *
 * 背景：不少 Venera 源（如 jcomic.net）的封面必须带 Referer 才能拉到，
 * 源通过 comic.onThumbnailLoad(url) -> {url, headers} 声明。以前适配层
 * 只在阅读页用了 onImageLoad，封面通道（CachedImage -> resolveImageUrl）
 * 拿不到这些头，cache_image 被图床 403、直连回退也 403，封面全空白。
 *
 * 做法：适配层在拿到列表/详情时把每张封面的配置注册到这里（按原 URL
 * 索引），platform 的图片通道在调用方没自带 headers 时查表补上。
 * 这样首页轮播/网格、搜索、详情、书架、历史所有走 CachedImage 的
 * 地方都自动受益，不用逐个组件传 headers。
 * 注册表持久化到 localStorage（上限 500 条，FIFO 淘汰），重启后
 * 书架/历史里的旧封面也能带上头；不进备份（只是防盗链头，可再生）。
 * onResponse 是函数不可序列化，只存内存表；变换后的明文会落 Rust
 * 图片缓存，重启后无函数也能命中明文缓存显示，缓存被清则等源
 * 列表/详情再次注册后恢复。
 */

export type ImageOnResponse = (
  data: ArrayBuffer,
) => ArrayBuffer | Uint8Array | Promise<ArrayBuffer | Uint8Array>;

export interface ImageLoadConfig {
  /** 改写后的图片 URL（与原 URL 不同时才有） */
  url?: string;
  headers?: Record<string, string>;
  /** 响应字节变换（Venera onResponse），只在内存里 */
  onResponse?: ImageOnResponse;
}

const STORAGE_KEY = "manga-reader.image-config.v1";
const MAX_ENTRIES = 500;

let cache: Map<string, ImageLoadConfig> | null = null;
/** onResponse 函数表（不可持久化，与 cache 同步淘汰） */
const onResponseMap = new Map<string, ImageOnResponse>();

function load(): Map<string, ImageLoadConfig> {
  if (cache) return cache;
  cache = new Map();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, ImageLoadConfig>) : {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v === "object") cache.set(k, v);
    }
  } catch {
    /* 损坏就当空表，重新注册即可 */
  }
  return cache;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      // onResponse 函数不进持久化，只存 url/headers
      const plain: Record<string, ImageLoadConfig> = {};
      for (const [k, v] of load()) {
        plain[k] = { url: v.url, headers: v.headers };
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(plain));
    } catch {
      /* 存不下就算了，本次会话内存表仍有效 */
    }
  }, 500);
}

export function registerImageConfig(url: string, cfg: ImageLoadConfig) {
  if (!url || (!cfg.url && !cfg.headers && !cfg.onResponse)) return;
  const map = load();
  // 重新插入以刷新 FIFO 顺序
  map.delete(url);
  map.set(url, { url: cfg.url, headers: cfg.headers });
  if (cfg.onResponse) onResponseMap.set(url, cfg.onResponse);
  else onResponseMap.delete(url);
  while (map.size > MAX_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
    onResponseMap.delete(oldest);
  }
  scheduleSave();
}

export function lookupImageConfig(url: string): ImageLoadConfig | undefined {
  const cfg = load().get(url);
  const onResponse = onResponseMap.get(url);
  if (!cfg && !onResponse) return undefined;
  return { ...cfg, onResponse };
}
