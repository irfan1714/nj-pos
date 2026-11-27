import { db } from "../db/driver";
import { newId } from "../lib/id";
import { nowLocal } from "../lib/time";
import { auditLogStmt } from "./audit";
import { runAutoBackup } from "./backup";
import { assertPermission, currentUser } from "./session";
import { getSettings } from "./settings";
import type { Shift } from "./types";

export async function currentShift() {
  const [s] = await db().select<Shift>("SELECT * FROM cash_shifts WHERE status = 'open' ORDER BY opened_at DESC LIMIT 1");
  return s;
}

/**
 * Buka shift baru. Jika pengguna sedang login, nama kasir otomatis diambil dari akun yang login.
 */
export async function openShift(cashier: string, openingCash: number) {
  assertPermission("shift:manage", "Role Anda tidak diizinkan membuka shift");
  const actor = currentUser();
  const effectiveCashier = actor ? actor.name : cashier.trim();
  if (!effectiveCashier) throw new Error("Nama kasir wajib diisi");
  if (await currentShift()) throw new Error("Masih ada shift yang terbuka");
  const id = newId();
  const at = nowLocal();
  const opening = Math.max(0, Math.round(openingCash));
  await db().batch([
    {
      sql: "INSERT INTO cash_shifts(id, cashier, user_id, status, opened_at, opening_cash) VALUES (?, ?, ?, 'open', ?, ?)",
      params: [id, effectiveCashier, actor?.id ?? null, at, opening],
    },
    auditLogStmt({
      action: "shift_open",
      entityType: "shift",
      entityId: id,
      summary: `Buka shift oleh ${effectiveCashier} dengan modal awal Rp${opening.toLocaleString("id-ID")}`,
      detail: { cashier: effectiveCashier, openingCash: opening },
      at,
    }),
  ]);
  return id;
}

export async function addCashMovement(shiftId: string, type: "in" | "out", amount: number, note: string) {
  assertPermission("shift:manage", "Role Anda tidak diizinkan mencatat kas");
  if (amount <= 0) throw new Error("Nominal harus lebih dari 0");
  if (!note.trim()) throw new Error("Keterangan wajib diisi");
  await db().execute(
    "INSERT INTO cash_movements(id, shift_id, created_at, type, amount, note) VALUES (?, ?, ?, ?, ?, ?)",
    [newId(), shiftId, nowLocal(), type, Math.round(amount), note.trim()],
  );
}

export interface ShiftSummary {
  shift: Shift;
  salesCount: number;
  voidCount: number;
  /** Total nilai nota (termasuk yang belum dibayar). */
  total: number;
  /** Uang yang benar-benar diterima per metode: bayar di nota + cicilan piutang. */
  byMethod: Record<string, number>;
  /** Sisa tagihan nota shift ini yang jadi piutang. */
  newCredit: number;
  /** Pembayaran piutang yang diterima di shift ini (semua metode). */
  receivablePaid: number;
  /** Uang yang dikembalikan ke pembeli di shift ini (revisi nota). Sudah dikurangkan dari uang masuk. */
  refunds: number;
  cashSales: number;
  cashIn: number;
  cashOut: number;
  expectedCash: number;
  movements: { id: string; created_at: string; type: "in" | "out"; amount: number; note: string }[];
}

