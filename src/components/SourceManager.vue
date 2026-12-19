<script setup lang="ts">
import { ref } from "vue";
import Icon from "./Icon.vue";
import { bumpSources } from "../sources";
import {
  addSourceFromUrl, fetchRepoIndex, getSourceSettings, loadStoredSources,
  removeStoredSource, runSourceSettingCallback, setSourceSetting,
  setStoredSourceEnabled,
  type RepoEntry, type SourceSettingDef, type StoredSource,
} from "../sources/venera";

/** 源管理：按 URL 添加单个 .js 源 / 加载源配置库逐个添加 / 启用停用删除 / 编辑源设置。 */
const storedList = ref<StoredSource[]>([...loadStoredSources()]);
const addUrl = ref("");
const repoUrl = ref("");
const repoEntries = ref<RepoEntry[]>([]);
const repoResolve = ref<((e: RepoEntry) => string) | null>(null);
const busy = ref(false);
const msg = ref("");
/** 展开设置编辑的源 key，及该源的设置项（定义+当前值） */
const expandedKey = ref<string | null>(null);
const expandedSettings = ref<{ def: SourceSettingDef; value: unknown }[]>([]);

function refresh() {
  storedList.value = [...loadStoredSources()];
  bumpSources();
}
async function addByUrl(url: string) {
  if (!url.trim()) { msg.value = "先粘贴源 .js 文件的 URL"; return; }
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
  if (!repoUrl.value.trim()) { msg.value = "先粘贴源配置库 index.json 的 URL"; return; }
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
  if (expandedKey.value === s.key) expandedKey.value = null;
  removeStoredSource(s.key);
  msg.value = `已删除源「${s.name}」`;
  refresh();
}
function toggleSettings(s: StoredSource) {
  if (expandedKey.value === s.key) { expandedKey.value = null; return; }
  try {
    expandedSettings.value = getSourceSettings(s);
    expandedKey.value = s.key;
    if (!expandedSettings.value.length) msg.value = `源「${s.name}」没有可改的设置`;
  } catch (e) {
    msg.value = e instanceof Error ? e.message : String(e);
  }
}
function saveSetting(s: StoredSource, def: SourceSettingDef, value: unknown) {
  if (def.type === "input" && def.validator && typeof value === "string" && value !== "") {
    try {
      if (!new RegExp(def.validator).test(value)) {
        msg.value = `「${def.title}」格式不对，未保存`;
        expandedSettings.value = getSourceSettings(s); // 恢复显示值
        return;
      }
    } catch { /* validator 本身写错时不拦截 */ }
  }
  setSourceSetting(s.key, def.key, value);
  msg.value = `已保存「${s.name}」的${def.title}`;
  refresh();
}
async function runCallback(s: StoredSource, def: SourceSettingDef) {
  busy.value = true; msg.value = "";
  try {
    await runSourceSettingCallback(s, def.key);
    msg.value = `「${s.name}」${def.title}已执行`;
    expandedSettings.value = getSourceSettings(s); // 域名列表等可能已更新
    refresh();
  } catch (e) {
    msg.value = e instanceof Error ? e.message : String(e);
  } finally { busy.value = false; }
}
</script>

<template>
  <div class="source-manager">
    <div class="manager-row">
      <input v-model="addUrl" type="url" placeholder="粘贴单个源 .js 文件的 URL" />
      <button class="btn-tonal manager-add-btn" :disabled="busy" @click="addByUrl(addUrl)">添加源</button>
    </div>
    <div class="manager-row">
      <input v-model="repoUrl" type="url" placeholder="粘贴源配置库 index.json 的 URL" />
      <button class="btn-tonal manager-add-btn" :disabled="busy" @click="loadRepo">加载源库</button>
    </div>
    <p v-if="msg" class="manager-msg">{{ msg }}</p>
    <div v-if="repoEntries.length" class="manager-list">
      <div v-for="e in repoEntries" :key="e.key ?? e.name" class="manager-item">
        <span class="manager-item-icon"><Icon name="grid" :size="20" /></span>
        <div class="manager-item-main">
          <span>{{ e.name }}</span>
          <small>v{{ e.version ?? "?" }}{{ e.description ? " · " + e.description : "" }}</small>
        </div>
        <button class="btn-tonal manager-add-btn" :disabled="busy" @click="repoResolve && addByUrl(repoResolve(e))">添加</button>
      </div>
    </div>
    <div v-if="storedList.length" class="manager-list manager-list-installed">
      <div class="manager-title">已添加的源</div>
      <template v-for="s in storedList" :key="s.key">
        <div class="manager-item manager-item-installed" :class="{ disabled: !s.enabled }">
          <div class="manager-item-head">
            <span class="manager-item-icon" :class="{ on: s.enabled }"><Icon name="grid" :size="20" /></span>
            <div class="manager-item-main">
              <span>{{ s.name }}</span>
              <small>v{{ s.version || "?" }} · {{ s.enabled ? "已启用" : "已停用" }}</small>
            </div>
          </div>
          <div class="manager-item-actions">
            <button class="btn-tonal" @click="toggleSettings(s)">
              {{ expandedKey === s.key ? "收起" : "设置" }}
            </button>
            <button class="btn-tonal" @click="toggle(s)">{{ s.enabled ? "停用" : "启用" }}</button>
            <button class="btn-tonal danger" @click="remove(s)">删除</button>
          </div>
        </div>
        <div v-if="expandedKey === s.key && expandedSettings.length" class="manager-settings">
          <div v-for="{ def, value } in expandedSettings" :key="def.key" class="manager-setting-row">
            <label class="manager-setting-label">{{ def.title }}</label>
            <select
              v-if="def.type === 'select'"
              class="manager-setting-control"
              :value="String(value ?? def.default ?? '')"
              @change="saveSetting(s, def, ($event.target as HTMLSelectElement).value)"
            >
              <option v-for="o in def.options ?? []" :key="o.value" :value="o.value">{{ o.text }}</option>
            </select>
            <input
              v-else-if="def.type === 'switch'"
              class="manager-setting-switch"
              type="checkbox"
              :checked="value === true"
              @change="saveSetting(s, def, ($event.target as HTMLInputElement).checked)"
            />
            <button
              v-else-if="def.type === 'callback'"
              class="btn-tonal"
              :disabled="busy"
              @click="runCallback(s, def)"
            >{{ def.buttonText || def.title }}</button>
            <input
              v-else
              class="manager-setting-control"
              type="text"
              :value="String(value ?? def.default ?? '')"
              @change="saveSetting(s, def, ($event.target as HTMLInputElement).value.trim())"
            />
          </div>
        </div>
      </template>
    </div>
    <p class="manager-note">只添加可信来源的源：源代码会在本机运行并联网请求漫画站点。软件本身不带漫画内容。</p>
  </div>
</template>
