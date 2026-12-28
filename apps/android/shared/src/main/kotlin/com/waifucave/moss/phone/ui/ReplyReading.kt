package com.waifucave.moss.phone.ui

import android.util.Log
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.testTag
import java.util.WeakHashMap
import java.util.concurrent.CancellationException

internal enum class ReplyPart { Markdown, Table, Formula, Component, Code, Reply }

// Reading for a quote, the chat and its thread can all meet the same failure. The keys are weak,
// and neither the thrown value (which can hold the input) nor the input is ever printed.
private val reported = WeakHashMap<String, MutableSet<ReplyPart>>()

internal fun <T> readPart(part: ReplyPart, source: String?, read: () -> T): T? {
    val kind = try {
        return read()
    } catch (e: CancellationException) {
        throw e
    } catch (_: StackOverflowError) {
        "StackOverflowError"
    } catch (_: AssertionError) {
        "AssertionError"
    } catch (e: Exception) {
        when (e) {
            is IndexOutOfBoundsException -> "IndexOutOfBoundsException"
            is IllegalArgumentException -> "IllegalArgumentException"
            is IllegalStateException -> "IllegalStateException"
            is ArithmeticException -> "ArithmeticException"
            is NullPointerException -> "NullPointerException"
            is org.json.JSONException -> "JSONException"
            else -> "Exception"
        }
    }
    if (source == null || synchronized(reported) { reported.getOrPut(source) { mutableSetOf() }.add(part) })
        Log.w("MossReply", "$part failed ($kind)")
    return null
}

internal fun literal(text: String) = MdBlock.Paragraph(listOf(MdInline(text)))

internal fun interface ReplyReader {
    fun segments(text: String, parts: Boolean): List<MarkdownParser.Segment>
}

internal val ordinaryReader = ReplyReader { text, parts ->
    if (parts) MarkdownParser.segments(text) else listOf(MarkdownParser.Segment.Prose(text))
}
internal val LocalReplyReader = staticCompositionLocalOf { ordinaryReader }

/** Measure and draw happen after composition. Stop using just this block on the next frame.
 * No operation here runs an action, sends a message or catches cancellation. */
internal fun Modifier.replyDrawing(part: ReplyPart, source: String, failed: () -> Unit): Modifier =
    layout { child, bounds ->
        val size = readPart(part, source) { child.measure(bounds) }
        if (size == null) {
            failed()
            layout(bounds.minWidth, bounds.minHeight) {}
        } else layout(size.width, size.height) {
            readPart(part, source) { size.placeRelative(0, 0) } ?: failed()
        }
    }.drawWithContent {
        readPart(part, source) { drawContent() } ?: failed()
    }

@Composable
internal fun PlainReply(words: String, bubble: Boolean) {
    SelectionContainer {
        Text(words, Modifier.testTag("plain-reply"), style = if (bubble) MossType.chat else MossType.body, color = MossTheme.colors.text)
    }
}
