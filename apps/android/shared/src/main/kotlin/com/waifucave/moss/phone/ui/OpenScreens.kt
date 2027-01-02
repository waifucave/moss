package com.waifucave.moss.phone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.staticCompositionLocalOf

/**
 * The computers' screens that stand open in the app, held at its root, for when Android starts the window again or ended the app behind the person's back: they
 * come back where they were, on the same computer. Each page writes itself down while it is there ([Stands]).
 */
class OpenScreens {
    /** The host whose own screen is watched from Settings. */
    var own: String? = null
    /** The environment whose screen was opened by its name; empty: the choice among several. */
    var environment: String? = null
    /** The page a card in a conversation opened. */
    var page: Page? = null
    /** Whom the person has taken a screen over from. */
    var held: Held? = null
    /** The display that was chosen there, where it isn't the main one. */
    var display: Long? = null

    /** [of]: the bot or the coding session; [computer] and [tab]: what its card showed. */
    data class Page(val of: String, val computer: String?, val tab: String?)
    /** [on]: another environment than the one this phone is connected to. */
    data class Held(val of: String, val on: String?)

    companion object {
        /** A screen that was in the person's hands is taken again for as long as this after they were gone; later it is theirs to take again. */
        const val AGAIN_MS = 60_000L

        internal fun saver(now: () -> Long = System::currentTimeMillis): Saver<OpenScreens, Any> = listSaver<OpenScreens, String?>(
            save = { listOf(it.own, it.environment, it.page?.of, it.page?.computer, it.page?.tab, it.held?.of, it.held?.on, it.display?.toString(), now().toString()) },
            restore = { s ->
                OpenScreens().apply {
                    own = s[0]; environment = s[1]; display = s[7]?.toLongOrNull()
                    page = s[2]?.let { Page(it, s[3], s[4]) }
                    held = s[5]?.takeIf { now() - (s[8]?.toLongOrNull() ?: 0) in 0..AGAIN_MS }?.let { Held(it, s[6]) }
                }
            },
        )
    }
}

val LocalOpenScreens = staticCompositionLocalOf<OpenScreens?> { null }

/** Written down for as long as this stands in the page. (What Android keeps is saved before the window goes, and with it what stood there.) */
@Composable
internal fun Stands(kept: OpenScreens?, vararg what: Any?, put: OpenScreens.() -> Unit, gone: OpenScreens.() -> Unit) {
    DisposableEffect(kept, *what) {
        kept?.put()
        onDispose { kept?.gone() }
    }
}
