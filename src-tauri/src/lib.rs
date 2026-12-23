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
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::OnceLock;

/// 缓存临时文件唯一后缀计数，避免并发写同一图片时临时文件互相覆盖。
static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};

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


/// 按响应 charset 解码 body：Content-Type 的 charset 优先，其次嗅探 HTML
/// 前 2KB 的 meta charset，都没有按 UTF-8。GBK/GB2312 站（轻小说文库等）
/// 不解码整页乱码，Legado 也是这样按 charset 解。
fn decode_body(bytes: &[u8], headers: &HashMap<String, String>) -> String {
    let mut label: Option<String> = None;
    if let Some(ct) = headers.get("content-type") {
        if let Some(i) = ct.to_ascii_lowercase().find("charset=") {
            label = Some(ct[i + 8..].trim_matches(|c| c == '"' || c == '\'' || c == ' ')
                .split(';').next().unwrap_or("").trim().to_string());
        }
    }
    if label.as_deref().map_or(true, |l| l.is_empty()) {
        let head = String::from_utf8_lossy(&bytes[..bytes.len().min(2048)]).to_ascii_lowercase();
        if let Some(i) = head.find("charset") {
            let rest = &head[i + 7..];
            let rest = rest.trim_start_matches(|c| c == '=' || c == '"' || c == '\'' || c == ' ');
            label = Some(rest.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect());
        }
    }
    match label.as_deref() {
        Some(l) if !l.is_empty() && !l.eq_ignore_ascii_case("utf-8") && !l.eq_ignore_ascii_case("utf8") => {
            match encoding_rs::Encoding::for_label(l.as_bytes()) {
                Some(enc) => enc.decode(bytes).0.into_owned(),
                None => String::from_utf8_lossy(bytes).into_owned(),
            }
        }
        _ => String::from_utf8_lossy(bytes).into_owned(),
    }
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
        body: decode_body(&bytes, &resp_headers),
        headers: resp_headers,
    })
}

/// 通用请求（源插件 Network.post/put/patch/delete 用），body 为文本。
/// timeout_secs 可选：覆盖客户端默认 30 秒总超时（AI 翻译等慢接口用），
/// 钳制在 5~300 秒，避免源插件传个天文数字把请求挂死。
#[tauri::command]
async fn http_request(
    method: String,
    url: String,
    headers: serde_json::Value,
    body: Option<String>,
    timeout_secs: Option<u64>,
) -> Result<HttpResponse, String> {
    let headers = parse_headers(&headers);
    let m = reqwest::Method::from_bytes(method.to_ascii_uppercase().as_bytes())
        .map_err(|e| format!("非法请求方法 {method}: {e}"))?;
    let mut req = apply_headers(client().request(m.clone(), &url), &headers)?;
    if let Some(secs) = timeout_secs {
        req = req.timeout(Duration::from_secs(secs.clamp(5, 300)));
    }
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
        body: decode_body(&bytes, &resp_headers),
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
    tokio::task::spawn_blocking(move || resize_image_file(&original, &variant, max_w))
        .await
        .map_err(|e| format!("生成降采样变体失败: {e}"))?
}

