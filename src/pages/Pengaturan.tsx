import { useCallback, useEffect, useRef, useState } from "react";
import { Download, Plus, RefreshCw, RotateCcw, Search, Shield, Trash2, Upload } from "lucide-react";
import { useApp } from "../components/app-state";
import { Empty, Modal, PageHeader, errText, useToast } from "../components/ui";
import { clearBrowserDb, isTauri } from "../db/driver";
import { isEmpty, seedDemo } from "../db/seed";
import { AUDIT_ACTION_LABEL, listAuditLogs } from "../services/audit";
import { listUsers, saveUser, type UserInput } from "../services/auth";
import {
  createManualBackup,
  deleteBackup,
  downloadBytes,
  listBackups,
  readBackupBytes,
  restoreFromBackupId,
  restoreFromBytes,
  runAutoBackup,
} from "../services/backup";
import { ROLE_LABEL } from "../services/session";
import { saveSettings, type Settings } from "../services/settings";
import { checkForAppUpdate } from "../services/updater";
import { verifyBatches } from "../services/batches";
import { verifyLedger } from "../services/stock";
import type { AuditAction, AuditLog, BackupEntry, Role, User } from "../services/types";
import { addDays, fmtDateTime, todayLocal } from "../lib/time";

type Tab = "toko" | "backup" | "pengguna" | "audit";

