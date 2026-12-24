package com.waifucave.moss.phone

import android.content.Context
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.LocalNow
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.SettingsScreen
import com.waifucave.moss.phone.vm.*
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Multi-host on Android: two hosts kept strictly apart (never merged), switching in Settings, adding a host,
 * removing active and inactive hosts, per-host drafts/pins/bar isolation, and independent reachability states.
 */
class HostsTest {
    @Test fun twoHostsAreKeptStrictlyApartAndSwitchCleanly() = runTest {
        val c = FakeEngineClient(Scenario.multiHost)
        val settings = SettingsModel(c, "1.0 (1)", PhoneApp.moss)
        val drafts = HostDraftStore()
        settings.load()

        assertEquals(listOf("Studio", "Workstation"), settings.hosts.map { it.name })
        assertEquals("default", settings.hosts.first { it.isActive }.id)
        assertTrue(c.bots().any { it.id == "alpha" })
        assertFalse(c.bots().any { it.id == "cedar" })
        assertEquals("0.9.4", settings.entry("account.version")?.value?.displayText)

        // Draft on Studio stays with Studio
        val studioBot = c.bots().first { it.id == "alpha" }
        val studioConv = ConversationModel(ConversationModel.Source.OfBot(studioBot), c, hostID = "default", draftStore = drafts)
        studioConv.draft = "draft for Studio"

        // Switch to Workstation: completely separate bots, sessions, settings, and drafts
        val switched = settings.switchHost(SampleData.secondHostId)
        assertEquals("Workstation", switched?.name)
        assertEquals(SampleData.secondHostId, settings.hosts.first { it.isActive }.id)
        assertTrue(c.bots().any { it.id == "cedar" })
        assertFalse(c.bots().any { it.id == "alpha" })
        assertTrue(c.sessions().any { it.id == "w1" })
        assertFalse(c.sessions().any { it.id == "c1" })
        assertEquals("0.9.5", settings.entry("account.version")?.value?.displayText)

        val workBot = c.bots().first { it.id == "cedar" }
        val workConv = ConversationModel(ConversationModel.Source.OfBot(workBot), c, hostID = SampleData.secondHostId, draftStore = drafts)
        assertEquals("", workConv.draft)
        workConv.draft = "draft for Workstation"

        // Switch back to Studio: Studio's draft is still intact, Workstation's is separate
        settings.switchHost("default")
        val studioConvAgain = ConversationModel(ConversationModel.Source.OfBot(studioBot), c, hostID = "default", draftStore = drafts)
        assertEquals("draft for Studio", studioConvAgain.draft)
        assertEquals("draft for Workstation", drafts.draft(SampleData.secondHostId, workBot.mainSession))
    }

    @Test fun addHostDoesNotTouchExistingHostAndRemoveWorksForInactiveAndActive() = runTest {
        val c = FakeEngineClient(Scenario.idle)
        val settings = SettingsModel(c, "1.0 (1)", PhoneApp.moss)
        settings.load()
        assertEquals(1, settings.hosts.size)

        // Add a second host via the pairing model
        val add = settings.pairingModelForAddHost()
        add.scanned("moss-pair:lab")
        assertTrue(add.step is PairingModel.Step.Confirming)
        add.confirm()
        val paired = (add.step as PairingModel.Step.Paired).computer
        settings.hostAdded(paired)

        assertEquals(2, settings.hosts.size)
        assertEquals(listOf("Studio", "Lab"), settings.hosts.map { it.name })
        assertEquals(paired.id, settings.hosts.first { it.isActive }.id)

        // Remove the inactive host (Studio): Lab stays active
        val studio = settings.hosts.first { it.name == "Studio" }
        settings.requestRemoveHost(studio)
        val resInactive = settings.confirmRemoveHost()!!
        assertFalse(resInactive.switched)
        assertEquals(paired.id, resInactive.nextActive?.id)
        assertEquals(listOf("Lab"), settings.hosts.map { it.name })

        // Add another host so we can test removing the active one switches to the remaining host
        val add2 = settings.pairingModelForAddHost()
        add2.scanned("moss-pair:office")
        add2.confirm()
        val office = (add2.step as PairingModel.Step.Paired).computer
        settings.hostAdded(office)
        assertEquals(2, settings.hosts.size)

        // Remove the active host (Office): switches back to Lab
        val activeOffice = settings.hosts.first { it.isActive }
        settings.requestRemoveHost(activeOffice)
        val resActive = settings.confirmRemoveHost()!!
        assertTrue(resActive.switched)
        assertEquals("Lab", resActive.nextActive?.name)
        assertEquals(listOf("Lab"), settings.hosts.map { it.name })

        // Remove the last remaining host: goes unpaired
        val last = settings.hosts.single()
        settings.requestRemoveHost(last)
        val resLast = settings.confirmRemoveHost()!!
        assertTrue(resLast.switched)
        assertNull(resLast.nextActive)
        assertNull(c.pairedComputer())
        assertTrue(settings.hosts.isEmpty())
    }

