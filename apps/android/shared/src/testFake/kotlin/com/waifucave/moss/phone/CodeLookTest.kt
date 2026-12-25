package com.waifucave.moss.phone

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import com.waifucave.moss.phone.ui.AnswerRhythm
import com.waifucave.moss.phone.ui.MarkdownParser
import com.waifucave.moss.phone.ui.MossIcon
import com.waifucave.moss.phone.ui.quietGrey
import com.waifucave.moss.phone.ui.readableOn
import com.waifucave.moss.phone.ui.ring
import com.waifucave.moss.phone.vm.SessionBadge
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The numbers of MOSS Code's look, the iPhone's (`CodeLookTests`): the room between an answer's blocks and its links' colour. */
class CodeLookTest {
    private fun gaps(text: String) = MarkdownParser.parse(text).zipWithNext { a, b -> AnswerRhythm.gap(a, b) }

    @Test fun paragraphsStandApartAndAHeadingHoldsOnToWhatItOpens() {
        assertEquals(listOf(29), gaps("One.\n\nTwo."))
        assertEquals(listOf(26, 14), gaps("One.\n\n### Next\n\nTwo."))
        assertEquals(listOf(14, 29), gaps("Check these:\n\n- One\n- Two\n\nThen go on."))
    }

    private fun contrast(a: Color, b: Color) = (maxOf(a.luminance(), b.luminance()) + 0.05f) / (minOf(a.luminance(), b.luminance()) + 0.05f)

    @Test fun aCommandInsideASentenceReadsInLightAndDark() {
        assertTrue(contrast(quietGrey(dark = false), Color.White) >= 4.5f)
        assertTrue(contrast(quietGrey(dark = true), Color.Black) >= 4.5f)
    }

    @Test fun aSessionThatEndedWearsARingAndNeverTheRedMark() {
        assertEquals(MossIcon.Dismiss, SessionBadge.failed.ring)
        assertEquals(MossIcon.StopCircle, SessionBadge.stopped.ring)
        assertEquals(null, SessionBadge.needsYou.ring)
    }

    @Test fun aLinkInThePersonsColourReadsInLightAndDark() {
        for (seam in listOf(Color(0xFFE76F81), Color(0xFFF4D35E), Color(0xFF2A6F4E))) {
            assertTrue(contrast(readableOn(seam, Color.White, Color(0xFF111111)), Color.White) >= 4.5f)
            assertTrue(contrast(readableOn(seam, Color.Black, Color(0xFFF2F2F2)), Color.Black) >= 4.5f)
        }
    }
}
