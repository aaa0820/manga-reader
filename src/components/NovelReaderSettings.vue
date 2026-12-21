<script setup lang="ts">
import { ref } from "vue";
import { NOVEL_BGS, novelSettings, resetNovelSettings, updateNovelSettings } from "../novelSettings";
import { importNovelFont, removeNovelFont } from "../novelFont";
import { ensureNovelBgLoaded, importNovelBg, novelBgUrl, removeNovelBg } from "../novelBg";
import { onMounted } from "vue";
const fontInput = ref<HTMLInputElement | null>(null);
const fontMsg = ref("");
async function onFontFile(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = "";
  if (!file) return;
  try {
    const name = await importNovelFont(file);
    updateNovelSettings({ fontFamily: "custom", customFontName: name });
    fontMsg.value = `已导入字体「${name}」`;
  } catch (err) {
    fontMsg.value = err instanceof Error ? err.message : "字体导入失败";
  }
}
async function clearFont() {
  await removeNovelFont();
  updateNovelSettings({ fontFamily: "system", customFontName: "" });
  fontMsg.value = "导入字体已删除";
}
withDefaults(defineProps<{ showReset?: boolean }>(), { showReset: false });
const bgInput = ref<HTMLInputElement | null>(null);
const bgMsg = ref("");
onMounted(() => { void ensureNovelBgLoaded(novelSettings.bgImageName); });
async function onBgFile(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = "";
  if (!file) return;
  try {
    const { name, luminance } = await importNovelBg(file);
    updateNovelSettings({ bgMode: "image", bgImageName: name, bgLuminance: luminance });
    bgMsg.value = "背景图已添加（不进备份，换机需重新导入）";
  } catch (err) {
    bgMsg.value = err instanceof Error ? err.message : "背景图导入失败";
  }
}
async function clearBg() {
  await removeNovelBg();
  updateNovelSettings({ bgMode: "preset", bgImageName: "" });
  bgMsg.value = "自定义背景已删除";
}
function pickPreset(bg: string) {
  updateNovelSettings({ bg, bgMode: "preset" });
}
const anims = [
  { v: "cover", label: "覆盖" }, { v: "slide", label: "滑动" },
  { v: "simulation", label: "仿真" }, { v: "scroll", label: "滚动" },
  { v: "none", label: "无动画" },
] as const;
const speeds = [["fast", "极速"], ["standard", "标准"], ["slow", "舒缓"], ["elegant", "优雅"]] as const;
function setNum(k: string, e: Event) {
  updateNovelSettings({ [k]: Number((e.target as HTMLInputElement).value) } as never);
}
/** 滑杆已填充比例，供轨道渐变（与参考图一致的填充感） */
function fill(v: number, min: number, max: number) {
  const p = Math.min(100, Math.max(0, ((v - min) / (max - min)) * 100));
  return { "--fill": p + "%" };
}
</script>
<template>
  <div class="novel-set">
    <section class="novel-set-card">
      <h4 class="novel-set-group">排版</h4>
      <div class="novel-slider-grid">
        <label class="novel-slider"><span>字号 <b>{{ novelSettings.fontSize }}</b></span>
          <input type="range" min="15" max="28" step="1" :value="novelSettings.fontSize" :style="fill(novelSettings.fontSize, 15, 28)" @input="setNum('fontSize', $event)"></label>
        <label class="novel-slider"><span>字距 <b>{{ novelSettings.letterSpacing.toFixed(1) }}</b></span>
          <input type="range" min="0" max="4" step="0.1" :value="novelSettings.letterSpacing" :style="fill(novelSettings.letterSpacing, 0, 4)" @input="setNum('letterSpacing', $event)"></label>
        <label class="novel-slider"><span>行距 <b>{{ novelSettings.lineHeight.toFixed(2) }}</b></span>
          <input type="range" min="1.3" max="2.3" step="0.05" :value="novelSettings.lineHeight" :style="fill(novelSettings.lineHeight, 1.3, 2.3)" @input="setNum('lineHeight', $event)"></label>
        <label class="novel-slider"><span>段距 <b>{{ novelSettings.paraGap.toFixed(1) }}</b></span>
          <input type="range" min="0" max="2" step="0.1" :value="novelSettings.paraGap" :style="fill(novelSettings.paraGap, 0, 2)" @input="setNum('paraGap', $event)"></label>
      </div>
      <label class="novel-slider"><span>左右边距 <b>{{ novelSettings.margin }}px</b></span>
        <input type="range" min="8" max="40" step="1" :value="novelSettings.margin" :style="fill(novelSettings.margin, 8, 40)" @input="setNum('margin', $event)"></label>
      <div class="novel-set-row"><span>首行缩进</span>
        <div class="novel-seg novel-seg-sm">
          <button :class="{ on: novelSettings.indent }" @click="updateNovelSettings({ indent: true })">开</button>
          <button :class="{ on: !novelSettings.indent }" @click="updateNovelSettings({ indent: false })">关</button>
        </div>
      </div>
    </section>

    <section class="novel-set-card">
      <h4 class="novel-set-group">翻页</h4>
      <div class="novel-seg novel-seg-fill">
        <button v-for="a in anims" :key="a.v" :class="{ on: novelSettings.animation === a.v }"
          @click="updateNovelSettings({ animation: a.v })">{{ a.label }}</button>
      </div>
      <div class="novel-set-row"><span>动画速度</span>
        <div class="novel-seg">
          <button v-for="a in speeds" :key="a[0]" :class="{ on: novelSettings.animSpeed === a[0] }" @click="updateNovelSettings({ animSpeed: a[0] })">{{ a[1] }}</button>
        </div>
      </div>
    </section>

    <section class="novel-set-card">
      <h4 class="novel-set-group">字体与背景</h4>
      <div class="novel-set-row"><span>字体</span>
        <div class="novel-seg novel-seg-wrap">
          <button :class="{ on: novelSettings.fontFamily === 'system' }" @click="updateNovelSettings({ fontFamily: 'system' })">系统</button>
          <button :class="{ on: novelSettings.fontFamily === 'serif' }" @click="updateNovelSettings({ fontFamily: 'serif' })">宋体</button>
          <button v-if="novelSettings.customFontName" class="novel-font-name" :class="{ on: novelSettings.fontFamily === 'custom' }" @click="updateNovelSettings({ fontFamily: 'custom' })">{{ novelSettings.customFontName }}</button>
          <button class="novel-seg-action" @click="fontInput?.click()">导入字体</button>
          <button v-if="novelSettings.customFontName" class="novel-seg-action" @click="clearFont">删除</button>
        </div>
        <input ref="fontInput" type="file" accept=".ttf,.otf,.woff,.woff2" style="display:none" aria-label="导入字体文件" @change="onFontFile">
      </div>
      <p v-if="fontMsg" class="novel-font-msg">{{ fontMsg }}</p>
      <label class="novel-slider"><span>字体粗细 <b>{{ novelSettings.fontWeight }}</b></span>
        <input type="range" min="300" max="700" step="100" :value="novelSettings.fontWeight" :style="fill(novelSettings.fontWeight, 300, 700)" @input="setNum('fontWeight', $event)"></label>
      <div class="novel-bg-head"><span>背景</span>
        <div class="novel-bg-actions">
          <button class="novel-bg-action" @click="bgInput?.click()">{{ novelSettings.bgImageName ? "换背景图" : "添加背景图" }}</button>
          <button v-if="novelSettings.bgImageName" class="novel-bg-action" @click="clearBg">删除</button>
        </div>
        <input ref="bgInput" type="file" accept="image/*" style="display:none" aria-label="添加背景图" @change="onBgFile">
      </div>
      <div class="novel-bgs">
        <button v-for="b in NOVEL_BGS" :key="b.bg" :style="{ background: b.bg, color: b.fg }"
          :class="{ on: novelSettings.bgMode === 'preset' && novelSettings.bg === b.bg }" @click="pickPreset(b.bg)">{{ b.name }}</button>
        <button v-if="novelSettings.bgImageName" class="novel-bg-thumb"
          :style="novelBgUrl ? { backgroundImage: `url(${novelBgUrl})` } : {}"
          :class="{ on: novelSettings.bgMode === 'image' }"
          @click="updateNovelSettings({ bgMode: 'image' })"><span>图片</span></button>
      </div>
      <template v-if="novelSettings.bgMode === 'image' && novelSettings.bgImageName">
        <label class="novel-slider"><span>背景遮罩 <b>{{ novelSettings.bgDim }}%</b></span>
          <input type="range" min="0" max="80" step="5" :value="novelSettings.bgDim" :style="fill(novelSettings.bgDim, 0, 80)" @input="setNum('bgDim', $event)"></label>
        <div class="novel-set-row"><span>文字颜色</span>
          <div class="novel-seg">
            <button :class="{ on: novelSettings.bgText === 'auto' }" @click="updateNovelSettings({ bgText: 'auto' })">自动</button>
            <button :class="{ on: novelSettings.bgText === 'dark' }" @click="updateNovelSettings({ bgText: 'dark' })">深色</button>
            <button :class="{ on: novelSettings.bgText === 'light' }" @click="updateNovelSettings({ bgText: 'light' })">浅色</button>
          </div>
        </div>
      </template>
      <p v-if="bgMsg" class="novel-font-msg">{{ bgMsg }}</p>
      <label class="novel-slider"><span>亮度 <b>{{ 100 - novelSettings.brightnessShade }}</b></span>
        <input type="range" min="20" max="100" step="1" :value="100 - novelSettings.brightnessShade" :style="fill(100 - novelSettings.brightnessShade, 20, 100)" @input="updateNovelSettings({ brightnessShade: 100 - Number(($event.target as HTMLInputElement).value) })"></label>
    </section>

    <div v-if="showReset" class="novel-set-row novel-reset"><span>恢复默认</span>
      <button class="novel-reset-btn" @click="resetNovelSettings">恢复</button>
    </div>
  </div>
