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
 *   key/page/book/chapter/source/cookie/cache/title/src、java.* 常用方法）
 * - jsLib 两种格式：直接 JS 代码，或 JSON Map URL 映射
 *   {"cheerio":"https://…/lib.js"}（自动下载并缓存，幻梦等源的 $ 就
 *   定义在这类远程库里）；另注入 cheerio/jQuery 式 $ 兜底
 *   （$(sel/result/html).find/each/text/attr/html/eq/first…、$.ajax/get/post）
 * - 列表规则（bookList/chapterList）可写 @js，返回对象数组/HTML/元素集
 * - URL 后缀 ,{"method":"POST","body":...,"headers":...,"js":...,
 *   "bodyJs":...}；<a,b> 分页段；URL 本身可写 @js 返回地址
 * 不支持：webView 加载、登录 UI、charset 转码（宿主已按 UTF-8 解码，
 * GBK 站可能乱码）、RSA/DES、java 的 Android 专有方法（调用会明确
 * 报错）。java.ajax/connect 等网络方法是异步的（返回 Promise），
 * 书源里同步用返回值的地方需 await；getString/getElements 等本地
 * 解析方法是同步的，与 Legado 一致。只导入可信书源。
 */
import { applyWebLoginUa, httpRequest, nativeHttpRequest } from "../platform";
import { registerImageConfig } from "../imageConfig";
import { cleanTags } from "../tags";
import { hashBytes, hmacBytes } from "./convert";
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
  /** 网页登录地址（Legado loginUrl）：有它才显示「网页登录」入口 */
  loginUrl?: string;
  /** 登录表单 UI 定义（Legado loginUi）：本宿主不渲染表单，统一走 WebView 登录 */
  loginUi?: string;
  enabledCookieJar?: boolean;
  /** 并发率（Legado concurrentRate）："1000"=每秒 1 次，"80/5000"=5 秒 80 次 */
  concurrentRate?: string;
}

/** 判断一段文本是不是 Legado 书源 JSON（单个对象或数组取第一个文本源） */
export function parseLegadoJson(code: string): LegadoSourceJson | null {
  return parseLegadoJsonList(code)?.sources[0] ?? null;
}

export interface LegadoImportParse {
  /** 可导入的文本书源（bookSourceType 缺省或 0） */
  sources: LegadoSourceJson[];
  /** 数组里不是书源对象/缺名称或地址的条目数 */
  invalid: number;
  /** 非文本书源（音频/图片/文件）条目数，本宿主不支持、跳过 */
  skippedType: number;
  /** 原始条目总数（单个对象为 1） */
  total: number;
}

/**
 * 解析 Legado 书源导入文本：单个对象、书源合集数组都认。
 * 此前只取数组第一条，合集粘贴/合集 URL 导入只进一个源（酷安反馈），
 * 现批量导入全部。不是书源 JSON 返回 null（交给 JS 源解析）。
 */
