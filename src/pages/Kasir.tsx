import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Banknote, Minus, PauseCircle, Plus, Printer, QrCode, ScanBarcode, Trash2, Undo2, Landmark } from "lucide-react";
import { useApp } from "../components/app-state";
import { MoneyInput, Modal, errText, useToast } from "../components/ui";
import { printReceipt } from "../components/Receipt";
import { describeStock, findByBarcode, listCategories, listProducts } from "../services/products";
import { checkout, checkoutTotals } from "../services/sales";
import { openShift } from "../services/shifts";
import { resolvePrice } from "../services/pricing";
import type { CartLine, Category, Channel, PaymentMethod, ProductUnit, ProductWithUnits } from "../services/types";
import { angka, parseQty, rupiah } from "../lib/format";
import { newId } from "../lib/id";

interface HeldCart {
  id: string;
  label: string;
  lines: CartLine[];
  channel: Channel;
  customer: string;
  discount: number;
}
// Transaksi yang ditahan disimpan di memori (hilang kalau aplikasi ditutup).
const held: HeldCart[] = [];

export default function Kasir() {
  const { shift, refresh } = useApp();
  const toast = useToast();
  const [products, setProducts] = useState<ProductWithUnits[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [cat, setCat] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const [lines, setLines] = useState<CartLine[]>([]);
  const [channel, setChannel] = useState<Channel>("retail");
  const [customer, setCustomer] = useState("");
  const [discount, setDiscount] = useState(0);
  const [paying, setPaying] = useState(false);
  const [done, setDone] = useState<{ id: string; change: number; total: number } | null>(null);
  const [heldOpen, setHeldOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const [p, c] = await Promise.all([listProducts(), listCategories()]);
    setProducts(p);
    setCategories(c);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const visible = useMemo(() => {
    const s = q.trim().toLowerCase();
    return products.filter(
      (p) =>
        (!cat || p.category_id === cat) &&
        (!s || p.name.toLowerCase().includes(s) || p.sku?.toLowerCase().includes(s) || p.units.some((u) => u.barcode === s)),
    );
  }, [products, q, cat]);

  const totals = useMemo(() => checkoutTotals({ lines, channel, discount }), [lines, channel, discount]);
  const grosir = channel === "grosir";

  const add = useCallback(
    (product: ProductWithUnits, unit: ProductUnit = product.units[0], qty = 1) => {
      if (!unit) return toast("error", `${product.name} belum punya satuan jual`);
      setLines((ls) => {
        const i = ls.findIndex((l) => l.product.id === product.id && l.unit.id === unit.id);
        if (i >= 0) return ls.map((l, j) => (j === i ? { ...l, qty: l.qty + qty } : l));
        return [...ls, { key: newId(), product, unit, qty, manualPrice: null }];
      });
    },
    [toast],
  );

  const onSearchEnter = async () => {
    const code = q.trim();
    if (!code) return;
    const hit = await findByBarcode(code);
    if (hit) {
      add(hit.product, hit.unit);
      setQ("");
      return;
    }
    if (visible.length === 1) {
      add(visible[0]);
      setQ("");
      return;
    }
    toast("error", `Barang "${code}" tidak ditemukan`);
  };

  const update = (key: string, patch: Partial<CartLine>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const remove = (key: string) => setLines((ls) => ls.filter((l) => l.key !== key));

  const reset = () => {
    setLines([]);
    setDiscount(0);
    setCustomer("");
    setChannel("retail");
  };

  const hold = () => {
    if (!lines.length) return;
    held.push({
      id: newId(),
      label: customer || `Transaksi ${held.length + 1}`,
      lines,
      channel,
      customer,
      discount,
    });
    reset();
    toast("ok", "Transaksi ditahan");
  };

  // Shortcut keyboard kasir.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (paying || done) return;
      if (e.key === "F2") {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (e.key === "F4") {
        e.preventDefault();
        setChannel((c) => (c === "retail" ? "grosir" : "retail"));
      } else if (e.key === "F12" || (e.ctrlKey && e.key === "Enter")) {
        e.preventDefault();
        if (lines.length && shift) setPaying(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lines.length, paying, done, shift]);

  return (
    <div className="flex h-full min-h-0">
      {/* ------------------------------------------------ katalog */}
      <section className="flex min-w-0 flex-1 flex-col p-5">
        <div className="relative">
          <ScanBarcode className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-mute" size={20} />
          <input
            ref={searchRef}
            autoFocus
            className="input h-12 pl-11 pr-20 text-base"
            placeholder="Scan barcode atau ketik nama barang"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void onSearchEnter()}
          />
          <span className="kbd absolute right-3.5 top-1/2 -translate-y-1/2 text-ink-mute">F2</span>
        </div>

        <div className="mt-3 flex flex-wrap gap-1.5">
          {[{ id: null as number | null, name: "Semua" }, ...categories].map((c) => (
            <button
              key={c.id ?? "all"}
              onClick={() => setCat(c.id)}
              className={`rounded-full px-3 py-1 text-sm font-semibold transition-colors ${
                cat === c.id ? "bg-ink text-white" : "bg-surface text-ink-soft ring-1 ring-line hover:text-ink"
              }`}
            >
              {c.name}
            </button>
          ))}
        </div>

        <div className="mt-4 grid min-h-0 flex-1 auto-rows-min grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-3 overflow-y-auto pb-2 pr-1">
          {visible.map((p) => {
            const low = p.track_stock && p.stock_base <= p.min_stock_base;
            return (
              <div key={p.id} className="panel flex flex-col overflow-hidden">
                <button className="flex-1 px-3.5 pb-2 pt-3 text-left hover:bg-page" onClick={() => add(p)}>
                  <div className="line-clamp-2 font-semibold leading-snug">{p.name}</div>
                  <div className={`num mt-1 text-xs ${p.stock_base <= 0 ? "text-cabai-500" : low ? "text-kunyit-700" : "text-ink-mute"}`}>
                    {p.track_stock ? `Stok ${describeStock(p)}` : "Stok tidak dilacak"}
                  </div>
                </button>
                <div className="flex flex-wrap gap-1 border-t border-line px-2 py-2">
                  {p.units.map((u) => {
                    const pr = resolvePrice(u, 1, channel);
                    return (
                      <button
                        key={u.id}
                        onClick={() => add(p, u)}
                        title={`Tambah 1 ${u.name}`}
                        className={`num rounded-md px-2 py-1 text-xs font-semibold ${
                          grosir && pr.type === "grosir"
                            ? "bg-kunyit-50 text-kunyit-700 hover:bg-kunyit-100"
                            : "bg-pandan-50 text-pandan-700 hover:bg-pandan-100"
                        }`}
                      >
                        {u.name} · {rupiah(pr.price)}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
          {visible.length === 0 && (
            <div className="col-span-full py-16 text-center text-ink-soft">
              {products.length === 0 ? "Belum ada produk. Tambahkan di menu Produk." : "Tidak ada barang yang cocok."}
            </div>
          )}
        </div>
      </section>

      {/* ------------------------------------------------ keranjang */}
      <aside className="flex w-[440px] shrink-0 flex-col border-l border-line bg-surface">
        <div className={`border-b px-4 pb-3 pt-4 transition-colors ${grosir ? "border-kunyit-100 bg-kunyit-50" : "border-pandan-100 bg-pandan-50"}`}>
          <div className="flex items-center gap-2">
            <div role="radiogroup" aria-label="Tingkat harga" className="grid flex-1 grid-cols-2 rounded-xl bg-white/70 p-1 ring-1 ring-black/5">
              {(["retail", "grosir"] as Channel[]).map((c) => (
                <button
                  key={c}
                  role="radio"
                  aria-checked={channel === c}
                  onClick={() => setChannel(c)}
                  className={`rounded-lg py-2 text-sm font-bold transition-colors ${
                    channel === c ? (c === "grosir" ? "bg-kunyit-500 text-white" : "bg-pandan-600 text-white") : "text-ink-soft hover:text-ink"
                  }`}
                >
                  {c === "retail" ? "Harga eceran" : "Harga grosir"}
                </button>
              ))}
            </div>
            <span className="kbd text-ink-mute">F4</span>
          </div>
          {grosir && (
            <input
              className="input mt-2.5"
              placeholder="Nama toko / pelanggan grosir (opsional)"
              value={customer}
              onChange={(e) => setCustomer(e.target.value)}
            />
          )}
        </div>

        {!shift ? (
          <OpenShiftInline onOpened={refresh} />
        ) : (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {lines.length === 0 ? (
                <div className="px-6 py-16 text-center text-ink-soft">
                  <p className="font-semibold text-ink">Keranjang kosong</p>
                  <p className="mt-1">Scan barcode, ketik nama barang, atau klik harga satuan di katalog.</p>
                  {held.length > 0 && (
                    <button className="btn-outline mt-4" onClick={() => setHeldOpen(true)}>
                      <Undo2 size={16} /> Lanjutkan transaksi ditahan ({held.length})
                    </button>
                  )}
                </div>
              ) : (
                <ul>
                  {totals.priced.map((p) => (
                    <CartRow key={p.line.key} p={p} onUpdate={update} onRemove={remove} />
                  ))}
                </ul>
              )}
            </div>

            <div className="border-t border-line px-4 py-3">
              <div className="flex items-center justify-between text-ink-soft">
                <span>Subtotal · {lines.length} baris</span>
                <span className="num">{rupiah(totals.subtotal)}</span>
              </div>
              <div className="mt-2 flex items-center justify-between gap-3">
                <label htmlFor="disc" className="text-ink-soft">
                  Diskon nota
                </label>
                <div className="w-40">
                  <MoneyInput id="disc" value={discount} onChange={setDiscount} className="py-1.5 text-right" />
                </div>
              </div>
              <div className="mt-3 flex items-end justify-between">
                <span className="font-semibold">Total</span>
                <span className="num text-[34px] font-extrabold leading-none tracking-tight">{rupiah(totals.total)}</span>
              </div>
              <div className="mt-3 grid grid-cols-[auto_auto_1fr] gap-2">
                <button className="btn-outline px-3" onClick={hold} disabled={!lines.length} title="Tahan transaksi">
                  <PauseCircle size={18} />
                </button>
                <button
                  className="btn-outline px-3"
                  onClick={() => (lines.length ? reset() : held.length && setHeldOpen(true))}
                  title={lines.length ? "Kosongkan keranjang" : "Transaksi ditahan"}
                >
                  {lines.length ? <Trash2 size={18} /> : <Undo2 size={18} />}
                </button>
                <button
                  className={`btn h-12 text-base text-white ${grosir ? "bg-kunyit-600 hover:bg-kunyit-700" : "bg-pandan-600 hover:bg-pandan-700"}`}
                  disabled={!lines.length}
                  onClick={() => setPaying(true)}
                >
                  Bayar <span className="kbd">F12</span>
                </button>
              </div>
            </div>
          </>
        )}
      </aside>

      {paying && (
        <PayModal
          total={totals.total}
          onClose={() => setPaying(false)}
          onPay={async (method, paid) => {
            try {
              const id = await checkout({ lines, channel, discount, paymentMethod: method, paid, customerName: customer });
              setPaying(false);
              setDone({ id, total: totals.total, change: method === "tunai" ? paid - totals.total : 0 });
              reset();
              void load();
            } catch (e) {
              toast("error", errText(e));
            }
          }}
        />
      )}

      {done && (
        <Modal
          title="Transaksi berhasil"
          onClose={() => {
            setDone(null);
            searchRef.current?.focus();
          }}
          footer={
            <>
              <button className="btn-outline" onClick={() => printReceipt(done.id).catch((e) => toast("error", errText(e)))}>
                <Printer size={16} /> Cetak struk
              </button>
              <button
                className="btn-primary"
                autoFocus
                onClick={() => {
                  setDone(null);
                  searchRef.current?.focus();
                }}
              >
                Transaksi baru
              </button>
            </>
          }
        >
          <div className="py-4 text-center">
            <div className="text-ink-soft">Kembalian</div>
            <div className="num mt-1 text-5xl font-extrabold tracking-tight text-pandan-700">{rupiah(done.change)}</div>
            <div className="num mt-2 text-ink-soft">Total {rupiah(done.total)}</div>
          </div>
        </Modal>
      )}

      {heldOpen && (
        <Modal title="Transaksi ditahan" onClose={() => setHeldOpen(false)}>
          <ul className="divide-y divide-line">
            {held.map((h, i) => (
              <li key={h.id} className="flex items-center justify-between gap-3 py-2.5">
                <div>
                  <div className="font-semibold">{h.label}</div>
                  <div className="text-xs text-ink-mute">
                    {h.lines.length} baris · {h.channel === "grosir" ? "grosir" : "eceran"}
                  </div>
                </div>
                <button
                  className="btn-outline"
                  onClick={() => {
                    if (lines.length) hold();
                    held.splice(i, 1);
                    setLines(h.lines);
                    setChannel(h.channel);
                    setCustomer(h.customer);
                    setDiscount(h.discount);
                    setHeldOpen(false);
                  }}
                >
                  Lanjutkan
                </button>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </div>
  );
}

function CartRow({
  p,
  onUpdate,
  onRemove,
}: {
  p: ReturnType<typeof checkoutTotals>["priced"][number];
  onUpdate: (key: string, patch: Partial<CartLine>) => void;
  onRemove: (key: string) => void;
}) {
  const { line } = p;
  const [qtyText, setQtyText] = useState(angka(line.qty, 3));
  const [editPrice, setEditPrice] = useState(false);
  useEffect(() => setQtyText(angka(line.qty, 3)), [line.qty]);

  const commitQty = () => {
    const n = parseQty(qtyText);
    if (n > 0) onUpdate(line.key, { qty: n });
    else setQtyText(angka(line.qty, 3));
  };
  const step = (d: number) => {
    const n = Math.round((line.qty + d) * 1000) / 1000;
    if (n > 0) onUpdate(line.key, { qty: n });
  };

  return (
    <li className="border-b border-line px-4 py-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 font-semibold leading-snug">{line.product.name}</div>
        <button className="-mr-1 -mt-0.5 rounded p-1 text-ink-mute hover:bg-cabai-50 hover:text-cabai-500" onClick={() => onRemove(line.key)} aria-label={`Hapus ${line.product.name}`}>
          <Trash2 size={15} />
        </button>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <div className="flex items-center rounded-lg ring-1 ring-line">
          <button className="px-2 py-1.5 text-ink-soft hover:text-ink" onClick={() => step(-1)} aria-label="Kurangi">
            <Minus size={14} />
          </button>
          <input
            className="num w-14 bg-transparent text-center font-semibold focus:outline-none"
            value={qtyText}
            inputMode="decimal"
            aria-label="Jumlah"
            onChange={(e) => setQtyText(e.target.value)}
            onBlur={commitQty}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          />
          <button className="px-2 py-1.5 text-ink-soft hover:text-ink" onClick={() => step(1)} aria-label="Tambah">
            <Plus size={14} />
          </button>
        </div>
        <select
          className="rounded-lg bg-page px-2 py-1.5 text-sm font-semibold ring-1 ring-line focus:outline-none"
          value={line.unit.id}
          aria-label="Satuan"
          onChange={(e) => onUpdate(line.key, { unit: line.product.units.find((u) => u.id === Number(e.target.value))!, manualPrice: null })}
        >
          {line.product.units.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </select>
        <div className="num ml-auto text-right font-bold">{rupiah(p.lineTotal)}</div>
      </div>
      <div className="mt-1.5 flex items-center gap-2 text-xs">
        {editPrice ? (
          <div className="w-36">
            <MoneyInput
              value={p.price}
              autoFocus
              className="py-1 text-xs"
              onChange={(n) => onUpdate(line.key, { manualPrice: n })}
              onEnter={() => setEditPrice(false)}
            />
          </div>
        ) : (
          <button className="num text-ink-soft underline decoration-dotted underline-offset-2 hover:text-ink" onClick={() => setEditPrice(true)} title="Ubah harga">
            @ {rupiah(p.price)} / {line.unit.name}
          </button>
        )}
        {p.type === "grosir" && <span className="rounded bg-kunyit-50 px-1.5 py-0.5 font-semibold text-kunyit-700">harga grosir</span>}
        {p.type === "manual" && (
          <button className="rounded bg-page px-1.5 py-0.5 font-semibold text-ink-soft ring-1 ring-line" onClick={() => { onUpdate(line.key, { manualPrice: null }); setEditPrice(false); }}>
            harga manual · reset
          </button>
        )}
      </div>
    </li>
  );
}

function PayModal({ total, onClose, onPay }: { total: number; onClose: () => void; onPay: (m: PaymentMethod, paid: number) => Promise<void> }) {
  const [method, setMethod] = useState<PaymentMethod>("tunai");
  const [paid, setPaid] = useState(0);
  const [busy, setBusy] = useState(false);
  const cash = method === "tunai";
  const enough = !cash || paid >= total;
  const quick = useMemo(() => {
    const set = new Set<number>([total]);
    for (const step of [5000, 10000, 50000, 100000]) set.add(Math.ceil(total / step) * step);
    return [...set].filter((n) => n > 0).sort((a, b) => a - b).slice(0, 5);
  }, [total]);

  const submit = async () => {
    if (!enough || busy) return;
    setBusy(true);
    await onPay(method, cash ? paid : total);
    setBusy(false);
  };

  const methods: { id: PaymentMethod; label: string; icon: typeof Banknote }[] = [
    { id: "tunai", label: "Tunai", icon: Banknote },
    { id: "qris", label: "QRIS", icon: QrCode },
    { id: "transfer", label: "Transfer", icon: Landmark },
  ];

  return (
    <Modal
      title="Pembayaran"
      onClose={onClose}
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>
            Batal
          </button>
          <button className="btn-primary min-w-40" disabled={!enough || busy} onClick={submit}>
            {busy ? "Menyimpan…" : "Selesaikan transaksi"}
          </button>
        </>
      }
    >
      <div className="text-center">
        <div className="text-ink-soft">Total tagihan</div>
        <div className="num text-4xl font-extrabold tracking-tight">{rupiah(total)}</div>
      </div>
      <div className="mt-5 grid grid-cols-3 gap-2">
        {methods.map((m) => (
          <button
            key={m.id}
            onClick={() => setMethod(m.id)}
            aria-pressed={method === m.id}
            className={`flex flex-col items-center gap-1 rounded-xl py-3 text-sm font-semibold ring-1 transition-colors ${
              method === m.id ? "bg-ink text-white ring-ink" : "ring-line hover:ring-ink-mute"
            }`}
          >
            <m.icon size={20} />
            {m.label}
          </button>
        ))}
      </div>
      {cash ? (
        <div className="mt-5">
          <label className="label" htmlFor="paid">
            Uang diterima
          </label>
          <MoneyInput id="paid" value={paid} onChange={setPaid} autoFocus className="h-12 text-lg font-bold" onEnter={submit} />
          <div className="mt-2 flex flex-wrap gap-1.5">
            {quick.map((n) => (
              <button key={n} className="num rounded-md bg-page px-2.5 py-1 text-sm font-semibold ring-1 ring-line hover:ring-ink-mute" onClick={() => setPaid(n)}>
                {n === total ? "Uang pas" : rupiah(n)}
              </button>
            ))}
          </div>
          <div className="mt-4 flex items-center justify-between rounded-xl bg-page px-4 py-3">
            <span className="font-semibold">{paid >= total ? "Kembalian" : "Kurang"}</span>
            <span className={`num text-2xl font-extrabold ${paid >= total ? "text-pandan-700" : "text-cabai-500"}`}>{rupiah(Math.abs(paid - total))}</span>
          </div>
        </div>
      ) : (
        <p className="mt-5 rounded-xl bg-page px-4 py-3 text-ink-soft">
          Pastikan pembayaran {method === "qris" ? "QRIS" : "transfer"} sebesar <b className="num text-ink">{rupiah(total)}</b> sudah masuk sebelum menyelesaikan transaksi.
        </p>
      )}
    </Modal>
  );
}

function OpenShiftInline({ onOpened }: { onOpened: () => Promise<void> }) {
  const toast = useToast();
  const [name, setName] = useState("");
  const [cash, setCash] = useState(0);
  return (
    <form
      className="flex flex-1 flex-col justify-center px-6"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await openShift(name, cash);
          await onOpened();
          toast("ok", "Shift dibuka");
        } catch (err) {
          toast("error", errText(err));
        }
      }}
    >
      <h2 className="text-lg font-bold">Buka shift dulu</h2>
      <p className="mt-1 text-ink-soft">Shift mencatat siapa yang jaga kasir dan berapa uang di laci, supaya bisa dicocokkan saat tutup.</p>
      <label className="label mt-5" htmlFor="kasir">
        Nama kasir
      </label>
      <input id="kasir" className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
      <label className="label mt-3" htmlFor="modal">
        Uang awal di laci
      </label>
      <MoneyInput id="modal" value={cash} onChange={setCash} />
      <button className="btn-primary mt-5 h-11" type="submit">
        Buka shift
      </button>
    </form>
  );
}
