package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossApp
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A new routine that something else than a time starts, made by hand in the app. The iPhone's `RoutineStartsUITests` has the same rows. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RoutineStartsUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private lateinit var fake: FakeEngineClient

    /** What a row isn't written with but read out. */
    private fun readOut(words: String) = androidx.compose.ui.test.SemanticsMatcher("read out: $words") { words in it.config.getOrElse(androidx.compose.ui.semantics.SemanticsProperties.StateDescription) { "" } }
    private fun there(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
    private fun until(tag: String) { compose.waitUntil(20_000) { there(tag) }; compose.waitForIdle() }
    private fun gone(tag: String) { compose.waitUntil(20_000) { !there(tag) }; compose.waitForIdle() }
    private fun type(tag: String, words: String) { compose.onNodeWithTag(tag).performScrollTo().performTextInput(words); compose.waitForIdle() }

    /** The form of a new one of Alpha's, with [kind] picked in its menu. */
    private fun form(kind: String) {
        val l = FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet).still()
        fake = l.client()
        compose.setContent { CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { MossApp(remember { fake }, l.launch, false) } }
        until("conversation-list")
        compose.onNodeWithContentDescription("Routines").performClick()
        until("routines")
        // (At the foot of the list its plus is under the tab bar: it is pressed by its own action.)
        compose.onNodeWithTag("routines").performScrollToNode(hasTestTag("routines-of-alpha"))
        compose.waitForIdle()
        compose.onNodeWithTag("routine-new-alpha").performSemanticsAction(SemanticsActions.OnClick)
        until("routine-start")
        compose.onNodeWithTag("routine-start").assertTextContains("Schedule")
        type("routine-name", "Morning mail")
        type("routine-instructions", "Tell me.")
        compose.onNodeWithTag("routine-start").performScrollTo().performClick()
        compose.waitForIdle()
        compose.waitUntil(20_000) { compose.onAllNodesWithText(kind).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(kind).performClick()
        compose.waitForIdle()
        assertTrue("no time beside it", !there("routine-time"))
    }

    @Test fun aServiceIsConnectedFromTheFormAndWhatWasTypedStays() {
        form("When a mail comes in Gmail")
        compose.onNodeWithTag("routine-connect-line").assertTextContains("Connect Google on Studio to use this.")
        compose.onNodeWithText("Create").assertIsNotEnabled()
        compose.onNodeWithTag("routine-connect").performScrollTo().performClick()
        until("settings-plugin-switch")
        assertTrue("the form isn't over the page", !there("routine-name"))
        compose.onNodeWithTag("settings-plugin-switch").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("settings-plugin-switch").assertIsOn()
        compose.onNodeWithContentDescription("Back").performClick()
        gone("settings-plugin-switch")
        until("routine-field-from")
        assertTrue(!there("routine-connect-line"))
        compose.onNodeWithTag("routine-name").assertTextContains("Morning mail")
        compose.onNodeWithTag("routine-instructions").assertTextContains("Tell me.")
        type("routine-field-from", "anna@example.com")
        compose.onNodeWithText("Create").performClick()
        gone("routine-name")
        val sent = JSONObject(fake.hostCalls.last { it.first == "routine.create" }.second)
        assertEquals("gmail" to "anna@example.com", sent.getJSONObject("trigger").let { it.getString("type") to it.getJSONObject("fields").getString("from") })
        compose.waitUntil(20_000) { compose.onAllNodes(readOut("When a mail comes from anna@example.com in Gmail")).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun theBotsSignInIsASwitchInANewOneAndInOneThatIsThere() {
        form("When a web page changes")
        compose.onNodeWithText("Create").assertIsNotEnabled()
        type("routine-field-url", "https://example.com/tickets")
        compose.onNodeWithTag("routine-field-browser").performScrollTo().assertIsOff().performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("routine-field-browser").assertIsOn()
        compose.onNodeWithContentDescription("Use the bot\u2019s sign-in").assertIsOn()
        compose.onNodeWithText("Create").performClick()
        gone("routine-name")
        val made = JSONObject(fake.hostCalls.last { it.first == "routine.create" }.second).getJSONObject("trigger").getJSONObject("fields")
        assertEquals("bot", made.getString("browser"))
        // Opened again it is on; off, the change goes alone.
        compose.onNodeWithTag("routines").performScrollToNode(hasTestTag("routines-of-alpha"))
        compose.waitForIdle()
        compose.onNodeWithTag("routine-edit-made-11").performSemanticsAction(SemanticsActions.OnClick)
        until("routine-field-browser")
        compose.onNodeWithTag("routine-field-browser").performScrollTo().assertIsOn().performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Save").performClick()
        gone("routine-name")
        assertEquals("""{"trigger":{"type":"page","fields":{"browser":""}}}""", JSONObject(fake.hostCalls.last { it.first == "routine.edit" }.second).getJSONObject("patch").toString())
    }

    @Test fun aRefusalStandsAtTheForm() {
        form("When a Slack message comes")
        type("routine-field-in", "Anna")
        compose.onNodeWithText("Create").performClick()
        until("routine-why")
        compose.onNodeWithTag("routine-why").assertTextContains("Slack finds several for \u201CAnna\u201D", substring = true)
        compose.onNodeWithTag("routine-field-in").assertTextContains("Anna")
        compose.onNodeWithText("Create").assertIsEnabled()
    }
}
