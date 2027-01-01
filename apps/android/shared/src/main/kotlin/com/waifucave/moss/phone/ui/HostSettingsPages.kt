package com.waifucave.moss.phone.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.SettingsModel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// Settings' own pages of the paired environment, in the rows and words of the desktop's Settings (plugins/moss/plugins/settings/client)
// and the look of this phone's. The same pages as the iPhone's `HostSettingsPages.swift`.

/** A page behind a row of one of the environment's tabs. */
internal sealed class HostPage {
    data class Plugin(val id: String) : HostPage()
    data object ModelPlugins : HostPage()
    data class Tools(val server: String) : HostPage()
    data class Tool(val server: String, val name: String) : HostPage()
    data object AddProvider : HostPage()
    data class Provider(val id: String, val name: String) : HostPage()
    data class Secret(val name: String?) : HostPage()
    data class Device(val id: String) : HostPage()
    /** The Account tab's own pages: the guide's steps, the environment's settings file, and the plan and what was used. */
    data object Setup : HostPage()
    data object SettingsFile : HostPage()
    data object Usage : HostPage()
    /** What other coding agents have set up on the environment. */
    data object OtherAgents : HostPage()

    fun title(model: SettingsModel): String = when (this) {
        is Plugin -> model.host.plugins.firstOrNull { it.id == id }?.name ?: phoneText("Plugin")
        ModelPlugins -> phoneText("Model providers")
        is Tools -> model.host.tools?.firstOrNull { it.server == server }?.name ?: phoneText("Tools")
        is Tool -> model.host.tools?.firstOrNull { it.server == server }?.tools?.firstOrNull { it.name == name }?.title ?: phoneText("Tool")
        AddProvider -> phoneText("Add a provider")
        is Provider -> name
        is Secret -> name ?: phoneText("Add a secret")
        is Device -> model.host.devices.firstOrNull { it.id == id }?.name ?: phoneText("Device")
        Setup -> phoneText("Setup guide")
        SettingsFile -> phoneText("Settings file")
        Usage -> phoneText("Usage")
        OtherAgents -> phoneText("From other agents")
    }
}

private const val TOOLS_HELP = "Ask follows your environment's level. Always block refuses every use, and the bot is told. A tool that only reads may run without a card at Ask; a connector's tool at Ask shows a card each time below Fully automatic. An always-allowed tool also runs in routines, and after its plugin is updated."
private const val OFFERED_HELP = "Off hides a tool and refuses calls to it. On demand lets bots look it up when they need it. Always on gives it to them from the start."

/** A quiet line under a row: what became of its last change. */
@Composable
internal fun HostNote(text: String?, modifier: Modifier = Modifier) {
    if (text != null) Text(phoneText(text), style = MossType.footnote, color = MossTheme.colors.secondary, modifier = modifier.padding(horizontal = 16.dp, vertical = 4.dp))
}

/** A group's heading with its question mark. */
@Composable
private fun HelpHeader(title: String, help: String) {
    var open by remember { mutableStateOf(false) }
    val c = MossTheme.colors
    Row(verticalAlignment = Alignment.CenterVertically) {
        SettingsSectionHeader(title, end = 0.dp)
        IconButton(onClick = { open = true }, modifier = Modifier.padding(top = 14.dp).size(40.dp)) {
            Icon(MossIcon.Help.vector, phoneText("About {0}", title), tint = c.secondary, modifier = Modifier.size(16.dp))
        }
    }
    if (open) AlertDialog(onDismissRequest = { open = false }, title = { Text(title) }, text = { Text(phoneText(help)) },
        confirmButton = { TextButton(onClick = { open = false }) { Text("OK", color = c.text) } }, containerColor = c.card)
}

/** A row that opens a page: its name, one quiet line and the value at its end. */
@Composable
internal fun PageRow(title: String, line: String = "", value: String = "", tag: String, whole: Boolean = false, open: () -> Unit) {
    val c = MossTheme.colors
    // Beside large text there is no room: a line that is read whole has the value under it.
    val under = whole && largeText()
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).testTag(tag).clickable(role = Role.Button, onClick = open).padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(Modifier.weight(1f)) {
            FadingText(title, MossType.body, c.text, maxLines = 2)
            if (whole) Text(line, style = MossType.line, color = c.secondary)
            else if (line.isNotEmpty()) FadingText(line, MossType.line, c.secondary, maxLines = 2)
            if (under && value.isNotEmpty()) Text(value, style = MossType.line, color = c.secondary)
        }
        if (!under && value.isNotEmpty()) FadingText(value, MossType.body, c.secondary, maxLines = 2, modifier = Modifier.widthIn(max = 170.dp))
        Icon(MossIcon.ChevronRight.vector, null, tint = c.secondary, modifier = Modifier.size(18.dp))
    }
}

@Composable
internal fun PressRow(title: String, tag: String, destructive: Boolean = false, enabled: Boolean = true, press: () -> Unit) {
    val c = MossTheme.colors
    Text(title, style = MossType.body, color = if (!enabled) c.secondary else if (destructive) c.destructive else c.text,
        modifier = Modifier.fillMaxWidth().testTag(tag).clickable(enabled = enabled, role = Role.Button, onClick = press).heightIn(min = 52.dp).padding(horizontal = 16.dp, vertical = 15.dp))
}

