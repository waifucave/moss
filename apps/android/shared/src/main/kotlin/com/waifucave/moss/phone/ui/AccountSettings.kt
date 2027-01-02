package com.waifucave.moss.phone.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.HostSettingsModel
import com.waifucave.moss.phone.vm.SettingsFileEdit
import com.waifucave.moss.phone.vm.SettingsModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// Settings, Account: who is signed in on the environment and the way in and out, the guide's steps, its settings file; and beside it the two pages the
// desktop keeps under Coding agent and Plugins: what other coding agents have set up, and which plugin fills a place only one can.
// The same pages as the iPhone's `AccountSettings.swift`.

/** [go]: to another of Settings' tabs, from which Back leads here again. */
@Composable
internal fun AccountTab(model: SettingsModel, open: (HostPage) -> Unit, usage: Boolean, go: (String) -> Unit) {
    val host = model.host
    val scope = rememberCoroutineScope()
    // The environment whose account this is; "" for the one this phone is with.
    val environment = model.selectedList?.let { if (it.isSelf) "" else it.computer }.orEmpty()
    val row = "account:$environment"
    val waits = environment in host.signingIn
    val here = inFront()
    if (host.offers("account")) {
        if (here) LaunchedEffect(environment, waits) {
            host.loadAccount(environment)
            // The sign-in ends in the browser there: read again until it did.
            while (environment in host.signingIn) { delay(2_000); host.loadAccount(environment) }
        }
        val account = host.accounts[environment]
        Spacer(Modifier.height(16.dp))
        SettingsGroup {
            FadingDetailRow(phoneText("Account"), when { account == null -> ""; account.signedIn -> account.who ?: phoneText("Signed in"); else -> phoneText("Not signed in") })
            if (account?.signedIn == true) PressRow(phoneText("Sign out"), "settings-account-out", enabled = row !in host.busy) { scope.launch { host.signOut(environment) } }
            else if (account != null) HostAccount.Service.entries.forEach { service ->
                PressRow(phoneText(service.button), "settings-account-${service.name}", enabled = row !in host.busy) { scope.launch { host.signIn(service, environment) } }
            }
            if (waits) HostNote(phoneText("Finish signing in in the browser on {0}.", model.selectedList?.computer ?: phoneText("your environment")))
            ReadAgain(host.readNotes[row]) { host.loadAccount(environment) }
            HostNote(host.notes[row])
        }
        if (account?.signedIn == false) HostNote(phoneText("Signing in links your environments and phone."), Modifier.padding(horizontal = 16.dp))
    }
    Spacer(Modifier.height(16.dp))
    SettingsGroup {
        if (model.hostHere) {
            PageRow(phoneText("Devices"), value = host.devices.size.let { if (it == 0) "" else "$it" }, tag = "settings-account-devices") { go("devices") }
            if (usage) PageRow(phoneText("Plan and usage"), tag = "settings-account-usage") { open(HostPage.Usage) }
            if (host.offers("account") && model.app == PhoneApp.code) PageRow(phoneText("Setup guide"), tag = "settings-setup") { open(HostPage.Setup) }
        }
        if (host.offers("settingsFile")) PageRow(phoneText("Settings file"), tag = "settings-file") { open(HostPage.SettingsFile) }
    }
}

/** The first steps on an environment, for somebody who starts with the phone: the desktop's setup guide, each step on the page it has in Settings. */
@Composable
internal fun SetupPage(model: SettingsModel, open: (HostPage) -> Unit, choose: (SettingsEntry) -> Unit, shard: () -> Unit, done: () -> Unit) {
    LaunchedEffect(model) { model.host.loadProviders() }
    val default = model.entry("model.default")
    val chosen = default?.takeIf { it.value != null && it.value != SettingValue.Null }?.let(model::displayTitle)
    // (A provider that is signed in to, and not by a key, has no row there: a default model says as much.)
    val keys = model.tabs.firstOrNull { it.id == "keys" }?.entries.orEmpty().filter { it.knownKind == SettingKind.secret && it.set == true }
    val added = keys.isNotEmpty() || chosen != null
    val finished = phoneText("Done")
    SettingsGroup {
        PageRow("1. " + phoneText("Add a provider"), if (keys.isEmpty()) phoneText("Whose models answer you. You paste its key once.") else keys.joinToString(", ") { it.title },
            if (added) finished else "", "settings-setup-1", whole = true) { open(HostPage.AddProvider) }
        PageRow("2. " + phoneText("Choose your default model"), chosen ?: phoneText("What a new session starts with."), if (chosen != null) finished else "", "settings-setup-2", whole = true) {
            default?.let(choose) }
        PageRow("3. " + phoneText("Make your shard"), phoneText("Your own mark on every device."), "", "settings-setup-3", whole = true, open = shard)
    }
    HostNote(phoneText("Keys and sign-ins you add here also work on your other environments."), Modifier.padding(horizontal = 16.dp))
    Spacer(Modifier.height(16.dp))
    SettingsGroup { PressRow(phoneText("Start a session"), "settings-setup-start", enabled = added && chosen != null, press = done) }
}

