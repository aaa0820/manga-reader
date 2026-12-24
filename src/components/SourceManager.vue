<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from "vue";
import Icon from "./Icon.vue";
import {
  bumpSources, listSources, removeFromSourceOrder, setSourceOrder,
  sortBySourceOrder, sourceOrderIds,
} from "../sources";
import {
  addSourcesFromCode, addSourcesFromUrl, getSourceSettings, importResultText,
  loadStoredSources,
  removeStoredSource, replaceStoredSources, runSourceSettingCallback, setSourceSetting,
  setStoredSourceAdult, setStoredSourceEnabled,
  type SourceSettingDef, type StoredSource,
} from "../sources/venera";
import {
  DEFAULT_CHECK_KEYWORD, UNGROUPED, displayGroupsOf, loadCheckResults,
  loadGroupOverrides, probeStoredSource, runSourceChecks, saveCheckResults,
  setGroupOverride, sourceGroupsOf,
  type SourceCheckResult,
} from "../sourceCheck";
import { getLastSourceUrl, setLastSourceUrl } from "../sourceRepos";
import { homeSourceIdFor, settings } from "../store";
import type { SourceType } from "../types";
import { registerBackHandler } from "../back";
import { clearWebCookies, hasWebCookies, openWebLogin, webLoginTarget } from "../webLogin";

/**
 * 源管理（参考插件管理页）：标题 + 插件仓库入口 + 添加单个源、
 * 状态筛选胶囊、源卡片（拖拽柄 / 首页源徽标 / 版本 / 简介 / 开关 / ⋮菜单）。
 * 只列用户添加的插件源，可拖拽排序、启停、编辑源设置与删除。
 * 源库浏览/安装在独立的插件仓库页（SourceRepoView）。
 *
 * 分组与校验照 Legado：Legado 书源按 bookSourceGroup 分组（JS 源无
 * 分组归「未分组」，也可在 ⋮菜单里手动设置分组），按组折叠展示、
 * 分组筛选、按组全开/全关/校验；「校验书源」逐个跑发现页/搜索测
 * 可用性与耗时，结果落盘显示在卡片上，可一键停用失效源。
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
  /** 实际分组（空 = 未分组） */
  groups: string[];
  /** 展示分组（未分组也给组名） */
  displayGroups: string[];
}

