package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import androidx.compose.ui.platform.LocalContext
import com.waifucave.moss.phone.vm.*
import android.Manifest
import android.app.KeyguardManager
import android.os.PowerManager
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.compose.ui.Alignment
import com.waifucave.moss.phone.client.EngineClient

internal val LocalTalkSound = staticCompositionLocalOf<(android.content.Context, () -> Unit) -> TalkSound> {
    { context, interrupted -> AndroidTalkSound(context, interrupted) }
}

/** A talk starts only from the person's press. No microphone or stream survives dismissal or a link change. */
@Composable
internal fun TalkButton(client: EngineClient, session: String, bot: Bot? = null, onPanel: (Boolean) -> Unit = {}) {
    val context = LocalContext.current
    val front = inFront()
    val audio = LocalTalkSound.current
    val colors = MossTheme.colors
    val accent = bot?.let { CardPalette.replyAccent(it.name, it.face) }?.let { CardPalette.colour(it, colors.dark) }
    val iconColor = accent?.let { CardPalette.readable(it, colors.softButton, colors.dark) } ?: colors.text
    var preview by remember(client, session) { mutableStateOf(false) }
    var checking by remember(client, session) { mutableStateOf(false) }
    var ready by remember(client, session) { mutableStateOf<TalkReady?>(null) }
    var requested by remember(client, session) { mutableStateOf(false) }
    var conversation by remember(client, session) { mutableStateOf<VoiceConversation?>(null) }
    var notice by remember(client, session) { mutableStateOf<String?>(null) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        if (allowed) requested = true else notice = phoneText("Allow microphone access to talk.")
    }
    fun start() {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED)
            permission.launch(Manifest.permission.RECORD_AUDIO)
        else requested = true
    }
    val demo = LocalDemoExamples.current != null
    val panel = preview || requested || conversation != null
    DisposableEffect(panel) {
        onPanel(panel)
        onDispose { if (panel) onPanel(false) }
    }
    // A bot checks the environment each time its sheet opens, even if the switch was off last time.
    LaunchedEffect(client, session, front, preview, requested) {
        if (demo || !front || conversation != null || (bot != null && !preview && !requested)) return@LaunchedEffect
        checking = true
        val link = workReply { client.phoneTalk() }
        val status = link?.let { workReply { it.ready() } }
        ready = status
        checking = false
        if (requested) {
            requested = false
            if (link != null && status?.on == true && status.available) {
                conversation = VoiceConversation(link, audio(context) { conversation = null })
            } else notice = phoneText("Check Voice in Settings on your linked environment.")
        }
    }
    if (bot != null) {
        FilledTonalIconButton(onClick = { ready = null; checking = true; preview = true }, enabled = !requested, modifier = Modifier.size(48.dp),
            colors = IconButtonDefaults.filledTonalIconButtonColors(containerColor = colors.softButton)) {
            Icon(MossIcon.Waveform.vector, phoneText("Voice conversation"), tint = iconColor)
        }
        if (preview) {
            val available = ready?.on == true && ready?.available == true
            AlertDialog(onDismissRequest = { preview = false },
                icon = { Icon(MossIcon.Waveform.vector, null, tint = accent ?: colors.text) },
                title = { Text(bot.name) },
                text = {
                    if (demo) Text(phoneText("Voice conversations need a paired environment. You can type a message in the demo."))
                    else if (checking) LinearProgressIndicator(Modifier.fillMaxWidth())
                    else if (!available) Text(phoneText("Check Voice in Settings on your linked environment."))
                    else Text(phoneText("Your linked environment sends audio to your chosen voice provider. Your words become chat messages. Android may pause the microphone when the screen locks."))
                },
                dismissButton = { TextButton({ preview = false }) { Text(phoneText("Cancel")) } },
                confirmButton = {
                    if (available) Button({ preview = false; start() }, enabled = front && !checking,
                        colors = ButtonDefaults.buttonColors(containerColor = accent ?: colors.text, contentColor = CardPalette.inkFor(accent ?: colors.text))) {
                        Text(phoneText("Start voice conversation"))
                    }
                })
        }
    } else if (ready?.available == true) RoundButton(MossIcon.Waveform.vector, phoneText("Voice conversation")) {
        if (ready?.on != true) notice = phoneText("Turn on voice conversations in Settings on this environment.")
        else start()
    }
    notice?.let { words ->
        AlertDialog(onDismissRequest = { notice = null }, title = { Text(phoneText("Voice conversation")) }, text = { Text(words) },
            confirmButton = { TextButton({ notice = null }) { Text("OK") } })
    }
    conversation?.let { call ->
        val scope = rememberCoroutineScope()
        val lifecycle = remember(context) { context.lifecycleOwner()?.lifecycle }
        DisposableEffect(call, lifecycle) {
            val job = scope.launch {
                try { call.run(session) }
                catch (e: CancellationException) { throw e }
                catch (_: Exception) { notice = phoneText("The voice conversation ended. Check your connection and audio settings.") }
                finally { if (conversation === call) conversation = null }
            }
            val watch = LifecycleEventObserver { _, event ->
                // Keep only an established bot call on lock. Android may silence capture while
                // locked. The remote-messaging service never takes ownership of this microphone.
                if (event == Lifecycle.Event.ON_PAUSE && (bot == null || !call.connected.value)) {
                    job.cancel(); conversation = null
                } else if (event == Lifecycle.Event.ON_STOP) {
                    val interactive = context.getSystemService(PowerManager::class.java)?.isInteractive != false
                    val locked = context.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true
                    if (interactive && !locked) { job.cancel(); conversation = null }
                }
            }
            lifecycle?.addObserver(watch)
            onDispose { lifecycle?.removeObserver(watch); job.cancel() }
        }
        val connected by call.connected.collectAsState()
        val muted by call.muted.collectAsState()
        AlertDialog(onDismissRequest = { conversation = null }, title = { Text(bot?.name ?: phoneText("Voice conversation")) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (!connected) LinearProgressIndicator(Modifier.fillMaxWidth())
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Icon((if (muted) MossIcon.MicrophoneOff else MossIcon.Microphone).vector, null, tint = accent ?: colors.text)
                        Text(when { !connected -> phoneText("Connecting"); muted -> phoneText("Microphone off"); else -> phoneText("Microphone on") })
                    }
                }
            },
            dismissButton = { TextButton({ call.muted.value = !muted }, enabled = connected) { Text(if (muted) phoneText("Unmute") else phoneText("Mute")) } },
            confirmButton = {
                Button({ conversation = null }, colors = if (accent == null) ButtonDefaults.buttonColors()
                    else ButtonDefaults.buttonColors(containerColor = accent, contentColor = CardPalette.inkFor(accent))) {
                    Text(phoneText("End"))
                }
            })
    }
}
