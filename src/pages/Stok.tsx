import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Empty, MoneyInput, PageHeader, Stat, errText, useToast } from "../components/ui";
import { describeStock, listProducts } from "../services/products";
import { adjustStock, stockCard, stockIn } from "../services/stock";
import { lowStock, stockValue } from "../services/reports";
import type { ProductWithUnits, StockMovement } from "../services/types";
import { parseQty, rupiah } from "../lib/format";
import { fmtDateTime } from "../lib/time";

type Tab = "masuk" | "opname" | "kartu";
const TABS: { id: Tab; label: string }[] = [
  { id: "masuk", label: "Barang masuk" },
  { id: "opname", label: "Stok opname" },
  { id: "kartu", label: "Kartu stok" },
];

export default function Stok() {
  const [tab, setTab] = useState<Tab>("masuk");
  const [products, setProducts] = useState<ProductWithUnits[]>([]);
  const [value, setValue] = useState(0);
  const [low, setLow] = useState<Awaited<ReturnType<typeof lowStock>>>([]);
  const [cardFor, setCardFor] = useState<number | null>(null);

  const load = useCallback(async () => {
    const [p, v, l] = await Promise.all([listProducts(), stockValue(), lowStock()]);
    setProducts(p);
    setValue(v);
    setLow(l);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="p-6">
      <PageHeader title="Stok" sub="Setiap perubahan stok tercatat di kartu stok, tidak ada angka yang diedit langsung." />
      <div className="mb-5 grid grid-cols-3 gap-3">
        <Stat label="Nilai stok (modal)" value={rupiah(value)} />
        <Stat label="Produk aktif" value={String(products.length)} />
        <Stat label="Stok menipis" value={String(low.length)} tone={low.length ? "bad" : undefined} />
      </div>

      <div className="grid grid-cols-[1fr_300px] gap-5">
        <div className="min-w-0">
          <div role="tablist" className="mb-3 flex gap-1 border-b border-line">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={`-mb-px border-b-2 px-3 py-2 font-semibold ${tab === t.id ? "border-pandan-600 text-ink" : "border-transparent text-ink-mute hover:text-ink"}`}
              >
                {t.label}
              </button>
            ))}
          </div>
          {tab === "masuk" && <StockInForm products={products} onDone={load} />}
          {tab === "opname" && <Opname products={products} onDone={load} />}
          {tab === "kartu" && <Kartu products={products} productId={cardFor} setProductId={setCardFor} />}
        </div>

        <aside className="panel h-fit">
          <div className="border-b border-line px-4 py-3 font-bold">Perlu belanja</div>
          {low.length === 0 ? (
            <p className="px-4 py-6 text-ink-soft">Semua stok di atas batas minimum.</p>
          ) : (
            <ul>
              {low.map((l) => {
                const p = products.find((x) => x.id === l.id);
                return (
                  <li key={l.id}>
                    <button
                      className="flex w-full items-center justify-between gap-2 border-t border-line px-4 py-2.5 text-left first:border-t-0 hover:bg-page"
                      onClick={() => {
                        setCardFor(l.id);
                        setTab("kartu");
                      }}
                    >
                      <span className="font-semibold">{l.name}</span>
                      <span className={`num shrink-0 text-sm ${l.stock_base <= 0 ? "text-cabai-500" : "text-kunyit-700"}`}>
                        {p ? describeStock(p) : l.stock_base}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>
      </div>
    </div>
  );
}

interface InLine {
  productId: number | null;
  unitIdx: number;
  qty: string;
  cost: number;
}

function StockInForm({ products, onDone }: { products: ProductWithUnits[]; onDone: () => Promise<void> }) {
  const toast = useToast();
  const [lines, setLines] = useState<InLine[]>([{ productId: null, unitIdx: 0, qty: "", cost: 0 }]);
  const [note, setNote] = useState("");
  const set = (i: number, patch: Partial<InLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const resolved = lines.map((l) => {
    const p = products.find((x) => x.id === l.productId);
    const unit = p?.units[l.unitIdx];
    const qty = parseQty(l.qty);
    return { l, p, unit, qty, total: Math.round(qty * l.cost) };
  });
  const grand = resolved.reduce((s, r) => s + r.total, 0);

  const submit = async () => {
    try {
      await stockIn(
        resolved
          .filter((r) => r.p && r.unit && r.qty > 0)
          .map((r) => ({ productId: r.p!.id, qtyBase: Math.round(r.qty * r.unit!.factor), costPerBase: r.l.cost / r.unit!.factor })),
        note,
      );
      toast("ok", "Barang masuk dicatat");
      setLines([{ productId: null, unitIdx: 0, qty: "", cost: 0 }]);
      setNote("");
      await onDone();
    } catch (e) {
      toast("error", errText(e));
    }
  };

  return (
    <div className="panel p-4">
      <p className="mb-3 text-ink-soft">Catat kulakan atau kiriman supplier. Harga modal dipakai untuk menghitung HPP dan laba.</p>
      <table className="w-full">
        <thead>
          <tr>
            <th className="th pl-0">Produk</th>
            <th className="th w-32">Satuan</th>
            <th className="th w-24">Jumlah</th>
            <th className="th w-40">Modal per satuan</th>
            <th className="th w-32 text-right">Subtotal</th>
            <th className="th w-8" />
          </tr>
        </thead>
        <tbody>
          {resolved.map(({ l, p, total }, i) => (
            <tr key={i}>
              <td className="py-1.5 pr-2">
                <select
                  className="input"
                  value={l.productId ?? ""}
                  onChange={(e) => {
                    const id = e.target.value ? Number(e.target.value) : null;
                    const np = products.find((x) => x.id === id);
                    set(i, { productId: id, unitIdx: 0, cost: np ? Math.round(np.avg_cost * (np.units[0]?.factor ?? 1)) : 0 });
                  }}
                  aria-label="Produk"
                >
                  <option value="">Pilih produk…</option>
                  {products.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </td>
              <td className="px-2 py-1.5">
                <select
                  className="input"
                  value={l.unitIdx}
                  disabled={!p}
                  onChange={(e) => {
                    const idx = Number(e.target.value);
                    set(i, { unitIdx: idx, cost: p ? Math.round(p.avg_cost * (p.units[idx]?.factor ?? 1)) : 0 });
                  }}
                  aria-label="Satuan"
                >
                  {(p?.units ?? []).map((u, k) => <option key={u.id} value={k}>{u.name}</option>)}
                </select>
              </td>
              <td className="px-2 py-1.5">
                <input className="input num" inputMode="decimal" value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} aria-label="Jumlah" />
              </td>
              <td className="px-2 py-1.5">
                <MoneyInput value={l.cost} onChange={(n) => set(i, { cost: n })} />
              </td>
              <td className="num px-2 py-1.5 text-right font-semibold">{rupiah(total)}</td>
              <td className="py-1.5">
                <button className="rounded p-1.5 text-ink-mute hover:bg-cabai-50 hover:text-cabai-500" onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((_, j) => j !== i) : ls))} aria-label="Hapus baris">
                  <Trash2 size={15} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="btn-outline mt-2" onClick={() => setLines((ls) => [...ls, { productId: null, unitIdx: 0, qty: "", cost: 0 }])}>
        <Plus size={16} /> Tambah baris
      </button>
      <div className="mt-4 flex items-end gap-3 border-t border-line pt-4">
        <div className="flex-1">
          <label className="label" htmlFor="in-note">Keterangan</label>
          <input id="in-note" className="input" placeholder="Nama supplier / no. nota beli" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="text-right">
          <div className="text-xs font-semibold text-ink-mute">Total belanja</div>
          <div className="num text-xl font-extrabold">{rupiah(grand)}</div>
        </div>
        <button className="btn-primary h-10" onClick={submit}>Simpan barang masuk</button>
      </div>
    </div>
  );
}

function Opname({ products, onDone }: { products: ProductWithUnits[]; onDone: () => Promise<void> }) {
  const toast = useToast();
  const [counts, setCounts] = useState<Record<number, string>>({});
  const [unitSel, setUnitSel] = useState<Record<number, number>>({});
  const [note, setNote] = useState("Stok opname");
  const tracked = products.filter((p) => p.track_stock);

  const changes = tracked
    .map((p) => {
      const raw = counts[p.id];
      if (raw === undefined || raw.trim() === "") return null;
      const unit = p.units[unitSel[p.id] ?? 0];
      const counted = Math.round(parseQty(raw) * (unit?.factor ?? 1));
      return { p, counted, diff: counted - p.stock_base };
    })
    .filter((x): x is { p: ProductWithUnits; counted: number; diff: number } => !!x);

  const submit = async () => {
    try {
      for (const c of changes) await adjustStock(c.p.id, c.counted, note);
      toast("ok", `${changes.filter((c) => c.diff !== 0).length} produk disesuaikan`);
      setCounts({});
      await onDone();
    } catch (e) {
      toast("error", errText(e));
    }
  };

  return (
    <div className="panel overflow-hidden">
      <p className="px-4 pt-4 text-ink-soft">Isi hasil hitung fisik. Kolom kosong berarti produk itu tidak dihitung.</p>
      <table className="mt-2 w-full">
        <thead className="bg-page">
          <tr>
            <th className="th">Produk</th>
            <th className="th text-right">Stok sistem</th>
            <th className="th w-56">Hitung fisik</th>
            <th className="th w-32 text-right">Selisih</th>
          </tr>
        </thead>
        <tbody>
          {tracked.map((p) => {
            const ch = changes.find((c) => c.p.id === p.id);
            return (
              <tr key={p.id}>
                <td className="td font-semibold">{p.name}</td>
                <td className="td num text-right">{describeStock(p)}</td>
                <td className="td">
                  <div className="flex gap-1.5">
                    <input className="input num py-1.5" inputMode="decimal" value={counts[p.id] ?? ""} onChange={(e) => setCounts((c) => ({ ...c, [p.id]: e.target.value }))} aria-label={`Hitung fisik ${p.name}`} />
                    <select className="input w-28 py-1.5" value={unitSel[p.id] ?? 0} onChange={(e) => setUnitSel((u) => ({ ...u, [p.id]: Number(e.target.value) }))} aria-label="Satuan">
                      {p.units.map((u, k) => <option key={u.id} value={k}>{u.name}</option>)}
                    </select>
                  </div>
                </td>
                <td className={`td num text-right font-semibold ${!ch || ch.diff === 0 ? "text-ink-mute" : ch.diff < 0 ? "text-cabai-500" : "text-pandan-700"}`}>
                  {ch ? `${ch.diff > 0 ? "+" : ""}${describeStock(p, ch.diff)}` : "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="flex items-end gap-3 border-t border-line p-4">
        <div className="flex-1">
          <label className="label" htmlFor="op-note">Keterangan</label>
          <input id="op-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <button className="btn-primary h-10" disabled={changes.length === 0} onClick={submit}>
          Simpan opname ({changes.length})
        </button>
      </div>
    </div>
  );
}

const TYPE_LABEL: Record<StockMovement["type"], string> = {
  initial: "Stok awal",
  in: "Barang masuk",
  sale: "Penjualan",
  void: "Batal jual",
  adjust: "Penyesuaian",
  return: "Retur jual",
};

function Kartu({ products, productId, setProductId }: { products: ProductWithUnits[]; productId: number | null; setProductId: (n: number | null) => void }) {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof stockCard>>>([]);
  const product = useMemo(() => products.find((p) => p.id === productId), [products, productId]);
  useEffect(() => {
    if (productId) void stockCard(productId).then(setRows);
    else setRows([]);
  }, [productId]);

  return (
    <div className="panel overflow-hidden">
      <div className="p-4">
        <select className="input w-80" value={productId ?? ""} onChange={(e) => setProductId(e.target.value ? Number(e.target.value) : null)} aria-label="Produk">
          <option value="">Pilih produk…</option>
          {products.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
      </div>
      {!product ? (
        <Empty title="Pilih produk">Kartu stok menampilkan setiap barang masuk, terjual, dan penyesuaian beserta saldonya.</Empty>
      ) : (
        <table className="w-full">
          <thead className="bg-page">
            <tr>
              <th className="th">Waktu</th>
              <th className="th">Jenis</th>
              <th className="th">Keterangan</th>
              <th className="th text-right">Masuk/keluar</th>
              <th className="th text-right">Saldo</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.id}>
                <td className="td num text-ink-soft">{fmtDateTime(m.created_at)}</td>
                <td className="td">{TYPE_LABEL[m.type]}</td>
                <td className="td text-ink-soft">{m.invoice_no ?? m.note ?? ""}</td>
                <td className={`td num text-right font-semibold ${m.qty_base < 0 ? "text-cabai-500" : "text-pandan-700"}`}>
                  {m.qty_base > 0 ? "+" : ""}
                  {m.qty_base.toLocaleString("id-ID")} {product.base_unit}
                </td>
                <td className="td num text-right">{describeStock(product, m.balance_after)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
