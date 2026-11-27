# Noval POS

Aplikasi kasir desktop offline untuk **NOVAL JAYA**, toko bahan pangan mentah (makaroni, bumbu tabur, kerupuk, saus, selai, dll).
Toko menjual dalam 3 skema: **eceran di toko**, **grosir di toko**, dan **grosir kirim ke toko lain** (mobil box, gratis ongkir dalam kota).
Tujuan jangka panjang: sistem mirip ERP ringan untuk satu toko. Pemilik proyek: Irfan. Bahasa UI dan komentar: Indonesia informal.

## Stack & perintah

Tauri 2 + React 18 + TypeScript + Tailwind + SQLite.

```bash
npm install
npm run tauri dev      # aplikasi desktop
npm run dev            # browser saja (SQLite WASM + data contoh), http://localhost:1420
npm test               # vitest, harus selalu hijau
npx tsc -b             # type-check
```

## Aturan arsitektur (jangan dilanggar)

1. Semua logika bisnis ada di `src/services/`. Halaman di `src/pages/` hanya memanggil service.
2. Semua akses database lewat `src/db/driver.ts` (interface `Db`). Jangan import plugin SQL langsung di tempat lain.
3. Skema hanya berubah lewat **migrasi baru** di `src/db/migrations.ts` (tambah versi di akhir, jangan ubah yang lama).
4. Uang = integer rupiah. Tidak pernah float.
5. Stok disimpan di satuan dasar (gram / pcs). Satuan jual = kelipatan (`factor`).
6. `stock_movements` adalah ledger append-only. `products.stock_base` hanya cache, selalu diubah lewat `stockMoveStmts` dalam batch yang sama.
7. Harga dan HPP disalin ke item transaksi (snapshot). Transaksi tidak pernah dihapus, hanya di-void.
   Edit nota (`services/revisions.ts`) mengganti isi nota di tempat, tapi versi lamanya disalin utuh ke `sale_revisions` lebih dulu; stok dikoreksi lewat ledger, selisih uang lewat `sale_payments` / `sale_refunds`.
8. Operasi yang menyentuh banyak tabel wajib satu `db().batch([...])` (atomik).
9. Setiap fitur baru di `services/` harus punya test di `src/__tests__/`.

## Status

Mengacu pada board Scrum Notion (**NJ POS - Kelompok 10, Kelas A**):

- [x] **Sprint 0 — MVP** (`Done`, merge ke `main`): `PB-01`–`PB-05` — produk multi-satuan + barcode per satuan, stok (barang masuk dengan modal rata-rata, opname, kartu stok / ledger), shift + kas masuk/keluar + selisih laci, kasir dasar (satu metode bayar per nota), riwayat + void di shift yang buka, laporan dasar (omzet, laba kotor, grafik harian, produk terlaris), pengaturan toko, backup, mode browser (SQLite WASM + data demo).
- [x] **Sprint 1 — Grosir, piutang & kasir** (`Review` di Notion; branch lama `fase-2-grosir`, sudah merge ke `main`):
  - `PB-06` & `PB-07`: Master pelanggan + harga khusus per pelanggan per satuan (menggantikan harga grosir per minimal qty).
  - `PB-08` & `PB-09`: Penjualan di toko vs kirim, tempo / DP / hutang + jatuh tempo, piutang + pembayaran cicilan FIFO + void pembayaran.
  - `PB-16`: Cetak struk 58/80 mm (alamat multi-baris), faktur A4/A5 (ASLI + SALINAN, terbilang), surat jalan (driver + mobil).
  - `PB-17`: Laporan penjualan, laporan piutang, rekap tagihan, laporan keuangan sederhana.
  - `PB-20` & `PB-21`: Kasir model tabel (cari kata kunci, diskon % ⇄ Rp per satuan, navigasi panah, alur Enter, shortcut F1–F12, keterangan nota), tab Penjualan (Kasir + Riwayat) dengan kolom status, nota ditahan di database, edit / revisi nota selesai.
- [x] **Sprint 2 — Pembelian, stok lanjutan, pengiriman & split payment** (`Review` di Notion):
  - `PB-10`: Split payment (dua metode bayar atau lebih dalam satu nota, selisih jadi piutang, terpisah di laporan uang masuk & shift).
  - `PB-11` & `PB-12`: Supplier, purchase order (draft, dipesan, sebagian/diterima, batal), penerimaan barang + modal rata-rata, dan hutang supplier (jatuh tempo, pembayaran FIFO, void).
  - `PB-13` & `PB-14`: Batch + tanggal kedaluwarsa (FEFO, daftar akan expired, stok per batch di detail produk), repack (pecah karung jadi eceran atomik + mutasi kartu stok kedua produk).
  - `PB-15`: Alur pesanan grosir kirim berurutan (`draft` → `konfirmasi` → `siap_kirim` → `terkirim` → `lunas`) dengan tanggal tiap tahap, draft tidak memotong stok, terkirim jadi nota & piutang.
- [x] **Sprint 3 — Hardening** (`Review` di Notion):
  - `PB-18`: Login + role (`owner`, `kasir`, `gudang`) termasuk pembatasan menu & aksi (izin edit nota khusus `owner`, ubah harga khusus/produk khusus `owner`), nama kasir shift otomatis dari akun login, dan audit log aksi sensitif (`audit_logs`).
  - `PB-19`: Retur transaksi lama (`sale_returns` & `sale_return_items`, tambah stok kembali ke ledger dengan `type = 'return'` + batch, koreksi piutang / refund uang), backup otomatis terjadwal + saat tutup shift, daftar backup + pemulihan (restore) database.

## Batasan MVP yang sudah diketahui
- Harga "grosir" di kode/DB (`channel = 'grosir'`, `price_type = 'grosir'`) artinya pelanggan terdaftar / harga khusus pelanggan.
- Void hanya untuk transaksi di shift yang sedang buka; pengembalian barang dari transaksi lama menggunakan fitur Retur (`services/returns.ts`). Edit / revisi nota selesai khusus role `owner` selama `allow_sale_edit` aktif.
- Akun awal hasil migrasi adalah `owner` dengan kata sandi `1234` (di mode demo browser juga dibuatkan `kasir` dan `gudang` dengan sandi `1234`).
- Transaksi "tahan" disimpan di tabel `held_carts` (bukan transaksi: tidak memotong stok, boleh dihapus) dan tampil di Riwayat dengan status Ditahan.
- Satu komputer. Kalau perlu multi-kasir, ganti `driver.ts` ke server/PostgreSQL.

## Cara kerja per sprint

Satu sprint = satu branch (`sprint-N-nama`, mis. `sprint-2-pembelian`). Kerjakan bertahap sesuai item di board Notion, jalankan `npm test` dan `npx tsc -b` sebelum commit, merge ke `main` kalau sudah dipakai dan stabil.
