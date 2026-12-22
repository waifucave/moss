package com.waifucave.moss.phone.ui

import android.net.ConnectivityManager
import android.net.Network
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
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
    MossTheme(dark) {
        CompositionLocalProvider(LocalDestination provides destination) {
            val host = destination.host
            if (host == null || destination.sample != null) {
                content()
                return@CompositionLocalProvider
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
            if (!entered) Connecting(retry = { attempt++ })
            else Column(Modifier.fillMaxSize()) {
                if (missing) Text("Add a model provider in MOSS on ${host.name}.",
                    modifier = Modifier.statusBarsPadding().padding(horizontal = 16.dp, vertical = 6.dp),
                    style = MossType.footnote, color = MossTheme.colors.text)
                Box(Modifier.weight(1f)) { content() }
            }
        }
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
                        failed: Boolean = false, preview: Daybreak? = null, retry: suspend () -> Unit = {}) {
    val destination = LocalDestination.current
    val app = destination?.app ?: PhoneApp.moss
    val name = destination?.host?.name ?: "your environment"
    var attempt by remember { mutableIntStateOf(0) }
    var slow by remember(attempt) { mutableStateOf(false) }
    var expired by remember(attempt) { mutableStateOf(false) }
    // The environment answered that it isn't paired with this phone.
    var notPaired by remember(attempt) { mutableStateOf(false) }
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
            // With no environment yet there is nothing to ask. Otherwise the link says what its tries came to: it is told once
            // it is true, and goes again if the link gets somewhere.
            val client = destination?.takeIf { it.host != null && it.sample == null }?.client
            if (client == null) expired = true
            else while (true) {
                val reach = try { client.linkReach() } catch (e: CancellationException) { throw e } catch (_: Exception) { LinkReach.CantReach }
                notPaired = reach == LinkReach.NotPaired
                expired = reach == LinkReach.CantReach || notPaired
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
    if (!visible && !failed) return
    val phase = preview ?: phaseOf(offline, slow, expired || failed)
    val title = when (phase) {
        Daybreak.Offline -> "No network connection"
        Daybreak.Unavailable -> if (notPaired) "$name isn’t paired with this phone" else "Can’t reach $name"
        Daybreak.Waiting -> loading ?: "Reaching $name"
        else -> loading ?: "Connecting"
    }
    val detail = when {
        phase == Daybreak.Unavailable && notPaired -> "Show its pairing code and pair it again."
        phase == Daybreak.Unavailable -> "Open MOSS on $name and check that it’s online."
        phase == Daybreak.Waiting && loading == null -> "Taking a little longer"
        else -> ""
    }
    val scope = rememberCoroutineScope()
    val recovery: @Composable () -> Unit = {
        if (destination != null && (phase == Daybreak.Unavailable || phase == Daybreak.Offline)) {
            Recovery(destination, notPaired) {
                scope.launch {
                    attempt++
                    runCatching { destination.client.tryAgain() }
                    retry()
                }
            }
        }
    }
    if (compact) {
        Column(modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Sunrise(app, phase, compact = true)
            Text(title, style = MossType.title, color = MossTheme.colors.text, textAlign = TextAlign.Center)
            if (detail.isNotEmpty()) Text(detail, color = MossTheme.colors.text, textAlign = TextAlign.Center)
            recovery()
        }
    } else DaybreakPage(app, phase, title, detail) { recovery() }
}

@Composable
private fun Recovery(destination: Destination, notPaired: Boolean, retry: () -> Unit) {
    val client = destination.client
    val scope = rememberCoroutineScope()
    var hosts by remember { mutableStateOf(emptyList<PairedHost>()) }
    var show by remember { mutableStateOf(false) }
    var pairing by remember { mutableStateOf<PairingModel?>(null) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(destination.host?.id) { hosts = runCatching { client.hosts().filterNot { it.isActive } }.getOrDefault(emptyList()) }
    Button(onClick = retry) { Text("Try again") }
    if (hosts.isNotEmpty()) Box {
        OutlinedButton(onClick = { show = true }) { Text("Switch environment") }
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
        }
    }
    TextButton(onClick = { pairing = PairingModel(client, destination.app) }) { Text(if (notPaired) "Pair again" else "Pair another environment") }
    if (failed) Text("Couldn’t switch environments.", color = MossTheme.colors.text)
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
