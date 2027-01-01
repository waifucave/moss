package com.waifucave.moss.phone.ui

import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.ModelGroup
import com.waifucave.moss.phone.model.PermissionLevel
import com.waifucave.moss.phone.vm.ConversationModel
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/**
 * The composer's controls in MOSS Code (the iPhone's `ComposerControls`, in Material's own pieces): the model with its effort as a
 * chip, the session's own approval level as an icon, the effort as a stepped slider, and the model and the level as bottom sheets.
 * Which one is open is a string of the conversation: [Controls].
 */
object Controls {
    const val SLIDER = "slider"
    const val MODEL = "model"
    const val LEVEL = "level"
    const val CONFIRM = "confirm"
}

/** A level's own icon, the same on the button in the composer and in the sheet (no colour: the palette stays neutral). */
fun PermissionLevel.icon(): ImageVector = when (this) {
    PermissionLevel.Plan -> MossIcon.Route.vector
    PermissionLevel.ReadOnly -> MossIcon.Eye.vector
    PermissionLevel.Ask -> MossIcon.Hand.vector
    PermissionLevel.AskRisky -> MossIcon.Shield.vector
    PermissionLevel.AcceptEdits -> MossIcon.Clipboard.vector
    PermissionLevel.Automatic -> MossIcon.ShieldAlert.vector
}

/** The model and its effort, as the lower row shows them: the model plain (faded at its end when it is too long), the effort beside it in grey. */
@Composable
fun ModelEffortChip(model: String, effort: String?, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val c = MossTheme.colors
    val shown = effort?.replaceFirstChar { it.uppercase() }
    Row(
        modifier.heightIn(min = 44.dp).clip(RoundedCornerShape(22.dp))
            .clickable(role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) { contentDescription = phoneText("Model and effort"); stateDescription = listOfNotNull(model, shown).joinToString(", ") }
            .padding(horizontal = 10.dp).testTag("composer-model"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        NameText(model, MossType.line.copy(fontWeight = FontWeight.Medium), c.text, Modifier.weight(1f, fill = false))
        if (shown != null) {
            Spacer(Modifier.width(6.dp))
            FadingText(shown, style = MossType.line, color = c.secondary, maxLines = 1, softWrap = false)
        }
    }
}

/**
 * The session's approval level shown by its own icon, opening the level sheet. With no level this phone knows, a plain shield that
 * says the session follows its computer's level.
 */
@Composable
fun LevelButton(level: PermissionLevel?, computer: String?, chat: Boolean = false, onClick: () -> Unit) {
    val c = MossTheme.colors
    Box(
        Modifier.size(44.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = level?.let { phoneText(it.title(chat)) } ?: followsLine(computer) }.testTag("composer-level"),
        contentAlignment = Alignment.Center,
    ) { Icon(MossIcon.ShieldPlain.vector, null, tint = if (level != null) codeAccent() else c.text, modifier = Modifier.size(24.dp)) }
}

/** What is drawn over the composer for the open control: the slider's panel above it, or a bottom sheet. Nothing when none is open. */
@Composable
fun ControlsOverlay(model: ConversationModel, open: String?, onOpen: (String?) -> Unit, composerHeight: Dp) {
    // Confirm returns to the level list immediately. A write belongs to the conversation, across sheet changes.
    val scope = rememberCoroutineScope()
    when (open) {
        Controls.SLIDER -> {
            val offers = model.offers
            val group = ModelGroup.groupOf(offers?.model, ModelGroup.groups(offers?.models.orEmpty()))
            Box(Modifier.fillMaxSize()) {
                Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = .38f))
                    .clickable(MutableInteractionSource(), null) { onOpen(null) }.clearAndSetSemantics {})
                Surface(Modifier.align(Alignment.BottomCenter).padding(horizontal = 32.dp).padding(bottom = composerHeight + 12.dp),
                    shape = RoundedCornerShape(28.dp), color = MossTheme.colors.card, tonalElevation = 6.dp) {
                    Column(Modifier.padding(horizontal = 18.dp, vertical = 10.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        TextButton(onClick = { onOpen(Controls.MODEL) }, modifier = Modifier.testTag("open-advanced")) {
                            Text(listOfNotNull(group?.base?.shortName ?: group?.title ?: phoneText("Advanced"), offers?.effort?.let { ModelGroup.shown(it) }).joinToString(" "))
                            Icon(MossIcon.ChevronRight.vector, phoneText("Advanced"))
                        }
                        EffortSlider(offers?.efforts.orEmpty(), offers?.effort) { scope.launch { model.setEffort(it) } }
                    }
                }
            }
        }
        Controls.MODEL -> ModelSheet(model, scope) { onOpen(null) }
        Controls.LEVEL -> LevelSheet(model, scope, onConfirm = { onOpen(Controls.CONFIRM) }) { onOpen(null) }
        Controls.CONFIRM -> {
            ConfirmSheet(model.isChat, { scope.launch { model.setPermission(PermissionLevel.Automatic, confirmed = true) } }) { onOpen(Controls.LEVEL) }
        }
    }
}

