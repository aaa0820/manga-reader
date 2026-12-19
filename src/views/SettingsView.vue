<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { getSource, listSources } from "../sources";
import { loadStoredSources } from "../sources/venera";
import {
  ACCENTS,
  clearHistory,
  createCategory,
  deleteCategory,
  renameCategory,
  getProgress,
  settings,
  setAccent,
  setHomeSource,
  setTheme,
  store,
  updateSettings,
} from "../store";
import {
  applyBackup,
  backupFileName,
  buildBackup,
  parseBackup,
  UPDATE_SNAPSHOT_KEY,
  type BackupFile,
} from "../backup";
import {
  clearImageCache,
  exportBackupFile,
  imageCacheStats,
  isTauri,
  type CacheStats,
} from "../platform";
import {
  clearDownloads,
  downloads,
  removeDownload,
} from "../downloads";
import ReaderSettings from "../components/ReaderSettings.vue";
import Icon from "../components/Icon.vue";
import { registerBackHandler } from "../back";

/**
 * 设置页：参考图式分组列表（浅灰底、分组小标题、白卡大圆角、
 * 左边彩色圆角方图标、右边当前值 + ›），功能参考 Mihon 的设置分类。
 * 每个入口点进去都有真实功能，不做假占位。
 */
const emit = defineEmits<{
  open: [sourceId: string, mangaId: string];
  goSources: [];
  goShelf: [];
  goHistory: [];
}>();

type Sub =
  | "appearance" | "home" | "reader" | "shelf" | "history"
  | "updates" | "downloads" | "backup" | "storage" | "about";
const sub = ref<Sub | null>(null);

const TITLES: Record<Sub, { title: string; sub: string }> = {
  appearance: { title: "主题与外观", sub: "深浅色与风格色" },
  home: { title: "首页", sub: "首页展示源与轮播" },
  reader: { title: "阅读设置", sub: "翻页方式、显示与加载" },
  shelf: { title: "书架", sub: "收藏数量与排序" },
  history: { title: "历史记录", sub: "阅读进度记录" },
  updates: { title: "检查更新", sub: "书架漫画有没有新章节" },
  downloads: { title: "下载管理", sub: "已下载章节，可离线阅读" },
  backup: { title: "备份与恢复", sub: "导出 / 导入本地数据" },
  storage: { title: "存储与缓存", sub: "图片缓存与本地数据占用" },
  about: { title: "关于", sub: "版本与软件说明" },
};

// 二级页打开时，返回键先回设置列表（确认弹窗打开时先关弹窗）
let unregisterBack: (() => void) | undefined;
watch(sub, (v) => {
  unregisterBack?.();
  unregisterBack = v
    ? registerBackHandler(() => {
        if (confirmState.value) confirmState.value = null;
        else sub.value = null;
        window.scrollTo(0, 0);
        return true;
      })
    : undefined;
});
onBeforeUnmount(() => unregisterBack?.());

function openSub(c: Sub) {
  sub.value = c;
  window.scrollTo(0, 0);
  if (c === "storage") void refreshStorage();
}
function backToList() {
  sub.value = null;
  window.scrollTo(0, 0);
}

/* ---------- 通用：确认弹窗 / 轻提示 ---------- */
const confirmState = ref<{
  title: string;
  desc: string;
  actionLabel: string;
  danger?: boolean;
  run: () => void | Promise<void>;
} | null>(null);
const toast = ref("");
let toastTimer: ReturnType<typeof setTimeout> | undefined;
function showToast(msg: string) {
  toast.value = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ""), 2600);
}
async function runConfirm() {
  const c = confirmState.value;
  confirmState.value = null;
  if (c) await c.run();
}

/* ---------- 摘要值 ---------- */
const accentName = computed(
  () => ACCENTS.find((a) => a.id === settings.accent)?.name ?? "雾蓝",
);
const exploreSources = computed(() => listSources().filter((s) => s.explore?.length));
const homeSourceName = computed(() => {
  const picked = exploreSources.value.find((s) => s.id === settings.homeSourceId);
  return picked?.name ?? exploreSources.value[0]?.name ?? "—";
});
const effectiveHomeSourceId = computed(
  () =>
    exploreSources.value.find((s) => s.id === settings.homeSourceId)?.id ??
    exploreSources.value[0]?.id,
);
const shelfCount = computed(() => store.shelf.length);
const historyCount = computed(() => Object.keys(store.progress).length);
const storedSourceCount = computed(() => {
  void listSources(); // 依赖 sourcesVersion，源增删后刷新
  return loadStoredSources().length;
});
const sourceSummary = computed(() => {
  const all = listSources();
  const custom = loadStoredSources();
  const enabled = custom.filter((s) => s.enabled).length;
  return custom.length
    ? `${all.length} 个 · 自加 ${enabled}/${custom.length} 启用`
    : `${all.length} 个内置`;
});
const shelfSortLabel = computed(
  () =>
    ({ added: "最近添加", recent: "最近阅读", title: "名称" })[settings.shelfSort],
);
const readerSummary = computed(
  () =>
    `${settings.readerMode === "scroll" ? "上下滚动" : "左右翻页"} · ${
      settings.pageDirection === "ltr" ? "左→右" : "右→左"
    }`,
);

