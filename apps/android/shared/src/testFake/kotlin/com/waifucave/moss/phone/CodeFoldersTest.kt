package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.NewSessionModel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import org.junit.Assert.*
import org.junit.Test

class CodeFoldersTest {
    @Test fun aBaseBelongsOnlyToTheFolderAndEnvironmentChosen() = runBlocking {
        val client = FakeEngineClient()
        val model = NewSessionModel(client, "Studio")
        model.load()
        model.chooseFolder("home/Studio/Garden", Worktree("next"))
        assertNotNull(model.start())
        assertEquals(Worktree("next"), client.started.last().worktree)
        model.typeFolder("another")
        assertNull(model.worktree)
        model.chooseFolder("home/Studio/Garden", Worktree())
        model.move("Laptop")
        assertNull(model.worktree)
    }

    @Test fun unchangedLinesUseNewNumbersAndNeverTheDeletedSide() {
        val lines = listOf(PatchLine("header", "@@"), PatchLine("del", "before", 5), PatchLine("add", "after", new = 4),
            PatchLine("header", "@@"), PatchLine("context", "same", 11, 10))
        assertEquals(mapOf(0 to 1L..3L, 3 to 5L..9L), com.waifucave.moss.phone.ui.patchGaps(lines))
    }

    @Test fun startingBesideASessionWithoutAFolderClearsTheWorktree() = runBlocking {
        val client = FakeEngineClient()
        val model = NewSessionModel(client, "Studio")
        model.load()
        model.chooseFolder("home/Studio/Garden", Worktree())
        model.beside(client.sessions().first().copy(root = null, computer = "Studio", chat = false))
        assertNull(model.worktree)
    }

    @Test fun privateChatsStayOnTheLinkedEnvironmentAndCloseThere() = runBlocking {
        val client = FakeEngineClient()
        val model = NewSessionModel(client, "Studio")
        model.load()
        model.privateStart()
        assertTrue(model.privateChat)
        model.move("Laptop")
        assertNull(model.environment)
        val id = requireNotNull(model.start())
        assertTrue(id in client.code.controls.value.privateChats)
        client.code.closePrivate(id)
        assertFalse(client.sessions().any { it.id == id })
        assertTrue(client.code.controls.value.privateChats.isEmpty())
    }

    @Test fun newSectionNamesKeepTheirPlaces() {
        val order = com.waifucave.moss.phone.ui.OverviewOrder
        val merged = order.merged("agents,extra,environment", order.names)
        assertEquals("extra", merged.split(',')[1])
        assertEquals(order.names, order.sections(merged))
    }

    @Test fun goingBackThenOpeningAnotherSessionReplacesForwardHistory() = runBlocking {
        val sessions = com.waifucave.moss.phone.vm.SessionsListModel(FakeEngineClient())
        sessions.load()
        val rows = sessions.rows.filter { it.archived != true }
        val visits = rows.take(3).map { CodeVisit("Home", it.id) }
        visits.forEach(sessions::visited)
        assertEquals(visits[1], sessions.travel(-1))
        assertEquals(visits[2], sessions.neighbour(1))
        sessions.visited(visits[0])
        assertNull(sessions.neighbour(1))
    }

    @Test fun systemBackAndForwardRememberPagesAsWellAsSessions() = runBlocking {
        val sessions = com.waifucave.moss.phone.vm.SessionsListModel(FakeEngineClient())
        sessions.load()
        val canvas = CodeVisit("Canvas")
        val chat = CodeVisit("Canvas", sessions.rows.first { it.archived != true }.id)
        val settings = chat.copy(panel = "settings")
        listOf(canvas, chat, settings, chat, canvas).forEach(sessions::visited)
        assertEquals(chat, sessions.travel(1))
        assertEquals(settings, sessions.travel(1))
        assertEquals(chat, sessions.travel(-1))
        sessions.visited(CodeVisit("Environments"))
        assertNull(sessions.neighbour(1))
    }

    @Test fun leavingTheScreenStopsOutputAndKeepsTheShell() = runBlocking {
        val client = FakeEngineClient()
        val row = client.sessions().first { it.id == "c1" }
        val model = com.waifucave.moss.phone.vm.ConversationModel(com.waifucave.moss.phone.vm.ConversationModel.Source.OfSession(row), client)
        val shell = client.code.openTerminal(row.id, row.computer, 60, 16)
        repeat(2) {
            val joined = kotlinx.coroutines.CompletableDeferred<Unit>()
            val watching = launch { model.watchTerminal(shell) { joined.complete(Unit) } }
            joined.await()
            assertTrue(row.id to shell in client.code.watching)
            watching.cancelAndJoin()
            assertTrue(client.code.watching.isEmpty())
            assertTrue(shell in client.code.terminalText.value)
        }
    }

    @Test fun runKeepsTheExactPositionInTheAnswer() {
        val message = ChatMessage("c1#14", MessageRole.agent, "Build\n~~~sh\nmake test\n~~~", 1)
        assertEquals(listOf(TerminalLine(14, 6, "make test")), com.waifucave.moss.phone.ui.runnableLines(message))
        assertTrue(com.waifucave.moss.phone.ui.runnableLines(message.copy(role = MessageRole.user)).isEmpty())
    }

