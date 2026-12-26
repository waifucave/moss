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

    /** Every outcome must still be referenced by approvalNote, with the same English and Japanese sentences. */
    @Test fun eachSentenceIsInTheDesktopsWords() {
        val path = "apps/moss/src/main/engine.ts"
        val root = generateSequence(File("").absoluteFile) { it.parentFile }.first { File(it, path).isFile }
        val whole = File(root, path).readText()
        val words = DesktopWords(root)
        // Only approvalNote()'s own body: from its `export function` line to the closing brace at the line's start.
        val from = whole.indexOf("export function approvalNote")
        val to = if (from < 0) -1 else whole.indexOf("\n}\n", from)
        assertTrue("APPROVAL approvalNote() was not found in engine.ts", from >= 0 && to > from)
        val desktop = whole.substring(from, to + 3)
        assertEquals(11, CommandApproval.Words.all.size)
        val names = listOf("running", "allowed", "declined", "finished", "exit", "pause", "stopped", "timedOut", "cutOff", "notRun", "lapsed")
        assertEquals(names.size, CommandApproval.Words.all.size)
        for ((key, template) in names.zip(CommandApproval.Words.all)) {
            val id = "moss.bots.report.$key"
            assertTrue("APPROVAL $id is not in approvalNote()", desktop.contains("windowText(\"$id\""))
            words.check(id, template)
            println("APPROVAL parity ok: $template")
        }
    }
}
