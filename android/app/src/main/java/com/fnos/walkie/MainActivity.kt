package com.fnos.walkie

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import android.widget.Toast

/**
 * 配置页：填服务器 / 频道 / 昵称 / 口令，逐步申请权限后启动悬浮窗服务。
 */
class MainActivity : Activity() {

    companion object {
        private const val REQ_AUDIO = 21
        private const val REQ_NOTIF = 22
    }

    private lateinit var editServer: EditText
    private lateinit var editRoom: EditText
    private lateinit var editName: EditText
    private lateinit var editPin: EditText
    private lateinit var btnStart: Button
    private lateinit var textStatus: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        editServer = findViewById(R.id.editServer)
        editRoom = findViewById(R.id.editRoom)
        editName = findViewById(R.id.editName)
        editPin = findViewById(R.id.editPin)
        btnStart = findViewById(R.id.btnStart)
        textStatus = findViewById(R.id.textStatus)

        val cfg = Prefs.load(this)
        editServer.setText(cfg.server)
        editRoom.setText(cfg.room)
        editName.setText(cfg.name)
        editPin.setText(cfg.pin)

        btnStart.setOnClickListener { startOverlay() }
        refreshStatus()
    }

    override fun onResume() {
        super.onResume()
        refreshStatus()
    }

    private fun refreshStatus() {
        val micOk = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        val overlayOk = Settings.canDrawOverlays(this)
        val notifOk = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }

        val sb = StringBuilder()
        sb.append(if (micOk) "✅ 录音" else "❌ 录音")
        sb.append("    ")
        sb.append(if (overlayOk) "✅ 悬浮窗" else "❌ 悬浮窗")
        sb.append("    ")
        sb.append(if (notifOk) "✅ 通知" else "❌ 通知")
        if (OverlayService.running) sb.append("\n对讲服务运行中，悬浮球在屏幕左上角")
        textStatus.text = sb.toString()
        btnStart.text = if (OverlayService.running) {
            getString(R.string.action_stop)
        } else {
            getString(R.string.action_start)
        }
    }

    private fun startOverlay() {
        if (OverlayService.running) {
            stopService(Intent(this, OverlayService::class.java))
            Toast.makeText(this, "已停止对讲", Toast.LENGTH_SHORT).show()
            btnStart.postDelayed({ refreshStatus() }, 300)
            return
        }

        val server = editServer.text.toString().trim()
        val room = editRoom.text.toString().trim().ifEmpty { "main" }
        val name = editName.text.toString().trim().ifEmpty { "手机" }
        val pin = editPin.text.toString().trim()

        if (server.isEmpty()) {
            Toast.makeText(this, "请填写服务器地址", Toast.LENGTH_SHORT).show()
            return
        }
        Prefs.save(this, Config(server, room, name, pin))

        // 权限按顺序申请：录音 → 通知 → 悬浮窗，任意一步授权后回到这里继续
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_AUDIO)
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQ_NOTIF)
            return
        }
        if (!Settings.canDrawOverlays(this)) {
            Toast.makeText(this, "请打开「显示在其他应用上层」开关", Toast.LENGTH_LONG).show()
            try {
                startActivity(
                    Intent(
                        Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                        Uri.parse("package:" + packageName)
                    )
                )
            } catch (e: Exception) {
                startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION))
            }
            return
        }

        launchService(server, room, name, pin)
    }

    private fun launchService(server: String, room: String, name: String, pin: String) {
        val intent = Intent(this, OverlayService::class.java).apply {
            action = OverlayService.ACTION_START
            putExtra(OverlayService.EXTRA_SERVER, server)
            putExtra(OverlayService.EXTRA_ROOM, room)
            putExtra(OverlayService.EXTRA_NAME, name)
            putExtra(OverlayService.EXTRA_PIN, pin)
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(intent)
            } else {
                startService(intent)
            }
            Toast.makeText(this, "悬浮球已开启，可切到其它应用使用", Toast.LENGTH_SHORT).show()
        } catch (e: Exception) {
            Toast.makeText(this, "启动失败：" + e.message, Toast.LENGTH_LONG).show()
        }
        btnStart.postDelayed({ refreshStatus() }, 600)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQ_AUDIO && requestCode != REQ_NOTIF) return

        if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            startOverlay()   // 继续走下一步
        } else {
            Toast.makeText(this, "缺少权限，无法对讲", Toast.LENGTH_LONG).show()
            refreshStatus()
        }
    }
}
