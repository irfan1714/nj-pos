import { beforeEach, describe, expect, it } from "vitest";
import { createSqlJsDb, setDb } from "../db/driver";
import { MIGRATIONS, migrate } from "../db/migrations";
import { seedDemo } from "../db/seed";
import { saveCustomer } from "../services/customers";
import { getProduct, listProducts } from "../services/products";
import { checkout, getSale, voidSale } from "../services/sales";
import { openShift, shiftSummary } from "../services/shifts";
import { salesReport, totalReceivable } from "../services/reports";
import { openInvoices, payReceivable } from "../services/receivables";
import { stockCard, verifyLedger } from "../services/stock";
import {
  createPurchaseOrder,
  getGoodsReceipt,
  getPurchaseOrder,
  openSupplierReceipts,
  paySupplierDebt,
  receivePurchaseOrder,
  saveSupplier,
  supplierPayablesSummary,
  totalSupplierPayable,
  updatePurchaseOrderStatus,
  voidSupplierPayment,
} from "../services/purchasing";
import { expiringBatches, listProductBatches, verifyBatches } from "../services/batches";
import { listRepacks, repackStock } from "../services/repack";
import {
  advanceDeliveryStatus,
  createDeliveryOrder,
  getDeliveryOrder,
} from "../services/deliveries";
import { addDays, nowLocal, todayLocal } from "../lib/time";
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
  toko = await saveCustomer({ name: "Toko Uji", phone: "0811", address: "Jl. Uji 1", note: "", active: true });
});

describe("migrasi sprint 2 (v6)", () => {
  it("database v5 tetap utuh dan batch awal otomatis terbuat setelah migrasi v6", async () => {
    const d = await createSqlJsDb({ persist: false });
    setDb(d);
    await d.execute("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT, applied_at TEXT NOT NULL)");
    const at = nowLocal();
    for (const m of MIGRATIONS.filter((x) => x.version <= 5)) {
      await d.batch([
        ...m.sql.map((sql) => ({ sql })),
        { sql: "INSERT INTO schema_migrations VALUES (?, ?, ?)", params: [m.version, m.name, at] },
      ]);
    }
    await d.batch([
      { sql: "INSERT INTO products(name, base_unit, stock_base, avg_cost, created_at, updated_at) VALUES ('Barang Lama', 'pcs', 25, 1000, ?, ?)", params: [at, at] },
      { sql: "INSERT INTO stock_movements(id, product_id, created_at, type, qty_base, balance_after) VALUES ('m1', 1, ?, 'initial', 25, 25)", params: [at] },
    ]);

    await migrate(d);
    expect(await verifyLedger()).toEqual([]);
    expect(await verifyBatches()).toEqual([]);
    const batches = await listProductBatches(1);
    expect(batches).toHaveLength(1);
    expect(batches[0].qty_base).toBe(25);
  });
});

