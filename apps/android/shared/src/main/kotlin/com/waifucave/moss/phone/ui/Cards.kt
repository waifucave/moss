package com.waifucave.moss.phone.ui

import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.foundation.ScrollState
import androidx.compose.ui.platform.testTag
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.foundation.clickable
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.layout.onGloballyPositioned
import com.waifucave.moss.phone.model.CardChild
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.Constraints
import com.waifucave.moss.phone.model.Card
import com.waifucave.moss.phone.model.CardOption
import com.waifucave.moss.phone.model.SealedValue
import com.waifucave.moss.phone.model.humanLabel
import com.waifucave.moss.phone.vm.ARM_MS
import com.waifucave.moss.phone.vm.CardNote
import com.waifucave.moss.phone.vm.CardsModel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/** An answer's look on every card, the iPhone's: whatever says yes stands filled in the bot's own bright colour, the refusal is grey. A bot
 *  with no colour wears the text's own. */
@Composable
internal fun answerColours(accent: String?, quiet: Boolean): ButtonColors {
    val c = MossTheme.colors
    val fill = CardPalette.answer(accent, c.dark) ?: c.text
    val rest = c.text.copy(alpha = if (c.dark) 0.12f else 0.07f)
    return ButtonDefaults.filledTonalButtonColors(containerColor = if (quiet) rest else fill, contentColor = if (quiet) c.quiet else CardPalette.inkFor(fill),
        disabledContainerColor = rest, disabledContentColor = c.quiet.copy(alpha = 0.6f))
}

/**
 * What a card draws: the sealed text with control characters and bidirectional marks made visible as escapes (`\u{202E}`), so
 * what the person approves is what runs; and a field too long for its space is cut openly, never silently.
 */
object Sealed {
    fun visible(s: String): String {
        val out = StringBuilder()
        var i = 0
        while (i < s.length) {
            val v = s.codePointAt(i)
            val bidi = v in 0x202A..0x202E || v in 0x2066..0x2069 || v == 0x200E || v == 0x200F || v == 0x061C
            val control = (v < 0x20 && v != 0x0A && v != 0x09) || v in 0x7F..0x9F || v == 0x200B || v == 0xFEFF
            // Marks and blanks that draw nothing at all (a soft hyphen, word joiners, fillers, tag characters).
            val blank = v == 0xAD || v == 0x180E || v in 0x2060..0x2064 || v == 0x2800 || v == 0x3164 || v == 0x115F || v == 0x1160 || v in 0xE0000..0xE007F
            if (bidi || control || blank) out.append("\\u{").append(Integer.toHexString(v).uppercase()).append("}") else out.appendCodePoint(v)
            i += Character.charCount(v)
        }
        return out.toString()
    }

    data class Cut(val shown: String, val hiddenCount: Int)
    /** The first `limit` characters (escaped), and how many were left out. */
    fun cut(s: String, limit: Int): Cut {
        val v = visible(s)
        return if (v.length <= limit) Cut(v, 0) else Cut(v.take(limit), v.length - limit)
    }

    data class LineCut(val shown: String, val hiddenLines: Int, val hiddenChars: Int)
    /** At most `lines` lines and `limit` characters (escaped), and how much was left out of each. */
    fun cutLines(s: String, limit: Int, lines: Int): LineCut {
        val v = visible(s)
        val all = v.split('\n')
        val byLines = if (all.size > lines) all.take(lines).joinToString("\n") else v
        val shown = byLines.take(limit)
        return LineCut(shown, maxOf(0, all.size - lines), maxOf(0, v.length - shown.length))
    }
}

/**
 * The sealed fields the protocol names (`CARD_FIELD_NAMES`, `packages/protocol/src/approvals.ts`), in its order: the order they are
 * drawn in (a test reads that list from the protocol). Any other field follows them, by name: no field is ever left out. The
 * headings are for a card the engine sent without its own (`Card.say`).
 */
val CARD_FIELDS = listOf("title", "what", "command", "computer", "risk", "reason", "source", "host", "paths", "detail", "expires", "rule")
val CARD_FIELD_LABELS = mapOf(
    "title" to "What", "what" to "Tool", "command" to "Command", "computer" to "Environment", "risk" to "Risk", "reason" to "Why",
    "source" to "From", "host" to "Site", "paths" to "Files", "detail" to "Details", "expires" to "Expires", "rule" to "What Always would keep",
)

/** How many lines of a value show before "Show all". */
const val VALUE_LINES = 6
/** How much of the page a card takes at most (its box in the conversation takes the same): its words scroll in what its answers leave of that, so the answers
 *  never have to be looked for. */
internal const val PART_OF_PAGE = 0.62f
/** What its words keep at least, however large its answers stand. */
private val WORDS_LEAST = 96.dp