@Composable
private fun SwitchRow(title: String, on: Boolean, enabled: Boolean, tag: String, change: (Boolean) -> Unit) {
    SettingsLabeledRow(label = title) { SettingsSwitch(on, enabled, Modifier.testTag(tag).semantics { contentDescription = title }, change) }
}

/** A row's value with the system's menu of what it may be. */
@Composable
internal fun <T> MenuRow(label: String, current: String, options: List<Pair<T, String>>, selected: T?, tag: String, help: String? = null, pick: (T) -> Unit) {
    val c = MossTheme.colors
    var open by remember { mutableStateOf(false) }
    var asking by remember { mutableStateOf(false) }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f).testTag(tag)) {
            SettingsLabeledRow(label = label) {
                Box {
                    FadingMenuTrigger(label = label, currentTitle = current, onClick = { open = true })
                    DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = c.card) {
                        options.forEach { (value, title) ->
                            DropdownMenuItem(text = {
                                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    FadingText(title, MossType.body, c.text, maxLines = 2, modifier = Modifier.weight(1f))
                                    if (value == selected) Icon(MossIcon.Check.vector, null, tint = c.text, modifier = Modifier.size(18.dp))
                                }
                            }, onClick = { open = false; pick(value) })
                        }
                    }
                }
            }
        }
        if (help != null) IconButton(onClick = { asking = true }, modifier = Modifier.padding(end = 8.dp).size(40.dp)) {
            Icon(MossIcon.Help.vector, phoneText("About {0}", label), tint = c.secondary, modifier = Modifier.size(16.dp))
        }
    }
    if (asking && help != null) AlertDialog(onDismissRequest = { asking = false }, title = { Text(label) }, text = { Text(phoneText(help)) },
        confirmButton = { TextButton(onClick = { asking = false }) { Text("OK", color = c.text) } }, containerColor = c.card)
}

// The tabs

/** What the environment's own pages add to a tab, or draw in its place; false when the tab is the settings list's alone. */
@Composable
internal fun HostTab(id: String, model: SettingsModel, now: Long, open: (HostPage) -> Unit) {
    when (id) {
        "plugins" -> PluginsTab(model, open)
        "tools" -> ToolsTab(model, open)
        "opensky" -> AppsLine(model)
        "privacy" -> PrivateFilesTab(model)
        "devices" -> DevicesTab(model, now, open)
    }
}

/** What OpenSky's list says over its rows, or in their place before the first answer. */
@Composable
private fun AppsLine(model: SettingsModel) {
    val none = model.tabs.firstOrNull { it.id == "opensky" }?.entries.isNullOrEmpty()
    Text(if (none) phoneText("The apps your bots ask to use show up here.") else phoneText("Always allow and Refuse count for all bots and agents. Ask shows you a card."),
        style = MossType.footnote, color = MossTheme.colors.secondary, modifier = Modifier.padding(horizontal = 32.dp, vertical = 8.dp))
}

@Composable
private fun PluginsTab(model: SettingsModel, open: (HostPage) -> Unit) {
    val all = model.host.plugins
    val advanced = model.app == PhoneApp.code && model.there == null && "plugins" in model.client.code.controls.collectAsState().value.features
    var catalog by remember { mutableStateOf(false) }
    var kind by remember { mutableIntStateOf(0) }
    if (advanced) {
        TextButton({ catalog = true }, modifier = Modifier.padding(horizontal = 16.dp)) { Text(phoneText("Catalogue and updates")) }
        AdvancedChoice(phoneText("Show"), listOf(phoneText("All"), phoneText("Installed by you"), phoneText("Connectors"), phoneText("Model providers"), phoneText("Built in")), kind) { kind = it }
        if (catalog) PluginCatalogue(model.client.code, { catalog = false }) { catalog = false; open(HostPage.Plugin(it)) }
    }
    val shown = if (!advanced) all else all.filter { p -> when (kind) {
        1 -> p.source != "bundled"; 2 -> p.setUp != null && !p.provider; 3 -> p.provider; 4 -> p.source == "bundled"; else -> true
    } }.sortedBy { it.source == "bundled" }
    val (many, rest) = shown.partition { it.provider }
    HelpHeader(phoneText("Installed plugins"), phoneText("Each runs with only the OKs you gave it. Turn one off to stop everything it adds."))
    SettingsGroup {
        rest.forEach { PluginRow(it, open) }
        if (many.isNotEmpty()) PageRow(phoneText("Model providers"), value = "${many.size}", tag = "settings-model-plugins") { open(HostPage.ModelPlugins) }
    }
    OnePicksSection(model)
}

@Composable
private fun PluginRow(plugin: HostPlugin, open: (HostPage) -> Unit) {
    val c = MossTheme.colors
    if (plugin.notYet) Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp).semantics(mergeDescendants = true) {}) {
        FadingText(plugin.name, MossType.body, c.secondary, maxLines = 2)
        Text(phoneText("Not available in this build yet"), style = MossType.line, color = c.secondary)
    } else PageRow(plugin.name, plugin.reason.orEmpty(), phoneText(plugin.state.words), "settings-plugin-${plugin.id}") { open(HostPage.Plugin(plugin.id)) }
}