/// 同步版降采样：原图宽不超目标返回原图路径，否则生成 .jpg 变体返回其路径。
/// 在线缓存变体与本地漫画页共用；调用方负责放 blocking 线程。
fn resize_image_file(original: &str, variant: &PathBuf, max_w: u32) -> Result<String, String> {
    if variant.exists() {
        return Ok(variant.to_string_lossy().into_owned());
    }
    {
        let bytes = std::fs::read(original).map_err(|e| format!("读原图失败: {e}"))?;
        // GIF/AVIF 等 image crate 未开解码的格式在这里报错，上层回退原图
        let img = image::load_from_memory(&bytes).map_err(|e| format!("解码失败: {e}"))?;
        let (w, h) = (img.width(), img.height());
        if w <= max_w {
            return Ok(original.to_string());
        }
        let new_h = ((h as u64 * max_w as u64) / w as u64).max(1) as u32;
        // Lanczos3 保细节：Triangle 降采样封面明显发软（用户真机反馈糊），
        // 变体只生成一次后走缓存，慢一点可接受
        let resized = img.resize_exact(max_w, new_h, image::imageops::FilterType::Lanczos3);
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
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 92)
            .encode_image(&rgb)
            .map_err(|e| format!("编码失败: {e}"))?;
        if let Some(parent) = variant.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建缓存目录失败: {e}"))?;
        }
        // 临时文件带目标宽度后缀，与原图 .part 不撞名；改名落盘防半截命中
        let tmp = variant.with_extension(format!("part-{}-{}", std::process::id(), TMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
        std::fs::write(&tmp, buf.into_inner()).map_err(|e| format!("写变体失败: {e}"))?;
        std::fs::rename(&tmp, variant).map_err(|e| format!("变体落盘失败: {e}"))?;
        Ok(variant.to_string_lossy().into_owned())
    }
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

    let bytes = download_image_bytes(url, &headers).await?;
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

/// 下载图片原始字节（不限魔数）：并发上限 2 + 403/429 退避重试，
/// cache_image 与 fetch_bytes_base64 共用同一通道形态。
/// 并发限制原因：阅读页会同时预加载 5+ 页，源探测只是单发请求；
/// 哔哩图床/自建代理真机实测单发能过、阅读器并发突发整批 403
/// （CF 按突发速率拦），串行化到 2 并发贴近探测形态。封面走
/// 同一通道，懒加载下无感。403/429 退避：突发被拦后立刻重试
/// 仍在拦截窗口，等 1.5s/4s 再试；其余状态码不重试。最终失败
/// 带响应体摘要（与源探测一致），区分上游诊断体与 CF 验证页。
async fn download_image_bytes(
    url: &str,
    headers: &HashMap<String, String>,
) -> Result<Vec<u8>, String> {
    static IMAGE_SEMAPHORE: OnceLock<tokio::sync::Semaphore> = OnceLock::new();
    let semaphore = IMAGE_SEMAPHORE.get_or_init(|| tokio::sync::Semaphore::new(2));
    let _permit = semaphore
        .acquire()
        .await
        .map_err(|e| format!("图片下载排队失败: {e}"))?;
    let mut attempt = 0;
    let resp = loop {
        let req = apply_headers(client().get(url), headers)?;
        let resp = send_with_retry(req, url, true).await?;
        let status = resp.status();
        if status.is_success() {
            break resp;
        }
        let retryable = status.as_u16() == 403 || status.as_u16() == 429;
        if retryable && attempt < 2 {
            attempt += 1;
            tokio::time::sleep(Duration::from_millis(if attempt == 1 { 1500 } else { 4000 })).await;
            continue;
        }
        let body = resp.text().await.unwrap_or_default();
        let mut text = String::with_capacity(body.len());
        let mut in_tag = false;
        for c in body.chars() {
            match c {
                '<' => in_tag = true,
                '>' => in_tag = false,
                _ if !in_tag => text.push(c),
                _ => {}
            }
        }
        let snippet: String = text
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(100)
            .collect();
        return Err(format!(
            "下载图片失败 {url}: HTTP {status}{}",
            if snippet.is_empty() { String::new() } else { format!("（{snippet}）") }
        ));
    };
    resp.bytes()
        .await
        .map(|b| b.to_vec())
        .map_err(|e| network_error(url, &e))
}

/// 取图片原始字节（base64 回传），不校验魔数、不落缓存：
/// 加密图源（Venera onResponse 变换）密文过不了 cache_image
/// 的图片校验，前端拿到字节后在 JS 侧解密/变换再显示或落盘。
#[tauri::command]
async fn fetch_bytes_base64(
    url: String,
    headers: serde_json::Value,
) -> Result<String, String> {
    let headers = parse_headers(&headers);
    let bytes = download_image_bytes(&url, &headers).await?;
    if bytes.len() > 32 * 1024 * 1024 {
        return Err("图片过大（超过 32MB），已拒绝".to_string());
    }
    Ok(base64_encode(&bytes))
}

/// 把前端变换后的明文图片写进图片缓存（与 cache_image 同一文件，
/// 按 URL 索引）：加密图下载/封面变换后落盘，重启后无 onResponse
/// 函数也能命中明文缓存离线显示。明文必须过魔数校验；旧的降采样
/// 变体一并删除，避免变体与新明文不一致。
#[tauri::command]
async fn store_cached_image(
    app: AppHandle,
    url: String,
    data_base64: String,
) -> Result<String, String> {
    let bytes = base64_decode(&data_base64)?;
    if !looks_like_image(&bytes) {
        return Err("变换后的数据不是图片，拒绝写入缓存".to_string());
    }
    let path = cache_file_path(&app, &url)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建缓存目录失败: {e}"))?;
    }
    let tmp = path.with_extension(format!("part-{}-{}", std::process::id(), TMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    std::fs::write(&tmp, &bytes).map_err(|e| format!("写缓存失败: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("缓存落盘失败: {e}"))?;
    // 删同 hash 的降采样变体（{hash}.w{宽}.jpg）
    if let (Some(dir), Some(stem)) = (path.parent(), path.file_stem().and_then(|s| s.to_str())) {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if name.starts_with(stem) && name.contains(".w") && name.ends_with(".jpg") {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
    }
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

/// 已下载章节图片的缓存文件名集合（原图 + 降采样变体）：
/// 清缓存/上限淘汰都不能删它们，否则离线下载记录还在、图没了。
fn protected_cache_names(app: &AppHandle, protected_urls: &[String]) -> std::collections::HashSet<String> {
    let mut names = std::collections::HashSet::new();
    for url in protected_urls {
        if let Ok(path) = cache_file_path(app, url) {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                names.insert(name.to_string());
            }
        }
        // 变体名 = 同 hash + .w{宽}.jpg，宽度未知，按 hash 前缀保护
        let mut hasher = Sha256::new();
        hasher.update(url.as_bytes());
        names.insert(format!("{:x}", hasher.finalize()));
    }
    names
}

fn is_protected(name: &str, protected: &std::collections::HashSet<String>) -> bool {
    if protected.contains(name) {
        return true;
    }
    // 变体文件 <hash>.w800.jpg：hash 段在保护集里即保护
    name.split('.').next().map(|h| protected.contains(h)).unwrap_or(false)
}

/// 清空图片缓存（只删 images 目录里的文件，已下载章节图片保留），
/// 返回清掉的字节数。protected_urls 为已下载章节的页 URL 列表。
#[tauri::command]
async fn clear_image_cache(
    app: AppHandle,
    protected_urls: Option<Vec<String>>,
) -> Result<u64, String> {
    tokio::task::spawn_blocking(move || {
        clear_image_cache_inner(&app, &protected_urls.unwrap_or_default())
    })
    .await
    .map_err(|e| format!("清空缓存失败: {e}"))?
}

fn clear_image_cache_inner(app: &AppHandle, protected_urls: &[String]) -> Result<u64, String> {
    let dir = image_cache_dir(app)?;
    let protected = protected_cache_names(app, protected_urls);
    let mut freed = 0u64;
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if is_protected(&name, &protected) {
                continue;
            }
            if let Ok(meta) = entry.metadata() {
                if meta.is_file() && std::fs::remove_file(entry.path()).is_ok() {
                    freed += meta.len();
                }
            }
        }
    }
    Ok(freed)
}

/// 图片缓存上限淘汰：总量超 limit_bytes 时按修改时间最旧先删，
/// 已下载章节图片受保护（保护部分本身超限也不删）。返回清掉字节数。
#[tauri::command]
async fn trim_image_cache(
    app: AppHandle,
    limit_bytes: u64,
    protected_urls: Option<Vec<String>>,
) -> Result<u64, String> {
    tokio::task::spawn_blocking(move || {
        trim_image_cache_inner(&app, limit_bytes, &protected_urls.unwrap_or_default())
    })
    .await
    .map_err(|e| format!("缓存淘汰失败: {e}"))?
}

fn trim_image_cache_inner(
    app: &AppHandle,
    limit_bytes: u64,
    protected_urls: &[String],
) -> Result<u64, String> {
    if limit_bytes == 0 {
        return Ok(0);
    }
    let dir = image_cache_dir(app)?;
    let protected = protected_cache_names(app, protected_urls);
    let mut total = 0u64;
    let mut candidates: Vec<(std::time::SystemTime, u64, PathBuf)> = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            if let Ok(meta) = entry.metadata() {
                if !meta.is_file() {
                    continue;
                }
                total += meta.len();
                let name = entry.file_name().to_string_lossy().into_owned();
                if !is_protected(&name, &protected) {
                    let mtime = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
                    candidates.push((mtime, meta.len(), entry.path()));
                }
            }
        }
    }
    if total <= limit_bytes {
        return Ok(0);
    }
    candidates.sort_by_key(|(mtime, _, _)| *mtime);
    let mut freed = 0u64;
    for (_, len, path) in candidates {
        if total - freed <= limit_bytes {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            freed += len;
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


/// 条带解扰：源声明 descrambleNum 时把图片横切 num 条逆序拼接
/// （等高条带、余数并入最后一条，与前端 imageModify.ts 及
/// Venera modifyImage 脚本同公式），重编码 JPEG 返回。
/// GIF 直通原字节（动图不解扰）；解码失败报错由调用方决定回退。
fn descramble_image_bytes(bytes: &[u8], num: u32) -> Result<Vec<u8>, String> {
    if num <= 1 || bytes.starts_with(b"GIF8") {
        return Ok(bytes.to_vec());
    }
    let img = image::load_from_memory(bytes).map_err(|e| format!("解扰解码失败: {e}"))?;
    let (w, h) = (img.width(), img.height());
    if h < num {
        return Ok(bytes.to_vec());
    }
    let block = h / num;
    let remainder = h % num;
    let mut out = image::RgbaImage::new(w, h);
    let mut y = 0u32;
    for i in (0..num).rev() {
        let start = i * block;
        let bh = block + if i == num - 1 { remainder } else { 0 };
        if bh == 0 {
            continue;
        }
        let strip = img.crop_imm(0, start, w, bh).to_rgba8();
        image::imageops::overlay(&mut out, &strip, 0, y as i64);
        y += bh;
    }
    // JPEG 无 alpha：透明区按白底合成，避免变黑
    let rgb = image::DynamicImage::ImageRgba8(out).to_rgb8();
    let mut buf = std::io::Cursor::new(Vec::new());
    rgb.write_to(&mut buf, image::ImageFormat::Jpeg)
        .map_err(|e| format!("解扰编码失败: {e}"))?;
    Ok(buf.into_inner())
}

/// 长按保存当前页：先确保图片已缓存，再复制到下载目录
/// （写不了回退应用数据目录 saved-images/），返回实际路径。
/// descramble_num>1 时先条带解扰再落盘，保存的不是乱序原图。
#[tauri::command]
async fn save_image_file(
    app: AppHandle,
    url: String,
    headers: serde_json::Value,
    filename: String,
    descramble_num: Option<u32>,
) -> Result<String, String> {
    let cached = cache_image(app.clone(), url, headers, None).await?;
    let cached_path = PathBuf::from(&cached);
    let descrambled: Option<Vec<u8>> = match descramble_num {
        Some(num) if num > 1 => {
            let cached2 = cached.clone();
            Some(
                tokio::task::spawn_blocking(move || {
                    let bytes = std::fs::read(&cached2)
                        .map_err(|e| format!("读缓存图片失败: {e}"))?;
                    descramble_image_bytes(&bytes, num)
                })
                .await
                .map_err(|e| format!("解扰失败: {e}"))??,
            )
        }
        _ => None,
    };
    let ext = if descrambled.is_some() {
        "jpg".to_string()
    } else {
        cached_path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("jpg")
            .to_string()
    };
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
        let write_result = match &descrambled {
            Some(bytes) => std::fs::write(&path, bytes),
            None => std::fs::copy(&cached_path, &path).map(|_| ()),
        };
        match write_result {
            Ok(()) => return Ok(path.to_string_lossy().into_owned()),
            Err(e) => last_err = format!("保存失败 {}: {e}", path.display()),
        }
    }
    Err(last_err)
}

/// 前端生成的二进制文件落盘（modifyImage 脚本改写图、前端打包的
/// CBZ）：base64 传进来，写下载目录（回退应用数据目录 exports/），
/// 同名加时间戳不覆盖，返回实际路径。
#[tauri::command]
async fn save_binary_file(
    app: AppHandle,
    filename: String,
    data_base64: String,
) -> Result<String, String> {
    let bytes = base64_decode(&data_base64)?;
    if bytes.len() > 512 * 1024 * 1024 {
        return Err("文件过大，无法保存".to_string());
    }
    let raw_name = filename
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("manga-file");
    let safe_name: String = raw_name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '-' | '_' | ' ' | '.') || (c as u32) > 0x2e7f {
                c
            } else {
                '_'
            }
        })
        .collect();
    let safe_name = safe_name.trim().trim_matches('.').to_string();
    let safe_name = if safe_name.is_empty() {
        "manga-file".to_string()
    } else {
        safe_name
    };
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(d) = app.path().download_dir() {
        candidates.push(d);
    }
    if let Ok(d) = app.path().app_data_dir() {
        candidates.push(d.join("exports"));
    }
    tokio::task::spawn_blocking(move || {
        let mut last_err = String::from("拿不到可写目录");
        for dir in candidates {
            if let Err(e) = std::fs::create_dir_all(&dir) {
                last_err = format!("创建目录失败 {}: {e}", dir.display());
                continue;
            }
            let mut path = dir.join(&safe_name);
            if path.exists() {
                let ts = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                let (stem, ext) = match safe_name.rsplit_once('.') {
                    Some((s, e)) if !s.is_empty() => (s.to_string(), format!(".{e}")),
                    _ => (safe_name.clone(), String::new()),
                };
                path = dir.join(format!("{stem}-{ts}{ext}"));
            }
            match std::fs::write(&path, &bytes) {
                Ok(()) => return Ok(path.to_string_lossy().into_owned()),
                Err(e) => last_err = format!("保存失败 {}: {e}", path.display()),
            }
        }
        Err(last_err)
    })
    .await
    .map_err(|e| format!("保存失败: {e}"))?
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


/* ---------- 本地漫画导入（CBZ/ZIP / 图片多选 / PDF 渲染页图） ---------- */
//
// 前端把文件分块 base64 传进来（大 CBZ 不能整包走 IPC），Rust 落到
// app_data/local-books/.tmp/<session>/，finish 时解压/归类成一本书：
//   local-books/<bookId>/manifest.json + pages/c000/p0001.jpg...
// 前端只存书目摘要，章节/页表每次读 manifest.json。
// 图片相对路径形如 "<bookId>/pages/c000/p0001.jpg"，前端拼 local:// 前缀，
// 显示时经 local_image_path 换 asset 路径（asset scope 已放行 local-books）。

#[derive(Serialize, Deserialize, Clone)]
pub struct LocalChapter {
    id: String,
    title: String,
    pages: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct LocalBookManifest {
    id: String,
    title: String,
    /// 系列名（ComicInfo Series / EPUB calibre:series），合集收纳用；旧 manifest 无此字段
    #[serde(default)]
    series: Option<String>,
    /// 卷号（ComicInfo Volume/Number / EPUB calibre:series_index），系列内排序用
    #[serde(default)]
    volume: Option<String>,
    author: Option<String>,
    description: Option<String>,
    tags: Vec<String>,
    cover: String,
    format: String,
    chapters: Vec<LocalChapter>,
    page_count: usize,
    bytes: u64,
    added_at: u64,
}

fn local_root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| format!("拿不到应用数据目录: {e}"))?
        .join("local-books"))
}