/** A card's words over its answers, the first two of [content]: the answers take what they need, the words what is left of [room]. */
@Composable
private fun WordsOverAnswers(room: Dp, modifier: Modifier, content: @Composable () -> Unit) = Layout(content, modifier) { parts, limits ->
    val free = limits.copy(minHeight = 0, maxHeight = Constraints.Infinity)
    val answers = parts[1].measure(free)
    val words = parts[0].measure(free.copy(maxHeight = maxOf(room.roundToPx() - answers.height, WORDS_LEAST.roundToPx())))
    layout(maxOf(words.width, answers.width), words.height + answers.height) {
        words.place(0, 0)
        answers.place(0, words.height)
    }
}

/** What the thing asked for costs, as the engine says it on the card. */
private fun Card.price(): String? = (fields["source"] as? SealedValue.Rows)?.rows?.firstOrNull { it.label == "Price" }?.value

/** Every field the card carries, in the order they are drawn. */
fun Card.drawnNames(): List<String> = CARD_FIELDS.filter { it in fields } + fields.keys.filter { it !in CARD_FIELDS }.sorted()

/** A field's heading: the engine's own, else the one this phone knows, else its name as words. */
fun Card.fieldLabel(name: String): String = say?.labels?.get(name) ?: CARD_FIELD_LABELS[name] ?: humanLabel(name)

private fun Card.words(name: String): String? = (fields[name] as? SealedValue.Text)?.text

/** The words at the top: the engine's short question, else its sentence, else the card's title. */
fun Card.heading(): String = say?.title ?: say?.ask ?: words("title") ?: phoneText("Needs your answer")

/** The lines right under the heading, in ordinary words: a title that says more than the sentence, and what the card asks (a
 *  long one is a field of its own, so the buttons stay on screen). */
fun Card.headLines(): List<String> = if (say?.line != null) emptyList() else listOf("title", "what").filter { name ->
    val t = words(name) ?: return@filter false
    if (say?.said?.contains(name) == true || fields.getValue(name).isCut()) return@filter false
    name == "what" || (say != null && t != heading())
}

/**
 * What "Always" would keep, in one line: the engine's, else from the rule an older engine sent as a table. Only the kinds of rule this
 * phone can say as the engine does (`alwaysLine` in card-words.ts; `CardReadableTest` holds them together): any other keeps its table.
 */
fun Card.alwaysLine(): String? {
    if (options.none { it.rememberAlways }) return null
    say?.always?.let { return it }
    val rows = (fields["rule"] as? SealedValue.Rows)?.rows ?: return null
    val v = rows.associate { it.label to it.value }
    if (rows.size != 4) return null
    val target = v["target"] ?: return null
    val bot = v["bot"] ?: return null
    val on = (v["computers"] ?: return null).split("\n").filter { it.isNotEmpty() }.joinToString(" and ").let { if (it.isEmpty()) "" else " on $it" }
    val act = when (v["kind"]) {
        "command" -> "run exactly this command$on, in any folder"
        "file" -> "change $target$on"
        "tool" -> if (target.startsWith("Start ")) "start ${target.removePrefix("Start ")}$on" else "use $target$on, whatever it is given"
        else -> return null
    }
    return "Always: ${if (bot.isEmpty()) "your own sessions" else humanLabel(bot)} may $act"
}

/** The fields the sentences already say in full: kept behind "Show everything". */
fun Card.saidNames(): List<String> = drawnNames().filter { name ->
    when {
        name == "rule" -> alwaysLine() != null
        say != null -> name in say.said
        else -> name == "computer" && footerComputer() != null
    }
}
/** What "Show everything" adds: those fields, less what is on the card in the very same words. */
internal fun Card.behind(): List<String> = acts().let { open -> saidNames().filter { it !in open && if (say == null) it != "computer" else it != "title" || (words("title") != heading() && words("title") != say.ask) } }

/** A command, a file or a folder says what it is; any other field that stands open keeps its heading (a `command` may be a model, or a bot's instructions). */
internal fun Card.saysItself(name: String): Boolean = (name == "command" || name == "paths") && fieldLabel(name) in setOf("Command", "Files", "Folder", "File")

/**
 * What stands open on the card: the engine's own list, else the command to run or the one file or folder to change, without which the
 * sentence says too little to answer. (Without the list only on a card for a tool: elsewhere a field of that name is something longer.)
 */
fun Card.acts(): List<String> {
    say?.acts?.let { all -> return all.filter { it in fields } }
    if (kind != "tool" && kind != "agent-permission") return emptyList()
    return bodyNames().filter { it == "command" || (it == "paths" && ((fields[it] as? SealedValue.ListOf)?.items?.size ?: 1) == 1) }
}

/** The fields drawn under the heading, each with its own. */
fun Card.bodyNames(): List<String> {
    val top = headLines().toSet() + saidNames()
    return drawnNames().filter { it !in top && !(it == "title" && words("title") == heading()) }
}

/** How a checkbox label reads, to find two that read the same: on one line, trimmed, and every run of spaces folded to one. */
fun sameReading(label: String): String = CardChild.oneLine(Sealed.visible(label)).replace("⏎", " ").trim().replace(Regex("\\s+"), " ")