/* ---------- 检查更新（书架新章节） ---------- */
interface UpdateSnapshot {
  checkedAt: number;
  totals: Record<string, number>;
}
function loadSnapshot(): UpdateSnapshot {
  try {
    const raw = localStorage.getItem(UPDATE_SNAPSHOT_KEY);
    if (raw) {
      const v = JSON.parse(raw) as UpdateSnapshot;
      if (v && typeof v === "object" && v.totals) return v;
    }
  } catch { /* 损坏则重建 */ }
  return { checkedAt: 0, totals: {} };
}
const lastCheckedAt = ref(loadSnapshot().checkedAt);
const checking = ref(false);
const checkProgress = ref("");
interface UpdateResult {
  sourceId: string;
  mangaId: string;
  title: string;
  total?: number;
  newCount?: number;
  baseline?: boolean;
  error?: string;
}
const updateResults = ref<UpdateResult[]>([]);
const newTotal = computed(() =>
  updateResults.value.reduce((n, r) => n + (r.newCount ?? 0), 0),
);
const lastCheckedLabel = computed(() => {
  if (!lastCheckedAt.value) return "还没检查过";
  const d = new Date(lastCheckedAt.value);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `上次 ${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
});

/**
 * 逐本拉章节列表与上次记录的总话数对比（串行，避免触发源限流）。
 * 首次检查没有基准时，用阅读进度里的总话数做基准；再没有就只记基准。
 */
async function checkUpdates() {
  if (checking.value || !store.shelf.length) return;
  checking.value = true;
  updateResults.value = [];
  const snapshot = loadSnapshot();
  const results: UpdateResult[] = [];
  for (const [i, item] of store.shelf.entries()) {
    checkProgress.value = `正在检查 ${i + 1}/${store.shelf.length}：${item.title}`;
    const key = `${item.sourceId}:${item.mangaId}`;
    try {
      const chapters = await getSource(item.sourceId).chapters(item.mangaId);
      const total = chapters.length;
      const baseline =
        snapshot.totals[key] ?? getProgress(item.sourceId, item.mangaId)?.chapterTotal;
      results.push({
        sourceId: item.sourceId,
        mangaId: item.mangaId,
        title: item.title,
        total,
        newCount: baseline == null ? undefined : Math.max(0, total - baseline),
        baseline: baseline == null,
      });
      snapshot.totals[key] = total;
    } catch (e) {
      results.push({
        sourceId: item.sourceId,
        mangaId: item.mangaId,
        title: item.title,
        error: e instanceof Error ? e.message : String(e),
      });
    }
    updateResults.value = [...results];
  }
  snapshot.checkedAt = Date.now();
  lastCheckedAt.value = snapshot.checkedAt;
  try {
    localStorage.setItem(UPDATE_SNAPSHOT_KEY, JSON.stringify(snapshot));
  } catch { /* 存不下不影响本次结果 */ }
  checkProgress.value = "";
  checking.value = false;
  const failed = results.filter((r) => r.error).length;
  showToast(
    newTotal.value > 0
      ? `发现 ${newTotal.value} 话新章节`
      : failed
        ? `检查完成，${failed} 本失败（源站问题）`
        : "检查完成，暂无新章节",
  );
}

/* ---------- 备份与恢复 ---------- */
const exporting = ref(false);
async function exportBackup() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const content = JSON.stringify(buildBackup(), null, 2);
    const filename = backupFileName();
    const path = await exportBackupFile(filename, content);
    if (path) {
      showToast(`备份已保存：${path}`);
    } else {
      // 浏览器预览：Blob 下载
      const url = URL.createObjectURL(
        new Blob([content], { type: "application/json" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      showToast("备份文件已开始下载");
    }
  } catch (e) {
    showToast(`导出失败：${e instanceof Error ? e.message : String(e)}`);
  } finally {
    exporting.value = false;
  }
}

const fileInput = ref<HTMLInputElement | null>(null);
async function onImportFile(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  let backup: BackupFile;
  try {
    backup = parseBackup(await file.text());
  } catch (e) {
    showToast(e instanceof Error ? e.message : "备份文件无法解析");
    return;
  }
  confirmState.value = {
    title: "恢复这份备份？",
    desc:
      `导出时间 ${new Date(backup.exportedAt).toLocaleString()}，含书架 ${backup.shelf.length} 部、` +
      `历史 ${Object.keys(backup.progress).length} 条、漫画源 ${backup.sources.length} 个。` +
      "恢复会整体覆盖当前书架、历史、设置与源，无法撤销。",
    actionLabel: "覆盖恢复",
    danger: true,
    run: () => {
      applyBackup(backup);
      lastCheckedAt.value = loadSnapshot().checkedAt;
      updateResults.value = [];
      showToast("恢复完成");
    },
  };
}

/* ---------- 存储与缓存 ---------- */
const cacheStats = ref<CacheStats | null>(null);
const cacheLoading = ref(false);
const localBytes = ref(0);
function measureLocalStorage(): number {
  let bytes = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      // localStorage 按 UTF-16 存，粗估每字符 2 字节
      bytes += (k.length + (localStorage.getItem(k)?.length ?? 0)) * 2;
    }
  } catch { /* 隐私模式等 */ }
  return bytes;
}
async function refreshStorage() {
  localBytes.value = measureLocalStorage();
  if (!isTauri) {
    cacheStats.value = null;
    return;
  }
  cacheLoading.value = true;
  try {
    cacheStats.value = await imageCacheStats();
  } catch {
    cacheStats.value = null;
  } finally {
    cacheLoading.value = false;
  }
}
function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
const storageSummary = computed(() =>
  cacheStats.value
    ? `图片缓存 ${fmtBytes(cacheStats.value.bytes)}`
    : `本地数据 ${fmtBytes(localBytes.value)}`,
);
function askClearCache() {
  confirmState.value = {
    title: "清空图片缓存？",
    desc: "已缓存的封面和章节图片会被删除，之后浏览会重新下载。书架、历史和源不受影响。",
    actionLabel: "清空缓存",
    danger: true,
    run: async () => {
      const freed = await clearImageCache();
      await refreshStorage();
      showToast(freed == null ? "当前环境没有本地图片缓存" : `已释放 ${fmtBytes(freed)}`);
    },
  };
}
function askClearHistory() {
  confirmState.value = {
    title: "清空历史记录？",
    desc: `将删除全部 ${historyCount.value} 条阅读进度记录，书架收藏不受影响，无法撤销。`,
    actionLabel: "清空历史",
    danger: true,
    run: () => {
      clearHistory();
      showToast("历史记录已清空");
    },
  };
}

/* ---------- 关于 ---------- */
const REPO_URL = "https://github.com/aaa0820/manga-reader";
async function copyRepoUrl() {
  try {
    await navigator.clipboard.writeText(REPO_URL);
    showToast("仓库地址已复制");
  } catch {
    showToast(REPO_URL);
  }
}

onMounted(() => {
  localBytes.value = measureLocalStorage();
  if (isTauri) void refreshStorage();
});
// KeepAlive 缓存下 onMounted 只跑一次，回来时刷新占用数据
onActivated(() => {
  localBytes.value = measureLocalStorage();
  if (isTauri) void refreshStorage();
});

/* ---------- 下载管理 ---------- */
const downloadList = computed(() =>
  Object.entries(downloads)
    .map(([key, rec]) => ({ key, ...rec }))
    .sort((a, b) => b.downloadedAt - a.downloadedAt),
);
const downloadSummary = computed(() => {
  const chapters = downloadList.value.length;
  const pages = downloadList.value.reduce((n, r) => n + r.pages.length, 0);
  return chapters ? `${chapters} 话 · ${pages} 页` : "还没有下载";
});
function askClearDownloads() {
  confirmState.value = {
    title: "删除全部下载记录？",
    desc: "已下载章节的记录会被删除，图片文件仍留在图片缓存里（可在存储与缓存里清空）。",
    actionLabel: "全部删除",
    danger: true,
    run: () => {
      clearDownloads();
      showToast("下载记录已清空");
    },
  };
}

/* ---------- 书架分类管理 ---------- */
const newCategoryName = ref("");
const renamingId = ref<string | null>(null);
const renameText = ref("");
function addCategory() {
  const cat = createCategory(newCategoryName.value);
  if (!cat) {
    showToast(newCategoryName.value.trim() ? "已有同名分类" : "先输入分类名");
    return;
  }
  newCategoryName.value = "";
  showToast(`已创建分类「${cat.name}」`);
}
function startRename(id: string, name: string) {
  renamingId.value = id;
  renameText.value = name;
}
function commitRename() {
  if (!renamingId.value) return;
  if (!renameCategory(renamingId.value, renameText.value)) {
    showToast("分类名为空或与已有分类重名");
    return;
  }
  renamingId.value = null;
  showToast("分类已重命名");
}
function askDeleteCategory(id: string, name: string) {
  confirmState.value = {
    title: `删除分类「${name}」？`,
    desc: "分类里的漫画会保留在书架，只是移出这个分类。",
    actionLabel: "删除分类",
    danger: true,
    run: () => {
      deleteCategory(id);
      showToast("分类已删除");
    },
  };
}
function categoryCount(id: string): number {
  return store.shelf.filter((i) => i.categoryIds?.includes(id)).length;
}

/* ---------- 一级菜单定义 ---------- */
interface MenuRow {
  icon: string;
  color: string;
  title: string;
  value?: string;
  action: () => void;
}
const groups = computed<{ title: string; rows: MenuRow[] }[]>(() => [
  {
    title: "个性化",
    rows: [
      {
        icon: "palette", color: "#7a4fe0", title: "主题与外观",
        value: `${accentName.value} · ${settings.theme === "light" ? "浅色" : "深色"}`,
        action: () => openSub("appearance"),
      },
      {
        icon: "grid", color: "#e84393", title: "首页",
        value: `${homeSourceName.value} · 轮播${settings.homeCarousel ? "开" : "关"}`,
        action: () => openSub("home"),
      },
    ],
  },
  {
    title: "阅读",
    rows: [
      {
        icon: "scroll", color: "#0f8a6d", title: "阅读设置",
        value: readerSummary.value,
        action: () => openSub("reader"),
      },
    ],
  },
  {
    title: "书架与历史",
    rows: [
      {
        icon: "book", color: "#f2994a", title: "书架",
        value: `${shelfCount.value} 部 · ${shelfSortLabel.value}`,
        action: () => openSub("shelf"),
      },
      {
        icon: "history", color: "#2f7bff", title: "历史记录",
        value: `${historyCount.value} 条`,
        action: () => openSub("history"),
      },
      {
        icon: "bell", color: "#eb5757", title: "检查更新",
        value: checking.value ? "检查中…" : lastCheckedLabel.value,
        action: () => openSub("updates"),
      },
      {
        icon: "download", color: "#9b51e0", title: "下载管理",
        value: downloadSummary.value,
        action: () => openSub("downloads"),
      },
    ],
  },
  {
    title: "服务与存储",
    rows: [
      {
        icon: "layers", color: "#00a8a8", title: "漫画源",
        value: sourceSummary.value,
        action: () => emit("goSources"),
      },
      {
        icon: "cloud", color: "#2f80ed", title: "备份与恢复",
        value: "本地 JSON",
        action: () => openSub("backup"),
      },
      {
        icon: "database", color: "#27ae60", title: "存储与缓存",
        value: storageSummary.value,
        action: () => openSub("storage"),
      },
      {
        icon: "info", color: "#828282", title: "关于",
        value: "v0.1.0",
        action: () => openSub("about"),
      },
    ],
  },
]);
</script>

<template>
  <div class="page settings-page">
    <!-- 一级：分组菜单（参考图样式） -->
    <template v-if="!sub">
      <div class="page-head-lg">
        <h1>设置</h1>
        <p>外观、阅读、书架与存储</p>
      </div>
      <template v-for="g in groups" :key="g.title">
        <div class="set-menu-group-title">{{ g.title }}</div>
        <section class="set-menu-card">
          <button
            v-for="row in g.rows"
            :key="row.title"
            class="set-menu-row"
            @click="row.action()"
          >
            <span class="set-menu-icon" :style="{ background: row.color }">
              <Icon :name="row.icon" :size="22" />
            </span>
            <span class="set-menu-title">{{ row.title }}</span>
            <span v-if="row.value" class="set-menu-value">{{ row.value }}</span>
            <Icon name="chevronRight" :size="18" class="set-menu-chev" />
          </button>
        </section>
      </template>
    </template>

    <!-- 二级页 -->
    <template v-else>
      <div class="set-sub-head">
        <button class="round-btn set-sub-back" aria-label="返回设置" @click="backToList">
          <Icon name="back" :size="22" />
        </button>
        <div class="set-sub-head-main">
          <h1>{{ TITLES[sub].title }}</h1>
          <p>{{ TITLES[sub].sub }}</p>
        </div>
      </div>

      <!-- 主题与外观 -->
      <template v-if="sub === 'appearance'">
        <div class="set-group-title">主题</div>
        <section class="set-card">
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon :name="settings.theme === 'light' ? 'sun' : 'moon'" :size="21" /></span>
            <span class="set-main">
              <span class="set-title">主题</span>
              <small>{{ settings.theme === "light" ? "浅色 · 清爽明亮" : "深色 · 夜间护眼" }}</small>
            </span>
            <div class="segmented">
              <button :class="{ active: settings.theme === 'light' }" @click="setTheme('light')">浅色</button>
              <button :class="{ active: settings.theme === 'dark' }" @click="setTheme('dark')">深色</button>
            </div>
          </div>
          <div class="set-row set-row-col">
            <div class="set-row-head">
              <span class="set-icon"><Icon name="palette" :size="21" /></span>
              <span class="set-main">
                <span class="set-title">风格色</span>
                <small>当前 {{ accentName }} · 全局主色，与快捷入口共用</small>
              </span>
            </div>
            <div class="quick-styles settings-styles">
              <button
                v-for="a in ACCENTS"
                :key="a.id"
                class="quick-style"
                :class="{ active: settings.accent === a.id }"
                :aria-label="`风格 ${a.name}`"
                @click="setAccent(a.id)"
              >
                <span
                  class="quick-style-dot"
                  :style="{
                    background: `linear-gradient(135deg, var(--surface) 50%, ${
                      settings.theme === 'dark' ? a.dark.primary : a.light.primary
                    } 50%)`,
                  }"
                ></span>
                <span class="quick-style-name">{{ a.name }}</span>
              </button>
            </div>
          </div>
        </section>
      </template>

      <!-- 首页 -->
      <template v-else-if="sub === 'home'">
        <div class="set-group-title">首页展示源</div>
        <section class="set-menu-card">
          <button
            v-for="s in exploreSources"
            :key="s.id"
            class="set-menu-row"
            @click="setHomeSource(s.id)"
          >
            <span class="set-menu-icon" style="background: #e84393"><Icon name="grid" :size="22" /></span>
            <span class="set-menu-title">{{ s.name }}</span>
            <span v-if="effectiveHomeSourceId === s.id" class="set-menu-value set-menu-value-accent">当前</span>
            <Icon v-if="effectiveHomeSourceId === s.id" name="check" :size="18" class="set-menu-check" />
          </button>
          <p v-if="!exploreSources.length" class="set-note">还没有带发现页的源，去源管理添加。</p>
        </section>
        <div class="set-group-title">轮播</div>
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon"><Icon name="image" :size="21" /></span>
            <span class="set-main">
              <span class="set-title">顶部大图轮播</span>
              <small>关掉后首页直接从分区网格开始</small>
            </span>
            <button
              class="switch" :class="{ on: settings.homeCarousel }" role="switch"
              :aria-checked="settings.homeCarousel" aria-label="顶部大图轮播"
              @click="updateSettings({ homeCarousel: !settings.homeCarousel })"
            >
              <span class="switch-thumb"></span>
            </button>
          </div>
        </section>
      </template>

      <!-- 阅读设置 -->
      <template v-else-if="sub === 'reader'">
        <section class="set-card">
          <ReaderSettings grouped />
          <p class="set-note">阅读器底栏点齿轮也能快速调整。</p>
        </section>
      </template>

      <!-- 书架 -->
      <template v-else-if="sub === 'shelf'">
        <section class="set-card">
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon name="sort" :size="21" /></span>
            <span class="set-main">
              <span class="set-title">书架排序</span>
              <small>共 {{ shelfCount }} 部收藏</small>
            </span>
            <div class="segmented">
              <button :class="{ active: settings.shelfSort === 'added' }"
                @click="updateSettings({ shelfSort: 'added' })">最近添加</button>
              <button :class="{ active: settings.shelfSort === 'recent' }"
                @click="updateSettings({ shelfSort: 'recent' })">最近阅读</button>
              <button :class="{ active: settings.shelfSort === 'title' }"
                @click="updateSettings({ shelfSort: 'title' })">名称</button>
            </div>
          </div>
        </section>
        <div class="set-group-title">显示</div>
        <section class="set-card">
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon name="layers" :size="21" /></span>
            <span class="set-main">
              <span class="set-title">书架布局</span>
              <small>网格 / 3D 立体居中 / 双排反向流动</small>
            </span>
            <div class="segmented">
              <button :class="{ active: settings.shelfLayout === 'grid' }"
                @click="updateSettings({ shelfLayout: 'grid' })">网格</button>
              <button :class="{ active: settings.shelfLayout === 'coverflow' }"
                @click="updateSettings({ shelfLayout: 'coverflow' })">3D 立体</button>
              <button :class="{ active: settings.shelfLayout === 'flow' }"
                @click="updateSettings({ shelfLayout: 'flow' })">双排流动</button>
            </div>
          </div>
          <div class="set-row set-row-stack">
            <span class="set-icon"><Icon name="grid" :size="21" /></span>
            <span class="set-main">
              <span class="set-title">网格列数</span>
              <small>仅网格布局，自动跟随屏幕宽度</small>
            </span>
            <div class="segmented">
              <button :class="{ active: settings.shelfColumns === 0 }"
                @click="updateSettings({ shelfColumns: 0 })">自动</button>
              <button v-for="n in [2, 3, 4]" :key="n"
                :class="{ active: settings.shelfColumns === n }"
                @click="updateSettings({ shelfColumns: n })">{{ n }} 列</button>
            </div>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="clock" :size="21" /></span>
            <span class="set-main">
              <span class="set-title">显示阅读进度</span>
              <small>封面上显示读到哪一话</small>
            </span>
            <button class="switch" :class="{ on: settings.shelfShowProgress }" role="switch"
              :aria-checked="settings.shelfShowProgress" aria-label="显示阅读进度"
              @click="updateSettings({ shelfShowProgress: !settings.shelfShowProgress })">
              <span class="switch-thumb"></span>
            </button>
          </div>
        </section>

        <div class="set-group-title">分类</div>
        <section class="set-card">
          <div v-for="c in store.categories" :key="c.id" class="set-row">
            <span class="set-icon"><Icon name="layers" :size="21" /></span>
            <span class="set-main">
              <input
                v-if="renamingId === c.id" v-model="renameText"
                class="set-inline-input" aria-label="分类新名称"
                @keyup.enter="commitRename"
              />
              <span v-else class="set-title">{{ c.name }}</span>
              <small>{{ categoryCount(c.id) }} 部</small>
            </span>
            <button v-if="renamingId === c.id" class="btn-tonal" @click="commitRename">保存</button>
            <template v-else>
              <button class="btn-tonal" @click="startRename(c.id, c.name)">重命名</button>
              <button class="btn-tonal set-danger-btn" @click="askDeleteCategory(c.id, c.name)">删除</button>
            </template>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="grid" :size="21" /></span>
            <span class="set-main">
              <input
                v-model="newCategoryName" class="set-inline-input"
                placeholder="新分类名，如：追更中" aria-label="新分类名"
                @keyup.enter="addCategory"
              />
            </span>
            <button class="btn-tonal" @click="addCategory">新建</button>
          </div>
          <p class="set-note">在漫画详情页点分类标签即可归类，书架页顶部按分类筛选。</p>
        </section>

        <section class="set-menu-card set-menu-card-gap">
          <button class="set-menu-row" @click="emit('goShelf')">
            <span class="set-menu-icon" style="background: #f2994a"><Icon name="book" :size="22" /></span>
            <span class="set-menu-title">打开书架</span>
            <span class="set-menu-value">{{ shelfCount }} 部</span>
            <Icon name="chevronRight" :size="18" class="set-menu-chev" />
          </button>
          <button class="set-menu-row" @click="openSub('updates')">
            <span class="set-menu-icon" style="background: #eb5757"><Icon name="bell" :size="22" /></span>
            <span class="set-menu-title">检查新章节</span>
            <span class="set-menu-value">{{ lastCheckedLabel }}</span>
            <Icon name="chevronRight" :size="18" class="set-menu-chev" />
          </button>
        </section>
      </template>

      <!-- 历史记录 -->
      <template v-else-if="sub === 'history'">
        <section class="set-menu-card">
          <button class="set-menu-row" @click="emit('goHistory')">
            <span class="set-menu-icon" style="background: #2f7bff"><Icon name="history" :size="22" /></span>
            <span class="set-menu-title">打开历史记录</span>
            <span class="set-menu-value">{{ historyCount }} 条</span>
            <Icon name="chevronRight" :size="18" class="set-menu-chev" />
          </button>
        </section>
        <section class="set-card set-menu-card-gap">
          <div class="set-row">
            <span class="set-icon"><Icon name="trash" :size="21" /></span>
            <span class="set-main">
              <span class="set-title">清空历史记录</span>
              <small>删除全部阅读进度，书架不受影响</small>
            </span>
            <button class="btn-tonal set-danger-btn" :disabled="!historyCount" @click="askClearHistory">
              清空
            </button>
          </div>
        </section>
      </template>

      <!-- 检查更新 -->
      <template v-else-if="sub === 'updates'">
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon"><Icon name="bell" :size="21" /></span>
            <span class="set-main">
              <span class="set-title">书架更新检查</span>
              <small>{{ checking ? checkProgress : `${lastCheckedLabel} · 共 ${shelfCount} 部` }}</small>
            </span>
            <button class="btn-tonal" :disabled="checking || !shelfCount" @click="checkUpdates">
              {{ checking ? "检查中" : "开始检查" }}
            </button>
          </div>
          <p class="set-note">
            逐本向源站拉章节列表，与上次记录的话数对比。源站限流或失效的会单独标出，
            不影响其他书。首次检查只建立基准（有阅读进度的按进度话数对比）。
          </p>
        </section>
        <section v-if="updateResults.length" class="set-menu-card set-menu-card-gap">
          <button
            v-for="r in updateResults"
            :key="`${r.sourceId}:${r.mangaId}`"
            class="set-menu-row"
            @click="emit('open', r.sourceId, r.mangaId)"
          >
            <span
              class="set-menu-icon"
              :style="{ background: r.error ? '#828282' : r.newCount ? '#eb5757' : '#27ae60' }"
            >
              <Icon :name="r.error ? 'alert' : r.newCount ? 'bell' : 'check'" :size="22" />
            </span>
            <span class="set-menu-title set-menu-title-ellipsis">{{ r.title }}</span>
            <span class="set-menu-value" :class="{ 'set-menu-value-accent': !!r.newCount }">
              {{
                r.error ? "检查失败"
                : r.baseline ? `共 ${r.total} 话 · 已记基准`
                : r.newCount ? `+${r.newCount} 话新章节`
                : `共 ${r.total} 话 · 无更新`
              }}
            </span>
            <Icon name="chevronRight" :size="18" class="set-menu-chev" />
          </button>
        </section>
        <p v-else-if="!shelfCount" class="set-note set-note-standalone">
          书架是空的，先在详情页点爱心收藏几部再来检查。
        </p>
      </template>

      <!-- 下载管理 -->
      <template v-else-if="sub === 'downloads'">
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon"><Icon name="download" :size="21" /></span>
            <span class="set-main">
              <span class="set-title">已下载章节</span>
              <small>{{ downloadSummary }} · 在详情页章节右侧点下载图标</small>
            </span>
            <button
              class="btn-tonal set-danger-btn" :disabled="!downloadList.length"
              @click="askClearDownloads"
            >
              全部删除
            </button>
          </div>
          <p class="set-note">
            下载的整话图片存在本地缓存里，阅读器打开已下载章节优先读本地，没网也能看。
            删除记录不会删图片文件，图片占用在「存储与缓存」里清理。
          </p>
        </section>
        <section v-if="downloadList.length" class="set-menu-card set-menu-card-gap">
          <div v-for="r in downloadList" :key="r.key" class="set-menu-row set-menu-row-static">
            <span class="set-menu-icon" style="background: #9b51e0"><Icon name="download" :size="22" /></span>
            <span class="set-menu-title set-menu-title-ellipsis">
              {{ r.mangaTitle }}
              <small class="set-menu-sub">{{ r.chapterTitle }} · {{ r.pages.length }} 页</small>
            </span>
            <button class="btn-tonal" @click="emit('open', r.sourceId, r.mangaId)">打开</button>
            <button class="btn-tonal set-danger-btn" @click="removeDownload(r.key); showToast('已删除下载记录')">删除</button>
          </div>
        </section>
      </template>

      <!-- 备份与恢复 -->
      <template v-else-if="sub === 'backup'">
        <section class="set-menu-card">
          <button class="set-menu-row" :disabled="exporting" @click="exportBackup">
            <span class="set-menu-icon" style="background: #2f80ed"><Icon name="download" :size="22" /></span>
            <span class="set-menu-title">导出备份</span>
            <span class="set-menu-value">书架 {{ shelfCount }} · 历史 {{ historyCount }} · 源 {{ storedSourceCount }}</span>
            <Icon name="chevronRight" :size="18" class="set-menu-chev" />
          </button>
          <button class="set-menu-row" @click="fileInput?.click()">
            <span class="set-menu-icon" style="background: #27ae60"><Icon name="upload" :size="22" /></span>
            <span class="set-menu-title">导入恢复</span>
            <span class="set-menu-value">选择 JSON 文件</span>
            <Icon name="chevronRight" :size="18" class="set-menu-chev" />
          </button>
        </section>
        <input
          ref="fileInput" type="file" accept="application/json,.json"
          class="set-file-input" @change="onImportFile"
        />
        <p class="set-note set-note-standalone">
          备份包含书架、阅读历史、全部设置和已添加的漫画源（含源代码与源设置），
          导出为一个 JSON 文件{{ isTauri ? "保存到下载目录" : "下载到本地" }}。
          备份里可能含源站登录状态等本地数据，只自己保管，不要外传。
          导入会先校验格式，确认后整体覆盖当前数据。下载记录会随备份恢复，但已下载的图片文件不在备份里，换设备后需重新下载。
        </p>
      </template>

      <!-- 存储与缓存 -->
      <template v-else-if="sub === 'storage'">
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon"><Icon name="image" :size="21" /></span>
            <span class="set-main">
              <span class="set-title">图片缓存</span>
              <small>
                {{
                  !isTauri ? "浏览器预览没有本地缓存，装 App 后才有"
                  : cacheLoading ? "正在统计…"
                  : cacheStats ? `${cacheStats.files} 个文件 · 封面与章节图片`
                  : "统计失败"
                }}
              </small>
            </span>
            <span class="set-value">{{ cacheStats ? fmtBytes(cacheStats.bytes) : "—" }}</span>
          </div>
          <div class="set-row">
            <span class="set-icon"><Icon name="database" :size="21" /></span>
            <span class="set-main">
              <span class="set-title">本地数据</span>
              <small>书架 {{ shelfCount }} 部 · 历史 {{ historyCount }} 条 · 源 {{ storedSourceCount }} 个（含源代码）</small>
            </span>
            <span class="set-value">{{ fmtBytes(localBytes) }}</span>
          </div>
        </section>
        <section class="set-card set-menu-card-gap">
          <div class="set-row">
            <span class="set-icon"><Icon name="trash" :size="21" /></span>
            <span class="set-main">
              <span class="set-title">清空图片缓存</span>
              <small>之后浏览会重新下载图片</small>
            </span>
            <button
              class="btn-tonal set-danger-btn"
              :disabled="!isTauri || !cacheStats?.bytes"
              @click="askClearCache"
            >
              清空
            </button>
          </div>
        </section>
      </template>

      <!-- 关于 -->
      <template v-else>
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon set-icon-solid"><Icon name="book" :size="21" /></span>
            <span class="set-main">
              <span class="set-title">漫读（暂定）</span>
              <small>开源跨平台漫画阅读器</small>
            </span>
            <span class="set-value">v0.1.0</span>
          </div>
          <p class="set-note">
            Tauri 2 + Rust + Vue 3。软件本身不带漫画内容，漫画源为用户自行添加的
            JS 插件，兼容 Venera 源格式。
          </p>
        </section>
        <section class="set-menu-card set-menu-card-gap">
          <button class="set-menu-row" @click="copyRepoUrl">
            <span class="set-menu-icon" style="background: #333333"><Icon name="layers" :size="22" /></span>
            <span class="set-menu-title">开源仓库</span>
            <span class="set-menu-value">aaa0820/manga-reader</span>
            <Icon name="chevronRight" :size="18" class="set-menu-chev" />
          </button>
        </section>
        <p class="set-note set-note-standalone">点「开源仓库」复制 GitHub 地址：{{ REPO_URL }}</p>
      </template>
    </template>

    <!-- 确认弹窗 -->
    <div v-if="confirmState" class="set-confirm-mask" @click.self="confirmState = null">
      <div class="set-confirm" role="alertdialog" :aria-label="confirmState.title">
        <h2>{{ confirmState.title }}</h2>
        <p>{{ confirmState.desc }}</p>
        <div class="set-confirm-actions">
          <button class="btn-tonal" @click="confirmState = null">取消</button>
          <button
            class="btn-primary"
            :class="{ 'set-confirm-danger': confirmState.danger }"
            @click="runConfirm"
          >
            {{ confirmState.actionLabel }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="toast" class="app-toast">{{ toast }}</div>
  </div>
</template>
