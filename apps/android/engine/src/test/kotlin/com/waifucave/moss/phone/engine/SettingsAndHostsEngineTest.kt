package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phonecore.SettingBelongs as CBelongs
import com.waifucave.moss.phonecore.SettingChange as CChange
import com.waifucave.moss.phonecore.SettingChoice as CChoice
import com.waifucave.moss.phonecore.SettingValue as CValue
import com.waifucave.moss.phonecore.SettingsComputerList as CComputerList
import com.waifucave.moss.phonecore.SettingsEntry as CEntry
import org.junit.Assert.*
import org.junit.Test

/**
 * Engine-side unit tests for:
 * 1. Typed mapping of the one settings list (every kind, every change, secret hygiene).
 * 2. Multi-host key-prefix isolation and encrypted `HostIndex` round-trip in `HostSecretStore`.
 */
class SettingsAndHostsEngineTest {
    private class MemoryHostStore : HostSecretStore {
        val items = linkedMapOf<String, ByteArray>()
        var keyPresent = false

        override fun load(name: String): ByteArray? = items[name]?.copyOf()
        override fun save(name: String, value: ByteArray) {
            keyPresent = true
            items[name] = value.copyOf()
        }
        override fun delete(name: String) { items.remove(name) }
        override fun itemNames(): List<String> = items.keys.toList()
        override fun itemCount(): Int = items.size
        override fun deletePrefix(prefix: String) {
            items.keys.removeAll { HostIndex.ownsItem(prefix, it) }
        }
        override fun wipe() {
            items.clear()
            keyPresent = false
        }
        override fun hasKey(): Boolean = keyPresent
    }

    @Test fun pairingAnEnvironmentAgainTakesItsEarlierEntrysPlace() {
        val index = HostIndex(listOf(HostSlot("default", "", "Studio", "Pixel", "env_a"), HostSlot("h2", "host:h2:", "Laptop", "Pixel", "env_b")), "h2")
        val (now, gone) = index.withPairing(HostSlot("h3", "host:h3:", "Studio", "Pixel", "env_a"))
        assertEquals(listOf("h2", "default"), now.slots.map { it.id })
        assertEquals("host:h3:", now.slots.last().prefix)
        assertEquals("default", now.activeId)
        assertEquals(listOf(""), gone.map { it.prefix })
        // Another environment, whatever its name, replaces nothing.
        val (more, none) = now.withPairing(HostSlot("h4", "host:h4:", "Studio", "Pixel", "env_c"))
        assertEquals(3, more.slots.size)
        assertTrue(none.isEmpty())
        assertEquals(listOf("Laptop", "Studio", "Studio 2"), more.slots.map { more.shownName(it) })
        // An entry from before environments were named by id is left alone.
        val (old, kept) = HostIndex(listOf(HostSlot("default", "", "Studio", "Pixel", null)), "default").withPairing(HostSlot("h5", "host:h5:", "Studio", "Pixel", "env_a"))
        assertEquals(listOf("default", "h5"), old.slots.map { it.id })
        assertTrue(kept.isEmpty())
    }

    @Test fun twoOfOneNameAreToldApart() {
        val index = HostIndex(listOf(HostSlot("a", "", "Delta", "Pixel", "env_a"), HostSlot("b", "", "Delta", "Pixel", "env_b"), HostSlot("c", "", "Laptop", "Pixel", "env_c")), "a")
        // Engines that say nothing of it are numbered, as before.
        assertEquals(listOf("Delta", "Delta 2", "Laptop"), index.slots.map { index.shownName(it) })
        val said = index.said("b", true)!!
        assertEquals(listOf("Delta", "Delta (MOSS Dev)", "Laptop"), said.slots.map { said.shownName(it) })
        assertNull("said already", said.said("b", true))
        // One of its name alone keeps its plain name.
        val one = said.copy(slots = said.slots.drop(1))
        assertEquals(listOf("Delta", "Laptop"), one.slots.map { one.shownName(it) })
    }

    @Test fun aPairingTakenOverAgainStandsInItsEntrysPlace() {
        val index = HostIndex(listOf(HostSlot("a", "", "Delta", "Pixel", "env_a"), HostSlot("b", "host:b:", "Laptop", "Pixel", "env_b")), "b")
        val now = index.takenOver(index.slots.first(), "host:again-env_a:", "My phone")!!
        assertEquals(listOf("a" to "host:again-env_a:", "b" to "host:b:"), now.slots.map { it.id to it.prefix })
        assertEquals("b", now.activeId)
        assertNull("the entry went meanwhile", now.takenOver(index.slots.first(), "host:shared-env_a:", "My phone"))
    }

