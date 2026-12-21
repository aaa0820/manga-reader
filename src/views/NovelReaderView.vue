<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { Chapter } from "../types";
import Icon from "../components/Icon.vue";
import { getSource } from "../sources";
import { getProgress, setProgress } from "../store";
import { registerBackHandler } from "../back";
import { novelSettings as settings, novelTheme } from "../novelSettings";
import NovelReaderSettings from "../components/NovelReaderSettings.vue";

/**
 * 小说阅读器：滚动/翻页两种模式（借鉴 Legado 阅读交互：点中间出上下栏、
 * 目录抽屉、字号/行距/背景排版设置、上下章）。进度复用 ReadingProgress，
 * pageIndex=段落下标、pageTotal=总段数，书架/历史与漫画共用。
 */
const props = defineProps<{
  sourceId: string;
  mangaId: string;
  mangaTitle: string;
  chapter: Chapter;
  chapters: Chapter[];
  coverUrl?: string;
}>();
const emit = defineEmits<{ back: []; changeChapter: [chapter: Chapter] }>();

const theme = computed(() => novelTheme());

const paragraphs = ref<string[]>([]);
const loading = ref(true);
const error = ref("");
const showBars = ref(false);
const showToc = ref(false);
const showSettings = ref(false);
const scrollEl = ref<HTMLElement | null>(null);
const paraEls = ref<HTMLElement[]>([]);
const currentPara = ref(0);
const pageIndex = ref(0);

const chapterIdx = computed(() =>
  props.chapters.findIndex((c) => c.id === props.chapter.id));
const prevChapter = computed(() => props.chapters[chapterIdx.value - 1]);
const nextChapter = computed(() => props.chapters[chapterIdx.value + 1]);
const progressPct = computed(() =>
  paragraphs.value.length
    ? Math.round(((currentPara.value + 1) / paragraphs.value.length) * 100)
    : 0);

