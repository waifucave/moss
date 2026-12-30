package com.waifucave.moss.phone.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.waifucave.moss.phone.R
import com.waifucave.moss.phone.model.Bot
import com.waifucave.moss.phone.model.BotFaceSpec
import com.waifucave.moss.phone.model.ScreenWork
import com.waifucave.moss.phone.vm.BotScreenModel
import com.waifucave.moss.phone.vm.ComputerInUse
import com.waifucave.moss.phone.vm.ConversationModel

/** A picture of a tall window stands in the middle of a room not much higher than it is wide, or it would fill the page. */
private const val TALLEST = 0.85f

/**
 * The last thing in a conversation while its bot or its coding session uses a computer: what it sees there, with who uses which computer under the picture;
 * before it has looked, that bar alone. A press opens the page where the person takes over. As wide as the chat on a phone; on a tablet as the iPad's.
 */
@Composable
internal fun ComputerCard(name: String, /** The bot's, for its pointer's colour. */ face: BotFaceSpec?, computer: ComputerInUse, looked: Boolean, modifier: Modifier = Modifier, onOpen: () -> Unit) {
    val c = MossTheme.colors
    // Its pictures only while it is in sight: out of it the list lets it go.
    if (looked && inFront()) LaunchedEffect(computer) { computer.look() }
    val words = computer.line(name)
    val doing = computer.now?.takeIf { it.taken == null }?.doing
    val tablet = LocalConfiguration.current.smallestScreenWidthDp >= 600
    Column(modifier.then(if (tablet) Modifier.widthIn(max = 420.dp) else Modifier).fillMaxWidth().clip(BUBBLE_SHAPE).background(c.botBubble).bubbleRim()
        .clickable(role = Role.Button, onClickLabel = phoneText("Open its screen"), onClick = onOpen).testTag("computer-card")
        .semantics(mergeDescendants = true) { contentDescription = if (doing == null) words else "$words: $doing" }) {
        val image = computer.picture?.image
        val shape = computer.shape
        // The card's corners at its foot too; the bar's grey comes up beside them.
        if (image != null && shape != null) Box(Modifier.fillMaxWidth().aspectRatio(maxOf(shape, TALLEST)).clip(BUBBLE_SHAPE).testTag("computer-card-picture"), Alignment.Center) {
            Box(Modifier.aspectRatio(shape, matchHeightConstraintsFirst = shape < TALLEST).clearAndSetSemantics {}) {
                Image(image, null, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
                computer.now?.pointer?.let { BotPointer(Bot(computer.worker.id, name, face = face, mainSession = ""), it) }
            }
            Box(Modifier.matchParentSize().bubbleRim())
        }
        Row(Modifier.fillMaxWidth().padding(start = BubbleSize.horizontal, end = 13.dp, top = 11.dp, bottom = 11.dp).clearAndSetSemantics {}, Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
            // The computer's name is at its end: a long one goes on in the next line.
            Text(words, Modifier.weight(1f), style = MossType.chat, color = c.text)
            // What it works the computer with.
            Image(painterResource(R.drawable.opensky), null, Modifier.size(26.dp))
        }
    }
}

/** The screen a bot or a coding session works on, over the whole page: there the person takes over. */
@Composable
internal fun ComputerScreen(model: ConversationModel, bot: Bot?, onClose: () -> Unit) {
    val source = if (bot != null) ConversationModel.Source.OfBot(bot) else model.source
    // What it showed as it was pressed: the page stays with that computer and that tab, also when Android starts the window again.
    val kept = LocalOpenScreens.current
    val worker = model.computer.worker
    val card = remember(model) {
        kept?.page?.takeIf { it.of == worker.id && it.computer != null }?.let { ScreenWork(worker, it.computer!!, if (it.tab == null) ScreenWork.On.screen else ScreenWork.On.browser, tab = it.tab) }
            ?: model.computer.now
    }
    Stands(kept, model, put = { page = OpenScreens.Page(worker.id, card?.computer, card?.tab) }, gone = { page = null })
    val screen = remember(model) { BotScreenModel(source, model.engine, card?.computer) }
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        // The app's tabs don't stand over it.
        CompositionLocalProvider(LocalTabSpace provides 0.dp) { Box(Modifier.coversFaces()) {
            BotScreenPage(screen.bot, model, model.engine, screen, card) { RoundButton(MossIcon.Close.vector, phoneText("Close"), onClick = onClose) }
        } }
    }
}