@Composable
private fun ToolsTab(model: SettingsModel, open: (HostPage) -> Unit) {
    LaunchedEffect(model) { model.host.loadTools() }
    val groups = model.host.tools
    val issue = model.host.readNotes["tools"]
    HelpHeader(phoneText("What each tool may do"), TOOLS_HELP)
    SettingsGroup {
        ReadAgain(issue) { model.host.loadTools() }
        when {
            groups == null && issue != null -> Unit
            groups == null -> Box(Modifier.fillMaxWidth().height(52.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(Modifier.size(20.dp), color = MossTheme.colors.secondary, strokeWidth = 2.dp) }
            groups.isEmpty() -> QuietRow(phoneText("No plugin gives your bots tools yet."))
            else -> groups.forEach { g ->
                PageRow(g.name, if (g.tools.any { it.isNew }) phoneText("It has new tools") else "", g.permission?.let { phoneText(it.title) } ?: phoneText("Mixed"), "settings-tools-${g.server}") { open(HostPage.Tools(g.server)) }
            }
        }
    }
    HostNote(phoneText("Always allow runs a tool without asking, for every bot here."), Modifier.padding(horizontal = 16.dp))
}

@Composable
internal fun ReadAgain(words: String?, retry: suspend () -> Unit) {
    if (words == null) return
    val scope = rememberCoroutineScope()
    QuietRow(words)
    PressRow(phoneText("Try again"), "settings-read-again") { scope.launch { retry() } }
}

@Composable
internal fun QuietRow(text: String) = Text(text, style = MossType.body, color = MossTheme.colors.secondary, modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp))

@Composable
private fun PrivateFilesTab(model: SettingsModel) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val host = model.host
    var draft by remember { mutableStateOf("") }
    fun add() { val typed = draft; scope.launch { if (host.addPrivate(typed) && draft == typed) draft = "" } }
    HelpHeader(phoneText("Private files"), phoneText("Bots and coding sessions can't read these on this environment. A folder covers everything in it."))
    SettingsGroup {
        if (host.rules.isEmpty()) QuietRow(phoneText("No private files yet."))
        host.rules.forEach { r ->
            key(r.rule) {
                Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    FadingText(r.place, MossType.body, c.text, maxLines = 2, modifier = Modifier.weight(1f))
                    TextButton(onClick = { scope.launch { host.removePrivate(r) } }, enabled = "reads:${r.rule}" !in host.busy,
                        modifier = Modifier.semantics { contentDescription = phoneText("Remove {0}", r.place) }) { Text(phoneText("Remove"), style = MossType.line, color = c.secondary) }
                }
                HostNote(host.notes["reads:${r.rule}"])
            }
        }
    }
    SettingsSectionHeader(phoneText("Folder or file"))
    SettingsGroup {
        Row(Modifier.fillMaxWidth().padding(start = 6.dp, end = 8.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            CompactSettingField(draft, { draft = it }, "~/Private", KeyboardType.Uri, alignEnd = false, onDone = ::add,
                modifier = Modifier.weight(1f).testTag("settings-private-field").semantics { contentDescription = phoneText("Folder or file") })
            TextButton(onClick = ::add, enabled = draft.isNotBlank(), modifier = Modifier.testTag("settings-private-add")) { Text(phoneText("Add"), style = MossType.line, color = if (draft.isBlank()) c.secondary else c.text) }
        }
        HostNote(host.notes["reads.add"])
    }
}

/** Under the stored keys: adding a provider, and in MOSS the secrets saved for the bots. */
@Composable
internal fun KeysTabMore(model: SettingsModel, open: (HostPage) -> Unit) {
    Spacer(Modifier.height(16.dp))
    SettingsGroup { PageRow(phoneText("Add a provider"), tag = "settings-add-provider") { open(HostPage.AddProvider) } }
    if (model.app != PhoneApp.moss) return
    LaunchedEffect(model) { model.host.loadSecrets() }
    HelpHeader(phoneText("Saved secrets"), phoneText("Passwords and tokens for your bots. A bot uses one by its name and never sees it."))
    SettingsGroup {
        ReadAgain(model.host.readNotes["secrets"]) { model.host.loadSecrets() }
        model.host.secrets.orEmpty().forEach { s ->
            val used = s.lastUsed?.let { phoneText("Last used ") + java.text.DateFormat.getDateInstance(java.text.DateFormat.MEDIUM, PhoneWords.locale).format(java.util.Date(it)) }
            PageRow(s.name, listOfNotNull(s.purpose.ifEmpty { null }, used).joinToString(" · "), tag = "settings-secret-${s.name}") { open(HostPage.Secret(s.name)) }
        }
        PageRow(phoneText("Add a secret"), tag = "settings-add-secret") { open(HostPage.Secret(null)) }
    }
}

@Composable
private fun DevicesTab(model: SettingsModel, now: Long, open: (HostPage) -> Unit) {
    if (model.host.devices.any { it.isCaller }) HelpHeader(phoneText("Your devices"), phoneText("Your devices are one group: pair a new one with any of them and all have it. A device you remove, or that leaves, is out on all of them. The main environment runs your bots. Each change asks you on a card first."))
    else HelpHeader(phoneText("Paired devices"), phoneText("Every device sees every bot. The main environment runs them. Removing a device or choosing another main environment asks you on a card first."))
    SettingsGroup {
        model.host.devices.forEach { d -> PageRow(d.name, deviceLine(d, now, apps = false, paired = d.isTwin(model.host.devices)), whole = true, value = if (d.isMain) phoneText("Main") else if (d.isCaller) phoneText("This device") else "", tag = "settings-device-${d.id}") { open(HostPage.Device(d.id)) } }
    }
}

