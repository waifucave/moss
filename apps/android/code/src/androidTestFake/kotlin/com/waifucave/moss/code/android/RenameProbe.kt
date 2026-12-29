package com.waifucave.moss.code.android

import android.content.Intent
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** A probe: does the rename question come to rest on a real window system. */
@RunWith(AndroidJUnit4::class)
class RenameProbe {
    @get:Rule val compose = createEmptyComposeRule()

    @Test fun renamingFromASessionComesToRest() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val intent = Intent().setClassName(context, context.packageName + ".MainActivity").putExtra("screen", "session").putExtra("scenario", "quiet")
        ActivityScenario.launch<MainActivity>(intent).use {
            compose.waitUntil(20_000) { compose.onAllNodesWithContentDescription("Session actions").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithContentDescription("Session actions").performClick()
            compose.onNodeWithText("Rename").performClick()
            compose.waitUntil(20_000) { compose.onAllNodesWithTag("session-rename").fetchSemanticsNodes().isNotEmpty() }
            compose.waitForIdle()
            compose.onNodeWithTag("session-rename").performTextReplacement("A new name")
            compose.onNodeWithTag("session-rename").assertTextContains("A new name")
            compose.onNodeWithText("Save").performClick()
            compose.waitForIdle()
            compose.onNodeWithText("A new name").assertExists()
        }
    }
}
