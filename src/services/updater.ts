import { isTauri } from "../db/driver";

export const FALLBACK_APP_VERSION = "0.1.0";

export interface AppUpdateInfo {
  currentVersion: string;
  version: string;
  date?: string;
  body?: string;
  /** Unduh, pasang pembaruan, lalu muat ulang aplikasi secara otomatis. */
  install: (onProgress?: (percent: number | null) => void) => Promise<void>;
  /** Lepas resource pembaruan di sisi Rust jika pengguna memilih menunda. */
  dismiss: () => Promise<void>;
}

export type UpdateCheckResult =
  | { status: "available"; update: AppUpdateInfo }
  | { status: "up-to-date"; currentVersion: string }
  | { status: "unavailable"; reason: string };

export async function getAppVersion(): Promise<string> {
  if (!isTauri()) return FALLBACK_APP_VERSION;
  try {
    const { getVersion } = await import("@tauri-apps/api/app");
    return await getVersion();
  } catch {
    return FALLBACK_APP_VERSION;
  }
}

export function classifyUpdateError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  const msg = raw.toLowerCase();
  if (msg.includes("pubkey") || msg.includes("public key") || msg.includes("base64") || msg.includes("minisign")) {
    return "Kunci pembaruan otomatis belum dikonfigurasi pada build ini.";
  }
  if (msg.includes("404") || msg.includes("not found") || msg.includes("no release")) {
    return "Belum ada versi pembaruan yang dipublikasikan.";
  }
  if (
    msg.includes("network") ||
    msg.includes("dns") ||
    msg.includes("timed out") ||
    msg.includes("timeout") ||
    msg.includes("connect") ||
    msg.includes("offline")
  ) {
    return "Tidak dapat terhubung ke server pembaruan. Pastikan internet aktif lalu coba lagi.";
  }
  return raw ? `Gagal memeriksa pembaruan: ${raw}` : "Gagal memeriksa pembaruan.";
}

export async function checkForAppUpdate(): Promise<UpdateCheckResult> {
  if (!isTauri()) {
    return { status: "unavailable", reason: "Pembaruan otomatis hanya tersedia di aplikasi desktop." };
  }
  const currentVersion = await getAppVersion();
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const found = await check({ timeout: 10_000 });
    if (!found) {
      return { status: "up-to-date", currentVersion };
    }
    return {
      status: "available",
      update: {
        currentVersion: found.currentVersion || currentVersion,
        version: found.version,
        date: found.date,
        body: found.body,
        install: async (onProgress) => {
          let total = 0;
          let downloaded = 0;
          await found.downloadAndInstall((ev) => {
            if (ev.event === "Started") {
              total = ev.data.contentLength ?? 0;
              downloaded = 0;
              onProgress?.(total > 0 ? 0 : null);
            } else if (ev.event === "Progress") {
              downloaded += ev.data.chunkLength;
              onProgress?.(total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null);
            } else if (ev.event === "Finished") {
              onProgress?.(100);
            }
          });
          // Di Windows installer biasanya menutup & membuka ulang otomatis;
          // panggil relaunch() sebagai pengaman bila masih berjalan.
          const { relaunch } = await import("@tauri-apps/plugin-process");
          await relaunch();
        },
        dismiss: async () => {
          try {
            await found.close();
          } catch {
            // Abaikan bila resource sudah ditutup.
          }
        },
      },
    };
  } catch (err) {
    return { status: "unavailable", reason: classifyUpdateError(err) };
  }
}
