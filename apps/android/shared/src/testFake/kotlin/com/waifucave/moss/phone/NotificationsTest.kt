package com.waifucave.moss.phone

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.vm.SettingsSectionGroup
import com.waifucave.moss.phone.ui.BotMemory
import com.waifucave.moss.phone.ui.LocalStill
import com.waifucave.moss.phone.ui.LooseCardLine
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.NotificationsPage
import com.waifucave.moss.phone.ui.settingsCards
import com.waifucave.moss.phone.vm.CardsModel
import com.waifucave.moss.phone.vm.NoticesModel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The one list behind MOSS's bell, a bot's memory, and the settings as cards. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class NotificationsTest {
    @get:Rule val compose = createComposeRule()

    @Test fun aLineOpensInPlaceAndOneAtATime() {
        val fake = FakeEngineClient(Scenario.idle)
        val cards = CardsModel(fake, PhoneApp.moss, now = { SampleData.now }); val notices = NoticesModel(fake)
        runBlocking { cards.load(); notices.load() }
        assertTrue("the sample has requests", cards.cards.size > 1)
        compose.setContent {
            androidx.compose.runtime.CompositionLocalProvider(LocalStill provides true) {
                MossTheme(dark = true) { NotificationsPage(cards, notices, { card -> SampleData.bots.firstOrNull { it.id == card.bot } }, { "Your environment" }, { null }) {} }
            }
        }
        compose.waitForIdle()
        val (first, second) = cards.cards.map { "card-" + it.id }
        compose.onAllNodesWithTag("card-values").fetchSemanticsNodes().let { assertEquals("closed, a line shows nothing but itself", 0, it.size) }
        compose.onNodeWithTag(first).performClick()
        compose.waitForIdle()
        compose.onNodeWithTag(first).assertIsDisplayed()
        val open = { compose.onAllNodesWithTag("card-values").fetchSemanticsNodes().size }
        val one = open()
        compose.onNodeWithTag(second).performScrollTo().performClick()
        compose.waitForIdle()
        assertTrue("the first one closed", open() <= maxOf(1, one))
    }

    @Test fun aCardOfNoChatShowsItselfOverThePageAndGoesOnceAnswered() {
        val loose = SampleData.providerConsentCard.copy(id = "card_loose", bot = null, session = null)
        val waiting = androidx.compose.runtime.mutableStateOf(listOf(SampleData.noInternetCard, loose))
        val client = object : com.waifucave.moss.phone.client.EngineClient by FakeEngineClient(Scenario.idle) { override suspend fun cards() = waiting.value }
        val cards = CardsModel(client, PhoneApp.moss, now = { SampleData.now })
        runBlocking { cards.load() }
        assertEquals(listOf("card_loose"), cards.loose.map { it.id })
        var opened: String? = null
        compose.setContent { MossTheme(dark = false) { LooseCardLine(cards, covered = false, open = { opened = it.id }) { androidx.compose.material3.Text("the page") } } }
        compose.waitForIdle()
        compose.onNodeWithText("the page").assertIsDisplayed()
        compose.onNodeWithTag("loose-card").assertIsDisplayed().performClick()
        assertEquals("card_loose", opened)
        // A bot's own card stands in its conversation alone.
        waiting.value = listOf(SampleData.noInternetCard)
        runBlocking { cards.load() }
        compose.waitForIdle()
        compose.onNodeWithTag("loose-card").assertDoesNotExist()
    }

    @Test fun aNoticeIsDismissedWhereItStands() {
        val fake = FakeEngineClient(Scenario.notices)
        val cards = CardsModel(fake, PhoneApp.moss, now = { SampleData.now }); val notices = NoticesModel(fake)
        runBlocking { cards.load(); notices.load() }
        val n = notices.notices.first(); val before = notices.notices.size
        compose.setContent {
            androidx.compose.runtime.CompositionLocalProvider(LocalStill provides true) { MossTheme(dark = false) { NotificationsPage(cards, notices, { null }, { "" }, { null }) {} } }
        }
        compose.waitForIdle()
        compose.onNodeWithTag("notice-" + n.id).performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Dismiss").performClick()
        compose.waitForIdle()
        assertEquals(before - 1, notices.notices.size)
        compose.onNodeWithTag("notice-" + n.id).assertDoesNotExist()
    }

    @Test fun whatABotRemembersOpensFileByFile() {
        compose.setContent { MossTheme(dark = true) { BotMemory("luna", "Luna", FakeEngineClient(Scenario.idle)) } }
        compose.waitForIdle()
        compose.onNodeWithText("People", substring = true).performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Kim is vegetarian", substring = true).assertIsDisplayed()
        compose.onNodeWithText("People", substring = true).performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Kim is vegetarian", substring = true).assertDoesNotExist()
    }

    @Test fun theSettingsStandInCardsAndWhatPluginsAddComesLast() {
        val tabs = listOf("levels", "account", "plugins", "plugin:moss/voice", "appearance", "keys", "privacy").map { SettingsSectionGroup(it, it, emptyList()) }
        assertEquals(listOf(listOf("account", "keys"), listOf("appearance"), listOf("plugins"), listOf("levels", "privacy"), listOf("plugin:moss/voice")), settingsCards(tabs).map { card -> card.map { it.id } })
    }
}
