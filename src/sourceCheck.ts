/**
 * 书源分组 + 校验书源（照 Legado 的分组与「校验书源」抄）。
 *
 * 分组现状：StoredSource 本身没有 group 字段。Legado 书源的
 * bookSourceGroup 只存在于 code 里存的书源 JSON 原文（导入时未提取），
 * 这里解析时现读；Venera JS 源没有分组约定，归「未分组」。
 * 用户在源管理里手动改的分组存本模块自己的 localStorage key
 * （覆盖值优先，空字符串 = 明确未分组，删掉覆盖 = 恢复书源自带分组），
 * 不动源存储结构，备份/更新源互不影响。
 *
 * 校验：逐个源跑一次发现页（没有发现页再跑搜索，关键词可改），
 * 测可用性 + 耗时。并发受限、单源超时中文报错；结果分
 * 可用 / 结果为空（疑似失效）/ 失败 / 超时四档，最后一轮结果落盘，
 * 源卡片上能看到上次校验状态。停用失效源由界面确认后批量执行。
 */
import { adaptSource, type StoredSource } from "./sources/venera";
import { adaptLegadoSource, parseLegadoJson } from "./sources/legado";
import type { MangaSource } from "./types";

export const UNGROUPED = "未分组";
const GROUP_OVERRIDE_KEY = "manga-reader.source-groups.v1";
const CHECK_RESULTS_KEY = "manga-reader.source-check.v1";

/* ---------- 分组 ---------- */

/** Legado 的 bookSourceGroup 是逗号分隔的多分组（也认中文标点） */
export function splitGroups(raw: string | undefined | null): string[] {
  if (!raw) return [];
  return [...new Set(
    raw.split(/[,，;；]/).map((s) => s.trim()).filter(Boolean),
  )];
}

/* 书源 JSON 可能不小、源管理每次重算都要读分组，按 stored 对象缓存，
 * code 变了（更新源换了新对象或新文本）自动失效。 */
const legadoGroupCache = new WeakMap<StoredSource, { code: string; groups: string[] }>();

/** 书源自带分组：只有 Legado 书源有（bookSourceGroup），JS 源返回 [] */
export function builtinGroupsOf(stored: StoredSource): string[] {
  if (stored.kind !== "legado" && !/^[{[]/.test(stored.code.trimStart())) return [];
  const hit = legadoGroupCache.get(stored);
  if (hit && hit.code === stored.code) return hit.groups;
  const json = parseLegadoJson(stored.code);
  const groups = json ? splitGroups(json.bookSourceGroup) : [];
  legadoGroupCache.set(stored, { code: stored.code, groups });
  return groups;
}

/** 用户手动分组覆盖：key -> 分组串（空串 = 明确未分组） */
export function loadGroupOverrides(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(GROUP_OVERRIDE_KEY) ?? "{}") as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** 设置手动分组；传 null 删掉覆盖，恢复书源自带分组 */
export function setGroupOverride(key: string, groups: string | null) {
  const all = loadGroupOverrides();
  if (groups === null) delete all[key];
  else all[key] = splitGroups(groups).join(",");
  try { localStorage.setItem(GROUP_OVERRIDE_KEY, JSON.stringify(all)); } catch { /* 存不下仅本次生效 */ }
}

/** 源的实际分组（覆盖优先，其次 Legado 自带）；空数组 = 未分组 */
export function sourceGroupsOf(
  stored: StoredSource,
  overrides: Record<string, string> = loadGroupOverrides(),
): string[] {
  if (stored.key in overrides) return splitGroups(overrides[stored.key]);
  return builtinGroupsOf(stored);
}

/** 展示用分组：未分组也给一个组名，方便折叠/筛选统一处理 */
export function displayGroupsOf(
  stored: StoredSource,
  overrides?: Record<string, string>,
): string[] {
  const groups = sourceGroupsOf(stored, overrides);
  return groups.length ? groups : [UNGROUPED];
}

/* ---------- 校验 ---------- */

export type CheckStatus = "ok" | "empty" | "fail" | "timeout";

export interface SourceCheckResult {
  key: string;
  name: string;
  status: CheckStatus;
  /** 耗时毫秒 */
  ms: number;
  /** 校验方式：发现页 / 搜索 / 发现页+搜索 */
  via?: string;
  /** 返回条数（可用/为空时有） */
  count?: number;
  /** 失败原因（中文，已截断） */
  error?: string;
  at: number;
}

export interface ProbeOutcome {
  count: number;
  via: string;
}

export const DEFAULT_CHECK_KEYWORD = "我的";
export const DEFAULT_CHECK_TIMEOUT_MS = 20_000;
export const DEFAULT_CHECK_CONCURRENCY = 3;

class CheckTimeoutError extends Error {
  readonly isCheckTimeout = true;
  constructor(ms: number) {
    super(`请求超时（${Math.round(ms / 1000)} 秒没响应，站点可能已失效或网络太慢）`);
  }
}

function isTimeoutError(e: unknown): boolean {
  return !!e && typeof e === "object"
    && (e as { isCheckTimeout?: unknown }).isCheckTimeout === true;
}

/** 给一个 Promise 套超时；底层请求没法真取消（Tauri http 通道无 abort），
 * 只是不再等它，迟到结果丢弃、迟到报错吞掉免得 unhandled rejection。 */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CheckTimeoutError(ms)), ms);
  });
  promise.catch(() => { /* 超时后迟到的失败不再上报 */ });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** 校验失败原因翻成人话（中文、截断），原始报错只保留有信息量的部分 */
