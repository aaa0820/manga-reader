<script setup lang="ts">
import { nextTick, ref } from "vue";
import { NOVEL_BGS, novelSettings, resetNovelSettings, switchNovelBg, updateNovelSettings } from "../novelSettings";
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
const emit = defineEmits<{ close: [] }>();
const sub = ref<"" | "font" | "indent" | "margin" | "info">("");
const subEl = ref<HTMLElement | null>(null);
function toggleSub(k: typeof sub.value) {
  sub.value = sub.value === k ? "" : k;
  /* 子面板展开在按钮行下方、面板可视区外时自动滚入，避免点了像没反应 */
  if (sub.value) void nextTick(() => subEl.value?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
}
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
  switchNovelBg(bg);
}
const anims = [
  { v: "cover", label: "覆盖" }, { v: "micro", label: "微读" },
  { v: "slide", label: "滑动" }, { v: "simulation", label: "仿真" },
  { v: "scroll", label: "滚动" }, { v: "none", label: "无动画" },
] as const;
const speeds = [["fast", "极速"], ["standard", "标准"], ["slow", "舒缓"], ["elegant", "优雅"]] as const;
function setNum(k: string, e: Event) {
  updateNovelSettings({ [k]: Number((e.target as HTMLInputElement).value) } as never);
}
</script>
<template>
  <div class="iface">
    <div class="iface-title">原生排版</div>
    <section class="iface-card">
      <div class="iface-grid">
        <div class="iface-slider">
          <div class="iface-slider-head"><span>字号</span><b>{{ novelSettings.fontSize }}</b></div>
          <div class="miuix"><span class="miuix-sign">−</span>
            <input type="range" min="12" max="32" step="1" :value="novelSettings.fontSize" aria-label="字号" @input="setNum('fontSize', $event)">
            <span class="miuix-sign">+</span></div>
        </div>
        <div class="iface-slider">
          <div class="iface-slider-head"><span>字距</span><b>{{ novelSettings.letterSpacing.toFixed(1) }}</b></div>
          <div class="miuix"><span class="miuix-sign">−</span>
            <input type="range" min="-1" max="1" step="0.1" :value="novelSettings.letterSpacing" aria-label="字距" @input="setNum('letterSpacing', $event)">
            <span class="miuix-sign">+</span></div>
        </div>
        <div class="iface-slider">
          <div class="iface-slider-head"><span>行距</span><b>{{ (novelSettings.lineHeight - 1.1).toFixed(1) }}</b></div>
          <div class="miuix"><span class="miuix-sign">−</span>
            <input type="range" min="1.1" max="1.8" step="0.1" :value="novelSettings.lineHeight" aria-label="行距" @input="setNum('lineHeight', $event)">
            <span class="miuix-sign">+</span></div>
        </div>
        <div class="iface-slider">
          <div class="iface-slider-head"><span>段距</span><b>{{ novelSettings.paraGap.toFixed(1) }}</b></div>
          <div class="miuix"><span class="miuix-sign">−</span>
            <input type="range" min="0" max="1.6" step="0.1" :value="novelSettings.paraGap" aria-label="段距" @input="setNum('paraGap', $event)">
            <span class="miuix-sign">+</span></div>
        </div>
      </div>
      <div class="iface-slider iface-bright">
        <div class="iface-slider-head"><span>亮度</span>
          <button class="iface-bright-auto" :class="{ on: novelSettings.brightnessAuto }"
            @click="updateNovelSettings({ brightnessAuto: !novelSettings.brightnessAuto })">
            {{ novelSettings.brightnessAuto ? "自动" : "手动" }}</button></div>
        <div class="miuix" :class="{ disabled: novelSettings.brightnessAuto }"><span class="miuix-sign">−</span>
          <input type="range" min="20" max="100" :disabled="novelSettings.brightnessAuto"
            :value="novelSettings.brightnessAuto ? 60 : 100 - novelSettings.brightnessShade" aria-label="亮度"
            @input="updateNovelSettings({ brightnessShade: 100 - Number(($event.target as HTMLInputElement).value) })">
          <span class="miuix-sign">+</span></div>
      </div>
    </section>

    <section class="iface-card">
      <div class="iface-anim-row">
        <button v-for="a in anims" :key="a.v" :class="{ on: novelSettings.animation === a.v }"
          @click="updateNovelSettings({ animation: a.v })">{{ a.label }}</button>
      </div>
      <div class="iface-label">翻页动画速度</div>
      <div class="iface-speed-row">
        <button v-for="a in speeds" :key="a[0]" :class="{ on: novelSettings.animSpeed === a[0] }"
          @click="updateNovelSettings({ animSpeed: a[0] })">{{ a[1] }}</button>
      </div>
      <div class="iface-slider iface-weight">
        <div class="iface-slider-head"><span>字体粗细</span><b>{{ novelSettings.fontWeight }}</b></div>
        <div class="miuix miuix-red">
          <input type="range" min="100" max="900" step="100" :value="novelSettings.fontWeight"
            :style="{ '--fill': ((novelSettings.fontWeight - 100) / 8) + '%' }" aria-label="字体粗细" @input="setNum('fontWeight', $event)">
        </div>
      </div>
      <div class="iface-actions">
        <button :class="{ on: sub === 'font' }" @click="toggleSub('font')">字体</button>
        <button :class="{ on: sub === 'indent' }" @click="toggleSub('indent')">缩进</button>
        <button :class="{ on: sub === 'margin' }" @click="toggleSub('margin')">边距</button>
        <button @click="emit('close')">关闭</button>
        <button :class="{ on: sub === 'info' }" @click="toggleSub('info')">信息</button>
      </div>

      <div v-if="sub === 'font'" ref="subEl" class="iface-sub">
        <div class="novel-seg novel-seg-wrap">
          <button :class="{ on: novelSettings.fontFamily === 'system' }" @click="updateNovelSettings({ fontFamily: 'system' })">系统</button>
          <button :class="{ on: novelSettings.fontFamily === 'serif' }" @click="updateNovelSettings({ fontFamily: 'serif' })">宋体</button>
          <button v-if="novelSettings.customFontName" class="novel-font-name" :class="{ on: novelSettings.fontFamily === 'custom' }" @click="updateNovelSettings({ fontFamily: 'custom' })">{{ novelSettings.customFontName }}</button>
          <button class="novel-seg-action" @click="fontInput?.click()">导入字体</button>
          <button v-if="novelSettings.customFontName" class="novel-seg-action" @click="clearFont">删除</button>
        </div>
        <input ref="fontInput" type="file" accept=".ttf,.otf,.woff,.woff2" style="display:none" aria-label="导入字体文件" @change="onFontFile">
        <p v-if="fontMsg" class="novel-font-msg">{{ fontMsg }}</p>
      </div>
      <div v-else-if="sub === 'indent'" ref="subEl" class="iface-sub">
        <div class="iface-slider">
          <div class="iface-slider-head"><span>首行缩进</span><b>{{ novelSettings.indentChars }} 字</b></div>
          <div class="miuix"><span class="miuix-sign">−</span>
            <input type="range" min="0" max="4" step="1" :value="novelSettings.indentChars" aria-label="首行缩进字数" @input="setNum('indentChars', $event)">
            <span class="miuix-sign">+</span></div>
        </div>
      </div>
      <div v-else-if="sub === 'margin'" ref="subEl" class="iface-sub">
        <div class="iface-slider">
          <div class="iface-slider-head"><span>左右边距</span><b>{{ novelSettings.margin }}px</b></div>
          <div class="miuix"><span class="miuix-sign">−</span>
            <input type="range" min="8" max="40" step="1" :value="novelSettings.margin" aria-label="左右边距" @input="setNum('margin', $event)">
            <span class="miuix-sign">+</span></div>
        </div>
      </div>
      <div v-else-if="sub === 'info'" ref="subEl" class="iface-sub">
        <label class="iface-switch-row"><span>页眉（章节名+时钟）</span>
          <input type="checkbox" class="iface-switch" :checked="novelSettings.showHeader" @change="updateNovelSettings({ showHeader: ($event.target as HTMLInputElement).checked })"></label>
        <label class="iface-switch-row"><span>页脚（进度+页码）</span>
          <input type="checkbox" class="iface-switch" :checked="novelSettings.showFooter" @change="updateNovelSettings({ showFooter: ($event.target as HTMLInputElement).checked })"></label>
        <label class="iface-switch-row"><span>菜单顶部章节/书源栏</span>
          <input type="checkbox" class="iface-switch" :checked="novelSettings.showSubbar" @change="updateNovelSettings({ showSubbar: ($event.target as HTMLInputElement).checked })"></label>
      </div>

      <label class="iface-share-row"><span>共用布局</span>
        <input type="checkbox" class="iface-switch" :checked="novelSettings.shareLayout"
          @change="updateNovelSettings({ shareLayout: ($event.target as HTMLInputElement).checked })"></label>
    </section>

    <section class="iface-card">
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
        <div class="iface-slider">
          <div class="iface-slider-head"><span>背景遮罩</span><b>{{ novelSettings.bgDim }}%</b></div>
          <div class="miuix"><span class="miuix-sign">−</span>
            <input type="range" min="0" max="80" step="5" :value="novelSettings.bgDim" aria-label="背景遮罩" @input="setNum('bgDim', $event)">
            <span class="miuix-sign">+</span></div>
        </div>
        <div class="novel-set-row"><span>文字颜色</span>
          <div class="novel-seg">
            <button :class="{ on: novelSettings.bgText === 'auto' }" @click="updateNovelSettings({ bgText: 'auto' })">自动</button>
            <button :class="{ on: novelSettings.bgText === 'dark' }" @click="updateNovelSettings({ bgText: 'dark' })">深色</button>
            <button :class="{ on: novelSettings.bgText === 'light' }" @click="updateNovelSettings({ bgText: 'light' })">浅色</button>
          </div>
        </div>
      </template>
      <p v-if="bgMsg" class="novel-font-msg">{{ bgMsg }}</p>
    </section>

    <div v-if="showReset" class="novel-set-row novel-reset"><span>恢复默认</span>
      <button class="novel-reset-btn" @click="resetNovelSettings">恢复</button>
    </div>
  </div>
