import { db, type Stmt } from "../db/driver";
import { newId } from "../lib/id";
import { nowLocal } from "../lib/time";
import { assertPermission, currentUser } from "./session";
import type { AuditAction, AuditLog, User } from "./types";

export const AUDIT_ACTION_LABEL: Record<AuditAction, string> = {
  user_login: "Login",
  user_logout: "Logout",
  user_save: "Kelola pengguna",
  sale_void: "Batalkan transaksi",
  sale_edit: "Edit / revisi nota",
  sale_return: "Retur transaksi",
  sale_manual_price: "Ubah harga di kasir",
  payment_void: "Batalkan pembayaran",
  product_price_change: "Ubah harga produk",
  customer_price_change: "Ubah harga khusus",
  stock_opname: "Stok opname",
  shift_open: "Buka shift",
  shift_close: "Tutup shift",
  settings_update: "Ubah pengaturan",
  backup_manual: "Backup manual",
  backup_auto: "Backup otomatis",
  backup_restore: "Pulihkan backup",
};

export interface AuditEntryInput {
  action: AuditAction;
  summary: string;
  entityType?: string | null;
  entityId?: string | number | null;
  detail?: Record<string, unknown> | null;
  at?: string;
  actor?: User | null;
}

/** Statement INSERT audit_logs untuk disertakan dalam batch atomik. */
export function auditLogStmt(entry: AuditEntryInput): Stmt {
  const actor = entry.actor === undefined ? currentUser() : entry.actor;
  return {
    sql: `INSERT INTO audit_logs(id, created_at, user_id, username, user_name, user_role, action, entity_type, entity_id, summary, detail_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      newId(),
      entry.at ?? nowLocal(),
      actor?.id ?? null,
      actor?.username ?? null,
      actor?.name ?? null,
      actor?.role ?? null,
      entry.action,
      entry.entityType ?? null,
      entry.entityId !== undefined && entry.entityId !== null ? String(entry.entityId) : null,
      entry.summary,
      entry.detail ? JSON.stringify(entry.detail) : null,
    ],
  };
}

/** Catat audit log di luar batch. */
export async function recordAudit(entry: AuditEntryInput): Promise<void> {
  const stmt = auditLogStmt(entry);
  await db().execute(stmt.sql, stmt.params);
}

export async function listAuditLogs(opts: {
  from?: string;
  to?: string;
  action?: string;
  userId?: number | null;
  search?: string;
  limit?: number;
} = {}): Promise<AuditLog[]> {
  assertPermission("audit:view", "Hanya pemilik toko yang dapat melihat audit log");
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (opts.from) {
    where.push("substr(created_at, 1, 10) >= ?");
    params.push(opts.from);
  }
  if (opts.to) {
    where.push("substr(created_at, 1, 10) <= ?");
    params.push(opts.to);
  }
  if (opts.action) {
    where.push("action = ?");
    params.push(opts.action);
  }
  if (opts.userId) {
    where.push("user_id = ?");
    params.push(opts.userId);
  }
  if (opts.search?.trim()) {
    const q = `%${opts.search.trim()}%`;
    where.push("(summary LIKE ? OR user_name LIKE ? OR username LIKE ? OR entity_id LIKE ?)");
    params.push(q, q, q, q);
  }
  params.push(opts.limit ?? 300);
  return db().select<AuditLog>(
    `SELECT * FROM audit_logs
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    params,
  );
}
