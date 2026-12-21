<script setup lang="ts">
import { computed, ref } from "vue";
import Icon from "./Icon.vue";
import {
  replaceRules, sortedRules, emptyRule, saveRule, deleteRule, renumberRules,
  importRules, exportRules, validatePattern, type ReplaceRule,
} from "../replaceRules";

/** 替换净化页（照 Legado 截图）：列表/搜索/拖拽排序/开关/编辑/导入导出 */
const props = defineProps<{ bookName?: string; sourceName?: string }>();
const emit = defineEmits<{ close: [] }>();

const query = ref("");
const groupFilter = ref("");
const showGroupMenu = ref(false);
const showTopMenu = ref(false);
const menuRuleId = ref("");
const editing = ref<ReplaceRule | null>(null);
const editError = ref("");
const showImport = ref(false);
const showExport = ref(false);
const importText = ref("");
const exportText = ref("");
const toast = ref("");
let toastTimer: ReturnType<typeof setTimeout> | undefined;
function showToast(m: string) {
  toast.value = m; clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.value = "", 3000);
}

const groups = computed(() =>
  [...new Set(replaceRules.map(r => r.group).filter(Boolean))].sort());
const visible = computed(() => {
  const q = query.value.trim().toLowerCase();
  return sortedRules().filter(r =>
    (!groupFilter.value || r.group === groupFilter.value) &&
    (!q || r.name.toLowerCase().includes(q) || r.pattern.toLowerCase().includes(q) ||
      r.replacement.toLowerCase().includes(q) || r.scope.toLowerCase().includes(q)));
});

function toggleRule(r: ReplaceRule, on: boolean) {
  const target = replaceRules.find(x => x.id === r.id);
  if (target) target.isEnabled = on;
}
function startAdd() {
  editing.value = emptyRule(replaceRules.length);
  editError.value = "";
}
function startEdit(r: ReplaceRule) {
  editing.value = { ...r };
  editError.value = "";
  menuRuleId.value = "";
}
function saveEdit() {
  const r = editing.value;
  if (!r) return;
  if (!r.name.trim()) r.name = r.pattern;
  const err = validatePattern(r.pattern, r.isRegex);
  if (err) { editError.value = err; return; }
  if (!r.scopeTitle && !r.scopeContent) {
    editError.value = "至少选一个作用位置（标题或正文）";
    return;
  }
  saveRule({ ...r });
  editing.value = null;
  showToast("规则已保存");
}
function removeRule(r: ReplaceRule) {
  deleteRule(r.id);
  menuRuleId.value = "";
  showToast("规则已删除");
}
function toTop(r: ReplaceRule) {
  const list = sortedRules().filter(x => x.id !== r.id);
  renumberRules([replaceRules.find(x => x.id === r.id)!, ...list]);
  menuRuleId.value = "";
}
function setAllEnabled(on: boolean) {
  for (const r of replaceRules) r.isEnabled = on;
  showTopMenu.value = false;
  showToast(on ? "已全部启用" : "已全部停用");
}
function deleteDisabled() {
  const before = replaceRules.length;
  replaceRules.splice(0, replaceRules.length, ...replaceRules.filter(r => r.isEnabled));
  showTopMenu.value = false;
  showToast(`已删除 ${before - replaceRules.length} 条停用规则`);
}
function doImport() {
  try {
    const { added, skipped } = importRules(importText.value);
    showImport.value = false;
    importText.value = "";
    showToast(`导入完成：新增 ${added} 条，跳过重复/无效 ${skipped} 条`);
  } catch (e) {
    showToast(`导入失败：${e instanceof Error ? e.message : String(e)}`);
  }
}
async function onImportFile(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  importText.value = await file.text();
  doImport();
}
function openExport() {
  exportText.value = exportRules();
  showExport.value = true;
  showTopMenu.value = false;
}
async function copyExport() {
  try { await navigator.clipboard.writeText(exportText.value); showToast("规则 JSON 已复制"); }
  catch { showToast("复制失败，请长按文本手动复制"); }
}