export default function Pengaturan() {
  const [tab, setTab] = useState<Tab>("toko");
  return (
    <div className="max-w-5xl p-6">
      <PageHeader title="Pengaturan" sub="Profil toko, jadwal backup & pemulihan, pengguna & role, serta audit log." />
      <div role="tablist" className="mb-5 flex gap-1 border-b border-line">
        {([
          ["toko", "Toko & dokumen"],
          ["backup", "Backup & pemulihan"],
          ["pengguna", "Pengguna & role"],
          ["audit", "Audit log"],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-semibold ${
              tab === id ? "border-pandan-600 text-ink" : "border-transparent text-ink-mute hover:text-ink"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "toko" && (
        <>
          <TokoTab />
          <AppUpdateCard />
        </>
      )}
      {tab === "backup" && <BackupTab />}
      {tab === "pengguna" && <PenggunaTab />}
      {tab === "audit" && <AuditTab />}
    </div>
  );
}

// ---------------------------------------------------------------- Tab 1: Toko & dokumen

function TokoTab() {
  const { settings, refresh } = useApp();
  const toast = useToast();
  const [f, setF] = useState<Settings>(settings);
  useEffect(() => setF(settings), [settings]);
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));

  const save = async () => {
    try {
      await saveSettings({
        store_name: f.store_name,
        store_phone: f.store_phone,
        store_address: f.store_address,
        invoice_prefix: f.invoice_prefix,
        receipt_width: f.receipt_width,
        receipt_footer: f.receipt_footer,
        invoice_paper: f.invoice_paper,
        invoice_bank: f.invoice_bank,
        invoice_note: f.invoice_note,
        allow_sale_edit: f.allow_sale_edit,
        allow_negative_stock: f.allow_negative_stock,
      });
      await refresh();
      toast("ok", "Pengaturan disimpan");
    } catch (e) {
      toast("error", errText(e));
    }
  };

  return (
    <section className="panel max-w-3xl p-5">
      <h2 className="font-bold">Toko & dokumen</h2>
      <div className="mt-4 grid grid-cols-2 gap-3">
        <Field id="st-name" label="Nama toko" value={f.store_name} onChange={(v) => set("store_name", v)} />
        <Field id="st-phone" label="No. telepon / WA" value={f.store_phone} onChange={(v) => set("store_phone", v)} />
        <div className="col-span-2">
          <label className="label" htmlFor="st-addr">Alamat (tekan Enter untuk pindah baris, tampil sama persis di struk & faktur)</label>
          <textarea id="st-addr" className="input min-h-20" value={f.store_address} onChange={(e) => set("store_address", e.target.value)} />
        </div>
        <Field id="st-pre" label="Awalan nomor nota" value={f.invoice_prefix} onChange={(v) => set("invoice_prefix", v.toUpperCase().replace(/[^A-Z0-9]/g, ""))} />
        <div>
          <label className="label" htmlFor="st-rw">Lebar kertas struk</label>
          <select id="st-rw" className="input" value={f.receipt_width} onChange={(e) => set("receipt_width", e.target.value)}>
            <option value="58">58 mm (printer kecil)</option>
            <option value="80">80 mm</option>
          </select>
        </div>
        <div className="col-span-2">
          <label className="label" htmlFor="st-foot">Pesan di bawah struk</label>
          <textarea id="st-foot" className="input min-h-20" value={f.receipt_footer} onChange={(e) => set("receipt_footer", e.target.value)} />
        </div>
      </div>

      <h3 className="mt-6 font-bold">Faktur & surat jalan (pesanan kirim)</h3>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <div>
          <label className="label" htmlFor="st-paper">Ukuran kertas</label>
          <select id="st-paper" className="input" value={f.invoice_paper} onChange={(e) => set("invoice_paper", e.target.value)}>
            <option value="A4">A4 tegak</option>
            <option value="A5">A5 mendatar (setengah A4)</option>
          </select>
        </div>
        <div className="col-span-2">
          <label className="label" htmlFor="st-bank">Rekening untuk transfer (boleh beberapa baris)</label>
          <textarea id="st-bank" className="input min-h-16" placeholder={"BCA 1234567890 a.n. Noval\nBRI 0987654321 a.n. Noval"} value={f.invoice_bank} onChange={(e) => set("invoice_bank", e.target.value)} />
        </div>
        <div className="col-span-2">
          <label className="label" htmlFor="st-inote">Catatan di bawah faktur</label>
          <textarea id="st-inote" className="input min-h-16" value={f.invoice_note} onChange={(e) => set("invoice_note", e.target.value)} />
        </div>
      </div>
      <label className="mt-4 flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={f.allow_sale_edit === "1"} onChange={(e) => set("allow_sale_edit", e.target.checked ? "1" : "0")} />
        <span>
          Izinkan edit nota yang sudah selesai (khusus Pemilik)
          <span className="block text-ink-soft">Dari Penjualan → Riwayat → Edit. Versi lama tetap tersimpan, stok & selisih uang dicatat otomatis.</span>
        </span>
      </label>
      <label className="mt-4 flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={f.allow_negative_stock === "1"} onChange={(e) => set("allow_negative_stock", e.target.checked ? "1" : "0")} />
        <span>
          Izinkan jual walau stok sistem habis
          <span className="block text-ink-soft">Berguna di awal pemakaian saat stok belum diinput semua. Stok akan tercatat minus sampai diopname.</span>
        </span>
      </label>
      <button className="btn-primary mt-5" onClick={save}>Simpan pengaturan</button>
    </section>
  );
}

function AppUpdateCard() {
  const { appVersion, availableUpdate, setAvailableUpdate } = useApp();
  const toast = useToast();
  const [checking, setChecking] = useState(false);
  const [statusNote, setStatusNote] = useState<string>("");
  const [installingPct, setInstallingPct] = useState<number | null | "idle">("idle");

  const doCheck = async () => {
    setChecking(true);
    setStatusNote("");
    try {
      const res = await checkForAppUpdate();
      if (res.status === "available") {
        setAvailableUpdate(res.update);
        setStatusNote(`Versi baru v${res.update.version} tersedia.`);
      } else if (res.status === "up-to-date") {
        setAvailableUpdate(null);
        setStatusNote(`Aplikasi sudah menggunakan versi terbaru (v${res.currentVersion}).`);
      } else {
        setStatusNote(res.reason);
      }
    } finally {
      setChecking(false);
    }
  };

  const doInstall = async () => {
    if (!availableUpdate || installingPct !== "idle") return;
    setInstallingPct(0);
    try {
      await availableUpdate.install((pct) => setInstallingPct(pct));
    } catch (e) {
      setInstallingPct("idle");
      toast("error", errText(e));
    }
  };

  return (
    <section className="panel mt-5 max-w-3xl p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-bold">Aplikasi & pembaruan</h2>
          <p className="mt-0.5 text-sm text-ink-soft">
            Noval POS <b className="num">v{appVersion}</b> · Database transaksi dan stok tersimpan terpisah sehingga tetap aman saat aplikasi diperbarui.
          </p>
        </div>
        <button className="btn-outline" disabled={checking || installingPct !== "idle"} onClick={() => void doCheck()}>
          <RefreshCw size={15} className={checking ? "animate-spin" : ""} />{" "}
          {checking ? "Memeriksa…" : "Cek pembaruan"}
        </button>
      </div>

      {statusNote && !availableUpdate && (
        <p className="mt-3 rounded-lg bg-page px-3 py-2 text-sm text-ink-soft">{statusNote}</p>
      )}

      {availableUpdate && (
        <div className="mt-4 rounded-xl bg-pandan-50 p-4 ring-1 ring-pandan-100">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-bold text-pandan-700">Versi baru tersedia: v{availableUpdate.version}</div>
              {availableUpdate.body && (
                <p className="mt-1 whitespace-pre-line text-sm text-ink-soft">{availableUpdate.body}</p>
              )}
            </div>
            <button
              className="btn-primary"
              disabled={installingPct !== "idle"}
              onClick={() => void doInstall()}
            >
              <Download size={16} />{" "}
              {installingPct === "idle"
                ? "Perbarui & mulai ulang"
                : installingPct === null
                  ? "Mengunduh pembaruan…"
                  : `Mengunduh ${installingPct}%…`}
            </button>
          </div>
          {installingPct !== "idle" && (
            <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-white">
              <div
                className="h-full bg-pandan-600 transition-all"
                style={{ width: `${installingPct ?? 50}%` }}
              />
            </div>
          )}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- Tab 2: Backup & pemulihan

const fmtSize = (n: number) =>
  n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;

function BackupTab() {
  const { settings, refresh } = useApp();
  const toast = useToast();
  const [f, setF] = useState<Settings>(settings);
  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [empty, setEmpty] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmRestore, setConfirmRestore] = useState<{ kind: "id"; entry: BackupEntry } | { kind: "file"; name: string; bytes: Uint8Array } | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => setF(settings), [settings]);
  const load = useCallback(async () => {
    const [b, e] = await Promise.all([listBackups(), isEmpty()]);
    setBackups(b);
    setEmpty(e);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));

  const saveSchedule = async () => {
    try {
      await saveSettings({
        auto_backup_enabled: f.auto_backup_enabled,
        auto_backup_interval_hours: f.auto_backup_interval_hours,
        auto_backup_on_shift_close: f.auto_backup_on_shift_close,
        auto_backup_keep: f.auto_backup_keep,
      });
      await refresh();
      toast("ok", "Jadwal backup otomatis disimpan");
    } catch (e) {
      toast("error", errText(e));
    }
  };

  const doRestore = async () => {
    if (!confirmRestore) return;
    setBusy(true);
    try {
      if (confirmRestore.kind === "id") {
        await restoreFromBackupId(confirmRestore.entry.id);
      } else {
        await restoreFromBytes(confirmRestore.bytes, confirmRestore.name);
      }
      setConfirmRestore(null);
      await refresh();
      await load();
      toast("ok", "Database berhasil dipulihkan");
    } catch (e) {
      toast("error", errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid max-w-4xl gap-5">
      <section className="panel p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-bold">Jadwal backup otomatis</h2>
            <p className="mt-0.5 text-sm text-ink-soft">
              Backup berjalan otomatis saat aplikasi dibuka / sedang dipakai sesuai interval, dan bisa dijalankan otomatis saat tutup shift.
            </p>
          </div>
          {settings.last_auto_backup_at && (
            <span className="num rounded-lg bg-pandan-50 px-3 py-1 text-xs font-semibold text-pandan-700 ring-1 ring-pandan-100">
              Terakhir otomatis: {fmtDateTime(settings.last_auto_backup_at)}
            </span>
          )}
        </div>

        <div className="mt-4 grid gap-3">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={f.auto_backup_enabled === "1"} onChange={(e) => set("auto_backup_enabled", e.target.checked ? "1" : "0")} />
            <span className="font-semibold">Aktifkan backup otomatis terjadwal</span>
          </label>
          <div className="grid max-w-xl grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="bk-int">Interval jadwal</label>
              <select id="bk-int" className="input" value={f.auto_backup_interval_hours} onChange={(e) => set("auto_backup_interval_hours", e.target.value)}>
                <option value="6">Setiap 6 jam</option>
                <option value="12">Setiap 12 jam</option>
                <option value="24">Setiap hari (24 jam)</option>
                <option value="168">Setiap minggu (7 hari)</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="bk-keep">Simpan backup otomatis terakhir</label>
              <select id="bk-keep" className="input" value={f.auto_backup_keep} onChange={(e) => set("auto_backup_keep", e.target.value)}>
                <option value="5">5 file</option>
                <option value="10">10 file</option>
                <option value="20">20 file</option>
                <option value="30">30 file</option>
              </select>
            </div>
          </div>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={f.auto_backup_on_shift_close === "1"} onChange={(e) => set("auto_backup_on_shift_close", e.target.checked ? "1" : "0")} />
            <span>Buat backup otomatis setiap kali shift ditutup</span>
          </label>
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          <button className="btn-primary" onClick={saveSchedule}>Simpan jadwal</button>
          <button
            className="btn-outline"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const entry = await runAutoBackup({ reason: "uji jadwal" });
                await refresh();
                await load();
                toast("ok", `Backup otomatis disimpan: ${entry.name}`);
              } catch (e) {
                toast("error", errText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Jalankan backup otomatis sekarang
          </button>
        </div>
      </section>

      <section className="panel p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-bold">Backup & pemulihan database</h2>
            <p className="mt-0.5 text-sm text-ink-soft">
              {isTauri()
                ? "File backup disimpan di folder backups dalam direktori data aplikasi."
                : "Di mode browser, salinan tersimpan di IndexedDB dan dapat diunduh sebagai file .db."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              className="btn-primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const entry = await createManualBackup({ download: !isTauri() });
                  await load();
                  toast("ok", isTauri() ? `Backup disimpan di ${entry.path ?? entry.name}` : `Backup disimpan & diunduh: ${entry.name}`);
                } catch (e) {
                  toast("error", errText(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Download size={16} /> Backup sekarang
            </button>
            <button className="btn-outline" disabled={busy} onClick={() => fileRef.current?.click()}>
              <Upload size={16} /> Pulihkan dari file .db…
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".db,.sqlite,.sqlite3"
              className="hidden"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                const bytes = new Uint8Array(await file.arrayBuffer());
                setConfirmRestore({ kind: "file", name: file.name, bytes });
              }}
            />
          </div>
        </div>

        <div className="mt-4 overflow-hidden rounded-xl ring-1 ring-line">
          <table className="w-full">
            <thead className="bg-page">
              <tr>
                <th className="th">Nama file</th>
                <th className="th">Jenis</th>
                <th className="th">Waktu</th>
                <th className="th text-right">Ukuran</th>
                <th className="th text-right">Aksi</th>
              </tr>
            </thead>
            <tbody>
              {backups.map((b) => (
                <tr key={b.id}>
                  <td className="td num font-semibold">{b.name}</td>
                  <td className="td">
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${
                        b.kind === "auto"
                          ? "bg-pandan-50 text-pandan-700 ring-pandan-100"
                          : "bg-page text-ink-soft ring-line"
                      }`}
                    >
                      {b.kind === "auto" ? "Otomatis" : "Manual"}
                    </span>
                  </td>
                  <td className="td num text-ink-soft">{b.created_at.includes("-") ? fmtDateTime(b.created_at) : b.created_at}</td>
                  <td className="td num text-right text-ink-soft">{fmtSize(b.size)}</td>
                  <td className="td text-right">
                    <div className="flex justify-end gap-1">
                      <button
                        className="btn-ghost px-2 py-1 text-xs"
                        title="Unduh file backup"
                        onClick={async () => {
                          try {
                            const bytes = await readBackupBytes(b.id);
                            downloadBytes(bytes, b.name);
                          } catch (e) {
                            toast("error", errText(e));
                          }
                        }}
                      >
                        <Download size={14} /> Unduh
                      </button>
                      <button
                        className="btn-outline px-2 py-1 text-xs"
                        onClick={() => setConfirmRestore({ kind: "id", entry: b })}
                      >
                        <RotateCcw size={14} /> Pulihkan
                      </button>
                      <button
                        className="rounded p-1.5 text-ink-mute hover:bg-cabai-50 hover:text-cabai-500"
                        title="Hapus backup"
                        aria-label="Hapus backup"
                        onClick={async () => {
                          try {
                            await deleteBackup(b.id);
                            await load();
                            toast("ok", "Backup dihapus");
                          } catch (e) {
                            toast("error", errText(e));
                          }
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {backups.length === 0 && <Empty title="Belum ada file backup tersimpan">Tekan Backup sekarang untuk membuat salinan pertama.</Empty>}
        </div>
      </section>

      <section className="panel p-5">
        <h2 className="font-bold">Pemeliharaan data</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            className="btn-outline"
            onClick={async () => {
              const [badLedger, badBatch] = await Promise.all([verifyLedger(), verifyBatches()]);
              if (badLedger.length) {
                toast("error", `Stok tidak cocok dengan kartu stok: ${badLedger.map((b) => b.name).join(", ")}`);
              } else if (badBatch.length) {
                toast("error", `Stok tidak cocok dengan total batch: ${badBatch.map((b) => b.name).join(", ")}`);
              } else {
                toast("ok", "Semua stok cocok dengan kartu stok dan batch");
              }
            }}
          >
            Cek konsistensi stok
          </button>
          {empty && (
            <button
              className="btn-outline"
              onClick={async () => {
                await seedDemo(true);
                setEmpty(false);
                toast("ok", "Data contoh ditambahkan");
              }}
            >
              Isi data contoh
            </button>
          )}
        </div>
        {!isTauri() && (
          <div className="mt-4 rounded-lg bg-page p-4">
            <p className="text-ink-soft">
              Ini versi demo di browser: data tersimpan di browser ini saja. Di aplikasi desktop, data tersimpan di file SQLite di komputer toko.
            </p>
            {confirmReset ? (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="font-semibold">Hapus semua data demo dan mulai ulang?</span>
                <button
                  className="btn-danger"
                  onClick={async () => {
                    await clearBrowserDb();
                    setTimeout(() => location.reload(), 400);
                  }}
                >
                  Ya, hapus
                </button>
                <button className="btn-ghost" onClick={() => setConfirmReset(false)}>Batal</button>
              </div>
            ) : (
              <button className="btn-danger mt-3" onClick={() => setConfirmReset(true)}>
                Reset data demo
              </button>
            )}
          </div>
        )}
      </section>

      {confirmRestore && (
        <Modal
          title="Konfirmasi pemulihan database"
          onClose={() => setConfirmRestore(null)}
          footer={
            <>
              <button className="btn-ghost" onClick={() => setConfirmRestore(null)}>Batal</button>
              <button className="btn-danger" disabled={busy} onClick={doRestore}>
                Ya, pulihkan sekarang
              </button>
            </>
          }
        >
          <p>
            Database saat ini akan diganti dengan isi dari{" "}
            <b className="num">{confirmRestore.kind === "id" ? confirmRestore.entry.name : confirmRestore.name}</b>.
          </p>
          <p className="mt-2 text-sm text-ink-soft">
            Perubahan data setelah waktu backup tersebut akan hilang. Pastikan Anda sudah membuat backup data saat ini bila diperlukan.
          </p>
        </Modal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Tab 3: Pengguna & role

function PenggunaTab() {
  const { user: me, refresh } = useApp();
  const toast = useToast();
  const [rows, setRows] = useState<User[]>([]);
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<User | "new" | null>(null);

  const load = useCallback(async () => setRows(await listUsers({ includeInactive: showInactive })), [showInactive]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="grid max-w-4xl gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-ink-soft">
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
          Tampilkan akun nonaktif
        </label>
        <button className="btn-primary" onClick={() => setEditing("new")}>
          <Plus size={16} /> Tambah pengguna
        </button>
      </div>

      <div className="panel overflow-hidden">
        <table className="w-full">
          <thead className="bg-page">
            <tr>
              <th className="th">Nama</th>
              <th className="th">Username</th>
              <th className="th">Role</th>
              <th className="th">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.id} className="cursor-pointer hover:bg-page" onClick={() => setEditing(u)}>
                <td className={`td font-semibold ${u.active ? "" : "text-ink-mute line-through"}`}>
                  {u.name}
                  {me?.id === u.id && <span className="ml-2 rounded bg-pandan-50 px-1.5 py-0.5 text-xs text-pandan-700">Anda</span>}
                </td>
                <td className="td num text-ink-soft">{u.username}</td>
                <td className="td">
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${
                      u.role === "owner"
                        ? "bg-kunyit-100 text-kunyit-700 ring-kunyit-500/30"
                        : u.role === "kasir"
                          ? "bg-pandan-50 text-pandan-700 ring-pandan-100"
                          : "bg-sky-100 text-sky-800 ring-sky-300"
                    }`}
                  >
                    {ROLE_LABEL[u.role]}
                  </span>
                </td>
                <td className="td text-sm text-ink-soft">{u.active ? "Aktif" : "Nonaktif"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <section className="panel p-5">
        <div className="flex items-center gap-2 font-bold">
          <Shield size={16} /> Hak akses per role
        </div>
        <div className="mt-3 grid grid-cols-3 gap-3 text-sm">
          <div className="rounded-lg bg-page p-3">
            <div className="font-bold text-kunyit-700">Pemilik (owner)</div>
            <p className="mt-1 text-ink-soft">Akses penuh: semua menu, edit/revisi nota selesai, ubah harga jual & harga khusus, laporan, backup/restore, pengguna, dan audit log.</p>
          </div>
          <div className="rounded-lg bg-page p-3">
            <div className="font-bold text-pandan-700">Kasir (kasir)</div>
            <p className="mt-1 text-ink-soft">Penjualan (kasir, riwayat, batal di shift buka, retur), pelanggan & terima piutang (harga khusus hanya lihat), dan shift.</p>
          </div>
          <div className="rounded-lg bg-page p-3">
            <div className="font-bold text-sky-800">Gudang (gudang)</div>
            <p className="mt-1 text-ink-soft">Pembelian (supplier, PO, penerimaan, hutang), Produk (kelola satuan & barcode tanpa ubah harga jual lama), dan Stok (barang masuk, repack, batch, opname).</p>
          </div>
        </div>
      </section>

      {editing && (
        <UserFormModal
          user={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            toast("ok", "Pengguna disimpan");
            await load();
            await refresh();
          }}
        />
      )}
    </div>
  );
}

function UserFormModal({ user, onClose, onSaved }: { user?: User; onClose: () => void; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const [f, setF] = useState<UserInput>({
    id: user?.id,
    username: user?.username ?? "",
    name: user?.name ?? "",
    role: user?.role ?? "kasir",
    password: "",
    active: user ? !!user.active : true,
  });
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      await saveUser(f);
      await onSaved();
    } catch (e) {
      toast("error", errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={user ? `Ubah akun ${user.name}` : "Pengguna baru"}
      onClose={onClose}
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>Batal</button>
          <button className="btn-primary" disabled={busy} onClick={submit}>Simpan</button>
        </>
      }
    >
      <div className="grid gap-3">
        <div>
          <label className="label" htmlFor="u-name">Nama lengkap (tampil di shift & audit log)</label>
          <input id="u-name" className="input" autoFocus value={f.name} onChange={(e) => setF((x) => ({ ...x, name: e.target.value }))} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor="u-un">Username</label>
            <input id="u-un" className="input" value={f.username} onChange={(e) => setF((x) => ({ ...x, username: e.target.value }))} placeholder="mis. siti" />
          </div>
          <div>
            <label className="label" htmlFor="u-role">Role</label>
            <select id="u-role" className="input" value={f.role} onChange={(e) => setF((x) => ({ ...x, role: e.target.value as Role }))}>
              <option value="owner">Pemilik (owner)</option>
              <option value="kasir">Kasir (kasir)</option>
              <option value="gudang">Gudang (gudang)</option>
            </select>
          </div>
        </div>
        <div>
          <label className="label" htmlFor="u-pw">
            {user ? "Kata sandi / PIN baru (kosongkan jika tidak diganti)" : "Kata sandi / PIN (minimal 4 karakter)"}
          </label>
          <input id="u-pw" type="password" className="input" value={f.password ?? ""} onChange={(e) => setF((x) => ({ ...x, password: e.target.value }))} />
        </div>
        {user && (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={f.active} onChange={(e) => setF((x) => ({ ...x, active: e.target.checked }))} />
            Akun aktif
          </label>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Tab 4: Audit log

function AuditTab() {
  const [from, setFrom] = useState(addDays(todayLocal(), -6));
  const [to, setTo] = useState(todayLocal());
  const [action, setAction] = useState("");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<AuditLog[]>([]);

  const load = useCallback(async () => {
    setRows(await listAuditLogs({ from, to, action: action || undefined, search: q }));
  }, [from, to, action, q]);
  useEffect(() => {
    void load();
  }, [load]);

  const actions = Object.entries(AUDIT_ACTION_LABEL) as [AuditAction, string][];

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <div>
          <label className="label" htmlFor="al-from">Dari</label>
          <input id="al-from" type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="al-to">Sampai</label>
          <input id="al-to" type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="al-act">Jenis aksi</label>
          <select id="al-act" className="input" value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="">Semua aksi</option>
            {actions.map(([k, label]) => (
              <option key={k} value={k}>{label}</option>
            ))}
          </select>
        </div>
        <div className="relative w-72">
          <Search size={16} className="pointer-events-none absolute left-3 top-[34px] text-ink-mute" />
          <label className="label" htmlFor="al-q">Cari</label>
          <input id="al-q" className="input pl-9" placeholder="Pengguna, nota, produk…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>

      <div className="panel overflow-hidden">
        <table className="w-full">
          <thead className="bg-page">
            <tr>
              <th className="th w-36">Waktu</th>
              <th className="th w-40">Pengguna</th>
              <th className="th w-44">Aksi</th>
              <th className="th">Ringkasan</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="td num text-ink-soft">{fmtDateTime(r.created_at)}</td>
                <td className="td">
                  <div className="font-semibold">{r.user_name ?? "Sistem"}</div>
                  {r.user_role && <div className="text-xs text-ink-mute">{ROLE_LABEL[r.user_role as Role] ?? r.user_role}</div>}
                </td>
                <td className="td">
                  <span className="rounded-full bg-page px-2 py-0.5 text-xs font-semibold text-ink-soft ring-1 ring-line">
                    {AUDIT_ACTION_LABEL[r.action as AuditAction] ?? r.action}
                  </span>
                </td>
                <td className="td text-sm">{r.summary}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <Empty title="Belum ada catatan audit di rentang ini">Aksi sensitif seperti void, ubah harga, opname, retur, dan backup otomatis tercatat di sini.</Empty>}
      </div>
    </div>
  );
}

const Field = ({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (v: string) => void }) => (
  <div>
    <label className="label" htmlFor={id}>{label}</label>
    <input id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)} />
  </div>
);
