import { db, type Stmt } from "../db/driver";
import { newId } from "../lib/id";
import { nowLocal } from "../lib/time";
import { batchReceiveStmts } from "./batches";
import { getProduct } from "./products";
import { stockMoveStmts } from "./stock";
import type {
  GoodsReceipt,
  GoodsReceiptItem,
  PaymentMethod,
  PurchaseOrder,
  PurchaseOrderItem,
  PurchaseOrderStatus,
  Supplier,
  SupplierPayment,
} from "./types";

/** Sisa hutang per penerimaan barang (goods_receipt). */
export const RECEIPT_BALANCE_SQL = `(gr.total - gr.paid_initial
  - COALESCE((SELECT SUM(sp.amount) FROM supplier_payments sp WHERE sp.receipt_id = gr.id AND sp.status = 'ok'), 0))`;

// ---------------------------------------------------------------- Supplier (PB-11)

export type SupplierRow = Supplier & { outstanding: number; po_count: number };

export async function listSuppliers(opts: { search?: string; includeInactive?: boolean } = {}) {
  const where: string[] = [];
  const params: string[] = [];
  if (!opts.includeInactive) where.push("s.active = 1");
  if (opts.search?.trim()) {
    const q = `%${opts.search.trim()}%`;
    where.push("(s.name LIKE ? OR s.phone LIKE ? OR s.address LIKE ?)");
    params.push(q, q, q);
  }
  return db().select<SupplierRow>(
    `SELECT s.*,
       COALESCE((SELECT SUM(${RECEIPT_BALANCE_SQL}) FROM goods_receipts gr WHERE gr.supplier_id = s.id), 0) AS outstanding,
       (SELECT COUNT(*) FROM purchase_orders po WHERE po.supplier_id = s.id) AS po_count
     FROM suppliers s ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY s.name COLLATE NOCASE`,
    params,
  );
}

export async function getSupplier(id: number) {
  const [s] = await db().select<Supplier>("SELECT * FROM suppliers WHERE id = ?", [id]);
  return s;
}

export interface SupplierInput {
  id?: number;
  name: string;
  phone: string;
  address: string;
  note: string;
  active: boolean;
}

export async function saveSupplier(s: SupplierInput): Promise<number> {
  const name = s.name.trim();
  if (!name) throw new Error("Nama supplier wajib diisi");
  const [dup] = await db().select<{ id: number }>(
    "SELECT id FROM suppliers WHERE name = ? COLLATE NOCASE AND id <> ? LIMIT 1",
    [name, s.id ?? -1],
  );
  if (dup) throw new Error(`Supplier "${name}" sudah ada`);
  const now = nowLocal();
  const vals = [name, s.phone.trim() || null, s.address.trim() || null, s.note.trim() || null, s.active ? 1 : 0];
  if (s.id) {
    await db().execute(
      "UPDATE suppliers SET name = ?, phone = ?, address = ?, note = ?, active = ?, updated_at = ? WHERE id = ?",
      [...vals, now, s.id],
    );
    return s.id;
  }
  await db().batch([
    {
      sql: "INSERT INTO suppliers(name, phone, address, note, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      params: [...vals, now, now],
    },
  ]);
  const [row] = await db().select<{ id: number }>("SELECT MAX(id) AS id FROM suppliers");
  return row.id;
}

// ---------------------------------------------------------------- Purchase Order (PB-11)

async function nextDocNo(table: "purchase_orders" | "goods_receipts", col: "po_no" | "receipt_no", prefixCode: string, at = nowLocal()) {
  const ymd = at.slice(2, 10).replace(/-/g, "");
  const prefix = `${prefixCode}-${ymd}-`;
  const [row] = await db().select<{ last: string | null }>(
    `SELECT MAX(${col}) AS last FROM ${table} WHERE ${col} LIKE ?`,
    [prefix + "%"],
  );
  const n = row?.last ? parseInt(row.last.slice(prefix.length), 10) + 1 : 1;
  return prefix + String(n).padStart(4, "0");
}

export interface PoLineInput {
  productId: number;
  unitId: number;
  qty: number;
  /** Harga beli per satuan (integer rupiah). */
  unitCost: number;
}