/* 拖拽排序：按住手柄上下拖，松手落位（仅无搜索/分组过滤时） */
const dragId = ref("");
let dragStartY = 0, dragFromIndex = -1;
function onDragStart(e: PointerEvent, r: ReplaceRule) {
  if (query.value || groupFilter.value) { showToast("搜索/分组过滤时不能拖拽排序"); return; }
  dragId.value = r.id;
  dragStartY = e.clientY;
  dragFromIndex = sortedRules().findIndex(x => x.id === r.id);
  (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
}
function onDragMove(e: PointerEvent) {
  if (!dragId.value) return;
  const dy = e.clientY - dragStartY;
  const step = Math.round(dy / 76); // 卡片高约 76px
  const list = sortedRules();
  const to = Math.min(list.length - 1, Math.max(0, dragFromIndex + step));
  const from = list.findIndex(x => x.id === dragId.value);
  if (to !== from) {
    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved);
    renumberRules(list);
  }
}
function onDragEnd() { dragId.value = ""; }
</script>

<template>
  <div class="rr-page">
    <template v-if="!editing">
      <div class="rr-head">
        <button aria-label="返回" @click="emit('close')"><Icon name="back" :size="22" /></button>
        <strong>替换净化</strong>
        <span class="rr-spacer"></span>
        <button aria-label="分组" @click="showGroupMenu = !showGroupMenu; showTopMenu = false"><Icon name="layers" :size="21" /></button>
        <button aria-label="添加规则" @click="startAdd"><Icon name="plus" :size="23" /></button>
        <button aria-label="更多" @click="showTopMenu = !showTopMenu; showGroupMenu = false"><Icon name="moreVertical" :size="21" /></button>
      </div>
      <div v-if="showGroupMenu" class="rr-menu rr-menu-top">
        <button :class="{ on: !groupFilter }" @click="groupFilter = ''; showGroupMenu = false">全部分组</button>
        <button v-for="g in groups" :key="g" :class="{ on: groupFilter === g }"
          @click="groupFilter = g; showGroupMenu = false">{{ g }}</button>
        <p v-if="!groups.length" class="rr-hint">还没有分组，编辑规则时可填分组</p>
      </div>
      <div v-if="showTopMenu" class="rr-menu rr-menu-top">
        <button @click="showImport = true; showTopMenu = false">导入规则</button>
        <button @click="openExport">导出规则</button>
        <button @click="setAllEnabled(true)">全部启用</button>
        <button @click="setAllEnabled(false)">全部停用</button>
        <button @click="deleteDisabled">删除停用</button>
      </div>
      <div class="rr-search">
        <Icon name="search" :size="18" />
        <input v-model="query" placeholder="替换净化-搜索" aria-label="搜索替换规则">
      </div>
      <div class="rr-list">
        <div v-for="r in visible" :key="r.id" class="rr-card" :class="{ dragging: dragId === r.id }">
          <span class="rr-drag" aria-label="拖拽排序"
            @pointerdown.prevent="onDragStart($event, r)"
            @pointermove="onDragMove" @pointerup="onDragEnd" @pointercancel="onDragEnd">
            <Icon name="dragHandle" :size="20" />
          </span>
          <span class="rr-name">{{ r.name }}</span>
          <input type="checkbox" class="rr-switch" :checked="r.isEnabled"
            :aria-label="`启用 ${r.name}`"
            @change="toggleRule(r, ($event.target as HTMLInputElement).checked)">
          <button aria-label="编辑" @click="startEdit(r)"><Icon name="edit" :size="20" /></button>
          <button aria-label="规则菜单" @click="menuRuleId = menuRuleId === r.id ? '' : r.id">
            <Icon name="moreVertical" :size="20" />
          </button>
          <div v-if="menuRuleId === r.id" class="rr-menu rr-menu-card">
            <button @click="startEdit(r)">编辑</button>
            <button @click="toTop(r)">置顶</button>
            <button @click="removeRule(r)">删除</button>
          </div>
        </div>
        <div v-if="!visible.length" class="rr-empty">
          <p>{{ replaceRules.length ? "没找到匹配的规则" : "还没有替换规则" }}</p>
          <p class="rr-hint">加一条把广告行、网址、分隔线净化掉，或导入 Legado 的规则 JSON。</p>
          <div class="rr-empty-btns">
            <button class="rr-btn primary" @click="startAdd">添加规则</button>
            <button class="rr-btn" @click="showImport = true">导入规则</button>
          </div>
        </div>
      </div>
    </template>

    <template v-else>
      <div class="rr-head">
        <button aria-label="返回" @click="editing = null"><Icon name="back" :size="22" /></button>
        <strong>{{ replaceRules.some(r => r.id === editing!.id) ? "编辑规则" : "添加规则" }}</strong>
        <span class="rr-spacer"></span>
        <button class="rr-save" @click="saveEdit">保存</button>
      </div>
      <div class="rr-form">
        <label>名称<input v-model="editing.name" placeholder="规则名称（空则用查找内容）"></label>
        <label>分组<input v-model="editing.group" placeholder="分组（可空）"></label>
        <label>查找<textarea v-model="editing.pattern" rows="3" placeholder="要替换掉的内容"></textarea></label>
        <label>替换为<textarea v-model="editing.replacement" rows="2" placeholder="替换成什么（空=删除，正则可用 $1）"></textarea></label>
        <label class="rr-row"><span>使用正则</span>
          <input type="checkbox" class="rr-switch" v-model="editing.isRegex"></label>
        <label>作用范围<input v-model="editing.scope" placeholder="空=全部书籍；填书名或源名，多个用 ; 分隔"></label>
        <div v-if="props.bookName || props.sourceName" class="rr-scope-btns">
          <button v-if="props.bookName" @click="editing.scope = props.bookName">只用于《{{ props.bookName }}》</button>
          <button v-if="props.sourceName" @click="editing.scope = props.sourceName">只用于 {{ props.sourceName }}</button>
          <button @click="editing.scope = ''">全部书籍</button>
        </div>
        <label>排除范围<input v-model="editing.excludeScope" placeholder="这些书/源不应用，多个用 ; 分隔"></label>
        <label class="rr-row"><span>作用于正文</span>
          <input type="checkbox" class="rr-switch" v-model="editing.scopeContent"></label>
        <label class="rr-row"><span>作用于章节标题</span>
          <input type="checkbox" class="rr-switch" v-model="editing.scopeTitle"></label>
        <label>超时（毫秒）<input v-model.number="editing.timeoutMillisecond" type="number" min="100" max="30000" step="100"></label>
        <label class="rr-row"><span>启用</span>
          <input type="checkbox" class="rr-switch" v-model="editing.isEnabled"></label>
        <p v-if="editError" class="rr-error">{{ editError }}</p>
      </div>
    </template>

    <div v-if="showImport" class="rr-mask" @click.self="showImport = false">
      <div class="rr-sheet">
        <strong>导入规则</strong>
        <p class="rr-hint">粘贴 Legado 替换规则 JSON（数组），同查找+范围的重复规则会跳过。</p>
        <textarea v-model="importText" rows="8" placeholder='[{"name":"…","pattern":"…","replacement":"","isRegex":true}]'></textarea>
        <div class="rr-empty-btns">
          <label class="rr-btn">选文件<input type="file" accept=".json,.txt" hidden @change="onImportFile"></label>
          <button class="rr-btn primary" @click="doImport">导入</button>
        </div>
      </div>
    </div>
    <div v-if="showExport" class="rr-mask" @click.self="showExport = false">
      <div class="rr-sheet">
        <strong>导出规则</strong>
        <textarea v-model="exportText" rows="10" readonly></textarea>
        <div class="rr-empty-btns">
          <button class="rr-btn primary" @click="copyExport">复制 JSON</button>
        </div>
      </div>
    </div>
    <div v-if="toast" class="app-toast">{{ toast }}</div>
  </div>
