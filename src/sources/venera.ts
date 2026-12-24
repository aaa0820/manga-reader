/**
 * Venera 漫画源兼容层。
 *
 * 格式依据 Venera 官方文档 doc/comic_source.md 与 doc/js_api.md：
 * 源是一个继承 ComicSource 的 JS 类，字段 name/key/version/minAppVersion/url，
 * search.load(keyword, options, page)、explore[].load(page)、
 * comic.loadInfo(id) -> ComicDetails（chapters 为 Map/对象 id->title）、
 * comic.loadEp(comicId, epId) -> {images}，host API 有 Network / HtmlDocument /
 * Convert / UI / Cookie / Comic / ComicDetails 等。
 *
 * 软件本身不内置任何第三方源；源由用户通过 URL 自行添加，代码文本存 localStorage。
 * 执行时只注入 host API 并遮蔽 window/document/localStorage 等全局，
 * 源拿不到 Tauri invoke。注意：同 realm 执行无法做到强隔离（恶意代码仍可能
 * 通过原型链逃逸），只添加可信来源的源。
 */
import { applyWebLoginUa, httpGet, httpRequest } from "../platform";
import { registerImageConfig } from "../imageConfig";
import { cleanTags } from "../tags";
import {
  decryptAesCbc, decryptAesCfb, decryptAesEcb, decryptAesOfb,
  hashBytes, hmacBytes,
} from "./convert";
import type { Chapter, ChapterText, ExploreSection, MangaDetail, MangaSource, MangaSummary, PageImage, SourceType } from "../types";
import {
  adaptLegadoSource, htmlToParagraphs, parseLegadoJson, parseLegadoJsonList,
  type LegadoSourceJson,
} from "./legado";

export interface StoredSource {
  key: string;
  name: string;
  version: string;
  /** 源简介（源本身声明或源库索引提供时才有；没有就不显示，不造假） */
  description?: string;
  /** 源文件 URL（更新地址） */
  url: string;
  code: string;
  enabled: boolean;
  /** 成人源标记：源声明（isAdult/nsfw 等）或用户在源管理手动标记 */
  adult?: boolean;
  /** legado = Legado 书源 JSON（code 存 JSON 文本）；缺省 venera JS 源 */
  kind?: "venera" | "legado";
  /** novel = 小说源（JS 源声明 type:'novel' 或 Legado 文本源） */
  type?: SourceType;
  addedAt: number;
  settings: Record<string, unknown>;
  data: Record<string, unknown>;
  cookies: Record<string, { name: string; value: string; domain: string }[]>;
  /** 网页登录 WebView 的实际 UA：cf_clearance 绑它，带 cookie 请求强制用它 */
  webLoginUa?: string;
}

const STORAGE_KEY = "manga-reader.venera-sources.v1";

/**
 * 已存源列表缓存：源代码文本全存在这份 JSON 里（可达 MB 级），
 * listSources()/getSource() 又被书架每张卡、历史每条记录调用，
 * 每次都 JSON.parse 全量代码会明显卡顿。解析一次后缓存，
 * 所有写入都走 saveStoredSources 同步更新缓存。
 * 注意返回的是缓存本体，调用方改动后必须 saveStoredSources 落盘。
 */
let storedCache: StoredSource[] | null = null;
let adaptedCache: MangaSource[] | null = null;
let adaptedSignature = "";

/** 版本比较：a > b 返回正数（按数字段比，非数字段忽略） */
function compareSourceVersion(a: string, b: string): number {
  const pa = String(a ?? "").split(/[^\d]+/).filter(Boolean).map(Number);
  const pb = String(b ?? "").split(/[^\d]+/).filter(Boolean).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/**
 * 同 key 重复条目合并（旧版本安装/备份恢复可能留下多条同 key，
 * 源管理里会显示成多个同名源）。保留版本最高的一条（同版本取
 * 最近添加的），其余条目的 settings/data/cookies 并入保留条目
 * （保留条目已有值优先，缺的从旧条目补），enabled 任一开启则开启，
 * adult 以保留条目为准、未设置时取任一已设置的。
 * 书架/进度/历史按 sourceId=venera:<key> 引用，同 key 合并后
 * 引用自动指向保留条目，不丢数据。返回合并后列表（顺序按各 key
 * 首次出现位置）。
 */
export function dedupeStoredSources(list: StoredSource[]): StoredSource[] {
  const groups = new Map<string, StoredSource[]>();
  for (const s of list) {
    const g = groups.get(s.key);
    if (g) g.push(s);
    else groups.set(s.key, [s]);
  }
  const out: StoredSource[] = [];
  for (const group of groups.values()) {
    if (group.length === 1) { out.push(group[0]); continue; }
    const sorted = [...group].sort((a, b) =>
      compareSourceVersion(b.version, a.version) || b.addedAt - a.addedAt);
    const keep = sorted[0];
    for (const other of sorted.slice(1)) {
      for (const [k, v] of Object.entries(other.settings ?? {})) {
        if (!(k in keep.settings) || keep.settings[k] == null) keep.settings[k] = v;
      }
      for (const [k, v] of Object.entries(other.data ?? {})) {
        if (!(k in keep.data) || keep.data[k] == null) keep.data[k] = v;
      }
      for (const [domain, cookies] of Object.entries(other.cookies ?? {})) {
        const cur = keep.cookies[domain] ?? (keep.cookies[domain] = []);
        for (const c of cookies) {
          if (!cur.some((x) => x.name === c.name)) cur.push(c);
        }
      }
      if (other.enabled) keep.enabled = true;
      if (keep.adult === undefined && other.adult !== undefined) keep.adult = other.adult;
      if (!keep.description && other.description) keep.description = other.description;
    }
    out.push(keep);
  }
  return out;
}

export function loadStoredSources(): StoredSource[] {
  if (storedCache) return storedCache;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const list = raw ? (JSON.parse(raw) as StoredSource[]) : [];
    // 规范化：手改/旧数据缺字段时补默认值，避免适配层因 undefined 崩掉
    const normalized = (Array.isArray(list) ? list : [])
      .filter((s) => s && typeof s.key === "string" && typeof s.code === "string")
      .map((s) => ({
        ...s,
        name: typeof s.name === "string" && s.name ? s.name : s.key,
        version: typeof s.version === "string" ? s.version : "",
        url: typeof s.url === "string" ? s.url : "",
        enabled: s.enabled !== false,
        addedAt: typeof s.addedAt === "number" ? s.addedAt : 0,
        settings: s.settings && typeof s.settings === "object" ? s.settings : {},
        data: s.data && typeof s.data === "object" ? s.data : {},
        cookies: s.cookies && typeof s.cookies === "object" ? s.cookies : {},
      }));
    storedCache = dedupeStoredSources(normalized);
    // 清掉过重复条目就落盘，避免每次启动重复合并
    if (storedCache.length !== normalized.length) {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(storedCache)); } catch { /* 下次再清 */ }
    }
  } catch {
    storedCache = [];
  }
  return storedCache;
}

function saveStoredSources(list: StoredSource[]) {
  storedCache = list;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    throw new Error("保存漫画源失败：本地存储空间不足，请删掉不用的源或清理缓存后重试");
  }
}

/**
 * 落盘一条源。
 * replace=true（安装/更新）：同 key 原地替换并清掉其余重复条目。
 * replace=false（源实例 saveData/写 cookie）：只把 data/cookies 并入
 * 当前条目——旧实例捕获的是更新前的 stored 对象，整条替换会把新版
 * 代码/版本回退成旧版；源已被卸载时直接丢弃，不复活已删的源。
 */
function persist(stored: StoredSource, replace = false) {
  const list = loadStoredSources();
  const i = list.findIndex((s) => s.key === stored.key);
  if (i < 0) {
    if (!replace) return;
    list.push(stored);
  } else if (replace || list[i] === stored) {
    list[i] = stored;
    // 清掉同 key 的其余重复条目（设置/数据已在安装时合并进 stored）
    for (let j = list.length - 1; j > i; j--) {
      if (list[j].key === stored.key) list.splice(j, 1);
    }
  } else {
    const cur = list[i];
    cur.data = { ...stored.data, ...cur.data };
    for (const [domain, cookies] of Object.entries(stored.cookies ?? {})) {
      const have = cur.cookies[domain] ?? (cur.cookies[domain] = []);
      for (const c of cookies) {
        const at = have.findIndex((x) => x.name === c.name);
        if (at >= 0) have[at] = c;
        else have.push(c);
      }
    }
    // 旧实例后续 saveData 写进它捕获的对象，同步回当前条目避免丢
    stored.data = cur.data;
    stored.cookies = cur.cookies;
  }
  saveStoredSources(list);
}

/** 备份恢复：整体替换已存源列表（调用方负责先校验格式）。 */
export function replaceStoredSources(list: StoredSource[]) {
  saveStoredSources(dedupeStoredSources(list));
  instances.clear();
  instanceStored.clear();
  adaptedCache = null;
  adaptedSignature = "";
}

