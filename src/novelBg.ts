import { ref } from "vue";

/**
 * 小说阅读自定义背景图（照 Legado 界面面板背景）：用户选图后长边缩到
 * 1600px、转 JPEG 存 IndexedDB（localStorage 装不下），DOM 阅读层与
 * 仿真卷页 canvas 位图共用同一张图。背景图不进备份，换机需重新导入。
 * 只做小说阅读背景，不做 App 全局壁纸（用户此前明确删过全局壁纸）。
 */
const DB_NAME = "manga-reader-novel-bg";
const STORE = "bg";
const KEY = "custom";
const MAX_EDGE = 1600;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idb<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = run(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

interface StoredBg { name: string; blob: Blob; luminance: number }

/** 当前背景图 objectURL（界面面板缩略图 + 阅读层共用），无图为空 */
export const novelBgUrl = ref("");
/** 卷页 canvas 绘制用的位图 */
export const novelBgBitmap = ref<ImageBitmap | null>(null);
let loadedFor = "";

function setCurrent(blob: Blob, name: string, bitmap: ImageBitmap) {
  if (novelBgUrl.value) URL.revokeObjectURL(novelBgUrl.value);
  novelBgUrl.value = URL.createObjectURL(blob);
  novelBgBitmap.value = bitmap;
  loadedFor = name;
}

/** 采样平均亮度 0-1，供文字颜色自动适配 */
function sampleLuminance(bitmap: ImageBitmap): number {
  const c = document.createElement("canvas");
  c.width = 32; c.height = 32;
  const ctx = c.getContext("2d");
  if (!ctx) return 0.5;
  ctx.drawImage(bitmap, 0, 0, 32, 32);
  const d = ctx.getImageData(0, 0, 32, 32).data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) {
    sum += (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
  }
  return sum / (d.length / 4);
}

/** 导入背景图：校验、长边缩放压缩、存 IndexedDB 并立即生效 */
export async function importNovelBg(file: File): Promise<{ name: string; luminance: number }> {
  if (!/^image\//.test(file.type)) throw new Error("请选择图片文件");
  if (file.size > 20 * 1024 * 1024) throw new Error("图片超过 20MB，太大了");
  const src = await createImageBitmap(file).catch(() => { throw new Error("这张图片读不出来，换一张试试"); });
  const scale = Math.min(1, MAX_EDGE / Math.max(src.width, src.height));
  const w = Math.max(1, Math.round(src.width * scale));
  const h = Math.max(1, Math.round(src.height * scale));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("图片处理失败");
  ctx.drawImage(src, 0, 0, w, h);
  src.close();
  const blob = await new Promise<Blob | null>((res) => c.toBlob(res, "image/jpeg", 0.82));
  if (!blob) throw new Error("图片处理失败");
  const bitmap = await createImageBitmap(blob);
  const luminance = sampleLuminance(bitmap);
  const name = file.name.replace(/\.[^.]+$/, "").slice(0, 40) || "自定义背景";
  await idb("readwrite", (s) => s.put({ name, blob, luminance } satisfies StoredBg, KEY));
  setCurrent(blob, name, bitmap);
  return { name, luminance };
}

/** 进阅读器/开界面面板时把已导入背景图加载回来；没有或失败返回 false */
export async function ensureNovelBgLoaded(expectedName: string): Promise<boolean> {
  if (!expectedName) return false;
  if (loadedFor === expectedName && novelBgUrl.value) return true;
  try {
    const stored = await idb<StoredBg | undefined>("readonly", (s) => s.get(KEY));
    if (!stored?.blob) return false;
    const bitmap = await createImageBitmap(stored.blob);
    setCurrent(stored.blob, stored.name, bitmap);
    return true;
  } catch {
    return false;
  }
}

export async function removeNovelBg(): Promise<void> {
  loadedFor = "";
  if (novelBgUrl.value) URL.revokeObjectURL(novelBgUrl.value);
  novelBgUrl.value = "";
  novelBgBitmap.value?.close();
  novelBgBitmap.value = null;
  try { await idb("readwrite", (s) => s.delete(KEY)); } catch { /* 忽略 */ }
}
