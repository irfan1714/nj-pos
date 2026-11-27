import { db, type Stmt } from "../db/driver";
import { newId } from "../lib/id";
import { addDays, nowLocal, todayLocal } from "../lib/time";
import type { ProductBatch } from "./types";

export const DEFAULT_BATCH_NO = "TANPA-BATCH";

/**
 * Daftar batch aktif suatu produk, urut FEFO (kedaluwarsa paling dekat dulu, lalu tanpa expired).
 */
export async function listProductBatches(productId: number) {
  return db().select<ProductBatch>(
    `SELECT * FROM product_batches
     WHERE product_id = ? AND qty_base <> 0
     ORDER BY CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END, expiry_date ASC, created_at ASC, rowid ASC`,
    [productId],
  );
}

export interface ExpiringBatchRow extends ProductBatch {
  product_name: string;
  base_unit: string;
  days_left: number;
  expired: boolean;
}

/**
 * Daftar batch yang sudah atau akan kedaluwarsa dalam `withinDays` hari ke depan (termasuk yang sudah lewat).
 */
export async function expiringBatches(withinDays = 30): Promise<ExpiringBatchRow[]> {
  const days = Math.max(0, Math.round(withinDays));
  const today = todayLocal();
  const cutoff = addDays(today, days);
  const rows = await db().select<ProductBatch & { product_name: string; base_unit: string }>(
    `SELECT b.*, p.name AS product_name, p.base_unit
     FROM product_batches b
     JOIN products p ON p.id = b.product_id
     WHERE p.active = 1 AND p.track_stock = 1 AND b.qty_base > 0
       AND b.expiry_date IS NOT NULL AND b.expiry_date <= ?
     ORDER BY b.expiry_date ASC, p.name ASC`,
    [cutoff],
  );
  const todayMs = Date.parse(today + "T00:00:00Z");
  return rows.map((r) => {
    const expMs = Date.parse((r.expiry_date ?? today) + "T00:00:00Z");
    const days_left = Math.round((expMs - todayMs) / 86400000);
    return { ...r, days_left, expired: days_left < 0 };
  });
}

export interface BatchInInput {
  productId: number;
  qtyBase: number;
  batchNo?: string | null;
  expiryDate?: string | null;
  unitCost?: number;
  receiptId?: string | null;
}

/**
 * Statement penambahan stok batch (saat penerimaan PO, barang masuk, atau hasil repack).
 * Jika nomor batch & tanggal expired kosong, digabung ke batch default `TANPA-BATCH`.
 */
