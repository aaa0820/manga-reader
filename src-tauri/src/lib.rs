//! Rust 核心层（里程碑 1 骨架）。
//!
//! 职责：
//! - `http_get`：代前端发 GET 请求，可带自定义请求头
//!   （漫画图片防盗链通常要求 Referer / User-Agent，WebView 里设不了）。
//! - `cache_image`：把图片下载到应用缓存目录，前端用 asset 协议显示，
//!   避免重复下载，也为后续「整话下载离线」打底。
//!
//! 后续里程碑：SQLite 存书架/进度、下载队列、源插件沙箱。

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;
use std::sync::OnceLock;

/// 缓存临时文件唯一后缀计数，避免并发写同一图片时临时文件互相覆盖。
static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);
use std::time::Duration;

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

/// 默认 UA 用桌面 Chrome 样式：不少漫画站（如包子漫画）会按 UA 拦截
/// 非浏览器客户端并返回 403；也不能用移动 UA——绅士漫画等站会按移动 UA
/// 返回移动版页面，源的选择器是按桌面版写的，匹配不到就整页为空。
/// 源自己设了 UA 时以源的为准（apply_headers 覆盖）。
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        let mut default_headers = reqwest::header::HeaderMap::new();
        default_headers.insert(
            reqwest::header::ACCEPT_LANGUAGE,
            reqwest::header::HeaderValue::from_static("zh-CN,zh;q=0.9,en;q=0.8"),
        );
        reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .default_headers(default_headers)
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            .build()
            .expect("failed to build HTTP client")
    })
}

/// 宽容解析前端传来的 headers：对象 / JSON 字符串 / null 都接受，
/// 值是数字/布尔/数组/嵌套对象时转成字符串，避免源插件传了非字符串值
/// 就在反序列化阶段报 "invalid type: map, expected a string"。
fn parse_headers(value: &serde_json::Value) -> HashMap<String, String> {
    fn value_to_string(v: &serde_json::Value) -> Option<String> {
        match v {
            serde_json::Value::Null => None,
            serde_json::Value::String(s) => {
                let s = s.trim().to_string();
                if s.is_empty() { None } else { Some(s) }
            }
            serde_json::Value::Bool(b) => Some(b.to_string()),
            serde_json::Value::Number(n) => Some(n.to_string()),
            serde_json::Value::Array(items) => {
                let parts: Vec<String> = items.iter().filter_map(value_to_string).collect();
                if parts.is_empty() { None } else { Some(parts.join(", ")) }
            }
            serde_json::Value::Object(_) => Some(v.to_string()),
        }
    }
    let obj = match value {
        serde_json::Value::Object(map) => Some(map.clone()),
        serde_json::Value::String(s) => serde_json::from_str::<serde_json::Value>(s)
            .ok()
            .and_then(|v| match v {
                serde_json::Value::Object(map) => Some(map),
                _ => None,
            }),
        _ => None,
    };
    let mut out = HashMap::new();
    if let Some(map) = obj {
        for (name, v) in map {
            if name.trim().is_empty() {
                continue;
            }
            if let Some(s) = value_to_string(&v) {
                out.insert(name, s);
            }
        }
    }
    out
}

fn apply_headers(
    mut req: reqwest::RequestBuilder,
    headers: &HashMap<String, String>,
) -> Result<reqwest::RequestBuilder, String> {
    for (name, value) in headers {
        let header_name = reqwest::header::HeaderName::from_bytes(name.as_bytes())
            .map_err(|e| format!("非法请求头名 {name}: {e}"))?;
        let header_value = reqwest::header::HeaderValue::from_str(value)
            .map_err(|e| format!("非法请求头值 {name}: {e}"))?;
        req = req.header(header_name, header_value);
    }
    Ok(req)
}