export interface CreatePoInput {
  supplierId: number;
  items: PoLineInput[];
  dueDate?: string | null;
  note?: string;
  /** Default 'draft'. Bisa langsung 'ordered' jika sudah dipesan ke supplier. */
  status?: "draft" | "ordered";
}

export async function createPurchaseOrder(input: CreatePoInput): Promise<string> {
  const supplier = await getSupplier(input.supplierId);
  if (!supplier) throw new Error("Supplier tidak ditemukan");
  if (input.items.length === 0) throw new Error("Minimal satu barang di PO");

  const resolved: {
    productId: number;
    unitId: number;
    productName: string;
    unitName: string;
    factor: number;
    qty: number;
    unitCost: number;
    lineTotal: number;
  }[] = [];

  for (const it of input.items) {
    if (!(it.qty > 0)) throw new Error("Jumlah barang PO harus lebih dari 0");
    const unitCost = Math.round(it.unitCost);
    if (unitCost < 0) throw new Error("Harga beli tidak valid");
    const product = await getProduct(it.productId);
    if (!product) throw new Error("Produk tidak ditemukan");
    const unit = product.units.find((u) => u.id === it.unitId) ?? product.units[0];
    if (!unit) throw new Error(`Satuan untuk ${product.name} tidak ditemukan`);
    resolved.push({
      productId: product.id,
      unitId: unit.id,
      productName: product.name,
      unitName: unit.name,
      factor: unit.factor,
      qty: it.qty,
      unitCost,
      lineTotal: Math.round(it.qty * unitCost),
    });
  }

  const at = nowLocal();
  const poId = newId();
  const poNo = await nextDocNo("purchase_orders", "po_no", "PO", at);
  const status: PurchaseOrderStatus = input.status === "ordered" ? "ordered" : "draft";
  const total = resolved.reduce((s, r) => s + r.lineTotal, 0);

  const stmts: Stmt[] = [
    {
      sql: `INSERT INTO purchase_orders(id, po_no, supplier_id, status, created_at, ordered_at, due_date, total, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [poId, poNo, supplier.id, status, at, status === "ordered" ? at : null, input.dueDate || null, total, input.note?.trim() || null],
    },
    ...resolved.map((r) => ({
      sql: `INSERT INTO purchase_order_items(id, po_id, product_id, unit_id, product_name, unit_name, factor, qty_ordered, qty_received, unit_cost, line_total)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      params: [newId(), poId, r.productId, r.unitId, r.productName, r.unitName, r.factor, r.qty, r.unitCost, r.lineTotal],
    })),
  ];
  await db().batch(stmts);
  return poId;
}

export async function updatePurchaseOrderStatus(poId: string, nextStatus: "ordered" | "cancelled") {
  const [po] = await db().select<PurchaseOrder>("SELECT * FROM purchase_orders WHERE id = ?", [poId]);
  if (!po) throw new Error("PO tidak ditemukan");
  if (nextStatus === "ordered") {
    if (po.status !== "draft") throw new Error("Hanya PO berstatus draft yang bisa dipesan");
    await db().execute("UPDATE purchase_orders SET status = 'ordered', ordered_at = ? WHERE id = ?", [nowLocal(), poId]);
    return;
  }
  if (nextStatus === "cancelled") {
    if (po.status !== "draft" && po.status !== "ordered")
      throw new Error("PO yang sudah ada penerimaan barang tidak bisa dibatalkan");
    await db().execute("UPDATE purchase_orders SET status = 'cancelled' WHERE id = ?", [poId]);
  }
}

export async function listPurchaseOrders(opts: { status?: PurchaseOrderStatus | ""; supplierId?: number | null; search?: string } = {}) {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (opts.status) {
    where.push("po.status = ?");
    params.push(opts.status);
  }
  if (opts.supplierId) {
    where.push("po.supplier_id = ?");
    params.push(opts.supplierId);
  }
  if (opts.search?.trim()) {
    const q = `%${opts.search.trim()}%`;
    where.push("(po.po_no LIKE ? OR s.name LIKE ? OR po.note LIKE ?)");
    params.push(q, q, q);
  }
  return db().select<PurchaseOrder & { item_count: number }>(
    `SELECT po.*, s.name AS supplier_name,
       (SELECT COUNT(*) FROM purchase_order_items i WHERE i.po_id = po.id) AS item_count
     FROM purchase_orders po
     JOIN suppliers s ON s.id = po.supplier_id
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY po.created_at DESC LIMIT 300`,
    params,
  );
}

