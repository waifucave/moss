package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.ui.Held
import com.waifucave.moss.phone.ui.Holding
import com.waifucave.moss.phone.ui.KnownSite
import com.waifucave.moss.phone.ui.LocalHolding
import com.waifucave.moss.phone.ui.LocalStill
import com.waifucave.moss.phone.ui.MarkdownText
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.ThreadFlight
import com.waifucave.moss.phone.vm.ConversationModel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The addresses of sites everybody knows are their short names, and holding a link is about the link. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class KnownSiteTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun aRepositoryACommitAndAPullRequestHaveShortNames() {
        fun name(path: String) = KnownSite.of("https://github.com/$path")?.name
        assertEquals("GitHub", name(""))
        assertEquals("example", name("example"))
        assertEquals("garden", name("example/garden.git"))
        assertEquals("garden\u00A01a2b3c4", name("example/garden/commit/1a2b3c4d5e6f708192a3b4c5d6e7f80912345678"))
        assertEquals("garden\u00A01a2b3c4", name("example/garden/pull/42/commits/1a2b3c4d5e6f"))
        assertEquals("garden\u00A0#42", name("example/garden/pull/42"))
        assertEquals("a branch isn't a commit", "garden", name("example/garden/commit/main"))
        assertEquals("YouTube", KnownSite.of("https://m.youtube.com/watch?v=x")?.name)
        assertNull(KnownSite.of("https://github.com.example.org/a/b"))
        assertNull(KnownSite.of("mailto:a@github.com"))
        fun of(address: String) = KnownSite.of("https://$address")?.let { it.site.name to it.name }
        assertEquals("x" to "@example", of("x.com/example/status/1")); assertEquals("x" to "X", of("twitter.com/search?q=a"))
        assertEquals("reddit" to "r/gardening", of("old.reddit.com/r/gardening/comments/1")); assertEquals("reddit" to "u/example", of("www.reddit.com/user/example"))
        assertEquals("spotify" to "Spotify", of("open.spotify.com/track/1")); assertEquals("wechat" to "WeChat", of("mp.weixin.qq.com/s/1"))
        assertEquals("wikipedia" to "Harbour seal", of("en.wikipedia.org/wiki/Harbour_seal")); assertEquals("wikipedia" to "Wikipedia", of("wikipedia.org"))
        assertNull(of("notreddit.com/r/a"))
        assertTrue(KnownSite.bare("github.com/example/", "https://github.com/example"))
        assertFalse("words of its own stay", KnownSite.bare("the repository", "https://github.com/example"))
    }

    @Test fun theWordsRoundASignAreRead() {
        compose.setContent { MossTheme(true) { MarkdownText("https://github.com/example/garden/commit/1a2b3c4d5e6f has them.", speaker = "Wren") } }
        compose.onNodeWithText("1a2b3c4 has them.", substring = true, useUnmergedTree = true).assertExists()
    }

    @Test fun aHeldLinkIsAboutTheLinkAndTheWordsBesideItAboutTheMessage() {
        val fake = FakeEngineClient(Scenario.quiet).apply { keepsThreads = true }
        val model = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first { it.id == "ember" }), fake)
        val words = "https://example.com/a\n\nThe other paragraph."
        compose.setContent {
            CompositionLocalProvider(LocalStill provides true) { MossTheme(true) {
                val scope = rememberCoroutineScope()
                CompositionLocalProvider(LocalHolding provides remember { Holding(model, ThreadFlight(), scope) }) {
                    Box(Modifier.padding(top = 300.dp)) { Held(ChatMessage("m", MessageRole.bot, words, 1), "0", words) { MarkdownText(words) } }
                }
            } }
        }
        compose.onNodeWithText("https://example.com/a", useUnmergedTree = true).performTouchInput { longClick(Offset(20f, height / 2f)) }
        compose.waitForIdle()
        compose.onNodeWithTag("held-address", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Open in browser").assertIsDisplayed()
        compose.onNodeWithTag("reactions").assertDoesNotExist()
        compose.onNodeWithText("Reply").assertDoesNotExist()
        compose.onNodeWithText("Copy link").performClick()
        compose.waitForIdle()
        val clip = compose.activity.getSystemService(android.content.ClipboardManager::class.java).primaryClip
        assertEquals("https://example.com/a", clip?.getItemAt(0)?.text?.toString())
        compose.onNodeWithText("The other paragraph.", useUnmergedTree = true).performTouchInput { longClick() }
        compose.waitForIdle()
        compose.onNodeWithText("Reply").assertIsDisplayed()
        compose.onNodeWithTag("held-address", useUnmergedTree = true).assertDoesNotExist()
    }
}
