package com.waifucave.moss.phone.model

import java.net.URI
import java.net.URISyntaxException

/** What a scanned, pasted or opened text is, for the app that read it. */
sealed class PairingInput {
    /**
     * The pairing code to hand to the engine: exactly what an older computer's QR carries, or what a link carried in its
     * fragment. The engine's own check of its shape and expiry follows, the same for both.
     */
    data class Code(val text: String) : PairingInput()
    /** A pairing link made for the other phone app: this app does not pair with it, and says which app does. */
    data class OtherApp(val app: PhoneApp) : PairingInput()
    /** A web address that is not one of MOSS's pairing links (another host, another path, no code, a garbled one). */
    data object Unreadable : PairingInput()
}

/**
 * The pairing link the computer's QR carries, `https://moss.waifucave.com/pair/moss#<code>` (`/pair/code#<code>` for MOSS
 * Code), read the same way whether the in-app scanner saw it, the person pasted it or the system opened it from the phone's
 * own Camera (an Android App Link). The code is the link's fragment, which no web server ever sees. The computer's code does
 * not say which phone app it is for (the phone says it in its hello), so the computer's pairing screen asks, and the link is
 * at that app's own path. A text that is not a web address is passed on untouched, so the raw code an older computer shows
 * still works. The iPhone's `PairingAddress` reads the same way.
 *
 * Nothing here pairs or touches the network: text in, a verdict out.
 */
object PairingLink {
    const val HOST = "moss.waifucave.com"
    /** The most a code's fragment may hold (the engine's own limit on a code, with room for the prefix). */
    private const val LONGEST = 8192 + 64
    private val fragmentText = Regex("^[A-Za-z0-9_:=-]+$")

    fun resolve(text: String, app: PhoneApp): PairingInput {
        val t = text.trim()
        val lower = t.lowercase()
        // Anything that is not a web address is the raw code: the engine's check of it decides.
        if (!lower.startsWith("https:") && !lower.startsWith("http:")) return PairingInput.Code(t)
        val uri = try { URI(t) } catch (_: URISyntaxException) { return PairingInput.Unreadable }
        if (uri.scheme?.lowercase() != "https" || uri.host?.lowercase() != HOST || uri.rawUserInfo != null || uri.port != -1 || uri.rawQuery != null) return PairingInput.Unreadable
        val target = when (uri.rawPath) {
            "/pair/moss", "/pair/moss/" -> PhoneApp.moss
            "/pair/code", "/pair/code/" -> PhoneApp.code
            else -> return PairingInput.Unreadable
        }
        if (target != app) return PairingInput.OtherApp(target)
        val f = uri.rawFragment
        if (f.isNullOrEmpty() || f.length > LONGEST || !fragmentText.matches(f)) return PairingInput.Unreadable
        return PairingInput.Code(f)
    }

    /**
     * A text the SYSTEM handed over as a link (an Intent from the Camera or another app): only a web address that is one of MOSS's
     * own pairing links is read. A raw code is never taken this way (it comes only from a scan or a paste inside the app), so
     * another app cannot hand the pairing screen a code through the activity's VIEW door.
     */
    fun resolveOpened(text: String, app: PhoneApp): PairingInput =
        if (text.trim().lowercase().startsWith("https://")) resolve(text, app) else PairingInput.Unreadable

    /** A link as the computer's QR carries it, for pictures and tests on the fake. */
    fun link(app: PhoneApp, code: String): String = "https://$HOST/pair/${if (app == PhoneApp.moss) "moss" else "code"}#$code"

    /** What an Android Intent hands the app: only a VIEW intent's data is a link; nothing else any app starts it with is read. */
    fun fromIntent(action: String?, data: String?): String? = if (action == "android.intent.action.VIEW") data else null
}