export function removeStoredSource(key: string) {
  saveStoredSources(loadStoredSources().filter((s) => s.key !== key));
  instances.delete(key);
  instanceStored.delete(key);
  adaptedCache = null;
  adaptedSignature = "";
}

/** 源设置项定义（Venera settings 结构） */
export interface SourceSettingDef {
  key: string;
  title: string;
  type: "select" | "input" | "switch" | "callback" | string;
  options?: { value: string; text: string }[];
  default?: unknown;
  buttonText?: string;
  validator?: string | null;
  callback?: () => unknown;
}

/** 把源的 settings 定义快照下来（init 可能改写 this.settings，如拷贝漫画
 *  refreshAppApi 把 settings.base_url 覆盖成字符串域名，快照保住默认值）。 */
function snapshotSettingDefs(raw: AnyObj): Record<string, SourceSettingDef> {
  const out: Record<string, SourceSettingDef> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw)) {
    if (v != null && typeof v === "object") {
      const d = v as AnyObj;
      out[k] = {
        key: k,
        title: String(d.title ?? k),
        type: String(d.type ?? "input"),
        options: Array.isArray(d.options)
          ? d.options.map((o: AnyObj) =>
              o != null && typeof o === "object"
                ? { value: String(o.value ?? ""), text: String(o.text ?? o.value ?? "") }
                : { value: String(o), text: String(o) })
          : undefined,
        default: d.default ?? d.defaultValue,
        buttonText: d.buttonText != null ? String(d.buttonText) : undefined,
        validator: d.validator ?? null,
        callback: typeof d.callback === "function" ? d.callback : undefined,
      };
    } else if (v != null) {
      out[k] = { key: k, title: k, type: "input", default: v };
    }
  }
  return out;
}

export function setStoredSourceEnabled(key: string, enabled: boolean) {
  const list = loadStoredSources();
  const s = list.find((x) => x.key === key);
  if (s) {
    s.enabled = enabled;
    saveStoredSources(list);
  }
}

/** 手动标记/取消成人源（NSFW 安全模式据此模糊或隐藏该源内容） */
export function setStoredSourceAdult(key: string, adult: boolean) {
  const list = loadStoredSources();
  const s = list.find((x) => x.key === key);
  if (s) {
    s.adult = adult; // false 也存：用户取消过标记，更新源时不自动加回
    saveStoredSources(list);
    adaptedCache = null;
    adaptedSignature = "";
  }
}

/* ---------- host API ---------- */

class Comic {
  id: string; title: string; subtitle?: string; subTitle?: string;
  cover?: string; tags?: string[]; description?: string;
  maxPage?: number; language?: string; favoriteId?: string; stars?: number;
  constructor(o: Record<string, unknown> = {}) { Object.assign(this, o); this.id = String(o.id ?? ""); this.title = String(o.title ?? ""); }
}
class ComicDetails {
  title = ""; subtitle?: string; cover?: string; description?: string;
  tags?: unknown; chapters?: unknown; [k: string]: unknown;
  constructor(o: Record<string, unknown> = {}) {
    Object.assign(this, o);
    this.subtitle = (o.subtitle ?? o.subTitle) as string | undefined;
  }
}
class Comment { constructor(o: Record<string, unknown> = {}) { Object.assign(this, o); } }
class Cookie {
  name: string; value: string; domain: string;
  constructor(o: { name: string; value: string; domain: string }) {
    this.name = o.name; this.value = o.value; this.domain = o.domain;
  }
}
class ImageLoadingConfig {
  url?: string; method?: string; data?: unknown;
  headers?: Record<string, string>; [k: string]: unknown;
  constructor(o: Record<string, unknown> = {}) { Object.assign(this, o); }
}

function unsupported(api: string): never {
  throw new Error(`该源用到了暂不支持的 Venera API：${api}`);
}

