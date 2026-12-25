package com.vanishsound.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.graphics.drawable.Icon
import android.os.Build
import java.io.File

/**
 * Notifications about friends. A button or a tap is queued in [AppActions.pending] as
 * "social:<action>:<friend id>", like the player's buttons; Rust collects them (src/notify.rs).
 */
object Notices {
  private const val CHANNEL = "friends"
  private const val ID = 21
  const val EXTRA = "vanish.notice"

  fun show(ctx: Context, a: NoticeArgs) {
    val nm = ctx.getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(CHANNEL) == null) {
      nm.createNotificationChannel(
        NotificationChannel(CHANNEL, "Друзья: сообщения и заявки", NotificationManager.IMPORTANCE_HIGH)
      )
    }
    @Suppress("DEPRECATION")
    val b = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(ctx, CHANNEL) else Notification.Builder(ctx)
    b.setSmallIcon(android.R.drawable.stat_notify_chat)
      .setContentTitle(a.title)
      .setContentText(a.body)
      .setStyle(Notification.BigTextStyle().bigText(a.body))
      .setAutoCancel(true)
      .setCategory(Notification.CATEGORY_MESSAGE)
      .setContentIntent(
        PendingIntent.getActivity(
          ctx, a.who.hashCode(),
          Intent(ctx, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(EXTRA, "social:open:${a.who}"),
          PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
      )
    a.accept?.let { b.addAction(button(ctx, it, "accept", a.who)) }
    a.decline?.let { b.addAction(button(ctx, it, "decline", a.who)) }
    // One notification per friend: a new message replaces the previous one.
    nm.notify(a.who, ID, b.build())
  }

  private fun button(ctx: Context, text: String, action: String, who: String): Notification.Action {
    val pi = PendingIntent.getBroadcast(
      ctx, "$action:$who".hashCode(),
      Intent(ctx, NoticeReceiver::class.java).putExtra(EXTRA, "social:$action:$who").putExtra("who", who),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    return Notification.Action.Builder(Icon.createWithResource(ctx, android.R.drawable.stat_notify_chat), text, pi).build()
  }

  fun cancel(ctx: Context, who: String) =
    ctx.getSystemService(NotificationManager::class.java).cancel(who, ID)
}

class NoticeReceiver : BroadcastReceiver() {
  override fun onReceive(ctx: Context, intent: Intent) {
    intent.getStringExtra(Notices.EXTRA)?.let { AppActions.pending.add(it) }
    intent.getStringExtra("who")?.let { Notices.cancel(ctx, it) }
  }
}

/** Installs a downloaded update. Android checks that it is signed with the same key. */
object Updater {
  fun install(ctx: Context, apk: File) {
    val installer = ctx.packageManager.packageInstaller
    val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
    params.setAppPackageName(ctx.packageName)
    params.setSize(apk.length())
    // Android 12+: no question once this app has installed itself before.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
    }
    installer.openSession(installer.createSession(params)).use { session ->
      session.openWrite("update", 0, apk.length()).use { out ->
        apk.inputStream().use { it.copyTo(out) }
        session.fsync(out)
      }
      // The installer adds the result to this intent, so it has to be mutable.
      val flags = PendingIntent.FLAG_UPDATE_CURRENT or
        (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
      val done = PendingIntent.getBroadcast(ctx, 0, Intent(ctx, InstallReceiver::class.java), flags)
      session.commit(done.intentSender)
    }
    apk.delete()
  }
}

class InstallReceiver : BroadcastReceiver() {
  override fun onReceive(ctx: Context, intent: Intent) {
    when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
      PackageInstaller.STATUS_PENDING_USER_ACTION -> {
        @Suppress("DEPRECATION")
        val ask = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
        runCatching { ctx.startActivity(ask!!.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
          .onFailure { AppActions.pending.add("update:Android не показал окно установки. Откройте приложение и нажмите «Обновить» ещё раз") }
      }
      PackageInstaller.STATUS_SUCCESS -> {}
      PackageInstaller.STATUS_FAILURE_ABORTED -> AppActions.pending.add("update:Установка обновления отменена")
      else -> AppActions.pending.add(
        "update:" + (intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "Android не установил обновление")
      )
    }
  }
}


/** Tap and reply actions for the main window. No foreground audio service. */
internal object AppActions {
  val pending = java.util.concurrent.ConcurrentLinkedQueue<String>()
}
