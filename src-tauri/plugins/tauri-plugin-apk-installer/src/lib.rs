use tauri::{
    plugin::{Builder, TauriPlugin},
    Manager, Runtime,
};

pub use models::*;

#[cfg(desktop)]
mod desktop;
#[cfg(mobile)]
mod mobile;

mod commands;
mod error;
mod models;

pub use error::{Error, Result};

#[cfg(desktop)]
use desktop::ApkInstaller;
#[cfg(mobile)]
use mobile::ApkInstaller;

/// Extensions to [`tauri::App`], [`tauri::AppHandle`] and [`tauri::Window`]
/// to access the apk-installer APIs.
pub trait ApkInstallerExt<R: Runtime> {
    fn apk_installer(&self) -> &ApkInstaller<R>;
}

impl<R: Runtime, T: Manager<R>> crate::ApkInstallerExt<R> for T {
    fn apk_installer(&self) -> &ApkInstaller<R> {
        self.state::<ApkInstaller<R>>().inner()
    }
}

/// Initializes the plugin.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("apk-installer")
        .invoke_handler(tauri::generate_handler![
            commands::install_apk,
            commands::open_install_settings,
            commands::set_immersive,
            commands::tts_engines,
            commands::tts_init,
            commands::tts_voices,
            commands::tts_speak,
            commands::tts_stop,
            commands::set_keep_awake,
            commands::set_orientation,
            commands::set_volume_keys,
            commands::network_info,
            commands::tts_configure,
            commands::tts_request_phone_permission,
            commands::tts_floating,
            commands::open_overlay_settings,
            commands::open_tts_settings,
            commands::tts_audio_play,
            commands::tts_audio_prefetch,
            commands::tts_audio_pause,
            commands::tts_audio_resume,
            commands::tts_audio_stop,
            commands::web_login_open,
            commands::web_cookies_clear,
            commands::curl_prepare,
            commands::curl_begin,
            commands::curl_move,
            commands::curl_end,
            commands::curl_dismiss,
            commands::curl_cancel
        ])
        .setup(|app, api| {
            #[cfg(mobile)]
            let apk_installer = mobile::init(app, api)?;
            #[cfg(desktop)]
            let apk_installer = desktop::init(app, api)?;
            app.manage(apk_installer);
            Ok(())
        })
        .build()
}
