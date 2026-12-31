package com.fnos.walkie

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.view.Gravity
import android.view.LayoutInflater
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.ImageView
import android.widget.Toast
import kotlin.math.abs

/**
 * 系统级悬浮窗前台服务。
 *
 * 关键点：
 *  - Android 8.0+ 必须以前台服务运行，否则系统会杀掉悬浮窗；
 *  - 悬浮窗用 TYPE_APPLICATION_OVERLAY，需要用户授予「显示在其他应用上层」；
 *  - 按下 180ms 内没有移动才判定为「说话」，否则视为拖动，避免误触发录音。
 */
class OverlayService : Service() {

    companion object {
        const val ACTION_START = "com.fnos.walkie.action.START"
        const val ACTION_STOP = "com.fnos.walkie.action.STOP"
        const val EXTRA_SERVER = "server"
        const val EXTRA_ROOM = "room"
        const val EXTRA_NAME = "name"
        const val EXTRA_PIN = "pin"

        private const val CHANNEL_ID = "walkie"
        private const val NOTIF_ID = 1001
        private const val TAG = "OverlayService"
        private const val TAP_DELAY_MS = 180L
        private const val DRAG_SLOP_DP = 12

        @Volatile
        var running = false
            private set
    }

    private lateinit var wm: WindowManager
    private var bubble: View? = null
    private var params: WindowManager.LayoutParams? = null
    private var client: WalkieClient? = null
    private var audio: AudioEngine? = null
    private val main = Handler(Looper.getMainLooper())

    private var talking = false
    private var pendingTalk: Runnable? = null
    private var downRawX = 0f
    private var downRawY = 0f
    private var startX = 0
    private var startY = 0
    private var dragging = false

