<script setup lang="ts">
import { ref } from "vue";
import Icon from "./Icon.vue";
import { acceptWelcome, closeWelcomeReview, welcomeState } from "../firstLaunch";
import { STATEMENT_SECTIONS } from "../statement";
import yomariIcon from "../assets/yomari-icon.png";

/**
 * 首次打开介绍与声明（全屏）；关于里重看时同一页，按钮变「关闭」。
 * 文案口径：软件不内置内容、不提供源，内容来自用户自行添加的第三方源。
 */
const agreed = ref(false);

const FEATURES = [
  { icon: "bookOpen", title: "漫画 + 小说双体系", desc: "两套书架、历史与阅读器，各读各的互不打扰" },
  { icon: "layers", title: "源插件自己加", desc: "兼容 Venera JS 源与 Legado 书源，装什么源你说了算" },
  { icon: "headphones", title: "朗读与沉浸阅读", desc: "小说卷页翻页、系统/在线朗读、专注页跟读" },
  { icon: "chart", title: "统计与等级", desc: "阅读时长、趋势排行，看得越久等级越高" },
];

const STATEMENTS = STATEMENT_SECTIONS.map((s) => s.body);

function onPrimary() {
  if (welcomeState.review) closeWelcomeReview();
  else if (agreed.value) acceptWelcome();
}
</script>

<template>
  <div class="welcome" role="dialog" aria-modal="true" aria-label="介绍与声明">
    <div class="welcome-scroll">
      <header class="welcome-hero">
        <img class="welcome-logo" :src="yomariIcon" alt="" aria-hidden="true" />
        <h1>Yomari</h1>
        <p>开源漫画 + 小说阅读器</p>
      </header>

      <section class="welcome-card" aria-label="功能亮点">
        <div v-for="f in FEATURES" :key="f.title" class="welcome-feature">
          <span class="welcome-feature-icon"><Icon :name="f.icon" :size="22" /></span>
          <span class="welcome-feature-main">
            <strong>{{ f.title }}</strong>
            <small>{{ f.desc }}</small>
          </span>
        </div>
      </section>

      <section class="welcome-card welcome-statement" aria-label="声明">
        <h2><Icon name="shield" :size="18" /> 使用声明</h2>
        <p v-for="(s, i) in STATEMENTS" :key="i">{{ s }}</p>
      </section>
    </div>

    <footer class="welcome-footer">
      <label v-if="!welcomeState.review" class="welcome-agree">
        <input v-model="agreed" type="checkbox" />
        <span class="welcome-check" :class="{ on: agreed }">
          <Icon v-if="agreed" name="check" :size="14" />
        </span>
        <span>我已阅读并同意以上声明</span>
      </label>
      <button
        class="welcome-primary"
        :disabled="!welcomeState.review && !agreed"
        @click="onPrimary"
      >
        {{ welcomeState.review ? "关闭" : "开始使用" }}
      </button>
    </footer>
  </div>
</template>

<style scoped>
.welcome {
  position: fixed;
  inset: 0;
  z-index: 120;
  display: flex;
  flex-direction: column;
  background: var(--bg);
  color: var(--text);
}
.welcome-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  width: 100%;
  max-width: 560px;
  margin: 0 auto;
  padding: calc(28px + var(--safe-top)) 16px 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.welcome-hero {
  text-align: center;
  padding: 6px 0 2px;
}
.welcome-logo {
  width: 76px;
  height: 76px;
  margin: 0 auto 12px;
  border-radius: 22px;
  display: block;
  object-fit: cover;
  box-shadow: var(--shadow-md);
}
.welcome-hero h1 {
  margin: 0;
  font-size: 30px;
  font-weight: 800;
  letter-spacing: 2px;
}
.welcome-hero p {
  margin: 4px 0 0;
  font-size: 14px;
  color: var(--muted);
}
.welcome-card {
  background: var(--surface);
  border: 1px solid var(--outline);
  border-radius: 20px;
  box-shadow: var(--shadow-sm);
  padding: 6px 16px;
}
.welcome-feature {
  display: flex;
  align-items: center;
  gap: 14px;
  min-height: 58px;
  padding: 8px 0;
}
.welcome-feature + .welcome-feature {
  border-top: 1px solid var(--divider);
}
.welcome-feature-icon {
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: 13px;
  display: grid;
  place-items: center;
  color: var(--primary);
  background: var(--primary-container);
}
.welcome-feature-main {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.welcome-feature-main strong {
  font-size: 15.5px;
  font-weight: 650;
}
.welcome-feature-main small {
  font-size: 12.5px;
  color: var(--muted);
  line-height: 1.4;
}
.welcome-statement {
  padding: 14px 16px 10px;
}
.welcome-statement h2 {
  margin: 0 0 8px;
  font-size: 15.5px;
  font-weight: 700;
  display: flex;
  align-items: center;
  gap: 7px;
}
.welcome-statement p {
  margin: 0 0 8px;
  font-size: 13px;
  line-height: 1.65;
  color: var(--text-2);
}
.welcome-footer {
  flex: none;
  width: 100%;
  max-width: 560px;
  margin: 0 auto;
  padding: 10px 16px calc(16px + var(--safe-bottom));
  display: flex;
  flex-direction: column;
  gap: 12px;
  background: var(--bg);
}
.welcome-agree {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 13.5px;
  color: var(--text-2);
  cursor: pointer;
  padding: 2px 2px;
}
.welcome-agree input {
  position: absolute;
  opacity: 0;
  width: 0;
  height: 0;
}
.welcome-check {
  flex: none;
  width: 21px;
  height: 21px;
  border-radius: 7px;
  border: 1.5px solid var(--outline);
  background: var(--surface);
  display: grid;
  place-items: center;
  color: #fff;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.welcome-check.on {
  background: var(--primary);
  border-color: var(--primary);
}
.welcome-agree input:focus-visible + .welcome-check {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
.welcome-primary {
  height: 52px;
  border-radius: 16px;
  background: var(--primary);
  color: var(--on-primary);
  font-size: 16px;
  font-weight: 700;
  box-shadow: var(--primary-shadow);
  transition: transform 0.14s var(--ease), opacity 0.16s ease;
}
.welcome-primary:active:not(:disabled) {
  transform: scale(var(--press-scale));
}
.welcome-primary:disabled {
  opacity: 0.38;
  box-shadow: none;
}
</style>
