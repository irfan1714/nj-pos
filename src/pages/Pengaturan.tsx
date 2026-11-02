import { useEffect, useState } from "react";
import { useApp } from "../components/app-state";
import { PageHeader, errText, useToast } from "../components/ui";
import { saveSettings, type Settings } from "../services/settings";
import { verifyLedger } from "../services/stock";
import { clearBrowserDb, db, isTauri } from "../db/driver";
import { isEmpty, seedDemo } from "../db/seed";

export default function Pengaturan() {
  const { settings, refresh } = useApp();
  const toast = useToast();
  const [f, setF] = useState<Settings>(settings);
  const [empty, setEmpty] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  useEffect(() => setF(settings), [settings]);
  useEffect(() => {
    void isEmpty().then(setEmpty);
  }, []);
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));

  const save = async () => {
    try {
      await saveSettings(f);
      await refresh();
      toast("ok", "Pengaturan disimpan");
    } catch (e) {
      toast("error", errText(e));
    }
  };

  return (
    <div className="max-w-3xl p-6">
      <PageHeader title="Pengaturan" />

      <section className="panel p-5">
        <h2 className="font-bold">Toko & struk</h2>
        <div className="mt-4 grid grid-cols-2 gap-3">
          <Field id="st-name" label="Nama toko" value={f.store_name} onChange={(v) => set("store_name", v)} />
          <Field id="st-phone" label="No. telepon / WA" value={f.store_phone} onChange={(v) => set("store_phone", v)} />
          <div className="col-span-2">
            <Field id="st-addr" label="Alamat" value={f.store_address} onChange={(v) => set("store_address", v)} />
          </div>
          <Field id="st-pre" label="Awalan nomor nota" value={f.invoice_prefix} onChange={(v) => set("invoice_prefix", v.toUpperCase().replace(/[^A-Z0-9]/g, ""))} />
          <div className="col-span-2">
            <label className="label" htmlFor="st-foot">Pesan di bawah struk</label>
            <textarea id="st-foot" className="input min-h-20" value={f.receipt_footer} onChange={(e) => set("receipt_footer", e.target.value)} />
          </div>
        </div>
        <label className="mt-4 flex items-start gap-2">
          <input type="checkbox" className="mt-1" checked={f.allow_negative_stock === "1"} onChange={(e) => set("allow_negative_stock", e.target.checked ? "1" : "0")} />
          <span>
            Izinkan jual walau stok sistem habis
            <span className="block text-ink-soft">Berguna di awal pemakaian saat stok belum diinput semua. Stok akan tercatat minus sampai diopname.</span>
          </span>
        </label>
        <button className="btn-primary mt-5" onClick={save}>Simpan pengaturan</button>
      </section>

      <section className="panel mt-5 p-5">
        <h2 className="font-bold">Data</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            className="btn-outline"
            onClick={async () => {
              try {
                const where = await db().backup();
                toast("ok", isTauri() ? `Backup disimpan di ${where}` : `Backup diunduh: ${where}`);
              } catch (e) {
                toast("error", errText(e));
              }
            }}
          >
            Backup database
          </button>
          <button
            className="btn-outline"
            onClick={async () => {
              const bad = await verifyLedger();
              toast(bad.length ? "error" : "ok", bad.length ? `Stok tidak cocok dengan kartu stok: ${bad.map((b) => b.name).join(", ")}` : "Semua stok cocok dengan kartu stok");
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
          <div className="mt-5 rounded-lg bg-page p-4">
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
    </div>
  );
}

const Field = ({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (v: string) => void }) => (
  <div>
    <label className="label" htmlFor={id}>{label}</label>
    <input id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)} />
  </div>
);