describe("PB-10: Split payment", () => {
  it("mendukung dua metode bayar (tunai + transfer) dengan kembalian tunai dan tercatat terpisah di laporan & shift", async () => {
    const shiftId = await openShift("Irfan", 100_000);
    const saus = await byName("Saus Sambal"); // botol Rp15.000 x 10 = Rp150.000
    const saleId = await checkout({
      lines: [line(saus, "botol", 10)],
      discount: 0,
      paymentMethod: "tunai",
      paid: 0,
      payments: [
        { method: "transfer", amount: 100_000 },
        { method: "tunai", amount: 60_000 }, // sisa 50.000 -> kembalian 10.000
      ],
    });

    const doc = (await getSale(saleId))!;
    expect(doc.sale.total).toBe(150_000);
    expect(doc.sale.balance).toBe(0);
    expect(doc.payments.filter((p) => p.kind === "checkout")).toHaveLength(2);

    const today = todayLocal();
    const rep = await salesReport(today, today);
    const byM = Object.fromEntries(rep.byMethod.map((m) => [m.payment_method, m.omzet]));
    expect(byM.transfer).toBe(100_000);
    expect(byM.tunai).toBe(50_000); // bersih setelah kembalian Rp10.000
    expect(rep.totals.credit).toBe(0);

    const sum = await shiftSummary(shiftId);
    expect(sum.byMethod.transfer).toBe(100_000);
    expect(sum.byMethod.tunai).toBe(50_000);
    expect(sum.expectedCash).toBe(150_000); // modal 100k + tunai bersih 50k
    expect(sum.newCredit).toBe(0);
    expect(sum.receivablePaid).toBe(0);
  });

  it("split payment kurang dari total pada pelanggan tempo mencatat selisih sebagai piutang", async () => {
    await openShift("Irfan", 0);
    const saus = await byName("Saus Sambal"); // 10 x 15.000 = 150.000
    const saleId = await checkout({
      lines: [line(saus, "botol", 10)],
      discount: 0,
      paymentMethod: "tunai",
      paid: 0,
      customerId: toko,
      credit: true,
      dueDate: addDays(todayLocal(), 7),
      payments: [
        { method: "tunai", amount: 40_000 },
        { method: "qris", amount: 30_000 },
      ],
    });

    const doc = (await getSale(saleId))!;
    expect(doc.sale.balance).toBe(80_000);
    expect(await totalReceivable()).toBe(80_000);
  });

  it("void nota split payment ikut membatalkan baris pembayaran checkout", async () => {
    const shiftId = await openShift("Irfan", 0);
    const saus = await byName("Saus Sambal");
    const saleId = await checkout({
      lines: [line(saus, "botol", 2)], // 30.000
      discount: 0,
      paymentMethod: "tunai",
      paid: 0,
      payments: [
        { method: "tunai", amount: 10_000 },
        { method: "qris", amount: 20_000 },
      ],
    });
    await voidSale(saleId, "Salah input");
    const sum = await shiftSummary(shiftId);
    expect(sum.byMethod.tunai).toBe(0);
    expect(sum.byMethod.qris).toBe(0);
    expect(await verifyLedger()).toEqual([]);
    expect(await verifyBatches()).toEqual([]);
  });
});

