package com.teknisicilik.soundboard.ui

import android.app.Application
import android.content.Context
import android.net.Uri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.teknisicilik.soundboard.net.ConnState
import com.teknisicilik.soundboard.net.DEFAULT_PORT
import com.teknisicilik.soundboard.net.Discovery
import com.teknisicilik.soundboard.net.DiscoveredServer
import com.teknisicilik.soundboard.net.RemoteClient
import com.teknisicilik.soundboard.net.Target
import com.teknisicilik.soundboard.net.Uploader
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

data class UiPrefs(
    val columns: Int = 0, // 0 = auto
    val keepScreenOn: Boolean = true,
    val haptics: Boolean = true,
    val showStopBar: Boolean = true,
)

class MainViewModel(app: Application) : AndroidViewModel(app) {

    private val prefs = app.getSharedPreferences("sbs", Context.MODE_PRIVATE)
    val client = RemoteClient(viewModelScope)

    val state: StateFlow<ConnState> = client.state
    val library = client.library
    val playing = client.playing
    val pingMs = client.pingMs
    val obs = client.obs

    /** Which page of the board is shown: "sound" or "obs". */
    private val _page = MutableStateFlow(prefs.getString("page", "sound") ?: "sound")
    val page = _page.asStateFlow()

    fun setPage(p: String) {
        _page.value = p
        prefs.edit().putString("page", p).apply()
    }

    private val _discovered = MutableStateFlow<List<DiscoveredServer>>(emptyList())
    val discovered = _discovered.asStateFlow()

    private val _scanning = MutableStateFlow(false)
    val scanning = _scanning.asStateFlow()

    private val _message = MutableStateFlow<String?>(null)
    val message = _message.asStateFlow()

    private val _bankId = MutableStateFlow(prefs.getString("bank", "") ?: "")
    val bankId = _bankId.asStateFlow()

    private val _ui = MutableStateFlow(
        UiPrefs(
            columns = prefs.getInt("columns", 0),
            keepScreenOn = prefs.getBoolean("keepScreenOn", true),
            haptics = prefs.getBoolean("haptics", true),
            showStopBar = prefs.getBoolean("showStopBar", true),
        ),
    )
    val ui: StateFlow<UiPrefs> = _ui.asStateFlow()

    /** The last successful connection, offered as "connect again". */
    fun lastTarget(): Target? {
        val host = prefs.getString("lastHost", null) ?: return null
        return Target(
            host = host,
            port = prefs.getInt("lastPort", DEFAULT_PORT),
            pin = prefs.getString("lastPin", "") ?: "",
            usb = prefs.getBoolean("lastUsb", false),
            label = prefs.getString("lastLabel", host) ?: host,
        )
    }

    fun savedPinFor(host: String): String = prefs.getString("pin_$host", "") ?: ""

    init {
        viewModelScope.launch {
            client.state.collect { s ->
                if (s is ConnState.Connected) {
                    val t = s.target
                    prefs.edit()
                        .putString("lastHost", t.host)
                        .putInt("lastPort", t.port)
                        .putString("lastPin", t.pin)
                        .putBoolean("lastUsb", t.usb)
                        .putString("lastLabel", if (t.usb) "USB" else s.serverName)
                        .putString("pin_${t.host}", t.pin)
                        .apply()
                }
            }
        }
        viewModelScope.launch {
            client.notices.collect { toast(it) }
        }
        viewModelScope.launch {
            client.library.collect { lib ->
                if (lib.banks.isNotEmpty() && lib.banks.none { it.id == _bankId.value }) selectBank(lib.banks.first().id)
            }
        }
    }

    fun connect(t: Target) = client.connect(t)

    fun connectUsb() = connect(Target(host = "127.0.0.1", usb = true, label = "USB"))

    fun disconnect() = client.disconnect()

    fun retryNow() = client.retryNow()

    fun discover() {
        if (_scanning.value) return
        _scanning.value = true
        viewModelScope.launch {
            try {
                _discovered.value = Discovery.scan(getApplication())
                if (_discovered.value.isEmpty()) {
                    toast("PC tidak ditemukan. Pastikan satu WiFi, app PC berjalan, dan Windows Firewall mengizinkan.")
                }
            } finally {
                _scanning.value = false
            }
        }
    }

    fun selectBank(id: String) {
        _bankId.value = id
        prefs.edit().putString("bank", id).apply()
    }

    fun updateUi(f: (UiPrefs) -> UiPrefs) {
        val v = f(_ui.value)
        _ui.value = v
        prefs.edit()
            .putInt("columns", v.columns)
            .putBoolean("keepScreenOn", v.keepScreenOn)
            .putBoolean("haptics", v.haptics)
            .putBoolean("showStopBar", v.showStopBar)
            .apply()
    }

    fun upload(uris: List<Uri>) {
        val t = client.currentTarget() ?: return
        viewModelScope.launch {
            var ok = 0
            for (u in uris) {
                toast("Mengirim ${uris.size - ok} file…")
                Uploader.upload(client.http, getApplication<Application>().contentResolver, t, u, _bankId.value)
                    .onSuccess { ok++ }
                    .onFailure { toast("Gagal: ${it.message}") }
            }
            if (ok > 0) toast("✔ $ok sound terkirim ke PC")
        }
    }

    fun toast(msg: String?) {
        _message.value = msg
    }

    override fun onCleared() {
        client.disconnect()
        super.onCleared()
    }
}
