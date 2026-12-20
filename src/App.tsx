import { useEffect, useMemo, useState, type ComponentType } from "react";
import { BarChart3, Boxes, ClipboardList, Clock, Download, KeyRound, LogOut, Package, Settings as Gear, ShoppingCart, Users, X } from "lucide-react";
import { useApp } from "./components/app-state";
import { Modal, errText, useToast } from "./components/ui";
import { changeOwnPassword } from "./services/auth";
import { canAccessPage, ROLE_LABEL, type PageId } from "./services/session";
import Login from "./pages/Login";
import SetupAwal from "./pages/SetupAwal";
import Penjualan from "./pages/Penjualan";
import Pembelian from "./pages/Pembelian";
import Produk from "./pages/Produk";
import Pelanggan from "./pages/Pelanggan";
import Stok from "./pages/Stok";
import Shift from "./pages/Shift";
import Laporan from "./pages/Laporan";
import Pengaturan from "./pages/Pengaturan";

const PAGES: { id: PageId; label: string; icon: typeof ShoppingCart; el: ComponentType }[] = [
  { id: "penjualan", label: "Penjualan", icon: ShoppingCart, el: Penjualan },
  { id: "pelanggan", label: "Pelanggan", icon: Users, el: Pelanggan },
  { id: "pembelian", label: "Pembelian", icon: ClipboardList, el: Pembelian },
  { id: "produk", label: "Produk", icon: Package, el: Produk },
  { id: "stok", label: "Stok", icon: Boxes, el: Stok },
  { id: "shift", label: "Shift", icon: Clock, el: Shift },
  { id: "laporan", label: "Laporan", icon: BarChart3, el: Laporan },
  { id: "pengaturan", label: "Atur", icon: Gear, el: Pengaturan },
];

const hashPageId = () => location.hash.slice(1).split("/")[0] as PageId;

