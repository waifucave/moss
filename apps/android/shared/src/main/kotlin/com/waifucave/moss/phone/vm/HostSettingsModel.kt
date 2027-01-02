package com.waifucave.moss.phone.vm

import com.waifucave.moss.phone.ui.phoneText
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope

/**
 * Settings' own pages of the paired environment (plugins, tools, private files, saved secrets, providers with no key, devices): what the
 * engine holds now, one change at a time per row, and the line a change left. No typed key or secret is ever kept here.
 */
class HostSettingsModel(private val client: EngineClient, val app: PhoneApp,
    /** The other environment whose plugins these are, by name; null for the one this phone is with. */
    private val there: String? = null) {
    /** The first read has ended: until then the tabs aren't drawn, so the list never moves under a finger. */
    var checked by mutableStateOf(false); private set
    var readNotes by mutableStateOf(emptyMap<String, String>()); private set
    private var providerRead = 0
    private fun reason(e: Exception) = (e as? SettingsRefused)?.words?.takeIf { it.isNotBlank() }
        ?: phoneText("Couldn’t load this list. Check the linked environment.")
    /** The environment serves these pages to a phone. An older one keeps the settings list's own tabs. */
    var offered by mutableStateOf(false); private set
    /** The pages were asked for and never read since, by an environment that isn't too old for them: they are missing, and nothing else says so. */
    var unread by mutableStateOf(false); private set
    var plugins by mutableStateOf(emptyList<HostPlugin>()); private set
    var devices by mutableStateOf(emptyList<HostDevice>()); private set
    var rules by mutableStateOf(emptyList<ReadRule>()); private set
    var muted by mutableStateOf<List<String>?>(null); private set
    var tools by mutableStateOf<List<HostToolGroup>?>(null); private set
    /** The connectors that list no tools until they are connected. */
    var waitingTools by mutableStateOf<List<HostToolGroup>>(emptyList()); private set
    var secrets by mutableStateOf<List<SavedSecret>?>(null); private set
    /** The sign-ins of the connectors that have some, by plugin; read while its page is open. */
    var signIns by mutableStateOf<Map<String, List<ServiceSignIn>>>(emptyMap()); private set
    var providers by mutableStateOf<List<KeylessProvider>?>(null); private set
    var archivedBots by mutableStateOf(emptyList<ArchivedBot>()); private set
    private var bots by mutableStateOf(emptyMap<String, String>())
    /** What this environment's MOSS lets a phone do beyond the lists above (`session.phoneFeatures`). */
    private var features by mutableStateOf(emptySet<String>())
    fun offers(feature: String) = feature in features
    /** Who is signed in, by the environment's name; "" for the one this phone is with. */
    var accounts by mutableStateOf(emptyMap<String, HostAccount>()); private set
    /** The environments a sign-in waits for in their browsers. */
    var signingIn by mutableStateOf(emptySet<String>()); private set
    var onePicks by mutableStateOf<List<OnePick>?>(null); private set
    var busy by mutableStateOf(emptySet<String>()); private set
    var notes by mutableStateOf(emptyMap<String, String>()); private set
    /** The engine's card for the last change, until it is answered. */
    var raisedCard by mutableStateOf<String?>(null); private set

    /** Moves when the host changes: an answer of the one before is let go. */
    private var turn = 0

    fun reset() {
        turn++
        readNotes = emptyMap()
        checked = false; offered = false; unread = false
        features = emptySet(); accounts = emptyMap(); signingIn = emptySet(); onePicks = null
        plugins = emptyList(); devices = emptyList(); rules = emptyList(); bots = emptyMap(); archivedBots = emptyList()
        muted = null; tools = null; waitingTools = emptyList(); secrets = null; providers = null; signIns = emptyMap()
        busy = emptySet(); notes = emptyMap(); raisedCard = null
    }

    // Reading

    /** What the first page needs, and every page that was opened, read again. */
    suspend fun refresh() {
        val mine = turn
        if (there != null) {
            // Of another environment only its plugins are looked at from here.
            read(HostCalls.plugins(there), "pages") { plugins = it }
            if (mine == turn) checked = true
            return
        }
        try {
            val read = coroutineScope {
                val list = async { client.host(HostCalls.plugins) }
                val paired = async { client.host(HostCalls.devices) }
                val kept = async { client.host(HostCalls.reads) }
                Triple(list.await(), paired.await(), kept.await())
            }
            if (mine != turn) return
            plugins = read.first; devices = read.second; rules = read.third
            readNotes = readNotes - "pages"
            offered = true; unread = false
        } catch (e: CancellationException) { throw e
        } catch (e: HostSettingsNotOffered) {
            if (mine == turn) {
                offered = false; unread = false
                readNotes = readNotes + ("pages" to (e.message ?: reason(e)))
            }
        } catch (e: Exception) {
            if (mine == turn) { readNotes = readNotes + ("pages" to reason(e)); unread = !offered }
        }
        if (mine != turn) return
        checked = true
        if (!offered) return
        if (app == PhoneApp.moss) read(HostCalls.archivedBots) { archivedBots = it }
        read(AccountCalls.features) { features = it }
        if (offers("account")) (accounts.keys + "").forEach { loadAccount(it) }
        if (onePicks != null) loadOnePicks()
        if (muted != null) loadMuted()
        if (tools != null) loadTools()
        if (secrets != null) loadSecrets()
        if (providers != null) loadProviders()
    }

    /** Asked for in this order; an answer that comes after a later one's would put back what was changed in between. */
    private var asked = 0
    private val kept = mutableMapOf<String, Int>()
    private suspend fun <T> read(request: HostRequest<T>, row: String? = null, keep: (T) -> Unit) {
        val mine = turn
        val order = ++asked
        val answer = try { client.host(request) } catch (e: CancellationException) { throw e } catch (e: Exception) {
            if (mine == turn && row != null && order > (kept[row] ?: 0)) readNotes = readNotes + (row to reason(e))
            return
        }
        if (mine != turn) return
        if (row != null) {
            if (order <= (kept[row] ?: 0)) return
            kept[row] = order
            readNotes = readNotes - row
        }
        keep(answer)
    }
    suspend fun loadAccount(environment: String) = read(AccountCalls.account(environment.ifEmpty { null }), "account:$environment") {
        accounts = accounts + (environment to it)
        if (it.signedIn) signingIn = signingIn - environment
    }
    /** The page to sign in opens in that environment's browser, and its MOSS hears when it is done. */
    suspend fun signIn(service: HostAccount.Service, environment: String) {
        if (change("account:$environment", "Account") { client.host(AccountCalls.signIn(service, environment.ifEmpty { null })); HostOutcome.Applied }) signingIn = signingIn + environment
        else unsure("account:$environment", "Account", "MOSS couldn’t sign you in. Try signing in again.")
    }
    suspend fun signOut(environment: String) {
        if (!change("account:$environment", "Account") { client.host(AccountCalls.signOut(environment.ifEmpty { null })); HostOutcome.Applied })
            unsure("account:$environment", "Account", "MOSS couldn’t confirm sign-out. Check your account in Settings.")
        loadAccount(environment)
    }
    suspend fun loadOnePicks() = read(AccountCalls.onePicks) { onePicks = it }
    suspend fun choose(filler: OnePick.Filler, pick: OnePick) {
        if (filler.id == pick.active) return
        change("pick:" + pick.id, pick.title) { client.host(AccountCalls.setOnePick(pick.id, filler)); HostOutcome.Applied }
        loadOnePicks()
    }
    /** A card that a page of its own raised. */
    fun raise(card: String) { raisedCard = card }
    suspend fun loadMuted() = read(HostCalls.muted, "muted") { muted = it }
    suspend fun loadTools() {
        read(HostCalls.tools, "tools") { all -> tools = all.filter { !it.waits }; waitingTools = all.filter { it.waits } }
        // A kept rule names its bot by its id; MOSS shows the bot's name.
        if (app == PhoneApp.moss) try { bots = client.bots().associate { it.id to it.name } } catch (e: CancellationException) { throw e } catch (_: Exception) {}
    }
    suspend fun loadSignIns(plugin: String) = read(HostCalls.serviceSignIns(plugin, there), "signIn:$plugin") { signIns = signIns + (plugin to it) }
    suspend fun loadSecrets() { if (app == PhoneApp.moss) read(HostCalls.secrets, "secrets") { secrets = it } }

    /** Every provider that takes a key and has none: each plugin that is on says its own sign-ins, a few at a time. */
    suspend fun loadProviders() {
        val mine = turn
        val read = ++providerRead
        val results = plugins.filter { it.enabled }.chunked(8).flatMap { some ->
            coroutineScope {
                some.map { p ->
                    async {
                        val signIns = try { client.host(HostCalls.signIns(p.id)) } catch (e: CancellationException) { throw e }
                        catch (e: Exception) { return@async emptyList<KeylessProvider>() to reason(e) }
                        signIns.filter { !it.stored }.map { s -> KeylessProvider(p.id, s.index, if (signIns.size > 1 && s.secret != null) "${p.name} · ${s.secret}" else p.name, s.onComputer, s.saved) } to null
                    }
                }.awaitAll()
            }
        }
        if (mine != turn || read != providerRead) return
        val problem = results.firstNotNullOfOrNull { it.second }
        readNotes = if (problem == null) readNotes - "providers" else readNotes + ("providers" to problem)
        providers = results.flatMap { it.first }.sortedWith(compareBy({ it.name.lowercase() }, { it.id }))
    }

    fun botName(id: String) = if (id.isEmpty()) "Coding sessions" else bots[id] ?: id.substringAfterLast('/').replaceFirstChar { it.uppercase() }

    // Changing

    /** One change of a row: refused in the engine's words, or a plain line; a change that waits for its card says so. */
    private suspend fun change(row: String, what: String, work: suspend () -> HostOutcome): Boolean {
        if (row in busy) return false
        val mine = turn
        busy = busy + row
        notes = notes - row
        try {
            val outcome = kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) { work() }
            if (mine != turn) return false
            if (outcome is HostOutcome.Card) { notes = notes + (row to CARD_NOTE); raisedCard = outcome.id }
            return true
        } catch (e: CancellationException) { throw e
        } catch (e: Exception) {
            if (mine == turn) notes = notes + (row to when (e) {
                is SettingsRefused -> e.words
                is HostSettingsNotOffered -> e.message ?: notChanged(what)
                else -> notChanged(what)
            })
            return false
        } finally { if (mine == turn) busy = busy - row }
    }

    suspend fun archive(bot: Bot): Boolean {
        val row = "archive:${bot.id}"
        return change(row, bot.name) { client.host(HostCalls.archiveBot(bot.id)) } && row !in notes
    }
    suspend fun restore(bot: ArchivedBot) {
        val row = "restore:${bot.id}"
        if (change(row, bot.name) { client.host(HostCalls.restoreBot(bot.id)) } && row !in notes)
            archivedBots = archivedBots.filterNot { it.id == bot.id }
    }

    suspend fun setPlugin(plugin: HostPlugin, enabled: Boolean) {
        if (plugin.enabled == enabled) return
        val row = "plugin:${plugin.id}"
        if (change(row, plugin.name) { client.host(HostCalls.setPlugin(plugin.id, enabled, there)) } && row !in notes)
            plugins = plugins.map { if (it.id == plugin.id) it.copy(enabled = enabled, state = if (enabled) HostPlugin.State.running else HostPlugin.State.off) else it }
        read(HostCalls.plugins(there)) { plugins = it }
    }
    suspend fun setMuted(plugin: HostPlugin, mute: Boolean) {
        change("mute:${plugin.id}", "Notifications") {
            client.host(HostCalls.setMuted(plugin.id, mute)).also { muted = muted.orEmpty() - plugin.id + if (mute) listOf(plugin.id) else emptyList() }
        }
    }
    /** The engine asks on its own card; nothing goes before the person's answer there. */
    suspend fun remove(plugin: HostPlugin) {
        val row = "remove:${plugin.id}"
        if (change(row, plugin.name) { client.host(HostCalls.removePlugin(plugin.id)) } && row !in notes) refresh()
    }
    internal suspend fun setField(entry: SettingsEntry, plugin: String, key: String, value: SettingValue) =
        change(entry.id, entry.title) { client.host(HostCalls.setField(plugin, key, value)) }

    private fun toolRow(server: String, tool: String?) = "tool:$server/${tool ?: "*"}"
    fun toolNote(server: String, tool: String?) = notes[toolRow(server, tool)]
    private fun editTools(server: String, tool: String?, edit: (HostTool) -> HostTool) {
        tools = tools?.map { g -> if (g.server != server) g else g.copy(tools = g.tools.map { if (tool == null || it.name == tool) edit(it) else it }) }
    }
    suspend fun setTool(server: String, tool: String?, permission: ToolPermission) {
        change(toolRow(server, tool), "The tool") { client.host(HostCalls.setTool(server, tool, permission)).also { editTools(server, tool) { it.copy(permission = permission, isNew = false) } } }
        loadTools()
    }
    /** Every tool of one group at once (`part`: the group, for the line its row keeps). */
    suspend fun setTools(server: String, part: HostToolPart, permission: ToolPermission) {
        val names = part.tools.map { it.name }
        change(toolRow(server, "group:${part.id}"), "The tools") {
            client.host(HostCalls.setTools(server, names, permission)).also { editTools(server, null) { if (it.name in names) it.copy(permission = permission, isNew = false) else it } }
        }
        loadTools()
    }
    fun partNote(server: String, part: HostToolPart) = toolNote(server, "group:${part.id}")
    suspend fun setTool(server: String, tool: String?, availability: ToolAvailability) {
        change(toolRow(server, tool), "The tool") { client.host(HostCalls.setTool(server, tool, availability)).also { editTools(server, tool) { it.copy(availability = availability) } } }
        loadTools()
    }
    suspend fun takeBack(server: String, tool: String, bot: String) {
        change(toolRow(server, tool), "The rule") { client.host(HostCalls.takeBack(server, tool, bot)).also { editTools(server, tool) { t -> t.copy(rules = t.rules.filter { it.bot != bot }) } } }
        loadTools()
    }

    /** Whether the place was kept; the engine makes the rule of what was typed. */
    suspend fun addPrivate(place: String): Boolean {
        val typed = place.trim()
        if (typed.isEmpty()) return false
        // (A refusal says why in the engine's own words; a lost link or a second press is no fault of what was typed.)
        return change("reads.add", "Private files") { rules = client.host(HostCalls.denyRead(typed)); HostOutcome.Applied }
    }
    suspend fun removePrivate(rule: ReadRule) {
        change("reads:${rule.rule}", "Private files") { rules = client.host(HostCalls.allowRead(rule.rule)); HostOutcome.Applied }
    }

    /** Sends a typed secret once. Neither this model nor its line ever holds it. */
    suspend fun saveSecret(name: String, purpose: String, value: String): Boolean {
        val done = change("secret", "Saved secrets") { client.saveSecret(name, purpose, value); HostOutcome.Applied }
        if (done) loadSecrets() else unsure("secret", "Saved secrets", "The secret may not have been saved. Look before you try again.")
        return done
    }
    suspend fun removeSecret(name: String) = change("secret", "Saved secrets") { secrets = client.host(HostCalls.removeSecret(name)); HostOutcome.Applied }
    /** Sends a provider's key once. */
    suspend fun saveKey(provider: KeylessProvider, key: String): Boolean {
        var taken = false
        val done = change("key", provider.name) { taken = client.saveProviderKey(provider.plugin, provider.index, key); HostOutcome.Applied }
        if (!done) { unsure("key", provider.name, "The key may not have been saved. Look before you try again."); return false }
        if (!taken) { notes = notes + ("key" to "The key wasn't taken."); return false }
        providers = providers?.filter { it.id != provider.id }
        return true
    }
    /** Has the environment use the key it already has for another provider. The key itself never comes to this phone. */
    suspend fun useSavedKey(provider: KeylessProvider): Boolean {
        val saved = provider.saved ?: return false
        val done = change("key", provider.name) { client.useSavedKey(provider.plugin, saved); HostOutcome.Applied }
        if (!done) { unsure("key", provider.name, "The key may not have been saved. Look before you try again."); return false }
        providers = providers?.filter { it.id != provider.id }
        return true
    }
    /** (A time-out, or a link lost after sending: it may have been kept.) */
    private fun notChanged(what: String) = phoneText("{0} may not have been changed. Look before you try again.", phoneText(what))
    /** A save that went unanswered is named for what was typed. A reason the environment gave, and a line that stands already, stay. */
    private fun unsure(row: String, what: String, line: String) { if (notes[row] == notChanged(what)) notes = notes + (row to phoneText(line)) }
    fun clearNote(row: String) { notes = notes - row }
    fun cardSettled() { raisedCard = null; notes = notes.filterValues { it != CARD_NOTE } }

    suspend fun rename(device: HostDevice, name: String): Boolean {
        val typed = name.trim()
        if (typed.isEmpty() || typed == device.name) return false
        val done = change("device:${device.id}", "The name") { client.host(HostCalls.renameDevice(device.id, typed)) }
        read(HostCalls.devices) { devices = it }
        return done
    }
    /** `from`: the device whose page it was asked on. */
    suspend fun makeMain(device: HostDevice, from: HostDevice = device) {
        change("device:${from.id}", "The main environment") { client.host(HostCalls.makeMain(device.id)) }
        read(HostCalls.devices) { devices = it }
    }
    /** The engine asks on its own card, as it does at the environment. */
    suspend fun remove(device: HostDevice) {
        change("device:${device.id}", device.name) { client.host(HostCalls.removeDevice(device.id)) }
        read(HostCalls.devices) { devices = it }
    }
    /** This phone leaves all of the person's environments; it answers the card itself. */
    suspend fun leave(device: HostDevice) { change("device:${device.id}", device.name) { client.host(HostCalls.leaveDevices()) } }

    companion object { const val CARD_NOTE = "Look for the card to confirm." }
}