/** The environment's settings file, looked at and changed. */
@Composable
internal fun SettingsFileScreen(client: EngineClient, environment: String, onBack: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val edit = remember(client, environment) { SettingsFileEdit(client, environment) }
    var leaving by remember { mutableStateOf(false) }
    LaunchedEffect(edit) { if (!edit.loaded) edit.load() }
    val back = { if (edit.dirty) leaving = true else onBack() }
    BackHandler(onBack = back)
    Scaffold(containerColor = c.background, topBar = {
        CenterAlignedTopAppBar(title = { NameText(phoneText("Settings file"), MossType.title, c.text) },
            navigationIcon = { Box(Modifier.padding(start = 8.dp)) { RoundButton(MossIcon.ArrowLeft.vector, phoneText("Back"), onClick = back) } },
            actions = { TextButton({ scope.launch { edit.save() } }, enabled = edit.maySave, modifier = Modifier.testTag("settings-file-save")) {
                Text(phoneText("Save"), style = MossType.body, color = if (edit.maySave) c.text else c.secondary) } },
            colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = Color.Transparent))
    }) { pad ->
        Column(Modifier.fillMaxSize().padding(pad).imePadding()) {
            if (edit.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            when (val p = edit.problem) {
                SettingsFileEdit.Problem.Unread -> phoneText("The settings file didn't open.")
                SettingsFileEdit.Problem.Unsaved -> phoneText("The environment didn’t confirm the save. Your changes are still here.")
                SettingsFileEdit.Problem.TooLong -> phoneText("This text is too long to save here.")
                is SettingsFileEdit.Problem.Refused -> phoneText(p.words)
                is SettingsFileEdit.Problem.Invalid -> phoneText("MOSS can't read this as its settings, so nothing was saved.") + p.why?.let { " $it" }.orEmpty()
                null -> if (edit.loaded && edit.hidden > 0) phoneText("Keys stay on {0}. Leave the dots where they are, or type a new key over them.", environment) else null
            }?.let { Text(it, style = MossType.footnote, color = c.secondary, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp).testTag("settings-file-note")) }
            if (edit.loaded) Box(Modifier.weight(1f).fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp).clip(RoundedCornerShape(12.dp)).background(c.code)
                .verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState())) {
                BasicTextField(edit.value, { edit.value = it }, textStyle = MossType.footnote.copy(fontFamily = FontFamily.Monospace, color = c.text), cursorBrush = SolidColor(c.text),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Text),
                    modifier = Modifier.widthIn(min = 320.dp).padding(12.dp).testTag("settings-file-text").semantics { contentDescription = phoneText("File text") })
            } else if (edit.problem != null && !edit.busy) TextButton({ scope.launch { edit.load() } }, Modifier.padding(horizontal = 8.dp)) { Text(phoneText("Try again"), color = c.text) }
        }
    }
    if (edit.clash) AlertDialog(onDismissRequest = { edit.clash = false }, modifier = Modifier.testTag("settings-file-clash"), containerColor = c.card,
        title = { Text(phoneText("This file changed since you opened it")) }, text = { Text(phoneText("Your changes aren’t saved yet.")) },
        confirmButton = {
            Column(horizontalAlignment = Alignment.End) {
                TextButton({ scope.launch { edit.save(replace = true) } }, Modifier.testTag("clash-replace")) { Text(phoneText("Replace with mine"), color = c.destructive) }
                TextButton({ scope.launch { edit.load() } }, Modifier.testTag("clash-load")) { Text(phoneText("Drop mine and load the new one"), color = c.destructive) }
                TextButton({ edit.clash = false }) { Text(phoneText("Keep editing"), color = c.text) }
            }
        })
    if (leaving) AlertDialog(onDismissRequest = { leaving = false }, modifier = Modifier.testTag("settings-file-unsaved"), containerColor = c.card,
        title = { Text(phoneText("Save your changes to {0}?", phoneText("Settings file"))) },
        confirmButton = {
            Column(horizontalAlignment = Alignment.End) {
                TextButton({ leaving = false; scope.launch { if (edit.save() && !edit.dirty) onBack() } }, enabled = !edit.busy) { Text(phoneText("Save"), color = c.text) }
                TextButton({ leaving = false; onBack() }, Modifier.testTag("settings-file-drop")) { Text(phoneText("Don’t save"), color = c.destructive) }
                TextButton({ leaving = false }) { Text(phoneText("Keep editing"), color = c.text) }
            }
        })
}

