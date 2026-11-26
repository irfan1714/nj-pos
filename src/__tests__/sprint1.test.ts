import { beforeEach, describe, expect, it } from "vitest";
import { createSqlJsDb, setDb } from "../db/driver";
import { MIGRATIONS, migrate } from "../db/migrations";
import { seedDemo } from "../db/seed";
import { listProducts } from "../services/products";
import { getCustomerPrices, listCustomers, saveCustomer, saveCustomerPrices } from "../services/customers";
import { checkout, getSale, listSales, voidSale } from "../services/sales";
import { customerPayments, openInvoices, payReceivable, receivablesSummary, voidPayment } from "../services/receivables";
import { openShift, shiftSummary, closeShift } from "../services/shifts";
import { salesReport, totalReceivable } from "../services/reports";
import { verifyLedger } from "../services/stock";
import { terbilang } from "../lib/format";
import { unitDiscount } from "../services/pricing";
import { nowLocal, todayLocal } from "../lib/time";
import type { CartLine, ProductWithUnits } from "../services/types";

const line = (product: ProductWithUnits, unitName: string, qty: number, manualPrice: number | null = null): CartLine => ({
  key: Math.random().toString(),
  product,
  unit: product.units.find((u) => u.name === unitName)!,
  qty,
  manualPrice,
});
const byName = async (name: string) => (await listProducts({ search: name }))[0];

let toko: number;

beforeEach(async () => {
  const d = await createSqlJsDb({ persist: false });
  setDb(d);
  await migrate(d);
  await seedDemo(false);
  toko = await saveCustomer({ name: "Toko Uji", phone: "0811", address: "Jl. Uji 1\nBlok A", note: "", active: true });
});

describe("migrasi", () => {
  it("database versi 1 berisi transaksi tetap utuh setelah migrasi sprint 1", async () => {
    const d = await createSqlJsDb({ persist: false });
    setDb(d);
    await d.execute("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT, applied_at TEXT NOT NULL)");
    const v1 = MIGRATIONS.find((m) => m.version === 1)!;
    await d.batch([...v1.sql.map((sql) => ({ sql })), { sql: "INSERT INTO schema_migrations VALUES (1, 'v1', ?)", params: [nowLocal()] }]);
    const at = nowLocal();
    await d.batch([
      { sql: "INSERT INTO products(name, base_unit, created_at, updated_at) VALUES ('Lama', 'pcs', ?, ?)", params: [at, at] },
      { sql: "INSERT INTO product_units(product_id, name, factor, price_retail, price_wholesale, wholesale_min_qty) VALUES (1, 'pcs', 1, 5000, 4000, 10)" },
      { sql: "INSERT INTO cash_shifts(id, cashier, status, opened_at) VALUES ('sh', 'A', 'closed', ?)", params: [at] },
      {
        sql: `INSERT INTO sales(id, invoice_no, shift_id, channel, created_at, subtotal, total, payment_method, paid)
              VALUES ('s1', 'NJ-1', 'sh', 'grosir', ?, 5000, 5000, 'tunai', 5000)`,
        params: [at],
      },
      { sql: "INSERT INTO sale_items(id, sale_id, product_id, unit_id, product_name, unit_name, qty, factor, qty_base, price_type, unit_price, line_total) VALUES ('i1', 's1', 1, 1, 'Lama', 'pcs', 1, 1, 1, 'grosir', 5000, 5000)" },
    ]);
    await migrate(d);
    const s = (await getSale("s1"))!;
    expect(s.sale.fulfillment).toBe("toko");
    expect(s.sale.balance).toBe(0);
    expect(s.items).toHaveLength(1);
    const [u] = await d.select<Record<string, unknown>>("SELECT * FROM product_units");
    expect(u).not.toHaveProperty("price_wholesale");
  });
});

