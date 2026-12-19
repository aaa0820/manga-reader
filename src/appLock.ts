import { reactive } from "vue";

/**
 * 启动密码 / 隐私锁。
 * 密码只存加盐 SHA-256 哈希在本机独立键，不进备份/WebDAV；
 * 恢复备份、同步覆盖都不会冲掉或带走锁。忘记密码无后门：
 * 只能清除应用数据（设置页已明示）。
 * 这是防随手翻看的隐私锁，不是加密：本地数据本身未加密，
 * 拿到设备文件系统的人仍可读 localStorage，不要当保险箱用。
 */
const LOCK_KEY = "manga-reader:app-lock";

export type AutoLockMinutes = 0 | 1 | 5 | 15 | -1; // 0=切后台立即，-1=只在启动时

interface LockRecord {
  salt: string;
  hash: string;
  autoLockMinutes: AutoLockMinutes;
  updatedAt: number;
}

function loadRecord(): LockRecord | null {
  try {
    const raw = localStorage.getItem(LOCK_KEY);
    if (!raw) return null;
    const r = JSON.parse(raw) as Partial<LockRecord>;
    if (typeof r.salt !== "string" || typeof r.hash !== "string" || !r.hash) return null;
    const mins = [0, 1, 5, 15, -1].includes(r.autoLockMinutes as number)
      ? (r.autoLockMinutes as AutoLockMinutes)
      : 0;
    return { salt: r.salt, hash: r.hash, autoLockMinutes: mins, updatedAt: r.updatedAt ?? 0 };
  } catch {
    return null;
  }
}

let record = loadRecord();

export const lockState = reactive({
  enabled: !!record,
  /** 启动时若已设锁直接锁定，解锁前不渲染主界面内容 */
  locked: !!record,
  autoLockMinutes: (record?.autoLockMinutes ?? 0) as AutoLockMinutes,
});

function persist() {
  try {
    if (record) localStorage.setItem(LOCK_KEY, JSON.stringify(record));
    else localStorage.removeItem(LOCK_KEY);
  } catch { /* 存储不可用时锁只在本次会话生效 */ }
  lockState.enabled = !!record;
  lockState.autoLockMinutes = record?.autoLockMinutes ?? 0;
}

async function hashPassword(password: string, salt: string): Promise<string> {
  const text = `${salt}:${password}`;
  if (crypto?.subtle) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  // 非安全上下文（极少数 WebView）无 subtle：FNV-1a 兜底，仅防明文落盘
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    h1 = Math.imul(h1 ^ text.charCodeAt(i), 0x01000193) >>> 0;
    h2 = Math.imul(h2 + text.charCodeAt(i), 0x85ebca6b) >>> 0;
  }
  return `fnv${h1.toString(16)}${h2.toString(16)}`;
}

function newSalt(): string {
  const arr = new Uint8Array(16);
  crypto.getRandomValues(arr);
  return [...arr].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function setLockPassword(password: string): Promise<void> {
  if (password.length < 4) throw new Error("密码至少 4 位");
  const salt = newSalt();
  record = {
    salt,
    hash: await hashPassword(password, salt),
    autoLockMinutes: record?.autoLockMinutes ?? 0,
    updatedAt: Date.now(),
  };
  persist();
}

export async function verifyLockPassword(password: string): Promise<boolean> {
  if (!record) return true;
  return (await hashPassword(password, record.salt)) === record.hash;
}

export async function disableLock(password: string): Promise<boolean> {
  if (!(await verifyLockPassword(password))) return false;
  record = null;
  lockState.locked = false;
  persist();
  return true;
}

export function setAutoLockMinutes(mins: AutoLockMinutes) {
  if (!record) return;
  record = { ...record, autoLockMinutes: mins, updatedAt: Date.now() };
  persist();
}

export function lockNow() {
  if (record) lockState.locked = true;
}

export function unlock() {
  lockState.locked = false;
}

/* 切后台自动锁：记隐藏时刻，回前台超过设定时长才锁；
   0 分钟 = 一切后台回来就锁；-1 = 只在启动时锁。 */
let hiddenAt = 0;
export function installAutoLock() {
  document.addEventListener("visibilitychange", () => {
    if (!record) return;
    if (document.visibilityState === "hidden") {
      hiddenAt = Date.now();
    } else if (hiddenAt) {
      const mins = record.autoLockMinutes;
      if (mins === 0 || (mins > 0 && Date.now() - hiddenAt >= mins * 60_000)) {
        lockState.locked = true;
      }
      hiddenAt = 0;
    }
  });
}
