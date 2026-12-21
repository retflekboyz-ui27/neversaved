# Neversaved by Nevercry (Tahap 1–5, versi web)

Cloud storage pribadi yang memakai channel Telegram privat sebagai penyimpanan.
Seluruh aplikasi berjalan di browser (Next.js, tanpa backend sendiri). Browser berbicara
langsung ke Telegram lewat MTProto (GramJS, WebSocket). Jadi cocok untuk Vercel.

Demo: <https://neversaved.vercel.app> · Repo web: <https://github.com/retflekboyz-ui27/neversaved> · Aplikasi Android: <https://github.com/retflekboyz-ui27/neversaved-android>

## Sudah ada
- Setup API ID / API Hash (disimpan terenkripsi AES-256-GCM di browser, tidak di log, tidak ke server pihak ketiga)
- Login nomor telepon + kode, verifikasi dua langkah, dan kode QR (plus tombol buka di aplikasi Telegram)
- Membuat drive (channel privat) dan menemukan drive lama (pemulihan metadata dari pesan tersemat)
- Folder (disimpan di manifest), unggah, unduh, hapus file
- Metadata format v1: manifest tersemat + caption `NSV1 {json}` per file
- Tahap 3:
  - File di atas 200 MB dipecah otomatis menjadi beberapa bagian (part) maksimal 190 MB per bagian,
    lalu digabung lagi saat diunduh/dipratinjau
  - Jeda dan lanjut transfer (unggah maupun unduh) lewat tombol di kartu transfer atau tab Transfer
  - Deteksi duplikat: file dengan nama dan ukuran yang sama di drive yang sama dilewati otomatis
  - Semua file (foto, audio, video, dokumen) diunggah apa adanya sebagai dokumen Telegram
    (tidak dikompresi/dikonversi jadi foto) supaya byte dan nama file tetap utuh
- **Tampilan file bisa dipilih Grid atau Daftar (diingat di browser). Ada mode Seleksi di halaman File: tekan Pilih, lalu pilih file satu per satu atau Pilih semua, dan lakukan aksi massal (Unduh, Arsipkan/Keluarkan dari arsip, Pindah ke sampah/Pulihkan, atau Hapus permanen di Sampah). Tombol Back Android keluar dari mode seleksi lebih dulu.**
- **Galeri**: tab Galeri menampilkan grid media dengan thumbnail foto dan video, lalu tap untuk membuka
  galeri layar penuh dengan geser/swipe atau tombol panah. Tap area kosong/tengah media untuk
  menyembunyikan atau menampilkan kembali bilah atas & bawah.
- **Thumbnail video**: frame diambil lewat streaming tanpa mengunduh seluruh file, lalu disimpan
  sementara di memori (tidak permanen di HP). Di APK, thumbnail video dibuat dengan
  **MediaMetadataRetriever native Android** yang membaca langsung dari stream lewat
  `BridgeMediaDataSource` (bukan `<video>` WebView), dan bila opsi **Enkripsi thumbnail** aktif,
  thumbnail disimpan sebagai cache terenkripsi permanen di penyimpanan internal aplikasi.
- **Streaming video & audio**: di browser diputar oleh elemen `<video>`/`<audio>` melalui Service
  Worker dengan range request ke Telegram. Di APK, video/audio diputar oleh **pemutar native
  ExoPlayer (Media3)** dengan kontrol ala galeri HP dan streaming langsung dari Telegram (prefetch
  potongan, tanpa unduh penuh); bila pemutar native tidak tersedia, otomatis kembali ke pemutar
  WebView + Service Worker. Jika streaming tidak didukung (browser tanpa Service Worker/secure
  context), otomatis kembali ke mode unduh lalu putar.
- **Tombol Bagikan** di galeri: di web memakai Web Share API (`navigator.share` dengan file); di APK
  memakai bridge native `shareBegin/shareWrite/shareEnd` yang langsung membuka menu berbagi Android
  (`Intent.ACTION_SEND` lewat FileProvider) tanpa menyimpan file ke folder Download
- **Pengaturan** bergaya aplikasi mobile: Akun, Cadangan, Penyimpanan, Penampilan, Pemutaran,
  Notifikasi, Keamanan, Izin, Lanjutan (transfer, retry, log), dan Tentang. Preferensi tersimpan di browser
- **Navigasi bawah**: Beranda, File, Galeri, Pengaturan
- Service Worker (`public/sw.js`) hanya dipakai untuk streaming media; tidak ada cache aplikasi atau
  salinan file di perangkat. Manifest PWA ada di `public/manifest.webmanifest`.
- Thumbnail gambar dan video dimuat malas (lazy) dan dibatasi ukuran cache-nya di Pengaturan
- Cadangkan file atau folder (struktur folder dipertahankan bila diinginkan)

