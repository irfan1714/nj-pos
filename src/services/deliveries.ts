import { db, type Stmt } from "../db/driver";
import { newId } from "../lib/id";
import { nowLocal } from "../lib/time";
import { batchDeltaStmts } from "./batches";
import { getCustomer, getCustomerPrices, SALE_BALANCE_SQL } from "./customers";
import { checkoutTotals, nextInvoiceNo } from "./sales";
import { getSettings } from "./settings";
import { currentShift } from "./shifts";
import { stockMoveStmts } from "./stock";
import type { CartLine, DeliveryOrder, DeliveryOrderItem, DeliveryStatus, PaymentMethod } from "./types";

export const DELIVERY_STEPS: DeliveryStatus[] = ["draft", "konfirmasi", "siap_kirim", "terkirim", "lunas"];

export const DELIVERY_LABEL: Record<DeliveryStatus, string> = {
  draft: "Draft",
  konfirmasi: "Konfirmasi",
  siap_kirim: "Siap kirim",
  terkirim: "Terkirim",
  lunas: "Lunas",
};

/** Status berikutnya yang sah sesuai urutan. null jika sudah 'lunas'. */
export function nextDeliveryStatus(status: DeliveryStatus): DeliveryStatus | null {
  const idx = DELIVERY_STEPS.indexOf(status);
  return idx >= 0 && idx < DELIVERY_STEPS.length - 1 ? DELIVERY_STEPS[idx + 1] : null;
}

async function nextOrderNo(at = nowLocal()) {
  const ymd = at.slice(2, 10).replace(/-/g, "");
  const prefix = `DO-${ymd}-`;
  const [row] = await db().select<{ last: string | null }>(
    "SELECT MAX(order_no) AS last FROM delivery_orders WHERE order_no LIKE ?",
    [prefix + "%"],
  );
  const n = row?.last ? parseInt(row.last.slice(prefix.length), 10) + 1 : 1;
  return prefix + String(n).padStart(4, "0");
}

export interface CreateDeliveryOrderInput {
  customerId: number;
  lines: CartLine[];
  discount?: number;
  shipAddress?: string;
  driverName?: string;
  vehicleNo?: string;
  dueDate?: string | null;
  dpAmount?: number;
  dpMethod?: PaymentMethod;
  note?: string;
}

/**
 * PB-15: Buat pesanan grosir kirim berstatus 'draft'.
 * Pesanan draft TIDAK memotong stok dan TIDAK membuat nota/piutang sampai status maju ke 'terkirim'.
 */
export async function createDeliveryOrder(input: CreateDeliveryOrderInput): Promise<string> {
  if (input.lines.length === 0) throw new Error("Pesanan masih kosong");
  for (const l of input.lines) {
    if (!(l.qty > 0)) throw new Error(`Qty ${l.product.name} harus lebih dari 0`);
  }
  const customer = await getCustomer(input.customerId);
  if (!customer) throw new Error("Pelanggan wajib dipilih untuk pesanan kirim");

  const prices = await getCustomerPrices(customer.id);
  const { priced, subtotal, discount, total } = checkoutTotals({
    lines: input.lines,
    discount: input.discount ?? 0,
    prices,
  });
  const dp = Math.min(total, Math.max(0, Math.round(input.dpAmount ?? 0)));
  const at = nowLocal();
  const orderId = newId();
  const orderNo = await nextOrderNo(at);

  const stmts: Stmt[] = [
    {
      sql: `INSERT INTO delivery_orders(id, order_no, customer_id, customer_name, ship_address, driver_name, vehicle_no,
              status, created_at, due_date, subtotal, discount, total, dp_amount, dp_method, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        orderId,
        orderNo,
        customer.id,
        customer.name,
        input.shipAddress?.trim() || customer.address || null,
        input.driverName?.trim() || null,
        input.vehicleNo?.trim() || null,
        at,
        input.dueDate || null,
        subtotal,
        discount,
        total,
        dp,
        dp > 0 ? input.dpMethod ?? "transfer" : null,
        input.note?.trim() || null,
      ],
    },
    ...priced.map((p) => ({
      sql: `INSERT INTO delivery_order_items(id, order_id, product_id, unit_id, product_name, unit_name, qty, factor, qty_base,
              price_type, unit_price, discount, discount_pct, line_total)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        newId(),
        orderId,
        p.line.product.id,
        p.line.unit.id,
        p.line.product.name,
        p.line.unit.name,
        p.line.qty,
        p.line.unit.factor,
        p.qtyBase,
        p.type,
        p.price,
        p.discount,
        p.discountPct,
        p.lineTotal,
      ],
    })),
  ];
  await db().batch(stmts);
  return orderId;
}

