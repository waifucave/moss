package com.waifucave.moss.android

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.util.Log
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasStateDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File

/** A bot that has the repository's figure, on the runner's engine and in the app's own screen: she stands at the top of its chat, a 2D one and a 3D one,
 *  drawn by the page the environment brings. */
class CharacterOnEngine(private val compose: ComposeTestRule) {
    private val ui = InstrumentationRegistry.getInstrumentation().uiAutomation
    private fun shell(command: String) = ParcelFileDescriptor.AutoCloseInputStream(ui.executeShellCommand(command)).use { it.readBytes() }

    fun standsAtTheTop(context: Context, name: String, bot: String) {
        val dir = File(requireNotNull(InstrumentationRegistry.getArguments().getString("additionalTestOutputDir"))).also { it.mkdirs() }
        try {
            for ((figure, says, dark) in listOf(Triple("alpha", "MOSS", false), Triple("alpha", "MOSS", true), Triple("alpha-vrm", "MOSS (3D)", false), Triple("alpha-vrm", "MOSS (3D)", true))) {
                Runner.json("/character?bot=$bot&figure=$figure")
                shell("cmd uimode night ${if (dark) "yes" else "no"}")
                ActivityScenario.launch<MainActivity>(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)).use {
                    val top = hasTestTag("bot-top-title") and hasContentDescription(name)
                    compose.waitUntil(90_000) { compose.onAllNodes(top).fetchSemanticsNodes().isNotEmpty() }
                    compose.waitUntil(120_000) { compose.onAllNodes(top and hasStateDescription(says)).fetchSemanticsNodes().isNotEmpty() }
                    compose.waitForIdle()
                    SystemClock.sleep(1_000)
                    File(dir, "moss-engine-character-${if (figure == "alpha") "2d" else "3d"}-${if (dark) "dark" else "light"}.png").outputStream().use { check(ui.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 100, it)) }
                    Log.i("MossE2E", "a bot's character stands at the top of its chat: $says")
                }
            }
        } finally {
            shell("cmd uimode night no")
            Runner.json("/character?bot=$bot")
        }
    }
}