    @Test fun oneUnreachableHostDoesNotAffectTheOther() = runTest {
        val c = FakeEngineClient(Scenario.multiHost)
        val settings = SettingsModel(c, "1.0 (1)", PhoneApp.moss)
        c.setHostConnection(SampleData.secondHostId, ConnectionState.Unreachable(SampleData.now - 3_600_000))

        // Studio is still reachable and connected
        settings.load()
        assertEquals("Connected now", settings.lastSeenText(SampleData.now))
        assertTrue(c.bots().isNotEmpty())

        // Switch to Workstation: shows unreachable without affecting Studio
        settings.switchHost(SampleData.secondHostId)
        assertEquals("Last seen 1 hour ago", settings.lastSeenText(SampleData.now))

        // Switch back to Studio: still connected
        settings.switchHost("default")
        assertEquals("Connected now", settings.lastSeenText(SampleData.now))
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class HostsUiAndStoresTest {
    /** One pairing brought every environment, so the phone leaves them all: asked on the environment's own card, or by the phone when none answers. */
    @Test fun aPhoneWithAllEnvironmentsByOnePairingLeavesThemTogether() = runTest {
        val c = FakeEngineClient(Scenario.joinedHosts)
        val settings = SettingsModel(c, "1.0 (1)", PhoneApp.moss)
        settings.load()
        assertEquals(listOf("Studio" to true, "Workstation" to true), settings.hosts.map { it.name to it.joined })
        assertTrue(settings.leavesAll)
        settings.leave()
        assertFalse(settings.confirmingUnpair)
        assertEquals("device.leave", c.hostCalls.last().first)
        // Nothing answers: the phone asks, and forgets both.
        c.setHostConnection("default", ConnectionState.Unreachable(null))
        settings.load()
        settings.leave()
        assertTrue(settings.confirmingUnpair)
        settings.unpair()
        assertTrue(settings.hosts.isEmpty())
        assertNull(settings.computer)
        // Paired one by one, each is still forgotten by itself.
        assertFalse(SettingsModel(FakeEngineClient(Scenario.multiHost), "1.0 (1)", PhoneApp.moss).also { it.load() }.leavesAll)
    }

    @Test fun recentConversationsBelongToOneAppAndHost() {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        fun store(app: String, host: String) = com.waifucave.moss.phone.ui.RecentConversation(ctx, app, host, true)
        store("bots", "studio").id = "alpha"
        store("bots", "travel").id = "juniper"
        store("code", "studio").id = "c1"
        assertEquals("alpha", store("bots", "studio").id)
        assertEquals("juniper", store("bots", "travel").id)
        assertEquals("c1", store("code", "studio").id)
        store("bots", "studio").id = null
        assertNull(store("bots", "studio").id)
        assertEquals("c1", store("code", "studio").id)
    }
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun pinsAndTabBarStayIsolatedPerHostInPrefs() {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        PrefsPinStore.clearAll(ctx)
        PrefsBarStore.clearEveryHost(ctx)

        val pinsA = PrefsPinStore(ctx, "default")
        val pinsB = PrefsPinStore(ctx, "host_workstation")
        pinsA.pinned = listOf("alpha", "luna")
        pinsB.pinned = listOf("cedar")
        assertEquals(listOf("alpha", "luna"), PrefsPinStore(ctx, "default").pinned)
        assertEquals(listOf("cedar"), PrefsPinStore(ctx, "host_workstation").pinned)

        PrefsPinStore.clear(ctx, "host_workstation")
        assertEquals(listOf("alpha", "luna"), PrefsPinStore(ctx, "default").pinned)
        assertTrue(PrefsPinStore(ctx, "host_workstation").pinned.isEmpty())

        val barA = PrefsBarStore(ctx, "default")
        val barB = PrefsBarStore(ctx, "host_workstation")
        barA.save(listOf("c1", "c2"), "Studio")
        barB.save(listOf("w1"), "Workstation")
        assertEquals(listOf("c1", "c2"), PrefsBarStore(ctx, "default").ids("Studio"))
        assertEquals(listOf("w1"), PrefsBarStore(ctx, "host_workstation").ids("Workstation"))

        PrefsBarStore.clear(ctx, "host_workstation")
        assertEquals(listOf("c1", "c2"), PrefsBarStore(ctx, "default").ids("Studio"))
        assertNull(PrefsBarStore(ctx, "host_workstation").ids("Workstation"))
    }

    @Test fun settingsScreenShowsHostsAndSwitchesOnTap() {
        val c = FakeEngineClient(Scenario.multiHost)
        val m = SettingsModel(c, "1.0 (1)", PhoneApp.moss)
        var switchedTo: PairedComputer? = null

        compose.setContent {
            CompositionLocalProvider(LocalNow provides SampleData.now) {
                MossTheme(dark = false) {
                    SettingsScreen(
                        model = m,
                        appName = "MOSS",
                        onUnpaired = {},
                        onBack = {},
                        onHostChanged = { next, _ -> switchedTo = next },
                    )
                }
            }
        }
        compose.waitForIdle()

        compose.onNodeWithText("This phone").performClick()
        compose.onNodeWithText("Environments").assertIsDisplayed()
        compose.onNodeWithText("Workstation").assertIsDisplayed()
        compose.onNodeWithTag("settings-add-host-button").assertIsDisplayed()

        compose.onNodeWithText("Workstation").performClick()
        compose.waitForIdle()
        assertEquals("Workstation", switchedTo?.name)
        compose.onNodeWithContentDescription("Back").performClick()
        compose.onNodeWithText("Account").performClick()
        compose.onNodeWithText("0.9.5").assertIsDisplayed()
    }
}
