package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.unit.Density
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.ConnectorPage
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.model.SentPage
import com.waifucave.moss.phone.ui.ConversationScreen
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.LocalStill
import com.waifucave.moss.phone.ui.MossCodeApp
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.vm.CardsModel
import com.waifucave.moss.phone.vm.ConversationModel
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The last answer is never left under the composer: where the conversation opens, and when it is scrolled to its end, the
 * newest item's bottom is above the composer's top, at the normal text size and at the largest.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class LastAnswerVisibleTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun lastItemAndComposer(): Pair<Rect, Rect> {
        val list = compose.onNodeWithTag("conversation-list").fetchSemanticsNode()
        val last = list.children.maxByOrNull { it.boundsInRoot.bottom }!!.boundsInRoot
        return last to compose.onNodeWithTag("composer-area").fetchSemanticsNode().boundsInRoot
    }

    private fun check(source: (FakeEngineClient) -> ConversationModel.Source, fontScale: Float) {
        val client = FakeEngineClient(Scenario.quiet)
        val model = ConversationModel(source(client), client)
        val cards = CardsModel(client, PhoneApp.code, now = { SampleData.now })
        compose.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale), LocalStill provides true) {
                MossTheme(false) { ConversationScreen(model, cards, onBack = {}) }
            }
        }
        compose.waitUntil(10_000) { model.messages.isNotEmpty() }
        finish(fontScale)
    }

    private fun finish(fontScale: Float) {
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(500)
        compose.waitForIdle()
        var (last, composer) = lastItemAndComposer()
        assertTrue("where it opens, at ${fontScale}x: the last item ends at ${last.bottom}, the composer starts at ${composer.top}", last.bottom <= composer.top + 1f)
        val rows = compose.onNodeWithTag("conversation-list").fetchSemanticsNode().config.getOrNull(SemanticsProperties.CollectionInfo)!!.rowCount
        compose.onNodeWithTag("conversation-list").performScrollToIndex(rows - 1)
        compose.waitForIdle()
        last = lastItemAndComposer().first
        composer = lastItemAndComposer().second
        assertTrue("scrolled to the end, at ${fontScale}x: the last item ends at ${last.bottom}, the composer starts at ${composer.top}", last.bottom <= composer.top + 1f)
    }

    @Test fun aCodingSessionsLastAnswerIsClearOfTheComposerAtTheNormalTextSize() =
        check({ ConversationModel.Source.OfSession(SampleData.sessions.first { it.id == "c2" }) }, 1f)

    @Test fun aCodingSessionsLastAnswerIsClearOfTheComposerAtTheLargestText() =
        check({ ConversationModel.Source.OfSession(SampleData.sessions.first { it.id == "c2" }) }, 2f)

    @Test fun aBotsLastAnswerIsClearOfTheComposerAtTheLargestText() =
        check({ ConversationModel.Source.OfBot(SampleData.bots[0]) }, 2f)

    /** A connector's page at the end, read a moment after its row came: with the name under it the row is higher than it was. */
    @Test fun aPageThatGrowsAfterItCameIsClearOfTheComposer() {
        val fake = FakeEngineClient(Scenario.quiet)
        val read = CompletableDeferred<Unit>()
        val client = object : EngineClient by fake {
            override suspend fun openPage(session: String, call: String): ConnectorPage { read.await(); return fake.openPage(session, call) }
        }
        val model = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), client)
        val cards = CardsModel(client, PhoneApp.moss, now = { SampleData.now })
        compose.setContent { CompositionLocalProvider(LocalStill provides true) { MossTheme(false) { ConversationScreen(model, cards, onBack = {}) } } }
        compose.waitUntil(10_000) { model.messages.isNotEmpty() }
        val walks = (1..12).joinToString("\n\n") { "Walk $it went along the river and back over the hill." }
        fake.hear("s_alpha", ChatMessage("walks-page", MessageRole.bot, walks, SampleData.now + 1_000, page = SentPage("call_walks", "")))
        fun drawn(tag: String) = compose.waitUntil(20_000) { compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        /** How far above the message field the conversation ends. */
        fun room(): Float {
            compose.waitForIdle()
            compose.mainClock.advanceTimeBy(1_500)
            compose.waitForIdle()
            val (last, composer) = lastItemAndComposer()
            return composer.top - last.bottom
        }
        drawn("connector-page")
        val came = room()
        assertTrue("as it came it ends $came above the message field", came >= 0f)
        read.complete(Unit)
        drawn("connector-page-from")
        val named = room()
        assertTrue("it ended $came above the message field, and with its connector's name $named", named >= came - 1f)
    }
}

/**
 * The real thing, in the picture's own harness (`Themed`: the phone's configuration and density at the text scale, a phone of
 * 412 by 915 dp, the sample computer of `code-35-bar-four-largest`): at the largest text the last answer's bottom edge is at or
 * above the composer's top edge, and the composer's top is above the bar's. The measured edges are printed (in pixels).
 */
@RunWith(org.robolectric.ParameterizedRobolectricTestRunner::class)
@org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class LargestTextLayoutTest(private val dark: Boolean) {
    companion object {
        @JvmStatic
        @org.robolectric.ParameterizedRobolectricTestRunner.Parameters(name = "{index}")
        fun modes(): List<Array<Any>> = listOf(arrayOf<Any>(false), arrayOf<Any>(true))
    }

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun edges(): Triple<Float, Float, Float> {
        val list = compose.onNodeWithTag("conversation-list").fetchSemanticsNode()
        val lastBottom = list.children.maxByOrNull { it.boundsInRoot.bottom }!!.boundsInRoot.bottom
        val composerTop = compose.onNodeWithTag("composer-area").fetchSemanticsNode().boundsInRoot.top
        val barTop = compose.onNodeWithTag("phone-tabs").fetchSemanticsNode().boundsInRoot.top
        return Triple(lastBottom, composerTop, barTop)
    }

    @Test fun theLastAnswerIsClearOfTheComposerAndTheComposerOfTheBarAtTheLargestText() {
        val picture = PICTURES.first { it.name == "code-35-bar-four-largest" }
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        compose.setContent {
            CompositionLocalProvider(androidx.activity.compose.LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, picture.fontScale) {
                    val client = androidx.compose.runtime.remember { picture.launch.client() }
                    MossCodeApp(client, picture.launch.launch, dark)
                }
            }
        }
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()
        var (last, composer, bar) = edges()
        println("LARGEST-TEXT where it opens (dark=$dark): last item bottom ${last.toInt()} px, composer top ${composer.toInt()} px, bar top ${bar.toInt()} px")
        assertTrue("where it opens: last item bottom $last, composer top $composer, bar top $bar", last <= composer + 1f && composer <= bar)
        val rows = compose.onNodeWithTag("conversation-list").fetchSemanticsNode().config.getOrNull(SemanticsProperties.CollectionInfo)!!.rowCount
        compose.onNodeWithTag("conversation-list").performScrollToIndex(rows - 1)
        compose.waitForIdle()
        val e = edges(); last = e.first; composer = e.second; bar = e.third
        println("LARGEST-TEXT scrolled to the end (dark=$dark): last item bottom ${last.toInt()} px, composer top ${composer.toInt()} px, bar top ${bar.toInt()} px")
        assertTrue("scrolled to the end: last item bottom $last, composer top $composer, bar top $bar", last <= composer + 1f && composer <= bar)
    }
}
