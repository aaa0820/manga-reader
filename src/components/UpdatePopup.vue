<script setup lang="ts">
import { computed, ref } from "vue";
import Icon from "./Icon.vue";
import { isTauri } from "../platform";
import {
  APP_VERSION,
  cancelUpdateDownload,
  closeUpdatePopup,
  downloadAndInstallUpdate,
  installDownloadedUpdate,
  openInstallSettings,
  skipUpdatePopup,
  snoozeUpdatePopup,
  updateDownloadState,
  updatePopupState,
} from "../appUpdate";

/**
 * 检测到新版弹窗：版本号/大小/发布日期/更新说明（没有说明就显示版本信息，不编）。
 * 立即更新走现有 App 内下载安装（含进度/授权/失败重试）；
 * 稍后=当天不再弹，跳过此版本=该版本不再弹。
 */
const info = computed(() => updatePopupState.info);
const phase = computed(() => updateDownloadState.phase);

const newVersionLabel = computed(() => {
  const i = info.value;
  if (!i) return "";
  if (i.version) return `v${i.version}`;
  return i.label.startsWith("#") ? `Build ${i.label}` : `v${i.label}`;
});
const buildLabel = computed(() => {
  const i = info.value;
  if (!i || !i.label.startsWith("#")) return "";
  return `Build ${i.label}`;
});
const sizeLabel = computed(() => {
  const n = info.value?.assetSize ?? 0;
  if (!n) return "";
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`;
});
const dateLabel = computed(() => {
  const raw = info.value?.publishedAt ?? "";
  const d = raw ? new Date(raw) : null;
  if (!d || Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日发布`;
});
const notes = computed(() => (info.value?.notes ?? "").trim());

async function onPrimary() {
  try {
    if (phase.value === "needPermission") {
      // 先去授权；授权回来按钮变「已授权，继续安装」走下面分支
      if (updateDownloadState.apkPath && permissionVisited.value) {
        await installDownloadedUpdate();
      } else {
        permissionVisited.value = true;
        await openInstallSettings();
      }
      return;
    }
    await downloadAndInstallUpdate();
  } catch {
    /* 失败状态已写进 updateDownloadState，弹窗内明说可重试 */
  }
}
const permissionVisited = ref(false);

const primaryLabel = computed(() => {
  switch (phase.value) {
    case "downloading": return `下载中 ${updateDownloadState.percent}%`;
    case "needPermission": return permissionVisited.value ? "已授权，继续安装" : "去授权安装";
    case "installerOpened": return "关闭";
    case "failed": return "重试下载";
    default: return "立即更新";
  }
});

function onPrimaryClick() {
  if (phase.value === "installerOpened") {
    closeUpdatePopup();
    return;
  }
  void onPrimary();
}
</script>

