/**
 * AI 翻译：用户自备 OpenAI 兼容接口（地址 / API Key / 模型），
 * 整页图片发给视觉模型做 OCR + 翻译，模型按气泡返回位置与译文，
 * 阅读器把译文覆盖回气泡位置显示；框选则只裁一块区域翻译再映射回整页坐标。
 *
 * - 配置（含 Key）只存本机 localStorage 独立键，不进备份、不随 WebDAV 同步，
 *   恢复备份也不会冲掉本机配置（与 WebDAV 密码同待遇）。
 * - 译文缓存按 书/话/页/图片/目标语言 持久化，翻回来直接显示不重复花钱；
 *   缓存本身可进备份（不含 Key），换设备恢复后仍能看已译页。
 * - 请求走 platform.httpRequest：Tauri 下 Rust 代抓无 CORS；
 *   浏览器预览受接口 CORS 限制，属预期降级。
 * - 只支持能看图的视觉模型；纯文本模型会明确报错提示换模型。
 */
import { reactive } from "vue";
import { httpRequest } from "./platform";

const CONFIG_KEY = "manga-reader:ai-translate";
const CACHE_KEY = "manga-reader:ai-translations";
/** 译文缓存最多保留页数，超了删最旧的（localStorage 容量有限） */
const CACHE_MAX_ENTRIES = 400;
/** 整页发给模型前的长边上限：太小 OCR 认不清小字，太大费 token/超时 */
const IMAGE_MAX_EDGE = 2048;

export interface AiConfig {
  /** OpenAI 兼容接口地址，填到 /v1 为止（也可直接填完整的 chat/completions） */
  baseUrl: string;
  /** API Key，只存本机；本地接口（Ollama/LM Studio 等）可留空 */
  apiKey: string;
  /** 视觉模型名，如 gpt-4o-mini / qwen-vl-max / glm-4v-flash */
  model: string;
  /** 目标语言，如 简体中文 */
  targetLang: string;
  /** 源语言，自动检测或写死（如 日语）能提高识别率 */
  sourceLang: string;
}

const DEFAULTS: AiConfig = {
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini",
  targetLang: "简体中文",
  sourceLang: "自动检测",
};

function loadConfig(): AiConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<AiConfig>;
    return {
      baseUrl: typeof parsed.baseUrl === "string" && parsed.baseUrl ? parsed.baseUrl : DEFAULTS.baseUrl,
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
      model: typeof parsed.model === "string" ? parsed.model : DEFAULTS.model,
      targetLang:
        typeof parsed.targetLang === "string" && parsed.targetLang
          ? parsed.targetLang
          : DEFAULTS.targetLang,
      sourceLang:
        typeof parsed.sourceLang === "string" && parsed.sourceLang
          ? parsed.sourceLang
          : DEFAULTS.sourceLang,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export const aiConfig = reactive<AiConfig>(loadConfig());

export function updateAiConfig(patch: Partial<AiConfig>) {
  Object.assign(aiConfig, patch);
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(aiConfig));
  } catch {
    /* 存储失败静默，不阻塞翻译本身 */
  }
}

/** 地址+模型齐了就算配置好；Key 可空（本地接口不需要） */
export function aiConfigured(): boolean {
  return !!aiConfig.baseUrl.trim() && !!aiConfig.model.trim();
}

/* ---------- 接口地址规范化 ---------- */

/**
 * 把用户填的地址规范化成 chat/completions 完整 URL：
 * - 已以 /chat/completions 结尾：原样用
 * - 只填了域名（无路径）：补 /v1/chat/completions
 * - 填到 /v1 或其他版本路径（如智谱 /api/paas/v4）：补 /chat/completions
 * 没写协议按 https（localhost/局域网 IP 例外按 http，本地接口多是 http）。
 */
export function aiChatUrl(): string {
  let raw = aiConfig.baseUrl.trim();
  if (!raw) throw new Error("还没填 AI 接口地址，去设置→AI 翻译里填。");
  if (!/^https?:\/\//i.test(raw)) {
    const local = /^(localhost|127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(raw);
    raw = `${local ? "http" : "https"}://${raw}`;
  }
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("AI 接口地址格式不对，请检查（例如 https://api.openai.com/v1）。");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error("AI 接口地址只支持 http/https。");
  }
  const path = u.pathname.replace(/\/+$/, "");
  if (/\/chat\/completions$/i.test(path)) {
    u.pathname = path;
  } else if (!path) {
    u.pathname = "/v1/chat/completions";
  } else {
    u.pathname = `${path}/chat/completions`;
  }
  u.search = "";
  u.hash = "";
  return u.toString();
}