export async function getPurchaseOrder(poId: string) {
  const [po] = await db().select<PurchaseOrder>(
    `SELECT po.*, s.name AS supplier_name FROM purchase_orders po
     JOIN suppliers s ON s.id = po.supplier_id WHERE po.id = ?`,
    [poId],
  );
  if (!po) return undefined;
  const items = await db().select<PurchaseOrderItem>("SELECT * FROM purchase_order_items WHERE po_id = ? ORDER BY rowid", [poId]);
  const receipts = await db().select<GoodsReceipt>(
    `SELECT gr.*, ${RECEIPT_BALANCE_SQL} AS balance FROM goods_receipts gr WHERE gr.po_id = ? ORDER BY gr.received_at DESC`,
    [poId],
  );
  const supplier = await getSupplier(po.supplier_id);
  return { po, supplier, items, receipts };
}

// ---------------------------------------------------------------- Penerimaan Barang (PB-11, PB-12, PB-13)

export interface ReceivePoItemInput {
  poItemId: string;
  qty: number;
  /** Jika kosong, pakai harga beli dari PO. */
  unitCost?: number;
  /** PB-13: nomor batch & tanggal kedaluwarsa (YYYY-MM-DD). */
  batchNo?: string | null;
  expiryDate?: string | null;
}

export interface ReceivePoInput {
  poId: string;
  items: ReceivePoItemInput[];
  /** Nominal yang langsung dibayar saat terima barang (0 = seluruhnya jadi hutang supplier). */
  paidInitial?: number;
  payMethod?: PaymentMethod;
  dueDate?: string | null;
  note?: string;
}

/**
 * Terima barang dari PO (sebagian atau penuh).
 * Atomik: catat penerimaan + update qty_received PO + tambah stok & hitung ulang modal rata-rata + catat batch/expired + status PO.
 */
