/**
* 本地文字书（TXT / 文字型 EPUB）解析与存储，照 Legado 本地书做法：
*
* - TXT：编码探测（BOM → UTF-8 严格试错 → GB18030/Big5 乱码率+常用字打分，
* 对应 Legado EncodingDetect）；目录规则集照 Legado 默认 txtTocRule
* （第X章/节/卷/回/话、序章/楔子/番外、Chapter、纯数字等），择优算法照
* TextFile.getTocRule：取正文前段样本，每条规则数「间隔 >1000 字」的命中，
* 命中最多者胜、同分靠前规则胜；无规则命中按字数切分（Legado
* maxLengthWithNoToc=10KB ≈ 5000 汉字，在换行处切）；超长章拆分
* （Legado maxLengthWithToc=100KB ≈ 3 万字，标题加 (1)(2)…）。
* 首章之前的内容成「前言」章（Legado 同），卷名行（其后无正文）保留为
* 卷标题章（Legado isVolume）。段落重排合并硬换行。
* - 自定义目录规则存 localStorage，兼容 Legado TxtTocRule JSON 粘贴导入
* （[{name, rule, enable, serialNumber, example}]，js 字段忽略——
* 不执行用户 JS 改标题，见限制说明）。
* - EPUB：前端解析 zip 中央目录 + DecompressionStream 解压（不加依赖、
* 不走 Rust），读 container/OPF/spine，目录取 nav 或 NCX，逐章抽正文
* 段落；图片保留占位说明（小说阅读器只渲染段落文字），封面抽 dataURL。
* 固定版式/图片型 EPUB 由调用方回退漫画导入通道。
* - 存储：章节正文 + 书目元数据存 IndexedDB（Web/App 一致），
* local.ts 的 localBooks 只存摘要进书架混排。
*/

export interface NovelChapterData {
title: string;
paragraphs: string[];
/** 卷标题章（只有卷名、无正文，Legado isVolume） */
isVolume?: boolean;
}

export interface ParsedNovel {
title: string;
author?: string;
description?: string;
tags: string[];
seriesName?: string;
volume?: string;
/** 封面 dataURL（已缩小）；没有则 undefined，调用方生成文字封面 */
coverDataUrl?: string;
chapters: NovelChapterData[];
wordCount: number;
/** TXT 探测到的编码 / 命中的目录规则名，详情展示与排查用 */
encoding?: string;
tocRuleName?: string;
/** EPUB 判定：正文总字数太少且图片多 = 图片型，调用方应走漫画通道 */
imageLike?: boolean;
}

/* ================= 编码探测 ================= */

const COMMON_SIMPLIFIED =
"的一是不了人我在有他这为之大来以个中上们到说国和地也子时道出而要于就下得可你年生自会那后能对着事其里所去行过家十用发天如然作方成者多日都三小军二无同么经法当起与好看学进种将还分此心前面又定见只主没公从";
const COMMON_TRADITIONAL =
"的一是不了人我在有他這為之大來以個中上們到說國和地也子時道出而要於就下得可你年生自會那後能對著事其裡所去行過家十用發天如然作方成者多日都三小軍二無同麼經法當起與好看學進種將還分此心前面又定見只主沒公從";

function decodeScore(text: string): number {
let score = 0;
for (const ch of text) {
const code = ch.codePointAt(0)?? 0;
if (code === 0xfffd) score -= 20;
else if (code < 0x20 && ch!== "\n" && ch!== "\r" && ch!== "\t") score -= 10;
else if (COMMON_SIMPLIFIED.includes(ch) || COMMON_TRADITIONAL.includes(ch)) score += 3;
else if (code >= 0x4e00 && code <= 0x9fff) score += 1;
else if (code >= 0x3040 && code <= 0x30ff) score -= 2; // 假名多半是解错
else if (code >= 0xac00 && code <= 0xd7af) score -= 2; // 谚文同理
else if (code >= 0xe000 && code <= 0xf8ff) score -= 5; // 私用区
}
return score;
}

export interface DecodedText {
text: string;
encoding: string;
}

/** 探测编码并解码整份 TXT 字节。 */
export function decodeTextBytes(bytes: Uint8Array): DecodedText {
if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
return { text: new TextDecoder("utf-8").decode(bytes.subarray(3)), encoding: "UTF-8"};
}
if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "UTF-16LE"};
}
if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
return { text: new TextDecoder("utf-16be").decode(bytes.subarray(2)), encoding: "UTF-16BE"};
}
// 无 BOM 的 UTF-16：一侧字节大量为 0
if (bytes.length >= 200) {
let evenZero = 0;
let oddZero = 0;
const n = Math.min(bytes.length, 8192);
for (let i = 0; i + 1 < n; i += 2) {
if (bytes[i] === 0) evenZero++;
if (bytes[i + 1] === 0) oddZero++;
}
const pairs = n / 2;
if (oddZero / pairs > 0.3 && evenZero / pairs < 0.05) {
return { text: new TextDecoder("utf-16le").decode(bytes), encoding: "UTF-16LE"};
}
if (evenZero / pairs > 0.3 && oddZero / pairs < 0.05) {
return { text: new TextDecoder("utf-16be").decode(bytes), encoding: "UTF-16BE"};
}
}
// UTF-8 严格试错：GBK/Big5 字节流极少能整段通过严格校验
try {
const text = new TextDecoder("utf-8", { fatal: true}).decode(bytes);
return { text, encoding: "UTF-8"};
} catch {
/* 不是 UTF-8，往下试 */
}
// GB18030（含 GBK）与 Big5 互解都能出汉字，靠常用字/乱码打分区分。
// WHATWG 的 gbk 标签解码器即 gb18030，统一用 gb18030。
const sample = bytes.subarray(0, Math.min(bytes.length, 256 * 1024));
const candidates = ["gb18030", "big5"] as const;
let best: { encoding: string; score: number} | null = null;
for (const enc of candidates) {
try {
const score = decodeScore(new TextDecoder(enc).decode(sample));
if (!best || score > best.score) best = { encoding: enc, score};
} catch {
/* 平台不支持该编码时跳过 */
}
}
const encoding = best?.encoding?? "gb18030";
return {
text: new TextDecoder(encoding).decode(bytes),
encoding: encoding === "gb18030"? "GBK/GB18030": "Big5",
};
}

