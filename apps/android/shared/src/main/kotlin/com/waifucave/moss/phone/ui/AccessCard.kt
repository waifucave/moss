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
import androidx.compose.ui.platform.LocalConfiguration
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
import com.waifucave.moss.phone.model.QUESTION_ROW
import com.waifucave.moss.phone.model.SealedValue
import com.waifucave.moss.phone.model.UNLOCK_ROW
import com.waifucave.moss.phone.vm.ARM_MS
import com.waifucave.moss.phone.vm.CardsModel
import com.waifucave.moss.phone.vm.CardNote
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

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
    /** What macOS asks, in its own words, on a card about a question of its: in a box of its own, apart from what the bot and MOSS say. */
    val asks: String? = null,
    /** What "Always allow" would do, on such a card: in view under that box. */
    val reach: String? = null,
)
enum class AppMarkKind { App, Pointer, Browser, Lock, Question }

const val MOUSE_ROW = "opensky:foreground"
const val OWN_BROWSER_ROW = "opensky:browser-extension"
fun appMarkOf(row: String?, access: String? = null): AppMarkKind = when {
    row == UNLOCK_ROW -> AppMarkKind.Lock
    row == QUESTION_ROW -> AppMarkKind.Question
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
    // Who may open a whole Mac, or answer macOS on it, without a card stands in view, and not behind a control.
    val ofMac = accessRow == QUESTION_ROW && line != null
    val locked = ofMac || (accessRow == UNLOCK_ROW && line != null)
    val always = if (locked) say?.always?.ifBlank { null } else null
    val asks = if (ofMac) words("detail")?.removePrefix("macOS: ") else null
    val lines = buildList {
        if ("reason" !in acts) words("reason")?.let { add(it) }
        // Whatever else the engine sent and didn't say yet, under its own heading.
        if (say != null && line != null) for (name in fields.keys.sorted()) if (name !in say.said && name !in acts && name !in setOf("title", "what", "computer", "source", "reason"))
            words(name)?.let { t -> add(say.labels[name]?.let { "$it: $t" } ?: t) }
        if (!locked) say?.always?.ifBlank { null }?.let { add(it) }
        if (line != null) say?.words?.ifBlank { null }?.let { add(it) }
    }
    return AccessAbout(say?.title ?: question, lines, appMarkOf(accessRow, access), if (service != null) appLetterOf(service) else if (" to use " in question) appLetterOf(question.substringAfterLast(" to use ")) else "",
        does = line ?: words("what"), open = acts.filter { !ofMac || it != "detail" }.mapNotNull(::words) + listOfNotNull(always.takeIf { !ofMac }), asks = asks, reach = always.takeIf { ofMac })
}

/** In dp: a phone lower than this hasn't the room for the password and three answers under each other. */
private const val SHORT_SCREEN = 740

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
            AppMarkKind.Lock -> Icon(MossIcon.Lock.vector, null, tint = c.text, modifier = Modifier.size(size * 0.56f))
            AppMarkKind.Question -> Icon(MossIcon.Question.vector, null, tint = c.text, modifier = Modifier.size(size * 0.56f))
        }
    }
}

@Composable
private fun BrowserMark(size: Dp) = Icon(MossIcon.Window.vector, null, tint = MossTheme.colors.text, modifier = Modifier.size(size * 0.56f))

