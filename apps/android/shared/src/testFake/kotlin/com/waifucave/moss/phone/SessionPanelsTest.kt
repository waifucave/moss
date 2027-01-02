package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import androidx.test.platform.app.InstrumentationRegistry
import com.waifucave.moss.phone.ui.CodeAction
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.SessionActionPanel
import com.waifucave.moss.phone.client.*
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.SessionsListModel
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

// The sheet's rounded outline needs native hit testing. Touch mode leaves the handle's tooltip closed.
@org.junit.runner.RunWith(org.robolectric.RobolectricTestRunner::class)
@org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
@org.robolectric.annotation.Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class SessionChangeUiTest {
    @get:org.junit.Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @org.junit.Before fun touchMode() {
        InstrumentationRegistry.getInstrumentation().setInTouchMode(true)
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
    }

    @org.junit.After fun leaveTouchMode() = InstrumentationRegistry.getInstrumentation().setInTouchMode(false)

    private fun workspace(tools: CodeTools, page: CodePage) {
        val client = object : EngineClient by FakeEngineClient() { override val code = tools }
        val sessions = SessionsListModel(client)
        compose.setContent {
            MossTheme {
                com.waifucave.moss.phone.ui.BottomSheet(null, "test-workspace", {}) {
                    com.waifucave.moss.phone.ui.WorkspacePage(page, sessions, null, {}, null, close = {})
                }
            }
        }
    }

    @Test fun typingAfterSaveStaysInTheEditor() {
        val answer = kotlinx.coroutines.CompletableDeferred<Unit>()
        val sent = mutableListOf<String?>()
        val code = object : CodeTools by FakeCodeTools() {
            override suspend fun saveNote(project: String?, name: String?, text: String?) { sent.add(text); answer.await() }
        }
        workspace(code, CodePage.Memory)
        compose.onNodeWithTag("all-instructions").performClick()
        val field = compose.onNodeWithTag("note-editor")
        field.performTextReplacement("One")
        compose.onNodeWithText("Save").performClick()
        compose.waitForIdle()
        assertEquals(listOf("One"), sent)
        field.performTextReplacement("One two")
        answer.complete(Unit)
        compose.waitForIdle()
        field.assertTextContains("One two")
        compose.onNodeWithText("Save").assertIsEnabled().performClick()
        compose.waitForIdle()
        assertEquals(listOf("One", "One two"), sent)
    }

    @Test fun refusingToDeleteANoteLeavesItsWordsAndShowsWhy() {
        val code = object : CodeTools by FakeCodeTools() {
            override suspend fun notes() = listOf(ProjectNote("Garden", "Garden", null, listOf("plan")))
            override suspend fun note(project: String?, name: String?) = "Read first"
            override suspend fun saveNote(project: String?, name: String?, text: String?) { throw EnvironmentRefused("The folder is read only.") }
        }
        workspace(code, CodePage.Memory)
        compose.onNodeWithTag("memory-note").performScrollTo().performClick()
        compose.onNodeWithText("Delete note").performScrollTo().performClick()
        compose.onNodeWithText("Delete").performClick()
        compose.onNodeWithText("Delete").assertDoesNotExist()
        compose.onNodeWithText("The folder is read only.").assertExists()
        compose.onNodeWithTag("note-editor").assertTextContains("Read first")
    }

    @Test fun aRefusedProjectMessageKeepsItsWords() {
        val code = object : CodeTools by FakeCodeTools() {
            override suspend fun tellProject(id: String, text: String, message: String): Pair<Long, List<String>> =
                throw EnvironmentRefused("The project is finished.")
        }
        workspace(code, CodePage.Projects)
        compose.onNodeWithTag("project-select").performScrollTo().performClick()
        compose.onNodeWithTag("tell-all").performScrollTo().performTextReplacement("Review the draft")
        compose.onNodeWithTag("tell-all-send").performScrollTo().performClick()
        compose.onNodeWithText("The project is finished.").assertExists()
        compose.onNodeWithTag("tell-all").assertTextContains("Review the draft")
    }

    @Test fun refusingToDeleteARoutineReturnsToTheForm() {
        val row = CodingRoutine("one", "Studio", "Review", "0 9 * * *", "home/Studio/code", "moss-code", instructions = "Review the draft")
        val code = object : CodeTools by FakeCodeTools() {
            override suspend fun routines() = CodingRoutines(listOf(row), emptyList())
            override suspend fun routine(row: CodingRoutine) = CodingRuns(row, emptyList())
            override suspend fun deleteRoutine(row: CodingRoutine) { throw EnvironmentRefused("Stop the run first.") }
        }
        workspace(code, CodePage.Routines)
        compose.onNodeWithTag("routine-open").performScrollTo().performClick()
        compose.onNodeWithText("Delete routine").performScrollTo().performClick()
        compose.onNodeWithText("Delete").performClick()
        compose.onNodeWithText("Delete").assertDoesNotExist()
        compose.onNodeWithText("Stop the run first.").assertExists()
        compose.onNodeWithTag("routine-name").assertExists()
    }

    @Test fun anUpdateCheckAndAnUpdateShowTheirOwnRefusals() {
        val code = object : CodeTools by FakeCodeTools() {
            override suspend fun upgrades() = listOf(PluginUpgrade("notes", "2", "New version"), PluginUpgrade("music", "", "Source unavailable", failed = true))
            override suspend fun updatePlugin(id: String): PluginResult = throw EnvironmentRefused("That version is incomplete.")
        }
        compose.setContent { MossTheme { com.waifucave.moss.phone.ui.PluginCatalogue(code, {}, {}) } }
        compose.onNodeWithTag("advanced-browse").performClick()
        compose.onNodeWithText("Updates").performClick()
        compose.onNodeWithText("music · Source unavailable").assertExists()
        compose.onNodeWithTag("plugin-update").performClick()
        compose.onNodeWithText("That version is incomplete.").assertExists()
    }

    @Test fun acknowledgedSwitchesKeepTheirValuesWhenTheListCantBeReadAgain() {
        val sent = mutableListOf<SessionOption>()
        val client = object : EngineClient by FakeEngineClient() {
            override suspend fun sessionOptions(id: String): SessionOptions {
                if (sent.isNotEmpty()) error("offline")
                return SessionOptions(false, listOf(SessionConnector("notes", "Notes", true)))
            }
            override suspend fun setSessionOption(id: String, change: SessionOption) { sent.add(change) }
        }
        val sessions = SessionsListModel(client)
        val row = SampleData.sessions.first { it.id == "c2" }
        compose.setContent { MossTheme { SessionActionPanel(row, sessions, CodeAction.Options, archived = {}, close = {}) } }
        compose.onNodeWithTag("session-awake").assertIsOff().performClick().assertIsOn()
        compose.onNodeWithTag("connector-notes").assertIsOn().performClick().assertIsOff()
        assertEquals(listOf(SessionOption.Awake(true), SessionOption.Connector("notes", false)), sent)
    }

    @Test fun addingAFolderKeepsTheNextPathAndTheConfirmedList() {
        val engine = FakeEngineClient(FakeEngineClient.Scenario.chatVersions)
        val answer = kotlinx.coroutines.CompletableDeferred<Unit>()
        var changed = false
        val client = object : EngineClient by engine {
            override suspend fun messageBox(session: String): MessageBox {
                if (changed) error("offline")
                return engine.messageBox(session)
            }
            override suspend fun act(session: String, act: BoxAct): String? {
                answer.await()
                changed = true
                return engine.act(session, act)
            }
        }
        val row = kotlinx.coroutines.runBlocking { engine.sessions().first { it.id == "chat1" } }
        val model = com.waifucave.moss.phone.vm.FoldersModel(row, client)
        compose.setContent { MossTheme { com.waifucave.moss.phone.ui.FoldersSheet({ model }) {} } }
        val path = compose.onNodeWithTag("folder-path")
        path.performScrollTo().performTextReplacement("Draft")
        compose.onNodeWithText("Add").performClick()
        compose.waitForIdle()
        path.performTextReplacement("Draft two")
        answer.complete(Unit)
        compose.waitForIdle()
        path.assertTextContains("Draft two")
        compose.onNodeWithText("Remove").performScrollTo().performClick()
        compose.waitForIdle()
        assertEquals(listOf(BoxAct.Folder("home/Studio/Draft", true), BoxAct.Folder("home/Studio/Draft", false)), engine.acts)
        assertEquals(emptyList<String>(), model.given)
    }

    @Test fun dismissAllWhileOfflineKeepsTheListAndSaysWhy() {
        val engine = FakeEngineClient(FakeEngineClient.Scenario.notices)
        var down = false
        val client = object : EngineClient by engine {
            override suspend fun notices(): List<EngineNotice> = if (down) error("offline") else engine.notices()
            override suspend fun noticesDismiss(id: String?) {
                down = true
                throw EnvironmentRefused("That notice is still needed.")
            }
        }
        val model = com.waifucave.moss.phone.vm.NoticesModel(client)
        kotlinx.coroutines.runBlocking { model.load() }
        val shown = model.notices.map { it.id }
        compose.setContent { MossTheme { com.waifucave.moss.phone.ui.NoticesScreen(model) {} } }
        compose.onNodeWithText("Dismiss all").performClick()
        compose.onNodeWithText("That notice is still needed.").assertExists()
        assertEquals(shown, model.notices.map { it.id })
    }

    @Test fun aRefusedFileNameStaysForCorrection() {
        val engine = FakeEngineClient()
        val client = object : EngineClient by engine {
            override val code = object : CodeTools by FakeCodeTools() {
                override suspend fun createFile(name: String, kind: NewLibraryFile): CreatedFile = throw EnvironmentRefused("That name is unavailable.")
            }
        }
        val model = com.waifucave.moss.phone.vm.LibraryModel(client)
        compose.setContent { MossTheme { com.waifucave.moss.phone.ui.NewLibraryItem(client, model) {} } }
        compose.onNodeWithTag("new-file-name").performTextReplacement("Notes")
        compose.onNodeWithText("Create").performScrollTo().performClick()
        compose.onNodeWithText("That name is unavailable.").assertExists()
        compose.onNodeWithTag("new-file-name").assertTextContains("Notes")
    }
}

