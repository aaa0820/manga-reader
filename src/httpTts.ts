import { reactive } from "vue";

/**
 * 在线朗读引擎（Legado HttpTTS 规则兼容）：
 * 规则字段照 Legado HttpTTS 实体：id/name/url/contentType/concurrentRate/
 * loginUrl/loginUi/header/enabledCookieJar/loginCheckJs/lastUpdateTime。
 * url 是 Legado URL 规则：可带 ,{method,body,headers,js,bodyJs} 后缀，
 * 模板 {{speakText}} / {{speakSpeed}} 及 {{JS 表达式}}（java.encodeURI 等）。
 * 请求返回音频字节（mp3/wav 等）直接播放，与 Legado HttpReadAloudService 一致。
 * 规则只由用户自己导入（粘贴 JSON / URL），App 不内置任何第三方规则；
 * 规则里的 JS 与书源同为可信代码，只导入自己信任的规则。
 */
export interface HttpTtsRule {
  id: number;
  name: string;
  url: string;
  contentType?: string;
  concurrentRate?: string;
  loginUrl?: string;
  loginUi?: string;
  header?: string;
  enabledCookieJar?: boolean;
  loginCheckJs?: string;
  lastUpdateTime?: number;
}

export const HTTP_TTS_KEY = "manga-reader:http-tts";
/** settings.ttsEngine 里在线引擎的编码前缀（系统引擎存包名，空=系统默认） */
export const HTTP_ENGINE_PREFIX = "http:";

