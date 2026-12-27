package com.waifucave.moss.phone.ui.openui

import com.waifucave.moss.phone.ui.phoneText

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import com.openui.annotations.OpenUIComponent
import com.openui.annotations.OpenUIName
import com.openui.compose.OpenUIBinding
import com.openui.compose.rememberOpenUIField
import java.time.LocalDate
import java.time.ZoneOffset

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
        modifier = Modifier.semantics { contentDescription = label }) { Text(day.ifEmpty { phoneText("Choose date") }) }
    if (open) {
        val date = runCatching { LocalDate.parse(day).atStartOfDay().toInstant(ZoneOffset.UTC).toEpochMilli() }.getOrNull()
        val state = rememberDatePickerState(initialSelectedDateMillis = date)
        DatePickerDialog(onDismissRequest = { open = false }, confirmButton = {
            TextButton(enabled = state.selectedDateMillis != null, onClick = {
                state.selectedDateMillis?.let { change(java.time.Instant.ofEpochMilli(it).atOffset(ZoneOffset.UTC).toLocalDate().toString()) }
                open = false
            }) { Text(phoneText("Done")) }
        }, dismissButton = { TextButton(onClick = { open = false }) { Text(phoneText("Cancel")) } }) { DatePicker(state) }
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
