<script setup lang="ts">
/** 阅读设置面板：设置页与阅读器内共用，改动即时持久化并生效。 */
import { settings, updateSettings } from "../store";

const GAP_OPTIONS = [0, 4, 8, 16];
const PRELOAD_OPTIONS = [0, 1, 3, 5, 10];
</script>

<template>
  <div class="reader-settings">
    <div class="settings-row">
      <span>默认阅读模式</span>
      <div class="segmented">
        <button :class="{ active: settings.readerMode === 'scroll' }"
          @click="updateSettings({ readerMode: 'scroll' })">上下滚动</button>
        <button :class="{ active: settings.readerMode === 'page' }"
          @click="updateSettings({ readerMode: 'page' })">左右翻页</button>
      </div>
    </div>

    <div class="settings-row">
      <span>翻页方向</span>
      <div class="segmented">
        <button :class="{ active: settings.pageDirection === 'ltr' }"
          @click="updateSettings({ pageDirection: 'ltr' })">左→右</button>
        <button :class="{ active: settings.pageDirection === 'rtl' }"
          @click="updateSettings({ pageDirection: 'rtl' })">右→左</button>
      </div>
    </div>

    <div class="settings-row">
      <span>点击区域翻页</span>
      <button class="switch" :class="{ on: settings.tapToTurn }" role="switch"
        :aria-checked="settings.tapToTurn" aria-label="点击区域翻页"
        @click="updateSettings({ tapToTurn: !settings.tapToTurn })">
        <span class="switch-thumb"></span>
      </button>
    </div>

    <div class="settings-row">
      <span>页间间距</span>
      <div class="segmented">
        <button v-for="g in GAP_OPTIONS" :key="g"
          :class="{ active: settings.pageGap === g }"
          @click="updateSettings({ pageGap: g })">{{ g === 0 ? "无" : `${g}px` }}</button>
      </div>
    </div>

    <div class="settings-row">
      <span>图片预加载</span>
      <div class="segmented">
        <button v-for="n in PRELOAD_OPTIONS" :key="n"
          :class="{ active: settings.preloadPages === n }"
          @click="updateSettings({ preloadPages: n })">{{ n === 0 ? "关" : `${n}页` }}</button>
      </div>
    </div>

    <div class="settings-row">
      <span>保持屏幕常亮</span>
      <button class="switch" :class="{ on: settings.keepScreenOn }" role="switch"
        :aria-checked="settings.keepScreenOn" aria-label="保持屏幕常亮"
        @click="updateSettings({ keepScreenOn: !settings.keepScreenOn })">
        <span class="switch-thumb"></span>
      </button>
    </div>

    <div class="settings-row">
      <span>音量键翻页</span>
      <button class="switch" :class="{ on: settings.volumeKeyTurn }" role="switch"
        :aria-checked="settings.volumeKeyTurn" aria-label="音量键翻页"
        @click="updateSettings({ volumeKeyTurn: !settings.volumeKeyTurn })">
        <span class="switch-thumb"></span>
      </button>
    </div>
  </div>
</template>
