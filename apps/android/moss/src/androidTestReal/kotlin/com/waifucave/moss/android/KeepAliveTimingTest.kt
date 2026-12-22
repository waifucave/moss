package com.waifucave.moss.android

import android.os.SystemClock
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.waifucave.moss.phone.engine.CoreEngineClient
import com.waifucave.moss.phone.model.ConnectionState
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.vm.LinkKeeper
import com.waifucave.moss.phone.vm.PairingModel
import com.waifucave.moss.phonecore.RelayChoice
import java.net.Socket
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * How long a phone that comes back to the front waits for a live link, on the real engine client against the runner's real
 * engine: on the direct path (the engine on 8790), and through n0's public relay (a second engine on 8791 whose link has no IP
 * transport, so a relay is its only path; started by the workflow).
 *
 * Each sample starts the way the owner's phone did: the link is gone (the engine stops) and the phone has been dialling with
 * backoff for 12 s, failing. The engine is started again; then the app's own return to the front ([LinkKeeper.returnedToFront],
 * what the activity's onStart triggers) and the clock runs until the link is up and a read answers. Two samples without the
 * return dial show the backoff alone, for comparison. Lines start `KEEPALIVE` (logcat tag MossE2E).
 */
@RunWith(AndroidJUnit4::class)
class KeepAliveTimingTest {
    private val TAG = "MossE2E"

    private fun get(port: Int, path: String): String = Socket("10.0.2.2", port).use { s ->
        s.soTimeout = 180_000
        s.getOutputStream().write("GET $path HTTP/1.1\r\nHost: 10.0.2.2\r\nConnection: close\r\n\r\n".toByteArray())
        val raw = s.getInputStream().readBytes().decodeToString()
        val status = raw.substringBefore("\r\n").split(" ").getOrNull(1)?.toIntOrNull() ?: 0
        val body = raw.substringAfter("\r\n\r\n", "")
        check(status in 200..299) { "$path answered $status: $body" }
        body
    }

    private suspend fun until(what: String, ms: Long = 60_000, step: Long = 10, cond: suspend () -> Boolean) {
        val end = SystemClock.elapsedRealtime() + ms
        while (!cond()) {
            if (SystemClock.elapsedRealtime() > end) throw AssertionError("timed out: $what")
            delay(step)
        }
    }

    private suspend fun live(client: CoreEngineClient) = client.connectionState() == ConnectionState.Connected && runCatching { client.bots() }.isSuccess

    private fun summary(path: String, what: String, ms: List<Long>) {
        val s = ms.sorted()
        val median = if (s.size % 2 == 1) s[s.size / 2] else (s[s.size / 2 - 1] + s[s.size / 2]) / 2
        Log.i(TAG, "KEEPALIVE summary android path=$path $what n=${s.size} min=${s.first()} median=$median max=${s.last()} samples=${ms.joinToString(",")}")
    }

    private fun measure(port: Int, path: String, relay: RelayChoice, samples: Int, baseline: Int, awayMs: Long) = runBlocking {
        withTimeout(900_000) {
            val ctx = InstrumentationRegistry.getInstrumentation().targetContext
            val client = CoreEngineClient(ctx, PhoneApp.moss, CoreEngineClient.Config(
                deviceName = "Keep-alive test ($path)", relay = relay, storeAlias = "moss-keepalive-$path", clientName = "MOSS keep-alive test", callTimeoutMs = 8_000,
            ))
            client.unpair()
            val offer = JSONObject(get(port, "/pair"))
            val pairing = PairingModel(client, PhoneApp.moss)
            pairing.scanned(offer.getString("qr"))
            assertTrue("the words: ${pairing.step}", pairing.step is PairingModel.Step.Confirming)
            pairing.confirm()
            assertTrue("paired: ${pairing.step}", pairing.step is PairingModel.Step.Paired)
            until("the link up", 120_000, 200) { live(client) }
            Log.i(TAG, "KEEPALIVE paired and up over $path")
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            val link = LinkKeeper(client, scope)
            val withDial = ArrayList<Long>()
            val without = ArrayList<Long>()
            var discarded = 0
            for (i in 1..(samples + baseline)) {
                val dials = i <= samples
                // The computer is back before the phone returns; the clock starts when the phone returns, with the link still
                // down. A try where the phone's own backoff dial already brought it up is not a sample: it is logged and tried
                // again (three tries, then the row fails).
                var t0 = 0L
                for (attempt in 1..3) {
                    // The app is put away, as its root does it: in front, the phone would find the computer again within 5 s by itself.
                    link.wentAway()
                    get(port, "/halt")
                    until("the phone sees the link gone", 30_000, 50) { client.connectionState() != ConnectionState.Connected }
                    // The phone dials with backoff, failing, as it did while the app was away: long enough to be in a long step.
                    delay(awayMs)
                    get(port, "/resume")
                    if (client.connectionState() != ConnectionState.Connected) { t0 = SystemClock.elapsedRealtime(); break }
                    discarded++
                    Log.i(TAG, "KEEPALIVE discarded: up before the return path=$path phone=android sample=$i try=$attempt")
                }
                assertTrue("the link was up before the return on every try (sample $i, $path)", t0 != 0L)
                if (dials) link.returnedToFront()
                until("live again", 120_000) { live(client) }
                val ms = SystemClock.elapsedRealtime() - t0
                if (dials) withDial.add(ms) else without.add(ms)
                Log.i(TAG, if (dials) "KEEPALIVE return→live ms=$ms path=$path phone=android sample=$i" else "KEEPALIVE no-dial baseline ms=$ms path=$path phone=android sample=${i - samples}")
            }
            Log.i(TAG, "KEEPALIVE discarded tries path=$path phone=android n=$discarded")
            summary(path, "return→live", withDial)
            if (without.isNotEmpty()) summary(path, "no-dial baseline", without)
            scope.cancel()
            client.unpair()
            assertEquals(samples, withDial.size)
        }
    }

    @Test fun returnToLiveOnTheDirectPath() = measure(8790, "direct", RelayChoice.Disabled, samples = 6, baseline = 2, awayMs = 12_000)

    @Test fun returnToLiveThroughTheRelay() = measure(8791, "relay", RelayChoice.Default, samples = 4, baseline = 0, awayMs = 40_000)
}
