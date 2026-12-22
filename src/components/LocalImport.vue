<script setup lang="ts">
import { ref } from "vue";
import { importLocalFiles, type LocalBookSummary } from "../local";
import {
  loadCustomTocRules,
  parseTocRulesInput,
  saveCustomTocRules,
} from "../localNovel";
import { isTauri } from "../platform";
import { setContentMode, settings } from "../store";
import Icon from "./Icon.vue";
import { registerBackHandler } from "../back";

/**
 * 本地书导入入口（书架 + 设置共用）：
 * 点按钮弹小菜单选「文件（TXT/EPUB 文字书、CBZ/ZIP/7Z/PDF 漫画、多选图片）」
 * 或「图片文件夹」或「TXT 目录规则」；导入进度条 + 结果 toast 都在本组件内，
 * 成功后 emit imported。TXT/文字 EPUB 走 IndexedDB，网页也能导入；
 * 漫画类需 App 内通道，网页选了会中文报错说明。
 */
const props = withDefaults(
  defineProps<{ variant?: "button" | "round" | "row" | "primary" }>(),
  { variant: "button" },
);
const emit = defineEmits<{ imported: [books: LocalBookSummary[]] }>();

const menuOpen = ref(false);
const rulesOpen = ref(false);
const importing = ref(false);
const progressLabel = ref("");
const progressPercent = ref(0);
const toast = ref("");
let toastTimer: ReturnType<typeof setTimeout> | undefined;
const fileInput = ref<HTMLInputElement | null>(null);
const folderInput = ref<HTMLInputElement | null>(null);
let unregisterBack: (() => void) | undefined;

const customRuleCount = ref(loadCustomTocRules().length);
const rulesInput = ref("");

function showToast(msg: string) {
  toast.value = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ""), 4200);
}

function closePanels() {
  menuOpen.value = false;
  rulesOpen.value = false;
  unregisterBack?.();
  unregisterBack = undefined;
}

function toggleMenu() {
  if (importing.value) return;
  if (menuOpen.value || rulesOpen.value) {
    closePanels();
    return;
  }
  menuOpen.value = true;
  unregisterBack = registerBackHandler(() => { closePanels(); return true; });
}

function pick(kind: "files" | "folder") {
  closePanels();
  (kind === "files" ? fileInput.value : folderInput.value)?.click();
}

function openRules() {
  menuOpen.value = false;
  rulesOpen.value = true;
  customRuleCount.value = loadCustomTocRules().length;
}

function saveRules() {
  try {
    const rules = parseTocRulesInput(rulesInput.value);
    saveCustomTocRules(rules);
    customRuleCount.value = rules.length;
    rulesInput.value = "";
    closePanels();
    showToast(`已保存 ${rules.length} 条 TXT 目录规则，下次导入 TXT 时生效`);
  } catch (e) {
    showToast(e instanceof Error ? e.message : String(e));
  }
}

function clearRules() {
  saveCustomTocRules([]);
  customRuleCount.value = 0;
  rulesInput.value = "";
  closePanels();
  showToast("已清除自定义目录规则，恢复内置默认规则");
}

async function onFiles(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const files = [...(input.files ?? [])];
  input.value = "";
  if (!files.length || importing.value) return;
  importing.value = true;
  progressPercent.value = 0;
  progressLabel.value = "准备导入…";
  try {
    const books = await importLocalFiles(files, (p) => {
      progressLabel.value = p.label ? `导入中：${p.label}` : "导入中…";
      progressPercent.value = p.percent;
    });
    if (books.length === 1) {
      const book = books[0];
      showToast(
        book.kind === "novel"
          ? `已导入《${book.title}》（${book.chapterCount} 章）到书架`
          : `已导入《${book.title}》（${book.pageCount} 页）到书架`,
      );
    } else {
      showToast(`已导入 ${books.length} 本到书架`);
    }
    // 书架按漫画/小说模式分开显示：整批同类时切到对应模式，免得导入完找不到
    if (books.length && books.every((b) => b.kind === "novel") && settings.contentMode !== "novel") {
      setContentMode("novel");
    } else if (
      books.length && books.every((b) => b.kind !== "novel") && settings.contentMode !== "comic"
    ) {
      setContentMode("comic");
    }
    emit("imported", books);
  } catch (e) {
    const imported = (e as { imported?: LocalBookSummary[] }).imported;
    if (imported?.length) emit("imported", imported);
    showToast(e instanceof Error ? e.message : String(e));
  } finally {
    importing.value = false;
  }
}
</script>

