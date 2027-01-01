package com.waifucave.moss.phone.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.SessionRow
import com.waifucave.moss.phone.vm.NewSessionModel
import com.waifucave.moss.phone.vm.SessionsListModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** Creation uses the active paired environment and an independent draft. Once acknowledged,
 * a delayed session list can only be refreshed, never used to send a second start. */
@Composable
internal fun ProjectStartScreen(model: NewSessionModel, sessions: SessionsListModel, close: (SessionRow?) -> Unit) {
    var created by remember(model) { mutableStateOf<String?>(null) }
    var refresh by remember { mutableIntStateOf(0) }
    var waiting by remember { mutableStateOf(true) }
    val id = created
    val kept = LocalKeptForms.current
    fun forget() { kept?.set("new-project/name", null) }
    BackHandler(enabled = model.starting) {}
    if (id == null) {
        NewProjectScreen(model, onStarted = { created = it }, onCancel = { if (!model.starting) { forget(); close(null) } })
        return
    }
    LaunchedEffect(id) { forget() }
    LaunchedEffect(id, refresh) {
        waiting = true
        sessions.load()
        val row = sessions.sessions.firstOrNull { it.id == id && it.isProjectLead }
        if (row != null) close(row) else waiting = false
    }
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        if (waiting) CircularProgressIndicator()
        else AlertDialog(onDismissRequest = { close(null) }, title = { Text(phoneText("Project created")) },
            text = { Text(phoneText("The session list hasn’t refreshed yet.")) },
            confirmButton = { TextButton(onClick = { refresh++ }) { Text(phoneText("Open project")) } },
            dismissButton = { TextButton(onClick = { close(null) }) { Text(phoneText("Done")) } })
    }
}

@Composable
internal fun ProjectFields(model: NewSessionModel) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    var expanded by remember { mutableStateOf(false) }
    val chosen = model.backends.firstOrNull { it.id == model.backend }
    Column(Modifier.fillMaxWidth().padding(horizontal = 22.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        OutlinedTextField(model.projectName, { model.projectName = it }, singleLine = true,
            modifier = Modifier.fillMaxWidth().testTag("project-name"), label = { Text(phoneText("Project name")) },
            isError = model.projectName.trim().length > 120,
            supportingText = if (model.projectName.trim().length > 120) ({ Text(phoneText("Use up to 120 characters.")) }) else null,
            colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = c.text, unfocusedBorderColor = c.stroke, cursorColor = c.text))
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(phoneText("Environment"), style = MossType.body, color = c.text)
            Spacer(Modifier.width(14.dp))
            NameText(model.hostName, MossType.name, c.secondary, Modifier.weight(1f))
        }
        Text(phoneText("To use another paired environment, switch in Settings first."), style = MossType.footnote, color = c.secondary)
        if (chosen == null) {
            Text(phoneText("No installed agents can lead a project here."), style = MossType.line, color = c.secondary)
        } else {
            Box {
                Surface(onClick = { expanded = true }, color = c.softButton, shape = MaterialTheme.shapes.large,
                    modifier = Modifier.fillMaxWidth().testTag("project-lead")) {
                    Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(phoneText("Main agent"), style = MossType.body, color = c.text)
                        AgentMark(chosen.id, 24.dp)
                        NameText(chosen.name, MossType.name, c.text, Modifier.weight(1f))
                        Icon(MossIcon.ChevronDown.vector, null, tint = c.secondary)
                    }
                }
                DropdownMenu(expanded, { expanded = false }) {
                    model.backends.forEach { agent ->
                        DropdownMenuItem(text = { Text(agent.name) }, leadingIcon = { AgentMark(agent.id, 24.dp) },
                            trailingIcon = { if (agent.id == chosen.id) Icon(MossIcon.Check.vector, null) },
                            onClick = { expanded = false; scope.launch { model.chooseBackend(agent.id) } })
                    }
                }
            }
            Text(phoneText(model.leadHint), style = MossType.footnote, color = c.secondary)
        }
    }
}

@Composable
internal fun FinishProjectDialog(row: SessionRow, sessions: SessionsListModel, close: () -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var reason by remember { mutableStateOf<String?>(null) }
    if (failed) {
        AlertDialog(onDismissRequest = close, title = { Text(phoneText("Couldn’t finish the project")) },
            text = { Text(reason ?: phoneText("Stop the main agent or wait until it is done, and check that its environment is on.")) },
            confirmButton = { TextButton(onClick = close) { Text("OK") } })
        return
    }
    AlertDialog(onDismissRequest = { if (!busy) close() }, title = { Text(phoneText("Finish project?")) },
        text = { Text(phoneText("The main agent stops. Every session stays and goes on by itself.")) },
        confirmButton = {
            TextButton(enabled = !busy, onClick = {
                busy = true
                scope.launch {
                    try {
                        sessions.finishProject(row.id)
                        close()
                    } catch (e: CancellationException) { throw e }
                    catch (e: Exception) { reason = (e as? com.waifucave.moss.phone.model.EnvironmentRefused)?.words; failed = true }
                    finally { busy = false }
                }
            }) { Text(phoneText("Finish and keep sessions")) }
        },
        dismissButton = { TextButton(enabled = !busy, onClick = close) { Text(phoneText("Cancel")) } })
}
