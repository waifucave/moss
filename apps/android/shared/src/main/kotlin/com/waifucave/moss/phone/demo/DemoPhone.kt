package com.waifucave.moss.phone.demo

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*

/** The demo as the roots know it: a sample computer, so nothing is kept on the phone and nothing is told to the system. */
internal class DemoComputer(content: DemoContent) : Sample {
    override val now get() = System.currentTimeMillis()
    override val computerName = content.environment
    override val pinned = emptyList<String>()
    override val bots = emptyList<Bot>()
    override val sessions = emptyList<SessionRow>()
    override val pairCode: String? = null
    override val unpaired = false
    override val sendsOnOpen: String? = null
    override val keptAway = false
}

/** `app`, with the demo's way in on its first screen where phone-release.json offers one. A pairing link that arrives closes the demo. */
@Composable
fun OffersDemo(which: PhoneApp, links: PairingLinkInbox? = null, dark: Boolean = isSystemInDarkTheme(), offered: Boolean = PhoneRelease.demo, app: @Composable () -> Unit) {
    if (!offered) return app()
    val door = remember { DemoDoor() }
    LaunchedEffect(links?.pending) { if (links?.pending != null) door.open = false }
    if (door.open) DemoPhone(which, dark) { door.open = false }
    else CompositionLocalProvider(LocalDemoDoor provides door) { app() }
}

/** The whole app on the demo's engine, under a line that says what it is and leads out. */
@Composable
internal fun DemoPhone(app: PhoneApp, dark: Boolean = isSystemInDarkTheme(), pace: Long = 1_600, leave: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val left by rememberUpdatedState(leave)
    val still = LocalStill.current
    val (engine, launch) = remember {
        val content = DemoContent.read(context)
        DemoEngineClient(content, scope, pace) { left() } to AppLaunch(sample = DemoComputer(content), still = still)
    }
    BackHandler { leave() }
    MossTheme(dark) {
        Column(Modifier.fillMaxSize().background(MossTheme.colors.background)) {
            DemoLine(leave)
            Box(Modifier.weight(1f).consumeWindowInsets(WindowInsets.statusBars)) {
                CompositionLocalProvider(LocalDemoExamples provides remember { DemoExamples() }) {
                    if (app == PhoneApp.moss) MossApp(engine, launch, dark) else MossCodeApp(engine, launch, dark)
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DemoLine(leave: () -> Unit) {
    val c = MossTheme.colors
    Column(Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
        FlowRow(Modifier.fillMaxWidth().padding(horizontal = 20.dp), horizontalArrangement = Arrangement.SpaceBetween, itemVerticalAlignment = Alignment.CenterVertically) {
            Text(phoneText("Demo. Everything here is made up."), Modifier.testTag("demo-line").padding(vertical = 6.dp), style = MossType.footnote, color = c.secondary)
            Box(Modifier.testTag("leave-demo").heightIn(min = 48.dp).clickable(role = Role.Button, onClick = leave), contentAlignment = Alignment.CenterStart) {
                Text(phoneText("Leave the demo"), style = MossType.footnote.copy(fontWeight = FontWeight.SemiBold), color = c.text)
            }
        }
        // (A bot's face stands a little higher than the page it is on.)
        Spacer(Modifier.height(8.dp))
    }
}
