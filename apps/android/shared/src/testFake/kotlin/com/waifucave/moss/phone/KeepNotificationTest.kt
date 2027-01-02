package com.waifucave.moss.phone

import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.Icon
import android.view.ContextThemeWrapper
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.test.core.app.ApplicationProvider
import com.waifucave.moss.phone.ui.KeepNotification
import com.waifucave.moss.phone.ui.ReplyNotification
import org.junit.Assert.*
import java.io.File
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
 * a notification-shade card. Every capture must succeed, including every cycle of a diagnostic run.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class KeepNotificationPictureTest(private val dark: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{index}")
        fun modes(): List<Array<Any>> {
            val cycles = System.getProperty("moss.notificationCycles", "1").toInt()
            require(cycles in 1..100)
            return List(cycles * 2) { index -> arrayOf<Any>(index % 2 == 1) }
        }
    }

    private fun capture(name: String, build: (Context) -> Notification.Builder) {
        val base = ApplicationProvider.getApplicationContext<Context>()
        val config = Configuration(base.resources.configuration)
        config.uiMode = (config.uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or (if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO)
        val context = base.createConfigurationContext(config)
        // Our small icon is a drawing (ic_keeping, or the reply's). The template first gives such a file to the picture decoder, and the test framework's
        // own decoder at times ends the whole run there. So the row hands it over drawn already: the picture is the same, the decoder has no part in it.
        // Which icon the notification itself carries, KeepNotificationTest says.
        val built = build(context)
        val drawing = checkNotNull(context.getDrawable(built.build().smallIcon.resId))
        val side = (24 * context.resources.displayMetrics.density).toInt()
        val icon = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
        drawing.setBounds(0, 0, side, side)
        drawing.draw(Canvas(icon))
        val views = built.setSmallIcon(Icon.createWithBitmap(icon)).createContentView()
        val shade = FrameLayout(ContextThemeWrapper(context, android.R.style.Theme_DeviceDefault_DayNight))
        shade.setBackgroundColor(if (dark) 0xFF1B1B1D.toInt() else 0xFFE9E9EC.toInt())
        shade.setPadding(32, 160, 32, 0)
        val card = FrameLayout(shade.context)
        card.setBackgroundColor(if (dark) 0xFF2B2B2E.toInt() else 0xFFFFFFFF.toInt())
        card.addView(views.apply(shade.context, card))
        shade.addView(card, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        // This is a platform RemoteViews template with no Compose or window content. Lay it out
        // and draw it synchronously into one owned bitmap, without a hardware window readback.
        val metrics = context.resources.displayMetrics
        fun exact(px: Int) = View.MeasureSpec.makeMeasureSpec(px, View.MeasureSpec.EXACTLY)
        shade.measure(exact(metrics.widthPixels), exact(metrics.heightPixels))
        shade.layout(0, 0, shade.measuredWidth, shade.measuredHeight)
        check(card.width > 0 && card.height > 0)
        val bitmap = Bitmap.createBitmap(metrics, shade.width, shade.height, Bitmap.Config.ARGB_8888)
        shade.draw(Canvas(bitmap))
        val out = File("build/outputs/roborazzi").apply { mkdirs() }
        File(out, "$name-${if (dark) "dark" else "light"}.png").outputStream().use {
            check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it))
        }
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
        capture("code-40-keep-notification") { context -> KeepNotification.builder(context, 4, null) }
    }
}
