package com.vanishsound.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.drawable.Icon
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.provider.Settings
import android.net.Uri
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentLinkedQueue
import kotlin.concurrent.thread

/** What the notification shows; sent from Rust through YtmHostPlugin.media. */
data class NowPlaying(
  val title: String,
  val artist: String,
  val art: String,
  val playing: Boolean,
  val positionMs: Long,
  val durationMs: Long,
)

/**
 * The media notification (play/pause, previous, next, seek) and the foreground service that keeps
 * the app playing with the screen off. Button presses are queued in [actions]; Rust collects them
 * with YtmHostPlugin.state and runs them like the desktop media keys.
 */
class MediaService : Service() {
  companion object {
    private const val CHANNEL = "playback"
    private const val ID = 7
    val actions = ConcurrentLinkedQueue<String>()

    @Volatile private var session: MediaSession? = null
    @Volatile private var now: NowPlaying? = null
    @Volatile private var running = false
    @Volatile private var artUrl = ""
    @Volatile private var artBitmap: Bitmap? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    /**
     * While music plays, keep the CPU and Wi-Fi awake (what ExoPlayer's WAKE_MODE_NETWORK does).
     * A foreground service alone does not: with the screen off the CPU and the Wi-Fi radio go to
     * sleep, the page stops downloading, and playback stops when its few seconds of buffer run out.
     */
    @Synchronized
    private fun keepAwake(ctx: Context, on: Boolean) {
      if (on) {
        if (wakeLock == null) {
          wakeLock = ctx.getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "VanishSound:playback")
            .apply { setReferenceCounted(false); acquire() }
        }
        if (wifiLock == null) {
          @Suppress("DEPRECATION")
          val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            else WifiManager.WIFI_MODE_FULL_HIGH_PERF
          wifiLock = ctx.getSystemService(WifiManager::class.java)
            ?.createWifiLock(mode, "VanishSound:playback")
            ?.apply { setReferenceCounted(false); acquire() }
        }
      } else {
        wakeLock?.takeIf { it.isHeld }?.release()
        wakeLock = null
        wifiLock?.takeIf { it.isHeld }?.release()
        wifiLock = null
      }
    }

