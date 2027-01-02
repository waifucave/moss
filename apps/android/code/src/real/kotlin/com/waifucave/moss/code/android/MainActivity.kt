package com.waifucave.moss.code.android

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.content.Intent
import android.os.Bundle
import android.view.KeyEvent
import android.view.KeyboardShortcutGroup
import android.view.Menu
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import com.waifucave.moss.phone.demo.OffersDemo
import com.waifucave.moss.phone.engine.Engines
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.BackgroundKeeper
import com.waifucave.moss.phone.ui.Foreground
import com.waifucave.moss.phone.ui.MossCodeApp
import com.waifucave.moss.phone.ui.PairingLinkInbox
import com.waifucave.moss.phone.ui.PhoneKeys
import com.waifucave.moss.phone.ui.takePairingLink

/**
 * The real build's activity: the shared core's client, one per process, and the app's root. It reads no screen, scenario,
 * draft, file or code from the Intent that started it (the launcher's, or any other app's). The one thing it takes from an
 * Intent is the address of an App Link (`https://moss.waifucave.com/pair/code#...`, the pairing QR opened from the phone's
 * own Camera), and only from a VIEW intent: it is read by the same parser as a scan ([PairingLink]) and handed to the pairing
 * flow only while the phone is not paired, which goes on with it as with a scan: the one confirm is the environment's.
 */
class MainActivity : ComponentActivity() {
    private val foreground = Foreground()
    private val keeper by lazy { BackgroundKeeper(this, foreground, PhoneApp.code) }
    private val notificationPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { /* granted or not, the service runs */ }

    override fun onUserInteraction() { super.onUserInteraction(); Engines.client(this, PhoneApp.code).userInput() }
    override fun onStart() { super.onStart(); keeper.onStart(); Engines.client(this, PhoneApp.code).pushForeground(true) }
    override fun onStop() { Engines.client(this, PhoneApp.code).pushForeground(false); keeper.onStop(isChangingConfigurations); super.onStop() }

    /** Once, the first time the bar has something on it: the permission the keep-current line needs. A refusal changes nothing else. */
    private fun askNotifications() {
        if (Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return
        val prefs = getSharedPreferences("moss.code.asked", MODE_PRIVATE)
        if (prefs.getBoolean("notifications", false)) return
        prefs.edit().putBoolean("notifications", true).apply()
        notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
    }
    private val links = PairingLinkInbox()

    /** An attached keyboard's shortcuts come before the views; the system lists them when it is asked (Meta with /). */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean = PhoneKeys.handle(event) || super.dispatchKeyEvent(event) || PhoneKeys.late(event)
    override fun onProvideKeyboardShortcuts(data: MutableList<KeyboardShortcutGroup>?, menu: Menu?, deviceId: Int) {
        super.onProvideKeyboardShortcuts(data, menu, deviceId)
        PhoneKeys.provide(data)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val engine = Engines.client(this, PhoneApp.code)
        // A recreation (a turned screen) keeps the Intent it was started with: that link was taken the first time.
        if (savedInstanceState == null) offer(intent)
        setContent {
            OffersDemo(PhoneApp.code, links) {
                MossCodeApp(engine, foreground = foreground, askNotifications = ::askNotifications, links = links)
            }
            com.waifucave.moss.phone.browser.PhoneBrowserSheet(engine.phoneBrowser)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        offer(intent)
    }

    /** The link is taken out of the Intent and cleared there (`takePairingLink`). */
    private fun offer(intent: Intent?) {
        if (intent == null) return
        takePairingLink(intent, links)
        setIntent(intent)
    }
}
