package com.waifucave.moss.phone.ui

import android.graphics.BitmapFactory
import android.util.Base64
import android.view.SurfaceHolder
import android.view.SurfaceView
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.*
import org.json.JSONObject

private data class RunningDevice(val id: String, val name: String, val runtime: String)

@Composable
internal fun SimulatorPanel(client: EngineClient, row: SessionRow, close: () -> Unit) {
    var selected by remember(row.id) { mutableStateOf<RunningDevice?>(null) }
    var revision by remember { mutableIntStateOf(0) }
    val device = selected
    val beside = LocalPanelColumn.current != null
    val tab = com.waifucave.moss.phone.vm.PanelTab.Own(com.waifucave.moss.phone.model.CodePage.Simulator)
    Column(if (beside) Modifier.fillMaxSize() else Modifier.fillMaxSize().background(MossTheme.colors.background).safeDrawingPadding().imePadding()) {
        if (beside) PanelHead(tab, close)
        Row(Modifier.fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
            if (device != null) TextButton({ selected = null }) { Text(phoneText("Back")) }
            Text(device?.name ?: if (beside) "" else phoneText("Device preview"), Modifier.weight(1f), style = MossType.title, color = MossTheme.colors.text)
            if (device == null) TextButton({ revision++ }) { Text(phoneText("Refresh")) }
            if (!beside) TextButton(close) { Text(phoneText("Done")) }
        }
        if (!beside) PanelTabs(tab, Modifier.padding(horizontal = 12.dp))
        if (device == null) CodeRead(row.id to revision, {
            client.host(HostRequest("session.simulators", JSONObject().put("id", row.id)) { reply, visible ->
                val devices = reply.getJSONArray("devices")
                List(devices.length()) { i ->
                    val d = devices.getJSONObject(i)
                    RunningDevice(d.getString("udid"), visible(d.getString("name")), visible(d.getString("runtime")))
                }
            })
        }) { devices ->
            if (devices.isEmpty()) CodeNote(phoneText("No running simulators. Link to the Mac running this session, enable Device Preview and start a simulator there."))
            LazyColumn {
                items(devices, key = { it.id }) { d -> SheetRow(d.name, d.runtime, false, "simulator-device") { selected = d } }
            }
        } else key(device.id) { LiveSimulator(client, row.id, device) }
    }
}

