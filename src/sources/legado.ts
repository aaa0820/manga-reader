/**
 * Legado「阅读」书源兼容层（子集）。
 *
 * 借鉴 gedoor/legado 的书源 JSON 格式：bookSourceName/bookSourceUrl/
 * bookSourceType(0=文本)/searchUrl({{key}}/{{page}})/exploreUrl/
 * ruleSearch/ruleExplore{bookList,name,author,bookUrl,coverUrl,kind,
 * lastChapter,intro}/ruleBookInfo{name,author,coverUrl,intro,kind,
 * lastChapter,tocUrl}/ruleToc{chapterList,chapterName,chapterUrl,
 * nextTocUrl,isVolume}/ruleContent{content,nextContentUrl,replaceRegex}，
 * 这样现成 Legado 书源 JSON 可直接导入当小说源用。
 *
 * 规则语法支持（常用子集）：
 * - Default（JSoup 式）：class.x.0@tag.a@text、id.x@href、text.关键词、
 *   children、索引 0/-1、!排除、列表前 - 倒置，尾段 text/ownText/
 *   textNodes/html/all/href/src/任意属性名
 * - @css: 选择器@提取；@XPath: 或 // 开头（document.evaluate）
 * - @Json: 或 $. 开头 JSONPath（$.a.b[0]、$..x、[*]）
 * - :正则 AllInOne 列表（字段用 $1 取组）；##正则##替换 净化
 * - || 第一个有值、&& 合并、%% 交错；@js:/<js>/{{js}}（result/baseUrl/
 *   java.ajax/getString/getStringList/getElements、key/page）
 * - URL 后缀 ,{"method":"POST","body":...,"headers":...}；<a,b> 分页段
 * 不支持：webView 加载、登录 UI、charset 转码（宿主已按 UTF-8 解码，
 * GBK 站可能乱码）、java 的 Android 专有方法。只导入可信书源。
 */
import { httpRequest } from "../platform";
import type {
  Chapter, ChapterText, ExploreSection, MangaDetail, MangaSource, MangaSummary,
} from "../types";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = any;

export interface LegadoSourceJson {
  bookSourceName: string;
  bookSourceUrl: string;
  bookSourceType?: number;
  bookSourceGroup?: string;
  bookSourceComment?: string;
  header?: string;
  searchUrl?: string;
  /** 字符串（多行/&&/JSON 数组）或少数源直接写的数组 */
  exploreUrl?: string | AnyObj[];
  ruleSearch?: AnyObj;
  ruleExplore?: AnyObj;
  ruleBookInfo?: AnyObj;
  ruleToc?: AnyObj;
  ruleContent?: AnyObj;
  jsLib?: string;
  enabledExplore?: boolean;
}

/** 判断一段文本是不是 Legado 书源 JSON（单个对象或数组取第一个文本源） */
export function parseLegadoJson(code: string): LegadoSourceJson | null {
  const t = code.trim();
  if (!t.startsWith("{") && !t.startsWith("[")) return null;
  try {
    const parsed = JSON.parse(t) as AnyObj;
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const hit = list.find(
      (x) => x && typeof x.bookSourceName === "string" && typeof x.bookSourceUrl === "string",
    );
    return hit ?? null;
  } catch {
    return null;
  }
}

/* ---------- 规则引擎 ---------- */

interface Ctx {
  /** HTML 上下文（Document 或 Element） */
  node?: Node;
  /** JSON 上下文 */
  json?: AnyObj;
  /** 原始响应文本（正则/JS 用） */
  raw?: string;
  baseUrl: string;
  key?: string;
  page?: number;
  java: AnyObj;
  jsLib?: string;
}

const EXTRACTS = new Set([
  "text", "ownText", "textNodes", "html", "all", "href", "src",
]);

function extractFrom(el: Element, what: string, baseUrl: string): string {
  switch (what) {
    case "text": return (el.textContent ?? "").trim();
    case "ownText":
      return [...el.childNodes]
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent ?? "").join("").trim();
    case "textNodes":
      return [...el.childNodes]
        .filter((n) => n.nodeType === 3)
        .map((n) => (n.textContent ?? "").trim()).filter(Boolean).join("\n");
    case "html": return el.innerHTML;
    case "all": return el.outerHTML;
    case "href": case "src": {
      const v = el.getAttribute(what) ?? "";
      try { return v ? new URL(v, baseUrl).href : ""; } catch { return v; }
    }
    default: {
      const v = el.getAttribute(what) ?? "";
      if (/url|href|src/i.test(what) && v) {
        try { return new URL(v, baseUrl).href; } catch { return v; }
      }
      return v;
    }
  }
}

