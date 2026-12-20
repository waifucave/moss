package com.waifucave.moss.phone

import com.waifucave.moss.phone.ui.openui.ChartMath
import com.waifucave.moss.phone.ui.openui.VisualStrings
import com.waifucave.moss.phone.ui.openui.VisualWords
import com.waifucave.moss.phone.ui.openui.VisualFormLines
import com.waifucave.moss.phone.ui.openui.visualMessage
import org.junit.Assert.assertEquals
import org.junit.Test

/** The chart's scale (the desktop's charts.tsx numbers), the words a value says, and the message a press sends. */
class ChartScaleTest {
    @Test fun niceStepsAreRound() {
        assertEquals(1.0, ChartMath.niceStep(4.0, 4), 0.0)
        assertEquals(2.0, ChartMath.niceStep(7.0, 4), 0.0)
        assertEquals(5.0, ChartMath.niceStep(20.0, 4), 0.0)
        assertEquals(10.0, ChartMath.niceStep(35.0, 4), 0.0)
        assertEquals(0.2, ChartMath.niceStep(0.8, 4), 1e-12)
    }

    @Test fun theScaleStartsAtZeroAndEndsOnARoundTop() {
        val s = ChartMath.scale(listOf(6.0, 4.0, 7.0, 10.0, 35.0, 5.0))
        assertEquals(0.0, s.lo, 0.0); assertEquals(40.0, s.hi, 0.0)
        assertEquals(listOf(0.0, 10.0, 20.0, 30.0, 40.0), s.ticks)
    }

    @Test fun negativeValuesAndEmptyData() {
        val n = ChartMath.scale(listOf(-3.0, 5.0))
        assertEquals(-4.0, n.lo, 0.0); assertEquals(6.0, n.hi, 0.0)
        val e = ChartMath.scale(emptyList())
        assertEquals(0.0, e.lo, 0.0); assertEquals(1.0, e.hi, 1e-12)
        val g = ChartMath.scale(listOf(Double.NaN, 2.0))
        assertEquals(2.0, g.hi, 0.0)
    }

    @Test fun ticksReadShort() {
        assertEquals("0", ChartMath.tickText(0.0))
        assertEquals("1.5", ChartMath.tickText(1.5))
        assertEquals("12k", ChartMath.tickText(12_000.0))
        assertEquals("2.5M", ChartMath.tickText(2_500_000.0))
        assertEquals("3B", ChartMath.tickText(3e9))
        assertEquals("-5", ChartMath.tickText(-5.0))
    }

    @Test fun longLabelsUseTheSpaceUpToTheFade() {
        assertEquals("May 3", ChartMath.short("May 3", 60.0))
        assertEquals("Three we", ChartMath.short("Three weekends", 52.0))
        assertEquals("abc", ChartMath.short("abcdef", 10.0))
    }

    @Test fun theSpokenSummaryIsTheDesktops() {
        assertEquals("Bar chart: Q1. Series: A, B; labels x, y.", VisualStrings.chart(VisualStrings.ChartKind.bar, "Q1", listOf("A", "B"), listOf("x", "y")))
        assertEquals("Line chart. Series A; labels x.", VisualStrings.chart(VisualStrings.ChartKind.line, null, listOf("A"), listOf("x")))
    }

    @Test fun valuesSayTheirWords() {
        assertEquals("48.3", VisualWords.number(48.3))
        assertEquals("60", VisualWords.number(60.0))
        assertEquals("0.3", VisualWords.number(0.1 + 0.2))
        assertEquals("57.5", VisualWords.number(57.49999999999999))
    }

    @Test fun aFormSendsOneLinePerFieldWithAValueInFieldOrder() {
        val one = VisualFormLines(1)
        one.set(2, "Room", "Sea view"); one.set(0, "Name", "Ada"); one.set(1, "Guests", "")
        assertEquals("Name: Ada\nRoom: Sea view", visualMessage("Book", one))
        val two = VisualFormLines(2)
        two.set(0, "Name", "Ada")
        assertEquals("Book\nName: Ada", visualMessage("Book", two))
        assertEquals("Book", visualMessage("Book", VisualFormLines(2)))
        assertEquals("Book", visualMessage("Book", null))
        one.remove(0); one.remove(2)
        assertEquals("Book", visualMessage("Book", one))
    }
}
