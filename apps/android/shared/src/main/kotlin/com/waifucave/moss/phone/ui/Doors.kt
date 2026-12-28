package com.waifucave.moss.phone.ui

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.os.Bundle
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.Handed
import com.waifucave.moss.phone.vm.HandedReader
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** What came in from outside the app and waits for its screens: something shared, or a shortcut of its icon. In memory, the newest only. */
object Doors {
    sealed class Asked {
        /** A bot or a session by its shortcut's id ([AppShortcuts.key]); only ever looked up. */
        data class Open(val key: String) : Asked()
        data object New : Asked()
    }
    var handed by mutableStateOf<Handed?>(null)
    var asked by mutableStateOf<Asked?>(null)
}

/**
 * The door for other apps ("Share") and for the icon's shortcuts. It draws nothing: it notes what came and brings the app itself to the
 * front, so what is shared lands in the app the person has open and not in a second one inside the other app.
 */
class DoorActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val handed = Handed.from(intent, packageName)
        if (handed != null) Doors.handed = handed else askedIn(intent)?.let { Doors.asked = it }
        packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
            launch.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            val files = handed?.files.orEmpty()
            if (files.isEmpty()) startActivity(launch)
            else {
                // The leave to read them ends with this activity: it goes on to the app's own.
                val carried = Intent(launch).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                carried.clipData = ClipData.newRawUri(null, files.first()).apply { files.drop(1).forEach { addItem(ClipData.Item(it)) } }
                try { startActivity(carried) } catch (_: SecurityException) { startActivity(launch) }
            }
        }
        finish()
    }

    companion object {
        const val OPEN = "com.waifucave.moss.phone.OPEN"
        const val NEW = "com.waifucave.moss.phone.NEW"
        const val PLACE = "place"

        internal fun askedIn(intent: Intent?): Doors.Asked? = when (intent?.action) {
            NEW -> Doors.Asked.New
            OPEN -> runCatching { intent.getStringExtra(PLACE) }.getOrNull()?.let { Doors.Asked.Open(it) }
            else -> null
        }
    }
}

/** Where something shared goes: which conversation, what was put into its box, and the way to another one. */
class Landing {
    private var handed by mutableStateOf<Handed?>(null)
    /** The bot or session it is for; `null` while the person chooses. */
    var aim by mutableStateOf<String?>(null)
        private set
    private var model by mutableStateOf<ConversationModel?>(null)
    /** The list of the others is open. */
    var choosing by mutableStateOf(false)
    private var taken: ConversationModel.TakenIn? = null
    private var job: Job? = null

    fun begin(what: Handed, to: String?) { handed = what; aim = to; model = null; taken = null; job = null; choosing = to == null }
    fun waitsFor(id: String) = handed != null && aim == id && model == null

    fun land(into: ConversationModel, from: HandedReader, scope: CoroutineScope) {
        val what = handed ?: return
        if (model != null) return
        val put = ConversationModel.TakenIn()
        model = into
        taken = put
        job = scope.launch {
            // What the conversation takes is read as it opens; words go in without it.
            into.takeIn(what, from, put) {
                withTimeoutOrNull(OFFERS_WAIT) { snapshotFlow { into.offers }.first { it != null } }
            }
        }
    }

    /** It goes to another one: what was put in here leaves again, and what the person wrote themselves stays. */
    suspend fun move(id: String) {
        choosing = false
        if (id == aim) return
        job?.cancelAndJoin()
        taken?.let { model?.takeOut(it) }
        model = null; taken = null; job = null
        aim = id
    }
    fun closeChoice() {
        choosing = false
        if (aim == null) handed = null
    }
    /** Something of it still stands in this conversation's box. */
    fun standsIn(m: ConversationModel): Boolean = model === m && taken?.let(m::holds) == true

    private companion object { const val OFFERS_WAIT = 15_000L }
}

internal val LocalLanding = compositionLocalOf<Landing?> { null }

/** The conversation something shared is for takes it, once. */
@Composable
internal fun LandHere(landing: Landing, id: String, model: ConversationModel, scope: CoroutineScope) {
    val resolver = LocalContext.current.contentResolver
    val due = landing.waitsFor(id)
    LaunchedEffect(due, model) { if (due) landing.land(model, HandedReader(resolver), scope) }
}

/** Over the message box while something shared stands in it. */
@Composable
internal fun HandedStrip(words: String = phoneText("Shared here, not sent yet"), change: () -> Unit) {
    val c = MossTheme.colors
    Row(Modifier.fillMaxWidth().padding(start = 28.dp, end = 16.dp).heightIn(min = 44.dp).testTag("handed-strip"), verticalAlignment = Alignment.CenterVertically) {
        Text(words, style = MossType.footnote, color = c.secondary, modifier = Modifier.weight(1f))
        TextButton(onClick = change, modifier = Modifier.testTag("handed-move")) { Text(phoneText("Choose another"), style = MossType.footnote, color = c.text) }
    }
}

/** One bot or session to choose. */
internal class DoorPlace(val id: String, val title: String, val detail: String? = null, val leading: (@Composable () -> Unit)? = null)

@Composable
internal fun PlaceSheet(title: String, places: List<DoorPlace>, none: String, here: String?, close: () -> Unit, pick: (String) -> Unit) {
    BottomSheet(title, "door-places", close) {
        if (places.isEmpty()) Text(none, style = MossType.line, color = MossTheme.colors.secondary, modifier = Modifier.padding(vertical = 12.dp))
        else SheetGroup { places.forEach { p -> SheetRow(p.title, p.detail, p.id == here, "door-place-${p.id}", leading = p.leading) { pick(p.id) } } }
    }
}
