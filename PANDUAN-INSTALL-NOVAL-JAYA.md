# Panduan Instalasi & Pembaruan — Noval POS (Toko Noval Jaya)

Panduan ringkas untuk memasang **Noval POS** di komputer kasir Toko Noval Jaya dengan sekali klik, serta cara merilis pembaruan otomatis ke depannya.

---

## Bagian 1 — Pemasangan di PC Kasir (Sekali Klik)

### Syarat PC Kasir
- Windows 10 atau Windows 11 (64-bit).
- **Tidak perlu** install Node.js, XAMPP, database, atau aplikasi tambahan apa pun.
- Bekerja **100% offline** (internet hanya dibutuhkan jika ingin mengecek pembaruan versi baru).

### Langkah Install
1. Unduh file installer **`Noval POS_x.y.z_x64-setup.exe`** dari halaman rilis GitHub (`https://github.com/irfan1714/noval-pos/releases/latest`) atau salin lewat flashdisk.
2. **Klik 2x** file `.exe` tersebut.
   - Jika Windows menampilkan layar biru **"Windows protected your PC"**:
     1. Klik **More info** (*Info selengkapnya*).
     2. Klik tombol **Run anyway** (*Tetap jalankan*).
     *(Peringatan ini normal untuk aplikasi internal yang belum memakai sertifikat Code Signing berbayar.)*
3. Installer tampil dalam **Bahasa Indonesia** dan **tidak memerlukan izin Administrator**. Ikuti tombol **Lanjut → Pasang → Selesai**.
4. Shortcut **Noval POS** otomatis muncul di Desktop dan Start Menu, lalu aplikasi langsung terbuka.

### Pengaturan Awal (Hanya Muncul Pertama Kali)
Saat pertama kali dibuka di PC baru, layar **Selamat Datang di Noval POS** akan muncul:
1. Lengkapi **Alamat**, **No. Telepon / WA**, **Rekening Transfer** (opsional), serta pilih lebar kertas struk (`58 mm` / `80 mm`) dan kertas faktur (`A4` / `A5`). Nama toko sudah terisi otomatis **NOVAL JAYA**.
2. Buat **Kata Sandi / PIN baru** untuk akun pemilik (`owner`).
3. *(Opsional)* Centang **Buat akun Kasir pertama** jika ingin langsung membuat akun untuk karyawan kasir.
4. Klik **Simpan & Mulai Pakai** — aplikasi langsung masuk sebagai pemilik dan siap digunakan.

> Jika Anda klik **Lewati dulu, atur nanti**, akun bawaan tetap `owner` dengan kata sandi `1234` (segera ubah di menu **Atur → Pengguna & role**).

### Cara Pembaruan Aplikasi (Auto-Update)
- Setiap kali akun **Pemilik (`owner`)** masuk dan PC terhubung internet, Noval POS otomatis mengecek apakah ada versi baru.
- Jika tersedia versi baru, akan muncul bar hijau di bagian atas layar (atau buka **Atur → Toko & dokumen → Cek pembaruan**).
- Klik **Perbarui & mulai ulang** — aplikasi akan mengunduh, memasang, dan membuka ulang secara otomatis.
- **Database aman:** semua data produk, stok, pelanggan, dan transaksi disimpan terpisah di `%APPDATA%\id.novaljaya.pos\noval-pos.db`, tidak akan terhapus saat update atau install ulang.

### Printer & Barcode Scanner
- **Barcode scanner USB:** langsung colok dan pakai (plug-and-play mode keyboard).
- **Printer thermal (58/80 mm) & printer A4/A5:** cukup pastikan driver printer sudah terpasang di Windows, lalu pilih printer yang sesuai saat dialog cetak muncul.

---

## Bagian 2 — Untuk Pengelola / Developer (Build & Rilis Otomatis)

### A. Build Installer `.exe` Secara Lokal
Pastikan Node.js 20+, Rust, dan Microsoft C++ Build Tools sudah terpasang, lalu jalankan:

```bash
npm install
npm run tauri build
```

File installer 1-klik jadi di:
```text
src-tauri/target/release/bundle/nsis/Noval POS_<versi>_x64-setup.exe
```

### B. Aktifkan Auto-Updater (Cukup Dilakukan Sekali)
Agar fitur **Perbarui & mulai ulang** di aplikasi bisa memverifikasi pembaruan dari GitHub Releases dengan aman:

1. Buat pasangan kunci signing (simpan file private key di tempat aman, **jangan pernah di-commit ke Git**):
   ```bash
   npx tauri signer generate -w "$HOME/.tauri/noval-pos.key"
   ```
2. Buka file public key (`$HOME/.tauri/noval-pos.key.pub`), salin isinya, lalu tempel ke `plugins.updater.pubkey` di `src-tauri/tauri.conf.json`.
3. Buka GitHub repo **Settings → Secrets and variables → Actions → New repository secret**, lalu tambahkan:
   - `TAURI_SIGNING_PRIVATE_KEY`: isi lengkap file `$HOME/.tauri/noval-pos.key`
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: kata sandi kunci (jika saat generate Anda mengisi password; jika kosong, boleh diisi kosong atau dilewati)

### C. Merilis Versi Baru ke Toko Noval Jaya
1. Naikkan nomor versi di 3 file berikut (harus sama, mis. `0.2.0`):
   - `package.json` (`"version"`)
   - `src-tauri/tauri.conf.json` (`"version"`)
   - `src-tauri/Cargo.toml` (`version`)
   - *(Opsional)* `FALLBACK_APP_VERSION` di `src/services/updater.ts`
2. Commit perubahan lalu push tag versi:
   ```bash
   git add .
   git commit -m "Rilis v0.2.0"
   git tag v0.2.0
   git push origin main --tags
   ```
3. GitHub Actions (`.github/workflows/release.yml`) otomatis menjalankan test, membangun installer `.exe`, menandatangani pembaruan (`latest.json`), dan memublikasikannya ke **GitHub Releases**.
4. Di PC kasir Toko Noval Jaya, pemilik cukup klik **Perbarui & mulai ulang** — selesai!
