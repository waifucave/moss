package com.waifucave.moss.phone.ui.openui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.text.AnnotatedString
import com.waifucave.moss.phone.ui.MarkdownParser
import com.waifucave.moss.phone.ui.MdInline
import com.waifucave.moss.phone.ui.markdownText

/**
 * The texts of a card that take inline Markdown: bold, italic, code and links (the desktop's client/openui/inline.tsx). Only the
 * inline half of the reply's own Markdown is read: a heading mark, a list or quote mark, a rule or an image mark stays the
 * characters it is, and HTML is never read. A card has no strikethrough, so `~` is kept as typed. A link goes through the one
 * link rule (VisualLinks) and shows the real host beside words that are not it; in a row that is itself pressable it shows as
 * its words and where it goes, never as a link inside the button.
 */
object VisualInline {
    /** `text` as styled runs; `links` false draws a link as its words (and the host note), with nothing to press. */
    fun runs(text: String, links: Boolean = true): List<MdInline> {
        val parsed = MarkdownParser.inlines(text.trim().replace("~", "\\~"), formulas = false)
        return if (links) parsed else parsed.map { if (it.link != null) it.copy(link = null) else it }
    }
}

/** `text` drawn as inline Markdown (see [VisualInline]). */
@Composable
fun visualInlineText(text: String, links: Boolean = true): AnnotatedString {
    val runs = remember(text, links) { VisualInline.runs(text, links) }
    return markdownText(runs, link = accentText())
}
