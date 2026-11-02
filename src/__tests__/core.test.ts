import { beforeEach, describe, expect, it } from "vitest";
import { createSqlJsDb, inlineParams, setDb } from "../db/driver";
import { migrate } from "../db/migrations";
import { seedDemo } from "../db/seed";
import { listProducts, findByBarcode, saveProduct } from "../services/products";
import { resolvePrice } from "../services/pricing";
import { checkout, checkoutTotals, getSale, nextInvoiceNo, voidSale } from "../services/sales";
import { closeShift, openShift, addCashMovement, shiftSummary } from "../services/shifts";
import { adjustStock, stockIn, verifyLedger } from "../services/stock";
import { salesReport } from "../services/reports";
import { saveSettings } from "../services/settings";
import { todayLocal } from "../lib/time";
import type { CartLine, ProductWithUnits } from "../services/types";

const line = (product: ProductWithUnits, unitName: string, qty: number, manualPrice: number | null = null): CartLine => ({
  key: Math.random().toString(),
  product,
  unit: product.units.find((u) => u.name === unitName)!,
  qty,
  manualPrice,
});

const byName = async (name: string) => (await listProducts({ search: name }))[0];

beforeEach(async () => {
  const d = await createSqlJsDb({ persist: false });
  setDb(d);
  await migrate(d);
  await migrate(d); // migrasi harus aman dijalankan ulang
  await seedDemo(false);
});

describe("driver", () => {
  it("inlineParams meng-escape string dan menolak jumlah parameter salah", () => {
    expect(inlineParams("SELECT ?, ?, ?", ["it's", 5, null])).toBe("SELECT 'it''s', 5, NULL");
    expect(inlineParams("SELECT '?' , ?", [1])).toBe("SELECT '?' , 1");
    expect(() => inlineParams("SELECT ?", [])).toThrow();
    expect(() => inlineParams("SELECT 1", [1])).toThrow();
  });
});

describe("harga", () => {
  it("retail, grosir, auto-grosir per qty, dan manual", async () => {
    const mak = await byName("Makaroni Spiral");
    const kg = mak.units.find((u) => u.name === "kg")!;
    expect(resolvePrice(kg, 1, "retail")).toEqual({ price: 22000, type: "retail" });
    expect(resolvePrice(kg, 5, "retail")).toEqual({ price: 19500, type: "grosir" });
    expect(resolvePrice(kg, 1, "grosir")).toEqual({ price: 19500, type: "grosir" });
    expect(resolvePrice(kg, 1, "retail", 20000)).toEqual({ price: 20000, type: "manual" });
  });

  it("qty desimal dikonversi ke satuan dasar", async () => {
    const mak = await byName("Makaroni Spiral");
    const t = checkoutTotals({ lines: [line(mak, "kg", 0.5)], channel: "retail", discount: 0 });
    expect(t.priced[0].qtyBase).toBe(500);
    expect(t.total).toBe(11000);
  });

  it("diskon tidak bisa melebihi subtotal", async () => {
    const mak = await byName("Makaroni Spiral");
    const t = checkoutTotals({ lines: [line(mak, "kg", 1)], channel: "retail", discount: 999999 });
    expect(t.total).toBe(0);
  });
});

describe("penjualan & stok", () => {
  it("wajib buka shift dulu", async () => {
    const mak = await byName("Makaroni Spiral");
    await expect(checkout({ lines: [line(mak, "kg", 1)], channel: "retail", discount: 0, paymentMethod: "tunai", paid: 50000 }))
      .rejects.toThrow(/shift/i);
  });

  it("checkout memotong stok lintas satuan, menyimpan HPP, dan ledger konsisten", async () => {
    await openShift("Irfan", 100000);
    const mak = await byName("Makaroni Spiral");
    const before = mak.stock_base;
    const id = await checkout({
      lines: [line(mak, "kg", 2), line(mak, "bal 5 kg", 1)],
      channel: "retail",
      discount: 1000,
      paymentMethod: "tunai",
      paid: 200000,
    });
    const after = await byName("Makaroni Spiral");
    expect(after.stock_base).toBe(before - 7000);
    const s = (await getSale(id))!;
    expect(s.sale.subtotal).toBe(2 * 22000 + 100000);
    expect(s.sale.total).toBe(143000);
    expect(s.sale.change_amount).toBe(57000);
    expect(s.sale.cost_total).toBe(Math.round(17.5 * 7000));
    expect(s.items).toHaveLength(2);
    expect(await verifyLedger()).toEqual([]);
  });

  it("menolak stok kurang, kecuali stok minus diizinkan", async () => {
    await openShift("Irfan", 0);
    const selai = await byName("Selai Nanas"); // stok 7 pcs
    const input = { lines: [line(selai, "dus isi 10", 1)], channel: "retail" as const, discount: 0, paymentMethod: "qris" as const, paid: 0 };
    await expect(checkout(input)).rejects.toThrow(/tidak cukup/);
    await saveSettings({ allow_negative_stock: "1" });
    await checkout(input);
    expect((await byName("Selai Nanas")).stock_base).toBe(-3);
  });

  it("uang tunai kurang ditolak, non-tunai dianggap pas", async () => {
    await openShift("Irfan", 0);
    const saus = await byName("Saus Sambal");
    await expect(checkout({ lines: [line(saus, "botol", 1)], channel: "retail", discount: 0, paymentMethod: "tunai", paid: 1000 }))
      .rejects.toThrow(/kurang/);
    const id = await checkout({ lines: [line(saus, "botol", 1)], channel: "retail", discount: 0, paymentMethod: "transfer", paid: 0 });
    expect((await getSale(id))!.sale.paid).toBe(15000);
  });

  it("void mengembalikan stok dan tidak bisa dua kali", async () => {
    await openShift("Irfan", 0);
    const saus = await byName("Saus Sambal");
    const id = await checkout({ lines: [line(saus, "dus isi 12", 2)], channel: "grosir", discount: 0, paymentMethod: "tunai", paid: 400000 });
    expect((await byName("Saus Sambal")).stock_base).toBe(64 - 24);
    await voidSale(id, "salah input");
    expect((await byName("Saus Sambal")).stock_base).toBe(64);
    await expect(voidSale(id, "lagi")).rejects.toThrow(/sudah/);
    expect(await verifyLedger()).toEqual([]);
  });

  it("nomor nota urut per hari", async () => {
    await openShift("Irfan", 0);
    const saus = await byName("Saus Sambal");
    const first = await nextInvoiceNo();
    await checkout({ lines: [line(saus, "botol", 1)], channel: "retail", discount: 0, paymentMethod: "qris", paid: 0 });
    const second = await nextInvoiceNo();
    expect(first.endsWith("-0001")).toBe(true);
    expect(second.endsWith("-0002")).toBe(true);
  });
});

