package com.waifucave.moss.phone

import com.waifucave.moss.phone.ui.faceFrameIntervalNanos
import com.waifucave.moss.phone.ui.faceFramesPaused
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A bot's living face redraws at most three times a second at rest, and asks for none while still or not in front. */
class FacePaceTest {
    @Test fun restingFacesWakeAtMostThreeTimesASecond() {
        for (px in listOf(40.0, 48.0, 64.0, 76.0, 96.0)) {
            val n = faceFrameIntervalNanos(px)
            assertTrue("a ${px.toInt()} dp face uses a low resting frame rate (asked $n ns)", n in 333_333_334L..500_000_000L)
        }
    }

    @Test fun noFramesWhileStillOrNotInFront() {
        assertFalse(faceFramesPaused(still = false, inFront = true))
        assertTrue("animations off", faceFramesPaused(still = true, inFront = true))
        assertTrue("not in front", faceFramesPaused(still = false, inFront = false))
    }
}
