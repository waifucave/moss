package com.waifucave.moss.phone.engine

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.util.Log
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.LevelChange
import com.waifucave.moss.phone.client.LevelNotOffered
import com.waifucave.moss.phone.client.MessageBoxNotOffered
import com.waifucave.moss.phone.client.MessagePage
import com.waifucave.moss.phone.client.PageReach
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.PrefsBarStore
import com.waifucave.moss.phone.files.MossFolder
import com.waifucave.moss.phone.vm.PrefsPinStore
import com.waifucave.moss.phonecore.AnswerKeyHolder
import com.waifucave.moss.phonecore.CardView
import com.waifucave.moss.phonecore.ConnEvent
import com.waifucave.moss.phonecore.ConnectOptions
import com.waifucave.moss.phonecore.Connection
import com.waifucave.moss.phonecore.CoreConfig
import com.waifucave.moss.phonecore.CoreException
import com.waifucave.moss.phonecore.GroupChange
import com.waifucave.moss.phonecore.ItemKind
import com.waifucave.moss.phonecore.LinkState
import com.waifucave.moss.phonecore.PushWaiting
import com.waifucave.moss.phonecore.PhoneFolder
import com.waifucave.moss.phonecore.Reach
import com.waifucave.moss.phonecore.environmentOfCode
import com.waifucave.moss.phonecore.Pairing
import com.waifucave.moss.phonecore.PhoneCore
import com.waifucave.moss.phonecore.PhoneOs
import com.waifucave.moss.phonecore.RelayChoice
import com.waifucave.moss.phonecore.SessionItem
import com.waifucave.moss.phonecore.visibleText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.TreeMap
import java.util.UUID
import com.waifucave.moss.phonecore.PhoneApp as CoreApp
import com.waifucave.moss.phonecore.StartRequest as CoreStart

/**
 * The real engine client: the screens' [EngineClient] over the shared phone core (`native/phone-core`, its Kotlin binding).
 * One per app process ([Engines]). The core holds the keys (through [KeystoreStore]), pairs, keeps the link and its client
 * connection up (re-dialling by itself), signs the person's messages and card answers, and makes the engine's calls as typed
 * calls with records; this class maps each screen call to the core's call ([Typed] maps the records) and the core's events
 * to the screens' events. The few calls the core doesn't type yet are in `EngineCalls.kt`, the one file reading engine JSON.
 *
 * Cards: the screens see a [Card] drawn from a `CardView` the core issued (from `PendingCards`, `CardRequested`). The view
 * is kept by id; [answer] takes the card the screen drew, finds the view it was drawn from, requires that view to draw to
 * exactly that card, and hands that same `CardView` back to the core, which signs only it (and only while it is pending
 * and was issued by this connection). Nothing is fetched between the tap and the signature.
 */
