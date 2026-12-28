package com.waifucave.moss.phone.ui.openui

import com.waifucave.moss.phone.ui.phoneText
import com.waifucave.moss.phone.ui.GifInput
import com.waifucave.moss.phone.ui.GifPicture
import com.waifucave.moss.phone.ui.LocalGifMessage
import com.waifucave.moss.phone.ui.ReplyPicture
import androidx.compose.ui.layout.ContentScale

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.openui.annotations.OpenUIComponent
import com.openui.annotations.OpenUIName
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.MossType
import android.graphics.BitmapFactory
import android.net.Uri
import android.speech.tts.TextToSpeech
import android.widget.MediaController
import android.widget.VideoView
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import com.waifucave.moss.phone.model.ChatReplyFile
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import com.waifucave.moss.phone.ui.MossIcon

internal val LocalOpenCodeFile = staticCompositionLocalOf<((ChatReplyFile) -> Unit)?> { null }
internal val LocalGalleryFiles = staticCompositionLocalOf<((Any, Set<Int>) -> Unit)?> { null }
internal val LocalCodeFiles = staticCompositionLocalOf<List<ChatReplyFile>> { emptyList() }

@OpenUIName("Gallery")
@OpenUIComponent
@Composable
fun CwGallery(pictures: List<CwPicture>, mode: String? = null) {
    val chosen = remember { mutableStateMapOf<Int, Uri>() }
    val files = LocalCodeFiles.current
    val open = LocalOpenCodeFile.current
    val report = LocalGalleryFiles.current
    val matches = pictures.map { p ->
        files.singleOrNull { it.state == "ok" && it.picture && it.name == p.file && it.preview != null }
    }
    val shown = matches.mapNotNull { it?.n }.toSet()
    val gallery = remember { Any() }
    DisposableEffect(shown, files) {
        report?.invoke(gallery, shown)
        onDispose { report?.invoke(gallery, emptySet()) }
    }
    @Composable fun Tile(i: Int) {
        val p = pictures[i]
        val file = matches[i]
        val original: (() -> Unit)? = if (file != null && open != null) ({ open(file) }) else null
        CodePhoto(p, file, original, chosen[i]) { chosen[i] = it }
    }
    CodeGroup {
        if (mode == "carousel") CodeCarousel(pictures.size) { Tile(it) }
        else pictures.indices.chunked(2).forEach { pair ->
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                pair.forEach { i -> Box(Modifier.weight(1f)) { Tile(i) } }
            }
        }
    }
}

@Composable
private fun CodePhoto(p: CwPicture, file: ChatReplyFile?, original: (() -> Unit)?, local: Uri?, choose: (Uri) -> Unit) {
    val preview = file?.preview
    val context = LocalContext.current
    var expanded by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri?.scheme == "content") choose(uri)
    }
    val picture by produceState<androidx.compose.ui.graphics.ImageBitmap?>(null, local, preview) {
        value = null
        failed = false
        if (local == null && preview == null) return@produceState
        value = withContext(Dispatchers.IO) {
            runCatching {
                if (local != null) {
                    val resolver = context.contentResolver
                    val info = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    resolver.openInputStream(local)?.use { BitmapFactory.decodeStream(it, null, info) }
                    val opts = BitmapFactory.Options()
                    while (maxOf(info.outWidth, info.outHeight) / opts.inSampleSize > 1600) opts.inSampleSize *= 2
                    resolver.openInputStream(local)?.use { BitmapFactory.decodeStream(it, null, opts) }?.asImageBitmap()
                } else {
                    val bytes = android.util.Base64.decode(preview, android.util.Base64.DEFAULT)
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
                }
            }.getOrNull()
        }
        failed = value == null
    }
    CodeGroup {
        picture?.let { bitmap ->
            val place = Modifier.fillMaxWidth().heightIn(max = 212.dp).clickable(enabled = !LocalVisualBlock.current.live) {
                if (original != null && local == null) original() else expanded = true
            }
            @Composable fun Photo(modifier: Modifier, full: Boolean) {
                if (local != null) GifPicture(bitmap, p.alt, modifier, ContentScale.Fit, local, full = full, enabled = full || !expanded, pixels = 1600) {
                    GifInput.Picked(context.contentResolver, local)
                } else if (file != null) ReplyPicture(bitmap, p.alt, modifier, file, LocalGifMessage.current)
                else Image(bitmap, p.alt, modifier)
            }
            Photo(place, false)
            if (expanded) Dialog(onDismissRequest = { expanded = false }) {
                Surface { CodeGroup { Photo(Modifier.fillMaxWidth(), true); TextButton(onClick = { expanded = false }) { Text(phoneText("Done")) } } }
            }
        }
        Text(p.alt, style = MossType.footnote)
        if (failed) {
            Text(phoneText("Preview unavailable"))
            if (original != null) TextButton(enabled = !LocalVisualBlock.current.live, onClick = original) { Text(phoneText("Open original")) }
        }
        if (picture == null || local != null) OutlinedButton(onClick = { picker.launch("image/*") }, enabled = !LocalVisualBlock.current.live) {
            Text(if (local == null) phoneText("Choose image") else phoneText("Change image"))
        }
        if (local == null) CodeLink(p.source)
    }
}

