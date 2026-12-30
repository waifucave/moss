package com.waifucave.moss.phone

import android.Manifest
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.text.TextRange
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.EngineEvent
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.vm.*
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowSpeechRecognizer
import java.util.Locale

/** An ear with nothing behind it: a test says what it hears. */
class ScriptedEar(override val here: Boolean = true) : DictationEar {
    private var heard: ((DictationHeard) -> Unit)? = null
    var begun = 0; var ended = 0; var dropped = 0
    override fun begin(heard: (DictationHeard) -> Unit) { begun++; this.heard = heard }
    override fun end() { ended++ }
    override fun drop() { dropped++; heard = null }
    fun say(what: DictationHeard) { heard?.invoke(what) }
    fun words(kept: String, guess: String = "") = say(DictationHeard.Words(kept, guess))
}

/** Speaking into the message box of both apps, with a scripted ear in place of the phone's (nothing here opens a microphone). */
@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class DictationTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private var ear = ScriptedEar()
    private lateinit var model: ConversationModel
    private lateinit var client: FakeEngineClient
    private lateinit var cards: CardsModel
    private val field get() = compose.onNodeWithTag("composer-input", useUnmergedTree = true)
    private val microphone get() = compose.onNodeWithTag("composer-microphone")

    // MARK: Where the words go, and what ends it

    private fun put(text: String, start: Int, end: Int, said: String) = DictationText(text, start, end).with(said).first

    @Test fun theWordsGoWhereTheCursorIs() {
        assertEquals("hello there", put("", 0, 0, " hello there "))
        assertEquals("Look at this invoice", put("Look at this", 12, 12, "invoice"))
        assertEquals("Look at it now", put("Look now", 4, 4, "at it"))
        assertEquals("Look at the invoice now", put("Look at this now", 8, 12, "the invoice"))
        assertEquals("Done today.", put("Done.", 4, 4, "today"))
        assertEquals("Line\nnext", put("Line\n", 5, 5, "next"))
        assertEquals("請看這個", put("請看", 2, 2, "這個"))
        assertEquals("Hi there", put("Hi", 40, 42, "there"))
        assertEquals("Keep me", put("Keep me", 4, 4, ""))
        assertEquals("Look here now" to 9, DictationText("Look now", 4, 4).with("here"))
    }

    private fun alone(): Triple<Dictation, ScriptedEar, Array<String>> {
        val e = ScriptedEar(); val box = arrayOf("Hi")
        val d = Dictation(e, CoroutineScope(Dispatchers.Unconfined + Job()), lastWordsMs = 60_000)
        d.start(2, 2, { box[0] }) { t, _ -> box[0] = t }
        return Triple(d, e, box)
    }

    @Test fun theWordsAppearWhileSpeakingAndTheLastOnesStillComeAfterTheStop() {
        val (d, e, box) = alone()
        assertEquals(Dictation.State.starting, d.state)
        e.say(DictationHeard.Listening)
        e.words("", "can you"); assertEquals("Hi can you", box[0])
        e.words("can you look", "at"); assertEquals("Hi can you look at", box[0])
        d.end()
        assertEquals(Dictation.State.ending, d.state); assertEquals(1, e.ended)
        e.words("can you look at it"); e.say(DictationHeard.Done)
        assertEquals("Hi can you look at it", box[0])
        assertFalse(d.isOn); assertNull(d.refusal)
    }

    @Test fun whatThePersonPutThereIsNeverWrittenOver() {
        val (d, e, box) = alone()
        e.say(DictationHeard.Listening); e.words("", "can you")
        box[0] = ""
        e.words("can you look")
        assertEquals("", box[0]); assertFalse(d.isOn)
    }

    @Test fun aCallEndsItAndARefusalIsSaidOnce() {
        val (d, e, box) = alone()
        e.say(DictationHeard.Listening); e.words("can you call")
        e.say(DictationHeard.Done)
        assertFalse(d.isOn); assertEquals("Hi can you call", box[0]); assertNull(d.refusal)
        for (why in DictationRefusal.entries) {
            val (r, f, b) = alone()
            f.say(DictationHeard.Refused(why))
            assertEquals(why, r.refusal); assertFalse(r.isOn); assertEquals("Hi", b[0])
        }
    }

    @Test fun thePhonesOwnLanguageIsPickedFromWhatItHas() {
        val mine = listOf(Locale.forLanguageTag("de-AT"), Locale.forLanguageTag("en-GB"))
        assertEquals("de-DE", SystemEar.pick(mine, listOf("en-GB", "de-DE")))
        assertEquals("en_GB", SystemEar.pick(mine, listOf("en-US", "en_GB")))
        assertNull(SystemEar.pick(mine, listOf("ja-JP")))
    }

    /** Whether there is a microphone at all is Android's word on its on-device recogniser, whatever else the phone has. */
    @Test fun aPhoneThatCantDoItItselfSaysSo() {
        try {
            ShadowSpeechRecognizer.setIsOnDeviceRecognitionAvailable(false)
            assertFalse(SystemEar(compose.activity).here)
            val said = mutableListOf<DictationHeard>()
            SystemEar(compose.activity).begin { said += it }
            assertEquals(listOf<DictationHeard>(DictationHeard.Refused(DictationRefusal.language)), said)
            assertNull("no recogniser is made", ShadowSpeechRecognizer.getLatestSpeechRecognizer())
            ShadowSpeechRecognizer.setIsOnDeviceRecognitionAvailable(true)
            assertTrue(SystemEar(compose.activity).here)
        } finally { ShadowSpeechRecognizer.reset() }
    }

    // MARK: The box

    private fun show(code: Boolean, dark: Boolean = false, allowed: Boolean = true) {
        if (allowed) shadowOf(compose.activity.application).grantPermissions(Manifest.permission.RECORD_AUDIO)
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        client = FakeEngineClient(Scenario.quiet)
        val source = if (code) ConversationModel.Source.OfSession(SampleData.sessions.first { it.id == "c2" }) else ConversationModel.Source.OfBot(SampleData.bots.first())
        model = ConversationModel(source, client)
        cards = CardsModel(client, if (code) PhoneApp.code else PhoneApp.moss, now = { SampleData.now })
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity, LocalStill provides true, LocalDictationEar provides { ear }) {
                MossTheme(dark) { ConversationScreen(model, cards, onBack = {}) }
            }
        }
        compose.waitUntil(20_000) { model.offers != null }
        compose.waitForIdle()
    }
    private fun hear(what: ScriptedEar.() -> Unit) { compose.runOnUiThread { ear.what() }; compose.waitForIdle() }
    private fun tap() { microphone.performClick(); compose.waitForIdle() }

    private fun speaks(code: Boolean) {
        show(code)
        val before = model.messages.size
        microphone.assertIsDisplayed().assertHasClickAction().assertContentDescriptionEquals("Dictate")
        tap()
        assertEquals(1, ear.begun)
        hear { say(DictationHeard.Listening); say(DictationHeard.Level(0.6f)); words("", "Can you look") }
        microphone.assertContentDescriptionEquals("Stop dictation")
        assertEquals("Listening", microphone.fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription))
        assertEquals("Can you look", model.draft)
        field.assertIsNotFocused()
        tap()
        hear { words("Can you look at the invoice"); say(DictationHeard.Done) }
        microphone.assertContentDescriptionEquals("Dictate")
        assertEquals("Can you look at the invoice", model.draft)
        assertEquals("nothing is sent by itself", before, model.messages.size)
        compose.onNodeWithContentDescription("Send").assertIsDisplayed().performClick()
        compose.waitUntil(10_000) { model.draft.isEmpty() }
    }
    @Test fun aBotsBox() = speaks(code = false)
    @Test fun aSessionsBox() = speaks(code = true)

    /** What comes in while the person speaks doesn't end it: the answer that was being written, a bot's card, a session's question. */
    private fun goesOn(code: Boolean) {
        show(code)
        val session = if (code) "c2" else SampleData.bots.first().mainSession
        tap(); hear { say(DictationHeard.Listening); words("", "Can you") }
        compose.runOnUiThread { runBlocking { model.apply(EngineEvent.StatusLine(session, "Thinking")) } }
        compose.waitUntil(10_000) { model.isRunning }
        compose.waitForIdle()
        hear { words("", "Can you look") }
        compose.runOnUiThread { client.finishTurn(session, "This answer is done.") }
        compose.waitUntil(10_000) { !model.isRunning }
        compose.waitForIdle()
        microphone.assertContentDescriptionEquals("Stop dictation")
        compose.runOnUiThread { if (code) client.askQuestion(session, SampleData.questions.getValue("c4")) else { client.raise(SampleData.cards.first { it.bot == "alpha" }); runBlocking { cards.load() } } }
        compose.waitUntil(10_000) { if (code) model.question != null else cards.cards.isNotEmpty() }
        compose.waitForIdle()
        microphone.assertContentDescriptionEquals("Stop dictation")
        assertEquals(0, ear.ended + ear.dropped)
        hear { words("Can you look at the invoice") }
        tap()
        hear { words("Can you look at the invoice and send it"); say(DictationHeard.Done) }
        assertEquals("Can you look at the invoice and send it", model.draft)
        // Now it has the box's place.
        microphone.assertDoesNotExist()
        compose.onAllNodesWithText(if (code) "Green" else "Deny").onFirst().assertExists()
    }
    @Test fun aBotsBoxGoesOnListening() = goesOn(code = false)
    @Test fun aSessionsBoxGoesOnListening() = goesOn(code = true)

    @Test fun atTheCursorAndTypingEndsIt() {
        show(code = false)
        field.performClick(); field.performTextInput("Look now")
        field.performTextInputSelection(TextRange(4))
        tap()
        hear { say(DictationHeard.Listening); words("", "at it") }
        assertEquals("Look at it now", model.draft)
        field.assertIsFocused()
        // The cursor follows the words.
        field.performTextInput("!")
        assertEquals("Look at it! now", model.draft)
        microphone.assertContentDescriptionEquals("Dictate")
        hear { words("at it again") }
        assertEquals("Look at it! now", model.draft)
    }

    @Test fun thePlusMenuAndLeavingTheAppEndIt() {
        show(code = false)
        tap(); hear { say(DictationHeard.Listening); words("One") }
        compose.onNodeWithTag("composer-plus").performClick(); compose.waitForIdle()
        assertEquals(1, ear.ended)
        hear { say(DictationHeard.Done) }
        compose.onNodeWithTag("composer-plus").performClick(); compose.waitForIdle()
        tap(); hear { say(DictationHeard.Listening); words("two") }
        assertEquals("One two", model.draft)
        compose.activityRule.scenario.moveToState(androidx.lifecycle.Lifecycle.State.CREATED)
        compose.activityRule.scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED)
        compose.waitForIdle()
        microphone.assertContentDescriptionEquals("Dictate")
        assertEquals("One two", model.draft)
    }

    @Test fun aPhoneThatCantDoItItselfShowsNoMicrophone() {
        ear = ScriptedEar(here = false)
        show(code = false)
        microphone.assertDoesNotExist()
        compose.onNodeWithContentDescription("Dictate").assertDoesNotExist()
        field.performClick(); field.performTextInput("Typed")
        microphone.assertDoesNotExist()
    }

    @Test fun aRefusedMicrophoneIsSaidWithTheWayToSettings() {
        show(code = false)
        tap(); hear { say(DictationHeard.Refused(DictationRefusal.microphone)) }
        compose.onNodeWithText("The microphone is off").assertIsDisplayed()
        compose.onNodeWithText("Open Settings").assertIsDisplayed()
        compose.onNodeWithText("Not now").performClick()
        compose.onNodeWithText("The microphone is off").assertDoesNotExist()
    }

    @Test fun thePhoneAsksForTheMicrophoneAtTheFirstTap() {
        show(code = false, allowed = false)
        assertEquals(0, ear.begun)
        tap()
        assertEquals("nothing listens before the person said yes", 0, ear.begun)
        val asked = shadowOf(compose.activity).nextStartedActivity ?: shadowOf(compose.activity).lastRequestedPermission
        assertNotNull(asked)
    }

    @OptIn(ExperimentalRoborazziApi::class)
    @Test fun theNewSessionPageHasItToo() {
        shadowOf(compose.activity.application).grantPermissions(Manifest.permission.RECORD_AUDIO)
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        val launch = FakeLaunch.of(scenario = Scenario.quiet).still()
        val client = launch.client()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity, LocalDictationEar provides { ear }) { MossCodeApp(client, launch.launch, false) }
        }
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("composer-microphone").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        tap()
        hear { say(DictationHeard.Listening); say(DictationHeard.Level(0.6f)); words("Move the settings page", "to the new form") }
        compose.onNodeWithTag("new-prompt", useUnmergedTree = true).assertTextEquals("Move the settings page to the new form")
        captureScreenRoboImage("build/outputs/roborazzi/code-dictation-new-session-light.png")
        tap(); hear { say(DictationHeard.Done) }
        microphone.assertContentDescriptionEquals("Dictate")
        compose.onNodeWithContentDescription("Start and send").assertIsDisplayed()
        assertTrue("nothing starts by itself", client.started.isEmpty())
    }

    // MARK: Pictures

    @OptIn(ExperimentalRoborazziApi::class)
    private fun picture(name: String, code: Boolean, dark: Boolean) {
        show(code, dark)
        tap()
        hear { say(DictationHeard.Listening); say(DictationHeard.Level(0.6f)); words("Can you look at the invoice", "and send me what is still open") }
        captureScreenRoboImage("build/outputs/roborazzi/$name-${if (dark) "dark" else "light"}.png")
    }
    @Test fun pictureOfABotsBoxInLight() = picture("moss-dictation-listening", code = false, dark = false)
    @Test fun pictureOfABotsBoxInDark() = picture("moss-dictation-listening", code = false, dark = true)
    @Test fun pictureOfASessionsBoxInLight() = picture("code-dictation-listening", code = true, dark = false)
}
