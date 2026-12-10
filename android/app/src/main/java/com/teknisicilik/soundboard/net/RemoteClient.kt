package com.teknisicilik.soundboard.net

import android.os.Build
import android.os.SystemClock
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * WebSocket link to the desktop app. Reconnects by itself (unless the PIN was
 * rejected) and measures round-trip time with ping/pong.
 */
class RemoteClient(private val scope: CoroutineScope) {

    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(4, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.SECONDS)
        .pingInterval(15, TimeUnit.SECONDS)
        .build()

    private val _state = MutableStateFlow<ConnState>(ConnState.Idle)
    val state: StateFlow<ConnState> = _state.asStateFlow()

    private val _library = MutableStateFlow(Library())
    val library: StateFlow<Library> = _library.asStateFlow()

    private val _playing = MutableStateFlow<Map<String, Playing>>(emptyMap())
    val playing: StateFlow<Map<String, Playing>> = _playing.asStateFlow()

    private val _obs = MutableStateFlow<ObsState?>(null)
    /** null = the PC app is too old to offer OBS control. */
    val obs: StateFlow<ObsState?> = _obs.asStateFlow()

    private val _notices = MutableSharedFlow<String>(extraBufferCapacity = 8)
    val notices: SharedFlow<String> = _notices

    private val _pingMs = MutableStateFlow<Long?>(null)
    val pingMs: StateFlow<Long?> = _pingMs.asStateFlow()

    private var socket: WebSocket? = null
    private var target: Target? = null
    private var generation = 0
    private var attempt = 0
    private var reconnectJob: Job? = null
    private var pingJob: Job? = null

    fun connect(t: Target) {
        disconnect()
        target = t
        attempt = 0
        open()
    }

    fun disconnect() {
        generation++
        reconnectJob?.cancel()
        pingJob?.cancel()
        socket?.close(1000, "bye")
        socket = null
        target = null
        _state.value = ConnState.Idle
        _playing.value = emptyMap()
        _pingMs.value = null
        _obs.value = null
    }

    /** Retry now (e.g. app came back to the foreground). */
    fun retryNow() {
        val t = target ?: return
        if (_state.value is ConnState.Connected) return
        reconnectJob?.cancel()
        attempt = 0
        connectInternal(t)
    }

    private fun open() {
        val t = target ?: return
        connectInternal(t)
    }

    private fun connectInternal(tgt: Target) {
        val gen = ++generation
        socket?.cancel()
        _state.value = ConnState.Connecting(tgt, attempt)
        val req = Request.Builder().url("ws://${tgt.host}:${tgt.port}/ws").build()
        socket = http.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (gen != generation) return
                val hello = JSONObject()
                    .put("t", "hello")
                    .put("pin", tgt.pin)
                    .put("client", "android")
                    .put("name", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
                webSocket.send(hello.toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (gen != generation) return
                handle(tgt, text)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (gen != generation) return
                lost(tgt, friendlyError(t, tgt))
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (gen != generation) return
                if (code == 4003) {
                    _state.value = ConnState.Failed(tgt, "PIN salah", badPin = true)
                    return
                }
                lost(tgt, "Koneksi ditutup PC")
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(code, null)
            }
        })
    }

    private fun lost(t: Target, msg: String) {
        pingJob?.cancel()
        _pingMs.value = null
        _playing.value = emptyMap()
        val current = _state.value
        if (current is ConnState.Failed && current.badPin) return
        _state.value = ConnState.Failed(t, msg)
        attempt++
        val wait = minOf(5000L, 400L * attempt)
        reconnectJob?.cancel()
        reconnectJob = scope.launch {
            delay(wait)
            if (target == t) connectInternal(t)
        }
    }

    private fun friendlyError(e: Throwable, t: Target): String {
        val m = e.message.orEmpty()
        return when {
            t.usb && (m.contains("refused", true) || m.contains("ECONNREFUSED")) ->
                "Belum terhubung lewat USB. Pastikan app di PC berjalan, kabel tercolok, dan USB debugging diizinkan."
            m.contains("refused", true) -> "PC menolak koneksi. Pastikan app Soundboard Streaming berjalan."
            m.contains("timeout", true) || m.contains("timed out", true) ->
                "Tidak ada jawaban dari ${t.host}. Cek WiFi yang sama & izin Windows Firewall."
            m.contains("unreachable", true) || m.contains("No route", true) -> "Jaringan tidak terjangkau."
            else -> m.ifBlank { "Koneksi gagal" }
        }
    }

    private fun handle(t: Target, text: String) {
        val o = runCatching { JSONObject(text) }.getOrNull() ?: return
        when (o.optString("t")) {
            "welcome" -> {
                attempt = 0
                _state.value = ConnState.Connected(t, o.optString("server", t.host))
                startPing()
            }
            "error" -> if (o.optString("code") == "bad_pin") {
                _state.value = ConnState.Failed(t, "PIN salah", badPin = true)
            }
            "library" -> _library.value = parseLibrary(o)
            "obs" -> _obs.value = parseObs(o)
            "toast" -> _notices.tryEmit(o.optString("msg"))
            "master" -> _library.value = _library.value.copy(master = o.optDouble("v", 1.0).toFloat())
            "playing" -> {
                val now = SystemClock.elapsedRealtimeNanos()
                val arr = o.optJSONArray("items")
                val map = LinkedHashMap<String, Playing>()
                if (arr != null) for (i in 0 until arr.length()) {
                    val p = arr.getJSONObject(i)
                    val id = p.optString("id")
                    map[id] = Playing(id, p.optDouble("pos"), p.optDouble("dur"), p.optBoolean("loop"), now)
                }
                _playing.value = map
            }
            "pong" -> {
                val sent = o.optLong("ts")
                _pingMs.value = (SystemClock.elapsedRealtime() - sent).coerceAtLeast(0)
            }
        }
    }

    private fun startPing() {
        pingJob?.cancel()
        pingJob = scope.launch {
            while (isActive) {
                send(JSONObject().put("t", "ping").put("ts", SystemClock.elapsedRealtime()))
                delay(2000)
            }
        }
    }

    fun send(o: JSONObject): Boolean = socket?.send(o.toString()) ?: false

    fun play(id: String) = send(JSONObject().put("t", "play").put("id", id))
    fun release(id: String) = send(JSONObject().put("t", "release").put("id", id))
    fun stop(id: String) = send(JSONObject().put("t", "stop").put("id", id))
    fun stopAll() = send(JSONObject().put("t", "stopAll"))
    fun setMaster(v: Float) {
        _library.value = _library.value.copy(master = v)
        send(JSONObject().put("t", "master").put("v", v.toDouble()))
    }
    fun setVolume(id: String, v: Float) {
        _library.value = _library.value.copy(
            sounds = _library.value.sounds.map { if (it.id == id) it.copy(volume = v) else it },
        )
        send(JSONObject().put("t", "volume").put("id", id).put("v", v.toDouble()))
    }

    /** OBS command, see desktop/src/main/obs.js `command()`. */
    fun obs(action: String, extra: JSONObject.() -> Unit = {}) =
        send(JSONObject().put("t", "obs").put("a", action).apply(extra))

    fun currentTarget(): Target? = target
}
