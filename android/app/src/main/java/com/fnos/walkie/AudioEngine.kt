package com.fnos.walkie

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.util.Log
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * 采集与播放。参数与 Web 端、服务端完全一致：16kHz / 单声道 / 16bit，一帧 80ms（1280 采样）。
 * 这样 Android App 和浏览器可以进同一个频道互相通话。
 */
class AudioEngine(private val onFrame: (ByteArray) -> Unit) {

    companion object {
        const val SAMPLE_RATE = 16000
        const val FRAME_SAMPLES = 1280
        const val FRAME_BYTES = FRAME_SAMPLES * 2
        private const val TAG = "AudioEngine"
    }

    private var record: AudioRecord? = null
    private var captureThread: Thread? = null
    @Volatile private var capturing = false

    private var track: AudioTrack? = null
    private val playQueue = LinkedBlockingQueue<ByteArray>()
    private var playThread: Thread? = null
    @Volatile private var playing = false

    // ------------------------------------------------------------ 采集

    @SuppressLint("MissingPermission")
    fun startCapture(): Boolean {
        if (capturing) return true

        val minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        if (minBuf <= 0) {
            Log.e(TAG, "getMinBufferSize failed: " + minBuf)
            return false
        }

        val rec = try {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                maxOf(minBuf, FRAME_BYTES * 4)
            )
        } catch (e: Exception) {
            Log.e(TAG, "AudioRecord init failed", e)
            return false
        }

        if (rec.state != AudioRecord.STATE_INITIALIZED) {
            rec.release()
            return false
        }

        record = rec
        capturing = true
        rec.startRecording()

        captureThread = Thread {
            val shorts = ShortArray(FRAME_SAMPLES)
            val bytes = ByteArray(FRAME_BYTES)
            while (capturing) {
                val n = try {
                    rec.read(shorts, 0, FRAME_SAMPLES)
                } catch (e: Exception) {
                    -1
                }
                if (n < FRAME_SAMPLES) {
                    if (n < 0) break
                    continue
                }
                var i = 0
                while (i < FRAME_SAMPLES) {
                    val v = shorts[i].toInt()
                    bytes[i * 2] = (v and 0xFF).toByte()
                    bytes[i * 2 + 1] = ((v shr 8) and 0xFF).toByte()
                    i++
                }
                onFrame(bytes.copyOf())
            }
        }.also {
            it.name = "walkie-capture"
            it.start()
        }
        return true
    }

    fun stopCapture() {
        capturing = false
        captureThread?.let {
            try {
                it.join(500)
            } catch (e: InterruptedException) {
                Thread.currentThread().interrupt()
            }
        }
        captureThread = null
        record?.let {
            try {
                it.stop()
            } catch (e: Exception) {
                // 已经停止时 stop 会抛，忽略
            }
            it.release()
        }
        record = null
    }

    // ------------------------------------------------------------ 播放

    fun startPlayback() {
        if (playing) return

        val minBuf = AudioTrack.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_OUT_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        if (minBuf <= 0) {
            Log.e(TAG, "AudioTrack minBuffer failed: " + minBuf)
            return
        }

        val tr = try {
            AudioTrack(
                AudioManager.STREAM_MUSIC,
                SAMPLE_RATE,
                AudioFormat.CHANNEL_OUT_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                maxOf(minBuf, FRAME_BYTES * 8),
                AudioTrack.MODE_STREAM
            )
        } catch (e: Exception) {
            Log.e(TAG, "AudioTrack init failed", e)
            return
        }

        if (tr.state != AudioTrack.STATE_INITIALIZED) {
            tr.release()
            return
        }

        track = tr
        playing = true
        tr.play()

        playThread = Thread {
            while (playing) {
                val frame = try {
                    playQueue.poll(200, TimeUnit.MILLISECONDS)
                } catch (e: InterruptedException) {
                    null
                } ?: continue
                try {
                    tr.write(frame, 0, frame.size)
                } catch (e: Exception) {
                    // 播放被打断时 write 会抛，忽略
                }
            }
        }.also {
            it.name = "walkie-play"
            it.start()
        }
    }

    /** 入队播放；队列上限 8 帧（约 640ms），超出丢最旧的，防止延迟越积越大 */
    fun enqueue(frame: ByteArray) {
        if (!playing) return
        while (playQueue.size > 8) playQueue.poll()
        playQueue.offer(frame)
    }

    fun flushPlayback() {
        playQueue.clear()
    }

    fun release() {
        stopCapture()
        playing = false
        playThread?.let {
            try {
                it.join(500)
            } catch (e: InterruptedException) {
                Thread.currentThread().interrupt()
            }
        }
        playThread = null
        track?.let {
            try {
                it.stop()
            } catch (e: Exception) {
                // ignore
            }
            it.release()
        }
        track = null
        playQueue.clear()
    }
}
