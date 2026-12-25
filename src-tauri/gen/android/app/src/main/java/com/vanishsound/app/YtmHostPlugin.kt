package com.vanishsound.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.media.AudioManager
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.core.view.WindowCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import kotlin.concurrent.thread

@InvokeArg
class CreateArgs {
  lateinit var url: String
  lateinit var script: String
  var userAgent: String? = null
}

@InvokeArg
class UrlArgs {
  lateinit var url: String
}

@InvokeArg
class JsArgs {
  lateinit var js: String
}

@InvokeArg
class MediaArgs {
  var title: String = ""
  var artist: String = ""
  var art: String = ""
  var playing: Boolean = false
  var positionMs: Long = 0
  var durationMs: Long = 0
}

@InvokeArg
class BarsArgs {
  var light: Boolean = false
}

@InvokeArg
class NoticeArgs {
  lateinit var who: String
  var title: String = ""
  var body: String = ""
  var accept: String? = null
  var decline: String? = null
}

@InvokeArg
class PathArgs {
  lateinit var path: String
}

@InvokeArg
class CookieArgs {
  lateinit var urls: Array<String>
  lateinit var lines: Array<String>
}

@InvokeArg
class ShowArgs {
  var visible: Boolean = false
}

/**
 * The phone's sound engine: YouTube Music's web player in a second, hidden WebView behind the
 * app's own page (Android has no second window). Only Rust calls these commands (src/ytm/host.rs);
 * the app page has no permission for them, and this page gets no Tauri bridge at all.
 */
/** The agent runs on the player and on Google's EU cookie-consent page (agent.js handles both). */
private val AGENT_ORIGINS = setOf(
  "https://music.youtube.com",
  "https://consent.youtube.com",
  "https://consent.google.com",
)

/**
 * Keeps playing when the app is hidden: Chromium pauses media of a WebView whose window it
 * thinks is hidden, so this view always reports its window as visible.
 */
private class AlwaysVisibleWebView(ctx: Activity) : WebView(ctx) {
  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(View.VISIBLE)
  }

  // Nothing may pause the player page (the app's lifecycle pauses its own WebView, not this one).
  override fun onPause() {}
}

/** The page side of the same: YouTube Music pauses itself when the page turns hidden. */
private const val ALWAYS_VISIBLE = """
(() => {
  try {
    Object.defineProperty(Document.prototype, "hidden", { get: () => false, configurable: true });
    Object.defineProperty(Document.prototype, "visibilityState", { get: () => "visible", configurable: true });
    const stop = (e) => e.stopImmediatePropagation();
    document.addEventListener("visibilitychange", stop, true);
    window.addEventListener("visibilitychange", stop, true);
    window.addEventListener("pagehide", stop, true);
    window.addEventListener("blur", stop, true);
    // Page Lifecycle API and focus: the same signals under other names.
    document.addEventListener("freeze", stop, true);
    document.addEventListener("webkitvisibilitychange", stop, true);
    Object.defineProperty(Document.prototype, "webkitHidden", { get: () => false, configurable: true });
    Object.defineProperty(Document.prototype, "webkitVisibilityState", { get: () => "visible", configurable: true });
    Document.prototype.hasFocus = () => true;
  } catch (_) {}
})();
"""

@TauriPlugin
class YtmHostPlugin(private val activity: Activity) : Plugin(activity) {
  private var web: WebView? = null
  private var script = ""
  private var startScript = false

  @Volatile private var currentUrl = ""
  @Volatile private var loads = 0

  // Full size even when hidden: YouTube Music's player does not load in a tiny viewport.
  // "Hidden" means under the app's own page, which covers it.
  private fun full() = FrameLayout.LayoutParams(
    ViewGroup.LayoutParams.MATCH_PARENT,
    ViewGroup.LayoutParams.MATCH_PARENT,
  )

  private fun root(): ViewGroup = activity.findViewById(android.R.id.content)

