package com.waifucave.moss.phone

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.client.KeptFileSamples
import com.waifucave.moss.phone.ui.PhoneWords
import com.waifucave.moss.phone.ui.phoneText
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.model.TerminalText
import com.waifucave.moss.phone.model.WorkProposal
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.MossCodeApp
import com.waifucave.moss.phone.ui.MadePage
import com.waifucave.moss.phone.ui.LocalTalkSound
import com.waifucave.moss.phone.vm.TalkSound
import com.waifucave.moss.phone.model.PhoneTalk
import com.waifucave.moss.phone.model.TalkAudio
import com.waifucave.moss.phone.model.TalkReady
import com.waifucave.moss.phone.model.OpenTalk
import com.waifucave.moss.phone.model.readStampedFile
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.FolderResults
import com.waifucave.moss.phone.ui.FolderSearch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class CodePanelPicturesTest(private val dark: Boolean) {
    companion object {
        @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "dark={0}")
        fun cases() = listOf(arrayOf<Any>(false), arrayOf<Any>(true))
    }
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phone() = picture("phone", false)

    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun codeTable() = tablePicture("normal")
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun codeTableLargest() = tablePicture("largest")
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun codeTableWide() = tablePicture("seven")
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun codeTableLong() = tablePicture("thirty")
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun codeTableWriting() = tablePicture("writing")

    @OptIn(ExperimentalRoborazziApi::class)
    private fun tablePicture(page: String) {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        val launch = FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c1", scrollTop = true,
            scrollBy = if (page == "thirty") 460 else 0).still()
        val fake = launch.client()
        // The same reply as the Mac's release notes in pictures-probe.ts.
        val source = tablePages[if (page == "largest") "normal" else page]?.last()?.text ?: """
            How long the pages take now:

            | Page | Before | Now |
            | --- | --- | --- |
            | Orders | 2.4 s | 0.6 s |
            | Cart | 0.9 s | 0.5 s |
            | Checkout | 1.1 s | 1.0 s |
        """.trimIndent()
        fake.setConversation("c1", listOf(ChatMessage("c1#1", MessageRole.agent, source, SampleData.ago(15), coming = page == "writing")))
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, if (page == "largest") 2f else 1f) { MossCodeApp(fake, launch.launch, dark) }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("transcript-c1#1", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        val look = if (dark) "dark" else "light"
        val table = compose.onNodeWithTag("code-table", useUnmergedTree = true)
        table.assertExists()
        captureScreenRoboImage("build/outputs/roborazzi/code-table-$page-$look.png")
        if (page == "seven") {
            table.performTouchInput { swipeLeft() }
            compose.waitForIdle()
            captureScreenRoboImage("build/outputs/roborazzi/code-table-scrolled-$look.png")
        }
    }


    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun agents() = agentPictures(1f)
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun agentsLargest() = agentPictures(2f)
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun agentsScrolled() = agentPictures(1f, scroll = true)
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun agentsScrolledLargest() = agentPictures(2f, scroll = true)

    /** A sheet and a dialog have windows of their own: the activity's letters are set as well. */
    private fun lettersEverywhere(scale: Float) {
        if (scale != 1f) compose.runOnUiThread { compose.activity.resources.let { r ->
            @Suppress("DEPRECATION")
            r.updateConfiguration(android.content.res.Configuration(r.configuration).apply { fontScale = scale }, r.displayMetrics)
        } }
    }

    @OptIn(ExperimentalRoborazziApi::class)
    private fun agentPictures(scale: Float, scroll: Boolean = false) {
        compose.runOnUiThread {
            compose.activity.actionBar?.hide()
            // The sheet has its own window, so set the activity's font scale as well.
            if (scale != 1f) compose.activity.resources.let { r ->
                @Suppress("DEPRECATION")
                r.updateConfiguration(android.content.res.Configuration(r.configuration).apply { fontScale = scale }, r.displayMetrics)
            }
        }
        val launch = FakeLaunch.of(Screen.session, scenario = Scenario.work, openID = "c3").still()
        val fake = launch.client().apply {
            showAgentGroup(history = scroll)
            code.order = "pins,agents,environment,connectors,outputs,changes,tasks"
        }
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, scale) { MossCodeApp(fake, launch.launch, dark) }
            }
        }
        fun capture(part: String) {
            compose.waitForIdle()
            val suffix = (if (scale > 1f) "largest-" else "") + if (dark) "dark" else "light"
            captureScreenRoboImage("build/outputs/roborazzi/code-agents-$part-$suffix.png")
        }
        fun awaitTag(tag: String) {
            compose.waitUntil(10_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
        }
        awaitTag("agent-step")
        compose.onNodeWithTag("agent-step").assertTextContains("1 running · 2 finished · 840 tokens")
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Unpin answer").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("agent-summary").assertDoesNotExist()
        val time = compose.onNodeWithTag("answer-time").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        for (label in listOf("Read aloud", "Unpin answer")) {
            val control = compose.onNodeWithContentDescription(label).assertIsDisplayed().fetchSemanticsNode().boundsInRoot
            org.junit.Assert.assertFalse("The time overlaps $label", time.overlaps(control))
        }
        if (scroll) {
            compose.onNodeWithTag("conversation-list").performTouchInput { swipeDown(startY = bottom * .30f, endY = bottom * .8f) }
            awaitTag("agent-summary")
            compose.onNodeWithTag("agent-summary").assertTextContains("1 running · 2 finished · 840 tokens")
            capture("scrolled")
            compose.onNodeWithTag("agent-summary").performClick()
            awaitTag("task-keyboard")
            compose.onNodeWithTag("task-keyboard").assertTextContains("Check keyboard navigation")
            return
        }
        capture("step")
        compose.onNodeWithTag("agent-step").performClick()
        awaitTag("task-keyboard")
        compose.onNodeWithTag("task-keyboard").performScrollTo().assertTextContains("Running", substring = true)
        capture("group")
        if (scale == 1f) {
            compose.onNodeWithTag("task-recent").assertTextContains("Done", substring = true)
            compose.onNodeWithTag("task-empty").assertTextContains("Failed", substring = true)
        }
        compose.onNodeWithTag("task-keyboard").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("task-keyboard").fetchSemanticsNodes().isEmpty() }
        val note = hasText("Testing the arrow keys", substring = true)
        compose.onNode(note).assertIsDisplayed()
        capture("detail")
        compose.onNodeWithText("Done").assertIsDisplayed().performSemanticsAction(SemanticsActions.OnClick)
        compose.waitUntil(10_000) { compose.onAllNodes(note).fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithContentDescription("Session actions").performClick()
        compose.onNodeWithText("Overview").performScrollTo().performClick()
        val unpin = hasContentDescription("Unpin answer") and hasAnyAncestor(hasTestTag("work-overview"))
        compose.waitUntil(10_000) { compose.onAllNodes(unpin).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Pinned answers").assertIsDisplayed()
        capture("pin")
        compose.onNode(unpin).performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Pinned answers").fetchSemanticsNodes().isEmpty() }
    }

    @Test @Config(qualifiers = "w960dp-h720dp-xhdpi")
    fun tablet() = picture("tablet", false)
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun largeCard() = picture("phone-card", true)
    @Test @Config(qualifiers = "w960dp-h720dp-xhdpi")
    fun largeCardTablet() = picture("tablet-card", true)

    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phoneLibrary() = library("phone")
    @Test @Config(qualifiers = "w960dp-h720dp-xhdpi")
    fun tabletLibrary() = library("tablet")

    @OptIn(ExperimentalRoborazziApi::class)
    private fun library(device: String) {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        val launch = FakeLaunch.of(Screen.search, scenario = Scenario.keptFiles).still()
        val fake = launch.client()
        val picture = fake.libraryItems.single { it.name == "Harbour.jpg" }
        fake.libraryBytes[picture.id] = KeptFileSamples.small
        fun capture(part: String, japanese: () -> Unit) {
            val suffix = if (dark) "dark" else "light"
            captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-$part-$suffix.png")
            if (dark) return
            val previous = PhoneWords.choice
            try {
                compose.runOnIdle { PhoneWords.choose("ja") }
                compose.waitForIdle()
                japanese()
                captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-$part-ja.png")
            } finally {
                compose.runOnIdle { PhoneWords.choose(previous) }
                compose.waitForIdle()
            }
        }
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, 1f) { MossCodeApp(fake, launch.launch, dark) }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("open-library").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("open-library").assertIsDisplayed()
        compose.waitForIdle()
        capture("sessions") { compose.onNodeWithText("ライブラリ").assertIsDisplayed() }
        compose.onNodeWithTag("open-library").performClick()
        val sheet = hasContentDescription("Budget 2027.xlsx", substring = true)
        compose.waitUntil(10_000) { compose.onAllNodes(sheet).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("library-filter").assertIsDisplayed()
        compose.onNode(sheet).assertIsDisplayed()
        compose.waitForIdle()
        capture("library") {
            compose.onNodeWithContentDescription("作成者と並び順").assertIsDisplayed()
            compose.onNodeWithText("ファイル2件をコピー中です。", substring = true).assertIsDisplayed()
        }
        // Code presents the Library in a dialog. Its viewer must be above that dialog and close back into it.
        forgetTheSharedFolder()
        try {
            compose.onNode(hasContentDescription(picture.name, substring = true)).performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("zoom-close").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithTag("zoom-close").assertIsDisplayed()
            compose.onNodeWithTag("library-filter").assertDoesNotExist()
            // A swipe goes on to the next one of the list, and back.
            fun shown(name: String) = compose.waitUntil(10_000) {
                compose.waitForIdle()
                compose.onAllNodesWithContentDescription(name).let { it.fetchSemanticsNodes().isNotEmpty() && it[0].isDisplayed() }
            }
            shown("Picture: Harbour.jpg")
            compose.onNodeWithTag("zoom").performTouchInput { swipeLeft() }
            shown("Film: Walkthrough.mp4")
            compose.onNodeWithTag("zoom").performTouchInput { swipeRight() }
            shown("Picture: Harbour.jpg")
            compose.onNodeWithTag("zoom-close").performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("zoom").fetchSemanticsNodes().isEmpty() }
            compose.onNodeWithTag("library-filter").assertIsDisplayed()
        } finally { forgetTheSharedFolder() }
        compose.onNode(sheet).performTouchInput { longClick() }
        compose.onNodeWithText("Go to session").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("session-title", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("session-title", useUnmergedTree = true).assertTextEquals("Fix the flaky pairing test")
        compose.waitForIdle()
        capture("session") { compose.onNodeWithContentDescription("セッションの操作").assertIsDisplayed() }
    }

    /** A coding routine's form, its name and folder longer than their fields: the name's beginning shows, the folder's end. Both are written on. */
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phoneRoutine() = routine("phone", 1f)
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phoneRoutineLargest() = routine("phone-largest", 2f)

    @OptIn(ExperimentalRoborazziApi::class)
    private fun routine(device: String, scale: Float) {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        lettersEverywhere(scale)
        val launch = FakeLaunch.of(Screen.search, scenario = Scenario.multiHost).still()
        val fake = launch.client()
        val name = "Look over the open changes and write what still waits"
        val folder = "/Users/me/Projects/moss/apps/android/shared/src/main/kotlin"
        kotlinx.coroutines.runBlocking { fake.code.saveRoutine(com.waifucave.moss.phone.model.CodingRoutine("changes", SampleData.computerName, name, "0 9 * * 1-5", folder, "codex", instructions = "Say it in five lines.")) }
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, scale) { MossCodeApp(fake, launch.launch, dark) }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Session list actions").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("Session list actions").performClick()
        compose.onNodeWithTag("list-menu-more").performClick()
        compose.onNode(hasText("Routines") and hasClickAction() and hasAnyAncestor(isPopup())).performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("routine-open").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("routine-open").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("routine-name").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("routine-name").assertTextContains(name)
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-routine-${if (dark) "dark" else "light"}.png")
        // The rest of the form: when, where, and the agent with its model.
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("advanced-model").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("advanced-runs").performScrollTo().performClick()
        compose.onNode(hasText("Every week") and hasAnyAncestor(isPopup())).performClick()
        compose.onNodeWithTag("advanced-model").performScrollTo()
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-routine-rest-${if (dark) "dark" else "light"}.png")
        compose.onNodeWithTag("routine-root").performScrollTo().assertTextContains(folder)
        compose.onNodeWithTag("routine-root").performScrollTo().performTextReplacement("/Users/me/moss")
        compose.onNodeWithTag("routine-root").assertTextContains("/Users/me/moss")
        compose.onNodeWithTag("routine-name").performScrollTo().performTextReplacement("Open changes")
        compose.onNodeWithText("Save routine").performScrollTo().assertIsEnabled()
    }

    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phoneTerminal() = terminal("phone")
    @Test @Config(qualifiers = "w960dp-h720dp-xhdpi")
    fun tabletTerminal() = terminal("tablet")

    /** Open the session's terminal from its own menu and wait for its tab to deliver output. */
    @OptIn(ExperimentalRoborazziApi::class)
    private fun terminal(device: String) {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        val launch = FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c1").still()
        val fake = launch.client()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, 1f) { MossCodeApp(fake, launch.launch, dark) }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Read aloud").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("Session actions").performClick()
        compose.onNodeWithText("Terminal").performClick()
        val create = "New terminal on ${SampleData.computerName}"
        compose.waitUntil(10_000) { compose.onAllNodesWithText(create).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(create).performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("terminal-output").fetchSemanticsNodes().isNotEmpty() }
        val sample = """
            Studio > git status --short --branch
            ## lane/pairing
             M tests/pairing.test.ts

            Studio > git diff --stat
             tests/pairing.test.ts | 4 ++--
             1 file changed, 2 insertions(+),
             2 deletions(-)

            Studio >
        """.trimIndent()
        compose.runOnIdle {
            val tab = fake.code.terminalText.value.keys.single()
            org.junit.Assert.assertTrue(("c1" to tab) in fake.code.watching)
            fake.code.terminalText.value = mapOf(tab to TerminalText(sample))
        }
        compose.onNodeWithTag("terminal-output").assertTextEquals(sample).assertIsDisplayed()
        compose.onNodeWithTag("terminal-input").assertExists()
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-terminal-${if (dark) "dark" else "light"}.png")
    }

    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phoneFileEdit() = fileEdit("phone", 1f)
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phoneFileEditLargest() = fileEdit("phone-largest", 2f)

    /** A file is opened from the session's folder, changed and saved; one that the agent changed meanwhile, and one that is left unsaved, are asked about. */
    @OptIn(ExperimentalRoborazziApi::class)
    private fun fileEdit(device: String, scale: Float) {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        lettersEverywhere(scale)
        val launch = FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c1").still()
        val fake = launch.client()
        fake.files["notes.md"] = "# Release notes\n\n- Pairing waits for both sides\n- The list keeps its place\n\nReady for review\n".toByteArray() to 1L
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, scale) { MossCodeApp(fake, launch.launch, dark) }
            }
        }
        fun picture(name: String) { compose.waitForIdle(); captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-file-$name-${if (dark) "dark" else "light"}.png") }
        fun there(tag: String) = compose.waitUntil(10_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Session actions").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("Session actions").performClick()
        compose.onNodeWithText("Files").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("notes.md").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("notes.md").performClick()
        there("edit-file")
        compose.onNodeWithTag("edit-file").performClick()
        there("file-editor")
        compose.onNodeWithTag("edit-save").assertIsNotEnabled()
        compose.onNodeWithTag("file-editor").performTextInput("Draft. ")
        compose.onNodeWithTag("edit-save").assertIsEnabled()
        picture("edit")
        compose.runOnIdle { fake.files["notes.md"] = "The agent wrote this".toByteArray() to 7L }
        compose.onNodeWithTag("edit-save").performClick()
        there("edit-clash")
        compose.runOnIdle { assertEquals("The agent wrote this", fake.files.getValue("notes.md").first.decodeToString()) }
        compose.onNodeWithText("Keep editing").performClick()
        compose.onNodeWithText("Done").performClick()
        there("edit-unsaved")
        compose.onNodeWithTag("edit-drop").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("panel-Files").fetchSemanticsNodes().isEmpty() }
    }

    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phoneFileWaits() = fileWaits("phone", 1f)
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phoneFileWaitsLargest() = fileWaits("phone-largest", 2f)

    /** A save that another environment asks about first: its card is reached from the open file, the words stay, and the answer saves them. */
    @OptIn(ExperimentalRoborazziApi::class)
    private fun fileWaits(device: String, scale: Float) {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        lettersEverywhere(scale)
        val launch = FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c1").still()
        val fake = launch.client()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { Themed(dark, scale) { MossCodeApp(fake, launch.launch, dark) } }
        }
        fun there(tag: String) = compose.waitUntil(10_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
        fun openFile() {
            compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Session actions").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithContentDescription("Session actions").performClick()
            compose.onNodeWithText("Files").performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithText("notes.md").fetchSemanticsNodes().isNotEmpty() }
            // (Opened before, it stands among the last files too.)
            compose.onAllNodesWithText("notes.md").onFirst().performClick()
        }
        openFile()
        there("edit-file"); compose.onNodeWithTag("edit-file").performClick(); there("file-editor")
        compose.onNodeWithTag("file-editor").performTextInput("Draft. ")
        val answer = kotlinx.coroutines.CompletableDeferred<Unit>()
        fake.saveWaits = answer
        compose.onNodeWithTag("edit-save").performClick()
        compose.runOnIdle { fake.raise(saveCard("save", "home/Laptop/work/notes.md")) }
        there("edit-answer")
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-file-waits-${if (dark) "dark" else "light"}.png")
        // To the session, where the card stands: nothing is asked, and nothing is lost.
        compose.onNodeWithTag("edit-answer").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("panel-Files").fetchSemanticsNodes().isEmpty() }
        openFile(); there("file-editor")
        compose.onNodeWithTag("file-editor").assertTextContains("Draft. Ready for review")
        compose.runOnIdle { assertEquals("Ready for review", fake.files.getValue("notes.md").first.decodeToString()); answer.complete(Unit) }
        compose.waitUntil(10_000) { compose.waitForIdle(); fake.files.getValue("notes.md").first.decodeToString() == "Draft. Ready for review" }
        compose.onNodeWithTag("edit-save").assertIsNotEnabled()
    }

    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phoneFileAsks() = fileAsks("phone", 1f)
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phoneFileAsksLargest() = fileAsks("phone-largest", 2f)

    /** What is asked over a file, without the sheet it stands in: a picture of the whole screen draws that sheet over the question. */
    @OptIn(ExperimentalRoborazziApi::class)
    private fun fileAsks(device: String, scale: Float) {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        lettersEverywhere(scale)
        val fake = com.waifucave.moss.phone.client.FakeEngineClient()
        val edit = kotlinx.coroutines.runBlocking { requireNotNull(com.waifucave.moss.phone.vm.FileEdit.of(fake, "c1", "notes.md", fake.readStampedFile("c1", "notes.md"))) }
        compose.setContent { Themed(dark, scale) { MossTheme(dark) { Surface { com.waifucave.moss.phone.ui.FileEditor(edit) {} } } } }
        fun picture(name: String) { compose.waitForIdle(); captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-file-$name-${if (dark) "dark" else "light"}.png") }
        compose.onNodeWithTag("file-editor").performTextInput("Draft. ")
        compose.runOnIdle { edit.clash = com.waifucave.moss.phone.model.FileSaved.Not(gone = false) }
        compose.onNodeWithTag("clash-replace").assertIsDisplayed()
        picture("changed")
        compose.runOnIdle { edit.clash = com.waifucave.moss.phone.model.FileSaved.Not(gone = true) }
        compose.onNodeWithText("Save it again").assertIsDisplayed()
        picture("gone")
        compose.onNodeWithText("Keep editing").performClick()
        compose.onNodeWithTag("edit-close").performClick()
        compose.onNodeWithTag("edit-drop").assertIsDisplayed()
        picture("unsaved")
    }

    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phonePage() = page("phone", 1f)
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phonePageLargest() = page("phone-largest", 2f)

    /** The page a session has open: shown as a phone's at a chosen size, and a part of it pointed at. */
    @OptIn(ExperimentalRoborazziApi::class)
    private fun page(device: String, scale: Float) {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        lettersEverywhere(scale)
        val fake = com.waifucave.moss.phone.client.FakeEngineClient(Scenario.browserTab)
        val box = mutableListOf<com.waifucave.moss.phone.model.PointedPart>()
        var left = false
        val model = com.waifucave.moss.phone.vm.TabWatchModel(SampleData.alphaTab, fake, into = { box += it; true })
        compose.setContent { Themed(dark, scale) { MossTheme(dark) { com.waifucave.moss.phone.ui.TabWatchScreen(model) { left = true } } } }
        fun picture(name: String) { compose.waitForIdle(); captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-page-$name-${if (dark) "dark" else "light"}.png") }
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Point at a part of the page").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("tab-take-over").assertIsDisplayed()
        assertTrue("nothing is streamed for a tab that is only watched", fake.watches.isEmpty())
        picture("pictures")
        compose.onNodeWithContentDescription("Point at a part of the page").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("page-pointer").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("point-add").assertIsNotEnabled()
        // On the button, which stands inside a section.
        compose.onNodeWithTag("page-pointer").performTouchInput { click(androidx.compose.ui.geometry.Offset(width * 120f / 640f, height * 264f / 400f)) }
        compose.onNodeWithTag("page-chosen-name").assertTextEquals("Button “Download”")
        picture("point")
        compose.onNodeWithTag("page-pointer").performTouchInput { swipe(androidx.compose.ui.geometry.Offset(width * 0.1f, height * 0.1f), androidx.compose.ui.geometry.Offset(width * 0.7f, height * 0.6f)) }
        compose.onNodeWithTag("page-chosen-name").assertTextEquals("Marked area")
        compose.onNodeWithTag("point-add").performClick()
        compose.waitUntil(10_000) { compose.waitForIdle(); left }
        assertEquals("Marked area", box.single().name)
        fake.code.onShowAs = { d -> d?.let { fake.watches.last().resize(it.width, it.height, SampleData.tabJPEG(217, "Quarterly report")) } }
        compose.onNodeWithTag("tab-take-over").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("tab-give-back").fetchSemanticsNodes().isNotEmpty() }
        picture("live")
        compose.onNodeWithContentDescription("Device").performClick()
        compose.onNodeWithTag("page-phone").performClick()
        compose.onNodeWithTag("page-width").performTextReplacement("120")
        compose.onNodeWithTag("page-apply").assertIsNotEnabled()
        compose.onNodeWithTag("page-width").performTextReplacement("360")
        compose.onNodeWithTag("page-apply").performClick()
        compose.waitForIdle()
        picture("size")
        assertEquals(listOf(390 to 844, 360 to 844), fake.code.shownAs.map { it?.width to it?.height })
    }

    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phonePrivateChat() = privateChat("phone", 1f)
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phonePrivateChatLargest() = privateChat("phone-largest", 2f)

    /** A private chat is offered again on the start page, opens as it was, and is said when it was deleted meanwhile. */
    @OptIn(ExperimentalRoborazziApi::class)
    private fun privateChat(device: String, scale: Float) {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        lettersEverywhere(scale)
        val launch = FakeLaunch.of(Screen.home, scenario = Scenario.quiet).still()
        val fake = launch.client()
        kotlinx.coroutines.runBlocking { fake.code.startPrivate(SampleData.computerName, null, null) }
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { Themed(dark, scale) { MossCodeApp(fake, launch.launch, dark) } }
        }
        fun picture(name: String) { compose.waitForIdle(); captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-private-$name-${if (dark) "dark" else "light"}.png") }
        fun there(tag: String) = compose.waitUntil(10_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
        there("resume-private")
        picture("resume")
        compose.onNodeWithTag("resume-private").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("session-title", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.runOnIdle { fake.code.away(); }
        compose.waitForIdle()
        compose.runOnIdle { fake.code.back(kept = false) }
        there("private-gone")
        picture("gone")
    }

    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phoneTerminalProgram() = program("phone", 1f)
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phoneTerminalProgramLargest() = program("phone-largest", 2f)

    /** A program that draws the whole screen: its colours, the line it stands on, and the keys that go to it one by one. */
    @OptIn(ExperimentalRoborazziApi::class)
    private fun program(device: String, scale: Float) {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        lettersEverywhere(scale)
        val esc = "\u001b"
        val screen = com.waifucave.moss.phone.model.TerminalScreen().also { it.resize(44, 18) }
        screen.write("$esc[?1049h$esc[?1h$esc[2J$esc[H$esc[1mWhich checks should run?$esc[0m\r\n\r\n")
        listOf("Tests", "Types", "Links", "Pictures").forEachIndexed { i, name ->
            screen.write(if (i == 1) "$esc[36m❯ ◉ $name$esc[0m\r\n" else "  $esc[32m◯$esc[0m $name\r\n")
        }
        screen.write("\r\n$esc[90mSpace to choose, Enter to go on$esc[0m$esc[18;1H$esc[7m 1 chosen $esc[0m$esc[4;3H")
        val look = screen.look()
        val sent = mutableListOf<String>()
        val keys = com.waifucave.moss.phone.vm.TerminalKeys(kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Unconfined)) { text, _ -> sent += text }
        compose.setContent {
            Themed(dark, scale) { MossTheme(dark) {
                Surface { Column(Modifier.fillMaxSize()) {
                    com.waifucave.moss.phone.ui.TerminalView(TerminalText(look.text, look = look), keys, 400.dp, true)
                } }
            } }
        }
        compose.onNodeWithTag("terminal-output").assertIsDisplayed()
        compose.onNodeWithTag("terminal-key-down").performScrollTo().performClick()
        compose.onNodeWithTag("terminal-key-Ctrl").performScrollTo().performClick()
        compose.onNodeWithTag("terminal-input").performTextInput("d")
        compose.onNodeWithTag("terminal-key-enter").performScrollTo().performClick()
        compose.runOnIdle { assertEquals(listOf("${esc}OB", "\u0004", "\r"), sent) }
        compose.onNodeWithTag("terminal-key-escape").performScrollTo()
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-terminal-program-${if (dark) "dark" else "light"}.png")
    }

    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phoneVoice() = voice("phone")
    @Test @Config(qualifiers = "w960dp-h720dp-xhdpi")
    fun tabletVoice() = voice("tablet")
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun botVoice() = voice("phone", bot = true)
    @Test @Config(qualifiers = "w960dp-h720dp-xhdpi")
    fun botVoiceTablet() = voice("tablet", bot = true)
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun botVoiceLargest() = voice("phone", bot = true, scale = 2f)
    @Test @Config(qualifiers = "w960dp-h720dp-xhdpi")
    fun botVoiceTabletLargest() = voice("tablet", bot = true, scale = 2f)

    @OptIn(ExperimentalRoborazziApi::class)
    private fun voice(device: String, bot: Boolean = false, scale: Float = 1f) {
        // The call dialog has its own window. The density supplied to the chat underneath does not reach it.
        if (scale != 1f) compose.runOnUiThread {
            val resources = compose.activity.resources
            @Suppress("DEPRECATION")
            resources.updateConfiguration(android.content.res.Configuration(resources.configuration).apply { fontScale = scale }, resources.displayMetrics)
        }
        org.robolectric.Shadows.shadowOf(compose.activity.application).grantPermissions(android.Manifest.permission.RECORD_AUDIO)
        val launch = if (bot) FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha").still()
            else FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c1").still()
        val fake = launch.client()
        val suffix = (if (scale > 1f) "largest-" else "") + if (dark) "dark" else "light"
        var checked = false
        var starts = 0
        var ends = 0
        val current = fake.code.controls.value
        if (!bot) fake.code.controls.value = current.copy(features = current.features + if (device == "phone") "talk" else "voice")
        fake.voice = object : PhoneTalk {
            override suspend fun ready(): TalkReady { checked = true; return TalkReady(true, true) }
            override suspend fun open(session: String): OpenTalk {
                org.junit.Assert.assertTrue(checked)
                org.junit.Assert.assertEquals(if (bot) "s_alpha" else "c1", session)
                starts++
                return OpenTalk("one", PhoneTalk.RATE, System.currentTimeMillis() + 600000)
            }
            override suspend fun read(id: String): TalkAudio = kotlinx.coroutines.awaitCancellation()
            override suspend fun write(id: String, pcm: ByteArray) { error("No speech in this scene") }
            override suspend fun end(id: String) { ends++ }
        }
        val sound = object : TalkSound {
            override fun begin() {}
            override suspend fun capture(consume: suspend (ByteArray) -> Unit): Unit = kotlinx.coroutines.awaitCancellation()
            override suspend fun play(pcm: ByteArray) {}
            override fun flush() {}
            override fun close() {}
        }
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity, LocalTalkSound provides { _, _ -> sound }) {
                Themed(dark, scale) { if (bot) MossApp(fake, launch.launch, dark) else MossCodeApp(fake, launch.launch, dark) }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Voice conversation").fetchSemanticsNodes().isNotEmpty() }
        if (bot) captureScreenRoboImage("build/outputs/roborazzi/moss-$device-voice-header-$suffix.png")
        compose.onNodeWithContentDescription("Voice conversation").performClick()
        if (bot) {
            compose.waitUntil(10_000) { compose.onAllNodesWithText("Start voice conversation").fetchSemanticsNodes().isNotEmpty() }
            compose.runOnIdle { assertEquals(0, starts) }
            captureScreenRoboImage("build/outputs/roborazzi/moss-$device-voice-start-$suffix.png")
            compose.onNodeWithText("Start voice conversation").performClick()
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Microphone on").fetchSemanticsNodes().isNotEmpty() }
        if (bot) {
            if (scale == 2f) compose.onNodeWithText("Microphone on").assertHeightIsAtLeast(26.dp)
            compose.onNodeWithText("Mute").assertIsDisplayed()
            compose.onNodeWithText("End").assertIsDisplayed()
            captureScreenRoboImage("build/outputs/roborazzi/moss-$device-voice-connected-$suffix.png")
        }
        compose.onNodeWithText("Mute").performClick()
        compose.onNodeWithText("Microphone off").assertIsDisplayed()
        if (bot) {
            compose.onNodeWithText("Unmute").assertIsDisplayed()
            compose.onNodeWithText("End").assertIsDisplayed()
            captureScreenRoboImage("build/outputs/roborazzi/moss-$device-voice-live-$suffix.png")
        } else captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-voice-${if (dark) "dark" else "light"}.png")
        compose.onNodeWithText("Unmute").performClick()
        compose.onNodeWithText("Microphone on").assertIsDisplayed()
        compose.onNodeWithText("End").performClick()
        compose.runOnIdle {
            org.junit.Assert.assertEquals(1, starts)
            org.junit.Assert.assertEquals(1, ends)
        }
    }

    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phoneOutput() = output("phone")

    @OptIn(ExperimentalRoborazziApi::class)
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun codeSettingsSnapshot() = codeSettingsSnapshot(1f)
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun codeSettingsSnapshotLargest() = codeSettingsSnapshot(2f)

    @OptIn(ExperimentalRoborazziApi::class)
    private fun codeSettingsSnapshot(scale: Float) {
        val fields = listOf("ui.codeTheme" to "warm", "ui.codeFont" to "monospace").map { (id, value) ->
            com.waifucave.moss.phone.model.SettingsEntry(id, "appearance", id, apps = listOf("moss-code"), kind = "text",
                value = com.waifucave.moss.phone.model.SettingValue.Text(value))
        }
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, scale) { MossTheme(dark) {
                    Surface(Modifier.fillMaxSize(), color = MossTheme.colors.background, contentColor = MossTheme.colors.text) {
                        Column {
                            com.waifucave.moss.phone.ui.WorkHeading(phoneText("Settings as JSON"))
                            com.waifucave.moss.phone.ui.CodeConfiguration(fields)
                        }
                    }
                } }
            }
        }
        val json = compose.onNodeWithTag("settings-json", useUnmergedTree = true).assertIsDisplayed().getUnclippedBoundsInRoot()
        val note = compose.onNodeWithText("Current MOSS Code values", substring = true, useUnmergedTree = true).getUnclippedBoundsInRoot()
        val actions = listOf("Open with", "Share", "Save a copy").map { label ->
            compose.onNodeWithText(label, useUnmergedTree = true).assertIsDisplayed().getUnclippedBoundsInRoot()
        }
        assertEquals(note.left, json.left)
        assertEquals(json.left, actions.first().left)
        if (scale > 1f) {
            actions.forEach { assertEquals(json.left, it.left) }
            check(actions.zipWithNext().all { (first, next) -> first.bottom <= next.top })
        } else check(actions.all { it.top == actions.first().top })
        captureScreenRoboImage("build/outputs/roborazzi/last-gaps-settings-${if (scale > 1f) "largest-" else ""}${if (dark) "dark" else "light"}.png")
    }

    @OptIn(ExperimentalRoborazziApi::class)
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun saveWithoutOpeningViewer() = saveWithoutOpeningViewer(1f)
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun saveWithoutOpeningViewerLargest() = saveWithoutOpeningViewer(2f)

    @OptIn(ExperimentalRoborazziApi::class)
    private fun saveWithoutOpeningViewer(scale: Float) {
        val client = com.waifucave.moss.phone.client.FakeEngineClient()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, scale) { MossTheme(dark) {
                    Surface(modifier = Modifier.fillMaxSize(), color = MossTheme.colors.background, contentColor = MossTheme.colors.text) {
                        Column {
                            com.waifucave.moss.phone.ui.WorkHeading(phoneText("Outputs"))
                            com.waifucave.moss.phone.ui.OutputRow(client, "c1", com.waifucave.moss.phone.model.SessionOutputs.Item("notes", "Notes.md", "document"))
                        }
                    }
                } }
            }
        }
        compose.onNodeWithTag("save-output").assertIsDisplayed().assertIsEnabled()
        val name = compose.onNodeWithText("Notes.md", useUnmergedTree = true).getUnclippedBoundsInRoot()
        val save = compose.onNodeWithText("Save a copy", useUnmergedTree = true).getUnclippedBoundsInRoot()
        assertEquals(name.left, save.left)
        captureScreenRoboImage("build/outputs/roborazzi/last-gaps-output-${if (scale > 1f) "largest-" else ""}${if (dark) "dark" else "light"}.png")
    }
    @Test @Config(qualifiers = "w960dp-h720dp-xhdpi")
    fun tabletOutput() = output("tablet")

    @OptIn(ExperimentalRoborazziApi::class)
    private fun output(device: String) {
        val file = java.io.File(compose.activity.cacheDir, "Notes.md")
        file.writeText("# Garden notes\n\n## Spring\n\n- Plant the herbs.\n- Check the soil before watering.\n\n**Next visit**\n\nSaturday morning")
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, 1f) { MossTheme(dark) { MadePage(file) {} } }
            }
        }
        val suffix = if (dark) "dark" else "light"
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("page-preview").fetchSemanticsNodes().isNotEmpty() }
        captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-preview-$suffix.png")
        compose.onNodeWithText("Source").performClick()
        compose.onNodeWithTag("page-source").assertIsDisplayed()
        compose.onNodeWithText("# Garden notes", substring = true).assertExists()
        captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-source-$suffix.png")
        compose.onNodeWithText("Preview").performClick()
        compose.onNodeWithTag("page-preview").assertIsDisplayed()
    }

    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun searchOpensTheMatchedFileAndLine() {
        val client = com.waifucave.moss.phone.client.FakeEngineClient()
        val state = FolderSearch().apply { query = "padding" }
        var picked: com.waifucave.moss.phone.model.FolderHit? = null
        compose.setContent {
            Themed(dark, 1f) { MossTheme(dark) {
                androidx.compose.foundation.layout.Column { FolderResults("c3", client.code, state) { picked = it } }
            } }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("file-result").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("file-result").performClick()
        compose.runOnIdle {
            org.junit.Assert.assertEquals("src/theme.kt", picked?.path)
            org.junit.Assert.assertEquals(1, picked?.line)
        }
    }

    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phoneProposal() = proposal("phone", true)
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phoneUsage() = usage("phone")
    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phoneUsageLargest() = usage("phone-largest", 2f)
    @Test @Config(qualifiers = "w960dp-h720dp-xhdpi")
    fun tabletUsage() = usage("tablet")

    /** The Usage page: the plans running now, the last known one, the one never read; then all time by bot, with what a bot did by itself. */
    @OptIn(ExperimentalRoborazziApi::class)
    private fun usage(device: String, letters: Float = 1f) {
        compose.runOnUiThread {
            compose.activity.actionBar?.hide()
            // A sheet is a window of its own: its letters are the activity's, not those handed down to the page under it.
            val resources = compose.activity.resources
            @Suppress("DEPRECATION")
            resources.updateConfiguration(android.content.res.Configuration(resources.configuration).apply { fontScale = letters }, resources.displayMetrics)
        }
        val launch = FakeLaunch.of(Screen.search, scenario = Scenario.work).still()
        val fake = launch.client()
        val previous = PhoneWords.choice
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, letters) { MossCodeApp(fake, launch.launch, dark) }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Session list actions").fetchSemanticsNodes().isNotEmpty() }
        fun choose(row: String, name: String) {
            compose.onNodeWithTag("advanced-" + phoneText(row).lowercase()).performScrollTo().performClick()
            compose.onNodeWithText(phoneText(name)).performClick()
            compose.waitForIdle()
        }
        fun draw(look: String) {
            compose.onNodeWithText(phoneText("Account")).performClick()
            compose.onNodeWithText(phoneText("Usage · {0}% used", 46)).performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("usage-plan").fetchSemanticsNodes().size == 4 }
            compose.waitForIdle()
            compose.onNodeWithText(phoneText("Usage")).assertIsDisplayed()
            captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-usage-$look.png")
            // An earlier day tapped; a screen reader finds each, the one without use too.
            compose.onNodeWithTag("usage-chart").performScrollTo()
            assertEquals(8, compose.onAllNodesWithTag("usage-day").fetchSemanticsNodes().size)
            compose.onNodeWithTag("usage-chart").performTouchInput { click(androidx.compose.ui.geometry.Offset(width * 0.56f, height * 0.5f)) }
            compose.onAllNodesWithTag("usage-day")[4].assertIsSelected()
            compose.onNodeWithTag("usage-line-first").performScrollTo()
            compose.waitForIdle()
            captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-usage-chart-$look.png")
            choose("Show", "Tokens")
            choose("Group by", "Bot")
            choose("Period", "All time")
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("usage-own").fetchSemanticsNodes().size == 1 }
            compose.onNodeWithText("Luna").performScrollTo()
            compose.waitForIdle()
            captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-usage-bots-$look.png")
            compose.onNodeWithText(phoneText("Done")).performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("usage-plan").fetchSemanticsNodes().isEmpty() }
        }
        draw(if (dark) "dark" else "light")
        if (dark) return
        try {
            compose.runOnIdle { PhoneWords.choose("ja") }
            compose.waitForIdle()
            draw("ja")
        } finally { compose.runOnIdle { PhoneWords.choose(previous) } }
    }

    @Test @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun phoneDelete() = deletion("phone")
    @Test @Config(qualifiers = "w960dp-h720dp-xhdpi")
    fun tabletDelete() = deletion("tablet")

    @OptIn(ExperimentalRoborazziApi::class)
    private fun deletion(device: String) {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        val launch = FakeLaunch.of(Screen.session, scenario = Scenario.work, openID = "c3").still()
        val fake = launch.client()
        val suffix = if (dark) "dark" else "light"
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, 1f) { MossCodeApp(fake, launch.launch, dark) }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Session actions").fetchSemanticsNodes().isNotEmpty() }
        fun ask() {
            compose.onNodeWithContentDescription("Session actions").performClick()
            compose.onNodeWithTag("delete-session-menu").performScrollTo().performClick()
            compose.onNodeWithText("Delete?").assertIsDisplayed()
            compose.onNodeWithTag("delete-session-confirm").assertIsEnabled()
        }
        ask()
        compose.onNodeWithTag("delete-session-name").assertTextEquals("Check the folder picker")
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-delete-$suffix.png")
        if (!dark) {
            val previous = PhoneWords.choice
            try {
                compose.runOnIdle { PhoneWords.choose("ja") }
                compose.waitForIdle()
                compose.onNodeWithText("削除しますか？").assertIsDisplayed()
                compose.onNodeWithTag("delete-session-name").assertTextEquals("Check the folder picker")
                compose.onNodeWithText("Studio · c3").assertIsDisplayed()
                compose.onNodeWithText("作業フォルダ内のファイルは残ります。").assertIsDisplayed()
                compose.onNodeWithText("この操作は取り消せません。").assertIsDisplayed()
                compose.onNodeWithTag("delete-session-confirm").assertTextEquals("削除").assertIsEnabled()
                compose.onNodeWithText("キャンセル").assertIsDisplayed()
                captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-delete-ja.png")
            } finally {
                compose.runOnIdle { PhoneWords.choose(previous) }
                compose.waitForIdle()
            }
        }
        compose.onNodeWithText("Cancel").performClick()
        compose.runOnIdle { org.junit.Assert.assertTrue(fake.deletedCodingSessions.isEmpty()) }
        ask()
        compose.onNodeWithTag("delete-session-confirm").performClick()
        compose.waitUntil(10_000) { fake.deletedCodingSessions.size == 1 }
        compose.runOnIdle { org.junit.Assert.assertEquals(listOf("c3"), fake.deletedCodingSessions) }
    }
    @Test @Config(qualifiers = "w960dp-h720dp-xhdpi")
    fun tabletProposal() = proposal("tablet", false)

    @OptIn(ExperimentalRoborazziApi::class)
    private fun proposal(device: String, conversation: Boolean) {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        val launch = FakeLaunch.of(Screen.session, scenario = Scenario.work, openID = "c3").still()
        val fake = launch.client()
        val proposal = WorkProposal("choice", "open", "Review the folder picker", "Check keyboard navigation and focus after opening a folder.",
            "home/Studio/Garden", true, null, conversation)
        fake.setConversation("c3", listOf(ChatMessage("c3#14", MessageRole.note, "", SampleData.now, proposal = proposal)))
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, if (conversation) 1.3f else 1f) { MossCodeApp(fake, launch.launch, dark) }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("proposal-knowledge").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("proposal-knowledge").assertTextEquals(if (conversation) "Knows this conversation" else "Knows only its task")
        compose.onNodeWithTag("proposal-start").assertIsEnabled().assertHasClickAction()
        compose.onNodeWithTag("proposal-dismiss").assertIsEnabled().assertHasClickAction()
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/code-tools-$device-proposal-${if (dark) "dark" else "light"}.png")
        compose.onNodeWithTag(if (conversation) "proposal-start" else "proposal-dismiss").performClick()
        val result = if (conversation) "Started a session that knows this conversation" else "Not started: ${proposal.title}"
        compose.waitUntil(10_000) { compose.onAllNodesWithText(result).fetchSemanticsNodes().isNotEmpty() }
        compose.runOnIdle { org.junit.Assert.assertEquals(listOf(Triple("c3", "choice", conversation)), fake.proposalAnswers) }
    }

    @OptIn(ExperimentalRoborazziApi::class)
    private fun picture(name: String, card: Boolean) {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        val launch = (if (card) FakeLaunch.of(Screen.cards, scenario = Scenario.proposal)
            else FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c1")).still()
        val fake = launch.client()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, if (card) 2f else 1f) { MossCodeApp(fake, launch.launch, dark) }
            }
        }
        compose.waitForIdle()
        if (card) {
            val deny = hasContentDescription("Deny") and hasClickAction() and isEnabled()
            compose.waitUntil(10_000) { compose.onAllNodes(deny).fetchSemanticsNodes().isNotEmpty() }
            compose.onNode(deny).assertIsDisplayed()
            compose.onNodeWithContentDescription("Approve").assertHasClickAction().assertIsDisplayed()
        } else {
            compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Read aloud").fetchSemanticsNodes().isNotEmpty() }
            compose.waitForIdle()
            captureScreenRoboImage("build/outputs/roborazzi/code-tools-$name-actions-${if (dark) "dark" else "light"}.png")
            compose.onNodeWithContentDescription("Session actions").performClick()
            compose.onNodeWithText("Session tools").performClick()
            compose.onNodeWithTag("tool-Context").performScrollTo().performClick()
            compose.onNodeWithText("Summarise now").assertHasClickAction()
        }
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/code-tools-$name-${if (dark) "dark" else "light"}.png")
    }
}