/// 网络层错误转可读中文。reqwest 原始报错只有英文
/// "error sending request for url (...)"，用户看不出是域名失效、
/// 站点掐连接还是 VPN 出口被拦。按错误类别给可能原因和下一步。
fn network_error(url: &str, e: &reqwest::Error) -> String {
    let host = url
        .split("://")
        .nth(1)
        .unwrap_or(url)
        .split(['/', '?', '#'])
        .next()
        .unwrap_or(url);
    let kind = if e.is_timeout() {
        "请求超时"
    } else if e.is_connect() {
        "无法建立连接（DNS 解析失败、连接被重置或站点无响应）"
    } else {
        "网络请求失败"
    };
    format!(
        "连接 {host} 失败：{kind}。站点可能不稳定或域名已失效，也可能被 VPN 出口拦截：\
         可关 VPN/换节点后重试；源管理里该源设置若有「API地址」，也可换备用域名。（{e}）"
    )
}

/// 发送请求，网络层失败时自动重试。
///
/// 拷贝漫画 api.copy2000.online 实测（2026-12-19）：域名能解析、
/// 接口本身正常（偶尔返回 200 完整首页 JSON），但服务端随机掐连接
/// 返回空响应，单次成功率只有约 1/10～3/8（HTTP/1.1 明显好于
/// HTTP/2，本客户端未启用 http2 正合适）。这类失败来得快（<1 秒），
/// GET 是幂等的，重试几次成功率就能拉到九成。POST 等非幂等请求
/// 不重试，避免重复提交（登录/评论）。
async fn send_with_retry(
    req: reqwest::RequestBuilder,
    url: &str,
    retryable: bool,
) -> Result<reqwest::Response, String> {
    const MAX_ATTEMPTS: u32 = 5;
    let mut req = req;
    let mut attempt = 1;
    loop {
        // 先克隆一份留作下次重试（body 为文本时可克隆）
        let next = if retryable && attempt < MAX_ATTEMPTS {
            req.try_clone()
        } else {
            None
        };
        match req.send().await {
            Ok(resp) => return Ok(resp),
            Err(e) => {
                // 只重试网络层错误；拿到状态码的响应不在这里（Ok 分支）
                let transient = e.is_connect() || e.is_timeout() || e.is_request();
                match (transient, next) {
                    (true, Some(cloned)) => {
                        tokio::time::sleep(Duration::from_millis(500 * u64::from(attempt))).await;
                        req = cloned;
                        attempt += 1;
                    }
                    _ => return Err(network_error(url, &e)),
                }
            }
        }
    }
}

#[derive(Serialize)]
pub struct HttpResponse {
    status: u16,
    body: String,
    headers: HashMap<String, String>,
}

/// GET 请求，返回状态码与文本 body（JSON 接口用）。
#[tauri::command]
async fn http_get(
    url: String,
    headers: serde_json::Value,
) -> Result<HttpResponse, String> {
    let headers = parse_headers(&headers);
    let req = apply_headers(client().get(&url), &headers)?;
    let resp = send_with_retry(req, &url, true).await?;
    let status = resp.status().as_u16();
    // 响应头一并返回：前端靠 content-type 判断是不是拦截页 HTML
    let resp_headers: HashMap<String, String> = resp
        .headers()
        .iter()
        .filter_map(|(k, v)| v.to_str().ok().map(|v| (k.to_string(), v.to_string())))
        .collect();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| network_error(&url, &e))?;
    Ok(HttpResponse {
        status,
        body: String::from_utf8_lossy(&bytes).into_owned(),
        headers: resp_headers,
    })
}