/** Default 规则一段：class.name.index / tag.name.!0:2 / text.词 / children */
function defaultSegment(nodes: Element[], seg: string): Element[] {
  if (seg === "children") return nodes.flatMap((n) => [...n.children]);
  const parts = seg.split(".");
  const type = parts[0];
  const name = parts[1] ?? "";
  const pos = parts.slice(2).join(".");
  let found: Element[] = [];
  for (const n of nodes) {
    if (type === "class") found.push(...n.getElementsByClassName(name));
    else if (type === "id") {
      const el = (n as AnyObj).getElementById?.(name)
        ?? n.querySelector?.(`#${CSS.escape(name)}`);
      if (el) found.push(el);
      if ((n as Element).id === name) found.push(n as Element);
    } else if (type === "tag") found.push(...n.getElementsByTagName(name));
    else if (type === "text") {
      const kw = parts.slice(1).join(".");
      found.push(...[...n.querySelectorAll("*")].filter(
        (e) => e.children.length === 0 && (e.textContent ?? "").includes(kw)));
    }
  }
  found = [...new Set(found)];
  if (!pos) return found;
  if (pos.startsWith("!")) {
    const drop = new Set(pos.slice(1).split(":").map((x) => {
      const i = parseInt(x, 10);
      return i < 0 ? found.length + i : i;
    }));
    return found.filter((_, i) => !drop.has(i));
  }
  const idx = pos.split(":").map((x) => parseInt(x, 10)).filter((x) => !Number.isNaN(x));
  return idx.map((i) => found[i < 0 ? found.length + i : i]).filter(Boolean);
}

