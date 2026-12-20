# Noval POS — Sistem Kasir & Stok Desktop (Toko Noval Jaya)

Aplikasi kasir dan operasional toko desktop **100% offline** untuk **NOVAL JAYA** (toko bahan pangan mentah: makaroni, bumbu tabur, kerupuk, saus, selai, dll.) yang melayani 3 skema penjualan: **eceran di toko**, **grosir di toko**, dan **grosir kirim ke toko lain**.

- **Stack:** Tauri 2 (Rust) · React 18 · TypeScript · Tailwind CSS · SQLite (embedded) · Vitest
- **Unduh Installer 1-Klik (Windows 10/11):** [GitHub Releases (`v0.1.0`)](https://github.com/irfan1714/nj-pos/releases/latest)
- **Panduan Pemasangan & Rilis:** [PANDUAN-INSTALL-NOVAL-JAYA.md](PANDUAN-INSTALL-NOVAL-JAYA.md)

---

## Ringkasan Pengembangan per Sprint

Mengacu pada board Scrum **NJ POS — Kelompok 10, Kelas A**:

| Tahap | Product Backlog | Cakupan Utama |
|---|---|---|
| **Sprint 0 — MVP** | `PB-01` – `PB-05` | Produk multi-satuan & barcode per satuan, stok berbasis buku besar (barang masuk + modal rata-rata, stok opname, kartu stok), buka/tutup shift & kas laci, kasir dasar, riwayat & batal nota di shift buka, laporan dasar, pengaturan toko, backup, mode demo browser (SQLite WASM) |
| **Sprint 1 — Grosir, Piutang & Kasir** | `PB-06` – `PB-09`, `PB-16`, `PB-17`, `PB-20`, `PB-21` | Master pelanggan & harga khusus per pelanggan per satuan, penjualan di toko vs kirim, tempo/DP/hutang & jatuh tempo, pembayaran piutang FIFO + void pembayaran, cetak struk 58/80 mm, faktur A4/A5 (ASLI + SALINAN, terbilang), surat jalan, laporan piutang & keuangan, kasir model tabel dengan shortcut F1–F12, nota ditahan (`held_carts`), edit/revisi nota selesai (`sale_revisions`) |
| **Sprint 2 — Pembelian, Stok Lanjutan & Split Payment** | `PB-10` – `PB-15` | Split payment (beberapa metode bayar dalam 1 nota), master supplier, purchase order (`draft` → `ordered` → `partial`/`received`/`cancelled`), penerimaan barang + modal rata-rata, hutang supplier FIFO, batch & tanggal kedaluwarsa (FEFO), repack (pecah karung jadi eceran secara atomik), alur pesanan grosir kirim (`draft` → `konfirmasi` → `siap_kirim` → `terkirim` → `lunas`) |
| **Sprint 3 — Hardening** | `PB-18`, `PB-19` | Login & RBAC (`owner`, `kasir`, `gudang`), pembatasan menu & aksi sensitif per role, nama kasir shift otomatis dari akun login, audit log append-only (`audit_logs`), retur transaksi lama (sebagian/penuh dari shift tutup, koreksi piutang/refund + stok & batch kembali), backup otomatis terjadwal & saat tutup shift dengan retensi, daftar backup & pemulihan (restore) database |
| **Deployment & Distribusi** | Rilis `v0.1.0` | Installer 1-klik NSIS Windows Bahasa Indonesia tanpa izin admin (`currentUser`), single-instance guard, wizard pengaturan awal khusus Toko Noval Jaya, auto-updater 1-klik di dalam aplikasi, dan CI/CD GitHub Actions (`.github/workflows/release.yml`) |

---

## Fitur per Menu

| Menu | Fitur |
|---|---|
| **Setup Awal & Login** | Wizard pengaturan awal sekali pakai khusus Toko Noval Jaya (profil toko, kertas struk/faktur, ganti sandi `owner`, opsional buat akun kasir). Login `owner` / `kasir` / `gudang`, batasan menu & aksi per role, ganti sandi sendiri |
| **Penjualan → Kasir** | Scan barcode / cari nama, katalog kategori, pilih **pelanggan** (F3) → harga khusus otomatis, **di toko / kirim** (F4), ubah harga manual (dicatat di audit log; simpan jadi harga khusus hanya `owner`), qty desimal (`0,5 kg`), ganti satuan per baris, diskon per item & nota, tahan & lanjutkan transaksi, tunai/QRIS/transfer + **split payment**, **tempo / DP / piutang**, cetak struk, faktur, surat jalan |
| **Penjualan → Riwayat & Pesanan Kirim** | Alur **pesanan grosir kirim** bertahap, daftar transaksi & **retur** per tanggal, cari no. nota / pelanggan / keterangan, filter belum lunas, pratinjau & cetak ulang dokumen, void transaksi di shift buka, **retur transaksi lama**, dan **edit/revisi nota selesai** (khusus `owner`) |
| **Pelanggan** | Data toko langganan (alamat multi-baris), harga khusus per satuan jual, daftar nota belum lunas, terima pembayaran piutang FIFO, void pembayaran, cetak rekap tagihan & laporan piutang |
| **Pembelian** | Master supplier, purchase order, penerimaan barang + hitung ulang modal rata-rata, dan pelunasan hutang supplier FIFO + void |
| **Produk** | Multi-satuan jual per produk (`100 g` / `kg` / `bal 5 kg`, `botol` / `dus isi 12`) dengan konversi ke satuan dasar, barcode per satuan, harga umum, stok minimum, margin otomatis, dan rincian stok per batch |
| **Stok** | Barang masuk, **repack** (pecah karung jadi eceran), **batch & kedaluwarsa (FEFO)**, stok opname dengan selisih (tercatat di audit log), kartu stok per produk, daftar "perlu belanja", nilai stok |
| **Shift** | Buka shift (kasir otomatis dari akun login, modal awal), kas masuk/keluar, tutup shift dengan hitung uang laci (*blind count*), selisih, dan backup otomatis saat tutup shift |
| **Laporan** | Omzet bersih (sudah dipotong retur), laba kotor, margin, grafik harian, produk terlaris, umum vs pelanggan, di toko vs kirim, uang masuk per metode (termasuk split payment), piutang per pelanggan, hutang supplier, rentang tanggal bebas, dan **cetak A4** |
| **Pengaturan** | 4 tab (khusus `owner`): **Toko & dokumen** (termasuk cek & pasang **pembaruan aplikasi 1-klik**), **Backup & pemulihan** (jadwal backup otomatis, retensi, unduh, pulihkan dari daftar / file `.db`, cek konsistensi stok & batch), **Pengguna & role**, dan **Audit log** |

**Shortcut kasir:** `F1` pilih satuan · `F2` cari/scan · `F3` pilih pelanggan · `F4` keterangan nota · `F7` diskon nota · `F8` bayar · `F9` tahan · `F10` lanjutkan ditahan · `F12` di toko / kirim · `Enter` qty → satuan → harga → barang baru · `Panah` pindah sel · `Del` hapus barang.

---

## Instalasi 1-Klik (Untuk Toko Noval Jaya)

1. Unduh **`Noval.POS_0.1.0_x64-setup.exe`** dari [GitHub Releases](https://github.com/irfan1714/nj-pos/releases/latest).
2. Klik 2x file tersebut lalu ikuti wizard Bahasa Indonesia (tidak butuh izin Administrator, tidak butuh Node.js/database tambahan).
3. Lengkapi layar **Selamat Datang di Noval POS** saat pertama kali dibuka.

Detail lengkap (termasuk cara melewati Windows SmartScreen dan aktivasi kunci signing auto-updater) ada di [PANDUAN-INSTALL-NOVAL-JAYA.md](PANDUAN-INSTALL-NOVAL-JAYA.md).

---

## Menjalankan di Lingkungan Pengembangan

Prasyarat Windows untuk build desktop: [Node.js 20+](https://nodejs.org), [Rust](https://rustup.rs), dan Microsoft C++ Build Tools (WebView2 sudah tersedia di Windows 10/11).

```bash
npm install
npm run tauri dev      # jalankan aplikasi desktop (mode pengembangan)
npm run tauri build    # build installer 1-klik (.exe NSIS) di src-tauri/target/release/bundle/nsis
```

Tanpa Rust pun aplikasi dapat dijalankan dan diuji lewat browser / Node:

```bash
npm run dev                     # http://localhost:1420 — SQLite WASM + data contoh otomatis
npm test                        # jalankan 64 unit test (8 file) via Vitest
npx tsc -b                      # type-check TypeScript
npm run build -- --mode demo    # satu file HTML demo mandiri di dist-demo/
```

File database desktop tersimpan di `%APPDATA%\id.novaljaya.pos\noval-pos.db` beserta folder `backups/` di direktori yang sama, terpisah dari folder instalasi sehingga aman saat aplikasi diperbarui.

---

## Struktur Proyek & Database

```text
.github/workflows/
  release.yml             CI/CD otomatis: test, type-check, build .exe NSIS, publikasi GitHub Release
src/
  db/driver.ts            satu interface Db: Tauri SQL (desktop) atau sql.js WASM (browser/test)
  db/migrations.ts        7 versi migrasi berversi (v1–v7), 29 tabel operasional + schema_migrations
  db/seed.ts              data contoh (mode demo / tombol "Isi data contoh")
  services/               seluruh logika bisnis (auth, onboarding, updater, sales, pricing, stock,
                          batches, repack, purchasing, deliveries, returns, revisions, shifts,
                          receivables, held, reports, backup, audit, settings, session)
  pages/                  layar UI React (SetupAwal, Login, Penjualan, Kasir, Riwayat, PesananKirim,
                          Pelanggan, Pembelian, Produk, Stok, Shift, Laporan, Pengaturan)
  components/             state global, modal, toast, input rupiah, template cetak struk/faktur/laporan
  __tests__/              8 suite pengujian Vitest (64 skenario test SQLite in-memory)
src-tauri/                shell desktop Rust (plugin SQLite, single-instance, updater, process,
                          dan perintah backup/restore file database lokal)
```

### Cakupan Pengujian Otomatis (`npm test` — 64/64 Lulus)

| File Test | Jumlah | Cakupan |
|---|---:|---|
| `core.test.ts` | 17 | Driver SQL, kalkulasi harga & qty desimal, diskon, checkout, stok ledger, shift, laporan dasar |
| `sprint1.test.ts` | 17 | Migrasi v2, master pelanggan, harga khusus, tempo & piutang FIFO, void pembayaran, pengiriman |
| `sprint2.test.ts` | 8 | Migrasi v6, split payment, pembelian/PO/penerimaan/hutang supplier, batch FEFO, repack, pesanan kirim |
| `revisi.test.ts` | 7 | Edit/revisi nota selesai, koreksi stok ledger, refund, dan perubahan piutang |
| `sprint3.test.ts` | 6 | Login & RBAC (`owner`/`kasir`/`gudang`), audit log, retur transaksi lama, backup otomatis & restore |
| `onboarding.test.ts` | 4 | Wizard pengaturan awal Toko Noval Jaya, deteksi DB upgrade, validasi & skip setup |
| `ditahan.test.ts` | 3 | Simpan, lanjutkan, dan hapus nota ditahan (`held_carts`) |
| `updater.test.ts` | 2 | Layanan auto-updater dan klasifikasi pesan error (offline, pubkey, 404) |

---

## Keputusan Desain & Arsitektur

1. **Uang = integer rupiah**, tidak pernah float.
2. **Stok dalam satuan dasar** (`gram` / `pcs`). Satuan jual adalah kelipatan (`factor`), sehingga penjualan per 100 g dan per kg memotong stok yang sama tanpa selisih pembulatan.
3. **Stok berbasis ledger append-only:** `stock_movements` hanya ditambah dan menyimpan saldo per baris; `products.stock_base` hanya cache yang diperbarui di transaksi yang sama (bisa diverifikasi lewat *Cek konsistensi stok*).
4. **Snapshot harga & HPP:** disalin ke `sale_items` sehingga perubahan harga master tidak mengubah nota lama.
5. **Transaksi atomik:** operasi lintas tabel dijalankan sebagai satu skrip `BEGIN … COMMIT` lewat `db().batch([...])`.
6. **Tidak ada hapus data transaksi:** batal = status `void` + mutasi stok balik; revisi menyimpan snapshot ke `sale_revisions`; pengembalian dari shift tutup dicatat di `sale_returns`.

## Batasan yang Diketahui

- **Satu komputer (offline-first):** untuk penggunaan multi-kasir secara bersamaan, arsitektur cukup mengganti implementasi `src/db/driver.ts` ke backend server / PostgreSQL tanpa mengubah logika di `src/services/`.
- **Cetak lewat dialog OS:** struk thermal 58/80 mm dan faktur/surat jalan/laporan A4/A5 dicetak lewat print dialog Windows. Cetak langsung ESC/POS tanpa dialog dapat ditambahkan melalui command Rust.
- **Akun awal desktop:** bila wizard pengaturan awal dilewati, akun bawaan adalah `owner` dengan kata sandi `1234` (segera ubah di Pengaturan → Pengguna). Mode demo browser menyediakan `owner`, `kasir`, dan `gudang` (sandi `1234`).
