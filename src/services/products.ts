import { db, type Stmt } from "../db/driver";
import { newId } from "../lib/id";
import { nowLocal } from "../lib/time";
import { auditLogStmt } from "./audit";
import { assertPermission } from "./session";
import type { Category, Product, ProductUnit, ProductWithUnits } from "./types";

export async function listCategories() {
  return db().select<Category>("SELECT id, name FROM categories ORDER BY name");
}

export async function ensureCategory(name: string): Promise<number | null> {
  const n = name.trim();
  if (!n) return null;
  await db().execute("INSERT OR IGNORE INTO categories(name) VALUES (?)", [n]);
  const [row] = await db().select<{ id: number }>("SELECT id FROM categories WHERE name = ?", [n]);
  return row?.id ?? null;
}

async function attachUnits(products: Product[]): Promise<ProductWithUnits[]> {
  if (products.length === 0) return [];
  const ids = products.map((p) => p.id);
  const units = await db().select<ProductUnit>(
    `SELECT * FROM product_units WHERE active = 1 AND product_id IN (${ids.map(() => "?").join(",")})
     ORDER BY is_default DESC, sort, factor`,
    ids,
  );
  const byProduct = new Map<number, ProductUnit[]>();
  for (const u of units) {
    const arr = byProduct.get(u.product_id) ?? [];
    arr.push(u);
    byProduct.set(u.product_id, arr);
  }
  return products.map((p) => ({ ...p, units: byProduct.get(p.id) ?? [] }));
}

export async function listProducts(opts: { search?: string; includeInactive?: boolean; categoryId?: number | null } = {}) {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (!opts.includeInactive) where.push("p.active = 1");
  if (opts.categoryId) {
    where.push("p.category_id = ?");
    params.push(opts.categoryId);
  }
  if (opts.search?.trim()) {
    const q = `%${opts.search.trim()}%`;
    where.push(
      "(p.name LIKE ? OR p.sku LIKE ? OR EXISTS (SELECT 1 FROM product_units u WHERE u.product_id = p.id AND u.barcode LIKE ?))",
    );
    params.push(q, q, q);
  }
  const rows = await db().select<Product>(
    `SELECT p.*, c.name AS category_name FROM products p
     LEFT JOIN categories c ON c.id = p.category_id
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY p.name`,
    params,
  );
  return attachUnits(rows);
}

export async function getProduct(id: number) {
  const rows = await db().select<Product>(
    `SELECT p.*, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ?`,
    [id],
  );
  return (await attachUnits(rows))[0];
}

/** Cari satuan berdasarkan barcode persis (untuk scanner). */
export async function findByBarcode(code: string) {
  const c = code.trim();
  if (!c) return undefined;
  const [hit] = await db().select<{ product_id: number; unit_id: number }>(
    `SELECT u.product_id, u.id AS unit_id FROM product_units u JOIN products p ON p.id = u.product_id
     WHERE u.active = 1 AND p.active = 1 AND u.barcode = ? LIMIT 1`,
    [c],
  );
  if (hit) {
    const product = await getProduct(hit.product_id);
    const unit = product?.units.find((u) => u.id === hit.unit_id);
    if (product && unit) return { product, unit };
  }
  const [bySku] = await db().select<{ id: number }>(
    "SELECT id FROM products WHERE active = 1 AND sku = ? COLLATE NOCASE LIMIT 1",
    [c],
  );
  if (bySku) {
    const product = await getProduct(bySku.id);
    if (product?.units.length) return { product, unit: product.units[0] };
  }
  return undefined;
}

export interface UnitInput {
  id?: number;
  name: string;
  factor: number;
  barcode: string;
  price_retail: number;
  is_default: boolean;
}

export interface ProductInput {
  id?: number;
  sku: string;
  name: string;
  categoryName: string;
  base_unit: string;
  min_stock_base: number;
  track_stock: boolean;
  active: boolean;
  units: UnitInput[];
  /** Hanya untuk produk baru: stok awal (satuan dasar) & modal per satuan dasar. */
  initial_stock_base?: number;
  initial_cost_per_base?: number;
}

