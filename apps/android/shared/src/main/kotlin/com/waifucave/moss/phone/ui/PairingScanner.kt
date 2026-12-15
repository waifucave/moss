package com.waifucave.moss.phone.ui

import android.Manifest
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Reads a QR code out of one camera frame's brightness plane (the Y plane of a YUV_420_888 image). No Google Play services
 * and no ML Kit: ZXing's own reader. A plain JVM function, so a test can hand it a frame it made itself.
 */
object QrFrameDecoder {
    /**
     * The text of the QR code in the frame, or null if there is none to read. [luma] holds [height] rows of [rowStride]
     * bytes, of which the first [width] are the picture (a camera's rows are usually padded). A code is read at any
     * rotation, so the frame's own rotation needs no handling, and a light code on a dark ground is read as well.
     */
    fun decode(luma: ByteArray, width: Int, height: Int, rowStride: Int): String? {
        if (width <= 0 || height <= 0 || rowStride < width || luma.size < rowStride * height) return null
        val source = PlanarYUVLuminanceSource(luma, rowStride, height, 0, 0, width, height, false)
        return read(BinaryBitmap(HybridBinarizer(source))) ?: read(BinaryBitmap(HybridBinarizer(source.invert())))
    }

    private val hints = mapOf(
        DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
        DecodeHintType.TRY_HARDER to true,
    )

    // A reader holds state between calls: one per read.
    private fun read(bitmap: BinaryBitmap): String? =
        try { QRCodeReader().decode(bitmap, hints).text } catch (_: ReaderException) { null }
}

private tailrec fun Context.lifecycleOwner(): LifecycleOwner? = when (this) {
    is LifecycleOwner -> this
    is ContextWrapper -> baseContext.lifecycleOwner()
    else -> null
}

private enum class Access { Unasked, Granted, Denied, NoCamera }

/**
 * The live camera, read for a pairing code. Camera access is explained first and asked for only when the person presses
 * Continue, and only when this is on screen. [active] is false while a code is being checked or the words are shown: the
 * frames are then dropped, and each code found is delivered to [onCode] once (the next one only after [active] has been
 * false and true again). A phone with no camera, a refused permission or a camera that will not open shows a plain note;
 * the screen's paste field is always there.
 */
@Composable
fun PairingCamera(active: Boolean, onCode: (String) -> Unit) {
    val context = LocalContext.current
    var access by remember {
        mutableStateOf(
            when {
                !context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY) -> Access.NoCamera
                ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED -> Access.Granted
                else -> Access.Unasked
            },
        )
    }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok -> access = if (ok) Access.Granted else Access.Denied }
    // Back from the system settings, where the person may have allowed it.
    val owner = context.lifecycleOwner()
    DisposableEffect(owner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME && access == Access.Denied &&
                ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) access = Access.Granted
        }
        owner?.lifecycle?.addObserver(observer)
        onDispose { owner?.lifecycle?.removeObserver(observer) }
    }
    var failed by remember { mutableStateOf(false) }

    Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        when {
            access == Access.Granted && !failed && owner != null -> CameraPreview(owner, active, onCode) { failed = true }
            access == Access.Unasked -> {
                Note("The camera is only used to read the code. Nothing is recorded.")
                Spacer(Modifier.height(10.dp))
                FilledTonalButton(onClick = { ask.launch(Manifest.permission.CAMERA) }) { Text("Continue") }
            }
            access == Access.Denied -> {
                Note("Allow the camera in Settings to scan the code, or paste it below.")
                Spacer(Modifier.height(10.dp))
                FilledTonalButton(onClick = {
                    context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }) { Text("Open Settings") }
            }
            access == Access.NoCamera -> Note("This phone has no camera. Paste the code below.")
            else -> Note("The camera can't be opened. Paste the code below.")
        }
    }
}

@Composable
private fun Note(text: String) {
    val c = MossTheme.colors
    Icon(Icons.Outlined.QrCodeScanner, null, tint = c.secondary, modifier = Modifier.size(48.dp))
    Spacer(Modifier.height(10.dp))
    Text(text, style = MossType.footnote, color = c.secondary, textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 24.dp))
}

@Composable
private fun CameraPreview(owner: LifecycleOwner, active: Boolean, onCode: (String) -> Unit, onFailed: () -> Unit) {
    val context = LocalContext.current
    val isActive = rememberUpdatedState(active)
    val deliver = rememberUpdatedState(onCode)
    val failed = rememberUpdatedState(onFailed)
    // One code at a time: set when one is handed over, cleared when the screen is scanning again.
    val delivered = remember { AtomicBoolean(false) }
    LaunchedEffect(active) { if (active) delivered.set(false) }
    val executor: ExecutorService = remember { Executors.newSingleThreadExecutor() }
    val view = remember { PreviewView(context).apply { scaleType = PreviewView.ScaleType.FILL_CENTER } }
    DisposableEffect(owner) {
        var provider: ProcessCameraProvider? = null
        var gone = false
        val future = ProcessCameraProvider.getInstance(context)
        future.addListener({
            if (gone) return@addListener
            try {
                val p = future.get()
                provider = p
                val preview = Preview.Builder().build().also { it.setSurfaceProvider(view.surfaceProvider) }
                val analysis = ImageAnalysis.Builder()
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .build()
                analysis.setAnalyzer(executor) { image -> analyze(image, isActive.value, delivered) { code -> view.post { deliver.value(code) } } }
                p.unbindAll()
                p.bindToLifecycle(owner, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis)
            } catch (e: Exception) {
                failed.value()
            }
        }, ContextCompat.getMainExecutor(context))
        onDispose {
            gone = true
            provider?.unbindAll()
            executor.shutdown()
        }
    }
    AndroidView(factory = { view }, modifier = Modifier.fillMaxSize())
}

private fun analyze(image: ImageProxy, active: Boolean, delivered: AtomicBoolean, found: (String) -> Unit) {
    try {
        if (!active || delivered.get()) return
        val plane = image.planes[0]
        val stride = plane.rowStride
        val buffer = plane.buffer
        val luma = ByteArray(stride * image.height)
        buffer.rewind()
        buffer.get(luma, 0, minOf(buffer.remaining(), luma.size))
        val code = QrFrameDecoder.decode(luma, image.width, image.height, stride) ?: return
        if (delivered.compareAndSet(false, true)) found(code)
    } catch (_: Exception) {
        // A frame that cannot be read is dropped; the next one is tried.
    } finally {
        image.close()
    }
}
