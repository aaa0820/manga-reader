<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { listSources } from "../sources";
import { ACCENTS, settings, setAccent, setTheme } from "../store";
import SourceManager from "../components/SourceManager.vue";
import ReaderSettings from "../components/ReaderSettings.vue";
import Icon from "../components/Icon.vue";
import { registerBackHandler } from "../back";

/**
 * 设置页（参考 Mihon 的信息架构）：
 * 一级是分类列表（图标 + 标题 + 副标题摘要 + 箭头），
 * 点进二级页才是具体设置项（Preference 分组：小标题 + 行式开关/单选）。
 * 不把所有设置平铺在一个长页面里。视觉保持浅色大圆角风格。
 */
type Category = "appearance" | "reader" | "sources" | "about";
const sub = ref<Category | null>(null);

const TITLES: Record<Category, { title: string; sub: string }> = {
  appearance: { title: "外观", sub: "主题、风格色与首页展示" },
  reader: { title: "阅读", sub: "阅读器翻页与显示偏好" },
  sources: { title: "漫画源", sub: "添加、启停与源设置" },
  about: { title: "关于", sub: "版本与软件说明" },
};

// 二级页打开时，返回键先回分类列表（而不是直接回首页）
let unregisterBack: (() => void) | undefined;
watch(sub, (v) => {
  unregisterBack?.();
  unregisterBack = v
    ? registerBackHandler(() => {
        sub.value = null;
        window.scrollTo(0, 0);
        return true;
      })
    : undefined;
});
onBeforeUnmount(() => unregisterBack?.());

function open(c: Category) {
  sub.value = c;
  window.scrollTo(0, 0);
}
function backToList() {
  sub.value = null;
  window.scrollTo(0, 0);
}

const homeSourceName = computed(() => {
  const sources = listSources();
  const picked = sources.find((s) => s.id === settings.homeSourceId);
  if (picked?.explore?.length) return picked.name;
  return sources.find((s) => s.explore?.length)?.name ?? "—";
});
const sourceCount = computed(() => listSources().length);
const accentName = computed(
  () => ACCENTS.find((a) => a.id === settings.accent)?.name ?? "雾蓝",
);

const categories = computed<
  { id: Category; icon: string; title: string; summary: string }[]
>(() => [
  {
    id: "appearance",
    icon: "sparkles",
    title: "外观",
    summary: `${settings.theme === "light" ? "浅色" : "深色"} · ${accentName.value} · 首页 ${homeSourceName.value}`,
  },
  {
    id: "reader",
    icon: "scroll",
    title: "阅读",
    summary: `${settings.readerMode === "scroll" ? "上下滚动" : "左右翻页"} · ${
      settings.pageDirection === "ltr" ? "左→右" : "右→左"
    }${settings.volumeKeyTurn ? " · 音量键翻页" : ""}`,
  },
  {
    id: "sources",
    icon: "layers",
    title: "漫画源",
    summary: `共 ${sourceCount.value} 个源 · 添加、启停与源设置`,
  },
  {
    id: "about",
    icon: "info",
    title: "关于",
    summary: "漫读（暂定）v0.1.0",
  },
]);
</script>

<template>
  <div class="page settings-page">
    <!-- 一级：分类列表 -->
    <template v-if="!sub">
      <div class="page-head-lg">
        <h1>设置</h1>
        <p>外观、漫画源与阅读偏好</p>
      </div>
      <section class="set-card set-cat-card">
        <button
          v-for="c in categories"
          :key="c.id"
          class="set-cat-row"
          @click="open(c.id)"
        >
          <span class="set-icon"><Icon :name="c.icon" :size="21" /></span>
          <span class="set-main">
            <span class="set-title">{{ c.title }}</span>
            <small>{{ c.summary }}</small>
          </span>
          <Icon name="chevronRight" :size="20" class="set-cat-chev" />
        </button>
      </section>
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

      <!-- 外观 -->
      <template v-if="sub === 'appearance'">
        <div class="set-group-title">主题</div>
        <section class="set-card">
          <div class="set-row set-row-stack">
            <span class="set-icon">
              <Icon :name="settings.theme === 'light' ? 'sun' : 'moon'" :size="21" />
            </span>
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
              <span class="set-icon"><Icon name="sparkles" :size="21" /></span>
              <span class="set-main">
                <span class="set-title">风格</span>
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

        <div class="set-group-title">首页</div>
        <section class="set-card">
          <div class="set-row">
            <span class="set-icon"><Icon name="grid" :size="21" /></span>
            <span class="set-main">
              <span class="set-title">首页展示源</span>
              <small>在首页左上角胶囊切换</small>
            </span>
            <span class="set-value">{{ homeSourceName }}</span>
          </div>
        </section>
      </template>

      <!-- 阅读 -->
      <template v-else-if="sub === 'reader'">
        <section class="set-card">
          <ReaderSettings grouped />
          <p class="set-note">阅读器内点右上角齿轮也能快速调整。</p>
        </section>
      </template>

      <!-- 漫画源 -->
      <template v-else-if="sub === 'sources'">
        <section class="set-card">
          <div class="set-row set-row-head-only">
            <span class="set-icon"><Icon name="layers" :size="21" /></span>
            <span class="set-main">
              <span class="set-title">漫画源管理</span>
              <small>共 {{ sourceCount }} 个源 · 添加、启停与源设置</small>
            </span>
          </div>
          <SourceManager />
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
      </template>
    </template>
  </div>
</template>