// MARK: The effort slider

/**
 * One stop per effort the model offers, in its own order and number (Material's own slider, stepped). Dragging moves the knob and
 * the effort is set where it is let go; the knob follows the effort the computer reports meanwhile.
 */
@Composable
fun EffortSlider(efforts: List<String>, selected: String?, onSelect: (String) -> Unit) {
    val c = MossTheme.colors
    if (efforts.size < 2) return
    val index = efforts.indexOf(selected).coerceAtLeast(0)
    var drag by remember(efforts, index) { mutableStateOf<Float?>(null) }
    Slider(
        value = drag ?: index.toFloat(),
        onValueChange = { drag = it },
        onValueChangeFinished = {
            val i = (drag ?: index.toFloat()).roundToInt().coerceIn(0, efforts.size - 1)
            drag = null
            if (efforts[i] != selected) onSelect(efforts[i])
        },
        valueRange = 0f..(efforts.size - 1).toFloat(),
        steps = efforts.size - 2,
        colors = SliderDefaults.colors(
            thumbColor = codeAccent(), activeTrackColor = codeAccent(), activeTickColor = c.onInverse,
            inactiveTrackColor = c.stroke, inactiveTickColor = c.secondary,
        ),
        modifier = Modifier.fillMaxWidth().semantics { contentDescription = phoneText("Effort"); stateDescription = phoneText(efforts[index].replaceFirstChar { it.uppercase() }) }.testTag("effort-slider"),
    )
}

// MARK: Bottom sheets

/** A bottom sheet over a dimmed screen: a handle, a title and Done, and the content scrolling under them. A tap outside it closes it. */
@Composable
internal fun BottomSheet(title: String?, tag: String, onDismiss: () -> Unit, /** Between its head and what scrolls. */ under: @Composable () -> Unit = {}, content: @Composable ColumnScope.() -> Unit) {
    val c = MossTheme.colors
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = c.card,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        SheetOverFaces()
        Column(Modifier.fillMaxWidth().heightIn(max = 640.dp).testTag(tag)) {
            if (title != null) {
                Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(title, style = MossType.title, color = c.text, modifier = Modifier.weight(1f).semantics { heading() })
                    TextButton(onClick = onDismiss) { Text(phoneText("Done"), style = MossType.body, color = c.text, fontWeight = FontWeight.SemiBold) }
                }
            }
            under()
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 20.dp), content = content)
        }
    }
}

/** The model and the intelligence (the effort) to choose between; a model with faster modes offers them as a speed. */
@Composable
private fun ModelSheet(model: ConversationModel, scope: kotlinx.coroutines.CoroutineScope, onDismiss: () -> Unit) {
    val c = MossTheme.colors
    val offers = model.offers
    val groups = ModelGroup.groups(offers?.models ?: emptyList())
    val here = ModelGroup.groupOf(offers?.model, groups)
    BottomSheet(phoneText("Advanced"), "model-sheet", onDismiss) {
        var query by remember { mutableStateOf("") }
        if (groups.size > 4) CodeField(phoneText("Find a model"), query, "model-search") { query = it }
        val sorted = groups.filter { it.row.contains(query, true) || it.base.id.contains(query, true) }.sortedByDescending { it.base.usual == true }
        if (sorted.isEmpty() && query.isNotEmpty()) CodeNote(phoneText("No matching models."))
        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(c.softButton)) {
            if (sorted.isNotEmpty()) AdvancedChoice(phoneText("Model"), sorted.map { it.shortRow }, sorted.indexOfFirst { it == here }) { i ->
                scope.launch { model.setModel(sorted[i].base) }
            }
            offers?.effort?.let { CodeNote(effortNote(it)) }
            if (offers != null && offers.efforts.isNotEmpty()) AdvancedChoice(phoneText("Effort"), offers.efforts.map { ModelGroup.shown(it) },
                offers.efforts.indexOfFirst { it == offers.effort }) { i -> scope.launch { model.setEffort(offers.efforts[i]) } }
        }
        if (here != null && here.hasModes) {
            Spacer(Modifier.size(16.dp))
            Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(c.softButton)) {
                AdvancedChoice(phoneText("Speed"), here.speeds.map { it.label }, here.speeds.indexOfFirst { it.choice.id == offers?.model }) { i ->
                    scope.launch { model.setModel(here.speeds[i].choice) }
                }
            }
        }
        model.changeNote?.let { Text(it, style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(top = 14.dp).testTag("change-note")) }
    }
}

