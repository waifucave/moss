package com.waifucave.moss.phone.model

/**
 * When the app is put away, a foreground service of type `remoteMessaging` keeps the link to the computer current for a while:
 * MOSS Code's tab bar sessions, and MOSS's bots. This is its decisions, with no Android in it (the service and the activity ask; tests call it
 * with a clock).
 *
 * It starts when the app leaves the front with something on the bar; it stops when the person is back in front, when the bar is
 * empty, or when [GRACE_MS] has passed since the app left.
 */
class KeepCurrent(private val now: () -> Long) {
    companion object {
        /** How long the app stays current after it leaves the front: 10 minutes. */
        const val GRACE_MS = 10L * 60_000
        fun notificationTitle(sessions: Int): String = if (sessions == 1) "Keeping 1 session current" else "Keeping $sessions sessions current"
        /** The line's title for [app]: MOSS Code keeps its bar's sessions, MOSS its bots. */
        fun notificationTitle(count: Int, app: PhoneApp): String = when (app) {
            PhoneApp.code -> notificationTitle(count)
            PhoneApp.moss -> if (count == 1) "Keeping 1 bot current" else "Keeping $count bots current"
        }
    }

    enum class Decision { Start, Keep, Stop, Nothing }

    private var leftAt: Long? = null
    val running: Boolean get() = leftAt != null

    /** The app left the front (the last visible activity stopped). */
    fun left(barSessions: Int): Decision {
        if (barSessions <= 0) return Decision.Nothing
        if (leftAt != null) return Decision.Keep
        leftAt = now()
        return Decision.Start
    }

    /** The app is back in front. */
    fun returned(): Decision {
        if (leftAt == null) return Decision.Nothing
        leftAt = null
        return Decision.Stop
    }

    /** The service looks again (the bar changed, or its timer fired). */
    fun check(barSessions: Int): Decision {
        val at = leftAt ?: return Decision.Nothing
        if (barSessions <= 0 || now() - at >= GRACE_MS) { leftAt = null; return Decision.Stop }
        return Decision.Keep
    }

    /** Milliseconds until the grace ends, for the service's timer; 0 when it is not running. */
    fun remainingMs(): Long {
        val at = leftAt ?: return 0
        return maxOf(0L, GRACE_MS - (now() - at))
    }
}

/**
 * What the app tells its service: how many things it keeps current now (MOSS Code: the sessions on its tab bar; MOSS: its bots).
 * The root writes it; the service reads it and stops itself when it is zero.
 */
object KeepCount {
    @Volatile var value: Int = 0
    @Volatile var listener: ((Int) -> Unit)? = null
    fun set(n: Int) { if (value != n) { value = n; listener?.invoke(n) } }
}
