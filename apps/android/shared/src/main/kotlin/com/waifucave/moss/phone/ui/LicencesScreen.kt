package com.waifucave.moss.phone.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.PhoneApp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/**
 * The software of others an app is built from, with its licences. assets/licences.json is made on GitHub from the build itself
 * (scripts/release/phone-notices.ts, the workflow "phone licences"), never by hand; a part only one of the two apps has is named with it.
 */
class Licences(val parts: List<Part>, private val texts: List<String>) {
    data class Part(val name: String, val version: String, val licence: String, val texts: List<Int>)

    /** A part's licence texts as they are, a paragraph each: a long one is laid out as it is scrolled. */
    fun paragraphs(part: Part): List<String> = part.texts.mapNotNull(texts::getOrNull).flatMap { it.split("\n\n") }.filter { it.isNotEmpty() }

    companion object {
        fun read(json: String, app: PhoneApp): Licences {
            fun JSONArray.strings() = List(length()) { getString(it) }
            val all = JSONObject(json)
            val parts = all.getJSONArray("parts").let { list -> List(list.length()) { list.getJSONObject(it) } }
                .filter { it.optJSONArray("apps")?.strings()?.contains(app.name) != false }
            return Licences(parts.map { p -> Part(p.getString("name"), p.getString("version"), p.getString("licence"), p.getJSONArray("texts").let { t -> List(t.length()) { t.getInt(it) } }) },
                all.getJSONArray("texts").strings())
        }
    }
}

/** The list, name first; a tap shows a part's licence. */
@Composable
internal fun LicencesScreen(app: PhoneApp, appName: String, onBack: () -> Unit) {
    val c = MossTheme.colors
    val context = LocalContext.current
    val licences by produceState<Licences?>(null) {
        value = withContext(Dispatchers.IO) { Licences.read(context.assets.open("licences.json").bufferedReader().use { it.readText() }, app) }
    }
    var open by remember { mutableStateOf<Licences.Part?>(null) }
    // Coming back from a licence finds the list where it was.
    val place = rememberLazyListState()
    val back = { if (open != null) open = null else onBack() }
    BackHandler(onBack = back)
    Scaffold(
        containerColor = c.background,
        topBar = {
            CenterAlignedTopAppBar(
                modifier = Modifier.softTop(),
                title = { NameText(open?.name ?: phoneText("Licences"), MossType.title, c.text) },
                navigationIcon = { Box(Modifier.padding(start = 8.dp)) { RoundButton(MossIcon.ArrowLeft.vector, phoneText("Back"), onClick = back) } },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = Color.Transparent),
            )
        },
    ) { pad ->
        val room = PaddingValues(top = pad.calculateTopPadding() + 8.dp, bottom = pad.calculateBottomPadding() + 28.dp + LocalTabSpace.current)
        val part = open
        if (part == null) LazyColumn(Modifier.fillMaxSize().testTag("licences"), place, room) {
            item { Text(phoneText("The software of others in {0}, with its licences.", appName), Modifier.padding(horizontal = 20.dp, vertical = 8.dp), style = MossType.footnote, color = c.secondary) }
            items(licences?.parts.orEmpty()) { p ->
                Column(Modifier.fillMaxWidth().clickable(role = Role.Button) { open = p }.testTag("licence-row").heightIn(min = 54.dp).padding(horizontal = 20.dp, vertical = 8.dp)) {
                    Text(p.name, style = MossType.body, color = c.text)
                    Text(listOf(p.version, p.licence).filter { it.isNotEmpty() }.joinToString(" · "), style = MossType.footnote, color = c.secondary)
                }
            }
        } else SelectionContainer {
            LazyColumn(Modifier.fillMaxSize().testTag("licence-text"), contentPadding = room) {
                items(licences?.paragraphs(part).orEmpty()) { Text(it, Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp), style = MossType.footnote, color = c.text) }
            }
        }
    }
}
