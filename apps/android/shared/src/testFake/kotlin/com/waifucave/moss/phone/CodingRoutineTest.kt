package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.CodingRoutine
import com.waifucave.moss.phone.vm.CodingRoutineModel
import com.waifucave.moss.phone.vm.CodingRoutineModel.Every
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CodingRoutineTest {
    private fun kept(schedule: String = "0 9 * * 1-5", backend: String = "codex", model: String? = null) =
        CodingRoutine("r_1", "Studio", "Checks", schedule, "home/Studio/code", backend, model, instructions = "Run them")
    private fun model(r: CodingRoutine) = CodingRoutineModel(FakeEngineClient(), r)

    @Test fun aScheduleIsReadIntoTheChoicesThatMakeItAndAnyOtherStaysThePersonsOwn() {
        fun read(line: String) = model(kept(line)).let { Triple(it.every, it.hour * 60 + it.minute, it.day) }
        assertEquals(Every.Hour, read("0 * * * *").first)
        assertEquals(Every.Hour, read("every 1h").first)
        assertEquals(Every.Day to 510, read("30 8 * * *").let { it.first to it.second })
        assertEquals(Every.Weekdays to 540, read("0 9 * * 1-5").let { it.first to it.second })
        assertEquals(Triple(Every.Week, 540, 0), read("0 9 * * 7"))
        for (line in listOf("every 2h", "0 9 1 * *", "0 9 * * 1,3", "*/5 * * * *")) assertEquals(Every.Own, read(line).first)
    }

    @Test fun eachChoiceWritesItsLineAndAnUntouchedOneStaysAsItWas() {
        val m = model(kept("every 1h"))
        assertEquals("every 1h", m.draft.schedule); assertFalse(m.canSave)
        m.choose(Every.Week); m.on(3); m.at(18, 5)
        assertEquals("5 18 * * 3", m.draft.schedule); assertTrue(m.canSave)
        m.choose(Every.Day); assertEquals("5 18 * * *", m.draft.schedule)
        // The person's own begins with what stood there.
        m.choose(Every.Own); assertEquals("5 18 * * *", m.own)
        m.write("every 2h "); assertEquals("every 2h", m.draft.schedule)
        m.write(" "); assertFalse(m.canSave)
    }

    @Test fun aNewOneHasItsAgentsUsualModelAndAnotherAgentBringsItsOwn() = runBlocking {
        val m = model(CodingRoutine(null, "Studio", "", "0 9 * * 1-5", "home/Studio/code", ""))
        m.load()
        val agent = m.draft.backend
        assertTrue(SampleData.backends.any { it.id == agent })
        val usual = SampleData.options(agent)
        assertEquals(usual.defaultModel ?: usual.models.firstOrNull()?.id, m.draft.model)
        val other = SampleData.backends.first { it.id != agent }.id
        m.agent(other)
        assertEquals(other, m.draft.backend)
        assertEquals(SampleData.options(other).let { it.defaultModel ?: it.models.firstOrNull()?.id }, m.draft.model)
        assertTrue(m.draft.effort == null || m.draft.effort in m.efforts)
    }

    @Test fun oneThatExistsKeepsItsModelAlsoWhenItIsNotInTheListAndStaysOnItsEnvironment() = runBlocking {
        val m = model(kept(model = "an-older-model"))
        m.load()
        assertEquals("an-older-model", m.draft.model); assertFalse(m.canSave)
        m.move("Laptop")
        assertEquals("Studio", m.draft.computer)
    }

    @Test fun aNewOneOnAnotherEnvironmentBeginsWithThatOnesFoldersAndAgents() = runBlocking {
        val m = model(CodingRoutine(null, "Studio", "Checks", "0 9 * * 1-5", "home/Studio/code", "codex"))
        m.load(); m.move("Elsewhere")
        assertEquals("Elsewhere", m.draft.computer); assertEquals("", m.draft.root)
        assertNull(m.draft.root.takeIf { it.isNotEmpty() })
        assertTrue(m.draft.backend.isNotEmpty())
    }
}
