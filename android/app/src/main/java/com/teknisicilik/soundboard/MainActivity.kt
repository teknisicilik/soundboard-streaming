package com.teknisicilik.soundboard

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import com.teknisicilik.soundboard.net.ConnState
import com.teknisicilik.soundboard.ui.BoardScreen
import com.teknisicilik.soundboard.ui.ConnectScreen
import com.teknisicilik.soundboard.ui.MainViewModel
import com.teknisicilik.soundboard.ui.SoundboardTheme

class MainActivity : ComponentActivity() {
    private val vm: MainViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
        )
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) handleIntent(intent)
        setContent { SoundboardTheme { App(vm) } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        vm.retryNow()
    }

    /** The PC app can launch us over adb with `--es mode usb` to connect right away. */
    private fun handleIntent(intent: Intent?) {
        if (intent?.getStringExtra("mode") == "usb") vm.connectUsb()
    }
}

@Composable
private fun App(vm: MainViewModel) {
    val state by vm.state.collectAsState()
    val ui by vm.ui.collectAsState()
    val message by vm.message.collectAsState()
    val snackbar = remember { SnackbarHostState() }

    // Stay on the board while reconnecting; only a fresh start or a bad PIN shows the connect screen.
    var onBoard by remember { mutableStateOf(false) }
    LaunchedEffect(state) {
        when (val s = state) {
            is ConnState.Connected -> onBoard = true
            is ConnState.Failed -> if (s.badPin) onBoard = false
            ConnState.Idle -> onBoard = false
            is ConnState.Connecting -> Unit
        }
    }

    val view = LocalView.current
    DisposableEffect(onBoard, ui.keepScreenOn) {
        view.keepScreenOn = onBoard && ui.keepScreenOn
        onDispose { view.keepScreenOn = false }
    }

    LaunchedEffect(message) {
        val m = message ?: return@LaunchedEffect
        vm.toast(null)
        snackbar.showSnackbar(m)
    }

    Box(Modifier.fillMaxSize()) {
        if (onBoard) BoardScreen(vm) else ConnectScreen(vm)
        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 72.dp))
    }
}
