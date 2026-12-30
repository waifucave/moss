package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.model.PairedComputer
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.vm.SettingsModel
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.assertNull
import org.junit.Test

/** Forgetting a computer can fail on the phone (its secure store, the next computer's link): the person reads it and nothing is gone. */
class RemovingFailsTest {
    private val fake = FakeEngineClient(Scenario.multiHost)
    private val client = object : EngineClient by fake {
        override suspend fun removeHost(id: String): PairedComputer? = throw IllegalStateException("the store can't be read")
        override suspend fun unpair(pressed: String?): Unit = throw IllegalStateException("the store can't be read")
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

    /** The computer is forgotten and another is in use, and only then does the phone fail (its index, the next link). */
    private val failsAfterwards = object : EngineClient by fake {
        override suspend fun removeHost(id: String): PairedComputer? { fake.removeHost(id); throw IllegalStateException("the store can't be read") }
        override suspend fun unpair(pressed: String?) { fake.unpair(pressed); throw IllegalStateException("the store can't be read") }
    }

    @Test fun anUnpairingThatFailsAfterTheComputerWentIsShownAsItIs() = runTest {
        val model = SettingsModel(failsAfterwards, "1", PhoneApp.moss)
        model.load()
        val pressed = model.computer!!.id
        model.confirmingUnpair = true
        assertTrue(model.unpair())
        assertEquals(null, model.hostError)
        val left = fake.hosts()
        assertTrue(left.none { it.id == pressed })
        assertEquals(left.first { it.isActive }.id, model.computer!!.id)
        assertEquals(left.map { it.id }, model.hosts.map { it.id })
    }

    @Test fun aRemovalThatFailsAfterTheComputerWentGoesOnWithTheNext() = runTest {
        val model = SettingsModel(failsAfterwards, "1", PhoneApp.moss)
        model.load()
        val pressed = model.hosts.first { it.isActive }
        model.requestRemoveHost(pressed)
        val result = model.confirmRemoveHost()
        assertNotNull(result)
        assertTrue(result!!.switched)
        assertEquals(fake.hosts().first { it.isActive }.id, result.nextActive?.id)
        assertEquals(null, model.hostError)
    }

    @Test fun anUnpairingNeverTakesAnotherComputerThanTheOnePressed() = runTest {
        val model = SettingsModel(fake, "1", PhoneApp.moss)
        model.load()
        model.confirmingUnpair = true
        // The one on the screen goes while the question stands, and the other is in use.
        fake.removeHost(model.computer!!.id)
        val other = fake.hosts().single().id
        model.unpair()
        assertEquals(listOf(other), fake.hosts().map { it.id })
    }

    @Test fun anUnpairingWithAnotherInUseByThenTakesNothingAndSaysSo() = runTest {
        val model = SettingsModel(fake, "1", PhoneApp.moss)
        model.load()
        model.confirmingUnpair = true
        val both = fake.hosts().map { it.id }
        fake.selectHost(fake.hosts().first { !it.isActive }.id)
        assertEquals(false, model.unpair())
        assertEquals(both, fake.hosts().map { it.id })
        assertEquals("The environment in use changed, so nothing was removed.", model.hostError)
    }

    @Test fun anUnpairingWhereTheEnvironmentCannotBeReadTakesNothingAndSaysSo() = runTest {
        val unread = object : EngineClient by fake { override suspend fun pairedComputer(): PairedComputer? = throw IllegalStateException("the store can't be read") }
        val model = SettingsModel(unread, "1", PhoneApp.moss)
        model.load()
        val before = fake.hosts().map { it.id }
        model.confirmingUnpair = true
        assertEquals(false, model.unpair(model.computer?.id))
        assertEquals("Couldn't remove this environment. Try again.", model.hostError)
        assertTrue(model.unpairFailed)
        assertEquals(before, fake.hosts().map { it.id })
    }
}