@Composable
private fun ColumnScope.LiveSimulator(client: EngineClient, session: String, device: RunningDevice) {
    val scope = rememberCoroutineScope()
    var dimensions by remember { mutableStateOf<Pair<Int, Int>?>(null) }
    val decoder = remember { H264SurfaceDecoder { w, h -> scope.launch { dimensions = w to h } } }
    var surface by remember { mutableStateOf<android.view.Surface?>(null) }
    var watch by remember { mutableStateOf<String?>(null) }
    var seed by remember { mutableStateOf<ImageBitmap?>(null) }
    var ended by remember { mutableStateOf(false) }
    var attempt by remember { mutableIntStateOf(0) }
    var text by remember { mutableStateOf("") }
    val op = rememberSheetOperation()
    val active = inFront()
    val controls = "simulatorInput" in client.code.controls.collectAsState().value.features
    val current = watch
    fun send(input: JSONObject) {
        if (current == null || !active || !controls || dimensions == null) return
        op.run(phoneText("Couldn’t send input to the simulator.")) {
            client.host(HostRequest("session.simulatorInput", JSONObject().put("watch", current).put("input", input)) { _, _ -> Unit })
        }
    }
    DisposableEffect(decoder) { onDispose { decoder.release() } }
    LaunchedEffect(surface, active, attempt) {
        val target = surface ?: return@LaunchedEffect
        if (!active) return@LaunchedEffect
        ended = false
        val frames = SimulatorFrames()
        decoder.attach(target)
        decoder.configure(1080, 1920)
        var token: String? = null
        try {
            val owner = client.host(HostRequest("session.watchSimulator", JSONObject().put("id", session).put("udid", device.id)) { r, _ -> r.getString("watch") })
            token = owner
            watch = owner
            while (isActive) {
                val piece = client.host(HostRequest("session.simulatorFrames", JSONObject().put("watch", owner)) { r, _ -> r })
                if (piece.optBoolean("ended")) break
                val data = piece.optString("data").takeIf { it.isNotEmpty() } ?: continue
                val packets = withContext(Dispatchers.Default) { frames.add(Base64.decode(data, Base64.DEFAULT)) }
                for (frame in packets) {
                    if (frame.jpeg) {
                        val image = withContext(Dispatchers.Default) { BitmapFactory.decodeByteArray(frame.bytes, 0, frame.bytes.size) }
                        if (image != null) {
                            seed = image.asImageBitmap()
                            decoder.configure(image.width, image.height)
                        }
                    } else when (decoder.decode(frame.bytes, frame.key, System.nanoTime() / 1000)) {
                        DecodeResult.unsupported -> error("H.264")
                        DecodeResult.shown -> seed = null
                        else -> Unit
                    }
                }
            }
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { ended = true }
        finally {
            if (isActive) ended = true
            watch = null
            dimensions = null
            text = ""
            seed = null
            decoder.reset()
            token?.let { id ->
                withContext(NonCancellable) {
                    runCatching { client.host(HostRequest("session.stopSimulator", JSONObject().put("watch", id)) { _, _ -> Unit }) }
                }
            }
        }
    }
    val frameSize = dimensions
    val ratio = frameSize?.let { it.first.toFloat() / it.second } ?: seed?.let { it.width.toFloat() / it.height } ?: 0.5f
    Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
        Box(Modifier.aspectRatio(ratio).testTag("simulator-picture")
            .pointerInput(current, frameSize, controls) {
                if (frameSize == null || !controls || current == null) return@pointerInput
                awaitEachGesture {
                    val down = awaitFirstDown()
                    val first = down.position
                    down.consume()
                    while (true) {
                        val event = awaitPointerEvent()
                        val move = event.changes.singleOrNull() ?: break
                        if (move.isConsumed || move.id != down.id) break
                        move.consume()
                        if (move.pressed) continue
                        val end = move.position
                        val w = this.size.width.toDouble()
                        val h = this.size.height.toDouble()
                        if (w <= 0 || h <= 0 || end.x !in 0f..w.toFloat() || end.y !in 0f..h.toFloat()) break
                        val args = JSONObject().put("frameWidth", frameSize.first).put("frameHeight", frameSize.second)
                        if ((end - first).getDistance() <= viewConfiguration.touchSlop) {
                            args.put("kind", "tap").put("x", end.x / w).put("y", end.y / h)
                        } else {
                            args.put("kind", "swipe").put("fromX", first.x / w).put("fromY", first.y / h)
                                .put("toX", end.x / w).put("toY", end.y / h)
                        }
                        send(args)
                        break
                    }
                }
            }) {
            AndroidView(modifier = Modifier.fillMaxSize(), factory = { context ->
                SurfaceView(context).apply {
                    holder.addCallback(object : SurfaceHolder.Callback {
                        override fun surfaceCreated(holder: SurfaceHolder) { surface = holder.surface }
                        override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {}
                        override fun surfaceDestroyed(holder: SurfaceHolder) { surface = null }
                    })
                }
            })
            seed?.let { Image(it, phoneText("Live simulator preview, {0}", device.name), Modifier.fillMaxSize()) }
        }
        if (!ended && frameSize == null && seed == null) CircularProgressIndicator()
    }
    op.Status()
    if (ended) {
        CodeNote(phoneText("The preview ended. Check that Device Preview is available on the linked Mac."))
        TextButton({ attempt++ }) { Text(phoneText("Watch again")) }
    } else if (controls && current != null && frameSize != null) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(text, { text = it.take(1024) }, Modifier.weight(1f), singleLine = true, label = { Text(phoneText("Type in simulator")) })
            TextButton({ send(JSONObject().put("kind", "type").put("text", text)); text = "" }, enabled = text.isNotEmpty() && !op.busy) { Text(phoneText("Send")) }
            TextButton({ send(JSONObject().put("kind", "key").put("code", "Backspace")) }, modifier = Modifier.semantics { contentDescription = phoneText("Backspace") }, enabled = !op.busy) { Text("⌫") }
            TextButton({ send(JSONObject().put("kind", "key").put("code", "Enter")) }, modifier = Modifier.semantics { contentDescription = phoneText("Return") }, enabled = !op.busy) { Text("↵") }
        }
    }
}
