import { db, type Stmt } from "../db/driver";
import { newId } from "../lib/id";
import { nowLocal } from "../lib/time";
import { auditLogStmt } from "./audit";
import { batchDeltaStmts } from "./batches";
import { getSale } from "./sales";
import { assertPermission, currentUser } from "./session";
import { currentShift } from "./shifts";
import { stockMoveStmts } from "./stock";
import type { PaymentMethod, SaleItem, SaleReturn, SaleReturnItem } from "./types";

export interface ReturnLineInput {
  saleItemId: string;
  qty: number;
}

export interface ReturnableItem {
  item: SaleItem;
  returnedQty: number;
  returnedQtyBase: number;
  returnedTotal: number;
  remainingQty: number;
  remainingQtyBase: number;
  remainingTotal: number;
  remainingCost: number;
}

export interface ReturnPreview {
  saleId: string;
  invoiceNo: string;
  items: {
    saleItem: SaleItem;
    qty: number;
    qtyBase: number;
    unitPrice: number;
    lineTotal: number;
    costTotal: number;
  }[];
  grossTotal: number;
  total: number;
  costTotal: number;
  balanceBefore: number;
  creditApplied: number;
  refundAmount: number;
  balanceAfter: number;
}

export interface CreateReturnInput {
  saleId: string;
  lines: ReturnLineInput[];
  reason: string;
  /** Wajib diisi jika ada uang yang dikembalikan (refundAmount > 0). Default: tunai. */
  refundMethod?: PaymentMethod;
  note?: string;
}

/** Nomor retur: RT-YYMMDD-0001, urut per hari. */
export async function nextReturnNo(at = nowLocal()) {
  const ymd = at.slice(2, 10).replace(/-/g, "");
  const prefix = `RT-${ymd}-`;
  const [row] = await db().select<{ last: string | null }>(
    "SELECT MAX(return_no) AS last FROM sale_returns WHERE return_no LIKE ?",
    [prefix + "%"],
  );
  const n = row?.last ? parseInt(row.last.slice(prefix.length), 10) + 1 : 1;
  return prefix + String(n).padStart(4, "0");
}

/** Hitung sisa barang dari sebuah nota yang masih bisa diretur. */
export async function returnableItems(saleId: string): Promise<ReturnableItem[]> {
  const items = await db().select<SaleItem>("SELECT * FROM sale_items WHERE sale_id = ? ORDER BY rowid", [saleId]);
  if (items.length === 0) return [];
  const returned = await db().select<{
    sale_item_id: string;
    qty: number;
    qty_base: number;
    line_total: number;
    cost_total: number;
  }>(
    `SELECT ri.sale_item_id,
            COALESCE(SUM(ri.qty), 0) AS qty,
            COALESCE(SUM(ri.qty_base), 0) AS qty_base,
            COALESCE(SUM(ri.line_total), 0) AS line_total,
            COALESCE(SUM(ri.cost_total), 0) AS cost_total
     FROM sale_return_items ri
     JOIN sale_returns r ON r.id = ri.return_id
     WHERE r.sale_id = ?
     GROUP BY ri.sale_item_id`,
    [saleId],
  );
  const byId = new Map(returned.map((r) => [r.sale_item_id, r]));
  return items.map((item) => {
    const prev = byId.get(item.id);
    const returnedQty = prev?.qty ?? 0;
    const returnedQtyBase = prev?.qty_base ?? 0;
    const returnedTotal = prev?.line_total ?? 0;
    const returnedCost = prev?.cost_total ?? 0;
    return {
      item,
      returnedQty,
      returnedQtyBase,
      returnedTotal,
      remainingQty: Math.max(0, Number((item.qty - returnedQty).toFixed(6))),
      remainingQtyBase: Math.max(0, item.qty_base - returnedQtyBase),
      remainingTotal: Math.max(0, item.line_total - returnedTotal),
      remainingCost: Math.max(0, item.cost_total - returnedCost),
    };
  });
}

