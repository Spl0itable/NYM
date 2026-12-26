package com.nym.bar

import android.app.Activity
import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Build
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.view.WindowManager
import java.nio.ByteBuffer
import java.nio.ByteOrder

class NymCallScreen(private val activity: Activity) {
    private var proximity: PowerManager.WakeLock? = null
    private var tone: AudioTrack? = null
    private var vibrating = false

    fun setScreen(nearEar: Boolean, stayAwake: Boolean) {
        if (stayAwake) {
            activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else {
            activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
        if (nearEar) holdProximity() else dropProximity()
    }

    private fun holdProximity() {
        val held = proximity
        if (held != null && held.isHeld) return
        val power = activity.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
        val sensors = activity.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
        if (sensors?.getDefaultSensor(Sensor.TYPE_PROXIMITY) == null) return
        if (!power.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) return
        try {
            val lock = power.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "nymchat:call-ear")
            lock.setReferenceCounted(false)
            lock.acquire(MAX_CALL_MS)
            proximity = lock
        } catch (t: Throwable) {
            proximity = null
        }
    }

    private fun dropProximity() {
        val lock = proximity ?: return
        proximity = null
        try {
            if (lock.isHeld) lock.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY)
        } catch (t: Throwable) {
        }
    }

    fun useCallVolume(on: Boolean) {
        activity.volumeControlStream =
            if (on) AudioManager.STREAM_VOICE_CALL else AudioManager.USE_DEFAULT_STREAM_TYPE
    }

    fun playTone(wav: ByteArray, ringing: Boolean): Boolean {
        stopTone()
        if (ringing) vibrate()
        val pcm = Wav.read(wav) ?: return false
        val attributes = AudioAttributes.Builder()
            .setUsage(
                if (ringing) AudioAttributes.USAGE_NOTIFICATION_RINGTONE
                else AudioAttributes.USAGE_VOICE_COMMUNICATION
            )
            .setContentType(
                if (ringing) AudioAttributes.CONTENT_TYPE_SONIFICATION
                else AudioAttributes.CONTENT_TYPE_SPEECH
            )
            .build()
        val format = AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setSampleRate(pcm.rate)
            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
            .build()
        return try {
            val track = AudioTrack(
                attributes,
                format,
                pcm.samples.size * 2,
                AudioTrack.MODE_STATIC,
                AudioManager.AUDIO_SESSION_ID_GENERATE,
            )
            if (track.write(pcm.samples, 0, pcm.samples.size) <= 0) {
                track.release()
                return false
            }
            track.play()
            tone = track
            true
        } catch (t: Throwable) {
            false
        }
    }

    fun stopTone() {
        val track = tone
        tone = null
        if (track != null) {
            try {
                track.pause()
                track.flush()
            } catch (t: Throwable) {
            }
            track.release()
        }
        if (vibrating) {
            vibrating = false
            try {
                (activity.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator)?.cancel()
            } catch (t: Throwable) {
            }
        }
    }

    private fun vibrate() {
        val audio = activity.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
        if (audio.ringerMode == AudioManager.RINGER_MODE_SILENT) return
        val vibrator = activity.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator ?: return
        if (!vibrator.hasVibrator()) return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(VibrationEffect.createOneShot(RING_VIBRATE_MS, VibrationEffect.DEFAULT_AMPLITUDE))
            } else {
                @Suppress("DEPRECATION")
                vibrator.vibrate(RING_VIBRATE_MS)
            }
            vibrating = true
        } catch (t: Throwable) {
        }
    }

    fun release() {
        dropProximity()
        stopTone()
    }

    class Pcm(val rate: Int, val samples: ShortArray)

    object Wav {
        fun read(wav: ByteArray): Pcm? {
            if (wav.size < 46) return null
            val data = ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN)
            if (data.getInt(0) != 0x46464952 || data.getInt(8) != 0x45564157) return null
            var at = 12
            var rate = 0
            while (at + 8 <= wav.size) {
                val id = data.getInt(at)
                val size = data.getInt(at + 4)
                val body = at + 8
                if (size < 0 || body + size > wav.size) return null
                if (id == 0x20746d66) {
                    if (size < 16 || data.getShort(body).toInt() != 1) return null
                    if (data.getShort(body + 2).toInt() != 1 || data.getShort(body + 14).toInt() != 16) return null
                    rate = data.getInt(body + 4)
                } else if (id == 0x61746164) {
                    if (rate <= 0) return null
                    val samples = ShortArray(size / 2)
                    for (i in samples.indices) samples[i] = data.getShort(body + i * 2)
                    return Pcm(rate, samples)
                }
                at = body + size + (size and 1)
            }
            return null
        }
    }

    companion object {
        private const val MAX_CALL_MS = 6 * 60 * 60 * 1000L
        private const val RING_VIBRATE_MS = 700L
    }
}
