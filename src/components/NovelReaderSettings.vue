<script setup lang="ts">
/**
 * 小说阅读设置面板：设置页与小说阅读器内弹层共用同款。
 * 只读写 novelSettings（独立 key），不碰漫画阅读设置。
 */
import {
  NOVEL_BGS,
  novelSettings,
  resetNovelSettings,
  updateNovelSettings,
} from "../novelSettings";

withDefaults(defineProps<{ showReset?: boolean }>(), { showReset: false });
</script>

<template>
  <div class="novel-set">
    <div class="novel-set-row">
      <span>字号 {{ novelSettings.fontSize }}</span>
      <input
        type="range" min="15" max="28" step="1" aria-label="小说字号"
        :value="novelSettings.fontSize"
        @input="updateNovelSettings({ fontSize: Number(($event.target as HTMLInputElement).value) })"
      >
    </div>
    <div class="novel-set-row">
      <span>行距 {{ novelSettings.lineHeight.toFixed(2) }}</span>
      <input
        type="range" min="1.3" max="2.3" step="0.05" aria-label="小说行距"
        :value="novelSettings.lineHeight"
        @input="updateNovelSettings({ lineHeight: Number(($event.target as HTMLInputElement).value) })"
      >
    </div>
    <div class="novel-set-row">
      <span>段距 {{ novelSettings.paraGap.toFixed(1) }}</span>
      <input
        type="range" min="0" max="2" step="0.1" aria-label="小说段距"
        :value="novelSettings.paraGap"
        @input="updateNovelSettings({ paraGap: Number(($event.target as HTMLInputElement).value) })"
      >
    </div>
    <div class="novel-set-row">
      <span>背景</span>
      <div class="novel-bgs">
        <button
          v-for="b in NOVEL_BGS" :key="b.bg" :style="{ background: b.bg, color: b.fg }"
          :class="{ on: novelSettings.bg === b.bg }"
          @click="updateNovelSettings({ bg: b.bg })"
        >{{ b.name }}</button>
      </div>
    </div>
    <div class="novel-set-row">
      <span>模式</span>
      <div class="novel-bgs">
        <button :class="{ on: novelSettings.mode === 'scroll' }" @click="updateNovelSettings({ mode: 'scroll' })">滚动</button>
        <button :class="{ on: novelSettings.mode === 'page' }" @click="updateNovelSettings({ mode: 'page' })">翻页</button>
      </div>
    </div>
    <div class="novel-set-row">
      <span>首行缩进</span>
      <div class="novel-bgs">
        <button :class="{ on: novelSettings.indent }" @click="updateNovelSettings({ indent: true })">开</button>
        <button :class="{ on: !novelSettings.indent }" @click="updateNovelSettings({ indent: false })">关</button>
      </div>
    </div>
    <!-- 预览：按当前小说排版渲染，与漫画设置无关 -->
    <div
      class="novel-set-preview"
      :style="{
        background: NOVEL_BGS.find((b) => b.bg === novelSettings.bg)?.bg,
        color: NOVEL_BGS.find((b) => b.bg === novelSettings.bg)?.fg,
        fontSize: novelSettings.fontSize + 'px',
        lineHeight: novelSettings.lineHeight,
      }"
    >
      <p :style="{ marginBottom: novelSettings.paraGap + 'em', textIndent: novelSettings.indent ? '2em' : '0' }">少年推开窗，山风带着松香涌进来，远处云海翻腾。</p>
      <p :style="{ textIndent: novelSettings.indent ? '2em' : '0' }">他握紧手中的剑，知道这一去，再无回头路。</p>
    </div>
    <div v-if="showReset" class="novel-set-row">
      <span>恢复默认</span>
      <div class="novel-bgs">
        <button @click="resetNovelSettings">恢复</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.novel-set { display: flex; flex-direction: column; gap: 18px; padding: 14px 2px 12px; }
.novel-set-row { display: flex; align-items: center; gap: 16px; font-size: 14px; }
.novel-set-row > span { width: 84px; flex: none; }
.novel-set-row input[type="range"] { flex: 1; min-width: 0; }
.novel-bgs { display: flex; gap: 8px; flex-wrap: wrap; }
.novel-bgs button {
  border: 1px solid rgba(128,128,128,0.4); border-radius: 999px;
  padding: 7px 16px; font-size: 13px; background: transparent; color: inherit;
}
.novel-bgs button.on { outline: 2px solid currentColor; font-weight: 700; }
.novel-set-preview { border-radius: 16px; padding: 18px 20px; }
.novel-set-preview p { margin: 0; text-align: justify; word-break: break-word; }
</style>
