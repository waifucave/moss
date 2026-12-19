package com.waifucave.moss.phone.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardDoubleArrowLeft
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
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
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f).fillMaxWidth().then(if (show)
            Modifier.consumeWindowInsets(WindowInsets.navigationBars.only(WindowInsetsSides.Bottom)) else Modifier)) {
            content()
        }
        if (show) NavigationBar(Modifier.testTag("phone-tabs"), containerColor = c.background, tonalElevation = 0.dp) {
            tabs.forEach { tab ->
                NavigationBarItem(selected = selected == tab, onClick = { select(tab) },
                    modifier = Modifier.testTag("tab-" + tab.name),
                    colors = NavigationBarItemDefaults.colors(selectedIconColor = c.text,
                        unselectedIconColor = c.secondary, indicatorColor = c.barPill),
                    icon = { Icon(tab.icon, tab.title) })
            }
        }
    }
}

@Composable
internal fun PanelButton(open: () -> Unit) {
    IconButton(onClick = open) { Icon(Icons.Filled.KeyboardDoubleArrowLeft, "Open the side panel", tint = MossTheme.colors.text) }
}