/** Each checkbox's words, one line each: two that read the same carry their ids, one with no name goes by its id. */
fun Card.childLines(): Map<String, String> {
    val times = children.groupingBy { sameReading(it.label) }.eachCount()
    return children.associate { ch ->
        val same = sameReading(ch.label)
        val line = CardChild.oneLine(Sealed.visible(ch.label))
        ch.id to if (same.isEmpty()) ch.id else if (times.getValue(same) > 1) "$line (${ch.id})" else line
    }
}

/** The name the checkboxes go by where a field's name would (opening them when they are cut). */
const val CHILDREN_FIELD = "children"

/** A checkbox label longer than this may not fit the card's area whole: it counts as seen once its end was. */
const val LONG_CHILD_LABEL = 200
private const val LIST_SHOWN = 8
private const val ITEM_LINES = 2
private const val ITEM_CHARS = 300
private const val ROW_LINES = 3
private const val ROW_CHARS = 300

private fun SealedValue.isCut(): Boolean {
    fun past(s: String, chars: Int, lines: Int) = Sealed.cutLines(s, chars, lines).let { it.hiddenLines > 0 || it.hiddenChars > 0 }
    return when (this) {
        is SealedValue.Text -> past(text, TEXT_CHARS, VALUE_LINES)
        is SealedValue.Code -> past(code, if (isProse) TEXT_CHARS else CODE_CHARS, VALUE_LINES)
        is SealedValue.ListOf -> items.size > LIST_SHOWN || items.any { past(it, ITEM_CHARS, ITEM_LINES) }
        is SealedValue.Rows -> rows.size > LIST_SHOWN || rows.any { past(it.value, ROW_CHARS, ROW_LINES) || past(it.label, 120, 1) }
        is SealedValue.Picture -> false
    }
}

/**
 * The fields a card shows cut (some lines, characters or items left out until "Show all" is pressed). Its buttons take no
 * answer until each of them has been opened once (`CardsModel.answer` refuses until then): what the person approves is
 * what they could read.
 */
fun Card.cutFields(): Set<String> = (bodyNames() + acts()).filter { fields.getValue(it).isCut() }.toSet() + (if (children.size > LIST_SHOWN) setOf(CHILDREN_FIELD) else emptySet())
private const val TEXT_CHARS = 600
private const val CODE_CHARS = 800

/** Without the engine's words, the environment goes in the footer when it is plain text. */
internal fun Card.footerComputer(): SealedValue.Text? = if (say != null) null else fields["computer"] as? SealedValue.Text

/**
 * A pending card: small, never raw JSON. One plain sentence of what is asked, the parts it is about, and its answers.
 *
 * Known or not, a card is drawn from what it holds (`Decode.card`): every field under a heading, every answer a button. The engine's
 * own words (`Card.say`) come first; without them this phone's. Only a broken card offers no approval, and says what is wrong.
 */