/* ================= TXT 目录规则（照 Legado 默认 txtTocRule） ================= */

export interface TxtTocRule {
id?: string;
name: string;
rule: string;
enable: boolean;
serialNumber?: number;
example?: string;
/** 用户自定义（localStorage）为 true，内置默认 false/缺省 */
custom?: boolean;
}

const CN_NUM = "[\\d〇零一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟]";

/**
* Legado 默认目录规则集（app assets txtTocRule.json 的同类规则，
* 顺序即优先级：择优同分时靠前者胜，与 Legado reversed+>= 等价）。
*/
export const DEFAULT_TOC_RULES: TxtTocRule[] = [
{
name: "目录",
enable: true,
rule:
`^[ 　\\t]{0,4}(?:序章|序言|前言|引言|楔子|引子|序幕|正文(?![完结])|终章|尾声|后记|跋|附录|番外|外传|大结局|第\\s{0,4}${CN_NUM}+?\\s{0,4}(?:章|节(?!课)|卷|集(?![合和])|部(?![分赛游])|篇(?!张)|回(?!合)|话(?!说)|幕))` +
`(?:[ 　:：]{0,2}(?!\\s*$)|[ 　\\t]{0,4}$).{0,30}$`,
example: "第一章 雪夜",
},
{
name: "目录（带括号）",
enable: true,
rule:
`^[ 　\\t]{0,4}[\\]）)\\n]{0,6}?(?:序章|楔子|番外|第\\s{0,4}${CN_NUM}+?\\s{0,4}(?:章|节|卷|回|话|集|部|篇))[^】\\]）)\\n]{0,20}[】\\]）)].{0,30}$`,
example: "雪夜",
},
{
name: "卷/章（无「第」）",
enable: true,
rule: `^[ 　\\t]{0,4}(?:卷|章|回)\\s{0,4}${CN_NUM}+.{0,30}$`,
example: "卷一 雪夜",
},
{
name: "英文目录",
enable: true,
rule:
`^[ 　\\t]{0,4}(?:[Cc]hapter|[Ss]ection|[Pp]art|[Ee]pisode|[Bb]ook|[Vv]olume|[Nn]o\\.)\\s{0,4}[\\dIVXivx]{1,6}.{0,30}$`,
example: "Chapter 1 Snow",
},
{
name: "中文数字目录",
enable: true,
rule: `^[ 　\\t]{0,4}[〇零一二两三四五六七八九十百千万]{1,8}[、.．:：].{0,30}$`,
example: "一、雪夜",
},
{
name: "纯数字目录",
enable: true,
rule: `^[ 　\\t]{0,4}\\d{1,5}[：:,.，、_—\\-].{1,30}$`,
example: "1、雪夜",
},
];

const CUSTOM_RULES_KEY = "manga-reader:txt-toc-rules";

export function loadCustomTocRules(): TxtTocRule[] {
try {
const raw = JSON.parse(localStorage.getItem(CUSTOM_RULES_KEY)?? "[]") as unknown;
if (!Array.isArray(raw)) return [];
return raw.filter(
(r): r is TxtTocRule =>
!!r && typeof r === "object" &&
typeof (r as TxtTocRule).rule === "string" &&!!(r as TxtTocRule).rule.trim(),
).map((r) => ({...r, name: r.name || "自定义规则", enable: r.enable!== false, custom: true}));
} catch {
return [];
}
}

export function saveCustomTocRules(rules: TxtTocRule[]) {
try {
localStorage.setItem(CUSTOM_RULES_KEY, JSON.stringify(rules));
} catch {
/* 存不下时仅本次会话可见 */
}
}

/**
* 解析粘贴内容为目录规则：Legado TxtTocRule JSON（数组或单个对象，
* 字段 name/rule/enable/serialNumber/example，js 忽略）或一条裸正则。
* 返回规则数组；解析不出抛中文错误。
*/
export function parseTocRulesInput(input: string): TxtTocRule[] {
const text = input.trim();
if (!text) throw new Error("请先粘贴目录规则（Legado 规则 JSON 或一条正则）");
const toRule = (item: unknown, i: number): TxtTocRule | null => {
if (!item || typeof item!== "object") return null;
const o = item as Record<string, unknown>;
if (typeof o.rule!== "string" ||!o.rule.trim()) return null;
return {
name: typeof o.name === "string" && o.name.trim()? o.name.trim(): `自定义规则${i + 1}`,
rule: o.rule.trim(),
enable: o.enable!== false,
serialNumber: typeof o.serialNumber === "number"? o.serialNumber: undefined,
example: typeof o.example === "string"? o.example: undefined,
custom: true,
};
};
if (text.startsWith("[") || text.startsWith("{")) {
let parsed: unknown;
try {
parsed = JSON.parse(text);
} catch {
throw new Error("粘贴的内容不是合法 JSON（Legado 目录规则应为 [{name, rule, …}]）");
}
const list = (Array.isArray(parsed)? parsed: [parsed])
.map(toRule)
.filter((r): r is TxtTocRule =>!!r);
if (!list.length) throw new Error("JSON 里没找到带 rule 字段的目录规则");
for (const r of list) compileTocRule(r); // 提前报正则语法错误
return list;
}
const rule: TxtTocRule = { name: "自定义规则", rule: text, enable: true, custom: true};
compileTocRule(rule);
return [rule];
}