<template>
  <span class="local-import">
    <button
      v-if="props.variant === 'round'"
      class="shelf-round-btn"
      aria-label="导入本地书"
      :disabled="importing"
      @click="toggleMenu"
    >
      <Icon name="plus" :size="23" />
    </button>
    <button
      v-else-if="props.variant === 'row'"
      class="btn-tonal"
      :disabled="importing"
      @click="toggleMenu"
    >
      <Icon name="upload" :size="17" />{{ importing ? "导入中…" : "导入" }}
    </button>
    <button
      v-else
      :class="props.variant === 'primary' ? 'btn-primary local-import-btn' : 'btn-tonal local-import-btn'"
      :disabled="importing"
      @click="toggleMenu"
    >
      <Icon name="upload" :size="17" />{{ importing ? "导入中…" : "导入本地书" }}
    </button>

    <span v-if="menuOpen || rulesOpen" class="local-import-mask" @click="toggleMenu"></span>
    <span v-if="menuOpen" class="local-import-menu" role="menu">
      <button role="menuitem" @click="pick('files')">
        <Icon name="book" :size="18" />
        <span>选择文件<small>TXT / EPUB 小说，CBZ / ZIP / 7Z / CB7 / PDF 漫画，或多选图片合成一本；可多选批量导入</small></span>
      </button>
      <button v-if="isTauri" role="menuitem" @click="pick('folder')">
        <Icon name="layers" :size="18" />
        <span>选择图片文件夹<small>子文件夹自动分章（桌面端可用）</small></span>
      </button>
      <button role="menuitem" @click="openRules">
        <Icon name="layers" :size="18" />
        <span>TXT 目录规则<small>{{ customRuleCount ? `已保存 ${customRuleCount} 条自定义规则` : "默认按「第X章」等规则自动分章，可粘贴 Legado 规则" }}</small></span>
      </button>
    </span>

    <span v-if="rulesOpen" class="local-import-menu" role="dialog" aria-label="TXT 目录规则">
      <span style="display:flex;flex-direction:column;gap:8px;padding:8px">
        <strong style="font-size:15px">TXT 目录规则</strong>
        <small style="font-size:13px;line-height:1.5;color:var(--muted)">
          粘贴 Legado 目录规则 JSON（[{&quot;name&quot;:&quot;…&quot;,&quot;rule&quot;:&quot;…&quot;}]）或一条正则，
          保存后导入 TXT 时优先用它分章；不填则用内置默认规则（第X章/节/卷/回、序章/楔子/番外、Chapter 等自动择优）。
        </small>
        <textarea
          v-model="rulesInput"
          rows="5"
          placeholder="粘贴 Legado 规则 JSON 或正则，如 ^第.+章.*$"
          style="width:100%;box-sizing:border-box;padding:10px;border:1px solid var(--outline);border-radius:12px;background:var(--surface-2);color:var(--text);font-size:13px;resize:vertical"
        ></textarea>
        <span style="display:flex;gap:8px">
          <button class="btn-primary" style="flex:1;justify-content:center" @click="saveRules">保存规则</button>
          <button v-if="customRuleCount" class="btn-tonal" style="flex:1;justify-content:center" @click="clearRules">清除自定义</button>
        </span>
      </span>
    </span>

    <input
      ref="fileInput" type="file" multiple class="set-file-input"
      accept=".txt,.cbz,.zip,.epub,.7z,.cb7,.pdf,text/plain,application/epub+zip,application/x-7z-compressed,image/jpeg,image/png,image/webp,image/gif,image/avif,image/bmp"
      @change="onFiles"
    />
    <input
      ref="folderInput" type="file" multiple class="set-file-input"
      accept="image/*" webkitdirectory
      @change="onFiles"
    />

    <span v-if="importing" class="local-import-progress" role="status">
      <span class="local-import-progress-label">{{ progressLabel }} {{ progressPercent }}%</span>
      <span class="local-import-progress-bar">
        <span :style="{ width: `${progressPercent}%` }"></span>
      </span>
    </span>
    <span v-if="toast" class="app-toast">{{ toast }}</span>
  </span>
</template>
