package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import androidx.compose.ui.platform.LocalContext
import com.waifucave.moss.phone.vm.*
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.widget.Toast
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.Alignment
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive

@Composable
internal fun ElapsedStep(start: Long) {
    val fixed = LocalNow.current
    var now by remember(start) { mutableLongStateOf(fixed ?: System.currentTimeMillis()) }
    if (fixed == null && inFront()) LaunchedEffect(start) {
        while (isActive) { now = System.currentTimeMillis(); delay(1000) }
    }
    Text(ThinkingBlock.duration((now - start).coerceAtLeast(0)), style = MossType.footnote, color = MossTheme.colors.secondary)
}

@Composable
internal fun TurnProgress(info: TurnInfo, board: WorkBoard?, at: Long?, groupShown: Boolean) {
    val tasks = board?.list?.tasks.orEmpty().filter { it.running }
    val commands = tasks.count { it.kind == "command" }
    // A split task already has its own progress, in the conversation or under the title.
    val agents = if (groupShown) tasks.count { (it.kind == "agent" || it.kind == "session") && it.of == null && it.many == null }.toLong()
        else info.running ?: tasks.count { it.kind == "agent" || it.kind == "session" }.toLong()
    val details = listOfNotNull(
        info.tokens?.let { phoneText("{0} tokens", it) },
        if (agents == 1L) phoneText("1 agent running") else if (agents > 0 || (!groupShown && info.finished != null)) phoneText("{0} agents running", agents) else null,
        if (groupShown) null else info.finished?.let { phoneText("{0} finished", it) },
        if (groupShown) null else info.agentTokens?.let { phoneText("{0} agent tokens", it) },
        if (commands == 1) phoneText("1 command") else if (commands > 1) phoneText("{0} commands", commands) else null)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (at != null) ElapsedStep(at)
        if (details.isNotEmpty()) TextButton({ board?.open() }, enabled = board != null) { Text(details.joinToString(" · ")) }
    }
}

@Composable
internal fun QuestionReminder(row: SessionRow, model: ConversationModel) {
    val q = row.inputQuestion ?: return
    var dismissed by remember(row.id, q.seq) { mutableStateOf(false) }
    if (dismissed) return
    val op = rememberSheetOperation()
    val text = model.messages.firstOrNull { it.role == MessageRole.agent && EarlierShown.seqOfMessage(it.id) == q.seq }?.text
    val sentence = text?.takeIf { q.start >= 0 && q.end > q.start && q.end <= it.length }?.substring(q.start.toInt(), q.end.toInt())
    Row(verticalAlignment = Alignment.CenterVertically) {
        TextButton({ model.targetSeq = q.seq }, Modifier.weight(1f).testTag("question-jump")) {
            FadingText(sentence ?: phoneText("Go to the agent’s question"), MossType.line, MossTheme.colors.text, maxLines = 2)
        }
        TextButton(enabled = !op.busy, onClick = {
            op.run(phoneText("Couldn’t dismiss that reminder.")) { model.engine.code.dismissQuestion(row.id, q.seq); dismissed = true }
        }) { Text(phoneText("Dismiss")) }
    }
    op.Status()
}

/** Only initialise Android speech on a press. Release it when the answer leaves the screen. */
@Composable
internal fun ReadAnswer(text: String, ink: Color) {
    val context = LocalContext.current
    var reading by remember(text) { mutableStateOf(false) }
    IconButton({ reading = !reading }) {
        Icon(MossIcon.Volume.vector, if (reading) phoneText("Stop reading") else phoneText("Read aloud"), tint = ink, modifier = Modifier.size(20.dp))
    }
    if (!reading) return
    DisposableEffect(text) {
        val main = android.os.Handler(android.os.Looper.getMainLooper())
        var engine: TextToSpeech? = null
        var live = true
        fun end(failed: Boolean) { main.post {
            if (live) {
                reading = false
                if (failed) Toast.makeText(context, phoneText("Read aloud isn’t available."), Toast.LENGTH_SHORT).show()
            }
        } }
        engine = TextToSpeech(context.applicationContext) { status ->
            main.post {
                val voice = engine
                if (live && voice != null && status == TextToSpeech.SUCCESS) {
                    val language = java.util.Locale.getDefault().language
                    val offline = voice.voices.orEmpty().filter { !it.isNetworkConnectionRequired &&
                        TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty() }
                    val chosen = offline.firstOrNull { it.locale.language == language } ?: offline.firstOrNull()
                    if (chosen == null || voice.setVoice(chosen) != TextToSpeech.SUCCESS) {
                        end(true)
                        return@post
                    }
                    val chunks = MarkdownParser.plainText(MarkdownParser.parse(text), spoken = true).chunked(TextToSpeech.getMaxSpeechInputLength())
                    voice.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                        override fun onStart(id: String?) {}
                        override fun onDone(id: String?) { if (id == chunks.lastIndex.toString()) end(false) }
                        override fun onError(id: String?) { end(true) }
                    })
                    for ((n, part) in chunks.withIndex()) {
                        if (voice.speak(part, if (n == 0) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD, null, n.toString()) == TextToSpeech.ERROR) {
                            end(true); break
                        }
                    }
                } else end(true)
            }
        }
        onDispose { live = false; engine?.stop(); engine?.shutdown() }
    }
}
