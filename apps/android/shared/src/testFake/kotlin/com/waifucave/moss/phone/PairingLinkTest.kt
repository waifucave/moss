package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.PairingLinkInbox
import com.waifucave.moss.phone.vm.PairingModel
import com.waifucave.moss.phone.vm.message
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

/**
 * The pairing link the computer's QR carries (`https://moss.waifucave.com/pair/moss#<code>`), read for each phone app: the
 * same code reaches the engine as a scan of the raw code gives, the other app's link is told to open there, and anything else
 * that looks like a web address never pairs. The iPhone's `PairingLinkTests`, row for row. Text in, verdict out: no camera,
 * no keystore, no network.
 */
class PairingLinkTest {
    /** What an older computer's QR holds, and what the new link carries after the #. */
    private val raw = "clover-pair:1:AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5Ojs8PT4_QA"
    private fun link(app: String, code: String) = "https://moss.waifucave.com/pair/$app#$code"
    private fun fake() = FakeEngineClient(Scenario.unpaired)

    // ---- Reading

    @Test fun theLinkForItsOwnAppGivesTheCodeExactly() {
        assertEquals(PairingInput.Code(raw), PairingLink.resolve(link("moss", raw), PhoneApp.moss))
        assertEquals(PairingInput.Code(raw), PairingLink.resolve(link("code", raw), PhoneApp.code))
        // A trailing slash (the site serves /pair/moss/), a capital in the host and a space around the text change nothing.
        assertEquals(PairingInput.Code(raw), PairingLink.resolve("https://moss.waifucave.com/pair/moss/#$raw", PhoneApp.moss))
        assertEquals(PairingInput.Code(raw), PairingLink.resolve("HTTPS://MOSS.Waifucave.com/pair/moss#$raw", PhoneApp.moss))
        assertEquals(PairingInput.Code(raw), PairingLink.resolve("  ${link("moss", raw)}\n", PhoneApp.moss))
    }

    @Test fun theOtherAppsLinkIsToldToOpenThere() {
        assertEquals(PairingInput.OtherApp(PhoneApp.code), PairingLink.resolve(link("code", raw), PhoneApp.moss))
        assertEquals(PairingInput.OtherApp(PhoneApp.moss), PairingLink.resolve(link("moss", raw), PhoneApp.code))
    }

    @Test fun aRawCodeFromAnOlderComputerStillReadsAsItIs() {
        assertEquals(PairingInput.Code(raw), PairingLink.resolve(raw, PhoneApp.moss))
        assertEquals(PairingInput.Code(raw), PairingLink.resolve(raw, PhoneApp.code))
        assertEquals(PairingInput.Code(raw), PairingLink.resolve("  $raw\n", PhoneApp.moss))
        assertEquals(PairingLink.resolve(raw, PhoneApp.moss), PairingLink.resolve(link("moss", raw), PhoneApp.moss))
    }

    @Test fun aWrongHostOrPathAMissingOrGarbledCodeIsUnreadable() {
        val refused = listOf(
            "https://example.com/pair/moss#$raw",                      // another host
            "https://moss.waifucave.com.example.com/pair/moss#$raw",   // its name inside another host
            "https://evil.example/moss.waifucave.com/pair/moss#$raw",
            "https://user@moss.waifucave.com/pair/moss#$raw",          // a login in front of the host
            "https://moss.waifucave.com:8443/pair/moss#$raw",          // a port
            "http://moss.waifucave.com/pair/moss#$raw",                // not https
            "https://moss.waifucave.com/pair/mossy#$raw",              // another path
            "https://moss.waifucave.com/pair/#$raw",
            "https://moss.waifucave.com/pair/moss/extra#$raw",
            "https://moss.waifucave.com/#$raw",
            "https://moss.waifucave.com/pair/moss?x=1#$raw",           // a query
            "https://moss.waifucave.com/pair/moss",                    // no code at all
            "https://moss.waifucave.com/pair/moss#",                   // an empty one
            "https://moss.waifucave.com/pair/moss#%20$raw",            // an escape
            "https://moss.waifucave.com/pair/moss#clover pair",        // a space
            "https://moss.waifucave.com/pair/moss#<script>1</script>",
            "https://moss.waifucave.com/pair/moss#" + "A".repeat(9000), // longer than any code
        )
        for (text in refused) {
            assertEquals(text, PairingInput.Unreadable, PairingLink.resolve(text, PhoneApp.moss))
            assertEquals(text, PairingInput.Unreadable, PairingLink.resolve(text.replace("/pair/moss", "/pair/code"), PhoneApp.code))
        }
    }

