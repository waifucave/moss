package com.waifucave.moss.phone.vm

import com.waifucave.moss.phone.ui.phoneText

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.ShardDesign
import com.waifucave.moss.phone.ui.readShard
import com.waifucave.moss.phone.ui.wire
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext

/**
 * Starting a coding session from the phone: the agent (the last used preselected), its model and effort (defaults
 * preselected) and the folder (folders of existing sessions first, or any path typed or pasted).
 */
class NewSessionModel(private val client: EngineClient, private val computer: String, val creatingProject: Boolean = false, private val places: BarStore? = null) {
    companion object { const val MOSS_CODE = "moss-code" }
    var projectName by mutableStateOf("")
    val hostName get() = computer
    val leadHint get() = if (backend == "moss-code")
        "MOSS limits built-in tools to coordination and checks. Plugins stay available."
        else "This agent keeps its own tools and delegates by instruction."
    var backends by mutableStateOf<List<AgentBackend>>(emptyList())
        private set
    var options by mutableStateOf<BackendOptions?>(null)
        private set
    var folders by mutableStateOf<List<String>>(emptyList())
        private set
    var loading by mutableStateOf(true)
        private set
    var loadFailed by mutableStateOf(false)
        private set
    var errorText by mutableStateOf<String?>(null)
        private set
    var starting by mutableStateOf(false)
        private set
    var backend by mutableStateOf("")
        private set
    var model by mutableStateOf<String?>(null)
        private set
    var effort by mutableStateOf<String?>(null)
    /** The folder the person typed or pasted; when empty, `pickedFolder` is used. */
    var typedFolder by mutableStateOf("")
    var pickedFolder by mutableStateOf<String?>(null)
    val code get() = client.code
    var privateChat by mutableStateOf(false)
        private set
    suspend fun privateStart() {
        if (environment != null || !canChat || starting || "private" !in code.controls.value.features) return
        begin(true)
        privateChat = true
    }
    var cloning by mutableStateOf<String?>(null)
    var worktree by mutableStateOf<Worktree?>(null)
        private set
    fun chooseFolder(root: String?, tree: Worktree? = null) {
        typedFolder = ""
        pickedFolder = root
        worktree = tree.takeUnless { root.isNullOrBlank() }
    }
    fun typeFolder(path: String) { worktree = null; typedFolder = path }

    var prompt by mutableStateOf("")
    private var recent = RecentStart()
    /** A chat is begun, with MOSS's own agent, not a session in a folder. */
    var chat by mutableStateOf(places?.chatLast == true)
        private set
    /** The agent chosen before the chat, for a session again. */
    private var agentBefore: String? = null
    /** Another environment than the linked one: it starts what is begun, with its own agents, models and folders. */
    var environment by mutableStateOf<String?>(null)
        private set
    private val place: String get() = environment ?: computer.ifEmpty { "your environment" }
    /** The person chose the environment. */
    suspend fun move(name: String?) {
        val next = name.takeIf { it != computer }
        if (next == environment || starting) return
        if (privateChat) return
        environment = next
        cloning = null
        worktree = null
        errorText = null; typedFolder = ""; pickedFolder = null
        // The one before's folders are not this one's, also while it is being read.
        folders = emptyList()
        load()
    }
    /** The level it gets once it is there; none: the environment's. */
    var permission by mutableStateOf<PermissionLevel?>(null)

    /** Gives the new one its level, before its first words go. False: it is there without it, and `errorText` says so. */
    suspend fun applyLevel(id: String): Boolean {
        val level = permission ?: return true
        var why: String? = null
        val applied = try { !client.setSessionLevel(id, level.id, level.needsConfirmation).appliesWhenTurnEnds }
            catch (e: CancellationException) { throw e }
            catch (e: EnvironmentRefused) { why = e.words; false }
            catch (e: com.waifucave.moss.phone.client.LevelNotOffered) { why = phoneText(PermissionLevel.UPDATE_LINE); false }
            catch (_: Exception) { false }
        if (applied) permission = null
        else errorText = why?.let { it + " " + phoneText("The session was created, but its permission mode couldn’t be set. Your message wasn’t sent.") }
            ?: "The ${if (chat) "chat" else "session"} was created but the level couldn’t be applied. Your message hasn’t been sent."
        return applied
    }
    /** A start was confirmed but the session is missing. A failed list read never releases the pending start. */
    fun missing(listRead: Boolean, asked: Boolean): Boolean {
        val gone = listRead && asked
        errorText = when {
            !listRead -> phoneText("Can't reach your environment.")
            gone -> phoneText("That session isn't there any more.")
            else -> phoneText("The session list hasn’t refreshed yet.")
        }
        if (gone) noted()
        return gone
    }

    /** The person goes on without the level, or without sending. */
    fun letGo() { permission = null; errorText = null }
    /** A new session in this one's folder, or a new chat. */
    suspend fun beside(row: SessionRow) {
        begin(row.chat)
        environment = row.computer.takeIf { it != computer }
        if (!row.chat) chooseFolder(row.root)
        load()
    }
    /** An environment without MOSS's own agent has no chats. */
    val canChat: Boolean get() = !creatingProject && backends.any { it.id == MOSS_CODE }

    /** The person chose a chat, or a session in its place. */
    suspend fun begin(chat: Boolean) {
        if (starting) return
        privateChat = false
        places?.chatLast = chat
        if (chat) worktree = null
        if (chat == this.chat || starting) return
        // Before the agents are there, `load` settles the agent.
        if (backends.isEmpty()) { this.chat = chat; return }
        if (chat && !canChat) return
        this.chat = chat
        errorText = null
        fun listed(id: String?) = id?.takeIf { b -> backends.any { it.id == b } }
        if (chat) { agentBefore = backend; chooseBackend(MOSS_CODE) }
        else chooseBackend(listed(agentBefore) ?: listed(recent.last?.backend) ?: backends.first().id)
    }
    /** The person opened this one: a new one begins as what they were in last. Words already written stay for what they were for. */
    suspend fun opened(row: SessionRow) {
        if (prompt.isEmpty()) begin(row.chat) else places?.chatLast = row.chat
    }

