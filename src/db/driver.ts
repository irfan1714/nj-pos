/**
 * Lapisan akses database.
 *
 * Seluruh aplikasi hanya bicara lewat interface `Db` ini, jadi:
 *  - di aplikasi desktop (Tauri) query jalan ke file SQLite asli lewat tauri-plugin-sql,
 *  - di browser (mode demo / `npm run dev` tanpa Tauri) query jalan ke SQLite WASM (sql.js)
 *    yang disimpan di IndexedDB.
 * SQL-nya sama persis. Kalau nanti pindah ke PostgreSQL / server, cukup ganti driver ini.
 */
export type Param = string | number | null;
export type Stmt = { sql: string; params?: Param[] };

export interface Db {
  kind: "tauri" | "browser" | "memory";
  select<T = Record<string, unknown>>(sql: string, params?: Param[]): Promise<T[]>;
  execute(sql: string, params?: Param[]): Promise<void>;
  /** Jalankan beberapa statement secara atomik (semua sukses atau semua batal). */
  batch(stmts: Stmt[]): Promise<void>;
  /** Simpan salinan database (backup). Mengembalikan keterangan lokasi/nama file. */
  backup(): Promise<string>;
}

/** Ubah nilai jadi literal SQL yang aman (dipakai driver Tauri untuk batch atomik). */
export function sqlLiteral(v: Param): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error("Angka tidak valid di query");
    return String(v);
  }
  return "'" + String(v).replace(/'/g, "''") + "'";
}

/** Ganti setiap `?` (di luar string literal) dengan nilai parameter. */
export function inlineParams(sql: string, params: Param[] = []): string {
  let out = "";
  let i = 0;
  let inStr = false;
  for (const ch of sql) {
    if (ch === "'") inStr = !inStr;
    if (ch === "?" && !inStr) {
      if (i >= params.length) throw new Error("Parameter kurang untuk query: " + sql);
      out += sqlLiteral(params[i++]);
    } else out += ch;
  }
  if (i !== params.length) throw new Error("Parameter berlebih untuk query: " + sql);
  return out;
}

// ---------------------------------------------------------------- Tauri (desktop)

async function createTauriDb(): Promise<Db> {
  const { default: Database } = await import("@tauri-apps/plugin-sql");
  const conn = await Database.load("sqlite:noval-pos.db");
  await conn.execute("PRAGMA foreign_keys = ON");
  await conn.execute("PRAGMA journal_mode = WAL");

  return {
    kind: "tauri",
    select: <T,>(sql: string, params: Param[] = []) => conn.select<T[]>(sql, params),
    async execute(sql, params = []) {
      await conn.execute(sql, params);
    },
    /**
     * tauri-plugin-sql memakai connection pool, jadi BEGIN/COMMIT di panggilan terpisah
     * bisa jatuh ke koneksi berbeda. Solusinya: gabungkan semua statement jadi satu skrip
     * dan kirim dalam SATU panggilan execute, sehingga pasti satu koneksi & satu transaksi.
     */
    async batch(stmts) {
      const body = stmts.map((s) => inlineParams(s.sql, s.params)).join(";\n");
      try {
        await conn.execute(`BEGIN IMMEDIATE;\n${body};\nCOMMIT;`);
      } catch (e) {
        // Koneksi yang gagal bisa saja masih memegang transaksi terbuka; kita tidak tahu
        // koneksi mana di pool, jadi kirim ROLLBACK paralel ke beberapa koneksi.
        await Promise.all(
          Array.from({ length: 10 }, () => conn.execute("ROLLBACK").catch(() => undefined)),
        );
        throw e;
      }
    },
    async backup() {
      const { appConfigDir, join } = await import("@tauri-apps/api/path");
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
      const file = await join(await appConfigDir(), `backup-${stamp}.db`);
      await conn.execute(`VACUUM INTO ${sqlLiteral(file)}`);
      return file;
    },
  };
}

