import { db } from "../db/driver";
import { DEFAULT_SETTINGS } from "../db/migrations";
import { auditLogStmt } from "./audit";
import { assertPermission } from "./session";

export type Settings = typeof DEFAULT_SETTINGS;

export async function getSettings(): Promise<Settings> {
  const rows = await db().select<{ key: string; value: string }>("SELECT key, value FROM settings");
  const out = { ...DEFAULT_SETTINGS };
  for (const r of rows) out[r.key] = r.value;
  return out;
}

export async function saveSettings(values: Partial<Settings>) {
  assertPermission("settings:manage", "Hanya pemilik toko yang dapat mengubah pengaturan");
  const entries = Object.entries(values);
  if (entries.length === 0) return;
  await db().batch([
    ...entries.map(([k, v]) => ({
      sql: "INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      params: [k, String(v ?? "")],
    })),
    auditLogStmt({
      action: "settings_update",
      entityType: "settings",
      summary: `Ubah pengaturan (${entries.map(([k]) => k).join(", ")})`,
      detail: Object.fromEntries(entries),
    }),
  ]);
}