    @Test fun proposalReceiptKeepsOnlyItsOwnConversationChoice() {
        val first = WorkProposal("first", "open", "Review", "Check the change", null, false, null, conversation = true)
        val second = WorkProposal("second", "open", "Tests", "Run checks", null, false, null)
        fun row(seq: Int, p: WorkProposal) = ChatMessage("c3#$seq", MessageRole.note, "", seq.toLong(), proposal = p)
        val receipt = second.copy(state = "started", session = "c1", task = null)
        val shown = visibleActions(listOf(row(1, first), row(2, second), row(3, receipt), row(4, receipt.copy(id = "first"))), emptySet())
        assertEquals(listOf("c3#1", "c3#2"), shown.map { it.id })
        assertEquals(listOf("Knows this conversation", "Knows only its task"), shown.map { it.proposal?.knowledge })
        assertTrue(shown.all { it.proposal?.state == "started" })
        assertFalse(receipt.after(first).conversation)
    }

    @Test fun contentMatchesUseOneBasedLinesEvenBeyondAnEightKilobyteChunk() {
        val text = "a".repeat(9000) + "\r\nnext\nlast"
        val (chunks, target) = com.waifucave.moss.phone.ui.textChunks(text, 2)
        assertEquals("next", chunks[requireNotNull(target)])
        assertNull(com.waifucave.moss.phone.ui.textChunks(text, 4).second)
        assertTrue(com.waifucave.moss.phone.ui.renderablePage("Output.HTML"))
        assertTrue(com.waifucave.moss.phone.ui.renderablePage("report.md"))
        assertFalse(com.waifucave.moss.phone.ui.renderablePage("bill.pdf"))
    }

    @Test fun wholeFolderSearchKeepsMatchesAndTheEngineCursor() = kotlinx.coroutines.test.runTest {
        val sent = mutableListOf<String?>()
        val code = object : CodeTools by FakeEngineClient().code {
            override suspend fun findFiles(id: String, query: String, mode: FileSearchMode, cursor: String?): FileSearchPage {
                sent += cursor
                return if (cursor == null) FileSearchPage(listOf(FolderHit("src/one.md", false)), next = "second")
                    else FileSearchPage(listOf(FolderHit("src/two.md", false, 5, "a match")), cut = true)
            }
        }
        val search = com.waifucave.moss.phone.ui.FolderSearch()
        search.query = "match"
        search.read(code, "c1")
        search.read(code, "c1", more = true)
        assertEquals(listOf(null, "second"), sent)
        assertEquals(2, search.hits.size)
        assertTrue(search.cut)
        assertNull(search.next)
        search.mode = FileSearchMode.Name
        search.read(code, "c1")
        assertEquals(1, search.hits.size)
        assertFalse(search.cut)
    }

    @Test fun theNewFileIsInTheLibraryAndCanBeReadByItsReturnedId() = runBlocking {
        val client = FakeEngineClient()
        assertEquals(listOf("docx", "xlsx", "pptx", "whiteboard", "datapage", "svg"), NewLibraryFile.entries.map { it.extension })
        for (kind in NewLibraryFile.entries) {
            val file = client.code.createFile("New", kind)
            assertEquals("New." + kind.extension, file.name)
            assertEquals(file.id, client.library(LibraryAsk(), null).items.first().id)
            assertTrue(client.filePiece(FileAt.Library(file.id), 0).bytes.isNotEmpty())
        }
    }

    @Test fun theFolderAndLibraryFilterAndSortBeforeTheFirstPage() = runBlocking {
        val client = FakeEngineClient()
        client.libraryItems = (1..65).map {
            LibraryItem("f$it", "Note $it", "document", 66L - it, on = "Studio", session = "s1")
        } + LibraryItem("other", "Other", "document", 0L, on = "Laptop", session = "s2")
        val ask = LibraryAsk(kinds = listOf("document", "page"), by = LibraryAsk.By.sessions,
            sort = LibraryAsk.Sort.oldest, computer = "Studio", session = "s1")
        val first = client.library(ask, null)
        assertEquals("f65", first.items.first().id)
        assertEquals(60, first.items.size)
        assertEquals(first, client.library(LibraryAsk(session = "s1", sort = LibraryAsk.Sort.oldest, computer = "Studio"), null))
        assertEquals("f1", client.library(ask, first.next).items.last().id)
        assertEquals("other", client.library(LibraryAsk(session = "s2", computer = "Laptop"), null).items.single().id)
    }

    @Test fun onlySuccessfulAdjacentCallsFold() {
        fun step(id: String, failed: Boolean?) = ChatMessage(id, MessageRole.note, "", 1, action = ToolAction(id, null, "Read", failed))
        val messages = listOf(step("a", false), step("b", false), step("c", true), step("d", false), step("e", null))
        assertEquals(listOf("a"), stepRuns(messages, "standard").keys.toList())
        assertEquals(listOf("a", "d"), stepRuns(messages, "short").keys.toList())
        assertTrue(stepRuns(messages, "all").isEmpty())
    }

    @Test fun theCloneCanBeStoppedOnItsEnvironment() = runBlocking {
        val tools = FakeEngineClient().code
        val id = tools.cloneRepo("Laptop", "sample/notes")
        assertTrue(tools.cloneStatus("Laptop", id) is CloneStatus.Running)
        tools.stopClone("Laptop", id)
        assertEquals(CloneStatus.Stopped, tools.cloneStatus("Laptop", id))
    }
}
