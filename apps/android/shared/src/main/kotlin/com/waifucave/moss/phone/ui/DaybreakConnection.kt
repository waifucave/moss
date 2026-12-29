package com.waifucave.moss.phone.ui

import android.graphics.drawable.ColorDrawable
import android.content.res.Configuration
import androidx.compose.ui.platform.LocalConfiguration
import androidx.activity.enableEdgeToEdge
import androidx.activity.ComponentActivity
import android.net.ConnectivityManager
import android.net.Network
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.PairingModel
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first

internal data class Destination(val app: PhoneApp, val client: EngineClient, val host: PairedComputer?,
                                val sample: Sample?, val change: (PairedComputer) -> Unit)
internal val LocalDestination = compositionLocalOf<Destination?> { null }

// Gate only an empty shell. The app keeps its draft, cards and conversation during later reconnects.
@Composable
internal fun DaybreakHost(dark: Boolean, destination: Destination, content: @Composable () -> Unit) {
    // The activity stays when the phone turns dark or light: the system bars' own marks follow here.
    val window = LocalContext.current as? ComponentActivity
    val mode = LocalConfiguration.current.uiMode
    LaunchedEffect(window, mode) {
        window?.enableEdgeToEdge()
        // And the window's own ground, which shows while a turned phone has not drawn yet: the theme gave it once, at the start.
        val dark = mode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        window?.window?.setBackgroundDrawable(ColorDrawable(if (dark) android.graphics.Color.BLACK else android.graphics.Color.WHITE))
    }
    MossTheme(dark) {
        CompositionLocalProvider(LocalDestination provides destination) { StartCover(destination.app) {
            val host = destination.host
            if (host == null || destination.sample != null) {
                StartLink(host?.id, host != null)
                ZoomsFiles(content)
                return@StartCover
            }
            val client = destination.client
            var entered by remember(host.id) { mutableStateOf(false) }
            var missing by remember(host.id) { mutableStateOf(false) }
            var attempt by remember(host.id) { mutableIntStateOf(0) }
            LaunchedEffect(host.id, attempt) {
                // Subscribe first so a connection completed during the state read isn't missed.
                val event = async(start = CoroutineStart.UNDISPATCHED) {
                    client.events().first { it is EngineEvent.Connection && it.state == ConnectionState.Connected }
                }
                if (client.connectionState() == ConnectionState.Connected) event.cancel() else event.await()
                entered = true
            }
            val front = inFront()
            LaunchedEffect(host.id, entered, front) {
                if (entered && front) {
                    try { missing = client.newBotOptions().models.isEmpty() }
                    catch (e: CancellationException) { throw e }
                    catch (_: Exception) { /* A failed lookup says nothing about the provider. */ }
                }
            }
            StartLink(host.id, entered)
            if (!entered) Connecting(retry = { attempt++ })
            else Column(Modifier.fillMaxSize()) {
                if (missing) Text(phoneText("Add a model provider in MOSS on {0}.", host.name),
                    modifier = Modifier.statusBarsPadding().padding(horizontal = 16.dp, vertical = 6.dp),
                    style = MossType.footnote, color = MossTheme.colors.text)
                Box(Modifier.weight(1f)) { ZoomsFiles(content) }
            }
        } }
    }
}

internal fun phaseOf(offline: Boolean, slow: Boolean, expired: Boolean) = when {
    offline -> Daybreak.Offline
    expired -> Daybreak.Unavailable
    slow -> Daybreak.Waiting
    else -> Daybreak.Reaching
}

