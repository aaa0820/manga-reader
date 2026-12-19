<script setup lang="ts">
/**
 * 阅读设置：阅读器内三页签（阅读模式 / 常规 / 滤镜，照 Mihon 面板），
 * 设置页 grouped 时三组纵向全展开。改动即时持久化并生效。
 * 选中态跟随风格色（--primary），不写死粉色。
 */
import { computed, ref } from "vue";
import { settings, updateSettings, type AppSettings } from "../store";
import Icon from "./Icon.vue";

const props = withDefaults(defineProps<{ grouped?: boolean; tabbed?: boolean }>(), {
  grouped: false,
  tabbed: false,
});
const emit = defineEmits<{ close: [] }>();

type Tab = "mode" | "general" | "filter";
const activeTab = ref<Tab>("mode");
const showSection = (t: Tab) => !props.tabbed || activeTab.value === t;

const GAP_OPTIONS = [0, 4, 8, 12, 16];
const PRELOAD_OPTIONS = [0, 1, 3, 5, 10];
const WIDTH_OPTIONS = [70, 85, 100];
const SPEED_OPTIONS = [30, 60, 120, 200];

/* 阅读模式四选一：单页右到左 / 单页左到右 / 条漫 / 条漫（页间空隙） */
type ReadModeChoice = "page-rtl" | "page-ltr" | "webtoon" | "webtoon-gap";
const readModeChoice = computed<ReadModeChoice>(() => {
  if (settings.readerMode === "page") {
    return settings.pageDirection === "rtl" ? "page-rtl" : "page-ltr";
  }
  return settings.pageGap > 0 ? "webtoon-gap" : "webtoon";
});
function setReadMode(c: ReadModeChoice) {
  if (c === "page-rtl") updateSettings({ readerMode: "page", pageDirection: "rtl" });
  else if (c === "page-ltr") updateSettings({ readerMode: "page", pageDirection: "ltr" });
  else if (c === "webtoon") updateSettings({ readerMode: "scroll", pageGap: 0 });
  else updateSettings({ readerMode: "scroll", pageGap: settings.pageGap > 0 ? settings.pageGap : 12 });
}

function setTapZoneLayout(v: AppSettings["tapZoneLayout"]) {
  updateSettings({ tapZoneLayout: v, tapToTurn: v !== "off" });
}
function setInvertTapAxis(v: AppSettings["invertTapAxis"]) {
  updateSettings({ invertTapAxis: v, invertTapZones: v === "horizontal" || v === "both" });
}
function setZoomMode(v: AppSettings["zoomMode"]) {
  updateSettings({
    zoomMode: v,
    pageFit: v === "height" ? "height" : "width",
  });
}
function setPageLayout(v: AppSettings["pageLayout"]) {
  updateSettings({ pageLayout: v, doublePage: v === "double" });
}
function resetFilters() {
  updateSettings({
    readerBrightness: 100,
    readerContrast: 100,
    readerGrayscale: false,
    readerEyeCare: false,
    readerInvert: false,
  });
}
</script>

