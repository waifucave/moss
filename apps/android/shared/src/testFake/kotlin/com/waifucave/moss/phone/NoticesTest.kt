package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.NoticesModel
import java.io.File
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

/** The engine's notices on the phone: the desktop's words, the list's rules, and the calls the screens make. */
class NoticesTest {
    private fun n(id: String, at: Long, seen: Boolean = false) = EngineNotice(id, "text $id", at = at, seen = seen)

    /** The desktop's `NOTICE_WORDS`, read from the repository's view.ts, so a word cannot drift. */
    @Test fun theWordsAreTheDesktops() {
        var dir: File? = File("").absoluteFile
        var file: File? = null
        while (dir != null && file == null) { File(dir, "apps/moss/src/shared/view.ts").takeIf { it.isFile }?.let { file = it }; dir = dir.parentFile }
        val ts = (file ?: error("view.ts not found")).readText()
        val block = Regex("""NOTICE_WORDS\s*=\s*\{(.*?)\}\s*as const""", RegexOption.DOT_MATCHES_ALL).find(ts)?.groupValues?.get(1) ?: error("NOTICE_WORDS not found in view.ts")
        fun word(key: String) = Regex("""\b$key:\s*"([^"]*)"""").find(block)?.groupValues?.get(1) ?: error("$key not in NOTICE_WORDS")
        println("NOTICE_WORDS read from ${file}: $block")
        assertEquals(word("row"), NoticeWords.row)
        assertEquals(word("title"), NoticeWords.title)
        assertEquals(word("dismiss"), NoticeWords.dismiss)
        assertEquals(word("dismissAll"), NoticeWords.dismissAll)
        assertEquals(word("repeats"), NoticeWords.repeatsTemplate)
        assertEquals(word("more"), NoticeWords.moreTemplate)
        assertEquals(word("unseen"), NoticeWords.unseenTemplate)
    }

    @Test fun theDetailLineHasNamesRepeatsAndMore() {
        assertNull(n("a", 1).detail)
        assertEquals("\"Laptop\" · said 3 times · and 2 more", EngineNotice("a", "t", names = "\"Laptop\"", count = 3, more = 2).detail)
        assertEquals("said 2 times", EngineNotice("a", "t", count = 2).detail)
        assertEquals("and 5 more", EngineNotice("a", "t", more = 5).detail)
        assertEquals("3 unseen", NoticeWords.unseen(3))
    }

    @Test fun aChangeReplacesByIdOrInsertsNewestFirst() {
        val list = listOf(n("b", 20), n("a", 10))
        val replaced = list.applying(listOf(n("a", 30, seen = true)), gone = false)
        assertEquals(listOf("a", "b"), replaced.map { it.id })
        assertTrue(replaced.first().seen)
        assertEquals(listOf("c", "b", "a"), list.applying(listOf(n("c", 40)), false).map { it.id })
    }

    @Test fun goneRemovesByIdAndAnUnknownOneChangesNothing() {
        val list = listOf(n("b", 20), n("a", 10))
        assertEquals(listOf("a"), list.applying(listOf(n("b", 20)), gone = true).map { it.id })
        assertEquals(list, list.applying(listOf(n("zz", 1)), gone = true))
    }

    @Test fun theListIsAtMost200() {
        val many = (1..250).map { n("n$it", it.toLong()) }
        assertEquals(NOTICES_MAX, emptyList<EngineNotice>().applying(many, false).size)
    }

    @Test fun theModelReadsTheListAndAppliesEvents() = runTest {
        val m = NoticesModel(FakeEngineClient(Scenario.notices))
        m.load()
        assertEquals(listOf("n3", "n2", "n1"), m.notices.map { it.id })
        assertEquals(2, m.unseen)
        m.apply(EngineEvent.NoticesChanged(listOf(n("n9", SampleData.now)), gone = false))
        assertEquals("n9", m.notices.first().id)
        m.apply(EngineEvent.NoticesChanged(listOf(n("n9", SampleData.now)), gone = true))
        assertEquals(3, m.notices.size)
        m.apply(EngineEvent.NoticesListed(listOf(n("x", 1))))
        assertEquals(listOf("x"), m.notices.map { it.id })
    }

    @Test fun anEmptyEngineShowsNoRow() = runTest {
        val m = NoticesModel(FakeEngineClient(Scenario.idle))
        m.load()
        assertTrue(m.notices.isEmpty())
    }

    /** A client whose `noticesSeen` takes time: what the engine got is what finished. */
    private class SlowSeen(val inner: FakeEngineClient) : com.waifucave.moss.phone.client.EngineClient by inner {
        var finished = 0
        override suspend fun noticesSeen(id: String?) { kotlinx.coroutines.delay(1_000); inner.noticesSeen(id); finished++ }
    }

    @Test fun theSeenCallFinishesEvenWhenTheScreenLeavesMeanwhile() = runTest {
        val slow = SlowSeen(FakeEngineClient(Scenario.notices))
        val m = NoticesModel(slow)
        m.load()
        val job = launch { m.openedList() }
        runCurrent()
        assertEquals(0, m.unseen)      // marked on the screen at once
        assertEquals(0, slow.finished) // the engine has not got it yet
        job.cancel()                   // the screen's effect is cancelled
        advanceUntilIdle()
        assertEquals(1, slow.finished)
        println("NOTICES seen call finished after the effect was cancelled: finished=${slow.finished} engine=${slow.inner.noticeCalls}")
        assertEquals(listOf("seen" to null), slow.inner.noticeCalls)
    }

    @Test fun openingTheListMarksAllSeenAndDismissSendsItsId() = runTest {
        val c = FakeEngineClient(Scenario.notices)
        val m = NoticesModel(c)
        m.load()
        m.openedList()
        assertEquals(0, m.unseen)
        assertEquals(listOf("seen" to null), c.noticeCalls)
        m.dismiss("n2")
        assertEquals(listOf("n3", "n1"), m.notices.map { it.id })
        assertEquals("dismiss" to "n2", c.noticeCalls.last())
        m.dismissAll()
        assertTrue(m.notices.isEmpty())
        assertEquals("dismiss" to null, c.noticeCalls.last())
    }
}