export function parseLegadoJsonList(code: string): LegadoImportParse | null {
  const t = code.trim();
  if (!t.startsWith("{") && !t.startsWith("[")) return null;
  let parsed: AnyObj;
  try {
    parsed = JSON.parse(t) as AnyObj;
  } catch {
    return null;
  }
  // 少数合集包一层 {data:[...]} / {sources:[...]}
  if (!Array.isArray(parsed) && parsed && typeof parsed === "object") {
    const inner = [parsed.data, parsed.sources, parsed.bookSources]
      .find((x) => Array.isArray(x) && x.some((y: AnyObj) => y?.bookSourceUrl));
    if (inner) parsed = inner;
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const sources: LegadoSourceJson[] = [];
  let invalid = 0;
  let skippedType = 0;
  for (const x of list) {
    if (!x || typeof x !== "object"
      || typeof x.bookSourceName !== "string" || !x.bookSourceName.trim()
      || typeof x.bookSourceUrl !== "string" || !x.bookSourceUrl.trim()) {
      invalid++;
      continue;
    }
    if (typeof x.bookSourceType === "number" && x.bookSourceType !== 0) {
      skippedType++;
      continue;
    }
    sources.push(x as LegadoSourceJson);
  }
  if (!sources.length && !skippedType) return null;
  return { sources, invalid, skippedType, total: list.length };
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
  /** 所属书源（source 变量 / jsLib 缓存 / cookie jar 用） */
  sourceJson?: LegadoSourceJson;
  /** book 变量（详情/目录/正文时尽量填） */
  book?: AnyObj;
  /** chapter 变量 */
  chapter?: AnyObj;
  title?: string;
  /** java.put/get + source 变量，同一书源共享 */
  vars?: Map<string, string>;
  /** cookie jar：host -> "k=v; k2=v2" */
  cookies?: Map<string, string>;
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
      // 本元素没有该属性时向祖先找：text.小说目录@href 命中的常是
      // <a><font>小说目录</font></a> 里的 font，href 在父级 a 上；
      // src 同理容忍懒加载 data-src/data-original 兜底
      let v = el.getAttribute(what) ?? "";
      if (!v && what === "src") {
        v = el.getAttribute("data-src") ?? el.getAttribute("data-original") ?? "";
      }
      for (let p = el.parentElement; !v && p; p = p.parentElement) {
        v = p.getAttribute(what) ?? "";
      }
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

/** Default 规则一段：class.name.index / tag.name.!0:2 / text.词 / children /
 *  .0 子元素索引 / 其余按 CSS 选择器（img@src、img.book-cover@src 等） */
function defaultSegment(nodes: Element[], seg: string): Element[] {
  if (seg === "children") return nodes.flatMap((n) => [...n.children]);
  // .0 / .-1 / .0:2：子元素索引（Legado children 简写，详情封面规则常用）
  if (/^\.-?\d+(:-?\d+)*$/.test(seg)) {
    const idx = seg.slice(1).split(":").map((x) => parseInt(x, 10));
    return nodes.flatMap((n) => {
      const kids = [...n.children];
      return idx.map((i) => kids[i < 0 ? kids.length + i : i]).filter(Boolean);
    });
  }
  const parts = seg.split(".");
  const type = parts[0];
  const name = parts[1] ?? "";
  const pos = parts.slice(2).join(".");
  let found: Element[] = [];
  for (const n of nodes) {
    // Jsoup getElementsByClass/ByTag 含元素自身（DOM 版不含）：
    // class.ccss@tag.td 在 td 自带 ccss 时靠自匹配才不漏
    if (type === "class") {
      if (n.classList?.contains(name)) found.push(n);
      found.push(...n.getElementsByClassName(name));
    } else if (type === "id") {
      const el = (n as AnyObj).getElementById?.(name)
        ?? n.querySelector?.(`#${CSS.escape(name)}`);
      if (el) found.push(el);
      if ((n as Element).id === name) found.push(n as Element);
    } else if (type === "tag") {
      if (n.tagName?.toLowerCase() === name.toLowerCase()) found.push(n);
      found.push(...n.getElementsByTagName(name));
    } else if (type === "text") {
      const kw = parts.slice(1).join(".");
      // Legado getElementsContainingOwnText：自身文本含关键词的元素
      const own = (e: Element) => [...e.childNodes]
        .filter((c) => c.nodeType === 3)
        .map((c) => c.textContent ?? "").join("");
      found.push(...[n, ...n.querySelectorAll("*")].filter(
        (e) => own(e).includes(kw)));
    } else {
      // 非 class/tag/id/text 前缀：Legado 按 Jsoup CSS 选择器求值
      found.push(...queryAll([n], seg));
      return [...new Set(found)];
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

/* ---------- $（cheerio/jQuery 式）与 Jsoup 式元素包装 ---------- */

function parseHtmlDoc(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

/** HTML 片段 -> 元素数组（整页则返回 [html 元素]，find 时含自身匹配） */
function htmlToElements(html: string): Element[] {
  const t = html.trim();
  if (/^<!doctype|^<html[\s>]/i.test(t)) return [parseHtmlDoc(t).documentElement];
  const tpl = document.createElement("template");
  tpl.innerHTML = t;
  const els = [...tpl.content.children];
  if (els.length) return els;
  // 纯文本/整页碎片：按整页解析取 body
  const doc = parseHtmlDoc(t);
  return doc.body ? [doc.body] : [doc.documentElement];
}

function isElementLike(v: AnyObj): boolean {
  return !!v && typeof v === "object" && v.nodeType === 1;
}

/** jQuery 扩展伪类 :eq(n)/:first/:last/:even/:odd/:contains(t) 的预处理 */
function queryAll(roots: Element[], selector: string): Element[] {
  const out: Element[] = [];
  for (const partRaw of selector.split(/,(?![^()]*\))(?![^\[]*\])/)) {
    let part = partRaw.trim();
    if (!part) continue;
    let contains: string | null = null;
    part = part.replace(/:contains\(([^)]*)\)/g, (_, t) => {
      contains = String(t).replace(/^['"]|['"]$/g, "");
      return "";
    });
    let pick: ((els: Element[]) => Element[]) | null = null;
    part = part.replace(/:(eq|lt|gt)\((-?\d+)\)/g, (_, kind, n) => {
      const i = parseInt(n, 10);
      pick = (els) => kind === "eq"
        ? [els[i < 0 ? els.length + i : i]].filter(Boolean)
        : kind === "lt" ? els.slice(0, i) : els.slice(i + 1);
      return "";
    });
    if (/:first\b/.test(part)) { pick = (els) => els.slice(0, 1); part = part.replace(/:first\b/g, ""); }
    if (/:last\b/.test(part)) { pick = (els) => els.slice(-1); part = part.replace(/:last\b/g, ""); }
    if (/:even\b/.test(part)) { pick = (els) => els.filter((_, i) => i % 2 === 0); part = part.replace(/:even\b/g, ""); }
    if (/:odd\b/.test(part)) { pick = (els) => els.filter((_, i) => i % 2 === 1); part = part.replace(/:odd\b/g, ""); }
    part = part.trim() || "*";
    let found: Element[] = [];
    for (const root of roots) {
      try {
        if (root.matches?.(part)) found.push(root);
        found.push(...root.querySelectorAll(part));
      } catch { /* 选择器不合法则该段为空 */ }
    }
    found = [...new Set(found)];
    if (contains !== null) {
      const kw = contains as string;
      found = found.filter((e) => (e.textContent ?? "").includes(kw));
    }
    if (pick) found = (pick as (els: Element[]) => Element[])(found);
    out.push(...found);
  }
  return [...new Set(out)];
}

interface DollarCollection extends Array<Element> {
  [key: string]: AnyObj;
}

function makeCollection(els: Element[], ctx: Ctx): DollarCollection {
  const coll = [...els] as DollarCollection;
  const items = [...els];
  const wrap = (list: Element[]) => makeCollection([...new Set(list)], ctx);
  const defs: Record<string, AnyObj> = {
    find: (sel: string) => wrap(queryAll(coll, sel).filter((e) => !items.includes(e))),
    filter: (sel: AnyObj) => wrap(typeof sel === "function"
      ? items.filter((el, i) => sel.call(el, i, el))
      : items.filter((el) => { try { return el.matches(sel); } catch { return false; } })),
    not: (sel: string) => wrap(items.filter((el) => { try { return !el.matches(sel); } catch { return true; } })),
    has: (sel: string) => wrap(items.filter((el) => el.querySelector(sel))),
    is: (sel: string) => items.some((el) => { try { return el.matches(sel); } catch { return false; } }),
    eq: (i: number) => wrap([coll[i < 0 ? coll.length + i : i]].filter(Boolean)),
    first: () => wrap(items.slice(0, 1)),
    last: () => wrap(items.slice(-1)),
    slice: (a: number, b?: number) => wrap(items.slice(a, b)),
    get: (i?: number) => (i === undefined ? [...coll] : coll[i < 0 ? coll.length + i : i]),
    toArray: () => [...coll],
    each: (cb: AnyObj) => {
      for (let i = 0; i < coll.length; i++) {
        if (cb.call(coll[i], i, coll[i]) === false) break;
      }
      return coll;
    },
    map: (cb: AnyObj) => {
      const r = items.map((el, i) => cb.call(el, i, el)).filter((v) => v != null);
      return r.every(isElementLike) ? wrap(r as Element[]) : r;
    },
    text: (v?: string) => {
      if (v === undefined) return items.map((e) => e.textContent ?? "").join("");
      items.forEach((e) => { e.textContent = v; });
      return coll;
    },
    html: (v?: string) => {
      if (v === undefined) return coll[0]?.innerHTML ?? null;
      items.forEach((e) => { e.innerHTML = v; });
      return coll;
    },
    attr: (name: string, v?: string) => {
      if (v === undefined) return coll[0]?.getAttribute(name) ?? undefined;
      items.forEach((e) => e.setAttribute(name, v));
      return coll;
    },
    removeAttr: (name: string) => { items.forEach((e) => e.removeAttribute(name)); return coll; },
    prop: (name: string, v?: AnyObj) => {
      if (v === undefined) return (coll[0] as AnyObj)?.[name];
      items.forEach((e) => { (e as AnyObj)[name] = v; });
      return coll;
    },
    val: (v?: string) => {
      if (v === undefined) return (coll[0] as AnyObj)?.value ?? coll[0]?.getAttribute("value") ?? "";
      items.forEach((e) => { (e as AnyObj).value = v; });
      return coll;
    },
    data: (name?: string) => {
      const ds = (coll[0] as HTMLElement)?.dataset ?? {};
      return name === undefined ? { ...ds } : ds[name];
    },
    hasClass: (c: string) => items.some((e) => e.classList.contains(c)),
    addClass: (c: string) => { items.forEach((e) => e.classList.add(...c.split(/\s+/).filter(Boolean))); return coll; },
    removeClass: (c?: string) => {
      items.forEach((e) => (c ? e.classList.remove(...c.split(/\s+/).filter(Boolean)) : e.removeAttribute("class")));
      return coll;
    },
    toggleClass: (c: string) => { items.forEach((e) => e.classList.toggle(c)); return coll; },
    children: (sel?: string) => {
      const kids = items.flatMap((e) => [...e.children]);
      return wrap(sel ? kids.filter((e) => { try { return e.matches(sel); } catch { return false; } }) : kids);
    },
    parent: (sel?: string) => wrap(items.map((e) => e.parentElement)
      .filter(Boolean)
      .filter((e) => !sel || (() => { try { return (e as Element).matches(sel); } catch { return false; } })()) as Element[]),
    parents: (sel?: string) => {
      const out: Element[] = [];
      for (const e of coll) {
        let p = e.parentElement;
        while (p) { if (!sel || p.matches(sel)) out.push(p); p = p.parentElement; }
      }
      return wrap(out);
    },
    closest: (sel: string) => wrap(items.map((e) => e.closest(sel)).filter(Boolean) as Element[]),
    next: (sel?: string) => wrap(items.map((e) => e.nextElementSibling)
      .filter(Boolean)
      .filter((e) => !sel || (e as Element).matches(sel)) as Element[]),
    prev: (sel?: string) => wrap(items.map((e) => e.previousElementSibling)
      .filter(Boolean)
      .filter((e) => !sel || (e as Element).matches(sel)) as Element[]),
    siblings: (sel?: string) => wrap(items.flatMap((e) =>
      [...(e.parentElement?.children ?? [])].filter((x) => x !== e))
      .filter((e) => !sel || e.matches(sel))),
    contents: () => wrap(items.flatMap((e) => [...e.children])),
    remove: () => { items.forEach((e) => e.remove()); return coll; },
    empty: () => { items.forEach((e) => { e.innerHTML = ""; }); return coll; },
    append: (content: AnyObj) => {
      const nodes = typeof content === "string" ? htmlToElements(content)
        : isElementLike(content) ? [content] : [...(content ?? [])];
      items.forEach((e) => nodes.forEach((n) => e.appendChild(n.cloneNode(true))));
      return coll;
    },
    prepend: (content: AnyObj) => {
      const nodes = typeof content === "string" ? htmlToElements(content)
        : isElementLike(content) ? [content] : [...(content ?? [])];
      items.forEach((e) => nodes.reverse().forEach((n) => e.prepend(n.cloneNode(true))));
      return coll;
    },
    clone: () => wrap(items.map((e) => e.cloneNode(true) as Element)),
    index: (sel?: string) => {
      if (!coll[0]) return -1;
      if (sel) return queryAll(ctxRoots(ctx), sel).indexOf(coll[0]);
      return [...(coll[0].parentElement?.children ?? [])].indexOf(coll[0]);
    },
    outerHTML: () => items.map((e) => e.outerHTML).join(""),
  };
  for (const [k, v] of Object.entries(defs)) {
    Object.defineProperty(coll, k, { value: v, enumerable: false, writable: true, configurable: true });
  }
  Object.defineProperty(coll, "__isDollar", { value: true, enumerable: false });
  return coll;
}

function ctxRoots(ctx: Ctx): Element[] {
  if (ctx.node?.nodeType === 9) return [(ctx.node as Document).documentElement];
  if (ctx.node?.nodeType === 1) return [ctx.node as Element];
  if (ctx.raw && /</.test(ctx.raw)) return htmlToElements(ctx.raw);
  return [];
}

/** 造一个绑定到 ctx 的 $（cheerio.load 返回的也是这种函数） */
function makeDollar(ctx: Ctx): AnyObj {
  const $ = (input?: AnyObj, context?: AnyObj): AnyObj => {
    if (typeof input === "function") { input($); return makeCollection([], ctx); }
    if (input == null) return makeCollection([], ctx);
    if (input.__isDollar) return input;
    if (isElementLike(input)) return makeCollection([input], ctx);
    if (input.nodeType === 9) return makeCollection([input.documentElement], ctx);
    if (Array.isArray(input)) {
      return makeCollection(input.filter(isElementLike), ctx);
    }
    if (typeof input === "string") {
      const t = input.trim();
      if (t.startsWith("<")) return makeCollection(htmlToElements(t), ctx);
      let roots = ctxRoots(ctx);
      if (context !== undefined) {
        roots = isElementLike(context) ? [context]
          : typeof context === "string" && context.trim().startsWith("<")
            ? htmlToElements(context)
            : [...($(context) as Element[])];
      }
      return makeCollection(queryAll(roots, t), ctx);
    }
    if (typeof input === "object") return makeCollection([], ctx);
    return makeCollection([], ctx);
  };
  $.load = (html: string) => {
    const doc = parseHtmlDoc(String(html ?? ""));
    return makeDollar({ ...ctx, node: doc, raw: String(html ?? "") });
  };
  $.html = (input?: AnyObj) => {
    if (input === undefined) return ctxRoots(ctx).map((e) => e.outerHTML).join("");
    return $(input).outerHTML();
  };
  $.text = (input: AnyObj) => $(input).text();
  $.parseHTML = (html: string) => htmlToElements(html);
  $.trim = (s: string) => String(s ?? "").trim();
  $.each = (obj: AnyObj, cb: AnyObj) => {
    if (Array.isArray(obj)) obj.forEach((v, i) => cb.call(v, i, v));
    else Object.entries(obj ?? {}).forEach(([k, v]) => cb.call(v, k, v));
    return obj;
  };
  $.map = (obj: AnyObj, cb: AnyObj) =>
    (Array.isArray(obj) ? obj : Object.values(obj ?? {}))
      .map((v, i) => cb.call(v, v, i)).filter((v) => v != null);
  $.extend = (...args: AnyObj[]) => Object.assign({}, ...args.filter((a) => a && typeof a === "object"));
  $.isArray = Array.isArray;
  $.parseJSON = (s: string) => JSON.parse(s);
  $.param = (obj: AnyObj) => new URLSearchParams(
    Object.entries(obj ?? {}).map(([k, v]) => [k, String(v)]),
  ).toString();
  // $.ajax/get/post：异步（Promise + success/error 回调都支持）
  const ajax = (opts: AnyObj, maybeCb?: AnyObj) => {
    const o = typeof opts === "string" ? { url: opts, success: maybeCb } : (opts ?? {});
    const explicitMethod = o.type ?? o.method;
    const method = String(explicitMethod ?? "GET").toUpperCase();
    let url = String(o.url ?? "");
    const contentType = typeof o.contentType === "string" ? o.contentType : undefined;
    let body: string | undefined;
    if (o.data != null) {
      // jQuery 语义：GET/HEAD 把 data 拼进 query，其余方法把 data 作请求体
      // （对象默认表单编码，contentType 含 json 时 JSON 序列化，字符串原样）。
      // 旧实现 POST 只算了 dataStr 却从不发送，登录/搜索类 POST 源会静默丢参数。
      if (method === "GET" || method === "HEAD") {
        const dataStr = typeof o.data === "string" ? o.data : $.param(o.data);
        if (dataStr) url += (url.includes("?") ? "&" : "?") + dataStr;
      } else if (typeof o.data === "string") {
        body = o.data;
      } else if (contentType?.includes("json")) {
        body = JSON.stringify(o.data);
      } else {
        body = $.param(o.data);
      }
    }
    const headers: Record<string, string> = { ...(o.headers ?? {}) };
    if (body !== undefined && o.contentType !== false &&
        !Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
      headers["Content-Type"] = contentType ?? "application/x-www-form-urlencoded; charset=UTF-8";
    }
    const p = (async () => {
      const r = await fetchRaw(
        url, ctx,
        ctx.sourceJson ?? { bookSourceName: "", bookSourceUrl: ctx.baseUrl },
        // 没显式写 method 时不覆盖 URL ,{method:...} 后缀解析出的值
        { method: explicitMethod ? method : undefined, body, headers },
      );
      if (r.status < 200 || r.status >= 400) {
        throw new Error(`请求失败（HTTP ${r.status}）：${r.url}`);
      }
      const text = r.body ?? "";
      let data: AnyObj = text;
      if (o.dataType === "json") { try { data = JSON.parse(text); } catch { /* 原文 */ } }
      o.success?.(data, "success");
      o.complete?.(data, "success");
      return data;
    })();
    p.catch((e) => { o.error?.(e); o.complete?.(null, "error"); });
    return p;
  };
  $.ajax = ajax;
  $.get = (url: string, data?: AnyObj, cb?: AnyObj, dataType?: string) =>
    ajax({ url, data: typeof data === "function" ? undefined : data, success: typeof data === "function" ? data : cb, dataType });
  $.post = (url: string, data?: AnyObj, cb?: AnyObj, dataType?: string) =>
    ajax({ url, method: "POST", data: typeof data === "function" ? undefined : data, success: typeof data === "function" ? data : cb, dataType });
  $.getJSON = (url: string, cb?: AnyObj) => ajax({ url, dataType: "json", success: cb });
  return $;
}

/** Jsoup Element 包装（java.getElement/getElements 返回值） */
function wrapElement(el: Element, ctx: Ctx): AnyObj {
  if ((el as AnyObj).__wrapped) return (el as AnyObj).__wrapped;
  const w: AnyObj = {
    __element: el,
    text: () => (el.textContent ?? "").trim(),
    ownText: () => extractFrom(el, "ownText", ctx.baseUrl),
    html: () => el.innerHTML,
    outerHtml: () => el.outerHTML,
    attr: (name: string) => el.getAttribute(name) ?? "",
    hasAttr: (name: string) => el.hasAttribute(name),
    absUrl: (name: string) => extractFrom(el, name, ctx.baseUrl),
    select: (sel: string) => wrapElements(queryAll([el], sel).filter((e) => e !== el), ctx),
    selectFirst: (sel: string) => {
      const hit = queryAll([el], sel).filter((e) => e !== el)[0];
      return hit ? wrapElement(hit, ctx) : null;
    },
    getElementsByClass: (c: string) => wrapElements([...el.getElementsByClassName(c)], ctx),
    getElementsByTag: (t: string) => wrapElements([...el.getElementsByTagName(t)], ctx),
    getElementById: (id: string) => {
      const hit = el.querySelector(`#${CSS.escape(id)}`);
      return hit ? wrapElement(hit, ctx) : null;
    },
    children: () => wrapElements([...el.children], ctx),
    child: (i: number) => (el.children[i] ? wrapElement(el.children[i], ctx) : null),
    childNodeSize: () => el.childNodes.length,
    parent: () => (el.parentElement ? wrapElement(el.parentElement, ctx) : null),
    parents: () => {
      const out: Element[] = [];
      let p = el.parentElement;
      while (p) { out.push(p); p = p.parentElement; }
      return wrapElements(out, ctx);
    },
    nextElementSibling: () => (el.nextElementSibling ? wrapElement(el.nextElementSibling, ctx) : null),
    previousElementSibling: () => (el.previousElementSibling ? wrapElement(el.previousElementSibling, ctx) : null),
    firstElementChild: () => (el.firstElementChild ? wrapElement(el.firstElementChild, ctx) : null),
    lastElementChild: () => (el.lastElementChild ? wrapElement(el.lastElementChild, ctx) : null),
    siblingElements: () => wrapElements(
      [...(el.parentElement?.children ?? [])].filter((x) => x !== el), ctx),
    tagName: () => el.tagName.toLowerCase(),
    className: () => el.className,
    classNames: () => [...el.classList],
    id: () => el.id,
    hasClass: (c: string) => el.classList.contains(c),
    addClass: (c: string) => { el.classList.add(c); return w; },
    removeClass: (c: string) => { el.classList.remove(c); return w; },
    remove: () => { el.remove(); return w; },
    empty: () => { el.innerHTML = ""; return w; },
    append: (html: string) => { el.insertAdjacentHTML("beforeend", html); return w; },
    prepend: (html: string) => { el.insertAdjacentHTML("afterbegin", html); return w; },
    before: (html: string) => { el.insertAdjacentHTML("beforebegin", html); return w; },
    after: (html: string) => { el.insertAdjacentHTML("afterend", html); return w; },
    val: () => (el as AnyObj).value ?? el.getAttribute("value") ?? "",
    data: () => el.textContent ?? "",
    baseUri: () => ctx.baseUrl,
    toString: () => el.outerHTML,
  };
  Object.defineProperty(el, "__wrapped", { value: w, enumerable: false, configurable: true });
  return w;
}

/** Jsoup Elements 包装：真数组 + size()/get()/first()/text()/attr()/select() */
function wrapElements(els: Element[], ctx: Ctx): AnyObj {
  const arr = els.map((e) => wrapElement(e, ctx)) as AnyObj;
  const defs: Record<string, AnyObj> = {
    size: () => arr.length,
    isEmpty: () => arr.length === 0,
    get: (i: number) => arr[i < 0 ? arr.length + i : i],
    first: () => arr[0] ?? null,
    last: () => arr[arr.length - 1] ?? null,
    text: () => arr.map((w: AnyObj) => w.text()).join(" "),
    html: () => arr.map((w: AnyObj) => w.html()).join(""),
    outerHtml: () => arr.map((w: AnyObj) => w.outerHtml()).join(""),
    attr: (name: string) => arr[0]?.attr(name) ?? "",
    hasAttr: (name: string) => !!arr[0]?.hasAttr(name),
    select: (sel: string) => wrapElements(
      els.flatMap((e) => queryAll([e], sel).filter((x) => x !== e)), ctx),
    remove: () => { els.forEach((e) => e.remove()); return arr; },
    toString: () => arr.map((w: AnyObj) => w.outerHtml()).join(""),
  };
  for (const [k, v] of Object.entries(defs)) {
    Object.defineProperty(arr, k, { value: v, enumerable: false, writable: true, configurable: true });
  }
  return arr;
}

/** Rhino Packages 垫片：只补书源最常用的 Jsoup / org.json */
function makePackages(ctx: Ctx): AnyObj {
  const JSONObject = function (this: AnyObj, input?: AnyObj) {
    const obj = typeof input === "string" ? JSON.parse(input || "{}") : (input ?? {});
    Object.assign(this, obj);
    this.getString = (k: string) => String(obj[k] ?? "");
    this.optString = (k: string, d = "") => String(obj[k] ?? d);
    this.getInt = (k: string) => parseInt(obj[k], 10) || 0;
    this.optInt = (k: string, d = 0) => parseInt(obj[k], 10) || d;
    this.getBoolean = (k: string) => !!obj[k];
    this.has = (k: string) => k in obj;
    this.isNull = (k: string) => obj[k] == null;
    this.getJSONObject = (k: string) => new (JSONObject as AnyObj)(obj[k]);
    this.optJSONObject = (k: string) => (obj[k] ? new (JSONObject as AnyObj)(obj[k]) : null);
    this.getJSONArray = (k: string) => new (JSONArray as AnyObj)(obj[k]);
    this.optJSONArray = (k: string) => (obj[k] ? new (JSONArray as AnyObj)(obj[k]) : null);
    this.keys = () => Object.keys(obj);
    this.length = () => Object.keys(obj).length;
    this.put = (k: string, v: AnyObj) => { obj[k] = v; this[k] = v; return this; };
    this.toString = () => JSON.stringify(obj);
  } as AnyObj;
  const JSONArray = function (this: AnyObj, input?: AnyObj) {
    const arr = typeof input === "string" ? JSON.parse(input || "[]") : (input ?? []);
    arr.forEach((v: AnyObj, i: number) => { this[i] = v; });
    this.length = () => arr.length;
    this.get = (i: number) => arr[i];
    this.getString = (i: number) => String(arr[i] ?? "");
    this.optString = (i: number, d = "") => String(arr[i] ?? d);
    this.getJSONObject = (i: number) => new JSONObject(arr[i]);
    this.optJSONObject = (i: number) => (arr[i] ? new JSONObject(arr[i]) : null);
    this.getJSONArray = (i: number) => new JSONArray(arr[i]);
    this.put = (v: AnyObj) => { arr.push(v); return this; };
    this.toString = () => JSON.stringify(arr);
  } as AnyObj;
  return {
    org: {
      jsoup: {
        Jsoup: {
          parse: (html: string) => wrapElement(parseHtmlDoc(String(html ?? "")).documentElement, ctx),
          parseBodyFragment: (html: string) => wrapElement(parseHtmlDoc(String(html ?? "")).body, ctx),
        },
      },
      json: { JSONObject, JSONArray },
    },
    java: {
      lang: { String: globalThis.String, System: { currentTimeMillis: () => Date.now() } },
      util: { UUID: { randomUUID: () => ({ toString: () => crypto.randomUUID() }) } },
    },
  };
}

/* ---------- 编码/摘要/AES（java.* 用，同步实现） ---------- */

const utf8Encode = (s: string) => new TextEncoder().encode(s);
const utf8Decode = (b: Uint8Array) => new TextDecoder().decode(b);
function bytesToHex(b: Uint8Array): string {
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}
function hexToBytes(hex: string): Uint8Array {
  const t = hex.replace(/\s+/g, "");
  const out = new Uint8Array(Math.floor(t.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(t.slice(i * 2, i * 2 + 2), 16) || 0;
  return out;
}
function bytesToBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) {
    s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  }
  return btoa(s);
}
function base64ToBytes(s: string): Uint8Array {
  const bin = atob(s.replace(/\s+/g, ""));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
/** java.* 入参统一成字节：Uint8Array 原样，字符串按 UTF-8（或指定编码形式） */
function toBytes(v: AnyObj, form?: "base64" | "hex"): Uint8Array {
  if (v instanceof Uint8Array) return v;
  if (Array.isArray(v)) return Uint8Array.from(v);
  const s = String(v ?? "");
  if (form === "base64") return base64ToBytes(s);
  if (form === "hex") return hexToBytes(s);
  return utf8Encode(s);
}
function digestBytes(data: AnyObj, algorithm: string): Uint8Array {
  const name = algorithm.toLowerCase().replace(/[-_]/g, "");
  const map: Record<string, string> = {
    md5: "md5", sha1: "sha1", sha224: "sha256", sha256: "sha256",
    sha384: "sha512", sha512: "sha512",
  };
  const hit = map[name];
  if (!hit) throw new Error(`暂不支持的摘要算法：${algorithm}`);
  return hashBytes(hit, toBytes(data));
}

/** AES 同步实现（S 盒由 GF(2^8) 求逆生成，避免抄表出错） */
const AES_SBOX = (() => {
  const p = new Uint8Array(256), q = new Uint8Array(256);
  let x = 1, y = 1;
  do {
    x = (x ^ ((x << 1) & 0xff) ^ (x & 0x80 ? 0x1b : 0)) & 0xff;
    y = (y ^ ((y << 1) & 0xff)) & 0xff;
    y = (y ^ ((y << 2) & 0xff)) & 0xff;
    y = (y ^ ((y << 4) & 0xff)) & 0xff;
    if (y & 0x80) y ^= 0x09;
    const s = (y ^ ((y << 1) | (y >> 7)) ^ ((y << 2) | (y >> 6))
      ^ ((y << 3) | (y >> 5)) ^ ((y << 4) | (y >> 4)) ^ 0x63) & 0xff;
    p[x] = s; q[s] = x;
  } while (x !== 1);
  p[0] = 0x63; q[0x63] = 0;
  return { p, q };
})();
function aesKeyExpand(key: Uint8Array): { rk: Uint8Array[]; nr: number } {
  const nk = key.length / 4;
  if (![4, 6, 8].includes(nk)) throw new Error(`AES 密钥长度应为 16/24/32 字节，实际 ${key.length}`);
  const nr = nk + 6;
  const w = new Uint8Array(16 * (nr + 1));
  w.set(key);
  const rcon = [1, 2, 4, 8, 16, 32, 64, 128, 27, 54];
  for (let i = nk; i < 4 * (nr + 1); i++) {
    let t = [w[(i - 1) * 4], w[(i - 1) * 4 + 1], w[(i - 1) * 4 + 2], w[(i - 1) * 4 + 3]];
    if (i % nk === 0) {
      t = [AES_SBOX.p[t[1]] ^ rcon[i / nk - 1], AES_SBOX.p[t[2]], AES_SBOX.p[t[3]], AES_SBOX.p[t[0]]];
    } else if (nk > 6 && i % nk === 4) {
      t = t.map((b) => AES_SBOX.p[b]);
    }
    for (let j = 0; j < 4; j++) w[i * 4 + j] = w[(i - nk) * 4 + j] ^ t[j];
  }
  const rk: Uint8Array[] = [];
  for (let r = 0; r <= nr; r++) rk.push(w.subarray(r * 16, r * 16 + 16));
  return { rk, nr };
}
function aesBlock(block: Uint8Array, rk: Uint8Array[], nr: number, decrypt: boolean): Uint8Array {
  const s = new Uint8Array(block);
  const mul = (a: number, b: number) => {
    let r = 0;
    while (b) { if (b & 1) r ^= a; a = (a << 1) ^ (a & 0x80 ? 0x11b : 0); b >>= 1; }
    return r & 0xff;
  };
  const addRk = (r: number) => { for (let i = 0; i < 16; i++) s[i] ^= rk[r][i]; };
  const sub = (box: Uint8Array) => { for (let i = 0; i < 16; i++) s[i] = box[s[i]]; };
  const shift = (inv: boolean) => {
    const t = new Uint8Array(s);
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 4; col++) {
        const from = inv ? (col - row + 4) % 4 : (col + row) % 4;
        s[col * 4 + row] = t[from * 4 + row];
      }
    }
  };
  const mix = (inv: boolean) => {
    for (let col = 0; col < 4; col++) {
      const a = [s[col * 4], s[col * 4 + 1], s[col * 4 + 2], s[col * 4 + 3]];
      const m = inv
        ? [[14, 11, 13, 9], [9, 14, 11, 13], [13, 9, 14, 11], [11, 13, 9, 14]]
        : [[2, 3, 1, 1], [1, 2, 3, 1], [1, 1, 2, 3], [3, 1, 1, 2]];
      for (let row = 0; row < 4; row++) {
        s[col * 4 + row] = mul(a[0], m[row][0]) ^ mul(a[1], m[row][1])
          ^ mul(a[2], m[row][2]) ^ mul(a[3], m[row][3]);
      }
    }
  };
  if (!decrypt) {
    addRk(0);
    for (let r = 1; r < nr; r++) { sub(AES_SBOX.p); shift(false); mix(false); addRk(r); }
    sub(AES_SBOX.p); shift(false); addRk(nr);
  } else {
    addRk(nr);
    for (let r = nr - 1; r >= 1; r--) { shift(true); sub(AES_SBOX.q); addRk(r); mix(true); }
    shift(true); sub(AES_SBOX.q); addRk(0);
  }
  return s;
}
function aesCrypt(
  data: Uint8Array, key: Uint8Array, iv: Uint8Array | null,
  mode: string, decrypt: boolean, noPad: boolean,
): Uint8Array {
  const { rk, nr } = aesKeyExpand(key);
  let input = data;
  if (!decrypt && !noPad) {
    const pad = 16 - (data.length % 16);
    input = new Uint8Array(data.length + pad);
    input.set(data); input.fill(pad, data.length);
  }
  if (input.length % 16 !== 0) throw new Error("AES 数据长度不是 16 的倍数");
  const out = new Uint8Array(input.length);
  let prev = iv ?? new Uint8Array(16);
  for (let off = 0; off < input.length; off += 16) {
    const block = input.subarray(off, off + 16);
    if (mode === "ECB") {
      out.set(aesBlock(new Uint8Array(block), rk, nr, decrypt), off);
    } else if (!decrypt) { // CBC 加密
      const x = Uint8Array.from(block, (b, i) => b ^ prev[i]);
      const enc = aesBlock(x, rk, nr, false);
      out.set(enc, off); prev = enc;
    } else { // CBC 解密
      const dec = aesBlock(new Uint8Array(block), rk, nr, true);
      out.set(Uint8Array.from(dec, (b, i) => b ^ prev[i]), off);
      prev = new Uint8Array(block);
    }
  }
  if (decrypt && !noPad && out.length) {
    const pad = out[out.length - 1];
    if (pad >= 1 && pad <= 16) return out.subarray(0, out.length - pad);
  }
  return out;
}

/** java.createSymmetricCrypto(transformation, key, iv) */
function symmetricCrypto(transformation: string, key: AnyObj, iv?: AnyObj): AnyObj {
  const [algo, modeRaw, padRaw] = String(transformation).split("/");
  if (!/^AES$/i.test(algo)) {
    throw new Error(`暂不支持的对称加密：${transformation}（仅 AES/CBC、AES/ECB）`);
  }
  const mode = (modeRaw ?? "ECB").toUpperCase();
  if (mode !== "CBC" && mode !== "ECB") {
    throw new Error(`暂不支持的 AES 模式：${transformation}（仅 CBC/ECB）`);
  }
  const noPad = /nopadding/i.test(padRaw ?? "");
  const keyBytes = toBytes(key);
  const ivBytes = iv == null ? null : toBytes(iv);
  const dataBytes = (data: AnyObj): Uint8Array => {
    if (data instanceof Uint8Array || Array.isArray(data)) return toBytes(data);
    const s = String(data ?? "");
    // Legado 约定：decrypt 入参字符串按 Base64（或 Hex）理解
    if (/^[0-9a-fA-F\s]+$/.test(s) && s.replace(/\s/g, "").length % 32 === 0 && s.length > 32) {
      try { return hexToBytes(s); } catch { /* 落 Base64 */ }
    }
    try { return base64ToBytes(s); } catch { return utf8Encode(s); }
  };
  return {
    encrypt: (data: AnyObj) => aesCrypt(toBytes(data), keyBytes, ivBytes, mode, false, noPad),
    decrypt: (data: AnyObj) => aesCrypt(dataBytes(data), keyBytes, ivBytes, mode, true, noPad),
    encryptBase64: (data: AnyObj) => bytesToBase64(aesCrypt(toBytes(data), keyBytes, ivBytes, mode, false, noPad)),
    encryptHex: (data: AnyObj) => bytesToHex(aesCrypt(toBytes(data), keyBytes, ivBytes, mode, false, noPad)),
    decryptStr: (data: AnyObj) => utf8Decode(aesCrypt(dataBytes(data), keyBytes, ivBytes, mode, true, noPad)),
  };
}

/* ---------- jsLib 解析（代码 / JSON Map URL 映射 / 单 URL） ---------- */

const jsLibCache = new Map<string, Promise<string>>();

async function fetchJsLibUrl(url: string): Promise<string> {
  let hit = jsLibCache.get(url);
  if (hit) return hit;
  hit = (async () => {
    const storeKey = `manga-reader:legado-jslib:${url}`;
    try {
      const cached = localStorage.getItem(storeKey);
      if (cached) return cached;
    } catch { /* 无 localStorage 时只走内存缓存 */ }
    let r;
    try {
      r = await httpRequest("GET", url, {
        "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/124.0.0.0 Mobile Safari/537.36",
      }, undefined, { timeoutMs: 20000 });
    } catch (e) {
      throw new Error(`书源 jsLib 加载失败：${url}（${(e as Error).message}）`);
    }
    if (r.status < 200 || r.status >= 400 || !r.body.trim()
      || /^\s*(<!doctype|<html[\s>])/i.test(r.body)) {
      throw new Error(`书源 jsLib 加载失败：${url}（HTTP ${r.status}，返回的不是 JS）`);
    }
    try {
      if (r.body.length < 2_000_000) localStorage.setItem(storeKey, r.body);
    } catch { /* 存不下不影响使用 */ }
    return r.body;
  })();
  jsLibCache.set(url, hit);
  hit.catch(() => jsLibCache.delete(url));
  return hit;
}

function clearJsLibCache(): void {
  jsLibCache.clear();
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith("manga-reader:legado-jslib:")) localStorage.removeItem(k);
    }
  } catch { /* ignore */ }
}

/** 把 jsLib 字段解析成可执行代码（远程库在此下载，$ 等定义来自这里） */
async function resolveJsLib(raw: string | undefined): Promise<string> {
  const t = (raw ?? "").trim();
  if (!t) return "";
  if (/^https?:\/\/\S+$/.test(t)) return fetchJsLibUrl(t);
  if (t.startsWith("{")) {
    try {
      const map = JSON.parse(t) as AnyObj;
      const values = Object.values(map);
      if (values.length && values.every((v) => typeof v === "string")) {
        const parts: string[] = [];
        for (const v of values as string[]) {
          parts.push(/^https?:\/\//.test(v.trim()) ? await fetchJsLibUrl(v.trim()) : v);
        }
        return parts.join("\n;\n");
      }
    } catch (e) {
      if (e instanceof Error && e.message.includes("jsLib")) throw e;
      /* 不是 JSON Map，按普通代码处理 */
    }
  }
  return t;
}

/** JS 入参 result：HTML 给原文，JSON 给对象（toString 仍是 JSON 文本） */
function jsResult(ctx: Ctx, result: AnyObj): AnyObj {
  if (result !== undefined && result !== null && result !== "") return result;
  if (ctx.json !== undefined && !ctx.node) {
    const v = ctx.json;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const clone = { ...v };
      Object.defineProperty(clone, "toString", {
        value: () => JSON.stringify(v), enumerable: false,
      });
      return clone;
    }
    return v;
  }
  return ctx.raw ?? "";
}

/** JS 扫描跳过字符串/注释/正则字面量，返回跳过后的下标（不是则 -1）。
 *  prevSig 是前一个有效字符（判 / 是正则还是除法）。书源 JS 里正则
 *  字面量常含引号/括号（如文库 /".+(?=")/gi），不跳过会把扫描状态
 *  带偏：尾表达式切分失效、await 变换误判（真机文库发现页复现）。 */
function skipJsLiteral(code: string, i: number, prevSig: string): number {
  const ch = code[i];
  if (ch === '"' || ch === "'" || ch === "`") {
    for (let j = i + 1; j < code.length; j++) {
      if (code[j] === "\\") j++;
      else if (code[j] === ch) return j + 1;
      else if (ch !== "`" && code[j] === "\n") return j; // 未闭合，按行尾止
    }
    return code.length;
  }
  if (ch === "/" && code[i + 1] === "/") {
    const nl = code.indexOf("\n", i);
    return nl < 0 ? code.length : nl;
  }
  if (ch === "/" && code[i + 1] === "*") {
    const end = code.indexOf("*/", i + 2);
    return end < 0 ? code.length : end + 2;
  }
  if (ch === "/") {
    // 前一个有效字符是标识符/数字/) ] } 时是除法；关键字后是正则
    const prevWord = code.slice(0, i).match(/([A-Za-z_$][\w$]*)\s*$/)?.[1] ?? "";
    const regexAfterKeyword = /^(return|typeof|case|delete|void|in|of|instanceof|new|yield|await|else|do)$/.test(prevWord);
    if (!regexAfterKeyword && /[\w$)\]}]/.test(prevSig)) return -1;
    let inClass = false;
    for (let j = i + 1; j < code.length; j++) {
      const c = code[j];
      if (c === "\\") j++;
      else if (c === "[") inClass = true;
      else if (c === "]") inClass = false;
      else if (c === "/" && !inClass) {
        let k = j + 1;
        while (k < code.length && /[a-z]/i.test(code[k])) k++; // flags
        return k;
      } else if (c === "\n") return -1; // 正则不能跨行，是除法
    }
    return -1;
  }
  return -1;
}