describe("pelanggan & harga khusus", () => {
  it("nama pelanggan tidak boleh dobel", async () => {
    await expect(saveCustomer({ name: "toko uji", phone: "", address: "", note: "", active: true })).rejects.toThrow(/sudah ada/);
  });

  it("checkout pelanggan memakai harga khusus, pembeli umum memakai harga umum", async () => {
    await openShift("Irfan", 0);
    const saus = await byName("Saus Sambal");
    const botol = saus.units.find((u) => u.name === "botol")!;
    await saveCustomerPrices(toko, [{ unitId: botol.id, price: 13000 }]);

    const umum = (await getSale(await checkout({ lines: [line(saus, "botol", 2)], discount: 0, paymentMethod: "qris", paid: 0 })))!;
    expect(umum.sale.total).toBe(30000);
    expect(umum.sale.channel).toBe("retail");

    const pel = (await getSale(await checkout({ lines: [line(saus, "botol", 2), line(saus, "dus isi 12", 1)], discount: 0, paymentMethod: "qris", paid: 0, customerId: toko })))!;
    expect(pel.items.map((i) => [i.price_type, i.unit_price])).toEqual([["grosir", 13000], ["retail", 168000]]);
    expect(pel.sale.channel).toBe("grosir");
    expect(pel.sale.customer_name).toBe("Toko Uji");
  });

  it("harga manual bisa diingat sebagai harga khusus pelanggan", async () => {
    await openShift("Irfan", 0);
    const saus = await byName("Saus Sambal");
    await checkout({ lines: [line(saus, "dus isi 12", 1, 150000)], discount: 0, paymentMethod: "transfer", paid: 0, customerId: toko, rememberPrices: true });
    const prices = await getCustomerPrices(toko);
    expect(prices.get(saus.units.find((u) => u.name === "dus isi 12")!.id)).toBe(150000);
    const [row] = (await listCustomers({ search: "Toko Uji" }));
    expect(row.price_count).toBe(1);
  });

  it("hapus harga khusus (null) kembali ke harga umum", async () => {
    const saus = await byName("Saus Sambal");
    const botol = saus.units.find((u) => u.name === "botol")!;
    await saveCustomerPrices(toko, [{ unitId: botol.id, price: 13000 }]);
    await saveCustomerPrices(toko, [{ unitId: botol.id, price: null }]);
    expect((await getCustomerPrices(toko)).size).toBe(0);
  });
});

