package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.model.CodePage
import com.waifucave.moss.phone.model.HostRequest
import com.waifucave.moss.phone.model.ViewableTab
import com.waifucave.moss.phone.ui.phoneText
import org.json.JSONObject

/** A panel a plugin adds beside a coding session. Its environment draws it; the phone watches and uses it as it does a browser tab. [id]: `<plugin>#<key>`, handed back exactly. */
data class PluginPanel(val id: String, val title: String, val plugin: String)

object PanelCalls {
    fun list(session: String) = HostRequest("session.pluginPanels", JSONObject().put("id", session)) { o, visible ->
        o.getJSONArray("panels").let { a -> (0 until a.length()).map(a::getJSONObject) }.map { PluginPanel(it.getString("id"), visible(it.getString("title")), it.getString("plugin")) }
    }
    /** Opened again, it is the same tab, at this size (in points, within what the environment draws). */
    fun open(session: String, panel: String, width: Int, height: Int) =
        HostRequest("session.openPluginPanel", JSONObject().put("id", session).put("panel", panel).put("width", width.coerceIn(280, 2048)).put("height", height.coerceIn(280, 2048))) { o, visible ->
            val t = o.getJSONObject("tab")
            // (Its address is the app's own page: nothing to show.)
            ViewableTab(t.getString("id"), t.getString("computer"), ViewableTab.Owner.Other, visible(t.getString("title")), "",
                t.getJSONObject("viewport").getInt("width"), t.getJSONObject("viewport").getInt("height"), t.getBoolean("heldByUser"))
        }
}

/** One of a session's panels: MOSS's own, or a plugin's. */
sealed class PanelTab {
    data class Own(val page: CodePage) : PanelTab()
    data class Added(val panel: PluginPanel) : PanelTab()
    val title: String get() = when (this) { is Own -> phoneText(page.title); is Added -> panel.title }
    val id: String get() = when (this) { is Own -> page.name; is Added -> panel.id }
}

/** The panels of a session that are open: they stand side by side over the one that is shown. The iPhone's `WorkBoard.tabs`. */
class OpenPanels {
    var tabs by mutableStateOf(emptyList<PanelTab>())
        private set
    /** Those the plugins of the session's environment add. */
    var added by mutableStateOf(emptyList<PluginPanel>())
        private set
    /** Where the person was in the files, while their tab is open. */
    var folder: Pair<String, Boolean>? = null

    fun shows(tab: PanelTab) { if (tab !in tabs) tabs = tabs + tab }
    fun know(panels: List<PluginPanel>) {
        added = panels
        // One whose plugin is off now has no tab any more.
        tabs = tabs.filter { it !is PanelTab.Added || panels.any { p -> p.id == it.panel.id } }
    }
    /** The one that comes in its place: the one beside it, or none. */
    fun close(tab: PanelTab): PanelTab? {
        val at = tabs.indexOf(tab)
        tabs = tabs - tab
        if (tab == PanelTab.Own(CodePage.Files)) folder = null
        return if (at < 0) null else tabs.getOrNull(at) ?: tabs.lastOrNull()
    }
}
