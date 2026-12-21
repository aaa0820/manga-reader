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
const showBars = ref(false); const showToc = ref(false); const showSettings = ref(false);
const showSearch = ref(false); const showReplace = ref(false); const showSwitch = ref(false); const showMore = ref(false);
const scrollEl = ref<HTMLElement | null>(null); const paraEls = ref<HTMLElement[]>([]);
const currentPara = ref(0); const pageIndex = ref(0); const turnDir = ref(1);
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

const pages = computed<number[][]>(() => {
  const charsPerLine = Math.max(10, Math.floor((window.innerWidth - 48) / (settings.fontSize + settings.letterSpacing)));
  const lines = Math.max(8, Math.floor((window.innerHeight - 170) / (settings.fontSize * settings.lineHeight)));
  const budget = charsPerLine * lines; const out: number[][] = []; let cur: number[] = [], used = 0;
  displayParas.value.forEach((p, i) => {
    const cost = Math.ceil(p.length / charsPerLine) * charsPerLine + charsPerLine;
    if (cur.length && used + cost > budget) { out.push(cur); cur = []; used = 0; }
    cur.push(i); used += cost;
  });
  if (cur.length) out.push(cur);
  return out.length ? out : [[]];
});
const pageParas = computed(() => pages.value[pageIndex.value] ?? []);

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
    const para = saved?.chapterId === props.chapter.id ? Math.min(saved.pageIndex, paras.length - 1) : 0;
    currentPara.value = Math.max(0, para);
    pageIndex.value = Math.max(0, pages.value.findIndex(pg => pg.includes(currentPara.value)));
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
function turnPage(dir: 1 | -1) {
  turnDir.value = dir;
  const next = pageIndex.value + dir;
  if (next < 0) { if (prevChapter.value) emit("changeChapter", prevChapter.value); return; }
  if (next >= pages.value.length) { if (nextChapter.value) emit("changeChapter", nextChapter.value); return; }
  pageIndex.value = next; saveProgress(pages.value[next][0] ?? 0); scrollEl.value?.scrollTo(0, 0);
}
function seekPct(v: number) {
  if (!paragraphs.value.length) return;
  const para = Math.min(paragraphs.value.length - 1, Math.max(0, Math.floor(v / 100 * paragraphs.value.length)));
  saveProgress(para);
  if (settings.mode === "page") pageIndex.value = Math.max(0, pages.value.findIndex(pg => pg.includes(para)));
  else void nextTick(() => paraEls.value[para]?.scrollIntoView({ block: "start" }));
}
function onTap(e: MouseEvent) {
  if (showToc.value || showSettings.value || showSearch.value || showReplace.value || showSwitch.value) return;
  const x = e.clientX / window.innerWidth;
  if (settings.mode === "page" && x < 0.3) turnPage(-1);
  else if (settings.mode === "page" && x > 0.7) turnPage(1);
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

watch(() => props.chapter.id, () => void load());
watch(() => settings.mode, async () => {
  pageIndex.value = Math.max(0, pages.value.findIndex(pg => pg.includes(currentPara.value)));
  await nextTick();
  if (settings.mode === "scroll") paraEls.value[currentPara.value]?.scrollIntoView({ block: "start" });
});
let unregisterBack: (() => void) | undefined;
onMounted(() => {
  unregisterBack = registerBackHandler(() => {
    if (showToc.value) { showToc.value = false; return true; }
    if (showSettings.value || showSearch.value || showReplace.value || showMore.value) {
      showSettings.value = showSearch.value = showReplace.value = showMore.value = false; return true;
    }
    if (showBars.value) { showBars.value = false; return true; }
    return false;
  });
  void load();
});
onBeforeUnmount(() => { unregisterBack?.(); clearTimeout(saveTimer); stopAuto(); stopTts(); });
</script>

<template>
  <div class="novel-reader" :style="{ background: theme.bg, color: theme.fg }">
    <div ref="scrollEl" class="novel-scroll" @scroll="onScroll" @click="onTap">
      <div class="novel-body" :style="{ fontSize: settings.fontSize + 'px', lineHeight: settings.lineHeight, letterSpacing: settings.letterSpacing + 'px', fontWeight: settings.fontWeight }">
        <h1 class="novel-ch-title">{{ chapter.title }}</h1>
        <p v-if="loading" class="novel-state">加载中…</p>
        <div v-else-if="error" class="novel-state"><p>{{ error }}</p><button class="novel-btn" @click.stop="load(true)">重试</button></div>
        <template v-else-if="settings.mode === 'scroll'">
          <p v-for="(p, i) in displayParas" :key="i" :ref="el => { if (el) paraEls[i] = el as HTMLElement; }"
            class="novel-para" :style="{ marginBottom: settings.paraGap + 'em', textIndent: settings.indent ? '2em' : '0' }">{{ p }}</p>
          <div class="novel-end">
            <button v-if="prevChapter" class="novel-btn" @click.stop="goChapter(prevChapter)">上一章</button>
            <button v-if="nextChapter" class="novel-btn primary" @click.stop="goChapter(nextChapter)">下一章</button>
            <span v-else>已经是最后一章</span>
          </div>
        </template>
        <div v-else :key="pageIndex" class="novel-page" :class="[`anim-${settings.animation}`, turnDir > 0 ? 'dir-next' : 'dir-prev']">
          <p v-for="i in pageParas" :key="i" class="novel-para"
            :style="{ marginBottom: settings.paraGap + 'em', textIndent: settings.indent ? '2em' : '0' }">{{ displayParas[i] }}</p>
        </div>
      </div>
    </div>
    <div v-if="settings.brightnessShade" class="novel-shade" :style="{ opacity: settings.brightnessShade / 100 }"></div>
    <div class="novel-foot"><span>{{ mangaTitle }}</span>
      <span>{{ chapter.title }} · {{ progressPct }}%<template v-if="settings.mode === 'page'"> · {{ pageIndex + 1 }}/{{ pages.length }} 页</template></span></div>

    <Transition name="novel-fade">
      <div v-if="showBars" class="novel-bars">
        <div class="novel-topwrap">
          <div class="novel-bar top">
            <button aria-label="返回" @click="emit('back')"><Icon name="back" :size="22" /></button>
            <strong class="novel-top-title">{{ mangaTitle }}</strong>
            <button aria-label="换源" @click="showSwitch = true"><Icon name="swap" :size="21" /></button>
            <button aria-label="刷新本章" @click="load(true)"><Icon name="refresh" :size="21" /></button>
            <button aria-label="缓存本章" @click="cacheCurrent"><Icon name="download" :size="21" /></button>
            <button aria-label="更多" @click="showMore = !showMore"><Icon name="moreVertical" :size="21" /></button>
          </div>
          <div class="novel-subbar"><span>{{ chapter.title }}</span><span class="novel-source-pill">{{ sourceName }}</span></div>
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
          <div class="novel-bright-row">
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
            <button @click="showSettings = true"><span class="novel-aa">Aa</span>界面</button>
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

    <div v-if="showSettings" class="novel-mask" @click.self="showSettings = false">
      <div class="novel-sheet"><NovelReaderSettings /></div>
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
.novel-body{max-width:720px;margin:0 auto;padding:calc(104px + var(--safe-top,0px)) 22px 90px}
.novel-ch-title{font-size:1.35em;line-height:1.4;margin:0 0 1.2em}
.novel-para{margin:0;text-align:justify;word-break:break-word}
.novel-state{text-align:center;padding:40px 0;opacity:.75}
.novel-end{display:flex;gap:12px;justify-content:center;padding:28px 0 10px}
.novel-btn{border:1px solid currentColor;background:transparent;color:inherit;border-radius:999px;padding:10px 22px;font-size:15px}
.novel-btn.primary{font-weight:700}
.novel-shade{position:absolute;inset:0;background:#000;pointer-events:none;z-index:2}
.novel-foot{position:absolute;left:0;right:0;bottom:0;padding:8px 16px;display:flex;justify-content:space-between;gap:12px;font-size:11px;opacity:.55;pointer-events:none;white-space:nowrap;overflow:hidden}
.novel-bars{position:absolute;inset:0;pointer-events:none;z-index:3}
.novel-topwrap{position:absolute;top:0;padding-top:var(--safe-top,0px);left:0;right:0;pointer-events:auto;background:color-mix(in srgb,currentColor 5%,transparent);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px)}
.novel-bar{pointer-events:auto;display:flex;align-items:center;gap:2px;padding:6px 10px}
.novel-bar button{border:0;background:transparent;color:inherit;font-size:14px;display:flex;align-items:center;gap:5px;padding:7px 6px;flex:none}
.novel-bar button:disabled{opacity:.35}
.novel-top-title{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:15.5px;padding:0 4px}
.novel-subbar{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:0 16px 8px;font-size:13px}
.novel-subbar>span:first-child{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.novel-source-pill{flex:none;padding:5px 12px;border-radius:999px;background:color-mix(in srgb,currentColor 9%,transparent);font-size:12.5px}
.novel-more{position:absolute;right:10px;top:calc(48px + var(--safe-top,0px));display:flex;flex-direction:column;background:var(--surface,#fff);color:var(--text,#111);border-radius:14px;box-shadow:0 10px 30px rgba(0,0,0,.2);padding:6px;z-index:4}
.novel-more button{text-align:left;padding:10px 14px;border-radius:10px}
.novel-bar.bottom{position:absolute;left:0;right:0;bottom:0;flex-direction:column;align-items:stretch;gap:6px;padding:10px 16px calc(10px + var(--safe-bottom,0px));background:color-mix(in srgb,currentColor 5%,transparent);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);border-radius:22px 22px 0 0}
.novel-progress-row,.novel-bright-row{display:flex;align-items:center;gap:10px}
.novel-progress-row input,.novel-bright-row input{flex:1;accent-color:var(--primary,#e5484d);height:26px;border-radius:999px;background:color-mix(in srgb,var(--primary,#e5484d) 12%,transparent);padding:0 10px;box-sizing:border-box}
.novel-bright-row{padding:0 44px;opacity:.9}
.novel-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:2px}
.novel-grid button{flex-direction:column;gap:3px;padding:6px 0;font-size:12px;border-radius:14px}
.novel-grid button.on{color:var(--primary,#e5484d);font-weight:700}
.novel-aa{font-size:19px;line-height:22px;font-weight:600}
.novel-page.anim-cover.dir-next{animation:nc .28s ease}
.novel-page.anim-cover.dir-prev{animation:ncp .28s ease}
.novel-page.anim-slide.dir-next{animation:ns .28s ease}
.novel-page.anim-slide.dir-prev{animation:nsp .28s ease}
.novel-page.anim-simulation{transform-origin:left center;animation:nsim .4s ease}
@keyframes nc{from{transform:translateX(60px);opacity:.4}to{transform:none;opacity:1}}
@keyframes ncp{from{transform:translateX(-60px);opacity:.4}to{transform:none;opacity:1}}
@keyframes ns{from{transform:translateX(100%)}to{transform:none}}
@keyframes nsp{from{transform:translateX(-100%)}to{transform:none}}
@keyframes nsim{from{transform:perspective(900px) rotateY(-14deg);opacity:.5}to{transform:none;opacity:1}}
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
.novel-sheet{background:var(--surface,#fff);color:var(--text,#1c1c1e);width:100%;max-height:66dvh;overflow-y:auto;border-radius:20px 20px 0 0;padding:12px 14px calc(14px + var(--safe-bottom,0px));display:flex;flex-direction:column;gap:10px;box-sizing:border-box}
.novel-input{flex:1;min-width:0;border:1px solid rgba(128,128,128,.35);border-radius:12px;padding:11px 13px;font-size:15px;background:transparent;color:inherit}
.novel-hint{font-size:13px;opacity:.65;margin:0}
.novel-hit-list{display:flex;flex-direction:column;overflow-y:auto}
.novel-hit-list button{text-align:left;border:0;background:transparent;color:inherit;padding:11px 4px;font-size:14px;border-bottom:1px solid rgba(128,128,128,.15)}
.novel-replace-row{display:flex;gap:8px}
.novel-rule-row{display:flex;justify-content:space-between;align-items:center;padding:8px 2px;font-size:14px}
.novel-rule-row button{border:0;background:transparent;color:inherit}
.novel-fade-enter-active,.novel-fade-leave-active{transition:opacity .18s}
.novel-fade-enter-from,.novel-fade-leave-to{opacity:0}
</style>
