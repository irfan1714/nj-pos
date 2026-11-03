import { beforeEach, describe, expect, it } from "vitest";
import { createSqlJsDb, setDb } from "../db/driver";
import { migrate } from "../db/migrations";
import { seedDemo } from "../db/seed";
import { listProducts, saveProduct } from "../services/products";
import { saveCustomer, saveCustomerPrices } from "../services/customers";
import { deleteHeld, holdCart, listHeld, takeHeld } from "../services/held";
import { salesReport } from "../services/reports";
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
  await seedDemo(false);
});

describe("nota ditahan", () => {
  it("disimpan dengan total harga pelanggan, tidak memotong stok, tidak masuk laporan", async () => {
    const saus = await byName("Saus Sambal");
    const toko = await saveCustomer({ name: "Toko Uji", phone: "", address: "Jl. Uji", note: "", active: true });
    await saveCustomerPrices(toko, [{ unitId: saus.units.find((u) => u.name === "botol")!.id, price: 13000 }]);
    await holdCart({ lines: [line(saus, "botol", 2), { ...line(saus, "dus isi 12", 1), discountPct: 10 }], customerId: toko, discount: 1000, note: "ambil sore", fulfillment: "kirim", shipAddress: "Gudang B" });

    const [h] = await listHeld();
    expect(h).toMatchObject({ customer_name: "Toko Uji", item_count: 2, total: 26000 + 151200 - 1000, note: "ambil sore", fulfillment: "kirim", ship_address: "Gudang B" });
    expect((await byName("Saus Sambal")).stock_base).toBe(64);
    expect((await salesReport(todayLocal(), todayLocal())).totals.n).toBe(0);
    expect(await listHeld({ search: "sore" })).toHaveLength(1);
    expect(await listHeld({ search: "tidak ada" })).toHaveLength(0);
  });

  it("dilanjutkan: isi kembali utuh dan hilang dari daftar ditahan", async () => {
    const saus = await byName("Saus Sambal");
    const id = await holdCart({ lines: [{ ...line(saus, "botol", 3, 14000), discount: 500 }], discount: 0 });
    const t = await takeHeld(id);
    expect(t.lines).toHaveLength(1);
    expect(t.lines[0]).toMatchObject({ qty: 3, manualPrice: 14000, discount: 500 });
    expect(t.lines[0].unit.name).toBe("botol");
    expect(t.skipped).toEqual([]);
    expect(await listHeld()).toHaveLength(0);
    await expect(takeHeld(id)).rejects.toThrow(/tidak ditemukan/);
  });

  it("barang yang sudah nonaktif dilewati, nota ditahan bisa dibuang", async () => {
    const saus = await byName("Saus Sambal");
    const tomat = await byName("Saus Tomat");
    const id = await holdCart({ lines: [line(saus, "botol", 1), line(tomat, "botol", 1)], discount: 0 });
    await saveProduct({
      id: tomat.id, sku: "", name: tomat.name, categoryName: "Saus", base_unit: "pcs", min_stock_base: 0, track_stock: true, active: false,
      units: tomat.units.map((u) => ({ id: u.id, name: u.name, factor: u.factor, barcode: u.barcode ?? "", price_retail: u.price_retail, is_default: !!u.is_default })),
    });
    const t = await takeHeld(id);
    expect(t.lines.map((l) => l.product.name)).toEqual(["Saus Sambal 1 kg"]);
    expect(t.skipped).toEqual(["Saus Tomat 1 kg"]);

    const id2 = await holdCart({ lines: [line(saus, "botol", 1)], discount: 0 });
    await deleteHeld(id2);
    expect(await listHeld()).toHaveLength(0);
    await expect(holdCart({ lines: [], discount: 0 })).rejects.toThrow(/kosong/);
  });
});
