package com.teknisicilik.soundboard.ui

import android.view.HapticFeedbackConstants
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.VolumeOff
import androidx.compose.material.icons.automirrored.filled.VolumeUp
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.teknisicilik.soundboard.net.ObsState
import kotlin.math.cbrt
import kotlin.math.log10

private val LiveBg = Color(0xFF3A1016)
private val AmberBg = Color(0xFF3A2A0C)
private val GreenBg = Color(0xFF102A1C)

private fun dur(sec: Long): String {
    val s = sec.coerceAtLeast(0)
    return "%d:%02d:%02d".format(s / 3600, (s % 3600) / 60, s % 60)
}

private fun volDb(mul: Float) = if (mul <= 0.00001f) "-∞ dB" else "%.1f dB".format(20 * log10(mul))

private data class Confirm(val title: String, val text: String, val action: () -> Unit)

@Composable
fun ObsPage(vm: MainViewModel, haptics: Boolean) {
    val obsOrNull by vm.obs.collectAsState()
    val view = LocalView.current
    val o = obsOrNull ?: ObsState()
    var confirm by remember { mutableStateOf<Confirm?>(null) }

    fun cmd(action: String, extra: org.json.JSONObject.() -> Unit = {}) {
        if (haptics) view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
        vm.client.obs(action, extra)
    }

    if (!o.connected) {
        Box(Modifier.fillMaxSize().padding(28.dp), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("🎬", fontSize = 48.sp)
                Text(
                    when {
                        obsOrNull == null -> "Aplikasi PC belum mendukung kontrol OBS. Update Soundboard Streaming di PC."
                        !o.enabled -> "Koneksi OBS belum diaktifkan."
                        o.state == "connecting" -> "Menghubungkan ke OBS…"
                        else -> "OBS tidak terhubung: ${o.error.ifBlank { "OBS tidak berjalan" }}"
                    },
                    textAlign = TextAlign.Center, fontWeight = FontWeight.SemiBold,
                )
                Text(
                    "Di OBS: Tools → WebSocket Server Settings → centang Enable WebSocket server. " +
                        "Lalu di app PC: Pengaturan → OBS → centang Hubungkan ke OBS dan isi password-nya.",
                    color = Muted, fontSize = 13.sp, textAlign = TextAlign.Center,
                )
            }
        }
        return
    }

    val landscape = LocalConfiguration.current.screenWidthDp > LocalConfiguration.current.screenHeightDp
    val sceneCols = if (landscape) 4 else 2

    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        // ---- outputs
        item(key = "outs") {
            val outs = listOf<@Composable (Modifier) -> Unit>(
                { m ->
                    OutButton(
                        title = when {
                            o.streamReconnecting -> "⟳ RECONNECT"
                            o.streamActive -> "● LIVE"
                            else -> "◉ Mulai Stream"
                        },
                        sub = if (o.streamActive) "${dur(o.streamTime)} · ${"%.1f".format(o.streamKbps / 1000f)} Mb/s" else "offline",
                        bg = if (o.streamActive) LiveBg else Panel2,
                        border = if (o.streamActive) Danger else Line,
                        modifier = m,
                    ) {
                        confirm = if (o.streamActive) Confirm("Hentikan streaming?", "Siaran langsung akan berhenti sekarang.") { cmd("stream") { put("on", false) } }
                        else Confirm("Mulai streaming?", "OBS akan mulai siaran langsung sekarang.") { cmd("stream") { put("on", true) } }
                    }
                },
                { m ->
                    OutButton(
                        title = when {
                            o.recordActive && o.recordPaused -> "⏸ JEDA"
                            o.recordActive -> "⏺ REC"
                            else -> "⏺ Mulai Rekam"
                        },
                        sub = if (o.recordActive) dur(o.recordTime) else "tidak merekam",
                        bg = when { o.recordActive && o.recordPaused -> AmberBg; o.recordActive -> LiveBg; else -> Panel2 },
                        border = when { o.recordActive && o.recordPaused -> Warn; o.recordActive -> Danger; else -> Line },
                        modifier = m,
                    ) {
                        if (o.recordActive) confirm = Confirm("Hentikan rekaman?", "File rekaman akan disimpan oleh OBS.") { cmd("record") { put("on", false) } }
                        else cmd("record") { put("on", true) }
                    }
                },
                { m -> OutButton(if (o.recordPaused) "▶ Lanjut rekam" else "⏸ Jeda rekam", "rekaman", enabled = o.recordActive, modifier = m) { cmd("recordPause") } },
                { m ->
                    OutButton(
                        if (o.vcamActive) "📷 VCam ON" else "📷 VCam OFF", "virtual camera",
                        bg = if (o.vcamActive) GreenBg else Panel2, border = if (o.vcamActive) Ok else Line,
                        enabled = o.vcamAvailable, modifier = m,
                    ) { cmd("vcam") }
                },
                { m ->
                    OutButton(
                        if (o.replayActive) "⟲ Replay ON" else "⟲ Replay OFF", if (o.replayAvailable) "replay buffer" else "mati di OBS",
                        bg = if (o.replayActive) GreenBg else Panel2, border = if (o.replayActive) Ok else Line,
                        enabled = o.replayAvailable, modifier = m,
                    ) { cmd("replay") }
                },
                { m -> OutButton("💾 Simpan replay", "klip terakhir", enabled = o.replayActive, modifier = m) { cmd("replaySave") } },
            )
            val cols = if (landscape) 3 else 2
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                outs.chunked(cols).forEach { row ->
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        row.forEach { it(Modifier.weight(1f)) }
                        repeat(cols - row.size) { Spacer(Modifier.weight(1f)) }
                    }
                }
            }
        }

        // ---- scenes
        item(key = "sceneHead") {
            Row(verticalAlignment = Alignment.CenterVertically) {
                SectionTitle("Scene", Modifier.weight(1f))
                Text("Studio mode", color = Muted, fontSize = 13.sp)
                Spacer(Modifier.width(6.dp))
                Switch(checked = o.studio, onCheckedChange = { on -> cmd("studio") { put("on", on) } })
            }
        }
        items(o.scenes.chunked(sceneCols), key = { "sc:" + it.joinToString("\u0000") }) { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                row.forEach { name ->
                    val program = name == o.program
                    val preview = o.studio && name == o.preview && !program
                    val shape = RoundedCornerShape(12.dp)
                    Box(
                        Modifier.weight(1f).heightIn(min = 60.dp).clip(shape)
                            .background(when { program -> LiveBg; preview -> GreenBg; else -> Panel2 })
                            .border(if (program) 2.dp else 1.dp, when { program -> Danger; preview -> Ok; else -> Line }, shape)
                            .clickable { cmd("scene") { put("name", name); put("preview", o.studio) } }
                            .padding(horizontal = 8.dp, vertical = 10.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(name, fontWeight = FontWeight.Bold, fontSize = 14.sp, maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
                    }
                }
                repeat(sceneCols - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
        if (o.studio) {
            item(key = "transition") {
                Button(
                    onClick = { cmd("transition") },
                    modifier = Modifier.fillMaxWidth().height(52.dp),
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Accent, contentColor = Color.White),
                ) { Text("Transisi ➜ ${o.preview}", fontWeight = FontWeight.Bold) }
            }
        }

        // ---- audio mixer
        item(key = "mixHead") { SectionTitle("Audio mixer") }
        items(o.inputs, key = { "in:" + it.name }) { inp ->
            var dragging by remember { mutableStateOf(false) }
            var local by remember { mutableFloatStateOf(0f) }
            var lastSent by remember { mutableLongStateOf(0L) }
            fun sendVol(p: Float) = vm.client.obs("volume") { put("name", inp.name); put("v", (p * p * p).toDouble()) }
            val pos = if (dragging) local else cbrt(inp.vol.coerceIn(0f, 1f))
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconToggle(off = inp.muted, onClick = { cmd("mute") { put("name", inp.name) } }) {
                    Icon(if (inp.muted) Icons.AutoMirrored.Filled.VolumeOff else Icons.AutoMirrored.Filled.VolumeUp, if (inp.muted) "Unmute" else "Mute")
                }
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) {
                    Row {
                        Text(inp.name, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, fontSize = 14.sp, color = if (inp.muted) Muted else TextMain)
                        Text(volDb(pos * pos * pos), color = Muted, fontSize = 12.sp, fontFamily = FontFamily.Monospace)
                    }
                    Slider(
                        value = pos,
                        onValueChange = {
                            dragging = true
                            local = it
                            val now = android.os.SystemClock.uptimeMillis()
                            if (now - lastSent > 60) {
                                lastSent = now
                                sendVol(it)
                            }
                        },
                        onValueChangeFinished = {
                            sendVol(local)
                            dragging = false
                        },
                        modifier = Modifier.height(28.dp),
                    )
                }
            }
        }
        if (o.inputs.isEmpty()) item(key = "noin") { Text("Tidak ada sumber audio.", color = Muted, fontSize = 13.sp) }

        // ---- sources
        item(key = "srcHead") { SectionTitle("Source di \"${o.program}\"") }
        items(o.items, key = { "it:${o.program}:${it.id}" }) { it ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconToggle(off = !it.enabled, onClick = { cmd("item") { put("id", it.id) } }) {
                    Icon(if (it.enabled) Icons.Filled.Visibility else Icons.Filled.VisibilityOff, if (it.enabled) "Sembunyikan" else "Tampilkan")
                }
                Spacer(Modifier.width(10.dp))
                Text(
                    (if (it.group) "📁 " else "") + it.name,
                    Modifier.weight(1f).alpha(if (it.enabled) 1f else 0.5f),
                    maxLines = 1, overflow = TextOverflow.Ellipsis,
                    textDecoration = if (it.enabled) null else TextDecoration.LineThrough,
                )
            }
        }
        if (o.items.isEmpty()) item(key = "noit") { Text("Scene ini kosong.", color = Muted, fontSize = 13.sp) }

        item(key = "stats") {
            Text(
                buildString {
                    append("CPU ${o.cpu}% · ${o.fps} fps")
                    if (o.streamActive) append(" · drop ${"%.1f".format(o.streamDropped * 100)}%")
                },
                color = Muted, fontSize = 12.sp, fontFamily = FontFamily.Monospace,
                modifier = Modifier.padding(top = 4.dp, bottom = 12.dp),
            )
        }
    }

    confirm?.let { c ->
        AlertDialog(
            onDismissRequest = { confirm = null },
            title = { Text(c.title) },
            text = { Text(c.text) },
            confirmButton = {
                TextButton(onClick = {
                    c.action()
                    confirm = null
                }) { Text("Ya", fontWeight = FontWeight.Bold) }
            },
            dismissButton = { TextButton(onClick = { confirm = null }) { Text("Batal") } },
        )
    }
}