fn valid_local_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn new_local_id() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let n = TMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let mut hasher = Sha256::new();
    hasher.update(nanos.to_le_bytes());
    hasher.update(n.to_le_bytes());
    hasher.update(std::process::id().to_le_bytes());
    format!("b{:x}", hasher.finalize())[..17].to_string()
}

fn base64_decode(s: &str) -> Result<Vec<u8>, String> {
    fn val(c: u8) -> Result<u32, String> {
        match c {
            b'A'..=b'Z' => Ok((c - b'A') as u32),
            b'a'..=b'z' => Ok((c - b'a' + 26) as u32),
            b'0'..=b'9' => Ok((c - b'0' + 52) as u32),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err("base64 数据损坏".to_string()),
        }
    }
    let bytes: Vec<u8> = s.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if bytes.len() % 4 != 0 {
        return Err("base64 数据损坏".to_string());
    }
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    for chunk in bytes.chunks(4) {
        let pad = chunk.iter().filter(|&&c| c == b'=').count();
        let mut n: u32 = 0;
        for (i, &c) in chunk.iter().enumerate() {
            let v = if c == b'=' { 0 } else { val(c)? };
            n |= v << (18 - 6 * i);
        }
        out.push((n >> 16) as u8);
        if pad < 2 {
            out.push((n >> 8) as u8);
        }
        if pad < 1 {
            out.push(n as u8);
        }
    }
    Ok(out)
}

/// 相对路径安全拼接：只接受普通组件，拒绝 .. / 绝对路径 / 盘符。
fn safe_join(root: &PathBuf, rel: &str) -> Result<PathBuf, String> {
    let mut out = root.clone();
    let mut any = false;
    for comp in rel.split(['/', '\\']) {
        if comp.is_empty() || comp == "." {
            continue;
        }
        if comp == ".." || comp.contains(':') {
            return Err("非法路径".to_string());
        }
        out.push(comp);
        any = true;
    }
    if !any {
        return Err("非法路径".to_string());
    }
    Ok(out)
}

fn session_dir(app: &AppHandle, session: &str) -> Result<PathBuf, String> {
    if !valid_local_id(session) {
        return Err("导入会话无效".to_string());
    }
    Ok(local_root(app)?.join(".tmp").join(session))
}

#[tauri::command]
async fn local_import_begin(app: AppHandle) -> Result<String, String> {
    let session = new_local_id();
    let dir = session_dir(&app, &session)?;
    tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(&dir).map_err(|e| format!("创建导入目录失败: {e}"))
    })
    .await
    .map_err(|e| format!("开始导入失败: {e}"))??;
    Ok(session)
}

/// 分块追加一个文件（同一 filename 多次调用 = 顺序追加，前端串行传）。
/// filename 可带子目录（图片文件夹的相对路径），章节分组靠它。
#[tauri::command]
async fn local_import_chunk(
    app: AppHandle,
    session: String,
    filename: String,
    data_base64: String,
) -> Result<(), String> {
    let dir = session_dir(&app, &session)?;
    tokio::task::spawn_blocking(move || {
        use std::io::Write;
        let path = safe_join(&dir, &filename)?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
        }
        let bytes = base64_decode(&data_base64)?;
        let mut f = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .map_err(|e| format!("写导入文件失败: {e}"))?;
        f.write_all(&bytes).map_err(|e| format!("写导入文件失败: {e}"))
    })
    .await
    .map_err(|e| format!("导入传输失败: {e}"))?
}

#[tauri::command]
async fn local_import_cancel(app: AppHandle, session: String) -> Result<(), String> {
    let dir = session_dir(&app, &session)?;
    tokio::task::spawn_blocking(move || {
        let _ = std::fs::remove_dir_all(&dir);
    })
    .await
    .map_err(|e| format!("取消导入失败: {e}"))?;
    Ok(())
}

fn is_image_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".bmp"]
        .iter()
        .any(|e| lower.ends_with(e))
}

fn image_ext_of(name: &str) -> String {
    name.rsplit('.')
        .next()
        .unwrap_or("jpg")
        .to_ascii_lowercase()
        .replace("jpeg", "jpg")
}

/// 自然排序比较：数字段按数值比（2 < 10），其余按小写字符串。
fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let (a, b) = (a.to_lowercase(), b.to_lowercase());
    let (mut ai, mut bi) = (a.as_bytes(), b.as_bytes());
    loop {
        if ai.is_empty() || bi.is_empty() {
            return ai.len().cmp(&bi.len());
        }
        if ai[0].is_ascii_digit() && bi[0].is_ascii_digit() {
            let take = |s: &[u8]| {
                let mut i = 0;
                while i < s.len() && s[i].is_ascii_digit() {
                    i += 1;
                }
                i
            };
            let (an, bn) = (take(ai), take(bi));
            let av: u64 = std::str::from_utf8(&ai[..an]).unwrap_or("0").parse().unwrap_or(0);
            let bv: u64 = std::str::from_utf8(&bi[..bn]).unwrap_or("0").parse().unwrap_or(0);
            match av.cmp(&bv) {
                std::cmp::Ordering::Equal => {
                    ai = &ai[an..];
                    bi = &bi[bn..];
                    continue;
                }
                other => return other,
            }
        }
        match ai[0].cmp(&bi[0]) {
            std::cmp::Ordering::Equal => {
                ai = &ai[1..];
                bi = &bi[1..];
            }
            other => return other,
        }
    }
}

/// ComicInfo.xml 里抠标签文本（不引 XML 库，够用）：<Series>..</Series> 等。
fn comic_info_tag(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&close)? + start;
    let text = xml[start..end]
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .trim()
        .to_string();
    if text.is_empty() { None } else { Some(text) }
}

/// 一张待落盘的页：来源（压缩包条目下标或临时文件路径）+ 原始相对路径（分组/排序用）
enum PageSource {
    ZipEntry(usize),
    TempFile(PathBuf),
}

