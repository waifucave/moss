package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.waifucave.moss.phone.ui.BackStack
import com.waifucave.moss.phone.ui.leave
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** One page opened on top of its equal: each of the two is closed by its own cross. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ClosedTwiceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private data class Page(val name: String)

    @Test fun aPageOpenedTwiceIsClosedTwice() {
        val stack = mutableStateListOf(Page("home"), Page("settings"))
        compose.setContent { BackStack(stack) { page -> Button(onClick = { stack.leave(page) }) { Text("close " + page.name) } } }
        compose.runOnIdle { stack.add(Page("settings")) }
        compose.onNodeWithText("close settings").performClick()
        compose.runOnIdle { assertEquals(2, stack.size) }
        compose.onNodeWithText("close settings").performClick()
        compose.runOnIdle { assertEquals(listOf(Page("home")), stack.toList()) }
    }
}
