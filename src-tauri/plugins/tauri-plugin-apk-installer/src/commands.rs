use tauri::{command, AppHandle, Runtime};

use crate::models::*;
use crate::ApkInstallerExt;
use crate::Result;

#[command]
pub(crate) async fn install_apk<R: Runtime>(
    app: AppHandle<R>,
    payload: InstallRequest,
) -> Result<InstallResponse> {
    app.apk_installer().install_apk(payload)
}

#[command]
pub(crate) async fn open_install_settings<R: Runtime>(app: AppHandle<R>) -> Result<()> {
    app.apk_installer().open_install_settings()
}

#[command]
pub(crate) async fn set_immersive<R: Runtime>(
    app: AppHandle<R>,
    payload: ImmersiveRequest,
) -> Result<()> {
    app.apk_installer().set_immersive(payload)
}

#[command]
pub(crate) async fn tts_engines<R: Runtime>(app: AppHandle<R>) -> Result<TtsEnginesResponse> {
    app.apk_installer().tts_engines()
}

#[command]
pub(crate) async fn tts_init<R: Runtime>(
    app: AppHandle<R>,
    payload: TtsInitRequest,
) -> Result<TtsVoicesResponse> {
    app.apk_installer().tts_init(payload)
}

#[command]
pub(crate) async fn tts_voices<R: Runtime>(app: AppHandle<R>) -> Result<TtsVoicesResponse> {
    app.apk_installer().tts_voices()
}

#[command]
pub(crate) async fn tts_speak<R: Runtime>(
    app: AppHandle<R>,
    payload: TtsSpeakRequest,
) -> Result<()> {
    app.apk_installer().tts_speak(payload)
}

#[command]
pub(crate) async fn tts_stop<R: Runtime>(app: AppHandle<R>) -> Result<()> {
    app.apk_installer().tts_stop()
}

#[command]
pub(crate) async fn set_keep_awake<R: Runtime>(
    app: AppHandle<R>,
    payload: KeepAwakeRequest,
) -> Result<()> {
    app.apk_installer().set_keep_awake(payload)
}

#[command]
pub(crate) async fn set_orientation<R: Runtime>(
    app: AppHandle<R>,
    payload: OrientationRequest,
) -> Result<()> {
    app.apk_installer().set_orientation(payload)
}

#[command]
pub(crate) async fn set_volume_keys<R: Runtime>(
    app: AppHandle<R>,
    payload: VolumeKeysRequest,
) -> Result<()> {
    app.apk_installer().set_volume_keys(payload)
}

#[command]
pub(crate) async fn tts_configure<R: Runtime>(
    app: AppHandle<R>,
    payload: TtsConfigureRequest,
) -> Result<TtsConfigureResponse> {
    app.apk_installer().tts_configure(payload)
}

#[command]
pub(crate) async fn tts_request_phone_permission<R: Runtime>(
    app: AppHandle<R>,
) -> Result<TtsConfigureResponse> {
    app.apk_installer().tts_request_phone_permission()
}

#[command]
pub(crate) async fn tts_floating<R: Runtime>(
    app: AppHandle<R>,
    payload: TtsFloatingRequest,
) -> Result<TtsFloatingResponse> {
    app.apk_installer().tts_floating(payload)
}

#[command]
pub(crate) async fn open_overlay_settings<R: Runtime>(app: AppHandle<R>) -> Result<()> {
    app.apk_installer().open_overlay_settings()
}

#[command]
pub(crate) async fn open_tts_settings<R: Runtime>(app: AppHandle<R>) -> Result<()> {
    app.apk_installer().open_tts_settings()
}

#[command]
pub(crate) async fn network_info<R: Runtime>(
    app: AppHandle<R>,
) -> Result<NetworkInfoResponse> {
    app.apk_installer().network_info()
}

#[command]
pub(crate) async fn tts_audio_play<R: Runtime>(
    app: AppHandle<R>,
    payload: TtsAudioPlayRequest,
) -> Result<()> {
    app.apk_installer().tts_audio_play(payload)
}

#[command]
pub(crate) async fn tts_audio_prefetch<R: Runtime>(
    app: AppHandle<R>,
    payload: TtsAudioPlayRequest,
) -> Result<()> {
    app.apk_installer().tts_audio_prefetch(payload)
}

#[command]
pub(crate) async fn tts_audio_pause<R: Runtime>(app: AppHandle<R>) -> Result<()> {
    app.apk_installer().tts_audio_pause()
}

#[command]
pub(crate) async fn tts_audio_resume<R: Runtime>(app: AppHandle<R>) -> Result<()> {
    app.apk_installer().tts_audio_resume()
}

#[command]
pub(crate) async fn tts_audio_stop<R: Runtime>(app: AppHandle<R>) -> Result<()> {
    app.apk_installer().tts_audio_stop()
}

#[command]
pub(crate) async fn web_login_open<R: Runtime>(
    app: AppHandle<R>,
    payload: WebLoginRequest,
) -> Result<WebLoginResponse> {
    app.apk_installer().web_login_open(payload)
}

#[command]
pub(crate) async fn web_cookies_clear<R: Runtime>(
    app: AppHandle<R>,
    payload: WebCookiesRequest,
) -> Result<()> {
    app.apk_installer().web_cookies_clear(payload)
}

#[command]
pub(crate) async fn curl_prepare<R: Runtime>(
    app: AppHandle<R>,
    payload: CurlPrepareRequest,
) -> Result<CurlPrepareResponse> {
    app.apk_installer().curl_prepare(payload)
}

#[command]
pub(crate) async fn curl_begin<R: Runtime>(
    app: AppHandle<R>,
    payload: CurlBeginRequest,
) -> Result<CurlResultResponse> {
    app.apk_installer().curl_begin(payload)
}

#[command]
pub(crate) async fn curl_move<R: Runtime>(
    app: AppHandle<R>,
    payload: CurlMoveRequest,
) -> Result<()> {
    app.apk_installer().curl_move(payload)
}

#[command]
pub(crate) async fn curl_end<R: Runtime>(
    app: AppHandle<R>,
    payload: CurlEndRequest,
) -> Result<CurlResultResponse> {
    app.apk_installer().curl_end(payload)
}

#[command]
pub(crate) async fn curl_dismiss<R: Runtime>(app: AppHandle<R>) -> Result<()> {
    app.apk_installer().curl_dismiss()
}

#[command]
pub(crate) async fn curl_cancel<R: Runtime>(app: AppHandle<R>) -> Result<()> {
    app.apk_installer().curl_cancel()
}
