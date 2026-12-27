@file:Suppress("EnumEntryName")

package com.waifucave.moss.phone.ui.openui

import com.waifucave.moss.phone.ui.phoneText

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.RadioButton
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.openui.annotations.OpenUIComponent
import com.openui.annotations.OpenUIModel
import com.openui.annotations.OpenUIName
import com.openui.compose.LocalOpenUITrigger
import com.openui.compose.OpenUIActionPlan
import com.openui.compose.OpenUIBinding
import com.openui.compose.OpenUIChildren
import com.openui.compose.OpenUIForm
import com.openui.compose.rememberOpenUIField
import com.openui.lang.OpenUIValue
import com.waifucave.moss.phone.ui.BotTable
import com.waifucave.moss.phone.ui.CardPalette
import com.waifucave.moss.phone.ui.MossIcon
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.MossType
import com.waifucave.moss.phone.ui.TableWords
import com.waifucave.moss.phone.ui.markdownText
import kotlin.math.roundToInt

// MOSS's OpenUI Lang components, drawn natively: the desktop's catalogue (plugins/moss/plugins/conversation/client/openui/
// catalog.ts) under the same names, with the same props in the same positional order, so a block a bot writes draws on the
// phone as on the desktop. Each function's KDoc summary is the catalogue's description, word for word (it is what the spec
// carries); a prop carries no @param text (the catalogue gives its props none). Kotlin names are prefixed `Va` so they never
// clash with Material's own (Button, Slider, ...).
//
// Everything the bot wrote is drawn as text: no HTML, no image, no colour of the bot's. Colours are the theme's. A press goes
// through the block's gate (VisualPress.kt); fields and buttons wait while the block is live.

/** What a number field keeps as a number (JavaScript's `Number(raw)` for the plain forms). */
private val NUMBER = Regex("^[+-]?(\\d+\\.?\\d*|\\.\\d+)([eE][+-]?\\d+)?$")

/** How a control that waits (the turn runs, or a press is on its way) is drawn. */
private const val WAITING = 0.5f

private fun Modifier.waiting(off: Boolean): Modifier = if (off) alpha(WAITING) else this

// ─── Layout and text ───────────────────────────────────────────────────────

/** The catalogue's colour names, in its order (an unknown name is never a failure: the card draws as without). */
enum class VaColor { gold, coral, sky, mint, violet, lagoon, lime, orchid, ember, iris }

/** The box everything sits in: the root of every program. color sets the whole card's accent (its first chart series, primary buttons and figures). Names: gold, coral, sky, mint, violet, lagoon, lime, orchid, ember, iris. Use one only when colour carries meaning; left out, the default stands. */
@OpenUIName("Card")
@OpenUIComponent
@Composable
fun VaCard(children: OpenUIChildren, color: VaColor? = null) {
    // A card's own colour (by name) replaces the bot's for everything in it; with none, the bot's stands.
    val accent = color?.name ?: LocalCardAccent.current
    CompositionLocalProvider(LocalCardAccent provides accent) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            for (child in children) child.Content()
        }
    }
}

/** A card's title, with an optional line under it. */
@OpenUIName("CardHeader")
@OpenUIComponent
@Composable
fun VaCardHeader(title: String, subtitle: String? = null) {
    val c = MossTheme.colors
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(title, style = MossType.title, color = c.text, modifier = Modifier.semantics { heading() })
        if (!subtitle.isNullOrEmpty()) Text(subtitle, style = MossType.line, color = c.secondary)
    }
}

/** TextContent's sizes (the catalogue's enum, in its order). */
enum class VaTextSize { small, default, large }

/** A paragraph of text; it takes inline Markdown: bold, italic, code, links (no headings, lists or code blocks). */
@OpenUIName("TextContent")
@OpenUIComponent
@Composable
fun VaTextContent(text: String, size: VaTextSize? = null) {
    val style = when (size) {
        VaTextSize.small -> MossType.footnote
        VaTextSize.large -> MossType.title.copy(fontWeight = FontWeight.Normal)
        else -> MossType.body
    }
    Text(visualInlineText(text), style = style, color = MossTheme.colors.text, modifier = Modifier.fillMaxWidth())
}

