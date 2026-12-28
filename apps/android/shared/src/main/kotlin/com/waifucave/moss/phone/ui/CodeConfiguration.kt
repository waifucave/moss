package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import org.json.JSONObject

/** Just the supported Code controls. A host's settings file and the surrounding settings records never leave the host. */
internal fun settingsJson(entries: List<SettingsEntry>): String {
    val result = JSONObject()
    for (field in entries.sortedBy { it.id }) {
        if (!field.shown(PhoneApp.code)) continue
        when (field.knownKind) {
            SettingKind.secret, SettingKind.state, null -> continue
            else -> Unit
        }
        when (val v = field.value) {
            is SettingValue.Bool -> result.put(field.id, v.value)
            is SettingValue.Number -> if (v.value.isFinite()) result.put(field.id, v.value)
            is SettingValue.Text -> result.put(field.id, v.value)
            SettingValue.Null -> result.put(field.id, JSONObject.NULL)
            null -> Unit
        }
    }
    return result.toString(2)
}

@Composable
internal fun CodeConfiguration(entries: List<SettingsEntry>) {
    val json = remember(entries) { settingsJson(entries) }
    Text(phoneText("Current MOSS Code values on the linked environment. Secret settings and device status are left out. Edit values in Settings."),
        style = MossType.line, color = MossTheme.colors.secondary, modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp))
    HandoffActions("MOSS Code settings.json", remember(json) { json.encodeToByteArray() }, inTextColumn = true)
    SelectionContainer {
        Text(json, modifier = Modifier.padding(16.dp).testTag("settings-json"), style = MossType.footnote.copy(fontFamily = FontFamily.Monospace), color = MossTheme.colors.text)
    }
}