export function describeCheckError(e: unknown): string {
  if (isTimeoutError(e)) return (e as Error).message;
  const raw = (e instanceof Error ? e.message : String(e ?? "")).trim();
  if (!raw) return "未知错误";
  if (/超时|timeout|timed out|abort/i.test(raw)) return "请求超时（站点没响应，可能已失效或网络太慢）";
  const http = raw.match(/HTTP\s*(\d{3})/i);
  if (http) {
    const code = Number(http[1]);
    if (code === 403 || code === 429) return `站点拒绝请求（HTTP ${code}，可能被拦截/限流，换网络或稍后再试）`;
    if (code === 404 || code === 410) return `地址已失效（HTTP ${code}）`;
    if (code >= 500) return `站点故障（HTTP ${code}，稍后再试）`;
    return `请求失败（HTTP ${code}）`;
  }
  if (/failed to fetch|networkerror|load failed|network request failed|dns|getaddrinfo|connection (refused|reset|closed)|econn/i.test(raw)) {
    return "网络请求失败（断网、域名解析失败或站点拒绝连接）";
  }
  if (/没有发现页|不支持搜索|没有搜索规则|没有实现|not implemented/i.test(raw)) {
    return "源没有可校验的搜索/发现入口";
  }
  if (/unexpected token|not valid json|json.*parse|syntaxerror/i.test(raw)) {
    return "站点返回内容异常（可能被拦截验证，或源规则已失效）";
  }
  return raw.length > 160 ? `${raw.slice(0, 160)}…` : raw;
}