    private val idleFill = Color.parseColor("#CC1B2A45")
    private val idleStroke = Color.parseColor("#662EE6A8")
    private val pendingFill = Color.parseColor("#CC4A3D12")
    private val pendingStroke = Color.parseColor("#FFFFB020")
    private val talkFill = Color.parseColor("#CC126E52")
    private val talkStroke = Color.parseColor("#FF2EE6A8")
    private val remoteFill = Color.parseColor("#CC132A4A")
    private val remoteStroke = Color.parseColor("#FF4EA8FF")

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent != null && intent.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }

        // 必须在 5 秒内进入前台，否则系统会抛 ANR
        startForegroundCompat()

        val server = intent?.getStringExtra(EXTRA_SERVER) ?: ""
        val room = intent?.getStringExtra(EXTRA_ROOM) ?: "main"
        val name = intent?.getStringExtra(EXTRA_NAME) ?: "手机"
        val pin = intent?.getStringExtra(EXTRA_PIN) ?: ""

        if (client == null) {
            if (!showBubble()) {
                stopSelf()
                return START_NOT_STICKY
            }
            connect(server, room, name, pin)
        }
        running = true
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        cancelPendingTalk()
        audio?.release()
        audio = null
        client?.close()
        client = null
        bubble?.let {
            try {
                wm.removeView(it)
            } catch (e: Exception) {
                // 视图可能已被系统移除
            }
        }
        bubble = null
        super.onDestroy()
    }

    // ---------------------------------------------------------------- 前台通知

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val channel = NotificationChannel(
                CHANNEL_ID,
                getString(R.string.notif_channel),
                NotificationManager.IMPORTANCE_LOW
            )
            channel.setShowBadge(false)
            nm.createNotificationChannel(channel)
        }
    }

    private fun startForegroundCompat() {
        val openIntent = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val stopIntent = PendingIntent.getService(
            this, 1,
            Intent(this, OverlayService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val builder = Notification.Builder(this, CHANNEL_ID)
        val notification = builder
            .setContentTitle(getString(R.string.notif_title))
            .setContentText(getString(R.string.notif_text))
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentIntent(openIntent)
            .setOngoing(true)
            .addAction(
                Notification.Action.Builder(
                    Icon.createWithResource(this, android.R.drawable.ic_menu_close_clear_cancel),
                    "停止",
                    stopIntent
                ).build()
            )
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        } else {
            startForeground(NOTIF_ID, notification)
        }
    }

    // ---------------------------------------------------------------- 悬浮球

    private fun showBubble(): Boolean {
        if (bubble != null) return true
        if (!Settings.canDrawOverlays(this)) {
            toast("没有悬浮窗权限，请先在应用里授予")
            return false
        }

        val view = LayoutInflater.from(this).inflate(R.layout.overlay_bubble, null)
        val size = dp(64)
        val lp = WindowManager.LayoutParams(
            size,
            size,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        )
        lp.gravity = Gravity.TOP or Gravity.START
        lp.x = dp(12)
        lp.y = dp(220)

        view.setOnTouchListener { _, event ->
            handleTouch(event)
            true
        }

        try {
            wm.addView(view, lp)
        } catch (e: Exception) {
            Log.e(TAG, "addView failed", e)
            toast("悬浮窗创建失败：" + e.message)
            return false
        }

        bubble = view
        params = lp
        paint(idleFill, idleStroke)
        return true
    }

    private fun handleTouch(event: MotionEvent) {
        val lp = params ?: return
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downRawX = event.rawX
                downRawY = event.rawY
                startX = lp.x
                startY = lp.y
                dragging = false
                val task = Runnable { beginTalk() }
                pendingTalk = task
                main.postDelayed(task, TAP_DELAY_MS)
            }

            MotionEvent.ACTION_MOVE -> {
                val dx = event.rawX - downRawX
                val dy = event.rawY - downRawY
                if (!dragging && (abs(dx) > dp(DRAG_SLOP_DP) || abs(dy) > dp(DRAG_SLOP_DP))) {
                    dragging = true
                    cancelPendingTalk()
                }
                if (dragging) {
                    lp.x = startX + dx.toInt()
                    lp.y = startY + dy.toInt()
                    try {
                        wm.updateViewLayout(bubble, lp)
                    } catch (e: Exception) {
                        // 视图已销毁
                    }
                }
            }

            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                cancelPendingTalk()
                if (talking) endTalk()
            }
        }
    }

    private fun cancelPendingTalk() {
        pendingTalk?.let { main.removeCallbacks(it) }
        pendingTalk = null
    }

    private fun beginTalk() {
        if (talking) return
        talking = true
        paint(pendingFill, pendingStroke)
        client?.requestTalk()
    }

    private fun endTalk() {
        if (!talking) return
        talking = false
        audio?.stopCapture()
        client?.stopTalk()
        paint(idleFill, idleStroke)
    }

    private fun paint(fill: Int, stroke: Int) {
        val view = bubble ?: return
        val bg = GradientDrawable()
        bg.shape = GradientDrawable.OVAL
        bg.setColor(fill)
        bg.setStroke(dp(3), stroke)
        main.post { view.background = bg }
    }

    // ---------------------------------------------------------------- 连接

    private fun connect(server: String, room: String, name: String, pin: String) {
        val url = Prefs.normalizeWsUrl(server)
        if (url.isEmpty()) {
            toast("服务器地址为空")
            return
        }

        if (audio == null) {
            audio = AudioEngine { pcm -> client?.sendAudio(pcm) }
        }
        audio?.startPlayback()

        val c = WalkieClient(url, room, name, pin, object : WalkieClient.Listener {
            override fun onState(state: WalkieClient.State, detail: String) {
                main.post { onClientState(state, detail) }
            }

            override fun onTalker(who: String?) {
                main.post {
                    if (!talking) {
                        if (who != null) paint(remoteFill, remoteStroke) else paint(idleFill, idleStroke)
                    }
                }
            }

            override fun onPttGranted() {
                main.post { onGranted() }
            }

            override fun onPttDenied(by: String) {
                main.post { onDenied(by) }
            }

            override fun onAudio(frame: ByteArray) {
                audio?.enqueue(frame)
            }
        })
        client = c
        c.connect()
    }

    private fun onClientState(state: WalkieClient.State, detail: String) {
        when (state) {
            WalkieClient.State.JOINED -> toast("已进入频道")
            WalkieClient.State.ERROR -> toast(detail)
            else -> Unit
        }
    }

    private fun onGranted() {
        // 用户在等待期间已经松手：直接归还发言权
        if (!talking) {
            client?.stopTalk()
            return
        }
        val ok = audio?.startCapture() ?: false
        if (!ok) {
            talking = false
            client?.stopTalk()
            paint(idleFill, idleStroke)
            toast("麦克风不可用，请检查录音权限")
            return
        }
        paint(talkFill, talkStroke)
    }

    private fun onDenied(by: String) {
        talking = false
        audio?.stopCapture()
        paint(idleFill, idleStroke)
        toast(by + " 正在讲话")
    }

    // ---------------------------------------------------------------- 工具

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun toast(text: String) {
        main.post { Toast.makeText(applicationContext, text, Toast.LENGTH_SHORT).show() }
    }
}
