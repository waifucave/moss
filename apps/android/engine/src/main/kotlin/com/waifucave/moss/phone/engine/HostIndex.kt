package com.waifucave.moss.phone.engine

import com.waifucave.moss.phonecore.SecretStorage
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/**
 * Secret storage backed by Android Keystore ([KeystoreStore]) or an in-memory fake in JVM unit tests.
 * Holds per-host prefixed key items and the encrypted `"hosts"` index; never plain preferences.
 */
interface HostSecretStore : SecretStorage {
    fun itemNames(): List<String>
    fun itemCount(): Int
    fun deletePrefix(prefix: String)
    fun wipe()
    fun hasKey(): Boolean
}

/** A [SecretStorage] view scoped to a single host's key prefix inside the app's protected store. */
class PrefixedSecretStorage(
    private val backing: SecretStorage,
    private val prefix: String,
) : SecretStorage {
    override fun load(name: String): ByteArray? = backing.load(prefix + name)
    override fun save(name: String, value: ByteArray) = backing.save(prefix + name, value)
    override fun delete(name: String) = backing.delete(prefix + name)
}

/** One paired host slot tracked in the app's protected store. */
data class HostSlot(
    val id: String,
    val prefix: String,
    val name: String,
    val deviceName: String,
    val environmentId: String? = null,
    /** Its engine is a development copy's (`profile.dev` in its features), as it last said. */
    val dev: Boolean = false,
)

/**
 * The phone's list of paired hosts and which single host is active.
 * Stored exclusively inside [HostSecretStore] under [INDEX_KEY] (AES-256-GCM encrypted in Keystore),
 * never in plain `SharedPreferences` and never logged.
 */
