<script setup lang="ts">
/**
 * 阅读设置：阅读器内三页签（阅读模式 / 常规 / 滤镜，照 Mihon 面板），
 * 设置页 grouped 时三组纵向全展开。改动即时持久化并生效。
 * 选中态跟随风格色（--primary），不写死粉色。
 */
import { computed, ref } from "vue";
import {
  BOOK_READER_FIELDS,
  clearBookReaderSettings,
  getBookReaderSettings,
  setBookReaderSettings,
  settings,
  updateSettings,
  type AppSettings,
  type BookReaderSettings,
} from "../store";
import Icon from "./Icon.vue";

const props = withDefaults(
  defineProps<{
    grouped?: boolean;
    tabbed?: boolean;
    /** 阅读器内传入当前书：可开启每本独立设置；设置页不传则纯全局 */
    sourceId?: string;
    mangaId?: string;
    mangaTitle?: string;
  }>(),
  { grouped: false, tabbed: false },
);

/* 每本独立设置：开启后模式/方向/页间距/背景/滤镜写本书覆盖项，
 * 其余项仍写全局；eff = 全局合并本书覆盖，面板显示与阅读器共用口径。 */
const bookOverride = computed<BookReaderSettings | undefined>(() =>
  props.sourceId && props.mangaId
    ? getBookReaderSettings(props.sourceId, props.mangaId)
    : undefined,
);
const hasBookOverride = computed(
  () => !!bookOverride.value && Object.keys(bookOverride.value).length > 0,
);
const eff = computed<AppSettings>(() => ({ ...settings, ...bookOverride.value }));

function update(patch: Partial<AppSettings>) {
  if (!hasBookOverride.value || !props.sourceId || !props.mangaId) {
    updateSettings(patch);
    return;
  }
  const bookPatch: Record<string, unknown> = {};
  const globalPatch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if ((BOOK_READER_FIELDS as readonly string[]).includes(k)) bookPatch[k] = v;
    else globalPatch[k] = v;
  }
  if (Object.keys(bookPatch).length) {
    setBookReaderSettings(props.sourceId, props.mangaId, bookPatch as BookReaderSettings);
  }
  if (Object.keys(globalPatch).length) {
    updateSettings(globalPatch as Partial<AppSettings>);
  }
}
function toggleBookOverride() {
  if (!props.sourceId || !props.mangaId) return;
  if (hasBookOverride.value) {
    clearBookReaderSettings(props.sourceId, props.mangaId);
    return;
  }
  // 开启时把当前生效值快照成本书覆盖，之后改动只影响这本书
  const snapshot: Record<string, unknown> = {};
  for (const f of BOOK_READER_FIELDS) snapshot[f] = eff.value[f];
  setBookReaderSettings(props.sourceId, props.mangaId, snapshot as BookReaderSettings);
}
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
  if (eff.value.readerMode === "page") {
    return eff.value.pageDirection === "rtl" ? "page-rtl" : "page-ltr";
  }
  return eff.value.pageGap > 0 ? "webtoon-gap" : "webtoon";
});
function setReadMode(c: ReadModeChoice) {
  if (c === "page-rtl") update({ readerMode: "page", pageDirection: "rtl" });
  else if (c === "page-ltr") update({ readerMode: "page", pageDirection: "ltr" });
  else if (c === "webtoon") update({ readerMode: "scroll", pageGap: 0 });
  else update({ readerMode: "scroll", pageGap: eff.value.pageGap > 0 ? eff.value.pageGap : 12 });
}

/* 阅读预设：一键套一组常用组合，套完仍可逐项微调；
 * 只动模式/方向/布局等结构项，不碰滤镜与夜间遮罩。
 * 本书独立设置开启时，模式/方向/页间距/背景只写本书，其余写全局。 */
