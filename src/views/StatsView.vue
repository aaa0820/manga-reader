<script setup lang="ts">
import { computed, ref } from "vue";
import CachedImage from "../components/CachedImage.vue";
import Icon from "../components/Icon.vue";
import { bookmarks, wordCounts } from "../bookmarks";
import { store } from "../store";
import {
  clearReadingStats, dayKey, formatDuration, readingStats,
  type StatsBook,
} from "../stats";

/**
 * 阅读统计（照参考图）：日/周/月/年/总真聚合 + 上一周期对比。
 * 数据口径：时长/页/话逐日记录；逐时、逐书逐日、字数从本版开始记，
 * 历史没有的显示 0/暂无，不倒推。作者来自统计记录/书签，读完/在读按阅读进度算。
 */
const emit = defineEmits<{ back: []; open: [string, string]; goShelf: [] }>();

type Period = "day" | "week" | "month" | "year" | "total";
const period = ref<Period>("day");
const anchor = ref(new Date());
const kindFilter = ref<"all" | "manga" | "novel">("all");
const showFilter = ref(false);
const showMore = ref(false);
const clearArmed = ref(false);

const PERIODS: { key: Period; label: string }[] = [
  { key: "day", label: "日" }, { key: "week", label: "周" },
  { key: "month", label: "月" }, { key: "year", label: "年" },
  { key: "total", label: "总" },
];

function startOf(d: Date, p: Period): Date {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  if (p === "week") x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  if (p === "month") x.setDate(1);
  if (p === "year") { x.setMonth(0); x.setDate(1); }
  return x;
}
function addPeriod(d: Date, p: Period, n: number): Date {
  const x = new Date(d);
  if (p === "day") x.setDate(x.getDate() + n);
  if (p === "week") x.setDate(x.getDate() + 7 * n);
  if (p === "month") x.setMonth(x.getMonth() + n);
  if (p === "year") x.setFullYear(x.getFullYear() + n);
  return x;
}
const range = computed(() => {
  if (period.value === "total") return null;
  const start = startOf(anchor.value, period.value);
  return { start, end: addPeriod(start, period.value, 1) };
});
const prevRange = computed(() => {
  if (!range.value) return null;
  return { start: addPeriod(range.value.start, period.value, -1), end: range.value.start };
});
const rangeLabel = computed(() => {
  const r = range.value;
  if (!r) return "全部时间";
  const s = r.start;
  if (period.value === "day") return `${s.getMonth() + 1}月${s.getDate()}日`;
  if (period.value === "week") {
    const e = new Date(r.end.getTime() - 86400000);
    return `${s.getMonth() + 1}月${s.getDate()}日 – ${e.getMonth() + 1}月${e.getDate()}日`;
  }
  if (period.value === "month") return `${s.getFullYear()}年${s.getMonth() + 1}月`;
  return `${s.getFullYear()}年`;
});
function shift(n: number) {
  if (period.value === "total") return;
  anchor.value = addPeriod(startOf(anchor.value, period.value), period.value, n);
}
function setPeriod(p: Period) { period.value = p; anchor.value = new Date(); }

function keysIn(r: { start: Date; end: Date } | null): string[] {
  if (!r) return Object.keys(readingStats.days).sort();
  const out: string[] = [];
  for (let d = new Date(r.start); d < r.end; d.setDate(d.getDate() + 1)) out.push(dayKey(d));
  return out;
}

