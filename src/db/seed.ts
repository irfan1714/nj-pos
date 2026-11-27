import { db, type Stmt } from "./driver";
import { newId } from "../lib/id";
import { addDays, nowLocal, todayLocal } from "../lib/time";
import { saveProduct, listProducts, type ProductInput } from "../services/products";
import { priceCart } from "../services/pricing";
import { stockMoveStmts } from "../services/stock";
import { getCustomerPrices, saveCustomer, saveCustomerPrices } from "../services/customers";
import { ensureDefaultUsers } from "../services/auth";
import { saveSupplier } from "../services/purchasing";
import type { CartLine, PaymentMethod } from "../services/types";

/** `khusus` = contoh harga khusus untuk pelanggan grosir demo (0 = tidak ada). */
type U = [name: string, factor: number, price: number, khusus: number, unused: number, barcode?: string];
type P = [name: string, category: string, base: string, units: U[], stock: number, costPerBase: number, minStock: number];

/** Data contoh (harga fiktif) bergaya toko bahan pangan mentah. */
const PRODUCTS: P[] = [
  ["Makaroni Spiral Mentah", "Makaroni", "gram", [["kg", 1000, 22000, 19500, 5, "2000000000017"], ["bal 5 kg", 5000, 100000, 95000, 0, "2000000000024"]], 125000, 17.5, 20000],
  ["Makaroni Bantat Mentah", "Makaroni", "gram", [["kg", 1000, 21000, 18500, 5, "2000000000031"], ["bal 5 kg", 5000, 95000, 90000, 0]], 80000, 16.5, 20000],
  ["Bumbu Tabur Balado", "Bumbu Tabur", "gram", [["100 g", 100, 6000, 5000, 10, "2000000000048"], ["kg", 1000, 48000, 42000, 0, "2000000000055"]], 18000, 36, 5000],
  ["Bumbu Tabur Jagung Bakar", "Bumbu Tabur", "gram", [["100 g", 100, 6000, 5000, 10, "2000000000062"], ["kg", 1000, 48000, 42000, 0]], 12500, 35, 5000],
  ["Bumbu Tabur Keju", "Bumbu Tabur", "gram", [["100 g", 100, 7000, 6000, 10, "2000000000079"], ["kg", 1000, 55000, 49000, 0]], 4000, 42, 5000],
  ["Kerupuk Udang Mentah", "Kerupuk", "gram", [["kg", 1000, 28000, 25000, 5, "2000000000086"], ["bal 5 kg", 5000, 132000, 122000, 0]], 60000, 22, 15000],
  ["Kerupuk Bawang Mentah", "Kerupuk", "gram", [["kg", 1000, 18000, 16000, 5, "2000000000093"], ["bal 5 kg", 5000, 85000, 78000, 0]], 45000, 14, 15000],
  ["Mie Lidi Mentah", "Mie & Camilan", "gram", [["pack 250 g", 250, 5500, 5000, 10, "2000000000109"], ["kg", 1000, 20000, 17500, 5, "2000000000116"]], 30000, 15, 10000],
  ["Basreng Mentah", "Mie & Camilan", "gram", [["pack 250 g", 250, 9000, 8000, 10, "2000000000123"], ["kg", 1000, 34000, 30000, 5]], 9000, 27, 5000],
  ["Saus Sambal 1 kg", "Saus", "pcs", [["botol", 1, 15000, 13500, 6, "2000000000130"], ["dus isi 12", 12, 168000, 160000, 0, "2000000000147"]], 64, 12500, 24],
  ["Saus Tomat 1 kg", "Saus", "pcs", [["botol", 1, 14000, 12500, 6, "2000000000154"], ["dus isi 12", 12, 156000, 148000, 0]], 40, 11500, 24],
  ["Selai Strawberry 1 kg", "Selai", "pcs", [["pouch", 1, 32000, 29000, 6, "2000000000161"], ["dus isi 10", 10, 300000, 285000, 0]], 18, 26000, 10],
  ["Selai Nanas 1 kg", "Selai", "pcs", [["pouch", 1, 30000, 27500, 6, "2000000000178"], ["dus isi 10", 10, 285000, 270000, 0]], 7, 24500, 10],
  ["Plastik Klip 1 kg", "Perlengkapan", "pcs", [["pack", 1, 38000, 35000, 5, "2000000000185"]], 25, 31000, 5],
];

