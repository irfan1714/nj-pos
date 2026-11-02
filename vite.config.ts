/// <reference types="vitest" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Mode "demo" menghasilkan satu file HTML (wasm SQLite di-inline) untuk demo di browser.
export default defineConfig(async ({ mode }) => {
  const plugins = [react()];
  if (mode === "demo") {
    const { viteSingleFile } = await import("vite-plugin-singlefile");
    plugins.push(viteSingleFile());
  }
  return {
    plugins,
    clearScreen: false,
    server: { port: 1420, strictPort: true },
    build: {
      outDir: mode === "demo" ? "dist-demo" : "dist",
      assetsInlineLimit: mode === "demo" ? 100_000_000 : 4096,
      target: "es2021",
    },
    test: { environment: "node" },
  };
});
