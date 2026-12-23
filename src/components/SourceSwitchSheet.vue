<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { registerBackHandler } from "../back";
import { listSources } from "../sources";
import {
  findSwitchCandidates, performSwitch,
  type ChapterHint, type SwitchCandidate, type SwitchOutcome,
} from "../switchSource";
import CachedImage from "./CachedImage.vue";
import Icon from "./Icon.vue";

/**
 * 智能换源弹层：拿书名去其他启用源找同名书，点选即切换，
 * 书架与进度一并迁移（见 switchSource.performSwitch）。
 * 详情加载失败时书名可能未知，允许手动输入再搜。
 */
const props = defineProps<{
  currentSourceId: string;
  mangaId: string;
  /** 已知书名（详情/阅读器/书架/历史）；未知时为空、需手动输入 */
  title: string;
  hint?: ChapterHint;
}>();
const emit = defineEmits<{
  close: [];
  switched: [outcome: SwitchOutcome];
}>();

const keyword = ref(props.title);
const searching = ref(false);
const searched = ref(false);
const candidates = ref<SwitchCandidate[]>([]);
const failures = ref<{ sourceName: string; error: string }[]>([]);
const switchingKey = ref("");
const error = ref("");
let seq = 0;

const otherSourceCount = computed(
  () => listSources().filter((s) => s.id !== props.currentSourceId).length,
);
const bestScore = computed(() => candidates.value[0]?.score ?? 0);

let unregisterBack: (() => void) | undefined;
onMounted(() => {
  unregisterBack = registerBackHandler(() => { emit("close"); return true; });
  if (keyword.value.trim() && otherSourceCount.value) void search();
});
onBeforeUnmount(() => unregisterBack?.());

async function search() {
  const kw = keyword.value.trim();
  if (!kw || searching.value) return;
  const mine = ++seq;
  searching.value = true;
  searched.value = false;
  error.value = "";
  candidates.value = [];
  failures.value = [];
  try {
    const r = await findSwitchCandidates(kw, props.currentSourceId);
    if (mine !== seq) return;
    candidates.value = r.candidates;
    failures.value = r.failures;
  } catch (e) {
    if (mine === seq) error.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (mine === seq) {
      searching.value = false;
      searched.value = true;
    }
  }
}

async function pick(c: SwitchCandidate) {
  const key = `${c.manga.sourceId}:${c.manga.id}`;
  if (switchingKey.value) return;
  switchingKey.value = key;
  error.value = "";
  try {
    const outcome = await performSwitch(
      { sourceId: props.currentSourceId, mangaId: props.mangaId },
      c,
      props.hint ?? {},
    );
    emit("switched", outcome);
  } catch (e) {
    error.value = `换源失败：${e instanceof Error ? e.message : String(e)}`;
    switchingKey.value = "";
  }
}

function scoreLabel(score: number): string {
  if (score >= 95) return "同名";
  if (score >= 70) return "很像";
  return `相似 ${score}%`;
}
</script>

<template>
  <Teleport to="body">
  <div class="sheet-mask" @click.self="emit('close')">
    <div class="source-sheet switch-sheet" role="dialog" aria-label="智能换源">
      <div class="sheet-handle"></div>
      <div class="sheet-head">
        <div class="sheet-head-main">
          <h2>智能换源</h2>
          <p>在其他启用源里找同名书，切换后书架和阅读进度一起迁移</p>
        </div>
        <button class="sheet-round-btn" aria-label="关闭" @click="emit('close')">
          <Icon name="x" :size="20" />
        </button>
      </div>

      <form class="switch-search" @submit.prevent="search">
        <input
          v-model="keyword"
          type="search"
          placeholder="输入书名搜索其他源"
          enterkeyhint="search"
        />
        <button type="submit" :disabled="searching || !keyword.trim()">
          {{ searching ? "搜索中" : "搜索" }}
        </button>
      </form>

      <div v-if="!otherSourceCount" class="switch-empty">
        没有其他启用中的源。先去源管理启用或安装更多源，再回来换源。
      </div>
      <div v-else-if="searching" class="switch-empty">
        <div class="spinner" style="margin: 0 auto 12px"></div>
        正在 {{ otherSourceCount }} 个源里找「{{ keyword.trim() }}」…
      </div>
      <div v-else-if="searched && !candidates.length" class="switch-empty">
        其他源没找到同名书。改一下书名（去掉副标题）再搜，或确认源是否正常。
      </div>

      <div v-else-if="candidates.length" class="switch-list">
        <button
          v-for="c in candidates"
          :key="`${c.manga.sourceId}:${c.manga.id}`"
          class="switch-item"
          :disabled="!!switchingKey"
          @click="pick(c)"
        >
          <span class="switch-cover">
            <span class="cover-placeholder"><Icon name="book" :size="22" /></span>
            <CachedImage v-if="c.manga.coverUrl" :src="c.manga.coverUrl" :alt="c.manga.title" />
          </span>
          <span class="switch-main">
            <span class="switch-title">{{ c.manga.title }}</span>
            <span class="switch-sub">
              {{ c.sourceName }}<template v-if="c.manga.author"> · {{ c.manga.author }}</template><template v-if="c.manga.status"> · {{ c.manga.status }}</template>
            </span>
          </span>
          <span
            class="switch-score"
            :class="{ best: c.score === bestScore && c.score >= 70 }"
          >{{ switchingKey === `${c.manga.sourceId}:${c.manga.id}` ? "切换中…" : scoreLabel(c.score) }}</span>
        </button>
      </div>

      <p v-if="error" class="switch-error">{{ error }}</p>
      <p v-if="failures.length && !searching" class="switch-failures">
        {{ failures.length }} 个源没搜成：{{ failures.map((f) => f.sourceName).join("、") }}
      </p>
    </div>
  </div>
  </Teleport>
</template>