    val folder: String get() = typedFolder.trim().ifEmpty { pickedFolder ?: "" }
    val canStart: Boolean get() {
        if (backend.isEmpty() || (if (chat) backend != MOSS_CODE else folder.isEmpty()) || starting || loading || loadFailed) return false
        if (privateChat) return chat && environment == null && "private" in code.controls.value.features
        if (worktree != null && (creatingProject || "worktree" !in code.controls.value.features)) return false
        if (!creatingProject) return true
        val name = projectName.trim()
        return name.length in 1..120 && name.none { it.isISOControl() } &&
            backends.any { it.id == backend && it.canOrchestrate } && options?.backend == backend
    }
    val efforts: List<String> get() = options?.models?.firstOrNull { it.id == model }?.efforts ?: emptyList()
    val modelChoices: List<ModelOption> get() = options?.models ?: emptyList()
    /** Each base model once, with its faster modes (`variantOf`) as choices inside it. */
    val modelGroups: List<ModelGroup> get() = ModelGroup.groups(modelChoices.map { it.choice })

    suspend fun load() {
        loading = true
        val there = environment
        try {
            val all = client.backends(there).filter { !creatingProject || it.canOrchestrate }
            val last = client.recentStart()
            // Another environment was chosen meanwhile: its own reading goes on.
            if (there != environment) return
            recent = last
            backends = all
            val own = if (creatingProject) computer else there
            folders = recent.roots.filter { own == null || it.startsWith("home/$own/") }
            pickedFolder = pickedFolder ?: folders.firstOrNull()
            // Retry keeps the current agent while it is still offered.
            if (chat && all.none { it.id == MOSS_CODE }) chat = false
            val start = if (chat) MOSS_CODE else backend.takeIf { b -> all.any { it.id == b } } ?: recent.last?.backend?.takeIf { b -> all.any { it.id == b } } ?: all.firstOrNull()?.id ?: ""
            loadFailed = false
            val keep = backend == start
            backend = start
            if (start.isNotEmpty()) loadOptions(keep)
        } catch (e: CancellationException) { throw e } catch (e: Exception) { if (there == environment) loadFailed = true }
        if (there == environment) loading = false
    }

    /** The person picked another agent: its options load and its last model and effort are preselected. */
    suspend fun chooseBackend(id: String) {
        if (id == backend || id.isEmpty()) return
        backend = id
        loadOptions()
    }

    /** The person picked a model: its effort stays if the model has it, else the model's default. */
    fun chooseModel(id: String?) {
        model = id
        applyEffortDefault()
    }

    private suspend fun loadOptions(keep: Boolean = false) {
        val requested = backend
        val there = environment
        if (!keep) { options = null; model = null; effort = null }
        try {
            val o = client.startOptions(backend, there)
            if (requested != backend || there != environment) return
            val picked = o.models.firstOrNull { it.id == model }
            options = o
            val mine = recent.byBackend.firstOrNull { it.backend == backend }
            model = picked?.id ?: mine?.model?.takeIf { m -> o.models.any { it.id == m } } ?: o.defaultModel ?: o.models.firstOrNull()?.id
            val candidate = if (picked != null) effort else mine?.effort ?: o.defaultEffort
            effort = candidate?.takeIf { it in efforts } ?: o.models.firstOrNull { it.id == model }?.defaultEffort
        } catch (e: CancellationException) { throw e } catch (e: Exception) { if (requested == backend && there == environment) loadFailed = true }
    }

    private fun applyEffortDefault() {
        val m = options?.models?.firstOrNull { it.id == model } ?: return
        val e = effort
        if (e != null && e in m.efforts) return
        effort = m.defaultEffort ?: m.efforts.firstOrNull()
    }

    /** It was started on an environment that can't be reached now: what the person is told, and its id. It opens once it is in the list. */
    var note by mutableStateOf<String?>(null)
        private set
    var made: String? = null
        private set
    /** The person has read it: what they wrote stays. */
    fun noted() { note = null; made = null }

    /** Starts it; returns the new session's id, or null with `errorText` or `note` set. */
    suspend fun start(): String? {
        if (!canStart) return null
        starting = true
        try {
            val root = pathOn(if (creatingProject) computer else environment)
            val id = if (privateChat) code.startPrivate(computer, model, effort) else client.startSession(StartRequest(backend, if (creatingProject) computer else environment ?: computer, if (chat) "" else root, model, effort,
                projectName = if (creatingProject) projectName.trim() else null, chat = chat, worktree = worktree.takeUnless { chat }))
            errorText = null
            return id
        } catch (e: StartUnconfirmed) {
            errorText = when {
                creatingProject -> phoneText("Your environment didn't answer, so the project may have started. Check Projects before trying again.")
                chat -> phoneText("Your environment didn't answer, so the chat may have started. Check your chats before trying again.")
                else -> phoneText("Your environment didn't answer, so the session may have started. Check your sessions before trying again.")
            }
        } catch (e: StartException) {
            errorText = when (e.error) {
                StartError.folderRefused -> if (chat) phoneText("That didn't work.") else "That folder can't be used. Choose a folder outside the MOSS directory on your environment."
                StartError.notInstalled -> "That agent isn't installed on $place."
            }
        } catch (e: EnvironmentRefused) { errorText = e.words
        } catch (e: StartedElsewhere) { errorText = null; note = e.words; made = e.session
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            errorText = if (privateChat) "The environment didn’t confirm the private chat."
                else if (worktree != null) "The environment didn’t confirm the worktree. Check your sessions before starting again."
                else if (creatingProject) "The environment didn’t confirm the start. Check Projects before trying again."
                else if (environment != null) "Can't reach $place. Nothing was started." else "Can't reach your environment. Nothing was started."
        } finally { starting = false }
        return null
    }

    /** The folder as the environment names it: one typed without its place is in that environment's home. */
    private fun pathOn(place: String?): String =
        if (place == null || folder.startsWith("home/") || folder.startsWith("/")) folder else "home/$place/" + folder.removePrefix("~/")
}

/** The first-run pairing: scan the code on the computer or open its link, show the four words, and wait for the confirm there. The phone asks nothing. */
class PairingModel(private val client: EngineClient, val app: PhoneApp, step: Step = Step.Scanning) {
    sealed class Step {
        data object Scanning : Step()
        data object Checking : Step()
        data class Confirming(val proposal: PairingProposal) : Step()
        data class Paired(val computer: PairedComputer) : Step()
        data class Failed(val error: PairingError) : Step()
    }
    var step by mutableStateOf(step)
        private set

    /** The person stopped it while the environment is asked; its answer to that is on the way. */
    var cancelling by mutableStateOf(false)
        private set

    /** What the person has typed of a code and not sent, in memory only: a link opened meanwhile doesn't throw it away. */
    var typedCode by mutableStateOf("")

