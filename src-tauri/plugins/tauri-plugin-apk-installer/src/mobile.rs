use serde::de::DeserializeOwned;
use tauri::{
    plugin::{PluginApi, PluginHandle},
    AppHandle, Runtime,
};

use crate::models::*;

pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> crate::Result<ApkInstaller<R>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin(
        "io.github.aaa0820.apkinstaller",
        "ApkInstallerPlugin",
    )?;
    #[cfg(not(target_os = "android"))]
    let handle = {
        let _ = api;
        return Err(crate::Error::Message("应用内安装只支持安卓".to_string()));
    };
    Ok(ApkInstaller(handle))
}

/// Access to the apk-installer APIs.
pub struct ApkInstaller<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> ApkInstaller<R> {
    pub fn install_apk(&self, payload: InstallRequest) -> crate::Result<InstallResponse> {
        self.0.run_mobile_plugin("installApk", payload).map_err(Into::into)
    }

    pub fn set_immersive(&self, payload: ImmersiveRequest) -> crate::Result<()> {
        self.0
            .run_mobile_plugin::<()>("setImmersive", payload)
            .map_err(Into::into)
    }

    pub fn tts_engines(&self) -> crate::Result<TtsEnginesResponse> {
        self.0.run_mobile_plugin("ttsEngines", ()).map_err(Into::into)
    }

    pub fn tts_init(&self, payload: TtsInitRequest) -> crate::Result<TtsVoicesResponse> {
        self.0.run_mobile_plugin("ttsInit", payload).map_err(Into::into)
    }

    pub fn tts_voices(&self) -> crate::Result<TtsVoicesResponse> {
        self.0.run_mobile_plugin("ttsVoices", ()).map_err(Into::into)
    }

    pub fn tts_speak(&self, payload: TtsSpeakRequest) -> crate::Result<()> {
        self.0
            .run_mobile_plugin::<()>("ttsSpeak", payload)
            .map_err(Into::into)
    }

    pub fn tts_stop(&self) -> crate::Result<()> {
        self.0
            .run_mobile_plugin::<()>("ttsStop", ())
            .map_err(Into::into)
    }

    pub fn set_keep_awake(&self, payload: KeepAwakeRequest) -> crate::Result<()> {
        self.0.run_mobile_plugin::<()>("setKeepAwake", payload).map_err(Into::into)
    }

    pub fn set_orientation(&self, payload: OrientationRequest) -> crate::Result<()> {
        self.0.run_mobile_plugin::<()>("setOrientation", payload).map_err(Into::into)
    }

    pub fn set_volume_keys(&self, payload: VolumeKeysRequest) -> crate::Result<()> {
        self.0.run_mobile_plugin::<()>("setVolumeKeys", payload).map_err(Into::into)
    }

    pub fn network_info(&self) -> crate::Result<NetworkInfoResponse> {
        self.0.run_mobile_plugin("networkInfo", ()).map_err(Into::into)
    }

    pub fn web_login_open(&self, payload: WebLoginRequest) -> crate::Result<WebLoginResponse> {
        self.0.run_mobile_plugin("webLoginOpen", payload).map_err(Into::into)
    }

    pub fn web_cookies_clear(&self, payload: WebCookiesRequest) -> crate::Result<()> {
        self.0.run_mobile_plugin::<()>("webCookiesClear", payload).map_err(Into::into)
    }

    pub fn tts_configure(&self, payload: TtsConfigureRequest) -> crate::Result<TtsConfigureResponse> {
        self.0.run_mobile_plugin("ttsConfigure", payload).map_err(Into::into)
    }

    pub fn tts_request_phone_permission(&self) -> crate::Result<TtsConfigureResponse> {
        self.0.run_mobile_plugin("ttsRequestPhonePermission", ()).map_err(Into::into)
    }

    pub fn tts_floating(&self, payload: TtsFloatingRequest) -> crate::Result<TtsFloatingResponse> {
        self.0.run_mobile_plugin("ttsFloating", payload).map_err(Into::into)
    }

    pub fn open_overlay_settings(&self) -> crate::Result<()> {
        self.0.run_mobile_plugin::<()>("openOverlaySettings", ()).map_err(Into::into)
    }

    pub fn open_tts_settings(&self) -> crate::Result<()> {
        self.0.run_mobile_plugin::<()>("openTtsSettings", ()).map_err(Into::into)
    }

    pub fn tts_audio_play(&self, payload: TtsAudioPlayRequest) -> crate::Result<()> {
        self.0.run_mobile_plugin::<()>("ttsAudioPlay", payload).map_err(Into::into)
    }

    pub fn tts_audio_prefetch(&self, payload: TtsAudioPlayRequest) -> crate::Result<()> {
        self.0.run_mobile_plugin::<()>("ttsAudioPrefetch", payload).map_err(Into::into)
    }

    pub fn tts_audio_pause(&self) -> crate::Result<()> {
        self.0.run_mobile_plugin::<()>("ttsAudioPause", ()).map_err(Into::into)
    }

    pub fn tts_audio_resume(&self) -> crate::Result<()> {
        self.0.run_mobile_plugin::<()>("ttsAudioResume", ()).map_err(Into::into)
    }

    pub fn tts_audio_stop(&self) -> crate::Result<()> {
        self.0.run_mobile_plugin::<()>("ttsAudioStop", ()).map_err(Into::into)
    }


    pub fn curl_prepare(&self, payload: CurlPrepareRequest) -> crate::Result<CurlPrepareResponse> {
        self.0.run_mobile_plugin("curlPrepare", payload).map_err(Into::into)
    }

    pub fn curl_begin(&self, payload: CurlBeginRequest) -> crate::Result<CurlResultResponse> {
        self.0.run_mobile_plugin("curlBegin", payload).map_err(Into::into)
    }

    pub fn curl_move(&self, payload: CurlMoveRequest) -> crate::Result<()> {
        self.0.run_mobile_plugin::<()>("curlMove", payload).map_err(Into::into)
    }

    pub fn curl_end(&self, payload: CurlEndRequest) -> crate::Result<CurlResultResponse> {
        self.0.run_mobile_plugin("curlEnd", payload).map_err(Into::into)
    }

    pub fn curl_dismiss(&self) -> crate::Result<()> {
        self.0.run_mobile_plugin::<()>("curlDismiss", ()).map_err(Into::into)
    }

    pub fn curl_cancel(&self) -> crate::Result<()> {
        self.0.run_mobile_plugin::<()>("curlCancel", ()).map_err(Into::into)
    }

    pub fn open_install_settings(&self) -> crate::Result<()> {
        self.0
            .run_mobile_plugin::<()>("openInstallSettings", ())
            .map_err(Into::into)
    }
}
