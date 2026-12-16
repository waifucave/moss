package com.waifucave.moss.code.android

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import com.waifucave.moss.phone.model.BarCount
import com.waifucave.moss.phone.model.KeepCurrent
import com.waifucave.moss.phone.ui.KeepNotification

/**
 * Keeps the link to the person's computer and the tab bar's sessions current for up to 10 minutes after the app leaves the front.
 * A foreground service of type `remoteMessaging` (the app keeps a live connection to the person's own computer to receive the
 * messages of the coding sessions they follow), with a low-importance notification "Keeping N sessions current". It starts
 * while the app is still visible (the activity's `onStop`, see [BackgroundKeeper]) and stops at 10 minutes, when the person is
 * back in front, or when the bar is empty. Its decisions are [KeepCurrent]'s, with the tests.
 */
class KeepCurrentService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private val plan = KeepCurrent { System.currentTimeMillis() }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val count = BarCount.value
        if (plan.left(count) == KeepCurrent.Decision.Nothing) { stopSelf(); return START_NOT_STICKY }
        try {
            startForegroundNow(notification(count))
        } catch (e: RuntimeException) {
            // Android refused (the app was not allowed to start it from where it was): carry on without it, and say so once.
            BackgroundKeeper.logRefusedOnce(e)
            stopSelf()
            return START_NOT_STICKY
        }
        BarCount.listener = { n -> handler.post { counted(n) } }
        handler.removeCallbacks(tick)
        handler.postDelayed(tick, plan.remainingMs())
        return START_NOT_STICKY
    }

    private val tick = object : Runnable {
        override fun run() { counted(BarCount.value) }
    }

    /** The bar changed size, or the timer fired: keep going (with the new count in the line), or stop. */
    private fun counted(n: Int) {
        when (plan.check(n)) {
            KeepCurrent.Decision.Stop, KeepCurrent.Decision.Nothing -> { stopForeground(STOP_FOREGROUND_REMOVE); stopSelf() }
            else -> {
                getSystemService(NotificationManager::class.java)?.notify(ID, notification(n))
                handler.removeCallbacks(tick)
                handler.postDelayed(tick, plan.remainingMs().coerceAtLeast(1_000))
            }
        }
    }

    override fun onDestroy() {
        handler.removeCallbacks(tick)
        BarCount.listener = null
        super.onDestroy()
    }

    private fun startForegroundNow(n: Notification) {
        // From Android 14 the type is declared in the call as well as in the manifest. The notification may be hidden when the
        // person has refused notifications (Android 13+): the service runs all the same.
        if (Build.VERSION.SDK_INT >= 34) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING) else startForeground(ID, n)
    }

    private fun notification(count: Int): Notification {
        getSystemService(NotificationManager::class.java)?.createNotificationChannel(KeepNotification.channel())
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return KeepNotification.builder(this, count, open).build()
    }

    companion object {
        const val ID = 41
    }
}

/**
 * The activity's part: when it stops (and it is not being recreated) with something on the bar, the service starts, while the
 * app is still visible, as Android 12 and newer require; when it starts again, the service is stopped. The activity tells the
 * app too, so it dials the computer at once when it comes back.
 */
class BackgroundKeeper(private val context: Context, private val foreground: com.waifucave.moss.phone.ui.Foreground) {
    private val plan = KeepCurrent { System.currentTimeMillis() }
    private val intent get() = Intent(context, KeepCurrentService::class.java)

    fun onStart() {
        foreground.inFront = true
        if (plan.returned() == KeepCurrent.Decision.Stop) context.stopService(intent)
    }

    fun onStop(changingConfigurations: Boolean) {
        if (changingConfigurations) return
        foreground.inFront = false
        if (plan.left(BarCount.value) != KeepCurrent.Decision.Start) return
        try {
            context.startForegroundService(intent)
        } catch (e: RuntimeException) {
            // `ForegroundServiceStartNotAllowedException` (Android 12+) or a refusal of the permission: carry on without it.
            logRefusedOnce(e)
        }
    }

    companion object {
        @Volatile private var logged = false
        fun logRefusedOnce(e: Exception) {
            if (logged) return
            logged = true
            Log.w("MossKeepCurrent", "the keep-current service was not allowed to start: ${e.javaClass.simpleName}")
        }
    }
}
