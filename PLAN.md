# PLAN — Soundboard Streaming

Status: `[x]` selesai · `[ ]` belum

## 0. Persiapan
- [x] Analisa arsitektur (PC memutar audio, HP hanya remote, WebSocket via WiFi / USB `adb reverse`)
- [x] Cek tool: Node 22, Java 21, Android SDK + adb, Gradle 9.7.1, gh login
- [x] Nama & package: **Soundboard Streaming** · Android `com.teknisicilik.soundboard`

## 1. Desktop (Electron, folder `desktop/`)
- [x] Struktur project + electron-builder (NSIS installer + portable EXE)
- [x] Library: bank/halaman, pad (label, emoji, warna, volume, mode, trim, fade, hotkey)
- [x] Import drag & drop / dialog (mp3, wav, ogg, flac, m4a, aac, webm, opus)
- [x] Engine audio Web Audio: cache di RAM, dual output (Monitor + Stream) via `setSinkId`
- [x] Mode pad: overlap, restart, toggle, loop, hold
- [x] Normalisasi loudness otomatis saat import
- [x] STOP ALL + master volume + volume per output
- [x] Server HTTP + WebSocket (port 4460) dengan PIN, localhost (USB) tanpa PIN
- [x] Discovery UDP (port 4461) agar HP menemukan PC otomatis
- [x] QR code pairing (app & web remote)
- [x] USB otomatis: deteksi HP lewat adb + `adb reverse` (adb dibundel)
- [x] Upload sound dari HP (HTTP POST)
- [x] Web remote (buka dari browser HP/tablet)
- [x] Global hotkey per pad + hotkey STOP ALL
- [x] Mic passthrough ke output Stream
- [x] Integrasi OBS WebSocket v5 (ganti scene per pad, teks "now playing")
- [x] System tray, tetap jalan saat jendela ditutup
- [x] Contoh sound bawaan (tombol "Muat contoh")

## 2. Android (Kotlin + Compose, folder `android/`)
- [x] Project Gradle (AGP 9, compileSdk 37, minSdk 26)
- [x] Layar koneksi: USB, cari otomatis di WiFi, scan QR, input manual IP + PIN
- [x] Grid pad per bank, warna/emoji, progress "sedang main"
- [x] STOP ALL, master volume, volume per pad (tekan lama)
- [x] Haptic, layar tetap menyala, auto-reconnect, indikator ping
- [x] Upload sound dari HP ke PC
- [x] Ikon app + signing release

## 3. Testing
- [x] Contoh sound (CC0 / dibuat sendiri)
- [x] Test protokol desktop dengan klien Node
- [x] Test Android di emulator/HP lewat USB

## 4. Rilis
- [x] Build EXE (installer + portable)
- [x] Build APK release (signed)
- [x] README.md cara penggunaan
- [x] Repo GitHub + Release v1.0.0 (EXE + APK) — https://github.com/teknisicilik/soundboard-streaming/releases/tag/v1.0.0