    var restoring by mutableStateOf(false)
        private set

    suspend fun restore(): PairedComputer? {
        if (restoring) return null
        if (step != Step.Scanning && step !is Step.Paired) return client.pairedComputer()
        restoring = true
        try {
            try { client.joinSharedEnvironments() }
            catch (e: CancellationException) { throw e }
            catch (_: Exception) { /* The private pairing can still be used. */ }
            return client.pairedComputer()
        } finally {
            restoring = false
        }
    }

    /**
     * A code the person scanned inside the app or pasted: the raw code an older computer shows, or the link its QR is now
     * ([PairingLink]). Both reach the engine as the same code and go through the same steps from there.
     */
    suspend fun scanned(text: String) {
        if (step != Step.Scanning || restoring) return
        typedCode = ""
        when (val input = PairingLink.resolve(text, app)) {
            PairingInput.Unreadable -> step = Step.Failed(PairingError.unreadableCode)
            is PairingInput.OtherApp -> step = Step.Failed(if (input.app == PhoneApp.moss) PairingError.openInMoss else PairingError.openInMossCode)
            is PairingInput.Code -> dial(input.text)
        }
    }

    /**
     * A link the system opened (the phone's own Camera): read by the same reader as a scan, and a good one for this app goes on like a
     * scan, with nothing asked here. The one confirm is the environment's. A failed earlier try gives way to it; words being checked or
     * shown are not interrupted. False: this phone has an environment already, and the link was left alone.
     */
    suspend fun opened(link: String): Boolean {
        val had = try { client.pairedComputer() } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
        if (had != null) return false
        when (step) {
            Step.Checking, is Step.Confirming, is Step.Paired -> return true
            is Step.Failed -> retry()
            Step.Scanning -> {}
        }
        when (val input = PairingLink.resolveOpened(link, app)) {
            PairingInput.Unreadable -> step = Step.Failed(PairingError.unreadableCode)
            is PairingInput.OtherApp -> step = Step.Failed(if (input.app == PhoneApp.moss) PairingError.openInMoss else PairingError.openInMossCode)
            is PairingInput.Code -> dial(input.text)
        }
        return true
    }

    private suspend fun dial(code: String) {
        step = Step.Checking
        step = try { Step.Confirming(client.beginPairing(code)) }
        catch (e: AlreadyPairedException) { Step.Paired(e.host) }
        catch (e: PairingException) { Step.Failed(e.error) }
        catch (e: CancellationException) { throw e } catch (e: Exception) { Step.Failed(PairingError.unreachable) }
    }

    /** The joining phone sends its part once. The computer decides whether to add this phone. */
    private var submitted = false
    suspend fun confirm() {
        val s = step as? Step.Confirming ?: return
        if (submitted || cancelling) return
        submitted = true
        step = try { Step.Paired(client.confirmPairing(s.proposal)).also { typedCode = "" } }
        catch (e: CancellationException) { throw e }
        catch (e: Exception) { if (cancelling) Step.Scanning else Step.Failed((e as? PairingException)?.error ?: PairingError.unreachable) }
        submitted = false
        cancelling = false
    }

    /**
     * Stops it. While the environment is asked it is told, and [confirm] ends: with the scanner, or paired after all when the person's
     * yes there came first.
     */
    suspend fun cancel() {
        if (step == Step.Checking || cancelling) return
        val s = step as? Step.Confirming
        if (s == null) { step = Step.Scanning; return }
        cancelling = true
        val asked = submitted
        client.cancelPairing(s.proposal)
        if (!asked) { cancelling = false; step = Step.Scanning }
    }
    fun retry() { submitted = false; step = Step.Scanning }
}

val PairingError.message: String
    get() = when (this) {
        PairingError.unreadableCode -> "A phone needs the full pairing text. Scan the QR code or choose Copy pairing text beside it and paste it here."
        PairingError.expired -> "That code has expired. Show a new one on your environment."
        PairingError.wordsDoNotMatch -> "The words didn't match, so nothing was paired."
        PairingError.computerDeclined -> "The environment declined pairing. This phone wasn’t added."
        PairingError.cancelledThere -> "Pairing was cancelled on the environment. Show a new code to try again."
        PairingError.connectionLost -> "Connection lost during pairing. Check your environment and show a new code to try again."
        PairingError.unreachable -> "Can't reach your environment. Check that it’s awake, online and running MOSS."
        PairingError.openInMoss -> "That code is for MOSS. Open MOSS on this phone to pair it."
        PairingError.openInMossCode -> "That code is for MOSS Code. Open MOSS Code on this phone to pair it."
    }

/** One ordered section of the selected environment's settings list. */
data class SettingsSectionGroup(
    val id: String,
    val title: String,
    val entries: List<SettingsEntry>,
)

/** A choice marked `confirm` waiting for the person's one plain confirmation dialog before `settings.set` is sent. */
data class PendingSettingConfirmation(
    val computer: String,
    val entry: SettingsEntry,
    val choice: SettingChoice,
)

/** Result of confirming a host removal in Settings. */
/** A listed environment as the one in use, where it can't be asked for itself. */
internal fun PairedHost.asComputer() = PairedComputer(name, deviceName, lastSeen, id = id)

data class HostRemovalResult(
    val removedID: String,
    val nextActive: PairedComputer?,
    val switched: Boolean,
)

/**
 * The Settings screen: paired hosts, every environment's settings from the engine's one settings list,
 * plus this phone's pairing, Screen, Unpair, and About rows.
 */
