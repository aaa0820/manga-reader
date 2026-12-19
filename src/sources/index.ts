import { ref } from "vue";
import type { MangaSource } from "../types";
import { mangadexSource } from "./mangadex";
import { mockSource } from "./mock";
import { customSources } from "./venera";

/** 内置演示源 + 用户添加的 Venera 源（启用中的）。软件本身不带漫画内容。 */
export const builtinSources: MangaSource[] = [mangadexSource, mockSource];

/** 源列表变化时自增，界面据此刷新 */
export const sourcesVersion = ref(0);
export function bumpSources() { sourcesVersion.value++; }

export function listSources(): MangaSource[] {
  void sourcesVersion.value;
  return [...builtinSources, ...customSources()];
}

export function getSource(id: string): MangaSource {
  const source = listSources().find((s) => s.id === id);
  if (!source) throw new Error(`未知的漫画源：${id}（可能已被删除或停用）`);
  return source;
}
