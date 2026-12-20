package com.waifucave.moss.phone.ui

import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.ui.platform.testTag
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Cancel
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material.icons.outlined.Bolt
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material.icons.outlined.Extension
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Memory
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.PhotoCamera
import androidx.compose.material.icons.outlined.Speed
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.AskQuestion
import com.waifucave.moss.phone.model.ComposerOffers
import com.waifucave.moss.phone.model.ConversationKind
import com.waifucave.moss.phone.model.ModelGroup
import com.waifucave.moss.phone.model.PermissionLevel
import com.waifucave.moss.phone.model.QuestionDraft
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.SAME_TEXT
import kotlinx.coroutines.launch
import java.io.ByteArrayOutputStream

/** The rules the composer follows, kept out of the drawing so tests can hold them (the iPhone's `ComposerView`). */
object ComposerRules {
    enum class Primary { stop, send, microphone }
    /** Stop while a turn runs, Send while there is text, otherwise the microphone. */
    fun primary(running: Boolean, draft: String): Primary = when {
        running -> Primary.stop
        draft.isNotEmpty() -> Primary.send
        else -> Primary.microphone
    }
    /** The microphone occupies the empty input’s trailing slot. */
    fun showsMic(running: Boolean, draft: String) = draft.isEmpty() && !running
    /** The picker's rows, in the iPhone's order; a row only when this conversation offers it. */
    fun rows(offers: ComposerOffers, camera: Boolean): List<String> = buildList {
        if (offers.pictures && camera) add("Camera")
        if (offers.pictures) add("Photos")
        if (offers.files) add("Files")
        if (offers.commands.isNotEmpty()) add("Plugins")
        if (offers.efforts.isNotEmpty()) add("Effort")
        if (offers.models.isNotEmpty()) add("Model")
    }
}

private fun hasCamera(context: android.content.Context): Boolean =
    context.packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_CAMERA_ANY)

