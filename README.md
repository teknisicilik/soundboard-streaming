<p align="center"><img src="desktop/assets/icon.png" width="96" alt="ikon" /></p>

<h1 align="center">Soundboard Streaming</h1>

<p align="center">
Soundboard untuk streamer di Windows yang dikendalikan dari HP Android lewat <b>WiFi</b> atau <b>kabel USB</b>.<br/>
Tekan tombol di HP, suara keluar di PC, dan bisa langsung masuk ke OBS atau Discord.
</p>

<p align="center">
<a href="../../releases/latest"><b>⬇ Download versi terbaru</b></a>
</p>

![Aplikasi desktop](docs/desktop.png)

| Remote Android | Pilih koneksi |
|---|---|
| <img src="docs/android-board.png" width="280" /> | <img src="docs/android-connect.png" width="280" /> |

| Panel OBS di PC | Tab OBS di web remote |
|---|---|
| <img src="docs/obs-panel.png" width="280" /> | <img src="docs/web-obs.png" width="280" /> |

---

## Daftar isi
- [Fitur](#fitur)
- [Download & install](#download--install)
- [Mulai cepat (5 menit)](#mulai-cepat-5-menit)
- [Menghubungkan HP](#menghubungkan-hp)
- [Supaya suara masuk ke OBS / Discord](#supaya-suara-masuk-ke-obs--discord)
- [Mengelola sound](#mengelola-sound)
- [Integrasi OBS](#integrasi-obs)
- [Hotkey keyboard](#hotkey-keyboard)
- [Masalah umum](#masalah-umum)
- [Untuk developer](#untuk-developer)
- [Lisensi & kredit](#lisensi--kredit)

---

## Fitur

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

**Web remote (tanpa install app)**: scan QR di PC pakai kamera HP mana pun (Android, iPhone, tablet), dan soundboard langsung terbuka di browser. Ada dua tab:
- **🎵 Soundboard**: pad, bank, volume master, STOP, kirim sound ke PC.
- **🎬 OBS**: semua kontrol OBS di atas (scene, stream, rekam, replay, mixer, source) plus pengaturan *sound saat pindah scene*. Mulai/stop stream selalu meminta konfirmasi supaya tidak tertekan tanpa sengaja.

---

## Download & install

Buka halaman [**Releases**](../../releases/latest), lalu download:

| File | Untuk |
|---|---|
| `SoundboardStreaming-x.y.z-portable.exe` | Aplikasi PC (Windows 10/11), tanpa install. Data disimpan di folder `SoundboardData` di sebelah file exe |
| `SoundboardRemote-1.0.0.apk` | App remote Android 8.0+ (opsional, ada di [rilis v1.0.0](../../releases/tag/v1.0.0)). Tanpa app pun bisa: pakai web remote |

**Jalankan di PC:** taruh `portable.exe` di folder sendiri (misalnya `D:\Soundboard\`), lalu jalankan. Folder `SoundboardData` akan dibuat di sebelahnya. Untuk update, cukup ganti file exe-nya, data tetap aman. Karena aplikasinya belum ditandatangani sertifikat, Windows SmartScreen mungkin menampilkan peringatan. Klik **More info → Run anyway**.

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
├─ desktop/          Electron app (Windows)
│  ├─ src/main/      main process: library, server HTTP+WebSocket, discovery UDP, adb, OBS
│  ├─ src/renderer/  UI + engine audio (Web Audio, dual output via setSinkId)
│  ├─ src/web/       web remote (disajikan oleh server)
│  └─ test/          tes protokol end-to-end, tes OBS + server OBS tiruan
├─ android/          App remote (Kotlin + Jetpack Compose, OkHttp, ZXing)
├─ samples/          Contoh sound + samples.json (bank, emoji, mode)
└─ tools/            Generator ikon & contoh sound (Python)
```

**Desktop**
```bash
cd desktop
npm install
npm start                 # jalankan
npm run test:protocol     # (app harus berjalan) tes discovery, PIN, upload, play/stop, OBS
npm run test:obs          # tes kontrol OBS terhadap server OBS tiruan (tanpa OBS asli)
npm run mock:obs          # jalankan OBS tiruan di ws://127.0.0.1:4475 (password test123)
npm run dist              # build portable ke desktop/dist (dist:all = + installer)
```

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
