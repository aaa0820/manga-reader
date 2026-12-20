import { settings } from "./store";

/**
 * 中英双语（核心文案）：底栏、设置一级/二级标题、各页大标题、搜索框、
 * 隐私锁、更新检查、快捷键说明走这里；源插件返回的内容、漫画名、
 * 设置二级页内的长说明仍为中文（逐项翻译收益低且易与功能脱节）。
 * t() 直接读 settings.language，在模板/computed 里调用即响应式切换。
 */
export type Locale = "zh" | "en";

const zh = {
  "nav.home": "首页",
  "nav.shelf": "书架",
  "nav.sources": "源管理",
  "nav.settings": "设置",
  "nav.search": "搜索",
  "common.back": "返回",
  "common.cancel": "取消",
  "common.confirm": "确定",
  "common.close": "关闭",
  "app.exitAgain": "再按一次退出",
  "page.shelf": "我的书架",
  "page.shelfShort": "书架",
  "page.search": "搜索",
  "page.history": "阅读历史",
  "page.feed": "更新",
  "page.latest": "多源最新",
  "page.stats": "阅读统计",
  "search.placeholderAll": "在全部源里搜索漫画名",
  "search.placeholder": "搜索漫画名，留空看热门",
  "settings.title": "设置",
  "settings.sub": "外观、阅读、书架与存储",
  "settings.group.personal": "个性化",
  "settings.group.shelf": "书架与历史",
  "settings.group.services": "服务与存储",
  "settings.appearance": "外观与首页",
  "settings.appearanceSub": "深浅色、风格色、壁纸、玻璃与首页源",
  "settings.reader": "阅读设置",
  "settings.shelfHistory": "书架与历史",
  "settings.stats": "阅读统计",
  "settings.privacy": "屏蔽与隐私",
  "settings.sources": "漫画源",
  "settings.backup": "备份与存储",
  "settings.about": "关于",
  "settings.language": "界面语言",
  "settings.languageSub": "核心界面文案中英切换，源内容不受影响",
  "lock.title": "已锁定",
  "lock.enter": "输入密码解锁",
  "lock.unlock": "解锁",
  "lock.wrong": "密码不对，再试一次",
  "lock.wait": "尝试太多次，{s} 秒后再试",
  "lock.forgot": "忘记密码只能清除应用数据后重装，书架等本地数据会一并丢失。",
  "update.check": "检查应用更新",
  "update.checking": "正在检查…",
  "update.latest": "已是最新版本",
  "update.available": "有新版本 {v}",
  "update.newBuild": "有新构建 Build #{n}",
  "update.open": "APK 下载直链（复制到浏览器下载）",
  "update.failed": "检查失败：{e}",
  "shortcuts.title": "桌面快捷键",
} as const;

export type I18nKey = keyof typeof zh;

const en: Record<I18nKey, string> = {
  "nav.home": "Home",
  "nav.shelf": "Library",
  "nav.sources": "Sources",
  "nav.settings": "Settings",
  "nav.search": "Search",
  "common.back": "Back",
  "common.cancel": "Cancel",
  "common.confirm": "OK",
  "common.close": "Close",
  "app.exitAgain": "Press again to exit",
  "page.shelf": "My Library",
  "page.shelfShort": "Library",
  "page.search": "Search",
  "page.history": "History",
  "page.feed": "Updates",
  "page.latest": "Latest",
  "page.stats": "Reading Stats",
  "search.placeholderAll": "Search all sources",
  "search.placeholder": "Search titles, empty for popular",
  "settings.title": "Settings",
  "settings.sub": "Appearance, reading, library & storage",
  "settings.group.personal": "Personal",
  "settings.group.shelf": "Library & History",
  "settings.group.services": "Services & Storage",
  "settings.appearance": "Appearance & Home",
  "settings.appearanceSub": "Theme, accent, wallpaper, glass & home source",
  "settings.reader": "Reading",
  "settings.shelfHistory": "Library & History",
  "settings.stats": "Reading Stats",
  "settings.privacy": "Blocking & Privacy",
  "settings.sources": "Sources",
  "settings.backup": "Backup & Storage",
  "settings.about": "About",
  "settings.language": "Interface Language",
  "settings.languageSub": "Core UI in Chinese/English; source content unaffected",
  "lock.title": "Locked",
  "lock.enter": "Enter password to unlock",
  "lock.unlock": "Unlock",
  "lock.wrong": "Wrong password, try again",
  "lock.wait": "Too many attempts, retry in {s}s",
  "lock.forgot": "Forgotten passwords can only be reset by clearing app data (local library included).",
  "update.check": "Check for app updates",
  "update.checking": "Checking…",
  "update.latest": "You're on the latest version",
  "update.available": "New version {v} available",
  "update.newBuild": "New build #{n} available",
  "update.open": "APK direct link (copy to browser)",
  "update.failed": "Check failed: {e}",
  "shortcuts.title": "Keyboard Shortcuts",
};

const dicts: Record<Locale, Record<I18nKey, string>> = { zh, en };

export function t(key: I18nKey, vars?: Record<string, string | number>): string {
  const locale: Locale = settings.language === "en" ? "en" : "zh";
  let s = dicts[locale][key] ?? zh[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  }
  return s;
}
