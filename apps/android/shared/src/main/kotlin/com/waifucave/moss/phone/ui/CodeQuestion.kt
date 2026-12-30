package com.waifucave.moss.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.AskQuestion
import com.waifucave.moss.phone.vm.CodeQuestionRun
import kotlinx.coroutines.launch

/**
 * A coding agent's question, as on the iPhone (`CodeQuestionView`) and in MOSS Code on the desktop: one question at a time, its options as rows
 * with a letter (or a box where several may be chosen) and a last row for the person's own words. A press on an option answers that question;
 * the last answer sends them all. It stands in the message box's place: the agent waits for it. MOSS's bots have a card of their own ([BotQuestion]).
 */
@Composable
fun CodeQuestion(
    question: AskQuestion,
    /** Answers the call drawn (its `callId`), every question at once, each keyed by its text. */
    onSubmit: suspend (callId: String, answers: Map<String, String>) -> Boolean,
    /** Skips it; `null` where its environment takes no skip. */
    onSkip: (suspend (callId: String) -> Boolean)? = null,
    // A new call is a new run: nothing picked for one is ever shown, or sent, for another. The conversation gives the one it keeps while the question waits.
    run: CodeQuestionRun = remember(question.callId) { CodeQuestionRun(question) },
) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    fun send(act: suspend () -> Boolean) { if (!run.sending) { run.sending = true; scope.launch { try { act() } finally { run.sending = false } } } }
    fun answer(all: Map<String, String>?) { if (all != null) send { onSubmit(question.callId, all) } }
    // An answer's letter chooses it, while nobody writes one of their own.
    if (!run.sending && !run.writing) Shortcuts(phoneText("Answers"), run.part.options.take(26).mapIndexed { i, o -> PhoneKey(o.label, android.view.KeyEvent.KEYCODE_A + i, 0) { answer(run.choose(i)) } })
    val shape = RoundedCornerShape(28.dp)
    Column(
        Modifier.padding(start = 12.dp, end = 12.dp, bottom = 12.dp).fillMaxWidth()
            .shadow(6.dp, shape, ambientColor = c.text.copy(alpha = 0.25f), spotColor = c.text.copy(alpha = 0.25f))
            .background(c.softButton, shape).border(0.5.dp, c.stroke, shape).padding(start = 6.dp, end = 6.dp, top = 12.dp, bottom = 6.dp).testTag("code-question"),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        key(run.at) {
            val part = run.part
            Column(Modifier.weight(1f, fill = false).heightIn(max = 460.dp).verticalScroll(rememberScrollState())) {
                Text(Sealed.visible(part.text), style = MossType.body, color = c.text,
                    modifier = Modifier.padding(start = 12.dp, end = 12.dp, top = 4.dp, bottom = 8.dp).semantics { heading() })
                part.options.forEachIndexed { i, o -> OptionRow(o, i, on = run.draft.isPicked(i, run.at), several = part.multiSelect, enabled = !run.sending) { answer(run.choose(i)) } }
                OwnRow(run) { answer(it) }
            }
        }
        Foot(run, onSkip?.let { skip -> { send { skip(question.callId) } } }) { answer(run.goOn()) }
    }
}

private val ROW = RoundedCornerShape(18.dp)

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun OptionRow(o: AskQuestion.Option, i: Int, on: Boolean, several: Boolean, enabled: Boolean, press: () -> Unit) {
    val c = MossTheme.colors
    val (name, taken) = CodeQuestionRun.recommended(o.label)
    Row(
        Modifier.fillMaxWidth().clip(ROW).background(c.text.copy(alpha = if (on) 0.07f else 0f))
            .selectable(selected = on, enabled = enabled, role = if (several) Role.Checkbox else Role.RadioButton, onClick = press)
            .heightIn(min = 48.dp).padding(horizontal = 10.dp, vertical = 8.dp).testTag("code-option-$i"),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Mark(i, on, several)
        Column(Modifier.weight(1f).padding(top = 4.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(name, style = MossType.body, color = c.text)
                if (taken) Text(phoneText("Recommended"), style = MossType.caption, color = c.quiet,
                    modifier = Modifier.background(c.text.copy(alpha = 0.08f), CircleShape).padding(horizontal = 8.dp, vertical = 2.dp))
            }
            o.detail?.let { Text(it, style = MossType.footnote, color = c.quiet) }
            o.preview?.let {
                Box(Modifier.padding(top = 4.dp).fillMaxWidth().background(c.background, RoundedCornerShape(8.dp)).heightIn(max = 96.dp).verticalScroll(rememberScrollState()).padding(8.dp)) {
                    Text(it, style = MossType.footnote.copy(fontFamily = FontFamily.Monospace), color = c.text)
                }
            }
        }
    }
}

