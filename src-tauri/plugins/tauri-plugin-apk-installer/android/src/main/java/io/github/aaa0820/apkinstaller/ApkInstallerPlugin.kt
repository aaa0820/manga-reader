package io.github.aaa0820.apkinstaller

import android.Manifest
import android.app.Activity
import android.graphics.PixelFormat
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.PowerManager
import android.telephony.PhoneStateListener
import android.telephony.TelephonyCallback
import android.telephony.TelephonyManager
import android.view.Gravity
import android.view.MotionEvent
import android.widget.Button
import android.widget.LinearLayout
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
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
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
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

@InvokeArg
class InstallArgs {
    var path: String? = null
}

@InvokeArg
class TtsInitArgs {
    var engine: String? = null
    var voice: String? = null
    // null=跟随系统（Legado ttsFollowSys 默认开，不调 setSpeechRate/setPitch）
    var rate: Float? = null
    var pitch: Float? = null
}

@InvokeArg
class TtsSpeakArgs {
    var text: String? = null
    var utteranceId: String? = null
    var voice: String? = null
    var rate: Float? = null
    var pitch: Float? = null
}

@InvokeArg
class TtsAudioPlayArgs {
    var url: String? = null
    var method: String? = null
    var body: String? = null
    var headers: String? = null // JSON 对象字符串
    var utteranceId: String? = null
    var stream: Boolean = false
    var contentType: String? = null
    var rate: Float? = null
}

@InvokeArg
class TtsConfigureArgs {
    var ignoreAudioFocus: Boolean = false
    var pauseOnCall: Boolean = false
    var wakeLock: Boolean = false
    var mediaButtons: Boolean = true
}

