package com.waifucave.moss.phone.ui

import android.graphics.BitmapFactory
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.ui.geometry.Offset
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import com.waifucave.moss.phone.ui.openui.*
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import com.google.android.gms.maps.model.LatLng
import com.google.android.gms.maps.model.CameraPosition
import com.google.android.gms.maps.CameraUpdateFactory
import com.google.android.gms.common.GoogleApiAvailability
import com.google.maps.android.compose.GoogleMap
import com.google.maps.android.compose.Marker
import com.google.maps.android.compose.rememberUpdatedMarkerState
import com.google.maps.android.compose.rememberCameraPositionState
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.math.*
import kotlinx.coroutines.*

private data class Tile(val x: Int, val y: Int, val image: ImageBitmap)
private data class Point(val x: Double, val y: Double)
private fun project(p: BasicItem, zoom: Int): Point {
    val n = 1 shl zoom
    return Point((p.lon + 180) * n / 360, (1 - asinh(tan(p.lat * PI / 180)) / PI) * n / 2)
}

// Only the visible area, after a tap. Do not send place names or any conversation data.
private suspend fun tile(cache: File, z: Int, x: Int, y: Int): Tile? = withContext(Dispatchers.IO) {
    val n = 1 shl z
    if (y !in 0 until n) return@withContext null
    val column = (x + n) % n
    val file = File(cache, "$z-$column-$y.png")
    try {
        if (file.exists() && System.currentTimeMillis() - file.lastModified() < 7L * 86400000) {
            BitmapFactory.decodeFile(file.path)?.let { return@withContext Tile(x, y, it.asImageBitmap()) }
        }
        val connection = URL("https://tile.openstreetmap.org/$z/$column/$y.png").openConnection() as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.setRequestProperty("User-Agent", "MOSS-Android/1.0 (+https://github.com/waifucave/moss)")
            connection.connectTimeout = 8000
            connection.readTimeout = 8000
            if (connection.responseCode != 200 || connection.contentType?.substringBefore(';') != "image/png") return@withContext null
            val bytes = connection.inputStream.use { stream ->
                val data = java.io.ByteArrayOutputStream()
                val buf = ByteArray(16384)
                while (true) {
                    val count = stream.read(buf)
                    if (count < 0) break
                    if (data.size() + count > 524288) return@withContext null
                    data.write(buf, 0, count)
                }
                data.toByteArray()
            }
            val image = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return@withContext null
            cache.mkdirs()
            file.writeBytes(bytes)
            Tile(x, y, image.asImageBitmap())
        } finally { connection.disconnect() }
    } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
}

