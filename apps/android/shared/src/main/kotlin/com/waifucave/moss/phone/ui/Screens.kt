package com.waifucave.moss.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.waifucave.moss.phone.model.ModelGroup
import com.waifucave.moss.phone.model.PairedComputer
import com.waifucave.moss.phone.model.PairingProposal
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import com.waifucave.moss.phone.model.Bot
import com.waifucave.moss.phone.vm.NewBotModel
import com.waifucave.moss.phone.vm.NewSessionModel
import com.waifucave.moss.phone.vm.PairingModel
import com.waifucave.moss.phone.vm.message
import kotlinx.coroutines.launch

@Composable
private fun SectionTitle(text: String) {
    Text(text, style = MossType.footnote, fontWeight = FontWeight.Medium, color = MossTheme.colors.secondary,
        modifier = Modifier.padding(start = 32.dp, end = 32.dp, top = 22.dp, bottom = 6.dp).semantics { heading() })
}

@Composable
private fun Group(content: @Composable ColumnScope.() -> Unit) {
    val c = MossTheme.colors
    Column(Modifier.padding(horizontal = 22.dp).fillMaxWidth().background(c.softButton, RoundedCornerShape(20.dp)).padding(vertical = 4.dp), content = content)
}

/**
 * First run (and adding another host from Settings): scan the code shown on the computer, check the four words, confirm.
 * The same screen in both apps. The real build reads the code with the camera ([PairingCamera]) and always keeps a field to
 * paste it into; the fake build's pictures pass a `sampleCode` and show the sample code's button instead, and never open the camera.
 */
@Composable
fun PairingScreen(
    model: PairingModel,
    appName: String,
    sampleCode: String? = null,
    onCancel: (() -> Unit)? = null,
    welcome: Boolean = false,
    onPaired: (PairedComputer) -> Unit,
) {
    val waiting = model.step is PairingModel.Step.Confirming
    androidx.activity.compose.BackHandler(enabled = waiting) { /* The computer owns the pending decision. */ }
    LaunchedEffect(model, waiting) { if (waiting) model.confirm() }
    val scope = rememberCoroutineScope()
    val current = model.step
    var first by remember(model) { mutableStateOf(welcome) }
    LaunchedEffect(current) { if (current != PairingModel.Step.Scanning) first = false }
    when (current) {
        PairingModel.Step.Scanning -> {
            FirstPair(model, appName, first, sampleCode, onCancel) { value -> scope.launch { model.scanned(value) } }
            return
        }
        PairingModel.Step.Checking -> {
            DaybreakPage(model.app, Daybreak.Reaching, phoneText("Checking the code"), phoneText("Waiting for your environment."))
            return
        }
        is PairingModel.Step.Paired -> {
            LaunchedEffect(current) { onPaired(current.computer) }
            return
        }
        else -> Unit
    }
    val c = MossTheme.colors
    Scaffold(
        containerColor = c.background,
        topBar = {
            CenterAlignedTopAppBar(
                modifier = Modifier.softTop(),
                title = { Text(if (onCancel != null) phoneText("Add an environment") else phoneText("Pair with your environment"), style = MossType.title) },
                navigationIcon = {
                    if (onCancel != null && !waiting) {
                        RoundButton(MossIcon.Close.vector, phoneText("Cancel"), onClick = onCancel)
                    }
                },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = androidx.compose.ui.graphics.Color.Transparent),
            )
        },
        bottomBar = {
            when (val step = model.step) {
                is PairingModel.Step.Confirming -> Unit
                PairingModel.Step.AskingLink -> BottomButtons {
                    PrimaryButton(phoneText("Go on")) { scope.launch { model.goOn() } }
                    OutlinedButton(onClick = { model.declineLink() }, modifier = Modifier.fillMaxWidth().height(52.dp)) { Text(phoneText("Cancel"), color = c.text) }
                }
                is PairingModel.Step.Paired -> Unit
                is PairingModel.Step.Failed -> BottomButtons { PrimaryButton(phoneText("Try again")) { model.retry() } }
                else -> {}
            }
        },
    ) { pad ->
        Column(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(pad).padding(top = 16.dp, bottom = 16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            when (val step = model.step) {
                PairingModel.Step.Scanning, PairingModel.Step.Checking -> Unit
                is PairingModel.Step.Confirming -> Words(step.proposal)
                PairingModel.Step.AskingLink -> Done(MossIcon.Scan.vector, phoneText("Pair this phone with an environment?"), phoneText("Go on only if this code is on your own environment's screen."))
                is PairingModel.Step.Paired -> Unit
                is PairingModel.Step.Failed -> Done(MossIcon.Alert.vector, null, phoneText(step.error.message))
            }
        }
    }
}

