package com.waifucave.moss.phone.ui

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import androidx.core.content.ContextCompat
import com.waifucave.moss.phone.model.PhoneTalk
import com.waifucave.moss.phone.vm.TalkSound
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext

/** Android PCM_16BIT is signed little endian. One microphone write is 100 ms of mono speech. */
internal class AndroidTalkSound(context: Context, private val interrupted: () -> Unit) : TalkSound {
    private val app = context.applicationContext
    private val manager = app.getSystemService(AudioManager::class.java)
    private var player: AudioTrack? = null
    private var focus: AudioFocusRequest? = null
    private var listening = false
    /** Samples handed to the player since it last began anew. */
    private var written = 0L
    private val unplugged = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) = interrupted()
    }

    private fun format(channel: Int) = AudioFormat.Builder().setSampleRate(PhoneTalk.RATE)
        .setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(channel).build()

    override fun begin() {
        val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(attributes)
            .setOnAudioFocusChangeListener { change -> if (change < 0) interrupted() }.build()
        check(manager.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED)
        focus = request
        ContextCompat.registerReceiver(app, unplugged, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), ContextCompat.RECEIVER_NOT_EXPORTED)
        listening = true
        val minimum = AudioTrack.getMinBufferSize(PhoneTalk.RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        check(minimum > 0)
        val track = AudioTrack.Builder().setAudioAttributes(attributes).setAudioFormat(format(AudioFormat.CHANNEL_OUT_MONO))
            .setBufferSizeInBytes(maxOf(minimum, PhoneTalk.FRAME_BYTES * 2)).setTransferMode(AudioTrack.MODE_STREAM).build()
        player = track
        track.play()
    }

    override suspend fun capture(consume: suspend (ByteArray) -> Unit): Unit = withContext(Dispatchers.IO) {
        if (ContextCompat.checkSelfPermission(app, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED)
            error("Microphone permission is required")
        val minimum = AudioRecord.getMinBufferSize(PhoneTalk.RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        check(minimum > 0)
        val mic = AudioRecord.Builder().setAudioSource(MediaRecorder.AudioSource.VOICE_COMMUNICATION)
            .setAudioFormat(format(AudioFormat.CHANNEL_IN_MONO)).setBufferSizeInBytes(maxOf(minimum, PhoneTalk.FRAME_BYTES * 4)).build()
        var echo: AcousticEchoCanceler? = null
        try {
            if (AcousticEchoCanceler.isAvailable()) {
                echo = runCatching { AcousticEchoCanceler.create(mic.audioSessionId) }.getOrNull()
                runCatching { echo?.setEnabled(true) }
            }
            mic.startRecording()
            check(mic.recordingState == AudioRecord.RECORDSTATE_RECORDING)
            while (isActive) {
                val frame = ByteArray(PhoneTalk.FRAME_BYTES)
                var n = 0
                while (n < frame.size) {
                    ensureActive()
                    val count = mic.read(frame, n, frame.size - n, AudioRecord.READ_NON_BLOCKING)
                    check(count >= 0)
                    if (count == 0) delay(8) else n += count
                }
                ensureActive()
                consume(frame)
            }
        } finally {
            runCatching { mic.stop() }
            runCatching { echo?.release() }
            mic.release()
        }
    }

    override suspend fun play(pcm: ByteArray) {
        val track = requireNotNull(player)
        var at = 0
        while (at < pcm.size) {
            val taken = track.write(pcm, at, pcm.size - at, AudioTrack.WRITE_NON_BLOCKING)
            check(taken >= 0)
            if (taken == 0) delay(8) else { at += taken; written += taken / 2 }
        }
    }
    override fun ahead() = player?.let { (written - it.playbackHeadPosition.toLong()).coerceAtLeast(0) / PhoneTalk.RATE.toDouble() } ?: 0.0
    override fun flush() {
        player?.let { it.pause(); it.flush(); it.play() }
        written = 0
    }
    override fun close() {
        player?.let { runCatching { it.pause(); it.flush() }; it.release() }
        player = null
        if (listening) app.unregisterReceiver(unplugged)
        listening = false
        focus?.let { manager.abandonAudioFocusRequest(it) }
        focus = null
    }
}
