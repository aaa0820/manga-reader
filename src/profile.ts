import { computed, reactive } from "vue";
import { readingStats, statsLongestStreak, statsStreak, statsTotal } from "./stats";
import { bookmarks } from "./bookmarks";
import { store } from "./store";

/**
 * 本地账号（假的、为自己开心）：昵称/头像只存本机 localStorage，
 * 不注册、不登录、不联网。等级按累计阅读时长真算（stats 累计秒数）。
 */

export const PROFILE_KEY = "manga-reader:profile";

export interface LocalProfile {
  nickname: string;
  /** 预设头像 id（见 AVATAR_PRESETS），自定义图时为空 */
  avatarPreset: string;
  /** 自定义头像 dataURL（已缩到 256px），优先于预设 */
  avatarDataUrl?: string;
  /** 首次创建（打开个人页/改昵称头像时记） */
  createdAt?: number;
}

export const AVATAR_PRESETS: { id: string; label: string; icon: string; from: string; to: string }[] = [
  { id: "book", label: "书卷", icon: "bookOpen", from: "#4f7cff", to: "#7b5cff" },
  { id: "moon", label: "夜读", icon: "moon", from: "#33406e", to: "#6a5acd" },
  { id: "sun", label: "晨光", icon: "sun", from: "#ff9a3d", to: "#ff5e7a" },
  { id: "heart", label: "热爱", icon: "heart", from: "#ff5e7a", to: "#c44dff" },
  { id: "compass", label: "远行", icon: "compass", from: "#12b5a5", to: "#2f80ed" },
  { id: "sparkles", label: "灵光", icon: "sparkles", from: "#f5b301", to: "#ff7a45" },
  { id: "headphones", label: "听书", icon: "headphones", from: "#7b5cff", to: "#ff5ea8" },
  { id: "shield", label: "侠客", icon: "shield", from: "#3a4a5a", to: "#7a8ba0" },
];

function sanitizeProfile(raw: unknown): LocalProfile {
  const out: LocalProfile = { nickname: "Yomari 读者", avatarPreset: "book" };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;
  if (typeof r.nickname === "string" && r.nickname.trim()) out.nickname = r.nickname.trim().slice(0, 16);
  if (typeof r.avatarPreset === "string" && AVATAR_PRESETS.some((p) => p.id === r.avatarPreset)) {
    out.avatarPreset = r.avatarPreset;
  }
  if (typeof r.avatarDataUrl === "string" && r.avatarDataUrl.startsWith("data:image/") && r.avatarDataUrl.length < 600_000) {
    out.avatarDataUrl = r.avatarDataUrl;
  }
  if (typeof r.createdAt === "number" && r.createdAt > 0) out.createdAt = r.createdAt;
  return out;
}

function loadProfile(): LocalProfile {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    return raw ? sanitizeProfile(JSON.parse(raw)) : sanitizeProfile(null);
  } catch {
    return sanitizeProfile(null);
  }
}

export const profile = reactive<LocalProfile>(loadProfile());

function persistProfile() {
  if (!profile.createdAt) profile.createdAt = Date.now();
  try { localStorage.setItem(PROFILE_KEY, JSON.stringify(profile)); } catch {}
}

export function setNickname(name: string) {
  const v = name.trim().slice(0, 16);
  if (!v) return false;
  profile.nickname = v;
  persistProfile();
  return true;
}
export function setAvatarPreset(id: string) {
  if (!AVATAR_PRESETS.some((p) => p.id === id)) return;
  profile.avatarPreset = id;
  profile.avatarDataUrl = undefined;
  persistProfile();
}
export function setAvatarDataUrl(dataUrl: string) {
  profile.avatarDataUrl = dataUrl;
  persistProfile();
}
export function touchProfileCreated() {
  if (!profile.createdAt) persistProfile();
}
/** 备份恢复 */
export function replaceProfile(raw: unknown) {
  Object.assign(profile, sanitizeProfile(raw));
  persistProfile();
}
export function profileForBackup(): LocalProfile {
  return JSON.parse(JSON.stringify(profile)) as LocalProfile;
}

