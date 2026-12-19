<script setup lang="ts">
import { computed, ref } from "vue";
import { t } from "../i18n";
import CachedImage from "../components/CachedImage.vue";
import EmptyState from "../components/EmptyState.vue";
import Icon from "../components/Icon.vue";
import {
  clearReadingStats,
  formatDuration,
  statsLast7Days,
  statsLongestStreak,
  statsRanking,
  statsStreak,
  statsToday,
  statsTotal,
  statsWeekBars,
} from "../stats";

/**
 * 阅读统计页：时长/页数/话数/连续天数/排行。
 * 入口在设置「书架与历史」组；数据只存本机（备份会带上）。
 * 统计从功能上线后开始累计，之前的阅读没有记录。
 */
const emit = defineEmits<{
  back: [];
  open: [sourceId: string, mangaId: string];
  goShelf: [];
}>();

const hasData = computed(() => statsTotal.value.seconds > 0 || statsTotal.value.pages > 0);
const maxBarSeconds = computed(() =>
  Math.max(60, ...statsWeekBars.value.map((d) => d.seconds)),
);
function barHeight(seconds: number): string {
  if (!seconds) return "3px";
  return `${Math.max(8, Math.round((seconds / maxBarSeconds.value) * 100))}%`;
}

const clearArmed = ref(false);
let clearTimer: ReturnType<typeof setTimeout> | undefined;
function askClear() {
  if (!clearArmed.value) {
    clearArmed.value = true;
    clearTimeout(clearTimer);
    clearTimer = setTimeout(() => (clearArmed.value = false), 3000);
    return;
  }
  clearTimeout(clearTimer);
  clearArmed.value = false;
  clearReadingStats();
}
</script>

<template>
  <div class="page stats-page">
    <div class="page-head-lg page-head-back">
      <button class="round-btn" aria-label="返回设置" @click="emit('back')">
        <Icon name="back" :size="22" />
      </button>
      <div class="stats-head-main">
        <h1>{{ t("page.stats") }}</h1>
        <p>只记录这台设备上的阅读，统计从现在开始累计</p>
      </div>
    </div>

    <EmptyState
      v-if="!hasData"
      icon="chart"
      title="还没有阅读记录"
      desc="打开任意一话开始读，时长、页数和读完的话数会出现在这里"
      action-label="去书架看看"
      @action="emit('goShelf')"
    />

    <template v-else>
      <!-- 今日 / 近 7 天 / 累计 -->
      <section class="stats-cards">
        <div class="stats-card">
          <span class="stats-card-label">今日</span>
          <strong>{{ formatDuration(statsToday.seconds) }}</strong>
          <small>{{ statsToday.pages }} 页 · 读完 {{ statsToday.chapters }} 话</small>
        </div>
        <div class="stats-card">
          <span class="stats-card-label">近 7 天</span>
          <strong>{{ formatDuration(statsLast7Days.seconds) }}</strong>
          <small>{{ statsLast7Days.pages }} 页 · 读完 {{ statsLast7Days.chapters }} 话</small>
        </div>
        <div class="stats-card">
          <span class="stats-card-label">累计</span>
          <strong>{{ formatDuration(statsTotal.seconds) }}</strong>
          <small>{{ statsTotal.pages }} 页 · 读完 {{ statsTotal.chapters }} 话</small>
        </div>
        <div class="stats-card">
          <span class="stats-card-label">连续阅读</span>
          <strong>{{ statsStreak }} 天</strong>
          <small>最长 {{ statsLongestStreak }} 天 · 共读 {{ statsTotal.activeDays }} 天 · {{ statsTotal.books }} 本</small>
        </div>
      </section>

      <!-- 近 7 天柱状 -->
      <div class="set-group-title">近 7 天时长</div>
      <section class="set-card stats-chart-card">
        <div class="stats-chart">
          <div v-for="d in statsWeekBars" :key="d.key" class="stats-bar-col">
            <span class="stats-bar-value">{{ d.seconds ? formatDuration(d.seconds) : "" }}</span>
            <div class="stats-bar-track">
              <div
                class="stats-bar"
                :class="{ today: d.isToday, empty: !d.seconds }"
                :style="{ height: barHeight(d.seconds) }"
              ></div>
            </div>
            <span class="stats-bar-label" :class="{ today: d.isToday }">
              {{ d.isToday ? "今天" : d.label }}
            </span>
          </div>
        </div>
      </section>

      <!-- 排行 -->
      <template v-if="statsRanking.length">
        <div class="set-group-title">读得最多（按时长）</div>
        <section class="set-card stats-rank-card">
          <button
            v-for="(b, i) in statsRanking"
            :key="`${b.sourceId}:${b.mangaId}`"
            class="stats-rank-row"
            @click="emit('open', b.sourceId, b.mangaId)"
          >
            <span class="stats-rank-no" :class="{ top: i < 3 }">{{ i + 1 }}</span>
            <span class="stats-rank-cover">
              <span class="cover-placeholder"><Icon name="book" :size="18" /></span>
              <CachedImage v-if="b.coverUrl" :src="b.coverUrl" :alt="b.title" />
            </span>
            <span class="stats-rank-main">
              <span class="stats-rank-title">{{ b.title }}</span>
              <small>
                {{ b.pages }} 页 · 读完 {{ b.finishedChapters.length }} 话
              </small>
            </span>
            <span class="stats-rank-time">{{ formatDuration(b.seconds) }}</span>
            <Icon name="chevronRight" :size="16" class="set-menu-chev" />
          </button>
        </section>
      </template>

      <p class="set-note set-note-standalone">
        时长只算阅读器在前台打开的时间，切后台不计；页数按实际看过的页算，
        读到最后一页算读完一话。统计随备份一起导出/同步。
      </p>
      <button class="btn-tonal danger stats-clear-btn" @click="askClear">
        <Icon name="trash" :size="16" />
        {{ clearArmed ? "确认清空全部统计？" : "清空阅读统计" }}
      </button>
    </template>
  </div>
</template>
