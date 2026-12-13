package com.waifucave.moss.phone

import com.waifucave.moss.phone.ui.openui.VisualLinks
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.json.JSONArray
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

/** The one link rule on every surface: the desktop's `safeLink`, `targetOf` and `wordsShowTarget`. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class VisualLinksTest {
    private fun casesFile(): File {
        var dir: File? = File(System.getProperty("user.dir")!!).absoluteFile
        while (dir != null) {
            val f = File(dir, "plugins/moss/plugins/conversation/link-cases.json")
            if (f.isFile) return f
            dir = dir.parentFile
        }
        error("link-cases.json was not found above ${System.getProperty("user.dir")}")
    }

    /** Every row of the shared table (link-cases.json, the desktop's own outcomes): the same answer, or a refusal where the row says `phonesStricter`. */
    @Test fun theSharedTableOfLinkCases() {
        val rows = JSONArray(casesFile().readText())
        assertTrue("the table is not empty", rows.length() > 50)
        var stricter = 0
        for (i in 0 until rows.length()) {
            val row = rows.getJSONObject(i)
            val href = row.getString("href")
            val words = row.getString("words")
            val opens = row.getBoolean("opens")
            val allowedStricter = row.optBoolean("phonesStricter", false)
            val link = VisualLinks.safe(href)
            if (!opens) { assertNull("$href is refused", link); continue }
            if (link == null) {
                assertTrue("$href opens on the desktop and is refused here, so its row must say phonesStricter", allowedStricter)
                stricter++
                continue
            }
            val target = VisualLinks.targetOf(link)
            assertEquals("$href target", if (row.isNull("target")) null else row.getString("target"), target)
            assertEquals("$href with the words \"$words\" shows its target", row.getBoolean("showsTarget"), VisualLinks.wordsShowTarget(words, link))
        }
        println("VISUAL link cases: ${rows.length()} rows, $stricter refused as phonesStricter")
    }

    @Test fun httpHttpsAndMailtoOpen() {
        assertEquals("https://example.com/coast", VisualLinks.safe("https://example.com/coast"))
        assertEquals("http://example.com", VisualLinks.safe("http://example.com"))
        assertEquals("mailto:a@b.co", VisualLinks.safe("mailto:a@b.co"))
        // The scheme comes back in lower case and the rest as written.
        assertEquals("https://Example.com/A", VisualLinks.safe("HtTpS://Example.com/A"))
        assertEquals("mailto:a@b.co", VisualLinks.safe("MAILTO:a@b.co"))
        assertEquals("https://example.com", VisualLinks.safe("  https://example.com  "))
    }

    @Test fun everythingElseIsRefused() {
        val refused = listOf(
            "javascript:alert(1)", "JaVaScRiPt:alert(1)", "file:///etc/hosts", "ftp://example.com/x", "data:text/html,x", "intent://x",
            "relative/path", "/x", "//host/x", "https://", "https:", "https:x", "http:/x", "https:///x", "http:coast", "http://", "mailto:",
            "https://:80/", "https://@/x", "https://exa mple.com", "https://evil.com\\@good.com", "https://example.com:99999/", "https://example.com:80a/",
            "", "   ", "not a link",
        )
        for (bad in refused) assertNull("$bad is refused", VisualLinks.safe(bad))
        assertNull(VisualLinks.safe(null))
    }

    @Test fun aWebLinkShowsItsHostAndAMailLinkItsAddress() {
        assertEquals("example.com", VisualLinks.targetOf("https://example.com/coast"))
        assertEquals("example.org", VisualLinks.targetOf("http://example.org"))
        assertEquals("a@b.co", VisualLinks.targetOf("mailto:a@b.co"))
        assertEquals("a@b.co", VisualLinks.targetOf("mailto:a@b.co?subject=Hi"))
        assertEquals("a b@c.de", VisualLinks.targetOf("mailto:a%20b@c.de"))
        assertEquals("a+b@c.de", VisualLinks.targetOf("mailto:a+b@c.de"))
        // The host after a user@ is the real one, in lower case.
        assertEquals("evil.example", VisualLinks.targetOf("https://bank.com@Evil.Example/x"))
        assertNull(VisualLinks.targetOf("javascript:alert(1)"))
    }

    @Test fun aPortIsShownAndTheDefaultPortIsNot() {
        assertEquals("example.com:8080", VisualLinks.targetOf("https://example.com:8080/x"))
        assertEquals("example.com", VisualLinks.targetOf("https://example.com:443/x"))
        assertEquals("example.com", VisualLinks.targetOf("http://example.com:80/x"))
        assertEquals("example.com:80", VisualLinks.targetOf("https://example.com:80/x"))
        assertEquals("example.com:443", VisualLinks.targetOf("http://example.com:443/x"))
        assertEquals("example.com", VisualLinks.targetOf("https://example.com:/x"))
    }

    @Test fun anInternationalHostIsShownInItsAsciiForm() {
        assertEquals("xn--bcher-kva.example", VisualLinks.targetOf("https://bücher.example/x"))
        assertEquals("xn--bcher-kva.example:8443", VisualLinks.targetOf("https://Bücher.example:8443/x"))
    }

    @Test fun anIpv6HostKeepsItsBrackets() {
        assertEquals("[::1]", VisualLinks.targetOf("https://[::1]/x"))
        assertEquals("[::1]:8080", VisualLinks.targetOf("http://[::1]:8080/x"))
        assertEquals("[2001:db8::1]", VisualLinks.targetOf("https://[2001:DB8::1]:443/"))
        assertNull(VisualLinks.safe("https://[::1/x"))
    }

    @Test fun wordsThatSayTheTargetNeedNoHostBesideThem() {
        assertTrue(VisualLinks.wordsShowTarget("https://example.com/a", "https://example.com/a"))
        assertTrue(VisualLinks.wordsShowTarget("example.com", "https://example.com/a"))
        assertTrue(VisualLinks.wordsShowTarget("Example.com", "https://example.com/a"))
        assertTrue(VisualLinks.wordsShowTarget("a@b.co", "mailto:a@b.co"))
        assertFalse(VisualLinks.wordsShowTarget("Docs", "https://example.com/a"))
        assertFalse(VisualLinks.wordsShowTarget("https://bank.com", "https://evil.example/login"))
        assertFalse(VisualLinks.wordsShowTarget("", "https://example.com/a"))
    }

    @Test fun aPressOpensOnlyTheFirstLinkTheRuleAllows() {
        assertEquals("https://example.com/b", VisualLinks.firstOpenable(listOf("javascript:x", "file:///x", "https://example.com/b", "https://example.com/c")))
        assertNull(VisualLinks.firstOpenable(listOf("javascript:x", "ftp://x")))
    }
}