</template>
<style scoped>
/* 与 App 设置页同一套：大圆角卡片 + 风格色分段/滑杆，紧凑不占满屏 */
.novel-set{display:flex;flex-direction:column;gap:10px}
.novel-set-card{
  background:color-mix(in srgb,var(--primary) 6%,var(--surface-2,#eef1f6));
  border:1px solid color-mix(in srgb,var(--primary) 8%,transparent);
  border-radius:20px;padding:12px 14px 10px;
  display:flex;flex-direction:column;gap:8px;
}
.novel-set-group{margin:0;font-size:13px;font-weight:700;color:var(--muted,#8a93a5);letter-spacing:.04em}
.novel-slider-grid{display:grid;grid-template-columns:1fr 1fr;gap:4px 18px}
.novel-slider{display:flex;flex-direction:column;gap:0;font-size:14px;min-width:0}
.novel-slider span{display:flex;justify-content:space-between;align-items:baseline}
.novel-slider b{color:var(--primary);font-weight:700;font-variant-numeric:tabular-nums}
.novel-slider input[type=range]{
  -webkit-appearance:none;appearance:none;width:100%;height:34px;margin:0;background:transparent;cursor:pointer;
}
.novel-slider input[type=range]::-webkit-slider-runnable-track{
  height:6px;border-radius:999px;
  background:linear-gradient(to right,var(--primary) var(--fill,50%),color-mix(in srgb,var(--text) 14%,transparent) var(--fill,50%));
}
.novel-slider input[type=range]::-webkit-slider-thumb{
  -webkit-appearance:none;width:24px;height:24px;margin-top:-9px;border-radius:50%;
  background:#fff;border:1px solid color-mix(in srgb,var(--text) 10%,transparent);
  box-shadow:0 2px 8px rgba(0,0,0,.18);
}
.novel-slider input[type=range]::-moz-range-track{height:6px;border-radius:999px;background:color-mix(in srgb,var(--text) 14%,transparent)}
.novel-slider input[type=range]::-moz-range-progress{height:6px;border-radius:999px;background:var(--primary)}
.novel-slider input[type=range]::-moz-range-thumb{width:23px;height:23px;border-radius:50%;background:#fff;border:1px solid color-mix(in srgb,var(--text) 10%,transparent);box-shadow:0 2px 8px rgba(0,0,0,.18)}
.novel-set-row{display:flex;align-items:center;gap:12px;font-size:14.5px;min-height:40px}
.novel-set-row>span{flex:none;width:72px}
.novel-seg{display:flex;gap:2px;flex:1;padding:3px;border-radius:999px;background:color-mix(in srgb,var(--text) 7%,transparent)}
.novel-seg button{
  flex:1;border:0;background:transparent;color:var(--text-2,inherit);
  padding:8px 4px;border-radius:999px;font-size:13.5px;white-space:nowrap;min-height:36px;
  transition:background .15s,color .15s;
}
.novel-seg button.on{background:var(--primary);color:var(--on-primary,#fff);font-weight:700;box-shadow:var(--primary-shadow,none)}
.novel-seg-sm{flex:none;width:132px}
.novel-seg-wrap{flex-wrap:wrap;border-radius:18px}
.novel-seg-wrap button{flex:1 1 auto;padding-left:12px;padding-right:12px}
.novel-seg button.novel-seg-action{color:var(--primary);font-weight:600}
.novel-font-name{max-width:130px;overflow:hidden;text-overflow:ellipsis}
.novel-bg-head{display:flex;align-items:center;justify-content:space-between;font-size:14.5px;min-height:36px}
.novel-bg-actions{display:flex;gap:4px}
.novel-bg-action{border:0;background:transparent;color:var(--primary);font-weight:600;font-size:13.5px;padding:8px 10px;border-radius:999px;min-height:36px}
.novel-bgs{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
.novel-bgs button{
  border:1px solid color-mix(in srgb,var(--text) 16%,transparent);
  border-radius:14px;padding:8px 4px;font-size:13px;min-height:44px;white-space:nowrap;
}
.novel-bg-thumb{background-size:cover;background-position:center;display:flex;align-items:flex-end;justify-content:center;padding:4px!important}
.novel-bg-thumb span{background:rgba(0,0,0,.45);color:#fff;border-radius:999px;padding:1px 9px;font-size:11.5px}
.novel-bgs button.on{outline:2px solid var(--primary);outline-offset:1px;font-weight:700}
.novel-font-msg{font-size:12.5px;color:var(--muted,#888);margin:0}
.novel-reset{padding:2px 4px}
.novel-reset-btn{
  flex:1;border:1px solid color-mix(in srgb,var(--text) 18%,transparent);
  background:transparent;color:inherit;border-radius:999px;padding:10px;font-size:14px;min-height:42px;
}
</style>