type PresetId = "manga" | "webtoon" | "spread";
const PRESETS: { id: PresetId; name: string; desc: string; patch: Partial<AppSettings> }[] = [
  {
    id: "manga", name: "日漫", desc: "单页右到左 · 适应屏幕 · 裁边",
    patch: {
      readerMode: "page", pageDirection: "rtl", pageLayout: "single", doublePage: false,
      zoomMode: "screen", pageFit: "width", tapZoneLayout: "default", tapToTurn: true,
      invertTapAxis: "none", invertTapZones: false, pageTurnAnimation: true,
      trimBorders: true, guidedView: false, readerBg: "black",
    },
  },
  {
    id: "webtoon", name: "条漫", desc: "上下滚动 · 无页间距 · 跨话瀑布流",
    patch: {
      readerMode: "scroll", pageDirection: "ltr", pageGap: 0, readerImageWidth: 100,
      pageLayout: "single", doublePage: false, autoNextChapter: true,
      crossChapterScroll: true, guidedView: false, readerBg: "black",
    },
  },
  {
    id: "spread", name: "双页", desc: "双页并排右到左 · 适应屏幕",
    patch: {
      readerMode: "page", pageDirection: "rtl", pageLayout: "double", doublePage: true,
      zoomMode: "screen", pageFit: "width", splitWidePages: false,
      rotateWidePages: false, reverseDoublePage: false, guidedView: false,
      readerBg: "black",
    },
  },
];
/** 当前设置与某预设完全一致时高亮；改过任一项即都不高亮 */
const activePreset = computed<PresetId | null>(() => {
  for (const p of PRESETS) {
    if (Object.entries(p.patch).every(([k, v]) => eff.value[k as keyof AppSettings] === v)) {
      return p.id;
    }
  }
  return null;
});
function applyPreset(p: (typeof PRESETS)[number]) {
  update(p.patch);
}

function setTapZoneLayout(v: AppSettings["tapZoneLayout"]) {
  update({ tapZoneLayout: v, tapToTurn: v !== "off" });
}
function setInvertTapAxis(v: AppSettings["invertTapAxis"]) {
  update({ invertTapAxis: v, invertTapZones: v === "horizontal" || v === "both" });
}
function setZoomMode(v: AppSettings["zoomMode"]) {
  update({
    zoomMode: v,
    pageFit: v === "height" ? "height" : "width",
  });
}
function setPageLayout(v: AppSettings["pageLayout"]) {
  update({ pageLayout: v, doublePage: v === "double" });
}
function resetFilters() {
  update({
    readerBrightness: 100,
    readerContrast: 100,
    readerGrayscale: false,
    readerEyeCare: false,
    readerInvert: false,
    nightShade: 0,
    imageEnhance: "off",
    smartDark: false,
  });
}
</script>

