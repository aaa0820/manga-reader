/** 页面状态会话缓存：详情/阅读器是叠加页，返回时下层组件已被卸载，
 * 用模块级缓存保存已加载数据与滚动位置，返回秒开不重复请求。
 * 手动刷新传 force 绕过；条目 15 分钟过期，容量有限防内存涨。 */
const TTL = 15 * 60 * 1000;
const MAX = 60;
const cache = new Map<string, { at: number; value: unknown }>();

export function getPageCache<T>(key: string): T | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > TTL) {
    cache.delete(key);
    return undefined;
  }
  // LRU：命中挪到末尾
  cache.delete(key);
  cache.set(key, hit);
  return hit.value as T;
}

export function setPageCache(key: string, value: unknown) {
  cache.delete(key);
  cache.set(key, { at: Date.now(), value });
  while (cache.size > MAX) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function dropPageCache(prefix: string) {
  for (const key of [...cache.keys()]) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
}
