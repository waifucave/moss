package com.waifucave.moss.phone

import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import androidx.activity.ComponentActivity
import androidx.compose.material3.Text
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.model.PairedComputer
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.DaybreakHost
import com.waifucave.moss.phone.ui.Destination
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The window's own ground, which shows while a turned phone has not drawn yet, follows the phone turning dark without a new start. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class WindowGroundTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun theWindowsGroundTurnsDarkWithThePhone() {
        val launch = FakeLaunch.of(Screen.home, Scenario.quiet).still()
        val destination = Destination(PhoneApp.moss, launch.client(), PairedComputer("Studio", "Phone"), launch.launch.sample) {}
        // As the app's theme leaves it on a light phone.
        compose.runOnUiThread { compose.activity.window.setBackgroundDrawable(ColorDrawable(Color.WHITE)) }
        compose.setContent { DaybreakHost(false, destination) { Text("here") } }
        compose.runOnUiThread {
            val dark = Configuration(compose.activity.resources.configuration)
            dark.uiMode = dark.uiMode and Configuration.UI_MODE_NIGHT_MASK.inv() or Configuration.UI_MODE_NIGHT_YES
            compose.activity.window.decorView.dispatchConfigurationChanged(dark)
        }
        compose.waitForIdle()
        assertEquals(Color.BLACK, (compose.activity.window.decorView.background as ColorDrawable).color)
    }
}
