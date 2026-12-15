package com.waifucave.moss.phone.ui

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import com.waifucave.moss.phone.model.KeepCurrent

/** The line the keep-current service shows while the app is put away: "Keeping N sessions current". Low importance, ongoing. */
object KeepNotification {
    const val CHANNEL = "keep_current"
    const val CHANNEL_NAME = "Keeping sessions current"
    const val TEXT = "The sessions on your bar stay up to date for a few minutes. Open MOSS Code to see them."

    fun channel(): NotificationChannel = NotificationChannel(CHANNEL, CHANNEL_NAME, NotificationManager.IMPORTANCE_LOW)

    fun builder(context: Context, sessions: Int, open: PendingIntent?): Notification.Builder {
        // The small icon is the shipped `res/drawable/ic_keeping.xml` (looked up by name, as the agents' marks are).
        val icon = context.resources.getIdentifier("ic_keeping", "drawable", context.packageName).takeIf { it != 0 } ?: android.R.drawable.stat_notify_sync
        return Notification.Builder(context, CHANNEL)
            .setSmallIcon(icon)
            .setContentTitle(KeepCurrent.notificationTitle(sessions))
            .setContentText(TEXT)
            .setOngoing(true)
            // The app's neutral ink (black in light, light grey in dark), never the system's blue accent.
            .setColor(if (context.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK == android.content.res.Configuration.UI_MODE_NIGHT_YES) 0xFFC8C8C8.toInt() else 0xFF161616.toInt())
            .setShowWhen(false)
            .setCategory(Notification.CATEGORY_SERVICE)
            .also { if (open != null) it.setContentIntent(open) }
    }
}
