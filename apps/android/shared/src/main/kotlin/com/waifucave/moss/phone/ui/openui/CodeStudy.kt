package com.waifucave.moss.phone.ui.openui

import com.waifucave.moss.phone.ui.phoneText

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.openui.annotations.OpenUIComponent
import com.openui.annotations.OpenUIName
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.MossType

@OpenUIName("Quiz")
@OpenUIComponent
@Composable
fun CwQuiz(questions: List<CwQuestion>) {
    var index by remember { mutableIntStateOf(0) }
    var picked by remember(index) { mutableIntStateOf(-1) }
    val scores = remember { mutableStateListOf<Boolean>() }
    val live = LocalVisualBlock.current.live
    CodeGroup {
        val q = questions.getOrNull(index)
        if (q == null) {
            Text(phoneText("{0} of {1} correct", scores.count { it }, questions.size))
            TextButton(onClick = { index = 0; scores.clear() }, enabled = !live) { Text(phoneText("Restart")) }
        } else {
            val graded = index in scores.indices
            Text("${index + 1}. ${q.prompt}", style = MossType.title)
            q.choices.forEachIndexed { i, label ->
                FilterChip(selected = picked == i, onClick = { picked = i }, enabled = !live && !graded, label = { Text(label) })
            }
            q.hint?.let { key(index) { CwHelp("Hint", it) } }
            when {
                q.answer !in q.choices -> Text(phoneText("Answer unavailable"))
                graded -> {
                    Text(if (scores[index]) phoneText("Correct") else phoneText("Answer · {0}", q.answer), style = MossType.title)
                    q.explanation?.let { Text(it) }
                    OutlinedButton(onClick = { index++ }, enabled = !live) { Text(if (index == questions.lastIndex) phoneText("Finish") else phoneText("Next question")) }
                }
                else -> Button(enabled = picked in q.choices.indices && !live, onClick = {
                    if (index == scores.size) scores.add(q.choices.getOrNull(picked) == q.answer)
                }) { Text(phoneText("Check answer")) }
            }
        }
    }
}

@OpenUIName("Deck")
@OpenUIComponent
@Composable
fun CwDeck(cards: List<CwFlashcard>) {
    var queue by remember(cards) { mutableStateOf(cards.indices.toList()) }
    var flipped by remember { mutableStateOf(false) }
    val live = LocalVisualBlock.current.live
    CodeGroup {
        val i = queue.firstOrNull()
        if (i == null) {
            Text(phoneText("Review complete"))
            TextButton(onClick = { queue = cards.indices.toList(); flipped = false }, enabled = !live) { Text(phoneText("Restart")) }
        } else {
            Text(phoneText("{0} remaining", queue.size), style = MossType.footnote)
            Text(cards[i].front, style = MossType.title)
            if (flipped) {
                Text(cards[i].back)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = { queue = queue.drop(1) + i; flipped = false }, enabled = !live) { Text(phoneText("Review again")) }
                    FilledTonalButton(onClick = { queue = queue.drop(1); flipped = false }, enabled = !live) { Text(phoneText("Got it")) }
                }
            } else OutlinedButton(onClick = { flipped = true }, enabled = !live) { Text(phoneText("Show answer")) }
        }
    }
}

@OpenUIName("Flow")
@OpenUIComponent
@Composable
fun CwFlow(steps: List<CwStep>) {
    var picked by remember { mutableIntStateOf(0) }
    val live = LocalVisualBlock.current.live
    CodeGroup {
        steps.forEachIndexed { i, step ->
            if (i > 0) HorizontalDivider(color = MossTheme.colors.stroke)
            FilterChip(picked == i, onClick = { picked = i }, enabled = !live, label = { Text(step.title) })
            if (picked == i) Text(step.detail)
            val next = step.next ?: listOfNotNull(steps.getOrNull(i+1)?.title)
            if (next.isEmpty()) Text(phoneText("End"), style = MossType.footnote)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for (title in next) {
                    val destination = steps.indexOfFirst { it.title == title }
                    OutlinedButton(onClick = { picked = destination }, enabled = !live && destination >= 0) { Text("→ $title") }
                }
            }
        }
    }
}
