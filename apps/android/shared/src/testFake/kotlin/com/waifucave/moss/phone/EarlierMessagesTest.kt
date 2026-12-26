package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.MessagePage
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.ConversationScreen
import com.waifucave.moss.phone.ui.LocalStill
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.vm.CardsModel
import com.waifucave.moss.phone.vm.ConversationModel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** "Show earlier messages": they come in above, and the messages on the screen stay where they are. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class EarlierMessagesTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    /** 200 numbered messages of different heights, a page at a time. */
    private fun client(fake: FakeEngineClient): EngineClient {
        val all = (0 until 200).map { i ->
            ChatMessage("n-$i", if (i % 2 == 0) MessageRole.user else MessageRole.bot, "Message $i." + " A little more of it.".repeat(i % 7 * 3), SampleData.now - (200 - i) * 60_000L)
        }
        return object : EngineClient by fake {
            override suspend fun conversation(bot: String, before: Long?, limit: Int): MessagePage {
                val until = if (before == null) all else all.filter { it.at < before }
                return MessagePage("s_alpha", until.takeLast(limit), hasMore = until.size > limit)
            }
        }
    }

    /** The numbered messages on the screen, each with its top. */
    private fun inSight(): Map<Int, Float> = (0 until 200).mapNotNull { i ->
        compose.onAllNodes(hasText("Message $i.", substring = true), useUnmergedTree = true).fetchSemanticsNodes().firstOrNull()?.let { i to it.boundsInRoot.top }
    }.toMap()

    @Test fun theMessagesOnTheScreenStayWhereTheyAre() {
        val fake = FakeEngineClient(Scenario.quiet)
        val client = client(fake)
        val model = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first { it.id == "alpha" }), client)
        val cards = CardsModel(client, PhoneApp.moss, now = { SampleData.now })
        compose.setContent {
            CompositionLocalProvider(LocalStill provides true) { MossTheme(false) { ConversationScreen(model, cards, onBack = {}) } }
        }
        compose.waitUntil(10_000) { model.messages.isNotEmpty() }
        compose.waitForIdle()
        for (round in 1..2) {
            compose.onNodeWithTag("conversation-list").performScrollToIndex(0)
            compose.waitForIdle()
            val before = inSight()
            val first = model.messages.first().id.removePrefix("n-").toInt()
            assertNotNull("round $round: the first message there is on the screen: ${before.keys}", before[first])
            // A small line, and the finger needn't hit it exactly: 48 dp take the press, as the system asks.
            val button = compose.onNodeWithText("Show earlier messages")
            assertTrue("the press area", button.fetchSemanticsNode().touchBoundsInRoot.height >= with(compose.density) { 48.dp.toPx() } - 1f)
            if (round == 1) button.performClick() else button.performTouchInput { click(Offset(centerX, height + 3.dp.toPx())) }
            compose.waitUntil(10_000) { model.messages.first().id != "n-$first" }
            compose.waitForIdle()
            val after = inSight()
            for ((n, top) in before) assertEquals("round $round: message $n (on the screen now: ${after.keys})", top, after[n] ?: Float.NaN, 1f)
            assertTrue("round $round: the earlier ones are there", model.messages.any { it.id == "n-${first - 1}" })
        }
    }
}