/** The last row: the person's own words. */
@Composable
private fun OwnRow(run: CodeQuestionRun, answer: (Map<String, String>?) -> Unit) {
    val c = MossTheme.colors
    val part = run.part
    val has = run.own.isNotBlank()
    val field = remember { FocusRequester() }
    var writing by remember { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth().clip(ROW).background(c.text.copy(alpha = if (writing || has) 0.07f else 0f))
            .clickable(enabled = !run.sending) { field.requestFocus() }
            .heightIn(min = 48.dp).padding(horizontal = 10.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Bottom,
    ) {
        Mark(part.options.size, has, part.multiSelect)
        Box(Modifier.weight(1f).padding(vertical = 4.dp)) {
            if (run.own.isEmpty()) Text(if (part.options.isEmpty()) phoneText("Type your answer") else phoneText("Something else"), style = MossType.body, color = c.quiet)
            BasicTextField(run.own, { answer(run.write(it)) }, enabled = !run.sending, textStyle = MossType.body.copy(color = c.text), cursorBrush = SolidColor(c.text), maxLines = 4,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send), keyboardActions = KeyboardActions(onSend = { answer(run.goOn()) }),
                modifier = Modifier.fillMaxWidth().focusRequester(field).onFocusChanged { writing = it.isFocused; run.writing = it.isFocused }
                    .semantics { contentDescription = phoneText("Answer with your own words") }.testTag("code-own"))
        }
        if (has && !part.multiSelect) {
            Box(Modifier.size(30.dp).clip(CircleShape).background(c.inverse).clickable(enabled = !run.sending, role = Role.Button) { answer(run.goOn()) }
                .semantics { contentDescription = if (run.othersAnswered) phoneText("Send answer") else phoneText("Next") }.testTag("code-send"), contentAlignment = Alignment.Center) {
                Icon(MossIcon.ArrowUp.vector, null, tint = c.onInverse, modifier = Modifier.size(17.dp))
            }
        }
    }
}

/** A letter, or a box to tick where several may be chosen. */
@Composable
private fun Mark(i: Int, on: Boolean, several: Boolean) {
    val c = MossTheme.colors
    if (several) Box(Modifier.size(30.dp).clearAndSetSemantics { }, contentAlignment = Alignment.Center) {
        Box(Modifier.size(20.dp).background(if (on) c.text else Color.Transparent, RoundedCornerShape(6.dp)).border(1.dp, if (on) c.text else c.quiet, RoundedCornerShape(6.dp)), contentAlignment = Alignment.Center) {
            if (on) Icon(MossIcon.Check.vector, null, tint = c.background, modifier = Modifier.size(15.dp))
        }
    } else Box(Modifier.size(30.dp).background(c.text.copy(alpha = 0.08f), RoundedCornerShape(9.dp)).clearAndSetSemantics { }, contentAlignment = Alignment.Center) {
        Text(CodeQuestionRun.letter(i), style = MossType.line, color = c.quiet)
    }
}

/** Which question of how many, how many are chosen, Skip, and the button of a question that takes several. */
@Composable
private fun Foot(run: CodeQuestionRun, skip: (() -> Unit)?, goOn: () -> Unit) {
    val c = MossTheme.colors
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(start = if (run.all > 1) 0.dp else 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        if (run.all > 1) {
            Arrow(MossIcon.ChevronLeft, phoneText("Previous question"), run.at > 0) { run.turn(run.at - 1) }
            Text(phoneText("{0} of {1}", run.at + 1, run.all), style = MossType.line, color = c.quiet, modifier = Modifier.semantics { contentDescription = phoneText("Question {0} of {1}", run.at + 1, run.all) })
            Arrow(MossIcon.ChevronRight, phoneText("Next question"), run.at < run.all - 1) { run.turn(run.at + 1) }
        }
        if (run.part.multiSelect) {
            val count = (run.draft.picked[run.at]?.size ?: 0) + if (run.own.isNotBlank()) 1 else 0
            FadingText(phoneText("{0} selected", count), style = MossType.line, color = c.quiet, maxLines = 1, modifier = Modifier.padding(start = if (run.all > 1) 4.dp else 12.dp).weight(1f))
        } else Spacer(Modifier.weight(1f))
        if (skip != null) Box(Modifier.clip(CircleShape).clickable(enabled = !run.sending, role = Role.Button, onClick = skip).heightIn(min = 48.dp).padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
            Text(phoneText("Skip"), style = MossType.body, color = c.text)
        }
        if (run.part.multiSelect) {
            val ready = run.isAnswered(run.at)
            Box(Modifier.padding(end = 4.dp).clip(CircleShape).background(if (ready) c.inverse else c.text.copy(alpha = 0.08f))
                .clickable(enabled = ready && !run.sending, role = Role.Button, onClick = goOn).heightIn(min = 38.dp).padding(horizontal = 18.dp), contentAlignment = Alignment.Center) {
                Text(if (!run.othersAnswered) phoneText("Next") else if (run.all > 1) phoneText("Send all") else phoneText("Send"), style = MossType.body, fontWeight = FontWeight.SemiBold, color = if (ready) c.onInverse else c.quiet)
            }
        }
    }
}

@Composable
private fun Arrow(icon: MossIcon, name: String, on: Boolean, press: () -> Unit) {
    val c = MossTheme.colors
    Box(Modifier.size(width = 40.dp, height = 48.dp).clip(CircleShape).clickable(enabled = on, role = Role.Button, onClick = press).semantics { contentDescription = name }, contentAlignment = Alignment.Center) {
        Icon(icon.vector, null, tint = if (on) c.text else c.quiet, modifier = Modifier.size(18.dp).alpha(if (on) 1f else 0.5f))
    }
}
