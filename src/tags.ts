/** 标签统一清洗：各源 tags/kind 写法凌乱（带「标签：」前缀、一条多值、重复），
 *  宿主层一处清洗，所有源受益。规则：拆分 → 去前缀/丢元信息 → 归一去重。 */

/** 只留值的标签类前缀 */
const VALUE_PREFIX = /^(?:标签|分类|类型|题材|风格|genre|tags?|category)\s*[:：]\s*/i;
/** 整条丢弃的元信息前缀（不是标签） */
const DROP_PREFIX = /^(?:更新|字数|状态|作者|最新章节|最后更新|人气|点击|收藏|评分|连载|完结状态)\s*[:：]/;

/** 全角转半角 + 小写 + 去空白，作去重键 */
function normKey(s: string): string {
  return s
    .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/\u3000/g, " ")
    .toLowerCase()
    .replace(/\s+/g, "");
}

export function cleanTags(raw: Iterable<string> | null | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    // 一条里含 、/，/,/|/换行 分隔多标签的先拆；空格拆分交给逐词处理
    for (const part of String(item ?? "").split(/[,，、|/\n]+/)) {
      // 含中文的按空格拆（kind 串）；纯英文短语标签保留整条不拆
      const toks = /[\u4e00-\u9fff]/.test(part)
        ? part.trim().split(/\s+/).filter(Boolean)
        : [part.trim()].filter(Boolean);
      for (let tok of toks) {
        if (DROP_PREFIX.test(tok)) continue;
        tok = tok.replace(VALUE_PREFIX, "").replace(/^#/, "").trim();
        // 「标签：」与值被空格拆开时前缀单独成词，丢弃
        if (!tok || /^(?:标签|分类|类型)[:：]?$/.test(tok)) continue;
        // 纯数字/字数残留不是标签
        if (/^[\d.]+[万千百亿]?字?$/.test(tok)) continue;
        const key = normKey(tok);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(tok);
      }
    }
  }
  return out;
}
