package com.waifucave.moss.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.files.MossFolder
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.CardsModel
import com.waifucave.moss.phone.vm.PairingModel
import com.waifucave.moss.phone.vm.SettingsModel
import com.waifucave.moss.phone.vm.SettingsSectionGroup
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Settings: paired hosts, every environment's settings from the engine's one settings list,
 * plus this phone's pairing, Screen, Unpair, and About rows.
 * Plain neutral palette (no blue); cut values fade at their trailing end, never ending in an ellipsis.
 */
@Composable
fun SettingsScreen(
    model: SettingsModel,
    appName: String,
    onUnpaired: () -> Unit,
    onBack: () -> Unit,
    onScreen: (() -> Unit)? = null,
    onHostChanged: ((PairedComputer?, String?) -> Unit)? = null,
    sampleCode: String? = null,
    bot: Bot? = null,
    settingsFollowed: Boolean = false,
    cards: CardsModel? = null,
) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val now = nowMs()
    var helpEntry by remember { mutableStateOf<SettingsEntry?>(null) }
    var choicePickerEntry by remember { mutableStateOf<SettingsEntry?>(null) }
    var addHostModel by remember { mutableStateOf<PairingModel?>(null) }

    if (!settingsFollowed) LaunchedEffect(model) { model.run() }
    var previewShard by remember { mutableStateOf(false) }
    if (previewShard) {
        ShardCreator(model) { previewShard = false }
        return
    }
    val resumed = inFront()
    var wasInFront by remember(model) { mutableStateOf(resumed) }
    LaunchedEffect(model, resumed) {
        val returning = resumed && !wasInFront
        wasInFront = resumed
        if (returning) model.reloadSettings()
    }

    // Above the screens that stand in for this one, so coming back finds the page that was open.
    var page by remember(model) { mutableStateOf<String?>(when { bot != null -> "look"; model.confirmingUnpair -> ""; else -> null }) }
    var focus by remember { mutableStateOf<String?>(null) }
    var query by remember { mutableStateOf("") }
    /** The environment's own pages opened from a tab, the newest last. */
    var opened by remember(model) { mutableStateOf(emptyList<HostPage>()) }
    if (bot == null) LaunchedEffect(model, model.hostRevision) { if (model.hostRevision > 0 && !model.olderMoss) model.host.refresh() }

    // The engine's card for a press here is shown over Settings, as on the desktop, until it is answered or put away.
    val raised = model.host.raisedCard?.takeIf { id -> cards?.cards?.any { it.id == id } == true }
    var setAside by remember { mutableStateOf<String?>(null) }
    var waited by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(raised) {
        if (raised == null && waited != null) model.cardSettled()
        waited = raised
    }
    if (cards != null && raised != null && raised != setAside) {
        BackHandler { setAside = raised }
        NeedsYouScreen(cards, { model.computer?.name ?: "Your environment" }, only = raised) { setAside = raised }
        return
    }

    val activeAddHost = addHostModel
    val activeChoicePicker = choicePickerEntry
    when {
        activeAddHost != null -> {
            PairingScreen(
                model = activeAddHost,
                appName = appName,
                sampleCode = sampleCode,
                onCancel = {
                    scope.launch { activeAddHost.cancel() }
                    addHostModel = null
                },
                onPaired = { added ->
                    addHostModel = null
                    scope.launch {
                        model.hostAdded(added)
                        onHostChanged?.invoke(added, null)
                    }
                },
            )
            return
        }
        activeChoicePicker != null -> {
            SettingsChoicePickerScreen(
                model = model,
                entry = activeChoicePicker,
                onBack = { choicePickerEntry = null },
            )
            // Keep the confirmation dialog available while the choice picker is open.
            PendingConfirmationDialog(model)
            return
        }
    }

    // What the bot should do has a tab of its own, beside the settings list's.
    val sections = if (bot == null) model.tabs else model.botTabs(bot.id).toMutableList().apply {
        add(indexOfFirst { it.id.startsWith("plugin:") }.let { if (it < 0) size else it }, SettingsSectionGroup("instructions", "Instructions", emptyList()))
    }
    var asking by remember(model) { mutableStateOf(false) }
    val current = sections.firstOrNull { it.id == page }
    val preview = if (bot != null && page == "look") current?.entries.orEmpty().fold(bot) { value, entry ->
        value.withLook(entry, if (entry.knownKind == SettingKind.text) model.draft(entry) else entry.value?.editableText)
    } else null
    // A page of the environment goes when the environment changes or its pages aren't offered any more.
    val top = opened.lastOrNull()?.takeIf { model.hostHere }
    val openPage: (HostPage) -> Unit = { opened = opened + it }
    val back: () -> Unit = { if (model.instructions?.changed == true) asking = true else if (top != null) opened = opened.dropLast(1) else if (bot != null || page == null) onBack() else { page = null; focus = null; opened = emptyList() } }
    BackHandler(enabled = page != null, onBack = back)
    val scroll = key(page, query, top) { rememberScrollState() }

    model.instructions?.let { words ->
        if (asking) AskToSave(bot?.name ?: "it", save = { asking = false; scope.launch { if (words.save()) onBack() else page = "instructions" } },
            leave = { asking = false; onBack() }) { asking = false }
    }
    Scaffold(
        containerColor = c.background,
        topBar = {
            CenterAlignedTopAppBar(
                modifier = Modifier.softTop(),
                title = { NameText(top?.title(model) ?: bot?.name ?: if (page == "") "This phone" else current?.title ?: "Settings", MossType.title, c.text) },
                navigationIcon = {
                    RoundButton(MossIcon.ArrowLeft.vector, "Back", onClick = back)
                },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = androidx.compose.ui.graphics.Color.Transparent),
            )
        },
    ) { pad ->
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(scroll)
                .padding(pad)
                .padding(bottom = 28.dp),
        ) {
            if (top != null) {
                HostPageBody(top, model, now, openPage, back = { n -> opened = opened.dropLast(n) }) { entry ->
                    SettingEntryRow(model, entry.copy(title = entry.tabName()), null, onHelp = { helpEntry = entry }, onOpenChoices = { choicePickerEntry = entry })
                }
                return@Column
            }
            if (bot != null) {
                val index = sections.indexOfFirst { it.id == page }.coerceAtLeast(0)
                ScrollableTabRow(selectedTabIndex = index, edgePadding = 12.dp, containerColor = c.grouped) {
                    sections.forEachIndexed { i, section ->
                        Tab(selected = index == i, onClick = { page = section.id }, text = { Text(section.title) })
                    }
                }
                if (preview != null) Box(Modifier.fillMaxWidth().padding(top = 24.dp), contentAlignment = Alignment.Center) {
                    BotFace(preview.name, preview.face, size = 96.dp, modifier = Modifier.testTag("look-preview"))
                }
                if (page == "instructions") model.instructions?.let { BotInstructions(bot.name, it) }
                else if (current?.entries.isNullOrEmpty() && model.loadedSettings) Text(
                    "No settings available here.", color = c.secondary, modifier = Modifier.padding(24.dp))
            }
            if (page == null && bot == null) {
                val q = query.trim()
                SettingsSearch(query, "Find a setting", "settings-search") { query = it }
                if (q.isEmpty()) SettingsGroup {
                    TabLink("", "This phone", model.computer?.name ?: "Not paired") { page = "" }
                } else SettingsGroup {
                    listOf("Environments", "Add an environment", "Environment", "This phone", "Status", "Screen", "MOSS folder", "Unpair", "About", "Version", "Built")
                        .filter { (it.contains(q, true) || "This phone".contains(q, true)) && (it != "MOSS folder" || model.app == PhoneApp.moss) }
                        .forEach { label -> TabLink("", label, "This phone") { page = ""; focus = label } }
                }
                if (model.app == PhoneApp.code && "Shard".contains(q, true)) SettingsGroup {
                    Row(Modifier.fillMaxWidth().testTag("settings-shard").clickable { previewShard = true }.padding(16.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                        PersonalShard(null, 32.dp)
                        Text("Shard", style = MossType.body, color = c.text)
                    }
                }
            }
            if (page == "") {
                PhoneTarget(focus, "Environments")
                SettingsSectionHeader("Environments")
                SettingsGroup {
                    model.hosts.forEachIndexed { index, host ->
                        if (index > 0) Spacer(Modifier.height(2.dp))
                        HostRow(
                            host = host,
                            enabled = !model.switchingHost,
                            onSelect = {
                                if (!host.isActive) {
                                    scope.launch {
                                        model.switchHost(host.id)?.let { next -> onHostChanged?.invoke(next, null) }
                                    }
                                }
                            },
                            // One of all that came by one pairing isn't removed alone: the phone leaves them all, below.
                            onRemove = if (host.joined) null else ({ model.requestRemoveHost(host) }),
                        )
                    }
                    if (model.hosts.isNotEmpty()) {
                        Spacer(Modifier.height(2.dp))
                    }
                    PhoneTarget(focus, "Add an environment")
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 52.dp)
                            .testTag("settings-add-host-button")
                            .clickable(role = Role.Button) {
                                addHostModel = model.pairingModelForAddHost()
                            }
                            .padding(horizontal = 16.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("Add an environment", style = MossType.body, color = c.text)
                    }
                }
                model.hostError?.let { err ->
                    FadingText(
                        err,
                        MossType.footnote,
                        c.secondary,
                        maxLines = 2,
                        modifier = Modifier.padding(start = 32.dp, end = 32.dp, top = 8.dp),
                    )
                }

            }
            if (page == null) {
                if (model.olderMoss) {
                    Spacer(Modifier.height(16.dp))
                    SettingsGroup {
                        Text(
                            model.olderMossLine,
                            style = MossType.line,
                            color = c.secondary,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
                        )
                    }
                } else if (model.environments.isNotEmpty()) {
                    Spacer(Modifier.height(16.dp))
                    SettingsGroup {
                        val selected = model.selectedList
                        if (model.environments.size > 1) {
                            var envMenuOpen by remember { mutableStateOf(false) }
                            SettingsLabeledRow(label = "Environment") {
                                Box {
                                    FadingMenuTrigger(
                                        label = "Environment",
                                        currentTitle = selected?.computer ?: "",
                                        onClick = { envMenuOpen = true },
                                    )
                                    DropdownMenu(
                                        expanded = envMenuOpen,
                                        onDismissRequest = { envMenuOpen = false },
                                        containerColor = c.card,
                                    ) {
                                        model.environments.forEach { env ->
                                            val isCurrent = env.computer == selected?.computer
                                            val title = if (env.online) env.computer else "${env.computer} (Offline)"
                                            DropdownMenuItem(
                                                text = {
                                                    Row(
                                                        Modifier.fillMaxWidth(),
                                                        verticalAlignment = Alignment.CenterVertically,
                                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                                    ) {
                                                        FadingText(title, MossType.body, c.text, maxLines = 2, modifier = Modifier.weight(1f))
                                                        if (isCurrent) Icon(MossIcon.Check.vector, null, tint = c.text, modifier = Modifier.size(18.dp))
                                                    }
                                                },
                                                onClick = {
                                                    envMenuOpen = false
                                                    model.selectedEnvironment = env.computer
                                                },
                                            )
                                        }
                                    }
                                }
                            }
                        } else if (selected != null) {
                            FadingDetailRow(label = "Environment", value = selected.computer)
                        }
                    }
                    val offline = model.offlineAsOfText(now)
                    val olderEnv = model.olderEnvironmentText()
                    if (offline != null) {
                        Text(
                            offline,
                            style = MossType.footnote,
                            color = c.secondary,
                            modifier = Modifier.padding(start = 32.dp, end = 32.dp, top = 8.dp),
                        )
                    } else if (olderEnv != null) {
                        Text(
                            olderEnv,
                            style = MossType.footnote,
                            color = c.secondary,
                            modifier = Modifier.padding(start = 32.dp, end = 32.dp, top = 8.dp),
                        )
                    }

                    Spacer(Modifier.height(16.dp))
                    if (model.tabsReady) SettingsGroup {
                        val q = query.trim()
                        sections.forEach { section ->
                            if (q.isEmpty()) {
                                val only = section.entries.singleOrNull()
                                val line = model.hostLine(section.id) ?: if (only == null) section.entries.joinToString(", ") { it.tabName() }
                                else only.tabName() + ": " + when (only.knownKind) {
                                    SettingKind.secret -> if (only.set == true) "Set" else "Not set"
                                    SettingKind.choice -> model.displayTitle(only)
                                    else -> only.value?.displayText ?: "—"
                                }
                                TabLink(section.id, section.title, line) { page = section.id }
                            } else section.entries.filter {
                                section.title.contains(q, true) || it.title.contains(q, true) || it.help?.contains(q, true) == true
                            }.filterNot { model.hostHere && it.id.startsWith("tools:") }.forEach { entry ->
                                TabLink(section.id, entry.tabName(), section.title) {
                                    focus = entry.id; page = section.id
                                    if (section.id == "plugins") opened = listOf(HostPage.Plugin(entry.section.removePrefix("plugin:")))
                                }
                            }
                            if (q.isNotEmpty() && model.hostHere) hostRows(model, section.id).filter { it.first.contains(q, true) || section.title.contains(q, true) }.forEach { (title, pages) ->
                                TabLink(section.id, title, section.title) { page = section.id; focus = null; opened = pages }
                            }
                        }
                    }
                }
            } else if (current != null) {
                val host = model.hostHere && bot == null
                val entries = when { host && current.id == "plugins" -> emptyList(); host && current.id == "tools" -> current.entries.filterNot { it.id.startsWith("tools:") }; else -> current.entries }
                if (host) HostTab(current.id, model, now, openPage)
                if (host && current.id == "devices" && entries.isNotEmpty()) SettingsSectionHeader("Connections") else if (entries.isNotEmpty()) Spacer(Modifier.height(16.dp))
                if (entries.isNotEmpty()) SettingsGroup {
                    entries.forEachIndexed { idx, entry ->
                        key(entry.id) {
                            if (idx > 0) Spacer(Modifier.height(2.dp))
                            val request = remember { BringIntoViewRequester() }
                            Box(Modifier.bringIntoViewRequester(request)) {
                                // An app in OpenSky's list wears its own icon.
                                if (entry.id.startsWith("opensky:")) {
                                    val on = model.selectedList?.computer
                                    val mark = appMarkOf(entry.id)
                                    LaunchedEffect(entry.id) { if (mark == AppMarkKind.App) model.icons.want(on, entry.id) }
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Box(Modifier.padding(start = 16.dp)) { AppMark(model.icons.icon(on, entry.id), mark, appLetterOf(entry.title), 32.dp) }
                                        Box(Modifier.weight(1f)) { SettingEntryRow(model, entry, preview, onHelp = { helpEntry = entry }, onOpenChoices = { choicePickerEntry = entry }) }
                                    }
                                } else SettingEntryRow(model, entry.copy(title = entry.tabName()), preview,
                                    onHelp = { helpEntry = entry }, onOpenChoices = { choicePickerEntry = entry })
                            }
                            LaunchedEffect(focus) {
                                if (focus == entry.id) { withFrameNanos { }; request.bringIntoView() }
                            }
                        }
                    }
                }
            }
            if (page == "keys" && model.hostHere && bot == null) KeysTabMore(model, openPage)
            if (page == "") {
                // Pairing
                SettingsSectionHeader("This phone")
                SettingsGroup {
                    val pc = model.computer
                    if (pc != null) {
                        PhoneTarget(focus, "Environment")
                        FadingDetailRow("Environment", pc.name)
                        Spacer(Modifier.height(2.dp))
                        PhoneTarget(focus, "This phone")
                        FadingDetailRow("This phone", pc.deviceName)
                        Spacer(Modifier.height(2.dp))
                        PhoneTarget(focus, "Status")
                        FadingDetailRow("Status", model.lastSeenText(now))
                    } else {
                        Text("Not paired", style = MossType.body, color = c.secondary, modifier = Modifier.padding(16.dp))
                    }
                }

                PhoneTarget(focus, "Screen")
                val envName = model.computer?.name
                if (onScreen != null && envName != null) {
                    Spacer(Modifier.height(22.dp))
                    SettingsGroup {
                        Text(
                            "Screen",
                            style = MossType.body,
                            color = c.text,
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("settings-screen-watch")
                                .clickable(role = Role.Button, onClick = onScreen)
                                .heightIn(min = 52.dp)
                                .padding(horizontal = 16.dp, vertical = 15.dp),
                        )
                    }
                    PhoneHelp("Screen", "Watch and control $envName’s screen from this phone.")
                }

                if (model.app == PhoneApp.moss) {
                    PhoneTarget(focus, "MOSS folder")
                    Spacer(Modifier.height(22.dp))
                    MossFolderRows()
                }

                PhoneTarget(focus, "Unpair")
                Spacer(Modifier.height(22.dp))
                SettingsGroup {
                    Text(
                        if (model.leavesAll) "Leave your devices" else "Unpair ${model.computer?.name ?: "environment"}",
                        style = MossType.body,
                        color = if (model.computer != null) c.destructive else c.secondary,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(enabled = model.computer != null, role = Role.Button) {
                                if (model.leavesAll) scope.launch { model.leave() } else model.confirmingUnpair = true
                            }
                            .testTag("settings-leave")
                            .heightIn(min = 52.dp)
                            .padding(horizontal = 16.dp, vertical = 15.dp),
                    )
                }
                PhoneHelp("Unpair", if (model.leavesAll) "This phone leaves all of your environments. To use it with them again, pair it with any one of them." else "This phone forgets the environment. Pair it again to reconnect. To cut off a lost phone, remove it in the environment’s Settings.")

                PhoneTarget(focus, "About")
                SettingsSectionHeader("About")
                SettingsGroup {
                    PhoneTarget(focus, "Version")
                    FadingDetailRow("Version", model.version)
                    model.built?.let {
                        PhoneTarget(focus, "Built")
                        Box(Modifier.testTag("settings-built")) { FadingDetailRow("Built", it) }
                    }
                }
            }
        }
    }

    // Dialogs
    if (model.confirmingUnpair) {
        AlertDialog(
            onDismissRequest = { model.confirmingUnpair = false },
            title = { Text(if (model.leavesAll) "Leave your devices?" else "Unpair from ${model.computer?.name ?: "this environment"}?") },
            text = { Text(if (model.leavesAll) "This phone forgets all of your environments. Remove it there too, in Settings, Devices." else "You will have to scan the code on your environment again.") },
            confirmButton = {
                TextButton(onClick = {
                    val removedID = model.computer?.id
                    scope.launch {
                        model.unpair()
                        val next = model.computer
                        if (next != null) {
                            onHostChanged?.invoke(next, removedID)
                        } else {
                            onUnpaired()
                        }
                    }
                }) { Text(if (model.leavesAll) "Leave" else "Unpair", color = c.destructive) }
            },
            dismissButton = {
                TextButton(onClick = { model.confirmingUnpair = false }) { Text("Cancel", color = c.text) }
            },
            containerColor = c.card,
        )
    }

    model.confirmingRemoveHost?.let { target ->
        val message = when {
            target.isActive && model.hosts.size > 1 ->
                "This phone will forget ${target.name} and switch to another environment. You will have to scan its code again to reconnect."
            model.hosts.size <= 1 ->
                "This phone will forget ${target.name}. You will have to scan the code on your environment again."
            else ->
                "This phone will forget ${target.name}. The environment in use will stay connected."
        }
        AlertDialog(
            onDismissRequest = { model.cancelRemoveHost() },
            title = { Text("Remove ${target.name}?") },
            text = { Text(message) },
            confirmButton = {
                TextButton(onClick = {
                    scope.launch {
                        val res = model.confirmRemoveHost() ?: return@launch
                        if (res.switched) {
                            if (res.nextActive != null) {
                                onHostChanged?.invoke(res.nextActive, res.removedID)
                            } else {
                                onUnpaired()
                            }
                        } else {
                            onHostChanged?.invoke(res.nextActive, res.removedID)
                        }
                    }
                }) { Text("Remove", color = c.destructive) }
            },
            dismissButton = {
                TextButton(onClick = { model.cancelRemoveHost() }) { Text("Cancel", color = c.text) }
            },
            containerColor = c.card,
        )
    }

    helpEntry?.let { entry ->
        AlertDialog(
            onDismissRequest = { helpEntry = null },
            title = { Text(entry.title) },
            text = { Text(entry.help ?: "") },
            confirmButton = {
                TextButton(onClick = { helpEntry = null }) { Text("OK", color = c.text) }
            },
            containerColor = c.card,
        )
    }

    PendingConfirmationDialog(model)
}