/// 通用请求（源插件 Network.post/put/patch/delete 用），body 为文本。
#[tauri::command]
async fn http_request(
    method: String,
    url: String,
    headers: serde_json::Value,
    body: Option<String>,
) -> Result<HttpResponse, String> {
    let headers = parse_headers(&headers);
    let m = reqwest::Method::from_bytes(method.to_ascii_uppercase().as_bytes())
        .map_err(|e| format!("非法请求方法 {method}: {e}"))?;
    let mut req = apply_headers(client().request(m.clone(), &url), &headers)?;
    if let Some(b) = body {
        req = req.body(b);
    }
    // 只有 GET/HEAD 幂等可自动重试，POST 等避免重复提交
    let retryable = matches!(m, reqwest::Method::GET | reqwest::Method::HEAD);
    let resp = send_with_retry(req, &url, retryable).await?;
    let status = resp.status().as_u16();
    let resp_headers: HashMap<String, String> = resp
        .headers()
        .iter()
        .filter_map(|(k, v)| v.to_str().ok().map(|v| (k.to_string(), v.to_string())))
        .collect();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| network_error(&url, &e))?;
    Ok(HttpResponse {
        status,
        body: String::from_utf8_lossy(&bytes).into_owned(),
        headers: resp_headers,
    })
}

/// 从 URL 路径里猜图片扩展名，只保留白名单，避免奇怪后缀落盘。
fn image_extension(url: &str) -> &'static str {
    let path = url.split(['?', '#']).next().unwrap_or(url);
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" => "jpg",
        "png" => "png",
        "webp" => "webp",
        "gif" => "gif",
        "avif" => "avif",
        _ => "img",
    }
}

fn cache_file_path(app: &AppHandle, url: &str) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("拿不到缓存目录: {e}"))?
        .join("images");
    let mut hasher = Sha256::new();
    hasher.update(url.as_bytes());
    let name = format!("{:x}.{}", hasher.finalize(), image_extension(url));
    Ok(dir.join(name))
}

