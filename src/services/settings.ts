import { db } from "../db/driver";
import { DEFAULT_SETTINGS } from "../db/migrations";

export type Settings = typeof DEFAULT_SETTINGS;

export async function getSettings(): Promise<Settings> {
  const rows = await db().select<{ key: string; value: string }>("SELECT key, value FROM settings");
  const out = { ...DEFAULT_SETTINGS };
  for (const r of rows) out[r.key] = r.value;
  return out;
}

export async function saveSettings(values: Partial<Settings>) {
  await db().batch(
    Object.entries(values).map(([k, v]) => ({
      sql: "INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      params: [k, String(v ?? "")],
    })),
  );
}