/** One input slot keeps focus while the coding controls move below it. */
@Composable
fun Composer(model: ConversationModel, preset: ComposerPreset, pickerOpen: Boolean, onPicker: (Boolean) -> Unit, closeRequest: Int = 0, onControls: (String) -> Unit = {}) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var focused by remember { mutableStateOf(false) }
    val focus = remember { FocusRequester() }
    val focusManager = LocalFocusManager.current
    val twoRow = model.kind == ConversationKind.codingSession
    var presetOpen by remember(preset.focus) { mutableStateOf(preset.focus) }
    val keyboard = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
    val expanded = focused || presetOpen || (twoRow && pickerOpen)
    val tall = twoRow && expanded
    LaunchedEffect(closeRequest) {
        if (closeRequest != 0) {
            presetOpen = false
            focusManager.clearFocus()
            keyboard?.hide()
        }
    }
    LaunchedEffect(model.quote) {
        if (model.quote != null) { focus.requestFocus(); keyboard?.show() }
    }
    val offers = model.offers ?: ComposerOffers()
    val hasRows = if (twoRow) offers.pictures || offers.files || offers.modes.isNotEmpty() || offers.commands.isNotEmpty() else ComposerRules.rows(offers, true).isNotEmpty()
    val primary = ComposerRules.primary(model.isRunning, model.draft)

    LaunchedEffect(presetOpen) { if (presetOpen) { withFrameNanos { }; focus.requestFocus() } }

    val plus: @Composable () -> Unit = {
        Box(
            Modifier.size(44.dp).clip(CircleShape).clickable(enabled = hasRows, role = Role.Button) { onPicker(!pickerOpen) }
                .semantics { contentDescription = "Add to message" }.testTag("composer-plus"),
            contentAlignment = Alignment.Center,
        ) { Icon(Icons.Filled.Add, null, tint = c.text, modifier = Modifier.size(24.dp).alpha(if (pickerOpen) 0f else 1f)) }
    }
    val field: @Composable (Modifier) -> Unit = { m ->
        Box(m, contentAlignment = Alignment.CenterStart) {
            if (model.draft.isEmpty()) FadingText(model.placeholder, style = MossType.body, color = c.secondary, maxLines = 2, modifier = Modifier.fillMaxWidth().testTag("composer-hint"),
                textAlign = if (expanded) androidx.compose.ui.text.style.TextAlign.Start else androidx.compose.ui.text.style.TextAlign.Center)
            BasicTextField(
                model.draft, { model.draft = it }, textStyle = MossType.body.copy(color = c.text), cursorBrush = SolidColor(if (twoRow) codeAccent() else c.text),
                maxLines = 5, keyboardOptions = KeyboardOptions(imeAction = ImeAction.Default),
                modifier = Modifier.fillMaxWidth().testTag("composer-input").focusRequester(focus).onFocusChanged {
                    focused = it.isFocused
                }
                    .semantics { contentDescription = model.placeholder },
            )
        }
    }
    val trailing: @Composable () -> Unit = {
        Row(Modifier.testTag("composer-trailing"), verticalAlignment = Alignment.CenterVertically) {
            when (primary) {
                ComposerRules.Primary.stop -> InverseCircle(36.dp, "Stop", onClick = { scope.launch { model.stop() } }) {
                    if (model.isInterrupting) CircularProgressIndicator(Modifier.size(18.dp), color = c.onInverse, strokeWidth = 2.dp)
                    else Icon(Icons.Filled.Stop, null, tint = c.onInverse, modifier = Modifier.size(20.dp))
                }
                ComposerRules.Primary.send -> InverseCircle(36.dp, "Send", enabled = model.canSend, onClick = {
                    scope.launch { if (model.send()) focusManager.clearFocus() }
                }) { Icon(Icons.Filled.ArrowUpward, null, tint = c.onInverse, modifier = Modifier.size(20.dp)) }
                ComposerRules.Primary.microphone -> Icon(Icons.Outlined.Mic, null, tint = c.text,
                    modifier = Modifier.size(44.dp).padding(10.dp).clearAndSetSemantics {})
            }
        }
    }

    Column(Modifier.fillMaxWidth().dismissOnDown {
        presetOpen = false
        onPicker(false)
        focusManager.clearFocus()
        keyboard?.hide()
    }) {
        model.quote?.let { QuoteStrip(it) { model.replyTo(null) } }
        if (model.staged.isNotEmpty() || model.stagedFiles.isNotEmpty()) StagedStrip(model)
        ComposerFrame(tall, field, { if (hasRows || twoRow) plus() else Spacer(Modifier.width(44.dp)) }, trailing) {
            val group = ModelGroup.groupOf(offers.model, ModelGroup.groups(offers.models))
            ModelEffortChip(group?.base?.shortName ?: group?.title ?: "Model and effort", offers.effort,
                onClick = { onControls(if (offers.efforts.size > 1) Controls.SLIDER else Controls.MODEL) }, modifier = Modifier.weight(1f))
            LevelButton(PermissionLevel.of(model.level), model.computerName, onClick = { onControls(Controls.LEVEL) })
        }
    }
}

@Composable
internal fun ComposerFrame(tall: Boolean, field: @Composable (Modifier) -> Unit, plus: @Composable () -> Unit,
                           trailing: @Composable () -> Unit, controls: @Composable RowScope.() -> Unit) {
    val c = MossTheme.colors
    val shape = RoundedCornerShape(24.dp)
    Column(
        Modifier.padding(horizontal = if (tall) 12.dp else 22.dp).padding(bottom = if (LocalTabSpace.current > 0.dp) 10.dp else 12.dp)
            .fillMaxWidth()
            .shadow(6.dp, shape, ambientColor = c.text.copy(alpha = 0.25f), spotColor = c.text.copy(alpha = 0.25f))
            .background(c.softButton, shape)
            .border(0.5.dp, c.stroke, shape)
            .animateContentSize()
            .testTag("composer-row"),
    ) {
        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = if (tall) 12.dp else 2.dp),
            verticalAlignment = Alignment.CenterVertically) {
            if (!tall) { plus() }
            field(Modifier.weight(1f).padding(horizontal = 4.dp, vertical = 7.dp))
            if (!tall) trailing()
        }
        if (tall) Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp).padding(bottom = 4.dp).testTag("session-controls"),
            verticalAlignment = Alignment.CenterVertically) {
            plus()
            controls()
            trailing()
        }
    }
}

