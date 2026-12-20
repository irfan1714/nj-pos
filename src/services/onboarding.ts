import { db, type Stmt } from "../db/driver";
import { nowLocal } from "../lib/time";
import { auditLogStmt } from "./audit";
import { hashPassword } from "./auth";
import { setCurrentUser } from "./session";
import type { User } from "./types";

export interface InitialSetupCashier {
  name: string;
  username: string;
  password: string;
}

export interface InitialSetupInput {
  store_name: string;
  store_address: string;
  store_phone: string;
  receipt_width: "58" | "80";
  invoice_paper: "A4" | "A5";
  invoice_bank: string;
  ownerName: string;
  ownerPassword: string;
  cashier?: InitialSetupCashier | null;
}

interface UserRow extends User {
  password_hash: string;
}

/**
 * Tentukan apakah aplikasi desktop masih perlu menampilkan wizard pengaturan awal.
 * Mengembalikan `false` jika:
 *  - pengaturan awal sudah pernah diselesaikan/dilewati (`setup_completed = '1'`), atau
 *  - database sudah berisi data operasional (produk, transaksi, atau >1 akun) — misal hasil upgrade versi lama.
 */
export async function needsInitialSetup(): Promise<boolean> {
  const [flag] = await db().select<{ value: string }>(
    "SELECT value FROM settings WHERE key = 'setup_completed'",
  );
  if (flag?.value === "1") return false;

  const [counts] = await db().select<{ products: number; sales: number; users: number }>(
    `SELECT
       (SELECT COUNT(*) FROM products) AS products,
       (SELECT COUNT(*) FROM sales) AS sales,
       (SELECT COUNT(*) FROM users) AS users`,
  );
  if ((counts?.products ?? 0) > 0 || (counts?.sales ?? 0) > 0 || (counts?.users ?? 0) > 1) {
    return false;
  }
  return true;
}

/**
 * Lewati pengaturan awal (tetap pakai akun bawaan owner/1234) dan tandai selesai
 * agar wizard tidak muncul lagi di pembukaan berikutnya.
 */
export async function skipInitialSetup(): Promise<void> {
  await db().execute(
    "INSERT INTO settings(key, value) VALUES ('setup_completed', '1') ON CONFLICT(key) DO UPDATE SET value = '1'",
  );
}

/**
 * Simpan profil Toko Noval Jaya, amankan akun pemilik (`owner`), dan opsional buat akun kasir pertama
 * dalam satu transaksi atomik, lalu langsung masuk sebagai pemilik.
 */
export async function completeInitialSetup(input: InitialSetupInput): Promise<User> {
  const storeName = input.store_name.trim();
  const ownerName = input.ownerName.trim();
  if (!storeName) throw new Error("Nama toko wajib diisi");
  if (!ownerName) throw new Error("Nama pemilik wajib diisi");
  if (!input.ownerPassword || input.ownerPassword.length < 4) {
    throw new Error("Kata sandi pemilik minimal 4 karakter");
  }

  let cashierClean: { name: string; username: string; password: string } | null = null;
  if (input.cashier) {
    const cName = input.cashier.name.trim();
    const cUser = input.cashier.username.trim().toLowerCase();
    const cPass = input.cashier.password;
    if (!cName) throw new Error("Nama kasir wajib diisi");
    if (!/^[a-z0-9_.-]{3,32}$/.test(cUser)) {
      throw new Error("Username kasir harus 3–32 karakter (huruf, angka, titik, garis bawah, atau tanda hubung)");
    }
    if (cUser === "owner") throw new Error('Username kasir tidak boleh sama dengan "owner"');
    if (!cPass || cPass.length < 4) throw new Error("Kata sandi kasir minimal 4 karakter");
    const [dup] = await db().select<{ id: number }>(
      "SELECT id FROM users WHERE username = ? COLLATE NOCASE LIMIT 1",
      [cUser],
    );
    if (dup) throw new Error(`Username "${cUser}" sudah dipakai`);
    cashierClean = { name: cName, username: cUser, password: cPass };
  }

  const [ownerRow] = await db().select<UserRow>(
    "SELECT * FROM users WHERE role = 'owner' AND active = 1 ORDER BY id ASC LIMIT 1",
  );
  if (!ownerRow) throw new Error("Akun pemilik tidak ditemukan");

  const at = nowLocal();
  const ownerHash = await hashPassword(input.ownerPassword);
  const cashierHash = cashierClean ? await hashPassword(cashierClean.password) : null;

  const settingsToSave: Record<string, string> = {
    store_name: storeName,
    store_address: input.store_address.trim(),
    store_phone: input.store_phone.trim(),
    receipt_width: input.receipt_width === "80" ? "80" : "58",
    invoice_paper: input.invoice_paper === "A5" ? "A5" : "A4",
    invoice_bank: input.invoice_bank.trim(),
    setup_completed: "1",
  };

  const actorAfter: User = {
    id: ownerRow.id,
    username: ownerRow.username,
    name: ownerName,
    role: ownerRow.role,
    active: ownerRow.active,
    created_at: ownerRow.created_at,
    updated_at: at,
  };

  const stmts: Stmt[] = [
    ...Object.entries(settingsToSave).map(([k, v]) => ({
      sql: "INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      params: [k, v],
    })),
    {
      sql: "UPDATE users SET name = ?, password_hash = ?, updated_at = ? WHERE id = ?",
      params: [ownerName, ownerHash, at, ownerRow.id],
    },
  ];

  if (cashierClean && cashierHash) {
    stmts.push({
      sql: `INSERT INTO users(username, name, role, password_hash, active, created_at, updated_at)
            VALUES (?, ?, 'kasir', ?, 1, ?, ?)`,
      params: [cashierClean.username, cashierClean.name, cashierHash, at, at],
    });
  }

  stmts.push(
    auditLogStmt({
      action: "settings_update",
      entityType: "settings",
      summary: cashierClean
        ? `Pengaturan awal selesai untuk ${storeName} (+ akun kasir ${cashierClean.username})`
        : `Pengaturan awal selesai untuk ${storeName}`,
      detail: {
        store_name: storeName,
        receipt_width: settingsToSave.receipt_width,
        invoice_paper: settingsToSave.invoice_paper,
        cashierCreated: cashierClean?.username ?? null,
      },
      at,
      actor: actorAfter,
    }),
  );

  await db().batch(stmts);
  setCurrentUser(actorAfter);
  return actorAfter;
}