export async function receivePurchaseOrder(input: ReceivePoInput): Promise<string> {
  const doc = await getPurchaseOrder(input.poId);
  if (!doc) throw new Error("PO tidak ditemukan");
  const { po, items: poItems } = doc;
  if (po.status === "draft") throw new Error("Ubah status PO ke Dipesan dulu sebelum menerima barang");
  if (po.status === "received") throw new Error("Semua barang pada PO ini sudah diterima");
  if (po.status === "cancelled") throw new Error("PO yang dibatalkan tidak bisa diterima");

  const valid = input.items.filter((i) => i.qty > 0);
  if (valid.length === 0) throw new Error("Isi minimal satu barang yang diterima");

  const poMap = new Map(poItems.map((i) => [i.id, i]));
  const plannedQty = new Map<string, number>();
  const lines: {
    poItem: PurchaseOrderItem;
    qty: number;
    qtyBase: number;
    unitCost: number;
    costPerBase: number;
    lineTotal: number;
    batchNo: string | null;
    expiryDate: string | null;
  }[] = [];

  for (const r of valid) {
    const poItem = poMap.get(r.poItemId);
    if (!poItem) throw new Error("Item PO tidak ditemukan");
    const soFar = poItem.qty_received + (plannedQty.get(poItem.id) ?? 0);
    const remaining = poItem.qty_ordered - soFar;
    if (r.qty > remaining + 1e-6) {
      throw new Error(`Jumlah diterima ${poItem.product_name} melebihi sisa pesanan (${remaining})`);
    }
    plannedQty.set(poItem.id, (plannedQty.get(poItem.id) ?? 0) + r.qty);
    const unitCost = Math.round(r.unitCost ?? poItem.unit_cost);
    if (unitCost < 0) throw new Error("Harga beli tidak valid");
    const qtyBase = Math.round(r.qty * poItem.factor);
    if (qtyBase <= 0) throw new Error(`Qty dasar ${poItem.product_name} tidak valid`);
    lines.push({
      poItem,
      qty: r.qty,
      qtyBase,
      unitCost,
      costPerBase: unitCost / poItem.factor,
      lineTotal: Math.round(r.qty * unitCost),
      batchNo: r.batchNo?.trim() || null,
      expiryDate: r.expiryDate?.trim() || null,
    });
  }

  const total = lines.reduce((s, l) => s + l.lineTotal, 0);
  const paidInitial = Math.min(total, Math.max(0, Math.round(input.paidInitial ?? 0)));
  const balance = total - paidInitial;
  const dueDate = balance > 0 ? (input.dueDate === undefined ? po.due_date : input.dueDate || null) : null;

  const at = nowLocal();
  const receiptId = newId();
  const receiptNo = await nextDocNo("goods_receipts", "receipt_no", "GR", at);

  // Cek apakah semua item PO akan terpenuhi setelah penerimaan ini.
  const allDone = poItems.every((it) => it.qty_received + (plannedQty.get(it.id) ?? 0) >= it.qty_ordered - 1e-6);
  const nextPoStatus: PurchaseOrderStatus = allDone ? "received" : "partial";

  const stmts: Stmt[] = [
    {
      sql: `INSERT INTO goods_receipts(id, receipt_no, po_id, supplier_id, received_at, total, paid_initial, pay_method, due_date, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [receiptId, receiptNo, po.id, po.supplier_id, at, total, paidInitial, paidInitial > 0 ? input.payMethod ?? "transfer" : null, dueDate, input.note?.trim() || null],
    },
  ];

  for (const l of lines) {
    stmts.push(
      {
        sql: `INSERT INTO goods_receipt_items(id, receipt_id, po_item_id, product_id, unit_id, product_name, unit_name, factor, qty, qty_base, unit_cost, line_total, batch_no, expiry_date)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [newId(), receiptId, l.poItem.id, l.poItem.product_id, l.poItem.unit_id, l.poItem.product_name, l.poItem.unit_name,
          l.poItem.factor, l.qty, l.qtyBase, l.unitCost, l.lineTotal, l.batchNo, l.expiryDate],
      },
      {
        sql: "UPDATE purchase_order_items SET qty_received = qty_received + ? WHERE id = ?",
        params: [l.qty, l.poItem.id],
      },
      ...stockMoveStmts({
        productId: l.poItem.product_id,
        qtyBase: l.qtyBase,
        type: "in",
        at,
        unitCost: l.costPerBase,
        refType: "goods_receipt",
        refId: receiptId,
        note: `Terima ${po.po_no} (${receiptNo})${l.batchNo ? ` · Batch ${l.batchNo}` : ""}`,
      }),
    );
  }

  stmts.push(
    ...(await batchReceiveStmts(
      lines.map((l) => ({
        productId: l.poItem.product_id,
        qtyBase: l.qtyBase,
        batchNo: l.batchNo,
        expiryDate: l.expiryDate,
        unitCost: l.costPerBase,
        receiptId,
      })),
      at,
    )),
    {
      sql: "UPDATE purchase_orders SET status = ?, received_at = CASE WHEN ? = 'received' THEN ? ELSE received_at END WHERE id = ?",
      params: [nextPoStatus, nextPoStatus, at, po.id],
    },
  );

  await db().batch(stmts);
  return receiptId;
}

export async function getGoodsReceipt(receiptId: string) {
  const [receipt] = await db().select<GoodsReceipt>(
    `SELECT gr.*, s.name AS supplier_name, po.po_no, ${RECEIPT_BALANCE_SQL} AS balance
     FROM goods_receipts gr
     JOIN suppliers s ON s.id = gr.supplier_id
     LEFT JOIN purchase_orders po ON po.id = gr.po_id
     WHERE gr.id = ?`,
    [receiptId],
  );
  if (!receipt) return undefined;
  const items = await db().select<GoodsReceiptItem>("SELECT * FROM goods_receipt_items WHERE receipt_id = ? ORDER BY rowid", [receiptId]);
  const payments = await db().select<SupplierPayment>("SELECT * FROM supplier_payments WHERE receipt_id = ? ORDER BY created_at", [receiptId]);
  return { receipt, items, payments };
}

// ---------------------------------------------------------------- Hutang Supplier (PB-12)

export interface OpenSupplierReceipt {
  id: string;
  receipt_no: string;
  po_no: string | null;
  received_at: string;
  due_date: string | null;
  total: number;
  balance: number;
}

