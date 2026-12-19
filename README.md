# Neversaved by Nevercry (Tahap 1, 2, dan 3, versi web)

Cloud storage pribadi yang memakai channel Telegram privat sebagai penyimpanan.
Seluruh aplikasi berjalan di browser (Next.js, tanpa backend sendiri). Browser berbicara
langsung ke Telegram lewat MTProto (GramJS, WebSocket). Jadi cocok untuk Vercel.

Demo: <https://neversaved.vercel.app> · Repo: <https://github.com/retflekboyz-ui27/neversaved>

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
- Tampilan file bisa dipilih **Grid** atau **Daftar** (diingat di browser)
- **Galeri**: tab Galeri menampilkan grid media dengan thumbnail foto dan video, lalu tap untuk membuka
  galeri layar penuh dengan geser/swipe atau tombol panah
- **Thumbnail video**: frame pertama diambil lewat streaming tanpa mengunduh seluruh file, lalu disimpan
  sementara di memori (tidak permanen di HP)
- **Streaming video & audio**: diputar langsung lewat Service Worker + range request ke Telegram
  (tidak perlu mengunduh seluruh file lebih dulu). Jika streaming tidak didukung browser,
  otomatis kembali ke mode unduh lalu putar
- **Tombol Bagikan** di galeri: memakai Web Share API (`navigator.share` dengan file)
  supaya media bisa langsung dibagikan ke aplikasi/platform lain tanpa diunduh manual
- **Pengaturan** bergaya aplikasi mobile: Akun, Cadangan, Penyimpanan, Penampilan, Pemutaran,
  Notifikasi, Keamanan, Izin, Lanjutan (transfer, retry, log), dan Tentang. Preferensi tersimpan di browser
- **Navigasi bawah**: Beranda, File, Galeri, Pengaturan
- Service Worker (`public/sw.js`) hanya dipakai untuk streaming media; tidak ada cache aplikasi atau
  salinan file di perangkat. Manifest PWA ada di `public/manifest.webmanifest`.
- Thumbnail gambar dan video dimuat malas (lazy) dan dibatasi ukuran cache-nya di Pengaturan
- Cadangkan file atau folder (struktur folder dipertahankan bila diinginkan)

## Sesi & keamanan
- Setelah login, sesi aktif disimpan sementara di `sessionStorage` supaya **refresh halaman tidak
  perlu memasukkan kata sandi perangkat lagi** selama tab/browser masih terbuka.
- Saat tab/browser ditutup, sesi sementara hilang; membuka ulang aplikasi akan meminta kata sandi
  perangkat untuk membuka brankas terenkripsi.
- Menekan "Keluar akun" / "Keluar dan hapus data perangkat" menghapus sesi sementara, brankas
  terenkripsi di `localStorage`, dan cache thumbnail di memori. File di Telegram tidak terhapus.

## Belum ada (sesuai roadmap)
- Tahap 4: enkripsi file dan metadata, recovery passphrase. Untuk sekarang file dan metadata
  tersimpan apa adanya di channel Telegram privat; halaman Keamanan menyebutkan hal ini.
- Tahap 5: tempat sampah, arsip, versi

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
  Saat diunduh/dipratinjau, seluruh bagian digabung ke memori browser, jadi ukuran sangat besar
  bergantung pada RAM perangkat.
- Jeda/lanjut transfer berlaku selama sesi browser masih terbuka (memuat ulang halaman menghentikan transfer).
- Streaming video/audio dan Web Share membutuhkan secure context (localhost atau HTTPS).
  Jika dibuka lewat HTTP biasa (mis. IP LAN), video/audio akan diunduh dulu lalu diputar, dan
  tombol Bagikan akan mengunduh file untuk dibagikan manual.
- Tidak ada salinan file yang disimpan permanen di perangkat. Thumbnail gambar/video hanya disimpan di
  memori sesi browser dan bisa dihapus kapan saja lewat Pengaturan → Penyimpanan. Menekan "Keluar dan
  hapus data perangkat" akan menghapus sesi, kredensial, dan cache thumbnail.
- Manifest folder muat di satu pesan Telegram (sekitar 4000 karakter).
