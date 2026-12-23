<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { Chapter } from "../types";
import Icon from "../components/Icon.vue";
import { getSource } from "../sources";
import { getProgress, setProgress } from "../store";
import { recordReadingSeconds, recordWords, readingStats, formatDuration, type StatsBookRef } from "../stats";
import { registerBackHandler } from "../back";
import { novelSettings as settings, novelEffectiveTheme, updateNovelSettings, switchNovelBg, NOVEL_BGS, NOVEL_NIGHT_BG, novelFontStack } from "../novelSettings";
import { ensureNovelBgLoaded, novelBgBitmap, novelBgUrl } from "../novelBg";
import { setNativeKeepAwake, setNativeOrientation, setNativeVolumeKeys } from "../nativeReader";
import { nativeCurlSupported, curlPrepared, curlPrepare, curlTap, curlDragBegin, curlMove, curlEnd, curlDismiss, curlCancel, type CurlBeginOpts } from "../nativeCurl";
import { ensureCustomFontLoaded } from "../novelFont";
import NovelReaderSettings from "../components/NovelReaderSettings.vue";
import CachedImage from "../components/CachedImage.vue";
import { extractCoverRgb } from "../coverColor";
import SourceSwitchSheet from "../components/SourceSwitchSheet.vue";
import { immersiveSupported, releaseReaderImmersive, setReaderImmersive } from "../immersive";
import { applyReplaceRules, replaceRules, emptyRule, saveRule, sortedRules } from "../replaceRules";
import ReplaceRulesPage from "../components/ReplaceRulesPage.vue";
import { addBookmark, bookBookmarks, recordWordCount, wordCounts, wcKey, type Bookmark } from "../bookmarks";
import NovelTocPage from "../components/NovelTocPage.vue";
import { httpTtsRules, httpRuleByEngine, importHttpTtsFromText, removeHttpTtsRule, buildHttpTtsRequest, speakSpeedOf, HTTP_ENGINE_PREFIX } from "../httpTts";
import type { SwitchOutcome } from "../switchSource";

const props = defineProps<{ sourceId: string; mangaId: string; mangaTitle: string; chapter: Chapter; chapters: Chapter[]; coverUrl?: string }>();
const emit = defineEmits<{ back: []; changeChapter: [chapter: Chapter]; switchSource: [outcome: SwitchOutcome] }>();
const theme = computed(() => novelEffectiveTheme(!!novelBgUrl.value));
const sourceName = computed(() => { try { return getSource(props.sourceId).name; } catch { return ""; } });
const paragraphs = ref<string[]>([]);
const loading = ref(true); const error = ref("");
const showBars = ref(false); const showToc = ref(false); const showInterface = ref(false); const showSettings = ref(false);
const showSearch = ref(false); const showReplace = ref(false); const showSwitch = ref(false); const showMore = ref(false);
const scrollEl = ref<HTMLElement | null>(null); const paraEls = ref<HTMLElement[]>([]);
const currentPara = ref(0); const pageIndex = ref(0); const turnDir = ref(1);
const viewport = ref({ w: window.innerWidth, h: window.innerHeight });
function onResize(){ viewport.value={w:window.innerWidth,h:window.innerHeight}; }
/* 舞台实测高度（ResizeObserver 量 .novel-stage）：分页按它装页，
   不再用视口估算——安全区/页眉实际高度比估算大时旧算法会把一行装到舞台外切半行 */
const stageH = ref(0);
const clock = ref(""); let clockTimer: ReturnType<typeof setInterval>|undefined;
function tickClock(){ const d=new Date(); clock.value=`${String(d.getHours()).padStart(2,"0")}:${String(d.getMinutes()).padStart(2,"0")}`; }
const toast = ref(""); let toastTimer: ReturnType<typeof setTimeout> | undefined;
function showToast(m: string) { toast.value = m; clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.value = "", 2600); }

const chapterIdx = computed(() => props.chapters.findIndex(c => c.id === props.chapter.id));
const prevChapter = computed(() => props.chapters[chapterIdx.value - 1]);
const nextChapter = computed(() => props.chapters[chapterIdx.value + 1]);
const progressPct = computed(() => paragraphs.value.length ? Math.round(((currentPara.value + 1) / paragraphs.value.length) * 100) : 0);

/* 菜单四栏统计（照 Reeden）：本书时长/全书进度+剩余/阅读速度/笔记数，全部真数据。
   速度=本书累计字数÷累计分钟（时长<1分钟或无字数显示—）；
   剩余字数=本章未读部分+后续章（已知字数用真值，未知按已知章均值估，标「约」）；
   估不出（无速度或无章节表）就显示剩余章数，不编数字。 */
const menuStats = computed(() => {
  const book = readingStats.books[`${props.sourceId}:${props.mangaId}`];
  const seconds = book?.seconds ?? 0;
  const words = book?.words ?? 0;
  const speed = seconds >= 60 && words > 0 ? words / (seconds / 60) : 0;
  const total = props.chapters.length;
  const idx = Math.max(0, chapterIdx.value);
  const inChapter = paragraphs.value.length ? Math.min(1, (currentPara.value + 1) / paragraphs.value.length) : 0;
  const bookPct = total > 0 ? ((idx + inChapter) / total) * 100 : 0;
  const remainChapters = total > 0 ? Math.max(0, total - idx - 1) : 0;
  let remainLabel = total > 0 ? `剩余 ${remainChapters} 章` : "剩余 —";
  if (speed > 0 && total > 0) {
    const known = props.chapters
      .map(c => wordCounts[wcKey(props.sourceId, props.mangaId, c.id)] ?? 0)
      .filter(n => n > 0);
    if (known.length) {
      const avg = known.reduce((a, b) => a + b, 0) / known.length;
      const curWords = wordCounts[wcKey(props.sourceId, props.mangaId, props.chapter.id)] ?? avg;
      let remainWords = curWords * (1 - inChapter);
      for (let i = idx + 1; i < total; i++) {
        remainWords += wordCounts[wcKey(props.sourceId, props.mangaId, props.chapters[i].id)] ?? avg;
      }
      const mins = remainWords / speed;
      remainLabel = mins < 1 ? "剩余 约1 分钟"
        : mins < 60 ? `剩余 约${Math.round(mins)} 分钟`
        : `剩余 约${Math.floor(mins / 60)} 小时 ${Math.round(mins % 60)} 分`;
    }
  }
  return {
    duration: seconds > 0 ? formatDuration(seconds) : "—",
    pct: total > 0 ? `${bookPct < 10 ? bookPct.toFixed(2) : bookPct.toFixed(1)} %` : "—",
    remain: remainLabel,
    speed: speed > 0 ? `${Math.round(speed)} 字/分钟` : "—",
    notes: `${bookBookmarks(props.sourceId, props.mangaId).length} 条`,
  };
});

/* 替换净化（Legado ReplaceRule）：正文/标题按 order 应用，只改显示与朗读，
   不改缓存原文；规则变更后 computed 自动重排版。 */
const displayParas = computed(() => {
  void replaceRules.length; // 规则增删/开关变化触发重算（深层字段靠 reactive 追踪）
  return paragraphs.value.map(p => applyReplaceRules(p,
    { bookName: props.mangaTitle, sourceName: sourceName.value, kind: "content" }));
});
function cleanTitle(t: string): string {
  return applyReplaceRules(t, { bookName: props.mangaTitle, sourceName: sourceName.value, kind: "title" });
}
const displayTitle = computed(() => cleanTitle(props.chapter.title));
/* 富文本安全子集（源站颜色/加粗）：段落内嵌 <font color="#rrggbb">/<b> 标记，
   这里解析成 runs 渲染；纯文本版供搜索/朗读/复制。标记由 htmlToParagraphs 清洗生成。 */
