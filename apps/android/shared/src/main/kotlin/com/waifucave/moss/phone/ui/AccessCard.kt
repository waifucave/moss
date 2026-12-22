package com.waifucave.moss.phone.ui

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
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
data class AccessAbout(val question: String, val lines: List<String>, val mark: AppMarkKind, val letter: String)
enum class AppMarkKind { App, Pointer, Globe }

const val MOUSE_ROW = "opensky:foreground"
const val OWN_BROWSER_ROW = "opensky:browser-extension"
fun appMarkOf(row: String?, access: String? = null): AppMarkKind = when {
    access == "foreground" || row == MOUSE_ROW -> AppMarkKind.Pointer
    row == OWN_BROWSER_ROW -> AppMarkKind.Globe
    else -> AppMarkKind.App
}
fun appLetterOf(name: String): String = name.firstOrNull { it.isLetterOrDigit() }?.uppercase() ?: "?"

/** Null for any other card, and for a broken one: those keep the ordinary drawing. */
fun Card.about(): AccessAbout? {
    if ((access != "app" && access != "foreground") || broken != null) return null
    val question = (fields["title"] as? SealedValue.Text)?.text ?: return null
    val lines = listOfNotNull((fields["reason"] as? SealedValue.Text)?.text, say?.always).filter { it.isNotBlank() }
    return AccessAbout(question, lines, appMarkOf(accessRow, access), appLetterOf(question.substringAfterLast(" to use ")))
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
            AppMarkKind.App -> Text(letter, style = MossType.title.copy(fontWeight = FontWeight.SemiBold), color = c.text)
            AppMarkKind.Pointer -> Icon(MossIcon.Pointer.vector, null, tint = c.text, modifier = Modifier.size(size * 0.56f))
            AppMarkKind.Globe -> Icon(MossIcon.Globe.vector, null, tint = c.text, modifier = Modifier.size(size * 0.56f))
        }
    }
}

/** The small card: the icon, one question, "Always allow", and the other answers behind "More options". */
@Composable
internal fun AccessCard(
    card: Card, about: AccessAbout, icons: AppIcons?, busy: Boolean, note: CardNote?, onAnswer: (CardOption) -> Unit, onSettle: () -> Unit, modifier: Modifier,
    wait: Long, waitKey: Any?, onScrolled: (Boolean, Boolean) -> Unit, refusal: String?, accent: String?,
) {
    val c = MossTheme.colors
    val tint = accent?.let { CardPalette.colour(it, c.dark) }
    var more by remember(card.id, card.hash) { mutableStateOf(false) }
    // A card new to the screen takes no press for a moment, as any card.
    var armed by remember(card.id, card.hash) { mutableStateOf(false) }
    LaunchedEffect(card.id, card.hash, waitKey) { armed = false; delay(maxOf(wait, ARM_MS)); armed = true }
    // All of it is on screen as it is drawn: nothing in it scrolls or is cut.
    LaunchedEffect(card.id, card.hash) { onScrolled(false, true) }
    LaunchedEffect(card.id) { if (about.mark == AppMarkKind.App) icons?.want(card.computer, card.accessRow) }
    val first = card.options.filter { !it.more }.ifEmpty { card.options }
    val rest = if (first.size == card.options.size) emptyList() else card.options.filter { it.more }

    val button: @Composable (CardOption, Modifier) -> Unit = { option, m ->
        val quiet = option.kind == CardOption.Kind.deny
        val press = { if (armed) onAnswer(option) }
        val said = Modifier.semantics { contentDescription = option.label; stateDescription = if (quiet) "Refuses this request" else "Approves this request" }
        val label = Sealed.visible(option.label)
        if (option in rest && !quiet) OutlinedButton(press, m.then(said), enabled = !busy && armed, colors = ButtonDefaults.outlinedButtonColors(contentColor = c.text)) { Text(label) }
        else FilledTonalButton(press, m.then(said), enabled = !busy && armed, colors = ButtonDefaults.filledTonalButtonColors(
            containerColor = if (quiet) c.text.copy(alpha = 0.05f) else (tint ?: c.text).copy(alpha = if (tint != null) (if (c.dark) 0.34f else 0.2f) else if (c.dark) 0.22f else 0.12f),
            contentColor = if (quiet) c.secondary else c.text,
        )) { Text(label) }
    }

    Column(modifier.fillMaxWidth().cardSurface(c).padding(14.dp).alpha(if (note == null || note == CardNote.failed) 1f else 0.75f), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            AppMark(icons?.icon(card.computer, card.accessRow), about.mark, about.letter)
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(Sealed.visible(about.question), style = MossType.title, color = c.text, modifier = Modifier.semantics { heading() })
                for (line in about.lines) Text(Sealed.visible(line), style = MossType.footnote, color = c.secondary)
            }
        }
        refusal?.let { Text(it, style = MossType.footnote, color = c.secondary) }
        if (note != null) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(if (note == CardNote.failed) MossIcon.Alert.vector else MossIcon.Timeout.vector, null, tint = c.secondary, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(6.dp))
                Text(note.text, style = MossType.footnote, color = c.secondary)
            }
            OutlinedButton(onClick = onSettle, modifier = Modifier.fillMaxWidth()) { Text(if (note == CardNote.failed) "Try again" else "Dismiss", color = c.secondary) }
            return@Column
        }
        val toggle: @Composable () -> Unit = {
            if (rest.isNotEmpty()) TextButton(onClick = { more = !more }, contentPadding = PaddingValues(0.dp), modifier = Modifier.testTag("more-options").semantics { stateDescription = if (more) "Shown" else "Hidden" }) {
                Text("More options", style = MossType.line, color = c.secondary)
                Spacer(Modifier.width(4.dp))
                Icon(if (more) MossIcon.ChevronUp.vector else MossIcon.ChevronDown.vector, null, tint = c.secondary, modifier = Modifier.size(16.dp))
            }
        }
        if (largeText()) {
            toggle()
            first.forEach { button(it, Modifier.fillMaxWidth()) }
        } else Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            toggle()
            Spacer(Modifier.weight(1f))
            first.forEach { button(it, Modifier) }
        }
        if (more) {
            // Opened at the end of a conversation, they come into view.
            val here = remember { BringIntoViewRequester() }
            LaunchedEffect(here) { withFrameNanos { }; here.bringIntoView() }
            Column(Modifier.bringIntoViewRequester(here), verticalArrangement = Arrangement.spacedBy(8.dp)) { rest.forEach { button(it, Modifier.fillMaxWidth()) } }
        }
    }
}