/// 本地书元数据（ComicInfo / EPUB OPF 共用），缺失字段回退文件名。
#[derive(Default)]
struct LocalMeta {
    title: Option<String>,
    series: Option<String>,
    volume: Option<String>,
    author: Option<String>,
    description: Option<String>,
    tags: Vec<String>,
}

fn xml_unescape(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}

/// 取 XML 标签的属性值（单/双引号都认），不引 XML 库的够用实现。
fn xml_attr(tag: &str, name: &str) -> Option<String> {
    let bytes = tag.as_bytes();
    let mut i = 0;
    // 跳过 '<' 与标签名
    while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
        i += 1;
    }
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] == b'>' {
            break;
        }
        let start = i;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'>'
            && bytes[i] != b'/'
        {
            i += 1;
        }
        let attr = &tag[start..i];
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let mut value = None;
        if i < bytes.len() && bytes[i] == b'=' {
            i += 1;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
                let quote = bytes[i];
                i += 1;
                let vstart = i;
                while i < bytes.len() && bytes[i] != quote {
                    i += 1;
                }
                value = Some(xml_unescape(&tag[vstart..i]));
                i += 1;
            }
        }
        if attr == name {
            return value;
        }
    }
    None
}

/// 收集所有本地名（去掉命名空间前缀）为 `local` 的开标签原文。
fn xml_open_tags(xml: &str, local: &str) -> Vec<String> {
    let mut out = Vec::new();
    let bytes = xml.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'<' {
            i += 1;
            continue;
        }
        // 注释 / 处理指令 / 闭标签跳过
        if xml[i..].starts_with("<!--") {
            i = xml[i..].find("-->").map(|e| i + e + 3).unwrap_or(bytes.len());
            continue;
        }
        if i + 1 < bytes.len() && (bytes[i + 1] == b'/' || bytes[i + 1] == b'?' || bytes[i + 1] == b'!') {
            i += 1;
            continue;
        }
        let name_start = i + 1;
        let mut j = name_start;
        while j < bytes.len()
            && (bytes[j].is_ascii_alphanumeric() || matches!(bytes[j], b':' | b'-' | b'_' | b'.'))
        {
            j += 1;
        }
        let full_name = &xml[name_start..j];
        let tag_local = full_name.rsplit(':').next().unwrap_or(full_name);
        // 找标签结尾（引号内的 > 不算）
        let mut k = j;
        let mut quote: Option<u8> = None;
        while k < bytes.len() {
            match quote {
                Some(q) if bytes[k] == q => quote = None,
                Some(_) => {}
                None if bytes[k] == b'"' || bytes[k] == b'\'' => quote = Some(bytes[k]),
                None if bytes[k] == b'>' => break,
                None => {}
            }
            k += 1;
        }
        if tag_local == local && k < bytes.len() {
            out.push(xml[i..=k].to_string());
        }
        i = if k < bytes.len() { k + 1 } else { bytes.len() };
    }
    out
}

