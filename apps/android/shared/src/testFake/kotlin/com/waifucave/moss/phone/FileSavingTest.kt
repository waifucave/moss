package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.model.Card
import com.waifucave.moss.phone.model.CardOption
import com.waifucave.moss.phone.model.NeedsYou
import com.waifucave.moss.phone.model.SealedValue
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossCodeApp
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The card another environment raises for a file that is saved into its folder (`call-cards.ts`, `tree.write`). */
internal fun saveCard(id: String, path: String, session: String = "c1") = Card(id = id, kind = "tool", computer = "Laptop", session = session,
    issuedAt = System.currentTimeMillis(), expiresAt = System.currentTimeMillis() + 600_000, hash = "h-$id",
    fields = mapOf("title" to SealedValue.Text("Laptop asks you to approve this"), "what" to SealedValue.Text("Write this file?"), "paths" to SealedValue.ListOf(listOf(path))),
    options = listOf(CardOption("approve", CardOption.Kind.approve, "Allow"), CardOption("deny", CardOption.Kind.deny, "Deny")))

/** A file's save that takes its time: another environment asks the person first. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xhdpi")
class FileSavingTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private lateinit var fake: FakeEngineClient
    private val answer = CompletableDeferred<Unit>()

    private fun none(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isEmpty()
    private fun there(tag: String) = compose.waitUntil(10_000) { !none(tag) }
    private fun gone(tag: String) = compose.waitUntil(10_000) { none(tag) }
    private fun press(tag: String) = compose.onNodeWithTag(tag).performClick()
    private fun openFiles() {
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Session actions").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("Session actions").performClick()
        compose.onNodeWithText("Files").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("notes.md").fetchSemanticsNodes().isNotEmpty() }
    }
    private fun openFile() { openFiles(); compose.onAllNodesWithText("notes.md").onFirst().performClick() }
    private fun type(words: String) = compose.onNodeWithTag("file-editor").performTextInput(words)
    private fun reads(words: String) = compose.onNodeWithTag("file-editor").assertTextContains(words)
    private fun saveInTheQuestion() {
        there("edit-unsaved")
        compose.onNode(hasText("Save") and hasClickAction() and hasAnyAncestor(hasTestTag("edit-unsaved"))).performClick()
        gone("edit-unsaved")
    }
    private fun saved(words: String) = compose.waitUntil(10_000) { compose.waitForIdle(); fake.files.getValue("notes.md").first.decodeToString() == words }

    /** The file is open with "Draft. " before its words, and its save will wait. */
    private fun changed() {
        val launch = FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c1").still()
        fake = launch.client()
        compose.setContent { MossCodeApp(fake, launch.launch, false) }
        openFile(); there("edit-file"); press("edit-file"); there("file-editor")
        type("Draft. ")
        fake.saveWaits = answer
    }

    @Test fun whatIsTypedWhileASaveFromTheQuestionWaitsStaysOpenAndUnsaved() {
        changed()
        press("edit-close"); saveInTheQuestion()
        type("More. ")
        compose.runOnIdle { answer.complete(Unit) }
        saved("Draft. Ready for review"); compose.waitForIdle()
        reads("Draft. More. Ready for review")
        compose.onNodeWithTag("edit-save").assertIsEnabled()
    }

    @Test fun withNothingTypedSinceTheFileIsLeftOnceItIsSaved() {
        changed()
        press("edit-close"); saveInTheQuestion()
        compose.runOnIdle { answer.complete(Unit) }
        gone("file-editor"); there("edit-file")
    }

    @Test fun aSaveThatEndsLaterClosesNothingThePersonOpenedSince() {
        changed()
        compose.onNodeWithText("Done").performClick(); saveInTheQuestion()
        compose.onNodeWithText("Done").performClick(); gone("panel-Files")
        openFiles()
        compose.runOnIdle { answer.complete(Unit) }
        saved("Draft. Ready for review"); compose.waitForIdle()
        compose.onNodeWithTag("panel-Files").assertExists()
    }

    @Test fun whileItIsBeingSavedTheFileIsLeftWithoutAQuestionAndItsWordsAreKept() {
        changed()
        press("edit-save")
        press("edit-close"); compose.waitForIdle()
        compose.onNodeWithTag("edit-unsaved").assertDoesNotExist()
        gone("file-editor")
        compose.onAllNodesWithText("notes.md").onFirst().performClick()
        there("file-editor"); reads("Draft. Ready for review")
        compose.runOnIdle { answer.complete(Unit) }
        saved("Draft. Ready for review")
    }

    @Test fun onlyTheCardOfThisSaveIsSaidToWait() {
        changed()
        press("edit-save")
        val row = runBlocking { fake.sessions().first { it.id == "c1" } }
        compose.runOnIdle { fake.raise(saveCard("other", "home/Studio/moss/other.md")); fake.raise(saveCard("deeper", "home/Studio/moss/sub/notes.md")); fake.changeSession(row.copy(needsYou = NeedsYou(1, 1))) }
        compose.waitForIdle()
        compose.onNodeWithTag("edit-waits").assertDoesNotExist()
        compose.runOnIdle { fake.raise(saveCard("mine", "home/Studio/moss/notes.md")) }
        there("edit-waits")
        press("edit-answer"); gone("panel-Files")
        assertEquals("Ready for review", fake.files.getValue("notes.md").first.decodeToString())
    }
}