export async function openSupplierReceipts(supplierId: number) {
  return db().select<OpenSupplierReceipt>(
    `SELECT * FROM (
       SELECT gr.id, gr.receipt_no, po.po_no, gr.received_at, gr.due_date, gr.total, ${RECEIPT_BALANCE_SQL} AS balance
       FROM goods_receipts gr
       LEFT JOIN purchase_orders po ON po.id = gr.po_id
       WHERE gr.supplier_id = ?
     ) WHERE balance > 0 ORDER BY received_at, receipt_no`,
    [supplierId],
  );
}

export interface SupplierPayableRow {
  supplier_id: number;
  name: string;
  phone: string | null;
  receipts: number;
  outstanding: number;
  oldest: string;
  next_due: string | null;
}

/** Rekap hutang per supplier (PB-12). */
export async function supplierPayablesSummary() {
  return db().select<SupplierPayableRow>(
    `SELECT s.id AS supplier_id, s.name, s.phone, COUNT(*) AS receipts, SUM(x.balance) AS outstanding,
            MIN(x.received_at) AS oldest, MIN(x.due_date) AS next_due
     FROM (SELECT gr.supplier_id, gr.received_at, gr.due_date, ${RECEIPT_BALANCE_SQL} AS balance FROM goods_receipts gr) x
     JOIN suppliers s ON s.id = x.supplier_id
     WHERE x.balance > 0
     GROUP BY s.id ORDER BY outstanding DESC`,
  );
}

export async function totalSupplierPayable() {
  const [r] = await db().select<{ v: number }>(
    `SELECT COALESCE(SUM(b), 0) AS v FROM (SELECT ${RECEIPT_BALANCE_SQL} AS b FROM goods_receipts gr) WHERE b > 0`,
  );
  return r?.v ?? 0;
}

export interface PaySupplierInput {
  supplierId: number;
  amount: number;
  method: PaymentMethod;
  note?: string;
  /** Bayar penerimaan tertentu saja. Kosong = FIFO (penerimaan terlama dulu). */
  receiptId?: string;
}

/** Bayar hutang ke supplier (otomatis FIFO jika receiptId kosong). */
export async function paySupplierDebt(input: PaySupplierInput) {
  const amount = Math.round(input.amount);
  if (!(amount > 0)) throw new Error("Nominal pembayaran harus lebih dari 0");
  let open = await openSupplierReceipts(input.supplierId);
  if (input.receiptId) open = open.filter((o) => o.id === input.receiptId);
  const outstanding = open.reduce((s, o) => s + o.balance, 0);
  if (outstanding === 0) throw new Error("Tidak ada hutang supplier yang perlu dibayar");
  if (amount > outstanding) throw new Error(`Nominal melebihi sisa hutang (${outstanding.toLocaleString("id-ID")})`);

  const at = nowLocal();
  const stmts: Stmt[] = [];
  const allocations: { receiptId: string; receiptNo: string; amount: number }[] = [];
  let left = amount;
  for (const o of open) {
    if (left === 0) break;
    const part = Math.min(left, o.balance);
    left -= part;
    allocations.push({ receiptId: o.id, receiptNo: o.receipt_no, amount: part });
    stmts.push({
      sql: `INSERT INTO supplier_payments(id, receipt_id, supplier_id, created_at, method, amount, note)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [newId(), o.id, input.supplierId, at, input.method, part, input.note?.trim() || null],
    });
  }
  await db().batch(stmts);
  return allocations;
}

export async function supplierPayments(supplierId: number, limit = 100) {
  return db().select<SupplierPayment & { receipt_no: string }>(
    `SELECT sp.*, gr.receipt_no FROM supplier_payments sp JOIN goods_receipts gr ON gr.id = sp.receipt_id
     WHERE sp.supplier_id = ? ORDER BY sp.created_at DESC, sp.rowid DESC LIMIT ?`,
    [supplierId, limit],
  );
}

export async function voidSupplierPayment(id: string, reason: string) {
  if (!reason.trim()) throw new Error("Alasan pembatalan wajib diisi");
  const [p] = await db().select<SupplierPayment>("SELECT * FROM supplier_payments WHERE id = ?", [id]);
  if (!p) throw new Error("Pembayaran tidak ditemukan");
  if (p.status === "void") throw new Error("Pembayaran sudah dibatalkan");
  await db().execute(
    "UPDATE supplier_payments SET status = 'void', void_reason = ?, voided_at = ? WHERE id = ? AND status = 'ok'",
    [reason.trim(), nowLocal(), id],
  );
}
