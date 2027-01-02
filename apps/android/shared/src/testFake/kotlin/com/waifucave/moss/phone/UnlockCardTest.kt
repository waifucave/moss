package com.waifucave.moss.phone

import android.text.InputType
import android.text.method.PasswordTransformationMethod
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import androidx.activity.ComponentActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.vm.*
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

class UnlockCardTest {
    private val card = SampleData.unlockCard
    private val yes = card.options.first()
    private val always = card.options[1]
    private val no = card.options.last()
    private val fake = FakeEngineClient(Scenario.unlockScreen)
    private var clock = 0L

    private suspend fun shown(client: EngineClient = fake): CardsModel {
        val model = CardsModel(client, PhoneApp.moss, { SampleData.now }, SteadyClock { clock })
        model.load()
        model.readUnlock(card)
        model.scrolled(card, false, true)
        clock += ARM_MS
        return model
    }

    @Test fun theCardNamesTheScreenAndWhoNeedsIt() {
        val about = requireNotNull(card.about())
        assertEquals("Unlock Delta?", about.question)
        assertEquals("Alpha needs Delta's screen, and it is locked. MOSS types your password and locks Delta again when Alpha is done.", about.does)
        assertEquals(AppMarkKind.Lock, about.mark)
        assertEquals(listOf("Unlock once", "Always allow", "Not now"), card.options.map { it.label })
        // Whom it counts for stands in view, with no control over more.
        assertEquals(listOf("Always allow counts for Alpha on Delta."), about.open)
        assertTrue(about.lines.isEmpty() && card.options.none { it.more })
    }

    @Test fun onlyAnAcceptedEntryLetsTheAnswerGo() = runTest {
        val model = shown()
        model.answer(card, always, "another")
        assertEquals(SampleData.wrongPassword, model.unlocks[card]?.said)
        assertTrue(fake.answered.isEmpty())
        model.answer(card, yes, "made up for a test")
        assertEquals(listOf(card.id, card.id), fake.unlockEntries)
        assertEquals(listOf(card.id to "unlock"), fake.answered)
        assertTrue(model.cards.isEmpty() && model.unlocks.isEmpty())
    }

    @Test fun anEmptyOrLongEntryAnswersNothingAndRefusalNeedsNone() = runTest {
        val model = shown()
        model.answer(card, yes)
        assertEquals("Enter Delta's password first.", model.unlocks[card]?.said)
        model.answer(card, always)
        assertEquals("Enter Delta's password first.", model.unlocks[card]?.said)
        model.answer(card, yes, "a".repeat(1025))
        assertTrue(fake.answered.isEmpty())
        model.answer(card, no)
        assertTrue(fake.unlockEntries.isEmpty())
        assertEquals(listOf(card.id to "no"), fake.answered)
    }

    @Test fun withAPasswordKeptAlwaysAllowNeedsNoneAndUnlockOnceStillDoes() = runTest {
        val kept = FakeEngineClient(Scenario.unlockKept)
        val model = shown(kept)
        model.answer(card, yes)
        assertTrue(kept.answered.isEmpty())
        model.answer(card, always)
        assertTrue(kept.unlockEntries.isEmpty())
        assertEquals(listOf(card.id to "always"), kept.answered)
    }

    @Test fun anOlderEngineThatKeepsOneAsksForNone() {
        val older = SampleData.unlockAbout.copy(field = false)
        assertFalse(older.asksFor(yes))
        assertTrue(SampleData.unlockAbout.asksFor(yes) && SampleData.unlockAbout.asksFor(always))
        assertFalse(SampleData.unlockAbout.asksFor(no))
    }

    @Test fun aFailedEntryShowsOnlyThePhonesOwnWords() = runTest {
        val model = shown(object : EngineClient by fake {
            override suspend fun unlockEnter(card: String, about: UnlockAbout, password: String): String? =
                throw IllegalStateException("test failure")
        })
        model.answer(card, yes, "made up")
        assertEquals("The password couldn’t be sent. Try again.", model.unlocks[card]?.said)
        assertTrue(fake.answered.isEmpty())
    }

