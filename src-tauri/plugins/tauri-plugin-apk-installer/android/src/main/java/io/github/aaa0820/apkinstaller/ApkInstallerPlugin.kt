package io.github.aaa0820.apkinstaller

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.graphics.Color
import android.content.pm.PackageManager
import android.os.Bundle
import android.provider.Settings
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import app.tauri.plugin.JSArray
import java.util.Locale
import android.content.Context
import android.content.pm.ActivityInfo
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.view.KeyEvent
import android.view.View
import android.webkit.WebView
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File

@InvokeArg
class InstallArgs {
    var path: String? = null
}

@InvokeArg
class TtsInitArgs {
    var engine: String? = null
    var voice: String? = null
    var rate: Float = 1.0f
    var pitch: Float = 1.0f
}

@InvokeArg
class TtsSpeakArgs {
    var text: String? = null
    var utteranceId: String? = null
    var voice: String? = null
    var rate: Float = 1.0f
    var pitch: Float = 1.0f
}

@InvokeArg
class KeepAwakeArgs {
    var enabled: Boolean = false
}

@InvokeArg
class OrientationArgs {
    var mode: String? = null
}

@InvokeArg
class VolumeKeysArgs {
    var enabled: Boolean = false
}

@InvokeArg
class ImmersiveArgs {
    var hideStatus: Boolean = false
    var hideNav: Boolean = false
}

/**
 * App 内更新安装：把 Rust 侧下载校验过的 APK 交给系统安装器。
 * 参考 Mihon/Legado：FileProvider content URI + ACTION_VIEW +
 * application/vnd.android.package-archive + 读权限授权；
 * 没允许「安装未知应用」时先回报 need_permission，前端引导去系统设置，
 * 用户授权回来再调一次即可继续装（APK 还在缓存里，不用重下）。
 */
@TauriPlugin
class ApkInstallerPlugin(private val activity: Activity) : Plugin(activity) {

    // 沉浸式恢复时还原系统栏原色（首次进入沉浸时记下）
    private var savedStatusBarColor: Int? = null
    private var savedNavBarColor: Int? = null

    /**
     * 沉浸式阅读：隐藏/恢复状态栏与导航栏。
     * 参考 Legado/Mihon：WindowInsetsController hide(systemBars) +
     * BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE（边缘滑动临时唤出、自动再隐藏），
     * decorFitsSystemWindows=false 让正文铺满，刘海短边扩展
     * layoutInDisplayCutoutMode=SHORT_EDGES；恢复时全部还原。
     * API < 30 走旧 systemUiVisibility IMMERSIVE_STICKY。
     */
    @Command
    fun setImmersive(invoke: Invoke) {
        val args = invoke.parseArgs(ImmersiveArgs::class.java)
        activity.runOnUiThread {
            try {
                applyImmersive(args.hideStatus, args.hideNav)
                invoke.resolve()
            } catch (e: Exception) {
                invoke.reject("沉浸式切换失败：${e.message ?: e.javaClass.simpleName}")
            }
        }
    }