/** Callout's variants (the catalogue's enum, in its order). */
enum class VaCalloutVariant { info, success, warning, error }

/** A short highlighted note; title and description take inline Markdown: bold, italic, code, links. Its variant gives its meaning. */
@OpenUIName("Callout")
@OpenUIComponent
@Composable
fun VaCallout(title: String, description: String? = null, variant: VaCalloutVariant? = null) {
    val c = MossTheme.colors
    val bar = when (variant ?: VaCalloutVariant.info) {
        VaCalloutVariant.info -> accentColour(LocalCardAccent.current) ?: c.secondary
        VaCalloutVariant.success -> c.success
        VaCalloutVariant.warning -> c.waiting
        VaCalloutVariant.error -> c.destructive
    }
    Row(
        Modifier.fillMaxWidth().height(IntrinsicSize.Min).padding(vertical = 2.dp)
            .semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(Modifier.width(3.dp).fillMaxHeight().background(bar, RoundedCornerShape(2.dp)).clearAndSetSemantics {})
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(visualInlineText(title), style = MossType.line.copy(fontWeight = FontWeight.SemiBold), color = c.text)
            if (!description.isNullOrEmpty()) Text(visualInlineText(description), style = MossType.line, color = c.text)
        }
    }
}

/** A value that is a string or a number (`string | number`), shown as its words. A number comes first so that one stays a number. */
sealed interface VaScalar {
    @JvmInline value class Num(val v: Double) : VaScalar
    @JvmInline value class Str(val v: String) : VaScalar

    /** What it shows (and sends): the desktop's `words()`. */
    val words: String get() = when (this) {
        is Num -> VisualWords.number(v)
        is Str -> v
    }
}

/** One figure with its label, e.g. a total or a result. color sets the figure's colour (the card's accent when left out). Names: gold, coral, sky, mint, violet, lagoon, lime, orchid, ember, iris. Use one only when colour carries meaning; left out, the default stands. */
@OpenUIName("Stat")
@OpenUIComponent
@Composable
fun VaStat(label: String, value: VaScalar, color: VaColor? = null) {
    val c = MossTheme.colors
    // The figure wears its own colour, else the card's accent, else the text's colour.
    val figure = accentText(color?.name ?: LocalCardAccent.current, 3f)
    Column(Modifier.semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(label, style = MossType.caption, color = c.secondary)
        Text(value.words, style = MossType.title.copy(fontSize = 20.sp, lineHeight = 26.sp, fontWeight = FontWeight.Bold), color = figure)
    }
}

/** A thin line between sections. */
@OpenUIName("Separator")
@OpenUIComponent
@Composable
fun VaSeparator() {
    HorizontalDivider(Modifier.clearAndSetSemantics {}, color = MossTheme.colors.stroke)
}

/** Stack's directions (the catalogue's enum, in its order). */
enum class VaDirection { row, column }

/** Lays its children out in a row or a column. */
@OpenUIName("Stack")
@OpenUIComponent
@Composable
fun VaStack(children: OpenUIChildren, direction: VaDirection? = null) {
    if (direction == VaDirection.row) {
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            for (child in children) child.Content()
        }
    } else {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) { for (child in children) child.Content() }
    }
}

// ─── Lists, tables and charts ──────────────────────────────────────────────

/** A list of rows. */
@OpenUIName("List")
@OpenUIComponent
@Composable
fun VaList(items: List<VaListItemComponent>, ordered: Boolean? = null) {
    val c = MossTheme.colors
    Column(Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        items.forEachIndexed { i, item ->
            if (i > 0) HorizontalDivider(color = c.stroke)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val marker = if (ordered == true) "${i + 1}." else "•"
                Text(
                    marker, style = MossType.line, color = c.secondary,
                    modifier = Modifier.widthIn(min = 16.dp).let { if (ordered == true) it else it.clearAndSetSemantics {} },
                )
                item()
            }
        }
    }
}

