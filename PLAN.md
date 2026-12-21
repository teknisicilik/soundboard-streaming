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

## 5. v1.1.0 — Kontrol OBS (fokus: EXE portable + web remote)
- [x] Klien OBS: state live (scene, preview/studio, stream, rekam, replay, vcam, mixer, source, statistik)
- [x] Aksi OBS: ganti scene, transisi, studio mode, stream/rekam/jeda, replay + simpan, vcam, mute/volume, tampil/sembunyikan source
- [x] Protokol: pesan `obs` (PC → remote) dan `{t:'obs', a:...}` (remote → PC), error diteruskan sebagai `toast`
- [x] Panel 🎬 OBS di app PC
- [x] Tab 🎬 OBS di web remote (konfirmasi sebelum mulai/stop stream)
- [x] Sound opsional saat pindah scene (per scene + default), diatur dari PC atau web remote
- [x] Tes: `npm run test:obs` (server OBS tiruan) + `test:protocol` (end-to-end)
- [x] README diperbarui
- [x] Rilis v1.1.0 (portable EXE) — https://github.com/teknisicilik/soundboard-streaming/releases/tag/v1.1.0
- [~] Android tab OBS — diparkir di branch `android-obs-wip` (build lulus, belum dites)

## 6. v1.2.0 — Deck ala Stream Deck
- [x] Model data deck: halaman → tombol → daftar aksi (disimpan di library.json)
- [x] Eksekusi aksi di PC (DeckRunner): sound, stop, scene, transisi, studio, stream, rekam, jeda rekam, replay, simpan replay, vcam, mute, source, tunggu, halaman
- [x] Tampilan & lampu tombol bersama (`src/web/deck.js` + `deck.css`) untuk PC dan web remote
- [x] Tab 🎛️ Deck di app PC: halaman, editor tombol multi-aksi, seret-urutkan, ⚡ isi otomatis, kolom & ukuran, hotkey global
- [x] Tab 🎛️ Deck di web remote (tab utama), konfirmasi untuk tombol stream
- [x] Tes: `npm run test:deck` + protokol end-to-end
- [x] README
- [x] Rilis v1.2.0 (portable EXE)

## 7. v2.0.0 — Tulis ulang desktop dengan Tauri + Rust (branch `tauri-rewrite`, belum di-push)
- [x] Toolchain: Rust stable (MSVC) + Tauri CLI 2 via npm
- [x] Backend Electron → Rust (`desktop/src-tauri`): store library.json (format sama, data lama terbaca), server HTTP+WS+UDP (axum), klien OBS v5, adb USB, deck runner, hotkey global, tray, single instance
- [x] Frontend tetap (renderer + web remote); `preload.js` diganti `tauri-bridge.js`; import drag & drop kirim bytes (WebView tidak memberi path)
- [x] Contoh sound + adb di-embed ke EXE → satu EXE portable; data: installer = %APPDATA%, portable = `SoundboardData` di sebelah EXE
- [x] Izin mic/output otomatis (WebView2), autoplay tanpa gesture, tanpa throttling saat di tray
- [x] Tes: unit test Rust + `npm run test:e2e` (EXE asli + OBS tiruan + test:protocol)
- [x] Integrasi Windows: volume/mute speaker & mic, volume/mute per aplikasi, tombol media, kirim kombinasi tombol, buka app/file/link (aksi deck + lampu)
- [x] Integrasi Discord: RPC lokal (mute, deafen, volume, voice channel, lampu live) + pesan webhook; pengaturan Client ID/Secret + tombol Izinkan
- [x] Uji Discord dengan aplikasi Discord milik user (Authorize, mute & deafen lewat tombol deck)
- [ ] Uji manual di PC streaming sungguhan (OBS asli, HP Android via WiFi & USB, VB-Cable)
- [x] Rilis v2.0.0 (portable EXE + installer) — https://github.com/teknisicilik/soundboard-streaming/releases/tag/v2.0.0

## 8. v2.0.3 — Update OTA di dalam aplikasi
- [x] tauri-plugin-updater + kunci tanda tangan (desktop/keystore, tidak di git); latest.json di GitHub Releases
- [x] Portable: unduh exe bertanda tangan, ganti exe sendiri, restart (`--wait-pid`); installer: NSIS mode passive
- [x] Bar "Versi baru tersedia" + progres unduh, Pengaturan → Update (cek manual, cek otomatis tiap 6 jam)
- [x] `npm run release` (build + tanda tangan + latest.json + rilis gh) dan `npm run test:update` (OTA lokal end-to-end)
- [x] Rilis v2.0.3 (OTA + redesign; draft v2.0.2 tidak dipublikasikan) — https://github.com/teknisicilik/soundboard-streaming/releases/tag/v2.0.3

## 9. Redesign UI ala Stream Deck (v2.0.3)
- [x] Deck sebagai perangkat (grid di tengah + bezel, key menyesuaikan jendela, slot kosong)
- [x] Pemilih aksi untuk slot kosong; warna flat; topbar ringkas; tab halaman/bank
- [x] Pengaturan dengan navigasi samping; web remote memakai gaya yang sama

## 10. v2.0.4 — Engine audio native (Rust/WASAPI)
- [x] Sound diputar oleh proses Soundboard sendiri (bukan msedgewebview2) → tertangkap OBS "Application Audio Capture"
- [x] Decode symphonia (mp3/wav/ogg/flac/m4a) → 48 kHz stereo di RAM; Opus/webm lewat decoder webview
- [x] Dual output WASAPI (Monitor + Stream), ikut device default Windows, mic passthrough ke Stream
- [x] Mode restart/overlap/toggle/loop/hold, trim, fade, normalisasi — sama seperti engine lama

## 11. v2.0.5 — Remote web baru, drag halus, menu halaman
- [x] Remote web: satu baris atas, tab bawah (portrait) / rail kiri (landscape), deck pas layar, swipe ganti halaman, panel OBS baru
- [x] App PC: drag tombol deck & pad berbasis pointer (klik = tekan, geser = pindah), animasi, drop ke tab halaman/bank, Esc batal
- [x] Klik kanan halaman deck / bank: Ganti nama, Hapus (dengan konfirmasi)
- [x] Perbaiki editor aksi "Buka aplikasi / file / link" (bentrok nama fungsi openPicker)
