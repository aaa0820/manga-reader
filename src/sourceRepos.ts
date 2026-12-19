/**
 * 源库地址持久化：保存多个源配置库（index.json）地址与当前选中的一个，
 * 并缓存每个源库上次加载到的条目，进添加面板先显示缓存再后台刷新，
 * 不用每次重新粘贴地址。单个源 .js 的上次输入也一并记住。
 * 首次使用（从未保存过）默认预填官方源库；用户删光后尊重空列表，不再塞回。
 */
import type { RepoEntry } from "./sources/venera";

export const OFFICIAL_SOURCE_REPO_URL =
  "https://cdn.jsdelivr.net/gh/venera-app/venera-configs@main/index.json";

const STORAGE_KEY = "manga-reader:source-repos.v1";

export interface SavedSourceRepo {
  url: string;
  /** 上次成功加载的条目缓存（进面板先显示，再刷新） */
  entries?: RepoEntry[];
  updatedAt?: number;
}

interface SourceRepoState {
  repos: SavedSourceRepo[];
  currentUrl: string;
  lastSourceUrl: string;
}

let cache: SourceRepoState | null = null;

function loadState(): SourceRepoState {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) {
      // 从未保存过：默认官方源库
      cache = {
        repos: [{ url: OFFICIAL_SOURCE_REPO_URL }],
        currentUrl: OFFICIAL_SOURCE_REPO_URL,
        lastSourceUrl: "",
      };
      return cache;
    }
    const parsed = JSON.parse(raw) as Partial<SourceRepoState>;
    const repos = (Array.isArray(parsed.repos) ? parsed.repos : [])
      .filter((r): r is SavedSourceRepo => !!r && typeof r.url === "string" && !!r.url.trim())
      .map((r) => ({
        url: r.url.trim(),
        entries: Array.isArray(r.entries) ? r.entries : undefined,
        updatedAt: typeof r.updatedAt === "number" ? r.updatedAt : undefined,
      }));
    const currentUrl =
      typeof parsed.currentUrl === "string" && repos.some((r) => r.url === parsed.currentUrl)
        ? parsed.currentUrl
        : repos[0]?.url ?? "";
    cache = {
      repos,
      currentUrl,
      lastSourceUrl: typeof parsed.lastSourceUrl === "string" ? parsed.lastSourceUrl : "",
    };
  } catch {
    cache = { repos: [{ url: OFFICIAL_SOURCE_REPO_URL }], currentUrl: OFFICIAL_SOURCE_REPO_URL, lastSourceUrl: "" };
  }
  return cache;
}

function saveState() {
  if (!cache) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
  } catch {
    /* 存储满等异常不阻断使用，内存里仍有效 */
  }
}

export function getSavedSourceRepos(): { repos: SavedSourceRepo[]; currentUrl: string } {
  const s = loadState();
  return { repos: s.repos, currentUrl: s.currentUrl };
}

/** 记住一个源库地址并设为当前；带 entries 时同时更新条目缓存。 */
export function rememberSourceRepo(url: string, entries?: RepoEntry[]): SavedSourceRepo[] {
  const s = loadState();
  const u = url.trim();
  if (!u) return s.repos;
  const existing = s.repos.find((r) => r.url === u);
  if (existing) {
    if (entries) {
      existing.entries = entries;
      existing.updatedAt = Date.now();
    }
  } else {
    s.repos.push({ url: u, entries, updatedAt: entries ? Date.now() : undefined });
  }
  s.currentUrl = u;
  saveState();
  return s.repos;
}

export function setCurrentSourceRepo(url: string) {
  const s = loadState();
  if (s.repos.some((r) => r.url === url)) {
    s.currentUrl = url;
    saveState();
  }
}

/** 删除一个保存的源库；删的是当前源库时自动切到剩下的第一个（没有则为空）。 */
export function removeSourceRepo(url: string): { repos: SavedSourceRepo[]; currentUrl: string } {
  const s = loadState();
  s.repos = s.repos.filter((r) => r.url !== url);
  if (s.currentUrl === url) s.currentUrl = s.repos[0]?.url ?? "";
  saveState();
  return { repos: s.repos, currentUrl: s.currentUrl };
}

export function getLastSourceUrl(): string {
  return loadState().lastSourceUrl;
}

export function setLastSourceUrl(url: string) {
  const s = loadState();
  s.lastSourceUrl = url.trim();
  saveState();
}

/* ---------- 备份 ---------- */

export interface SourceRepoBackup {
  sourceRepos: string[];
  currentSourceRepo: string;
  lastSourceUrl: string;
}

export function exportSourceRepoBackup(): SourceRepoBackup {
  const s = loadState();
  return {
    sourceRepos: s.repos.map((r) => r.url),
    currentSourceRepo: s.currentUrl,
    lastSourceUrl: s.lastSourceUrl,
  };
}

/** 导入备份里的源库地址（条目缓存不进备份，导入后进面板会自动重新加载）。 */
export function applySourceRepoBackup(data: Partial<SourceRepoBackup>) {
  const urls = (Array.isArray(data.sourceRepos) ? data.sourceRepos : [])
    .filter((u): u is string => typeof u === "string" && !!u.trim())
    .map((u) => u.trim());
  const repos = [...new Set(urls)].map((url) => ({ url }));
  cache = {
    repos,
    currentUrl:
      typeof data.currentSourceRepo === "string" && repos.some((r) => r.url === data.currentSourceRepo)
        ? data.currentSourceRepo
        : repos[0]?.url ?? "",
    lastSourceUrl: typeof data.lastSourceUrl === "string" ? data.lastSourceUrl : "",
  };
  saveState();
}
