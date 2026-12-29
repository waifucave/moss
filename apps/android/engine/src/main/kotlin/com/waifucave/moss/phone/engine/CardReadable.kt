package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.SealedValue
import com.waifucave.moss.phone.model.humanLabel
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/**
 * Any field of a card as something the phone can draw, whether or not it has heard of it. The same rule as the desktop's
 * (`packages/protocol/src/card-readable.ts`), held to it by the same examples (`packages/core/test/approvals/engine-cards.json`,
 * `CardReadableTest`): nothing of a value is left out.
 */
internal object CardReadable {
    /** The input keys a tool's call is read in first; the rest follow by name, as on every other screen. */
    private val KEY_ORDER = listOf("file_path", "path", "command", "url", "query", "description", "old_string", "new_string", "content")
    private val INPUT_KEY = Regex("[a-z][a-z0-9]*(?:_[a-z0-9]+)*")
    private const val MAX_DEPTH = 12
    private val CARD_KEYS = setOf("id", "kind", "computer", "session", "bot", "pluginId", "ownedBy", "origin", "subject", "issuedAt", "expiresAt", "options", "hash", "change", "binds", "fields", "children", "say", "access", "accessRow", "away")
    private val PICTURES = setOf("image/png", "image/jpeg", "image/webp", "image/gif")
    private val BASE64 = Regex("[A-Za-z0-9+/]+={0,2}")

    private fun JsonElement?.string(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun scalar(e: JsonPrimitive): String = when {
        e is JsonNull -> "None"
        e.isString -> e.content
        e.booleanOrNull != null -> if (e.booleanOrNull == true) "Yes" else "No"
        else -> e.content
    }

    /** A value as rows: every leaf with the way to it ("Address › City"). */
    fun rows(v: JsonElement, clean: (String) -> String, input: Boolean = false): List<SealedValue.Row> {
        val out = mutableListOf<SealedValue.Row>()
        fun add(e: JsonElement, at: String, depth: Int) {
            val here = at.ifEmpty { "Value" }
            fun under(l: String) = if (at.isEmpty()) l else "$at › $l"
            when (e) {
                is JsonPrimitive -> {
                    val kind = when {
                        !input || e.isString -> ""
                        e is JsonNull -> " [null]"
                        e.booleanOrNull != null -> " [boolean]"
                        else -> " [number]"
                    }
                    out += SealedValue.Row(here + kind, clean(scalar(e)))
                }
                is JsonArray -> when {
                    e.isEmpty() -> out += SealedValue.Row(if (input) "$here []" else here, "None")
                    !input && e.all { it is JsonPrimitive } -> out += SealedValue.Row(here, e.joinToString("\n") { clean(scalar(it as JsonPrimitive)) })
                    depth >= MAX_DEPTH -> out += SealedValue.Row(here, clean(e.toString()))
                    else -> e.forEachIndexed { i, x -> add(x, if (input) "$here [${i + 1}]" else under((i + 1).toString()), depth + 1) }
                }
                is JsonObject -> when {
                    e.isEmpty() -> out += SealedValue.Row(if (input) "$here {}" else here, "None")
                    depth >= MAX_DEPTH -> out += SealedValue.Row(here, clean(e.toString()))
                    else -> {
                        val lead = KEY_ORDER.filter { it in e }
                        for (k in lead + e.keys.filter { it !in lead }.sorted()) add(e.getValue(k), under(clean(if (input && !INPUT_KEY.matches(k)) JsonPrimitive(k).toString() else humanLabel(k))), depth + 1)
                    }
                }
            }
        }
        add(v, "", 0)
        return out
    }

    /**
     * A field's value, whatever its shape, as something to draw. A shape this phone knows that carries something more is drawn as
     * rows, so the something more is on screen too. A tool call's input (`json` code) is drawn as rows, never as JSON.
     */
    fun value(v: JsonElement, clean: (String) -> String): SealedValue = when (v) {
        is JsonPrimitive -> SealedValue.Text(clean(scalar(v)))
        is JsonArray -> if (v.isNotEmpty() && v.all { it is JsonPrimitive }) SealedValue.ListOf(v.map { clean(scalar(it as JsonPrimitive)) }) else SealedValue.Rows(rows(v, clean))
        is JsonObject -> known(v, clean) ?: SealedValue.Rows(rows(v, clean))
    }

    private fun known(o: JsonObject, clean: (String) -> String): SealedValue? {
        fun only(vararg keys: String) = o.keys.all { it in keys }
        when (o["type"].string()) {
            "text" -> o["text"].string()?.takeIf { only("type", "text") }?.let { return SealedValue.Text(clean(it)) }
            "code" -> o["code"].string()?.takeIf { only("type", "code", "language") && (o["language"] == null || o["language"].string() != null) }?.let { code ->
                val language = o["language"].string()
                val input = if (language == "json") Decode.parse(code) as? JsonObject else null
                return if (input != null) SealedValue.Rows(rows(input, clean, input = true)) else SealedValue.Code(clean(code), language)
            }
            "list" -> (o["items"] as? JsonArray)?.takeIf { a -> only("type", "items") && a.all { it.string() != null } }?.let { a -> return SealedValue.ListOf(a.map { clean(it.string()!!) }) }
            "rows" -> (o["rows"] as? JsonArray)?.takeIf { only("type", "rows") }?.let { a ->
                val read = a.mapNotNull { r ->
                    val x = r as? JsonObject ?: return@mapNotNull null
                    val l = x["label"].string() ?: return@mapNotNull null
                    val t = x["value"].string() ?: return@mapNotNull null
                    if (!x.keys.all { it == "label" || it == "value" || it == "name" } || (x["name"] != null && (x["name"] as? JsonPrimitive)?.booleanOrNull != true)) null
                    else SealedValue.Row(clean(l), clean(t))
                }
                if (read.size == a.size) return SealedValue.Rows(read)
            }
        }
        val mime = o["mime"].string() ?: o["mimeType"].string()
        val data = o["data"].string()
        if (mime in PICTURES && data != null && only("type", "mime", "mimeType", "data") && BASE64.matches(data)) return SealedValue.Picture(mime!!, data)
        return null
    }

    /**
     * What a card carries that this phone has no name for: a part of the card itself, or something said of one of its answers or
     * boxes. Each is one more field, so nothing the answer covers is off the screen.
     */
    fun extras(card: JsonObject): Map<String, JsonElement> {
        val out = linkedMapOf<String, JsonElement>()
        card.filterKeys { it !in CARD_KEYS }.forEach { (k, v) -> out[k] = v }
        fun about(list: JsonElement?, known: Set<String>): JsonObject {
            val more = linkedMapOf<String, JsonElement>()
            for (x in (list as? JsonArray).orEmpty()) {
                val rest = (x as? JsonObject ?: continue).filter { (k, v) -> k !in known || (k == "remember" && v.string() != "always") }
                if (rest.isEmpty()) continue
                val id = x["id"].string() ?: ""
                val name = Decode.text(x["label"])?.ifBlank { null } ?: humanLabel(id)
                more[if (name in more) "$name ($id)" else name] = JsonObject(rest)
            }
            return JsonObject(more)
        }
        about(card["options"], setOf("id", "kind", "label", "remember", "more")).takeIf { it.isNotEmpty() }?.let { out["answers"] = it }
        about(card["children"], setOf("id", "label", "checked")).takeIf { it.isNotEmpty() }?.let { out["boxes"] = it }
        return out
    }
}
