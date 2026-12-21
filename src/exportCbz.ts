import { isTauri, saveBinaryFile, tauriInvoke } from "./platform";
import { needsImageModify, pageImageBlob } from "./imageModify";
import type { DownloadedChapter } from "./downloads";

/**
 * 下载章节导出 CBZ：已下载整话的图片按页序打包（store 不压缩，
 * 图片本身已压缩），附 ComicInfo.xml 元数据（系列/话名/页数），
 * 导出的文件可再用本地漫画导入读回来，也能给其他阅读器用。
 * Tauri 下 Rust 从图片缓存取原图打包落下载目录（缺页自动补抓）；
 * 浏览器预览前端 fetch 图片手写 zip 后 Blob 下载（防盗链头设不了，
 * 个别源可能失败，App 内不受影响）。
 */

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function comicInfoXml(rec: DownloadedChapter): string {
  const num = rec.chapterTitle.match(/(\d+(?:\.\d+)?)/)?.[1];
  const lines = [
    `<?xml version="1.0" encoding="utf-8"?>`,
    `<ComicInfo xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">`,
    `  <Series>${xmlEscape(rec.mangaTitle)}</Series>`,
    `  <Title>${xmlEscape(rec.chapterTitle)}</Title>`,
    ...(num ? [`  <Number>${num}</Number>`] : []),
    `  <PageCount>${rec.pages.length}</PageCount>`,
    `  <Manga>Yes</Manga>`,
    `</ComicInfo>`,
  ];
  return lines.join("\n");
}

export function cbzFileName(rec: DownloadedChapter): string {
  const clean = (s: string) =>
    s.replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, " ").trim();
  const base = [clean(rec.mangaTitle), clean(rec.chapterTitle)]
    .filter(Boolean)
    .join(" - ");
  return `${base || "manga-chapter"}.cbz`;
}

function extOf(url: string, blobType?: string): string {
  const fromType = blobType?.split("/")[1]?.replace("jpeg", "jpg");
  if (fromType && ["jpg", "png", "webp", "gif", "bmp", "avif"].includes(fromType)) {
    return fromType;
  }
  const ext = url.split(/[?#]/)[0].split(".").pop()?.toLowerCase() ?? "";
  return ["jpg", "jpeg", "png", "webp", "gif", "bmp", "avif"].includes(ext)
    ? ext.replace("jpeg", "jpg")
    : "jpg";
}

/* ---------- 浏览器预览：手写 store 方式 zip（无压缩） ---------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of data) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildStoredZip(files: { name: string; data: Uint8Array }[]): Blob {
  const enc = new TextEncoder();
  const chunks: BlobPart[] = [];
  const central: BlobPart[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true); // version needed
    local.setUint16(6, 0x0800, true); // UTF-8 文件名
    local.setUint16(8, 0, true); // store
    local.setUint32(14, crc, true);
    local.setUint32(18, f.data.length, true);
    local.setUint32(22, f.data.length, true);
    local.setUint16(26, name.length, true);
    chunks.push(local.buffer, name, f.data as BlobPart);

    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, f.data.length, true);
    cen.setUint32(24, f.data.length, true);
    cen.setUint16(28, name.length, true);
    cen.setUint32(42, offset, true);
    central.push(cen.buffer, name);
    offset += 30 + name.length + f.data.length;
  }
  const centralSize = central.reduce(
    (n, c) => n + (c as ArrayBuffer | Uint8Array).byteLength,
    0,
  );
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, end.buffer], {
    type: "application/vnd.comicbook+zip",
  });
}

async function exportInBrowser(rec: DownloadedChapter): Promise<string> {
  const files: { name: string; data: Uint8Array }[] = [
    { name: "ComicInfo.xml", data: new TextEncoder().encode(comicInfoXml(rec)) },
  ];
  const width = String(rec.pages.length).length;
  for (const [i, page] of rec.pages.entries()) {
    // 解扰页打包改写后的图（pageImageBlob 内含改写）
    const blob = needsImageModify(page) || isTauri
      ? await pageImageBlob(page)
      : await (async () => {
          const res = await fetch(page.url);
          if (!res.ok) throw new Error(`第 ${i + 1} 页下载失败（HTTP ${res.status}）`);
          return res.blob();
        })();
    files.push({
      name: `${String(i + 1).padStart(Math.max(4, width), "0")}.${extOf(page.url, blob.type)}`,
      data: new Uint8Array(await blob.arrayBuffer()),
    });
  }
  const name = cbzFileName(rec);
  return saveBinaryFile(name, buildStoredZip(files));
}

/** 导出一话为 CBZ，返回落盘路径（浏览器预览为文件名）。 */
export async function exportChapterCbz(rec: DownloadedChapter): Promise<string> {
  if (!rec.pages.length) throw new Error("这一话没有已下载的页面");
  if (!isTauri) return exportInBrowser(rec);
  // 只有 modifyImage 脚本、没有条带数的页 Rust 改不了，
  // 前端逐页改写后打包落盘；条带数页走 Rust 同算法重排。
  // 带 onResponse 函数的页（未走下载落盘）同理走前端变换；
  // 已下载的加密页记录只有 onResponseDone、明文在图片缓存，
  // Rust 直接打包明文。
  const scriptOnly = rec.pages.some(
    (p) => p.onResponse
      || (needsImageModify(p) && !(p.descrambleNum && p.descrambleNum > 1)),
  );
  if (scriptOnly) return exportInBrowser(rec);
  return tauriInvoke<string>("export_cbz", {
    filename: cbzFileName(rec),
    comicInfo: comicInfoXml(rec),
    pages: rec.pages.map((p) => ({
      url: p.url,
      headers: p.headers ?? {},
      descrambleNum: p.descrambleNum && p.descrambleNum > 1 ? p.descrambleNum : null,
    })),
  });
}