/** What it is and whether it is on; its own page (`apps`) names the apps it has too. */
internal fun deviceLine(d: HostDevice, now: Long, apps: Boolean = true,
                       /** When it was paired, where two of one name have to be told apart. */
                       paired: Boolean = false): String =
    if (d.isUnconfirmed) phoneText("{0} · Not confirmed, so it isn't let in", phoneText(d.kind.name)) else
    (listOf(phoneText(d.kind.name)) + (if (apps) d.apps else emptyList()).map { if (it == PhoneApp.moss) "MOSS" else "MOSS Code" } +
        listOfNotNull(d.added?.takeIf { paired }?.let { phoneText("Paired ") + java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.MEDIUM, java.text.DateFormat.SHORT).format(java.util.Date(it)) }) +
        if (d.online) phoneText("Online now") else d.lastSeen?.let { phoneText("Last seen ") + TimeText.divider(it, now) } ?: phoneText("Not seen yet")).joinToString(" · ")

// The pages behind the rows

@Composable
internal fun HostPageBody(page: HostPage, model: SettingsModel, now: Long, open: (HostPage) -> Unit, back: (Int) -> Unit, field: @Composable (SettingsEntry) -> Unit) {
    Spacer(Modifier.height(16.dp))
    when (page) {
        is HostPage.Plugin -> PluginPage(page.id, model, field)
        HostPage.ModelPlugins -> SettingsGroup { model.host.plugins.filter { it.provider }.forEach { PluginRow(it, open) } }
        is HostPage.Tools -> PluginToolsPage(page.server, model, open)
        is HostPage.Tool -> ToolPage(page.server, page.name, model)
        HostPage.AddProvider -> AddProviderPage(model, open)
        is HostPage.Provider -> ProviderKeyPage(page.id, model) { back(2) }
        is HostPage.Secret -> SecretPage(page.name, model) { back(1) }
        is HostPage.Device -> DevicePage(page.id, model, now)
        HostPage.OtherAgents -> OtherAgentsPage(model)
        // (The settings screen draws these with what only it has.)
        HostPage.Setup, HostPage.SettingsFile, HostPage.Usage -> {}
    }
}

/** One plugin: its switch, its own fields, its notifications, and removing it, which the engine asks about on its card. */
@Composable
private fun PluginPage(id: String, model: SettingsModel, field: @Composable (SettingsEntry) -> Unit) {
    val scope = rememberCoroutineScope()
    val host = model.host
    val there = model.there
    LaunchedEffect(id) { if (there == null) { host.loadMuted(); host.loadTools() } }
    // Opened from a card, before the environment has answered.
    val plugin = host.plugins.firstOrNull { it.id == id } ?: return if (!host.checked) Waits(model)
        else SettingsGroup {
            val issue = host.readNotes["pages"]
            if (issue != null) ReadAgain(issue) { host.refresh() } else QuietRow(phoneText("This plugin was removed."))
        }
    val up = plugin.setUp
    val here = model.named ?: phoneText("your environment")
    val fields = model.fieldsOf(id)
    SettingsGroup {
        SwitchRow(if (up == null) plugin.name else phoneText("Turn on"), plugin.enabled, "plugin:$id" !in host.busy, "settings-plugin-switch") { on -> scope.launch { host.setPlugin(plugin, on) } }
        if (plugin.state != HostPlugin.State.running && plugin.state != HostPlugin.State.off) HostNote(plugin.state.words)
        HostNote(plugin.reason)
        HostNote(host.notes["plugin:$id"])
        if (plugin.macAsks && !plugin.enabled) HostNote(phoneText("macOS asks on {0}. Connect it there: MOSS, Settings, Plugins.", here), Modifier.padding(bottom = 8.dp))
        if (up == null) fields.forEach { key(it.id) { field(it) } }
        val muted = host.muted
        if (plugin.mutable) ReadAgain(host.readNotes["muted"]) { host.loadMuted() }
        if (plugin.mutable && muted != null) {
            SwitchRow(phoneText("Notifications"), id !in muted, "mute:$id" !in host.busy, "settings-plugin-notifications") { on -> scope.launch { host.setMuted(plugin, !on) } }
            HostNote(host.notes["mute:$id"])
        }
    }
    if (up != null) {
        SetUpSteps(up.steps)
        if (fields.isNotEmpty()) {
            SettingsSectionHeader(phoneText("Settings")); SettingsGroup { fields.forEach { key(it.id) { field(it) } } }
            model.place?.let { Text(it, style = MossType.footnote, color = MossTheme.colors.secondary, modifier = Modifier.padding(start = 37.dp, top = 6.dp, end = 32.dp).testTag("settings-set-up-place")) }
        }
        if (up.signIn) SignIns(plugin, model, here)
    }
    ToolsOfPlugin(model, id)
    if (model.app == PhoneApp.code && there == null && "plugins" in model.client.code.controls.collectAsState().value.features) {
        var advanced by remember { mutableStateOf(false) }
        TextButton({ advanced = true }, Modifier.padding(horizontal = 16.dp).testTag("settings-plugin-access")) { Text(phoneText("Version and access")) }
        if (advanced) PluginAccess(model, plugin) { advanced = false }
        if ("pluginLog" in model.client.code.controls.collectAsState().value.features) {
            var showingLog by remember(id) { mutableStateOf(false) }
            TextButton({ showingLog = true }, Modifier.padding(horizontal = 16.dp).testTag("plugin-log")) { Text(phoneText("Plugin log")) }
            if (showingLog) BottomSheet(plugin.name, "plugin-log-view", { showingLog = false }) {
                var revision by remember { mutableIntStateOf(0) }
                TextButton({ revision++ }) { Text(phoneText("Refresh")) }
                CodeRead(id to revision, {
                    model.client.host(HostRequest("plugin.get", org.json.JSONObject().put("id", id).put("logTail", true)) { reply, visible ->
                        val lines = reply.getJSONObject("plugin").getJSONArray("logTail")
                        List(lines.length()) { visible(lines.getString(it)) }
                    })
                }) { lines ->
                    if (lines.isEmpty()) CodeNote(phoneText("No log entries yet."))
                    else androidx.compose.foundation.text.selection.SelectionContainer {
                        Text(lines.joinToString("\n"), style = MossType.footnote.copy(fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace), color = MossTheme.colors.text)
                    }
                }
            }
        }
    }
    if (plugin.removable && there == null) {
        Spacer(Modifier.height(22.dp))
        SettingsGroup {
            PressRow(phoneText("Remove plugin"), "settings-plugin-remove", destructive = true, enabled = "remove:$id" !in host.busy) { scope.launch { host.remove(plugin) } }
            HostNote(host.notes["remove:$id"])
        }
    }
}

