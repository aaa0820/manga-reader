<script setup lang="ts">
import { computed } from "vue";
import { listSources } from "../sources";
import { ACCENTS, settings, setAccent, setTheme } from "../store";
import SourceManager from "../components/SourceManager.vue";
import ReaderSettings from "../components/ReaderSettings.vue";
import Icon from "../components/Icon.vue";

/**
 * 设置页（参考图风格）：大标题 + 分组白卡大圆角，
 * 行式布局（左圆形图标 + 标题/副标题 + 右控件）。
 * 内容：外观（主题/风格/首页源）、阅读设置、漫画源管理、关于。
 */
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
</script>

<template>
  <div class="page settings-page">
    <div class="page-head-lg">
      <h1>设置</h1>
      <p>外观、漫画源与阅读偏好</p>
    </div>

    <!-- 外观 -->
    <div class="set-group-title">外观</div>
    <section class="set-card">
      <div class="set-row">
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

      <div class="set-row">
        <span class="set-icon"><Icon name="grid" :size="21" /></span>
        <span class="set-main">
          <span class="set-title">首页展示源</span>
          <small>在首页左上角胶囊切换</small>
        </span>
        <span class="set-value">{{ homeSourceName }}</span>
      </div>
    </section>

    <!-- 阅读 -->
    <div class="set-group-title">阅读</div>
    <section class="set-card">
      <ReaderSettings />
      <p class="set-note">阅读器内点右上角齿轮也能快速调整。</p>
    </section>

    <!-- 漫画源 -->
    <div class="set-group-title">漫画源</div>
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

    <!-- 关于 -->
    <div class="set-group-title">关于</div>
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
  </div>
</template>
