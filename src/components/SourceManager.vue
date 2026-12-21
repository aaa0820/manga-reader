<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from "vue";
import Icon from "./Icon.vue";
import {
  bumpSources, listSources, removeFromSourceOrder, setSourceOrder,
  sortBySourceOrder, sourceOrderIds,
} from "../sources";
import {
  addSourceFromCode, addSourceFromUrl, getSourceSettings, loadStoredSources,
  removeStoredSource, runSourceSettingCallback, setSourceSetting,
  setStoredSourceAdult, setStoredSourceEnabled,
  type SourceSettingDef, type StoredSource,
} from "../sources/venera";
import { getLastSourceUrl, setLastSourceUrl } from "../sourceRepos";
import { homeSourceIdFor, settings } from "../store";
import type { SourceType } from "../types";
import { registerBackHandler } from "../back";

/**
 * 源管理（参考插件管理页）：标题 + 插件仓库入口 + 添加单个源、
 * 状态筛选胶囊、源卡片（拖拽柄 / 首页源徽标 / 版本 / 简介 / 开关 / ⋮菜单）。
 * 只列用户添加的插件源，可拖拽排序、启停、编辑源设置与删除。
 * 源库浏览/安装在独立的插件仓库页（SourceRepoView）。
 */
const emit = defineEmits<{ goRepo: [] }>();
interface SourceCard {
  /** 全局源 id：venera:<key> */
  id: string;
  name: string;
  version?: string;
  description?: string;
  enabled: boolean;
  stored: StoredSource;
}

const storedList = ref<StoredSource[]>([...loadStoredSources()]);
const addOpen = ref(false);
/** 单个源 .js 输入：记住上次填的，进面板自动带出 */
const addUrl = ref(getLastSourceUrl());
const busy = ref(false);
const msg = ref("");
const stateFilter = ref<"all" | "enabled" | "disabled">("all");
const typeFilter = ref<SourceType>(settings.contentMode);
/** 打开 ⋮ 菜单的卡片 id */
const menuId = ref<string | null>(null);
/** 展开设置编辑的源 key，及该源的设置项（定义+当前值） */
const expandedKey = ref<string | null>(null);
const expandedSettings = ref<{ def: SourceSettingDef; value: unknown }[]>([]);
/** 自定义下拉展开的设置 key（原生 select 在安卓 WebView 点不开，改自绘菜单） */
const openSelectKey = ref<string | null>(null);
function settingOptionText(def: SourceSettingDef, value: unknown) {
  const cur = String(value ?? def.default ?? "");
  return def.options?.find((o) => o.value === cur)?.text ?? cur ?? "请选择";
}
function pickSetting(card: SourceCard, def: SourceSettingDef, value: string) {
  openSelectKey.value = null;
  const item = expandedSettings.value.find((x) => x.def.key === def.key);
  if (item) item.value = value;
  saveSetting(card.stored, def, value);
}

function refresh() {
  storedList.value = [...loadStoredSources()];
  bumpSources();
}

const cards = computed<SourceCard[]>(() => {
  void storedList.value;
  const all: SourceCard[] = storedList.value.map((s) => ({
    id: `venera:${s.key}`, name: s.name,
    version: s.version || undefined, description: s.description || undefined,
    enabled: s.enabled, stored: s,
  }));
  // 自定义顺序（与 listSources 一致）；新装源不在顺序表里排末尾
  return sortBySourceOrder(all);
});

/** 当前首页源 id（与 HomeView 同一规则：选中的且有 explore，否则第一个有 explore 的） */
const homeSourceIds = computed(() => {
  const pick = (t: SourceType) => {
    const all = listSources(t);
    const picked = all.find((s) => s.id === homeSourceIdFor(t));
    if (picked?.explore?.length) return picked.id;
    return (all.find((s) => s.explore?.length) ?? all[0])?.id ?? "";
  };
  return { comic: pick("comic"), novel: pick("novel") };
});
const typeCounts = computed(() => ({
  comic: cards.value.filter((c) => (c.stored.type ?? "comic") === "comic").length,
  novel: cards.value.filter((c) => c.stored.type === "novel").length,
}));
const typeCards = computed(() => cards.value.filter((c) => (c.stored.type ?? "comic") === typeFilter.value));

const stateCounts = computed(() => ({
  all: typeCards.value.length,
  enabled: typeCards.value.filter((c) => c.enabled).length,
  disabled: typeCards.value.filter((c) => !c.enabled).length,
}));
const visibleCards = computed(() =>
  stateFilter.value === "all"
    ? typeCards.value
    : typeCards.value.filter((c) => c.enabled === (stateFilter.value === "enabled")));