@Composable
internal fun InverseCircle(size: Dp, label: String?, enabled: Boolean = true, onClick: (() -> Unit)? = null, content: @Composable () -> Unit) {
    val c = MossTheme.colors
    val base = Modifier.size(44.dp)
    val m = if (onClick != null && label != null) base.clip(CircleShape).clickable(enabled = enabled, role = Role.Button, onClick = onClick).semantics { contentDescription = label }
            else base.clearAndSetSemantics {}
    Box(m, contentAlignment = Alignment.Center) {
        Box(Modifier.size(size).background(c.inverse, CircleShape).alpha(if (enabled) 1f else 0.5f), contentAlignment = Alignment.Center) { content() }
    }
}

@Composable
private fun StagedStrip(model: ConversationModel) {
    val c = MossTheme.colors
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 40.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        for (image in model.staged) {
            Box {
                val bmp = remember(image.path) { BitmapFactory.decodeByteArray(image.thumbnail, 0, image.thumbnail.size) }
                if (bmp != null) Image(bmp.asImageBitmap(), null, contentScale = ContentScale.Crop, modifier = Modifier.size(56.dp).clip(RoundedCornerShape(12.dp)))
                else Box(Modifier.size(56.dp).background(c.softButton, RoundedCornerShape(12.dp)))
                Box(
                    Modifier.align(Alignment.TopEnd).offset(6.dp, (-6).dp).size(24.dp).clip(CircleShape).clickable { model.unstage(image) }
                        .semantics { contentDescription = "Remove picture" },
                ) { Icon(Icons.Filled.Cancel, null, tint = c.inverse) }
            }
        }
        for (file in model.stagedFiles) FileChip(file) { model.unstageFile(file) }
    }
}

