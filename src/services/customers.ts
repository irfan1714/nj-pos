import { db, type Stmt } from "../db/driver";
import { nowLocal } from "../lib/time";
import { auditLogStmt } from "./audit";
import type { PriceMap } from "./pricing";
import { assertPermission } from "./session";
import type { Customer } from "./types";

/**
 * Sisa piutang per nota (dipakai ulang di beberapa query). Minus = lebih bayar.
 * Pengembalian uang (refund) menambah sisa karena uangnya keluar lagi; retur barang mengurangi tagihan.
 */
export const SALE_BALANCE_SQL = `(s.total - (s.paid - s.change_amount)
  - COALESCE((SELECT SUM(p.amount) FROM sale_payments p WHERE p.sale_id = s.id AND p.status = 'ok'), 0)
  + COALESCE((SELECT SUM(r.amount) FROM sale_refunds r WHERE r.sale_id = s.id), 0)
  - COALESCE((SELECT SUM(rt.total) FROM sale_returns rt WHERE rt.sale_id = s.id), 0))`;

export type CustomerRow = Customer & { outstanding: number; price_count: number };

export async function listCustomers(opts: { search?: string; includeInactive?: boolean } = {}) {
  const where: string[] = [];
  const params: string[] = [];
  if (!opts.includeInactive) where.push("c.active = 1");
  if (opts.search?.trim()) {
    const q = `%${opts.search.trim()}%`;
    where.push("(c.name LIKE ? OR c.phone LIKE ? OR c.address LIKE ?)");
    params.push(q, q, q);
  }
  return db().select<CustomerRow>(
    `SELECT c.*,
       COALESCE((SELECT SUM(${SALE_BALANCE_SQL}) FROM sales s WHERE s.customer_id = c.id AND s.status = 'paid'), 0) AS outstanding,
       (SELECT COUNT(*) FROM customer_prices cp WHERE cp.customer_id = c.id) AS price_count
     FROM customers c ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY c.name COLLATE NOCASE`,
    params,
  );
}

export async function getCustomer(id: number) {
  const [c] = await db().select<Customer>("SELECT * FROM customers WHERE id = ?", [id]);
  return c;
}

export interface CustomerInput {
  id?: number;
  name: string;
  phone: string;
  address: string;
  note: string;
  active: boolean;
}

export async function saveCustomer(c: CustomerInput): Promise<number> {
  assertPermission("customer:manage", "Role Anda tidak diizinkan mengubah data pelanggan");
  const name = c.name.trim();
  if (!name) throw new Error("Nama pelanggan wajib diisi");
  const [dup] = await db().select<{ id: number }>(
    "SELECT id FROM customers WHERE name = ? COLLATE NOCASE AND id <> ? LIMIT 1",
    [name, c.id ?? -1],
  );
  if (dup) throw new Error(`Pelanggan "${name}" sudah ada`);
  const now = nowLocal();
  const vals = [name, c.phone.trim() || null, c.address.trim() || null, c.note.trim() || null, c.active ? 1 : 0];
  if (c.id) {
    await db().execute(
      "UPDATE customers SET name = ?, phone = ?, address = ?, note = ?, active = ?, updated_at = ? WHERE id = ?",
      [...vals, now, c.id],
    );
    return c.id;
  }
  await db().batch([
    {
      sql: "INSERT INTO customers(name, phone, address, note, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      params: [...vals, now, now],
    },
  ]);
  const [row] = await db().select<{ id: number }>("SELECT MAX(id) AS id FROM customers");
  return row.id;
}

/** Peta harga khusus pelanggan untuk dipakai `priceCart`. Pelanggan kosong = tanpa harga khusus. */
export async function getCustomerPrices(customerId: number | null | undefined): Promise<PriceMap> {
  if (!customerId) return new Map();
  const rows = await db().select<{ unit_id: number; price: number }>(
    "SELECT unit_id, price FROM customer_prices WHERE customer_id = ?",
    [customerId],
  );
  return new Map(rows.map((r) => [r.unit_id, r.price]));
}

/** Statement upsert/hapus harga khusus. `price = null` → kembali ke harga umum. */
export function customerPriceStmt(customerId: number, unitId: number, price: number | null, at = nowLocal()): Stmt {
  if (price === null) return { sql: "DELETE FROM customer_prices WHERE customer_id = ? AND unit_id = ?", params: [customerId, unitId] };
  if (!Number.isInteger(price) || price < 0) throw new Error("Harga khusus harus rupiah bulat ≥ 0");
  return {
    sql: `INSERT INTO customer_prices(customer_id, unit_id, price, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(customer_id, unit_id) DO UPDATE SET price = excluded.price, updated_at = excluded.updated_at`,
    params: [customerId, unitId, price, at],
  };
}

export async function saveCustomerPrices(customerId: number, entries: { unitId: number; price: number | null }[]) {
  if (entries.length === 0) return;
  assertPermission("price:edit", "Hanya pemilik toko yang dapat mengubah harga khusus pelanggan");
  const customer = await getCustomer(customerId);
  const oldPrices = await getCustomerPrices(customerId);
  const at = nowLocal();
  const changes = entries
    .filter((e) => (oldPrices.get(e.unitId) ?? null) !== e.price)
    .map((e) => ({ unitId: e.unitId, from: oldPrices.get(e.unitId) ?? null, to: e.price }));
  const stmts: Stmt[] = entries.map((e) => customerPriceStmt(customerId, e.unitId, e.price, at));
  if (changes.length > 0) {
    stmts.push(
      auditLogStmt({
        action: "customer_price_change",
        entityType: "customer",
        entityId: customerId,
        summary: `Ubah ${changes.length} harga khusus pelanggan ${customer?.name ?? `#${customerId}`}`,
        detail: { customerId, customerName: customer?.name ?? null, changes },
        at,
      }),
    );
  }
  await db().batch(stmts);
}
