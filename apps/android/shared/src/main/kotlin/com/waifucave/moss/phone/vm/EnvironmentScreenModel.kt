package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.PairedComputer
import kotlinx.coroutines.CancellationException

/**
 * The person asks for an environment's screen where the environments are listed, not in Settings: this phone switches to that environment
 * when it is paired with it, and its screen opens by itself; one it isn't paired with leads to pairing, never nowhere. A screen always
 * comes from the environment itself, not through another one. `switched`: this phone is on another host now, and the app shows that one.
 */
class EnvironmentScreenModel(name: String?, private val client: EngineClient, private val switched: (PairedComputer) -> Unit) {
    sealed class Step {
        data object Opening : Step()
        /** Several environments and none was named. */
        data class Choosing(val names: List<String>) : Step()
        data object Displays : Step()
        data object Unpaired : Step()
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
        val names = names(client)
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
        val hosts = client.hosts().filter { it.name == name }
        val host = hosts.firstOrNull { it.isActive } ?: hosts.firstOrNull()
        if (host == null) { step = Step.Unpaired; return }
        if (!host.isActive) {
            val next = try { client.selectHost(host.id) } catch (e: CancellationException) { throw e } catch (_: Exception) { step = Step.Failed; return }
            step = Step.Displays
            switched(next)
        } else step = Step.Displays
    }

    /** Paired from here: that environment is the one in use, and its screen opens. */
    fun paired(next: PairedComputer) {
        name = next.name
        step = Step.Displays
        switched(next)
    }

    companion object {
        /** Every environment the person could mean: the hosts this phone is paired with, the one in use first, then the others that one knows. */
        suspend fun names(client: EngineClient): List<String> {
            val hosts = client.hosts().sortedByDescending { it.isActive }.map { it.name }
            val others = try { client.codeDirectory().environments.map { it.name } } catch (e: CancellationException) { throw e } catch (_: Exception) { emptyList() }
            return (hosts + others).distinct()
        }
    }
}