// ---------------------------------------------------------------- Browser (sql.js)

const IDB_NAME = "noval-pos";
const IDB_KEY = "db";

function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T | undefined> {
  return new Promise((resolve) => {
    try {
      const open = indexedDB.open(IDB_NAME, 1);
      open.onupgradeneeded = () => open.result.createObjectStore("kv");
      open.onerror = () => resolve(undefined);
      open.onsuccess = () => {
        try {
          const tx = open.result.transaction("kv", mode);
          const req = fn(tx.objectStore("kv"));
          req.onsuccess = () => resolve(req.result as T);
          req.onerror = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      };
    } catch {
      resolve(undefined);
    }
  });
}

export async function createSqlJsDb(opts: { persist: boolean; wasmUrl?: string }): Promise<Db> {
  const { default: initSqlJs } = await import("sql.js");
  // Kalau wasm tertanam sebagai data: URI (build demo), decode langsung jadi bytes.
  // Jangan pakai fetch: sandbox seperti artifact viewer memblokirnya.
  let config: Parameters<typeof initSqlJs>[0];
  if (opts.wasmUrl?.startsWith("data:")) {
    const bin = atob(opts.wasmUrl.slice(opts.wasmUrl.indexOf(",") + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    config = { wasmBinary: bytes.buffer as ArrayBuffer };
  } else if (opts.wasmUrl) {
    config = { locateFile: () => opts.wasmUrl! };
  }
  const SQL = await initSqlJs(config);
  const saved = opts.persist ? await idb<Uint8Array>("readonly", (s) => s.get(IDB_KEY)) : undefined;
  const db = saved ? new SQL.Database(saved) : new SQL.Database();
  db.run("PRAGMA foreign_keys = ON");

  let timer: ReturnType<typeof setTimeout> | undefined;
  const persist = () => {
    if (!opts.persist) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const data = db.export();
      db.run("PRAGMA foreign_keys = ON"); // export() me-reset pragma
      void idb("readwrite", (s) => s.put(data, IDB_KEY));
    }, 300);
  };

  const select = async <T,>(sql: string, params: Param[] = []) => {
    const stmt = db.prepare(sql);
    try {
      stmt.bind(params);
      const rows: T[] = [];
      while (stmt.step()) rows.push(stmt.getAsObject() as T);
      return rows;
    } finally {
      stmt.free();
    }
  };

  return {
    kind: opts.persist ? "browser" : "memory",
    select,
    async execute(sql, params = []) {
      db.run(sql, params);
      persist();
    },
    async batch(stmts) {
      db.run("BEGIN IMMEDIATE");
      try {
        for (const s of stmts) db.run(s.sql, s.params ?? []);
        db.run("COMMIT");
      } catch (e) {
        db.run("ROLLBACK");
        throw e;
      }
      persist();
    },
    async backup() {
      const data = db.export();
      db.run("PRAGMA foreign_keys = ON");
      const blob = new Blob([data as BlobPart], { type: "application/x-sqlite3" });
      const name = `noval-pos-backup-${new Date().toISOString().slice(0, 10)}.db`;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      return name;
    },
  };
}

// ---------------------------------------------------------------- pemilihan driver

export const isTauri = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

let current: Db | undefined;

export async function openDb(): Promise<Db> {
  if (current) return current;
  if (isTauri()) {
    current = await createTauriDb();
  } else {
    const { default: wasmUrl } = await import("sql.js/dist/sql-wasm.wasm?url");
    current = await createSqlJsDb({ persist: true, wasmUrl });
  }
  return current;
}

export const db = (): Db => {
  if (!current) throw new Error("Database belum dibuka");
  return current;
};

/** Dipakai test: pasang database tertentu sebagai database aktif. */
export const setDb = (d: Db) => {
  current = d;
};

/** Hapus database browser (untuk reset data demo). */
export const clearBrowserDb = () => idb("readwrite", (s) => s.delete(IDB_KEY));
