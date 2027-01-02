package com.waifucave.moss.phone.engine

import org.junit.Assert.assertEquals
import org.junit.Test

/** Which notifications in the tray are over once the engine says what still waits. */
class PushOverTest {
    private fun tag(host: String, about: String) = "moss-alert\n$host\n$about"

    @Test fun onlyWhatStillWaitsKeepsItsNotificationsAndAnotherEnvironmentsStay() {
        val tray = listOf(tag("one", "luna"), tag("one", "alpha"), tag("one", "alpha"), tag("one", "s_1"), tag("two", "alpha"), null, "keep")
        assertEquals(listOf(tag("one", "alpha"), tag("one", "s_1")), PhonePush.over(tray, "one", listOf("luna")))
        assertEquals(listOf(tag("one", "luna"), tag("one", "alpha"), tag("one", "s_1")), PhonePush.over(tray, "one", emptyList()))
        assertEquals(emptyList<String>(), PhonePush.over(tray, "one", listOf("luna", "alpha", "s_1")))
    }

    @Test fun aCardOfNoChatGoesByItsOwnName() {
        assertEquals("card:card_1", PhonePush.about("", "", "card_1"))
        assertEquals("luna", PhonePush.about("luna", "b_luna", ""))
        val tray = listOf(tag("one", "card:card_1"))
        assertEquals(emptyList<String>(), PhonePush.over(tray, "one", listOf("card:card_1")))
        assertEquals(tray, PhonePush.over(tray, "one", listOf("luna")))
    }

    @Test fun aBotsNextNotificationTakesThePlaceOfItsLast() {
        assertEquals(PhonePush.place("luna", 7), PhonePush.place("luna", 8))
        assertEquals(listOf(7, 8), listOf(PhonePush.place("", 7), PhonePush.place("", 8)))
    }
}