@Composable
internal fun BasicPlaces(rows: List<BasicItem>) {
    var selected by remember(rows) { mutableIntStateOf(0) }
    var zoom by remember(rows) { mutableIntStateOf((15 downTo 1).firstOrNull { z ->
        val center = project(rows[0], z)
        rows.all { abs(project(it, z).x - center.x) < .45 && abs(project(it, z).y - center.y) < .32 }
    } ?: 1) }
    val center = project(rows[selected], zoom)
    val context = LocalContext.current
    val uri = LocalUriHandler.current
    val c = MossTheme.colors
    val tint = accentColour(LocalCardAccent.current) ?: c.inverse
    var request by remember { mutableIntStateOf(0) }
    var loading by remember { mutableStateOf(false) }
    var tiles by remember { mutableStateOf(emptyList<Tile>()) }
    val hasGoogleMap = remember(context) {
        @Suppress("DEPRECATION")
        val info = context.packageManager.getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
        !info.metaData?.getString("com.google.android.geo.API_KEY").isNullOrBlank() &&
            GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context) == 0
    }
    var alternate by remember { mutableStateOf(false) }
    val native = hasGoogleMap && !alternate
    if (native) {
        val point = LatLng(rows[selected].lat, rows[selected].lon)
        val camera = rememberCameraPositionState { position = CameraPosition.fromLatLngZoom(point, zoom.toFloat()) }
        GoogleMap(Modifier.fillMaxWidth().height(236.dp).clip(RoundedCornerShape(20.dp)), cameraPositionState = camera) {
            rows.forEachIndexed { index, place ->
                Marker(state = rememberUpdatedMarkerState(position = LatLng(place.lat, place.lon)),
                    title = place.title, snippet = place.caption, onClick = { selected = index; false })
            }
        }
        LaunchedEffect(point) { camera.animate(CameraUpdateFactory.newLatLng(point)) }
    } else BoxWithConstraints(Modifier.widthIn(max = 448.dp).fillMaxWidth().height(236.dp)
        .clip(RoundedCornerShape(20.dp)).background(c.softButton)) {
        val x = maxWidth.value / 2
        val y = maxHeight.value / 2
        LaunchedEffect(center, zoom, request, x, y) {
            if (request == 0) return@LaunchedEffect
            loading = true
            tiles = emptyList()
            val cache = File(context.cacheDir, "streets")
            val level = zoom
            val downloads = (floor(center.x - x / 256).toInt()..floor(center.x + x / 256).toInt()).flatMap { i ->
                (floor(center.y - y / 256).toInt()..floor(center.y + y / 256).toInt()).map { j ->
                    async { tile(cache, level, i, j) }
                }
            }
            tiles = downloads.awaitAll().filterNotNull()
            loading = false
        }
        Canvas(Modifier.matchParentSize()) {
            val step = 32.dp.toPx().roundToInt().coerceAtLeast(1)
            for (i in 0..size.width.toInt() step step) drawLine(c.stroke, Offset(i.toFloat(), 0f), Offset(i.toFloat(), size.height))
            for (i in 0..size.height.toInt() step step) drawLine(c.stroke, Offset(0f, i.toFloat()), Offset(size.width, i.toFloat()))
        }
        tiles.forEach { tile ->
            Image(tile.image, null, Modifier.absoluteOffset((x + (tile.x - center.x) * 256).dp, (y + (tile.y - center.y) * 256).dp)
                .wrapContentSize(Alignment.TopStart, unbounded = true).requiredSize(256.dp))
        }
        rows.forEachIndexed { index, place ->
            val p = project(place, zoom)
            FilledIconButton(onClick = { selected = index }, shape = CircleShape,
                colors = IconButtonDefaults.filledIconButtonColors(containerColor = if (index == selected) tint else c.card,
                    contentColor = if (index == selected) CardPalette.inkFor(tint) else c.text),
                modifier = Modifier.absoluteOffset((x + (p.x-center.x)*256-24).dp, (y + (p.y-center.y)*256-24).dp)
                    .zIndex(if (index == selected) 1f else 0f).clearAndSetSemantics {}) { Text("${index+1}") }
        }
        Column(Modifier.align(Alignment.TopEnd).zIndex(2f)) {
            FilledTonalIconButton(onClick = { zoom++ }, enabled = zoom < 18, modifier = Modifier.semantics { contentDescription = phoneText("Zoom in") }) { Icon(MossIcon.Plus.vector, null, Modifier.size(18.dp)) }
            FilledTonalIconButton(onClick = { zoom-- }, enabled = zoom > 1, modifier = Modifier.semantics { contentDescription = phoneText("Zoom out") }) { Icon(MossIcon.Minus.vector, null, Modifier.size(18.dp)) }
        }
    }
    if (native) {
        TextButton(onClick = { alternate = true }) { Text(phoneText("Use OpenStreetMap")) }
    } else if (tiles.isNotEmpty()) {
        TextButton(onClick = { uri.openUri("https://www.openstreetmap.org/copyright") }) {
            Text("© OpenStreetMap contributors", style = MossType.footnote)
        }
    } else {
        TextButton(onClick = { request++ }, enabled = !loading) {
            Text(if (loading) phoneText("Loading streets") else if (request == 0) phoneText("Show streets with OpenStreetMap") else phoneText("Streets unavailable · Try again"))
        }
    }
    TextButton(onClick = {
        val place = rows[selected]
        val coords = "${place.lat},${place.lon}"
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("geo:$coords?q=$coords"))
        if (runCatching { context.startActivity(Intent(intent).setPackage("com.google.android.apps.maps")) }.isFailure &&
            runCatching { context.startActivity(intent) }.isFailure) {
            runCatching { uri.openUri("https://www.google.com/maps/search/?api=1&query=$coords") }
        }
    }) { Text(phoneText("Open in Maps")); Spacer(Modifier.width(4.dp)); Icon(MossIcon.Open.vector, null, Modifier.size(16.dp)) }
    rows.forEachIndexed { i, item ->
        TextButton(onClick = { selected = i }, modifier = Modifier.fillMaxWidth().semantics { this.selected = selected == i }) {
            Text("${i+1}", color = accentText())
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(item.title, color = if (i == selected) accentText() else c.text, style = MossType.title)
                item.caption?.let { Text(it, color = c.secondary, style = MossType.footnote) }
            }
        }
    }
}
