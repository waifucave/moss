package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.CommandApproval
import com.waifucave.moss.phone.model.CommandApproval.Outcome
import com.waifucave.moss.phone.model.MessageRole
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** A bot's command that waited for the person, read in the person's own words (the structured `approval` of a `note`). */
class CommandApprovalTest {
    private fun said(o: Outcome, exit: Int? = null, by: String? = null, who: String? = "Alpha") =
        CommandApproval(o, exitCode = exit, stoppedBy = by).sentence(who)

    @Test fun everyOutcomeHasItsSentence() {
        assertEquals("You allowed this command; it is running.", said(Outcome.Running))
        assertEquals("You allowed this command; Alpha will run it.", said(Outcome.Allowed))
        assertEquals("You declined this command.", said(Outcome.Declined))
        assertEquals("The command you allowed finished.", said(Outcome.Finished, exit = 0))
        assertEquals("The command you allowed was stopped when the bots were paused.", said(Outcome.Stopped, by = "pause"))
        assertEquals("Alpha stopped the command you allowed.", said(Outcome.Stopped, by = "bot"))
        assertEquals("The command you allowed ran past its time limit and was ended.", said(Outcome.TimedOut))
        assertEquals("The command you allowed was cut off before it finished.", said(Outcome.CutOff))
        assertEquals("The command you allowed didn't run.", said(Outcome.NotRun))
        assertEquals("The approval lapsed; the command didn't run.", said(Outcome.Lapsed))
    }

    @Test fun finishedSaysItsExit() {
        assertEquals("The command you allowed finished with exit 2.", said(Outcome.Finished, exit = 2))
        assertEquals("The command you allowed finished with exit -1.", said(Outcome.Finished, exit = -1))
        assertEquals("The command you allowed finished with exit unknown.", said(Outcome.Finished))
    }

    @Test fun bothStopKindsAndTheBotWhenItsNameIsUnknown() {
        assertEquals("The command you allowed was stopped when the bots were paused.", said(Outcome.Stopped, by = "pause", who = null))
        assertEquals("The bot stopped the command you allowed.", said(Outcome.Stopped, by = "bot", who = null))
        assertEquals("The bot stopped the command you allowed.", said(Outcome.Stopped, by = null, who = null))
        assertEquals("Luna stopped the command you allowed.", said(Outcome.Stopped, by = "other", who = "luna"))
        assertEquals("You allowed this command; the bot will run it.", said(Outcome.Allowed, who = null))
        assertEquals("You allowed this command; the bot will run it.", said(Outcome.Allowed, who = ""))
        assertEquals("You allowed this command; the bot will run it.", said(Outcome.Allowed, who = "  "))
    }

    @Test fun anOutcomeThePhoneDoesNotKnowHasNoSentence() {
        assertNull(said(Outcome.Other("exploded")))
    }

    @Test fun theCommandIsItsFirstLineShortenedAt120() {
        assertEquals("ls -la", CommandApproval(Outcome.Allowed, command = "ls -la\nrm -rf x").commandLine)
        assertEquals("echo hi there", CommandApproval(Outcome.Allowed, command = "  echo\u0001hi\tthere \u007f").commandLine)
        assertNull(CommandApproval(Outcome.Allowed, command = "").commandLine)
        // A run of control characters is one space, as on the desktop; a real space beside it stays.
        assertEquals("echo a b", CommandApproval(Outcome.Allowed, command = "echo a\t\tb").commandLine)
        assertEquals("a b", CommandApproval(Outcome.Allowed, command = "a\u0001\t\u007f\rb").commandLine)
        assertEquals("a   b", CommandApproval(Outcome.Allowed, command = "a \t b").commandLine)
        assertNull(CommandApproval(Outcome.Allowed, command = " \u0001 ").commandLine)
        val exactly = "a".repeat(120)
        assertEquals(exactly, CommandApproval(Outcome.Allowed, command = exactly).commandLine)
        val cut = CommandApproval(Outcome.Allowed, command = "b".repeat(121)).commandLine
        assertEquals("b".repeat(119) + "…", cut)
        assertEquals(120, cut!!.length)
    }

    @Test fun aNoteWithoutApprovalIsUnchanged() {
        val m = ChatMessage("n", MessageRole.note, "Forecast: Rain after 4 pm.", 1)
        assertNull(m.approval)
        assertEquals("Forecast: Rain after 4 pm.", m.text)
    }

    @Test fun theFakeScenarioHoldsFourApprovalNotes() {
        val notes = SampleData.approvalConversation().mapNotNull { it.approval }
        assertEquals(listOf(
            "You allowed this command; Alpha will run it.", "The command you allowed finished.",
            "The command you allowed finished with exit 2.", "You declined this command.",
        ), notes.map { it.sentence("Alpha") })
    }

    /**
     * The desktop window's words (`approvalNote()` in apps/moss/src/main/engine.ts), read from the repository: each of the
     * phone's sentences must appear there, a `${...}` placeholder standing for any text. Fails when the desktop's words change.
     */
    @Test fun eachSentenceIsInTheDesktopsWords() {
        var dir: File? = File(System.getProperty("user.dir")!!).absoluteFile
        var file: File? = null
        while (dir != null && file == null) { File(dir, "apps/moss/src/main/engine.ts").takeIf { it.isFile }?.let { file = it }; dir = dir.parentFile }
        val whole = (file ?: error("APPROVAL engine.ts was not found above ${System.getProperty("user.dir")}")).readText()
        // Only approvalNote()'s own body: from its `export function` line to the closing brace at the line's start.
        val from = whole.indexOf("export function approvalNote")
        val to = if (from < 0) -1 else whole.indexOf("\n}\n", from)
        assertTrue("APPROVAL approvalNote() was not found in engine.ts", from >= 0 && to > from)
        val desktop = whole.substring(from, to + 3)
        assertEquals(11, CommandApproval.Words.all.size)
        for (template in CommandApproval.Words.all) {
            val fragments = template.split(Regex("""\$\{[A-Za-z]+\}""")).filter { it.isNotEmpty() }
            for (f in fragments) assertTrue("APPROVAL the desktop no longer says \"$f\" (phone sentence: $template)", desktop.contains(f))
            println("APPROVAL parity ok: $template")
        }
    }
}