const storedList = ref<StoredSource[]>([...loadStoredSources()]);
const addOpen = ref(false);
/** 添加输入：URL 记住上次填的；也可粘贴书源 JSON/合集或选文件批量导入 */
const addUrl = ref(getLastSourceUrl());
const busy = ref(false);
const msg = ref("");
const stateFilter = ref<"all" | "enabled" | "disabled">("all");
const typeFilter = ref<SourceType>(settings.contentMode);
/** 分组筛选：__all__ = 全部分组，否则组名（未分组 = UNGROUPED） */
const groupFilter = ref<string>("__all__");
const collapsedGroups = ref<Set<string>>(new Set());
const groupOverrides = ref<Record<string, string>>(loadGroupOverrides());
/** 正在编辑分组的源 key 与输入框内容 */
const groupEditKey = ref<string | null>(null);
const groupEditText = ref("");
/** 上次校验结果（卡片徽标 + 校验面板共用） */
const checkResults = ref<Record<string, SourceCheckResult>>(loadCheckResults());
const checkOpen = ref(false);
const checkScope = ref<"enabled" | "filtered" | "selected">("enabled");
const checkKeyword = ref(DEFAULT_CHECK_KEYWORD);
const checking = ref(false);
const checkDone = ref(0);
const checkTotal = ref(0);
const checkLive = ref<SourceCheckResult[]>([]);
const selectedKeys = ref<Set<string>>(new Set());
const confirmDisableFailed = ref(false);
const checkStopRequested = ref(false);
/** 打开 ⋮ 菜单的卡片 id */
const menuId = ref<string | null>(null);
/** ⋮菜单是否向上展开（靠下源向下会被底栏/屏幕截断，删除点不到） */
const menuUp = ref(false);
function toggleMenu(e: MouseEvent, card: SourceCard) {
  if (menuId.value === card.id) { menuId.value = null; return; }
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const menuH = canWebLogin(card) ? 470 : 380; // 6 项菜单实测约 310 + 底栏约 70，估小了删除会被底栏盖住
  menuUp.value = window.innerHeight - rect.bottom < menuH && rect.top > 320;
  menuId.value = card.id;
  confirmRemoveId.value = null;
}
/** 网页登录（只对声明 loginUrl 的 Legado / JS 源显示）：WebView 过验证/登录，cookie 回填 */
const webLoginBusy = ref(false);
const cookieTick = ref(0);
function canWebLogin(card: SourceCard): boolean {
  return !!webLoginTarget(card.stored);
}
function hasCookies(card: SourceCard): boolean {
  void cookieTick.value;
  return hasWebCookies(card.stored);
}
async function doWebLogin(card: SourceCard) {
  menuId.value = null;
  if (webLoginBusy.value) return;
  webLoginBusy.value = true;
  try {
    const r = await openWebLogin(card.stored);
    cookieTick.value++;
    if (r && r.count > 0) {
      msg.value = `「${card.name}」已保存 ${r.count} 条登录/验证 cookie` +
        (r.hasCfClearance ? "（含 cf_clearance）" : "（未抓到 cf_clearance，若仍被验证拦请再过一次）") +
        "，现在可以搜索阅读了";
    } else if (r) {
      msg.value = "没拿到 cookie：先在网页里过完验证/登录，再点右上角「完成」";
    }
  } catch (e) {
    msg.value = e instanceof Error ? e.message : String(e);
  } finally {
    webLoginBusy.value = false;
  }
}
async function doClearCookies(card: SourceCard) {
  menuId.value = null;
  await clearWebCookies(card.stored);
  cookieTick.value++;
  msg.value = `已清除「${card.name}」的登录/验证 cookie`;
}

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
  const overrides = groupOverrides.value;
  const all: SourceCard[] = storedList.value.map((s) => ({
    id: `venera:${s.key}`, name: s.name,
    version: s.version || undefined, description: s.description || undefined,
    enabled: s.enabled, stored: s,
    groups: sourceGroupsOf(s, overrides),
    displayGroups: displayGroupsOf(s, overrides),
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
const stateCards = computed(() =>
  stateFilter.value === "all"
    ? typeCards.value
    : typeCards.value.filter((c) => c.enabled === (stateFilter.value === "enabled")));

/** 分组筛选胶囊：组名 + 当前体系/状态下的数量，未分组排最后 */
const groupChips = computed(() => {
  const counts = new Map<string, number>();
  for (const c of stateCards.value) {
    for (const g of c.displayGroups) counts.set(g, (counts.get(g) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([a], [b]) => (a === UNGROUPED ? 1 : b === UNGROUPED ? -1 : a.localeCompare(b, "zh")))
    .map(([name, count]) => ({ name, count }));
});
const hasNamedGroups = computed(() =>
  groupChips.value.some((g) => g.name !== UNGROUPED));

/** 按分组折叠展示的数据：多分组源在每个组里都出现（与 Legado 一致），
 * 组内保持自定义顺序，未分组排最后 */
const groupedCards = computed(() => {
  const groups = new Map<string, SourceCard[]>();
  for (const c of stateCards.value) {
    for (const g of c.displayGroups) {
      if (groupFilter.value !== "__all__" && g !== groupFilter.value) continue;
      const list = groups.get(g) ?? [];
      list.push(c);
      groups.set(g, list);
    }
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === UNGROUPED ? 1 : b === UNGROUPED ? -1 : a.localeCompare(b, "zh")))
    .map(([name, list]) => ({
      name,
      cards: list,
      enabledCount: list.filter((c) => c.enabled).length,
    }));
});
/** 当前筛选下实际可见的源（去重，校验「当前筛选」与空状态用） */
const visibleCards = computed(() => {
  const seen = new Set<string>();
  return groupedCards.value.flatMap((g) => g.cards).filter((c) => {
    if (seen.has(c.id)) return false;
    seen.add(c.id);
    return true;
  });
});

/** 切体系/状态后当前分组可能不存在，筛选自动回全部分组，免得列表空了还找不到原因 */
watch(groupChips, (chips) => {
  if (groupFilter.value !== "__all__" && !chips.some((g) => g.name === groupFilter.value)) {
    groupFilter.value = "__all__";
  }
});

function toggleGroupFold(name: string) {
  const next = new Set(collapsedGroups.value);
  if (next.has(name)) next.delete(name);
  else next.add(name);
  collapsedGroups.value = next;
}
function foldAllGroups(fold: boolean) {
  collapsedGroups.value = fold
    ? new Set(groupedCards.value.map((g) => g.name))
    : new Set();
}

async function addByUrl(url: string, description?: string, remember = false) {
  const input = url.trim();
  if (!input) { msg.value = "先粘贴源 URL、书源 JSON 或书源合集"; return; }
  // 粘贴的 JSON/合集不记进「上次 URL」，免得下次打开面板塞满整段文本
  if (remember && /^https?:\/\//i.test(input)) setLastSourceUrl(input);
  busy.value = true; msg.value = "";
  try {
    const result = /^[{[]/.test(input)
      ? addSourcesFromCode(input)
      : await addSourcesFromUrl(input, description);
    msg.value = importResultText(result);
    typeFilter.value = result.added[0]?.type ?? "comic";
    if (/^[{[]/.test(input)) addUrl.value = "";
    refresh();
  } catch (e) {
    msg.value = e instanceof Error ? e.message : String(e);
  } finally { busy.value = false; }
}

/** 从文件导入：.json 书源/合集、.js 漫画源都认，批量报数 */
async function addByFile(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  busy.value = true; msg.value = "";
  try {
    const text = await file.text();
    const result = addSourcesFromCode(text);
    msg.value = importResultText(result);
    typeFilter.value = result.added[0]?.type ?? "comic";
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
/** 批量启停：整表替换一次落盘，避免逐个 setStoredSourceEnabled 反复写大 JSON */
function bulkSetEnabled(keys: Set<string>, enabled: boolean) {
  if (!keys.size) return;
  replaceStoredSources(loadStoredSources().map((s) =>
    keys.has(s.key) && s.enabled !== enabled ? { ...s, enabled } : s));
  refresh();
}
/** 按组全开/全关（当前体系内该组全部源，不受状态/分组筛选影响） */
function setGroupEnabled(groupName: string, enabled: boolean) {
  const keys = new Set(typeCards.value
    .filter((c) => c.displayGroups.includes(groupName))
    .map((c) => c.stored.key));
  bulkSetEnabled(keys, enabled);
  msg.value = `已${enabled ? "启用" : "停用"}「${groupName}」分组的 ${keys.size} 个源`;
}

/* 手动设置分组（覆盖 Legado 自带分组；恢复默认删覆盖） */
function startGroupEdit(card: SourceCard) {
  menuId.value = null;
  groupEditKey.value = card.stored.key;
  groupEditText.value = card.groups.join(",");
}
function saveGroupEdit(card: SourceCard) {
  setGroupOverride(card.stored.key, groupEditText.value);
  groupOverrides.value = loadGroupOverrides();
  groupEditKey.value = null;
  msg.value = groupEditText.value.trim()
    ? `已把「${card.name}」分到 ${groupEditText.value.trim()}`
    : `已把「${card.name}」移到未分组`;
}
function resetGroupEdit(card: SourceCard) {
  setGroupOverride(card.stored.key, null);
  groupOverrides.value = loadGroupOverrides();
  groupEditKey.value = null;
  msg.value = `已恢复「${card.name}」的自带分组`;
}

/* ---------- 校验书源（照 Legado） ---------- */

const checkSummary = computed(() => {
  const list = checkLive.value;
  return {
    ok: list.filter((r) => r.status === "ok").length,
    empty: list.filter((r) => r.status === "empty").length,
    fail: list.filter((r) => r.status === "fail" || r.status === "timeout").length,
  };
});
/** 结果列表排序：失效在前、为空次之、可用按耗时降序，方便先处理坏的 */
const sortedCheckLive = computed(() => {
  const rank = { fail: 0, timeout: 0, empty: 1, ok: 2 } as const;
  return [...checkLive.value].sort(
    (a, b) => rank[a.status] - rank[b.status] || b.ms - a.ms);
});
const failedEnabledKeys = computed(() => new Set(checkLive.value
  .filter((r) => r.status === "fail" || r.status === "timeout")
  .map((r) => r.key)
  .filter((key) => storedList.value.some((s) => s.key === key && s.enabled))));

function checkTargets(): StoredSource[] {
  if (checkScope.value === "enabled") {
    return typeCards.value.filter((c) => c.enabled).map((c) => c.stored);
  }
  if (checkScope.value === "filtered") return visibleCards.value.map((c) => c.stored);
  return cards.value.filter((c) => selectedKeys.value.has(c.stored.key)).map((c) => c.stored);
}

async function runCheck(targets: StoredSource[]) {
  if (checking.value) return;
  if (!targets.length) {
    msg.value = checkScope.value === "selected"
      ? "先在源卡片上勾选要校验的源"
      : "没有可校验的源（当前体系没有启用的源）";
    return;
  }
  checkOpen.value = true;
  checking.value = true;
  checkStopRequested.value = false;
  confirmDisableFailed.value = false;
  checkDone.value = 0;
  checkTotal.value = targets.length;
  checkLive.value = [];
  msg.value = `正在校验 ${targets.length} 个源（并发 3，先发现页后搜索）…`;
  try {
    const results = await runSourceChecks(
      targets.map((s) => ({
        key: s.key, name: s.name,
        probe: () => probeStoredSource(s, checkKeyword.value),
      })),
      {
        shouldStop: () => checkStopRequested.value,
        onResult: (result, done) => {
          checkDone.value = done;
          checkLive.value = [...checkLive.value, result];
        },
      },
    );
    checkResults.value = saveCheckResults(
      results, new Set(loadStoredSources().map((s) => s.key)));
    const { ok, empty, fail } = checkSummary.value;
    msg.value = `校验完成：可用 ${ok}、结果为空 ${empty}、失效 ${fail}`
      + (checkStopRequested.value && results.length < targets.length
        ? `（已停止，${targets.length - results.length} 个未校验）` : "");
  } finally {
    checking.value = false;
  }
}
function checkGroup(groupName: string) {
  const targets = typeCards.value
    .filter((c) => c.displayGroups.includes(groupName))
    .map((c) => c.stored);
  void runCheck(targets);
}
function checkOne(card: SourceCard) {
  menuId.value = null;
  void runCheck([card.stored]);
}
function disableFailed() {
  const keys = failedEnabledKeys.value;
  if (!keys.size) return;
  if (!confirmDisableFailed.value) {
    confirmDisableFailed.value = true;
    msg.value = `再点一次确认停用 ${keys.size} 个失效源（结果为空的不停用）`;
    return;
  }
  confirmDisableFailed.value = false;
  bulkSetEnabled(keys, false);
  msg.value = `已停用 ${keys.size} 个失效源`;
}
function disableOneResult(result: SourceCheckResult) {
  bulkSetEnabled(new Set([result.key]), false);
  msg.value = `已停用「${result.name}」`;
}
function isResultEnabled(result: SourceCheckResult): boolean {
  return storedList.value.some((s) => s.key === result.key && s.enabled);
}
function toggleSelected(card: SourceCard) {
  const next = new Set(selectedKeys.value);
  if (next.has(card.stored.key)) next.delete(card.stored.key);
  else next.add(card.stored.key);
  selectedKeys.value = next;
}
function checkStatusText(r: SourceCheckResult): string {
  const secs = `${(r.ms / 1000).toFixed(1)}s`;
  if (r.status === "ok") return `可用 ${secs}`;
  if (r.status === "empty") return `结果为空 ${secs}`;
  if (r.status === "timeout") return `超时 ${secs}`;
  return `失效 ${secs}`;
}

/* 拖拽排序（照替换净化手感）：按住手柄上下拖，松手落位。
   分组展示后只在组内拖（跨组靠改分组），筛选/折叠下也能拖：
   先重排当前可见序列，再把新序列填回它在全序里占的槽位，
   没露面的源（另一体系/被筛选/折叠组）槽位不动。 */
const dragId = ref("");
const dragGroup = ref("");
let dragStartY = 0, dragFromIndex = -1, dragStepPx = 110;
/** 当前展开可见的卡片序列（组序+组内序，多分组源只取第一次出现） */
function visibleSequence(): { group: string; card: SourceCard }[] {
  const seen = new Set<string>();
  const out: { group: string; card: SourceCard }[] = [];
  for (const g of groupedCards.value) {
    if (collapsedGroups.value.has(g.name)) continue;
    for (const card of g.cards) {
      if (seen.has(card.id)) continue;
      seen.add(card.id);
      out.push({ group: g.name, card });
    }
  }
  return out;
}
function onDragStart(e: PointerEvent, card: SourceCard, groupName: string) {
  dragId.value = card.id;
  dragGroup.value = groupName;
  dragStartY = e.clientY;
  dragFromIndex = visibleSequence().findIndex((x) => x.card.id === card.id);
  const cardEl = (e.currentTarget as HTMLElement).closest(".src-card") as HTMLElement | null;
  dragStepPx = (cardEl?.offsetHeight ?? 100) + 10;
  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
}
function onDragMove(e: PointerEvent) {
  if (!dragId.value) return;
  const seq = visibleSequence();
  const from = seq.findIndex((x) => x.card.id === dragId.value);
  if (from < 0) return;
  // 目标位置钳在同一组的可见区间内
  let lo = from, hi = from;
  while (lo > 0 && seq[lo - 1].group === dragGroup.value) lo--;
  while (hi < seq.length - 1 && seq[hi + 1].group === dragGroup.value) hi++;
  const step = Math.round((e.clientY - dragStartY) / dragStepPx);
  const to = Math.min(hi, Math.max(lo, dragFromIndex + step));
  if (to === from) return;
  const ids = seq.map((x) => x.card.id);
  const [moved] = ids.splice(from, 1);
  ids.splice(to, 0, moved);
  // 可见新序列填回全序槽位
  const visibleSet = new Set(ids);
  let i = 0;
  const full = typeCards.value.map((c) => (visibleSet.has(c.id) ? ids[i++] : c.id));
  saveTypeOrder(full);
}
function onDragEnd() { dragId.value = ""; dragGroup.value = ""; }
/* 左滑删除：横滑露红色删除钮（84px），点删除走现有两段确认 remove()。
   与拖拽排序分工：拖拽柄上下拖排序（touch-action:none），卡片本体横滑删除
   （touch-action:pan-y 纵向滚动不抢）；按钮/输入/菜单/拖拽柄上不起滑。 */
const SWIPE_W = 84;
const swipeOpenId = ref("");
const swipeX = ref(0);
const swipeId = ref("");
let swipeStartX = 0, swipeStartY = 0, swipeBase = 0, swipeLocked = false;
function swipeOffset(card: SourceCard): number {
  if (swipeId.value === card.id) return swipeX.value;
  return swipeOpenId.value === card.id ? SWIPE_W : 0;
}
function onSwipeDown(e: PointerEvent, card: SourceCard) {
  if (dragId.value || expandedKey.value === card.stored.key || groupEditKey.value === card.stored.key) return;
  if ((e.target as HTMLElement).closest("button, input, select, textarea, .src-drag, .src-menu, .src-swipe-del")) return;
  swipeId.value = card.id; swipeStartX = e.clientX; swipeStartY = e.clientY;
  swipeBase = swipeOpenId.value === card.id ? SWIPE_W : 0;
  swipeX.value = swipeBase; swipeLocked = false;
}
function onSwipeMove(e: PointerEvent, card: SourceCard) {
  if (swipeId.value !== card.id) return;
  const dx = e.clientX - swipeStartX, dy = e.clientY - swipeStartY;
  if (!swipeLocked) {
    if (Math.abs(dx) < 10) return;
    if (Math.abs(dx) < Math.abs(dy) * 1.5) { swipeId.value = ""; swipeX.value = 0; return; }
    swipeLocked = true;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  }
  swipeX.value = Math.min(SWIPE_W, Math.max(0, swipeBase - dx));
}
function onSwipeUp(card: SourceCard) {
  if (swipeId.value !== card.id) return;
  if (swipeLocked) swipeOpenId.value = swipeX.value > SWIPE_W / 2 ? card.id : "";
  else if (swipeOpenId.value === card.id) swipeOpenId.value = "";
  else if (swipeOpenId.value) swipeOpenId.value = "";
  swipeId.value = ""; swipeX.value = 0; swipeLocked = false;
}
function swipeRemove(card: SourceCard) {
  remove(card);
  if (confirmRemoveId.value !== card.id) swipeOpenId.value = "";
}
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
watch(
  [addOpen, menuId, openSelectKey, checkOpen, groupEditKey],
  ([add, menu, sel, check, groupEdit]) => {
    unregisterOverlay?.();
    unregisterOverlay = (add || menu || sel || check || groupEdit)
      ? registerBackHandler(() => {
          if (openSelectKey.value) openSelectKey.value = null;
          else if (menuId.value) menuId.value = null;
          else if (groupEditKey.value) groupEditKey.value = null;
          else if (addOpen.value) addOpen.value = false;
          else checkOpen.value = false;
          confirmRemoveId.value = null;
          return true;
        })
      : undefined;
  },
);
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
      <textarea
        v-model="addUrl" class="src-add-input" rows="3"
        placeholder="粘贴源 URL，或阅读书源 JSON / 书源合集（数组）批量导入"
      ></textarea>
      <div class="src-add-actions">
        <button class="btn-tonal manager-add-btn" :disabled="busy" @click="addByUrl(addUrl, undefined, true)">
          {{ busy ? "导入中…" : "添加 / 导入" }}
        </button>
        <label class="btn-tonal manager-add-btn src-file-btn">
          从文件导入
          <input type="file" accept=".json,.js,.txt" hidden @change="addByFile" />
        </label>
      </div>
      <button class="src-repo-link" @click="emit('goRepo')">
        <Icon name="globe" :size="18" />去插件仓库浏览安装（漫画源和小说书源都能装）
        <Icon name="chevronRight" :size="16" />
      </button>
      <p class="manager-note">漫画源（Venera JS）和小说书源（阅读/Legado JSON）都能加；合集一次批量导入，同地址自动覆盖。只添加可信来源的源。</p>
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
      <div v-if="hasNamedGroups" class="src-filter" role="tablist" aria-label="按分组筛选">
        <button :class="{ active: groupFilter === '__all__' }" @click="groupFilter = '__all__'">全部分组</button>
        <button
          v-for="g in groupChips" :key="g.name"
          :class="{ active: groupFilter === g.name }"
          @click="groupFilter = g.name"
        >{{ g.name }} {{ g.count }}</button>
      </div>
    </div>

    <div v-if="typeCards.length" class="src-toolbar">
      <button class="btn-tonal src-check-toggle" @click="checkOpen = !checkOpen">
        <Icon name="shield" :size="16" />校验书源
        <Icon :name="checkOpen ? 'chevronUp' : 'chevronDown'" :size="15" />
      </button>
      <span class="src-card-spacer" />
      <template v-if="groupedCards.length > 1">
        <button class="src-text-btn" @click="foldAllGroups(true)">全部折叠</button>
        <button class="src-text-btn" @click="foldAllGroups(false)">全部展开</button>
      </template>
    </div>

    <div v-if="checkOpen" class="src-check-panel">
      <div class="src-filter" role="tablist" aria-label="校验范围">
        <button :class="{ active: checkScope === 'enabled' }" @click="checkScope = 'enabled'">全部启用</button>
        <button :class="{ active: checkScope === 'filtered' }" @click="checkScope = 'filtered'">当前筛选</button>
        <button :class="{ active: checkScope === 'selected' }" @click="checkScope = 'selected'">
          已勾选 {{ selectedKeys.size }}
        </button>
      </div>
      <div class="src-check-row">
        <label class="src-check-keyword">
          校验关键词
          <input v-model="checkKeyword" type="text" placeholder="搜索兜底用" />
        </label>
        <button
          v-if="!checking" class="btn-tonal src-check-start"
          @click="runCheck(checkTargets())"
        >开始校验</button>
        <button
          v-else class="btn-tonal danger src-check-start"
          @click="checkStopRequested = true"
        >停止</button>
      </div>
      <p class="src-check-note">
        逐个跑发现页（失败再跑搜索），并发 3、单源超时 20 秒。
        {{ checkScope === "selected" ? "在下方源卡片上勾选要校验的源。" : "" }}
      </p>
      <template v-if="checkTotal">
        <div class="src-check-progress" role="progressbar" :aria-valuenow="checkDone" :aria-valuemax="checkTotal">
          <span :style="{ width: `${checkTotal ? (checkDone / checkTotal) * 100 : 0}%` }" />
        </div>
        <p class="src-check-summary">
          {{ checking ? `校验中 ${checkDone}/${checkTotal}` : `已校验 ${checkDone}/${checkTotal}` }}
          · 可用 {{ checkSummary.ok }} · 结果为空 {{ checkSummary.empty }} · 失效 {{ checkSummary.fail }}
        </p>
      </template>
      <div v-if="checkLive.length" class="src-check-results">
        <div
          v-for="r in sortedCheckLive" :key="r.key"
          class="src-check-result" :class="`status-${r.status}`"
        >
          <span class="src-check-result-main">
            <span class="src-check-result-name">{{ r.name }}</span>
            <span class="src-check-result-detail">
              {{ checkStatusText(r) }}
              <template v-if="r.status === 'ok'">· {{ r.via }} {{ r.count }} 条</template>
              <template v-else-if="r.error">· {{ r.error }}</template>
            </span>
          </span>
          <button
            v-if="r.status !== 'ok' && isResultEnabled(r)"
            class="src-text-btn danger" @click="disableOneResult(r)"
          >停用</button>
        </div>
      </div>
      <div v-if="checkLive.length && !checking" class="src-check-actions">
        <button
          v-if="failedEnabledKeys.size" class="btn-tonal danger"
          @click="disableFailed"
        >{{ confirmDisableFailed ? `确认停用 ${failedEnabledKeys.size} 个失效源` : `一键停用失效源（${failedEnabledKeys.size}）` }}</button>
        <button
          class="btn-tonal"
          @click="checkLive = []; checkTotal = 0; checkDone = 0; confirmDisableFailed = false"
        >清除结果</button>
      </div>
    </div>

    <div class="src-cards">
      <template v-for="group in groupedCards" :key="group.name">
        <div class="src-group-head">
          <button
            class="src-group-fold" :aria-expanded="!collapsedGroups.has(group.name)"
            @click="toggleGroupFold(group.name)"
          >
            <Icon :name="collapsedGroups.has(group.name) ? 'chevronRight' : 'chevronDown'" :size="17" />
            <span class="src-group-name">{{ group.name }}</span>
            <span class="src-group-count">{{ group.enabledCount }}/{{ group.cards.length }} 启用</span>
          </button>
          <span class="src-card-spacer" />
          <button class="src-text-btn" @click="setGroupEnabled(group.name, true)">全开</button>
          <button class="src-text-btn" @click="setGroupEnabled(group.name, false)">全关</button>
          <button class="src-text-btn" :disabled="checking" @click="checkGroup(group.name)">校验本组</button>
        </div>
        <template v-if="!collapsedGroups.has(group.name)">
      <template v-for="card in group.cards" :key="`${group.name}:${card.id}`">
        <div class="src-swipe" :class="{ 'menu-open': menuId === card.id }">
          <button class="src-swipe-del" :aria-label="`删除${card.name}`" @click="swipeRemove(card)">
            <Icon name="trash" :size="20" /><span>{{ confirmRemoveId === card.id ? "确认删除" : "删除" }}</span>
          </button>
        <div class="src-card" :class="{ disabled: !card.enabled, dragging: dragId === card.id, swiping: swipeId === card.id }"
          :style="{ transform: `translateX(${-swipeOffset(card)}px)` }"
          @pointerdown="onSwipeDown($event, card)" @pointermove="onSwipeMove($event, card)"
          @pointerup="onSwipeUp(card)" @pointercancel="onSwipeUp(card)">
          <div class="src-card-head">
            <button
              v-if="checkOpen && checkScope === 'selected'"
              class="src-check-box" :class="{ checked: selectedKeys.has(card.stored.key) }"
              role="checkbox" :aria-checked="selectedKeys.has(card.stored.key)"
              :aria-label="`勾选${card.name}参与校验`"
              @click="toggleSelected(card)"
            >
              <Icon v-if="selectedKeys.has(card.stored.key)" name="check" :size="15" />
            </button>
            <span class="src-drag" aria-label="拖拽排序"
              @pointerdown="onDragStart($event, card, group.name)" @pointermove="onDragMove" @pointerup="onDragEnd" @pointercancel="onDragEnd">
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
                @click="toggleMenu($event, card)"
              >
                <Icon name="moreVertical" :size="24" :stroke-width="3.4" />
              </button>
              <span v-if="menuId === card.id" class="src-menu" :class="{ up: menuUp }">
                <button @click="toggleSettings(card)">
                  <Icon name="settings" :size="16" />源设置
                </button>
                <button v-if="canWebLogin(card)" :disabled="webLoginBusy" @click="doWebLogin(card)">
                  <Icon name="globe" :size="16" />网页登录
                </button>
                <button v-if="canWebLogin(card) && hasCookies(card)" @click="doClearCookies(card)">
                  <Icon name="trash" :size="16" />清除登录
                </button>
                <button @click="startGroupEdit(card)">
                  <Icon name="layers" :size="16" />设置分组
                </button>
                <button :disabled="checking" @click="checkOne(card)">
                  <Icon name="shield" :size="16" />校验此源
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
            <span v-for="g in card.groups" :key="g" class="src-group-badge">{{ g }}</span>
            <span
              v-if="checkResults[card.stored.key]"
              class="src-check-badge" :class="`status-${checkResults[card.stored.key].status}`"
              :title="checkResults[card.stored.key].error ?? ''"
            >{{ checkStatusText(checkResults[card.stored.key]) }}</span>
            <span v-if="canWebLogin(card) && hasCookies(card)" class="src-group-badge">已登录</span>
            <span v-if="!card.enabled" class="src-card-off">已停用</span>
          </div>
          <p v-if="card.description" class="src-card-desc">{{ card.description }}</p>

          <div v-if="groupEditKey === card.stored.key" class="src-group-edit">
            <input
              v-model="groupEditText" type="text"
              placeholder="分组名，多个用逗号分隔，留空 = 未分组"
              aria-label="分组名"
            />
            <div class="src-group-edit-actions">
              <button class="btn-tonal" @click="saveGroupEdit(card)">保存分组</button>
              <button class="btn-tonal" @click="resetGroupEdit(card)">恢复自带分组</button>
              <button class="btn-tonal" @click="groupEditKey = null">取消</button>
            </div>
          </div>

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
        </div>
      </template>
        </template>
      </template>
      <p v-if="!visibleCards.length" class="src-empty">
        {{ !typeCards.length
          ? (typeFilter === "novel" ? "还没有小说书源，点右上角地球去插件仓库安装" : "还没有漫画源，点右上角地球去插件仓库安装")
          : "没有符合筛选的源" }}
      </p>
    </div>

  </div>
</template>

<style scoped>
/* 批量导入面板：粘贴合集/文件导入 */
.src-add-input {
  width: 100%; box-sizing: border-box; resize: vertical; min-height: 64px;
  border: 1px solid var(--outline); border-radius: 14px;
  background: var(--surface); color: var(--text);
  padding: 10px 12px; font: inherit; font-size: 13.5px; line-height: 1.5;
}
.src-add-input:focus { border-color: var(--primary); outline: none; }
.src-add-input::placeholder { color: var(--muted); }
.src-add-actions { display: flex; gap: 10px; margin-top: 10px; }
.src-add-actions .manager-add-btn { flex: 1; text-align: center; cursor: pointer; }
/* 分组/校验新增样式（style.css 由其他批维护，这里自带 scoped） */
.src-toolbar { display: flex; align-items: center; gap: 8px; }
.src-check-toggle {
  display: inline-flex; align-items: center; gap: 6px;
  margin-top: 0; padding: 9px 16px; font-size: 13.5px; min-height: 40px;
}
.src-text-btn {
  padding: 7px 10px; border-radius: 999px; flex: none;
  font-size: 13px; font-weight: 600; color: var(--primary);
}
.src-text-btn:active { background: var(--surface-2); }
.src-text-btn.danger { color: var(--error); }
.src-text-btn:disabled { opacity: 0.4; }

.src-group-head {
  display: flex; align-items: center; gap: 2px;
  padding: 8px 2px 0;
}
.src-group-fold {
  display: flex; align-items: center; gap: 5px; min-width: 0;
  padding: 6px 4px; color: var(--text);
}
.src-group-name { font-size: 14.5px; font-weight: 700; }
.src-group-count { font-size: 12px; color: var(--muted); font-weight: 500; }
.src-group-badge {
  padding: 2px 7px; border-radius: 7px; font-size: 11px; font-weight: 600;
  background: var(--surface-2); color: var(--text-2);
}
.src-group-edit {
  margin-top: 12px; padding: 12px; border-radius: 14px;
  background: var(--surface-2);
  display: flex; flex-direction: column; gap: 10px;
}
.src-group-edit input {
  width: 100%; border: 1px solid var(--outline); border-radius: 12px;
  background: var(--surface); color: var(--text);
  padding: 10px 12px; font: inherit;
}
.src-group-edit-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.src-group-edit-actions .btn-tonal { margin-top: 0; padding: 8px 14px; font-size: 13px; min-height: 40px; }

.src-check-box {
  width: 24px; height: 24px; border-radius: 8px; flex: none;
  border: 2px solid var(--outline); background: var(--surface);
  display: flex; align-items: center; justify-content: center; color: var(--on-primary);
}
.src-check-box.checked { background: var(--primary); border-color: var(--primary); }

.src-check-panel {
  display: flex; flex-direction: column; gap: 10px; align-items: flex-start;
  background: var(--surface); border: 1px solid var(--divider);
  border-radius: 20px; padding: 14px; box-shadow: var(--card-shadow);
}
.src-check-row { display: flex; align-items: flex-end; gap: 10px; width: 100%; }
.src-check-keyword {
  flex: 1; display: flex; flex-direction: column; gap: 5px;
  font-size: 12.5px; color: var(--muted); font-weight: 600;
}
.src-check-keyword input {
  border: 1px solid var(--outline); border-radius: 12px;
  background: var(--surface-2); color: var(--text);
  padding: 9px 12px; font: inherit; font-size: 14px;
}
.src-check-start { margin-top: 0; padding: 10px 20px; font-size: 14px; min-height: 44px; }
.src-check-note { margin: 0; font-size: 12px; color: var(--muted); line-height: 1.5; }
.src-check-progress {
  width: 100%; height: 8px; border-radius: 999px;
  background: var(--surface-2); overflow: hidden;
}
.src-check-progress span {
  display: block; height: 100%; border-radius: 999px;
  background: var(--primary); transition: width 0.25s ease;
}
.src-check-summary { margin: 0; font-size: 13px; font-weight: 600; color: var(--text-2); }
.src-check-results { display: flex; flex-direction: column; width: 100%; }
.src-check-result {
  display: flex; align-items: center; gap: 8px;
  padding: 9px 2px; border-top: 1px solid var(--divider);
}
.src-check-result-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.src-check-result-name {
  font-size: 14px; font-weight: 600; color: var(--text);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.src-check-result-detail { font-size: 12px; color: var(--muted); word-break: break-all; }
.src-check-result.status-ok .src-check-result-detail { color: #2e7d32; }
:root[data-theme="dark"] .src-check-result.status-ok .src-check-result-detail { color: #81c784; }
.src-check-result.status-empty .src-check-result-detail { color: #b26a00; }
:root[data-theme="dark"] .src-check-result.status-empty .src-check-result-detail { color: #ffb74d; }
.src-check-result.status-fail .src-check-result-detail,
.src-check-result.status-timeout .src-check-result-detail { color: var(--error); }
.src-check-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.src-check-actions .btn-tonal { margin-top: 0; padding: 9px 16px; font-size: 13.5px; min-height: 42px; }

.src-check-badge {
  padding: 2px 7px; border-radius: 7px; font-size: 11px; font-weight: 700;
  background: var(--surface-2); color: var(--muted);
}
.src-check-badge.status-ok { background: color-mix(in srgb, #2e7d32 14%, var(--surface)); color: #2e7d32; }
:root[data-theme="dark"] .src-check-badge.status-ok { color: #81c784; }
.src-check-badge.status-empty { background: color-mix(in srgb, #b26a00 14%, var(--surface)); color: #b26a00; }
:root[data-theme="dark"] .src-check-badge.status-empty { color: #ffb74d; }
.src-check-badge.status-fail, .src-check-badge.status-timeout {
  background: color-mix(in srgb, var(--error) 12%, var(--surface)); color: var(--error);
}

.src-swipe { position: relative; border-radius: 18px; overflow: hidden; }
/* ⋮菜单打开时放开裁剪并抬到相邻卡片之上，否则菜单被卡片底边切掉 */
.src-swipe.menu-open { overflow: visible; z-index: 30; }
.src-swipe.menu-open .src-swipe-del { display: none; }
.src-swipe .src-card { position: relative; z-index: 1; touch-action: pan-y; transition: transform .22s ease; }
.src-swipe .src-card.swiping { transition: none; }
.src-swipe-del {
  position: absolute; top: 0; right: 0; bottom: 0; width: 84px;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
  background: #e53935; color: #fff; font-size: 13px; font-weight: 600;
}
</style>