class SettingsModel(
    internal val client: EngineClient,
    val version: String,
    val app: PhoneApp = PhoneApp.moss,
    private val editingBot: Bot? = null,
    private val savedLook: (SettingsEntry) -> Unit = {},
    /** When this app was built and from which commit; null for a build that wasn't stamped. */
    val built: String? = null,
    /** Another environment this model is about, by name, for a connector's page of its own; null for Settings. */
    val there: String? = null,
) {
    val olderMossLine = "Update MOSS on this environment to view and change its settings here."

    var hosts by mutableStateOf<List<PairedHost>>(emptyList())
        private set
    var computer by mutableStateOf<PairedComputer?>(null)
        private set
    var connection by mutableStateOf<ConnectionState>(ConnectionState.Connected)
        private set
    var environments by mutableStateOf<List<SettingsComputerList>>(emptyList())
        private set
    var selectedEnvironment by mutableStateOf("")
    var olderMoss by mutableStateOf(false)
        private set
    var loadedSettings by mutableStateOf(false)
        private set
    var pendingConfirmation by mutableStateOf<PendingSettingConfirmation?>(null)
        private set
    var rowErrors by mutableStateOf<Map<String, String>>(emptyMap())
        private set
    /** Editable drafts for `number` and `text` fields only; secrets are never stored in this model. */
    var drafts by mutableStateOf<Map<String, String>>(emptyMap())
        private set
    var remoteChoices by mutableStateOf<Map<String, List<SettingChoice>>>(emptyMap())
        private set
    /** The lists that aren't all there is. */
    private var openLists by mutableStateOf<Set<String>>(emptySet())
    var loadingChoices by mutableStateOf<Set<String>>(emptySet())
        private set
    var choicesErrors by mutableStateOf<Map<String, String>>(emptyMap())
        private set
    var confirmingUnpair by mutableStateOf(false)
    var confirmingRemoveHost by mutableStateOf<PairedHost?>(null)
    var switchingHost by mutableStateOf(false)
        private set
    var hostError by mutableStateOf<String?>(null)
        private set
    /** [hostError] is Unpair's: it stands at the foot of a long page, so the words are said over the page, not up by the list. */
    var unpairFailed by mutableStateOf(false)
        private set
    fun unpairFailureRead() { unpairFailed = false; hostError = null }

    /** What the bot should do, for the Instructions tab of its settings. */
    val instructions = editingBot?.let { BotInstructionsModel(it.id, client, it.computer) }
    private val listener = Listener()
    /** The pages of settings on the screen that are drawn from this. The Code app follows some settings while none is. */
    internal var openPages = 0
    /** The paired environment's own pages beside the list; [hostRevision] moves when they are to be read again. */
    val host = HostSettingsModel(client, app, there)
    /** The icons of the apps in OpenSky's list. */
    val icons = AppIcons(client)
    var hostRevision by mutableStateOf(0)
        private set
    /** The pages are the paired environment's: never of another one the list also shows. */
    val hostHere: Boolean get() = editingBot == null && host.offered && selectedList?.let { it.isSelf && it.online && !it.older } == true
    /** Whether the tabs may be drawn: the paired environment's pages have been asked for once. */
    val tabsReady: Boolean get() = host.checked || (there == null && selectedList?.isSelf != true)
    /** The paired environment's own pages are missing because they couldn't be read: the first page says so, with "Try again". */
    val pagesMissing: Boolean get() = editingBot == null && there == null && host.unread && selectedList?.let { it.isSelf && it.online && !it.older } == true
    /** The environment these settings are of, by the name the person knows it by. */
    val named: String? get() = there ?: computer?.name
    /** "On Studio", where the person has more than one: said by the fields, so it is clear where a key goes. */
    val place: String? get() = if (environments.size > 1) selectedList?.let { "On ${it.computer}" } else null

    /** A plugin's field that decides what the plugin runs or reaches: the list says it can't be changed there, and the plugin's own call
     *  asks on the engine's card. A key never goes this way. */
    internal fun askingField(entry: SettingsEntry): Pair<String, String>? {
        val kind = entry.knownKind
        if (!hostHere || entry.change != SettingChange.no || !entry.id.startsWith("plugin:") || kind == null || kind == SettingKind.state || kind == SettingKind.secret) return null
        val rest = entry.id.removePrefix("plugin:")
        return if ('.' in rest) rest.substringBefore('.') to rest.substringAfter('.') else null
    }

    /** The card a press here raised was answered: what it changed is read again. */
    suspend fun cardSettled() {
        host.cardSettled()
        rowErrors = rowErrors.filterValues { it != HostSettingsModel.CARD_NOTE }
        reloadSettings()
    }

    /** The first page's tabs. On the paired environment they are the desktop's, in its order, its own pages among them; on another one,
     *  or with an older MOSS, the settings list's. */
    val tabs: List<SettingsSectionGroup>
        get() {
            val listed = appSections
            // (Another environment's list, with who is signed in there and its settings file.)
            if (!hostHere) return if (offersAccount && listed.none { it.id == "account" }) listOf(SettingsSectionGroup("account", sectionTitle("account"), emptyList())) + listed else listed
            val fields = listed.filter { it.id.startsWith("plugin:") && it.id !in ownPages }.flatMap { it.entries }
            val own = hostOrder.mapNotNull { id ->
                if (id == "plugins") SettingsSectionGroup(id, sectionTitle(id), fields)
                else listed.firstOrNull { it.id == id } ?: if (id in setOf("keys", "devices", "tools", "opensky", "privacy") || id == "account" && offersAccount) SettingsSectionGroup(id, sectionTitle(id), emptyList()) else null
            }
            return own + listed.filter { it.id !in hostOrder && (!it.id.startsWith("plugin:") || it.id in ownPages) }
        }

    /** Whether who is signed in on this environment, or its settings file, is looked at from here. */
    val offersAccount: Boolean get() = editingBot == null && there == null && (host.offers("account") || host.offers("settingsFile")) && selectedList?.let { it.online && !it.older } == true

    /** The fields on one plugin's page. */
    fun fieldsOf(plugin: String) = if (there != null) appSections.firstOrNull { it.id == "plugin:$plugin" }?.entries.orEmpty() else tabs.firstOrNull { it.id == "plugins" }?.entries.orEmpty().filter { it.section == "plugin:$plugin" }

    /** The quiet line of a tab the environment's own pages fill, or null for the list's own line. */
    fun hostLine(id: String): String? = if (!hostHere) null else when (id) {
        "account" -> host.accounts[""]?.let { if (it.signedIn) it.who ?: "Signed in" else "Not signed in" }
        "plugins" -> host.plugins.filter { !it.provider && !it.notYet }.joinToString(", ") { it.name }
        "privacy" -> if (host.rules.isEmpty()) "No private files yet" else host.rules.joinToString(", ") { it.place }
        "devices" -> host.devices.joinToString(", ") { it.name }
        "tools" -> "What each tool may do"
        "opensky" -> if (tabs.first { it.id == "opensky" }.entries.isEmpty()) "No apps yet" else null
        "keys" -> if (tabs.first { it.id == "keys" }.entries.isEmpty()) "No provider connected yet" else null
        else -> null
    }?.ifEmpty { null }

    val selectedList: SettingsComputerList?
        get() = if (editingBot != null) environments.firstOrNull { env ->
            (editingBot.computer.isNullOrEmpty() || env.computer == editingBot.computer) &&
                env.entries.any { it.belongs == SettingBelongs.Bot(editingBot.id) && it.section == "bot:${editingBot.id}" }
        } else if (there != null) environments.firstOrNull { it.computer == there } // (Never another one's in its place: what is entered goes to the one that was named.)
        else environments.firstOrNull { it.computer == selectedEnvironment }
            ?: environments.firstOrNull { it.isSelf }
            ?: environments.firstOrNull()

    /** Sections in the list's order, filtered to this app and known kinds; empty sections are omitted. */
    val sections: List<SettingsSectionGroup>
        get() {
            val list = selectedList ?: return emptyList()
            val order = ArrayList<String>()
            val grouped = LinkedHashMap<String, MutableList<SettingsEntry>>()
            for (entry in list.entries) {
                if (!entry.shown(app) || entry.knownKind == null) continue
                val bucket = grouped[entry.section]
                if (bucket == null) {
                    order.add(entry.section)
                    grouped[entry.section] = mutableListOf(entry)
                } else {
                    bucket.add(entry)
                }
            }
            return order.mapNotNull { sectionId ->
                val items = grouped[sectionId]?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
                SettingsSectionGroup(sectionId, sectionTitle(sectionId, items), items)
            }
        }

    private val shardId = "plugin:moss/shell.appearance.shard"
    private val shardOwner get() = environments.firstOrNull { app == PhoneApp.code && it.isSelf }
    private fun isShard(entry: SettingsEntry) = entry.id == shardId && entry.shown(PhoneApp.code) &&
        entry.belongs == SettingBelongs.Person && entry.knownKind == SettingKind.text
    private val shardEntry get() = shardOwner?.entries?.firstOrNull(::isShard)
    val shardText: String? get() = (shardEntry?.value as? SettingValue.Text)?.value
    val canSaveShard: Boolean get() = shardOwner?.let { it.online && !it.older } == true && shardEntry?.change == SettingChange.yes

    var shardRefusal by mutableStateOf<String?>(null)
        private set
    internal suspend fun saveShard(design: ShardDesign, expected: ShardDesign): Boolean {
        shardRefusal = null
        val owner = shardOwner ?: return false
        if (!canSaveShard || readShard(shardText) != expected) return false
        val wire = design.wire() ?: return false
        return try {
            val saved = client.settingsSet(owner.computer, shardId, SettingValue.Text(wire), false)
            val text = (saved.value as? SettingValue.Text)?.value ?: return false
            if (shardOwner?.device != owner.device || !isShard(saved) || readShard(text) != design) return false
            replace(saved, owner.computer)
            true
        } catch (e: CancellationException) { throw e }
        catch (e: SettingsRefused) {
            if (shardOwner?.device == owner.device) shardRefusal = e.words
            false
        } catch (_: Exception) { false }
    }

    val appSections: List<SettingsSectionGroup>
        get() = sections.filterNot { it.id.startsWith("bot:") }.mapNotNull { section ->
            val rows = section.entries.filterNot { it.belongs is SettingBelongs.Bot || it.id == shardId }
            if (rows.isEmpty()) null else section.copy(entries = rows)
        }

    fun botTabs(id: String): List<SettingsSectionGroup> {
        val prefix = "bot:$id."
        val groups = linkedMapOf("look" to mutableListOf<SettingsEntry>(), "conversation" to mutableListOf<SettingsEntry>())
        sections.firstOrNull { it.id == "bot:$id" }?.entries?.forEach { entry ->
            if (entry.belongs != SettingBelongs.Bot(id) || !entry.id.startsWith(prefix)) return@forEach
            val key = entry.id.removePrefix(prefix)
            val group = when {
                key.startsWith("plugin:") -> key.substringBefore('.')
                key in setOf("name", "shape", "color", "eyes", "temper", "material", "face") -> "look"
                else -> "conversation"
            }
            groups.getOrPut(group) { mutableListOf() }.add(entry)
        }
        return groups.mapNotNull { (key, rows) ->
            if (rows.isEmpty() && key != "look") return@mapNotNull null
            val title = when (key) { "look" -> "Look"; "conversation" -> "Conversation"; else -> sectionTitle(key, rows) }
            SettingsSectionGroup(key, title, if (key == "look") rows.sortedBy { lookFields.indexOf(it.id.removePrefix(prefix)).let { n -> if (n < 0) Int.MAX_VALUE else n } } else rows)
        }
    }

    fun entry(id: String): SettingsEntry? = selectedList?.entries?.firstOrNull { it.id == id }

    fun canEdit(entry: SettingsEntry): Boolean {
        val list = selectedList ?: return false
        if (!list.online || list.older) return false
        val kind = entry.knownKind ?: return false
        if (kind == SettingKind.state) return false
        return entry.change == SettingChange.yes || entry.change == SettingChange.confirm || askingField(entry) != null
    }

    suspend fun loadHosts() {
        hosts = try { client.hosts() } catch (e: CancellationException) { throw e } catch (e: Exception) { emptyList() }
    }

    suspend fun load() {
        loadHosts()
        computer = try { client.pairedComputer() } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
        connection = try { client.connectionState() } catch (e: CancellationException) { throw e } catch (e: Exception) { ConnectionState.Unreachable(null) }
        if (computer == null) {
            resetHostSettings()
            loadedSettings = true
            return
        }
        reloadSettings()
    }

    /** Loads and listens to live events while Settings is open. */
    suspend fun run() = listener.run(client, ::load) { apply(it) }

    private fun resetHostSettings() {
        readNumber++
        shardRefusal = null
        listRefusal = null
        host.reset()
        listFailed = false
        environments = emptyList()
        selectedEnvironment = ""
        olderMoss = false
        pendingConfirmation = null
        rowErrors = emptyMap()
        drafts = emptyMap()
        remoteChoices = emptyMap()
        loadingChoices = emptySet()
        choicesErrors = emptyMap()
    }

    private var readNumber = 0
    private var listRefusal by mutableStateOf<String?>(null)
    suspend fun reloadSettings() {
        val read = ++readNumber
        try {
            val list = if (openPages > 0) client.settingsLook() else client.settingsList(null)
            if (read != readNumber) return
            olderMoss = false
            listRefusal = null
            listFailed = list.isEmpty()
            environments = list.map { it.copy(entries = it.entries.map(SettingsEntry::forBotSettings)) }
            if (selectedEnvironment.isEmpty() || list.none { it.computer == selectedEnvironment }) {
                selectedEnvironment = list.firstOrNull { it.isSelf }?.computer ?: list.firstOrNull()?.computer ?: ""
            }
        } catch (e: SettingsNotOffered) {
            if (read != readNumber) return
            listRefusal = null
            olderMoss = true
            environments = emptyList()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (read != readNumber) return
            olderMoss = false
            listRefusal = (e as? SettingsRefused)?.words
            // Keep the last list shown if a refresh fails while offline or reconnecting.
            listFailed = true
        }
        loadedSettings = true
        hostRevision++
    }

    suspend fun apply(event: EngineEvent) {
        when (event) {
            is EngineEvent.HostChanged -> {
                computer = event.active
                hostError = null
                resetHostSettings()
                load()
            }
            is EngineEvent.HostsChanged -> hosts = runCatching { client.hosts() }.getOrDefault(hosts)
            is EngineEvent.SettingsChanged, EngineEvent.EventsMissed -> reloadSettings()
            is EngineEvent.Connection -> {
                connection = event.state
                if (event.state == ConnectionState.Connected) reloadSettings()
            }
            else -> {}
        }
    }

    // Hosts

    suspend fun switchHost(id: String): PairedComputer? {
        if (switchingHost) return null
        val target = hosts.firstOrNull { it.id == id } ?: return null
        if (target.isActive) return computer
        switchingHost = true
        hostError = null
        return try {
            val next = client.selectHost(id)
            resetHostSettings()
            load()
            next
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            hostError = com.waifucave.moss.phone.ui.switchTrouble(e, id, client, app)
            null
        } finally {
            switchingHost = false
        }
    }

    fun requestRemoveHost(host: PairedHost) { confirmingRemoveHost = host }
    fun cancelRemoveHost() { confirmingRemoveHost = null }

    /** [id]: the environment whose name stood in the question, whatever became of the question since. */
    suspend fun confirmRemoveHost(id: String? = confirmingRemoveHost?.id): HostRemovalResult? {
        val target = hosts.firstOrNull { it.id == id } ?: run { confirmingRemoveHost = null; return null }
        confirmingRemoveHost = null
        hostError = null
        val wasActive = target.isActive
        val next = try { client.removeHost(target.id) }
            catch (e: CancellationException) { throw e }
            catch (_: Exception) {
                // It may be gone all the same: what is so now is read, and gone on from.
                val left = knownHosts()
                if (left == null || left.any { it.id == target.id }) { load(); hostError = REMOVE_FAILED; return null }
                left.firstOrNull { it.isActive }?.asComputer()
            }
        if (wasActive) resetHostSettings()
        load()
        return HostRemovalResult(target.id, next, wasActive)
    }

    suspend fun hostAdded(next: PairedComputer) {
        hostError = null
        resetHostSettings()
        load()
    }

    fun pairingModelForAddHost(): PairingModel = PairingModel(client, app)

    // Row errors, drafts, and choices

    private fun rowKey(computer: String, id: String) = "$computer|$id"
    private fun choicesKey(computer: String, list: String) = "$computer|$list"

    fun error(entry: SettingsEntry): String? {
        val env = selectedList?.computer ?: return null
        return rowErrors[rowKey(env, entry.id)]
    }

    fun draft(entry: SettingsEntry): String {
        val env = selectedList?.computer ?: return entry.value?.editableText ?: ""
        return drafts[rowKey(env, entry.id)] ?: (entry.value?.editableText ?: "")
    }

    fun setDraft(text: String, entry: SettingsEntry) {
        if (entry.knownKind != SettingKind.text && entry.knownKind != SettingKind.number) return
        val env = selectedList?.computer ?: return
        drafts = drafts + (rowKey(env, entry.id) to text)
    }

    fun choices(entry: SettingsEntry): List<SettingChoice> {
        entry.choices?.let { return it }
        val list = entry.choicesFrom ?: return emptyList()
        val env = selectedList?.computer ?: return emptyList()
        return remoteChoices[choicesKey(env, list)] ?: emptyList()
    }

    /** What the person typed, where it may be set as it stands: the list isn't all there is, and nothing on it is called that. */
    fun typedChoice(text: String, entry: SettingsEntry): String? {
        val list = entry.choicesFrom ?: return null
        val env = selectedList?.computer ?: return null
        val own = text.trim()
        if (own.isEmpty() || choicesKey(env, list) !in openLists || choices(entry).any { it.value == SettingValue.Text(own) || it.title == own }) return null
        return own
    }

    fun isLoadingChoices(entry: SettingsEntry): Boolean {
        val list = entry.choicesFrom ?: return false
        val env = selectedList?.computer ?: return false
        return choicesKey(env, list) in loadingChoices
    }

    fun choicesError(entry: SettingsEntry): String? {
        val list = entry.choicesFrom ?: return null
        val env = selectedList?.computer ?: return null
        return choicesErrors[choicesKey(env, list)]
    }

    fun isCurrent(choice: SettingChoice, entry: SettingsEntry): Boolean =
        if (choice.value == SettingValue.Null) entry.value?.editableText.isNullOrEmpty() else choice.value == entry.value

    fun displayTitle(entry: SettingsEntry): String {
        choices(entry).firstOrNull { isCurrent(it, entry) }?.let { return if (it.value == SettingValue.Null) phoneText("Default") else it.title }
        val current = entry.value ?: return "None"
        if (current is SettingValue.Null) return "None"
        return current.displayText
    }

    suspend fun loadChoices(entry: SettingsEntry) {
        val list = entry.choicesFrom ?: return
        val env = selectedList?.computer ?: return
        val key = choicesKey(env, list)
        loadingChoices = loadingChoices + key
        choicesErrors = choicesErrors - key
        try {
            val loaded = client.settingsChoices(env, list)
            remoteChoices = remoteChoices + (key to loaded.choices)
            openLists = if (loaded.more) openLists + key else openLists - key
        } catch (e: SettingsRefused) {
            choicesErrors = choicesErrors + (key to e.words)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            choicesErrors = choicesErrors + (key to (e.message ?: "Couldn't load choices."))
        } finally {
            loadingChoices = loadingChoices - key
        }
    }

    // Edits

    suspend fun setToggle(entry: SettingsEntry, value: Boolean) {
        if (!canEdit(entry) || entry.knownKind != SettingKind.toggle) return
        if (entry.id == "model.local" && value && entry.downloadBytes != null) {
            val env = selectedList?.computer ?: return
            pendingConfirmation = PendingSettingConfirmation(env, entry, SettingChoice(SettingValue.Bool(true), entry.title))
            return
        }
        sendSet(entry, value = SettingValue.Bool(value), confirmed = false)
    }

    suspend fun choose(entry: SettingsEntry, value: SettingValue, choice: SettingChoice? = null) {
        if (!canEdit(entry) || entry.knownKind != SettingKind.choice) return
        if (entry.value == value) return
        val matched = choice ?: choices(entry).firstOrNull { it.value == value }
        if (matched?.off != null) return
        val download = entry.id == "model.localFiles" && (value == SettingValue.Text("on") || value == SettingValue.Text("again"))
        if (download && entry.downloadBytes == null) {
            val env = selectedList?.computer ?: return
            rowErrors = rowErrors + (rowKey(env, entry.id) to "Update MOSS on this environment to change this here.")
            return
        }
        if (matched != null && (download || entry.change == SettingChange.confirm && matched.confirm)) {
            val env = selectedList?.computer ?: return
            pendingConfirmation = PendingSettingConfirmation(env, entry, matched)
            return
        }
        sendSet(entry, value = value, confirmed = false)
    }

    suspend fun confirmPending() {
        val pending = pendingConfirmation ?: return
        pendingConfirmation = null
        sendSet(pending.entry, givenComputer = pending.computer, value = pending.choice.value, confirmed = true)
    }

    fun cancelConfirmation() { pendingConfirmation = null }

    suspend fun setNumber(entry: SettingsEntry, text: String) {
        if (!canEdit(entry) || entry.knownKind != SettingKind.number) return
        val env = selectedList?.computer ?: return
        val key = rowKey(env, entry.id)
        val trimmed = text.trim()
        val number = trimmed.toDoubleOrNull()?.takeIf { it.isFinite() }
        if (number == null) {
            rowErrors = rowErrors + (key to "${entry.title} takes a number")
            return
        }
        sendSet(entry, givenComputer = env, value = SettingValue.Number(number), confirmed = false)
    }

    suspend fun setText(entry: SettingsEntry, text: String) {
        if (!canEdit(entry) || entry.knownKind != SettingKind.text) return
        sendSet(entry, value = SettingValue.Text(text), confirmed = false)
    }

    /** Sends a key once to the environment's secret store (or `null` to remove it), the way of an entry card's answer. Neither this model nor a line it
     *  leaves ever holds it. */
    suspend fun setSecret(entry: SettingsEntry, value: String?): Boolean {
        if (!canEdit(entry) || entry.knownKind != SettingKind.secret) return false
        val env = selectedList?.computer ?: return false
        val key = rowKey(env, entry.id)
        val typed = value?.trim()
        if (key in savingKeys || typed?.isEmpty() == true) return false
        savingKeys = savingKeys + key
        rowErrors = rowErrors - key
        try {
            replace(client.saveSettingKey(env, entry.id, typed), env)
            return true
        } catch (e: CancellationException) {
            throw e
        } catch (_: KeyNeedsUpdate) {
            rowErrors = rowErrors + (key to "Update MOSS on $env first: it is too old to take a key from this phone.")
        } catch (_: Exception) {
            rowErrors = rowErrors + (key to if (typed == null) "It wasn't removed. Try again." else "It wasn't saved. Try again.")
        } finally {
            savingKeys = savingKeys - key
        }
        return false
    }
    private var savingKeys by mutableStateOf(emptySet<String>())
    /** Whether a key of this row is on its way. */
    fun saving(entry: SettingsEntry) = selectedList?.let { rowKey(it.computer, entry.id) in savingKeys } == true

    // Before the environment has answered

    /** Why Settings has nothing of the environment yet. */
    enum class Waiting { loading, away, failed }
    private var listFailed by mutableStateOf(false)
    /** Null once the environment's tabs are there, or when there is nothing to wait for. */
    val waiting: Waiting? get() = when {
        olderMoss || (loadedSettings && computer == null) || (environments.isNotEmpty() && tabsReady) -> null
        connection is ConnectionState.Unreachable && computer != null -> Waiting.away
        environments.isEmpty() && loadedSettings && listFailed -> Waiting.failed
        else -> Waiting.loading
    }
    val waitingText: String? get() = when (waiting) {
        null -> null
        Waiting.loading -> "Loading ${named?.let { "$it's" } ?: "your environment's"} settings"
        Waiting.away -> "${named ?: "Your environment"} is off or can't be reached. Its settings show here once it's back."
        Waiting.failed -> listRefusal ?: "${named ?: "Your environment"}'s settings didn't load."
    }

    private suspend fun sendSet(
        entry: SettingsEntry,
        givenComputer: String? = null,
        value: SettingValue,
        confirmed: Boolean,
    ) {
        val env = givenComputer ?: selectedList?.computer ?: return
        val key = rowKey(env, entry.id)
        rowErrors = rowErrors - key
        val sentDraft = drafts[key]
        askingField(entry)?.let { (plugin, field) ->
            if (host.setField(entry, plugin, field, value) && entry.id !in host.notes) {
                if (drafts[key] == sentDraft) drafts = drafts - key
                reloadSettings()
            }
            host.notes[entry.id]?.let { rowErrors = rowErrors + (key to it) }
            return
        }
        try {
            // The row may already have left the screen when the environment answers.
            val updated = withContext(NonCancellable) { client.settingsSet(env, entry.id, value, confirmed) }
            replace(updated, env)
            if (editingBot != null && updated.id == entry.id && env == selectedList?.computer &&
                updated.belongs == SettingBelongs.Bot(editingBot.id)) savedLook(updated)
            if (drafts[key] == sentDraft) drafts = drafts - key
        } catch (e: SettingsRefused) {
            rowErrors = rowErrors + (key to e.words)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            rowErrors = rowErrors + (key to if (e is SettingsNotOffered) "Update MOSS on this environment to change this here."
                else "That may not have been saved. Look before you try again.")
        }
    }

    private fun replace(entry: SettingsEntry, computer: String) {
        environments = environments.map { list ->
            if (list.computer != computer) list
            else {
                val updatedEntries = list.entries.map { if (it.id == entry.id) entry.forBotSettings() else it }
                list.copy(entries = updatedEntries, asOf = maxOf(list.asOf ?: 0L, entry.asOf))
            }
        }
    }

    // Formatting

    /** Offline banner line for the selected environment: `"Offline · as of <time>"`, or `null` when online. */
    fun offlineAsOfText(now: Long): String? {
        val list = selectedList ?: return null
        if (list.online) return null
        val asOf = list.asOf ?: return "Offline"
        return "Offline · as of ${com.waifucave.moss.phone.ui.TimeText.divider(asOf, now)}"
    }

    /** Older-MOSS line for a remote environment in the picker, or `null` when current. */
    fun olderEnvironmentText(): String? {
        val list = selectedList ?: return null
        if (!list.older) return null
        return "Update MOSS on ${list.computer} to change its settings here."
    }

    /** "Connected now", "Last seen 2 hours ago": when the link last carried anything. */
    fun lastSeenText(now: Long): String {
        val c = connection
        if (c is ConnectionState.Connected) return phoneText("Connected now")
        val at = (c as ConnectionState.Unreachable).since ?: computer?.lastSeen ?: return phoneText("Not reachable now")
        return phoneText("Last seen {0}", com.waifucave.moss.phone.ui.TimeText.relative(at, now))
    }

    /** This phone has the environment by one pairing with all of them: it leaves them all, never one. */
    val leavesAll: Boolean get() = hosts.firstOrNull { it.isActive }?.joined == true

    /** The environment asks with its own card; while it can't be reached, the phone asks and forgets them by itself. */
    suspend fun leave() {
        val up = connection is ConnectionState.Connected
        if (up && host.devices.isEmpty()) host.refresh()
        val me = host.devices.firstOrNull { it.isCaller }
        if (up && me != null) host.leave(me) else confirmingUnpair = true
    }

    /** The environments as the phone has them now; `null` where they can't be read. */
    private suspend fun knownHosts(): List<PairedHost>? =
        try { client.hosts() } catch (e: CancellationException) { throw e } catch (e: Exception) { null }

    private var unpairing = false

    /**
     * The person confirmed, on the environment [pressed]. Forgets it; switches to another if one remains, or back to the pairing screen.
     * `false`: it is still here, which [hostError] says, and nothing of it is to be cleared away.
     */
    suspend fun unpair(pressed: String? = computer?.id): Boolean {
        // (A second press while the first is under way asks for nothing more.)
        if (unpairing) return false
        unpairing = true
        try {
            hostError = null
            unpairFailed = false
            // Which one can't be read: nothing is taken, and it is said. (Asked without one, the phone would forget whichever is in use.)
            if (pressed.isNullOrEmpty()) {
                hostError = REMOVE_FAILED
                unpairFailed = true
                confirmingUnpair = false
                return false
            }
            val failed = try { client.unpair(pressed); false } catch (e: CancellationException) { throw e } catch (_: Exception) { true }
            // What is so now is what is shown and gone on from: it is still here where the phone failed, or where another was in use by then.
            val left = knownHosts()
            if (left?.any { it.id == pressed } == true || left == null && failed) {
                load()
                hostError = if (failed) REMOVE_FAILED else IN_USE_CHANGED
                unpairFailed = true
                confirmingUnpair = false
                return false
            }
            resetHostSettings()
            load()
            confirmingUnpair = false
            return true
        } finally { unpairing = false }
    }

    companion object {
        /** Plugins with a page of settings of their own on the desktop too; every other plugin's fields are on its page under Plugins. */
        private const val REMOVE_FAILED = "Couldn't remove this environment. Try again."
        private const val IN_USE_CHANGED = "The environment in use changed, so nothing was removed."
        private val ownPages = setOf("plugin:moss/voice", "plugin:moss/character")
        private val hostOrder = listOf("account", "keys", "models", "devices", "appearance", "notifications", "plugins", "tools", "opensky", "privacy", "telemetry", "levels")

        fun sectionTitle(sectionId: String, entries: List<SettingsEntry> = emptyList()): String = when (sectionId) {
            "account" -> "Account"
            "coding" -> "Coding agent"
            "keys" -> "Keys and sign-ins"
            "devices" -> "Devices"
            "appearance" -> "Appearance"
            "notifications" -> "Notifications"
            "plugins" -> "Plugins"
            "tools" -> "Tools"
            "opensky" -> "OpenSky"
            "models" -> "Models"
            "privacy" -> "Private files"
            "telemetry" -> "Telemetry"
            "levels" -> "Approval level"
            else -> when {
                sectionId.startsWith("bot:") -> {
                    val first = entries.firstOrNull()?.title
                    val colon = first?.indexOf(": ") ?: -1
                    if (colon > 0) first!!.substring(0, colon)
                    else sectionId.removePrefix("bot:").replaceFirstChar { it.uppercase() }
                }
                sectionId.startsWith("plugin:") -> {
                    sectionId.removePrefix("plugin:").removePrefix("moss/").replaceFirstChar { it.uppercase() }
                }
                else -> sectionId.replaceFirstChar { it.uppercase() }
            }
        }
    }
}

