import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Search, Trash2 } from "lucide-react";
import { useApp } from "../components/app-state";
import { Empty, Modal, MoneyInput, PageHeader, errText, useToast } from "../components/ui";
import { describeStock, listCategories, listProducts, saveProduct, type ProductInput, type UnitInput } from "../services/products";
import { listProductBatches } from "../services/batches";
import { can } from "../services/session";
import type { Category, ProductBatch, ProductWithUnits } from "../services/types";
import { parseQty, rupiah } from "../lib/format";
import { todayLocal } from "../lib/time";

export default function Produk() {
  const toast = useToast();
  const [rows, setRows] = useState<ProductWithUnits[]>([]);
  const [cats, setCats] = useState<Category[]>([]);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<number | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<ProductWithUnits | "new" | null>(null);

  const load = useCallback(async () => {
    const [p, c] = await Promise.all([listProducts({ search: q, includeInactive: showInactive, categoryId: cat }), listCategories()]);
    setRows(p);
    setCats(c);
  }, [q, showInactive, cat]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="p-6">
      <PageHeader title="Produk" sub="Satuan jual, harga umum, dan batas stok minimum. Harga khusus diatur per pelanggan.">
        <button className="btn-primary" onClick={() => setEditing("new")}>
          <Plus size={16} /> Tambah produk
        </button>
      </PageHeader>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative w-72">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-mute" />
          <input className="input pl-9" placeholder="Cari nama, SKU, atau barcode" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <select className="input w-48" value={cat ?? ""} onChange={(e) => setCat(e.target.value ? Number(e.target.value) : null)} aria-label="Kategori">
          <option value="">Semua kategori</option>
          {cats.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <label className="ml-1 flex items-center gap-2 text-ink-soft">
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
          Tampilkan produk nonaktif
        </label>
      </div>

      <div className="panel overflow-hidden">
        <table className="w-full">
          <thead className="bg-page">
            <tr>
              <th className="th">Produk</th>
              <th className="th">Satuan jual</th>
              <th className="th text-right">Harga umum</th>
              <th className="th text-right">Stok</th>
              <th className="th text-right">Modal rata-rata</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const low = p.track_stock && p.stock_base <= p.min_stock_base;
              return (
                <tr key={p.id} className="cursor-pointer align-top hover:bg-page" onClick={() => setEditing(p)}>
                  <td className="td">
                    <div className={`font-semibold ${p.active ? "" : "text-ink-mute line-through"}`}>{p.name}</div>
                    <div className="text-xs text-ink-mute">{p.category_name ?? "Tanpa kategori"}{p.sku ? ` · ${p.sku}` : ""}</div>
                  </td>
                  <td className="td">
                    {p.units.map((u) => (
                      <div key={u.id} className="leading-6">
                        {u.name} <span className="text-xs text-ink-mute">= {u.factor.toLocaleString("id-ID")} {p.base_unit}</span>
                      </div>
                    ))}
                  </td>
                  <td className="td num text-right">
                    {p.units.map((u) => (
                      <div key={u.id} className="leading-6">{rupiah(u.price_retail)}</div>
                    ))}
                  </td>
                  <td className={`td num text-right font-semibold ${p.stock_base < 0 ? "text-cabai-500" : low ? "text-kunyit-700" : ""}`}>
                    {p.track_stock ? describeStock(p) : "—"}
                  </td>
                  <td className="td num text-right text-ink-soft">
                    {p.avg_cost ? `${rupiah(p.avg_cost * (p.units[0]?.factor ?? 1))} / ${p.units[0]?.name ?? p.base_unit}` : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && (
          <Empty title={q ? "Tidak ada produk yang cocok" : "Belum ada produk"}>
            {!q && "Mulai dengan menambahkan produk dan satuan jualnya."}
          </Empty>
        )}
      </div>

      {editing && (
        <ProductForm
          product={editing === "new" ? undefined : editing}
          categories={cats}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            toast("ok", "Produk disimpan");
            await load();
          }}
        />
      )}
    </div>
  );
}

const blankUnit = (): UnitInput => ({ name: "", factor: 1, barcode: "", price_retail: 0, is_default: false });