/** One row of a List; title and subtitle take inline Markdown: bold, italic, code, links (links show as plain text in a pressable row); with an action it is pressable. */
@OpenUIName("ListItem")
@OpenUIComponent
@Composable
fun VaListItem(title: String, subtitle: String? = null, action: OpenUIActionPlan? = null) {
    val c = MossTheme.colors
    val block = LocalVisualBlock.current
    val trigger = LocalOpenUITrigger.current
    val words: @Composable () -> Unit = {
        Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
            // A link shows as a link in a plain row; in a pressable row it shows as its words and where it goes.
            Text(visualInlineText(title, links = action == null), style = MossType.line.copy(fontWeight = FontWeight.Medium), color = if (action == null) c.text else accentText())
            if (!subtitle.isNullOrEmpty()) Text(visualInlineText(subtitle, links = action == null), style = MossType.footnote, color = c.secondary)
        }
    }
    if (action == null) {
        Box(Modifier.fillMaxWidth()) { words() }
    } else {
        val on = block.pressable(title)
        Row(
            Modifier.fillMaxWidth().waiting(!on)
                .clickable(enabled = on, role = Role.Button) { block.press(title) { trigger.invoke(title, action, false) } }
                .heightIn(min = 44.dp).padding(vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.weight(1f)) { words() }
            Icon(MossIcon.ChevronRight.vector, null, tint = c.secondary)
        }
    }
}

/** A table: column headers, then rows of cells in the same order; text cells take inline Markdown: bold, italic, code, links. */
@OpenUIName("Table")
@OpenUIComponent
@Composable
fun VaTable(headers: List<String>, rows: List<List<OpenUIValue>>) {
    // In a bot's card it is the table of the bot's answers.
    if (!LocalCodingReply.current) {
        val cells = rows.map { row -> row.map { if (it is OpenUIValue.Str) markdownText(VisualInline.runs(it.value)) else AnnotatedString(VisualWords.of(it)) } }
        BotTable(TableWords(headers.map(::AnnotatedString), cells, List(maxOf(headers.size, rows.maxOfOrNull { it.size } ?: 0)) { null }))
        return
    }
    val c = MossTheme.colors
    val columns = maxOf(headers.size, rows.maxOfOrNull { it.size } ?: 0)
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
        for (col in 0 until columns) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp), horizontalAlignment = Alignment.Start) {
                if (headers.isNotEmpty()) {
                    Text(
                        headers.getOrElse(col) { "" }, style = MossType.footnote.copy(fontWeight = FontWeight.SemiBold), color = c.text,
                        softWrap = false, modifier = Modifier.semantics { heading() },
                    )
                    HorizontalDivider(color = c.stroke)
                }
                for (row in rows) {
                    val cell = row.getOrNull(col) ?: OpenUIValue.NULL
                    Text(
                        if (cell is OpenUIValue.Str) visualInlineText(cell.value) else AnnotatedString(VisualWords.of(cell)),
                        style = MossType.footnote, color = c.text, softWrap = false,
                        modifier = Modifier.align(if (cell is OpenUIValue.Num) Alignment.End else Alignment.Start),
                    )
                }
            }
        }
    }
}

// ─── Buttons and forms ─────────────────────────────────────────────────────

/** Button's variants (the catalogue's enum, in its order). */
enum class VaButtonVariant { primary, secondary }

