package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import androidx.compose.ui.platform.LocalContext
import com.waifucave.moss.phone.vm.*
import kotlinx.coroutines.delay

@Composable
internal fun PluginCatalogue(code: CodeTools, close: () -> Unit, installed: (String) -> Unit) {
    var page by remember { mutableIntStateOf(0) }
    var query by remember { mutableStateOf("") }
    var revision by remember { mutableIntStateOf(0) }
    val op = rememberSheetOperation()
    fun change(f: suspend () -> PluginResult) = op.run {
        op.notice = phoneText(f().words)
        query = ""
        revision++
    }
    BottomSheet(phoneText("Catalogue"), "code-catalogue", close) {
        op.Status()
        AdvancedChoice(phoneText("Browse"), listOf(phoneText("Connectors"), phoneText("Plugins"), phoneText("Updates"), phoneText("Indexes"), phoneText("Add by address or package")), page) {
            page = it; query = ""; op.notice = null
        }
        key(page) {
            when (page) {
                0, 1 -> {
                    CodeField(phoneText("Find"), query, "catalogue-query") { query = it }
                    CodeRead(query to revision, {
                        if (page == 0) code.connectors().filter { it.title.contains(query, true) || it.about.contains(query, true) }
                        else { delay(300); code.catalog(query.take(256)) }
                    }) { choices ->
                        if (choices.isEmpty()) CodeNote(phoneText("No results."))
                        choices.sortedBy { it.installed == null }.forEach { item ->
                            SheetRow(item.title, item.about, item.installed != null, "catalogue-item", enabled = !op.busy) {
                                if (item.installed != null) installed(item.installed)
                                else item.source?.let { source -> change { code.install(source) } }
                            }
                        }
                    }
                }
                2 -> CodeRead(revision, { code.upgrades() }) { updates ->
                    if (updates.isEmpty()) CodeNote(phoneText("No updates offered."))
                    updates.forEach { item ->
                        if (item.failed) CodeNote(Sealed.visible(item.id) + " · " + item.note.ifBlank { phoneText("Update unavailable") })
                        else SheetRow(phoneText("Update {0} to {1}", item.id, item.version), item.note, false, "plugin-update", enabled = !op.busy) {
                            change { code.updatePlugin(item.id) }
                        }
                    }
                }
                3 -> {
                    if ("indexApproval" in code.controls.collectAsState().value.features) {
                        CodeField(phoneText("HTTPS index address"), query, "index-address") { query = it }
                        val address = query.trim()
                        if (address.isNotEmpty() && !validIndexAddress(address)) CodeNote(phoneText("Use an HTTPS address without credentials."))
                        TextButton(enabled = !op.busy && validIndexAddress(address), onClick = { change { code.addIndex(address) } }) { Text(phoneText("Add index")) }
                    }
                    CodeRead(revision, { code.indexes() }) { indexes ->
                        indexes.forEach { index ->
                            CodeNote(index.name)
                            index.error?.let { CodeNote(it) }
                            TextButton(enabled = !op.busy, onClick = { change { code.removeIndex(index.url) } }) { Text(phoneText("Remove index")) }
                        }
                    }
                }
                else -> {
                    var kind by remember { mutableIntStateOf(0) }
                    AdvancedChoice(phoneText("Type"), listOf(phoneText("Connector"), phoneText("npm package")), kind) { kind = it; query = "" }
                    CodeField(if (kind == 0) phoneText("Connector address") else phoneText("Package name"), query, "add-plugin") { query = it }
                    TextButton(enabled = !op.busy && query.isNotBlank(), onClick = {
                        val source = if (kind == 0) PluginSourceChoice.Connector(query.trim()) else PluginSourceChoice.Package(query.trim())
                        change { code.install(source) }
                    }) { Text(phoneText("Install")) }
                }
            }
        }
    }
}

@Composable
internal fun PluginAccess(model: SettingsModel, plugin: HostPlugin, close: () -> Unit) {
    val code = model.client.code
    val id = plugin.id
    val op = rememberSheetOperation()
    var revision by remember { mutableIntStateOf(0) }
    fun apply(f: suspend () -> PluginResult) = op.run { op.notice = phoneText(f().words); revision++ }
    BottomSheet(plugin.name, "plugin-access", close) {
        op.Status()
        CodeRead(revision, { code.plugin(id) }) { detail ->
            CodeNote("${detail.version} · ${detail.description}")
            if (plugin.source in listOf("index", "npm") && '/' !in id) SheetRow(phoneText("Keep this version"), null, detail.pinned, "pin-version", enabled = !op.busy) {
                apply { code.pinPlugin(id, !detail.pinned) }
            }
            if (detail.scope != "own-bot") {
                val scopes = listOf("default", "bots", "agents", "both")
                AdvancedChoice(phoneText("Available to"), listOf("Default", "Bots", "Agents", "Bots and agents").map { phoneText(it) }, scopes.indexOf(detail.scope)) { i -> apply { code.pluginScope(id, scopes[i].takeUnless { i == 0 }) } }
            }
            detail.place?.let { place ->
                val places = listOf("attached", "home")
                AdvancedChoice(phoneText("Runs on"), listOf("The device in use", "The bot’s or session’s own device").map { phoneText(it) }, places.indexOf(place)) { i -> apply { code.pluginPlace(id, places[i]) } }
            }
            if (detail.tools.isNotEmpty()) SheetSection(phoneText("Access")) { detail.tools.forEach { CodeNote(it) } }
            var files by remember { mutableStateOf(emptyList<PickedFile>()) }
            // Not read: what stands here may not be all. (An older environment has none to tell.)
            var unread by remember { mutableStateOf(false) }
            LaunchedEffect(id, revision) {
                unread = try { files = model.client.host(AccountCalls.pickedFiles(id)); false }
                catch (e: CancellationException) { throw e }
                catch (_: HostSettingsNotOffered) { false }
                catch (_: Exception) { true }
            }
            if (unread) SheetRow(phoneText("Couldn’t load from this environment"), phoneText("Try again"), false, "plugin-read-again") { revision++ }
            if (files.isNotEmpty()) SheetSection(phoneText("Files it may open")) {
                files.forEach { file ->
                    CodeNote(file.path + "\n" + if (file.writes) phoneText("To read and change") else phoneText("To read"))
                    TextButton({ op.run { model.client.host(AccountCalls.takeBack(file, id)); revision++ } }, Modifier.testTag("picked-back"), enabled = !op.busy) { Text(phoneText("Take back"), color = MossTheme.colors.destructive) }
                }
            }
            CodeRead(id, { model.client.codeDirectory().environments }) { hosts ->
                detail.computers.forEach { (target, enabled) ->
                    SheetSection(target) {
                        hosts.forEach { host ->
                            val on = host.name in enabled
                            SheetRow(host.name, null, on, "plugin-environment", enabled = !op.busy) {
                                apply { code.pluginComputers(id, target, if (on) enabled - host.name else enabled + host.name) }
                            }
                        }
                    }
                }
                if (hosts.isNotEmpty()) {
                    var index by remember { mutableIntStateOf(0) }
                    AdvancedChoice(phoneText("Environment"), hosts.map { it.name }, index) { index = it }
                    val host = hosts.getOrNull(index)
                    if (host != null) {
                        TextButton({ apply { code.optOut(id, host.name, true) } }, enabled = !op.busy) { Text(phoneText("Opt out on {0}", host.name)) }
                        TextButton({ apply { code.optOut(id, host.name, false) } }, enabled = !op.busy) { Text(phoneText("Opt back in on {0}", host.name)) }
                    }
                }
            }
        }
    }
}