@Composable
private fun PendingConfirmationDialog(model: SettingsModel) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val pending = model.pendingConfirmation ?: return
    AlertDialog(
        onDismissRequest = { model.cancelConfirmation() },
        title = { Text(pending.entry.title) },
        text = { Text("Change ${pending.entry.title} to ${pending.choice.title}?") },
        confirmButton = {
            TextButton(onClick = { scope.launch { model.confirmPending() } }) { Text("Confirm", color = c.text) }
        },
        dismissButton = {
            TextButton(onClick = { model.cancelConfirmation() }) { Text("Cancel", color = c.secondary) }
        },
        containerColor = c.card,
    )
}

@Composable
private fun HostRow(
    host: PairedHost,
    enabled: Boolean,
    onSelect: () -> Unit,
    onRemove: (() -> Unit)?,
) {
    val c = MossTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .clickable(enabled = enabled, role = Role.Button, onClick = onSelect)
            .padding(start = 16.dp, end = 4.dp, top = 6.dp, bottom = 6.dp)
            .semantics {
                selected = host.isActive
            },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        FadingText(
            host.name,
            MossType.body,
            c.text,
            maxLines = 2,
            modifier = Modifier.weight(1f),
        )
        if (host.isActive) {
            Icon(
                MossIcon.Check.vector,
                contentDescription = "Active",
                tint = c.text,
                modifier = Modifier.padding(horizontal = 4.dp).size(20.dp),
            )
        }
        if (onRemove != null) IconButton(
            onClick = onRemove,
            enabled = enabled,
            modifier = Modifier.size(48.dp),
        ) {
            Icon(
                MossIcon.Trash.vector,
                contentDescription = "Remove ${host.name}",
                tint = c.secondary,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}

@Composable
internal fun SettingEntryRow(
    model: SettingsModel,
    entry: SettingsEntry,
    preview: Bot?,
    onHelp: () -> Unit,
    onOpenChoices: () -> Unit,
) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val editable = model.canEdit(entry)
    val hereLine = if (entry.change == SettingChange.here) entry.hereLine else null
    val errorText = model.error(entry)
    // The local model's download says where it stands in a sentence: under its label, whole, as large text has it.
    val largeText = LocalDensity.current.fontScale >= 1.5f || entry.id == "model.localFiles"
    // Ephemeral local input for `secret` entries only: never stored in SettingsModel, cleared immediately on submit or dispose.
    var secretInput by remember(entry.id) { mutableStateOf("") }
    DisposableEffect(entry.id) { onDispose { secretInput = "" } }

    Column(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        when (entry.knownKind) {
            SettingKind.toggle -> {
                SettingRowLayout(entry = entry, onHelp = onHelp, largeText = largeText) {
                    val checked = (entry.value as? SettingValue.Bool)?.value ?: false
                    if (editable) {
                        SettingsSwitch(checked, true, Modifier.semantics { contentDescription = entry.title }) { v -> scope.launch { model.setToggle(entry, v) } }
                    } else {
                        FadingText(
                            entry.value?.displayText ?: "Off",
                            MossType.body,
                            c.secondary,
                            maxLines = 1,
                        )
                    }
                }
            }

            SettingKind.choice -> {
                val current = model.displayTitle(entry)
                if (preview != null && entry.id == "bot:${preview.id}.material" && !entry.choices.isNullOrEmpty()) {
                    SettingTitleBar(entry, onHelp)
                    MaterialSwatches(preview, model.choices(entry), entry.value, editable) { choice ->
                        scope.launch { model.choose(entry, choice.value, choice) }
                    }
                } else if (entry.choicesFrom != null) {
                    val rowMod = if (editable) Modifier.clickable(role = Role.Button, onClick = onOpenChoices) else Modifier
                    Box(rowMod.fillMaxWidth()) {
                        SettingRowLayout(entry = entry, onHelp = onHelp, largeText = largeText) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                FadingText(
                                    current,
                                    MossType.body,
                                    c.secondary,
                                    maxLines = if (largeText) 8 else 2,
                                    textAlign = if (largeText) TextAlign.Start else TextAlign.End,
                                    modifier = if (largeText) Modifier.weight(1f, fill = false) else Modifier.widthIn(max = 200.dp),
                                )
                                if (editable) {
                                    Icon(
                                        MossIcon.ChevronRight.vector,
                                        contentDescription = null,
                                        tint = c.secondary,
                                        modifier = Modifier.size(18.dp),
                                    )
                                }
                            }
                        }
                    }
                } else {
                    val options = model.choices(entry)
                    var menuOpen by remember { mutableStateOf(false) }
                    SettingRowLayout(entry = entry, onHelp = onHelp, largeText = largeText) {
                        if (editable) {
                            Box {
                                FadingMenuTrigger(
                                    label = entry.title,
                                    currentTitle = current,
                                    onClick = { menuOpen = true },
                                    largeText = largeText,
                                )
                                DropdownMenu(
                                    expanded = menuOpen,
                                    onDismissRequest = { menuOpen = false },
                                    containerColor = c.card,
                                ) {
                                    options.forEach { choice ->
                                        val isCurrent = choice.value == entry.value
                                        DropdownMenuItem(
                                            text = {
                                                Row(
                                                    Modifier.fillMaxWidth(),
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                                ) {
                                                    FadingText(choice.title, MossType.body, c.text, maxLines = 2, modifier = Modifier.weight(1f))
                                                    if (isCurrent) Icon(MossIcon.Check.vector, null, tint = c.text, modifier = Modifier.size(18.dp))
                                                }
                                            },
                                            onClick = {
                                                menuOpen = false
                                                scope.launch { model.choose(entry, choice.value, choice) }
                                            },
                                        )
                                    }
                                }
                            }
                        } else {
                            FadingText(
                                current,
                                MossType.body,
                                c.secondary,
                                maxLines = if (largeText) 8 else 2,
                                textAlign = if (largeText) TextAlign.Start else TextAlign.End,
                                modifier = if (largeText) Modifier else Modifier.widthIn(max = 200.dp),
                            )
                        }
                    }
                }
            }

            SettingKind.number -> {
                val currentDraft = model.draft(entry)
                val storedText = entry.value?.editableText ?: ""
                val dirty = currentDraft != storedText
                SettingRowLayout(entry = entry, onHelp = onHelp, largeText = largeText) {
                    if (editable) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            CompactSettingField(
                                value = currentDraft,
                                onValueChange = { model.setDraft(it, entry) },
                                placeholder = "Number",
                                keyboardType = KeyboardType.Decimal,
                                alignEnd = !largeText,
                                onDone = { scope.launch { model.setNumber(entry, model.draft(entry)) } },
                                modifier = Modifier.widthIn(min = 72.dp, max = 140.dp),
                            )
                            if (dirty) {
                                TextButton(
                                    onClick = { scope.launch { model.setNumber(entry, model.draft(entry)) } },
                                    contentPadding = PaddingValues(horizontal = 8.dp),
                                ) {
                                    Text("Save", style = MossType.line, fontWeight = FontWeight.SemiBold, color = c.text)
                                }
                            }
                        }
                    } else {
                        FadingText(
                            entry.value?.displayText ?: "—",
                            MossType.body,
                            c.secondary,
                            maxLines = 2,
                            textAlign = if (largeText) TextAlign.Start else TextAlign.End,
                            modifier = Modifier.widthIn(max = 200.dp),
                        )
                    }
                }
            }

            SettingKind.text -> {
                val currentDraft = model.draft(entry)
                val storedText = entry.value?.editableText ?: ""
                val dirty = currentDraft != storedText
                SettingRowLayout(entry = entry, onHelp = onHelp, largeText = largeText) {
                    if (editable) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            CompactSettingField(
                                value = currentDraft,
                                onValueChange = { model.setDraft(it, entry) },
                                placeholder = "Value",
                                keyboardType = KeyboardType.Text,
                                lines = if (entry.id == "coding.instructions") 6 else 1,
                                alignEnd = !largeText,
                                onDone = { scope.launch { model.setText(entry, model.draft(entry)) } },
                                modifier = Modifier.widthIn(min = 96.dp, max = 180.dp),
                            )
                            if (dirty) {
                                TextButton(
                                    onClick = { scope.launch { model.setText(entry, model.draft(entry)) } },
                                    contentPadding = PaddingValues(horizontal = 8.dp),
                                ) {
                                    Text("Save", style = MossType.line, fontWeight = FontWeight.SemiBold, color = c.text)
                                }
                            }
                        }
                    } else {
                        FadingText(
                            entry.value?.displayText ?: "—",
                            MossType.body,
                            c.secondary,
                            maxLines = 2,
                            textAlign = if (largeText) TextAlign.Start else TextAlign.End,
                            modifier = Modifier.widthIn(max = 200.dp),
                        )
                    }
                }
            }

            SettingKind.secret -> {
                SettingRowLayout(entry = entry, onHelp = onHelp, largeText = largeText) {
                    Text(
                        if (entry.set == true) "Set" else "Not set",
                        style = MossType.body,
                        color = c.secondary,
                    )
                }
                if (editable) {
                    fun submitSecret() {
                        val value = secretInput
                        secretInput = ""
                        scope.launch { model.setSecret(entry, value) }
                    }
                    Row(
                        Modifier.fillMaxWidth().padding(top = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        CompactSettingField(
                            value = secretInput,
                            onValueChange = { secretInput = it },
                            placeholder = if (entry.set == true) "New key" else "Enter key",
                            keyboardType = KeyboardType.Password,
                            password = true,
                            alignEnd = false,
                            onDone = ::submitSecret,
                            modifier = Modifier.weight(1f),
                        )
                        if (secretInput.isNotBlank()) {
                            TextButton(
                                onClick = ::submitSecret,
                                contentPadding = PaddingValues(horizontal = 8.dp),
                            ) {
                                Text("Save", style = MossType.line, fontWeight = FontWeight.SemiBold, color = c.text)
                            }
                        } else if (entry.set == true) {
                            TextButton(
                                onClick = {
                                    secretInput = ""
                                    scope.launch { model.setSecret(entry, null) }
                                },
                                contentPadding = PaddingValues(horizontal = 8.dp),
                            ) {
                                Text("Remove", style = MossType.line, color = c.secondary)
                            }
                        }
                    }
                }
            }

            SettingKind.state -> {
                SettingRowLayout(entry = entry, onHelp = onHelp, largeText = largeText) {
                    FadingText(
                        entry.value?.displayText ?: "—",
                        MossType.body,
                        c.secondary,
                        maxLines = 2,
                        textAlign = if (largeText) TextAlign.Start else TextAlign.End,
                        modifier = Modifier.widthIn(max = 200.dp),
                    )
                }
            }

            null -> {}
        }

        if (hereLine != null) {
            Text(hereLine, style = MossType.footnote, color = c.secondary)
        }
        if (errorText != null) {
            FadingText(errorText, MossType.footnote, c.secondary, maxLines = 2)
        }
    }
}