@InvokeArg
class TtsFloatingArgs {
    var enabled: Boolean = false
    var playing: Boolean = false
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

@InvokeArg
class WebLoginArgs {
    var url: String? = null
    var userAgent: String? = null
    var title: String? = null
}

@InvokeArg
class WebCookiesArgs {
    var url: String? = null
}

@InvokeArg
class WebFetchArgs {
    var method: String? = null
    var url: String? = null
    var headers: Map<String, String>? = null
    var body: String? = null
}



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
                invoke.reject("打不开系统设置，请到系统设置里允许 Yomari 安装未知应用")
            }
        }
    }

    /* ---------- 朗读 TTS（照 Legado：可选引擎/发音人/语速/音调，段落回调推进） ---------- */
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var ttsEngine: String? = null
    // 当前实例上实际设过的发音人/语速/音调。安卓 TTS 没有「取消设置」的 API：
    // 切回默认发音人或跟随系统语速时，光传 null 不会恢复，必须重建实例
    // （Legado upSpeechRate(reset=true) 也是 clearTTS()+initTts() 同款）。
    private var ttsAppliedVoice: String? = null
    private var ttsAppliedRate: Float? = null
    private var ttsAppliedPitch: Float? = null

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
                o.put("label", info.loadLabel(pm)?.toString()?.takeIf { it.isNotBlank() } ?: info.serviceInfo.packageName)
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

    private fun applyVoiceAndRate(voice: String?, rate: Float?, pitch: Float?) {
        val t = tts ?: return
        if (!voice.isNullOrBlank()) {
            try {
                val v = t.voices?.firstOrNull { it.name == voice }
                if (v != null) { t.voice = v; ttsAppliedVoice = voice }
            } catch (e: Exception) { /* 发音人失效就用默认，不中断朗读 */ }
        }
        // 默认发音人不自动挑：只设语言 zh-CN（Legado onInit 里 language=Locale.CHINA 同款），
        // 具体音色由引擎默认决定，和阅读里系统 TTS 一致。Legado 从不 setVoice。
        // 语速/音调 null=跟随系统设置，不覆盖（Legado ttsFollowSys 默认开、从不 setPitch）。
        if (rate != null) { t.setSpeechRate(rate.coerceIn(0.5f, 2.0f)); ttsAppliedRate = rate }
        if (pitch != null) { t.setPitch(pitch.coerceIn(0.5f, 2.0f)); ttsAppliedPitch = pitch }
    }

    /** 本次请求要「回到默认」但实例已被设过 voice/rate/pitch 时为 true，须重建实例 */
    private fun ttsNeedsReset(voice: String?, rate: Float?, pitch: Float?): Boolean =
        (voice.isNullOrBlank() && ttsAppliedVoice != null) ||
        (rate == null && ttsAppliedRate != null) ||
        (pitch == null && ttsAppliedPitch != null)

    /** 建新 TTS 实例（引擎包名 null=系统默认，与 Legado TextToSpeech(ctx, listener) 一致） */
    private fun createTts(engine: String?, onReady: (Boolean) -> Unit) {
        tts?.stop(); tts?.shutdown(); tts = null; ttsReady = false
        ttsAppliedVoice = null; ttsAppliedRate = null; ttsAppliedPitch = null
        ttsEngine = engine?.takeIf { it.isNotBlank() }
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
                // 与 Legado onInit 完全一致：只设语言，不挑发音人
                try { tts?.language = Locale.CHINA } catch (e: Exception) { }
                onReady(true)
            } else {
                ttsReady = false
                onReady(false)
            }
        }
        tts = if (ttsEngine != null) TextToSpeech(activity, listener, ttsEngine)
              else TextToSpeech(activity, listener)
    }

    private fun ttsDiag(ret: JSObject) {
        // 诊断：实际生效的引擎/默认发音人/当前发音人，前端可忽略
        try {
            ret.put("engine", tts?.defaultEngine ?: "")
            ret.put("defaultVoice", tts?.defaultVoice?.name ?: "")
            ret.put("currentVoice", tts?.voice?.name ?: "")
        } catch (e: Exception) { }
    }

    @Command
    fun ttsInit(invoke: Invoke) {
        val args = invoke.parseArgs(TtsInitArgs::class.java)
        activity.runOnUiThread {
            try {
                createTts(args.engine) { ok ->
                    if (ok) {
                        applyVoiceAndRate(args.voice, args.rate, args.pitch)
                        val ret = JSObject()
                        ret.put("voices", voicesJson())
                        ttsDiag(ret)
                        invoke.resolve(ret)
                    } else {
                        invoke.reject("语音引擎初始化失败：请到系统设置「文字转语音」里确认已装语音引擎（如讯飞/谷歌语音服务）并选好默认引擎，再回来重试")
                    }
                }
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
        ttsDiag(ret)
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
                if (ttsNeedsReset(args.voice, args.rate, args.pitch)) {
                    // 切回默认发音人/跟随系统语速：旧实例设过的 voice/rate/pitch 无法取消，
                    // 照 Legado upSpeechRate(reset) 重建实例（同引擎），再开口。
                    val engine = ttsEngine
                    createTts(engine) { ok ->
                        if (!ok) {
                            invoke.reject("语音引擎初始化失败：请到系统设置「文字转语音」检查引擎后重试")
                        } else {
                            try { doSpeak(args, text, invoke) }
                            catch (e: Exception) { invoke.reject("朗读失败：${e.message ?: e.javaClass.simpleName}") }
                        }
                    }
                } else {
                    doSpeak(args, text, invoke)
                }
            } catch (e: Exception) {
                invoke.reject("朗读失败：${e.message ?: e.javaClass.simpleName}")
            }
        }
    }

    private fun doSpeak(args: TtsSpeakArgs, text: String, invoke: Invoke) {
        applyVoiceAndRate(args.voice, args.rate, args.pitch)
        val id = args.utteranceId?.takeIf { it.isNotBlank() } ?: "para"
        // 长段按句切分排队（避免引擎截断）；只有最后一片用正式 utteranceId 回 done。
        val chunks = splitSpeakChunks(text)
        if (chunks.isEmpty()) {
            val o = JSObject(); o.put("utteranceId", id); o.put("status", "done")
            trigger("tts-utterance", o); invoke.resolve(); return
        }
        onTtsSpeaking()
        var r = TextToSpeech.SUCCESS
        chunks.forEachIndexed { i, chunk ->
            val uid = if (i == chunks.lastIndex) id else "$id-part$i"
            val mode = if (i == 0) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
            // params 传 null 与 Legado 一致（不指定 AudioAttributes/音量，默认流）
            r = tts?.speak(chunk, mode, null, uid) ?: TextToSpeech.ERROR
        }
        if (r == TextToSpeech.ERROR) {
            invoke.reject("朗读启动失败：引擎可能不支持中文，请换引擎或发音人试试")
        } else invoke.resolve()
    }

    /** 长段按句末标点切分（上限约180字）；纯标点段返回空（Legado notReadAloudRegex） */
    private fun splitSpeakChunks(text: String, maxLen: Int = 180): List<String> {
        val t = text.trim()
        if (t.isEmpty()) return emptyList()
        if (t.all { it.isWhitespace() || it in "，。！？；：、,.!?;:…—·「」『』（）()【】[]《》<>\"'“”‘’~～" }) return emptyList()
        if (t.length <= maxLen) return listOf(t)
        val sentences = Regex("[^。！？!?；;…]+[。！？!?；;…]+[\"」』）)]*|[^。！？!?；;…]+$")
            .findAll(t).map { it.value }.toList().ifEmpty { listOf(t) }
        val chunks = mutableListOf<String>()
        var cur = ""
        for (sent in sentences) {
            var rest = sent
            while (rest.length > maxLen) {
                if (cur.isNotEmpty()) { chunks.add(cur); cur = "" }
                var cut = rest.lastIndexOf('，', maxLen)
                cut = if (cut < maxLen / 2) maxLen else cut + 1
                chunks.add(rest.substring(0, cut)); rest = rest.substring(cut)
            }
            if (cur.length + rest.length > maxLen) { chunks.add(cur); cur = rest }
            else cur += rest
        }
        if (cur.isNotBlank()) chunks.add(cur)
        return chunks.filter { it.isNotBlank() }
    }

    @Command
    fun ttsStop(invoke: Invoke) {
        // 安卓 TTS 没有真暂停：停止即停在当前段，前端记住段落，续读从该段重读
        try { tts?.stop() } catch (e: Exception) { }
        stopAudioPlayer()
        onTtsStopped()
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

    /* ---------- 在线朗读引擎播放（Legado HttpTTS：请求返回音频字节播放） ----------
       前端按规则拼好 url/method/body/headers 送进来；这里负责下载/流式+MediaPlayer。
       完成/失败以 tts-utterance 事件回传，与系统 TTS 同一条推进链，
       悬浮窗/媒体按钮/来电暂停都走已有 tts-control，前端统一处理。 */
    private var mediaPlayer: MediaPlayer? = null
    private var audioGen = 0
    @Volatile private var audioDownloadDone = true

    private fun parseHeaders(json: String?): Map<String, String> {
        if (json.isNullOrBlank()) return emptyMap()
        return try {
            val o = org.json.JSONObject(json)
            o.keys().asSequence().associateWith { o.optString(it) }
        } catch (e: Exception) { emptyMap() }
    }

    private fun audioCacheFile(args: TtsAudioPlayArgs): File {
        val dir = File(activity.cacheDir, "http-tts").apply { mkdirs() }
        val key = "${args.method ?: "GET"}\n${args.url}\n${args.body ?: ""}"
        val md5 = MessageDigest.getInstance("MD5")
            .digest(key.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
        val ext = when {
            args.contentType?.contains("wav") == true -> ".wav"
            args.contentType?.contains("ogg") == true -> ".ogg"
            args.contentType?.contains("aac") == true -> ".aac"
            args.contentType?.contains("flac") == true -> ".flac"
            else -> ".mp3"
        }
        return File(dir, md5 + ext)
    }

    private fun triggerUtterance(id: String, status: String, message: String? = null) {
        val o = JSObject()
        o.put("utteranceId", id); o.put("status", status)
        if (message != null) o.put("message", message)
        trigger("tts-utterance", o)
    }

    @Command
    fun ttsAudioPlay(invoke: Invoke) {
        val args = invoke.parseArgs(TtsAudioPlayArgs::class.java)
        val url = args.url?.trim().orEmpty()
        if (url.isEmpty()) { invoke.reject("在线引擎地址为空"); return }
        val id = args.utteranceId?.takeIf { it.isNotBlank() } ?: "para"
        val gen = ++audioGen
        activity.runOnUiThread {
            stopAudioPlayerLocked()
            onTtsSpeaking()
        }
        Thread {
            try {
                val cache = audioCacheFile(args)
                when {
                    cache.isFile && cache.length() > 0 -> playAudioFile(cache, id, gen)
                    args.stream && (args.method ?: "GET").uppercase() == "GET" ->
                        playAudioStream(url, parseHeaders(args.headers), id, gen)
                    else -> downloadAudio(args, cache, id, gen, playWhenReady = true)
                }
            } catch (e: Exception) {
                if (gen == audioGen) triggerUtterance(id, "error",
                    "在线朗读失败：${e.message ?: e.javaClass.simpleName}。检查网络，或换个在线引擎/系统引擎试试")
            }
        }.start()
        invoke.resolve()
    }

    /** 预下载下一段音频进缓存（不播放），段间不卡顿；失败静默，正式播放时会再试 */
    @Command
    fun ttsAudioPrefetch(invoke: Invoke) {
        val args = invoke.parseArgs(TtsAudioPlayArgs::class.java)
        if (args.url.isNullOrBlank()) { invoke.resolve(); return }
        Thread {
            try {
                val cache = audioCacheFile(args)
                if (!cache.isFile || cache.length() == 0L) {
                    downloadAudio(args, cache, "", -1, playWhenReady = false)
                }
            } catch (e: Exception) { /* 预下载失败不打扰 */ }
        }.start()
        invoke.resolve()
    }

    @Command
    fun ttsAudioPause(invoke: Invoke) {
        activity.runOnUiThread {
            try { if (mediaPlayer?.isPlaying == true) mediaPlayer?.pause() } catch (e: Exception) { }
            setMediaState(false)
            invoke.resolve()
        }
    }

    @Command
    fun ttsAudioResume(invoke: Invoke) {
        activity.runOnUiThread {
            try {
                val mp = mediaPlayer
                if (mp == null) {
                    invoke.reject("在线朗读已停止，请重新开始朗读")
                } else {
                    onTtsSpeaking(); mp.start(); invoke.resolve()
                }
            } catch (e: Exception) {
                invoke.reject("在线朗读继续失败：${e.message ?: e.javaClass.simpleName}")
            }
        }
    }

    @Command
    fun ttsAudioStop(invoke: Invoke) {
        audioGen++
        activity.runOnUiThread { stopAudioPlayerLocked(); onTtsStopped(); invoke.resolve() }
    }

    private fun stopAudioPlayer() {
        audioGen++
        activity.runOnUiThread { stopAudioPlayerLocked() }
    }

    private fun stopAudioPlayerLocked() {
        try { mediaPlayer?.stop() } catch (e: Exception) { }
        try { mediaPlayer?.release() } catch (e: Exception) { }
        mediaPlayer = null
    }

    private fun newPlayer(id: String, gen: Int): MediaPlayer {
        val mp = MediaPlayer()
        mp.setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build())
        mp.setOnCompletionListener {
            if (gen != audioGen) return@setOnCompletionListener
            // 边下边播时播到已下载末尾但还没下完：等下载续上再接着播，不算读完
            if (!audioDownloadDone) {
                val pos = try { mp.currentPosition } catch (e: Exception) { 0 }
                Thread {
                    var waited = 0
                    while (!audioDownloadDone && gen == audioGen && waited < 30000) {
                        Thread.sleep(300); waited += 300
                    }
                    if (gen == audioGen) {
                        activity.runOnUiThread {
                            try {
                                mp.reset()
                                // 数据源在下载完成回调里已切到缓存文件，这里由 playAudioFile 重播剩余
                            } catch (e: Exception) { }
                            triggerUtterance(id, "error", "在线朗读下载太慢已中断，检查网络后重试")
                        }
                    }
                }.start()
                return@setOnCompletionListener
            }
            triggerUtterance(id, "done")
        }
        mp.setOnErrorListener { _, what, extra ->
            if (gen == audioGen) triggerUtterance(id, "error",
                "在线音频播放失败（$what/$extra）：规则返回的可能不是可播放音频，换个引擎试试")
            true
        }
        return mp
    }

    private fun playAudioFile(file: File, id: String, gen: Int) {
        activity.runOnUiThread {
            if (gen != audioGen) return@runOnUiThread
            try {
                stopAudioPlayerLocked()
                val mp = newPlayer(id, gen)
                mediaPlayer = mp
                mp.setDataSource(file.absolutePath)
                mp.setOnPreparedListener { if (gen == audioGen) it.start() }
                mp.prepareAsync()
            } catch (e: Exception) {
                triggerUtterance(id, "error", "在线音频播放失败：${e.message ?: e.javaClass.simpleName}")
            }
        }
    }

    private fun playAudioStream(url: String, headers: Map<String, String>, id: String, gen: Int) {
        audioDownloadDone = true
        activity.runOnUiThread {
            if (gen != audioGen) return@runOnUiThread
            try {
                stopAudioPlayerLocked()
                val mp = newPlayer(id, gen)
                mediaPlayer = mp
                mp.setDataSource(activity, Uri.parse(url), headers)
                mp.setOnPreparedListener { if (gen == audioGen) it.start() }
                mp.prepareAsync()
            } catch (e: Exception) {
                triggerUtterance(id, "error", "在线音频流播放失败：${e.message ?: e.javaClass.simpleName}。可关掉流式播放重试")
            }
        }
    }

    /**
     * 下载音频到缓存。stream 开（POST 无法直连流式）时边下边播：
     * 下到约 96KB 先播 .part 文件，下载完成改名为缓存文件；
     * stream 关则整段下完再播。返回的不是音频（HTML/JSON）明确报错。
     */
    private fun downloadAudio(
        args: TtsAudioPlayArgs, cache: File, id: String, gen: Int, playWhenReady: Boolean,
    ) {
        val part = File(cache.absolutePath + ".part")
        val conn = (URL(args.url).openConnection() as HttpURLConnection).apply {
            requestMethod = (args.method ?: "GET").uppercase()
            connectTimeout = 15000
            readTimeout = 30000
            instanceFollowRedirects = true
            setRequestProperty("User-Agent",
                "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Mobile Safari/537.36")
            parseHeaders(args.headers).forEach { (k, v) -> setRequestProperty(k, v) }
            if (!args.body.isNullOrEmpty()) {
                doOutput = true
                if (parseHeaders(args.headers).keys.none { it.equals("Content-Type", true) }) {
                    setRequestProperty("Content-Type",
                        if (args.body!!.trimStart().startsWith("{")) "application/json; charset=utf-8"
                        else "application/x-www-form-urlencoded; charset=utf-8")
                }
            }
        }
        try {
            if (!args.body.isNullOrEmpty()) {
                conn.outputStream.use { it.write(args.body!!.toByteArray(Charsets.UTF_8)) }
            }
            val code = conn.responseCode
            val ctype = conn.contentType?.lowercase() ?: ""
            if (code !in 200..299) {
                throw Exception("在线引擎请求失败（HTTP $code），规则可能需要登录或已失效")
            }
            if (ctype.contains("text/html") || ctype.contains("application/json")) {
                throw Exception("在线引擎返回的不是音频（$ctype），规则可能需要登录或已失效")
            }
            audioDownloadDone = false
            var started = false
            conn.inputStream.use { input ->
                FileOutputStream(part).use { out ->
                    val buf = ByteArray(16384)
                    var total = 0L
                    while (true) {
                        if (playWhenReady && gen != audioGen) return
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n); total += n
                        if (playWhenReady && args.stream && !started && total >= 96 * 1024) {
                            started = true
                            out.flush()
                            playAudioFile(part, id, gen)
                        }
                    }
                }
            }
            audioDownloadDone = true
            if (part.length() == 0L) throw Exception("在线引擎返回空音频，规则可能已失效")
            if (cache.exists()) cache.delete()
            part.renameTo(cache)
            if (playWhenReady && !started) playAudioFile(cache, id, gen)
            // 边下边播已在播 .part：文件已改名，播放器持有的是已打开文件，不受影响；
            // 若播到末尾时下载已完成，onCompletion 正常回 done。
        } finally {
            audioDownloadDone = true
            conn.disconnect()
        }
    }

    /* ---------- 朗读设置（照 Legado 朗读设置页逐项） ----------
       忽略音频焦点 / 来电暂停 / 唤醒锁 / 媒体按钮 / 悬浮窗 / 系统TTS设置。
       控制事件以插件事件 "tts-control" 回传前端（action: play/pause/prev/next/
       nextChapter/close/callPause/callResume/focusPause/focusResume）。 */
    private var cfgIgnoreAudioFocus = false
    private var cfgPauseOnCall = false
    private var cfgWakeLock = false
    private var cfgMediaButtons = true
    private var audioFocusRequest: AudioFocusRequest? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var mediaSession: MediaSession? = null
    private var lastNextAt = 0L
    private var phoneCallback: Any? = null
    private var floatingView: LinearLayout? = null
    private var floatingPlayBtn: Button? = null

    private fun triggerControl(action: String) {
        val o = JSObject(); o.put("action", action); trigger("tts-control", o)
    }

    private fun phonePermissionGranted() =
        activity.checkSelfPermission(Manifest.permission.READ_PHONE_STATE) ==
            PackageManager.PERMISSION_GRANTED

    private fun overlayPermissionGranted() =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(activity)

    private fun configureResponse(): JSObject {
        val ret = JSObject()
        ret.put("phonePermission", phonePermissionGranted())
        ret.put("overlayPermission", overlayPermissionGranted())
        return ret
    }

    @Command
    fun ttsConfigure(invoke: Invoke) {
        val args = invoke.parseArgs(TtsConfigureArgs::class.java)
        cfgIgnoreAudioFocus = args.ignoreAudioFocus
        cfgPauseOnCall = args.pauseOnCall
        cfgWakeLock = args.wakeLock
        cfgMediaButtons = args.mediaButtons
        activity.runOnUiThread {
            try {
                if (cfgIgnoreAudioFocus) abandonAudioFocus()
                if (!cfgWakeLock) releaseWakeLock()
                applyPhoneListener()
                if (cfgMediaButtons) ensureMediaSession() else releaseMediaSession()
                invoke.resolve(configureResponse())
            } catch (e: Exception) {
                invoke.reject("朗读设置应用失败：${e.message ?: e.javaClass.simpleName}")
            }
        }
    }

    @Command
    fun ttsRequestPhonePermission(invoke: Invoke) {
        try {
            if (!phonePermissionGranted()) {
                activity.requestPermissions(
                    arrayOf(Manifest.permission.READ_PHONE_STATE), 7101)
            }
            invoke.resolve(configureResponse())
        } catch (e: Exception) {
            invoke.reject("请求读取手机状态权限失败，请到系统设置里给 Yomari 开启该权限")
        }
    }

    @Command
    fun openTtsSettings(invoke: Invoke) {
        try {
            activity.startActivity(Intent("com.android.settings.TTS_SETTINGS")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            invoke.resolve()
        } catch (e: Exception) {
            try {
                activity.startActivity(Intent(Settings.ACTION_SETTINGS)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                invoke.resolve()
            } catch (e2: Exception) {
                invoke.reject("打不开系统 TTS 设置，请到系统设置里找「文字转语音」")
            }
        }
    }

    @Command
    fun openOverlaySettings(invoke: Invoke) {
        try {
            val intent = Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:${activity.packageName}")
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(intent)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("打不开悬浮窗授权页，请到系统设置里允许 Yomari 显示悬浮窗")
        }
    }

    /* 音频焦点：不忽略时朗读前请求焦点（其他应用自动降音/暂停），
       焦点被抢（来电/其他播放）暂停朗读，焦点回来续读；
       忽略=不请求，可与其他应用同时播放（Legado 同款）。 */
    private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
        when (change) {
            AudioManager.AUDIOFOCUS_LOSS,
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> triggerControl("focusPause")
            AudioManager.AUDIOFOCUS_GAIN -> triggerControl("focusResume")
        }
    }

    private fun requestAudioFocus() {
        if (cfgIgnoreAudioFocus) return
        try {
            val am = activity.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build())
                    .setOnAudioFocusChangeListener(focusListener)
                    .build()
                audioFocusRequest = req
                am.requestAudioFocus(req)
            } else {
                @Suppress("DEPRECATION")
                am.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            }
        } catch (e: Exception) { /* 焦点请求失败不中断朗读 */ }
    }

    private fun abandonAudioFocus() {
        try {
            val am = activity.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                audioFocusRequest?.let { am.abandonAudioFocusRequest(it) }
                audioFocusRequest = null
            } else {
                @Suppress("DEPRECATION") am.abandonAudioFocus(focusListener)
            }
        } catch (e: Exception) { }
    }

    /* 唤醒锁：朗读期间 PARTIAL_WAKE_LOCK 防息屏杀进程，停止即释放 */
    private fun acquireWakeLock() {
        if (!cfgWakeLock) return
        try {
            if (wakeLock == null) {
                val pm = activity.getSystemService(Context.POWER_SERVICE) as PowerManager
                wakeLock = pm.newWakeLock(
                    PowerManager.PARTIAL_WAKE_LOCK, "mangareader:tts").apply {
                    setReferenceCounted(false)
                }
            }
            if (wakeLock?.isHeld != true) wakeLock?.acquire(4 * 60 * 60 * 1000L)
        } catch (e: Exception) { }
    }

    private fun releaseWakeLock() {
        try { if (wakeLock?.isHeld == true) wakeLock?.release() } catch (e: Exception) { }
    }

    /* 来电暂停：READ_PHONE_STATE 授权后监听通话状态，响铃/通话暂停、挂断续读 */
    private fun applyPhoneListener() {
        unregisterPhoneListener()
        if (!cfgPauseOnCall || !phonePermissionGranted()) return
        try {
            val tm = activity.getSystemService(Context.TELEPHONY_SERVICE) as TelephonyManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val cb = object : TelephonyCallback(), TelephonyCallback.CallStateListener {
                    override fun onCallStateChanged(state: Int) = onCallState(state)
                }
                phoneCallback = cb
                tm.registerTelephonyCallback(activity.mainExecutor, cb)
            } else {
                val listener = object : PhoneStateListener() {
                    @Deprecated("Deprecated in Java")
                    override fun onCallStateChanged(state: Int, phoneNumber: String?) =
                        onCallState(state)
                }
                phoneCallback = listener
                @Suppress("DEPRECATION")
                tm.listen(listener, PhoneStateListener.LISTEN_CALL_STATE)
            }
        } catch (e: Exception) { }
    }

    private fun unregisterPhoneListener() {
        try {
            val tm = activity.getSystemService(Context.TELEPHONY_SERVICE) as TelephonyManager
            val cb = phoneCallback
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && cb is TelephonyCallback) {
                tm.unregisterTelephonyCallback(cb)
            } else if (cb is PhoneStateListener) {
                @Suppress("DEPRECATION") tm.listen(cb, PhoneStateListener.LISTEN_NONE)
            }
        } catch (e: Exception) { }
        phoneCallback = null
    }

    private fun onCallState(state: Int) {
        when (state) {
            TelephonyManager.CALL_STATE_RINGING,
            TelephonyManager.CALL_STATE_OFFHOOK -> triggerControl("callPause")
            TelephonyManager.CALL_STATE_IDLE -> triggerControl("callResume")
        }
    }

    /* 媒体按钮：MediaSession 接耳机/锁屏/蓝牙上一首下一首播放暂停；
       上一首=上一段、下一首=下一段、双击下一首=下一章（Legado 同款） */
    private fun ensureMediaSession() {
        if (mediaSession != null) { mediaSession?.isActive = true; return }
        try {
            val session = MediaSession(activity, "mangareader-tts")
            session.setCallback(object : MediaSession.Callback() {
                override fun onPlay() = triggerControl("play")
                override fun onPause() = triggerControl("pause")
                override fun onStop() = triggerControl("close")
                override fun onSkipToPrevious() = triggerControl("prev")
                override fun onSkipToNext() {
                    val now = System.currentTimeMillis()
                    if (now - lastNextAt < 450) {
                        lastNextAt = 0; triggerControl("nextChapter")
                    } else {
                        lastNextAt = now; triggerControl("next")
                    }
                }
            })
            session.isActive = true
            mediaSession = session
            setMediaState(false)
        } catch (e: Exception) { }
    }

    private fun setMediaState(playing: Boolean) {
        try {
            mediaSession?.setPlaybackState(
                PlaybackState.Builder()
                    .setActions(
                        PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or
                        PlaybackState.ACTION_SKIP_TO_NEXT or
                        PlaybackState.ACTION_SKIP_TO_PREVIOUS or PlaybackState.ACTION_STOP)
                    .setState(
                        if (playing) PlaybackState.STATE_PLAYING
                        else PlaybackState.STATE_PAUSED,
                        PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f)
                    .build())
        } catch (e: Exception) { }
    }

    private fun releaseMediaSession() {
        try { mediaSession?.isActive = false; mediaSession?.release() } catch (e: Exception) { }
        mediaSession = null
    }

    private fun onTtsSpeaking() {
        requestAudioFocus()
        acquireWakeLock()
        if (cfgMediaButtons) { ensureMediaSession(); setMediaState(true) }
    }

    private fun onTtsStopped() {
        abandonAudioFocus()
        releaseWakeLock()
        setMediaState(false)
    }

    /* 朗读悬浮窗：原生控制条（上一段/暂停继续/下一段/关闭），可拖动，
       切到其他应用也能控制；需 SYSTEM_ALERT_WINDOW 授权。 */
    @Command
    fun ttsFloating(invoke: Invoke) {
        val args = invoke.parseArgs(TtsFloatingArgs::class.java)
        activity.runOnUiThread {
            try {
                val ret = JSObject()
                if (!args.enabled) {
                    hideFloating(); ret.put("status", "hidden")
                } else if (!overlayPermissionGranted()) {
                    ret.put("status", "need_permission")
                } else {
                    showFloating(args.playing); ret.put("status", "shown")
                }
                invoke.resolve(ret)
            } catch (e: Exception) {
                invoke.reject("悬浮窗操作失败：${e.message ?: e.javaClass.simpleName}")
            }
        }
    }

    private fun showFloating(playing: Boolean) {
        floatingPlayBtn?.text = if (playing) "暂停" else "继续"
        if (floatingView != null) return
        val wm = activity.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val bar = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            setBackgroundColor(Color.argb(225, 28, 28, 32))
            setPadding(18, 10, 18, 10)
        }
        fun btn(label: String, action: String): Button =
            Button(activity).apply {
                text = label; setTextColor(Color.WHITE)
                setBackgroundColor(Color.TRANSPARENT); textSize = 14f
                setOnClickListener { triggerControl(action) }
            }
        val playBtn = btn(if (playing) "暂停" else "继续", "toggle")
        floatingPlayBtn = playBtn
        bar.addView(btn("上一段", "prev"))
        bar.addView(playBtn)
        bar.addView(btn("下一段", "next"))
        bar.addView(btn("关闭", "close"))
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        else @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            type,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = 40; y = 320
        }
        var downX = 0f; var downY = 0f; var startX = 0; var startY = 0
        bar.setOnTouchListener { _, ev ->
            when (ev.action) {
                MotionEvent.ACTION_DOWN -> {
                    downX = ev.rawX; downY = ev.rawY
                    startX = params.x; startY = params.y; true
                }
                MotionEvent.ACTION_MOVE -> {
                    params.x = startX + (ev.rawX - downX).toInt()
                    params.y = startY + (ev.rawY - downY).toInt()
                    try { wm.updateViewLayout(bar, params) } catch (e: Exception) { }
                    true
                }
                else -> false
            }
        }
        wm.addView(bar, params)
        floatingView = bar
    }

    private fun hideFloating() {
        try {
            floatingView?.let {
                val wm = activity.getSystemService(Context.WINDOW_SERVICE) as WindowManager
                wm.removeView(it)
            }
        } catch (e: Exception) { }
        floatingView = null; floatingPlayBtn = null
    }

    /* ---------- 网页登录 / 过验证（Legado 同款思路） ----------
     * 全屏 WebView 打开源站，用户过 Cloudflare 人机验证/登录后点「完成」，
     * 把该域名 cookie（含 cf_clearance）回给前端存进书源 cookie jar，
     * 后续 HTTP 请求自动带上。WebView 用设备一致的 UA（默认 UA 去掉
     * "; wv"/"Version/x.x" 标记，与安卓平台/client hints 自洽），不再塞
     * 源声明的桌面 UA——桌面 UA 在安卓 WebView 上与真实平台矛盾，CF
     * 判定异常陷入验证循环（轻小说文库真机）。cf_clearance 绑 UA+IP，
     * 完成时把 WebView 实际 UA 回传前端保存，带 cookie 的书源请求
     * 强制覆盖成该 UA。 */
    private var webLoginView: View? = null
    private var webLoginInvoke: Invoke? = null

    @Command
    fun webLoginOpen(invoke: Invoke) {
        val args = invoke.parseArgs(WebLoginArgs::class.java)
        val url = args.url?.trim().orEmpty()
        if (!url.startsWith("http")) { invoke.reject("网页登录地址为空"); return }
        activity.runOnUiThread {
            try {
                closeWebLogin(cancelled = true)
                webLoginRetried = false
                webLoginInvoke = invoke
                val root = FrameLayout(activity).apply {
                    setBackgroundColor(Color.WHITE)
                    isFocusable = true; isFocusableInTouchMode = true
                }
                val column = LinearLayout(activity).apply {
                    orientation = LinearLayout.VERTICAL
                }
                val bar = LinearLayout(activity).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    setBackgroundColor(Color.rgb(245, 246, 248))
                    setPadding(24, 18, 24, 18)
                }
                fun barBtn(text: String, bold: Boolean, onClick: () -> Unit) =
                    TextView(activity).apply {
                        this.text = text; textSize = 16f
                        setTextColor(if (bold) Color.rgb(21, 101, 216) else Color.rgb(51, 51, 51))
                        if (bold) setTypeface(typeface, android.graphics.Typeface.BOLD)
                        setPadding(24, 12, 24, 12)
                        setOnClickListener { onClick() }
                    }
                val titleView = TextView(activity).apply {
                    text = args.title?.takeIf { it.isNotBlank() } ?: "网页登录"
                    textSize = 16f; setTextColor(Color.rgb(26, 26, 26))
                    gravity = Gravity.CENTER
                    layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                }
                val web = WebView(activity).apply {
                    layoutParams = LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f)
                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = true
                    settings.loadsImagesAutomatically = true
                    // 登录站可能 https 页里嵌 http 资源（wenku8 过 CF 后降 http），
                    // 只放宽这个登录 WebView 的混合内容，不影响主 WebView。
                    settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                    settings.useWideViewPort = true
                    settings.loadWithOverviewMode = true
                    settings.setSupportZoom(true)
                    settings.builtInZoomControls = true
                    settings.displayZoomControls = false
                    // 设备一致 UA：默认 UA 去掉 WebView 标记，平台/client
                    // hints 与 UA 自洽，CF 不再陷入验证循环；args.userAgent
                    // 忽略（旧前端传的桌面 UA 正是循环根因）
                    settings.userAgentString = settings.userAgentString
                        .replace("; wv", "")
                        .replace(Regex("Version/[0-9.]+ "), "")
                    webViewClient = WebViewClient()
                    webChromeClient = WebChromeClient()
                }
                val cm = CookieManager.getInstance()
                cm.setAcceptCookie(true)
                cm.setAcceptThirdPartyCookies(web, true)
                bar.addView(barBtn("取消", false) { closeWebLogin(cancelled = true) })
                bar.addView(titleView)
                bar.addView(barBtn("完成", true) { finishWebLogin(web, url) })
                column.addView(bar)
                column.addView(web)
                root.addView(column, FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
                root.setOnKeyListener { _, keyCode, ev ->
                    if (keyCode == KeyEvent.KEYCODE_BACK && ev.action == KeyEvent.ACTION_UP) {
                        if (web.canGoBack()) web.goBack() else closeWebLogin(cancelled = true)
                        true
                    } else false
                }
                val decor = activity.window.decorView as android.view.ViewGroup
                decor.addView(root, FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
                webLoginView = root
                root.requestFocus()
                web.loadUrl(url)
            } catch (e: Exception) {
                webLoginInvoke = null
                invoke.reject("打开网页登录失败：${e.message ?: e.javaClass.simpleName}")
            }
        }
    }

    /** 当前页/起始页 + 裸域/www 变体的 URL 列表：cf_clearance 常种在父域
     *  .example.com，只查当前页 URL 在部分 WebView 上取不到父域 cookie，
     *  裸域与 www 各查一遍合并（哔哩轻小说 403 排查项）。 */
    private fun cookieUrlVariants(vararg urls: String): List<String> {
        val out = linkedSetOf<String>()
        for (u in urls) {
            out.add(u)
            try {
                val uri = android.net.Uri.parse(u)
                val host = uri.host ?: continue
                val bare = host.removePrefix("www.")
                val scheme = uri.scheme ?: "https"
                out.add("$scheme://$bare/")
                out.add("$scheme://www.$bare/")
                // cf_clearance 是 Secure cookie：页面降到 http（wenku8 登录页）
                // 时只查 http 变体取不到，必须再查 https 变体
                out.add("https://$bare/")
                out.add("https://www.$bare/")
            } catch (e: Exception) { }
        }
        return out.toList()
    }

    private var webLoginRetried = false

    private fun captureWebCookies(web: WebView, startUrl: String): Map<String, String> {
        val cm = CookieManager.getInstance()
        cm.flush()
        // 当前页 + 起始页 + 父域/https 变体的 cookie 合并
        val parts = linkedMapOf<String, String>()
        for (u in cookieUrlVariants(web.url ?: startUrl, startUrl)) {
            cm.getCookie(u)?.split(";")?.forEach { part ->
                val i = part.indexOf('=')
                if (i > 0) parts[part.substring(0, i).trim()] = part.substring(i + 1).trim()
            }
        }
        return parts
    }

    private fun finishWebLogin(web: WebView, startUrl: String) {
        val parts = captureWebCookies(web, startUrl)
        // 没抓到 cf_clearance：可能刚过挑战 cookie 还没种下。主动重载
        // 起始页确认一次，页面加载完等 1.5 秒再抓，仍没有才照常返回
        // （前端提示未含 cf_clearance）。只重试一次，不困住用户。
        if (!parts.containsKey("cf_clearance") && !webLoginRetried) {
            webLoginRetried = true
            web.webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView?, url: String?) {
                    web.postDelayed({
                        if (webLoginInvoke != null) resolveWebLogin(web, startUrl)
                    }, 1500)
                }
            }
            web.loadUrl(startUrl)
            // 兜底：页面迟迟不 finished（长连接）6 秒后强制收尾
            web.postDelayed({
                if (webLoginInvoke != null) resolveWebLogin(web, startUrl)
            }, 6000)
            return
        }
        resolveWebLogin(web, startUrl)
    }

    private fun resolveWebLogin(web: WebView, startUrl: String) {
        val parts = captureWebCookies(web, startUrl)
        val ret = JSObject()
        ret.put("cancelled", false)
        ret.put("url", web.url ?: startUrl)
        ret.put("cookies", parts.entries.joinToString("; ") { "${it.key}=${it.value}" })
        // 回传 WebView 实际 UA：cf_clearance 绑它，前端保存后带 cookie
        // 请求强制用它覆盖源自拼的桌面 UA
        ret.put("userAgent", web.settings.userAgentString ?: "")
        val inv = webLoginInvoke; webLoginInvoke = null
        webLoginRetried = false
        removeWebLoginView(web)
        inv?.resolve(ret)
    }

    private fun closeWebLogin(cancelled: Boolean) {
        val inv = webLoginInvoke; webLoginInvoke = null
        removeWebLoginView(null)
        if (cancelled && inv != null) {
            val ret = JSObject(); ret.put("cancelled", true); ret.put("cookies", "")
            inv.resolve(ret)
        }
    }

    private fun removeWebLoginView(web: WebView?) {
        try {
            (webLoginView?.parent as? android.view.ViewGroup)?.removeView(webLoginView)
        } catch (e: Exception) { }
        webLoginView = null
        try { web?.destroy() } catch (e: Exception) { }
    }

    /** 清除 WebView 里该站 cookie（与前端清 jar 配套，免得下次打开还是旧登录态） */
    @Command
    fun webCookiesClear(invoke: Invoke) {
        val args = invoke.parseArgs(WebCookiesArgs::class.java)
        val url = args.url?.trim().orEmpty()
        activity.runOnUiThread {
            try {
                val cm = CookieManager.getInstance()
                // 裸域/www 变体都清，父域种的 cf_clearance 不留尾巴
                for (u in cookieUrlVariants(url)) {
                    cm.getCookie(u)?.split(";")?.forEach { part ->
                        val name = part.substringBefore('=').trim()
                        if (name.isNotEmpty()) {
                            cm.setCookie(u, "$name=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/")
                        }
                    }
                }
                cm.flush()
                invoke.resolve()
            } catch (e: Exception) {
                invoke.reject("清除网页 cookie 失败：${e.message ?: e.javaClass.simpleName}")
            }
        }
    }

    /** 安卓原生网络栈请求（HttpURLConnection，BoringSSL TLS）。
     *  cf_clearance 绑 UA+IP 且 CF 看 TLS 指纹，Rust rustls 指纹与
     *  Chrome 差太远、带 cookie 仍可能 403（哔哩轻小说真机）；带验证
     *  cookie 的书源请求走这条，与 WebView 同属安卓原生栈。
     *  手动跟重定向（保 Cookie 头、收集 Set-Cookie），按 charset 解码。 */
    @Command
    fun webFetch(invoke: Invoke) {
        val args = invoke.parseArgs(WebFetchArgs::class.java)
        val startUrl = args.url?.trim().orEmpty()
        if (!startUrl.startsWith("http")) { invoke.reject("webFetch 地址为空"); return }
        Thread {
            try {
                var method = (args.method ?: "GET").uppercase()
                var url = startUrl
                var body = args.body
                val setCookies = mutableListOf<String>()
                var status = 0
                var respBody = ""
                var respHeaders = JSObject()
                for (hop in 0..5) {
                    val conn = URL(url).openConnection() as HttpURLConnection
                    conn.instanceFollowRedirects = false
                    conn.connectTimeout = 15000
                    conn.readTimeout = 20000
                    conn.requestMethod = method
                    args.headers?.forEach { (k, v) -> conn.setRequestProperty(k, v) }
                    if (body != null && method != "GET" && method != "HEAD") {
                        conn.doOutput = true
                        conn.outputStream.use { it.write(body!!.toByteArray(Charsets.UTF_8)) }
                    }
                    status = conn.responseCode
                    conn.headerFields.forEach { (k, vs) ->
                        if (k == null) return@forEach
                        if (k.equals("set-cookie", true)) setCookies.addAll(vs)
                        else respHeaders.put(k.lowercase(), vs.joinToString(", "))
                    }
                    if (setCookies.isNotEmpty()) {
                        respHeaders.put("set-cookie", setCookies.joinToString(", "))
                    }
                    val location = conn.getHeaderField("Location")
                    if (status in 301..308 && location != null && hop < 5) {
                        url = URL(URL(url), location).toString()
                        if (status == 303 || ((status == 301 || status == 302) && method == "POST")) {
                            method = "GET"; body = null
                        }
                        conn.disconnect()
                        continue
                    }
                    val stream = if (status >= 400) conn.errorStream else conn.inputStream
                    val bytes = stream?.readBytes() ?: ByteArray(0)
                    val charset = conn.contentType
                        ?.substringAfter("charset=", "")?.trim()?.trim('"', '\'')
                        ?.takeIf { it.isNotEmpty() }
                        ?: sniffCharset(bytes)
                    respBody = try {
                        String(bytes, charset(charset))
                    } catch (e: Exception) {
                        String(bytes, Charsets.UTF_8)
                    }
                    conn.disconnect()
                    break
                }
                val ret = JSObject()
                ret.put("status", status)
                ret.put("body", respBody)
                ret.put("headers", respHeaders)
                invoke.resolve(ret)
            } catch (e: Exception) {
                invoke.reject("原生请求失败：${e.message ?: e.javaClass.simpleName}")
            }
        }.start()
    }

    private fun sniffCharset(bytes: ByteArray): String {
        val head = String(bytes, 0, minOf(bytes.size, 2048), Charsets.ISO_8859_1).lowercase()
        val i = head.indexOf("charset")
        if (i >= 0) {
            val rest = head.substring(i + 7).trimStart('=', '"', '\'', ' ')
            val label = rest.takeWhile { it.isLetterOrDigit() || it == '-' || it == '_' }
            if (label.isNotEmpty()) return label
        }
        return "UTF-8"
    }
}