/// 按文件头魔数判断是不是真图片。有些站点（如 MangaDex 对浏览器 UA）
/// 会 302 跳到挑战页并返回 200 HTML，不校验就会把 HTML 当图片缓存，
/// 之后永远命中坏文件、封面全裂。
fn looks_like_image(b: &[u8]) -> bool {
    const SIGS: &[&[u8]] = &[
        &[0xFF, 0xD8, 0xFF],             // JPEG
        &[0x89, b'P', b'N', b'G'],       // PNG
        b"GIF8",                         // GIF
        b"BM",                           // BMP
    ];
    if SIGS.iter().any(|sig| b.starts_with(sig)) {
        return true;
    }
    // WebP: RIFF....WEBP；AVIF: ....ftypavif/avis
    (b.len() >= 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP")
        || (b.len() >= 12 && &b[4..8] == b"ftyp" && (&b[8..12] == b"avif" || &b[8..12] == b"avis"))
}

/// 把图片缓存到本地，返回本地文件绝对路径（前端 convertFileSrc 显示）。
/// max_width 给定时返回降采样变体（阅读页用）：原图仍完整落盘
/// （离线下载/长按保存/取色都走原图），变体单独缓存为 .w{宽}.jpg。
/// 源站原图常 2000~3000px 宽，WebView 里三页轨道同时挂大图，
/// 解码位图和 GPU 纹理都按原尺寸算，左右划动跟手掉帧；
/// 降到约屏宽×2 后纹理内存降到 1/4 以下，拖动只剩合成。
/// 变体生成任何一步失败都回退原图路径，不挡阅读。
#[tauri::command]
async fn cache_image(
    app: AppHandle,
    url: String,
    headers: serde_json::Value,
    max_width: Option<u32>,
) -> Result<String, String> {
    let original = cache_original_image(&app, &url, headers).await?;
    let Some(max_w) = max_width.map(|w| w.clamp(320, 2048)) else {
        return Ok(original);
    };
    match make_width_variant(&app, &url, &original, max_w).await {
        Ok(path) => Ok(path),
        Err(_) => Ok(original),
    }
}

/// 降采样变体文件路径：与原图同目录，hash 相同、后缀带目标宽度。
fn variant_file_path(app: &AppHandle, url: &str, max_w: u32) -> Result<PathBuf, String> {
    let dir = image_cache_dir(app)?;
    let mut hasher = Sha256::new();
    hasher.update(url.as_bytes());
    Ok(dir.join(format!("{:x}.w{max_w}.jpg", hasher.finalize())))
}

/// 生成（或命中）降采样变体。解码/缩放/编码是 CPU 活，挪 blocking 线程，
/// 不占 async 运行时；原图宽度已不超目标时直接返回原图，不重复存一份。
async fn make_width_variant(
    app: &AppHandle,
    url: &str,
    original: &str,
    max_w: u32,
) -> Result<String, String> {
    let variant = variant_file_path(app, url, max_w)?;
    if variant.exists() {
        return Ok(variant.to_string_lossy().into_owned());
    }
    let original = original.to_string();
    tokio::task::spawn_blocking(move || {
        let bytes = std::fs::read(&original).map_err(|e| format!("读原图失败: {e}"))?;
        // GIF/AVIF 等 image crate 未开解码的格式在这里报错，上层回退原图
        let img = image::load_from_memory(&bytes).map_err(|e| format!("解码失败: {e}"))?;
        let (w, h) = (img.width(), img.height());
        if w <= max_w {
            return Ok(original);
        }
        let new_h = ((h as u64 * max_w as u64) / w as u64).max(1) as u32;
        // Triangle 质量/速度均衡；thumbnail 是盒式采样，线稿易出锯齿
        let resized = img.resize_exact(max_w, new_h, image::imageops::FilterType::Triangle);
        // JPEG 无 alpha：透明图先按白底合成，避免透明区变黑
        let rgb = if resized.color().has_alpha() {
            let rgba = resized.to_rgba8();
            let mut out = image::RgbImage::new(rgba.width(), rgba.height());
            for (dst, src) in out.pixels_mut().zip(rgba.pixels()) {
                let a = src[3] as u32;
                for c in 0..3 {
                    dst[c] = ((src[c] as u32 * a + 255 * (255 - a)) / 255) as u8;
                }
            }
            out
        } else {
            resized.to_rgb8()
        };
        let mut buf = std::io::Cursor::new(Vec::new());
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 88)
            .encode_image(&rgb)
            .map_err(|e| format!("编码失败: {e}"))?;
        if let Some(parent) = variant.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建缓存目录失败: {e}"))?;
        }
        // 临时文件带目标宽度后缀，与原图 .part 不撞名；改名落盘防半截命中
        let tmp = variant.with_extension(format!("part-{}-{}", std::process::id(), TMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
        std::fs::write(&tmp, buf.into_inner()).map_err(|e| format!("写变体失败: {e}"))?;
        std::fs::rename(&tmp, &variant).map_err(|e| format!("变体落盘失败: {e}"))?;
        Ok(variant.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| format!("生成降采样变体失败: {e}"))?
}

/// 原图缓存：已缓存且是真图片则直接返回；
/// 缓存是坏文件（挑战页 HTML 等）则删掉重抓。
async fn cache_original_image(
    app: &AppHandle,
    url: &str,
    headers: serde_json::Value,
) -> Result<String, String> {
    let headers = parse_headers(&headers);
    let path = cache_file_path(app, url)?;
    if path.exists() {
        // 只读文件头 16 字节验魔数；旧实现整文件读入内存，
        // 每张封面/页命中缓存都要读一遍完整图片，是明显的卡顿源。
        let head_ok = (|| {
            use std::io::Read;
            let mut f = std::fs::File::open(&path).ok()?;
            let mut head = [0u8; 16];
            let n = f.read(&mut head).ok()?;
            Some(looks_like_image(&head[..n]))
        })()
        .unwrap_or(false);
        if head_ok {
            return Ok(path.to_string_lossy().into_owned());
        }
        let _ = std::fs::remove_file(&path);
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建缓存目录失败: {e}"))?;
    }

    let req = apply_headers(client().get(url), &headers)?;
    let resp = send_with_retry(req, url, true).await?;
    if !resp.status().is_success() {
        return Err(format!("下载图片失败 {url}: HTTP {}", resp.status()));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| network_error(&url, &e))?;
    if !looks_like_image(&bytes) {
        return Err(format!(
            "下载图片失败 {url}: 返回的不是图片（可能是站点拦截页）"
        ));
    }

    // 先写临时文件再改名，避免中断留下半截文件被当成缓存命中
    let tmp = path.with_extension(format!("part-{}-{}", std::process::id(), TMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    std::fs::write(&tmp, &bytes).map_err(|e| format!("写缓存失败: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("缓存落盘失败: {e}"))?;

    Ok(path.to_string_lossy().into_owned())
}

/// 图片缓存目录（与 cache_file_path 同一位置）。
fn image_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("拿不到缓存目录: {e}"))?
        .join("images"))
}

#[derive(Serialize)]
pub struct CacheStats {
    bytes: u64,
    files: u64,
}

/// 图片缓存占用（设置页「存储与缓存」显示）。
#[tauri::command]
async fn cache_stats(app: AppHandle) -> Result<CacheStats, String> {
    // 同步命令在 Tauri 里跑主线程，遍历上万缓存文件会冻住界面；
    // 挪到 blocking 线程池执行（clear/export 同理）。
    tokio::task::spawn_blocking(move || cache_stats_inner(&app))
        .await
        .map_err(|e| format!("统计缓存失败: {e}"))?
}

fn cache_stats_inner(app: &AppHandle) -> Result<CacheStats, String> {
    let dir = image_cache_dir(app)?;
    let mut bytes = 0u64;
    let mut files = 0u64;
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            if let Ok(meta) = entry.metadata() {
                if meta.is_file() {
                    bytes += meta.len();
                    files += 1;
                }
            }
        }
    }
    Ok(CacheStats { bytes, files })
}

/// 清空图片缓存（只删 images 目录里的文件），返回清掉的字节数。
#[tauri::command]
async fn clear_image_cache(app: AppHandle) -> Result<u64, String> {
    tokio::task::spawn_blocking(move || clear_image_cache_inner(&app))
        .await
        .map_err(|e| format!("清空缓存失败: {e}"))?
}

fn clear_image_cache_inner(app: &AppHandle) -> Result<u64, String> {
    let dir = image_cache_dir(app)?;
    let mut freed = 0u64;
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            if let Ok(meta) = entry.metadata() {
                if meta.is_file() && std::fs::remove_file(entry.path()).is_ok() {
                    freed += meta.len();
                }
            }
        }
    }
    Ok(freed)
}