interface Metrics {
  seconds: number; activeDays: number; avgPerDay: number; maxDay: number;
  booksRead: number; finished: number; reading: number; notes: number;
  words: number; speed: number;
}
function metrics(r: { start: Date; end: Date } | null): Metrics {
  const keys = keysIn(r);
  let seconds = 0, words = 0, maxDay = 0, activeDays = 0;
  const bookSet = new Set<string>();
  for (const k of keys) {
    const d = readingStats.days[k];
    if (!d) continue;
    seconds += d.seconds; words += d.words ?? 0;
    maxDay = Math.max(maxDay, d.seconds);
    if (d.seconds > 0 || d.pages > 0) activeDays++;
    for (const bk of d.bookKeys ?? []) bookSet.add(bk);
  }
  if (!r) { // 总：字数取逐日与章节字数缓存的较大者，读过取统计书数
    const wcTotal = Object.values(wordCounts).reduce((a, b) => a + b, 0);
    words = Math.max(words, wcTotal);
  }
  const inRange = (t: number) => !r || (t >= r.start.getTime() && t < r.end.getTime());
  let finished = 0, reading = 0;
  for (const p of Object.values(store.progress)) {
    if (!inRange(p.updatedAt)) continue;
    const done = p.chapterTotal && p.chapterIndex != null
      && p.chapterIndex >= p.chapterTotal - 1
      && (!p.pageTotal || p.pageIndex >= p.pageTotal - 1);
    if (done) finished++; else reading++;
  }
  const calDays = r
    ? Math.max(1, Math.min(keys.length, Math.floor((Date.now() - r.start.getTime()) / 86400000) + 1))
    : Math.max(1, activeDays);
  return {
    seconds, activeDays, maxDay,
    avgPerDay: seconds / calDays,
    booksRead: r ? bookSet.size : Object.keys(readingStats.books).length,
    finished, reading,
    notes: bookmarks.filter((b) => inRange(b.time)).length,
    words,
    speed: seconds > 0 ? Math.round(words / (seconds / 60)) : 0,
  };
}
const cur = computed(() => metrics(range.value));
const prev = computed(() => (prevRange.value ? metrics(prevRange.value) : null));

function durParts(sec: number): [string, string] {
  const s = Math.round(sec);
  if (s < 60) return [String(s), "秒"];
  const m = Math.floor(s / 60);
  if (m < 60) return [String(m), "分钟"];
  const h = Math.floor(m / 60), rest = m % 60;
  return rest ? [`${h} 小时 ${rest}`, "分"] : [String(h), "小时"];
}
interface MetricItem { value: string; unit: string; label: string; delta: string; dir: 1 | 0 | -1 }
function item(value: [string, string], label: string, curV: number, prevV: number | undefined, fmt: (n: number) => string): MetricItem {
  if (prevV == null || curV === prevV) return { value: value[0], unit: value[1], label, delta: "持平", dir: 0 };
  const d = curV - prevV;
  return { value: value[0], unit: value[1], label, delta: `${d > 0 ? "↑" : "↓"} ${fmt(Math.abs(d))}`, dir: d > 0 ? 1 : -1 };
}
const metricItems = computed<MetricItem[]>(() => {
  const c = cur.value, p = prev.value ?? undefined;
  const dur = (n: number) => formatDuration(n);
  const num = (u: string) => (n: number) => `${Math.round(n)} ${u}`;
  return [
    item(durParts(c.seconds), "阅读时间", c.seconds, p?.seconds, dur),
    item([String(c.activeDays), "天"], "阅读天数", c.activeDays, p?.activeDays, num("天")),
    item(durParts(c.avgPerDay), "日均阅读时长", c.avgPerDay, p?.avgPerDay, dur),
    item(durParts(c.maxDay), "单日阅读最久", c.maxDay, p?.maxDay, dur),
    item([String(c.booksRead), "本"], "累计读过", c.booksRead, p?.booksRead, num("本")),
    item([String(c.finished), "本"], "读完书籍", c.finished, p?.finished, num("本")),
    item([String(c.reading), "本"], "在读书籍", c.reading, p?.reading, num("本")),
    item([String(c.notes), "条"], "记录笔记", c.notes, p?.notes, num("条")),
    item([c.words.toLocaleString(), "字"], "阅读字数", c.words, p?.words, num("字")),
    item([String(c.speed), "字/分钟"], "阅读速度", c.speed, p?.speed, num("字/分钟")),
  ];
});

/* 趋势 */
const trend = computed(() => {
  const r = range.value;
  if (period.value === "day" && r) {
    const d = readingStats.days[dayKey(r.start)];
    return (d?.hours ?? Array(24).fill(0)).map((s, h) => ({ label: String(h), seconds: s }));
  }
  if (period.value === "year" && r) {
    return Array.from({ length: 12 }, (_, m) => {
      let seconds = 0;
      for (const [k, d] of Object.entries(readingStats.days))
        if (k.startsWith(`${r.start.getFullYear()}-${String(m + 1).padStart(2, "0")}`)) seconds += d.seconds;
      return { label: `${m + 1}月`, seconds };
    });
  }
  if (period.value === "total") {
    const byMonth = new Map<string, number>();
    for (const [k, d] of Object.entries(readingStats.days))
      byMonth.set(k.slice(0, 7), (byMonth.get(k.slice(0, 7)) ?? 0) + d.seconds);
    return [...byMonth.entries()].sort().slice(-12)
      .map(([k, seconds]) => ({ label: `${Number(k.slice(5))}月`, seconds }));
  }
  return keysIn(r).map((k) => ({
    label: period.value === "week" ? "一二三四五六日"[keysIn(r).indexOf(k)] ?? "" : String(Number(k.slice(8))),
    seconds: readingStats.days[k]?.seconds ?? 0,
  }));
});
const trendMax = computed(() => Math.max(60, ...trend.value.map((t) => t.seconds)));

