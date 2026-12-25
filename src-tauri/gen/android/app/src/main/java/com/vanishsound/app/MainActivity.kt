package com.vanishsound.app

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // Android 13+: friend notifications needs the user's permission.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
      checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) {
      requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
    }
  }

  // Hardware Back: wry first walks the WebView history (the UI pushes an entry for every
  // open sheet / sub-page, so Back closes those). Only when there is nothing left to go back
  // to does it land here - send the app to the background instead of finishing the activity,
  // the visible embed is stopped when the activity loses visibility.
  @Deprecated("Called by WryActivity's OnBackPressedCallback when the WebView can't go back")
  @Suppress("DEPRECATION")
  override fun onBackPressed() {
    moveTaskToBack(true)
  }
}