@Composable
internal fun AdvancedChoice(title: String, names: List<String>, index: Int, select: (Int) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val c = MossTheme.colors
    Box {
        Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).testTag("advanced-" + title.lowercase())
            .clickable { open = true }.padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = MossType.body)
            Spacer(Modifier.width(14.dp))
            NameText(names.getOrNull(index).orEmpty(), MossType.body, c.secondary, Modifier.weight(1f))
            Icon(MossIcon.ChevronRight.vector, null, tint = c.secondary)
        }
        DropdownMenu(open, { open = false }) {
            names.forEachIndexed { i, name ->
                DropdownMenuItem({ Text(name) }, { open = false; if (i != index) select(i) },
                    trailingIcon = { if (i == index) Icon(MossIcon.Check.vector, null) })
            }
        }
    }
}

/** Rows of a sheet as one block. */
@Composable
internal fun SheetGroup(content: @Composable ColumnScope.() -> Unit) =
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(MossTheme.colors.softButton), content = content)

@Composable
internal fun SheetSection(title: String, content: @Composable ColumnScope.() -> Unit) {
    val c = MossTheme.colors
    Text(title, style = MossType.footnote, color = c.secondary, modifier = Modifier.padding(start = 6.dp, top = 12.dp, bottom = 6.dp))
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(c.softButton), content = content)
}

@Composable
internal fun SheetRow(title: String, detail: String?, selected: Boolean, tag: String, icon: ImageVector? = null, enabled: Boolean = true, leading: (@Composable () -> Unit)? = null,
                      /** The widest level is drawn as a risk. */
                      risk: Boolean = false,
                      /** A press gives this one to what the sheet is about. */
                      adds: Boolean = false, onClick: () -> Unit) {
    val c = MossTheme.colors
    val ink = if (risk) c.waitingText else c.text
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) { this.selected = selected; if (detail != null) stateDescription = detail }
            .padding(horizontal = 16.dp, vertical = 8.dp).testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) { Icon(icon, null, tint = ink, modifier = Modifier.size(24.dp)); Spacer(Modifier.width(14.dp)) }
        if (leading != null) { leading(); Spacer(Modifier.width(14.dp)) }
        Column(Modifier.weight(1f)) {
            Text(title, style = MossType.body, color = ink)
            if (detail != null) Text(detail, style = MossType.line, color = if (risk) ink else c.secondary)
        }
        if (selected) Icon(MossIcon.Check.vector, null, tint = c.text, modifier = Modifier.padding(start = 8.dp).size(22.dp))
        if (adds) Icon(MossIcon.Plus.vector, null, tint = c.secondary, modifier = Modifier.padding(start = 8.dp).size(20.dp))
    }
}

// MARK: The approval level

/** The question over the levels, in the middle, and "Learn more", which opens a short note in place. */
@Composable
internal fun LevelsTop(chat: Boolean) {
    val c = MossTheme.colors
    val accent = codeAccent()
    var more by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().padding(top = 8.dp, start = 12.dp, end = 12.dp, bottom = 6.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(phoneText("What may this {0} do without asking?", phoneText(if (chat) "chat" else "session")), style = MossType.title, color = c.text, textAlign = TextAlign.Center, modifier = Modifier.semantics { heading() })
        Box(Modifier.heightIn(min = 48.dp).clickable(role = Role.Button) { more = !more }.padding(horizontal = 12.dp).testTag("level-learn-more"), contentAlignment = Alignment.Center) {
            Text(phoneText("Learn more"), style = MossType.line.copy(textDecoration = TextDecoration.Underline), color = remember(accent, c.card) { readableOn(accent, c.card) })
        }
        if (more) Text(permissionMore(chat), style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center,
            modifier = Modifier.padding(start = 8.dp, end = 8.dp, bottom = 8.dp).testTag("level-more"))
    }
}

