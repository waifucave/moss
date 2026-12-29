package com.waifucave.moss.phone

import com.waifucave.moss.phone.model.KeepCount
import com.waifucave.moss.phone.ui.KeepCurrentService
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The service that was started to keep the app current in the background. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class KeepCurrentServiceTest {
    @After fun asBefore() = KeepCount.set(0)

    /** The last bot or session can go between the start and the service's first line. Android closes an app whose service was started for
     *  the foreground and never went there, so it goes there and leaves at once. */
    @Test fun withNothingLeftToKeepItStillGoesToTheForegroundBeforeItEnds() {
        KeepCount.set(0)
        val service = Robolectric.buildService(KeepCurrentService::class.java).create().startCommand(0, 1).get()
        val shadow = shadowOf(service)
        assertEquals(KeepCurrentService.ID, shadow.lastForegroundNotificationId)
        assertTrue("still in the foreground", shadow.isForegroundStopped)
        assertTrue("still running", shadow.isStoppedBySelf)
    }
}
