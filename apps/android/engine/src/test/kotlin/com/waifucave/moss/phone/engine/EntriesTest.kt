package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.EntryTrouble
import com.waifucave.moss.phone.model.LinkReach
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phonecore.CoreException
import org.junit.Assert.assertEquals
import org.junit.Test

/** Which entries are paired anew from the phone's other app. */
class EntriesTest {
    @Test fun onlyTheLastMinuteCounts() {
        assertEquals(false, Entries.recent(null, 500))
        assertEquals(true, Entries.recent(500, 500))
        assertEquals(true, Entries.recent(500, 60_499))
        assertEquals(false, Entries.recent(500, 60_500))
        assertEquals(false, Entries.recent(500, 60_501))
    }

    @Test fun onlyAnEntryThatIsGoneCountsAsGone() {
        assertEquals(EntryTrouble.Gone, Entries.troubleOf(CoreException.Storage("the key is damaged")))
        assertEquals(EntryTrouble.Gone, Entries.troubleOf(CoreException.Invalid("no such computer")))
        assertEquals(EntryTrouble.Locked, Entries.troubleOf(CoreException.Storage("not available now: locked")))
        assertEquals(EntryTrouble.Network, Entries.troubleOf(CoreException.Offline("no network")))
        assertEquals(null, Entries.troubleOf(CoreException.Timeout("slow")))
        assertEquals(null, Entries.troubleOf(IllegalStateException("closed")))
    }

    @Test fun mossNeverAsksAnewForSilenceALockedPhoneOrNoNetwork() {
        val asked = { app: PhoneApp -> LinkReach.entries.filter { Entries.anew(app, it) != null } }
        assertEquals(listOf(LinkReach.NotPaired, LinkReach.CantOpenGone), asked(PhoneApp.moss))
        assertEquals(listOf(LinkReach.CantReach, LinkReach.NotPaired, LinkReach.CantOpenGone), asked(PhoneApp.code))
    }
}
