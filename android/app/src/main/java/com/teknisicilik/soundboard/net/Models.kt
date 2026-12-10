package com.teknisicilik.soundboard.net

import org.json.JSONObject

const val DEFAULT_PORT = 4460
const val DISCOVERY_PORT = 4461

data class Bank(val id: String, val name: String, val color: String)

data class Sound(
    val id: String,
    val bankId: String,
    val name: String,
    val emoji: String,
    val color: String,
    val volume: Float,
    val mode: String,
    val duration: Double,
    val hotkey: String,
)

data class Library(
    val banks: List<Bank> = emptyList(),
    val sounds: List<Sound> = emptyList(),
    val master: Float = 1f,
)

/** A sound that is playing on the PC. [receivedAtNanos] lets the UI extrapolate progress. */
data class Playing(
    val id: String,
    val pos: Double,
    val dur: Double,
    val loop: Boolean,
    val receivedAtNanos: Long,
)

/** Where to connect. USB = localhost through `adb reverse`, no PIN needed. */
data class Target(
    val host: String,
    val port: Int = DEFAULT_PORT,
    val pin: String = "",
    val usb: Boolean = false,
    val label: String = host,
)

data class DiscoveredServer(val name: String, val host: String, val port: Int)

sealed interface ConnState {
    data object Idle : ConnState
    data class Connecting(val target: Target, val attempt: Int) : ConnState
    data class Connected(val target: Target, val serverName: String) : ConnState
    data class Failed(val target: Target, val message: String, val badPin: Boolean = false) : ConnState
}

fun parseLibrary(o: JSONObject): Library {
    val banks = o.optJSONArray("banks")?.let { arr ->
        (0 until arr.length()).map { i ->
            val b = arr.getJSONObject(i)
            Bank(b.optString("id"), b.optString("name"), b.optString("color", "#3b82f6"))
        }
    } ?: emptyList()
    val sounds = o.optJSONArray("sounds")?.let { arr ->
        (0 until arr.length()).map { i ->
            val s = arr.getJSONObject(i)
            Sound(
                id = s.optString("id"),
                bankId = s.optString("bankId"),
                name = s.optString("name"),
                emoji = s.optString("emoji"),
                color = s.optString("color", "#3b82f6"),
                volume = s.optDouble("volume", 1.0).toFloat(),
                mode = s.optString("mode", "restart"),
                duration = s.optDouble("duration", 0.0),
                hotkey = s.optString("hotkey"),
            )
        }
    } ?: emptyList()
    return Library(banks, sounds, o.optDouble("master", 1.0).toFloat())
}

/**
 * Accepts what the desktop QR shows (http://192.168.1.5:4460/?pin=123456) and a few
 * hand-typed variants (192.168.1.5, 192.168.1.5:4460).
 */
fun parseTarget(text: String, pinOverride: String? = null): Target? {
    val raw = text.trim()
    if (raw.isEmpty()) return null
    val withScheme = if (raw.contains("://")) raw else "http://$raw"
    val uri = runCatching { java.net.URI(withScheme) }.getOrNull() ?: return null
    val host = uri.host ?: return null
    val port = if (uri.port > 0) uri.port else DEFAULT_PORT
    val pin = pinOverride ?: (uri.rawQuery ?: "").split('&')
        .mapNotNull { kv -> kv.split('=', limit = 2).takeIf { it.size == 2 && it[0] == "pin" }?.get(1) }
        .firstOrNull().orEmpty()
    return Target(host = host, port = port, pin = pin)
}
