package com.waifucave.moss.phone

import com.waifucave.moss.phone.model.FollowSet
import org.junit.Assert.*
import org.junit.Test

/** The sessions the phone follows live: the cap is 32, a touched or re-followed session takes the newest place, catching up is one pass. */
class FollowSetTest {
    @Test fun theCapIsThirtyTwoAndTheLeastRecentlyTouchedIsLetGo() {
        assertEquals(32, FollowSet.MAX_FOLLOWED)
        val f = FollowSet()
        for (i in 1..32) assertNull(f.follow("s$i", i.toLong()))
        assertEquals(32, f.size)
        assertEquals("s1", f.follow("s33", 33))
        assertFalse("s1" in f)
        assertEquals(32, f.size)
        assertEquals("s2", f.follow("s34", 34))
    }

    @Test fun followingAnAlreadyFollowedSessionAgainRefreshesItsPlaceAndKeepsItsSeq() {
        val f = FollowSet(3)
        f.follow("a", 5); f.follow("b", 1); f.follow("c", 1)
        assertNull(f.follow("a", 2))
        assertEquals(listOf("b", "c", "a"), f.order)
        assertEquals(5L, f.lastSeq("a"))
        assertEquals("b", f.follow("d", 0))
        assertEquals(listOf("c", "a", "d"), f.order)
    }

    @Test fun aSessionTheBarKeepsSurvives32OtherFollows() {
        val f = FollowSet()
        f.follow("bar", 3)
        for (i in 1..31) f.follow("o$i", 1)
        assertEquals(32, f.size)
        // Without the bar touching it, 32 more follows would let it go; touched between, it stays.
        for (i in 32..70) {
            f.touch("bar")
            f.follow("o$i", 1)
        }
        assertTrue("bar" in f)
        assertEquals(3L, f.lastSeq("bar"))
    }

    @Test fun withoutTheBarTouchingItAnOldSessionIsLetGo() {
        val f = FollowSet()
        f.follow("old", 0)
        for (i in 1..32) f.follow("o$i", 0)
        assertFalse("old" in f)
    }

    @Test fun touchingASessionNotFollowedFollowsNothing() {
        val f = FollowSet()
        assertFalse(f.touch("x"))
        assertEquals(0, f.size)
    }

    @Test fun anEventHeardMovesTheSeqUpButNeverDownAndNeverFollowsAnythingNew() {
        val f = FollowSet()
        f.follow("a", 4)
        f.heard("a", 9); f.heard("a", 6); f.heard("zz", 3)
        assertEquals(9L, f.lastSeq("a"))
        assertNull(f.lastSeq("zz"))
    }

    @Test fun catchUpIsOnePassEachSessionOnceFromItsOwnLastSeqInTheOrderFollowed() {
        val f = FollowSet()
        f.follow("a", 10); f.follow("b", 20); f.follow("c", 30)
        f.heard("b", 25)
        f.touch("a")
        assertEquals(listOf("b" to 25L, "c" to 30L, "a" to 10L), f.catchUp())
        f.forget("c")
        assertEquals(listOf("b" to 25L, "a" to 10L), f.catchUp())
    }
}