/// 取所有本地名为 `local` 的元素文本（去内嵌标签、解实体），如 dc:title。
fn xml_tag_texts(xml: &str, local: &str) -> Vec<String> {
    let mut out = Vec::new();
    let bytes = xml.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'<' || (i + 1 < bytes.len() && bytes[i + 1] == b'/') {
            i += 1;
            continue;
        }
        let name_start = i + 1;
        let mut j = name_start;
        while j < bytes.len()
            && (bytes[j].is_ascii_alphanumeric() || matches!(bytes[j], b':' | b'-' | b'_' | b'.'))
        {
            j += 1;
        }
        let full_name = &xml[name_start..j];
        if full_name.rsplit(':').next().unwrap_or(full_name) != local {
            i = j.max(i + 1);
            continue;
        }
        let Some(gt) = xml[j..].find('>') else { break };
        let open_end = j + gt;
        if xml[..open_end].ends_with('/') {
            i = open_end + 1;
            continue; // 自闭合无文本
        }
        let close = format!("</{full_name}>");
        let Some(close_at) = xml[open_end..].find(&close) else { break };
        let inner = &xml[open_end + 1..open_end + close_at];
        // 去掉内嵌标签
        let mut text = String::new();
        let mut in_tag = false;
        for c in inner.chars() {
            match c {
                '<' => in_tag = true,
                '>' => in_tag = false,
                _ if !in_tag => text.push(c),
                _ => {}
            }
        }
        let text = xml_unescape(text.trim());
        if !text.is_empty() {
            out.push(text);
        }
        i = open_end + close_at + close.len();
    }
    out
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && (bytes[i + 1] as char).is_ascii_hexdigit()
            && (bytes[i + 2] as char).is_ascii_hexdigit()
        {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("0");
            out.push(u8::from_str_radix(hex, 16).unwrap_or(b'%'));
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// 把 EPUB 内的相对 href 解析成压缩包内路径（处理 ../、百分号编码、锚点）。
fn resolve_archive_path(base_dir: &str, href: &str) -> Option<String> {
    let href = href.split(['#', '?']).next().unwrap_or("");
    if href.is_empty() || href.contains("://") || href.starts_with("data:") {
        return None;
    }
    let decoded = percent_decode(href).replace('\\', "/");
    let joined = if let Some(rest) = decoded.strip_prefix('/') {
        rest.to_string()
    } else if base_dir.is_empty() {
        decoded
    } else {
        format!("{base_dir}/{decoded}")
    };
    let mut parts: Vec<&str> = Vec::new();
    for comp in joined.split('/') {
        match comp {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            c => parts.push(c),
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn dir_of(path: &str) -> &str {
    path.rsplit_once('/').map(|(d, _)| d).unwrap_or("")
}

fn read_zip_text(
    zip: &mut zip::ZipArchive<std::fs::File>,
    idx: usize,
    limit: u64,
) -> Option<String> {
    use std::io::Read;
    let mut entry = zip.by_index(idx).ok()?;
    let mut buf = Vec::new();
    entry.by_ref().take(limit).read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

/// 图片型 EPUB：按 OPF spine 页序取图（固定版式漫画每页一个 XHTML 包一张图），
/// 元数据取 dc:title/creator/description/subject。纯文字 EPUB 明确报错。
fn parse_epub(
    zip: &mut zip::ZipArchive<std::fs::File>,
    names: &HashMap<String, usize>,
) -> Result<(Vec<(String, PageSource)>, LocalMeta), String> {
    // DRM/加密：encryption.xml 若涉及图片/页面文件则不支持（字体混淆放行）
    if let Some(&idx) = names.get("META-INF/encryption.xml") {
        if let Some(text) = read_zip_text(zip, idx, 1024 * 1024) {
            let lower = text.to_ascii_lowercase();
            if [".jpg", ".jpeg", ".png", ".webp", ".gif", ".xhtml", ".html", ".opf"]
                .iter()
                .any(|e| lower.contains(e))
            {
                return Err("EPUB 带 DRM/加密保护，无法导入".to_string());
            }
        }
    }
    // container.xml -> OPF 路径，找不到退而找包内第一个 .opf
    let opf_path = names
        .get("META-INF/container.xml")
        .and_then(|&idx| read_zip_text(zip, idx, 1024 * 1024))
        .and_then(|xml| {
            xml_open_tags(&xml, "rootfile")
                .first()
                .and_then(|tag| xml_attr(tag, "full-path"))
        })
        .and_then(|p| resolve_archive_path("", &p))
        .filter(|p| names.contains_key(p))
        .or_else(|| {
            names
                .keys()
                .filter(|n| n.to_ascii_lowercase().ends_with(".opf"))
                .min_by(|a, b| natural_cmp(a, b))
                .cloned()
        })
        .ok_or_else(|| "不是有效的 EPUB（找不到 OPF 清单）".to_string())?;
    let opf = read_zip_text(zip, names[&opf_path], 8 * 1024 * 1024)
        .ok_or_else(|| "读 EPUB 清单失败".to_string())?;
    let opf_dir = dir_of(&opf_path).to_string();

    let calibre_meta = |name: &str| {
        xml_open_tags(&opf, "meta").into_iter().find_map(|tag| {
            if xml_attr(&tag, "name").as_deref() == Some(name) {
                xml_attr(&tag, "content").filter(|v| !v.trim().is_empty())
            } else {
                None
            }
        })
    };
    let meta = LocalMeta {
        title: xml_tag_texts(&opf, "title").into_iter().next(),
        series: calibre_meta("calibre:series"),
        volume: calibre_meta("calibre:series_index"),
        author: {
            let creators = xml_tag_texts(&opf, "creator");
            if creators.is_empty() {
                None
            } else {
                Some(creators.join(", "))
            }
        },
        description: xml_tag_texts(&opf, "description").into_iter().next(),
        tags: xml_tag_texts(&opf, "subject"),
    };

    // manifest: id -> (包内路径, media-type, properties)
    let mut items: HashMap<String, (String, String, String)> = HashMap::new();
    for tag in xml_open_tags(&opf, "item") {
        let (Some(id), Some(href)) = (xml_attr(&tag, "id"), xml_attr(&tag, "href")) else {
            continue;
        };
        if let Some(path) = resolve_archive_path(&opf_dir, &href) {
            items.insert(
                id,
                (
                    path,
                    xml_attr(&tag, "media-type").unwrap_or_default(),
                    xml_attr(&tag, "properties").unwrap_or_default(),
                ),
            );
        }
    }
    // 封面：properties=cover-image，或 <meta name="cover" content="id"/>
    let mut cover_path: Option<String> = items
        .values()
        .find(|(_, _, props)| props.split_whitespace().any(|p| p == "cover-image"))
        .map(|(path, _, _)| path.clone());
    if cover_path.is_none() {
        for tag in xml_open_tags(&opf, "meta") {
            if xml_attr(&tag, "name").as_deref() == Some("cover") {
                if let Some(id) = xml_attr(&tag, "content") {
                    cover_path = items.get(&id).map(|(path, _, _)| path.clone());
                }
            }
        }
    }

    // spine 页序取图
    let mut pages: Vec<(String, PageSource)> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut total: u64 = 0;
    for tag in xml_open_tags(&opf, "itemref") {
        let Some(idref) = xml_attr(&tag, "idref") else {
            continue;
        };
        let Some((path, media_type, _)) = items.get(&idref).cloned() else {
            continue;
        };
        if media_type.starts_with("image/") || is_image_name(&path) {
            push_epub_page(zip, names, &mut seen, &mut pages, &mut total, &path)?;
        } else if media_type.contains("html") || path.to_ascii_lowercase().ends_with(".xhtml") {
            let Some(&idx) = names.get(&path) else {
                continue;
            };
            let Some(doc) = read_zip_text(zip, idx, 4 * 1024 * 1024) else {
                continue;
            };
            let doc_dir = dir_of(&path).to_string();
            for local in ["img", "image"] {
                for tag in xml_open_tags(&doc, local) {
                    let href = xml_attr(&tag, "src")
                        .or_else(|| xml_attr(&tag, "xlink:href"))
                        .or_else(|| xml_attr(&tag, "href"));
                    if let Some(href) = href {
                        if let Some(img_path) = resolve_archive_path(&doc_dir, &href) {
                            push_epub_page(zip, names, &mut seen, &mut pages, &mut total, &img_path)?;
                        }
                    }
                }
            }
        }
    }
    if pages.is_empty() {
        // spine 没取到图：退而收包内全部图片自然排序（部分工具生成的图片 EPUB）
        let mut imgs: Vec<&String> = names
            .keys()
            .filter(|n| is_image_name(n))
            .filter(|n| !n.split('/').any(|c| c.starts_with('.') || c == "__MACOSX"))
            .collect();
        imgs.sort_by(|a, b| natural_cmp(a, b));
        for path in imgs {
            let path = path.clone();
            push_epub_page(zip, names, &mut seen, &mut pages, &mut total, &path)?;
        }
    }
    if pages.is_empty() {
        return Err(
            "EPUB 里没找到图片页（只支持图片型漫画 EPUB，纯文字 EPUB 不支持）".to_string(),
        );
    }
    // 封面不在页序里时放第一页
    if let Some(cover) = cover_path {
        if is_image_name(&cover) && !seen.contains(&cover) {
            if let Some(&idx) = names.get(&cover) {
                pages.insert(0, (cover, PageSource::ZipEntry(idx)));
            }
        }
    }
    Ok((pages, meta))
}


fn push_epub_page(
    zip: &mut zip::ZipArchive<std::fs::File>,
    names: &HashMap<String, usize>,
    seen: &mut std::collections::HashSet<String>,
    pages: &mut Vec<(String, PageSource)>,
    total: &mut u64,
    path: &str,
) -> Result<(), String> {
    if !is_image_name(path) || seen.contains(path) {
        return Ok(());
    }
    let Some(&idx) = names.get(path) else {
        return Ok(());
    };
    let size = zip
        .by_index(idx)
        .map(|e| e.size())
        .map_err(|e| format!("读 EPUB 失败: {e}"))?;
    *total += size;
    if size > 200 * 1024 * 1024 || *total > 4 * 1024 * 1024 * 1024u64 {
        return Err("EPUB 解压后过大（上限 4GB）".to_string());
    }
    seen.insert(path.to_string());
    pages.push((path.to_string(), PageSource::ZipEntry(idx)));
    Ok(())
}

fn sevenz_friendly_error(e: &sevenz_rust2::Error) -> String {
    use sevenz_rust2::Error as E;
    match e {
        E::PasswordRequired | E::MaybeBadPassword(_) => {
            "7Z/CB7 有密码/加密保护，无法导入".to_string()
        }
        E::UnsupportedCompressionMethod(m) => {
            format!("7Z/CB7 用了不支持的压缩方式（{m}），请用 7-Zip 以 LZMA2 重新打包")
        }
        E::BadSignature(_) => "不是有效的 7Z/CB7 文件".to_string(),
        other => format!("解压 7Z/CB7 失败: {other:?}"),
    }
}

/// 7Z/CB7：顺序解压图片条目到会话临时目录，再走 TempFile 落盘链路
/// （固实包只能顺序解，正好一次过）。带密码/加密明确报错。
fn extract_sevenz(
    archive_path: &PathBuf,
    extract_dir: &PathBuf,
) -> Result<(Vec<(String, PageSource)>, Option<String>), String> {
    let mut reader = sevenz_rust2::ArchiveReader::open(
        archive_path,
        sevenz_rust2::Password::empty(),
    )
    .map_err(|e| sevenz_friendly_error(&e))?;
    if reader.archive().files.len() > 20000 {
        return Err("压缩包内文件过多（>20000）".to_string());
    }
    let mut pages: Vec<(String, PageSource)> = Vec::new();
    let mut comic_info: Option<String> = None;
    let mut total: u64 = 0;
    let extract_dir = extract_dir.clone();
    reader
        .for_each_entries(|entry, data| {
            use std::io::Read;
            if entry.is_directory {
                return Ok(true);
            }
            let name = entry.name.replace('\\', "/");
            // 路径穿越/盘符条目跳过，隐藏文件与 macOS 垃圾跳过
            if name.split('/').any(|c| c == ".." || c.starts_with('.') || c == "__MACOSX")
                || name.contains(':')
            {
                return Ok(true);
            }
            if name.to_ascii_lowercase().ends_with("comicinfo.xml") {
                let mut text = String::new();
                let _ = (&mut *data).take(1024 * 1024).read_to_string(&mut text);
                comic_info = Some(text);
                return Ok(true);
            }
            if !is_image_name(&name) {
                return Ok(true);
            }
            total += entry.size;
            if entry.size > 200 * 1024 * 1024 || total > 4 * 1024 * 1024 * 1024u64 {
                return Err(std::io::Error::other("压缩包解压后过大（上限 4GB）").into());
            }
            let dst = safe_join(&extract_dir, &name)
                .map_err(|e| std::io::Error::other(e))?;
            if let Some(parent) = dst.parent() {
                std::fs::create_dir_all(parent)?;
            }
            let mut out = std::fs::File::create(&dst)?;
            let written = std::io::copy(&mut (&mut *data).take(200 * 1024 * 1024 + 1), &mut out)?;
            if written > 200 * 1024 * 1024 {
                return Err(std::io::Error::other("单张图片过大（上限 200MB）").into());
            }
            pages.push((name, PageSource::TempFile(dst)));
            Ok(true)
        })
        .map_err(|e| sevenz_friendly_error(&e))?;
    Ok((pages, comic_info))
}

fn local_import_finish_inner(
    app: &AppHandle,
    session: &str,
    title: &str,
    format: &str,
) -> Result<LocalBookManifest, String> {
    let dir = session_dir(app, session)?;
    if !dir.exists() {
        return Err("导入会话已失效，请重新选择文件".to_string());
    }
    // 收集会话里的文件（相对路径用 / 分隔）
    fn walk(root: &PathBuf, dir: &PathBuf, out: &mut Vec<(String, PathBuf)>) {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    walk(root, &path, out);
                } else if let Ok(rel) = path.strip_prefix(root) {
                    out.push((
                        rel.to_string_lossy().replace('\\', "/"),
                        path.clone(),
                    ));
                }
            }
        }
    }
    let mut files: Vec<(String, PathBuf)> = Vec::new();
    walk(&dir, &dir, &mut files);

    let book_id = new_local_id();
    let book_dir = local_root(app)?.join(&book_id);
    let result = (|| -> Result<LocalBookManifest, String> {
        let mut pages: Vec<(String, PageSource)> = Vec::new();
        let mut comic_info: Option<String> = None;
        let mut archive: Option<zip::ZipArchive<std::fs::File>> = None;
        let mut meta = LocalMeta::default();
        // EPUB 按 spine 页序、整本一章，不做自然排序/子目录分章
        let mut ordered_single_chapter = false;

        let lower_name = if files.len() == 1 {
            files[0].0.to_ascii_lowercase()
        } else {
            String::new()
        };
        let single_archive = [".cbz", ".zip", ".epub", ".7z", ".cb7"]
            .iter()
            .any(|e| lower_name.ends_with(e));
        if single_archive && (lower_name.ends_with(".7z") || lower_name.ends_with(".cb7")) {
            let (extracted, info) =
                extract_sevenz(&files[0].1, &dir.join(".extracted"))?;
            pages = extracted;
            comic_info = info;
        } else if single_archive {
            let file = std::fs::File::open(&files[0].1)
                .map_err(|e| format!("打开压缩包失败: {e}"))?;
            let mut zip = zip::ZipArchive::new(file).map_err(|e| {
                if lower_name.ends_with(".epub") {
                    format!("不是有效的 EPUB 文件: {e}")
                } else {
                    format!("不是有效的 CBZ/ZIP 文件: {e}")
                }
            })?;
            if zip.len() > 20000 {
                return Err("压缩包内文件过多（>20000）".to_string());
            }
            if lower_name.ends_with(".epub") {
                let mut names: HashMap<String, usize> = HashMap::new();
                for i in 0..zip.len() {
                    let entry = zip.by_index(i).map_err(|e| format!("读 EPUB 失败: {e}"))?;
                    if let Some(name) = entry
                        .enclosed_name()
                        .map(|p| p.to_string_lossy().replace('\\', "/"))
                    {
                        names.entry(name).or_insert(i);
                    }
                }
                let (epub_pages, epub_meta) = parse_epub(&mut zip, &names)?;
                pages = epub_pages;
                meta = epub_meta;
                ordered_single_chapter = true;
            } else {
                let mut total: u64 = 0;
                for i in 0..zip.len() {
                    let entry = zip.by_index(i).map_err(|e| format!("读压缩包失败: {e}"))?;
                    let Some(name) = entry.enclosed_name().map(|p| p.to_string_lossy().replace('\\', "/")) else {
                        continue; // 路径穿越条目跳过
                    };
                    if name.split('/').any(|c| c.starts_with('.') || c == "__MACOSX") {
                        continue;
                    }
                    if name.to_ascii_lowercase().ends_with("comicinfo.xml") {
                        drop(entry);
                        comic_info = read_zip_text(&mut zip, i, 1024 * 1024);
                        continue;
                    }
                    if !is_image_name(&name) {
                        continue;
                    }
                    total += entry.size();
                    if entry.size() > 200 * 1024 * 1024 || total > 4 * 1024 * 1024 * 1024u64 {
                        return Err("压缩包解压后过大（上限 4GB）".to_string());
                    }
                    pages.push((name, PageSource::ZipEntry(i)));
                }
            }
            archive = Some(zip);
        } else {
            for (rel, path) in &files {
                if rel.split('/').any(|c| c.starts_with('.')) {
                    continue;
                }
                if is_image_name(rel) {
                    pages.push((rel.clone(), PageSource::TempFile(path.clone())));
                }
            }
        }
        if pages.is_empty() {
            return Err(
                "没找到可读的图片页（支持 CBZ/ZIP/EPUB/7Z/CB7 内的 jpg/png/webp/gif/avif，或直接多选图片）"
                    .to_string(),
            );
        }
        if !ordered_single_chapter {
            pages.sort_by(|a, b| natural_cmp(&a.0, &b.0));
        }

        // 按父目录分组 = 章节（子文件夹各一话，根目录一话）；
        // EPUB 已按 spine 排好页序，整本归一章不分组
        let mut groups: Vec<(String, Vec<(String, PageSource)>)> = Vec::new();
        if ordered_single_chapter {
            groups.push((String::new(), pages));
        } else {
            for page in pages {
                let parent = page
                    .0
                    .rsplit_once('/')
                    .map(|(p, _)| p.to_string())
                    .unwrap_or_default();
                match groups.iter_mut().find(|(g, _)| *g == parent) {
                    Some((_, list)) => list.push(page),
                    None => groups.push((parent, vec![page])),
                }
            }
            groups.sort_by(|a, b| natural_cmp(&a.0, &b.0));
        }

        std::fs::create_dir_all(book_dir.join("pages"))
            .map_err(|e| format!("创建本地书目录失败: {e}"))?;
        let mut chapters: Vec<LocalChapter> = Vec::new();
        let mut bytes_total: u64 = 0;
        let mut page_count = 0usize;
        for (ci, (parent, list)) in groups.into_iter().enumerate() {
            let ch_dir = book_dir.join("pages").join(format!("c{ci:03}"));
            std::fs::create_dir_all(&ch_dir).map_err(|e| format!("创建章节目录失败: {e}"))?;
            let mut rel_pages: Vec<String> = Vec::new();
            for (pi, (name, source)) in list.into_iter().enumerate() {
                let ext = image_ext_of(&name);
                let file_name = format!("p{pi:04}.{ext}");
                let dst = ch_dir.join(&file_name);
                match source {
                    PageSource::ZipEntry(idx) => {
                        let zip = archive.as_mut().expect("archive");
                        let mut entry =
                            zip.by_index(idx).map_err(|e| format!("解压失败: {e}"))?;
                        let mut out = std::fs::File::create(&dst)
                            .map_err(|e| format!("写页面文件失败: {e}"))?;
                        bytes_total += std::io::copy(&mut entry, &mut out)
                            .map_err(|e| format!("解压失败: {e}"))?;
                    }
                    PageSource::TempFile(src) => {
                        // 同盘 rename 免拷贝，跨盘回退 copy
                        match std::fs::rename(&src, &dst) {
                            Ok(()) => {
                                bytes_total +=
                                    std::fs::metadata(&dst).map(|m| m.len()).unwrap_or(0);
                            }
                            Err(_) => {
                                bytes_total += std::fs::copy(&src, &dst)
                                    .map_err(|e| format!("保存页面文件失败: {e}"))?;
                            }
                        }
                    }
                }
                rel_pages.push(format!("{book_id}/pages/c{ci:03}/{file_name}"));
                page_count += 1;
            }
            let ch_title = if parent.is_empty() {
                "全一册".to_string()
            } else {
                parent.rsplit('/').next().unwrap_or(&parent).to_string()
            };
            chapters.push(LocalChapter {
                id: format!("c{ci}"),
                title: ch_title,
                pages: rel_pages,
            });
        }
        if chapters.len() == 1 {
            chapters[0].title = "全一册".to_string();
        }
        let cover = chapters[0].pages[0].clone();
        let info = comic_info.as_deref().unwrap_or("");
        let series_name = meta.series.or_else(|| comic_info_tag(info, "Series"));
        let volume_no = meta
            .volume
            .or_else(|| comic_info_tag(info, "Volume"))
            .or_else(|| comic_info_tag(info, "Number"));
        let manifest = LocalBookManifest {
            id: book_id.clone(),
            title: meta
                .title
                .or_else(|| match (&series_name, &volume_no) {
                    // 同系列各卷标题带上卷号区分，不再全是同一个系列名
                    (Some(sn), Some(v)) => Some(format!("{sn} 第{v}卷")),
                    (Some(sn), None) => Some(sn.clone()),
                    _ => None,
                })
                .or_else(|| comic_info_tag(info, "Title"))
                .unwrap_or_else(|| title.trim().to_string()),
            series: series_name,
            volume: volume_no,
            author: meta
                .author
                .or_else(|| comic_info_tag(info, "Writer"))
                .or_else(|| comic_info_tag(info, "Penciller")),
            description: meta.description.or_else(|| comic_info_tag(info, "Summary")),
            tags: if !meta.tags.is_empty() {
                meta.tags
            } else {
                comic_info_tag(info, "Genre")
                    .map(|g| {
                        g.split([',', ';', '，'])
                            .map(|t| t.trim().to_string())
                            .filter(|t| !t.is_empty())
                            .collect()
                    })
                    .unwrap_or_default()
            },
            cover,
            format: format.to_string(),
            chapters,
            page_count,
            bytes: bytes_total,
            added_at: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0),
        };
        let json = serde_json::to_string(&manifest).map_err(|e| format!("生成书目失败: {e}"))?;
        std::fs::write(book_dir.join("manifest.json"), json)
            .map_err(|e| format!("保存书目失败: {e}"))?;
        Ok(manifest)
    })();
    let _ = std::fs::remove_dir_all(&dir);
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&book_dir);
    }
    result
}

