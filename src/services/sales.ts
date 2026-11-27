import { db, type Stmt } from "../db/driver";
import { newId } from "../lib/id";
import { nowLocal } from "../lib/time";
import { auditLogStmt } from "./audit";
import { customerPriceStmt, getCustomer, getCustomerPrices, SALE_BALANCE_SQL } from "./customers";
import { NO_PRICES, priceCart, type PriceMap } from "./pricing";
import { assertPermission } from "./session";
import { getSettings } from "./settings";
import { currentShift } from "./shifts";
import { stockMoveStmts } from "./stock";
import { batchDeltaStmts } from "./batches";
import type { CartLine, Customer, Fulfillment, PaymentMethod, Sale, SaleItem, SalePayment, SaleRefund, SaleReturn } from "./types";

export interface PaymentPart {
  method: PaymentMethod;
  amount: number;
}

export interface CheckoutInput {
  lines: CartLine[];
  discount: number;
  paymentMethod: PaymentMethod;
  /** Uang yang diterima sekarang. Tunai boleh lebih (kembalian). */
  paid: number;
  /** Split payment: dua metode atau lebih dalam satu nota. Jika diisi, menggantikan paymentMethod/paid. */
  payments?: PaymentPart[];
  /** Pelanggan terdaftar. Kosong = pembeli umum (harga umum, tidak bisa tempo). */
  customerId?: number | null;
  /** Nama pembeli umum (opsional, hanya untuk catatan). */
  customerName?: string;
  fulfillment?: Fulfillment;
  /** Alamat kirim; kosong = alamat pelanggan. */
  shipAddress?: string;
  driverName?: string;
  vehicleNo?: string;
  /** Tempo / bayar sebagian: sisa tagihan jadi piutang pelanggan. */
  credit?: boolean;
  /** Jatuh tempo (YYYY-MM-DD). Kosong = tidak ditentukan (mis. bayar saat pesanan berikutnya). */
  dueDate?: string | null;
  /** Simpan harga manual di nota ini sebagai harga khusus pelanggan. */
  rememberPrices?: boolean;
  note?: string;
}

