package com.waifucave.moss.phone.ui.openui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.openui.annotations.OpenUIComponent
import com.openui.annotations.OpenUIName
import com.openui.compose.OpenUIBinding
import com.openui.compose.OpenUIForm
import com.openui.compose.rememberOpenUIField
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.MossType
import java.time.LocalDate
import java.time.ZoneOffset

/** Fields and the buttons that send them: a press sends each field as a 'Label: value' line. */
@OpenUIName("Form")
@OpenUIComponent
@Composable
fun CwForm(name: String, fields: List<CwFormControlComponent>, buttons: VaButtonsComponent) {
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
sealed interface CwFieldInput {
    @JvmInline value class AsInput(val v: VaInputComponent) : CwFieldInput
    @JvmInline value class AsTextArea(val v: VaTextAreaComponent) : CwFieldInput
    @JvmInline value class AsSelect(val v: VaSelectComponent) : CwFieldInput
    @JvmInline value class AsRadioGroup(val v: VaRadioGroupComponent) : CwFieldInput
    @JvmInline value class AsCheckBoxGroup(val v: VaCheckBoxGroupComponent) : CwFieldInput
    @JvmInline value class AsSlider(val v: VaSliderComponent) : CwFieldInput
    @JvmInline value class AsSegments(val v: CwSegmentsComponent) : CwFieldInput
    @JvmInline value class AsToggle(val v: CwToggleComponent) : CwFieldInput
    @JvmInline value class AsDatePicker(val v: CwDatePickerComponent) : CwFieldInput
    @JvmInline value class AsSuggest(val v: CwSuggestComponent) : CwFieldInput
}

/** A labelled field of a Form. */
@OpenUIName("FormControl")
@OpenUIComponent
@Composable
fun CwFormControl(label: String, input: CwFieldInput, hint: String? = null) {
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

@OpenUIName("Segments")
@OpenUIComponent
@Composable
fun CwSegments(name: String, options: List<VaOption>, value: OpenUIBinding<String?>) {
    val slot = LocalVisualFieldSlot.current
    val field = rememberOpenUIField(name, value)
    val current = field.value.orEmpty()
    VisualFieldLine(slot, name, options.firstOrNull { it.value == current }?.shown ?: current)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.semantics { contentDescription = slot?.label ?: name }) {
        options.forEach { option ->
            FilterChip(selected = option.value == current, onClick = { field.value = option.value },
                enabled = !LocalVisualBlock.current.live && field.enabled, label = { Text(option.shown) })
        }
    }
}

@OpenUIName("Toggle")
@OpenUIComponent
@Composable
fun CwToggle(name: String, value: OpenUIBinding<Boolean?>) {
    val field = rememberOpenUIField(name, value)
    val slot = LocalVisualFieldSlot.current
    VisualFieldLine(slot, name, if (field.value == true) "Yes" else "No")
    Switch(checked = field.value == true, onCheckedChange = { field.value = it },
        enabled = !LocalVisualBlock.current.live && field.enabled,
        modifier = Modifier.semantics { contentDescription = slot?.label ?: name })
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun CodeDay(day: String, label: String, change: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    OutlinedButton(onClick = { open = true }, enabled = !LocalVisualBlock.current.live,
        modifier = Modifier.semantics { contentDescription = label }) { Text(day.ifEmpty { "Choose date" }) }
    if (open) {
        val date = runCatching { LocalDate.parse(day).atStartOfDay().toInstant(ZoneOffset.UTC).toEpochMilli() }.getOrNull()
        val state = rememberDatePickerState(initialSelectedDateMillis = date)
        DatePickerDialog(onDismissRequest = { open = false }, confirmButton = {
            TextButton(enabled = state.selectedDateMillis != null, onClick = {
                state.selectedDateMillis?.let { change(java.time.Instant.ofEpochMilli(it).atOffset(ZoneOffset.UTC).toLocalDate().toString()) }
                open = false
            }) { Text("Done") }
        }, dismissButton = { TextButton(onClick = { open = false }) { Text("Cancel") } }) { DatePicker(state) }
    }
}

@OpenUIName("DatePicker")
@OpenUIComponent
@Composable
fun CwDatePicker(name: String, value: OpenUIBinding<String?>) {
    val field = rememberOpenUIField(name, value)
    val slot = LocalVisualFieldSlot.current
    VisualFieldLine(slot, name, field.value.orEmpty())
    CodeDay(field.value.orEmpty(), slot?.label ?: name) { field.value = it }
}

@OpenUIName("Suggest")
@OpenUIComponent
@Composable
fun CwSuggest(name: String, suggestions: List<String>, value: OpenUIBinding<String?>) {
    val field = rememberOpenUIField(name, value)
    val slot = LocalVisualFieldSlot.current
    val query = field.value.orEmpty()
    VisualFieldLine(slot, name, query)
    CodeInput(slot?.label ?: name, query) { field.value = it }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        suggestions.filter { it.contains(query, ignoreCase = true) }.take(5).forEach { s ->
            SuggestionChip(onClick = { field.value = s }, label = { Text(s) }, enabled = !LocalVisualBlock.current.live && field.enabled)
        }
    }
}