<template>
  <div class="reader-settings">
    <!-- 阅读器内三页签 -->
    <div v-if="tabbed" class="reader-tabs" role="tablist" aria-label="阅读设置">
      <button role="tab" :aria-selected="activeTab === 'mode'"
        :class="{ active: activeTab === 'mode' }" @click="activeTab = 'mode'">阅读模式</button>
      <button role="tab" :aria-selected="activeTab === 'general'"
        :class="{ active: activeTab === 'general' }" @click="activeTab = 'general'">常规</button>
      <button role="tab" :aria-selected="activeTab === 'filter'"
        :class="{ active: activeTab === 'filter' }" @click="activeTab = 'filter'">滤镜</button>
      <button class="reader-round-btn small reader-tabs-close" aria-label="关闭"
        @click="emit('close')">
        <Icon name="x" :size="18" />
      </button>
    </div>

    <!-- ============ 阅读模式 ============ -->
    <template v-if="showSection('mode')">
      <div v-if="grouped" class="set-pref-group-title">阅读模式</div>

      <div class="rs-chips" role="group" aria-label="阅读模式">
        <button class="rs-chip" :class="{ active: readModeChoice === 'page-rtl' }"
          @click="setReadMode('page-rtl')">单页式（从右到左）</button>
        <button class="rs-chip" :class="{ active: readModeChoice === 'page-ltr' }"
          @click="setReadMode('page-ltr')">单页式（从左到右）</button>
        <button class="rs-chip" :class="{ active: readModeChoice === 'webtoon' }"
          @click="setReadMode('webtoon')">条漫</button>
        <button class="rs-chip" :class="{ active: readModeChoice === 'webtoon-gap' }"
          @click="setReadMode('webtoon-gap')">条漫（页间有空隙）</button>
      </div>

      <div class="rs-label">点按区域<span class="rs-label-note">单页式</span></div>
      <div class="rs-chips" role="group" aria-label="点按区域">
        <button class="rs-chip" :class="{ active: settings.tapZoneLayout === 'default' }"
          @click="setTapZoneLayout('default')">默认</button>
        <button class="rs-chip" :class="{ active: settings.tapZoneLayout === 'l' }"
          @click="setTapZoneLayout('l')">L 形</button>
        <button class="rs-chip" :class="{ active: settings.tapZoneLayout === 'kindle' }"
          @click="setTapZoneLayout('kindle')">Kindle</button>
        <button class="rs-chip" :class="{ active: settings.tapZoneLayout === 'sides' }"
          @click="setTapZoneLayout('sides')">两侧</button>
        <button class="rs-chip" :class="{ active: settings.tapZoneLayout === 'leftright' }"
          @click="setTapZoneLayout('leftright')">左右</button>
        <button class="rs-chip" :class="{ active: settings.tapZoneLayout === 'off' }"
          @click="setTapZoneLayout('off')">关闭</button>
      </div>

      <div class="rs-label">反转点按区域</div>
      <div class="rs-chips" role="group" aria-label="反转点按区域">
        <button class="rs-chip" :class="{ active: settings.invertTapAxis === 'none' }"
          @click="setInvertTapAxis('none')">无</button>
        <button class="rs-chip" :class="{ active: settings.invertTapAxis === 'horizontal' }"
          @click="setInvertTapAxis('horizontal')">左右</button>
        <button class="rs-chip" :class="{ active: settings.invertTapAxis === 'vertical' }"
          @click="setInvertTapAxis('vertical')">上下</button>
        <button class="rs-chip" :class="{ active: settings.invertTapAxis === 'both' }"
          @click="setInvertTapAxis('both')">全部</button>
      </div>

      <div class="rs-label">缩放模式<span class="rs-label-note">单页式</span></div>
      <div class="rs-chips" role="group" aria-label="缩放模式">
        <button class="rs-chip" :class="{ active: settings.zoomMode === 'screen' }"
          @click="setZoomMode('screen')">适应屏幕</button>
        <button class="rs-chip" :class="{ active: settings.zoomMode === 'width' }"
          @click="setZoomMode('width')">适应宽度</button>
        <button class="rs-chip" :class="{ active: settings.zoomMode === 'height' }"
          @click="setZoomMode('height')">适应高度</button>
        <button class="rs-chip" :class="{ active: settings.zoomMode === 'original' }"
          @click="setZoomMode('original')">原始大小</button>
      </div>

      <div class="rs-label">页面布局</div>
      <div class="rs-chips" role="group" aria-label="页面布局">
        <button class="rs-chip" :class="{ active: settings.pageLayout === 'single' }"
          @click="setPageLayout('single')">单页</button>
        <button class="rs-chip" :class="{ active: settings.pageLayout === 'double' }"
          @click="setPageLayout('double')">双页</button>
        <button class="rs-chip" :class="{ active: settings.pageLayout === 'auto' }"
          @click="setPageLayout('auto')">自动（基于方向）</button>
      </div>

      <div class="rs-checks">
        <button class="rs-check" role="checkbox" :aria-checked="settings.trimBorders"
          @click="updateSettings({ trimBorders: !settings.trimBorders })">
          <span class="rs-box" :class="{ on: settings.trimBorders }">
            <Icon v-if="settings.trimBorders" name="check" :size="14" />
          </span>裁剪边缘
        </button>
        <button class="rs-check" role="checkbox" :aria-checked="settings.splitWidePages"
          @click="updateSettings({ splitWidePages: !settings.splitWidePages })">
          <span class="rs-box" :class="{ on: settings.splitWidePages }">
            <Icon v-if="settings.splitWidePages" name="check" :size="14" />
          </span>拆分双页<span class="rs-label-note">宽图拆左右两半</span>
        </button>
        <button class="rs-check" role="checkbox" :aria-checked="settings.rotateWidePages"
          @click="updateSettings({ rotateWidePages: !settings.rotateWidePages })">
          <span class="rs-box" :class="{ on: settings.rotateWidePages }">
            <Icon v-if="settings.rotateWidePages" name="check" :size="14" />
          </span>旋转横向图片
        </button>
        <button class="rs-check" role="checkbox" :aria-checked="settings.pageTurnAnimation"
          @click="updateSettings({ pageTurnAnimation: !settings.pageTurnAnimation })">
          <span class="rs-box" :class="{ on: settings.pageTurnAnimation }">
            <Icon v-if="settings.pageTurnAnimation" name="check" :size="14" />
          </span>翻页动画
        </button>
        <button class="rs-check" role="checkbox" :aria-checked="settings.reverseDoublePage"
          @click="updateSettings({ reverseDoublePage: !settings.reverseDoublePage })">
          <span class="rs-box" :class="{ on: settings.reverseDoublePage }">
            <Icon v-if="settings.reverseDoublePage" name="check" :size="14" />
          </span>反向双页<span class="rs-label-note">双页/拆分时</span>
        </button>
        <button class="rs-check" role="checkbox" :aria-checked="settings.disableZoom"
          @click="updateSettings({ disableZoom: !settings.disableZoom })">
          <span class="rs-box" :class="{ on: settings.disableZoom }">
            <Icon v-if="settings.disableZoom" name="check" :size="14" />
          </span>禁用缩放
        </button>
        <button class="rs-check" role="checkbox" :aria-checked="settings.doubleTapZoom"
          @click="updateSettings({ doubleTapZoom: !settings.doubleTapZoom })">
          <span class="rs-box" :class="{ on: settings.doubleTapZoom }">
            <Icon v-if="settings.doubleTapZoom" name="check" :size="14" />
          </span>双击放大<span v-if="settings.disableZoom" class="rs-label-note">已被禁用缩放关闭</span>
        </button>
      </div>
    </template>

    <!-- ============ 常规 ============ -->
    <template v-if="showSection('general')">
      <div v-if="grouped" class="set-pref-group-title">常规</div>

      <div class="set-row set-row-stack">
        <span class="set-icon"><Icon name="layers" :size="20" /></span>
        <span class="set-main">
          <span class="set-title">页间间距</span>
          <small>条漫时图片之间的空隙</small>
        </span>
        <div class="segmented">
          <button v-for="g in GAP_OPTIONS" :key="g"
            :class="{ active: settings.pageGap === g }"
            @click="updateSettings({ pageGap: g })">{{ g === 0 ? "无" : `${g}px` }}</button>
        </div>
      </div>

      <div class="set-row set-row-stack">
        <span class="set-icon"><Icon name="layers" :size="20" /></span>
        <span class="set-main">
          <span class="set-title">图片宽度</span>
          <small>条漫时图片占屏宽比例</small>
        </span>
        <div class="segmented">
          <button v-for="w in WIDTH_OPTIONS" :key="w"
            :class="{ active: settings.readerImageWidth === w }"
            @click="updateSettings({ readerImageWidth: w })">{{ w }}%</button>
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

      <div class="set-row set-row-stack">
        <span class="set-icon"><Icon name="image" :size="20" /></span>
        <span class="set-main">
          <span class="set-title">阅读器背景</span>
          <small>图片周围的底色</small>
        </span>
        <div class="segmented">
          <button :class="{ active: settings.readerBg === 'black' }"
            @click="updateSettings({ readerBg: 'black' })">黑色</button>
          <button :class="{ active: settings.readerBg === 'gray' }"
            @click="updateSettings({ readerBg: 'gray' })">灰色</button>
          <button :class="{ active: settings.readerBg === 'white' }"
            @click="updateSettings({ readerBg: 'white' })">白色</button>
        </div>
      </div>

      <div class="set-row">
        <span class="set-icon"><Icon name="info" :size="20" /></span>
        <span class="set-main"><span class="set-title">显示页码</span><small>阅读器右下角显示当前页 / 总页数</small></span>
        <button class="switch" :class="{ on: settings.showPageNumber }" role="switch" :aria-checked="settings.showPageNumber" aria-label="显示页码" @click="updateSettings({ showPageNumber: !settings.showPageNumber })"><span class="switch-thumb"></span></button>
      </div>
      <div class="set-row">
        <span class="set-icon"><Icon name="layers" :size="20" /></span>
        <span class="set-main"><span class="set-title">阅读进度条</span><small>底栏显示可拖动的进度滑杆</small></span>
        <button class="switch" :class="{ on: settings.showProgressBar }" role="switch" :aria-checked="settings.showProgressBar" aria-label="阅读进度条" @click="updateSettings({ showProgressBar: !settings.showProgressBar })"><span class="switch-thumb"></span></button>
      </div>
      <div class="set-row">
        <span class="set-icon"><Icon name="grid" :size="20" /></span>
        <span class="set-main"><span class="set-title">全屏沉浸</span><small>默认隐藏工具栏，点中间唤出，几秒后自动隐藏</small></span>
        <button class="switch" :class="{ on: settings.immersiveMode }" role="switch" :aria-checked="settings.immersiveMode" aria-label="全屏沉浸" @click="updateSettings({ immersiveMode: !settings.immersiveMode })"><span class="switch-thumb"></span></button>
      </div>
      <div class="set-row">
        <span class="set-icon"><Icon name="sun" :size="20" /></span>
        <span class="set-main">
          <span class="set-title">保持屏幕常亮</span>
          <small>阅读时不自动息屏（系统不支持时自动失效）</small>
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
          <small>音量 + / − 上下翻页（部分安卓机型会被系统拦截）</small>
        </span>
        <button class="switch" :class="{ on: settings.volumeKeyTurn }" role="switch"
          :aria-checked="settings.volumeKeyTurn" aria-label="音量键翻页"
          @click="updateSettings({ volumeKeyTurn: !settings.volumeKeyTurn })">
          <span class="switch-thumb"></span>
        </button>
      </div>
      <div class="set-row">
        <span class="set-icon"><Icon name="download" :size="20" /></span>
        <span class="set-main"><span class="set-title">长按保存图片</span><small>长按当前页可保存图片或复制链接</small></span>
        <button class="switch" :class="{ on: settings.longPressSave }" role="switch" :aria-checked="settings.longPressSave" aria-label="长按保存图片" @click="updateSettings({ longPressSave: !settings.longPressSave })"><span class="switch-thumb"></span></button>
      </div>

      <div v-if="grouped" class="set-pref-group-title">自动滚动与章节</div>
      <div class="set-row">
        <span class="set-icon"><Icon name="play" :size="20" /></span>
        <span class="set-main"><span class="set-title">自动滚动</span><small>条漫模式自动慢滚，触摸时暂停</small></span>
        <button class="switch" :class="{ on: settings.autoScroll }" role="switch" :aria-checked="settings.autoScroll" aria-label="自动滚动" @click="updateSettings({ autoScroll: !settings.autoScroll })"><span class="switch-thumb"></span></button>
      </div>
      <div class="set-row set-row-stack">
        <span class="set-icon"><Icon name="clock" :size="20" /></span>
        <span class="set-main"><span class="set-title">自动滚动速度</span><small>每秒滚动的像素数</small></span>
        <div class="segmented">
          <button v-for="v in SPEED_OPTIONS" :key="v" :class="{ active: settings.autoScrollSpeed === v }" @click="updateSettings({ autoScrollSpeed: v })">{{ v }}</button>
        </div>
      </div>
      <div class="set-row">
        <span class="set-icon"><Icon name="next" :size="20" /></span>
        <span class="set-main"><span class="set-title">读完自动下一话</span><small>翻过最后一页或滚到底部时进入下一话</small></span>
        <button class="switch" :class="{ on: settings.autoNextChapter }" role="switch" :aria-checked="settings.autoNextChapter" aria-label="读完自动下一话" @click="updateSettings({ autoNextChapter: !settings.autoNextChapter })"><span class="switch-thumb"></span></button>
      </div>
      <div class="set-row">
        <span class="set-icon"><Icon name="check" :size="20" /></span>
        <span class="set-main"><span class="set-title">跳过已读章节</span><small>自动下一话时跳过已经读完的章节</small></span>
        <button class="switch" :class="{ on: settings.skipReadChapters }" role="switch" :aria-checked="settings.skipReadChapters" aria-label="跳过已读章节" @click="updateSettings({ skipReadChapters: !settings.skipReadChapters })"><span class="switch-thumb"></span></button>
      </div>
    </template>

    <!-- ============ 滤镜 ============ -->
    <template v-if="showSection('filter')">
      <div v-if="grouped" class="set-pref-group-title">滤镜</div>

      <div class="rs-slider-row">
        <span class="rs-slider-label">亮度</span>
        <input class="rs-slider" type="range" min="50" max="130" step="1"
          :value="settings.readerBrightness" aria-label="亮度"
          @input="updateSettings({ readerBrightness: Number(($event.target as HTMLInputElement).value) })" />
        <span class="rs-slider-value">{{ settings.readerBrightness }}%</span>
      </div>
      <div class="rs-slider-row">
        <span class="rs-slider-label">对比度</span>
        <input class="rs-slider" type="range" min="50" max="150" step="1"
          :value="settings.readerContrast" aria-label="对比度"
          @input="updateSettings({ readerContrast: Number(($event.target as HTMLInputElement).value) })" />
        <span class="rs-slider-value">{{ settings.readerContrast }}%</span>
      </div>

      <div class="rs-checks">
        <button class="rs-check" role="checkbox" :aria-checked="settings.readerGrayscale"
          @click="updateSettings({ readerGrayscale: !settings.readerGrayscale })">
          <span class="rs-box" :class="{ on: settings.readerGrayscale }">
            <Icon v-if="settings.readerGrayscale" name="check" :size="14" />
          </span>灰度
        </button>
        <button class="rs-check" role="checkbox" :aria-checked="settings.readerEyeCare"
          @click="updateSettings({ readerEyeCare: !settings.readerEyeCare })">
          <span class="rs-box" :class="{ on: settings.readerEyeCare }">
            <Icon v-if="settings.readerEyeCare" name="check" :size="14" />
          </span>护眼<span class="rs-label-note">暖色</span>
        </button>
        <button class="rs-check" role="checkbox" :aria-checked="settings.readerInvert"
          @click="updateSettings({ readerInvert: !settings.readerInvert })">
          <span class="rs-box" :class="{ on: settings.readerInvert }">
            <Icon v-if="settings.readerInvert" name="check" :size="14" />
          </span>反色<span class="rs-label-note">夜间看白底漫画</span>
        </button>
      </div>

      <button class="rs-reset" @click="resetFilters">恢复默认滤镜</button>
    </template>
  </div>
</template>
