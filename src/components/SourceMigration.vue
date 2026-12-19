<script setup lang="ts">
import { computed, ref } from "vue";
import Icon from "./Icon.vue";
import CachedImage from "./CachedImage.vue";
import { listSources } from "../sources";
import { store } from "../store";
import {
  executeMigration,
  migrationFromOptions,
  previewMigration,
  type MigrationMatch,
  type MigrationOutcome,
} from "../migrateSource";

/**
 * 源迁移（源管理页底部）：书架整库从旧源迁到新源。
 * 选旧源（已删除/停用的也能选）→ 选目标源 → 预览逐本匹配
 * （相似度 >= 70 默认勾选，可改勾选/换次选）→ 确认批量迁移，
 * 分类与阅读进度保留。已下载章节不随迁。
 */
const fromId = ref("");
const toId = ref("");
const phase = ref<"pick" | "previewing" | "preview" | "executing" | "done">("pick");
const progressText = ref("");
const matches = ref<MigrationMatch[]>([]);
const outcomes = ref<MigrationOutcome[]>([]);
const error = ref("");

const fromOptions = computed(() => {
  void store.shelf; // 书架变化（迁移完成）后刷新计数
  return migrationFromOptions();
});
const toOptions = computed(() =>
  listSources().filter((s) => s.id !== fromId.value),
);
const fromCount = computed(
  () => fromOptions.value.find((o) => o.sourceId === fromId.value)?.count ?? 0,
);
const selectedCount = computed(
  () => matches.value.filter((m) => m.selected && m.candidate).length,
);
const matchedCount = computed(() => matches.value.filter((m) => m.candidate).length);
const successCount = computed(() => outcomes.value.filter((o) => o.ok).length);

function reset() {
  phase.value = "pick";
  matches.value = [];
  outcomes.value = [];
  error.value = "";
  progressText.value = "";
}
function pickFrom(id: string) {
  fromId.value = id;
  if (toId.value === id) toId.value = "";
  reset();
}
function pickTo(id: string) {
  toId.value = id;
  reset();
}

async function preview() {
  if (!fromId.value || !toId.value) return;
  phase.value = "previewing";
  error.value = "";
  outcomes.value = [];
  progressText.value = `正在目标源里逐本找同名书…0/${fromCount.value}`;
  try {
    matches.value = await previewMigration(fromId.value, toId.value, (done, total) => {
      progressText.value = `正在目标源里逐本找同名书…${done}/${total}`;
    });
    phase.value = "preview";
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    phase.value = "pick";
  }
}

/** 换成次选匹配（最佳不对时轮换候选） */
function cycleCandidate(m: MigrationMatch) {
  if (!m.candidate || !m.alternatives.length) return;
  const [next, ...rest] = m.alternatives;
  m.alternatives = [...rest, m.candidate];
  m.candidate = next;
  m.selected = true;
}

async function execute() {
  if (!selectedCount.value) return;
  phase.value = "executing";
  error.value = "";
  progressText.value = `正在迁移…0/${selectedCount.value}`;
  try {
    outcomes.value = await executeMigration(matches.value, (done, total) => {
      progressText.value = `正在迁移…${done}/${total}`;
    });
    phase.value = "done";
    // 迁走的书已不在旧源，预览列表作废；保留结果展示
    matches.value = [];
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    phase.value = "preview";
  }
}

function scoreLabel(score: number): string {
  if (score >= 95) return "同名";
  if (score >= 70) return "很像";
  return `相似 ${score}%`;
}
</script>