export async function updateDeliveryMeta(
  orderId: string,
  patch: { shipAddress?: string; driverName?: string; vehicleNo?: string; dueDate?: string | null; note?: string },
) {
  const [order] = await db().select<DeliveryOrder>("SELECT * FROM delivery_orders WHERE id = ?", [orderId]);
  if (!order) throw new Error("Pesanan kirim tidak ditemukan");
  const shipAddress = patch.shipAddress !== undefined ? patch.shipAddress.trim() || null : order.ship_address;
  const driverName = patch.driverName !== undefined ? patch.driverName.trim() || null : order.driver_name;
  const vehicleNo = patch.vehicleNo !== undefined ? patch.vehicleNo.trim() || null : order.vehicle_no;
  const dueDate = patch.dueDate !== undefined ? patch.dueDate || null : order.due_date;
  const note = patch.note !== undefined ? patch.note.trim() || null : order.note;
  const stmts: Stmt[] = [
    {
      sql: "UPDATE delivery_orders SET ship_address = ?, driver_name = ?, vehicle_no = ?, due_date = ?, note = ? WHERE id = ?",
      params: [shipAddress, driverName, vehicleNo, dueDate, note, orderId],
    },
  ];
  if (order.sale_id) {
    stmts.push({
      sql: "UPDATE sales SET ship_address = ?, driver_name = ?, vehicle_no = ?, due_date = ?, note = ? WHERE id = ?",
      params: [shipAddress, driverName, vehicleNo, dueDate, note, order.sale_id],
    });
  }
  await db().batch(stmts);
}

export interface AdvanceDeliveryOptions {
  driverName?: string;
  vehicleNo?: string;
  /** Metode pembayaran pelunasan saat memajukan dari 'terkirim' ke 'lunas' jika masih ada sisa piutang. */
  payMethod?: PaymentMethod;
  payNote?: string;
}

/**
 * Majukan status pesanan grosir kirim SATU langkah sesuai urutan:
 * draft -> konfirmasi -> siap_kirim -> terkirim -> lunas.
 *
 * - Tidak boleh melompat atau mundur.
 * - Setiap tahap mencatat tanggal/waktunya.
 * - Tahap 'terkirim' memotong stok secara atomik dan membuat nota (sales) sehingga sisa yang belum dibayar
 *   otomatis tercatat sebagai piutang pelanggan.
 */