describe("PB-11, PB-12 & PB-13: Supplier, PO, Penerimaan, Hutang Supplier, Batch & Expired", () => {
  it("alur PO (draft -> dipesan -> terima sebagian -> terima penuh) menghitung ulang modal rata-rata, mencatat hutang & batch", async () => {
    const supId = await saveSupplier({ name: "PT Makaroni Utama", phone: "08123", address: "Bandung", note: "", active: true });
    const saus = await byName("Saus Sambal"); // stok awal 64 botol @ 12.500
    const dusUnit = saus.units.find((u) => u.name.includes("dus"))!; // factor 12

    const poId = await createPurchaseOrder({
      supplierId: supId,
      items: [{ productId: saus.id, unitId: dusUnit.id, qty: 4, unitCost: 180_000 }], // 4 dus = 48 botol @ 15.000/botol
      dueDate: addDays(todayLocal(), 14),
      status: "draft",
    });

    const draft = (await getPurchaseOrder(poId))!;
    expect(draft.po.status).toBe("draft");
    // Belum boleh terima barang saat masih draft.
    await expect(
      receivePurchaseOrder({ poId, items: [{ poItemId: draft.items[0].id, qty: 2 }] }),
    ).rejects.toThrow(/Dipesan/i);

    await updatePurchaseOrderStatus(poId, "ordered");

    // Penerimaan sebagian: 2 dus (24 botol) @ Rp180.000/dus = Rp360.000, DP Rp100.000, batch B-01 exp +10 hari.
    const expSoon = addDays(todayLocal(), 10);
    const rec1Id = await receivePurchaseOrder({
      poId,
      items: [{ poItemId: draft.items[0].id, qty: 2, batchNo: "B-01", expiryDate: expSoon }],
      paidInitial: 100_000,
      payMethod: "transfer",
      dueDate: addDays(todayLocal(), 14),
    });

    const after1 = (await getPurchaseOrder(poId))!;
    expect(after1.po.status).toBe("partial");
    expect(after1.items[0].qty_received).toBe(2);

    const p1 = (await getProduct(saus.id))!;
    expect(p1.stock_base).toBe(64 + 24);
    // Modal rata-rata baru: (64 * 12500 + 24 * 15000) / 88 = 1.160.000 / 88
    expect(p1.avg_cost).toBeCloseTo((64 * 12500 + 24 * 15000) / 88, 2);

    // Hutang supplier dari penerimaan 1 = 360.000 - 100.000 = 260.000
    expect(await totalSupplierPayable()).toBe(260_000);
    const rec1 = (await getGoodsReceipt(rec1Id))!;
    expect(rec1.receipt.balance).toBe(260_000);

    // Penerimaan sisanya: 2 dus lagi (batch B-02 exp +60 hari), bayar 0 (full hutang Rp360.000).
    await receivePurchaseOrder({
      poId,
      items: [{ poItemId: draft.items[0].id, qty: 2, batchNo: "B-02", expiryDate: addDays(todayLocal(), 60) }],
      paidInitial: 0,
    });

    const after2 = (await getPurchaseOrder(poId))!;
    expect(after2.po.status).toBe("received");
    expect(after2.po.received_at).toBeTruthy();

    // Total hutang supplier = 260.000 + 360.000 = 620.000
    expect(await totalSupplierPayable()).toBe(620_000);
    const supSum = await supplierPayablesSummary();
    expect(supSum.find((s) => s.supplier_id === supId)?.outstanding).toBe(620_000);

    // Bayar hutang supplier Rp300.000 -> FIFO: lunasi rec1 (260k) + kurangi rec2 (40k), sisa 320k.
    const alloc = await paySupplierDebt({ supplierId: supId, amount: 300_000, method: "transfer", note: "Cicil 1" });
    expect(alloc).toHaveLength(2);
    expect(alloc[0].amount).toBe(260_000);
    expect(alloc[1].amount).toBe(40_000);
    expect(await totalSupplierPayable()).toBe(320_000);
    expect(await openSupplierReceipts(supId)).toHaveLength(1);

    // PB-13: Cek daftar barang akan kedaluwarsa dengan rentang hari yang dapat diatur.
    const exp15 = await expiringBatches(15);
    expect(exp15.some((b) => b.batch_no === "B-01")).toBe(true);
    expect(exp15.some((b) => b.batch_no === "B-02")).toBe(false);
    const exp90 = await expiringBatches(90);
    expect(exp90.some((b) => b.batch_no === "B-02")).toBe(true);

    // Jual 10 botol -> FEFO memotong batch B-01 (exp terdekat) dari 24 -> 14, total batch tetap == stok produk!
    await openShift("Irfan", 0);
    await checkout({ lines: [line(saus, "botol", 10)], discount: 0, paymentMethod: "tunai", paid: 200_000 });
    const batches = await listProductBatches(saus.id);
    expect(batches.find((b) => b.batch_no === "B-01")?.qty_base).toBe(14);
    expect(await verifyLedger()).toEqual([]);
    expect(await verifyBatches()).toEqual([]);

    // Void pembayaran supplier mengembalikan sisa hutang
    const openBefore = await totalSupplierPayable();
    expect(openBefore).toBe(320_000);
    const rec1Again = (await getGoodsReceipt(rec1Id))!;
    await voidSupplierPayment(rec1Again.payments[0].id, "Salah transfer");
    expect(await totalSupplierPayable()).toBe(320_000 + 260_000);
  });
});