/// 备份导出落盘：优先写系统下载目录，写不了（安卓作用域存储等）
/// 回退到应用数据目录 backups/，返回实际路径给前端提示用户。
#[tauri::command]
async fn export_backup_file(
    app: AppHandle,
    filename: String,
    content: String,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || export_backup_file_inner(&app, filename, content))
        .await
        .map_err(|e| format!("导出备份失败: {e}"))?
}

fn export_backup_file_inner(
    app: &AppHandle,
    filename: String,
    content: String,
) -> Result<String, String> {
    // 只取文件名部分，防路径穿越
    let safe_name = filename
        .rsplit(['/', '\\'])
        .next()
        .filter(|n| !n.is_empty() && *n != "." && *n != "..")
        .unwrap_or("manga-reader-backup.json")
        .to_string();
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(d) = app.path().download_dir() {
        candidates.push(d);
    }
    if let Ok(d) = app.path().app_data_dir() {
        candidates.push(d.join("backups"));
    }
    let mut last_err = String::from("拿不到可写目录");
    for dir in candidates {
        if let Err(e) = std::fs::create_dir_all(&dir) {
            last_err = format!("创建目录失败 {}: {e}", dir.display());
            continue;
        }
        let path = dir.join(&safe_name);
        match std::fs::write(&path, &content) {
            Ok(()) => return Ok(path.to_string_lossy().into_owned()),
            Err(e) => last_err = format!("写入失败 {}: {e}", path.display()),
        }
    }
    Err(last_err)
}