function bytesToHex(buf: ArrayBuffer | Uint8Array): string {
  return [...new Uint8Array(buf as ArrayBuffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const toBuffer = (b: Uint8Array): ArrayBuffer =>
  b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
// Venera 的 Convert 全部同步返回，源会直接把结果塞进 headers/URL，
// 不能用 WebCrypto 的异步 digest/sign（Promise 会被序列化成 {}）。
const Convert = {
  encodeUtf8: (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer,
  decodeUtf8: (b: ArrayBuffer) => new TextDecoder().decode(b),
  encodeBase64: (b: ArrayBuffer) => {
    const bytes = new Uint8Array(b);
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
  },
  decodeBase64: (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer as ArrayBuffer,
  md5: (b: ArrayBuffer) => toBuffer(hashBytes("md5", new Uint8Array(b))),
  sha1: (b: ArrayBuffer) => toBuffer(hashBytes("sha1", new Uint8Array(b))),
  sha256: (b: ArrayBuffer) => toBuffer(hashBytes("sha256", new Uint8Array(b))),
  sha512: (b: ArrayBuffer) => toBuffer(hashBytes("sha512", new Uint8Array(b))),
  hmac: (key: ArrayBuffer, value: ArrayBuffer, hash: string) =>
    toBuffer(hmacBytes(new Uint8Array(key), new Uint8Array(value), hash)),
  hmacString: (key: ArrayBuffer, value: ArrayBuffer, hash: string) =>
    bytesToHex(hmacBytes(new Uint8Array(key), new Uint8Array(value), hash)),
  // AES 解密（纯 JS 同步实现，convert.ts）：参数均为 ArrayBuffer，
  // 密钥 16/24/32 字节；ECB/CBC 做 PKCS7 去填充
  decryptAesEcb: (data: ArrayBuffer, key: ArrayBuffer) =>
    toBuffer(decryptAesEcb(new Uint8Array(data), new Uint8Array(key))),
  decryptAesCbc: (data: ArrayBuffer, key: ArrayBuffer, iv: ArrayBuffer) =>
    toBuffer(decryptAesCbc(
      new Uint8Array(data), new Uint8Array(key), new Uint8Array(iv))),
  decryptAesCfb: (data: ArrayBuffer, key: ArrayBuffer, iv: ArrayBuffer) =>
    toBuffer(decryptAesCfb(
      new Uint8Array(data), new Uint8Array(key), new Uint8Array(iv))),
  decryptAesOfb: (data: ArrayBuffer, key: ArrayBuffer, iv: ArrayBuffer) =>
    toBuffer(decryptAesOfb(
      new Uint8Array(data), new Uint8Array(key), new Uint8Array(iv))),
  decryptRsa: () => unsupported("Convert.decryptRsa"),
  hexEncode: (b: ArrayBuffer) => bytesToHex(b),
};

class HtmlElementWrap {
  constructor(private el: Element) {}
  querySelector(sel: string) { const e = this.el.querySelector(sel); return e ? new HtmlElementWrap(e) : null; }
  querySelectorAll(sel: string) { return [...this.el.querySelectorAll(sel)].map((e) => new HtmlElementWrap(e)); }
  getElementById(id: string) { const e = this.el.querySelector(`#${CSS.escape(id)}`); return e ? new HtmlElementWrap(e) : null; }
  get text() { return this.el.textContent ?? ""; }
  get attributes() {
    const o: Record<string, string> = {};
    for (const a of this.el.attributes) o[a.name] = a.value;
    return o;
  }
  get children() { return [...this.el.children].map((e) => new HtmlElementWrap(e)); }
  get nodes() {
    return [...this.el.childNodes].map((n) => ({
      type: n.nodeType === 3 ? "text" : n.nodeType === 1 ? "element" : n.nodeType === 8 ? "comment" : "unknown",
      text: n.textContent ?? "",
      toElement: () => (n.nodeType === 1 ? new HtmlElementWrap(n as Element) : null),
    }));
  }
  get parent(): HtmlElementWrap | null { return this.el.parentElement ? new HtmlElementWrap(this.el.parentElement) : null; }
  get innerHtml() { return this.el.innerHTML; }
  get innerHTML() { return this.el.innerHTML; }
  get classNames() { return [...this.el.classList]; }
  get id() { return this.el.id || null; }
  get localName() { return this.el.localName; }
  get previousSibling(): HtmlElementWrap | null { return this.el.previousElementSibling ? new HtmlElementWrap(this.el.previousElementSibling) : null; }
  get nextSibling(): HtmlElementWrap | null { return this.el.nextElementSibling ? new HtmlElementWrap(this.el.nextElementSibling) : null; }
}
class HtmlDocument {
  private doc: Document;
  constructor(html: string) { this.doc = new DOMParser().parseFromString(html ?? "", "text/html"); }
  querySelector(sel: string) { const e = this.doc.querySelector(sel); return e ? new HtmlElementWrap(e) : null; }
  querySelectorAll(sel: string) { return [...this.doc.querySelectorAll(sel)].map((e) => new HtmlElementWrap(e)); }
  getElementById(id: string) { const e = this.doc.getElementById(id); return e ? new HtmlElementWrap(e) : null; }
  dispose() { /* DOMParser 文档由 GC 回收 */ }
}

/* ---------- 拷贝漫画 API 节流队列 ----------
 * api.copy2000.online 对并发/高频请求回 210 限流，详情页源代码里
 * Promise.all 并行发 comic2 + query、章节分组也并行，互相触发限流。
 * 全局串行队列（跨源实例共享）：同一时刻只发一个，相邻请求开始
 * 间隔至少 1 秒。210 等待重试也在队列内进行，等待期间不放行
 * 其他拷贝请求，避免把限流窗口越刷越长。封面走图片 CDN，不受影响。 */
let copyQueue: Promise<unknown> = Promise.resolve();
let copyLastStart = 0;
function isCopyApi(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "api.copy2000.online" || host.endsWith(".copy2000.online");
  } catch { return false; }
}
function enqueueCopy<T>(task: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    const wait = copyLastStart + 1000 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    copyLastStart = Date.now();
    return task();
  };
  const p = copyQueue.then(run, run);
  copyQueue = p.catch(() => undefined);
  return p;
}
/** 解析 210 body 里的等待秒数：JSON message 里 "Expected available in N seconds" */
function parse210Wait(body: string, headers: Record<string, string>): number | null {
  const ra = Object.entries(headers ?? {}).find(([k]) => k.toLowerCase() === "retry-after")?.[1];
  if (ra && /^\d+$/.test(ra.trim())) return parseInt(ra.trim(), 10);
  let text = body ?? "";
  try {
    const j = JSON.parse(text) as { message?: unknown };
    if (typeof j?.message === "string") text = j.message;
  } catch { /* 非 JSON 就对原文匹配 */ }
  const m = /Expected available in\s*(\d+)\s*seconds/i.exec(text)
    ?? /(\d+)\s*seconds/i.exec(text);
  return m ? parseInt(m[1], 10) : null;
}

/** 该源 cookie jar 里匹配 url host（含父域）的 Cookie 头；无则空串 */
function cookieHeaderFor(stored: StoredSource, url: string): string {
  try {
    const host = new URL(url).hostname;
    const pairs: string[] = [];
    for (const [domain, list] of Object.entries(stored.cookies)) {
      if (host === domain || host.endsWith(`.${domain.replace(/^\./, "")}`)) {
        for (const c of list) pairs.push(`${c.name}=${c.value}`);
      }
    }
    return pairs.join("; ");
  } catch { return ""; }
}

function makeNetwork(stored: StoredSource) {
  const cookieHeader = (url: string): string => cookieHeaderFor(stored, url);
  const send = async (method: string, url: string, headers: Record<string, string> = {}, data?: unknown) => {
    let h: Record<string, string> = { ...(headers ?? {}) };
    const hasCookie = Object.keys(h).some((k) => k.toLowerCase() === "cookie");
    const ck = cookieHeader(url);
    if (ck && !hasCookie) h["Cookie"] = ck;
    // 带 cf_clearance 时 UA 换成网页登录 WebView 实际 UA、删配套 sec-ch-ua*
    const cookieVal = ck || Object.entries(h)
      .find(([k]) => k.toLowerCase() === "cookie")?.[1] || "";
    h = applyWebLoginUa(h, cookieVal, stored.webLoginUa);
    let body: string | undefined;
    if (typeof data === "string") body = data;
    else if (data instanceof ArrayBuffer) body = new TextDecoder().decode(data);
    else if (data != null) body = JSON.stringify(data);
    // 拷贝漫画用非标准 210 表示限流（body JSON 的 message 里
    // "Expected available in N seconds"，源 loadEp 里就是这么解析的，
    // 解析不到时源默认等 40 秒）。源只在 loadEp 处理了等待重试，
    // 详情/搜索/首页等路径直接因 status!==200 抛
    // "Invalid status code: 210"，host 层统一兜底：
    // GET/HEAD 遇 210 最多重试 5 次，等待按 body 给的秒数 +1
    // （单次上限 75 秒），解析不到按 5/10/15/20/25 秒递增兜底，
    // 总等待预算 300 秒；仍 210 则抛中文限流说明，不再把英文
    // Invalid status code 甩给用户。POST 不重试（评论 210 是
    // 业务限制，源有自己的提示）。
    // 注意不能把 2xx 一律归一化成 200：210 不是成功，归一化会让源把
    // 限流的错误 body 当数据解析。
    // 拷贝 API 请求走全局串行节流队列（见 enqueueCopy）。
    const doSend = async () => {
      let res = await httpRequest(method, url, h, body);
      const retryable = /^(GET|HEAD)$/i.test(method);
      const fallbackWaits = [5, 10, 15, 20, 25];
      let waitedTotal = 0;
      for (let attempt = 0; retryable && res.status === 210 && attempt < 5; attempt++) {
        const parsed = parse210Wait(res.body ?? "", res.headers ?? {});
        const waitSec = parsed != null
          ? Math.min(Math.max(parsed, 1) + 1, 75)
          : fallbackWaits[attempt];
        if (waitedTotal + waitSec > 300) break;
        waitedTotal += waitSec;
        console.info(`[源:${stored.name}] 210 限流，等待 ${waitSec} 秒后重试（第 ${attempt + 1}/5 次）`);
        await new Promise((r) => setTimeout(r, waitSec * 1000));
        copyLastStart = Date.now();
        res = await httpRequest(method, url, h, body);
      }
      if (retryable && res.status === 210) {
        throw new Error(
          `${stored.name}限流（210）：请求太频繁，已自动等待重试仍被限流。` +
          `请等一两分钟再点重试，期间别反复刷新。`);
      }
      return res;
    };
    const res = isCopyApi(url) ? await enqueueCopy(doSend) : await doSend();
    // 自动保存响应 Set-Cookie（部分站点先种 cookie 再放行，和浏览器行为一致）
    const setCookie = Object.entries(res.headers ?? {})
      .find(([k]) => k.toLowerCase() === "set-cookie")?.[1];
    if (setCookie) {
      try {
        const domain = new URL(url).hostname;
        const list = stored.cookies[domain] ?? [];
        for (const part of setCookie.split(/,(?=[^;,]+=)/)) {
          const pair = part.split(";")[0].trim();
          const eq = pair.indexOf("=");
          if (eq <= 0) continue;
          const name = pair.slice(0, eq).trim();
          const value = pair.slice(eq + 1).trim();
          const idx = list.findIndex((c) => c.name === name);
          if (!value) { if (idx >= 0) list.splice(idx, 1); continue; }
          if (idx >= 0) list[idx].value = value;
          else list.push({ name, value, domain });
        }
        stored.cookies[domain] = list;
        persist(stored);
      } catch { /* cookie 解析失败不影响请求本身 */ }
    }
    return { status: res.status, headers: res.headers ?? {}, body: res.body };
  };
  return {
    sendRequest: send,
    get: (url: string, headers?: Record<string, string>) => send("GET", url, headers),
    post: (url: string, headers: Record<string, string>, data?: unknown) => send("POST", url, headers, data),
    put: (url: string, headers: Record<string, string>, data?: unknown) => send("PUT", url, headers, data),
    patch: (url: string, headers: Record<string, string>, data?: unknown) => send("PATCH", url, headers, data),
    delete: (url: string, headers?: Record<string, string>) => send("DELETE", url, headers),
    fetchBytes: async (method: string, url: string, headers?: Record<string, string>, data?: unknown) => {
      const r = await send(method, url, headers, data);
      return { status: r.status, headers: r.headers, body: new TextEncoder().encode(r.body).buffer as ArrayBuffer };
    },
    setCookies(url: string, cookies: Cookie[]) {
      const domain = new URL(url).hostname;
      stored.cookies[domain] = cookies.map((c) => ({ name: c.name, value: c.value, domain: c.domain || domain }));
      persist(stored);
    },
    getCookies(url: string) {
      const host = new URL(url).hostname;
      return Object.entries(stored.cookies)
        .filter(([d]) => host === d || host.endsWith(`.${d.replace(/^\./, "")}`))
        .flatMap(([, list]) => list.map((c) => new Cookie(c)));
    },
    deleteCookies(url: string) {
      delete stored.cookies[new URL(url).hostname];
      persist(stored);
    },
  };
}

const UI = {
  showMessage: (m: string) => console.info("[源]", m),
  showDialog: () => unsupported("UI.showDialog"),
  launchUrl: () => unsupported("UI.launchUrl"),
  showLoading: () => 0,
  cancelLoading: () => {},
  showInputDialog: () => unsupported("UI.showInputDialog"),
  showSelectDialog: () => unsupported("UI.showSelectDialog"),
};

/* ---------- 源实例化 ---------- */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = any;

function instantiate(stored: StoredSource): AnyObj {
  const m = stored.code.match(/class\s+([A-Za-z_$][\w$]*)\s+extends\s+ComicSource/);
  if (!m) throw new Error("源文件里找不到 `class X extends ComicSource`，不是 Venera 格式的源");
  const base = class ComicSource {
    name = ""; key = ""; version = ""; minAppVersion = ""; url = "";
    /** instantiate 在 init() 前写入的 settings 定义快照 */
    _settingDefs: Record<string, SourceSettingDef> = {};
    loadSetting(k: string) {
      // 1) 用户在设置里改过的值优先（null 视为没设过）
      if (k in stored.settings && stored.settings[k] != null) return stored.settings[k];
      // 2) 源当前 settings：条目可能是定义对象，也可能被源自己改写成
      //    原始值（拷贝漫画 refreshAppApi 把 settings.base_url 设为域名
      //    字符串），原始值就是源给的当前值，直接用
      try {
        const cur = (this as AnyObj).settings?.[k];
        if (cur != null && typeof cur !== "object") return cur;
        const def = cur?.default ?? cur?.defaultValue;
        if (def != null) return def;
      } catch { /* settings getter 异常时走快照 */ }
      // 3) init 前的定义快照默认值
      return this._settingDefs[k]?.default ?? null;
    }
    loadData(k: string) { return stored.data[k] ?? null; }
    saveData(k: string, v: unknown) { stored.data[k] = v; persist(stored); }
    deleteData(k: string) { delete stored.data[k]; persist(stored); }
  };
  const network = makeNetwork(stored);
  // Venera 提供全局 fetch（Network.fetchBytes 的封装）
  const hostFetch = async (url: string, init: AnyObj = {}) => {
    const r = await network.sendRequest(
      init.method ?? "GET", url, init.headers ?? {}, init.body);
    return {
      status: r.status, ok: r.status >= 200 && r.status < 300, headers: r.headers,
      text: async () => r.body,
      json: async () => JSON.parse(r.body),
      arrayBuffer: async () => new TextEncoder().encode(r.body).buffer as ArrayBuffer,
    };
  };
  const host: Record<string, unknown> = {
    ComicSource: base, Comic, ComicDetails, Comment, Cookie, ImageLoadingConfig,
    Network: network, HtmlDocument, Convert, UI, fetch: hostFetch,
    APP: { version: "1.6.0", locale: "zh_CN",
           platform: /Android/i.test(navigator.userAgent) ? "android" : "windows" },
    __date: (ts: number) => new Date(ts).toISOString().slice(0, 10),
    createUuid: () => crypto.randomUUID(),
    randomInt: (min: number, max: number) => Math.floor(Math.random() * (max - min + 1)) + min,
    randomDouble: (min: number, max: number) => Math.random() * (max - min) + min,
    console: { log: (...a: unknown[]) => console.info(`[源:${stored.name}]`, ...a),
               warn: (...a: unknown[]) => console.warn(`[源:${stored.name}]`, ...a),
               error: (...a: unknown[]) => console.error(`[源:${stored.name}]`, ...a) },
    navigator: { userAgent: navigator.userAgent },
    // 遮蔽浏览器/Tauri 全局，源只能用上面提供的 host API
    window: undefined, document: undefined, globalThis: undefined, self: undefined,
    localStorage: undefined, sessionStorage: undefined,
    XMLHttpRequest: undefined, WebSocket: undefined, Worker: undefined,
  };
  const names = Object.keys(host);
  const factory = new Function(...names, `"use strict";\n${stored.code}\nreturn ${m[1]};`);
  const Cls = factory(...names.map((n) => host[n]));
  const inst = new Cls();
  // init 前快照 settings 定义：init 可能改写 this.settings（如拷贝漫画
  // refreshAppApi 覆盖 settings.base_url），快照保住默认值与 UI 定义
  try { inst._settingDefs = snapshotSettingDefs(inst.settings); } catch { inst._settingDefs = {}; }
  if (typeof inst.init === "function") inst.init();
  return inst;
}

const instances = new Map<string, AnyObj>();
/** 已实例化源闭包里引用的 stored 对象，改设置时同步更新它 */
const instanceStored = new Map<string, StoredSource>();
function instance(stored: StoredSource): AnyObj {
  let inst = instances.get(stored.key);
  if (!inst) {
    inst = instantiate(stored);
    instances.set(stored.key, inst);
    instanceStored.set(stored.key, stored);
  }
  return inst;
}

/** 读源的设置定义 + 当前值（设置页编辑 UI 用），含 zh_CN 翻译 */
export function getSourceSettings(stored: StoredSource):
  { def: SourceSettingDef; value: unknown }[] {
  if (stored.kind === "legado") return [];
  const inst = instance(stored);
  let current: Record<string, SourceSettingDef> = {};
  try { current = snapshotSettingDefs(inst.settings); } catch { /* 用快照 */ }
  const defs: Record<string, SourceSettingDef> = { ...(inst._settingDefs ?? {}) };
  for (const [k, d] of Object.entries(current)) {
    // 当前条目被源改写成原始值时 snapshot 会变成 input 型，保留原定义，
    // 只把原始值作为默认值展示
    defs[k] = defs[k] && d.type === "input" && defs[k].type !== "input"
      ? { ...defs[k], default: d.default }
      : { ...defs[k], ...d };
  }
  const tr: Record<string, string> = inst.translation?.zh_CN ?? {};
  const t = (s?: string) => (s != null && tr[s]) || s;
  return Object.values(defs).map((def) => ({
    def: {
      ...def,
      title: t(def.title) ?? def.title,
      buttonText: t(def.buttonText),
      options: def.options?.map((o) => ({ value: o.value, text: t(o.text) ?? o.text })),
    },
    value: inst.loadSetting(def.key),
  }));
}

/** 保存用户改的源设置值，loadSetting 优先读它 */
export function setSourceSetting(sourceKey: string, settingKey: string, value: unknown) {
  const list = loadStoredSources();
  const s = list.find((x) => x.key === sourceKey);
  if (!s) return;
  s.settings = { ...s.settings, [settingKey]: value };
  saveStoredSources(list);
  const live = instanceStored.get(sourceKey);
  if (live && live !== s) live.settings = { ...live.settings, [settingKey]: value };
}

/** 执行源设置里的 callback 型按钮（如刷新域名/清除设备信息） */
export async function runSourceSettingCallback(stored: StoredSource, settingKey: string) {
  const item = getSourceSettings(stored).find((x) => x.def.key === settingKey);
  if (typeof item?.def.callback === "function") await item.def.callback();
}

/** 解析源代码拿元信息（添加源时校验用），不持久化 */
export function parseSourceMeta(code: string, url: string): StoredSource {
  const legado = parseLegadoJson(code);
  if (legado) {
    return {
      key: `legado:${legado.bookSourceUrl}`,
      name: legado.bookSourceName,
      version: "",
      description: legado.bookSourceComment || "Legado 书源",
      url, code, enabled: true, kind: "legado", type: "novel",
      addedAt: Date.now(), settings: {}, data: {}, cookies: {},
    };
  }
  const stored: StoredSource = {
    key: "", name: "", version: "", url, code, enabled: true,
    addedAt: Date.now(), settings: {}, data: {}, cookies: {},
  };
  const inst = instantiate(stored);
  if (!inst.key || !inst.name) throw new Error("源缺少 name/key 字段");
  stored.key = String(inst.key);
  stored.name = String(inst.name);
  stored.version = String(inst.version ?? "");
  if (typeof inst.description === "string" && inst.description.trim()) {
    stored.description = inst.description.trim();
  }
  if (inst.url) stored.url = String(inst.url);
  // 源声明成人内容（不同源写法不一，认常见字段）
  if (inst.type === "novel" || inst.contentType === "novel") stored.type = "novel";
  if (
    inst.isAdult === true || inst.adult === true || inst.nsfw === true ||
    /^(adult|nsfw|r-?18|18\+)$/i.test(String(inst.contentRating ?? ""))
  ) stored.adult = true;
  return stored;
}

export interface SourceImportResult {
  /** 本次导入落盘的源（新增+覆盖更新） */
  added: StoredSource[];
  /** 其中覆盖已有同 key 源的数量 */
  updated: number;
  /** 跳过数：合集内重复 bookSourceUrl、非文本书源 */
  skipped: number;
  /** 失败数：合集内不是书源/缺字段的条目 */
  failed: number;
}

/** 导入结果一句话报数（成功/覆盖/跳过/失败） */
export function importResultText(r: SourceImportResult): string {
  if (r.added.length === 1 && !r.skipped && !r.failed) {
    const a = r.added[0];
    return `${r.updated ? "已更新" : "已添加"}源「${a.name}」${a.version ? " v" + a.version : ""}`;
  }
  const parts = [`成功 ${r.added.length} 个`];
  if (r.updated) parts.push(`覆盖更新 ${r.updated} 个`);
  if (r.skipped) parts.push(`跳过 ${r.skipped} 个`);
  if (r.failed) parts.push(`失败 ${r.failed} 个`);
  return `导入完成：${parts.join("，")}`;
}

/** 落盘一条并保留已有设置/数据/cookie，返回是否覆盖更新 */
function persistImported(stored: StoredSource, description?: string): boolean {
  const dupes = loadStoredSources().filter((s) => s.key === stored.key);
  if (dupes.length) {
    const existing = dedupeStoredSources(dupes)[0];
    stored.settings = existing.settings; stored.data = existing.data;
    stored.cookies = existing.cookies; stored.enabled = existing.enabled;
    // 成人标记以用户手动设置为准，更新源不覆盖（用户取消过就不自动加回）
    if (existing.adult !== undefined) stored.adult = existing.adult;
    if (!stored.description) stored.description = existing.description;
  }
  if (!stored.description && description?.trim()) stored.description = description.trim();
  persist(stored, true);
  instances.delete(stored.key);
  instanceStored.delete(stored.key);
  adaptedCache = null;
  adaptedSignature = "";
  return dupes.length > 0;
}

/**
 * 粘贴/文件导入：Venera JS 源单个，或 Legado 书源单个/合集数组批量。
 * 合集逐条落盘（每条 code 只存自己的 JSON，不再整包存第一条的 key），
 * 同 bookSourceUrl 去重覆盖，坏条目计数不中断整批。
 */
export function addSourcesFromCode(code: string, url = "", description?: string): SourceImportResult {
  const legado = parseLegadoJsonList(code);
  if (legado) {
    if (!legado.sources.length) {
      throw new Error(`没有可导入的文本书源（跳过非文本书源 ${legado.skippedType} 个）`);
    }
    const seen = new Set<string>();
    const added: StoredSource[] = [];
    let updated = 0;
    let skipped = legado.skippedType;
    for (const src of legado.sources) {
      const key = `legado:${src.bookSourceUrl.trim()}`;
      if (seen.has(key)) { skipped++; continue; }
      seen.add(key);
      const stored: StoredSource = {
        key, name: src.bookSourceName.trim(), version: "",
        description: src.bookSourceComment || "Legado 书源",
        url, code: JSON.stringify(src), enabled: true, kind: "legado", type: "novel",
        addedAt: Date.now(), settings: {}, data: {}, cookies: {},
      };
      if (persistImported(stored, description)) updated++;
      added.push(stored);
    }
    return { added, updated, skipped, failed: legado.invalid };
  }
  const stored = parseSourceMeta(code, url);
  const wasUpdate = persistImported(stored, description);
  return { added: [stored], updated: wasUpdate ? 1 : 0, skipped: 0, failed: 0 };
}

/** 直接粘贴源代码/书源 JSON 添加（单条入口，合集请用 addSourcesFromCode） */
export function addSourceFromCode(code: string): StoredSource {
  return addSourcesFromCode(code).added[0];
}

/** URL 导入：单个 .js/.json，或 Legado 书源合集 URL（返回数组）批量导入 */
export async function addSourcesFromUrl(url: string, description?: string): Promise<SourceImportResult> {
  if (!/^https?:\/\//i.test(url.trim())) throw new Error("源地址需以 http:// 或 https:// 开头");
  const { status, body } = await httpGet(url);
  if (status < 200 || status >= 300) throw new Error(`下载源失败（HTTP ${status}）：${url}`);
  return addSourcesFromCode(body, url, description);
}

export async function addSourceFromUrl(url: string, description?: string): Promise<StoredSource> {
  return (await addSourcesFromUrl(url, description)).added[0];
}

export interface RepoEntry {
  type?: SourceType; name: string; key?: string; version?: string;
  description?: string; fileName?: string; filename?: string; url?: string;
  /** 地址本身是 Legado 书源合集时，条目内嵌该书源 JSON，点安装直接导入这一条；
   *  条目缓存落盘前会剥掉（见 sourceRepos），刷新后恢复 */
  legado?: LegadoSourceJson;
}

/** 源库条目对应的源 .js 完整 URL（条目自带 url 优先，否则按索引地址拼接文件名）。 */
export function repoEntryUrl(indexUrl: string, e: RepoEntry): string {
  if (e.url) return e.url;
  const base = indexUrl.slice(0, indexUrl.lastIndexOf("/") + 1);
  return base + (e.fileName ?? e.filename ?? "");
}

export async function fetchRepoIndex(indexUrl: string): Promise<{ entries: RepoEntry[]; resolve: (e: RepoEntry) => string }> {
  if (!/^https?:\/\//i.test(indexUrl.trim())) throw new Error("源库地址需以 http:// 或 https:// 开头");
  const { status, body } = await httpGet(indexUrl);
  if (status < 200 || status >= 300) throw new Error(`下载源库索引失败（HTTP ${status}）`);
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { throw new Error("源库索引不是有效的 JSON"); }
  // 地址是 Legado 书源合集（数组元素是书源对象）：逐条变成可装条目，
  // 此前按 Venera 索引过滤（要 name+url）一条都剩不下，看着像「只能加 venera 源」
  const legado = parseLegadoJsonList(body);
  if (legado?.sources.length) {
    const entries: RepoEntry[] = legado.sources.map((src) => ({
      type: "novel" as SourceType,
      name: src.bookSourceName.trim(),
      key: `legado:${src.bookSourceUrl.trim()}`,
      description: src.bookSourceGroup
        ? `Legado 书源 · 分组 ${src.bookSourceGroup}`
        : (src.bookSourceComment || "Legado 书源"),
      legado: src,
    }));
    return { entries, resolve: (e) => repoEntryUrl(indexUrl, e) };
  }
  if (!Array.isArray(parsed)) throw new Error("源库索引不是 JSON 数组");
  const entries = parsed.filter(
    (e): e is RepoEntry =>
      !!e && typeof e === "object" && typeof (e as RepoEntry).name === "string" &&
      !!((e as RepoEntry).url || (e as RepoEntry).fileName || (e as RepoEntry).filename),
  );
  return {
    entries,
    resolve: (e) => repoEntryUrl(indexUrl, e),
  };
}

/* ---------- 适配到 MangaSource ---------- */

function toSummary(sourceId: string, c: AnyObj): MangaSummary {
  const tags = Array.isArray(c.tags)
    ? cleanTags(c.tags.map(String))
    : undefined;
  return {
    id: String(c.id), sourceId, title: String(c.title ?? ""),
    coverUrl: c.cover || undefined,
    author: c.subtitle ?? c.subTitle ?? undefined,
    status: tags?.length ? tags.join(" · ") : undefined,
    tags: tags?.length ? tags : undefined,
    adult: c.adult === true || c.isAdult === true || c.nsfw === true || undefined,
  };
}

/**
 * categoryComics/search 的默认选项值。
 * Venera 语义：optionList 每项可用 showWhen/notShowWhen 限定只对某些
 * 分类生效，load(category, param, options, page) 收到的 options 只包含
 * 对当前分类生效的项（按原顺序）。再漫画就是例子：前 4 项 showWhen=
 * 全部分类名、第 5 项 showWhen=日/周/月/总排行，排行榜 load 里直接把
 * options 拼进 rank_type（单元素数组 toString 为 "0"）。若把全部 5 项
 * 都传过去，rank_type=1,0,0,0,0 服务端回 errno=1/data=null，源内
 * data.map 直接抛 "Cannot read properties of null (reading 'map')"。
 * 拷贝漫画排行同理（options[0]/[1] 是 showWhen=["排行"] 的两项）。
 * 选项值以 * 开头表示默认选中（如 "*popular-热度倒序"），要剥掉 *。
 * category 为空（普通搜索）时不过滤。
 */
function defaultOptions(
  optionList: AnyObj[] | undefined,
  category?: string,
): (string | null)[] {
  return (optionList ?? [])
    .filter((o) => {
      if (category == null) return true;
      const show = o?.showWhen;
      // 个别源把 notShowWhen 写成 notshowWhen（再漫画第 5 项），一并认
      const not = o?.notShowWhen ?? o?.notshowWhen;
      if (Array.isArray(show) && show.length && !show.includes(category)) return false;
      if (Array.isArray(not) && not.includes(category)) return false;
      return true;
    })
    .map((o) => {
      if (o?.default != null) return o.default;
      const opts = (Array.isArray(o?.options) ? o.options : [])
        .filter((x: AnyObj) => typeof x === "string") as string[];
      const pick = opts.find((x) => x.startsWith("*")) ?? opts[0];
      return pick ? pick.replace(/^\*/, "").split("-")[0] : null;
    });
}

/**
 * 把 Venera 的 explore / category / ranking 适配成首页分区。
 * 结构依据官方文档 doc/comic_source.md 与源库实际写法：
 * - explore[]: {title, type, load(page), loadNext?(next)}，type 有
 *   multiPartPage（返回 {title,comics}[]）、multiPageComicList（返回
 *   {comics,maxPage}）、mixed（返回 {data:[Comic[]|{title,comics}],maxPage}）、
 *   singlePageWithMultiPart（拷贝/包子等 14 个官方源在用，返回
 *   {分组标题: Comic[]} 对象映射，load 参数为 null）
 * - category: {title, parts:[{name,type,categories,categoryParams?,groupParam?,itemType}], enableRankingPage}
 * - categoryComics: {load(category,param,options,page), optionList, ranking:{options,load(option,page)}}
 * 返回形状按实际数据归一化，不只认 type 字段，避免形状对不上时静默变空。
 */
type ExploreResult = {
  items?: MangaSummary[];
  parts?: { title: string; items: MangaSummary[] }[];
  maxPage?: number;
  hasMore?: boolean;
};

function normalizeExploreResult(
  id: string, r: AnyObj, type: string | undefined, page: number,
): ExploreResult {
  const summaries = (list: AnyObj[] | undefined) =>
    (Array.isArray(list) ? list : []).map((c) => toSummary(id, c));
  const partOf = (title: unknown, comics: AnyObj) => ({
    title: String(title ?? ""),
    items: summaries(Array.isArray(comics) ? comics : comics?.comics),
  });
  // {comics, maxPage}：multiPageComicList / 分类 / 排行榜
  if (r && Array.isArray(r.comics)) {
    return {
      items: summaries(r.comics), maxPage: r.maxPage,
      hasMore: r.maxPage != null ? page < r.maxPage : r.comics.length > 0,
    };
  }
  // {data: [...], maxPage}：mixed
  if (r && Array.isArray(r.data)) {
    const parts = r.data.map((d: AnyObj) =>
      Array.isArray(d) ? partOf("", d) : partOf(d?.title, d?.comics));
    return {
      parts: parts.filter((p: { items: MangaSummary[] }) => p.items.length), maxPage: r.maxPage,
      hasMore: r.maxPage != null ? page < r.maxPage : parts.some((p: { items: MangaSummary[] }) => p.items.length),
    };
  }
  // 数组：multiPartPage 的 {title,comics}[]，或直接 Comic[]
  if (Array.isArray(r)) {
    if (r.some((x) => x && Array.isArray(x.comics))) {
      const parts = r.map((p) => partOf(p?.title, p?.comics))
        .filter((p) => p.items.length);
      return { parts, hasMore: false };
    }
    return { items: summaries(r), hasMore: false };
  }
  // 对象映射 {分组标题: Comic[]}：singlePageWithMultiPart（拷贝/包子等）
  if (r && typeof r === "object") {
    const entries = Object.entries(r).filter(
      ([, v]) => Array.isArray(v) || Array.isArray((v as AnyObj)?.comics));
    if (entries.length) {
      const parts = entries.map(([title, v]) => partOf(title, v))
        .filter((p) => p.items.length);
      return { parts, hasMore: false };
    }
  }
  throw new Error(
    `源返回了无法识别的发现页数据（type=${type ?? "未声明"}），` +
    `可能是源格式与当前兼容层不一致`);
}

/**
 * 首页分区加载的 403 补充提示：不少中文站（如爱看漫 ikmmh.com）按 IP
 * 地区封锁，返回纯 403「当前区域禁止访问」，源自己的报错往往只有状态码，
 * 用户无从下手。host 层补一句可操作的原因；UA/Referer/Cookie 都已由源
 * 自带并透传，这类封锁换头无效，只能换网络地区或换源设置里的域名。
 */
async function loadOr403Hint<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // 源内部对空数据 .map/.length 之类裸崩（服务端回 data:null 时常见：
    // 参数不被接受、需登录、地区限制），英文报错对用户无意义，补一句人话
    if (/Cannot read properties of (null|undefined)/.test(msg)) {
      throw new Error(
        `源返回了空数据（${msg}）。可能是该分类/排行需要登录、参数已被站点改版，` +
        `或当前网络地区被限制；可换个分类、关 VPN/换地区，或更新源后重试`);
    }
    if (/\b403\b/.test(msg) && !/地区|区域/.test(msg)) {
      throw new Error(
        `${msg}。403 多为站点按 IP 地区封锁或反爬：可关 VPN/换网络地区重试，` +
        `或在源设置里换可直接访问的域名；换 UA 一般无效`);
    }
    throw e;
  }
}

/**
 * 注册封面图片配置：源的 comic.onThumbnailLoad(url) 给封面附带防盗链头
 * （如 jcomic.net 必须带 Referer，否则图床 403、封面全空白）或改写 URL。
 * 没实现 onThumbnailLoad 时退回 onImageLoad（不少源只写了后者，头通用）。
 * 配置进 imageConfig 注册表，platform 图片通道自动补头，
 * 首页/搜索/详情/书架/历史的封面都受益。相对封面 URL 用 Referer 的
 * origin 补全为绝对地址（源站 HTML 里 img src 可能是相对路径）。
 */
async function registerCoverConfigs(
  stored: StoredSource,
  coverUrls: (string | undefined)[],
): Promise<void> {
  const urls = [...new Set(coverUrls.filter((u): u is string => !!u))];
  if (!urls.length) return;
  let inst: AnyObj;
  try { inst = instance(stored); } catch { return; }
  const fn = typeof inst.comic?.onThumbnailLoad === "function"
    ? (u: string) => inst.comic.onThumbnailLoad(u)
    : typeof inst.comic?.onImageLoad === "function"
      ? (u: string) => inst.comic.onImageLoad(u, "", null)
      : null;
  await Promise.all(urls.map(async (url) => {
    try {
      const cfg = fn ? await fn(url) : null;
      const rawHeaders = cfg && typeof cfg === "object" && cfg.headers && typeof cfg.headers === "object"
        ? Object.fromEntries(
            Object.entries(cfg.headers as Record<string, unknown>)
              .filter(([, v]) => v != null)
              .map(([k, v]) => [k, String(v)]))
        : undefined;
      // 网页登录回填的 cookie 带到封面请求（源给了 Cookie 头则不覆盖）
      const ck = cookieHeaderFor(stored, url);
      const merged = ck && !(rawHeaders && Object.keys(rawHeaders)
        .some((k) => k.toLowerCase() === "cookie"))
        ? { ...(rawHeaders ?? {}), Cookie: ck }
        : rawHeaders;
      const headers = merged
        ? applyWebLoginUa(merged, ck, stored.webLoginUa) : merged;
      if (!cfg || typeof cfg !== "object") {
        if (headers && Object.keys(headers).length) {
          registerImageConfig(url, { headers });
        }
        return;
      }
      let resolved = typeof cfg.url === "string" && cfg.url ? cfg.url : undefined;
      // 相对 URL：拿 Referer（或源主页）当基准补全
      const base = headers?.referer ?? headers?.Referer;
      const absolutize = (u: string) => {
        if (/^https?:\/\//i.test(u) || u.startsWith("data:") || u.startsWith("local://")) return u;
        if (u.startsWith("//")) return `https:${u}`;
        if (base) { try { return new URL(u, base).href; } catch { /* 落到下面 */ } }
        return u;
      };
      resolved = resolved ? absolutize(resolved) : undefined;
      const self = absolutize(url);
      if (self !== url && !resolved) resolved = self;
      const onResponse = typeof cfg.onResponse === "function"
        ? cfg.onResponse
        : undefined;
      if (headers && Object.keys(headers).length
        || (resolved && resolved !== url) || onResponse) {
        registerImageConfig(url, {
          url: resolved && resolved !== url ? resolved : undefined,
          headers: headers && Object.keys(headers).length ? headers : undefined,
          onResponse,
        });
      }
    } catch { /* 单张封面配置失败不拖垮整页列表 */ }
  }));
}

/** 给一批摘要注册封面配置后原样返回（列表/搜索/推荐共用）。 */
async function withCoverConfigs<T extends { coverUrl?: string }>(
  stored: StoredSource,
  items: T[],
): Promise<T[]> {
  await registerCoverConfigs(stored, items.map((i) => i.coverUrl));
  return items;
}

function buildExplore(stored: StoredSource, id: string): ExploreSection[] {
  const inst = instance(stored);
  const sections: ExploreSection[] = [];
  for (const ex of Array.isArray(inst.explore) ? inst.explore : []) {
    if (!ex || (typeof ex.load !== "function" && typeof ex.loadNext !== "function")) continue;
    let nextToken: string | null = null;
    sections.push({
      title: String(ex.title || "发现"),
      async load(page) {
        if (typeof ex.load === "function") {
          // singlePageWithMultiPart / multiPartPage 的 load 参数为 null，
          // mixed 为 0 基 index，其余为 1 基页码
          const arg = ex.type === "singlePageWithMultiPart" || ex.type === "multiPartPage"
            ? null
            : ex.type === "mixed" ? page - 1 : page;
          const r = await ex.load(arg);
          return normalizeExploreResult(id, r, ex.type, page);
        }
        if (page === 1) nextToken = null;
        const r = await ex.loadNext(nextToken);
        nextToken = r?.next ?? null;
        const out = normalizeExploreResult(id, r, ex.type, page);
        return { ...out, hasMore: nextToken != null };
      },
    });
  }

  // 分类页：把各 part 的分类拍平成一个分类型分区
  const catParts: AnyObj[] = Array.isArray(inst.category?.parts) ? inst.category.parts : [];
  const flatCats: { name: string; param: string | null; itemType: string }[] = [];
  for (const part of catParts) {
    const cats: string[] = Array.isArray(part?.categories) ? part.categories : [];
    cats.forEach((name, i) => flatCats.push({
      name: String(name),
      param: part.categoryParams?.[i] ?? part.groupParam ?? null,
      itemType: part.itemType ?? "category",
    }));
  }
  if (flatCats.length) {
    const catTitle = String(inst.category.title || "分类");
    sections.push({
      // 分类页标题常与源名/发现页重名（如拷贝漫画），重名时统一叫「分类」
      title: catTitle === stored.name || sections.some((x) => x.title === catTitle)
        ? "分类" : catTitle,
      categories: flatCats.map((c) => c.name),
      async load(page, category = 0) {
        const c = flatCats[category] ?? flatCats[0];
        const r = c.itemType === "search"
          ? await inst.search.load(c.name, defaultOptions(inst.search.optionList, c.name), page)
          : await inst.categoryComics.load(c.name, c.param,
              defaultOptions(inst.categoryComics?.optionList, c.name), page);
        return normalizeExploreResult(id, r, "category", page);
      },
    });
  }

  // 排行榜（category.enableRankingPage 时）
  const ranking = inst.categoryComics?.ranking;
  if (inst.category?.enableRankingPage && typeof ranking?.load === "function") {
    const opts: string[] = Array.isArray(ranking.options) ? ranking.options : [];
    const parsed = opts.map((o) => {
      const i = String(o).indexOf("-");
      return i > 0
        ? { value: String(o).slice(0, i), label: String(o).slice(i + 1) }
        : { value: String(o), label: String(o) };
    });
    sections.push({
      title: "排行榜",
      categories: parsed.length ? parsed.map((o) => o.label) : undefined,
      async load(page, category = 0) {
        const r = await ranking.load(parsed[category]?.value ?? parsed[0]?.value ?? null, page);
        return normalizeExploreResult(id, r, "ranking", page);
      },
    });
  }
  // 所有分区（发现/分类/排行榜）统一补 403 地区封锁提示，
  // 并注册封面防盗链配置（onThumbnailLoad），否则封面全空白
  return sections.map((s) => ({
    ...s,
    load: (page: number, category?: number) =>
      loadOr403Hint(async () => {
        const out = await s.load(page, category);
        const items = [
          ...(out.items ?? []),
          ...(out.parts ?? []).flatMap((p) => p.items),
        ];
        await withCoverConfigs(stored, items);
        return out;
      }),
  }));
}

const CN_NUM: Record<string, number> = {
  零: 0, 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5,
  六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 百: 100, 千: 1000,
};
function parseCnNumber(s: string): number | null {
  if (!s) return null;
  let total = 0, current = 0;
  for (const ch of s) {
    const v = CN_NUM[ch];
    if (v === undefined) return null;
    if (v >= 10) {
      total += (current || 1) * v;
      current = 0;
    } else current = v;
  }
  return total + current;
}
/** 从章节标题里提取话数：第19话 / 19 / 第十九章 / 卷3 等，提不到返回 null。 */
function chapterNumber(title: string): number | null {
  const t = title.replace(/[０-９]/g, (c) => String(c.charCodeAt(0) - 0xfee0));
  let m = t.match(/第\s*(\d+(?:\.\d+)?)\s*[话話章回卷集]/)
    ?? t.match(/^\s*(?:卷|第)?\s*(\d+(?:\.\d+)?)\s*(?:[话話章回卷集]|$)/)
    ?? t.match(/(\d+(?:\.\d+)?)\s*[话話章回]/);
  if (m) return parseFloat(m[1]);
  m = t.match(/第\s*([零一二两兩三四五六七八九十百千]+)\s*[话話章回卷集]/);
  if (m) return parseCnNumber(m[1]);
  return null;
}
/**
 * 把源给的章节排成阅读顺序（旧→新）。
 * Venera 文档没规定 chapters 顺序，各源不一：Komiic/包子等本身正序，
 * 有些源新→旧。按标题里的话数趋势判断：降序才反转，升序或判断不了
 * 就保留源的原始顺序（不再无条件反转，那会让「开始阅读」跳到最新话）。
 */
function orderChapters(entries: [string, string][]): [string, string][] {
  const nums = entries
    .map(([, title]) => chapterNumber(title))
    .filter((n): n is number => n != null);
  if (nums.length < 2) return entries;
  let asc = 0, desc = 0;
  for (let i = 1; i < nums.length; i++) {
    if (nums[i] > nums[i - 1]) asc++;
    else if (nums[i] < nums[i - 1]) desc++;
  }
  return desc > asc ? [...entries].reverse() : entries;
}

export function adaptSource(stored: StoredSource): MangaSource {
  const id = `venera:${stored.key}`;
  // 短 TTL 缓存：详情+章节并发去重，但「刷新详情」过一会儿要能拿到新章节，
  // 旧实现永久缓存，刷新按钮点了等于没点。
  let infoCache: { mangaId: string; promise: Promise<AnyObj>; at: number } | null = null;
  const loadInfo = (mangaId: string): Promise<AnyObj> => {
    if (infoCache?.mangaId === mangaId && Date.now() - infoCache.at < 20000) {
      return infoCache.promise;
    }
    const inst = instance(stored);
    if (typeof inst.comic?.loadInfo !== "function") {
      return Promise.reject(new Error(`源「${stored.name}」没有实现 comic.loadInfo`));
    }
    const promise = Promise.resolve(inst.comic.loadInfo(mangaId));
    infoCache = { mangaId, promise, at: Date.now() };
    promise.catch(() => { if (infoCache?.promise === promise) infoCache = null; });
    return promise;
  };
  let exploreCache: ExploreSection[] | undefined;
  return {
    id,
    name: stored.name,
    type: stored.type ?? "comic",
    get adult() { return stored.adult; },
    get explore() {
      // 延迟实例化：仅在首页/源选择器需要时才执行源代码
      if (!exploreCache) {
        try { exploreCache = buildExplore(stored, id); }
        catch (e) { console.warn(`[源:${stored.name}] explore 解析失败`, e); exploreCache = []; }
      }
      return exploreCache.length ? exploreCache : undefined;
    },
    description: `Venera 源 v${stored.version || "?"}（用户添加）`,
    // stored.url 优先是源声明的站点主页；若只是 .js 更新地址则不算原网页
    webUrl: /^https?:\/\//.test(stored.url) && !/\.js(\?|$)/.test(stored.url)
      ? stored.url
      : undefined,
    mangaWebUrl(mangaId) {
      if (/^https?:\/\//.test(mangaId)) return mangaId;
      const home = this.webUrl;
      if (home && mangaId.startsWith("/")) {
        try { return new URL(mangaId, home).href; } catch { return home; }
      }
      return home;
    },
    async search(keyword, page = 1) {
      const inst = instance(stored);
      if (keyword.trim()) {
        if (typeof inst.search?.load !== "function") throw new Error(`源「${stored.name}」不支持搜索`);
        const r = await inst.search.load(keyword.trim(), defaultOptions(inst.search.optionList), page);
        return withCoverConfigs(stored, normalizeExploreResult(id, r, "search", page).items ?? []);
      }
      const explore = Array.isArray(inst.explore) ? inst.explore[0] : null;
      if (!explore?.load) throw new Error(`源「${stored.name}」没有发现页，请输入关键词搜索`);
      const arg = explore.type === "multiPageComicList" ? page
        : explore.type === "mixed" ? page - 1 : null;
      const r = await explore.load(arg);
      const out = normalizeExploreResult(id, r, explore.type, page);
      return withCoverConfigs(stored, out.items ?? (out.parts ?? []).flatMap((part) => part.items));
    },
    async detail(mangaId) {
      const d = await loadInfo(mangaId);
      const tags: string[] = [];
      const pushTags = (v: unknown) => {
        if (Array.isArray(v)) tags.push(...v.map(String));
        else if (typeof v === "string" && v) tags.push(v);
      };
      if (d.tags instanceof Map) for (const v of d.tags.values()) pushTags(v);
      else if (Array.isArray(d.tags)) pushTags(d.tags);
      else if (d.tags && typeof d.tags === "object") for (const v of Object.values(d.tags)) pushTags(v);
      const detail: MangaDetail = {
        id: mangaId, sourceId: id, title: String(d.title ?? ""),
        coverUrl: d.cover || undefined,
        author: d.subtitle ?? d.uploader ?? undefined,
        description: d.description ?? undefined,
        tags: cleanTags(tags).slice(0, 24),
      };
      await registerCoverConfigs(stored, [detail.coverUrl]);
      return detail;
    },
    async chapters(mangaId) {
      const d = await loadInfo(mangaId);
      const ch = d.chapters;
      if (!ch) return [{ id: "", title: "全一话" }];
      // chapters 可能是 Map<id,title>，也可能是分组嵌套 Map<组名, Map<id,title>>
      const flatten = (node: AnyObj, prefix: string): [string, string][] => {
        if (Array.isArray(node)) return node.map((c: AnyObj) => [String(c.id ?? ""), prefix + String(c.title ?? "")]);
        const pairs: [string, AnyObj][] = node instanceof Map ? [...node.entries()] : Object.entries(node);
        return pairs.flatMap(([k, v]) =>
          v != null && typeof v === "object"
            ? flatten(v, `${k} · `)
            : [[String(k), prefix + String(v)]] as [string, string][]);
      };
      const entries = flatten(ch, "");
      return orderChapters(entries).map(([cid, title]): Chapter => ({ id: cid, title }));
    },
    async chapterText(chapterId, mangaId): Promise<ChapterText> {
      const inst = instance(stored);
      const fn = inst.comic?.loadChapter ?? inst.novel?.loadChapter
        ?? (stored.type === "novel" ? inst.comic?.loadEp : undefined);
      if (typeof fn !== "function") {
        throw new Error(`源「${stored.name}」没有实现 comic.loadChapter（小说正文）`);
      }
      const r = await fn.call(inst.comic ?? inst.novel, mangaId ?? "", chapterId || null);
      const paragraphs: string[] = Array.isArray(r?.paragraphs)
        ? r.paragraphs.map((x: AnyObj) => String(x).trim()).filter(Boolean)
        : typeof r?.text === "string"
          ? htmlToParagraphs(r.text)
          : typeof r === "string" ? htmlToParagraphs(r) : [];
      if (!paragraphs.length) throw new Error("正文为空，可能是源规则失效或站点改版");
      return { title: r?.title ? String(r.title) : undefined, paragraphs };
    },
    async pages(chapterId, mangaId) {
      const inst = instance(stored);
      if (typeof inst.comic?.loadEp !== "function") throw new Error(`源「${stored.name}」没有实现 comic.loadEp`);
      const r = await inst.comic.loadEp(mangaId ?? "", chapterId || null);
      const images: string[] = (Array.isArray(r?.images) ? r.images : [])
        .map((x: AnyObj) => (typeof x === "string" ? x : x?.url))
        .filter((x: unknown): x is string => typeof x === "string" && !!x);
      // 逐图调 onImageLoad：防盗链头可能逐图不同，图片改写
      // （modifyImage 脚本 / descrambleNum 条带解扰）更是逐图声明
      // （禁漫条带数按图名算），只取第一张会让其余页乱序。
      // 并发调用、单图失败只丢该图配置不拖垮整话。
      // 网页登录回填的 cookie 也带到图片请求（图床同域验证时需要），
      // 源自己给了 Cookie 头则不覆盖
      const withCookie = (url: string, headers?: Record<string, string>) => {
        const ck = cookieHeaderFor(stored, url);
        if (!ck) return headers;
        const merged = headers && Object.keys(headers)
          .some((k) => k.toLowerCase() === "cookie")
          ? headers : { ...(headers ?? {}), Cookie: ck };
        return applyWebLoginUa(merged, ck, stored.webLoginUa);
      };
      if (typeof inst.comic.onImageLoad !== "function" || !images.length) {
        return images.map((url): PageImage => ({ url, headers: withCookie(url) }));
      }
      return Promise.all(images.map(async (url): Promise<PageImage> => {
        try {
          const cfg = await inst.comic.onImageLoad(url, mangaId ?? "", chapterId || null);
          if (!cfg || typeof cfg !== "object") return { url, headers: withCookie(url) };
          const headers = withCookie(url, cfg.headers && typeof cfg.headers === "object"
            ? Object.fromEntries(
                Object.entries(cfg.headers as Record<string, unknown>)
                  .filter(([, v]) => v != null)
                  .map(([k, v]) => [k, String(v)]))
            : undefined);
          const num = Math.floor(Number(cfg.descrambleNum));
          return {
            url: typeof cfg.url === "string" && cfg.url ? cfg.url : url,
            headers: headers && Object.keys(headers).length ? headers : undefined,
            modifyImage: typeof cfg.modifyImage === "string" && cfg.modifyImage.trim()
              ? cfg.modifyImage
              : undefined,
            descrambleNum: Number.isFinite(num) && num > 1 ? num : undefined,
            // onResponse 字节变换（加密图解密）：函数随 PageImage
            // 进阅读/下载管线，在 JS 侧对原始字节执行
            onResponse: typeof cfg.onResponse === "function"
              ? cfg.onResponse
              : undefined,
          };
        } catch (e) {
          console.warn(`[源:${stored.name}] onImageLoad 失败`, e);
          return { url };
        }
      }));
    },
  };
}

/* ---------- JS 源网页登录 / 过验证（WebView cookie 回填） ---------- */

/** JS 源声明的网页登录信息：源类里写 loginUrl = "https://…"。
 *  只做字面量提取不实例化：源管理列表渲染时逐卡调用，实例化全部源太重，
 *  且 init 可能发请求。没声明返回 null（不显示入口）。 */
export function jsWebLoginInfo(
  stored: StoredSource,
): { url: string; userAgent: string; name: string } | null {
  if (stored.kind === "legado") return null;
  const url = stored.code
    .match(/\bloginUrl\s*=\s*["'`](https?:\/\/[^"'`\s]+)["'`]/)?.[1] ?? "";
  if (!url) return null;
  // userAgent 恒空：WebView 不塞源声明的桌面 UA（与安卓平台/client
  // hints 矛盾，CF 验证循环，文库真机）；用设备一致 UA 过验证，
  // 实际 UA 回传保存，带 cf_clearance 请求强制覆盖（见 makeNetwork）。
  return { url, userAgent: "", name: stored.name };
}

/** WebView 提取的 cookie 存入该 JS 源 jar：按裸域（父域）存，
 *  cookieHeaderFor 的子域匹配能覆盖 api./uploads. 等子域请求与图片。 */
export function setJsWebCookies(
  stored: StoredSource, url: string, cookie: string, webLoginUa?: string,
): void {
  if (!cookie.trim()) return;
  if (webLoginUa?.trim()) stored.webLoginUa = webLoginUa.trim();
  let host = "";
  try { host = new URL(url).hostname; } catch { return; }
  const bare = host.replace(/^www\./, "");
  for (const domain of new Set([bare, host])) {
    const list = stored.cookies[domain] ?? (stored.cookies[domain] = []);
    for (const part of cookie.split(";")) {
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      const name = part.slice(0, eq).trim();
      const value = part.slice(eq + 1).trim();
      const idx = list.findIndex((c) => c.name === name);
      if (idx >= 0) list[idx].value = value;
      else list.push({ name, value, domain });
    }
  }
  persist(stored);
}

/** 该 JS 源登录域下是否已有 cookie（卡片「已登录」徽标用） */
export function jsHasWebCookies(stored: StoredSource): boolean {
  const info = jsWebLoginInfo(stored);
  if (!info) return false;
  return cookieHeaderFor(stored, info.url).length > 0;
}

/** 清除该 JS 源登录域（含子域）cookie，不动其他域的源自有 cookie */
export function clearJsWebCookies(stored: StoredSource): void {
  const info = jsWebLoginInfo(stored);
  if (!info) return;
  let bare = "";
  try { bare = new URL(info.url).hostname.replace(/^www\./, ""); } catch { return; }
  for (const domain of Object.keys(stored.cookies)) {
    const d = domain.replace(/^\./, "");
    if (d === bare || d.endsWith(`.${bare}`)) delete stored.cookies[domain];
  }
  delete stored.webLoginUa;
  persist(stored);
}

export function customSources(): MangaSource[] {
  // 适配器也缓存：adaptSource 闭包里有 loadInfo/explore 缓存，
  // 每次重建等于把这些缓存全丢掉，详情/章节会重复请求源站。
  // 只在启用集合/名称/版本变化时重建；saveData/cookie 落盘不失效，
  // 否则源请求中途写 cookie 就会把 loadInfo 缓存冲掉。
  const enabled = loadStoredSources().filter((s) => s.enabled);
  const codeTag = (code: string) => {
    let h = 0;
    for (let i = 0; i < code.length; i += 97) h = (h * 31 + code.charCodeAt(i)) | 0;
    return `${code.length}:${h}`;
  };
  const signature = enabled
    .map((s) => `${s.key}@${s.version}:${s.name}:${codeTag(s.code)}`)
    .join("|");
  if (!adaptedCache || signature !== adaptedSignature) {
    adaptedSignature = signature;
    adaptedCache = enabled.map((s) => {
      if (s.kind === "legado") {
        const json = parseLegadoJson(s.code);
        if (json) return adaptLegadoSource(s.key, json);
      }
      return adaptSource(s);
    });
  }
  return adaptedCache;
}