@Composable
internal fun MaterialSwatches(bot: Bot, choices: List<SettingChoice>, current: SettingValue?,
                              editable: Boolean, choose: (SettingChoice) -> Unit) {
    val c = MossTheme.colors
    val scale = LocalDensity.current.fontScale.coerceAtLeast(1f)
    BoxWithConstraints(Modifier.fillMaxWidth().selectableGroup()) {
        val columns = (maxWidth.value / (88f * scale)).toInt().coerceIn(1, 3).coerceAtMost(choices.size.coerceAtLeast(1))
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            choices.chunked(columns).forEach { row ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    row.forEach { choice ->
                        val active = choice.value == current
                        val face = (bot.face ?: BotFaceSpec()).copy(material = choice.value.editableText)
                        Column(Modifier.weight(1f).clip(RoundedCornerShape(16.dp))
                            .background(if (active) c.barPill else c.softButton)
                            .testTag("material-" + choice.value.editableText)
                            .selectable(active, enabled = editable, role = Role.RadioButton) { choose(choice) }
                            .padding(horizontal = 4.dp, vertical = 8.dp),
                            horizontalAlignment = Alignment.CenterHorizontally) {
                            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                                BotFace(bot.name, face, size = 38.dp)
                                if (active) Icon(MossIcon.Check.vector, null, tint = c.text,
                                    modifier = Modifier.align(Alignment.TopEnd).size(16.dp))
                            }
                            FadingText(choice.title, MossType.footnote, c.text, maxLines = 2, textAlign = TextAlign.Center)
                        }
                    }
                    repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
                }
            }
        }
    }
}