/** 把 JS 切成 [前面的语句, 尾表达式]（顶层分号/换行切分，跳过字符串/正则）。
 *  文库 exploreUrl 全靠换行分句、无分号，尾行 JSON.stringify(res) 是
 *  返回值：只认分号会切不出尾表达式，runJs 返回 undefined、发现页为空。 */
function splitLastStatement(code: string): [string, string] | null {
  let depth = 0, lastSemi = -1, lastNl = -1, prevSig = "";
  for (let i = 0; i < code.length; i++) {
    const skip = skipJsLiteral(code, i, prevSig);
    if (skip > i) { if (!(code[i] === "/" && (code[i + 1] === "/" || code[i + 1] === "*"))) prevSig = ")"; i = skip - 1; continue; }
    const ch = code[i];
    if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) depth--;
    else if (ch === ";" && depth === 0) lastSemi = i;
    else if (ch === "\n" && depth === 0 && !/[(,+\-*/%=<>!&|?:.]/.test(prevSig)) lastNl = i;
    if (!/\s/.test(ch)) prevSig = ch;
  }
  // 优先用更靠后的边界；换行边界要求尾部是单行表达式（非续行/语句头）
  let boundary = lastSemi;
  if (lastNl > lastSemi) {
    const tailAfterNl = code.slice(lastNl + 1).trim();
    if (tailAfterNl && !tailAfterNl.includes("\n")
      && !/^[.})\],+\-*/%=<>!&|?:]/.test(tailAfterNl)) boundary = lastNl;
  }
  if (boundary < 0) return null;
  const tail = code.slice(boundary + 1).trim().replace(/;$/, "");
  if (!tail || /^(var|let|const|if|for|while|do|switch|try|function|class|})\b/.test(tail)) {
    return null;
  }
  return [code.slice(0, boundary), tail];
}

/** 找与 code[start] 处开括号匹配的闭括号下标（跳过字符串/正则），找不到 -1 */
function matchBracket(code: string, start: number): number {
  const open = code[start];
  const close = open === "(" ? ")" : open === "{" ? "}" : "]";
  let depth = 0, prevSig = "";
  for (let i = start; i < code.length; i++) {
    const skip = skipJsLiteral(code, i, prevSig);
    if (skip > i) { if (!(code[i] === "/" && (code[i + 1] === "/" || code[i + 1] === "*"))) prevSig = ")"; i = skip - 1; continue; }
    if (code[i] === open) depth++;
    else if (code[i] === close && --depth === 0) return i;
    if (!/\s/.test(code[i])) prevSig = code[i];
  }
  return -1;
}

/** if/else 分支块 -> 表达式：块内尾表达式作值（Rhino 完成值语义） */
function blockToExpr(inner: string): string {
  const t = inner.trim();
  if (!t) return "undefined";
  const split = splitLastStatement(t);
  if (split) return `(await (async () => { ${split[0]}; return (${split[1]}); })())`;
  const ct = completionTransform(t);
  if (ct) return `(await (async () => { ${ct} })())`;
  return `(await (async () => { return (${t.replace(/;$/, "")}); })())`;
}

