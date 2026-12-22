package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.ConnectionState
import com.waifucave.moss.phone.model.EngineEvent
import com.waifucave.moss.phone.model.LinkReach
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What the screens say while the link comes back: one quiet line in the status line's style. */
const val RECONNECTING_TEXT = "Reconnecting…"

/**
 * The link as the person should see it when the app comes back from the background. Back in front, the phone dials the computer at
 * once (the core probes a live link and redials a dead one, without waiting out its backoff). Until the link is up again the
 * screens keep what they last showed, with a quiet "Reconnecting…" line instead of the "Can't reach" notice: for [WINDOW_MS] after
 * the app came back or the link dropped. Past that, with the link still down, the screens show the notice as before.
 *
 * Both apps hold one, at their root; the activity tells the root when the app is back ([returnedToFront]).
 */
class LinkKeeper(
    private val client: EngineClient,
    private val scope: CoroutineScope,
    private val now: () -> Long = System::currentTimeMillis,
    /** How the app dials on its return: the client's own redial, or MOSS Code's bar (which also re-follows its sessions). */
    private val dial: suspend () -> Unit = { client.networkChanged() },
) {
    companion object {
        /** How long the quiet line stands in for the notice. */
        const val WINDOW_MS = 15_000L
    }

    /** The link is down and coming back: the screens show the last state with the quiet line. */
    var reconnecting by mutableStateOf(false)
        private set
    private var up = true
    private var markedAt: Long? = null
    private var timer: Job? = null
    private var running = false

    /** Follows the link: its state now, then each change. Runs until the caller's coroutine ends. */
    suspend fun run() {
        if (running) return
        running = true
        try {
            val initial = runCatching { client.connectionState() }.getOrDefault(ConnectionState.Connected)
            // The app starts with the link still being dialled: the same quiet line.
            if (initial != ConnectionState.Connected) { up = false; mark() }
            client.events().collect { e -> if (e is EngineEvent.Connection) heard(e.state) }
        } finally { running = false }
    }

    /** What the link said, as an event: dropping starts the window; coming up ends it. */
    fun heard(state: ConnectionState) {
        val nowUp = state == ConnectionState.Connected
        if (up && !nowUp) mark()
        up = nowUp
        update()
    }

    /** The app is back in front: the window starts again and the computer is dialled now. */
    suspend fun returnedToFront() {
        mark()
        client.inFront(true)
        dial()
    }

    /** The app was put away: the link dials less and less often until it is back. */
    suspend fun wentAway() = client.inFront(false)

    /** The link is down past the window, and the client still says it is too soon to tell: the quiet line stays. */
    private var tooSoon = false

    private fun mark() {
        markedAt = now()
        tooSoon = false
        update()
        timer?.cancel()
        timer = scope.launch {
            delay(WINDOW_MS)
            // "Can't reach" is said when it is true, not when a time is up.
            while (!up) {
                tooSoon = runCatching { client.linkReach() }.getOrDefault(LinkReach.CantReach) == LinkReach.Trying
                update()
                if (!tooSoon) return@launch
                delay(500)
            }
            update()
        }
    }

    private fun update() {
        val at = markedAt
        reconnecting = !up && at != null && (now() - at < WINDOW_MS || tooSoon)
    }
}
