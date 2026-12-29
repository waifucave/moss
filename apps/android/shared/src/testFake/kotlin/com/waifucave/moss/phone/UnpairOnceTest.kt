package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.vm.SettingsModel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

/** One press of Unpair takes the one environment it was pressed on, however often it is pressed. */
class UnpairOnceTest {
    private val fake = FakeEngineClient(Scenario.multiHost)

    @Test fun aSecondPressBeforeTheFirstIsDoneTakesNothingMore() = runTest {
        val slow = object : EngineClient by fake { override suspend fun unpair(pressed: String?) { delay(100); fake.unpair(pressed) } }
        val model = SettingsModel(slow, "1", PhoneApp.moss)
        model.load()
        val pressed = model.computer!!.id
        val other = fake.hosts().single { it.id != pressed }.id
        val first = launch { model.unpair(pressed) }
        val second = launch { model.unpair(pressed) }
        first.join(); second.join()
        assertEquals(listOf(other), fake.hosts().map { it.id })
    }

    @Test fun anUnpairingOfAnEnvironmentAlreadyGoneTakesNoOther() = runTest {
        val pressed = fake.hosts().first { it.isActive }.id
        fake.unpair(pressed)
        val left = fake.hosts().map { it.id }
        fake.unpair(pressed)
        assertEquals(left, fake.hosts().map { it.id })
    }
}