/** A file staged for the next message: its name and size, and an x that takes it off. */
@Composable
private fun FileChip(file: com.waifucave.moss.phone.model.StagedFile, onRemove: () -> Unit) {
    val c = MossTheme.colors
    Row(
        Modifier.background(c.softButton, RoundedCornerShape(18.dp)).border(0.5.dp, c.stroke, RoundedCornerShape(18.dp)).padding(start = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Outlined.Description, null, tint = c.secondary, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(8.dp))
        Column(Modifier.widthIn(max = 200.dp).semantics(mergeDescendants = true) {}) {
            Text(file.name, style = MossType.line, fontWeight = FontWeight.SemiBold, color = c.text, maxLines = 1,
                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
            Text(com.waifucave.moss.phone.model.byteCount(file.size), style = MossType.caption, color = c.secondary)
        }
        Box(
            Modifier.size(44.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onRemove)
                .semantics { contentDescription = "Remove ${file.name}" },
            contentAlignment = Alignment.Center,
        ) { Icon(Icons.Filled.Cancel, null, tint = c.inverse, modifier = Modifier.size(22.dp)) }
    }
}

private enum class Page { rows, effort, model, plugins }

/**
 * The plus's own panel of large rows: Camera and Photos where the conversation takes pictures, Plugins when it lists
 * commands, Effort, and Model in a coding session. A row is shown only when offered.
 */
@Composable
fun ComposerPicker(model: ConversationModel, open: Boolean = true, onClose: () -> Unit, modifier: Modifier = Modifier) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val offers = model.offers ?: ComposerOffers()
    var page by remember(open) { mutableStateOf(Page.rows) }
    val camera = remember { hasCamera(context) } || LocalStill.current

    fun stage(bmp: Bitmap) {
        val full = ByteArrayOutputStream().also { bmp.compress(Bitmap.CompressFormat.JPEG, 85, it) }.toByteArray()
        val side = 168
        val thumb = Bitmap.createScaledBitmap(bmp, side, (side * bmp.height / bmp.width.coerceAtLeast(1)).coerceAtLeast(1), true)
        val small = ByteArrayOutputStream().also { thumb.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        scope.launch { model.stage(full, small) }
    }
    val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it) }?.let(::stage)
    }
    val takePicture = rememberLauncherForActivityResult(ActivityResultContracts.TakePicturePreview()) { bmp -> if (bmp != null) stage(bmp) }
    // The app declares the camera permission (for the pairing scanner), and with it declared the system camera app is only
    // asked for a picture once the app holds it: asked for here, when the person first picks Camera, then the picture is taken.
    val askCamera = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok -> if (ok) takePicture.launch(null) }
    fun takePhoto() {
        if (androidx.core.content.ContextCompat.checkSelfPermission(context, android.Manifest.permission.CAMERA) == android.content.pm.PackageManager.PERMISSION_GRANTED) takePicture.launch(null)
        else askCamera.launch(android.Manifest.permission.CAMERA)
    }
    val pickFile = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        val resolver = context.contentResolver
        var name = uri.lastPathSegment ?: "File"; var size = -1L
        resolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME, android.provider.OpenableColumns.SIZE), null, null, null)?.use { cur ->
            if (cur.moveToFirst()) {
                cur.getString(0)?.let { name = it }
                if (!cur.isNull(1)) size = cur.getLong(1)
            }
        }
        // The size is checked before anything is read: a file over the limit is never loaded.
        scope.launch { model.stageFile(name, size) { resolver.openInputStream(uri)?.use { it.readBytes() } } }
    }

    if (!open) return
    if (model.kind == ConversationKind.codingSession) {
        Box(modifier) {
            DropdownMenu(true, onClose, modifier = Modifier.widthIn(min = 224.dp), shape = RoundedCornerShape(24.dp), containerColor = c.card) {
                if (offers.pictures && camera) DropdownMenuItem({ Text("Camera") }, { onClose(); takePhoto() }, leadingIcon = { Icon(Icons.Outlined.PhotoCamera, null) })
                if (offers.pictures) DropdownMenuItem({ Text("Photos") }, {
                    onClose(); photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                }, leadingIcon = { Icon(Icons.Outlined.Image, null) })
                if (offers.files) DropdownMenuItem({ Text("Files") }, { onClose(); pickFile.launch(arrayOf("*/*")) }, leadingIcon = { Icon(Icons.Outlined.AttachFile, null) })
                offers.commands.forEach { command ->
                    DropdownMenuItem({ Text(command.title) }, { scope.launch { model.run(command) }; onClose() }, leadingIcon = { Icon(Icons.Outlined.Extension, null) })
                }
                offers.modes.forEach { mode ->
                    DropdownMenuItem({ Text(mode.name) }, { scope.launch { model.setMode(mode) }; onClose() },
                        leadingIcon = { Icon(if (mode.selected) Icons.Filled.Check else Icons.Outlined.Bolt, null) })
                }
            }
        }
        return
    }
    Column(
        modifier.widthIn(max = 300.dp).fillMaxWidth()
            .shadow(16.dp, RoundedCornerShape(32.dp), ambientColor = c.text.copy(alpha = 0.3f), spotColor = c.text.copy(alpha = 0.3f))
            .background(if (c.dark) c.card else c.background, RoundedCornerShape(32.dp))
            .border(0.5.dp, c.stroke, RoundedCornerShape(32.dp))
            .heightIn(max = 420.dp).verticalScroll(rememberScrollState())
            .padding(10.dp),
    ) {
        when (page) {
            Page.rows -> {
                offers.modes.forEach { mode ->
                    PickerRow(mode.name, Icons.Outlined.Bolt, selected = mode.selected) {
                        scope.launch { model.setMode(mode) }
                    }
                }
                if (offers.pictures && camera) PickerRow("Camera", Icons.Outlined.PhotoCamera) { onClose(); takePhoto() }
                if (offers.pictures) PickerRow("Photos", Icons.Outlined.Image) {
                    onClose(); photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                }
                if (offers.files) PickerRow("Files", Icons.Outlined.AttachFile) { onClose(); pickFile.launch(arrayOf("*/*")) }
                if (offers.commands.isNotEmpty()) PickerRow("Plugins", Icons.Outlined.Extension, chevron = true) { page = Page.plugins }
                if (model.kind == ConversationKind.bot && offers.efforts.isNotEmpty()) PickerRow("Effort", Icons.Outlined.Speed, value = offers.effort?.replaceFirstChar { it.uppercase() }, chevron = true) { page = Page.effort }
                if (model.kind == ConversationKind.bot && offers.models.isNotEmpty()) PickerRow("Model", Icons.Outlined.Memory, value = ModelGroup.summary(offers.model, offers.models), chevron = true) { page = Page.model }
            }
            Page.effort -> {
                PickerBack("Effort") { page = Page.rows }
                offers.efforts.forEach { level ->
                    PickerRow(level.replaceFirstChar { it.uppercase() }, Icons.Outlined.Speed, selected = level == offers.effort) { scope.launch { model.setEffort(level) }; onClose() }
                }
            }
            Page.model -> {
                PickerBack("Model") { page = Page.rows }
                // Each model once; a model with faster modes offers them as a choice under its row, once it is the one in use.
                ModelGroup.groups(offers.models).forEach { group ->
                    val here = group.contains(offers.model)
                    PickerRow(group.title, Icons.Outlined.Memory, selected = here) {
                        if (group.hasModes) { if (!here) scope.launch { model.setModel(group.base) } }
                        else { scope.launch { model.setModel(group.base) }; onClose() }
                    }
                    if (here && group.hasModes) {
                        group.speeds.forEach { speed ->
                            Box(Modifier.padding(start = 28.dp)) {
                                PickerRow(speed.label, Icons.Outlined.Bolt, selected = speed.choice.id == offers.model) { scope.launch { model.setModel(speed.choice) }; onClose() }
                            }
                        }
                    }
                }
            }
            Page.plugins -> {
                PickerBack("Plugins") { page = Page.rows }
                offers.commands.forEach { command -> PickerRow(command.title, Icons.Outlined.Extension) { scope.launch { model.run(command) }; onClose() } }
            }
        }
    }
}