function aiModelsUrl(): string {
  return aiChatUrl().replace(/\/chat\/completions$/i, "/models");
}

function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (aiConfig.apiKey.trim()) headers.Authorization = `Bearer ${aiConfig.apiKey.trim()}`;
  return headers;
}

/** 从接口错误响应里挖可读信息（OpenAI 风格 error.message） */
function providerError(status: number, body: string): Error {
  let detail = "";
  try {
    const parsed = JSON.parse(body) as {
      error?: { message?: string } | string;
      message?: string;
    };
    detail =
      (typeof parsed.error === "object" ? parsed.error?.message : parsed.error) ??
      parsed.message ??
      "";
  } catch {
    detail = body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  }
  detail = detail.slice(0, 220);
  if (status === 401 || status === 403) {
    return new Error(`API Key 不对或没有权限（HTTP ${status}）${detail ? `：${detail}` : ""}`);
  }
  if (status === 404) {
    return new Error(
      `接口或模型不存在（HTTP 404），检查地址是否填到 /v1、模型名是否正确${detail ? `：${detail}` : ""}`,
    );
  }
  if (status === 429) {
    return new Error(`被接口限流或额度不足（HTTP 429），稍后再试${detail ? `：${detail}` : ""}`);
  }
  if (status === 413) {
    return new Error("图片太大了接口不收（HTTP 413），换个模型或稍后再试。");
  }
  return new Error(`AI 接口请求失败（HTTP ${status}）${detail ? `：${detail}` : ""}`);
}

async function aiFetch(
  method: string,
  url: string,
  body: string | undefined,
  timeoutMs: number,
) {
  try {
    return await httpRequest(method, url, authHeaders(), body, { timeoutMs });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`连不上 AI 接口：${msg}`);
  }
}

/**
 * 测试连接：先 GET /models（不花额度），顺带核对模型名在不在列表里；
 * 个别接口不支持 /models 时退到一次最小 chat 请求验证。
 */
export async function testAiConnection(): Promise<string> {
  if (!aiConfigured()) throw new Error("先填接口地址和模型名。");
  const res = await aiFetch("GET", aiModelsUrl(), undefined, 30_000);
  if (res.status >= 200 && res.status < 300) {
    try {
      const parsed = JSON.parse(res.body) as { data?: { id?: string }[] };
      const ids = (parsed.data ?? []).map((m) => m.id).filter(Boolean) as string[];
      if (ids.length && !ids.includes(aiConfig.model.trim())) {
        return `连接成功，但模型列表里没有「${aiConfig.model.trim()}」（共 ${ids.length} 个模型），请核对模型名；翻译时若报 404 就是它。`;
      }
      return `连接成功，模型「${aiConfig.model.trim()}」可用（记得要是能看图的视觉模型）`;
    } catch {
      return "连接成功（接口有响应）";
    }
  }
  if (res.status === 404 || res.status === 405 || res.status === 501) {
    const ping = await aiFetch(
      "POST",
      aiChatUrl(),
      JSON.stringify({
        model: aiConfig.model.trim(),
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 1,
      }),
      30_000,
    );
    if (ping.status >= 200 && ping.status < 300) {
      return `连接成功，模型「${aiConfig.model.trim()}」可用（记得要是能看图的视觉模型）`;
    }
    throw providerError(ping.status, ping.body);
  }
  throw providerError(res.status, res.body);
}

/* ---------- 译文块与缓存 ---------- */

/** 一个气泡/文本块：坐标为相对整页的 0~1 分数 */
export interface AiBlock {
  x: number;
  y: number;
  w: number;
  h: number;
  original: string;
  translation: string;
}

export interface AiTranslationEntry {
  blocks: AiBlock[];
  model: string;
  targetLang: string;
  updatedAt: number;
  /** false = 模型没给位置，译文整段放在页底（位置不可信） */
  positioned: boolean;
}

function sanitizeBlock(v: unknown): AiBlock | null {
  if (typeof v !== "object" || v === null) return null;
  const b = v as Record<string, unknown>;
  const num = (k: string) => (typeof b[k] === "number" && Number.isFinite(b[k]) ? b[k] : NaN);
  const x = num("x"), y = num("y"), w = num("w"), h = num("h");
  const translation = typeof b.translation === "string" ? b.translation.trim() : "";
  if (![x, y, w, h].every(Number.isFinite) || !translation) return null;
  const cx = Math.min(Math.max(x, 0), 0.98);
  const cy = Math.min(Math.max(y, 0), 0.98);
  return {
    x: cx,
    y: cy,
    w: Math.min(Math.max(w, 0.03), 1 - cx),
    h: Math.min(Math.max(h, 0.02), 1 - cy),
    original: typeof b.original === "string" ? b.original : "",
    translation,
  };
}

