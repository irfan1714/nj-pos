import { describe, expect, it } from "vitest";
import { checkForAppUpdate, classifyUpdateError, FALLBACK_APP_VERSION, getAppVersion } from "../services/updater";

describe("Auto-updater service", () => {
  it("mengembalikan versi fallback dan status unavailable di luar desktop Tauri", async () => {
    expect(await getAppVersion()).toBe(FALLBACK_APP_VERSION);
    const res = await checkForAppUpdate();
    expect(res.status).toBe("unavailable");
  });

  it("menerjemahkan pesan error updater ke bahasa Indonesia yang jelas", () => {
    expect(classifyUpdateError(new Error("failed to decode pubkey base64"))).toMatch(/kunci pembaruan/i);
    expect(classifyUpdateError(new Error("HTTP 404 Not Found"))).toMatch(/belum ada versi/i);
    expect(classifyUpdateError(new Error("request timed out connecting to github.com"))).toMatch(/internet/i);
  });
});
