<script setup lang="ts">
import { onMounted, ref } from "vue";
import Icon from "./Icon.vue";
import { unlock, verifyLockPassword } from "../appLock";
import { t } from "../i18n";

/** 隐私锁屏：盖住全部内容，输对密码才解锁；连错 5 次起递增等待。 */
const password = ref("");
const error = ref("");
const busy = ref(false);
const input = ref<HTMLInputElement | null>(null);
let fails = 0;
let waitUntil = 0;

onMounted(() => input.value?.focus());

async function submit() {
  if (busy.value || !password.value) return;
  const wait = Math.ceil((waitUntil - Date.now()) / 1000);
  if (wait > 0) {
    error.value = t("lock.wait", { s: wait });
    return;
  }
  busy.value = true;
  try {
    if (await verifyLockPassword(password.value)) {
      fails = 0;
      password.value = "";
      error.value = "";
      unlock();
    } else {
      fails++;
      password.value = "";
      if (fails >= 5) waitUntil = Date.now() + Math.min(300, 2 ** (fails - 5) * 10) * 1000;
      error.value = t("lock.wrong");
      input.value?.focus();
    }
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="lock-screen" role="dialog" aria-modal="true" :aria-label="t('lock.title')">
    <div class="lock-card">
      <span class="lock-icon"><Icon name="shield" :size="34" /></span>
      <h1>{{ t("lock.title") }}</h1>
      <p>{{ t("lock.enter") }}</p>
      <input
        ref="input"
        v-model="password"
        class="lock-input"
        type="password"
        autocomplete="current-password"
        enterkeyhint="go"
        @keydown.enter="submit"
      />
      <p v-if="error" class="lock-error">{{ error }}</p>
      <button class="btn-primary lock-btn" :disabled="busy || !password" @click="submit">
        {{ t("lock.unlock") }}
      </button>
      <p class="lock-forgot">{{ t("lock.forgot") }}</p>
    </div>
  </div>
</template>