/** A button. Pressing it sends its label as the person's message unless its action says otherwise. color fills a primary button and outlines a secondary one (the card's accent when left out). Names: gold, coral, sky, mint, violet, lagoon, lime, orchid, ember, iris. Use one only when colour carries meaning; left out, the default stands. */
@OpenUIName("Button")
@OpenUIComponent
@Composable
fun VaButton(label: String, action: OpenUIActionPlan? = null, variant: VaButtonVariant? = null, color: VaColor? = null) {
    val c = MossTheme.colors
    val block = LocalVisualBlock.current
    val form = LocalVisualForm.current
    val trigger = LocalOpenUITrigger.current
    val primary = (variant ?: if (form?.buttons == 1) VaButtonVariant.primary else VaButtonVariant.secondary) == VaButtonVariant.primary
    val on = block.pressable(label)
    // A primary button is filled with its own colour, else the card's accent, else the text's colour; a secondary one is
    // outlined in its own colour only. The fill determines the ink.
    val fill = accentColour(color?.name ?: LocalCardAccent.current)
    val outline = if (!primary) accentColour(color?.name) ?: c.stroke else null
    val container = if (primary) (fill ?: c.inverse) else c.softButton.copy(alpha = 0f)
    val content = if (primary) (if (fill != null) CardPalette.inkFor(fill) else c.onInverse) else c.text
    Button(
        onClick = {
            val words = visualMessage(label, form)
            if (action == null) block.plain(words) else block.press(words) { trigger.invoke(label, action, false) }
        },
        enabled = on,
        shape = CircleShape,
        colors = ButtonDefaults.buttonColors(
            containerColor = container, contentColor = content,
            disabledContainerColor = container.copy(alpha = WAITING),
            disabledContentColor = content.copy(alpha = WAITING),
        ),
        border = if (outline != null && on) BorderStroke(1.dp, outline) else null,
        contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 14.dp, vertical = 8.dp),
        modifier = Modifier.heightIn(min = 48.dp),
    ) {
        Text(label, style = MossType.line.copy(fontWeight = FontWeight.SemiBold))
    }
}

/** A row of buttons. */
@OpenUIName("Buttons")
@OpenUIComponent
@Composable
fun VaButtons(buttons: List<VaButtonComponent>) {
    FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        buttons.forEach { it() }
    }
}

/** Fields and the buttons that send them: a press sends each field as a 'Label: value' line. */
@OpenUIName("Form")
@OpenUIComponent
@Composable
fun VaForm(name: String, fields: List<VaFormControlComponent>, buttons: VaButtonsComponent) {
    val formName = name.ifEmpty { "form" }
    val count = buttons.buttons.size
    val lines = remember(count) { VisualFormLines(count) }
    OpenUIForm(formName) {
        CompositionLocalProvider(LocalVisualForm provides lines) {
            Column(Modifier.fillMaxWidth().semantics { contentDescription = formName }, verticalArrangement = Arrangement.spacedBy(14.dp)) {
                fields.forEachIndexed { i, field -> CompositionLocalProvider(LocalVisualFieldIndex provides i) { field() } }
                buttons()
            }
        }
    }
}

/** What a FormControl holds (the catalogue's union, in its order): every case is a component, so `input()` draws it. */
sealed interface VaFieldInput {
    @JvmInline value class AsInput(val v: VaInputComponent) : VaFieldInput
    @JvmInline value class AsTextArea(val v: VaTextAreaComponent) : VaFieldInput
    @JvmInline value class AsSelect(val v: VaSelectComponent) : VaFieldInput
    @JvmInline value class AsRadioGroup(val v: VaRadioGroupComponent) : VaFieldInput
    @JvmInline value class AsCheckBoxGroup(val v: VaCheckBoxGroupComponent) : VaFieldInput
    @JvmInline value class AsSlider(val v: VaSliderComponent) : VaFieldInput
    // Only the coding library registers these four input components.
    @JvmInline value class AsSegments(val v: CwSegmentsComponent) : VaFieldInput
    @JvmInline value class AsToggle(val v: CwToggleComponent) : VaFieldInput
    @JvmInline value class AsDatePicker(val v: CwDatePickerComponent) : VaFieldInput
    @JvmInline value class AsSuggest(val v: CwSuggestComponent) : VaFieldInput
}

