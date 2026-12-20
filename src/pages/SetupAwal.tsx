import { useState, type FormEvent } from "react";
import { CheckCircle2, KeyRound, Store, UserPlus } from "lucide-react";
import { useApp } from "../components/app-state";
import { errText, useToast } from "../components/ui";
import { completeInitialSetup, skipInitialSetup } from "../services/onboarding";

export default function SetupAwal() {
  const { settings, setUser, refresh } = useApp();
  const toast = useToast();

  const [storeName, setStoreName] = useState(settings.store_name || "NOVAL JAYA");
  const [storePhone, setStorePhone] = useState(settings.store_phone || "");
  const [storeAddress, setStoreAddress] = useState(settings.store_address || "");
  const [invoiceBank, setInvoiceBank] = useState(settings.invoice_bank || "");
  const [receiptWidth, setReceiptWidth] = useState<"58" | "80">(settings.receipt_width === "80" ? "80" : "58");
  const [invoicePaper, setInvoicePaper] = useState<"A4" | "A5">(settings.invoice_paper === "A5" ? "A5" : "A4");

  const [ownerName, setOwnerName] = useState("Pemilik Noval Jaya");
  const [ownerPassword, setOwnerPassword] = useState("");
  const [ownerConfirm, setOwnerConfirm] = useState("");

  const [addCashier, setAddCashier] = useState(false);
  const [cashierName, setCashierName] = useState("");
  const [cashierUsername, setCashierUsername] = useState("kasir");
  const [cashierPassword, setCashierPassword] = useState("");

  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (ownerPassword !== ownerConfirm) {
      setError("Konfirmasi kata sandi pemilik tidak cocok");
      return;
    }
    setBusy(true);
    try {
      const user = await completeInitialSetup({
        store_name: storeName,
        store_phone: storePhone,
        store_address: storeAddress,
        invoice_bank: invoiceBank,
        receipt_width: receiptWidth,
        invoice_paper: invoicePaper,
        ownerName,
        ownerPassword,
        cashier: addCashier
          ? { name: cashierName, username: cashierUsername, password: cashierPassword }
          : null,
      });
      setUser(user);
      await refresh();
      toast("ok", "Pengaturan awal selesai — Noval POS siap digunakan!");
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const skip = async () => {
    setBusy(true);
    try {
      await skipInitialSetup();
      await refresh();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-full items-center justify-center bg-page p-6">
      <form className="panel w-full max-w-2xl p-6 shadow-lift" onSubmit={submit}>
        <div className="flex items-center gap-3 border-b border-line pb-4">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-pandan-600 text-lg font-extrabold tracking-tight text-white">
            NJ
          </div>
          <div>
            <h1 className="text-xl font-extrabold tracking-tight">Selamat Datang di Noval POS</h1>
            <p className="text-sm text-ink-soft">
              Pengaturan singkat khusus <b>Toko Noval Jaya</b> — cukup sekali saat pertama dipasang.
            </p>
          </div>
        </div>

        <div className="mt-5 grid gap-5">
          <section className="rounded-xl bg-page p-4 ring-1 ring-line">
            <div className="flex items-center gap-2 font-bold">
              <Store size={16} className="text-pandan-600" /> 1. Profil Toko & Kertas Cetak
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <div>
                <label className="label" htmlFor="su-name">Nama toko</label>
                <input
                  id="su-name"
                  className="input bg-white"
                  value={storeName}
                  onChange={(e) => setStoreName(e.target.value)}
                />
              </div>
              <div>
                <label className="label" htmlFor="su-phone">No. telepon / WA</label>
                <input
                  id="su-phone"
                  className="input bg-white"
                  placeholder="mis. 0812-xxxx-xxxx"
                  value={storePhone}
                  onChange={(e) => setStorePhone(e.target.value)}
                />
              </div>
              <div className="col-span-2">
                <label className="label" htmlFor="su-addr">Alamat toko (tampil di struk & faktur)</label>
                <textarea
                  id="su-addr"
                  className="input min-h-16 bg-white"
                  placeholder="Jl. ..."
                  value={storeAddress}
                  onChange={(e) => setStoreAddress(e.target.value)}
                />
              </div>
              <div>
                <label className="label" htmlFor="su-rw">Lebar kertas struk thermal</label>
                <select
                  id="su-rw"
                  className="input bg-white"
                  value={receiptWidth}
                  onChange={(e) => setReceiptWidth(e.target.value === "80" ? "80" : "58")}
                >
                  <option value="58">58 mm (printer kecil)</option>
                  <option value="80">80 mm</option>
                </select>
              </div>
              <div>
                <label className="label" htmlFor="su-paper">Ukuran kertas faktur & surat jalan</label>
                <select
                  id="su-paper"
                  className="input bg-white"
                  value={invoicePaper}
                  onChange={(e) => setInvoicePaper(e.target.value === "A5" ? "A5" : "A4")}
                >
                  <option value="A4">A4 tegak</option>
                  <option value="A5">A5 mendatar</option>
                </select>
              </div>
              <div className="col-span-2">
                <label className="label" htmlFor="su-bank">Rekening transfer di faktur (opsional)</label>
                <textarea
                  id="su-bank"
                  className="input min-h-14 bg-white"
                  placeholder={"BCA 1234567890 a.n. Noval Jaya"}
                  value={invoiceBank}
                  onChange={(e) => setInvoiceBank(e.target.value)}
                />
              </div>
            </div>
          </section>

          <section className="rounded-xl bg-page p-4 ring-1 ring-line">
            <div className="flex items-center gap-2 font-bold">
              <KeyRound size={16} className="text-pandan-600" /> 2. Amankan Akun Pemilik (username: <span className="num">owner</span>)
            </div>
            <p className="mt-1 text-xs text-ink-soft">
              Buat kata sandi / PIN pemilik agar laporan, harga khusus, dan pengaturan toko tetap aman.
            </p>
            <div className="mt-3 grid grid-cols-3 gap-3">
              <div>
                <label className="label" htmlFor="su-oname">Nama pemilik</label>
                <input
                  id="su-oname"
                  className="input bg-white"
                  value={ownerName}
                  onChange={(e) => setOwnerName(e.target.value)}
                />
              </div>
              <div>
                <label className="label" htmlFor="su-opw">Kata sandi / PIN baru</label>
                <input
                  id="su-opw"
                  type="password"
                  className="input bg-white"
                  placeholder="Minimal 4 karakter"
                  autoComplete="new-password"
                  value={ownerPassword}
                  onChange={(e) => setOwnerPassword(e.target.value)}
                />
              </div>
              <div>
                <label className="label" htmlFor="su-ocnf">Ulangi kata sandi</label>
                <input
                  id="su-ocnf"
                  type="password"
                  className="input bg-white"
                  placeholder="Ketik ulang"
                  autoComplete="new-password"
                  value={ownerConfirm}
                  onChange={(e) => setOwnerConfirm(e.target.value)}
                />
              </div>
            </div>
          </section>

          <section className="rounded-xl bg-page p-4 ring-1 ring-line">
            <label className="flex cursor-pointer items-center gap-2 font-bold">
              <input
                type="checkbox"
                checked={addCashier}
                onChange={(e) => setAddCashier(e.target.checked)}
              />
              <UserPlus size={16} className="text-pandan-600" />
              <span>3. Sekalian buat akun Kasir pertama (opsional)</span>
            </label>
            {addCashier && (
              <div className="mt-3 grid grid-cols-3 gap-3">
                <div>
                  <label className="label" htmlFor="su-cname">Nama kasir</label>
                  <input
                    id="su-cname"
                    className="input bg-white"
                    placeholder="mis. Siti"
                    value={cashierName}
                    onChange={(e) => setCashierName(e.target.value)}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="su-cuser">Username</label>
                  <input
                    id="su-cuser"
                    className="input bg-white"
                    placeholder="kasir"
                    value={cashierUsername}
                    onChange={(e) => setCashierUsername(e.target.value)}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="su-cpw">Kata sandi / PIN</label>
                  <input
                    id="su-cpw"
                    type="password"
                    className="input bg-white"
                    placeholder="Minimal 4 karakter"
                    autoComplete="new-password"
                    value={cashierPassword}
                    onChange={(e) => setCashierPassword(e.target.value)}
                  />
                </div>
              </div>
            )}
          </section>
        </div>

        {error && (
          <p className="mt-4 rounded-lg bg-cabai-50 px-3 py-2 text-sm font-semibold text-cabai-600">
            {error}
          </p>
        )}

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
          <button type="button" className="btn-ghost text-sm" disabled={busy} onClick={() => void skip()}>
            Lewati dulu, atur nanti
          </button>
          <button type="submit" className="btn-primary h-11 px-5" disabled={busy}>
            <CheckCircle2 size={16} /> Simpan & Mulai Pakai
          </button>
        </div>
      </form>
    </div>
  );
}
