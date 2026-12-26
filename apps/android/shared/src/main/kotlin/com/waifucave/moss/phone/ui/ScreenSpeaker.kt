package com.waifucave.moss.phone.ui

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.media.MediaCodec
import android.media.MediaFormat
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import androidx.core.content.ContextCompat
import com.waifucave.moss.phone.model.SoundInHand
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.max

/** What became of the phone's sound without the person's press here. */
enum class ScreenSoundChange {
    /** A call or an alarm has the sound, and gives it back. */
    held, back,
    /** It is over: the headphones were taken off (never loud all of a sudden), or another app has the sound now. */
    gone,
    /** It never began: a call is on, for one. */
    refused,
}

/** What plays a watched computer's sound: the phone's own ([ScreenSpeaker]), or a test's. */
interface ScreenSounding {
    /** One Opus packet (48 kHz, stereo, 20 ms). */
    fun packet(opus: ByteArray)
    fun close()
}

/**
 * The watched computer, heard on this phone: Opus through the platform's own decoder. The phone's sound is taken when this is made, on the person's press, and
 * given back at [close]: whatever played before goes on. It is the phone's media sound, at the media volume, and goes where that goes (headphones, a car).
 */
class ScreenSpeaker(context: Context, private val changed: (ScreenSoundChange) -> Unit) : ScreenSounding {
    private val context = context.applicationContext
    private val audio = context.getSystemService(AudioManager::class.java)
    private val thread = HandlerThread("moss-screen-sound", Process.THREAD_PRIORITY_AUDIO).apply { start() }
    private val handler = Handler(thread.looper)
    // Everything below is touched on the handler's thread only.
    private var codec: MediaCodec? = null
    private var track: AudioTrack? = null
    private var focus: AudioFocusRequest? = null
    private var listening = false
    private var playing = false
    private var closed = false
    private var written = 0L
    private var lastHead = 0L
    private var filled = false
    private val info = MediaCodec.BufferInfo()

    private val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build()
    private val unplugged = object : BroadcastReceiver() {
        override fun onReceive(c: Context?, i: Intent?) { over(ScreenSoundChange.gone) }
    }

    init { handler.post { if (!closed) open() } }

    override fun packet(opus: ByteArray) { handler.post { if (playing) try { play(opus) } catch (e: Exception) { over(ScreenSoundChange.gone) } } }

    override fun close() { handler.post { end() } }

    private fun open() {
        val ask = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(attributes)
            .setOnAudioFocusChangeListener({ change ->
                when (change) {
                    AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> { stopPlaying(); changed(ScreenSoundChange.held) }
                    AudioManager.AUDIOFOCUS_GAIN -> if (!playing && !closed) { track?.play(); playing = true; changed(ScreenSoundChange.back) }
                    AudioManager.AUDIOFOCUS_LOSS -> over(ScreenSoundChange.gone)
                }
            }, handler).build()
        if (audio.requestAudioFocus(ask) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return over(ScreenSoundChange.refused)
        focus = ask
        try {
            codec = decoder()
            track = newTrack().also { it.play() }
        } catch (e: Exception) { return over(ScreenSoundChange.refused) }
        ContextCompat.registerReceiver(context, unplugged, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), null, handler, ContextCompat.RECEIVER_NOT_EXPORTED)
        listening = true
        playing = true
    }

    private fun decoder(): MediaCodec {
        val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, RATE, 2)
        // The decoder wants the head an Opus file has, and two times in nanoseconds: what to skip at the start, and to warm up with.
        val head = ByteBuffer.allocate(19).order(ByteOrder.LITTLE_ENDIAN).put("OpusHead".toByteArray(Charsets.US_ASCII)).put(1).put(2).putShort(0).putInt(RATE).putShort(0).put(0)
        head.flip()
        fun ns(n: Long): ByteBuffer { val b = ByteBuffer.allocate(8).order(ByteOrder.nativeOrder()).putLong(n); b.flip(); return b }
        format.setByteBuffer("csd-0", head)
        format.setByteBuffer("csd-1", ns(0))
        format.setByteBuffer("csd-2", ns(80_000_000))
        val c = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_AUDIO_OPUS)
        try { c.configure(format, null, null, 0); c.start() } catch (e: Exception) { c.release(); throw e }
        return c
    }

    private fun newTrack(): AudioTrack {
        val format = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).build()
        val least = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_16BIT)
        val t = AudioTrack.Builder().setAudioAttributes(attributes).setAudioFormat(format).setTransferMode(AudioTrack.MODE_STREAM)
            .setBufferSizeInBytes(max(least, RATE / 2 * FRAME)).build()
        // It begins with the little that is kept in hand, not with a full buffer.
        val hand = (SoundInHand.IN_HAND * RATE).toInt()
        if (Build.VERSION.SDK_INT >= 31) { t.setStartThresholdInFrames(hand); filled = true } else t.setBufferSizeInFrames(hand)
        return t
    }

    private fun play(opus: ByteArray) {
        val c = codec ?: return
        // Late sound is worth nothing: with no room at once, this packet is left out.
        val at = c.dequeueInputBuffer(5_000)
        if (at >= 0) {
            val room = c.getInputBuffer(at)
            if (room != null && room.capacity() >= opus.size) { room.clear(); room.put(opus); c.queueInputBuffer(at, 0, opus.size, 0, 0) }
            else c.queueInputBuffer(at, 0, 0, 0, 0)
        }
        while (true) {
            val out = c.dequeueOutputBuffer(info, 2_000)
            if (out == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) continue
            if (out < 0) return
            c.getOutputBuffer(out)?.let { pcm -> pcm.position(info.offset); pcm.limit(info.offset + info.size); write(pcm, info.size) }
            c.releaseOutputBuffer(out, false)
        }
    }

    private fun write(pcm: ByteBuffer, size: Int) {
        val t = track ?: return
        // The head counts in 32 bits.
        val now = t.playbackHeadPosition.toLong() and 0xffff_ffffL
        lastHead += (now - lastHead) and 0xffff_ffffL
        val silence = SoundInHand.before((written - lastHead) / RATE.toDouble()) ?: return
        if (silence > 0) {
            val bytes = max((silence * RATE).toInt(), if (filled) 0 else t.bufferSizeInFrames) * FRAME
            put(t, ByteBuffer.allocateDirect(bytes), bytes)
        }
        if (!filled && lastHead > 0) { t.setBufferSizeInFrames(t.bufferCapacityInFrames); filled = true }
        put(t, pcm, size)
    }

    private fun put(t: AudioTrack, b: ByteBuffer, size: Int) {
        val n = t.write(b, size, AudioTrack.WRITE_NON_BLOCKING)
        if (n < 0) throw IllegalStateException("the phone's sound is gone")
        written += n / FRAME
    }

    /** What waits is dropped, and the clock begins anew. */
    private fun stopPlaying() {
        playing = false
        track?.let { it.pause(); it.flush() }
        written = 0; lastHead = 0
    }

    private fun over(why: ScreenSoundChange) {
        if (closed) return
        end()
        changed(why)
    }

    private fun end() {
        if (closed) return
        closed = true; playing = false
        if (listening) context.unregisterReceiver(unplugged)
        listening = false
        track?.let { runCatching { it.pause() }; it.release() }
        track = null
        codec?.let { runCatching { it.stop() }; it.release() }
        codec = null
        focus?.let { audio.abandonAudioFocusRequest(it) }
        focus = null
        thread.quitSafely()
    }

    private companion object {
        const val RATE = 48_000
        /** Two samples of 16 bits. */
        const val FRAME = 4
    }
}