interface RichRun { text: string; color?: string; bold?: boolean }
function decodeRichEntities(t: string) { return t.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"); }
function plainOf(t: string) { return decodeRichEntities(t.replace(/<\/?(?:font|b)(?:\s[^>]*)?>/gi, "")); }
const plainParas = computed(() => displayParas.value.map(plainOf));
function parseRich(src: string): RichRun[] {
  const runs: RichRun[] = [];
  const colors: (string | undefined)[] = []; let bold = 0, last = 0;
  const re = /<font color="(#[0-9a-fA-F]{6})">|<\/font>|<b>|<\/b>/g;
  let m: RegExpExecArray | null;
  const push = (t: string) => { if (t) runs.push({ text: decodeRichEntities(t), color: colors[colors.length - 1], bold: bold > 0 }); };
  while ((m = re.exec(src))) {
    push(src.slice(last, m.index));
    if (m[1]) colors.push(m[1].toLowerCase());
    else if (m[0] === "</font>") colors.pop();
    else if (m[0] === "<b>") bold++;
    else bold = Math.max(0, bold - 1);
    last = m.index + m[0].length;
  }
  push(src.slice(last));
  return runs.length ? runs : [{ text: "" }];
}

/* 章节缓存（下载=缓存正文，目录云图标=未缓存） */
const cacheKey = (cid: string) => `manga-reader:novel-cache:${props.sourceId}:${props.mangaId}:${cid}`;
async function cacheChapterText(ch: Chapter) {
  try {
    if (localStorage.getItem(cacheKey(ch.id))) return;
    const source = getSource(props.sourceId);
    if (!source.chapterText) return;
    const paras = (await source.chapterText(ch.id, props.mangaId)).paragraphs;
    localStorage.setItem(cacheKey(ch.id), JSON.stringify(paras));
    recordWordCount(props.sourceId, props.mangaId, ch.id, paras);
  } catch { /* 后台缓存失败静默，不打扰阅读 */ }
}
function cacheCurrent() {
  try { localStorage.setItem(cacheKey(props.chapter.id), JSON.stringify(paragraphs.value)); recordWordCount(props.sourceId, props.mangaId, props.chapter.id, paragraphs.value); showToast("本章已缓存，可离线看"); }
  catch { showToast("缓存空间不足"); }
}

/* 真断行分页（照 Legado ChapterProvider 思路）：canvas 逐字测宽 -> 行 -> 按行高装页，
   段落可跨页拆分，不切半行、不留半页空白 */
interface NovelLine { para: number; text: string; first: boolean; last: boolean; runs: RichRun[] }
const measureCtx = document.createElement("canvas").getContext("2d")!;
function wrapPara(text: string, para: number, width: number): NovelLine[] {
  const fs = settings.fontSize;
  const chars: { ch: string; color?: string; bold?: boolean }[] = [];
  for (const run of parseRich(text)) for (const ch of run.text) chars.push({ ch, color: run.color, bold: run.bold });
  const indentW = fs * settings.indentChars;
  const lines: NovelLine[] = [];
  let line: typeof chars = [], lineW = 0, first = true;
  const limit = () => width - (first ? indentW : 0);
  const flush = (last: boolean) => {
    const runs: RichRun[] = [];
    for (const c of line) {
      const tail = runs[runs.length - 1];
      if (tail && tail.color === c.color && !!tail.bold === !!c.bold) tail.text += c.ch;
      else runs.push({ text: c.ch, color: c.color, bold: c.bold });
    }
    lines.push({ para, text: line.map(c => c.ch).join(""), first, last, runs });
  };
  for (const c of chars) {
    measureCtx.font = `${c.bold ? Math.min(700, settings.fontWeight + 300) : settings.fontWeight} ${fs}px ${novelFontStack()}`;
    const w = measureCtx.measureText(c.ch).width + settings.letterSpacing;
    // 标点不落行首：超宽也挂在本行末尾，靠两端对齐压缩
    if (line.length && lineW + w > limit() && !"，。、；：？！）】」』…·,.!?;:%".includes(c.ch)) {
      flush(false);
      line = []; lineW = 0; first = false;
    }
    line.push(c); lineW += w;
  }
  if (line.length || !lines.length) flush(true);
  else lines[lines.length - 1].last = true;
  return lines;
}
const pages = computed<NovelLine[][]>(() => {
  const width = Math.min(viewport.value.w, 720) - settings.margin * 2;
  const linePx = settings.fontSize * settings.lineHeight;
  const gapPx = settings.paraGap * settings.fontSize;
  // 有实测舞台高就按实测装页（留 2px 余量防亚像素切字）；未量到前用保守估算
  const pageH = Math.max(linePx * 8, stageH.value > 0
    ? stageH.value - 2
    : viewport.value.h - (settings.showHeader ? 84 : 40) - (settings.showFooter ? 44 : 16));
  // 章节标题可能折行：按标题字宽估行数，别只算一行把正文顶出页底
  const titleLines = Math.max(1, Math.ceil(([...props.chapter.title].length * settings.fontSize * 1.3) / Math.max(1, width)));
  const titleH = titleLines * settings.fontSize * 1.3 * 1.4 + settings.fontSize * 1.1;
  const out: NovelLine[][] = []; let cur: NovelLine[] = [], used = titleH;
  displayParas.value.forEach((text, i) => {
    if (!text.replace(/<[^>]*>/g, "").trim()) return; // 净化后空段不占版面
    for (const ln of wrapPara(text, i, width)) {
      // 装页只看行本身放不放得下；段距在行后，页尾段距溢出舞台只是空白被裁，
      // 把它算进成本会白白少装一行、页底空一截
      if (cur.length && used + linePx > pageH) { out.push(cur); cur = []; used = 0; }
      cur.push(ln); used += linePx + (ln.last ? gapPx : 0);
    }
  });
  if (cur.length || !out.length) out.push(cur);
  return out;
});
function pageOfPara(para: number) {
  const idx = pages.value.findIndex(pg => pg.some(l => l.para === para));
  return idx >= 0 ? idx : 0;
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
function saveProgress(para: number) {
  currentPara.value = para; clearTimeout(saveTimer);
  saveTimer = setTimeout(() => setProgress({
    sourceId: props.sourceId, mangaId: props.mangaId, chapterId: props.chapter.id,
    chapterTitle: props.chapter.title, pageIndex: para, pageTotal: paragraphs.value.length,
    mangaTitle: props.mangaTitle, coverUrl: props.coverUrl,
    chapterIndex: chapterIdx.value >= 0 ? chapterIdx.value : undefined,
    chapterTotal: props.chapters.length || undefined, kind: "novel",
  }), 400);
}

async function load(force = false) {
  // 不先清正文/亮「加载中」：下一章已预缓存时同步换章，章末翻页不闪空白；
  // 确认缓存未命中要联网时才进加载态（见下方）。
  error.value = ""; stopAuto();
  let ttsResume = false;
  try {
    const k = `novel-tts-resume:${props.sourceId}:${props.mangaId}:${props.chapter.id}`;
    ttsResume = sessionStorage.getItem(k) === "1"; sessionStorage.removeItem(k);
  } catch {}
  if (!ttsResume) stopTts();
  try {
    let paras: string[] | null = null;
    if (!force) { try { const c = localStorage.getItem(cacheKey(props.chapter.id)); if (c) paras = JSON.parse(c); } catch {} }
    if (!paras) {
      loading.value = true; paragraphs.value = [];
      const source = getSource(props.sourceId);
      if (!source.chapterText) throw new Error("这个源不支持小说正文");
      paras = (await source.chapterText(props.chapter.id, props.mangaId)).paragraphs;
    }
    paragraphs.value = paras;
    recordWordCount(props.sourceId, props.mangaId, props.chapter.id, paras);
    const saved = getProgress(props.sourceId, props.mangaId);
    // 从下一章往回翻进本章：落到最后一页（Legado 行为），用 sessionStorage 标记跨组件重建
    let wantEnd = false;
    try {
      const k = `novel-pending-end:${props.sourceId}:${props.mangaId}:${props.chapter.id}`;
      wantEnd = sessionStorage.getItem(k) === "1"; sessionStorage.removeItem(k);
    } catch {}
    let pendingPara = -1;
    try {
      const k = `novel-pending-para:${props.sourceId}:${props.mangaId}:${props.chapter.id}`;
      const v = sessionStorage.getItem(k); sessionStorage.removeItem(k);
      if (v != null) pendingPara = Number(v);
    } catch {}
    const para = pendingPara >= 0 ? Math.min(pendingPara, paras.length - 1) : wantEnd ? paras.length - 1
      : saved?.chapterId === props.chapter.id ? Math.min(saved.pageIndex, paras.length - 1) : 0;
    currentPara.value = Math.max(0, para);
    pageIndex.value = pageOfPara(currentPara.value);
    saveProgress(currentPara.value);
    await nextTick();
    if (settings.mode === "scroll" && currentPara.value > 0) paraEls.value[currentPara.value]?.scrollIntoView({ block: "start" });
    else scrollEl.value?.scrollTo(0, 0);
    if (settings.autoCacheNext && nextChapter.value) void cacheChapterText(nextChapter.value);
    if (ttsResume) { ttsState.value = "playing"; void speakPara(0).catch(e => { ttsState.value = "paused"; ttsError.value = friendlyTtsError(e); }); }
  } catch (e) { error.value = e instanceof Error ? e.message : String(e); }
  finally { loading.value = false; }
}
let scrollRaf = 0;
function onScroll() {
  if (settings.mode !== "scroll" || scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    if (!scrollEl.value) return;
    const top = scrollEl.value.scrollTop + 90;
    const els = paraEls.value;
    let lo = 0, hi = els.length - 1, idx = 0;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (els[mid] && els[mid].offsetTop <= top) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
    if (idx !== currentPara.value) saveProgress(idx);
  });
}
/* 点按整页时长：标准 300ms，速度设置只做倍率（极速太短会像闪切、优雅太长会拖） */
const animMs = computed(() => ({ fast: 210, standard: 300, slow: 400, elegant: 500 })[settings.animSpeed]);
/* ---------- 跟手翻页（Legado 手感）----------
   三层预渲染（上一页/当前页/下一页，章界为提示层），拖动只改 transform/opacity，
   不重排版、不重算分页。覆盖：新页盖入/当前页移出露出下页；滑动：前后页一起平移；
   仿真：跟手位移+倾斜+渐变阴影的卷页近似（非真 3D 卷曲）；无动画：松手直接换页。 */
const dragX = ref(0);            // 当前位移 px（负=往下一页，正=往上一页）
const activeDir = ref<0 | 1 | -1>(0);
const phase = ref<"idle" | "drag" | "settle">("idle");
const settleMs = ref(0);
let settleTimer: ReturnType<typeof setTimeout> | undefined;
let settleRaf = 0;
let settleToken = 0;
/* 仿真位移走非响应式变量直驱 canvas：dragX 每帧变化会让 Vue 重渲染三层正文，
   是仿真翻页僵硬的主因；canvas 只读 simDragX，松手/结束时再同步回 dragX。 */
let simDragX = 0;
const stageW = computed(() => Math.min(viewport.value.w, 720));
const dragProgress = computed(() => Math.min(1, Math.abs(dragX.value) / Math.max(1, stageW.value)));
const hasAdjacent = (dir: 1 | -1) => {
  const i = pageIndex.value + dir;
  return i >= 0 && i < pages.value.length;
};
const hasBeyond = (dir: 1 | -1) => hasAdjacent(dir) || (dir > 0 ? !!nextChapter.value : !!prevChapter.value);
function resetDrag() {
  settleToken++;
  if (settleRaf) cancelAnimationFrame(settleRaf);
  settleRaf = 0;
  clearTimeout(settleTimer);
  dragX.value = 0; simDragX = 0; activeDir.value = 0; phase.value = "idle"; settleMs.value = 0;
  nativeDragDir = 0;
}
function commitTurn(dir: 1 | -1) {
  turnDir.value = dir;
  const next = pageIndex.value + dir;
  if (next < 0) {
    if (prevChapter.value) {
      try { sessionStorage.setItem(`novel-pending-end:${props.sourceId}:${props.mangaId}:${prevChapter.value.id}`, "1"); } catch {}
      emit("changeChapter", prevChapter.value);
    }
    return;
  }
  if (next >= pages.value.length) { if (nextChapter.value) emit("changeChapter", nextChapter.value); return; }
  pageIndex.value = next; saveProgress(pages.value[next][0]?.para ?? 0); scrollEl.value?.scrollTo(0, 0);
}
/* 收尾缓动：翻过去先快后慢（easeOutCubic，前 30% 时间走完约 66% 位移）；
   回弹带小幅过冲（easeOutBack s=1.2，过冲在 step 里夹到 8px 内，不弹跳过头）。
   全部模式 JS 逐帧驱动 dragX：CSS transition 会把微读两层 opacity 插值回
   交叉淡化重影，仿真 canvas 又不跟 transition（旧实现松手直接瞬跳到终点）。 */
const easeOutCubic = (k: number) => 1 - Math.pow(1 - k, 3);
const easeOutBack = (k: number) => { const s = 1.2, u = k - 1; return 1 + (s + 1) * u * u * u + s * u * u; };
/* 仿真卷页缓动：纯 easeOutCubic 前载太重（25% 时间折线已走 70%，像被抽走），
   与线性混合让折线推进更匀、尾段仍减速落定。 */
const easeSimCurl = (k: number) => 0.55 * easeOutCubic(k) + 0.45 * k;
/** 松手/点按后的收尾动画：commit=true 翻过去，false 回弹。
 *  velocity 为松手时手指速度 px/ms（带符号，点按传 0）：快甩快收、慢放慢收，
 *  时长 = 剩余距离时长与速度时长混合后夹在 [110ms×速度倍率, 基准×1.2]。 */
function settle(commit: boolean, velocity = 0) {
  const dir = activeDir.value;
  if (!dir) { resetDrag(); return; }
  if (nativeCurlActive.value && nativeDragDir === dir) {
    // 原生跟手收尾：时长口径与 canvas 版一致（剩余距离/速度混合）
    const W = stageW.value;
    const remain = commit ? Math.max(0, W - Math.abs(simDragX)) : Math.abs(simDragX);
    const base = animMs.value * 1.25;
    let dur = base * Math.sqrt(Math.min(1, remain / W));
    const toward = commit ? -dir : dir;
    if (Math.abs(velocity) >= 0.08 && Math.sign(velocity) === toward) {
      dur = dur * 0.35 + (remain / (Math.abs(velocity) * 1.5)) * 0.65;
    }
    const durMs = Math.round(Math.max(110 * (animMs.value / 300), Math.min(base * 1.2, dur)));
    phase.value = "settle";
    void curlEnd(commit, durMs).then((res) => {
      if (res === "fallback") {
        nativeCurlActive.value = false; nativeDragDir = 0; curlCancel();
        phase.value = "drag";
        settle(commit, velocity);
        return;
      }
      finishNativeCurl(dir, res === "commit");
    });
    return;
  }
  if (settings.animation === "none") {
    resetDrag();
    if (commit) commitTurn(dir);
    return;
  }
  const W = stageW.value;
  const travel = settings.animation === "simulation" ? W + curlBandMax.value : W;
  const target = commit ? (dir > 0 ? -travel : travel) : 0;
  const from = settings.animation === "simulation" ? simDragX : dragX.value;
  const remain = Math.abs(target - from);
  const base = settings.animation === "simulation" ? animMs.value * 1.25 : animMs.value;
  // 距离时长：按剩余比例的平方根缩放（拖过半程松手不用再等整页时长）
  const distMs = base * Math.sqrt(Math.min(1, remain / travel));
  let dur = distMs;
  const toward = Math.sign(target - from);
  if (Math.abs(velocity) >= 0.08 && Math.sign(velocity) === toward) {
    const velMs = remain / (Math.abs(velocity) * 1.5);
    dur = distMs * 0.35 + velMs * 0.65;
  }
  const minMs = 110 * (animMs.value / 300);
  settleMs.value = Math.round(Math.max(minMs, Math.min(base * 1.2, dur)));
  phase.value = "settle";
  const token = ++settleToken;
  const durMs = settleMs.value;
  const yFrom = dragY, yTo = viewport.value.h / 2;
  let t0 = 0;
  const step = (t: number) => {
    if (token !== settleToken || phase.value !== "settle") return;
    if (!t0) t0 = t;
    const k = Math.min(1, (t - t0) / durMs);
    const e = !commit ? easeOutBack(k) : settings.animation === "simulation" ? easeSimCurl(k) : easeOutCubic(k);
    let x = from + (target - from) * e;
    if (!commit) x = from < 0 ? Math.min(x, 8) : Math.max(x, -8); // 回弹过冲封顶 8px
    if (settings.animation === "simulation") {
      simDragX = x;
      // 仿真折线倾斜随收尾平滑回正，不阶梯跳变
      dragY = yFrom + (yTo - yFrom) * (k * k * (3 - 2 * k));
      scheduleCurlDraw();
    } else dragX.value = x;
    if (k < 1) { settleRaf = requestAnimationFrame(step); return; }
    settleRaf = 0;
    // 动画一结束同帧换页归零，不再多等（旧实现 setTimeout +30ms 有死尾巴）
    if (commit) commitTurn(dir);
    resetDrag();
  };
  settleRaf = requestAnimationFrame(step);
}
/** 点按两侧/音量键/自动翻页：同样走跟手动画（从 0 滑到整页），快速连点在动画中忽略防串页 */
function turnPage(dir: 1 | -1) {
  if (phase.value !== "idle") return;
  if (!hasBeyond(dir)) { showToast(dir > 0 ? "已经是最后一章" : "已经是第一章"); return; }
  if (settings.animation === "none") { commitTurn(dir); return; }
  if (settings.animation === "simulation") {
    const opts = nativeCurlOpts(dir, false, Math.round(animMs.value * 1.25));
    if (opts) {
      activeDir.value = dir;
      phase.value = "settle";
      nativeCurlActive.value = true;
      void curlTap(opts).then((res) => {
        if (res === "commit") { finishNativeCurl(dir, true); return; }
        // 原生没跑起来：撤层走旧 canvas 点按动画
        nativeCurlActive.value = false;
        curlCancel();
        phase.value = "idle"; activeDir.value = 0;
        turnPageCanvas(dir);
      });
      return;
    }
  }
  turnPageCanvas(dir);
}
function turnPageCanvas(dir: 1 | -1) {
  activeDir.value = dir;
  // 仿真点按从右下/左下页角卷起（折线带倾斜），不是整页平移
  dragY = settings.animation === "simulation" ? viewport.value.h * 0.84 : viewport.value.h / 2;
  dragX.value = dir > 0 ? -0.5 : 0.5; simDragX = dragX.value; phase.value = "drag";
  requestAnimationFrame(() => settle(true));
}
/** 三层各自的 transform/zIndex/阴影。idx 相对当前页：-1 上一页 0 当前 1 下一页。
 *  动画全程只动 transform/opacity（合成层）；下层视差+变暗走 layerDim 遮罩 opacity。 */
function layerStyle(rel: -1 | 0 | 1): Record<string, string> {
  const W = stageW.value, dx = dragX.value, dir = activeDir.value;
  const anim = settings.animation;
  const pr = Math.min(1, Math.abs(dx) / Math.max(1, W));
  let x = rel * W, z = rel === 0 ? 2 : 1, extra = "", shadow = "none", origin = "center", opacity = "1";
  if (dir !== 0 && anim !== "none") {
    if (anim === "micro") {
      // 微读：顺序淡化 + 位移/缩放。绝不交叉淡化——两层同时半透明会重影
      // （真机录屏已证）。前半程旧页左移/右移 30px 并缩到 .985 淡出，
      // 后半程新页从反向 28px、.985 缩放滑入；透明度映射非线性，
      // 新页在进度约 73% 已全显，尾巴只剩位移收尾，不拖一长段淡入。
      const outK = Math.min(1, pr * 2), inK = Math.max(0, pr * 2 - 1);
      if (rel === 0) {
        x = -dir * 30 * outK; z = 2;
        extra = ` scale(${(1 - 0.015 * outK).toFixed(4)})`;
        opacity = String(pr < 0.5 ? Math.pow(1 - outK, 1.4) : 0);
      } else if (rel === dir) {
        x = dir * 28 * (1 - inK); z = 1;
        extra = ` scale(${(0.985 + 0.015 * inK).toFixed(4)})`;
        opacity = String(pr < 0.5 ? 0 : Math.pow(Math.min(1, inK * 2.2), 0.75));
      } else { x = -dir * W; z = 0; opacity = "0"; }
    } else if (anim === "slide") {
      // 滑动：领边跟手 1:1，拖尾页轻微缩小+变暗（layerDim）造纵深，
      // 进来页带柔和投影，避免整块硬推。
      x = dx + rel * W;
      if (rel === dir) { z = 2; shadow = `${dir > 0 ? "-16px" : "16px"} 0 28px rgba(0,0,0,${(0.10 + 0.10 * Math.sin(Math.PI * pr)).toFixed(3)})`; }
      else if (rel === 0) { z = 1; extra = ` scale(${(1 - 0.02 * pr).toFixed(4)})`; }
      else z = 0;
    } else if (dir > 0) {
      // 覆盖/仿真：当前页被拖走，下页在下面视差滑入（36px→0）并由暗转亮
      if (rel === 0) { x = dx; z = 2; shadow = `-16px 0 30px rgba(0,0,0,${(0.12 + 0.12 * Math.sin(Math.PI * pr)).toFixed(3)})`; }
      else if (rel === 1) { x = 36 * (1 - pr); z = 1; }
      else { x = -W; z = 0; }
    } else if (!hasBeyond(-1)) {
      // 已是第一章：当前页橡皮筋右移，左侧露出边界提示
      if (rel === 0) { x = dx; z = 2; shadow = "-16px 0 30px rgba(0,0,0,.16)"; }
      else if (rel === -1) { x = dx - W; z = 1; }
      else { x = W; z = 0; }
    } else {
      // 上一页从左侧盖进来，当前页在下面被推开一点并变暗缩小
      if (rel === -1) { x = dx - W; z = 2; shadow = `16px 0 30px rgba(0,0,0,${(0.12 + 0.12 * Math.sin(Math.PI * pr)).toFixed(3)})`; }
      else if (rel === 0) { x = 28 * pr; z = 1; extra = ` scale(${(1 - 0.015 * pr).toFixed(4)})`; }
      else { x = W; z = 0; }
    }
  }
  return {
    transform: `translate3d(${x}px,0,0)${extra}`,
    transformOrigin: origin,
    zIndex: String(z),
    boxShadow: shadow,
    opacity,
    // 背景图主题下静止层是透明的（露出整屏背景图）；覆盖/滑动动画中层与层
    // 重叠，透明层会让下层文字透出来重影，动画期间强制不透明底色。
    // 微读靠顺序淡化不重叠，保持透明让背景图连续。
    background: dir !== 0 && anim !== "micro" && anim !== "none" ? "var(--novel-bg)" : "",
    visibility: curlActive.value || (dir === 0 && rel !== 0) ? "hidden" : "visible",
  };
}
/** 下层/拖尾页变暗遮罩强度（0–0.18），随进度连续变化，只动 opacity */
function layerDim(rel: -1 | 0 | 1): number {
  const dir = activeDir.value, anim = settings.animation;
  if (!dir || anim === "micro" || anim === "none" || anim === "simulation") return 0;
  const pr = dragProgress.value;
  if (anim === "slide") return rel === 0 ? 0.12 * pr : 0;
  // 覆盖：下页被盖住时最暗，露出越多越亮；上一页盖入时当前页渐暗
  if (dir > 0) return rel === 1 ? 0.18 * (1 - pr) : 0;
  return rel === 0 && hasBeyond(-1) ? 0.16 * pr : 0;
}
/** 仿真/覆盖时移动层内的渐变阴影强度（中段最深、两端收掉，随进度平滑） */
const curlShade = computed(() => {
  if (settings.animation === "slide" || settings.animation === "micro" || settings.animation === "none" || !activeDir.value) return 0;
  const pr = dragProgress.value;
  return (settings.animation === "simulation" ? 0.34 : 0.16) * Math.sin(Math.PI * Math.min(1, pr * 0.92 + 0.04));
});
const linesOf = (idx: number) => pages.value[idx] ?? [];
/* ---------- 仿真真卷页（照 Legado SimulationPageDelegate + 用户录屏）----------
   Legado 做法：整页先渲成 bitmap，calcPoints 算两条贝塞尔折线，
   依次画当前页平面区 / 下一页+阴影 / 当前页阴影 / 背面（矩阵镜像+渐变阴影）。
   这里用 canvas 等效：整页位图（页眉+正文+页脚）预渲染，
   折线随手指（触摸 Y 决定倾斜），卷带分条绘制背面镜像（圆柱非线性压缩），
   带内渐变阴影（亮边→深灰脊）+ 下层投影，页眉页脚随整页一起卷。 */
const curlCanvas = ref<HTMLCanvasElement | null>(null);
const headEl = ref<HTMLElement | null>(null);
const footEl = ref<HTMLElement | null>(null);
const stageEl = ref<HTMLElement | null>(null);
/* 量舞台实际高度喂给分页；高度变化（首测/旋转/页眉页脚开关）重分页后
   按当前段落重新锚定页码，进度不跳。滚动模式没有舞台，stageH 保持 0 不影响。 */
let stageRo: ResizeObserver | undefined;
watch(stageEl, (el) => {
  stageRo?.disconnect(); stageRo = undefined;
  if (!el) return;
  const apply = () => {
    const h = el.clientHeight;
    if (h > 0 && Math.abs(h - stageH.value) > 1) stageH.value = h;
  };
  apply();
  stageRo = new ResizeObserver(apply);
  stageRo.observe(el);
});
watch(stageH, () => {
  if (settings.mode !== "page" || phase.value !== "idle" || !paragraphs.value.length) return;
  pageIndex.value = pageOfPara(currentPara.value);
});
onBeforeUnmount(() => stageRo?.disconnect());
let dragY = 0; // 只供仿真 canvas 读，非响应式免每帧重渲染
/* 原生仿真翻页接管中（Kotlin 覆盖层）：canvas 版让位，DOM 层保持可见垫在覆盖层下 */
const nativeCurlActive = ref(false);
let nativeDragDir: 0 | 1 | -1 = 0;
const curlActive = computed(() =>
  settings.mode === "page" && settings.animation === "simulation" && phase.value !== "idle" && activeDir.value !== 0 && !nativeCurlActive.value);
const curlBandMax = computed(() => Math.max(56, Math.min(110, stageW.value * 0.19)));
const bitmapCache = new Map<string, HTMLCanvasElement>();
const charWidthCache = new Map<string, number>();
function charWidth(ctx: CanvasRenderingContext2D, ch: string): number {
  const key = ctx.font + "|" + ch;
  let w = charWidthCache.get(key);
  if (w === undefined) {
    if (charWidthCache.size > 4000) charWidthCache.clear();
    w = ctx.measureText(ch).width;
    charWidthCache.set(key, w);
  }
  return w;
}
function pageMetrics() {
  const stageTop = stageEl.value?.getBoundingClientRect().top ?? 56;
  const footTop = footEl.value?.getBoundingClientRect().top ?? viewport.value.h - 34;
  return { stageTop, footTop };
}
function pageBitmapKey(idx: number): string {
  const W = stageW.value, H = viewport.value.h;
  const { stageTop, footTop } = pageMetrics();
  const sig = [settings.fontSize, settings.lineHeight, settings.paraGap, settings.indent, settings.justify,
    settings.letterSpacing, settings.fontWeight, settings.fontFamily, settings.customFontName, settings.margin, settings.showHeader, settings.showFooter, theme.value.bg, theme.value.fg, theme.value.image, theme.value.dim, theme.value.mask, settings.bgImageName, clock.value, props.chapter.id, W, H,
    Math.round(stageTop), Math.round(footTop), pages.value.length].join("|");
  return `${idx}|${sig}`;
}
function renderPageBitmap(idx: number): HTMLCanvasElement {
  const W = stageW.value, H = viewport.value.h;
  const { stageTop, footTop } = pageMetrics();
  const key = pageBitmapKey(idx);
  const hit = bitmapCache.get(key);
  if (hit) return hit;
  if (bitmapCache.size > 10) bitmapCache.clear();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cv = document.createElement("canvas");
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  const ctx = cv.getContext("2d")!;
  ctx.scale(dpr, dpr);
  const fs = settings.fontSize;
  ctx.fillStyle = theme.value.bg; ctx.fillRect(0, 0, W, H);
  if (theme.value.image && novelBgBitmap.value) {
    const bmp = novelBgBitmap.value;
    const scale = Math.max(W / bmp.width, H / bmp.height);
    const dw = bmp.width * scale, dh = bmp.height * scale;
    ctx.drawImage(bmp, (W - dw) / 2, (H - dh) / 2, dw, dh);
    if (theme.value.dim > 0) {
      ctx.globalAlpha = theme.value.dim / 100;
      ctx.fillStyle = theme.value.mask; ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
    }
  }
  ctx.fillStyle = theme.value.fg; ctx.textBaseline = "alphabetic";
  // 页眉：章节名 + 时钟
  if (settings.showHeader) {
  ctx.globalAlpha = 0.55; ctx.font = `12px sans-serif`;
  const headTitle = idx === -2 ? (prevChapter.value?.title ?? "") : idx === -3 ? (nextChapter.value?.title ?? "") : props.chapter.title;
  let ht = headTitle;
  while (ht && ctx.measureText(ht).width > W - 110) ht = ht.slice(0, -1);
  ctx.fillText(ht, settings.margin, Math.max(20, stageTop - 16));
  ctx.textAlign = "right"; ctx.fillText(clock.value, W - settings.margin, Math.max(20, stageTop - 16)); ctx.textAlign = "left";
  }
  // 页脚：进度 + 页码
  ctx.font = `11px sans-serif`;
  if (settings.showFooter && idx >= 0) {
    const firstPara = pages.value[idx]?.[0]?.para ?? 0;
    const pct = paragraphs.value.length ? Math.round(((firstPara + 1) / paragraphs.value.length) * 100) : 0;
    ctx.fillText(`${pct}%`, settings.margin, footTop + 20);
    ctx.textAlign = "right"; ctx.fillText(`${idx + 1}/${pages.value.length} 页`, W - settings.margin, footTop + 20); ctx.textAlign = "left";
  }
  ctx.globalAlpha = 1;
  if (idx < 0) {
    const label = idx === -2
      ? (prevChapter.value ? `上一章 · ${prevChapter.value.title}` : "已经是第一章")
      : (nextChapter.value ? `下一章 · ${nextChapter.value.title}` : "已经是最后一章");
    ctx.globalAlpha = 0.55; ctx.font = `15px sans-serif`; ctx.textAlign = "center";
    ctx.fillText(label, W / 2, H / 2); ctx.textAlign = "left"; ctx.globalAlpha = 1;
    bitmapCache.set(key, cv);
    return cv;
  }
  let y = stageTop;
  if (idx === 0) {
    // 章节标题：大字居中（照录屏标题页），可换行
    const tfs = fs * 1.3;
    ctx.font = `700 ${tfs}px sans-serif`; ctx.textAlign = "center";
    const tLines: string[] = []; let cur = "";
    for (const ch of props.chapter.title) {
      if (cur && ctx.measureText(cur + ch).width > W - settings.margin * 2) { tLines.push(cur); cur = ""; }
      cur += ch;
    }
    if (cur) tLines.push(cur);
    for (const tl of tLines) { ctx.fillText(tl, W / 2, y + tfs); y += tfs * 1.4; }
    ctx.textAlign = "left";
    y += fs * 1.1 - tfs * 0.4;
  }
  const linePx = fs * settings.lineHeight;
  for (const ln of linesOf(idx)) {
    const indentW = ln.first ? fs * settings.indentChars : 0;
    const avail = W - settings.margin * 2 - indentW;
    // 测宽（含字距）算两端对齐的每字额外间距，与 DOM justify 一致
    let textW = 0;
    for (const run of ln.runs) {
      ctx.font = `${run.bold ? Math.min(700, settings.fontWeight + 300) : settings.fontWeight} ${fs}px ${novelFontStack()}`;
      for (const ch of run.text) textW += charWidth(ctx, ch) + settings.letterSpacing;
    }
    const nChars = [...ln.text].length;
    const extra = settings.justify && !ln.last && nChars > 1
      ? Math.max(0, (avail - textW) / (nChars - 1)) : 0;
    let x = settings.margin + indentW;
    const baseline = y + (linePx + fs * 0.78) / 2;
    for (const run of ln.runs) {
      ctx.font = `${run.bold ? Math.min(700, settings.fontWeight + 300) : settings.fontWeight} ${fs}px ${novelFontStack()}`;
      ctx.fillStyle = run.color ?? theme.value.fg;
      for (const ch of run.text) {
        ctx.fillText(ch, x, baseline);
        x += charWidth(ctx, ch) + settings.letterSpacing + extra;
      }
    }
    y += linePx + (ln.last ? settings.paraGap * fs : 0);
  }
  ctx.fillStyle = theme.value.fg;
  bitmapCache.set(key, cv);
  return cv;
}
let curlRaf = 0;
function scheduleCurlDraw() {
  if (curlRaf) return;
  curlRaf = requestAnimationFrame(() => { curlRaf = 0; drawCurl(); });
}
function drawCurl() {
  const cv = curlCanvas.value;
  if (!cv || !curlActive.value) return;
  const W = stageW.value, H = viewport.value.h;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  }
  const ctx = cv.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const dir = activeDir.value;
  const cur = pageIndex.value;
  const frontIdx = dir > 0 ? cur : (cur - 1 >= 0 ? cur - 1 : -2);
  const underIdx = dir > 0 ? (cur + 1 < pages.value.length ? cur + 1 : -3) : cur;
  const front = renderPageBitmap(frontIdx);
  const under = renderPageBitmap(underIdx);
  const bandMax = curlBandMax.value;
  // 折线位置：下一页 fold 从右边缘向左，上一页 fold 从左外向右
  const foldX = dir > 0 ? W + simDragX : simDragX - bandMax;
  const lifted = dir > 0 ? W - foldX : foldX + bandMax;
  const pr = Math.max(0, Math.min(1, lifted / Math.max(1, W)));
  const band = bandMax * Math.min(1, 0.18 + 0.82 * Math.sqrt(Math.min(1, lifted / (W * 0.5))));
  // 阴影强度随折叠进度：起卷时淡、中段最深、卷完收掉，不阶梯跳变
  const shadeK = Math.pow(Math.sin(Math.PI * Math.min(1, pr)), 0.7);
  cv.dataset.foldProgress = pr.toFixed(3);
  cv.dataset.foldX = String(Math.round(foldX));
  // 折线倾斜：手指越靠页角折线越斜（Legado 按触摸角选页角），上限约 8°
  const tilt = Math.max(-0.14, Math.min(0.14, (0.5 - dragY / Math.max(1, H)) * 0.28));
  const n = { x: Math.cos(tilt), y: -Math.sin(tilt) };   // 法线（指向下层）
  const d = { x: Math.sin(tilt), y: Math.cos(tilt) };    // 沿折线向下
  const mid = { x: foldX, y: H / 2 };
  const pt = (u: number, v: number) => ({ x: mid.x + n.x * u + d.x * v, y: mid.y + n.y * u + d.y * v });
  const pathUv = (u0: number, u1: number) => {
    const a = pt(u0, -H), b = pt(u1, -H), c = pt(u1, H), e = pt(u0, H);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.lineTo(e.x, e.y); ctx.closePath();
  };
  const gradUv = (u0: number, u1: number, stops: [number, string][]) => {
    const a = pt(u0, 0), b = pt(u1, 0);
    const g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
    for (const [o, c] of stops) g.addColorStop(o, c);
    return g;
  };
  ctx.clearRect(0, 0, W, H);
  // 只画可见子矩形（折线倾斜留 70px 余量），全屏 drawImage 是软件渲染大头
  const underX = Math.max(0, foldX - 70);
  ctx.drawImage(under, underX * dpr, 0, (W - underX) * dpr, H * dpr, underX, 0, W - underX, H);
  // 2) 下层投影（卷带右侧，录屏的深灰影带外缘）
  ctx.save(); pathUv(band, band + 58); ctx.clip();
  ctx.fillStyle = gradUv(band, band + 58, [[0, `rgba(0,0,0,${(0.40 * shadeK).toFixed(3)})`], [0.35, `rgba(0,0,0,${(0.18 * shadeK).toFixed(3)})`], [1, "rgba(0,0,0,0)"]]);
  ctx.fillRect(foldX + band - 70, 0, 58 + 140, H); ctx.restore();
  // 3) 当前页平面区（折线左侧）
  ctx.save(); pathUv(-W * 2, 0); ctx.clip();
  const frontW = Math.max(0, Math.min(W, foldX + 70));
  ctx.drawImage(front, 0, 0, frontW * dpr, H * dpr, 0, 0, frontW, H);
  // 平面区靠折线阴影
  ctx.fillStyle = gradUv(-34, 0, [[0, "rgba(0,0,0,0)"], [1, `rgba(0,0,0,${(0.20 * shadeK).toFixed(3)})`]]);
  ctx.fillRect(foldX - 104, 0, 174, H); ctx.restore();
  // 4) 卷带背面：分条镜像 + 圆柱非线性压缩（越靠外脊压缩越狠）
  const srcStart = Math.max(0, Math.min(W, foldX));
  const srcSpan = Math.max(1, W - srcStart);
  const strips = 28;
  for (let i = 0; i < strips; i++) {
    const t0 = i / strips, t1 = (i + 1) / strips;
    const u0 = t0 * band, u1 = t1 * band;
    const s0 = srcStart + srcSpan * (1 - Math.cos(t0 * Math.PI / 2));
    const s1 = srcStart + srcSpan * (1 - Math.cos(t1 * Math.PI / 2));
    ctx.save();
    pathUv(u0 - 0.6, u1 + 0.6); ctx.clip();
    ctx.translate(mid.x, mid.y); ctx.rotate(-tilt);
    ctx.translate(u0 + u1, 0); ctx.scale(-1, 1);
    ctx.globalAlpha = 0.92;
    ctx.drawImage(front, s0 * dpr, 0, Math.max(1, (s1 - s0) * dpr), H * dpr, u0, -H / 2, u1 - u0 + 0.8, H);
    ctx.restore();
  }
  // 背面透灰 + 卷带光影：亮边 → 中段微暗 → 外脊深灰（照录屏）
  ctx.save(); pathUv(0, band); ctx.clip();
  ctx.fillStyle = theme.value.bg; ctx.globalAlpha = 0.24; ctx.fillRect(foldX - 70, 0, band + 140, H); ctx.globalAlpha = 1;
  const bk = 0.35 + 0.65 * shadeK;
  ctx.fillStyle = gradUv(0, band, [
    [0, `rgba(255,255,255,${(0.34 * bk).toFixed(3)})`], [0.22, "rgba(255,255,255,.05)"],
    [0.55, `rgba(0,0,0,${(0.10 * bk).toFixed(3)})`], [0.82, `rgba(0,0,0,${(0.42 * bk).toFixed(3)})`],
    [0.96, `rgba(0,0,0,${(0.30 * bk).toFixed(3)})`], [1, `rgba(0,0,0,${(0.12 * bk).toFixed(3)})`],
  ]);
  ctx.fillRect(foldX - 70, 0, band + 140, H); ctx.restore();
  // 折线亮边 + 卷带外缘线
  for (const [u, style] of [[0, "rgba(0,0,0,.28)"], [band, "rgba(0,0,0,.35)"]] as const) {
    const a = pt(u, -H / 2), b = pt(u, H / 2);
    ctx.strokeStyle = style; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  }
}
watch([dragX, phase, activeDir], () => { if (curlActive.value) scheduleCurlDraw(); });
/* 仿真位图空闲预热：翻页首帧同步渲两页（逐字测宽）会卡住动画开头，
   页码/分页变化后在空闲时先渲好当前与相邻页，动画帧只剩卷带绘制。 */