    @Test fun pairedWithOneThePhoneHasThemAll() {
        val index = HostIndex(listOf(HostSlot("default", "", "Studio", "Pixel", "env_a"), HostSlot("h2", "host:h2:", "Server", "Pixel", "env_c")), "default")
        val (now, gone, changed) = index.learned("", listOf("env_a" to "Studio", "env_b" to "Laptop", "env_c" to "Server"), "Pixel") { "h3" }
        assertEquals(listOf("default", "h2", "h3"), now.slots.map { it.id })
        assertEquals(HostSlot("h3", "", "Laptop", "Pixel", "env_b"), now.slots.last())
        assertEquals("default", now.activeId)
        assertTrue(gone.isEmpty() && changed)
        assertTrue(now.shares("") && !now.shares("host:h2:"))
        // Told the same again, nothing changes.
        assertEquals(HostIndex.Learned(now, emptyList(), false), now.learned("", listOf("env_a" to "Studio", "env_b" to "Laptop", "env_c" to "Server"), "Pixel") { error("none is new") })
        // One has another name, one is out: only entries of the pairing that was asked go.
        val (named, out, _) = now.learned("", listOf("env_a" to "The studio"), "Pixel") { error("none is new") }
        assertEquals(listOf("The studio", "Server", "Laptop"), named.slots.map { it.name })
        assertEquals(listOf("env_b"), out.map { it.environmentId })
    }

    @Test fun pairingOneAgainKeepsTheKeysTheOthersStandOn() {
        val index = HostIndex(listOf(HostSlot("default", "", "Studio", "Pixel", "env_a"), HostSlot("h2", "", "Laptop", "Pixel", "env_b")), "default")
        val (now, gone) = index.withPairing(HostSlot("h3", "host:h3:", "Studio", "Pixel", "env_a"))
        assertEquals(listOf("h2", "default"), now.slots.map { it.id })
        assertTrue(gone.isEmpty())
    }

    @Test fun anEnvironmentPairedTwiceBecomesItsNewestPairing() {
        val index = HostIndex(listOf(
            HostSlot("default", "", "Studio", "Pixel", null),
            HostSlot("b", "host:b:", "Studio", "Pixel", "env_b"),
            HostSlot("c", "host:c:", "Studio", "Pixel", "env_a"),
        ), "default")
        val (now, gone) = index.tidied { mapOf("default" to ("env_a" to 1L), "b" to ("env_b" to 2L), "c" to ("env_a" to 3L))[it.id] }!!
        assertEquals(listOf("b", "c"), now.slots.map { it.id })
        assertEquals("c", now.activeId)
        assertEquals(listOf("default"), gone.map { it.id })
        assertNull("tidy already", now.tidied { error("not read") })
        // One that can't be read now drops nothing.
        val (same, none) = index.tidied { if (it.id == "c") null else mapOf("default" to ("env_a" to 1L), "b" to ("env_b" to 2L))[it.id] }!!
        assertEquals(3, same.slots.size)
        assertTrue(none.isEmpty())
    }

    @Test fun settingsListMappingCoversAllKindsChangesAndStripsSecretValue() {
        val coreList = CComputerList(
            computer = "Studio",
            device = "dev_1",
            isSelf = true,
            online = true,
            older = false,
            asOf = 10_000L,
            entries = listOf(
                CEntry(
                    downloadBytes = 12345L,
                    id = "levels.default",
                    section = "levels",
                    title = "Approval level",
                    help = "Help line",
                    apps = listOf("moss", "moss-code"),
                    kind = "choice",
                    choices = listOf(
                        CChoice(CValue.Text("ask"), "Ask", false),
                        CChoice(CValue.Text("automatic"), "Automatic", true),
                    ),
                    choicesFrom = null,
                    min = null,
                    max = null,
                    value = CValue.Text("ask"),
                    set = null,
                    belongs = CBelongs.Computer,
                    hereLine = null,
                    change = CChange.CONFIRM,
                    asOf = 10_000L,
                ),
                CEntry(
                    downloadBytes = null,
                    id = "keys.anthropic",
                    section = "keys",
                    title = "Anthropic key",
                    help = null,
                    apps = listOf("moss"),
                    kind = "secret",
                    choices = null,
                    choicesFrom = null,
                    min = null,
                    max = null,
                    // Even if something passed a value on a secret entry, Typed strips it.
                    value = CValue.Text("should-never-appear"),
                    set = true,
                    belongs = CBelongs.Person,
                    hereLine = null,
                    change = CChange.YES,
                    asOf = 10_000L,
                ),
                CEntry(
                    downloadBytes = null,
                    id = "bot.name",
                    section = "bot:alpha",
                    title = "Alpha: Voice",
                    help = null,
                    apps = listOf("moss"),
                    kind = "toggle",
                    choices = null,
                    choicesFrom = null,
                    min = null,
                    max = null,
                    value = CValue.Bool(true),
                    set = null,
                    belongs = CBelongs.Bot("alpha"),
                    hereLine = "Change on Studio.",
                    change = CChange.HERE,
                    asOf = 10_000L,
                ),
                CEntry(
                    downloadBytes = null,
                    id = "state.ver",
                    section = "account",
                    title = "Engine",
                    help = null,
                    apps = listOf("moss", "moss-code"),
                    kind = "state",
                    choices = null,
                    choicesFrom = null,
                    min = null,
                    max = null,
                    value = CValue.Number(42.0),
                    set = null,
                    belongs = CBelongs.Computer,
                    hereLine = null,
                    change = CChange.NO,
                    asOf = 10_000L,
                ),
            ),
        )

        val mapped = Typed.settingsComputerList(coreList)
        assertEquals("Studio", mapped.computer)
        assertTrue(mapped.isSelf)
        assertTrue(mapped.online)
        assertEquals(4, mapped.entries.size)

        val choice = mapped.entries[0]
        assertEquals(12345L, choice.downloadBytes)
        assertEquals(SettingChange.confirm, choice.change)
        assertEquals(SettingValue.Text("ask"), choice.value)
        assertEquals(true, choice.choices?.last()?.confirm)

        val secret = mapped.entries[1]
        assertNull(secret.value)
        assertEquals(true, secret.set)
        assertEquals(SettingBelongs.Person, secret.belongs)

        val botEntry = mapped.entries[2]
        assertEquals(SettingBelongs.Bot("alpha"), botEntry.belongs)
        assertEquals(SettingChange.here, botEntry.change)
        assertEquals("Change on Studio.", botEntry.hereLine)

        val stateEntry = mapped.entries[3]
        assertEquals(SettingChange.no, stateEntry.change)
        assertEquals(SettingValue.Number(42.0), stateEntry.value)

        // Round-trip coreSettingValue
        assertEquals(CValue.Bool(true), Typed.coreSettingValue(SettingValue.Bool(true)))
        assertEquals(CValue.Number(3.5), Typed.coreSettingValue(SettingValue.Number(3.5)))
        assertEquals(CValue.Text("hi"), Typed.coreSettingValue(SettingValue.Text("hi")))
        assertEquals(CValue.Null, Typed.coreSettingValue(SettingValue.Null))
    }