/** Hitung dampak retur (stok, koreksi piutang, pengembalian uang) tanpa menyimpan. */
export async function previewReturn(saleId: string, lines: ReturnLineInput[]): Promise<ReturnPreview> {
  const doc = await getSale(saleId);
  if (!doc) throw new Error("Transaksi tidak ditemukan");
  if (doc.sale.status !== "paid") throw new Error("Transaksi yang dibatalkan tidak bisa diretur");

  const valid = lines.filter((l) => l.qty > 0);
  if (valid.length === 0) throw new Error("Pilih minimal satu barang yang diretur");

  // Gabungkan jika ada saleItemId sama di input.
  const merged = new Map<string, number>();
  for (const l of valid) {
    if (!Number.isFinite(l.qty) || l.qty <= 0) throw new Error("Qty retur harus lebih dari 0");
    merged.set(l.saleItemId, (merged.get(l.saleItemId) ?? 0) + l.qty);
  }

  const avail = await returnableItems(saleId);
  const availMap = new Map(avail.map((a) => [a.item.id, a]));

  const computed: ReturnPreview["items"] = [];
  for (const [saleItemId, qty] of merged) {
    const a = availMap.get(saleItemId);
    if (!a) throw new Error("Barang tidak ada di nota ini");
    if (qty > a.remainingQty + 1e-6) {
      throw new Error(`Qty retur ${a.item.product_name} melebihi sisa (${a.remainingQty} ${a.item.unit_name})`);
    }
    const isFullRemaining = Math.abs(qty - a.remainingQty) <= 1e-6;
    const qtyBase = isFullRemaining ? a.remainingQtyBase : Math.min(a.remainingQtyBase, Math.max(1, Math.round(qty * a.item.factor)));
    const lineTotal = isFullRemaining
      ? a.remainingTotal
      : Math.min(a.remainingTotal, Math.round((a.item.line_total * qty) / a.item.qty));
    const costTotal = isFullRemaining
      ? a.remainingCost
      : Math.min(a.remainingCost, Math.round((a.item.cost_total * qty) / a.item.qty));
    const unitPrice = Math.round(a.item.line_total / a.item.qty);
    computed.push({
      saleItem: a.item,
      qty: isFullRemaining ? a.remainingQty : qty,
      qtyBase,
      unitPrice,
      lineTotal,
      costTotal,
    });
  }

  const grossTotal = computed.reduce((s, c) => s + c.lineTotal, 0);
  const costTotal = computed.reduce((s, c) => s + c.costTotal, 0);

  // Hitung batas maksimal retur yang tersisa dari total nota (termasuk diskon nota proporsional).
  const [prevRet] = await db().select<{ v: number }>(
    "SELECT COALESCE(SUM(total), 0) AS v FROM sale_returns WHERE sale_id = ?",
    [saleId],
  );
  const alreadyReturned = prevRet?.v ?? 0;
  const maxRemainingSaleTotal = Math.max(0, doc.sale.total - alreadyReturned);

  // Jika semua sisa item nota dikembalikan, ambil tepat sisa total nota agar tidak ada selisih pembulatan.
  const allReturned = avail.every((a) => {
    const req = merged.get(a.item.id) ?? 0;
    return a.remainingQty - req <= 1e-6;
  });
  let total: number;
  if (allReturned) {
    total = maxRemainingSaleTotal;
  } else if (doc.sale.discount > 0 && doc.sale.subtotal > 0) {
    total = Math.min(maxRemainingSaleTotal, Math.round((grossTotal * doc.sale.total) / doc.sale.subtotal));
  } else {
    total = Math.min(maxRemainingSaleTotal, grossTotal);
  }
  if (total <= 0) throw new Error("Nilai retur harus lebih dari Rp0");

  const balanceBefore = Math.max(0, doc.sale.balance);
  const creditApplied = Math.min(total, balanceBefore);
  const refundAmount = total - creditApplied;
  const balanceAfter = balanceBefore - creditApplied;

  return {
    saleId,
    invoiceNo: doc.sale.invoice_no,
    items: computed,
    grossTotal,
    total,
    costTotal,
    balanceBefore,
    creditApplied,
    refundAmount,
    balanceAfter,
  };
}

/**
 * Proses retur transaksi (termasuk transaksi lama dari shift yang sudah tutup).
 * Atomik: simpan header & item retur, tambah stok ke ledger (`type = 'return'`),
 * potong sisa piutang (otomatis via `SALE_BALANCE_SQL`), catat pengembalian uang di `sale_refunds` bila perlu,
 * dan tulis audit log.
 */
