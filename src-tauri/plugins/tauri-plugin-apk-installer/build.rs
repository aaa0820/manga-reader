const COMMANDS: &[&str] = &["install_apk", "open_install_settings", "set_immersive", "tts_engines", "tts_init", "tts_voices", "tts_speak", "tts_stop", "set_keep_awake", "set_orientation", "set_volume_keys", "network_info", "register_listener", "remove_listener", "tts_configure", "tts_request_phone_permission", "tts_floating", "open_overlay_settings", "open_tts_settings", "tts_audio_play", "tts_audio_prefetch", "tts_audio_pause", "tts_audio_resume", "tts_audio_stop", "web_login_open", "web_cookies_clear", "curl_prepare", "curl_begin", "curl_move", "curl_end", "curl_dismiss", "curl_cancel"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .build();
}
