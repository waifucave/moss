package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossCodeApp
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A probe: what keeps changing once a session's name is asked for. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class RenameAwayTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun frames(label: String) {
        repeat(30) { compose.mainClock.advanceTimeByFrame() }
        val seen = HashMap<String, Int>()
        val before = Recomposer.runningRecomposers.value.sumOf { it.changeCount }
        val watch = Snapshot.registerApplyObserver { changed, _ -> changed.forEach { seen.merge(it.toString().replace(Regex("@\\w+"), "").take(220), 1, Int::plus) } }
        repeat(60) { compose.mainClock.advanceTimeByFrame() }
        watch.dispose()
        println("PROBE $label: recompositions in 60 frames " + (Recomposer.runningRecomposers.value.sumOf { it.changeCount } - before))
        seen.entries.sortedByDescending { it.value }.take(14).forEach { println("PROBE $label: ${it.value} x ${it.key}") }
    }

    @Test fun whatChanges() {
        val start = FakeLaunch.of(Screen.session, Scenario.quiet).still()
        val client = start.client()
        compose.mainClock.autoAdvance = false
        compose.setContent { MossCodeApp(client, start.launch) }
        frames("session open")
        compose.onNodeWithContentDescription("Session actions").performClick()
        frames("menu open")
        compose.onNodeWithText("Rename").performClick()
        frames("rename open")
    }
}