export async function seedProducts(boost = 1) {
  for (const [name, category, base, units, stock0, cost, min] of PRODUCTS) {
    // Dua produk sengaja dibiarkan menipis supaya fitur "perlu belanja" terlihat di demo.
    const stock = /Keju|Nanas/.test(name) ? stock0 : stock0 * boost;
    const input: ProductInput = {
      sku: "",
      name,
      categoryName: category,
      base_unit: base,
      min_stock_base: min,
      track_stock: true,
      active: true,
      initial_stock_base: stock,
      initial_cost_per_base: cost,
      units: units.map(([n, factor, price, , , barcode], i) => ({
        name: n,
        factor,
        barcode: barcode ?? "",
        price_retail: price,
        is_default: i === 0,
      })),
    };
    await saveProduct(input);
  }
}

const CUSTOMERS = [
  { name: "Toko Berkah", phone: "0812-3456-7801", address: "Jl. Pasar Baru No. 12\nKel. Sukamaju, Kec. Cibeunying", diskon: 1 },
  { name: "Warung Bu Sri", phone: "0813-2222-1090", address: "Gg. Melati 3 RT 02/RW 05\nDekat masjid Al-Ikhlas", diskon: 0.97 },
  { name: "Toko Makmur", phone: "0857-1111-4433", address: "Ruko Permata Blok C-7\nJl. Raya Timur", diskon: 0.99 },
];

/** Pelanggan contoh + harga khusus (dari kolom `khusus` di atas, sedikit beda per toko). */
export async function seedCustomers() {
  const products = await listProducts();
  for (const c of CUSTOMERS) {
    const id = await saveCustomer({ name: c.name, phone: c.phone, address: c.address, note: "", active: true });
    const entries: { unitId: number; price: number }[] = [];
    for (const [pname, , , units] of PRODUCTS) {
      const p = products.find((x) => x.name === pname);
      for (const [uname, , , khusus] of units) {
        const unit = p?.units.find((u) => u.name === uname);
        if (unit && khusus > 0) entries.push({ unitId: unit.id, price: Math.round((khusus * c.diskon) / 100) * 100 });
      }
    }
    await saveCustomerPrices(id, entries);
  }
}