/// 长按保存当前页：先确保图片已缓存，再复制到下载目录
/// （写不了回退应用数据目录 saved-images/），返回实际路径。
#[tauri::command]
async fn save_image_file(
    app: AppHandle,
    url: String,
    headers: serde_json::Value,
    filename: String,
) -> Result<String, String> {
    let cached = cache_image(app.clone(), url, headers, None).await?;
    let cached_path = PathBuf::from(&cached);
    let ext = cached_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("jpg")
        .to_string();
    // 文件名只保留安全字符，防路径穿越；中文书名保留
    let base: String = filename
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '-' | '_' | ' ') || (c as u32) > 0x2e7f {
                c
            } else {
                '_'
            }
        })
        .collect();
    let base = base.trim().trim_matches('.');
    let base = if base.is_empty() { "manga-page" } else { base };
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(d) = app.path().download_dir() {
        candidates.push(d);
    }
    if let Ok(d) = app.path().picture_dir() {
        candidates.push(d);
    }
    if let Ok(d) = app.path().app_data_dir() {
        candidates.push(d.join("saved-images"));
    }
    let mut last_err = String::from("拿不到可写目录");
    for dir in candidates {
        if let Err(e) = std::fs::create_dir_all(&dir) {
            last_err = format!("创建目录失败 {}: {e}", dir.display());
            continue;
        }
        let mut path = dir.join(format!("{base}.{ext}"));
        if path.exists() {
            let ts = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            path = dir.join(format!("{base}-{ts}.{ext}"));
        }
        match std::fs::copy(&cached_path, &path) {
            Ok(_) => return Ok(path.to_string_lossy().into_owned()),
            Err(e) => last_err = format!("保存失败 {}: {e}", path.display()),
        }
    }
    Err(last_err)
}

/// 标准 base64 编码（不引新 crate，手写 20 行够用）。
fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { TABLE[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[n as usize & 63] as char } else { '=' });
    }
    out
}

fn image_mime(b: &[u8]) -> &'static str {
    if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if b.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if b.starts_with(b"GIF8") {
        "image/gif"
    } else if b.len() >= 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        "image/webp"
    } else if b.len() >= 12 && &b[4..8] == b"ftyp" {
        "image/avif"
    } else {
        "image/jpeg"
    }
}

/// 把图片（先走 cache_image 落盘）读成 data URL 返回。
/// 封面取色专用：asset 协议（http://asset.localhost）响应不带
/// Access-Control-Allow-Origin，前端 img crossOrigin 加载直接失败、
/// 不带 crossOrigin 又污染 canvas 读不了像素，fetch 还被 CSP
/// connect-src 拦。data URL 是同源，canvas 可读。
#[tauri::command]
async fn image_data_url(
    app: AppHandle,
    url: String,
    headers: serde_json::Value,
) -> Result<String, String> {
    let cached = cache_image(app, url, headers, None).await?;
    tokio::task::spawn_blocking(move || {
        let bytes = std::fs::read(&cached).map_err(|e| format!("读缓存图片失败: {e}"))?;
        // 封面一般几百 KB；异常大图拒绝，避免 base64 撑爆 IPC
        if bytes.len() > 8 * 1024 * 1024 {
            return Err("图片过大，不做取色".to_string());
        }
        Ok(format!(
            "data:{};base64,{}",
            image_mime(&bytes),
            base64_encode(&bytes)
        ))
    })
    .await
    .map_err(|e| format!("读缓存图片失败: {e}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![http_get, http_request, cache_image, cache_stats, clear_image_cache, export_backup_file, save_image_file, image_data_url])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
