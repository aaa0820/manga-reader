<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { Chapter } from "../types";
import Icon from "../components/Icon.vue";
import { getSource } from "../sources";
import { getProgress, setProgress } from "../store";
import { registerBackHandler } from "../back";
import { novelSettings as settings, novelTheme, updateNovelSettings, NOVEL_BGS } from "../novelSettings";
import NovelReaderSettings from "../components/NovelReaderSettings.vue";
import SourceSwitchSheet from "../components/SourceSwitchSheet.vue";
import type { SwitchOutcome } from "../switchSource";

const props = defineProps<{ sourceId: string; mangaId: string; mangaTitle: string; chapter: Chapter; chapters: Chapter[]; coverUrl?: string }>();
const emit = defineEmits<{ back: []; changeChapter: [chapter: Chapter]; switchSource: [outcome: SwitchOutcome] }>();
const theme = computed(() => novelTheme());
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

/* 替换规则（本机全局，显示时应用） */
interface Rule { from: string; to: string }
const rules = ref<Rule[]>((() => { try { return JSON.parse(localStorage.getItem("manga-reader:novel-replace") ?? "[]"); } catch { return []; } })());
const ruleFrom = ref(""); const ruleTo = ref("");
function saveRules() { try { localStorage.setItem("manga-reader:novel-replace", JSON.stringify(rules.value)); } catch {} }
function addRule() { if (!ruleFrom.value) return; rules.value = [...rules.value, { from: ruleFrom.value, to: ruleTo.value }]; saveRules(); ruleFrom.value = ""; ruleTo.value = ""; showToast("替换规则已添加"); }
function delRule(i: number) { rules.value = rules.value.filter((_, j) => j !== i); saveRules(); }
const displayParas = computed(() => paragraphs.value.map(p => rules.value.reduce((t, r) => r.from ? t.split(r.from).join(r.to) : t, p)));

/* 章节缓存（下载=缓存正文，目录云图标=未缓存） */
const cacheKey = (cid: string) => `manga-reader:novel-cache:${props.sourceId}:${props.mangaId}:${cid}`;
const cachedIds = ref<Set<string>>(new Set());
function refreshCached() {
  const s = new Set<string>();
  for (const c of props.chapters) { try { if (localStorage.getItem(cacheKey(c.id))) s.add(c.id); } catch {} }
  cachedIds.value = s;
}
function cacheCurrent() {
  try { localStorage.setItem(cacheKey(props.chapter.id), JSON.stringify(paragraphs.value)); refreshCached(); showToast("本章已缓存，可离线看"); }
  catch { showToast("缓存空间不足"); }
}

/* 真断行分页（照 Legado ChapterProvider 思路）：canvas 逐字测宽 -> 行 -> 按行高装页，
   段落可跨页拆分，不切半行、不留半页空白 */
