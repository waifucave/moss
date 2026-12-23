package com.waifucave.moss.phone

import com.waifucave.moss.phone.model.EarlierShown
import com.waifucave.moss.phone.model.FollowSet
import org.junit.Assert.*
import org.junit.Test

/** The sessions the phone follows live: the cap is 32, a touched or re-followed session takes the newest place, catching up is one pass. */
class FollowSetTest {
    @Test fun theCapIsThirtyTwoAndTheLeastRecentlyUsedIsLetGo() {
        assertEquals(32, FollowSet.MAX_FOLLOWED)
        val f = FollowSet()
        for (i in 1..32) assertEquals(emptyList<String>(), f.follow("s$i", i.toLong()))
        assertEquals(32, f.size)
        assertEquals(listOf("s1"), f.follow("s33", 33))
        assertFalse("s1" in f)
        assertEquals(32, f.size)
        assertEquals(listOf("s2"), f.follow("s34", 34))
    }

    @Test fun followingAnAlreadyFollowedSessionAgainRefreshesItsPlaceAndKeepsItsSeq() {
        val f = FollowSet(3)
        f.follow("a", 5); f.follow("b", 1); f.follow("c", 1)
        assertEquals(emptyList<String>(), f.follow("a", 2))
        assertEquals(listOf("b", "c", "a"), f.order)
        assertEquals(5L, f.lastSeq("a"))
        assertEquals(listOf("b"), f.follow("d", 0))
        assertEquals(listOf("c", "a", "d"), f.order)
    }

    @Test fun followingGoesOnFromTheNewestPlaceReadOrHeard() {
        val f = FollowSet()
        f.follow("a", 5)
        assertEquals("behind its page", 5L, f.since("a", 5))
        f.heard("a", 9)
        assertEquals("heard since", 9L, f.since("a", 5))
        assertNull("no page to go on from: from now", f.since("a", null))
        // A page that ends on a record shown as set aside: the computer knows how far back its reader is.
        val shown = EarlierShown.BASE + 1
        f.follow("b", shown)
        assertEquals(shown, f.since("b", shown))
    }

    @Test fun aSessionTheBarKeepsIsNeverLetGoForAnotherNoMatterHowManyAreOpened() {
        val f = FollowSet()
        f.follow("bar", 3)
        f.pin(listOf("bar"))
        for (i in 1..100) f.follow("o$i", 1)
        assertTrue("bar" in f)
        assertEquals(3L, f.lastSeq("bar"))
        assertEquals(32, f.size)
    }

    @Test fun withoutThePinAnOldSessionIsLetGo() {
        val f = FollowSet()
        f.follow("old", 0)
        for (i in 1..32) f.follow("o$i", 0)
        assertFalse("old" in f)
    }

    @Test fun roomIsNeverMadeFromTheSessionJustFollowedOrFromPinnedOnes() {
        val f = FollowSet(2)
        f.follow("a", 0); f.follow("b", 0)
        f.pin(listOf("a", "b"))
        // Everything else is pinned: nothing can be let go, and the new one is followed beyond the cap.
        assertEquals(emptyList<String>(), f.follow("c", 0))
        assertEquals(3, f.size)
        f.pin(listOf("a"))
        // Room is made until it fits again: b and c go, a (pinned) and d (just followed) stay.
        assertEquals(listOf("b", "c"), f.follow("d", 0))
        assertEquals(listOf("a", "d"), f.order.sorted())
    }

    @Test fun pinningTakesTheNewestPlaceWithoutFollowingAnythingNew() {
        val f = FollowSet()
        f.follow("a", 1); f.follow("b", 1); f.follow("c", 1)
        f.pin(listOf("a", "zz"))
        assertEquals(listOf("b", "c", "a"), f.order)
        assertFalse("zz" in f)
    }

    @Test fun aConversationTheBarLetGoOfStopsBeingFollowedButAPinnedOneDoesNot() {
        val f = FollowSet()
        f.follow("a", 1); f.follow("b", 1)
        f.pin(listOf("a"))
        assertTrue(f.stop("b"))
        assertFalse("b" in f)
        assertFalse(f.stop("a"))
        assertTrue("a" in f)
        assertFalse(f.stop("never"))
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
        f.follow("a", null)
        assertEquals(listOf("b" to 25L, "c" to 30L, "a" to 10L), f.catchUp())
        f.forget("c")
        assertEquals(listOf("b" to 25L, "a" to 10L), f.catchUp())
    }

    /** A conversation showing records the computer set aside (seqs from 2^50): the link coming back follows it from the log's own last seq, so the core replays everything missed. */
    @Test fun aShownSetAsideSeqIsNeverTheSeqFollowedFrom() {
        val f = FollowSet()
        f.follow("a", EarlierShown.BASE + 1)
        assertEquals(0L, f.lastSeq("a"))
        f.heard("a", 12)
        f.heard("a", EarlierShown.BASE)
        f.heard("a", EarlierShown.BASE + 7)
        f.follow("a", EarlierShown.BASE + 9)
        assertEquals(listOf("a" to 12L), f.catchUp())
    }
}
