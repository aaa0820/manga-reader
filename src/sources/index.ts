import type { MangaSource } from "../types";
import { mangadexSource } from "./mangadex";
import { mockSource } from "./mock";

/**
 * 已注册的漫画源。里程碑 1 先内置两个演示源；
 * 后续里程碑改为运行时从外部 JS 文件/URL 加载用户添加的源，
 * 并在此处做 Venera 源格式适配。
 */
export const sources: MangaSource[] = [mangadexSource, mockSource];

export function getSource(id: string): MangaSource {
  const source = sources.find((s) => s.id === id);
  if (!source) throw new Error(`未知的漫画源：${id}`);
  return source;
}