export async function createReturn(input: CreateReturnInput) {
  assertPermission("sale:return", "Role Anda tidak diizinkan memproses retur");
  if (!input.reason.trim()) throw new Error("Alasan retur wajib diisi");

  const doc = await getSale(input.saleId);
  if (!doc) throw new Error("Transaksi tidak ditemukan");
  const prev = await previewReturn(input.saleId, input.lines);

  const shift = await currentShift();
  const refundMethod: PaymentMethod | null = prev.refundAmount > 0 ? input.refundMethod ?? "tunai" : null;
  if (prev.refundAmount > 0 && refundMethod === "tunai" && !shift) {
    throw new Error("Buka shift dulu untuk mengembalikan uang tunai dari laci");
  }

  // Ambil flag track_stock produk terbaru.
  const prodIds = [...new Set(prev.items.map((i) => i.saleItem.product_id))];
  const prodRows = await db().select<{ id: number; track_stock: number }>(
    `SELECT id, track_stock FROM products WHERE id IN (${prodIds.map(() => "?").join(",")})`,
    prodIds,
  );
  const tracked = new Set(prodRows.filter((p) => p.track_stock).map((p) => p.id));

  const at = nowLocal();
  const returnId = newId();
  const returnNo = await nextReturnNo(at);
  const actor = currentUser();
  const cashier = actor?.name ?? shift?.cashier ?? null;

  const stmts: Stmt[] = [
    {
      sql: `INSERT INTO sale_returns(
              id, return_no, sale_id, customer_id, shift_id, user_id, cashier, created_at,
              reason, total, cost_total, credit_applied, refund_amount, refund_method, note
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        returnId,
        returnNo,
        doc.sale.id,
        doc.sale.customer_id,
        shift?.id ?? null,
        actor?.id ?? null,
        cashier,
        at,
        input.reason.trim(),
        prev.total,
        prev.costTotal,
        prev.creditApplied,
        prev.refundAmount,
        refundMethod,
        input.note?.trim() || null,
      ],
    },
  ];

  const returnDeltas = new Map<number, number>();
  for (const it of prev.items) {
    stmts.push({
      sql: `INSERT INTO sale_return_items(
              id, return_id, sale_item_id, product_id, product_name, unit_name,
              qty, factor, qty_base, unit_price, line_total, cost_total
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        newId(),
        returnId,
        it.saleItem.id,
        it.saleItem.product_id,
        it.saleItem.product_name,
        it.saleItem.unit_name,
        it.qty,
        it.saleItem.factor,
        it.qtyBase,
        it.unitPrice,
        it.lineTotal,
        it.costTotal,
      ],
    });
    if (tracked.has(it.saleItem.product_id)) {
      returnDeltas.set(it.saleItem.product_id, (returnDeltas.get(it.saleItem.product_id) ?? 0) + it.qtyBase);
      stmts.push(
        ...stockMoveStmts({
          productId: it.saleItem.product_id,
          qtyBase: it.qtyBase,
          type: "return",
          at,
          refType: "return",
          refId: returnId,
          note: `Retur ${doc.sale.invoice_no} (${returnNo})`,
        }),
      );
    }
  }
  if (returnDeltas.size > 0) {
    stmts.push(...(await batchDeltaStmts(returnDeltas, at)));
  }

  if (prev.refundAmount > 0 && refundMethod) {
    stmts.push({
      sql: `INSERT INTO sale_refunds(id, sale_id, shift_id, created_at, method, amount, cashier, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        newId(),
        doc.sale.id,
        shift?.id ?? null,
        at,
        refundMethod,
        prev.refundAmount,
        cashier,
        `Retur ${returnNo}: ${input.reason.trim()}`,
      ],
    });
  }

  stmts.push(
    auditLogStmt({
      action: "sale_return",
      entityType: "sale_return",
      entityId: returnId,
      summary: `Retur ${returnNo} untuk nota ${doc.sale.invoice_no} senilai Rp${prev.total.toLocaleString("id-ID")} (${input.reason.trim()})`,
      detail: {
        returnNo,
        saleId: doc.sale.id,
        invoiceNo: doc.sale.invoice_no,
        total: prev.total,
        creditApplied: prev.creditApplied,
        refundAmount: prev.refundAmount,
        refundMethod,
        items: prev.items.map((i) => ({
          product: i.saleItem.product_name,
          unit: i.saleItem.unit_name,
          qty: i.qty,
          lineTotal: i.lineTotal,
        })),
      },
      at,
    }),
  );

  await db().batch(stmts);
  return {
    id: returnId,
    returnNo,
    total: prev.total,
    creditApplied: prev.creditApplied,
    refundAmount: prev.refundAmount,
    refundMethod,
    balanceAfter: prev.balanceAfter,
  };
}

export type SaleReturnWithItems = SaleReturn & { items: SaleReturnItem[]; invoice_no?: string; customer_name?: string | null };

async function attachReturnItems<T extends SaleReturn>(rows: T[]): Promise<(T & { items: SaleReturnItem[] })[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const items = await db().select<SaleReturnItem>(
    `SELECT * FROM sale_return_items WHERE return_id IN (${ids.map(() => "?").join(",")}) ORDER BY rowid`,
    ids,
  );
  const byRet = new Map<string, SaleReturnItem[]>();
  for (const it of items) {
    const arr = byRet.get(it.return_id) ?? [];
    arr.push(it);
    byRet.set(it.return_id, arr);
  }
  return rows.map((r) => ({ ...r, items: byRet.get(r.id) ?? [] }));
}

export async function saleReturns(saleId: string): Promise<SaleReturnWithItems[]> {
  const rows = await db().select<SaleReturn>(
    "SELECT * FROM sale_returns WHERE sale_id = ? ORDER BY created_at DESC, rowid DESC",
    [saleId],
  );
  return attachReturnItems(rows);
}

export async function listReturns(opts: { from?: string; to?: string; search?: string; limit?: number } = {}) {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (opts.from) {
    where.push("substr(r.created_at, 1, 10) >= ?");
    params.push(opts.from);
  }
  if (opts.to) {
    where.push("substr(r.created_at, 1, 10) <= ?");
    params.push(opts.to);
  }
  if (opts.search?.trim()) {
    const q = `%${opts.search.trim()}%`;
    where.push("(r.return_no LIKE ? OR s.invoice_no LIKE ? OR s.customer_name LIKE ? OR r.reason LIKE ?)");
    params.push(q, q, q, q);
  }
  params.push(opts.limit ?? 200);
  const rows = await db().select<SaleReturn & { invoice_no: string; customer_name: string | null }>(
    `SELECT r.*, s.invoice_no, s.customer_name
     FROM sale_returns r
     JOIN sales s ON s.id = r.sale_id
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY r.created_at DESC, r.rowid DESC LIMIT ?`,
    params,
  );
  return attachReturnItems(rows);
}
