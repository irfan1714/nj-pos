import { db } from "../db/driver";
import { nowLocal } from "../lib/time";
import { auditLogStmt, recordAudit } from "./audit";
import { assertPermission, currentUser, setCurrentUser, storedSessionUserId } from "./session";
import type { Role, User } from "./types";

interface UserRow extends User {
  password_hash: string;
}

const stripHash = ({ password_hash: _h, ...u }: UserRow): User => u;

function randomHex(bytes = 16): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomHex(16);
  const hash = await sha256Hex(`${salt}:${password}`);
  return `sha256$${salt}$${hash}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "sha256") return false;
  const [, salt, expected] = parts;
  const actual = await sha256Hex(`${salt}:${password}`);
  return actual === expected;
}

/**
 * Pastikan minimal ada satu akun pemilik (owner) agar aplikasi bisa dipakai setelah migrasi.
 * Jika `demoAccounts = true`, tambahkan juga akun contoh kasir & gudang kalau belum ada.
 */
export async function ensureDefaultUsers(opts: { demoAccounts?: boolean } = {}) {
  const [count] = await db().select<{ n: number }>("SELECT COUNT(*) AS n FROM users");
  const at = nowLocal();
  if ((count?.n ?? 0) === 0) {
    const hash = await hashPassword("1234");
    await db().execute(
      `INSERT INTO users(username, name, role, password_hash, active, created_at, updated_at)
       VALUES ('owner', 'Pemilik Toko', 'owner', ?, 1, ?, ?)`,
      [hash, at, at],
    );
  }
  if (opts.demoAccounts) {
    const samples: { username: string; name: string; role: Role }[] = [
      { username: "kasir", name: "Siti (Kasir)", role: "kasir" },
      { username: "gudang", name: "Budi (Gudang)", role: "gudang" },
    ];
    for (const s of samples) {
      const [exists] = await db().select<{ id: number }>("SELECT id FROM users WHERE username = ? COLLATE NOCASE", [s.username]);
      if (exists) continue;
      const hash = await hashPassword("1234");
      await db().execute(
        `INSERT INTO users(username, name, role, password_hash, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
        [s.username, s.name, s.role, hash, at, at],
      );
    }
  }
}

export async function login(username: string, password: string): Promise<User> {
  const u = username.trim();
  if (!u) throw new Error("Username wajib diisi");
  if (!password) throw new Error("Kata sandi wajib diisi");
  const [row] = await db().select<UserRow>("SELECT * FROM users WHERE username = ? COLLATE NOCASE LIMIT 1", [u]);
  if (!row || !row.active) throw new Error("Username tidak ditemukan atau akun nonaktif");
  if (!(await verifyPassword(password, row.password_hash))) throw new Error("Kata sandi salah");
  const user = stripHash(row);
  setCurrentUser(user);
  await recordAudit({
    action: "user_login",
    entityType: "user",
    entityId: user.id,
    summary: `${user.name} (${user.username}) masuk ke sistem`,
    actor: user,
  });
  return user;
}

export async function logout(): Promise<void> {
  const prev = currentUser();
  if (prev) {
    await recordAudit({
      action: "user_logout",
      entityType: "user",
      entityId: prev.id,
      summary: `${prev.name} (${prev.username}) keluar dari sistem`,
      actor: prev,
    });
  }
  setCurrentUser(null);
}

/** Pulihkan sesi login terakhir dari localStorage (jika akun masih aktif). */
export async function restoreSession(): Promise<User | null> {
  const uid = storedSessionUserId();
  if (!uid) {
    setCurrentUser(null);
    return null;
  }
  const [row] = await db().select<UserRow>("SELECT * FROM users WHERE id = ? AND active = 1", [uid]);
  if (!row) {
    setCurrentUser(null);
    return null;
  }
  const user = stripHash(row);
  setCurrentUser(user);
  return user;
}

export async function listUsers(opts: { includeInactive?: boolean } = {}): Promise<User[]> {
  const rows = await db().select<UserRow>(
    `SELECT * FROM users ${opts.includeInactive ? "" : "WHERE active = 1"} ORDER BY role, name COLLATE NOCASE`,
  );
  return rows.map(stripHash);
}

export async function getUser(id: number): Promise<User | undefined> {
  const [row] = await db().select<UserRow>("SELECT * FROM users WHERE id = ?", [id]);
  return row ? stripHash(row) : undefined;
}

