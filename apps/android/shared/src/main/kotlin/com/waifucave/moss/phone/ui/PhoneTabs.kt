package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.background
import androidx.compose.ui.Alignment
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardDoubleArrowLeft
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp

internal enum class PhoneTab(val title: String, val icon: ImageVector) {
    Chat("Chat", Icons.Outlined.ChatBubbleOutline),
    Routines("Routines", Icons.Outlined.EventRepeat),
    Files("Files", Icons.Outlined.FolderOpen),
    Home("Home", Icons.Outlined.Home),
    Canvas("Canvas", Icons.Outlined.Hub),
    Environments("Environments", Icons.Outlined.Dns)
}

internal val botTabs = listOf(PhoneTab.Chat, PhoneTab.Routines, PhoneTab.Files)
internal val codeTabs = listOf(PhoneTab.Home, PhoneTab.Canvas, PhoneTab.Environments)

@Composable
internal fun PhoneTabs(tabs: List<PhoneTab>, selected: PhoneTab, select: (PhoneTab) -> Unit,
                       enabled: Boolean = true, content: @Composable () -> Unit) {
    val c = MossTheme.colors
    val show = enabled && !WindowInsets.isImeVisible
    val haptic = LocalHapticFeedback.current
    Box(Modifier.fillMaxSize().background(c.background)) {
        val space = if (show) 48.dp else 0.dp
        CompositionLocalProvider(LocalTabSpace provides space) {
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
                    .widthIn(max = 258.dp).fillMaxWidth().height(48.dp).testTag("phone-tabs"),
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
                            indicatorColor = c.barPill, selectedIconColor = c.text, unselectedIconColor = c.secondary,
                        ),
                        icon = { Icon(tab.icon, tab.title, modifier = Modifier.size(24.dp)) },
                    )
                }
            }
        }
    }
}

internal val LocalTabSpace = compositionLocalOf { 0.dp }

@Composable
internal fun PanelButton(open: () -> Unit) {
    RoundButton(Icons.Filled.KeyboardDoubleArrowLeft, "Open the side panel", onClick = open)
}