/** JSONPath 子集：$.a.b[0].c / $..x / [*] / ['a'] */
function jsonPath(data: AnyObj, path: string): AnyObj[] {
  let cur: AnyObj[] = [data];
  const tokens = path.replace(/^\$/, "").match(/\.\.[\w$]+|\.[\w$]+|\[[^\]]*\]/g) ?? [];
  for (const tok of tokens) {
    const next: AnyObj[] = [];
    if (tok.startsWith("..")) {
      const key = tok.slice(2);
      const walk = (v: AnyObj) => {
        if (v && typeof v === "object") {
          if (key in v) next.push(v[key]);
          for (const x of Object.values(v)) walk(x);
        }
      };
      cur.forEach(walk);
    } else if (tok.startsWith(".")) {
      const key = tok.slice(1);
      for (const v of cur) {
        if (Array.isArray(v)) v.forEach((x) => x?.[key] !== undefined && next.push(x[key]));
        else if (v?.[key] !== undefined) next.push(v[key]);
      }
    } else {
      const inner = tok.slice(1, -1).trim();
      for (const v of cur) {
        if (inner === "*") {
          if (Array.isArray(v)) next.push(...v);
          else if (v && typeof v === "object") next.push(...Object.values(v));
        } else if (/^-?\d+$/.test(inner)) {
          const i = parseInt(inner, 10);
          const hit = Array.isArray(v) ? v[i < 0 ? v.length + i : i] : undefined;
          if (hit !== undefined) next.push(hit);
        } else {
          const key = inner.replace(/^['"]|['"]$/g, "");
          if (v?.[key] !== undefined) next.push(v[key]);
        }
      }
    }
    cur = next;
  }
  return cur;
}

async function runJs(code: string, ctx: Ctx, result: AnyObj): Promise<AnyObj> {
  const body = `${ctx.jsLib ?? ""}\n${code}`;
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const fn = new Function(
    "result", "baseUrl", "java", "key", "page", "book", "source",
    `"use strict"; return (async () => { ${body.includes("return") ? body : `return (${body})`} })();`,
  );
  return fn(result, ctx.baseUrl, ctx.java, ctx.key ?? "", ctx.page ?? 1, {}, {});
}

/** 拆 ##正则##替换（净化），返回 [主规则, 正则?, 替换?] */
function splitReplace(rule: string): [string, string?, string?] {
  const i = rule.indexOf("##");
  if (i < 0) return [rule];
  const rest = rule.slice(i + 2);
  const j = rest.indexOf("##");
  return j < 0
    ? [rule.slice(0, i), rest, ""]
    : [rule.slice(0, i), rest.slice(0, j), rest.slice(j + 2)];
}

function applyReplace(value: string, re?: string, rep?: string): string {
  if (!re) return value;
  try { return value.replace(new RegExp(re, "g"), rep ?? ""); }
  catch { return value; }
}

/** 顶层拆连接符（不在 {{}} 里） */
function splitConnector(rule: string): { op: string; parts: string[] } | null {
  for (const op of ["||", "&&", "%%"]) {
    if (!rule.includes(op)) continue;
    const parts: string[] = [];
    let depth = 0, cur = "";
    for (let i = 0; i < rule.length; i++) {
      if (rule.startsWith("{{", i)) depth++;
      if (rule.startsWith("}}", i)) depth--;
      if (depth === 0 && rule.startsWith(op, i)) {
        parts.push(cur); cur = ""; i += op.length - 1; continue;
      }
      cur += rule[i];
    }
    parts.push(cur);
    if (parts.length > 1) return { op, parts: parts.map((p) => p.trim()) };
  }
  return null;
}

/**
 * 执行一条规则，返回字符串列表（列表规则返回元素时转 outerHTML 占位，
 * 元素列表走 getElements）。
 */
async function evalRuleList(rule: string, ctx: Ctx): Promise<string[]> {
  rule = (rule ?? "").trim();
  if (!rule) return [];
  // {{js}} 模板：整段或内嵌
  if (rule.includes("{{")) {
    const out = await renderTemplate(rule, ctx);
    return out ? [out] : [];
  }
  const conn = splitConnector(rule);
  if (conn) {
    const lists: string[][] = [];
    for (const part of conn.parts) {
      const r = await evalRuleList(part, ctx);
      if (conn.op === "||" && r.some((x) => x.trim())) return r;
      lists.push(r);
    }
    if (conn.op === "||") return [];
    if (conn.op === "&&") return lists.flat();
    const out: string[] = []; // %%
    for (let i = 0; lists.some((l) => i < l.length); i++) {
      for (const l of lists) if (i < l.length) out.push(l[i]);
    }
    return out;
  }
  const [main, re, rep] = splitReplace(rule);
  const finish = (vals: string[]) => vals.map((v) => applyReplace(v, re, rep));
  // JS
  const jsMatch = main.match(/^@js:([\s\S]*)$/i) ?? main.match(/^<js>([\s\S]*)<\/js>$/i);
  if (jsMatch) {
    const r = await runJs(jsMatch[1], ctx, ctx.raw ?? "");
    return finish((Array.isArray(r) ? r : [r]).map((x) => String(x ?? "")));
  }
  // 尾随 @js:
  const tailJs = main.match(/^([\s\S]+?)@js:([\s\S]*)$/i);
  if (tailJs && !/^@/.test(tailJs[1])) {
    const base = await evalRuleList(tailJs[1], ctx);
    const r = await runJs(tailJs[2], ctx, base[0] ?? "");
    return finish((Array.isArray(r) ? r : [r]).map((x) => String(x ?? "")));
  }
  // JSONPath
  if (/^@json:/i.test(main) || main.startsWith("$.")) {
    const path = main.replace(/^@json:/i, "");
    return finish(jsonPath(ctx.json, path).map((v) =>
      typeof v === "string" ? v : v == null ? "" : JSON.stringify(v)));
  }
  // AllInOne 正则组引用 $1（列表元素上下文）
  if (/^\$?\d+$/.test(main) && Array.isArray(ctx.json)) {
    const v = ctx.json[parseInt(main.replace("$", ""), 10)];
    return finish(v != null ? [String(v)] : []);
  }
  // XPath
  if (/^@xpath:/i.test(main) || main.startsWith("//") || main.startsWith(".//")) {
    const expr = main.replace(/^@xpath:/i, "");
    const doc = ctx.node?.ownerDocument ?? (ctx.node as Document);
    if (!doc?.evaluate) return [];
    try {
      const res = doc.evaluate(expr, ctx.node ?? doc, null,
        XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      const out: string[] = [];
      for (let i = 0; i < res.snapshotLength; i++) {
        const n = res.snapshotItem(i);
        out.push(n?.nodeType === 2 ? (n as Attr).value
          : n?.nodeType === 1 ? extractFrom(n as Element, "text", ctx.baseUrl)
            : (n?.textContent ?? ""));
      }
      return finish(out);
    } catch { return []; }
  }
  // CSS
  if (/^@css:/i.test(main)) {
    const body = main.replace(/^@css:/i, "");
    const at = body.lastIndexOf("@");
    const sel = at > 0 ? body.slice(0, at) : body;
    const what = at > 0 ? body.slice(at + 1) : "text";
    const root = (ctx.node as Element) ?? document;
    const els = [...root.querySelectorAll(sel)];
    return finish(els.map((el) => extractFrom(el, what, ctx.baseUrl)));
  }
  // Default
  const reverse = main.startsWith("-");
  const segs = (reverse ? main.slice(1) : main).replace(/^@@/, "").split("@").filter(Boolean);
  if (!segs.length) return [];
  let extract = "text";
  if (!segs[segs.length - 1].includes(".")) extract = segs.pop()!;
  let nodes: Element[] = ctx.node
    ? [ctx.node as Element]
    : [];
  if (ctx.node?.nodeType === 9) nodes = [(ctx.node as Document).documentElement];
  for (const seg of segs) nodes = defaultSegment(nodes, seg);
  if (reverse) nodes.reverse();
  return finish(nodes.map((el) => extractFrom(el, extract, ctx.baseUrl)));
}

/** 列表规则：返回元素/JSON 对象/正则匹配组数组 */
async function evalElements(rule: string, ctx: Ctx): Promise<Ctx[]> {
  rule = (rule ?? "").trim();
  if (!rule) return [];
  const conn = splitConnector(rule);
  if (conn && conn.op !== "||") {
    const lists: Ctx[][] = [];
    for (const part of conn.parts) lists.push(await evalElements(part, ctx));
    if (conn.op === "&&") return lists.flat();
    const out: Ctx[] = [];
    for (let i = 0; lists.some((l) => i < l.length); i++) {
      for (const l of lists) if (i < l.length) out.push(l[i]);
    }
    return out;
  }
  if (conn?.op === "||") {
    for (const part of conn.parts) {
      const r = await evalElements(part, ctx);
      if (r.length) return r;
    }
    return [];
  }
  const [main] = splitReplace(rule);
  // AllInOne 正则
  if (main.startsWith(":")) {
    const reverse = main.startsWith(":-");
    const pattern = main.slice(reverse ? 2 : 1);
    try {
      const matches = [...(ctx.raw ?? "").matchAll(new RegExp(pattern, "g"))]
        .map((m) => ({ ...ctx, json: [...m], raw: m[0] }));
      return reverse ? matches.reverse() : matches;
    } catch { return []; }
  }
  if (/^@json:/i.test(main) || main.startsWith("$.")) {
    const vals = jsonPath(ctx.json, main.replace(/^@json:/i, ""));
    const flat = vals.length === 1 && Array.isArray(vals[0]) ? vals[0] : vals;
    return flat.map((v) => ({ ...ctx, json: v, raw: typeof v === "string" ? v : JSON.stringify(v) }));
  }
  if (/^@xpath:/i.test(main) || main.startsWith("//") || main.startsWith(".//")) {
    const expr = main.replace(/^@xpath:/i, "");
    const doc = ctx.node?.ownerDocument ?? (ctx.node as Document);
    if (!doc?.evaluate) return [];
    try {
      const res = doc.evaluate(expr, ctx.node ?? doc, null,
        XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      const out: Ctx[] = [];
      for (let i = 0; i < res.snapshotLength; i++) {
        const n = res.snapshotItem(i);
        if (n) out.push({ ...ctx, node: n });
      }
      return out;
    } catch { return []; }
  }
  if (/^@css:/i.test(main)) {
    const sel = main.replace(/^@css:/i, "").replace(/@[a-zA-Z]+$/, "");
    const root = (ctx.node as Element) ?? document;
    return [...root.querySelectorAll(sel)].map((el) => ({ ...ctx, node: el }));
  }
  // Default
  const reverse = main.startsWith("-");
  const segs = (reverse ? main.slice(1) : main).replace(/^@@/, "").split("@").filter(Boolean);
  if (segs.length && !segs[segs.length - 1].includes(".")) segs.pop();
  let nodes: Element[] = ctx.node ? [ctx.node as Element] : [];
  if (ctx.node?.nodeType === 9) nodes = [(ctx.node as Document).documentElement];
  for (const seg of segs) nodes = defaultSegment(nodes, seg);
  if (reverse) nodes.reverse();
  return nodes.map((el) => ({ ...ctx, node: el }));
}

async function getString(rule: string | undefined, ctx: Ctx): Promise<string> {
  if (!rule) return "";
  // 字段规则可能只是属性名（text/href/src）作用于当前元素
  if (EXTRACTS.has(rule.trim()) && ctx.node?.nodeType === 1) {
    return extractFrom(ctx.node as Element, rule.trim(), ctx.baseUrl);
  }
  // JSON 对象字段直取（ruleSearch 在 JSON 源里常写裸字段名）
  if (ctx.json && typeof ctx.json === "object" && !Array.isArray(ctx.json)
    && /^[a-zA-Z_][\w]*$/.test(rule.trim()) && rule.trim() in ctx.json) {
    return String(ctx.json[rule.trim()] ?? "");
  }
  const vals = await evalRuleList(rule, ctx);
  return (vals.find((v) => v.trim()) ?? "").trim();
}

/** {{key}}/{{page}}/{{js}} 模板渲染 */
async function renderTemplate(tpl: string, ctx: Ctx): Promise<string> {
  let out = "";
  let rest = tpl;
  for (;;) {
    const m = rest.match(/\{\{([\s\S]*?)\}\}/);
    if (!m || m.index === undefined) return out + rest;
    out += rest.slice(0, m.index);
    const expr = m[1].trim();
    if (expr === "key") out += encodeURIComponent(ctx.key ?? "");
    else if (expr === "page") out += String(ctx.page ?? 1);
    else {
      const r = await runJs(expr, ctx, ctx.raw ?? "");
      out += String(r ?? "");
    }
    rest = rest.slice(m.index + m[0].length);
  }
}

/* ---------- 请求 ---------- */

async function parseHeader(
  header: string | undefined, ctx: Ctx, source: LegadoSourceJson,
): Promise<Record<string, string>> {
  if (!header) return {};
  try {
    let text = header.trim();
    // @js:/<js> 形式的 header（幻梦等）：执行后应返回 JSON 字符串或对象
    const js = text.match(/^@js:([\s\S]*)$/i) ?? text.match(/^<js>([\s\S]*)<\/js>$/i);
    if (js) {
      const r = await runJs(js[1], { ...ctx, baseUrl: source.bookSourceUrl }, "");
      text = typeof r === "string" ? r : JSON.stringify(r ?? {});
    }
    const obj = JSON.parse(text) as AnyObj;
    return Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [k, String(v)]));
  } catch { return {}; }
}

/** Legado URL：模板 + 可选 ,{method,body,headers} 后缀 + <a,b> 分页段 */
async function resolveUrl(
  tpl: string, ctx: Ctx, source: LegadoSourceJson,
): Promise<{ url: string; method: string; body?: string; headers: Record<string, string> }> {
  let s = tpl.trim();
  // <第一页,后续页> 段
  s = s.replace(/<([^,<>]*),([^<>]*)>/g, (_, a, b) => ((ctx.page ?? 1) <= 1 ? a : b));
  let method = "GET", body: string | undefined;
  let headers = { ...(await parseHeader(source.header, ctx, source)) };
  const optAt = s.indexOf(",{");
  if (optAt > 0) {
    try {
      const opt = JSON.parse(s.slice(optAt + 1)) as AnyObj;
      s = s.slice(0, optAt);
      if (opt.method) method = String(opt.method).toUpperCase();
      if (opt.body != null) body = String(opt.body);
      if (opt.headers) {
        headers = {
          ...headers,
          ...(typeof opt.headers === "string"
            ? await parseHeader(opt.headers, ctx, source) : opt.headers),
        };
      }
    } catch { /* 不是选项后缀，按普通 URL */ }
  }
  s = await renderTemplate(s, ctx);
  if (body) body = await renderTemplate(body, ctx);
  const url = new URL(s, ctx.baseUrl || source.bookSourceUrl).href;
  return { url, method, body, headers };
}

async function fetchCtx(
  tpl: string, ctx: Ctx, source: LegadoSourceJson,
): Promise<Ctx> {
  const { url, method, body, headers } = await resolveUrl(tpl, ctx, source);
  // 总超时兜底：Rust 层 GET 网络失败重试 5 次×单次超时，被 CF 拦/掐连接时
  // 不兜底会骨架屏转几分钟。35 秒没结果就报错（后台请求自行结束）。
  const r = await Promise.race([
    httpRequest(method, url, {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36",
      ...headers,
    }, body, { timeoutMs: 20000 }),
    new Promise<never>((_, reject) => setTimeout(
      () => reject(new Error(
        `请求超时（35 秒）：${url}。站点可能拦截当前网络（VPN 出口/地区），可关 VPN/换节点或换个书源重试`,
      )), 35000)),
  ]);
  if (r.status < 200 || r.status >= 400) {
    const hint = r.status === 403
      ? "。站点拦截当前网络（常见于 Cloudflare 拦 VPN 出口），可关 VPN/换节点或换个书源"
      : "";
    throw new Error(`请求失败（HTTP ${r.status}）：${url}${hint}`);
  }
  return makeCtx(r.body, url, ctx, source);
}

function makeCtx(body: string, baseUrl: string, parent: Partial<Ctx>, source: LegadoSourceJson): Ctx {
  const ctx: Ctx = {
    baseUrl, raw: body, key: parent.key, page: parent.page,
    jsLib: source.jsLib, java: null as AnyObj,
  };
  const trimmed = body.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try { ctx.json = JSON.parse(trimmed); } catch { /* 当 HTML */ }
  }
  if (ctx.json === undefined) {
    ctx.node = new DOMParser().parseFromString(body, "text/html");
  }
  ctx.java = {
    ajax: async (url: string) => {
      const c = await fetchCtx(url, ctx, source);
      return c.raw ?? "";
    },
    getString: (rule: string) => getString(rule, ctx),
    getStringList: (rule: string) => evalRuleList(rule, ctx),
    getElements: (rule: string) => evalElements(rule, ctx),
    base64Encode: (s: string) => btoa(unescape(encodeURIComponent(s))),
    base64Decode: (s: string) => decodeURIComponent(escape(atob(s))),
    md5Encode: (s: string) => s, // 宿主无同步 MD5，占位返回原文（见文件头说明）
    timeFormat: (ts: number) => new Date(ts).toISOString().slice(0, 16).replace("T", " "),
    put: () => {}, get: () => "",
  };
  return ctx;
}

