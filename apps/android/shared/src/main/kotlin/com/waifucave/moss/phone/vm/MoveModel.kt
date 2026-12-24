package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

/**
 * Moves a session or chat to another of the person's environments. The engine does it and says how it stands; every step is the person's own
 * press, and closing the page stops nothing.
 */
class MoveModel(val row: SessionRow, private val client: EngineClient) {
    /** The other environments, by name. */
    var others by mutableStateOf<List<CodeEnvironment>>(emptyList())
        private set
    /** The chat's own environment can't be reached: only a copy of what was said can go on. */
    var isOff by mutableStateOf(false)
        private set
    var loaded by mutableStateOf(false)
        private set
    /** The environment picked. */
    var to by mutableStateOf<String?>(null)
        private set
    var stand by mutableStateOf<MoveStand?>(null)
        private set
    /** Why the last press did nothing, in the environment's words. */
    var refused by mutableStateOf<String?>(null)
        private set
    var busy by mutableStateOf(false)
        private set
    /** The folders the person added to a chat: they stay where they are. */
    var stays by mutableStateOf<List<String>>(emptyList())
        private set
    /** What goes along. */
    var taken by mutableStateOf<Set<String>>(emptySet())

    val computer: String get() = stand?.computer ?: to.orEmpty()

    private suspend fun <T> tried(read: suspend () -> T): T? = try { read() } catch (e: CancellationException) { throw e } catch (_: Exception) { null }

    suspend fun load() {
        val all = tried { client.codeDirectory().environments }.orEmpty()
        others = all.filter { it.name != row.computer }.sortedBy { it.name.lowercase() }
        isOff = row.chat && all.any { it.name == row.computer && it.away }
        // What an earlier move ended with is not this one's: the page starts anew unless one still goes on.
        tried { client.moveStand(row.id) }?.takeIf { it.underWay }?.let(::take)
        if (row.chat && !isOff) stays = tried { client.messageBox(row.id).folders }.orEmpty()
        loaded = true
    }
    /** A chat's agent isn't asked anything: the press itself has it looked at, how large it is. */
    suspend fun pick(name: String) {
        to = name; refused = null; stand = null
        if (row.chat) begin(asks = false)
    }
    suspend fun begin(asks: Boolean) { if (computer.isNotEmpty()) act(MoveAct.Begin(computer, asks)) }
    suspend fun go() { act(MoveAct.Go(stand?.things.orEmpty().map { it.id }.filter { it in taken })) }
    suspend fun stop() { act(MoveAct.Stop) }
    /** The new session's id. */
    suspend fun copy(): String? = act(MoveAct.Copy)

    /** Asked about once a second while the page is open and it goes on. */
    suspend fun follow() { while (stand?.underWay == true) { delay(1_000); read() } }
    suspend fun read() { tried { client.moveStand(row.id) }?.let(::take) }

    private fun take(now: MoveStand) {
        if (now.things.map { it.id } != stand?.things?.map { it.id }) taken = now.things.filter { it.ticked }.map { it.id }.toSet()
        stand = now
    }
    private suspend fun act(act: MoveAct): String? {
        if (busy) return null
        busy = true; refused = null
        try {
            val made = client.move(row.id, act)
            if (act != MoveAct.Copy) read()
            return made
        } catch (e: CancellationException) { throw e }
        catch (e: EnvironmentRefused) { refused = e.words }
        catch (_: Exception) { refused = "That didn't work." }
        finally { busy = false }
        return null
    }

    companion object {
        /** It can be moved: a session of the person's own that works by itself. */
        fun can(row: SessionRow): Boolean = row.kind == "coding" && row.bot == null && row.parent == null && row.sideOf == null && row.codingProject == null
    }
}

val CodeEnvironment.away: Boolean get() = state != null && state != "online"