@Composable
private fun BottomButtons(content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 24.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp), content = content)
}

@Composable
private fun PrimaryButton(text: String, onClick: () -> Unit) {
    val c = MossTheme.colors
    Button(onClick = onClick, modifier = Modifier.fillMaxWidth().height(52.dp),
        colors = ButtonDefaults.buttonColors(containerColor = c.inverse, contentColor = c.onInverse)) { Text(text, fontWeight = FontWeight.SemiBold) }
}

@Composable
private fun Words(p: PairingProposal) {
    val c = MossTheme.colors
    Text(phoneText("Waiting for {0}", p.computer), style = MossType.title.copy(fontSize = 20.sp, lineHeight = 26.sp), color = c.text,
        textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp).semantics { heading() })
    Spacer(Modifier.height(14.dp))
    Column(
        Modifier.padding(horizontal = 32.dp).clearAndSetSemantics { contentDescription = phoneText("The four words: {0}", p.words.joinToString(", ")) },
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        p.words.forEachIndexed { i, w ->
            Row(Modifier.fillMaxWidth().background(c.softButton, RoundedCornerShape(14.dp)).padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Text("${i + 1}", style = MossType.footnote, color = c.secondary, modifier = Modifier.width(22.dp))
                Text(w, style = MossType.title.copy(fontSize = 22.sp, lineHeight = 28.sp, fontWeight = FontWeight.Medium), color = c.text)
            }
        }
    }
    Spacer(Modifier.height(14.dp))
    Text(phoneText("Check these words and confirm on your environment."), style = MossType.footnote, color = c.secondary,
        textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 32.dp))
}

@Composable
private fun Done(icon: androidx.compose.ui.graphics.vector.ImageVector, title: String?, text: String) {
    val c = MossTheme.colors
    Spacer(Modifier.height(48.dp))
    Icon(icon, null, tint = c.text, modifier = Modifier.size(64.dp))
    Spacer(Modifier.height(16.dp))
    if (title != null) Text(title, style = MossType.title.copy(fontSize = 22.sp, lineHeight = 28.sp), color = c.text,
        textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 32.dp).semantics { heading() })
    Spacer(Modifier.height(8.dp))
    Text(text, style = MossType.body, color = c.secondary, textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 32.dp))
}