/** 编译目录规则：Legado 用 Pattern.MULTILINE；JS 加 m，英文不分大小写由规则自带。 */
export function compileTocRule(rule: TxtTocRule): RegExp {
try {
return new RegExp(rule.rule, "gm");
} catch (e) {
throw new Error(
`目录规则「${rule.name}」正则语法错误：${e instanceof Error? e.message: String(e)}`,
);
}
}

/**
* 择优（照 Legado TextFile.getTocRule）：在样本里数每条规则
* 「与上一个命中间隔 >1000 字」的命中数（过滤目录页里挤在一起的标题行），
* 命中最多者胜；同分靠前者胜（自定义规则排在内置之前）。
* 至少 1 次有效命中才算数，否则返回 null 走按字数切分。
*/
export function chooseTocRule(
sample: string,
rules: TxtTocRule[],
): { rule: TxtTocRule; regex: RegExp; hits: number} | null {
let best: { rule: TxtTocRule; regex: RegExp; hits: number} | null = null;
for (const rule of rules) {
if (!rule.enable) continue;
let regex: RegExp;
try {
regex = compileTocRule(rule);
} catch {
continue; // 坏规则跳过，不拖垮整批导入（Legado 同样只记日志）
}
let hits = 0;
let lastEnd = -1;
for (const m of sample.matchAll(regex)) {
const start = m.index?? 0;
if (lastEnd < 0 || start - lastEnd > 1000) {
hits++;
lastEnd = start + m[0].length;
}
}
if (hits >= 1 && (!best || hits > best.hits)) best = { rule, regex, hits};
}
return best;
}

/* ================= 段落重排 ================= */

