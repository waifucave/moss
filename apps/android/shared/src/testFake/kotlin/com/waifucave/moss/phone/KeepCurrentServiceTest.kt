package com.waifucave.moss.phone

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import com.waifucave.moss.phone.model.KeepCount
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.BackgroundKeeper
import com.waifucave.moss.phone.ui.Foreground
import com.waifucave.moss.phone.ui.KeepCurrentService
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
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

    /** The person leaves and is back before the service has run its first line. Stopping it then closes the app (Android), so it
     *  is left to start, goes to the foreground and ends by itself. */
    @Test fun comingBackBeforeItHasStartedDoesNotTakeItAway() {
        KeepCount.set(1)
        val app = ApplicationProvider.getApplicationContext<Application>()
        val keeper = BackgroundKeeper(app, Foreground(), PhoneApp.code)
        keeper.onStop(changingConfigurations = false)
        val asked = shadowOf(app).nextStartedService
        keeper.onStart()
        assertNull("stopped before it started", shadowOf(app).nextStoppedService)
        val shadow = shadowOf(Robolectric.buildService(KeepCurrentService::class.java, asked).create().startCommand(0, 1).get())
        assertEquals(KeepCurrentService.ID, shadow.lastForegroundNotificationId)
        assertTrue("still running", shadow.isStoppedBySelf)
    }

    /** One that has started is stopped when the person is back, as before. */
    @Test fun comingBackLaterStopsIt() {
        KeepCount.set(1)
        val app = ApplicationProvider.getApplicationContext<Application>()
        val keeper = BackgroundKeeper(app, Foreground(), PhoneApp.code)
        keeper.onStop(changingConfigurations = false)
        Robolectric.buildService(KeepCurrentService::class.java, shadowOf(app).nextStartedService).create().startCommand(0, 1)
        keeper.onStart()
        assertNotNull(shadowOf(app).nextStoppedService)
    }
}