@Composable
fun CardView(
    card: Card, busy: Boolean, note: CardNote?, onAnswer: (CardOption) -> Unit, onSettle: () -> Unit, modifier: Modifier = Modifier,
    changed: Boolean = false,
    /** The model's wait for this card (`CardsModel.waitLeft`) and what keys it (`CardsModel.armedAt`): the model refuses a
     *  press inside it; the buttons show it. */
    wait: Long = 0L, waitKey: Any? = null,
    /** Told each field the person opens (`CardsModel.opened`), so the model knows too. */
    onOpen: (String) -> Unit = {},
    /** Told whether the values area overflows and whether it has been scrolled to its end (`CardsModel.scrolled`). */
    onScrolled: (overflows: Boolean, reachedEnd: Boolean) -> Unit = { _, _ -> },
    /** Why the model refused the last press on this card, in one line ("Wait a moment", "Open the rest first"). */
    refusal: String? = null,
    /** A plugin OK's checkboxes: whether each is ticked now (`CardsModel.isTicked`), and ticking one (kept in the model). */
    ticked: (String) -> Boolean = { id -> card.children.any { it.id == id && it.checked } },
    onTick: (String) -> Unit = {},
    /** The boxes of an opened cut checkbox list seen so far (`CardsModel.boxesSeen`), and the report of one more. */
    boxesSeen: Set<String> = emptySet(),
    onBoxSeen: (String) -> Unit = {},
    /** The bot's own colour (`CardPalette`), which its card's approvals wear as its other cards do; null: the plain one. */
    accent: String? = null,
    /** The app icons and the private entry on a screen's unlock card. */
    model: CardsModel? = null,
    /** Its other answers were opened, and are laid out: the screen brings the card wholly into view. */
    onOpened: () -> Unit = {},
    /** It stands in the message box ([PermissionBox]), whose ground it wears. */
    boxed: Boolean = false,
    /** False: its title stands whole in the line right over it ([NotificationsPage]). */
    titled: Boolean = true,
) {
    card.about()?.let { return AccessCard(card, it, model, busy, note, onAnswer, onSettle, modifier, wait, waitKey, onScrolled, refusal, accent, onOpened, boxed, titled) }
    val c = MossTheme.colors
    var everything by remember(card.id, card.hash) { mutableStateOf(false) }
    val behind = remember(card) { card.behind() }
    val acts = remember(card) { card.acts() }
    val rest = remember(card) { card.bodyNames().filter { it !in acts } }
    val now = nowMs()
    // A card the person's own turn raised never expires (`expiresAt` reads as never): it says nothing.
    // A closed card (expired, answered elsewhere) says nothing of time left; a failed one is still waiting.
    val left = if (card.expiresAt != Long.MAX_VALUE && (note == null || note == CardNote.failed)) (card.expiresAt - now) / 1000 else 0L
    val always = card.alwaysLine()
    val hasDetails = rest.isNotEmpty() || behind.isNotEmpty() || always != null || card.say?.words != null || card.footerComputer() != null || left > 0
    // Something is cut short and has to be opened before the card can be allowed: then the details stand open from the start.
    var pressed by remember(card.id, card.hash) { mutableStateOf<Boolean?>(null) }
    val large = largeText()
    var expanded by remember(card.id, card.hash) { mutableStateOf(setOf<String>()) }
    val openField: (String) -> Unit = { name -> if (name !in expanded) { expanded = expanded + name; onOpen(name) } }
    val cut = remember(card) { card.cutFields() }
    val unopened = cut - expanded
    val details = pressed ?: (cut - acts.toSet() - CHILDREN_FIELD).isNotEmpty()
    // A cut checkbox list counts only when every box, by id, has been wholly on screen (the model holds the same rule).
    val boxesOk = CHILDREN_FIELD !in cut || boxesSeen.containsAll(card.children.map { it.id })
    // The card's words scroll in what its answers leave of its part of the page: the buttons wait until they have been
    // scrolled to its end once (every field has been on screen), with a cue while there is more below. When all fits,
    // nothing waits.
    val fieldsScroll = remember(card.id, card.hash) { ScrollState(0) }
    var reachedEnd by remember(card.id, card.hash) { mutableStateOf(false) }
    val measured = fieldsScroll.maxValue != Int.MAX_VALUE
    val overflows = measured && fieldsScroll.maxValue > 0
    LaunchedEffect(fieldsScroll) {
        snapshotFlow { fieldsScroll.maxValue != Int.MAX_VALUE && fieldsScroll.value >= fieldsScroll.maxValue }.first { it }
        reachedEnd = true
    }
    LaunchedEffect(card.id, card.hash, measured, overflows, reachedEnd) { if (measured) onScrolled(overflows, reachedEnd) }
    val scrolledEnough = measured && (!overflows || reachedEnd)
    // A card new to the screen, or whose content just changed, takes no press for a moment: a tap meant for what was
    // there before never answers it.
    var armed by remember(card.id, card.hash) { mutableStateOf(false) }
    var drawnBefore by remember(card.id, card.hash) { mutableStateOf(false) }
    LaunchedEffect(card.id, card.hash, waitKey) {
        armed = false
        delay(maxOf(wait, if (drawnBefore) 0L else ARM_MS))
        drawnBefore = true
        armed = true
    }
    val field: @Composable (String, Boolean) -> Unit = { name, headed ->
        card.fields[name]?.let { value ->
            val open = name in expanded || name !in cut
            Labelled(if (headed) Sealed.visible(phoneText(card.fieldLabel(name))) else null) {
                // Each value in a visible box of its own: a line in a value can never read as one of the app's labels.
                Box(Modifier.fillMaxWidth().background(if (c.dark) c.cardGround else c.text.copy(alpha = 0.05f), RoundedCornerShape(10.dp)).padding(10.dp).testTag("card-value:$name")) {
                    Value(name, phoneText(card.fieldLabel(name)), value, open) { openField(name) }
                }
            }
        }
    }
    val room = LocalConfiguration.current.screenHeightDp.dp * PART_OF_PAGE - 32.dp
    WordsOverAnswers(room, if (boxed) modifier.fillMaxWidth() else modifier.fillMaxWidth().cardSurface(c).padding(14.dp)) {
        Column(Modifier.fillMaxWidth().verticalScroll(fieldsScroll).testTag("card-values")) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (titled) Text(Sealed.visible(cardWords(card.heading())), style = MossType.title, color = c.text, modifier = Modifier.semantics { heading() })
            card.say?.line?.let { Text(Sealed.visible(cardWords(it)), style = MossType.chat, color = c.text) }
            for (name in card.headLines()) Text(Sealed.visible((card.fields[name] as SealedValue.Text).text), style = MossType.chat, color = c.text)
        }
        // What it is done to stands on the card, everything else behind Details: however much they hold, the buttons stay on screen.
        Column(
            Modifier.fillMaxWidth().padding(top = if (acts.isNotEmpty() || hasDetails || card.children.isNotEmpty()) 12.dp else 0.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
        for (name in acts) field(name, !card.saysItself(name))
        if (hasDetails) DetailsPill(details) { pressed = !details }
        if (hasDetails && details) {
            for (name in rest) field(name, true)
            if (everything) for (name in behind) field(name, true)
            card.say?.words?.let { Text(Sealed.visible(it), style = MossType.footnote, color = c.quiet) }
            // What "Always" would keep.
            always?.let { Text(Sealed.visible(cardWords(it)), style = MossType.footnote, color = c.quiet) }
            // The foot: which environment, and how long the card has left.
            if (behind.isNotEmpty() || card.footerComputer() != null || left > 0) Row(verticalAlignment = Alignment.CenterVertically) {
                card.footerComputer()?.let {
                    Icon(MossIcon.Monitor.vector, null, tint = c.quiet, modifier = Modifier.size(14.dp))
                    Spacer(Modifier.width(4.dp))
                    Text(phoneText("on {0}", Sealed.visible(it.text)), style = MossType.caption, color = c.quiet)
                }
                if (behind.isNotEmpty()) TextButton(onClick = { everything = !everything }, contentPadding = PaddingValues(0.dp), modifier = Modifier.testTag("show-everything")) {
                    Text(if (everything) phoneText("Show less") else phoneText("Show everything"), style = MossType.caption.copy(textDecoration = TextDecoration.Underline), color = c.quiet)
                }
                Spacer(Modifier.weight(1f))
                if (left > 0) Text(phoneText("Expires in {0} min", maxOf(1, left / 60)), style = MossType.caption, color = c.quiet)
            }
        }
        // A plugin OK's checkboxes, one per child, last in the values (so passed, and scrolled past, on the way to the
        // buttons), as the desktop draws them: a ticked one is covered by Allow. More than eight are cut like a list.
        if (card.children.isNotEmpty()) {
            val lines = remember(card) { card.childLines() }
            val open = CHILDREN_FIELD in expanded || card.children.size <= LIST_SHOWN
            // In an opened cut list each box reports itself once wholly on screen with the scroll at rest: all must be,
            // not only the list's end, before an approve. Whether each box is wholly visible is noted after layout in a
            // plain map (no state written during layout), and reported only once the scroll has settled.
            val reporting = CHILDREN_FIELD in expanded && card.children.size > LIST_SHOWN
            val whollyShown = remember(card.id, card.hash) { HashMap<String, Boolean>() }
            if (reporting) LaunchedEffect(card.id, card.hash) {
                snapshotFlow { fieldsScroll.value to fieldsScroll.isScrollInProgress }.collect { (_, moving) ->
                    if (moving) return@collect
                    withFrameNanos {} // a settled frame: the positions noted are this frame's
                    whollyShown.filterValues { it }.keys.forEach(onBoxSeen)
                }
            }
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(phoneText("Allow covers the ticked ones"), style = MossType.caption, color = c.quiet)
                (if (open) card.children else card.children.take(LIST_SHOWN)).forEach { kid ->
                    val line = lines[kid.id] ?: kid.id
                    val on = ticked(kid.id)
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp)
                            .toggleable(on, enabled = !busy && note == null, role = Role.Checkbox) { onTick(kid.id) }
                            .semantics { contentDescription = line }
                            .testTag("child-${kid.id}")
                            .then(if (reporting) Modifier.onGloballyPositioned { at ->
                                // Clipped to every parent (the values area, the list, the window): whole when nothing is cut off.
                                // Not checked: being covered by a dialog or the keyboard. Accepted, because a box counts only
                                // after the person's own scroll has come to rest with it there.
                                // A label that may be taller than the area is seen once its last line was.
                                val seen = if (at.isAttached) at.boundsInWindow() else null
                                whollyShown[kid.id] = seen != null && (seen.height >= at.size.height - 0.5f ||
                                    (line.length > LONG_CHILD_LABEL && seen.height > 0 && seen.bottom >= at.positionInWindow().y + at.size.height - 0.5f))
                            } else Modifier),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Checkbox(checked = on, onCheckedChange = null)
                        Spacer(Modifier.width(8.dp))
                        // Its own line: a line break in a label shows as ⏎, so it can't draw a second checkbox. A long label
                        // wraps (never cut off).
                        Text(line, style = MossType.body, color = c.text)
                    }
                }
                if (!open) TextButton(onClick = { openField(CHILDREN_FIELD) }, contentPadding = PaddingValues(0.dp)) {
                    Text(phoneText("and {0} more. Show all {1}", card.children.size - LIST_SHOWN, card.children.size),
                        style = MossType.footnote.copy(textDecoration = TextDecoration.Underline), color = c.quiet)
                }
            }
        }
        }
        }
        Column(Modifier.fillMaxWidth().padding(top = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        // Its words don't stand whole: what it costs stands beside the answers too.
        if (overflows && note == null) card.price()?.let {
            Text(phoneText("Price: {0}", Sealed.visible(cardRowWords("Price", it).second)), style = MossType.footnote, color = c.text, modifier = Modifier.testTag("card-price"))
        }
        if (overflows && fieldsScroll.canScrollForward) Row(verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.semantics(mergeDescendants = true) { contentDescription = phoneText("More below: scroll the card to read it all") }) {
            Icon(MossIcon.ChevronDown.vector, null, tint = c.quiet, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(4.dp))
            // A cue, not a control: nothing scrolls for the person (so no fast scroll skips the middle checkboxes); it says
            // what Allow waits for.
            Text(when {
                !boxesOk -> phoneText("More below. Scroll through every checkbox above to allow.")
                reachedEnd -> phoneText("More below")
                else -> phoneText("More below. Scroll to the end to allow.")
            }, style = MossType.footnote, color = c.quiet)
        }
        refusal?.let { Text(phoneText(it), style = MossType.footnote, color = c.quiet, modifier = Modifier.semantics { contentDescription = phoneText(it) }) }
        if (note == null) CardAway(card)
        if (changed) Text(phoneText("This card changed while it was shown. Read it again before you answer."), style = MossType.footnote, color = c.quiet)
        val broken = card.broken
        if (note == null && broken != null) {
            // Broken data: what is wrong, and a no, so nobody keeps waiting on it.
            Text(phoneText("This card can't be approved. {0}", phoneText(broken)), style = MossType.footnote, color = c.quiet)
        } else if (note == null && unopened.isNotEmpty()) {
            Text(phoneText("Some of this card is cut short. Open each \"Show all\" above to allow."), style = MossType.footnote, color = c.quiet,
                modifier = Modifier.semantics { contentDescription = phoneText("Open each cut part to allow") })
        } else if (note == null && !boxesOk) {
            Text(phoneText("Scroll through every checkbox above to allow."), style = MossType.footnote, color = c.quiet)
        }
        if (note != null) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(if (note == CardNote.failed) MossIcon.Alert.vector else MossIcon.Timeout.vector, null, tint = c.quiet, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(6.dp))
                Text(phoneText(note.text), style = MossType.footnote, color = c.quiet)
            }
            OutlinedButton(onClick = onSettle, modifier = Modifier.fillMaxWidth()) { Text(if (note == CardNote.failed) phoneText("Try again") else phoneText("Dismiss"), color = c.quiet) }
        } else if (broken != null && card.options.none { it.kind == CardOption.Kind.deny }) {
            OutlinedButton(onClick = onSettle, modifier = Modifier.fillMaxWidth()) { Text(phoneText("Not now"), color = c.quiet) }
        } else {
            // What says yes first, the refusal last, as on the desktop. A broken card keeps its refusals alone.
            val options = (if (broken == null) card.options else card.options.filter { it.kind == CardOption.Kind.deny })
                .sortedBy { when (it.kind) { CardOption.Kind.approve -> 0; CardOption.Kind.deny -> 2; else -> 1 } }
            // While the environment that takes the answer is away, every answer rests.
            // Deny waits only the moment a card new to the screen holds back; an approval also waits for every cut part
            // to be opened and the values to have been shown whole.
            val ready: (CardOption) -> Boolean = { o -> armed && card.away == null && (o.kind == CardOption.Kind.deny || (unopened.isEmpty() && scrolledEnough && boxesOk)) }
            val buttons: @Composable (CardOption, Modifier) -> Unit = { option, m ->
                val does = when (option.kind) { CardOption.Kind.approve -> phoneText("Approves this request"); CardOption.Kind.deny -> phoneText("Refuses this request"); else -> phoneText("Answers this request") }
                FilledTonalButton(
                    onClick = { if (ready(option)) onAnswer(option) }, enabled = !busy && ready(option), modifier = m.semantics {
                        contentDescription = if (option.rememberAlways) phoneText("{0}, and remember", card.phoneLabelOf(option)) else card.phoneLabelOf(option)
                        stateDescription = does
                    },
                    // An answer of a kind of its own waits like an approval, and claims no colour.
                    colors = answerColours(accent, quiet = option.kind != CardOption.Kind.approve),
                ) { Text(Sealed.visible(card.phoneLabelOf(option)), style = MossType.chat, color = if (option.kind == CardOption.Kind.other && ready(option)) c.text else Color.Unspecified) }
            }
            if (options.size > 2 || always != null || large) Column(verticalArrangement = Arrangement.spacedBy(
                // 8 dp between two answers: a button keeps 48 dp of touch, which already leaves that much until its words are larger.
                (with(androidx.compose.ui.platform.LocalDensity.current) { MossType.chat.lineHeight.toDp() } + 16.dp - 40.dp).coerceIn(0.dp, 8.dp))) {
                options.forEach { buttons(it, Modifier.fillMaxWidth()) }
            } else Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                options.forEach { buttons(it, Modifier.weight(1f)) }
            }
        }
        val opens = LocalOpenCardSession.current
        if (note == null && opens != null) card.agentSession?.let { CardSession(it, opens) }
        }
    }
}