/** The small card: the icon, one question, "Always allow", and the other answers behind "More options". */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun AccessCard(
    card: Card, about: AccessAbout, model: CardsModel?, busy: Boolean, note: CardNote?, onAnswer: (CardOption) -> Unit, onSettle: () -> Unit, modifier: Modifier,
    wait: Long, waitKey: Any?, onScrolled: (Boolean, Boolean) -> Unit, refusal: String?, accent: String?, onOpened: () -> Unit, boxed: Boolean = false, titled: Boolean = true,
) {
    val c = MossTheme.colors
    val icons = model?.icons
    val scope = rememberCoroutineScope()
    val unlock = about.mark == AppMarkKind.Lock
    val entry = if (unlock) model?.unlocks?.get(card) else null
    val field = entry?.about?.takeIf { it.field }
    val slot = remember(card, model) { FieldSlot() }
    if (unlock && note == null) LaunchedEffect(model, card) { model?.readUnlock(card) }
    var more by remember(card.id, card.hash) { mutableStateOf(false) }
    // A card new to the screen takes no press for a moment, as any card; and one that moved as its other answers opened: the second tap
    // of two never lands on an answer.
    var armed by remember(card.id, card.hash) { mutableStateOf(false) }
    LaunchedEffect(card.id, card.hash, waitKey, more, field, entry?.said) { armed = false; delay(maxOf(wait, ARM_MS)); armed = true }
    // All of it is on screen as it is drawn: nothing in it scrolls or is cut.
    LaunchedEffect(card.id, card.hash) { onScrolled(false, true) }
    LaunchedEffect(card.id) { if (about.mark == AppMarkKind.App) icons?.want(card.computer, card.accessRow) }
    val first = card.options.filter { !it.more }.ifEmpty { card.options }
    val rest = if (first.size == card.options.size) emptyList() else card.options.filter { it.more }

    // A line of the engine's: on a card that asks to unlock a screen, or about a question of macOS, it is said in the phone's language.
    fun line(text: String) = Sealed.visible(if (unlock || about.mark == AppMarkKind.Question) unlockWords(text) else text)
    val button: @Composable (CardOption, Modifier) -> Unit = { option, m ->
        val refuses = option.kind == CardOption.Kind.deny
        // On a question of macOS only its own buttons are filled: "Always allow" is MOSS's answer, as quiet as "Not now".
        val quiet = refuses || (about.mark == AppMarkKind.Question && !card.ofMacOS(option))
        val yes = unlock && option.kind == CardOption.Kind.approve
        val ready = !busy && armed && card.away == null && (!yes || entry?.about != null)
        val press: () -> Unit = {
            if (ready) {
                if (yes && field != null && model != null) {
                    scope.launch(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) {
                        model.answer(card, option, slot.field?.take())
                    }
                } else {
                    slot.field?.wipe()
                    onAnswer(option)
                }
            }
        }
        val label = Sealed.visible(card.phoneLabelOf(option))
        val said = Modifier.semantics { contentDescription = if (unlock) label else card.phoneLabelOf(option); stateDescription = if (refuses) phoneText("Refuses this request") else phoneText("Approves this request") }
        val padding = if (unlock) PaddingValues(horizontal = 16.dp, vertical = 8.dp) else ButtonDefaults.ContentPadding
        FilledTonalButton(press, m.then(said), enabled = ready, colors = answerColours(accent, quiet), contentPadding = padding) { Text(label, style = MossType.chat) }
    }

    Column(if (boxed) modifier.fillMaxWidth() else modifier.fillMaxWidth().cardSurface(c).padding(14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            AppMark(icons?.icon(card.computer, card.accessRow), about.mark, about.letter)
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                if (titled) Text(line(about.question), style = MossType.title, color = c.text, modifier = Modifier.semantics { heading() })
                about.does?.let { Text(line(it), style = MossType.chat, color = c.text) }
                for (said in if (about.does == null) about.lines else if (about.asks != null) emptyList() else about.open) Text(line(said), style = MossType.footnote, color = c.quiet)
            }
        }
        // The bot's own words, macOS's in their box, and what "Always allow" would do. (The bot's words and macOS's stay as they are, in any language.)
        about.asks?.let { asks ->
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                for (said in about.open) Text(Sealed.visible(said), style = MossType.footnote, color = c.quiet)
                Column(Modifier.fillMaxWidth().background(c.text.copy(alpha = 0.06f), RoundedCornerShape(12.dp)).padding(horizontal = 12.dp, vertical = 10.dp).testTag("macos-asks"), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(phoneText("macOS asks"), style = MossType.footnote.copy(fontWeight = FontWeight.SemiBold), color = c.quiet)
                    Text(Sealed.visible(asks), style = MossType.chat, color = c.text)
                }
                about.reach?.let { Text(line(it), style = MossType.footnote, color = c.quiet) }
            }
        }
        refusal?.let { Text(phoneText(it), style = MossType.footnote, color = c.quiet) }
        if (note != null) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(if (note == CardNote.failed) MossIcon.Alert.vector else MossIcon.Timeout.vector, null, tint = c.quiet, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(6.dp))
                Text(phoneText(note.text), style = MossType.footnote, color = c.quiet)
            }
            OutlinedButton(onClick = onSettle, modifier = Modifier.fillMaxWidth()) { Text(if (note == CardNote.failed) phoneText("Try again") else phoneText("Dismiss"), color = c.quiet) }
            return@Column
        }
        CardAway(card)
        if (field != null && !LocalEntryCovered.current) key(slot) {
            val name = Sealed.visible(field.computer)
            val label = phoneText("Password for {0}", name)
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(label, style = MossType.footnote, color = c.quiet)
                PrivateKeyField(slot, label, "", Modifier.fillMaxWidth(), showPassword = true, enabled = !busy)
                if (field.kept) Text(phoneText("Always allow needs no password: {0} keeps one.", name), style = MossType.footnote, color = c.quiet, modifier = Modifier.testTag("unlock-kept"))
                entry.said?.let { Text(line(it), style = MossType.footnote, color = c.quiet, modifier = Modifier.testTag("unlock-said")) }
            }
        } else if (entry != null && entry.about == null && model != null) {
            TextButton(onClick = { scope.launch { model.readUnlock(card) } }) { Text(phoneText("Couldn’t load the request. Try again.")) }
        }
        val toggle: @Composable () -> Unit = {
            if (rest.isNotEmpty() || (about.does != null && about.lines.isNotEmpty())) TextButton(onClick = { more = !more }, contentPadding = PaddingValues(0.dp), modifier = Modifier.testTag("more-options").semantics { stateDescription = if (more) phoneText("Shown") else phoneText("Hidden") }) {
                Text(if (rest.isEmpty()) phoneText("Details") else phoneText("More options"), style = MossType.line, color = c.quiet)
                Spacer(Modifier.width(4.dp))
                Icon(if (more) MossIcon.ChevronUp.vector else MossIcon.ChevronDown.vector, null, tint = c.quiet, modifier = Modifier.size(16.dp))
            }
        }
        // In a column MOSS's own answers stand a little apart from macOS's buttons over them.
        val own = if (first.any(card::ofMacOS)) first.firstOrNull { !card.ofMacOS(it) } else null
        val inColumn: @Composable (CardOption) -> Unit = { button(it, Modifier.padding(top = if (it == own) 10.dp else 0.dp).fillMaxWidth()) }
        if (largeText()) {
            toggle()
            first.forEach { inColumn(it) }
        } else if ((unlock || about.asks != null) && first.size > 2 && LocalConfiguration.current.screenHeightDp < SHORT_SCREEN) {
            // On a short screen those that fit beside each other share a row, so "Not now" stays in view too.
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                // (Each as wide as its words: in equal parts of a row "Always allow" would break.)
                first.forEach { button(it, Modifier) }
            }
        } else if (first.size > 2 || (first.size > 1 && rest.isNotEmpty())) {
            // Three answers in view, or two and more behind: a row is too narrow for them.
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                first.forEach { inColumn(it) }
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