</template>

<style scoped>
.rr-page{position:absolute;inset:0;z-index:8;background:var(--bg,#f4f4f6);color:var(--text,#111);display:flex;flex-direction:column}
.rr-head{display:flex;align-items:center;gap:8px;padding:calc(12px + var(--safe-top,0px)) 14px 10px;font-size:18px}
.rr-head button{border:0;background:transparent;color:inherit;display:flex;padding:6px}
.rr-spacer{flex:1}
.rr-save{font-size:15px;font-weight:700;color:var(--primary,#e5484d)}
.rr-search{margin:2px 14px 12px;display:flex;align-items:center;gap:8px;background:var(--surface,#fff);border-radius:14px;padding:12px 14px;color:var(--muted,#888)}
.rr-search input{flex:1;border:0;background:transparent;color:var(--text,#111);font-size:15px;outline:none;min-width:0}
.rr-list{flex:1;overflow-y:auto;padding:0 14px calc(16px + var(--safe-bottom,0px));display:flex;flex-direction:column;gap:12px}
.rr-card{position:relative;display:flex;align-items:center;gap:10px;background:var(--surface,#fff);border-radius:16px;padding:18px 14px;box-shadow:0 1px 4px rgba(0,0,0,.05)}
.rr-card.dragging{opacity:.75;box-shadow:0 8px 22px rgba(0,0,0,.16)}
.rr-card>button{border:0;background:transparent;color:inherit;display:flex;padding:4px;flex:none}
.rr-drag{display:flex;color:var(--muted,#888);cursor:grab;touch-action:none;flex:none;padding:4px 2px}
.rr-name{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:16px}
.rr-switch{appearance:none;width:52px;height:31px;border-radius:999px;background:rgba(128,128,128,.35);position:relative;flex:none;cursor:pointer;transition:background .18s;margin:0}
.rr-switch::after{content:"";position:absolute;top:3px;left:3px;width:25px;height:25px;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.25);transition:left .18s}
.rr-switch:checked{background:var(--primary,#e5484d)}
.rr-switch:checked::after{left:24px}
.rr-menu{position:absolute;right:14px;z-index:9;background:var(--surface,#fff);color:var(--text,#111);border-radius:14px;box-shadow:0 10px 30px rgba(0,0,0,.2);padding:6px;display:flex;flex-direction:column;min-width:160px}
.rr-menu-top{top:calc(56px + var(--safe-top,0px))}
.rr-menu-card{top:52px;right:8px}
.rr-menu button{text-align:left;border:0;background:transparent;color:inherit;padding:11px 14px;border-radius:10px;font-size:14.5px}
.rr-menu button.on{color:var(--primary,#e5484d);font-weight:700}
.rr-hint{font-size:13px;color:var(--muted,#888);margin:6px 10px;line-height:1.5}
.rr-empty{text-align:center;padding:56px 20px;color:var(--muted,#888)}
.rr-empty-btns{display:flex;gap:10px;justify-content:center;margin-top:16px;flex-wrap:wrap}
.rr-btn{border:1px solid rgba(128,128,128,.4);background:transparent;color:inherit;border-radius:999px;padding:10px 22px;font-size:15px;cursor:pointer}
.rr-btn.primary{border-color:var(--primary,#e5484d);color:var(--primary,#e5484d);font-weight:700}
.rr-form{flex:1;overflow-y:auto;padding:6px 16px calc(20px + var(--safe-bottom,0px));display:flex;flex-direction:column;gap:14px}
.rr-form label{display:flex;flex-direction:column;gap:7px;font-size:14px;color:var(--muted,#666)}
.rr-form input[type=text],.rr-form input:not([type=checkbox]),.rr-form textarea{
  border:1px solid rgba(128,128,128,.3);border-radius:12px;padding:11px 13px;font-size:15px;
  background:var(--surface,#fff);color:var(--text,#111);outline:none;font-family:inherit;resize:vertical}
.rr-form label.rr-row{flex-direction:row;align-items:center;justify-content:space-between;font-size:15px;color:var(--text,#111);padding:4px 0}
.rr-scope-btns{display:flex;gap:8px;flex-wrap:wrap}
.rr-scope-btns button{border:1px solid rgba(128,128,128,.35);background:transparent;color:inherit;border-radius:999px;padding:7px 13px;font-size:13px;max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rr-error{color:#d81e3c;font-size:14px;margin:0}
.rr-mask{position:absolute;inset:0;background:rgba(0,0,0,.22);display:flex;align-items:flex-end;z-index:10}
.rr-sheet{background:var(--surface,#fff);color:var(--text,#111);width:100%;max-height:82dvh;overflow-y:auto;border-radius:20px 20px 0 0;padding:16px 16px calc(16px + var(--safe-bottom,0px));display:flex;flex-direction:column;gap:10px;box-sizing:border-box}
.rr-sheet textarea{border:1px solid rgba(128,128,128,.3);border-radius:12px;padding:11px 13px;font-size:13px;background:transparent;color:inherit;font-family:monospace;resize:vertical}
</style>