/** Opens what the card knows beside its question: its fields, where it runs, how long it stands. */
@Composable
private fun DetailsPill(open: Boolean, press: () -> Unit) {
    val c = MossTheme.colors
    Row(Modifier.clip(androidx.compose.foundation.shape.CircleShape).background(if (c.dark) c.softButton else c.text.copy(alpha = 0.05f))
        .clickable(role = Role.Button, onClick = press).semantics { stateDescription = if (open) phoneText("Open") else phoneText("Closed") }.testTag("details")
        .heightIn(min = 32.dp).padding(start = 12.dp, end = 9.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(phoneText("Details"), style = MossType.line, color = c.quiet)
        Spacer(Modifier.width(4.dp))
        Icon((if (open) MossIcon.ChevronUp else MossIcon.ChevronDown).vector, null, tint = c.quiet, modifier = Modifier.size(14.dp))
    }
}

@Composable
private fun Labelled(label: String?, content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        if (label != null) Text(label, style = MossType.caption, color = MossTheme.colors.quiet)
        content()
    }
}

/** One field's value, whatever it is: words, code, a list, rows or a picture; cut openly until opened. */
@Composable
private fun Value(name: String, label: String, value: SealedValue, open: Boolean, onOpen: () -> Unit) {
    val c = MossTheme.colors
    when (value) {
        is SealedValue.Text -> CutText(if (name == "risk") cardWords(value.text) else value.text, TEXT_CHARS, open, onOpen, MossType.body)
        // Words that came as code (a task, instructions) read as words.
        is SealedValue.Code -> if (value.isProse) CutText(value.code, TEXT_CHARS, open, onOpen, MossType.body)
            else CutText(value.code, CODE_CHARS, open, onOpen, MossType.footnote.copy(fontFamily = FontFamily.Monospace))
        is SealedValue.ListOf -> Column {
            // Files read as code; any other list as words.
            val itemStyle = if (name == "paths") MossType.footnote.copy(fontFamily = FontFamily.Monospace) else MossType.body
            val shown = if (open) value.items else value.items.take(LIST_SHOWN)
            shown.map { if (name == "paths") it else cardWords(it) }.forEach { Whole(if (open) Sealed.visible(it) else Sealed.cutLines(it, ITEM_CHARS, ITEM_LINES).shown, itemStyle) }
            if (!open) ShowAll(value.items.size - shown.size, value.items.size, onOpen)
        }
        is SealedValue.Rows -> Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            val shown = if (open) value.rows else value.rows.take(LIST_SHOWN)
            shown.forEach { r ->
                val (label, words) = cardRowWords(r.label, r.value)
                val l = when {
                    name == "rule" && r.label == "computers" -> phoneText("Environments")
                    open -> Sealed.visible(label)
                    else -> Sealed.cutLines(label, 120, 1).shown
                }
                val v = if (open) Sealed.visible(words) else Sealed.cutLines(words, ROW_CHARS, ROW_LINES).shown
                // A short value beside its label, a long one under it.
                if (largeText() || v.length > 28 || l.length > 28 || '\n' in v) Column {
                    Text(l, style = MossType.body, color = c.quiet)
                    Whole(v, MossType.body)
                } else Row {
                    Text(l, style = MossType.body, color = c.quiet)
                    Spacer(Modifier.width(12.dp).weight(1f))
                    Text(v, style = MossType.body, color = c.text)
                }
            }
            if (!open) ShowAll(value.rows.size - shown.size, value.rows.size, onOpen)
        }
        is SealedValue.Picture -> {
            val picture = remember(value) { decodePicture(value.data) }
            if (picture != null && value.data.startsWith("R0lGOD")) {
                GifPicture(picture, label, Modifier.fillMaxWidth().heightIn(max = 280.dp), ContentScale.Fit, value.data) {
                    GifInput.Bytes(Base64.decode(value.data, Base64.DEFAULT))
                }
            } else if (picture != null) Image(picture, label, Modifier.fillMaxWidth().heightIn(max = 280.dp), contentScale = ContentScale.Fit)
            // Said, never left out: the bytes aren't a picture this phone can open.
            else Text(phoneText("A picture that doesn't open ({0})", value.mime), style = MossType.body, color = c.text)
        }
    }
}