#[tauri::command]
async fn local_import_finish(
    app: AppHandle,
    session: String,
    title: String,
    format: String,
) -> Result<LocalBookManifest, String> {
    tokio::task::spawn_blocking(move || local_import_finish_inner(&app, &session, &title, &format))
        .await
        .map_err(|e| format!("导入失败: {e}"))?
}

#[tauri::command]
async fn local_book_manifest(
    app: AppHandle,
    book_id: String,
) -> Result<LocalBookManifest, String> {
    if !valid_local_id(&book_id) {
        return Err("本地书不存在".to_string());
    }
    let path = local_root(&app)?.join(&book_id).join("manifest.json");
    tokio::task::spawn_blocking(move || {
        let text = std::fs::read_to_string(&path)
            .map_err(|_| "本地书文件已丢失，请重新导入".to_string())?;
        serde_json::from_str::<LocalBookManifest>(&text)
            .map_err(|_| "本地书目损坏，请重新导入".to_string())
    })
    .await
    .map_err(|e| format!("读本地书失败: {e}"))?
}

#[tauri::command]
async fn local_delete_book(app: AppHandle, book_id: String) -> Result<(), String> {
    if !valid_local_id(&book_id) {
        return Err("本地书不存在".to_string());
    }
    let root = local_root(&app)?;
    tokio::task::spawn_blocking(move || {
        let _ = std::fs::remove_dir_all(root.join(&book_id));
        // 变体缓存按 rel 哈希命名，逐个删不划算；整目录留着会越积越多，
        // 删书时顺手清掉全部变体（其余书下次打开自动重建，代价小）
        let _ = std::fs::remove_dir_all(root.join(".variants"));
    })
    .await
    .map_err(|e| format!("删除本地书失败: {e}"))?;
    Ok(())
}

