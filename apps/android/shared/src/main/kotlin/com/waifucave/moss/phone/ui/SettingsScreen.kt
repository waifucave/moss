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
import com.waifucave.moss.phone.vm.asComputer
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
    /** One of its tabs as a page of its own: it opens there and leaves from there, with [nav] in the arrow's place. */
    only: String? = null,
    nav: (@Composable () -> Unit)? = null,
    /** The plugin whose page it opens at: a yes to "Set up GitHub?" leads there. */
    plugin: String? = null,
    /** It opens at the setup guide. */
    guide: Boolean = false,
    /** The guide is through: a new session, where the app starts one. */
    onStart: (() -> Unit)? = null,
    /** The plan and what was used, where the app has it. */
    usage: (@Composable () -> Unit)? = null,
) {
    val examples = LocalDemoExamples.current
    if (examples != null && only == "plugins" && nav != null) return DemoExamplePage(examples, false, nav)
    val engine = model.client
    if (bot != null && engine is com.waifucave.moss.phone.demo.DemoEngineClient) return DemoBotTask(bot.id, bot.name, engine, onBack)
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val now = nowMs()
    val configurationPage = "configuration"
    var helpEntry by remember { mutableStateOf<SettingsEntry?>(null) }
    var choicePickerEntry by remember { mutableStateOf<SettingsEntry?>(null) }
    var addHostModel by remember { mutableStateOf<PairingModel?>(null) }

    DisposableEffect(model) { model.openPages++; onDispose { model.openPages-- } }
    LaunchedEffect(model) { if (settingsFollowed) model.reloadSettings() else model.run() }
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
    var page by remember(model) { mutableStateOf<String?>(when { plugin != null -> "plugins"; guide -> "account"; only != null -> only; bot != null -> "conversation"; model.confirmingUnpair -> ""; else -> null }) }
    var focus by remember { mutableStateOf<String?>(null) }
    var query by remember { mutableStateOf("") }
    /** The environment's own pages opened from a tab, the newest last. */
    var opened by remember(model) { mutableStateOf<List<HostPage>>(listOfNotNull(plugin?.let(HostPage::Plugin), HostPage.Setup.takeIf { guide })) }
    /** The tab another one led to: Back goes there again. */
    var from by remember(model) { mutableStateOf<String?>(null) }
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
        NeedsYouScreen(cards, { model.computer?.name ?: phoneText("Your environment") }, only = raised) { setAside = raised }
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
    val sections = if (bot == null) model.tabs else if (only != null) model.botTabs(bot.id).filter { it.id == only } else model.botTabs(bot.id).filter { it.id != "look" }.toMutableList().apply {
        add(indexOfFirst { it.id.startsWith("plugin:") }.let { if (it < 0) size else it }, SettingsSectionGroup("instructions", "Instructions", emptyList()))
        add(indexOfFirst { it.id == "instructions" } + 1, SettingsSectionGroup("memory", "Memory", emptyList()))
    }
    // A bot whose environment lists no settings of its conversation starts with what it should do.
    if (bot != null && page == "conversation" && model.loadedSettings && sections.none { it.id == "conversation" }) LaunchedEffect(Unit) { page = "instructions" }
    var asking by remember(model) { mutableStateOf(false) }
    val current = sections.firstOrNull { it.id == page }
    val preview = if (bot != null && page == "look") current?.entries.orEmpty().fold(bot) { value, entry ->
        value.withLook(entry, if (entry.knownKind == SettingKind.text) model.draft(entry) else entry.value?.editableText)
    } else null
    // A page of the environment goes when the environment changes or its pages aren't offered any more.
    val top = opened.lastOrNull()?.takeIf { model.hostHere || model.there != null }
    val openPage: (HostPage) -> Unit = { opened = opened + it }
    val back: () -> Unit = { if (model.instructions?.changed == true) asking = true else if (plugin != null && opened.size <= 1) onBack() else if (top != null) opened = opened.dropLast(1) else if (bot != null || page == null || page == only) onBack() else { page = from; from = null; focus = null; opened = emptyList() } }
    BackHandler(enabled = page != null && (page != only || top != null), onBack = back)
    val scroll = key(page, query, top) { rememberScrollState() }

    if (page == "licences") return LicencesScreen(model.app, appName) { page = "about" }
    if (top == HostPage.SettingsFile) model.selectedList?.let { list -> return SettingsFileScreen(model.client, list.computer) { opened = opened.dropLast(1) } }
    model.instructions?.let { words ->
        if (asking) AskToSave(bot?.name ?: "it", save = { asking = false; scope.launch { if (words.save()) onBack() else page = "instructions" } },
            leave = { asking = false; onBack() }) { asking = false }
    }
    Scaffold(
        containerColor = c.background,
        topBar = {
            CenterAlignedTopAppBar(
                modifier = Modifier.softTop(),
                title = { NameText(top?.title(model) ?: (if (bot != null && only == "look") phoneText("Customize") else bot?.name) ?: if (page == "") phoneText("This phone") else if (page == "about") phoneText("About") else if (page == "configuration") phoneText("Settings as JSON") else current?.let { phoneText(it.title) } ?: phoneText("Settings"), MossType.title, c.text) },
                navigationIcon = {
                    Box(Modifier.padding(start = 8.dp)) {
                        if (nav != null && page == only && top == null) nav()
                        // What lies over the chat closes with a cross; a page inside it goes back.
                        else if (page == null && bot == null || bot != null && top == null) RoundButton(MossIcon.Close.vector, phoneText("Close"), onClick = back)
                        else RoundButton(MossIcon.ArrowLeft.vector, phoneText("Back"), onClick = back)
                    }
                },
                actions = { if (page == null && bot == null) Box(Modifier.padding(end = 8.dp)) { RoundButton(MossIcon.Info.vector, phoneText("About {0}", appName)) { page = "about" } } },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = androidx.compose.ui.graphics.Color.Transparent),
            )
        },
        bottomBar = {
            if (page == null && bot == null) FootSearch(query, phoneText("Find a setting"), Modifier.imePadding().navigationBarsPadding().fillMaxWidth().padding(horizontal = 22.dp).padding(bottom = 10.dp), tag = "settings-search") { query = it }
        },
    ) { pad ->
        Column(
            Modifier
                .fillMaxSize()
                .softFoot(maxOf(pad.calculateBottomPadding(), LocalTabSpace.current)) { scroll.canScrollForward }
                .verticalScroll(scroll)
                .padding(pad)
                .padding(bottom = 28.dp + LocalTabSpace.current),
        ) {
            if (page == "configuration" && model.app == PhoneApp.code) {
                val host = model.environments.firstOrNull { it.isSelf && !it.older && it.online }
                if (host == null) CodeNote(phoneText("Couldn’t open or save these settings."))
                else CodeConfiguration(host.entries)
                return@Column
            }
            if (top == HostPage.Setup) {
                Spacer(Modifier.height(16.dp))
                SetupPage(model, openPage, choose = { choicePickerEntry = it }, shard = { previewShard = true }) { onBack(); onStart?.invoke() }
                return@Column
            }
            if (top == HostPage.Usage) {
                Column(Modifier.padding(horizontal = 16.dp)) { usage?.invoke() }
                return@Column
            }
            if (top != null) {
                HostPageBody(top, model, now, openPage, back = { n -> opened = opened.dropLast(n) }) { entry ->
                    SettingEntryRow(model, entry.copy(title = entry.tabName()), null, onHelp = { helpEntry = entry }, onOpenChoices = { choicePickerEntry = entry })
                }
                return@Column
            }
            if (bot != null) {
                val index = sections.indexOfFirst { it.id == page }.coerceAtLeast(0)
                if (only == null) ScrollableTabRow(selectedTabIndex = index, edgePadding = 12.dp, containerColor = c.background) {
                    sections.forEachIndexed { i, section ->
                        Tab(selected = index == i, onClick = { page = section.id }, text = { Text(phoneText(section.title)) })
                    }
                }
                if (preview != null) Box(Modifier.fillMaxWidth().padding(top = 24.dp), contentAlignment = Alignment.Center) {
                    BotPicture(preview, size = 96.dp, modifier = Modifier.testTag("look-preview"))
                }
                if (page == "instructions") model.instructions?.let { BotInstructions(bot.name, it) }
                else if (page == "memory") BotMemory(bot.id, bot.name, model.client)
                else if (current?.entries.isNullOrEmpty() && model.loadedSettings) {
                    if (model.environments.isEmpty() && model.waiting != null) Waits(model)
                    else Text(if (model.olderMoss) phoneText(model.olderMossLine) else model.olderEnvironmentText()
                        ?: model.offlineAsOfText(now) ?: phoneText("No settings available here."), color = c.secondary, modifier = Modifier.padding(24.dp))
                }
            }
            if (page == null && bot == null) {
                val q = query.trim()
                Spacer(Modifier.height(8.dp))
                if (examples == null && q.isEmpty() && model.there == null) NewerVersionRow(model)
                if (q.isEmpty()) SettingsGroup {
                    TabLink("", phoneText("This phone"), model.computer?.let { phoneText("Paired with {0}", it.shown) } ?: phoneText("Not paired")) { page = "" }
                    if (examples == null && model.app == PhoneApp.code) { RowLine(60.dp); ShardRow { previewShard = true } }
                    if (!model.olderMoss && model.environments.size > 1) { RowLine(60.dp); EnvironmentPicker(model) }
                } else {
                    val here = if (examples != null) listOf("Environment", "This phone", "Status", "Screen", "About", "Version", "Built").filter { it.matchesSetting(q) } else listOf("Language", "Environments", "Add an environment", "Environment", "This phone", "Status", "Screen", "MOSS folder", "Unpair", "About", "Version", "Built")
                        .filter { (it.matchesSetting(q) || "This phone".matchesSetting(q)) && (it != "MOSS folder" || model.app == PhoneApp.moss) }
                    if (here.isNotEmpty()) SettingsGroup {
                        here.forEachIndexed { i, label ->
                            if (i > 0) RowLine(60.dp)
                            val about = label in setOf("About", "Version", "Built")
                            TabLink("", phoneText(label), if (about) phoneText("About") else phoneText("This phone"), under = true) { page = if (about) "about" else ""; focus = label }
                        }
                    }
                }
                if (model.app == PhoneApp.moss && model.host.archivedBots.isNotEmpty() && (q.isEmpty() || "Archived bots".matchesSetting(q))) {
                    SettingsSectionHeader(phoneText("Archived bots"))
                    SettingsGroup {
                        model.host.archivedBots.forEachIndexed { index, archived ->
                            if (index > 0) RowLine(16.dp)
                            Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
                                Text(archived.name, color = c.text)
                                val row = "restore:" + archived.id
                                TextButton(enabled = row !in model.host.busy, onClick = { scope.launch { model.host.restore(archived) } }) {
                                    Text(phoneText("Bring back"), color = c.text)
                                }
                                model.host.notes[row]?.let { Text(phoneText(it), color = c.secondary) }
                            }
                        }
                    }
                }
                if (model.app == PhoneApp.code && model.there == null && model.environments.any { it.isSelf && !it.older } &&
                    examples == null && (q.isEmpty() || phoneText("Settings as JSON").matchesSetting(q))) {
                    Spacer(Modifier.height(16.dp))
                    SettingsGroup { TabLink(configurationPage, phoneText("Settings as JSON"), "") { page = configurationPage } }
                }
                if (examples == null && q.isNotEmpty() && model.app == PhoneApp.code && "Shard".matchesSetting(q)) { Spacer(Modifier.height(26.dp)); SettingsGroup { ShardRow { previewShard = true } } }
            }
            if (page == "" && examples == null) {
                PhoneTarget(focus, "Language")
                Spacer(Modifier.height(8.dp))
                SettingsGroup { PhoneLanguagePicker() }
                PhoneTarget(focus, "Environments")
                SettingsSectionHeader(phoneText("Environments"))
                SettingsGroup {
                    model.hosts.forEachIndexed { index, host ->
                        if (index > 0) RowLine(16.dp)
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
                    if (model.hosts.isNotEmpty()) RowLine(16.dp)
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
                        Text(phoneText("Add an environment"), style = MossType.body, color = c.text)
                    }
                }
                model.hostError?.takeUnless { model.unpairFailed }?.let { err ->
                    FadingText(
                        phoneText(err),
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
                            phoneText(model.olderMossLine),
                            style = MossType.line,
                            color = c.secondary,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
                        )
                    }
                } else if (model.waiting != null) {
                    if (query.isBlank()) { Spacer(Modifier.height(26.dp)); Waits(model) }
                } else if (model.environments.isNotEmpty()) {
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

                    val q = query.trim()
                    if (model.pagesMissing && q.isEmpty()) {
                        Spacer(Modifier.height(26.dp))
                        SettingsGroup { ReadAgain(phoneText("Some settings didn’t load.")) { model.host.refresh() } }
                    }
                    if (model.tabsReady && q.isEmpty()) settingsCards(sections).forEach { card ->
                        Spacer(Modifier.height(26.dp))
                        SettingsGroup {
                            card.forEachIndexed { i, section ->
                                if (i > 0) RowLine(60.dp)
                                TabLink(section.id, phoneText(section.title), when (section.id) {
                                    "plugins" -> model.host.plugins.size.let { if (it == 0) "" else phoneText("{0} added", it) }
                                    "appearance", "levels" -> section.entries.firstOrNull()?.let { phoneText(model.displayTitle(it)) }.orEmpty()
                                    else -> ""
                                }) { page = section.id }
                            }
                        }
                    }
                    if (model.tabsReady && q.isNotEmpty()) {
                        val hits = mutableListOf<@Composable () -> Unit>()
                        sections.forEach { section ->
                            section.entries.filter {
                                section.title.matchesSetting(q) || it.title.matchesSetting(q) || it.tabName().matchesSetting(q) || it.help?.matchesSetting(q) == true
                            }.filterNot { model.hostHere && it.id.startsWith("tools:") }.forEach { entry ->
                                hits += { TabLink(section.id, phoneText(entry.tabName()), phoneText(section.title), under = true) {
                                    focus = entry.id; page = section.id
                                    if (section.id == "plugins") opened = listOf(HostPage.Plugin(entry.section.removePrefix("plugin:")))
                                } }
                            }
                            if (model.hostHere) hostRows(model, section.id).filter { it.first.contains(q, true) || section.title.matchesSetting(q) }.forEach { (title, pages) ->
                                hits += { TabLink(section.id, title, phoneText(section.title), under = true) { page = section.id; focus = null; opened = pages } }
                            }
                        }
                        Spacer(Modifier.height(26.dp))
                        if (hits.isNotEmpty()) SettingsGroup { hits.forEachIndexed { i, hit -> if (i > 0) RowLine(60.dp); hit() } }
                    }
                }
            } else if (bot == null && page != "" && page != "about" && model.waiting != null) {
                // Opened from a card, before the environment has answered.
                Spacer(Modifier.height(16.dp))
                Waits(model)
            } else if (current != null) {
                val host = model.hostHere && bot == null
                val entries = when { host && current.id == "plugins" -> emptyList(); host && current.id == "tools" -> current.entries.filterNot { it.id.startsWith("tools:") }; else -> current.entries }
                if (bot == null && current.id == "account" && model.offersAccount) AccountTab(model, openPage, usage != null) { from = page; page = it; focus = null }
                if (host) HostTab(current.id, model, now, openPage)
                if (host && current.id == "devices" && entries.isNotEmpty()) SettingsSectionHeader(phoneText("Connections")) else if (entries.isNotEmpty()) Spacer(Modifier.height(16.dp))
                if (entries.isNotEmpty()) SettingsGroup {
                    entries.forEachIndexed { idx, entry ->
                        key(entry.id) {
                            if (idx > 0) RowLine(16.dp)
                            val request = remember { BringIntoViewRequester() }
                            Box(Modifier.testTag("settings-row-${entry.id}").bringIntoViewRequester(request)) {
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
            if (page == "coding" && model.hostHere && bot == null && model.host.offers("otherAgents")) {
                Spacer(Modifier.height(16.dp))
                SettingsGroup { PageRow(phoneText("From other agents"), tag = "settings-others") { openPage(HostPage.OtherAgents) } }
            }
            if (bot != null && page == "conversation") {
                var archiving by remember(bot.id) { mutableStateOf(false) }
                val row = "archive:" + bot.id
                Spacer(Modifier.height(16.dp))
                SettingsGroup {
                    TextButton(onClick = { archiving = true }, enabled = row !in model.host.busy && model.instructions?.changed != true,
                        modifier = Modifier.fillMaxWidth().testTag("archive-bot")) { Text(phoneText("Archive"), color = c.text) }
                    model.host.notes[row]?.let { Text(phoneText(it), color = c.secondary, modifier = Modifier.padding(16.dp)) }
                }
                if (archiving) AlertDialog(onDismissRequest = { archiving = false }, containerColor = c.card,
                    title = { Text(phoneText("Archive {0}?", bot.name)) },
                    text = { Text(phoneText("Bring it back with its conversation, memory and routines in Settings.")) },
                    confirmButton = { TextButton(onClick = {
                        archiving = false
                        scope.launch { if (model.host.archive(bot)) onBack() }
                    }) { Text(phoneText("Archive"), color = c.text) } },
                    dismissButton = { TextButton(onClick = { archiving = false }) { Text(phoneText("Cancel"), color = c.text) } })
            }
            if (page == "keys" && model.hostHere && bot == null) KeysTabMore(model, openPage)
            if (page == "") {
                // Pairing
                SettingsSectionHeader(phoneText("This phone"))
                SettingsGroup {
                    val pc = model.computer
                    if (pc != null) {
                        PhoneTarget(focus, "Environment")
                        FadingDetailRow(phoneText("Environment"), pc.name)
                        RowLine(16.dp)
                        PhoneTarget(focus, "This phone")
                        FadingDetailRow(phoneText("This phone"), pc.deviceName)
                        RowLine(16.dp)
                        PhoneTarget(focus, "Status")
                        FadingDetailRow(phoneText("Status"), model.lastSeenText(now))
                    } else {
                        Text(phoneText("Not paired"), style = MossType.body, color = c.secondary, modifier = Modifier.padding(16.dp))
                    }
                }

                PhoneTarget(focus, "Screen")
                val envName = model.computer?.name
                if (onScreen != null && envName != null) {
                    Spacer(Modifier.height(22.dp))
                    SettingsGroup {
                        Text(
                            phoneText("Screen"),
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
                    PhoneHelp(phoneText("Screen"), phoneText("Watch and control {0}’s screen from this phone.", envName))
                }

            }
            if (page == "" && examples == null) {
                if (model.app == PhoneApp.moss) {
                    PhoneTarget(focus, "MOSS folder")
                    Spacer(Modifier.height(22.dp))
                    MossFolderRows()
                }

                PhoneTarget(focus, "Unpair")
                Spacer(Modifier.height(22.dp))
                SettingsGroup {
                    Text(
                        if (model.leavesAll) phoneText("Leave your devices") else phoneText("Unpair {0}", model.computer?.shown ?: phoneText("environment")),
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
                    // (Asked here, it is said here: the same row stands on this phone's page under Devices.)
                    if (model.leavesAll) model.host.devices.firstOrNull { it.isCaller }?.let { HostNote(model.host.notes["device:${it.id}"]) }
                }
                PhoneHelp(phoneText("Unpair"), if (model.leavesAll) phoneText("This phone leaves all of your environments. To use it with them again, pair it with any one of them.") else phoneText("This phone forgets the environment. Pair it again to reconnect. To cut off a lost phone, remove it in the environment’s Settings."))
            }
            if (page == "about") {
                Spacer(Modifier.height(8.dp))
                SettingsGroup {
                    PhoneTarget(focus, "Version")
                    FadingDetailRow(phoneText("Version"), model.version)
                    model.built?.let {
                        RowLine(16.dp)
                        PhoneTarget(focus, "Built")
                        Box(Modifier.testTag("settings-built")) { FadingDetailRow(phoneText("Built"), it) }
                    }
                }
                Spacer(Modifier.height(18.dp))
                val browser = androidx.compose.ui.platform.LocalUriHandler.current
                SettingsGroup {
                    PressRow(phoneText("Help"), "settings-help") { runCatching { browser.openUri("https://moss.waifucave.com/docs/") } }
                    PressRow(phoneText("Give feedback"), "settings-feedback") { runCatching { browser.openUri("https://github.com/waifucave/moss/issues") } }
                }
                Spacer(Modifier.height(18.dp))
                SettingsGroup {
                    PrivacyPolicyRow()
                    RowLine(16.dp)
                    Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { page = "licences" }.testTag("settings-licences").heightIn(min = 54.dp).padding(start = 18.dp, end = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(phoneText("Licences"), Modifier.weight(1f), style = MossType.body, color = c.text)
                        Icon(MossIcon.ChevronRight.vector, null, Modifier.size(20.dp), tint = c.secondary)
                    }
                }
            }
        }
    }

    // Dialogs
    if (model.confirmingUnpair) {
        // The one the question names, taken as it is drawn: a press never lands on another that took its place meanwhile.
        val asked = model.computer
        AlertDialog(
            onDismissRequest = { model.confirmingUnpair = false },
            title = { Text(if (model.leavesAll) phoneText("Leave your devices?") else phoneText("Unpair from {0}?", asked?.shown ?: phoneText("this environment"))) },
            text = { Text(if (model.leavesAll) phoneText("This phone forgets all of your environments. Remove it there too, in Settings, Devices.") else phoneText("You will have to scan the code on your environment again.")) },
            confirmButton = {
                TextButton(onClick = {
                    val removedID = asked?.id
                    scope.launch {
                        if (!model.unpair(removedID)) return@launch
                        // (Where the next one can't be asked for, the list still says which it is.)
                        val next = model.computer ?: model.hosts.firstOrNull { it.isActive }?.asComputer()
                        if (next != null) {
                            onHostChanged?.invoke(next, removedID)
                        } else {
                            onUnpaired()
                        }
                    }
                }) { Text(if (model.leavesAll) phoneText("Leave") else phoneText("Unpair"), color = c.destructive) }
            },
            dismissButton = {
                TextButton(onClick = { model.confirmingUnpair = false }) { Text(phoneText("Cancel"), color = c.text) }
            },
            containerColor = c.card,
        )
    }

    if (model.unpairFailed) model.hostError?.let { why ->
        AlertDialog(
            onDismissRequest = { model.unpairFailureRead() },
            title = { Text(phoneText("Unpair")) },
            text = { Text(phoneText(why)) },
            confirmButton = { TextButton(onClick = { model.unpairFailureRead() }) { Text("OK", color = c.text) } },
            containerColor = c.card,
        )
    }

    model.confirmingRemoveHost?.let { target ->
        val message = when {
            target.isActive && model.hosts.size > 1 ->
                phoneText("This phone will forget {0} and switch to another environment. You will have to scan its code again to reconnect.", target.name)
            model.hosts.size <= 1 ->
                phoneText("This phone will forget {0}. You will have to scan the code on your environment again.", target.name)
            else ->
                phoneText("This phone will forget {0}. The environment in use will stay connected.", target.name)
        }
        AlertDialog(
            onDismissRequest = { model.cancelRemoveHost() },
            title = { Text(phoneText("Remove {0}?", target.name)) },
            text = { Text(message) },
            confirmButton = {
                TextButton(onClick = {
                    scope.launch {
                        val res = model.confirmRemoveHost(target.id) ?: return@launch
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
                }) { Text(phoneText("Remove"), color = c.destructive) }
            },
            dismissButton = {
                TextButton(onClick = { model.cancelRemoveHost() }) { Text(phoneText("Cancel"), color = c.text) }
            },
            containerColor = c.card,
        )
    }

    helpEntry?.let { entry ->
        AlertDialog(
            onDismissRequest = { helpEntry = null },
            title = { Text(phoneText(entry.tabName())) },
            text = { Text(if (entry.id in UNLOCK_ROWS) unlockWords(entry.help ?: "") else phoneText(entry.help ?: "")) },
            confirmButton = {
                TextButton(onClick = { helpEntry = null }) { Text("OK", color = c.text) }
            },
            containerColor = c.card,
        )
    }

    PendingConfirmationDialog(model)
}

/** The tabs as cards: what is the person's, how it looks and tells, what bots can use, what they may do; then what plugins add. */
internal fun settingsCards(tabs: List<SettingsSectionGroup>): List<List<SettingsSectionGroup>> {
    val known = listOf(setOf("account", "keys", "models", "devices"), setOf("appearance", "notifications"), setOf("plugins", "tools", "opensky"), setOf("privacy", "telemetry", "levels"))
    return (known.map { ids -> tabs.filter { it.id in ids } } + listOf(tabs.filter { tab -> known.none { tab.id in it } })).filter { it.isNotEmpty() }
}

@Composable
private fun ShardRow(open: () -> Unit) {
    val c = MossTheme.colors
    Row(Modifier.fillMaxWidth().testTag("settings-shard").clickable(role = Role.Button, onClick = open).heightIn(min = 54.dp).padding(start = 14.dp, end = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        PersonalShard(null, 32.dp)
        Spacer(Modifier.width(14.dp))
        Text(phoneText("Shard"), Modifier.weight(1f), style = MossType.chat, color = c.text)
        Icon(MossIcon.ChevronRight.vector, null, Modifier.size(18.dp), tint = c.quiet)
    }
}

/** Which environment's settings these are, when there are several. */
@Composable
private fun EnvironmentPicker(model: SettingsModel) {
    val c = MossTheme.colors
    var open by remember { mutableStateOf(false) }
    val selected = model.selectedList
    Row(Modifier.fillMaxWidth().heightIn(min = 54.dp).padding(start = 18.dp, end = 14.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(MossIcon.Laptop.vector, null, Modifier.size(24.dp), tint = c.text)
        Spacer(Modifier.width(18.dp))
        FadingText(phoneText("Environment"), MossType.chat, c.text, Modifier.weight(1f))
        Box {
            FadingMenuTrigger(label = phoneText("Environment"), currentTitle = selected?.computer ?: "", onClick = { open = true })
            DropdownMenu(open, { open = false }, shape = RoundedCornerShape(24.dp), containerColor = c.card) {
                model.environments.forEach { env ->
                    DropdownMenuItem({ FadingText(if (env.online) env.computer else phoneText("{0} (Offline)", env.computer), MossType.body, c.text, maxLines = 2) }, { open = false; model.selectedEnvironment = env.computer },
                        trailingIcon = if (env.computer == selected?.computer) ({ Icon(MossIcon.Check.vector, phoneText("Chosen"), Modifier.size(18.dp)) }) else null)
                }
            }
        }
    }
}

@Composable
private fun PendingConfirmationDialog(model: SettingsModel) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val pending = model.pendingConfirmation ?: return
    AlertDialog(
        onDismissRequest = { model.cancelConfirmation() },
        title = { Text(phoneText(pending.entry.title)) },
        text = {
            val bytes = pending.entry.downloadBytes
            Text(if (bytes != null && pending.choice.confirm) phoneText("There is no room for both. MOSS removes the local model on {1}, then downloads it again ({0}).", byteCount(bytes), pending.computer)
                else if (bytes != null) phoneText("Download the local model ({0}) on {1}?", byteCount(bytes), pending.computer)
                else phoneText("Change {0} to {1}?", phoneText(pending.entry.title), choiceWords(pending.entry.id, pending.choice.title)))
        },
        confirmButton = {
            TextButton(onClick = { scope.launch { model.confirmPending() } }) { Text(phoneText("Confirm"), color = c.text) }
        },
        dismissButton = {
            TextButton(onClick = { model.cancelConfirmation() }) { Text(phoneText("Cancel"), color = c.secondary) }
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
            host.shown,
            MossType.body,
            c.text,
            maxLines = 2,
            modifier = Modifier.weight(1f),
        )
        if (host.isActive) {
            Icon(
                MossIcon.Check.vector,
                contentDescription = phoneText("Active"),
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
                contentDescription = phoneText("Remove {0}", host.shown),
                tint = c.secondary,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}

/** A setting that is a key: typed or pasted once into the entry card's own field, sent, and never shown again. A saved one is replaced or removed. */
@Composable
private fun KeyField(model: SettingsModel, entry: SettingsEntry) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val slot = remember(entry.id) { FieldSlot() }
    var replacing by remember(entry.id) { mutableStateOf(false) }
    var unfit by remember(entry.id) { mutableStateOf(false) }
    val saved = entry.set == true
    @Composable fun press(title: String, quiet: Boolean = false, act: () -> Unit) = TextButton(onClick = act, contentPadding = PaddingValues(horizontal = 8.dp),
        modifier = Modifier.heightIn(min = 44.dp).semantics { contentDescription = "$title ${entry.title}" }) { Text(title, style = MossType.line, color = if (quiet) c.secondary else c.text) }
    if (model.saving(entry)) return Box(Modifier.heightIn(min = 44.dp), contentAlignment = Alignment.CenterStart) { CircularProgressIndicator(Modifier.size(20.dp), color = c.secondary, strokeWidth = 2.dp) }
    Row(Modifier.fillMaxWidth().testTag("settings-key-${entry.id}"), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (saved && !replacing) {
            Box(Modifier.offset(x = (-8).dp)) { press(phoneText("Replace")) { replacing = true } }
            press(phoneText("Remove"), quiet = true) { scope.launch { model.setSecret(entry, null) } }
        } else {
            PrivateKeyField(slot, entry.title, if (saved) phoneText("Paste the new one") else phoneText("Paste it here"), Modifier.weight(1f))
            press(phoneText("Save")) {
                val value = slot.field?.take()
                unfit = value.isNullOrBlank()
                if (!unfit) scope.launch { if (model.setSecret(entry, value)) replacing = false }
            }
            if (replacing) press(phoneText("Cancel"), quiet = true) { replacing = false; unfit = false }
        }
    }
    if (unfit) Text(phoneText(UNFIT_KEY), style = MossType.footnote, color = c.secondary)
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
    // The local model's download says where it stands in a sentence, and who may unlock a Mac is a list of names: under its label, whole, as large text has it.
    val largeText = LocalDensity.current.fontScale >= 1.5f || entry.id == "model.localFiles" || entry.id == "opensky:unlock.who" || entry.id == "opensky:question.who"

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
                    if (editable || entry.section == "telemetry") {
                        SettingsSwitch(checked, editable, Modifier.semantics { contentDescription = phoneText(entry.title) }) { v -> scope.launch { model.setToggle(entry, v) } }
                    } else {
                        FadingText(
                            phoneText(entry.value?.displayText ?: "Off"),
                            MossType.body,
                            c.secondary,
                            maxLines = 1,
                        )
                    }
                }
            }

            SettingKind.choice -> {
                val current = model.displayTitle(entry).let { if (entry.choicesFrom == null) choiceWords(entry.id, it) else it }
                if (preview != null && entry.id == "bot:${preview.id}.material" && !entry.choices.isNullOrEmpty()) {
                    SettingTitleBar(entry, onHelp)
                    MaterialSwatches(preview, model.choices(entry), entry.value, editable) { choice ->
                        scope.launch { model.choose(entry, choice.value, choice) }
                    }
                } else if (entry.choicesFrom != null) {
                    val rowMod = if (editable) Modifier.testTag("settings-choices-${entry.id}").clickable(role = Role.Button, onClick = onOpenChoices) else Modifier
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
                                    label = phoneText(entry.title),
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
                                                    FadingText(if (entry.choicesFrom == null) choiceWords(entry.id, choice.title) else choice.title, MossType.body, c.text, maxLines = 2, modifier = Modifier.weight(1f))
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
                                placeholder = phoneText("Number"),
                                keyboardType = KeyboardType.Decimal,
                                alignEnd = !largeText,
                                onDone = { scope.launch { model.setNumber(entry, model.draft(entry)) } },
                                modifier = Modifier.widthIn(min = 72.dp, max = 140.dp).semantics { contentDescription = phoneText(entry.title) },
                            )
                            if (dirty) {
                                TextButton(
                                    onClick = { scope.launch { model.setNumber(entry, model.draft(entry)) } },
                                    contentPadding = PaddingValues(horizontal = 8.dp),
                                ) {
                                    Text(phoneText("Save"), style = MossType.line, fontWeight = FontWeight.SemiBold, color = c.text)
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
                                placeholder = phoneText("Value"),
                                keyboardType = KeyboardType.Text,
                                lines = if (entry.id == "coding.instructions") 6 else 1,
                                alignEnd = !largeText,
                                onDone = { scope.launch { model.setText(entry, model.draft(entry)) } },
                                // Under its name, at large letters, it has the row's whole width.
                                modifier = (if (largeText) Modifier.weight(1f, fill = false) else Modifier.widthIn(min = 96.dp, max = 200.dp))
                                    .semantics { contentDescription = phoneText(entry.title) },
                            )
                            if (dirty) {
                                TextButton(
                                    onClick = { scope.launch { model.setText(entry, model.draft(entry)) } },
                                    contentPadding = PaddingValues(horizontal = 8.dp),
                                ) {
                                    Text(phoneText("Save"), style = MossType.line, fontWeight = FontWeight.SemiBold, color = c.text)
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
                        if (entry.set == true) phoneText("Saved") else phoneText("Not set"),
                        style = MossType.body,
                        color = c.secondary,
                    )
                }
                if (editable) KeyField(model, entry)
            }

            SettingKind.state -> if (entry.id == "telemetry.preview") {
                var report by remember(model.selectedList) { mutableStateOf<String?>(null) }
                Text(entry.value?.displayText.orEmpty(), style = MossType.footnote, color = c.secondary)
                TextButton(onClick = {
                    scope.launch {
                        model.loadChoices(entry)
                        report = model.choicesError(entry) ?: model.choices(entry).joinToString("") { it.title }.ifEmpty { "[]" }
                    }
                }) { Text(phoneText(entry.title), color = c.text) }
                report?.let { Text(it, style = MossType.footnote, color = c.text) }
            } else {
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

        if (entry.helpInline) entry.help?.let {
            Text(phoneText(it), style = MossType.footnote, color = c.secondary)
        }
        if (hereLine != null) {
            Text(hereLine, style = MossType.footnote, color = c.secondary)
        }
        if (errorText != null) {
            FadingText(phoneText(errorText), MossType.footnote, c.secondary, maxLines = 2)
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
            if (entry.id.startsWith("opensky:") && entry.id !in UNLOCK_ROWS) entry.title else phoneText(entry.title),
            style = MossType.body,
            color = c.text,
            modifier = Modifier.weight(1f, fill = false),
        )
        if (entry.help != null && !entry.helpInline) {
            IconButton(
                onClick = onHelp,
                modifier = Modifier.size(40.dp),
            ) {
                Icon(
                    MossIcon.Help.vector,
                    contentDescription = phoneText("About {0}", phoneText(entry.title)),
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
    largeText: Boolean = LocalDensity.current.fontScale >= 1.5f,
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
            maxLines = if (largeText) Int.MAX_VALUE else 2,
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
        if (q.isEmpty()) allChoices else allChoices.filter { (if (it.value == SettingValue.Null) phoneText(it.title) else it.title).contains(q, ignoreCase = true) }
    }

    Scaffold(
        containerColor = c.background,
        topBar = {
            CenterAlignedTopAppBar(
                modifier = Modifier.softTop(),
                title = { FadingText(phoneText(currentEntry.title), MossType.title, c.text, maxLines = 1) },
                navigationIcon = {
                    RoundButton(MossIcon.ArrowLeft.vector, phoneText("Back"), onClick = onBack)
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
                placeholder = { Text(phoneText("Search"), color = c.secondary) },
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
                            if (idx > 0) RowLine(16.dp)
                            val isSelected = model.isCurrent(choice, currentEntry)
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 52.dp)
                                    .testTag("settings-choice-${choice.value.displayText}")
                                    .clickable(enabled = choice.off == null, role = Role.RadioButton) {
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
                                Column(Modifier.weight(1f)) {
                                    FadingText(if (entry.choicesFrom == null || choice.value == SettingValue.Null) phoneText(choice.title) else choice.title, MossType.body, if (choice.off == null) c.text else c.secondary, maxLines = 2)
                                    (choice.off ?: choice.detail)?.let { Text(modelWords(it), style = MossType.footnote, color = c.secondary) }
                                }
                                if (isSelected) Icon(MossIcon.Check.vector, null, tint = c.text, modifier = Modifier.size(20.dp))
                            }
                        }
                        model.typedChoice(query, currentEntry)?.let { own ->
                            if (filtered.isNotEmpty()) RowLine(16.dp)
                            Row(
                                modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp).testTag("settings-choice-typed")
                                    .clickable(role = Role.Button) {
                                        scope.launch {
                                            model.choose(currentEntry, SettingValue.Text(own))
                                            if (model.error(currentEntry) == null) onBack()
                                        }
                                    }
                                    .padding(horizontal = 16.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) { FadingText(phoneText("Use “{0}”", own), MossType.body, c.text, maxLines = 2) }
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
        modifier = Modifier.padding(start = 37.dp, end = end, top = 22.dp, bottom = 6.dp).semantics { heading() },
    )
}

/** The corner of a settings card. */
private val SETTINGS_CARD = RoundedCornerShape(25.dp)

/** Settings that belong together: a card, its rows parted by [RowLine]. */
@Composable
internal fun SettingsGroup(content: @Composable ColumnScope.() -> Unit) {
    val c = MossTheme.colors
    Column(
        Modifier
            .padding(horizontal = 19.dp)
            .fillMaxWidth()
            .clip(SETTINGS_CARD)
            .background(c.botBubble)
            .bubbleRim(SETTINGS_CARD),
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

private fun String.matchesSetting(q: String) = contains(q, true) || phoneText(this).contains(q, true)

@Composable
private fun PhoneLanguagePicker() {
    val context = androidx.compose.ui.platform.LocalContext.current
    val label = phoneText("Language")
    val options = listOf("system" to phoneText("Use system language"), "en" to "English", "ja" to "日本語")
    var open by remember { mutableStateOf(false) }
    SettingsLabeledRow(label) {
        Box(Modifier.testTag("settings-language")) {
            FadingMenuTrigger(label, options.firstOrNull { it.first == PhoneWords.choice }?.second ?: options.first().second, { open = true })
            DropdownMenu(open, { open = false }, containerColor = MossTheme.colors.card) {
                options.forEach { (id, name) ->
                    DropdownMenuItem(text = { Text(name) }, onClick = {
                        open = false
                        PhoneWords.chooseInApp(context, id)
                    })
                }
            }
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
    "keys" -> listOf(phoneText("Add a provider") to listOf(HostPage.AddProvider)) + if (model.app == PhoneApp.moss) listOf(phoneText("Saved secrets") to emptyList()) else emptyList()
    "devices" -> model.host.devices.map { it.name to listOf(HostPage.Device(it.id)) } + listOf(phoneText("Main environment") to emptyList(), phoneText("Rename") to emptyList())
    "plugins" -> model.host.plugins.filter { !it.notYet }.map { it.name to listOf(HostPage.Plugin(it.id)) }
    "tools" -> listOf(phoneText("What each tool may do") to emptyList())
    "privacy" -> listOf(phoneText("Private files") to emptyList())
    "account" -> buildList {
        if (model.host.offers("account")) add(phoneText("Sign out") to emptyList<HostPage>())
        if (model.host.offers("account") && model.app == PhoneApp.code) add(phoneText("Setup guide") to listOf(HostPage.Setup))
        if (model.host.offers("settingsFile")) add(phoneText("Settings file") to listOf(HostPage.SettingsFile))
    }
    "coding" -> if (model.host.offers("otherAgents")) listOf(phoneText("From other agents") to listOf(HostPage.OtherAgents)) else emptyList()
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
internal fun SettingsSwitch(on: Boolean, enabled: Boolean, modifier: Modifier, /** None where the whole row is the switch. */ change: ((Boolean) -> Unit)?) {
    val c = MossTheme.colors
    Switch(checked = on, onCheckedChange = change, enabled = enabled, modifier = modifier, colors = SwitchDefaults.colors(
        checkedThumbColor = c.onInverse, checkedTrackColor = c.inverse, checkedBorderColor = Color.Transparent,
        uncheckedThumbColor = c.secondary, uncheckedTrackColor = c.softButton, uncheckedBorderColor = c.stroke))
}

@Composable
private fun TabLink(id: String, title: String, detail: String, /** What it is found in stands under it, not at its end. */ under: Boolean = false, open: () -> Unit) {
    val c = MossTheme.colors
    val icon = when (id.substringBefore(':')) {
        "" -> MossIcon.Phone.vector
        "account" -> MossIcon.Account.vector
        "keys" -> MossIcon.Key.vector
        "models" -> MossIcon.Chip.vector
        "privacy" -> MossIcon.DocumentLock.vector
        "telemetry" -> MossIcon.Chart.vector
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
    // The largest letters leave no room for both on one line.
    val below = under || largeText() && detail.isNotEmpty()
    Row(Modifier.fillMaxWidth().testTag("settings-tab-$id").clickable(role = Role.Button, onClick = open).heightIn(min = 54.dp).padding(start = 18.dp, end = 16.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, Modifier.size(24.dp), tint = c.text)
        Spacer(Modifier.width(18.dp))
        Column(Modifier.weight(1f)) {
            FadingText(title, MossType.chat, c.text, maxLines = 2)
            if (below) FadingText(detail, MossType.footnote, c.quiet)
        }
        if (!below && detail.isNotEmpty()) { Spacer(Modifier.width(12.dp)); FadingText(detail, MossType.chat, c.quiet, Modifier.widthIn(max = 150.dp)) }
        Spacer(Modifier.width(10.dp))
        Icon(MossIcon.ChevronRight.vector, null, Modifier.size(18.dp), tint = c.quiet)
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
        Box(Modifier.testTag("settings-moss-folder")) { FadingDetailRow(phoneText("MOSS folder"), holds?.words(context) ?: " ") }
        Spacer(Modifier.height(2.dp))
        Text(
            phoneText("Open in Files"),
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
    PhoneHelp(phoneText("MOSS folder"), phoneText("Your bots and agents can read and change the files in this folder while MOSS is open. They see nothing else on this phone."))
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
            Icon(MossIcon.Help.vector, phoneText("About {0}", label), tint = MossTheme.colors.secondary)
        }
    }
    if (open) AlertDialog(onDismissRequest = { open = false }, title = { Text(label) }, text = { Text(message) },
        confirmButton = { TextButton(onClick = { open = false }) { Text("OK") } })
}
