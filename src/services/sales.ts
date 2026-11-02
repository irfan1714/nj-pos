import { db, type Stmt } from "../db/driver";
import { newId } from "../lib/id";
import { nowLocal } from "../lib/time";
import { priceCart } from "./pricing";
import { getSettings } from "./settings";
import { currentShift } from "./shifts";
import { stockMoveStmts } from "./stock";
import type { CartLine, Channel, PaymentMethod, Sale, SaleItem } from "./types";

export interface CheckoutInput {
  lines: CartLine[];
  channel: Channel;
  discount: number;
  paymentMethod: PaymentMethod;
  paid: number;
  customerName?: string;
  note?: string;
}

/** Nomor nota: PREFIX-YYMMDD-0001, urut per hari. */
export async function nextInvoiceNo(at = nowLocal()) {
  const { invoice_prefix } = await getSettings();
  const ymd = at.slice(2, 10).replace(/-/g, "");
  const prefix = `${invoice_prefix || "INV"}-${ymd}-`;
  const [row] = await db().select<{ last: string | null }>(
    "SELECT MAX(invoice_no) AS last FROM sales WHERE invoice_no LIKE ?",
    [prefix + "%"],
  );
  const n = row?.last ? parseInt(row.last.slice(prefix.length), 10) + 1 : 1;
  return prefix + String(n).padStart(4, "0");
}

export function checkoutTotals(input: Pick<CheckoutInput, "lines" | "channel" | "discount">) {
  const { priced, subtotal } = priceCart(input.lines, input.channel);
  const discount = Math.min(Math.max(0, Math.round(input.discount)), subtotal);
  return { priced, subtotal, discount, total: subtotal - discount };
}

/**
 * Simpan transaksi penjualan. Semua langkah (header, item, potong stok) jalan dalam satu batch
 * atomik, jadi tidak mungkin ada nota tersimpan tapi stok tidak terpotong (atau sebaliknya).
 */