fn local_rel_path(app: &AppHandle, rel: &str) -> Result<PathBuf, String> {
    let path = safe_join(&local_root(app)?, rel)?;
    if !path.is_file() {
        return Err("本地图片文件已丢失".to_string());
    }
    Ok(path)
}

/// local:// 相对路径 -> 本地绝对路径（前端 convertFileSrc 显示）。
/// max_width 给定时返回降采样变体（与在线阅读页同一套滑动优化）。
#[tauri::command]
async fn local_image_path(
    app: AppHandle,
    rel: String,
    max_width: Option<u32>,
) -> Result<String, String> {
    let original = local_rel_path(&app, &rel)?;
    let Some(max_w) = max_width.map(|w| w.clamp(320, 2048)) else {
        return Ok(original.to_string_lossy().into_owned());
    };
    let root = local_root(&app)?;
    tokio::task::spawn_blocking(move || {
        let mut hasher = Sha256::new();
        hasher.update(rel.as_bytes());
        let variant = root
            .join(".variants")
            .join(format!("{:x}.w{max_w}.jpg", hasher.finalize()));
        resize_image_file(&original.to_string_lossy(), &variant, max_w)
            .unwrap_or_else(|_| original.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| format!("读本地图片失败: {e}"))
}

/// 本地封面转 data URL（取色用，与 image_data_url 同理）。
#[tauri::command]
async fn local_image_data_url(app: AppHandle, rel: String) -> Result<String, String> {
    let path = local_rel_path(&app, &rel)?;
    tokio::task::spawn_blocking(move || {
        let bytes = std::fs::read(&path).map_err(|e| format!("读本地图片失败: {e}"))?;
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
    .map_err(|e| format!("读本地图片失败: {e}"))?
}

/// 长按保存本地页：复制到下载目录（逻辑与 save_image_file 的落盘段一致）。
#[tauri::command]
async fn local_save_image(
    app: AppHandle,
    rel: String,
    filename: String,
) -> Result<String, String> {
    let src = local_rel_path(&app, &rel)?;
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("jpg")
        .to_string();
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
    let base = if base.is_empty() { "manga-page" } else { base }.to_string();
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(d) = app.path().download_dir() {
        candidates.push(d);
    }
    if let Ok(d) = app.path().app_data_dir() {
        candidates.push(d.join("saved-images"));
    }
    tokio::task::spawn_blocking(move || {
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
            match std::fs::copy(&src, &path) {
                Ok(_) => return Ok(path.to_string_lossy().into_owned()),
                Err(e) => last_err = format!("保存失败 {}: {e}", path.display()),
            }
        }
        Err(last_err)
    })
    .await
    .map_err(|e| format!("保存失败: {e}"))?
}


/// CBZ 导出的一页：图片 URL + 防盗链请求头（与下载记录一致）。
#[derive(Deserialize)]
struct ExportPage {
    url: String,
    #[serde(default)]
    headers: serde_json::Value,
    /// 条带解扰条数（源声明）：>1 时打包前重排，CBZ 里不是乱序图
    #[serde(default)]
    descramble_num: Option<u32>,
}

/// 按魔数给打包图片定扩展名（缓存文件名后缀可能不准，以内容为准）。
fn image_ext_by_magic(b: &[u8]) -> &'static str {
    if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "jpg"
    } else if b.starts_with(&[0x89, b'P', b'N', b'G']) {
        "png"
    } else if b.starts_with(b"GIF8") {
        "gif"
    } else if b.starts_with(b"BM") {
        "bmp"
    } else if b.len() >= 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        "webp"
    } else if b.len() >= 12 && &b[4..8] == b"ftyp" {
        "avif"
    } else {
        "jpg"
    }
}

/// 已下载章节导出 CBZ：逐页确保原图在缓存（缺页补抓），
/// 按页序 store 打包 + ComicInfo.xml，落下载目录
/// （写不了回退应用数据目录 exports/），返回实际路径。
#[tauri::command]
async fn export_cbz(
    app: AppHandle,
    filename: String,
    comic_info: Option<String>,
    pages: Vec<ExportPage>,
) -> Result<String, String> {
    if pages.is_empty() {
        return Err("这一话没有已下载的页面".to_string());
    }
    if pages.len() > 5000 {
        return Err("页数过多，无法导出".to_string());
    }
    // 先逐页拿到缓存原图路径（串行，避免源站限流；已下载的直接命中）
    let mut cached: Vec<(PathBuf, Option<u32>)> = Vec::with_capacity(pages.len());
    for (i, page) in pages.into_iter().enumerate() {
        let path = cache_original_image(&app, &page.url, page.headers)
            .await
            .map_err(|e| format!("第 {} 页取图失败: {e}", i + 1))?;
        cached.push((PathBuf::from(path), page.descramble_num));
    }
    // 文件名只取最后一段并清洗，防路径穿越；中文书名保留
    let raw_name = filename
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("manga-chapter.cbz");
    let safe_name: String = raw_name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '-' | '_' | ' ' | '.') || (c as u32) > 0x2e7f {
                c
            } else {
                '_'
            }
        })
        .collect();
    let safe_name = safe_name.trim().trim_matches('.').to_string();
    let safe_name = if safe_name.is_empty() {
        "manga-chapter.cbz".to_string()
    } else if safe_name.to_ascii_lowercase().ends_with(".cbz") {
        safe_name
    } else {
        format!("{safe_name}.cbz")
    };
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(d) = app.path().download_dir() {
        candidates.push(d);
    }
    if let Ok(d) = app.path().app_data_dir() {
        candidates.push(d.join("exports"));
    }
    tokio::task::spawn_blocking(move || {
        use std::io::Write;
        let mut last_err = String::from("拿不到可写目录");
        for dir in candidates {
            if let Err(e) = std::fs::create_dir_all(&dir) {
                last_err = format!("创建目录失败 {}: {e}", dir.display());
                continue;
            }
            let mut path = dir.join(&safe_name);
            if path.exists() {
                let ts = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                let stem = safe_name.trim_end_matches(".cbz");
                path = dir.join(format!("{stem}-{ts}.cbz"));
            }
            // 先写临时文件再改名，失败不留半截 CBZ
            let tmp = path.with_extension(format!(
                "part-{}-{}",
                std::process::id(),
                TMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            ));
            let write_result = (|| -> Result<(), String> {
                let file = std::fs::File::create(&tmp)
                    .map_err(|e| format!("创建文件失败: {e}"))?;
                let mut zip = zip::ZipWriter::new(file);
                let options = zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Stored);
                if let Some(xml) = &comic_info {
                    zip.start_file("ComicInfo.xml", options)
                        .map_err(|e| format!("打包失败: {e}"))?;
                    zip.write_all(xml.as_bytes())
                        .map_err(|e| format!("打包失败: {e}"))?;
                }
                let width = cached.len().to_string().len().max(4);
                for (i, (src, descramble_num)) in cached.iter().enumerate() {
                    let raw = std::fs::read(src)
                        .map_err(|e| format!("读第 {} 页失败: {e}", i + 1))?;
                    let bytes = match descramble_num {
                        Some(num) if *num > 1 => descramble_image_bytes(&raw, *num)
                            .map_err(|e| format!("第 {} 页解扰失败: {e}", i + 1))?,
                        _ => raw,
                    };
                    let name = format!(
                        "{:0width$}.{}",
                        i + 1,
                        image_ext_by_magic(&bytes),
                        width = width
                    );
                    zip.start_file(name, options)
                        .map_err(|e| format!("打包失败: {e}"))?;
                    zip.write_all(&bytes)
                        .map_err(|e| format!("打包失败: {e}"))?;
                }
                zip.finish().map_err(|e| format!("打包失败: {e}"))?;
                Ok(())
            })();
            match write_result.and_then(|()| {
                std::fs::rename(&tmp, &path).map_err(|e| format!("落盘失败: {e}"))
            }) {
                Ok(()) => return Ok(path.to_string_lossy().into_owned()),
                Err(e) => {
                    let _ = std::fs::remove_file(&tmp);
                    last_err = format!("导出失败 {}: {e}", path.display());
                }
            }
        }
        Err(last_err)
    })
    .await
    .map_err(|e| format!("导出 CBZ 失败: {e}"))?
}


