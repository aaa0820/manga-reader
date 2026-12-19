<script setup lang="ts">
import { ref } from "vue";
import { bumpSources } from "../sources";
import {
  addSourceFromUrl, fetchRepoIndex, loadStoredSources,
  removeStoredSource, setStoredSourceEnabled,
  type RepoEntry, type StoredSource,
} from "../sources/venera";

/** 源管理：按 URL 添加单个 .js 源 / 加载源配置库逐个添加 / 启用停用删除。 */
const storedList = ref<StoredSource[]>(loadStoredSources());
const addUrl = ref("");
const repoUrl = ref("");
const repoEntries = ref<RepoEntry[]>([]);
const repoResolve = ref<((e: RepoEntry) => string) | null>(null);
const busy = ref(false);
const msg = ref("");

function refresh() {
  storedList.value = loadStoredSources();
  bumpSources();
}
async function addByUrl(url: string) {
  if (!url.trim()) return;
  busy.value = true; msg.value = "";
  try {
    const added = await addSourceFromUrl(url.trim());
    msg.value = `已添加源「${added.name}」v${added.version}`;
    addUrl.value = "";
    refresh();
  } catch (e) {
    msg.value = e instanceof Error ? e.message : String(e);
  } finally { busy.value = false; }
}
async function loadRepo() {
  if (!repoUrl.value.trim()) return;
  busy.value = true; msg.value = "";
  try {
    const r = await fetchRepoIndex(repoUrl.value.trim());
    repoEntries.value = r.entries;
    repoResolve.value = r.resolve;
    msg.value = `源库共 ${r.entries.length} 个源，点「添加」逐个安装`;
  } catch (e) {
    msg.value = e instanceof Error ? e.message : String(e);
  } finally { busy.value = false; }
}
function toggle(s: StoredSource) {
  setStoredSourceEnabled(s.key, !s.enabled);
  refresh();
}
function remove(s: StoredSource) {
  removeStoredSource(s.key);
  msg.value = `已删除源「${s.name}」`;
  refresh();
}
</script>

<template>
  <div class="source-manager">
    <div class="manager-row">
      <input v-model="addUrl" type="url" placeholder="粘贴单个源 .js 文件的 URL" />
      <button class="btn-tonal" :disabled="busy" @click="addByUrl(addUrl)">添加源</button>
    </div>
    <div class="manager-row">
      <input v-model="repoUrl" type="url" placeholder="粘贴源配置库 index.json 的 URL" />
      <button class="btn-tonal" :disabled="busy" @click="loadRepo">加载源库</button>
    </div>
    <p v-if="msg" class="manager-msg">{{ msg }}</p>
    <div v-if="repoEntries.length" class="manager-list">
      <div v-for="e in repoEntries" :key="e.key ?? e.name" class="manager-item">
        <div class="manager-item-main">
          <span>{{ e.name }}</span>
          <small>v{{ e.version ?? "?" }}{{ e.description ? " · " + e.description : "" }}</small>
        </div>
        <button class="btn-tonal" :disabled="busy" @click="repoResolve && addByUrl(repoResolve(e))">添加</button>
      </div>
    </div>
    <div v-if="storedList.length" class="manager-list">
      <div class="manager-title">已添加的源</div>
      <div v-for="s in storedList" :key="s.key" class="manager-item">
        <div class="manager-item-main">
          <span>{{ s.name }}</span>
          <small>v{{ s.version || "?" }} · {{ s.enabled ? "已启用" : "已停用" }}</small>
        </div>
        <button class="btn-tonal" @click="toggle(s)">{{ s.enabled ? "停用" : "启用" }}</button>
        <button class="btn-tonal danger" @click="remove(s)">删除</button>
      </div>
    </div>
    <p class="manager-note">只添加可信来源的源：源代码会在本机运行并联网请求漫画站点。软件本身不带漫画内容。</p>
  </div>
</template>
