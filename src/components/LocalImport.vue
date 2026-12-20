<script setup lang="ts">
import { ref } from "vue";
import { importLocalFiles, type LocalBookSummary } from "../local";
import { isTauri } from "../platform";
import Icon from "./Icon.vue";
import { registerBackHandler } from "../back";

/**
 * 本地漫画导入入口（书架 + 设置共用）：
 * 点按钮弹小菜单选「文件（CBZ/ZIP/EPUB/7Z/PDF/多选图片）」或「图片文件夹」，
 * 导入进度条 + 结果 toast 都在本组件内，成功后 emit imported。
 */
const props = withDefaults(
  defineProps<{ variant?: "button" | "round" | "row" | "primary" }>(),
  { variant: "button" },
);
const emit = defineEmits<{ imported: [books: LocalBookSummary[]] }>();

const menuOpen = ref(false);
const importing = ref(false);
const progressLabel = ref("");
const progressPercent = ref(0);
const toast = ref("");
let toastTimer: ReturnType<typeof setTimeout> | undefined;
const fileInput = ref<HTMLInputElement | null>(null);
const folderInput = ref<HTMLInputElement | null>(null);
let unregisterBack: (() => void) | undefined;

function showToast(msg: string) {
  toast.value = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ""), 3600);
}

function toggleMenu() {
  if (importing.value) return;
  if (!isTauri) {
    showToast("本地漫画导入需要在 App 内使用");
    return;
  }
  menuOpen.value = !menuOpen.value;
  unregisterBack?.();
  unregisterBack = menuOpen.value
    ? registerBackHandler(() => { menuOpen.value = false; return true; })
    : undefined;
}

function pick(kind: "files" | "folder") {
  menuOpen.value = false;
  unregisterBack?.();
  (kind === "files" ? fileInput.value : folderInput.value)?.click();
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
    showToast(
      books.length === 1
        ? `已导入《${books[0].title}》（${books[0].pageCount} 页）到书架`
        : `已导入 ${books.length} 本到书架`,
    );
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
      aria-label="导入本地漫画"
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
      <Icon name="upload" :size="17" />{{ importing ? "导入中…" : "导入本地漫画" }}
    </button>

    <span v-if="menuOpen" class="local-import-mask" @click="toggleMenu"></span>
    <span v-if="menuOpen" class="local-import-menu" role="menu">
      <button role="menuitem" @click="pick('files')">
        <Icon name="book" :size="18" />
        <span>选择文件<small>CBZ / ZIP / EPUB / 7Z / CB7 / PDF，或多选图片合成一本</small></span>
      </button>
      <button role="menuitem" @click="pick('folder')">
        <Icon name="layers" :size="18" />
        <span>选择图片文件夹<small>子文件夹自动分章（桌面端可用）</small></span>
      </button>
    </span>

    <input
      ref="fileInput" type="file" multiple class="set-file-input"
      accept=".cbz,.zip,.epub,.7z,.cb7,.pdf,application/epub+zip,application/x-7z-compressed,image/jpeg,image/png,image/webp,image/gif,image/avif,image/bmp"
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
