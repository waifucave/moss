package com.waifucave.moss.phone

import android.content.ClipboardManager
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.ui.LocalReplyReader
import com.waifucave.moss.phone.ui.LocalStill
import com.waifucave.moss.phone.ui.MessageRow
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.PlainReply
import com.waifucave.moss.phone.ui.ReplyPart
import com.waifucave.moss.phone.ui.ReplyReader
import com.waifucave.moss.phone.ui.ReplyStyle
import com.waifucave.moss.phone.ui.ordinaryReader
import com.waifucave.moss.phone.ui.readPart
import com.waifucave.moss.phone.ui.replyDrawing
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowLog

internal const val ticket = "**The 9:40 train** leaves from platform 3.\nCoach 4, seats 31 and 32."
internal fun throwingReader(one: String) = ReplyReader { text, parts ->
    if (text == one) throw IllegalStateException(text)
    ordinaryReader.segments(text, parts)
}

internal fun ticketPage(code: Boolean): List<ChatMessage> {
    val session = if (code) "c2" else "s_alpha"
    val role = if (code) MessageRole.agent else MessageRole.bot
    return listOf(
        ChatMessage("$session#1", MessageRole.user, "Where do we board?", SampleData.now - 100000),
        ChatMessage("$session#2", role, ticket, SampleData.now - 80000),
        ChatMessage("$session#3", MessageRole.user, "Are the seats together?", SampleData.now - 60000),
        ChatMessage("$session#4", role, "Yes, they’re **side by side**.", SampleData.now - 40000),
    )
}

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class ReplyReadingTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun oneFailedAnswerCanBeCopiedAndItsNextWordsAreReadAgain() {
        val source = "**North** and west"
        val words = mutableStateOf(source)
        val reader = throwingReader(source)
        compose.setContent {
            MossTheme(false) {
                CompositionLocalProvider(LocalReplyReader provides reader, LocalStill provides true) {
                    Column {
                        MessageRow(ChatMessage("c2#1", MessageRole.agent, words.value, 1, coming = true), "MOSS", ReplyStyle.FullWidth, answerActions = true)
                        MessageRow(ChatMessage("c2#2", MessageRole.agent, "**South**", 2), "MOSS", ReplyStyle.FullWidth)
                    }
                }
            }
        }
        compose.onNodeWithText(source, useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("South", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithContentDescription("Copy answer").performClick()
        compose.runOnIdle {
            val clipboard = requireNotNull(compose.activity.getSystemService(ClipboardManager::class.java))
            assertEquals(source, clipboard.primaryClip?.getItemAt(0)?.text?.toString())
            words.value += " today"
        }
        compose.onNodeWithTag("plain-reply", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithText("North and west today", useUnmergedTree = true).assertIsDisplayed()
        assertEquals(listOf("Markdown failed (IllegalStateException)"), ShadowLog.getLogsForTag("MossReply").map { it.msg })
    }

    @Test fun aFailureWhileDrawingReplacesOnlyTheFailedPart() {
        val failed = mutableStateOf(false)
        val source = "A fraction"
        compose.setContent {
            MossTheme(false) {
                Column {
                    if (failed.value) PlainReply(source, bubble = true)
                    else Box(Modifier.size(24.dp).replyDrawing(ReplyPart.Formula, source) { failed.value = true }
                        .drawWithContent { throw IllegalStateException(source) })
                    MessageRow(ChatMessage("c2#2", MessageRole.agent, "**South**", 2), "MOSS", ReplyStyle.FullWidth)
                }
            }
        }
        compose.onRoot().captureToImage()
        compose.waitForIdle()
        compose.onNodeWithText(source, useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("South", useUnmergedTree = true).assertIsDisplayed()
    }

    @Test fun onlyThePartAndKindAreReportedOnceEvenWhenDrawingAgain() {
        val source = "Only in the reply"
        for (part in listOf(ReplyPart.Table, ReplyPart.Formula, ReplyPart.Component)) {
            repeat(2) { assertNull(readPart<String>(part, source) { throw IndexOutOfBoundsException(source) }) }
        }
        assertEquals(listOf("Table", "Formula", "Component").map { "$it failed (IndexOutOfBoundsException)" },
            ShadowLog.getLogsForTag("MossReply").map { it.msg })
    }
}
