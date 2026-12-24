<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import Icon from "../components/Icon.vue";
import { bumpSources, removeFromSourceOrder } from "../sources";
import {
  addSourcesFromCode, addSourcesFromUrl, fetchRepoIndex, importResultText,
  loadStoredSources, removeStoredSource,
  repoEntryUrl, type RepoEntry, type StoredSource,
} from "../sources/venera";
import {
  getSavedSourceRepos, rememberSourceRepo,
  removeSourceRepo, setCurrentSourceRepo, type SavedSourceRepo,
} from "../sourceRepos";
import { settings } from "../store";
import type { SourceType } from "../types";

/**
 * 插件仓库（参考图）：源库地址卡片 + 搜索扩展名称 + 条目列表，
 * 右边安装（风格色胶囊）/ 更新 / 卸载（灰胶囊）。
 * 复用 sourceRepos 持久化：多源库保存切换、条目缓存先显示再刷新。
 */
const emit = defineEmits<{ back: [] }>();

const savedRepos = ref<SavedSourceRepo[]>([...getSavedSourceRepos().repos]);
const currentUrl = ref(getSavedSourceRepos().currentUrl);
const entries = ref<RepoEntry[]>([]);
const loading = ref(false);
const keyword = ref("");
const typeFilter = ref<SourceType>(settings.contentMode);
const msg = ref("");
const addOpen = ref(false);
const newRepoUrl = ref("");
/** 正在安装/更新的条目标识（key 或 name） */
const installing = ref<string | null>(null);
const storedList = ref<StoredSource[]>([...loadStoredSources()]);
let loadToken = 0;

function repoLabel(url: string): string {
  try {
    const u = new URL(url);
    return u.hostname + (u.pathname.length > 1 ? u.pathname.replace(/\/index\.json$/, "") : "");
  } catch {
    return url;
  }
}

/** 加载当前源库：有缓存先显示，后台刷新；刷新失败保留缓存只提示 */
async function loadRepo(url: string) {
  if (!url) { entries.value = []; return; }
  const cached = savedRepos.value.find((r) => r.url === url)?.entries;
  entries.value = cached?.length ? cached : [];
  msg.value = cached?.length ? "" : "正在加载源库…";
  const token = ++loadToken;
  loading.value = true;
  try {
    const r = await fetchRepoIndex(url);
    if (token !== loadToken) return;
    entries.value = r.entries;
    savedRepos.value = [...rememberSourceRepo(url, r.entries)];
    msg.value = "";
  } catch (e) {
    if (token !== loadToken) return;
    const detail = e instanceof Error ? e.message : String(e);
    msg.value = cached?.length
      ? `刷新失败，已显示上次缓存的 ${cached.length} 个源：${detail}`
      : `加载源库失败：${detail}`;
  } finally {
    if (token === loadToken) loading.value = false;
  }
}

function switchRepo(url: string) {
  if (url === currentUrl.value) return;
  setCurrentSourceRepo(url);
  currentUrl.value = url;
  keyword.value = "";
  void loadRepo(url);
}

function deleteCurrentRepo() {
  const url = currentUrl.value;
  if (!url) return;
  const state = removeSourceRepo(url);
  savedRepos.value = [...state.repos];
  currentUrl.value = state.currentUrl;
  keyword.value = "";
  msg.value = `已删除源库「${repoLabel(url)}」`;
  if (state.currentUrl) void loadRepo(state.currentUrl);
  else { loadToken++; loading.value = false; entries.value = []; addOpen.value = true; }
}

async function addRepo() {
  const url = newRepoUrl.value.trim();
  if (!url) { msg.value = "先粘贴源库 index.json 或阅读书源合集的 URL"; return; }
  savedRepos.value = [...rememberSourceRepo(url)]; // 先保存，加载失败也不用重输
  currentUrl.value = url;
  newRepoUrl.value = "";
  addOpen.value = false;
  keyword.value = "";
  await loadRepo(url);
}

/** 条目对应的已安装源：key 优先，其次源文件 URL，最后同名兜底 */
function installedOf(e: RepoEntry): StoredSource | undefined {
  const url = currentUrl.value ? repoEntryUrl(currentUrl.value, e) : "";
  return storedList.value.find((s) =>
    (e.key && s.key === e.key) || (url && s.url === url) || s.name === e.name);
}