let curlPrewarmTimer: ReturnType<typeof setTimeout> | undefined;
watch([pageIndex, pages, clock, () => settings.animation, () => settings.mode], () => {
  clearTimeout(curlPrewarmTimer);
  if (settings.animation !== "simulation" || settings.mode !== "page" || !pages.value.length) return;
  curlPrewarmTimer = setTimeout(() => {
    if (phase.value !== "idle") return;
    for (const idx of [pageIndex.value, pageIndex.value + 1, pageIndex.value - 1]) {
      if (idx >= 0 && idx < pages.value.length) renderPageBitmap(idx);
    }
    prepareNativeCurl();
  }, 120);
});


/* ---------- 原生仿真翻页（Kotlin 覆盖层，位图空闲预送）----------
   位图管线选前端预渲染导出而非原生截 WebView：下页/上页/章界提示页
   本就不在屏上，截图要换层闪烁；renderPageBitmap 已复刻排版/背景图/
   页眉页脚，导出 webp（不支持退 png）空闲送原生缓存，动画期零传输。
   原生不可用/位图未备好一律回退旧 canvas 版。 */
function curlIdxPair(dir: 1 | -1): { front: number; under: number } {
  const cur = pageIndex.value;
  return dir > 0
    ? { front: cur, under: cur + 1 < pages.value.length ? cur + 1 : -3 }
    : { front: cur - 1 >= 0 ? cur - 1 : -2, under: cur };
}
function prepareNativeCurl() {
  if (!nativeCurlSupported || settings.animation !== "simulation" || settings.mode !== "page" || !pages.value.length) return;
  const idxs = new Set<number>([pageIndex.value]);
  if (pageIndex.value + 1 < pages.value.length) idxs.add(pageIndex.value + 1); else if (nextChapter.value) idxs.add(-3);
  if (pageIndex.value - 1 >= 0) idxs.add(pageIndex.value - 1); else if (prevChapter.value) idxs.add(-2);
  const pagesToSend: { key: string; data: string }[] = [];
  for (const idx of idxs) {
    const key = pageBitmapKey(idx);
    if (curlPrepared(key)) continue;
    const cv = renderPageBitmap(idx);
    let data = cv.toDataURL("image/webp", 0.92);
    if (!data.startsWith("data:image/webp")) data = cv.toDataURL("image/png");
    pagesToSend.push({ key, data });
  }
  if (pagesToSend.length) void curlPrepare(pagesToSend);
}
function nativeCurlOpts(dir: 1 | -1, cornerTop: boolean, durationMs: number): CurlBeginOpts | null {
  if (!nativeCurlSupported) return null;
  const { front, under } = curlIdxPair(dir);
  const frontKey = pageBitmapKey(front), underKey = pageBitmapKey(under);
  if (!curlPrepared(frontKey) || !curlPrepared(underKey)) { prepareNativeCurl(); return null; }
  const W = stageW.value;
  return {
    frontKey, underKey, dir, cornerTop,
    rectLeft: (viewport.value.w - W) / 2, rectW: W, rectH: viewport.value.h,
    cssW: viewport.value.w, bgColor: theme.value.bg, durationMs,
  };
}
/** 原生动画结束：切页后等 DOM 换到新页再撤覆盖层，防旧页闪帧 */
function finishNativeCurl(dir: 1 | -1, commit: boolean) {
  if (commit) commitTurn(dir);
  resetDrag();
  nativeCurlActive.value = false;
  nativeDragDir = 0;
  requestAnimationFrame(() => requestAnimationFrame(() => curlDismiss()));
}

function seekPct(v: number) {
  if (!paragraphs.value.length) return;
  clearTimeout(settleTimer); resetDrag();
  const para = Math.min(paragraphs.value.length - 1, Math.max(0, Math.floor(v / 100 * paragraphs.value.length)));
  saveProgress(para);
  if (settings.mode === "page") pageIndex.value = pageOfPara(para);
  else void nextTick(() => paraEls.value[para]?.scrollIntoView({ block: "start" }));
}
function onTap(e: MouseEvent) {
  if (Date.now() - swipeAt < 350) return;
  if (Date.now() - selAt < 600) return;
  if (selText.value) { clearSelection(); return; }
  if (showToc.value || showInterface.value || showSettings.value || showSearch.value || showReplace.value || showSwitch.value || showTts.value || showTtsPage.value) return;
  const x = e.clientX / window.innerWidth;
  if (settings.clickTurn && settings.mode === "page" && x < 0.3) turnPage(-1);
  else if (settings.clickTurn && settings.mode === "page" && x > 0.7) turnPage(1);
  else showBars.value = !showBars.value;
}
function goChapter(c: Chapter) { showToc.value = false; showBars.value = false; if (c.id !== props.chapter.id) emit("changeChapter", c); }

/* 目录页与详情页共用 NovelTocPage；这里只留加书签与书签跳转 */
const showAddBookmark = ref(false); const bookmarkNote = ref("");
function openAddBookmark() { bookmarkNote.value = ""; showAddBookmark.value = true; showMore.value = false; }
function confirmAddBookmark() {
  const para = currentPara.value;
  addBookmark({
    bookName: props.mangaTitle, bookAuthor: "", chapterIndex: Math.max(0, chapterIdx.value),
    chapterPos: para, chapterName: props.chapter.title,
    bookText: (plainParas.value.slice(para).find(t => t.trim()) ?? plainParas.value[para] ?? "").slice(0, 120), content: bookmarkNote.value.trim(),
    sourceId: props.sourceId, mangaId: props.mangaId, chapterId: props.chapter.id,
  });
  showAddBookmark.value = false; showToast("书签已添加");
}
function jumpBookmark(b: Bookmark) {
  showToc.value = false;
  if (b.chapterId === props.chapter.id) { gotoPara(b.chapterPos); return; }
  try { sessionStorage.setItem(`novel-pending-para:${props.sourceId}:${props.mangaId}:${b.chapterId}`, String(b.chapterPos)); } catch {}
  const c = props.chapters.find(x => x.id === b.chapterId);
  if (c) emit("changeChapter", c); else showToast("这一章不在当前目录里");
}
function gotoPara(para: number) {
  const i = Math.max(0, Math.min(para, paragraphs.value.length - 1));
  currentPara.value = i; saveProgress(i);
  if (settings.mode === "scroll") paraEls.value[i]?.scrollIntoView({ block: "start" });
  else pageIndex.value = pageOfPara(i);
}

/* 本章搜索 */
const searchKw = ref(""); const searchHits = computed(() =>
  searchKw.value ? plainParas.value.map((p, i) => p.includes(searchKw.value) ? i : -1).filter(i => i >= 0) : []);
function jumpHit(i: number) { showSearch.value = false; seekPct(paragraphs.value.length ? (i / paragraphs.value.length) * 100 : 0); }

/* 自动滚动/翻页 */
const autoOn = ref(false); let autoTimer: ReturnType<typeof setInterval> | undefined;
function stopAuto() { autoOn.value = false; clearInterval(autoTimer); }
function toggleAuto() {
  if (autoOn.value) { stopAuto(); return; }
  autoOn.value = true; showBars.value = false;
  autoTimer = setInterval(() => {
    if (settings.mode === "scroll") {
      const el = scrollEl.value; if (!el) return;
      el.scrollBy(0, settings.autoSpeed / 10);
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 4 && nextChapter.value) { stopAuto(); emit("changeChapter", nextChapter.value); }
    } else turnPage(1);
  }, settings.mode === "scroll" ? 100 : Math.max(3000, 14000 - settings.autoSpeed * 80));
  showToast("自动阅读已开，点屏幕中间出菜单可关");
}

/* 朗读（照 Legado）：原生 TTS 引擎/语速/音调（照 Legado 不挑发音人），逐段朗读+高亮跟随+
   自动下一章；安卓 TTS 无真暂停，暂停=停在当前段，续读从该段重读。
   Web 环境回退 speechSynthesis 并在面板标注。 */
const showTts = ref(false);
const ttsState = ref<"idle" | "playing" | "paused">("idle");
const ttsPara = ref(-1);
const ttsEngines = ref<{ name: string; label: string }[]>([]);
const ttsError = ref("");
const ttsLoading = ref(false);
let ttsSeq = 0;
let ttsListener: { unregister: () => Promise<void> } | null = null;
const ttsNative = immersiveSupported; // 安卓 App 内走原生引擎
const ttsPhonePerm = ref(false);
const ttsOverlayPerm = ref(false);
let ttsPausedByCall = false;
let ttsPausedByFocus = false;
const ttsImportText = ref("");
const ttsImporting = ref(false);
/** 当前选中的在线引擎（Legado HttpTTS）；null=系统引擎 */
const currentHttpRule = computed(() => httpRuleByEngine(settings.ttsEngine));
/* 朗读专注页（照 2026-12-22 参考图）：专注=封面+章节名，文稿=正文高亮跟随；
   背景=封面主色压深纯色铺满（取色失败回退深红棕，不刷默认蓝） */