@Composable
private fun SettingRowLayout(
    entry: SettingsEntry,
    onHelp: () -> Unit,
    largeText: Boolean,
    control: @Composable () -> Unit,
) {
    if (largeText) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            SettingTitleBar(entry = entry, onHelp = onHelp)
            control()
        }
    } else {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 36.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(Modifier.weight(1f)) {
                SettingTitleBar(entry = entry, onHelp = onHelp)
            }
            control()
        }
    }
}

@Composable
private fun SettingTitleBar(entry: SettingsEntry, onHelp: () -> Unit) {
    val c = MossTheme.colors
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            entry.title,
            style = MossType.body,
            color = c.text,
            modifier = Modifier.weight(1f, fill = false),
        )
        if (entry.help != null) {
            IconButton(
                onClick = onHelp,
                modifier = Modifier.size(40.dp),
            ) {
                Icon(
                    MossIcon.Help.vector,
                    contentDescription = "About ${entry.title}",
                    tint = c.secondary,
                    modifier = Modifier.size(16.dp),
                )
            }
        }
    }
}

@Composable
internal fun CompactSettingField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    keyboardType: KeyboardType,
    password: Boolean = false,
    alignEnd: Boolean = true,
    /** The most lines it shows; more than one lets the person type them. */
    lines: Int = 1,
    onDone: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val c = MossTheme.colors
    val textAlign = if (alignEnd) TextAlign.End else TextAlign.Start
    BasicTextField(
        value = value,
        onValueChange = onValueChange,
        singleLine = lines == 1,
        maxLines = lines,
        textStyle = MossType.body.copy(color = c.text, textAlign = textAlign),
        cursorBrush = SolidColor(c.text),
        visualTransformation = if (password) PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
        keyboardOptions = KeyboardOptions(
            keyboardType = keyboardType,
            autoCorrectEnabled = !password,
            imeAction = if (lines == 1) ImeAction.Done else ImeAction.Default,
        ),
        keyboardActions = KeyboardActions(onDone = { onDone() }),
        decorationBox = { inner ->
            Box(
                modifier = Modifier
                    .background(c.softButton, RoundedCornerShape(10.dp))
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                contentAlignment = if (alignEnd) Alignment.CenterEnd else Alignment.CenterStart,
            ) {
                if (value.isEmpty()) {
                    Text(placeholder, style = MossType.body, color = c.secondary, textAlign = textAlign)
                }
                inner()
            }
        },
        modifier = modifier,
    )
}

