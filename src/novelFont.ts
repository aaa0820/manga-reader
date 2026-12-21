/**
 * 小说导入字体（照 Legado 字体导入）：用户选 ttf/otf/woff/woff2 文件，
 * 原文件存 IndexedDB（localStorage 装不下中文字体），用 FontFace API
 * 注册为 "MangaReaderCustomFont"，DOM 与 canvas 分页共用同一字体栈。
 * 字体文件不进备份（体积大），换机需重新导入，界面明说。
 */
const DB_NAME = "manga-reader-fonts";
const STORE = "fonts";
const KEY = "custom";
export const CUSTOM_FONT_FAMILY = "MangaReaderCustomFont";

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

interface StoredFont { name: string; blob: Blob }

let loadedFor = "";
async function registerFont(blob: Blob, name: string): Promise<void> {
  const buf = await blob.arrayBuffer();
  const face = new FontFace(CUSTOM_FONT_FAMILY, buf);
  await face.load();
  // 同名旧字体先移除，避免重复注册叠加
  for (const f of [...document.fonts]) {
    if (f.family === CUSTOM_FONT_FAMILY) document.fonts.delete(f);
  }
  document.fonts.add(face);
  loadedFor = name;
}

/** 导入字体文件：校验扩展名与体积，存 IndexedDB 并立即注册，返回字体名 */
export async function importNovelFont(file: File): Promise<string> {
  if (!/\.(ttf|otf|woff2?)$/i.test(file.name)) {
    throw new Error("只支持 ttf / otf / woff / woff2 字体文件");
  }
  if (file.size > 30 * 1024 * 1024) throw new Error("字体文件超过 30MB，太大了");
  const name = file.name.replace(/\.(ttf|otf|woff2?)$/i, "");
  // 先注册验证能加载，坏字体不落盘
  await registerFont(file, name);
  await idb("readwrite", (s) => s.put({ name, blob: file } satisfies StoredFont, KEY));
  return name;
}

/** 启动/进阅读器时把已导入字体注册回来；没有或失败返回 false */
export async function ensureCustomFontLoaded(expectedName: string): Promise<boolean> {
  if (!expectedName) return false;
  if (loadedFor === expectedName) return true;
  try {
    const stored = await idb<StoredFont | undefined>("readonly", (s) => s.get(KEY));
    if (!stored?.blob) return false;
    await registerFont(stored.blob, stored.name);
    return true;
  } catch {
    return false;
  }
}

export async function removeNovelFont(): Promise<void> {
  loadedFor = "";
  for (const f of [...document.fonts]) {
    if (f.family === CUSTOM_FONT_FAMILY) document.fonts.delete(f);
  }
  try { await idb("readwrite", (s) => s.delete(KEY)); } catch { /* 忽略 */ }
}
