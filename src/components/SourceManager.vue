<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onMounted, ref } from "vue";
import Icon from "./Icon.vue";
import {
  builtinSources, bumpSources, isBuiltinEnabled, isPinnedSource, listSources,
  setBuiltinEnabled, togglePinnedSource,
} from "../sources";
import {
  addSourceFromUrl, getSourceSettings, loadStoredSources,
  removeStoredSource, runSourceSettingCallback, setSourceSetting,
  setStoredSourceEnabled,
  type SourceSettingDef, type StoredSource,
} from "../sources/venera";
import { getLastSourceUrl, setLastSourceUrl } from "../sourceRepos";
import { settings } from "../store";

/**
 * 源管理（参考插件管理页）：标题 + 插件仓库入口 + 添加单个源、
 * 类型/状态两行筛选胶囊、源卡片（置顶徽标 / 首页源徽标 / 版本 / 简介 / 开关 / ⋮菜单）。
 * 内置源可启停与置顶、不可删除；插件源可编辑源设置与删除。
 * 源库浏览/安装在独立的插件仓库页（SourceRepoView）。
 */
const emit = defineEmits<{ goRepo: [] }>();
interface SourceCard {
  /** 全局源 id：内置为其 id，插件为 venera:<key> */
  id: string;
  kind: "builtin" | "plugin";
  name: string;
  version?: string;
  description?: string;
  enabled: boolean;
  pinned: boolean;
  stored?: StoredSource;
}

const storedList = ref<StoredSource[]>([...loadStoredSources()]);
const addOpen = ref(false);
/** 单个源 .js 输入：记住上次填的，进面板自动带出 */
const addUrl = ref(getLastSourceUrl());
const busy = ref(false);
const msg = ref("");
const typeFilter = ref<"all" | "builtin" | "plugin">("all");
const stateFilter = ref<"all" | "enabled" | "disabled">("all");
/** 打开 ⋮ 菜单的卡片 id */
const menuId = ref<string | null>(null);
/** 展开设置编辑的源 key，及该源的设置项（定义+当前值） */
const expandedKey = ref<string | null>(null);
const expandedSettings = ref<{ def: SourceSettingDef; value: unknown }[]>([]);

function refresh() {
  storedList.value = [...loadStoredSources()];
  bumpSources();
}

const cards = computed<SourceCard[]>(() => {
  void storedList.value;
  const all: SourceCard[] = [
    ...builtinSources.map((s) => ({
      id: s.id, kind: "builtin" as const, name: s.name,
      description: s.description || undefined,
      enabled: isBuiltinEnabled(s.id), pinned: isPinnedSource(s.id),
    })),
    ...storedList.value.map((s) => ({
      id: `venera:${s.key}`, kind: "plugin" as const, name: s.name,
      version: s.version || undefined, description: s.description || undefined,
      enabled: s.enabled, pinned: isPinnedSource(`venera:${s.key}`), stored: s,
    })),
  ];
  // 置顶排前，其余保持内置→插件原顺序（与 listSources 一致）
  return all
    .map((c, i) => ({ c, i }))
    .sort((a, b) => Number(b.c.pinned) - Number(a.c.pinned) || a.i - b.i)
    .map((x) => x.c);
});

/** 当前首页源 id（与 HomeView 同一规则：选中的且有 explore，否则第一个有 explore 的） */
const homeSourceId = computed(() => {
  const all = listSources();
  const picked = all.find((s) => s.id === settings.homeSourceId);
  if (picked?.explore?.length) return picked.id;
  return (all.find((s) => s.explore?.length) ?? all[0])?.id ?? "";
});

const typeCounts = computed(() => ({
  all: cards.value.length,
  builtin: cards.value.filter((c) => c.kind === "builtin").length,
  plugin: cards.value.filter((c) => c.kind === "plugin").length,
}));
const byType = computed(() =>
  typeFilter.value === "all" ? cards.value : cards.value.filter((c) => c.kind === typeFilter.value));