export const avatarPreset = computed(
  () => AVATAR_PRESETS.find((p) => p.id === profile.avatarPreset) ?? AVATAR_PRESETS[0],
);

/* ---------- 等级：按累计阅读小时 ---------- */

export interface LevelDef { level: number; title: string; hours: number }
export const LEVELS: LevelDef[] = [
  { level: 1, title: "初入江湖", hours: 0 },
  { level: 2, title: "书虫", hours: 1 },
  { level: 3, title: "挑灯夜读", hours: 3 },
  { level: 4, title: "卷不释手", hours: 6 },
  { level: 5, title: "博览群书", hours: 10 },
  { level: 6, title: "学富五车", hours: 16 },
  { level: 7, title: "满腹经纶", hours: 25 },
  { level: 8, title: "一目十行", hours: 40 },
  { level: 9, title: "书海泛舟", hours: 60 },
  { level: 10, title: "藏书大家", hours: 90 },
  { level: 11, title: "文曲星君", hours: 130 },
  { level: 12, title: "书圣", hours: 200 },
  { level: 13, title: "汗牛充栋", hours: 300 },
  { level: 14, title: "皓首穷经", hours: 430 },
  { level: 15, title: "学贯中西", hours: 580 },
  { level: 16, title: "博古通今", hours: 750 },
  { level: 17, title: "书通二酉", hours: 950 },
  { level: 18, title: "文星高照", hours: 1200 },
  { level: 19, title: "一代宗师", hours: 1500 },
  { level: 20, title: "书神", hours: 1900 },
];

export const levelInfo = computed(() => {
  const seconds = statsTotal.value.seconds;
  const hours = seconds / 3600;
  let idx = 0;
  for (let i = 0; i < LEVELS.length; i++) if (hours >= LEVELS[i].hours) idx = i;
  const cur = LEVELS[idx];
  const next = LEVELS[idx + 1] ?? null;
  const span = next ? (next.hours - cur.hours) * 3600 : 0;
  const into = seconds - cur.hours * 3600;
  return {
    seconds,
    hours,
    cur,
    next,
    /** 本级进度 0~1，满级为 1 */
    progress: next ? Math.min(1, Math.max(0, into / span)) : 1,
    /** 距下一级还差秒数，满级为 0 */
    remainSeconds: next ? Math.max(0, next.hours * 3600 - seconds) : 0,
    isMax: !next,
  };
});

/* ---------- 阅读概览 / 成就（真数据判定） ---------- */

export const profileOverview = computed(() => {
  let finished = 0;
  for (const p of Object.values(store.progress)) {
    if (p.chapterTotal && p.chapterIndex != null
      && p.chapterIndex >= p.chapterTotal - 1
      && (!p.pageTotal || p.pageIndex >= p.pageTotal - 1)) finished++;
  }
  return {
    seconds: statsTotal.value.seconds,
    activeDays: statsTotal.value.activeDays,
    books: statsTotal.value.books,
    chapters: statsTotal.value.chapters,
    pages: statsTotal.value.pages,
    finished,
    streak: statsStreak.value,
    longestStreak: statsLongestStreak.value,
    notes: bookmarks.length,
  };
});

export type AchievementCat = "time" | "streak" | "finish" | "books" | "notes" | "chapters" | "days";
export interface Achievement {
  id: string; icon: string; name: string; desc: string;
  /** 类别（决定徽章配色） */ cat: AchievementCat;
  /** 档位 1~3，同类最高档为 3（金色星角标） */ tier: 1 | 2 | 3;
  done: boolean; /** 当前值文案 */ current: string;
}