async function addByUrl(url: string, description?: string, remember = false) {
  if (!url.trim()) { msg.value = "先粘贴源 .js 文件的 URL"; return; }
  if (remember) setLastSourceUrl(url); // 手动输入的单个源地址记住，下次自动带出
  busy.value = true; msg.value = "";
  try {
    const added = /^[{[]/.test(url.trim())
      ? addSourceFromCode(url.trim())
      : await addSourceFromUrl(url.trim(), description);
    msg.value = `已添加源「${added.name}」${added.version ? "v" + added.version : ""}`;
    typeFilter.value = added.type ?? "comic";
    refresh();
  } catch (e) {
    msg.value = e instanceof Error ? e.message : String(e);
  } finally { busy.value = false; }
}
function toggleEnabled(card: SourceCard) {
  // 允许全部停用：首页/搜索有无源空状态引导去插件仓库
  setStoredSourceEnabled(card.stored.key, !card.enabled);
  refresh();
}
function toggleAdult(card: SourceCard) {
  const adult = !card.stored.adult;
  setStoredSourceAdult(card.stored.key, adult);
  msg.value = adult
    ? `已把「${card.name}」标记为成人源（NSFW 安全模式在设置 → 屏蔽与隐私开启）`
    : `已取消「${card.name}」的成人源标记`;
  menuId.value = null;
  refresh();
}
/* 拖拽排序（照替换净化手感）：按住手柄上下拖，松手落位。
   只在「全部」状态筛选下可拖；漫画/小说各自排，合并回全局顺序时
   另一体系的源保持原槽位不动。 */
const dragId = ref("");
let dragStartY = 0, dragFromIndex = -1, dragStepPx = 110;
function onDragStart(e: PointerEvent, card: SourceCard) {
  if (stateFilter.value !== "all") { msg.value = "筛选状态下不能拖拽排序，切到「全部」再拖"; return; }
  dragId.value = card.id;
  dragStartY = e.clientY;
  dragFromIndex = typeCards.value.findIndex((c) => c.id === card.id);
  const cardEl = (e.currentTarget as HTMLElement).closest(".src-card") as HTMLElement | null;
  dragStepPx = (cardEl?.offsetHeight ?? 100) + 10;
  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
}
function onDragMove(e: PointerEvent) {
  if (!dragId.value) return;
  const step = Math.round((e.clientY - dragStartY) / dragStepPx);
  const list = typeCards.value.map((c) => c.id);
  const to = Math.min(list.length - 1, Math.max(0, dragFromIndex + step));
  const from = list.indexOf(dragId.value);
  if (to === from) return;
  const [moved] = list.splice(from, 1);
  list.splice(to, 0, moved);
  saveTypeOrder(list);
}
function onDragEnd() { dragId.value = ""; }
/** 把当前体系的新顺序合并回全局顺序表（另一体系槽位不动，新源补末尾） */
function saveTypeOrder(typeIds: string[]) {
  const typeOf = new Map(cards.value.map((c) => [c.id, c.stored.type ?? "comic"]));
  const global = [...sourceOrderIds()];
  for (const c of cards.value) if (!global.includes(c.id)) global.push(c.id);
  let i = 0;
  const merged = global.map((id) => (typeOf.get(id) === typeFilter.value ? typeIds[i++] : id));
  setSourceOrder(merged);
  refresh();
}
function moveToFront(card: SourceCard) {
  const list = typeCards.value.map((c) => c.id).filter((id) => id !== card.id);
  saveTypeOrder([card.id, ...list]);
  msg.value = `已把「${card.name}」移到最前`;
  menuId.value = null;
}
const confirmRemoveId = ref<string | null>(null);
function remove(card: SourceCard) {
  if (confirmRemoveId.value !== card.id) {
    confirmRemoveId.value = card.id;
    msg.value = `再点一次「确认删除」将删除源「${card.name}」（书架/历史保留）`;
    return;
  }
  confirmRemoveId.value = null;
  if (expandedKey.value === card.stored.key) expandedKey.value = null;
  removeStoredSource(card.stored.key);
  removeFromSourceOrder(card.id);
  msg.value = `已删除源「${card.name}」`;
  menuId.value = null;
  refresh();
}
function toggleSettings(card: SourceCard) {
  menuId.value = null;
  const s = card.stored;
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
  if (!(e.target as HTMLElement).closest(".src-select-wrap")) openSelectKey.value = null;
}
onMounted(() => document.addEventListener("click", onDocClick));
onActivated(() => refresh()); // KeepAlive 缓存：从插件仓库装完回来同步列表
onDeactivated(() => { addOpen.value = false; menuId.value = null; confirmRemoveId.value = null; });
let unregisterOverlay: (() => void) | undefined;
watch([addOpen, menuId, openSelectKey], ([add, menu, sel]) => {
  unregisterOverlay?.();
  unregisterOverlay = add || menu || sel
    ? registerBackHandler(() => {
        if (openSelectKey.value) openSelectKey.value = null;
        else if (menuId.value) menuId.value = null;
        else addOpen.value = false;
        confirmRemoveId.value = null;
        return true;
      })
    : undefined;
});
onBeforeUnmount(() => { document.removeEventListener("click", onDocClick); unregisterOverlay?.(); });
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
      <p class="manager-note">只添加可信来源的源。</p>
    </div>

    <p v-if="msg" class="manager-msg">{{ msg }}</p>

    <div class="src-filters">
      <div class="src-filter" role="tablist" aria-label="按体系筛选">
        <button :class="{ active: typeFilter === 'comic' }" @click="typeFilter = 'comic'">漫画源 {{ typeCounts.comic }}</button>
        <button :class="{ active: typeFilter === 'novel' }" @click="typeFilter = 'novel'">小说书源 {{ typeCounts.novel }}</button>
      </div>
      <div class="src-filter" role="tablist" aria-label="按状态筛选">
        <button :class="{ active: stateFilter === 'all' }" @click="stateFilter = 'all'">全部 {{ stateCounts.all }}</button>
        <button :class="{ active: stateFilter === 'enabled' }" @click="stateFilter = 'enabled'">已启用 {{ stateCounts.enabled }}</button>
        <button :class="{ active: stateFilter === 'disabled' }" @click="stateFilter = 'disabled'">已停用 {{ stateCounts.disabled }}</button>
      </div>
    </div>

    <div class="src-cards">
      <template v-for="card in visibleCards" :key="card.id">
        <div class="src-card" :class="{ disabled: !card.enabled, dragging: dragId === card.id }">
          <div class="src-card-head">
            <span class="src-drag" aria-label="拖拽排序"
              @pointerdown="onDragStart($event, card)" @pointermove="onDragMove" @pointerup="onDragEnd" @pointercancel="onDragEnd">
              <Icon name="dragHandle" :size="20" />
            </span>
            <span class="src-card-name">{{ card.name }}</span>
            <span v-if="card.id === homeSourceIds[card.stored.type ?? 'comic']" class="src-badge src-badge-home">首页源</span>
            
            <span v-if="card.stored.adult" class="src-badge src-badge-adult">18+</span>
            <span class="src-card-spacer" />
            <button
              class="switch" :class="{ on: card.enabled }" role="switch"
              :aria-checked="card.enabled" :aria-label="`${card.enabled ? '停用' : '启用'}${card.name}`"
              @click="toggleEnabled(card)"
            ><span class="switch-thumb" /></button>
            <span class="src-menu-wrap">
              <button
                class="src-menu-btn" aria-label="更多操作"
                @click="menuId = menuId === card.id ? null : card.id; confirmRemoveId = null"
              >
                <Icon name="moreVertical" :size="24" :stroke-width="3.4" />
              </button>
              <span v-if="menuId === card.id" class="src-menu">
                <button @click="toggleSettings(card)">
                  <Icon name="settings" :size="16" />源设置
                </button>
                <button @click="moveToFront(card)">
                  <Icon name="pin" :size="16" />移到最前
                </button>
                <button @click="toggleAdult(card)">
                  <Icon name="shield" :size="16" />{{ card.stored.adult ? "取消成人标记" : "标记为成人源" }}
                </button>
                <button class="danger" @click="remove(card)">
                  <Icon name="trash" :size="16" />{{ confirmRemoveId === card.id ? "确认删除" : "删除" }}
                </button>
              </span>
            </span>
          </div>
          <div class="src-card-meta">
            <span v-if="card.version">v{{ card.version }}</span>
            <span v-if="!card.enabled" class="src-card-off">已停用</span>
          </div>
          <p v-if="card.description" class="src-card-desc">{{ card.description }}</p>

          <div
            v-if="expandedKey === card.stored.key && expandedSettings.length"
            class="manager-settings src-card-settings"
          >
            <div v-for="{ def, value } in expandedSettings" :key="def.key" class="manager-setting-row">
              <label class="manager-setting-label">{{ def.title }}</label>
              <span v-if="def.type === 'select'" class="src-select-wrap">
                <button
                  class="src-select-btn" type="button"
                  :aria-expanded="openSelectKey === def.key" :aria-label="def.title"
                  @click="openSelectKey = openSelectKey === def.key ? null : def.key"
                >
                  <span>{{ settingOptionText(def, value) }}</span>
                  <Icon name="chevronDown" :size="16" />
                </button>
                <span v-if="openSelectKey === def.key" class="src-select-menu" role="listbox">
                  <button
                    v-for="o in def.options ?? []" :key="o.value" type="button" role="option"
                    :aria-selected="String(value ?? def.default ?? '') === o.value"
                    :class="{ active: String(value ?? def.default ?? '') === o.value }"
                    @click="pickSetting(card, def, o.value)"
                  >
                    <span>{{ o.text }}</span>
                    <Icon v-if="String(value ?? def.default ?? '') === o.value" name="check" :size="15" />
                  </button>
                </span>
              </span>
              <button
                v-else-if="def.type === 'switch'"
                class="switch" :class="{ on: value === true }" role="switch"
                :aria-checked="value === true" :aria-label="def.title"
                @click="saveSetting(card.stored, def, value !== true); expandedSettings = getSourceSettings(card.stored)"
              ><span class="switch-thumb" /></button>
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
        {{ !typeCards.length
          ? (typeFilter === "novel" ? "还没有小说书源，点右上角地球去插件仓库安装" : "还没有漫画源，点右上角地球去插件仓库安装")
          : "没有符合筛选的源" }}
      </p>
    </div>

  </div>
</template>
