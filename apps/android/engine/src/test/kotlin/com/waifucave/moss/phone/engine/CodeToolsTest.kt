package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class CodeToolsTest {
    @Test fun chooseAnEnvironmentAndStartOnABranchThere() = runBlocking {
        val calls = EngineCalls({ method, p ->
            assertEquals("Studio", p["computer"].str())
            when (method) {
                "agent.folders" -> Decode.parse("""{"root":"home/Studio/notes","name":"notes","parent":"home/Studio","git":{"repository":"notes","branches":[{"name":"topic","remote":true}]},"folders":[]}""")
                "agent.start" -> {
                    assertEquals("topic", p["worktree"]["base"].str())
                    assertNull(p["prompt"])
                    Decode.parse("""{"session":"c1"}""")
                }
                else -> error(method)
            }
        }) { "shown $it" }
        val list = calls.folders("Studio", "home/Studio/notes")
        assertEquals("shown topic", list.branches.single().title)
        assertEquals("c1", calls.startWorktree(StartRequest("agent", "Studio", list.here.root, worktree = Worktree(list.branches.single().id))))
    }
}
