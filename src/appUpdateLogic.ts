/**
 * 更新新旧判定纯逻辑（无 Vue/localStorage 依赖，可单测）。
 *
 * 背景 bug（v1.0.244 真机）：用户从旧版更新到 244 后仍弹「发现新版本
 * Build #244」。原因是弹窗用的是更新前缓存的 latest（isNewer=true、
 * 无 version 字段的旧格式），缓存失效条件只清「构建号 < 当前」，
 * 等于当前的不清，启动自动检查又优先弹缓存、不重新联网核对。
 * 修法：任何展示/弹窗前都按当前构建号重新判定，不信任缓存里的 isNewer；
 * 同版本（构建号相等或版本号相等）一律不算新版。
 */

export interface UpdateInfoLike {
  kind: string;
  label: string;
  version?: string;
  isNewer: boolean;
  unknown?: boolean;
}

export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.replace(/^v/i, "").split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

/** 从更新信息里解析构建号：label「#244」优先，其次版本号 1.0.244 的尾段 */
export function parseUpdateBuildNumber(info: UpdateInfoLike): number {
  const fromLabel = Number(info.label.replace(/^#/, "")) || 0;
  if (fromLabel > 0 && info.label.startsWith("#")) return fromLabel;
  const m = (info.version ?? "").replace(/^v/i, "").match(/^1\.0\.(\d+)$/);
  return m ? Number(m[1]) || 0 : 0;
}

/**
 * 这条更新信息是否真的比当前构建新。
 * 当前构建号已知（CI 包）时以构建号为准：相等/更小都不是新版，
 * 不看 info.isNewer（那可能是旧版本 App 缓存下来的过期判定）。
 * 构建号解析不出时退到版本号比较；都没有才信 isNewer（本地开发构建）。
 */
export function isUpdateNewerThanCurrent(
  info: UpdateInfoLike,
  currentBuildNumber: number,
  currentVersion: string,
): boolean {
  if (info.unknown) return false;
  const build = parseUpdateBuildNumber(info);
  if (build > 0 && currentBuildNumber > 0) return build > currentBuildNumber;
  if (info.version) return compareVersions(info.version, currentVersion) > 0;
  if (build > 0 && currentVersion) {
    // 当前构建号未知但版本号是 1.0.N 形式时仍可比
    return compareVersions(`1.0.${build}`, currentVersion) > 0;
  }
  return info.isNewer === true;
}

export function updateInfoKey(info: UpdateInfoLike): string {
  return `${info.kind}:${info.label}`;
}

export interface ShouldShowOptions {
  manual?: boolean;
  currentBuildNumber: number;
  currentVersion: string;
  skippedKey?: string;
  dismissedKey?: string;
  snoozedKey?: string;
  snoozedOn?: string;
  today?: string;
}

/** 是否该为这个版本弹窗：同版本/旧版本永不弹（手动检查也一样），
 *  跳过/稍后只影响自动弹窗。 */
export function shouldShowUpdate(info: UpdateInfoLike, opts: ShouldShowOptions): boolean {
  if (info.unknown) return false;
  if (!isUpdateNewerThanCurrent(info, opts.currentBuildNumber, opts.currentVersion)) return false;
  if (opts.manual) return true;
  const key = updateInfoKey(info);
  if (opts.skippedKey === key || opts.dismissedKey === key) return false;
  if (opts.snoozedKey === key && opts.today && opts.snoozedOn === opts.today) return false;
  return true;
}