@Composable
private fun PickerRow(title: String, icon: ImageVector, value: String? = null, selected: Boolean = false, chevron: Boolean = false, onClick: () -> Unit) {
    val c = MossTheme.colors
    Row(
        Modifier.fillMaxWidth().heightIn(min = 64.dp).clip(RoundedCornerShape(22.dp))
            .selectable(selected = selected, role = Role.Button, onClick = onClick)
            .semantics { if (value != null) stateDescription = value }
            .padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(44.dp).background(c.text.copy(alpha = 0.08f), CircleShape), contentAlignment = Alignment.Center) {
            Icon(icon, null, tint = c.text, modifier = Modifier.size(22.dp))
        }
        Spacer(Modifier.width(16.dp))
        Text(title, style = MossType.body, color = c.text, modifier = Modifier.weight(1f))
        if (value != null && !selected) Text(value, style = MossType.line, color = c.secondary, modifier = Modifier.padding(end = 6.dp))
        if (selected) Icon(Icons.Filled.Check, null, tint = c.text, modifier = Modifier.size(20.dp))
        else if (chevron) Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = c.secondary, modifier = Modifier.size(20.dp))
    }
}

@Composable
private fun PickerBack(title: String, onClick: () -> Unit) {
    val c = MossTheme.colors
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(RoundedCornerShape(22.dp)).clickable(role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) { contentDescription = "Back from $title" }.padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowLeft, null, tint = c.text)
        Spacer(Modifier.width(6.dp))
        Text(title, style = MossType.body, color = c.text)
    }
}

