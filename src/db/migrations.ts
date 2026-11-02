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
];

export const DEFAULT_SETTINGS: Record<string, string> = {
  store_name: "NOVAL JAYA",
  store_address: "",
  store_phone: "",
  receipt_footer: "Terima kasih atas kunjungan Anda",
  allow_negative_stock: "0",
  invoice_prefix: "NJ",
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