export async function advanceDeliveryStatus(orderId: string, targetStatus: DeliveryStatus, opts: AdvanceDeliveryOptions = {}) {
  const doc = await getDeliveryOrder(orderId);
  if (!doc) throw new Error("Pesanan kirim tidak ditemukan");
  const { order, items } = doc;
  const expected = nextDeliveryStatus(order.status);
  if (!expected) throw new Error("Pesanan sudah lunas");
  if (targetStatus !== expected) {
    throw new Error(
      `Status hanya bisa maju sesuai urutan: dari "${DELIVERY_LABEL[order.status]}" harus ke "${DELIVERY_LABEL[expected]}", bukan "${DELIVERY_LABEL[targetStatus]}"`,
    );
  }

  const at = nowLocal();

  if (targetStatus === "konfirmasi") {
    await db().execute("UPDATE delivery_orders SET status = 'konfirmasi', confirmed_at = ? WHERE id = ? AND status = 'draft'", [at, orderId]);
    return { status: targetStatus, at };
  }

  if (targetStatus === "siap_kirim") {
    const driverName = opts.driverName !== undefined ? opts.driverName.trim() || null : order.driver_name;
    const vehicleNo = opts.vehicleNo !== undefined ? opts.vehicleNo.trim() || null : order.vehicle_no;
    await db().execute(
      "UPDATE delivery_orders SET status = 'siap_kirim', ready_at = ?, driver_name = ?, vehicle_no = ? WHERE id = ? AND status = 'konfirmasi'",
      [at, driverName, vehicleNo, orderId],
    );
    return { status: targetStatus, at };
  }

  if (targetStatus === "terkirim") {
    const shift = await currentShift();
    if (order.dp_amount > 0 && order.dp_method === "tunai" && !shift) {
      throw new Error("Buka shift dulu untuk mencatat DP tunai");
    }
    // Cek stok dan ambil modal rata-rata terkini tiap produk.
    const productIds = [...new Set(items.map((i) => i.product_id))];
    const prodRows = await db().select<{ id: number; name: string; stock_base: number; base_unit: string; avg_cost: number; track_stock: number }>(
      `SELECT id, name, stock_base, base_unit, avg_cost, track_stock FROM products WHERE id IN (${productIds.map(() => "?").join(",")})`,
      productIds,
    );
    const prodMap = new Map(prodRows.map((p) => [p.id, p]));
    const stockDeltas = new Map<number, number>();
    for (const it of items) {
      const p = prodMap.get(it.product_id);
      if (p?.track_stock) stockDeltas.set(it.product_id, (stockDeltas.get(it.product_id) ?? 0) - it.qty_base);
    }
    const settings = await getSettings();
    if (settings.allow_negative_stock !== "1") {
      for (const [pid, delta] of stockDeltas) {
        const p = prodMap.get(pid)!;
        if (p.stock_base + delta < 0) {
          throw new Error(`Stok ${p.name} tidak cukup (sisa ${p.stock_base.toLocaleString("id-ID")} ${p.base_unit})`);
        }
      }
    }

    const saleId = newId();
    const invoiceNo = await nextInvoiceNo(at);
    const driverName = opts.driverName !== undefined ? opts.driverName.trim() || null : order.driver_name;
    const vehicleNo = opts.vehicleNo !== undefined ? opts.vehicleNo.trim() || null : order.vehicle_no;
    const itemCosts = items.map((it) => Math.round(it.qty_base * (prodMap.get(it.product_id)?.avg_cost ?? 0)));
    const costTotal = itemCosts.reduce((s, c) => s + c, 0);
    const paid = Math.min(order.total, Math.max(0, order.dp_amount));
    const balance = order.total - paid;

    const stmts: Stmt[] = [
      {
        sql: `INSERT INTO sales(id, invoice_no, shift_id, channel, customer_id, customer_name, fulfillment, ship_address, due_date,
                driver_name, vehicle_no, cashier, created_at, subtotal, discount, total, payment_method, paid, change_amount, cost_total, status, note)
              VALUES (?, ?, ?, 'grosir', ?, ?, 'kirim', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'paid', ?)`,
        params: [
          saleId,
          invoiceNo,
          shift?.id ?? null,
          order.customer_id,
          order.customer_name,
          order.ship_address,
          balance > 0 ? order.due_date : null,
          driverName,
          vehicleNo,
          shift?.cashier ?? null,
          at,
          order.subtotal,
          order.discount,
          order.total,
          order.dp_method ?? "transfer",
          paid,
          costTotal,
          order.note ? `${order.order_no} · ${order.note}` : order.order_no,
        ],
      },
    ];

    items.forEach((it, idx) => {
      const p = prodMap.get(it.product_id);
      stmts.push({
        sql: `INSERT INTO sale_items(id, sale_id, product_id, unit_id, product_name, unit_name, qty, factor, qty_base,
                price_type, unit_price, discount, discount_pct, line_total, cost_total)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          newId(),
          saleId,
          it.product_id,
          it.unit_id,
          it.product_name,
          it.unit_name,
          it.qty,
          it.factor,
          it.qty_base,
          it.price_type,
          it.unit_price,
          it.discount,
          it.discount_pct,
          it.line_total,
          itemCosts[idx],
        ],
      });
      if (p?.track_stock) {
        stmts.push(
          ...stockMoveStmts({
            productId: it.product_id,
            qtyBase: -it.qty_base,
            type: "sale",
            at,
            refType: "sale",
            refId: saleId,
            note: `Kirim ${order.order_no}`,
          }),
        );
      }
    });

    stmts.push(
      ...(await batchDeltaStmts(stockDeltas, at)),
      {
        sql: `UPDATE delivery_orders SET status = 'terkirim', shipped_at = ?, sale_id = ?, driver_name = ?, vehicle_no = ?
              WHERE id = ? AND status = 'siap_kirim'`,
        params: [at, saleId, driverName, vehicleNo, orderId],
      },
    );

    await db().batch(stmts);
    return { status: targetStatus, at, saleId, invoiceNo, balance };
  }

  // targetStatus === "lunas"
  const stmts: Stmt[] = [];
  if (order.sale_id) {
    const [s] = await db().select<{ balance: number }>(
      `SELECT ${SALE_BALANCE_SQL} AS balance FROM sales s WHERE s.id = ?`,
      [order.sale_id],
    );
    const balance = s?.balance ?? 0;
    if (balance > 0) {
      if (!opts.payMethod) {
        throw new Error(`Masih ada sisa tagihan Rp${balance.toLocaleString("id-ID")}. Pilih metode pelunasan dulu.`);
      }
      const shift = await currentShift();
      if (opts.payMethod === "tunai" && !shift) {
        throw new Error("Buka shift dulu untuk menerima pelunasan tunai");
      }
      stmts.push({
        sql: `INSERT INTO sale_payments(id, sale_id, customer_id, shift_id, created_at, method, amount, kind, cashier, note)
              VALUES (?, ?, ?, ?, ?, ?, ?, 'receivable', ?, ?)`,
        params: [
          newId(),
          order.sale_id,
          order.customer_id,
          shift?.id ?? null,
          at,
          opts.payMethod,
          balance,
          shift?.cashier ?? null,
          opts.payNote?.trim() || `Pelunasan ${order.order_no}`,
        ],
      });
    }
  }
  stmts.push({
    sql: "UPDATE delivery_orders SET status = 'lunas', paid_at = ? WHERE id = ? AND status = 'terkirim'",
    params: [at, orderId],
  });
  await db().batch(stmts);
  return { status: targetStatus, at };
}

export async function listDeliveryOrders(opts: { status?: DeliveryStatus | ""; search?: string } = {}) {
  const where: string[] = [];
  const params: string[] = [];
  if (opts.status) {
    where.push("d.status = ?");
    params.push(opts.status);
  }
  if (opts.search?.trim()) {
    const q = `%${opts.search.trim()}%`;
    where.push("(d.order_no LIKE ? OR d.customer_name LIKE ? OR d.driver_name LIKE ? OR d.note LIKE ?)");
    params.push(q, q, q, q);
  }
  return db().select<DeliveryOrder & { item_count: number }>(
    `SELECT d.*, s.invoice_no,
       CASE WHEN s.id IS NOT NULL THEN ${SALE_BALANCE_SQL} ELSE NULL END AS sale_balance,
       (SELECT COUNT(*) FROM delivery_order_items i WHERE i.order_id = d.id) AS item_count
     FROM delivery_orders d
     LEFT JOIN sales s ON s.id = d.sale_id
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY d.created_at DESC LIMIT 300`,
    params,
  );
}

export async function getDeliveryOrder(orderId: string) {
  const [order] = await db().select<DeliveryOrder>(
    `SELECT d.*, s.invoice_no,
       CASE WHEN s.id IS NOT NULL THEN ${SALE_BALANCE_SQL} ELSE NULL END AS sale_balance
     FROM delivery_orders d
     LEFT JOIN sales s ON s.id = d.sale_id
     WHERE d.id = ?`,
    [orderId],
  );
  if (!order) return undefined;
  const items = await db().select<DeliveryOrderItem>("SELECT * FROM delivery_order_items WHERE order_id = ? ORDER BY rowid", [orderId]);
  const customer = await getCustomer(order.customer_id);
  return { order, items, customer };
}
