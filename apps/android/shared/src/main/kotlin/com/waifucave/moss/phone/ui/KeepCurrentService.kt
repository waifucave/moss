package com.waifucave.moss.phone.ui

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
import com.waifucave.moss.phone.model.KeepCount
import com.waifucave.moss.phone.model.KeepCurrent
import com.waifucave.moss.phone.model.PhoneApp

/**
 * Keeps the link to the person's computer current for up to 10 minutes after the app leaves the front: MOSS Code's tab bar
 * sessions, MOSS's bots. A foreground service of type `remoteMessaging` (the app keeps a live connection to the person's own
 * computer to receive the messages of the sessions and bots they follow), with a low-importance notification ("Keeping N
 * sessions current", "Keeping N bots current"). It starts while the app is still visible (the activity's `onStop`, see
 * [BackgroundKeeper]) and stops at 10 minutes, when the person is back in front, or when there is nothing to keep. Its decisions
 * are [KeepCurrent]'s, with the tests. Each app declares it in its own manifest.
 */
class KeepCurrentService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private val plan = KeepCurrent { System.currentTimeMillis() }
    private var app = PhoneApp.code

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        app = if (intent?.getStringExtra(EXTRA_APP) == PhoneApp.moss.name) PhoneApp.moss else PhoneApp.code
        val count = KeepCount.value
        val nothing = plan.left(count) == KeepCurrent.Decision.Nothing
        // The person came back while this start was on its way ([BackgroundKeeper]): it goes to the foreground and ends.
        val unwanted = unwantedStart
        unwantedStart = false
        onItsWay = false
        try {
            startForegroundNow(notification(count))
        } catch (e: RuntimeException) {
            // Android refused (the app was not allowed to start it from where it was): carry on without it, and say so once.
            BackgroundKeeper.logRefusedOnce(e)
            stopSelf()
            return START_NOT_STICKY
        }
        // Only now, with nothing to keep: Android closes an app whose service was started for the foreground and never went there.
        // (By this start's number: a later one still on its way keeps the service.)
        if (nothing || unwanted) { stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(startId); return START_NOT_STICKY }
        KeepCount.listener = { n -> handler.post { counted(n) } }
        handler.removeCallbacks(tick)
        handler.postDelayed(tick, plan.remainingMs())
        return START_NOT_STICKY
    }

    private val tick = object : Runnable {
        override fun run() { counted(KeepCount.value) }
    }

    /** The count changed, or the timer fired: keep going (with the new count in the line), or stop. */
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
        KeepCount.listener = null
        super.onDestroy()
    }

    private fun startForegroundNow(n: Notification) {
        // From Android 14 the type is declared in the call as well as in the manifest. The notification may be hidden when the
        // person has refused notifications (Android 13+): the service runs all the same.
        if (Build.VERSION.SDK_INT >= 34) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING) else startForeground(ID, n)
    }

    private fun notification(count: Int): Notification {
        getSystemService(NotificationManager::class.java)?.createNotificationChannel(KeepNotification.channel(app))
        // A tap opens the app where the person left it (its launcher activity, brought to the front).
        val launch = packageManager.getLaunchIntentForPackage(packageName)?.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
        val open = launch?.let { PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT) }
        return KeepNotification.builder(this, count, open, app).build()
    }

    companion object {
        const val ID = 41
        const val EXTRA_APP = "app"

        /** A start asked for that the service has not answered yet. Until it has gone to the foreground it is not stopped from
         *  outside: Android closes the app for that. Both are read and written on the main thread alone. */
        internal var onItsWay = false
        internal var unwantedStart = false
    }
}

/**
 * The activity's part: when it stops (and it is not being recreated) with something to keep, the service starts, while the app
 * is still visible, as Android 12 and newer require; when it starts again, the service is stopped. The activity tells the app
 * too ([Foreground]), so it dials the computer at once when it comes back.
 */
class BackgroundKeeper(private val context: Context, private val foreground: Foreground, private val app: PhoneApp) {
    private val plan = KeepCurrent { System.currentTimeMillis() }
    private val intent get() = Intent(context, KeepCurrentService::class.java).putExtra(KeepCurrentService.EXTRA_APP, app.name)

    fun onStart() {
        foreground.inFront = true
        if (plan.returned() != KeepCurrent.Decision.Stop) return
        if (KeepCurrentService.onItsWay) KeepCurrentService.unwantedStart = true else context.stopService(intent)
    }

    fun onStop(changingConfigurations: Boolean) {
        if (changingConfigurations) return
        foreground.inFront = false
        if (plan.left(KeepCount.value) != KeepCurrent.Decision.Start) return
        KeepCurrentService.unwantedStart = false
        try {
            context.startForegroundService(intent)
            KeepCurrentService.onItsWay = true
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
