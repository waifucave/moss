package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.*
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.vm.*
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

class QuoteModelTest {
    @Test fun failedSendRetainsTheQuoteAndRetryUsesTheSameTextAndId() = runTest {
        val c = FakeEngineClient()
        val model = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first()), c)
        model.replyTo(ChatMessage("old", MessageRole.bot, "First line\nSecond line", 1))
        model.draft = "I agree."
        c.failNext = FakeEngineClient.Failure("offline")
        assertFalse(model.send())
        val failed = requireNotNull(model.failedSend)
        assertEquals("> First line Second line\n\nI agree.", failed.first)
        assertEquals("First line Second line", model.quote)
        model.retry()
        assertEquals(failed.first, c.sent.single().second)
        assertEquals(failed.second, c.sent.single().third)
        assertNull(model.quote)
        assertEquals("I agree.", MessageQuote.excerpt(failed.first))
        assertEquals(null to "> a\n> b", MessageQuote.split("> a\n> b"))
    }

    @Test fun appSearchExcludesBotRowsAndLookIsFirst() = runTest {
        val model = SettingsModel(FakeEngineClient(FakeEngineClient.Scenario.quiet), "1", PhoneApp.moss)
        model.load()
        assertTrue(model.appSections.flatMap { it.entries }.none { it.belongs is SettingBelongs.Bot })
        assertEquals(listOf("look", "conversation"), model.botTabs("alpha").map { it.id })
        assertEquals(listOf("bot:alpha.name", "bot:alpha.color"), model.botTabs("alpha").first().entries.map { it.id })
        assertTrue(model.botTabs("juniper").all { it.entries.isEmpty() })
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class ChatInteractionTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private fun chat() {
        val l = FakeLaunch.of(AppLaunch.Screen.conversation, scenario = FakeEngineClient.Scenario.quiet, scrollTop = true).still()
        val c = l.client()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                MossApp(c, l.launch, false)
            }
        }
        compose.waitForIdle()
    }

    @Test fun leftSwipeQuotesAndCancelClearsTheStrip() {
        chat()
        compose.onNodeWithContentDescription("You: Can you ship the docs fix tonight?").performTouchInput { swipeLeft() }
        compose.onNodeWithTag("reply-preview").assertIsDisplayed()
        compose.onNodeWithContentDescription("Cancel reply").performClick()
        compose.onNodeWithTag("reply-preview").assertDoesNotExist()
    }

    @Test fun holdingAMessageOffersNativeTextActions() {
        chat()
        compose.onNodeWithContentDescription("You: Can you ship the docs fix tonight?").performTouchInput { longClick() }
        compose.onNodeWithText("Copy").assertIsDisplayed()
        compose.onNodeWithText("Reply").assertIsDisplayed()
        compose.onNodeWithText("Select text").performClick()
        compose.onNodeWithText("Done").assertIsDisplayed()
    }

    @Test fun swipingRightFromTheMiddleOpensTheRail() {
        chat()
        compose.onNodeWithTag("conversation-list").performTouchInput {
            swipe(start = center, end = centerRight, durationMillis = 250)
        }
        compose.waitForIdle()
        compose.onNodeWithTag("bot-rail").assertIsDisplayed()
    }

    @Test fun draggingDownCollapsesTheComposerWithoutLosingTheDraft() {
        val l = FakeLaunch.of(AppLaunch.Screen.session, scenario = FakeEngineClient.Scenario.composerControls,
            openID = "c2", composer = FakeComposer(draft = "Continue here", focus = true)).still()
        val c = l.client()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                MossCodeApp(c, l.launch, false)
            }
        }
        compose.onNodeWithTag("composer-level", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithTag("composer-row").performTouchInput { swipeDown() }
        compose.waitForIdle()
        compose.onNodeWithTag("composer-level", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithText("Continue here").assertIsDisplayed()
    }

    @Test fun tappingTheHeaderShowsOnlyThisBotsRoutines() {
        chat()
        compose.onNodeWithTag("bot-top-face", useUnmergedTree = true).performClick()
        compose.onNodeWithText("Morning brief").assertIsDisplayed()
        compose.onNodeWithText("Weekly review").assertIsDisplayed()
    }

    @Test fun holdingTheHeaderOpensLook() {
        chat()
        compose.onNodeWithTag("bot-top-face", useUnmergedTree = true).performTouchInput { longClick() }
        compose.onNodeWithText("Look").assertIsSelected()
        compose.onNodeWithText("This phone").assertDoesNotExist()
    }

    @Test fun waitingForTheComputerNeedsNoConfirmationButton() {
        val l = FakeLaunch.of(AppLaunch.Screen.pairWords).still()
        val c = l.client()
        compose.setContent { MossApp(c, l.launch, false) }
        compose.waitForIdle()
        compose.onNodeWithText("Waiting for Studio").assertIsDisplayed()
        compose.onNodeWithText("They match").assertDoesNotExist()
        assertEquals(1, c.confirmationCount)
    }
}