@Composable
internal fun FadingMenuTrigger(
    label: String,
    currentTitle: String,
    onClick: () -> Unit,
    largeText: Boolean = false,
) {
    val c = MossTheme.colors
    Row(
        modifier = Modifier
            .heightIn(min = 44.dp)
            .clickable(role = Role.DropdownList, onClick = onClick)
            .padding(vertical = 4.dp)
            .semantics(mergeDescendants = true) { contentDescription = "$label: $currentTitle" },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        FadingText(
            currentTitle,
            MossType.body,
            c.secondary,
            // Large text has the row to itself: a choice is read to its end.
            maxLines = if (largeText) 8 else 2,
            textAlign = if (largeText) TextAlign.Start else TextAlign.End,
            modifier = if (largeText) Modifier.weight(1f, fill = false) else Modifier.widthIn(max = 200.dp),
        )
        Icon(
            MossIcon.ChevronsVertical.vector,
            contentDescription = null,
            tint = c.secondary,
            modifier = Modifier.size(16.dp),
        )
    }
}

/** Searchable picker screen for a choice setting whose options come from `settings.choices` (`choicesFrom`). */
@Composable
private fun SettingsChoicePickerScreen(
    model: SettingsModel,
    entry: SettingsEntry,
    onBack: () -> Unit,
) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    var query by remember { mutableStateOf("") }
    val currentEntry = model.entry(entry.id) ?: entry

    LaunchedEffect(entry.id, model.selectedList?.computer) {
        model.loadChoices(currentEntry)
    }

    val allChoices = model.choices(currentEntry)
    val filtered = remember(allChoices, query) {
        val q = query.trim()
        if (q.isEmpty()) allChoices else allChoices.filter { it.title.contains(q, ignoreCase = true) }
    }

    Scaffold(
        containerColor = c.background,
        topBar = {
            CenterAlignedTopAppBar(
                modifier = Modifier.softTop(),
                title = { FadingText(currentEntry.title, MossType.title, c.text, maxLines = 1) },
                navigationIcon = {
                    RoundButton(MossIcon.ArrowLeft.vector, "Back", onClick = onBack)
                },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = androidx.compose.ui.graphics.Color.Transparent),
            )
        },
    ) { pad ->
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(pad)
                .padding(bottom = 24.dp),
        ) {
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                placeholder = { Text("Search", color = c.secondary) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = c.text,
                    unfocusedBorderColor = c.stroke,
                    cursorColor = c.text,
                    focusedTextColor = c.text,
                    unfocusedTextColor = c.text,
                ),
            )
            when {
                model.isLoadingChoices(currentEntry) && filtered.isEmpty() -> {
                    Box(Modifier.fillMaxWidth().padding(top = 32.dp), contentAlignment = Alignment.Center) {
                        Loading { model.loadChoices(currentEntry) }
                    }
                }
                model.choicesError(currentEntry) != null && filtered.isEmpty() -> {
                    SettingsGroup {
                        Text(
                            model.choicesError(currentEntry) ?: "",
                            style = MossType.footnote,
                            color = c.secondary,
                            modifier = Modifier.padding(16.dp),
                        )
                    }
                }
                else -> {
                    SettingsGroup {
                        filtered.forEachIndexed { idx, choice ->
                            if (idx > 0) Spacer(Modifier.height(2.dp))
                            val isSelected = choice.value == currentEntry.value
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 52.dp)
                                    .clickable(role = Role.RadioButton) {
                                        scope.launch {
                                            model.choose(currentEntry, choice.value, choice)
                                            if (model.pendingConfirmation == null && model.error(currentEntry) == null) {
                                                onBack()
                                            }
                                        }
                                    }
                                    .padding(horizontal = 16.dp, vertical = 12.dp)
                                    .semantics { selected = isSelected },
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                FadingText(choice.title, MossType.body, c.text, maxLines = 2, modifier = Modifier.weight(1f))
                                if (isSelected) Icon(MossIcon.Check.vector, null, tint = c.text, modifier = Modifier.size(20.dp))
                            }
                        }
                    }
                }
            }
            model.error(currentEntry)?.let { err ->
                FadingText(
                    err,
                    MossType.footnote,
                    c.secondary,
                    maxLines = 2,
                    modifier = Modifier.padding(start = 32.dp, end = 32.dp, top = 8.dp),
                )
            }
        }
    }
}

