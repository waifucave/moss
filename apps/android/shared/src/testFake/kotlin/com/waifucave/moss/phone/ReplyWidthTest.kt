package com.waifucave.moss.phone

import com.waifucave.moss.phone.model.ConversationKind
import com.waifucave.moss.phone.ui.ReplyStyle
import com.waifucave.moss.phone.ui.openui.VisualWidth
import org.junit.Assert.*
import org.junit.Test

/** MOSS Code's answers run full width with no bubble; a card for a table or chart takes the column, a form a readable width, any other its content. MOSS keeps its bubbles. */
class ReplyWidthTest {
    @Test fun aCodingSessionRunsFullWidthWithNoBubbleAndABotKeepsItsBubble() {
        assertEquals(ReplyStyle.FullWidth, ReplyStyle.of(ConversationKind.codingSession))
        assertFalse(ReplyStyle.FullWidth.hasBubble)
        assertEquals(ReplyStyle.Bubbles, ReplyStyle.of(ConversationKind.bot))
        assertTrue(ReplyStyle.Bubbles.hasBubble)
    }

    @Test fun theBubbleLeavesItsRoomAndFullWidthLeavesNone() {
        assertEquals(64f, ReplyStyle.Bubbles.trailingInset(hasBlocks = false).value, 0f)
        assertEquals(16f, ReplyStyle.Bubbles.trailingInset(hasBlocks = true).value, 0f)
        assertEquals(0f, ReplyStyle.FullWidth.trailingInset(hasBlocks = false).value, 0f)
        assertEquals(0f, ReplyStyle.FullWidth.trailingInset(hasBlocks = true).value, 0f)
    }

    @Test fun aTableOrAChartTakesTheWholeColumn() {
        assertEquals(VisualWidth.Fill, VisualWidth.of("root = Stack([t])\nt = Table([c1, c2])"))
        assertEquals(VisualWidth.Fill, VisualWidth.of("root = Stack([BarChart(labels, series)])"))
        assertEquals(VisualWidth.Fill, VisualWidth.of("x = LineChart(a, b)"))
        // A table beside a form still takes the whole column.
        assertEquals(VisualWidth.Fill, VisualWidth.of("f = Form(\"x\", [])\nt = Table([])"))
    }

    @Test fun aFormKeepsAReadableWidth() {
        assertEquals(VisualWidth.Readable, VisualWidth.of("root = Stack([f])\nf = Form(\"trip\", [Input()])"))
        assertEquals(560, VisualWidth.READABLE_MAX)
    }

    @Test fun anyOtherCardIsAsWideAsItsContentNeverUnder240() {
        assertEquals(VisualWidth.Content, VisualWidth.of("root = Card([Text(\"Hello\")])"))
        assertEquals(240, VisualWidth.CONTENT_MIN)
        // A name that only ends in a component's name is not that component.
        assertEquals(VisualWidth.Content, VisualWidth.of("x = MyTable(a)\ny = SubForm(b)\nz = Text_Table(c)"))
        assertEquals(VisualWidth.Content, VisualWidth.of(""))
    }
}