const SENTENCE_END = /[。！？…」』】）.!?…]["'”’）】」』]*$/;

/**
 * 正文切段落 + 合并硬换行（照 Legado 段落处理思路）：
 * 每行先去首尾空白（含全角空格缩进，阅读器自己加首行缩进）；
 * 空行是段落分隔；上一行没以句末标点收尾、且够长（硬换行通常按
 * 固定宽度断行）、下一行不是缩进新段时，视为同一段被硬换行拆开，合并。
 */
export function reflowParagraphs(raw: string): string[] {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const paragraphs: string[] = [];
  let current = "";
  const flush = () => {
    const p = current.trim();
    if (p) paragraphs.push(p);
    current = "";
  };
  for (const line of lines) {
    const indented = /^[ 　\t]{2,}\S/.test(line);
    const text = line.replace(/^[ 　\t]+/, "").replace(/[ 　\t]+$/, "");
    if (!text) {
      flush();
      continue;
    }
    if (!current) {
      current = text;
      continue;
    }
    const hardWrapped =
      !indented &&
      current.length >= 15 &&
      !SENTENCE_END.test(current) &&
      !/^[「『“‘（【]/.test(text);
    if (hardWrapped) {
      // 中文之间不加空格；英文词间补一个空格
      current += /[A-Za-z0-9]$/.test(current) && /^[A-Za-z0-9]/.test(text) ? ` ${text}` : text;
    } else {
      flush();
      current = text;
    }
  }
  flush();
  return paragraphs;
}

function wordCountOf(chapters: NovelChapterData[]): number {
  return chapters.reduce(
    (n, c) => n + c.paragraphs.reduce((m, p) => m + p.length, 0),
    0,
  );
}

/** 无目录按字数切：每约 5000 字在段落边界切一章（Legado 10KB/章）。 */
function splitByLength(paragraphs: string[], targetChars = 5000): NovelChapterData[] {
  const chapters: NovelChapterData[] = [];
  let buf: string[] = [];
  let len = 0;
  for (const p of paragraphs) {
    buf.push(p);
    len += p.length;
    if (len >= targetChars) {
      chapters.push({ title: `第${chapters.length + 1}章`, paragraphs: buf });
      buf = [];
      len = 0;
    }
  }
  if (buf.length) {
    // 尾巴太短并入上一章（Legado 末段 <100 字节并入）
    if (chapters.length && len < 200) chapters[chapters.length - 1].paragraphs.push(...buf);
    else chapters.push({ title: `第${chapters.length + 1}章`, paragraphs: buf });
  }
  return chapters;
}

/** 超长章拆分（Legado maxLengthWithToc≈3 万字，标题加 (1)(2)…）。 */
function splitLongChapters(chapters: NovelChapterData[], maxChars = 30000): NovelChapterData[] {
  const out: NovelChapterData[] = [];
  for (const chapter of chapters) {
    const total = chapter.paragraphs.reduce((n, p) => n + p.length, 0);
    if (total <= maxChars) {
      out.push(chapter);
      continue;
    }
    const parts = splitByLength(chapter.paragraphs, 10000);
    parts.forEach((part, i) => {
      out.push({ title: `${chapter.title}(${i + 1})`, paragraphs: part.paragraphs });
    });
  }
  return out;
}

export interface SplitTxtResult {
  chapters: NovelChapterData[];
  tocRuleName?: string;
  /** 首章前的前言（≤500 字时 Legado 用作简介） */
  intro?: string;
}

/**
 * TXT 分章：自定义规则（启用中）优先参与择优，其次内置默认规则；
 * 都不命中按字数切分。样本取前 512KB 对应字符量（Legado 512000 字节）。
 */
export function splitTxtChapters(
  rawText: string,
  customRules: TxtTocRule[] = loadCustomTocRules(),
): SplitTxtResult {
  const text = rawText.replace(/\r\n?/g, "\n").replace(/^﻿/, "");
  const rules = [...customRules.filter((r) => r.enable), ...DEFAULT_TOC_RULES];
  const chosen = chooseTocRule(text.slice(0, 512000), rules);
  if (!chosen) {
    const paragraphs = reflowParagraphs(text);
    if (!paragraphs.length) throw new Error("TXT 里没有可读的文字内容");
    return { chapters: splitLongChapters(splitByLength(paragraphs)) };
  }
  const matches = [...text.matchAll(chosen.regex)];
  const chapters: NovelChapterData[] = [];
  let intro: string | undefined;
  const firstStart = matches[0].index ?? 0;
  const head = text.slice(0, firstStart);
  if (head.trim()) {
    const headParas = reflowParagraphs(head);
    if (headParas.length) {
      chapters.push({ title: "前言", paragraphs: headParas });
      const headText = headParas.join("\n");
      intro = headText.length <= 500 ? headText : headText.slice(0, 500);
    }
  }
  matches.forEach((m, i) => {
    const title = m[0].trim().replace(/[ 　\t]+/g, " ");
    const bodyStart = (m.index ?? 0) + m[0].length;
    const bodyEnd = i + 1 < matches.length ? (matches[i + 1].index ?? text.length) : text.length;
    const paragraphs = reflowParagraphs(text.slice(bodyStart, bodyEnd));
    chapters.push({
      title: title || `第${chapters.length + 1}章`,
      paragraphs,
      isVolume: paragraphs.length === 0 || undefined,
    });
  });
  // 卷名行（第X卷/部/篇、序章/番外等）无正文也保留为卷标题章（Legado isVolume）；
  // 普通章名无正文多半是书首目录页残留，成串出现时丢掉，单个保留（可能是真空章）
  const volumeLike = /卷|部|篇|序|楔子|番外|外传|尾声|后记/;
  for (const c of chapters) {
    c.isVolume = c.paragraphs.length === 0 && volumeLike.test(c.title) ? true : undefined;
  }
  const bodyTitles = new Set(
    chapters.filter((c) => c.paragraphs.length > 0).map((c) => c.title),
  );
  const firstBody = chapters.findIndex(
    (c, i) => c.paragraphs.length > 0 && !(i === 0 && c.title === "前言"),
  );
  const leadingEmpties = chapters
    .slice(0, firstBody < 0 ? chapters.length : firstBody)
    .filter((c) => c.paragraphs.length === 0).length;
  const cleaned = chapters.filter((c, i) => {
    if (c.paragraphs.length > 0 || c.isVolume) return true;
    // 书首目录页残留：与后面有正文的章同名，或正文开始前成串空章名
    if (bodyTitles.has(c.title)) return false;
    return !(leadingEmpties >= 3 && (firstBody < 0 || i < firstBody));
  });
  return {
    chapters: splitLongChapters(cleaned.length ? cleaned : chapters),
    tocRuleName: chosen.rule.name,
    intro,
  };
}

/** 解析一份 TXT 文件字节为整本书。 */
export function parseTxtNovel(bytes: Uint8Array, fallbackTitle: string): ParsedNovel {
  if (!bytes.length) throw new Error("TXT 文件是空的");
  const { text, encoding } = decodeTextBytes(bytes);
  if (!text.trim()) throw new Error("TXT 里没有可读的文字内容");
  const { chapters, tocRuleName, intro } = splitTxtChapters(text);
  return {
    title: fallbackTitle,
    description: intro,
    tags: [],
    chapters,
    wordCount: wordCountOf(chapters),
    encoding,
    tocRuleName,
  };
}

/* ================= EPUB：zip 中央目录 + DecompressionStream ================= */

interface ZipEntry {
name: string;
method: number;
compressedSize: number;
size: number;
localOffset: number;
}

function u16(view: DataView, off: number): number {
return view.getUint16(off, true);
}
function u32(view: DataView, off: number): number {
return view.getUint32(off, true);
}

/** 解析 zip 中央目录（支持 zip64 扩展字段与 EOCD64）。 */
export function readZipDirectory(bytes: Uint8Array): Map<string, ZipEntry> {
const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
// 从尾部找 EOCD（注释最长 64KB）
let eocd = -1;
const scanStart = Math.max(0, bytes.length - 22 - 0xffff);
for (let i = bytes.length - 22; i >= scanStart; i--) {
if (u32(view, i) === 0x06054b50) {
eocd = i;
break;
}
}
if (eocd < 0) throw new Error("不是有效的 EPUB/ZIP 文件（找不到压缩目录）");
let count = u16(view, eocd + 10);
let cdOffset = u32(view, eocd + 16);
if (count === 0xffff || cdOffset === 0xffffffff) {
// zip64：EOCD 前 20 字节是 locator
const locator = eocd - 20;
if (locator < 0 || u32(view, locator)!== 0x07064b50) {
throw new Error("EPUB 是 zip64 格式但目录损坏，无法导入");
}
const eocd64 = Number(view.getBigUint64(locator + 8, true));
if (u32(view, eocd64)!== 0x06064b50) throw new Error("EPUB zip64 目录损坏，无法导入");
count = Number(view.getBigUint64(eocd64 + 32, true));
cdOffset = Number(view.getBigUint64(eocd64 + 48, true));
}
const entries = new Map<string, ZipEntry>();
const nameDecoder = new TextDecoder("utf-8");
let off = cdOffset;
for (let i = 0; i < count; i++) {
if (off + 46 > bytes.length || u32(view, off)!== 0x02014b50) break;
const method = u16(view, off + 10);
let compressedSize = u32(view, off + 20);
let size = u32(view, off + 24);
const nameLen = u16(view, off + 28);
const extraLen = u16(view, off + 30);
const commentLen = u16(view, off + 32);
let localOffset = u32(view, off + 42);
const name = nameDecoder.decode(bytes.subarray(off + 46, off + 46 + nameLen));
// zip64 扩展字段 0x0001：按 size/compressed/offset 顺序补 0xFFFFFFFF 的项
let extraOff = off + 46 + nameLen;
const extraEnd = extraOff + extraLen;
while (extraOff + 4 <= extraEnd) {
const tag = u16(view, extraOff);
const len = u16(view, extraOff + 2);
if (tag === 0x0001) {
let p = extraOff + 4;
if (size === 0xffffffff) { size = Number(view.getBigUint64(p, true)); p += 8;}
if (compressedSize === 0xffffffff) { compressedSize = Number(view.getBigUint64(p, true)); p += 8;}
if (localOffset === 0xffffffff) { localOffset = Number(view.getBigUint64(p, true));}
}
extraOff += 4 + len;
}
if (!name.endsWith("/")) {
entries.set(name, { name, method, compressedSize, size, localOffset});
}
off += 46 + nameLen + extraLen + commentLen;
}
if (!entries.size) throw new Error("EPUB 里没有任何文件");
return entries;
}

const MAX_ENTRY_BYTES = 96 * 1024 * 1024;

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
if (typeof DecompressionStream === "undefined") {
throw new Error("当前环境不支持解压 EPUB（缺少 DecompressionStream）");
}
const stream = new Blob([data as BlobPart])
.stream()
.pipeThrough(new DecompressionStream("deflate-raw"));
return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 取 zip 内一个文件字节（stored / deflate）。 */
export async function readZipEntry(bytes: Uint8Array, entry: ZipEntry): Promise<Uint8Array> {
if (entry.size > MAX_ENTRY_BYTES) {
throw new Error(`EPUB 内文件过大（${entry.name}），无法导入`);
}
const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const off = entry.localOffset;
if (off + 30 > bytes.length || u32(view, off)!== 0x04034b50) {
throw new Error("EPUB 文件损坏（本地文件头对不上）");
}
const nameLen = u16(view, off + 26);
const extraLen = u16(view, off + 28);
const dataStart = off + 30 + nameLen + extraLen;
const compressed = bytes.subarray(dataStart, dataStart + entry.compressedSize);
if (entry.method === 0) return compressed.slice();
if (entry.method === 8) return inflateRaw(compressed);
throw new Error(`EPUB 使用了不支持的压缩方式（method ${entry.method}）`);
}

/* ---------- 轻量 XML/XHTML 处理（不依赖 DOMParser，Node 自测可跑） ---------- */

export function decodeEntities(text: string): string {
return text
.replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
.replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
.replace(/&nbsp;/gi, " ")
.replace(/&lt;/gi, "<")
.replace(/&gt;/gi, ">")
.replace(/&quot;/gi, '"')
.replace(/&apos;/gi, "'")
.replace(/&amp;/gi, "&");
}

function parseAttrs(tag: string): Record<string, string> {
const attrs: Record<string, string> = {};
for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
attrs[m[1].toLowerCase()] = decodeEntities(m[2]?? m[3]?? "");
}
return attrs;
}

