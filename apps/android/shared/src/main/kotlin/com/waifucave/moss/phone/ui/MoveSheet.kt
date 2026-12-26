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
    val kind = if (chat) phoneText("chat") else phoneText("session")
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
    BottomSheet(if (to.isEmpty() || model.isOff) phoneText("Move {0}", kind) else phoneText("Move to {0}", to), "move-sheet", close) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            when {
                !model.loaded -> CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally), color = c.secondary)
                model.isOff -> {
                    line(phoneText("{0} is off. A copy has what was said, without the files: they are on {1} and stay there.", row.computer, row.computer))
                    answer(phoneText("Go on with a copy"), main = true) { model.copy()?.let(::show) }
                }
                s == null && model.to == null -> if (model.others.isEmpty()) quiet(phoneText("There is no other environment to move it to.")) else {
                    FadingText(row.title ?: row.untitled, MossType.name, c.text, maxLines = 2)
                    SheetGroup {
                        model.others.forEach { e ->
                            SheetRow(e.name, if (e.away) phoneText("Off") else null, false, "move-to-" + e.name, MossIcon.Monitor.vector, enabled = !e.away && !model.busy) { scope.launch { model.pick(e.name) } }
                        }
                    }
                }
                s == null -> if (chat) { if (model.refused != null) answer(phoneText("Try again"), main = true) { model.begin(asks = false) } } else {
                    line(phoneText("Its agent is asked first what it still needs on {0}. Nothing is copied before you say so.", to))
                    answer(phoneText("Continue"), main = true) { model.begin(asks = true) }
                    answer(phoneText("Continue without asking")) { model.begin(asks = false) }
                }
                else -> when (s.state) {
                    MoveStand.State.packing -> {
                        line(if (chat) phoneText("Looking at how large the chat is") else phoneText("Getting ready to move to {0}", to))
                        if (s.asking) quiet(phoneText("Its agent is asked now what it needs."))
                        answer(phoneText("Stop")) { model.stop() }
                    }
                    MoveStand.State.ready -> {
                        line(if (chat) phoneText("The whole chat goes to {0}, with every file in its folder.", to)
                            else phoneText("It will lie on {0} in {1}.", to, MoveStand.placeWords(s.place.orEmpty())) + if (s.worktree) phoneText(" That is a worktree of the clone there.") else "")
                        if (s.size != null && s.free != null) quiet(phoneText("{0}, of {1} free there", MoveStand.words(s.size), MoveStand.words(s.free)))
                        if (model.stays.isNotEmpty()) {
                            val names = model.stays.map { it.trimEnd('/').substringAfterLast('/') }
                            line(if (names.size == 1) phoneText("The folder you added, {0}, stays where it is: the chat can't open it from there.", names[0])
                                else phoneText("The folders you added, {0}, stay where they are: the chat can't open them from there.", names.joinToString(", ")))
                        }
                        s.left.forEach { line(it) }
                        if (s.agent == "silent") quiet(phoneText("Its agent didn't answer, so this list is from the record."))
                        if (!s.note.isNullOrEmpty()) Folded(phoneText("What its agent says")) { quiet(s.note) }
                        Things(s.things, model)
                        if (!chat) quiet(phoneText("The folder on {0} stays as it is.", row.computer))
                        answer(phoneText("Move to {0}", to), main = true) { model.go() }
                        answer(phoneText("Cancel")) { model.stop(); close() }
                    }
                    MoveStand.State.moving -> {
                        line(when (s.step) { "reading" -> phoneText("Reading the folder"); "placing" -> phoneText("Putting it in place on {0}", to); else -> phoneText("Copying to {0}", to) })
                        LinearProgressIndicator(progress = { (s.percent ?: if (s.step == "placing") 100 else 0) / 100f }, modifier = Modifier.fillMaxWidth(), color = c.text, trackColor = c.softButton)
                        quiet(phoneText("If you stop, nothing is left there."))
                        answer(phoneText("Stop")) { model.stop() }
                    }
                    MoveStand.State.waiting -> {
                        line(phoneText("{0} can't be reached. Whether it has the {1} is known when it is back.", to, kind))
                        if (s.copy != null) answer(phoneText("Open the copy"), main = true) { show(s.copy) } else {
                            quiet(phoneText("{0} may have gone on with it. You can go on with a copy.", to))
                            answer(phoneText("Go on with a copy"), main = true) { model.copy()?.let(::show) }
                        }
                    }
                    MoveStand.State.done -> {
                        line(phoneText("It is on {0} now.", to))
                        if (!chat && s.root != null) quiet(MoveStand.placeWords(s.root))
                        answer(phoneText("Open the {0}", kind), main = true) { show(row.id) }
                    }
                    MoveStand.State.failed, MoveStand.State.stopped -> {
                        line(if (s.state == MoveStand.State.failed) s.why ?: phoneText("That didn't work.") else phoneText("Not moved."))
                        answer(phoneText("Try again"), main = true) { model.begin(asks = !chat) }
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
        Icon((if (open) MossIcon.ChevronDown else MossIcon.ChevronRight).vector, if (open) phoneText("Shown") else phoneText("Hidden"), tint = c.secondary, modifier = Modifier.size(16.dp))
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
    Text(phoneText("Goes along with the folder"), style = MossType.name, color = c.text, modifier = Modifier.semantics { heading() })
    if (main.isNotEmpty()) rows(main)
    if (rest.isNotEmpty()) Folded(if (rest.size == 1) phoneText("1 more it only read or named") else phoneText("{0} more it only read or named", rest.size)) { rows(rest) }
}