@Composable
internal fun SettingsSectionHeader(text: String, end: androidx.compose.ui.unit.Dp = 32.dp) {
    Text(
        text,
        style = MossType.footnote,
        fontWeight = FontWeight.Medium,
        color = MossTheme.colors.secondary,
        modifier = Modifier.padding(start = 32.dp, end = end, top = 22.dp, bottom = 6.dp).semantics { heading() },
    )
}

@Composable
internal fun SettingsGroup(content: @Composable ColumnScope.() -> Unit) {
    val c = MossTheme.colors
    Column(
        Modifier
            .padding(horizontal = 16.dp)
            .fillMaxWidth()
            .background(c.softButton, RoundedCornerShape(20.dp))
            .padding(vertical = 4.dp),
        content = content,
    )
}

@Composable
internal fun FadingDetailRow(label: String, value: String) {
    val c = MossTheme.colors
    val largeText = LocalDensity.current.fontScale >= 1.5f
    SettingsLabeledRow(label = label, largeText = largeText) {
        FadingText(
            value,
            MossType.body,
            c.secondary,
            maxLines = 2,
            textAlign = if (largeText) TextAlign.Start else TextAlign.End,
            modifier = Modifier.widthIn(max = 200.dp),
        )
    }
}

@Composable
internal fun SettingsLabeledRow(
    label: String,
    largeText: Boolean = LocalDensity.current.fontScale >= 1.5f,
    control: @Composable () -> Unit,
) {
    val c = MossTheme.colors
    if (largeText) {
        Column(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp).semantics(mergeDescendants = true) {},
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(label, style = MossType.body, color = c.text)
            control()
        }
    } else {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = 16.dp, vertical = 10.dp).semantics(mergeDescendants = true) {},
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(label, style = MossType.body, color = c.text, modifier = Modifier.weight(1f))
            control()
        }
    }
}

