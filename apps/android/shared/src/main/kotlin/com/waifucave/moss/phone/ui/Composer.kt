package com.waifucave.moss.phone.ui

import androidx.compose.ui.semantics.heading
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.text.font.FontFamily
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalView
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
import com.waifucave.moss.phone.model.BoxPanel
import com.waifucave.moss.phone.model.ComposerOffers
import com.waifucave.moss.phone.model.ConversationKind
import com.waifucave.moss.phone.model.ModelGroup
import com.waifucave.moss.phone.model.PermissionLevel
import com.waifucave.moss.phone.model.QuestionDraft
import com.waifucave.moss.phone.vm.BoxPicture
import com.waifucave.moss.phone.vm.ConversationModel
import kotlinx.coroutines.launch

/** The rules the composer follows, kept out of the drawing so tests can hold them (the iPhone's `ComposerView`). */
object ComposerRules {
    enum class Primary { stop, both, send, microphone }
    /** Stop while a turn runs, Send while there is text, otherwise the microphone. Both where what is typed can go to the working agent ([takes]). */
    fun primary(running: Boolean, draft: String, takes: Boolean = false): Primary = when {
        running -> if (takes && draft.isNotEmpty()) Primary.both else Primary.stop
        draft.isNotEmpty() -> Primary.send
        else -> Primary.microphone
    }
    /** The microphone stands in the empty input's trailing slot, and beside Send while the person is at the box (`open`), so they can
     *  speak on where the cursor is. Never on a phone that can't write speech down by itself; while it listens, always. */
    fun showsMic(running: Boolean, draft: String, here: Boolean = true, open: Boolean = false, listening: Boolean = false) =
        here && (listening || (!running && (draft.isEmpty() || open)))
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
fun Composer(model: ConversationModel, preset: ComposerPreset, pickerOpen: Boolean, onPicker: (Boolean) -> Unit, closeRequest: Int = 0, /** The bot's colour, which Send wears; a coding session has none. */ accent: String? = null, onControls: (String) -> Unit = {},
    /** The text with its cursor, held by the screen where something may stand in the box's place. */
    box: BoxText = rememberBoxText(model, { model.draft }, { model.draft = it }), /** Counts the times the keyboard is to come back. */ again: Int = 0) {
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
    LaunchedEffect(again) { if (again > 0) { withFrameNanos { }; focus.requestFocus(); keyboard?.show() } }
    LaunchedEffect(model.quote, model.anew, model.answering) {
        if (model.quote != null || model.anew != null || model.answering != null) { focus.requestFocus(); keyboard?.show() }
    }
    val offers = model.offers ?: ComposerOffers()
    // None for a message written anew: files are put into the chat it is sent to, which isn't there yet.
    val hasRows = if (model.anew != null) false else if (twoRow) offers.pictures || offers.files || offers.modes.isNotEmpty() || offers.commands.isNotEmpty() else ComposerRules.rows(offers, true).isNotEmpty()
    val primary = ComposerRules.primary(model.isRunning, model.draft, takes = model.box != null)
    val dictation = rememberDictation(model, covered = pickerOpen)
    // Spoken words in the box: the microphone stays beside Send until it is empty again.
    var spoken by remember(model) { mutableStateOf(false) }
    if (dictation.isOn) spoken = true else if (model.draft.isEmpty()) spoken = false
    // What can be done just now, once the environment says it.
    val hint = dictationHint(dictation, model.hint?.words ?: model.placeholder)
    LaunchedEffect(model.opens) {
        val sheet = when (model.opens) { BoxPanel.Model -> Controls.MODEL; BoxPanel.Permissions -> Controls.LEVEL; else -> return@LaunchedEffect }
        model.opens = null
        dictation.end()
        onControls(sheet)
    }
    // The keyboard and the field's focus stay as they are (the owner, 2026-12-22: "sending a message shouldnt close the keyboard").
    val send = { queue: Boolean -> dictation.off(); scope.launch { model.send(queue) }; Unit }

    LaunchedEffect(presetOpen) { if (presetOpen) { withFrameNanos { }; focus.requestFocus() } }

    val plus: @Composable () -> Unit = {
        Box(
            Modifier.size(44.dp).clip(CircleShape).clickable(enabled = hasRows, role = Role.Button) { onPicker(!pickerOpen) }
                .semantics { contentDescription = "Add to message" }.testTag("composer-plus"),
            contentAlignment = Alignment.Center,
        ) { Icon(MossIcon.Plus.vector, null, tint = c.text, modifier = Modifier.size(24.dp).alpha(if (pickerOpen) 0f else 1f)) }
    }
    val field: @Composable (Modifier) -> Unit = { m ->
        Box(m, contentAlignment = Alignment.CenterStart) {
            if (model.draft.isEmpty()) FadingText(hint, style = if (twoRow) MossType.body else MossType.chat, color = if (twoRow) c.secondary else c.quiet, maxLines = 2, modifier = Modifier.fillMaxWidth().testTag("composer-hint"),
                textAlign = if (expanded) androidx.compose.ui.text.style.TextAlign.Start else androidx.compose.ui.text.style.TextAlign.Center)
            BasicTextField(
                box.value, { if (it.text != box.value.text) dictation.off(); box.value = it }, textStyle = (if (twoRow) MossType.body else MossType.chat).copy(color = c.text), cursorBrush = SolidColor(if (twoRow) codeAccent() else c.text),
                maxLines = 5, keyboardOptions = KeyboardOptions(imeAction = ImeAction.Default),
                modifier = Modifier.fillMaxWidth().testTag("composer-input").focusRequester(focus).onFocusChanged {
                    focused = it.isFocused
                }
                    .semantics { contentDescription = model.placeholder },
            )
        }
    }

    // In MOSS Code Send wears the person's own colour, in MOSS the bot's as the bubbles beside it; as on the iPhone.
    val seam = codeAccent()
    val sendFill = if (twoRow) seam else accent?.let { CardPalette.bubble(it, c.dark) } ?: c.inverse
    val sendInk = if (twoRow) arrowOn(seam) else accent?.let { CardPalette.bubbleInk(it, c.dark) } ?: c.onInverse
    val sendSize = if (twoRow) 32.dp else 36.dp
    val trailing: @Composable () -> Unit = {
        Row(Modifier.testTag("composer-trailing"), verticalAlignment = Alignment.CenterVertically) {
            val mic = ComposerRules.showsMic(model.isRunning, model.draft, dictation.here, focused || spoken, dictation.isOn)
            if (mic) DictationButton(dictation, box, focused)
            when (primary) {
                ComposerRules.Primary.stop -> InverseCircle(36.dp, "Stop", onClick = { scope.launch { model.stop() } }) {
                    if (model.isInterrupting) CircularProgressIndicator(Modifier.size(18.dp), color = c.onInverse, strokeWidth = 2.dp)
                    else Icon(MossIcon.Stop.vector, null, tint = c.onInverse, modifier = Modifier.size(20.dp))
                }
                ComposerRules.Primary.both -> {
                    QuietStop(model.isInterrupting) { scope.launch { model.stop() } }
                    SendWhileWorking(joins = model.box?.joins == true, enabled = model.canSend, sendFill, sendInk, sendSize, send)
                }
                ComposerRules.Primary.send -> InverseCircle(sendSize, "Send", enabled = model.canSend, fill = sendFill, onClick = { send(false) }) { Icon(MossIcon.ArrowUp.vector, null, tint = sendInk, modifier = Modifier.size(20.dp)) }
                // Nothing to press on a phone without it: the slot stays, so the hint keeps its place.
                ComposerRules.Primary.microphone -> if (!mic) Spacer(Modifier.size(44.dp))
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
        if (model.anew != null) QuoteStrip("Edit message", edits = true) { model.leaveAnew() }
        model.box?.let { b ->
            if (b.waiting.isNotEmpty()) WaitingMessages(b.waiting, b.joins, sendNow = { m -> scope.launch { model.sendNow(m) } }, takeBack = { m -> scope.launch { model.takeBack(m) } })
        }
        LocalLanding.current?.let { landing -> if (landing.standsIn(model)) HandedStrip { dictation.end(); landing.choosing = true } }
        val attached = model.staged.isNotEmpty() || model.stagedFiles.isNotEmpty()
        if (attached && twoRow) StagedStrip(model)
        if (model.commandRows.isNotEmpty()) CommandList(model.commandRows) { model.draft = "/${it.name} " }
        ComposerFrame(tall, field, { if (hasRows || twoRow) plus() else Spacer(Modifier.width(44.dp)) }, trailing, above = if (attached && !twoRow) ({ AttachedSquares(model) }) else null, ground = if (twoRow) c.softButton else c.messageBox) {
            val group = ModelGroup.groupOf(offers.model, ModelGroup.groups(offers.models))
            ModelEffortChip(group?.base?.shortName ?: group?.title ?: "Model and effort", offers.effort,
                onClick = { dictation.end(); onControls(if (offers.efforts.size > 1) Controls.SLIDER else Controls.MODEL) }, modifier = Modifier.weight(1f))
            // A side chat only reads: it has no level to choose.
            if (model.currentSession?.sideOf == null) LevelButton(PermissionLevel.of(model.level), model.computerName, model.isChat, onClick = { dictation.end(); onControls(Controls.LEVEL) })
        }
    }
}

@Composable
internal fun ComposerFrame(tall: Boolean, field: @Composable (Modifier) -> Unit, plus: @Composable () -> Unit,
                           trailing: @Composable () -> Unit, /** What is attached, over the field. */ above: (@Composable () -> Unit)? = null, ground: androidx.compose.ui.graphics.Color = MossTheme.colors.softButton, controls: @Composable RowScope.() -> Unit) {
    val c = MossTheme.colors
    val shape = RoundedCornerShape(24.dp)
    Column(
        Modifier.padding(horizontal = if (tall) 12.dp else 22.dp).padding(bottom = if (LocalTabSpace.current > 0.dp) 10.dp else 12.dp)
            .fillMaxWidth()
            .shadow(6.dp, shape, ambientColor = c.text.copy(alpha = 0.25f), spotColor = c.text.copy(alpha = 0.25f))
            .background(ground, shape)
            .border(0.5.dp, c.stroke, shape)
            .animateContentSize()
            .testTag("composer-row"),
    ) {
        above?.invoke()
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

/** White while it stands 3 to 1 against the disc, as a drawing must; else black. */
internal fun arrowOn(fill: Color): Color = if (1.05f / (fill.luminance() + 0.05f) >= 3f) Color.White else Color.Black

@Composable
internal fun InverseCircle(size: Dp, label: String?, enabled: Boolean = true, onClick: (() -> Unit)? = null, fill: androidx.compose.ui.graphics.Color = MossTheme.colors.inverse, content: @Composable () -> Unit) {
    val base = Modifier.size(44.dp)
    val m = if (onClick != null && label != null) base.clip(CircleShape).clickable(enabled = enabled, role = Role.Button, onClick = onClick).semantics { contentDescription = label }
            else base.clearAndSetSemantics {}
    Box(m, contentAlignment = Alignment.Center) {
        Box(Modifier.size(size).background(fill, CircleShape).alpha(if (enabled) 1f else 0.5f), contentAlignment = Alignment.Center) { content() }
    }
}

/** What goes with a bot's next message, in the box: a square each, a picture or a file's sign, with the cross that takes it out. */
@Composable
private fun AttachedSquares(model: ConversationModel) {
    val c = MossTheme.colors
    val shape = RoundedCornerShape(15.dp)
    val square: @Composable (String, () -> Unit, @Composable () -> Unit) -> Unit = { name, remove, content ->
        Box(Modifier.size(56.dp)) {
            Box(Modifier.fillMaxSize().clip(shape).background(c.cardGround).bubbleRim(shape), contentAlignment = Alignment.Center) { content() }
            Box(Modifier.align(Alignment.TopEnd).size(28.dp).clip(CircleShape).clickable(role = Role.Button, onClick = remove).semantics { contentDescription = "Remove $name" }, contentAlignment = Alignment.Center) {
                Box(Modifier.size(20.dp).background(androidx.compose.ui.graphics.Color.Black.copy(alpha = 0.85f), CircleShape), contentAlignment = Alignment.Center) {
                    Icon(MossIcon.Close.vector, null, tint = androidx.compose.ui.graphics.Color.White, modifier = Modifier.size(14.dp))
                }
            }
        }
    }
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(start = 8.dp, end = 8.dp, top = 8.dp).testTag("attachments"), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        for (image in model.staged) square("picture", { model.unstage(image) }) {
            val picture = remember(image.path) { BitmapFactory.decodeByteArray(image.thumbnail, 0, image.thumbnail.size)?.asImageBitmap() }
            if (picture != null) Image(picture, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        }
        for (file in model.stagedFiles) square(file.name, { model.unstageFile(file) }) {
            // Beside the cross, not under it.
            Box(Modifier.fillMaxSize().background(c.fileGround).padding(end = 11.dp, top = 9.dp), contentAlignment = Alignment.Center) {
                Icon(FileKind.sign(file.name).vector, null, tint = c.fileInk, modifier = Modifier.size(26.dp))
            }
        }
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
                ) { Icon(MossIcon.Dismiss.vector, null, tint = c.inverse) }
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
        Icon(MossIcon.File.vector, null, tint = c.secondary, modifier = Modifier.size(20.dp))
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
        ) { Icon(MossIcon.Dismiss.vector, null, tint = c.inverse, modifier = Modifier.size(22.dp)) }
    }
}

private enum class Page { rows, effort, model, plugins }

/**
 * The plus's own panel of large rows: Camera and Photos where the conversation takes pictures, Plugins when it lists
 * commands, Effort, and Model in a coding session. A row is shown only when offered. With the keyboard up it stands over the keys
 * ([OverKeys]) and goes with it; without one, over the composer.
 */
@Composable
fun ComposerPicker(model: ConversationModel, open: Boolean = true, onClose: () -> Unit, modifier: Modifier = Modifier, keyboard: WindowInsets = WindowInsets.ime) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val offers = model.offers ?: ComposerOffers()
    var page by remember(open) { mutableStateOf(Page.rows) }
    val camera = remember { hasCamera(context) } || LocalStill.current

    fun stage(bmp: Bitmap) {
        val picture = BoxPicture.of(bmp)
        scope.launch { model.stage(picture.full, picture.small) }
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
    val sessionRows: @Composable ColumnScope.() -> Unit = {
        if (offers.pictures && camera) DropdownMenuItem({ Text("Camera") }, { onClose(); takePhoto() }, leadingIcon = { Icon(MossIcon.Camera.vector, null) })
        if (offers.pictures) DropdownMenuItem({ Text("Photos") }, {
            onClose(); photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
        }, leadingIcon = { Icon(MossIcon.Image.vector, null) })
        if (offers.files) DropdownMenuItem({ Text("Files") }, { onClose(); pickFile.launch(arrayOf("*/*")) }, leadingIcon = { Icon(MossIcon.Paperclip.vector, null) })
        offers.commands.forEach { command ->
            DropdownMenuItem({ Text(command.title) }, { scope.launch { model.run(command) }; onClose() }, leadingIcon = { Icon(MossIcon.Plugin.vector, null) })
        }
        offers.modes.forEach { mode ->
            DropdownMenuItem({ Text(mode.name) }, { scope.launch { model.setMode(mode) }; onClose() },
                leadingIcon = { Icon(if (mode.selected) MossIcon.Check.vector else MossIcon.Bolt.vector, null) })
        }
    }
    val panel: @Composable (Modifier) -> Unit = { place ->
        Column(
            place.widthIn(max = 300.dp).fillMaxWidth()
                .shadow(16.dp, RoundedCornerShape(32.dp), ambientColor = c.text.copy(alpha = 0.3f), spotColor = c.text.copy(alpha = 0.3f))
                .background(if (c.dark) c.card else c.background, RoundedCornerShape(32.dp))
                .border(0.5.dp, c.stroke, RoundedCornerShape(32.dp))
                .heightIn(max = 420.dp).verticalScroll(rememberScrollState())
                .padding(10.dp),
        ) {
            when (page) {
                Page.rows -> {
                    offers.modes.forEach { mode ->
                        PickerRow(mode.name, MossIcon.Bolt.vector, selected = mode.selected) {
                            scope.launch { model.setMode(mode) }
                        }
                    }
                    if (offers.pictures && camera) PickerRow("Camera", MossIcon.Camera.vector) { onClose(); takePhoto() }
                    if (offers.pictures) PickerRow("Photos", MossIcon.Image.vector) {
                        onClose(); photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                    }
                    if (offers.files) PickerRow("Files", MossIcon.Paperclip.vector) { onClose(); pickFile.launch(arrayOf("*/*")) }
                    if (offers.commands.isNotEmpty()) PickerRow("Plugins", MossIcon.Plugin.vector, chevron = true) { page = Page.plugins }
                    if (model.kind == ConversationKind.bot && offers.efforts.isNotEmpty()) PickerRow("Effort", MossIcon.Speed.vector, value = offers.effort?.replaceFirstChar { it.uppercase() }, chevron = true) { page = Page.effort }
                    if (model.kind == ConversationKind.bot && offers.models.isNotEmpty()) PickerRow("Model", MossIcon.Chip.vector, value = ModelGroup.summary(offers.model, offers.models), chevron = true) { page = Page.model }
                }
                Page.effort -> {
                    PickerBack("Effort") { page = Page.rows }
                    offers.efforts.forEach { level ->
                        PickerRow(level.replaceFirstChar { it.uppercase() }, MossIcon.Speed.vector, selected = level == offers.effort) { scope.launch { model.setEffort(level) }; onClose() }
                    }
                }
                Page.model -> {
                    PickerBack("Model") { page = Page.rows }
                    // Each model once; a model with faster modes offers them as a choice under its row, once it is the one in use.
                    ModelGroup.groups(offers.models).forEach { group ->
                        val here = group.contains(offers.model)
                        PickerRow(group.row, MossIcon.Chip.vector, selected = here) {
                            if (group.hasModes) { if (!here) scope.launch { model.setModel(group.base) } }
                            else { scope.launch { model.setModel(group.base) }; onClose() }
                        }
                        if (here && group.hasModes) {
                            group.speeds.forEach { speed ->
                                Box(Modifier.padding(start = 28.dp)) {
                                    PickerRow(speed.label, MossIcon.Bolt.vector, selected = speed.choice.id == offers.model) { scope.launch { model.setModel(speed.choice) }; onClose() }
                                }
                            }
                        }
                    }
                }
                Page.plugins -> {
                    PickerBack("Plugins") { page = Page.rows }
                    offers.commands.forEach { command -> PickerRow(command.title, MossIcon.Plugin.vector) { scope.launch { model.run(command) }; onClose() } }
                }
            }
        }
    }

    val coding = model.kind == ConversationKind.codingSession
    val keys = keyboard.getBottom(LocalDensity.current)
    val up = keys > with(LocalDensity.current) { 160.dp.roundToPx() }
    val overKeys = remember { up }
    // It opened over the keys and they went (or the app is no longer in front): it goes too, never jumping to the other place.
    val front = inFront()
    val gone = overKeys && (!up || !front)
    LaunchedEffect(gone) { if (gone) onClose() }
    if (gone) return
    if (overKeys) {
        OverKeys(LocalView.current.rootView.height - keys, onClose) {
            if (coding) Surface(shape = RoundedCornerShape(24.dp), color = c.card, shadowElevation = 3.dp) {
                Column(Modifier.widthIn(min = 224.dp).width(IntrinsicSize.Max).padding(vertical = 8.dp).verticalScroll(rememberScrollState()), content = sessionRows)
            } else panel(Modifier)
        }
    } else if (coding) {
        Box(modifier) {
            DropdownMenu(true, onClose, modifier = Modifier.widthIn(min = 224.dp), shape = RoundedCornerShape(24.dp), containerColor = c.card, content = sessionRows)
        }
    } else panel(modifier)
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
        if (selected) Icon(MossIcon.Check.vector, null, tint = c.text, modifier = Modifier.size(20.dp))
        else if (chevron) Icon(MossIcon.ChevronRight.vector, null, tint = c.secondary, modifier = Modifier.size(20.dp))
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
        Icon(MossIcon.ChevronLeft.vector, null, tint = c.text)
        Spacer(Modifier.width(6.dp))
        Text(title, style = MossType.body, color = c.text)
    }
}

/**
 * A coding session's finished plan, in the composer's place: the plan scrolls inside the box, and at its foot stay a line for the person's
 * words, the level it goes on with, and the two answers. Words go along with Keep planning; while some stand there Start waits, so none are lost.
 */
@Composable
fun PlanComposer(question: AskQuestion, plan: String, then: PermissionLevel?, onThen: suspend (PermissionLevel) -> Unit, onAnswer: suspend (callId: String, answers: Map<String, String>) -> Boolean) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    var words by rememberSaveable(question.callId) { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var sheet by remember { mutableStateOf<String?>(null) }
    val own = words.isNotBlank()
    fun answer(said: String) { busy = true; scope.launch { onAnswer(question.callId, mapOf(question.questions.first().text to said)); busy = false } }
    val shape = RoundedCornerShape(28.dp)
    Column(
        Modifier.padding(start = 12.dp, end = 12.dp, bottom = 12.dp).fillMaxWidth()
            .shadow(6.dp, shape, ambientColor = c.text.copy(alpha = 0.25f), spotColor = c.text.copy(alpha = 0.25f))
            .background(c.softButton, shape).border(0.5.dp, c.stroke, shape).padding(16.dp).testTag("plan"),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text("Plan", style = MossType.footnote, fontWeight = FontWeight.SemiBold, color = c.secondary, modifier = Modifier.semantics { heading() })
        Box(Modifier.weight(1f, fill = false).heightIn(max = 420.dp).verticalScroll(rememberScrollState()).testTag("plan-text")) { MarkdownText(plan) }
        HorizontalDivider(color = c.stroke)
        Box(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
            if (words.isEmpty()) Text("What should change?", style = MossType.body, color = c.secondary)
            BasicTextField(words, { words = it }, textStyle = MossType.body.copy(color = c.text), cursorBrush = SolidColor(c.text), maxLines = 5,
                modifier = Modifier.fillMaxWidth().semantics { contentDescription = "What should change?" }.testTag("plan-words"))
        }
        if (then != null) Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(RoundedCornerShape(12.dp)).clickable(role = Role.Button) { sheet = "level" }.testTag("plan-then"),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text("Goes on with", style = MossType.footnote, color = c.secondary)
            Text(then.title, style = MossType.footnote, color = c.text, textAlign = androidx.compose.ui.text.style.TextAlign.End, modifier = Modifier.weight(1f))
            Icon(MossIcon.ChevronRight.vector, null, tint = c.secondary, modifier = Modifier.size(16.dp))
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { answer(if (own) words.trim() else AskQuestion.KEEP_PLANNING) }, enabled = !busy,
                contentPadding = PaddingValues(start = 0.dp, end = 12.dp), modifier = Modifier.heightIn(min = 48.dp).testTag("plan-keep")) {
                Text(AskQuestion.KEEP_PLANNING, color = c.text)
            }
            Spacer(Modifier.weight(1f))
            Button(
                onClick = { answer(AskQuestion.START) }, enabled = !busy && !own, modifier = Modifier.testTag("plan-start"),
                colors = ButtonDefaults.buttonColors(containerColor = c.inverse, contentColor = c.onInverse, disabledContainerColor = c.inverse.copy(alpha = 0.12f), disabledContentColor = c.secondary),
            ) { Text(AskQuestion.START, fontWeight = FontWeight.SemiBold) }
        }
    }
    when (sheet) {
        "level" -> BottomSheet("Goes on with", "plan-levels", { sheet = null }) {
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(c.softButton)) {
                PermissionLevel.choices(false, null).forEachIndexed { i, level ->
                    if (i > 0) RowLine()
                    SheetRow(level.title, level.detail, selected = level == then, tag = "plan-level-" + level.id, icon = level.icon(), risk = level.needsConfirmation) {
                        if (level.needsConfirmation && level != then) sheet = "confirm" else { if (level != then) scope.launch { onThen(level) }; sheet = null }
                    }
                }
            }
        }
        "confirm" -> ConfirmSheet(false, { scope.launch { onThen(PermissionLevel.Automatic) } }) { sheet = null }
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
        if (several && draft.unanswered > 0) {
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
            Button(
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
        ScrollCapped(160.dp) { Text(Sealed.visible(p.text), style = MossType.body, color = c.text) }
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
                        Text(o.label, style = MossType.body, color = c.text)
                        o.detail?.let { ScrollCapped(64.dp) { Text(it, style = MossType.footnote, color = c.secondary) } }
                        o.preview?.let {
                            ScrollCapped(96.dp, Modifier.padding(top = 4.dp).fillMaxWidth().background(c.background, RoundedCornerShape(8.dp)).padding(8.dp)) {
                                Text(it, style = MossType.footnote.copy(fontFamily = FontFamily.Monospace), color = c.text)
                            }
                        }
                    }
                    Icon(MossIcon.Check.vector, null, tint = c.text, modifier = Modifier.size(20.dp).alpha(if (on) 1f else 0f))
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
