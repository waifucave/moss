package com.waifucave.moss.phone.ui.openui

import android.app.UiModeManager
import android.os.Build
import android.view.accessibility.AccessibilityManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.luminance
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import com.waifucave.moss.phone.ui.CardPalette
import com.waifucave.moss.phone.ui.MossTheme

/**
 * The accent a card wears by default (the desktop's `AccentContext`): the colour of the bot whose reply it is, set around the
 * reply's blocks by the host; null is neutral (the text colour), as an agent's reply has no bot face. A card's own `color`
 * replaces it for that card. Only the host can supply a custom face pin.
 */
val LocalCardAccent = staticCompositionLocalOf<String?> { null }

/** The colour a name draws in the current theme, or null when there is no name. */
@Composable
fun accentColour(name: String?): Color? =
    if (name == null || LocalNeutralReply.current) null else CardPalette.colour(name, MossTheme.colors.dark)

internal val LocalNeutralReply = staticCompositionLocalOf { false }
/** A coding session's reply, whose tables keep that app's look. */
internal val LocalCodingReply = staticCompositionLocalOf { false }

@Composable
internal fun neutralReply(): Boolean {
    val context = LocalContext.current
    return (Build.VERSION.SDK_INT >= 36 && context.getSystemService(AccessibilityManager::class.java)?.isHighContrastTextEnabled == true) ||
        (Build.VERSION.SDK_INT >= 34 && (context.getSystemService(UiModeManager::class.java)?.contrast ?: 0f) > 0f)
}

/** A coloured word needs more contrast than a control fill or chart mark. */
@Composable
internal fun accentText(name: String? = LocalCardAccent.current, minimum: Float = 4.5f): Color {
    val c = MossTheme.colors
    val fill = accentColour(name) ?: return c.text
    val base = c.card.luminance() + 0.05f
    for (i in 0..20) {
        val tone = lerp(fill, c.text, i / 20f)
        val light = tone.luminance() + 0.05f
        if (maxOf(light, base) / minOf(light, base) >= minimum) return tone
    }
    return c.text
}