function absUrl(v: string, base: string): string {
  if (!v) return "";
  try { return new URL(v, base).href; } catch { return v; }
}

async function bookList(
  rule: AnyObj, ctx: Ctx, sourceId: string,
): Promise<MangaSummary[]> {
  const items = await evalElements(rule?.bookList ?? "", ctx);
  const out: MangaSummary[] = [];
  for (const item of items) {
    const title = await getString(rule.name, item);
    const bookUrl = absUrl(await getString(rule.bookUrl, item), item.baseUrl);
    if (!title || !bookUrl) continue;
    const author = await getString(rule.author, item);
    const kind = await getString(rule.kind, item);
    const last = await getString(rule.lastChapter, item);
    out.push({
      id: bookUrl, sourceId, title,
      coverUrl: absUrl(await getString(rule.coverUrl, item), item.baseUrl) || undefined,
      author: author || undefined,
      status: [kind, last].filter(Boolean).join(" · ") || undefined,
      tags: kind ? kind.split(/[,，、\s]+/).filter(Boolean) : undefined,
    });
  }
  return out;
}

/** 正文 HTML/文本 → 段落：<br>/<p> 分段，去标签实体，滤广告行 */
export function htmlToParagraphs(html: string): string[] {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<\/(p|div|li|h\d)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  const doc = new DOMParser().parseFromString(text, "text/html");
  const decoded = doc.documentElement.textContent ?? text;
  return decoded
    .split(/\n+/)
    .map((p) => p.replace(/[\u00a0\u3000]/g, " ").trim())
    .filter((p) => p && !/^(请记住|本站|最新章节|手机阅读|一秒记住|天才一秒|笔趣阁|www\.|https?:\/\/)/.test(p));
}

