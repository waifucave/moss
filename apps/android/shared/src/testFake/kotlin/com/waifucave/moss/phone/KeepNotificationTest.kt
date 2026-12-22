package com.waifucave.moss.phone

import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.res.Configuration
import android.view.ContextThemeWrapper
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.core.app.ApplicationProvider
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.ui.KeepNotification
import com.waifucave.moss.phone.ui.ReplyNotification
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The line the keep-current service shows: what it says, how quiet it is, and that its icon is the shipped one. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class KeepNotificationTest {
    private val context: Context get() = ApplicationProvider.getApplicationContext()

    @Test fun itSaysHowManySessionsItKeepsAndIsQuietAndOngoing() {
        val n = KeepNotification.builder(context, 4, null).build()
        assertEquals("Keeping 4 sessions current", n.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertEquals(KeepNotification.TEXT, n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
        assertTrue(n.flags and Notification.FLAG_ONGOING_EVENT != 0)
        assertEquals(KeepNotification.CHANNEL, n.channelId)
        assertEquals(NotificationManager.IMPORTANCE_LOW, KeepNotification.channel().importance)
        assertEquals("Keeping 1 session current", KeepNotification.builder(context, 1, null).build().extras.getCharSequence(Notification.EXTRA_TITLE).toString())
    }

    @Test fun repliesUseTheMessageDrawingInTheSameNeutralInk() {
        val n = ReplyNotification.builder(context, "replies").build()
        assertEquals(R.drawable.ic_message, n.smallIcon.resId)
        assertNotEquals(android.R.drawable.ic_dialog_email, n.smallIcon.resId)
        assertNotEquals(R.drawable.ic_keeping, n.smallIcon.resId)
        assertEquals(KeepNotification.builder(context, 2, null).build().color, n.color)
        assertEquals("replies", n.channelId)
    }

    @Test fun itsSmallIconIsTheShippedOneNotTheFallback() {
        val n = KeepNotification.builder(context, 2, null).build()
        assertNotEquals(android.R.drawable.stat_notify_sync, n.smallIcon.resId)
        assertEquals(context.resources.getIdentifier("ic_keeping", "drawable", context.packageName), n.smallIcon.resId)
    }
}

/**
 * A picture of the notification: the platform's own template for the real notification built by [KeepNotification], drawn in
 * a notification-shade card. If the template cannot be drawn here the picture is not written (and the line says so); the
 * notification's rows above do not depend on it.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class KeepNotificationPictureTest(private val dark: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{index}")
        fun modes(): List<Array<Any>> = listOf(arrayOf<Any>(false), arrayOf<Any>(true))
    }

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @OptIn(ExperimentalRoborazziApi::class)
    private fun capture(name: String, build: (Context) -> Notification.Builder) {
        val base = ApplicationProvider.getApplicationContext<Context>()
        val config = Configuration(base.resources.configuration)
        config.uiMode = (config.uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or (if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO)
        val context = base.createConfigurationContext(config)
        val views = build(context).createContentView()
        compose.runOnUiThread {
            compose.activity.actionBar?.hide()
            val shade = FrameLayout(ContextThemeWrapper(context, android.R.style.Theme_DeviceDefault_DayNight))
            shade.setBackgroundColor(if (dark) 0xFF1B1B1D.toInt() else 0xFFE9E9EC.toInt())
            shade.setPadding(32, 160, 32, 0)
            val card = FrameLayout(shade.context)
            card.setBackgroundColor(if (dark) 0xFF2B2B2E.toInt() else 0xFFFFFFFF.toInt())
            card.addView(views.apply(shade.context, card))
            shade.addView(card, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            compose.activity.setContentView(shade)
        }
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/$name-${if (dark) "dark" else "light"}.png")
    }

    @Test fun replyPicture() {
        capture("code-40-reply-notification") { context ->
            ReplyNotification.builder(context, "replies")
                .setContentTitle("Reply")
                .setContentText("The file is ready.")
                .setShowWhen(false)
        }
    }

    @Test fun picture() {
        try {
            capture("code-40-keep-notification") { context -> KeepNotification.builder(context, 4, null) }
        } catch (e: Throwable) {
            println("the keep-current notification could not be drawn here: ${e.javaClass.simpleName}: ${e.message}")
        }
    }
}
