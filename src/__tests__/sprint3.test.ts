import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSqlJsDb, setDb } from "../db/driver";
import { migrate } from "../db/migrations";
import { seedDemo } from "../db/seed";
import { listAuditLogs } from "../services/audit";
import { changeOwnPassword, ensureDefaultUsers, listUsers, login, logout, saveUser } from "../services/auth";
import {
  checkAndRunAutoBackup,
  createManualBackup,
  isAutoBackupDue,
  listBackups,
  restoreFromBackupId,
  restoreFromBytes,
  runAutoBackup,
} from "../services/backup";
import { saveCustomer, saveCustomerPrices } from "../services/customers";
import { listProducts, saveProduct } from "../services/products";
import { salesReport } from "../services/reports";
import { createReturn, listReturns, previewReturn, returnableItems, saleReturns } from "../services/returns";
import { canEditSale, loadSaleForEdit, reviseSale } from "../services/revisions";
import { checkout, getSale, voidSale } from "../services/sales";
import { canAccessPage, setCurrentUser } from "../services/session";
import { getSettings, saveSettings } from "../services/settings";
import { closeShift, openShift, shiftSummary } from "../services/shifts";
import { adjustStock, stockCard, stockIn, verifyLedger } from "../services/stock";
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
  setCurrentUser(null);
  const d = await createSqlJsDb({ persist: false });
  setDb(d);
  await migrate(d);
  await seedDemo(false);
  await ensureDefaultUsers({ demoAccounts: true });
});

afterEach(() => {
  setCurrentUser(null);
});