@org.junit.runner.RunWith(org.robolectric.RobolectricTestRunner::class)
@org.robolectric.annotation.Config(sdk = [35])
class SessionRenameUiTest {
    @get:org.junit.Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun aRefusedRenameShowsTheEnvironmentsWords() {
        val engine = FakeEngineClient()
        val client = object : EngineClient by engine {
            override suspend fun organizeSession(id: String, edit: SessionEdit) { throw EnvironmentRefused("That session is busy.") }
        }
        val sessions = SessionsListModel(client)
        val row = SampleData.sessions.first { it.id == "c2" }
        compose.setContent { MossTheme { SessionActionPanel(row, sessions, CodeAction.Rename, archived = {}, close = {}) } }
        compose.onNodeWithTag("session-rename").performTextReplacement("Notes")
        compose.onNodeWithText("Save").performClick()
        compose.onNodeWithText("That session is busy.").assertExists()
    }
}

class SessionPanelsTest {
    @Test fun organizeAndRestoreAreReflectedByTheEnvironment() = runTest {
        val c = FakeEngineClient()
        val model = SessionsListModel(c)
        model.load()
        model.organize("c2", SessionEdit.Title("Notes"))
        model.organize("c2", SessionEdit.Pinned(true))
        model.organize("c2", SessionEdit.Archived(true))
        assertTrue(model.groups.none { g -> g.sessions.any { it.id == "c2" } })
        model.organize("c2", SessionEdit.Archived(false))
        model.load()
        val row = model.groups.flatMap { it.sessions }.single { it.id == "c2" }
        assertEquals("Notes", row.title)
        assertTrue(row.pinned)
        model.organize("c2", SessionEdit.Pinned(false))
        assertFalse(c.sessions().single { it.id == "c2" }.pinned)
        assertTrue(runCatching { SessionEdit.Title("x".repeat(201)) }.isFailure)
    }

