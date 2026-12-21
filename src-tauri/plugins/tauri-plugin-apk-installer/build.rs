const COMMANDS: &[&str] = &["install_apk", "open_install_settings", "set_immersive", "tts_engines", "tts_init", "tts_voices", "tts_speak", "tts_stop", "set_keep_awake", "set_orientation", "set_volume_keys", "network_info"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .build();
}