/** Between two rows of a sheet, from where their words begin. */
@Composable
internal fun RowLine() = HorizontalDivider(Modifier.padding(start = 54.dp), color = MossTheme.colors.stroke)

/**
 * The five levels, each with its words and a tick on the one in force. A session with no level this phone knows (an older engine,
 * or a value from a newer one) says it follows its computer's level and cannot be changed here. Fully automatic asks once first.
 */
@Composable
private fun LevelSheet(model: ConversationModel, scope: kotlinx.coroutines.CoroutineScope, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    val c = MossTheme.colors
    val current = PermissionLevel.of(model.level)
    BottomSheet(null, "level-sheet", onDismiss) {
        LevelsTop(model.isChat)
        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(c.softButton)) {
            PermissionLevel.choices(model.isChat, current, model.offers?.plans == true).forEachIndexed { i, level ->
                if (i > 0) RowLine()
                SheetRow(phoneText(level.title(model.isChat)), phoneText(level.detail(model.isChat, model.offers?.levelNotes ?: emptyMap())), selected = level == current, tag = "level-" + level.id, icon = level.icon(), risk = level.needsConfirmation, enabled = current != null) {
                    when {
                        level == current -> {}
                        level.needsConfirmation -> onConfirm()
                        else -> scope.launch { model.setPermission(level) }
                    }
                }
            }
        }
        if (current == null) Text(followsLine(model.computerName), style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth().padding(top = 14.dp, start = 12.dp, end = 12.dp).testTag("level-follows"))
        model.permissionNote?.let {
            Text(it, style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().padding(top = 14.dp, start = 12.dp, end = 12.dp).testTag("level-note"))
        }
    }
}

/** Asked once before fully automatic is set: one plain sentence, then the yes and the cancel. */
@Composable
internal fun ConfirmSheet(chat: Boolean, confirm: () -> Unit, back: () -> Unit) {
    val c = MossTheme.colors
    BottomSheet(null, "confirm-sheet", back) {
        Column(Modifier.fillMaxWidth().padding(top = 16.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Icon(MossIcon.ShieldAlert.vector, null, tint = c.waitingText, modifier = Modifier.size(40.dp))
            Text(phoneText(PermissionLevel.CONFIRM_TITLE), style = MossType.title, color = c.text, textAlign = TextAlign.Center, modifier = Modifier.semantics { heading() })
            Text(phoneText(if (chat) PermissionLevel.CONFIRM_CHAT else PermissionLevel.CONFIRM_BODY), style = MossType.line, color = c.secondary, textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 8.dp).testTag("confirm-body"))
            Column(Modifier.fillMaxWidth().padding(top = 4.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Box(
                    Modifier.fillMaxWidth().heightIn(min = 50.dp).clip(CircleShape).background(c.inverse)
                        .clickable(role = Role.Button) { confirm(); back() }.testTag("confirm-yes"),
                    contentAlignment = Alignment.Center,
                ) { FadingText(phoneText("Switch to fully automatic"), style = MossType.body.copy(fontWeight = FontWeight.SemiBold), color = c.onInverse, maxLines = 2, textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) }
                Box(
                    Modifier.fillMaxWidth().heightIn(min = 50.dp).clip(CircleShape).background(c.softButton).clickable(role = Role.Button, onClick = back).testTag("confirm-no"),
                    contentAlignment = Alignment.Center,
                ) { Text(phoneText("Cancel"), style = MossType.body, color = c.text, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) }
            }
        }
    }
}

private fun followsLine(computer: String?): String =
    if (computer.isNullOrEmpty()) phoneText("Same as your environment") else phoneText("Same as {0}", computer)

private fun permissionMore(chat: Boolean): String = phoneText(
    "This is for this {0} alone: your other {1}sessions keep theirs. You still get a card for whatever it asks about.{2}",
    phoneText(if (chat) "chat" else "session"), if (chat) phoneText("chats and ") else "",
    if (chat) "" else " " + phoneText(PermissionLevel.OWN_MODE_LINE),
)