@Composable
private fun ShowAll(more: Int, of: Int, onOpen: () -> Unit) = TextButton(onClick = onOpen, contentPadding = PaddingValues(0.dp)) {
    Text(if (more > 0) phoneText("and {0} more. Show all {1}", more, of) else phoneText("Cut short. Show all"), style = MossType.footnote.copy(textDecoration = TextDecoration.Underline), color = MossTheme.colors.quiet)
}

/** The picture, no larger in memory than a phone's screen needs; null when the bytes aren't one. */
private fun decodePicture(data: String): ImageBitmap? = runCatching {
    val bytes = Base64.decode(data, Base64.DEFAULT)
    val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, size)
    var sample = 1
    while (maxOf(size.outWidth, size.outHeight) / sample > 2048) sample *= 2
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })?.asImageBitmap()
}.getOrNull()

/** A text of any length, whole: past what one text layout should hold it is laid out in pieces, cut only at a line's end (or a space). */
@Composable
private fun Whole(s: String, style: TextStyle) {
    val pieces = remember(s) { textPieces(s) }
    if (pieces.size == 1) Text(s, style = style, color = MossTheme.colors.text)
    else Column { pieces.forEach { Text(it, style = style, color = MossTheme.colors.text) } }
}
internal fun textPieces(s: String, size: Int = 2_000): List<String> {
    val out = mutableListOf<String>()
    var at = 0
    while (s.length - at > size) {
        val end = at + size
        val cut = s.lastIndexOf('\n', end - 1).takeIf { it >= at } ?: s.lastIndexOf(' ', end - 1).takeIf { it >= at }
        if (cut != null) { out += s.substring(at, cut); at = cut + 1 }
        else { val e = if (s[end - 1].isHighSurrogate()) end - 1 else end; out += s.substring(at, e); at = e }
    }
    out += s.substring(at)
    return out
}

