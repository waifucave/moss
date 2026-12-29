package com.waifucave.moss.phone

import com.waifucave.moss.phone.model.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same rules as the desktop's `point.ts`. */
class PagePointTest {
    private fun part(x: Double, y: Double, w: Double, h: Double, kind: String = "button", name: String = "") = PagePart(PageArea(x, y, w, h), kind, name)
    private fun page(vararg parts: PagePart) = PageReading("Shop", "https://example.com/shop", 400.0, 300.0, parts.toList(), ByteArray(0))

    @Test fun theSmallestPartAtAPointIsChosenAndOfTwoAsSmallTheLaterOne() {
        val parts = listOf(part(0.0, 0.0, 400.0, 300.0), part(10.0, 10.0, 50.0, 20.0), part(12.0, 10.0, 20.0, 50.0), part(200.0, 200.0, 10.0, 10.0))
        assertEquals(2, PagePoints.partAt(parts, 15.0, 15.0))
        assertEquals(1, PagePoints.partAt(parts, 50.0, 20.0))
        assertEquals(0, PagePoints.partAt(parts, 300.0, 20.0))
        assertNull(PagePoints.partAt(parts, 401.0, 20.0))
    }

    @Test fun anAreaStaysInsideThePageWhicheverWayItIsDragged() {
        assertEquals(PageArea(100.0, 0.0, 300.0, 50.0), PagePoints.areaOf(500.0, 50.0, 100.0, -20.0, page()))
        assertEquals(PageArea(0.0, 0.0, 32.0, 27.0), PagePoints.around(PageArea(5.0, 5.0, 15.0, 10.0), page()))
    }

    @Test fun aPartIsNamedByItsKindAndItsLabel() {
        assertEquals("Button “Pay”", PagePoints.nameOf(part(0.0, 0.0, 1.0, 1.0, "button", "Pay")))
        assertEquals("Section", PagePoints.nameOf(part(0.0, 0.0, 1.0, 1.0, "section")))
        assertEquals("Part “x”", PagePoints.nameOf(part(0.0, 0.0, 1.0, 1.0, "something-new", "x")))
        assertEquals("Marked area", PagePoints.nameOf(null))
    }

    @Test fun everyLineOfThePageIsMarkedAsThePages() {
        val file = PagePoints.wordsFile(page(), part(10.0, 20.0, 30.4, 40.6, "button", "Pay"), PageArea(10.0, 20.0, 30.4, 40.6), PartWords("Pay\r\nnow\u2028please", "main > form"))
        assertEquals(listOf("Where: 30 by 41 at 10, 20, in a view of 400 by 300", "Page:", "> Shop", "Address:", "> https://example.com/shop", "Part:", "> button Pay",
            "Place in the page:", "> main > form", "Its words:", "> Pay", "> now", "> please", ""), file.lines().drop(3))
        assertTrue(PagePoints.wordsFile(page(), null, PageArea(0.0, 0.0, 9.0, 9.0), PartWords("", "")).endsWith("Part:\n> an area\nIts words:\n> (none)\n"))
    }

    @Test fun aDeviceIsTurnedByItsSides() {
        assertEquals(PageDevice(PageDevice.Kind.phone, 844, 390), PageDevice.of(PageDevice.Kind.phone).turned)
        assertEquals(PageDevice(PageDevice.Kind.tablet, 820, 1180), PageDevice.of(PageDevice.Kind.tablet))
    }
}
