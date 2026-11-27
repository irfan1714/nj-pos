import type { BackupEntry } from "../services/types";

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
  /** Simpan salinan database (backup manual). Mengembalikan keterangan lokasi/nama file. */
  backup(): Promise<string>;
  /** Ekspor seluruh bytes file SQLite saat ini. */
  exportBytes(): Promise<Uint8Array>;
  /** Validasi & pulihkan database dari bytes file SQLite. */
  restoreBytes(bytes: Uint8Array): Promise<void>;
  /** Buat dan simpan backup ke penyimpanan backup (folder backups / IndexedDB / memori). */
  saveBackup(kind: "manual" | "auto", opts?: { keepAuto?: number; at?: string }): Promise<BackupEntry>;
  /** Daftar backup yang tersimpan, terbaru dulu. */
  listBackups(): Promise<BackupEntry[]>;
  /** Baca bytes salah satu backup berdasarkan id. */
  readBackup(id: string): Promise<Uint8Array>;
  /** Hapus salah satu backup tersimpan. */
  deleteBackup(id: string): Promise<void>;
}

const SQLITE_HEADER = "SQLite format 3\0";

export function isValidSqliteBytes(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length < 100) return false;
  for (let i = 0; i < SQLITE_HEADER.length; i++) {
    if (bytes[i] !== SQLITE_HEADER.charCodeAt(i)) return false;
  }
  return true;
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

function stampNow(at?: string) {
  if (at) return at.replace(/[: ]/g, "-");
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function createdNow(at?: string) {
  if (at) return at;
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function triggerBrowserDownload(bytes: Uint8Array, name: string) {
  if (typeof document === "undefined") return;
  const blob = new Blob([bytes as BlobPart], { type: "application/x-sqlite3" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------------------------------------------------------------- Tauri (desktop)

async function createTauriDb(): Promise<Db> {
  const { default: Database } = await import("@tauri-apps/plugin-sql");
  const { invoke } = await import("@tauri-apps/api/core");
  const { join } = await import("@tauri-apps/api/path");

  const openConn = async () => {
    const c = await Database.load("sqlite:noval-pos.db");
    await c.execute("PRAGMA foreign_keys = ON");
    await c.execute("PRAGMA journal_mode = WAL");
    return c;
  };
  let conn = await openConn();

  const pruneAuto = async (keepAuto: number) => {
    if (keepAuto <= 0) return;
    const all = await invoke<BackupEntry[]>("list_backup_files");
    const autos = all.filter((b) => b.kind === "auto");
    for (const old of autos.slice(keepAuto)) {
      await invoke("delete_backup_file", { name: old.name }).catch(() => undefined);
    }
  };

  const saveBackup = async (kind: "manual" | "auto", opts?: { keepAuto?: number; at?: string }): Promise<BackupEntry> => {
    const dir = await invoke<string>("ensure_backup_dir");
    const name = `backup-${kind}-${stampNow(opts?.at)}.db`;
    const file = await join(dir, name);
    await conn.execute(`VACUUM INTO ${sqlLiteral(file)}`);
    if (kind === "auto" && opts?.keepAuto) await pruneAuto(opts.keepAuto);
    const list = await invoke<BackupEntry[]>("list_backup_files");
    return (
      list.find((x) => x.name === name) ?? {
        id: name,
        name,
        created_at: createdNow(opts?.at),
        size: 0,
        kind,
        path: file,
      }
    );
  };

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
      const entry = await saveBackup("manual");
      return entry.path ?? entry.name;
    },
    async exportBytes() {
      const dir = await invoke<string>("ensure_backup_dir");
      const tmpName = `.export-${Date.now()}.db`;
      const tmpPath = await join(dir, tmpName);
      await conn.execute(`VACUUM INTO ${sqlLiteral(tmpPath)}`);
      const arr = await invoke<number[]>("read_and_remove_backup_file", { name: tmpName });
      return new Uint8Array(arr);
    },
    async restoreBytes(bytes) {
      if (!isValidSqliteBytes(bytes)) throw new Error("File bukan database SQLite yang valid");
      await conn.close();
      try {
        await invoke("restore_db_bytes", { bytes: Array.from(bytes) });
      } finally {
        conn = await openConn();
      }
    },
    saveBackup,
    async listBackups() {
      return invoke<BackupEntry[]>("list_backup_files");
    },
    async readBackup(id) {
      const arr = await invoke<number[]>("read_backup_file", { name: id });
      return new Uint8Array(arr);
    },
    async deleteBackup(id) {
      await invoke("delete_backup_file", { name: id });
    },
  };
}

// ---------------------------------------------------------------- Browser (sql.js)

const IDB_NAME = "noval-pos";
const IDB_KEY = "db";
const IDB_VERSION = 2;

interface StoredBackup extends BackupEntry {
  bytes: Uint8Array;
}

function openIdb(): Promise<IDBDatabase | undefined> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(undefined);
      const open = indexedDB.open(IDB_NAME, IDB_VERSION);
      open.onupgradeneeded = () => {
        const res = open.result;
        if (!res.objectStoreNames.contains("kv")) res.createObjectStore("kv");
        if (!res.objectStoreNames.contains("backups")) res.createObjectStore("backups", { keyPath: "id" });
      };
      open.onerror = () => resolve(undefined);
      open.onsuccess = () => resolve(open.result);
    } catch {
      resolve(undefined);
    }
  });
}