@Composable
private fun SectionTitle(text: String, modifier: Modifier = Modifier) {
    Text(text.uppercase(), color = Muted, fontSize = 11.sp, letterSpacing = 1.sp, fontWeight = FontWeight.SemiBold, modifier = modifier.padding(top = 4.dp))
}

@Composable
private fun OutButton(
    title: String,
    sub: String,
    modifier: Modifier = Modifier,
    bg: Color = Panel2,
    border: Color = Line,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(12.dp)
    Column(
        modifier.alpha(if (enabled) 1f else 0.38f).clip(shape).background(bg).border(1.dp, border, shape)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 10.dp),
    ) {
        Text(title, fontWeight = FontWeight.Bold, fontSize = 14.sp, maxLines = 1, color = if (bg == LiveBg) Color(0xFFFCA5A5) else TextMain)
        Text(sub, color = Muted, fontSize = 12.sp, fontFamily = FontFamily.Monospace, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun IconToggle(off: Boolean, onClick: () -> Unit, content: @Composable () -> Unit) {
    val shape = RoundedCornerShape(10.dp)
    Box(
        Modifier.size(44.dp, 40.dp).clip(shape)
            .background(if (off) LiveBg else Panel2)
            .border(1.dp, if (off) Color(0xFF5B1D24) else Line, shape)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) { content() }
}