/** Riwayat transaksi 6 hari ke belakang supaya laporan tidak kosong (hanya untuk demo). */
export async function seedHistory() {
  const products = await listProducts();
  const customers = await db().select<{ id: number; name: string; address: string }>("SELECT id, name, address FROM customers ORDER BY id");
  const priceMaps = new Map(await Promise.all(customers.map(async (c) => [c.id, await getCustomerPrices(c.id)] as const)));
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const pick = <T,>(arr: T[]) => arr[Math.floor(rand() * arr.length)];
  const today = todayLocal();
  const left = new Map(products.map((p) => [p.id, p.stock_base]));

  for (let d = 6; d >= 1; d--) {
    const day = addDays(today, -d);
    const shiftId = newId();
    const stmts: Stmt[] = [];
    let cash = 0;
    const nSales = 6 + Math.floor(rand() * 8);
    for (let k = 0; k < nSales; k++) {
      const customer = customers.length && rand() < 0.3 ? pick(customers) : undefined;
      const grosir = !!customer;
      const lines: CartLine[] = [];
      const nLines = 1 + Math.floor(rand() * 3);
      for (let j = 0; j < nLines; j++) {
        const product = pick(products);
        if (lines.some((l) => l.product.id === product.id)) continue;
        const unit = grosir ? product.units[product.units.length - 1] : product.units[0];
        const qty = grosir ? 1 + Math.floor(rand() * 3) : 1 + Math.floor(rand() * 4);
        const need = qty * unit.factor;
        if ((left.get(product.id) ?? 0) - need < product.min_stock_base * 1.5) continue;
        left.set(product.id, (left.get(product.id) ?? 0) - need);
        lines.push({ key: newId(), product, unit, qty, manualPrice: null });
      }
      if (lines.length === 0) continue;
      const { priced, subtotal } = priceCart(lines, customer ? priceMaps.get(customer.id) : undefined);
      const hh = String(8 + Math.floor((k / nSales) * 10)).padStart(2, "0");
      const mm = String(Math.floor(rand() * 60)).padStart(2, "0");
      const at = `${day} ${hh}:${mm}:00`;
      const method: PaymentMethod = rand() < 0.7 ? "tunai" : rand() < 0.6 ? "qris" : "transfer";
      // Pelanggan grosir: separuh diantar, dan sebagian tempo (belum dibayar).
      const kirim = !!customer && rand() < 0.5;
      const tempo = !!customer && rand() < 0.4;
      const paid = tempo ? 0 : method === "tunai" ? Math.ceil(subtotal / 5000) * 5000 : subtotal;
      if (method === "tunai" && !tempo) cash += subtotal;
      const saleId = newId();
      const inv = `NJ-${day.slice(2).replace(/-/g, "")}-${String(k + 1).padStart(4, "0")}`;
      stmts.push({
        sql: `INSERT INTO sales(id, invoice_no, shift_id, channel, customer_id, customer_name, fulfillment, ship_address, due_date,
                cashier, created_at, subtotal, discount, total, payment_method, paid, change_amount, cost_total, status)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Irfan', ?, ?, 0, ?, ?, ?, ?, ?, 'paid')`,
        params: [saleId, inv, shiftId, grosir ? "grosir" : "retail", customer?.id ?? null, customer?.name ?? null,
          kirim ? "kirim" : "toko", kirim ? customer!.address : null, tempo ? addDays(day, 14) : null,
          at, subtotal, subtotal, tempo ? "transfer" : method, paid, Math.max(0, paid - subtotal), priced.reduce((s, p) => s + p.costTotal, 0)],
      });
      // Sebagian nota tempo lama sudah dicicil lewat transfer.
      if (tempo && d >= 4 && rand() < 0.6) {
        stmts.push({
          sql: `INSERT INTO sale_payments(id, sale_id, customer_id, created_at, method, amount, cashier, note)
                VALUES (?, ?, ?, ?, 'transfer', ?, 'Irfan', 'Cicilan')`,
          params: [newId(), saleId, customer!.id, `${addDays(day, 2)} 10:00:00`, Math.round(subtotal / 2000) * 1000],
        });
      }
      for (const p of priced) {
        stmts.push({
          sql: `INSERT INTO sale_items(id, sale_id, product_id, unit_id, product_name, unit_name, qty, factor, qty_base,
                  price_type, unit_price, line_total, cost_total) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          params: [newId(), saleId, p.line.product.id, p.line.unit.id, p.line.product.name, p.line.unit.name, p.line.qty,
            p.line.unit.factor, p.qtyBase, p.type, p.price, p.lineTotal, p.costTotal],
        });
        stmts.push(...stockMoveStmts({ productId: p.line.product.id, qtyBase: -p.qtyBase, type: "sale", at, refType: "sale", refId: saleId }));
      }
    }
    const opening = 300000;
    await db().batch([
      {
        sql: `INSERT INTO cash_shifts(id, cashier, status, opened_at, opening_cash, closed_at, expected_cash, counted_cash)
              VALUES (?, 'Irfan', 'closed', ?, ?, ?, ?, ?)`,
        params: [shiftId, `${day} 07:55:00`, opening, `${day} 18:10:00`, opening + cash, opening + cash],
      },
      ...stmts,
    ]);
  }
}

export async function isEmpty() {
  const [r] = await db().select<{ n: number }>("SELECT COUNT(*) AS n FROM products");
  return (r?.n ?? 0) === 0;
}

export async function seedDemo(withHistory: boolean) {
  await ensureDefaultUsers({ demoAccounts: true });
  await seedProducts(withHistory ? 3 : 1);
  await seedCustomers();
  await saveSupplier({ name: "PT Sumber Pangan Jaya", phone: "022-7788-1100", address: "Jl. Industri Barat No. 45, Bandung", note: "Supplier makaroni & kerupuk", active: true });
  await saveSupplier({ name: "CV Bumbu Nusantara", phone: "0811-2233-4455", address: "Kawasan Pergudangan Cikarang Blok B3", note: "Bumbu tabur & saus", active: true });
  if (withHistory) {
    await seedHistory();
    // Stok awal dicatat sebelum riwayat penjualan supaya kartu stok urut secara waktu.
    await db().execute("UPDATE stock_movements SET created_at = ? WHERE type = 'initial'", [`${addDays(todayLocal(), -7)} 07:00:00`]);
    // Selaraskan product_batches dengan stok akhir pasca-riwayat demo agar verifyBatches() konsisten.
    const prods = await db().select<{ id: number; stock_base: number; avg_cost: number; created_at: string }>(
      "SELECT id, stock_base, avg_cost, created_at FROM products WHERE track_stock = 1",
    );
    const today = todayLocal();
    const stmts: Stmt[] = [{ sql: "DELETE FROM product_batches" }];
    prods.forEach((p, idx) => {
      if (p.stock_base <= 0) return;
      const exp = idx % 4 === 0 ? addDays(today, 18) : idx % 4 === 1 ? addDays(today, 45) : null;
      const batchNo = exp ? `B-${today.slice(2, 7).replace("-", "")}-${String(idx + 1).padStart(2, "0")}` : "STOK-AWAL";
      stmts.push({
        sql: `INSERT INTO product_batches(id, product_id, batch_no, expiry_date, qty_base, unit_cost, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`,
        params: [newId(), p.id, batchNo, exp, p.stock_base, p.avg_cost, p.created_at],
      });
    });
    await db().batch(stmts);
  }
  return nowLocal();
}