/** A labelled field of a Form. */
@OpenUIName("FormControl")
@OpenUIComponent
@Composable
fun VaFormControl(label: String, input: VaFieldInput, hint: String? = null) {
    val c = MossTheme.colors
    val index = LocalVisualFieldIndex.current ?: 0
    val slot = remember(label, index) { VisualFieldSlot(label, index) }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        // The field takes the label as its own name.
        Text(label, style = MossType.line.copy(fontWeight = FontWeight.Medium), color = c.text, modifier = Modifier.clearAndSetSemantics {})
        CompositionLocalProvider(LocalVisualFieldSlot provides slot) { input() }
        if (!hint.isNullOrEmpty()) Text(hint, style = MossType.footnote, color = c.secondary)
    }
}

/** Input's types (the catalogue's enum, in its order). */
enum class VaInputType { text, email, number }

/** A one-line text field; type number keeps a number, for sums. */
@OpenUIName("Input")
@OpenUIComponent
@Composable
fun VaInput(name: String, placeholder: String? = null, type: VaInputType? = null, value: OpenUIBinding<VaScalar?>) {
    val block = LocalVisualBlock.current
    val slot = LocalVisualFieldSlot.current
    val fieldName = name.ifEmpty { "field" }
    val numeric = type == VaInputType.number
    val field = rememberOpenUIField(fieldName, value)
    val words = field.value?.words ?: ""
    // What is typed is kept as typed ("1." stays "1." on the way to "1.5"); the stored value follows it.
    var text by remember { mutableStateOf(words) }
    fun stored(raw: String): VaScalar = (if (numeric && NUMBER.matches(raw)) raw.toDoubleOrNull()?.takeIf { it.isFinite() } else null)?.let { VaScalar.Num(it) } ?: VaScalar.Str(raw)
    LaunchedEffect(words) { if (stored(text).words != words) text = words }
    VisualFieldLine(slot, fieldName, words)
    val named = slot?.label ?: placeholder?.takeIf { it.isNotEmpty() } ?: fieldName
    OutlinedTextField(
        value = text,
        onValueChange = { raw -> text = raw; field.value = stored(raw) },
        modifier = Modifier.fillMaxWidth().onFocusChanged { field.focusChanged(it.isFocused) }.semantics { contentDescription = named },
        enabled = !block.live && field.enabled,
        singleLine = true,
        placeholder = { Text(placeholder ?: "", style = MossType.body) },
        textStyle = MossType.body.copy(color = MossTheme.colors.text),
        shape = RoundedCornerShape(12.dp),
        colors = fieldColors(),
        keyboardOptions = KeyboardOptions(keyboardType = if (numeric) KeyboardType.Decimal else if (type == VaInputType.email) KeyboardType.Email else KeyboardType.Text),
    )
}

/** A text field of several lines. */
@OpenUIName("TextArea")
@OpenUIComponent
@Composable
fun VaTextArea(name: String, placeholder: String? = null, value: OpenUIBinding<String?>) {
    val block = LocalVisualBlock.current
    val slot = LocalVisualFieldSlot.current
    val fieldName = name.ifEmpty { "field" }
    val field = rememberOpenUIField(fieldName, value)
    val words = field.value ?: ""
    VisualFieldLine(slot, fieldName, words)
    val named = slot?.label ?: placeholder?.takeIf { it.isNotEmpty() } ?: fieldName
    OutlinedTextField(
        value = words,
        onValueChange = { field.value = it },
        modifier = Modifier.fillMaxWidth().onFocusChanged { field.focusChanged(it.isFocused) }.semantics { contentDescription = named },
        enabled = !block.live && field.enabled,
        minLines = 3,
        placeholder = { Text(placeholder ?: "", style = MossType.body) },
        textStyle = MossType.body.copy(color = MossTheme.colors.text),
        shape = RoundedCornerShape(12.dp),
        colors = fieldColors(),
    )
}

/** A choice for Select, RadioGroup or CheckBoxGroup. */
@OpenUIName("Option")
@OpenUIModel
data class VaOption(val value: String, val label: String) {
    /** What the option shows: its label, else its value. */
    val shown: String get() = label.ifEmpty { value }
}

