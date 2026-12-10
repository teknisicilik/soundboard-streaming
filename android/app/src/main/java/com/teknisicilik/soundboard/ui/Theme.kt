package com.teknisicilik.soundboard.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

val Bg = Color(0xFF0B0F17)
val Panel = Color(0xFF121826)
val Panel2 = Color(0xFF182033)
val Line = Color(0xFF243049)
val TextMain = Color(0xFFE6EBF5)
val Muted = Color(0xFF8A96AD)
val Accent = Color(0xFF6366F1)
val Accent2 = Color(0xFF22D3EE)
val Danger = Color(0xFFEF4444)
val Ok = Color(0xFF22C55E)
val Warn = Color(0xFFF59E0B)

private val scheme = darkColorScheme(
    primary = Accent,
    onPrimary = Color.White,
    secondary = Accent2,
    background = Bg,
    onBackground = TextMain,
    surface = Panel,
    onSurface = TextMain,
    surfaceVariant = Panel2,
    onSurfaceVariant = Muted,
    surfaceContainer = Panel,
    surfaceContainerHigh = Panel2,
    surfaceContainerHighest = Panel2,
    outline = Line,
    outlineVariant = Line,
    error = Danger,
)

@Composable
fun SoundboardTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = scheme) {
        Surface(color = Bg, contentColor = TextMain, content = content)
    }
}

fun parseHex(hex: String, fallback: Color = Color(0xFF3B82F6)): Color =
    runCatching { Color(android.graphics.Color.parseColor(hex.trim())) }.getOrDefault(fallback)
