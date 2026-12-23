package com.waifucave.moss.phone.ui

import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.LocaleList
import android.speech.ModelDownloadListener
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.annotation.RequiresApi
import com.waifucave.moss.phone.vm.DictationEar
import com.waifucave.moss.phone.vm.DictationHeard
import com.waifucave.moss.phone.vm.DictationRefusal
import com.waifucave.moss.phone.vm.DictationText
import java.util.Locale

/** The phone's own recogniser that runs on the phone (Android 12 and newer, where the phone has one): no key, no account, and no sound
 *  leaves it. Never the ordinary one, which may send the sound away; `EXTRA_PREFER_OFFLINE` alone promises nothing.
 *
 *  Android's recogniser stops at a pause, so it listens again by itself until the person stops it, or says nothing for a while. */
class SystemEar(private val context: Context) : DictationEar {
    override val here: Boolean by lazy { Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(context) }

    private var recogniser: SpeechRecognizer? = null
    private var focus: AudioFocusRequest? = null
    private var tell: (DictationHeard) -> Unit = {}
    private var intent = Intent()
    private var kept = ""
    private var guess = ""
    private var heardAny = false
    private var ending = false
    private var silences = 0

    override fun begin(heard: (DictationHeard) -> Unit) {
        drop()
        tell = heard
        kept = ""; guess = ""; heardAny = false; ending = false; silences = 0
        if (Build.VERSION.SDK_INT < 31 || !here) return refuse(DictationRefusal.language)
        val r = runCatching { SpeechRecognizer.createOnDeviceSpeechRecognizer(context) }.getOrNull() ?: return refuse(DictationRefusal.busy)
        recogniser = r
        r.setRecognitionListener(listener)
        val mine = LocaleList.getDefault().let { list -> (0 until list.size()).map { list[it] } }.ifEmpty { listOf(Locale.getDefault()) }
        intent = request(mine.first().toLanguageTag())
        if (Build.VERSION.SDK_INT >= 33) checkLanguage(r, mine) else listen()
    }

    override fun end() {
        val r = recogniser ?: return finish()
        ending = true
        r.stopListening()
    }

    override fun drop() {
        tell = {}
        recogniser?.let { runCatching { it.cancel() }; runCatching { it.destroy() } }
        recogniser = null
        focus?.let { audio.abandonAudioFocusRequest(it) }
        focus = null
    }

    private val audio get() = context.getSystemService(AudioManager::class.java)

    private fun request(language: String) = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
        putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
        if (Build.VERSION.SDK_INT >= 33) {
            putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, RecognizerIntent.FORMATTING_OPTIMIZE_LATENCY)
            putExtra(RecognizerIntent.EXTRA_MASK_OFFENSIVE_WORDS, false)
        }
    }

    /** The first of the person's languages the phone has, else the first it can fetch. */
    @RequiresApi(33)
    private fun checkLanguage(r: SpeechRecognizer, mine: List<Locale>) {
        r.checkRecognitionSupport(intent, context.mainExecutor, object : RecognitionSupportCallback {
            override fun onSupportResult(support: RecognitionSupport) {
                if (recogniser !== r) return
                pick(mine, support.installedOnDeviceLanguages)?.let { intent = request(it); return listen() }
                val fetch = pick(mine, support.pendingOnDeviceLanguages + support.supportedOnDeviceLanguages) ?: return refuse(DictationRefusal.language)
                intent = request(fetch)
                tell(DictationHeard.Getting)
                download(r)
            }
            // It won't say what it has: trying tells.
            override fun onError(error: Int) { if (recogniser === r) listen() }
        })
    }

    @RequiresApi(33)
    private fun download(r: SpeechRecognizer) {
        if (Build.VERSION.SDK_INT < 34) { r.triggerModelDownload(intent); return refuse(DictationRefusal.model) }
        r.triggerModelDownload(intent, context.mainExecutor, object : ModelDownloadListener {
            override fun onProgress(completedPercent: Int) {}
            override fun onSuccess() { if (recogniser === r) listen() }
            override fun onScheduled() { if (recogniser === r) refuse(DictationRefusal.model) }
            override fun onError(error: Int) { if (recogniser === r) refuse(DictationRefusal.model) }
        })
    }

    private fun listen() {
        val r = recogniser ?: return
        if (focus == null) {
            val ask = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
                .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                // A call, or another app that takes the sound: it is over, never silently deaf.
                .setOnAudioFocusChangeListener { if (it < 0) finish() }
                .build()
            if (audio.requestAudioFocus(ask) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return refuse(DictationRefusal.busy)
            focus = ask
        }
        r.startListening(intent)
    }

    private fun refuse(why: DictationRefusal) { val t = tell; drop(); t(DictationHeard.Refused(why)) }
    private fun finish() { val t = tell; drop(); t(DictationHeard.Done) }

    /** One stretch of speech is over; the next is listened for unless the person stopped. */
    private fun settle(words: String) {
        kept = DictationText.join(kept, words.trim()); guess = ""
        silences = if (words.isBlank()) silences + 1 else 0
        if (words.isNotBlank()) tell(DictationHeard.Words(kept, ""))
        if (ending || silences >= SILENCES) finish() else listen()
    }

    private val listener = object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) { heardAny = true; tell(DictationHeard.Listening) }
        override fun onBeginningOfSpeech() {}
        override fun onRmsChanged(rmsdB: Float) { tell(DictationHeard.Level((rmsdB + 2f) / 12f)) }
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {}
        override fun onPartialResults(partialResults: Bundle?) {
            val words = best(partialResults)
            if (words.isBlank()) return
            guess = words
            tell(DictationHeard.Words(kept, words))
        }
        override fun onResults(results: Bundle?) = settle(best(results).ifBlank { guess })
        override fun onError(error: Int) {
            when (error) {
                SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> settle(guess)
                SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> refuse(DictationRefusal.microphone)
                SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED -> refuse(DictationRefusal.language)
                SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> refuse(DictationRefusal.model)
                else -> if (heardAny) finish() else refuse(DictationRefusal.busy)
            }
        }
        override fun onEvent(eventType: Int, params: Bundle?) {}
    }

    private fun best(b: Bundle?): String = b?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()

    companion object {
        /** How often in a row it may hear nothing before it stops by itself (each is some seconds). */
        private const val SILENCES = 5

        /** The phone's name for the first of `mine` it has: the same language and region, else the same language. */
        internal fun pick(mine: List<Locale>, has: List<String>): String? {
            for (l in mine) {
                val tag = l.toLanguageTag()
                has.firstOrNull { it.replace('_', '-').equals(tag, ignoreCase = true) }?.let { return it }
                has.firstOrNull { Locale.forLanguageTag(it.replace('_', '-')).language == l.language }?.let { return it }
            }
            return null
        }
    }
}
