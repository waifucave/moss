package com.waifucave.moss.phone

import androidx.compose.ui.text.input.TextFieldValue
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.SettingsFileEdit
import com.waifucave.moss.phone.vm.SettingsModel
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** What the desktop's Settings has beside its lists, from the phone: the account, the settings file, other agents and the pickers. The iPhone's `AccountSettingsTests`. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AccountSettingsTest {
    private suspend fun made(scenario: Scenario = Scenario.work): Pair<FakeEngineClient, SettingsModel> {
        val client = FakeEngineClient(scenario)
        val model = SettingsModel(client, "1.0 (1)", PhoneApp.code)
        model.load(); model.host.refresh()
        return client to model
    }

    @Test fun theAccountSignsOutAndInAndTheSignInWaitsForTheBrowserThere() = runTest {
        val host = made().also { (_, model) -> assertEquals("account", model.tabs.first().id); assertEquals("Sam", model.hostLine("account")) }.second.host
        assertEquals(HostAccount(true, "Sam"), host.accounts[""])
        host.signOut("")
        assertEquals(HostAccount(false), host.accounts[""])
        host.signIn(HostAccount.Service.google, "")
        assertTrue("the page is open on the environment", "" in host.signingIn)
        host.loadAccount("")
        assertFalse("" in host.signingIn)
        assertEquals(true, host.accounts[""]?.signedIn)
    }

    @Test fun anEnvironmentWithoutThemShowsNoneOfTheNewPages() = runTest {
        val (_, model) = made(Scenario.quiet)
        assertFalse(model.offersAccount)
        assertNull(model.host.accounts[""])
        assertFalse(model.host.offers("onePicks"))
    }

    @Test fun theRequestsNameTheEnvironmentOnlyWhereItIsAnotherOne() {
        assertEquals("{}", AccountCalls.account(null).params.toString())
        assertEquals("Laptop", AccountCalls.signIn(HostAccount.Service.discord, "Laptop").params.getString("computer"))
        assertEquals(HostAccount(true, "a@example.com"), AccountCalls.account(null).answer("""{"signedIn":true,"user":{"id":"1","email":"a@example.com"}}""") { it })
        // An address is never handed to a phone: an answer without `opened` is no sign-in here.
        assertThrows(HostSettingsNotOffered::class.java) { AccountCalls.signIn(HostAccount.Service.google, null).answer("""{"url":"https://example.com"}""") { it } }
    }

    @Test fun theSettingsFileIsSavedKeptThroughAClashAndRefusedWhereItCantBeRead() = runTest {
        val (client, model) = made()
        val name = model.selectedList!!.computer
        val edit = SettingsFileEdit(client, name)
        edit.load()
        assertTrue(edit.loaded); assertEquals(1, edit.hidden)
        assertTrue("a key stays on the environment", "••••••" in edit.value.text)
        assertFalse(edit.maySave)
        edit.value = TextFieldValue(edit.value.text.replace("\"system\"", "\"dark\""))
        assertTrue(edit.maySave)
        // The file changed there meanwhile: nothing is written, and the words stay.
        val other = SettingsFileEdit(client, name)
        other.load(); other.value = TextFieldValue(other.value.text + "\n")
        assertTrue(other.save())
        assertFalse(edit.save()); assertTrue(edit.clash); assertTrue(edit.dirty)
        assertTrue(edit.save(replace = true)); assertFalse(edit.dirty)
        edit.value = TextFieldValue("{ no")
        assertFalse(edit.save())
        assertEquals(SettingsFileEdit.Problem.Invalid("Line 3: a comma is missing."), edit.problem)
        assertEquals("{ no", edit.value.text)
        edit.load()
        assertTrue("the environment has what was saved", "\"dark\"" in edit.value.text)
    }

    @Test fun otherAgentsAreLookedAtAndTakenOverOneByOne() = runTest {
        val (client, _) = made()
        val found = client.host(AccountCalls.otherAgents)
        assertEquals(listOf("Claude Code"), found.map { it.name })
        assertEquals(listOf(false, false, false, true), found[0].items.map { it.here })
        assertEquals(listOf("deny"), found[0].left.map { it.kind })
        assertEquals("accept-edits", found[0].near)
        assertEquals(listOf(true, false), client.host(AccountCalls.takeOver(listOf("o_rules", "o_docs"))).map { it.ok })
    }

    @Test fun aPlaceSeveralPluginsCouldFillIsPicked() = runTest {
        val host = made().second.host
        host.loadOnePicks()
        val pick = host.onePicks!!.single()
        assertEquals(listOf("Apple Notes", "Notes"), pick.fillers.map { it.name })
        host.choose(pick.fillers[1], pick)
        assertEquals("mcp-notes#notes", host.onePicks!!.single().active)
        assertEquals("one filler is no choice", emptyList<OnePick>(),
            AccountCalls.onePicks.answer("""{"points":[{"point":"a","title":"A","fillers":[{"pluginId":"p","entryId":"e","name":"P"}]}]}""") { it })
    }

    @Test fun aFileThePersonPickedForAPluginIsTakenBack() = runTest {
        val (client, _) = made()
        val files = client.host(AccountCalls.pickedFiles("weather"))
        assertEquals(listOf(PickedFile("g_1", "/Users/me/Documents/forecast.csv", false)), files)
        client.host(AccountCalls.takeBack(files[0], "weather"))
        assertTrue(client.host(AccountCalls.pickedFiles("weather")).isEmpty())
    }

    @Test fun aRelayServersAddressIsAField() = runTest {
        val entry = made().second.entry("links.relayAddress")!!
        assertEquals(SettingKind.text, entry.knownKind)
        assertEquals(SettingChange.yes, entry.change)
    }
}
