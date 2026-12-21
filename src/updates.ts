import { computed, reactive, ref } from "vue";
import { getProgress, settings, store } from "./store";
import { getSource } from "./sources";
import { enqueueDownloads } from "./downloads";
import { LOCAL_SOURCE_ID } from "./local";
import { sendSystemNotification } from "./notify";
import type { Chapter } from "./types";

/**
 * 书架更新检查 + Feed 更新流。
 *
 * 检查更新逐本拉章节列表，与上次记录的总话数（快照）对比：
 * 多出来的尾部章节逐话写入更新流并持久化，Feed 页按发现时间排列，
 * 点开直达该话。首次检查没有基准时用阅读进度里的总话数做基准，
 * 再没有就只记基准、不产生更新流条目（避免一上来全是「新话」）。
 * 设置页与 Feed 页共用这里的检查状态，哪边发起都一样。
 */

export const UPDATE_SNAPSHOT_KEY = "manga-reader:update-snapshot";
export const UPDATE_FEED_KEY = "manga-reader:update-feed";
/** 更新流最多保留条数，超出丢最旧的 */
const FEED_LIMIT = 500;

export interface UpdateFeedEntry {
  /** `${sourceId}:${mangaId}:${chapterId}`，去重用 */
  id: string;
  sourceId: string;
  mangaId: string;
  title: string;
  coverUrl?: string;
  chapterId: string;
  /** 章节展示名（第 X 话 + 标题） */
  chapterTitle: string;
  /** 该话在发现时章节列表中的下标（0 基），判已读/定位兜底用 */
  chapterIndex: number;
  /** 发现时总话数 */
  chapterTotal: number;
  /** 源给的章节发布日期文案（有才带） */
  chapterDate?: string;
  /** 检查发现这话的时间 */
  discoveredAt: number;
  /** 点开读过/手动标已读的时间；缺失 = 未读（进度已越过该话也算已读） */
  readAt?: number;
}

export interface UpdateCheckResult {
  sourceId: string;
  mangaId: string;
  title: string;
  total?: number;
  newCount?: number;
  baseline?: boolean;
  error?: string;
}

interface UpdateSnapshot {
  checkedAt: number;
  totals: Record<string, number>;
}

function loadSnapshot(): UpdateSnapshot {
  try {
    const raw = localStorage.getItem(UPDATE_SNAPSHOT_KEY);
    if (raw) {
      const v = JSON.parse(raw) as UpdateSnapshot;
      if (v && typeof v === "object" && v.totals) {
        return {
          checkedAt: typeof v.checkedAt === "number" ? v.checkedAt : 0,
          totals: v.totals,
        };
      }
    }
  } catch { /* 损坏则重建 */ }
  return { checkedAt: 0, totals: {} };
}

function sanitizeEntry(v: unknown): UpdateFeedEntry | null {
  if (!v || typeof v !== "object") return null;
  const e = v as Record<string, unknown>;
  const str = (x: unknown) => (typeof x === "string" ? x : undefined);
  const num = (x: unknown) =>
    typeof x === "number" && Number.isFinite(x) ? x : undefined;
  const sourceId = str(e.sourceId);
  const mangaId = str(e.mangaId);
  const chapterId = str(e.chapterId);
  if (!sourceId || !mangaId || !chapterId) return null;
  return {
    id: str(e.id) ?? `${sourceId}:${mangaId}:${chapterId}`,
    sourceId,
    mangaId,
    title: str(e.title) ?? "",
    coverUrl: str(e.coverUrl),
    chapterId,
    chapterTitle: str(e.chapterTitle) ?? "无标题章节",
    chapterIndex: num(e.chapterIndex) ?? 0,
    chapterTotal: num(e.chapterTotal) ?? 0,
    chapterDate: str(e.chapterDate),
    discoveredAt: num(e.discoveredAt) ?? 0,
    readAt: num(e.readAt),
  };
}

