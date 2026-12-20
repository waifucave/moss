package com.waifucave.moss.phone

import com.waifucave.moss.phone.ui.Daybreak
import com.waifucave.moss.phone.ui.phaseOf
import org.junit.Assert.assertEquals
import org.junit.Test

class DaybreakTest {
    @Test fun anOfflinePhoneDoesNotBlameTheHost() {
        assertEquals(Daybreak.Offline, phaseOf(offline = true, slow = false, expired = false))
        assertEquals(Daybreak.Offline, phaseOf(offline = true, slow = true, expired = true))
    }

    @Test fun aLongWaitIsNotYetAFailure() {
        assertEquals(Daybreak.Reaching, phaseOf(false, false, false))
        assertEquals(Daybreak.Waiting, phaseOf(false, true, false))
        assertEquals(Daybreak.Unavailable, phaseOf(false, true, true))
    }
}