@OpenUIName("Entity")
@OpenUIComponent
@Composable
fun CwEntity(title: String, detail: String, url: String? = null, icon: String? = null) {
    var open by remember { mutableStateOf(false) }
    val symbol = when (icon) {
        "place" -> MossIcon.Location.vector
        "person" -> MossIcon.Account.vector
        "event" -> MossIcon.Calendar.vector
        "package" -> MossIcon.Parcel.vector
        "code" -> MossIcon.Code.vector
        else -> MossIcon.Book.vector
    }
    CodeGroup {
        TextButton(onClick = { open = !open }, enabled = !LocalVisualBlock.current.live) {
            Icon(symbol, null); Spacer(Modifier.width(8.dp)); Text(title)
        }
        if (open) { Text(visualInlineText(detail)); CodeLink(url) }
    }
}

@OpenUIName("Pronounce")
@OpenUIComponent
@Composable
fun CwPronounce(phrase: String, language: String, cue: String) {
    val context = LocalContext.current
    var speaker by remember { mutableStateOf<TextToSpeech?>(null) }
    var failed by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(false) }
    DisposableEffect(Unit) { onDispose { speaker?.stop(); speaker?.shutdown(); speaker = null } }
    CodeGroup {
        Text(phrase, style = MossType.title)
        Text(cue)
        OutlinedButton(enabled = !LocalVisualBlock.current.live && !loading, onClick = {
            fun speak(engine: TextToSpeech) {
                val locale = Locale.forLanguageTag(language)
                val voices = engine.voices.orEmpty().filter { !it.isNetworkConnectionRequired &&
                    TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty() }
                val voice = voices.firstOrNull { it.locale == locale } ?: voices.firstOrNull { it.locale.language == locale.language }
                failed = voice == null || engine.setVoice(voice) != TextToSpeech.SUCCESS ||
                    engine.speak(phrase, TextToSpeech.QUEUE_FLUSH, null, "pronunciation") != TextToSpeech.SUCCESS
            }
            val ready = speaker
            if (ready != null) speak(ready)
            else {
                loading = true
                speaker = TextToSpeech(context.applicationContext) { status ->
                    loading = false
                    if (status == TextToSpeech.SUCCESS) speaker?.let { speak(it) }
                    else { failed = true; speaker?.shutdown(); speaker = null }
                }
            }
        }) { Text(phoneText("Listen")) }
        if (failed) Text(phoneText("Local voice unavailable"))
    }
}

@OpenUIName("Video")
@OpenUIComponent
@Composable
fun CwVideo(title: String, source: String? = null, seconds: List<Double>? = null, transcript: String? = null) {
    var uri by remember { mutableStateOf<Uri?>(null) }
    var view by remember { mutableStateOf<VideoView?>(null) }
    var failed by remember { mutableStateOf(false) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) {
        if (it?.scheme == "content") { failed = false; uri = it }
    }
    DisposableEffect(Unit) { onDispose { view?.stopPlayback() } }
    CodeGroup {
        Text(title, style = MossType.title)
        uri?.let { selected ->
            key(selected) {
                AndroidView(factory = { context ->
                    VideoView(context).also { video ->
                        view?.stopPlayback()
                        view = video
                        video.setMediaController(MediaController(context))
                        video.setOnErrorListener { _, _, _ -> failed = true; true }
                        video.setVideoURI(selected)
                    }
                }, modifier = Modifier.fillMaxWidth().height(220.dp))
            }
        }
        OutlinedButton(onClick = { picker.launch("video/*") }, enabled = !LocalVisualBlock.current.live) { Text(phoneText("Choose local video")) }
        CodeLink(source, phoneText("Open video"))
        if (failed) Text(phoneText("Playback unavailable"))
        FlowRow {
            seconds.orEmpty().filter { it in 0.0..864000.0 }.forEach { t ->
                TextButton(enabled = view != null && !failed && !LocalVisualBlock.current.live, onClick = { view?.seekTo((t * 1000).toInt()) }) {
                    Text("%d:%02d".format(t.toInt()/60, t.toInt()%60))
                }
            }
        }
        transcript?.let { CwHelp(phoneText("Transcript"), it) }
    }
}
