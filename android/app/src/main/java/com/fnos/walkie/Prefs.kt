package com.fnos.walkie

import android.content.Context

data class Config(
    val server: String,
    val room: String,
    val name: String,
    val pin: String
)

/**
 * 本机配置存储。口令只保存在应用私有目录的 SharedPreferences 中，
 * 不参与备份（Manifest 里 allowBackup=false），也不上传到任何地方。
 */
object Prefs {
    private const val FILE = "walkie"

    fun load(ctx: Context): Config {
        val sp = ctx.getSharedPreferences(FILE, Context.MODE_PRIVATE)
        return Config(
            server = sp.getString("server", "") ?: "",
            room = sp.getString("room", "main") ?: "main",
            name = sp.getString("name", "") ?: "",
            pin = sp.getString("pin", "") ?: ""
        )
    }

    fun save(ctx: Context, cfg: Config) {
        ctx.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit()
            .putString("server", cfg.server)
            .putString("room", cfg.room)
            .putString("name", cfg.name)
            .putString("pin", cfg.pin)
            .apply()
    }

    /**
     * 把用户输入规整成 WebSocket 地址：
     *   walkie.example.com            -> wss://walkie.example.com/ws
     *   https://walkie.example.com    -> wss://walkie.example.com/ws
     *   192.168.1.10:28088             -> wss://192.168.1.10:28088/ws
     *   ws://192.168.1.10:28088/ws     -> 原样保留
     */
    fun normalizeWsUrl(raw: String): String {
        var s = raw.trim()
        if (s.isEmpty()) return ""
        s = when {
            s.startsWith("wss://") -> s
            s.startsWith("ws://") -> s
            s.startsWith("https://") -> "wss://" + s.removePrefix("https://")
            s.startsWith("http://") -> "ws://" + s.removePrefix("http://")
            else -> "wss://" + s
        }
        while (s.endsWith("/")) s = s.dropLast(1)
        if (!s.endsWith("/ws")) s = "$s/ws"
        return s
    }
}