/* ---------- App 内更新：下载 APK（安装交给 apk-installer 插件） ---------- */

/// 更新包只下本仓库滚动 Release 的固定直链，白名单写死，
/// 前端传什么 URL 都不接受，避免被源插件/网页内容诱导装任意 APK。
const UPDATE_APK_URL: &str =
    "https://github.com/aaa0820/yomari/releases/download/latest/yomari-arm64.apk";
/// GitHub 下载重定向落点域名（初始地址已白名单，这里再核最终落点）
const UPDATE_REDIRECT_HOSTS: &[&str] = &[
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
];

static UPDATE_DOWNLOAD_CANCEL: AtomicBool = AtomicBool::new(false);
static UPDATE_DOWNLOADING: AtomicBool = AtomicBool::new(false);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct UpdateProgress {
    downloaded: u64,
    total: u64,
    percent: u32,
}

#[tauri::command]
fn cancel_update_download() {
    UPDATE_DOWNLOAD_CANCEL.store(true, Ordering::SeqCst);
}

/// 流式下载更新 APK 到应用缓存 update/，进度经 app-update-progress 事件回传，
/// 可取消；下完校验大小（与 Release 资产 size 对照）、ZIP 魔数，
/// 前端给了 sha256 digest 时再校验哈希。返回本地路径给安装插件。
#[tauri::command]
async fn download_update_apk(
    app: AppHandle,
    expected_size: Option<u64>,
    expected_sha256: Option<String>,
) -> Result<String, String> {
    if UPDATE_DOWNLOADING.swap(true, Ordering::SeqCst) {
        return Err("更新包正在下载中".to_string());
    }
    struct Guard;
    impl Drop for Guard {
        fn drop(&mut self) {
            UPDATE_DOWNLOADING.store(false, Ordering::SeqCst);
        }
    }
    let _guard = Guard;
    UPDATE_DOWNLOAD_CANCEL.store(false, Ordering::SeqCst);

    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("拿不到缓存目录: {e}"))?
        .join("update");
    std::fs::create_dir_all(&dir).map_err(|e| format!("建更新目录失败: {e}"))?;
    let part = dir.join("manga-reader-update.apk.part");
    let dest = dir.join("manga-reader-update.apk");

    // 下载专用 client：不设总超时（11MB 在慢网下可能超过通用 client 的 30 秒），
    // 只设连接超时；读超时靠前端取消 + 系统网络错误兜底。
    let dl_client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("建下载连接失败: {e}"))?;
    let mut resp = dl_client
        .get(UPDATE_APK_URL)
        .send()
        .await
        .map_err(|e| format!("下载更新包失败：{}", network_error(UPDATE_APK_URL, &e)))?;
    if !resp.status().is_success() {
        return Err(format!(
            "下载更新包失败：GitHub 返回 HTTP {}，稍后再试",
            resp.status().as_u16()
        ));
    }
    let final_host = resp.url().host_str().unwrap_or("").to_string();
    if !UPDATE_REDIRECT_HOSTS.contains(&final_host.as_str()) {
        return Err(format!("下载地址异常（落到 {final_host}），已停止"));
    }
    let total = resp.content_length().unwrap_or(expected_size.unwrap_or(0));

    let result = async {
        use std::io::Write;
        let mut file = std::fs::File::create(&part)
            .map_err(|e| format!("写更新包失败: {e}"))?;
        let mut hasher = Sha256::new();
        let mut downloaded: u64 = 0;
        let mut head: Vec<u8> = Vec::new();
        let mut last_emit = std::time::Instant::now();
        let _ = app.emit(
            "app-update-progress",
            UpdateProgress { downloaded: 0, total, percent: 0 },
        );
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| format!("下载中断：{}", network_error(UPDATE_APK_URL, &e)))?
        {
            if UPDATE_DOWNLOAD_CANCEL.load(Ordering::SeqCst) {
                return Err("已取消下载".to_string());
            }
            if head.len() < 4 {
                head.extend_from_slice(&chunk[..chunk.len().min(4 - head.len())]);
            }
            hasher.update(&chunk);
            file.write_all(&chunk)
                .map_err(|e| format!("写更新包失败: {e}"))?;
            downloaded += chunk.len() as u64;
            if last_emit.elapsed() >= Duration::from_millis(120) {
                last_emit = std::time::Instant::now();
                let percent = if total > 0 {
                    ((downloaded * 100) / total).min(100) as u32
                } else {
                    0
                };
                let _ = app.emit(
                    "app-update-progress",
                    UpdateProgress { downloaded, total, percent },
                );
            }
        }
        file.flush().map_err(|e| format!("写更新包失败: {e}"))?;
        drop(file);
        if downloaded == 0 {
            return Err("下载到的更新包是空的，请重试".to_string());
        }
        if let Some(expected) = expected_size {
            if expected > 0 && downloaded != expected {
                return Err(format!(
                    "更新包大小对不上（下到 {downloaded} 字节，应为 {expected}），请重试"
                ));
            }
        }
        // APK 本质是 ZIP：魔数 PK\x03\x04，不对多半下到了错误页
        if head.len() < 4 || &head[..4] != b"PK\x03\x04" {
            return Err("下载到的不是安装包（文件头不对），请重试".to_string());
        }
        if let Some(expected) = expected_sha256.as_deref() {
            let expected = expected.trim().trim_start_matches("sha256:").to_ascii_lowercase();
            if !expected.is_empty() {
                let actual = format!("{:x}", hasher.finalize());
                if actual != expected {
                    return Err("更新包校验失败（哈希对不上），已丢弃，请重试".to_string());
                }
            }
        }
        std::fs::rename(&part, &dest).map_err(|e| format!("保存更新包失败: {e}"))?;
        let _ = app.emit(
            "app-update-progress",
            UpdateProgress { downloaded, total: total.max(downloaded), percent: 100 },
        );
        Ok::<String, String>(dest.to_string_lossy().into_owned())
    }
    .await;
    if result.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    result
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_apk_installer::init())
        .invoke_handler(tauri::generate_handler![http_get, http_request, cache_image, cache_stats, clear_image_cache, trim_image_cache, export_backup_file, save_image_file, save_binary_file, image_data_url, fetch_bytes_base64, store_cached_image, local_import_begin, local_import_chunk, local_import_cancel, local_import_finish, local_book_manifest, local_delete_book, local_image_path, local_image_data_url, local_save_image, export_cbz, download_update_apk, cancel_update_download])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