/** 校验/净化外部来的更新流（备份导入用），坏条目丢弃、按发现时间倒序截断 */
export function sanitizeUpdateFeed(raw: unknown): UpdateFeedEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: UpdateFeedEntry[] = [];
  for (const v of raw) {
    const e = sanitizeEntry(v);
    if (!e || seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  out.sort((a, b) => b.discoveredAt - a.discoveredAt);
  return out.slice(0, FEED_LIMIT);
}

function loadFeed(): UpdateFeedEntry[] {
  try {
    const raw = localStorage.getItem(UPDATE_FEED_KEY);
    return raw ? sanitizeUpdateFeed(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

/** 更新流条目（发现时间倒序），响应式，Feed 页/徽标直接读 */
export const updateFeed = reactive<{ entries: UpdateFeedEntry[] }>({
  entries: loadFeed(),
});
export const lastCheckedAt = ref(loadSnapshot().checkedAt);
export const checkingUpdates = ref(false);
export const checkProgressText = ref("");
/** 最近一次检查的逐本结果（不持久化，设置页展示用） */
export const lastCheckResults = ref<UpdateCheckResult[]>([]);

function saveFeed() {
  try {
    localStorage.setItem(UPDATE_FEED_KEY, JSON.stringify(updateFeed.entries));
  } catch { /* 存不下不影响本次显示 */ }
}

/** 备份恢复后从 localStorage 重新载入快照时间与更新流 */
export function reloadUpdateState() {
  updateFeed.entries = loadFeed();
  lastCheckedAt.value = loadSnapshot().checkedAt;
  lastCheckResults.value = [];
}

/** 只归在隐藏分类里的书不进更新流（与书架默认隐藏一致，避免隐私泄漏） */
function isHiddenShelfBook(sourceId: string, mangaId: string): boolean {
  const item = store.shelf.find(
    (i) => i.sourceId === sourceId && i.mangaId === mangaId,
  );
  if (!item?.categoryIds?.length) return false;
  const hidden = new Set(store.categories.filter((c) => c.hidden).map((c) => c.id));
  return item.categoryIds.every((id) => hidden.has(id));
}

/** Feed 页展示的条目：还在书架上、且不是隐藏分类专属的书 */
export const visibleFeedEntries = computed(() => {
  const onShelf = new Set(store.shelf.map((i) => `${i.sourceId}:${i.mangaId}`));
  return updateFeed.entries.filter(
    (e) =>
      onShelf.has(`${e.sourceId}:${e.mangaId}`) &&
      !isHiddenShelfBook(e.sourceId, e.mangaId),
  );
});

/** 未读判定：没点开过，且阅读进度还没读到/越过这一话 */
export function isFeedEntryUnread(e: UpdateFeedEntry): boolean {
  if (e.readAt) return false;
  const p = getProgress(e.sourceId, e.mangaId);
  if (!p) return true;
  if (p.chapterId === e.chapterId) return false;
  return (p.chapterIndex ?? -1) < e.chapterIndex;
}

export const unreadFeedCount = computed(
  () => visibleFeedEntries.value.filter(isFeedEntryUnread).length,
);

export function markFeedEntryRead(id: string) {
  const e = updateFeed.entries.find((x) => x.id === id);
  if (!e || e.readAt) return;
  e.readAt = Date.now();
  saveFeed();
}

export function markAllFeedRead() {
  const now = Date.now();
  let changed = false;
  for (const e of visibleFeedEntries.value) {
    if (!e.readAt) {
      e.readAt = now;
      changed = true;
    }
  }
  if (changed) saveFeed();
}

export function chapterLabelOf(c: Pick<Chapter, "number" | "title">): string {
  const num = c.number ? `第 ${c.number} 话` : "";
  return [num, c.title].filter(Boolean).join(" ") || "无标题章节";
}

export interface CheckUpdatesOutcome {
  results: UpdateCheckResult[];
  newTotal: number;
  failed: number;
  autoQueued: number;
  /** 本次新发现、且不在隐藏分类里的新话（通知/应用内提示用） */
  fresh: { title: string; chapterTitle: string }[];
}

/**
 * 逐本检查书架更新（串行，避免触发源限流）。
 * 新话写入更新流；开了自动下载新话时把新增尾部章节入队
 * （首次建基准不下，本地漫画跳过）。
 */
export async function checkShelfUpdates(
  opts: { notify?: boolean } = {},
): Promise<CheckUpdatesOutcome | null> {
  if (checkingUpdates.value || !store.shelf.length) return null;
  checkingUpdates.value = true;
  lastCheckResults.value = [];
  const snapshot = loadSnapshot();
  // 快照只留当前书架的书：移出又加回的书重新建基准，
  // 不把不在书架期间的章节一股脑灌进更新流
  const shelfKeys = new Set(store.shelf.map((i) => `${i.sourceId}:${i.mangaId}`));
  snapshot.totals = Object.fromEntries(
    Object.entries(snapshot.totals).filter(([k]) => shelfKeys.has(k)),
  );
  const results: UpdateCheckResult[] = [];
  let autoQueued = 0;
  const discoveredAt = Date.now();
  const known = new Set(updateFeed.entries.map((e) => e.id));
  const freshEntries: UpdateFeedEntry[] = [];
  try {
    for (const [i, item] of store.shelf.entries()) {
      checkProgressText.value = `正在检查 ${i + 1}/${store.shelf.length}：${item.title}`;
      const key = `${item.sourceId}:${item.mangaId}`;
      try {
        const chapters = await getSource(item.sourceId).chapters(item.mangaId);
        const total = chapters.length;
        const baseline =
          snapshot.totals[key] ?? getProgress(item.sourceId, item.mangaId)?.chapterTotal;
        const newCount =
          baseline == null ? undefined : Math.max(0, total - baseline);
        results.push({
          sourceId: item.sourceId,
          mangaId: item.mangaId,
          title: item.title,
          total,
          newCount,
          baseline: baseline == null,
        });
        snapshot.totals[key] = total;
        if (baseline != null && total > baseline) {
          const fresh = chapters.slice(baseline);
          // 倒序入流：同一本书最新话在前，书与书之间保持检查顺序
          [...fresh].reverse().forEach((c, j) => {
            const id = `${item.sourceId}:${item.mangaId}:${c.id}`;
            if (known.has(id)) return; // 同一话不重复进流
            known.add(id);
            freshEntries.push({
              id,
              sourceId: item.sourceId,
              mangaId: item.mangaId,
              title: item.title,
              coverUrl: item.coverUrl,
              chapterId: c.id,
              chapterTitle: chapterLabelOf(c),
              chapterIndex: baseline + (fresh.length - 1 - j),
              chapterTotal: total,
              chapterDate: c.date,
              discoveredAt,
            });
          });
          if (settings.autoDownloadNewChapters && item.sourceId !== LOCAL_SOURCE_ID) {
            autoQueued += enqueueDownloads(
              fresh.map((c) => ({
                sourceId: item.sourceId,
                mangaId: item.mangaId,
                mangaTitle: item.title,
                coverUrl: item.coverUrl,
                chapter: c,
                chapterTitle: chapterLabelOf(c),
                auto: true,
              })),
            ).added;
          }
        }
      } catch (e) {
        results.push({
          sourceId: item.sourceId,
          mangaId: item.mangaId,
          title: item.title,
          error: e instanceof Error ? e.message : String(e),
        });
      }
      lastCheckResults.value = [...results];
    }
  } finally {
    if (freshEntries.length) {
      updateFeed.entries = [...freshEntries, ...updateFeed.entries].slice(0, FEED_LIMIT);
      saveFeed();
    }
    snapshot.checkedAt = Date.now();
    lastCheckedAt.value = snapshot.checkedAt;
    try {
      localStorage.setItem(UPDATE_SNAPSHOT_KEY, JSON.stringify(snapshot));
    } catch { /* 存不下不影响本次结果 */ }
    checkProgressText.value = "";
    checkingUpdates.value = false;
  }
  const outcome: CheckUpdatesOutcome = {
    results,
    newTotal: results.reduce((n, r) => n + (r.newCount ?? 0), 0),
    failed: results.filter((r) => r.error).length,
    autoQueued,
    // 只归在隐藏分类里的书不进通知/提示，避免隐私泄漏（与更新流一致）
    fresh: freshEntries
      .filter((e) => !isHiddenShelfBook(e.sourceId, e.mangaId))
      .map((e) => ({ title: e.title, chapterTitle: e.chapterTitle })),
  };
  if (opts.notify && outcome.fresh.length) void notifyFreshChapters(outcome);
  return outcome;
}

/**
 * 发现新话后的提醒：开了「新话系统通知」且已授权时发系统通知，
 * 否则（没开/没授权/通道不支持）退应用内提示回调。
 * 只在自动检查时触发（checkShelfUpdates 传 notify）：手动检查时
 * 设置页/更新流页自己已有 toast，不再叠系统通知。
 */
let inAppNotifier: ((msg: string) => void) | undefined;
export function setUpdateInAppNotifier(fn: (msg: string) => void) {
  inAppNotifier = fn;
}

function freshSummary(outcome: CheckUpdatesOutcome): { title: string; body: string } {
  const books = [...new Set(outcome.fresh.map((f) => f.title))];
  const title = `发现 ${outcome.fresh.length} 话新章节`;
  const lines = outcome.fresh
    .slice(0, 3)
    .map((f) => `《${f.title}》${f.chapterTitle}`);
  if (outcome.fresh.length > 3) lines.push(`等 ${books.length} 部漫画更新`);
  return { title, body: lines.join("\n") };
}

async function notifyFreshChapters(outcome: CheckUpdatesOutcome) {
  if (!settings.notifyNewChapters) return;
  const { title, body } = freshSummary(outcome);
  const sent = await sendSystemNotification(title, body);
  if (!sent) {
    inAppNotifier?.(
      `${title}：${outcome.fresh.slice(0, 2).map((f) => `《${f.title}》`).join("、")}` +
        `${outcome.fresh.length > 2 ? " 等" : ""}，在更新流里看`,
    );
  }
}

/** 自动检查节流：距上次检查不足 6 小时不重复查（防源站限流、省电）。 */
export const AUTO_CHECK_MIN_INTERVAL_MS = 6 * 60 * 60 * 1000; // 默认值，实际按设置 updateCheckIntervalH
let autoCheckStarted = false;

/**
 * 打开 App / 切回前台时自动检查书架更新（设置开关控制）。
 * 后台串行逐本查，不阻塞界面；发现新话走系统通知/应用内提示。
 * 注意：这是「打开时查」，不是后台定时——App 被系统杀掉期间
 * 不会自己醒来检查（需原生后台任务，本版未做），下次打开补查。
 */
export function maybeAutoCheckShelfUpdates(showToast: (msg: string) => void) {
  setUpdateInAppNotifier(showToast);
  if (!settings.autoCheckShelfUpdates || checkingUpdates.value) return;
  if (!store.shelf.some((i) => i.sourceId !== LOCAL_SOURCE_ID)) return;
  if (Date.now() - lastCheckedAt.value < settings.updateCheckIntervalH * 3600 * 1000) return;
  if (autoCheckStarted) return;
  autoCheckStarted = true;
  // 稍等界面/源加载稳定再查，避免和首页发现页抢同一源站请求
  setTimeout(() => {
    autoCheckStarted = false;
    if (!settings.autoCheckShelfUpdates) return;
    void checkShelfUpdates({ notify: true });
  }, 4000);
}
