package com.waifucave.moss.phone.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.luminance
import com.waifucave.moss.phone.face.LivingBots
import com.waifucave.moss.phone.model.BotFaceSpec

/**
 * The colours a card may wear, by name: the desktop's card palette (plugins/moss/plugins/conversation/client/openui/palette.ts
 * and the card palette block of client/styles.css), value for value. The ten are the bots' face colours; each has one value for
 * the light theme and one for the dark. A name is the only way a card asks for a colour (an agent never gives a raw value), and an
 * unknown name is no name: the card keeps its default. The values live here and nowhere in `ui/openui`: the view only asks.
 * `CardPaletteTest` reads the desktop's stylesheet and holds all twenty values to it.
 */
object CardPalette {
    /** The bots' ten face colours, in the faces kit's own order (a fixed order is what the further series follow). */
    val NAMES = listOf("gold", "coral", "sky", "mint", "violet", "lagoon", "lime", "orchid", "ember", "iris")

    /** The bots' neutral colour, black in light mode and white in dark. A face brings it; an agent can't name it. */
    const val NEUTRAL = LivingBots.NEUTRAL

    private class Tone(val light: Int, val dark: Int)

    private val VALUES = mapOf(
        "gold" to Tone(0xA97715, 0xE5A72E),
        "coral" to Tone(0xEC421E, 0xF0694C),
        "sky" to Tone(0x1981E7, 0x4A9CEC),
        "mint" to Tone(0x2E906A, 0x3DBE8B),
        "violet" to Tone(0x8B68EE, 0x9A7BF0),
        "lagoon" to Tone(0x198E97, 0x1FB2BE),
        "lime" to Tone(0x708A27, 0xA2C73B),
        "orchid" to Tone(0xBE54CE, 0xC86FD6),
        "ember" to Tone(0xD15F0C, 0xF4893A),
        "iris" to Tone(0x5F70E2, 0x6878E4),
        NEUTRAL to Tone(0x141414, 0xFAFAFA),
    )

    /** A value as a colour name, or null when it is none of the ten nor the neutral one. */
    fun name(value: String?): String? {
        val n = value?.trim()?.lowercase() ?: return null
        return if (n in NAMES || n == NEUTRAL) n else null
    }

    /** The name's value as the stylesheet writes it, `#RRGGBB`. */
    fun hex(name: String, dark: Boolean): String {
        val p = VALUES.getValue(name)
        return "#%06X".format(if (dark) p.dark else p.light)
    }

    private val custom = Regex("#[a-fA-F0-9]{6}")

    /** Only the face, never an authored colour property, can supply a hex pin. */
    fun replyAccent(name: String?, face: BotFaceSpec?): String? =
        face?.color?.trim()?.takeIf { custom.matches(it) && !LivingBots.neutralHex(it) } ?: botAccent(name, face)

    fun inkFor(fill: Color): Color {
        val light = fill.luminance() + 0.05f
        return if (light / 0.05f >= 1.05f / light) INK else Color.White
    }

    fun colour(name: String, dark: Boolean): Color {
        if (custom.matches(name)) return Color(0xFF000000.toInt() or name.drop(1).toInt(16))
        val p = VALUES.getValue(name)
        return Color(0xFF000000.toInt() or (if (dark) p.dark else p.light))
    }

    /** What a filled control's text wears on a named colour: black, as the desktop's stylesheet has it for all ten. */
    val INK: Color = Color(0xFF000000.toInt())

    /** The same, with the neutral colour's: white on its black, black on its white. */
    fun inkOn(name: String?, dark: Boolean): Color = if (name == NEUTRAL && !dark) Color.White else INK

    /** The person's own bubble in a bot's conversation: white on the bot's colour. Both themes take the light one's value, on which white
     *  reads the same for all ten; the dark theme's are too pale for it. The neutral colour still flips. */
    fun bubble(name: String, dark: Boolean): Color = colour(name, dark && (name == NEUTRAL || name !in VALUES))
    fun bubbleInk(name: String, dark: Boolean): Color = when (name) { NEUTRAL -> inkOn(name, dark); in VALUES -> Color.White; else -> inkFor(colour(name, dark)) }

    /** An answer that says yes on a permission card: the bot's own bright colour in both looks (the owner, 2026-12-24), a black bot's the look's own. */
    fun answer(name: String?, dark: Boolean): Color? = name?.let { colour(it, dark || (it != NEUTRAL && it in VALUES)) }

    /** [colour] as words on [ground]: no further from itself than 4.5 to 1 needs. */
    fun readable(colour: Color, ground: Color, dark: Boolean): Color {
        val end = if (dark) Color.White else Color.Black
        for (i in 0..20) {
            val c = lerp(colour, end, i / 20f)
            val a = c.luminance() + 0.05f; val b = ground.luminance() + 0.05f
            if (maxOf(a, b) / minOf(a, b) >= 4.5f) return c
        }
        return end
    }

    /**
     * The colour each series of a chart wears (the desktop's `seriesColours`).
     * - With no accent (an agent's reply, which has no bot face), a series wears only the colour it picked; the others stay neutral.
     * - With an accent, the first series (without a pick) wears it, and the rest take the next names in the fixed order, skipping
     *   the accent and every name a series of this chart picked. When the names run out they begin again (still skipping the
     *   accent): every series also has its own dash and marker, so none depends on its hue.
     * `picks[i]` is what series `i` asked for.
     */
    fun seriesColours(accent: String?, picks: List<String?>): List<String?> {
        if (accent == null) return picks
        val taken = picks.filterNotNull().toSet()
        val free = NAMES.filter { it != accent && it !in taken }
        val cycle = NAMES.filter { it != accent }
        var next = 0
        return picks.mapIndexed { i, pick ->
            when {
                pick != null -> pick
                i == 0 -> accent
                else -> {
                    val name = if (free.isNotEmpty()) free[next % free.size] else cycle[next % cycle.size]
                    next += 1
                    name
                }
            }
        }
    }

    /**
     * The accent a card in this bot's reply wears: the faces kit's own bot for its name and pinned traits (the colour the face
     * shows), as one of the ten names. A face colour pinned as a hex is none of the ten, so its cards stay neutral (null).
     */
    fun botAccent(name: String?, face: BotFaceSpec?): String? =
        name(FaceLooks.get(name, face).colorName)
}