export function validateProduct(p: ProductInput): string | null {
  if (!p.name.trim()) return "Nama produk wajib diisi";
  if (!p.base_unit.trim()) return "Satuan dasar wajib diisi";
  if (p.units.length === 0) return "Minimal satu satuan jual";
  const names = new Set<string>();
  const codes = new Set<string>();
  for (const u of p.units) {
    if (!u.name.trim()) return "Nama satuan jual wajib diisi";
    if (names.has(u.name.trim().toLowerCase())) return `Satuan "${u.name}" dobel`;
    names.add(u.name.trim().toLowerCase());
    const code = u.barcode.trim();
    if (code && codes.has(code)) return `Barcode ${code} dipakai dua kali`;
    if (code) codes.add(code);
    if (!Number.isInteger(u.factor) || u.factor <= 0) return `Isi satuan "${u.name}" harus bilangan bulat > 0`;
    if (u.price_retail <= 0) return `Harga "${u.name}" belum diisi`;
  }
  return null;
}

export async function saveProduct(p: ProductInput): Promise<number> {
  assertPermission("product:manage", "Role Anda tidak diizinkan mengubah data produk");
  const err = validateProduct(p);
  if (err) throw new Error(err);

  // Barcode tidak boleh dipakai produk lain.
  for (const u of p.units) {
    const code = u.barcode.trim();
    if (!code) continue;
    const [dup] = await db().select<{ name: string }>(
      `SELECT p.name FROM product_units u JOIN products p ON p.id = u.product_id
       WHERE u.barcode = ? AND u.active = 1 AND (u.id <> ? OR ? IS NULL)`,
      [code, u.id ?? -1, u.id ?? null],
    );
    if (dup) throw new Error(`Barcode ${code} sudah dipakai "${dup.name}"`);
  }

  const categoryId = await ensureCategory(p.categoryName);
  const now = nowLocal();
  const hasDefault = p.units.some((u) => u.is_default);
  const units = p.units.map((u, i) => ({ ...u, is_default: hasDefault ? u.is_default : i === 0 }));

  if (!p.id) {
    // Satu batch atomik: produk + satuan + stok awal. Produk baru dirujuk via MAX(id) di dalam transaksi.
    const NEW = "(SELECT MAX(id) FROM products)";
    const stmts: Stmt[] = [
      {
        sql: `INSERT INTO products(sku, name, category_id, base_unit, min_stock_base, track_stock, active, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [p.sku.trim() || null, p.name.trim(), categoryId, p.base_unit.trim(), Math.max(0, Math.round(p.min_stock_base)),
          p.track_stock ? 1 : 0, p.active ? 1 : 0, now, now],
      },
      ...units.map((u, i) => unitInsert(NEW, u, i)),
    ];
    const init = Math.round(p.initial_stock_base ?? 0);
    if (init !== 0) {
      const cost = Math.max(0, p.initial_cost_per_base ?? 0);
      stmts.push(
        { sql: `UPDATE products SET stock_base = ?, avg_cost = ? WHERE id = ${NEW}`, params: [init, cost] },
        {
          sql: `INSERT INTO stock_movements(id, product_id, created_at, type, qty_base, unit_cost, balance_after, note)
                VALUES (?, ${NEW}, ?, 'initial', ?, ?, ?, 'Stok awal')`,
          params: [newId(), now, init, cost, init],
        },
      );
      if (p.track_stock) {
        stmts.push({
          sql: `INSERT INTO product_batches(id, product_id, batch_no, expiry_date, qty_base, unit_cost, created_at)
                VALUES (?, ${NEW}, 'STOK-AWAL', NULL, ?, ?, ?)`,
          params: [newId(), init, cost, now],
        });
      }
    }
    await db().batch(stmts);
    const [row] = await db().select<{ id: number }>("SELECT MAX(id) AS id FROM products");
    return row.id;
  }

  const productId = p.id;
  const existing = await db().select<{ id: number; name: string; price_retail: number }>(
    "SELECT id, name, price_retail FROM product_units WHERE product_id = ?",
    [productId],
  );
  const existingById = new Map(existing.map((e) => [e.id, e]));
  const priceChanges: { unitId: number; unitName: string; from: number; to: number }[] = [];
  for (const u of units) {
    if (!u.id) continue;
    const prev = existingById.get(u.id);
    if (prev && prev.price_retail !== u.price_retail) {
      priceChanges.push({ unitId: u.id, unitName: u.name.trim(), from: prev.price_retail, to: u.price_retail });
    }
  }
  if (priceChanges.length > 0) {
    assertPermission("price:edit", "Hanya pemilik toko yang dapat mengubah harga jual produk");
  }
  const keep = new Set(units.filter((u) => u.id).map((u) => u.id!));
  const stmts: Stmt[] = [
    {
      sql: `UPDATE products SET sku = ?, name = ?, category_id = ?, base_unit = ?, min_stock_base = ?, track_stock = ?, active = ?, updated_at = ?
            WHERE id = ?`,
      params: [p.sku.trim() || null, p.name.trim(), categoryId, p.base_unit.trim(), Math.max(0, Math.round(p.min_stock_base)),
        p.track_stock ? 1 : 0, p.active ? 1 : 0, now, productId],
    },
    // Satuan yang dihapus hanya dinonaktifkan supaya riwayat transaksi tetap utuh.
    ...existing
      .filter((e) => !keep.has(e.id))
      .map((e) => ({ sql: "UPDATE product_units SET active = 0, barcode = NULL WHERE id = ?", params: [e.id] })),
  ];
  units.forEach((u, i) => {
    if (u.id) {
      stmts.push({
        sql: "UPDATE product_units SET name = ?, factor = ?, barcode = ?, price_retail = ?, is_default = ?, sort = ? WHERE id = ?",
        params: [u.name.trim(), u.factor, u.barcode.trim() || null, u.price_retail, u.is_default ? 1 : 0, i, u.id],
      });
    } else stmts.push(unitInsert(productId, u, i));
  });
  if (priceChanges.length > 0) {
    stmts.push(
      auditLogStmt({
        action: "product_price_change",
        entityType: "product",
        entityId: productId,
        summary: `Ubah harga ${p.name.trim()}: ${priceChanges
          .map((c) => `${c.unitName} Rp${c.from.toLocaleString("id-ID")} → Rp${c.to.toLocaleString("id-ID")}`)
          .join(", ")}`,
        detail: { productId, productName: p.name.trim(), changes: priceChanges },
        at: now,
      }),
    );
  }
  await db().batch(stmts);
  return productId;
}

/** `productRef` = id produk, atau ekspresi SQL untuk produk yang baru dibuat di batch yang sama. */
function unitInsert(productRef: number | string, u: UnitInput, sort: number): Stmt {
  const ref = typeof productRef === "number" ? String(productRef) : productRef;
  return {
    sql: `INSERT INTO product_units(product_id, name, factor, barcode, price_retail, is_default, sort)
          VALUES (${ref}, ?, ?, ?, ?, ?, ?)`,
    params: [u.name.trim(), u.factor, u.barcode.trim() || null, u.price_retail, u.is_default ? 1 : 0, sort],
  };
}

/**
 * Format stok dasar jadi teks yang manusiawi:
 *  - gram dengan satuan kg → "12,5 kg"
 *  - barang satuan (ada satuan jual isi 1) → "165 botol"
 *  - selain itu → dalam satuan jual terbesar.
 */
export function describeStock(p: ProductWithUnits, base = p.stock_base) {
  const fmt = (n: number) => n.toLocaleString("id-ID", { maximumFractionDigits: 2 });
  const kg = p.units.find((u) => u.factor === 1000 && /^(g|gr|gram)$/i.test(p.base_unit));
  if (kg) return `${fmt(base / 1000)} ${kg.name}`;
  const single = p.units.find((u) => u.factor === 1);
  if (single) return `${fmt(base)} ${single.name}`;
  const biggest = [...p.units].sort((a, b) => b.factor - a.factor)[0];
  if (!biggest) return `${fmt(base)} ${p.base_unit}`;
  return `${fmt(base / biggest.factor)} ${biggest.name}`;
}
