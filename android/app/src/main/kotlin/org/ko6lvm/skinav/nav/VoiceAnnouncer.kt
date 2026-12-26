package org.ko6lvm.skinav.nav

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale
import java.util.UUID

/**
 * Small, optional TTS helper with transient audio ducking for Bluetooth helmet audio.
 */
class VoiceAnnouncer(context: Context) {
    private val audioManager = context.getSystemService(AudioManager::class.java)
    private var ready = false
    private val focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
        .setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build()
        )
        .build()

    private var tts: TextToSpeech? = null

    init {
        tts = TextToSpeech(context.applicationContext) { status ->
            if (status == TextToSpeech.SUCCESS) {
                ttsReady()
            }
        }
    }

    private fun ttsReady() {
        val engine = tts ?: return
        engine.language = Locale.US
        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {}
            override fun onDone(utteranceId: String?) {
                audioManager?.abandonAudioFocusRequest(focusRequest)
            }
            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) {
                audioManager?.abandonAudioFocusRequest(focusRequest)
            }
        })
        ready = true
    }

    fun speak(text: String) {
        val engine = tts ?: return
        if (!ready || text.isBlank()) return
        audioManager?.requestAudioFocus(focusRequest)
        engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, UUID.randomUUID().toString())
    }

    fun shutdown() {
        audioManager?.abandonAudioFocusRequest(focusRequest)
        tts?.shutdown()
        tts = null
        ready = false
    }
}