    fun update(ctx: Context, info: NowPlaying) {
      val app = ctx.applicationContext
      now = info
      keepAwake(app, info.playing)
      val s = session ?: MediaSession(app, "VanishSound").also { ms ->
        ms.setCallback(object : MediaSession.Callback() {
          override fun onPlay() { actions.add("play") }
          override fun onPause() { actions.add("pause") }
          override fun onSkipToNext() { actions.add("next_track") }
          override fun onSkipToPrevious() { actions.add("prev_track") }
          override fun onSeekTo(pos: Long) { actions.add("seek:${pos / 1000.0}") }
        })
        ms.isActive = true
        session = ms
      }
      s.setMetadata(
        MediaMetadata.Builder()
          .putString(MediaMetadata.METADATA_KEY_TITLE, info.title)
          .putString(MediaMetadata.METADATA_KEY_ARTIST, info.artist)
          .putLong(MediaMetadata.METADATA_KEY_DURATION, info.durationMs)
          .apply { artBitmap?.takeIf { artUrl == info.art }?.let { putBitmap(MediaMetadata.METADATA_KEY_ART, it) } }
          .build()
      )
      s.setPlaybackState(
        PlaybackState.Builder()
          .setActions(
            PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
              PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS or PlaybackState.ACTION_SEEK_TO
          )
          .setState(
            if (info.playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED,
            info.positionMs,
            if (info.playing) 1f else 0f,
          )
          .build()
      )
      if (info.art.isNotEmpty() && info.art != artUrl) {
        artUrl = info.art
        artBitmap = null
        val wanted = info.art
        thread(isDaemon = true) {
          val bmp = runCatching {
            val c = URL(wanted).openConnection() as HttpURLConnection
            c.connectTimeout = 8000
            c.readTimeout = 8000
            c.inputStream.use { BitmapFactory.decodeStream(it) }
          }.getOrNull()
          if (bmp != null && artUrl == wanted) {
            artBitmap = bmp
            now?.let { update(app, it) }
          }
        }
      }
      if (info.playing) askBatteryExemption(app)
      // `running` follows the service itself (onCreate/onDestroy): if the system stopped it, the
      // next update starts it again. Without it the app is an ordinary background app, which
      // Android freezes about ten seconds after it is hidden.
      if (!running) {
        try {
          app.startForegroundService(Intent(app, MediaService::class.java))
        } catch (_: Exception) {
          // Not allowed from the background right now: the next update tries again.
        }
      } else {
        app.getSystemService(NotificationManager::class.java).notify(ID, build(app))
      }
    }

    /**
     * Once: ask Android to leave the app out of battery optimisation, so playback is not cut
     * with the screen off. The user can say no; playback still runs on the foreground service.
     */
    private fun askBatteryExemption(app: Context) {
      val prefs = app.getSharedPreferences("vanish", Context.MODE_PRIVATE)
      if (prefs.getBoolean("askedBattery", false)) return
      val pm = app.getSystemService(PowerManager::class.java)
      if (pm.isIgnoringBatteryOptimizations(app.packageName)) return
      prefs.edit().putBoolean("askedBattery", true).apply()
      runCatching {
        app.startActivity(
          Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${app.packageName}"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        )
      }
    }

    private fun action(ctx: Context, name: String, icon: Int, label: String): Notification.Action {
      val pi = PendingIntent.getService(
        ctx, name.hashCode(), Intent(ctx, MediaService::class.java).setAction(name),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      )
      return Notification.Action.Builder(Icon.createWithResource(ctx, icon), label, pi).build()
    }

    private fun build(ctx: Context): Notification {
      val nm = ctx.getSystemService(NotificationManager::class.java)
      if (nm.getNotificationChannel(CHANNEL) == null) {
        nm.createNotificationChannel(
          NotificationChannel(CHANNEL, "Воспроизведение", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) }
        )
      }
      val info = now
      val open = PendingIntent.getActivity(
        ctx, 0,
        Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE,
      )
      val playing = info?.playing == true
      return Notification.Builder(ctx, CHANNEL)
        .setSmallIcon(android.R.drawable.ic_media_play)
        .setContentTitle(info?.title ?: "Vanish Sound")
        .setContentText(info?.artist ?: "")
        .setLargeIcon(artBitmap)
        .setContentIntent(open)
        .setOngoing(playing)
        .setVisibility(Notification.VISIBILITY_PUBLIC)
        .addAction(action(ctx, "prev_track", android.R.drawable.ic_media_previous, "Назад"))
        .addAction(
          if (playing) action(ctx, "pause", android.R.drawable.ic_media_pause, "Пауза")
          else action(ctx, "play", android.R.drawable.ic_media_play, "Играть")
        )
        .addAction(action(ctx, "next_track", android.R.drawable.ic_media_next, "Вперёд"))
        .setStyle(
          Notification.MediaStyle()
            .setMediaSession(session?.sessionToken)
            .setShowActionsInCompactView(0, 1, 2)
        )
        .build()
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  /** Headphones unplugged or Bluetooth gone: pause instead of playing out loud. */
  private val noisy = object : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) { actions.add("pause") }
  }

  override fun onCreate() {
    super.onCreate()
    running = true
    registerReceiver(noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY))
  }

  override fun onDestroy() {
    running = false
    runCatching { unregisterReceiver(noisy) }
    super.onDestroy()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    intent?.action?.let { actions.add(it) }
    val n = build(this)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
    } else {
      startForeground(ID, n)
    }
    return START_NOT_STICKY
  }

  /** The app was swiped away: the player page is gone, so is the notification. */
  override fun onTaskRemoved(rootIntent: Intent?) {
    running = false
    keepAwake(this, false)
    session?.release()
    session = null
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }
}
