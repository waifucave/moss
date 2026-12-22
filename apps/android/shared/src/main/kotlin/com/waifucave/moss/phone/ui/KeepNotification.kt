package com.waifucave.moss.phone.ui

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import com.waifucave.moss.phone.R
import com.waifucave.moss.phone.model.KeepCurrent
import com.waifucave.moss.phone.model.PhoneApp

private fun notification(context: Context, channel: String, icon: Int): Notification.Builder {
    val night = context.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK
    val dark = night == android.content.res.Configuration.UI_MODE_NIGHT_YES
    return Notification.Builder(context, channel)
        .setSmallIcon(icon)
        .setColor(if (dark) 0xFFC8C8C8.toInt() else 0xFF161616.toInt())
}

object ReplyNotification {
    fun builder(context: Context, channel: String): Notification.Builder =
        notification(context, channel, R.drawable.ic_message)
}

/**
 * The line the keep-current service shows while the app is put away: "Keeping N sessions current" in MOSS Code, "Keeping N bots
 * current" in MOSS. Low importance, ongoing.
 */
object KeepNotification {
    const val CHANNEL = "keep_current"
    const val CHANNEL_NAME = "Keeping sessions current"
    const val TEXT = "The sessions on your bar stay up to date for a few minutes. Open MOSS Code to see them."
    const val MOSS_CHANNEL_NAME = "Keeping bots current"
    const val MOSS_TEXT = "Your bots' conversations stay up to date for a few minutes. Open MOSS to see them."

    fun channel(app: PhoneApp = PhoneApp.code): NotificationChannel =
        NotificationChannel(CHANNEL, if (app == PhoneApp.moss) MOSS_CHANNEL_NAME else CHANNEL_NAME, NotificationManager.IMPORTANCE_LOW)

    fun builder(context: Context, sessions: Int, open: PendingIntent?, app: PhoneApp = PhoneApp.code): Notification.Builder {
        return notification(context, CHANNEL, R.drawable.ic_keeping)
            .setContentTitle(KeepCurrent.notificationTitle(sessions, app))
            .setContentText(if (app == PhoneApp.moss) MOSS_TEXT else TEXT)
            .setOngoing(true)
            .setShowWhen(false)
            .setCategory(Notification.CATEGORY_SERVICE)
            .also { if (open != null) it.setContentIntent(open) }
    }
}