<template>
  <div class="reader-settings">
    <!-- 每本独立设置（仅阅读器内） -->
    <div v-if="sourceId && mangaId" class="rs-book-scope">
      <span class="rs-book-scope-main">
        <span class="rs-book-scope-title">本书独立设置</span>
        <small>
          {{ hasBookOverride
            ? `模式 / 方向 / 背景 / 滤镜只对《${mangaTitle || "这本书"}》生效`
            : "开启后模式 / 方向 / 背景 / 滤镜只改这本书，不影响其他书" }}
        </small>
      </span>
      <button v-if="hasBookOverride" class="rs-book-clear" @click="toggleBookOverride">
        清除
      </button>
      <button
        class="switch"
        :class="{ on: hasBookOverride }"
        role="switch"
        :aria-checked="hasBookOverride"
        aria-label="本书独立设置"
        @click="toggleBookOverride"
      >
        <span class="switch-thumb"></span>
      </button>
    </div>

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

      <div class="rs-label">阅读预设<span class="rs-label-note">一键套用，之后可再微调</span></div>
      <div class="rs-chips" role="group" aria-label="阅读预设">
        <button v-for="p in PRESETS" :key="p.id" class="rs-chip rs-preset"
          :class="{ active: activePreset === p.id }" :title="p.desc"
          @click="applyPreset(p)">
          {{ p.name }}<small>{{ p.desc }}</small>
        </button>
      </div>

      <div class="rs-label">阅读模式</div>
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
        <button class="rs-chip" :class="{ active: eff.tapZoneLayout === 'default' }"
          @click="setTapZoneLayout('default')">默认</button>
        <button class="rs-chip" :class="{ active: eff.tapZoneLayout === 'l' }"
          @click="setTapZoneLayout('l')">L 形</button>
        <button class="rs-chip" :class="{ active: eff.tapZoneLayout === 'kindle' }"
          @click="setTapZoneLayout('kindle')">Kindle</button>
        <button class="rs-chip" :class="{ active: eff.tapZoneLayout === 'sides' }"
          @click="setTapZoneLayout('sides')">两侧</button>
        <button class="rs-chip" :class="{ active: eff.tapZoneLayout === 'leftright' }"
          @click="setTapZoneLayout('leftright')">左右</button>
        <button class="rs-chip" :class="{ active: eff.tapZoneLayout === 'off' }"
          @click="setTapZoneLayout('off')">关闭</button>
      </div>

      <div class="rs-label">反转点按区域</div>
      <div class="rs-chips" role="group" aria-label="反转点按区域">
        <button class="rs-chip" :class="{ active: eff.invertTapAxis === 'none' }"
          @click="setInvertTapAxis('none')">无</button>
        <button class="rs-chip" :class="{ active: eff.invertTapAxis === 'horizontal' }"
          @click="setInvertTapAxis('horizontal')">左右</button>
        <button class="rs-chip" :class="{ active: eff.invertTapAxis === 'vertical' }"
          @click="setInvertTapAxis('vertical')">上下</button>
        <button class="rs-chip" :class="{ active: eff.invertTapAxis === 'both' }"
          @click="setInvertTapAxis('both')">全部</button>
      </div>

      <div class="rs-label">缩放模式<span class="rs-label-note">单页式</span></div>
      <div class="rs-chips" role="group" aria-label="缩放模式">
        <button class="rs-chip" :class="{ active: eff.zoomMode === 'screen' }"
          @click="setZoomMode('screen')">适应屏幕</button>
        <button class="rs-chip" :class="{ active: eff.zoomMode === 'width' }"
          @click="setZoomMode('width')">适应宽度</button>
        <button class="rs-chip" :class="{ active: eff.zoomMode === 'height' }"
          @click="setZoomMode('height')">适应高度</button>
        <button class="rs-chip" :class="{ active: eff.zoomMode === 'original' }"
          @click="setZoomMode('original')">原始大小</button>
      </div>

      <div class="rs-label">页面布局</div>
      <div class="rs-chips" role="group" aria-label="页面布局">
        <button class="rs-chip" :class="{ active: eff.pageLayout === 'single' }"
          @click="setPageLayout('single')">单页</button>
        <button class="rs-chip" :class="{ active: eff.pageLayout === 'double' }"
          @click="setPageLayout('double')">双页</button>
        <button class="rs-chip" :class="{ active: eff.pageLayout === 'auto' }"
          @click="setPageLayout('auto')">自动（基于方向）</button>
      </div>

      <div class="rs-checks">
        <button class="rs-check" role="checkbox" :aria-checked="eff.trimBorders"
          @click="update({ trimBorders: !eff.trimBorders })">
          <span class="rs-box" :class="{ on: eff.trimBorders }">
            <Icon v-if="eff.trimBorders" name="check" :size="14" />
          </span>裁剪边缘
        </button>
        <button class="rs-check" role="checkbox" :aria-checked="eff.splitWidePages"
          @click="update({ splitWidePages: !eff.splitWidePages })">
          <span class="rs-box" :class="{ on: eff.splitWidePages }">
            <Icon v-if="eff.splitWidePages" name="check" :size="14" />
          </span>拆分双页<span class="rs-label-note">宽图拆左右两半</span>
        </button>
        <button class="rs-check" role="checkbox" :aria-checked="eff.rotateWidePages"
          @click="update({ rotateWidePages: !eff.rotateWidePages })">
          <span class="rs-box" :class="{ on: eff.rotateWidePages }">
            <Icon v-if="eff.rotateWidePages" name="check" :size="14" />
          </span>旋转横向图片
        </button>
        <button class="rs-check" role="checkbox" :aria-checked="eff.pageTurnAnimation"
          @click="update({ pageTurnAnimation: !eff.pageTurnAnimation })">
          <span class="rs-box" :class="{ on: eff.pageTurnAnimation }">
            <Icon v-if="eff.pageTurnAnimation" name="check" :size="14" />
          </span>翻页动画
        </button>
        <button class="rs-check" role="checkbox" :aria-checked="eff.reverseDoublePage"
          @click="update({ reverseDoublePage: !eff.reverseDoublePage })">
          <span class="rs-box" :class="{ on: eff.reverseDoublePage }">
            <Icon v-if="eff.reverseDoublePage" name="check" :size="14" />
          </span>反向双页<span class="rs-label-note">双页/拆分时</span>
        </button>
        <button class="rs-check" role="checkbox" :aria-checked="eff.disableZoom"
          @click="update({ disableZoom: !eff.disableZoom })">
          <span class="rs-box" :class="{ on: eff.disableZoom }">
            <Icon v-if="eff.disableZoom" name="check" :size="14" />
          </span>禁用缩放
        </button>
        <button class="rs-check" role="checkbox" :aria-checked="eff.doubleTapZoom"
          @click="update({ doubleTapZoom: !eff.doubleTapZoom })">
          <span class="rs-box" :class="{ on: eff.doubleTapZoom }">
            <Icon v-if="eff.doubleTapZoom" name="check" :size="14" />
          </span>双击放大<span v-if="eff.disableZoom" class="rs-label-note">已被禁用缩放关闭</span>
        </button>
        <button class="rs-check" role="checkbox" :aria-checked="eff.guidedView"
          @click="update({ guidedView: !eff.guidedView, readerMode: 'page' })">
          <span class="rs-box" :class="{ on: eff.guidedView }">
            <Icon v-if="eff.guidedView" name="check" :size="14" />
          </span>分镜阅读<span class="rs-label-note">逐格放大，检测不到回退整页</span>
        </button>
        <button class="rs-check" role="checkbox" :aria-checked="eff.bubbleZoom"
          @click="update({ bubbleZoom: !eff.bubbleZoom })">
          <span class="rs-box" :class="{ on: eff.bubbleZoom }">
            <Icon v-if="eff.bubbleZoom" name="check" :size="14" />
          </span>气泡放大<span class="rs-label-note">点对话气泡放大看字</span>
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
            :class="{ active: eff.pageGap === g }"
            @click="update({ pageGap: g })">{{ g === 0 ? "无" : `${g}px` }}</button>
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
            :class="{ active: eff.readerImageWidth === w }"
            @click="update({ readerImageWidth: w })">{{ w }}%</button>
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
            :class="{ active: eff.preloadPages === n }"
            @click="update({ preloadPages: n })">{{ n === 0 ? "关" : `${n}页` }}</button>
        </div>
      </div>

      <div class="set-row set-row-stack">
        <span class="set-icon"><Icon name="image" :size="20" /></span>
        <span class="set-main">
          <span class="set-title">阅读器背景</span>
          <small>图片周围的底色</small>
        </span>
        <div class="segmented">
          <button :class="{ active: eff.readerBg === 'black' }"
            @click="update({ readerBg: 'black' })">黑色</button>
          <button :class="{ active: eff.readerBg === 'gray' }"
            @click="update({ readerBg: 'gray' })">灰色</button>
          <button :class="{ active: eff.readerBg === 'white' }"
            @click="update({ readerBg: 'white' })">白色</button>
        </div>
      </div>

      <div class="set-row">
        <span class="set-icon"><Icon name="info" :size="20" /></span>
        <span class="set-main"><span class="set-title">显示页码</span><small>阅读器右下角显示当前页 / 总页数</small></span>
        <button class="switch" :class="{ on: eff.showPageNumber }" role="switch" :aria-checked="eff.showPageNumber" aria-label="显示页码" @click="update({ showPageNumber: !eff.showPageNumber })"><span class="switch-thumb"></span></button>
      </div>
      <div class="set-row">
        <span class="set-icon"><Icon name="layers" :size="20" /></span>
        <span class="set-main"><span class="set-title">阅读进度条</span><small>底栏显示可拖动的进度滑杆</small></span>
        <button class="switch" :class="{ on: eff.showProgressBar }" role="switch" :aria-checked="eff.showProgressBar" aria-label="阅读进度条" @click="update({ showProgressBar: !eff.showProgressBar })"><span class="switch-thumb"></span></button>
      </div>
      <div class="set-row">
        <span class="set-icon"><Icon name="grid" :size="20" /></span>
        <span class="set-main"><span class="set-title">全屏沉浸</span><small>默认隐藏工具栏，点中间唤出，几秒后自动隐藏</small></span>
        <button class="switch" :class="{ on: eff.immersiveMode }" role="switch" :aria-checked="eff.immersiveMode" aria-label="全屏沉浸" @click="update({ immersiveMode: !eff.immersiveMode })"><span class="switch-thumb"></span></button>
      </div>
      <div class="set-row">
        <span class="set-icon"><Icon name="sun" :size="20" /></span>
        <span class="set-main">
          <span class="set-title">保持屏幕常亮</span>
          <small>阅读时不自动息屏（系统不支持时自动失效）</small>
        </span>
        <button class="switch" :class="{ on: eff.keepScreenOn }" role="switch"
          :aria-checked="eff.keepScreenOn" aria-label="保持屏幕常亮"
          @click="update({ keepScreenOn: !eff.keepScreenOn })">
          <span class="switch-thumb"></span>
        </button>
      </div>
      <div class="set-row">
        <span class="set-icon"><Icon name="chevronUp" :size="20" /></span>
        <span class="set-main">
          <span class="set-title">音量键翻页</span>
          <small>音量 + / − 上下翻页（部分安卓机型会被系统拦截）</small>
        </span>
        <button class="switch" :class="{ on: eff.volumeKeyTurn }" role="switch"
          :aria-checked="eff.volumeKeyTurn" aria-label="音量键翻页"
          @click="update({ volumeKeyTurn: !eff.volumeKeyTurn })">
          <span class="switch-thumb"></span>
        </button>
      </div>
      <div class="set-row">
        <span class="set-icon"><Icon name="download" :size="20" /></span>
        <span class="set-main"><span class="set-title">长按保存图片</span><small>长按当前页可保存图片或复制链接</small></span>
        <button class="switch" :class="{ on: eff.longPressSave }" role="switch" :aria-checked="eff.longPressSave" aria-label="长按保存图片" @click="update({ longPressSave: !eff.longPressSave })"><span class="switch-thumb"></span></button>
      </div>

      <div v-if="grouped" class="set-pref-group-title">自动滚动与章节</div>
      <div class="set-row">
        <span class="set-icon"><Icon name="play" :size="20" /></span>
        <span class="set-main"><span class="set-title">自动滚动</span><small>条漫模式自动慢滚，触摸时暂停</small></span>
        <button class="switch" :class="{ on: eff.autoScroll }" role="switch" :aria-checked="eff.autoScroll" aria-label="自动滚动" @click="update({ autoScroll: !eff.autoScroll })"><span class="switch-thumb"></span></button>
      </div>
      <div class="set-row set-row-stack">
        <span class="set-icon"><Icon name="clock" :size="20" /></span>
        <span class="set-main"><span class="set-title">自动滚动速度</span><small>每秒滚动的像素数</small></span>
        <div class="segmented">
          <button v-for="v in SPEED_OPTIONS" :key="v" :class="{ active: eff.autoScrollSpeed === v }" @click="update({ autoScrollSpeed: v })">{{ v }}</button>
        </div>
      </div>
      <div class="set-row">
        <span class="set-icon"><Icon name="next" :size="20" /></span>
        <span class="set-main"><span class="set-title">读完自动下一话</span><small>翻过最后一页或滚到底部时进入下一话</small></span>
        <button class="switch" :class="{ on: eff.autoNextChapter }" role="switch" :aria-checked="eff.autoNextChapter" aria-label="读完自动下一话" @click="update({ autoNextChapter: !eff.autoNextChapter })"><span class="switch-thumb"></span></button>
      </div>
      <div class="set-row">
        <span class="set-icon"><Icon name="layers" :size="20" /></span>
        <span class="set-main">
          <span class="set-title">跨话瀑布流</span>
          <small>{{ eff.autoNextChapter
            ? "条漫滚近话尾时预加载下一话，无缝接在下方继续滚"
            : "需先开启「读完自动下一话」" }}</small>
        </span>
        <button class="switch" :class="{ on: eff.crossChapterScroll }" role="switch" :aria-checked="eff.crossChapterScroll" aria-label="跨话瀑布流" @click="update({ crossChapterScroll: !eff.crossChapterScroll })"><span class="switch-thumb"></span></button>
      </div>
      <div class="set-row">
        <span class="set-icon"><Icon name="check" :size="20" /></span>
        <span class="set-main"><span class="set-title">跳过已读章节</span><small>自动下一话时跳过已经读完的章节</small></span>
        <button class="switch" :class="{ on: eff.skipReadChapters }" role="switch" :aria-checked="eff.skipReadChapters" aria-label="跳过已读章节" @click="update({ skipReadChapters: !eff.skipReadChapters })"><span class="switch-thumb"></span></button>
      </div>
    </template>

    <!-- ============ 滤镜 ============ -->
    <template v-if="showSection('filter')">
      <div v-if="grouped" class="set-pref-group-title">滤镜</div>

      <div class="rs-slider-row">
        <span class="rs-slider-label">亮度</span>
        <input class="rs-slider" type="range" min="50" max="130" step="1"
          :value="eff.readerBrightness" aria-label="亮度"
          @input="update({ readerBrightness: Number(($event.target as HTMLInputElement).value) })" />
        <span class="rs-slider-value">{{ eff.readerBrightness }}%</span>
      </div>
      <div class="rs-slider-row">
        <span class="rs-slider-label">对比度</span>
        <input class="rs-slider" type="range" min="50" max="150" step="1"
          :value="eff.readerContrast" aria-label="对比度"
          @input="update({ readerContrast: Number(($event.target as HTMLInputElement).value) })" />
        <span class="rs-slider-value">{{ eff.readerContrast }}%</span>
      </div>

      <div class="rs-slider-row">
        <span class="rs-slider-label wide">夜间遮罩</span>
        <input class="rs-slider" type="range" min="0" max="80" step="5"
          :value="eff.nightShade" aria-label="夜间遮罩调光"
          @input="update({ nightShade: Number(($event.target as HTMLInputElement).value) })" />
        <span class="rs-slider-value">{{ eff.nightShade === 0 ? "关" : `${eff.nightShade}%` }}</span>
      </div>
      <div class="rs-note">在页面上盖一层黑色遮罩压暗亮度，系统亮度最低还刺眼时用；工具栏不受影响。</div>

      <div class="rs-checks">
        <button class="rs-check" role="checkbox" :aria-checked="eff.readerGrayscale"
          @click="update({ readerGrayscale: !eff.readerGrayscale })">
          <span class="rs-box" :class="{ on: eff.readerGrayscale }">
            <Icon v-if="eff.readerGrayscale" name="check" :size="14" />
          </span>灰度
        </button>
        <button class="rs-check" role="checkbox" :aria-checked="eff.readerEyeCare"
          @click="update({ readerEyeCare: !eff.readerEyeCare })">
          <span class="rs-box" :class="{ on: eff.readerEyeCare }">
            <Icon v-if="eff.readerEyeCare" name="check" :size="14" />
          </span>护眼<span class="rs-label-note">暖色</span>
        </button>
        <button class="rs-check" role="checkbox" :aria-checked="eff.readerInvert"
          @click="update({ readerInvert: !eff.readerInvert })">
          <span class="rs-box" :class="{ on: eff.readerInvert }">
            <Icon v-if="eff.readerInvert" name="check" :size="14" />
          </span>反色<span class="rs-label-note">夜间看白底漫画</span>
        </button>
        <button class="rs-check" role="checkbox" :aria-checked="eff.smartDark"
          @click="update({ smartDark: !eff.smartDark })">
          <span class="rs-box" :class="{ on: eff.smartDark }">
            <Icon v-if="eff.smartDark" name="check" :size="14" />
          </span>智能暗色<span class="rs-label-note">白底页自动反色，黑底/彩页不动</span>
        </button>
      </div>
      <div v-if="eff.smartDark" class="rs-note">逐页检测底色：白底页反色适配深色，黑底页和整页铺色的彩页保持原样；与「反色」同时开时以反色为准（全部反色，不重复反）。</div>

      <div class="rs-label">画质增强<span class="rs-label-note">非 AI 模型超分</span></div>
      <div class="rs-chips" role="group" aria-label="画质增强">
        <button class="rs-chip" :class="{ active: eff.imageEnhance === 'off' }"
          @click="update({ imageEnhance: 'off' })">关</button>
        <button class="rs-chip" :class="{ active: eff.imageEnhance === 'light' }"
          @click="update({ imageEnhance: 'light' })">轻度</button>
        <button class="rs-chip" :class="{ active: eff.imageEnhance === 'strong' }"
          @click="update({ imageEnhance: 'strong' })">强力</button>
      </div>
      <div class="rs-note">从原图高质量放大（低清页最多 2 倍）+ 保边降噪 + 反锐化，改善低清/糊页；不是 AI 模型超分，不会生成原图没有的细节。只处理当前页附近，翻页后逐页生效；与裁剪边缘同时开时优先增强。</div>

      <button class="rs-reset" @click="resetFilters">恢复默认滤镜</button>
    </template>
  </div>
</template>
