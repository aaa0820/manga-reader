import { listSources } from "./sources";
import { getProgress, store } from "./store";
import {
  findCandidatesInSource,
  performSwitch,
  type ChapterHint,
  type SwitchCandidate,
} from "./switchSource";
import type { ShelfItem } from "./types";

/**
 * 源迁移：把书架上某个旧源的全部漫画批量迁到新源（批量版智能换源）。
 * 先逐本在目标源搜同名书做预览（相似度 >= 70 默认勾选，低分/没找到
 * 默认不迁，用户可改勾选），确认后逐本执行 performSwitch，
 * 分类、加入时间与阅读进度（对位到同一话）一并保留。
 * 旧源已被删除/停用也能迁（书架条目还在即可），目标源必须启用中。
 * 已下载章节记录不随迁（话 id 对不上新源），迁移后按需重新下载。
 */

export interface MigrationSourceOption {
  sourceId: string;
  /** 源名；源已删除/停用时为 id 本身 */
  name: string;
  /** 书架上该源的漫画数 */
  count: number;
  /** 是否启用中（停用/已删的源只能作为迁出方） */
  enabled: boolean;
}

/** 书架上出现过的源（本地漫画除外），按漫画数降序 */
export function migrationFromOptions(): MigrationSourceOption[] {
  const enabled = new Map(listSources().map((s) => [s.id, s.name]));
  const counts = new Map<string, number>();
  for (const item of store.shelf) {
    if (item.sourceId === "local") continue;
    counts.set(item.sourceId, (counts.get(item.sourceId) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([sourceId, count]) => ({
      sourceId,
      name: enabled.get(sourceId) ?? sourceId,
      count,
      enabled: enabled.has(sourceId),
    }))
    .sort((a, b) => b.count - a.count);
}

export interface MigrationMatch {
  item: ShelfItem;
  /** 目标源最佳匹配（没找到时 undefined） */
  candidate?: SwitchCandidate;
  /** 目标源次选（最佳不满意时界面可切换） */
  alternatives: SwitchCandidate[];
  error?: string;
  /** 是否勾选迁移（预览后用户可改） */
  selected: boolean;
}

/** 自动勾选的相似度门槛：低于此分大概率不是同一本，默认不迁 */
export const MIGRATION_AUTO_SCORE = 70;

const PREVIEW_CONCURRENCY = 2;

/**
 * 逐本在目标源找同名书。onProgress(done, total) 回报进度，
 * 结果按书架顺序返回（并发完成顺序不打乱展示）。
 */
export async function previewMigration(
  fromSourceId: string,
  toSourceId: string,
  onProgress?: (done: number, total: number) => void,
): Promise<MigrationMatch[]> {
  const items = store.shelf.filter((i) => i.sourceId === fromSourceId);
  const matches: MigrationMatch[] = items.map((item) => ({
    item,
    alternatives: [],
    selected: false,
  }));
  let done = 0;
  const queue = matches.map((_, i) => i);
  const workers = Array.from(
    { length: Math.min(PREVIEW_CONCURRENCY, queue.length) },
    async () => {
      for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
        const match = matches[i];
        try {
          const r = await findCandidatesInSource(match.item.title, toSourceId);
          match.candidate = r.candidates[0];
          match.alternatives = r.candidates.slice(1, 4);
          match.selected =
            !!match.candidate && match.candidate.score >= MIGRATION_AUTO_SCORE;
          if (!match.candidate && r.failures.length) {
            match.error = r.failures[0].error;
          }
        } catch (e) {
          match.error = e instanceof Error ? e.message : String(e);
        } finally {
          done++;
          onProgress?.(done, items.length);
        }
      }
    },
  );
  await Promise.all(workers);
  return matches;
}

export interface MigrationOutcome {
  item: ShelfItem;
  ok: boolean;
  /** 成功：对位说明；失败：原因 */
  message: string;
  newTitle?: string;
}

function hintFor(item: ShelfItem): ChapterHint {
  const p = getProgress(item.sourceId, item.mangaId);
  if (!p) return {};
  return {
    title: p.chapterTitle,
    index: p.chapterIndex,
    total: p.chapterTotal,
    pageIndex: p.pageIndex,
  };
}

/**
 * 执行迁移：只迁勾选且有匹配的，逐本串行（避免打爆目标源）。
 * 单本失败不影响其余；两本旧书匹配到同一本新书时后迁的会合并
 * （分类合并、进度保留更靠后的，见 migrateMangaIdentity）。
 */
export async function executeMigration(
  matches: MigrationMatch[],
  onProgress?: (done: number, total: number) => void,
): Promise<MigrationOutcome[]> {
  const todo = matches.filter((m) => m.selected && m.candidate);
  const outcomes: MigrationOutcome[] = [];
  let done = 0;
  for (const match of todo) {
    try {
      const outcome = await performSwitch(
        { sourceId: match.item.sourceId, mangaId: match.item.mangaId },
        match.candidate!,
        hintFor(match.item),
      );
      outcomes.push({
        item: match.item,
        ok: true,
        message: outcome.matchedBy,
        newTitle: outcome.title,
      });
    } catch (e) {
      outcomes.push({
        item: match.item,
        ok: false,
        message: e instanceof Error ? e.message : String(e),
      });
    } finally {
      done++;
      onProgress?.(done, todo.length);
    }
  }
  return outcomes;
}