<template>
  <section class="migration-card">
    <div class="migration-head">
      <span class="migration-icon"><Icon name="swap" :size="19" /></span>
      <span class="migration-head-main">
        <span class="migration-title">源迁移</span>
        <small>书架整库从旧源迁到新源，分类和阅读进度保留；旧源已删除也能迁</small>
      </span>
    </div>

    <template v-if="!fromOptions.length">
      <p class="migration-note">书架还是空的，收藏几部漫画后可以整库换源。</p>
    </template>
    <template v-else>
      <div class="migration-label">从哪个源迁出</div>
      <div class="chip-row chip-row-scroll">
        <button
          v-for="o in fromOptions"
          :key="o.sourceId"
          class="chip chip-lg"
          :class="{ active: o.sourceId === fromId }"
          :disabled="phase === 'previewing' || phase === 'executing'"
          @click="pickFrom(o.sourceId)"
        >
          <Icon v-if="o.sourceId === fromId" name="check" :size="16" />
          {{ o.name }} · {{ o.count }} 本<template v-if="!o.enabled">（已停用/删除）</template>
        </button>
      </div>

      <template v-if="fromId">
        <div class="migration-label">迁到哪个源</div>
        <div v-if="toOptions.length" class="chip-row chip-row-scroll">
          <button
            v-for="s in toOptions"
            :key="s.id"
            class="chip chip-lg"
            :class="{ active: s.id === toId }"
            :disabled="phase === 'previewing' || phase === 'executing'"
            @click="pickTo(s.id)"
          >
            <Icon v-if="s.id === toId" name="check" :size="16" />{{ s.name }}
          </button>
        </div>
        <p v-else class="migration-note">没有其他启用中的源，先启用或安装一个目标源。</p>
      </template>

      <div v-if="fromId && toId && phase === 'pick'" class="migration-actions">
        <button class="btn-tonal" @click="preview">
          预览匹配（{{ fromCount }} 本）
        </button>
      </div>
      <p v-if="phase === 'previewing' || phase === 'executing'" class="migration-note">
        <span class="spinner agg-spinner"></span>{{ progressText }}
      </p>
      <p v-if="error" class="migration-error">{{ error }}</p>

      <template v-if="phase === 'preview'">
        <p class="migration-note">
          找到 {{ matchedCount }}/{{ matches.length }} 本；相似度高的已默认勾选，
          低分和没找到的默认不迁，确认无误再迁移。已下载章节不随迁。
        </p>
        <div class="migration-list">
          <div v-for="m in matches" :key="`${m.item.sourceId}:${m.item.mangaId}`" class="migration-item">
            <button
              class="migration-check"
              :class="{ on: m.selected && !!m.candidate }"
              :disabled="!m.candidate"
              :aria-label="m.selected ? '取消迁移这本' : '迁移这本'"
              @click="m.selected = !m.selected"
            >
              <Icon v-if="m.selected && m.candidate" name="check" :size="15" />
            </button>
            <span class="migration-cover">
              <span class="cover-placeholder"><Icon name="book" :size="20" /></span>
              <CachedImage
                v-if="m.candidate?.manga.coverUrl || m.item.coverUrl"
                :src="m.candidate?.manga.coverUrl ?? m.item.coverUrl!"
                :alt="m.item.title"
              />
            </span>
            <span class="migration-main">
              <span class="migration-book">{{ m.item.title }}</span>
              <small v-if="m.candidate">
                → {{ m.candidate.manga.title }}
                <template v-if="m.candidate.manga.author"> · {{ m.candidate.manga.author }}</template>
              </small>
              <small v-else class="migration-miss">
                {{ m.error ? `没搜成：${m.error}` : "目标源没找到同名书" }}
              </small>
            </span>
            <span v-if="m.candidate" class="migration-side">
              <span class="switch-score" :class="{ best: m.candidate.score >= 70 }">
                {{ scoreLabel(m.candidate.score) }}
              </span>
              <button
                v-if="m.alternatives.length"
                class="migration-alt"
                @click="cycleCandidate(m)"
              >
                换一个
              </button>
            </span>
          </div>
        </div>
        <div class="migration-actions">
          <button class="btn-tonal" @click="reset">取消</button>
          <button
            class="btn-tonal migration-go"
            :disabled="!selectedCount"
            @click="execute"
          >
            迁移选中的 {{ selectedCount }} 本
          </button>
        </div>
      </template>

      <template v-if="phase === 'done'">
        <p class="migration-note">
          迁移完成：成功 {{ successCount }} 本<template v-if="outcomes.length - successCount">，失败 {{ outcomes.length - successCount }} 本（留在旧源，可稍后重试）</template>。
        </p>
        <div class="migration-list">
          <div v-for="o in outcomes" :key="`${o.item.sourceId}:${o.item.mangaId}`" class="migration-item">
            <span class="migration-result" :class="{ ok: o.ok }">
              <Icon :name="o.ok ? 'check' : 'alert'" :size="15" />
            </span>
            <span class="migration-main">
              <span class="migration-book">{{ o.item.title }}</span>
              <small>{{ o.ok ? `${o.newTitle ?? ""} · ${o.message}` : o.message }}</small>
            </span>
          </div>
        </div>
        <div class="migration-actions">
          <button class="btn-tonal" @click="reset">完成</button>
        </div>
      </template>
    </template>
  </section>
</template>
