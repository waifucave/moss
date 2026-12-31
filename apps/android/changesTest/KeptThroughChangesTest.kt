package com.waifucave.moss.phone.changes

import android.app.Activity
import android.content.Intent
import android.content.res.Configuration
import android.os.Build
import android.os.ParcelFileDescriptor
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTextInput
import androidx.core.view.WindowCompat
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The same row in both apps: the phone turns dark, or its text larger, while the person is writing. */
@RunWith(AndroidJUnit4::class)
class KeptThroughChangesTest {
    @get:Rule val compose = createEmptyComposeRule()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    private fun shell(command: String) {
        ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(command)).use { it.readBytes() }
    }

    @Before @After fun asBefore() {
        shell("cmd uimode night no")
        shell("settings put system font_scale 1.0")
        // (No languages named: the app goes by the phone's again.)
        shell("cmd locale set-app-locales " + instrumentation.targetContext.packageName)
    }

    @Test fun darkAtSunsetALargerTextAndAnotherLanguageKeepTheScreenAndItsWords() {
        val context = instrumentation.targetContext
        val intent = Intent().setClassName(context, context.packageName + ".MainActivity")
            // (MOSS Code calls its conversations sessions.)
            .putExtra("screen", if (".code." in context.packageName) "session" else "conversation").putExtra("scenario", "quiet")
        ActivityScenario.launch<ComponentActivity>(intent).use { app ->
            fun now(): Activity { lateinit var activity: Activity; app.onActivity { activity = it }; return activity }
            fun words() = compose.onNodeWithTag("composer-input").assertTextContains("Half a thought", substring = true)
            compose.waitUntil(20_000) { compose.onAllNodesWithTag("composer-input").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithTag("composer-input").performTextInput("Half a thought")
            val first = now()

            shell("cmd uimode night yes")
            compose.waitUntil(20_000) { now().resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES }
            compose.waitForIdle()
            assertSame("dark made a new activity", first, now())
            words()
            app.onActivity { assertFalse("the status bar's marks stayed dark on dark", WindowCompat.getInsetsController(it.window, it.window.decorView).isAppearanceLightStatusBars) }

            shell("settings put system font_scale 1.3")
            compose.waitUntil(20_000) { now().resources.configuration.fontScale > 1.2f }
            compose.waitForIdle()
            assertSame("a larger text made a new activity", first, now())
            words()

            // The language picked for the app in the phone's own settings (Android 13 and newer), while the screen stands.
            if (Build.VERSION.SDK_INT >= 33) {
                shell("cmd locale set-app-locales " + context.packageName + " --locales ja-JP")
                compose.waitUntil(20_000) { now().resources.configuration.locales[0].language == "ja" }
                compose.waitUntil(20_000) { compose.onAllNodesWithContentDescription("メッセージに追加").fetchSemanticsNodes().isNotEmpty() }
                assertSame("another language made a new activity", first, now())
                words()
            }
        }
    }
}