function tagText(xml: string, localName: string): string | undefined {
const re = new RegExp(
`<(?:[\\w.-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${localName}>`,
"i",
);
const m = xml.match(re);
if (!m) return undefined;
const text = decodeEntities(m[1].replace(/<[^>]+>/g, "")).trim();
return text || undefined;
}

function allTagTexts(xml: string, localName: string): string[] {
const re = new RegExp(
`<(?:[\\w.-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${localName}>`,
"gi",
);
return [...xml.matchAll(re)]
.map((m) => decodeEntities(m[1].replace(/<[^>]+>/g, "")).trim())
.filter(Boolean);
}

/** 把相对 href 解析成包内路径（处理../、百分号编码、锚点）。 */
export function resolveHref(baseDir: string, href: string): { path: string; fragment?: string} {
const [rawPath, fragment] = href.split("#", 2);
let decoded = rawPath;
try {
decoded = decodeURIComponent(rawPath);
} catch {
/* 保持原样 */
}
const parts = (decoded.startsWith("/")? decoded.slice(1): `${baseDir}${decoded}`).split("/");
const out: string[] = [];
for (const part of parts) {
if (!part || part === ".") continue;
if (part === "..") out.pop();
else out.push(part);
}
return { path: out.join("/"), fragment: fragment || undefined};
}

function dirOf(path: string): string {
const i = path.lastIndexOf("/");
return i >= 0? path.slice(0, i + 1): "";
}

