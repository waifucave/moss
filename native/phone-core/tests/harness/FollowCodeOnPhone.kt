package com.waifucave.moss.code.android

import android.content.Intent
import android.graphics.Bitmap
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.waifucave.moss.phone.engine.Engines
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.*
import com.waifucave.moss.phonecore.RelayChoice
import java.io.File
import java.util.UUID
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Compiled in the earlier checkout's instrumented tests only. Its app, binding and library are unchanged. */
@RunWith(AndroidJUnit4::class)
class FollowCodeOnPhone {
    @get:Rule val compose = createEmptyComposeRule()

    @Test
    fun keepsReadingAfterUnknownEvents(): Unit = runBlocking {
        withTimeout(300_000) {
            val instrumentation = InstrumentationRegistry.getInstrumentation()
            val ctx = instrumentation.targetContext
            val ui = instrumentation.uiAutomation
            runCatching { ui.grantRuntimePermission(ctx.packageName, "android.permission.POST_NOTIFICATIONS") }
            val client = Engines.client(ctx, PhoneApp.code, RelayChoice.Disabled)
            client.unpair()
            val offer = Runner.json("/pair")
            val pairing = PairingModel(client, PhoneApp.code)
            pairing.scanned(offer.getString("qr"))
            val words = (pairing.step as PairingModel.Step.Confirming).proposal.words
            assertEquals(Runner.text("/words?pairing=" + offer.getString("pairingId")).split(" "), words)
            pairing.confirm()
            assertTrue(pairing.step is PairingModel.Step.Paired)
            val id = Runner.json("/coding").getString("id")
            eventually("the Code session") { runCatching { client.sessions().any { it.id == id } }.getOrDefault(false) }
            fun waitFor(matcher: SemanticsMatcher) = compose.waitUntil(60_000) {
                compose.onAllNodes(matcher, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
            }
            suspend fun seeAnswer(prompt: String, expected: List<String>) {
                val text = "Echo: $prompt"
                eventually("the reply in the conversation") { client.history(id, null, 60).messages.any { it.text == text } }
                val messages = client.history(id, null, 60).messages
                assertEquals(expected, messages.map { it.text })
                val tag = "transcript-" + messages.single { it.text == text }.id
                waitFor(hasTestTag(tag))
                compose.onNodeWithTag(tag, useUnmergedTree = true).assertIsDisplayed()
            }
            val first = "Weigh the pear baskets"
            val next = "Count the empty crates"
            val firstPair = listOf(first, "Echo: $first")
            ActivityScenario.launch<MainActivity>(Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)).use {
                val mine = hasContentDescription("Phone test session.", substring = true)
                compose.waitUntil(60_000) { compose.onAllNodes(mine).fetchSemanticsNodes().isNotEmpty() }
                compose.onAllNodes(mine)[0].performClick()
                waitFor(hasTestTag("composer-input"))
                client.send(id, first, UUID.randomUUID().toString())
                seeAnswer(first, firstPair)
                compose.waitForIdle()
                val dir = File(requireNotNull(InstrumentationRegistry.getArguments().getString("additionalTestOutputDir"))).also { it.mkdirs() }
                File(dir, "previous-code.png").outputStream().use { out -> check(ui.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 100, out)) }
                compose.onNodeWithTag("composer-input", useUnmergedTree = true).performTextInput(next)
                val send = hasContentDescription("Send") and hasClickAction() and isEnabled()
                compose.waitUntil(60_000) { compose.onAllNodes(send).fetchSemanticsNodes().isNotEmpty() }
                compose.onAllNodes(send)[0].performClick()
                seeAnswer(next, firstPair + listOf(next, "Echo: $next"))
            }
            client.unpair()
        }
    }
}