describe("tempo, piutang & pengiriman", () => {
  it("tempo dan kirim wajib pelanggan terdaftar", async () => {
    await openShift("Irfan", 0);
    const saus = await byName("Saus Sambal");
    const base = { lines: [line(saus, "botol", 1)], discount: 0, paymentMethod: "tunai" as const, paid: 0 };
    await expect(checkout({ ...base, credit: true })).rejects.toThrow(/pelanggan/);
    await expect(checkout({ ...base, paid: 20000, fulfillment: "kirim" })).rejects.toThrow(/pelanggan/);
  });

  it("bayar sebagian jadi piutang; kirim menyalin alamat pelanggan", async () => {
    await openShift("Irfan", 0);
    const saus = await byName("Saus Sambal");
    const id = await checkout({
      lines: [line(saus, "dus isi 12", 1)], discount: 0, paymentMethod: "tunai", paid: 50000,
      customerId: toko, credit: true, fulfillment: "kirim", dueDate: "2030-01-31",
    });
    const s = (await getSale(id))!;
    expect(s.sale.balance).toBe(118000);
    expect(s.sale.change_amount).toBe(0);
    expect(s.sale.ship_address).toBe("Jl. Uji 1\nBlok A");
    expect(s.sale.due_date).toBe("2030-01-31");
    expect(await totalReceivable()).toBe(118000);
    expect((await listSales({ from: todayLocal(), to: todayLocal(), status: "unpaid" })).map((r) => r.id)).toEqual([id]);
  });

  it("tempo non-tunai dicatat sesuai nominal, lunas tidak menyimpan jatuh tempo", async () => {
    await openShift("Irfan", 0);
    const saus = await byName("Saus Sambal");
    const a = (await getSale(await checkout({ lines: [line(saus, "botol", 2)], discount: 0, paymentMethod: "transfer", paid: 10000, customerId: toko, credit: true })))!;
    expect(a.sale.paid).toBe(10000);
    expect(a.sale.balance).toBe(20000);
    const b = (await getSale(await checkout({ lines: [line(saus, "botol", 1)], discount: 0, paymentMethod: "transfer", paid: 99999, customerId: toko, credit: true, dueDate: "2030-01-01" })))!;
    expect(b.sale.balance).toBe(0);
    expect(b.sale.due_date).toBeNull();
  });

  it("pembayaran piutang melunasi nota terlama dulu dan tidak boleh lebih", async () => {
    const shiftId = await openShift("Irfan", 100000);
    const saus = await byName("Saus Sambal");
    const n1 = await checkout({ lines: [line(saus, "botol", 2)], discount: 0, paymentMethod: "tunai", paid: 0, customerId: toko, credit: true });
    const n2 = await checkout({ lines: [line(saus, "botol", 3)], discount: 0, paymentMethod: "tunai", paid: 0, customerId: toko, credit: true });
    await expect(payReceivable({ customerId: toko, amount: 80000, method: "tunai" })).rejects.toThrow(/melebihi/);

    const alloc = await payReceivable({ customerId: toko, amount: 40000, method: "tunai" });
    expect(alloc.map((a) => [a.saleId, a.amount])).toEqual([[n1, 30000], [n2, 10000]]);
    expect((await openInvoices(toko)).map((o) => [o.id, o.balance])).toEqual([[n2, 35000]]);
    const [rec] = await receivablesSummary();
    expect(rec).toMatchObject({ customer_id: toko, invoices: 1, outstanding: 35000 });

    // Uang laci: hanya yang benar-benar diterima.
    const sum = await shiftSummary(shiftId);
    expect(sum.total).toBe(75000);
    expect(sum.newCredit).toBe(75000);
    expect(sum.receivablePaid).toBe(40000);
    expect(sum.expectedCash).toBe(140000);
    expect((await closeShift(shiftId, 140000, "")).diff).toBe(0);
  });

  it("pembayaran bisa untuk satu nota tertentu dan bisa dibatalkan", async () => {
    await openShift("Irfan", 0);
    const saus = await byName("Saus Sambal");
    await checkout({ lines: [line(saus, "botol", 2)], discount: 0, paymentMethod: "tunai", paid: 0, customerId: toko, credit: true });
    const n2 = await checkout({ lines: [line(saus, "botol", 1)], discount: 0, paymentMethod: "tunai", paid: 0, customerId: toko, credit: true });
    await payReceivable({ customerId: toko, amount: 15000, method: "qris", saleId: n2 });
    expect((await getSale(n2))!.sale.balance).toBe(0);

    // Nota yang sudah dicicil tidak bisa di-void sebelum pembayarannya dibatalkan.
    await expect(voidSale(n2, "salah")).rejects.toThrow(/pembayaran/);
    const [pay] = await customerPayments(toko);
    await voidPayment(pay.id, "salah catat");
    expect((await getSale(n2))!.sale.balance).toBe(15000);
    await voidSale(n2, "salah");
    expect(await verifyLedger()).toEqual([]);
  });

  it("bayar tunai tanpa shift ditolak, transfer boleh", async () => {
    await openShift("Irfan", 0);
    const saus = await byName("Saus Sambal");
    await checkout({ lines: [line(saus, "botol", 1)], discount: 0, paymentMethod: "tunai", paid: 0, customerId: toko, credit: true });
    const sid = (await listSales({ from: todayLocal(), to: todayLocal() }))[0].shift_id!;
    await closeShift(sid, 0, "");
    await expect(payReceivable({ customerId: toko, amount: 5000, method: "tunai" })).rejects.toThrow(/shift/);
    await payReceivable({ customerId: toko, amount: 5000, method: "transfer" });
    expect((await openInvoices(toko))[0].balance).toBe(10000);
  });

  it("laporan memisahkan omzet, piutang baru, dan uang masuk", async () => {
    await openShift("Irfan", 0);
    const saus = await byName("Saus Sambal");
    await checkout({ lines: [line(saus, "botol", 2)], discount: 0, paymentMethod: "tunai", paid: 30000 });
    await checkout({ lines: [line(saus, "botol", 4)], discount: 0, paymentMethod: "tunai", paid: 0, customerId: toko, credit: true, fulfillment: "kirim" });
    await payReceivable({ customerId: toko, amount: 20000, method: "transfer" });
    const r = await salesReport(todayLocal(), todayLocal());
    expect(r.totals.omzet).toBe(90000);
    expect(r.totals.credit).toBe(60000);
    expect(Object.fromEntries(r.byMethod.map((m) => [m.payment_method, m.omzet]))).toEqual({ tunai: 30000, transfer: 20000 });
    expect(Object.fromEntries(r.byFulfillment.map((m) => [m.fulfillment, m.omzet]))).toEqual({ toko: 30000, kirim: 60000 });
    expect(r.topCustomers[0]).toMatchObject({ name: "Toko Uji", omzet: 60000 });
  });

  it("seed demo dengan pelanggan & tempo tetap konsisten", async () => {
    const d = await createSqlJsDb({ persist: false });
    setDb(d);
    await migrate(d);
    await seedDemo(true);
    expect(await verifyLedger()).toEqual([]);
    expect((await listCustomers()).length).toBe(3);
    for (const r of await receivablesSummary()) expect(r.outstanding).toBeGreaterThan(0);
  });
});

