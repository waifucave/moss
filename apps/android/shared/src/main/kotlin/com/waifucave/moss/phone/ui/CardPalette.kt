package com.waifucave.moss.phone.ui

import androidx.compose.ui.graphics.Color
import com.waifucave.moss.phone.model.BotFaceSpec

/** The card palette (stub for the red-first run: no names, no colours, no accents). */
object CardPalette {
    val NAMES: List<String> = emptyList()
    fun name(value: String?): String? = null
    fun hex(name: String, dark: Boolean): String = ""
    fun colour(name: String, dark: Boolean): Color = Color.Unspecified
    val INK: Color = Color.Unspecified
    fun seriesColours(accent: String?, picks: List<String?>): List<String?> = picks
    fun botAccent(name: String?, face: BotFaceSpec?): String? = null
}
