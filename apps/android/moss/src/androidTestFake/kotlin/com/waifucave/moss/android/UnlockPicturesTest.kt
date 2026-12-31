package com.waifucave.moss.android

import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.EditText
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.ui.AppLaunch
import com.waifucave.moss.phone.ui.MossApp
import java.io.File
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Draw the fake app's empty sample cards on the emulator. No input, no real client and no change to window protection. */
@RunWith(AndroidJUnit4::class)
class UnlockPicturesTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun fieldLight() = draw(Scenario.unlockScreen, false)
    @Test fun fieldDark() = draw(Scenario.unlockScreen, true)
    @Test fun keptLight() = draw(Scenario.unlockKept, false)
    @Test fun keptDark() = draw(Scenario.unlockKept, true)
    @Test fun wrongLight() = draw(Scenario.unlockWrong, false)
    @Test fun wrongDark() = draw(Scenario.unlockWrong, true)

    private fun checkEmpty(v: View) {
        if (v is EditText) check(v.text.isEmpty())
        if (v is ViewGroup) for (i in 0 until v.childCount) checkEmpty(v.getChildAt(i))
    }

    private fun draw(scenario: Scenario, dark: Boolean) {
        val sample = FakeLaunch.of(AppLaunch.Screen.conversation, scenario, openID = "alpha").still()
        val fake = sample.client()
        compose.setContent { MossApp(fake, sample.launch, dark) }
        compose.waitUntil(10_000) { compose.onAllNodes(hasContentDescription("Unlock") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Unlock Delta?").assertIsDisplayed()
        compose.onNodeWithText("Don’t unlock").assertIsDisplayed()
        val box = compose.onNodeWithTag("permission-box").getUnclippedBoundsInRoot()
        for (answer in listOf("Unlock", "Don’t unlock")) {
            val bounds = compose.onNodeWithContentDescription(answer).getUnclippedBoundsInRoot()
            check(bounds.top >= box.top && bounds.bottom <= box.bottom && bounds.left >= box.left && bounds.right <= box.right) {
                "$answer must fit in the message box"
            }
        }
        if (scenario == Scenario.unlockKept) compose.onNodeWithTag("private-field").assertDoesNotExist()
        else {
            compose.onNodeWithTag("private-field").assertIsDisplayed()
            compose.onNodeWithTag("unlock-keep").assertIsOff()
        }
        if (scenario == Scenario.unlockWrong) compose.onNodeWithText(SampleData.wrongPassword).assertIsDisplayed()
        val image = compose.runOnIdle {
            val window = compose.activity.window
            if (scenario != Scenario.unlockKept) check(window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
            val root = window.decorView.findViewById<View>(android.R.id.content)
            checkEmpty(root)
            Bitmap.createBitmap(root.width, root.height, Bitmap.Config.ARGB_8888).also { root.draw(Canvas(it)) }
        }
        val dir = File(requireNotNull(InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")))
        dir.mkdirs()
        val kind = when (scenario) { Scenario.unlockWrong -> "-wrong"; Scenario.unlockKept -> "-kept"; else -> "" }
        val theme = if (dark) "dark" else "light"
        File(dir, "moss-card-unlock$kind-$theme.png").outputStream().use { check(image.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }
}
