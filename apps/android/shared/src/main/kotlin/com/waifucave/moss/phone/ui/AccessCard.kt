package com.waifucave.moss.phone.ui

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.Card
import com.waifucave.moss.phone.model.CardOption
import com.waifucave.moss.phone.model.SealedValue
import com.waifucave.moss.phone.vm.ARM_MS
import com.waifucave.moss.phone.vm.AppIcons
import com.waifucave.moss.phone.vm.CardNote
import kotlinx.coroutines.delay

/**
 * What a card that asks whether an app, or the person's mouse and keyboard, may be used says (`Card.access`): the engine's one question
 * and its short lines (what to know about the app, how far "Always allow" reaches), and what stands for the app where the environment
 * has no icon of it.
 */
data class AccessAbout(
    val question: String,
    /** What to know about the app ("This app can run commands."), and how far "Always allow" reaches. */
    val lines: List<String>,
    val mark: AppMarkKind,
    /** The app's first letter, on its tile. */
    val letter: String,
    /** What the bot wants to do with it, in one sentence; null from an engine that doesn't say. */
    val does: String? = null,
    /** What the engine wants read before the answer (`Card.say.acts`): in view under the sentence. */
    val open: List<String> = emptyList(),
)
enum class AppMarkKind { App, Pointer, Browser }

const val MOUSE_ROW = "opensky:foreground"
const val OWN_BROWSER_ROW = "opensky:browser-extension"
fun appMarkOf(row: String?, access: String? = null): AppMarkKind = when {
    access == "foreground" || row == MOUSE_ROW -> AppMarkKind.Pointer
    row == OWN_BROWSER_ROW -> AppMarkKind.Browser
    else -> AppMarkKind.App
}
fun appLetterOf(name: String): String = name.firstOrNull { it.isLetterOrDigit() }?.uppercase() ?: "?"

/** Null for any other card, and for a broken one: those keep the ordinary drawing. No letter where the question asks something else about
 *  the person's browser ("Use MOSS's browser instead?"): the tile has the browser's mark then. */
fun Card.about(): AccessAbout? {
    if ((access != "app" && access != "foreground") || broken != null) return null
    fun words(name: String) = (fields[name] as? SealedValue.Text)?.text?.ifBlank { null }
    val question = words("title") ?: return null
    // Whether something is connected or set up names the service, not an app.
    val service = listOf("Connect ", "Set up ").firstOrNull { question.startsWith(it) }?.let { question.removePrefix(it) }
    val line = say?.line
    val acts = if (line == null) emptyList() else say?.acts.orEmpty()
    val lines = buildList {
        if ("reason" !in acts) words("reason")?.let { add(it) }
        // Whatever else the engine sent and didn't say yet, under its own heading.
        if (say != null && line != null) for (name in fields.keys.sorted()) if (name !in say.said && name !in acts && name !in setOf("title", "what", "computer", "source", "reason"))
            words(name)?.let { t -> add(say.labels[name]?.let { "$it: $t" } ?: t) }
        say?.always?.ifBlank { null }?.let { add(it) }
        if (line != null) say?.words?.ifBlank { null }?.let { add(it) }
    }
    return AccessAbout(say?.title ?: question, lines, appMarkOf(accessRow, access), if (service != null) appLetterOf(service) else if (" to use " in question) appLetterOf(question.substringAfterLast(" to use ")) else "",
        does = line ?: words("what"), open = acts.mapNotNull(::words))
}

/** The app's own icon, or its letter; the mouse and keyboard and the person's own browser have their marks. */
@Composable
fun AppMark(icon: ByteArray?, mark: AppMarkKind, letter: String, size: Dp = 40.dp) {
    val c = MossTheme.colors
    val picture = remember(icon) { icon?.let { BitmapFactory.decodeByteArray(it, 0, it.size)?.asImageBitmap() } }
    if (mark == AppMarkKind.App && picture != null) {
        Image(picture, null, Modifier.size(size).testTag("app-icon"), contentScale = ContentScale.Fit)
        return
    }
    Box(Modifier.size(size).background(c.text.copy(alpha = 0.1f), RoundedCornerShape(size * 0.25f)), contentAlignment = Alignment.Center) {
        when (mark) {
            AppMarkKind.App -> if (letter.isEmpty()) BrowserMark(size) else Text(letter, style = MossType.title.copy(fontWeight = FontWeight.SemiBold), color = c.text)
            AppMarkKind.Pointer -> Icon(MossIcon.Pointer.vector, null, tint = c.text, modifier = Modifier.size(size * 0.56f))
            AppMarkKind.Browser -> BrowserMark(size)
        }
    }
}

@Composable
private fun BrowserMark(size: Dp) = Icon(MossIcon.Window.vector, null, tint = MossTheme.colors.text, modifier = Modifier.size(size * 0.56f))

