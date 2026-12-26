package com.waifucave.moss.phone.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.MoveModel
import com.waifucave.moss.phone.vm.away
import kotlinx.coroutines.launch

/** Moves a session or chat to another environment: where to, what goes along, and how it goes. [open] shows a session once it is there. */
@Composable
internal fun MoveSheet(moving: () -> MoveModel, open: (String) -> Unit, close: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    val model = remember { moving() }
    val row = model.row
    LaunchedEffect(model) { model.load() }
    LaunchedEffect(model, model.stand?.underWay == true) { model.follow() }
    val chat = row.chat
    val kind = if (chat) "chat" else "session"
    val to = model.computer
    val s = model.stand
    @Composable fun line(words: String) = Text(words, style = MossType.body, color = c.text)
    @Composable fun quiet(words: String) = Text(words, style = MossType.footnote, color = c.secondary)
    @Composable fun answer(words: String, main: Boolean = false, press: suspend () -> Unit) {
        val go: () -> Unit = { scope.launch { press() } }
        val size = Modifier.fillMaxWidth().heightIn(min = 48.dp)
        if (main) Button(go, size, enabled = !model.busy, colors = ButtonDefaults.buttonColors(containerColor = c.text, contentColor = c.background)) { Text(words) }
        else OutlinedButton(go, size, enabled = !model.busy) { Text(words, color = c.text) }
    }
    fun show(id: String) { close(); open(id) }
    BottomSheet(if (to.isEmpty() || model.isOff) "Move $kind" else "Move to $to", "move-sheet", close) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            when {
                !model.loaded -> CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally), color = c.secondary)
                model.isOff -> {
                    line("${row.computer} is off. A copy has what was said, without the files: they are on ${row.computer} and stay there.")
                    answer("Go on with a copy", main = true) { model.copy()?.let(::show) }
                }
                s == null && model.to == null -> if (model.others.isEmpty()) quiet("There is no other environment to move it to.") else {
                    FadingText(row.title ?: row.untitled, MossType.name, c.text, maxLines = 2)
                    SheetGroup {
                        model.others.forEach { e ->
                            SheetRow(e.name, if (e.away) "Off" else null, false, "move-to-" + e.name, MossIcon.Monitor.vector, enabled = !e.away && !model.busy) { scope.launch { model.pick(e.name) } }
                        }
                    }
                }
                s == null -> if (chat) { if (model.refused != null) answer("Try again", main = true) { model.begin(asks = false) } } else {
                    line("Its agent is asked first what it still needs on $to. Nothing is copied before you say so.")
                    answer("Continue", main = true) { model.begin(asks = true) }
                    answer("Continue without asking") { model.begin(asks = false) }
                }
                else -> when (s.state) {
                    MoveStand.State.packing -> {
                        line(if (chat) "Looking at how large the chat is" else "Getting ready to move to $to")
                        if (s.asking) quiet("Its agent is asked now what it needs.")
                        answer("Stop") { model.stop() }
                    }
                    MoveStand.State.ready -> {
                        line(if (chat) "The whole chat goes to $to, with every file in its folder."
                            else "It will lie on $to in ${MoveStand.placeWords(s.place.orEmpty())}." + if (s.worktree) " That is a worktree of the clone there." else "")
                        if (s.size != null && s.free != null) quiet("${MoveStand.words(s.size)}, of ${MoveStand.words(s.free)} free there")
                        if (model.stays.isNotEmpty()) {
                            val names = model.stays.map { it.trimEnd('/').substringAfterLast('/') }
                            line(if (names.size == 1) "The folder you added, ${names[0]}, stays where it is: the chat can't open it from there."
                                else "The folders you added, ${names.joinToString(", ")}, stay where they are: the chat can't open them from there.")
                        }
                        s.left.forEach { line(it) }
                        if (s.agent == "silent") quiet("Its agent didn't answer, so this list is from the record.")
                        if (!s.note.isNullOrEmpty()) Folded("What its agent says") { quiet(s.note) }
                        Things(s.things, model)
                        if (!chat) quiet("The folder on ${row.computer} stays as it is.")
                        answer("Move to $to", main = true) { model.go() }
                        answer("Cancel") { model.stop(); close() }
                    }
                    MoveStand.State.moving -> {
                        line(when (s.step) { "reading" -> "Reading the folder"; "placing" -> "Putting it in place on $to"; else -> "Copying to $to" })
                        LinearProgressIndicator(progress = { (s.percent ?: if (s.step == "placing") 100 else 0) / 100f }, modifier = Modifier.fillMaxWidth(), color = c.text, trackColor = c.softButton)
                        quiet("If you stop, nothing is left there.")
                        answer("Stop") { model.stop() }
                    }
                    MoveStand.State.waiting -> {
                        line("$to can't be reached. Whether it has the $kind is known when it is back.")
                        if (s.copy != null) answer("Open the copy", main = true) { show(s.copy) } else {
                            quiet("$to may have gone on with it. You can go on with a copy.")
                            answer("Go on with a copy", main = true) { model.copy()?.let(::show) }
                        }
                    }
                    MoveStand.State.done -> {
                        line("It is on $to now.")
                        if (!chat && s.root != null) quiet(MoveStand.placeWords(s.root))
                        answer("Open the $kind", main = true) { show(row.id) }
                    }
                    MoveStand.State.failed, MoveStand.State.stopped -> {
                        line(if (s.state == MoveStand.State.failed) s.why ?: "That didn't work." else "Not moved.")
                        answer("Try again", main = true) { model.begin(asks = !chat) }
                    }
                }
            }
            model.refused?.let { Text(it, style = MossType.footnote, color = c.secondary, modifier = Modifier.testTag("move-refused")) }
        }
    }
}

@Composable
private fun Folded(words: String, content: @Composable () -> Unit) {
    val c = MossTheme.colors
    var open by remember { mutableStateOf(false) }
    Row(Modifier.clickable { open = !open }.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(words, style = MossType.footnote, color = c.secondary)
        Icon((if (open) MossIcon.ChevronDown else MossIcon.ChevronRight).vector, if (open) "Shown" else "Hidden", tint = c.secondary, modifier = Modifier.size(16.dp))
    }
    if (open) content()
}

@Composable
private fun Things(list: List<MoveStand.Thing>, model: MoveModel) {
    if (list.isEmpty()) return
    val c = MossTheme.colors
    @Composable fun rows(of: List<MoveStand.Thing>) = SheetGroup {
        of.forEach { t ->
            val on = t.id in model.taken
            SheetRow(t.name, listOfNotNull(t.says, MoveStand.words(t.size)).joinToString(" · "), on, "move-thing", (if (t.kind == "folder") MossIcon.Folder else MossIcon.File).vector) { model.taken = if (on) model.taken - t.id else model.taken + t.id }
        }
    }
    val (rest, main) = list.partition { it.folded }
    Text("Goes along with the folder", style = MossType.name, color = c.text, modifier = Modifier.semantics { heading() })
    if (main.isNotEmpty()) rows(main)
    if (rest.isNotEmpty()) Folded(if (rest.size == 1) "1 more it only read or named" else "${rest.size} more it only read or named") { rows(rest) }
}
