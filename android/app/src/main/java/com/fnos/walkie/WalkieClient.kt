package com.fnos.walkie

import android.util.Log
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * 与服务端通信：JSON 控制消息 + 二进制 PCM 帧。
 *
 * 二进制帧格式（与 Web 端一致）：
 *   [0]=0x01 帧类型  [1]=保留  [2..3]=序号(u16LE)  [4..]=int16 PCM
 */
class WalkieClient(
    private val url: String,
    private val room: String,
    private val name: String,
    private val pin: String,
    private val listener: Listener
) {

    interface Listener {
        fun onState(state: State, detail: String)
        fun onTalker(who: String?)
        fun onPttGranted()
        fun onPttDenied(by: String)
        fun onAudio(frame: ByteArray)
    }

    enum class State { CONNECTING, CONNECTED, JOINED, ERROR, CLOSED }

    private val http = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .writeTimeout(10, TimeUnit.SECONDS)
        .pingInterval(20, TimeUnit.SECONDS)   // 保活，防中间设备掐断空闲连接
        .retryOnConnectionFailure(true)
        .build()

    @Volatile
    private var ws: WebSocket? = null

    @Volatile
    private var closed = false

    private var seq = 0

    fun connect() {
        closed = false
        listener.onState(State.CONNECTING, "连接中…")

        val request = try {
            Request.Builder().url(url).build()
        } catch (e: Exception) {
            listener.onState(State.ERROR, "服务器地址无效：" + e.message)
            return
        }

        ws = http.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                listener.onState(State.CONNECTED, "已连接，正在进入频道…")
                val join = JSONObject()
                    .put("t", "join")
                    .put("room", room)
                    .put("name", name)
                    .put("pin", pin)
                webSocket.send(join.toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                handleControl(text)
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                if (bytes.size > 4) listener.onAudio(bytes.toByteArray())
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (!closed) {
                    Log.w("WalkieClient", "connection failure", t)
                    listener.onState(State.ERROR, t.message ?: "连接断开")
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (!closed) listener.onState(State.CLOSED, reason.ifEmpty { "连接已关闭" })
            }
        })
    }

    private fun handleControl(text: String) {
        val obj = try {
            JSONObject(text)
        } catch (e: Exception) {
            return
        }
        when (obj.optString("t")) {
            "joined" -> listener.onState(State.JOINED, "已进入频道")
            "talker" -> listener.onTalker(obj.optString("name", "对方"))
            "talker_end" -> listener.onTalker(null)
            "ptt_granted" -> listener.onPttGranted()
            "ptt_denied" -> listener.onPttDenied(obj.optString("by", "对方"))
            "error" -> listener.onState(State.ERROR, obj.optString("msg", "操作失败"))
            "sys", "peers", "pong", "hello" -> { /* 无需处理 */ }
        }
    }

    fun requestTalk() {
        ws?.send("{\"t\":\"ptt_start\"}")
    }

    fun stopTalk() {
        ws?.send("{\"t\":\"ptt_stop\"}")
    }

    /** 把一帧 PCM 打包成协议帧并发出去 */
    fun sendAudio(pcm: ByteArray) {
        val socket = ws ?: return
        val frame = ByteArray(4 + pcm.size)
        frame[0] = 0x01
        frame[1] = 0x00
        val s = seq++ and 0xFFFF
        frame[2] = (s and 0xFF).toByte()
        frame[3] = ((s shr 8) and 0xFF).toByte()
        System.arraycopy(pcm, 0, frame, 4, pcm.size)
        try {
            socket.send(ByteString.of(*frame))
        } catch (e: Exception) {
            Log.w("WalkieClient", "send failed", e)
        }
    }

    fun close() {
        closed = true
        try {
            ws?.close(1000, "bye")
        } catch (e: Exception) {
            // ignore
        }
        ws = null
        try {
            http.dispatcher.executorService.shutdown()
            http.connectionPool.evictAll()
        } catch (e: Exception) {
            // ignore
        }
    }
}
