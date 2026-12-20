import type { Db } from "./driver";
import { nowLocal } from "../lib/time";

/**
 * Migrasi berversi. JANGAN ubah migrasi yang sudah pernah dirilis;
 * perubahan skema selalu ditambahkan sebagai versi baru di akhir array.
 *
 * Aturan desain:
 *  - Uang = INTEGER rupiah.
 *  - Stok disimpan dalam satuan dasar produk (gram / pcs / ml) sebagai INTEGER.
 *  - Satuan jual (kg, pack, bal, dus) = kelipatan satuan dasar (kolom `factor`).
 *  - `stock_movements` adalah buku besar stok: hanya ditambah, tidak pernah diedit.
 *    `products.stock_base` hanyalah cache yang selalu diperbarui di transaksi yang sama.
 *  - Harga & HPP disalin ke `sale_items`, jadi nota lama tidak berubah kalau harga master diubah.
 *  - Sisa piutang nota = total − (paid − change_amount) − Σ sale_payments yang tidak di-void + Σ sale_refunds − Σ sale_returns.
 */
export const MIGRATIONS: { version: number; name: string; sql: string[] }[] = [
  {
    version: 1,
    name: "skema awal MVP",
    sql: [
      `CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )`,
      `CREATE TABLE categories (
        id   INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE
      )`,
      `CREATE TABLE products (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        sku            TEXT UNIQUE,
        name           TEXT NOT NULL,
        category_id    INTEGER REFERENCES categories(id) ON DELETE SET NULL,
        base_unit      TEXT NOT NULL DEFAULT 'pcs',
        stock_base     INTEGER NOT NULL DEFAULT 0,
        min_stock_base INTEGER NOT NULL DEFAULT 0,
        avg_cost       REAL NOT NULL DEFAULT 0,
        track_stock    INTEGER NOT NULL DEFAULT 1,
        active         INTEGER NOT NULL DEFAULT 1,
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL
      )`,
      `CREATE INDEX idx_products_name ON products(name)`,
      `CREATE TABLE product_units (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        product_id        INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        name              TEXT NOT NULL,
        factor            INTEGER NOT NULL CHECK (factor > 0),
        barcode           TEXT,
        price_retail      INTEGER NOT NULL DEFAULT 0,
        price_wholesale   INTEGER NOT NULL DEFAULT 0,
        wholesale_min_qty REAL NOT NULL DEFAULT 0,
        is_default        INTEGER NOT NULL DEFAULT 0,
        sort              INTEGER NOT NULL DEFAULT 0,
        active            INTEGER NOT NULL DEFAULT 1
      )`,
      `CREATE UNIQUE INDEX idx_units_barcode ON product_units(barcode) WHERE barcode IS NOT NULL AND barcode <> ''`,
      `CREATE INDEX idx_units_product ON product_units(product_id)`,
      `CREATE TABLE cash_shifts (
        id            TEXT PRIMARY KEY,
        cashier       TEXT NOT NULL,
        status        TEXT NOT NULL CHECK (status IN ('open','closed')),
        opened_at     TEXT NOT NULL,
        opening_cash  INTEGER NOT NULL DEFAULT 0,
        closed_at     TEXT,
        expected_cash INTEGER,
        counted_cash  INTEGER,
        note          TEXT
      )`,
      `CREATE TABLE cash_movements (
        id         TEXT PRIMARY KEY,
        shift_id   TEXT NOT NULL REFERENCES cash_shifts(id),
        created_at TEXT NOT NULL,
        type       TEXT NOT NULL CHECK (type IN ('in','out')),
        amount     INTEGER NOT NULL CHECK (amount > 0),
        note       TEXT
      )`,
      `CREATE TABLE sales (
        id             TEXT PRIMARY KEY,
        invoice_no     TEXT NOT NULL UNIQUE,
        shift_id       TEXT REFERENCES cash_shifts(id),
        channel        TEXT NOT NULL CHECK (channel IN ('retail','grosir')),
        customer_name  TEXT,
        cashier        TEXT,
        created_at     TEXT NOT NULL,
        subtotal       INTEGER NOT NULL,
        discount       INTEGER NOT NULL DEFAULT 0,
        total          INTEGER NOT NULL,
        payment_method TEXT NOT NULL CHECK (payment_method IN ('tunai','qris','transfer')),
        paid           INTEGER NOT NULL,
        change_amount  INTEGER NOT NULL DEFAULT 0,
        cost_total     INTEGER NOT NULL DEFAULT 0,
        status         TEXT NOT NULL DEFAULT 'paid' CHECK (status IN ('paid','void')),
        void_reason    TEXT,
        voided_at      TEXT,
        note           TEXT
      )`,
      `CREATE INDEX idx_sales_created ON sales(created_at)`,
      `CREATE INDEX idx_sales_shift ON sales(shift_id)`,
      `CREATE TABLE sale_items (
        id           TEXT PRIMARY KEY,
        sale_id      TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
        product_id   INTEGER NOT NULL REFERENCES products(id),
        unit_id      INTEGER REFERENCES product_units(id),
        product_name TEXT NOT NULL,
        unit_name    TEXT NOT NULL,
        qty          REAL NOT NULL,
        factor       INTEGER NOT NULL,
        qty_base     INTEGER NOT NULL,
        price_type   TEXT NOT NULL CHECK (price_type IN ('retail','grosir','manual')),
        unit_price   INTEGER NOT NULL,
        line_total   INTEGER NOT NULL,
        cost_total   INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE INDEX idx_sale_items_sale ON sale_items(sale_id)`,
      `CREATE INDEX idx_sale_items_product ON sale_items(product_id)`,
      `CREATE TABLE stock_movements (
        id            TEXT PRIMARY KEY,
        product_id    INTEGER NOT NULL REFERENCES products(id),
        created_at    TEXT NOT NULL,
        type          TEXT NOT NULL CHECK (type IN ('initial','in','sale','void','adjust')),
        qty_base      INTEGER NOT NULL,
        unit_cost     REAL,
        balance_after INTEGER NOT NULL,
        ref_type      TEXT,
        ref_id        TEXT,
        note          TEXT
      )`,
      `CREATE INDEX idx_moves_product ON stock_movements(product_id, created_at)`,
    ],
  },
  {
    version: 2,
    name: "sprint 1: pelanggan, harga khusus, piutang, pengiriman",
    sql: [
      `CREATE TABLE customers (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        phone      TEXT,
        address    TEXT,
        note       TEXT,
        active     INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_customers_name ON customers(name)`,
      // Harga khusus per pelanggan per satuan jual. Tidak ada baris = pakai harga umum.
      `CREATE TABLE customer_prices (
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        unit_id     INTEGER NOT NULL REFERENCES product_units(id) ON DELETE CASCADE,
        price       INTEGER NOT NULL CHECK (price >= 0),
        updated_at  TEXT NOT NULL,
        PRIMARY KEY (customer_id, unit_id)
      )`,
      // Harga grosir per minimal qty diganti harga khusus pelanggan.
      `ALTER TABLE product_units DROP COLUMN price_wholesale`,
      `ALTER TABLE product_units DROP COLUMN wholesale_min_qty`,
      // sales.channel sekarang: 'retail' = pembeli umum, 'grosir' = pelanggan terdaftar.
      // sales.status 'paid' = transaksi selesai (belum tentu lunas, lihat sisa piutang).
      `ALTER TABLE sales ADD COLUMN customer_id INTEGER REFERENCES customers(id)`,
      `ALTER TABLE sales ADD COLUMN fulfillment TEXT NOT NULL DEFAULT 'toko' CHECK (fulfillment IN ('toko','kirim'))`,
      `ALTER TABLE sales ADD COLUMN ship_address TEXT`,
      `ALTER TABLE sales ADD COLUMN due_date TEXT`,
      `CREATE INDEX idx_sales_customer ON sales(customer_id)`,
      // Pembayaran piutang (cicilan / pelunasan) setelah nota dibuat. Append-only; salah input di-void.
      `CREATE TABLE sale_payments (
        id          TEXT PRIMARY KEY,
        sale_id     TEXT NOT NULL REFERENCES sales(id),
        customer_id INTEGER REFERENCES customers(id),
        shift_id    TEXT REFERENCES cash_shifts(id),
        created_at  TEXT NOT NULL,
        method      TEXT NOT NULL CHECK (method IN ('tunai','qris','transfer')),
        amount      INTEGER NOT NULL CHECK (amount > 0),
        cashier     TEXT,
        note        TEXT,
        status      TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','void')),
        void_reason TEXT,
        voided_at   TEXT
      )`,
      `CREATE INDEX idx_payments_sale ON sale_payments(sale_id)`,
      `CREATE INDEX idx_payments_shift ON sale_payments(shift_id)`,
    ],
  },
  {
    version: 3,
    name: "diskon per barang",
    sql: [
      // line_total sekarang = harga × qty − discount (discount = potongan per satuan × qty). Nota lama: 0.
      `ALTER TABLE sale_items ADD COLUMN discount INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE sale_items ADD COLUMN discount_pct REAL NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 4,
    name: "edit / revisi nota",
    sql: [
      // Nota bisa direvisi di tempat (nomor tetap). Isi sebelum revisi disimpan utuh di sale_revisions.
      `ALTER TABLE sales ADD COLUMN revision INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE sales ADD COLUMN revised_at TEXT`,
      `CREATE TABLE sale_revisions (
        id          TEXT PRIMARY KEY,
        sale_id     TEXT NOT NULL REFERENCES sales(id),
        revision    INTEGER NOT NULL,
        revised_at  TEXT NOT NULL,
        cashier     TEXT,
        reason      TEXT NOT NULL,
        before_json TEXT NOT NULL
      )`,
      `CREATE INDEX idx_revisions_sale ON sale_revisions(sale_id)`,
      // Uang dikembalikan ke pembeli (mis. revisi membuat total turun). Mengurangi uang masuk.
      `CREATE TABLE sale_refunds (
        id         TEXT PRIMARY KEY,
        sale_id    TEXT NOT NULL REFERENCES sales(id),
        shift_id   TEXT REFERENCES cash_shifts(id),
        created_at TEXT NOT NULL,
        method     TEXT NOT NULL CHECK (method IN ('tunai','qris','transfer')),
        amount     INTEGER NOT NULL CHECK (amount > 0),
        cashier    TEXT,
        note       TEXT
      )`,
      `CREATE INDEX idx_refunds_sale ON sale_refunds(sale_id)`,
      `CREATE INDEX idx_refunds_shift ON sale_refunds(shift_id)`,
    ],
  },
  {
    version: 5,
    name: "nota ditahan disimpan",
    sql: [
      // Keranjang yang ditahan (belum jadi transaksi): tidak memotong stok, tidak masuk laporan.
      // Boleh dihapus karena belum pernah jadi nota. Isi barang disimpan sebagai JSON referensi produk/satuan.
      `CREATE TABLE held_carts (
        id            TEXT PRIMARY KEY,
        created_at    TEXT NOT NULL,
        cashier       TEXT,
        customer_id   INTEGER REFERENCES customers(id),
        customer_name TEXT,
        fulfillment   TEXT NOT NULL DEFAULT 'toko',
        ship_address  TEXT,
        discount      INTEGER NOT NULL DEFAULT 0,
        note          TEXT,
        total         INTEGER NOT NULL DEFAULT 0,
        item_count    INTEGER NOT NULL DEFAULT 0,
        lines_json    TEXT NOT NULL
      )`,
      `CREATE INDEX idx_held_created ON held_carts(created_at)`,
    ],
  },
  {
    version: 6,
    name: "sprint 2: split payment, pembelian, hutang supplier, batch, repack, pesanan kirim",
    sql: [
      // PB-10: Split payment disimpan sebagai baris sale_payments dengan kind = 'checkout'.
      `ALTER TABLE sale_payments ADD COLUMN kind TEXT NOT NULL DEFAULT 'receivable'`,
      `ALTER TABLE sale_payments ADD COLUMN tendered INTEGER`,
      // PB-15 & PB-16: Info sopir & kendaraan pada nota / surat jalan.
      `ALTER TABLE sales ADD COLUMN driver_name TEXT`,
      `ALTER TABLE sales ADD COLUMN vehicle_no TEXT`,
      // PB-14: Tambah jenis 'repack' pada buku besar stok tanpa kehilangan data lama.
      `CREATE TABLE stock_movements_v6 (
        id            TEXT PRIMARY KEY,
        product_id    INTEGER NOT NULL REFERENCES products(id),
        created_at    TEXT NOT NULL,
        type          TEXT NOT NULL CHECK (type IN ('initial','in','sale','void','adjust','repack')),
        qty_base      INTEGER NOT NULL,
        unit_cost     REAL,
        balance_after INTEGER NOT NULL,
        ref_type      TEXT,
        ref_id        TEXT,
        note          TEXT
      )`,
      `INSERT INTO stock_movements_v6 SELECT * FROM stock_movements`,
      `DROP TABLE stock_movements`,
      `ALTER TABLE stock_movements_v6 RENAME TO stock_movements`,
      `CREATE INDEX idx_moves_product ON stock_movements(product_id, created_at)`,
      // PB-11: Supplier, purchase order, dan penerimaan barang.
      `CREATE TABLE suppliers (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        phone      TEXT,
        address    TEXT,
        note       TEXT,
        active     INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_suppliers_name ON suppliers(name)`,
      `CREATE TABLE purchase_orders (
        id          TEXT PRIMARY KEY,
        po_no       TEXT NOT NULL UNIQUE,
        supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
        status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','ordered','partial','received','cancelled')),
        created_at  TEXT NOT NULL,
        ordered_at  TEXT,
        received_at TEXT,
        due_date    TEXT,
        total       INTEGER NOT NULL DEFAULT 0,
        note        TEXT
      )`,
      `CREATE INDEX idx_po_supplier ON purchase_orders(supplier_id)`,
      `CREATE TABLE purchase_order_items (
        id           TEXT PRIMARY KEY,
        po_id        TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
        product_id   INTEGER NOT NULL REFERENCES products(id),
        unit_id      INTEGER REFERENCES product_units(id),
        product_name TEXT NOT NULL,
        unit_name    TEXT NOT NULL,
        factor       INTEGER NOT NULL CHECK (factor > 0),
        qty_ordered  REAL NOT NULL CHECK (qty_ordered > 0),
        qty_received REAL NOT NULL DEFAULT 0,
        unit_cost    INTEGER NOT NULL CHECK (unit_cost >= 0),
        line_total   INTEGER NOT NULL
      )`,
      `CREATE INDEX idx_po_items_po ON purchase_order_items(po_id)`,
      `CREATE TABLE goods_receipts (
        id           TEXT PRIMARY KEY,
        receipt_no   TEXT NOT NULL UNIQUE,
        po_id        TEXT REFERENCES purchase_orders(id),
        supplier_id  INTEGER NOT NULL REFERENCES suppliers(id),
        received_at  TEXT NOT NULL,
        total        INTEGER NOT NULL DEFAULT 0,
        paid_initial INTEGER NOT NULL DEFAULT 0,
        pay_method   TEXT CHECK (pay_method IN ('tunai','qris','transfer')),
        due_date     TEXT,
        note         TEXT
      )`,
      `CREATE INDEX idx_gr_po ON goods_receipts(po_id)`,
      `CREATE INDEX idx_gr_supplier ON goods_receipts(supplier_id)`,
      `CREATE TABLE goods_receipt_items (
        id           TEXT PRIMARY KEY,
        receipt_id   TEXT NOT NULL REFERENCES goods_receipts(id) ON DELETE CASCADE,
        po_item_id   TEXT REFERENCES purchase_order_items(id),
        product_id   INTEGER NOT NULL REFERENCES products(id),
        unit_id      INTEGER REFERENCES product_units(id),
        product_name TEXT NOT NULL,
        unit_name    TEXT NOT NULL,
        factor       INTEGER NOT NULL CHECK (factor > 0),
        qty          REAL NOT NULL CHECK (qty > 0),
        qty_base     INTEGER NOT NULL CHECK (qty_base > 0),
        unit_cost    INTEGER NOT NULL CHECK (unit_cost >= 0),
        line_total   INTEGER NOT NULL,
        batch_no     TEXT,
        expiry_date  TEXT
      )`,
      `CREATE INDEX idx_gr_items_receipt ON goods_receipt_items(receipt_id)`,
      // PB-12: Pembayaran hutang supplier (append-only, salah input di-void).
      `CREATE TABLE supplier_payments (
        id          TEXT PRIMARY KEY,
        receipt_id  TEXT NOT NULL REFERENCES goods_receipts(id),
        supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
        created_at  TEXT NOT NULL,
        method      TEXT NOT NULL CHECK (method IN ('tunai','qris','transfer')),
        amount      INTEGER NOT NULL CHECK (amount > 0),
        note        TEXT,
        status      TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','void')),
        void_reason TEXT,
        voided_at   TEXT
      )`,
      `CREATE INDEX idx_sup_pay_receipt ON supplier_payments(receipt_id)`,
      `CREATE INDEX idx_sup_pay_supplier ON supplier_payments(supplier_id)`,
      // PB-13: Batch & tanggal kedaluwarsa. Jumlah qty_base per produk selalu sama dengan products.stock_base.
      `CREATE TABLE product_batches (
        id          TEXT PRIMARY KEY,
        product_id  INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        batch_no    TEXT NOT NULL,
        expiry_date TEXT,
        qty_base    INTEGER NOT NULL DEFAULT 0,
        unit_cost   REAL NOT NULL DEFAULT 0,
        receipt_id  TEXT REFERENCES goods_receipts(id),
        created_at  TEXT NOT NULL
      )`,
      `CREATE INDEX idx_batches_product ON product_batches(product_id, expiry_date)`,
      `INSERT INTO product_batches(id, product_id, batch_no, expiry_date, qty_base, unit_cost, created_at)
       SELECT 'init-' || id, id, 'STOK-AWAL', NULL, stock_base, avg_cost, created_at
       FROM products WHERE track_stock = 1 AND stock_base <> 0`,
      // PB-14: Riwayat repack (pecah karung / bal menjadi produk eceran).
      `CREATE TABLE repacks (
        id                TEXT PRIMARY KEY,
        created_at        TEXT NOT NULL,
        source_product_id INTEGER NOT NULL REFERENCES products(id),
        source_qty_base   INTEGER NOT NULL CHECK (source_qty_base > 0),
        target_product_id INTEGER NOT NULL REFERENCES products(id),
        target_qty_base   INTEGER NOT NULL CHECK (target_qty_base > 0),
        source_cost_total INTEGER NOT NULL DEFAULT 0,
        note              TEXT
      )`,
      `CREATE INDEX idx_repacks_created ON repacks(created_at)`,
      // PB-15: Alur pesanan grosir kirim (draft -> konfirmasi -> siap_kirim -> terkirim -> lunas).
      `CREATE TABLE delivery_orders (
        id            TEXT PRIMARY KEY,
        order_no      TEXT NOT NULL UNIQUE,
        customer_id   INTEGER NOT NULL REFERENCES customers(id),
        customer_name TEXT NOT NULL,
        ship_address  TEXT,
        driver_name   TEXT,
        vehicle_no    TEXT,
        status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','konfirmasi','siap_kirim','terkirim','lunas')),
        created_at    TEXT NOT NULL,
        confirmed_at  TEXT,
        ready_at      TEXT,
        shipped_at    TEXT,
        paid_at       TEXT,
        due_date      TEXT,
        subtotal      INTEGER NOT NULL DEFAULT 0,
        discount      INTEGER NOT NULL DEFAULT 0,
        total         INTEGER NOT NULL DEFAULT 0,
        dp_amount     INTEGER NOT NULL DEFAULT 0,
        dp_method     TEXT CHECK (dp_method IN ('tunai','qris','transfer')),
        sale_id       TEXT REFERENCES sales(id),
        note          TEXT
      )`,
      `CREATE INDEX idx_do_status ON delivery_orders(status)`,
      `CREATE INDEX idx_do_customer ON delivery_orders(customer_id)`,
      `CREATE TABLE delivery_order_items (
        id           TEXT PRIMARY KEY,
        order_id     TEXT NOT NULL REFERENCES delivery_orders(id) ON DELETE CASCADE,
        product_id   INTEGER NOT NULL REFERENCES products(id),
        unit_id      INTEGER REFERENCES product_units(id),
        product_name TEXT NOT NULL,
        unit_name    TEXT NOT NULL,
        qty          REAL NOT NULL CHECK (qty > 0),
        factor       INTEGER NOT NULL CHECK (factor > 0),
        qty_base     INTEGER NOT NULL CHECK (qty_base > 0),
        price_type   TEXT NOT NULL CHECK (price_type IN ('retail','grosir','manual')),
        unit_price   INTEGER NOT NULL,
        discount     INTEGER NOT NULL DEFAULT 0,
        discount_pct REAL NOT NULL DEFAULT 0,
        line_total   INTEGER NOT NULL
      )`,
      `CREATE INDEX idx_do_items_order ON delivery_order_items(order_id)`,
    ],
  },
  {
    version: 7,
    name: "sprint 3: login, role, audit log, retur, backup otomatis",
    sql: [
      `CREATE TABLE users (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
        name          TEXT NOT NULL,
        role          TEXT NOT NULL CHECK (role IN ('owner','kasir','gudang')),
        password_hash TEXT NOT NULL,
        active        INTEGER NOT NULL DEFAULT 1,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      )`,
      `ALTER TABLE cash_shifts ADD COLUMN user_id INTEGER REFERENCES users(id)`,
      // Audit log append-only untuk aksi sensitif (void, ubah harga, opname, retur, revisi, pengguna, backup).
      `CREATE TABLE audit_logs (
        id          TEXT PRIMARY KEY,
        created_at  TEXT NOT NULL,
        user_id     INTEGER REFERENCES users(id),
        username    TEXT,
        user_name   TEXT,
        user_role   TEXT,
        action      TEXT NOT NULL,
        entity_type TEXT,
        entity_id   TEXT,
        summary     TEXT NOT NULL,
        detail_json TEXT
      )`,
      `CREATE INDEX idx_audit_created ON audit_logs(created_at)`,
      `CREATE INDEX idx_audit_action ON audit_logs(action)`,
      // Tambah jenis 'return' pada buku besar stok (mempertahankan 'repack' dari Sprint 2).
      `CREATE TABLE stock_movements_v7 (
        id            TEXT PRIMARY KEY,
        product_id    INTEGER NOT NULL REFERENCES products(id),
        created_at    TEXT NOT NULL,
        type          TEXT NOT NULL CHECK (type IN ('initial','in','sale','void','adjust','repack','return')),
        qty_base      INTEGER NOT NULL,
        unit_cost     REAL,
        balance_after INTEGER NOT NULL,
        ref_type      TEXT,
        ref_id        TEXT,
        note          TEXT
      )`,
      `INSERT INTO stock_movements_v7 SELECT * FROM stock_movements`,
      `DROP TABLE stock_movements`,
      `ALTER TABLE stock_movements_v7 RENAME TO stock_movements`,
      `CREATE INDEX idx_moves_product ON stock_movements(product_id, created_at)`,
      // Retur transaksi lama (bisa sebagian atau penuh, dari shift tutup sekalipun).
      `CREATE TABLE sale_returns (
        id             TEXT PRIMARY KEY,
        return_no      TEXT NOT NULL UNIQUE,
        sale_id        TEXT NOT NULL REFERENCES sales(id),
        customer_id    INTEGER REFERENCES customers(id),
        shift_id       TEXT REFERENCES cash_shifts(id),
        user_id        INTEGER REFERENCES users(id),
        cashier        TEXT,
        created_at     TEXT NOT NULL,
        reason         TEXT NOT NULL,
        total          INTEGER NOT NULL CHECK (total > 0),
        cost_total     INTEGER NOT NULL DEFAULT 0,
        credit_applied INTEGER NOT NULL DEFAULT 0,
        refund_amount  INTEGER NOT NULL DEFAULT 0,
        refund_method  TEXT CHECK (refund_method IS NULL OR refund_method IN ('tunai','qris','transfer')),
        note           TEXT
      )`,
      `CREATE INDEX idx_returns_sale ON sale_returns(sale_id)`,
      `CREATE INDEX idx_returns_created ON sale_returns(created_at)`,
      `CREATE TABLE sale_return_items (
        id           TEXT PRIMARY KEY,
        return_id    TEXT NOT NULL REFERENCES sale_returns(id) ON DELETE CASCADE,
        sale_item_id TEXT NOT NULL REFERENCES sale_items(id),
        product_id   INTEGER NOT NULL REFERENCES products(id),
        product_name TEXT NOT NULL,
        unit_name    TEXT NOT NULL,
        qty          REAL NOT NULL CHECK (qty > 0),
        factor       INTEGER NOT NULL,
        qty_base     INTEGER NOT NULL CHECK (qty_base > 0),
        unit_price   INTEGER NOT NULL,
        line_total   INTEGER NOT NULL,
        cost_total   INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE INDEX idx_return_items_return ON sale_return_items(return_id)`,
      `CREATE INDEX idx_return_items_sale_item ON sale_return_items(sale_item_id)`,
    ],
  },
];

export const DEFAULT_SETTINGS: Record<string, string> = {
  store_name: "NOVAL JAYA",
  /** Boleh banyak baris (Enter) supaya alamat panjang rapi di struk. */
  store_address: "",
  store_phone: "",
  receipt_footer: "Terima kasih atas kunjungan Anda",
  /** Lebar kertas struk: "58" atau "80" (mm). */
  receipt_width: "58",
  allow_negative_stock: "0",
  invoice_prefix: "NJ",
  /** Kertas faktur & surat jalan: "A4" atau "A5" (A5 landscape). */
  invoice_paper: "A4",
  /** Info rekening di faktur, boleh banyak baris. */
  invoice_bank: "",
  invoice_note: "Barang yang sudah dibeli tidak dapat dikembalikan kecuali ada perjanjian.",
  /** Boleh membuka & mengedit nota yang sudah selesai (khusus role owner). */
  allow_sale_edit: "1",
  /** Backup otomatis terjadwal: "1" = aktif, "0" = nonaktif. */
  auto_backup_enabled: "1",
  /** Interval backup otomatis dalam jam (6, 12, 24, 168). */
  auto_backup_interval_hours: "24",
  /** Buat backup otomatis setiap kali shift ditutup. */
  auto_backup_on_shift_close: "1",
  /** Jumlah maksimal backup otomatis yang disimpan. */
  auto_backup_keep: "10",
  /** Waktu terakhir backup otomatis berhasil (YYYY-MM-DD HH:MM:SS). */
  last_auto_backup_at: "",
  /** Penanda apakah wizard pengaturan awal desktop sudah selesai ("1" = sudah, "0" = belum). */
  setup_completed: "0",
};

export async function migrate(db: Db) {
  await db.execute(
    `CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT, applied_at TEXT NOT NULL)`,
  );
  const done = new Set(
    (await db.select<{ version: number }>("SELECT version FROM schema_migrations")).map((r) => r.version),
  );
  for (const m of MIGRATIONS) {
    if (done.has(m.version)) continue;
    await db.batch([
      ...m.sql.map((sql) => ({ sql })),
      {
        sql: "INSERT INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)",
        params: [m.version, m.name, nowLocal()],
      },
    ]);
  }
  await db.batch(
    Object.entries(DEFAULT_SETTINGS).map(([k, v]) => ({
      sql: "INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)",
      params: [k, v],
    })),
  );
}
