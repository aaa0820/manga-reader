use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallRequest {
    /// 已下载校验过的 APK 本地路径（应用缓存 update/ 目录下）
    pub path: String,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallResponse {
    /// installer_opened：已调起系统安装器；need_permission：还没允许安装未知应用
    pub status: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImmersiveRequest {
    /// 隐藏状态栏（沉浸式阅读）
    pub hide_status: bool,
    /// 隐藏导航栏（沉浸式阅读）
    pub hide_nav: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsEngineInfo {
    pub name: String,
    pub label: String,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsEnginesResponse {
    pub engines: Vec<TtsEngineInfo>,
    pub default_engine: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsVoiceInfo {
    pub name: String,
    pub locale: String,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsVoicesResponse {
    pub voices: Vec<TtsVoiceInfo>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsInitRequest {
    pub engine: Option<String>,
    pub voice: Option<String>,
    /// None=跟随系统语速（Legado ttsFollowSys 默认开，不覆盖）
    pub rate: Option<f32>,
    pub pitch: Option<f32>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsSpeakRequest {
    pub text: String,
    pub utterance_id: String,
    pub voice: Option<String>,
    pub rate: Option<f32>,
    pub pitch: Option<f32>,
}

/// 在线朗读引擎播放（Legado HttpTTS：前端按规则拼请求，原生下载/流式播放音频）
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsAudioPlayRequest {
    pub url: String,
    pub method: Option<String>,
    pub body: Option<String>,
    /// 请求头 JSON 对象字符串
    pub headers: Option<String>,
    pub utterance_id: String,
    /// 流式播放（边下边播）；关=整段下完再播
    pub stream: bool,
    pub content_type: Option<String>,
    pub rate: Option<f32>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeepAwakeRequest {
    pub enabled: bool,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrientationRequest {
    /// auto / portrait / landscape
    pub mode: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeKeysRequest {
    pub enabled: bool,
}

/// 朗读设置（照 Legado 朗读设置页）
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsConfigureRequest {
    pub ignore_audio_focus: bool,
    pub pause_on_call: bool,
    pub wake_lock: bool,
    pub media_buttons: bool,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsConfigureResponse {
    /// 已授予读取手机状态权限（来电暂停可用）
    pub phone_permission: bool,
    /// 已授予悬浮窗权限
    pub overlay_permission: bool,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsFloatingRequest {
    pub enabled: bool,
    pub playing: bool,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsFloatingResponse {
    /// shown / hidden / need_permission
    pub status: String,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkInfoResponse {
    pub connected: bool,
    pub wifi: bool,
    pub metered: bool,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebLoginRequest {
    /// 源站登录/验证页地址
    pub url: String,
    /// 与书源请求一致的 UA（cf_clearance 绑 UA，空 = WebView 默认）
    pub user_agent: String,
    pub title: String,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebLoginResponse {
    pub cancelled: bool,
    pub url: Option<String>,
    /// "k=v; k2=v2" 形式，含 cf_clearance
    pub cookies: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebCookiesRequest {
    pub url: String,
}

/// 原生仿真翻页：前端整页位图（dataURL）预送缓存
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurlPage {
    pub key: String,
    pub data: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurlPrepareRequest {
    pub pages: Vec<CurlPage>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurlPrepareResponse {
    pub keys: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurlBeginRequest {
    pub front_key: String,
    pub under_key: String,
    pub dir: i32,
    pub corner_top: bool,
    pub rect_left: f32,
    pub rect_w: f32,
    pub rect_h: f32,
    pub css_w: f32,
    pub bg_color: String,
    /// tap 点按整动画 / drag 跟手（move 转发 + end 收尾）
    pub mode: String,
    pub duration_ms: u32,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurlResultResponse {
    pub ok: bool,
    /// commit / cancel / fallback（原生不可用，前端走 canvas 版）
    pub result: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurlMoveRequest {
    pub dx: f32,
    pub dy: f32,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurlEndRequest {
    pub commit: bool,
    pub duration_ms: u32,
}