/**
* XHTML 抽正文段落：块级标签断段、br 断行、图片留占位说明、
* 去 script/style/head/注释，实体解码，段内空白折叠。
*/
export function xhtmlToParagraphs(xhtml: string): string[] {
  let html = xhtml
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<img\b[^>]*>/gi, (tag) => {
      const attrs = parseAttrs(tag);
      const label = (attrs.alt || attrs.title || "").trim();
      return `\n\n\u3010图片${label ? `：${label}` : ""}\u3011\n\n`;
    })
    .replace(/<image\b[^>]*>/gi, "\n\n\u3010图片\u3011\n\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(
      /<\/?(p|div|h[1-6]|li|blockquote|tr|section|article|header|footer|figcaption|pre)\b[^>]*>/gi,
      "\n\n",
    )
    .replace(/<[^>]+>/g, "");
  html = decodeEntities(html);
  return html
    .split(/\n\s*\n/)
    .map((p) => p.replace(/[ \t\u3000]+/g, " ").replace(/\s*\n\s*/g, "").trim())
    .filter(Boolean);
}

interface EpubManifestItem {
  id: string;
  href: string;
  mediaType: string;
  properties: string;
}

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|avif|bmp|svg)$/i;

function mimeOf(path: string): string {
  const ext = path.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  return {
    jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
    gif: "image/gif", avif: "image/avif", bmp: "image/bmp", svg: "image/svg+xml",
  }[ext] ?? "application/octet-stream";
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

/**
 * 解析文字型 EPUB。图片型/固定版式不抛错、置 imageLike=true 交调用方
 * 回退漫画通道；DRM/损坏抛中文错误。
 */
export async function parseEpubNovel(
  bytes: Uint8Array,
  fallbackTitle: string,
): Promise<ParsedNovel> {
  const entries = readZipDirectory(bytes);
  const readText = async (path: string): Promise<string | null> => {
    const entry = entries.get(path);
    if (!entry) return null;
    const data = await readZipEntry(bytes, entry);
    return decodeTextBytes(data).text;
  };

  const encryption = await readText("META-INF/encryption.xml");
  if (encryption && /EncryptedData/i.test(encryption)) {
    throw new Error("EPUB 带 DRM/加密保护，无法导入");
  }

  // container.xml → OPF 路径
  let opfPath: string | undefined;
  const container = await readText("META-INF/container.xml");
  if (container) {
    for (const m of container.matchAll(/<rootfile\b[^>]*>/gi)) {
      const attrs = parseAttrs(m[0]);
      if (attrs["full-path"]) {
        opfPath = attrs["full-path"];
        break;
      }
    }
  }
  if (!opfPath || !entries.has(opfPath)) {
    opfPath = [...entries.keys()].find((n) => n.toLowerCase().endsWith(".opf"));
  }
  if (!opfPath) throw new Error("不是有效的 EPUB（找不到 OPF 清单）");
  const opf = await readText(opfPath);
  if (!opf) throw new Error("读 EPUB 清单失败");
  const opfDir = dirOf(opfPath);

  const title = tagText(opf, "title") ?? fallbackTitle;
  const author = allTagTexts(opf, "creator").join("、") || undefined;
  const description = tagText(opf, "description")?.replace(/<[^>]+>/g, "").trim() || undefined;
  const tags = allTagTexts(opf, "subject");
  let seriesName: string | undefined;
  let volume: string | undefined;
  let coverId: string | undefined;
  for (const m of opf.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = parseAttrs(m[0]);
    if (attrs.name === "calibre:series") seriesName = attrs.content;
    if (attrs.name === "calibre:series_index") volume = attrs.content;
    if (attrs.name === "cover") coverId = attrs.content;
    if (attrs.property === "belongs-to-collection") {
      seriesName = decodeEntities(m[0].replace(/<[^>]+>/g, "")).trim() || seriesName;
    }
  }
  const fixedLayout = /rendition:layout[^<]*pre-paginated/i.test(opf);

  const manifest = new Map<string, EpubManifestItem>();
  for (const m of opf.matchAll(/<item\b[^>]*>/gi)) {
    const attrs = parseAttrs(m[0]);
    if (!attrs.id || !attrs.href) continue;
    manifest.set(attrs.id, {
      id: attrs.id,
      href: attrs.href,
      mediaType: attrs["media-type"] ?? "",
      properties: attrs.properties ?? "",
    });
  }
  const spineIds: string[] = [];
  let ncxId: string | undefined;
  const spineTag = opf.match(/<spine\b[^>]*>/i)?.[0];
  if (spineTag) ncxId = parseAttrs(spineTag).toc;
  for (const m of opf.matchAll(/<itemref\b[^>]*>/gi)) {
    const attrs = parseAttrs(m[0]);
    if (attrs.idref && attrs.linear !== "no") spineIds.push(attrs.idref);
  }
  if (!spineIds.length) throw new Error("EPUB 里没有可读的章节（spine 为空）");

  // 目录标题：优先 nav（EPUB3），其次 NCX；键 = 包内路径#锚点
  const tocTitles = new Map<string, string>();
  const navItem = [...manifest.values()].find((i) => /\bnav\b/.test(i.properties));
  const collectToc = (html: string, baseDir: string, linkRe: RegExp) => {
    for (const m of html.matchAll(linkRe)) {
      const href = decodeEntities(m[1]);
      const label = decodeEntities(m[2].replace(/<[^>]+>/g, ""))
        .replace(/\s+/g, " ")
        .trim();
      if (!href || !label) continue;
      const { path, fragment } = resolveHref(baseDir, href);
      const key = fragment ? `${path}#${fragment}` : path;
      if (!tocTitles.has(key)) tocTitles.set(key, label);
    }
  };
  if (navItem) {
    const navPath = resolveHref(opfDir, navItem.href).path;
    const navHtml = await readText(navPath);
    if (navHtml) {
      const tocNav =
        navHtml.match(/<nav\b[^>]*epub:type\s*=\s*"[^"]*\btoc\b[^"]*"[^>]*>([\s\S]*?)<\/nav>/i)?.[1] ??
        navHtml;
      collectToc(tocNav, dirOf(navPath), /<a\b[^>]*href\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi);
    }
  }
  if (!tocTitles.size && ncxId && manifest.has(ncxId)) {
    const ncxPath = resolveHref(opfDir, manifest.get(ncxId)!.href).path;
    const ncx = await readText(ncxPath);
    if (ncx) {
      // navPoint 内 navLabel/text 在 content src 之前，顺序与 nav 的 <a> 相反
      for (const m of ncx.matchAll(
        /<navLabel>[\s\S]*?<text>([\s\S]*?)<\/text>[\s\S]*?<content\b[^>]*src\s*=\s*"([^"]+)"/gi,
      )) {
        const label = decodeEntities(m[1].replace(/<[^>]+>/g, "")).trim();
        const { path, fragment } = resolveHref(dirOf(ncxPath), decodeEntities(m[2]));
        const key = fragment ? `${path}#${fragment}` : path;
        if (label && !tocTitles.has(key)) tocTitles.set(key, label);
      }
    }
  }

  // 逐 spine 文档抽正文；同文件多个目录锚点时按锚点切章
  const chapters: NovelChapterData[] = [];
  let imageCount = 0;
  for (const id of spineIds) {
    const item = manifest.get(id);
    if (!item) continue;
    const path = resolveHref(opfDir, item.href).path;
    if (IMAGE_EXT_RE.test(path)) {
      imageCount++;
      continue;
    }
    const xhtml = await readText(path);
    if (xhtml === null) continue;
    imageCount += (xhtml.match(/<img\b|<image\b/gi) ?? []).length;
    const anchors = [...tocTitles.entries()]
      .filter(([key]) => key.startsWith(`${path}#`))
      .map(([key, label]) => ({ fragment: key.slice(path.length + 1), label }))
      .map((a) => {
        const re = new RegExp(`\\bid\\s*=\\s*["']${a.fragment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`);
        return { ...a, at: xhtml.search(re) };
      })
      .filter((a) => a.at >= 0)
      .sort((a, b) => a.at - b.at);
    if (anchors.length > 1) {
      anchors.forEach((anchor, i) => {
        const slice = xhtml.slice(anchor.at, anchors[i + 1]?.at ?? xhtml.length);
        const paragraphs = xhtmlToParagraphs(slice);
        chapters.push({ title: anchor.label, paragraphs, isVolume: !paragraphs.length || undefined });
      });
      continue;
    }
    const paragraphs = xhtmlToParagraphs(xhtml);
    const heading = tagText(xhtml, "h1") ?? tagText(xhtml, "h2") ?? tagText(xhtml, "title");
    const title2 =
      tocTitles.get(path) ??
      (anchors[0]?.label) ??
      (heading && heading !== title ? heading : undefined) ??
      `第${chapters.length + 1}章`;
    // 跳过纯封面/版权页这类无正文小页（有目录标题的卷名页保留）
    if (!paragraphs.length && !tocTitles.has(path)) continue;
    if (
      paragraphs.length <= 2 &&
      paragraphs.join("").length < 60 &&
      /cover|titlepage|copyright|封面|版权/i.test(path)
    ) {
      continue;
    }
    chapters.push({ title: title2, paragraphs, isVolume: !paragraphs.length || undefined });
  }

  const wordCount = wordCountOf(chapters);
  const imageLike = fixedLayout || (wordCount < 1000 && imageCount >= 3) || wordCount === 0;
  if (!chapters.length && !imageLike) throw new Error("EPUB 里没找到可读的正文");

  // 封面：properties=cover-image / meta cover / 文件名含 cover 的图片
  let coverDataUrl: string | undefined;
  const coverItem =
    [...manifest.values()].find((i) => /\bcover-image\b/.test(i.properties)) ??
    (coverId ? manifest.get(coverId) : undefined) ??
    [...manifest.values()].find(
      (i) => /cover/i.test(i.href) && IMAGE_EXT_RE.test(i.href),
    );
  if (coverItem) {
    const coverPath = resolveHref(opfDir, coverItem.href).path;
    const entry = entries.get(coverPath);
    if (entry && entry.size <= 8 * 1024 * 1024) {
      const data = await readZipEntry(bytes, entry);
      coverDataUrl = await shrinkCoverDataUrl(data, mimeOf(coverPath));
    }
  }

  return {
    title,
    author,
    description,
    tags,
    seriesName,
    volume,
    coverDataUrl,
    chapters: splitLongChapters(chapters),
    wordCount,
    imageLike,
  };
}

