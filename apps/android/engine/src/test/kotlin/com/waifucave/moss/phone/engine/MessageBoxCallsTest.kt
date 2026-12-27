package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.BoxAct
import com.waifucave.moss.phone.model.BranchPlace
import com.waifucave.moss.phone.model.MessageBox
import com.waifucave.moss.phone.model.OwnWorkListing
import com.waifucave.moss.phone.model.OwnWorkLook
import com.waifucave.moss.phone.model.PhoneControls
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** What a coding session's message box asks the engine, and reads of its answers. */
class MessageBoxCallsTest {
    @Test fun onlyTheOpenedTaskReadsOutput() = runBlocking {
        val asked = mutableListOf<String>()
        val calls = EngineCalls({ method, params ->
            asked += "$method $params"
            Decode.parse(when (method) {
                "session.tasks" -> """{"tasks":[{"id":"job","kind":"command","title":"Build","startedAt":1,"state":"running","failed":0,"canStop":true,"step":"one","output":true}],"running":1,"finished":0}"""
                "session.taskOutput" -> """{"command":"make test","text":"ok","cut":true}"""
                "session.labels" -> """{"labels":[{"of":"call:one","label":"Build"}],"making":[]}"""
                "session.stopTask" -> """{"stopped":1}"""
                else -> """{"ok":true}"""
            })
        }) { "shown $it" }
        val list = calls.work("s")
        assertEquals("shown Build", list.live("one")?.title)
        assertEquals(1, asked.size)
        val output = calls.taskPrint("s", "job")
        assertEquals("shown make test", output.command)
        assertEquals("shown ok", output.text)
        assertEquals(true, output.cut)
        assertEquals("shown Build", calls.labels("s", listOf("call:one"), false).labels["call:one"])
        calls.labels("s", listOf("call:one"), true)
        calls.stopTask("s", "job")
        calls.stopTask("s", null)
        calls.clearTasks("s")
        assertEquals(listOf("""session.tasks {"id":"s"}""", """session.taskOutput {"id":"s","task":"job"}""",
            """session.labels {"id":"s","of":["call:one"]}""", """session.labels {"id":"s","make":true,"of":["call:one"]}""",
            """session.stopTask {"id":"s","task":"job"}""", """session.stopTask {"id":"s"}""", """session.clearTasks {"id":"s"}"""), asked)
    }

    @Test fun itIsReadAndPressed() = runBlocking {
        val asked = mutableListOf<String>()
        val answers = mutableMapOf(
            "session.offers" to """{"joins":true,"compacts":true,"sideChats":true,"folders":[],"commands":[{"name":"review","description":"Look it over","kind":"command"},{"name":"tidy","description":"","hint":"which","kind":"skill"}],"waiting":[{"seq":7,"text":"then this [File #1]","images":0,"files":1}]}""",
            "session.context" to """{"used":0.93,"tokens":93,"window":100}""",
            "session.takeBack" to """{"text":"then this [File #1]"}""", "session.sideChat" to """{"id":"c9"}""", "session.branch" to """{"id":"c10"}""",
        )
        val calls = EngineCalls({ method, params -> asked += "$method $params"; Decode.parse(answers[method] ?: """{"ok":true}""") }) { it }
        val box = calls.messageBox("c1")
        assertEquals(MessageBox(true, true, true, listOf(MessageBox.Command("review", "Look it over"), MessageBox.Command("tidy", "", "which", skill = true)),
            listOf(MessageBox.Waiting(7, "then this [File #1]", files = 1)), 0.93, folders = emptyList()), box)
        assertEquals("then this", box.waiting[0].words)
        assertEquals("then this [File #1]", calls.act("c1", BoxAct.TakeBack(7)))
        assertNull(calls.act("c1", BoxAct.SendNow(8)))
        assertNull(calls.act("c1", BoxAct.Compact))
        assertEquals("c9", calls.act("c1", BoxAct.SideChat))
        assertEquals(listOf("""session.offers {"id":"c1"}""", """session.context {"id":"c1"}""", """session.takeBack {"id":"c1","seq":7}""",
            """session.sendWaiting {"id":"c1","seq":8}""", """session.compact {"id":"c1"}""", """session.sideChat {"id":"c1"}"""), asked)
        asked.clear()
        calls.controls.value = PhoneControls(setOf("worktree"))
        answers["session.resend"] = """{"seq":42}"""
        assertEquals(42L, calls.resend("c1"))
        assertEquals(listOf("""session.resend {"session":"c1"}"""), asked)
        asked.clear()
        assertEquals("c10", calls.act("c1", BoxAct.Branch(4, BranchPlace.worktree)))
        assertEquals("c10", calls.act("c1", BoxAct.Branch(null, BranchPlace.folder)))
        assertEquals(listOf("""session.branch {"id":"c1","place":"worktree","seq":4}""", """session.branch {"id":"c1","place":"folder"}"""), asked)
        answers["session.offers"] = """{"joins":false,"compacts":false,"commands":[],"waiting":[]}"""
        assertEquals(MessageBox(), calls.messageBox("c1"))
    }

    @Test fun whatABotDidByItselfIsAskedByItsConversationAndReadAsItCame() = runBlocking {
        var asked = ""
        val calls = EngineCalls({ method, params -> asked = "$method $params"; Decode.parse("""{"looks":[{"at":5,"endedAt":9,"outcome":"did","found":"x","said":"y"},{"at":3,"outcome":"nothing"},{"outcome":"did"}],"next":12}""") }) { it }
        assertEquals(OwnWorkListing(listOf(OwnWorkLook(5, "did", "x", "y"), OwnWorkLook(3, "nothing")), 12), calls.looks("b_nova"))
        assertEquals("""bot.looks {"id":"b_nova"}""", asked)
    }

    @Test fun aBotsMemoryIsReadFileByFile() = runBlocking {
        val asked = mutableListOf<String>()
        val answers = mapOf("memory.list" to """{"entries":[{"path":"MEMORY.md","size":4,"modifiedAt":7},{"path":"trips/the-coast.md","size":9,"modifiedAt":8}]}""", "memory.read" to """{"text":"Window seats."}""")
        val calls = EngineCalls({ method, params -> asked += "$method $params"; Decode.parse(answers.getValue(method)) }) { it }
        assertEquals(listOf("Memory" to 7L, "The coast" to 8L), calls.memory("luna").map { it.name to it.at })
        assertEquals("Window seats.", calls.memoryText("luna", "trips/the-coast.md"))
        assertEquals(listOf("""memory.list {"bot":"luna"}""", """memory.read {"bot":"luna","path":"trips/the-coast.md"}"""), asked)
    }
}