export const achievements = computed<Achievement[]>(() => {
  const o = profileOverview.value;
  const h = o.seconds / 3600;
  const mk = (id: string, cat: AchievementCat, tier: 1 | 2 | 3, icon: string, name: string, desc: string, done: boolean, current: string): Achievement =>
    ({ id, cat, tier, icon, name, desc, done, current });
  return [
    mk("first", "time", 1, "bookOpen", "开卷有益", "累计阅读满 10 分钟", o.seconds >= 600, `${Math.floor(o.seconds / 60)} 分钟`),
    mk("hour1", "time", 1, "clock", "初尝甜头", "累计阅读满 1 小时", h >= 1, `${h.toFixed(1)} 小时`),
    mk("hour10", "time", 2, "medal", "十时之功", "累计阅读满 10 小时", h >= 10, `${h.toFixed(1)} 小时`),
    mk("hour50", "time", 2, "flame", "五十时辰", "累计阅读满 50 小时", h >= 50, `${h.toFixed(1)} 小时`),
    mk("hour100", "time", 3, "trophy", "百炼成钢", "累计阅读满 100 小时", h >= 100, `${h.toFixed(1)} 小时`),
    mk("streak3", "streak", 1, "sun", "三日不辍", "连续阅读 3 天", o.longestStreak >= 3, `最长 ${o.longestStreak} 天`),
    mk("streak7", "streak", 1, "sparkles", "七日之约", "连续阅读 7 天", o.longestStreak >= 7, `最长 ${o.longestStreak} 天`),
    mk("streak30", "streak", 2, "shield", "月无虚日", "连续阅读 30 天", o.longestStreak >= 30, `最长 ${o.longestStreak} 天`),
    mk("streak100", "streak", 3, "crown", "百日筑基", "连续阅读 100 天", o.longestStreak >= 100, `最长 ${o.longestStreak} 天`),
    mk("finish1", "finish", 1, "check", "读完一本", "读完 1 本书", o.finished >= 1, `${o.finished} 本`),
    mk("finish10", "finish", 1, "layers", "十全十美", "读完 10 本书", o.finished >= 10, `${o.finished} 本`),
    mk("finish30", "finish", 2, "mountain", "书山有路", "读完 30 本书", o.finished >= 30, `${o.finished} 本`),
    mk("finish50", "finish", 3, "waves", "学海无涯", "读完 50 本书", o.finished >= 50, `${o.finished} 本`),
    mk("books20", "books", 1, "compass", "涉猎广博", "读过 20 本书", o.books >= 20, `${o.books} 本`),
    mk("books50", "books", 2, "globe", "博闻强识", "读过 50 本书", o.books >= 50, `${o.books} 本`),
    mk("books100", "books", 3, "flag", "阅尽千帆", "读过 100 本书", o.books >= 100, `${o.books} 本`),
    mk("notes10", "notes", 1, "bookmark", "批注满篇", "留下 10 条书签笔记", o.notes >= 10, `${o.notes} 条`),
    mk("notes50", "notes", 2, "feather", "妙笔生花", "留下 50 条书签笔记", o.notes >= 50, `${o.notes} 条`),
    mk("notes100", "notes", 3, "edit", "著书立说", "留下 100 条书签笔记", o.notes >= 100, `${o.notes} 条`),
    mk("chapters100", "chapters", 1, "scroll", "百话斩", "读完 100 话/章", o.chapters >= 100, `${o.chapters} 话`),
    mk("chapters500", "chapters", 2, "zap", "势如破竹", "读完 500 话/章", o.chapters >= 500, `${o.chapters} 话`),
    mk("chapters1000", "chapters", 3, "gem", "千章万卷", "读完 1000 话/章", o.chapters >= 1000, `${o.chapters} 话`),
    mk("days30", "days", 1, "calendar", "三十而立", "累计阅读 30 天", o.activeDays >= 30, `${o.activeDays} 天`),
    mk("days100", "days", 3, "sunrise", "日积月累", "累计阅读 100 天", o.activeDays >= 100, `${o.activeDays} 天`),
  ];
});

export const unlockedCount = computed(() => achievements.value.filter((a) => a.done).length);

/**
 * 昵称后展示的徽章：已解锁里档位最高的 5 个（成就表按类别由易到难排列，
 * 取靠后的即高档），超出部分以 +N 表示。无解锁时为空，界面不占位。
 */
export const displayBadges = computed(() => {
  const unlocked = achievements.value.filter((a) => a.done);
  return {
    badges: unlocked.slice(-5).reverse(),
    more: Math.max(0, unlocked.length - 5),
  };
});

// readingStats 引用保证概览随统计变化（statsTotal 已依赖 days，这里兜底 books）
void readingStats;
