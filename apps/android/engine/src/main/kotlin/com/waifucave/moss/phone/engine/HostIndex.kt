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
                HostSlot(id, prefix, name, deviceName, (o["environmentId"] as? JsonPrimitive)?.contentOrNull)
            }
            val resolvedActive = activeId?.takeIf { id -> slots.any { it.id == id } } ?: slots.firstOrNull()?.id
            HostIndex(slots, resolvedActive)
        }.getOrNull()

        fun load(store: HostSecretStore): HostIndex? = store.load(INDEX_KEY)?.let(::decode)

        fun save(store: HostSecretStore, index: HostIndex) {
            store.save(INDEX_KEY, index.encode())
        }
    }
}
