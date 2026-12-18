package com.waifucave.moss.phone.ui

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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.outlined.Assignment
import androidx.compose.material.icons.outlined.Bolt
import androidx.compose.material.icons.outlined.PanTool
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.material.icons.outlined.VerifiedUser
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material3.Icon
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
import androidx.compose.ui.text.style.TextOverflow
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
    PermissionLevel.ReadOnly -> Icons.Outlined.Visibility
    PermissionLevel.Ask -> Icons.Outlined.PanTool
    PermissionLevel.AskRisky -> Icons.Outlined.VerifiedUser
    PermissionLevel.AcceptEdits -> Icons.Outlined.Assignment
    PermissionLevel.Automatic -> Icons.Outlined.Bolt
}

/** The model and its effort, as the lower row shows them: the model plain (faded at its end when it is too long), the effort beside it in grey. */
@Composable
fun ModelEffortChip(model: String, effort: String?, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val c = MossTheme.colors
    val shown = effort?.replaceFirstChar { it.uppercase() }
    Row(
        modifier.heightIn(min = 44.dp).clip(RoundedCornerShape(22.dp))
            .clickable(role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) { contentDescription = "Model and effort"; stateDescription = listOfNotNull(model, shown).joinToString(", ") }
            .padding(horizontal = 10.dp).testTag("composer-model"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        NameText(model, MossType.line.copy(fontWeight = FontWeight.Medium), c.text, Modifier.weight(1f, fill = false))
        if (shown != null) {
            Spacer(Modifier.width(6.dp))
            Text(shown, style = MossType.line, color = c.secondary, maxLines = 1, softWrap = false)
        }
    }
}

/**
 * The session's approval level shown by its own icon, opening the level sheet. With no level this phone knows, a plain shield that
 * says the session follows its computer's level.
 */
@Composable
fun LevelButton(level: PermissionLevel?, computer: String?, onClick: () -> Unit) {
    val c = MossTheme.colors
    Box(
        Modifier.size(44.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = level?.title ?: PermissionLevel.followsLine(computer) }.testTag("composer-level"),
        contentAlignment = Alignment.Center,
    ) { Icon(level?.icon() ?: Icons.Outlined.Shield, null, tint = c.text, modifier = Modifier.size(24.dp)) }
}

/** What is drawn over the composer for the open control: the slider's panel above it, or a bottom sheet. Nothing when none is open. */
@Composable
fun ControlsOverlay(model: ConversationModel, open: String?, onOpen: (String?) -> Unit, composerHeight: Dp) {
    when (open) {
        Controls.SLIDER -> EffortPanel(model, onOpen, composerHeight)
        Controls.MODEL -> ModelSheet(model) { onOpen(null) }
        Controls.LEVEL -> LevelSheet(model, onConfirm = { onOpen(Controls.CONFIRM) }) { onOpen(null) }
        Controls.CONFIRM -> ConfirmSheet(model, back = { onOpen(Controls.LEVEL) })
    }
}

// MARK: The effort slider

/** The effort's panel above the composer: the model and effort (a tap goes to the model sheet), Done, and one stop per effort the model offers. */
@Composable
private fun EffortPanel(model: ConversationModel, onOpen: (String?) -> Unit, composerHeight: Dp) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val offers = model.offers
    val efforts = offers?.efforts ?: emptyList()
    val name = ModelGroup.summary(offers?.model, offers?.models ?: emptyList())
    Box(Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxSize().clickable(MutableInteractionSource(), null) { onOpen(null) }.clearAndSetSemantics {})
        val shape = RoundedCornerShape(28.dp)
        Column(
            Modifier.align(Alignment.BottomCenter).padding(start = 12.dp, end = 12.dp, bottom = composerHeight + 4.dp).fillMaxWidth()
                .shadow(6.dp, shape, ambientColor = c.text.copy(alpha = 0.25f), spotColor = c.text.copy(alpha = 0.25f))
                .background(c.softButton, shape).border(0.5.dp, c.stroke, shape)
                .pointerInput(Unit) { detectTapGestures { } }
                .padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 12.dp).testTag("effort-panel"),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Row(
                    Modifier.weight(1f).heightIn(min = 44.dp).clip(RoundedCornerShape(22.dp)).clickable(role = Role.Button) { onOpen(Controls.MODEL) }
                        .semantics(mergeDescendants = true) { contentDescription = "Choose the model" }.padding(end = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    NameText(name ?: "Model", MossType.body.copy(fontWeight = FontWeight.Medium), c.text, Modifier.weight(1f, fill = false))
                    offers?.effort?.let { Text(" " + it.replaceFirstChar { ch -> ch.uppercase() }, style = MossType.body, color = c.secondary, maxLines = 1, softWrap = false) }
                    Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = c.secondary, modifier = Modifier.size(20.dp))
                }
                TextButton(onClick = { onOpen(null) }) { Text("Done", style = MossType.body, color = c.text, fontWeight = FontWeight.SemiBold) }
            }
            EffortSlider(efforts, offers?.effort) { effort -> scope.launch { model.setEffort(effort) } }
            model.changeNote?.let { Text(it, style = MossType.footnote, color = c.secondary, modifier = Modifier.padding(top = 6.dp).testTag("change-note")) }
        }
    }
}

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
            thumbColor = c.inverse, activeTrackColor = c.inverse, activeTickColor = c.onInverse,
            inactiveTrackColor = c.stroke, inactiveTickColor = c.secondary,
        ),
        modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Effort"; stateDescription = efforts[index].replaceFirstChar { it.uppercase() } }.testTag("effort-slider"),
    )
}