describe("keterangan nota", () => {
  it("tersimpan di nota dan bisa dicari di riwayat", async () => {
    await openShift("Irfan", 0);
    const saus = await byName("Saus Sambal");
    const a = await checkout({ lines: [line(saus, "botol", 1)], discount: 0, paymentMethod: "qris", paid: 0, note: "  Diambil sore  " });
    await checkout({ lines: [line(saus, "botol", 1)], discount: 0, paymentMethod: "qris", paid: 0 });
    expect((await getSale(a))!.sale.note).toBe("Diambil sore");
    const hits = await listSales({ from: todayLocal(), to: todayLocal(), search: "ambil" });
    expect(hits.map((h) => h.id)).toEqual([a]);
  });
});

describe("diskon per barang", () => {
  it("persen dan rupiah saling menerjemahkan, tidak melebihi harga", () => {
    expect(unitDiscount(10000, { discountPct: 10 })).toEqual({ rp: 1000, pct: 10 });
    expect(unitDiscount(10000, { discount: 1000 })).toEqual({ rp: 1000, pct: 10 });
    expect(unitDiscount(15000, { discount: 1000 })).toEqual({ rp: 1000, pct: 6.67 });
    expect(unitDiscount(9000, { discount: 20000 })).toEqual({ rp: 9000, pct: 100 });
    expect(unitDiscount(9000, { discountPct: 150 })).toEqual({ rp: 9000, pct: 100 });
    // Rupiah yang terakhir diisi jadi patokan kalau dua-duanya ada.
    expect(unitDiscount(10000, { discountPct: 50, discount: 1000 })).toEqual({ rp: 1000, pct: 10 });
  });

  it("diskon per satuan dikali qty; checkout menyimpan potongan baris", async () => {
    await openShift("Irfan", 0);
    const saus = await byName("Saus Sambal");
    const id = await checkout({
      lines: [{ ...line(saus, "botol", 4), discountPct: 10 }, { ...line(saus, "dus isi 12", 1), discount: 8000 }],
      discount: 500,
      paymentMethod: "qris",
      paid: 0,
    });
    const s = (await getSale(id))!;
    // botol: 15.000 − 10% = 1.500/botol × 4 = 6.000 → 54.000. dus: 168.000 − 8.000 = 160.000.
    expect(s.items.map((i) => [i.discount, i.discount_pct, i.line_total])).toEqual([[6000, 10, 54000], [8000, 4.76, 160000]]);
    expect(s.sale.subtotal).toBe(214000);
    expect(s.sale.total).toBe(213500);
    const r = await salesReport(todayLocal(), todayLocal());
    expect(r.topProducts[0].omzet).toBe(214000);
  });
});

describe("terbilang", () => {
  it("mengeja rupiah dalam bahasa Indonesia", () => {
    expect(terbilang(0)).toBe("Nol rupiah");
    expect(terbilang(11)).toBe("Sebelas rupiah");
    expect(terbilang(115)).toBe("Seratus lima belas rupiah");
    expect(terbilang(1500)).toBe("Seribu lima ratus rupiah");
    expect(terbilang(168000)).toBe("Seratus enam puluh delapan ribu rupiah");
    expect(terbilang(2_050_001)).toBe("Dua juta lima puluh ribu satu rupiah");
    expect(terbilang(1_000_000_000)).toBe("Satu miliar rupiah");
  });
});