export async function checkout(input: CheckoutInput): Promise<string> {
  if (input.lines.length === 0) throw new Error("Keranjang masih kosong");
  for (const l of input.lines) {
    if (!(l.qty > 0)) throw new Error(`Qty ${l.product.name} harus lebih dari 0`);
  }
  const shift = await currentShift();
  if (!shift) throw new Error("Buka shift dulu sebelum transaksi");

  const { priced, subtotal, discount, total } = checkoutTotals(input);
  const paid = Math.round(input.paid);
  if (input.paymentMethod === "tunai" && paid < total) throw new Error("Uang bayar kurang");
  const paidFinal = input.paymentMethod === "tunai" ? paid : total;
  const change = paidFinal - total;

  // Cek stok (gabungkan qty per produk karena satu produk bisa dijual dengan beberapa satuan).
  const settings = await getSettings();
  if (settings.allow_negative_stock !== "1") {
    const need = new Map<number, number>();
    for (const p of priced) {
      if (!p.line.product.track_stock) continue;
      need.set(p.line.product.id, (need.get(p.line.product.id) ?? 0) + p.qtyBase);
    }
    if (need.size) {
      const ids = [...need.keys()];
      const rows = await db().select<{ id: number; name: string; stock_base: number; base_unit: string }>(
        `SELECT id, name, stock_base, base_unit FROM products WHERE id IN (${ids.map(() => "?").join(",")})`,
        ids,
      );
      for (const r of rows) {
        if (r.stock_base < (need.get(r.id) ?? 0))
          throw new Error(`Stok ${r.name} tidak cukup (sisa ${r.stock_base.toLocaleString("id-ID")} ${r.base_unit})`);
      }
    }
  }

  const at = nowLocal();
  const saleId = newId();
  const invoiceNo = await nextInvoiceNo(at);
  const costTotal = priced.reduce((s, p) => s + p.costTotal, 0);

  const stmts: Stmt[] = [
    {
      sql: `INSERT INTO sales(id, invoice_no, shift_id, channel, customer_name, cashier, created_at, subtotal, discount, total,
              payment_method, paid, change_amount, cost_total, status, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'paid', ?)`,
      params: [saleId, invoiceNo, shift.id, input.channel, input.customerName?.trim() || null, shift.cashier, at,
        subtotal, discount, total, input.paymentMethod, paidFinal, change, costTotal, input.note?.trim() || null],
    },
  ];
  for (const p of priced) {
    stmts.push({
      sql: `INSERT INTO sale_items(id, sale_id, product_id, unit_id, product_name, unit_name, qty, factor, qty_base,
              price_type, unit_price, line_total, cost_total)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [newId(), saleId, p.line.product.id, p.line.unit.id, p.line.product.name, p.line.unit.name, p.line.qty,
        p.line.unit.factor, p.qtyBase, p.type, p.price, p.lineTotal, p.costTotal],
    });
    if (p.line.product.track_stock) {
      stmts.push(
        ...stockMoveStmts({ productId: p.line.product.id, qtyBase: -p.qtyBase, type: "sale", at, refType: "sale", refId: saleId }),
      );
    }
  }
  await db().batch(stmts);
  return saleId;
}

export async function getSale(id: string) {
  const [sale] = await db().select<Sale>("SELECT * FROM sales WHERE id = ?", [id]);
  if (!sale) return undefined;
  const items = await db().select<SaleItem>("SELECT * FROM sale_items WHERE sale_id = ? ORDER BY rowid", [id]);
  return { sale, items };
}

export async function listSales(opts: { from: string; to: string; search?: string; status?: "paid" | "void" | "" }) {
  const where = ["substr(created_at, 1, 10) BETWEEN ? AND ?"];
  const params: (string | number)[] = [opts.from, opts.to];
  if (opts.status) {
    where.push("status = ?");
    params.push(opts.status);
  }
  if (opts.search?.trim()) {
    where.push("(invoice_no LIKE ? OR customer_name LIKE ?)");
    params.push(`%${opts.search.trim()}%`, `%${opts.search.trim()}%`);
  }
  return db().select<Sale & { item_count: number }>(
    `SELECT s.*, (SELECT COUNT(*) FROM sale_items i WHERE i.sale_id = s.id) AS item_count
     FROM sales s WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT 500`,
    params,
  );
}

/**
 * Batalkan transaksi (void). Stok dikembalikan lewat baris ledger baru, nota tidak dihapus.
 * MVP: hanya transaksi di shift yang masih terbuka (uangnya masih di laci).
 * Pembatalan transaksi lama = fitur Retur di fase berikutnya.
 */
export async function voidSale(id: string, reason: string) {
  if (!reason.trim()) throw new Error("Alasan pembatalan wajib diisi");
  const data = await getSale(id);
  if (!data) throw new Error("Transaksi tidak ditemukan");
  if (data.sale.status === "void") throw new Error("Transaksi sudah dibatalkan");
  const shift = await currentShift();
  if (!shift || shift.id !== data.sale.shift_id)
    throw new Error("Hanya transaksi di shift yang sedang buka yang bisa dibatalkan");

  const at = nowLocal();
  const stmts: Stmt[] = [
    {
      sql: "UPDATE sales SET status = 'void', void_reason = ?, voided_at = ? WHERE id = ? AND status = 'paid'",
      params: [reason.trim(), at, id],
    },
  ];
  // Balikkan persis pergerakan stok yang dicatat saat transaksi ini terjadi.
  const moves = await db().select<{ product_id: number; qty_base: number }>(
    "SELECT product_id, qty_base FROM stock_movements WHERE ref_type = 'sale' AND ref_id = ? AND type = 'sale'",
    [id],
  );
  for (const m of moves) {
    stmts.push(
      ...stockMoveStmts({
        productId: m.product_id,
        qtyBase: -m.qty_base,
        type: "void",
        at,
        refType: "sale",
        refId: id,
        note: `Batal ${data.sale.invoice_no}`,
      }),
    );
  }
  await db().batch(stmts);
}
