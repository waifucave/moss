package com.waifucave.moss.code.android

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.waifucave.moss.phone.engine.Engines
import com.waifucave.moss.phone.model.PairingLink
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.MossCodeApp
import com.waifucave.moss.phone.ui.PairingLinkInbox

/**
 * The real build's activity: the shared core's client, one per process, and the app's root. It reads no screen, scenario,
 * draft, file or code from the Intent that started it (the launcher's, or any other app's). The one thing it takes from an
 * Intent is the address of an App Link (`https://moss.waifucave.com/pair/code#...`, the pairing QR opened from the phone's
 * own Camera), and only from a VIEW intent: it is read by the same parser as a scan ([PairingLink]) and handed to the pairing
 * flow only while the phone is not paired, which first asks "Pair this phone with a computer?" and dials after the tap.
 */
class MainActivity : ComponentActivity() {
    private val links = PairingLinkInbox()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val engine = Engines.client(this, PhoneApp.code)
        // A recreation (a turned screen) keeps the Intent it was started with: that link was taken the first time.
        if (savedInstanceState == null) offer(intent)
        setContent { MossCodeApp(engine, links = links) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        offer(intent)
    }

    /**
     * Takes the link out of the Intent and clears it there: the link is a secret like the QR's text, so it is not left in the
     * Intent the task keeps (recents, a restart of the activity), and it is never logged or put in an error.
     */
    private fun offer(intent: Intent?) {
        if (intent == null) return
        links.offer(PairingLink.fromIntent(intent.action, intent.dataString))
        intent.data = null
        intent.action = null
        setIntent(intent)
    }
}
