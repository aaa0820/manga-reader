<div align="center">

<img src="app-icon.png" width="112" alt="漫读图标" />

# 漫读

### 轻量、好看、能自己扩展的开源安卓漫画 + 小说阅读器

漫画（Venera JS 源）· 小说（Legado / 阅读书源）· 本地导入 · 追更下载 · AI 翻译<br/>
Free and open-source manga & novel reader for Android — Venera JS sources + Legado book sources, built with Tauri 2 + Rust.<br/>
Tauri 2 + Rust + Vue 3 构建，APK 约 11 MB

[![最新版下载](https://img.shields.io/badge/下载最新版-APK-2f7cf6?style=for-the-badge&logo=android&logoColor=white)](https://github.com/aaa0820/manga-reader/releases/download/latest/manga-reader-arm64.apk)
[![GitHub Release](https://img.shields.io/github/v/release/aaa0820/manga-reader?label=Release&style=for-the-badge)](https://github.com/aaa0820/manga-reader/releases/tag/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-green?style=for-the-badge)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Android%20arm64-3ddc84?style=for-the-badge&logo=android&logoColor=white)](#下载)
[![GitHub stars](https://img.shields.io/github/stars/aaa0820/manga-reader?style=for-the-badge&logo=github)](https://github.com/aaa0820/manga-reader/stargazers)
[![GitHub downloads](https://img.shields.io/github/downloads/aaa0820/manga-reader/total?style=for-the-badge&logo=github&label=Downloads)](https://github.com/aaa0820/manga-reader/releases)

**[⬇️ 点此下载最新版 APK](https://github.com/aaa0820/manga-reader/releases/download/latest/manga-reader-arm64.apk)**　·　[查看 Release](https://github.com/aaa0820/manga-reader/releases/tag/latest)　·　[功能清单](FEATURES.md)

</div>

---

> **漫读本身不提供、不内置任何漫画或小说内容，也不内置漫画源、书源或源库地址。**
> 它只是一个阅读器：在线漫画通过你自己添加的 JS 源插件获取，在线小说通过你自己导入的 Legado / 阅读书源获取，本地文件由你从设备导入。
> 请只添加你有权使用的来源，并遵守当地法律法规与原站规则。

## 为什么用漫读？

- **小而快**：Tauri 2 + Rust 核心，安卓 arm64 安装包约 11 MB；页面状态缓存让返回详情、首页不用重新加载。
- **好看顺手**：浅色大圆角、毛玻璃、风格色与封面动态取色；首页全幅轮播、书架最近阅读大封面、阅读器上下栏随封面变色。
- **漫画 + 小说双体系**：首页一键切换漫画 / 小说，两套书架、源、详情、阅读器、设置完全独立，互不干扰。
- **源由你掌控**：漫画兼容 Venera JS 源格式，小说兼容 Legado / 阅读书源格式（规则、jsLib、java.* 等）；源的安装/更新/卸载、设置、置顶、启停、筛选一应俱全，软件不预置任何源。
- **本地与在线混排**：CBZ/ZIP/7Z/CB7、图片型 EPUB、PDF、图片文件夹直接进书架，和在线收藏放在一起，断点续读。
- **追更不操心**：检查更新、新话更新流、系统通知、批量下载队列、自动下载新话，下载还能导出 CBZ。
- **阅读器够强**：漫画条漫瀑布流跨话无缝接续、左右翻页/右到左、双页、裁边、滤镜、画质增强、智能暗色；小说文字阅读器跟手翻页、排版与界面设置独立可调。
- **AI 翻译**：自备 OpenAI 兼容视觉模型接口，整页或框选翻译，译文按气泡位置覆盖显示。
- **数据在自己手里**：备份导入导出、WebDAV 同步到自己的服务器、隐私锁、关键词屏蔽与安全模式。

## 截图

<p align="center">
  <img src="docs/screenshots/home.jpg" width="19%" alt="首页" />
  <img src="docs/screenshots/detail.jpg" width="19%" alt="漫画详情" />
  <img src="docs/screenshots/bookshelf.jpg" width="19%" alt="书架" />
  <img src="docs/screenshots/quick-panel.jpg" width="19%" alt="快捷入口" />
  <img src="docs/screenshots/history.jpg" width="19%" alt="阅读历史" />
</p>

<p align="center">首页 · 漫画详情 · 书架 · 快捷入口 · 阅读历史</p>

## 下载

| 平台 | 下载 | 说明 |
|---|---|---|
| Android（arm64） | **[manga-reader-arm64.apk](https://github.com/aaa0820/manga-reader/releases/download/latest/manga-reader-arm64.apk)** | 固定直链，免登录、不用解压，永远指向最新版 |

- 每次推送 `main` 并构建成功后，Release「latest」自动滚动更新；版本号随构建自动递增（`1.0.<Build 号>`）。
- **升级请直接覆盖安装，不要卸载**，书架、源和设置会保留。
- 应用内可检查更新：设置 → 关于。
- 目前只提供安卓 arm64 版（绝大多数近几年手机均为 arm64）。

## 快速开始

1. 下载并安装上面的 APK。
2. 看漫画：打开 **源管理 → 插件仓库**，粘贴你自己的源配置库 `index.json` 地址（首次为空，软件不预填任何地址），挑选并安装源，回到首页即可浏览、搜索、收藏。
3. 看小说：首页切换到「小说」，在书源管理里导入你自己的 Legado / 阅读书源（JSON 文件或地址），即可搜索、加入书架、阅读。
4. 想看本地漫画：书架右上角 **＋** 导入 CBZ/ZIP/7Z/EPUB/PDF/图片。
5. 建议在设置里导出一份备份；换机或重装时导入即可恢复书架、源与设置。

## 功能亮点

### 📚 书架与追更

- 分类（新建/重命名/删除、隐藏分类）、排序、网格列数、进度徽标；网格 / 3D 立体 / 双排流动 / 列表多布局
- 最近阅读大封面 + 封面动态取色，一键继续阅读；阅读历史横滑大封面
- 检查更新（+N 话 / 无更新 / 失败重试）、新话更新流与未读徽标、打开自动检查 + 系统通知
- 单话与批量下载队列：并发 1–3 话、暂停/取消/重试、重启续跑；自动下载新话；已下载章节导出 CBZ（含 ComicInfo）

### 🔍 发现与搜索

- 当前源的发现分区 / 分类 / 排行榜、全幅大图轮播、封面网格、加载更多
- 单源搜索 + **聚合搜索**（全部启用源同时搜、按源分组、失败单独重试）、保存搜索一键重搜
- 多源最新混排：各源最新分区交错展示并标注来源
- **智能换源**：某个源打不开时，一键去其他源找同名书，章节按话数/话名对位，书架分类与进度一起迁移

### 📖 阅读器

- 上下滚动（条漫）与左右翻页、右到左、点按区域、双击缩放、滑动跟手
- 单页 / 双页 / 自动双页、拆分双页、旋转横图、裁边、翻页动画
- **跨话瀑布流**：条漫滚到话尾自动预加载下一话，无缝接续
- 目录弹层、上下栏与设置弹层统一封面动态取色；页码/进度条、全屏沉浸、自动滚动、读完自动下一话
- 滤镜：亮度、对比度、灰度、护眼、反色、夜间遮罩；**画质增强**（插值+降噪+锐化，非 AI 模型超分）与**智能暗色**（白底页自动反色、彩漫不动）
- 每本独立阅读设置、长按保存、分享当前页

### 🗂️ 本地漫画

- 导入 **CBZ / ZIP / 7Z / CB7**（子文件夹分章）、**图片型 EPUB**（按 spine 页序）、**PDF**（渲染成图）、图片多选/文件夹
- 自动识别 ComicInfo.xml / EPUB 元数据：书名、作者、简介、标签、系列与卷号
- **本地系列合集**：同系列多卷自动归组为一张合集卡，可展开、改名、排序、移出、解散
- 本地书与在线书混排书架，详情、阅读器、历史、取色全部复用

### 📕 在线小说（Legado / 阅读书源）

- 兼容 Legado / 阅读 App 的书源格式：搜索、详情、目录、正文全链路，含 jsLib 远程库、`$`、java.* 等兼容层
- 漫画 ↔ 小说双体系切换：书架、源分组、详情页、目录、阅读器、排版与设置与漫画完全独立
- 小说详情：全幅封面 + 渐隐、简介与标签、章节目录；章节多时自动分组
- 文字阅读器：跟手翻页、字体/字号/行距/边距等排版可调，「界面」与「设置」分开，贴近阅读 App 的使用习惯
- 书源由用户自行导入，软件不内置书源、不预填书源地址

### 🤖 AI 翻译

- 自备 OpenAI 兼容视觉模型接口（地址 / Key / 模型 / 目标语言），Key 只存本机、不进备份
- 整页 OCR + 翻译，译文按气泡坐标覆盖嵌字；点译文块看原文；框选补译
- 译文按页缓存（最多 400 页），随备份/WebDAV 同步（不含 Key）

### 🔒 隐私与数据

- 关键词屏蔽（标题/作者/标签命中自动隐藏）、NSFW 安全模式（模糊封面 / 直接隐藏）
- 启动密码/隐私锁：加盐哈希只存本机、自动锁定、连错递增等待（忘记密码只能清数据，请慎开）
- 备份导出/导入 JSON：书架、历史、设置、源与源设置、分类、下载记录、统计、译文缓存等
- **WebDAV 同步**到自己的服务器：手动同步 + 打开自动拉取，冲突以时间新者为准；密码只存本机
- 阅读统计：今日/近 7 天/累计时长、页数、读完话数、连续天数与排行

### 🎨 外观

- 深浅色主题、7 套风格色、液态玻璃参数（模糊/透明度/饱和度/高光/圆角）
- 中英界面切换（核心文案）、桌面快捷键

## 源插件说明（漫画源 + 小说书源）

漫读的在线能力全部来自用户自己添加的源：漫画是 **JS 源插件**（兼容层尽量兼容 **Venera** 的 JS 源格式），小说是 **Legado / 阅读书源**（JSON 规则）：

- **不内置源、不内置源库**：首次打开插件仓库/书源管理为空，由你粘贴自己的源配置库 `index.json` 地址或导入书源 JSON 添加；已添加的地址会被保存，可添加多个源库。
- 插件仓库支持源的安装、更新、卸载；源管理支持源设置编辑（选项/输入/开关）、置顶、启停、筛选与成人源标记。
- 运行时为源提供网络请求（含自定义请求头与 Cookie，解决封面/图片防盗链）、HTML 解析、MD5/SHA/HMAC、本地存储、图片改写（modifyImage/descrambleNum 条带解扰）等 Host API。
- 已知限制：AES/RSA 解密类、源内 UI 弹窗类接口暂不支持；源的账号登录/收藏/评论未适配；源隔离非强隔离——**只添加你信任的源**。
- 某个源加载失败，多半是源站限流、地区封锁或源已失效；可换网络/地区、改源设置里的备用域名，或用智能换源换个源看。

想写自己的源？源实现 `src/types.ts` 里的 `MangaSource` 接口（`search` / `detail` / `chapters` / `pages`），
运行时加载逻辑在 `src/sources/venera.ts` 与 `src/sources/index.ts`，欢迎参考现有兼容层提交 PR。

## 技术栈

| 部分 | 技术 |
|---|---|
| 安卓壳 | [Tauri 2](https://tauri.app/) |
| 核心 | Rust（`src-tauri/`）：网络代抓、图片磁盘缓存、本地导入解压、CBZ 导出 |
| 界面 | Vue 3 + TypeScript（`src/`） |
| 构建 | GitHub Actions 云端构建安卓 arm64 release 包，滚动发布固定直链 Release |

## 本地开发

前置：Node.js 20+；跑 Tauri 还需要 Rust 工具链与对应平台依赖
（见 [Tauri 官方前置要求](https://tauri.app/start/prerequisites/)，安卓需要 Android Studio / SDK / NDK）。

```bash
npm install

# 只跑前端（浏览器预览，网络请求降级为普通 fetch，防盗链图片可能裂图）
npm run dev          # http://localhost:1420

# 构建前端
npm run build

# 安卓（首次需初始化，生成 src-tauri/gen/android）
npm run tauri android init
npm run tauri android dev
npm run tauri android build
```

> 书架、进度、源与设置目前存于 `localStorage`（已留存储抽象层），迁移 SQLite 在路线图上。

## 路线图

- [x] 源插件运行时（Venera JS 源兼容）、插件仓库与源管理
- [x] 书架分类/多布局、历史、检查更新、更新流与系统通知
- [x] 批量下载队列、自动下载新话、导出 CBZ
- [x] 本地漫画导入（CBZ/ZIP/7Z/EPUB/PDF/图片）与系列合集
- [x] 聚合搜索、保存搜索、多源最新混排、智能换源
- [x] 阅读器：跨话瀑布流、双页、裁边、滤镜、画质增强、智能暗色、每本独立设置
- [x] 在线小说：Legado / 阅读书源兼容、漫画↔小说双体系、文字阅读器跟手翻页
- [x] AI 翻译（自备 OpenAI 兼容接口）
- [x] 备份/WebDAV 同步、隐私锁、屏蔽与安全模式、阅读统计
- [x] GitHub Actions 云端打包 + 固定直链 Release + 应用内更新检查
- [ ] 书架/进度迁移 SQLite
- [ ] 图片缓存容量上限与自动淘汰

完整功能与已知限制见 [FEATURES.md](FEATURES.md)。

## 参与贡献

欢迎 Issue 与 PR：报 bug 请附截图、源名与复现步骤；新功能建议请先开 Issue 讨论。
觉得好用，点个 ⭐ Star 就是最大的支持，也能让更多人看到这个项目。

## 免责声明

漫读仅为通用阅读工具，不提供、不存储、不分发任何漫画或小说内容，也不内置任何漫画源或书源。
用户通过第三方源插件或本地导入获取的内容，其合法性与版权责任由用户自行承担；
请支持正版，尊重作者与译者的劳动成果。

## 关键词

开源安卓漫画阅读器 · 小说阅读器 · manga reader · novel / ebook reader · Venera JS 源 · Legado 书源 / 阅读书源 · Tauri 2 · Rust · Vue 3 · 本地 CBZ/EPUB/PDF · 追更下载 · AI 翻译

## 开源协议

[MIT](LICENSE) © 漫读贡献者