/** MOSS Code's new project: its name, the main agent with its model and effort, and the folder. A full-screen dialog, Android's way to make something. */
@Composable
fun NewProjectScreen(model: NewSessionModel, onStarted: (String) -> Unit, onCancel: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    LaunchedEffect(model) { model.load() }
    // (Kept when the page is left; Cancel lets them go.)
    KeptField("new-project/name", model.projectName, { model.projectName = it }, closes = false, of = model)
    Scaffold(
        containerColor = c.background,
        topBar = {
            CenterAlignedTopAppBar(
                modifier = Modifier.softTop(),
                title = { Text(phoneText("New project"), style = MossType.title) },
                navigationIcon = { RoundButton(MossIcon.Close.vector, if (model.note == null) phoneText("Cancel") else phoneText("Close"), onClick = onCancel) },
                actions = {
                    if (model.note == null) TextButton(onClick = { scope.launch { model.start()?.let(onStarted) } }, enabled = model.canStart) {
                        Text(phoneText("Create"), fontWeight = FontWeight.SemiBold, color = if (model.canStart) c.text else c.secondary)
                    }
                },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = androidx.compose.ui.graphics.Color.Transparent),
            )
        },
    ) { pad ->
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(pad).imePadding().padding(bottom = 24.dp)) {
            val note = model.note
            when {
                note != null -> Text(phoneText(note), style = MossType.body, color = c.text, modifier = Modifier.padding(horizontal = 32.dp, vertical = 24.dp).testTag("start-note"))
                model.loadFailed -> Group { UnreachableNotice(null, null, { scope.launch { model.load() } }, Modifier.padding(16.dp)) }
                model.loading -> Loading(Modifier.padding(top = 48.dp)) { model.load() }
                else -> {
                    ProjectFields(model)
                    val o = model.options
                    if (o != null && !o.known) Text(phoneText("This agent shows its models once the session starts."), style = MossType.footnote, color = c.secondary,
                        modifier = Modifier.padding(start = 32.dp, end = 32.dp, top = 8.dp))
                    if (model.modelChoices.isNotEmpty()) {
                        SectionTitle(phoneText("Model"))
                        Group {
                            val groups = model.modelGroups
                            groups.forEachIndexed { i, g ->
                                if (i > 0) Spacer(Modifier.height(2.dp))
                                ChoiceRow(g.row, g.contains(model.model), { if (!g.contains(model.model)) model.chooseModel(g.base.id) })
                            }
                        }
                        val group = ModelGroup.groupOf(model.model, model.modelGroups)
                        if (group != null && group.hasModes) {
                            SectionTitle(phoneText("Speed"))
                            Row(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                group.speeds.forEach { sp ->
                                    FilterChip(selected = sp.choice.id == model.model, onClick = { model.chooseModel(sp.choice.id) }, label = { Text(sp.label) })
                                }
                            }
                        }
                        if (model.efforts.isNotEmpty()) {
                            SectionTitle(phoneText("Effort"))
                            SingleChoiceSegmentedButtonRow(Modifier.padding(horizontal = 16.dp).fillMaxWidth()) {
                                model.efforts.forEachIndexed { i, e ->
                                    SegmentedButton(
                                        selected = model.effort == e, onClick = { model.effort = e },
                                        shape = SegmentedButtonDefaults.itemShape(i, model.efforts.size),
                                        colors = SegmentedButtonDefaults.colors(activeContainerColor = c.card, inactiveContainerColor = c.softButton,
                                            activeContentColor = c.text, inactiveContentColor = c.text, activeBorderColor = c.stroke, inactiveBorderColor = c.stroke),
                                    ) { Text(e.replaceFirstChar { it.uppercase() }) }
                                }
                            }
                        }
                    }
                    SectionTitle(phoneText("Folder"))
                    var browse by remember { mutableStateOf(false) }
                    if (browse) StartFolders(model) { browse = false }
                    SheetRow(phoneText("Browse folders and repositories"), model.worktree?.let { phoneText("New worktree from ") + (it.base ?: phoneText("current commit")) },
                        false, "project-browse") { browse = true }
                    Group {
                        model.folders.forEach { f ->
                            ChoiceRow(f, model.typedFolder.isEmpty() && model.pickedFolder == f, { model.chooseFolder(f) }) {
                                Icon(MossIcon.Folder.vector, null, tint = c.text, modifier = Modifier.size(24.dp))
                            }
                            Spacer(Modifier.height(2.dp))
                        }
                        OutlinedTextField(
                            model.typedFolder, { model.typeFolder(it) }, placeholder = { Text(phoneText("Another folder: type or paste a path"), fontFamily = FontFamily.Monospace) },
                            textStyle = MossType.body.copy(fontFamily = FontFamily.Monospace, color = c.text),
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                            colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = c.text, unfocusedBorderColor = c.stroke, cursorColor = c.text),
                        )
                    }
                    Text(phoneText("Choose a recent folder or enter a path relative to your home folder."), style = MossType.footnote,
                        color = c.secondary, modifier = Modifier.padding(start = 32.dp, end = 32.dp, top = 8.dp))
                    model.errorText?.let { e ->
                        Row(Modifier.padding(horizontal = 32.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(MossIcon.Alert.vector, null, tint = c.secondary, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(8.dp))
                            Text(phoneText(e), style = MossType.line, color = c.secondary)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ChoiceRow(title: String, selected: Boolean, onClick: () -> Unit, leading: (@Composable () -> Unit)? = null) {
    val c = MossTheme.colors
    Row(
        Modifier.fillMaxWidth().heightIn(min = 52.dp).selectable(selected, role = Role.RadioButton, onClick = onClick).padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (leading != null) { Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) { leading() }; Spacer(Modifier.width(12.dp)) }
        Text(title, style = MossType.body, color = c.text, modifier = Modifier.weight(1f))
        if (selected) Icon(MossIcon.Check.vector, null, tint = c.text, modifier = Modifier.size(20.dp))
    }
}

/** What the plus does in MOSS: make a bot. A name, and a model with the computer's default preselected. */
@Composable
fun NewBotSheet(model: NewBotModel, computer: String?, onCreated: (Bot) -> Unit, onCancel: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val focus = remember { FocusRequester() }
    var menu by remember { mutableStateOf(false) }
    LaunchedEffect(model) { model.load(); runCatching { focus.requestFocus() } }
    // (The first says the sheet is open: it comes back with the words.)
    KeptField("new-bot/open", "open", {})
    KeptField("new-bot/name", model.name, { model.name = it })
    KeptField("new-bot/task", model.task, { model.task = it })
    ModalBottomSheet(onDismissRequest = onCancel, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = c.card) {
        Column(Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(start = 24.dp, end = 24.dp, bottom = 24.dp)) {
            Text(phoneText("New bot"), style = MossType.title.copy(fontSize = 20.sp, lineHeight = 26.sp), color = c.text, modifier = Modifier.semantics { heading() })
            Spacer(Modifier.height(16.dp))
            OutlinedTextField(
                model.name, { model.name = it }, label = { Text(phoneText("Name")) }, singleLine = true,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done),
                modifier = Modifier.fillMaxWidth().focusRequester(focus),
                colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = c.text, unfocusedBorderColor = c.stroke, cursorColor = c.text, focusedLabelColor = c.text),
            )
            Text(phoneText("The bot is made on {0} and its conversation opens here.", computer ?: phoneText("your environment")), style = MossType.footnote, color = c.secondary,
                modifier = Modifier.padding(start = 4.dp, top = 6.dp))
            Spacer(Modifier.height(12.dp))
            OutlinedTextField(
                model.task, { model.task = it }, label = { Text(phoneText("What should it do?")) }, minLines = 3, maxLines = 8,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                modifier = Modifier.fillMaxWidth().testTag("new-bot-task"),
                colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = c.text, unfocusedBorderColor = c.stroke, cursorColor = c.text, focusedLabelColor = c.text),
            )
            Text(phoneText("Optional. You can change it later in its settings."), style = MossType.footnote, color = c.secondary,
                modifier = Modifier.padding(start = 4.dp, top = 6.dp))
            Spacer(Modifier.height(16.dp))
            val o = model.options
            if (model.loading) Loading { model.load() }
            else if (o != null && o.models.isNotEmpty()) {
                // Each model once; a model with faster modes offers them as a Speed choice under it.
                val groups = ModelGroup.groups(o.models)
                val group = ModelGroup.groupOf(model.model, groups)
                ExposedDropdownMenuBox(menu, { menu = it }) {
                    OutlinedTextField(
                        group?.title ?: "", {}, readOnly = true, label = { Text(phoneText("Model")) },
                        trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(menu) },
                        modifier = Modifier.fillMaxWidth().menuAnchor(MenuAnchorType.PrimaryNotEditable),
                        colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = c.text, unfocusedBorderColor = c.stroke, focusedLabelColor = c.text),
                    )
                    ExposedDropdownMenu(menu, { menu = false }) {
                        groups.forEach { g -> DropdownMenuItem({ Text(g.row) }, onClick = { model.model = g.base.id; menu = false }) }
                    }
                }
                if (group != null && group.hasModes) {
                    Text(phoneText("Speed"), style = MossType.footnote, color = c.secondary, modifier = Modifier.padding(start = 4.dp, top = 12.dp, bottom = 4.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        group.speeds.forEach { sp ->
                            FilterChip(selected = sp.choice.id == model.model, onClick = { model.model = sp.choice.id }, label = { Text(sp.label) })
                        }
                    }
                }
            }
            model.errorText?.let { e ->
                Row(Modifier.padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(MossIcon.Alert.vector, null, tint = c.secondary, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(phoneText(e), style = MossType.footnote, color = c.secondary)
                }
            }
            Spacer(Modifier.height(24.dp))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedButton(onClick = onCancel, modifier = Modifier.weight(1f).height(52.dp)) { Text(phoneText("Cancel"), color = c.text) }
                Button(
                    onClick = { scope.launch { model.create()?.let(onCreated) } }, enabled = model.canCreate, modifier = Modifier.weight(1f).height(52.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = c.inverse, contentColor = c.onInverse,
                        disabledContainerColor = c.text.copy(alpha = 0.12f), disabledContentColor = c.secondary),
                ) { Text(phoneText("Create"), fontWeight = FontWeight.SemiBold) }
            }
        }
    }
}