const showTtsPage = ref(false);
const showTtsMultiRole = ref(false);
const ttsCoverRgb = ref("");
watch(() => props.coverUrl, (u) => { void extractCoverRgb(u).then(rgb => { if (u === props.coverUrl) ttsCoverRgb.value = rgb; }); }, { immediate: true });
const ttsSeekPara = ref<number | null>(null);
const ttsDisplayPara = computed(() => ttsSeekPara.value ?? (ttsPara.value >= 0 ? ttsPara.value : currentPara.value));
const ttsTotalParas = computed(() => Math.max(1, plainParas.value.length));
function onTtsSeekInput(v: number) { ttsSeekPara.value = v; }
function onTtsSeekCommit(v: number) {
  ttsSeekPara.value = null;
  const target = Math.min(plainParas.value.length - 1, Math.max(0, v));
  if (ttsState.value === "playing") { ttsSeq++; ttsWaiter = null; if (ttsNative) void ttsInvoke("tts_audio_stop").catch(() => {}); void startTts(target); }
  else { ttsPara.value = target; ttsFollow(target); }
  ttsSentence.value = splitSentences(plainParas.value[target] ?? "")[0] ?? "";
}
function closeTtsPageStop() { stopTts(); showTtsPage.value = false; }
const ttsPageMode = ref<"immersive" | "original">("immersive");
const showTtsTimer = ref(false);
const ttsTab = ref<"basic"|"read"|"engine">("basic");
const ttsSentence = ref("");
const ttsOriginalEl = ref<HTMLElement | null>(null);
watch([ttsPara, ttsPageMode, showTtsPage], async () => {
  if (!showTtsPage.value || ttsPageMode.value !== "original") return;
  await nextTick();
  ttsOriginalEl.value?.querySelector("p.current")?.scrollIntoView({ block: "center", behavior: "smooth" });
});
/** 按句切分（沉浸页当前句跟随）；超长句再按逗号切 */
function splitSentences(text: string): string[] {
  const t = text.trim();
  if (!t) return [];
  if (/^[\s\p{C}\p{P}\p{Z}\p{S}]+$/u.test(t)) return [];
  const raw = t.match(/[^。！？!?；;…]+[。！？!?；;…]+["」』）)]*|[^。！？!?；;…]+$/g) ?? [t];
  const out: string[] = [];
  for (const part of raw) {
    let rest = part.trim();
    while (rest.length > 180) {
      let cut = rest.lastIndexOf("，", 180);
      if (cut < 90) cut = 180; else cut += 1;
      out.push(rest.slice(0, cut)); rest = rest.slice(cut);
    }
    if (rest) out.push(rest);
  }
  return out;
}
/* 定时停止（照 MD3 ReadAloudTimerSheet：按分钟/按章节互斥，0=关闭） */
let ttsTimerDeadline = 0;
let ttsTimerChaptersLeft = 0;
let ttsTimerFinishPending = false;
const ttsTimerLeftMin = ref(0);
let ttsTimerTick: ReturnType<typeof setInterval> | undefined;
function armTtsTimer() {
  clearInterval(ttsTimerTick); ttsTimerDeadline = 0; ttsTimerLeftMin.value = 0; ttsTimerFinishPending = false;
  if (settings.ttsTimerMode === "minute" && settings.ttsTimerMinutes > 0) {
    ttsTimerDeadline = Date.now() + settings.ttsTimerMinutes * 60000;
    ttsTimerLeftMin.value = settings.ttsTimerMinutes;
    ttsTimerTick = setInterval(() => {
      const left = ttsTimerDeadline - Date.now();
      ttsTimerLeftMin.value = Math.max(0, Math.ceil(left / 60000));
      if (left <= 0) {
        clearInterval(ttsTimerTick);
        if (settings.ttsTimerFinishChapter) { ttsTimerFinishPending = true; showToast("定时到，读完本章停止"); }
        else { stopTts(); showToast("定时停止朗读"); }
      }
    }, 1000);
  } else if (settings.ttsTimerMode === "chapter") {
    ttsTimerChaptersLeft = settings.ttsTimerChapters;
  }
}
function setTtsTimer(patch: Partial<typeof settings>) {
  updateNovelSettings(patch);
  if (ttsState.value === "playing") armTtsTimer();
}
const ttsTimerLabel = computed(() => {
  if (settings.ttsTimerMode === "minute" && settings.ttsTimerMinutes > 0)
    return ttsTimerLeftMin.value > 0 && ttsState.value === "playing" ? `${ttsTimerLeftMin.value}分钟` : `${settings.ttsTimerMinutes}分钟`;
  if (settings.ttsTimerMode === "chapter" && settings.ttsTimerChapters > 0) return `${settings.ttsTimerChapters}章`;
  return "";
});
/** 在线分片播放等待器：一段切多片逐片播，done 事件唤醒下一片 */
let ttsWaiter: { id: string; resolve: () => void; reject: (e: Error) => void } | null = null;
/** 跟随系统时不传语速/音调（Legado ttsFollowSys 默认开、从不 setPitch） */
const ttsRatePayload = () => (settings.ttsFollowSys ? null : settings.ttsRate);
const ttsPitchPayload = () => (settings.ttsFollowSys ? null : settings.ttsPitch);
/** 原生报错翻成中文可操作提示，不再红字裸奔英文 */
function friendlyTtsError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/registerListener|not allowed by ACL/i.test(m))
    return "朗读监听没开通（旧版本权限缺失），更新到新版后重试";
  if (/[\u4e00-\u9fff]/.test(m)) return m;
  return `朗读出错：${m}。可换个引擎，或到系统设置「文字转语音」检查后重试`;
}
async function applyTtsConfig() {
  if (!ttsNative) return;
  try {
    const r = await ttsInvoke<{ phonePermission: boolean; overlayPermission: boolean }>(
      "tts_configure", {
        ignoreAudioFocus: settings.ttsIgnoreAudioFocus,
        pauseOnCall: settings.ttsPauseOnCall,
        wakeLock: settings.ttsWakeLock,
        mediaButtons: settings.ttsMediaButtons,
      });
    ttsPhonePerm.value = r.phonePermission;
    ttsOverlayPerm.value = r.overlayPermission;
  } catch (e) { ttsError.value = friendlyTtsError(e); }
}
async function syncFloating() {
  if (!ttsNative) return;
  try {
    const r = await ttsInvoke<{ status: string }>("tts_floating", {
      enabled: settings.ttsFloating, playing: ttsState.value === "playing",
    });
    if (r.status === "need_permission") {
      ttsOverlayPerm.value = false;
      showToast("悬浮窗还没授权：点面板里「去授权悬浮窗」，允许后回来再开");
    } else if (settings.ttsFloating) ttsOverlayPerm.value = true;
  } catch (e) { ttsError.value = friendlyTtsError(e); }
}
async function onTtsSetting(key: string, checked: boolean) {
  updateNovelSettings({ [key]: checked } as never);
  if (key === "ttsPauseOnCall" && checked && ttsNative && !ttsPhonePerm.value) {
    try {
      const r = await ttsInvoke<{ phonePermission: boolean }>("tts_request_phone_permission");
      ttsPhonePerm.value = r.phonePermission;
      if (!r.phonePermission)
        showToast("请在弹窗里允许「读取手机状态」，来电暂停才能生效；拒绝了可到系统设置里开");
    } catch (e) { ttsError.value = friendlyTtsError(e); }
  }
  await applyTtsConfig();
  if (key === "ttsFloating") await syncFloating();
}
async function openOverlaySettings() {
  try { await ttsInvoke("open_overlay_settings"); }
  catch (e) { ttsError.value = friendlyTtsError(e); }
}
async function openSystemTtsSettings() {
  if (!ttsNative) { showToast("浏览器环境没有系统 TTS 设置页"); return; }
  try { await ttsInvoke("open_tts_settings"); }
  catch (e) { ttsError.value = friendlyTtsError(e); }
}
function onTtsControl(action: string) {
  if (action === "play") { if (ttsState.value !== "playing") void startTts(); }
  else if (action === "toggle") {
    if (ttsState.value === "playing") pauseTts(); else void startTts();
  }
  else if (action === "pause") { if (ttsState.value === "playing") pauseTts(); }
  else if (action === "prev") ttsJump(-1);
  else if (action === "next") ttsJump(1);
  else if (action === "nextChapter") {
    if (nextChapter.value) {
      stopTts();
      try { sessionStorage.setItem(`novel-tts-resume:${props.sourceId}:${props.mangaId}:${nextChapter.value.id}`, "1"); } catch {}
      emit("changeChapter", nextChapter.value);
    } else showToast("已经是最后一章");
  }
  else if (action === "close") { stopTts(); updateNovelSettings({ ttsFloating: false }); void syncFloating(); }
  else if (action === "callPause") {
    if (ttsState.value === "playing") { ttsPausedByCall = true; pauseTts(); }
  }
  else if (action === "callResume") {
    if (ttsPausedByCall) { ttsPausedByCall = false; void startTts(); }
  }
  else if (action === "focusPause") {
    if (ttsState.value === "playing") { ttsPausedByFocus = true; pauseTts(); }
  }
  else if (action === "focusResume") {
    if (ttsPausedByFocus) { ttsPausedByFocus = false; void startTts(); }
  }
}
async function ttsInvoke<T>(cmd: string, payload?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(`plugin:apk-installer|${cmd}`, payload ? { payload } : {});
}
async function ensureTtsListener() {
  if (ttsListener || !ttsNative) return;
  const { addPluginListener } = await import("@tauri-apps/api/core");
  ttsListener = await addPluginListener<{ utteranceId: string; status: string; message?: string }>(
    "apk-installer", "tts-utterance",
    (e: { utteranceId: string; status: string; message?: string }) => {
      if (ttsWaiter && e.utteranceId === ttsWaiter.id) {
        const w = ttsWaiter; ttsWaiter = null;
        if (e.status === "done") w.resolve();
        else w.reject(new Error(e.message || "这一段朗读失败，换个引擎试试"));
        return;
      }
      if (ttsState.value !== "playing") return;
      if (e.utteranceId !== `p${ttsPara.value}-${ttsSeq}`) return;
      if (e.status === "done") void ttsAdvance(ttsPara.value + 1);
      else { ttsState.value = "paused"; ttsError.value = e.message || "这一段朗读失败，换个引擎试试"; }
    },
  );
  await addPluginListener<{ action: string }>(
    "apk-installer", "tts-control", (e) => onTtsControl(e.action));
}
async function loadTtsEngines() {
  if (!ttsNative) return;
  ttsLoading.value = true; ttsError.value = "";
  try {
    const res = await ttsInvoke<{ engines: { name: string; label: string }[]; defaultEngine: string }>("tts_engines");
    ttsEngines.value = res.engines;
    if (!res.engines.length && !currentHttpRule.value) {
      ttsError.value = "没找到语音引擎：请到系统设置「文字转语音」安装语音引擎（如讯飞/谷歌语音服务），或导入在线朗读引擎";
      return;
    }
    // 不把默认引擎包名写进设置：空=系统默认（Legado 同款，换系统默认引擎自动跟随）
    if (!currentHttpRule.value) await initTtsEngine();
  } catch (e) { ttsError.value = friendlyTtsError(e); }
  finally { ttsLoading.value = false; }
}
async function initTtsEngine() {
  if (!ttsNative) return;
  await ttsInvoke("tts_init", {
    engine: settings.ttsEngine || null, voice: null,
    rate: ttsRatePayload(), pitch: ttsPitchPayload(),
  });
}
async function pickTtsEngine(name: string) {
  if (ttsState.value !== "idle") stopTts();
  updateNovelSettings({ ttsEngine: name });
  ttsError.value = "";
  if (name.startsWith(HTTP_ENGINE_PREFIX)) return;
  ttsLoading.value = true;
  try { await initTtsEngine(); }
  catch (e) { ttsError.value = friendlyTtsError(e); }
  finally { ttsLoading.value = false; }
}
async function importHttpTts() {
  ttsImporting.value = true; ttsError.value = "";
  try {
    const n = await importHttpTtsFromText(ttsImportText.value);
    ttsImportText.value = "";
    showToast(`已导入 ${n} 个在线朗读引擎`);
    const last = httpTtsRules[httpTtsRules.length - 1];
    if (last) await pickTtsEngine(HTTP_ENGINE_PREFIX + last.id);
  } catch (e) { ttsError.value = friendlyTtsError(e); }
  finally { ttsImporting.value = false; }
}
function deleteHttpTts(id: number) {
  if (settings.ttsEngine === HTTP_ENGINE_PREFIX + id) {
    if (ttsState.value !== "idle") stopTts();
    updateNovelSettings({ ttsEngine: "" });
    void loadTtsEngines();
  }
  removeHttpTtsRule(id);
  showToast("已删除在线引擎");
}
function ttsFollow(para: number) {
  saveProgress(para);
  if (settings.mode === "page") {
    // 按页朗读（Legado）：读完当前页才翻页；按段则逐段跟随翻页
    const pg = pageOfPara(para);
    if (!settings.ttsByPage || pg !== pageIndex.value) pageIndex.value = pg;
  }
  else void nextTick(() => paraEls.value[para]?.scrollIntoView({ block: "center", behavior: "smooth" }));
}
let ttsFirstPara = -1; let ttsFirstText = "";
async function speakPara(para: number) {
  const text = (para === ttsFirstPara && ttsFirstText ? ttsFirstText : (plainParas.value[para] ?? "")).trim();
  if (para === ttsFirstPara) { ttsFirstPara = -1; ttsFirstText = ""; }
  const pageBefore = pageIndex.value;
  ttsPara.value = para; ttsFollow(para);
  // 按页朗读翻页时停顿一下再读（Legado 同款）
  if (settings.ttsByPage && settings.mode === "page" && pageIndex.value !== pageBefore)
    await new Promise(r => setTimeout(r, 350));
  // 照 Legado：纯标点/空白段不读（notReadAloudRegex），按句切分（沉浸页当前句跟随）
  const chunks = splitSentences(text);
  if (!chunks.length) { await ttsAdvance(para + 1); return; }
  ttsSeq++;
  const seq = ttsSeq;
  if (ttsNative && currentHttpRule.value) {
    await ensureTtsListener();
    const rule = currentHttpRule.value;
    const speed = speakSpeedOf(settings.ttsRate, settings.ttsFollowSys);
    for (let i = 0; i < chunks.length; i++) {
      if (seq !== ttsSeq || ttsState.value !== "playing") return;
      const req = buildHttpTtsRequest(rule, chunks[i], speed);
      const uid = `p${para}-${seq}-c${i}`;
      // 预下载下一片/下一段，段间不卡顿（Legado 提前下载后续段同理）
      ttsSentence.value = chunks[i];
      const nextText = chunks[i + 1] ?? splitSentences(plainParas.value[para + 1] ?? "")[0];
      if (nextText) {
        try {
          const nreq = buildHttpTtsRequest(rule, nextText, speed);
          void ttsInvoke("tts_audio_prefetch", { ...nreq, headers: JSON.stringify(nreq.headers), utteranceId: "prefetch", stream: settings.ttsStream, rate: ttsRatePayload() }).catch(() => {});
        } catch { /* 预下载拼请求失败不影响当前段 */ }
      }
      await new Promise<void>((resolve, reject) => {
        ttsWaiter = { id: uid, resolve, reject };
        ttsInvoke("tts_audio_play", { ...req, headers: JSON.stringify(req.headers), utteranceId: uid, stream: settings.ttsStream, rate: ttsRatePayload() })
          .catch((e) => { if (ttsWaiter?.id === uid) ttsWaiter = null; reject(e); });
      });
    }
    if (seq === ttsSeq && ttsState.value === "playing") await ttsAdvance(para + 1);
  } else if (ttsNative) {
    await ensureTtsListener();
    for (let i = 0; i < chunks.length; i++) {
      if (seq !== ttsSeq || ttsState.value !== "playing") return;
      ttsSentence.value = chunks[i];
      const uid = `p${para}-${seq}-c${i}`;
      await new Promise<void>((resolve, reject) => {
        ttsWaiter = { id: uid, resolve, reject };
        ttsInvoke("tts_speak", {
          text: chunks[i], utteranceId: uid,
          voice: null, rate: ttsRatePayload(), pitch: ttsPitchPayload(),
        }).catch((e) => { if (ttsWaiter?.id === uid) ttsWaiter = null; reject(e); });
      });
    }
    if (seq === ttsSeq && ttsState.value === "playing") await ttsAdvance(para + 1);
  } else {
    if (!("speechSynthesis" in window)) throw new Error("当前环境不支持朗读（无系统语音合成）");
    window.speechSynthesis.cancel();
    for (let i = 0; i < chunks.length; i++) {
      if (seq !== ttsSeq || ttsState.value !== "playing") return;
      ttsSentence.value = chunks[i];
      await new Promise<void>((resolve, reject) => {
        const u = new SpeechSynthesisUtterance(chunks[i]);
        u.lang = "zh-CN"; u.rate = settings.ttsRate; u.pitch = settings.ttsPitch;
        u.onend = () => resolve();
        u.onerror = (e) => { if ((e as SpeechSynthesisErrorEvent).error === "interrupted" || (e as SpeechSynthesisErrorEvent).error === "canceled") resolve(); else reject(new Error("这一段朗读失败")); };
        window.speechSynthesis.speak(u);
      });
    }
    if (seq === ttsSeq && ttsState.value === "playing") await ttsAdvance(para + 1);
  }
}
async function ttsAdvance(next: number) {
  if (ttsState.value !== "playing") return;
  if (next < plainParas.value.length) {
    try { await speakPara(next); }
    catch (e) { ttsState.value = "paused"; ttsError.value = friendlyTtsError(e); }
    return;
  }
  // 定时：按章节计数 / 分钟到点读完本章再停
  if (ttsTimerFinishPending) { stopTts(); showToast("定时停止朗读"); return; }
  if (settings.ttsTimerMode === "chapter" && ttsTimerChaptersLeft > 0) {
    ttsTimerChaptersLeft--;
    if (ttsTimerChaptersLeft <= 0) { stopTts(); showToast("定时停止朗读"); return; }
  }
  // 本章读完：自动下一章（可关），跨章用 sessionStorage 标记续读
  if (settings.ttsAutoNext && nextChapter.value) {
    try { sessionStorage.setItem(`novel-tts-resume:${props.sourceId}:${props.mangaId}:${nextChapter.value.id}`, "1"); } catch {}
    emit("changeChapter", nextChapter.value);
    return;
  }
  ttsState.value = "idle"; ttsPara.value = -1;
  showToast(nextChapter.value ? "本章朗读完" : "全书朗读完");
}
async function startTts(fromPara?: number) {
  ttsError.value = "";
  try {
    // 在线引擎真暂停：续读从暂停处继续，不重读整段
    if (fromPara === undefined && ttsState.value === "paused" && ttsNative && currentHttpRule.value && ttsWaiter) {
      await applyTtsConfig();
      ttsState.value = "playing";
      void syncFloating();
      await ttsInvoke("tts_audio_resume");
      return;
    }
    if (ttsNative && !currentHttpRule.value && !ttsEngines.value.length) await loadTtsEngines();
    if (ttsError.value) { showTts.value = true; return; }
    await applyTtsConfig();
    if (ttsNative) await ensureTtsListener();
    ttsState.value = "playing";
    void syncFloating();
    armTtsTimer();
    await speakPara(fromPara ?? (ttsPara.value >= 0 ? ttsPara.value : currentPara.value));
  } catch (e) {
    ttsState.value = "idle";
    ttsError.value = friendlyTtsError(e);
    showTts.value = true;
  }
}
function pauseTts() {
  if (ttsNative && currentHttpRule.value && ttsWaiter) {
    // 在线音频真暂停：保留分片等待器，续读从暂停处继续
    void ttsInvoke("tts_audio_pause").catch(() => {});
  } else {
    // 系统 TTS 无真暂停：停在当前段，续读从该段重读（面板已明说）
    ttsSeq++;
    ttsWaiter = null;
    if (ttsNative) void ttsInvoke("tts_stop").catch(() => {});
    else try { window.speechSynthesis?.cancel(); } catch {}
  }
  if (ttsState.value === "playing") ttsState.value = "paused";
  void syncFloating();
}
function stopTts() {
  clearInterval(ttsTimerTick); ttsTimerDeadline = 0; ttsTimerLeftMin.value = 0; ttsTimerFinishPending = false;
  ttsSeq++;
  ttsWaiter = null;
  if (ttsNative) {
    void ttsInvoke("tts_audio_stop").catch(() => {});
    void ttsInvoke("tts_stop").catch(() => {});
  } else try { window.speechSynthesis?.cancel(); } catch {}
  ttsState.value = "idle"; ttsPara.value = -1;
  void syncFloating();
}
function ttsJump(delta: number) {
  const target = Math.min(plainParas.value.length - 1, Math.max(0, (ttsPara.value >= 0 ? ttsPara.value : currentPara.value) + delta));
  ttsSeq++;
  ttsWaiter = null;
  if (ttsNative) void ttsInvoke("tts_audio_stop").catch(() => {});
  if (ttsState.value === "playing") void startTts(target);
  else { ttsPara.value = target; ttsFollow(target); }
}
function openTtsPanel() {
  showTtsPage.value = true; showBars.value = false;
  if (!ttsSentence.value) ttsSentence.value = splitSentences(plainParas.value[ttsPara.value >= 0 ? ttsPara.value : currentPara.value] ?? "")[0] ?? "";
  void applyTtsConfig();
  if (ttsNative) void ensureTtsListener().catch(e => { ttsError.value = friendlyTtsError(e); });
  if (!ttsEngines.value.length) void loadTtsEngines();
}
function openTtsSheet(tab: "basic"|"read"|"engine" = "basic") {
  ttsTab.value = tab;
  showTts.value = true;
  void applyTtsConfig();
  if (ttsNative) void ensureTtsListener().catch(e => { ttsError.value = friendlyTtsError(e); });
  if (!ttsEngines.value.length) void loadTtsEngines();
}

/* 夜间 */
let prevBg = "";
function toggleNight() {
  const night = NOVEL_NIGHT_BG;
  if (settings.bg === night) switchNovelBg(prevBg || NOVEL_BGS[0].bg);
  else { prevBg = settings.bg; switchNovelBg(night); }
}
async function copyChapter() {
  showMore.value = false;
  try { await navigator.clipboard.writeText(plainParas.value.join("\n\n")); showToast("本章文字已复制"); }
  catch { showToast("复制失败"); }
}


