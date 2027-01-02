package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.vm.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Drive the same inset modifier as the platform, including a partial reversal during dismissal. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class KeyboardMotionTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun transcriptAndInputShareEveryInsetStep() = follows(0)

    /** Over a tab bar, which is away while the keyboard is up, the box stops where it stands once the bar is back: it never goes lower, to jump up again. */
    @Test fun overATabBarTheBoxComesDownToItsPlaceAndNoFurther() = follows(48)

    @OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
    private fun follows(bar: Int) {
        val client = FakeEngineClient(FakeEngineClient.Scenario.quiet)
        val model = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first()), client)
        val cards = CardsModel(client, PhoneApp.moss, now = { SampleData.now })
        val inset = androidx.compose.foundation.layout.MutableWindowInsets(WindowInsets(bottom = 0))
        compose.setContent {
            CompositionLocalProvider(LocalStill provides true, LocalTabRest provides bar.dp) {
                MossTheme(false) {
                    ConversationScreen(model, cards, onBack = {}, keyboardInsets = inset)
                }
            }
        }
        compose.waitForIdle()
        compose.mainClock.autoAdvance = false
        val lastRow = compose.onNodeWithTag("transcript-" + model.messages.last().id, useUnmergedTree = true)
        val box = compose.onNodeWithTag("composer-row")
        val scale = compose.activity.resources.displayMetrics.density
        val frames = (0..12).toList() + (11 downTo 6) + listOf(7, 8, 9) + (8 downTo 0) + listOf(0, 0)
        val samples = frames.map { frame ->
            val px = (frame * 22 * scale).toInt()
            compose.runOnUiThread {
                inset.insets = WindowInsets(bottom = px)
                androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
            }
            compose.mainClock.advanceTimeByFrame()
            compose.waitForIdle()
            val bottom = lastRow.fetchSemanticsNode().boundsInRoot.bottom
            val top = box.fetchSemanticsNode().boundsInRoot.top
            Triple(px, bottom, top)
        }
        println("IME_FRAMES inset,last,composer px=" + samples.joinToString())
        val start = samples.first()
        for ((px, last, top) in samples) {
            val up = (px - bar * scale).coerceAtLeast(0f)
            assertEquals("composer moved with inset $px", start.third - up, top, 1f)
            assertEquals("last message moved with inset $px", start.second - up, last, 1f)
            assertEquals("message gap at $px", 16 * scale, top - last, 1f)
        }
        compose.mainClock.autoAdvance = true
    }
}