class CoreEngineClient(
    context: Context,
    private val app: PhoneApp,
    private val config: Config,
    private val invitations: PhoneInvitations = SiblingInvitations(context.applicationContext),
) : EngineClient {
    data class Config(
        /** The phone's name as computers list it. */
        val deviceName: String,
        /** `Default` for a person's phone; `Disabled` in tests that dial the engine directly. */
        val relay: RelayChoice = RelayChoice.Default,
        /** The Keystore alias and folder of this app's store. */
        val storeAlias: String,
        val clientName: String,
        val callTimeoutMs: Long = 30_000,
    )

    private val ctx = context.applicationContext
    val phoneBrowser = com.waifucave.moss.phone.browser.PhoneBrowser(ctx)
    val store = KeystoreStore(ctx, config.storeAlias)
    private val outgoing = LocalInvitations(ctx)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val coreApp = if (app == PhoneApp.moss) CoreApp.MOSS else CoreApp.CODE
    private val tag = "MossEngine"
    /** The engine's one rule for the computer's text drawn outside a typed field. */
    private val clean: (String) -> String = { visibleText(it, false) }

    private class PendingPairing(
        val pairing: Pairing,
        val core: PhoneCore,
        val slotId: String,
        val prefix: String,
        val wasEmpty: Boolean,
        /** Paired by the key an entry of this phone has: its store is that entry's, and stays whole when nothing comes of the pairing. */
        val kept: Boolean = false,
    )

    private val lock = Mutex()
    private var hostIndex: HostIndex? = null
    private var activePrefix: String = ""
    private var core: PhoneCore? = null
    private var conn: Connection? = null
    private var reader: Job? = null
    private var pulse: Job? = null
    @Volatile private var inFront = false
    private val registering = Mutex()

    private var lastZoneCheck: Long? = null
    fun userInput() {
        val at = android.os.SystemClock.elapsedRealtime()
        if (!inFront || lastZoneCheck?.let { at - it < 5_000 } == true) return
        lastZoneCheck = at
        scope.launch { reportZone() }
    }

    private suspend fun reportZone() {
        val link = lock.withLock { conn } ?: return
        if (!inFront || link.state() != LinkState.UP || "settings.list" !in link.features()) return
        try {
            val zone = SettingValue.Text(java.util.TimeZone.getDefault().id)
            val own = ownList(link) ?: return
            val row = own.entries.firstOrNull { it.id == "ui.deviceTimeZone" } ?: return
            if (inFront && row.value != zone && lock.withLock { conn === link }) {
                link.settingsSet(own.computer, row.id, Typed.coreSettingValue(zone), false)
            }
        } catch (e: CancellationException) { throw e } catch (_: Exception) { /* Try on the next foreground or connection. */ }
    }

    fun pushForeground(front: Boolean) {
        phoneBrowser.inFront(front)
        inFront = front
        pulse?.cancel()
        pulse = scope.launch {
            if (front) runCatching { PhonePush.gateway()?.token?.addOnSuccessListener { refreshPush(it) } }
            do {
                val current = lock.withLock { conn }
                runCatching { heardWaiting(current?.pushPresence(front, false)) }
                if (!front) break
                kotlinx.coroutines.delay(10_000)
            } while (inFront)
        }
    }

    private suspend fun publishCurrent(token: String) {
        val (id, current) = lock.withLock {
            val slot = hostIndex?.activeSlot() ?: return
            slot.id to (conn ?: return)
        }
        if (current.state() == LinkState.UP) PhonePush.register(ctx, id, current, token)
    }

    fun refreshPush(token: String) {
        scope.launch {
            registering.withLock {
                val slots = runCatching { lock.withLock { ensureIndexLocked().slots } }.getOrNull() ?: return@launch
                runCatching { publishCurrent(token) }
                // Rotate a token in inactive slots without changing the environment on screen.
                for (slot in slots) runCatching {
                    if (lock.withLock { hostIndex?.activeId == slot.id || hostIndex?.slots?.contains(slot) != true }) return@runCatching
                    withCoreOf(slot.prefix) { other ->
                        val peer = recordOf(slot, other) ?: return@withCoreOf
                        val link = other.connect(peer.id, ConnectOptions(config.clientName, emptyList(), 15_000uL))
                        try {
                            withTimeoutOrNull(10_000) {
                                while (link.state() != LinkState.UP) kotlinx.coroutines.delay(200)
                                if (lock.withLock { hostIndex?.slots?.contains(slot) == true }) PhonePush.register(ctx, slot.id, link, token)
                            }
                        } finally { link.disconnect() }
                    }
                }
            }
        }
    }

    private var firstUp = CompletableDeferred<Unit>()
    @Volatile private var generation: Long = 0L

    private val events = MutableSharedFlow<EngineEvent>(extraBufferCapacity = 512, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    @Volatile private var state: ConnectionState = ConnectionState.Connected
    @Volatile private var lastUp: Long? = null
    @Volatile private var treeName: String? = null

    // What the client keeps, guarded by `this`.
    private val pairings = HashMap<String, PendingPairing>()
    /** The pairings whose environment is being asked. */
    private val asking = HashMap<String, PendingPairing>()
    /** The cards the core issued and that are still pending, by id, in arrival order. */
    private val issued = LinkedHashMap<String, CardView>()
    private val bots = HashMap<String, Bot>()                // by id
    private val sessionKinds = HashMap<String, String>()     // session id -> kind
    private val sessionModels = HashMap<String, String>()    // session id -> model
    private var devices: List<Decode.Device>? = null
    /**
     * The sessions followed live (`session.attach`), the least recently used first, with the last seq heard of each. MOSS Code's
     * tab bar keeps up to 16 of them followed (pinned: never let go for another); the set holds [FollowSet.MAX_FOLLOWED].
     */
    private val followed = FollowSet()
    /** Per session: a message's time -> the smallest seq at that time (the screens page back by a message's time). */
    private val seqAt = HashMap<String, TreeMap<Long, Long>>()
    /** The questions asked and what the person gave (bounded), so their answer is drawn from them, also when they are on an older page. */
    private val questions = QuestionRecords()
    private val lookedFor = LinkedHashSet<String>()

    private suspend fun c(): Connection = connection() ?: throw IllegalStateException("not paired")

    /**
     * Every call into the core runs on the IO dispatcher. The core completes an async call by calling back on a thread of its
     * own (attached through JNA); a caller whose dispatcher resumes undispatched (a test's, Compose's in tests) would run its
     * own code on that thread and call into the core again from inside the callback, which the runtime aborts on.
     */
    private suspend fun <T> io(f: suspend () -> T): T = withContext(Dispatchers.IO) { f() }

    private val calls = EngineCalls({ method, params -> io {
        val text = try { c().call(method, params.toString()) } catch (e: CoreException.Rpc) { throw EngineRpcError(e.code, e.computersWords) }
        Decode.parse(text)
    } }, clean)
    override val code: CodeTools get() = calls
    @Volatile private var voiceConnection = Any()
    override suspend fun phoneTalk(): PhoneTalk? {
        // Only Code loads session.phoneFeatures. Bot conversations ask the same live link directly.
        if (app == PhoneApp.code && !calls.controls.value.offersTalk) return null
        val epoch = voiceConnection
        val link = connection() ?: return null
        return TalkCalls { method, params -> io {
            check(epoch === voiceConnection && link === conn && state == ConnectionState.Connected)
            val result = link.call(method, params.toString())
            check(epoch === voiceConnection && link === conn)
            Decode.parse(result)
        } }
    }

    init {
        // A network change or a wake: the core re-dials at once instead of waiting out its backoff.
        runCatching {
            ctx.getSystemService(ConnectivityManager::class.java)?.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) { conn?.networkChanged() }
                override fun onLost(network: Network) { conn?.networkChanged() }
            })
        }
    }

    // The core and the connection (one active host at a time; each host has its own prefix in [KeystoreStore])

    /** An entry's own record in its store, which may hold several environments' ([learnEnvironments]). */
    private suspend fun recordOf(slot: HostSlot, c: PhoneCore) = withContext(Dispatchers.IO) { c.pairedComputers() }
        .filter { it.app == coreApp && (slot.environmentId == null || it.id == slot.environmentId) }.maxByOrNull { it.pairedAt }

    /** The core of a store, for a short use beside the link on the screen: the open one where it is the same store (one key is on the network once),
     *  else one opened for this and ended after it. */
    private suspend fun <T> withCoreOf(prefix: String, use: suspend (PhoneCore) -> T): T {
        core?.takeIf { activePrefix == prefix }?.let { return use(it) }
        val opened = openCore(prefix)
        return try { use(opened) } finally { withContext(NonCancellable) { runCatching { opened.shutdown() }; opened.destroy() } }
    }

    private suspend fun openCore(prefix: String): PhoneCore = withContext(Dispatchers.IO) {
        PhoneCore(
            PrefixedSecretStorage(store, prefix),
            CoreConfig(config.deviceName, AnswerKeyHolder.KEYSTORE_WRAPPED, PhoneOs.ANDROID, config.relay, null),
        ).also {
            // The files on this phone the person's agents may use: one folder, the MOSS app's.
            if (app == PhoneApp.moss) it.serveFolder(PhoneFolder(MossFolder.root(ctx).path, MossFolder.arriving(ctx).path, emptyList()))
        }
    }

    /** Loads the encrypted host index from [store], transparently upgrading a single legacy pairing with zero user step. */
    private suspend fun ensureIndexLocked(): HostIndex {
        hostIndex?.let { return it }
        val stored = withContext(Dispatchers.IO) { HostIndex.load(store) }
        if (stored != null) {
            val now = withContext(Dispatchers.IO) {
                val (tidy, dropped) = stored.tidied { slot ->
                    runCatching {
                        val c = PhoneCore(PrefixedSecretStorage(store, slot.prefix),
                            CoreConfig(config.deviceName, AnswerKeyHolder.KEYSTORE_WRAPPED, PhoneOs.ANDROID, config.relay, null))
                        try { c.pairedComputers().filter { it.app == coreApp && (slot.environmentId == null || it.id == slot.environmentId) }.maxByOrNull { it.pairedAt }?.let { it.id to it.pairedAt } } finally { c.destroy() }
                    }.getOrNull()
                } ?: return@withContext stored
                if (runCatching { HostIndex.save(store, tidy) }.isFailure) return@withContext stored
                for (s in dropped) if (tidy.slots.none { it.prefix == s.prefix }) runCatching { store.deletePrefix(s.prefix) }
                tidy
            }
            hostIndex = now
            return now
        }
        // An empty store has no pairing yet: do not create keys.
        if (core == null && withContext(Dispatchers.IO) { store.itemCount() } == 0) {
            return HostIndex()
        }
        // Upgrade a legacy single pairing (unprefixed items in KeystoreStore) to slot "default" with prefix "".
        val legacy = core ?: openCore("")
        val mine = withContext(Dispatchers.IO) { legacy.pairedComputers() }.filter { it.app == coreApp }.maxByOrNull { it.pairedAt }
        if (mine == null) {
            if (core == null) {
                runCatching { legacy.shutdown() }
                legacy.destroy()
            }
            return HostIndex()
        }
        core = legacy
        activePrefix = ""
        val upgraded = HostIndex(
            slots = listOf(HostSlot(HostIndex.DEFAULT_ID, "", visibleText(mine.name, true), legacy.identity().name, mine.id)),
            activeId = HostIndex.DEFAULT_ID,
        )
        withContext(Dispatchers.IO) { HostIndex.save(store, upgraded) }
        hostIndex = upgraded
        return upgraded
    }

    private suspend fun activeSlotAndCoreLocked(): Pair<HostSlot, PhoneCore>? {
        val idx = ensureIndexLocked()
        val slot = idx.activeSlot() ?: return null
        val active = if (core != null && activePrefix == slot.prefix) {
            core!!
        } else {
            disconnectActiveLocked()
            val opened = openCore(slot.prefix)
            core = opened
            activePrefix = slot.prefix
            opened
        }
        return slot to active
    }

    private suspend fun phoneCore(): PhoneCore = lock.withLock {
        activeSlotAndCoreLocked()?.second ?: throw IllegalStateException("not paired")
    }

    /** `keeping`: a core that goes on after this, with no link open. */
    private suspend fun disconnectActiveLocked(keeping: PhoneCore? = null) {
        generation += 1L
        conn?.disconnect()
        conn = null
        reader?.cancel()
        reader = null
        core?.takeIf { it !== keeping }?.let { c ->
            runCatching { c.shutdown() }
            c.destroy()
        }
        core = null
        activePrefix = ""
        firstUp = CompletableDeferred()
    }

    private var promptRevision = 0L
    private var issuedPrompts = emptySet<SecretPrompt>()
    private val feedback = TurnFeedback()
    private val activityKind = if (app == PhoneApp.moss) "bots" else "sessions"

    private fun clearActiveState() {
        feedback.reset()
        synchronized(this) {
            issued.clear()
            issuedPrompts = emptySet(); promptRevision++
            bots.clear()
            sessionKinds.clear()
            sessionModels.clear()
            devices = null
            followed.clear()
            seqAt.clear()
            questions.clear()
            lookedFor.clear()
            trackers.clear()
            thinkingSaid.clear()
        }
        treeName = null
        lastUp = null
        state = ConnectionState.Connected
    }

    /** The connection to the active paired host, started on first use; `null` when unpaired. */
    private suspend fun connection(): Connection? = lock.withLock {
        conn?.let { return it }
        try { openLocked().also { if (it != null) { trouble = null; troubleSaid = null } } }
        catch (e: CancellationException) { throw e }
        catch (e: Exception) { cantOpen(e); throw e }
    }

    /** Why the entry in use can't be opened, and the line the log has of it (said once, never with a key or an address). */
    @Volatile private var trouble: EntryTrouble? = null
    private var troubleSaid: String? = null
    private fun cantOpen(why: EntryTrouble, line: String) {
        trouble = why
        if (line == troubleSaid) return
        troubleSaid = line
        Log.i(tag, "link: the entry in use can't be opened: $line")
    }
    private fun cantOpen(e: Exception) = when (Entries.troubleOf(e)) {
        EntryTrouble.Locked -> cantOpen(EntryTrouble.Locked, "the phone hasn't been unlocked since it was started")
        EntryTrouble.Network -> cantOpen(EntryTrouble.Network, "the phone gave the app no network to dial on")
        EntryTrouble.Gone -> cantOpen(EntryTrouble.Gone, "its keys can't be read")
        // Nothing is known of the entry by that: it only doesn't answer.
        null -> { trouble = null; Log.i(tag, "link: the entry in use didn't open"); Unit }
    }

    private suspend fun openLocked(): Connection? {
        val (slot, activeCore) = activeSlotAndCoreLocked() ?: return null
        val mine = recordOf(slot, activeCore) ?: run { cantOpen(EntryTrouble.Gone, "nothing of its pairing is here"); return null }
        val areas = listOf("approvals", "sessions", "bots", "devices", "computers", "screen", "activity")
        val c = activeCore.connect(mine.id, ConnectOptions(config.clientName, areas, config.callTimeoutMs.toULong()))
        generation += 1L
        val gen = generation
        conn = c
        reader = scope.launch { read(c, gen) }
        return c
    }

    // An entry taken over again from the phone's other app

    @Volatile private var takingOver: String? = null
    /** When a pairing was last asked for anew, by environment. */
    private val takenAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    /** When one was last taken over, by environment. */
    private val tookAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private val taking = Mutex()

    /** An entry that is no use, where the other app on this phone left an introduction: the pairing is taken over again by itself. Until that is done an
     *  entry that can't be used anyway is "being tried"; one that only doesn't answer is what it is. */
    private fun mending(reach: LinkReach): LinkReach {
        val slot = hostIndex?.activeSlot() ?: return reach
        val id = slot.environmentId ?: return reach
        val useless = Entries.anew(app, reach) ?: return reach
        if (takingOver == id) return if (useless) LinkReach.Trying else reach
        if (!inView || !mayTakeOver(id, false)) return reach
        takenAt[id] = android.os.SystemClock.elapsedRealtime()
        takingOver = id
        scope.launch { takeOver(slot) }
        return if (useless) LinkReach.Trying else reach
    }

    private fun mayTakeOver(id: String, atOnce: Boolean): Boolean {
        if (synchronized(this) { pairings.isNotEmpty() || asking.isNotEmpty() }) return false
        if (!atOnce && Entries.recent(takenAt[id], android.os.SystemClock.elapsedRealtime())) return false
        return unlisted(id) != null || runCatching { id in invitations.environments() }.getOrDefault(false)
    }

    /** The stores a pairing taken over is made in: the one that isn't an entry's. */
    private fun storesFor(id: String) = listOf("shared-$id", "again-$id").map(HostIndex::prefixFor)
    /** A pairing that was made, whose app ended before its list said so. */
    private fun unlisted(id: String): String? = storesFor(id).firstOrNull { p -> hostIndex?.slots.orEmpty().none { it.prefix == p } && (p + "computers") in store.itemNames() }

    /**
     * Pairs anew by the other app's introduction, in a store of its own, and puts that in the entry's place. Until the list says so the entry is as it
     * was: whatever fails before leaves it. Whether it was done.
     */
    private suspend fun takeOver(slot: HostSlot): Boolean = taking.withLock {
        withContext(Dispatchers.IO + NonCancellable) {
            val id = slot.environmentId ?: return@withContext false
            takenAt[id] = android.os.SystemClock.elapsedRealtime()
            takingOver = id
            try {
                // Done meanwhile, by another that asked for it.
                if (lock.withLock { hostIndex?.slots?.firstOrNull { it.id == slot.id }?.let { it.prefix != slot.prefix } } == true) return@withContext true
                val made = unlisted(id)
                val prefix = made ?: storesFor(id).firstOrNull { p -> hostIndex?.slots.orEmpty().none { it.prefix == p } } ?: return@withContext false
                // What a try that came to nothing left: a key the environment may know already.
                if (made == null) store.deletePrefix(prefix)
                val opened = openCore(prefix)
                var inUse = false
                try {
                    val record = opened.pairedComputers().firstOrNull { it.id == id && it.app == coreApp } ?: opened.joinPhonePairing(id, coreApp, invitations.storage(id))
                    check(record.id == id && record.app == coreApp)
                    lock.withLock {
                        val updated = ensureIndexLocked().takenOver(slot, prefix, opened.identity().name) ?: error("the entry went")
                        HostIndex.save(store, updated)
                        val active = updated.activeSlot()
                        if (active?.prefix == prefix) {
                            disconnectActiveLocked()
                            core = opened
                            activePrefix = prefix
                            inUse = true
                        }
                        hostIndex = updated
                        runCatching { store.deletePrefix(slot.prefix) }
                    }
                    tookAt[id] = android.os.SystemClock.elapsedRealtime()
                    Log.i(tag, "link: the pairing was taken over again from the other app")
                    if (inUse) runCatching { connection() }
                    events.tryEmit(EngineEvent.HostsChanged)
                    true
                } catch (_: Exception) {
                    Log.i(tag, "link: the pairing couldn't be taken over again from the other app")
                    if (!inUse && runCatching { opened.pairedComputers().isEmpty() }.getOrDefault(false)) store.deletePrefix(prefix)
                    false
                } finally { if (!inUse) { runCatching { opened.shutdown() }; opened.destroy() } }
            } catch (_: Exception) { false } finally { takingOver = null }
        }
    }

    /** The environment says this key is out. Where that is because the pairing was just taken over again, the entry has its new one. */
    private suspend fun wasReplaced(slot: HostSlot): Boolean {
        val id = slot.environmentId ?: return false
        if (takingOver == null && !mayTakeOver(id, atOnce = true)) return false
        // Out again so soon after it came in anew: something else is at it, and the two would go on in turns.
        if (takingOver == null && lock.withLock { hostIndex?.slots?.firstOrNull { it.id == slot.id }?.prefix } == slot.prefix &&
            Entries.recent(tookAt[id], android.os.SystemClock.elapsedRealtime())) return false
        return takeOver(slot)
    }

    // Another environment that answers

    private val looking = Mutex()
    private var lookedAt = 0L

    override suspend fun goToOneThatAnswers(): PairedComputer? = io {
        if (!looking.tryLock()) return@io null
        try {
            val idx = hostIndex ?: return@io null
            val from = idx.activeSlot()?.id
            if (idx.slots.size < 2 || synchronized(this) { pairings.isNotEmpty() || asking.isNotEmpty() } ||
                lookedAt > 0 && android.os.SystemClock.elapsedRealtime() - lookedAt < 20_000 || !inUseIsSilent()) return@io null
            try {
                for (slot in idx.slots) {
                    if (slot.id == from || !answers(slot)) continue
                    // Another one was chosen meanwhile, or this one is being tried again.
                    if (hostIndex?.activeSlot()?.id != from || !inUseIsSilent()) return@io null
                    return@io runCatching { selectHost(slot.id) }.getOrNull()
                }
                null
            } finally { lookedAt = android.os.SystemClock.elapsedRealtime() }
        } finally { looking.unlock() }
    }

    private suspend fun inUseIsSilent(): Boolean = linkReach().let { it != LinkReach.Up && it != LinkReach.Trying }

    /** Whether an environment that isn't in use answers now. */
    private suspend fun answers(slot: HostSlot): Boolean {
        val up = try {
            withCoreOf(slot.prefix) { other ->
                val mine = recordOf(slot, other) ?: return@withCoreOf null
                val link = other.connect(mine.id, ConnectOptions(config.clientName, emptyList(), 15_000uL))
                try { withTimeoutOrNull(8_000) { comesUp(link) } ?: false } finally { link.disconnect() }
            }
        } catch (e: CancellationException) { throw e }
            // (A locked phone, or one with no network to dial on: it doesn't answer, and its entry stays.)
            catch (e: Exception) { if (Entries.troubleOf(e) == EntryTrouble.Gone) null else false }
        return up ?: (slot.environmentId?.let { mayTakeOver(it, false) } == true && takeOver(slot))
    }

    private suspend fun read(c: Connection, gen: Long) = kotlinx.coroutines.supervisorScope {
        val browser = launch { phoneBrowser.readFrom(c) }
        try { readEvents(c, gen) } finally { browser.cancel() }
    }

    private suspend fun readEvents(c: Connection, gen: Long) {
        c.inFront(inView)
        while (gen == generation) {
            val e = try { c.nextEvent() } catch (e: CancellationException) { throw e } catch (e: Exception) { null } ?: break
            if (gen != generation) break
            try { handle(e, gen) } catch (x: CancellationException) { throw x } catch (x: Exception) { Log.w(tag, "an event couldn't be handled: ${x.javaClass.simpleName}") }
        }
    }

    private fun setState(s: ConnectionState) {
        if (s == state) return
        state = s
        if (s != ConnectionState.Connected) {
            voiceConnection = Any()
            calls.controls.value = PhoneControls()
            calls.forgetTerminals()
        }
        if (s != ConnectionState.Connected) synchronized(this) { issuedPrompts = emptySet(); promptRevision++ }
        events.tryEmit(EngineEvent.Connection(s))
    }

    /** The card a view draws: its JSON as the core checked it, its owner as the core read it. */
    private fun cardOf(v: CardView): Card? = Decode.card(v.cardJson(), v.hash(), clean)?.copy(bot = v.bot(), session = v.session())

    /** What the screens are given for a card the core issued: the card, or one that says it arrived damaged. */
    private fun shownOf(v: CardView): Card = cardOf(v) ?: Decode.unreadable(v.id(), v.hash(), v.bot(), v.session())

    /** The link's plain lines into the phone's own log, where they are found the next time it doesn't connect. */
    private fun keepLog() {
        for (line in conn?.takeLog().orEmpty()) Log.i(tag, line)
    }

    /** The engine's answer says what waits: the tray keeps no notification of what is over. */
    private suspend fun heardWaiting(said: PushWaiting?) {
        val host = lock.withLock { hostIndex?.activeId } ?: return
        said?.waits?.let { PhonePush.takeAway(ctx, host, it) }
    }

    private fun handle(e: ConnEvent, gen: Long) {
        if (gen != generation) return
        if (e is ConnEvent.Up || e is ConnEvent.Down || e is ConnEvent.Unpaired || e is ConnEvent.Revoked) keepLog()
        when (e) {
            is ConnEvent.Up -> {
                voiceConnection = Any()
                lastUp = System.currentTimeMillis()
                scope.launch { noteWhichMoss(gen) }
                setState(ConnectionState.Connected)
                firstUp.complete(Unit)
                scope.launch {
                    runCatching { heardWaiting(lock.withLock { conn }?.pushPresence(inFront, false)) }
                    runCatching {
                        PhonePush.gateway()?.token?.addOnSuccessListener { token ->
                            scope.launch { registering.withLock { runCatching { publishCurrent(token) } } }
                        }
                    }
                }
                if (app == PhoneApp.moss) events.tryEmit(EngineEvent.SecretPromptsChanged)
                if (app == PhoneApp.code) scope.launch {
                    val controls = try { calls.phoneFeatures() } catch (e: CancellationException) { throw e } catch (_: Exception) { PhoneControls() }
                    if (gen == generation && state == ConnectionState.Connected) calls.controls.value = controls
                }
                scope.launch { if (gen == generation) { afterUp(); learnEnvironments() } }
            }
            is ConnEvent.Connecting -> if (e.attempt > 0u) setState(ConnectionState.Unreachable(lastUp))
            is ConnEvent.Down, is ConnEvent.Unpaired -> setState(ConnectionState.Unreachable(lastUp))
            is ConnEvent.Revoked -> {
                setState(ConnectionState.Unreachable(lastUp))
                scope.launch {
                    lock.withLock {
                        if (gen != generation) return@launch
                        val idx = hostIndex ?: return@launch
                        idx.activeSlot() ?: return@launch
                    }.let { slot ->
                        // Out as the key that another one replaced, where this app ended before its list said so; a phone that was removed is refused.
                        if (!leaves() && wasReplaced(slot)) return@launch
                    }
                    val (slot, others) = lock.withLock {
                        if (gen != generation) return@launch
                        val idx = hostIndex ?: return@launch
                        val slot = idx.activeSlot() ?: return@launch
                        runCatching { PhonePush.remove(ctx, slot.id, idx.slots.size == 1) }
                        slot to idx.shares(slot.prefix)
                    }
                    // It asked to leave: it is out of them all. Else it is out here, and goes on with another of the person's environments.
                    if (leaves()) leaveAll(slot.prefix) else if (others) { removeHost(slot.id); events.tryEmit(EngineEvent.HostsChanged) }
                }
            }
            is ConnEvent.PendingCards -> {
                val now = e.cards.associateBy { it.id() }
                val gone: List<String>
                val fresh: List<CardView>
                synchronized(this) {
                    gone = issued.keys.filter { it !in now }
                    // New, or the same id and not the same card (another hash, or its environment went or came back): either is shown afresh.
                    fresh = e.cards.filter { v -> CardsAgain.changed(issued[v.id()]?.let(::shownOf), shownOf(v)) }
                    issued.clear(); issued.putAll(now)
                }
                for (id in gone) events.tryEmit(EngineEvent.CardResolved(id))
                for (v in fresh) events.tryEmit(EngineEvent.CardRequested(shownOf(v)))
            }
            is ConnEvent.CardRequested -> {
                synchronized(this) { issued[e.card.id()] = e.card }
                events.tryEmit(EngineEvent.CardRequested(shownOf(e.card)))
            }
            is ConnEvent.CardResolved -> {
                synchronized(this) { issued.remove(e.id) }
                events.tryEmit(EngineEvent.CardResolved(e.id))
            }
            is ConnEvent.BotChanged -> {
                val b = Typed.bot(e.bot)
                remember(b)
                events.tryEmit(EngineEvent.BotChanged(b))
                events.tryEmit(EngineEvent.StatusLine(b.mainSession, if (b.state == BotState.thinking) "${b.name} is thinking" else null))
            }
            is ConnEvent.BotScreenChanged -> events.tryEmit(EngineEvent.BotScreenChanged(e.bot))
            is ConnEvent.ScreenWorkChanged -> events.tryEmit(EngineEvent.ScreenWorkChanged(e.change.worker.phone, e.change.computer, e.change.now?.phone))
            is ConnEvent.BotOrderChanged -> events.tryEmit(EngineEvent.BotOrderChanged(Typed.order(e.order)))
            is ConnEvent.BotSummaryChanged -> events.tryEmit(EngineEvent.BotSummaryChanged(Typed.summary(e.summary)))
            is ConnEvent.BotRemoved -> {
                val main = synchronized(this) {
                    val gone = bots.remove(e.id)
                    gone?.mainSession?.also { s ->
                        sessionKinds.remove(s)
                        sessionModels.remove(s)
                        trackers.remove(s)
                        seqAt.remove(s)
                        followed.stop(s)
                    }
                }
                if (main != null) scope.launch { runCatching { calls.sessionDetach(main) } }
                events.tryEmit(EngineEvent.BotRemoved(e.id))
            }
            is ConnEvent.SessionChanged -> {
                val s = Typed.session(e.session)
                remember(s)
                events.tryEmit(EngineEvent.SessionChanged(s))
                // A coding session's one status line follows its state (a bot's follows the bot's).
                if (s.bot == null) events.tryEmit(EngineEvent.StatusLine(s.id, if (s.motion == SessionMotion.running) "Working" else null))
            }
            is ConnEvent.SessionEvent -> sessionItem(e.item)
            is ConnEvent.NoticeChanged -> events.tryEmit(EngineEvent.NoticesChanged(e.notices.map(Typed::notice), e.gone))
            is ConnEvent.SettingsChanged -> events.tryEmit(EngineEvent.SettingsChanged(e.computer, e.ids))
            is ConnEvent.Notification -> if (e.method == "core.event") {
                val event = Decode.parse(e.paramsJson)
                val type = event["type"].str()
                if (type == "secret_prompts_changed" && app == PhoneApp.moss) {
                    synchronized(this) { issuedPrompts = emptySet(); promptRevision++ }
                    events.tryEmit(EngineEvent.SecretPromptsChanged)
                }
                if (type == "terminal_output" && app == PhoneApp.code) calls.terminalEvent(event)
                if (type == "bot_record_changed" && app == PhoneApp.moss) event["bot"]["id"].str()?.let { events.tryEmit(EngineEvent.BotRecordChanged(it)) }
                if (type == "computer_changed") events.tryEmit(EngineEvent.DirectoryChanged)
                if (type == "session_link" && app == PhoneApp.code) Decode.sessionLink(event)?.let { events.tryEmit(it) }
                if (type?.startsWith("device_") == true) {
                    synchronized(this) { devices = null }
                    // One paired anywhere is an environment here too, and one removed anywhere isn't any more.
                    scope.launch { learnEnvironments() }
                }
                if (type == "activity_changed") Decode.activity(event["activity"], activityKind)?.let {
                    val finished = feedback.activity(it, live = true)
                    events.tryEmit(EngineEvent.Activity(it, activityKind))
                    if (finished) events.tryEmit(EngineEvent.AnswerFinished)
                }
            }
            // Events went past before they were read (the core's queue overflowed): an open conversation reads its page again (the
            // gap before the next record heard is filled), the lists and followed conversations as after a connect, and the cards
            // from the engine's list.
            is ConnEvent.Lagged -> {
                events.tryEmit(EngineEvent.EventsMissed)
                scope.launch { if (gen == generation) { afterUp(); cardsAgain() } }
            }
            is ConnEvent.SessionRemoved -> {
                val wasFollowed = synchronized(this) {
                    sessionKinds.remove(e.id)
                    sessionModels.remove(e.id)
                    trackers.remove(e.id)
                    seqAt.remove(e.id)
                    followed.stop(e.id)
                }
                if (wasFollowed) scope.launch { runCatching { calls.sessionDetach(e.id) } }
                events.tryEmit(EngineEvent.SessionRemoved(e.id))
            }
            is ConnEvent.TamperedCard, is ConnEvent.MessageDropped, is ConnEvent.Closed -> {}
        }
    }

    /** After every connect: follow the open conversations again (replaying what was missed) and re-read the lists. */
    private suspend fun afterUp() {
        try {
            treeName = calls.selfComputerName() ?: treeName
            // A page read again may not hold a reasoning row still streaming: its next event is told whatever it says.
            synchronized(this) { devices = null; thinkingSaid.clear() }
            // Every followed session again, from the last event heard in it, in one pass.
            val follow = synchronized(this) { followed.catchUp() }
            for ((id, last) in follow) runCatching { calls.sessionAttach(id, last) }
            val conn = c()
            for (b in conn.bots()) { val m = Typed.bot(b); remember(m); events.tryEmit(EngineEvent.BotChanged(m)) }
            for (s in conn.botSummaries()) events.tryEmit(EngineEvent.BotSummaryChanged(Typed.summary(s)))
            for (r in conn.sessions()) { val s = Typed.session(r); remember(s); events.tryEmit(EngineEvent.SessionChanged(s)) }
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            Log.w(tag, "re-reading after a connect failed: ${e.javaClass.simpleName}")
        }
        val activeGeneration = generation
        try {
            val rows = calls.botActivity(activityKind)
            if (generation == activeGeneration) rows.forEach {
                feedback.activity(it, live = false)
                events.tryEmit(EngineEvent.Activity(it, activityKind))
            }
        } catch (e: CancellationException) { throw e } catch (_: Exception) { /* Older hosts only have bot state. */ }
        // Its own read: an earlier failure above must not skip it, nor its failure the lists above.
        try {
            events.tryEmit(EngineEvent.NoticesListed(c().notices().notices.map(Typed::notice)))
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            Log.w(tag, "re-reading the notices after a connect failed: ${e.javaClass.simpleName}")
        }
    }

    /** The cards read again from the engine's list ([CardsAgain]): a settled one is resolved on the screens, a new one fetched and drawn. */
    private suspend fun cardsAgain() {
        try {
            val conn = c()
            val listed = io { conn.pendingCardIds() }
            val plan = synchronized(this) { CardsAgain.plan(issued.keys.toList(), listed) }
            for (id in plan.gone) {
                synchronized(this) { issued.remove(id) }
                events.tryEmit(EngineEvent.CardResolved(id))
            }
            for (id in plan.fetch) {
                val v = try { io { conn.fetchCard(id) } } catch (e: CancellationException) { throw e } catch (e: Exception) { continue }
                synchronized(this) { issued[id] = v }
                events.tryEmit(EngineEvent.CardRequested(shownOf(v)))
            }
            // One held already is read again too: its environment may have gone or come back meanwhile.
            for (id in plan.again) {
                val old = synchronized(this) { issued[id] } ?: continue
                val v = try { io { conn.fetchCard(id) } } catch (e: CancellationException) { throw e } catch (e: Exception) { continue }
                if (!CardsAgain.changed(shownOf(old), shownOf(v))) continue
                val still = synchronized(this) { (issued[id] === old).also { if (it) issued[id] = v } }
                if (still) events.tryEmit(EngineEvent.CardRequested(shownOf(v)))
            }
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            Log.w(tag, "re-reading the cards after missed events failed: ${e.javaClass.simpleName}")
        }
    }

    private fun remember(b: Bot) = synchronized(this) { bots[b.id] = b; sessionKinds[b.mainSession] = "bot" }
    private fun remember(s: SessionRow) = synchronized(this) { sessionKinds[s.id] = s.kind; s.model?.let { sessionModels[s.id] = it } }

    private fun isBot(session: String) = synchronized(this) { sessionKinds[session] } == "bot"

    private fun sessionItem(i: SessionItem) {
        synchronized(this) { followed.heard(i.session, i.seq.toLong()) }
        val end = i.kind as? ItemKind.TurnEnded
        if (end != null) {
            events.tryEmit(EngineEvent.StatusLine(i.session, null, i.seq.toLong().takeUnless { i.late }, end.reason == "error"))
            val bot = synchronized(this) { bots.values.firstOrNull { it.mainSession == i.session } }
            if (!i.late && end.reason != "aborted" && (bot != null) == (app == PhoneApp.moss) &&
                feedback.turn(bot?.id ?: i.session, i.session, i.seq.toLong())) events.tryEmit(EngineEvent.AnswerFinished)
        }
        if (!isBot(i.session)) {
            val retry = Typed.retry(i)
            if (retry != null) { synchronized(this) { retried.add(i.session) }; events.tryEmit(EngineEvent.Retrying(i.session, retry)) }
            else if (Typed.answers(i) && synchronized(this) { retried.remove(i.session) }) events.tryEmit(EngineEvent.Retrying(i.session, null))
        }
        (i.kind as? ItemKind.TurnStep)?.let { events.tryEmit(EngineEvent.TurnStep(i.session, it.text, it.told?.let(Typed::told))) }
        (i.kind as? ItemKind.MessageChanged)?.let { events.tryEmit(EngineEvent.Corrected(i.session, "${i.session}#${it.of}", it.text)) }
        (i.kind as? ItemKind.MessageReaction)?.let { events.tryEmit(EngineEvent.Reacted(i.session, "${i.session}#${it.of}", it.byPerson, it.piece, it.emoji)) }
        (i.kind as? ItemKind.ReplyBubble)?.let { events.tryEmit(EngineEvent.ReplyBubble(i.session, it.text, it.first, it.replyTo?.let { r -> Typed.link(r, i.session) })) }
        val changes = observe(i)
        message(i)?.let { if (thinkingChanged(it)) events.tryEmit(EngineEvent.Message(i.session, it)) }
        for (c in changes) events.tryEmit(EngineEvent.Delivered(i.session, "${i.session}#${c.seq}", c.mark))
        if (i.kind is ItemKind.QuestionAsked || i.kind is ItemKind.QuestionResolved) events.tryEmit(EngineEvent.QuestionChanged(i.session))
    }

    /**
     * What each open reasoning row last said (its title and whether it is hidden), by its id: a live block streams many events
     * with the same title, and only a change is told. Forgotten when the block closes; bounded. Any other message is told.
     */
    private val thinkingSaid = LinkedHashMap<String, String>()
    private fun thinkingChanged(m: ChatMessage): Boolean = synchronized(this) {
        val t = m.thinking ?: return@synchronized true
        if (!t.live) { thinkingSaid.remove(m.id); return@synchronized true }
        val said = "${t.hidden}\u0000${t.title ?: ""}"
        if (thinkingSaid[m.id] == said) return@synchronized false
        thinkingSaid.remove(m.id)
        thinkingSaid[m.id] = said
        if (thinkingSaid.size > 64) thinkingSaid.remove(thinkingSaid.keys.first())
        true
    }

    /** The coding sessions whose provider was last heard to be asked again, until anything of an answer comes. */
    private val retried = HashSet<String>()

    /** The marks of each followed conversation's own messages (`DeliveryTracker`). */
    private val trackers = HashMap<String, DeliveryTracker>()
    private fun tracker(session: String): DeliveryTracker = synchronized(this) { trackers.getOrPut(session) { DeliveryTracker(recordTaken = app == PhoneApp.moss) } }

    /** An item's part in the delivery marks: a user message is noted as it arrived; a `turn_started` or `message_delivery` changes the marks. */
    private fun observe(i: SessionItem): List<MarkChange> {
        questions.note(i)
        val t = tracker(i.session)
        synchronized(t) { return Typed.observe(i, t, isBot(i.session)) }
    }

    private fun message(i: SessionItem): ChatMessage? {
        var m = Typed.message(i, isBot(i.session), ::deviceName) ?: return null
        m = tracker(i.session).let { t -> synchronized(t) { Typed.withMark(i, m, t) } }
        if (m.delivery == Delivery.TakenBack) return null
        m = questions.answered(m)
        // A record shown as set aside ([EarlierShown]) has no place in the log to page back from.
        // A live reasoning event borrows the log's newest seq: no place to page back from either.
        if (m.thinking?.live != true && !EarlierShown.isShown(i.seq.toLong())) synchronized(this) { seqAt.getOrPut(i.session) { TreeMap() }.merge(m.at, i.seq.toLong()) { a, b -> minOf(a, b) } }
        return m
    }

    /** Another device's name, for a user message that came from it; `null` for this phone's own. */
    private fun deviceName(id: String): String? {
        val me = runCatching { core?.identity()?.deviceId }.getOrNull()
        if (id == me) return null
        return synchronized(this) { devices }?.firstOrNull { it.id == id }?.name ?: "another device"
    }

    /**
     * Follows a session live, before its page is handed over; at most [FollowSet.MAX_FOLLOWED] at once (the least recently used that the bar does not keep is let go).
     * `newest`: behind its newest page, so from the last event read or heard of it ([FollowSet.since]). Followed from now, what was written while that
     * page was on its way came neither with it nor after it.
     */
    private suspend fun follow(session: String, lastSeq: Long?, newest: Boolean) {
        val (drop, since) = synchronized(this) { followed.follow(session, lastSeq) to if (newest) followed.since(session, lastSeq) else null }
        try { calls.sessionAttach(session, since) } catch (e: CancellationException) { throw e } catch (e: Exception) { Log.w(tag, "following a session failed: ${e.javaClass.simpleName}") }
        for (old in drop) scope.launch { runCatching { calls.sessionDetach(old) } }
    }

    /** A message's time back to the seq the engine pages by (`before` is a seq there, a time on the screens). */
    private fun beforeSeq(session: String?, before: Long?): Long? {
        if (before == null || session == null) return null
        return synchronized(this) { seqAt[session]?.get(before) ?: seqAt[session]?.ceilingEntry(before)?.value }
    }

    /** An engine's page is so many events, whatever they are: read on back until it holds a message, or reaches [back] ([PageReach]). */
    private suspend fun reach(from: Long?, back: Long?, bot: Boolean, page: suspend (Long?) -> com.waifucave.moss.phonecore.MessagePage): com.waifucave.moss.phonecore.MessagePage {
        var session = ""
        val seq = { i: SessionItem -> i.seq.toLong() }
        // A coding session shows its calls and reasoning as well; a bot's conversation has nothing to look at without a message.
        val drawn = { i: SessionItem -> if (bot) Typed.isSaid(i, true) else Typed.message(i, false) { null }.let { it != null && it.quiet != QuietLine.Began } }
        val read = PageReach.read(from, back, seq, { Typed.isSaid(it, bot) }, drawn) { at -> page(at).let { session = it.session; PageReach.Read(it.items, it.hasMore, seq) } }
        return com.waifucave.moss.phonecore.MessagePage(session, read.items, read.hasMore)
    }

    /** `again`: this is the newest page, and that reads it once more: an empty one has no event to follow from, so it is followed from now and read again. */
    private suspend fun page(p: com.waifucave.moss.phonecore.MessagePage, again: (suspend () -> com.waifucave.moss.phonecore.MessagePage)? = null): MessagePage {
        if (again != null && p.items.isEmpty()) {
            follow(p.session, null, newest = false)
            val second = again()
            if (second.items.isNotEmpty()) return page(second, again)
        }
        // The whole page's delivery events first (oldest first), so each message shows its mark as of the page's end.
        for (item in p.items) observe(item)
        var msgs = p.items.mapNotNull { message(it) }
        val missing = msgs.mapNotNull { it.answersQuestion }.filter { id -> !questions.knows(id) && synchronized(this) { id !in lookedFor } }.toMutableSet()
        if (missing.isNotEmpty() && p.hasMore) {
            findQuestions(p.session, p.items.minOfOrNull { it.seq.toLong() }, missing)
            msgs = msgs.map(questions::answered)
        }
        follow(p.session, p.items.lastOrNull()?.seq?.toLong(), newest = again != null && p.items.isNotEmpty())
        val stretch = PageReach.Read(p.items, p.hasMore) { it.seq.toLong() }
        return MessagePage(p.session, msgs, p.hasMore, stretch.low, stretch.high,
            if (app == PhoneApp.code && again != null) Typed.lastFailure(p.items) else null)
    }

    /** Looks back at most two older pages for the questions answered on this page (bounded, never looping). */
    private suspend fun findQuestions(session: String, startBefore: Long?, want: MutableSet<String>) {
        synchronized(this) {
            for (id in want) {
                lookedFor.add(id)
                while (lookedFor.size > 256) lookedFor.remove(lookedFor.first())
            }
        }
        var before = startBefore ?: return
        val conn = runCatching { c() }.getOrNull() ?: return
        repeat(2) {
            if (want.isEmpty()) return
            val older = runCatching { conn.history(session, before, 60u) }.getOrNull() ?: return
            for (item in older.items) {
                questions.note(item)
                (item.kind as? ItemKind.QuestionAsked)?.let { want.remove(it.question.callId) }
            }
            if (!older.hasMore) return
            val low = older.items.minOfOrNull { it.seq.toLong() } ?: return
            if (low >= before) return
            before = low
        }
    }

    // Pairing and hosts

    override suspend fun pairedComputer(): PairedComputer? = io {
        val c = try { connection() } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
            // An entry that can't be opened is still this phone's: the screen says what is wrong with it, and it is put right from there.
            ?: return@io lock.withLock { runCatching { ensureIndexLocked() }.getOrNull()?.let { idx -> idx.activeSlot()?.let { PairedComputer(it.name, it.deviceName, lastUp, id = it.id, shown = idx.shownName(it)) } } }
        val pc = c.computer()
        val (slotId, deviceName, shown) = lock.withLock {
            val idx = ensureIndexLocked()
            val slot = idx.activeSlot()
            Triple(slot?.id ?: HostIndex.DEFAULT_ID, core?.identity()?.name ?: slot?.deviceName ?: config.deviceName, slot?.let { idx.shownName(it, treeName) })
        }
        if (treeName == null) scope.launch { runCatching { treeName = calls.selfComputerName() } }
        (treeName ?: visibleText(pc.name, true)).let { PairedComputer(it, deviceName, lastUp, id = slotId, shown = shown ?: it) }
    }

    override suspend fun hosts(): List<PairedHost> = io {
        val idx = lock.withLock { ensureIndexLocked() }
        idx.slots.map { slot ->
            val active = slot.id == idx.activeId
            PairedHost(
                id = slot.id,
                name = treeName?.takeIf { active } ?: slot.name,
                shown = idx.shownName(slot, if (active) treeName else null),
                deviceName = slot.deviceName,
                lastSeen = if (active) lastUp else null,
                isActive = active,
                joined = idx.shares(slot.prefix),
            )
        }
    }

    /** The engine is up: whether it is a development copy's is kept, for the lists that name it while it is off. */
    private suspend fun noteWhichMoss(gen: Long) {
        val changed = lock.withLock {
            if (gen != generation) return
            val dev = "profile.dev" in (conn ?: return).features()
            val idx = hostIndex ?: return
            val said = idx.said(idx.activeSlot()?.id, dev) ?: return
            hostIndex = said
            withContext(Dispatchers.IO) { runCatching { HostIndex.save(store, said) } }
            true
        }
        if (changed) events.tryEmit(EngineEvent.HostsChanged)
    }

    /** One that can't be opened is taken over again, or said; the one in use stays meanwhile. */
    private suspend fun mustOpen(id: String) {
        val slot = lock.withLock { ensureIndexLocked().takeIf { it.activeId != id || conn == null }?.slots?.firstOrNull { it.id == id } } ?: return
        val why = try { if (lock.withLock { withCoreOf(slot.prefix) { recordOf(slot, it) } } == null) EntryTrouble.Gone else null }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { Entries.troubleOf(e) ?: throw e }
        if (why == null || why == EntryTrouble.Gone && slot.environmentId?.let { mayTakeOver(it, atOnce = true) } == true && takeOver(slot)) return
        Log.i(tag, "link: the entry that was chosen can't be opened")
        throw EntryNotOpened(why)
    }

    override suspend fun selectHost(id: String): PairedComputer = io {
        mustOpen(id)
        val next = lock.withLock {
            val idx = ensureIndexLocked()
            val slot = idx.slots.firstOrNull { it.id == id } ?: throw PairingException(PairingError.unreachable)
            if (idx.activeId == id && core != null && activePrefix == slot.prefix) {
                if (conn == null) {
                    val mine = recordOf(slot, core!!)
                        ?: throw PairingException(PairingError.unreachable)
                    val areas = listOf("approvals", "sessions", "bots", "devices", "computers", "screen", "activity")
                    val c = core!!.connect(mine.id, ConnectOptions(config.clientName, areas, config.callTimeoutMs.toULong()))
                    generation += 1L
                    val gen = generation
                    conn = c
                    reader = scope.launch { read(c, gen) }
                }
                return@io PairedComputer(treeName ?: slot.name, core!!.identity().name, lastUp, id = slot.id, shown = idx.shownName(slot, treeName))
            }
            disconnectActiveLocked()
            clearActiveState()
            val updated = idx.copy(activeId = slot.id)
            hostIndex = updated
            withContext(Dispatchers.IO) { HostIndex.save(store, updated) }
            val opened = openCore(slot.prefix)
            val mine = recordOf(slot, opened)
            if (mine == null) {
                runCatching { opened.shutdown() }
                opened.destroy()
                throw PairingException(PairingError.unreachable)
            }
            core = opened
            activePrefix = slot.prefix
            val areas = listOf("approvals", "sessions", "bots", "devices", "computers", "screen", "activity")
            val c = opened.connect(mine.id, ConnectOptions(config.clientName, areas, config.callTimeoutMs.toULong()))
            generation += 1L
            val gen = generation
            conn = c
            reader = scope.launch { read(c, gen) }
            PairedComputer(slot.name, opened.identity().name, lastUp, id = slot.id, shown = updated.shownName(slot))
        }
        events.tryEmit(EngineEvent.HostChanged(next))
        events.tryEmit(EngineEvent.Connection(state))
        next
    }

    override suspend fun removeHost(id: String): PairedComputer? = io {
        // Nothing of an environment that leaves this phone stays, and nothing goes on coming.
        withContext(Dispatchers.Main.immediate) { com.waifucave.moss.phone.vm.Fetches.shared.stopAll() }
        java.io.File(ctx.cacheDir, "reply-files").deleteRecursively()
        var emittedChanged = false
        var activeAfter: PairedComputer? = null
        lock.withLock {
            val idx = ensureIndexLocked()
            val removed = idx.slots.firstOrNull { it.id == id } ?: return@withLock
            removed.environmentId?.let { runCatching { outgoing.withdraw(it) } }
            val remaining = idx.slots.filter { it.id != id }
            val wasActive = idx.activeId == id
            runCatching { PhonePush.remove(ctx, id, remaining.isEmpty()) }
            if (wasActive) withTimeoutOrNull(2_000) { runCatching { conn?.pushPresence(false, true) } }

            // Another entry stands in the same store: only this environment's record goes. (The core forgets it by itself when it is out.)
            val shared = remaining.any { it.prefix == removed.prefix }
            suspend fun forget(c: PhoneCore) { recordOf(removed, c)?.let { mine -> withContext(Dispatchers.IO) { runCatching { c.forgetComputer(mine.id) } } } }
            if (!wasActive) {
                if (shared) runCatching { withCoreOf(removed.prefix) { forget(it) } } else withContext(Dispatchers.IO) { store.deletePrefix(removed.prefix) }
                val updated = idx.copy(slots = remaining)
                hostIndex = updated
                // Its keys are gone: nothing from here on may make the removal count as not done.
                withContext(Dispatchers.IO) { runCatching { HostIndex.save(store, updated) } }
                activeAfter = null
                return@withLock
            }

            // Active host removed: cancel open pairings, forget computers, disconnect, clear active state.
            val open = synchronized(this@CoreEngineClient) { pairings.values.toList().also { pairings.clear() } }
            for (p in open) {
                runCatching { p.pairing.reject() }
                runCatching { p.core.shutdown() }
                p.core.destroy()
            }
            core?.let { c ->
                if (shared) forget(c) else withContext(Dispatchers.IO) { runCatching { c.pairedComputers().forEach { pc -> c.forgetComputer(pc.id) } } }
            }
            disconnectActiveLocked()
            clearActiveState()
            emittedChanged = true

            if (remaining.isEmpty()) {
                hostIndex = HostIndex()
                withContext(Dispatchers.IO) { store.wipe() }
                PrefsPinStore.clearAll(ctx)
                PrefsBarStore.clearEveryHost(ctx)
                activeAfter = null
                return@withLock
            }

            if (!shared) withContext(Dispatchers.IO) { store.deletePrefix(removed.prefix) }
            val nextSlot = remaining.firstOrNull { it.prefix == removed.prefix } ?: remaining.first()
            val updated = HostIndex(remaining, nextSlot.id)
            hostIndex = updated
            // Its keys are gone and another is in use: nothing from here on may make the removal count as not done.
            withContext(Dispatchers.IO) { runCatching { HostIndex.save(store, updated) } }
            val opened = runCatching { openCore(nextSlot.prefix) }.getOrNull()
            val mine = opened?.let { o -> runCatching { recordOf(nextSlot, o) }.getOrNull() }
            if (opened != null && mine != null) {
                core = opened
                activePrefix = nextSlot.prefix
                val areas = listOf("approvals", "sessions", "bots", "devices", "computers", "screen", "activity")
                // Not reached now is asked again by whoever next needs the link ([connection]).
                val c = try { opened.connect(mine.id, ConnectOptions(config.clientName, areas, config.callTimeoutMs.toULong())) }
                    catch (x: CancellationException) { throw x } catch (x: Exception) { null }
                if (c != null) {
                    generation += 1L
                    val gen = generation
                    conn = c
                    reader = scope.launch { read(c, gen) }
                }
                activeAfter = PairedComputer(visibleText(mine.name, true), opened.identity().name, lastUp, id = nextSlot.id)
            } else {
                opened?.let { runCatching { it.shutdown() }; it.destroy() }
                activeAfter = null
            }
        }
        // Only now that it is gone: a removal that failed keeps what the person set for it.
        PrefsPinStore.clear(ctx, id)
        PrefsBarStore.clear(ctx, id)
        if (emittedChanged) {
            events.tryEmit(EngineEvent.HostChanged(activeAfter))
            activeAfter
        } else {
            pairedComputer()
        }
    }

    private fun pairingError(e: Exception): PairingException = PairingException(
        when (e) {
            is CoreException.Invalid -> PairingError.unreadableCode
            // It answered: "can't reach" would send the person looking elsewhere.
            is CoreException.Refused -> {
                val r = e.reason.lowercase()
                when {
                    r == "the environment declined pairing" -> PairingError.computerDeclined
                    r == "the environment cancelled pairing" -> PairingError.cancelledThere
                    r == "the words don't match" -> PairingError.wordsDoNotMatch
                    else -> PairingError.expired
                }
            }
            else -> PairingError.unreachable
        },
    )

    // The person's environments, one group

    /** When the person last asked that this phone leave its devices; the environment asks with a card, and ends the link once that is settled. */
    @Volatile private var leftAt = 0L
    private fun leaves() = leftAt > 0 && System.currentTimeMillis() - leftAt < 15 * 60_000

    private var learning = false
    private var learnsAgain = false
    /** What was said of this phone's keys: a store and the environment it was said to. */
    private val saidSame = HashSet<Pair<String, String>>()

    /**
     * Paired with one environment, the phone has them all: each that belongs is an entry beside the one asked, in the same store, and one that is out
     * goes. An older MOSS has no such list, and everything stays as it is.
     */
    private suspend fun learnEnvironments() {
        synchronized(this) { if (learning) { learnsAgain = true; return }; learning = true; learnsAgain = false }
        try {
            while (true) {
                val (link, prefix) = lock.withLock { (conn ?: return) to activePrefix }
                runCatching { link.sayReplaced() }
                val now = try { link.readEnvironments() } catch (_: CoreException) { return }
                take(now, prefix)
                // Should the other app's entry break, it is paired again with this, in place of the key it has there.
                now.otherApp?.let { other -> lock.withLock { runCatching { link.computer().id.let { core?.takeIf { activePrefix == prefix }?.sharePhonePairingAgain(it, other, outgoing.storage(it)) } } } }
                saySamePhone(now, link, prefix)
                synchronized(this) { if (!learnsAgain) return; learnsAgain = false }
            }
        } finally { synchronized(this) { learning = false } }
    }

    private suspend fun take(now: GroupChange, prefix: String) {
        if (now.selfOut) {
            hostIndex?.activeSlot()?.takeIf { it.prefix == prefix }?.let { if (wasReplaced(it)) return }
            return leaveAll(prefix)
        }
        val mine = now.environments.filter { it.app == coreApp }.map { it.id to visibleText(it.name, true) }
        val learned = lock.withLock {
            val was = hostIndex ?: return
            was.learned(prefix, mine, core?.identity()?.name ?: config.deviceName) { UUID.randomUUID().toString() }.also { l ->
                if (l.index != was) {
                    hostIndex = l.index
                    withContext(Dispatchers.IO) { runCatching { HostIndex.save(store, l.index) } }
                }
            }
        }
        for (gone in learned.gone) removeHost(gone.id)
        if (learned.changed) events.tryEmit(EngineEvent.HostsChanged)
    }

    /** This phone is out, or leaves: every environment of that one pairing goes, the one on the screen last. */
    private suspend fun leaveAll(prefix: String) {
        val (slots, active) = lock.withLock { val idx = ensureIndexLocked(); idx.slots.filter { it.prefix == prefix } to idx.activeSlot()?.id }
        for (slot in slots.sortedBy { it.id == active }) removeHost(slot.id)
        if (slots.isNotEmpty()) events.tryEmit(EngineEvent.HostsChanged)
    }

    /** Environments paired one by one before they were one group each know this phone by another key: it says itself that they are one phone. */
    private suspend fun saySamePhone(now: GroupChange, link: Connection, prefix: String) {
        val asked = link.computer().id
        val (first, others) = lock.withLock {
            val c = core?.takeIf { activePrefix == prefix } ?: return
            val ids = now.environments.map { it.id }.toSet()
            c.identity().deviceId to hostIndex?.slots.orEmpty().filter { it.prefix != prefix && it.environmentId in ids }.map { it.prefix }.toSortedSet()
        }
        for (other in others) {
            if ((other to asked) in saidSame) continue
            val said = runCatching { withCoreOf(other) { it.samePhone(asked, first) } }.getOrNull() ?: continue
            if (runCatching { link.saySamePhone(said) }.getOrDefault(false)) saidSame.add(other to asked)
        }
    }

    /** Issue a new grant only for this environment. The engine still enforces a single sibling. */
    private fun sharePairing(current: PhoneCore, id: String) {
        current.sharePhonePairing(id, outgoing.storage(id))
    }

    suspend fun shareActivePairing() = io {
        lock.withLock {
            val current = core ?: throw PairingException(PairingError.unreachable)
            val host = ensureIndexLocked().activeSlot()?.let { recordOf(it, current) } ?: throw PairingException(PairingError.unreachable)
            sharePairing(current, host.id)
        }
    }

    /** Every environment gets its own private slot. Keep an existing active selection and
     * check the actual records of legacy slots before attempting to add anything. */
    override suspend fun joinSharedEnvironments(): Unit = withContext(Dispatchers.IO + NonCancellable) {
        val invited = runCatching { invitations.environments() }.getOrNull().orEmpty()
        if (invited.isEmpty()) return@withContext
        lock.withLock {
            if (synchronized(this@CoreEngineClient) { pairings.isNotEmpty() }) return@withLock
            var idx = ensureIndexLocked()
            val known = idx.slots.mapNotNull { it.environmentId }.toMutableSet()
            for (slot in idx.slots.filter { it.environmentId == null }) {
                val existing = openCore(slot.prefix)
                try { known.addAll(existing.pairedComputers().map { it.id }) }
                finally { existing.shutdown(); existing.destroy() }
            }
            for (id in invited.distinct().sorted()) {
                if (id in known) continue
                val prefix = unlisted(id) ?: HostIndex.prefixFor("shared-$id")
                val opened = openCore(prefix)
                try {
                    val record = opened.pairedComputers().firstOrNull { it.id == id && it.app == coreApp }
                        ?: opened.joinPhonePairing(id, coreApp, invitations.storage(id))
                    if (record.id != id || record.app != coreApp) continue
                    val slot = HostSlot(UUID.randomUUID().toString(), prefix, visibleText(record.name, true), opened.identity().name, id)
                    val updated = HostIndex(idx.slots + slot, idx.activeId ?: slot.id)
                    HostIndex.save(store, updated)
                    hostIndex = updated
                    idx = updated
                    known.add(id)
                } catch (_: Exception) {
                    // A missing, refused or stale invitation must never replace a saved pairing.
                    if (runCatching { opened.pairedComputers().isEmpty() }.getOrDefault(false)) store.deletePrefix(prefix)
                } finally {
                    opened.shutdown()
                    opened.destroy()
                }
            }
        }
    }

    override suspend fun beginPairing(code: String): PairingProposal = io {
        // The core reads the code and refuses anything that isn't a pairing QR (`Invalid` -> unreadable). A code that isn't
        // even shaped like one (`<name>:<version>:<base64url>`) is refused here, before any core exists, so nothing is written.
        val qr = code.trim()
        if (!ReadBack.looksLikePairingCode(qr)) throw PairingException(PairingError.unreadableCode)
        when (val known = known(qr)) {
            is Known.Reached -> throw AlreadyPairedException(known.host)
            is Known.Silent -> pairAgain(qr, known.slot)?.let { return@io it }
            Known.No -> {}
        }
        // Allocate a fresh prefixed slot when adding another host (or the legacy unprefixed slot when unpaired),
        // never disturbing the currently active host while pairing is in progress.
        val (slotId, prefix, wasEmpty) = lock.withLock {
            val idx = ensureIndexLocked()
            if (idx.slots.isEmpty()) {
                val empty = core == null && withContext(Dispatchers.IO) { store.itemCount() } == 0
                Triple(HostIndex.DEFAULT_ID, "", empty)
            } else {
                val nextId = UUID.randomUUID().toString()
                Triple(nextId, HostIndex.prefixFor(nextId), false)
            }
        }
        val pairingCore = openCore(prefix)
        val pairing = try {
            pairingCore.beginPairing(qr, coreApp)
        } catch (e: CancellationException) {
            cleanupFailedPairing(pairingCore, prefix, wasEmpty)
            throw e
        } catch (e: Exception) {
            cleanupFailedPairing(pairingCore, prefix, wasEmpty)
            throw pairingError(e)
        }
        val id = UUID.randomUUID().toString()
        synchronized(this@CoreEngineClient) { pairings[id] = PendingPairing(pairing, pairingCore, slotId, prefix, wasEmpty) }
        PairingProposal(id, visibleText(pairing.computerName(), true), pairing.words())
    }

    /** An environment whose link didn't come up is paired by the key this phone has there, so that it stays the device it is. Null when the environment
     *  doesn't take that key (it is out, or its MOSS is older): a new one is made then. */
    private suspend fun pairAgain(qr: String, slot: HostSlot): PairingProposal? {
        val own = lock.withLock { core?.takeIf { activePrefix == slot.prefix } } ?: openCore(slot.prefix)
        val pairing = try { own.pairAgain(qr, coreApp) } catch (e: Exception) {
            endKept(own)
            if (e is CoreException.Refused) return null
            throw if (e is CancellationException) e else pairingError(e)
        }
        val id = UUID.randomUUID().toString()
        synchronized(this@CoreEngineClient) { pairings[id] = PendingPairing(pairing, own, slot.id, slot.prefix, wasEmpty = false, kept = true) }
        return PairingProposal(id, visibleText(pairing.computerName(), true), pairing.words())
    }

    /** Ends a core opened for a pairing by an entry's own key; the one the link on the screen uses goes on. */
    private suspend fun endKept(own: PhoneCore) = withContext(NonCancellable) {
        if (lock.withLock { core !== own }) { runCatching { own.shutdown() }; own.destroy() }
    }

    /** Nothing came of a pairing: what it made goes, and what the phone had stays. */
    private suspend fun drop(p: PendingPairing) = if (p.kept) endKept(p.core) else cleanupFailedPairing(p.core, p.prefix, p.wasEmpty)

    /** What a code's environment is to this phone: one it reached with the pairing it has, at the place the code says; one it has and got no answer from; or
     *  none it can use (never paired here, or that pairing no longer works there). */
    private sealed interface Known {
        class Reached(val host: PairedComputer) : Known
        class Silent(val slot: HostSlot) : Known
        data object No : Known
    }

    private suspend fun known(qr: String): Known {
        val id = runCatching { environmentOfCode(qr) }.getOrNull() ?: return Known.No
        val (slot, active) = lock.withLock {
            val idx = ensureIndexLocked()
            val slot = idx.slots.lastOrNull { it.environmentId == id } ?: return Known.No
            if (idx.activeId == slot.id) {
                if (conn?.state() != LinkState.UP) {
                    // The place the code says, then the link opened again from there.
                    disconnectActiveLocked()
                    if (!takePlace(qr, slot)) return Known.No
                }
            } else if (!takePlace(qr, slot)) return Known.No
            slot to (idx.activeId == slot.id)
        }
        val up = if (active) connection().let { if (it == null) false else comesUp(it) } else {
            withCoreOf(slot.prefix) { other ->
                val mine = recordOf(slot, other) ?: return@withCoreOf false
                val link = other.connect(mine.id, ConnectOptions(config.clientName, emptyList(), 15_000uL))
                try { comesUp(link) } finally { link.disconnect() }
            }
        }
        return when (up) { true -> Known.Reached(selectHost(slot.id)); false -> Known.No; null -> Known.Silent(slot) }
    }

    private suspend fun takePlace(qr: String, slot: HostSlot): Boolean =
        withCoreOf(slot.prefix) { c -> runCatching { c.pairedByCode(qr) }.getOrNull() != null }

    /** Whether a link comes up; it stops waiting when the environment answers that it doesn't know it. Null: no answer. */
    private suspend fun comesUp(link: Connection): Boolean? {
        repeat(100) {
            when (link.state()) {
                LinkState.UP -> return true
                LinkState.UNPAIRED, LinkState.REVOKED, LinkState.CLOSED -> return false
                else -> kotlinx.coroutines.delay(200)
            }
        }
        return null
    }

    /** Cleans up keys made for a pairing attempt that failed or was cancelled, leaving any existing host untouched. */
    private suspend fun cleanupFailedPairing(pairingCore: PhoneCore, prefix: String, wasEmpty: Boolean) = withContext(NonCancellable) {
        runCatching { pairingCore.shutdown() }
        pairingCore.destroy()
        lock.withLock {
            if (wasEmpty && (hostIndex == null || hostIndex!!.slots.isEmpty()) && conn == null) {
                store.wipe()
            } else {
                withContext(Dispatchers.IO) { store.deletePrefix(prefix) }
            }
        }
    }

    override suspend fun confirmPairing(proposal: PairingProposal): PairedComputer = withContext(Dispatchers.IO + NonCancellable) {
        val pending = synchronized(this@CoreEngineClient) { pairings.remove(proposal.pairingId)?.also { asking[proposal.pairingId] = it } } ?: throw PairingException(PairingError.expired)
        try {
            try { pending.pairing.confirm() } finally { synchronized(this@CoreEngineClient) { asking.remove(proposal.pairingId) } }
        } catch (e: CancellationException) {
            drop(pending)
            throw e
        } catch (e: Exception) {
            drop(pending)
            if (e is CoreException.Offline || e is CoreException.Timeout) throw PairingException(PairingError.connectionLost)
            throw pairingError(e)
        }
        val mine = withContext(Dispatchers.IO) { pending.core.pairedComputers() }.filter { it.app == coreApp }.maxByOrNull { it.pairedAt }
        if (mine == null) {
            drop(pending)
            throw PairingException(PairingError.unreachable)
        }
        val next = lock.withLock {
            val idx = ensureIndexLocked()
            disconnectActiveLocked(keeping = pending.core)
            clearActiveState()
            core = pending.core
            activePrefix = pending.prefix
            val name = visibleText(mine.name, true)
            val deviceName = pending.core.identity().name
            val (updated, earlier) = idx.withPairing(HostSlot(pending.slotId, pending.prefix, name, deviceName, mine.id))
            val slot = updated.slots.last()
            hostIndex = updated
            withContext(Dispatchers.IO) {
                HostIndex.save(store, updated)
                for (old in earlier) {
                    // Before it goes, the earlier key says that the new one takes its place there, so that the person sees one phone.
                    runCatching {
                        val had = openCore(old.prefix)
                        try { pending.core.keepReplaced(mine.id, had.replacedBy(mine.id, pending.core.identity().deviceId)) } finally { had.shutdown(); had.destroy() }
                    }
                    runCatching { store.deletePrefix(old.prefix) }
                }
            }
            val areas = listOf("approvals", "sessions", "bots", "devices", "computers", "screen", "activity")
            runCatching { sharePairing(pending.core, mine.id) }
            val c = pending.core.connect(mine.id, ConnectOptions(config.clientName, areas, config.callTimeoutMs.toULong()))
            generation += 1L
            val gen = generation
            conn = c
            reader = scope.launch { read(c, gen) }
            PairedComputer(slot.name, deviceName, lastUp, id = slot.id, shown = updated.shownName(slot))
        }
        events.tryEmit(EngineEvent.HostChanged(next))
        next
    }

    override suspend fun cancelPairing(proposal: PairingProposal): Unit = io {
        val pending = synchronized(this@CoreEngineClient) { pairings.remove(proposal.pairingId) }
        if (pending == null) {
            // Its environment is being asked: it is told, and `confirmPairing` ends (paired, when the yes there came first).
            synchronized(this@CoreEngineClient) { asking[proposal.pairingId] }?.let { runCatching { it.pairing.reject() } }
            return@io
        }
        runCatching { pending.pairing.reject() }
        drop(pending)
    }

    // Bots

    override suspend fun searchPage(bot: String, cursor: Long?): Pair<List<ChatMessage>, Long?> = io {
        val page = c().conversation(bot, cursor, 60u)
        val next = page.items.map { it.seq.toLong() }.filter { it >= 0 && !EarlierShown.isShown(it) }.minOrNull()
        page.items.forEach(questions::note)
        page.items.mapNotNull { Typed.message(it, true, ::deviceName)?.let(questions::answered) } to next?.takeIf { page.hasMore }
    }

    override suspend fun routines(bot: String): RoutineListing = io { calls.routines(bot) }
    override suspend fun memory(bot: String): List<BotMemoryFile> = io { calls.memory(bot) }
    override suspend fun memoryText(bot: String, path: String): String = io { calls.memoryText(bot, path) }
    override fun sessionActivity(): List<BotActivity> = if (app == PhoneApp.code) feedback.snapshot() else emptyList()
    override suspend fun botActivity(): List<BotActivity> = io { calls.botActivity() }
    override suspend fun bots(): List<Bot> = io { c().bots().map { Typed.bot(it).also(::remember) } }
    override suspend fun botSummaries(): List<BotSummary> = io { c().botSummaries().map(Typed::summary) }

    override suspend fun conversation(bot: String, before: Long?, limit: Int): MessagePage = conversation(bot, before, limit, null, null)
    override suspend fun conversation(bot: String, before: Long?, limit: Int, from: Long?, back: Long?): MessagePage = io {
        val main = synchronized(this) { bots[bot]?.mainSession }
        main?.let { synchronized(this) { sessionKinds[it] = "bot" } }
        val read = suspend { reach(if (before == null) null else from ?: beforeSeq(main, before), back, bot = true) { at -> c().conversation(bot, at, limit.coerceIn(1, 500).toUInt()) } }
        val p = read()
        synchronized(this) { sessionKinds[p.session] = "bot" }
        page(p, if (before == null) read else null)
    }

    override suspend fun botOrder(): BotOrder? = io { c().botOrder()?.let(Typed::order) }
    override suspend fun setBotOrder(order: BotOrder): BotOrder? = io { c().setBotOrder(com.waifucave.moss.phonecore.BotOrder(order.pinned, order.others))?.let(Typed::order) }
    override suspend fun markRead(bot: String): Unit = io { c().markRead(bot, System.currentTimeMillis()) }
    override suspend fun markSeen(session: String, upTo: Long): Unit = io { c().sessionSeen(session, upTo) }

    override suspend fun notices(): List<EngineNotice> = io { c().notices().notices.map(Typed::notice) }
    override suspend fun noticesSeen(id: String?): Unit = io { c().noticesSeen(id); Unit }
    override suspend fun noticesDismiss(id: String?): Unit = io { editing { c().noticesDismiss(id) }; Unit }

    // The one settings list (`settings.list`, `settings.choices`, `settings.set`)

    private suspend fun <T> settingsMapped(body: suspend () -> T): T = try {
        body()
    } catch (e: CoreException.Rpc) {
        if (e.code == -32601L || e.code == -32010L) throw SettingsNotOffered()
        if (e.code != -32603L && e.code != -32700L) throw SettingsRefused(e.computersWords)
        throw e
    }

    override suspend fun settingsList(computer: String?): List<SettingsComputerList> = io {
        val conn = c()
        if (conn.state() == LinkState.UP && "settings.list" !in conn.features()) throw SettingsNotOffered()
        settingsMapped { conn.settingsList(computer).map(Typed::settingsComputerList) }
    }

    override suspend fun settingsLook(): List<SettingsComputerList> = io {
        val conn = c()
        if (conn.state() == LinkState.UP && "settings.list" !in conn.features()) throw SettingsNotOffered()
        settingsMapped { conn.settingsLook().map(Typed::settingsComputerList) }
    }

    override suspend fun ownSettings(): SettingsComputerList? = io {
        val conn = c()
        if (conn.state() == LinkState.UP && "settings.list" !in conn.features()) throw SettingsNotOffered()
        settingsMapped { ownList(conn) }
    }

    /** What the environment of a link calls itself, once its list said so. */
    @Volatile private var ownName: Pair<Connection, String>? = null
    /** Its list alone: asked for by its name, and by none where that isn't known or isn't its name any more. */
    private suspend fun ownList(link: Connection): SettingsComputerList? {
        suspend fun read(name: String?) = link.settingsList(name).map(Typed::settingsComputerList).firstOrNull { it.isSelf }
        val name = ownName?.takeIf { it.first === link }?.second
        if (name != null) try { read(name)?.let { return it } } catch (e: CoreException.Rpc) { /* It was given another name. */ }
        return read(null)?.also { ownName = link to it.computer }
    }

    override suspend fun settingsChoices(computer: String, list: String): SettingChoices = io {
        val conn = c()
        if (conn.state() == LinkState.UP && "settings.list" !in conn.features()) throw SettingsNotOffered()
        settingsMapped { conn.settingsChoices(computer, list).let { SettingChoices(it.choices.map(Typed::settingChoice), it.more) } }
    }

    override suspend fun settingsSet(computer: String, id: String, value: SettingValue, confirmed: Boolean): SettingsEntry = io {
        val conn = c()
        if (conn.state() == LinkState.UP && "settings.list" !in conn.features()) throw SettingsNotOffered()
        settingsMapped { Typed.settingsEntry(conn.settingsSet(computer, id, Typed.coreSettingValue(value), confirmed)) }
    }

    override suspend fun environmentVersion(): String? = lock.withLock { conn?.serverVersion() }

    // Settings' own pages (`HostCalls`): the core's plain call, the answer read by the request itself.
    override suspend fun <T> host(request: HostRequest<T>): T = io {
        val link = c()
        if (request.method == "device.leave") leftAt = System.currentTimeMillis()
        val json = try { settingsMapped { link.call(request.method, request.params.toString()) } }
        catch (_: SettingsNotOffered) { throw HostSettingsNotOffered() }
        catch (e: SettingsRefused) { if ("may not call" in e.words) throw HostSettingsNotOffered() else throw e }
        check(conn === link)
        request.answer(json, clean)
    }

    // A typed value goes once over the link that is up now: never a dial, never a second try, and a failure repeats nothing.
    override suspend fun saveSecret(name: String, purpose: String, value: String): Unit = io {
        val link = lock.withLock { conn?.takeIf { app == PhoneApp.moss && it.state() == LinkState.UP } } ?: throw NotSaved()
        try { link.secretSave(name, purpose, value) } catch (e: CancellationException) { throw e } catch (_: Exception) { throw NotSaved() }
    }
    override suspend fun saveSettingKey(computer: String, id: String, value: String?): SettingsEntry = io {
        val link = lock.withLock { conn?.takeIf { it.state() == LinkState.UP } } ?: throw NotSaved()
        if ("settings.secret" !in link.features()) throw KeyNeedsUpdate()
        try { Typed.settingsEntry(link.settingsSecret(computer, id, value)) } catch (e: CancellationException) { throw e } catch (_: Exception) { throw NotSaved() }
    }
    override suspend fun saveProviderKey(plugin: String, index: Int, key: String): Boolean = io {
        val link = lock.withLock { conn?.takeIf { it.state() == LinkState.UP } } ?: throw NotSaved()
        try { link.providerKey(plugin, index.toUInt(), key) } catch (e: CancellationException) { throw e } catch (_: Exception) { throw NotSaved() }
    }
    override suspend fun useSavedKey(plugin: String, index: Int): Unit = io {
        val link = lock.withLock { conn?.takeIf { it.state() == LinkState.UP } } ?: throw NotSaved()
        try { link.providerBrowser(plugin, index.toUInt()); Unit } catch (e: CancellationException) { throw e } catch (_: Exception) { throw NotSaved() }
    }

    // Sessions

    override suspend fun pendingSecrets(): List<SecretPrompt> = io {
        if (app != PhoneApp.moss) return@io emptyList()
        // (Nobody to ask isn't the same as nothing waiting.)
        val link = lock.withLock { conn?.takeIf { it.state() == LinkState.UP } } ?: throw IllegalStateException("not connected")
        val gen = generation
        val ticket = synchronized(this) { ++promptRevision }
        val prompts = link.secretPending().map { SecretPrompt(it.request, it.bot, it.name, it.purpose, it.replacing, gen) }
        lock.withLock {
            synchronized(this) {
                check(ticket == promptRevision && gen == generation && conn === link)
                issuedPrompts = prompts.toSet()
            }
        }
        prompts
    }

    // Consume a request issued to this link. The typed core call never dials or replays.
    override suspend fun refuseSecret(prompt: SecretPrompt) = answerSecret(prompt, null)
    override suspend fun submitSecret(prompt: SecretPrompt, value: String) = answerSecret(prompt, value)
    private suspend fun answerSecret(prompt: SecretPrompt, value: String?): Boolean = io {
        require(app == PhoneApp.moss && (value == null || value.length in 1..8192))
        val link = lock.withLock {
            val current = checkNotNull(conn)
            check(generation == prompt.generation && current.state() == LinkState.UP)
            synchronized(this) {
                check(prompt in issuedPrompts)
                issuedPrompts = issuedPrompts - prompt
                promptRevision++
            }
            current
        }
        try { if (value == null) link.secretRefuse(prompt.request) else link.secretSubmit(prompt.request, value) }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) { throw IllegalStateException("Private entry unavailable") }
    }

    private suspend fun <T> editing(work: suspend () -> T): T = try {
        work()
    } catch (e: CoreException.Rpc) {
        if (e.code == -32603L || e.code == -32700L || e.computersWords.isBlank()) throw e
        throw EnvironmentRefused(visibleText(e.computersWords, true))
    } catch (e: EngineRpcError) {
        if (e.code == -32603L || e.code == -32700L || e.words.isBlank()) throw e
        throw EnvironmentRefused(visibleText(e.words, true))
    }

    override suspend fun organizeSession(id: String, edit: SessionEdit) = io { editing { calls.organizeSession(id, edit) } }
    override suspend fun deleteCodingSession(id: String, confirmed: Boolean): List<String> = io {
        check(app == PhoneApp.code && confirmed)
        try { c().deleteCodingSession(id, confirmed) }
        catch (e: CoreException.Rpc) {
            if (e.code != -32603L && e.computersWords.isNotBlank()) throw EnvironmentRefused(visibleText(e.computersWords, true))
            throw e
        }
    }
    override suspend fun sessionOptions(id: String) = io { calls.sessionOptions(id) }
    override suspend fun setSessionOption(id: String, change: SessionOption) = io { editing { calls.setSessionOption(id, change) } }
    override suspend fun sessionChanges(id: String) = io { calls.sessionChanges(id) }
    override suspend fun work(id: String) = io { calls.work(id) }
    override suspend fun taskPrint(id: String, task: String) = io { calls.taskPrint(id, task) }
    override suspend fun taskSteps(id: String, task: String) = io { calls.taskSteps(id, task) }
    override suspend fun labels(id: String, of: List<String>, make: Boolean) = io { calls.labels(id, of, make) }
    override suspend fun stopTask(id: String, task: String?) = io { calls.stopTask(id, task) }
    override suspend fun clearTasks(id: String) = io { calls.clearTasks(id) }
    override suspend fun putAway(id: String, card: String) = io { calls.putAway(id, card) }
    override suspend fun answerProposal(id: String, proposal: String, start: Boolean) = io { calls.answerProposal(id, proposal, start) }
    override suspend fun outputs(id: String) = io { calls.outputs(id) }
    override suspend fun pins(id: String) = io { calls.pins(id) }
    override suspend fun pin(id: String, seq: Long, on: Boolean) = io { calls.pin(id, seq, on) }
    override suspend fun sessionFiles(id: String, path: String, offset: Long) = io { calls.sessionFiles(id, path, offset) }
    override suspend fun saveSessionFile(id: String, path: String, bytes: ByteArray, was: FileStamp?) = io { calls.saveFile(id, path, bytes, was) }
    override suspend fun codeDirectory(): CodeDirectory = io { calls.codeDirectory() }
    private suspend fun <T> moving(call: suspend () -> T): T = try { call() } catch (e: EngineRpcError) {
        if (e.code == -32601L || e.code == -32010L || (e.code == -32001L && "may not call" in e.words)) throw EnvironmentRefused("Update MOSS on your environment to move it from here.")
        throw if (e.words.isBlank()) e else EnvironmentRefused(e.words)
    }
    override suspend fun moveStand(session: String): MoveStand? = io { moving { calls.moveStand(session) } }
    override suspend fun move(session: String, act: MoveAct): String? = io { moving { calls.move(session, act) } }
    override suspend fun sessions(): List<SessionRow> = io { c().sessions().map { Typed.session(it).also(::remember) } }
    override suspend fun history(session: String, before: Long?, limit: Int): MessagePage = history(session, before, limit, null, null)
    override suspend fun history(session: String, before: Long?, limit: Int, from: Long?, back: Long?): MessagePage =
        io {
            val read = suspend { reach(if (before == null) null else from ?: beforeSeq(session, before), back, isBot(session)) { at -> c().history(session, at, limit.coerceIn(1, 500).toUInt()) } }
            page(read(), if (before == null) read else null)
        }

    private suspend fun sending(call: suspend () -> Unit) = io {
        try { call() } catch (e: CoreException.Rpc) {
            if (e.computersWords == EnvironmentRefused.ARCHIVED_SESSION) throw EnvironmentRefused(e.computersWords)
            throw e
        }
    }

    override suspend fun send(session: String, text: String, clientMessageId: String, images: List<String>, files: List<String>): Unit = sending {
        // Signed by the core with this phone's answer key. The same client id makes a resend the same message, so a retry
        // after a timeout (which doesn't mean the computer didn't get it) is never a second message.
        c().sendMessage(session, ReadBack.withTokens(text, images.size, files.size), clientMessageId, images, files)
    }

    override suspend fun send(session: String, text: String, clientMessageId: String, images: List<String>, files: List<String>, replyTo: String?, on: HeldBubble?): Unit = sending {
        if (replyTo == null) send(session, text, clientMessageId, images, files)
        else c().sendReply(session, ReadBack.withTokens(text, images.size, files.size), clientMessageId, images, files, replyTo, on?.let { com.waifucave.moss.phonecore.HeldBubble(it.piece, it.words) })
    }
    override suspend fun react(session: String, message: String, piece: String, emoji: String?, words: String): Unit = io { offered { c().react(session, message, piece, emoji, words) } }
    override suspend fun openPage(session: String, call: String): ConnectorPage = io { offered { c().openPage(session, call) }.let { ConnectorPage(it.html, it.csp, it.maxHeight.toInt(), it.from, it.modes) } }
    override suspend fun pageMessage(session: String, call: String, message: String, pressed: Boolean): ConnectorPageReply = io {
        offered { c().pageMessage(session, call, message, pressed) }.let { ConnectorPageReply(it.messages, it.height?.toInt(), it.openLink) }
    }
    override suspend fun thread(session: String, message: String): MessagePage = io {
        val p = offered { c().thread(session, message) }
        MessagePage(p.session, p.items.mapNotNull { message(it) }, p.hasMore)
    }

    override suspend fun sendWaiting(session: String, text: String, clientMessageId: String, images: List<String>, files: List<String>): Unit = sending {
        c().sendWaitingMessage(session, ReadBack.withTokens(text, images.size, files.size), clientMessageId, images, files)
    }

    // A coding session's message box. An engine that doesn't offer it to a phone reads as `MessageBoxNotOffered`.
    private suspend fun <T> boxed(call: suspend () -> T): T = try { call() } catch (e: EngineRpcError) {
        if (e.code == -32601L || e.code == -32010L || (e.code == -32001L && "may not call" in e.words)) throw MessageBoxNotOffered() else throw e
    }
    /** The same for one of the core's own typed calls. */
    private suspend fun <T> offered(call: suspend () -> T): T = boxed { try { call() } catch (e: CoreException.Rpc) { throw EngineRpcError(e.code, e.computersWords) } }
    override suspend fun messageBox(session: String): MessageBox = io { boxed { calls.messageBox(session) } }
    override suspend fun act(session: String, act: BoxAct): String? = io {
        when (act) {
            // A conversation is made short in its own time, longer than a call waits: it goes on there.
            BoxAct.Compact -> editing { try { boxed { calls.act(session, act) } } catch (e: CoreException.Timeout) { null } }
            // A side chat, a version or a new session whose answer never came is looked for among the session's own: never begun twice.
            BoxAct.SideChat, is BoxAct.Anew, is BoxAct.Branch -> {
                suspend fun beside() = sessions().filter { when (act) {
                    BoxAct.SideChat -> it.sideOf == session
                    is BoxAct.Anew -> it.version?.from == session
                    else -> it.branchOf == session && it.version == null
                } }.map { it.id }
                val before = beside()
                try {
                    ReadBack.afterUncertain({ boxed { calls.act(session, act) } ?: throw MessageBoxNotOffered() }, ::uncertain) { beside().filter { it !in before }.singleOrNull() }
                } catch (e: EngineRpcError) { throw if (act is BoxAct.Anew || e.words.isBlank()) e else EnvironmentRefused(e.words) }
            }
            is BoxAct.Folder -> try { boxed { calls.act(session, act) } }
                catch (_: MessageBoxNotOffered) { throw EnvironmentRefused("Update MOSS on your environment to change folders from here.") }
                catch (e: EngineRpcError) { throw if (e.words.isBlank()) e else EnvironmentRefused(e.words) }
            is BoxAct.TakeBack, is BoxAct.SendNow -> try { boxed { calls.act(session, act) } } catch (e: EngineRpcError) {
                throw when {
                    "isn't waiting any more" in e.words -> MessageNotWaiting()
                    e.words.isBlank() || e.code == -32603L -> e
                    else -> EnvironmentRefused(visibleText(e.words, true))
                }
            }
        }
    }

    override suspend fun stop(session: String): Unit = io { editing { c().stop(session) } }

    // Cards

    override suspend fun cards(): List<Card> = io {
        c()
        // The pending cards come with the connection (`PendingCards`): wait for it to be up once.
        withTimeoutOrNull(15_000) { firstUp.await() } ?: throw IllegalStateException("not connected")
        val views = synchronized(this) { issued.values.toList() }
        views.filter { it.pending() }.map(::shownOf)
    }

    override suspend fun unlockAbout(card: String): UnlockAbout? = io {
        c().unlockAbout(card)?.let { UnlockAbout(it.computer, it.field, it.ask, it.key, it.kept) }
    }

    // The same live-link-only call as the iPhone. The core seals to the named environment, even through another one.
    override suspend fun unlockEnter(card: String, about: UnlockAbout, password: String): String? = io {
        require(password.length in 1..1024)
        val link = lock.withLock { conn?.takeIf { it.state() == LinkState.UP } } ?: throw NotSaved()
        try {
            val to = com.waifucave.moss.phonecore.UnlockAbout(computer = about.computer, field = about.field, kept = about.kept, ask = about.ask, key = about.key)
            // An engine from before "Always allow" asks whether it is kept: never, without that answer.
            val result = link.unlockEnter(card, to, password, false)
            if (result.ok) null else result.say ?: "The password wasn’t taken. Try again."
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { throw NotSaved() }
    }

    override suspend fun answer(card: Card, option: CardOption, children: List<String>): Unit = io {
        val c = c()
        val view = synchronized(this) { issued[card.id] } ?: throw CardAnswerException(CardAnswerError.answeredElsewhere)
        // The card the screen drew must be exactly what this view draws: same hash, same content, the option one of its own.
        if (view.hash() != card.hash || cardOf(view) != card) throw IllegalStateException("the card on screen isn't the one the core issued")
        if (option.id !in view.options() || card.options.none { it == option }) throw IllegalArgumentException("not one of the card's options")
        // Judged here on the card this client read from the core's view (not on what the screen says): a broken card is only
        // ever refused.
        val issuedCard = cardOf(view) ?: throw IllegalStateException("this card arrived damaged")
        if (issuedCard.broken != null && option.kind != CardOption.Kind.deny) throw IllegalStateException("this card arrived damaged")
        // The ticked checkboxes go with any answer but a no, each one the card has, once.
        val ids = issuedCard.children.map { it.id }.toSet()
        if (children.isNotEmpty() && (option.kind == CardOption.Kind.deny || !ids.containsAll(children) || children.toSet().size != children.size)) {
            throw IllegalArgumentException("not the card's own checkboxes")
        }
        if (!view.pending()) throw CardAnswerException(if (view.outcome() == "expired") CardAnswerError.expired else CardAnswerError.answeredElsewhere)
        val outcome = try {
            c.answerCard(view, option.id, children)
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            if (!uncertain(e)) throw e
            // The answer may have reached the computer: read the card back before anything is tried again.
            val back = try { c.fetchCard(card.id) } catch (x: CancellationException) { throw x } catch (x: Exception) { throw e }
            // The core checks the card it reads back; the option that won is read from the same door (`card.get`).
            val won = try { calls.cardResolvedOption(card.id) } catch (x: CancellationException) { throw x } catch (x: Exception) { null }
            when (ReadBack.answer(back.pending(), back.outcome(), option, won)) {
                ReadBack.Answer.accepted -> { resolvedHere(card.id, card.hash); return@io }
                ReadBack.Answer.stillPending -> throw e
                ReadBack.Answer.expired -> throw CardAnswerException(CardAnswerError.expired)
                ReadBack.Answer.answeredElsewhere -> throw CardAnswerException(CardAnswerError.answeredElsewhere)
            }
        }
        if (outcome.accepted) { resolvedHere(card.id, card.hash); return@io }
        val why = outcome.computersReason?.lowercase() ?: ""
        throw when {
            "time ran out" in why || "expired" in why -> CardAnswerException(CardAnswerError.expired)
            "already answered" in why || "no such card" in why -> CardAnswerException(CardAnswerError.answeredElsewhere)
            else -> IllegalStateException("the answer wasn't taken")
        }
    }

    /** Stands for "no stored record": never a model anyone asks for. */
    private val NO_RECORD = "\u0000no record"

    /** The card this phone answered goes; one re-issued under the same id meanwhile (another hash) stays, unanswered. */
    private fun resolvedHere(id: String, hash: String) {
        val gone = synchronized(this) { if (issued[id]?.hash() == hash) { issued.remove(id); true } else false }
        if (gone) events.tryEmit(EngineEvent.CardResolved(id))
    }

    /** A failure that doesn't say whether the computer got the call: a timeout, or the link dropping while it was in flight. */
    private fun uncertain(e: Throwable): Boolean = e is CoreException.Timeout || e is CoreException.Offline

    /**
     * Which cards this app shows (the engine's routing rule, `push-routing.ts`): a card belongs to MOSS when a bot's
     * conversation raised it, to MOSS Code when a coding or agent session did (the core says whose it is). Each app shows its
     * own, and the other app's too when no phone of that app is paired with the computer (so a card is never shown nowhere).
     */
    override suspend fun shows(card: Card, app: PhoneApp): Boolean = io {
        val kind = card.session?.let { synchronized(this) { sessionKinds[it] } }
        val owner = when {
            kind == "bot" || kind == "side-thread" -> PhoneApp.moss
            kind == "coding" || kind == "agent" -> PhoneApp.code
            card.bot != null -> PhoneApp.moss
            else -> null
        } ?: return@io true
        if (owner == app) return@io true
        val phones = synchronized(this) { devices } ?: runCatching { calls.devices() }.getOrNull()?.also { synchronized(this) { devices = it } } ?: return@io true
        val me = runCatching { phoneCore().identity().deviceId }.getOrNull()
        phones.none { it.phone && it.id != me && (it.app == owner || it.app == null) }
    }

    // Starting a session

    override suspend fun backends(computer: String?): List<AgentBackend> = io { c().backends(computer).mapNotNull { Typed.backend(it, computer ?: treeName) } }
    override suspend fun startOptions(backend: String, computer: String?): BackendOptions = io { Typed.options(c().startOptions(backend, computer ?: treeName)) }
    override suspend fun recentStart(): RecentStart = io { Typed.recent(c().recentStart()) }
    override suspend fun memberActivity(session: String): String? = io {
        c().history(session, null, 16u).items.asReversed().firstNotNullOfOrNull { item ->
            Typed.message(item, false) { null }?.memberActivityLine
        }
    }

    override suspend fun finishProject(session: String) = io {
        val link = c()
        editing {
            ReadBack.afterUncertain({ link.finishProject(session) }, ::uncertain) {
                link.sessions().firstOrNull { it.id == session && it.projectId == null && it.projectName == null }?.let { Unit }
            }
        }
    }

    override suspend fun startSession(request: StartRequest): String = io { try {
        val c = c()
        val before = c.sessions().map { it.id }.toSet()
        val calledAt = System.currentTimeMillis()
        // A start may have happened though its answer never came: read the sessions back before anyone starts again.
        val start = CoreStart(request.backend, request.computer, request.root, request.model, request.effort, null, request.chat)
        ReadBack.starting(
            { if (request.worktree != null) {
                try { calls.startWorktree(request) } catch (e: EngineRpcError) { throw EnvironmentRefused(visibleText(e.words, true)) }
            } else (request.projectName?.let { c.startProject(start, it) } ?: c.startSession(start)).let { m -> m.note?.let { throw StartedElsewhere(m.session, visibleText(it, true)) } ?: m.session } },
            ::uncertain,
        ) { ReadBack.startedSession(before, c.sessions().map(Typed::session), request, calledAt) }
            .also { synchronized(this) { sessionKinds[it] = "coding" } }
    } catch (e: CoreException.Rpc) {
        if (e.code != -32603L && e.code != -32700L && e.computersWords.isNotBlank())
            throw EnvironmentRefused(visibleText(e.computersWords, true))
        throw e
    } }

    // The composer

    override suspend fun composerOffers(session: String, kind: ConversationKind): ComposerOffers = io { try {
        Typed.offers(c().composerOffers(session))
    } catch (e: CoreException.Rpc) {
        // -32601: not served; -32010: not on the remote role's list. An engine without the composer's door offers only the
        // plugins' commands and a coding session's models: no Photos or Files row (its picture and file doors came with it).
        if (e.code != -32601L && e.code != -32010L) throw e
        val commands = runCatching { c().commands().map { PluginCommand(it.name, it.description) } }.getOrDefault(emptyList())
        if (kind == ConversationKind.bot) ComposerOffers(commands = commands)
        else {
            val choices = runCatching { Typed.choices(c().models(session)) }.getOrDefault(emptyList())
            val current = synchronized(this) { sessionModels[session] }
            ComposerOffers(commands = commands, models = choices, model = current,
                efforts = choices.firstOrNull { it.id == current }?.efforts ?: emptyList())
        }
    } }

    override suspend fun setMode(session: String, option: String, mode: String): Unit = io {
        editing { c().setMode(session, option, mode) }
    }
    override suspend fun setModel(session: String, model: String?, effort: String?): Unit = io {
        val m = model ?: synchronized(this) { sessionModels[session] } ?: throw IllegalStateException("no model to keep")
        editing { c().setModel(session, m, effort) }
        synchronized(this) { sessionModels[session] = m }
    }

    /** What this conversation offers now, as the engine says (`session.composerOffers`); nothing when it can't be read. */
    private suspend fun offersOf(session: String): ComposerOffers? =
        try { Typed.offers(c().composerOffers(session)) } catch (e: CancellationException) { throw e } catch (e: Exception) { null }

    override suspend fun stageImage(session: String, data: ByteArray): String = io {
        if (offersOf(session)?.pictures != true) throw EngineRefusal("This conversation doesn't take pictures from the phone.")
        try { c().stageImage(session, mediaType(data), data) } catch (e: CoreException) {
            Log.w(tag, "a picture wasn't staged: ${e.javaClass.simpleName}") // never the core's words: they may name a file
            throw e
        }
    }

    override suspend fun stageFile(session: String, name: String, data: ByteArray): StagedFile = io {
        val offers = offersOf(session)
        if (offers?.files != true) throw EngineRefusal("This conversation doesn't take files from the phone.")
        val limit = offers.fileLimit ?: STAGE_FILE_MAX_BYTES
        if (data.size > limit) throw FileTooLarge(limit)
        val f = try { c().stageFile(session, name, data) } catch (e: CoreException) {
            // The core's words, cleaned (never a key or a path of the phone's): what the screens say only as "couldn't be added".
            Log.w(tag, "a file wasn't staged: ${e.javaClass.simpleName}")
            throw e
        }
        StagedFile(f.path, visibleText(f.computersName, true), data.size.toLong())
    }

    override suspend fun filePiece(at: FileAt, offset: Long): FilePiece = fileWords {
        val from = offset.toULong()
        when (at) {
            is FileAt.Reply -> c().replyFilePiece(at.session, at.seq.toULong(), at.n.toUInt(), from)
            is FileAt.Attached -> c().attachedFilePiece(at.session, at.seq.toULong(), at.file, from)
            is FileAt.Library -> c().libraryPiece(at.id, from)
        }.let { FilePiece(it.size.toLong(), it.bytes, it.next?.toLong()) }
    }
    override suspend fun library(ask: LibraryAsk, cursor: String?): LibraryPage = io {
        val page = c().libraryList(com.waifucave.moss.phonecore.LibraryAsk(ask.words, ask.kinds, ask.by?.name, ask.bot, ask.sort.asked, ask.session, ask.computer, ask.origin), cursor)
        LibraryPage(page.items.map { LibraryItem(it.id, it.name, it.kind, it.at, it.size?.toLong(), it.on, it.off, it.of, it.session, it.chat, it.bot, it.attached, it.own, it.kept) }, page.next, page.asking)
    }
    override suspend fun librarySpace(): LibrarySpace = io { c().librarySpace().let { LibrarySpace(it.on, it.bytes.toLong(), it.waiting.toInt()) } }
    override suspend fun removeFromLibrary(files: List<String>): Unit = io { editing { c().libraryRemove(files) } }
    /** Why an environment doesn't give a file, in its own words: it is off, too large, or not there any more. */
    private suspend fun fileWords(f: suspend () -> FilePiece): FilePiece = io {
        try { f() } catch (e: CoreException) {
            Log.w(tag, "a file wasn't fetched: ${e.javaClass.simpleName}")
            if (e is CoreException.Rpc && e.code != -32601L && e.code != -32602L && e.computersWords.isNotBlank()) throw EnvironmentRefused(e.computersWords)
            throw e
        }
    }

    override suspend fun keptFiles(ids: List<String>): List<KeptFile> = io {
        c().libraryFiles(ids).map { f -> KeptFile(f.id, KeptFile.State.entries.firstOrNull { it.name == f.state } ?: KeptFile.State.none, f.on, f.size?.toLong()) }
    }

    override suspend fun libraryPreview(id: String): ByteArray? = io { c().libraryPreview(id)?.let { android.util.Base64.decode(it, android.util.Base64.DEFAULT) } }

    override suspend fun newBotOptions(): NewBotOptions = io { Typed.newBot(c().models(null)) }

    override suspend fun createBot(name: String, model: String?, instructions: String?): Bot = io {
        // A refusal (the day's limit, a name or model the engine won't take) in the engine's own words, cleaned by the core.
        val c = c()
        try {
            val before = c.bots().map { it.id }.toSet()
            // A bot may have been made though the answer never came: read the bots back before anyone makes it again.
            ReadBack.afterUncertain({ Typed.bot(c.createBot(name, model, instructions)) }, ::uncertain) { run {
                val stored = calls.botStoredModels()
                ReadBack.madeBot(before, c.bots().map(Typed::bot), name, model, { visibleText(it, false) }) { b -> if (b.id in stored) stored[b.id] else NO_RECORD }
            } }
                .also(::remember)
        } catch (e: CoreException.Rpc) {
            if (e.code == -32601L || e.code == -32010L) throw EngineRefusal("Making a bot from the phone isn't available on this environment yet.")
            throw EngineRefusal(e.computersWords)
        }
    }

    override suspend fun runCommand(session: String, command: String): Unit = io { editing { c().runCommand(command) } }

    /** The newest open question (`session.openQuestions`, through the core's `open_questions`, in the order asked). */
    override suspend fun pendingQuestion(session: String): AskQuestion? = io { c().openQuestions(session).lastOrNull()?.let(Typed::question) }

    override suspend fun answerQuestion(session: String, question: AskQuestion, answers: Map<String, String>): Unit = io {
        // The engine keys each answer by its question's text: every question of the call answered, by those texts only
        // (questions that read the same share an entry that holds both answers, `QuestionDraft.answers`).
        require(answers.keys == question.questions.map { it.text }.toSet() && answers.values.all { it.isNotBlank() }) { "every question needs its own answer" }
        editing { c().answerQuestion(session, question.callId, answers) }
    }

    override suspend fun skipQuestion(session: String, question: AskQuestion): Unit = io { editing { c().skipQuestion(session, question.callId) } }

    // Watching a tab (`browser.watchable`, `browser.stream`): the core's `TabWatch` is wrapped in `TabWatches.kt`.

    override suspend fun watchableTabs(on: String?): List<ViewableTab> = io { c().watchable(on).map(TabTyped::tab) }
    override suspend fun tabPicture(id: String, after: Long?, on: String?): TabStill? = calls.tabPicture(id, after, on)
    override suspend fun watchTab(id: String, on: String?): TabWatching = io { TabWatchImpl(c().watchTab(id, null, on)) }
    override suspend fun watchTabPictures(id: String, on: String?): TabWatching = io { TabWatchImpl(c().watchTabPictures(id, on)) }

    // Watching and driving a display (`screen.displays`, `screen.watch`): the core's `ScreenWatch` is wrapped in `ScreenWatches.kt`.
    // An engine that doesn't offer them reads as `ScreenNotOffered` (the screens say to update the computer).

    override suspend fun computerDisplays(on: String?): ComputerDisplays = io {
        try { ScreenTyped.displays(c().screenDisplays(on)) } catch (e: CoreException.Rpc) { throw ScreenTyped.notOffered(e) } catch (e: CoreException.Refused) { throw ScreenRefused(e.reason) }
    }
    override suspend fun botScreen(bot: String, after: Long?, on: String?): BotScreenNow? = io {
        val r = try { c().botScreen(bot, after?.toULong(), on) } catch (e: CoreException.Rpc) { throw ScreenTyped.notOffered(e) } catch (e: CoreException.Refused) { throw ScreenRefused(e.reason) }
        r.now?.let { n ->
            val x = n.pointerX
            val y = n.pointerY
            BotScreenNow(n.whole, n.app, n.doing, (r.picture?.number ?: n.picture)?.toLong(), r.picture?.jpeg, if (x != null && y != null) Pt(x, y) else null, n.taken)
        }
    }
    override suspend fun giveBackScreen(worker: ScreenWorker, on: String?): Unit = io {
        try { c().giveBackScreen(worker.core, on) } catch (e: CoreException.Rpc) { throw ScreenTyped.notOffered(e) } catch (e: CoreException.Refused) { throw ScreenRefused(e.reason) }
    }
    override suspend fun screenWorks(): List<ScreenWork> = io {
        try { c().screenWorks().map { it.phone } } catch (e: CoreException.Rpc) { throw ScreenTyped.notOffered(e) } catch (e: CoreException.Refused) { throw ScreenRefused(e.reason) }
    }
    override suspend fun screenWork(worker: ScreenWorker, after: Long?, on: String?): ScreenWorkNow? = io {
        val r = try { c().screenWork(worker.core, after?.toULong(), on) } catch (e: CoreException.Rpc) { throw ScreenTyped.notOffered(e) } catch (e: CoreException.Refused) { throw ScreenRefused(e.reason) }
        r.now?.let { ScreenWorkNow(it.phone, r.picture?.let { p -> ScreenPicture(p.number.toLong(), p.jpeg) }) }
    }
    override suspend fun watchScreen(display: Long, on: String?, codecs: List<String>): ScreenWatching = io {
        try { ScreenWatchImpl(c().watchScreen(display.toUInt(), null, codecs, on)) } catch (e: CoreException.Rpc) { throw ScreenTyped.notOffered(e) } catch (e: CoreException.Refused) { throw ScreenRefused(e.reason) }
    }
    override suspend fun watchScreenPictures(display: Long, on: String?): ScreenWatching = io {
        try { ScreenWatchImpl(c().watchScreenPictures(display.toUInt(), on)) } catch (e: CoreException.Rpc) { throw ScreenTyped.notOffered(e) } catch (e: CoreException.Refused) { throw ScreenRefused(e.reason) }
    }

    // The link

    override suspend fun connectionState(): ConnectionState = io { state }

    /**
     * Forgets the computer on this phone: the link closes, and every item of the store goes, the phone's own device and
     * answer keys and the Keystore key included, so pairing again makes a new device. (The computer keeps its record of
     * this phone until the person revokes it there: a phone revoking itself would put a card on the computer.)
     */
    override suspend fun unpair(pressed: String?): Unit = io {
        val active = lock.withLock { ensureIndexLocked().activeSlot() }
        // Only the one it was asked on: a first press, or a removal from the other side, may have put another in use by now.
        if (pressed != null && active?.id != pressed) return@io
        if (active != null) {
            leaveAll(active.prefix)
            return@io
        }
        runCatching { PhonePush.remove(ctx, "", true) }
        // Fallback when unpaired or legacy leftovers exist: wipe the store completely.
        val open = synchronized(this@CoreEngineClient) { pairings.values.toList().also { pairings.clear() } }
        for (p in open) {
            runCatching { p.pairing.reject() }
            runCatching { p.core.shutdown() }
            p.core.destroy()
        }
        lock.withLock {
            disconnectActiveLocked()
            hostIndex = HostIndex()
            withContext(Dispatchers.IO) { store.wipe() }
        }
        PrefsPinStore.clearAll(ctx)
        PrefsBarStore.clearEveryHost(ctx)
        clearActiveState()
    }

    /** The app came back to the front: the core dials at once (it follows each session again from its last seq in `afterUp`). */
    override suspend fun networkChanged() { conn?.networkChanged() }

    /** The app is in front of the person ([inFront]); a link opened later is told as it starts. */
    @Volatile private var inView = true

    override suspend fun linkReach(): LinkReach = io {
        val c = runCatching { connection() }.getOrNull()
        keepLog()
        mending(when (c?.reach()) {
            Reach.UP -> LinkReach.Up
            Reach.TRYING -> LinkReach.Trying
            Reach.NOT_PAIRED, Reach.REMOVED -> LinkReach.NotPaired
            Reach.CANT_REACH -> LinkReach.CantReach
            // Not even opened: nothing is being tried.
            null -> when (trouble) {
                EntryTrouble.Gone -> LinkReach.CantOpenGone
                EntryTrouble.Locked -> LinkReach.CantOpenLocked
                EntryTrouble.Network -> LinkReach.CantOpenNetwork
                null -> LinkReach.CantReach
            }
        })
    }

    override suspend fun tryAgain(): Unit = io { runCatching { connection() }.getOrNull()?.tryAgain(); Unit }

    override suspend fun inFront(front: Boolean): Unit = io {
        inView = front
        conn?.inFront(front)
        keepLog()
    }

    /** The tab bar's sessions: pinned against being let go for another conversation; none is attached again here. */
    override fun keepFollowing(sessions: List<String>) { synchronized(this) { followed.pin(sessions) } }

    /** A conversation the bar let go of: no longer followed (never one the bar keeps). */
    override suspend fun stopFollowing(session: String) {
        val was = synchronized(this) { followed.stop(session) }
        if (was) io { runCatching { calls.sessionDetach(session) } }
    }

    /** `session.setIcon`: the person's icon for a session (`null` clears it); the session's own `SessionChanged` carries it to every device. */
    override suspend fun setSessionIcon(session: String, icon: String?): Unit = io { c().setSessionIcon(session, icon) }

    /** `session.setLevel`: a coding session's own approval level. An engine without it answers -32601 (or its remote list refuses): [LevelNotOffered]. */
    override suspend fun setSessionLevel(session: String, level: String, confirmed: Boolean): LevelChange = io {
        editing {
            try { LevelChange(c().setSessionLevel(session, level, confirmed).appliesWhenTurnEnds) }
            catch (e: CoreException.Rpc) { if (e.code == -32601L || e.code == -32010L) throw LevelNotOffered() else throw e }
        }
    }

    override fun events(): Flow<EngineEvent> = flow {
        val s = state
        if (s is ConnectionState.Unreachable) emit(EngineEvent.Connection(s))
        emitAll(events)
    }

    companion object {
        const val STAGE_FILE_MAX_BYTES: Long = 50L * 1024 * 1024

        /** What a picture's bytes are, as the engine sniffs them (`STAGE_IMAGE_MEDIA_TYPES`). */
        fun mediaType(d: ByteArray): String {
            fun at(i: Int, vararg b: Int) = d.size >= i + b.size && b.indices.all { d[i + it] == b[it].toByte() }
            return when {
                at(0, 0x89, 0x50, 0x4E, 0x47) -> "image/png"
                at(0, 0xFF, 0xD8, 0xFF) -> "image/jpeg"
                at(0, 0x47, 0x49, 0x46, 0x38) -> "image/gif"
                at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50) -> "image/webp"
                at(4, 0x66, 0x74, 0x79, 0x70) -> "image/heic"
                at(0, 0x42, 0x4D) -> "image/bmp"
                else -> "image/jpeg"
            }
        }
    }
}

/** An RPC error as the engine answered it, for the calls the core doesn't type yet. */
class EngineRpcError(val code: Long, val words: String) : Exception("rpc error $code")
