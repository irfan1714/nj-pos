import { db } from "../db/driver";
import { newId } from "../lib/id";
import { nowLocal } from "../lib/time";
import { getCustomer, getCustomerPrices } from "./customers";
import { getProduct } from "./products";
import { checkoutTotals } from "./sales";
import { currentShift } from "./shifts";
import type { CartLine, Customer, Fulfillment } from "./types";

/**
 * Nota ditahan: keranjang yang disimpan dulu (pembeli belum jadi bayar, ambil barang lain, dll).
 * Bukan transaksi: tidak memotong stok dan tidak masuk laporan. Tersimpan di database supaya
 * tidak hilang saat aplikasi ditutup, dan tampil di Riwayat dengan status "Ditahan".
 */

export interface HeldCart {
  id: string;
  created_at: string;
  cashier: string | null;
  customer_id: number | null;
  customer_name: string | null;
  fulfillment: Fulfillment;
  ship_address: string | null;
  discount: number;
  note: string | null;
  total: number;
  item_count: number;
}

/** Yang disimpan per baris: cukup referensi + isian kasir. Data produk diambil ulang saat dilanjutkan. */
interface StoredLine {
  productId: number;
  unitId: number;
  qty: number;
  manualPrice: number | null;
  discountPct?: number;
  discount?: number;
}

export interface HoldInput {
  lines: CartLine[];
  customerId?: number | null;
  fulfillment?: Fulfillment;
  shipAddress?: string;
  discount: number;
  note?: string;
}

export async function holdCart(input: HoldInput): Promise<string> {
  if (input.lines.length === 0) throw new Error("Keranjang masih kosong");
  const customer = input.customerId ? await getCustomer(input.customerId) : undefined;
  const prices = await getCustomerPrices(customer?.id);
  const { total } = checkoutTotals({ lines: input.lines, discount: input.discount, prices });
  const stored: StoredLine[] = input.lines.map((l) => ({
    productId: l.product.id,
    unitId: l.unit.id,
    qty: l.qty,
    manualPrice: l.manualPrice,
    discountPct: l.discountPct,
    discount: l.discount,
  }));
  const id = newId();
  const shift = await currentShift();
  await db().execute(
    `INSERT INTO held_carts(id, created_at, cashier, customer_id, customer_name, fulfillment, ship_address, discount, note, total, item_count, lines_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, nowLocal(), shift?.cashier ?? null, customer?.id ?? null, customer?.name ?? null, input.fulfillment ?? "toko",
      input.fulfillment === "kirim" ? input.shipAddress?.trim() || null : null, Math.max(0, Math.round(input.discount)),
      input.note?.trim() || null, total, input.lines.length, JSON.stringify(stored)],
  );
  return id;
}

export async function listHeld(opts: { from?: string; to?: string; search?: string } = {}) {
  const where: string[] = [];
  const params: string[] = [];
  if (opts.from && opts.to) {
    where.push("substr(created_at, 1, 10) BETWEEN ? AND ?");
    params.push(opts.from, opts.to);
  }
  if (opts.search?.trim()) {
    const q = `%${opts.search.trim()}%`;
    where.push("(customer_name LIKE ? OR note LIKE ?)");
    params.push(q, q);
  }
  return db().select<HeldCart>(
    `SELECT id, created_at, cashier, customer_id, customer_name, fulfillment, ship_address, discount, note, total, item_count
     FROM held_carts ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at DESC`,
    params,
  );
}

/**
 * Ambil nota ditahan untuk dilanjutkan di kasir, lalu hapus dari daftar ditahan.
 * Barang yang sudah dihapus/nonaktif dilewati dan dilaporkan lewat `skipped`.
 */
export async function takeHeld(id: string) {
  const [h] = await db().select<HeldCart & { lines_json: string }>("SELECT * FROM held_carts WHERE id = ?", [id]);
  if (!h) throw new Error("Nota ditahan tidak ditemukan (mungkin sudah dilanjutkan)");
  const lines: CartLine[] = [];
  const skipped: string[] = [];
  for (const s of JSON.parse(h.lines_json) as StoredLine[]) {
    const product = await getProduct(s.productId);
    const unit = product?.active ? product.units.find((u) => u.id === s.unitId) : undefined;
    if (!product || !unit) {
      skipped.push(product?.name ?? `produk #${s.productId}`);
      continue;
    }
    lines.push({ key: newId(), product, unit, qty: s.qty, manualPrice: s.manualPrice, discountPct: s.discountPct, discount: s.discount });
  }
  const customer: Customer | null = h.customer_id ? (await getCustomer(h.customer_id)) ?? null : null;
  await db().execute("DELETE FROM held_carts WHERE id = ?", [id]);
  return { held: h as HeldCart, lines, customer, skipped };
}

/** Buang nota ditahan yang tidak jadi (bukan transaksi, jadi boleh dihapus). */
export async function deleteHeld(id: string) {
  await db().execute("DELETE FROM held_carts WHERE id = ?", [id]);
}