/* 排行 / 作者云 */
const shelfKind = computed(() => {
  const m = new Map<string, string>();
  for (const i of store.shelf) m.set(`${i.sourceId}:${i.mangaId}`, i.kind ?? "manga");
  return m;
});
const bookmarkAuthor = computed(() => {
  const m = new Map<string, string>();
  for (const b of bookmarks) if (b.bookAuthor) m.set(`${b.sourceId}:${b.mangaId}`, b.bookAuthor);
  return m;
});
interface RankRow { book: StatsBook; seconds: number; author: string; words: number }
const rankRows = computed<RankRow[]>(() => {
  const keys = new Set(keysIn(range.value));
  const rows: RankRow[] = [];
  for (const book of Object.values(readingStats.books)) {
    const key = `${book.sourceId}:${book.mangaId}`;
    if (kindFilter.value !== "all" && (shelfKind.value.get(key) ?? "manga") !== kindFilter.value) continue;
    const seconds = !range.value ? book.seconds
      : Object.entries(book.daySeconds ?? {}).filter(([k]) => keys.has(k)).reduce((a, [, v]) => a + v, 0);
    if (seconds <= 0) continue;
    let words = book.words ?? 0;
    if (!words) {
      const prefix = `${book.sourceId}:${book.mangaId}:`;
      for (const [k, v] of Object.entries(wordCounts)) if (k.startsWith(prefix)) words += v;
    }
    rows.push({ book, seconds, author: book.author || bookmarkAuthor.value.get(key) || "", words });
  }
  return rows.sort((a, b) => b.seconds - a.seconds).slice(0, 10);
});
const rankMax = computed(() => Math.max(1, ...rankRows.value.map((r) => r.seconds)));
const authorCloud = computed(() => {
  const m = new Map<string, number>();
  for (const r of rankRows.value) if (r.author) m.set(r.author, (m.get(r.author) ?? 0) + r.seconds);
  return [...m.entries()].map(([name, seconds]) => ({ name, seconds }))
    .sort((a, b) => b.seconds - a.seconds).slice(0, 12);
});
const authorMax = computed(() => Math.max(1, ...authorCloud.value.map((a) => a.seconds)));

/* 阅读时段 */
const hourBars = computed(() => {
  const hours = Array(24).fill(0) as number[];
  for (const k of keysIn(range.value)) {
    const d = readingStats.days[k];
    d?.hours?.forEach((s, h) => (hours[h] += s));
  }
  return hours;
});
const hourMax = computed(() => Math.max(1, ...hourBars.value));
const hourTotal = computed(() => hourBars.value.reduce((a, b) => a + b, 0));
const peakHour = computed(() => hourBars.value.indexOf(Math.max(...hourBars.value)));
function daypart(h: number): string {
  if (h < 5) return "凌晨"; if (h < 8) return "早上"; if (h < 12) return "上午";
  if (h < 14) return "中午"; if (h < 18) return "下午"; return "晚上";
}
const avgStart = computed(() => {
  const firsts: number[] = [];
  for (const k of keysIn(range.value)) {
    const hs = readingStats.days[k]?.hours;
    if (!hs) continue;
    const f = hs.findIndex((s) => s > 0);
    if (f >= 0) firsts.push(f);
  }
  if (!firsts.length) return "--";
  const avg = firsts.reduce((a, b) => a + b, 0) / firsts.length;
  return `${Math.floor(avg)}:${String(Math.round((avg % 1) * 60)).padStart(2, "0")}`;
});
const nightRatio = computed(() => {
  if (!hourTotal.value) return 0;
  const night = hourBars.value.slice(0, 6).reduce((a, b) => a + b, 0)
    + hourBars.value.slice(22).reduce((a, b) => a + b, 0);
  return Math.round((night / hourTotal.value) * 100);
});

