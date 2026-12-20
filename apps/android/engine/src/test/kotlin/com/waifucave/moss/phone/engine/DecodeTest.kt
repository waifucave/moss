package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.drawable
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the Android side still reads from engine JSON (a card to draw, the device list), against the protocol's fixtures. */
class DecodeTest {
    @Test fun transientSessionLinksNeedTwoDistinctSessionEndpoints() {
        val event = fixture("session_link")
        assertEquals(EngineEvent.SessionLink("s_code_1", "s_code_2"), Decode.sessionLink(event))
        assertNull(Decode.sessionLink(Decode.parse("""{"type":"session_link","from":{"end":"user"},"to":{"session":"s2"},"link":"message"}""")))
        assertNull(Decode.sessionLink(Decode.parse("""{"type":"session_link","from":{"end":"session","session":7},"to":{"session":"s2"},"link":"spawn"}""")))
    }

    @Test fun theActivityFeedMapsOnlyKnownBotStates() {
        val row = fixture("activity_changed")["activity"]
        assertEquals("working", Decode.activity(row)?.mood?.name)
        assertNull(Decode.activity(Decode.parse("""{"subject":{"kind":"sessions","id":"a"},"state":"working","since":0}""")))
        assertNull(Decode.activity(Decode.parse("""{"subject":{"kind":"bots","id":"a"},"state":"future","since":0}""")))
    }

    private fun fixture(name: String) = Decode.parse(File("../../../packages/protocol/generated/moss/fixtures/$name.json").readText())!!

    @Test
    fun aCardFromTheFixtureDecodesWhole() {
        val card = fixture("card_requested")["card"]!!
        val c = Decode.card(card.toString(), "h")!!
        assertEquals("card_0a1b2c3d", c.id)
        assertEquals("alpha", c.bot)
        assertEquals("s_alpha", c.session)
        assertEquals("h", c.hash)
        assertEquals(listOf("allow_once", "allow_always", "deny"), c.options.map { it.id })
        assertEquals("Always allow", c.options[1].label)
        assertTrue(c.options[1].rememberAlways)
        assertEquals(SealedValue.Code("rm -rf build/", "sh"), c.fields["command"])
        assertEquals("Run a command?", c.title)
        assertEquals(1781270600000L, c.expiresAt)
    }

    @Test
    fun aCardThatNeverExpiresReadsAsNever() {
        val json = """{"id":"card_123456","kind":"change","computer":null,"origin":"user","issuedAt":1,"expiresAt":null,"hash":"x","fields":{"title":{"type":"text","text":"T"}},"options":[{"id":"approve","kind":"approve","label":"Approve"}]}"""
        assertEquals(Long.MAX_VALUE, Decode.card(json, "x")!!.expiresAt)
    }

    @Test
    fun aCardWithAFieldThePhoneCantDrawIsShownWithoutButtonsAndAnUnreadableOptionDropsIt() {
        val field = """{"id":"card_123456","kind":"tool","issuedAt":1,"fields":{"title":{"type":"hologram"}},"options":[{"id":"a","kind":"approve","label":"A"}]}"""
        val kept = Decode.card(field, "x")!!
        assertEquals(SealedValue.Unsupported, kept.fields["title"])
        assertTrue(!kept.drawable())
        val unnamed = """{"id":"card_123456","kind":"tool","issuedAt":1,"fields":{"newfield":{"type":"text","text":"t"}},"options":[{"id":"a","kind":"approve","label":"A"}]}"""
        assertTrue(!Decode.card(unnamed, "x")!!.drawable())
        val option = """{"id":"card_123456","kind":"tool","issuedAt":1,"fields":{},"options":[{"id":"a","kind":"maybe","label":"A"}]}"""
        assertNull(Decode.card(option, "x"))
        assertNull(Decode.card("not json", "x"))
    }

    @Test
    fun everyStringOfACardGoesThroughTheCleaner() {
        val card = fixture("card_requested")["card"]!!
        val c = Decode.card(card.toString(), "h") { "[$it]" }!!
        assertEquals("[Run a command?]", c.title)
        assertEquals(SealedValue.Code("[rm -rf build/]", "[sh]"), c.fields["command"])
        assertEquals("[Allow]", c.options[0].label)
        assertEquals("card_0a1b2c3d", c.id)
    }

    @Test
    fun devicesSayWhichAppEachPhoneIs() {
        val d = Decode.devices(Decode.parse("""{"devices":[{"id":"a","name":"Studio","kind":"desktop"},{"id":"b","name":"Pixel","kind":"phone","app":"code"},{"id":"c","kind":"phone","app":"other"},{"name":"no id"}]}"""))
        assertEquals(listOf(Decode.Device("a", "Studio", false, null), Decode.Device("b", "Pixel", true, PhoneApp.code), Decode.Device("c", "c", true, null)), d)
    }

    @Test
    fun picturesAreNamedByTheirBytes() {
        assertEquals("image/png", CoreEngineClient.mediaType(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D)))
        assertEquals("image/jpeg", CoreEngineClient.mediaType(byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0)))
    }

    @Test
    fun childrenAreReadAndAnUnreadableCardIsShownForTheComputer() {
        val withChildren = """{"id":"card_123456","kind":"plugin-ok","issuedAt":1,"fields":{"title":{"type":"text","text":"T"}},"options":[{"id":"a","kind":"approve","label":"A"}],"children":[{"id":"c1","label":"Child","checked":true},{"id":"c2","label":{"fr":"Deux","en":"Two"},"checked":false}]}"""
        val c = Decode.card(withChildren, "h")!!
        assertEquals(listOf(CardChild("c1", "Child", true), CardChild("c2", "Two", false)), c.children)
        assertEquals(setOf("c1"), c.checkedByDefault)
        assertTrue(c.drawable())
        // A checkbox that can't be read drops the card (shown as one for the computer), never a box fewer.
        val broken = withChildren.replace(""""checked":false""", """"checked":"no"""")
        assertNull(Decode.card(broken, "h"))
        val u = Decode.unreadable("card_123456", "h", "luna", null)
        assertTrue(!u.drawable())
        assertTrue(u.options.isEmpty())
    }
}
