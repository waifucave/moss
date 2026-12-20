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
import androidx.compose.material.icons.outlined.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.UnfoldMore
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
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.PairingModel
import com.waifucave.moss.phone.vm.SettingsModel
import kotlinx.coroutines.launch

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
) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val now = nowMs()
    var helpEntry by remember { mutableStateOf<SettingsEntry?>(null) }
    var choicePickerEntry by remember { mutableStateOf<SettingsEntry?>(null) }
    var addHostModel by remember { mutableStateOf<PairingModel?>(null) }

    if (!settingsFollowed) LaunchedEffect(model) { model.run() }
    var previewShard by remember { mutableStateOf(false) }
    if (previewShard) AlertDialog(
        onDismissRequest = { previewShard = false },
        title = { Text("Shard") },
        text = { Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { PersonalShard(null, 168.dp) } },
        confirmButton = { TextButton(onClick = { previewShard = false }) { Text("Done") } },
    )
    val resumed = inFront()
    var wasInFront by remember(model) { mutableStateOf(resumed) }
    LaunchedEffect(model, resumed) {
        val returning = resumed && !wasInFront
        wasInFront = resumed
        if (returning) model.reloadSettings()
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

    var page by remember(model) { mutableStateOf<String?>(when { bot != null -> "look"; model.confirmingUnpair -> ""; else -> null }) }
    var focus by remember { mutableStateOf<String?>(null) }
    var query by remember { mutableStateOf("") }
    val sections = if (bot == null) model.appSections else model.botTabs(bot.id)
    val current = sections.firstOrNull { it.id == page }
    val preview = if (bot != null && page == "look") current?.entries.orEmpty().fold(bot) { value, entry ->
        value.withLook(entry, if (entry.knownKind == SettingKind.text) model.draft(entry) else entry.value?.editableText)
    } else null
    val back: () -> Unit = { if (bot != null || page == null) onBack() else { page = null; focus = null } }
    BackHandler(enabled = page != null, onBack = back)
    val scroll = key(page, query) { rememberScrollState() }

    Scaffold(
        containerColor = c.background,
        topBar = {
            CenterAlignedTopAppBar(
                modifier = Modifier.softTop(),
                title = { NameText(bot?.name ?: if (page == "") "This phone" else current?.title ?: "Settings", MossType.title, c.text) },
                navigationIcon = {
                    RoundButton(Icons.AutoMirrored.Filled.ArrowBack, "Back", onClick = back)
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
                if (current?.entries.isNullOrEmpty() && model.loadedSettings) Text(
                    "No settings available here.", color = c.secondary, modifier = Modifier.padding(24.dp))
            }
            if (page == null && bot == null) {
                val q = query.trim()
                OutlinedTextField(query, { query = it }, singleLine = true,
                    placeholder = { Text("Find a setting") }, shape = RoundedCornerShape(24.dp),
                    colors = OutlinedTextFieldDefaults.colors(unfocusedContainerColor = c.softButton, focusedContainerColor = c.softButton,
                        unfocusedBorderColor = Color.Transparent, focusedBorderColor = c.secondary),
                    modifier = Modifier.fillMaxWidth().padding(16.dp).testTag("settings-search"))
                if (q.isEmpty()) SettingsGroup {
                    TabLink("", "This phone", model.computer?.name ?: "Not paired") { page = "" }
                } else SettingsGroup {
                    listOf("Hosts", "Add a host", "Environment", "This phone", "Status", "Screen", "Unpair", "About", "Version")
                        .filter { it.contains(q, true) || "This phone".contains(q, true) }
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
                PhoneTarget(focus, "Hosts")
                SettingsSectionHeader("Hosts")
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
                            onRemove = { model.requestRemoveHost(host) },
                        )
                    }
                    if (model.hosts.isNotEmpty()) {
                        Spacer(Modifier.height(2.dp))
                    }
                    PhoneTarget(focus, "Add a host")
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
                        Text("Add a host", style = MossType.body, color = c.text)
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
                                                        if (isCurrent) Icon(Icons.Filled.Check, null, tint = c.text, modifier = Modifier.size(18.dp))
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
                    SettingsGroup {
                        val q = query.trim()
                        sections.forEach { section ->
                            if (q.isEmpty()) {
                                val only = section.entries.singleOrNull()
                                val line = if (only == null) section.entries.joinToString(", ") { it.tabName() }
                                else only.tabName() + ": " + when (only.knownKind) {
                                    SettingKind.secret -> if (only.set == true) "Set" else "Not set"
                                    SettingKind.choice -> model.displayTitle(only)
                                    else -> only.value?.displayText ?: "—"
                                }
                                TabLink(section.id, section.title, line) { page = section.id }
                            } else section.entries.filter {
                                section.title.contains(q, true) || it.title.contains(q, true) || it.help?.contains(q, true) == true
                            }.forEach { entry ->
                                TabLink(section.id, entry.tabName(), section.title) { focus = entry.id; page = section.id }
                            }
                        }
                    }
                }
            } else if (current != null) {
                Spacer(Modifier.height(16.dp))
                SettingsGroup {
                    current.entries.forEachIndexed { idx, entry ->
                        key(entry.id) {
                            if (idx > 0) Spacer(Modifier.height(2.dp))
                            val request = remember { BringIntoViewRequester() }
                            Box(Modifier.bringIntoViewRequester(request)) {
                                SettingEntryRow(model, entry.copy(title = entry.tabName()), preview,
                                    onHelp = { helpEntry = entry }, onOpenChoices = { choicePickerEntry = entry })
                            }
                            LaunchedEffect(focus) {
                                if (focus == entry.id) { withFrameNanos { }; request.bringIntoView() }
                            }
                        }
                    }
                }
            }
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

                PhoneTarget(focus, "Unpair")
                Spacer(Modifier.height(22.dp))
                SettingsGroup {
                    Text(
                        "Unpair ${model.computer?.name ?: "environment"}",
                        style = MossType.body,
                        color = if (model.computer != null) c.destructive else c.secondary,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(enabled = model.computer != null, role = Role.Button) { model.confirmingUnpair = true }
                            .heightIn(min = 52.dp)
                            .padding(horizontal = 16.dp, vertical = 15.dp),
                    )
                }
                PhoneHelp("Unpair", "This phone forgets the environment. Pair it again to reconnect. To cut off a lost phone, remove it in the environment’s Settings.")

                PhoneTarget(focus, "About")
                SettingsSectionHeader("About")
                SettingsGroup {
                    PhoneTarget(focus, "Version")
                    FadingDetailRow("Version", model.version)
                }
            }
        }
    }

    // Dialogs
    if (model.confirmingUnpair) {
        AlertDialog(
            onDismissRequest = { model.confirmingUnpair = false },
            title = { Text("Unpair from ${model.computer?.name ?: "this environment"}?") },
            text = { Text("You will have to scan the code on your environment again.") },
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
                }) { Text("Unpair", color = c.destructive) }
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
                "This phone will forget ${target.name} and switch to another host. You will have to scan its code again to reconnect."
            model.hosts.size <= 1 ->
                "This phone will forget ${target.name}. You will have to scan the code on your environment again."
            else ->
                "This phone will forget ${target.name}. Your active host will stay connected."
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
    onRemove: () -> Unit,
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
                Icons.Filled.Check,
                contentDescription = "Active",
                tint = c.text,
                modifier = Modifier.padding(horizontal = 4.dp).size(20.dp),
            )
        }
        IconButton(
            onClick = onRemove,
            enabled = enabled,
            modifier = Modifier.size(48.dp),
        ) {
            Icon(
                Icons.Outlined.DeleteOutline,
                contentDescription = "Remove ${host.name}",
                tint = c.secondary,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}

@Composable
private fun SettingEntryRow(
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
    val largeText = LocalDensity.current.fontScale >= 1.5f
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
                        Switch(
                            checked = checked,
                            onCheckedChange = { v -> scope.launch { model.setToggle(entry, v) } },
                            colors = SwitchDefaults.colors(
                                checkedThumbColor = c.onInverse,
                                checkedTrackColor = c.inverse,
                                checkedBorderColor = Color.Transparent,
                                uncheckedThumbColor = c.secondary,
                                uncheckedTrackColor = c.softButton,
                                uncheckedBorderColor = c.stroke,
                            ),
                            modifier = Modifier.semantics { contentDescription = entry.title },
                        )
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
                                    maxLines = 2,
                                    textAlign = if (largeText) TextAlign.Start else TextAlign.End,
                                    modifier = Modifier.widthIn(max = 200.dp),
                                )
                                if (editable) {
                                    Icon(
                                        Icons.AutoMirrored.Filled.KeyboardArrowRight,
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
                                                    if (isCurrent) Icon(Icons.Filled.Check, null, tint = c.text, modifier = Modifier.size(18.dp))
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
                                maxLines = 2,
                                textAlign = if (largeText) TextAlign.Start else TextAlign.End,
                                modifier = Modifier.widthIn(max = 200.dp),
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
                                if (active) Icon(Icons.Filled.Check, null, tint = c.text,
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
                    Icons.AutoMirrored.Outlined.HelpOutline,
                    contentDescription = "About ${entry.title}",
                    tint = c.secondary,
                    modifier = Modifier.size(16.dp),
                )
            }
        }
    }
}

