import { db } from "../db/driver";
import { migrate } from "../db/migrations";
import { nowLocal } from "../lib/time";
import { recordAudit } from "./audit";
import { ensureDefaultUsers } from "./auth";
import { assertPermission, currentUser, setCurrentUser } from "./session";
import { getSettings, type Settings } from "./settings";
import type { BackupEntry, User } from "./types";

function parseLocalDateTime(s: string): Date | null {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
}

/** Cek apakah jadwal backup otomatis sudah jatuh tempo. */
export function isAutoBackupDue(settings: Settings, now = new Date()): boolean {
  if (settings.auto_backup_enabled !== "1") return false;
  const hours = Math.max(1, parseInt(settings.auto_backup_interval_hours || "24", 10) || 24);
  if (!settings.last_auto_backup_at) return true;
  const last = parseLocalDateTime(settings.last_auto_backup_at);
  if (!last) return true;
  return now.getTime() - last.getTime() >= hours * 3600 * 1000;
}

/** Simpan backup manual (dan unduh file di browser bila diminta). */
export async function createManualBackup(opts: { download?: boolean } = {}): Promise<BackupEntry> {
  assertPermission("backup:manage", "Hanya pemilik toko yang dapat membuat backup");
  const entry = await db().saveBackup("manual");
  await recordAudit({
    action: "backup_manual",
    entityType: "backup",
    entityId: entry.id,
    summary: `Backup manual disimpan (${entry.name})`,
    detail: { name: entry.name, size: entry.size, path: entry.path },
  });
  if (opts.download && typeof document !== "undefined") {
    const bytes = await db().readBackup(entry.id);
    downloadBytes(bytes, entry.name);
  }
  return entry;
}

/** Jalankan backup otomatis dan bersihkan backup otomatis lama sesuai batas simpan. */
export async function runAutoBackup(opts: { reason?: string; now?: Date } = {}): Promise<BackupEntry> {
  const settings = await getSettings();
  const keepAuto = Math.max(1, parseInt(settings.auto_backup_keep || "10", 10) || 10);
  const at = nowLocal(opts.now ?? new Date());
  const entry = await db().saveBackup("auto", { keepAuto, at });
  await db().execute(
    "INSERT INTO settings(key, value) VALUES ('last_auto_backup_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [at],
  );
  await recordAudit({
    action: "backup_auto",
    entityType: "backup",
    entityId: entry.id,
    summary: `Backup otomatis berhasil (${opts.reason ?? "jadwal"}): ${entry.name}`,
    detail: { name: entry.name, size: entry.size, reason: opts.reason ?? "jadwal", keepAuto },
    at,
  });
  return entry;
}

/** Cek jadwal dan jalankan backup otomatis jika sudah waktunya. */
export async function checkAndRunAutoBackup(now = new Date()): Promise<BackupEntry | null> {
  const settings = await getSettings();
  if (!isAutoBackupDue(settings, now)) return null;
  return runAutoBackup({ reason: "jadwal", now });
}

export async function listBackups(): Promise<BackupEntry[]> {
  return db().listBackups();
}

export async function readBackupBytes(id: string): Promise<Uint8Array> {
  return db().readBackup(id);
}

export async function deleteBackup(id: string): Promise<void> {
  assertPermission("backup:manage", "Hanya pemilik toko yang dapat menghapus backup");
  await db().deleteBackup(id);
}

export function downloadBytes(bytes: Uint8Array, fileName: string) {
  if (typeof document === "undefined") return;
  const blob = new Blob([bytes as BlobPart], { type: "application/x-sqlite3" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/**
 * Pulihkan database dari file backup (bytes SQLite).
 * Menjalankan migrasi bila backup berasal dari versi skema lebih lama,
 * memastikan akun default tetap tersedia, lalu mencatat pemulihan di audit log.
 */
export async function restoreFromBytes(bytes: Uint8Array, sourceName = "file eksternal"): Promise<void> {
  assertPermission("backup:manage", "Hanya pemilik toko yang dapat memulihkan backup");
  const actor = currentUser();
  await db().restoreBytes(bytes);
  await migrate(db());
  await ensureDefaultUsers();

  // Sinkronkan sesi user aktif terhadap database hasil pemulihan.
  let restoredActor: User | null = null;
  if (actor) {
    const [u] = await db().select<User>(
      "SELECT id, username, name, role, active, created_at, updated_at FROM users WHERE id = ? AND active = 1",
      [actor.id],
    );
    restoredActor = u ?? null;
    if (restoredActor) setCurrentUser(restoredActor);
  }

  await recordAudit({
    action: "backup_restore",
    entityType: "backup",
    entityId: sourceName,
    summary: `Database dipulihkan dari ${sourceName}`,
    detail: { sourceName, sizeBytes: bytes.byteLength },
    actor: restoredActor,
  });
}

export async function restoreFromBackupId(id: string): Promise<void> {
  assertPermission("backup:manage", "Hanya pemilik toko yang dapat memulihkan backup");
  const list = await db().listBackups();
  const meta = list.find((b) => b.id === id);
  const bytes = await db().readBackup(id);
  await restoreFromBytes(bytes, meta?.name ?? id);
}
