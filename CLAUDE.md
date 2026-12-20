# Noval POS — Panduan Pengembangan (AI & Developer)

Aplikasi kasir & operasional toko desktop offline untuk **NOVAL JAYA** (eceran di toko, grosir di toko, grosir kirim).
Pemilik proyek: Irfan. Bahasa UI, komentar, dan pesan error: **Indonesia informal**.

Untuk ringkasan lengkap fitur, pemetaan Sprint 0–3 (`PB-01`–`PB-21`), cakupan 64 test, dan panduan rilis, lihat [README.md](README.md) dan [PANDUAN-INSTALL-NOVAL-JAYA.md](PANDUAN-INSTALL-NOVAL-JAYA.md).

## Stack & Perintah

Tauri 2 (Rust) + React 18 + TypeScript + Tailwind CSS + SQLite.

```bash
npm install
npm run tauri dev      # aplikasi desktop (mode pengembangan)
npm run tauri build    # build installer 1-klik NSIS (.exe)
npm run dev            # browser saja (SQLite WASM + data demo), http://localhost:1420
npm test               # vitest (64 test di 8 file — harus selalu hijau)
npx tsc -b             # type-check (harus 0 error)
```

## Aturan Arsitektur (Jangan Dilanggar)

1. Semua logika bisnis ada di `src/services/`. Halaman di `src/pages/` hanya memanggil service.
2. Semua akses database lewat `src/db/driver.ts` (interface `Db`). Jangan import `@tauri-apps/plugin-sql` langsung di tempat lain.
3. Import plugin Tauri (`@tauri-apps/api/*`, `@tauri-apps/plugin-*`) di kode frontend wajib dinamis dan dijaga `isTauri()` agar mode browser/demo dan Vitest tetap berjalan.
4. Skema database hanya berubah lewat **migrasi baru** di `src/db/migrations.ts` (tambah versi di akhir array; jangan ubah migrasi lama `v1`–`v7`).
5. Uang = **integer rupiah** (tidak pernah float).
6. Stok disimpan di **satuan dasar** (`gram` / `pcs`). Satuan jual = kelipatan (`factor`).
7. `stock_movements` adalah ledger append-only. `products.stock_base` hanya cache dan selalu diubah lewat `stockMoveStmts` dalam batch yang sama.
8. Harga dan HPP disalin ke item transaksi (snapshot). Transaksi tidak pernah dihapus: batal = `void` (shift buka), pengembalian shift tutup = `sale_returns`, edit nota = `sale_revisions` (khusus `owner`).
9. Operasi yang menyentuh banyak tabel wajib satu `db().batch([...])` (atomik).
10. Setiap fitur baru di `src/services/` wajib punya test di `src/__tests__/`.

## Catatan Istilah & Rilis

- Harga "grosir" di kode/DB (`channel = 'grosir'`, `price_type = 'grosir'`) berarti pelanggan terdaftar / harga khusus pelanggan.
- Transaksi "tahan" disimpan di `held_carts` (belum memotong stok, tidak masuk laporan).
- Rilis Windows otomatis dipicu saat push tag `v*` lewat `.github/workflows/release.yml` ke repo `irfan1714/nj-pos`.
- Jalankan `npm test` dan `npx tsc -b` sebelum commit.
