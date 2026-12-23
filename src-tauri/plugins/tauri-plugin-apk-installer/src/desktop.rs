use serde::de::DeserializeOwned;
use tauri::{plugin::PluginApi, AppHandle, Runtime};

use crate::models::*;

pub fn init<R: Runtime, C: DeserializeOwned>(
    app: &AppHandle<R>,
    _api: PluginApi<R, C>,
) -> crate::Result<ApkInstaller<R>> {
    Ok(ApkInstaller(app.clone()))
}

/// Access to the apk-installer APIs.
pub struct ApkInstaller<R: Runtime>(AppHandle<R>);

impl<R: Runtime> ApkInstaller<R> {
    pub fn install_apk(&self, _payload: InstallRequest) -> crate::Result<InstallResponse> {
        let _ = &self.0;
        Err(crate::Error::Message("应用内安装只支持安卓".to_string()))
    }

    pub fn set_immersive(&self, _payload: ImmersiveRequest) -> crate::Result<()> {
        // 桌面端没有系统栏概念，静默无操作（前端只在安卓调用）
        Ok(())
    }

    pub fn tts_engines(&self) -> crate::Result<TtsEnginesResponse> {
        Ok(TtsEnginesResponse::default())
    }

    pub fn tts_init(&self, _payload: TtsInitRequest) -> crate::Result<TtsVoicesResponse> {
        Err(crate::Error::Message("原生朗读只支持安卓".to_string()))
    }

    pub fn tts_voices(&self) -> crate::Result<TtsVoicesResponse> {
        Ok(TtsVoicesResponse::default())
    }

    pub fn tts_speak(&self, _payload: TtsSpeakRequest) -> crate::Result<()> {
        Err(crate::Error::Message("原生朗读只支持安卓".to_string()))
    }

    pub fn tts_stop(&self) -> crate::Result<()> {
        Ok(())
    }

    pub fn set_keep_awake(&self, _payload: KeepAwakeRequest) -> crate::Result<()> {
        Ok(())
    }

    pub fn set_orientation(&self, _payload: OrientationRequest) -> crate::Result<()> {
        Ok(())
    }

    pub fn set_volume_keys(&self, _payload: VolumeKeysRequest) -> crate::Result<()> {
        Ok(())
    }

    pub fn network_info(&self) -> crate::Result<NetworkInfoResponse> {
        Ok(NetworkInfoResponse { connected: true, wifi: true, metered: false })
    }

    pub fn web_login_open(&self, _payload: WebLoginRequest) -> crate::Result<WebLoginResponse> {
        Ok(WebLoginResponse { cancelled: true, url: None, cookies: String::new() })
    }

    pub fn web_cookies_clear(&self, _payload: WebCookiesRequest) -> crate::Result<()> {
        Ok(())
    }

    pub fn tts_configure(&self, _payload: TtsConfigureRequest) -> crate::Result<TtsConfigureResponse> {
        Ok(TtsConfigureResponse::default())
    }

    pub fn tts_request_phone_permission(&self) -> crate::Result<TtsConfigureResponse> {
        Ok(TtsConfigureResponse::default())
    }

    pub fn tts_floating(&self, _payload: TtsFloatingRequest) -> crate::Result<TtsFloatingResponse> {
        Ok(TtsFloatingResponse { status: "hidden".to_string() })
    }

    pub fn open_overlay_settings(&self) -> crate::Result<()> { Ok(()) }

    pub fn open_tts_settings(&self) -> crate::Result<()> {
        Err(crate::Error::Message("系统 TTS 设置只支持安卓".to_string()))
    }

    pub fn tts_audio_play(&self, _payload: TtsAudioPlayRequest) -> crate::Result<()> {
        Err(crate::Error::Message("在线朗读只支持安卓".to_string()))
    }

    pub fn tts_audio_prefetch(&self, _payload: TtsAudioPlayRequest) -> crate::Result<()> {
        Ok(())
    }

    pub fn tts_audio_pause(&self) -> crate::Result<()> { Ok(()) }

    pub fn tts_audio_resume(&self) -> crate::Result<()> { Ok(()) }

    pub fn tts_audio_stop(&self) -> crate::Result<()> { Ok(()) }


    pub fn curl_prepare(&self, _payload: CurlPrepareRequest) -> crate::Result<CurlPrepareResponse> {
        Ok(CurlPrepareResponse::default())
    }

    pub fn curl_begin(&self, _payload: CurlBeginRequest) -> crate::Result<CurlResultResponse> {
        Ok(CurlResultResponse { ok: false, result: Some("fallback".to_string()) })
    }

    pub fn curl_move(&self, _payload: CurlMoveRequest) -> crate::Result<()> { Ok(()) }

    pub fn curl_end(&self, _payload: CurlEndRequest) -> crate::Result<CurlResultResponse> {
        Ok(CurlResultResponse { ok: false, result: Some("fallback".to_string()) })
    }

    pub fn curl_dismiss(&self) -> crate::Result<()> { Ok(()) }

    pub fn curl_cancel(&self) -> crate::Result<()> { Ok(()) }

    pub fn open_install_settings(&self) -> crate::Result<()> {
        Err(crate::Error::Message("应用内安装只支持安卓".to_string()))
    }
}
