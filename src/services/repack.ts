import { db, type Stmt } from "../db/driver";
import { newId } from "../lib/id";
import { nowLocal } from "../lib/time";
import { batchDeltaStmts, batchReceiveStmts } from "./batches";
import { getProduct } from "./products";
import { getSettings } from "./settings";
import { stockMoveStmts } from "./stock";
import type { RepackRecord } from "./types";

export interface RepackInput {
  sourceProductId: number;
  /** Jumlah stok dasar yang diambil dari produk sumber (mis. 1 karung = 25000 gram). */
  sourceQtyBase: number;
  targetProductId: number;
  /** Jumlah stok dasar yang dihasilkan pada produk tujuan (mis. 50 pack = 50 pcs atau 25000 gram). */
  targetQtyBase: number;
  targetBatchNo?: string | null;
  targetExpiryDate?: string | null;
  note?: string;
}

/**
 * PB-14: Pecah karung / bal menjadi produk eceran dalam SATU transaksi atomik.
 * Mengurangi stok sumber, menambah stok tujuan + meneruskan modal rata-rata,
 * memperbarui batch, dan mencatat mutasi `repack` di kartu stok kedua produk.
 */
export async function repackStock(input: RepackInput): Promise<string> {
  if (input.sourceProductId === input.targetProductId)
    throw new Error("Produk sumber dan produk hasil repack harus berbeda");
  const srcQty = Math.round(input.sourceQtyBase);
  const tgtQty = Math.round(input.targetQtyBase);
  if (!(srcQty > 0)) throw new Error("Jumlah produk sumber harus lebih dari 0");
  if (!(tgtQty > 0)) throw new Error("Jumlah produk hasil harus lebih dari 0");

  const [source, target] = await Promise.all([getProduct(input.sourceProductId), getProduct(input.targetProductId)]);
  if (!source) throw new Error("Produk sumber tidak ditemukan");
  if (!target) throw new Error("Produk hasil repack tidak ditemukan");

  const settings = await getSettings();
  if (settings.allow_negative_stock !== "1" && source.track_stock && source.stock_base < srcQty) {
    throw new Error(`Stok ${source.name} tidak cukup (sisa ${source.stock_base.toLocaleString("id-ID")} ${source.base_unit})`);
  }

  const at = nowLocal();
  const id = newId();
  const sourceCostTotal = Math.round(srcQty * source.avg_cost);
  const targetCostPerBase = tgtQty > 0 ? (srcQty * source.avg_cost) / tgtQty : 0;
  const extraNote = input.note?.trim() ? ` · ${input.note.trim()}` : "";

  const stmts: Stmt[] = [
    {
      sql: `INSERT INTO repacks(id, created_at, source_product_id, source_qty_base, target_product_id, target_qty_base, source_cost_total, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [id, at, source.id, srcQty, target.id, tgtQty, sourceCostTotal, input.note?.trim() || null],
    },
  ];

  if (source.track_stock) {
    stmts.push(
      ...stockMoveStmts({
        productId: source.id,
        qtyBase: -srcQty,
        type: "repack",
        at,
        refType: "repack",
        refId: id,
        note: `Repack ke ${target.name}${extraNote}`,
      }),
      ...(await batchDeltaStmts(new Map([[source.id, -srcQty]]), at)),
    );
  }
  if (target.track_stock) {
    stmts.push(
      ...stockMoveStmts({
        productId: target.id,
        qtyBase: tgtQty,
        type: "repack",
        at,
        unitCost: targetCostPerBase,
        refType: "repack",
        refId: id,
        note: `Repack dari ${source.name}${extraNote}`,
      }),
      ...(await batchReceiveStmts(
        [
          {
            productId: target.id,
            qtyBase: tgtQty,
            batchNo: input.targetBatchNo,
            expiryDate: input.targetExpiryDate,
            unitCost: targetCostPerBase,
          },
        ],
        at,
      )),
    );
  }

  await db().batch(stmts);
  return id;
}

export async function listRepacks(limit = 100) {
  return db().select<RepackRecord>(
    `SELECT r.*, sp.name AS source_product_name, sp.base_unit AS source_base_unit,
            tp.name AS target_product_name, tp.base_unit AS target_base_unit
     FROM repacks r
     JOIN products sp ON sp.id = r.source_product_id
     JOIN products tp ON tp.id = r.target_product_id
     ORDER BY r.created_at DESC, r.rowid DESC LIMIT ?`,
    [limit],
  );
}