/** The small card: the icon, one question, "Always allow", and the other answers behind "More options". */
@Composable
internal fun AccessCard(
    card: Card, about: AccessAbout, icons: AppIcons?, busy: Boolean, note: CardNote?, onAnswer: (CardOption) -> Unit, onSettle: () -> Unit, modifier: Modifier,
    wait: Long, waitKey: Any?, onScrolled: (Boolean, Boolean) -> Unit, refusal: String?, accent: String?, onOpened: () -> Unit, boxed: Boolean = false, titled: Boolean = true,
) {
    val c = MossTheme.colors
    var more by remember(card.id, card.hash) { mutableStateOf(false) }
    // A card new to the screen takes no press for a moment, as any card; and one that moved as its other answers opened: the second tap
    // of two never lands on an answer.
    var armed by remember(card.id, card.hash) { mutableStateOf(false) }
    LaunchedEffect(card.id, card.hash, waitKey, more) { armed = false; delay(maxOf(wait, ARM_MS)); armed = true }
    // All of it is on screen as it is drawn: nothing in it scrolls or is cut.
    LaunchedEffect(card.id, card.hash) { onScrolled(false, true) }
    LaunchedEffect(card.id) { if (about.mark == AppMarkKind.App) icons?.want(card.computer, card.accessRow) }
    val first = card.options.filter { !it.more }.ifEmpty { card.options }
    val rest = if (first.size == card.options.size) emptyList() else card.options.filter { it.more }

    val button: @Composable (CardOption, Modifier) -> Unit = { option, m ->
        val quiet = option.kind == CardOption.Kind.deny
        val press = { if (armed && card.away == null) onAnswer(option) }
        val said = Modifier.semantics { contentDescription = option.label; stateDescription = if (quiet) "Refuses this request" else "Approves this request" }
        val label = Sealed.visible(option.label)
        FilledTonalButton(press, m.then(said), enabled = !busy && armed && card.away == null, colors = answerColours(accent, quiet)) { Text(label, style = MossType.chat) }
    }

    Column(if (boxed) modifier.fillMaxWidth() else modifier.fillMaxWidth().cardSurface(c).padding(14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            AppMark(icons?.icon(card.computer, card.accessRow), about.mark, about.letter)
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                if (titled) Text(Sealed.visible(about.question), style = MossType.title, color = c.text, modifier = Modifier.semantics { heading() })
                about.does?.let { Text(Sealed.visible(it), style = MossType.chat, color = c.text) }
                for (line in if (about.does == null) about.lines else about.open) Text(Sealed.visible(line), style = MossType.footnote, color = c.quiet)
            }
        }
        refusal?.let { Text(it, style = MossType.footnote, color = c.quiet) }
        if (note != null) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(if (note == CardNote.failed) MossIcon.Alert.vector else MossIcon.Timeout.vector, null, tint = c.quiet, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(6.dp))
                Text(note.text, style = MossType.footnote, color = c.quiet)
            }
            OutlinedButton(onClick = onSettle, modifier = Modifier.fillMaxWidth()) { Text(if (note == CardNote.failed) "Try again" else "Dismiss", color = c.quiet) }
            return@Column
        }
        CardAway(card)
        val toggle: @Composable () -> Unit = {
            if (rest.isNotEmpty() || (about.does != null && about.lines.isNotEmpty())) TextButton(onClick = { more = !more }, contentPadding = PaddingValues(0.dp), modifier = Modifier.testTag("more-options").semantics { stateDescription = if (more) "Shown" else "Hidden" }) {
                Text(if (rest.isEmpty()) "Details" else "More options", style = MossType.line, color = c.quiet)
                Spacer(Modifier.width(4.dp))
                Icon(if (more) MossIcon.ChevronUp.vector else MossIcon.ChevronDown.vector, null, tint = c.quiet, modifier = Modifier.size(16.dp))
            }
        }
        if (largeText()) {
            toggle()
            first.forEach { button(it, Modifier.fillMaxWidth()) }
        } else if (first.size > 1 && rest.isNotEmpty()) {
            // Two answers in view and more behind: a row is too narrow for them.
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                first.forEach { button(it, Modifier.fillMaxWidth()) }
                toggle()
            }
        } else Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            toggle()
            Spacer(Modifier.weight(1f))
            first.forEach { button(it, Modifier) }
        }
        if (more) {
            LaunchedEffect(Unit) { withFrameNanos { }; onOpened() }
            // With the other answers, where the card says what the bot wants: what to know about the app, and how far "Always allow" reaches.
            if (about.does != null) Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                for (line in about.lines) Text(Sealed.visible(line), style = MossType.footnote, color = c.quiet)
            }
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) { rest.forEach { button(it, Modifier.fillMaxWidth()) } }
        }
    }
}
