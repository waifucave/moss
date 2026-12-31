package com.waifucave.moss.phone.screen

import androidx.compose.ui.test.junit4.ComposeTestRule
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay

/** Waits for `what` (the engine's answer, some seconds) while the app goes on as it does for a person. The app's own work runs only as the rule's clock does: a row
 *  that waits by itself after a press has the app stand still, and what the press began never happens, nor would what shouldn't. */
suspend fun <T> ComposeTestRule.goesOnWhile(what: suspend () -> T): T = coroutineScope {
    val waited = async(Dispatchers.IO) { what() }
    while (!waited.isCompleted) { mainClock.advanceTimeBy(48); delay(48) }
    waited.await()
}