/** The new-bot sheet: a name, what the bot should do if the person says it, and a model with the computer's default preselected. */
class NewBotModel(private val client: EngineClient) {
    var name by mutableStateOf("")
    /** What the bot should do, in the person's words: its instructions, changed later in its settings. */
    var task by mutableStateOf("")
    var model by mutableStateOf<String?>(null)
    var options by mutableStateOf<NewBotOptions?>(null)
        private set
    var loading by mutableStateOf(true)
        private set
    var errorText by mutableStateOf<String?>(null)
        private set
    var creating by mutableStateOf(false)
        private set

    val canCreate: Boolean get() = name.isNotBlank() && !creating

    suspend fun load() {
        loading = true
        try {
            val o = client.newBotOptions()
            options = o
            if (model == null) model = o.defaultModel ?: o.models.firstOrNull()?.id
            errorText = null
        } catch (e: CancellationException) { throw e } catch (e: Exception) { errorText = UNREACHABLE_TEXT }
        loading = false
    }

    /** Makes the bot; returns it so its conversation can open. A refusal leaves the sheet as it was. */
    suspend fun create(): Bot? {
        if (!canCreate) return null
        creating = true
        return try { client.createBot(name.trim(), model, task.trim().ifEmpty { null }).also { errorText = null; name = ""; task = "" } }
        catch (e: EngineRefusal) { errorText = e.message; null }
        catch (e: CancellationException) { throw e } catch (e: Exception) { errorText = "The bot wasn't made. Check that your environment is on and try again."; null }
        finally { creating = false }
    }
}
