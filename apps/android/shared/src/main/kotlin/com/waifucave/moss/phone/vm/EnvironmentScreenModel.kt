package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.EntryNotOpened
import com.waifucave.moss.phone.model.PairedComputer
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.model.ScreenRefused
import com.waifucave.moss.phone.ui.switchTrouble
import kotlinx.coroutines.CancellationException

/**
 * The person asks for an environment's screen where the environments are listed, not in Settings. It comes through the environment this phone is
 * connected to, which stays as it is; only where that can't show it (an older MOSS) does the phone switch to that environment, when it is paired with
 * it. One that is neither known nor paired leads to pairing, never nowhere. `switched`: this phone is on another host now, and the app shows that one.
 */
class EnvironmentScreenModel(name: String?, private val client: EngineClient, private val app: PhoneApp = PhoneApp.moss, private val switched: (PairedComputer) -> Unit) {
    sealed class Step {
        data object Opening : Step()
        /** Several environments and none was named. */
        data class Choosing(val names: List<String>) : Step()
        /** [on]: another environment than the one this phone is connected to. */
        data class Displays(val on: String? = null) : Step()
        data object Unpaired : Step()
        /** It can't be shown from here: the sentence that says why. */
        data class Refused(val words: String) : Step()
        data object Failed : Step()
    }

    var name by mutableStateOf(name)
        private set
    var step by mutableStateOf<Step>(Step.Opening)
        private set

    /** Goes on from where it is: the app redraws while the phone switches hosts, and then asks again. */
    suspend fun start() {
        if (step != Step.Opening) return
        if (name != null) return open()
        val names = listed(client)
        when (names.size) {
            0 -> step = Step.Failed
            1 -> pick(names.first())
            else -> step = Step.Choosing(names)
        }
    }

    suspend fun retry() {
        step = Step.Opening
        start()
    }

    suspend fun pick(name: String) {
        this.name = name
        open()
    }

    private suspend fun open() {
        step = Step.Opening
        val all = client.hosts()
        val hosts = all.filter { it.shown == name }.ifEmpty { all.filter { it.name == name } }
        val host = hosts.firstOrNull { it.isActive } ?: hosts.firstOrNull()
        val one = name
        // (Of two that have one name the engine's own can't tell which is meant: this phone goes to the one it has.)
        val alone = all.count { it.name == host?.name } < 2
        if (host?.isActive != true && alone && one != null && known(one)) {
            try { client.computerDisplays(one); step = Step.Displays(one); return }
            catch (e: CancellationException) { throw e }
            catch (e: ScreenRefused) { if (host == null) { step = if (e.words.isEmpty()) Step.Failed else Step.Refused(e.words); return } }
            catch (_: Exception) { if (host == null) { step = Step.Failed; return } }
        }
        if (host == null) { step = Step.Unpaired; return }
        if (!host.isActive) {
            val next = try { client.selectHost(host.id) } catch (e: CancellationException) { throw e } catch (e: Exception) {
                // (That this phone can't use its own entry says nothing about the environment.)
                step = if (e is EntryNotOpened) Step.Refused(switchTrouble(e, host.id, client, app)) else Step.Failed
                return
            }
            step = Step.Displays()
            switched(next)
        } else step = Step.Displays()
    }

    private suspend fun known(name: String): Boolean =
        try { client.codeDirectory().environments.any { it.name == name } } catch (e: CancellationException) { throw e } catch (_: Exception) { false }

    /** Paired from here: that environment is the one in use, and its screen opens. */
    fun paired(next: PairedComputer) {
        name = next.shown
        step = Step.Displays()
        switched(next)
    }

    companion object {
        /** Every environment the person could mean: the hosts this phone is paired with, the one in use first, then the others that one knows. */
        suspend fun names(client: EngineClient): List<String> {
            val hosts = client.hosts().sortedByDescending { it.isActive }.map { it.name }
            val others = try { client.codeDirectory().environments.map { it.name } } catch (e: CancellationException) { throw e } catch (_: Exception) { emptyList() }
            return (hosts + others).distinct()
        }

        /** The same as a list to choose from, where two that this phone has under one name are told apart. */
        private suspend fun listed(client: EngineClient): List<String> {
            val hosts = client.hosts().sortedByDescending { it.isActive }; val known = hosts.map { it.name }.toSet()
            return hosts.map { it.shown } + names(client).filter { it !in known }
        }
    }
}
