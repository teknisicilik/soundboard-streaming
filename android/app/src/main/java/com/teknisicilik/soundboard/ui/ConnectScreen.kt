package com.teknisicilik.soundboard.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Computer
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Usb
import androidx.compose.material.icons.filled.Wifi
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import com.teknisicilik.soundboard.net.ConnState
import com.teknisicilik.soundboard.net.DEFAULT_PORT
import com.teknisicilik.soundboard.net.Target
import com.teknisicilik.soundboard.net.parseTarget

@Composable
fun ConnectScreen(vm: MainViewModel) {
    val state by vm.state.collectAsState()
    val discovered by vm.discovered.collectAsState()
    val scanning by vm.scanning.collectAsState()
    var pinFor by remember { mutableStateOf<Target?>(null) }
    var manual by remember { mutableStateOf(false) }
    val last = remember(state) { vm.lastTarget() }

    val scanner = rememberLauncherForActivityResult(ScanContract()) { result ->
        val text = result.contents ?: return@rememberLauncherForActivityResult
        val t = parseTarget(text)
        if (t == null) vm.toast("QR tidak dikenali: $text")
        else if (t.pin.isBlank()) pinFor = t.copy(pin = vm.savedPinFor(t.host))
        else vm.connect(t)
    }

    // A rejected PIN opens the PIN dialog again for that PC.
    LaunchedEffect(state) {
        val s = state
        if (s is ConnState.Failed && s.badPin) pinFor = s.target.copy(pin = "")
    }

    Box(Modifier.fillMaxSize().background(Bg).safeDrawingPadding(), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier.widthIn(max = 640.dp).fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    Modifier.size(52.dp).clip(RoundedCornerShape(14.dp))
                        .background(Brush.linearGradient(listOf(Accent, Accent2))),
                    contentAlignment = Alignment.Center,
                ) { Text("🎛️", fontSize = 26.sp) }
                Spacer(Modifier.width(14.dp))
                Column {
                    Text("Soundboard Remote", fontSize = 22.sp, fontWeight = FontWeight.Bold)
                    Text("Tekan di HP, bunyi di PC", color = Muted, fontSize = 14.sp)
                }
            }

            StatusLine(state, onCancel = { vm.disconnect() })

            if (last != null && state !is ConnState.Connecting) {
                Card(onClick = { vm.connect(last) }) {
                    Icon(if (last.usb) Icons.Filled.Usb else Icons.Filled.Refresh, null, tint = Accent2)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text("Sambung lagi", fontWeight = FontWeight.SemiBold)
                        Text(if (last.usb) "Lewat kabel USB" else "${last.label} · ${last.host}:${last.port}", color = Muted, fontSize = 13.sp)
                    }
                }
            }

            Text("Pilih cara terhubung", color = Muted, fontSize = 13.sp)
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Option(Icons.Filled.Usb, "USB", "Kabel, paling cepat", Modifier.weight(1f)) { vm.connectUsb() }
                Option(Icons.Filled.QrCodeScanner, "Scan QR", "QR di aplikasi PC", Modifier.weight(1f)) {
                    scanner.launch(
                        ScanOptions()
                            .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                            .setPrompt("Arahkan ke QR di aplikasi Soundboard Streaming (PC)")
                            .setBeepEnabled(false)
                            .setOrientationLocked(false),
                    )
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Option(Icons.Filled.Wifi, "Cari di WiFi", "Temukan PC otomatis", Modifier.weight(1f)) { vm.discover() }
                Option(Icons.Filled.Edit, "Manual", "Ketik IP & PIN", Modifier.weight(1f)) { manual = true }
            }

            if (scanning) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                    Spacer(Modifier.width(10.dp))
                    Text("Mencari PC di jaringan…", color = Muted)
                }
            }
            for (d in discovered) {
                Card(onClick = { pinFor = Target(d.host, d.port, vm.savedPinFor(d.host), label = d.name) }) {
                    Icon(Icons.Filled.Computer, null, tint = Ok)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(d.name, fontWeight = FontWeight.SemiBold)
                        Text("${d.host}:${d.port}", color = Muted, fontSize = 13.sp)
                    }
                    Text("Hubungkan", color = Accent2)
                }
            }

            Spacer(Modifier.height(4.dp))
            Help()
        }
    }

    pinFor?.let { t ->
        PinDialog(
            title = t.label,
            initial = t.pin,
            onDismiss = { pinFor = null },
            onConfirm = { pin ->
                pinFor = null
                vm.connect(t.copy(pin = pin))
            },
        )
    }
    if (manual) {
        ManualDialog(
            initialHost = vm.lastTarget()?.takeIf { !it.usb }?.host.orEmpty(),
            pinLookup = vm::savedPinFor,
            onDismiss = { manual = false },
            onConfirm = { t ->
                manual = false
                vm.connect(t)
            },
        )
    }
}

