package com.waifucave.moss.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.AskQuestion
import com.waifucave.moss.phone.model.AskedQuestion
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.model.QuestionAnswer
import com.waifucave.moss.phone.vm.QuestionRun

/** A bot's conversation as its questions stand in it: [given] says what was answered to each, by call id. */
internal class QuestionsRead(val messages: List<ChatMessage>, val given: Map<String, List<QuestionAnswer>>)

/** A bot's question keeps its card, which shows what was picked: that needs no bubble of the person's. Own words are a bubble like any other. */
internal fun readQuestions(all: List<ChatMessage>): QuestionsRead {
    val asked = all.mapNotNull { m -> m.question?.takeIf { !it.closing && it.parts.isNotEmpty() } }.associateBy { it.callId }
    if (all.none { it.question != null }) return QuestionsRead(all, emptyMap())
    val given = HashMap<String, List<QuestionAnswer>>()
    val out = ArrayList<ChatMessage>()
    for (m in all) {
        // A record that only says how a question ended which isn't read here has nothing to draw.
        if (m.role == MessageRole.question && m.question?.parts.isNullOrEmpty()) continue
        val q = m.answersQuestion?.takeIf { m.role == MessageRole.user }?.let(asked::get)
        if (q == null) { out.add(m); continue }
        val answers = m.answers ?: listOf(QuestionAnswer(q.text, m.text))
        given[q.callId] = answers
        val own = answers.firstOrNull { a -> a.answer !in NOT_SAID && q.parts.firstOrNull { it.text == a.question }?.picks(a.answer).isNullOrEmpty() }
        if (own != null) out.add(m.copy(text = own.answer, answersQuestion = null, answersQuestionText = null, answers = null))
    }
    return QuestionsRead(out, given)
}
/** What an answer says when there was none (`QuestionAnswer.shown`). */
private val NOT_SAID = setOf("Skipped", "No answer")

/** A bot's open question, answered in the conversation: it holds neither the bot nor the message box. [answer]: every question has its own now. */
@Composable
internal fun BotQuestion(run: QuestionRun, accent: String?, answer: (Map<String, String>) -> Unit) {
    val c = MossTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        run.question.questions.forEachIndexed { part, q ->
            val ended = part in run.ended
            QuestionBubble(q.text, q.options, q.options.indices.filter { run.draft.isPicked(it, part) }.toSet(), over = run.sending, ended = ended, several = q.multiSelect, accent = accent,
                press = { run.press(it, part)?.let(answer) }) {
                if (q.multiSelect && !ended && !run.sending) Box(Modifier.fillMaxWidth().padding(top = 4.dp), contentAlignment = Alignment.CenterEnd) {
                    Button(onClick = { run.end(part)?.let(answer) }, enabled = run.draft.answer(part).isNotEmpty(), shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = c.inverse, contentColor = c.onInverse, disabledContainerColor = c.inverse.copy(alpha = 0.12f), disabledContentColor = c.quiet)) {
                        Text("Done", style = MossType.chat)
                    }
                }
            }
        }
    }
}

/** A question as it was answered: the card stays, with what was picked. */
@Composable
internal fun AnsweredQuestion(question: AskedQuestion, answers: List<QuestionAnswer>, accent: String?, modifier: Modifier = Modifier) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        question.parts.forEach { part ->
            val picks = part.picks(answers.firstOrNull { it.question == part.text }?.answer)
            QuestionBubble(part.text, part.options.map { AskQuestion.Option(it) }, part.options.indices.filter { part.options[it] in picks }.toSet(), over = true, ended = true, several = false, accent = accent, press = {})
        }
    }
}

private val OPTION = RoundedCornerShape(13.dp)
/** How much of the words' colour lies on the bubble, and how much more under a finger. */
private fun optionFill(dark: Boolean) = if (dark) 0.15f else 0.08f
private const val OPTION_PRESSED = 0.1f

/**
 * One question and its options: a bubble with its words and a row for each option, from where the words begin to where they end. What was
 * picked wears the bot's colour and a check, the rest goes grey. [over]: nothing can be pressed any more; [ended]: it has its answer.
 */
@Composable
private fun QuestionBubble(text: String, options: List<AskQuestion.Option>, picked: Set<Int>, over: Boolean, ended: Boolean, several: Boolean, accent: String?,
    press: (Int) -> Unit, foot: @Composable () -> Unit = {}) {
    val c = MossTheme.colors
    val most = minOf(340.dp, LocalConfiguration.current.screenWidthDp.dp * 0.77f)
    Column(Modifier.widthIn(max = if (options.isEmpty()) LocalConfiguration.current.screenWidthDp.dp * 0.7f else most).then(if (options.isEmpty()) Modifier else Modifier.fillMaxWidth())
        .background(c.botBubble, BUBBLE_SHAPE).padding(horizontal = BubbleSize.horizontal).padding(top = 12.dp, bottom = if (options.isEmpty()) 12.dp else BubbleSize.horizontal).testTag("bot-question"),
        verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(Sealed.visible(text), style = MossType.chat, color = c.text, modifier = Modifier.padding(bottom = if (options.isEmpty()) 0.dp else 6.dp).semantics { heading() })
        options.forEachIndexed { i, option ->
            val on = i in picked
            val touch = remember { MutableInteractionSource() }
            val pressed by touch.collectIsPressedAsState()
            val ground = c.text.copy(alpha = optionFill(c.dark) + if (pressed) OPTION_PRESSED else 0f)
            val chosen = accent?.takeIf { it != CardPalette.NEUTRAL }?.let { CardPalette.readable(CardPalette.bubble(it, c.dark), ground.compositeOver(c.botBubble), c.dark) } ?: c.text
            val ink = if (on) chosen else if (over || ended) c.quiet else c.text
            Row(Modifier.fillMaxWidth().clip(OPTION).background(ground)
                .selectable(on, touch, null, enabled = !over, role = if (several) Role.Checkbox else Role.RadioButton) { press(i) }
                .heightIn(min = 42.dp).padding(horizontal = 15.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(option.label, style = MossType.chat, color = ink)
                    option.preview?.let {
                        Box(Modifier.heightIn(max = 96.dp).verticalScroll(rememberScrollState())) { Text(it, style = MossType.footnote.copy(fontFamily = FontFamily.Monospace), color = ink) }
                    }
                }
                if (on) { Spacer(Modifier.width(10.dp)); Icon(MossIcon.Check.vector, null, tint = chosen, modifier = Modifier.size(20.dp)) }
            }
        }
        foot()
    }
}
