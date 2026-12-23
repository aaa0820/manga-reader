<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import Icon from "./Icon.vue";
import {
  AVATAR_PRESETS, LEVELS, achievements, avatarPreset, levelInfo,
  profile, profileOverview, setAvatarDataUrl, setAvatarPreset,
  setNickname, touchProfileCreated, unlockedCount,
} from "../profile";
import { formatDuration } from "../stats";

/** 个人页：本地账号（无需登录、只存本机）+ 等级/概览/成就，数据全真算。 */
const emit = defineEmits<{ back: []; toast: [string] }>();

onMounted(() => touchProfileCreated());

const editingName = ref(false);
const nameDraft = ref("");
function startEditName() {
  nameDraft.value = profile.nickname;
  editingName.value = true;
}
function saveName() {
  if (!setNickname(nameDraft.value)) {
    emit("toast", "昵称不能为空");
    return;
  }
  editingName.value = false;
  emit("toast", "昵称已保存（只存本机）");
}

const fileInput = ref<HTMLInputElement | null>(null);
function onAvatarFile(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = "";
  if (!file) return;
  if (!file.type.startsWith("image/")) { emit("toast", "请选择图片文件"); return; }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(url);
    const size = 256;
    const canvas = document.createElement("canvas");
    canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
    setAvatarDataUrl(canvas.toDataURL("image/jpeg", 0.85));
    emit("toast", "头像已保存（只存本机）");
  };
  img.onerror = () => { URL.revokeObjectURL(url); emit("toast", "图片读取失败"); };
  img.src = url;
}

const joinedLabel = computed(() => {
  if (!profile.createdAt) return "本地账号 · 无需登录";
  const d = new Date(profile.createdAt);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日加入 · 本地账号`;
});
</script>

<template>
  <div class="profile-page">
    <div class="set-sub-head">
      <button class="round-btn set-sub-back" aria-label="返回设置" @click="emit('back')">
        <Icon name="back" :size="19" />
      </button>
      <div class="set-sub-head-main"><h1>我的</h1></div>
    </div>

    <!-- 账号卡 -->
    <section class="profile-hero">
      <button class="profile-avatar profile-avatar-lg" aria-label="更换头像" @click="fileInput?.click()">
        <img v-if="profile.avatarDataUrl" :src="profile.avatarDataUrl" alt="" />
        <span v-else class="profile-avatar-preset" :style="{ background: `linear-gradient(135deg, ${avatarPreset.from}, ${avatarPreset.to})` }">
          <Icon :name="avatarPreset.icon" :size="34" />
        </span>
        <span class="profile-avatar-edit"><Icon name="edit" :size="12" /></span>
      </button>
      <input ref="fileInput" type="file" accept="image/*" class="set-file-input" @change="onAvatarFile" />
      <div v-if="!editingName" class="profile-name-row">
        <span class="profile-name">{{ profile.nickname }}</span>
        <button class="profile-name-edit" aria-label="改昵称" @click="startEditName">
          <Icon name="edit" :size="14" />
        </button>
      </div>
      <div v-else class="profile-name-form">
        <input v-model="nameDraft" class="set-inline-input" maxlength="16" placeholder="昵称"
          @keyup.enter="saveName" />
        <button class="btn-tonal profile-name-save" @click="saveName">保存</button>
      </div>
      <div class="profile-title-row">
        <span class="level-badge">Lv.{{ levelInfo.cur.level }}</span>
        <span class="profile-title">{{ levelInfo.cur.title }}</span>
      </div>
      <div class="level-bar"><span :style="{ width: `${Math.round(levelInfo.progress * 100)}%` }"></span></div>
      <p class="profile-level-note">
        <template v-if="levelInfo.isMax">已满级 · 累计阅读 {{ formatDuration(levelInfo.seconds) }}</template>
        <template v-else>累计阅读 {{ formatDuration(levelInfo.seconds) }} · 距 Lv.{{ levelInfo.next!.level }}「{{ levelInfo.next!.title }}」还差 {{ formatDuration(levelInfo.remainSeconds) }}</template>
      </p>
      <p class="profile-joined">{{ joinedLabel }} · 数据只存本机</p>
    </section>

    <!-- 预设头像 -->
    <div class="set-menu-group-title">预设头像</div>
    <section class="set-menu-card profile-presets">
      <button v-for="p in AVATAR_PRESETS" :key="p.id" class="profile-preset"
        :class="{ active: !profile.avatarDataUrl && profile.avatarPreset === p.id }"
        :aria-label="`头像 ${p.label}`" @click="setAvatarPreset(p.id)">
        <span class="profile-preset-dot" :style="{ background: `linear-gradient(135deg, ${p.from}, ${p.to})` }">
          <Icon :name="p.icon" :size="20" />
        </span>
        <small>{{ p.label }}</small>
      </button>
    </section>

    <!-- 阅读概览 -->
    <div class="set-menu-group-title">阅读概览</div>
    <section class="set-menu-card profile-overview">
      <div><strong>{{ formatDuration(profileOverview.seconds) }}</strong><small>累计时长</small></div>
      <div><strong>{{ profileOverview.activeDays }} 天</strong><small>阅读天数</small></div>
      <div><strong>{{ profileOverview.finished }} 本</strong><small>读完书籍</small></div>
      <div><strong>{{ profileOverview.streak }} 天</strong><small>连续阅读</small></div>
    </section>

    <!-- 成就 -->
    <div class="set-menu-group-title">成就徽章 · 已解锁 {{ unlockedCount }}/{{ achievements.length }}</div>
    <section class="set-menu-card profile-achievements">
      <div v-for="a in achievements" :key="a.id" class="profile-achievement" :class="{ locked: !a.done }">
        <span class="profile-achievement-icon" :class="[`ach-cat-${a.cat}`, `ach-tier-${a.tier}`]">
          <Icon :name="a.icon" :size="20" />
          <span v-if="a.tier === 3" class="ach-tier-star"><Icon name="star" :size="10" filled /></span>
        </span>
        <span class="profile-achievement-main">
          <strong>{{ a.name }}</strong>
          <small>{{ a.desc }}</small>
        </span>
        <span class="profile-achievement-state">{{ a.done ? "已解锁" : a.current }}</span>
      </div>
    </section>

    <!-- 等级阶梯 -->
    <div class="set-menu-group-title">等级阶梯（按累计阅读时长）</div>
    <section class="set-menu-card profile-levels">
      <div v-for="l in LEVELS" :key="l.level" class="profile-level-row"
        :class="{ current: l.level === levelInfo.cur.level, done: l.level < levelInfo.cur.level }">
        <span class="level-badge" :class="{ dim: l.level > levelInfo.cur.level }">Lv.{{ l.level }}</span>
        <span class="profile-level-title">{{ l.title }}</span>
        <span class="profile-level-hours">{{ l.hours === 0 ? "起点" : `满 ${l.hours} 小时` }}</span>
        <Icon v-if="l.level < levelInfo.cur.level" name="check" :size="15" class="profile-level-check" />
        <span v-else-if="l.level === levelInfo.cur.level" class="profile-level-now">当前</span>
      </div>
    </section>
  </div>
</template>
