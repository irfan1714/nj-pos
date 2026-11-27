import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Empty, MoneyInput, PageHeader, Stat, errText, useToast } from "../components/ui";
import { describeStock, listProducts } from "../services/products";
import { adjustStock, stockCard, stockIn } from "../services/stock";
import { expiringBatches, type ExpiringBatchRow } from "../services/batches";
import { listRepacks, repackStock } from "../services/repack";
import { lowStock, stockValue } from "../services/reports";
import type { ProductWithUnits, RepackRecord, StockMovement } from "../services/types";
import { parseQty, rupiah } from "../lib/format";
import { fmtDateTime } from "../lib/time";

type Tab = "masuk" | "repack" | "batch" | "opname" | "kartu";
const TABS: { id: Tab; label: string }[] = [
  { id: "masuk", label: "Barang masuk" },
  { id: "repack", label: "Repack" },
  { id: "batch", label: "Batch & Expired" },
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
          {tab === "repack" && <RepackPanel products={products} onDone={load} />}
          {tab === "batch" && <ExpiringPanel products={products} />}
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
  batchNo: string;
  expiryDate: string;
}

function StockInForm({ products, onDone }: { products: ProductWithUnits[]; onDone: () => Promise<void> }) {
  const toast = useToast();
  const [lines, setLines] = useState<InLine[]>([{ productId: null, unitIdx: 0, qty: "", cost: 0, batchNo: "", expiryDate: "" }]);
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
          .map((r) => ({
            productId: r.p!.id,
            qtyBase: Math.round(r.qty * r.unit!.factor),
            costPerBase: r.l.cost / r.unit!.factor,
            batchNo: r.l.batchNo || null,
            expiryDate: r.l.expiryDate || null,
          })),
        note,
      );
      toast("ok", "Barang masuk dicatat");
      setLines([{ productId: null, unitIdx: 0, qty: "", cost: 0, batchNo: "", expiryDate: "" }]);
      setNote("");
      await onDone();
    } catch (e) {
      toast("error", errText(e));
    }
  };

  return (
    <div className="panel p-4">
      <p className="mb-3 text-ink-soft">Catat kulakan atau kiriman supplier. Nomor batch & tanggal expired opsional untuk pelacakan kadaluwarsa.</p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[780px]">
          <thead>
            <tr>
              <th className="th pl-0">Produk</th>
              <th className="th w-28">Satuan</th>
              <th className="th w-20">Jumlah</th>
              <th className="th w-36">Modal / satuan</th>
              <th className="th w-28">No. batch</th>
              <th className="th w-36">Expired</th>
              <th className="th w-28 text-right">Subtotal</th>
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
                <td className="px-1.5 py-1.5">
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
                <td className="px-1.5 py-1.5">
                  <input className="input num" inputMode="decimal" value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} aria-label="Jumlah" />
                </td>
                <td className="px-1.5 py-1.5">
                  <MoneyInput value={l.cost} onChange={(n) => set(i, { cost: n })} />
                </td>
                <td className="px-1.5 py-1.5">
                  <input className="input" placeholder="Opsional" value={l.batchNo} onChange={(e) => set(i, { batchNo: e.target.value })} aria-label="No. batch" />
                </td>
                <td className="px-1.5 py-1.5">
                  <input type="date" className="input" value={l.expiryDate} onChange={(e) => set(i, { expiryDate: e.target.value })} aria-label="Expired" />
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
      </div>
      <button className="btn-outline mt-2" onClick={() => setLines((ls) => [...ls, { productId: null, unitIdx: 0, qty: "", cost: 0, batchNo: "", expiryDate: "" }])}>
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
  repack: "Repack",
  return: "Retur jual",
};

