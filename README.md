# Noval POS — MVP (Fase 1)

Aplikasi kasir desktop offline untuk toko retail + grosir.
Stack: **Tauri 2 + React 18 + TypeScript + Tailwind + SQLite**.

## Isi MVP

| Menu | Fitur |
|---|---|
| **Kasir** | Scan barcode / cari nama, katalog per kategori, mode **harga eceran / grosir** (F4), harga grosir otomatis kalau qty ≥ minimal grosir, ubah harga manual, qty desimal (0,5 kg), satuan bisa diganti per baris, diskon nota, tahan & lanjutkan transaksi, bayar tunai/QRIS/transfer, kembalian, cetak struk 58 mm |
| **Produk** | Banyak satuan jual per produk (100 g / kg / bal 5 kg, botol / dus isi 12) dengan konversi ke satuan dasar, barcode per satuan, harga eceran + grosir + minimal grosir, stok minimum, margin otomatis |
| **Stok** | Barang masuk (modal rata-rata dihitung ulang), stok opname dengan selisih, kartu stok per produk, daftar "perlu belanja", nilai stok |
| **Riwayat** | Daftar transaksi per tanggal, detail + pratinjau struk, cetak ulang, batalkan transaksi (stok kembali otomatis) |
| **Shift** | Buka shift (modal awal), kas masuk/keluar, tutup shift dengan hitung uang laci (blind count) dan selisih |
| **Laporan** | Omzet, laba kotor, margin, grafik harian, produk terlaris, eceran vs grosir, metode bayar |
| **Pengaturan** | Profil toko & struk, awalan nomor nota, izinkan stok minus, backup database, cek konsistensi stok |

Shortcut kasir: **F2** cari/scan · **F4** ganti eceran/grosir · **F12** bayar · **Enter** di kolom uang = selesaikan.

## Menjalankan

Prasyarat (Windows): [Node.js 20+](https://nodejs.org), [Rust](https://rustup.rs), dan Microsoft C++ Build Tools (ikuti panduan prasyarat Tauri v2). WebView2 sudah ada di Windows 10/11.

```bash
npm install
npm run tauri dev      # jalankan aplikasi desktop (mode pengembangan)
npm run tauri build    # buat installer .exe / .msi di src-tauri/target/release/bundle
```

Tanpa Rust pun bisa coba di browser:

```bash
npm run dev            # buka http://localhost:1420 — pakai SQLite WASM + data contoh
npm test               # 17 test logika harga, stok, shift, laporan
npm run build -- --mode demo   # satu file HTML demo di dist-demo/
```

Versi desktop mulai **kosong**. Untuk mencoba, buka Pengaturan → *Isi data contoh*.
File database ada di folder config aplikasi (`%APPDATA%\id.novaljaya.pos\noval-pos.db` di Windows); backup tersimpan di folder yang sama.

## Struktur

```
src/
  db/driver.ts        satu interface Db: Tauri SQL (desktop) atau sql.js (browser/test)
  db/migrations.ts    skema berversi — tambah versi baru, jangan ubah yang lama
  db/seed.ts          data contoh
  services/           SEMUA logika bisnis (harga, checkout, stok, shift, laporan)
  pages/              layar UI, hanya memanggil services
  components/         modal, toast, input rupiah, struk
  __tests__/          test services pakai SQLite in-memory
src-tauri/            shell desktop (Rust), cukup memasang plugin SQL
```

## Keputusan desain

1. **Uang = integer rupiah**, tidak pernah float.
2. **Stok dalam satuan dasar** (gram / pcs). Satuan jual hanya kelipatan (`factor`), jadi jual per 100 g dan per kg memotong stok yang sama tanpa selisih pembulatan.
3. **Stok berbasis ledger**: `stock_movements` hanya ditambah, punya saldo per baris. `products.stock_base` cuma cache yang diupdate di transaksi yang sama. Menu Pengaturan → *Cek konsistensi stok* membuktikan keduanya cocok.
4. **Harga & HPP disalin ke item nota**, jadi ubah harga hari ini tidak mengubah nota kemarin.
5. **Checkout atomik**: header nota, item, dan potong stok dikirim sebagai satu transaksi SQL. Karena plugin SQL Tauri memakai connection pool, semua statement digabung jadi satu skrip `BEGIN … COMMIT` dalam satu panggilan (lihat `driver.ts`).
6. **Tidak ada hapus data transaksi**: batal = status `void` + baris stok balik. Satuan yang dihapus dari produk hanya dinonaktifkan.
7. **Pembatalan dibatasi ke shift yang sedang buka**, karena uangnya masih di laci. Pengembalian barang dari hari lalu masuk fitur Retur di fase berikutnya.

## Batasan MVP (sengaja, untuk fase berikutnya)

- Belum ada login/role; nama kasir diisi saat buka shift.
- Satu metode bayar per nota (belum split / DP / tempo).
- Belum ada master pelanggan, piutang, PO & hutang supplier, retur, pengiriman/surat jalan.
- Transaksi yang ditahan tersimpan di memori (hilang kalau aplikasi ditutup).
- Satu komputer. Untuk beberapa kasir sekaligus perlu satu PC jadi server atau pindah ke PostgreSQL; cukup ganti `driver.ts`.
- Cetak struk lewat dialog print OS (pilih printer thermal 58 mm). Cetak langsung ESC/POS tanpa dialog bisa ditambah lewat perintah Rust.