/** While a question waits, the composer's place becomes this box, in the composer's own material. */
@Composable
fun QuestionComposer(
    question: AskQuestion,
    /** Answers the call drawn (its `callId`), every question at once, each keyed by its text. */
    onSubmit: suspend (callId: String, answers: Map<String, String>) -> Boolean,
    /** Skips it: offered for a bot's question (open across turns until answered or skipped); `null` where it isn't. */
    onSkip: (suspend (callId: String) -> Boolean)? = null,
) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    // A new question call is a new draft: nothing picked for one is ever shown, or sent, for another.
    var draft by remember(question.callId) { mutableStateOf(QuestionDraft(question)) }
    var submitting by remember { mutableStateOf(false) }
    val several = question.questions.size > 1
    val shape = RoundedCornerShape(28.dp)
    Column(
        Modifier.padding(start = 12.dp, end = 12.dp, bottom = 12.dp).fillMaxWidth()
            .shadow(6.dp, shape, ambientColor = c.text.copy(alpha = 0.25f), spotColor = c.text.copy(alpha = 0.25f))
            .background(c.softButton, shape).border(0.5.dp, c.stroke, shape).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        // Every question of the call, each with its own options and its own "Something else"; together they scroll inside
        // the box, so Submit and Skip stay on screen however many there are.
        Column(Modifier.heightIn(max = if (several) 440.dp else 600.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            question.questions.forEachIndexed { part, p ->
                QuestionPart(p, part, draft, onToggle = { o -> draft = draft.toggle(o, part) }, onType = { w -> draft = draft.typed(part, w) })
            }
        }
        if (!question.answerableHere) {
            // Two of its questions read the same: one answer would stand for both, so it is answered on the computer.
            Text(SAME_TEXT, style = MossType.footnote, color = c.secondary)
        } else if (several && draft.unanswered > 0) {
            Text(if (draft.unanswered == 1) "1 question still needs an answer." else "${draft.unanswered} questions still need an answer.",
                style = MossType.footnote, color = c.secondary)
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            onSkip?.let { skip ->
                TextButton(
                    onClick = { submitting = true; scope.launch { skip(question.callId); submitting = false } },
                    enabled = !submitting, modifier = Modifier.heightIn(min = 48.dp)
                        .semantics { stateDescription = "Tells the bot you skipped it, then lets you write a message" },
                ) { Text("Skip", color = c.secondary) }
            }
            Spacer(Modifier.weight(1f))
            val answers = draft.answers
            if (question.answerableHere) Button(
                onClick = {
                    val a = answers ?: return@Button
                    submitting = true
                    scope.launch { onSubmit(question.callId, a); submitting = false }
                },
                enabled = answers != null && !submitting,
                colors = ButtonDefaults.buttonColors(containerColor = c.inverse, contentColor = c.onInverse,
                    disabledContainerColor = c.inverse.copy(alpha = 0.12f), disabledContentColor = c.secondary),
            ) { Text("Submit", fontWeight = FontWeight.SemiBold) }
        }
    }
}

/** One question of a call: its header, its text, its options, and its own "Something else". */
@Composable
private fun QuestionPart(p: AskQuestion.Part, part: Int, draft: QuestionDraft, onToggle: (Int) -> Unit, onType: (String) -> Unit) {
    val c = MossTheme.colors
    val other = draft.other[part] ?: ""
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        p.header?.let { Text(it, style = MossType.footnote, fontWeight = FontWeight.SemiBold, color = c.secondary) }
        // The computer's text, plain (no markup), each part in its own container and capped with its own scroll, so a tall
        // question or preview can never push the options or Submit off the screen, nor read as one of the options.
        ScrollCapped(160.dp) { Text(p.text, style = MossType.body, color = c.text) }
        Column {
            p.options.forEachIndexed { i, o ->
                if (i > 0) HorizontalDivider(color = c.stroke)
                val on = draft.isPicked(i, part)
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 48.dp)
                        .selectable(selected = on, role = if (p.multiSelect) Role.Checkbox else Role.RadioButton) { onToggle(i) }
                        .padding(vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(o.label, style = MossType.body, color = c.text, maxLines = 3, overflow = TextOverflow.Ellipsis)
                        o.detail?.let { ScrollCapped(64.dp) { Text(it, style = MossType.footnote, color = c.secondary) } }
                        o.preview?.let {
                            ScrollCapped(96.dp, Modifier.padding(top = 4.dp).fillMaxWidth().background(c.background, RoundedCornerShape(8.dp)).padding(8.dp)) {
                                Text(it, style = MossType.footnote.copy(fontFamily = FontFamily.Monospace), color = c.text)
                            }
                        }
                    }
                    Icon(Icons.Filled.Check, null, tint = c.text, modifier = Modifier.size(20.dp).alpha(if (on) 1f else 0f))
                }
            }
            HorizontalDivider(color = c.stroke)
            Box(Modifier.fillMaxWidth().padding(vertical = 12.dp)) {
                if (other.isEmpty()) Text("Something else", style = MossType.body, color = c.secondary)
                BasicTextField(other, onType, textStyle = MossType.body.copy(color = c.text), cursorBrush = SolidColor(c.text),
                    modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Something else" + (p.header?.let { ", $it" } ?: "") })
            }
        }
    }
}


/** A part of the computer's text in its own box, no taller than `max`: past that it scrolls inside the box. */
@Composable
private fun ScrollCapped(max: androidx.compose.ui.unit.Dp, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Box(modifier.heightIn(max = max).verticalScroll(rememberScrollState())) { content() }
}
