package com.waifucave.moss.phone

import android.content.pm.PackageManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.core.app.ActivityOptionsCompat
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossApp
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Camera in the message box's panel, with the camera refused: it is said, and where to allow it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class CameraRefusedTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    /** The person answers every permission question with no. */
    private val refuses = object : ActivityResultRegistryOwner {
        override val activityResultRegistry = object : ActivityResultRegistry() {
            override fun <I, O> onLaunch(requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?) {
                @Suppress("UNCHECKED_CAST")
                dispatchResult(requestCode, false as O)
            }
        }
    }

    @Test fun aRefusedCameraIsSaidWithTheWayToAllowIt() {
        shadowOf(compose.activity.packageManager).setSystemFeature(PackageManager.FEATURE_CAMERA_ANY, true)
        val start = FakeLaunch.of(Screen.conversation, Scenario.quiet).still()
        val client = start.client()
        compose.setContent { CompositionLocalProvider(LocalActivityResultRegistryOwner provides refuses) { MossApp(client, start.launch) } }
        compose.onNodeWithTag("composer-plus").performClick()
        compose.onNodeWithText("Camera").performClick()
        compose.onNodeWithText("Allow the camera in Settings to take a picture.").assertExists()
        compose.onNodeWithText("Open Settings").assertExists()
    }
}