/** What the person does once before a connector works, in the maker's order; a step with a page has its button. */
@Composable
private fun SetUpSteps(steps: List<PluginSetUp.Step>) {
    val c = MossTheme.colors
    val browser = LocalUriHandler.current
    SettingsSectionHeader(phoneText("Before it works"))
    SettingsGroup {
        steps.forEachIndexed { i, step ->
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("${i + 1}", style = MossType.body, color = c.secondary)
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(phoneText(step.text), style = MossType.body, color = c.text)
                    step.page?.let { page ->
                        TextButton(onClick = { runCatching { browser.openUri(page) } }, modifier = Modifier.heightIn(min = 44.dp).testTag("settings-set-up-page"), shape = CircleShape,
                            colors = ButtonDefaults.textButtonColors(containerColor = c.text.copy(alpha = if (c.dark) 0.12f else 0.07f), contentColor = c.text), contentPadding = PaddingValues(horizontal = 16.dp)) { Text(phoneText("Open the page"), style = MossType.body) }
                    }
                }
            }
        }
    }
}

/** The sign-ins that follow. The maker's page sends the person back to an address on the environment, so none begins on this phone. */
@Composable
private fun SignIns(plugin: HostPlugin, model: SettingsModel, here: String) {
    val host = model.host
    // Made there, seen here.
    if (plugin.enabled) LaunchedEffect(plugin.id) {
        while (true) {
            host.loadSignIns(plugin.id)
            if (host.signIns[plugin.id].let { all -> !all.isNullOrEmpty() && all.all { it.signedIn } }) break
            delay(4_000)
        }
    }
    val all = if (plugin.enabled) host.signIns[plugin.id].orEmpty() else emptyList()
    SettingsSectionHeader(phoneText("Sign-ins"))
    SettingsGroup {
        val op = rememberSheetOperation()
        op.Status()
        all.forEach { auth ->
            FadingDetailRow(auth.name ?: plugin.name, auth.words)
            if (auth.signedIn && model.app == PhoneApp.code && model.there == null && "plugins" in model.client.code.controls.collectAsState().value.features) {
                TextButton(enabled = !op.busy, onClick = {
                    op.run { op.notice = phoneText(model.client.code.signOut(plugin.id, auth.index).words); host.loadSignIns(plugin.id) }
                }) { Text(phoneText("Sign out")) }
            }
        }
        val issue = host.readNotes["signIn:${plugin.id}"]
        if (plugin.enabled && issue != null) ReadAgain(issue) { host.loadSignIns(plugin.id) }
        else if (all.isEmpty() || all.any { !it.signedIn }) Text(phoneText("Finish the sign-in on {0}: MOSS, Settings, Plugins, {1}.", here, plugin.name), style = MossType.body, color = MossTheme.colors.secondary,
            modifier = Modifier.testTag("settings-sign-in-there").padding(horizontal = 16.dp, vertical = 14.dp))
    }
}