function load(): HttpTtsRule[] {
  try {
    const raw = JSON.parse(localStorage.getItem(HTTP_TTS_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((r) => r && typeof r.name === "string" && typeof r.url === "string");
  } catch {
    return [];
  }
}

export const httpTtsRules = reactive<HttpTtsRule[]>(load());

function persist() {
  try {
    localStorage.setItem(HTTP_TTS_KEY, JSON.stringify(httpTtsRules));
  } catch {
    /* 忽略 */
  }
}

export function httpRuleByEngine(engine: string): HttpTtsRule | null {
  if (!engine.startsWith(HTTP_ENGINE_PREFIX)) return null;
  const id = Number(engine.slice(HTTP_ENGINE_PREFIX.length));
  return httpTtsRules.find((r) => r.id === id) ?? null;
}

function sanitizeRule(raw: Record<string, unknown>): HttpTtsRule | null {
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const url = typeof raw.url === "string" ? raw.url.trim() : "";
  if (!name || !url) return null;
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  return {
    id: typeof raw.id === "number" && raw.id > 0 ? raw.id : Date.now() + Math.floor(Math.random() * 1000),
    name,
    url,
    contentType: str(raw.contentType),
    concurrentRate: str(raw.concurrentRate),
    loginUrl: str(raw.loginUrl),
    loginUi:
      typeof raw.loginUi === "string"
        ? raw.loginUi
        : raw.loginUi != null
          ? JSON.stringify(raw.loginUi)
          : undefined,
    header: str(raw.header),
    enabledCookieJar: raw.enabledCookieJar === true,
    loginCheckJs: str(raw.loginCheckJs),
    lastUpdateTime: typeof raw.lastUpdateTime === "number" ? raw.lastUpdateTime : Date.now(),
  };
}

/** 解析 Legado 导出的 HttpTTS JSON（数组或单个对象） */
export function parseHttpTtsJson(text: string): HttpTtsRule[] {
  const data = JSON.parse(text.trim());
  const list = Array.isArray(data) ? data : [data];
  const out: HttpTtsRule[] = [];
  for (const item of list) {
    if (item && typeof item === "object") {
      const r = sanitizeRule(item as Record<string, unknown>);
      if (r) out.push(r);
    }
  }
  if (!out.length) throw new Error("没解析出在线朗读引擎：需要 Legado HttpTTS 的 JSON（数组或单个，含 name 和 url）");
  return out;
}

/** 导入规则（同 id 或同名+同 url 覆盖），返回导入条数 */
export function importHttpTtsRules(rules: HttpTtsRule[]): number {
  for (const r of rules) {
    const i = httpTtsRules.findIndex(
      (x) => x.id === r.id || (x.name === r.name && x.url === r.url),
    );
    if (i >= 0) httpTtsRules.splice(i, 1, r);
    else httpTtsRules.push(r);
  }
  persist();
  return rules.length;
}

export function removeHttpTtsRule(id: number) {
  const i = httpTtsRules.findIndex((r) => r.id === id);
  if (i >= 0) httpTtsRules.splice(i, 1);
  persist();
}

export function exportHttpTtsRules(): HttpTtsRule[] {
  return JSON.parse(JSON.stringify(httpTtsRules)) as HttpTtsRule[];
}

export function replaceHttpTtsRules(rules: unknown) {
  if (!Array.isArray(rules)) return;
  const clean = rules
    .map((r) => (r && typeof r === "object" ? sanitizeRule(r as Record<string, unknown>) : null))
    .filter((r): r is HttpTtsRule => !!r);
  httpTtsRules.splice(0, httpTtsRules.length, ...clean);
  persist();
}

/**
 * 从粘贴内容导入：JSON 数组/对象、legado://import/httpTTS?src=URL、或规则 JSON 的 URL。
 * URL 拉取走普通 fetch（规则文件一般是公开 JSON）；失败抛中文错误。
 */
export async function importHttpTtsFromText(text: string): Promise<number> {
  let s = text.trim();
  if (!s) throw new Error("先粘贴在线朗读引擎的 JSON 或导入链接");
  const legadoImport = s.match(/^legado:\/\/import\/httpTTS\?src=(.+)$/i);
  if (legadoImport) s = decodeURIComponent(legadoImport[1]);
  if (/^https?:\/\/\S+$/.test(s)) {
    let resp: Response;
    try {
      resp = await fetch(s);
    } catch {
      throw new Error("拉取规则链接失败：检查网络，或在阅读里导出 JSON 后粘贴导入");
    }
    if (!resp.ok) throw new Error(`拉取规则链接失败（HTTP ${resp.status}），可改粘贴 JSON 导入`);
    s = await resp.text();
  }
  return importHttpTtsRules(parseHttpTtsJson(s));
}

/* ---------- 按规则拼请求（Legado AnalyzeUrl 的子集） ---------- */

export interface HttpTtsRequest {
  url: string;
  method: string;
  body?: string;
  headers: Record<string, string>;
  contentType?: string;
}

/** Legado speakSpeed：档位整数，默认 5（setSpeechRate((5+5)/10)=1.0） */
export function speakSpeedOf(rate: number, followSys: boolean): number {
  if (followSys) return 5;
  return Math.min(45, Math.max(0, Math.round(rate * 10) - 5));
}

function makeJava() {
  return {
    encodeURI: (s: unknown) => encodeURI(String(s ?? "")),
    encodeURIComponent: (s: unknown) => encodeURIComponent(String(s ?? "")),
    // 规则里常见的 java 垫片（与书源引擎一致的子集）
    md5Encode: (s: unknown) => String(s ?? ""),
    base64Encode: (s: unknown) => btoa(unescape(encodeURIComponent(String(s ?? "")))),
    base64Decode: (s: unknown) => decodeURIComponent(escape(atob(String(s ?? "")))),
  };
}

/** {{expr}} 模板求值：speakText/speakSpeed/java.* 及任意 JS 表达式（规则为可信代码） */
function renderTemplate(tpl: string, speakText: string, speakSpeed: number): string {
  let out = "";
  let rest = tpl;
  for (;;) {
    const start = rest.indexOf("{{");
    if (start < 0) return out + rest;
    let depth = 0;
    let end = -1;
    for (let i = start; i < rest.length - 1; i++) {
      if (rest.startsWith("{{", i)) {
        depth++;
        i++;
      } else if (rest.startsWith("}}", i)) {
        depth--;
        i++;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    if (end < 0) return out + rest;
    out += rest.slice(0, start);
    const expr = rest.slice(start + 2, end - 2).trim();
    try {
      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      const fn = new Function("speakText", "speakSpeed", "java", `return (${expr});`);
      const v = fn(speakText, speakSpeed, makeJava());
      out += v == null ? "" : String(v);
    } catch (e) {
      throw new Error(`在线引擎规则模板出错（{{${expr.slice(0, 40)}}}）：${e instanceof Error ? e.message : e}`);
    }
    rest = rest.slice(end);
  }
}

function parseHeaderText(
  header: string | undefined,
  speakText: string,
  speakSpeed: number,
): Record<string, string> {
  if (!header) return {};
  let text = header.trim();
  const js = text.match(/^@js:([\s\S]+)$/) ?? text.match(/^<js>([\s\S]+)<\/js>$/);
  if (js) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      const fn = new Function("speakText", "speakSpeed", "java", js[1]);
      const r = fn(speakText, speakSpeed, makeJava());
      text = typeof r === "string" ? r : JSON.stringify(r ?? {});
    } catch {
      return {};
    }
  }
  try {
    const obj = JSON.parse(text) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = renderTemplate(String(v), speakText, speakSpeed);
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * 把一段文字按规则拼成 HTTP 请求。支持：
 * - url 模板 {{speakText}} 等；@js:/<js> 整段 JS 返回 URL 字符串
 * - ,{method,body,headers,js} 后缀选项（body/headers 内模板同样求值）
 * - 规则 header 字段（JSON 或 @js）
 * 不支持 loginUrl 登录流程与 bodyJs 后处理（需要登录的规则会在请求失败时明说）。
 */
export function buildHttpTtsRequest(
  rule: HttpTtsRule,
  speakText: string,
  speakSpeed: number,
): HttpTtsRequest {
  let s = rule.url.trim();
  const jsUrl = s.match(/^@js:([\s\S]+)$/) ?? s.match(/^<js>([\s\S]+)<\/js>$/);
  if (jsUrl) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      const fn = new Function("speakText", "speakSpeed", "java", jsUrl[1]);
      s = String(fn(speakText, speakSpeed, makeJava()) ?? "").trim();
    } catch (e) {
      throw new Error(`在线引擎「${rule.name}」规则 JS 出错：${e instanceof Error ? e.message : e}`);
    }
  }
  let method = "GET";
  let body: string | undefined;
  let headers = parseHeaderText(rule.header, speakText, speakSpeed);
  const optMatch = s.match(/,\s*\{/);
  if (optMatch?.index !== undefined && optMatch.index > 0) {
    const optText = s.slice(s.indexOf("{", optMatch.index));
    let opt: Record<string, unknown> | null = null;
    try {
      opt = JSON.parse(optText);
    } catch {
      try {
        // Legado 用 Gson 宽松解析，选项常写单引号/无引号键
        // eslint-disable-next-line @typescript-eslint/no-implied-eval
        opt = new Function(`return (${optText})`)();
      } catch {
        /* 不是选项后缀，按普通 URL */
      }
    }
    if (opt && typeof opt === "object") {
      s = s.slice(0, optMatch.index);
      if (opt.method) method = String(opt.method).toUpperCase();
      if (opt.body != null) {
        body = typeof opt.body === "string" ? opt.body : JSON.stringify(opt.body);
      }
      if (opt.headers) {
        headers = {
          ...headers,
          ...(typeof opt.headers === "string"
            ? parseHeaderText(opt.headers, speakText, speakSpeed)
            : (opt.headers as Record<string, string>)),
        };
      }
      if (typeof opt.js === "string" && opt.js) {
        // UrlOption.js：请求前改 url/method/body/headerMap（子集垫片）
        const headerMap = new Map(Object.entries(headers));
        const java = {
          ...makeJava(),
          url: s,
          method,
          body: body ?? "",
          headerMap: {
            put: (k: string, v: unknown) => headerMap.set(k, String(v)),
            get: (k: string) => headerMap.get(k),
            remove: (k: string) => headerMap.delete(k),
          },
        };
        try {
          // eslint-disable-next-line @typescript-eslint/no-implied-eval
          new Function("speakText", "speakSpeed", "java", opt.js)(speakText, speakSpeed, java);
        } catch (e) {
          throw new Error(`在线引擎「${rule.name}」规则 JS 出错：${e instanceof Error ? e.message : e}`);
        }
        s = String(java.url);
        method = String(java.method || method).toUpperCase();
        body = java.body ? String(java.body) : body;
        headers = Object.fromEntries(headerMap.entries());
      }
    }
  }
  const url = renderTemplate(s, speakText, speakSpeed);
  if (!/^https?:\/\//i.test(url)) {
    throw new Error(`在线引擎「${rule.name}」拼出的地址不对：${url.slice(0, 80)}`);
  }
  return {
    url,
    method,
    body: body != null ? renderTemplate(body, speakText, speakSpeed) : undefined,
    headers,
    contentType: rule.contentType,
  };
}

/**
 * 朗读分段：照 Legado 按段送，纯标点/空白段跳过（notReadAloudRegex）；
 * 长段按句末标点切分（在线引擎单次请求不宜太长，系统引擎也避免截断），
 * 每片上限约 180 字，韵律接近逐句朗读。
 */
export function splitSpeakChunks(text: string, maxLen = 180): string[] {
  const t = text.trim();
  if (!t) return [];
  if (/^[\s\p{C}\p{P}\p{Z}\p{S}]+$/u.test(t)) return [];
  if (t.length <= maxLen) return [t];
  const sentences = t.match(/[^。！？!?；;…]+[。！？!?；;…]+["」』）)]*|[^。！？!?；;…]+$/g) ?? [t];
  const chunks: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if (s.length > maxLen) {
      if (cur) chunks.push(cur);
      cur = "";
      // 超长句按逗号再切，仍超长硬切
      let rest = s;
      while (rest.length > maxLen) {
        let cut = rest.lastIndexOf("，", maxLen);
        if (cut < maxLen / 2) cut = maxLen;
        else cut += 1;
        chunks.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      cur = rest;
    } else if (cur.length + s.length > maxLen) {
      chunks.push(cur);
      cur = s;
    } else {
      cur += s;
    }
  }
  if (cur.trim()) chunks.push(cur);
  return chunks.filter((c) => c.trim());
}