private fun SettingsEntry.tabName() = if (section.startsWith("bot:"))
    title.substringAfter(": ").replaceFirstChar { it.uppercase() } else fieldWords(title)

/** A field a plugin names by its key (`accountId`) reads "Account id". */
internal fun fieldWords(title: String): String =
    if (title.any { it.isWhitespace() } || title.firstOrNull() !in 'a'..'z') title
    else title.replace(Regex("([a-z])([A-Z])"), "$1 $2").lowercase().replaceFirstChar { it.uppercase() }

/** The rows of the environment's own pages that a search finds, and the pages each opens. */
private fun hostRows(model: SettingsModel, tab: String): List<Pair<String, List<HostPage>>> = when (tab) {
    "keys" -> listOf("Add a provider" to listOf(HostPage.AddProvider)) + if (model.app == PhoneApp.moss) listOf("Saved secrets" to emptyList()) else emptyList()
    "devices" -> model.host.devices.map { it.name to listOf(HostPage.Device(it.id)) } + listOf("Main environment" to emptyList(), "Rename" to emptyList())
    "plugins" -> model.host.plugins.filter { !it.notYet }.map { it.name to listOf(HostPage.Plugin(it.id)) }
    "tools" -> listOf("What each tool may do" to emptyList())
    "privacy" -> listOf("Private files" to emptyList())
    else -> emptyList()
}

