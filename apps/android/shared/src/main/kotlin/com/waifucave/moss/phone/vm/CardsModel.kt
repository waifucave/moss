package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.CHILDREN_FIELD
import com.waifucave.moss.phone.ui.cutFields
import kotlinx.coroutines.CancellationException

/** Why a card on the screen can no longer be answered. */
enum class CardNote(val text: String) {
    expired("This card expired before it was answered."),
    answeredElsewhere("Already answered on another device."),
    failed("That didn't work. The card is still waiting."),
}

/** How long a card that came, changed or moved waits before it takes a press. */
const val ARM_MS = 600L

/** The opened "part" that stands for a card's values area scrolled to its end. */
const val END = "\u0000end"

/** Milliseconds that only ever go on, for a wait. A type of its own, so the time of day (`now`) can't be passed in its place, nor it for that. */
class SteadyClock(private val read: () -> Long) { operator fun invoke(): Long = read() }

/** Only the drawing and the last reply belong to the card. The field itself lives in its view. */
data class UnlockState(val about: UnlockAbout?, val said: String? = null)

/** The cards waiting for the person. Which of them this app shows is the client's answer (`shows(card, app)`). */
class CardsModel(
    private val client: EngineClient, private val app: PhoneApp, private val now: () -> Long = { System.currentTimeMillis() },
    /** A monotonic clock for the wait below (milliseconds); tests pass their own. */
    private val tick: SteadyClock = SteadyClock { System.nanoTime() / 1_000_000 },
) {
    /** The icons of the apps its cards ask about. */
    val icons = AppIcons(client)

    var unlocks by mutableStateOf<Map<Card, UnlockState>>(emptyMap())
        private set

    suspend fun readUnlock(card: Card) {
        if (card.accessRow != UNLOCK_ROW || card !in cards || card.away != null || note(card) != null || unlocks[card]?.about != null) return
        val about = try { client.unlockAbout(card.id) }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) { null }
        if (card in cards && note(card) == null) unlocks = unlocks + (card to UnlockState(about))
    }

    /** The cards in arrival order. Every change goes through [show], which arms the cards that moved. */
    var cards by mutableStateOf<List<Card>>(emptyList())
        private set

    /**
     * When each card starts taking a press ([tick] time). A card that is new on the screen, whose content changed, or that
     * moved because a card above it came or went waits [ARM_MS] first: a tap meant for what was under the finger never
     * answers it. A press inside the wait is refused here ([answer]), whatever the screen drew.
     */
    var armedAt by mutableStateOf<Map<String, Long>>(emptyMap())
        private set

    /** The cut fields the person opened on each card (by id and hash: a re-issued card starts again). */
    var opened by mutableStateOf<Map<String, Set<String>>>(emptyMap())
        private set
    fun open(card: Card, field: String) {
        val key = card.id + "#" + card.hash
        opened = opened + (key to ((opened[key] ?: emptySet()) + field))
        // Opening the checkboxes (again) forgets which boxes were seen: each is seen again in the opened list.
        if (field == CHILDREN_FIELD) boxesSeen = boxesSeen - key
    }
    private fun openedOn(card: Card): Set<String> = opened[card.id + "#" + card.hash] ?: emptySet()

    /**
     * Cards (by id and hash) the screen has shown whole: their values fit their area, or were scrolled to its end once.
     * An approval is refused until the screen said so; before any report it is refused, never taken.
     */
    private var seenWhole by mutableStateOf<Set<String>>(emptySet())
    /** The screen says whether a card's values overflow its area and whether they were scrolled to the end once. */
    fun scrolled(card: Card, overflows: Boolean, reachedEnd: Boolean) {
        val key = card.id + "#" + card.hash
        if (!overflows || reachedEnd) seenWhole = seenWhole + key
        if (reachedEnd) open(card, END)
    }

    /** Why the last press on a card was refused, in one line; cleared by the next press. */
    var refusals by mutableStateOf<Map<String, String>>(emptyMap())
        private set

    /** A card that moved on the screen (in a conversation, a message came in above it) waits again. */
    fun rearm(card: Card) { armedAt = armedAt + (card.id to tick() + ARM_MS) }

    /** Milliseconds until `card` takes a press (0: it does now). */
    fun waitLeft(card: Card): Long = maxOf(0L, (armedAt[card.id] ?: 0L) - tick())

    /** Broken cards the person put away (by id and content): no answer can settle them, so they would come back with every read. */
    private val putAway = mutableSetOf<String>()
    private fun show(listed: List<Card>, rearm: Set<String> = emptySet()) {
        val next = listed.filter { it.id + "#" + it.hash !in putAway }
        val before = cards.mapIndexed { i, c -> c.id to i }.toMap()
        val at = tick() + ARM_MS
        val moved = next.withIndex().filter { (i, c) -> before[c.id] != i || c.id in rearm }.map { it.value.id }
        armedAt = armedAt.filterKeys { id -> next.any { it.id == id } } + moved.associateWith { at }
        unlocks = unlocks.filterKeys { it in next }
        cards = next
    }
    var answering by mutableStateOf<Set<String>>(emptySet())
        private set
    var notes by mutableStateOf<Map<String, CardNote>>(emptyMap())
        private set
    var loadFailed by mutableStateOf(false)
        private set
    var loaded by mutableStateOf(false)
        private set
    private val answeredHere = mutableSetOf<String>()
    private val listener = Listener()

    /** Cards whose content changed while shown (the same id, a new hash): the screen says so. */
    var changed by mutableStateOf(setOf<String>())
        private set

    /** Cards still waiting for an answer (not expired, not answered elsewhere). */
    val waitingCount: Int get() = cards.count { note(it) == null }

    /** The cards that wait and are no bot's and no session's (a plugin to allow, a setting, a device): no conversation shows them. */
    val loose: List<Card> get() = cards.filter { it.bot == null && it.session == null && note(it) == null }

    /** The state a card is in: a note when it can't be answered. */
    fun note(card: Card): CardNote? {
        notes[card.id]?.let { return it }
        if (card.expiresAt <= now()) return CardNote.expired
        return null
    }

    /** The environment asking, named when this phone has more than one. */
    private var asking by mutableStateOf<String?>(null)
    /** What a card that is no bot's and no session's stands under: its environment, where there is more than one. */
    fun place(card: Card): String? = asking?.let { card.computer ?: it }

    suspend fun load() {
        try {
            val all = client.cards()
            val next = all.filter { client.shows(it, app) }
            show(next, rearm = next.filter { n -> cards.any { it.id == n.id && it.hash != n.hash } }.map { it.id }.toSet())
            asking = client.hosts().takeIf { it.size > 1 }?.firstOrNull { it.isActive }?.name
            loadFailed = false
        } catch (e: CancellationException) { throw e } catch (e: Exception) { loadFailed = true }
        loaded = true
    }

    suspend fun run() = listener.run(client, ::load) { apply(it) }

    suspend fun apply(event: EngineEvent) {
        when (event) {
            is EngineEvent.CardRequested -> if (client.shows(event.card, app)) {
                val old = cards.firstOrNull { it.id == event.card.id }
                when {
                    // New: at the end, so nothing the person is looking at moves.
                    old == null -> show(cards + event.card)
                    // The same card with other content: replaced where it stands, said so, and its buttons wait a moment
                    // (the card's view holds them back while it is new to the screen); an answer to the old one is refused.
                    old.hash != event.card.hash -> {
                        show(cards.map { if (it.id == event.card.id) event.card else it }, rearm = setOf(event.card.id))
                        notes = notes - event.card.id
                        changed = changed + event.card.id
                    }
                    // The same card, with its environment gone or back.
                    old != event.card -> show(cards.map { if (it.id == event.card.id) event.card else it })
                }
            }
            is EngineEvent.CardResolved -> {
                if (event.id in answeredHere) { wantSetUp(event.id); show(cards.filter { it.id != event.id }) }
                else if (cards.any { it.id == event.id }) notes = notes + (event.id to CardNote.answeredElsewhere)
            }
            else -> {}
        }
    }

    /** A plugin OK's checkboxes as the person has them now, per card as it is now (id and hash): new content starts again
     *  from the engine's own ticks. */
    var ticks by mutableStateOf<Map<String, Set<String>>>(emptyMap())
        private set
    /** Whether this checkbox of the card is ticked now. */
    fun isTicked(child: String, card: Card): Boolean = (ticks[card.id + "#" + card.hash] ?: card.checkedByDefault).contains(child)
    /** Ticks or unticks one of the card's checkboxes (only one it has, on a card shown and not being answered). */
    fun toggle(child: String, card: Card) {
        if (cards.none { it.id == card.id && it.hash == card.hash } || card.children.none { it.id == child } || card.id in answering) return
        val key = card.id + "#" + card.hash
        val set = ticks[key] ?: card.checkedByDefault
        ticks = ticks + (key to if (child in set) set - child else set + child)
    }
    /**
     * The boxes of an opened cut checkbox list that have been wholly on screen in a settled frame, per card (id and hash).
     * A cut list counts as read only when EVERY box has been (its end alone could be reached by a fast scroll past the
     * middle, whose boxes a group card ticks by default). Opening the list again forgets them.
     */
    var boxesSeen by mutableStateOf<Map<String, Set<String>>>(emptyMap())
        private set
    /** The view's report: this box of the card's opened cut checkbox list has been wholly on screen, the scroll at rest. */
    fun boxSeen(child: String, card: Card) {
        if (card.children.none { it.id == child } || CHILDREN_FIELD !in openedOn(card)) return
        val key = card.id + "#" + card.hash
        boxesSeen = boxesSeen + (key to ((boxesSeen[key] ?: emptySet()) + child))
    }
    /** Whether every box of the card's cut checkbox list has been seen (true when the list isn't cut). */
    fun allBoxesSeen(card: Card): Boolean =
        CHILDREN_FIELD !in card.cutFields() || (boxesSeen[card.id + "#" + card.hash] ?: emptySet()).containsAll(card.children.map { it.id })

    /** What an answer carries: a no, nothing; any other, the ticked checkboxes (in the card's order). */
    fun childrenFor(card: Card, option: CardOption): List<String> =
        if (option.kind == CardOption.Kind.deny) emptyList() else card.children.map { it.id }.filter { isTicked(it, card) }

    suspend fun answer(card: Card, option: CardOption, password: String? = null) {
        if (card.id in answering || note(card) != null) return
        refusals = refusals - card.id
        fun refuse(why: String) { refusals = refusals + (card.id to why) }
        // Inside the wait: refused, whatever the screen drew (a second tap after the card above it went).
        if (waitLeft(card) > 0) return refuse("Wait a moment: this card just moved.")
        // A broken card is only ever refused; it says what is wrong.
        if (card.broken != null && option.kind != CardOption.Kind.deny) return refuse("This card can't be approved. ${card.broken}")
        // A refusal never waits to be read (only the moment above): saying no must always be possible. An approval waits
        // until every cut part was opened and the screen has shown the values whole.
        if (option.kind != CardOption.Kind.deny) {
            if ((card.cutFields() - openedOn(card)).isNotEmpty()) return refuse("Open the rest first: some of this card is cut short.")
            if (!allBoxesSeen(card)) return refuse("Scroll through every checkbox first.")
            if (card.id + "#" + card.hash !in seenWhole) return refuse("Scroll to the end of the card first.")
        }
        // Only the card as it stands now: one re-issued meanwhile (another hash) is answered from what is shown now.
        if (cards.none { it.id == card.id && it.hash == card.hash }) return
        answering = answering + card.id
        try {
            if (card.accessRow == UNLOCK_ROW && option.kind == CardOption.Kind.approve) {
                if (card !in cards || card.away != null || option !in card.options) return
                val about = unlocks[card]?.about ?: return
                if (about.field && (!password.isNullOrEmpty() || about.asksFor(option))) {
                    unlocks = unlocks + (card to UnlockState(about))
                    val why = when {
                        password.isNullOrEmpty() -> "Enter ${about.computer}'s password first."
                        password.length > 1024 -> "Enter a password up to 1,024 characters."
                        else -> try { client.unlockEnter(card.id, about, password) }
                            catch (e: CancellationException) { throw e }
                            catch (_: Exception) { "The password couldn’t be sent. Try again." }
                    }
                    // This card may have gone, changed or been answered on another device while the Mac checked.
                    if (card !in cards || note(card) != null || unlocks[card]?.about != about) return
                    if (why != null) {
                        unlocks = unlocks + (card to UnlockState(about, why))
                        return
                    }
                }
            }
            answeredHere.add(card.id)
            setUpAnswered = card.takeIf { option.kind != CardOption.Kind.deny && it.connector != null }
            client.answer(card, option, childrenFor(card, option))
            wantSetUp(card.id)
            // The card answered goes; one re-issued under its id while the answer was in flight stays.
            show(cards.filter { !(it.id == card.id && it.hash == card.hash) })
            notes = notes - card.id
        } catch (e: CardAnswerException) {
            answeredHere.remove(card.id); setUpAnswered = null
            notes = notes + (card.id to if (e.error == CardAnswerError.expired) CardNote.expired else CardNote.answeredElsewhere)
        } catch (e: CancellationException) {
            answeredHere.remove(card.id); throw e
        } catch (e: Exception) {
            answeredHere.remove(card.id); setUpAnswered = null
            notes = notes + (card.id to CardNote.failed)
        } finally {
            answering = answering - card.id
        }
    }

    private val Card.connector: String? get() = accessRow?.takeIf { it.startsWith("connector:") }?.removePrefix("connector:")
    /** A connector's card with a yes on its way. */
    private var setUpAnswered: Card? = null
    /**
     * The card of a yes given on this phone that wants a connector set up: its page in Settings is to open ([setUpPage]). The app looks it up, not
     * the card: the card leaves the screen with its answer, and with it whatever it had begun.
     */
    var setUpWanted by mutableStateOf<Card?>(null); private set
    /** The yes arrived: the answer came back, or the engine said that the card is settled, whichever is first. */
    private fun wantSetUp(id: String) { if (setUpAnswered?.id == id) { setUpWanted = setUpAnswered; setUpAnswered = null } }
    /** The connector's page that opens, once: on the environment the card is of. None where that one can't be asked now: the card says where the steps are. */
    suspend fun setUpPage(): SetUpPlace? {
        val card = setUpWanted ?: return null
        try {
            val on = card.computer
            val at = on?.let { name -> runCatching { client.settingsList(null) }.onFailure { if (it is CancellationException) throw it }.getOrNull()?.firstOrNull { it.computer == name } }
            val there = if (at != null && !at.isSelf) on else null
            if (there == null && on != null && client.hosts().any { !it.isActive && it.name == on }) return null
            return client.host(HostCalls.plugins(there)).firstOrNull { it.setUp?.connector == card.connector }?.let { SetUpPlace(it.id, there) }
        } catch (e: CancellationException) { throw e } catch (_: Exception) { return null /* The card said where the steps are. */ }
        finally { setUpWanted = null }
    }

    /** Takes a settled card off the screen. */
    fun dismiss(card: Card) {
        if (card.broken != null) putAway += card.id + "#" + card.hash
        show(cards.filter { it.id != card.id })
        notes = notes - card.id
    }
    /** Lets a failed answer be tried again. */
    fun clearFailure(card: Card) { if (notes[card.id] == CardNote.failed) notes = notes - card.id }
}
