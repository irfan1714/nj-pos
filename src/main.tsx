import React from "react";
import ReactDOM from "react-dom/client";
import "./index.css";
import App from "./App";
import { AppStateProvider } from "./components/app-state";
import { ToastProvider } from "./components/ui";
import { isTauri, openDb } from "./db/driver";
import { migrate } from "./db/migrations";
import { isEmpty, seedDemo } from "./db/seed";
import { ensureDefaultUsers } from "./services/auth";

async function boot() {
  const root = ReactDOM.createRoot(document.getElementById("root")!);
  try {
    const db = await openDb();
    await migrate(db);
    // Versi browser adalah demo: isi data contoh otomatis. Versi desktop mulai kosong.
    if (!isTauri() && (await isEmpty())) await seedDemo(true);
    await ensureDefaultUsers({ demoAccounts: !isTauri() });
    root.render(
      <React.StrictMode>
        <ToastProvider>
          <AppStateProvider>
            <App />
          </AppStateProvider>
        </ToastProvider>
      </React.StrictMode>,
    );
  } catch (e) {
    root.render(
      <div style={{ padding: 32, fontFamily: "sans-serif" }}>
        <h1>Database gagal dibuka</h1>
        <pre style={{ whiteSpace: "pre-wrap" }}>{e instanceof Error ? e.stack ?? e.message : String(e)}</pre>
      </div>,
    );
  }
}
void boot();
