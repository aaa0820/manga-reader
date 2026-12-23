use serde::{Deserialize, Serialize};
use std::collections::HashMap;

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
    /// 旧字段保留兼容，原生侧忽略（WebView 用设备一致 UA，桌面 UA
    /// 塞进安卓 WebView 会让 CF 验证循环）
    #[serde(default)]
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
    /// WebView 实际 UA，cf_clearance 绑它，前端保存后覆盖请求 UA
    #[serde(default)]
    pub user_agent: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebCookiesRequest {
    pub url: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebFetchRequest {
    pub method: String,
    pub url: String,
    pub headers: HashMap<String, String>,
    pub body: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebFetchResponse {
    pub status: u16,
    pub body: String,
    pub headers: HashMap<String, String>,
}