// MARK: Bottom sheets

/** A bottom sheet over a dimmed screen: a handle, a title and Done, and the content scrolling under them. A tap outside it closes it. */
@Composable
private fun BottomSheet(title: String?, tag: String, onDismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val c = MossTheme.colors
    Box(Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = if (c.dark) 0.55f else 0.32f))
            .clickable(MutableInteractionSource(), null, onClick = onDismiss).clearAndSetSemantics {})
        val shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp)
        Column(
            Modifier.align(Alignment.BottomCenter).fillMaxWidth().heightIn(max = 640.dp)
                .background(if (c.dark) c.card else c.background, shape).border(0.5.dp, c.stroke, shape)
                .pointerInput(Unit) { detectTapGestures { } }.testTag(tag),
        ) {
            Box(Modifier.align(Alignment.CenterHorizontally).padding(top = 10.dp).size(width = 36.dp, height = 5.dp).background(c.stroke, RoundedCornerShape(3.dp)).clearAndSetSemantics {})
            if (title != null) {
                Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(title, style = MossType.title, color = c.text, modifier = Modifier.weight(1f).semantics { heading() })
                    TextButton(onClick = onDismiss) { Text("Done", style = MossType.body, color = c.text, fontWeight = FontWeight.SemiBold) }
                }
            }
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 20.dp), content = content)
        }
    }
}

/** The model and the intelligence (the effort) to choose between; a model with faster modes offers them as a speed. */
@Composable
private fun ModelSheet(model: ConversationModel, onDismiss: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val offers = model.offers
    val groups = ModelGroup.groups(offers?.models ?: emptyList())
    val here = ModelGroup.groupOf(offers?.model, groups)
    BottomSheet("Model", "model-sheet", onDismiss) {
        SheetSection("Model") {
            groups.forEach { group ->
                SheetRow(group.title, null, selected = group.contains(offers?.model), tag = "model-" + group.id) { scope.launch { model.setModel(group.base) } }
            }
        }
        if (here != null && here.hasModes) SheetSection("Speed") {
            here.speeds.forEach { speed -> SheetRow(speed.label, null, selected = speed.choice.id == offers?.model, tag = "speed-" + speed.choice.id) { scope.launch { model.setModel(speed.choice) } } }
        }
        if (!offers?.efforts.isNullOrEmpty()) SheetSection("Intelligence") {
            offers!!.efforts.forEach { effort ->
                SheetRow(effort.replaceFirstChar { it.uppercase() }, null, selected = effort == offers.effort, tag = "effort-$effort") { scope.launch { model.setEffort(effort) } }
            }
        }
        model.changeNote?.let { Text(it, style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(top = 14.dp).testTag("change-note")) }
    }
}