    @Test fun hostIndexAndPrefixedStorageIsolateEachHostsKeys() {
        val store = MemoryHostStore()
        // Legacy single pairing sits unprefixed
        val legacy = PrefixedSecretStorage(store, "")
        legacy.save("device_key", byteArrayOf(1, 2, 3))
        legacy.save("computers", byteArrayOf(4, 5, 6))

        // Second host lives under its own prefix
        val prefix2 = HostIndex.prefixFor("h2")
        assertEquals("host:h2:", prefix2)
        val second = PrefixedSecretStorage(store, prefix2)
        second.save("device_key", byteArrayOf(9, 8, 7))
        second.save("computers", byteArrayOf(6, 5, 4))

        // HostIndex persists inside the same protected store
        val idx = HostIndex(
            slots = listOf(
                HostSlot("default", "", "Studio", "Pixel"),
                HostSlot("h2", prefix2, "Workstation", "Pixel"),
            ),
            activeId = "h2",
        )
        HostIndex.save(store, idx)
        val reloaded = HostIndex.load(store)
        assertEquals(idx, reloaded)
        assertEquals("h2", reloaded?.activeSlot()?.id)

        // Keys stay strictly separate
        assertArrayEquals(byteArrayOf(1, 2, 3), legacy.load("device_key"))
        assertArrayEquals(byteArrayOf(9, 8, 7), second.load("device_key"))

        // Removing the second host's prefix leaves legacy keys and the index intact
        store.deletePrefix(prefix2)
        assertNull(second.load("device_key"))
        assertNull(second.load("computers"))
        assertArrayEquals(byteArrayOf(1, 2, 3), legacy.load("device_key"))
        assertNotNull(HostIndex.load(store))

        // Removing legacy unprefixed items leaves "hosts" index and any other host untouched
        second.save("device_key", byteArrayOf(7, 7, 7))
        store.deletePrefix("")
        assertNull(legacy.load("device_key"))
        assertNull(legacy.load("computers"))
        assertArrayEquals(byteArrayOf(7, 7, 7), second.load("device_key"))
        assertNotNull(HostIndex.load(store))

        // Wiping clears everything including the key
        store.wipe()
        assertEquals(0, store.itemCount())
        assertFalse(store.hasKey())
    }

    @Test
    fun aRemovedEnvironmentStaysRemovedWhenItsListWasNeverWritten() {
        val store = MemoryHostStore()
        val first = HostIndex.prefixFor("h1")
        val second = HostIndex.prefixFor("h2")
        PrefixedSecretStorage(store, first).save("computers", byteArrayOf(1))
        PrefixedSecretStorage(store, second).save("computers", byteArrayOf(2))
        HostIndex.save(store, HostIndex(listOf(HostSlot("h1", first, "Studio", "Pixel"), HostSlot("h2", second, "Workstation", "Pixel")), "h2"))

        // What removing the one in use does before it writes the shorter list; that write never lands.
        store.deletePrefix(second)

        val after = HostIndex.load(store)!!
        assertEquals(listOf("h1"), after.slots.map { it.id })
        assertEquals("h1", after.activeId)
    }
}