export function sanitizeAiTranslations(
  raw: unknown,
): Record<string, AiTranslationEntry> {
  const out: Record<string, AiTranslationEntry> = {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return out;
  for (const [key, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "object" || v === null) continue;
    const e = v as Record<string, unknown>;
    if (!Array.isArray(e.blocks)) continue;
    const blocks = e.blocks
      .map(sanitizeBlock)
      .filter((b): b is AiBlock => !!b)
      .slice(0, 120);
    out[key] = {
      blocks,
      model: typeof e.model === "string" ? e.model : "",
      targetLang: typeof e.targetLang === "string" ? e.targetLang : "",
      updatedAt: typeof e.updatedAt === "number" ? e.updatedAt : 0,
      positioned: e.positioned !== false,
    };
  }
  return out;
}

function loadCache(): Record<string, AiTranslationEntry> {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? sanitizeAiTranslations(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

/** 译文缓存（响应式，阅读器按钮的已译标记靠它刷新） */
export const aiTranslations = reactive<Record<string, AiTranslationEntry>>(loadCache());

function saveCache() {
  // 超上限删最旧的；写爆配额时再砍一半重试，缓存丢了只是重译，不阻塞阅读
  const prune = (max: number) => {
    const keys = Object.keys(aiTranslations);
    if (keys.length <= max) return;
    keys
      .sort((a, b) => (aiTranslations[a].updatedAt || 0) - (aiTranslations[b].updatedAt || 0))
      .slice(0, keys.length - max)
      .forEach((k) => delete aiTranslations[k]);
  };
  prune(CACHE_MAX_ENTRIES);
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(aiTranslations));
  } catch {
    prune(Math.floor(Object.keys(aiTranslations).length / 2));
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(aiTranslations));
    } catch {
      /* 实在存不下就只留内存，本次会话内仍可用 */
    }
  }
}

function hashText(text: string): string {
  let fnv = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    fnv = Math.imul(fnv ^ text.charCodeAt(i), 0x01000193);
  }
  return (fnv >>> 0).toString(36);
}

/**
 * 缓存键：书/话/页 + 图片 URL 哈希（源换图后旧译文不串页）+ 目标语言
 * （换语言重译；换模型不重译，译文还能看，想重译点覆盖层里的重译）。
 */
export function aiTranslationKey(
  sourceId: string,
  mangaId: string,
  chapterId: string,
  pageIndex: number,
  imageUrl: string,
  targetLang: string = aiConfig.targetLang,
): string {
  return `${sourceId}:${mangaId}:${chapterId}:${pageIndex}:${hashText(imageUrl)}:${targetLang}`;
}

export function getAiTranslation(key: string): AiTranslationEntry | undefined {
  return aiTranslations[key];
}

export function setAiTranslation(key: string, entry: AiTranslationEntry) {
  aiTranslations[key] = entry;
  saveCache();
}

/** 框选结果并入整页缓存：与已有块大面积重叠的替换掉，其余追加 */
export function mergeAiTranslation(
  key: string,
  blocks: AiBlock[],
  positioned: boolean,
): AiTranslationEntry {
  const old = aiTranslations[key];
  const merged = [...(old?.blocks ?? [])];
  for (const b of blocks) {
    const dup = merged.findIndex((m) => {
      const ix = Math.max(0, Math.min(m.x + m.w, b.x + b.w) - Math.max(m.x, b.x));
      const iy = Math.max(0, Math.min(m.y + m.h, b.y + b.h) - Math.max(m.y, b.y));
      const inter = ix * iy;
      const union = m.w * m.h + b.w * b.h - inter;
      return union > 0 && inter / union > 0.45;
    });
    if (dup >= 0) merged[dup] = b;
    else merged.push(b);
  }
  const entry: AiTranslationEntry = {
    blocks: merged.slice(0, 160),
    model: aiConfig.model.trim(),
    targetLang: aiConfig.targetLang,
    updatedAt: Date.now(),
    positioned: positioned && (old?.positioned ?? true),
  };
  setAiTranslation(key, entry);
  return entry;
}

export function aiTranslationCount(): number {
  return Object.keys(aiTranslations).length;
}

