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

- [x] **Fase 1 MVP**: kasir eceran/grosir, produk multi-satuan, stok (masuk, opname, kartu stok), shift, riwayat + void, laporan dasar, struk.
- [~] **Fase 2 Grosir & harga** (branch `fase-2-grosir`): sudah: master pelanggan, harga khusus per pelanggan per satuan (menggantikan harga grosir per minimal qty), toko vs kirim, tempo/DP/hutang, piutang + pembayaran cicilan (FIFO) + void pembayaran, struk 58/80 mm dengan alamat multi-baris, faktur A4/A5 (ASLI + SALINAN, terbilang), surat jalan, cetak laporan penjualan/piutang/rekap tagihan, kasir model tabel (diskon per barang, navigasi keyboard), tab Penjualan (Kasir + Riwayat), edit/revisi nota selesai. Belum: split payment (dua metode dalam satu nota).
- [ ] **Fase 3 Pembelian & stok**: supplier, purchase order, penerimaan barang, hutang supplier, batch + tanggal expired, repack (pecah karung jadi eceran).
- [ ] **Fase 4 Pengiriman**: sales order grosir kirim (draft, konfirmasi, siap kirim, terkirim, lunas), surat jalan, driver + mobil, invoice A4.
- [ ] **Fase 5 Laporan & keuangan**: biaya operasional, laba rugi sederhana, laporan piutang/hutang, slow-moving.
- [ ] **Fase 6 Hardening**: login + role (owner, kasir, gudang), audit log, backup otomatis, retur, pelatihan.

## Batasan MVP yang sudah diketahui

- Belum ada login/role (nama kasir diisi saat buka shift).
- Satu metode bayar per nota (pembayaran piutang berikutnya boleh metode lain).
- Pesanan kirim langsung jadi nota (belum ada status draft / siap kirim / terkirim, itu Fase 4).
- Harga "grosir" di kode/DB (`channel = 'grosir'`, `price_type = 'grosir'`) artinya pelanggan terdaftar / harga khusus pelanggan.
- Void hanya untuk transaksi di shift yang sedang buka (retur untuk transaksi lama ada di Fase 6). Nota lama bisa diedit (revisi) kalau `allow_sale_edit` aktif; nanti dibatasi role di Fase 6.
- Transaksi "tahan" disimpan di tabel `held_carts` (bukan transaksi: tidak memotong stok, boleh dihapus) dan tampil di Riwayat dengan status Ditahan.
- Satu komputer. Kalau perlu multi-kasir, ganti `driver.ts` ke server/PostgreSQL.

## Cara kerja per fase

Satu fase = satu branch (`fase-2-grosir`). Kerjakan bertahap, jalankan `npm test` dan `npx tsc -b` sebelum commit, merge ke `main` kalau sudah dipakai dan stabil.