@Composable
private fun StatusLine(state: ConnState, onCancel: () -> Unit) {
    when (state) {
        is ConnState.Connecting -> Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Panel2).padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
            Spacer(Modifier.width(10.dp))
            Text(
                "Menghubungkan ke ${if (state.target.usb) "PC lewat USB" else state.target.host}…",
                Modifier.weight(1f),
            )
            TextButton(onClick = onCancel) { Text("Batal") }
        }
        is ConnState.Failed -> Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Color(0xFF2A1418)).padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("⚠ ${state.message}", Modifier.weight(1f), color = Color(0xFFFCA5A5), fontSize = 14.sp)
            if (!state.badPin) TextButton(onClick = onCancel) { Text("Batal") }
        }
        else -> Unit
    }
}

@Composable
private fun Card(onClick: () -> Unit, content: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit) {
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(Panel)
            .border(1.dp, Line, RoundedCornerShape(14.dp)).clickable(onClick = onClick).padding(14.dp),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

@Composable
private fun Option(icon: ImageVector, title: String, sub: String, modifier: Modifier, onClick: () -> Unit) {
    Column(
        modifier.clip(RoundedCornerShape(16.dp)).background(Panel)
            .border(1.dp, Line, RoundedCornerShape(16.dp)).clickable(onClick = onClick).padding(16.dp),
    ) {
        Icon(icon, null, tint = Accent2, modifier = Modifier.size(30.dp))
        Spacer(Modifier.height(10.dp))
        Text(title, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
        Text(sub, color = Muted, fontSize = 12.sp)
    }
}

@Composable
private fun Help() {
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(Panel).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text("Cara cepat", fontWeight = FontWeight.SemiBold)
        Text("1. Jalankan Soundboard Streaming di PC Windows.", color = Muted, fontSize = 13.sp)
        Text("2. WiFi: HP & PC di jaringan yang sama → Scan QR atau Cari di WiFi.", color = Muted, fontSize = 13.sp)
        Text(
            "3. USB: Setelan → Opsi developer → aktifkan USB debugging → colok kabel → izinkan → pilih USB.",
            color = Muted, fontSize = 13.sp,
        )
        Text("PIN 6 digit tampil di aplikasi PC.", color = Muted, fontSize = 13.sp)
    }
}

@Composable
fun PinDialog(title: String, initial: String, onDismiss: () -> Unit, onConfirm: (String) -> Unit) {
    var pin by remember { mutableStateOf(initial) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("PIN untuk $title") },
        text = {
            Column {
                Text("Lihat PIN 6 digit di aplikasi PC.", color = Muted, fontSize = 13.sp)
                Spacer(Modifier.height(10.dp))
                OutlinedTextField(
                    value = pin,
                    onValueChange = { pin = it.filter(Char::isDigit).take(6) },
                    singleLine = true,
                    textStyle = androidx.compose.ui.text.TextStyle(fontSize = 26.sp, letterSpacing = 6.sp, textAlign = TextAlign.Center),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = { Button(onClick = { onConfirm(pin) }, enabled = pin.length == 6) { Text("Hubungkan") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Batal") } },
    )
}

@Composable
private fun ManualDialog(
    initialHost: String,
    pinLookup: (String) -> String,
    onDismiss: () -> Unit,
    onConfirm: (Target) -> Unit,
) {
    var host by remember { mutableStateOf(initialHost) }
    var port by remember { mutableStateOf(DEFAULT_PORT.toString()) }
    var pin by remember { mutableStateOf(pinLookup(initialHost)) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Hubungkan manual") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(
                    host, { host = it.trim() }, label = { Text("Alamat IP PC") }, singleLine = true,
                    placeholder = { Text("192.168.1.5") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        port, { port = it.filter(Char::isDigit).take(5) }, label = { Text("Port") }, singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.weight(1f),
                    )
                    OutlinedTextField(
                        pin, { pin = it.filter(Char::isDigit).take(6) }, label = { Text("PIN") }, singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword), modifier = Modifier.weight(1f),
                    )
                }
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    val t = parseTarget(host, pin)
                    if (t != null) onConfirm(t.copy(port = port.toIntOrNull() ?: DEFAULT_PORT, label = t.host))
                },
                enabled = host.isNotBlank(),
            ) { Text("Hubungkan") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Batal") } },
    )
}