/** 版本比较：a > b 返回正数（按数字段比，非数字段忽略） */
function compareVersion(a: string, b: string): number {
  const pa = a.split(/[^\d]+/).filter(Boolean).map(Number);
  const pb = b.split(/[^\d]+/).filter(Boolean).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

type EntryState = "install" | "update" | "uninstall";
function stateOf(e: RepoEntry): EntryState {
  const inst = installedOf(e);
  if (!inst) return "install";
  if (e.version && inst.version && compareVersion(e.version, inst.version) > 0) return "update";
  return "uninstall";
}

/** 条目体系：type 字段优先；旧索引靠 .json/Legado key/名称描述含小说推断 */
function entryType(e: RepoEntry): SourceType {
  if (e.type === "novel" || e.type === "comic") return e.type;
  const file = e.fileName ?? e.filename ?? e.url ?? "";
  if (/\.json($|\?)/i.test(file) || e.key?.startsWith("legado:") || /小说|书源/.test(`${e.name} ${e.description ?? ""}`)) return "novel";
  return "comic";
}
/** 页签数字 = 当前源库里可安装的条目数，不是已安装数（已安装在源管理看） */
const typeCounts = computed(() => ({
  comic: entries.value.filter((e) => entryType(e) === "comic").length,
  novel: entries.value.filter((e) => entryType(e) === "novel").length,
}));
/** 已安装数：与仓库可装数分开显示，仓库为空/加载失败时也不误以为源没了 */
const installedCounts = computed(() => ({
  comic: storedList.value.filter((s) => (s.type ?? "comic") === "comic").length,
  novel: storedList.value.filter((s) => s.type === "novel").length,
}));
const visibleEntries = computed(() => {
  const k = keyword.value.trim().toLowerCase();
  return entries.value.filter((e) => entryType(e) === typeFilter.value &&
    (!k || e.name.toLowerCase().includes(k) || (e.description ?? "").toLowerCase().includes(k)));
});

function refreshStored() {
  storedList.value = [...loadStoredSources()];
  bumpSources();
}

async function install(e: RepoEntry) {
  const id = e.key ?? e.name;
  if (installing.value) return;
  installing.value = id;
  msg.value = "";
  try {
    const result = e.legado
      ? addSourcesFromCode(JSON.stringify(e.legado), currentUrl.value)
      : await addSourcesFromUrl(repoEntryUrl(currentUrl.value, e), e.description);
    msg.value = importResultText(result).replace("已添加源", "已安装").replace("已更新源", "已更新");
    refreshStored();
  } catch (err) {
    msg.value = err instanceof Error ? err.message : String(err);
  } finally {
    installing.value = null;
  }
}

/** 一键安装当前筛选下全部未装条目（书源合集不用一个一个点） */
async function installAllVisible() {
  if (installing.value) return;
  const targets = visibleEntries.value.filter((e) => stateOf(e) === "install");
  if (!targets.length) { msg.value = "当前列表没有未安装的源"; return; }
  installing.value = "__all__";
  let ok = 0; let fail = 0;
  for (const e of targets) {
    try {
      if (e.legado) addSourcesFromCode(JSON.stringify(e.legado), currentUrl.value);
      else await addSourcesFromUrl(repoEntryUrl(currentUrl.value, e), e.description);
      ok++;
    } catch { fail++; }
  }
  installing.value = null;
  msg.value = `批量安装完成：成功 ${ok} 个${fail ? `，失败 ${fail} 个` : ""}`;
  refreshStored();
}

const confirmUninstallId = ref<string | null>(null);
function uninstall(e: RepoEntry) {
  const inst = installedOf(e);
  if (!inst) return;
  const id = e.key ?? e.name;
  if (confirmUninstallId.value !== id) {
    confirmUninstallId.value = id;
    msg.value = `再点一次「确认卸载」将卸载「${inst.name}」（书架/历史保留）`;
    return;
  }
  confirmUninstallId.value = null;
  removeStoredSource(inst.key);
  removeFromSourceOrder(`venera:${inst.key}`);
  msg.value = `已卸载「${inst.name}」`;
  refreshStored();
}

/* 右上按钮：未展开是「+」添加源库，展开后变「×」——点 × 直接退出回源管理，
   不只是收起添加面板；返回键不拦截添加面板，与 × 一致直接退出本页。 */
function onPlusOrClose() {
  if (addOpen.value) emit("back");
  else addOpen.value = true;
}
onMounted(() => {
  if (currentUrl.value) void loadRepo(currentUrl.value);
  else addOpen.value = true;
});
</script>

<template>
  <div class="page repo-page">
    <div class="repo-head">
      <button class="round-btn repo-round-btn" aria-label="返回源管理" @click="emit('back')">
        <Icon name="back" :size="22" />
      </button>
      <h1>插件仓库</h1>
      <span class="repo-head-spacer" />
      <button
        class="round-btn repo-round-btn" aria-label="刷新源库"
        :disabled="loading || !currentUrl" @click="loadRepo(currentUrl)"
      >
        <Icon name="refresh" :size="21" :class="{ 'repo-spin': loading }" />
      </button>
      <button
        class="round-btn repo-round-btn" :class="{ open: addOpen }"
        :aria-label="addOpen ? '退出插件仓库' : '添加源库'" @click="onPlusOrClose"
      >
        <Icon name="plus" :size="22" />
      </button>
    </div>

    <div v-if="addOpen" class="repo-add">
      <input v-model="newRepoUrl" type="url" placeholder="粘贴源库 index.json 或阅读书源合集地址" />
      <button class="btn-tonal repo-add-btn" @click="addRepo">添加源库</button>
    </div>

    <div class="repo-card">
      <template v-if="currentUrl">
        <div class="repo-url-row">
          <p class="repo-url">{{ currentUrl }}</p>
          <button
            class="repo-icon-btn" aria-label="刷新这个源库"
            :disabled="loading" @click="loadRepo(currentUrl)"
          >
            <Icon name="refresh" :size="19" :class="{ 'repo-spin': loading }" />
          </button>
          <button class="repo-icon-btn" aria-label="删除这个源库" @click="deleteCurrentRepo">
            <Icon name="trash" :size="19" />
          </button>
        </div>
        <div v-if="savedRepos.length > 1" class="src-repo-chips repo-switch" aria-label="切换源库">
          <span
            v-for="r in savedRepos" :key="r.url"
            class="src-repo-chip" :class="{ active: r.url === currentUrl }"
          >
            <button class="src-repo-chip-main" :title="r.url" @click="switchRepo(r.url)">{{ repoLabel(r.url) }}</button>
          </span>
        </div>
      </template>
      <p v-else class="repo-empty">软件不内置源库。粘贴你自己的源库 index.json，或阅读书源合集地址，漫画源和小说书源都能装。</p>

      <p class="repo-installed-note">
        已安装：漫画源 {{ installedCounts.comic }} · 小说书源 {{ installedCounts.novel }}（在源管理查看）
      </p>
      <div v-if="currentUrl" class="src-filter repo-type-filter" role="tablist" aria-label="按体系筛选仓库条目">
        <button :class="{ active: typeFilter === 'comic' }" @click="typeFilter = 'comic'">可装漫画源 {{ typeCounts.comic }}</button>
        <button :class="{ active: typeFilter === 'novel' }" @click="typeFilter = 'novel'">可装小说书源 {{ typeCounts.novel }}</button>
      </div>
      <input
        v-if="currentUrl"
        v-model="keyword" class="repo-search" type="search"
        placeholder="搜索扩展名称" :disabled="!entries.length"
      />

      <button
        v-if="visibleEntries.some((e) => stateOf(e) === 'install')"
        class="btn-tonal repo-install-all" :disabled="installing !== null"
        @click="installAllVisible"
      >{{ installing === "__all__" ? "批量安装中…" : `一键安装当前列表未装的 ${visibleEntries.filter((e) => stateOf(e) === "install").length} 个` }}</button>

      <p v-if="msg" class="manager-msg repo-msg">{{ msg }}</p>

      <div v-if="visibleEntries.length" class="repo-list">
        <div v-for="(e, ei) in visibleEntries" :key="`${ei}-${e.key ?? e.name}`" class="repo-item">
          <div class="repo-item-main">
            <span class="repo-item-name">{{ e.name }}</span>
            <small :class="{ 'repo-item-installed': stateOf(e) !== 'install' }">
              <template v-if="e.version">v{{ e.version }}</template><template v-else>阅读书源</template><template v-if="stateOf(e) === 'uninstall'"> · 已安装</template><template v-else-if="stateOf(e) === 'update'"> · 有更新（已装 v{{ installedOf(e)?.version }}）</template><template v-else-if="e.description"> · {{ e.description }}</template>
            </small>
          </div>
          <button
            v-if="stateOf(e) === 'uninstall'"
            class="repo-btn repo-btn-gray" @click="uninstall(e)"
          >{{ confirmUninstallId === (e.key ?? e.name) ? "确认卸载" : "卸载" }}</button>
          <button
            v-else
            class="repo-btn repo-btn-primary"
            :disabled="installing !== null"
            @click="install(e)"
          >{{ installing === (e.key ?? e.name) ? "安装中" : stateOf(e) === "update" ? "更新" : "安装" }}</button>
        </div>
      </div>
      <p v-else-if="currentUrl && !loading" class="repo-empty">
        {{ entries.length ? (typeCounts[typeFilter] ? "没有匹配的扩展" : (typeFilter === "novel" ? "这个源库没有可装的小说书源" : "这个源库没有可装的漫画源")) : "这个源库暂时没有可装条目" }}，已安装的源不受影响。
      </p>
      <p class="manager-note repo-note">只安装可信来源的源：源代码会在本机运行并联网请求漫画站点。软件本身不带漫画内容。</p>
    </div>
  </div>
</template>
