import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSqlJsDb, setDb } from "../db/driver";
import { migrate } from "../db/migrations";
import { seedDemo } from "../db/seed";
import { ensureDefaultUsers, listUsers, login, logout } from "../services/auth";
import { completeInitialSetup, needsInitialSetup, skipInitialSetup } from "../services/onboarding";
import { setCurrentUser } from "../services/session";
import { getSettings } from "../services/settings";

beforeEach(async () => {
  setCurrentUser(null);
  const d = await createSqlJsDb({ persist: false });
  setDb(d);
  await migrate(d);
  await ensureDefaultUsers({ demoAccounts: false });
});

afterEach(() => {
  setCurrentUser(null);
});

describe("Onboarding pengaturan awal Toko Noval Jaya", () => {
  it("database baru membutuhkan setup awal, sedangkan database yang sudah ada datanya tidak", async () => {
    expect(await needsInitialSetup()).toBe(true);

    // Jika database sudah berisi produk (mis. upgrade versi lama), wizard tidak boleh muncul.
    await seedDemo(false);
    expect(await needsInitialSetup()).toBe(false);
  });

  it("completeInitialSetup menyimpan profil toko, mengubah sandi owner, opsional buat kasir, dan langsung login", async () => {
    const owner = await completeInitialSetup({
      store_name: "NOVAL JAYA",
      store_address: "Jl. Pasar Baru No. 10\nBandung",
      store_phone: "0812-3456-7890",
      receipt_width: "80",
      invoice_paper: "A5",
      invoice_bank: "BCA 1234567890 a.n. Noval Jaya",
      ownerName: "Irfan (Pemilik)",
      ownerPassword: "rahasia99",
      cashier: {
        name: "Siti Kasir",
        username: "siti",
        password: "kasir123",
      },
    });

    expect(owner.username).toBe("owner");
    expect(owner.name).toBe("Irfan (Pemilik)");
    expect(await needsInitialSetup()).toBe(false);

    const s = await getSettings();
    expect(s.store_name).toBe("NOVAL JAYA");
    expect(s.store_phone).toBe("0812-3456-7890");
    expect(s.receipt_width).toBe("80");
    expect(s.invoice_paper).toBe("A5");
    expect(s.setup_completed).toBe("1");

    // Sandi lama (1234) tidak berlaku lagi, sandi baru berlaku, dan akun kasir baru bisa login.
    await logout();
    await expect(login("owner", "1234")).rejects.toThrow(/salah/i);
    const ownerAgain = await login("owner", "rahasia99");
    expect(ownerAgain.name).toBe("Irfan (Pemilik)");

    const kasir = await login("siti", "kasir123");
    expect(kasir.role).toBe("kasir");
    expect((await listUsers()).length).toBe(2);
  });

  it("menolak input tidak valid tanpa mengubah setup_completed", async () => {
    await expect(
      completeInitialSetup({
        store_name: "NOVAL JAYA",
        store_address: "",
        store_phone: "",
        receipt_width: "58",
        invoice_paper: "A4",
        invoice_bank: "",
        ownerName: "Pemilik",
        ownerPassword: "123",
      }),
    ).rejects.toThrow(/minimal 4/i);
    expect(await needsInitialSetup()).toBe(true);

    await expect(
      completeInitialSetup({
        store_name: "NOVAL JAYA",
        store_address: "",
        store_phone: "",
        receipt_width: "58",
        invoice_paper: "A4",
        invoice_bank: "",
        ownerName: "Pemilik",
        ownerPassword: "12345",
        cashier: { name: "Kasir", username: "owner", password: "12345" },
      }),
    ).rejects.toThrow(/owner/i);
    expect(await needsInitialSetup()).toBe(true);
  });

  it("skipInitialSetup menandai setup selesai tanpa mengubah sandi bawaan", async () => {
    await skipInitialSetup();
    expect(await needsInitialSetup()).toBe(false);
    const owner = await login("owner", "1234");
    expect(owner.username).toBe("owner");
  });
});