function ProductForm({
  product,
  categories,
  onClose,
  onSaved,
}: {
  product?: ProductWithUnits;
  categories: Category[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { user } = useApp();
  const toast = useToast();
  const canEditExistingPrice = !product || can("price:edit", user);
  const [f, setF] = useState<ProductInput>(() =>
    product
      ? {
          id: product.id,
          sku: product.sku ?? "",
          name: product.name,
          categoryName: product.category_name ?? "",
          base_unit: product.base_unit,
          min_stock_base: product.min_stock_base,
          track_stock: !!product.track_stock,
          active: !!product.active,
          units: product.units.map((u) => ({
            id: u.id,
            name: u.name,
            factor: u.factor,
            barcode: u.barcode ?? "",
            price_retail: u.price_retail,
            is_default: !!u.is_default,
          })),
        }
      : { sku: "", name: "", categoryName: "", base_unit: "pcs", min_stock_base: 0, track_stock: true, active: true, units: [{ ...blankUnit(), name: "pcs", is_default: true }] },
  );
  const [initQty, setInitQty] = useState("");
  const [initUnit, setInitUnit] = useState(0);
  const [initCost, setInitCost] = useState(0);
  const [busy, setBusy] = useState(false);
  const [batches, setBatches] = useState<ProductBatch[]>([]);
  useEffect(() => {
    if (product?.id) void listProductBatches(product.id).then(setBatches);
    else setBatches([]);
  }, [product?.id]);

  const set = <K extends keyof ProductInput>(k: K, v: ProductInput[K]) => setF((x) => ({ ...x, [k]: v }));
  const setUnit = (i: number, patch: Partial<UnitInput>) =>
    setF((x) => ({ ...x, units: x.units.map((u, j) => (j === i ? { ...u, ...patch } : patch.is_default ? { ...u, is_default: false } : u)) }));

  const costPerBase = product?.avg_cost ?? 0;
  const initFactor = f.units[initUnit]?.factor ?? 1;
  const minUnit = useMemo(() => [...f.units].sort((a, b) => b.factor - a.factor)[0], [f.units]);

  const submit = async () => {
    setBusy(true);
    try {
      const qty = parseQty(initQty);
      await saveProduct({
        ...f,
        initial_stock_base: product ? undefined : Math.round(qty * initFactor),
        initial_cost_per_base: product ? undefined : initCost / initFactor,
      });
      await onSaved();
    } catch (e) {
      toast("error", errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={product ? `Ubah ${product.name}` : "Produk baru"}
      onClose={onClose}
      width="max-w-4xl"
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>Batal</button>
          <button className="btn-primary" disabled={busy} onClick={submit}>Simpan produk</button>
        </>
      }
    >
      <div className="grid grid-cols-6 gap-3">
        <div className="col-span-3">
          <label className="label" htmlFor="p-name">Nama produk</label>
          <input id="p-name" className="input" autoFocus value={f.name} onChange={(e) => set("name", e.target.value)} />
        </div>
        <div className="col-span-2">
          <label className="label" htmlFor="p-cat">Kategori</label>
          <input id="p-cat" className="input" list="cat-list" value={f.categoryName} onChange={(e) => set("categoryName", e.target.value)} placeholder="Ketik baru atau pilih" />
          <datalist id="cat-list">
            {categories.map((c) => <option key={c.id} value={c.name} />)}
          </datalist>
        </div>
        <div>
          <label className="label" htmlFor="p-sku">SKU / kode</label>
          <input id="p-sku" className="input" value={f.sku} onChange={(e) => set("sku", e.target.value)} />
        </div>
        <div className="col-span-2">
          <label className="label" htmlFor="p-base">Satuan dasar stok</label>
          <input id="p-base" className="input" value={f.base_unit} onChange={(e) => set("base_unit", e.target.value)} placeholder="gram, pcs, ml" />
          <p className="mt-1 text-xs text-ink-mute">Satuan terkecil. Stok dihitung dalam satuan ini.</p>
        </div>
        <div className="col-span-2">
          <label className="label" htmlFor="p-min">Stok minimum ({f.base_unit || "satuan dasar"})</label>
          <input id="p-min" className="input num" inputMode="numeric" value={f.min_stock_base || ""} onChange={(e) => set("min_stock_base", parseInt(e.target.value.replace(/\D/g, "") || "0", 10))} />
          {minUnit && minUnit.factor > 1 && f.min_stock_base > 0 && (
            <p className="mt-1 text-xs text-ink-mute">≈ {(f.min_stock_base / minUnit.factor).toLocaleString("id-ID", { maximumFractionDigits: 2 })} {minUnit.name}</p>
          )}
        </div>
        <div className="col-span-2 flex flex-col justify-center gap-2 pt-4">
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.track_stock} onChange={(e) => set("track_stock", e.target.checked)} /> Lacak stok produk ini</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.active} onChange={(e) => set("active", e.target.checked)} /> Aktif dijual</label>
        </div>
      </div>

      <h3 className="mt-6 font-bold">Satuan jual & harga</h3>
      <p className="text-ink-soft">
        Harga umum dipakai untuk pembeli biasa. Pelanggan langganan bisa punya harga khusus sendiri (menu Pelanggan).
        {!canEditExistingPrice && <span className="ml-1 font-semibold text-kunyit-700">Hanya pemilik toko yang dapat mengubah harga jual produk.</span>}
      </p>
      <div className="mt-3 overflow-x-auto rounded-xl ring-1 ring-line">
        <table className="w-full min-w-[640px]">
          <thead className="bg-page">
            <tr>
              <th className="th w-8" title="Satuan utama">Utama</th>
              <th className="th">Nama satuan</th>
              <th className="th w-28">Isi ({f.base_unit})</th>
              <th className="th">Barcode</th>
              <th className="th w-40">Harga umum</th>
              <th className="th w-8" />
            </tr>
          </thead>
          <tbody>
            {f.units.map((u, i) => {
              const cost = costPerBase * u.factor;
              const margin = cost > 0 && u.price_retail > 0 ? ((u.price_retail - cost) / u.price_retail) * 100 : null;
              return (
                <tr key={i} className="align-top">
                  <td className="td text-center"><input type="radio" name="default-unit" checked={u.is_default} onChange={() => setUnit(i, { is_default: true })} aria-label="Satuan utama" /></td>
                  <td className="td"><input className="input py-1.5" value={u.name} onChange={(e) => setUnit(i, { name: e.target.value })} placeholder="kg, bal 5 kg" /></td>
                  <td className="td"><input className="input num py-1.5" inputMode="numeric" value={u.factor || ""} onChange={(e) => setUnit(i, { factor: parseInt(e.target.value.replace(/\D/g, "") || "0", 10) })} /></td>
                  <td className="td"><input className="input num py-1.5" value={u.barcode} onChange={(e) => setUnit(i, { barcode: e.target.value })} /></td>
                  <td className="td">
                    <MoneyInput value={u.price_retail} disabled={!!u.id && !canEditExistingPrice} onChange={(n) => setUnit(i, { price_retail: n })} className="py-1.5" />
                    {margin !== null && <div className={`mt-1 text-xs ${margin < 0 ? "text-cabai-500" : "text-ink-mute"}`}>Margin {margin.toFixed(0)}%</div>}
                  </td>
                  <td className="td">
                    <button className="rounded p-1.5 text-ink-mute hover:bg-cabai-50 hover:text-cabai-500 disabled:opacity-30" disabled={f.units.length === 1} onClick={() => set("units", f.units.filter((_, j) => j !== i))} aria-label="Hapus satuan">
                      <Trash2 size={15} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <button className="btn-outline mt-2" onClick={() => set("units", [...f.units, blankUnit()])}>
        <Plus size={16} /> Tambah satuan
      </button>

      {!product && (
        <>
          <h3 className="mt-6 font-bold">Stok awal</h3>
          <div className="mt-2 grid grid-cols-3 gap-3">
            <div>
              <label className="label" htmlFor="i-qty">Jumlah</label>
              <input id="i-qty" className="input num" inputMode="decimal" value={initQty} onChange={(e) => setInitQty(e.target.value)} placeholder="0" />
            </div>
            <div>
              <label className="label" htmlFor="i-unit">Satuan</label>
              <select id="i-unit" className="input" value={initUnit} onChange={(e) => setInitUnit(Number(e.target.value))}>
                {f.units.map((u, i) => <option key={i} value={i}>{u.name || `Satuan ${i + 1}`}</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="i-cost">Harga modal per {f.units[initUnit]?.name || "satuan"}</label>
              <MoneyInput id="i-cost" value={initCost} onChange={setInitCost} />
            </div>
          </div>
        </>
      )}
      {product && (
        <>
          <h3 className="mt-6 font-bold">Stok per batch</h3>
          <p className="text-ink-soft">
            Total stok produk: <b className="num text-ink">{describeStock(product)}</b> · jumlah seluruh batch:{" "}
            <b className="num text-ink">{describeStock(product, batches.reduce((s, b) => s + b.qty_base, 0))}</b>.
            Stok diubah lewat menu Pembelian atau Stok (barang masuk / opname / repack).
          </p>
          {batches.length > 0 && (
            <div className="mt-2 overflow-hidden rounded-xl ring-1 ring-line">
              <table className="w-full text-sm">
                <thead className="bg-page">
                  <tr>
                    <th className="th">No. batch</th>
                    <th className="th">Kedaluwarsa</th>
                    <th className="th text-right">Stok</th>
                  </tr>
                </thead>
                <tbody>
                  {batches.map((b) => {
                    const expired = !!b.expiry_date && b.expiry_date < todayLocal();
                    return (
                      <tr key={b.id}>
                        <td className="td font-semibold">{b.batch_no}</td>
                        <td className={`td num ${expired ? "font-semibold text-cabai-500" : "text-ink-soft"}`}>
                          {b.expiry_date ? `${b.expiry_date.split("-").reverse().join("/")}${expired ? " (kadaluwarsa)" : ""}` : "—"}
                        </td>
                        <td className="td num text-right font-semibold">{describeStock(product, b.qty_base)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