/** Hitung ringkasan split payment (gabung per metode, hitung kembalian tunai & sisa piutang). */
export function summarizeSplitPayments(total: number, rawParts: PaymentPart[]) {
  const byMethod = new Map<PaymentMethod, number>();
  for (const p of rawParts) {
    const amt = Math.round(p.amount);
    if (amt < 0) throw new Error("Nominal bayar tidak valid");
    if (amt === 0) continue;
    byMethod.set(p.method, (byMethod.get(p.method) ?? 0) + amt);
  }
  const nonCash = (byMethod.get("qris") ?? 0) + (byMethod.get("transfer") ?? 0);
  const cashTendered = byMethod.get("tunai") ?? 0;
  const remainingForCash = Math.max(0, total - nonCash);
  const cashApplied = Math.min(cashTendered, remainingForCash);
  const change = Math.max(0, cashTendered - remainingForCash);
  const totalApplied = Math.min(total, nonCash) + cashApplied;
  const balance = Math.max(0, total - totalApplied);
  const parts: { method: PaymentMethod; amount: number; tendered: number }[] = [];
  for (const [method, tendered] of byMethod) {
    const amount = method === "tunai" ? cashApplied : tendered;
    if (amount > 0) parts.push({ method, amount, tendered });
  }
  return { parts, nonCash, cashTendered, cashApplied, change, totalApplied, balance };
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

export function checkoutTotals(input: Pick<CheckoutInput, "lines" | "discount"> & { prices?: PriceMap }) {
  const { priced, subtotal } = priceCart(input.lines, input.prices ?? NO_PRICES);
  const discount = Math.min(Math.max(0, Math.round(input.discount)), subtotal);
  return { priced, subtotal, discount, total: subtotal - discount };
}

/**
 * Simpan transaksi penjualan. Semua langkah (header, item, potong stok) jalan dalam satu batch
 * atomik, jadi tidak mungkin ada nota tersimpan tapi stok tidak terpotong (atau sebaliknya).
 */
export async function checkout(input: CheckoutInput): Promise<string> {
  assertPermission("sale:create", "Role Anda tidak diizinkan membuat transaksi penjualan");
  if (input.lines.length === 0) throw new Error("Keranjang masih kosong");
  for (const l of input.lines) {
    if (!(l.qty > 0)) throw new Error(`Qty ${l.product.name} harus lebih dari 0`);
  }
  const shift = await currentShift();
  if (!shift) throw new Error("Buka shift dulu sebelum transaksi");

  let customer: Customer | undefined;
  if (input.customerId) {
    customer = await getCustomer(input.customerId);
    if (!customer) throw new Error("Pelanggan tidak ditemukan");
  }
  const fulfillment: Fulfillment = input.fulfillment ?? "toko";
  if (fulfillment === "kirim" && !customer) throw new Error("Pesanan kirim wajib memilih pelanggan");
  if (input.credit && !customer) throw new Error("Tempo / hutang wajib memilih pelanggan terdaftar");

  const prices = await getCustomerPrices(customer?.id);
  const { priced, subtotal, discount, total } = checkoutTotals({ lines: input.lines, discount: input.discount, prices });

  let primaryMethod: PaymentMethod = input.paymentMethod;
  let paidFinal = 0;
  let change = 0;
  let balance = 0;
  let splitRows: { method: PaymentMethod; amount: number; tendered: number }[] = [];

  if (input.payments && input.payments.length > 0) {
    const split = summarizeSplitPayments(total, input.payments);
    if (split.nonCash > total) throw new Error("Total pembayaran non-tunai melebihi total tagihan");
    if (split.cashTendered > 0 && split.cashApplied === 0)
      throw new Error("Pembayaran non-tunai sudah mencukupi total tagihan");
    if (!input.credit && split.balance > 0) throw new Error("Total pembayaran kurang dari total tagihan");
    if (split.balance > 0 && !customer) throw new Error("Tempo / hutang wajib memilih pelanggan terdaftar");
    balance = split.balance;
    change = split.change;
    if (split.parts.length >= 2) {
      primaryMethod = split.parts[0].method;
      paidFinal = 0;
      splitRows = split.parts;
    } else if (split.parts.length === 1) {
      primaryMethod = split.parts[0].method;
      paidFinal = split.parts[0].tendered;
    } else {
      primaryMethod = input.paymentMethod;
      paidFinal = 0;
    }
  } else {
    const paid = Math.round(input.paid);
    if (paid < 0) throw new Error("Nominal bayar tidak valid");
    const cash = input.paymentMethod === "tunai";
    if (!input.credit && cash && paid < total) throw new Error("Uang bayar kurang");
    // Non-tunai: tanpa tempo dianggap pas; dengan tempo dicatat sesuai nominal (maks. total).
    paidFinal = cash ? paid : input.credit ? Math.min(paid, total) : total;
    change = Math.max(0, paidFinal - total);
    balance = total - (paidFinal - change);
  }

  // Cek stok (gabungkan qty per produk karena satu produk bisa dijual dengan beberapa satuan).
  const settings = await getSettings();
  const stockDeltas = new Map<number, number>();
  for (const p of priced) {
    if (!p.line.product.track_stock) continue;
    stockDeltas.set(p.line.product.id, (stockDeltas.get(p.line.product.id) ?? 0) - p.qtyBase);
  }
  if (settings.allow_negative_stock !== "1" && stockDeltas.size) {
    const ids = [...stockDeltas.keys()];
    const rows = await db().select<{ id: number; name: string; stock_base: number; base_unit: string }>(
      `SELECT id, name, stock_base, base_unit FROM products WHERE id IN (${ids.map(() => "?").join(",")})`,
      ids,
    );
    for (const r of rows) {
      const need = -(stockDeltas.get(r.id) ?? 0);
      if (r.stock_base < need)
        throw new Error(`Stok ${r.name} tidak cukup (sisa ${r.stock_base.toLocaleString("id-ID")} ${r.base_unit})`);
    }
  }

  const at = nowLocal();
  const saleId = newId();
  const invoiceNo = await nextInvoiceNo(at);
  const costTotal = priced.reduce((s, p) => s + p.costTotal, 0);

  const stmts: Stmt[] = [
    {
      sql: `INSERT INTO sales(id, invoice_no, shift_id, channel, customer_id, customer_name, fulfillment, ship_address, due_date,
              driver_name, vehicle_no, cashier, created_at, subtotal, discount, total, payment_method, paid, change_amount, cost_total, status, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'paid', ?)`,
      params: [saleId, invoiceNo, shift.id, customer ? "grosir" : "retail", customer?.id ?? null,
        customer?.name ?? (input.customerName?.trim() || null), fulfillment,
        fulfillment === "kirim" ? input.shipAddress?.trim() || customer?.address || null : null,
        balance > 0 ? input.dueDate || null : null,
        input.driverName?.trim() || null, input.vehicleNo?.trim() || null,
        shift.cashier, at, subtotal, discount, total, primaryMethod, paidFinal, splitRows.length ? 0 : change, costTotal, input.note?.trim() || null],
    },
  ];
  for (const sp of splitRows) {
    stmts.push({
      sql: `INSERT INTO sale_payments(id, sale_id, customer_id, shift_id, created_at, method, amount, tendered, kind, cashier, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'checkout', ?, 'Split payment')`,
      params: [newId(), saleId, customer?.id ?? null, shift.id, at, sp.method, sp.amount, sp.tendered, shift.cashier],
    });
  }
  const manualLines = priced.filter((p) => p.type === "manual");
  if (customer && input.rememberPrices && manualLines.length > 0) {
    assertPermission("price:edit", "Hanya pemilik toko yang dapat menyimpan harga khusus pelanggan");
    for (const p of manualLines) stmts.push(customerPriceStmt(customer.id, p.line.unit.id, p.price, at));
    stmts.push(
      auditLogStmt({
        action: "customer_price_change",
        entityType: "customer",
        entityId: customer.id,
        summary: `Simpan ${manualLines.length} harga khusus pelanggan ${customer.name} dari nota ${invoiceNo}`,
        detail: {
          customerId: customer.id,
          invoiceNo,
          items: manualLines.map((p) => ({ product: p.line.product.name, unit: p.line.unit.name, price: p.price })),
        },
        at,
      }),
    );
  }
  if (manualLines.length > 0) {
    stmts.push(
      auditLogStmt({
        action: "sale_manual_price",
        entityType: "sale",
        entityId: saleId,
        summary: `Ubah harga manual di nota ${invoiceNo}: ${manualLines
          .map((p) => `${p.line.product.name} (${p.line.unit.name}) → Rp${p.price.toLocaleString("id-ID")}`)
          .join(", ")}`,
        detail: {
          saleId,
          invoiceNo,
          items: manualLines.map((p) => ({
            product: p.line.product.name,
            unit: p.line.unit.name,
            defaultPrice: p.line.unit.price_retail,
            manualPrice: p.price,
            qty: p.line.qty,
          })),
        },
        at,
      }),
    );
  }
  for (const p of priced) {
    stmts.push({
      sql: `INSERT INTO sale_items(id, sale_id, product_id, unit_id, product_name, unit_name, qty, factor, qty_base,
              price_type, unit_price, discount, discount_pct, line_total, cost_total)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [newId(), saleId, p.line.product.id, p.line.unit.id, p.line.product.name, p.line.unit.name, p.line.qty,
        p.line.unit.factor, p.qtyBase, p.type, p.price, p.discount, p.discountPct, p.lineTotal, p.costTotal],
    });
    if (p.line.product.track_stock) {
      stmts.push(
        ...stockMoveStmts({ productId: p.line.product.id, qtyBase: -p.qtyBase, type: "sale", at, refType: "sale", refId: saleId }),
      );
    }
  }
  stmts.push(...(await batchDeltaStmts(stockDeltas, at)));
  await db().batch(stmts);
  return saleId;
}

export type SaleWithBalance = Sale & { balance: number; split_methods?: string | null; returned_total?: number };

export async function getSale(id: string) {
  const [sale] = await db().select<SaleWithBalance>(
    `SELECT s.*, ${SALE_BALANCE_SQL} AS balance,
       (SELECT GROUP_CONCAT(p.method, '+') FROM sale_payments p WHERE p.sale_id = s.id AND p.kind = 'checkout' AND p.status = 'ok') AS split_methods,
       COALESCE((SELECT SUM(rt.total) FROM sale_returns rt WHERE rt.sale_id = s.id), 0) AS returned_total
     FROM sales s WHERE s.id = ?`,
    [id],
  );
  if (!sale) return undefined;
  const items = await db().select<SaleItem>("SELECT * FROM sale_items WHERE sale_id = ? ORDER BY rowid", [id]);
  const payments = await db().select<SalePayment>("SELECT * FROM sale_payments WHERE sale_id = ? ORDER BY created_at", [id]);
  const refunds = await db().select<SaleRefund>("SELECT * FROM sale_refunds WHERE sale_id = ? ORDER BY created_at", [id]);
  const returns = await db().select<SaleReturn>("SELECT * FROM sale_returns WHERE sale_id = ? ORDER BY created_at DESC", [id]);
  const customer = sale.customer_id ? await getCustomer(sale.customer_id) : undefined;
  return { sale, items, payments, refunds, returns, customer };
}

export type SaleDoc = NonNullable<Awaited<ReturnType<typeof getSale>>>;

export async function listSales(opts: { from: string; to: string; search?: string; status?: "paid" | "void" | "unpaid" | "" }) {
  const where = ["substr(s.created_at, 1, 10) BETWEEN ? AND ?"];
  const params: (string | number)[] = [opts.from, opts.to];
  if (opts.status === "unpaid") where.push(`s.status = 'paid' AND ${SALE_BALANCE_SQL} > 0`);
  else if (opts.status) {
    where.push("s.status = ?");
    params.push(opts.status);
  }
  if (opts.search?.trim()) {
    const q = `%${opts.search.trim()}%`;
    where.push("(s.invoice_no LIKE ? OR s.customer_name LIKE ? OR s.note LIKE ?)");
    params.push(q, q, q);
  }
  return db().select<SaleWithBalance & { item_count: number }>(
    `SELECT s.*, ${SALE_BALANCE_SQL} AS balance,
       (SELECT GROUP_CONCAT(p.method, '+') FROM sale_payments p WHERE p.sale_id = s.id AND p.kind = 'checkout' AND p.status = 'ok') AS split_methods,
       COALESCE((SELECT SUM(rt.total) FROM sale_returns rt WHERE rt.sale_id = s.id), 0) AS returned_total,
       (SELECT COUNT(*) FROM sale_items i WHERE i.sale_id = s.id) AS item_count
     FROM sales s WHERE ${where.join(" AND ")} ORDER BY s.created_at DESC LIMIT 500`,
    params,
  );
}

/**
 * Batalkan transaksi (void). Stok dikembalikan lewat baris ledger baru, nota tidak dihapus.
 * Hanya transaksi di shift yang masih terbuka (uangnya masih di laci).
 * Pengembalian barang dari transaksi lama menggunakan fitur Retur (`services/returns.ts`).
 */
export async function voidSale(id: string, reason: string) {
  assertPermission("sale:void", "Role Anda tidak diizinkan membatalkan transaksi");
  if (!reason.trim()) throw new Error("Alasan pembatalan wajib diisi");
  const data = await getSale(id);
  if (!data) throw new Error("Transaksi tidak ditemukan");
  if (data.sale.status === "void") throw new Error("Transaksi sudah dibatalkan");
  const shift = await currentShift();
  if (!shift || shift.id !== data.sale.shift_id)
    throw new Error("Hanya transaksi di shift yang sedang buka yang bisa dibatalkan");
  if (data.payments.some((p) => p.status === "ok" && p.kind !== "checkout"))
    throw new Error("Nota ini sudah ada pembayaran piutang. Batalkan pembayarannya dulu.");
  if (data.returns.length) throw new Error("Nota ini sudah ada retur, tidak bisa dibatalkan.");
  if (data.refunds.length) throw new Error("Nota ini sudah ada pengembalian uang dari revisi, tidak bisa dibatalkan.");

  const at = nowLocal();
  const stmts: Stmt[] = [
    {
      sql: "UPDATE sales SET status = 'void', void_reason = ?, voided_at = ? WHERE id = ? AND status = 'paid'",
      params: [reason.trim(), at, id],
    },
    {
      sql: "UPDATE sale_payments SET status = 'void', void_reason = ?, voided_at = ? WHERE sale_id = ? AND kind = 'checkout' AND status = 'ok'",
      params: [reason.trim(), at, id],
    },
  ];
  // Balikkan pergerakan stok bersih nota ini (termasuk koreksi dari revisi), per produk.
  const moves = await db().select<{ product_id: number; qty_base: number }>(
    `SELECT product_id, SUM(qty_base) AS qty_base FROM stock_movements WHERE ref_type = 'sale' AND ref_id = ?
     GROUP BY product_id HAVING SUM(qty_base) <> 0`,
    [id],
  );
  const restoreDeltas = new Map<number, number>();
  for (const m of moves) {
    restoreDeltas.set(m.product_id, -m.qty_base);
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
  stmts.push(...(await batchDeltaStmts(restoreDeltas, at)));
  stmts.push(
    auditLogStmt({
      action: "sale_void",
      entityType: "sale",
      entityId: id,
      summary: `Batalkan nota ${data.sale.invoice_no} senilai Rp${data.sale.total.toLocaleString("id-ID")} (${reason.trim()})`,
      detail: { saleId: id, invoiceNo: data.sale.invoice_no, total: data.sale.total, reason: reason.trim() },
      at,
    }),
  );
  await db().batch(stmts);
}
