import { reactive } from "vue";
import { httpGet } from "./platform";
import { settings } from "./store";

/**
 * 应用内更新检查：查 GitHub 仓库的 Release（有正式版时比版本号），
 * 没有 Release 时退到 Actions 最新一次成功构建（比构建 run id）。
 * 当前构建的 run id 由 CI 在打包时注入 VITE_APP_BUILD_ID
 * （见 .github/workflows/build.yml），本地开发为 0：
 * 此时只报告最新构建信息，不误报「有新版」。
 * 只提示 + 给下载页链接，不在应用内下载安装（安卓需用户确认安装，
 * 且当前是 debug 包签名，覆盖安装由系统处理）。
 */
export const APP_VERSION = "0.1.0";
export const APP_BUILD_ID = Number(import.meta.env.VITE_APP_BUILD_ID ?? 0) || 0;
export const APP_COMMIT = String(import.meta.env.VITE_APP_COMMIT ?? "").slice(0, 7);
const REPO = "aaa0820/manga-reader";
export const REPO_URL = `https://github.com/${REPO}`;

const STATE_KEY = "manga-reader:app-update";
const AUTO_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface AppUpdateInfo {
  kind: "release" | "build";
  /** release: 版本号；build: Build #run_number */
  label: string;
  url: string;
  publishedAt: string;
  /** 是否确认比当前新（本地开发构建无法确认时为 false） */
  isNewer: boolean;
  notes?: string;
}

interface Persisted {
  lastCheckAt: number;
  dismissedKey: string;
  latest?: AppUpdateInfo;
}

function loadPersisted(): Persisted {
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<Persisted>;
      return {
        lastCheckAt: typeof p.lastCheckAt === "number" ? p.lastCheckAt : 0,
        dismissedKey: typeof p.dismissedKey === "string" ? p.dismissedKey : "",
        latest: p.latest,
      };
    }
  } catch { /* 坏数据当没查过 */ }
  return { lastCheckAt: 0, dismissedKey: "" };
}

const persisted = loadPersisted();

export const appUpdateState = reactive({
  checking: false,
  lastCheckAt: persisted.lastCheckAt,
  latest: (persisted.latest ?? null) as AppUpdateInfo | null,
  error: "",
});

function persist() {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify({
      lastCheckAt: appUpdateState.lastCheckAt,
      dismissedKey: persisted.dismissedKey,
      latest: appUpdateState.latest ?? undefined,
    } satisfies Persisted));
  } catch { /* 静默 */ }
}

function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.replace(/^v/i, "").split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

async function getJson(url: string): Promise<{ status: number; data: unknown }> {
  const { status, body } = await httpGet(url, {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  });
  let data: unknown = null;
  try { data = JSON.parse(body); } catch { /* 非 JSON 时 data 为 null */ }
  return { status, data };
}

export async function checkAppUpdate(): Promise<AppUpdateInfo> {
  if (appUpdateState.checking && appUpdateState.latest) return appUpdateState.latest;
  appUpdateState.checking = true;
  appUpdateState.error = "";
  try {
    // 1) 正式 Release 优先
    const rel = await getJson(`https://api.github.com/repos/${REPO}/releases/latest`);
    if (rel.status === 200 && rel.data && typeof rel.data === "object") {
      const r = rel.data as Record<string, unknown>;
      const tag = String(r.tag_name ?? "");
      if (tag) {
        const info: AppUpdateInfo = {
          kind: "release",
          label: tag.replace(/^v/i, ""),
          url: String(r.html_url ?? `${REPO_URL}/releases`),
          publishedAt: String(r.published_at ?? ""),
          isNewer: compareVersions(tag, APP_VERSION) > 0,
          notes: typeof r.body === "string" ? r.body.slice(0, 500) : undefined,
        };
        appUpdateState.latest = info;
        appUpdateState.lastCheckAt = Date.now();
        persist();
        return info;
      }
    } else if (rel.status === 403 || rel.status === 429) {
      throw new Error("GitHub 接口限流，稍后再试");
    }
    // 2) 无 Release：Actions 最新成功构建（main 分支）
    const runs = await getJson(
      `https://api.github.com/repos/${REPO}/actions/runs?branch=main&status=success&per_page=1`,
    );
    if (runs.status === 403 || runs.status === 429) {
      throw new Error("GitHub 接口限流，稍后再试");
    }
    if (runs.status !== 200) throw new Error(`GitHub 返回 HTTP ${runs.status}`);
    const list = (runs.data as { workflow_runs?: Record<string, unknown>[] } | null)
      ?.workflow_runs;
    const run = list?.[0];
    if (!run) throw new Error("仓库还没有成功的构建记录");
    const runId = Number(run.id ?? 0);
    const info: AppUpdateInfo = {
      kind: "build",
      label: String(run.run_number ?? runId),
      url: String(run.html_url ?? `${REPO_URL}/actions`),
      publishedAt: String(run.created_at ?? ""),
      // 本地开发构建 BUILD_ID=0 无法确认新旧，不误报
      isNewer: APP_BUILD_ID > 0 && runId > APP_BUILD_ID,
    };
    appUpdateState.latest = info;
    appUpdateState.lastCheckAt = Date.now();
    persist();
    return info;
  } catch (e) {
    appUpdateState.error = e instanceof Error ? e.message : String(e);
    throw e;
  } finally {
    appUpdateState.checking = false;
  }
}

function infoKey(info: AppUpdateInfo): string {
  return `${info.kind}:${info.label}`;
}

/** 启动自动检查（设置开启且距上次 ≥24h）：发现新版才回调提示，失败静默。 */
export async function maybeAutoCheckAppUpdate(notify: (msg: string) => void) {
  if (!settings.autoCheckAppUpdate) return;
  if (Date.now() - appUpdateState.lastCheckAt < AUTO_CHECK_INTERVAL_MS) {
    // 上次已查到新版但还没提示过（比如刚装上就关了）：补提示一次
    const latest = appUpdateState.latest;
    if (latest?.isNewer && persisted.dismissedKey !== infoKey(latest)) {
      persisted.dismissedKey = infoKey(latest);
      persist();
      notify(updateMessage(latest));
    }
    return;
  }
  try {
    const info = await checkAppUpdate();
    if (info.isNewer && persisted.dismissedKey !== infoKey(info)) {
      persisted.dismissedKey = infoKey(info);
      persist();
      notify(updateMessage(info));
    }
  } catch { /* 自动检查失败不打扰，手动检查时再报错 */ }
}

export function updateMessage(info: AppUpdateInfo): string {
  return info.kind === "release"
    ? `有新版本 v${info.label}，到设置→关于打开下载页`
    : `有新构建 Build #${info.label}，到设置→关于打开下载页`;
}
