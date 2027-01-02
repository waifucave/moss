package com.waifucave.moss.phone.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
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
import com.waifucave.moss.phone.vm.Uptime

/** A picture of a tall window stands in the middle of a room not much higher than it is wide, or it would fill the page. */
private const val TALLEST = 0.85f

/**
 * The computer a bot or a coding session uses now, for its thinking bubble: the bubble closes round the screen once there is a picture of it, and a press opens
 * the page where the person takes over.
 */
internal class ScreenInBubble(/** Whose it is: a bot's name, or a coding session's agent. */ val name: String, /** The bot's, for its pointer's colour. */ val face: BotFaceSpec?,
    val computer: ComputerInUse, val open: () -> Unit) {
    /** There is a picture to close round; before that the bubble stands alone. */
    val looked: Boolean get() = computer.shape != null
    /** Somebody has control: the bot waits, and the line says who. */
    val held: String? get() = if (computer.held) computer.line(name) else null
    /** How the bubble is read while the computer is used: who uses which, and what it does there, or its step where it didn't say; or who has control. */
    fun says(step: String): String = held ?: "${computer.line(name)}: ${computer.now?.doing ?: step}"
}

/**
 * The ground of a thinking bubble round its [line]. While the computer is used the bubble closes round the screen too: the line stays on top, with OpenSky's logo
 * at its right, the picture stands under it, and a rim goes round both. Without a picture the line has the bubble's own ground (`line(false)`), and no rim. As wide
 * as the chat on a phone; on a tablet as the iPad's.
 */
@Composable
internal fun AroundScreen(screen: ScreenInBubble?, modifier: Modifier = Modifier, /** Its step, as it is read. */ said: String, line: @Composable (round: Boolean) -> Unit) {
    val c = MossTheme.colors
    val round = screen?.looked == true
    val tablet = LocalConfiguration.current.smallestScreenWidthDp >= 600
    val moves = !LocalStill.current && !animationsOff()
    // It is laid out as large as it gets, and drawn on its way there from the bubble it was.
    var small by remember { mutableStateOf(Size.Zero) }
    val grown = remember { mutableFloatStateOf(if (round) 1f else 0f) }
    LaunchedEffect(round, moves) {
        if (!round) { grown.floatValue = 0f; return@LaunchedEffect }
        if (moves && small != Size.Zero && grown.floatValue < 1f) {
            val began = Uptime.now()
            while (true) {
                val t = Uptime.now() - began
                if (t >= WrittenStep.CHANGE) break
                grown.floatValue = WrittenStep.at(t)
                withFrameNanos { }
            }
        }
        grown.floatValue = 1f
    }
    val rim = rimColour()
    val ground = remember { Path() }
    val card = if (!round) Modifier.onSizeChanged { small = Size(it.width.toFloat(), it.height.toFloat()) }
        else (if (tablet) Modifier.widthIn(max = 420.dp) else Modifier).fillMaxWidth().drawWithContent {
            val at = if (small == Size.Zero || !moves) 1f else grown.floatValue
            ground.rewind()
            ground.addRoundRect(RoundRect(Rect(0f, 0f, small.width + (size.width - small.width) * at, small.height + (size.height - small.height) * at), CornerRadius(BUBBLE_RADIUS.toPx())))
            drawPath(ground, c.botBubble)
            clipPath(ground) { this@drawWithContent.drawContent() }
            drawRim(ground, rim.copy(alpha = rim.alpha * at))
        }
    val press = if (screen == null) Modifier else Modifier.testTag("computer-card").semantics(mergeDescendants = true) {
        contentDescription = screen.says(said)
        liveRegion = LiveRegionMode.Polite
    }.then(if (round) Modifier.clip(BUBBLE_SHAPE).clickable(role = Role.Button, onClickLabel = phoneText("Open its screen"), onClick = screen.open)
        // (The plain bubble is drawn past its own edge while its words change: nothing is cut there.)
        else Modifier.clickable(null, null, role = Role.Button, onClickLabel = phoneText("Open its screen"), onClick = screen.open))
    Column(modifier.then(card).then(press)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(if (round) Modifier.weight(1f) else Modifier) { line(round) }
            // What it works the computer with. The line stays as high as the bubble was.
            if (round) Image(painterResource(R.drawable.opensky), null, Modifier.padding(end = 13.dp).size(26.dp).graphicsLayer { alpha = grown.floatValue })
        }
        if (round) ScreenPicture(screen!!)
    }
}

/** How the bubble's line is read: by itself, or while the computer is used with the button it is in. */
internal fun Modifier.readsAsTurn(words: String, screen: ScreenInBubble?): Modifier =
    if (screen != null) clearAndSetSemantics { testTag = "thinking-bubble" }
    else testTag("thinking-bubble").semantics {
        contentDescription = words
        liveRegion = LiveRegionMode.Polite
    }

/** The newest picture, from edge to edge with the card's corners; the line's grey comes down beside the upper ones. */
@Composable
private fun ScreenPicture(screen: ScreenInBubble) {
    val computer = screen.computer
    val image = computer.picture?.image ?: return
    val shape = computer.shape ?: return
    Box(Modifier.fillMaxWidth().aspectRatio(maxOf(shape, TALLEST)).clip(BUBBLE_SHAPE).testTag("computer-card-picture"), Alignment.Center) {
        Box(Modifier.aspectRatio(shape, matchHeightConstraintsFirst = shape < TALLEST).clearAndSetSemantics {}) {
            Image(image, null, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
            computer.now?.pointer?.let { BotPointer(Bot(computer.worker.id, screen.name, face = screen.face, mainSession = ""), it) }
        }
        Box(Modifier.matchParentSize().bubbleRim())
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
        CompositionLocalProvider(LocalTabSpace provides 0.dp, LocalTabRest provides 0.dp) { Box(Modifier.coversFaces()) {
            BotScreenPage(screen.bot, model, model.engine, screen, card) { RoundButton(MossIcon.Close.vector, phoneText("Close"), onClick = onClose) }
        } }
    }
}
