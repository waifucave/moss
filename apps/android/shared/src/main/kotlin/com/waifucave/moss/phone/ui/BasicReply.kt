package com.waifucave.moss.phone.ui

import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.ChatReplyFile
import com.waifucave.moss.phone.ui.openui.ReplyInterface
import com.waifucave.moss.phone.ui.openui.VisualLinks
import com.waifucave.moss.phone.ui.openui.accentText
import com.waifucave.moss.phone.ui.openui.LocalCardAccent
import com.waifucave.moss.phone.ui.openui.LocalNeutralReply
import com.waifucave.moss.phone.ui.openui.neutralReply
import kotlinx.coroutines.launch
import org.json.JSONObject

internal data class BasicItem(val title: String, val caption: String? = null, val url: String? = null,
    val file: Int? = null, val lat: Double = 0.0, val lon: Double = 0.0)
internal data class BasicPart(val type: String, val rows: List<BasicItem>, val session: String? = null)
internal val LocalOpenSession = staticCompositionLocalOf<suspend (String) -> Boolean> { { false } }

internal fun basicPart(source: String): BasicPart? {
    if (source.length > 24000) return null
    fun words(value: Any?, limit: Int = 120): String {
        require(value is String && value.isNotBlank() && value.length <= limit && value.none { it.isISOControl() })
        return value
    }
    return runCatching {
        val root = JSONObject(source)
        val type = words(root.get("type"))
        if (type == "session") {
            val id = words(root.get("id"), 128)
            require(id.matches(Regex("[A-Za-z0-9._:-]+")))
            return@runCatching BasicPart(type, listOf(BasicItem(words(root.get("title")))), id)
        }
        val items = root.getJSONArray("items")
        require(items.length() in 1..(if (type == "choices") 6 else 8))
        val rows = List(items.length()) { i ->
            if (type == "choices") return@List BasicItem(words(items.get(i), 80))
            val obj = items.getJSONObject(i)
            val title = if (type == "photos" && !obj.has("title")) "" else words(obj.get("title"))
            val caption = obj.opt("caption")?.let { words(it, 240) }
            when (type) {
                "links" -> {
                    val url = requireNotNull(VisualLinks.safe(words(obj.get("url"), 2048)))
                    require(url.startsWith("https://") && java.net.URI(url).rawUserInfo == null && VisualLinks.targetOf(url) != null)
                    BasicItem(title, caption, url)
                }
                "map" -> {
                    val lat = (obj.get("lat") as Number).toDouble()
                    val lon = (obj.get("lon") as Number).toDouble()
                    require(lat in -85.0..85.0 && lon in -180.0..180.0)
                    BasicItem(title, caption, lat = lat, lon = lon)
                }
                "photos" -> {
                    val n = (obj.get("file") as Number).toDouble()
                    require(n in 1.0..20.0 && n.toInt().toDouble() == n)
                    BasicItem(title, caption, file = n.toInt())
                }
                else -> error("Unknown bot part")
            }
        }
        BasicPart(type, rows)
    }.getOrNull()
}

@Composable
internal fun BasicReply(part: BasicPart, message: ChatMessage, reply: ReplyInterface, openFile: ((ChatReplyFile) -> Unit)?) {
    val scope = rememberCoroutineScope()
    val uri = LocalUriHandler.current
    val open = LocalOpenSession.current
    val c = MossTheme.colors
    var pending by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    CompositionLocalProvider(LocalCardAccent provides reply.accent, LocalNeutralReply provides neutralReply()) {
        val tint = accentText()
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            when (part.type) {
                "choices" -> FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    part.rows.forEach { row ->
                        OutlinedButton(onClick = {
                            pending = true
                            scope.launch { try { failed = !reply.send(row.title) } finally { pending = false } }
                        }, enabled = !pending && !reply.running && reply.canPress) {
                            Text(row.title, color = tint)
                        }
                    }
                }
                "links", "session" -> part.rows.forEachIndexed { index, item ->
                    if (index > 0) HorizontalDivider(color = c.stroke)
                    Row(Modifier.fillMaxWidth().clickable(enabled = !pending, role = Role.Button) {
                        if (item.url != null) failed = runCatching { uri.openUri(item.url) }.isFailure
                        else if (part.session != null) {
                            pending = true
                            scope.launch { try { failed = !open(part.session) } finally { pending = false } }
                        }
                    }.heightIn(min = 48.dp).padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(item.title, style = MossType.title, color = tint)
                            item.caption?.let { Text(it, style = MossType.line, color = c.text) }
                            Text(item.url?.let { VisualLinks.targetOf(it) } ?: "Open session · ${part.session}",
                                style = MossType.footnote, color = c.secondary)
                        }
                        Icon(if (item.url != null) MossIcon.Open.vector else MossIcon.ChevronRight.vector, null, Modifier.size(16.dp), tint = tint)
                    }
                }
                "photos" -> Photos(part.rows, message.files, openFile)
                "map" -> BasicPlaces(part.rows)
            }
            if (failed) Text("That didn’t work. Try again.", style = MossType.footnote, color = c.secondary)
        }
    }
}

@Composable
private fun Photos(items: List<BasicItem>, files: List<ChatReplyFile>, openFile: ((ChatReplyFile) -> Unit)?) {
    val pager = rememberPagerState(pageCount = { items.size })
    val scope = rememberCoroutineScope()
    val c = MossTheme.colors
    HorizontalPager(pager, Modifier.fillMaxWidth().height(220.dp), pageSpacing = 12.dp,
        contentPadding = PaddingValues(end = if (items.size > 1) 68.dp else 0.dp)) { page ->
        val item = items[page]
        val file = files.firstOrNull { it.n == item.file && it.picture }
        val picture = remember(file) { file?.preview?.let { encoded ->
            runCatching {
                val data = Base64.decode(encoded, Base64.DEFAULT)
                BitmapFactory.decodeByteArray(data, 0, data.size)?.asImageBitmap()
            }.getOrNull()
        } }
        if (file != null && picture != null) Image(picture, item.title.ifEmpty { file.name },
            Modifier.fillMaxSize().clip(RoundedCornerShape(20.dp)).background(c.softButton).clickable(enabled = openFile != null, role = Role.Button) { openFile?.invoke(file) })
        else Text("Photo unavailable", color = c.secondary)
    }
    val page = pager.currentPage.coerceIn(items.indices)
    val selected = items[page]
    if (selected.title.isNotEmpty()) Text(selected.title, style = MossType.title, color = c.text)
    selected.caption?.let { Text(it, style = MossType.line, color = c.secondary) }
    if (items.size > 1) Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween) {
        TextButton(onClick = { scope.launch { pager.animateScrollToPage((page + items.size - 1) % items.size) } }) { Text("Previous") }
        Text("${page + 1} / ${items.size}", color = c.secondary)
        TextButton(onClick = { scope.launch { pager.animateScrollToPage((page + 1) % items.size) } }) { Text("Next") }
    }
}
