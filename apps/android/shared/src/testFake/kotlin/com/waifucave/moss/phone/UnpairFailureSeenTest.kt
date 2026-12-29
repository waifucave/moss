package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossApp
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Unpair stands at the foot of a long page: that it failed is said where the person is, on the smallest phone too. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w320dp-h470dp-mdpi")
class UnpairFailureSeenTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun thatUnpairingFailedIsSeenWhereItWasPressed() {
        val start = FakeLaunch.of(Screen.settings, Scenario.multiHost).still()
        val fake = start.client()
        val client = object : EngineClient by fake { override suspend fun unpair(pressed: String?): Unit = throw IllegalStateException("the store can't be read") }
        compose.setContent { MossApp(client, start.launch) }
        compose.onNodeWithText("This phone").performClick()
        compose.onNodeWithTag("settings-leave").performScrollTo().performClick()
        compose.onNode(hasText("Unpair") and hasAnyAncestor(isDialog())).performClick()
        compose.onNode(hasText("Couldn't remove this environment. Try again.") and hasAnyAncestor(isDialog())).assertIsDisplayed()
    }
}
