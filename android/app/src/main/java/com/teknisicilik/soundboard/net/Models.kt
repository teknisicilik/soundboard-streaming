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

// ---- OBS remote ------------------------------------------------------------

data class ObsInput(val name: String, val muted: Boolean, val vol: Float)
data class ObsItem(val id: Int, val name: String, val enabled: Boolean, val group: Boolean)

data class ObsState(
    val enabled: Boolean = false,
    val state: String = "off", // off | connecting | connected | error
    val error: String = "",
    val scenes: List<String> = emptyList(),
    val program: String = "",
    val preview: String = "",
    val studio: Boolean = false,
    val streamActive: Boolean = false,
    val streamReconnecting: Boolean = false,
    val streamTime: Long = 0,
    val streamKbps: Int = 0,
    val streamDropped: Double = 0.0,
    val recordActive: Boolean = false,
    val recordPaused: Boolean = false,
    val recordTime: Long = 0,
    val replayAvailable: Boolean = false,
    val replayActive: Boolean = false,
    val vcamAvailable: Boolean = false,
    val vcamActive: Boolean = false,
    val inputs: List<ObsInput> = emptyList(),
    val items: List<ObsItem> = emptyList(),
    val cpu: Double = 0.0,
    val fps: Double = 0.0,
) {
    val connected get() = state == "connected"
}

fun parseObs(o: JSONObject): ObsState {
    fun strings(key: String) = o.optJSONArray(key)?.let { a -> (0 until a.length()).map { a.optString(it) } } ?: emptyList()
    val stream = o.optJSONObject("stream") ?: JSONObject()
    val record = o.optJSONObject("record") ?: JSONObject()
    val replay = o.optJSONObject("replay") ?: JSONObject()
    val vcam = o.optJSONObject("vcam") ?: JSONObject()
    val stats = o.optJSONObject("stats") ?: JSONObject()
    val inputs = o.optJSONArray("inputs")?.let { a ->
        (0 until a.length()).map { i ->
            val x = a.getJSONObject(i)
            ObsInput(x.optString("name"), x.optBoolean("muted"), x.optDouble("vol", 1.0).toFloat())
        }
    } ?: emptyList()
    val items = o.optJSONArray("items")?.let { a ->
        (0 until a.length()).map { i ->
            val x = a.getJSONObject(i)
            ObsItem(x.optInt("id"), x.optString("name"), x.optBoolean("enabled"), x.optBoolean("group"))
        }
    } ?: emptyList()
    return ObsState(
        enabled = o.optBoolean("enabled"),
        state = o.optString("state", "off"),
        error = o.optString("error"),
        scenes = strings("scenes"),
        program = o.optString("program"),
        preview = o.optString("preview"),
        studio = o.optBoolean("studio"),
        streamActive = stream.optBoolean("active"),
        streamReconnecting = stream.optBoolean("reconnecting"),
        streamTime = stream.optLong("time"),
        streamKbps = stream.optInt("kbps"),
        streamDropped = stream.optDouble("dropped", 0.0),
        recordActive = record.optBoolean("active"),
        recordPaused = record.optBoolean("paused"),
        recordTime = record.optLong("time"),
        replayAvailable = replay.optBoolean("available"),
        replayActive = replay.optBoolean("active"),
        vcamAvailable = vcam.optBoolean("available"),
        vcamActive = vcam.optBoolean("active"),
        inputs = inputs,
        items = items,
        cpu = stats.optDouble("cpu", 0.0),
        fps = stats.optDouble("fps", 0.0),
    )
}