<template>
  <div v-if="info" class="update-mask" @click.self="phase !== 'downloading' && snoozeUpdatePopup()">
    <div class="update-card" role="alertdialog" aria-modal="true" aria-label="发现新版本">
      <div class="update-hero">
        <span class="update-hero-icon"><Icon name="download" :size="26" /></span>
        <div class="update-hero-main">
          <h2>发现新版本 {{ newVersionLabel }}</h2>
          <p>
            当前 v{{ APP_VERSION }}
            <template v-if="buildLabel"> · {{ buildLabel }}</template>
            <template v-if="sizeLabel"> · {{ sizeLabel }}</template>
          </p>
          <p v-if="dateLabel" class="update-date">{{ dateLabel }}</p>
        </div>
      </div>

      <div class="update-notes">
        <template v-if="notes">{{ notes }}</template>
        <template v-else>
          这是 Yomari 的最新构建，覆盖安装即可，书架、源和设置都会保留。
        </template>
      </div>

      <div v-if="phase === 'downloading'" class="update-progress">
        <div class="update-progress-bar">
          <div class="update-progress-fill" :style="{ width: `${updateDownloadState.percent}%` }"></div>
        </div>
        <span>下载中 {{ updateDownloadState.percent }}%，下完自动调起安装</span>
      </div>
      <p v-else-if="phase === 'needPermission'" class="update-hint">
        更新包已下好。允许 Yomari 安装未知应用后，回来点「已授权，继续安装」，不用重下。
      </p>
      <p v-else-if="phase === 'installerOpened'" class="update-hint">
        已调起系统安装器，按提示覆盖安装，数据保留。
      </p>
      <p v-else-if="phase === 'failed'" class="update-hint update-error">
        下载失败：{{ updateDownloadState.error || "网络异常" }}。可重试，或到「我的 → 关于」复制直链下载。
      </p>
      <p v-else-if="!isTauri" class="update-hint">
        当前环境不能直接安装，请在安卓 App 里更新，或到「我的 → 关于」复制直链下载。
      </p>

      <button
        class="update-primary"
        :disabled="phase === 'downloading' || (!isTauri && phase === 'idle')"
        @click="onPrimaryClick"
      >
        {{ primaryLabel }}
      </button>
      <div class="update-secondary">
        <button v-if="phase === 'downloading'" @click="cancelUpdateDownload">取消下载</button>
        <template v-else>
          <button @click="snoozeUpdatePopup">稍后</button>
          <span class="update-secondary-sep"></span>
          <button @click="skipUpdatePopup">跳过此版本</button>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.update-mask {
  position: fixed;
  inset: 0;
  z-index: 110;
  background: rgba(10, 14, 24, 0.45);
  display: grid;
  place-items: center;
  padding: 20px 16px calc(20px + var(--safe-bottom));
}
.update-card {
  width: 100%;
  max-width: 400px;
  background: var(--surface);
  color: var(--text);
  border: 1px solid var(--outline);
  border-radius: 24px;
  box-shadow: var(--shadow-lg);
  padding: 20px 18px 14px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.update-hero {
  display: flex;
  align-items: center;
  gap: 14px;
}
.update-hero-icon {
  flex: none;
  width: 54px;
  height: 54px;
  border-radius: 17px;
  display: grid;
  place-items: center;
  color: #fff;
  background: linear-gradient(135deg, #2f7bff 0%, #7b5cff 55%, #ff5ea8 100%);
  box-shadow: var(--shadow-md);
}
.update-hero-main { min-width: 0; }
.update-hero-main h2 {
  margin: 0;
  font-size: 19px;
  font-weight: 750;
}
.update-hero-main p {
  margin: 3px 0 0;
  font-size: 13px;
  color: var(--muted);
}
.update-hero-main .update-date { font-size: 12px; }
.update-notes {
  background: var(--surface-2);
  border-radius: 16px;
  padding: 12px 14px;
  font-size: 13.5px;
  line-height: 1.65;
  color: var(--text-2);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 180px;
  overflow-y: auto;
}
.update-progress {
  display: flex;
  flex-direction: column;
  gap: 7px;
  font-size: 12.5px;
  color: var(--muted);
}
.update-progress-bar {
  height: 7px;
  border-radius: 99px;
  background: var(--surface-3);
  overflow: hidden;
}
.update-progress-fill {
  height: 100%;
  border-radius: 99px;
  background: var(--primary);
  transition: width 0.2s ease;
}
.update-hint {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-2);
}
.update-error { color: var(--error); }
.update-primary {
  height: 50px;
  border-radius: 15px;
  background: var(--primary);
  color: var(--on-primary);
  font-size: 15.5px;
  font-weight: 700;
  box-shadow: var(--primary-shadow);
  transition: transform 0.14s var(--ease), opacity 0.16s ease;
}
.update-primary:active:not(:disabled) { transform: scale(var(--press-scale)); }
.update-primary:disabled { opacity: 0.45; box-shadow: none; }
.update-secondary {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
.update-secondary button {
  padding: 8px 14px;
  font-size: 13.5px;
  color: var(--muted);
  border-radius: 10px;
}
.update-secondary button:active { color: var(--text); }
.update-secondary-sep {
  width: 1px;
  height: 14px;
  background: var(--divider);
}
</style>
