package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.Canvas
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Color
import com.waifucave.moss.phone.model.PhoneApp
import androidx.compose.foundation.background
import androidx.compose.ui.Alignment
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.offset

internal enum class PhoneTab(val title: String, val icon: MossIcon) {
    Chat("Chat", MossIcon.Chat),
    Routines("Routines", MossIcon.Calendar),
    Library("Library", MossIcon.Library),
    Plugins("Plugins", MossIcon.Plugin),
    Computer("Environment", MossIcon.Laptop),
    Agents("Agents", MossIcon.Agent),
    Screen("Screen", MossIcon.Monitor),
    /** The blocks of all of them. */
    More("More", MossIcon.Grid),
    Home("Home", MossIcon.Home),
    Canvas("Canvas", MossIcon.Canvas),
    Environments("Environments", MossIcon.Monitor)
}

/** The bar as it is until the person pins something else ([BotPlacesBar]). */
internal val botTabs = listOf(PhoneTab.Chat, PhoneTab.Routines, PhoneTab.Library, PhoneTab.More)
internal val codeTabs = listOf(PhoneTab.Home, PhoneTab.Canvas, PhoneTab.Environments)

@Composable
internal fun PhoneTabs(tabs: List<PhoneTab>, selected: PhoneTab, select: (PhoneTab) -> Unit,
                       enabled: Boolean = true, content: @Composable () -> Unit) {
    val c = MossTheme.colors
    val show = enabled && !WindowInsets.isImeVisible
    val haptic = LocalHapticFeedback.current
    Box(Modifier.fillMaxSize().background(c.background)) {
        val space = if (show) 48.dp else 0.dp
        CompositionLocalProvider(LocalTabSpace provides space, LocalTabRest provides if (enabled) 48.dp else 0.dp) {
            Box(Modifier.fillMaxSize().then(if (show) Modifier.navigationBarsPadding() else Modifier)) { content() }
        }
        if (show) {
            if (tabs == codeTabs) Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().navigationBarsPadding().height(58.dp)
                .background(androidx.compose.ui.graphics.Brush.verticalGradient(
                    0f to c.background.copy(alpha = 0f), .38f to c.background.copy(alpha = .94f), 1f to c.background)))
            // Constrain the bar as a whole. Each Material navigation item owns its full
            // share of that width for touch, selection and accessibility.
            NavigationBar(
                modifier = Modifier.align(Alignment.BottomCenter).navigationBarsPadding()
                    .widthIn(max = 86.dp * tabs.size).fillMaxWidth().padding(horizontal = if (tabs.size > 4) 8.dp else 0.dp).height(48.dp).testTag("phone-tabs"),
                windowInsets = WindowInsets(0, 0, 0, 0),
                containerColor = androidx.compose.ui.graphics.Color.Transparent,
                tonalElevation = 0.dp,
            ) {
                tabs.forEach { tab ->
                    val active = tab == selected
                    NavigationBarItem(
                        selected = active,
                        onClick = {
                            if (!active) haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            select(tab)
                        },
                        modifier = Modifier.testTag("tab-" + tab.name),
                        colors = NavigationBarItemDefaults.colors(
                            indicatorColor = c.barPill, selectedIconColor = c.text, unselectedIconColor = c.text,
                        ),
                        // As on the iPhone: the chosen one is solid, the ones not chosen are the drawing in lines at half its strength.
                        icon = {
                            Box(Modifier.alpha(if (active) 1f else .5f)) {
                                when {
                                    tab == PhoneTab.Home -> CodeAppIcon(phoneText(tab.title))
                                    active -> SolidTabSign(tab.icon, phoneText(tab.title), Modifier.testTag("tab-solid"))
                                    else -> Icon(tab.icon.vector, phoneText(tab.title), modifier = Modifier.size(24.dp))
                                }
                            }
                        },
                    )
                }
            }
        }
    }
}

/** The rounded MOSS Code app tile, using the same master as the launch screen. */
@Composable
private fun CodeAppIcon(title: String) {
    Canvas(Modifier.size(25.dp).testTag("tab-code-icon").semantics { contentDescription = title }) {
        drawRoundRect(Color(0xFF221D1C), cornerRadius = CornerRadius(size.width * .225f))
        with(StartMark) { mark(center, size.width * .72f) { gold(PhoneApp.code, 1f) } }
    }
}

internal val LocalTabSpace = compositionLocalOf { 0.dp }

/** The same room, also while the bar is away for the keyboard: where the box comes to rest once the keyboard has gone ([overTabs]). */
internal val LocalTabRest = compositionLocalOf { 0.dp }

/** Room for the tab bar under what stands at the foot, as far as [keyboard] leaves it: the box comes down with the keyboard and stops where it stands over the bar. (It went down to
 *  the screen's edge and jumped up as the bar came, and a tap on the box at that moment pressed a tab.) */
@Composable
internal fun Modifier.overTabs(keyboard: WindowInsets): Modifier {
    val rest = LocalTabRest.current
    val edge = WindowInsets.navigationBars
    return if (rest == 0.dp) this else layout { measurable, constraints ->
        val above = (keyboard.getBottom(this) - edge.getBottom(this)).coerceAtLeast(0)
        val room = (rest.roundToPx() - above).coerceAtLeast(0)
        val its = measurable.measure(constraints.offset(vertical = -room))
        layout(its.width, its.height + room) { its.place(0, 0) }
    }
}

@Composable
internal fun PanelButton(open: () -> Unit, rail: Boolean = false) {
    // MOSS's thin rail of bots is chevrons; MOSS Code's sessions list keeps the panel's sign.
    RoundButton((if (rail) MossIcon.ChevronsRight else MossIcon.Sidebar).vector, phoneText("Open the side panel"), onClick = open)
}