/** 解析 s 开头的 if/else 链为三元表达式，返回 [表达式, 消费长度] */
function ifToExpr(s: string): [string, number] | null {
  const head = s.match(/^if\s*\(/);
  if (!head) return null;
  const condStart = head[0].length - 1;
  const condEnd = matchBracket(s, condStart);
  if (condEnd < 0) return null;
  const cond = s.slice(condStart + 1, condEnd);
  let pos = condEnd + 1;
  const branch = (): string | null => {
    while (pos < s.length && /\s/.test(s[pos])) pos++;
    if (s[pos] === "{") {
      const end = matchBracket(s, pos);
      if (end < 0) return null;
      const inner = s.slice(pos + 1, end);
      pos = end + 1;
      return blockToExpr(inner);
    }
    // 单语句分支：取到顶层分号（或 else 前）
    let depth = 0, prevSig = "";
    for (let i = pos; i < s.length; i++) {
      const skip = skipJsLiteral(s, i, prevSig);
      if (skip > i) { prevSig = ")"; i = skip - 1; continue; }
      if ("([{".includes(s[i])) depth++;
      else if (")]}".includes(s[i])) depth--;
      else if (s[i] === ";" && depth === 0) {
        const stmt = s.slice(pos, i).trim();
        pos = i + 1;
        return stmt ? blockToExpr(stmt) : "undefined";
      }
      if (!/\s/.test(s[i])) prevSig = s[i];
    }
    return null;
  };
  const thenExpr = branch();
  if (thenExpr === null) return null;
  let elseExpr = "undefined";
  const rest = s.slice(pos);
  const elseMatch = rest.match(/^\s*else\b/);
  if (elseMatch) {
    pos += elseMatch[0].length;
    const after = s.slice(pos).trimStart();
    if (/^if\s*\(/.test(after)) {
      const nested = ifToExpr(after);
      if (!nested) return null;
      elseExpr = nested[0];
      pos = s.length - after.length + nested[1];
    } else {
      const e = branch();
      if (e === null) return null;
      elseExpr = e;
    }
  }
  return [`((${cond}) ? ${thenExpr} : ${elseExpr})`, pos];
}

/**
 * 无 return 且以 if/else 结尾的规则 JS（文库 ruleContent：
 * if (result.match("不再提供该小说")) { …api 正文… } else { result }）
 * 在 Rhino 里取完成值，宿主原样执行返回 undefined、正文为空。
 * 把尾部 if/else 链改写成三元表达式并 return。
 */
function completionTransform(code: string): string | null {
  const starts = [0];
  let depth = 0, prevSig = "";
  for (let i = 0; i < code.length; i++) {
    const skip = skipJsLiteral(code, i, prevSig);
    if (skip > i) { if (!(code[i] === "/" && (code[i + 1] === "/" || code[i + 1] === "*"))) prevSig = ")"; i = skip - 1; continue; }
    if ("([{".includes(code[i])) depth++;
    else if (")]}".includes(code[i])) depth--;
    else if (code[i] === ";" && depth === 0) starts.push(i + 1);
    if (!/\s/.test(code[i])) prevSig = code[i];
  }
  for (let k = starts.length - 1; k >= 0; k--) {
    const rest = code.slice(starts[k]);
    const trimmed = rest.trimStart();
    if (!/^if\s*\(/.test(trimmed)) continue;
    const parsed = ifToExpr(trimmed);
    if (!parsed) continue;
    const tail = trimmed.slice(parsed[1]).trim().replace(/;$/, "").trim();
    if (tail) continue; // if 链后还有语句，不是尾完成值
    const head = code.slice(0, starts[k]).trim();
    return `${head ? `${head}\n` : ""}return ${parsed[0]};`;
  }
  return null;
}

/** Legado 的 java.ajax/connect/post 等是同步返回，宿主里是 async。
 *  书源同步用返回值（content=java.ajax(...) 后立刻 content.indexOf）
 *  时自动补 await：把未 await 的调用包成 (await java.ajax(...))。
 *  单遍扫描跳过字符串/注释/正则，已写 await 的不动。 */
function awaitAsyncJava(code: string): string {
  const callRe = /^java\.(ajax|ajaxAll|connect|post|head|importScript|cacheFile|downloadFile)\s*\(/;
  let out = "", prevSig = "";
  for (let i = 0; i < code.length; i++) {
    const skip = skipJsLiteral(code, i, prevSig);
    if (skip > i) { out += code.slice(i, skip); if (!(code[i] === "/" && (code[i + 1] === "/" || code[i + 1] === "*"))) prevSig = ")"; i = skip - 1; continue; }
    const m = (i === 0 || !/[\w$.]/.test(code[i - 1]))
      ? code.slice(i).match(callRe) : null;
    if (m && !/\bawait\s*$/.test(out.slice(-12))) {
      // 找匹配的右括号（跳过字符串/正则）
      let depth = 0, end = -1, p = "";
      for (let j = i + m[0].length - 1; j < code.length; j++) {
        const s2 = skipJsLiteral(code, j, p);
        if (s2 > j) { if (!(code[j] === "/" && (code[j + 1] === "/" || code[j + 1] === "*"))) p = ")"; j = s2 - 1; continue; }
        const c = code[j];
        if (c === "(") depth++;
        else if (c === ")" && --depth === 0) { end = j; break; }
        if (!/\s/.test(c)) p = c;
      }
      if (end > i) {
        out += "(await " + code.slice(i, end + 1) + ")";
        i = end;
        prevSig = ")";
        continue;
      }
    }
    out += code[i];
    if (!/\s/.test(code[i])) prevSig = code[i];
  }
  return out;
}

let runJsDepth = 0;

async function runJs(rawCode: string, ctx: Ctx, result: AnyObj): Promise<AnyObj> {
  const code = awaitAsyncJava(rawCode);
  if (!ctx.java?.__urlOption) {
    // java 闭包必须绑当前 ctx（条目 ctx 的 node/raw 与父页不同）
    const src = ctx.sourceJson ?? { bookSourceName: "", bookSourceUrl: ctx.baseUrl };
    const state = sourceState(src);
    ctx.vars ??= state.vars;
    ctx.cookies ??= state.cookies;
    ctx.sourceJson ??= src;
    ctx.java = makeJava(ctx, src);
  }
  const lib = awaitAsyncJava(await resolveJsLib(ctx.jsLib));
  const body = `${lib}\n${code}`;
  // jsLib/规则里自己声明了 $/jQuery/cheerio 就不注入，避免重复声明报错
  const declares = (name: string) =>
    new RegExp(`(?:var|let|const|function)\\s+\\${name}\\b`).test(body);
  const inject = [
    declares("$") ? "" : "var $ = __dollar;",
    declares("jQuery") ? "" : "var jQuery = __dollar;",
    declares("cheerio") ? "" : "var cheerio = { load: __dollar.load };",
  ].join("\n");
  const dollar = makeDollar(ctx);
  const source = makeSourceObject(ctx);
  const cookie = makeCookieObject(ctx);
  const cache = makeCacheObject();
  const params = [
    "result", "baseUrl", "java", "key", "page", "book", "source",
    "chapter", "cookie", "cache", "title", "src", "nextChapterUrl",
    "Packages", "__dollar",
  ];
  const compile = (inner: string) =>
    // 不加 "use strict"：Legado 用 Rhino 宽松模式，书源 JS 常给未声明
    // 变量直接赋值（文库 exploreUrl 的 res=[]/content=...），严格模式
    // 下直接 ReferenceError: res is not defined（真机复现）。
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    new Function(...params, `return (async () => { ${inject}\n${inner} })();`);
  let fn: AnyObj;
  // 只认顶层 return：文库 ruleContent 的 encode 函数内部有 return，
  // 全文正则误判「已有 return」会原样执行、if/else 完成值丢失正文为空
  let hasTopReturn = false;
  {
    let depth = 0, prevSig = "";
    for (let i = 0; i < code.length && !hasTopReturn; i++) {
      const skip = skipJsLiteral(code, i, prevSig);
      if (skip > i) { if (!(code[i] === "/" && (code[i + 1] === "/" || code[i + 1] === "*"))) prevSig = ")"; i = skip - 1; continue; }
      if (code[i] === "{") depth++;
      else if (code[i] === "}") depth--;
      else if (depth === 0 && code.startsWith("return", i)
        && !/[\w$]/.test(code[i - 1] ?? "") && !/[\w$]/.test(code[i + 6] ?? "")) {
        hasTopReturn = true;
      }
      if (!/\s/.test(code[i])) prevSig = code[i];
    }
  }
  if (hasTopReturn) {
    fn = compile(body);
  } else {
    // 无 return 的规则按 Rhino 习惯取最后表达式的值：
    // 先试整段作表达式，再试「语句块 + 尾表达式」，最后原样执行
    try { fn = compile(`${lib}\n;return (${code}\n);`); }
    catch {
      const split = splitLastStatement(code);
      if (split) {
        try { fn = compile(`${lib}\n${split[0]};return (${split[1]}\n);`); }
        catch { fn = compile(body); }
      } else {
        // 以 if/else 结尾取完成值（文库 ruleContent），否则返回 undefined
        const ct = completionTransform(code);
        if (ct) {
          try { fn = compile(`${lib}\n${ct}`); }
          catch { fn = compile(body); }
        } else fn = compile(body);
      }
    }
  }
  // 递归保护：java.ajax -> fetchRaw -> header/UrlOption JS -> java.ajax
  // 这类互调成环时深度失控会爆栈（Maximum call stack size exceeded），
  // 超限报可读错误。正常链路深度个位数，40 足够宽。
  if (runJsDepth >= 40) {
    throw new Error("书源 JS 嵌套调用过深（疑似 java.ajax/header 脚本互调成环），已中止");
  }
  runJsDepth++;
  try {
    return await fn(
      jsResult(ctx, result), ctx.baseUrl, ctx.java, ctx.key ?? "", ctx.page ?? 1,
      ctx.book ?? {}, source, ctx.chapter ?? {}, cookie, cache,
      ctx.title ?? ctx.chapter?.title ?? "", ctx.raw ?? "",
      ctx.chapter?.nextChapterUrl ?? "", makePackages(ctx), dollar,
    );
  } catch (e) {
    if (e instanceof RangeError) {
      throw new Error(`书源 JS 执行爆栈（${e.message}）：源脚本正则/递归在当前页面数据下失控`);
    }
    throw e;
  } finally {
    runJsDepth--;
  }
}


/** JS 返回值 -> 字符串列表（元素/集合/对象都尽量转可读文本） */
function jsValueToStrings(v: AnyObj): string[] {
  if (v == null) return [];
  if (v.__isDollar) return [v.text()];
  if (isElementLike(v)) return [(v.textContent ?? "").trim()];
  if (v.__element) return [v.text()];
  if (Array.isArray(v)) {
    return v.flatMap((x) => (x != null && typeof x === "object" && !isElementLike(x) && !x.__element
      ? [JSON.stringify(x)] : jsValueToStrings(x)));
  }
  if (typeof v === "object") return [JSON.stringify(v)];
  return [String(v)];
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
      // @js: 之后是 JS 代码，里面的 ||/&& 不是规则连接符
      if (depth === 0 && /^@js:/i.test(rule.slice(i))) {
        cur += rule.slice(i);
        i = rule.length;
        break;
      }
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

/** 书源请求默认 UA（源 header 没声明时）。带 cf_clearance 的请求不用它，
 *  强制换网页登录 WebView 的实际 UA（见 fetchRaw）。 */
const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36";
const JS_RULE_RE = /^@js:([\s\S]*)$/i;
const JS_TAG_RE = /^<js>([\s\S]*)<\/js>$/i;

/**
 * XPath 作用域对齐 Legado：它以当前元素为文档根求值，列表项内的
 * //div[2]/b/a 只在该项内找；浏览器 document.evaluate 的 // 是整页
 * 绝对路径，不改写会让每条列表项都取到第一本书（文库真机重复）。
 * 整页上下文（Document）保持原样；元素上下文把行首/并集后的 //、/
 * 改成相对 .//、./（.// 本来就是相对，不动）。
 */
function xpathForCtx(expr: string, ctx: Ctx): string {
  if (ctx.node?.nodeType !== 1) return expr;
  return expr
    .replace(/(^|\|)\s*\/\//g, "$1.//")
    .replace(/(^|\|)\s*\/(?![/.])/g, "$1./");
}

function ruleNeedsJs(rule: string): boolean {
  return rule.includes("{{") || JS_RULE_RE.test(rule.trim())
    || JS_TAG_RE.test(rule.trim()) || /@js:/i.test(rule);
}

/**
 * 同步执行一条规则（不含 JS/模板时）；需要 JS 返回 null。
 * java.getString/getStringList 靠它与 Legado 一样同步返回。
 */
function evalRuleListSync(rule: string, ctx: Ctx): string[] | null {
  rule = (rule ?? "").trim();
  if (!rule) return [];
  if (ruleNeedsJs(rule)) return null;
  const conn = splitConnector(rule);
  if (conn) {
    const lists: string[][] = [];
    for (const part of conn.parts) {
      const r = evalRuleListSync(part, ctx);
      if (r === null) return null;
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
    const expr = xpathForCtx(main.replace(/^@xpath:/i, ""), ctx);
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
  // CSS（jQuery 扩展伪类走 queryAll）
  if (/^@css:/i.test(main)) {
    const body = main.replace(/^@css:/i, "");
    const at = body.lastIndexOf("@");
    const sel = at > 0 ? body.slice(0, at) : body;
    const what = at > 0 ? body.slice(at + 1) : "text";
    const roots = ctxRoots(ctx);
    const els = queryAll(roots, sel);
    return finish(els.map((el) => extractFrom(el, what, ctx.baseUrl)));
  }
  // Default
  const reverse = main.startsWith("-");
  const segs = (reverse ? main.slice(1) : main).replace(/^@@/, "").split("@").filter(Boolean);
  if (!segs.length) return [];
  let extract = "text";
  if (!segs[segs.length - 1].includes(".")) extract = segs.pop()!;
  let nodes: Element[] = ctxRoots(ctx);
  for (const seg of segs) nodes = defaultSegment(nodes, seg);
  if (reverse) nodes.reverse();
  return finish(nodes.map((el) => extractFrom(el, extract, ctx.baseUrl)));
}

/** 执行一条规则，返回字符串列表 */
let ruleDepth = 0;
async function evalRuleList(rule: string, ctx: Ctx): Promise<string[]> {
  if (ruleDepth >= 100) throw new Error("书源规则嵌套过深，已中止");
  ruleDepth++;
  try { return await evalRuleListInner(rule, ctx); } finally { ruleDepth--; }
}
async function evalRuleListInner(rule: string, ctx: Ctx): Promise<string[]> {
  rule = (rule ?? "").trim();
  if (!rule) return [];
  const sync = evalRuleListSync(rule, ctx);
  if (sync !== null) return sync;
  if (rule.includes("{{") && !JS_RULE_RE.test(rule) && !JS_TAG_RE.test(rule)) {
    const out = await renderTemplate(rule, ctx);
    return out ? [out] : [];
  }
  const wholeJs = rule.match(JS_RULE_RE) ?? rule.match(JS_TAG_RE);
  if (wholeJs) {
    const r = await runJs(wholeJs[1], ctx, undefined);
    return jsValueToStrings(r);
  }
  // 尾随 @js: 必须先于连接符/## 拆：文库 ruleExplore.kind 是
  // `//p[3]/span/text()&&//p[2]/text()##更新:|字数:\n@js:\n…result.forEach…`，
  // 先拆 && 会把前段切成单条、result 变成字符串，JS 里 result.forEach
  // 直接报错、发现页整页挂（v1.0.261 回归）；ruleContent 的 ## 同理，
  // 先拆 ## 会把整段 JS 吞进替换正则。前段先求值，结果作 result 喂尾 JS：
  // 前段带 &&/%% 时 result 恒为数组（Legado 列表语义，哪怕只有一条）。
  const tailJs = rule.match(/^([\s\S]+?)@js:([\s\S]*)$/i);
  if (tailJs && tailJs[1].trim() && !/^@js:$/i.test(tailJs[1].trim())) {
    const base = await evalRuleList(tailJs[1], ctx);
    const baseConn = splitConnector(tailJs[1].trim());
    const result = baseConn && baseConn.op !== "||"
      ? base
      : base.length > 1 ? base : (base[0] ?? "");
    const r = await runJs(tailJs[2], ctx, result);
    return jsValueToStrings(r);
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
    const out: string[] = [];
    for (let i = 0; lists.some((l) => i < l.length); i++) {
      for (const l of lists) if (i < l.length) out.push(l[i]);
    }
    return out;
  }
  const [main, re, rep] = splitReplace(rule);
  const finish = (vals: string[]) => vals.map((v) => applyReplace(v, re, rep));
  const jsMatch = main.match(JS_RULE_RE) ?? main.match(JS_TAG_RE);
  if (jsMatch) {
    const r = await runJs(jsMatch[1], ctx, undefined);
    return finish(jsValueToStrings(r));
  }
  return evalRuleListSync(rule, ctx) ?? [];
}

/** JS 列表规则返回值 -> 元素上下文列表 */
function jsValueToCtxList(v: AnyObj, ctx: Ctx): Ctx[] {
  if (v == null) return [];
  if (v.__isDollar) return [...v].map((el: Element) => ({ ...ctx, node: el, json: undefined }));
  if (isElementLike(v)) return [{ ...ctx, node: v, json: undefined }];
  if (v.__element) return [{ ...ctx, node: v.__element, json: undefined }];
  if (typeof v === "string") {
    const t = v.trim();
    if (t.startsWith("[") || t.startsWith("{")) {
      try { return jsValueToCtxList(JSON.parse(t), ctx); } catch { /* 当 HTML */ }
    }
    if (t.includes("<")) {
      return htmlToElements(t).map((el) => ({ ...ctx, node: el, json: undefined, raw: el.outerHTML }));
    }
    return [];
  }
  if (Array.isArray(v)) return v.flatMap((x) => jsValueToCtxList(x, ctx));
  if (typeof v === "object") {
    return [{ ...ctx, node: undefined, json: v, raw: JSON.stringify(v) }];
  }
  return [];
}

/** 同步列表规则；需要 JS 返回 null */
function evalElementsSync(rule: string, ctx: Ctx): Ctx[] | null {
  rule = (rule ?? "").trim();
  if (!rule) return [];
  if (ruleNeedsJs(rule)) return null;
  const conn = splitConnector(rule);
  if (conn) {
    if (conn.op === "||") {
      for (const part of conn.parts) {
        const r = evalElementsSync(part, ctx);
        if (r === null) return null;
        if (r.length) return r;
      }
      return [];
    }
    const lists: Ctx[][] = [];
    for (const part of conn.parts) {
      const r = evalElementsSync(part, ctx);
      if (r === null) return null;
      lists.push(r);
    }
    if (conn.op === "&&") return lists.flat();
    const out: Ctx[] = [];
    for (let i = 0; lists.some((l) => i < l.length); i++) {
      for (const l of lists) if (i < l.length) out.push(l[i]);
    }
    return out;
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
    return flat.map((v) => ({
      ...ctx, node: undefined, json: v,
      raw: typeof v === "string" ? v : JSON.stringify(v),
    }));
  }
  if (/^@xpath:/i.test(main) || main.startsWith("//") || main.startsWith(".//")) {
    const expr = xpathForCtx(main.replace(/^@xpath:/i, ""), ctx);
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
    const roots = ctxRoots(ctx);
    return queryAll(roots, sel)
      .filter((el) => el !== roots[0] || roots[0].matches(sel))
      .map((el) => ({ ...ctx, node: el }));
  }
  // Default
  const reverse = main.startsWith("-");
  const segs = (reverse ? main.slice(1) : main).replace(/^@@/, "").split("@").filter(Boolean);
  if (segs.length && !segs[segs.length - 1].includes(".")) segs.pop();
  let nodes: Element[] = ctxRoots(ctx);
  for (const seg of segs) nodes = defaultSegment(nodes, seg);
  if (reverse) nodes.reverse();
  return nodes.map((el) => ({ ...ctx, node: el }));
}

/** 列表规则：返回元素/JSON 对象/正则匹配组数组（支持 @js 列表） */
async function evalElements(rule: string, ctx: Ctx): Promise<Ctx[]> {
  if (ruleDepth >= 100) throw new Error("书源规则嵌套过深，已中止");
  ruleDepth++;
  try { return await evalElementsInner(rule, ctx); } finally { ruleDepth--; }
}
async function evalElementsInner(rule: string, ctx: Ctx): Promise<Ctx[]> {
  rule = (rule ?? "").trim();
  if (!rule) return [];
  const sync = evalElementsSync(rule, ctx);
  if (sync !== null) return sync;
  const wholeJs = rule.match(JS_RULE_RE) ?? rule.match(JS_TAG_RE);
  if (wholeJs) {
    const r = await runJs(wholeJs[1], ctx, undefined);
    return jsValueToCtxList(r, ctx);
  }
  // 尾随 @js: 先于连接符/## 拆（同 evalRuleListInner，防 JS 里的 &&/##
  // 被当规则连接符/净化拆坏）
  const tailJs = rule.match(/^([\s\S]+?)@js:([\s\S]*)$/i);
  if (tailJs && tailJs[1].trim()) {
    const base = await evalElements(tailJs[1], ctx);
    const r = await runJs(tailJs[2], ctx,
      base.map((c) => (c.node?.nodeType === 1 ? (c.node as Element).outerHTML : c.raw ?? "")));
    return r == null ? base : jsValueToCtxList(r, ctx);
  }
  const conn = splitConnector(rule);
  if (conn) {
    if (conn.op === "||") {
      for (const part of conn.parts) {
        const r = await evalElements(part, ctx);
        if (r.length) return r;
      }
      return [];
    }
    const lists: Ctx[][] = [];
    for (const part of conn.parts) lists.push(await evalElements(part, ctx));
    if (conn.op === "&&") return lists.flat();
    const out: Ctx[] = [];
    for (let i = 0; lists.some((l) => i < l.length); i++) {
      for (const l of lists) if (i < l.length) out.push(l[i]);
    }
    return out;
  }
  const [main] = splitReplace(rule);
  const jsMatch = main.match(JS_RULE_RE) ?? main.match(JS_TAG_RE);
  if (jsMatch) {
    const r = await runJs(jsMatch[1], ctx, undefined);
    return jsValueToCtxList(r, ctx);
  }
  if (rule.includes("{{")) {
    const out = await renderTemplate(rule, ctx);
    return jsValueToCtxList(out, ctx);
  }
  return [];
}

function getStringSync(rule: string | undefined, ctx: Ctx): string | null {
  if (!rule) return "";
  const t = rule.trim();
  if (EXTRACTS.has(t) && ctx.node?.nodeType === 1) {
    return extractFrom(ctx.node as Element, t, ctx.baseUrl);
  }
  if (ctx.json && typeof ctx.json === "object" && !Array.isArray(ctx.json)
    && /^[a-zA-Z_][\w]*$/.test(t) && t in ctx.json) {
    const v = ctx.json[t];
    return typeof v === "string" ? v : v == null ? "" : JSON.stringify(v);
  }
  const vals = evalRuleListSync(rule, ctx);
  if (vals === null) return null;
  // && 是拼接语义（简介/分类等），其余取第一个有值
  if (!JS_RULE_RE.test(t) && !JS_TAG_RE.test(t) && splitConnector(t)?.op === "&&") {
    return vals.map((v) => v.trim()).filter(Boolean).join("");
  }
  return (vals.find((v) => v.trim()) ?? "").trim();
}

async function getString(rule: string | undefined, ctx: Ctx): Promise<string> {
  if (!rule) return "";
  const sync = getStringSync(rule, ctx);
  if (sync !== null) return sync;
  const vals = await evalRuleList(rule, ctx);
  if (!JS_RULE_RE.test(rule.trim()) && !JS_TAG_RE.test(rule.trim())
    && splitConnector(rule.trim())?.op === "&&") {
    return vals.map((v) => v.trim()).filter(Boolean).join("");
  }
  return (vals.find((v) => v.trim()) ?? "").trim();
}

/** {{key}}/{{page}}/{{规则}}/{{js}} 模板渲染（括号配平，JS 里可带 {}） */
async function renderTemplate(tpl: string, ctx: Ctx): Promise<string> {
  let out = "";
  let rest = tpl;
  for (;;) {
    const start = rest.indexOf("{{");
    if (start < 0) return out + rest;
    let depth = 0, end = -1;
    for (let i = start; i < rest.length - 1; i++) {
      if (rest.startsWith("{{", i)) { depth++; i++; }
      else if (rest.startsWith("}}", i)) { depth--; i++; if (depth === 0) { end = i + 1; break; } }
    }
    if (end < 0) return out + rest;
    out += rest.slice(0, start);
    const expr = rest.slice(start + 2, end - 2).trim();
    if (expr === "key") out += encodeURIComponent(ctx.key ?? "");
    else if (expr === "page") out += String(ctx.page ?? 1);
    else if (/^(@@|@css:|@xpath:|@json:|\$\.|\/\/)/i.test(expr)) {
      // {{}} 内带规则标志的是规则，不是 JS（Legado 规范）
      out += await getString(expr, ctx);
    } else {
      const r = await runJs(expr, ctx, undefined);
      out += jsValueToStrings(r).join("");
    }
    rest = rest.slice(end);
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
    const js = text.match(JS_RULE_RE) ?? text.match(JS_TAG_RE);
    if (js) {
      const r = await runJs(js[1], { ...ctx, baseUrl: source.bookSourceUrl }, undefined);
      text = typeof r === "string" ? r : JSON.stringify(r ?? {});
    }
    const obj = JSON.parse(text) as AnyObj;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = await renderTemplate(String(v), ctx);
    }
    return out;
  } catch { return {}; }
}

interface ResolvedUrl {
  url: string; method: string; body?: string;
  headers: Record<string, string>;
  js?: string; bodyJs?: string;
}

/** Legado URL：@js / 模板 / ,{method,body,headers,js,bodyJs} 后缀 / <a,b> 分页段 */
async function resolveUrl(
  tpl: string, ctx: Ctx, source: LegadoSourceJson, depth = 0,
): Promise<ResolvedUrl> {
  let s = tpl.trim();
  const jsUrl = s.match(JS_RULE_RE) ?? s.match(JS_TAG_RE);
  if (jsUrl && depth < 3) {
    const r = await runJs(jsUrl[1], ctx, undefined);
    return resolveUrl(jsValueToStrings(r).join(""), ctx, source, depth + 1);
  }
  // <第一页,后续页> 段
  s = s.replace(/<([^,<>]*),([^<>]*)>/g, (_, a, b) => ((ctx.page ?? 1) <= 1 ? a : b));
  let method = "GET", body: string | undefined;
  let js: string | undefined, bodyJs: string | undefined;
  let headers = { ...(await parseHeader(source.header, ctx, source)) };
  const optMatch = s.match(/,\s*\{/);
  if (optMatch?.index !== undefined && optMatch.index > 0) {
    const optAt = optMatch.index;
    const optText = s.slice(s.indexOf("{", optAt));
    let opt: AnyObj = null;
    try { opt = JSON.parse(optText); }
    catch {
      // Legado 用 Gson 宽松解析，选项常写单引号/无引号键；源已是可信代码
      try {
        // eslint-disable-next-line @typescript-eslint/no-implied-eval
        opt = new Function(`return (${optText})`)();
      } catch { /* 不是选项后缀，按普通 URL */ }
    }
    if (opt && typeof opt === "object") {
      s = s.slice(0, optAt);
      if (opt.method) method = String(opt.method).toUpperCase();
      if (opt.body != null) {
        body = typeof opt.body === "string" ? opt.body : JSON.stringify(opt.body);
      }
      if (opt.js) js = String(opt.js);
      if (opt.bodyJs) bodyJs = String(opt.bodyJs);
      if (opt.headers) {
        headers = {
          ...headers,
          ...(typeof opt.headers === "string"
            ? await parseHeader(opt.headers, ctx, source) : opt.headers),
        };
      }
      // webView/charset/type/retry 等选项宿主不支持：webView 站先按普通
      // 请求试（不少站能通），charset 转码做不到（见文件头说明）
    }
  }
  s = await renderTemplate(s, ctx);
  if (body) body = await renderTemplate(body, ctx);
  const url = new URL(s, ctx.baseUrl || source.bookSourceUrl).href;
  return { url, method, body, headers, js, bodyJs };
}

/* 同一书源共享的变量/cookie（持久化到 localStorage，登录态靠它） */
interface SourceState { vars: Map<string, string>; cookies: Map<string, string> }
const sourceStates = new Map<string, SourceState>();

function sourceState(source: LegadoSourceJson): SourceState {
  const key = source.bookSourceUrl;
  let st = sourceStates.get(key);
  if (st) return st;
  st = { vars: new Map(), cookies: new Map() };
  try {
    const raw = localStorage.getItem(`manga-reader:legado-state:${key}`);
    if (raw) {
      const obj = JSON.parse(raw) as AnyObj;
      st.vars = new Map(Object.entries(obj.vars ?? {}));
      st.cookies = new Map(Object.entries(obj.cookies ?? {}));
    }
  } catch { /* ignore */ }
  sourceStates.set(key, st);
  return st;
}

function persistSourceState(ctx: Ctx): void {
  if (!ctx.sourceJson || !ctx.vars || !ctx.cookies) return;
  try {
    localStorage.setItem(
      `manga-reader:legado-state:${ctx.sourceJson.bookSourceUrl}`,
      JSON.stringify({
        vars: Object.fromEntries(ctx.vars),
        cookies: Object.fromEntries(ctx.cookies),
      }),
    );
  } catch { /* ignore */ }
}

function mergeCookies(existing: string, add: string): string {
  const jar = new Map<string, string>();
  for (const part of `${existing}; ${add}`.split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    jar.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

/** jar 按域名层级取 cookie：cf_clearance 常种在父域 .bilinovel.net，
 *  请求 host 是 www.bilinovel.net，精确 host 取不到（哔哩 403 排查项）。
 *  从精确 host 逐级往父域合并，精确的优先。 */
function cookieForHost(jar: Map<string, string>, host: string): string {
  const parts = host.split(".");
  let merged = "";
  for (let i = parts.length - 2; i >= 0; i--) {
    const h = parts.slice(i).join(".");
    const c = jar.get(h);
    if (c) merged = mergeCookies(c, merged);
  }
  return merged;
}

/** 补齐 ctx 的共享状态（vars/cookie jar/java），fetchRaw 与 explore @js 共用 */
function ensureCtx(ctx: Ctx, source: LegadoSourceJson): void {
  if (ctx.java && ctx.vars && ctx.cookies) return;
  const state = sourceState(source);
  ctx.vars ??= state.vars;
  ctx.cookies ??= state.cookies;
  ctx.sourceJson ??= source;
  ctx.jsLib ??= source.jsLib;
  ctx.java ??= makeJava(ctx, source);
}

interface RawResponse {
  status: number; body: string; url: string;
  headers: Record<string, string>;
}

/**
 * 同 host 请求串行限速（只限 Legado 文本请求，漫画图片链不走 fetchRaw）。
 * 文库这类站点限流严：详情->目录->正文连发 + 自动缓存下一章并发，
 * 无间隔连打直接 HTTP 429（真机）。遵守源 concurrentRate
 * （"1000"=每秒 1 次、"80/5000"=5 秒 80 次），缺省 800ms 间隔。
 * 队列只罩网络段：JS 解析/规则求值在队列外，java.ajax 嵌套不死锁。
 */
const hostQueues = new Map<string, { chain: Promise<unknown>; lastStart: number }>();

function concurrentIntervalMs(source: LegadoSourceJson): number {
  const raw = (source.concurrentRate ?? "").trim();
  const m = raw.match(/^(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+(?:\.\d+)?))?$/);
  if (m) {
    const interval = m[2] ? parseFloat(m[2]) / Math.max(parseFloat(m[1]), 1)
      : parseFloat(m[1]);
    if (interval > 0) return Math.min(interval, 10000);
  }
  return 800;
}

const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function enqueueHost<T>(
  host: string, intervalMs: number,
  task: (markStart: () => void) => Promise<T>,
): Promise<T> {
  let q = hostQueues.get(host);
  if (!q) { q = { chain: Promise.resolve(), lastStart: 0 }; hostQueues.set(host, q); }
  const queue = q;
  const run = queue.chain.then(async () => {
    const wait = queue.lastStart + intervalMs - Date.now();
    if (wait > 0) await sleepMs(wait);
    queue.lastStart = Date.now();
    return task(() => { queue.lastStart = Date.now(); });
  });
  queue.chain = run.catch(() => { /* 单个请求失败不堵队列 */ });
  return run;
}

/** 429 退避：优先 Retry-After（秒或 HTTP 日期），否则 1.5/3/6 秒 */
function retryAfterMs(headers: Record<string, string>, attempt: number): number {
  const raw = Object.entries(headers)
    .find(([k]) => k.toLowerCase() === "retry-after")?.[1]?.trim();
  if (raw) {
    const secs = Number(raw);
    if (Number.isFinite(secs) && secs >= 0) return Math.min(Math.max(secs * 1000, 1000), 15000);
    const at = Date.parse(raw);
    if (Number.isFinite(at)) return Math.min(Math.max(at - Date.now(), 1000), 15000);
  }
  return [1500, 3000, 6000][Math.min(attempt, 2)];
}

async function fetchRaw(
  tpl: string, ctx: Ctx, source: LegadoSourceJson,
  extra?: { method?: string; body?: string; headers?: Record<string, string> },
): Promise<RawResponse> {
  ensureCtx(ctx, source);
  const resolved = await resolveUrl(tpl, ctx, source);
  let { url, method, body, headers } = resolved;
  if (extra?.method) method = extra.method;
  if (extra?.body !== undefined) body = extra.body;
  if (extra?.headers) headers = { ...headers, ...extra.headers };
  // UrlOption.js：请求前改 url/method/body/headerMap
  if (resolved.js) {
    const headerMap = makeMapLike(headers);
    const java2 = { ...ctx.java, url, method, body: body ?? "", headerMap, __urlOption: true };
    await runJs(resolved.js, { ...ctx, java: java2 }, url);
    url = new URL(String(java2.url), ctx.baseUrl || source.bookSourceUrl).href;
    method = String(java2.method || method).toUpperCase();
    body = java2.body ? String(java2.body) : body;
    headers = Object.fromEntries(headerMap.entries());
  }
  const cookie = ctx.cookies ? cookieForHost(ctx.cookies, hostOf(url)) : "";
  const cookieKey = Object.keys(headers).find((k) => k.toLowerCase() === "cookie");
  if (cookie && !cookieKey) {
    headers = { ...headers, Cookie: cookie };
  } else if (cookie && cookieKey) {
    // header 脚本自己拼了 Cookie（哔哩 night=0+getCookie）：jar 里有而
    // header 里缺的补进去，cf_clearance 不能被脚本的拼法漏掉
    headers = { ...headers, [cookieKey]: mergeCookies(cookie, headers[cookieKey]) };
  }
  // 总超时兜底：Rust 层 GET 网络失败重试 5 次×单次超时，被 CF 拦/掐连接时
  // 不兜底会骨架屏转几分钟。35 秒没结果就报错（后台请求自行结束）。
  // 带 cf_clearance 时 UA 强制换成网页登录 WebView 的实际 UA（保存于
  // vars.webLoginUa）：源 header 自拼的桌面 UA 与过验证 UA 不一致必 403，
  // 配套 sec-ch-ua* 一并删（applyWebLoginUa 内处理）。
  const reqHeaders = applyWebLoginUa(
    { "User-Agent": DEFAULT_UA, ...headers }, cookie, ctx.vars?.get("webLoginUa"));
  // 带 cf_clearance 的请求走安卓原生网络栈：rustls 的 TLS 指纹与
  // Chrome 差太远，CF 可能认 cookie 不认指纹仍 403（哔哩真机）。
  // 原生通道失败回退 Rust，不挡正常请求。
  const doFetchOnce = async (): Promise<RawResponse> => {
    if (/(^|;\s*)cf_clearance=/.test(cookie)) {
      try {
        const r = await nativeHttpRequest(method, url, reqHeaders, body);
        return { status: r.status, body: r.body, headers: r.headers ?? {}, url };
      } catch { /* 回退 Rust 通道 */ }
    }
    const r = await httpRequest(method, url, reqHeaders, body, { timeoutMs: 20000 });
    return { status: r.status, body: r.body, headers: r.headers ?? {}, url };
  };
  // 同 host 串行限速 + 429 退避重试（最多重试 3 次）：文库连发即 429，
  // 直接报错让用户手动重试只会再撞限流。退避期间占队列，后续请求顺延。
  const r = await enqueueHost(hostOf(url), concurrentIntervalMs(source),
    async (markStart) => {
      for (let attempt = 0; ; attempt++) {
        if (attempt > 0) markStart();
        const resp = await Promise.race([
          doFetchOnce(),
          new Promise<never>((_, reject) => setTimeout(
            () => reject(new Error(
              `请求超时（35 秒）：${url}。站点可能拦截当前网络（VPN 出口/地区），可关 VPN/换节点或换个书源重试`,
            )), 35000)),
        ]);
        if (resp.status !== 429 || attempt >= 3) return resp;
        await sleepMs(retryAfterMs(resp.headers, attempt));
      }
    });
  const respHeaders = r.headers ?? {};
  // 存 Set-Cookie 进 jar（登录/防爬 cookie 靠它续命）
  const setCookie = Object.entries(respHeaders)
    .find(([k]) => k.toLowerCase() === "set-cookie")?.[1];
  if (setCookie && ctx.cookies) {
    const pairs = setCookie.split(/,(?=\s*[^;,=]+?=)/)
      .map((c) => c.split(";")[0].trim()).filter((c) => c.includes("="));
    if (pairs.length) {
      const host = hostOf(url);
      ctx.cookies.set(host, mergeCookies(ctx.cookies.get(host) ?? "", pairs.join("; ")));
      persistSourceState(ctx);
    }
  }
  let finalBody = r.body;
  // UrlOption.bodyJs：响应后处理，result/src 是响应体，返回新响应体
  if (resolved.bodyJs && r.status >= 200 && r.status < 400) {
    const respCtx = makeCtx(finalBody, url, ctx, source);
    const out = await runJs(resolved.bodyJs, respCtx, finalBody);
    if (typeof out === "string" && out) finalBody = out;
  }
  return { status: r.status, body: finalBody, url, headers: respHeaders };
}

async function fetchCtx(
  tpl: string, ctx: Ctx, source: LegadoSourceJson,
): Promise<Ctx> {
  const r = await fetchRaw(tpl, ctx, source);
  const cfChallenge = /just a moment|enable javascript and cookies|cf-challenge|attention required/i
    .test(r.body.slice(0, 4096));
  if (r.status < 200 || r.status >= 400 || cfChallenge) {
    if (r.status === 429) {
      throw new Error("站点限流（HTTP 429），已自动退避重试仍被拦：请稍等一会儿再试，连点重试只会延长限流");
    }
    const hint = (r.status === 403 || cfChallenge)
      ? (source.loginUrl
        ? "。站点有人机验证：去源管理点这个源的「网页登录」，过验证/登录后再试"
        : "。站点拦截当前网络（常见于 Cloudflare 拦 VPN 出口），可关 VPN/换节点或换个书源")
      : "";
    throw new Error(`请求失败（HTTP ${r.status}）：${r.url}${hint}`);
  }
  return makeCtx(r.body, r.url, ctx, source);
}

/** Java Map 垫片：put/get/remove/containsKey + 属性访问 */
function makeMapLike(init: Record<string, string> = {}): AnyObj {
  const map = new Map(Object.entries(init));
  const proxy: AnyObj = new Proxy(map, {
    get(target, prop) {
      if (prop === "put") return (k: string, v: AnyObj) => { target.set(k, String(v)); return v; };
      if (prop === "putAll") return (o: AnyObj) => {
        const entries = o instanceof Map ? o.entries() : Object.entries(o ?? {});
        for (const [k, v] of entries) target.set(k, String(v));
      };
      if (prop === "containsKey") return (k: string) => target.has(k);
      if (prop === "keySet") return () => [...target.keys()];
      if (prop === "values") return () => [...target.values()];
      if (prop === "toString") return () => JSON.stringify(Object.fromEntries(target));
      const v = (target as AnyObj)[prop];
      if (typeof v === "function") return v.bind(target);
      if (v !== undefined) return v;
      return target.get(prop as string);
    },
    set(target, prop, value) {
      target.set(prop as string, String(value));
      return true;
    },
  });
  return proxy;
}

function makeSourceObject(ctx: Ctx): AnyObj {
  const src = ctx.sourceJson;
  const vars = ctx.vars ?? new Map<string, string>();
  const loginMap = () => {
    try { return JSON.parse(vars.get("loginHeader") ?? "{}"); } catch { return {}; }
  };
  return {
    bookSourceName: src?.bookSourceName ?? "",
    bookSourceUrl: src?.bookSourceUrl ?? ctx.baseUrl,
    bookSourceGroup: src?.bookSourceGroup ?? "",
    getKey: () => src?.bookSourceUrl ?? ctx.baseUrl,
    getVariable: () => vars.get("sourceVariable") ?? null,
    setVariable: (v: string) => { vars.set("sourceVariable", String(v ?? "")); persistSourceState(ctx); },
    getLoginHeader: () => vars.get("loginHeader") ?? null,
    putLoginHeader: (h: string) => { vars.set("loginHeader", String(h ?? "")); persistSourceState(ctx); },
    removeLoginHeader: () => { vars.delete("loginHeader"); persistSourceState(ctx); },
    getLoginHeaderMap: () => makeMapLike(loginMap()),
    getLoginInfo: () => vars.get("loginInfo") ?? null,
    putLoginInfo: (info: string) => { vars.set("loginInfo", String(info ?? "")); persistSourceState(ctx); },
    removeLoginInfo: () => { vars.delete("loginInfo"); persistSourceState(ctx); },
    getLoginInfoMap: () => {
      try { return makeMapLike(JSON.parse(vars.get("loginInfo") ?? "{}")); }
      catch { return makeMapLike(); }
    },
    getHeaderMap: () => {
      try { return makeMapLike(JSON.parse(src?.header ?? "{}")); }
      catch { return makeMapLike(); }
    },
    refreshJSLib: () => clearJsLibCache(),
  };
}

function makeCookieObject(ctx: Ctx): AnyObj {
  const jar = ctx.cookies ?? new Map<string, string>();
  return {
    getCookie: (url: string) => cookieForHost(jar, hostOf(url)),
    getKey: (url: string, key: string) => {
      const hit = cookieForHost(jar, hostOf(url)).split(";")
        .map((p) => p.trim()).find((p) => p.startsWith(`${key}=`));
      return hit ? hit.slice(key.length + 1) : null;
    },
    setCookie: (url: string, cookie: string) => {
      const host = hostOf(url);
      jar.set(host, mergeCookies(jar.get(host) ?? "", cookie));
      persistSourceState(ctx);
    },
    replaceCookie: (url: string, cookie: string) => {
      jar.set(hostOf(url), cookie);
      persistSourceState(ctx);
    },
    removeCookie: (url: string) => { jar.delete(hostOf(url)); persistSourceState(ctx); },
  };
}

const cacheMemory = new Map<string, AnyObj>();
function makeCacheObject(): AnyObj {
  const read = (key: string): string | null => {
    try {
      const raw = localStorage.getItem(`manga-reader:legado-cache:${key}`);
      if (!raw) return null;
      const obj = JSON.parse(raw) as AnyObj;
      if (obj.exp && obj.exp < Date.now()) return null;
      return obj.value ?? null;
    } catch { return null; }
  };
  const write = (key: string, value: AnyObj, saveTime?: number) => {
    try {
      localStorage.setItem(`manga-reader:legado-cache:${key}`, JSON.stringify({
        value: String(value ?? ""),
        exp: saveTime ? Date.now() + saveTime * 1000 : 0,
      }));
    } catch { /* ignore */ }
  };
  return {
    put: write, get: read,
    delete: (key: string) => {
      try { localStorage.removeItem(`manga-reader:legado-cache:${key}`); } catch { /* ignore */ }
    },
    putFile: write, getFile: read,
    putMemory: (key: string, value: AnyObj) => { cacheMemory.set(key, value); },
    getFromMemory: (key: string) => cacheMemory.get(key) ?? null,
    deleteMemory: (key: string) => { cacheMemory.delete(key); },
  };
}

/** 中文数字 -> 数（java.toNumChapter 用） */
function chineseToNum(s: string): number {
  const digits: Record<string, number> = {
    零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5,
    六: 6, 七: 7, 八: 8, 九: 9,
  };
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
  let total = 0, section = 0, num = 0;
  for (const ch of s) {
    if (ch in digits) num = digits[ch];
    else if (ch in units) {
      const u = units[ch];
      if (u === 10000) { section = (section + num) * u; total += section; section = 0; }
      else section += (num || 1) * u;
      num = 0;
    }
  }
  return total + section + num;
}

function unsupported(name: string): () => never {
  return () => {
    throw new Error(`暂不支持 java.${name}（宿主无 WebView/Android 能力），该书源此功能不可用`);
  };
}

/** java.* 扩展对象（对照 Legado JsExtensions/JsEncodeUtils/AnalyzeRule） */
function makeJava(ctx: Ctx, source: LegadoSourceJson): AnyObj {
  const subCtx = (content: AnyObj, baseUrl?: string): Ctx => {
    if (content === undefined || content === null) {
      return baseUrl ? { ...ctx, baseUrl } : ctx;
    }
    if (isElementLike(content)) return { ...ctx, node: content, baseUrl: baseUrl ?? ctx.baseUrl };
    if (content.__element) return { ...ctx, node: content.__element, baseUrl: baseUrl ?? ctx.baseUrl };
    if (content.__isDollar) {
      return { ...ctx, node: content[0], baseUrl: baseUrl ?? ctx.baseUrl };
    }
    if (typeof content === "object") {
      return { ...ctx, node: undefined, json: content, raw: JSON.stringify(content), baseUrl: baseUrl ?? ctx.baseUrl };
    }
    return makeCtx(String(content), baseUrl ?? ctx.baseUrl, ctx, source);
  };
  const strResponse = (r: RawResponse): AnyObj => ({
    body: () => r.body,
    code: () => r.status,
    statusCode: () => r.status,
    message: () => "",
    url: () => r.url,
    headers: () => makeMapLike(r.headers),
    header: (name: string) => Object.entries(r.headers)
      .find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1] ?? null,
    cookies: () => makeMapLike(),
    raw: () => r,
    toString: () => r.body,
  });
  const java: AnyObj = {
    /* 规则解析（同步，与 Legado 一致；含 JS 的规则返回 Promise） */
    getString: (rule: string, content?: AnyObj, isUrl?: boolean) => {
      const c = subCtx(content);
      const sync = getStringSync(rule, c);
      const done = (v: string) => (isUrl && v ? absUrl(v, c.baseUrl) : v);
      return sync !== null ? done(sync) : getString(rule, c).then(done);
    },
    getStringList: (rule: string, content?: AnyObj, isUrl?: boolean) => {
      const c = subCtx(content);
      const sync = evalRuleListSync(rule, c);
      const done = (vals: string[]) => (isUrl ? vals.map((v) => absUrl(v, c.baseUrl)) : vals);
      return sync !== null ? done(sync) : evalRuleList(rule, c).then(done);
    },
    getElement: (rule: string) => {
      const sync = evalElementsSync(rule, ctx);
      const pick = (list: Ctx[]) => {
        const node = list[0]?.node;
        return node?.nodeType === 1 ? wrapElement(node as Element, ctx) : null;
      };
      return sync !== null ? pick(sync) : evalElements(rule, ctx).then(pick);
    },
    getElements: (rule: string) => {
      const sync = evalElementsSync(rule, ctx);
      const conv = (list: Ctx[]) => wrapElements(
        list.map((c) => c.node).filter((n) => n?.nodeType === 1) as Element[], ctx);
      return sync !== null ? conv(sync) : evalElements(rule, ctx).then(conv);
    },
    setContent: (content: AnyObj, baseUrl?: string) => {
      const c = subCtx(content, baseUrl);
      ctx.node = c.node; ctx.json = c.json; ctx.raw = c.raw; ctx.baseUrl = c.baseUrl;
      return java;
    },
    // java.get(key) 取变量；java.get(url, headers) 发请求（Legado 两处同名）
    get: (key: string, headers?: AnyObj) => (headers !== undefined
      ? fetchRaw(key, ctx, source, {
          headers: headers instanceof Map ? Object.fromEntries(headers) : headers,
        }).then((r) => ({
          body: () => r.body, code: () => r.status, statusCode: () => r.status,
          headers: () => makeMapLike(r.headers), toString: () => r.body,
        }))
      : (ctx.vars?.get(key) ?? "")),
    put: (key: string, value: AnyObj) => {
      ctx.vars?.set(key, String(value ?? ""));
      persistSourceState(ctx);
      return String(value ?? "");
    },
    getVariable: (key: string) => ctx.vars?.get(key) ?? "",
    setVariable: (key: string, value: AnyObj) => java.put(key, value),
    reGetBook: () => {}, refreshTocUrl: () => {}, refreshContent: () => {},
    /* 网络（异步，返回 Promise；书源里同步取返回值处需 await） */
    ajax: async (url: string) => (await fetchRaw(url, ctx, source)).body,
    ajaxAll: async (urls: string[]) => Promise.all(
      [...urls].map(async (u) => strResponse(await fetchRaw(u, ctx, source)))),
    connect: async (url: string, headers?: AnyObj) => strResponse(
      await fetchRaw(url, ctx, source, {
        headers: headers instanceof Map ? Object.fromEntries(headers) : headers,
      })),
    post: async (url: string, body?: AnyObj, headers?: AnyObj) => strResponse(
      await fetchRaw(url, ctx, source, {
        method: "POST",
        body: typeof body === "string" ? body : JSON.stringify(body ?? {}),
        headers: headers instanceof Map ? Object.fromEntries(headers) : headers,
      })),
    head: async (url: string, headers?: AnyObj) => strResponse(
      await fetchRaw(url, ctx, source, {
        method: "HEAD",
        headers: headers instanceof Map ? Object.fromEntries(headers) : headers,
      })),
    importScript: async (url: string) => {
      const abs = absUrl(url, ctx.baseUrl || source.bookSourceUrl);
      if (!/^https?:\/\//.test(abs)) throw new Error(`java.importScript 只支持网络脚本：${url}`);
      return fetchJsLibUrl(abs);
    },
    cacheFile: async (url: string) => (await fetchRaw(url, ctx, source)).body,
    downloadFile: async (url: string) => (await fetchRaw(url, ctx, source)).body,
    webView: unsupported("webView"),
    webViewGetSource: unsupported("webViewGetSource"),
    webViewGetOverrideUrl: unsupported("webViewGetOverrideUrl"),
    startBrowserAwait: unsupported("startBrowserAwait"),
    getVerificationCode: unsupported("getVerificationCode"),
    queryTTF: unsupported("queryTTF"),
    replaceFont: unsupported("replaceFont"),
    createAsymmetricCrypto: unsupported("createAsymmetricCrypto"),
    createSign: unsupported("createSign"),
    readTxtFile: unsupported("readTxtFile"),
    deleteFile: unsupported("deleteFile"),
    getTxtInFolder: unsupported("getTxtInFolder"),
    unzipFile: unsupported("unzipFile"),
    unArchiveFile: unsupported("unArchiveFile"),
    startBrowser: (url: string) => { try { window.open(url, "_blank"); } catch { /* ignore */ } },
    openUrl: (url: string) => { try { window.open(url, "_blank"); } catch { /* ignore */ } },
    searchBook: unsupported("searchBook"),
    addBook: unsupported("addBook"),
    /* 调试/提示 */
    log: (msg: AnyObj) => { console.log("[legado]", msg); return msg; },
    logType: (v: AnyObj) => { console.log("[legado type]", typeof v); },
    toast: (msg: AnyObj) => { console.log("[legado toast]", msg); },
    longToast: (msg: AnyObj) => { console.log("[legado toast]", msg); },
    /* 编码/摘要/加密（同步） */
    base64Encode: (s: AnyObj) => bytesToBase64(toBytes(s)),
    base64Decode: (s: string) => utf8Decode(base64ToBytes(String(s))),
    base64DecodeToByteArray: (s: string) => base64ToBytes(String(s)),
    hexEncodeToString: (s: AnyObj) => bytesToHex(toBytes(s)),
    hexDecodeToString: (hex: string) => utf8Decode(hexToBytes(String(hex))),
    hexDecodeToByteArray: (hex: string) => hexToBytes(String(hex)),
    parseHex: (hex: string) => hexToBytes(String(hex)),
    strToBytes: (s: string) => utf8Encode(String(s)),
    bytesToStr: (b: AnyObj) => utf8Decode(toBytes(b)),
    intToBytes: (n: number) => {
      const b = new Uint8Array(4);
      new DataView(b.buffer).setInt32(0, n, false);
      return b;
    },
    longToBytes: (n: number) => {
      const b = new Uint8Array(8);
      new DataView(b.buffer).setBigInt64(0, BigInt(Math.trunc(n)), false);
      return b;
    },
    md5Encode: (s: AnyObj) => bytesToHex(digestBytes(s, "md5")),
    md5Encode16: (s: AnyObj) => bytesToHex(digestBytes(s, "md5")).slice(8, 24),
    digestHex: (data: AnyObj, algorithm: string) => bytesToHex(digestBytes(data, algorithm)),
    digestBase64Str: (data: AnyObj, algorithm: string) => bytesToBase64(digestBytes(data, algorithm)),
    HMacHex: (data: AnyObj, a: AnyObj, b?: AnyObj) => {
      const { algo, key } = hmacArgs(a, b);
      return bytesToHex(hmacBytes(toBytes(key), toBytes(data), algo));
    },
    HMacBase64: (data: AnyObj, a: AnyObj, b?: AnyObj) => {
      const { algo, key } = hmacArgs(a, b);
      return bytesToBase64(hmacBytes(toBytes(key), toBytes(data), algo));
    },
    createSymmetricCrypto: (t: string, key: AnyObj, iv?: AnyObj) => symmetricCrypto(t, key, iv),
    aesBase64DecodeToString: (data: string, key: AnyObj, iv: AnyObj) =>
      symmetricCrypto("AES/CBC/PKCS5Padding", key, iv).decryptStr(data),
    aesDecodeToString: (data: AnyObj, key: AnyObj, iv: AnyObj) =>
      symmetricCrypto("AES/CBC/PKCS5Padding", key, iv).decryptStr(data),
    encodeURI: (s: string) => encodeURI(String(s)),
    /* 格式化/标识 */
    timeFormat: (time: AnyObj, format?: string) => formatTime(time, format),
    timeFormatUTC: (time: AnyObj, format?: string) => formatTime(time, format, true),
    htmlFormat: (s: string) => htmlToParagraphs(String(s ?? "")).map(stripRichText).join("\n"),
    toNumChapter: (s: string) => {
      const t = String(s ?? "");
      const digit = t.match(/\d+/);
      if (digit) return parseInt(digit[0], 10);
      const cn = t.match(/[零一二两三四五六七八九十百千万]+/);
      return cn ? chineseToNum(cn[0]) : 0;
    },
    randomUUID: () => crypto.randomUUID(),
    androidId: () => {
      try {
        let id = localStorage.getItem("manga-reader:legado-android-id");
        if (!id) {
          id = bytesToHex(crypto.getRandomValues(new Uint8Array(8)));
          localStorage.setItem("manga-reader:legado-android-id", id);
        }
        return id;
      } catch { return "0000000000000000"; }
    },
    getWebViewUA: () => ctx.vars?.get("webLoginUa") || navigator.userAgent,
    // 繁简转换无字典，原文返回（至少可读，见报告说明）
    t2s: (s: string) => String(s ?? ""),
    s2t: (s: string) => String(s ?? ""),
    toURL: (url: string, base?: string) => {
      const u = new URL(url, base ?? ctx.baseUrl);
      return Object.assign(u, {
        getHost: () => u.host, getProtocol: () => u.protocol.replace(":", ""),
        getPath: () => u.pathname, getQuery: () => u.search.slice(1),
      });
    },
    getCookie: (url: string) => makeCookieObject(ctx).getCookie(url),
  };
  return java;
}

function hmacArgs(a: AnyObj, b?: AnyObj): { algo: string; key: AnyObj } {
  // Legado 签名 HMacHex(data, algorithm, key)；少数源写 (data, key, algorithm)
  const norm = (s: AnyObj) => String(s ?? "").toLowerCase().replace(/[-_]/g, "").replace(/^hmac/, "");
  const known = ["md5", "sha1", "sha256", "sha512"];
  if (b !== undefined && known.includes(norm(a))) return { algo: norm(a), key: b };
  if (b !== undefined && known.includes(norm(b))) return { algo: norm(b), key: a };
  return { algo: "sha256", key: a };
}

function formatTime(time: AnyObj, format?: string, utc = false): string {
  const ts = typeof time === "number" ? time : Date.parse(String(time));
  if (Number.isNaN(ts)) return String(time ?? "");
  const d = new Date(ts < 1e12 ? ts * 1000 : ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  const parts: Record<string, string> = utc ? {
    yyyy: String(d.getUTCFullYear()), MM: pad(d.getUTCMonth() + 1), dd: pad(d.getUTCDate()),
    HH: pad(d.getUTCHours()), mm: pad(d.getUTCMinutes()), ss: pad(d.getUTCSeconds()),
  } : {
    yyyy: String(d.getFullYear()), MM: pad(d.getMonth() + 1), dd: pad(d.getDate()),
    HH: pad(d.getHours()), mm: pad(d.getMinutes()), ss: pad(d.getSeconds()),
  };
  const fmt = format || "yyyy-MM-dd HH:mm";
  return fmt.replace(/yyyy|MM|dd|HH|mm|ss/g, (k) => parts[k]);
}

function makeCtx(body: string, baseUrl: string, parent: Partial<Ctx>, source: LegadoSourceJson): Ctx {
  const state = sourceState(source);
  const ctx: Ctx = {
    baseUrl, raw: body, key: parent.key, page: parent.page,
    jsLib: source.jsLib, java: null as AnyObj,
    sourceJson: source,
    book: parent.book, chapter: parent.chapter, title: parent.title,
    vars: parent.vars ?? state.vars,
    cookies: parent.cookies ?? state.cookies,
  };
  const trimmed = body.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try { ctx.json = JSON.parse(trimmed); } catch { /* 当 HTML */ }
  }
  if (ctx.json === undefined) {
    ctx.node = new DOMParser().parseFromString(body, "text/html");
  }
  ctx.java = makeJava(ctx, source);
  return ctx;
}

function absUrl(v: string, base: string): string {
  if (!v) return "";
  try { return new URL(v, base).href; } catch { return v; }
}


/** kind 标签拆分：不拆「总字数:9.9 万」这类带空格的词 */
function splitKind(kind: string): string[] {
  return cleanTags([kind]);
}

/**
 * 封面 URL 清理 + 防盗链头注册（照 Legado：封面经 AnalyzeUrl 加载，
 * 带书源 header、URL 后缀 ,{headers} 选项与 cookie）。
 * 此前只把 coverUrl 原样交给 CachedImage：幻梦等源的 header 是
 * @js 形式（UA/Referer 等），封面通道一个头都不带，图床 403，
 * 轮播/网格/详情封面全空白（正文请求带头所以能读）。
 * 这里解析后缀选项、补 Referer=书源站与 cookie jar，注册到
 * imageConfig，platform 图片通道自动补头；返回干净的绝对 URL。
 */
/** 书源 header 解析缓存（@js header 一页封面只执行一次，60 秒内复用） */
const coverHeaderCache = new Map<string, { at: number; p: Promise<Record<string, string>> }>();
function sourceCoverHeaders(
  ctx: Ctx, source: LegadoSourceJson,
): Promise<Record<string, string>> {
  const key = `${source.bookSourceUrl}\n${source.header ?? ""}`;
  const hit = coverHeaderCache.get(key);
  if (hit && Date.now() - hit.at < 60000) return hit.p;
  const p = parseHeader(source.header, ctx, source);
  coverHeaderCache.set(key, { at: Date.now(), p });
  return p;
}

async function resolveCover(
  raw: string, ctx: Ctx, source: LegadoSourceJson,
): Promise<string | undefined> {
  let s = (raw ?? "").trim().replace(/\\\//g, "/").replace(/&amp;/g, "&");
  if (!s) return undefined;
  let optHeaders: Record<string, string> = {};
  const optMatch = s.match(/,\s*\{/);
  if (optMatch?.index !== undefined && optMatch.index > 0) {
    const optText = s.slice(s.indexOf("{", optMatch.index));
    let opt: AnyObj = null;
    try { opt = JSON.parse(optText); }
    catch {
      try {
        // eslint-disable-next-line @typescript-eslint/no-implied-eval
        opt = new Function(`return (${optText})`)();
      } catch { /* 不是选项后缀，按普通 URL */ }
    }
    if (opt && typeof opt === "object") {
      s = s.slice(0, optMatch.index).trim();
      if (opt.headers) {
        optHeaders = typeof opt.headers === "string"
          ? await parseHeader(opt.headers, ctx, source)
          : Object.fromEntries(
              Object.entries(opt.headers as Record<string, unknown>)
                .filter(([, v]) => v != null)
                .map(([k, v]) => [k, String(v)]));
      }
    }
  }
  const url = absUrl(s.startsWith("//") ? `https:${s}` : s, ctx.baseUrl);
  if (!/^https?:\/\//i.test(url)) return url || undefined;
  const headers: Record<string, string> = {
    ...(await sourceCoverHeaders(ctx, source)),
    ...optHeaders,
  };
  if (!Object.keys(headers).some((k) => k.toLowerCase() === "referer")) {
    headers.Referer = source.bookSourceUrl;
  }
  const cookie = ctx.cookies?.get(hostOf(url))
    ?? ctx.cookies?.get(hostOf(source.bookSourceUrl));
  if (cookie && !Object.keys(headers).some((k) => k.toLowerCase() === "cookie")) {
    headers.Cookie = cookie;
  }
  registerImageConfig(url, { headers });
  return url;
}

async function bookList(
  rule: AnyObj, ctx: Ctx, sourceId: string, source: LegadoSourceJson,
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
      coverUrl: await resolveCover(await getString(rule.coverUrl, item), item, source),
      author: author || undefined,
      status: [kind, last].filter(Boolean).join(" · ") || undefined,
      tags: kind ? splitKind(kind) : undefined,
    });
  }
  return out;
}

/** 富文本安全子集：只保留颜色（font color / span style color）与加粗（b/strong），
 *  以 <font color="#rrggbb"> / <b> 标记内嵌在段落字符串里，阅读器解析渲染；
 *  其余标签/属性一律丢弃，文本中的 <>& 转义，防注入。 */
const RICH_NAMED_COLORS: Record<string, string> = {
  red: "#d81e3c", blue: "#2456c8", green: "#1e7d32", black: "#111111",
  gray: "#777777", grey: "#777777", orange: "#e65100", purple: "#7b1fa2",
  pink: "#d81b60", brown: "#6d4c41", crimson: "#c21807", darkred: "#8b0000",
};
function sanitizeRichColor(raw: string): string | null {
  const v = String(raw ?? "").trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  if (/^#[0-9a-f]{3}$/.test(v)) return "#" + [...v.slice(1)].map((c) => c + c).join("");
  const rgb = v.match(/^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/);
  if (rgb) return "#" + rgb.slice(1).map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("");
  return RICH_NAMED_COLORS[v] ?? null;
}
export function stripRichText(s: string): string {
  return String(s ?? "")
    .replace(/<\/?(?:font|b)(?:\s[^>]*)?>/gi, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}
function escapeRichText(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 正文 HTML/文本 → 段落：<br>/<p> 分段，去标签实体（保留颜色/加粗标记），滤广告行 */
export function htmlToParagraphs(html: string): string[] {
  const cleaned = String(html ?? "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "");
  const doc = new DOMParser().parseFromString(cleaned, "text/html");
  const BLOCK = new Set(["P", "DIV", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "TR", "BLOCKQUOTE", "SECTION", "ARTICLE"]);
  const walk = (node: Node): string => {
    if (node.nodeType === 3) return escapeRichText(node.textContent ?? "");
    if (node.nodeType !== 1) return "";
    const el = node as Element;
    const tag = el.tagName.toUpperCase();
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "IMG") return "";
    if (tag === "BR") return "\n";
    let inner = [...el.childNodes].map(walk).join("");
    if (tag === "B" || tag === "STRONG") inner = inner.trim() ? `<b>${inner}</b>` : inner;
    let color: string | null = null;
    if (tag === "FONT") color = sanitizeRichColor(el.getAttribute("color") ?? "");
    else if (tag === "SPAN" || tag === "P" || tag === "DIV") {
      const m = (el.getAttribute("style") ?? "").match(/(?:^|;)\s*color\s*:\s*([^;]+)/i);
      if (m) color = sanitizeRichColor(m[1]);
    }
    if (color && inner.trim()) inner = `<font color="${color}">${inner}</font>`;
    if (BLOCK.has(tag)) inner = `\n${inner}\n`;
    return inner;
  };
  const text = doc.body ? walk(doc.body) : cleaned.replace(/<[^>]+>/g, "");
  return text
    .split(/\n+/)
    .map((p) => p.replace(/[\u00a0\u3000]/g, " ").trim())
    .filter((p) => {
      const plain = stripRichText(p).trim();
      return plain && !/^(请记住|本站|最新章节|手机阅读|一秒记住|天才一秒|笔趣阁|www\.|https?:\/\/)/.test(plain);
    });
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
  const base: Partial<Ctx> = { sourceJson: source, jsLib: source.jsLib };
  const bookFor = (mangaId: string, extra: AnyObj = {}): AnyObj => ({
    bookUrl: mangaId, tocUrl: mangaId,
    origin: source.bookSourceUrl, originName: source.bookSourceName,
    name: "", author: "", kind: "", coverUrl: "", intro: "",
    latestChapterTitle: "", type: 0, ...extra,
  });
  /** ruleBookInfo.init 等预处理：JS 返回 JSON 对象后字段规则按裸键取 */
  const applyInit = async (ctx: Ctx, rule: AnyObj): Promise<Ctx> => {
    const init = rule?.init ?? rule?.bookInfoInit;
    if (!init) return ctx;
    const t = String(init).trim();
    const js = t.match(JS_RULE_RE) ?? t.match(JS_TAG_RE);
    if (js) {
      const r = await runJs(js[1], ctx, undefined);
      if (r && typeof r === "object" && !Array.isArray(r) && !r.__isDollar) {
        return { ...ctx, node: undefined, json: r, raw: JSON.stringify(r) };
      }
      if (typeof r === "string" && r.trim()) {
        const trimmed = r.trim();
        if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
          try {
            return { ...ctx, node: undefined, json: JSON.parse(trimmed), raw: trimmed };
          } catch { /* 当 HTML */ }
        }
        return makeCtx(r, ctx.baseUrl, ctx, source);
      }
      return ctx;
    }
    if (t.startsWith(":")) {
      const items = await evalElements(t, ctx);
      return items[0] ?? ctx;
    }
    return ctx;
  };
  let infoCache: { url: string; at: number; ctx: Promise<Ctx> } | null = null;
  const bookCtx = (mangaId: string): Promise<Ctx> => {
    if (infoCache?.url === mangaId && Date.now() - infoCache.at < 20000) {
      return infoCache.ctx;
    }
    const ctx = fetchCtx(mangaId,
      { ...base, baseUrl: source.bookSourceUrl, book: bookFor(mangaId) } as Ctx, source);
    infoCache = { url: mangaId, at: Date.now(), ctx };
    ctx.catch(() => { if (infoCache?.ctx === ctx) infoCache = null; });
    return ctx;
  };
  const explore: ExploreSection[] = [];
  const exploreJs = typeof source.exploreUrl === "string"
    ? source.exploreUrl.trim().match(/^@js:([\s\S]+)$/)?.[1]
      ?? source.exploreUrl.trim().match(/^<js>([\s\S]+)<\/js>$/)?.[1]
    : undefined;
  if (exploreJs && source.ruleExplore?.bookList) {
    // exploreUrl @js（轻小说文库等）：JS 现抓分类页返回 [{title,url}] JSON。
    // 分区要联网才知道，先放一个占位分区，load 时执行 JS 把真实分区
    // 原地替换进 explore 数组（下次进首页/源选择器即是真实分类），
    // 本次先加载第一个真实分区。
    let resolved: ExploreEntry[] | null = null;
    const sectionFor = (e: ExploreEntry): ExploreSection => ({
      title: e.title,
      async load(page) {
        const ctx = await fetchCtx(e.url,
          { ...base, baseUrl: source.bookSourceUrl, page } as Ctx, source);
        const items = await bookList(source.ruleExplore, ctx, id, source);
        return { items, hasMore: items.length > 0 && e.url.includes("{{page}}") };
      },
    });
    explore.push({
      title: "发现",
      async load(page) {
        if (!resolved) {
          const ctx = { ...base, baseUrl: source.bookSourceUrl, page } as Ctx;
          ensureCtx(ctx, source);
          let out: unknown;
          try {
            out = await runJs(exploreJs, ctx, undefined);
          } catch (e) {
            // explore JS 拿到 CF 验证页时正则 match 为 null 取 [0] 等，
            // 裸 TypeError 对用户没意义：翻译成可读提示引导网页登录
            const msg = e instanceof Error ? e.message : String(e);
            throw new Error(source.loginUrl
              ? `发现页加载失败（${msg}）：站点可能有人机验证，先去源管理点这个源的「网页登录」过验证后再试`
              : `发现页加载失败（${msg}）`);
          }
          const text = typeof out === "string" ? out : JSON.stringify(out ?? []);
          resolved = parseExploreUrl(text).slice(0, 100);
          if (!resolved.length) {
            throw new Error(`书源「${source.bookSourceName}」发现页为空（站点可能有人机验证，先去源管理「网页登录」过验证）`);
          }
          explore.splice(0, explore.length, ...resolved.map(sectionFor));
        }
        return explore[0].load(page);
      },
    });
  } else if (source.exploreUrl && source.ruleExplore?.bookList) {
    // exploreUrl：JSON 数组 / 多行标题::URL / && 分隔，见 parseExploreUrl
    for (const e of parseExploreUrl(source.exploreUrl).slice(0, 100)) {
      explore.push({
        title: e.title,
        async load(page) {
          const ctx = await fetchCtx(e.url,
            { ...base, baseUrl: source.bookSourceUrl, page } as Ctx, source);
          const items = await bookList(source.ruleExplore, ctx, id, source);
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
      return bookList(source.ruleSearch, ctx, id, source);
    },
    async detail(mangaId) {
      const rule = source.ruleBookInfo ?? {};
      const ctx = await applyInit(await bookCtx(mangaId), rule);
      const kind = await getString(rule.kind, ctx);
      const lastChapter = await getString(rule.lastChapter, ctx);
      const detail: MangaDetail = {
        id: mangaId, sourceId: id,
        title: (await getString(rule.name, ctx)) || "未知书名",
        coverUrl: await resolveCover(await getString(rule.coverUrl, ctx), ctx, source),
        author: (await getString(rule.author, ctx)) || undefined,
        description: (await getString(rule.intro, ctx)) || undefined,
        status: lastChapter || undefined,
        tags: kind ? splitKind(kind) : undefined,
      };
      if (ctx.book) {
        Object.assign(ctx.book, {
          name: detail.title, author: detail.author ?? "",
          coverUrl: detail.coverUrl ?? "", intro: detail.description ?? "",
          kind, latestChapterTitle: lastChapter,
        });
      }
      return detail;
    },
    async chapters(mangaId) {
      const rule = source.ruleToc ?? {};
      if (!rule.chapterList) throw new Error(`书源「${source.bookSourceName}」没有目录规则`);
      let ctx = await applyInit(await bookCtx(mangaId), source.ruleBookInfo ?? {});
      const tocUrl = await getString(source.ruleBookInfo?.tocUrl, ctx);
      if (tocUrl && absUrl(tocUrl, ctx.baseUrl) !== mangaId) {
        ctx = await fetchCtx(tocUrl, ctx, source);
      }
      ctx = await applyInit(ctx, rule);
      const out: Chapter[] = [];
      const seen = new Set<string>();
      let volume: string | undefined;
      for (let guard = 0; guard < 20; guard++) {
        const items = await evalElements(rule.chapterList, ctx);
        for (const item of items) {
          const title = await getString(rule.chapterName, item);
          if (!title) continue;
          const isVolume = rule.isVolume
            ? /^(true|1|yes)$/i.test(await getString(rule.isVolume, item))
            : false;
          if (isVolume) { volume = title; continue; }
          const url = absUrl(await getString(rule.chapterUrl, item), item.baseUrl);
          if (!url || seen.has(url)) continue;
          seen.add(url);
          out.push({ id: url, title, volume });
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
    async chapterText(chapterId, mangaId): Promise<ChapterText> {
      const rule = source.ruleContent ?? {};
      if (!rule.content) throw new Error(`书源「${source.bookSourceName}」没有正文规则`);
      const paragraphs: string[] = [];
      let url = chapterId;
      let title: string | undefined;
      const seen = new Set<string>();
      const isNextPage = (next: string): boolean => {
        if (!next || next === chapterId || seen.has(next)) return false;
        try {
          const a = new URL(chapterId), b = new URL(next);
          if (a.host !== b.host) return false;
          const strip = (p: string) => p.replace(/[_-]\d+(\.html?)?$/, "$1");
          if (strip(a.pathname) === strip(b.pathname) && a.pathname !== b.pathname) return true;
          if (b.pathname.startsWith(`${a.pathname.replace(/\/$/, "")}/`)
            && /^\d+(\.html?)?$/.test(b.pathname.slice(a.pathname.replace(/\/$/, "").length + 1))) return true;
          if (a.pathname === b.pathname) {
            const pa = Number(a.searchParams.get("page") ?? a.searchParams.get("p") ?? 1);
            const pb = Number(b.searchParams.get("page") ?? b.searchParams.get("p") ?? 0);
            return pb > pa;
          }
        } catch { return false; }
        return false;
      };
      let lastRaw = "";
      for (let guard = 0; guard < 10 && url && !seen.has(url); guard++) {
        seen.add(url);
        let ctx = await fetchCtx(url, {
          ...base, baseUrl: source.bookSourceUrl,
          book: bookFor(mangaId ?? chapterId),
          chapter: { url: chapterId, title: "", bookUrl: mangaId ?? "", baseUrl: chapterId, index: 0 },
        } as Ctx, source);
        ctx = await applyInit(ctx, rule);
        lastRaw = ctx.raw ?? "";
        if (!title && rule.title) title = (await getString(rule.title, ctx)) || undefined;
        let content = await getString(rule.content, ctx);
        if (rule.replaceRegex) {
          const [re, rep] = String(rule.replaceRegex).split("##");
          content = applyReplace(content, re, rep ?? "");
        }
        paragraphs.push(...htmlToParagraphs(content));
        const next = rule.nextContentUrl
          ? absUrl(await getString(rule.nextContentUrl, ctx), ctx.baseUrl)
          : "";
        // 下一页与下一章同形时靠 URL 形态比对（_2 后缀、/2、?page=2 等），
        // 避免把下一章整章并进来（宿主没传 nextChapterUrl）
        url = isNextPage(next) ? next : "";
      }
      if (!paragraphs.length) {
        // 错误页/提示页被当正文解析时给可读原因，不裸报「正文为空」
        if (/too many requests|请求过于频繁|访问过于频繁|rate.?limit/i.test(lastRaw.slice(0, 8192))) {
          throw new Error("站点限流，返回的是限流提示页：请稍等一会儿再试");
        }
        if (/不再提供该小说|已下架|版权原因/.test(lastRaw)) {
          throw new Error("站点已不再提供该小说（版权下架），源的备用接口也没取到正文");
        }
        if (/just a moment|enable javascript and cookies|cf-challenge/i.test(lastRaw.slice(0, 8192))) {
          throw new Error("拿到的是人机验证页：去源管理点这个源的「网页登录」，过验证/登录后再试");
        }
        throw new Error("正文为空，可能是源规则失效或站点改版");
      }
      return { paragraphs, title };
    },
  };
}

/* ---------- 网页登录 / 过验证（WebView cookie 回填） ---------- */

/** 源声明的网页登录信息；没声明 loginUrl 返回 null（不显示入口，不臃肿）。 */
export function legadoWebLoginInfo(
  source: LegadoSourceJson,
): { url: string; userAgent: string; name: string } | null {
  const raw = (source.loginUrl ?? "").trim();
  if (!raw) return null;
  let url = raw;
  try { url = new URL(raw, source.bookSourceUrl).href; } catch { return null; }
  // userAgent 恒空：WebView 不再塞源 header 的桌面 UA。桌面 UA 在安卓
  // WebView 上与真实平台/client hints（Sec-CH-UA-Platform=Android、
  // navigator.platform 等）矛盾，CF 判定异常陷入验证循环（文库真机）。
  // 改为 WebView 用设备一致的默认 UA 过验证，完成时把实际 UA 回传
  // 保存，带 cf_clearance 的请求再强制覆盖成该 UA（见 fetchRaw）。
  return { url, userAgent: "", name: source.bookSourceName };
}

/** WebView 提取的 cookie 存入该源 jar（持久化），后续请求自动带上。
 *  同时按父域名各存一份：cf_clearance 常种在 .wenku8.net，请求 host 是
 *  www.wenku8.net，jar 按 host 精确取，不补父域会漏。 */
export function setLegadoWebCookies(
  source: LegadoSourceJson, url: string, cookie: string, webLoginUa?: string,
): void {
  if (!cookie.trim()) return;
  const state = sourceState(source);
  // 保存 WebView 实际 UA：cf_clearance 绑它，后续带 cookie 请求强制用它
  if (webLoginUa?.trim()) state.vars.set("webLoginUa", webLoginUa.trim());
  const host = hostOf(url);
  const hosts = new Set([host, hostOf(source.bookSourceUrl)]);
  const bare = host.replace(/^www\./, "");
  hosts.add(bare); hosts.add(`www.${bare}`);
  for (const h of hosts) {
    state.cookies.set(h, mergeCookies(state.cookies.get(h) ?? "", cookie));
  }
  persistSourceState({
    sourceJson: source, vars: state.vars, cookies: state.cookies,
  } as Ctx);
}

/** 该源 jar 里是否已有 cookie（卡片状态徽标用） */
export function legadoHasCookies(source: LegadoSourceJson): boolean {
  const state = sourceState(source);
  return [...state.cookies.values()].some((v) => v.trim().length > 0);
}

/** 清除该源全部 cookie（登录态/验证 cookie 一起清） */
export function clearLegadoCookies(source: LegadoSourceJson): void {
  const state = sourceState(source);
  state.cookies.clear();
  state.vars.delete("webLoginUa");
  persistSourceState({
    sourceJson: source, vars: state.vars, cookies: state.cookies,
  } as Ctx);
}
