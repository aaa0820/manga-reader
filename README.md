# 漫读（暂定名）

开源跨平台漫画阅读器，安卓和电脑（Windows / macOS / Linux）都能用。

> **定位**：软件本身不带任何漫画内容，也不内置漫画源。漫画源是 JS 插件，
> 由用户在插件仓库/源管理里自行添加（兼容 Venera 的 JS 源格式）。
> 项目名与图标均为占位，正式名称待定。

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
没有源时首页/搜索会引导去插件仓库安装。

书架与阅读进度目前用 `localStorage` 持久化（`src/store.ts`，已留存储抽象层），
下一里程碑迁移到 Rust 侧 SQLite。

## 路线图

- [x] 里程碑 1：项目骨架、四页界面、源插件接口、Rust 代抓与图片缓存骨架
  （早期演示源已移除，软件不带任何源，源由用户自行添加）
- [x] 阅读历史页、书架分类/排序/多布局、备份导出/导入
- [x] 单话离线下载、图片缓存大小统计与清理（容量上限/自动淘汰未做）
- [x] 运行时加载外部 JS 源；Venera 源格式兼容层（explore/分类/排行榜/源设置）
- [x] GitHub Actions 云端构建（安卓 APK + Windows）；正式签名未做
- [x] 源管理页（添加/删除/更新源、源设置、置顶）、插件仓库页；搜索聚合多源未做
- [x] 阅读器增强：双页模式、图片预加载、滤镜/方向/点按区域等设置、目录弹层
- [ ] 书架/进度迁移 SQLite（当前 localStorage）

## 开源协议

暂定 **MIT**（见 `LICENSE`），正式发布前待项目所有者确认。