export async function batchReceiveStmts(items: BatchInInput[], at = nowLocal()): Promise<Stmt[]> {
  const valid = items.filter((i) => i.qtyBase > 0);
  if (valid.length === 0) return [];
  const productIds = [...new Set(valid.map((i) => i.productId))];
  const trackedRows = await db().select<{ id: number }>(
    `SELECT id FROM products WHERE track_stock = 1 AND id IN (${productIds.map(() => "?").join(",")})`,
    productIds,
  );
  const tracked = new Set(trackedRows.map((r) => r.id));
  if (tracked.size === 0) return [];

  const existing = await db().select<ProductBatch>(
    `SELECT * FROM product_batches WHERE product_id IN (${[...tracked].map(() => "?").join(",")})`,
    [...tracked],
  );
  // Peta key -> id batch existing agar penambahan dengan batch sama dalam satu operasi tidak dobel.
  const keyOf = (pid: number, bno: string, exp: string | null) => `${pid}||${bno.toLowerCase()}||${exp ?? ""}`;
  const map = new Map<string, string>();
  for (const b of existing) map.set(keyOf(b.product_id, b.batch_no, b.expiry_date), b.id);

  const stmts: Stmt[] = [];
  for (const item of valid) {
    if (!tracked.has(item.productId)) continue;
    const qty = Math.round(item.qtyBase);
    const exp = item.expiryDate?.trim() || null;
    const bno = item.batchNo?.trim() || (exp ? `BATCH-${at.slice(2, 10).replace(/-/g, "")}` : DEFAULT_BATCH_NO);
    const key = keyOf(item.productId, bno, exp);
    const existingId = map.get(key);
    if (existingId) {
      stmts.push({
        sql: "UPDATE product_batches SET qty_base = qty_base + ? WHERE id = ?",
        params: [qty, existingId],
      });
    } else {
      const id = newId();
      map.set(key, id);
      stmts.push({
        sql: `INSERT INTO product_batches(id, product_id, batch_no, expiry_date, qty_base, unit_cost, receipt_id, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [id, item.productId, bno, exp, qty, item.unitCost ?? 0, item.receiptId ?? null, at],
      });
    }
  }
  return stmts;
}

/**
 * Statement perubahan stok batch (keluar FEFO untuk penjualan/repack/opname turun, masuk untuk void/opname naik).
 * Menjamin jumlah seluruh batch selalu sama dengan `products.stock_base`.
 */
export async function batchDeltaStmts(deltas: Map<number, number>, at = nowLocal()): Promise<Stmt[]> {
  const nonZero = [...deltas.entries()].filter(([, d]) => d !== 0);
  if (nonZero.length === 0) return [];
  const ids = nonZero.map(([id]) => id);
  const trackedRows = await db().select<{ id: number; avg_cost: number }>(
    `SELECT id, avg_cost FROM products WHERE track_stock = 1 AND id IN (${ids.map(() => "?").join(",")})`,
    ids,
  );
  const tracked = new Map(trackedRows.map((r) => [r.id, r.avg_cost]));
  if (tracked.size === 0) return [];

  const allBatches = await db().select<ProductBatch>(
    `SELECT * FROM product_batches
     WHERE product_id IN (${[...tracked.keys()].map(() => "?").join(",")})
     ORDER BY CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END, expiry_date ASC, created_at ASC, rowid ASC`,
    [...tracked.keys()],
  );
  const byProduct = new Map<number, ProductBatch[]>();
  for (const b of allBatches) {
    const arr = byProduct.get(b.product_id) ?? [];
    arr.push(b);
    byProduct.set(b.product_id, arr);
  }

  const stmts: Stmt[] = [];
  for (const [productId, delta] of nonZero) {
    if (!tracked.has(productId)) continue;
    const batches = byProduct.get(productId) ?? [];
    const fallback = batches.find((b) => b.batch_no === DEFAULT_BATCH_NO && b.expiry_date === null)
      ?? batches.find((b) => b.batch_no === "STOK-AWAL" && b.expiry_date === null);

    if (delta > 0) {
      if (fallback) {
        stmts.push({
          sql: "UPDATE product_batches SET qty_base = qty_base + ? WHERE id = ?",
          params: [delta, fallback.id],
        });
      } else {
        stmts.push({
          sql: `INSERT INTO product_batches(id, product_id, batch_no, expiry_date, qty_base, unit_cost, created_at)
                VALUES (?, ?, ?, NULL, ?, ?, ?)`,
          params: [newId(), productId, DEFAULT_BATCH_NO, delta, tracked.get(productId) ?? 0, at],
        });
      }
      continue;
    }

    // delta < 0: potong FEFO dari batch yang qty_base > 0 dulu.
    let need = -delta;
    for (const b of batches) {
      if (need <= 0) break;
      if (b.qty_base <= 0) continue;
      const take = Math.min(need, b.qty_base);
      need -= take;
      stmts.push({
        sql: "UPDATE product_batches SET qty_base = qty_base - ? WHERE id = ?",
        params: [take, b.id],
      });
    }
    // Jika stok boleh minus, sisa pengurangan dicatat di batch default agar total batch tetap == stock_base.
    if (need > 0) {
      if (fallback) {
        stmts.push({
          sql: "UPDATE product_batches SET qty_base = qty_base - ? WHERE id = ?",
          params: [need, fallback.id],
        });
      } else {
        stmts.push({
          sql: `INSERT INTO product_batches(id, product_id, batch_no, expiry_date, qty_base, unit_cost, created_at)
                VALUES (?, ?, ?, NULL, ?, ?, ?)`,
          params: [newId(), productId, DEFAULT_BATCH_NO, -need, tracked.get(productId) ?? 0, at],
        });
      }
    }
  }
  return stmts;
}

/** Cek konsistensi: jumlah stok seluruh batch harus sama dengan `products.stock_base`. */
export async function verifyBatches() {
  return db().select<{ id: number; name: string; stock: number; batches: number }>(
    `SELECT p.id, p.name, p.stock_base AS stock, COALESCE(SUM(b.qty_base), 0) AS batches
     FROM products p
     LEFT JOIN product_batches b ON b.product_id = p.id
     WHERE p.track_stock = 1
     GROUP BY p.id
     HAVING stock <> batches`,
  );
}
