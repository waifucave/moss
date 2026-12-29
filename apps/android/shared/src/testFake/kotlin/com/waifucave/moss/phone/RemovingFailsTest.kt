package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.model.PairedComputer
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.vm.SettingsModel
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Forgetting a computer can fail on the phone (its secure store, the next computer's link): the person reads it and nothing is gone. */
class RemovingFailsTest {
    private val fake = FakeEngineClient(Scenario.multiHost)
    private val client = object : EngineClient by fake {
        override suspend fun removeHost(id: String): PairedComputer? = throw IllegalStateException("the store can't be read")
        override suspend fun unpair(): Unit = throw IllegalStateException("the store can't be read")
    }

    @Test fun aRemovalThatFailsIsSaidAndKeepsTheComputer() = runTest {
        val model = SettingsModel(client, "1", PhoneApp.moss)
        model.load()
        val hosts = model.hosts
        model.requestRemoveHost(hosts.first())
        assertNull(model.confirmRemoveHost())
        assertEquals("Couldn't remove this environment. Try again.", model.hostError)
        assertEquals(hosts.map { it.id }, model.hosts.map { it.id })
    }

    @Test fun anUnpairingThatFailsIsSaidAndKeepsTheComputer() = runTest {
        val model = SettingsModel(client, "1", PhoneApp.moss)
        model.load()
        val before = model.computer
        model.confirmingUnpair = true
        model.unpair()
        assertEquals("Couldn't remove this environment. Try again.", model.hostError)
        assertEquals(before, model.computer)
        assertEquals(false, model.confirmingUnpair)
    }
}
