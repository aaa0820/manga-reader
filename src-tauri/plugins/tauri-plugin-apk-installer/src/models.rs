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
    pub rate: f32,
    pub pitch: f32,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsSpeakRequest {
    pub text: String,
    pub utterance_id: String,
    pub voice: Option<String>,
    pub rate: f32,
    pub pitch: f32,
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

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkInfoResponse {
    pub connected: bool,
    pub wifi: bool,
    pub metered: bool,
}
