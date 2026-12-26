package com.waifucave.moss.phone.ui

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.waifucave.moss.phone.vm.Dictation
import com.waifucave.moss.phone.vm.DictationEar
import com.waifucave.moss.phone.vm.DictationRefusal

/** Who listens: the phone, or in pictures and tests a scripted one. */
val LocalDictationEar = staticCompositionLocalOf<(Context) -> DictationEar> { { SystemEar(it.applicationContext) } }

/** A message box's text with its cursor. The text itself stays the model's: anything it didn't get from here has the cursor at its end. */
@Stable
class BoxText(private val read: () -> String, private val write: (String) -> Unit) {
    private var last by mutableStateOf(TextFieldValue(read(), TextRange(read().length)))
    var value: TextFieldValue
        get() = read().let { if (last.text == it) last else TextFieldValue(it, TextRange(it.length)) }
        set(v) { last = v; write(v.text) }
}

@Composable
fun rememberBoxText(key: Any?, read: () -> String, write: (String) -> Unit): BoxText {
    val now by rememberUpdatedState(read)
    val put by rememberUpdatedState(write)
    return remember(key) { BoxText({ now() }, { put(it) }) }
}

/** The dictation of one message box, and what ends it besides the microphone, with the words so far kept: the keyboard coming up,
 *  something opened over the box (`covered`), leaving the app or the screen. The box itself ends it when the person types or sends
 *  (`Dictation.off`). A refusal is said once, in a dialog. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun rememberDictation(key: Any?, covered: Boolean, keyboard: Boolean = WindowInsets.isImeVisible): Dictation {
    val context = LocalContext.current
    val make = LocalDictationEar.current
    val scope = rememberCoroutineScope()
    val dictation = remember(key) { Dictation(make(context), scope) }
    LaunchedEffect(dictation, covered) { if (covered) dictation.end() }
    LaunchedEffect(dictation, keyboard) { if (keyboard) dictation.end() }
    val lifecycle = remember(context) { context.lifecycleOwner() }?.lifecycle
    DisposableEffect(dictation, lifecycle) {
        val watch = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_STOP) dictation.off() }
        lifecycle?.addObserver(watch)
        onDispose { lifecycle?.removeObserver(watch); dictation.off() }
    }
    dictation.refusal?.let { why ->
        AlertDialog(onDismissRequest = { dictation.refusal = null }, title = { Text(phoneText(why.title)) }, text = { Text(phoneText(why.text)) },
            confirmButton = {
                if (why == DictationRefusal.microphone) TextButton(onClick = {
                    dictation.refusal = null
                    context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }) { Text(phoneText("Open Settings")) }
                else TextButton(onClick = { dictation.refusal = null }) { Text("OK") }
            },
            dismissButton = if (why == DictationRefusal.microphone) ({ TextButton(onClick = { dictation.refusal = null }) { Text(phoneText("Not now")) } }) else null)
    }
    return dictation
}

/** The box's own hint while it is empty and the microphone is on. */
fun dictationHint(dictation: Dictation, hint: String): String = when (dictation.state) {
    Dictation.State.getting -> phoneText("Getting your language ready")
    Dictation.State.listening -> phoneText("Listening")
    else -> hint
}

/** The microphone in a message box. A tap listens, another stops; while it listens a disc behind it moves with the voice. The phone
 *  asks for the microphone at the first tap. */
@Composable
fun DictationButton(dictation: Dictation, box: BoxText, focused: Boolean) {
    val c = MossTheme.colors
    val context = LocalContext.current
    fun start() {
        val at = box.value
        // With the keyboard down there is no cursor: the words go to the end.
        val range = if (focused) at.selection else TextRange(at.text.length)
        dictation.start(range.min, range.max, { box.value.text }) { text, cursor -> box.value = TextFieldValue(text, TextRange(cursor)) }
    }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok -> if (ok) start() else dictation.refusal = DictationRefusal.microphone }
    val state = dictation.state
    Box(
        Modifier.size(44.dp).clip(CircleShape).clickable(role = Role.Button) {
            when {
                dictation.isOn -> dictation.end()
                microphoneAllowed(context) -> start()
                else -> ask.launch(Manifest.permission.RECORD_AUDIO)
            }
        }.semantics {
            contentDescription = if (dictation.isOn) phoneText("Stop dictation") else phoneText("Dictate")
            if (state == Dictation.State.listening) stateDescription = phoneText("Listening")
            if (state == Dictation.State.getting) stateDescription = phoneText("Getting your language ready")
        }.testTag("composer-microphone"),
        contentAlignment = Alignment.Center,
    ) {
        if (state == Dictation.State.listening) {
            val size by animateFloatAsState(1f + 0.3f * dictation.level, tween(if (LocalStill.current) 0 else 120), label = "voice")
            Box(Modifier.size(30.dp).scale(size).background(c.text.copy(alpha = 0.14f), CircleShape))
        }
        if (state == Dictation.State.starting || state == Dictation.State.getting) CircularProgressIndicator(Modifier.size(18.dp), color = c.text, strokeWidth = 2.dp)
        else Icon(MossIcon.Microphone.vector, null, tint = c.text, modifier = Modifier.size(24.dp))
    }
}

private fun microphoneAllowed(context: Context): Boolean =
    ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
