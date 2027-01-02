package com.waifucave.moss.phone

import android.os.CancellationSignal
import android.view.WindowInsets
import android.view.WindowInsetsAnimationController
import android.view.WindowInsetsAnimationControlListener
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.ui.keyboardFollowsFinger
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The keyboard goes while a flung conversation still waits to be given it: the answer that comes afterwards ends nothing. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class KeyboardWaitedForTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun theKeyboardGoingWhileItIsWaitedForEndsNothing() {
        var up by mutableStateOf(true)
        compose.setContent {
            LazyColumn(Modifier.fillMaxSize().keyboardFollowsFinger(up).testTag("list")) { items(100) { Text("Line $it", Modifier.height(48.dp)) } }
        }
        compose.onNodeWithTag("list").performTouchInput { swipeUp() }
        compose.waitForIdle()
        up = false
        compose.waitForIdle()
        theSystemGivesItUp()
    }

    /** The conversation goes in that time (Back, a turned phone, the system ending the page): what is answered to it afterwards ends nothing either. */
    @Test fun aConversationThatGoesWhileItWaitsForTheKeyboardEndsNothing() {
        var open by mutableStateOf(true)
        compose.setContent {
            if (open) LazyColumn(Modifier.fillMaxSize().keyboardFollowsFinger(true).testTag("list")) { items(100) { Text("Line $it", Modifier.height(48.dp)) } }
        }
        compose.onNodeWithTag("list").performTouchInput { swipeUp() }
        // The finger is still down, pulling the keyboard.
        compose.onNodeWithTag("list").performTouchInput { down(topCenter); repeat(6) { moveBy(Offset(0f, 60f)) } }
        compose.waitForIdle()
        open = false
        compose.waitForIdle()
        theSystemGivesItUp()
    }

    /** Someone else asks for the keyboard, and the system gives the waiting question up. */
    private fun theSystemGivesItUp() {
        compose.runOnUiThread {
            compose.activity.window.insetsController!!.controlWindowInsetsAnimation(WindowInsets.Type.ime(), -1, null, CancellationSignal(),
                object : WindowInsetsAnimationControlListener {
                    override fun onReady(controller: WindowInsetsAnimationController, types: Int) {}
                    override fun onFinished(controller: WindowInsetsAnimationController) {}
                    override fun onCancelled(controller: WindowInsetsAnimationController?) {}
                })
        }
        compose.waitForIdle()
    }
}