export function clearAiTranslations() {
  for (const k of Object.keys(aiTranslations)) delete aiTranslations[k];
  try {
    localStorage.removeItem(CACHE_KEY);
  } catch {
    /* 静默 */
  }
}

/** 备份导出/恢复（不含配置与 Key）；旧备份没有时保留本机缓存 */
export function exportAiTranslations(): Record<string, AiTranslationEntry> {
  return JSON.parse(JSON.stringify(aiTranslations)) as Record<string, AiTranslationEntry>;
}
export function replaceAiTranslations(raw: unknown) {
  const clean = sanitizeAiTranslations(raw);
  for (const k of Object.keys(aiTranslations)) delete aiTranslations[k];
  Object.assign(aiTranslations, clean);
  saveCache();
}

/* ---------- 图片预处理 ---------- */

function loadImageEl(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const el = new Image();
    const timer = window.setTimeout(() => reject(new Error("图片解码超时")), 20_000);
    el.onload = () => { window.clearTimeout(timer); resolve(el); };
    el.onerror = () => { window.clearTimeout(timer); reject(new Error("图片解码失败")); };
    el.src = dataUrl;
  });
}

/**
 * 把页面图（或框选区域）转成适合发给模型的 JPEG data URL：
 * 长边封顶 2048 省 token/防超时；小图/小框选放大到够 OCR 的尺寸；
 * 白底填充避免透明图变黑。
 */
export async function prepareAiImage(
  dataUrl: string,
  crop?: { x: number; y: number; w: number; h: number },
): Promise<string> {
  const img = await loadImageEl(dataUrl);
  const iw = img.naturalWidth, ih = img.naturalHeight;
  if (!iw || !ih) throw new Error("图片尺寸异常，无法翻译。");
  const sx = crop ? Math.max(0, Math.floor(crop.x * iw)) : 0;
  const sy = crop ? Math.max(0, Math.floor(crop.y * ih)) : 0;
  const sw = crop ? Math.min(iw - sx, Math.max(8, Math.round(crop.w * iw))) : iw;
  const sh = crop ? Math.min(ih - sy, Math.max(8, Math.round(crop.h * ih))) : ih;
  // 目标宽：整页至少 1200（小字可辨）、框选至少 900；长边不超上限
  const minWidth = crop ? 900 : 1200;
  let scale = Math.max(1, minWidth / sw);
  scale = Math.min(scale, IMAGE_MAX_EDGE / Math.max(sw, sh));
  if (Math.max(sw, sh) * scale > IMAGE_MAX_EDGE) {
    scale = IMAGE_MAX_EDGE / Math.max(sw, sh);
  }
  const tw = Math.max(8, Math.round(sw * scale));
  const th = Math.max(8, Math.round(sh * scale));
  const canvas = document.createElement("canvas");
  canvas.width = tw;
  canvas.height = th;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("当前环境不支持图片处理，无法翻译。");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, tw, th);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, tw, th);
  return canvas.toDataURL("image/jpeg", 0.9);
}

/* ---------- 模型输出解析 ---------- */

export interface AiTranslateResult {
  blocks: AiBlock[];
  /** false = 模型只给了译文没给位置，整段放页底 */
  positioned: boolean;
}

/**
 * 解析模型返回的 JSON 块列表。容忍代码围栏、前后废话、
 * bbox 数组、x2/y2、0~1 分数坐标等常见变体；实在解析不出位置时
 * 把整段文本当一块译文返回（positioned=false），不让用户白花钱。
 */