describe("PB-14: Repack (pecah karung menjadi eceran)", () => {
  it("mengurangi stok sumber, menambah stok hasil dalam satu operasi atomik, dan tercatat di kartu stok kedua produk", async () => {
    const sumber = await byName("Makaroni Spiral"); // stok awal 125.000 g @ Rp17.5/g
    const hasil = await byName("Makaroni Bantat"); // stok awal 80.000 g

    const srcBefore = sumber.stock_base;
    const tgtBefore = hasil.stock_base;

    await repackStock({
      sourceProductId: sumber.id,
      sourceQtyBase: 5_000, // 1 bal 5 kg
      targetProductId: hasil.id,
      targetQtyBase: 5_000,
      targetBatchNo: "RPK-01",
      note: "Pecah 1 bal",
    });

    const srcAfter = (await getProduct(sumber.id))!;
    const tgtAfter = (await getProduct(hasil.id))!;
    expect(srcAfter.stock_base).toBe(srcBefore - 5_000);
    expect(tgtAfter.stock_base).toBe(tgtBefore + 5_000);

    const cardSrc = await stockCard(sumber.id);
    const cardTgt = await stockCard(hasil.id);
    expect(cardSrc[0].type).toBe("repack");
    expect(cardSrc[0].qty_base).toBe(-5_000);
    expect(cardTgt[0].type).toBe("repack");
    expect(cardTgt[0].qty_base).toBe(5_000);

    expect(await listRepacks()).toHaveLength(1);
    expect(await verifyLedger()).toEqual([]);
    expect(await verifyBatches()).toEqual([]);
  });

  it("menolak repack jika stok sumber tidak cukup", async () => {
    const sumber = await byName("Selai Nanas"); // stok 7 pcs
    const hasil = await byName("Selai Strawberry");
    await expect(
      repackStock({ sourceProductId: sumber.id, sourceQtyBase: 100, targetProductId: hasil.id, targetQtyBase: 100 }),
    ).rejects.toThrow(/tidak cukup/i);
  });
});

describe("PB-15: Alur pesanan grosir kirim", () => {
  it("status hanya bisa maju sesuai urutan, draft tidak memotong stok, terkirim jadi piutang, dan lunas menutup piutang", async () => {
    const saus = await byName("Saus Sambal"); // stok awal 64 botol
    const stockBefore = saus.stock_base;

    const orderId = await createDeliveryOrder({
      customerId: toko,
      lines: [line(saus, "botol", 4)], // 4 x 15.000 = 60.000
      driverName: "Pak Budi",
      vehicleNo: "D 9012 XY",
      dueDate: addDays(todayLocal(), 14),
    });

    // Draft: tidak memotong stok dan tidak membuat piutang.
    expect((await getProduct(saus.id))!.stock_base).toBe(stockBefore);
    expect(await totalReceivable()).toBe(0);

    // Tidak boleh melompat langsung dari draft ke siap_kirim atau terkirim.
    await expect(advanceDeliveryStatus(orderId, "siap_kirim")).rejects.toThrow(/sesuai urutan/i);
    await expect(advanceDeliveryStatus(orderId, "terkirim")).rejects.toThrow(/sesuai urutan/i);

    // Maju 1: draft -> konfirmasi
    await advanceDeliveryStatus(orderId, "konfirmasi");
    expect((await getDeliveryOrder(orderId))!.order.confirmed_at).toBeTruthy();
    expect((await getProduct(saus.id))!.stock_base).toBe(stockBefore);

    // Tidak boleh mundur ke draft
    await expect(advanceDeliveryStatus(orderId, "draft")).rejects.toThrow(/sesuai urutan/i);

    // Maju 2: konfirmasi -> siap_kirim
    await advanceDeliveryStatus(orderId, "siap_kirim");
    expect((await getDeliveryOrder(orderId))!.order.ready_at).toBeTruthy();

    // Maju 3: siap_kirim -> terkirim (memotong stok & mencatat piutang pelanggan)
    await advanceDeliveryStatus(orderId, "terkirim");
    const shipped = (await getDeliveryOrder(orderId))!;
    expect(shipped.order.status).toBe("terkirim");
    expect(shipped.order.shipped_at).toBeTruthy();
    expect(shipped.order.sale_id).toBeTruthy();
    expect((await getProduct(saus.id))!.stock_base).toBe(stockBefore - 4);
    expect(await totalReceivable()).toBe(60_000);
    expect(await openInvoices(toko)).toHaveLength(1);

    // Maju 4: melunasi lewat payReceivable otomatis mengubah status pesanan kirim jadi 'lunas'
    await payReceivable({ customerId: toko, amount: 60_000, method: "transfer", note: "Pelunasan kirim" });
    const paidOrder = (await getDeliveryOrder(orderId))!;
    expect(paidOrder.order.status).toBe("lunas");
    expect(paidOrder.order.paid_at).toBeTruthy();
    expect(await totalReceivable()).toBe(0);

    expect(await verifyLedger()).toEqual([]);
    expect(await verifyBatches()).toEqual([]);
  });
});
