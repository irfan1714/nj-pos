import { db, type Stmt } from "../db/driver";
import { newId } from "../lib/id";
import { nowLocal } from "../lib/time";
import { batchDeltaStmts, batchReceiveStmts } from "./batches";
import type { StockMovement } from "./types";

/**
 * Statement untuk menggerakkan stok satu produk.
 * Selalu berpasangan: update cache `products.stock_base` + catat baris ledger dengan saldo akhirnya.
 * Kalau `unitCost` diisi (barang masuk), modal rata-rata (moving average) ikut dihitung ulang.
 */
export function stockMoveStmts(args: {
  productId: number;
  qtyBase: number;
  type: StockMovement["type"];
  at: string;
  unitCost?: number | null;
  refType?: string;
  refId?: string;
  note?: string;
}): Stmt[] {
  const { productId, qtyBase, type, at } = args;
  const cost = args.unitCost ?? null;
  const update: Stmt =
    cost !== null && qtyBase > 0
      ? {
          // Semua sisi kanan memakai nilai LAMA (aturan SQLite), jadi aman dalam satu UPDATE.
          sql: `UPDATE products SET
                  avg_cost = CASE WHEN MAX(stock_base, 0) + ? > 0
                    THEN (MAX(stock_base, 0) * avg_cost + ? * ?) / (MAX(stock_base, 0) + ?)
                    ELSE avg_cost END,
                  stock_base = stock_base + ?,
                  updated_at = ?
                WHERE id = ?`,
          params: [qtyBase, qtyBase, cost, qtyBase, qtyBase, at, productId],
        }
      : {
          sql: "UPDATE products SET stock_base = stock_base + ?, updated_at = ? WHERE id = ?",
          params: [qtyBase, at, productId],
        };
  return [
    update,
    {
      sql: `INSERT INTO stock_movements(id, product_id, created_at, type, qty_base, unit_cost, balance_after, ref_type, ref_id, note)
            VALUES (?, ?, ?, ?, ?, ?, (SELECT stock_base FROM products WHERE id = ?), ?, ?, ?)`,
      params: [newId(), productId, at, type, qtyBase, cost, productId, args.refType ?? null, args.refId ?? null, args.note ?? null],
    },
  ];
}

export interface StockInLine {
  productId: number;
  qtyBase: number;
  /** Modal per satuan dasar. */
  costPerBase: number;
  batchNo?: string | null;
  expiryDate?: string | null;
}

/** Barang masuk (pembelian sederhana / restock). */
export async function stockIn(lines: StockInLine[], note: string) {
  const valid = lines.filter((l) => l.qtyBase > 0);
  if (valid.length === 0) throw new Error("Belum ada barang yang diisi");
  const at = nowLocal();
  const ref = newId();
  const batchStmts = await batchReceiveStmts(
    valid.map((l) => ({
      productId: l.productId,
      qtyBase: Math.round(l.qtyBase),
      batchNo: l.batchNo,
      expiryDate: l.expiryDate,
      unitCost: Math.max(0, l.costPerBase),
    })),
    at,
  );
  await db().batch([
    ...valid.flatMap((l) =>
      stockMoveStmts({
        productId: l.productId,
        qtyBase: Math.round(l.qtyBase),
        type: "in",
        at,
        unitCost: Math.max(0, l.costPerBase),
        refType: "stock_in",
        refId: ref,
        note: note || "Barang masuk",
      }),
    ),
    ...batchStmts,
  ]);
}

/** Stok opname / penyesuaian: set stok fisik, sistem mencatat selisihnya. */
export async function adjustStock(productId: number, countedBase: number, note: string) {
  const [p] = await db().select<{ stock_base: number }>("SELECT stock_base FROM products WHERE id = ?", [productId]);
  if (!p) throw new Error("Produk tidak ditemukan");
  const diff = Math.round(countedBase) - p.stock_base;
  if (diff === 0) return 0;
  const at = nowLocal();
  const batchStmts = await batchDeltaStmts(new Map([[productId, diff]]), at);
  await db().batch([
    ...stockMoveStmts({ productId, qtyBase: diff, type: "adjust", at, refType: "adjust", note: note || "Penyesuaian stok" }),
    ...batchStmts,
  ]);
  return diff;
}

export async function stockCard(productId: number, limit = 200) {
  return db().select<StockMovement & { invoice_no: string | null }>(
    `SELECT m.*, s.invoice_no FROM stock_movements m
     LEFT JOIN sales s ON m.ref_type = 'sale' AND s.id = m.ref_id
     WHERE m.product_id = ? ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`,
    [productId, limit],
  );
}

/** Cek konsistensi: cache stok harus sama dengan jumlah ledger. Dipakai di test & halaman pengaturan. */
export async function verifyLedger() {
  return db().select<{ id: number; name: string; cache: number; ledger: number }>(
    `SELECT p.id, p.name, p.stock_base AS cache, COALESCE(SUM(m.qty_base), 0) AS ledger
     FROM products p LEFT JOIN stock_movements m ON m.product_id = p.id
     GROUP BY p.id HAVING cache <> ledger`,
  );
}
