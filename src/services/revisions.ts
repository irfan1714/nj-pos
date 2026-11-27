import { db, type Stmt } from "../db/driver";
import { newId } from "../lib/id";
import { nowLocal } from "../lib/time";
import { auditLogStmt } from "./audit";
import { customerPriceStmt, getCustomer, getCustomerPrices } from "./customers";
import { resolvePrice } from "./pricing";
import { getProduct } from "./products";
import { checkoutTotals, getSale, type CheckoutInput } from "./sales";
import { assertPermission, can } from "./session";
import { getSettings } from "./settings";
import { currentShift } from "./shifts";
import { stockMoveStmts } from "./stock";
import { batchDeltaStmts } from "./batches";
import type { CartLine, Customer, Fulfillment, PaymentMethod, SaleRevision } from "./types";

/**
 * Edit / revisi nota yang sudah selesai.
 *
 * Nota diubah di tempat: nomor nota, tanggal, dan shift asalnya tetap. Sebelum diubah, isi lengkap nota
 * (header + item + pembayaran) disalin ke `sale_revisions`, jadi versi lama tidak pernah hilang.
 * Stok dikoreksi lewat baris ledger baru sebesar selisihnya. Selisih uang dicatat sebagai pembayaran
 * tambahan (sale_payments) atau pengembalian (sale_refunds) di shift yang sedang buka.
 *
 * Izin: role dengan izin `sale:edit` (owner) DAN setting `allow_sale_edit` aktif.
 */

export async function canEditSale() {
  if (!can("sale:edit")) return false;
  return (await getSettings()).allow_sale_edit === "1";
}

/** Uang yang sudah diterima untuk nota ini (bayar di kasir + cicilan − pengembalian). */
export function receivedFor(doc: NonNullable<Awaited<ReturnType<typeof getSale>>>) {
  const { sale, payments, refunds } = doc;
  return (
    sale.paid -
    sale.change_amount +
    payments.filter((p) => p.status === "ok").reduce((s, p) => s + p.amount, 0) -
    refunds.reduce((s, r) => s + r.amount, 0)
  );
}

/** Muat nota jadi isi keranjang supaya bisa diedit di layar kasir. Harga & modal lama dipertahankan. */
export async function loadSaleForEdit(saleId: string) {
  assertPermission("sale:edit", "Hanya pemilik toko yang diizinkan mengedit nota selesai");
  if (!(await canEditSale())) throw new Error("Edit transaksi tidak diizinkan (atur di Pengaturan)");
  const doc = await getSale(saleId);
  if (!doc) throw new Error("Transaksi tidak ditemukan");
  if (doc.sale.status !== "paid") throw new Error("Transaksi yang dibatalkan tidak bisa diedit");
  if (doc.returns.length > 0) throw new Error("Transaksi yang sudah diretur tidak bisa diedit");
  const customer = doc.customer ?? null;
  const prices = await getCustomerPrices(customer?.id);
  const lines: CartLine[] = [];
  for (const it of doc.items) {
    const product = await getProduct(it.product_id);
    if (!product) throw new Error(`Produk ${it.product_name} tidak ditemukan`);
    let unit = product.units.find((u) => u.id === it.unit_id);
    if (!unit) {
      // Satuan sudah dinonaktifkan di master: pakai salinan dari nota supaya baris tetap bisa diedit.
      unit = { id: it.unit_id ?? -1, product_id: product.id, name: it.unit_name, factor: it.factor, barcode: null, price_retail: it.unit_price, is_default: 0, sort: 99, active: 0 };
      product.units = [...product.units, unit];
    }
    const auto = resolvePrice(unit, prices).price;
    lines.push({
      key: newId(),
      product,
      unit,
      qty: it.qty,
      manualPrice: it.unit_price !== auto ? it.unit_price : null,
      discount: it.discount > 0 ? Math.round(it.discount / it.qty) : undefined,
      costPerBase: it.qty_base ? it.cost_total / it.qty_base : undefined,
    });
  }
  return { doc, lines, customer, prices, received: receivedFor(doc) };
}

export interface ReviseInput extends Pick<CheckoutInput, "lines" | "discount" | "customerId" | "fulfillment" | "shipAddress" | "dueDate" | "rememberPrices" | "note"> {
  reason: string;
  /** Kekurangan yang dibayar sekarang (kalau total naik). Sisanya jadi piutang (wajib pelanggan). */
  payNow?: { method: PaymentMethod; amount: number };
  /** Cara mengembalikan uang kalau total turun di bawah yang sudah dibayar. */
  refundMethod?: PaymentMethod;
}