/** A long field is cut openly: it says how much is hidden and offers the rest. */
@Composable
private fun CutText(s: String, limit: Int, open: Boolean, onOpen: () -> Unit, style: TextStyle) {
    val c = MossTheme.colors
    val cut = Sealed.cutLines(s, limit, VALUE_LINES)
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Whole(if (open) Sealed.visible(s) else cut.shown, style)
        if ((cut.hiddenLines > 0 || cut.hiddenChars > 0) && !open) {
            val what = if (cut.hiddenLines > 0) phoneText("{0} more lines", cut.hiddenLines) else phoneText("{0} more characters", cut.hiddenChars)
            TextButton(onClick = onOpen, contentPadding = PaddingValues(0.dp)) {
                Text(phoneText("Cut short: {0}. Show all", what), style = MossType.footnote.copy(textDecoration = TextDecoration.Underline), color = c.quiet)
            }
        }
    }
}

/** The gathered list of cards, behind the bell: both apps share it. */
@Composable
fun NeedsYouScreen(model: CardsModel, who: (Card) -> String, only: String? = null,
    /** The colour of the bot whose card it is (`CardPalette`), when it is a bot's. */
    accent: (Card) -> String? = { null }, onBack: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    LaunchedEffect(model) { model.run() }
    Scaffold(
        containerColor = c.background,
        topBar = {
            CenterAlignedTopAppBar(
                modifier = Modifier.softTop(),
                title = { Text(phoneText("Needs you"), style = MossType.title) },
                navigationIcon = { RoundButton(MossIcon.ArrowLeft.vector, phoneText("Back"), onClick = onBack) },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = androidx.compose.ui.graphics.Color.Transparent),
            )
        },
    ) { pad ->
        Box(Modifier.fillMaxSize().padding(bottom = pad.calculateBottomPadding())) {
            when {
                !model.loaded -> Loading(Modifier.align(Alignment.Center)) { model.load() }
                model.cards.isEmpty() && !model.loadFailed -> EmptyState(MossIcon.CheckCircle.vector, phoneText("Nothing needs you"),
                    phoneText("When a bot or an agent needs your answer, it shows here."), modifier = Modifier.align(Alignment.Center))
                else -> LazyColumn(contentPadding = PaddingValues(top = pad.calculateTopPadding() + 12.dp, start = 22.dp, end = 22.dp, bottom = 22.dp), verticalArrangement = Arrangement.spacedBy(18.dp)) {
                    if (model.loadFailed) item {
                        UnreachableNotice(null, null, { scope.launch { model.load() } }, Modifier.cardSurface(c).padding(14.dp))
                    }
                    items(model.cards.filter { only == null || it.id == only }, key = { it.id }) { card -> // in arrival order: a new card comes in at the end
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            (if (card.bot == null && card.session == null) model.place(card) else who(card))?.let { GroupHeading(it, Modifier.padding(start = 6.dp)) }
                            CardView(card, card.id in model.answering, model.note(card),
                                onAnswer = { o -> scope.launch { model.answer(card, o) } },
                                onSettle = { if (model.note(card) == CardNote.failed) model.clearFailure(card) else model.dismiss(card) },
                                changed = card.id in model.changed, wait = model.waitLeft(card), waitKey = model.armedAt[card.id], onOpen = { f -> model.open(card, f) },
                                onScrolled = { o, e -> model.scrolled(card, o, e) }, refusal = model.refusals[card.id],
                                ticked = { model.isTicked(it, card) }, onTick = { model.toggle(it, card) },
                                boxesSeen = model.boxesSeen[card.id + "#" + card.hash] ?: emptySet(), onBoxSeen = { model.boxSeen(it, card) }, accent = accent(card), model = model)
                        }
                    }
                }
            }
        }
    }
}
