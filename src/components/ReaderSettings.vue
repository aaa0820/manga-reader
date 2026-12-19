<script setup lang="ts">
/** 阅读设置面板：设置页与阅读器内共用，改动即时持久化并生效。 */
import { settings, updateSettings } from "../store";
import Icon from "./Icon.vue";

/** grouped：设置二级页里显示 Preference 分组小标题；阅读器弹层快捷版不显示 */
withDefaults(defineProps<{ grouped?: boolean }>(), { grouped: false });

const GAP_OPTIONS = [0, 4, 8, 16];
const PRELOAD_OPTIONS = [0, 1, 3, 5, 10];
</script>

<template>
  <div class="reader-settings">
    <div v-if="grouped" class="set-pref-group-title">翻页方式</div>
    <div class="set-row set-row-stack">
      <span class="set-icon"><Icon name="scroll" :size="20" /></span>
      <span class="set-main">
        <span class="set-title">默认阅读模式</span>
        <small>打开章节时的翻页方式</small>
      </span>
      <div class="segmented">
        <button :class="{ active: settings.readerMode === 'scroll' }"
          @click="updateSettings({ readerMode: 'scroll' })">上下滚动</button>
        <button :class="{ active: settings.readerMode === 'page' }"
          @click="updateSettings({ readerMode: 'page' })">左右翻页</button>
      </div>
    </div>

    <div class="set-row set-row-stack">
      <span class="set-icon"><Icon name="swap" :size="20" /></span>
      <span class="set-main">
        <span class="set-title">翻页方向</span>
        <small>右→左更接近日漫习惯</small>
      </span>
      <div class="segmented">
        <button :class="{ active: settings.pageDirection === 'ltr' }"
          @click="updateSettings({ pageDirection: 'ltr' })">左→右</button>
        <button :class="{ active: settings.pageDirection === 'rtl' }"
          @click="updateSettings({ pageDirection: 'rtl' })">右→左</button>
      </div>
    </div>

    <div class="set-row">
      <span class="set-icon"><Icon name="play" :size="20" /></span>
      <span class="set-main">
        <span class="set-title">点击区域翻页</span>
        <small>点屏幕左右两侧翻页</small>
      </span>
      <button class="switch" :class="{ on: settings.tapToTurn }" role="switch"
        :aria-checked="settings.tapToTurn" aria-label="点击区域翻页"
        @click="updateSettings({ tapToTurn: !settings.tapToTurn })">
        <span class="switch-thumb"></span>
      </button>
    </div>

    <div v-if="grouped" class="set-pref-group-title">显示与加载</div>
    <div class="set-row set-row-stack">
      <span class="set-icon"><Icon name="layers" :size="20" /></span>
      <span class="set-main">
        <span class="set-title">页间间距</span>
        <small>上下滚动时图片之间的空隙</small>
      </span>
      <div class="segmented">
        <button v-for="g in GAP_OPTIONS" :key="g"
          :class="{ active: settings.pageGap === g }"
          @click="updateSettings({ pageGap: g })">{{ g === 0 ? "无" : `${g}px` }}</button>
      </div>
    </div>

    <div class="set-row set-row-stack">
      <span class="set-icon"><Icon name="refresh" :size="20" /></span>
      <span class="set-main">
        <span class="set-title">图片预加载</span>
        <small>提前加载后面的页数</small>
      </span>
      <div class="segmented">
        <button v-for="n in PRELOAD_OPTIONS" :key="n"
          :class="{ active: settings.preloadPages === n }"
          @click="updateSettings({ preloadPages: n })">{{ n === 0 ? "关" : `${n}页` }}</button>
      </div>
    </div>

    <div v-if="grouped" class="set-pref-group-title">其他</div>
    <div class="set-row">
      <span class="set-icon"><Icon name="sun" :size="20" /></span>
      <span class="set-main">
        <span class="set-title">保持屏幕常亮</span>
        <small>阅读时不自动息屏</small>
      </span>
      <button class="switch" :class="{ on: settings.keepScreenOn }" role="switch"
        :aria-checked="settings.keepScreenOn" aria-label="保持屏幕常亮"
        @click="updateSettings({ keepScreenOn: !settings.keepScreenOn })">
        <span class="switch-thumb"></span>
      </button>
    </div>

    <div class="set-row">
      <span class="set-icon"><Icon name="chevronUp" :size="20" /></span>
      <span class="set-main">
        <span class="set-title">音量键翻页</span>
        <small>音量 + / − 上下翻页</small>
      </span>
      <button class="switch" :class="{ on: settings.volumeKeyTurn }" role="switch"
        :aria-checked="settings.volumeKeyTurn" aria-label="音量键翻页"
        @click="updateSettings({ volumeKeyTurn: !settings.volumeKeyTurn })">
        <span class="switch-thumb"></span>
      </button>
    </div>
  </div>
</template>