function RepackPanel({ products, onDone }: { products: ProductWithUnits[]; onDone: () => Promise<void> }) {
  const toast = useToast();
  const [srcId, setSrcId] = useState<number | null>(null);
  const [srcUnitIdx, setSrcUnitIdx] = useState(0);
  const [srcQty, setSrcQty] = useState("1");
  const [tgtId, setTgtId] = useState<number | null>(null);
  const [tgtUnitIdx, setTgtUnitIdx] = useState(0);
  const [tgtQty, setTgtQty] = useState("");
  const [batchNo, setBatchNo] = useState("");
  const [expiryDate, setExpiryDate] = useState("");
  const [note, setNote] = useState("");
  const [history, setHistory] = useState<RepackRecord[]>([]);

  const loadHist = useCallback(async () => setHistory(await listRepacks(50)), []);
  useEffect(() => {
    void loadHist();
  }, [loadHist]);

  const src = products.find((p) => p.id === srcId);
  const tgt = products.find((p) => p.id === tgtId);
  const srcUnit = src?.units[srcUnitIdx];
  const tgtUnit = tgt?.units[tgtUnitIdx];
  const srcBase = Math.round(parseQty(srcQty) * (srcUnit?.factor ?? 1));
  const tgtBase = Math.round(parseQty(tgtQty) * (tgtUnit?.factor ?? 1));

  const submit = async () => {
    if (!src || !tgt) return;
    try {
      await repackStock({
        sourceProductId: src.id,
        sourceQtyBase: srcBase,
        targetProductId: tgt.id,
        targetQtyBase: tgtBase,
        targetBatchNo: batchNo || null,
        targetExpiryDate: expiryDate || null,
        note,
      });
      toast("ok", `Repack ${src.name} → ${tgt.name} berhasil dicatat`);
      setSrcQty("1");
      setTgtQty("");
      setBatchNo("");
      setExpiryDate("");
      setNote("");
      await Promise.all([onDone(), loadHist()]);
    } catch (e) {
      toast("error", errText(e));
    }
  };

  return (
    <div className="grid gap-4">
      <div className="panel p-4">
        <p className="mb-3 text-ink-soft">
          Pecah karung / bal menjadi produk kemasan eceran. Pengurangan stok sumber dan penambahan stok hasil berjalan atomik dalam satu operasi.
        </p>
        <div className="grid grid-cols-2 gap-4">
          <div className="rounded-xl bg-page p-3 ring-1 ring-line">
            <div className="mb-2 text-xs font-bold uppercase tracking-wide text-cabai-600">Barang sumber (stok berkurang)</div>
            <label className="label">Produk sumber</label>
            <select
              className="input"
              value={srcId ?? ""}
              onChange={(e) => {
                setSrcId(e.target.value ? Number(e.target.value) : null);
                setSrcUnitIdx(0);
              }}
            >
              <option value="">Pilih produk sumber…</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} (stok {describeStock(p)})
                </option>
              ))}
            </select>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <div>
                <label className="label">Jumlah</label>
                <input className="input num" inputMode="decimal" value={srcQty} onChange={(e) => setSrcQty(e.target.value)} />
              </div>
              <div>
                <label className="label">Satuan</label>
                <select className="input" disabled={!src} value={srcUnitIdx} onChange={(e) => setSrcUnitIdx(Number(e.target.value))}>
                  {(src?.units ?? []).map((u, i) => <option key={u.id} value={i}>{u.name}</option>)}
                </select>
              </div>
            </div>
            {src && srcBase > 0 && (
              <p className="num mt-2 text-xs text-ink-soft">
                Keluar: −{srcBase.toLocaleString("id-ID")} {src.base_unit} (modal ≈ {rupiah(Math.round(srcBase * src.avg_cost))})
              </p>
            )}
          </div>

          <div className="rounded-xl bg-page p-3 ring-1 ring-line">
            <div className="mb-2 text-xs font-bold uppercase tracking-wide text-pandan-700">Barang hasil eceran (stok bertambah)</div>
            <label className="label">Produk hasil</label>
            <select
              className="input"
              value={tgtId ?? ""}
              onChange={(e) => {
                setTgtId(e.target.value ? Number(e.target.value) : null);
                setTgtUnitIdx(0);
              }}
            >
              <option value="">Pilih produk hasil…</option>
              {products.filter((p) => p.id !== srcId).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} (stok {describeStock(p)})
                </option>
              ))}
            </select>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <div>
                <label className="label">Jumlah hasil</label>
                <input className="input num" inputMode="decimal" value={tgtQty} onChange={(e) => setTgtQty(e.target.value)} placeholder="mis. 20" />
              </div>
              <div>
                <label className="label">Satuan</label>
                <select className="input" disabled={!tgt} value={tgtUnitIdx} onChange={(e) => setTgtUnitIdx(Number(e.target.value))}>
                  {(tgt?.units ?? []).map((u, i) => <option key={u.id} value={i}>{u.name}</option>)}
                </select>
              </div>
            </div>
            {tgt && tgtBase > 0 && (
              <p className="num mt-2 text-xs text-ink-soft">
                Masuk: +{tgtBase.toLocaleString("id-ID")} {tgt.base_unit}
                {src && srcBase > 0 ? ` · modal ≈ ${rupiah(Math.round((srcBase * src.avg_cost) / (parseQty(tgtQty) || 1)))} / ${tgtUnit?.name}` : ""}
              </p>
            )}
          </div>
        </div>

        <div className="mt-3 grid grid-cols-3 gap-3">
          <div>
            <label className="label">No. batch hasil (opsional)</label>
            <input className="input" placeholder="mis. RPK-01" value={batchNo} onChange={(e) => setBatchNo(e.target.value)} />
          </div>
          <div>
            <label className="label">Tanggal expired (opsional)</label>
            <input type="date" className="input" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} />
          </div>
          <div>
            <label className="label">Keterangan</label>
            <input className="input" placeholder="mis. Pecah 1 bal jadi pack 250g" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
        <div className="mt-4 flex justify-end">
          <button className="btn-primary" disabled={!src || !tgt || !(srcBase > 0) || !(tgtBase > 0)} onClick={submit}>
            Simpan repack
          </button>
        </div>
      </div>

      <div className="panel overflow-hidden">
        <div className="border-b border-line px-4 py-3 font-bold">Riwayat repack</div>
        {history.length === 0 ? (
          <Empty title="Belum ada riwayat repack" />
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-page">
              <tr>
                <th className="th">Waktu</th>
                <th className="th">Sumber</th>
                <th className="th">Hasil</th>
                <th className="th">Keterangan</th>
              </tr>
            </thead>
            <tbody>
              {history.map((r) => (
                <tr key={r.id}>
                  <td className="td num text-ink-soft">{fmtDateTime(r.created_at)}</td>
                  <td className="td">
                    <span className="font-semibold">{r.source_product_name}</span>{" "}
                    <span className="num text-cabai-500">−{r.source_qty_base.toLocaleString("id-ID")} {r.source_base_unit}</span>
                  </td>
                  <td className="td">
                    <span className="font-semibold">{r.target_product_name}</span>{" "}
                    <span className="num text-pandan-700">+{r.target_qty_base.toLocaleString("id-ID")} {r.target_base_unit}</span>
                  </td>
                  <td className="td text-ink-soft">{r.note ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function ExpiringPanel({ products }: { products: ProductWithUnits[] }) {
  const [days, setDays] = useState(30);
  const [rows, setRows] = useState<ExpiringBatchRow[]>([]);
  useEffect(() => {
    void expiringBatches(days).then(setRows);
  }, [days]);

  return (
    <div className="panel overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-line p-4">
        <span className="text-sm font-semibold">Tampilkan barang yang kedaluwarsa dalam:</span>
        {[7, 14, 30, 60, 90].map((d) => (
          <button
            key={d}
            onClick={() => setDays(d)}
            className={`rounded-md px-2.5 py-1 text-sm font-semibold ring-1 ${days === d ? "bg-ink text-white ring-ink" : "bg-page ring-line hover:ring-ink-mute"}`}
          >
            {d} hari
          </button>
        ))}
        <div className="ml-auto flex items-center gap-1.5 text-sm">
          <label htmlFor="exp-days" className="text-ink-soft">Custom:</label>
          <input
            id="exp-days"
            type="number"
            min={0}
            className="input num w-20 py-1"
            value={days}
            onChange={(e) => setDays(Math.max(0, parseInt(e.target.value || "0", 10)))}
          />
          <span className="text-ink-soft">hari</span>
        </div>
      </div>
      {rows.length === 0 ? (
        <Empty title={`Tidak ada batch yang akan kedaluwarsa dalam ${days} hari`}>
          Nomor batch & tanggal expired dapat diisi saat penerimaan PO (menu Pembelian) atau Barang masuk.
        </Empty>
      ) : (
        <table className="w-full">
          <thead className="bg-page">
            <tr>
              <th className="th">Produk</th>
              <th className="th">No. batch</th>
              <th className="th">Tanggal expired</th>
              <th className="th">Status</th>
              <th className="th text-right">Sisa stok batch</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((b) => {
              const p = products.find((x) => x.id === b.product_id);
              const urgent = b.expired || b.days_left <= 7;
              return (
                <tr key={b.id} className={urgent ? "bg-cabai-50/50" : "bg-kunyit-50/40"}>
                  <td className="td font-semibold">{b.product_name}</td>
                  <td className="td num">{b.batch_no}</td>
                  <td className="td num">{b.expiry_date?.split("-").reverse().join("/")}</td>
                  <td className="td">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${
                      b.expired
                        ? "bg-cabai-50 text-cabai-600 ring-cabai-500/30"
                        : b.days_left <= 7
                          ? "bg-cabai-50 text-cabai-600 ring-cabai-500/30"
                          : "bg-kunyit-100 text-kunyit-700 ring-kunyit-500/40"
                    }`}>
                      {b.expired ? `Lewat ${Math.abs(b.days_left)} hari` : b.days_left === 0 ? "Hari ini" : `${b.days_left} hari lagi`}
                    </span>
                  </td>
                  <td className="td num text-right font-semibold">
                    {p ? describeStock(p, b.qty_base) : `${b.qty_base.toLocaleString("id-ID")} ${b.base_unit}`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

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