    @Test fun aChangedCardDuringTheCheckStartsOver() = runTest {
        lateinit var model: CardsModel
        val changed = card.copy(hash = "b".repeat(64))
        model = shown(object : EngineClient by fake {
            override suspend fun unlockEnter(card: String, about: UnlockAbout, password: String): String? {
                model.apply(EngineEvent.CardRequested(changed))
                return null
            }
        })
        model.answer(card, yes, "made up")
        assertTrue(fake.answered.isEmpty() && model.unlocks.isEmpty())
        assertEquals(changed, model.cards.single())
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class UnlockFieldTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val fake = FakeEngineClient(Scenario.unlockScreen)
    private var clock = 0L
    private val cards = CardsModel(fake, PhoneApp.moss, { SampleData.now }, SteadyClock { clock })
    private val window get() = compose.activity.window
    private fun input(view: View): PrivateField? {
        if (view is PrivateField) return view
        if (view is ViewGroup) for (i in 0 until view.childCount) input(view.getChildAt(i))?.let { return it }
        return null
    }
    private fun settle() { compose.waitForIdle(); clock += 1_000; compose.mainClock.advanceTimeBy(1_000); compose.waitForIdle() }
    private fun open(show: (@Composable () -> Unit) -> Unit = { compose.setContent(it) }): PrivateField {
        val conversation = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first { it.id == "alpha" }), fake)
        runBlocking { cards.load() }
        show {
            MossTheme(false) { CompositionLocalProvider(LocalNow provides SampleData.now, LocalStill provides true) {
                ConversationScreen(conversation, cards, onBack = {})
            } }
        }
        compose.waitUntil(10_000) { conversation.messages.isNotEmpty() }
        settle()
        compose.onNodeWithText("Always allow counts for Alpha on Delta.").assertIsDisplayed()
        return compose.runOnIdle { requireNotNull(input(window.decorView)) }
    }

    @Test fun aTypedPasswordIsNotThereAfterAndroidEndedTheApp() {
        val restart = StateRestorationTester(compose)
        val field = open { restart.setContent(it) }
        compose.runOnIdle { field.setText("made up for a test") }
        restart.emulateSavedInstanceStateRestore()
        settle()
        compose.runOnIdle { assertTrue(requireNotNull(input(window.decorView)).text.isEmpty()) }
    }

    @Test fun showingAndHidingLeavesTheKeyboardPrivateAndAnAnswerEmptiesTheField() {
        val field = open()
        compose.runOnIdle {
            assertTrue(window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
            assertFalse(field.isSaveEnabled || field.isSaveFromParentEnabled)
            assertEquals(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS, field.importantForAutofill)
            assertTrue(field.transformationMethod is PasswordTransformationMethod)
            field.setText("another")
        }
        compose.onNodeWithContentDescription("Show password").performClick()
        compose.runOnIdle {
            assertNull(field.transformationMethod)
            assertEquals(InputType.TYPE_TEXT_VARIATION_PASSWORD, field.inputType and InputType.TYPE_MASK_VARIATION)
            assertTrue(field.inputType and InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS != 0)
            assertTrue(field.imeOptions and EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING != 0)
            assertFalse(field.onTextContextMenuItem(android.R.id.copy))
        }
        compose.onNodeWithContentDescription("Hide password").performClick()
        compose.runOnIdle { assertTrue(field.transformationMethod is PasswordTransformationMethod) }
        compose.onNodeWithContentDescription("Always allow").assertIsEnabled().performClick()
        settle()
        compose.onNodeWithText(SampleData.wrongPassword).assertIsDisplayed()
        compose.runOnIdle {
            assertTrue(field.text.isEmpty() && fake.answered.isEmpty())
            assertEquals(listOf(SampleData.unlockCard.id), fake.unlockEntries)
            requireNotNull(input(window.decorView)).setText("made up for a test")
        }
        compose.onNodeWithContentDescription("Unlock once").performClick()
        settle()
        assertEquals(listOf(SampleData.unlockCard.id to "unlock"), fake.answered)
        compose.onNodeWithTag("private-field").assertDoesNotExist()
    }

    @Test fun refusalClearsTheFieldWithoutSubmittingIt() {
        val field = open()
        compose.runOnIdle { field.setText("another") }
        compose.onNodeWithContentDescription("Not now").performClick()
        settle()
        compose.runOnIdle {
            assertTrue(fake.unlockEntries.isEmpty() && field.text.isEmpty())
            assertEquals(listOf(SampleData.unlockCard.id to "no"), fake.answered)
        }
    }

    @Test fun whenTheCardGoesSoDoesTheEntry() {
        val field = open()
        compose.runOnIdle {
            field.setText("another")
            runBlocking { cards.apply(EngineEvent.CardResolved(SampleData.unlockCard.id)) }
        }
        settle()
        compose.runOnIdle {
            assertTrue(field.text.isEmpty() && fake.unlockEntries.isEmpty())
            assertEquals(0, window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE)
        }
    }
}