interface NovelLine { para: number; text: string; first: boolean; last: boolean }
const measureCtx = document.createElement("canvas").getContext("2d")!;
function wrapPara(text: string, para: number, width: number): NovelLine[] {
  const fs = settings.fontSize;
  measureCtx.font = `${settings.fontWeight} ${fs}px sans-serif`;
  const indentW = settings.indent ? fs * 2 : 0;
  const lines: NovelLine[] = [];
  let line = "", lineW = 0, first = true;
  const limit = () => width - (first ? indentW : 0);
  for (const ch of text) {
    const w = measureCtx.measureText(ch).width + settings.letterSpacing;
    // 标点不落行首：超宽也挂在本行末尾，靠两端对齐压缩
    if (line && lineW + w > limit() && !"，。、；：？！）】」』…·,.!?;:%".includes(ch)) {
      lines.push({ para, text: line, first, last: false });
      line = ""; lineW = 0; first = false;
    }
    line += ch; lineW += w;
  }
  if (line || !lines.length) lines.push({ para, text: line, first, last: true });
  else lines[lines.length - 1].last = true;
  return lines;
}
const pages = computed<NovelLine[][]>(() => {
  const width = Math.min(viewport.value.w, 720) - 36;
  const linePx = settings.fontSize * settings.lineHeight;
  const gapPx = settings.paraGap * settings.fontSize;
  // 预留：页眉约46 + 页脚约34 + 上下呼吸
  const pageH = Math.max(linePx * 8, viewport.value.h - 96);
  const titleH = settings.fontSize * 1.3 * 1.4 + settings.fontSize * 1.1;
  const out: NovelLine[][] = []; let cur: NovelLine[] = [], used = titleH;
  displayParas.value.forEach((text, i) => {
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
  loading.value = true; error.value = ""; paragraphs.value = []; stopTts(); stopAuto();
  try {
    let paras: string[] | null = null;
    if (!force) { try { const c = localStorage.getItem(cacheKey(props.chapter.id)); if (c) paras = JSON.parse(c); } catch {} }
    if (!paras) {
      const source = getSource(props.sourceId);
      if (!source.chapterText) throw new Error("这个源不支持小说正文");
      paras = (await source.chapterText(props.chapter.id, props.mangaId)).paragraphs;
    }
    paragraphs.value = paras;
    const saved = getProgress(props.sourceId, props.mangaId);
    // 从下一章往回翻进本章：落到最后一页（Legado 行为），用 sessionStorage 标记跨组件重建
    let wantEnd = false;
    try {
      const k = `novel-pending-end:${props.sourceId}:${props.mangaId}:${props.chapter.id}`;
      wantEnd = sessionStorage.getItem(k) === "1"; sessionStorage.removeItem(k);
    } catch {}
    const para = wantEnd ? paras.length - 1
      : saved?.chapterId === props.chapter.id ? Math.min(saved.pageIndex, paras.length - 1) : 0;
    currentPara.value = Math.max(0, para);
    pageIndex.value = pageOfPara(currentPara.value);
    saveProgress(currentPara.value); refreshCached();
    await nextTick();
    if (settings.mode === "scroll" && currentPara.value > 0) paraEls.value[currentPara.value]?.scrollIntoView({ block: "start" });
    else scrollEl.value?.scrollTo(0, 0);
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
  const target = commit ? (dir > 0 ? -W : W) : 0;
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
  activeDir.value = dir; dragX.value = dir > 0 ? -0.5 : 0.5; phase.value = "drag";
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
    if (anim === "simulation") {
      const pr = dragProgress.value;
      const moving = dir > 0 ? rel === 0 : rel === -1;
      if (moving) {
        // 卷页近似：绕远离拖动方向的竖轴倾斜 + 透视，配合层内渐变阴影
        extra = ` perspective(1100px) rotateY(${dir > 0 ? -pr * 16 : pr * 16}deg)`;
        origin = dir > 0 ? "left center" : "right center";
        shadow = dir > 0 ? "-22px 0 36px rgba(0,0,0,.35)" : "22px 0 36px rgba(0,0,0,.35)";
      }
    }
  }
  return {
    transform: `translate3d(${x}px,0,0)${extra}`,
    transformOrigin: origin,
    zIndex: String(z),
    boxShadow: shadow,
    transition: trans,
    visibility: dir === 0 && rel !== 0 ? "hidden" : "visible",
  };
}
/** 仿真/覆盖时移动层内的渐变阴影强度（拖得越远越深） */
const curlShade = computed(() => {
  if (settings.animation === "slide" || settings.animation === "none" || !activeDir.value) return 0;
  return (settings.animation === "simulation" ? 0.34 : 0.16) * dragProgress.value;
});
const linesOf = (idx: number) => pages.value[idx] ?? [];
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
  if (showToc.value || showInterface.value || showSettings.value || showSearch.value || showReplace.value || showSwitch.value) return;
  const x = e.clientX / window.innerWidth;
  if (settings.clickTurn && settings.mode === "page" && x < 0.3) turnPage(-1);
  else if (settings.clickTurn && settings.mode === "page" && x > 0.7) turnPage(1);
  else showBars.value = !showBars.value;
}
function goChapter(c: Chapter) { showToc.value = false; showBars.value = false; if (c.id !== props.chapter.id) emit("changeChapter", c); }

/* 目录 */
const tocQuery = ref(""); const tocListEl = ref<HTMLElement | null>(null);
const tocChapters = computed(() => props.chapters.map((c, i) => ({ c, i })).filter(({ c }) => !tocQuery.value || c.title.includes(tocQuery.value)));
function tocJump(dir: 1 | -1) {
  const el = tocListEl.value; if (!el) return;
  el.scrollBy({ top: dir * el.clientHeight * 0.8, behavior: "smooth" });
}
watch(showToc, async v => {
  if (!v) return; refreshCached(); await nextTick();
  tocListEl.value?.querySelector(".current")?.scrollIntoView({ block: "center" });
});

/* 本章搜索 */
const searchKw = ref(""); const searchHits = computed(() =>
  searchKw.value ? displayParas.value.map((p, i) => p.includes(searchKw.value) ? i : -1).filter(i => i >= 0) : []);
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

/* 朗读：系统语音合成，没有就明说 */
const ttsOn = ref(false);
function stopTts() { ttsOn.value = false; try { window.speechSynthesis?.cancel(); } catch {} }
function toggleTts() {
  if (ttsOn.value) { stopTts(); return; }
  if (!("speechSynthesis" in window)) { showToast("当前环境不支持朗读（无系统语音合成）"); return; }
  const text = displayParas.value.slice(currentPara.value).join("\n").slice(0, 8000);
  if (!text) return;
  const u = new SpeechSynthesisUtterance(text); u.lang = "zh-CN";
  u.onend = () => ttsOn.value = false; u.onerror = () => ttsOn.value = false;
  window.speechSynthesis.cancel(); window.speechSynthesis.speak(u); ttsOn.value = true;
  showToast("朗读中，再点一次停止");
}

/* 夜间 */
let prevBg = "";
function toggleNight() {
  const night = NOVEL_BGS[3].bg;
  if (settings.bg === night) updateNovelSettings({ bg: prevBg || NOVEL_BGS[0].bg });
  else { prevBg = settings.bg; updateNovelSettings({ bg: night }); }
}
async function copyChapter() {
  showMore.value = false;
  try { await navigator.clipboard.writeText(displayParas.value.join("\n\n")); showToast("本章文字已复制"); }
  catch { showToast("复制失败"); }
}


/* 阅读设置页真开关：常亮/音量键/滑动阈值/方向 */
let wakeLock: { release: () => Promise<void> } | null = null;
async function applyKeepAwake() {
  try {
    if (settings.keepAwake && !wakeLock) wakeLock = await (navigator as any).wakeLock?.request("screen") ?? null;
    if (!settings.keepAwake && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { wakeLock = null; }
}
function onVisibility() { if (document.visibilityState === "visible") void applyKeepAwake(); }
watch(() => settings.keepAwake, () => void applyKeepAwake());
function onKeydown(e: KeyboardEvent) {
  if (!settings.volumeKeys || showInterface.value || showSettings.value || showToc.value) return;
  const k = e.key;
  if (k === "VolumeDown" || k === "AudioVolumeDown") { e.preventDefault(); settings.mode === "page" ? turnPage(1) : scrollEl.value?.scrollBy(0, window.innerHeight * 0.85); }
  else if (k === "VolumeUp" || k === "AudioVolumeUp") { e.preventDefault(); settings.mode === "page" ? turnPage(-1) : scrollEl.value?.scrollBy(0, -window.innerHeight * 0.85); }
}
let touchX = 0, touchY = 0, swipeAt = 0;
let dragLocked = false, dragAborted = false, touchId = -1;
let velSamples: { t: number; x: number }[] = [];
const anySheetOpen = () => showBars.value || showToc.value || showInterface.value || showSettings.value || showSearch.value || showReplace.value || showSwitch.value;
function onTouchStart(e: TouchEvent) {
  if (e.touches.length !== 1 || phase.value === "settle") { dragAborted = true; return; }
  const t = e.touches[0];
  touchId = t.identifier; touchX = t.clientX; touchY = t.clientY;
  dragLocked = false; dragAborted = false;
  velSamples = [{ t: performance.now(), x: t.clientX }];
}
function onTouchMove(e: TouchEvent) {
  if (settings.mode !== "page" || anySheetOpen() || dragAborted || phase.value === "settle") return;
  const t = [...e.touches].find(x => x.identifier === touchId) ?? e.touches[0];
  if (!t) return;
  const rawDx = t.clientX - touchX, dy = t.clientY - touchY;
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
    if (showInterface.value || showSettings.value || showSearch.value || showReplace.value || showMore.value) {
      showInterface.value = showSettings.value = showSearch.value = showReplace.value = showMore.value = false; return true;
    }
    if (showBars.value) { showBars.value = false; return true; }
    return false;
  });
  window.addEventListener("keydown", onKeydown); window.addEventListener("resize", onResize); tickClock(); clockTimer=setInterval(tickClock,30000);
  document.addEventListener("visibilitychange", onVisibility);
  void applyKeepAwake();
  void load();
});
onBeforeUnmount(() => { unregisterBack?.(); clearTimeout(saveTimer); clearTimeout(settleTimer); stopAuto(); stopTts(); window.removeEventListener("keydown", onKeydown); window.removeEventListener("resize", onResize); clearInterval(clockTimer); document.removeEventListener("visibilitychange", onVisibility); void wakeLock?.release().catch(() => {}); wakeLock = null; try { (screen.orientation as any)?.unlock?.(); } catch {} });
</script>

<template>
  <div class="novel-reader" :style="{ background: theme.bg, color: theme.fg, '--novel-bg': theme.bg, '--novel-anim-ms': animMs + 'ms' }">
    <div ref="scrollEl" class="novel-scroll" :class="{ paged: settings.mode === 'page' }" @scroll="onScroll" @click="onTap" @touchstart.passive="onTouchStart" @touchmove="onTouchMove" @touchend.passive="onTouchEnd" @touchcancel.passive="onTouchCancel">
      <div class="novel-head"><span>{{ chapter.title }}</span><span>{{ clock }}</span></div>
      <div class="novel-body" :class="{ paged: settings.mode === 'page', dragging: phase !== 'idle' }" :style="{ fontSize: settings.fontSize + 'px', lineHeight: settings.lineHeight, letterSpacing: settings.letterSpacing + 'px', fontWeight: settings.fontWeight, userSelect: settings.longPressSelect && phase === 'idle' ? 'text' : 'none' }">
        <h1 v-if="settings.mode === 'scroll'" class="novel-ch-title">{{ chapter.title }}</h1>
        <p v-if="loading" class="novel-state">加载中…</p>
        <div v-else-if="error" class="novel-state"><p>{{ error }}</p><button class="novel-btn" @click.stop="load(true)">重试</button></div>
        <template v-else-if="settings.mode === 'scroll'">
          <p v-for="(p, i) in displayParas" :key="i" :ref="el => { if (el) paraEls[i] = el as HTMLElement; }"
            class="novel-para" :style="{ marginBottom: settings.paraGap + 'em', textIndent: settings.indent ? '2em' : '0', textAlign: settings.justify ? 'justify' : 'left' }">{{ p }}</p>
          <div class="novel-end">
            <button v-if="prevChapter" class="novel-btn" @click.stop="goChapter(prevChapter)">上一章</button>
            <button v-if="nextChapter" class="novel-btn primary" @click.stop="goChapter(nextChapter)">下一章</button>
            <span v-else>已经是最后一章</span>
          </div>
        </template>
        <div v-else class="novel-stage">
          <div v-for="rel in ([-1, 0, 1] as const)" :key="rel" class="novel-layer" :style="layerStyle(rel)">
            <template v-if="pageIndex + rel >= 0 && pageIndex + rel < pages.length">
              <h1 v-if="pageIndex + rel === 0" class="novel-ch-title">{{ chapter.title }}</h1>
              <div v-for="(ln, i) in linesOf(pageIndex + rel)" :key="i" class="novel-line"
                :style="{ height: settings.fontSize * settings.lineHeight + 'px', marginBottom: ln.last ? settings.paraGap + 'em' : '0', paddingLeft: ln.first && settings.indent ? '2em' : '0', textAlign: settings.justify && !ln.last ? 'justify' : 'left', textAlignLast: settings.justify && !ln.last ? 'justify' : 'left' }">{{ ln.text }}</div>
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
    <div class="novel-foot"><span>{{ progressPct }}%</span>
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
          <div v-if="settings.showSubbar" class="novel-subbar"><span>{{ chapter.title }}</span><span class="novel-source-pill">{{ sourceName }}</span></div>
          <div v-if="showMore" class="novel-more">
            <button @click="copyChapter">复制本章文字</button>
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
            <button :class="{ on: settings.bg === NOVEL_BGS[3].bg }" @click="toggleNight"><Icon name="moon" :size="22" />夜间</button>
            <button @click="showToc = true"><Icon name="toc" :size="22" />目录</button>
            <button :class="{ on: ttsOn }" @click="toggleTts"><Icon name="headphones" :size="22" />朗读</button>
            <button @click="showInterface = true"><span class="novel-aa">Aa</span>界面</button>
            <button @click="showSettings = true"><Icon name="settings" :size="22" />设置</button>
          </div>
        </div>
      </div>
    </Transition>

    <div v-if="showToc" class="novel-toc-page">
      <div class="novel-toc-head">
        <button aria-label="返回" @click="showToc = false"><Icon name="back" :size="22" /></button>
        <strong>目录</strong><span class="spacer"></span>
        <span class="novel-toc-count">共 {{ chapters.length }} 章</span>
      </div>
      <div class="novel-toc-search"><Icon name="search" :size="18" />
        <input v-model="tocQuery" placeholder="搜索" aria-label="搜索目录"></div>
      <div class="novel-toc-tab"><span class="on">目录</span></div>
      <div ref="tocListEl" class="novel-toc-list">
        <button v-for="{ c, i } in tocChapters" :key="c.id"
          :class="{ current: c.id === chapter.id, read: i < chapterIdx }" @click="goChapter(c)">
          <span class="novel-toc-title">{{ c.title }}</span>
          <Icon v-if="c.id === chapter.id" name="check" :size="19" />
          <Icon v-else-if="!cachedIds.has(c.id)" name="cloud" :size="19" />
        </button>
        <p v-if="!tocChapters.length" class="novel-state">没找到章节</p>
      </div>
      <div class="novel-toc-foot">
        <span class="novel-toc-cur">{{ chapter.title }}({{ chapterIdx + 1 }}/{{ chapters.length }})</span>
        <button aria-label="向上翻目录" @click="tocJump(-1)"><Icon name="chevronUp" :size="20" /></button>
        <button aria-label="向下翻目录" @click="tocJump(1)"><Icon name="chevronDown" :size="20" /></button>
      </div>
    </div>

    <div v-if="showInterface" class="novel-mask" @click.self="showInterface = false">
      <div class="novel-sheet"><NovelReaderSettings /></div>
    </div>
    <div v-if="showSettings" class="novel-mask" @click.self="showSettings = false">
      <div class="novel-sheet novel-settings-sheet">
        <strong>阅读设置</strong>
        <div class="novel-set-row"><span>屏幕方向</span><div class="novel-seg">
          <button :class="{ on: settings.orientation === 'auto' }" @click="setOrientation('auto')">跟随系统</button>
          <button :class="{ on: settings.orientation === 'portrait' }" @click="setOrientation('portrait')">竖屏</button>
          <button :class="{ on: settings.orientation === 'landscape' }" @click="setOrientation('landscape')">横屏</button>
        </div></div>
        <label class="novel-set-row"><span>保持常亮</span><input type="checkbox" class="novel-switch" :checked="settings.keepAwake" @change="updateNovelSettings({ keepAwake: ($event.target as HTMLInputElement).checked })"></label>
        <label class="novel-set-row"><span>文字两端对齐</span><input type="checkbox" class="novel-switch" :checked="settings.justify" @change="updateNovelSettings({ justify: ($event.target as HTMLInputElement).checked })"></label>
        <label class="novel-set-row"><span>音量键翻页</span><input type="checkbox" class="novel-switch" :checked="settings.volumeKeys" @change="updateNovelSettings({ volumeKeys: ($event.target as HTMLInputElement).checked })"></label>
        <label class="novel-set-row"><span>点击两侧翻页</span><input type="checkbox" class="novel-switch" :checked="settings.clickTurn" @change="updateNovelSettings({ clickTurn: ($event.target as HTMLInputElement).checked })"></label>
        <div class="novel-set-row"><span>滑动翻页阈值 {{ settings.swipeThreshold }}px</span><input type="range" min="10" max="80" step="1" :value="settings.swipeThreshold" aria-label="滑动翻页阈值" @input="updateNovelSettings({ swipeThreshold: Number(($event.target as HTMLInputElement).value) })"></div>
        <div class="novel-set-row"><span>菜单不透明度 {{ settings.menuOpacity }}%</span><input type="range" min="60" max="100" step="5" :value="settings.menuOpacity" aria-label="菜单不透明度" @input="updateNovelSettings({ menuOpacity: Number(($event.target as HTMLInputElement).value) })"></div>
        <label class="novel-set-row"><span>长按选择文本</span><input type="checkbox" class="novel-switch" :checked="settings.longPressSelect" @change="updateNovelSettings({ longPressSelect: ($event.target as HTMLInputElement).checked })"></label>
        <label class="novel-set-row"><span>显示亮度调节控件</span><input type="checkbox" class="novel-switch" :checked="settings.showBrightness" @change="updateNovelSettings({ showBrightness: ($event.target as HTMLInputElement).checked })"></label>
        <div class="novel-set-row"><span>自动阅读速度 {{ settings.autoSpeed }}</span><input type="range" min="10" max="120" step="5" :value="settings.autoSpeed" aria-label="自动阅读速度" @input="updateNovelSettings({ autoSpeed: Number(($event.target as HTMLInputElement).value) })"></div>
        <label class="novel-set-row"><span>显示顶部章节/书源栏</span><input type="checkbox" class="novel-switch" :checked="settings.showSubbar" @change="updateNovelSettings({ showSubbar: ($event.target as HTMLInputElement).checked })"></label>
      </div>
    </div>
    <div v-if="showSearch" class="novel-mask" @click.self="showSearch = false">
      <div class="novel-sheet">
        <strong>本章搜索</strong>
        <input v-model="searchKw" class="novel-input" placeholder="输入关键词" aria-label="本章搜索">
        <p v-if="searchKw" class="novel-hint">命中 {{ searchHits.length }} 段，点一条跳过去</p>
        <div class="novel-hit-list">
          <button v-for="i in searchHits.slice(0, 30)" :key="i" @click="jumpHit(i)">{{ displayParas[i].slice(0, 60) }}…</button>
        </div>
      </div>
    </div>
    <div v-if="showReplace" class="novel-mask" @click.self="showReplace = false">
      <div class="novel-sheet">
        <strong>替换</strong>
        <p class="novel-hint">把正文里的词换掉显示（只改显示，不改源站原文），规则存本机。</p>
        <div class="novel-replace-row">
          <input v-model="ruleFrom" class="novel-input" placeholder="原文" aria-label="替换原文">
          <input v-model="ruleTo" class="novel-input" placeholder="换成" aria-label="替换为">
          <button class="novel-btn primary" @click="addRule">添加</button>
        </div>
        <div v-for="(r, i) in rules" :key="i" class="novel-rule-row">
          <span>{{ r.from }} → {{ r.to || "（删掉）" }}</span>
          <button aria-label="删除规则" @click="delRule(i)"><Icon name="trash" :size="17" /></button>
        </div>
      </div>
    </div>
    <SourceSwitchSheet v-if="showSwitch" :current-source-id="props.sourceId" :manga-id="props.mangaId"
      :title="props.mangaTitle" :hint="{ title: props.chapter.title, index: chapterIdx, total: props.chapters.length, pageIndex: currentPara }"
      @close="showSwitch = false" @switched="o => { showSwitch = false; emit('switchSource', o); }" />
    <div v-if="toast" class="app-toast">{{ toast }}</div>
  </div>
</template>

<style scoped>
.novel-reader{position:fixed;inset:0;z-index:40}
.novel-scroll{height:100%;overflow-y:auto;-webkit-overflow-scrolling:touch}
.novel-foot span{opacity:.55}
.novel-head{position:sticky;top:0;z-index:1;display:flex;justify-content:space-between;gap:16px;padding:calc(8px + var(--safe-top,0px)) 18px 6px;font-size:12px;opacity:.55;background:var(--novel-bg)}
.novel-head span:first-child{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.novel-body{max-width:720px;margin:0 auto;padding:14px 18px 64px}
.novel-body.paged{padding-top:10px}
.novel-line{white-space:nowrap;overflow:hidden}
.novel-ch-title{font-size:1.3em;line-height:1.4;margin:0 0 1.1em;font-weight:700}
.novel-para{margin:0;text-align:justify;word-break:break-word}
.novel-state{text-align:center;padding:40px 0;opacity:.75}
.novel-end{display:flex;gap:12px;justify-content:center;padding:28px 0 10px}
.novel-btn{border:1px solid currentColor;background:transparent;color:inherit;border-radius:999px;padding:10px 22px;font-size:15px}
.novel-btn.primary{font-weight:700}
.novel-shade{position:absolute;inset:0;background:#000;pointer-events:none;z-index:2}
.novel-foot{position:absolute;left:0;right:0;bottom:0;padding:8px 18px calc(8px + var(--safe-bottom,0px));background:var(--novel-bg);display:flex;justify-content:space-between;gap:12px;font-size:11px;pointer-events:none;white-space:nowrap;overflow:hidden}
.novel-bars{position:absolute;inset:0;pointer-events:none;z-index:3}
.novel-topwrap{position:absolute;top:0;padding-top:var(--safe-top,0px);left:0;right:0;pointer-events:auto;background:var(--novel-bg);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);box-shadow:0 1px 0 rgba(128,128,128,.18)}
.novel-bar{pointer-events:auto;display:flex;align-items:center;gap:2px;padding:6px 10px}
.novel-bar button{border:0;background:transparent;color:inherit;font-size:14px;display:flex;align-items:center;gap:5px;padding:7px 6px;flex:none}
.novel-bar button:disabled{opacity:.35}
.novel-top-title{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:15.5px;padding:0 4px}
.novel-subbar{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:0 16px 8px;font-size:13px}
.novel-subbar>span:first-child{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.novel-source-pill{flex:none;padding:5px 12px;border-radius:999px;background:color-mix(in srgb,currentColor 9%,transparent);font-size:12.5px}
.novel-more{position:absolute;right:10px;top:calc(48px + var(--safe-top,0px));display:flex;flex-direction:column;background:var(--surface,#fff);color:var(--text,#111);border-radius:14px;box-shadow:0 10px 30px rgba(0,0,0,.2);padding:6px;z-index:4}
.novel-more button{text-align:left;padding:10px 14px;border-radius:10px}
.novel-bar.bottom{position:absolute;left:0;right:0;bottom:0;flex-direction:column;align-items:stretch;gap:6px;padding:10px 16px calc(10px + var(--safe-bottom,0px));background:var(--novel-bg);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);border-radius:22px 22px 0 0;box-shadow:0 -1px 0 rgba(128,128,128,.18)}
.novel-progress-row,.novel-bright-row{display:flex;align-items:center;gap:10px}
.novel-progress-row input,.novel-bright-row input{flex:1;accent-color:var(--primary,#e5484d);height:26px;border-radius:999px;background:color-mix(in srgb,var(--primary,#e5484d) 12%,transparent);padding:0 10px;box-sizing:border-box}
.novel-bright-row{padding:0 44px;opacity:.9}
.novel-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:2px}
.novel-grid button{flex-direction:column;gap:3px;padding:6px 0;font-size:12px;border-radius:14px}
.novel-grid button.on{color:var(--primary,#e5484d);font-weight:700}
.novel-aa{font-size:19px;line-height:22px;font-weight:600}
.novel-scroll.paged{overflow:hidden;display:flex;flex-direction:column;touch-action:pan-y}
.novel-scroll.paged .novel-head{flex:none;position:static}
.novel-body.paged{flex:1;position:relative;width:100%;box-sizing:border-box;padding:10px 0 44px}
.novel-stage{position:absolute;inset:10px 0 44px;overflow:hidden}
.novel-layer{position:absolute;inset:0;padding:0 18px;background:var(--novel-bg);overflow:hidden;will-change:transform;backface-visibility:hidden}
.novel-body.dragging .novel-layer{pointer-events:none}
.novel-boundary{height:100%;display:flex;align-items:center;justify-content:flex-end;text-align:center;opacity:.55;font-size:15px;padding:0 24px}
.novel-curl-shade{position:absolute;top:0;bottom:0;width:72px;pointer-events:none}
.novel-curl-shade.from-right{right:0;background:linear-gradient(to left,rgba(0,0,0,.85),transparent)}
.novel-curl-shade.from-left{left:0;background:linear-gradient(to right,rgba(0,0,0,.85),transparent)}
.novel-toc-page{position:absolute;inset:0;z-index:6;background:var(--bg,#f6f6f6);color:var(--text,#111);display:flex;flex-direction:column}
.novel-toc-head{display:flex;align-items:center;gap:12px;padding:calc(12px + var(--safe-top,0px)) 16px 12px;font-size:17px}
.novel-toc-head button{border:0;background:transparent;color:inherit;display:flex}
.novel-toc-head .spacer{flex:1}
.novel-toc-count{font-size:13px;color:var(--muted,#888)}
.novel-toc-search{margin:0 16px;display:flex;align-items:center;gap:8px;background:var(--surface,#fff);border-radius:14px;padding:11px 14px;color:var(--muted,#888)}
.novel-toc-search input{flex:1;border:0;background:transparent;color:var(--text,#111);font-size:15px;outline:none;min-width:0}
.novel-toc-tab{margin:12px 16px 0;background:var(--surface,#fff);border-radius:14px;padding:5px;display:flex}
.novel-toc-tab .on{flex:1;text-align:center;padding:9px;border-radius:10px;background:color-mix(in srgb,var(--primary,#e5484d) 14%,transparent);color:var(--primary,#e5484d);font-weight:700}
.novel-toc-list{flex:1;overflow-y:auto;margin-top:10px}
.novel-toc-list button{display:flex;align-items:center;gap:10px;width:100%;text-align:left;border:0;background:transparent;color:inherit;padding:15px 18px;font-size:15px}
.novel-toc-title{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.novel-toc-list button.current{background:color-mix(in srgb,var(--primary,#e5484d) 13%,transparent);color:var(--primary,#e5484d);font-weight:700}
.novel-toc-list button.read{opacity:.45}
.novel-toc-foot{display:flex;gap:10px;align-items:center;padding:10px 16px calc(12px + var(--safe-bottom,0px))}
.novel-toc-cur{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;background:var(--surface,#fff);border-radius:14px;padding:14px;font-size:14px}
.novel-toc-foot button{width:52px;height:48px;border:0;border-radius:14px;background:var(--surface,#fff);color:inherit;display:flex;align-items:center;justify-content:center}
.novel-mask{position:absolute;inset:0;background:rgba(0,0,0,.18);display:flex;align-items:flex-end;z-index:7}
.novel-sheet{background:var(--surface,#fff);color:var(--text,#1c1c1e);width:100%;max-height:62dvh;overflow-y:auto;border-radius:20px 20px 0 0;padding:12px 14px calc(14px + var(--safe-bottom,0px));display:flex;flex-direction:column;gap:10px;box-sizing:border-box}
.novel-input{flex:1;min-width:0;border:1px solid rgba(128,128,128,.35);border-radius:12px;padding:11px 13px;font-size:15px;background:transparent;color:inherit}
.novel-hint{font-size:13px;opacity:.65;margin:0}
.novel-hit-list{display:flex;flex-direction:column;overflow-y:auto}
.novel-hit-list button{text-align:left;border:0;background:transparent;color:inherit;padding:11px 4px;font-size:14px;border-bottom:1px solid rgba(128,128,128,.15)}
.novel-replace-row{display:flex;gap:8px}
.novel-rule-row{display:flex;justify-content:space-between;align-items:center;padding:8px 2px;font-size:14px}
.novel-rule-row button{border:0;background:transparent;color:inherit}
.novel-fade-enter-active,.novel-fade-leave-active{transition:opacity .18s}
.novel-fade-enter-from,.novel-fade-leave-to{opacity:0}
.novel-settings-sheet{max-height:82dvh}
.novel-set-row{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:11px 2px;font-size:15px;border-bottom:1px solid rgba(128,128,128,.12)}
.novel-set-row input[type=range]{flex:1;max-width:55%;accent-color:var(--primary,#e5484d)}
.novel-switch{appearance:none;width:50px;height:30px;border-radius:999px;background:rgba(128,128,128,.35);position:relative;flex:none;cursor:pointer;transition:background .18s}
.novel-switch::after{content:"";position:absolute;top:3px;left:3px;width:24px;height:24px;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.25);transition:left .18s}
.novel-switch:checked{background:var(--primary,#e5484d)}
.novel-switch:checked::after{left:23px}
.novel-seg{display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end}
.novel-seg button{border:0;background:rgba(128,128,128,.12);color:inherit;border-radius:999px;padding:7px 12px;font-size:13px}
.novel-seg button.on{background:var(--primary,#e5484d);color:#fff;font-weight:700}
</style>