  @SuppressLint("SetJavaScriptEnabled")
  private fun ensure(args: CreateArgs): WebView {
    web?.let { return it }
    val w = AlwaysVisibleWebView(activity)
    w.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      mediaPlaybackRequiresUserGesture = false
      args.userAgent?.let { userAgentString = it }
    }
    CookieManager.getInstance().setAcceptCookie(true)
    CookieManager.getInstance().setAcceptThirdPartyCookies(w, true)
    script = ALWAYS_VISIBLE + "\n" + args.script
    if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
      WebViewCompat.addDocumentStartJavaScript(w, script, AGENT_ORIGINS)
      startScript = true
    }
    w.webViewClient = object : WebViewClient() {
      // Only https pages; app links (intent:, market:) stay out.
      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
        request.url.scheme != "https"

      override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
        currentUrl = url
      }

      override fun onPageFinished(view: WebView, url: String) {
        currentUrl = url
        if (!startScript && AGENT_ORIGINS.any { url.startsWith("$it/") }) {
          view.evaluateJavascript(script, null)
        }
        loads++
      }

      // YouTube Music is a single-page app: track its in-page navigation too.
      override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
        currentUrl = url
      }
    }
    w.webChromeClient = WebChromeClient()
    // The view is never on screen: keep its renderer at full priority anyway (sound, buffering).
    if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
      w.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
    }
    // Behind the app's page: plays sound, never seen, never touched.
    root().addView(w, 0, full())
    web = w
    return w
  }

  /**
   * The app went to the background (home, app switch, screen lock). The activity pauses its own
   * WebView, and Chromium can then pause timers for the whole renderer that the player page shares
   * with it: playback stops when the few seconds already buffered run out. Undo that for the player
   * (and the app page, which picks the next track) every time.
   */
  private fun keepRunning() {
    activity.runOnUiThread {
      val w = web ?: return@runOnUiThread
      w.onResume()
      w.resumeTimers()
      val r = root()
      for (i in 0 until r.childCount) {
        val v = r.getChildAt(i)
        if (v is WebView && v !== w) v.onResume()
        if (v is ViewGroup) for (j in 0 until v.childCount) (v.getChildAt(j) as? WebView)?.takeIf { it !== w }?.onResume()
      }
    }
  }

  override fun onPause() = keepRunning()
  override fun onStop() = keepRunning()

  @Command
  fun create(invoke: Invoke) {
    val args = invoke.parseArgs(CreateArgs::class.java)
    activity.runOnUiThread {
      ensure(args).loadUrl(args.url)
      invoke.resolve()
    }
  }

  @Command
  fun navigate(invoke: Invoke) {
    val args = invoke.parseArgs(UrlArgs::class.java)
    activity.runOnUiThread {
      web?.loadUrl(args.url)
      invoke.resolve()
    }
  }

  @Command
  fun eval(invoke: Invoke) {
    val args = invoke.parseArgs(JsArgs::class.java)
    activity.runOnUiThread {
      val w = web
      if (w == null) {
        invoke.resolve(JSObject().apply { put("result", "null") })
      } else {
        w.evaluateJavascript(args.js) { res ->
          invoke.resolve(JSObject().apply { put("result", res ?: "null") })
        }
      }
    }
  }

  @Command
  fun state(invoke: Invoke) {
    invoke.resolve(JSObject().apply {
      put("url", currentUrl)
      put("loads", loads)
      put("exists", web != null)
      val pressed = JSArray()
      while (true) pressed.put(MediaService.actions.poll() ?: break)
      put("actions", pressed)
      put("audio", otherAudio())
    })
  }

  /**
   * What else uses the sound right now. "music" counts our own sound too, so Rust looks at it only
   * while the system holds us paused (control.rs, Interruption). Needs no permission.
   */
  private fun otherAudio(): String {
    val am = activity.getSystemService(AudioManager::class.java) ?: return ""
    return when {
      am.mode != AudioManager.MODE_NORMAL -> "call"
      am.isMusicActive -> "music"
      else -> ""
    }
  }

  /** The media notification; it also keeps the app playing with the screen off. */
  @Command
  fun media(invoke: Invoke) {
    val a = invoke.parseArgs(MediaArgs::class.java)
    MediaService.update(activity, NowPlaying(a.title, a.artist, a.art, a.playing, a.positionMs, a.durationMs))
    invoke.resolve()
  }

  @Command
  fun notice(invoke: Invoke) {
    Notices.show(activity, invoke.parseArgs(NoticeArgs::class.java))
    invoke.resolve()
  }

  /** The clock and the battery over the app: dark on a light theme, white on a dark one. */
  @Command
  fun bars(invoke: Invoke) {
    val light = invoke.parseArgs(BarsArgs::class.java).light
    activity.runOnUiThread {
      WindowCompat.getInsetsController(activity.window, activity.window.decorView).apply {
        isAppearanceLightStatusBars = light
        isAppearanceLightNavigationBars = light
      }
      invoke.resolve()
    }
  }

  @Command
  fun installApk(invoke: Invoke) {
    val apk = File(invoke.parseArgs(PathArgs::class.java).path)
    thread {
      runCatching { Updater.install(activity.applicationContext, apk) }
        .onSuccess { invoke.resolve() }
        .onFailure { invoke.reject("Android не принял обновление: ${it.message}") }
    }
  }

  /** A tap on a friend's notification, with the app closed (load) or open (onNewIntent). */
  private fun takeNotice(intent: Intent?) {
    val action = intent?.getStringExtra(Notices.EXTRA) ?: return
    intent.removeExtra(Notices.EXTRA)
    // Any app can start this activity: opening a chat is all it may ask for.
    if (!action.startsWith("social:open:")) return
    MediaService.actions.add(action)
  }

  override fun load(webView: WebView) = takeNotice(activity.intent)
  override fun onNewIntent(intent: Intent) = takeNotice(intent)

  @Command
  fun cookies(invoke: Invoke) {
    val args = invoke.parseArgs(UrlArgs::class.java)
    invoke.resolve(JSObject().apply { put("cookies", CookieManager.getInstance().getCookie(args.url) ?: "") })
  }

  /** The sign-in handed over from the computer (src/handoff.rs). */
  @Command
  fun setCookies(invoke: Invoke) {
    val args = invoke.parseArgs(CookieArgs::class.java)
    val cm = CookieManager.getInstance()
    cm.setAcceptCookie(true)
    for (i in args.urls.indices) cm.setCookie(args.urls[i], args.lines[i])
    cm.flush()
    invoke.resolve()
  }

  /** Full screen over the app (Google sign-in) or back behind it. */
  @Command
  fun show(invoke: Invoke) {
    val args = invoke.parseArgs(ShowArgs::class.java)
    activity.runOnUiThread {
      web?.let { w ->
        root().removeView(w)
        if (args.visible) root().addView(w, full()) else root().addView(w, 0, full())
        if (args.visible) w.requestFocus()
      }
      invoke.resolve()
    }
  }

  @Command
  fun clear(invoke: Invoke) {
    activity.runOnUiThread {
      CookieManager.getInstance().removeAllCookies(null)
      CookieManager.getInstance().flush()
      WebStorage.getInstance().deleteAllData()
      web?.clearCache(true)
      invoke.resolve()
    }
  }
}