/**
 * 封面缩小到约 144×192 JPEG dataURL（书架/摘要存 localStorage，不能太大）；
 * 无 canvas（Node 自测）时小图原样、大图放弃。
 */
export async function shrinkCoverDataUrl(
  data: Uint8Array,
  mime: string,
): Promise<string | undefined> {
  if (typeof document === "undefined" || typeof Image === "undefined") {
    return data.length <= 120 * 1024 ? bytesToDataUrl(data, mime) : undefined;
  }
  try {
    const url = URL.createObjectURL(new Blob([data as BlobPart], { type: mime }));
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("封面图片解码失败"));
        el.src = url;
      });
      const scale = Math.min(1, 144 / img.naturalWidth, 192 / img.naturalHeight);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) return undefined;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/jpeg", 0.72);
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return data.length <= 120 * 1024 ? bytesToDataUrl(data, mime) : undefined;
  }
}

/** 无封面时生成文字封面（Legado 默认封面同理）：书名排在纯色底上。 */
export function makeTextCoverDataUrl(title: string, author?: string): string | undefined {
  if (typeof document === "undefined") return undefined;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 144;
    canvas.height = 192;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    // 按书名散列取一个沉稳底色
    let hash = 0;
    for (const ch of title) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
    const hues = [210, 160, 265, 20, 340, 190, 45, 120];
    ctx.fillStyle = `hsl(${hues[hash % hues.length]} 38% 32%)`;
    ctx.fillRect(0, 0, 144, 192);
    ctx.fillStyle = "rgba(255,255,255,0.92)";
    ctx.textAlign = "center";
    const chars = [...title.replace(/\s+/g, "")].slice(0, 24);
    const perLine = chars.length <= 8 ? 4 : 5;
    ctx.font = `600 ${perLine === 4 ? 24 : 20}px sans-serif`;
    for (let i = 0; i * perLine < chars.length; i++) {
      ctx.fillText(chars.slice(i * perLine, (i + 1) * perLine).join(""), 72, 52 + i * 30);
    }
    if (author) {
      ctx.font = "12px sans-serif";
      ctx.fillStyle = "rgba(255,255,255,0.75)";
      ctx.fillText(author.slice(0, 12), 72, 176);
    }
    return canvas.toDataURL("image/jpeg", 0.72);
  } catch {
    return undefined;
  }
}

