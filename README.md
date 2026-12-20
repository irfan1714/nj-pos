# Noval POS

Aplikasi kasir desktop offline untuk toko retail + grosir.
Stack: **Tauri 2 + React 18 + TypeScript + Tailwind + SQLite**.

## Fitur saat ini (Sprint 0, Sprint 1, Sprint 2 & Sprint 3)

| Menu | Fitur |
|---|---|
| **Login & Role** | Login dengan username & kata sandi (`owner`, `kasir`, `gudang`), menu & aksi dibatasi per role (edit nota & ubah harga khusus/produk hanya `owner`), ganti sandi sendiri, nama kasir pada shift otomatis dari akun login |
| **Kasir** | Scan barcode / cari nama, katalog per kategori, pilih **pelanggan** (F3) → harga khusus pelanggan otomatis, **di toko / kirim** (F4), ubah harga manual (dicatat di audit log; simpan jadi harga khusus hanya `owner`), qty desimal (0,5 kg), satuan bisa diganti per baris, diskon nota, tahan & lanjutkan transaksi, bayar tunai/QRIS/transfer + **split payment**, **tempo / DP / hutang**, cetak struk, faktur, surat jalan |
| **Pelanggan** | Data toko langganan (alamat multi-baris), harga khusus per satuan jual, daftar nota belum lunas, terima pembayaran piutang (otomatis nota terlama dulu), batalkan pembayaran, cetak rekap tagihan & laporan piutang |
| **Pembelian** | Master supplier, purchase order (draft, dipesan, sebagian/diterima, batal), penerimaan barang + modal rata-rata, dan hutang supplier (jatuh tempo, pembayaran FIFO, void) |
| **Produk** | Banyak satuan jual per produk (100 g / kg / bal 5 kg, botol / dus isi 12) dengan konversi ke satuan dasar, barcode per satuan, harga umum, stok minimum, margin otomatis, stok per batch |
| **Stok** | Barang masuk (modal rata-rata dihitung ulang), **repack** (pecah karung jadi eceran), **batch & tanggal kedaluwarsa (FEFO)**, stok opname dengan selisih (tercatat di audit log), kartu stok per produk (termasuk repack & retur jual), daftar "perlu belanja", nilai stok |
| **Penjualan → Riwayat & Pesanan Kirim** | Satu tab dengan Kasir. Alur **pesanan grosir kirim** (`draft` → `konfirmasi` → `siap kirim` → `terkirim` → `lunas`), daftar transaksi & daftar **retur** per tanggal, cari no. nota / pelanggan / keterangan, filter belum lunas, detail + pratinjau struk / faktur / surat jalan, cetak ulang, batalkan transaksi di shift buka, **retur transaksi lama** (sebagian/penuh, stok & batch kembali, potong piutang / kembalikan uang), **edit nota yang sudah selesai** (khusus `owner`) |
| **Shift** | Buka shift (kasir otomatis dari akun login, modal awal), kas masuk/keluar, tutup shift dengan hitung uang laci (blind count), selisih, dan backup otomatis saat tutup shift |
| **Laporan** | Omzet (sudah dipotong retur), laba kotor, margin, grafik harian, produk terlaris, umum vs pelanggan, di toko vs kirim, uang masuk per metode (termasuk split payment), piutang per pelanggan, hutang supplier, rentang tanggal bebas, **cetak A4** |
| **Pengaturan** | 4 tab (khusus `owner`): **Toko & dokumen**, **Backup & pemulihan** (jadwal backup otomatis, retensi, unduh, pulihkan dari daftar / file `.db`, cek konsistensi stok & batch), **Pengguna & role**, dan **Audit log** |

Shortcut kasir: **F1** pilih satuan · **F2** cari/scan · **F3** pilih pelanggan · **F4** keterangan nota · **F7** diskon nota · **F8** bayar · **F9** tahan · **F10** lanjutkan ditahan · **F12** di toko / kirim · **Enter** qty → satuan → harga → barang baru · **panah** pindah sel · **Del** hapus barang.

## Menjalankan

Prasyarat (Windows): [Node.js 20+](https://nodejs.org), [Rust](https://rustup.rs), dan Microsoft C++ Build Tools (ikuti panduan prasyarat Tauri v2). WebView2 sudah ada di Windows 10/11.

```bash
npm install
npm run tauri dev      # jalankan aplikasi desktop (mode pengembangan)
npm run tauri build    # buat installer 1-klik (.exe NSIS Bahasa Indonesia) di src-tauri/target/release/bundle/nsis
```

Lihat [PANDUAN-INSTALL-NOVAL-JAYA.md](PANDUAN-INSTALL-NOVAL-JAYA.md) untuk panduan pemasangan 1-klik di PC kasir Toko Noval Jaya, aktivasi auto-updater, dan rilis otomatis lewat GitHub Actions.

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
  components/         modal, toast, input rupiah, template cetak (struk, faktur, surat jalan, laporan)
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
7. **Pembatalan dibatasi ke shift yang sedang buka**, karena uangnya masih di laci. Pengembalian barang dari hari lalu masuk fitur Retur di Sprint 3 (`PB-19`).

## Batasan yang sudah diketahui

- Akun awal desktop: username `owner`, sandi `1234` (segera ubah di Pengaturan → Pengguna). Mode demo browser menyediakan `owner`, `kasir`, dan `gudang` (sandi `1234`).
- Satu komputer. Untuk beberapa kasir sekaligus perlu satu PC jadi server atau pindah ke PostgreSQL; cukup ganti `driver.ts`.
- Cetak lewat dialog print OS: struk ke printer thermal 58/80 mm, faktur/surat jalan/laporan ke printer A4/A5. Cetak langsung ESC/POS tanpa dialog bisa ditambah lewat perintah Rust.
