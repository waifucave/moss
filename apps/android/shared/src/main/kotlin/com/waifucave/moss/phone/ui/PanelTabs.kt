package com.waifucave.moss.phone.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.waifucave.moss.phone.model.CodePage
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.PanelCalls
import com.waifucave.moss.phone.vm.PanelTab
import com.waifucave.moss.phone.vm.PluginPanel
import com.waifucave.moss.phone.vm.TabWatchModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

/** The session whose panels are shown, and the way from one to another. */
internal class PanelRow(val model: ConversationModel, private val board: WorkBoard?) {
    fun go(to: PanelTab?) {
        board?.pages = emptyList()
        model.panelAction = null; model.page = null; model.pluginPanel = null
        when (to) {
            null -> {}
            is PanelTab.Added -> model.pluginPanel = to.panel
            is PanelTab.Own -> when (to.page) {
                CodePage.Overview -> board?.open(overview = true)
                CodePage.Tasks -> board?.open()
                CodePage.Files -> model.panelAction = CodeAction.Files
                CodePage.Changes -> model.panelAction = CodeAction.Changes
                CodePage.Options -> model.panelAction = CodeAction.Options
                else -> model.page = to.page
            }
        }
    }
}
internal val LocalPanels = compositionLocalOf<PanelRow?> { null }

/** The panels that are open, side by side over the one that is shown. [before]: asked before this one is left (words not saved yet). */
@Composable
internal fun PanelTabs(here: PanelTab, modifier: Modifier = Modifier, /** One alone too. */ always: Boolean = false, before: (() -> Unit) -> Unit = { it() }) {
    val row = LocalPanels.current ?: return
    val open = row.model.panels
    LaunchedEffect(here) { open.shows(here) }
    if (open.tabs.size < 2 && !always) return
    Row(modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).testTag("panel-tabs"), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        open.tabs.forEach { tab ->
            FilterChip(tab == here, { if (tab != here) before { row.go(tab) } }, label = { Text(tab.title) }, modifier = Modifier.testTag("panel-tab-" + tab.id), shape = CircleShape, border = null)
        }
        IconButton({ before { row.go(open.close(here)) } }, Modifier.testTag("panel-tab-close")) { Icon(MossIcon.Close.vector, phoneText("Close tab"), Modifier.size(18.dp), tint = MossTheme.colors.secondary) }
    }
}

/** A plugin's panel on a page of its own: drawn on the environment at this page's size, watched and taken over as a browser tab is. */
@Composable
internal fun PluginPanelPage(row: PanelRow, panel: PluginPanel) {
    val c = MossTheme.colors
    val client = row.model.engine
    fun shut() = row.go(null)
    val column = LocalPanelColumn.current
    val page: @Composable () -> Unit = {
        Column((if (column == null) Modifier.fillMaxSize().background(c.background).systemBarsPadding() else Modifier.fillMaxSize()).testTag("plugin-panel")) {
            if (column != null) PanelHead(PanelTab.Added(panel), ::shut)
            else {
                Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    NameText(panel.title, MossType.title, c.text, Modifier.weight(1f))
                    TextButton(::shut) { Text(phoneText("Done"), color = c.text) }
                }
                PanelTabs(PanelTab.Added(panel), Modifier.padding(horizontal = 16.dp))
            }
            BoxWithConstraints(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                // What stands under its picture: Take over and a line.
                val width = (maxWidth - 32.dp).value.toInt()
                val height = (maxHeight - 130.dp).value.toInt()
                var watched by remember(panel.id) { mutableStateOf<TabWatchModel?>(null) }
                var failed by remember(panel.id) { mutableStateOf(false) }
                var tries by remember(panel.id) { mutableIntStateOf(0) }
                LaunchedEffect(panel.id, width, height, tries) {
                    if (failed) return@LaunchedEffect
                    // The page has a size for a moment while it is turned.
                    if (watched != null) delay(400)
                    try {
                        val tab = client.host(PanelCalls.open(row.model.sessionID, panel.id, width, height))
                        if (watched?.tab?.id != tab.id) watched = TabWatchModel(tab, client)
                    } catch (e: CancellationException) { throw e } catch (_: Exception) { if (watched == null) failed = true }
                }
                val tab = watched
                when {
                    tab != null -> key(tab) { TabWatchBody(tab, again = { watched = null; tries++ }) }
                    failed -> EmptyState(MossIcon.Warning.vector, phoneText("Couldn’t open this panel"), action = phoneText("Try again") to { failed = false; tries++ })
                    else -> CircularProgressIndicator(color = c.secondary)
                }
            }
        }
    }
    if (column != null) Beside(column, page) else Dialog(::shut, DialogProperties(usePlatformDefaultWidth = false)) { page() }
}

/** Where a page is wide enough (a tablet) a panel stands beside the chat and its tab row, instead of in a window over them. */
internal class PanelColumn {
    internal class Drawn(val page: @Composable () -> Unit) { var locals by mutableStateOf<CompositionLocalContext?>(null) }
    /** The last one asked for is the one that is seen. */
    val drawn = mutableStateListOf<Drawn>()
}
/** The column, where there is room for one. */
internal val LocalPanelColumn = compositionLocalOf<PanelColumn?> { null }
private val BESIDE_FROM = 900.dp

/** [page] in the column, with all that is known where it was asked for. */
@Composable
internal fun Beside(column: PanelColumn, page: @Composable () -> Unit) {
    val now by rememberUpdatedState(page)
    val locals = currentCompositionLocalContext
    val drawn = remember(column) { PanelColumn.Drawn { now() } }
    SideEffect { if (drawn.locals !== locals) drawn.locals = locals }
    DisposableEffect(drawn) {
        column.drawn += drawn
        onDispose { column.drawn -= drawn }
    }
}

/** The app's page with the column beside it. */
@Composable
internal fun WithPanelColumn(page: @Composable () -> Unit) {
    val c = MossTheme.colors
    val room = LocalConfiguration.current.screenWidthDp.dp
    val column = remember { PanelColumn() }
    val drawn = column.drawn.lastOrNull()?.takeIf { room >= BESIDE_FROM }
    Row(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f).fillMaxHeight()) {
            CompositionLocalProvider(LocalPanelColumn provides column.takeIf { room >= BESIDE_FROM }, content = page)
        }
        if (drawn != null) {
            VerticalDivider(thickness = 0.5.dp, color = c.stroke)
            Box(Modifier.width((room * 0.42f).coerceIn(380.dp, 620.dp)).fillMaxHeight().background(c.background).statusBarsPadding().navigationBarsPadding().imePadding().testTag("panel-column")) {
                key(drawn) { drawn.locals?.let { CompositionLocalProvider(it) { drawn.page() } } }
            }
        }
    }
}

/** The one row over a panel beside the chat, as on the desktop: the tabs, and at its end the button that hides the panel, as high as the chat's own top buttons. */
@Composable
internal fun PanelHead(here: PanelTab, close: () -> Unit, /** On a page further in: Back leaves that one first. */ within: Boolean = false, before: (() -> Unit) -> Unit = { it() }) {
    val row = LocalPanels.current
    fun hide() = before { close(); row?.go(null) }
    BackHandler(!within) { hide() }
    Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(start = 12.dp, end = 16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        PanelTabs(here, Modifier.weight(1f), always = true, before = before)
        if (row != null) RoundButton(MossIcon.Plus.vector, phoneText("Session tools")) { before { row.go(null); row.model.page = CodePage.Tools } }
        Box(Modifier.testTag("hide-panel")) { RoundButton(MossIcon.Panel.vector, phoneText("Hide the panel")) { hide() } }
    }
}