describe("stok masuk & opname", () => {
  it("barang masuk menghitung ulang modal rata-rata", async () => {
    const saus = await byName("Saus Sambal"); // 64 pcs @ 12.500
    await stockIn([{ productId: saus.id, qtyBase: 36, costPerBase: 13500 }], "kulakan");
    const after = await byName("Saus Sambal");
    expect(after.stock_base).toBe(100);
    expect(after.avg_cost).toBeCloseTo((64 * 12500 + 36 * 13500) / 100);
  });

  it("opname mencatat selisih", async () => {
    const saus = await byName("Saus Sambal");
    expect(await adjustStock(saus.id, 60, "opname")).toBe(-4);
    expect((await byName("Saus Sambal")).stock_base).toBe(60);
    expect(await verifyLedger()).toEqual([]);
  });
});

describe("shift", () => {
  it("menghitung kas seharusnya dan selisih saat tutup", async () => {
    const shiftId = await openShift("Irfan", 200000);
    const saus = await byName("Saus Sambal");
    await checkout({ lines: [line(saus, "botol", 2)], channel: "retail", discount: 0, paymentMethod: "tunai", paid: 50000 });
    await checkout({ lines: [line(saus, "botol", 1)], channel: "retail", discount: 0, paymentMethod: "qris", paid: 0 });
    await addCashMovement(shiftId, "out", 20000, "beli plastik");
    const sum = await shiftSummary(shiftId);
    expect(sum.expectedCash).toBe(200000 + 30000 - 20000);
    expect(sum.byMethod.qris).toBe(15000);
    const closed = await closeShift(shiftId, 205000, "");
    expect(closed.diff).toBe(-5000);
  });
});

describe("produk & laporan", () => {
  it("cari via barcode, tolak barcode dobel", async () => {
    const hit = await findByBarcode("2000000000147");
    expect(hit?.product.name).toBe("Saus Sambal 1 kg");
    expect(hit?.unit.name).toBe("dus isi 12");
    await expect(
      saveProduct({
        sku: "", name: "Uji", categoryName: "", base_unit: "pcs", min_stock_base: 0, track_stock: true, active: true,
        units: [{ name: "pcs", factor: 1, barcode: "2000000000147", price_retail: 1000, price_wholesale: 0, wholesale_min_qty: 0, is_default: true }],
      }),
    ).rejects.toThrow(/sudah dipakai/);
  });

  it("edit produk: satuan dihapus jadi nonaktif, transaksi lama tetap utuh", async () => {
    await openShift("Irfan", 0);
    const saus = await byName("Saus Sambal");
    const id = await checkout({ lines: [line(saus, "dus isi 12", 1)], channel: "retail", discount: 0, paymentMethod: "qris", paid: 0 });
    const botol = saus.units.find((u) => u.name === "botol")!;
    await saveProduct({
      id: saus.id, sku: "", name: saus.name, categoryName: "Saus", base_unit: "pcs", min_stock_base: 24, track_stock: true, active: true,
      units: [{ id: botol.id, name: "botol", factor: 1, barcode: botol.barcode ?? "", price_retail: 16000, price_wholesale: 14000, wholesale_min_qty: 6, is_default: true }],
    });
    expect((await byName("Saus Sambal")).units.map((u) => u.name)).toEqual(["botol"]);
    expect((await getSale(id))!.items[0].unit_name).toBe("dus isi 12");
  });

  it("laporan menghitung omzet & laba dan mengabaikan void", async () => {
    await openShift("Irfan", 0);
    const saus = await byName("Saus Sambal");
    await checkout({ lines: [line(saus, "botol", 2)], channel: "retail", discount: 0, paymentMethod: "qris", paid: 0 });
    const v = await checkout({ lines: [line(saus, "botol", 1)], channel: "retail", discount: 0, paymentMethod: "qris", paid: 0 });
    await voidSale(v, "batal");
    const r = await salesReport(todayLocal(), todayLocal());
    expect(r.totals.n).toBe(1);
    expect(r.totals.omzet).toBe(30000);
    expect(r.totals.laba).toBe(30000 - 25000);
    expect(r.totals.voids).toBe(1);
  });

  it("seed riwayat demo menghasilkan ledger yang konsisten", async () => {
    const d = await createSqlJsDb({ persist: false });
    setDb(d);
    await migrate(d);
    await seedDemo(true);
    expect(await verifyLedger()).toEqual([]);
    const r = await salesReport("2000-01-01", todayLocal());
    expect(r.totals.n).toBeGreaterThan(20);
  });
});