describe("PB-18: login, role, dan audit log", () => {
  it("login, ganti sandi, dan tolak kredensial salah atau akun nonaktif", async () => {
    const owner = await login("owner", "1234");
    expect(owner.role).toBe("owner");
    await expect(login("owner", "salah")).rejects.toThrow(/salah/i);
    await expect(login("tidakada", "1234")).rejects.toThrow(/tidak ditemukan/i);

    await changeOwnPassword("1234", "9999");
    await logout();
    await expect(login("owner", "1234")).rejects.toThrow(/salah/i);
    const again = await login("owner", "9999");
    expect(again.username).toBe("owner");

    // Nonaktifkan kasir -> tidak bisa login.
    const users = await listUsers({ includeInactive: true });
    const kasir = users.find((u) => u.username === "kasir")!;
    await saveUser({ id: kasir.id, username: kasir.username, name: kasir.name, role: "kasir", active: false });
    await expect(login("kasir", "1234")).rejects.toThrow(/nonaktif/i);

    // Owner aktif terakhir tidak boleh dinonaktifkan atau diturunkan rolenya.
    await expect(
      saveUser({ id: owner.id, username: owner.username, name: owner.name, role: "kasir", active: true }),
    ).rejects.toThrow(/owner/i);
    await expect(
      saveUser({ id: owner.id, username: owner.username, name: owner.name, role: "owner", active: false }),
    ).rejects.toThrow(/owner/i);
  });

  it("hak akses menu dan aksi dibedakan per role (owner, kasir, gudang)", async () => {
    // Menu per role
    expect(canAccessPage("owner", "pengaturan")).toBe(true);
    expect(canAccessPage("owner", "laporan")).toBe(true);
    expect(canAccessPage("kasir", "penjualan")).toBe(true);
    expect(canAccessPage("kasir", "pelanggan")).toBe(true);
    expect(canAccessPage("kasir", "shift")).toBe(true);
    expect(canAccessPage("kasir", "stok")).toBe(false);
    expect(canAccessPage("kasir", "laporan")).toBe(false);
    expect(canAccessPage("kasir", "pengaturan")).toBe(false);
    expect(canAccessPage("gudang", "produk")).toBe(true);
    expect(canAccessPage("gudang", "stok")).toBe(true);
    expect(canAccessPage("gudang", "penjualan")).toBe(false);
    expect(canAccessPage("gudang", "shift")).toBe(false);
    expect(canAccessPage("gudang", "pengaturan")).toBe(false);

    const saus = await byName("Saus Sambal");
    const toko = await saveCustomer({ name: "Toko Role", phone: "", address: "", note: "", active: true });

    // Login sebagai kasir: bisa buka shift & jual, tidak bisa edit nota, opname, ubah harga master, atau lihat audit log.
    const kasir = await login("kasir", "1234");
    expect(await canEditSale()).toBe(false);
    const shiftId = await openShift("Nama Sembarang", 50000);
    // Nama kasir pada shift diambil dari akun yang login!
    const sum = await shiftSummary(shiftId);
    expect(sum.shift.cashier).toBe(kasir.name);
    expect(sum.shift.user_id).toBe(kasir.id);

    const saleId = await checkout({ lines: [line(saus, "botol", 2)], discount: 0, paymentMethod: "tunai", paid: 30000 });
    await expect(loadSaleForEdit(saleId)).rejects.toThrow(/pemilik/i);
    await expect(reviseSale(saleId, { lines: [line(saus, "botol", 1)], discount: 0, reason: "tes" })).rejects.toThrow(/pemilik/i);
    await expect(saveCustomerPrices(toko, [{ unitId: saus.units[0].id, price: 12000 }])).rejects.toThrow(/pemilik/i);
    await expect(adjustStock(saus.id, 50, "opname")).rejects.toThrow(/tidak diizinkan/i);
    await expect(listAuditLogs()).rejects.toThrow(/pemilik/i);
    await expect(saveSettings({ store_name: "Ubah" })).rejects.toThrow(/pemilik/i);

    // Login sebagai gudang: bisa barang masuk & opname & ubah nama produk, tidak bisa ubah harga jual atau checkout.
    await login("gudang", "1234");
    await stockIn([{ productId: saus.id, qtyBase: 5, costPerBase: 12500 }], "Restock gudang");
    await adjustStock(saus.id, 60, "Opname gudang");
    await expect(
      checkout({ lines: [line(saus, "botol", 1)], discount: 0, paymentMethod: "tunai", paid: 20000 }),
    ).rejects.toThrow(/tidak diizinkan/i);
    await expect(
      saveProduct({
        id: saus.id,
        sku: saus.sku ?? "",
        name: saus.name,
        categoryName: saus.category_name ?? "Saus",
        base_unit: saus.base_unit,
        min_stock_base: saus.min_stock_base,
        track_stock: true,
        active: true,
        units: saus.units.map((u, i) => ({
          id: u.id,
          name: u.name,
          factor: u.factor,
          barcode: u.barcode ?? "",
          price_retail: i === 0 ? u.price_retail + 1000 : u.price_retail,
          is_default: !!u.is_default,
        })),
      }),
    ).rejects.toThrow(/harga jual/i);

    // Login sebagai owner: boleh edit nota, ubah harga, dan baca audit log.
    await login("owner", "1234");
    expect(await canEditSale()).toBe(true);
    await saveCustomerPrices(toko, [{ unitId: saus.units[0].id, price: 13000 }]);
    await reviseSale(saleId, {
      lines: [line(saus, "botol", 1)],
      discount: 0,
      reason: "koreksi owner",
      refundMethod: "tunai",
    });
  });

  it("aksi sensitif (void, ubah harga, opname) tercatat di audit log beserta pengguna & waktu", async () => {
    const owner = await login("owner", "1234");
    await openShift("", 100000);
    const saus = await byName("Saus Sambal");
    const toko = await saveCustomer({ name: "Toko Audit", phone: "", address: "", note: "", active: true });

    // 1. Ubah harga master produk
    await saveProduct({
      id: saus.id,
      sku: saus.sku ?? "",
      name: saus.name,
      categoryName: saus.category_name ?? "Saus",
      base_unit: saus.base_unit,
      min_stock_base: saus.min_stock_base,
      track_stock: true,
      active: true,
      units: saus.units.map((u, i) => ({
        id: u.id,
        name: u.name,
        factor: u.factor,
        barcode: u.barcode ?? "",
        price_retail: i === 0 ? 16000 : u.price_retail,
        is_default: !!u.is_default,
      })),
    });

    // 2. Ubah harga khusus pelanggan
    await saveCustomerPrices(toko, [{ unitId: saus.units[0].id, price: 14500 }]);

    // 3. Stok opname
    await adjustStock(saus.id, 60, "Hitung fisik malam");

    // 4. Transaksi harga manual lalu void
    const sausBaru = await byName("Saus Sambal");
    const saleId = await checkout({
      lines: [line(sausBaru, "botol", 2, 15500)],
      discount: 0,
      paymentMethod: "tunai",
      paid: 31000,
    });
    await voidSale(saleId, "salah ketik qty");

    const logs = await listAuditLogs();
    const actions = logs.map((l) => l.action);
    expect(actions).toContain("product_price_change");
    expect(actions).toContain("customer_price_change");
    expect(actions).toContain("stock_opname");
    expect(actions).toContain("sale_manual_price");
    expect(actions).toContain("sale_void");

    const voidLog = logs.find((l) => l.action === "sale_void")!;
    expect(voidLog.user_id).toBe(owner.id);
    expect(voidLog.user_name).toBe(owner.name);
    expect(voidLog.user_role).toBe("owner");
    expect(voidLog.created_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(voidLog.summary).toContain("salah ketik qty");
  });
});

describe("PB-19: retur transaksi lama dan backup otomatis", () => {
  it("retur transaksi lama (shift sudah tutup): stok kembali, uang dikembalikan, dan laporan & kartu stok akurat", async () => {
    await login("owner", "1234");
    const shift1 = await openShift("", 100000);
    const saus = await byName("Saus Sambal"); // stok awal 64, harga 15.000, modal 12.500
    const saleId = await checkout({
      lines: [line(saus, "botol", 4)],
      discount: 0,
      paymentMethod: "tunai",
      paid: 60000,
    });
    expect((await byName("Saus Sambal")).stock_base).toBe(60);

    // Tutup shift pertama -> voidSale tidak bisa lagi, harus lewat retur.
    await closeShift(shift1, 160000, "tutup shift 1");
    await expect(voidSale(saleId, "telat")).rejects.toThrow(/shift/i);

    // Buka shift baru, retur 2 botol tunai.
    const shift2 = await openShift("", 200000);
    const doc = (await getSale(saleId))!;
    const item = doc.items[0];
    const ret = await createReturn({
      saleId,
      lines: [{ saleItemId: item.id, qty: 2 }],
      reason: "botol bocor",
      refundMethod: "tunai",
    });

    expect(ret.total).toBe(30000);
    expect(ret.creditApplied).toBe(0);
    expect(ret.refundAmount).toBe(30000);
    expect(ret.returnNo).toMatch(/^RT-\d{6}-0001$/);

    // Stok kembali +2 dan ledger konsisten
    expect((await byName("Saus Sambal")).stock_base).toBe(62);
    expect(await verifyLedger()).toEqual([]);
    const card = await stockCard(saus.id);
    expect(card[0].type).toBe("return");
    expect(card[0].qty_base).toBe(2);

    // Kas laci shift 2 berkurang Rp30.000
    const sum2 = await shiftSummary(shift2);
    expect(sum2.refunds).toBe(30000);
    expect(sum2.expectedCash).toBe(200000 - 30000);

    // Laporan penjualan memotong omzet & HPP sebesar retur
    const rep = await salesReport(todayLocal(), todayLocal());
    expect(rep.totals.returnsCount).toBe(1);
    expect(rep.totals.returnsTotal).toBe(30000);
    expect(rep.totals.omzet).toBe(30000);
    expect(rep.totals.hpp).toBe(25000);
    expect(rep.totals.laba).toBe(5000);

    // Retur sebagian kedua: sisa 2 botol; tidak boleh lebih dari 2
    const avail = await returnableItems(saleId);
    expect(avail[0].remainingQty).toBe(2);
    await expect(previewReturn(saleId, [{ saleItemId: item.id, qty: 3 }])).rejects.toThrow(/melebihi sisa/i);

    // Nota yang sudah diretur tidak bisa diedit atau di-void
    await expect(loadSaleForEdit(saleId)).rejects.toThrow(/diretur/i);

    expect(await saleReturns(saleId)).toHaveLength(1);
    expect(await listReturns({ from: todayLocal(), to: todayLocal() })).toHaveLength(1);
  });

  it("retur nota tempo / DP memotong piutang dulu, lalu mengembalikan selisih uang jika retur melebihi sisa piutang", async () => {
    await login("owner", "1234");
    const shift1 = await openShift("", 100000);
    const toko = await saveCustomer({ name: "Toko Retur", phone: "", address: "Jl. Retur", note: "", active: true });
    const saus = await byName("Saus Sambal"); // 15.000 / botol

    // Beli 10 botol = Rp150.000, DP Rp50.000 -> piutang Rp100.000.
    const saleId = await checkout({
      lines: [line(saus, "botol", 10)],
      discount: 0,
      paymentMethod: "tunai",
      paid: 50000,
      customerId: toko,
      credit: true,
    });
    await closeShift(shift1, 150000, "");

    // Retur 4 botol = Rp60.000 -> semua potong piutang (sisa piutang jadi Rp40.000), tanpa refund, tidak butuh shift buka!
    const doc = (await getSale(saleId))!;
    const r1 = await createReturn({
      saleId,
      lines: [{ saleItemId: doc.items[0].id, qty: 4 }],
      reason: "kurang laku",
    });
    expect(r1.creditApplied).toBe(60000);
    expect(r1.refundAmount).toBe(0);
    expect((await getSale(saleId))!.sale.balance).toBe(40000);

    // Retur 4 botol lagi = Rp60.000 -> Rp40.000 melunasi sisa piutang, Rp20.000 dikembalikan lewat transfer!
    const r2 = await createReturn({
      saleId,
      lines: [{ saleItemId: doc.items[0].id, qty: 4 }],
      reason: "retur tahap 2",
      refundMethod: "transfer",
    });
    expect(r2.creditApplied).toBe(40000);
    expect(r2.refundAmount).toBe(20000);
    expect(r2.refundMethod).toBe("transfer");
    expect((await getSale(saleId))!.sale.balance).toBe(0);
    expect((await byName("Saus Sambal")).stock_base).toBe(64 - 10 + 8);
    expect(await verifyLedger()).toEqual([]);
  });

  it("backup otomatis berjalan sesuai jadwal, menjaga batas retensi, dan pemulihan mengembalikan kondisi data persis saat backup", async () => {
    await login("owner", "1234");
    await saveSettings({
      auto_backup_enabled: "1",
      auto_backup_interval_hours: "24",
      auto_backup_keep: "2",
      auto_backup_on_shift_close: "0",
    });

    // Belum pernah auto-backup -> jatuh tempo
    const t0 = new Date(2026, 10, 20, 8, 0, 0);
    expect(isAutoBackupDue(await getSettings(), t0)).toBe(true);
    const b1 = await checkAndRunAutoBackup(t0);
    expect(b1?.kind).toBe("auto");

    // 5 jam kemudian -> belum jatuh tempo
    const t1 = new Date(2026, 10, 20, 13, 0, 0);
    expect(await checkAndRunAutoBackup(t1)).toBeNull();

    // 25 jam kemudian -> jatuh tempo dan berjalan
    const t2 = new Date(2026, 10, 21, 9, 0, 0);
    const b2 = await checkAndRunAutoBackup(t2);
    expect(b2?.kind).toBe("auto");

    // Backup manual tidak ikut terhapus oleh retensi auto-backup
    const manual = await createManualBackup();
    expect(manual.kind).toBe("manual");

    // Auto-backup ke-3 -> retensi keep=2 menghapus yang paling lama
    const t3 = new Date(2026, 10, 22, 10, 0, 0);
    await runAutoBackup({ reason: "jadwal", now: t3 });
    const allBackups = await listBackups();
    expect(allBackups.filter((b) => b.kind === "auto")).toHaveLength(2);
    expect(allBackups.some((b) => b.id === manual.id)).toBe(true);

    // --- Uji pemulihan (restore) end-to-end ---
    const sausBefore = await byName("Saus Sambal");
    const stockAtSnapshot = sausBefore.stock_base;
    const snap = await createManualBackup();

    // Lakukan perubahan besar setelah backup: ubah pengaturan, opname stok, dan buat transaksi baru.
    await saveSettings({ store_name: "TOKO SETELAH BACKUP" });
    await openShift("", 50000);
    await checkout({ lines: [line(sausBefore, "botol", 10)], discount: 0, paymentMethod: "tunai", paid: 150000 });
    expect((await byName("Saus Sambal")).stock_base).toBe(stockAtSnapshot - 10);
    expect((await getSettings()).store_name).toBe("TOKO SETELAH BACKUP");

    // File tidak valid harus ditolak
    await expect(restoreFromBytes(new Uint8Array([1, 2, 3, 4]), "palsu.db")).rejects.toThrow(/SQLite/i);

    // Pulihkan dari snapshot -> seluruh data harus kembali persis seperti saat backup!
    await restoreFromBackupId(snap.id);
    expect((await getSettings()).store_name).toBe("NOVAL JAYA");
    expect((await byName("Saus Sambal")).stock_base).toBe(stockAtSnapshot);
    expect(await verifyLedger()).toEqual([]);

    const logs = await listAuditLogs({ action: "backup_restore" });
    expect(logs.length).toBeGreaterThanOrEqual(1);
  });
});