### Tahap 4 — Enkripsi file & metadata + kode pemulihan
- Setiap **drive baru** dibuat terenkripsi penuh:
  - Kunci utama acak 256-bit per drive.
  - **Metadata** (nama drive, daftar folder, nama file, MIME, status sampah/arsip) dienkripsi
    **AES-256-GCM**; caption Telegram berisi `NSV2 {iv, ct}` dan manifest `NSV2-MANIFEST ...`.
  - **Isi file** dienkripsi **AES-256-CTR** per potongan dengan counter acak 16 byte per part
    (`civ` di metadata). Karena CTR mendukung random access, streaming video/audio dan Range
    request tetap bisa mendekripsi sebagian file tanpa mengunduh semuanya.
  - Kunci utama dibungkus (wrap) dengan kunci turunan **PBKDF2-SHA256** (310.000 iterasi) dari
    **kata sandi enkripsi** dan dari **kode pemulihan** (`NS-XXXX-XXXX-XXXX-XXXX-XXXX`).
  - Kode pemulihan ditampilkan sekali saat drive dibuat; bisa dibuat ulang di
    Pengaturan → Keamanan → Buat ulang kode pemulihan (kode lama langsung tidak berlaku).
- Drive yang terkunci menampilkan layar buka kunci; masukkan kata sandi enkripsi **atau** kode
  pemulihan. Di web, kunci drive disimpan di `sessionStorage` selama sesi dan hilang saat tab
  ditutup. Di aplikasi Android, kunci drive disimpan terenkripsi lewat Android Keystore sehingga
  tidak perlu dimasukkan ulang setiap kali APK dibuka; tekan **Kunci** di Pengaturan untuk
  menguncinya kembali.
- Drive lama (format `NSV1`) tetap bisa dibaca dan diunggah tanpa enkripsi; halaman Keamanan
  menjelaskan statusnya. Drive baru otomatis terenkripsi.

### Tahap 5 — Tempat sampah, arsip, dan versi
- **Tempat sampah**: tombol sampah pada file memindahkannya ke sampah (bisa dipulihkan).
  Filter **Semua / Arsip / Sampah** ada di halaman File. Hapus permanen hanya dari detail file
  di sampah atau dari galeri.
- **Arsip**: arsipkan file agar tersembunyi dari daftar utama dan Beranda tanpa menghapusnya;
  buka lewat filter Arsip atau dari detail file.
- **Versi file**: dari detail file, pilih **Unggah versi baru**. Versi lama tetap tersimpan
  sebagai pesan terpisah dengan id file yang sama dan nomor versi `v`; riwayat versi beserta
  tanggal dan ukurannya bisa diunduh dari detail file. Menghapus file permanen menghapus semua
  versinya.
- Status sampah/arsip disimpan di metadata terenkripsi tiap part (caption diedit), sehingga
  tetap konsisten di semua perangkat.

## Sesi & keamanan
- Setelah login, sesi aktif disimpan sementara di `sessionStorage` supaya **refresh halaman tidak
  perlu memasukkan kata sandi perangkat lagi** selama tab/browser masih terbuka.
- **Di aplikasi Android (APK)**, sesi login dan kunci drive juga disimpan di penyimpanan aman
  perangkat (`NeversavedNative.secureSet/secureGet/secureRemove` → SharedPreferences terenkripsi
  AES-256-GCM dengan kunci Android Keystore). Jadi membuka ulang APK langsung masuk ke drive tanpa
  diminta kata sandi perangkat maupun kata sandi enkripsi drive, sampai pengguna menekan
  **Kunci** / **Keluar akun**.
- Di browser web biasa, saat tab/browser ditutup sesi sementara hilang; membuka ulang aplikasi
  akan meminta kata sandi perangkat untuk membuka brankas terenkripsi.
- Menekan "Keluar akun" / "Keluar dan hapus data perangkat" menghapus sesi sementara, kunci drive
  yang di-cache (termasuk secure store Android), brankas terenkripsi di `localStorage`, dan cache
  thumbnail di memori. File di Telegram tidak terhapus.
- Lupa kata sandi enkripsi drive tidak menghilangkan data: buka kunci dengan kode pemulihan
  yang disimpan saat drive dibuat (atau kode pemulihan terbaru bila pernah dibuat ulang).
- Enkripsi dilakukan di browser sebelum data dikirim; Telegram hanya menyimpan manifest, caption,
  dan isi file dalam bentuk terenkripsi. Kata sandi enkripsi dan kode pemulihan tidak pernah
  dikirim ke Telegram.