/** Hitung dampak revisi tanpa menyimpan (dipakai layar konfirmasi). */
export async function previewRevision(saleId: string, input: Pick<ReviseInput, "lines" | "discount" | "customerId">) {
  const doc = await getSale(saleId);
  if (!doc) throw new Error("Transaksi tidak ditemukan");
  const prices = await getCustomerPrices(input.customerId);
  const { total } = checkoutTotals({ lines: input.lines, discount: input.discount, prices });
  const received = receivedFor(doc);
  return { oldTotal: doc.sale.total, total, received, diff: total - received };
}

export async function reviseSale(saleId: string, input: ReviseInput) {
  assertPermission("sale:edit", "Hanya pemilik toko yang diizinkan mengedit nota selesai");
  if (!(await canEditSale())) throw new Error("Edit transaksi tidak diizinkan (atur di Pengaturan)");
  if (!input.reason.trim()) throw new Error("Alasan edit wajib diisi");
  if (input.lines.length === 0) throw new Error("Nota tidak boleh kosong. Kalau mau dibatalkan, pakai Batalkan.");
  for (const l of input.lines) if (!(l.qty > 0)) throw new Error(`Qty ${l.product.name} harus lebih dari 0`);
  const shift = await currentShift();
  if (!shift) throw new Error("Buka shift dulu untuk mengedit transaksi");
  const doc = await getSale(saleId);
  if (!doc) throw new Error("Transaksi tidak ditemukan");
  const { sale } = doc;
  if (sale.status !== "paid") throw new Error("Transaksi yang dibatalkan tidak bisa diedit");
  if (doc.returns.length > 0) throw new Error("Transaksi yang sudah diretur tidak bisa diedit");

  let customer: Customer | undefined;
  if (input.customerId) {
    customer = await getCustomer(input.customerId);
    if (!customer) throw new Error("Pelanggan tidak ditemukan");
  }
  const fulfillment: Fulfillment = input.fulfillment ?? "toko";
  if (fulfillment === "kirim" && !customer) throw new Error("Pesanan kirim wajib memilih pelanggan");

  const prices = await getCustomerPrices(customer?.id);
  const { priced, subtotal, discount, total } = checkoutTotals({ lines: input.lines, discount: input.discount, prices });
  const received = receivedFor(doc);
  const diff = total - received;
  const payNow = diff > 0 ? Math.min(diff, Math.max(0, Math.round(input.payNow?.amount ?? 0))) : 0;
  const balance = diff - payNow;
  if (balance > 0 && !customer)
    throw new Error(`Kurang Rp${balance.toLocaleString("id-ID")}. Bayar sekarang, atau pilih pelanggan supaya jadi piutang.`);

  // Selisih stok per produk: target (minus qty baru) − pergerakan bersih nota ini selama ini.
  const moves = await db().select<{ product_id: number; net: number }>(
    "SELECT product_id, SUM(qty_base) AS net FROM stock_movements WHERE ref_type = 'sale' AND ref_id = ? GROUP BY product_id",
    [saleId],
  );
  const target = new Map<number, number>();
  for (const p of priced) {
    if (!p.line.product.track_stock) continue;
    target.set(p.line.product.id, (target.get(p.line.product.id) ?? 0) - p.qtyBase);
  }
  const delta = new Map<number, number>();
  for (const id of new Set([...target.keys(), ...moves.map((m) => m.product_id)])) {
    const d = (target.get(id) ?? 0) - (moves.find((m) => m.product_id === id)?.net ?? 0);
    if (d !== 0) delta.set(id, d);
  }
  const settings = await getSettings();
  if (settings.allow_negative_stock !== "1") {
    const need = [...delta].filter(([, d]) => d < 0);
    if (need.length) {
      const rows = await db().select<{ id: number; name: string; stock_base: number; base_unit: string }>(
        `SELECT id, name, stock_base, base_unit FROM products WHERE id IN (${need.map(() => "?").join(",")})`,
        need.map(([id]) => id),
      );
      for (const r of rows) {
        if (r.stock_base + (delta.get(r.id) ?? 0) < 0)
          throw new Error(`Stok ${r.name} tidak cukup (sisa ${r.stock_base.toLocaleString("id-ID")} ${r.base_unit})`);
      }
    }
  }

  const at = nowLocal();
  const rev = sale.revision + 1;
  const label = `Revisi ${sale.invoice_no} ke-${rev}`;
  const snapshot = { sale: doc.sale, items: doc.items, payments: doc.payments, refunds: doc.refunds };
  const stmts: Stmt[] = [
    {
      sql: `INSERT INTO sale_revisions(id, sale_id, revision, revised_at, cashier, reason, before_json) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [newId(), saleId, rev, at, shift.cashier, input.reason.trim(), JSON.stringify(snapshot)],
    },
    {
      sql: `UPDATE sales SET channel = ?, customer_id = ?, customer_name = ?, fulfillment = ?, ship_address = ?, due_date = ?,
              subtotal = ?, discount = ?, total = ?, cost_total = ?, note = ?, revision = ?, revised_at = ?
            WHERE id = ? AND status = 'paid' AND revision = ?`,
      params: [customer ? "grosir" : "retail", customer?.id ?? null, customer?.name ?? (sale.customer_id ? null : sale.customer_name),
        fulfillment, fulfillment === "kirim" ? input.shipAddress?.trim() || customer?.address || null : null,
        balance > 0 ? (input.dueDate === undefined ? sale.due_date : input.dueDate || null) : null,
        subtotal, discount, total, priced.reduce((s, p) => s + p.costTotal, 0), input.note?.trim() || null, rev, at,
        saleId, sale.revision],
    },
    // Item lama sudah tersimpan di sale_revisions, jadi baris item diganti dengan isi baru.
    { sql: "DELETE FROM sale_items WHERE sale_id = ?", params: [saleId] },
  ];
  for (const p of priced) {
    stmts.push({
      sql: `INSERT INTO sale_items(id, sale_id, product_id, unit_id, product_name, unit_name, qty, factor, qty_base,
              price_type, unit_price, discount, discount_pct, line_total, cost_total)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [newId(), saleId, p.line.product.id, p.line.unit.id > 0 ? p.line.unit.id : null, p.line.product.name, p.line.unit.name,
        p.line.qty, p.line.unit.factor, p.qtyBase, p.type, p.price, p.discount, p.discountPct, p.lineTotal, p.costTotal],
    });
  }
  for (const [productId, d] of delta) {
    stmts.push(...stockMoveStmts({ productId, qtyBase: d, type: d < 0 ? "sale" : "void", at, refType: "sale", refId: saleId, note: label }));
  }
  stmts.push(...(await batchDeltaStmts(delta, at)));
  if (payNow > 0) {
    stmts.push({
      sql: `INSERT INTO sale_payments(id, sale_id, customer_id, shift_id, created_at, method, amount, cashier, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [newId(), saleId, customer?.id ?? null, shift.id, at, input.payNow!.method, payNow, shift.cashier, `Kekurangan ${label.toLowerCase()}`],
    });
  }
  if (diff < 0) {
    stmts.push({
      sql: "INSERT INTO sale_refunds(id, sale_id, shift_id, created_at, method, amount, cashier, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      params: [newId(), saleId, shift.id, at, input.refundMethod ?? "tunai", -diff, shift.cashier, `Pengembalian ${label.toLowerCase()}`],
    });
  }
  if (customer && input.rememberPrices) {
    for (const p of priced) if (p.type === "manual") stmts.push(customerPriceStmt(customer.id, p.line.unit.id, p.price, at));
  }
  stmts.push(
    auditLogStmt({
      action: "sale_edit",
      entityType: "sale",
      entityId: saleId,
      summary: `Revisi ${sale.invoice_no} ke-${rev}: Rp${sale.total.toLocaleString("id-ID")} → Rp${total.toLocaleString("id-ID")} (${input.reason.trim()})`,
      detail: { saleId, invoiceNo: sale.invoice_no, revision: rev, oldTotal: sale.total, newTotal: total, diff, reason: input.reason.trim() },
      at,
    }),
  );
  await db().batch(stmts);
  return { diff, payNow, balance: Math.max(0, balance), refund: Math.max(0, -diff), revision: rev };
}

export async function saleRevisions(saleId: string) {
  return db().select<SaleRevision>("SELECT * FROM sale_revisions WHERE sale_id = ? ORDER BY revision DESC", [saleId]);
}
