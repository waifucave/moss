package com.waifucave.moss.phone.ui

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.PageFile
import com.waifucave.moss.phone.model.SessionConnector
import com.waifucave.moss.phone.model.SessionPage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

internal fun MossColors.pageVariables(): JSONObject = JSONObject().apply {
    fun colour(name: String, value: Color) {
        val argb = value.toArgb()
        put("--color-" + name, "#%08x".format((argb shl 8) or (argb ushr 24)))
    }
    colour("background-primary", background); colour("background-secondary", cardGround)
    colour("background-tertiary", botBubble); colour("background-inverse", inverse)
    colour("background-ghost", softButton); colour("background-disabled", botBubble)
    colour("text-primary", text); colour("text-secondary", secondary); colour("text-tertiary", tertiary)
    colour("text-inverse", onInverse); colour("text-ghost", quiet); colour("text-disabled", tertiary)
    colour("text-info", link); colour("text-warning", waitingText); colour("border-warning", waiting)
    colour("border-primary", stroke); colour("border-secondary", stroke); colour("border-tertiary", stroke)
    colour("ring-primary", text); colour("ring-secondary", secondary)
    for (kind in listOf("text", "border", "ring")) {
        colour(kind + "-danger", destructive); colour(kind + "-success", success)
    }
}

internal class PageReview(val from: String, val question: String? = null, val file: PageFile? = null, private var answer: ((Boolean) -> Unit)?) {
    fun finish(yes: Boolean) {
        val once = answer
        answer = null
        once?.invoke(yes)
    }
}

@Composable
internal fun ReviewSheet(review: PageReview) = key(review) {
    val resolver = LocalContext.current.contentResolver
    val scope = rememberCoroutineScope()
    val file = review.file
    var saving by remember { mutableStateOf(false) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { destination ->
        if (destination == null || file == null) review.finish(false)
        else scope.launch {
            val success = withContext(Dispatchers.IO) {
                try {
                    val stream = resolver.openOutputStream(destination, "wt") ?: return@withContext false
                    stream.use { it.write(file.bytes) }
                    true
                } catch (_: Exception) { false }
            }
            review.finish(success)
        }
    }
    DisposableEffect(review) { onDispose { review.finish(false) } }
    if (!saving) AlertDialog(
        onDismissRequest = { review.finish(false) },
        title = { Text(if (file == null) phoneText("Ask the model?") else phoneText("Save file?")) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(review.from, style = MossType.name)
                review.question?.let { Text(it) }
                if (file != null) {
                    Text(file.name)
                    Text(phoneText("{0} bytes", file.bytes.size))
                }
            }
        },
        dismissButton = { TextButton(onClick = { review.finish(false) }) { Text(phoneText("Cancel")) } },
        confirmButton = {
            if (file == null) TextButton(onClick = { review.finish(true) }, modifier = Modifier.testTag("page-ask-once")) { Text(phoneText("Ask once")) }
            else TextButton(onClick = {
                if (!saving) {
                    saving = true
                    try { picker.launch(file.name) } catch (_: Exception) { review.finish(false) }
                }
            }) { Text(phoneText("Save")) }
        },
    )
}

@Composable
internal fun ExpandedPage(page: OpenPage, modifier: Modifier) {
    val c = MossTheme.colors
    BackHandler { page.expand(false) }
    LaunchedEffect(page, c, PhoneWords.choice, LocalConfiguration.current) { page.themed(c) }
    page.review?.let { ReviewSheet(it) }
    Column(modifier.background(c.background)) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { page.expand(false) }, modifier = Modifier.testTag("page-back")) { Text(phoneText("Back")) }
            NameText(page.from, MossType.name, c.text, Modifier.weight(1f))
        }
        PageWeb(page)
    }
}

/** Session-scoped page ids go straight to openPage. No tool call or synthetic chat row. */
@Composable
internal fun SessionPageLinks(item: SessionConnector, session: String, client: EngineClient) {
    if (!item.on || item.pages.isEmpty()) return
    var selected by remember(session, item.id) { mutableStateOf<SessionPage?>(null) }
    Column {
        for (page in item.pages) {
            ListItem(
                headlineContent = { FadingText(page.name, MossType.body, MossTheme.colors.text, maxLines = 2) },
                trailingContent = { Icon(MossIcon.ChevronRight.vector, null, Modifier.size(18.dp), tint = MossTheme.colors.secondary) },
                modifier = Modifier.testTag("open-connector-page").clickable(role = Role.Button) { selected = page },
            )
        }
    }
    selected?.let { entry ->
        Dialog(onDismissRequest = { selected = null }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
            val context = LocalContext.current
            val uri = LocalUriHandler.current
            val scope = rememberCoroutineScope()
            val c = MossTheme.colors
            val page = remember(session, entry.id) {
                OpenPage(480, {}, scope, { client.openPage(session, entry.id) },
                    { message, pressed -> client.pageMessage(session, entry.id, message, pressed) })
            }
            DisposableEffect(page) {
                page.inSight++
                page.open = { runCatching { uri.openUri(it) } }
                onDispose { page.inSight--; page.close() }
            }
            LaunchedEffect(page) { page.start(context, c) }
            LaunchedEffect(page, c, PhoneWords.choice, LocalConfiguration.current) { page.themed(c) }
            val space = Modifier.fillMaxSize().systemBarsPadding().imePadding()
            if (page.larger) ExpandedPage(page, space)
            else Column(space.background(c.background), horizontalAlignment = Alignment.CenterHorizontally) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = { selected = null }) { Text(phoneText("Back")) }
                    NameText(entry.name, MossType.name, c.text, Modifier.weight(1f))
                    if (page.canGrow) TextButton(onClick = { page.expand(true) }) { Text(phoneText("Larger")) }
                }
                when (page.state) {
                    OpenPage.State.Gone -> Text(phoneText("The page can’t be shown now."))
                    OpenPage.State.Waiting -> CircularProgressIndicator()
                    OpenPage.State.Shown -> Box(Modifier.fillMaxWidth().height(page.height.dp)) { PageWeb(page) }
                }
                page.review?.let { ReviewSheet(it) }
            }
        }
    }
}