/** Said where the environment's settings will stand, until they do. */
@Composable
internal fun Waits(model: SettingsModel) {
    val text = model.waitingText ?: return
    val scope = rememberCoroutineScope()
    val c = MossTheme.colors
    SettingsGroup {
        Row(Modifier.fillMaxWidth().testTag("settings-waiting").padding(horizontal = 16.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            if (model.waiting == SettingsModel.Waiting.loading) CircularProgressIndicator(Modifier.size(20.dp), color = c.secondary, strokeWidth = 2.dp)
            Text(text, style = MossType.body, color = c.secondary)
        }
        if (model.waiting == SettingsModel.Waiting.failed) PressRow(phoneText("Try again"), "settings-try-again") { scope.launch { model.reloadSettings() } }
    }
}

/** The two choices of a tool, or of every tool of a plugin (`tool` null). */
@Composable
private fun ToolChoices(model: SettingsModel, server: String, tool: String?, permission: ToolPermission?, offers: Boolean, availability: ToolAvailability?, declared: ToolAvailability?) {
    val scope = rememberCoroutineScope()
    val host = model.host
    MenuRow(phoneText("What it may do"), permission?.let { phoneText(it.title) } ?: phoneText("Mixed"), ToolPermission.entries.map { it to phoneText(it.title) }, permission, "settings-tool-permission") { scope.launch { host.setTool(server, tool, it) } }
    if (offers) MenuRow(phoneText("Offered"), availability?.let { phoneText(it.title) } ?: phoneText("Mixed"), ToolAvailability.entries.map { it to if (it == declared) phoneText("{0} (default)", phoneText(it.title)) else phoneText(it.title) }, availability, "settings-tool-offered",
        if (availability == ToolAvailability.OnDemand) phoneText("{0} A conversation already running may keep it loaded until it starts over.", phoneText(OFFERED_HELP)) else OFFERED_HELP) { scope.launch { host.setTool(server, tool, it) } }
    HostNote(host.toolNote(server, tool))
}

@Composable
private fun PluginToolsPage(server: String, model: SettingsModel, open: (HostPage) -> Unit) {
    val group = model.host.tools?.firstOrNull { it.server == server }
    LaunchedEffect(server) { if (group == null) model.host.loadTools() }
    if (group == null) return ReadAgain(model.host.readNotes["tools"]) { model.host.loadTools() }
    SettingsSectionHeader(phoneText("All tools"))
    SettingsGroup { ToolChoices(model, server, null, group.permission, group.offers, group.availability, null) }
    group.parts.forEach { part ->
        SettingsSectionHeader(part.title?.let { phoneText(it) } ?: phoneText("Each tool"))
        SettingsGroup {
            HostNote(group.unmarkedLine, Modifier.padding(top = 10.dp))
            if (part.title != null) GroupChoice(model, server, part)
            part.tools.forEach { t ->
                val offered = when (t.availability) { null -> ""; ToolAvailability.Off -> phoneText("Not offered"); else -> phoneText(t.availability.title) }
                PageRow(t.title, if (t.isNew) phoneText("New") else offered, phoneText(t.permission.title), "settings-tool-${t.name}") { open(HostPage.Tool(server, t.name)) }
            }
        }
    }
}

/** One choice for every tool of a group. */
@Composable
private fun GroupChoice(model: SettingsModel, server: String, part: HostToolPart) {
    val scope = rememberCoroutineScope()
    if (part.tools.size > 1) MenuRow(phoneText("All {0} tools", part.tools.size), part.permission?.let { phoneText(it.title) } ?: phoneText("Mixed"), ToolPermission.entries.map { it to phoneText(it.title) }, part.permission, "settings-tools-${part.id}") { scope.launch { model.host.setTools(server, part, it) } }
    HostNote(model.host.partNote(server, part))
}

/** What a card's Always allow kept, with taking it back. `quiet`: under its tool's own row, where no heading says what it is. */
@Composable
private fun ToolRuleRow(model: SettingsModel, server: String, tool: String, rule: HostToolRule, quiet: Boolean = false) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val who = model.host.botName(rule.bot)
    val said = if (rule.environments.isEmpty()) who else phoneText("{0}, on {1} only", who, rule.environments.joinToString(", "))
    Row(Modifier.fillMaxWidth().heightIn(min = if (quiet) 44.dp else 52.dp).padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        FadingText(if (quiet) phoneText("Always allowed: {0}", said) else said, if (quiet) MossType.line else MossType.body, if (quiet) c.secondary else c.text, maxLines = 2, modifier = Modifier.weight(1f))
        TextButton(onClick = { scope.launch { model.host.takeBack(server, tool, rule.bot) } }, modifier = Modifier.semantics { contentDescription = phoneText("Take back {0}{1} Always allow", who, if (who.endsWith('s')) "'" else "'s") }) {
            Text(phoneText("Take back"), style = MossType.line, color = c.secondary)
        }
    }
}

