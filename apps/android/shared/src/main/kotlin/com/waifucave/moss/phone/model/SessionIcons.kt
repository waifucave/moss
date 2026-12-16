package com.waifucave.moss.phone.model

/** One icon of the set: SVG path data on a 24x24 grid (absolute M L H V Q C A Z), and circles. */
data class SessionIconDef(val id: String, val paths: List<String>, val circles: List<SessionIconCircle> = emptyList())
data class SessionIconCircle(val cx: Double, val cy: Double, val r: Double)

/**
 * Our own line icons for a session on the tab bar (24x24 grid, 1.75 stroke, round caps and joins). The one canonical file is
 * `packages/plugin-sdk/src/ui/session-icons/session-icons.json`; [SessionIconData] is its generated copy
 * (`apps/android/scripts/gen_session_icons.py`) and `SessionIconsParityTest` fails when they differ. The iPhone app and the
 * desktop draw from the same file, and a session's default pick is the same on all of them.
 */
object SessionIcons {
    /** The set, in the file's order (the default pick depends on this order). */
    val all: List<SessionIconDef> get() = SessionIconData.icons
    val ids: List<String> get() = all.map { it.id }
    fun def(id: String): SessionIconDef? = all.firstOrNull { it.id == id }
    fun isKnown(id: String?): Boolean = id != null && def(id) != null

    /** FNV-1a over the UTF-8 bytes of the text, 32 bits (offset 2166136261, prime 16777619), as an unsigned value in a Long. */
    fun fnv1a32(text: String): Long {
        var h = 2_166_136_261L
        for (b in text.toByteArray(Charsets.UTF_8)) {
            h = h xor (b.toLong() and 0xFF)
            h = (h * 16_777_619L) and 0xFFFFFFFFL
        }
        return h
    }

    /** The icon a session shows when it has none: `ids[fnv1a32(session id) % ids.size]`, in the file's order. */
    fun defaultId(session: String): String = all[(fnv1a32(session) % all.size).toInt()].id

    /** What a session draws: its own icon when the set has it, else the default pick (an id the set doesn't know falls back). */
    fun shown(icon: String?, session: String): String = if (isKnown(icon)) icon!! else defaultId(session)
}