## Aplikasi Android (APK)
Repo terpisah: <https://github.com/retflekboyz-ui27/neversaved-android>. APK **release bertanda tangan**
dibangun otomatis lewat GitHub Actions: web app ini diekspor statis (`npm run build:android`, output
`.next-export/`) lalu dibundel ke shell Capacitor Android, ditandatangani dengan keystore rilis dari
GitHub Secrets, dan `versionCode` naik tiap build sehingga update bisa dipasang tanpa uninstall.
Workflow di repo Android mengambil repo ini dari branch `main`, jadi setiap push ke `main` di repo
web bisa memicu build ulang (manual lewat Actions → Run workflow). Di aplikasi Android, `saveBlob()`
memakai bridge native `NeversavedNative` untuk menyimpan unduhan ke `Download/Neversaved/`, berbagi
file langsung ke menu share Android (`shareBegin/shareWrite/shareEnd` lewat FileProvider, tanpa
simpan ke Download), dan menyediakan secure store Android Keystore untuk sesi login + kunci drive
(tidak perlu sandi tiap membuka APK). APK memutar video/audio dengan pemutar native ExoPlayer
(Media3) yang streaming dari Telegram lewat jembatan JS (prefetch potongan, fallback ke
`<video>`/`<audio>` WebView + Service Worker bila pemutar native tidak tersedia), memakai
**MediaMetadataRetriever** native untuk thumbnail video, serta
meneruskan gesture Back Android ke riwayat navigasi tab/halaman (galeri, detail, dialog, subhalaman
Pengaturan) sebelum keluar aplikasi. Di **Pengaturan → Keamanan → Privasi**, APK menyediakan tiga
opsi native yang benar-benar aktif: **Kunci aplikasi** (verifikasi PIN/pola/sidik jari perangkat via
KeyguardManager saat membuka atau kembali dari latar belakang), **Blokir tangkapan layar**
(`FLAG_SECURE`), dan **Enkripsi thumbnail** (cache thumbnail permanen di penyimpanan internal
aplikasi, dienkripsi AES-256-GCM dengan kunci Android Keystore). Di browser web ketiga opsi itu
tetap nonaktif karena memang hanya tersedia di APK. Ikon launcher memakai gambar logo glass
Neversaved yang disertakan di repo Android. Catatan jujur: APK ini masih berupa shell Capacitor
(WebView) dengan modul native untuk pemutar media, thumbnail, privasi, unduhan, dan secure store —
belum merupakan aplikasi native penuh yang menulis ulang seluruh UI dan klien Telegram ke Java/Kotlin.

## Jalankan lokal
```
npm install
npm run dev
```
Buka http://localhost:3000

## Deploy ke Vercel
1. Push folder ini ke repo GitHub (root repo = folder ini).
2. vercel.com, Add New Project, pilih repo. Framework otomatis terdeteksi Next.js.
3. Tidak perlu environment variable. Deploy.

Catatan: `next.config.mjs` mematikan pemeriksaan TypeScript dan ESLint saat build karena kode
ini belum pernah dikompilasi penuh. Hidupkan lagi setelah build pertama bersih.

## Batas yang perlu diketahui
- Bot API dibatasi 50 MB, jadi proyek ini memakai akun pengguna (MTProto). Batas per file sekitar 2 GB (4 GB Premium).
- File besar diunggah per potongan (maks. 190 MB) supaya tidak melebihi memori browser saat unggah.
  Data dibaca dan dienkripsi per 512 KB sehingga unggahan tidak memuat satu part penuh ke RAM.
  Saat diunduh/dipratinjau, seluruh bagian tetap digabung ke memori browser, jadi ukuran sangat besar
  bergantung pada RAM perangkat.
- Enkripsi isi file memakai AES-256-CTR (tanpa tag autentikasi per part) untuk memungkinkan
  streaming/random access; integritas metadata dilindungi AES-GCM. Jangan mengandalkan aplikasi ini
  sebagai satu-satunya tempat menyimpan data yang tidak boleh hilang — simpan kode pemulihan dan
  cadangan penting.
- Jeda/lanjut transfer berlaku selama sesi browser masih terbuka (memuat ulang halaman menghentikan transfer).
- Streaming video/audio dan Web Share membutuhkan secure context (localhost atau HTTPS).
  Jika dibuka lewat HTTP biasa (mis. IP LAN), video/audio akan diunduh dulu lalu diputar, dan
  tombol Bagikan akan mengunduh file untuk dibagikan manual.
- Tidak ada salinan file yang disimpan permanen di perangkat. Thumbnail gambar/video di browser hanya
  disimpan di memori sesi dan bisa dihapus kapan saja lewat Pengaturan → Penyimpanan. Di APK, cache
  thumbnail baru ditulis permanen ke penyimpanan internal aplikasi bila opsi **Enkripsi thumbnail**
  diaktifkan (terenkripsi AES-256-GCM dengan kunci Android Keystore), dan dihapus saat opsi
  dimatikan, cache dibersihkan, atau "Keluar dan hapus data perangkat" ditekan.
- Manifest folder muat di satu pesan Telegram (sekitar 4000 karakter).