/** A connector's or a plugin's tools on its own page, in the engine's two groups; service by service where it has several. */
@Composable
private fun ToolsOfPlugin(model: SettingsModel, plugin: String) {
    val scope = rememberCoroutineScope()
    val host = model.host
    val groups = host.tools.orEmpty().filter { it.plugin == plugin }
    val waiting = host.waitingTools.filter { it.plugin == plugin }
    val several = groups.size + waiting.size > 1
    groups.forEach { g ->
        g.parts.forEach { part ->
            HelpHeader(listOfNotNull(g.name.takeIf { several }, part.title?.let { phoneText(it) } ?: phoneText("Tools")).joinToString(": "), TOOLS_HELP)
            SettingsGroup {
                HostNote(g.unmarkedLine, Modifier.padding(top = 10.dp))
                if (part.title != null) GroupChoice(model, g.server, part)
                part.tools.forEach { t ->
                    key(t.name) {
                        MenuRow(if (t.isNew) phoneText("{0} (new)", t.title) else t.title, phoneText(t.permission.title), ToolPermission.entries.map { it to phoneText(it.title) }, t.permission, "settings-tool-row-${t.name}") { scope.launch { host.setTool(g.server, t.name, it) } }
                        t.rules.forEach { ToolRuleRow(model, g.server, t.name, it, quiet = true) }
                        HostNote(host.toolNote(g.server, t.name))
                    }
                }
            }
        }
    }
    waiting.forEach { g ->
        SettingsSectionHeader(if (several) g.name else phoneText("Tools"))
        SettingsGroup { QuietRow(phoneText("Its tools show here once it's connected.")) }
    }
}

@Composable
private fun ToolPage(server: String, name: String, model: SettingsModel) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val host = model.host
    val tool = host.tools?.firstOrNull { it.server == server }?.tools?.firstOrNull { it.name == name } ?: return
    SettingsGroup { ToolChoices(model, server, name, tool.permission, tool.availability != null, tool.availability, tool.declared) }
    if (tool.rules.isEmpty()) return
    SettingsSectionHeader(phoneText("Always allowed for"))
    SettingsGroup {
        tool.rules.forEach { ToolRuleRow(model, server, name, it) }
    }
}

/** The providers that take a key and have none yet. */
@Composable
private fun AddProviderPage(model: SettingsModel, open: (HostPage) -> Unit) {
    LaunchedEffect(model, model.host.checked) { if (model.host.checked) model.host.loadProviders() }
    var query by remember { mutableStateOf("") }
    val all = model.host.providers
    SettingsSearch(query, phoneText("Find a provider"), "settings-provider-search") { query = it }
    val found = all.orEmpty().filter { it.name.contains(query.trim(), ignoreCase = true) }
    SettingsGroup {
        when {
            model.host.readNotes["pages"] != null -> ReadAgain(model.host.readNotes["pages"]) { model.host.refresh() }
            model.host.readNotes["providers"] != null -> ReadAgain(model.host.readNotes["providers"]) { model.host.loadProviders() }
            all == null || !model.host.checked -> Box(Modifier.fillMaxWidth().height(88.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(Modifier.size(20.dp), color = MossTheme.colors.secondary, strokeWidth = 2.dp) }
            found.isEmpty() -> QuietRow(if (query.isBlank()) phoneText("Every provider here has its key.") else phoneText("No provider matches."))
        }
        found.forEach { p -> PageRow(p.name, tag = "settings-provider-${p.id}") { open(HostPage.Provider(p.id, p.name)) } }
    }
}

/** A field for what must not be kept: the entry card's, the only one that holds what is typed, emptied the moment it is sent or the page goes. */
@Composable
private fun TypedOnce(slot: FieldSlot, label: String, tag: String) {
    PrivateKeyField(slot, label, label, Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 8.dp).testTag(tag))
}
internal const val UNFIT_KEY = "Paste it first, up to 8,192 characters."

@Composable
private fun ProviderKeyPage(id: String, model: SettingsModel, saved: () -> Unit) {
    val scope = rememberCoroutineScope()
    val host = model.host
    val provider = remember(id) { host.providers?.firstOrNull { it.id == id } } ?: return
    val slot = remember { FieldSlot() }
    var unfit by remember { mutableStateOf(false) }
    LaunchedEffect(id) { host.clearNote("key") }
    fun save() {
        val key = slot.field?.take()?.trim().orEmpty()
        unfit = key.isEmpty()
        if (!unfit) scope.launch { if (host.saveKey(provider, key)) { model.reloadSettings(); saved() } }
    }
    if (provider.onComputer) return SettingsGroup { HostNote(phoneText("Set up this provider in MOSS on your environment.")) }
    if (provider.saved != null) {
        SettingsGroup {
            PressRow(phoneText("Use the key saved for Google Vertex AI"), "settings-key-use-saved", enabled = "key" !in host.busy) { scope.launch { if (host.useSavedKey(provider)) { model.reloadSettings(); saved() } } }
        }
        Spacer(Modifier.height(22.dp))
    }
    SettingsGroup {
        TypedOnce(slot, phoneText("Paste a key"), "settings-key-field")
        PressRow(phoneText("Save"), "settings-key-save", enabled = "key" !in host.busy, press = ::save)
        if (unfit) HostNote(UNFIT_KEY)
        HostNote(host.notes["key"])
    }
    host.plugins.firstOrNull { it.id == provider.plugin }?.setUp?.let { SetUpSteps(it.steps) }
}