@Composable
private fun SheetSection(title: String, content: @Composable ColumnScope.() -> Unit) {
    val c = MossTheme.colors
    Text(title, style = MossType.footnote, color = c.secondary, modifier = Modifier.padding(start = 6.dp, top = 12.dp, bottom = 6.dp))
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(c.softButton), content = content)
}

@Composable
private fun SheetRow(title: String, detail: String?, selected: Boolean, tag: String, icon: ImageVector? = null, enabled: Boolean = true, onClick: () -> Unit) {
    val c = MossTheme.colors
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) { this.selected = selected; if (detail != null) stateDescription = detail }
            .padding(horizontal = 16.dp, vertical = 8.dp).testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) { Icon(icon, null, tint = c.text, modifier = Modifier.size(24.dp)); Spacer(Modifier.width(14.dp)) }
        Column(Modifier.weight(1f)) {
            Text(title, style = MossType.body, color = c.text)
            if (detail != null) Text(detail, style = MossType.line, color = c.secondary)
        }
        if (selected) Icon(Icons.Filled.Check, null, tint = c.text, modifier = Modifier.padding(start = 8.dp).size(22.dp))
    }
}

// MARK: The approval level

/**
 * The five levels, each with its words and a tick on the one in force. A session with no level this phone knows (an older engine,
 * or a value from a newer one) says it follows its computer's level and cannot be changed here. Fully automatic asks once first.
 */
@Composable
private fun LevelSheet(model: ConversationModel, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val current = PermissionLevel.of(model.level)
    BottomSheet(PermissionLevel.SHEET_TITLE, "level-sheet", onDismiss) {
        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(c.softButton)) {
            PermissionLevel.values().forEach { level ->
                SheetRow(level.title, level.detail, selected = level == current, tag = "level-" + level.id, icon = level.icon(), enabled = current != null) {
                    when {
                        level == current -> {}
                        level.needsConfirmation -> onConfirm()
                        else -> scope.launch { model.setPermission(level) }
                    }
                }
            }
        }
        if (current == null) Text(PermissionLevel.followsLine(model.computerName), style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth().padding(top = 14.dp, start = 12.dp, end = 12.dp).testTag("level-follows"))
        model.permissionNote?.let {
            Text(it, style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().padding(top = 14.dp, start = 12.dp, end = 12.dp).testTag("level-note"))
        }
    }
}

/** Asked once before fully automatic is set: one plain sentence, then the yes and the cancel. */
@Composable
private fun ConfirmSheet(model: ConversationModel, back: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    BottomSheet(null, "confirm-sheet", back) {
        Column(Modifier.fillMaxWidth().padding(top = 16.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Icon(Icons.Outlined.Bolt, null, tint = c.text, modifier = Modifier.size(40.dp))
            Text(PermissionLevel.CONFIRM_TITLE, style = MossType.title, color = c.text, textAlign = TextAlign.Center, modifier = Modifier.semantics { heading() })
            Text(PermissionLevel.CONFIRM_BODY, style = MossType.line, color = c.secondary, textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 8.dp).testTag("confirm-body"))
            Column(Modifier.fillMaxWidth().padding(top = 4.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Box(
                    Modifier.fillMaxWidth().heightIn(min = 50.dp).clip(CircleShape).background(c.inverse)
                        .clickable(role = Role.Button) { scope.launch { model.setPermission(PermissionLevel.Automatic, confirmed = true) }; back() }.testTag("confirm-yes"),
                    contentAlignment = Alignment.Center,
                ) { Text("Switch to fully automatic", style = MossType.body, color = c.onInverse, fontWeight = FontWeight.SemiBold, maxLines = 2, textAlign = TextAlign.Center, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) }
                Box(
                    Modifier.fillMaxWidth().heightIn(min = 50.dp).clip(CircleShape).background(c.softButton).clickable(role = Role.Button, onClick = back).testTag("confirm-no"),
                    contentAlignment = Alignment.Center,
                ) { Text("Cancel", style = MossType.body, color = c.text, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) }
            }
        }
    }
}