@Composable
internal fun Connecting(modifier: Modifier = Modifier, compact: Boolean = false, loading: String? = null,
                        failed: Boolean = false, preview: Daybreak? = null, previewGone: Boolean = false, retry: suspend () -> Unit = {}) {
    val destination = LocalDestination.current
    val app = destination?.app ?: PhoneApp.moss
    val name = destination?.host?.name ?: phoneText("your environment")
    var attempt by remember { mutableIntStateOf(0) }
    var slow by remember(attempt) { mutableStateOf(false) }
    var expired by remember(attempt) { mutableStateOf(false) }
    // Ten seconds went by. A screen inside the app may still wait with the link up: it offers to try again.
    var late by remember(attempt) { mutableStateOf(false) }
    // The environment answered that it isn't paired with this phone.
    var saysNotPaired by remember(attempt) { mutableStateOf(false) }
    var offline by remember { mutableStateOf(false) }
    val still = LocalStill.current
    var visible by remember { mutableStateOf(still || preview != null) }
    LaunchedEffect(attempt) {
        if (preview == null && !still) {
            delay(200)
            visible = true
            delay(2800)
            slow = true
            delay(7000)
            late = true
            // With no environment yet there is nothing to ask. Otherwise the link says what its tries came to: it is told once
            // it is true, and goes again if the link gets somewhere.
            val client = destination?.takeIf { it.host != null && it.sample == null }?.client
            if (client == null) expired = true
            else while (true) {
                val reach = try { client.linkReach() } catch (e: CancellationException) { throw e } catch (_: Exception) { LinkReach.CantReach }
                saysNotPaired = reach == LinkReach.NotPaired
                expired = reach == LinkReach.CantReach || saysNotPaired
                delay(500)
            }
        }
    }
    val context = LocalContext.current
    if (destination != null && destination.sample == null && inFront()) {
        DisposableEffect(context) {
            val manager = context.getSystemService(ConnectivityManager::class.java)
            val callback = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) { offline = false }
                override fun onLost(network: Network) { offline = manager?.activeNetwork == null }
            }
            val watching = try {
                manager?.registerDefaultNetworkCallback(callback)
                offline = manager?.activeNetwork == null
                true
            } catch (_: SecurityException) { false }
            onDispose { if (watching) manager?.unregisterNetworkCallback(callback) }
        }
    }
    val phase = preview ?: phaseOf(offline, slow, expired || failed)
    val notPaired = phase == Daybreak.Unavailable && (saysNotPaired || previewGone)
    val stuck = phase == Daybreak.Waiting && late && loading != null
    val title = when (phase) {
        Daybreak.Offline -> phoneText("No network connection")
        Daybreak.Unavailable -> if (notPaired) phoneText("{0} isn’t paired with this phone", name) else phoneText("Can’t reach {0}", name)
        Daybreak.Waiting -> loading ?: phoneText("Reaching {0}", name)
        else -> loading ?: phoneText("Connecting")
    }
    val detail = when (phase) {
        Daybreak.Unavailable -> if (notPaired) phoneText("Show its pairing code and pair it again.") else phoneText("Open MOSS on {0} and check that it’s online.", name)
        Daybreak.Offline -> phoneText("Check Wi-Fi or mobile data.")
        else -> phoneText("Taking a little longer")
    }
    val scope = rememberCoroutineScope()
    val recovery: @Composable () -> Unit = {
        if (destination != null && phase != Daybreak.Reaching) {
            Recovery(destination, trying = phase == Daybreak.Waiting && !stuck, notPaired = notPaired) {
                scope.launch {
                    attempt++
                    runCatching { destination.client.tryAgain() }
                    retry()
                }
            }
        }
    }
    val shows = visible || failed
    if (compact) {
        if (shows) Column(modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp)) {
            StartMarkView(app, resting = phase == Daybreak.Unavailable || phase == Daybreak.Offline)
            Text(title, Modifier.alpha(if (phase == Daybreak.Reaching) 0f else 1f), style = MossType.line,
                color = MossTheme.colors.text.copy(alpha = .72f), textAlign = TextAlign.Center)
            if (phase != Daybreak.Waiting || stuck) recovery()
        }
        return
    }
    StartWait(app, phase, shows, title)
    val words = if (shows) StartWords(phase, title, detail, notPaired, recovery) else null
    val stage = LocalStartStage.current
    if (stage == null) StartSheet(words)
    else {
        val mine = remember { arrayOfNulls<StartWords>(1) }
        SideEffect { mine[0] = words; stage.card = words }
        DisposableEffect(stage) { onDispose { if (stage.card === mine[0]) stage.card = null } }
    }
}

@Composable
private fun Recovery(destination: Destination, trying: Boolean, notPaired: Boolean, retry: () -> Unit) {
    val client = destination.client
    val scope = rememberCoroutineScope()
    var hosts by remember { mutableStateOf(emptyList<PairedHost>()) }
    var show by remember { mutableStateOf(false) }
    var pairing by remember { mutableStateOf<PairingModel?>(null) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(destination.host?.id) { hosts = runCatching { client.hosts().filterNot { it.isActive } }.getOrDefault(emptyList()) }
    if (notPaired) {
        StartPill(phoneText("Pair again"), primary = true) { pairing = PairingModel(client, destination.app) }
        Spacer(Modifier.height(8.dp))
    }
    if (!trying) {
        StartPill(phoneText("Try again"), primary = !notPaired, onClick = retry)
        Spacer(Modifier.height(8.dp))
    }
    Box {
        StartPill(phoneText("Switch environment")) { show = true }
        DropdownMenu(expanded = show, onDismissRequest = { show = false }) {
            hosts.forEach { host ->
                DropdownMenuItem(text = { Text(host.name) }, onClick = {
                    show = false
                    scope.launch {
                        try { destination.change(client.selectHost(host.id)) }
                        catch (e: CancellationException) { throw e }
                        catch (_: Exception) { failed = true }
                    }
                })
            }
            DropdownMenuItem(text = { Text(phoneText("Pair another environment")) }, onClick = {
                show = false
                pairing = PairingModel(client, destination.app)
            })
        }
    }
    if (failed) Text(phoneText("Couldn’t switch environments."), color = MossTheme.colors.text)
    pairing?.let { model ->
        androidx.compose.ui.window.Dialog(onDismissRequest = { if (model.step !is PairingModel.Step.Confirming) pairing = null },
            properties = androidx.compose.ui.window.DialogProperties(usePlatformDefaultWidth = false, dismissOnClickOutside = false)) {
            PairingScreen(model, if (destination.app == PhoneApp.moss) "MOSS" else "MOSS Code",
                sampleCode = destination.sample?.pairCode, onCancel = { pairing = null }) {
                pairing = null
                destination.change(it)
            }
        }
    }
}
