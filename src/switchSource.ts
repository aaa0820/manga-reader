import { listSources} from "./sources";
import { getProgress, migrateMangaIdentity, shelfItem} from "./store";
import type { Chapter, MangaSource, MangaSummary} from "./types";

/**
* 智能换源：当前源详情/章节加载失败（或用户主动）时，
* 拿书名去其他启用源搜索同名书，选一个切换过去，
* 书架条目与阅读进度一并迁移，尽量对到同一话同一页。
*/

export interface SwitchCandidate {
manga: MangaSummary;
sourceName: string;
/** 标题相似度 0~100 */
score: number;
}

export interface SwitchSearchResult {
candidates: SwitchCandidate[];
/** 搜索失败/超时的源（源名 + 原因），界面小字提示 */
failures: { sourceName: string; error: string}[];
searchedSources: number;
}

/** 当前阅读位置提示：换源后对章节用 */
export interface ChapterHint {
/** 话数（Chapter.number 或从标题解析） */
number?: string;
title?: string;
/** 当前话在旧章节列表中的下标与总话数 */
index?: number;
total?: number;
pageIndex?: number;
}

export interface SwitchOutcome {
sourceId: string;
mangaId: string;
title: string;
coverUrl?: string;
chapters: Chapter[];
/** 对位到的章节（无章节时 undefined） */
chapter?: Chapter;
/** 对位方式说明，给用户看 */
matchedBy: string;
}

const SEARCH_TIMEOUT_MS = 20_000;
const CONCURRENCY = 4;
const PER_SOURCE_LIMIT = 4;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
return new Promise<T>((resolve, reject) => {
const t = setTimeout(() => reject(new Error("请求超时")), ms);
p.then(
(v) => { clearTimeout(t); resolve(v);},
(e) => { clearTimeout(t); reject(e);},
);
});
}