/** A drop-down of options. */
@OpenUIName("Select")
@OpenUIComponent
@Composable
fun VaSelect(name: String, options: List<VaOption>, placeholder: String? = null, value: OpenUIBinding<String?>) {
    val c = MossTheme.colors
    val block = LocalVisualBlock.current
    val slot = LocalVisualFieldSlot.current
    val fieldName = name.ifEmpty { "field" }
    val field = rememberOpenUIField(fieldName, value)
    val current = field.value ?: ""
    val chosen = options.firstOrNull { it.value == current }
    var open by remember { mutableStateOf(false) }
    VisualFieldLine(slot, fieldName, chosen?.shown ?: current)
    val on = !block.live && field.enabled
    Box(Modifier.fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth().waiting(!on).clip(RoundedCornerShape(12.dp)).background(c.softButton)
                .clickable(enabled = on, role = Role.DropdownList) { open = true }
                .heightIn(min = 48.dp).padding(horizontal = 10.dp, vertical = 9.dp)
                .semantics(mergeDescendants = true) { contentDescription = slot?.label ?: fieldName; stateDescription = chosen?.shown ?: VisualStrings.NO_VALUE },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                chosen?.shown ?: placeholder?.takeIf { it.isNotEmpty() } ?: VisualStrings.SELECT_PLACEHOLDER,
                style = MossType.body, color = if (chosen == null) c.secondary else accentText(), modifier = Modifier.weight(1f),
            )
            Icon(MossIcon.ChevronsVertical.vector, null, tint = c.secondary)
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            options.forEach { o ->
                DropdownMenuItem(
                    text = { Text(o.shown, style = MossType.body, color = if (o.value == current) accentText() else c.text) },
                    trailingIcon = if (o.value == current) ({ Icon(MossIcon.Check.vector, phoneText("Selected"), tint = accentText()) }) else null,
                    onClick = { field.value = o.value; field.validate(); open = false },
                )
            }
        }
    }
}

