package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.OverviewOrder
import com.waifucave.moss.phone.ui.WorkBoard
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class SessionWorkTest {
    @Test fun aSplitTaskOpensOnlyItsOwnAgents() = runTest {
        val client = FakeEngineClient(FakeEngineClient.Scenario.work).apply { showAgentGroup() }
        val list = client.work("c3")
        val group = requireNotNull(list.activeGroup)
        assertEquals(listOf(group), list.top)
        assertEquals(listOf("running", "done", "failed"), list.agentsOf(group.id).map { it.state })
        val other = group.copy(id = "another")
        assertNull(list.copy(tasks = list.tasks + other).activeGroup)
        assertNull(list.copy(tasks = listOf(group.copy(state = "done"))).activeGroup)
        val board = WorkBoard("c3", client, this)
        board.readPins()
        assertEquals(20L, board.pins?.single()?.seq)
        client.pin("c3", 20, false)
        board.readPins()
        assertEquals(emptyList<AnswerPin>(), board.pins)
    }
    @Test fun aRefusalsWordsAreShownForThatRefusalAlone() = runTest {
        val board = WorkBoard("c3", FakeEngineClient(FakeEngineClient.Scenario.work), this)
        board.change { throw EnvironmentRefused("This session is working.") }
        testScheduler.advanceUntilIdle()
        assertTrue(board.failed); assertEquals("This session is working.", board.refusal)
        board.failed = false
        board.change { error("no answer") }
        testScheduler.advanceUntilIdle()
        assertTrue(board.failed); assertNull(board.refusal)
    }

    @Test fun onlyAConfirmedListedCodingSessionGoes() = runTest {
        val client = FakeEngineClient(FakeEngineClient.Scenario.work)
        val model = com.waifucave.moss.phone.vm.SessionsListModel(client)
        model.load()
        val target = model.rows.first { it.id == "c3" }
        assertTrue(model.offersDeletion(target))
        assertFalse(model.offersDeletion(target.copy(kind = "agent")))
        assertFalse(model.offersDeletion(target.copy(bot = "sample")))
        assertFalse(model.offersDeletion(target.copy(sideOf = "other")))
        assertFalse(model.offersDeletion(target.copy(parent = "other", placed = false)))
        assertTrue(runCatching { model.delete(target, confirmed = false) }.isFailure)
        assertTrue(client.deletedCodingSessions.isEmpty())
        val remaining = model.rows.map { it.id } - target.id
        model.delete(target, confirmed = true)
        model.apply(EngineEvent.SessionChanged(target))
        assertEquals(remaining, model.rows.map { it.id })
        model.load()
        assertEquals(remaining, model.rows.map { it.id })
        assertEquals(listOf("c3"), client.deletedCodingSessions)
    }

    @Test fun outputIsOnlyReadForTheOpenedTask() = runTest {
        val old = WorkBoard("c3", FakeEngineClient(), this)
        old.refresh()
        assertNull(old.list)
        val client = FakeEngineClient(FakeEngineClient.Scenario.work)
        val board = WorkBoard("c3", client, this)
        board.refresh()
        val list = requireNotNull(board.list)
        assertEquals(0, client.outputReads)
        assertNull(list.live("unrelated"))
        assertEquals("tests", list.live("watch")?.id)
        assertEquals("task:tests", list.live("watch")?.labelKey)
        val output = client.taskPrint("c3", "tests")
        assertTrue(output.command!!.endsWith("--reporter verbose"))
        assertTrue(output.text.contains("12 passed"))
        assertEquals(1, client.stopTask("c3", "tests"))
        board.refresh()
        assertNull(board.list?.live("watch"))
        client.clearTasks("c3")
        board.refresh()
        assertEquals(listOf("review"), board.list?.tasks?.map { it.id })
        assertEquals(1, client.outputReads)
    }
    @Test fun resultsAreMatchedByCallAndOnlyConfirmationSaysStarted() {
        val start = ToolAction("a", null, "Sessions", null, starts = true)
        val result = ToolAction("a", null, null, false)
        fun shown(vararg actions: ToolAction) = visibleActions(actions.mapIndexed { i, action ->
            ChatMessage("s#$i", MessageRole.note, "", 1, action = action)
        }, emptySet()).single().action!!.words
        assertEquals("Starting a session", shown(start, result.copy(callId = "b")))
        assertEquals("Couldn't start a session", shown(start, result.copy(failed = true)))
        assertEquals("Tried to start a session", shown(start, result))
        assertEquals("Started a session", shown(start, result.copy(started = "s2")))
        assertEquals("Couldn't send the task to the new session", shown(start, result.copy(failed = true, unsent = true)))
        assertEquals("Tried to start a session (1 stopped)", shown(start, result.copy(stopped = true)))
    }
    @Test fun repositoriesIncludeOtherPullRequestProjectsOnlyOnce() {
        val info = TurnInfo(repository = "garden/main")
        val pr = PullRequest(1, "Fix", "", "open", false, repo = "garden/tools")
        val changes = ChangeOverview("garden/main", "main", "next", 2, 1, 0, false, listOf(pr, pr.copy(number = 2)))
        assertEquals(listOf("garden/main", "garden/tools"), repositoriesForSession(info, changes))
        assertEquals(listOf("garden/main"), repositoriesForSession(info, null))
    }

    @Test fun overviewKeepsTheChosenPositions() {
        assertEquals(OverviewOrder.names, OverviewOrder.sections(""))
        assertEquals(listOf("tasks", "environment", "agents", "connectors", "outputs", "changes", "pins"),
            OverviewOrder.sections("tasks,environment,unknown,tasks"))
    }
}
