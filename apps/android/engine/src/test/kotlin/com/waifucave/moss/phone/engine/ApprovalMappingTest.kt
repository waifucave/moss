package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.CommandApproval.Outcome
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phonecore.ApprovalOutcome
import com.waifucave.moss.phonecore.CommandApproval as CApproval
import com.waifucave.moss.phonecore.ItemKind
import com.waifucave.moss.phonecore.SessionItem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The core's `note` record as the conversation's model: a command that waited for the person keeps its outcome, exit code,
 * who stopped it and its command line; a note without one is the plain note it was.
 */
class ApprovalMappingTest {
    private fun item(approval: CApproval?) = SessionItem("s_alpha#7", "s_alpha", 7uL, 1_000L, false, ItemKind.Note("Command approval", "Approved: run it now.", approval, null))
    private fun core(outcome: ApprovalOutcome, exit: Long? = null, by: String? = null) = CApproval("call_1", "Bash", "npm test\nrm x", outcome, exit, by, null)
    private fun map(a: CApproval?) = Typed.message(item(a), true) { null }

    @Test fun theOutcomeTheExitCodeWhoStoppedItAndTheCommandReachTheModel() {
        val finished = map(core(ApprovalOutcome.Finished, exit = 2))!!
        assertEquals(MessageRole.note, finished.role)
        assertEquals(Outcome.Finished, finished.approval?.outcome)
        assertEquals(2, finished.approval?.exitCode)
        assertEquals("The command you allowed finished with exit 2.", finished.approval?.sentence("Alpha"))
        assertEquals("npm test", finished.approval?.commandLine)
        val stopped = map(core(ApprovalOutcome.Stopped, by = "pause"))!!
        assertEquals("pause", stopped.approval?.stoppedBy)
        assertEquals("The command you allowed was stopped when the bots were paused.", stopped.approval?.sentence(null))
        assertEquals(Outcome.TimedOut, map(core(ApprovalOutcome.TimedOut))!!.approval?.outcome)
        assertEquals(Outcome.CutOff, map(core(ApprovalOutcome.CutOff))!!.approval?.outcome)
        assertEquals(Outcome.NotRun, map(core(ApprovalOutcome.NotRun))!!.approval?.outcome)
        assertEquals(Outcome.Lapsed, map(core(ApprovalOutcome.Lapsed))!!.approval?.outcome)
        assertEquals(Outcome.Other("exploded"), map(core(ApprovalOutcome.Other("exploded")))!!.approval?.outcome)
    }

    @Test fun anExitCodeThatDoesNotFitReadsAsUnknown() {
        val big = map(core(ApprovalOutcome.Finished, exit = Int.MAX_VALUE.toLong() + 1))!!
        assertNull(big.approval?.exitCode)
        assertEquals("The command you allowed finished with exit unknown.", big.approval?.sentence("Alpha"))
        assertEquals(Int.MAX_VALUE, map(core(ApprovalOutcome.Finished, exit = Int.MAX_VALUE.toLong()))!!.approval?.exitCode)
    }

    @Test fun aNoteWithoutApprovalMapsToNone() {
        val m = map(null)!!
        assertEquals(MessageRole.note, m.role)
        assertNull(m.approval)
        assertEquals("its label isn't said", "Approved: run it now.", m.text)
    }
}