/* 翻页模式：按字号/行距估算每页字数切页（段落不拆，整段进页） */
const pages = computed<number[][]>(() => {
  const charsPerLine = Math.max(10, Math.floor((window.innerWidth - 48) / settings.fontSize));
  const lines = Math.max(8, Math.floor(
    (window.innerHeight - 170) / (settings.fontSize * settings.lineHeight)));
  const budget = charsPerLine * lines;
  const out: number[][] = [];
  let cur: number[] = [], used = 0;
  paragraphs.value.forEach((p, i) => {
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
  currentPara.value = para;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    setProgress({
      sourceId: props.sourceId, mangaId: props.mangaId,
      chapterId: props.chapter.id, chapterTitle: props.chapter.title,
      pageIndex: para, pageTotal: paragraphs.value.length,
      mangaTitle: props.mangaTitle, coverUrl: props.coverUrl,
      chapterIndex: chapterIdx.value >= 0 ? chapterIdx.value : undefined,
      chapterTotal: props.chapters.length || undefined,
      kind: "novel",
    });
  }, 400);
}

async function load() {
  loading.value = true;
  error.value = "";
  paragraphs.value = [];
  try {
    const source = getSource(props.sourceId);
    if (!source.chapterText) throw new Error("这个源不支持小说正文");
    const text = await source.chapterText(props.chapter.id, props.mangaId);
    paragraphs.value = text.paragraphs;
    // 恢复进度：同章才恢复段落位置
    const saved = getProgress(props.sourceId, props.mangaId);
    const para = saved?.chapterId === props.chapter.id
      ? Math.min(saved.pageIndex, text.paragraphs.length - 1) : 0;
    currentPara.value = Math.max(0, para);
    pageIndex.value = Math.max(0,
      pages.value.findIndex((pg) => pg.includes(currentPara.value)));
    saveProgress(currentPara.value);
    await nextTick();
    if (settings.mode === "scroll" && currentPara.value > 0) {
      paraEls.value[currentPara.value]?.scrollIntoView({ block: "start" });
    } else {
      scrollEl.value?.scrollTo(0, 0);
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}

function onScroll() {
  if (settings.mode !== "scroll" || !scrollEl.value) return;
  const top = scrollEl.value.scrollTop + 90;
  let idx = 0;
  for (let i = 0; i < paraEls.value.length; i++) {
    if (paraEls.value[i] && paraEls.value[i].offsetTop <= top) idx = i;
    else break;
  }
  if (idx !== currentPara.value) saveProgress(idx);
}

function turnPage(dir: 1 | -1) {
  const next = pageIndex.value + dir;
  if (next < 0) {
    if (prevChapter.value) emit("changeChapter", prevChapter.value);
    return;
  }
  if (next >= pages.value.length) {
    if (nextChapter.value) emit("changeChapter", nextChapter.value);
    return;
  }
  pageIndex.value = next;
  saveProgress(pages.value[next][0] ?? 0);
  scrollEl.value?.scrollTo(0, 0);
}

function onTap(e: MouseEvent) {
  if (showToc.value || showSettings.value) return;
  const x = e.clientX / window.innerWidth;
  if (settings.mode === "page" && x < 0.3) turnPage(-1);
  else if (settings.mode === "page" && x > 0.7) turnPage(1);
  else showBars.value = !showBars.value;
}

function goChapter(c: Chapter) {
  showToc.value = false;
  showBars.value = false;
  if (c.id !== props.chapter.id) emit("changeChapter", c);
}

watch(() => props.chapter.id, load);
watch(() => settings.mode, async () => {
  pageIndex.value = Math.max(0,
    pages.value.findIndex((pg) => pg.includes(currentPara.value)));
  await nextTick();
  if (settings.mode === "scroll") {
    paraEls.value[currentPara.value]?.scrollIntoView({ block: "start" });
  }
});

let unregisterBack: (() => void) | undefined;
onMounted(() => {
  unregisterBack = registerBackHandler(() => {
    if (showToc.value) { showToc.value = false; return true; }
    if (showSettings.value) { showSettings.value = false; return true; }
    if (showBars.value) { showBars.value = false; return true; }
    return false;
  });
  void load();
});
onBeforeUnmount(() => {
  unregisterBack?.();
  clearTimeout(saveTimer);
});
</script>

<template>
  <div class="novel-reader" :style="{ background: theme.bg, color: theme.fg }">
    <div ref="scrollEl" class="novel-scroll" @scroll="onScroll" @click="onTap">
      <div
        class="novel-body"
        :style="{ fontSize: settings.fontSize + 'px', lineHeight: settings.lineHeight }"
      >
        <h1 class="novel-ch-title">{{ chapter.title }}</h1>
        <p v-if="loading" class="novel-state">加载中…</p>
        <div v-else-if="error" class="novel-state">
          <p>{{ error }}</p>
          <button class="novel-btn" @click.stop="load">重试</button>
        </div>
        <template v-else-if="settings.mode === 'scroll'">
          <p
            v-for="(p, i) in paragraphs" :key="i"
            :ref="(el) => { if (el) paraEls[i] = el as HTMLElement; }"
            class="novel-para"
            :style="{ marginBottom: settings.paraGap + 'em', textIndent: settings.indent ? '2em' : '0' }"
          >{{ p }}</p>
          <div class="novel-end">
            <button v-if="prevChapter" class="novel-btn" @click.stop="goChapter(prevChapter)">上一章</button>
            <button v-if="nextChapter" class="novel-btn primary" @click.stop="goChapter(nextChapter)">下一章</button>
            <span v-else>已经是最后一章</span>
          </div>
        </template>
        <template v-else>
          <p v-for="i in pageParas" :key="i" class="novel-para" :style="{ marginBottom: settings.paraGap + 'em', textIndent: settings.indent ? '2em' : '0' }">{{ paragraphs[i] }}</p>
        </template>
      </div>
    </div>

    <div class="novel-foot">
      <span>{{ mangaTitle }}</span>
      <span>{{ chapter.title }} · {{ progressPct }}%<template v-if="settings.mode === 'page'"> · {{ pageIndex + 1 }}/{{ pages.length }} 页</template></span>
    </div>

    <Transition name="novel-fade">
      <div v-if="showBars" class="novel-bars">
        <div class="novel-bar top">
          <button aria-label="返回" @click="emit('back')"><Icon name="back" :size="22" /></button>
          <div class="novel-bar-title">
            <strong>{{ mangaTitle }}</strong>
            <span>{{ chapter.title }}</span>
          </div>
        </div>
        <div class="novel-bar bottom">
          <button :disabled="!prevChapter" @click="prevChapter && goChapter(prevChapter)">上一章</button>
          <button @click="showToc = true"><Icon name="menu" :size="20" />目录</button>
          <button @click="showSettings = true"><Icon name="settings" :size="20" />排版</button>
          <button :disabled="!nextChapter" @click="nextChapter && goChapter(nextChapter)">下一章</button>
        </div>
      </div>
    </Transition>

    <div v-if="showToc" class="novel-mask" @click.self="showToc = false">
      <div class="novel-toc">
        <div class="novel-toc-head">
          <strong>目录 · 共 {{ chapters.length }} 章</strong>
          <button aria-label="关闭" @click="showToc = false"><Icon name="x" :size="20" /></button>
        </div>
        <div class="novel-toc-list">
          <button
            v-for="(c, i) in chapters" :key="c.id"
            :class="{ current: c.id === chapter.id, read: i < chapterIdx }"
            @click="goChapter(c)"
          >{{ c.title }}</button>
        </div>
      </div>
    </div>

    <div v-if="showSettings" class="novel-mask" @click.self="showSettings = false">
      <div class="novel-settings">
        <NovelReaderSettings />
      </div>
    </div>
  </div>
</template>

<style scoped>
.novel-reader { position: fixed; inset: 0; z-index: 40; }
.novel-scroll { height: 100%; overflow-y: auto; -webkit-overflow-scrolling: touch; }
.novel-body { max-width: 720px; margin: 0 auto; padding: 56px 24px 90px; }
.novel-ch-title { font-size: 1.35em; line-height: 1.4; margin: 0 0 1.2em; }
.novel-para { margin: 0 0 0.9em; text-indent: 2em; text-align: justify; word-break: break-word; }
.novel-state { text-align: center; padding: 60px 0; opacity: 0.75; }
.novel-end { display: flex; gap: 12px; justify-content: center; padding: 28px 0 10px; }
.novel-btn {
  border: 1px solid currentColor; background: transparent; color: inherit;
  border-radius: 999px; padding: 10px 26px; font-size: 15px;
}
.novel-btn.primary { font-weight: 700; }
.novel-foot {
  position: absolute; left: 0; right: 0; bottom: 0; padding: 8px 16px;
  display: flex; justify-content: space-between; gap: 12px;
  font-size: 11px; opacity: 0.55; pointer-events: none;
  white-space: nowrap; overflow: hidden;
}
.novel-bars { position: absolute; inset: 0; pointer-events: none; }
.novel-bar {
  position: absolute; left: 0; right: 0; pointer-events: auto;
  display: flex; align-items: center; gap: 8px; padding: 12px 14px;
  background: color-mix(in srgb, currentColor 6%, transparent);
  backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px);
}
.novel-bar.top { top: 0; }
.novel-bar.bottom { bottom: 0; justify-content: space-around; }
.novel-bar button {
  border: 0; background: transparent; color: inherit; font-size: 14px;
  display: flex; align-items: center; gap: 5px; padding: 8px 10px;
}
.novel-bar button:disabled { opacity: 0.35; }
.novel-bar-title { display: flex; flex-direction: column; min-width: 0; }
.novel-bar-title strong, .novel-bar-title span {
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.novel-bar-title span { font-size: 12px; opacity: 0.65; }
.novel-mask {
  position: absolute; inset: 0; background: rgba(0,0,0,0.35);
  display: flex; align-items: flex-end; z-index: 5;
}
.novel-toc {
  background: var(--surface, #fff); color: var(--text, #1c1c1e);
  width: min(420px, 92vw); height: 100%; display: flex; flex-direction: column;
  border-radius: 0 20px 20px 0;
}
.novel-toc-head {
  display: flex; justify-content: space-between; align-items: center;
  padding: 16px 18px; border-bottom: 1px solid rgba(128,128,128,0.2);
}
.novel-toc-head button { border: 0; background: transparent; color: inherit; }
.novel-toc-list { overflow-y: auto; padding: 8px; }
.novel-toc-list button {
  display: block; width: 100%; text-align: left; border: 0; background: transparent;
  color: inherit; padding: 11px 12px; font-size: 14px; border-radius: 10px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.novel-toc-list button.current { font-weight: 700; background: rgba(128,128,128,0.15); }
.novel-toc-list button.read { opacity: 0.45; }
.novel-settings {
  background: var(--surface, #fff); color: var(--text, #1c1c1e);
  width: 100%; border-radius: 22px 22px 0 0; padding: 20px 22px 34px;
  display: flex; flex-direction: column; gap: 18px;
}
.novel-fade-enter-active, .novel-fade-leave-active { transition: opacity 0.18s; }
.novel-fade-enter-from, .novel-fade-leave-to { opacity: 0; }
</style>
