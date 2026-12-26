package com.waifucave.moss.phone.ui

import android.annotation.SuppressLint
import android.content.Context
import android.net.ConnectivityManager
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FetchedFiles
import com.waifucave.moss.phone.model.LibraryItem
import com.waifucave.moss.phone.model.byteCount
import com.waifucave.moss.phone.vm.KeptFiles
import com.waifucave.moss.phone.vm.LibraryModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A file that is on its way goes on coming when its screen is left. */
private val fetches = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

/** Where this phone keeps files, and what the way there costs. */
@SuppressLint("MissingPermission") // The engine's part asks for it.
internal fun KeptFiles.onThisPhone(context: Context) {
    val app = context.applicationContext
    fetched = FetchedFiles(java.io.File(app.cacheDir, "reply-files/kept"))
    scope = fetches
    metered = { runCatching { app.getSystemService(ConnectivityManager::class.java).isActiveNetworkMetered }.getOrDefault(false) }
}

/** How far a file is that is on its way, with the mark that stops it. */
@Composable
internal fun FetchRing(coming: com.waifucave.moss.phone.vm.Fetches.Coming) {
    val c = MossTheme.colors
    Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
        val part = coming.size?.let { if (it == 0L) 1f else (coming.got.toDouble() / it).toFloat() } ?: 0f
        CircularProgressIndicator(progress = { part.coerceAtLeast(0.03f) }, Modifier.fillMaxSize(), color = c.text, strokeWidth = 2.dp, trackColor = c.text.copy(alpha = 0.15f))
        Box(Modifier.size(8.dp).background(c.text, RoundedCornerShape(1.5.dp)))
    }
}

/** Before a very large file comes over mobile data, the person is asked once. */
@Composable
internal fun AsksBeforeLarge(kept: KeptFiles) {
    val ask = kept.asks ?: return
    val c = MossTheme.colors
    AlertDialog(onDismissRequest = { kept.decide(false) }, containerColor = c.card, title = { Text(phoneText("Get it on mobile data?")) }, text = { Text(phoneText("{0} is {1}.", ask.name, byteCount(ask.size))) },
        confirmButton = { TextButton(onClick = { kept.decide(true) }) { Text(phoneText("Get it"), color = c.text) } },
        dismissButton = { TextButton(onClick = { kept.decide(false) }) { Text(phoneText("Not now"), color = c.text) } })
}
