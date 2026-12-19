package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.*
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.core.snap
import androidx.compose.foundation.background
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.IntOffset
import kotlin.math.roundToInt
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
    val still = LocalStill.current || animationsOff()
    val index = tabs.indexOf(selected).coerceAtLeast(0)
    val progress by animateFloatAsState(index.toFloat(), if (still) snap() else tween(220), label = "Tab selection")
    Box(Modifier.fillMaxSize().background(c.background)) {
        val space = if (show) 48.dp else 0.dp
        CompositionLocalProvider(LocalTabSpace provides space) {
            Box(Modifier.fillMaxSize().then(if (show) Modifier.navigationBarsPadding() else Modifier)) { content() }
        }
        if (show) {
            Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().navigationBarsPadding().height(58.dp)
                .background(androidx.compose.ui.graphics.Brush.verticalGradient(
                    0f to c.background.copy(alpha = 0f), .38f to c.background.copy(alpha = .94f), 1f to c.background)))
            BoxWithConstraints(Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 2.dp)
                .widthIn(max = 258.dp).fillMaxWidth().height(46.dp).testTag("phone-tabs")) {
                val slot = maxWidth / tabs.size
                Box(Modifier.offset { IntOffset((progress * slot.toPx()).roundToInt(), 0) }
                    .width(slot).height(44.dp).padding(horizontal = 4.dp)
                    .background(c.barPill, CircleShape))
                Row(Modifier.fillMaxSize().selectableGroup()) {
                    tabs.forEach { tab ->
                        val active = tab == selected
                        Box(Modifier.weight(1f).fillMaxHeight().clip(CircleShape)
                            .testTag("tab-" + tab.name)
                            .selectable(selected = active, role = Role.Tab, onClick = {
                                if (!active) haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                select(tab)
                            }).semantics { contentDescription = tab.title },
                            contentAlignment = Alignment.Center) {
                            Icon(tab.icon, null, tint = if (active) c.text else c.secondary, modifier = Modifier.size(25.dp))
                        }
                    }
                }
            }
        }
    }
}

internal val LocalTabSpace = compositionLocalOf { 0.dp }

@Composable
internal fun PanelButton(open: () -> Unit) {
    IconButton(onClick = open) { Icon(Icons.Filled.KeyboardDoubleArrowLeft, "Open the side panel", tint = MossTheme.colors.text) }
}