/** Options of which one is picked. */
@OpenUIName("RadioGroup")
@OpenUIComponent
@Composable
fun VaRadioGroup(name: String, options: List<VaOption>, value: OpenUIBinding<String?>) {
    val c = MossTheme.colors
    val block = LocalVisualBlock.current
    val slot = LocalVisualFieldSlot.current
    val fieldName = name.ifEmpty { "field" }
    val field = rememberOpenUIField(fieldName, value)
    val current = field.value ?: ""
    VisualFieldLine(slot, fieldName, options.firstOrNull { it.value == current }?.shown ?: current)
    val on = !block.live && field.enabled
    Column(Modifier.fillMaxWidth().selectableGroup().semantics { contentDescription = slot?.label ?: fieldName }) {
        options.forEach { o ->
            val picked = o.value == current
            Row(
                Modifier.fillMaxWidth().waiting(!on).heightIn(min = 48.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(if (picked) (accentColour(LocalCardAccent.current) ?: c.text).copy(alpha = 0.10f) else c.card.copy(alpha = 0f))
                    .padding(horizontal = 10.dp)
                    .selectable(selected = picked, enabled = on, role = Role.RadioButton) { field.value = o.value; field.validate() },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RadioButton(selected = picked, onClick = null, colors = RadioButtonDefaults.colors(selectedColor = accentColour(LocalCardAccent.current) ?: c.inverse, unselectedColor = c.secondary))
                Spacer(Modifier.width(10.dp))
                Text(o.shown, style = MossType.line, color = c.text)
            }
        }
    }
}

/** Options of which any number are ticked. */
@OpenUIName("CheckBoxGroup")
@OpenUIComponent
@Composable
fun VaCheckBoxGroup(name: String, options: List<VaOption>, value: OpenUIBinding<List<String>?>) {
    val c = MossTheme.colors
    val block = LocalVisualBlock.current
    val slot = LocalVisualFieldSlot.current
    val fieldName = name.ifEmpty { "field" }
    val field = rememberOpenUIField(fieldName, value)
    val ticked = field.value ?: emptyList()
    VisualFieldLine(slot, fieldName, options.filter { it.value in ticked }.joinToString(", ") { it.shown })
    val on = !block.live && field.enabled
    Column(Modifier.fillMaxWidth().semantics { contentDescription = slot?.label ?: fieldName }) {
        options.forEach { o ->
            val checked = o.value in ticked
            Row(
                Modifier.fillMaxWidth().waiting(!on).heightIn(min = 48.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(if (checked) (accentColour(LocalCardAccent.current) ?: c.text).copy(alpha = 0.10f) else c.card.copy(alpha = 0f))
                    .padding(horizontal = 10.dp)
                    .toggleable(value = checked, enabled = on, role = Role.Checkbox) {
                        field.value = if (checked) ticked.filter { it != o.value } else ticked.filter { it != o.value } + o.value
                        field.validate()
                    },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val fill = accentColour(LocalCardAccent.current) ?: c.inverse
                Checkbox(checked = checked, onCheckedChange = null, colors = CheckboxDefaults.colors(checkedColor = fill, checkmarkColor = CardPalette.inkFor(fill), uncheckedColor = c.secondary))
                Spacer(Modifier.width(10.dp))
                Text(o.shown, style = MossType.line, color = c.text)
            }
        }
    }
}

/** A number picked on a scale, for sums. */
@OpenUIName("Slider")
@OpenUIComponent
@Composable
fun VaSlider(name: String, min: Double, max: Double, step: Double? = null, value: OpenUIBinding<Double?>) {
    val c = MossTheme.colors
    val block = LocalVisualBlock.current
    val slot = LocalVisualFieldSlot.current
    val fieldName = name.ifEmpty { "field" }
    // The desktop's defaults: max above min else min + 100, a step above 0 else 1, the value min until set.
    val lo = min
    val hi = if (max > min) max else min + 100
    val by = if ((step ?: 0.0) > 0) step!! else 1.0
    val field = rememberOpenUIField(fieldName, value)
    val current = (field.value ?: lo).coerceIn(lo, hi)
    VisualFieldLine(slot, fieldName, VisualWords.number(current))
    val steps = (((hi - lo) / by).roundToInt() - 1).coerceAtLeast(0)
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Slider(
            value = current.toFloat(),
            onValueChange = { v -> field.value = (lo + ((v - lo) / by).roundToInt() * by).coerceIn(lo, hi) },
            modifier = Modifier.weight(1f).semantics { contentDescription = slot?.label ?: fieldName },
            enabled = !block.live && field.enabled,
            valueRange = lo.toFloat()..hi.toFloat(),
            steps = steps,
            colors = SliderDefaults.colors(thumbColor = accentColour(LocalCardAccent.current) ?: c.inverse, activeTrackColor = accentColour(LocalCardAccent.current) ?: c.inverse, inactiveTrackColor = c.tertiary),
        )
        Text(VisualWords.number(current), style = MossType.line, color = accentText(), modifier = Modifier.widthIn(min = 32.dp).clearAndSetSemantics {})
    }
}

// ─── Shared pieces ─────────────────────────────────────────────────────────

@Composable
internal fun fieldColors() = MossTheme.colors.let { c ->
    OutlinedTextFieldDefaults.colors(
        focusedTextColor = c.text, unfocusedTextColor = c.text, disabledTextColor = c.text.copy(alpha = WAITING),
        focusedContainerColor = c.card, unfocusedContainerColor = c.card, disabledContainerColor = c.softButton,
        focusedBorderColor = accentText(), unfocusedBorderColor = c.stroke, disabledBorderColor = c.stroke,
        cursorColor = accentText(), focusedPlaceholderColor = c.secondary, unfocusedPlaceholderColor = c.secondary, disabledPlaceholderColor = c.secondary,
    )
}

/** Writes the field's "Label: value" words into its form (nothing outside a form). */
@Composable
internal fun VisualFieldLine(slot: VisualFieldSlot?, fallbackLabel: String, words: String) {
    val form = LocalVisualForm.current ?: return
    val index = slot?.index ?: 0
    val label = slot?.label ?: fallbackLabel
    SideEffect { form.set(index, label, words) }
    DisposableEffect(form, index) { onDispose { form.remove(index) } }
}
