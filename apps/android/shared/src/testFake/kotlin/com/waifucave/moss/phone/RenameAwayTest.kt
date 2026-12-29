package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.CodeAction
import com.waifucave.moss.phone.ui.MossCodeApp
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.SessionActionPanel
import com.waifucave.moss.phone.vm.SessionsListModel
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

    private fun windows(label: String) {
        fun find(v: android.view.View): List<android.view.View> = when {
            v is ViewRootForTest -> listOf(v)
            v is android.view.ViewGroup -> (0 until v.childCount).flatMap { find(v.getChildAt(it)) }
            else -> emptyList()
        }
        repeat(3) {
            compose.mainClock.advanceTimeByFrame()
            compose.runOnUiThread {
                val roots = android.view.inspector.WindowInspector.getGlobalWindowViews().flatMap(::find)
                println("PROBE $label: " + roots.joinToString { "root ${it.width}x${it.height} pending=" + (it as ViewRootForTest).hasPendingMeasureOrLayout + " requested=" + it.isLayoutRequested } +
                    " recompose=" + Recomposer.runningRecomposers.value.map { r -> r.hasPendingWork })
            }
        }
    }

    @Test fun fromASession() {
        val start = FakeLaunch.of(Screen.session, Scenario.quiet).still()
        val client = start.client()
        compose.mainClock.autoAdvance = false
        compose.setContent { MossCodeApp(client, start.launch) }
        frames("session open")
        compose.onNodeWithContentDescription("Session actions").performClick()
        frames("menu open")
        windows("menu open")
        compose.onNodeWithText("Rename").performClick()
        frames("rename open")
        windows("rename open")
    }

    @Test fun theDialogAlone() {
        val client = FakeLaunch.of(Screen.session, Scenario.quiet).client()
        val sessions = SessionsListModel(client)
        val row = com.waifucave.moss.phone.client.SampleData.sessions.first { it.id == "c2" }
        compose.mainClock.autoAdvance = false
        compose.setContent { MossTheme { SessionActionPanel(row, sessions, CodeAction.Rename, {}) {} } }
        frames("alone")
        windows("alone")
    }
}
