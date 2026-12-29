package com.waifucave.moss.phone

import android.view.InputDevice
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.KeyboardShortcutGroup
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.BoxKey
import com.waifucave.moss.phone.ui.EnvironmentScreenHost
import com.waifucave.moss.phone.ui.LocalStill
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.PhoneKey
import com.waifucave.moss.phone.ui.Shortcuts
import com.waifucave.moss.phone.vm.EnvironmentScreenModel
import com.waifucave.moss.phone.model.AskQuestion
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.MossCodeApp
import com.waifucave.moss.phone.ui.PhoneKeys
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.InputDeviceBuilder
import org.robolectric.shadows.ShadowInputEvent

private fun event(code: Int, with: Int = 0, action: Int = KeyEvent.ACTION_DOWN, repeat: Int = 0) = KeyEvent(0, 0, action, code, repeat, with)
private const val CTRL = KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON
private const val SHIFT = KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON
private const val META = KeyEvent.META_META_ON or KeyEvent.META_META_LEFT_ON

private const val KEYBOARD = 7

/** A key of a keyboard with letters that is attached to the phone, or of the one on its screen. */
private fun keyOf(code: Int, with: Int = 0, action: Int = KeyEvent.ACTION_DOWN, attached: Boolean = true): KeyEvent =
    KeyEvent(0, 0, action, code, 0, with, if (attached) KEYBOARD else KeyCharacterMap.VIRTUAL_KEYBOARD, 0).also { e ->
        if (attached) Shadow.extract<ShadowInputEvent>(e).setDevice(InputDeviceBuilder.newBuilder().setId(KEYBOARD).setName("Keyboard")
            .setSources(InputDevice.SOURCE_KEYBOARD).setKeyboardType(InputDevice.KEYBOARD_TYPE_ALPHABETIC).build())
    }

