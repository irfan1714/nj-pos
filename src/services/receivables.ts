import { db, type Stmt } from "../db/driver";
import { newId } from "../lib/id";
import { nowLocal } from "../lib/time";
import { auditLogStmt } from "./audit";
import { SALE_BALANCE_SQL } from "./customers";
import { assertPermission } from "./session";
import { currentShift } from "./shifts";
import type { PaymentMethod, SalePayment } from "./types";

export interface OpenInvoice {
  id: string;
  invoice_no: string;
  created_at: string;
  due_date: string | null;
  fulfillment: string;
  total: number;
  balance: number;
}

/** Nota yang masih punya sisa piutang, terlama dulu. */
export async function openInvoices(customerId: number) {
  return db().select<OpenInvoice>(
    `SELECT * FROM (
       SELECT s.id, s.invoice_no, s.created_at, s.due_date, s.fulfillment, s.total, ${SALE_BALANCE_SQL} AS balance
       FROM sales s WHERE s.customer_id = ? AND s.status = 'paid'
     ) WHERE balance > 0 ORDER BY created_at, invoice_no`,
    [customerId],
  );
}

export interface ReceivableRow {
  customer_id: number;
  name: string;
  phone: string | null;
  invoices: number;
  outstanding: number;
  oldest: string;
  /** Jatuh tempo terdekat di antara nota yang belum lunas (null = tidak ada yang bertanggal). */
  next_due: string | null;
}

/** Rekap piutang per pelanggan (untuk laporan & halaman pelanggan). */
export async function receivablesSummary() {
  return db().select<ReceivableRow>(
    `SELECT c.id AS customer_id, c.name, c.phone, COUNT(*) AS invoices, SUM(x.balance) AS outstanding,
            MIN(x.created_at) AS oldest, MIN(x.due_date) AS next_due
     FROM (SELECT s.customer_id, s.created_at, s.due_date, ${SALE_BALANCE_SQL} AS balance
           FROM sales s WHERE s.status = 'paid' AND s.customer_id IS NOT NULL) x
     JOIN customers c ON c.id = x.customer_id
     WHERE x.balance > 0
     GROUP BY c.id ORDER BY outstanding DESC`,
  );
}

export interface PayInput {
  customerId: number;
  amount: number;
  method: PaymentMethod;
  note?: string;
  /** Bayar nota tertentu saja. Kosong = otomatis lunasi nota terlama dulu. */
  saleId?: string;
}

/**
 * Terima pembayaran piutang. Nominal dibagi ke nota terlama dulu (FIFO), satu baris pembayaran per nota,
 * semuanya dalam satu batch. Bayar tunai wajib ada shift buka supaya masuk hitungan uang laci.
 * Mengembalikan pembagian per nota.
 */
export async function payReceivable(input: PayInput) {
  assertPermission("receivable:pay", "Role Anda tidak diizinkan menerima pembayaran piutang");
  const amount = Math.round(input.amount);
  if (!(amount > 0)) throw new Error("Nominal pembayaran harus lebih dari 0");
  const shift = await currentShift();
  if (input.method === "tunai" && !shift) throw new Error("Buka shift dulu untuk menerima pembayaran tunai");

  let open = await openInvoices(input.customerId);
  if (input.saleId) open = open.filter((o) => o.id === input.saleId);
  const outstanding = open.reduce((s, o) => s + o.balance, 0);
  if (outstanding === 0) throw new Error("Tidak ada piutang yang perlu dibayar");
  if (amount > outstanding) throw new Error(`Nominal melebihi sisa piutang (${outstanding.toLocaleString("id-ID")})`);

  const at = nowLocal();
  const stmts: Stmt[] = [];
  const allocations: { saleId: string; invoiceNo: string; amount: number }[] = [];
  let left = amount;
  for (const o of open) {
    if (left === 0) break;
    const part = Math.min(left, o.balance);
    left -= part;
    allocations.push({ saleId: o.id, invoiceNo: o.invoice_no, amount: part });
    stmts.push({
      sql: `INSERT INTO sale_payments(id, sale_id, customer_id, shift_id, created_at, method, amount, kind, cashier, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'receivable', ?, ?)`,
      params: [newId(), o.id, input.customerId, shift?.id ?? null, at, input.method, part, shift?.cashier ?? null, input.note?.trim() || null],
    });
    // Jika pembayaran ini melunasi pesanan kirim yang sedang berstatus 'terkirim', otomatis maju ke 'lunas'.
    if (part === o.balance) {
      stmts.push({
        sql: "UPDATE delivery_orders SET status = 'lunas', paid_at = ? WHERE sale_id = ? AND status = 'terkirim'",
        params: [at, o.id],
      });
    }
  }
  await db().batch(stmts);
  return allocations;
}

export async function customerPayments(customerId: number, limit = 100) {
  return db().select<SalePayment & { invoice_no: string }>(
    `SELECT p.*, s.invoice_no FROM sale_payments p JOIN sales s ON s.id = p.sale_id
     WHERE p.customer_id = ? AND COALESCE(p.kind, 'receivable') <> 'checkout'
     ORDER BY p.created_at DESC, p.rowid DESC LIMIT ?`,
    [customerId, limit],
  );
}

/** Batalkan pembayaran yang salah input. Sama seperti void nota: hanya di shift yang masih buka. */
export async function voidPayment(id: string, reason: string) {
  assertPermission("receivable:void", "Role Anda tidak diizinkan membatalkan pembayaran");
  if (!reason.trim()) throw new Error("Alasan pembatalan wajib diisi");
  const [p] = await db().select<SalePayment>("SELECT * FROM sale_payments WHERE id = ?", [id]);
  if (!p) throw new Error("Pembayaran tidak ditemukan");
  if (p.status === "void") throw new Error("Pembayaran sudah dibatalkan");
  const shift = await currentShift();
  if (p.shift_id && (!shift || shift.id !== p.shift_id))
    throw new Error("Hanya pembayaran di shift yang sedang buka yang bisa dibatalkan");
  const at = nowLocal();
  await db().batch([
    {
      sql: "UPDATE sale_payments SET status = 'void', void_reason = ?, voided_at = ? WHERE id = ? AND status = 'ok'",
      params: [reason.trim(), at, id],
    },
    auditLogStmt({
      action: "payment_void",
      entityType: "sale_payment",
      entityId: id,
      summary: `Batalkan pembayaran piutang Rp${p.amount.toLocaleString("id-ID")} (${reason.trim()})`,
      detail: { paymentId: id, saleId: p.sale_id, amount: p.amount, method: p.method, reason: reason.trim() },
      at,
    }),
  ]);
}
