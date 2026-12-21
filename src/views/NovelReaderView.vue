<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { Chapter } from "../types";
import Icon from "../components/Icon.vue";
import { getSource } from "../sources";
import { getProgress, setProgress } from "../store";
import { registerBackHandler } from "../back";
import { novelSettings as settings, novelEffectiveTheme, updateNovelSettings, NOVEL_BGS, NOVEL_NIGHT_BG, novelFontStack } from "../novelSettings";
import { ensureNovelBgLoaded, novelBgBitmap, novelBgUrl } from "../novelBg";
import { setNativeKeepAwake, setNativeOrientation, setNativeVolumeKeys } from "../nativeReader";
import { ensureCustomFontLoaded } from "../novelFont";
import NovelReaderSettings from "../components/NovelReaderSettings.vue";
import SourceSwitchSheet from "../components/SourceSwitchSheet.vue";
import { immersiveSupported, releaseReaderImmersive, setReaderImmersive } from "../immersive";
import { applyReplaceRules, replaceRules } from "../replaceRules";
import ReplaceRulesPage from "../components/ReplaceRulesPage.vue";
import { addBookmark, recordWordCount, type Bookmark } from "../bookmarks";
import NovelTocPage from "../components/NovelTocPage.vue";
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
const clock = ref(""); let clockTimer: ReturnType<typeof setInterval>|undefined;
function tickClock(){ const d=new Date(); clock.value=`${String(d.getHours()).padStart(2,"0")}:${String(d.getMinutes()).padStart(2,"0")}`; }
const toast = ref(""); let toastTimer: ReturnType<typeof setTimeout> | undefined;
function showToast(m: string) { toast.value = m; clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.value = "", 2600); }

const chapterIdx = computed(() => props.chapters.findIndex(c => c.id === props.chapter.id));
const prevChapter = computed(() => props.chapters[chapterIdx.value - 1]);
const nextChapter = computed(() => props.chapters[chapterIdx.value + 1]);
const progressPct = computed(() => paragraphs.value.length ? Math.round(((currentPara.value + 1) / paragraphs.value.length) * 100) : 0);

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
  const indentW = settings.indent ? fs * 2 : 0;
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
  // 预留：页眉约46 + 页脚约34 + 上下呼吸
  const pageH = Math.max(linePx * 8, viewport.value.h - (settings.showHeader ? 56 : 24) - (settings.showFooter ? 44 : 16));
  const titleH = settings.fontSize * 1.3 * 1.4 + settings.fontSize * 1.1;
  const out: NovelLine[][] = []; let cur: NovelLine[] = [], used = titleH;
  displayParas.value.forEach((text, i) => {
    if (!text.replace(/<[^>]*>/g, "").trim()) return; // 净化后空段不占版面
    for (const ln of wrapPara(text, i, width)) {
      const cost = linePx + (ln.last ? gapPx : 0);
      if (cur.length && used + cost > pageH) { out.push(cur); cur = []; used = 0; }
      cur.push(ln); used += cost;
    }
  });
  if (cur.length || !out.length) out.push(cur);
  return out;
});
const pageLines = computed(() => pages.value[Math.min(pageIndex.value, pages.value.length - 1)] ?? []);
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
  loading.value = true; error.value = ""; paragraphs.value = []; stopAuto();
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
function onScroll() {
  if (settings.mode !== "scroll" || !scrollEl.value) return;
  const top = scrollEl.value.scrollTop + 90; let idx = 0;
  for (let i = 0; i < paraEls.value.length; i++) { if (paraEls.value[i] && paraEls.value[i].offsetTop <= top) idx = i; else break; }
  if (idx !== currentPara.value) saveProgress(idx);
}
const animMs = computed(() => ({ fast: 140, standard: 280, slow: 450, elegant: 650 })[settings.animSpeed]);
/* ---------- 跟手翻页（Legado 手感）----------
   三层预渲染（上一页/当前页/下一页，章界为提示层），拖动只改 transform/opacity，
   不重排版、不重算分页。覆盖：新页盖入/当前页移出露出下页；滑动：前后页一起平移；
   仿真：跟手位移+倾斜+渐变阴影的卷页近似（非真 3D 卷曲）；无动画：松手直接换页。 */
