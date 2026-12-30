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
}
