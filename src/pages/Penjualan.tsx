import { useEffect, useState } from "react";
import { History, ShoppingCart, Truck } from "lucide-react";
import Kasir from "./Kasir";
import PesananKirim from "./PesananKirim";
import Riwayat from "./Riwayat";

type View = "kasir" | "kirim" | "riwayat";
const viewFromHash = (): View =>
  location.hash.startsWith("#penjualan/riwayat")
    ? "riwayat"
    : location.hash.startsWith("#penjualan/kirim")
      ? "kirim"
      : "kasir";

/**
 * Tab Penjualan = Kasir + Pesanan kirim + Riwayat. Kasir tetap terpasang (disembunyikan) saat melihat tab lain,
 * jadi keranjang yang sedang diisi tidak hilang. Dari riwayat, nota bisa dibuka lagi untuk diedit di kasir.
 */
export default function Penjualan() {
  const [view, setView] = useState<View>(viewFromHash);
  const [editId, setEditId] = useState<string | null>(null);
  const [resumeId, setResumeId] = useState<string | null>(null);

  useEffect(() => {
    const on = () => setView(viewFromHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const go = (v: View) => {
    location.hash = v === "riwayat" ? "penjualan/riwayat" : v === "kirim" ? "penjualan/kirim" : "penjualan";
    setView(v);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1 border-b border-line bg-surface px-3 pt-2" role="tablist" aria-label="Penjualan">
        {([
          ["kasir", "Kasir", ShoppingCart],
          ["kirim", "Pesanan kirim", Truck],
          ["riwayat", "Riwayat transaksi", History],
        ] as const).map(([v, label, Icon]) => (
          <button
            key={v}
            role="tab"
            aria-selected={view === v}
            onClick={() => go(v)}
            className={`-mb-px flex items-center gap-1.5 rounded-t-lg border border-b-0 px-4 py-1.5 text-sm font-bold ${
              view === v ? "border-line bg-surface text-ink" : "border-transparent text-ink-soft hover:text-ink"
            }`}
          >
            <Icon size={15} /> {label}
          </button>
        ))}
        {editId && view !== "kasir" && <span className="ml-3 text-sm font-semibold text-kunyit-700">Ada nota yang sedang diedit di Kasir</span>}
      </div>
      <div className={`min-h-0 flex-1 ${view === "kasir" ? "" : "hidden"}`}>
        <Kasir
          active={view === "kasir"}
          editSaleId={editId}
          onEditEnd={() => setEditId(null)}
          resumeHeldId={resumeId}
          onResumeEnd={() => setResumeId(null)}
        />
      </div>
      {view === "kirim" && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <PesananKirim />
        </div>
      )}
      {view === "riwayat" && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <Riwayat
            onEdit={(id) => {
              setEditId(id);
              go("kasir");
            }}
            onResume={(id) => {
              setResumeId(id);
              go("kasir");
            }}
          />
        </div>
      )}
    </div>
  );
}
