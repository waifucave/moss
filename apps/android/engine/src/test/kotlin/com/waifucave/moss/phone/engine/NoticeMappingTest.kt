package com.waifucave.moss.phone.engine

import com.waifucave.moss.phonecore.Notice
import com.waifucave.moss.phonecore.WarningKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The core's typed notice as the screens' notice, through `Typed` (what the real client calls). */
class NoticeMappingTest {
    @Test fun aNoticeMapsFieldForField() {
        val n = Typed.notice(Notice("n-1", "two-relays", "Two relays are on.", "\"Laptop\" · \"notes.md\"", 2u, 10L, 20L, 3u, true, null, null, null, null))
        assertEquals("n-1", n.id)
        assertEquals("Two relays are on.", n.text)
        assertEquals("\"Laptop\" · \"notes.md\"", n.names)
        assertEquals(2, n.more)
        assertEquals(3, n.count)
        assertEquals(true, n.seen)
        assertEquals(20L, n.at)
    }

    @Test fun aPlainNoticeHasNoNamesOrMore() {
        val n = Typed.notice(Notice("n-2", "k", "Said once.", null, null, 1L, 1L, 1u, false, null, null, null, null))
        assertNull(n.names)
        assertNull(n.more)
        assertNull(n.detail)
    }

    @Test fun aHugeCountIsClampedNotWrapped() {
        assertEquals(Int.MAX_VALUE, Typed.notice(Notice("n-3", "k", "t", null, UInt.MAX_VALUE, 1L, 1L, UInt.MAX_VALUE, false, WarningKind.PLAN, null, null, null)).count)
    }
}