export default function App() {
  const { settings, shift, user, ready, needsSetup, availableUpdate, dismissUpdate, signOut } = useApp();
  const toast = useToast();
  const [hashPage, setHashPage] = useState<PageId>(hashPageId);
  const [changingPass, setChangingPass] = useState(false);
  const [updatingPct, setUpdatingPct] = useState<number | null | "idle">("idle");

  useEffect(() => {
    const on = () => setHashPage(hashPageId());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  const allowedPages = useMemo(
    () => (user ? PAGES.filter((p) => canAccessPage(user.role, p.id)) : []),
    [user],
  );

  const page = useMemo(() => {
    const hit = allowedPages.find((p) => p.id === hashPage);
    return hit?.id ?? allowedPages[0]?.id ?? "penjualan";
  }, [allowedPages, hashPage]);

  // Pastikan URL hash selalu mengarah ke halaman yang diizinkan untuk role aktif.
  useEffect(() => {
    if (!user || allowedPages.length === 0) return;
    if (!allowedPages.some((p) => p.id === hashPage)) {
      location.hash = allowedPages[0].id;
    }
  }, [user, allowedPages, hashPage]);

  if (!ready) return null;
  if (needsSetup) return <SetupAwal />;
  if (!user) return <Login />;

  const Current = allowedPages.find((p) => p.id === page)!.el;
  const initials = settings.store_name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  const canShift = canAccessPage(user.role, "shift");

  const installBannerUpdate = async () => {
    if (!availableUpdate || updatingPct !== "idle") return;
    setUpdatingPct(0);
    try {
      await availableUpdate.install((pct) => setUpdatingPct(pct));
    } catch (e) {
      setUpdatingPct("idle");
      toast("error", errText(e));
    }
  };

  return (
    <div className="app-shell flex h-full">
      <nav className="flex w-[84px] shrink-0 flex-col items-center gap-1 bg-ink py-4 text-white/70" aria-label="Menu utama">
        <div
          className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-pandan-600 text-base font-extrabold tracking-tight text-white"
          title={settings.store_name}
        >
          {initials || "POS"}
        </div>
        {allowedPages.map((p) => (
          <a
            key={p.id}
            href={`#${p.id}`}
            aria-current={page === p.id ? "page" : undefined}
            className={`flex w-[68px] flex-col items-center gap-1 rounded-xl py-2.5 text-[11px] font-semibold transition-colors ${
              page === p.id ? "bg-white/10 text-white" : "hover:bg-white/5 hover:text-white"
            }`}
          >
            <p.icon size={20} strokeWidth={2} />
            {p.label}
          </a>
        ))}

        <div className="mt-auto flex w-full flex-col items-center gap-2 border-t border-white/10 px-1.5 pt-3">
          {canShift && (
            <a
              href="#shift"
              className="flex flex-col items-center gap-1 text-center text-[10px] leading-tight hover:text-white"
              title={shift ? `Shift ${shift.cashier} buka` : "Shift belum dibuka"}
            >
              <span className={`h-2.5 w-2.5 rounded-full ${shift ? "bg-pandan-500" : "bg-cabai-500"}`} />
              <span className="max-w-[70px] truncate">{shift ? shift.cashier : "Shift tutup"}</span>
            </a>
          )}
          <div className="w-full text-center">
            <div className="truncate text-[11px] font-bold text-white" title={`${user.name} (${ROLE_LABEL[user.role]})`}>
              {user.name}
            </div>
            <div className="text-[10px] text-white/50">{ROLE_LABEL[user.role]}</div>
          </div>
          <div className="flex gap-1">
            <button
              className="rounded-lg p-1.5 text-white/60 hover:bg-white/10 hover:text-white"
              title="Ganti kata sandi"
              aria-label="Ganti kata sandi"
              onClick={() => setChangingPass(true)}
            >
              <KeyRound size={15} />
            </button>
            <button
              className="rounded-lg p-1.5 text-white/60 hover:bg-cabai-500/80 hover:text-white"
              title="Keluar akun"
              aria-label="Keluar akun"
              onClick={() => void signOut()}
            >
              <LogOut size={15} />
            </button>
          </div>
        </div>
      </nav>
      <main className="min-w-0 flex-1 overflow-y-auto">
        {user.role === "owner" && availableUpdate && (
          <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-pandan-100 bg-pandan-50 px-5 py-2.5 text-sm text-pandan-700">
            <div>
              <b>Pembaruan Noval POS v{availableUpdate.version} tersedia</b>{" "}
              <span className="text-ink-soft">(versi sekarang v{availableUpdate.currentVersion} · database tetap aman)</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                className="btn-primary px-3 py-1.5 text-xs"
                disabled={updatingPct !== "idle"}
                onClick={() => void installBannerUpdate()}
              >
                <Download size={14} />{" "}
                {updatingPct === "idle"
                  ? "Perbarui & mulai ulang"
                  : updatingPct === null
                    ? "Mengunduh…"
                    : `Mengunduh ${updatingPct}%…`}
              </button>
              {updatingPct === "idle" && (
                <button
                  className="rounded p-1 text-ink-mute hover:bg-white/70 hover:text-ink"
                  title="Tutup notifikasi"
                  aria-label="Tutup notifikasi"
                  onClick={dismissUpdate}
                >
                  <X size={15} />
                </button>
              )}
            </div>
          </div>
        )}
        <Current key={page} />
      </main>
      {changingPass && <ChangePasswordModal onClose={() => setChangingPass(false)} />}
    </div>
  );
}

function ChangePasswordModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [oldPw, setOldPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (newPw !== confirm) return toast("error", "Konfirmasi kata sandi baru tidak cocok");
    setBusy(true);
    try {
      await changeOwnPassword(oldPw, newPw);
      toast("ok", "Kata sandi berhasil diubah");
      onClose();
    } catch (e) {
      toast("error", errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Ganti kata sandi"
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
          <label className="label" htmlFor="cp-old">Kata sandi lama</label>
          <input id="cp-old" type="password" className="input" autoFocus value={oldPw} onChange={(e) => setOldPw(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="cp-new">Kata sandi baru (minimal 4 karakter)</label>
          <input id="cp-new" type="password" className="input" value={newPw} onChange={(e) => setNewPw(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="cp-cnf">Ulangi kata sandi baru</label>
          <input id="cp-cnf" type="password" className="input" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </div>
      </div>
    </Modal>
  );
}
