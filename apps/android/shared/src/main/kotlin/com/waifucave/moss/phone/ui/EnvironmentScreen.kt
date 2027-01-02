package com.waifucave.moss.phone.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.PairedComputer
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.vm.EnvironmentScreenModel
import com.waifucave.moss.phone.vm.PairingModel
import kotlinx.coroutines.launch

/** Opens an environment's screen over the app; `null` asks which one, when there are several. */
val LocalOpenEnvironmentScreen = staticCompositionLocalOf<((String?) -> Unit)?> { null }

/** The row that opens an environment's screen: first under the environment in MOSS Code, first in MOSS's Files. */
@Composable
internal fun EnvironmentScreenRow(name: String? = null) {
    val open = LocalOpenEnvironmentScreen.current ?: return
    val c = MossTheme.colors
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(role = Role.Button) { open(name) }.testTag("environment-screen")
            .semantics { if (name != null) contentDescription = phoneText("{0}'s screen", name) },
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(MossIcon.Monitor.vector, null, tint = c.text)
        Text(phoneText("Screen"), style = MossType.name, color = c.text)
    }
}

/** Holds an environment's screen over the app's own pages. `shown` is the app's, above what is drawn anew when the phone switches hosts: it stays through the switch. */
@Composable
internal fun EnvironmentScreenHost(shown: MutableState<EnvironmentScreenModel?>, client: EngineClient, app: PhoneApp, appName: String, sampleCode: String?, switched: (PairedComputer) -> Unit, kept: OpenScreens? = null, content: @Composable () -> Unit) {
    val now by rememberUpdatedState(switched)
    var open by shown
    val show: (String?) -> Unit = { name -> open = EnvironmentScreenModel(name, client, app) { now(it) } }
    // It stood open as Android let go of the window.
    remember(kept) { kept?.environment?.let { if (open == null) show(it.ifEmpty { null }) } }
    open?.let { one -> Stands(kept, one.name, put = { environment = one.name.orEmpty() }, gone = { environment = null }) }
    CompositionLocalProvider(LocalOpenEnvironmentScreen provides show, LocalOpenScreens provides kept) {
        Box(Modifier.fillMaxSize()) {
            // What lies under it is neither read out nor touched meanwhile, and is there again when it closes.
            Box(if (open == null) Modifier.fillMaxSize() else Modifier.fillMaxSize().clearAndSetSemantics {}) { content() }
            open?.let {
                if (LocalDemoExamples.current != null) DemoConnection({ open = null })
                else EnvironmentScreenPage(it, client, app, appName, sampleCode) { open = null }
            }
        }
    }
}

@Composable
private fun EnvironmentScreenPage(model: EnvironmentScreenModel, client: EngineClient, app: PhoneApp, appName: String, sampleCode: String?, onDone: () -> Unit) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    var pairing by remember(model) { mutableStateOf<PairingModel?>(null) }
    LaunchedEffect(model) { model.start() }
    // An attached keyboard's keys are the environment's, not the hidden app's.
    Shortcuts("", emptyList(), covers = true)
    BackHandler { if (pairing != null) pairing = null else onDone() }
    Box(Modifier.fillMaxSize().background(c.background).pointerInput(Unit) { awaitPointerEventScope { while (true) awaitPointerEvent() } }) {
        val pair = pairing
        val name = model.name.orEmpty()
        when {
            pair != null -> PairingScreen(pair, appName, sampleCode = sampleCode, onCancel = { pairing = null }) { added -> pairing = null; model.paired(added) }
            model.step is EnvironmentScreenModel.Step.Displays -> ScreenFlow(client, name, on = (model.step as EnvironmentScreenModel.Step.Displays).on, onDone = onDone)
            else -> Column(Modifier.fillMaxSize().systemBarsPadding()) {
                ScreenHeader(if (model.step is EnvironmentScreenModel.Step.Choosing) phoneText("Screen") else name, onDone)
                Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) { when (val step = model.step) {
                    is EnvironmentScreenModel.Step.Choosing -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp)) {
                        step.names.forEach { one ->
                            Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(role = Role.Button) { scope.launch { model.pick(one) } }.testTag("environment-screen-$one"),
                                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                Icon(MossIcon.Monitor.vector, null, tint = c.text)
                                NameText(one, MossType.name, c.text)
                            }
                        }
                    }
                    EnvironmentScreenModel.Step.Unpaired -> ScreenNotHad(phoneText("This phone isn't paired with {0} yet.", name), phoneText("Pair with {0}", name), "environment-screen-pair") { pairing = PairingModel(client, app) }
                    is EnvironmentScreenModel.Step.Refused -> ScreenNotHad(step.words, phoneText("Try again"), "environment-screen-retry") { scope.launch { model.retry() } }
                    EnvironmentScreenModel.Step.Failed -> ScreenNotHad(if (name.isEmpty()) phoneText("No environment can be reached right now.") else phoneText("{0} can't be reached right now.", name), phoneText("Try again"), "environment-screen-retry") {
                        scope.launch { model.retry() }
                    }
                    else -> Connecting(compact = true, loading = phoneText("Opening the screen"), retry = { model.start() })
                } }
            }
        }
    }
}
