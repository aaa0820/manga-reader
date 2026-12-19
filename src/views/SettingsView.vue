<script setup lang="ts">
import { computed } from "vue";
import { listSources } from "../sources";
import { settings, setTheme } from "../store";
import SourceManager from "../components/SourceManager.vue";
import ReaderSettings from "../components/ReaderSettings.vue";
import Icon from "../components/Icon.vue";

const homeSourceName = computed(() => {
  const sources = listSources();
  const picked = sources.find((s) => s.id === settings.homeSourceId);
  if (picked?.explore?.length) return picked.name;
  return sources.find((s) => s.explore?.length)?.name ?? "—";
});
</script>

<template>
  <div class="page">
    <div class="page-head"><h1>设置</h1></div>

    <section class="settings-card">
      <h2>外观</h2>
      <div class="settings-row">
        <span>主题</span>
        <div class="segmented">
          <button :class="{ active: settings.theme === 'light' }" @click="setTheme('light')">浅色</button>
          <button :class="{ active: settings.theme === 'dark' }" @click="setTheme('dark')">深色</button>
        </div>
      </div>
      <div class="settings-row">
        <span>首页展示源</span>
        <span class="settings-value">{{ homeSourceName }}（首页左上角切换）</span>
      </div>
    </section>

    <section class="settings-card">
      <h2>阅读设置</h2>
      <ReaderSettings />
      <p class="manager-note">阅读器内点右上角齿轮也能快速调整。</p>
    </section>

    <section class="settings-card">
      <h2>漫画源管理</h2>
      <SourceManager />
    </section>

    <section class="settings-card">
      <h2>关于</h2>
      <div class="settings-row">
        <span>漫读（暂定）</span>
        <span class="settings-value">v0.1.0</span>
      </div>
      <p class="manager-note">
        <Icon name="book" :size="14" />
        开源跨平台漫画阅读器（Tauri 2 + Rust + Vue 3）。软件本身不带漫画内容，漫画源为用户自行添加的 JS 插件，兼容 Venera 源格式。
      </p>
    </section>
  </div>
</template>
