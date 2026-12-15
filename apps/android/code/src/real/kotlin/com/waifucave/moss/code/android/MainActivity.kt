package com.waifucave.moss.code.android

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import com.waifucave.moss.phone.engine.Engines
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.Foreground
import com.waifucave.moss.phone.ui.MossCodeApp

/**
 * The real build's activity: the shared core's client, one per process, and the app's root. It reads nothing from the
 * Intent that started it (the launcher's, or any other app's): no screen, scenario, draft, file or code comes in that way.
 */
class MainActivity : ComponentActivity() {
    private val foreground = Foreground()
    private val keeper by lazy { BackgroundKeeper(this, foreground) }
    private val notificationPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { /* granted or not, the service runs */ }

    override fun onStart() { super.onStart(); keeper.onStart() }
    override fun onStop() { keeper.onStop(isChangingConfigurations); super.onStop() }

    /** Once, the first time the bar has something on it: the permission the keep-current line needs. A refusal changes nothing else. */
    private fun askNotifications() {
        if (Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return
        val prefs = getSharedPreferences("moss.code.asked", MODE_PRIVATE)
        if (prefs.getBoolean("notifications", false)) return
        prefs.edit().putBoolean("notifications", true).apply()
        notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val engine = Engines.client(this, PhoneApp.code)
        setContent { MossCodeApp(engine, foreground = foreground, askNotifications = ::askNotifications) }
    }
}