/** 标题归一化：全角转半角、去标点空白、统一大小写，去掉常见后缀噪声 */
export function normalizeTitle(title: string): string {
return title
.normalize("NFKC")
.toLowerCase()
.replace(/[\s　·・\-—_~～:：;；,，.。!！?？'"“”‘’《》〈〉「」『』\[\]()（）]/g, "")
.replace(/(漫画|manhwa|manhua|manga)$/i, "");
}

/** 核心书名：去掉副标题（冒号/破折号之后）和括号内附注，搜索无果时重试用 */
export function coreTitle(title: string): string {
const cut = title.split(/[:：\-—~～]/)[0].replace(/[（(\]]/g, "").trim();
return cut || title.trim();
}

/** 标题相似度 0~100：完全一致 100，包含关系按长度比，其余用字符 bigram Dice */
export function titleScore(a: string, b: string): number {
const na = normalizeTitle(a);
const nb = normalizeTitle(b);
if (!na ||!nb) return 0;
if (na === nb) return 100;
if (na.includes(nb) || nb.includes(na)) {
const ratio = Math.min(na.length, nb.length) / Math.max(na.length, nb.length);
return Math.round(70 + ratio * 28);
}
const grams = (s: string) => {
const set = new Set<string>();
for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
if (s.length === 1) set.add(s);
return set;
};
const ga = grams(na);
const gb = grams(nb);
let hit = 0;
for (const g of ga) if (gb.has(g)) hit++;
return Math.round((2 * hit) / (ga.size + gb.size) * 100);
}

async function searchOnce(
keyword: string,
sources: MangaSource[],
): Promise<SwitchSearchResult> {
const candidates: SwitchCandidate[] = [];
const failures: SwitchSearchResult["failures"] = [];
const queue = [...sources];
const workers = Array.from(
{ length: Math.min(CONCURRENCY, queue.length)},
async () => {
while (queue.length) {
const source = queue.shift()!;
try {
const results = await withTimeout(source.search(keyword), SEARCH_TIMEOUT_MS);
const seen = new Set<string>();
const scored = results
.filter((m) => {
if (seen.has(m.id)) return false;
seen.add(m.id);
return true;
})
.map((manga) => ({
manga: {...manga, sourceId: source.id},
sourceName: source.name,
score: titleScore(keyword, manga.title),
}))
.sort((a, b) => b.score - a.score)
.slice(0, PER_SOURCE_LIMIT);
candidates.push(...scored);
} catch (e) {
failures.push({
sourceName: source.name,
error: e instanceof Error? e.message: String(e),
});
}
}
},
);
await Promise.all(workers);
candidates.sort((a, b) => b.score - a.score);
return { candidates, failures, searchedSources: sources.length};
}

/**
* 在其他启用源里找同名书。原名搜不到（或最高分太低）时，
* 用核心书名再搜一轮，合并去重保留高分。
*/
export async function findSwitchCandidates(
title: string,
excludeSourceId: string,
): Promise<SwitchSearchResult> {
return findCandidatesIn(
title,
listSources().filter((s) => s.id!== excludeSourceId),
);
}

/**
* 只在指定目标源里找同名书（源迁移批量匹配用）；
* 目标源未启用/不存在时返回空结果并带失败原因。
*/
export async function findCandidatesInSource(
title: string,
targetSourceId: string,
): Promise<SwitchSearchResult> {
const target = listSources().find((s) => s.id === targetSourceId);
if (!target) {
return {
candidates: [],
failures: [{ sourceName: targetSourceId, error: "目标源未启用或已被删除"}],
searchedSources: 0,
};
}
return findCandidatesIn(title, [target]);
}

async function findCandidatesIn(
title: string,
sources: MangaSource[],
): Promise<SwitchSearchResult> {
const first = await searchOnce(title, sources);
const best = first.candidates[0]?.score?? 0;
const core = coreTitle(title);
if (best >= 70 ||!core || core === title.trim()) return first;
const second = await searchOnce(core, sources);
const byKey = new Map<string, SwitchCandidate>();
for (const c of [...first.candidates,...second.candidates]) {
const k = `${c.manga.sourceId}:${c.manga.id}`;
const old = byKey.get(k);
// 分数统一按原书名重算，避免核心名搜索把副标题不同的书抬太高
const rescored = {...c, score: titleScore(title, c.manga.title)};
if (!old || rescored.score > old.score) byKey.set(k, rescored);
}
return {
candidates: [...byKey.values()].sort((a, b) => b.score - a.score),
failures: second.failures.length? second.failures: first.failures,
searchedSources: first.searchedSources,
};
}

/** 从章节标题里解析话数：第 12 话 / Chapter 12.5 / #12 / 12话 */
export function parseChapterNumber(c: Chapter): number | undefined {
const raw = c.number?.trim();
if (raw) {
const n = Number(raw);
if (Number.isFinite(n)) return n;
}
const m = c.title.match(
/(?:第\s*|chapter\s*|chap\.?\s*|ep\.?\s*|#\s*)(\d+(?:\.\d+)?)\s*(?:话|話|章|回)?/i,
)?? c.title.match(/^(\d+(?:\.\d+)?)\s*(?:话|話|章|回)/);
return m? Number(m[1]): undefined;
}

/**
* 在新源章节列表里对位旧进度话：
* 优先话数相同，其次标题归一化相同，再按下标（总量接近时）或进度比例估算。
*/
export function matchChapter(
chapters: Chapter[],
hint: ChapterHint,
): { chapter?: Chapter; matchedBy: string} {
if (!chapters.length) return { matchedBy: "新源暂无章节"};
const hintNum = hint.number!== undefined && hint.number!== ""
? Number(hint.number)
: hint.title
? parseChapterNumber({ id: "", title: hint.title})
: undefined;
if (hintNum!== undefined && Number.isFinite(hintNum)) {
const byNum = chapters.find((c) => parseChapterNumber(c) === hintNum);
if (byNum) return { chapter: byNum, matchedBy: `已对到第 ${hintNum} 话`};
// 新源还没更新到这一话：退到不超过它的最新一话
let best: Chapter | undefined;
let bestNum = -Infinity;
for (const c of chapters) {
const n = parseChapterNumber(c);
if (n!== undefined && n < hintNum && n > bestNum) {
best = c;
bestNum = n;
}
}
if (best) {
return { chapter: best, matchedBy: `新源只到第 ${bestNum} 话，先停在这一话`};
}
}
if (hint.title) {
const nt = normalizeTitle(hint.title);
const byTitle = chapters.find((c) => normalizeTitle(c.title) === nt);
if (byTitle) return { chapter: byTitle, matchedBy: "已按话名对位"};
}
if (hint.index!== undefined && hint.index >= 0) {
if (hint.total && Math.abs(hint.total - chapters.length) > 2) {
const ratio = hint.total > 1? hint.index / (hint.total - 1): 0;
const idx = Math.round(ratio * (chapters.length - 1));
return { chapter: chapters[idx], matchedBy: "按阅读进度比例估算对位"};
}
const idx = Math.min(hint.index, chapters.length - 1);
return { chapter: chapters[idx], matchedBy: "按章节顺序对位"};
}
return { chapter: chapters[0], matchedBy: "从第一话开始"};
}

/**
* 执行换源：拉新源章节、对位进度话，并把书架条目与阅读进度迁移过去。
* 迁移只动本地数据；旧源条目被新源条目替换（分类保留），
* 目标源已有进度时保留更靠后的那份。
*/
export async function performSwitch(
from: { sourceId: string; mangaId: string},
candidate: SwitchCandidate,
hint: ChapterHint,
): Promise<SwitchOutcome> {
const { manga} = candidate;
const source = listSources().find((s) => s.id === manga.sourceId);
if (!source) throw new Error("该源已被停用或删除，换一个试试");
const chapters = await withTimeout(source.chapters(manga.id), SEARCH_TIMEOUT_MS);
const { chapter, matchedBy} = matchChapter(chapters, hint);

const oldProgress = getProgress(from.sourceId, from.mangaId);
const wasOnShelf =!!shelfItem(from.sourceId, from.mangaId);
migrateMangaIdentity(
from,
{
sourceId: manga.sourceId,
mangaId: manga.id,
title: manga.title,
coverUrl: manga.coverUrl,
},
chapter
? {
sourceId: manga.sourceId,
mangaId: manga.id,
chapterId: chapter.id,
chapterTitle: chapter.title || `第 ${chapter.number?? ""} 话`,
// 对到同一话才保留页码；估算/退档对位从话首开始，避免页码对不上
pageIndex: matchedBy.startsWith("已对到") || matchedBy === "已按话名对位"
? (hint.pageIndex?? oldProgress?.pageIndex?? 0)
: 0,
mangaTitle: manga.title,
coverUrl: manga.coverUrl,
chapterIndex: chapters.findIndex((c) => c.id === chapter.id),
chapterTotal: chapters.length,
}
: undefined,
wasOnShelf,
);

return {
sourceId: manga.sourceId,
mangaId: manga.id,
title: manga.title,
coverUrl: manga.coverUrl,
chapters,
chapter,
matchedBy,
};
}
