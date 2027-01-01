package com.waifucave.moss.phone.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.vm.SettingsModel
import kotlinx.coroutines.launch
import java.util.UUID

internal enum class ShardMood { Idle, Thinking, Working, Done, Asleep }

private val swatches = listOf("Gold" to "#E5A72E", "Rose" to "#E76F81", "Mint" to "#59B98C",
    "Ember" to "#DF8353", "Orchid" to "#BD78BE", "Lime" to "#A5BB4E")

internal fun shardHistory(draft: ShardDesign, recent: List<ShardDesign>, next: ShardDesign) =
    (listOf(draft) + recent.filter { it.seed != next.seed && it.seed != draft.seed }).take(5)

@Composable
internal fun ShardCreator(model: SettingsModel, close: () -> Unit) {
    val scope = rememberCoroutineScope()
    val c = MossTheme.colors
    val current = remember(model.shardText) { readShard(model.shardText) }
    var initial by remember { mutableStateOf(current) }
    var draft by remember { mutableStateOf(current) }
    var recent by remember { mutableStateOf(emptyList<ShardDesign>()) }
    var mood by remember { mutableStateOf(ShardMood.Idle) }
    var menu by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val dirty = draft != initial
    val conflict = dirty && current != initial
    val enabled = model.loadedSettings && !saving
    fun reset() { draft = current; initial = current; failed = false; recent = emptyList() }
    fun choose(next: ShardDesign) {
        recent = shardHistory(draft, recent, next)
        draft = next
        failed = false
    }
    LaunchedEffect(current, saving) { if (!dirty && !saving) reset() }
    BackHandler { if (!saving) close() }
    Scaffold(containerColor = c.background, topBar = {
        CenterAlignedTopAppBar(title = { Text(phoneText("Shard"), style = MossType.title) },
            colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = c.background),
            navigationIcon = { TextButton(enabled = !saving, onClick = close) { Text(phoneText("Cancel")) } },
            actions = {
                TextButton(modifier = Modifier.testTag("shard-save"), enabled = enabled && (!dirty || (model.canSaveShard && !conflict)), onClick = {
                    if (!dirty) close() else {
                        saving = true
                        scope.launch {
                            val accepted = model.saveShard(draft, initial)
                            saving = false
                            if (accepted) close() else failed = true
                        }
                    }
                }) { Text(if (dirty) phoneText("Save") else phoneText("Done")) }
            })
    }) { pad ->
        Column(Modifier.fillMaxSize().padding(pad).testTag("shard-creator").verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            val pieces = remember(draft) { draft.pieces ?: ShardGeometry(draft.seed, "full", draft).parts.size }
            CompositionLocalProvider(LocalShard provides draft) {
                Box(Modifier.fillMaxWidth().height(146.dp).testTag("shard-preview").semantics {
                    contentDescription = phoneText("Your shard")
                    stateDescription = phoneText("{0}, {1} pieces, {2}", draft.actualShape(), pieces, mood.name)
                }, contentAlignment = Alignment.Center) {
                    key(mood, draft) { PersonalShard(null, 116.dp, working = mood == ShardMood.Working, preview = mood) }
                }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceEvenly) {
                    Box {
                        TextButton(onClick = { menu = true }, modifier = Modifier.testTag("shard-mood")) {
                            Text(phoneText(mood.name))
                            Icon(MossIcon.ChevronDown.vector, phoneText("Mood"))
                        }
                        DropdownMenu(menu, { menu = false }) {
                            ShardMood.entries.forEach { state ->
                                DropdownMenuItem({ Text(phoneText(state.name)) }, { menu = false; mood = state },
                                    trailingIcon = { if (mood == state) Icon(MossIcon.Check.vector, null) })
                            }
                        }
                    }
                    OutlinedButton(enabled = enabled, onClick = { choose(ShardDesign(UUID.randomUUID().toString())) },
                        modifier = Modifier.testTag("shard-shuffle")) { Icon(MossIcon.Shuffle.vector, null); Spacer(Modifier.width(6.dp)); Text(phoneText("Shuffle")) }
                }
                when {
                    !model.loadedSettings || saving -> LinearProgressIndicator(Modifier.fillMaxWidth())
                    !model.canSaveShard -> Text(phoneText("Connect to an environment that allows shard changes."), color = c.secondary)
                    conflict -> OutlinedButton(onClick = { reset() }) { Text(phoneText("Load the newer shard")) }
                    failed -> Text(model.shardRefusal ?: phoneText("Couldn’t save the shard. Try again."), color = c.destructive, modifier = Modifier.testTag("shard-error"))
                }
                CompositionLocalProvider(LocalStill provides true) {
                    if (recent.isNotEmpty()) Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        recent.forEachIndexed { index, prior ->
                            CompositionLocalProvider(LocalShard provides prior) {
                                FilledTonalIconButton(enabled = enabled, onClick = { choose(prior) },
                                    modifier = Modifier.semantics { contentDescription = phoneText("Restore design {0}", index + 1) }) {
                                    PersonalShard(null, 30.dp)
                                }
                            }
                        }
                    }
                    Text(phoneText("Shape"), style = MossType.name)
                    val scale = LocalDensity.current.fontScale.coerceAtLeast(1f)
                    BoxWithConstraints(Modifier.fillMaxWidth().selectableGroup()) {
                        val count = (maxWidth.value / (96 * scale)).toInt().coerceIn(1, 3)
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            shapeNames.chunked(count).forEach { shapes ->
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    shapes.forEach { shape ->
                                        val active = shape == draft.actualShape()
                                        val outline = RoundedCornerShape(16.dp)
                                        Column(Modifier.weight(1f).clip(outline).background(c.softButton)
                                            .then(if (active) Modifier.border(1.5.dp, c.text, outline) else Modifier)
                                            .testTag("shard-shape-" + shape).selectable(active, enabled, Role.RadioButton) { draft = draft.copy(shape = shape) }
                                            .padding(vertical = 10.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                                            CompositionLocalProvider(LocalShard provides draft.copy(shape = shape)) { PersonalShard(null, 32.dp) }
                                            Text(phoneText(shape.replaceFirstChar { it.uppercase() }), style = MossType.footnote)
                                        }
                                    }
                                }
                            }
                        }
                    }
                    Text(phoneText("Pieces"), style = MossType.name)
                    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().testTag("shard-pieces")) {
                        for (n in 3..5) SegmentedButton(selected = n == pieces, enabled = enabled,
                            shape = SegmentedButtonDefaults.itemShape(n - 3, 3), onClick = { draft = draft.copy(pieces = n) }) { Text(n.toString()) }
                    }
                    Text(phoneText("Seam colour"), style = MossType.name)
                    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).selectableGroup(), horizontalArrangement = Arrangement.SpaceEvenly) {
                        swatches.forEach { (name, value) ->
                            val active = draft.seam.equals(value, true)
                            Box(Modifier.size(48.dp).clip(CircleShape).testTag("shard-seam-" + name.lowercase())
                                .selectable(active, enabled, Role.RadioButton) { draft = draft.copy(seam = value) }
                                .semantics { contentDescription = phoneText(name) }, contentAlignment = Alignment.Center) {
                                Box(Modifier.size(34.dp).background(hex(value), CircleShape))
                                if (active) Icon(MossIcon.Check.vector, null, tint = androidx.compose.ui.graphics.Color.Black)
                            }
                        }
                    }
                    Text(phoneText("Preview in the app"), style = MossType.name)
                    for (dark in listOf(false, true)) MossTheme(dark) {
                        val palette = MossTheme.colors
                        Column(Modifier.fillMaxWidth().background(palette.background, RoundedCornerShape(18.dp))
                            .border(1.dp, palette.stroke, RoundedCornerShape(18.dp)).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            Text(if (dark) phoneText("Dark") else phoneText("Light"), color = palette.text, style = MossType.name)
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                PersonalShard(null, 48.dp)
                                Text(phoneText("New session"), color = palette.text)
                            }
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                PersonalShard(null, 28.dp)
                                Text(phoneText("Shard"), color = palette.text, modifier = Modifier.weight(1f))
                                Box(Modifier.size(10.dp).background(codeAccent(), CircleShape))
                                Text(phoneText("Working"), style = MossType.footnote, color = palette.secondary)
                            }
                        }
                    }
                }
            }
        }
    }
}
