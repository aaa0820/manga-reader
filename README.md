# 漫读

**v1.0.0 正式版** · 开源跨平台漫画阅读器，安卓和电脑（Windows / macOS / Linux）都能用。

> **定位**：软件本身不带任何漫画内容，也不内置漫画源。漫画源是 JS 插件，
> 也不内置源库地址：首次打开插件仓库为空，用户粘贴自己的源配置库
> index.json 地址添加后安装源（兼容 Venera 的 JS 源格式）；已添加的地址会保存。
> 本地漫画（CBZ/ZIP/7Z/EPUB/PDF/图片）可直接导入书架，与在线书混排阅读。

## 下载（最新版，固定直链免登录）

- 安卓（arm64）：https://github.com/aaa0820/manga-reader/releases/download/latest/manga-reader-arm64.apk
- Windows：https://github.com/aaa0820/manga-reader/releases/download/latest/manga-reader-windows-setup.exe

每次推送 main 成功构建后自动更新到 Release「latest」，链接永远指向最新版。
安卓覆盖安装即可（别卸载，书架/源数据保留）。

## 技术栈

- **Tauri 2**：一套代码出安卓 + 桌面，体积小
- **Rust 核心**（`src-tauri/`）：网络代抓（带自定义请求头，解决图片防盗链）、图片磁盘缓存；后续承接 SQLite、下载队列、源插件沙箱
- **Vue 3 + TypeScript**（`src/`）：书架 / 发现 / 详情 / 阅读器界面，响应式布局适配手机与桌面

## 如何运行

前置：Node.js 20+；跑 Tauri 还需要 Rust 工具链和对应平台依赖
（见 [Tauri 官方前置要求](https://tauri.app/start/prerequisites/)，安卓需要 Android Studio / SDK / NDK）。

```bash
npm install

# 只跑前端（浏览器预览，网络请求降级为普通 fetch，防盗链图片可能裂图）
npm run dev          # http://localhost:1420

# 构建前端
npm run build

# 跑桌面版（需要 Rust 工具链）
npm run tauri dev

# 打包桌面版
npm run tauri build

# 安卓（首次需初始化，生成 src-tauri/gen/android）
npm run tauri android init
npm run tauri android dev
npm run tauri android build
```

## 漫画源插件接口

每个源实现 `src/types.ts` 里的 `MangaSource` 接口，四个方法：

| 方法 | 说明 |
|---|---|
| `search(keyword, page?)` | 搜索；关键词为空时返回发现/热门列表 |
| `detail(mangaId)` | 漫画详情（简介、作者、标签，不含章节） |
| `chapters(mangaId)` | 章节列表，按阅读顺序升序 |
| `pages(chapterId)` | 某一话的全部页面图片，可附带防盗链请求头 |

源在运行时从外部 JS 文件/URL 加载（兼容层 `src/sources/venera.ts`，
注册表 `src/sources/index.ts`），尽量兼容 Venera 的 JS 源格式；
没有源时首页/搜索会引导去插件仓库，先添加自己的源库地址再安装源。

书架与阅读进度目前用 `localStorage` 持久化（`src/store.ts`，已留存储抽象层），
下一里程碑迁移到 Rust 侧 SQLite。

## 路线图

- [x] 里程碑 1：项目骨架、四页界面、源插件接口、Rust 代抓与图片缓存骨架
  （早期演示源已移除，软件不带任何源，源由用户自行添加）
- [x] 阅读历史页、书架分类/排序/多布局、备份导出/导入
- [x] 离线下载：单话/详情多选批量入队、并发 1-3 话、暂停/取消/重试、队列持久化重启续跑；检查更新可自动下载新话。图片缓存大小统计与清理（容量上限/自动淘汰未做）
- [x] 本地漫画导入：CBZ/ZIP/7Z/CB7（子文件夹分章、ComicInfo 元数据）、图片型 EPUB（spine 页序、OPF 元数据）、多选图片/图片文件夹、PDF 渲染导入，与在线书混排书架（带 DRM/密码/纯文字 EPUB 不支持）
- [x] 本地书合集/系列收纳：同系列本地书在书架合并成一张合集卡、点开展开各卷（按 ComicInfo/EPUB 系列名或书名卷号自动归组、按卷号排序，可改名/上下移/移出/解散，设置页可手动归组）
- [x] Feed 更新流：检查更新发现的新话按发现时间排列、未读标记、点开直达新话（快捷面板「更新」入口带未读徽标）
- [x] 追更自动检查 + 系统通知：打开 App/切回前台自动检查书架新话（6 小时节流，设置开关），发现新话发系统通知（未授权退应用内提示）；App 被杀期间不后台查，下次打开补查
- [x] 阅读统计：前台阅读时长/看过页数/读完话数、连续天数、近 7 天柱状、按时长排行（设置入口，随备份同步；从功能上线后开始累计）
- [x] WebDAV 同步：整份备份（书架/历史/设置/源）同步到自有 WebDAV 服务器，手动同步 + 打开自动拉取，冲突以时间新者为准并提示；同步密码只存本机、不进备份
- [x] 运行时加载外部 JS 源；Venera 源格式兼容层（explore/分类/排行榜/源设置）
- [x] GitHub Actions 云端构建（安卓 arm64 release 小包 + Windows）并滚动发布固定直链 Release；安卓正式签名走仓库 Secrets 注入的固定密钥（密钥不进仓库）
- [x] 源管理页（添加/删除/更新源、源设置、置顶）、插件仓库页；搜索聚合多源未做
- [x] 阅读器增强：双页模式、图片预加载、滤镜/方向/点按区域等设置、目录弹层
- [x] 跨话瀑布流（条漫预加载下一话无缝接续）与每本独立阅读设置（模式/方向/背景/滤镜按书记，可清除）
- [x] 分享当前页、阅读预设（日漫/条漫/双页一键套用）、夜间遮罩调光
- [x] 保存搜索（收藏关键词+范围一键重搜）、多源最新混排（各源最新分区聚合交错排，快捷面板「最新」入口）
- [x] 下载导出 CBZ：已下载整话打包（含 ComicInfo.xml）到下载目录，可再导入本地漫画
- [x] 画质增强（原图高质量插值+保边降噪+反锐化，轻度/强力两档；非 AI 模型超分）与智能暗色（逐页检测底色，白底页自动反色、黑底/彩页不动）
- [x] AI 翻译：自备 OpenAI 兼容视觉模型接口（地址/Key/模型，Key 只存本机不进备份），阅读器整页/框选翻译、译文按气泡位置覆盖、按页缓存随备份同步
- [x] 应用内更新检查（GitHub Release/Actions 构建比新旧、自动查只提示）、启动密码/隐私锁（哈希只存本机、切后台自动锁）、液态玻璃参数（模糊/透明度/饱和/高光/圆角）、桌面快捷键全套（? 查看）、中英双语核心文案
- [ ] 书架/进度迁移 SQLite（当前 localStorage）

## 开源协议

**MIT**（见 `LICENSE`）。