/* ================= IndexedDB 存储 ================= */

export interface NovelBookMeta {
  id: string;
  title: string;
  author?: string;
  description?: string;
  tags: string[];
  seriesName?: string;
  volume?: string;
  coverDataUrl?: string;
  /** txt / epub-text */
  format: string;
  chapterTitles: string[];
  chapterWordCounts: number[];
  wordCount: number;
  bytes: number;
  addedAt: number;
  encoding?: string;
  tocRuleName?: string;
}

interface NovelChapterRecord {
  key: string;
  bookId: string;
  index: number;
  title: string;
  paragraphs: string[];
  isVolume?: boolean;
}

const DB_NAME = "manga-reader-local-novel";
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;
function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("当前环境不支持 IndexedDB，无法保存本地文字书"));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("books")) {
          db.createObjectStore("books", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("chapters")) {
          const store = db.createObjectStore("chapters", { keyPath: "key" });
          store.createIndex("bookId", "bookId", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(new Error(`打开本地书库失败：${req.error?.message ?? "未知错误"}`));
    });
    dbPromise.catch(() => {
      dbPromise = null;
    });
  }
  return dbPromise;
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(new Error(`保存本地文字书失败：${tx.error?.message ?? "未知错误"}（存储空间可能不足）`));
    tx.onabort = () =>
      reject(new Error(`保存本地文字书被中断：${tx.error?.message ?? "存储空间可能不足"}`));
  });
}

function reqDone<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new Error(req.error?.message ?? "IndexedDB 读取失败"));
  });
}

/** 整本写入（同 id 覆盖：先删旧章节再写，导入同名同大小文件时复用 id）。 */
export async function saveNovelBook(
  meta: NovelBookMeta,
  chapters: NovelChapterData[],
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(["books", "chapters"], "readwrite");
  const done = txDone(tx);
  const chapterStore = tx.objectStore("chapters");
  const oldKeys = await reqDone(chapterStore.index("bookId").getAllKeys(meta.id));
  for (const key of oldKeys) chapterStore.delete(key);
  tx.objectStore("books").put(meta);
  chapters.forEach((chapter, index) => {
    const record: NovelChapterRecord = {
      key: `${meta.id}:${index}`,
      bookId: meta.id,
      index,
      title: chapter.title,
      paragraphs: chapter.paragraphs,
      isVolume: chapter.isVolume,
    };
    chapterStore.put(record);
  });
  await done;
}

export async function loadNovelMeta(id: string): Promise<NovelBookMeta | undefined> {
  const db = await openDb();
  const tx = db.transaction("books", "readonly");
  return reqDone(tx.objectStore("books").get(id)) as Promise<NovelBookMeta | undefined>;
}

export async function listNovelMetas(): Promise<NovelBookMeta[]> {
  const db = await openDb();
  const tx = db.transaction("books", "readonly");
  const all = (await reqDone(tx.objectStore("books").getAll())) as NovelBookMeta[];
  return all.sort((a, b) => b.addedAt - a.addedAt);
}

export async function loadNovelChapter(
  bookId: string,
  index: number,
): Promise<NovelChapterData | undefined> {
  const db = await openDb();
  const tx = db.transaction("chapters", "readonly");
  const record = (await reqDone(
    tx.objectStore("chapters").get(`${bookId}:${index}`),
  )) as NovelChapterRecord | undefined;
  if (!record) return undefined;
  return { title: record.title, paragraphs: record.paragraphs, isVolume: record.isVolume };
}

/** 删除整本：元数据 + 全部章节。 */
export async function deleteNovelBookData(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(["books", "chapters"], "readwrite");
  const done = txDone(tx);
  tx.objectStore("books").delete(id);
  const chapterStore = tx.objectStore("chapters");
  const keys = await reqDone(chapterStore.index("bookId").getAllKeys(id));
  for (const key of keys) chapterStore.delete(key);
  await done;
}
