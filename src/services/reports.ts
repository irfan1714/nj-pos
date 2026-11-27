import { db } from "../db/driver";
import { SALE_BALANCE_SQL } from "./customers";

export interface DailyRow {
  day: string;
  n: number;
  omzet: number;
  hpp: number;
}

export async function salesReport(from: string, to: string) {
  const range = [from, to];
  const [totals] = await db().select<{ n: number; omzet: number; hpp: number; discount: number; voids: number; credit: number }>(
    `SELECT
       SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) AS n,
       COALESCE(SUM(CASE WHEN status = 'paid' THEN total - (paid - change_amount)
         - COALESCE((SELECT SUM(p.amount) FROM sale_payments p WHERE p.sale_id = sales.id AND p.kind = 'checkout' AND p.status = 'ok'), 0)
       END), 0) AS credit,
       COALESCE(SUM(CASE WHEN status = 'paid' THEN total END), 0) AS omzet,
       COALESCE(SUM(CASE WHEN status = 'paid' THEN cost_total END), 0) AS hpp,
       COALESCE(SUM(CASE WHEN status = 'paid' THEN discount END), 0) AS discount,
       SUM(CASE WHEN status = 'void' THEN 1 ELSE 0 END) AS voids
     FROM sales WHERE substr(created_at, 1, 10) BETWEEN ? AND ?`,
    range,
  );
  const [retTotals] = await db().select<{ n: number; total: number; hpp: number }>(
    `SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS total, COALESCE(SUM(cost_total), 0) AS hpp
     FROM sale_returns WHERE substr(created_at, 1, 10) BETWEEN ? AND ?`,
    range,
  );
  const daily = await db().select<DailyRow>(
    `SELECT day, SUM(n) AS n, SUM(omzet) AS omzet, SUM(hpp) AS hpp FROM (
       SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n, SUM(total) AS omzet, SUM(cost_total) AS hpp
       FROM sales WHERE status = 'paid' AND substr(created_at, 1, 10) BETWEEN ? AND ? GROUP BY day
       UNION ALL
       SELECT substr(created_at, 1, 10) AS day, 0 AS n, -SUM(total) AS omzet, -SUM(cost_total) AS hpp
       FROM sale_returns WHERE substr(created_at, 1, 10) BETWEEN ? AND ? GROUP BY day
     ) GROUP BY day ORDER BY day`,
    [...range, ...range],
  );
  const byChannel = await db().select<{ channel: string; n: number; omzet: number }>(
    `SELECT channel, COUNT(*) AS n, SUM(total) AS omzet FROM sales
     WHERE status = 'paid' AND substr(created_at, 1, 10) BETWEEN ? AND ? GROUP BY channel`,
    range,
  );
  const byFulfillment = await db().select<{ fulfillment: string; n: number; omzet: number }>(
    `SELECT fulfillment, COUNT(*) AS n, SUM(total) AS omzet FROM sales
     WHERE status = 'paid' AND substr(created_at, 1, 10) BETWEEN ? AND ? GROUP BY fulfillment`,
    range,
  );
  // Uang masuk per metode = dibayar saat nota + pembayaran piutang di rentang ini.
  const byMethod = await db().select<{ payment_method: string; n: number; omzet: number }>(
    `SELECT payment_method, SUM(n) AS n, SUM(amount) AS omzet FROM (
       SELECT payment_method, COUNT(*) AS n, SUM(paid - change_amount) AS amount FROM sales
       WHERE status = 'paid' AND paid - change_amount > 0 AND substr(created_at, 1, 10) BETWEEN ? AND ? GROUP BY payment_method
       UNION ALL
       SELECT method, COUNT(*), SUM(amount) FROM sale_payments
       WHERE status = 'ok' AND substr(created_at, 1, 10) BETWEEN ? AND ? GROUP BY method
       UNION ALL
       SELECT method, 0, -SUM(amount) FROM sale_refunds
       WHERE substr(created_at, 1, 10) BETWEEN ? AND ? GROUP BY method
     ) GROUP BY payment_method ORDER BY omzet DESC`,
    [...range, ...range, ...range],
  );
  const topCustomers = await db().select<{ customer_id: number; name: string; n: number; omzet: number }>(
    `SELECT customer_id, MAX(customer_name) AS name, COUNT(*) AS n, SUM(total) AS omzet FROM sales
     WHERE status = 'paid' AND customer_id IS NOT NULL AND substr(created_at, 1, 10) BETWEEN ? AND ?
     GROUP BY customer_id ORDER BY omzet DESC LIMIT 10`,
    range,
  );
  // Omzet per produk sebelum diskon nota; diskon nota dilaporkan terpisah di total.
  const topProducts = await db().select<{ product_id: number; name: string; base_unit: string; qty_base: number; omzet: number; hpp: number }>(
    `SELECT i.product_id, i.product_name AS name, p.base_unit, SUM(i.qty_base) AS qty_base,
            SUM(i.line_total) AS omzet, SUM(i.cost_total) AS hpp
     FROM sale_items i JOIN sales s ON s.id = i.sale_id JOIN products p ON p.id = i.product_id
     WHERE s.status = 'paid' AND substr(s.created_at, 1, 10) BETWEEN ? AND ?
     GROUP BY i.product_id ORDER BY omzet DESC LIMIT 15`,
    range,
  );
  const returnsTotal = retTotals?.total ?? 0;
  const returnsHpp = retTotals?.hpp ?? 0;
  const omzet = (totals?.omzet ?? 0) - returnsTotal;
  const hpp = (totals?.hpp ?? 0) - returnsHpp;
  return {
    totals: {
      n: totals?.n ?? 0,
      omzet,
      hpp,
      discount: totals?.discount ?? 0,
      voids: totals?.voids ?? 0,
      returnsCount: retTotals?.n ?? 0,
      returnsTotal,
      laba: omzet - hpp,
      /** Bagian omzet di rentang ini yang tidak dibayar saat nota dibuat (jadi piutang). */
      credit: totals?.credit ?? 0,
    },
    daily,
    byChannel,
    byFulfillment,
    byMethod,
    topProducts,
    topCustomers,
  };
}

/** Total piutang yang masih berjalan saat ini (semua tanggal). */
export async function totalReceivable() {
  const [r] = await db().select<{ v: number }>(
    `SELECT COALESCE(SUM(b), 0) AS v FROM (SELECT ${SALE_BALANCE_SQL} AS b FROM sales s WHERE s.status = 'paid') WHERE b > 0`,
  );
  return r?.v ?? 0;
}

export async function lowStock() {
  return db().select<{ id: number; name: string; stock_base: number; min_stock_base: number; base_unit: string }>(
    `SELECT id, name, stock_base, min_stock_base, base_unit FROM products
     WHERE active = 1 AND track_stock = 1 AND stock_base <= min_stock_base
     ORDER BY (CAST(stock_base AS REAL) / MAX(min_stock_base, 1))`,
  );
}

export async function stockValue() {
  const [r] = await db().select<{ v: number }>(
    "SELECT COALESCE(SUM(MAX(stock_base, 0) * avg_cost), 0) AS v FROM products WHERE active = 1 AND track_stock = 1",
  );
  return Math.round(r?.v ?? 0);
}