    private fun applyImmersive(hideStatus: Boolean, hideNav: Boolean) {
        val window = activity.window
        val immersive = hideStatus || hideNav
        if (savedStatusBarColor == null) {
            savedStatusBarColor = window.statusBarColor
            savedNavBarColor = window.navigationBarColor
        }
        // 正文是否铺到系统栏底下：沉浸时铺满，恢复时让系统排版避开系统栏
        WindowCompat.setDecorFitsSystemWindows(window, !immersive)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode = if (hideStatus) {
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                } else {
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT
                }
            }
        }
        window.statusBarColor = if (immersive) Color.TRANSPARENT else (savedStatusBarColor ?: Color.TRANSPARENT)
        window.navigationBarColor = if (immersive) Color.TRANSPARENT else (savedNavBarColor ?: Color.TRANSPARENT)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val controller = window.insetsController ?: return
            controller.systemBarsBehavior =
                WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            if (hideStatus) controller.hide(WindowInsets.Type.statusBars())
            else controller.show(WindowInsets.Type.statusBars())
            if (hideNav) controller.hide(WindowInsets.Type.navigationBars())
            else controller.show(WindowInsets.Type.navigationBars())
        } else {
            @Suppress("DEPRECATION")
            var flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            if (hideStatus) {
                flags = flags or View.SYSTEM_UI_FLAG_FULLSCREEN or
                    View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            }
            if (hideNav) {
                flags = flags or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                    View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            }
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = if (immersive) flags else 0
        }
    }

    @Command
    fun installApk(invoke: Invoke) {
        val args = invoke.parseArgs(InstallArgs::class.java)
        val path = args.path
        if (path.isNullOrBlank()) {
            invoke.reject("安装包路径为空")
            return
        }
        val file = File(path)
        if (!file.isFile || file.length() <= 0L) {
            invoke.reject("安装包不存在或已损坏，请重新下载")
            return
        }
        // Android 8+：每个 App 单独授权「允许安装未知应用」
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !activity.packageManager.canRequestPackageInstalls()
        ) {
            val ret = JSObject()
            ret.put("status", "need_permission")
            invoke.resolve(ret)
            return
        }
        try {
            val uri = FileProvider.getUriForFile(
                activity,
                "${activity.packageName}.apkinstaller.fileprovider",
                file
            )
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            activity.startActivity(intent)
            val ret = JSObject()
            ret.put("status", "installer_opened")
            invoke.resolve(ret)
        } catch (e: ActivityNotFoundException) {
            invoke.reject("找不到系统安装器，请用复制直链到浏览器下载安装")
        } catch (e: Exception) {
            invoke.reject("调起安装器失败：${e.message ?: e.javaClass.simpleName}")
        }
    }

    @Command
    fun openInstallSettings(invoke: Invoke) {
        try {
            val intent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${activity.packageName}")
            ).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
            activity.startActivity(intent)
            invoke.resolve()
        } catch (e: Exception) {
            // 个别 ROM 没有这个设置页：退到应用详情页，用户自己找「安装未知应用」
            try {
                val fallback = Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:${activity.packageName}")
                ).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
                activity.startActivity(fallback)
                invoke.resolve()
            } catch (e2: Exception) {
                invoke.reject("打不开系统设置，请到系统设置里允许漫读安装未知应用")
            }
        }
    }

    /* ---------- 朗读 TTS（照 Legado：可选引擎/发音人/语速/音调，段落回调推进） ---------- */
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var ttsEngine: String? = null

    @Command
    fun ttsEngines(invoke: Invoke) {
        try {
            val pm = activity.packageManager
            val intent = Intent(TextToSpeech.Engine.INTENT_ACTION_TTS_SERVICE)
            @Suppress("DEPRECATION")
            val services = pm.queryIntentServices(intent, PackageManager.MATCH_DEFAULT_ONLY)
            val arr = JSArray()
            for (info in services) {
                val o = JSObject()
                o.put("name", info.serviceInfo.packageName)
                o.put("label", info.loadLabel(pm)?.toString() ?: info.serviceInfo.packageName)
                arr.put(o)
            }
            val ret = JSObject()
            ret.put("engines", arr)
            ret.put(
                "defaultEngine",
                Settings.Secure.getString(activity.contentResolver, Settings.Secure.TTS_DEFAULT_SYNTH) ?: ""
            )
            invoke.resolve(ret)
        } catch (e: Exception) {
            invoke.reject("读取语音引擎列表失败：${e.message ?: e.javaClass.simpleName}")
        }
    }

    private fun voicesJson(): JSArray {
        val arr = JSArray()
        val voices = try { tts?.voices?.toList() ?: emptyList() } catch (e: Exception) { emptyList() }
        // 中文发音人排前面，其余按语言/名称
        val sorted = voices.sortedWith(compareBy(
            { if (it.locale?.language == "zh") 0 else 1 },
            { it.locale?.toLanguageTag() ?: "" },
            { it.name }
        ))
        for (v in sorted) {
            val o = JSObject()
            o.put("name", v.name)
            o.put("locale", v.locale?.toLanguageTag() ?: "")
            arr.put(o)
        }
        return arr
    }

    private fun applyVoiceAndRate(voice: String?, rate: Float, pitch: Float) {
        val t = tts ?: return
        if (!voice.isNullOrBlank()) {
            try {
                t.voices?.firstOrNull { it.name == voice }?.let { t.voice = it }
            } catch (e: Exception) { /* 发音人失效就用默认，不中断朗读 */ }
        } else {
            // 没选发音人：优先中文
            try {
                val zh = Locale.SIMPLIFIED_CHINESE
                if (t.isLanguageAvailable(zh) >= TextToSpeech.LANG_AVAILABLE) t.language = zh
            } catch (e: Exception) { }
        }
        t.setSpeechRate(rate.coerceIn(0.5f, 2.0f))
        t.setPitch(pitch.coerceIn(0.5f, 2.0f))
    }

    @Command
    fun ttsInit(invoke: Invoke) {
        val args = invoke.parseArgs(TtsInitArgs::class.java)
        activity.runOnUiThread {
            try {
                tts?.stop(); tts?.shutdown(); tts = null; ttsReady = false
                ttsEngine = args.engine?.takeIf { it.isNotBlank() }
                val listener = TextToSpeech.OnInitListener { status ->
                    if (status == TextToSpeech.SUCCESS) {
                        ttsReady = true
                        tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                            override fun onStart(utteranceId: String?) {}
                            override fun onDone(utteranceId: String?) {
                                val o = JSObject()
                                o.put("utteranceId", utteranceId ?: "")
                                o.put("status", "done")
                                trigger("tts-utterance", o)
                            }
                            @Deprecated("Deprecated in Java")
                            override fun onError(utteranceId: String?) {
                                val o = JSObject()
                                o.put("utteranceId", utteranceId ?: "")
                                o.put("status", "error")
                                trigger("tts-utterance", o)
                            }
                            override fun onError(utteranceId: String?, errorCode: Int) {
                                val o = JSObject()
                                o.put("utteranceId", utteranceId ?: "")
                                o.put("status", "error")
                                o.put("errorCode", errorCode)
                                trigger("tts-utterance", o)
                            }
                        })
                        applyVoiceAndRate(args.voice, args.rate, args.pitch)
                        val ret = JSObject()
                        ret.put("voices", voicesJson())
                        invoke.resolve(ret)
                    } else {
                        ttsReady = false
                        invoke.reject("语音引擎初始化失败：请到系统设置「文字转语音」里确认已装语音引擎（如讯飞/谷歌语音服务）并选好默认引擎，再回来重试")
                    }
                }
                tts = if (ttsEngine != null) TextToSpeech(activity, listener, ttsEngine)
                      else TextToSpeech(activity, listener)
            } catch (e: Exception) {
                invoke.reject("语音引擎初始化失败：${e.message ?: e.javaClass.simpleName}。请到系统设置「文字转语音」检查引擎")
            }
        }
    }

    @Command
    fun ttsVoices(invoke: Invoke) {
        if (!ttsReady || tts == null) {
            invoke.reject("语音引擎还没初始化，请先选引擎")
            return
        }
        val ret = JSObject()
        ret.put("voices", voicesJson())
        invoke.resolve(ret)
    }

    @Command
    fun ttsSpeak(invoke: Invoke) {
        val args = invoke.parseArgs(TtsSpeakArgs::class.java)
        val text = args.text?.trim().orEmpty()
        if (text.isEmpty()) { invoke.reject("没有可朗读的文字"); return }
        if (!ttsReady || tts == null) {
            invoke.reject("语音引擎还没就绪：请确认系统已装语音引擎并在朗读面板选好引擎")
            return
        }
        activity.runOnUiThread {
            try {
                applyVoiceAndRate(args.voice, args.rate, args.pitch)
                val params = Bundle()
                val id = args.utteranceId?.takeIf { it.isNotBlank() } ?: "para"
                // 安卓单次朗读有长度上限，超长截断（前端按段送，正常不会超）
                val max = TextToSpeech.getMaxSpeechInputLength()
                val speakText = if (text.length > max) text.substring(0, max) else text
                val r = tts?.speak(speakText, TextToSpeech.QUEUE_FLUSH, params, id)
                if (r == TextToSpeech.ERROR) {
                    invoke.reject("朗读启动失败：引擎可能不支持中文，请换引擎或发音人试试")
                } else invoke.resolve()
            } catch (e: Exception) {
                invoke.reject("朗读失败：${e.message ?: e.javaClass.simpleName}")
            }
        }
    }

    @Command
    fun ttsStop(invoke: Invoke) {
        // 安卓 TTS 没有真暂停：停止即停在当前段，前端记住段落，续读从该段重读
        try { tts?.stop() } catch (e: Exception) { }
        invoke.resolve()
    }

    /* ---------- 阅读器原生能力：常亮 / 方向锁定 / 音量键 / 网络类型 ---------- */
    private var volumeKeysEnabled = false
    private var pluginWebView: WebView? = null

    override fun load(webView: WebView) {
        super.load(webView)
        pluginWebView = webView
        // 音量键拦截挂在 WebView 上：按键先到焦点 View，消费掉就不改系统音量，
        // 以插件事件回传方向给前端翻页。开关关时不拦截、原样放行。
        webView.setOnKeyListener { _, keyCode, event ->
            if (!volumeKeysEnabled) return@setOnKeyListener false
            if (keyCode != KeyEvent.KEYCODE_VOLUME_DOWN && keyCode != KeyEvent.KEYCODE_VOLUME_UP) {
                return@setOnKeyListener false
            }
            if (event.action == KeyEvent.ACTION_DOWN) {
                val o = JSObject()
                o.put("direction", if (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) 1 else -1)
                trigger("volume-key", o)
            }
            true
        }
    }

    @Command
    fun setKeepAwake(invoke: Invoke) {
        val args = invoke.parseArgs(KeepAwakeArgs::class.java)
        activity.runOnUiThread {
            try {
                if (args.enabled) {
                    activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                } else {
                    activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
                invoke.resolve()
            } catch (e: Exception) {
                invoke.reject("保持常亮切换失败：${e.message ?: e.javaClass.simpleName}")
            }
        }
    }

    @Command
    fun setOrientation(invoke: Invoke) {
        val args = invoke.parseArgs(OrientationArgs::class.java)
        activity.runOnUiThread {
            try {
                activity.requestedOrientation = when (args.mode) {
                    "portrait" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
                    "landscape" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    else -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                }
                invoke.resolve()
            } catch (e: Exception) {
                invoke.reject("方向锁定失败：${e.message ?: e.javaClass.simpleName}")
            }
        }
    }

    @Command
    fun setVolumeKeys(invoke: Invoke) {
        val args = invoke.parseArgs(VolumeKeysArgs::class.java)
        volumeKeysEnabled = args.enabled
        invoke.resolve()
    }

    @Command
    fun networkInfo(invoke: Invoke) {
        try {
            val cm = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val caps = cm.activeNetwork?.let { cm.getNetworkCapabilities(it) }
            val ret = JSObject()
            ret.put("connected", caps != null &&
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET))
            ret.put("wifi", caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true)
            ret.put("metered", caps != null &&
                !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED))
            invoke.resolve(ret)
        } catch (e: Exception) {
            invoke.reject("读取网络类型失败：${e.message ?: e.javaClass.simpleName}")
        }
    }
}