/* 阅读设置页真开关：常亮/音量键/滑动阈值/方向 */
let wakeLock: { release: () => Promise<void> } | null = null;
async function applyKeepAwake() {
  if (await setNativeKeepAwake(settings.keepAwake)) return;
  try {
    if (settings.keepAwake && !wakeLock) wakeLock = await (navigator as any).wakeLock?.request("screen") ?? null;
    if (!settings.keepAwake && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { wakeLock = null; }
}
function onVisibility() {
  if (document.visibilityState === "visible") { void applyKeepAwake(); syncImmersive(); }
  // 切后台/回前台由 App 层统一 suspend/refresh，这里不重复动系统栏
}
/* 沉浸式（照 Legado）：菜单/目录/弹层打开时系统栏出现，关菜单按开关藏栏；
   开关在设置长列表「隐藏状态栏/隐藏导航栏」，默认开。 */
function syncImmersive() {
  const menuOpen = showBars.value || showToc.value || showInterface.value || showSettings.value ||
    showSearch.value || showReplace.value || showSwitch.value || showTts.value || showTtsPage.value;
  void setReaderImmersive(!menuOpen && settings.hideStatusBar, !menuOpen && settings.hideNavBar);
}
watch([showBars, showToc, showInterface, showSettings, showSearch, showReplace, showSwitch, showTts, showTtsPage,
  () => settings.hideStatusBar, () => settings.hideNavBar], syncImmersive);
function toggleImmersiveSwitch(key: "hideStatusBar" | "hideNavBar", on: boolean) {
  updateNovelSettings({ [key]: on });
  if (!immersiveSupported) showToast("沉浸式只在安卓 App 内生效");
}
watch(() => settings.keepAwake, () => void applyKeepAwake());
watch(() => settings.volumeKeys, (on) => void setNativeVolumeKeys(on), { immediate: true });
function onNativeVolumeKey(e: Event) {
  if (!settings.volumeKeys || showInterface.value || showSettings.value || showToc.value) return;
  const delta = (e as CustomEvent<number>).detail >= 0 ? 1 : -1;
  if (settings.mode === "page") turnPage(delta);
  else scrollEl.value?.scrollBy(0, delta * window.innerHeight * 0.85);
}
function onKeydown(e: KeyboardEvent) {
  if (!settings.volumeKeys || showInterface.value || showSettings.value || showToc.value) return;
  const k = e.key;
  if (k === "VolumeDown" || k === "AudioVolumeDown") { e.preventDefault(); settings.mode === "page" ? turnPage(1) : scrollEl.value?.scrollBy(0, window.innerHeight * 0.85); }
  else if (k === "VolumeUp" || k === "AudioVolumeUp") { e.preventDefault(); settings.mode === "page" ? turnPage(-1) : scrollEl.value?.scrollBy(0, -window.innerHeight * 0.85); }
}
let touchX = 0, touchY = 0, swipeAt = 0;
let dragLocked = false, dragAborted = false, touchId = -1;
let dragLockOffset = 0; // 锁定横向拖动时吃掉的阈值位移，避免页面起步跳 8px
let velSamples: { t: number; x: number }[] = [];
const anySheetOpen = () => showBars.value || showToc.value || showInterface.value || showSettings.value || showSearch.value || showReplace.value || showSwitch.value || showTts.value;

/* 长按选字（照 Legado 截图抄：选区高亮+手柄，浮动菜单 替换/复制/书签/朗读/字典/网页搜索，
   第二行 菜单配置 可开关各菜单项）。正文静态渲染两种模式都是 DOM（canvas 只在卷页动画时
   盖上去），所以翻页/卷页模式也能逐字选；动画进行中不触发。 */
const SEL_ITEMS = [
  { key: "replace", label: "替换" }, { key: "copy", label: "复制" },
  { key: "bookmark", label: "书签" }, { key: "tts", label: "朗读" },
  { key: "dict", label: "字典" }, { key: "web", label: "网页搜索" },
] as const;
const selText = ref(""); const selPara = ref(-1); const selOffset = ref(0);
const selMenuPos = ref<{ left: number; top: number } | null>(null);
const showSelConfig = ref(false);
let selTimer: ReturnType<typeof setTimeout> | undefined; let selAt = 0;
const selVisibleItems = computed(() => {
  const hidden = new Set(settings.selMenuHidden.split(",").filter(Boolean));
  return SEL_ITEMS.filter(i => !hidden.has(i.key));
});
function clearSelection() {
  selText.value = ""; selMenuPos.value = null;
  try { window.getSelection()?.removeAllRanges(); } catch {}
}
function paraOfNode(node: Node | null): number {
  let el = node instanceof Element ? node : node?.parentElement;
  while (el && !el.hasAttribute("data-para")) el = el.parentElement;
  return el ? Number(el.getAttribute("data-para")) : -1;
}
function refreshSelMenu() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) { selText.value = ""; selMenuPos.value = null; return; }
  const text = sel.toString();
  if (!text.trim()) { selText.value = ""; selMenuPos.value = null; return; }
  const range = sel.getRangeAt(0);
  const rect = range.getBoundingClientRect();
  selText.value = text;
  selPara.value = paraOfNode(range.startContainer);
  // 选中处在段内的偏移（朗读从选中处开始用）：段纯文本里找选中文本
  const paraText = selPara.value >= 0 ? (plainParas.value[selPara.value] ?? "") : "";
  const idx = paraText.indexOf(text.trim().slice(0, 30));
  selOffset.value = idx >= 0 ? idx : 0;
  const menuW = Math.min(window.innerWidth - 16, 360);
  selMenuPos.value = {
    left: Math.max(8, Math.min(rect.left + rect.width / 2 - menuW / 2, window.innerWidth - menuW - 8)),
    top: rect.top > 150 ? rect.top - 108 : Math.min(rect.bottom + 14, window.innerHeight - 130),
  };
}
function onSelectionChange() { if (settings.longPressSelect) refreshSelMenu(); }
function startLongPress(x: number, y: number) {
  clearTimeout(selTimer);
  if (!settings.longPressSelect || anySheetOpen() || phase.value !== "idle") return;
  selTimer = setTimeout(() => {
    const doc = document as any;
    const range: Range | null = doc.caretRangeFromPoint?.(x, y) ?? null;
    if (!range) return;
    if (paraOfNode(range.startContainer) < 0) return;
    // 照 Legado：长按先选中一小段（向前后扩到标点/空白边界，封顶 60 字），再拖手柄扩选
    const node = range.startContainer;
    if (node.nodeType === Node.TEXT_NODE) {
      const t = node.textContent ?? ""; let a = range.startOffset, b = range.startOffset;
      const stop = /[\s，。！？；：、,.!?;:\n]/;
      while (a > 0 && !stop.test(t[a - 1]) && range.startOffset - a < 30) a--;
      while (b < t.length && !stop.test(t[b]) && b - range.startOffset < 30) b++;
      if (b === a) b = Math.min(t.length, a + 1);
      range.setStart(node, a); range.setEnd(node, b);
    }
    const sel = window.getSelection();
    sel?.removeAllRanges(); sel?.addRange(range);
    selAt = Date.now();
    try { navigator.vibrate?.(15); } catch {}
    refreshSelMenu();
  }, 450);
}
function cancelLongPress() { clearTimeout(selTimer); }
function openExternal(url: string) {
  const w = window.open(url, "_blank");
  if (!w) { void navigator.clipboard?.writeText(url).catch(() => {}); showToast("链接已复制，粘到浏览器打开"); }
}
async function selAction(key: string) {
  const text = selText.value.trim(); if (!text) return;
  const para = selPara.value >= 0 ? selPara.value : currentPara.value;
  if (key === "copy") {
    try { await navigator.clipboard.writeText(text); showToast("已复制"); } catch { showToast("复制失败"); }
    clearSelection();
  } else if (key === "replace") {
    // 照 Legado：选中文字建替换净化规则（pattern 预填、非正则、范围=本书），打开替换页填替换内容
    const rule = emptyRule(sortedRules().length);
    rule.name = text.slice(0, 30); rule.pattern = text; rule.isRegex = false;
    rule.scope = props.mangaTitle; rule.scopeContent = true;
    saveRule(rule); clearSelection(); showReplace.value = true;
    showToast("已建替换规则，在列表里点它填替换内容");
  } else if (key === "bookmark") {
    addBookmark({
      bookName: props.mangaTitle, bookAuthor: "", chapterIndex: Math.max(0, chapterIdx.value),
      chapterPos: para, chapterName: props.chapter.title,
      bookText: text.slice(0, 120), content: text,
      sourceId: props.sourceId, mangaId: props.mangaId, chapterId: props.chapter.id,
    });
    clearSelection(); showToast("书签已添加");
  } else if (key === "tts") {
    const paraText = plainParas.value[para] ?? "";
    ttsFirstPara = para; ttsFirstText = paraText.slice(selOffset.value) || text;
    clearSelection(); void startTts(para);
  } else if (key === "dict") {
    openExternal(`https://dict.youdao.com/result?word=${encodeURIComponent(text.slice(0, 30))}&lang=en`);
    clearSelection();
  } else if (key === "web") {
    openExternal(`https://www.bing.com/search?q=${encodeURIComponent(text.slice(0, 60))}`);
    clearSelection();
  }
}
function toggleSelItem(key: string, on: boolean) {
  const hidden = new Set(settings.selMenuHidden.split(",").filter(Boolean));
  if (on) hidden.delete(key); else hidden.add(key);
  updateNovelSettings({ selMenuHidden: [...hidden].join(",") });
}

function onTouchStart(e: TouchEvent) {
  if (e.touches.length !== 1 || phase.value === "settle") { dragAborted = true; return; }
  const t = e.touches[0];
  touchId = t.identifier; touchX = t.clientX; touchY = t.clientY; dragY = t.clientY;
  dragLocked = false; dragAborted = false; dragLockOffset = 0;
  velSamples = [{ t: performance.now(), x: t.clientX }];
  startLongPress(t.clientX, t.clientY);
}
function onTouchMove(e: TouchEvent) {
  const mt = e.touches[0];
  if (mt && (Math.abs(mt.clientX - touchX) > 10 || Math.abs(mt.clientY - touchY) > 10)) cancelLongPress();
  if (settings.mode !== "page" || anySheetOpen() || dragAborted || phase.value === "settle") return;
  const t = [...e.touches].find(x => x.identifier === touchId) ?? e.touches[0];
  if (!t) return;
  const rawDx = t.clientX - touchX, dy = t.clientY - touchY; dragY = t.clientY;
  if (!dragLocked) {
    if (Math.abs(dy) > 14 && Math.abs(dy) >= Math.abs(rawDx)) { dragAborted = true; return; } // 竖向手势不翻页
    if (Math.abs(rawDx) < 8 || Math.abs(rawDx) <= Math.abs(dy) * 1.2) return;
    dragLocked = true; phase.value = "drag";
    dragLockOffset = Math.sign(rawDx) * 6;
    // 仿真跟手优先原生覆盖层：位图已备好才接管，ack 前 canvas 先画不空帧；
    // 章界无上下章的橡皮筋仍走 canvas。方向中途翻转则撤原生回 canvas。
    if (settings.animation === "simulation" && hasBeyond(rawDx < 0 ? 1 : -1)) {
      const dir0: 1 | -1 = rawDx < 0 ? 1 : -1;
      const opts = nativeCurlOpts(dir0, touchY < viewport.value.h / 2, 300);
      if (opts) {
        nativeDragDir = dir0;
        void curlDragBegin(opts).then((ok) => {
          if (ok && nativeDragDir === dir0 && phase.value === "drag") {
            nativeCurlActive.value = true;
            curlMove(rawDx, dy);
          } else {
            // ack 迟到（已松手/方向翻转）：撤覆盖层，canvas 收尾已在跑
            if (ok) curlCancel();
            if (nativeDragDir === dir0) nativeDragDir = 0;
          }
        });
      }
    }
  }
  e.preventDefault();
  const now = performance.now();
  velSamples.push({ t: now, x: t.clientX });
  velSamples = velSamples.filter(v => now - v.t < 120);
  const dir: 1 | -1 = rawDx < 0 ? 1 : -1;
  activeDir.value = dir;
  const W = stageW.value;
  let dx = Math.max(-W, Math.min(W, rawDx - dragLockOffset));
  // 章界且无上下章：橡皮筋阻尼，松手必回弹
  if (!hasBeyond(dir)) dx = Math.sign(dx) * Math.min(W * 0.35, Math.abs(dx) * 0.35);
  if (settings.animation === "simulation") {
    simDragX = dx;
    if (nativeDragDir && dir !== nativeDragDir) {
      // 拖拽方向翻转：原生覆盖层方向已定，撤掉回 canvas 继续跟手
      nativeDragDir = 0; nativeCurlActive.value = false; curlCancel();
    }
    if (nativeCurlActive.value) curlMove(rawDx, dy);
    else scheduleCurlDraw();
  }
  else dragX.value = settings.animation === "none" ? (dir > 0 ? -0.5 : 0.5) : dx;
  if (Math.abs(rawDx) > 10) swipeAt = Date.now();
}
function onTouchEnd(e: TouchEvent) {
  cancelLongPress();
  if (!dragLocked) { dragAborted = false; return; }
  dragLocked = false; dragAborted = false;
  swipeAt = Date.now();
  const t = e.changedTouches[0];
  const rawDx = t ? t.clientX - touchX : dragX.value;
  const dir = activeDir.value;
  // 速度：含抬手点的最近 100ms 采样；按住不动再松手，旧采样过期速度自然衰减到 0
  const now = performance.now();
  if (t) velSamples.push({ t: now, x: t.clientX });
  velSamples = velSamples.filter(v => now - v.t < 100);
  let vel = 0;
  if (velSamples.length > 1) {
    const a = velSamples[0], b = velSamples[velSamples.length - 1];
    if (b.t > a.t) vel = (b.x - a.x) / (b.t - a.t); // px/ms，负=向左
  }
  if (!dir || !hasBeyond(dir)) { settle(false, vel); return; }
  const distOk = Math.abs(rawDx) >= Math.max(settings.swipeThreshold * 2, stageW.value * 0.2);
  const flickOk = Math.abs(rawDx) >= settings.swipeThreshold && Math.abs(vel) >= 0.4 && Math.sign(vel) === Math.sign(rawDx);
  settle(distOk || flickOk, vel);
}
function onTouchCancel() {
  cancelLongPress();
  if (dragLocked) { dragLocked = false; settle(false); }
  dragAborted = false;
}
async function setOrientation(v: typeof settings.orientation) {
  updateNovelSettings({ orientation: v });
  if (await setNativeOrientation(v)) return;
  try {
    const o = screen.orientation as any;
    if (v === "auto") o?.unlock?.();
    else await o?.lock?.(v);
  } catch { showToast("当前环境不支持锁定方向"); }
}
watch(() => props.chapter.id, () => { clearTimeout(settleTimer); if (nativeCurlActive.value) { nativeCurlActive.value = false; curlCancel(); } resetDrag(); void load(); });
watch(pages, () => { if (phase.value === "idle" && settings.mode === "page" && paragraphs.value.length) pageIndex.value = pageOfPara(currentPara.value); });
watch(() => settings.mode, async () => {
  pageIndex.value = pageOfPara(currentPara.value);
  await nextTick();
  if (settings.mode === "scroll") paraEls.value[currentPara.value]?.scrollIntoView({ block: "start" });
});

/* ---------- 阅读统计（时长/字数，照漫画阅读器口径）----------
 * 时长：前台可见且正文已加载时每 5 秒结算（单次封顶 15 秒）；
 * 字数：本章内段落首次成为当前段时计其纯文本字数，来回翻不重复，
 * 换章重新计。无痕模式由 stats 层统一拦截不记。 */
function statsRef(): StatsBookRef {
  return { sourceId: props.sourceId, mangaId: props.mangaId, title: props.mangaTitle,
    coverUrl: props.coverUrl };
}
let statsLastTickAt = 0;
let statsTimer: number | undefined;
const statsSeenParas = new Set<number>();
let statsSeenChapterKey = "";
function settleNovelReadingTime() {
  const now = Date.now();
  if (statsLastTickAt && document.visibilityState === "visible" && !loading.value && !error.value && paragraphs.value.length) {
    const elapsed = (now - statsLastTickAt) / 1000;
    if (elapsed > 0) recordReadingSeconds(statsRef(), Math.min(elapsed, 15));
  }
  statsLastTickAt = now;
}
function countStatsPara(idx: number) {
  if (loading.value || error.value || !paragraphs.value.length) return;
  const chapterKey = `${props.sourceId}:${props.mangaId}:${props.chapter.id}`;
  if (chapterKey !== statsSeenChapterKey) { statsSeenChapterKey = chapterKey; statsSeenParas.clear(); }
  if (idx < 0 || idx >= paragraphs.value.length || statsSeenParas.has(idx)) return;
  statsSeenParas.add(idx);
  const words = (plainParas.value[idx] ?? "").replace(/\s/g, "").length;
  if (words > 0) recordWords(statsRef(), words);
}
watch(currentPara, countStatsPara);
watch(() => props.chapter.id, () => countStatsPara(currentPara.value));
watch(loading, (isLoading) => { if (!isLoading) countStatsPara(currentPara.value); });
let unregisterBack: (() => void) | undefined;
onMounted(() => {
  unregisterBack = registerBackHandler(() => {
    if (showSelConfig.value) { showSelConfig.value = false; return true; }
    if (selText.value) { clearSelection(); return true; }
    if (showTtsMultiRole.value) { showTtsMultiRole.value = false; return true; }
    if (showTtsTimer.value) { showTtsTimer.value = false; return true; }
    if (showToc.value) { showToc.value = false; return true; }
    if (showTtsPage.value && !showTts.value) { showTtsPage.value = false; return true; }
    if (showInterface.value || showSettings.value || showSearch.value || showReplace.value || showMore.value || showTts.value || showAddBookmark.value) {
      showInterface.value = showSettings.value = showSearch.value = showReplace.value = showMore.value = showTts.value = showAddBookmark.value = false; return true;
    }
    if (showBars.value) { showBars.value = false; return true; }
    return false;
  });
  document.addEventListener("selectionchange", onSelectionChange);
  window.addEventListener("keydown", onKeydown); window.addEventListener("native-volume-key", onNativeVolumeKey); window.addEventListener("resize", onResize); tickClock();
  void setNativeOrientation(settings.orientation);
  if (settings.fontFamily === "custom") void ensureCustomFontLoaded(settings.customFontName);
  if (settings.bgMode === "image") void ensureNovelBgLoaded(settings.bgImageName); clockTimer=setInterval(tickClock,30000);
  document.addEventListener("visibilitychange", onVisibility);
  syncImmersive();
  void applyKeepAwake();
  statsLastTickAt = Date.now();
  statsTimer = window.setInterval(settleNovelReadingTime, 5000);
  void load();
});
onBeforeUnmount(() => { if (nativeCurlActive.value) curlCancel(); settleNovelReadingTime(); window.clearInterval(statsTimer); unregisterBack?.(); clearTimeout(saveTimer); clearTimeout(settleTimer); stopAuto(); stopTts(); void ttsListener?.unregister().catch(() => {}); ttsListener = null; document.removeEventListener("selectionchange", onSelectionChange); window.removeEventListener("keydown", onKeydown); window.removeEventListener("native-volume-key", onNativeVolumeKey); window.removeEventListener("resize", onResize);
void setNativeKeepAwake(false); void setNativeOrientation("auto"); void setNativeVolumeKeys(false); clearInterval(clockTimer); document.removeEventListener("visibilitychange", onVisibility); void releaseReaderImmersive(); void wakeLock?.release().catch(() => {}); wakeLock = null; try { (screen.orientation as any)?.unlock?.(); } catch {} });
</script>