    @Test fun aSessionKeepsItsEnvironmentAwakeAndTurnsAConnectorOff() = runTest {
        val model = SessionsListModel(FakeEngineClient())
        model.setOption("c2", SessionOption.Awake(true))
        model.setOption("c2", SessionOption.Connector("issues", false))
        val now = model.options("c2")
        assertTrue(now.awake)
        assertEquals(listOf("calendar" to true, "issues" to false, "walks" to true), now.connectors.map { it.id to it.on })
        val page = now.connectors.single { it.id == "walks" }.pages.single()
        assertEquals("Weekly distance", page.name)
        assertEquals("walks", model.client.openPage("c2", page.id).from)
        assertFalse(model.options("c1").awake)
    }

    @Test fun readsOnlyCompleteUnchangedFilesAndRejectsBadNames() = runTest {
        val c = FakeEngineClient()
        var stamp = 1L
        var next = 2L
        var total = 4L
        val paged = object : EngineClient by c {
            override suspend fun sessionFiles(id: String, path: String, offset: Long) =
                if (offset == 0L) SessionFilePage(data = "ab".toByteArray(), next = next, size = total, modified = 1L)
                else SessionFilePage(data = "cd".toByteArray(), size = total, modified = stamp)
        }
        assertEquals("abcd", paged.readSessionFile("s", "file").decodeToString())
        stamp = 2
        assertTrue(runCatching { paged.readSessionFile("s", "file") }.isFailure)
        stamp = 1; next = 0
        assertTrue(runCatching { paged.readSessionFile("s", "file") }.isFailure)
        total = 33554433
        assertTrue(runCatching { paged.readSessionFile("s", "file") }.exceptionOrNull() is PreviewTooLarge)
        for (name in listOf("", ".", "..", "a/b", "/absolute", "a\u0000b")) assertTrue(runCatching { childPath("src", name) }.isFailure)
        assertEquals("src/notes", childPath("src", "notes"))
    }
}