function askClear() {
  if (!clearArmed.value) { clearArmed.value = true; setTimeout(() => (clearArmed.value = false), 3000); return; }
  clearArmed.value = false; showMore.value = false; clearReadingStats();
}
</script>

<template>
  <div class="page stats2-page">
    <header class="stats2-head">
      <button class="stats2-back" aria-label="返回" @click="emit('back')"><Icon name="back" :size="22" /></button>
      <h1>阅读统计</h1>
      <span class="stats2-head-spacer"></span>
      <button class="stats2-icon-btn" aria-label="筛选" @click="showFilter = !showFilter; showMore = false">
        <Icon name="sort" :size="20" />
      </button>
      <button class="stats2-icon-btn" aria-label="更多" @click="showMore = !showMore; showFilter = false">
        <Icon name="moreHorizontal" :size="22" />
      </button>
      <div v-if="showFilter" class="stats2-menu">
        <button v-for="f in [{k:'all',l:'全部'},{k:'manga',l:'漫画'},{k:'novel',l:'小说'}]" :key="f.k"
          :class="{ on: kindFilter === f.k }" @click="kindFilter = f.k as typeof kindFilter; showFilter = false">
          {{ f.l }}<small v-if="f.k !== 'all'">排行/作者</small>
        </button>
      </div>
      <div v-if="showMore" class="stats2-menu">
        <button class="danger" @click="askClear">{{ clearArmed ? "确认清空全部统计？" : "清空阅读统计" }}</button>
      </div>
    </header>

    <nav class="stats2-periods">
      <button v-for="p in PERIODS" :key="p.key" :class="{ on: period === p.key }" @click="setPeriod(p.key)">
        {{ p.label }}
      </button>
    </nav>
    <div class="stats2-datebar">
      <button aria-label="上一周期" :disabled="period === 'total'" @click="shift(-1)"><Icon name="prev" :size="18" /></button>
      <strong>{{ rangeLabel }}</strong>
      <button aria-label="下一周期" :disabled="period === 'total'" @click="shift(1)"><Icon name="next" :size="18" /></button>
    </div>

    <section class="stats2-card stats2-metrics">
      <div v-for="m in metricItems" :key="m.label" class="stats2-metric">
        <div class="stats2-metric-value">{{ m.value }} <small>{{ m.unit }}</small></div>
        <div class="stats2-metric-label">{{ m.label }}</div>
        <div class="stats2-metric-delta" :class="{ up: m.dir > 0, down: m.dir < 0 }">{{ m.delta }}</div>
      </div>
    </section>

    <section class="stats2-card">
      <div class="stats2-card-head"><h2>阅读时间趋势</h2><Icon name="chart" :size="18" /></div>
      <div class="stats2-trend">
        <div class="stats2-yaxis">
          <span>{{ formatDuration(trendMax) }}</span><span>{{ formatDuration(trendMax / 2) }}</span><span>0</span>
        </div>
        <div class="stats2-bars">
          <div v-for="(t, i) in trend" :key="i" class="stats2-bar-col">
            <div class="stats2-bar-track">
              <div class="stats2-bar" :style="{ height: t.seconds ? Math.max(3, (t.seconds / trendMax) * 100) + '%' : '0' }"></div>
            </div>
            <span v-if="trend.length <= 12 || i % 6 === 0">{{ t.label }}</span><span v-else></span>
          </div>
        </div>
      </div>
    </section>

    <section class="stats2-card">
      <div class="stats2-card-head"><h2>作者云</h2><Icon name="moreHorizontal" :size="18" /></div>
      <div v-if="authorCloud.length" class="stats2-cloud">
        <span v-for="a in authorCloud" :key="a.name"
          :style="{ fontSize: 13 + Math.round((a.seconds / authorMax) * 17) + 'px', opacity: 0.55 + (a.seconds / authorMax) * 0.45 }">
          {{ a.name }}
        </span>
      </div>
      <p v-else class="stats2-empty">暂无数据</p>
      <p v-if="authorCloud.length" class="stats2-card-foot">最高阅读时间 {{ formatDuration(authorCloud[0].seconds) }}</p>
    </section>

    <section class="stats2-card">
      <div class="stats2-card-head"><h2>阅读时长排行榜</h2><Icon name="chevronRight" :size="18" /></div>
      <template v-if="rankRows.length">
        <button v-for="(r, i) in rankRows" :key="r.book.sourceId + r.book.mangaId" class="stats2-rank"
          @click="emit('open', r.book.sourceId, r.book.mangaId)">
          <span class="stats2-rank-no" :class="'top' + (i + 1)">{{ i < 3 ? "♛" : "" }}{{ i + 1 }}</span>
          <span class="stats2-rank-cover">
            <span class="cover-placeholder"><Icon name="book" :size="16" /></span>
            <CachedImage v-if="r.book.coverUrl" :src="r.book.coverUrl" :alt="r.book.title" />
          </span>
          <span class="stats2-rank-main">
            <span class="stats2-rank-title">{{ r.book.title }}</span>
            <small>{{ r.author || "未知作者" }}</small>
            <span class="stats2-rank-bar"><i :style="{ width: (r.seconds / rankMax) * 100 + '%' }"></i></span>
          </span>
          <span class="stats2-rank-side">
            <strong>{{ formatDuration(r.seconds) }}</strong>
            <small>{{ r.words ? r.words.toLocaleString() + " 字" : r.book.pages + " 页 · " + r.book.finishedChapters.length + " 话" }}</small>
          </span>
        </button>
      </template>
      <p v-else class="stats2-empty">暂无数据</p>
    </section>

    <section class="stats2-card">
      <div class="stats2-card-head"><h2>阅读时段</h2></div>
      <template v-if="hourTotal > 0">
        <div class="stats2-hours">
          <div v-for="(s, h) in hourBars" :key="h" class="stats2-hour-col">
            <div class="stats2-hour-track">
              <div class="stats2-hour-bar" :class="{ peak: h === peakHour }"
                :style="{ height: s ? Math.max(4, (s / hourMax) * 100) + '%' : '0' }"></div>
            </div>
            <span>{{ h % 4 === 0 ? h : "" }}</span>
          </div>
        </div>
        <div class="stats2-hour-stats">
          <div><small>最常阅读</small><strong>{{ peakHour }}:00</strong></div>
          <div><small>最常时段</small><strong>{{ daypart(peakHour) }}</strong></div>
          <div><small>平均开始</small><strong>{{ avgStart }}</strong></div>
          <div><small>夜间占比</small><strong>{{ nightRatio }}%</strong></div>
        </div>
      </template>
      <p v-else class="stats2-empty">暂无数据（时段从本版开始记录）</p>
    </section>

    <p class="stats2-note">时长只算阅读器在前台打开的时间；逐时、字数从本版开始记录，之前的没有不会倒推。统计随备份一起导出。</p>
  </div>
