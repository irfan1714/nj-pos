import { useEffect, useState, type ComponentType } from "react";
import { BarChart3, Boxes, Clock, Package, Receipt, Settings as Gear, ShoppingCart } from "lucide-react";
import { useApp } from "./components/app-state";
import Kasir from "./pages/Kasir";
import Produk from "./pages/Produk";
import Stok from "./pages/Stok";
import Riwayat from "./pages/Riwayat";
import Shift from "./pages/Shift";
import Laporan from "./pages/Laporan";
import Pengaturan from "./pages/Pengaturan";

const PAGES: { id: string; label: string; icon: typeof ShoppingCart; el: ComponentType }[] = [
  { id: "kasir", label: "Kasir", icon: ShoppingCart, el: Kasir },
  { id: "produk", label: "Produk", icon: Package, el: Produk },
  { id: "stok", label: "Stok", icon: Boxes, el: Stok },
  { id: "riwayat", label: "Riwayat", icon: Receipt, el: Riwayat },
  { id: "shift", label: "Shift", icon: Clock, el: Shift },
  { id: "laporan", label: "Laporan", icon: BarChart3, el: Laporan },
  { id: "pengaturan", label: "Atur", icon: Gear, el: Pengaturan },
];

const fromHash = () => PAGES.find((p) => p.id === location.hash.slice(1))?.id ?? "kasir";

export default function App() {
  const { settings, shift } = useApp();
  const [page, setPage] = useState(fromHash);
  useEffect(() => {
    const on = () => setPage(fromHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const Current = PAGES.find((p) => p.id === page)!.el;
  const initials = settings.store_name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();

  return (
    <div className="flex h-full">
      <nav className="flex w-[84px] shrink-0 flex-col items-center gap-1 bg-ink py-4 text-white/70" aria-label="Menu utama">
        <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-pandan-600 text-base font-extrabold tracking-tight text-white" title={settings.store_name}>
          {initials || "POS"}
        </div>
        {PAGES.map((p) => (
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
        <a href="#shift" className="mt-auto flex flex-col items-center gap-1 px-1 text-center text-[10px] leading-tight" title={shift ? `Shift ${shift.cashier} buka` : "Shift belum dibuka"}>
          <span className={`h-2.5 w-2.5 rounded-full ${shift ? "bg-pandan-500" : "bg-cabai-500"}`} />
          {shift ? shift.cashier : "Shift tutup"}
        </a>
      </nav>
      <main className="min-w-0 flex-1 overflow-y-auto">
        <Current key={page} />
      </main>
    </div>
  );
}
