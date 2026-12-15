package com.waifucave.moss.phone.ui.openui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import com.waifucave.moss.phone.ui.CardPalette
import com.waifucave.moss.phone.ui.MossTheme

/**
 * The accent a card wears by default (the desktop's `AccentContext`): the colour of the bot whose reply it is, set around the
 * reply's blocks by the host; null is neutral (the text colour), as an agent's reply has no bot face. A card's own `color`
 * replaces it for that card. The value is one of the ten names ([CardPalette.NAMES]), never a raw colour.
 */
val LocalCardAccent = staticCompositionLocalOf<String?> { null }

/** The colour a name draws in the current theme, or null when there is no name. */
@Composable
fun accentColour(name: String?): Color? = if (name == null) null else CardPalette.colour(name, MossTheme.colors.dark)