</template>

<style scoped>
.stats2-page { background: #f2f3f5; min-height: 100dvh; padding-bottom: 28px; }
.stats2-head { position: relative; display: flex; align-items: center; gap: 6px; padding: calc(14px + var(--safe-top)) 0 10px; }
.stats2-head h1 { font-size: 24px; font-weight: 700; margin: 0; }
.stats2-head-spacer { flex: 1; }
.stats2-back, .stats2-icon-btn { border: 0; background: none; color: inherit; padding: 6px; cursor: pointer; }
.stats2-menu { position: absolute; right: 0; top: calc(52px + var(--safe-top)); z-index: 5; background: #fff; border-radius: 14px; box-shadow: 0 10px 32px rgba(0,0,0,.16); padding: 6px; min-width: 150px; }
.stats2-menu button { display: flex; justify-content: space-between; width: 100%; border: 0; background: none; padding: 10px 12px; font-size: 14px; border-radius: 10px; cursor: pointer; color: inherit; }
.stats2-menu button.on { color: #2f7bff; font-weight: 650; }
.stats2-menu button.danger { color: #d93a3a; }
.stats2-menu small { color: #9aa0a8; }
.stats2-periods { display: flex; background: #e8eaed; border-radius: 12px; padding: 3px; }
.stats2-periods button { flex: 1; border: 0; background: none; padding: 7px 0; font-size: 14px; border-radius: 9px; color: #555b63; cursor: pointer; }
.stats2-periods button.on { background: #fff; color: #111; font-weight: 650; box-shadow: 0 1px 4px rgba(0,0,0,.1); }
.stats2-datebar { display: flex; align-items: center; justify-content: space-between; padding: 12px 2px; }
.stats2-datebar strong { font-size: 15px; }
.stats2-datebar button { border: 0; background: none; padding: 4px 8px; cursor: pointer; color: inherit; }
.stats2-datebar button:disabled { opacity: .25; }
.stats2-card { background: #fff; border-radius: 18px; padding: 18px; margin-bottom: 14px; }
.stats2-card-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; color: #9aa0a8; }
.stats2-card-head h2 { font-size: 17px; font-weight: 700; margin: 0; color: #111; }
.stats2-card-foot { color: #9aa0a8; font-size: 12px; margin: 14px 0 0; }
.stats2-empty { color: #b6bcc4; text-align: center; padding: 26px 0; margin: 0; font-size: 13px; }
.stats2-metrics { display: grid; grid-template-columns: 1fr 1fr; gap: 22px 18px; }
.stats2-metric-value { font-size: 21px; font-weight: 750; line-height: 1.15; }
.stats2-metric-value small { font-size: 13px; font-weight: 600; }
.stats2-metric-label { color: #8a9099; font-size: 12.5px; margin-top: 3px; }
.stats2-metric-delta { color: #9aa0a8; font-size: 12px; margin-top: 2px; }
.stats2-metric-delta.up { color: #2f7bff; }
.stats2-trend { display: flex; gap: 8px; }
.stats2-yaxis { display: flex; flex-direction: column; justify-content: space-between; height: 130px; color: #9aa0a8; font-size: 10.5px; text-align: right; padding-bottom: 18px; box-sizing: border-box; }
.stats2-bars { flex: 1; display: flex; align-items: flex-end; gap: 3px; }
.stats2-bar-col { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 4px; min-width: 0; }
.stats2-bar-track { height: 112px; width: 100%; display: flex; align-items: flex-end; justify-content: center; border-bottom: 1px solid #eceef1; }
.stats2-bar { width: min(16px, 80%); background: #2f7bff; border-radius: 3px 3px 0 0; }
.stats2-bar-col span { color: #9aa0a8; font-size: 10.5px; height: 14px; }
.stats2-cloud { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: center; gap: 8px 16px; padding: 18px 4px 6px; color: #2f6fd6; font-weight: 650; text-align: center; }
.stats2-rank { display: flex; align-items: center; gap: 12px; width: 100%; border: 0; background: none; padding: 10px 0; text-align: left; cursor: pointer; color: inherit; }
.stats2-rank-no { width: 26px; text-align: center; color: #9aa0a8; font-size: 13px; flex: none; }
.stats2-rank-no.top1 { color: #e8a812; font-weight: 750; }
.stats2-rank-no.top2 { color: #a8adb5; font-weight: 700; }
.stats2-rank-no.top3 { color: #c98a4b; font-weight: 700; }
.stats2-rank-cover { position: relative; width: 44px; height: 60px; border-radius: 6px; overflow: hidden; flex: none; background: #eceef1; }
.stats2-rank-cover :deep(img) { width: 100%; height: 100%; object-fit: cover; display: block; }
.stats2-rank-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.stats2-rank-title { font-weight: 650; font-size: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.stats2-rank-main small, .stats2-rank-side small { color: #9aa0a8; font-size: 12px; }
.stats2-rank-bar { height: 5px; background: #edf1f7; border-radius: 3px; margin-top: 5px; overflow: hidden; }
.stats2-rank-bar i { display: block; height: 100%; background: #2f7bff; border-radius: 3px; }
.stats2-rank-side { display: flex; flex-direction: column; align-items: flex-end; gap: 3px; flex: none; }
.stats2-rank-side strong { font-size: 15px; }
.stats2-hours { display: flex; align-items: flex-end; gap: 2px; }
.stats2-hour-col { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 4px; }
.stats2-hour-track { height: 84px; width: 100%; display: flex; align-items: flex-end; justify-content: center; border-bottom: 1px solid #eceef1; }
.stats2-hour-bar { width: min(10px, 85%); background: #d7dbe1; border-radius: 2px 2px 0 0; }
.stats2-hour-bar.peak { background: #2f7bff; }
.stats2-hour-col span { color: #9aa0a8; font-size: 10px; height: 13px; }
.stats2-hour-stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-top: 14px; }
.stats2-hour-stats small { display: block; color: #9aa0a8; font-size: 11.5px; margin-bottom: 3px; }
.stats2-hour-stats strong { font-size: 16px; }
.stats2-note { color: #9aa0a8; font-size: 12px; line-height: 1.6; padding: 0 4px; }
</style>