@Composable
private fun CompactSettingField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    keyboardType: KeyboardType,
    password: Boolean = false,
    alignEnd: Boolean = true,
    onDone: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val c = MossTheme.colors
    val textAlign = if (alignEnd) TextAlign.End else TextAlign.Start
    BasicTextField(
        value = value,
        onValueChange = onValueChange,
        singleLine = true,
        textStyle = MossType.body.copy(color = c.text, textAlign = textAlign),
        cursorBrush = SolidColor(c.text),
        visualTransformation = if (password) PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
        keyboardOptions = KeyboardOptions(
            keyboardType = keyboardType,
            autoCorrectEnabled = !password,
            imeAction = ImeAction.Done,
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
private fun FadingMenuTrigger(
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
            maxLines = 2,
            textAlign = if (largeText) TextAlign.Start else TextAlign.End,
            modifier = Modifier.widthIn(max = 200.dp),
        )
        Icon(
            Icons.Outlined.UnfoldMore,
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
                    RoundButton(Icons.AutoMirrored.Filled.ArrowBack, "Back", onClick = onBack)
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
                                if (isSelected) Icon(Icons.Filled.Check, null, tint = c.text, modifier = Modifier.size(20.dp))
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
private fun SettingsSectionHeader(text: String) {
    Text(
        text,
        style = MossType.footnote,
        fontWeight = FontWeight.Medium,
        color = MossTheme.colors.secondary,
        modifier = Modifier.padding(start = 32.dp, end = 32.dp, top = 22.dp, bottom = 6.dp).semantics { heading() },
    )
}

@Composable
private fun SettingsGroup(content: @Composable ColumnScope.() -> Unit) {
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
private fun FadingDetailRow(label: String, value: String) {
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
private fun SettingsLabeledRow(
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
    title.substringAfter(": ").replaceFirstChar { it.uppercase() } else title

@Composable
private fun TabLink(id: String, title: String, detail: String, open: () -> Unit) {
    val c = MossTheme.colors
    val icon = when (id.substringBefore(':')) {
        "" -> Icons.Outlined.PhoneAndroid
        "account" -> Icons.Outlined.Person
        "keys" -> Icons.Outlined.Key
        "devices" -> Icons.Outlined.Devices
        "appearance" -> Icons.Outlined.Palette
        "notifications" -> Icons.Outlined.Notifications
        "plugins", "plugin" -> Icons.Outlined.Extension
        "tools" -> Icons.Outlined.Build
        "levels" -> Icons.Outlined.VerifiedUser
        "bot" -> Icons.Outlined.SentimentSatisfied
        else -> Icons.Outlined.Settings
    }
    Row(Modifier.fillMaxWidth().testTag("settings-tab-$id").clickable(role = Role.Button, onClick = open).padding(16.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        Icon(icon, null, tint = c.text)
        Column(Modifier.weight(1f)) {
            NameText(title, MossType.body, c.text)
            NameText(detail, MossType.line, c.secondary)
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = c.secondary)
    }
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
            Icon(Icons.AutoMirrored.Outlined.HelpOutline, "About $label", tint = MossTheme.colors.secondary)
        }
    }
    if (open) AlertDialog(onDismissRequest = { open = false }, title = { Text(label) }, text = { Text(message) },
        confirmButton = { TextButton(onClick = { open = false }) { Text("OK") } })
}
