package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.MessageBoxNotOffered
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.CancellationException

/** A new session on its way: where it is made, and why not when it wasn't. [seq]: the answer it goes on from; the last one without it. */
class BranchModel(val session: String, val seq: Long?, val places: List<BranchPlace>, private val client: EngineClient) {
    var going by mutableStateOf<BranchPlace?>(null)
        private set
    var note by mutableStateOf<String?>(null)
        private set

    /** The new session's id; null: it wasn't made, and [note] says why. */
    suspend fun go(place: BranchPlace): String? {
        if (going != null) return null
        going = place
        note = null
        try { return client.act(session, BoxAct.Branch(seq, place)) ?: throw MessageBoxNotOffered() }
        catch (e: CancellationException) { throw e }
        catch (e: EnvironmentRefused) { note = e.words }
        catch (_: MessageBoxNotOffered) { note = Branches.OLDER }
        catch (_: Exception) { note = Branches.FAILED }
        finally { going = null }
        return null
    }
}
