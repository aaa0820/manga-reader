<script setup lang="ts">
import { NOVEL_BGS, novelSettings, resetNovelSettings, updateNovelSettings } from "../novelSettings";
withDefaults(defineProps<{ showReset?: boolean }>(), { showReset: false });
const anims = [
  { v: "cover", label: "覆盖" }, { v: "slide", label: "滑动" },
  { v: "simulation", label: "仿真" }, { v: "scroll", label: "滚动" },
  { v: "none", label: "无动画" },
] as const;
function setNum(k: string, e: Event) {
  updateNovelSettings({ [k]: Number((e.target as HTMLInputElement).value) } as never);
}
</script>
<template>
  <div class="novel-set">
    <div class="novel-set-title">原生排版</div>
    <div class="novel-set-preview"
      :style="{ background: NOVEL_BGS.find(b => b.bg === novelSettings.bg)?.bg, color: NOVEL_BGS.find(b => b.bg === novelSettings.bg)?.fg, fontSize: Math.min(novelSettings.fontSize, 20) + 'px', lineHeight: 1.5, letterSpacing: novelSettings.letterSpacing + 'px', fontWeight: novelSettings.fontWeight }">
      <p :style="{ textIndent: novelSettings.indent ? '2em' : '0' }">少年推开窗，山风带着松香涌进来，远处云海翻腾。</p>
    </div>
    <div class="novel-set-card">
      <div class="novel-slider-grid">
        <label><span>字号 <b>{{ novelSettings.fontSize }}</b></span>
          <input type="range" min="15" max="28" step="1" :value="novelSettings.fontSize" @input="setNum('fontSize', $event)"></label>
        <label><span>字距 <b>{{ novelSettings.letterSpacing.toFixed(1) }}</b></span>
          <input type="range" min="0" max="4" step="0.1" :value="novelSettings.letterSpacing" @input="setNum('letterSpacing', $event)"></label>
        <label><span>行距 <b>{{ novelSettings.lineHeight.toFixed(2) }}</b></span>
          <input type="range" min="1.3" max="2.3" step="0.05" :value="novelSettings.lineHeight" @input="setNum('lineHeight', $event)"></label>
        <label><span>段距 <b>{{ novelSettings.paraGap.toFixed(1) }}</b></span>
          <input type="range" min="0" max="2" step="0.1" :value="novelSettings.paraGap" @input="setNum('paraGap', $event)"></label>
      </div>
    </div>
    <div class="novel-set-card">
      <div class="novel-anim-row">
        <button v-for="a in anims" :key="a.v" :class="{ on: novelSettings.animation === a.v }"
          @click="updateNovelSettings({ animation: a.v })">{{ a.label }}</button>
      </div>
      <label class="novel-weight"><span>字体粗细 <b>{{ novelSettings.fontWeight }}</b></span>
        <input type="range" min="300" max="700" step="100" :value="novelSettings.fontWeight" @input="setNum('fontWeight', $event)"></label>
      <div class="novel-set-row"><span>背景</span>
        <div class="novel-bgs">
          <button v-for="b in NOVEL_BGS" :key="b.bg" :style="{ background: b.bg, color: b.fg }"
            :class="{ on: novelSettings.bg === b.bg }" @click="updateNovelSettings({ bg: b.bg })">{{ b.name }}</button>
        </div>
      </div>
      <div class="novel-set-row"><span>首行缩进</span>
        <div class="novel-bgs novel-indent">
          <button :class="{ on: novelSettings.indent }" @click="updateNovelSettings({ indent: true })">开</button>
          <button :class="{ on: !novelSettings.indent }" @click="updateNovelSettings({ indent: false })">关</button>
        </div>
      </div>
      <label class="novel-weight"><span>自动滚动速度 <b>{{ novelSettings.autoSpeed }}</b></span>
        <input type="range" min="10" max="120" step="5" :value="novelSettings.autoSpeed" @input="setNum('autoSpeed', $event)"></label>
    </div>
    <div v-if="showReset" class="novel-set-row"><span>恢复默认</span>
      <div class="novel-bgs"><button @click="resetNovelSettings">恢复</button></div>
    </div>
  </div>
</template>
<style scoped>
.novel-set{display:flex;flex-direction:column;gap:10px;padding:2px 0 4px}
.novel-set-title{font-size:15px;font-weight:600}
.novel-set-preview{border-radius:12px;padding:8px 14px;overflow:hidden}
.novel-set-preview p{margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.novel-set-card{background:rgba(128,128,128,.10);border-radius:16px;padding:10px 14px}
.novel-slider-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px 16px}
.novel-slider-grid label,.novel-weight{display:flex;flex-direction:column;gap:2px;font-size:13px}
.novel-slider-grid span,.novel-weight span{display:flex;justify-content:space-between}
.novel-slider-grid b,.novel-weight b{color:var(--primary,#e5484d);font-weight:600}
input[type=range]{width:100%;height:24px;accent-color:var(--primary,#e5484d);margin:0}
.novel-anim-row{display:flex;gap:2px;flex-wrap:nowrap;margin-bottom:6px}
.novel-anim-row button{flex:1;border:0;background:transparent;color:inherit;padding:7px 2px;border-radius:10px;font-size:13.5px;white-space:nowrap}
.novel-anim-row button.on{background:var(--primary,#e5484d);color:#fff;font-weight:700}
.novel-weight{margin:4px 0}
.novel-set-row{display:flex;align-items:center;gap:10px;font-size:13.5px;margin:6px 0}
.novel-set-row>span{width:64px;flex:none}
.novel-bgs{display:flex;gap:6px;flex-wrap:nowrap;flex:1}
.novel-bgs button{flex:1;border:1px solid rgba(128,128,128,.4);border-radius:999px;padding:5px 4px;font-size:12.5px;background:transparent;color:inherit;white-space:nowrap}
.novel-bgs button.on{outline:2px solid currentColor;font-weight:700}
.novel-indent button{flex:none;width:72px}
</style>