/** A new secret, or one that is replaced or removed. Its value is never shown. */
@Composable
private fun SecretPage(name: String?, model: SettingsModel, done: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val host = model.host
    var newName by remember { mutableStateOf("") }
    var purpose by remember { mutableStateOf(host.secrets?.firstOrNull { it.name == name }?.purpose.orEmpty()) }
    val slot = remember { FieldSlot() }
    var unfit by remember { mutableStateOf(false) }
    var asking by remember { mutableStateOf(false) }
    LaunchedEffect(name) { host.clearNote("secret") }
    val chosen = name ?: newName.trim()
    val ready = SavedSecret.named(chosen) && purpose.isNotBlank() && "secret" !in host.busy
    fun save() {
        if (!ready) return
        val value = slot.field?.take()
        unfit = value == null
        if (value != null) scope.launch { if (host.saveSecret(chosen, purpose.trim(), value)) done() }
    }
    val field = Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 8.dp)
    SettingsGroup {
        if (name == null) {
            CompactSettingField(newName, { newName = it }, phoneText("Name"), KeyboardType.Ascii, alignEnd = false, onDone = {}, modifier = field.testTag("settings-secret-name").semantics { contentDescription = phoneText("Name") })
            if (chosen.isNotEmpty() && !SavedSecret.named(chosen)) HostNote(phoneText("A name has letters, numbers, dots and dashes only."))
        }
        CompactSettingField(purpose, { purpose = it.take(500) }, phoneText("What it is for"), KeyboardType.Text, alignEnd = false, onDone = {}, modifier = field.testTag("settings-secret-purpose").semantics { contentDescription = phoneText("What it is for") })
        TypedOnce(slot, if (name == null) phoneText("Secret") else phoneText("New secret"), "settings-secret-value")
        PressRow(if (name == null) phoneText("Save") else phoneText("Replace"), "settings-secret-save", enabled = ready, press = ::save)
        if (unfit) HostNote(UNFIT_KEY)
        HostNote(host.notes["secret"])
    }
    if (name == null) return
    Spacer(Modifier.height(22.dp))
    SettingsGroup { PressRow(phoneText("Remove"), "settings-secret-remove", destructive = true, enabled = "secret" !in host.busy) { asking = true } }
    if (asking) AlertDialog(onDismissRequest = { asking = false }, title = { Text(phoneText("Remove {0}?", name)) }, containerColor = c.card,
        confirmButton = { TextButton(onClick = { asking = false; scope.launch { if (host.removeSecret(name)) done() } }) { Text(phoneText("Remove for good"), color = c.destructive) } },
        dismissButton = { TextButton(onClick = { asking = false }) { Text(phoneText("Cancel"), color = c.text) } })
}

@Composable
private fun DevicePage(id: String, model: SettingsModel, now: Long) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val host = model.host
    val device = host.devices.firstOrNull { it.id == id } ?: return SettingsGroup { QuietRow(phoneText("This device was removed.")) }
    var draft by remember(id) { mutableStateOf<String?>(null) }
    val typed = draft ?: device.name
    val dirty = typed.isNotBlank() && typed.trim() != device.name
    fun save() { scope.launch { if (host.rename(device, typed)) draft = null } }
    SettingsSectionHeader(if (device.isUnconfirmed) phoneText("Device") else phoneText("Name"))
    SettingsGroup {
        if (!device.isUnconfirmed) Row(Modifier.fillMaxWidth().padding(start = 6.dp, end = 8.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            CompactSettingField(typed, { draft = it.take(63) }, phoneText("Name"), KeyboardType.Text, alignEnd = false, onDone = ::save,
                modifier = Modifier.weight(1f).testTag("settings-device-name").semantics { contentDescription = phoneText("Name") })
            if (dirty) TextButton(onClick = ::save, modifier = Modifier.testTag("settings-device-save")) { Text(phoneText("Save"), style = MossType.line, color = c.text) }
        }
        HostNote(deviceLine(device, now, paired = device.isTwin(model.host.devices)) + if (device.isMain) phoneText(" · Main") else if (device.isUnconfirmed) phoneText(". If it is yours, pair it again on the environment.") else "")
    }
    val offers = device.offers(host.devices)
    if (offers.isEmpty()) return HostNote(host.notes["device:$id"], Modifier.padding(horizontal = 16.dp))
    val free = "device:$id" !in host.busy
    var passing by remember(id) { mutableStateOf(false) }
    Spacer(Modifier.height(22.dp))
    SettingsGroup {
        if (HostDevice.Offer.MakeMain in offers) PressRow(phoneText("Make main"), "settings-device-main", enabled = free) { scope.launch { host.makeMain(device) } }
        if (HostDevice.Offer.TransferMain in offers) PressRow(phoneText("Transfer main"), "settings-device-transfer", enabled = free) { passing = !passing }
        if (HostDevice.Offer.Remove in offers) PressRow(phoneText("Remove"), "settings-device-remove", destructive = true, enabled = free) { scope.launch { host.remove(device) } }
        if (HostDevice.Offer.Leave in offers) PressRow(phoneText("Leave"), "settings-device-leave", destructive = true, enabled = free) { scope.launch { host.leave(device) } }
        HostNote(host.notes["device:$id"])
    }
    if (!passing || HostDevice.Offer.TransferMain !in offers) return
    Spacer(Modifier.height(22.dp))
    SettingsSectionHeader(phoneText("Which environment becomes the main one?"))
    SettingsGroup {
        // One that is off can't be asked.
        host.devices.filter { it.kind == HostDevice.Kind.Environment && !it.isMain && !it.isUnconfirmed }.forEach { next ->
            PressRow(if (next.online) next.name else phoneText("{0} · Off", next.name), "settings-device-to-${next.id}", enabled = free && next.online) {
                passing = false
                scope.launch { host.makeMain(next, device) }
            }
        }
    }
}