</template>
<style scoped>
/* 1:1 照参考图：浅粉灰底、粉卡、红选中、miuix 粗滑杆（-/+ 红字端点、白圆钮） */
.iface{display:flex;flex-direction:column;gap:8px;color:#1c1a1a}
.iface-title{font-size:14.5px;font-weight:500;padding:1px 3px 0}
.iface-card{background:#f1e3e2;border-radius:13px;padding:11px 13px 9px;display:flex;flex-direction:column;gap:9px}
.iface-grid{display:grid;grid-template-columns:1fr 1fr;gap:11px 15px}
.iface-slider{display:flex;flex-direction:column;gap:4px;min-width:0}
.iface-slider-head{display:flex;justify-content:space-between;align-items:baseline;font-size:13px;padding:0 2px}
.iface-slider-head b{color:#e23b32;font-weight:500;font-variant-numeric:tabular-nums}
.miuix{position:relative;display:flex;align-items:center}
.miuix input[type=range]{-webkit-appearance:none;appearance:none;flex:1;width:100%;height:28px;margin:0;background:transparent;cursor:pointer}
.miuix input[type=range]::-webkit-slider-runnable-track{height:28px;border-radius:14px;background:#f8e3e2;box-shadow:inset 0 1px 3px rgba(120,60,60,.08)}
.miuix input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:24px;height:24px;margin-top:2px;border-radius:50%;background:#fff;border:0;box-shadow:0 2px 7px rgba(90,40,40,.22);position:relative;z-index:2}
.miuix input[type=range]::-moz-range-track{height:28px;border-radius:14px;background:#f8e3e2}
.miuix input[type=range]::-moz-range-thumb{width:23px;height:23px;border-radius:50%;background:#fff;border:0;box-shadow:0 2px 7px rgba(90,40,40,.22)}
.miuix-sign{position:absolute;top:50%;transform:translateY(-52%);color:#e23b32;font-size:14px;pointer-events:none;z-index:1}
.miuix-sign:first-child{left:10px}
.miuix-sign:last-child{right:10px}
.miuix-red{width:min(272px,94%)}
.miuix-red input[type=range]::-webkit-slider-runnable-track{background:linear-gradient(to right,#e93b36 var(--fill,37%),transparent var(--fill,37%));box-shadow:none}
.miuix-red input[type=range]::-moz-range-track{background:transparent}
.miuix-red input[type=range]::-moz-range-progress{height:28px;border-radius:14px;background:#e93b36}
.iface-anim-row{display:grid;grid-template-columns:repeat(6,1fr);align-items:center}
.iface-anim-row button{border:0;background:transparent;color:inherit;font-size:13px;padding:6px 0;border-radius:9px;min-height:32px;white-space:nowrap}
.iface-anim-row button.on{background:#e93b36;color:#fff}
.iface-label{font-size:11.5px;color:#5c5555;margin-top:1px}
.iface-speed-row{display:grid;grid-template-columns:repeat(4,1fr);align-items:center}
.iface-speed-row button{border:0;background:transparent;color:inherit;font-size:13px;padding:7px 0;border-radius:9px;min-height:34px}
.iface-speed-row button.on{background:#e93b36;color:#fff}
.iface-weight{margin-top:2px}
.iface-bright-auto{border:0;background:transparent;color:#8a7a7a;font-size:12.5px;font-weight:600;padding:2px 4px;border-radius:8px}
.iface-bright-auto.on{color:#e23b32}
.miuix.disabled{opacity:.55}
.miuix.disabled .miuix-sign{color:#9a8f8f}
.iface-actions{display:grid;grid-template-columns:repeat(5,1fr);margin-top:3px}
.iface-actions button{border:0;background:transparent;color:inherit;font-size:13px;padding:7px 0;min-height:35px}
.iface-actions button.on{color:#e23b32;font-weight:600}
.iface-sub{border-top:1px solid rgba(120,70,70,.14);padding-top:8px;display:flex;flex-direction:column;gap:6px}
.iface-share-row,.iface-switch-row{display:flex;align-items:center;justify-content:space-between;font-size:13.5px;min-height:39px;cursor:pointer}
.iface-switch{appearance:none;-webkit-appearance:none;width:47px;height:28px;border-radius:999px;background:#f6e9e8;position:relative;flex:none;cursor:pointer;margin:0;box-shadow:inset 0 1px 4px rgba(120,60,60,.12);transition:background .18s}
.iface-switch::after{content:"";position:absolute;top:3px;left:3px;width:23px;height:23px;border-radius:50%;background:#3d3838;box-shadow:0 2px 6px rgba(0,0,0,.25);transition:left .18s,background .18s}
.iface-switch:checked{background:#e93b36}
.iface-switch:checked::after{left:21px;background:#fff}
.novel-seg{display:flex;gap:2px;flex:1;padding:3px;border-radius:999px;background:rgba(120,70,70,.09)}
.novel-seg button{flex:1;border:0;background:transparent;color:inherit;padding:6px 4px;border-radius:999px;font-size:12px;white-space:nowrap;min-height:29px}
.novel-seg button.on{background:#e93b36;color:#fff;font-weight:600}
.novel-seg-wrap{flex-wrap:wrap;border-radius:13px}
.novel-seg-wrap button{flex:1 1 auto;padding-left:9px;padding-right:9px}
.novel-seg button.novel-seg-action{color:#e23b32;font-weight:600}
.novel-font-name{max-width:100px;overflow:hidden;text-overflow:ellipsis}
.novel-bg-head{display:flex;align-items:center;justify-content:space-between;font-size:13px;min-height:29px}
.novel-bg-actions{display:flex;gap:4px}
.novel-bg-action{border:0;background:transparent;color:#e23b32;font-weight:600;font-size:12px;padding:6px 8px;border-radius:999px;min-height:29px}
.novel-bgs{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}
.novel-bgs button{border:1px solid rgba(90,60,60,.18);border-radius:11px;padding:6px 4px;font-size:11.5px;min-height:34px;white-space:nowrap}
.novel-bg-thumb{background-size:cover;background-position:center;display:flex;align-items:flex-end;justify-content:center;padding:4px!important}
.novel-bg-thumb span{background:rgba(0,0,0,.45);color:#fff;border-radius:999px;padding:1px 8px;font-size:11px}
.novel-bgs button.on{outline:2px solid #e93b36;outline-offset:1px;font-weight:700}
.novel-font-msg{font-size:11px;color:#8a7a7a;margin:0}
.novel-set-row{display:flex;align-items:center;gap:9px;font-size:12.5px;min-height:32px}
.novel-set-row>span{flex:none;width:58px}
.novel-reset{padding:2px 4px}
.novel-reset-btn{flex:1;border:1px solid rgba(90,60,60,.25);background:transparent;color:inherit;border-radius:999px;padding:7px;font-size:12.5px;min-height:32px}
/* 深色对应版 */
:global(:root[data-theme="dark"]) .iface{color:#f0e9e8}
:global(:root[data-theme="dark"]) .iface-card{background:#2c2224}
:global(:root[data-theme="dark"]) .iface-label{color:#b8a9a9}
:global(:root[data-theme="dark"]) .miuix input[type=range]::-webkit-slider-runnable-track{background:#3d2c2f}
:global(:root[data-theme="dark"]) .miuix input[type=range]::-moz-range-track{background:#3d2c2f}
:global(:root[data-theme="dark"]) .iface-switch{background:#3d2c2f}
:global(:root[data-theme="dark"]) .iface-switch::after{background:#d8cccc}
</style>
