package com.waifucave.moss.phone.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp

/** These switches last for a single visit. They never schedule anything. */
internal class DemoExamples {
    var fares by mutableStateOf(true)
    var morning by mutableStateOf(true)
}
internal val LocalDemoExamples = staticCompositionLocalOf<DemoExamples?> { null }

@Composable
internal fun DemoExamplePage(examples: DemoExamples, routine: Boolean, nav: @Composable () -> Unit) {
    val c = MossTheme.colors
    val heading = if (routine) "Poppy" else phoneText("Installed plugins")
    PlacePage(if (routine) phoneText("Routines") else phoneText("Plugins"), nav) { pad ->
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(pad).padding(20.dp)) {
            Text(heading, style = MossType.footnote, color = c.quiet, modifier = Modifier.padding(12.dp))
            val enabled = !routine || examples.fares
            val on = if (routine) examples.fares && examples.morning else examples.fares
            RowsCard {
                Row(Modifier.fillMaxWidth().testTag(if (routine) "demo-morning" else "demo-fares")
                    .toggleable(value = on, enabled = enabled, role = Role.Switch) { if (routine) examples.morning = it else examples.fares = it }
                    .padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f).padding(end = 12.dp)) {
                        Text(if (routine) phoneText("Check the morning trains to the coast") else phoneText("Train fares"), style = MossType.body, color = c.text)
                        Text(if (routine) phoneText("Every day at 8:00") else phoneText("Lets Poppy check train prices."), style = MossType.footnote, color = c.quiet)
                    }
                    Switch(checked = on, enabled = enabled, onCheckedChange = null)
                }
            }
            Text(when {
                !routine -> phoneText("Changes here last until you leave the demo.")
                !enabled -> phoneText("Turn on Train fares in Plugins to use this routine.")
                else -> phoneText("Demo only. No checks run and no reminders are sent.")
            }, style = MossType.footnote, color = c.quiet, modifier = Modifier.padding(12.dp))
        }
    }
}

@Composable
internal fun DemoConnection(done: () -> Unit, title: String = phoneText("Screen"),
    words: String = phoneText("Pair this phone with your own environment to see and control its screen. The demo has no live screen.")) {
    BackHandler(onBack = done)
    Box(Modifier.fillMaxSize().background(MossTheme.colors.background)) {
        PlacePage(title, { RoundButton(MossIcon.ArrowLeft.vector, phoneText("Back")) { done() } }) { pad ->
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(pad), verticalArrangement = Arrangement.Center) {
                EmptyLine(words)
                Spacer(Modifier.height(16.dp))
                EmptyLine(phoneText("Leave the demo and tap Get started to pair."))
            }
        }
    }
}

@Composable
internal fun DemoBotTask(id: String, name: String, engine: com.waifucave.moss.phone.demo.DemoEngineClient, close: () -> Unit) {
    val saved = remember(engine, id) { engine.task(id) }
    var text by remember(engine, id) { mutableStateOf(saved) }
    BackHandler(onBack = close)
    PlacePage(name, { RoundButton(MossIcon.ArrowLeft.vector, phoneText("Back")) { close() } }, actions = {
        androidx.compose.material3.TextButton({ engine.saveTask(id, text); close() }, enabled = text != saved) { Text(phoneText("Save")) }
    }) { pad ->
        Column(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(pad).padding(20.dp)) {
            androidx.compose.material3.OutlinedTextField(text, { text = it }, Modifier.fillMaxWidth(), minLines = 3,
                label = { Text(phoneText("What should it do?")) })
            Text(phoneText("Changes here last until you leave the demo."), style = MossType.footnote,
                color = MossTheme.colors.quiet, modifier = Modifier.padding(vertical = 12.dp))
        }
    }
}