data class HostIndex(
    val slots: List<HostSlot> = emptyList(),
    val activeId: String? = null,
) {
    fun activeSlot(): HostSlot? = slots.firstOrNull { it.id == activeId } ?: slots.firstOrNull()

    /**
     * An environment's name as this phone shows it. Two may have one name (two engines on one computer): a development copy's says so, and of those
     * that are still alike the later ones are numbered, so the person can tell which is which.
     */
    fun shownName(slot: HostSlot, live: String? = null): String {
        val named = slots.filter { it.name == slot.name }
        val n = named.filter { it.dev == slot.dev }.indexOfFirst { it.id == slot.id }
        val name = (live ?: slot.name) + if (named.size > 1 && slot.dev) " (MOSS Dev)" else ""
        return if (n > 0) "$name ${n + 1}" else name
    }

    /** What the engine in use said it is, kept for the lists that name it while it is off; null: nothing new. */
    fun said(id: String?, dev: Boolean): HostIndex? = slots.firstOrNull { it.id == id && it.dev != dev }?.let { was ->
        copy(slots = slots.map { if (it.id == was.id) it.copy(dev = dev) else it })
    }

    /** The index once the pairing of [slot] was taken over again, in the store [prefix]. Environments that stood in the same store came by the key that
     *  is out now: they come by this one. Null: the entry went, or was paired again, meanwhile. */
    fun takenOver(slot: HostSlot, prefix: String, deviceName: String): HostIndex? = if (slots.none { it.id == slot.id && it.prefix == slot.prefix }) null
        else copy(slots = slots.map { if (it.prefix == slot.prefix) it.copy(prefix = prefix, deviceName = deviceName) else it })

    /** Whether another entry stands in the same store: environments this phone has by one pairing with any of them. */
    fun shares(prefix: String): Boolean = slots.count { it.prefix == prefix } > 1

    /** What a list of the person's environments changes here: the index with those that came in or have another name, and the entries that are out. */
    data class Learned(val index: HostIndex, val gone: List<HostSlot>, val changed: Boolean)

    /**
     * Paired with one environment the phone has them all: [now] (id and name) are the ones that belong, as the store under [prefix] took them in. One
     * that has an entry already, by whichever pairing, isn't added twice.
     */
    fun learned(prefix: String, now: List<Pair<String, String>>, deviceName: String, newId: () -> String): Learned {
        if (slots.none { it.prefix == prefix }) return Learned(this, emptyList(), false)
        val names = now.toMap()
        val kept = slots.map { s -> names[s.environmentId]?.takeIf { s.prefix == prefix && it != s.name }?.let { s.copy(name = it) } ?: s }
        val fresh = now.filter { (id, _) -> kept.none { it.environmentId == id } }.map { (id, name) -> HostSlot(newId(), prefix, name, deviceName, id) }
        val gone = kept.filter { it.prefix == prefix && it.environmentId != null && it.environmentId !in names }
        return Learned(copy(slots = kept + fresh), gone, fresh.isNotEmpty() || gone.isNotEmpty() || kept != slots)
    }

    /**
     * Entries from before environments were named by id get theirs, and an environment that was paired twice becomes one entry:
     * the newest pairing, since it was made because the earlier one no longer served. [read] gives a slot's environment and when
     * it was paired, or null when it can't be read: nothing is dropped then. The second value: the slots dropped, whose keys are
     * the caller's to delete once the index is saved. Null when there is nothing to tidy.
     */
    fun tidied(read: (HostSlot) -> Pair<String, Long>?): Pair<HostIndex, List<HostSlot>>? {
        val ids = slots.mapNotNull { it.environmentId }
        if (ids.size == slots.size && ids.toSet().size == ids.size) return null
        val made = HashMap<String, Long>()
        val named = slots.map { s -> read(s)?.let { (id, at) -> made[s.id] = at; s.copy(environmentId = id) } ?: s }
        val dropped = named.filter { it.environmentId != null }.groupBy { it.environmentId }.values
            .filter { same -> same.size > 1 && same.all { it.id in made } }
            .flatMap { same -> same.sortedBy { made.getValue(it.id) }.dropLast(1) }
        val kept = named - dropped.toSet()
        val was = named.firstOrNull { it.id == activeId }
        val active = if (was in dropped) kept.first { it.environmentId == was!!.environmentId }.id else activeId
        return HostIndex(kept, active) to dropped
    }

    /**
     * The index with a pairing just made, active, and the slots it replaces. Paired again, an environment stays one entry: the
     * new pairing takes the earlier one's place and id (what the person set for it is kept under that id), and the earlier
     * one's keys are the caller's to delete once this is saved.
     */
    fun withPairing(made: HostSlot): Pair<HostIndex, List<HostSlot>> {
        val earlier = slots.filter { it.id != made.id && made.environmentId != null && it.environmentId == made.environmentId }
        val slot = made.copy(id = earlier.lastOrNull()?.id ?: made.id)
        return HostIndex(slots.filter { it.id != made.id && it !in earlier } + slot, slot.id) to
            earlier.filter { old -> old.prefix != made.prefix && slots.none { it !in earlier && it.prefix == old.prefix } }
    }

    /**
     * The list without the environments the store holds nothing of. A removal deletes an environment's keys before it writes
     * the shorter list, so one whose list was never written (the write failed, or the app ended in between) stays removed.
     */
    fun stillHeld(names: List<String>): HostIndex {
        val kept = slots.filter { slot -> names.any { ownsItem(slot.prefix, it) } }
        if (kept.size == slots.size) return this
        return HostIndex(kept, activeId?.takeIf { id -> kept.any { it.id == id } } ?: kept.firstOrNull()?.id)
    }

    fun encode(): ByteArray {
        val obj = buildJsonObject {
            if (activeId != null) put("activeId", activeId)
            put("slots", buildJsonArray {
                for (s in slots) {
                    add(buildJsonObject {
                        put("id", s.id)
                        put("prefix", s.prefix)
                        put("name", s.name)
                        put("deviceName", s.deviceName)
                        s.environmentId?.let { put("environmentId", it) }
                        if (s.dev) put("dev", true)
                    })
                }
            })
        }
        return obj.toString().toByteArray(Charsets.UTF_8)
    }

    companion object {
        const val DEFAULT_ID = "default"
        const val INDEX_KEY = "hosts"

        fun prefixFor(id: String): String = if (id == DEFAULT_ID) "" else "host:$id:"

        /** Whether an item name in the backing store belongs to [prefix] (legacy `""` excludes the index and `host:*`). */
        fun ownsItem(prefix: String, name: String): Boolean =
            if (prefix.isEmpty()) name != INDEX_KEY && !name.startsWith("host:")
            else name.startsWith(prefix)

        fun decode(bytes: ByteArray): HostIndex? = runCatching {
            val root = Json.parseToJsonElement(bytes.toString(Charsets.UTF_8)).jsonObject
            val activeId = (root["activeId"] as? JsonPrimitive)?.contentOrNull
            val arr = (root["slots"] as? JsonArray) ?: JsonArray(emptyList())
            val slots = arr.mapNotNull { el ->
                val o = el as? JsonObject ?: return@mapNotNull null
                val id = (o["id"] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
                val prefix = (o["prefix"] as? JsonPrimitive)?.contentOrNull ?: prefixFor(id)
                val name = (o["name"] as? JsonPrimitive)?.contentOrNull ?: ""
                val deviceName = (o["deviceName"] as? JsonPrimitive)?.contentOrNull ?: ""
                HostSlot(id, prefix, name, deviceName, (o["environmentId"] as? JsonPrimitive)?.contentOrNull, (o["dev"] as? JsonPrimitive)?.contentOrNull == "true")
            }
            val resolvedActive = activeId?.takeIf { id -> slots.any { it.id == id } } ?: slots.firstOrNull()?.id
            HostIndex(slots, resolvedActive)
        }.getOrNull()

        fun load(store: HostSecretStore): HostIndex? = store.load(INDEX_KEY)?.let(::decode)?.stillHeld(store.itemNames())

        fun save(store: HostSecretStore, index: HostIndex) {
            store.save(INDEX_KEY, index.encode())
        }
    }
}