export interface ExploreEntry { title: string; url: string }

/** 清理一条 explore URL：去包裹的引号/括号/尾逗号、反转义 \/（保留 {{page}} 与 ,{选项} 后缀） */
function cleanExploreUrl(raw: string): string {
  let u = (raw ?? "").trim().replace(/\\\//g, "/");
  u = u.replace(/^[[{("'\s]+/, "").replace(/[\s"',\]]+$/, "");
  // JSON 片段残留的尾 }（但 {{page}} 的 }}、,{选项} 后缀的 } 不能动）
  if (u.endsWith("}") && !u.endsWith("}}") && !/,\s*\{/.test(u)) {
    u = u.slice(0, -1).replace(/[\s"',\]]+$/, "");
  }
  return u.trim();
}

function cleanExploreTitle(raw: string): string {
  return (raw ?? "").trim().replace(/^[[{("'\s]+/, "").replace(/[\s"'\]},]+$/, "").trim();
}

/** JSON 字符串字面量反转义（容错提取 title/url 时用） */
function unescapeJsonString(s: string): string {
  try { return JSON.parse(`"${s}"`) as string; }
  catch { return s.replace(/\\\//g, "/").replace(/\\"/g, '"').replace(/\\\\/g, "\\"); }
}

/**
 * 解析 Legado exploreUrl，兼容常见写法：
 * 1) JSON 数组字符串 [{"title":"校园","url":"https://…/page/{{page}}","style":{…}}, …]
 *    （幻梦轻小说等；含空 url 的分隔标题会被过滤，style 忽略）
 * 2) 多行 标题::URL（新笔趣阁等）
 * 3) && 分隔 标题::URL&&标题::URL（URL 内的 && 不误拆：后段须像新条目）
 * 4) 单个 URL / 相对路径（标题给「发现」）；exploreUrl 直接是数组也认
 */
export function parseExploreUrl(raw: unknown): ExploreEntry[] {
  const out: ExploreEntry[] = [];
  const seen = new Set<string>();
  const push = (title: unknown, url: unknown) => {
    const u = cleanExploreUrl(typeof url === "string" ? url : "");
    if (!u || u === "[" || u === "]") return; // 空 url 是分隔标题，不是分区
    const t = cleanExploreTitle(typeof title === "string" ? title : "") || "发现";
    const k = `${t}\n${u}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ title: t, url: u });
  };
  const pushAny = (item: AnyObj) => {
    if (typeof item === "string") {
      for (const e of parseExploreUrl(item)) push(e.title, e.url);
    } else if (item && typeof item === "object") {
      push(item.title ?? item.name, item.url ?? item.href);
    }
  };

  if (Array.isArray(raw)) { raw.forEach(pushAny); return out; }
  if (raw && typeof raw === "object") { pushAny(raw); return out; }
  if (typeof raw !== "string") return out;
  const text = raw.trim();
  if (!text) return out;

  // JSON 数组/对象（可能带尾逗号等小毛病，失败走容错提取）
  if (text.startsWith("[") || text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text) as AnyObj;
      (Array.isArray(parsed) ? parsed : [parsed]).forEach(pushAny);
      if (out.length) return out;
    } catch { /* 落到容错提取 */ }
    // 容错：逐个抓 {"title": "…", "url": "…"}（两种字段顺序都认）
    const pairRe =
      /"title"\s*:\s*"((?:\\.|[^"\\])*)"\s*,\s*"url"\s*:\s*"((?:\\.|[^"\\])*)"|"url"\s*:\s*"((?:\\.|[^"\\])*)"\s*,\s*"title"\s*:\s*"((?:\\.|[^"\\])*)"/g;
    for (const m of text.matchAll(pairRe)) {
      if (m[1] !== undefined) push(unescapeJsonString(m[1]), unescapeJsonString(m[2]));
      else push(unescapeJsonString(m[4]), unescapeJsonString(m[3]));
    }
    if (out.length) return out;
    // 抓不到就别把 [ { 等碎片当 URL（旧 bug：base + "/[" 404）
    if (text.startsWith("[")) return out;
  }

  // 多行 / && 分隔的 标题::URL
  for (const lineRaw of text.split(/\r?\n/)) {
    const line = lineRaw.trim();
    if (!line) continue;
    // && 拆分：后段含 :: 且 :: 前不像 URL 片段（无 / ? =）才算新条目
    const parts: string[] = [];
    for (const seg of line.split("&&")) {
      const s = seg.trim();
      if (!s) continue;
      const i = s.indexOf("::");
      const looksEntry = i > 0 && !/[\/?=]/.test(s.slice(0, i));
      if (looksEntry || !parts.length) parts.push(s);
      else parts[parts.length - 1] += `&&${s}`;
    }
    for (const part of parts) {
      const i = part.indexOf("::");
      if (i > 0 && !/^https?:$/i.test(part.slice(0, i).trim())) {
        push(part.slice(0, i), part.slice(i + 2));
      } else {
        push("发现", part);
      }
    }
  }
  return out;
}

/** 把 Legado 书源适配成 MangaSource（type=novel） */
export function adaptLegadoSource(
  storedKey: string, source: LegadoSourceJson,
): MangaSource {
  const id = `venera:${storedKey}`;
  const base: Partial<Ctx> = {};
  let infoCache: { url: string; at: number; ctx: Promise<Ctx> } | null = null;
  const bookCtx = (mangaId: string): Promise<Ctx> => {
    if (infoCache?.url === mangaId && Date.now() - infoCache.at < 20000) {
      return infoCache.ctx;
    }
    const ctx = fetchCtx(mangaId, { ...base, baseUrl: source.bookSourceUrl } as Ctx, source);
    infoCache = { url: mangaId, at: Date.now(), ctx };
    ctx.catch(() => { if (infoCache?.ctx === ctx) infoCache = null; });
    return ctx;
  };
  const explore: ExploreSection[] = [];
  if (source.exploreUrl && source.ruleExplore?.bookList) {
    // exploreUrl：JSON 数组 / 多行标题::URL / && 分隔，见 parseExploreUrl
    for (const e of parseExploreUrl(source.exploreUrl).slice(0, 100)) {
      explore.push({
        title: e.title,
        async load(page) {
          const ctx = await fetchCtx(e.url,
            { ...base, baseUrl: source.bookSourceUrl, page } as Ctx, source);
          const items = await bookList(source.ruleExplore, ctx, id);
          return { items, hasMore: items.length > 0 && e.url.includes("{{page}}") };
        },
      });
    }
  }
  return {
    id,
    name: source.bookSourceName,
    description: source.bookSourceComment || "Legado 书源（用户导入）",
    type: "novel",
    webUrl: source.bookSourceUrl,
    mangaWebUrl: (mangaId) => (/^https?:\/\//.test(mangaId) ? mangaId : source.bookSourceUrl),
    explore: explore.length ? explore : undefined,
    async search(keyword, page = 1) {
      if (!keyword.trim()) {
        if (!explore.length) throw new Error(`书源「${source.bookSourceName}」没有发现页，请输入关键词搜索`);
        return (await explore[0].load(page)).items ?? [];
      }
      if (!source.searchUrl || !source.ruleSearch?.bookList) {
        throw new Error(`书源「${source.bookSourceName}」没有搜索规则`);
      }
      const ctx = await fetchCtx(source.searchUrl,
        { ...base, baseUrl: source.bookSourceUrl, key: keyword.trim(), page } as Ctx, source);
      return bookList(source.ruleSearch, ctx, id);
    },
    async detail(mangaId) {
      const ctx = await bookCtx(mangaId);
      const rule = source.ruleBookInfo ?? {};
      const kind = await getString(rule.kind, ctx);
      const detail: MangaDetail = {
        id: mangaId, sourceId: id,
        title: (await getString(rule.name, ctx)) || "未知书名",
        coverUrl: absUrl(await getString(rule.coverUrl, ctx), ctx.baseUrl) || undefined,
        author: (await getString(rule.author, ctx)) || undefined,
        description: (await getString(rule.intro, ctx)) || undefined,
        tags: kind ? kind.split(/[,，、\s]+/).filter(Boolean) : undefined,
      };
      return detail;
    },
    async chapters(mangaId) {
      const rule = source.ruleToc ?? {};
      if (!rule.chapterList) throw new Error(`书源「${source.bookSourceName}」没有目录规则`);
      let ctx = await bookCtx(mangaId);
      const tocUrl = await getString(source.ruleBookInfo?.tocUrl, ctx);
      if (tocUrl && absUrl(tocUrl, ctx.baseUrl) !== mangaId) {
        ctx = await fetchCtx(tocUrl, ctx, source);
      }
      const out: Chapter[] = [];
      const seen = new Set<string>();
      for (let guard = 0; guard < 20; guard++) {
        const items = await evalElements(rule.chapterList, ctx);
        for (const item of items) {
          const title = await getString(rule.chapterName, item);
          const url = absUrl(await getString(rule.chapterUrl, item), item.baseUrl);
          if (!title || !url || seen.has(url)) continue;
          seen.add(url);
          out.push({ id: url, title });
        }
        const next = rule.nextTocUrl ? await getString(rule.nextTocUrl, ctx) : "";
        if (!next || seen.has(`toc:${next}`)) break;
        seen.add(`toc:${next}`);
        ctx = await fetchCtx(next, ctx, source);
      }
      return out;
    },
    async pages() {
      throw new Error("小说源没有图片页，请用小说阅读器打开");
    },
    async chapterText(chapterId): Promise<ChapterText> {
      const rule = source.ruleContent ?? {};
      if (!rule.content) throw new Error(`书源「${source.bookSourceName}」没有正文规则`);
      const paragraphs: string[] = [];
      let url = chapterId;
      const seen = new Set<string>();
      for (let guard = 0; guard < 10 && url && !seen.has(url); guard++) {
        seen.add(url);
        const ctx = await fetchCtx(url,
          { ...base, baseUrl: source.bookSourceUrl } as Ctx, source);
        let content = await getString(rule.content, ctx);
        if (rule.replaceRegex) {
          const [re, rep] = String(rule.replaceRegex).split("##");
          content = applyReplace(content, re, rep ?? "");
        }
        paragraphs.push(...htmlToParagraphs(content));
        const next = rule.nextContentUrl
          ? absUrl(await getString(rule.nextContentUrl, ctx), ctx.baseUrl)
          : "";
        // 下一页与下一章同形时靠 URL 与当前章比对：同章分页通常带 _2 后缀
        url = next && next !== chapterId && /[_-]\d+(\.html)?$/.test(next) ? next : "";
      }
      if (!paragraphs.length) throw new Error("正文为空，可能是源规则失效或站点改版");
      return { paragraphs };
    },
  };
}
