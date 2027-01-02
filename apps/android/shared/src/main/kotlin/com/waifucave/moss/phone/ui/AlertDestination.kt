package com.waifucave.moss.phone.ui

import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.EntryNotOpened
import com.waifucave.moss.phone.model.EnvironmentRefused
import com.waifucave.moss.phone.model.PairedComputer
import com.waifucave.moss.phone.model.PhoneApp
import kotlinx.coroutines.CancellationException

/** A cold-start tap waits for the host list. Only the private notification activity supplies a route. */
object AlertDestination {
    /** `card`: one that is no bot's and no session's. */
    class Route(val host: String, val bot: String?, val session: String?, val card: String? = null)
    var route by mutableStateOf<Route?>(null)
    /** Why what was pressed doesn't open ([AlertNote]). */
    var note by mutableStateOf<String?>(null)

    private fun not(one: Route, why: String) { if (route === one) { route = null; note = why } }

    /** The environment it came from, opened; null: it can't be, and the person is told why. */
    suspend fun host(one: Route, client: EngineClient, app: PhoneApp): PairedComputer? =
        try { client.selectHost(one.host) }
        catch (e: CancellationException) { throw e }
        catch (e: Exception) { not(one, switchTrouble(e, one.host, client, app)); null }

    /** It isn't in the list: once the environment says so too, the person is told. Without an answer it is kept, and asked again with the next list. */
    suspend fun missing(one: Route, gone: String, isThere: suspend () -> Boolean) {
        val there = try { isThere() } catch (e: CancellationException) { throw e } catch (_: Exception) { return }
        if (!there) not(one, phoneText(gone))
    }
}

/** Why another environment wasn't opened, as the person is told it. That it isn't paired any more is said only where it isn't. */
internal suspend fun switchTrouble(error: Exception, id: String, client: EngineClient, app: PhoneApp): String {
    if (error is EnvironmentRefused) return error.words
    val host = client.hosts().firstOrNull { it.id == id } ?: return phoneText("That environment isn't paired with this phone any more.")
    val trouble = (error as? EntryNotOpened)?.trouble ?: return phoneText("Couldn't switch environment.")
    return trouble.title(app, host.shown) + "\n" + trouble.help(app)
}

@Composable
internal fun AlertNote() {
    val why = AlertDestination.note ?: return
    val close = { AlertDestination.note = null }
    AlertDialog(onDismissRequest = close, modifier = Modifier.testTag("alert-note"), containerColor = MossTheme.colors.card,
        text = { Text(why) }, confirmButton = { TextButton(close) { Text(phoneText("OK"), color = MossTheme.colors.text) } })
}