/** The iPad's shortcuts on an attached keyboard. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w800dp-h1280dp-xhdpi")
class PhoneKeysTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun returnSendsOnAnAttachedKeyboardAndIsALineOnTheScreensOwn() {
        fun of(code: Int, with: Int = 0, attached: Boolean = true, composing: Boolean = false, working: Boolean = false) = BoxKey.of(event(code, with), attached, composing, working)
        assertEquals(BoxKey.send, of(KeyEvent.KEYCODE_ENTER))
        assertEquals(BoxKey.line, of(KeyEvent.KEYCODE_ENTER, SHIFT))
        assertEquals(BoxKey.send, of(KeyEvent.KEYCODE_NUMPAD_ENTER, META))
        assertEquals(BoxKey.queue, of(KeyEvent.KEYCODE_ENTER, CTRL or SHIFT, working = true))
        assertNull(of(KeyEvent.KEYCODE_ENTER, attached = false)); assertNull(of(KeyEvent.KEYCODE_ENTER, composing = true))
        assertEquals(BoxKey.stop, of(KeyEvent.KEYCODE_ESCAPE, working = true)); assertNull(of(KeyEvent.KEYCODE_ESCAPE)); assertNull(of(KeyEvent.KEYCODE_A))
    }

    private fun press(code: Int, with: Int = CTRL): Boolean { var took = false; compose.runOnIdle { took = PhoneKeys.handle(event(code, with)) }; compose.waitForIdle(); return took }
    private fun there(tag: String) = compose.waitUntil(10_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
    private fun title(words: String) = compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("session-title") and hasText(words), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
    private fun code(): FakeEngineClient {
        val launch = FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c1").still()
        val fake = launch.client()
        compose.setContent { MossCodeApp(fake, launch.launch, false) }
        there("composer-input")
        return fake
    }
    /** A press that reaches what has the cursor, from the attached keyboard or the one on the screen. */
    private fun typed(code: Int, with: Int = 0, attached: Boolean = true) {
        val root = requireNotNull(compose.onNodeWithTag("composer-input").fetchSemanticsNode().root)
        compose.runOnIdle { for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) root.sendKeyEvent(androidx.compose.ui.input.key.KeyEvent(keyOf(code, with, action, attached))) }
        compose.waitForIdle()
    }
    private fun box() = compose.onNodeWithTag("composer-input").fetchSemanticsNode().config[SemanticsProperties.EditableText].text

    @Test fun inTheMessageBoxReturnSendsWithShiftItIsALineAndEscapeStops() {
        val fake = code()
        val before = fake.sent.size
        compose.runOnIdle { assertTrue("the keyboard counts as attached", PhoneKeys.attached(keyOf(KeyEvent.KEYCODE_A))) }
        compose.onNodeWithTag("composer-input").performClick().performTextInput("First")
        typed(KeyEvent.KEYCODE_ENTER, SHIFT)
        assertEquals("First\n", box()); assertEquals("a line sends nothing", before, fake.sent.size)
        compose.onNodeWithTag("composer-input").performTextInput("second")
        typed(KeyEvent.KEYCODE_ENTER, attached = false)
        assertEquals("the screen's own Return sends nothing", before, fake.sent.size)
        compose.onNodeWithTag("composer-input").performTextReplacement("First\nsecond")
        typed(KeyEvent.KEYCODE_ENTER)
        assertNotEquals("Return is no line there", "First\nsecond\n", box())
        compose.waitUntil(10_000) { compose.waitForIdle(); fake.sent.size == before + 1 }
        assertEquals("c1" to "First\nsecond", fake.sent.last().let { it.first to it.second }); assertEquals("", box())
        compose.runOnIdle { fake.startTurn("c1") }
        assertFalse("c1" in fake.stopped)
        typed(KeyEvent.KEYCODE_ESCAPE)
        compose.waitUntil(10_000) { compose.waitForIdle(); "c1" in fake.stopped }
    }

    private fun letter(code: Int): Boolean { var took = false; compose.runOnIdle { took = PhoneKeys.handle(event(code)) || PhoneKeys.late(event(code)) }; compose.waitForIdle(); return took }

    @Test fun aQuestionsAnswerIsChosenByItsLetter() {
        val fake = code()
        assertFalse("a letter is a letter while nothing is asked", letter(KeyEvent.KEYCODE_B))
        compose.runOnIdle { fake.askQuestion("c1", AskQuestion("ask_day", text = "Which day?", options = listOf(AskQuestion.Option("Friday"), AskQuestion.Option("Saturday")))) }
        there("code-question")
        assertFalse("there is no third answer", letter(KeyEvent.KEYCODE_C))
        assertTrue(letter(KeyEvent.KEYCODE_B))
        compose.waitUntil(10_000) { compose.waitForIdle(); fake.questionsAnswered.isNotEmpty() }
        assertEquals(listOf("c1" to mapOf("Which day?" to "Saturday")), fake.questionsAnswered)
    }

    @Test fun theSessionsTabsAreSteppedThroughPickedAndClosed() {
        code()
        val listed = mutableListOf<KeyboardShortcutGroup>()
        compose.runOnIdle { PhoneKeys.provide(listed) }
        val sessions = listed.first { it.label == "Sessions" }.items
        assertTrue(sessions.map { it.label.toString() }.containsAll(listOf("New session", "Settings", "Search", "Next tab", "Close tab")))
        val tabs = sessions.filter { it.keycode in KeyEvent.KEYCODE_1..KeyEvent.KEYCODE_9 }.map { it.label.toString() }
        assertTrue(press(KeyEvent.KEYCODE_2)); title(tabs[1])
        assertTrue(press(KeyEvent.KEYCODE_TAB)); title(tabs[2 % tabs.size])
        assertTrue(press(KeyEvent.KEYCODE_TAB, CTRL or SHIFT)); title(tabs[1])
        // It goes from the bar, and the next one is shown.
        assertTrue(press(KeyEvent.KEYCODE_W)); title(tabs[2 % tabs.size])
        assertTrue(press(KeyEvent.KEYCODE_N)); there("new-prompt")
    }

    @Test fun aSessionsPanelsOpenByTheirKeysAndNothingOfItUnderSettings() {
        code()
        assertFalse("a letter alone is a letter", press(KeyEvent.KEYCODE_F, 0))
        assertTrue(press(KeyEvent.KEYCODE_F, CTRL or SHIFT)); there("panel-Files")
        compose.onNodeWithText("Done").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("panel-Files").fetchSemanticsNodes().isEmpty() }
        assertTrue(press(KeyEvent.KEYCODE_COMMA, META))
        assertFalse(press(KeyEvent.KEYCODE_F, CTRL or SHIFT)); assertFalse(press(KeyEvent.KEYCODE_N))
    }

    @Test fun underAnEnvironmentsScreenNoShortcutOfTheHiddenAppAnswers() {
        val launch = FakeLaunch.of(scenario = Scenario.longNames).still()
        val fake = launch.client()
        compose.setContent { MossCodeApp(fake, launch.launch, false) }
        there("tab-Environments"); compose.onNodeWithTag("tab-Environments").performClick()
        there("environment-Studio"); compose.onNodeWithTag("environment-Studio").performClick()
        there("environment-screen"); compose.onNodeWithTag("environment-screen").performClick()
        compose.waitForIdle()
        for (code in listOf(KeyEvent.KEYCODE_F, KeyEvent.KEYCODE_K, KeyEvent.KEYCODE_N, KeyEvent.KEYCODE_T, KeyEvent.KEYCODE_1)) assertFalse(KeyEvent.keyCodeToString(code), press(code))
        compose.onNodeWithTag("panel-search").assertDoesNotExist()
    }

    @Test fun theyAnswerAgainOnceTheScreenIsClosedWhateverCameUnderItMeanwhile() {
        val shown = mutableStateOf<EnvironmentScreenModel?>(null)
        var page by mutableIntStateOf(1); var bot = 0
        val fake = com.waifucave.moss.phone.client.FakeEngineClient(Scenario.idle)
        compose.setContent { MossTheme(false) { CompositionLocalProvider(LocalStill provides true) {
            EnvironmentScreenHost(shown, fake, PhoneApp.moss, "MOSS", null, {}) {
                // As the page's own shortcuts are, given anew when another page comes.
                key(page) { Shortcuts("Bots $page", listOf(PhoneKey("Second bot", KeyEvent.KEYCODE_2) { bot++ })) }
            }
        } } }
        assertTrue(press(KeyEvent.KEYCODE_2))
        compose.runOnIdle { shown.value = EnvironmentScreenModel("Notebook", fake) {} }
        assertFalse(press(KeyEvent.KEYCODE_2))
        compose.runOnIdle { page = 2 }
        assertFalse(press(KeyEvent.KEYCODE_2))
        compose.runOnIdle { shown.value = null }
        assertTrue(press(KeyEvent.KEYCODE_2)); assertEquals(2, bot)
    }

    @Test fun theSearchOpensWithTheCursorInIt() {
        code()
        assertTrue(press(KeyEvent.KEYCODE_F)); there("panel-search")
        compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("panel-search") and isFocused()).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun mossGoesToTheNextBotAndToAnyByItsNumber() {
        val launch = FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha").still()
        val fake = launch.client()
        compose.setContent { MossApp(fake, launch.launch, false) }
        there("composer-input")
        val listed = mutableListOf<KeyboardShortcutGroup>()
        compose.runOnIdle { PhoneKeys.provide(listed) }
        val names = listed.first { it.label == "Bots" }.items.filter { it.keycode in KeyEvent.KEYCODE_1..KeyEvent.KEYCODE_9 }.map { it.label.toString() }
        assertTrue(names.size > 1)
        fun shown(name: String) = compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Message $name").fetchSemanticsNodes().isNotEmpty() }
        assertTrue(press(KeyEvent.KEYCODE_2)); shown(names[1])
        assertTrue(press(KeyEvent.KEYCODE_DPAD_UP, KeyEvent.META_ALT_ON or KeyEvent.META_ALT_LEFT_ON)); shown(names[0])
    }
}