    @Test fun onlyAViewIntentsAddressIsALink() {
        val address = link("moss", raw)
        assertEquals(address, PairingLink.fromIntent("android.intent.action.VIEW", address))
        assertNull(PairingLink.fromIntent("android.intent.action.MAIN", address))
        assertNull(PairingLink.fromIntent("android.intent.action.SEND", address))
        assertNull(PairingLink.fromIntent(null, address))
        assertNull(PairingLink.fromIntent("android.intent.action.VIEW", null))
        // The newest link waits; a missing one changes nothing.
        val inbox = PairingLinkInbox()
        inbox.offer(address)
        inbox.offer(null)
        assertEquals(address, inbox.pending)
        inbox.offer(link("code", raw))
        assertEquals(link("code", raw), inbox.pending)
    }

    // ---- Through the same flow as a scan

    @Test fun anOwnLinkOpensTheSameConfirmationAScanDoes() = runTest {
        val scan = PairingModel(fake(), PhoneApp.moss)
        scan.scanned("moss-pair:abc")
        val opened = PairingModel(fake(), PhoneApp.moss)
        opened.opened("https://moss.waifucave.com/pair/moss#moss-pair:abc")
        val a = scan.step as PairingModel.Step.Confirming
        val b = opened.step as PairingModel.Step.Confirming
        assertEquals(a.proposal, b.proposal)
        assertEquals(4, b.proposal.words.size)
        // And the in-app scanner and the paste field read the link the same way (the new QR is the link).
        val scanned = PairingModel(fake(), PhoneApp.code)
        scanned.scanned("https://moss.waifucave.com/pair/code#moss-pair:abc")
        assertTrue(scanned.step is PairingModel.Step.Confirming)
        opened.confirm()
        assertEquals(PairingModel.Step.Paired(PairedComputer("Studio", "Phone")), opened.step)
    }

    @Test fun theOtherAppsLinkNeverPairsAndSaysWhereToOpenIt() = runTest {
        val c = fake()
        val moss = PairingModel(c, PhoneApp.moss)
        moss.opened("https://moss.waifucave.com/pair/code#moss-pair:abc")
        assertEquals(PairingModel.Step.Failed(PairingError.openInMossCode), moss.step)
        assertTrue(PairingError.openInMossCode.message.contains("Open MOSS Code"))
        val code = PairingModel(c, PhoneApp.code)
        code.scanned("https://moss.waifucave.com/pair/moss#moss-pair:abc")
        assertEquals(PairingModel.Step.Failed(PairingError.openInMoss), code.step)
        assertTrue(PairingError.openInMoss.message.contains("Open MOSS on this phone"))
        assertNull(c.pairedComputer())
    }

    @Test fun aBadLinkGivesTheExistingErrorAndNeverPairs() = runTest {
        val c = fake()
        for (text in listOf("https://example.com/pair/moss#moss-pair:abc", "https://moss.waifucave.com/pair/moss", "https://moss.waifucave.com/pair/moss#%00", "https://moss.waifucave.com/pair/moss#abc")) {
            val m = PairingModel(c, PhoneApp.moss)
            m.opened(text)
            assertEquals(text, PairingModel.Step.Failed(PairingError.unreadableCode), m.step)
        }
        assertEquals("That isn't a MOSS pairing code. Scan the code your computer shows.", PairingError.unreadableCode.message)
        assertNull(c.pairedComputer())
    }

    @Test fun aRawCodeStillPairsFromTheScannerAndThePasteField() = runTest {
        val m = PairingModel(fake(), PhoneApp.moss)
        m.scanned("moss-pair:abc")
        assertTrue(m.step is PairingModel.Step.Confirming)
    }

    @Test fun aLinkDoesNotInterruptWordsOnScreenButReplacesAFailedTry() = runTest {
        val m = PairingModel(fake(), PhoneApp.moss)
        m.opened("https://moss.waifucave.com/pair/moss#moss-pair:one")
        val first = m.step as PairingModel.Step.Confirming
        m.opened("https://moss.waifucave.com/pair/code#moss-pair:two")
        assertEquals(first, m.step)
        m.cancel()
        m.opened("https://example.com")
        assertEquals(PairingModel.Step.Failed(PairingError.unreadableCode), m.step)
        m.opened("https://moss.waifucave.com/pair/moss#moss-pair:three")
        assertTrue(m.step is PairingModel.Step.Confirming)
    }
}
