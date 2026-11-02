import { db } from "../db/driver";

export interface DailyRow {
  day: string;
  n: number;
  omzet: number;
  hpp: number;
}

export async function salesReport(from: string, to: string) {
  const range = [from, to];
  const [totals] = await db().select<{ n: number; omzet: number; hpp: number; discount: number; voids: number }>(
    `SELECT
       SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) AS n,
       COALESCE(SUM(CASE WHEN status = 'paid' THEN total END), 0) AS omzet,
       COALESCE(SUM(CASE WHEN status = 'paid' THEN cost_total END), 0) AS hpp,
       COALESCE(SUM(CASE WHEN status = 'paid' THEN discount END), 0) AS discount,
       SUM(CASE WHEN status = 'void' THEN 1 ELSE 0 END) AS voids
     FROM sales WHERE substr(created_at, 1, 10) BETWEEN ? AND ?`,
    range,
  );
  const daily = await db().select<DailyRow>(
    `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n, SUM(total) AS omzet, SUM(cost_total) AS hpp
     FROM sales WHERE status = 'paid' AND substr(created_at, 1, 10) BETWEEN ? AND ?
     GROUP BY day ORDER BY day`,
    range,
  );
  const byChannel = await db().select<{ channel: string; n: number; omzet: number }>(
    `SELECT channel, COUNT(*) AS n, SUM(total) AS omzet FROM sales
     WHERE status = 'paid' AND substr(created_at, 1, 10) BETWEEN ? AND ? GROUP BY channel`,
    range,
  );
  const byMethod = await db().select<{ payment_method: string; n: number; omzet: number }>(
    `SELECT payment_method, COUNT(*) AS n, SUM(total) AS omzet FROM sales
     WHERE status = 'paid' AND substr(created_at, 1, 10) BETWEEN ? AND ? GROUP BY payment_method`,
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
  return {
    totals: {
      n: totals?.n ?? 0,
      omzet: totals?.omzet ?? 0,
      hpp: totals?.hpp ?? 0,
      discount: totals?.discount ?? 0,
      voids: totals?.voids ?? 0,
      laba: (totals?.omzet ?? 0) - (totals?.hpp ?? 0),
    },
    daily,
    byChannel,
    byMethod,
    topProducts,
  };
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