export function parseAiBlocks(content: string): AiTranslateResult {
  const text = content.replace(/```(?:json)?/gi, "").trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
      const list = (parsed.blocks ?? parsed.items ?? parsed.texts ?? []) as unknown;
      if (Array.isArray(list)) {
        const blocks = list
          .map(normalizeModelBlock)
          .filter((b): b is AiBlock => !!b)
          .slice(0, 80);
        return { blocks, positioned: true };
      }
    } catch {
      /* 落到纯文本兜底 */
    }
  }
  const plain = text.replace(/^\{[\s\S]*\}$/, "").trim();
  if (!plain) return { blocks: [], positioned: true };
  return {
    blocks: [{ x: 0.04, y: 0.76, w: 0.92, h: 0.2, original: "", translation: plain }],
    positioned: false,
  };
}

function normalizeModelBlock(v: unknown): AiBlock | null {
  if (typeof v !== "object" || v === null) return null;
  const b = v as Record<string, unknown>;
  const translation = String(b.translation ?? b.translated ?? b.text ?? "").trim();
  if (!translation) return null;
  let x = Number(b.x), y = Number(b.y), w = Number(b.w), h = Number(b.h);
  const bbox = (b.bbox ?? b.box) as unknown;
  if ((!Number.isFinite(x) || !Number.isFinite(w)) && Array.isArray(bbox) && bbox.length >= 4) {
    const [x1, y1, x2, y2] = bbox.map(Number);
    x = x1; y = y1; w = x2 - x1; h = y2 - y1;
  }
  if (!Number.isFinite(w) && Number.isFinite(Number(b.x2))) w = Number(b.x2) - x;
  if (!Number.isFinite(h) && Number.isFinite(Number(b.y2))) h = Number(b.y2) - y;
  if (![x, y, w, h].every(Number.isFinite)) return null;
  // 坐标系判定：提示词要求 0~1000；全在 0~1.5 内按分数处理
  const max = Math.max(x, y, w, h, x + w, y + h);
  const div = max <= 1.5 ? 1 : 1000;
  return sanitizeBlock({
    x: x / div,
    y: y / div,
    w: Math.abs(w) / div,
    h: Math.abs(h) / div,
    original: String(b.original ?? b.source ?? ""),
    translation,
  });
}

function extractContent(body: string): string {
  let parsed: {
    choices?: { message?: { content?: unknown } }[];
    error?: { message?: string };
  };
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error("AI 接口返回的不是 JSON，检查地址是否填对（要 OpenAI 兼容接口）。");
  }
  if (parsed.error?.message) throw new Error(`AI 接口报错：${parsed.error.message.slice(0, 220)}`);
  const content = parsed.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    // 部分接口把 content 拆成 [{type:"text",text:"..."}] 数组
    return content
      .map((p) =>
        typeof p === "object" && p !== null && typeof (p as { text?: unknown }).text === "string"
          ? (p as { text: string }).text
          : "",
      )
      .join("");
  }
  throw new Error("AI 接口没有返回内容，换个视觉模型试试。");
}

/* ---------- 翻译请求 ---------- */

function buildPrompt(isCrop: boolean): string {
  const src = aiConfig.sourceLang.trim();
  const srcPart = src && src !== "自动检测" ? `原文是${src}，` : "先识别原文语言，";
  return (
    `你是漫画翻译。${srcPart}把图片里所有对话、旁白、标题文字逐块翻译成${aiConfig.targetLang}。` +
    (isCrop ? "这张图是从一页漫画里框选出的一块区域。" : "这是一整页漫画。") +
    "要求：\n" +
    "1. 每个气泡/文本块一条，不要把不同气泡合并；拟声词可译并用括号标注，如（轰）。\n" +
    "2. 译文口语自然、贴合语气，人名地名保持一致，不要加解释。\n" +
    "3. 只输出 JSON，不要代码围栏、不要任何其他文字，格式：\n" +
    '{"blocks":[{"x":120,"y":80,"w":300,"h":140,"original":"原文","translation":"译文"}]}\n' +
    "4. x/y/w/h 是该文本块在图片中的位置，坐标系 0~1000（左上角为 0,0，右下角为 1000,1000），" +
    "框要紧贴气泡/文字区域。\n" +
    "5. 按阅读顺序排列。图片里没有文字时输出 {\"blocks\":[]}。"
  );
}

/**
 * 翻译一张已预处理的图片（整页或框选裁剪图）。
 * 坐标相对传入图片；框选时由调用方映射回整页。
 */
export async function translateAiImage(
  jpegDataUrl: string,
  isCrop: boolean,
): Promise<AiTranslateResult> {
  if (!aiConfigured()) {
    throw new Error("还没配置 AI 翻译，去设置→AI 翻译填接口地址、Key 和视觉模型。");
  }
  const messages = [
    {
      role: "user",
      content: [
        { type: "text", text: buildPrompt(isCrop) },
        { type: "image_url", image_url: { url: jpegDataUrl } },
      ],
    },
  ];
  const model = aiConfig.model.trim();
  const send = (extra: Record<string, unknown>) =>
    aiFetch(
      "POST",
      aiChatUrl(),
      JSON.stringify({ model, messages, ...extra }),
      180_000,
    );
  let res = await send({ temperature: 0.2, max_tokens: 4096 });
  if (res.status === 400) {
    // 个别模型不收 temperature/max_tokens（如推理系），去掉可选参数重试一次
    res = await send({});
  }
  if (res.status < 200 || res.status >= 300) throw providerError(res.status, res.body);
  return parseAiBlocks(extractContent(res.body));
}
