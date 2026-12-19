package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.client.tabBarSessions
import com.waifucave.moss.phone.ui.BarEditorContent
import com.waifucave.moss.phone.ui.IconPickerContent
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.TabBar
import com.waifucave.moss.phone.vm.MemoryBarStore
import com.waifucave.moss.phone.vm.SessionsListModel
import com.waifucave.moss.phone.vm.TabBarModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The bar and its sheets as TalkBack and a finger meet them. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class TabBarUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun model(scenario: Scenario, seed: List<String>? = null): TabBarModel {
        val fake = FakeEngineClient(scenario)
        val list = SessionsListModel(fake)
        runBlocking { list.load() }
        val store = MemoryBarStore(seed?.let { mutableMapOf(SampleData.computerName to it) } ?: mutableMapOf())
        return TabBarModel(fake, list, store, SampleData.computerName, CoroutineScope(SupervisorJob() + Dispatchers.Unconfined))
    }

    private val needsYou = SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Needs you")

    @Test fun eachItemIsNamedByItsTitleAndComputerAndSaysNeedsYouAndWhichIsSelected() {
        val bar = model(Scenario.tabBar)
        compose.setContent { MossTheme(false) { TabBar(bar, "c2", {}, {}, {}) } }
        compose.onNodeWithContentDescription("Move the settings page to the new form, ${SampleData.computerName}").assertIsSelected().assert(needsYou)
        compose.onNodeWithContentDescription("Fix the flaky pairing test, ${SampleData.computerName}").assertIsNotSelected()
        compose.onNodeWithContentDescription("Which colour for the new tag?, ${SampleData.computerName}").assert(needsYou)
        compose.onNodeWithContentDescription("Read the failing CI log, ${SampleData.computerName}").assert(!needsYou)
    }

    @Test fun aTapSelectsAndALongPressOpensTheMenu() {
        val bar = model(Scenario.tabBar)
        val picked = ArrayList<String>(); val iconFor = ArrayList<String>(); var edited = 0
        compose.setContent { MossTheme(false) { TabBar(bar, "c2", { picked.add(it.id) }, { iconFor.add(it.id) }, { edited++ }) } }
        compose.onNodeWithTag("bar-item-c1").performClick()
        assertEquals(listOf("c1"), picked)
        compose.onNodeWithTag("bar-item-c3").performTouchInput { longClick() }
        compose.onNodeWithText("Change icon").assertExists()
        compose.onNodeWithText("Move left").assertExists()
        compose.onNodeWithText("Remove from bar").assertExists()
        compose.onNodeWithText("Change icon").performClick()
        assertEquals(listOf("c3"), iconFor)
        compose.onNodeWithTag("bar-item-c3").performTouchInput { longClick() }
        compose.onNodeWithText("Edit bar…").performClick()
        assertEquals(1, edited)
        compose.onNodeWithTag("bar-item-c3").performTouchInput { longClick() }
        compose.onNodeWithText("Remove from bar").performClick()
        compose.onNodeWithTag("bar-item-c3").assertDoesNotExist()
        compose.onNodeWithTag("bar-item-c1").assertExists()
    }

    @Test fun aStoredListOfSevenDrawsItsFirstFour() {
        val bar = model(Scenario.tabBarMany, listOf("c1", "c2", "c3", "c4", "c5", "m1", "m2"))
        compose.setContent { MossTheme(false) { TabBar(bar, "c2", {}, {}, {}) } }
        for (id in listOf("c1", "c2", "c3", "c4")) compose.onNodeWithTag("bar-item-$id").assertExists()
        for (id in listOf("c5", "m1", "m2")) compose.onNodeWithTag("bar-item-$id").assertDoesNotExist()
        assertEquals(4, compose.onAllNodes(SemanticsMatcher("a bar item") { it.config.getOrNull(SemanticsProperties.TestTag)?.startsWith("bar-item-") == true }).fetchSemanticsNodes().size)
        compose.onNodeWithTag("bar-item-c2").assertIsSelected()
    }

    @Test fun anEmptyBarDrawsNothing() {
        val bar = model(Scenario.empty)
        compose.setContent { MossTheme(false) { TabBar(bar, null, {}, {}, {}) } }
        compose.onNodeWithTag("tab-bar").assertDoesNotExist()
    }

    @Test fun theIconPickerShowsTheSetWithTheCurrentOneSelectedAndAPickAppliesAtOnce() {
        val row = SampleData.tabBarSessions[0]
        val picked = ArrayList<String>(); var default = 0
        compose.setContent { MossTheme(false) { IconPickerContent(row, "bug", { picked.add(it) }, { default++ }, {}) } }
        compose.onNodeWithTag("icon-bug").assertIsSelected()
        compose.onNodeWithTag("icon-code").assertIsNotSelected()
        compose.onNodeWithTag("icon-code").performClick()
        assertEquals(listOf("code"), picked)
        compose.onNodeWithText("Use the default icon").performClick()
        assertEquals(1, default)
    }

    @Test fun editBarSearchFindsASessionAmongSixtyOthers() {
        // Three on the bar, so there is room for one more (the bar holds four).
        val bar = model(Scenario.tabBarMany, listOf("c1", "c2", "c3"))
        compose.setContent { MossTheme(false) { BarEditorContent(bar, "", {}) } }
        compose.onNodeWithText("On the bar").assertExists()
        // m9 is far down the list (the Studio section comes last), so it is not drawn until it is searched for.
        compose.onNodeWithTag("bar-add-m9").assertDoesNotExist()
        compose.onNodeWithTag("bar-search").performTextInput("Tidy the docs")
        compose.onNodeWithTag("bar-add-m9").assertExists().performClick()
        assertEquals(true, bar.isOnBar("m9"))
        compose.onNodeWithTag("bar-add-m9").assertDoesNotExist()
    }
}