/** 把 StoredSource 适配成可调用的源（停用中的也能校验，不走 listSources） */
export function adaptStoredSource(stored: StoredSource): MangaSource {
  if (stored.kind === "legado" || /^[{[]/.test(stored.code.trimStart())) {
    const json = parseLegadoJson(stored.code);
    if (json) return adaptLegadoSource(stored.key, json);
    if (stored.kind === "legado") throw new Error("Legado 书源 JSON 解析失败，源数据可能已损坏");
  }
  return adaptSource(stored);
}

const NO_ENTRY_RE = /没有发现页|不支持搜索|没有搜索规则|没有实现/;

/**
 * 校验单个源：先跑发现页第一分区（不依赖关键词、最能说明源活着），
 * 失败或为空再跑搜索兜底；两个入口共用一个超时预算，不会各等一遍。
 * 任一入口返回非空即算可用；都返回空 = 结果为空；都抛错 = 失败，
 * 报错把两个入口的原因都带上（入口不存在的不算失败原因）。
 */
export async function probeStoredSource(
  stored: StoredSource,
  keyword: string = DEFAULT_CHECK_KEYWORD,
  timeoutMs: number = DEFAULT_CHECK_TIMEOUT_MS,
): Promise<ProbeOutcome> {
  const source = adaptStoredSource(stored);
  const deadline = Date.now() + timeoutMs;
  const attempt = async (fn: () => Promise<number>): Promise<number> => {
    const remain = deadline - Date.now();
    if (remain <= 0) throw new CheckTimeoutError(timeoutMs);
    return withTimeout(Promise.resolve().then(fn), remain);
  };

  const errors: string[] = [];
  let sawEmpty = false;
  let triedExplore = false;

  if (source.explore?.length) {
    triedExplore = true;
    try {
      const r = await attempt(async () => {
        const page = await source.explore![0].load(1);
        return (page.items?.length ?? 0)
          + (page.parts ?? []).reduce((n, p) => n + p.items.length, 0);
      });
      if (r > 0) return { count: r, via: "发现页" };
      sawEmpty = true;
    } catch (e) {
      if (isTimeoutError(e)) throw e; // 预算已耗完，再跑搜索也是超时
      if (!NO_ENTRY_RE.test(e instanceof Error ? e.message : String(e))) {
        errors.push(`发现页：${describeCheckError(e)}`);
      }
    }
  }

  const key = keyword.trim();
  if (key) {
    try {
      const r = await attempt(async () => (await source.search(key, 1)).length);
      if (r > 0) return { count: r, via: triedExplore ? "发现页+搜索" : "搜索" };
      sawEmpty = true;
    } catch (e) {
      if (isTimeoutError(e)) throw e;
      if (!NO_ENTRY_RE.test(e instanceof Error ? e.message : String(e))) {
        errors.push(`搜索：${describeCheckError(e)}`);
      }
    }
  }

  if (sawEmpty) return { count: 0, via: triedExplore && key ? "发现页+搜索" : triedExplore ? "发现页" : "搜索" };
  if (errors.length) throw new Error(errors.join("；"));
  throw new Error("源没有可校验的搜索/发现入口");
}

export interface CheckItem {
  key: string;
  name: string;
  probe: () => Promise<ProbeOutcome>;
}

/**
 * 批量校验：固定并发池（默认 3，别把源站/网络打爆），结果按输入顺序返回，
 * 每完成一个回调一次给界面刷进度。shouldStop 返回 true 后不再派发新源，
 * 已在跑的等它结束或超时（底层请求取消不了）。
 */
export async function runSourceChecks(
  items: CheckItem[],
  opts: {
    concurrency?: number;
    timeoutMs?: number;
    shouldStop?: () => boolean;
    onResult?: (result: SourceCheckResult, done: number, total: number) => void;
  } = {},
): Promise<SourceCheckResult[]> {
  const concurrency = Math.max(1, Math.min(8, opts.concurrency ?? DEFAULT_CHECK_CONCURRENCY));
  const timeoutMs = opts.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;
  const results: SourceCheckResult[] = new Array(items.length);
  let next = 0;
  let done = 0;

  const worker = async () => {
    while (next < items.length) {
      if (opts.shouldStop?.()) return;
      const i = next++;
      const item = items[i];
      const start = Date.now();
      let result: SourceCheckResult;
      try {
        // probe 内部已按 timeoutMs 预算，这里多给 1 秒兜底防源 JS 挂死不返回
        const outcome = await withTimeout(
          Promise.resolve().then(item.probe), timeoutMs + 1000);
        result = {
          key: item.key, name: item.name,
          status: outcome.count > 0 ? "ok" : "empty",
          ms: Date.now() - start, via: outcome.via, count: outcome.count,
          error: outcome.count > 0 ? undefined
            : "请求成功但结果为空，规则可能已失效（或校验关键词无结果）",
          at: Date.now(),
        };
      } catch (e) {
        result = {
          key: item.key, name: item.name,
          status: isTimeoutError(e) ? "timeout" : "fail",
          ms: Date.now() - start,
          error: describeCheckError(e),
          at: Date.now(),
        };
      }
      results[i] = result;
      done++;
      opts.onResult?.(result, done, items.length);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, worker),
  );
  return results.filter(Boolean);
}

/* ---------- 上次校验结果落盘（源卡片徽标用） ---------- */

export function loadCheckResults(): Record<string, SourceCheckResult> {
  try {
    const raw = JSON.parse(localStorage.getItem(CHECK_RESULTS_KEY) ?? "{}") as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Record<string, SourceCheckResult> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const r = v as SourceCheckResult;
      if (r && typeof r === "object" && typeof r.status === "string") out[k] = r;
    }
    return out;
  } catch {
    return {};
  }
}

/** 合并保存本轮结果；validKeys 给了就顺手清掉已删源的旧记录 */
export function saveCheckResults(
  results: SourceCheckResult[],
  validKeys?: Set<string>,
): Record<string, SourceCheckResult> {
  const all = loadCheckResults();
  for (const r of results) all[r.key] = r;
  if (validKeys) {
    for (const k of Object.keys(all)) if (!validKeys.has(k)) delete all[k];
  }
  try { localStorage.setItem(CHECK_RESULTS_KEY, JSON.stringify(all)); } catch { /* 存不下仅本次生效 */ }
  return all;
}