async function idb<T>(storeName: "kv" | "backups", mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T | undefined> {
  const conn = await openIdb();
  if (!conn) return undefined;
  return new Promise((resolve) => {
    try {
      const tx = conn.transaction(storeName, mode);
      const req = fn(tx.objectStore(storeName));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => resolve(undefined);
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
  const saved = opts.persist ? await idb<Uint8Array>("kv", "readonly", (s) => s.get(IDB_KEY)) : undefined;
  let db = saved ? new SQL.Database(saved) : new SQL.Database();
  db.run("PRAGMA foreign_keys = ON");

  // Penyimpanan backup di memori untuk mode test (`persist: false`).
  const memBackups = new Map<string, StoredBackup>();

  let timer: ReturnType<typeof setTimeout> | undefined;
  const persistNow = async () => {
    if (!opts.persist) return;
    clearTimeout(timer);
    const data = db.export();
    db.run("PRAGMA foreign_keys = ON"); // export() me-reset pragma
    await idb("kv", "readwrite", (s) => s.put(data, IDB_KEY));
  };
  const persist = () => {
    if (!opts.persist) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      void persistNow();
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

  const exportBytes = async (): Promise<Uint8Array> => {
    const data = db.export();
    db.run("PRAGMA foreign_keys = ON");
    return new Uint8Array(data);
  };

  const listBackups = async (): Promise<BackupEntry[]> => {
    const list: StoredBackup[] = opts.persist
      ? (await idb<StoredBackup[]>("backups", "readonly", (s) => s.getAll())) ?? []
      : [...memBackups.values()];
    return list
      .map(({ bytes: _b, ...meta }) => meta)
      .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
  };

  const deleteBackup = async (id: string) => {
    if (opts.persist) {
      await idb("backups", "readwrite", (s) => s.delete(id));
    } else {
      memBackups.delete(id);
    }
  };

  const saveBackup = async (kind: "manual" | "auto", bOpts?: { keepAuto?: number; at?: string }): Promise<BackupEntry> => {
    const bytes = await exportBytes();
    const created_at = createdNow(bOpts?.at);
    const uniq = Math.random().toString(36).slice(2, 6);
    const id = `${stampNow(bOpts?.at)}-${uniq}`;
    const name = `noval-pos-${kind}-${stampNow(bOpts?.at)}.db`;
    const record: StoredBackup = { id, name, created_at, size: bytes.byteLength, kind, bytes };
    if (opts.persist) {
      await idb("backups", "readwrite", (s) => s.put(record));
    } else {
      memBackups.set(id, record);
    }
    if (kind === "auto" && bOpts?.keepAuto && bOpts.keepAuto > 0) {
      const all = (await listBackups()).filter((x) => x.kind === "auto");
      for (const old of all.slice(bOpts.keepAuto)) await deleteBackup(old.id);
    }
    const { bytes: _b, ...meta } = record;
    return meta;
  };

  const readBackup = async (id: string): Promise<Uint8Array> => {
    const rec = opts.persist
      ? await idb<StoredBackup>("backups", "readonly", (s) => s.get(id))
      : memBackups.get(id);
    if (!rec) throw new Error("File backup tidak ditemukan");
    return new Uint8Array(rec.bytes);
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
      const entry = await saveBackup("manual");
      const bytes = await readBackup(entry.id);
      triggerBrowserDownload(bytes, entry.name);
      return entry.name;
    },
    exportBytes,
    async restoreBytes(bytes) {
      if (!isValidSqliteBytes(bytes)) throw new Error("File bukan database SQLite yang valid");
      let candidate: InstanceType<typeof SQL.Database>;
      try {
        candidate = new SQL.Database(new Uint8Array(bytes));
        const stmt = candidate.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('schema_migrations','products','settings')",
        );
        const found: string[] = [];
        try {
          while (stmt.step()) found.push(String(stmt.getAsObject().name));
        } finally {
          stmt.free();
        }
        if (found.length < 3) {
          candidate.close();
          throw new Error("File backup bukan database Noval POS yang valid");
        }
      } catch (e) {
        if (e instanceof Error && e.message.includes("Noval POS")) throw e;
        throw new Error("File backup rusak atau tidak dapat dibaca");
      }
      candidate.run("PRAGMA foreign_keys = ON");
      const prev = db;
      db = candidate;
      prev.close();
      await persistNow();
    },
    saveBackup,
    listBackups,
    readBackup,
    deleteBackup,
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
export const clearBrowserDb = () => idb("kv", "readwrite", (s) => s.delete(IDB_KEY));
