<p align="center"><img src="desktop/assets/icon.png" width="96" alt="ikon" /></p>

<h1 align="center">Soundboard Streaming</h1>

<p align="center">
Soundboard untuk streamer di Windows yang dikendalikan dari HP Android lewat <b>WiFi</b> atau <b>kabel USB</b>.<br/>
Tekan tombol di HP, suara keluar di PC, dan bisa langsung masuk ke OBS atau Discord.
</p>

<p align="center">
<a href="../../releases/latest"><b>⬇ Download versi terbaru</b></a>
</p>

![Deck di aplikasi PC](docs/deck-desktop.png)

| Deck di HP (web remote) | Panel OBS di PC |
|---|---|
| <img src="docs/deck-web.png" width="300" /> | <img src="docs/obs-panel.png" width="260" /> |

<details><summary>Screenshot lain</summary>

![Soundboard di aplikasi PC](docs/desktop.png)

| Remote Android | Pilih koneksi |
|---|---|
| <img src="docs/android-board.png" width="280" /> | <img src="docs/android-connect.png" width="280" /> |

| Tab OBS di web remote |
|---|
| <img src="docs/web-obs.png" width="280" /> |

</details>

---

## Daftar isi
- [Fitur](#fitur)
- [Download & install](#download--install)
- [Mulai cepat (5 menit)](#mulai-cepat-5-menit)
- [Menghubungkan HP](#menghubungkan-hp)
- [Supaya suara masuk ke OBS / Discord](#supaya-suara-masuk-ke-obs--discord)
- [Mengelola sound](#mengelola-sound)
- [Deck (ala Stream Deck)](#deck-ala-stream-deck)
- [Integrasi OBS](#integrasi-obs)
- [Integrasi Discord](#integrasi-discord)
- [Hotkey keyboard](#hotkey-keyboard)
- [Masalah umum](#masalah-umum)
- [Untuk developer](#untuk-developer)
- [Lisensi & kredit](#lisensi--kredit)

---

## Fitur

**🎛️ Deck (ala Stream Deck)**
- Halaman berisi kotak-kotak tombol yang bisa diisi apa saja: **sound**, **ganti scene**, **transisi**, **stream/rekam**, **mute mic**, **tampil/sembunyi source**, **simpan replay**, **STOP**, atau **pindah halaman**.
- Satu tombol bisa menjalankan **beberapa aksi berurutan** (misalnya sound whoosh → tunggu 300 ms → pindah ke scene BRB → sembunyikan webcam).
- Tombol **menyala sesuai keadaan**: scene yang sedang tayang (merah, TAYANG), LIVE/REC dengan timer, mic yang di-mute, dan sound yang sedang main.
- **⚡ Isi otomatis**: buat tombol untuk semua scene OBS, stream/rekam, mute, dan sound dalam satu klik.
- Tampil di app PC dan di HP (web remote), plus **hotkey global** per tombol.

**Desktop (Windows)**
- Grid pad yang besar dan berwarna: emoji, label, warna, dan bisa diurutkan dengan drag & drop.
- **Bank/halaman** untuk mengelompokkan sound (Meme, SFX, Musik, …).
- Import lewat **drag & drop** file atau folder (mp3, wav, ogg, flac, m4a, aac, opus, webm).
- **Dual output:** satu sound dimainkan bersamaan ke *Monitor* (headset kamu) dan *Stream* (VB-Cable/OBS), dengan volume terpisah.
- 5 mode tombol: **Restart, Overlap, Toggle, Loop, Hold** (bunyi selama ditahan, cocok untuk sensor "beep").
- Volume per pad, **trim** awal/akhir, **fade in/out**.
- **Normalisasi otomatis** supaya semua sound sama kerasnya dan tidak ada yang mengagetkan penonton.
- **STOP ALL** (tombol panik) di PC, HP, dan hotkey.
- **Global hotkey** per pad, tetap jalan walau kamu sedang di dalam game.
- **Mic passthrough:** mic + soundboard digabung ke satu device untuk Discord atau game.
- **Kontrol OBS** (panel 🎬 OBS): ganti scene, studio mode + transisi, mulai/stop **stream** & **rekam** (dengan timer dan bitrate), pause rekam, **replay buffer** + simpan klip, virtual camera, **mixer audio** (mute + volume), tampil/sembunyikan **source**, dan statistik CPU/FPS/drop.
- **Sound saat pindah scene:** pilih sound (opsional) untuk tiap scene OBS, dan sound itu otomatis diputar setiap OBS pindah ke scene tersebut.
- Pad bisa mengganti scene OBS, dan judul sound bisa tampil di source Text ("now playing").
- Berjalan di **system tray**.
- 20 **contoh sound** bawaan untuk mencoba.

**Remote Android** (v1.0.0, khusus soundboard; kontrol OBS dari HP pakai web remote)
- Koneksi **USB** (otomatis, latency ±2–5 ms), **Scan QR**, **cari otomatis di WiFi**, atau **manual** (IP + PIN).
- Tab bank, pad berwarna dengan progress bar untuk sound yang sedang main.
- STOP ALL, volume master, dan volume per pad.
- Getar saat ditekan, layar tetap menyala, dan **auto-reconnect**.
- **Kirim sound dari HP** langsung ke library di PC.

**Web remote (tanpa install app)**: scan QR di PC pakai kamera HP mana pun (Android, iPhone, tablet), dan soundboard langsung terbuka di browser. Ada tiga tab:
- **🎛️ Deck**: tombol deck yang kamu susun di PC. Ini tab utama untuk dipakai saat live.
- **🎵 Soundboard**: pad, bank, volume master, STOP, kirim sound ke PC.
- **🎬 OBS**: semua kontrol OBS di atas (scene, stream, rekam, replay, mixer, source) plus pengaturan *sound saat pindah scene*. Mulai/stop stream selalu meminta konfirmasi supaya tidak tertekan tanpa sengaja.

---

## Download & install

Buka halaman [**Releases**](../../releases/latest), lalu download:

| File | Untuk |
|---|---|
| `SoundboardStreaming-x.y.z-portable.exe` | Aplikasi PC (Windows 10/11), tanpa install. Data disimpan di folder `SoundboardData` di sebelah file exe |
| `SoundboardStreaming-x.y.z-setup.exe` | Sama, tapi lewat installer (shortcut Start Menu, bisa di-uninstall). Data disimpan di `%APPDATA%\Soundboard Streaming` |
| `SoundboardRemote-1.0.0.apk` | App remote Android 8.0+ (opsional, ada di [rilis v1.0.0](../../releases/tag/v1.0.0)). Tanpa app pun bisa: pakai web remote |

**Jalankan di PC:** taruh `portable.exe` di folder sendiri (misalnya `D:\Soundboard\`), lalu jalankan. Folder `SoundboardData` akan dibuat di sebelahnya. Untuk update, cukup ganti file exe-nya, data tetap aman. Karena aplikasinya belum ditandatangani sertifikat, Windows SmartScreen mungkin menampilkan peringatan. Klik **More info → Run anyway**.

**Update:** mulai v2.0.3 aplikasi mengecek update sendiri (saat dibuka dan tiap 6 jam). Kalau ada versi baru, muncul bar **🔄 Versi baru tersedia** di bawah menu atas. Klik **Update sekarang**: file diunduh dari GitHub, tanda tangannya dicek, lalu aplikasi restart di versi baru. Versi portable mengganti file exe-nya sendiri, dan versi installer menjalankan installer secara otomatis. Sound dan pengaturan tidak berubah. Cek manual atau matikan cek otomatis ada di ⚙️ Pengaturan → 🔄 Update aplikasi. Dari v2.0.1 ke bawah (v2.0.2 tidak pernah dirilis), update satu kali secara manual (ganti exe-nya).

**Install di Android:** salin file `.apk` ke HP lalu buka. Kalau diminta, izinkan **Install dari sumber tidak dikenal** untuk aplikasi yang kamu pakai membuka file (Files/Chrome).

---

## Mulai cepat (5 menit)

1. **Jalankan Soundboard Streaming** di PC. Saat pertama kali muncul dialog **Windows Firewall**, centang **Private networks** lalu klik **Allow** (dibutuhkan untuk koneksi WiFi).
2. Klik **🎁 Muat contoh sound** supaya langsung ada 20 sound untuk dicoba (bank *Reaksi*, *SFX*, *Musik & Utility*).
3. Klik pad mana saja. Kalau suara keluar di speaker/headset, berarti PC sudah siap.
4. Di HP, scan QR di aplikasi PC pakai **kamera HP** untuk membuka web remote (tanpa install apa pun), atau pakai app **Soundboard Remote** (lihat bagian berikut).
5. Tekan pad di HP, dan suaranya keluar di PC. 🎉

---

## Menghubungkan HP

PIN 6 digit dan QR code selalu tampil di panel kiri bawah aplikasi PC (**Hubungkan HP**).

### A. WiFi, scan QR (paling mudah)
1. Pastikan HP dan PC terhubung ke **router/WiFi yang sama**.
2. Di app HP pilih **Scan QR**, lalu arahkan kamera ke QR di aplikasi PC.
3. Langsung terhubung, PIN sudah ada di dalam QR.

### B. WiFi, cari otomatis
1. Di app HP pilih **Cari di WiFi**.
2. Ketuk nama PC yang muncul, lalu masukkan **PIN** dari aplikasi PC.

### C. USB (paling cepat dan stabil, tidak butuh WiFi)
1. Di HP aktifkan **Opsi developer**: *Setelan → Tentang ponsel → ketuk "Nomor bentukan / Build number" 7×*.
2. Masuk *Setelan → Sistem → Opsi developer*, lalu aktifkan **USB debugging**.
3. Colok HP ke PC dengan kabel data. Di HP akan muncul **"Izinkan USB debugging?"**. Centang *Selalu izinkan dari komputer ini*, lalu **Izinkan**.
4. Chip **USB** di aplikasi PC berubah hijau. Di app HP pilih **USB**.
   (Atau klik **Pengaturan → USB → Buka app di HP** dari PC, maka app di HP akan terbuka dan langsung tersambung.)

> Mode USB tidak memerlukan PIN, karena hanya perangkat yang dicolok dan diizinkan yang bisa masuk.

### D. Manual
Pilih **Manual**, lalu isi IP PC (contoh `192.168.1.5`), port `4460`, dan PIN.

### E. Tanpa app (web remote)
Scan QR di aplikasi PC dengan **kamera bawaan HP**, lalu buka link-nya. Soundboard muncul di browser, dan bisa juga dipakai dari iPhone atau tablet.

---

## Supaya suara masuk ke OBS / Discord

Buka **⚙ Pengaturan → Output audio**.

| Kebutuhan | Cara |
|---|---|
| **Penonton stream mendengar sound** (OBS) | Cukup **Monitor = Default**. OBS menangkap *Desktop Audio*, jadi sound otomatis ikut. |
| **Sound terpisah dari audio game di OBS** | Install [VB-Cable](https://vb-audio.com/Cable/) (gratis). Set **Stream = CABLE Input**. Di OBS tambahkan *Audio Input Capture* → **CABLE Output**. |
| **Teman di Discord/game mendengar sound + suara kamu** | Install VB-Cable. Set **Stream = CABLE Input**, aktifkan **Mic passthrough** (pilih mic kamu). Di Discord: *Input device* = **CABLE Output**. |

- **Monitor** adalah yang kamu dengar sendiri di headset. Tiap output bisa diatur volumenya.
- Kalau Stream dan Monitor memakai device yang sama, sound diputar sekali saja (tidak dobel).
- Matikan *Echo cancellation / Noise suppression* Discord untuk input CABLE supaya sound tidak terpotong.

---

## Mengelola sound

| Aksi | Cara |
|---|---|
| Import | Seret file/folder ke jendela, atau tombol **⤓ Import** |
| Import dari HP | Di app HP, tombol **⤒** (kirim file) |
| Edit pad | **Klik kanan** pad, atau tombol **⋯** di pojok pad |
| Pindah urutan | Seret pad ke posisi lain |
| Pindah bank | Seret pad ke nama bank di sidebar, atau pilih di menu edit |
| Bank baru | Tombol **＋** di sidebar · dobel-klik nama bank untuk ganti nama |
| Hapus bank | Tombol ✎ di bank → ketik `HAPUS` |
| Cari | Kotak **Cari sound…** (mencari di semua bank) |
| Ukuran pad | Slider **Ukuran** di kanan atas |

**Mode tombol**
- **Restart**: tekan lagi untuk mulai dari awal (default).
- **Overlap**: tekan berkali-kali untuk suara menumpuk (cocok untuk efek "pew pew").
- **Toggle**: tekan sekali untuk main, tekan lagi untuk stop.
- **Loop**: berulang terus sampai ditekan lagi (musik latar).
- **Hold**: bunyi hanya selama tombol ditahan (sensor *beep*).

Di app HP, tombol **⚙︎ (Tune)** mengaktifkan *mode atur volume*: ketuk pad untuk mengatur volumenya.

---

## Deck (ala Stream Deck)

Deck adalah halaman berisi tombol besar yang bisa kamu isi bebas, mirip Stream Deck. Satu ketukan cukup untuk ganti scene, memutar sound, mute mic, dan sebagainya, tanpa perlu membuka tab OBS dulu.

### Membuat tombol
1. Di app PC, klik **🎛️ Deck** di kiri atas.
2. Cara cepat: klik **⚡ Isi otomatis**, centang yang diinginkan (scene OBS, stream/rekam, mute, STOP, atau semua sound dari satu bank), lalu klik **Tambahkan**.
3. Atau klik **＋ Tombol** / kotak **＋**. Editor terbuka:
   - **Label & emoji** boleh dikosongkan, nanti terisi otomatis dari aksi pertama (nama scene, nama sound, dan sebagainya).
   - Pilih **warna**, **halaman**, dan **hotkey global** kalau perlu.
   - Di bagian **Aksi**, pilih jenis aksi lalu klik **＋ Tambah aksi**. Aksi dijalankan berurutan dari atas ke bawah, dan urutannya bisa diubah dengan ↑ ↓.
   - Klik **▶ Coba** untuk menguji.
4. Edit tombol dengan **klik kanan** atau tombol **⋯**. Ubah urutan dengan **seret**, atau seret ke nama halaman di kiri untuk memindahkannya.
5. **Kolom** dan **Ukuran** di kanan atas mengatur tata letak. Jumlah kolom ikut tampil di HP.

### Jenis aksi
| Aksi | Keterangan |
|---|---|
| 🔊 Putar sound | Memutar sound dari library, mengikuti mode pad-nya (hold = bunyi selama tombol ditahan) |
| ⏹️ Stop semua sound | Sama seperti tombol STOP |
| 🎬 Ganti scene OBS | Langsung tayang (juga saat studio mode aktif) |
| ✨ Transisi | Preview → Program (studio mode) |
| 📡 Stream · ⏺️ Rekam · ⏪ Replay buffer · 📷 Virtual camera · 🎞️ Studio mode | Mode *Toggle*, *Mulai/nyalakan*, atau *Stop/matikan* |
| ⏸️ Jeda/lanjut rekam · 💾 Simpan replay | |
| 🎙️ Mute audio OBS | Pilih sumber audio, lalu mode *Toggle / Mute / Unmute* |
| 👁️ Tampil/sembunyi source | Pilih scene (kosong = scene yang sedang tayang) dan nama source |
| ⏱️ Tunggu | Jeda 0–10.000 ms di antara aksi |
| 📁 Buka halaman deck | Pindah ke halaman lain (seperti folder di Stream Deck) |
| 🔉 Volume Windows | Atur ke nilai tertentu, naikkan, atau turunkan volume speaker default |
| 🔇 Mute speaker · 🎤 Mute mic Windows | Mode *Toggle / Mute / Unmute* untuk speaker dan mic default Windows |
| 🎚️ Volume aplikasi · 🔕 Mute aplikasi | Per aplikasi yang sedang memutar suara (mis. `chrome`, `Spotify`), seperti di Volume Mixer |
| ⏯️ Tombol media | Play/pause, berikutnya, sebelumnya, stop (Spotify, YouTube, dll.) |
| ⌨️ Tekan kombinasi tombol | Mengirim mis. `Ctrl+Shift+M` ke aplikasi yang sedang aktif |
| 🚀 Buka aplikasi / file / link | Pilih aplikasi dari daftar Start Menu, klik 📄 untuk memilih file/program atau 📁 untuk folder, atau ketik `https://…` |
| 🎙️ Discord: mute · 🎧 deafen | Mode *Toggle / Mute / Unmute* di aplikasi Discord PC ([perlu disambungkan](#integrasi-discord)) |
| 🔊 Discord: volume | Volume mic (0–100) atau suara orang lain (0–200) |
| 📞 Discord: masuk/keluar voice | Pilih voice channel dari server kamu, atau keluar dari voice |
| 💬 Discord: kirim pesan | Lewat webhook channel, mis. pengumuman "Aku LIVE!" |

### Contoh tombol
- **BRB dengan sound transisi:** 🔊 whoosh → ⏱️ 300 ms → 🎬 BRB → 👁️ sembunyikan *Webcam*.
- **Mulai acara:** 🎬 Starting Soon → 📡 Stream: mulai → 🔊 jingle.
- **Panik:** 🎙️ Mic: mute → ⏹️ stop semua sound → 🎬 BRB.
- **Folder meme:** buat halaman *Meme* berisi tombol sound, lalu di halaman utama buat tombol 📁 *Buka halaman: Meme*, dan di halaman *Meme* buat tombol ⬅️ *Kembali*.

### Lampu tombol
Tombol menyala sesuai keadaan dari aksi pertamanya: scene yang sedang tayang (**TAYANG**, merah), scene di preview (**PREVIEW**, hijau), **LIVE / REC** beserta timer, **MUTE**, source yang **TERSEMBUNYI**, dan sound yang sedang main (▶). Tombol OBS tampil redup saat OBS belum terhubung. Tombol Windows menampilkan volume dan **MUTE / MIC ON**, tombol Discord menampilkan **MUTE / DEAFEN / DI VOICE** (redup saat Discord belum terhubung).

### Di HP
Buka web remote (scan QR di PC), tab **🎛️ Deck**. Halaman tampil sebagai pilihan di atas. Tombol stream selalu meminta konfirmasi supaya siaran tidak mulai atau berhenti karena tertekan tanpa sengaja.

---

## Integrasi OBS

### Menyambungkan
1. Di OBS (versi 28 ke atas): **Tools → WebSocket Server Settings**, centang **Enable WebSocket server**. Klik **Show Connect Info** untuk melihat port (default `4455`) dan password.
2. Di Soundboard: **⚙ Pengaturan → OBS**, centang *Hubungkan ke OBS*, lalu isi URL `ws://127.0.0.1:4455` dan password.
3. Chip **OBS** di atas berubah hijau. Kalau OBS ditutup lalu dibuka lagi, koneksi tersambung ulang sendiri.

### Panel kontrol OBS
Klik tombol **🎬 OBS** di kanan atas aplikasi PC, atau buka tab **🎬 OBS** di web remote di HP.

| Bagian | Fungsi |
|---|---|
| **Stream / Rekam** | Mulai/stop siaran (minta konfirmasi), timer, bitrate. Mulai/stop/jeda rekaman. |
| **Replay / VCam** | Nyalakan replay buffer, **💾 Simpan replay** (klip terakhir), nyala/matikan virtual camera. Tombol abu-abu berarti fitur itu belum diaktifkan di OBS. |
| **Scene** | Ketuk scene untuk langsung tayang (kotak merah = sedang tayang). Dengan **Studio mode** aktif, ketuk = kirim ke *Preview* (hijau), lalu tekan **Transisi ➜**. |
| **Sound saat pindah scene** | Klik **Atur**, lalu pilih sound untuk tiap scene. *Scene lain (default)* dipakai untuk scene yang tidak punya sound sendiri. |
| **Audio mixer** | Mute/unmute (🔊/🔇) dan geser volume tiap sumber audio OBS. |
| **Source** | Tampilkan/sembunyikan (👁/🚫) source di scene yang sedang tayang, misalnya webcam atau overlay. |

### Sound saat pindah scene
Contoh: pindah ke scene *BRB* memutar "whoosh", dan pindah ke *Ending* memutar jingle penutup. Sound diputar setiap OBS **benar-benar** pindah scene, entah dipicu dari OBS, hotkey OBS, Stream Deck, web remote, atau pad soundboard. Kalau pad yang mengganti scene adalah sound scene itu sendiri, sound tidak diputar dua kali.

### Lainnya
- **Ganti scene dari pad:** edit pad → *Scene OBS saat diputar*.
- **Now playing:** buat source *Text (GDI+)* di OBS, lalu pilih di *Source Text untuk "now playing"*. Judul sound yang sedang main akan tampil di stream.

---

## Integrasi Discord
Tombol deck bisa mute/deafen, mengatur volume, dan masuk/keluar voice channel di aplikasi Discord yang terbuka di PC yang sama (lewat RPC lokal Discord). Discord hanya mengizinkan ini untuk aplikasi Discord milikmu sendiri, jadi sekali saja:

1. Buka [Discord Developer Portal](https://discord.com/developers/applications) → **New Application** (nama bebas, mis. *Soundboard*).
2. Menu **OAuth2**: salin **Client ID**, klik **Reset Secret** lalu salin **Client Secret**, dan di **Redirects** tambahkan `http://localhost` → **Save Changes**.
3. Di Soundboard: ⚙️ Pengaturan → 💬 Discord → centang **Hubungkan ke Discord**, isi Client ID & Client Secret.
4. Klik **🔑 Izinkan di Discord**, lalu klik **Authorize** di jendela yang muncul di Discord.

Izin disimpan dan diperbarui otomatis. Client Secret dan token hanya disimpan di `library.json` di PC kamu.

**Pesan ke channel** (aksi 💬) tidak butuh langkah di atas: cukup buat webhook di server kamu (Edit Channel → Integrations → Webhooks → New Webhook → Copy Webhook URL) dan tempel di Pengaturan → Discord → Webhook.

---

## Hotkey keyboard

- Edit pad → klik kolom **Hotkey global** → tekan kombinasi, misalnya `Ctrl+Alt+1`, `F13`, atau `num5`.
- Hotkey bekerja walau aplikasi di belakang atau sedang main game.
- **STOP ALL** default: `Ctrl+Alt+End` (bisa diganti di Pengaturan → Umum).
- Tombol huruf/angka wajib memakai Ctrl/Alt/Shift supaya tidak mengganggu ketikan. F1–F24 dan Numpad boleh tanpa modifier.

---

## Masalah umum

| Masalah | Solusi |
|---|---|
| HP tidak menemukan PC di WiFi | Pastikan satu jaringan (bukan WiFi tamu). Izinkan aplikasi di **Windows Firewall** untuk *Private* (Windows Security → Firewall → Allow an app). Pastikan profil jaringan Windows = **Private**. Atau pakai Scan QR / Manual. |
| "PIN salah" | Lihat PIN terbaru di aplikasi PC (bisa berubah kalau kamu klik *Buat baru*). |
| Chip USB "izinkan di HP" | Buka layar HP dan ketuk **Izinkan** pada dialog USB debugging. |
| Chip USB "tidak ada HP" | Pakai kabel **data** (bukan kabel charge saja), aktifkan USB debugging, coba port USB lain. Beberapa merk perlu mode USB **File transfer**. |
| USB putus-sambung saat Android Studio terbuka | Dua versi `adb` saling mematikan. Tutup Android Studio, atau pakai mode WiFi. |
| Suara tidak masuk Discord | Cek bagian [OBS / Discord](#supaya-suara-masuk-ke-obs--discord). Input Discord harus **CABLE Output**. |
| Hotkey tidak jalan | Mungkin dipakai aplikasi lain. Pesan peringatan muncul di Pengaturan → Umum. |
| Chip OBS merah "OBS tidak berjalan" | Buka OBS dan pastikan **Enable WebSocket server** dicentang. Port di URL harus sama dengan di OBS. |
| "Password OBS salah" | Salin ulang password dari OBS → WebSocket Server Settings → **Show Connect Info**. |
| Tombol Replay abu-abu | Aktifkan replay buffer di OBS: *Settings → Output → Replay Buffer*. |
| Windows SmartScreen memblokir | Klik **More info → Run anyway** (aplikasi belum bersertifikat). |

Data aplikasi (library + file sound) tersimpan di folder `SoundboardData` di sebelah file exe portable (atau `%APPDATA%\Soundboard Streaming\data` untuk versi installer), atau buka lewat **Pengaturan → 📂 Buka folder data**. Backup folder ini untuk memindahkan soundboard ke PC lain.

---

## Untuk developer

```
soundboard/
├─ desktop/          App PC (Windows) — Tauri 2 + Rust
│  ├─ src-tauri/     Rust: library, server HTTP+WebSocket, discovery UDP, adb, OBS, deck, hotkey, tray
│  ├─ src/renderer/  UI + engine audio (Web Audio, dual output via setSinkId); tauri-bridge.js = window.sb
│  ├─ src/web/       web remote (di-embed ke EXE, disajikan oleh server)
│  └─ test/          tes end-to-end (EXE asli + server OBS tiruan) dan tes protokol
├─ android/          App remote (Kotlin + Jetpack Compose, OkHttp, ZXing)
├─ samples/          Contoh sound + samples.json (bank, emoji, mode) — di-embed ke EXE
└─ tools/            Generator ikon & contoh sound (Python)
```

**Desktop** (Node 20+, Rust stable + MSVC Build Tools, WebView2 — sudah ada di Windows 10/11)
```bash
cd desktop
npm install
npm start                 # jalankan versi dev (tauri dev)
npm test                  # unit test Rust (store, hotkey, adb, OBS)
npm run test:e2e          # setelah `cargo build` di src-tauri: jalankan EXE tersembunyi (port 4490) melawan
                          # OBS tiruan, uji OBS, scene sound, deck, engine audio + seluruh test:protocol
npm run test:protocol     # (app harus berjalan) tes discovery, PIN, upload, play/stop, OBS
npm run mock:obs          # jalankan OBS tiruan di ws://127.0.0.1:4475 (password test123)
npm run build             # salin adb dari Android SDK, build EXE + installer NSIS
npm run release -- --notes notes.md --title "vX.Y.Z — ..." --publish
                          # build + tanda tangani update + latest.json → dist/vX.Y.Z, lalu rilis GitHub
                          # (tambah --draft untuk draft; --skip-build memakai hasil build terakhir)
npm run test:update       # tes update OTA lokal; jalankan dulu:
                          # node scripts/release.js --skip-build --base-url http://127.0.0.1:8123
```
**Update OTA:** `tauri-plugin-updater` membaca `latest.json` di rilis GitHub terbaru (target `windows-x86_64-portable`
dan `windows-x86_64-nsis`). Artefak ditandatangani dengan kunci di `desktop/keystore/updater.key` + `updater.password`
(tidak masuk git, **wajib di-backup**: tanpa kunci ini, versi yang sudah terpasang tidak bisa menerima update lagi).
Public key ada di `tauri.conf.json`, dan tanda tangan terikat ke nomor versi (`requireSignedVersion`).
Hasil build: `src-tauri/target/release/SoundboardStreaming.exe` (portable, satu file: contoh sound dan adb sudah di dalamnya)
dan `src-tauri/target/release/bundle/nsis/*-setup.exe` (installer). Dev aid: `SBS_USERDATA=<folder>` menjalankan
instance terpisah, `SBS_EVAL=<js>` (build debug) menjalankan skrip di jendela setelah dimuat.

**Android** (JDK 17+, Android SDK 37)
```bash
cd android
./gradlew assembleDebug
./gradlew assembleRelease # butuh keystore.properties (lihat keystore.properties.example)
```

**Protokol** (WebSocket `ws://<pc>:4460/ws`, JSON):
- HP → PC: `hello{pin}`, `play{id}`, `release{id}`, `stop{id}`, `stopAll`, `master{v}`, `volume{id,v}`, `ping{ts}`
- PC → HP: `welcome`, `library{banks,sounds,master}`, `playing{items:[{id,pos,dur,loop}]}`, `master{v}`, `pong{ts}`, `error{code}`
- Discovery: kirim UDP `SBS_DISCOVER` ke port `4461`, PC menjawab `{"t":"sbs","name","port"}`
- Upload: `POST /upload?name=<file>&bank=<id>` dengan header `X-Pin`
- Koneksi dari `127.0.0.1` (USB lewat `adb reverse`) tidak perlu PIN.

---

## Lisensi & kredit

- Kode: [MIT](LICENSE) © Teknisi Cilik
- Contoh sound: CC0 / Public Domain, lihat [samples/CREDITS.md](samples/CREDITS.md)
- `adb` dari Android SDK Platform-Tools (Apache 2.0) dibundel untuk mode USB.
