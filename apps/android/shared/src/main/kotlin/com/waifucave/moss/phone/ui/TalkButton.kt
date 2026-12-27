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
internal fun TalkButton(client: EngineClient, session: String) {
    val context = LocalContext.current
    val front = inFront()
    val audio = LocalTalkSound.current
    var ready by remember(client, session) { mutableStateOf<TalkReady?>(null) }
    var endpoint by remember(client, session) { mutableStateOf<PhoneTalk?>(null) }
    var requested by remember(client, session) { mutableStateOf(false) }
    var conversation by remember(client, session) { mutableStateOf<VoiceConversation?>(null) }
    var notice by remember(client, session) { mutableStateOf<String?>(null) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        if (allowed) requested = true else notice = phoneText("Allow microphone access to talk.")
    }
    LaunchedEffect(front, session) {
        if (!front) {
            conversation = null
            endpoint = null
            ready = null
            return@LaunchedEffect
        }
        val link = workReply { client.phoneTalk() }
        val status = link?.let { workReply { it.ready() } }
        endpoint = link
        ready = status
    }
    LaunchedEffect(front, requested, endpoint) {
        val link = endpoint ?: return@LaunchedEffect
        if (front && requested) {
            requested = false
            if (ready?.on == true && ready?.available == true) {
                conversation = VoiceConversation(link, audio(context) { conversation = null })
            }
        }
    }
    if (ready?.available == true) RoundButton(MossIcon.Waveform.vector, phoneText("Voice conversation")) {
        when {
            ready?.on != true -> notice = phoneText("Turn on voice conversations in Settings on this environment.")
            ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED ->
                permission.launch(Manifest.permission.RECORD_AUDIO)
            else -> requested = true
        }
    }
    notice?.let { words ->
        AlertDialog(onDismissRequest = { notice = null }, title = { Text(phoneText("Voice conversation")) }, text = { Text(words) },
            confirmButton = { TextButton({ notice = null }) { Text("OK") } })
    }
    if (front) conversation?.let { call ->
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
                if (event == Lifecycle.Event.ON_PAUSE) { job.cancel(); conversation = null }
            }
            lifecycle?.addObserver(watch)
            onDispose { lifecycle?.removeObserver(watch); job.cancel() }
        }
        val connected by call.connected.collectAsState()
        val muted by call.muted.collectAsState()
        AlertDialog(onDismissRequest = { conversation = null }, title = { Text(phoneText("Voice conversation")) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (!connected) LinearProgressIndicator(Modifier.fillMaxWidth())
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Icon((if (muted) MossIcon.MicrophoneOff else MossIcon.Microphone).vector, null)
                        Text(when { !connected -> phoneText("Connecting"); muted -> phoneText("Microphone off"); else -> phoneText("Microphone on") })
                    }
                }
            },
            dismissButton = { TextButton({ call.muted.value = !muted }, enabled = connected) { Text(if (muted) phoneText("Unmute") else phoneText("Mute")) } },
            confirmButton = { Button({ conversation = null }) { Text(phoneText("End")) } })
    }
}