const dragX = ref(0);            // 当前位移 px（负=往下一页，正=往上一页）
const activeDir = ref<0 | 1 | -1>(0);
const phase = ref<"idle" | "drag" | "settle">("idle");
const settleMs = ref(0);
let settleTimer: ReturnType<typeof setTimeout> | undefined;
const stageW = computed(() => Math.min(viewport.value.w, 720));
const dragProgress = computed(() => Math.min(1, Math.abs(dragX.value) / Math.max(1, stageW.value)));
const hasAdjacent = (dir: 1 | -1) => {
  const i = pageIndex.value + dir;
  return i >= 0 && i < pages.value.length;
};
const hasBeyond = (dir: 1 | -1) => hasAdjacent(dir) || (dir > 0 ? !!nextChapter.value : !!prevChapter.value);
function resetDrag() { dragX.value = 0; activeDir.value = 0; phase.value = "idle"; settleMs.value = 0; }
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
/** 松手/点按后的收尾动画：commit=true 翻过去，false 回弹；时长按剩余距离比例缩放 animSpeed */
function settle(commit: boolean) {
  const dir = activeDir.value;
  if (!dir) { resetDrag(); return; }
  if (settings.animation === "none") {
    resetDrag();
    if (commit) commitTurn(dir);
    return;
  }
  const W = stageW.value;
  const travel = settings.animation === "simulation" ? W + curlBandMax.value : W;
  const target = commit ? (dir > 0 ? -travel : travel) : 0;
  const remain = Math.abs(target - dragX.value);
  const base = settings.animation === "simulation" ? animMs.value * 1.4 : animMs.value;
  settleMs.value = Math.max(90, Math.round(base * Math.min(1, Math.max(0.3, remain / W))));
  phase.value = "settle";
  // 先让 transition 生效再改位移，避免同帧合并看不到动画
  requestAnimationFrame(() => { dragX.value = target; });
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => {
    // 先换页再归零位移（同 tick 批量更新，无闪帧）
    if (commit) commitTurn(dir);
    resetDrag();
  }, settleMs.value + 30);
}
/** 点按两侧/音量键/自动翻页：同样走跟手动画（从 0 滑到整页），快速连点在动画中忽略防串页 */
function turnPage(dir: 1 | -1) {
  if (phase.value !== "idle") return;
  if (!hasBeyond(dir)) { showToast(dir > 0 ? "已经是最后一章" : "已经是第一章"); return; }
  if (settings.animation === "none") { commitTurn(dir); return; }
  activeDir.value = dir; dragY.value = viewport.value.h / 2; dragX.value = dir > 0 ? -0.5 : 0.5; phase.value = "drag";
  requestAnimationFrame(() => settle(true));
}
/** 三层各自的 transform/zIndex/阴影。idx 相对当前页：-1 上一页 0 当前 1 下一页 */
function layerStyle(rel: -1 | 0 | 1): Record<string, string> {
  const W = stageW.value, dx = dragX.value, dir = activeDir.value;
  const anim = settings.animation;
  const trans = phase.value === "settle" ? `transform ${settleMs.value}ms cubic-bezier(.22,.61,.36,1)` : "none";
  let x = rel * W, z = rel === 0 ? 2 : 1, extra = "", shadow = "none", origin = "center";
  if (dir !== 0 && anim !== "none") {
    if (anim === "slide") {
      x = dx + rel * W; z = 1;
    } else if (dir > 0) {
      // 下一页在下面静止，当前页被拖走露出它（覆盖/仿真）
      if (rel === 0) { x = dx; z = 2; shadow = "-10px 0 18px rgba(0,0,0,.18)"; }
      else if (rel === 1) { x = 0; z = 1; }
      else { x = -W; z = 0; }
    } else if (!hasBeyond(-1)) {
      // 已是第一章：当前页橡皮筋右移，左侧露出边界提示
      if (rel === 0) { x = dx; z = 2; shadow = "-10px 0 18px rgba(0,0,0,.18)"; }
      else if (rel === -1) { x = dx - W; z = 1; }
      else { x = W; z = 0; }
    } else {
      // 上一页从左侧盖进来，当前页静止在下面
      if (rel === -1) { x = dx - W; z = 2; shadow = "10px 0 18px rgba(0,0,0,.18)"; }
      else if (rel === 0) { x = 0; z = 1; }
      else { x = W; z = 0; }
    }
  }
  return {
    transform: `translate3d(${x}px,0,0)${extra}`,
    transformOrigin: origin,
    zIndex: String(z),
    boxShadow: shadow,
    transition: trans,
    visibility: curlActive.value || (dir === 0 && rel !== 0) ? "hidden" : "visible",
  };
}
/** 仿真/覆盖时移动层内的渐变阴影强度（拖得越远越深） */
const curlShade = computed(() => {
  if (settings.animation === "slide" || settings.animation === "none" || !activeDir.value) return 0;
  return (settings.animation === "simulation" ? 0.34 : 0.16) * dragProgress.value;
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
const dragY = ref(0);
const curlActive = computed(() =>
  settings.mode === "page" && settings.animation === "simulation" && phase.value !== "idle" && activeDir.value !== 0);
const curlBandMax = computed(() => Math.max(56, Math.min(110, stageW.value * 0.19)));
const bitmapCache = new Map<string, HTMLCanvasElement>();
function pageMetrics() {
  const stageTop = stageEl.value?.getBoundingClientRect().top ?? 56;
  const footTop = footEl.value?.getBoundingClientRect().top ?? viewport.value.h - 34;
  return { stageTop, footTop };
}
function renderPageBitmap(idx: number): HTMLCanvasElement {
  const W = stageW.value, H = viewport.value.h;
  const { stageTop, footTop } = pageMetrics();
  const sig = [settings.fontSize, settings.lineHeight, settings.paraGap, settings.indent, settings.justify,
    settings.letterSpacing, settings.fontWeight, settings.fontFamily, settings.customFontName, settings.margin, settings.showHeader, settings.showFooter, theme.value.bg, theme.value.fg, theme.value.image, theme.value.dim, theme.value.mask, settings.bgImageName, clock.value, props.chapter.id, W, H,
    Math.round(stageTop), Math.round(footTop), pages.value.length].join("|");
  const key = `${idx}|${sig}`;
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
    const indentW = ln.first && settings.indent ? fs * 2 : 0;
    const avail = W - settings.margin * 2 - indentW;
    // 测宽（含字距）算两端对齐的每字额外间距，与 DOM justify 一致
    let textW = 0;
    for (const run of ln.runs) {
      ctx.font = `${run.bold ? Math.min(700, settings.fontWeight + 300) : settings.fontWeight} ${fs}px ${novelFontStack()}`;
      for (const ch of run.text) textW += ctx.measureText(ch).width + settings.letterSpacing;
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
        x += ctx.measureText(ch).width + settings.letterSpacing + extra;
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
  const foldX = dir > 0 ? W + dragX.value : dragX.value - bandMax;
  const lifted = dir > 0 ? W - foldX : foldX + bandMax;
  const band = bandMax * Math.min(1, Math.max(0.3, 0.3 + lifted / (W * 0.55)));
  // 折线倾斜：手指越靠上/下，折线越斜（Legado 按触摸角选页角）
  const tilt = Math.max(-0.055, Math.min(0.055, (0.5 - dragY.value / Math.max(1, H)) * 0.11));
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
  // 1) 下层整页
  ctx.drawImage(under, 0, 0, W, H);
  // 2) 下层投影（卷带右侧，录屏的深灰影带外缘）
  ctx.save(); pathUv(band, band + 58); ctx.clip();
  ctx.fillStyle = gradUv(band, band + 58, [[0, "rgba(0,0,0,.40)"], [0.35, "rgba(0,0,0,.18)"], [1, "rgba(0,0,0,0)"]]);
  ctx.fillRect(0, 0, W, H); ctx.restore();
  // 3) 当前页平面区（折线左侧）
  ctx.save(); pathUv(-W * 2, 0); ctx.clip();
  ctx.drawImage(front, 0, 0, W, H);
  // 平面区靠折线阴影
  ctx.fillStyle = gradUv(-34, 0, [[0, "rgba(0,0,0,0)"], [1, "rgba(0,0,0,.20)"]]);
  ctx.fillRect(0, 0, W, H); ctx.restore();
  // 4) 卷带背面：分条镜像 + 圆柱非线性压缩（越靠外脊压缩越狠）
  const srcStart = Math.max(0, Math.min(W, foldX));
  const srcSpan = Math.max(1, W - srcStart);
  const strips = 56;
  for (let i = 0; i < strips; i++) {
    const t0 = i / strips, t1 = (i + 1) / strips;
    const u0 = t0 * band, u1 = t1 * band;
    const s0 = srcStart + srcSpan * (1 - Math.cos(t0 * Math.PI / 2));
    const s1 = srcStart + srcSpan * (1 - Math.cos(t1 * Math.PI / 2));
    ctx.save();
    pathUv(u0 - 0.6, u1 + 0.6); ctx.clip();
    ctx.translate(mid.x, mid.y); ctx.rotate(-tilt);
    ctx.translate(u0 + u1, 0); ctx.scale(-1, 1);
    ctx.globalAlpha = 0.97;
    ctx.drawImage(front, s0 * dpr, 0, Math.max(1, (s1 - s0) * dpr), H * dpr, u0, -H / 2, u1 - u0 + 0.8, H);
    ctx.restore();
  }
  // 背面透灰 + 卷带光影：亮边 → 中段微暗 → 外脊深灰（照录屏）
  ctx.save(); pathUv(0, band); ctx.clip();
  ctx.fillStyle = theme.value.bg; ctx.globalAlpha = 0.16; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1;
  ctx.fillStyle = gradUv(0, band, [
    [0, "rgba(255,255,255,.34)"], [0.22, "rgba(255,255,255,.05)"],
    [0.55, "rgba(0,0,0,.10)"], [0.82, "rgba(0,0,0,.42)"], [0.96, "rgba(0,0,0,.30)"], [1, "rgba(0,0,0,.12)"],
  ]);
  ctx.fillRect(0, 0, W, H); ctx.restore();
  // 折线亮边 + 卷带外缘线
  for (const [u, style] of [[0, "rgba(0,0,0,.28)"], [band, "rgba(0,0,0,.35)"]] as const) {
    const a = pt(u, -H / 2), b = pt(u, H / 2);
    ctx.strokeStyle = style; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  }
}
watch([dragX, phase, activeDir], () => { if (curlActive.value) scheduleCurlDraw(); });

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
  if (showToc.value || showInterface.value || showSettings.value || showSearch.value || showReplace.value || showSwitch.value || showTts.value) return;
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

/* 朗读（照 Legado）：原生 TTS 引擎/发音人/语速/音调，逐段朗读+高亮跟随+
   自动下一章；安卓 TTS 无真暂停，暂停=停在当前段，续读从该段重读。
   Web 环境回退 speechSynthesis 并在面板标注。 */
const showTts = ref(false);
const ttsState = ref<"idle" | "playing" | "paused">("idle");
const ttsPara = ref(-1);
const ttsEngines = ref<{ name: string; label: string }[]>([]);
const ttsVoices = ref<{ name: string; locale: string }[]>([]);
const ttsError = ref("");
const ttsLoading = ref(false);
let ttsSeq = 0;
let ttsListener: { unregister: () => Promise<void> } | null = null;
const ttsNative = immersiveSupported; // 安卓 App 内走原生引擎
const ttsPhonePerm = ref(false);
const ttsOverlayPerm = ref(false);
let ttsPausedByCall = false;
let ttsPausedByFocus = false;
/** 原生报错翻成中文可操作提示，不再红字裸奔英文 */
function friendlyTtsError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/registerListener|not allowed by ACL/i.test(m))
    return "朗读监听没开通（旧版本权限缺失），更新到新版后重试";
  if (/[\u4e00-\u9fff]/.test(m)) return m;
  return `朗读出错：${m}。可换个引擎或发音人，或到系统设置「文字转语音」检查后重试`;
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
  ttsListener = await addPluginListener<{ utteranceId: string; status: string }>(
    "apk-installer", "tts-utterance",
    (e) => {
      if (ttsState.value !== "playing") return;
      if (e.utteranceId !== `p${ttsPara.value}-${ttsSeq}`) return;
      if (e.status === "done") void ttsAdvance(ttsPara.value + 1);
      else { ttsState.value = "paused"; ttsError.value = "这一段朗读失败，换个引擎或发音人试试"; }
    },
  );
  await addPluginListener<{ action: string }>(
    "apk-installer", "tts-control", (e) => onTtsControl(e.action));
}
async function loadTtsEngines() {
  if (!ttsNative) {
    ttsVoices.value = ("speechSynthesis" in window ? window.speechSynthesis.getVoices() : [])
      .map(v => ({ name: v.name, locale: v.lang }));
    return;
  }
  ttsLoading.value = true; ttsError.value = "";
  try {
    const res = await ttsInvoke<{ engines: { name: string; label: string }[]; defaultEngine: string }>("tts_engines");
    ttsEngines.value = res.engines;
    if (!res.engines.length) {
      ttsError.value = "没找到语音引擎：请到系统设置「文字转语音」安装语音引擎（如讯飞/谷歌语音服务）后再回来";
      return;
    }
    if (!settings.ttsEngine && res.defaultEngine) updateNovelSettings({ ttsEngine: res.defaultEngine });
    await initTtsEngine();
  } catch (e) { ttsError.value = friendlyTtsError(e); }
  finally { ttsLoading.value = false; }
}
async function initTtsEngine() {
  if (!ttsNative) return;
  const res = await ttsInvoke<{ voices: { name: string; locale: string }[] }>("tts_init", {
    engine: settings.ttsEngine || null, voice: settings.ttsVoice || null,
    rate: settings.ttsRate, pitch: settings.ttsPitch,
  });
  ttsVoices.value = res.voices;
}
async function pickTtsEngine(name: string) {
  updateNovelSettings({ ttsEngine: name, ttsVoice: "" });
  ttsLoading.value = true; ttsError.value = "";
  try { await initTtsEngine(); }
  catch (e) { ttsError.value = friendlyTtsError(e); }
  finally { ttsLoading.value = false; }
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
async function speakPara(para: number) {
  const text = (plainParas.value[para] ?? "").trim();
  const pageBefore = pageIndex.value;
  ttsPara.value = para; ttsFollow(para);
  // 按页朗读翻页时停顿一下再读（Legado 同款）
  if (settings.ttsByPage && settings.mode === "page" && pageIndex.value !== pageBefore)
    await new Promise(r => setTimeout(r, 350));
  if (!text) { await ttsAdvance(para + 1); return; }
  ttsSeq++;
  if (ttsNative) {
    await ensureTtsListener();
    await ttsInvoke("tts_speak", {
      text, utteranceId: `p${para}-${ttsSeq}`,
      voice: settings.ttsVoice || null, rate: settings.ttsRate, pitch: settings.ttsPitch,
    });
  } else {
    if (!("speechSynthesis" in window)) throw new Error("当前环境不支持朗读（无系统语音合成）");
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "zh-CN"; u.rate = settings.ttsRate; u.pitch = settings.ttsPitch;
    const v = window.speechSynthesis.getVoices().find(x => x.name === settings.ttsVoice);
    if (v) u.voice = v;
    const seq = ttsSeq;
    u.onend = () => { if (ttsState.value === "playing" && seq === ttsSeq) void ttsAdvance(para + 1); };
    u.onerror = () => { if (seq === ttsSeq) { ttsState.value = "paused"; ttsError.value = "这一段朗读失败"; } };
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  }
}
async function ttsAdvance(next: number) {
  if (ttsState.value !== "playing") return;
  if (next < plainParas.value.length) {
    try { await speakPara(next); }
    catch (e) { ttsState.value = "paused"; ttsError.value = friendlyTtsError(e); }
    return;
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
    if (ttsNative && !ttsVoices.value.length && !ttsEngines.value.length) await loadTtsEngines();
    if (ttsError.value) { showTts.value = true; return; }
    await applyTtsConfig();
    if (ttsNative) await ensureTtsListener();
    ttsState.value = "playing";
    void syncFloating();
    await speakPara(fromPara ?? (ttsPara.value >= 0 ? ttsPara.value : currentPara.value));
  } catch (e) {
    ttsState.value = "idle";
    ttsError.value = friendlyTtsError(e);
    showTts.value = true;
  }
}
function pauseTts() {
  // 安卓 TTS 无真暂停：停在当前段，续读从该段重读（面板已明说）
  ttsSeq++;
  if (ttsNative) void ttsInvoke("tts_stop").catch(() => {});
  else try { window.speechSynthesis?.cancel(); } catch {}
  if (ttsState.value === "playing") ttsState.value = "paused";
  void syncFloating();
}
function stopTts() {
  pauseTts();
  ttsState.value = "idle"; ttsPara.value = -1;
}
function ttsJump(delta: number) {
  const target = Math.min(plainParas.value.length - 1, Math.max(0, (ttsPara.value >= 0 ? ttsPara.value : currentPara.value) + delta));
  ttsSeq++;
  if (ttsState.value === "playing") void startTts(target);
  else { ttsPara.value = target; ttsFollow(target); }
}
function openTtsPanel() {
  showTts.value = true;
  void applyTtsConfig();
  if (ttsNative) void ensureTtsListener().catch(e => { ttsError.value = friendlyTtsError(e); });
  if (!ttsEngines.value.length && !ttsVoices.value.length) void loadTtsEngines();
}

/* 夜间 */
let prevBg = "";
function toggleNight() {
  const night = NOVEL_NIGHT_BG;
  if (settings.bg === night) updateNovelSettings({ bg: prevBg || NOVEL_BGS[0].bg });
  else { prevBg = settings.bg; updateNovelSettings({ bg: night }); }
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
    showSearch.value || showReplace.value || showSwitch.value || showTts.value;
  void setReaderImmersive(!menuOpen && settings.hideStatusBar, !menuOpen && settings.hideNavBar);
}
watch([showBars, showToc, showInterface, showSettings, showSearch, showReplace, showSwitch, showTts,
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
let velSamples: { t: number; x: number }[] = [];
const anySheetOpen = () => showBars.value || showToc.value || showInterface.value || showSettings.value || showSearch.value || showReplace.value || showSwitch.value || showTts.value;
function onTouchStart(e: TouchEvent) {
  if (e.touches.length !== 1 || phase.value === "settle") { dragAborted = true; return; }
  const t = e.touches[0];
  touchId = t.identifier; touchX = t.clientX; touchY = t.clientY; dragY.value = t.clientY;
  dragLocked = false; dragAborted = false;
  velSamples = [{ t: performance.now(), x: t.clientX }];
}
function onTouchMove(e: TouchEvent) {
  if (settings.mode !== "page" || anySheetOpen() || dragAborted || phase.value === "settle") return;
  const t = [...e.touches].find(x => x.identifier === touchId) ?? e.touches[0];
  if (!t) return;
  const rawDx = t.clientX - touchX, dy = t.clientY - touchY; dragY.value = t.clientY;
  if (!dragLocked) {
    if (Math.abs(dy) > 14 && Math.abs(dy) >= Math.abs(rawDx)) { dragAborted = true; return; } // 竖向手势不翻页
    if (Math.abs(rawDx) < 8 || Math.abs(rawDx) <= Math.abs(dy) * 1.2) return;
    dragLocked = true; phase.value = "drag";
  }
  e.preventDefault();
  const now = performance.now();
  velSamples.push({ t: now, x: t.clientX });
  velSamples = velSamples.filter(v => now - v.t < 120);
  const dir: 1 | -1 = rawDx < 0 ? 1 : -1;
  activeDir.value = dir;
  const W = stageW.value;
  let dx = Math.max(-W, Math.min(W, rawDx));
  // 章界且无上下章：橡皮筋阻尼，松手必回弹
  if (!hasBeyond(dir)) dx = Math.sign(dx) * Math.min(W * 0.35, Math.abs(dx) * 0.35);
  dragX.value = settings.animation === "none" ? (dir > 0 ? -0.5 : 0.5) : dx;
  if (Math.abs(rawDx) > 10) swipeAt = Date.now();
}
function onTouchEnd(e: TouchEvent) {
  if (!dragLocked) { dragAborted = false; return; }
  dragLocked = false; dragAborted = false;
  swipeAt = Date.now();
  const t = e.changedTouches[0];
  const rawDx = t ? t.clientX - touchX : dragX.value;
  const dir = activeDir.value;
  if (!dir || !hasBeyond(dir)) { settle(false); return; }
  // 速度：最近 120ms 采样
  let vel = 0;
  if (velSamples.length > 1) {
    const a = velSamples[0], b = velSamples[velSamples.length - 1];
    if (b.t > a.t) vel = (b.x - a.x) / (b.t - a.t); // px/ms，负=向左
  }
  const distOk = Math.abs(rawDx) >= Math.max(settings.swipeThreshold * 2, stageW.value * 0.2);
  const flickOk = Math.abs(rawDx) >= settings.swipeThreshold && Math.abs(vel) >= 0.4 && Math.sign(vel) === Math.sign(rawDx);
  settle(distOk || flickOk);
}
function onTouchCancel() {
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
watch(() => props.chapter.id, () => { clearTimeout(settleTimer); resetDrag(); void load(); });
watch(pages, () => { if (phase.value === "idle" && settings.mode === "page" && paragraphs.value.length) pageIndex.value = pageOfPara(currentPara.value); });
watch(() => settings.mode, async () => {
  pageIndex.value = pageOfPara(currentPara.value);
  await nextTick();
  if (settings.mode === "scroll") paraEls.value[currentPara.value]?.scrollIntoView({ block: "start" });
});
let unregisterBack: (() => void) | undefined;
onMounted(() => {
  unregisterBack = registerBackHandler(() => {
    if (showToc.value) { showToc.value = false; return true; }
    if (showInterface.value || showSettings.value || showSearch.value || showReplace.value || showMore.value || showTts.value || showAddBookmark.value) {
      showInterface.value = showSettings.value = showSearch.value = showReplace.value = showMore.value = showTts.value = showAddBookmark.value = false; return true;
    }
    if (showBars.value) { showBars.value = false; return true; }
    return false;
  });
  window.addEventListener("keydown", onKeydown); window.addEventListener("native-volume-key", onNativeVolumeKey); window.addEventListener("resize", onResize); tickClock();
  void setNativeOrientation(settings.orientation);
  if (settings.fontFamily === "custom") void ensureCustomFontLoaded(settings.customFontName);
  if (settings.bgMode === "image") void ensureNovelBgLoaded(settings.bgImageName); clockTimer=setInterval(tickClock,30000);
  document.addEventListener("visibilitychange", onVisibility);
  syncImmersive();
  void applyKeepAwake();
  void load();
});
onBeforeUnmount(() => { unregisterBack?.(); clearTimeout(saveTimer); clearTimeout(settleTimer); stopAuto(); stopTts(); void ttsListener?.unregister().catch(() => {}); ttsListener = null; window.removeEventListener("keydown", onKeydown); window.removeEventListener("native-volume-key", onNativeVolumeKey); window.removeEventListener("resize", onResize);
void setNativeKeepAwake(false); void setNativeOrientation("auto"); void setNativeVolumeKeys(false); clearInterval(clockTimer); document.removeEventListener("visibilitychange", onVisibility); void releaseReaderImmersive(); void wakeLock?.release().catch(() => {}); wakeLock = null; try { (screen.orientation as any)?.unlock?.(); } catch {} });
</script>

<template>
  <div class="novel-reader" :style="{ background: theme.bg, color: theme.fg, '--novel-bg': theme.bg, '--novel-page-bg': theme.image ? 'transparent' : theme.bg, '--novel-anim-ms': animMs + 'ms', '--novel-margin': settings.margin + 'px', fontFamily: novelFontStack() }">
    <div v-if="theme.image" class="novel-bgimg" :style="{ backgroundImage: `url(${novelBgUrl})` }"></div>
    <div v-if="theme.image && theme.dim > 0" class="novel-bgmask" :style="{ background: theme.mask, opacity: theme.dim / 100 }"></div>
    <div ref="scrollEl" class="novel-scroll" :class="{ paged: settings.mode === 'page' }" @scroll="onScroll" @click="onTap" @touchstart.passive="onTouchStart" @touchmove="onTouchMove" @touchend.passive="onTouchEnd" @touchcancel.passive="onTouchCancel">
      <div v-show="settings.showHeader" ref="headEl" class="novel-head" :style="{ visibility: curlActive ? 'hidden' : 'visible' }"><span>{{ displayTitle }}</span><span>{{ clock }}</span></div>
      <div class="novel-body" :class="{ paged: settings.mode === 'page', dragging: phase !== 'idle' }" :style="{ fontSize: settings.fontSize + 'px', lineHeight: settings.lineHeight, letterSpacing: settings.letterSpacing + 'px', fontWeight: settings.fontWeight, userSelect: settings.longPressSelect && phase === 'idle' ? 'text' : 'none' }">
        <h1 v-if="settings.mode === 'scroll'" class="novel-ch-title">{{ displayTitle }}</h1>
        <p v-if="loading" class="novel-state">加载中…</p>
        <div v-else-if="error" class="novel-state"><p>{{ error }}</p><button class="novel-btn" @click.stop="load(true)">重试</button></div>
        <template v-else-if="settings.mode === 'scroll'">
          <p v-for="(p, i) in displayParas" v-show="plainParas[i]?.trim()" :key="i" :ref="el => { if (el) paraEls[i] = el as HTMLElement; }"
            class="novel-para" :class="{ 'tts-current': i === ttsPara && ttsState !== 'idle' }" :style="{ marginBottom: settings.paraGap + 'em', textIndent: settings.indent ? '2em' : '0', textAlign: settings.justify ? 'justify' : 'left' }"><span v-for="(run, ri) in parseRich(p)" :key="ri" :style="{ color: run.color, fontWeight: run.bold ? 700 : undefined }">{{ run.text }}</span></p>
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
              <div v-for="(ln, i) in linesOf(pageIndex + rel)" :key="i" class="novel-line" :class="{ 'tts-current': ln.para === ttsPara && ttsState !== 'idle' }"
                :style="{ height: settings.fontSize * settings.lineHeight + 'px', marginBottom: ln.last ? settings.paraGap + 'em' : '0', paddingLeft: ln.first && settings.indent ? '2em' : '0', textAlign: settings.justify && !ln.last ? 'justify' : 'left', textAlignLast: settings.justify && !ln.last ? 'justify' : 'left' }"><span v-for="(run, ri) in ln.runs" :key="ri" :style="{ color: run.color, fontWeight: run.bold ? 700 : undefined }">{{ run.text }}</span></div>
            </template>
            <div v-else class="novel-boundary">
              <span v-if="rel < 0">{{ prevChapter ? `上一章 · ${prevChapter.title}` : "已经是第一章" }}</span>
              <span v-else>{{ nextChapter ? `下一章 · ${nextChapter.title}` : "已经是最后一章" }}</span>
            </div>
            <div v-if="curlShade && (rel === 0 || (activeDir < 0 && rel === -1))"
              class="novel-curl-shade from-right"
              :style="{ opacity: curlShade }"></div>
          </div>
        </div>
      </div>
    </div>
    <div v-if="settings.brightnessShade" class="novel-shade" :style="{ opacity: settings.brightnessShade / 100 }"></div>
    <canvas v-if="curlActive" ref="curlCanvas" class="novel-curl-canvas" :style="{ width: stageW + 'px' }"></canvas>
    <div v-show="settings.showFooter" ref="footEl" class="novel-foot" :style="{ visibility: curlActive ? 'hidden' : 'visible' }"><span>{{ progressPct }}%</span>
      <span v-if="settings.mode === 'page'">{{ pageIndex + 1 }}/{{ pages.length }} 页</span><span v-else>{{ chapterIdx + 1 }}/{{ chapters.length }} 章</span></div>

    <Transition name="novel-fade">
      <div v-if="showBars" class="novel-bars" :style="{ opacity: settings.menuOpacity / 100 }">
        <div class="novel-topwrap">
          <div class="novel-bar top">
            <button aria-label="返回" @click="emit('back')"><Icon name="back" :size="22" /></button>
            <strong class="novel-top-title">{{ mangaTitle }}</strong>
            <button aria-label="换源" @click="showSwitch = true"><Icon name="swap" :size="21" /></button>
            <button aria-label="刷新本章" @click="load(true)"><Icon name="refresh" :size="21" /></button>
            <button aria-label="缓存本章" @click="cacheCurrent"><Icon name="download" :size="21" /></button>
            <button aria-label="更多" @click="showMore = !showMore"><Icon name="moreVertical" :size="21" /></button>
          </div>
          <div v-if="settings.showSubbar" class="novel-subbar"><span>{{ displayTitle }}</span><span class="novel-source-pill">{{ sourceName }}</span></div>
          <div v-if="showMore" class="novel-more">
            <button @click="copyChapter">复制本章文字</button>
            <button @click="openAddBookmark">添加书签</button>
            <button @click="showMore = false; cacheCurrent()">缓存本章（离线）</button>
          </div>
        </div>
        <div class="novel-bar bottom">
          <div class="novel-progress-row">
            <button :disabled="!prevChapter" aria-label="上一章" @click="prevChapter && goChapter(prevChapter)"><Icon name="skipPrev" :size="20" /></button>
            <input type="range" min="0" max="100" :value="progressPct" aria-label="本章进度"
              @input="seekPct(Number(($event.target as HTMLInputElement).value))">
            <button :disabled="!nextChapter" aria-label="下一章" @click="nextChapter && goChapter(nextChapter)"><Icon name="skipNext" :size="20" /></button>
          </div>
          <div v-if="settings.showBrightness" class="novel-bright-row">
            <Icon name="sun" :size="18" />
            <input type="range" min="20" max="100" :value="100 - settings.brightnessShade" aria-label="亮度"
              @input="updateNovelSettings({ brightnessShade: 100 - Number(($event.target as HTMLInputElement).value) })">
          </div>
          <div class="novel-grid">
            <button @click="showSearch = true"><Icon name="search" :size="22" />搜索</button>
            <button :class="{ on: autoOn }" @click="toggleAuto"><Icon name="autoPlay" :size="22" />自动</button>
            <button @click="showReplace = true"><Icon name="replace" :size="22" />替换</button>
            <button :class="{ on: theme.night }" @click="toggleNight"><Icon name="moon" :size="22" />夜间</button>
            <button @click="showToc = true"><Icon name="toc" :size="22" />目录</button>
            <button :class="{ on: ttsState === 'playing' }" @click="openTtsPanel"><Icon name="headphones" :size="22" />朗读</button>
            <button @click="showInterface = true"><span class="novel-aa">Aa</span>界面</button>
            <button @click="showSettings = true"><Icon name="settings" :size="22" />设置</button>
          </div>
        </div>
      </div>
    </Transition>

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

    <div v-if="showInterface" class="novel-mask" @click.self="showInterface = false">
      <div class="novel-sheet novel-interface-sheet">
        <div class="novel-sheet-head"><strong>界面</strong></div>
        <NovelReaderSettings />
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
          <label class="novel-set-row"><span>亮度调节控件</span><input type="checkbox" class="novel-switch" :checked="settings.showBrightness" @change="updateNovelSettings({ showBrightness: ($event.target as HTMLInputElement).checked })"></label>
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
    <div v-if="showTts" class="novel-mask" @click.self="showTts = false">
      <div class="novel-sheet novel-settings-sheet">
        <div class="novel-sheet-head"><strong>朗读</strong></div>
        <p v-if="!ttsNative" class="novel-hint">当前是浏览器环境，用系统语音合成回退；安卓 App 内可选择语音引擎和发音人。</p>
        <p v-if="ttsError" class="novel-tts-error">{{ ttsError }}</p>
        <p v-else-if="ttsLoading" class="novel-hint">正在读取语音引擎…</p>
        <template v-if="ttsNative && ttsEngines.length">
          <h4 class="novel-set-group">语音引擎</h4>
          <div class="novel-tts-list">
            <button v-for="e in ttsEngines" :key="e.name" :class="{ on: settings.ttsEngine === e.name }"
              @click="pickTtsEngine(e.name)">{{ e.label || e.name }}</button>
          </div>
        </template>
        <template v-if="ttsVoices.length">
          <h4 class="novel-set-group">发音人</h4>
          <div class="novel-tts-list">
            <button :class="{ on: !settings.ttsVoice }" @click="updateNovelSettings({ ttsVoice: '' })">默认（中文优先）</button>
            <button v-for="v in ttsVoices.slice(0, 60)" :key="v.name" :class="{ on: settings.ttsVoice === v.name }"
              @click="updateNovelSettings({ ttsVoice: v.name })">{{ v.name }}<small v-if="v.locale"> · {{ v.locale }}</small></button>
          </div>
        </template>
        <section class="novel-set-card">
          <label class="novel-slider-row"><span>语速 <b>{{ settings.ttsRate.toFixed(1) }}</b></span><input type="range" min="0.5" max="2" step="0.1" :value="settings.ttsRate" :style="{ '--fill': ((settings.ttsRate - 0.5) / 1.5 * 100) + '%' }" aria-label="朗读语速" @input="updateNovelSettings({ ttsRate: Number(($event.target as HTMLInputElement).value) })"></label>
          <label class="novel-slider-row"><span>音调 <b>{{ settings.ttsPitch.toFixed(1) }}</b></span><input type="range" min="0.5" max="2" step="0.1" :value="settings.ttsPitch" :style="{ '--fill': ((settings.ttsPitch - 0.5) / 1.5 * 100) + '%' }" aria-label="朗读音调" @input="updateNovelSettings({ ttsPitch: Number(($event.target as HTMLInputElement).value) })"></label>
        </section>
        <label class="novel-set-row"><span>读完自动下一章</span><input type="checkbox" class="novel-switch" :checked="settings.ttsAutoNext" @change="updateNovelSettings({ ttsAutoNext: ($event.target as HTMLInputElement).checked })"></label>
        <div class="novel-tts-controls">
          <button class="novel-btn" @click="ttsJump(-1)">上一段</button>
          <button v-if="ttsState !== 'playing'" class="novel-btn primary" @click="startTts()">{{ ttsState === 'paused' ? '继续朗读' : '开始朗读' }}</button>
          <button v-else class="novel-btn primary" @click="pauseTts">暂停</button>
          <button class="novel-btn" @click="ttsJump(1)">下一段</button>
          <button v-if="ttsState !== 'idle'" class="novel-btn" @click="stopTts">停止</button>
        </div>
        <h4 class="novel-set-group">朗读设置</h4>
        <section class="novel-set-card">
          <label class="novel-set-row"><span>忽略音频焦点<small class="novel-set-desc">允许与其他应用同时播放音频</small></span><input type="checkbox" class="novel-switch" :checked="settings.ttsIgnoreAudioFocus" @change="onTtsSetting('ttsIgnoreAudioFocus', ($event.target as HTMLInputElement).checked)"></label>
          <label class="novel-set-row"><span>来电期间暂停朗读<small class="novel-set-desc">在通话期间暂停朗读，需要读取手机状态权限{{ ttsNative && settings.ttsPauseOnCall && !ttsPhonePerm ? '（还没授权，不会生效）' : '' }}</small></span><input type="checkbox" class="novel-switch" :checked="settings.ttsPauseOnCall" @change="onTtsSetting('ttsPauseOnCall', ($event.target as HTMLInputElement).checked)"></label>
          <label class="novel-set-row"><span>朗读服务唤醒锁<small class="novel-set-desc">开启朗读的时候启用唤醒锁，有些手机开启唤醒锁会被杀后台</small></span><input type="checkbox" class="novel-switch" :checked="settings.ttsWakeLock" @change="onTtsSetting('ttsWakeLock', ($event.target as HTMLInputElement).checked)"></label>
          <label class="novel-set-row"><span>媒体按钮·上一首|下一首<small class="novel-set-desc">上一段|下一段，双击下一首=下一章</small></span><input type="checkbox" class="novel-switch" :checked="settings.ttsMediaButtons" @change="onTtsSetting('ttsMediaButtons', ($event.target as HTMLInputElement).checked)"></label>
          <label class="novel-set-row"><span>按页朗读<small class="novel-set-desc">及时翻页，翻页时会停顿一下</small></span><input type="checkbox" class="novel-switch" :checked="settings.ttsByPage" @change="onTtsSetting('ttsByPage', ($event.target as HTMLInputElement).checked)"></label>
          <label class="novel-set-row"><span>启用朗读悬浮窗<small class="novel-set-desc">切到其他应用也能暂停/上下段{{ ttsNative && settings.ttsFloating && !ttsOverlayPerm ? '（还没授权）' : '' }}</small></span><input type="checkbox" class="novel-switch" :checked="settings.ttsFloating" @change="onTtsSetting('ttsFloating', ($event.target as HTMLInputElement).checked)"></label>
          <button v-if="ttsNative && settings.ttsFloating && !ttsOverlayPerm" class="novel-btn" @click="openOverlaySettings">去授权悬浮窗</button>
          <button class="novel-set-row novel-set-link" @click="openSystemTtsSettings"><span>系统TTS设置<small class="novel-set-desc">打开系统TTS设置界面</small></span><span aria-hidden="true">›</span></button>
        </section>
        <p class="novel-hint">流式播放（边下边播）仅在线 TTS 源有效，我们没有在线朗读引擎，所以不放这个开关。暂停会停在当前段，继续时从这一段重读（安卓语音引擎没有真暂停）。</p>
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
.novel-bars{position:absolute;inset:0;pointer-events:none;z-index:3}
.novel-topwrap{position:absolute;top:0;padding-top:var(--safe-top,0px);left:0;right:0;pointer-events:auto;background:color-mix(in srgb,var(--novel-bg) 78%,transparent);backdrop-filter:blur(22px) saturate(1.5);-webkit-backdrop-filter:blur(22px) saturate(1.5);box-shadow:0 1px 0 color-mix(in srgb,currentColor 10%,transparent)}
.novel-bar{pointer-events:auto;display:flex;align-items:center;gap:2px;padding:6px 10px}
.novel-bar button{border:0;background:transparent;color:inherit;font-size:14px;display:flex;align-items:center;justify-content:center;gap:5px;padding:8px 7px;flex:none;border-radius:12px;min-width:40px;min-height:40px}
.novel-bar button:disabled{opacity:.35}
.novel-top-title{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:15.5px;padding:0 4px}
.novel-subbar{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:0 16px 8px;font-size:13px}
.novel-subbar>span:first-child{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.novel-source-pill{flex:none;padding:6px 13px;border-radius:999px;background:color-mix(in srgb,var(--primary) 12%,transparent);color:var(--primary);font-weight:600;font-size:12.5px;max-width:46%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.novel-more{position:absolute;right:10px;top:calc(52px + var(--safe-top,0px));display:flex;flex-direction:column;background:color-mix(in srgb,var(--surface,#fff) 88%,transparent);backdrop-filter:blur(20px) saturate(1.5);-webkit-backdrop-filter:blur(20px) saturate(1.5);color:var(--text,#111);border:1px solid color-mix(in srgb,var(--text) 8%,transparent);border-radius:18px;box-shadow:0 14px 36px rgba(0,0,0,.22);padding:6px;z-index:4;min-width:168px}
.novel-more button{text-align:left;justify-content:flex-start;padding:11px 14px;border-radius:12px;font-size:14.5px}
.novel-bar.bottom{position:absolute;left:0;right:0;bottom:0;flex-direction:column;align-items:stretch;gap:4px;padding:12px 16px calc(12px + var(--safe-bottom,0px));background:color-mix(in srgb,var(--novel-bg) 78%,transparent);backdrop-filter:blur(22px) saturate(1.5);-webkit-backdrop-filter:blur(22px) saturate(1.5);border-radius:26px 26px 0 0;box-shadow:0 -1px 0 color-mix(in srgb,currentColor 10%,transparent)}
.novel-progress-row,.novel-bright-row{display:flex;align-items:center;gap:10px}
.novel-progress-row input,.novel-bright-row input{-webkit-appearance:none;appearance:none;flex:1;height:34px;margin:0;background:transparent;cursor:pointer}
.novel-progress-row input::-webkit-slider-runnable-track,.novel-bright-row input::-webkit-slider-runnable-track{height:8px;border-radius:999px;background:color-mix(in srgb,var(--primary) 16%,transparent)}
.novel-progress-row input::-webkit-slider-thumb,.novel-bright-row input::-webkit-slider-thumb{-webkit-appearance:none;width:24px;height:24px;margin-top:-8px;border-radius:50%;background:#fff;border:1px solid color-mix(in srgb,currentColor 12%,transparent);box-shadow:0 2px 8px rgba(0,0,0,.2)}
.novel-progress-row input::-moz-range-track,.novel-bright-row input::-moz-range-track{height:8px;border-radius:999px;background:color-mix(in srgb,var(--primary) 16%,transparent)}
.novel-progress-row input::-moz-range-thumb,.novel-bright-row input::-moz-range-thumb{width:23px;height:23px;border-radius:50%;background:#fff;border:1px solid color-mix(in srgb,currentColor 12%,transparent);box-shadow:0 2px 8px rgba(0,0,0,.2)}
.novel-bright-row{padding:0 44px;opacity:.9}
.novel-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:4px}
.novel-grid button{flex-direction:column;gap:4px;padding:9px 0 7px;font-size:12px;border-radius:16px;min-height:56px}
.novel-grid button.on{color:var(--primary);font-weight:700;background:color-mix(in srgb,var(--primary) 13%,transparent)}
.novel-aa{font-size:19px;line-height:22px;font-weight:600}
.novel-scroll.paged{overflow:hidden;display:flex;flex-direction:column;touch-action:pan-y}
.novel-scroll.paged .novel-head{flex:none;position:static}
.novel-body.paged{flex:1;position:relative;width:100%;box-sizing:border-box;padding:10px 0 44px}
.novel-stage{position:absolute;inset:10px 0 44px;overflow:hidden}
.novel-layer{position:absolute;inset:0;padding:0 var(--novel-margin,18px);background:var(--novel-page-bg,var(--novel-bg));overflow:hidden;will-change:transform;backface-visibility:hidden}
.novel-body.dragging .novel-layer{pointer-events:none}
.novel-boundary{height:100%;display:flex;align-items:center;justify-content:flex-end;text-align:center;opacity:.55;font-size:15px;padding:0 24px}
.novel-curl-shade{position:absolute;top:0;bottom:0;width:72px;pointer-events:none}
.novel-curl-shade.from-right{right:0;background:linear-gradient(to left,rgba(0,0,0,.85),transparent)}
.novel-curl-shade.from-left{left:0;background:linear-gradient(to right,rgba(0,0,0,.85),transparent)}
.novel-bm-preview{font-size:13.5px;color:var(--muted,#888);line-height:1.6;margin:10px 0}
.novel-bm-input{width:100%;box-sizing:border-box;border:0;border-radius:16px;padding:13px 15px;background:color-mix(in srgb,var(--text) 7%,transparent);color:inherit;font-size:15px;min-height:48px}
.novel-bm-actions{display:flex;gap:10px;margin-top:14px}
.novel-bm-actions button{flex:1;padding:13px;border-radius:999px;border:0;background:color-mix(in srgb,var(--text) 8%,transparent);color:inherit;font-size:15px;min-height:48px}
.novel-bm-actions button.primary{background:var(--primary);color:var(--on-primary,#fff);font-weight:700}
.novel-mask{position:absolute;inset:0;background:rgba(0,0,0,.28);display:flex;align-items:flex-end;z-index:7;animation:novel-mask-in .18s ease}
@keyframes novel-mask-in{from{opacity:0}}
.novel-sheet{background:color-mix(in srgb,var(--surface,#fff) 90%,transparent);backdrop-filter:blur(24px) saturate(1.5);-webkit-backdrop-filter:blur(24px) saturate(1.5);color:var(--text,#1c1c1e);width:100%;max-height:68dvh;overflow-y:auto;overscroll-behavior:contain;border-radius:26px 26px 0 0;padding:8px 16px calc(16px + var(--safe-bottom,0px));display:flex;flex-direction:column;gap:10px;box-sizing:border-box;box-shadow:0 -12px 40px rgba(0,0,0,.18);animation:novel-sheet-in .22s ease}
@keyframes novel-sheet-in{from{transform:translateY(28px);opacity:.4}}
.novel-sheet-head{display:flex;align-items:center;justify-content:center;position:relative;padding:12px 0 2px}
.novel-sheet-head::before{content:"";position:absolute;top:2px;left:50%;transform:translateX(-50%);width:40px;height:5px;border-radius:999px;background:color-mix(in srgb,var(--text) 22%,transparent)}
.novel-sheet-head strong{font-size:16px;font-weight:700}
.novel-interface-sheet{max-height:78dvh}
.novel-input{flex:1;min-width:0;border:0;border-radius:16px;padding:13px 15px;font-size:15px;background:color-mix(in srgb,var(--text) 7%,transparent);color:inherit;min-height:48px;box-sizing:border-box}
.novel-hint{font-size:13px;opacity:.65;margin:0}
.novel-hit-list{display:flex;flex-direction:column;overflow-y:auto}
.novel-hit-list button{text-align:left;border:0;background:transparent;color:inherit;padding:11px 4px;font-size:14px;border-bottom:1px solid rgba(128,128,128,.15)}
.novel-replace-row{display:flex;gap:8px}
.novel-rule-row{display:flex;justify-content:space-between;align-items:center;padding:8px 2px;font-size:14px}
.novel-rule-row button{border:0;background:transparent;color:inherit}
.novel-fade-enter-active,.novel-fade-leave-active{transition:opacity .18s}
.novel-fade-enter-from,.novel-fade-leave-to{opacity:0}
.novel-settings-sheet{max-height:84dvh}
.novel-set-card{background:color-mix(in srgb,var(--primary) 6%,var(--surface-2,#eef1f6));border:1px solid color-mix(in srgb,var(--primary) 8%,transparent);border-radius:20px;padding:12px 14px 8px;display:flex;flex-direction:column}
.novel-set-group{margin:0 0 4px;font-size:13px;font-weight:700;color:var(--muted,#8a93a5);letter-spacing:.04em}
.novel-para.tts-current,.novel-line.tts-current{background:color-mix(in srgb,var(--primary,#e5484d) 16%,transparent);border-radius:6px}
.novel-tts-error{color:#d81e3c;font-size:14px;line-height:1.5;margin:0}
.novel-set-desc{display:block;font-size:12.5px;font-weight:400;opacity:.55;margin-top:2px;line-height:1.4}
.novel-set-link{width:100%;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.novel-tts-list{display:flex;flex-direction:column;max-height:180px;overflow-y:auto}
.novel-tts-list button{text-align:left;border:0;background:transparent;color:inherit;padding:12px 10px;font-size:14.5px;border-radius:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-height:46px}
.novel-tts-list button.on{color:var(--primary);font-weight:700;background:color-mix(in srgb,var(--primary) 12%,transparent)}
.novel-tts-controls{display:flex;gap:8px;flex-wrap:wrap;justify-content:center;padding:6px 0 2px}
.novel-set-row{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:10px 0;font-size:15px;min-height:48px;box-sizing:border-box}
.novel-set-card .novel-set-row+.novel-set-row,.novel-set-card .novel-set-row+.novel-slider-row,.novel-set-card .novel-slider-row+.novel-set-row,.novel-set-card .novel-slider-row+.novel-slider-row{border-top:1px solid color-mix(in srgb,var(--text) 8%,transparent)}
.novel-slider-row{display:flex;flex-direction:column;padding:8px 0 4px;font-size:15px}
.novel-slider-row span{display:flex;justify-content:space-between;align-items:baseline}
.novel-slider-row b{color:var(--primary);font-weight:700;font-variant-numeric:tabular-nums}
.novel-slider-row input[type=range]{-webkit-appearance:none;appearance:none;width:100%;height:34px;margin:0;background:transparent;cursor:pointer}
.novel-slider-row input[type=range]::-webkit-slider-runnable-track{height:6px;border-radius:999px;background:linear-gradient(to right,var(--primary) var(--fill,50%),color-mix(in srgb,var(--text) 14%,transparent) var(--fill,50%))}
.novel-slider-row input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:24px;height:24px;margin-top:-9px;border-radius:50%;background:#fff;border:1px solid color-mix(in srgb,var(--text) 10%,transparent);box-shadow:0 2px 8px rgba(0,0,0,.18)}
.novel-slider-row input[type=range]::-moz-range-track{height:6px;border-radius:999px;background:color-mix(in srgb,var(--text) 14%,transparent)}
.novel-slider-row input[type=range]::-moz-range-progress{height:6px;border-radius:999px;background:var(--primary)}
.novel-slider-row input[type=range]::-moz-range-thumb{width:23px;height:23px;border-radius:50%;background:#fff;border:1px solid color-mix(in srgb,var(--text) 10%,transparent);box-shadow:0 2px 8px rgba(0,0,0,.18)}
.novel-switch{appearance:none;-webkit-appearance:none;width:46px;height:28px;border-radius:999px;background:color-mix(in srgb,var(--text) 18%,transparent);position:relative;flex:none;cursor:pointer;transition:background .18s;margin:0}
.novel-switch::after{content:"";position:absolute;top:3px;left:3px;width:22px;height:22px;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.25);transition:left .18s}
.novel-switch:checked{background:var(--primary)}
.novel-switch:checked::after{left:21px}
.novel-seg{display:flex;gap:2px;flex:1;max-width:62%;padding:3px;border-radius:999px;background:color-mix(in srgb,var(--text) 7%,transparent)}
.novel-seg button{flex:1;border:0;background:transparent;color:var(--text-2,inherit);border-radius:999px;padding:8px 6px;font-size:13px;white-space:nowrap;min-height:36px}
.novel-seg button.on{background:var(--primary);color:var(--on-primary,#fff);font-weight:700;box-shadow:var(--primary-shadow,none)}
</style>
