package com.teknisicilik.soundboard.ui

import android.os.SystemClock
import android.view.HapticFeedbackConstants
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.VolumeUp
import androidx.compose.material.icons.filled.LinkOff
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material.icons.filled.UploadFile
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.teknisicilik.soundboard.net.ConnState
import com.teknisicilik.soundboard.net.Playing
import com.teknisicilik.soundboard.net.Sound

@Composable
fun BoardScreen(vm: MainViewModel) {
    val state by vm.state.collectAsState()
    val lib by vm.library.collectAsState()
    val playing by vm.playing.collectAsState()
    val ping by vm.pingMs.collectAsState()
    val bankId by vm.bankId.collectAsState()
    val ui by vm.ui.collectAsState()
    val obs by vm.obs.collectAsState()
    val pageState by vm.page.collectAsState()
    // Older PC apps don't send OBS state: show the soundboard only.
    val page = if (obs == null) "sound" else pageState
    val view = LocalView.current

    var editMode by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf<Sound?>(null) }
    var settings by remember { mutableStateOf(false) }

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        if (uris.isNotEmpty()) vm.upload(uris)
    }

    fun haptic() {
        if (ui.haptics) view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
    }

    // Frame clock only while something plays, to animate progress bars.
    val frame by produceState(SystemClock.elapsedRealtimeNanos(), playing.isNotEmpty()) {
        while (playing.isNotEmpty()) withFrameNanos { value = SystemClock.elapsedRealtimeNanos() }
    }

    val landscape = LocalConfiguration.current.screenWidthDp > LocalConfiguration.current.screenHeightDp
    val sounds = lib.sounds.filter { it.bankId == bankId }

    Column(Modifier.fillMaxSize().background(Bg).safeDrawingPadding()) {
        // ---- top bar
        Row(
            Modifier.fillMaxWidth().background(Panel).padding(start = 14.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val (dot, title) = when (val s = state) {
                is ConnState.Connected -> Ok to s.serverName
                is ConnState.Connecting -> Warn to "Menghubungkan…"
                is ConnState.Failed -> Danger to "Terputus — mencoba lagi"
                ConnState.Idle -> Muted to "Tidak terhubung"
            }
            Box(Modifier.size(10.dp).clip(CircleShape).background(dot))
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(title, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val usb = (state as? ConnState.Connected)?.target?.usb == true
                Text(
                    buildString {
                        append(if (usb) "USB" else "WiFi")
                        ping?.let { append(" · $it ms") }
                        if (editMode && page == "sound") append(" · mode atur volume")
                    },
                    color = if (editMode) Accent2 else Muted, fontSize = 12.sp,
                )
            }
            if (page == "sound") {
                IconButton(
                    onClick = { editMode = !editMode },
                    colors = if (editMode) IconButtonDefaults.iconButtonColors(containerColor = Accent) else IconButtonDefaults.iconButtonColors(),
                ) { Icon(Icons.Filled.Tune, "Atur volume pad") }
                IconButton(onClick = { picker.launch("audio/*") }) { Icon(Icons.Filled.UploadFile, "Kirim sound ke PC") }
            }
            IconButton(onClick = { settings = true }) { Icon(Icons.Filled.Settings, "Pengaturan") }
            IconButton(onClick = { vm.disconnect() }) { Icon(Icons.Filled.LinkOff, "Putuskan") }
        }

        // ---- page switch: soundboard / OBS
        if (obs != null) {
            Row(Modifier.fillMaxWidth().background(Panel)) {
                for ((key, label) in listOf("sound" to "🎵 Soundboard", "obs" to "🎬 OBS")) {
                    val sel = page == key
                    Column(
                        Modifier.weight(1f).clickable { vm.setPage(key) },
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        val o = obs
                        val badge = if (key == "obs" && o != null && o.streamActive) "  ● LIVE" else if (key == "obs" && o != null && o.recordActive) "  ● REC" else ""
                        Row(Modifier.padding(vertical = 10.dp)) {
                            Text(label, fontWeight = FontWeight.SemiBold, color = if (sel) TextMain else Muted)
                            if (badge.isNotEmpty()) Text(badge, color = Danger, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                        }
                        Box(Modifier.fillMaxWidth().height(2.dp).background(if (sel) Accent else Color.Transparent))
                    }
                }
            }
        }

        if (page == "obs") {
            Box(Modifier.weight(1f).fillMaxWidth()) { ObsPage(vm, ui.haptics) }
            return@Column
        }

        // ---- bank tabs
        if (lib.banks.size > 1) {
            LazyRow(
                Modifier.fillMaxWidth().background(Panel),
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                items(lib.banks, key = { it.id }) { b ->
                    val c = parseHex(b.color)
                    FilterChip(
                        selected = b.id == bankId,
                        onClick = { vm.selectBank(b.id) },
                        label = { Text(b.name) },
                        leadingIcon = { Box(Modifier.size(10.dp).clip(RoundedCornerShape(3.dp)).background(c)) },
                        colors = FilterChipDefaults.filterChipColors(selectedContainerColor = lerp(Panel2, c, 0.45f)),
                    )
                }
            }
        }

        // ---- pads
        Box(Modifier.weight(1f).fillMaxWidth()) {
            if (sounds.isEmpty()) {
                Column(Modifier.align(Alignment.Center).padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("🎚️", fontSize = 48.sp)
                    Text(
                        if (lib.sounds.isEmpty()) "Belum ada sound.\nImport di PC, atau kirim dari HP dengan tombol ⤒ di atas."
                        else "Bank ini kosong.",
                        color = Muted, textAlign = TextAlign.Center,
                    )
                }
            }
            val columns = when {
                ui.columns > 0 -> GridCells.Fixed(ui.columns)
                landscape -> GridCells.Adaptive(118.dp)
                else -> GridCells.Adaptive(104.dp)
            }
            LazyVerticalGrid(
                columns = columns,
                contentPadding = PaddingValues(12.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier.fillMaxSize(),
            ) {
                items(sounds, key = { it.id }) { s ->
                    Pad(
                        sound = s,
                        playing = playing[s.id],
                        frameNanos = frame,
                        onDown = {
                            haptic()
                            if (editMode) editing = s else vm.client.play(s.id)
                        },
                        onUp = { if (!editMode) vm.client.release(s.id) },
                    )
                }
            }
        }

        // ---- bottom bar
        if (ui.showStopBar) {
            Row(
                Modifier.fillMaxWidth().background(Panel).padding(horizontal = 14.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.AutoMirrored.Filled.VolumeUp, null, tint = Muted)
                Spacer(Modifier.width(6.dp))
                var dragging by remember { mutableStateOf(false) }
                var local by remember { mutableFloatStateOf(lib.master) }
                Slider(
                    value = if (dragging) local else lib.master,
                    onValueChange = {
                        dragging = true
                        local = it
                        vm.client.setMaster(it)
                    },
                    onValueChangeFinished = { dragging = false },
                    valueRange = 0f..1.5f,
                    modifier = Modifier.weight(1f),
                )
                Text("${((if (dragging) local else lib.master) * 100).toInt()}%", color = Muted, fontSize = 12.sp, modifier = Modifier.width(44.dp), textAlign = TextAlign.End)
                Spacer(Modifier.width(10.dp))
                Button(
                    onClick = {
                        haptic()
                        vm.client.stopAll()
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = Danger, contentColor = Color.White),
                    shape = RoundedCornerShape(12.dp),
                    contentPadding = PaddingValues(horizontal = 18.dp, vertical = 12.dp),
                ) {
                    Icon(Icons.Filled.Stop, null)
                    Spacer(Modifier.width(4.dp))
                    Text("STOP", fontWeight = FontWeight.ExtraBold, letterSpacing = 1.sp)
                }
            }
        }
    }

    editing?.let { s ->
        val current = lib.sounds.firstOrNull { it.id == s.id } ?: s
        VolumeDialog(
            sound = current,
            onVolume = { vm.client.setVolume(s.id, it) },
            onPlay = { vm.client.play(s.id) },
            onStop = { vm.client.stop(s.id) },
            onDismiss = { editing = null },
        )
    }
    if (settings) SettingsDialog(ui, onChange = vm::updateUi, onDismiss = { settings = false })
}

@Composable
private fun Pad(
    sound: Sound,
    playing: Playing?,
    frameNanos: Long,
    onDown: () -> Unit,
    onUp: () -> Unit,
) {
    val c = parseHex(sound.color)
    var pressed by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(16.dp)
    val progress = playing?.let {
        if (it.dur <= 0) 0f else {
            var pos = it.pos + (frameNanos - it.receivedAtNanos) / 1e9
            if (it.loop) pos %= it.dur
            (pos / it.dur).toFloat().coerceIn(0f, 1f)
        }
    }
    Box(
        Modifier
            .aspectRatio(1.12f)
            .scale(if (pressed) 0.94f else 1f)
            .then(if (playing != null) Modifier.shadow(14.dp, shape, ambientColor = c, spotColor = c) else Modifier)
            .clip(shape)
            .background(Brush.linearGradient(listOf(lerp(Bg, c, 0.62f), lerp(Bg, c, 0.25f))))
            .border(if (playing != null) 2.dp else 1.dp, if (playing != null) c else c.copy(alpha = 0.55f), shape)
            .pointerInput(sound.id) {
                awaitEachGesture {
                    awaitFirstDown()
                    pressed = true
                    onDown()
                    waitForUpOrCancellation()
                    pressed = false
                    onUp()
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(8.dp)) {
            if (sound.emoji.isNotBlank()) Text(sound.emoji, fontSize = 30.sp)
            Text(
                sound.name,
                fontWeight = FontWeight.SemiBold,
                fontSize = 13.sp,
                lineHeight = 15.sp,
                textAlign = TextAlign.Center,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                color = if (sound.volume == 0f) Muted else TextMain,
            )
        }
        if (sound.mode == "loop" || sound.mode == "hold" || sound.mode == "toggle") {
            Text(
                when (sound.mode) { "loop" -> "🔁"; "hold" -> "✋"; else -> "⏯" },
                fontSize = 11.sp,
                modifier = Modifier.align(Alignment.TopStart).padding(6.dp),
            )
        }
        if (progress != null) {
            Box(
                Modifier.align(Alignment.BottomStart).fillMaxWidth(progress).height(4.dp).background(Color.White),
            )
        }
    }
}

@Composable
private fun VolumeDialog(sound: Sound, onVolume: (Float) -> Unit, onPlay: () -> Unit, onStop: () -> Unit, onDismiss: () -> Unit) {
    var v by remember { mutableFloatStateOf(sound.volume) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("${sound.emoji} ${sound.name}".trim()) },
        text = {
            Column {
                Text("Volume pad: ${(v * 100).toInt()}%", color = Muted)
                Slider(value = v, onValueChange = { v = it; onVolume(it) }, valueRange = 0f..2f)
                Text("Mode: ${modeLabel(sound.mode)} · ubah mode/hotkey di aplikasi PC", color = Muted, fontSize = 12.sp)
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Selesai") } },
        dismissButton = {
            Row {
                TextButton(onClick = onPlay) { Text("▶ Coba") }
                TextButton(onClick = onStop) { Text("■ Stop") }
            }
        },
    )
}

private fun modeLabel(mode: String) = when (mode) {
    "overlap" -> "Overlap"
    "toggle" -> "Toggle"
    "loop" -> "Loop"
    "hold" -> "Hold (tahan)"
    else -> "Restart"
}

@Composable
private fun SettingsDialog(ui: UiPrefs, onChange: ((UiPrefs) -> UiPrefs) -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Pengaturan") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Kolom pad", color = Muted, fontSize = 13.sp)
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (n in listOf(0, 2, 3, 4, 5, 6)) {
                        val sel = ui.columns == n
                        Box(
                            Modifier.clip(RoundedCornerShape(8.dp))
                                .background(if (sel) Accent else Panel2)
                                .clickable { onChange { it.copy(columns = n) } }
                                .padding(horizontal = 10.dp, vertical = 8.dp),
                        ) { Text(if (n == 0) "Auto" else "$n", fontSize = 13.sp) }
                    }
                }
                ToggleRow("Layar tetap menyala", ui.keepScreenOn) { v -> onChange { it.copy(keepScreenOn = v) } }
                ToggleRow("Getar saat ditekan", ui.haptics) { v -> onChange { it.copy(haptics = v) } }
                ToggleRow("Tampilkan bar volume & STOP", ui.showStopBar) { v -> onChange { it.copy(showStopBar = v) } }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Tutup") } },
    )
}

@Composable
private fun ToggleRow(label: String, value: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().clickable { onChange(!value) }, verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f))
        Switch(checked = value, onCheckedChange = onChange)
    }
}
