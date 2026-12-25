package com.vanishsound.app

import android.app.Activity
import android.content.Intent
import android.webkit.CookieManager
import android.webkit.WebView
import androidx.core.view.WindowCompat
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
class UrlArgs {
  lateinit var url: String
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

/** Platform utilities only. This plugin never creates a WebView. */
@TauriPlugin
class YtmHostPlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun state(invoke: Invoke) {
    invoke.resolve(JSObject().apply {
      val pressed = JSArray()
      while (true) pressed.put(AppActions.pending.poll() ?: break)
      put("actions", pressed)
    })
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
    AppActions.pending.add(action)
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


  @Command
  fun clear(invoke: Invoke) {
    activity.runOnUiThread {
      val cookies = CookieManager.getInstance()
      cookies.removeAllCookies {
        cookies.flush()
        invoke.resolve()
      }
    }
  }
}