/** What Claude Code, Codex and OpenCode have set up on the environment. Nothing is read before the press, and only what is ticked is taken. */
@Composable
internal fun OtherAgentsPage(model: SettingsModel) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    var found by remember { mutableStateOf<List<OtherAgentFound>?>(null) }
    var ticked by remember { mutableStateOf(emptySet<String>()) }
    var taken by remember { mutableStateOf(emptyMap<String, TakenOver>()) }
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    fun during(work: suspend () -> Unit) {
        if (busy) return
        busy = true; failed = false
        scope.launch { try { work() } catch (e: CancellationException) { throw e } catch (_: Exception) { failed = true } finally { busy = false } }
    }
    fun look() = during { found = model.client.host(AccountCalls.otherAgents); ticked = emptySet(); taken = emptyMap() }
    val agents = found
    if (agents == null) {
        SettingsGroup {
            PressRow(phoneText("Look for them"), "settings-others-look", enabled = !busy, press = ::look)
            if (failed) HostNote(phoneText("That didn't work. Try again."))
        }
        HostNote(phoneText("Instructions, connectors, read rules, skills, commands and agents you set up in Claude Code, Codex or OpenCode.") + (if (PhoneWords.language == "ja") "" else " ") +
            phoneText("MOSS looks once in these files of yours. You tick what it takes over; nothing changes there."), Modifier.padding(horizontal = 16.dp))
        return
    }
    if (agents.isEmpty()) SettingsGroup { QuietRow(phoneText("Nothing found here")) }
    agents.forEach { agent ->
        SettingsSectionHeader(agent.name)
        SettingsGroup {
            agent.items.forEach { item ->
                val t = taken[item.id]
                val said = when {
                    t == null -> if (item.here) phoneText("Here already") else null
                    !t.ok -> t.why?.let { phoneText(it) } ?: phoneText("Not taken over")
                    t.card != null -> phoneText(HostSettingsModel.CARD_NOTE)
                    else -> phoneText("Taken over")
                }
                val on = item.id in ticked
                val press = if (said != null) Modifier else Modifier.testTag("settings-others-${item.id}")
                    .toggleable(on, enabled = !busy, role = Role.Switch) { ticked = if (it) ticked + item.id else ticked - item.id }
                Row(Modifier.fillMaxWidth().then(press).semantics(mergeDescendants = true) {}.heightIn(min = 52.dp).padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Column(Modifier.weight(1f)) {
                        Text(item.name, style = MossType.body, color = c.text)
                        Text(listOfNotNull(phoneText(item.kindWords), item.about, phoneText("asks for its key").takeIf { item.asksForKey }).joinToString(" · "), style = MossType.line, color = c.secondary)
                        if (said != null) Text(said, style = MossType.line, color = c.secondary)
                    }
                    if (said == null) SettingsSwitch(on, !busy, Modifier, null)
                }
            }
        }
        agent.mode?.let { was ->
            val near = agent.near?.let { level -> model.entry("computer.level")?.choices?.firstOrNull { it.value == SettingValue.Text(level) }?.title }
            HostNote(if (near == null) phoneText("{0} runs at “{1}”.", agent.name, was)
                else phoneText("{0} runs at “{1}”. The nearest here is “{2}”; you set it under Approval level.", agent.name, was, phoneText(near)), Modifier.padding(horizontal = 16.dp))
        }
        if (agent.left.isNotEmpty()) {
            SettingsSectionHeader(phoneText("Not taken over"))
            SettingsGroup {
                agent.left.forEach { left ->
                    Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}.padding(horizontal = 16.dp, vertical = 10.dp)) {
                        Text(when (left.kind) { "deny" -> phoneText("Refuses: {0}", left.what); "ask" -> phoneText("Asks first: {0}", left.what); else -> left.what }, style = MossType.body, color = c.text)
                        Text(phoneText(left.why), style = MossType.line, color = c.secondary)
                    }
                }
            }
        }
    }
    Spacer(Modifier.height(22.dp))
    SettingsGroup {
        if (agents.any { it.items.isNotEmpty() }) PressRow(if (ticked.isEmpty()) phoneText("Take them over") else phoneText("Take over {0}", ticked.size), "settings-others-take", enabled = !busy && ticked.isNotEmpty()) {
            during {
                val done = model.client.host(AccountCalls.takeOver(ticked.toList()))
                taken = taken + done.associateBy { it.id }
                ticked = emptySet()
                // The first card comes up over Settings, as after any press that needs one.
                done.firstNotNullOfOrNull { it.card }?.let(model.host::raise)
            }
        }
        PressRow(phoneText("Look again"), "settings-others-look", enabled = !busy, press = ::look)
        if (failed) HostNote(phoneText("That didn't work. Try again."))
    }
}

/** Under Plugins: a picker for each place that several could fill. */
@Composable
internal fun OnePicksSection(model: SettingsModel) {
    val host = model.host
    val scope = rememberCoroutineScope()
    if (!host.offers("onePicks")) return
    LaunchedEffect(model) { host.loadOnePicks() }
    val picks = host.onePicks.orEmpty()
    if (picks.isEmpty()) return
    SettingsSectionHeader(phoneText("One at a time"))
    SettingsGroup {
        picks.forEach { pick ->
            MenuRow(phoneText(pick.title), pick.fillers.firstOrNull { it.id == pick.active }?.name.orEmpty(), pick.fillers.map { it.id to it.name }, pick.active, "settings-pick-${pick.id}") { id ->
                pick.fillers.firstOrNull { it.id == id }?.let { scope.launch { host.choose(it, pick) } }
            }
            HostNote(host.notes["pick:" + pick.id])
        }
    }
}
