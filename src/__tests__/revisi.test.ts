import { beforeEach, describe, expect, it } from "vitest";
import { createSqlJsDb, setDb } from "../db/driver";
import { migrate } from "../db/migrations";
import { seedDemo } from "../db/seed";
import { listProducts } from "../services/products";
import { saveCustomer } from "../services/customers";
import { checkout, getSale, voidSale } from "../services/sales";
import { loadSaleForEdit, previewRevision, reviseSale, saleRevisions } from "../services/revisions";
import { payReceivable } from "../services/receivables";
import { closeShift, openShift, shiftSummary } from "../services/shifts";
import { salesReport } from "../services/reports";
import { saveSettings } from "../services/settings";
import { verifyLedger } from "../services/stock";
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

let shiftId: string;
let toko: number;

beforeEach(async () => {
  const d = await createSqlJsDb({ persist: false });
  setDb(d);
  await migrate(d);
  await seedDemo(false);
  toko = await saveCustomer({ name: "Toko Uji", phone: "", address: "Jl. Uji", note: "", active: true });
  shiftId = await openShift("Irfan", 100000);
});

describe("edit / revisi nota", () => {
  it("muat nota ke keranjang dengan harga, diskon, dan modal lama", async () => {
    const saus = await byName("Saus Sambal");
    const id = await checkout({
      lines: [{ ...line(saus, "botol", 4, 14000), discount: 500 }],
      discount: 1000, paymentMethod: "tunai", paid: 60000, note: "titip",
    });
    const e = await loadSaleForEdit(id);
    expect(e.lines).toHaveLength(1);
    expect(e.lines[0]).toMatchObject({ qty: 4, manualPrice: 14000, discount: 500 });
    expect(e.lines[0].costPerBase).toBeCloseTo(12500);
    expect(e.received).toBe(4 * 13500 - 1000);
  });

  it("tambah qty: stok terpotong selisihnya, kekurangan dibayar, nomor nota tetap, versi lama tersimpan", async () => {
    const saus = await byName("Saus Sambal");
    const id = await checkout({ lines: [line(saus, "botol", 2)], discount: 0, paymentMethod: "tunai", paid: 30000 });
    const before = (await getSale(id))!;

    const p = await previewRevision(id, { lines: [line(saus, "botol", 5)], discount: 0 });
    expect(p).toMatchObject({ oldTotal: 30000, total: 75000, received: 30000, diff: 45000 });

    const r = await reviseSale(id, { lines: [line(saus, "botol", 5)], discount: 0, reason: "pembeli tambah", payNow: { method: "tunai", amount: 45000 } });
    expect(r).toMatchObject({ diff: 45000, payNow: 45000, balance: 0, refund: 0, revision: 1 });
    const after = (await getSale(id))!;
    expect(after.sale.invoice_no).toBe(before.sale.invoice_no);
    expect(after.sale.total).toBe(75000);
    expect(after.sale.revision).toBe(1);
    expect(after.sale.balance).toBe(0);
    expect(after.items.map((i) => i.qty)).toEqual([5]);
    expect((await byName("Saus Sambal")).stock_base).toBe(64 - 5);
    expect(await verifyLedger()).toEqual([]);

    const [rev] = await saleRevisions(id);
    expect(rev).toMatchObject({ revision: 1, reason: "pembeli tambah" });
    expect(JSON.parse(rev.before_json).items[0].qty).toBe(2);

    // Uang laci ikut kekurangan yang dibayar tunai.
    expect((await shiftSummary(shiftId)).expectedCash).toBe(100000 + 75000);
  });

  it("kurangi barang: stok kembali dan uang dikembalikan (refund), laporan uang masuk ikut turun", async () => {
    const saus = await byName("Saus Sambal");
    const tomat = await byName("Saus Tomat");
    const id = await checkout({ lines: [line(saus, "botol", 2), line(tomat, "botol", 1)], discount: 0, paymentMethod: "tunai", paid: 50000 });
    const r = await reviseSale(id, { lines: [line(saus, "botol", 1)], discount: 0, reason: "salah ambil", refundMethod: "tunai" });
    expect(r).toMatchObject({ diff: -29000, refund: 29000 });
    expect((await byName("Saus Sambal")).stock_base).toBe(64 - 1);
    expect((await byName("Saus Tomat")).stock_base).toBe(40);
    expect((await getSale(id))!.sale.balance).toBe(0);
    expect(await verifyLedger()).toEqual([]);

    const sum = await shiftSummary(shiftId);
    expect(sum.refunds).toBe(29000);
    expect(sum.expectedCash).toBe(100000 + 15000);
    expect((await closeShift(shiftId, 115000, "")).diff).toBe(0);
    const rep = await salesReport(todayLocal(), todayLocal());
    expect(rep.totals.omzet).toBe(15000);
    expect(rep.byMethod.find((m) => m.payment_method === "tunai")?.omzet).toBe(15000);
  });

  it("total naik tanpa bayar: wajib pelanggan; dengan pelanggan jadi piutang", async () => {
    const saus = await byName("Saus Sambal");
    const id = await checkout({ lines: [line(saus, "botol", 1)], discount: 0, paymentMethod: "qris", paid: 0 });
    await expect(reviseSale(id, { lines: [line(saus, "botol", 3)], discount: 0, reason: "tambah" })).rejects.toThrow(/pelanggan/);
    await reviseSale(id, { lines: [line(saus, "botol", 3)], discount: 0, reason: "tambah", customerId: toko, dueDate: "2030-01-01" });
    const s = (await getSale(id))!;
    expect(s.sale.customer_name).toBe("Toko Uji");
    expect(s.sale.balance).toBe(30000);
    expect(s.sale.due_date).toBe("2030-01-01");
    // Piutang hasil revisi bisa dilunasi seperti biasa.
    await payReceivable({ customerId: toko, amount: 30000, method: "transfer" });
    expect((await getSale(id))!.sale.balance).toBe(0);
  });

  it("void setelah revisi mengembalikan stok bersih dengan tepat", async () => {
    const saus = await byName("Saus Sambal");
    const id = await checkout({ lines: [line(saus, "botol", 2)], discount: 0, paymentMethod: "transfer", paid: 0 });
    await reviseSale(id, { lines: [line(saus, "dus isi 12", 1)], discount: 0, reason: "ganti dus", payNow: { method: "transfer", amount: 999999 } });
    expect((await byName("Saus Sambal")).stock_base).toBe(64 - 12);
    // Ada pembayaran kekurangan → harus dibatalkan dulu seperti aturan void biasa.
    await expect(voidSale(id, "batal")).rejects.toThrow(/pembayaran/);
  });

  it("revisi kedua kali tetap konsisten; nota void dan izin dimatikan ditolak", async () => {
    const saus = await byName("Saus Sambal");
    const id = await checkout({ lines: [line(saus, "botol", 3)], discount: 0, paymentMethod: "transfer", paid: 0 });
    await reviseSale(id, { lines: [line(saus, "botol", 3, 14000)], discount: 0, reason: "harga", refundMethod: "transfer" });
    await reviseSale(id, { lines: [line(saus, "botol", 2, 14000)], discount: 0, reason: "qty", refundMethod: "transfer" });
    const s = (await getSale(id))!;
    expect(s.sale.revision).toBe(2);
    expect(s.sale.balance).toBe(0);
    expect(s.refunds.map((r) => r.amount)).toEqual([3000, 14000]);
    expect((await byName("Saus Sambal")).stock_base).toBe(62);
    expect(await verifyLedger()).toEqual([]);

    await expect(reviseSale(id, { lines: [], discount: 0, reason: "x" })).rejects.toThrow(/kosong/);
    await saveSettings({ allow_sale_edit: "0" });
    await expect(loadSaleForEdit(id)).rejects.toThrow(/tidak diizinkan/);
    await saveSettings({ allow_sale_edit: "1" });

    const v = await checkout({ lines: [line(saus, "botol", 1)], discount: 0, paymentMethod: "qris", paid: 0 });
    await voidSale(v, "salah");
    await expect(reviseSale(v, { lines: [line(saus, "botol", 1)], discount: 0, reason: "x" })).rejects.toThrow(/dibatalkan/);
  });

  it("revisi tanpa shift buka ditolak", async () => {
    const saus = await byName("Saus Sambal");
    const id = await checkout({ lines: [line(saus, "botol", 1)], discount: 0, paymentMethod: "qris", paid: 0 });
    await closeShift(shiftId, 100000, "");
    await expect(reviseSale(id, { lines: [line(saus, "botol", 2)], discount: 0, reason: "x" })).rejects.toThrow(/shift/i);
  });
});
