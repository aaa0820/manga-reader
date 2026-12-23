# tauri-plugin-apk-installer

Yomari 本地插件：把已下载校验过的更新 APK 交给安卓系统安装器覆盖安装
（FileProvider content URI + ACTION_VIEW + APK MIME），并能打开
「允许安装未知应用」系统设置页。参考 Mihon/Legado 的应用内更新做法；
tauri-plugin-opener 在安卓只能打开 URL，装不了本地 APK，所以自写。
