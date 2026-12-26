package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.NewSessionModel
import kotlinx.coroutines.runBlocking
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