const stateCounts = computed(() => ({
  all: byType.value.length,
  enabled: byType.value.filter((c) => c.enabled).length,
  disabled: byType.value.filter((c) => !c.enabled).length,
}));
const visibleCards = computed(() =>
  stateFilter.value === "all"
    ? byType.value
    : byType.value.filter((c) => c.enabled === (stateFilter.value === "enabled")));

async function addByUrl(url: string, description?: string, remember = false) {
  if (!url.trim()) { msg.value = "先粘贴源 .js 文件的 URL"; return; }
  if (remember) setLastSourceUrl(url); // 手动输入的单个源地址记住，下次自动带出
  busy.value = true; msg.value = "";
  try {
    const added = await addSourceFromUrl(url.trim(), description);
    msg.value = `已添加源「${added.name}」v${added.version}`;
    refresh();
  } catch (e) {
    msg.value = e instanceof Error ? e.message : String(e);
  } finally { busy.value = false; }
}
function toggleEnabled(card: SourceCard) {
  if (card.enabled && cards.value.filter((c) => c.enabled).length <= 1) {
    msg.value = "至少保留一个启用的源";
    return;
  }
  if (card.kind === "builtin") setBuiltinEnabled(card.id, !card.enabled);
  else if (card.stored) setStoredSourceEnabled(card.stored.key, !card.enabled);
  refresh();
}
function togglePin(card: SourceCard) {
  const pinned = togglePinnedSource(card.id);
  msg.value = pinned ? `已置顶「${card.name}」` : `已取消置顶「${card.name}」`;
  menuId.value = null;
  refresh();
}
function remove(card: SourceCard) {
  if (!card.stored) return;
  if (expandedKey.value === card.stored.key) expandedKey.value = null;
  removeStoredSource(card.stored.key);
  if (isPinnedSource(card.id)) togglePinnedSource(card.id);
  msg.value = `已删除源「${card.name}」`;
  menuId.value = null;
  refresh();
}
function toggleSettings(card: SourceCard) {
  menuId.value = null;
  const s = card.stored;
  if (!s) return;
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

/** 点菜单外关闭 ⋮ 菜单 */
function onDocClick(e: MouseEvent) {
  if (!(e.target as HTMLElement).closest(".src-menu-wrap")) menuId.value = null;
}
onMounted(() => document.addEventListener("click", onDocClick));
onActivated(() => refresh()); // KeepAlive 缓存：从插件仓库装完回来同步列表
onBeforeUnmount(() => document.removeEventListener("click", onDocClick));
</script>

<template>
  <div class="source-manager">
    <div class="src-head">
      <h1>源管理</h1>
      <span class="src-head-spacer" />
      <button class="round-btn src-repo-entry" aria-label="插件仓库" @click="emit('goRepo')">
        <Icon name="globe" :size="22" />
      </button>
      <button
        class="round-btn src-add-btn" :class="{ open: addOpen }"
        :aria-label="addOpen ? '收起添加源' : '添加源'"
        @click="addOpen = !addOpen"
      >
        <Icon name="plus" :size="22" />
      </button>
    </div>

    <div v-if="addOpen" class="src-add-panel">
      <div class="manager-row">
        <input v-model="addUrl" type="url" placeholder="粘贴单个源 .js 文件的 URL" />
        <button class="btn-tonal manager-add-btn" :disabled="busy" @click="addByUrl(addUrl, undefined, true)">添加源</button>
      </div>
      <button class="src-repo-link" @click="emit('goRepo')">
        <Icon name="globe" :size="18" />去插件仓库浏览安装
        <Icon name="chevronRight" :size="16" />
      </button>
      <p class="manager-note">只添加可信来源的源：源代码会在本机运行并联网请求漫画站点。软件本身不带漫画内容。</p>
    </div>

    <p v-if="msg" class="manager-msg">{{ msg }}</p>

    <div class="src-filters">
      <div class="src-filter" role="tablist" aria-label="按类型筛选">
        <button :class="{ active: typeFilter === 'all' }" @click="typeFilter = 'all'">全部类型 {{ typeCounts.all }}</button>
        <button :class="{ active: typeFilter === 'builtin' }" @click="typeFilter = 'builtin'">内置 {{ typeCounts.builtin }}</button>
        <button :class="{ active: typeFilter === 'plugin' }" @click="typeFilter = 'plugin'">插件 {{ typeCounts.plugin }}</button>
      </div>
      <div class="src-filter" role="tablist" aria-label="按状态筛选">
        <button :class="{ active: stateFilter === 'all' }" @click="stateFilter = 'all'">全部 {{ stateCounts.all }}</button>
        <button :class="{ active: stateFilter === 'enabled' }" @click="stateFilter = 'enabled'">已启用 {{ stateCounts.enabled }}</button>
        <button :class="{ active: stateFilter === 'disabled' }" @click="stateFilter = 'disabled'">已停用 {{ stateCounts.disabled }}</button>
      </div>
    </div>

    <div class="src-cards">
      <template v-for="card in visibleCards" :key="card.id">
        <div class="src-card" :class="{ disabled: !card.enabled }">
          <div class="src-card-head">
            <span v-if="card.pinned" class="src-badge src-badge-pin">顶置</span>
            <span class="src-card-name">{{ card.name }}</span>
            <span v-if="card.id === homeSourceId" class="src-badge src-badge-home">首页源</span>
            <span class="src-card-spacer" />
            <button
              class="switch" :class="{ on: card.enabled }" role="switch"
              :aria-checked="card.enabled" :aria-label="`${card.enabled ? '停用' : '启用'}${card.name}`"
              @click="toggleEnabled(card)"
            ><span class="switch-thumb" /></button>
            <span class="src-menu-wrap">
              <button
                class="src-menu-btn" aria-label="更多操作"
                @click="menuId = menuId === card.id ? null : card.id"
              >
                <Icon name="moreVertical" :size="20" />
              </button>
              <span v-if="menuId === card.id" class="src-menu">
                <button v-if="card.kind === 'plugin'" @click="toggleSettings(card)">
                  <Icon name="settings" :size="16" />源设置
                </button>
                <button @click="togglePin(card)">
                  <Icon name="pin" :size="16" />{{ card.pinned ? "取消置顶" : "置顶" }}
                </button>
                <button v-if="card.kind === 'plugin'" class="danger" @click="remove(card)">
                  <Icon name="trash" :size="16" />删除
                </button>
              </span>
            </span>
          </div>
          <div class="src-card-meta">
            <span v-if="card.version">v{{ card.version }}</span>
            <span v-else-if="card.kind === 'builtin'">内置源</span>
            <span v-if="!card.enabled" class="src-card-off">已停用</span>
          </div>
          <p v-if="card.description" class="src-card-desc">{{ card.description }}</p>

          <div
            v-if="card.stored && expandedKey === card.stored.key && expandedSettings.length"
            class="manager-settings src-card-settings"
          >
            <div v-for="{ def, value } in expandedSettings" :key="def.key" class="manager-setting-row">
              <label class="manager-setting-label">{{ def.title }}</label>
              <select
                v-if="def.type === 'select'"
                class="manager-setting-control"
                :value="String(value ?? def.default ?? '')"
                @change="saveSetting(card.stored, def, ($event.target as HTMLSelectElement).value)"
              >
                <option v-for="o in def.options ?? []" :key="o.value" :value="o.value">{{ o.text }}</option>
              </select>
              <input
                v-else-if="def.type === 'switch'"
                class="manager-setting-switch"
                type="checkbox"
                :checked="value === true"
                @change="saveSetting(card.stored, def, ($event.target as HTMLInputElement).checked)"
              />
              <button
                v-else-if="def.type === 'callback'"
                class="btn-tonal"
                :disabled="busy"
                @click="runCallback(card.stored, def)"
              >{{ def.buttonText || def.title }}</button>
              <input
                v-else
                class="manager-setting-control"
                type="text"
                :value="String(value ?? def.default ?? '')"
                @change="saveSetting(card.stored, def, ($event.target as HTMLInputElement).value.trim())"
              />
            </div>
          </div>
        </div>
      </template>
      <p v-if="!visibleCards.length" class="src-empty">
        {{ typeFilter === "plugin" && !typeCounts.plugin
          ? "还没有插件源，点右上角地球去插件仓库安装"
          : "没有符合筛选的源" }}
      </p>
    </div>
  </div>
</template>