@Composable
internal fun SettingsSearch(query: String, words: String, tag: String, change: (String) -> Unit) {
    val c = MossTheme.colors
    OutlinedTextField(query, change, singleLine = true, placeholder = { Text(words) }, shape = RoundedCornerShape(24.dp),
        colors = OutlinedTextFieldDefaults.colors(unfocusedContainerColor = c.softButton, focusedContainerColor = c.softButton,
            unfocusedBorderColor = Color.Transparent, focusedBorderColor = c.secondary),
        modifier = Modifier.fillMaxWidth().padding(16.dp).testTag(tag))
}

@Composable
internal fun SettingsSwitch(on: Boolean, enabled: Boolean, modifier: Modifier, change: (Boolean) -> Unit) {
    val c = MossTheme.colors
    Switch(checked = on, onCheckedChange = change, enabled = enabled, modifier = modifier, colors = SwitchDefaults.colors(
        checkedThumbColor = c.onInverse, checkedTrackColor = c.inverse, checkedBorderColor = Color.Transparent,
        uncheckedThumbColor = c.secondary, uncheckedTrackColor = c.softButton, uncheckedBorderColor = c.stroke))
}

@Composable
private fun TabLink(id: String, title: String, detail: String, open: () -> Unit) {
    val c = MossTheme.colors
    val icon = when (id.substringBefore(':')) {
        "" -> MossIcon.Phone.vector
        "account" -> MossIcon.Account.vector
        "keys" -> MossIcon.Key.vector
        "models" -> MossIcon.Chip.vector
        "privacy" -> MossIcon.DocumentLock.vector
        "devices" -> MossIcon.Devices.vector
        "appearance" -> MossIcon.Palette.vector
        "notifications" -> MossIcon.Bell.vector
        "plugins", "plugin" -> when (id) {
            "plugin:moss/character" -> MossIcon.Character.vector
            "plugin:moss/voice" -> MossIcon.Microphone.vector
            "plugin:moss/usage" -> MossIcon.Chart.vector
            "plugin:moss/delegation" -> MossIcon.Link.vector
            else -> MossIcon.Plugin.vector
        }
        "tools" -> MossIcon.Tools.vector
        "opensky" -> MossIcon.ComputerUse.vector
        "levels" -> MossIcon.Shield.vector
        "bot" -> MossIcon.Smile.vector
        else -> MossIcon.Gear.vector
    }
    Row(Modifier.fillMaxWidth().testTag("settings-tab-$id").clickable(role = Role.Button, onClick = open).padding(16.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        Icon(icon, null, tint = c.text)
        Column(Modifier.weight(1f)) {
            NameText(title, MossType.body, c.text)
            NameText(detail, MossType.line, c.secondary)
        }
        Icon(MossIcon.ChevronRight.vector, null, tint = c.secondary)
    }
}

/** The MOSS folder: what it holds, read again on the way back from Files, and the way there. */
@Composable
private fun MossFolderRows() {
    val context = androidx.compose.ui.platform.LocalContext.current
    val here = inFront()
    var holds by remember { mutableStateOf<MossFolder.Holds?>(null) }
    LaunchedEffect(here) { if (here) holds = withContext(Dispatchers.IO) { MossFolder.holds(MossFolder.root(context)) } }
    SettingsGroup {
        Box(Modifier.testTag("settings-moss-folder")) { FadingDetailRow("MOSS folder", holds?.words(context) ?: " ") }
        Spacer(Modifier.height(2.dp))
        Text(
            "Open in Files",
            style = MossType.body,
            color = MossTheme.colors.text,
            modifier = Modifier
                .fillMaxWidth()
                .testTag("settings-moss-folder-open")
                .clickable(role = Role.Button) { MossFolder.openInFiles(context) }
                .heightIn(min = 52.dp)
                .padding(horizontal = 16.dp, vertical = 15.dp),
        )
    }
    PhoneHelp("MOSS folder", "Your bots and agents can read and change the files in this folder while MOSS is open. They see nothing else on this phone.")
}

@Composable
private fun PhoneTarget(focus: String?, label: String) {
    if (focus != label) return
    val target = remember { BringIntoViewRequester() }
    Spacer(Modifier.fillMaxWidth().height(1.dp).bringIntoViewRequester(target))
    LaunchedEffect(label) {
        withFrameNanos { }
        target.bringIntoView(androidx.compose.ui.geometry.Rect(0f, 0f, 1f, 240f))
    }
}

@Composable
private fun PhoneHelp(label: String, message: String) {
    var open by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().padding(end = 16.dp), horizontalArrangement = Arrangement.End) {
        IconButton(onClick = { open = true }) {
            Icon(MossIcon.Help.vector, "About $label", tint = MossTheme.colors.secondary)
        }
    }
    if (open) AlertDialog(onDismissRequest = { open = false }, title = { Text(label) }, text = { Text(message) },
        confirmButton = { TextButton(onClick = { open = false }) { Text("OK") } })
}