export interface UserInput {
  id?: number;
  username: string;
  name: string;
  role: Role;
  password?: string;
  active: boolean;
}

export async function saveUser(input: UserInput): Promise<number> {
  assertPermission("user:manage", "Hanya pemilik toko yang dapat mengelola pengguna");
  const username = input.username.trim().toLowerCase();
  const name = input.name.trim();
  if (!username) throw new Error("Username wajib diisi");
  if (!/^[a-z0-9_.-]{3,32}$/.test(username)) {
    throw new Error("Username harus 3–32 karakter (huruf, angka, titik, garis bawah, atau tanda hubung)");
  }
  if (!name) throw new Error("Nama pengguna wajib diisi");

  const [dup] = await db().select<{ id: number }>(
    "SELECT id FROM users WHERE username = ? COLLATE NOCASE AND id <> ? LIMIT 1",
    [username, input.id ?? -1],
  );
  if (dup) throw new Error(`Username "${username}" sudah dipakai`);

  const at = nowLocal();

  if (!input.id) {
    if (!input.password || input.password.length < 4) throw new Error("Kata sandi minimal 4 karakter");
    const hash = await hashPassword(input.password);
    await db().batch([
      {
        sql: `INSERT INTO users(username, name, role, password_hash, active, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`,
        params: [username, name, input.role, hash, input.active ? 1 : 0, at, at],
      },
      auditLogStmt({
        action: "user_save",
        entityType: "user",
        entityId: username,
        summary: `Tambah pengguna ${name} (${username}) sebagai ${input.role}`,
        detail: { username, name, role: input.role, active: input.active },
        at,
      }),
    ]);
    const [row] = await db().select<{ id: number }>("SELECT id FROM users WHERE username = ? COLLATE NOCASE", [username]);
    return row.id;
  }

  const [existing] = await db().select<UserRow>("SELECT * FROM users WHERE id = ?", [input.id]);
  if (!existing) throw new Error("Pengguna tidak ditemukan");

  // Jangan biarkan owner aktif terakhir dinonaktifkan atau diturunkan rolenya.
  if (existing.role === "owner" && existing.active === 1 && (input.role !== "owner" || !input.active)) {
    const [owners] = await db().select<{ n: number }>(
      "SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND active = 1 AND id <> ?",
      [input.id],
    );
    if ((owners?.n ?? 0) === 0) {
      throw new Error("Minimal harus ada satu akun pemilik (owner) yang aktif");
    }
  }

  const nextHash = input.password?.length
    ? input.password.length < 4
      ? (() => {
          throw new Error("Kata sandi minimal 4 karakter");
        })()
      : await hashPassword(input.password)
    : existing.password_hash;

  await db().batch([
    {
      sql: `UPDATE users SET username = ?, name = ?, role = ?, password_hash = ?, active = ?, updated_at = ? WHERE id = ?`,
      params: [username, name, input.role, nextHash, input.active ? 1 : 0, at, input.id],
    },
    auditLogStmt({
      action: "user_save",
      entityType: "user",
      entityId: input.id,
      summary: `Ubah pengguna ${name} (${username}) · role ${input.role}${input.active ? "" : " · nonaktif"}`,
      detail: {
        before: { username: existing.username, name: existing.name, role: existing.role, active: !!existing.active },
        after: { username, name, role: input.role, active: input.active, passwordChanged: !!input.password?.length },
      },
      at,
    }),
  ]);

  const cur = currentUser();
  if (cur && cur.id === input.id) {
    const refreshed = await getUser(input.id);
    if (refreshed) setCurrentUser(refreshed);
  }
  return input.id;
}

export async function changeOwnPassword(oldPassword: string, newPassword: string): Promise<void> {
  const cur = currentUser();
  if (!cur) throw new Error("Belum login");
  if (!newPassword || newPassword.length < 4) throw new Error("Kata sandi baru minimal 4 karakter");
  const [row] = await db().select<UserRow>("SELECT * FROM users WHERE id = ?", [cur.id]);
  if (!row || !(await verifyPassword(oldPassword, row.password_hash))) {
    throw new Error("Kata sandi lama salah");
  }
  const hash = await hashPassword(newPassword);
  const at = nowLocal();
  await db().batch([
    { sql: "UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?", params: [hash, at, cur.id] },
    auditLogStmt({
      action: "user_save",
      entityType: "user",
      entityId: cur.id,
      summary: `${cur.name} mengganti kata sandi sendiri`,
      at,
    }),
  ]);
}