<template>
  <div class="novel-reader" :style="{ background: theme.bg, color: theme.fg, '--novel-bg': theme.bg, '--novel-page-bg': theme.image ? 'transparent' : theme.bg, '--novel-anim-ms': animMs + 'ms', '--novel-margin': settings.margin + 'px', fontFamily: novelFontStack() }">
    <div v-if="theme.image" class="novel-bgimg" :style="{ backgroundImage: `url(${novelBgUrl})` }"></div>
    <div v-if="theme.image && theme.dim > 0" class="novel-bgmask" :style="{ background: theme.mask, opacity: theme.dim / 100 }"></div>
    <div ref="scrollEl" class="novel-scroll" :class="{ paged: settings.mode === 'page' }" @scroll.passive="onScroll" @click="onTap" @touchstart.passive="onTouchStart" @touchmove="onTouchMove" @touchend.passive="onTouchEnd" @touchcancel.passive="onTouchCancel" @contextmenu.prevent>
      <div v-show="settings.showHeader" ref="headEl" class="novel-head" :style="{ visibility: curlActive ? 'hidden' : 'visible' }"><span>{{ displayTitle }}</span><span>{{ clock }}</span></div>
      <div class="novel-body" :class="{ paged: settings.mode === 'page', dragging: phase !== 'idle' }" :style="{ fontSize: settings.fontSize + 'px', lineHeight: settings.lineHeight, letterSpacing: settings.letterSpacing + 'px', fontWeight: settings.fontWeight, userSelect: settings.longPressSelect && phase === 'idle' ? 'text' : 'none' }">
        <h1 v-if="settings.mode === 'scroll'" class="novel-ch-title">{{ displayTitle }}</h1>
        <p v-if="loading" class="novel-state">加载中…</p>
        <div v-else-if="error" class="novel-state"><p>{{ error }}</p><button class="novel-btn" @click.stop="load(true)">重试</button></div>
        <template v-else-if="settings.mode === 'scroll'">
          <p v-for="(p, i) in displayParas" v-show="plainParas[i]?.trim()" :key="i" :ref="el => { if (el) paraEls[i] = el as HTMLElement; }"
            :data-para="i" class="novel-para" :class="{ 'tts-current': i === ttsPara && ttsState !== 'idle' }" :style="{ marginBottom: settings.paraGap + 'em', textIndent: settings.indentChars + 'em', textAlign: settings.justify ? 'justify' : 'left' }"><span v-for="(run, ri) in parseRich(p)" :key="ri" :style="{ color: run.color, fontWeight: run.bold ? 700 : undefined }">{{ run.text }}</span></p>
          <div class="novel-end">
            <button v-if="prevChapter" class="novel-btn" @click.stop="goChapter(prevChapter)">上一章</button>
            <button v-if="nextChapter" class="novel-btn primary" @click.stop="goChapter(nextChapter)">下一章</button>
            <span v-else>已经是最后一章</span>
          </div>
        </template>
        <div v-else ref="stageEl" class="novel-stage" :style="{ visibility: curlActive ? 'hidden' : 'visible' }">
          <div v-for="rel in ([-1, 0, 1] as const)" :key="rel" class="novel-layer" :style="layerStyle(rel)">
            <template v-if="pageIndex + rel >= 0 && pageIndex + rel < pages.length">
              <h1 v-if="pageIndex + rel === 0" class="novel-ch-title">{{ displayTitle }}</h1>
              <div v-for="(ln, i) in linesOf(pageIndex + rel)" :key="i" :data-para="ln.para" class="novel-line" :class="{ 'tts-current': ln.para === ttsPara && ttsState !== 'idle' }"
                :style="{ height: settings.fontSize * settings.lineHeight + 'px', marginBottom: ln.last ? settings.paraGap + 'em' : '0', paddingLeft: ln.first ? settings.indentChars + 'em' : '0', textAlign: settings.justify && !ln.last ? 'justify' : 'left', textAlignLast: settings.justify && !ln.last ? 'justify' : 'left' }"><span v-for="(run, ri) in ln.runs" :key="ri" :style="{ color: run.color, fontWeight: run.bold ? 700 : undefined }">{{ run.text }}</span></div>
            </template>
            <div v-else class="novel-boundary">
              <span v-if="rel < 0">{{ prevChapter ? `上一章 · ${prevChapter.title}` : "已经是第一章" }}</span>
              <span v-else>{{ nextChapter ? `下一章 · ${nextChapter.title}` : "已经是最后一章" }}</span>
            </div>
            <div v-if="curlShade && (rel === 0 || (activeDir < 0 && rel === -1))"
              class="novel-curl-shade from-right"
              :style="{ opacity: curlShade }"></div>
            <div v-if="layerDim(rel) > 0" class="novel-layer-dim" :style="{ opacity: layerDim(rel) }"></div>
          </div>
        </div>
      </div>
    </div>
    <div v-if="!settings.brightnessAuto && settings.brightnessShade" class="novel-shade" :style="{ opacity: settings.brightnessShade / 100 }"></div>
    <canvas v-if="curlActive" ref="curlCanvas" class="novel-curl-canvas" :style="{ width: stageW + 'px' }"></canvas>
    <div v-show="settings.showFooter" ref="footEl" class="novel-foot" :style="{ visibility: curlActive ? 'hidden' : 'visible' }"><span>{{ progressPct }}%</span>
      <span v-if="settings.mode === 'page'">{{ pageIndex + 1 }}/{{ pages.length }} 页</span><span v-else>{{ chapterIdx + 1 }}/{{ chapters.length }} 章</span></div>


    <!-- 长按选字浮动菜单（照 Legado 截图：第一行功能，第二行 菜单配置） -->
    <div v-if="selMenuPos && selText && !showSelConfig" class="novel-selmenu"
      :style="{ left: selMenuPos.left + 'px', top: selMenuPos.top + 'px' }" @touchstart.stop @click.stop>
      <div class="novel-selmenu-row">
        <button v-for="i in selVisibleItems" :key="i.key" @click="selAction(i.key)">{{ i.label }}</button>
        <span v-if="!selVisibleItems.length" class="novel-selmenu-empty">菜单项已全部隐藏</span>
      </div>
      <div class="novel-selmenu-row">
        <button @click="showSelConfig = true">菜单配置</button>
      </div>
    </div>
    <div v-if="showSelConfig" class="novel-mask" @click.self="showSelConfig = false">
      <div class="novel-sheet">
        <div class="novel-sheet-head"><strong>菜单配置</strong><button class="novel-sheet-x" @click="showSelConfig = false">✕</button></div>
        <p class="novel-set-desc">长按选字菜单显示哪些项（照 Legado 菜单配置）</p>
        <label v-for="i in SEL_ITEMS" :key="i.key" class="novel-set-row"><span>{{ i.label }}</span>
          <input type="checkbox" class="novel-switch" :checked="selVisibleItems.some(v => v.key === i.key)"
            @change="toggleSelItem(i.key, ($event.target as HTMLInputElement).checked)"></label>
      </div>
    </div>

    <Transition name="novel-fade">
      <div v-if="showBars" class="novel-bars" :class="{ dark: theme.night }" :style="{ opacity: settings.menuOpacity / 100 }">
        <div class="novel-topwrap">
          <div class="novel-bar top">
            <button aria-label="返回" @click="emit('back')"><Icon name="back" :size="20" :stroke-width="2" /></button>
            <strong class="novel-top-title">{{ mangaTitle }}</strong>
            <button aria-label="添加书签" @click="showMore = false; openAddBookmark()"><Icon name="bookmark" :size="19" :stroke-width="1.9" /></button>
            <button aria-label="本章搜索" @click="showMore = false; showSearch = true"><Icon name="search" :size="19" :stroke-width="1.9" /></button>
            <button aria-label="更多" @click="showMore = !showMore"><Icon name="moreVertical" :size="19" :stroke-width="2.4" /></button>
          </div>
          <div v-if="settings.showSubbar" class="novel-subbar"><span>{{ displayTitle }}</span><span class="novel-source-pill">{{ sourceName }}</span></div>
          <div v-if="showMore" class="novel-more">
            <button @click="showMore = false; showSwitch = true">换源</button>
            <button @click="showMore = false; load(true)">刷新本章</button>
            <button @click="showMore = false; cacheCurrent()">缓存本章（离线）</button>
            <button @click="showMore = false; toggleAuto()">{{ autoOn ? "停止自动阅读" : "自动阅读" }}</button>
            <button @click="showMore = false; showReplace = true">替换净化</button>
            <button @click="copyChapter">复制本章文字</button>
          </div>
        </div>
        <button class="novel-tts-fab" :class="{ on: ttsState === 'playing' }" aria-label="朗读" @click="showMore = false; openTtsPanel()">
          <Icon name="headphones" :size="21" :stroke-width="1.8" />
        </button>
        <div class="novel-bar bottom">
          <div class="novel-menu-stats">
            <div class="novel-menu-stat"><strong>{{ menuStats.duration }}</strong><span>阅读时长</span></div>
            <div class="novel-menu-stat wide"><strong>{{ menuStats.pct }}</strong><span>{{ menuStats.remain }}</span></div>
            <div class="novel-menu-stat"><strong>{{ menuStats.speed }}</strong><span>阅读速度</span></div>
            <div class="novel-menu-stat"><strong>{{ menuStats.notes }}</strong><span>笔记</span></div>
          </div>
          <div class="novel-progress-row">
            <button class="novel-chapter-btn" :disabled="!prevChapter" @click="prevChapter && goChapter(prevChapter)">上一章</button>
            <div class="miuix-menu">
              <input type="range" min="0" max="100" :value="progressPct" aria-label="本章进度"
                @input="seekPct(Number(($event.target as HTMLInputElement).value))">
            </div>
            <button class="novel-chapter-btn" :disabled="!nextChapter" @click="nextChapter && goChapter(nextChapter)">下一章</button>
          </div>
          <div class="novel-bottom-row">
            <button @click="showMore = false; showToc = true">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 6.2h13v2.1H3zM3 11h13v2.1H3zM3 15.8h13v2.1H3z"/><circle cx="19.5" cy="7.2" r="1.5"/><circle cx="19.5" cy="12" r="1.5"/><circle cx="19.5" cy="16.8" r="1.5"/></svg>
              目录</button>
            <button @click="showMore = false; showInterface = true"><span class="novel-aa">Aa</span>界面</button>
            <button :class="{ on: theme.night }" @click="showMore = false; toggleNight()"><Icon name="moon" :size="20" :stroke-width="1.8" />夜间</button>
            <button @click="showMore = false; showSettings = true"><Icon name="settings" :size="20" :stroke-width="1.7" />设置</button>
          </div>
        </div>
      </div>
    </Transition>


    <!-- 朗读专注页（照参考图量比例）：封面取色压深纯色底；专注=封面+章节名，文稿=正文高亮 -->
    <div v-if="showTtsPage" class="tts-page"
      :style="ttsCoverRgb ? { background: `rgb(${ttsCoverRgb})` } : undefined">
      <div class="tts-page-veil"></div>
      <div class="tts-page-inner">
        <div class="tts-page-top">
          <button class="tts-top-btn" aria-label="收起朗读页" @click="showTtsPage = false">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 9 7 7 7-7"/></svg>
          </button>
          <div class="tts-seg">
            <button :class="{ on: ttsPageMode === 'immersive' }" @click="ttsPageMode = 'immersive'">专注</button>
            <button :class="{ on: ttsPageMode === 'original' }" @click="ttsPageMode = 'original'">文稿</button>
          </div>
          <button class="tts-top-btn" aria-label="停止朗读并关闭" @click="closeTtsPageStop">
            <svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg>
          </button>
        </div>

        <template v-if="ttsPageMode === 'immersive'">
          <div class="tts-focus-mid">
            <div class="tts-cover">
              <div class="tts-cover-fallback">{{ mangaTitle }}</div>
              <CachedImage v-if="coverUrl" class="tts-cover-img" :src="coverUrl" :alt="mangaTitle" loading="eager" />
            </div>
            <div class="tts-chapter-title">{{ displayTitle }}</div>
          </div>
        </template>
        <div v-else ref="ttsOriginalEl" class="tts-original">
          <div class="tts-chapter-title original">{{ displayTitle }}</div>
          <p v-for="(para, i) in plainParas" v-show="para.trim()" :key="i"
            :class="{ current: i === (ttsPara >= 0 ? ttsPara : currentPara) }">{{ para }}</p>
        </div>

        <p v-if="ttsError" class="novel-tts-error tts-page-error">{{ ttsError }}</p>

        <div class="tts-five">
          <button :class="{ on: ttsPageMode === 'original' }" @click="ttsPageMode = 'original'">
            <svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 6c-1.5-1.3-3.6-2-6-2v14c2.4 0 4.5.7 6 2 1.5-1.3 3.6-2 6-2V4c-2.4 0-4.5.7-6 2z"/><path d="M12 6v14"/></svg>
            <span>原文</span></button>
          <button @click="openTtsSheet('read')">
            <span class="tts-rate-icon">{{ settings.ttsRate.toFixed(1) }}x</span>
            <span>语速</span></button>
          <button @click="showTtsMultiRole = true">
            <svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5"/><circle cx="17" cy="9.5" r="2.6"/><path d="M16.5 14.6c2.2.2 3.6 1.6 4 4.4"/></svg>
            <span>多角色</span></button>
          <button @click="openTtsSheet('engine')">
            <svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/></svg>
            <span>声音</span></button>
          <button @click="openTtsSheet('basic')">
            <svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.2 19 7v10l-7 3.8L5 17V7z"/><circle cx="12" cy="12" r="3.1"/></svg>
            <span>设置</span></button>
        </div>

        <div class="tts-progress">
          <button class="tts-skip" aria-label="快退10段" @click="ttsJump(-10)">
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 9a8 8 0 1 1-.6 5"/><path d="M4 4v5h5"/></svg>
          </button>
          <input type="range" min="0" :max="ttsTotalParas - 1" step="1" :value="ttsDisplayPara" aria-label="朗读进度（段）"
            :style="{ '--fill': (ttsTotalParas > 1 ? (ttsDisplayPara / (ttsTotalParas - 1)) * 100 : 0) + '%' }"
            @input="onTtsSeekInput(Number(($event.target as HTMLInputElement).value))"
            @change="onTtsSeekCommit(Number(($event.target as HTMLInputElement).value))">
          <button class="tts-skip" aria-label="快进10段" @click="ttsJump(10)">
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19.5 9a8 8 0 1 0 .6 5"/><path d="M20 4v5h-5"/></svg>
          </button>
          <span class="tts-para-now">{{ ttsDisplayPara + 1 }}</span>
          <span class="tts-para-total">{{ ttsTotalParas }}</span>
        </div>

        <div class="tts-controls">
          <button class="tts-ctrl side" aria-label="目录" @click="showToc = true">
            <svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M8.5 6h12M8.5 12h12M8.5 18h12"/><circle cx="4.3" cy="6" r="1.15" fill="currentColor" stroke="none"/><circle cx="4.3" cy="12" r="1.15" fill="currentColor" stroke="none"/><circle cx="4.3" cy="18" r="1.15" fill="currentColor" stroke="none"/></svg>
          </button>
          <button class="tts-ctrl" aria-label="上一段" @click="ttsJump(-1)">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M5.5 5h2.4v14H5.5zM20 5.3v13.4L9.6 12z"/></svg>
          </button>
          <button class="tts-ctrl main" :aria-label="ttsState === 'playing' ? '暂停' : '播放'"
            @click="ttsState === 'playing' ? pauseTts() : startTts()">
            <svg v-if="ttsState === 'playing'" width="30" height="30" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5h3.6v15H7zM13.4 4.5H17v15h-3.6z"/></svg>
            <svg v-else width="30" height="30" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8.5 4.8v14.4L20 12z"/></svg>
          </button>
          <button class="tts-ctrl" aria-label="下一段" @click="ttsJump(1)">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16.1 5h2.4v14h-2.4zM4 5.3v13.4L14.4 12z"/></svg>
          </button>
          <button class="tts-ctrl side" :class="{ on: !!ttsTimerLabel }" aria-label="定时停止" @click="showTtsTimer = true">
            <svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16z"/><path d="M12 8v4.2l2.8 2.8"/><path d="M6 2.8 3.8 5M18 2.8l2.2 2.2"/></svg>
            <span v-if="ttsTimerLabel" class="tts-timer-sub">{{ ttsTimerLabel }}</span>
          </button>
        </div>
      </div>
    </div>

    <!-- 多角色：用户已删发音人/多角色，此入口只如实说明当前单声音，不放假开关 -->
    <div v-if="showTtsMultiRole" class="novel-mask" @click.self="showTtsMultiRole = false">
      <div class="novel-sheet">
        <div class="novel-sheet-head"><strong>多角色</strong></div>
        <p class="novel-hint">当前朗读用{{ currentHttpRule ? `在线引擎「${currentHttpRule.name}」` : '系统默认声音' }}，是单声音朗读，没有多角色分工，也不挑发音人。想换声音去「声音」里换引擎。</p>
        <button class="novel-btn primary" @click="showTtsMultiRole = false; openTtsSheet('engine')">去换声音</button>
      </div>
    </div>

    <!-- 定时停止（照 MD3：按分钟/按章节互斥） -->
    <div v-if="showTtsTimer" class="novel-mask" @click.self="showTtsTimer = false">
      <div class="novel-sheet">
        <div class="novel-sheet-head"><strong>定时停止</strong></div>
        <div class="novel-seg">
          <button :class="{ on: settings.ttsTimerMode === 'minute' }" @click="setTtsTimer({ ttsTimerMode: 'minute' })">按分钟</button>
          <button :class="{ on: settings.ttsTimerMode === 'chapter' }" @click="setTtsTimer({ ttsTimerMode: 'chapter' })">按章节</button>
        </div>
        <div v-if="settings.ttsTimerMode === 'minute'" class="tts-preset-grid">
          <button v-for="m in [0, 10, 15, 20, 25, 30, 45, 60, 90, 120, 180]" :key="m"
            :class="{ on: settings.ttsTimerMinutes === m }" @click="setTtsTimer({ ttsTimerMinutes: m })">{{ m === 0 ? '关闭' : m + '分钟' }}</button>
        </div>
        <template v-else>
          <div class="tts-preset-grid">
            <button v-for="c in [0, 1, 2, 3, 5, 8, 10, 15, 20]" :key="c"
              :class="{ on: settings.ttsTimerChapters === c }" @click="setTtsTimer({ ttsTimerChapters: c })">{{ c === 0 ? '关闭' : c + '章' }}</button>
          </div>
        </template>
        <label v-if="settings.ttsTimerMode === 'minute'" class="novel-set-row"><span>到点读完本章再停</span>
          <input type="checkbox" class="novel-switch" :checked="settings.ttsTimerFinishChapter"
            @change="setTtsTimer({ ttsTimerFinishChapter: ($event.target as HTMLInputElement).checked })"></label>
        <p class="novel-hint">定时从开始朗读时起算；暂停期间也走表。关掉朗读页不影响定时。</p>
      </div>
    </div>


    <NovelTocPage v-if="showToc" :source-id="sourceId" :manga-id="mangaId"
      :manga-title="mangaTitle" :source-name="sourceName" :chapters="chapters"
      :current-chapter-id="chapter.id"
      @close="showToc = false" @select="goChapter" @jump-bookmark="jumpBookmark" />

    <div v-if="showAddBookmark" class="novel-mask" @click.self="showAddBookmark = false">
      <div class="novel-sheet">
        <div class="novel-sheet-head"><strong>添加书签</strong></div>
        <p class="novel-bm-preview">{{ plainParas[currentPara]?.slice(0, 80) }}</p>
        <input v-model="bookmarkNote" class="novel-bm-input" placeholder="备注（可不填）" aria-label="书签备注">
        <div class="novel-bm-actions">
          <button @click="showAddBookmark = false">取消</button>
          <button class="primary" @click="confirmAddBookmark">保存书签</button>
        </div>
      </div>
    </div>

    <div v-if="showInterface" class="novel-mask novel-mask-clear" @click.self="showInterface = false">
      <div class="novel-sheet novel-interface-sheet" :class="{ dark: theme.night }">
        <NovelReaderSettings @close="showInterface = false" />
      </div>
    </div>
    <div v-if="showSettings" class="novel-mask" @click.self="showSettings = false">
      <div class="novel-sheet novel-settings-sheet">
        <div class="novel-sheet-head"><strong>阅读设置</strong></div>
        <section class="novel-set-card">
          <h4 class="novel-set-group">显示</h4>
          <div class="novel-set-row"><span>屏幕方向</span><div class="novel-seg">
            <button :class="{ on: settings.orientation === 'auto' }" @click="setOrientation('auto')">跟随系统</button>
            <button :class="{ on: settings.orientation === 'portrait' }" @click="setOrientation('portrait')">竖屏</button>
            <button :class="{ on: settings.orientation === 'landscape' }" @click="setOrientation('landscape')">横屏</button>
          </div></div>
          <label class="novel-set-row"><span>隐藏状态栏</span><input type="checkbox" class="novel-switch" :checked="settings.hideStatusBar" @change="toggleImmersiveSwitch('hideStatusBar', ($event.target as HTMLInputElement).checked)"></label>
          <label class="novel-set-row"><span>隐藏导航栏</span><input type="checkbox" class="novel-switch" :checked="settings.hideNavBar" @change="toggleImmersiveSwitch('hideNavBar', ($event.target as HTMLInputElement).checked)"></label>
          <label class="novel-set-row"><span>显示页眉</span><input type="checkbox" class="novel-switch" :checked="settings.showHeader" @change="updateNovelSettings({ showHeader: ($event.target as HTMLInputElement).checked })"></label>
          <label class="novel-set-row"><span>显示页脚</span><input type="checkbox" class="novel-switch" :checked="settings.showFooter" @change="updateNovelSettings({ showFooter: ($event.target as HTMLInputElement).checked })"></label>
          <label class="novel-set-row"><span>顶部章节/书源栏</span><input type="checkbox" class="novel-switch" :checked="settings.showSubbar" @change="updateNovelSettings({ showSubbar: ($event.target as HTMLInputElement).checked })"></label>
          <label class="novel-slider-row"><span>菜单不透明度 <b>{{ settings.menuOpacity }}%</b></span><input type="range" min="60" max="100" step="5" :value="settings.menuOpacity" :style="{ '--fill': ((settings.menuOpacity - 60) / 40 * 100) + '%' }" aria-label="菜单不透明度" @input="updateNovelSettings({ menuOpacity: Number(($event.target as HTMLInputElement).value) })"></label>
        </section>
        <section class="novel-set-card">
          <h4 class="novel-set-group">翻页</h4>
          <label class="novel-set-row"><span>点击两侧翻页</span><input type="checkbox" class="novel-switch" :checked="settings.clickTurn" @change="updateNovelSettings({ clickTurn: ($event.target as HTMLInputElement).checked })"></label>
          <label class="novel-set-row"><span>音量键翻页</span><input type="checkbox" class="novel-switch" :checked="settings.volumeKeys" @change="updateNovelSettings({ volumeKeys: ($event.target as HTMLInputElement).checked })"></label>
          <label class="novel-slider-row"><span>滑动翻页阈值 <b>{{ settings.swipeThreshold }}px</b></span><input type="range" min="10" max="80" step="1" :value="settings.swipeThreshold" :style="{ '--fill': ((settings.swipeThreshold - 10) / 70 * 100) + '%' }" aria-label="滑动翻页阈值" @input="updateNovelSettings({ swipeThreshold: Number(($event.target as HTMLInputElement).value) })"></label>
        </section>
        <section class="novel-set-card">
          <h4 class="novel-set-group">阅读</h4>
          <label class="novel-set-row"><span>文字两端对齐</span><input type="checkbox" class="novel-switch" :checked="settings.justify" @change="updateNovelSettings({ justify: ($event.target as HTMLInputElement).checked })"></label>
          <label class="novel-set-row"><span>长按选择文本</span><input type="checkbox" class="novel-switch" :checked="settings.longPressSelect" @change="updateNovelSettings({ longPressSelect: ($event.target as HTMLInputElement).checked })"></label>
          <label class="novel-set-row"><span>保持常亮</span><input type="checkbox" class="novel-switch" :checked="settings.keepAwake" @change="updateNovelSettings({ keepAwake: ($event.target as HTMLInputElement).checked })"></label>
          <label class="novel-slider-row"><span>自动阅读速度 <b>{{ settings.autoSpeed }}</b></span><input type="range" min="10" max="120" step="5" :value="settings.autoSpeed" :style="{ '--fill': ((settings.autoSpeed - 10) / 110 * 100) + '%' }" aria-label="自动阅读速度" @input="updateNovelSettings({ autoSpeed: Number(($event.target as HTMLInputElement).value) })"></label>
          <label class="novel-set-row"><span>自动缓存下一章</span><input type="checkbox" class="novel-switch" :checked="settings.autoCacheNext" @change="updateNovelSettings({ autoCacheNext: ($event.target as HTMLInputElement).checked })"></label>
        </section>
      </div>
    </div>
    <!-- 朗读设置弹层：照 Legado 参考三页签浮卡，尺寸小一档 -->
    <div v-if="showTts" class="novel-mask tts-mask" @click.self="showTts = false">
      <div class="tts-sheet">
        <div class="tts-tabs">
          <button :class="{ on: ttsTab === 'basic' }" @click="ttsTab = 'basic'">基础</button>
          <button :class="{ on: ttsTab === 'read' }" @click="ttsTab = 'read'">朗读</button>
          <button :class="{ on: ttsTab === 'engine' }" @click="ttsTab = 'engine'">引擎</button>
        </div>
        <div class="tts-sheet-body">
          <p v-if="!ttsNative" class="novel-hint">当前是浏览器环境，用系统语音合成回退；安卓 App 内可选择语音引擎。</p>
          <p v-if="ttsError" class="novel-tts-error">{{ ttsError }}</p>

          <section v-if="ttsTab === 'basic'" class="tts-card">
            <h4 class="tts-card-title">基础</h4>
            <label class="novel-set-row"><span>忽略音频焦点<small class="novel-set-desc">允许与其他应用同时播放音频</small></span><input type="checkbox" class="novel-switch" :checked="settings.ttsIgnoreAudioFocus" @change="onTtsSetting('ttsIgnoreAudioFocus', ($event.target as HTMLInputElement).checked)"></label>
            <label class="novel-set-row"><span>来电期间暂停朗读<small class="novel-set-desc">在通话期间暂停朗读，需要读取手机状态权限{{ ttsNative && settings.ttsPauseOnCall && !ttsPhonePerm ? '（还没授权，不会生效）' : '' }}</small></span><input type="checkbox" class="novel-switch" :checked="settings.ttsPauseOnCall" @change="onTtsSetting('ttsPauseOnCall', ($event.target as HTMLInputElement).checked)"></label>
            <label class="novel-set-row"><span>朗读服务唤醒锁<small class="novel-set-desc">开启朗读的时候启用唤醒锁，有些手机开启唤醒锁会被杀后台</small></span><input type="checkbox" class="novel-switch" :checked="settings.ttsWakeLock" @change="onTtsSetting('ttsWakeLock', ($event.target as HTMLInputElement).checked)"></label>
            <label class="novel-set-row"><span>启用朗读悬浮窗<small class="novel-set-desc">切到其他应用也能暂停/上下段{{ ttsNative && settings.ttsFloating && !ttsOverlayPerm ? '（还没授权）' : '' }}</small></span><input type="checkbox" class="novel-switch" :checked="settings.ttsFloating" @change="onTtsSetting('ttsFloating', ($event.target as HTMLInputElement).checked)"></label>
            <button v-if="ttsNative && settings.ttsFloating && !ttsOverlayPerm" class="novel-btn" @click="openOverlaySettings">去授权悬浮窗</button>
            <label class="novel-set-row"><span>媒体按钮·上一首|下一首<small class="novel-set-desc">上一段|下一段，双击下一首=下一章</small></span><input type="checkbox" class="novel-switch" :checked="settings.ttsMediaButtons" @change="onTtsSetting('ttsMediaButtons', ($event.target as HTMLInputElement).checked)"></label>
            <button class="novel-set-row novel-set-link" @click="openSystemTtsSettings"><span>系统TTS设置<small class="novel-set-desc">打开系统TTS设置界面</small></span><span aria-hidden="true">›</span></button>
          </section>

          <section v-else-if="ttsTab === 'read'" class="tts-card">
            <h4 class="tts-card-title">朗读</h4>
            <label class="novel-slider-row"><span>语速 <b>{{ settings.ttsRate.toFixed(1) }}</b></span><input type="range" min="0.5" max="2" step="0.1" :value="settings.ttsRate" :style="{ '--fill': ((settings.ttsRate - 0.5) / 1.5 * 100) + '%' }" aria-label="朗读语速" @input="updateNovelSettings({ ttsRate: Number(($event.target as HTMLInputElement).value), ttsFollowSys: false })"></label>
            <label class="novel-slider-row"><span>音调 <b>{{ settings.ttsPitch.toFixed(1) }}</b></span><input type="range" min="0.5" max="2" step="0.1" :value="settings.ttsPitch" :style="{ '--fill': ((settings.ttsPitch - 0.5) / 1.5 * 100) + '%' }" aria-label="朗读音调" @input="updateNovelSettings({ ttsPitch: Number(($event.target as HTMLInputElement).value), ttsFollowSys: false })"></label>
            <label class="novel-set-row"><span>跟随系统语速<small class="novel-set-desc">用系统 TTS 设置的语速，和阅读默认一致；关掉后用上面的语速/音调</small></span><input type="checkbox" class="novel-switch" :checked="settings.ttsFollowSys" @change="updateNovelSettings({ ttsFollowSys: ($event.target as HTMLInputElement).checked })"></label>
            <label class="novel-set-row"><span>流式播放音频<small class="novel-set-desc">边下边播，网络不好时播放会断断续续，仅在线引擎有效</small></span><input type="checkbox" class="novel-switch" :checked="settings.ttsStream" @change="updateNovelSettings({ ttsStream: ($event.target as HTMLInputElement).checked })"></label>
            <label class="novel-set-row"><span>按页朗读<small class="novel-set-desc">及时翻页，翻页时会停顿一下</small></span><input type="checkbox" class="novel-switch" :checked="settings.ttsByPage" @change="onTtsSetting('ttsByPage', ($event.target as HTMLInputElement).checked)"></label>
            <label class="novel-set-row"><span>读完自动下一章</span><input type="checkbox" class="novel-switch" :checked="settings.ttsAutoNext" @change="updateNovelSettings({ ttsAutoNext: ($event.target as HTMLInputElement).checked })"></label>
            <div class="novel-tts-controls">
              <button class="novel-btn" @click="ttsJump(-1)">上一段</button>
              <button v-if="ttsState !== 'playing'" class="novel-btn primary" @click="startTts()">{{ ttsState === 'paused' ? '继续朗读' : '开始朗读' }}</button>
              <button v-else class="novel-btn primary" @click="pauseTts">暂停</button>
              <button class="novel-btn" @click="ttsJump(1)">下一段</button>
              <button v-if="ttsState !== 'idle'" class="novel-btn" @click="stopTts">停止</button>
            </div>
            <p class="novel-hint">系统引擎暂停会停在当前段，继续时从这一段重读（安卓语音引擎没有真暂停）；在线引擎可真暂停续播。</p>
          </section>


          <section v-else class="tts-card">
            <h4 class="tts-card-title">朗读引擎</h4>
            <p v-if="ttsLoading" class="novel-hint">正在读取语音引擎…</p>
            <div v-if="ttsNative" class="tts-engine-list">
              <button class="tts-engine-item" :class="{ on: !settings.ttsEngine }" @click="pickTtsEngine('')">
                <span class="tts-engine-main">系统默认<small>系统默认</small></span>
                <span v-if="!settings.ttsEngine" class="tts-engine-cur">当前</span>
              </button>
              <button v-for="e in ttsEngines" :key="e.name" class="tts-engine-item"
                :class="{ on: settings.ttsEngine === e.name }" @click="pickTtsEngine(e.name)">
                <span class="tts-engine-main">{{ e.label || e.name }}<small>系统 TTS</small></span>
                <span v-if="settings.ttsEngine === e.name" class="tts-engine-cur">当前</span>
              </button>
              <div v-for="r in httpTtsRules" :key="r.id" class="tts-engine-row">
                <button class="tts-engine-item" :class="{ on: settings.ttsEngine === HTTP_ENGINE_PREFIX + r.id }"
                  @click="pickTtsEngine(HTTP_ENGINE_PREFIX + r.id)">
                  <span class="tts-engine-main">{{ r.name }}<small>在线引擎</small></span>
                  <span v-if="settings.ttsEngine === HTTP_ENGINE_PREFIX + r.id" class="tts-engine-cur">当前</span>
                </button>
                <button class="novel-tts-del" aria-label="删除在线引擎" @click="deleteHttpTts(r.id)">删除</button>
              </div>
            </div>
            <template v-if="ttsNative">
              <textarea v-model="ttsImportText" class="novel-input novel-tts-import" rows="3"
                placeholder="导入在线朗读引擎：粘贴阅读里导出的 HttpTTS JSON，或 legado://import/httpTTS 链接"
                aria-label="导入在线朗读引擎"></textarea>
              <button class="novel-btn" :disabled="ttsImporting" @click="importHttpTts">{{ ttsImporting ? '导入中…' : '导入在线引擎' }}</button>
              <p class="novel-hint">在阅读里：朗读设置→朗读引擎→长按那条引擎→导出/分享，复制 JSON 粘到上面导入。声音和阅读里一样。在线引擎会把朗读文字发到规则的服务器，只导入自己信任的规则。</p>
            </template>
          </section>
        </div>
      </div>
    </div>
    <div v-if="showSearch" class="novel-mask" @click.self="showSearch = false">
      <div class="novel-sheet">
        <div class="novel-sheet-head"><strong>本章搜索</strong></div>
        <input v-model="searchKw" class="novel-input" placeholder="输入关键词" aria-label="本章搜索">
        <p v-if="searchKw" class="novel-hint">命中 {{ searchHits.length }} 段，点一条跳过去</p>
        <div class="novel-hit-list">
          <button v-for="i in searchHits.slice(0, 30)" :key="i" @click="jumpHit(i)">{{ plainParas[i].slice(0, 60) }}…</button>
        </div>
      </div>
    </div>
    <ReplaceRulesPage v-if="showReplace" :book-name="mangaTitle" :source-name="sourceName" @close="showReplace = false" />
    <SourceSwitchSheet v-if="showSwitch" :current-source-id="props.sourceId" :manga-id="props.mangaId"
      :title="props.mangaTitle" :hint="{ title: props.chapter.title, index: chapterIdx, total: props.chapters.length, pageIndex: currentPara }"
      @close="showSwitch = false" @switched="o => { showSwitch = false; emit('switchSource', o); }" />
    <div v-if="toast" class="app-toast">{{ toast }}</div>
  </div>
