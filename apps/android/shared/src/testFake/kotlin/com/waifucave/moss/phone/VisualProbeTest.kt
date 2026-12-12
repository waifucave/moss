package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.openui.compose.OpenUIActionEvent
import com.openui.compose.OpenUIView
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.openui.LocalVisualBlock
import com.waifucave.moss.phone.ui.openui.VisualBlockApi
import com.waifucave.moss.phone.ui.openui.VisualLibrary
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** What OpenUI 1.3.0 does that the phone's rows rest on: the error codes of a block it can't draw, when a press's events arrive, how a number reaches a union. Prints `PROBE` lines. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class VisualProbeTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val log = ArrayList<String>()

    private fun draw(name: String, code: String) {
        compose.setContent {
            MossTheme(false) {
                CompositionLocalProvider(LocalVisualBlock provides VisualBlockApi(live = false, canSend = true, press = { text, run ->
                    log.add("armed [$text]"); run(); log.add("run returned")
                })) {
                    OpenUIView(
                        source = code, isStreaming = false, library = VisualLibrary.library,
                        onAction = { e -> log.add("event ${e::class.simpleName} ${(e as? OpenUIActionEvent.ContinueConversation)?.message ?: (e as? OpenUIActionEvent.OpenUrl)?.url ?: ""}") },
                        onError = { errors -> log.add("onError ${errors.map { it.code.name + "/" + it.severity }}") },
                    )
                }
            }
        }
        compose.waitForIdle()
        println("PROBE $name: ${log.joinToString(" | ")}")
        log.clear()
    }

    @Test fun errorCodesOfTheThreeFallbackPrograms() {
        draw("unknown component", "root = Card([map])\nmap = CoastMap(\"Brittany\", 12)")
    }

    @Test fun justWords() {
        draw("just some words", "just some words")
    }

    @Test fun noRoot() {
        draw("x = 1", "x = 1")
    }

    @Test fun anOkProgram() {
        draw("ok", "root = Card([TextContent(\"hello\")])")
    }

    @Test fun numbersInTheUnion() {
        draw("stat", "root = Card([Stat(\"Total\", 48.3), Stat(\"Count\", 5), Stat(\"Name\", \"abc\"), Stat(\"Sum\", @Round(0.1 + 0.2, 2))])")
        println("PROBE stat words: ${listOf("48.3", "5", "abc", "0.3").map { compose.onAllNodesWithText(it).fetchSemanticsNodes().size }}")
    }

    @Test fun whenAPressesEventsArrive() {
        draw("press", "root = Card([Buttons([Button(\"Yes\"), Button(\"Book\", @ToAssistant(\"Book it\")), Button(\"Docs\", @OpenUrl(\"https://example.com/a\")), Button(\"Mail\", @OpenUrl(\"mailto:a@b.co\")), Button(\"Both\", @OpenUrl(\"https://example.com/f\"), @ToAssistant(\"x\"))])])")
        for (label in listOf("Yes", "Book", "Docs", "Mail")) {
            compose.onNodeWithText(label).performClick()
            compose.waitForIdle()
            println("PROBE press $label: ${log.joinToString(" | ")}")
            log.clear()
        }
    }
}