/** Uang tunai yang seharusnya ada di laci = modal awal + tunai diterima (nota + cicilan) + kas masuk − kas keluar. */
export async function shiftSummary(shiftId: string): Promise<ShiftSummary> {
  const [shift] = await db().select<Shift>("SELECT * FROM cash_shifts WHERE id = ?", [shiftId]);
  if (!shift) throw new Error("Shift tidak ditemukan");
  const rows = await db().select<{ payment_method: string; n: number; total: number; received: number }>(
    `SELECT payment_method, COUNT(*) AS n, COALESCE(SUM(total), 0) AS total, COALESCE(SUM(paid - change_amount), 0) AS received
     FROM sales WHERE shift_id = ? AND status = 'paid' GROUP BY payment_method`,
    [shiftId],
  );
  const pays = await db().select<{ method: string; kind: string; amount: number }>(
    "SELECT method, kind, SUM(amount) AS amount FROM sale_payments WHERE shift_id = ? AND status = 'ok' GROUP BY method, kind",
    [shiftId],
  );
  const refundRows = await db().select<{ method: string; amount: number }>(
    "SELECT method, SUM(amount) AS amount FROM sale_refunds WHERE shift_id = ? GROUP BY method",
    [shiftId],
  );
  const [voids] = await db().select<{ n: number }>(
    "SELECT COUNT(*) AS n FROM sales WHERE shift_id = ? AND status = 'void'",
    [shiftId],
  );
  const movements = await db().select<ShiftSummary["movements"][number]>(
    "SELECT id, created_at, type, amount, note FROM cash_movements WHERE shift_id = ? ORDER BY created_at",
    [shiftId],
  );
  const byMethod: Record<string, number> = { tunai: 0, qris: 0, transfer: 0 };
  let salesCount = 0;
  let total = 0;
  let received = 0;
  for (const r of rows) {
    byMethod[r.payment_method] += r.received;
    salesCount += r.n;
    total += r.total;
    received += r.received;
  }
  let receivablePaid = 0;
  for (const p of pays) {
    byMethod[p.method] += p.amount;
    if (p.kind === "checkout") received += p.amount;
    else receivablePaid += p.amount;
  }
  let refunds = 0;
  for (const r of refundRows) {
    byMethod[r.method] -= r.amount;
    refunds += r.amount;
  }
  const cashIn = movements.filter((m) => m.type === "in").reduce((s, m) => s + m.amount, 0);
  const cashOut = movements.filter((m) => m.type === "out").reduce((s, m) => s + m.amount, 0);
  const cashSales = byMethod.tunai;
  return {
    shift,
    salesCount,
    voidCount: voids?.n ?? 0,
    total,
    byMethod,
    newCredit: total - received,
    receivablePaid,
    refunds,
    cashSales,
    cashIn,
    cashOut,
    expectedCash: shift.opening_cash + cashSales + cashIn - cashOut,
    movements,
  };
}

export async function closeShift(shiftId: string, countedCash: number, note: string) {
  assertPermission("shift:manage", "Role Anda tidak diizinkan menutup shift");
  const sum = await shiftSummary(shiftId);
  if (sum.shift.status !== "open") throw new Error("Shift sudah ditutup");
  const counted = Math.round(countedCash);
  const diff = counted - sum.expectedCash;
  const at = nowLocal();
  await db().batch([
    {
      sql: "UPDATE cash_shifts SET status = 'closed', closed_at = ?, expected_cash = ?, counted_cash = ?, note = ? WHERE id = ?",
      params: [at, sum.expectedCash, counted, note.trim() || null, shiftId],
    },
    auditLogStmt({
      action: "shift_close",
      entityType: "shift",
      entityId: shiftId,
      summary: `Tutup shift ${sum.shift.cashier} · seharusnya Rp${sum.expectedCash.toLocaleString("id-ID")}, dihitung Rp${counted.toLocaleString("id-ID")} (selisih ${diff === 0 ? "pas" : `${diff > 0 ? "+" : "-"}Rp${Math.abs(diff).toLocaleString("id-ID")}`})`,
      detail: { cashier: sum.shift.cashier, expectedCash: sum.expectedCash, countedCash: counted, diff, note: note.trim() || null },
      at,
    }),
  ]);
  // Backup otomatis saat tutup shift (best-effort agar tidak menggagalkan tutup shift).
  try {
    const s = await getSettings();
    if (s.auto_backup_enabled === "1" && s.auto_backup_on_shift_close === "1") {
      await runAutoBackup({ reason: "tutup shift" });
    }
  } catch {
    // Abaikan kegagalan backup otomatis di sini; status backup terlihat di Pengaturan.
  }
  return { ...sum, counted, diff };
}

export async function listShifts(limit = 30) {
  return db().select<Shift>("SELECT * FROM cash_shifts ORDER BY opened_at DESC LIMIT ?", [limit]);
}