</template>

<style scoped>
.novel-reader{position:fixed;inset:0;z-index:40}
.novel-bgimg{position:absolute;inset:0;background-size:cover;background-position:center;pointer-events:none}
.novel-bgmask{position:absolute;inset:0;pointer-events:none}
.novel-scroll{position:relative;height:100%;overflow-y:auto;-webkit-overflow-scrolling:touch}
.novel-foot span{opacity:.55}
.novel-head{position:sticky;top:0;z-index:1;display:flex;justify-content:space-between;gap:16px;padding:calc(8px + var(--safe-top,0px)) var(--novel-margin,18px) 6px;font-size:12px;opacity:.55;background:var(--novel-page-bg,var(--novel-bg))}
.novel-head span:first-child{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.novel-body{max-width:720px;margin:0 auto;padding:14px var(--novel-margin,18px) 64px}
.novel-body.paged{padding-top:10px}
.novel-line{white-space:nowrap;overflow:hidden}
.novel-ch-title{font-size:1.3em;line-height:1.4;margin:0 0 1.1em;font-weight:700;text-align:center}
.novel-curl-canvas{position:absolute;top:0;bottom:0;left:50%;transform:translateX(-50%);height:100%;z-index:1;pointer-events:none}
.novel-para{margin:0;text-align:justify;word-break:break-word}
.novel-state{text-align:center;padding:40px 0;opacity:.75}
.novel-end{display:flex;gap:12px;justify-content:center;padding:28px 0 10px}
.novel-btn{border:1px solid color-mix(in srgb,currentColor 30%,transparent);background:transparent;color:inherit;border-radius:999px;padding:11px 22px;font-size:15px;min-height:46px}
.novel-btn.primary{font-weight:700;background:var(--primary);border-color:var(--primary);color:var(--on-primary,#fff);box-shadow:var(--primary-shadow,none)}
.novel-shade{position:absolute;inset:0;background:#000;pointer-events:none;z-index:2}
.novel-foot{position:absolute;left:0;right:0;bottom:0;padding:8px var(--novel-margin,18px) calc(8px + var(--safe-bottom,0px));background:var(--novel-bg);display:flex;justify-content:space-between;gap:12px;font-size:11px;pointer-events:none;white-space:nowrap;overflow:hidden}
.novel-bars{position:absolute;inset:0;pointer-events:none;z-index:3;--menu-bg:#f2eeed;--menu-fg:#1c1a1a;--menu-track:#f9e0e3;--menu-pill:#f9e0e3;--menu-accent:#e23b32}
.novel-bars.dark{--menu-bg:#241e20;--menu-fg:#f0e9e8;--menu-track:#3d2c2f;--menu-pill:#3d2c2f;--menu-accent:#ff6a61}
.novel-topwrap{position:absolute;top:0;padding-top:var(--safe-top,0px);left:0;right:0;pointer-events:auto;background:var(--menu-bg);color:var(--menu-fg)}
.novel-bar{pointer-events:auto;display:flex;align-items:center;padding:0 6px}
.novel-bar.top{height:48px;gap:0}
.novel-bar button{border:0;background:transparent;color:inherit;display:flex;align-items:center;justify-content:center;padding:5px 3px;flex:none;border-radius:9px;min-width:34px;min-height:36px}
.novel-bar button:disabled{opacity:.38}
.novel-top-title{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:15.5px;font-weight:500;padding:0 3px 0 7px}
.novel-subbar{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:0 13px 11px;font-size:13px}
.novel-subbar>span:first-child{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.novel-source-pill{flex:none;padding:7px 13px;border-radius:11px;background:var(--menu-pill);font-size:13px;max-width:48%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.novel-more{position:absolute;right:7px;top:calc(44px + var(--safe-top,0px));display:flex;flex-direction:column;background:var(--menu-bg);color:var(--menu-fg);border:1px solid rgba(120,80,80,.14);border-radius:13px;box-shadow:0 10px 26px rgba(0,0,0,.2);padding:4px;z-index:4;min-width:138px}
.novel-more button{text-align:left;justify-content:flex-start;padding:8px 11px;border-radius:8px;font-size:13px;min-width:0;min-height:36px}
.novel-bar.bottom{position:absolute;left:0;right:0;bottom:0;flex-direction:column;align-items:stretch;gap:7px;padding:13px 13px calc(8px + var(--safe-bottom,0px));background:var(--menu-bg);color:var(--menu-fg);border-radius:18px 18px 0 0}
.miuix-menu{position:relative;flex:1;display:flex;align-items:center;min-width:0}
.miuix-menu input[type=range]{-webkit-appearance:none;appearance:none;flex:1;width:100%;height:28px;margin:0;background:transparent;cursor:pointer}
.miuix-menu input[type=range]::-webkit-slider-runnable-track{height:28px;border-radius:14px;background:var(--menu-track);box-shadow:0 1px 4px rgba(120,60,60,.1)}
.miuix-menu input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:24px;height:24px;margin-top:2px;border-radius:50%;background:#fff;border:0;box-shadow:0 2px 6px rgba(90,40,40,.24);position:relative;z-index:2}
.miuix-menu input[type=range]::-moz-range-track{height:28px;border-radius:14px;background:var(--menu-track)}
.miuix-menu input[type=range]::-moz-range-thumb{width:23px;height:23px;border-radius:50%;background:#fff;border:0;box-shadow:0 2px 7px rgba(90,40,40,.24)}
.miuix-menu-sign{position:absolute;top:50%;transform:translateY(-52%);color:var(--menu-accent);font-size:14px;pointer-events:none;z-index:1}
.miuix-menu-sign.left{left:10px}
.miuix-menu-sign.right{right:10px}
.novel-progress-row{display:flex;align-items:center;gap:9px}
.novel-chapter-btn{flex:none;font-size:13.5px;padding:6px 2px;min-width:0}
.novel-menu-stats{display:flex;align-items:flex-start;gap:6px;padding:2px 4px 4px}
.novel-menu-stat{flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;gap:2px;text-align:center}
.novel-menu-stat.wide{flex:1.7}
.novel-menu-stat strong{font-size:15px;font-weight:600;line-height:1.25;white-space:nowrap;font-variant-numeric:tabular-nums}
.novel-menu-stat span{font-size:11px;opacity:.62;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.novel-bottom-row{display:grid;grid-template-columns:repeat(4,1fr);margin-top:2px}
.novel-bottom-row button{flex-direction:column;gap:3px;padding:4px 0 2px;font-size:12px;min-height:44px;min-width:0}
.novel-bottom-row button.on{color:var(--menu-accent)}
.novel-tts-fab{position:absolute;right:16px;bottom:calc(166px + var(--safe-bottom,0px));width:48px;height:48px;border-radius:50%;border:1px solid rgba(120,80,80,.16);background:var(--menu-bg);color:var(--menu-fg);display:flex;align-items:center;justify-content:center;pointer-events:auto;box-shadow:0 6px 18px rgba(60,35,35,.18);z-index:4}
.novel-tts-fab.on{color:var(--menu-accent)}
.novel-tts-fab:active{transform:scale(.94)}
.novel-aa{font-family:Georgia,"Times New Roman",serif;font-size:20px;line-height:21px;font-weight:500}
.novel-scroll.paged{overflow:hidden;display:flex;flex-direction:column;touch-action:pan-y}
.novel-scroll.paged .novel-head{flex:none;position:static}
.novel-body.paged{flex:1;position:relative;width:100%;box-sizing:border-box;padding:10px 0 44px}
.novel-stage{position:absolute;inset:10px 0 44px;overflow:hidden}
.novel-layer{position:absolute;inset:0;padding:0 var(--novel-margin,18px);background:var(--novel-page-bg,var(--novel-bg));overflow:hidden;backface-visibility:hidden}
.novel-body.dragging .novel-layer{pointer-events:none;will-change:transform,opacity}
.novel-layer-dim{position:absolute;inset:0;background:#000;pointer-events:none}
.novel-boundary{height:100%;display:flex;align-items:center;justify-content:flex-end;text-align:center;opacity:.55;font-size:15px;padding:0 24px}
.novel-curl-shade{position:absolute;top:0;bottom:0;width:72px;pointer-events:none}
.novel-curl-shade.from-right{right:0;background:linear-gradient(to left,rgba(0,0,0,.85),transparent)}
.novel-bm-preview{font-size:13.5px;color:var(--muted,#888);line-height:1.6;margin:10px 0}
.novel-bm-input{width:100%;box-sizing:border-box;border:0;border-radius:16px;padding:13px 15px;background:color-mix(in srgb,var(--text) 7%,transparent);color:inherit;font-size:15px;min-height:48px}
.novel-bm-actions{display:flex;gap:10px;margin-top:14px}
.novel-bm-actions button{flex:1;padding:13px;border-radius:999px;border:0;background:color-mix(in srgb,var(--text) 8%,transparent);color:inherit;font-size:15px;min-height:48px}
.novel-bm-actions button.primary{background:var(--primary);color:var(--on-primary,#fff);font-weight:700}
/* z-index 必须高于朗读沉浸页(50)/目录(60)：定时/引擎弹层从沉浸页打开，
   曾因 z-index:7 被沉浸页盖住，看起来点了没反应（假按钮） */
.novel-mask{position:absolute;inset:0;background:rgba(0,0,0,.28);display:flex;align-items:flex-end;z-index:70;animation:novel-mask-in .18s ease}
@keyframes novel-mask-in{from{opacity:0}}
.novel-sheet{height:fit-content;background:color-mix(in srgb,var(--surface,#fff) 90%,transparent);backdrop-filter:blur(24px) saturate(1.5);-webkit-backdrop-filter:blur(24px) saturate(1.5);color:var(--text,#1c1c1e);width:100%;max-height:68dvh;overflow-y:auto;overscroll-behavior:contain;border-radius:22px 22px 0 0;padding:6px 14px calc(12px + var(--safe-bottom,0px));display:flex;flex-direction:column;gap:8px;box-sizing:border-box;box-shadow:0 -12px 40px rgba(0,0,0,.18);animation:novel-sheet-in .22s ease}
@keyframes novel-sheet-in{from{transform:translateY(28px);opacity:.4}}
.novel-sheet-head{display:flex;align-items:center;justify-content:center;position:relative;padding:10px 0 0}
.novel-sheet-head::before{content:"";position:absolute;top:2px;left:50%;transform:translateX(-50%);width:40px;height:5px;border-radius:999px;background:color-mix(in srgb,var(--text) 22%,transparent)}
.novel-sheet-head strong{font-size:14.5px;font-weight:700}
.novel-mask-clear{background:transparent}
.novel-interface-sheet{max-height:60dvh;background:#f2eeed;backdrop-filter:none;-webkit-backdrop-filter:none;border-radius:18px 18px 0 0;padding:13px 10px calc(11px + var(--safe-bottom,0px));box-shadow:0 -8px 32px rgba(90,50,50,.16)}
.novel-interface-sheet.dark{background:#241e20}
.novel-input{flex:1;min-width:0;border:0;border-radius:16px;padding:13px 15px;font-size:15px;background:color-mix(in srgb,var(--text) 7%,transparent);color:inherit;min-height:48px;box-sizing:border-box}
.novel-hint{font-size:13px;opacity:.65;margin:0}
.novel-hit-list{display:flex;flex-direction:column;overflow-y:auto}
.novel-hit-list button{text-align:left;border:0;background:transparent;color:inherit;padding:11px 4px;font-size:14px;border-bottom:1px solid rgba(128,128,128,.15)}
.novel-fade-enter-active,.novel-fade-leave-active{transition:opacity .18s}
.novel-fade-enter-from,.novel-fade-leave-to{opacity:0}
.novel-settings-sheet{max-height:84dvh}
.novel-set-card{background:color-mix(in srgb,var(--primary) 6%,var(--surface-2,#eef1f6));border:1px solid color-mix(in srgb,var(--primary) 8%,transparent);border-radius:16px;padding:8px 12px 4px;display:flex;flex-direction:column}
.novel-set-group{margin:2px 0 0;font-size:12px;font-weight:700;color:var(--muted,#8a93a5);letter-spacing:.04em}
.novel-para.tts-current,.novel-line.tts-current{background:color-mix(in srgb,var(--primary,#e5484d) 16%,transparent);border-radius:6px}
.novel-tts-error{color:#d81e3c;font-size:14px;line-height:1.5;margin:0}
.novel-set-desc{display:block;font-size:11.5px;font-weight:400;opacity:.55;margin-top:2px;line-height:1.4}
.novel-set-link{width:100%;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.novel-tts-del{flex:none;color:#d81e3c !important;font-size:13px !important}
.novel-tts-import{flex:none;width:100%;box-sizing:border-box;resize:vertical;font-size:13px}
.novel-tts-controls{display:flex;gap:8px;flex-wrap:wrap;justify-content:center;padding:6px 0 2px}
.novel-set-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:7px 0;font-size:13.5px;min-height:40px;box-sizing:border-box}
.novel-set-card .novel-set-row+.novel-set-row,.novel-set-card .novel-set-row+.novel-slider-row,.novel-set-card .novel-slider-row+.novel-set-row,.novel-set-card .novel-slider-row+.novel-slider-row{border-top:1px solid color-mix(in srgb,var(--text) 8%,transparent)}
.novel-slider-row{display:flex;flex-direction:column;padding:6px 0 2px;font-size:13.5px}
.novel-slider-row span{display:flex;justify-content:space-between;align-items:baseline}
.novel-slider-row b{color:var(--primary);font-weight:700;font-variant-numeric:tabular-nums}
.novel-slider-row input[type=range]{-webkit-appearance:none;appearance:none;width:100%;height:34px;margin:0;background:transparent;cursor:pointer}
.novel-slider-row input[type=range]::-webkit-slider-runnable-track{height:6px;border-radius:999px;background:linear-gradient(to right,var(--primary) var(--fill,50%),color-mix(in srgb,var(--text) 14%,transparent) var(--fill,50%))}
.novel-slider-row input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:24px;height:24px;margin-top:-9px;border-radius:50%;background:#fff;border:1px solid color-mix(in srgb,var(--text) 10%,transparent);box-shadow:0 2px 8px rgba(0,0,0,.18)}
.novel-slider-row input[type=range]::-moz-range-track{height:6px;border-radius:999px;background:color-mix(in srgb,var(--text) 14%,transparent)}
.novel-slider-row input[type=range]::-moz-range-progress{height:6px;border-radius:999px;background:var(--primary)}
.novel-slider-row input[type=range]::-moz-range-thumb{width:23px;height:23px;border-radius:50%;background:#fff;border:1px solid color-mix(in srgb,var(--text) 10%,transparent);box-shadow:0 2px 8px rgba(0,0,0,.18)}
.novel-switch{appearance:none;-webkit-appearance:none;width:40px;height:24px;border-radius:999px;background:color-mix(in srgb,var(--text) 18%,transparent);position:relative;flex:none;cursor:pointer;transition:background .18s;margin:0}
.novel-switch::after{content:"";position:absolute;top:2.5px;left:3px;width:19px;height:19px;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.25);transition:left .18s}
.novel-switch:checked{background:var(--primary)}
.novel-switch:checked::after{left:18px}
.novel-seg{display:flex;gap:2px;flex:1;max-width:62%;padding:3px;border-radius:999px;background:color-mix(in srgb,var(--text) 7%,transparent)}
.novel-seg button{flex:1;border:0;background:transparent;color:var(--text-2,inherit);border-radius:999px;padding:8px 6px;font-size:13px;white-space:nowrap;min-height:36px}
.novel-seg button.on{background:var(--primary);color:var(--on-primary,#fff);font-weight:700;box-shadow:var(--primary-shadow,none)}


/* 朗读设置四页签浮卡（照 Legado 参考，小一档） */
.tts-mask{align-items:center;justify-content:center;padding:14px;box-sizing:border-box}
.tts-sheet{width:100%;max-width:400px;max-height:82dvh;height:fit-content;display:flex;flex-direction:column;background:#fff;color:#1c1a1a;border-radius:18px;padding:10px;box-sizing:border-box;box-shadow:0 18px 48px rgba(0,0,0,.28);animation:novel-sheet-in .22s ease}
.tts-tabs{display:flex;gap:2px;background:#f0eff1;border-radius:12px;padding:3px;flex:none}
.tts-tabs button{flex:1;border:0;background:transparent;color:inherit;font-size:13.5px;padding:8px 0;border-radius:10px;min-height:36px}
.tts-tabs button.on{background:#fff;font-weight:600;box-shadow:0 1px 5px rgba(0,0,0,.10)}
.tts-sheet-body{margin-top:8px;background:#f7f6f6;border-radius:14px;padding:8px;overflow-y:auto;min-height:0;display:flex;flex-direction:column;gap:8px}
.tts-card{background:#fff;border-radius:14px;padding:10px 12px 6px;display:flex;flex-direction:column}
.tts-card-title{margin:2px 0 4px;font-size:12.5px;font-weight:600;color:#e23b32}
.tts-card .novel-set-row+.novel-set-row,.tts-card .novel-slider-row+.novel-set-row,.tts-card .novel-set-row+.novel-slider-row{border-top:1px solid rgba(0,0,0,.06)}
.tts-engine-list{display:flex;flex-direction:column}
.tts-engine-item{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;border:0;background:transparent;color:inherit;text-align:left;padding:9px 10px;border-radius:12px;box-sizing:border-box}
.tts-engine-item.on{background:#e93b36;color:#fff}
.tts-engine-main{font-size:14px;font-weight:600;display:flex;flex-direction:column;gap:1px;min-width:0}
.tts-engine-main small{font-size:11.5px;font-weight:400;opacity:.65}
.tts-engine-cur{font-size:12.5px;flex:none}
.tts-engine-row{display:flex;align-items:center}
.tts-engine-row .tts-engine-item{flex:1}
/* 开关照参考：关=浅轨深钮，开=红轨白钮 */
.tts-sheet .novel-switch{background:#f1e9e9}
.tts-sheet .novel-switch::after{background:#3a3436}
.tts-sheet .novel-switch:checked{background:#e93b36}
.tts-sheet .novel-switch:checked::after{background:#fff}
.tts-sheet .novel-hint{font-size:12px}
.tts-sheet .novel-btn{min-height:40px;font-size:13.5px}

/* 朗读专注页（照 2026-12-22 参考图量比例）：封面主色压深纯色底、白字、红选中/播放 */
.tts-page{position:absolute;inset:0;z-index:50;overflow:hidden;background:#571016;color:#fff}
.tts-page-veil{position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.60),rgba(0,0,0,.67) 55%,rgba(0,0,0,.72))}
.tts-page-inner{position:relative;height:100%;display:flex;flex-direction:column;align-items:center;padding:calc(14px + var(--safe-top,0px)) 22px calc(16px + var(--safe-bottom,0px));box-sizing:border-box}
.tts-page-top{width:100%;display:flex;align-items:center;justify-content:space-between;flex:none}
.tts-top-btn{width:44px;height:44px;border:0;background:transparent;color:#fff;display:flex;align-items:center;justify-content:center;flex:none;padding:0}
.tts-seg{display:flex;padding:2px;border-radius:999px;border:1px solid rgba(255,255,255,.22);background:rgba(0,0,0,.18)}
.tts-seg button{border:0;background:transparent;color:rgba(255,255,255,.72);font-size:15px;padding:7px 21px;border-radius:999px;min-height:34px}
.tts-seg button.on{background:#e5484d;color:#fff;font-weight:600}
.tts-focus-mid{flex:1;min-height:0;width:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;padding-bottom:9dvh;box-sizing:border-box}
.tts-cover{position:relative;width:min(38vw,168px);aspect-ratio:.72;border-radius:4px;overflow:hidden;box-shadow:0 10px 28px rgba(0,0,0,.38);flex:none;background:rgba(255,255,255,.14)}
.tts-cover-img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block}
.tts-cover-fallback{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:14px;text-align:center;font-size:16px;font-weight:700;box-sizing:border-box;color:#fff}
.tts-chapter-title{margin-top:22px;font-size:19px;font-weight:500;text-align:center;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.tts-chapter-title.original{margin:2px 0 16px;font-size:16px}
.tts-original{flex:1;min-height:0;width:100%;overflow-y:auto;margin-top:16px;font-size:15.5px;line-height:1.75;color:rgba(255,255,255,.86)}
.tts-original p{margin:0 0 .8em;text-indent:2em;opacity:.66}
.tts-original p.current{opacity:1;color:#fff;background:rgba(229,72,77,.28);border-radius:8px}
.tts-page-error{text-align:center;margin:6px 0 0;color:#ffb3b5}
.tts-five{display:grid;grid-template-columns:repeat(5,1fr);width:100%;flex:none;margin-top:10px}
.tts-five button{border:0;background:transparent;color:rgba(255,255,255,.88);display:flex;flex-direction:column;align-items:center;gap:7px;font-size:13px;padding:6px 0 2px;min-height:58px}
.tts-five button.on{color:#fff;font-weight:600}
.tts-rate-icon{height:25px;display:flex;align-items:center;border:1.7px solid currentColor;border-radius:7px;padding:0 5px;font-size:12.5px;font-weight:700;box-sizing:border-box}
.tts-progress{position:relative;width:100%;display:flex;align-items:center;gap:8px;flex:none;margin-top:14px;padding-bottom:20px;box-sizing:border-box}
.tts-skip{border:0;background:transparent;color:rgba(255,255,255,.85);width:30px;height:30px;display:flex;align-items:center;justify-content:center;padding:0;flex:none}
.tts-progress input[type=range]{-webkit-appearance:none;appearance:none;flex:1;height:24px;margin:0;background:transparent;cursor:pointer}
.tts-progress input[type=range]::-webkit-slider-runnable-track{height:2px;border-radius:1px;background:linear-gradient(to right,#e5484d var(--fill,0%),rgba(255,255,255,.28) var(--fill,0%))}
.tts-progress input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:13px;height:13px;margin-top:-5.5px;border-radius:50%;background:#e5484d;border:0;box-shadow:0 1px 5px rgba(0,0,0,.4)}
.tts-progress input[type=range]::-moz-range-track{height:2px;border-radius:1px;background:rgba(255,255,255,.28)}
.tts-progress input[type=range]::-moz-range-progress{height:2px;background:#e5484d}
.tts-progress input[type=range]::-moz-range-thumb{width:13px;height:13px;border-radius:50%;background:#e5484d;border:0}
.tts-para-now,.tts-para-total{position:absolute;bottom:0;font-size:12.5px;color:rgba(255,255,255,.66)}
.tts-para-now{left:38px}
.tts-para-total{right:38px}
.tts-controls{width:100%;display:flex;align-items:center;justify-content:space-between;flex:none;margin-top:6px;padding:0 4px;box-sizing:border-box}
.tts-ctrl{width:52px;height:52px;border-radius:50%;border:0;background:transparent;color:rgba(255,255,255,.92);display:flex;align-items:center;justify-content:center;flex:none;position:relative}
.tts-ctrl.side{width:48px}
.tts-ctrl.main{width:64px;height:64px;background:#e5484d;color:#fff;box-shadow:0 8px 22px rgba(0,0,0,.32)}
.tts-ctrl.on{color:#ff8f94}
.tts-timer-sub{position:absolute;top:46px;left:50%;transform:translateX(-50%);font-size:10px;white-space:nowrap;color:#ff8f94}
.tts-preset-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
.tts-preset-grid button{border:0;border-radius:14px;padding:13px 2px;font-size:14.5px;background:color-mix(in srgb,var(--text) 7%,transparent);color:inherit;min-height:48px}
.tts-preset-grid button.on{background:#e93b36;color:#fff}

/* 长按选字：选区高亮照 Legado 截图（浅灰底），浮动菜单浅色圆角 */
.novel-body ::selection { background: rgba(120,120,130,.38); }
.novel-body { -webkit-touch-callout: none; }
.novel-selmenu { position: fixed; z-index: 60; width: min(360px, calc(100vw - 16px)); background: #f4f4f6; color: #1c1c1e; border-radius: 14px; box-shadow: 0 8px 28px rgba(0,0,0,.28); padding: 6px 8px; }
.novel-selmenu-row { display: flex; flex-wrap: wrap; }
.novel-selmenu-row + .novel-selmenu-row { border-top: 1px solid rgba(0,0,0,.07); }
.novel-selmenu button { flex: 1 1 auto; padding: 10px 6px; font-size: 15px; background: none; border: 0; color: inherit; white-space: nowrap; }
.novel-selmenu button:active { background: rgba(0,0,0,.07); border-radius: 8px; }
.novel-selmenu-empty { padding: 10px 6px; font-size: 14px; opacity: .6; }
</style>
