import { forwardRef, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type Ref } from "react";
import { Banknote, ChevronDown, FileText, Pencil, Landmark, NotebookPen, PauseCircle, Plus, Printer, QrCode, Search, Store, Trash2, Truck, Undo2, UserPlus } from "lucide-react";
import { useApp } from "../components/app-state";
import { MoneyInput, Modal, errText, useToast } from "../components/ui";
import { printReceipt } from "../components/Receipt";
import { printDeliveryNote, printInvoice } from "../components/SalesDocs";
import { CustomerForm } from "./Pelanggan";
import { describeStock, findByBarcode, listProducts } from "../services/products";
import { checkout, checkoutTotals, summarizeSplitPayments, type PaymentPart } from "../services/sales";
import { createDeliveryOrder } from "../services/deliveries";
import { loadSaleForEdit, reviseSale } from "../services/revisions";
import { deleteHeld, holdCart, listHeld, takeHeld, type HeldCart } from "../services/held";
import { openShift } from "../services/shifts";
import { getCustomer, getCustomerPrices, listCustomers, type CustomerRow } from "../services/customers";
import { NO_PRICES, resolvePrice, type PriceMap } from "../services/pricing";
import { can, ROLE_LABEL } from "../services/session";
import type { CartLine, Customer, Fulfillment, PaymentMethod, ProductUnit, ProductWithUnits } from "../services/types";
import { angka, parseQty, parseRupiah, rupiah } from "../lib/format";
import { newId } from "../lib/id";
import { addDays, fmtDateTime, todayLocal } from "../lib/time";

export interface PayResult {
  method: PaymentMethod;
  paid: number;
  payments?: PaymentPart[];
  credit: boolean;
  dueDate: string | null;
  rememberPrices: boolean;
}

/** Nota yang sedang diedit di kasir (dibuka dari Riwayat). */
interface EditState {
  id: string;
  invoiceNo: string;
  oldTotal: number;
  /** Uang yang sudah diterima untuk nota ini. */
  received: number;
  revision: number;
}

export default function Kasir({
  active = true,
  editSaleId = null,
  onEditEnd = () => undefined,
  resumeHeldId = null,
  onResumeEnd = () => undefined,
}: {
  /** false = tab lain sedang tampil; shortcut keyboard dimatikan. */
  active?: boolean;
  editSaleId?: string | null;
  onEditEnd?: () => void;
  /** Nota ditahan yang diminta dilanjutkan dari Riwayat. */
  resumeHeldId?: string | null;
  onResumeEnd?: () => void;
}) {
  const { shift, refresh } = useApp();
  const toast = useToast();
  const [products, setProducts] = useState<ProductWithUnits[]>([]);
  const [lines, setLines] = useState<CartLine[]>([]);
  const [customer, setCustomerState] = useState<Customer | null>(null);
  const [prices, setPrices] = useState<PriceMap>(NO_PRICES);
  const [fulfillment, setFulfillment] = useState<Fulfillment>("toko");
  const [shipAddress, setShipAddress] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [discount, setDiscount] = useState(0);
  const [paying, setPaying] = useState(false);
  const [done, setDone] = useState<{ id: string; change: number; total: number; balance: number; fulfillment: Fulfillment; customer: boolean; revised?: boolean } | null>(null);
  const [edit, setEdit] = useState<EditState | null>(null);
  // Kembalian transaksi terakhir tetap tampil besar di atas sampai barang berikutnya diketik.
  const [last, setLast] = useState<{ change: number; balance: number } | null>(null);
  const [heldOpen, setHeldOpen] = useState(false);
  const [heldList, setHeldList] = useState<HeldCart[]>([]);
  const refreshHeld = useCallback(async () => setHeldList(await listHeld()), []);
  // Muat ulang saat tab Kasir tampil lagi (nota ditahan bisa dilanjutkan/dibuang dari Riwayat).
  useEffect(() => {
    if (active) void refreshHeld();
  }, [active, refreshHeld]);
  // Keterangan nota (mis. "titip ambil sore", "bon dibawa sopir"). Tercetak di struk & faktur.
  const [note, setNote] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const discRef = useRef<HTMLInputElement>(null);
  const qtyRefs = useRef(new Map<string, HTMLInputElement>());

  // Ganti pelanggan = muat harga khususnya. Harga di keranjang langsung ikut berubah.
  const setCustomer = useCallback(async (c: Customer | null) => {
    setCustomerState(c);
    setShipAddress(c?.address ?? "");
    setPrices(await getCustomerPrices(c?.id));
    if (!c) setFulfillment("toko");
  }, []);

  const load = useCallback(async () => setProducts(await listProducts()), []);
  useEffect(() => {
    void load();
  }, [load]);

  // Buka nota dari Riwayat untuk diedit. Keranjang yang sedang diisi ditahan dulu supaya tidak hilang.
  useEffect(() => {
    if (!editSaleId) return;
    let cancelled = false;
    void (async () => {
      try {
        const e = await loadSaleForEdit(editSaleId);
        if (cancelled) return;
        if (lines.length && !edit) {
          await hold();
          toast("ok", "Keranjang sebelumnya ditahan (F10 untuk melanjutkan)");
        }
        const { sale } = e.doc;
        await setCustomer(e.customer);
        setLines(e.lines);
        setFulfillment(sale.fulfillment);
        if (sale.ship_address) setShipAddress(sale.ship_address);
        setDiscount(sale.discount);
        setNote(sale.note ?? "");
        setLast(null);
        setEdit({ id: sale.id, invoiceNo: sale.invoice_no, oldTotal: sale.total, received: e.received, revision: sale.revision });
        focusSearch();
      } catch (err) {
        toast("error", errText(err));
        onEditEnd();
      }
    })();
    return () => {
      cancelled = true;
    };
    // Hanya saat nota yang diminta berubah.
  }, [editSaleId]);

  const cancelEdit = () => {
    setEdit(null);
    reset();
    onEditEnd();
  };

  const totals = useMemo(() => checkoutTotals({ lines, discount, prices }), [lines, discount, prices]);
  const gross = totals.priced.reduce((s, p) => s + p.gross, 0);
  const itemDisc = totals.priced.reduce((s, p) => s + p.discount, 0);
  // Kuning kunyit = pelanggan dengan harga khusus aktif, hijau = pembeli umum.
  const grosir = !!customer;
  const kirim = fulfillment === "kirim";

  const focusSearch = useCallback(() => {
    searchRef.current?.focus();
    searchRef.current?.select();
  }, []);

  // Setelah barang dipilih, kursor pindah ke kolom qty baris itu.
  useEffect(() => {
    if (!focusKey) return;
    const el = qtyRefs.current.get(focusKey);
    el?.focus();
    el?.select();
    setFocusKey(null);
  }, [focusKey, lines]);

  /** `toQty` = pindah ke kolom qty. Hasil scan barcode tetap di kolom cari supaya scan berikutnya langsung masuk. */
  const add = useCallback((product: ProductWithUnits, unit: ProductUnit, toQty: boolean) => {
    setLast(null);
    setLines((ls) => {
      const hit = ls.find((l) => l.product.id === product.id && l.unit.id === unit.id);
      const key = hit?.key ?? newId();
      if (toQty) setFocusKey(key);
      if (hit) return ls.map((l) => (l === hit ? { ...l, qty: l.qty + 1 } : l));
      return [...ls, { key, product, unit, qty: 1, manualPrice: null }];
    });
  }, []);

  const update = (key: string, patch: Partial<CartLine>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const remove = (key: string) => {
    setLines((ls) => ls.filter((l) => l.key !== key));
    focusSearch();
  };

  const reset = () => {
    setLines([]);
    setDiscount(0);
    setNote("");
    void setCustomer(null);
  };

  /** Baris barang yang sedang aktif (sel yang difokus), atau barang terakhir kalau fokus di kolom cari. */
  const activeRow = () => {
    const nav = document.activeElement?.getAttribute("data-nav");
    return nav ? Number(nav.split(":")[0]) : lines.length - 1;
  };

  /** F1: buka daftar pilihan satuan untuk barang aktif. Pilih dengan ↑↓ lalu Enter, Esc = batal. */
  const openUnitPicker = () => {
    const row = activeRow();
    if (!lines[row]) return;
    document.querySelector(`[data-nav="${row}:1"]`)?.dispatchEvent(new CustomEvent(OPEN_UNITS));
  };

  /** Simpan keranjang ke daftar ditahan (database), lalu kosongkan kasir. */
  const hold = async () => {
    if (!lines.length || edit) return;
    try {
      await holdCart({ lines, customerId: customer?.id, fulfillment, shipAddress, discount, note });
      reset();
      await refreshHeld();
      toast("ok", "Transaksi ditahan · lihat di Riwayat atau tekan F10");
    } catch (e) {
      toast("error", errText(e));
    }
  };

  /** Lanjutkan nota ditahan. Keranjang yang sedang diisi ditahan dulu supaya tidak tertimpa. */
  const resume = async (id: string) => {
    try {
      if (edit) throw new Error("Selesaikan atau batalkan edit nota dulu");
      if (lines.length) await hold();
      const t = await takeHeld(id);
      await setCustomer(t.customer);
      setLines(t.lines);
      setFulfillment(t.held.fulfillment);
      if (t.held.ship_address) setShipAddress(t.held.ship_address);
      setDiscount(t.held.discount);
      setNote(t.held.note ?? "");
      setLast(null);
      setHeldOpen(false);
      await refreshHeld();
      if (t.skipped.length) toast("error", `Barang tidak aktif lagi, dilewati: ${t.skipped.join(", ")}`);
      focusSearch();
    } catch (e) {
      toast("error", errText(e));
    }
  };

  useEffect(() => {
    if (!resumeHeldId) return;
    void resume(resumeHeldId).finally(onResumeEnd);
    // Hanya saat nota yang diminta berubah.
  }, [resumeHeldId]);

  // Shortcut keyboard kasir.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!active || paying || done || pickerOpen || heldOpen || noteOpen) return;
      const keys: Record<string, () => void> = {
        F1: openUnitPicker,
        F2: focusSearch,
        F3: () => setPickerOpen(true),
        F8: () => lines.length && shift && setPaying(true),
        F7: () => discRef.current?.focus(),
        F4: () => setNoteOpen(true),
        F9: () => void hold(),
        F10: () => heldList.length && setHeldOpen(true),
        F12: () => customer && setFulfillment((f) => (f === "toko" ? "kirim" : "toko")),
      };
      const fn = keys[e.key] ?? (e.ctrlKey && e.key === "Enter" ? keys.F8 : undefined);
      if (fn) {
        e.preventDefault();
        fn();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const big = lines.length === 0 && last ? (last.balance > 0 ? { label: "Sisa piutang", v: last.balance, tone: "text-kunyit-600" } : { label: "Kembali", v: last.change, tone: "text-cabai-500" }) : { label: "Total", v: totals.total, tone: grosir ? "text-kunyit-700" : "text-pandan-700" };

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      {/* ------------------------------------------------ pelanggan & jenis pesanan */}
      <div className={`flex flex-wrap items-center gap-2 border-b px-4 py-2 ${grosir ? "border-kunyit-100 bg-kunyit-50" : "border-pandan-100 bg-pandan-50"}`}>
        <button
          className="flex min-w-[260px] items-center gap-2 rounded-lg bg-white/80 px-3 py-1.5 text-left ring-1 ring-black/5 hover:ring-ink-mute"
          onClick={() => setPickerOpen(true)}
          aria-haspopup="dialog"
        >
          <div className="min-w-0 flex-1">
            <div className="truncate font-bold leading-tight">{customer ? customer.name : "Pembeli umum"}</div>
            <div className="truncate text-xs text-ink-soft">
              {customer ? (prices.size ? `${prices.size} harga khusus aktif` : "Belum ada harga khusus") : "Harga umum"}
            </div>
          </div>
          <ChevronDown size={16} className="shrink-0 text-ink-mute" />
          <span className="kbd text-ink-mute">F3</span>
        </button>
        <div role="radiogroup" aria-label="Jenis pesanan" className="flex rounded-lg bg-white/70 p-0.5 ring-1 ring-black/5">
          {(["toko", "kirim"] as Fulfillment[]).map((f) => (
            <button
              key={f}
              role="radio"
              aria-checked={fulfillment === f}
              disabled={f === "kirim" && !customer}
              title={f === "kirim" && !customer ? "Pilih pelanggan dulu untuk pesanan kirim" : undefined}
              onClick={() => setFulfillment(f)}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                fulfillment === f ? (grosir ? "bg-kunyit-500 text-white" : "bg-pandan-600 text-white") : "text-ink-soft hover:text-ink"
              }`}
            >
              {f === "toko" ? <Store size={15} /> : <Truck size={15} />}
              {f === "toko" ? "Di toko" : "Kirim"}
            </button>
          ))}
        </div>
        <span className="kbd text-ink-mute">F12</span>
        {kirim && (
          <input
            className="input min-w-0 flex-1 py-1.5"
            placeholder="Alamat kirim"
            aria-label="Alamat kirim"
            value={shipAddress.replace(/\n/g, ", ")}
            onChange={(e) => setShipAddress(e.target.value)}
          />
        )}
        <button
          className={`flex min-w-0 max-w-sm items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ring-1 ${note ? "bg-white font-semibold ring-kunyit-500" : "bg-white/70 text-ink-soft ring-black/5 hover:text-ink"}`}
          onClick={() => setNoteOpen(true)}
          title={note || "Tambah keterangan nota"}
        >
          <NotebookPen size={15} className="shrink-0" />
          <span className="truncate">{note || "Keterangan"}</span>
          <span className="kbd shrink-0">F4</span>
        </button>
        <div className="ml-auto flex items-center gap-2">
          {heldList.length > 0 && (
            <button className="btn-outline py-1.5" onClick={() => setHeldOpen(true)}>
              <Undo2 size={15} /> Ditahan ({heldList.length}) <span className="kbd">F10</span>
            </button>
          )}
        </div>
      </div>

      {edit && (
        <div className="flex flex-wrap items-center gap-3 border-b border-kunyit-500 bg-kunyit-100 px-4 py-2 text-sm">
          <Pencil size={16} className="text-kunyit-700" />
          <span>
            Mengedit nota <b className="num">{edit.invoiceNo}</b>
            {edit.revision > 0 && ` (sudah direvisi ${edit.revision}×)`} · total lama <b className="num">{rupiah(edit.oldTotal)}</b> · sudah dibayar{" "}
            <b className="num">{rupiah(edit.received)}</b>
          </span>
          <button className="btn-outline ml-auto py-1" onClick={cancelEdit}>
            Batal edit
          </button>
        </div>
      )}

      {/* ------------------------------------------------ angka besar */}
      <div className="flex items-end justify-between gap-4 border-b border-line px-6 py-2">
        <div className="pb-2 text-lg font-bold uppercase tracking-wide text-ink-soft">{big.label}</div>
        <div className={`num text-[76px] font-extrabold leading-none tracking-tight ${big.tone}`}>{rupiah(big.v)}</div>
      </div>

      {!shift ? (
        <div className="flex flex-1 justify-center overflow-y-auto">
          <div className="flex w-full max-w-sm">
            <OpenShiftInline onOpened={refresh} />
          </div>
        </div>
      ) : (
        <>
          {/* ------------------------------------------------ tabel barang */}
          <div className="min-h-0 flex-1 overflow-y-auto">
            <table className="w-full table-fixed border-collapse text-[15px]">
              <colgroup>
                <col className="w-12" />
                <col />
                <col className="w-20" />
                <col className="w-32" />
                <col className="w-32" />
                <col className="w-[4.5rem]" />
                <col className="w-28" />
                <col className="w-36" />
                <col className="w-10" />
              </colgroup>
              <thead className="sticky top-0 z-10 bg-pandan-100 text-left text-sm font-bold uppercase tracking-wide text-ink [&_th]:px-2">
                <tr>
                  <th className="kc text-center">No</th>
                  <th className="kc">Nama barang</th>
                  <th className="kc text-right">Qty</th>
                  <th className="kc">Satuan</th>
                  <th className="kc text-right">Harga</th>
                  <th className="kc text-right">Disc %</th>
                  <th className="kc text-right">Disc Rp</th>
                  <th className="kc text-right">Subtotal</th>
                  <th className="kc" />
                </tr>
              </thead>
              <tbody>
                {totals.priced.map((p, i) => (
                  <CartRow
                    key={p.line.key}
                    row={i}
                    p={p}
                    onUpdate={update}
                    onRemove={remove}
                    onDone={focusSearch}
                    qtyRef={(el) => (el ? qtyRefs.current.set(p.line.key, el) : qtyRefs.current.delete(p.line.key))}
                  />
                ))}
                <EntryRow ref={searchRef} no={lines.length + 1} products={products} prices={prices} onPick={add} />
                {Array.from({ length: Math.max(0, 14 - lines.length) }, (_, i) => (
                  <tr
                    key={`f${i}`}
                    aria-hidden="true"
                    className="cursor-text"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      focusSearch();
                    }}
                  >
                    {Array.from({ length: 9 }, (_, j) => (
                      <td key={j} className="kc h-9" />
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* ------------------------------------------------ bawah: shortcut & ringkasan */}
          <div className="flex gap-4 border-t border-line bg-page px-4 py-3">
            <div className="flex min-w-0 flex-1 flex-col justify-between gap-2">
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-semibold text-ink-soft">
                {[
                  ["F1", "Pilih satuan"],
                  ["F2", "Cari barang"],
                  ["F3", "Pelanggan"],
                  ["F4", "Keterangan"],
                  ["F7", "Diskon nota"],
                  ["F8", "Bayar"],
                  ["F9", "Tahan"],
                  ["F10", "Lanjutkan ditahan"],
                  ["F12", "Toko / kirim"],
                  ["Enter", "Qty → satuan → harga → barang baru"],
                  ["← ↑ → ↓", "Pindah sel"],
                  ["Del", "Hapus barang"],
                ].map(([k, l]) => (
                  <span key={k}>
                    <span className="kbd mr-1">{k}</span>
                    {l}
                  </span>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <button className="btn-outline" onClick={() => void hold()} disabled={!lines.length || !!edit}>
                  <PauseCircle size={16} /> Tahan
                </button>
                <button className="btn-outline" onClick={reset} disabled={!lines.length || !!edit}>
                  <Trash2 size={16} /> Kosongkan
                </button>
                {kirim && customer && !edit && (
                  <button
                    className="btn-outline border-kunyit-500/50 text-kunyit-700"
                    disabled={!lines.length}
                    onClick={async () => {
                      try {
                        await createDeliveryOrder({
                          customerId: customer.id,
                          lines,
                          discount,
                          shipAddress,
                          note,
                        });
                        reset();
                        toast("ok", "Draft pesanan kirim dibuat (stok belum dipotong) · buka tab Pesanan kirim");
                      } catch (e) {
                        toast("error", errText(e));
                      }
                    }}
                  >
                    <Truck size={16} /> Simpan draft kirim
                  </button>
                )}
              </div>
            </div>
            <dl className="num grid w-80 grid-cols-[1fr_auto] items-center gap-x-4 gap-y-0.5 text-sm">
              <dt className="text-ink-soft">Subtotal · {lines.length} barang</dt>
              <dd className="text-right">{rupiah(gross)}</dd>
              <dt className="text-ink-soft">Diskon barang</dt>
              <dd className="text-right">{itemDisc ? `−${rupiah(itemDisc)}` : "—"}</dd>
              <dt className="text-ink-soft">
                <label htmlFor="disc">Diskon nota</label> <span className="kbd">F7</span>
              </dt>
              <dd className="w-32">
                <CellMoney id="disc" inputRef={discRef} value={discount} onChange={setDiscount} onEnter={focusSearch} className="rounded-md bg-surface py-0.5 ring-1 ring-line focus:bg-kunyit-100 focus:ring-2 focus:ring-kunyit-500" />
              </dd>
              <dt className="mt-1 text-base font-bold">Grand total</dt>
              <dd className="mt-1 text-right text-xl font-extrabold">{rupiah(totals.total)}</dd>
            </dl>
            <button
              className={`btn w-40 flex-col text-lg text-white ${grosir ? "bg-kunyit-600 hover:bg-kunyit-700" : "bg-pandan-600 hover:bg-pandan-700"}`}
              disabled={!lines.length}
              onClick={() => setPaying(true)}
            >
              {edit ? "Simpan edit" : "Bayar"} <span className="kbd">F8</span>
            </button>
          </div>
        </>
      )}

      {paying && edit && (
        <EditSaveModal
          edit={edit}
          total={totals.total}
          customer={customer}
          hasManual={totals.priced.some((p) => p.type === "manual")}
          onClose={() => setPaying(false)}
          onSave={async (r) => {
            try {
              const res = await reviseSale(edit.id, {
                lines,
                discount,
                customerId: customer?.id,
                fulfillment,
                shipAddress,
                dueDate: r.dueDate,
                rememberPrices: r.rememberPrices,
                note,
                reason: r.reason,
                payNow: r.payNow,
                refundMethod: r.refundMethod,
              });
              setPaying(false);
              setDone({ id: edit.id, total: totals.total, change: res.refund, balance: res.balance, fulfillment, customer: !!customer, revised: true });
              setLast(null);
              setEdit(null);
              reset();
              onEditEnd();
              void load();
            } catch (e) {
              toast("error", errText(e));
            }
          }}
        />
      )}

      {paying && !edit && (
        <PayModal
          total={totals.total}
          customer={customer}
          fulfillment={fulfillment}
          hasManual={totals.priced.some((p) => p.type === "manual")}
          onClose={() => setPaying(false)}
          onPay={async (r) => {
            try {
              const id = await checkout({
                lines,
                discount,
                paymentMethod: r.method,
                paid: r.paid,
                payments: r.payments,
                customerId: customer?.id,
                fulfillment,
                shipAddress,
                credit: r.credit,
                dueDate: r.dueDate,
                rememberPrices: r.rememberPrices,
                note,
              });
              let change = 0;
              let balance = 0;
              if (r.payments && r.payments.length > 0) {
                const sp = summarizeSplitPayments(totals.total, r.payments);
                change = sp.change;
                balance = sp.balance;
              } else {
                const paidNow = r.method === "tunai" || r.credit ? Math.min(r.paid, totals.total) : totals.total;
                change = r.method === "tunai" ? Math.max(0, r.paid - totals.total) : 0;
                balance = totals.total - paidNow;
              }
              setPaying(false);
              const result = {
                id,
                total: totals.total,
                change,
                balance,
                fulfillment,
                customer: !!customer,
              };
              setDone(result);
              setLast({ change: result.change, balance: result.balance });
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
          title={done.revised ? "Nota berhasil diedit" : "Transaksi berhasil"}
          onClose={() => {
            setDone(null);
            focusSearch();
          }}
          footer={
            <>
              <button className="btn-outline" onClick={() => printReceipt(done.id).catch((e) => toast("error", errText(e)))}>
                <Printer size={16} /> Struk
              </button>
              {done.customer && (
                <button className="btn-outline" onClick={() => printInvoice(done.id).catch((e) => toast("error", errText(e)))}>
                  <FileText size={16} /> Faktur
                </button>
              )}
              {done.fulfillment === "kirim" && (
                <button className="btn-outline" onClick={() => printDeliveryNote(done.id).catch((e) => toast("error", errText(e)))}>
                  <Truck size={16} /> Surat jalan
                </button>
              )}
              <button
                className="btn-primary"
                autoFocus
                onClick={() => {
                  setDone(null);
                  focusSearch();
                }}
              >
                Transaksi baru
              </button>
            </>
          }
        >
          <div className="py-4 text-center">
            {done.balance > 0 ? (
              <>
                <div className="text-ink-soft">Sisa jadi piutang</div>
                <div className="num mt-1 text-5xl font-extrabold tracking-tight text-kunyit-700">{rupiah(done.balance)}</div>
              </>
            ) : (
              <>
                <div className="text-ink-soft">{done.revised ? "Uang dikembalikan ke pembeli" : "Kembalian"}</div>
                <div className="num mt-1 text-5xl font-extrabold tracking-tight text-cabai-500">{rupiah(done.change)}</div>
              </>
            )}
            <div className="num mt-2 text-ink-soft">
              Total {rupiah(done.total)}
              {done.fulfillment === "kirim" && " · pesanan kirim: cetak faktur & surat jalan"}
            </div>
          </div>
        </Modal>
      )}

      {pickerOpen && (
        <CustomerPicker
          current={customer}
          onClose={() => {
            setPickerOpen(false);
            focusSearch();
          }}
          onPick={(c) => {
            setPickerOpen(false);
            void setCustomer(c);
            focusSearch();
          }}
        />
      )}

      {noteOpen && (
        <NoteModal
          value={note}
          onClose={() => {
            setNoteOpen(false);
            focusSearch();
          }}
          onSave={(v) => {
            setNote(v.trim());
            setNoteOpen(false);
            focusSearch();
          }}
        />
      )}

      {heldOpen && (
        <Modal title="Transaksi ditahan" onClose={() => setHeldOpen(false)} width="max-w-2xl">
          {heldList.length === 0 ? (
            <p className="py-6 text-center text-ink-soft">Tidak ada transaksi yang ditahan.</p>
          ) : (
            <ul className="divide-y divide-line">
              {heldList.map((h) => (
                <li key={h.id} className="flex items-center gap-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold">{h.customer_name ?? "Pembeli umum"}</div>
                    <div className="truncate text-xs text-ink-mute">
                      {fmtDateTime(h.created_at)} · {h.item_count} barang · {h.fulfillment === "kirim" ? "kirim" : "di toko"}
                      {h.note ? ` · ${h.note}` : ""}
                    </div>
                  </div>
                  <span className="num font-bold">{rupiah(h.total)}</span>
                  <button
                    className="rounded p-1.5 text-cabai-500 hover:bg-cabai-50"
                    title="Buang nota ditahan"
                    aria-label="Buang nota ditahan"
                    onClick={async () => {
                      await deleteHeld(h.id);
                      await refreshHeld();
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                  <button className="btn-outline" onClick={() => void resume(h.id)}>
                    Lanjutkan
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Modal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- baris input cari barang

interface Option {
  product: ProductWithUnits;
  unit: ProductUnit;
}

/**
 * Baris kuning di tabel: ketik beberapa huruf kunci (boleh beberapa kata, urutan bebas),
 * muncul daftar barang+satuan yang cocok, pilih dengan klik / panah + Enter.
 * Barcode yang di-scan langsung masuk tanpa memilih.
 */
const EntryRow = forwardRef<HTMLInputElement, { no: number; products: ProductWithUnits[]; prices: PriceMap; onPick: (p: ProductWithUnits, u: ProductUnit, toQty: boolean) => void }>(
  function EntryRow({ no, products, prices, onPick }, ref) {
    const toast = useToast();
    const [q, setQ] = useState("");
    const [active, setActive] = useState(0);
    const [box, setBox] = useState<DOMRect | null>(null);
    const inputRef = useRef<HTMLInputElement | null>(null);

    const options = useMemo(() => {
      const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
      if (!tokens.length) return [];
      const out: Option[] = [];
      for (const product of products) {
        for (const unit of product.units) {
          const hay = `${product.name} ${unit.name} ${product.sku ?? ""} ${unit.barcode ?? ""}`.toLowerCase();
          if (tokens.every((t) => hay.includes(t))) out.push({ product, unit });
        }
      }
      return out.slice(0, 40);
    }, [q, products]);

    useEffect(() => {
      setActive(0);
      setBox(q && inputRef.current ? inputRef.current.getBoundingClientRect() : null);
    }, [q]);

    const pick = (o: Option, scanned = false) => {
      onPick(o.product, o.unit, !scanned);
      setQ("");
    };

    const onEnter = async () => {
      const code = q.trim();
      if (!code) return;
      const hit = /^\S+$/.test(code) ? await findByBarcode(code) : undefined;
      if (hit) return pick(hit, true);
      if (options[active]) return pick(options[active]);
      toast("error", `Barang "${code}" tidak ditemukan`);
    };

    // Daftar pilihan memakai posisi fixed supaya tidak terpotong area tabel yang bisa digulir.
    const below = box ? window.innerHeight - box.bottom > 280 : true;
    return (
      <tr className="bg-kunyit-50">
        <td className="kc text-center text-ink-mute">{no}</td>
        <td className="kc p-0" colSpan={8}>
          <div className="flex items-center gap-2 px-2">
            <Search size={16} className="shrink-0 text-ink-mute" />
            <input
              ref={(el) => {
                inputRef.current = el;
                if (typeof ref === "function") ref(el);
                else if (ref) ref.current = el;
              }}
              autoFocus
              data-nav-search=""
              className="h-9 w-full bg-transparent text-[15px] font-semibold placeholder:font-normal placeholder:text-ink-mute focus:outline-none"
              placeholder="Ketik nama barang (mis. mak spi bal) atau scan barcode…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onBlur={() => setTimeout(() => setBox(null), 150)}
              onFocus={() => q && inputRef.current && setBox(inputRef.current.getBoundingClientRect())}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setActive((i) => Math.min(i + 1, options.length - 1));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  // Daftar pilihan tertutup → naik ke kolom qty baris barang terakhir.
                  if (!q) focusCell(no - 2, 0);
                  else setActive((i) => Math.max(i - 1, 0));
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  void onEnter();
                } else if (e.key === "Escape") setQ("");
              }}
            />
            <span className="kbd shrink-0 text-ink-mute">F2</span>
          </div>
          {box && q && (
            <div
              className="fixed z-30 overflow-hidden rounded-lg bg-surface shadow-lift ring-1 ring-line"
              style={{ left: box.left - 24, width: Math.min(760, window.innerWidth - box.left), ...(below ? { top: box.bottom + 2 } : { bottom: window.innerHeight - box.top + 2 }) }}
            >
              {options.length === 0 ? (
                <div className="px-3 py-3 text-ink-soft">Tidak ada barang yang cocok dengan "{q}".</div>
              ) : (
                <ul className="max-h-72 overflow-y-auto" role="listbox">
                  {options.map((o, i) => {
                    const pr = resolvePrice(o.unit, prices);
                    const low = o.product.track_stock && o.product.stock_base <= 0;
                    return (
                      <li key={o.unit.id} role="option" aria-selected={i === active}>
                        <button
                          className={`grid w-full grid-cols-[1fr_9rem_8rem_8rem] items-center gap-3 px-3 py-1.5 text-left ${i === active ? "bg-pandan-50" : "hover:bg-page"}`}
                          onMouseEnter={() => setActive(i)}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => pick(o)}
                        >
                          <span className="truncate font-semibold">{o.product.name}</span>
                          <span className="truncate text-ink-soft">{o.unit.name}</span>
                          <span className={`num text-right font-semibold ${pr.type === "grosir" ? "text-kunyit-700" : ""}`}>{rupiah(pr.price)}</span>
                          <span className={`num truncate text-right text-xs ${low ? "text-cabai-500" : "text-ink-mute"}`}>
                            {o.product.track_stock ? describeStock(o.product) : "—"}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </td>
      </tr>
    );
  },
);

// ---------------------------------------------------------------- navigasi keyboard tabel

/** Event untuk membuka daftar satuan sebuah baris (dikirim oleh shortcut F1). */
const OPEN_UNITS = "open-units";

/** Kolom yang bisa difokus di baris barang, urut kiri → kanan. */
const NAV_COLS = 5; // 0 qty, 1 satuan, 2 harga, 3 disc %, 4 disc Rp

/** Fokus ke sel (baris, kolom). Baris tanpa sel (baris input cari) → fokus ke kolom cari. */
function focusCell(row: number, col: number) {
  if (row < 0) return;
  const el =
    document.querySelector<HTMLElement>(`[data-nav="${row}:${col}"]`) ??
    document.querySelector<HTMLInputElement>("[data-nav-search]");
  el?.focus();
  if (el instanceof HTMLInputElement) el.select();
}

/**
 * Tombol panah di sel tabel: ↑↓ pindah baris, ←→ pindah kolom (di kolom teks hanya kalau kursor
 * sudah di ujung, jadi isi yang sedang diketik masih bisa diedit). Enter: qty → satuan → harga → baris baru.
 *
 * Hapus barang dengan keyboard, tanpa mengganggu edit angka:
 *  - Delete: kalau isi sel sedang terblok semua (seperti saat baru masuk sel) atau kosong, atau di kolom satuan.
 *  - Backspace: kalau sel sudah kosong (hapus angkanya dulu, Backspace sekali lagi = hapus barang), atau di kolom satuan.
 */
function navKeyDown(row: number, col: number, onDone: () => void, onDelete: () => void) {
  return (e: ReactKeyboardEvent<HTMLElement>) => {
    const t = e.currentTarget;
    const text = t instanceof HTMLInputElement;
    const atStart = !text || t.selectionStart === 0;
    const atEnd = !text || t.selectionEnd === t.value.length;
    const empty = !text || t.value === "";
    const allSelected = !text || (t.selectionStart === 0 && t.selectionEnd === t.value.length);
    if ((e.key === "Delete" && allSelected) || (e.key === "Backspace" && empty)) {
      e.preventDefault();
      onDelete();
      // Barang di bawahnya naik ke baris ini; kalau tidak ada, fokus ke kolom cari.
      setTimeout(() => focusCell(row, col), 0);
      return;
    }
    let next: [number, number] | null = null;
    if (e.key === "ArrowUp") next = [row - 1, col];
    else if (e.key === "ArrowDown" && !e.altKey) next = [row + 1, col];
    else if (e.key === "ArrowLeft" && atStart && col > 0) next = [row, col - 1];
    else if (e.key === "ArrowRight" && atEnd && col < NAV_COLS - 1) next = [row, col + 1];
    else if (e.key === "Enter") {
      e.preventDefault();
      if (col < 2) focusCell(row, col + 1);
      else onDone();
      return;
    }
    if (next) {
      e.preventDefault();
      focusCell(...next);
    }
  };
}

// ---------------------------------------------------------------- baris barang

/** Input rupiah ringkas untuk sel tabel (tanpa awalan Rp). */
function CellMoney({
  value,
  onChange,
  onEnter,
  className = "",
  id,
  inputRef,
  placeholder = "",
  nav,
  onKeyDown,
}: {
  value: number;
  onChange: (n: number) => void;
  onEnter?: () => void;
  className?: string;
  id?: string;
  inputRef?: Ref<HTMLInputElement>;
  placeholder?: string;
  nav?: string;
  onKeyDown?: (e: ReactKeyboardEvent<HTMLInputElement>) => void;
}) {
  return (
    <input
      id={id}
      ref={inputRef}
      inputMode="numeric"
      className={`num w-full bg-transparent px-2 text-right focus:outline-none ${className}`}
      value={value ? value.toLocaleString("id-ID") : ""}
      placeholder={placeholder}
      onFocus={(e) => e.target.select()}
      onChange={(e) => onChange(parseRupiah(e.target.value))}
      data-nav={nav}
      onKeyDown={onKeyDown ?? ((e) => e.key === "Enter" && onEnter?.())}
    />
  );
}

/**
 * Sel satuan: tombol + daftar pilihan sendiri (bukan <select> bawaan) supaya F1 pasti bisa membukanya.
 * Daftar terbuka: ↑↓ pilih, Enter = pakai, Esc = batal. Tertutup: ketik huruf awal satuan untuk langsung ganti.
 */
function UnitCell({
  row,
  product,
  value,
  onChange,
  onKeyDown,
}: {
  row: number;
  product: ProductWithUnits;
  value: ProductUnit;
  onChange: (u: ProductUnit) => void;
  onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => void;
}) {
  const units = product.units;
  const ref = useRef<HTMLButtonElement>(null);
  const [box, setBox] = useState<DOMRect | null>(null);
  const [active, setActive] = useState(0);
  const open = box !== null;

  const show = useCallback(() => {
    if (!ref.current) return;
    ref.current.focus();
    setActive(Math.max(0, units.findIndex((u) => u.id === value.id)));
    setBox(ref.current.getBoundingClientRect());
  }, [units, value.id]);
  const choose = (u: ProductUnit) => {
    if (u.id !== value.id) onChange(u);
    setBox(null);
    ref.current?.focus();
  };

  useEffect(() => {
    const el = ref.current;
    el?.addEventListener(OPEN_UNITS, show);
    return () => el?.removeEventListener(OPEN_UNITS, show);
  }, [show]);

  return (
    <>
      <button
        ref={ref}
        type="button"
        data-nav={`${row}:1`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Satuan ${product.name}: ${value.name}`}
        title="Pilih satuan: F1, lalu ↑↓ dan Enter"
        className="flex h-9 w-full items-center gap-1.5 px-2 text-left focus:outline-none"
        onClick={() => (open ? setBox(null) : show())}
        onBlur={() => setBox(null)}
        onKeyDown={(e) => {
          if (open) {
            e.preventDefault();
            if (e.key === "ArrowDown") setActive((i) => Math.min(i + 1, units.length - 1));
            else if (e.key === "ArrowUp") setActive((i) => Math.max(i - 1, 0));
            else if (e.key === "Enter") choose(units[active]);
            else if (e.key === "Escape") setBox(null);
            return;
          }
          if ((e.key === "ArrowDown" && e.altKey) || e.key === " ") {
            e.preventDefault();
            return show();
          }
          if (e.key.length === 1 && !e.ctrlKey && !e.altKey) {
            // Huruf awal: ganti langsung, tekan lagi untuk satuan berikutnya dengan huruf sama.
            const k = e.key.toLowerCase();
            const same = units.filter((u) => u.name.toLowerCase().startsWith(k));
            const next = same[(same.findIndex((u) => u.id === value.id) + 1) % Math.max(1, same.length)];
            if (next) onChange(next);
            return;
          }
          onKeyDown(e);
        }}
      >
        <span className="min-w-0 flex-1 truncate">{value.name}</span>
        {/* Tanda F1 muncul di baris yang sedang diisi. */}
        <span className="kbd hidden shrink-0 text-kunyit-700 group-focus-within:inline-block">F1</span>
        <ChevronDown size={14} className="shrink-0 text-ink-mute" />
      </button>
      {open && (
        <ul
          role="listbox"
          aria-label={`Pilihan satuan ${product.name}`}
          className="fixed z-30 overflow-hidden rounded-lg bg-surface py-1 shadow-lift ring-1 ring-line"
          style={{ left: box.left, top: box.bottom + 2, minWidth: Math.max(box.width, 200) }}
        >
          {units.map((u, i) => (
            <li key={u.id} role="option" aria-selected={u.id === value.id}>
              <button
                type="button"
                tabIndex={-1}
                className={`flex w-full items-center justify-between gap-4 px-3 py-1.5 text-left ${i === active ? "bg-kunyit-100" : "hover:bg-page"} ${u.id === value.id ? "font-bold" : ""}`}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(u)}
              >
                <span>{u.name}</span>
                <span className="num text-xs text-ink-mute">
                  {u.factor.toLocaleString("id-ID")} {product.base_unit}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function CartRow({
  row,
  p,
  onUpdate,
  onRemove,
  onDone,
  qtyRef,
}: {
  row: number;
  p: ReturnType<typeof checkoutTotals>["priced"][number];
  onUpdate: (key: string, patch: Partial<CartLine>) => void;
  onRemove: (key: string) => void;
  onDone: () => void;
  qtyRef: (el: HTMLInputElement | null) => void;
}) {
  const { line } = p;
  const [qtyText, setQtyText] = useState(angka(line.qty, 3));
  // Saat kolom % sedang diketik, tampilkan teks ketikan; selain itu tampilkan hasil hitungan (bisa dari Rp).
  const [pctText, setPctText] = useState<string | null>(null);
  useEffect(() => setQtyText(angka(line.qty, 3)), [line.qty]);

  const commitQty = () => {
    const n = parseQty(qtyText);
    if (n > 0) onUpdate(line.key, { qty: n });
    else setQtyText(angka(line.qty, 3));
  };
  const typePct = (v: string) => {
    setPctText(v);
    // "2,5" dan "2.5" sama-sama 2,5%.
    const n = parseFloat(v.replace(",", "."));
    onUpdate(line.key, { discountPct: Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0, discount: undefined });
  };
  const del = () => onRemove(line.key);
  const nav = (col: number) => ({ "data-nav": `${row}:${col}`, onKeyDown: navKeyDown(row, col, onDone, del) });
  const short = line.product.track_stock && line.product.stock_base < p.qtyBase;
  const cell = "num h-9 w-full bg-transparent px-2 text-right focus:outline-none";

  return (
    <tr className="group hover:bg-page/60">
      <td className="kc text-center text-ink-mute">{row + 1}</td>
      <td className="kc truncate px-2 font-semibold" title={line.product.name}>
        {line.product.name}
        {short && <span className="ml-2 text-xs font-normal text-cabai-500">stok kurang</span>}
      </td>
      <td className="kc p-0">
        <input
          ref={qtyRef}
          className={`${cell} font-bold`}
          value={qtyText}
          inputMode="decimal"
          aria-label={`Qty ${line.product.name}`}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setQtyText(e.target.value)}
          onBlur={commitQty}
          {...nav(0)}
        />
      </td>
      <td className="kc p-0">
        <UnitCell
          row={row}
          product={line.product}
          value={line.unit}
          onChange={(u) => onUpdate(line.key, { unit: u, manualPrice: null })}
          onKeyDown={navKeyDown(row, 1, onDone, del)}
        />
      </td>
      <td className="kc p-0" title={p.type === "grosir" ? "Harga khusus pelanggan" : p.type === "manual" ? "Harga diubah manual" : "Harga umum"}>
        <div className="flex items-center">
          {p.type === "manual" && (
            <button className="shrink-0 pl-1.5 text-xs text-ink-mute hover:text-ink" title="Kembalikan harga otomatis" onClick={() => onUpdate(line.key, { manualPrice: null })}>
              ↺
            </button>
          )}
          <CellMoney
            value={p.price}
            onChange={(n) => onUpdate(line.key, { manualPrice: n })}
            nav={`${row}:2`}
            onKeyDown={navKeyDown(row, 2, onDone, del)}
            className={`h-9 ${p.type === "grosir" ? "font-semibold text-kunyit-700" : p.type === "manual" ? "italic underline decoration-dotted" : ""}`}
          />
        </div>
      </td>
      <td className="kc p-0">
        <input
          className={cell}
          value={pctText ?? (p.discountPct ? angka(p.discountPct) : "")}
          inputMode="decimal"
          placeholder=""
          aria-label={`Diskon persen ${line.product.name}`}
          onFocus={(e) => e.target.select()}
          onChange={(e) => typePct(e.target.value)}
          onBlur={() => setPctText(null)}
          {...nav(3)}
        />
      </td>
      <td className="kc p-0">
        <CellMoney value={p.unitDiscount} onChange={(n) => onUpdate(line.key, { discount: n, discountPct: undefined })} nav={`${row}:4`} onKeyDown={navKeyDown(row, 4, onDone, del)} className="h-9" />
      </td>
      <td className="kc num px-2 text-right font-bold">
        {rupiah(p.lineTotal)}
        {p.discount > 0 && <div className="-mt-1 text-[11px] font-normal text-ink-mute line-through">{rupiah(p.gross)}</div>}
      </td>
      <td className="kc p-0 text-center">
        <button className="rounded p-1 text-cabai-500 hover:bg-cabai-50 hover:text-cabai-600" onClick={() => onRemove(line.key)} aria-label={`Hapus ${line.product.name}`}>
          <Trash2 size={15} />
        </button>
      </td>
    </tr>
  );
}

function PayModal({
  total,
  customer,
  fulfillment,
  hasManual,
  onClose,
  onPay,
}: {
  total: number;
  customer: Customer | null;
  fulfillment: Fulfillment;
  hasManual: boolean;
  onClose: () => void;
  onPay: (r: PayResult) => Promise<void>;
}) {
  const { user } = useApp();
  const canEditPrice = can("price:edit", user);
  const [method, setMethod] = useState<PaymentMethod>("tunai");
  // Pesanan kirim biasanya dibayar belakangan, jadi default tempo.
  const [credit, setCredit] = useState(!!customer && fulfillment === "kirim");
  const [split, setSplit] = useState(false);
  const [splitRows, setSplitRows] = useState<PaymentPart[]>([
    { method: "tunai", amount: 0 },
    { method: "transfer", amount: 0 },
  ]);
  const [paid, setPaid] = useState(0);
  const [dueDate, setDueDate] = useState<string | null>(null);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const cash = method === "tunai";
  const splitSummary = useMemo(() => {
    try {
      return summarizeSplitPayments(total, splitRows);
    } catch {
      return { parts: [], nonCash: 0, cashTendered: 0, cashApplied: 0, change: 0, totalApplied: 0, balance: total };
    }
  }, [total, splitRows]);
  const splitInvalidNonCash = split && (splitSummary.nonCash > total || (splitSummary.cashTendered > 0 && splitSummary.cashApplied === 0));
  const enough = split
    ? !splitInvalidNonCash && (credit || splitSummary.balance === 0)
    : credit || !cash || paid >= total;
  const balance = split ? splitSummary.balance : Math.max(0, total - paid);
  const quick = useMemo(() => {
    const set = new Set<number>([total]);
    for (const step of [5000, 10000, 50000, 100000]) set.add(Math.ceil(total / step) * step);
    return [...set].filter((n) => n > 0).sort((a, b) => a - b).slice(0, 5);
  }, [total]);

  const setSplitRow = (i: number, patch: Partial<PaymentPart>) =>
    setSplitRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const submit = async () => {
    if (!enough || busy) return;
    setBusy(true);
    await onPay({
      method,
      paid: credit || cash ? paid : total,
      payments: split ? splitRows.filter((r) => r.amount > 0) : undefined,
      credit,
      dueDate: credit ? dueDate : null,
      rememberPrices: hasManual && canEditPrice && remember,
    });
    setBusy(false);
  };

  const methods: { id: PaymentMethod; label: string; icon: typeof Banknote }[] = [
    { id: "tunai", label: "Tunai", icon: Banknote },
    { id: "qris", label: "QRIS", icon: QrCode },
    { id: "transfer", label: "Transfer", icon: Landmark },
  ];
  const today = todayLocal();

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
            {busy ? "Menyimpan…" : credit && balance > 0 ? "Simpan sebagai tempo" : "Selesaikan transaksi"}
          </button>
        </>
      }
    >
      <div className="text-center">
        <div className="text-ink-soft">Total tagihan{customer ? ` · ${customer.name}` : ""}</div>
        <div className="num text-4xl font-extrabold tracking-tight">{rupiah(total)}</div>
      </div>

      <div className="mt-4 grid gap-2">
        <label className={`flex items-start gap-2 rounded-xl px-3 py-2.5 ring-1 ${credit ? "bg-kunyit-50 ring-kunyit-100" : "ring-line"} ${customer ? "" : "opacity-60"}`}>
          <input type="checkbox" className="mt-1" checked={credit} disabled={!customer} onChange={(e) => { setCredit(e.target.checked); setPaid(0); }} />
          <span>
            <b>Tempo / hutang / bayar sebagian</b>
            <span className="block text-sm text-ink-soft">
              {customer ? "Sisa yang belum dibayar dicatat sebagai piutang pelanggan." : "Pilih pelanggan terdaftar dulu untuk mencatat hutang."}
            </span>
          </span>
        </label>
        <label className={`flex items-start gap-2 rounded-xl px-3 py-2.5 ring-1 ${split ? "bg-pandan-50 ring-pandan-200" : "ring-line"}`}>
          <input
            type="checkbox"
            className="mt-1"
            checked={split}
            onChange={(e) => {
              setSplit(e.target.checked);
              if (e.target.checked) setSplitRows([{ method: "tunai", amount: 0 }, { method: "transfer", amount: 0 }]);
            }}
          />
          <span>
            <b>Split payment (2 metode atau lebih)</b>
            <span className="block text-sm text-ink-soft">Gabungkan tunai, QRIS, dan transfer dalam satu nota.</span>
          </span>
        </label>
      </div>

      {split ? (
        <div className="mt-3">
          <div className="grid gap-2">
            {splitRows.map((row, i) => {
              const otherSum = splitRows.reduce((s, r, j) => (j === i ? s : s + r.amount), 0);
              const fillRest = Math.max(0, total - otherSum);
              return (
                <div key={i} className="flex items-center gap-2">
                  <select
                    className="input w-32"
                    value={row.method}
                    aria-label={`Metode ${i + 1}`}
                    onChange={(e) => setSplitRow(i, { method: e.target.value as PaymentMethod })}
                  >
                    {methods.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </select>
                  <div className="flex-1">
                    <MoneyInput value={row.amount} onChange={(n) => setSplitRow(i, { amount: n })} autoFocus={i === 0} onEnter={submit} />
                  </div>
                  <button
                    type="button"
                    className="btn-outline px-2.5 py-2 text-xs"
                    disabled={fillRest === 0}
                    onClick={() => setSplitRow(i, { amount: fillRest })}
                  >
                    Sisa
                  </button>
                  <button
                    type="button"
                    className="rounded p-1.5 text-ink-mute hover:bg-cabai-50 hover:text-cabai-500 disabled:opacity-30"
                    disabled={splitRows.length <= 2}
                    onClick={() => setSplitRows((rs) => rs.filter((_, j) => j !== i))}
                    aria-label="Hapus metode"
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              );
            })}
          </div>
          {splitRows.length < 3 && (
            <button
              type="button"
              className="btn-outline mt-2 py-1.5 text-xs"
              onClick={() => setSplitRows((rs) => [...rs, { method: "qris", amount: 0 }])}
            >
              <Plus size={14} /> Tambah metode
            </button>
          )}
          {splitInvalidNonCash && (
            <p className="mt-2 text-sm font-semibold text-cabai-500">Total non-tunai tidak boleh melebihi tagihan.</p>
          )}
          <div className={`mt-3 flex items-center justify-between gap-4 rounded-xl px-5 py-4 ${
            splitSummary.balance > 0 ? (credit ? "bg-kunyit-50" : "bg-cabai-50") : "bg-pandan-50"
          }`}>
            <span className="text-xl font-bold">
              {splitSummary.balance > 0 ? (credit ? "Sisa jadi piutang" : "Kurang") : "Kembalian"}
            </span>
            <span className={`num text-5xl font-extrabold tracking-tight ${
              splitSummary.balance > 0 ? (credit ? "text-kunyit-700" : "text-cabai-500") : "text-pandan-700"
            }`}>
              {rupiah(splitSummary.balance > 0 ? splitSummary.balance : splitSummary.change)}
            </span>
          </div>
          {credit && splitSummary.balance > 0 && (
            <div className="mt-3">
              <div className="label">Jatuh tempo</div>
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { label: "Pesanan berikutnya", v: null },
                  { label: "7 hari", v: addDays(today, 7) },
                  { label: "14 hari", v: addDays(today, 14) },
                  { label: "30 hari", v: addDays(today, 30) },
                ].map((o) => (
                  <button
                    key={o.label}
                    onClick={() => setDueDate(o.v)}
                    className={`rounded-md px-2.5 py-1 text-sm font-semibold ring-1 ${dueDate === o.v ? "bg-ink text-white ring-ink" : "bg-page ring-line hover:ring-ink-mute"}`}
                  >
                    {o.label}
                  </button>
                ))}
                <input type="date" className="input w-40 py-1" aria-label="Tanggal jatuh tempo" value={dueDate ?? ""} min={today} onChange={(e) => setDueDate(e.target.value || null)} />
              </div>
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="mt-3 grid grid-cols-3 gap-2">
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

          {credit ? (
            <div className="mt-4">
              <label className="label" htmlFor="paid">
                Dibayar sekarang / DP ({methods.find((m) => m.id === method)!.label}, boleh 0)
              </label>
              <MoneyInput id="paid" value={paid} onChange={(n) => setPaid(Math.min(n, total))} autoFocus className="h-11 text-lg font-bold" onEnter={submit} />
              <div className="mt-3 flex items-center justify-between gap-4 rounded-xl bg-kunyit-50 px-5 py-4">
                <span className="text-xl font-bold">Sisa jadi piutang</span>
                <span className="num text-5xl font-extrabold tracking-tight text-kunyit-700">{rupiah(balance)}</span>
              </div>
              <div className="label mt-3">Jatuh tempo</div>
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { label: "Pesanan berikutnya", v: null },
                  { label: "7 hari", v: addDays(today, 7) },
                  { label: "14 hari", v: addDays(today, 14) },
                  { label: "30 hari", v: addDays(today, 30) },
                ].map((o) => (
                  <button
                    key={o.label}
                    onClick={() => setDueDate(o.v)}
                    className={`rounded-md px-2.5 py-1 text-sm font-semibold ring-1 ${dueDate === o.v ? "bg-ink text-white ring-ink" : "bg-page ring-line hover:ring-ink-mute"}`}
                  >
                    {o.label}
                  </button>
                ))}
                <input type="date" className="input w-40 py-1" aria-label="Tanggal jatuh tempo" value={dueDate ?? ""} min={today} onChange={(e) => setDueDate(e.target.value || null)} />
              </div>
            </div>
          ) : cash ? (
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
              <div className={`mt-4 flex items-center justify-between gap-4 rounded-xl px-5 py-4 ${paid >= total ? "bg-pandan-50" : "bg-cabai-50"}`}>
                <span className="text-xl font-bold">{paid >= total ? "Kembalian" : "Kurang"}</span>
                <span className={`num text-5xl font-extrabold tracking-tight ${paid >= total ? "text-pandan-700" : "text-cabai-500"}`}>{rupiah(Math.abs(paid - total))}</span>
              </div>
            </div>
          ) : (
            <p className="mt-5 rounded-xl bg-page px-4 py-3 text-ink-soft">
              Pastikan pembayaran {method === "qris" ? "QRIS" : "transfer"} sebesar <b className="num text-ink">{rupiah(total)}</b> sudah masuk sebelum menyelesaikan transaksi.
            </p>
          )}
        </>
      )}

      {hasManual && customer && canEditPrice && (
        <label className="mt-4 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          Simpan harga yang diubah manual sebagai harga khusus {customer.name}
        </label>
      )}
    </Modal>
  );
}

function CustomerPicker({ current, onClose, onPick }: { current: Customer | null; onClose: () => void; onPick: (c: Customer | null) => void }) {
  const toast = useToast();
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<CustomerRow[]>([]);
  const [active, setActive] = useState(0);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    void listCustomers({ search: q }).then((r) => {
      setRows(r);
      setActive(0);
    });
  }, [q]);
  const options: (CustomerRow | null)[] = q ? rows : [null, ...rows];

  if (adding)
    return (
      <CustomerForm
        initialName={q}
        onClose={() => setAdding(false)}
        onSaved={async (id) => {
          const c = await getCustomer(id);
          toast("ok", "Pelanggan ditambahkan");
          onPick(c ?? null);
        }}
      />
    );

  return (
    <Modal title="Pilih pelanggan" onClose={onClose} footer={<button className="btn-outline mr-auto" onClick={() => setAdding(true)}><UserPlus size={16} /> Pelanggan baru</button>}>
      <div className="relative">
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-mute" />
        <input
          className="input pl-9"
          autoFocus
          placeholder="Cari nama, telepon, atau alamat"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(i + 1, options.length - 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
            if (e.key === "Enter" && options.length) onPick(options[active]);
          }}
        />
      </div>
      <ul className="mt-3 max-h-[50vh] divide-y divide-line overflow-y-auto rounded-xl ring-1 ring-line">
        {options.map((c, i) => (
          <li key={c?.id ?? "umum"}>
            <button
              className={`flex w-full items-center gap-3 px-3 py-2.5 text-left ${i === active ? "bg-page" : "hover:bg-page"}`}
              onMouseEnter={() => setActive(i)}
              onClick={() => onPick(c)}
            >
              <div className="min-w-0 flex-1">
                <div className="font-semibold">
                  {c ? c.name : "Pembeli umum"}
                  {(c?.id ?? null) === (current?.id ?? null) && <span className="ml-2 text-xs font-normal text-ink-mute">dipilih</span>}
                </div>
                <div className="truncate text-xs text-ink-mute">
                  {c ? [c.phone, c.address?.split("\n")[0], c.price_count ? `${c.price_count} harga khusus` : ""].filter(Boolean).join(" · ") : "Harga umum, tanpa data pelanggan"}
                </div>
              </div>
              {c && c.outstanding > 0 && <span className="num shrink-0 rounded bg-kunyit-50 px-1.5 py-0.5 text-xs font-semibold text-kunyit-700">piutang {rupiah(c.outstanding)}</span>}
            </button>
          </li>
        ))}
        {options.length === 0 && <li className="px-3 py-6 text-center text-ink-soft">Tidak ada pelanggan yang cocok.</li>}
      </ul>
    </Modal>
  );
}

function EditSaveModal({
  edit,
  total,
  customer,
  hasManual,
  onClose,
  onSave,
}: {
  edit: EditState;
  total: number;
  customer: Customer | null;
  hasManual: boolean;
  onClose: () => void;
  onSave: (r: { reason: string; payNow?: { method: PaymentMethod; amount: number }; refundMethod?: PaymentMethod; dueDate: string | null; rememberPrices: boolean }) => Promise<void>;
}) {
  const diff = total - edit.received;
  const [reason, setReason] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("tunai");
  const [amount, setAmount] = useState(diff > 0 && !customer ? diff : 0);
  const [dueDate, setDueDate] = useState<string | null>(null);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const left = diff > 0 ? diff - Math.min(amount, diff) : 0;
  const blocked = !reason.trim() || (left > 0 && !customer);

  const submit = async () => {
    if (blocked || busy) return;
    setBusy(true);
    await onSave({
      reason,
      payNow: diff > 0 && amount > 0 ? { method, amount: Math.min(amount, diff) } : undefined,
      refundMethod: diff < 0 ? method : undefined,
      dueDate: left > 0 ? dueDate : null,
      rememberPrices: hasManual && remember,
    });
    setBusy(false);
  };
  const methods: { id: PaymentMethod; label: string; icon: typeof Banknote }[] = [
    { id: "tunai", label: "Tunai", icon: Banknote },
    { id: "qris", label: "QRIS", icon: QrCode },
    { id: "transfer", label: "Transfer", icon: Landmark },
  ];

  return (
    <Modal
      title={`Simpan edit ${edit.invoiceNo}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>Batal</button>
          <button className="btn-primary min-w-40" disabled={blocked || busy} onClick={submit}>
            {busy ? "Menyimpan…" : "Simpan perubahan"}
          </button>
        </>
      }
    >
      <dl className="num grid grid-cols-[1fr_auto] gap-y-1">
        <dt className="text-ink-soft">Total lama</dt>
        <dd className="text-right">{rupiah(edit.oldTotal)}</dd>
        <dt className="text-ink-soft">Total baru</dt>
        <dd className="text-right font-bold">{rupiah(total)}</dd>
        <dt className="text-ink-soft">Sudah dibayar</dt>
        <dd className="text-right">{rupiah(edit.received)}</dd>
      </dl>
      <div className={`mt-3 flex items-center justify-between gap-4 rounded-xl px-5 py-4 ${diff > 0 ? "bg-kunyit-50" : diff < 0 ? "bg-cabai-50" : "bg-page"}`}>
        <span className="text-xl font-bold">{diff > 0 ? "Kurang bayar" : diff < 0 ? "Kembalikan ke pembeli" : "Tidak ada selisih uang"}</span>
        <span className={`num text-5xl font-extrabold tracking-tight ${diff > 0 ? "text-kunyit-700" : diff < 0 ? "text-cabai-500" : ""}`}>{rupiah(Math.abs(diff))}</span>
      </div>

      {diff !== 0 && (
        <>
          <div className="label mt-4">{diff > 0 ? "Kekurangan dibayar dengan" : "Uang dikembalikan lewat"}</div>
          <div className="grid grid-cols-3 gap-2">
            {methods.map((m) => (
              <button
                key={m.id}
                onClick={() => setMethod(m.id)}
                aria-pressed={method === m.id}
                className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-sm font-semibold ring-1 ${method === m.id ? "bg-ink text-white ring-ink" : "ring-line hover:ring-ink-mute"}`}
              >
                <m.icon size={16} /> {m.label}
              </button>
            ))}
          </div>
        </>
      )}
      {diff > 0 && (
        <div className="mt-3">
          <label className="label" htmlFor="edit-pay">
            Dibayar sekarang {customer ? "(sisanya jadi piutang)" : "(pembeli umum wajib lunas)"}
          </label>
          <MoneyInput id="edit-pay" value={amount} onChange={(n) => setAmount(Math.min(n, diff))} />
          {left > 0 && customer && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <span>
                Sisa <b className="num text-kunyit-700">{rupiah(left)}</b> jadi piutang · jatuh tempo
              </span>
              <input type="date" className="input w-40 py-1" aria-label="Jatuh tempo" value={dueDate ?? ""} onChange={(e) => setDueDate(e.target.value || null)} />
            </div>
          )}
          {left > 0 && !customer && <p className="mt-2 text-sm text-cabai-500">Bayar penuh, atau pilih pelanggan (F3) supaya kekurangan bisa jadi piutang.</p>}
        </div>
      )}

      <label className="label mt-4" htmlFor="edit-reason">Alasan edit (wajib, tercatat di riwayat revisi)</label>
      <input
        id="edit-reason"
        className="input"
        autoFocus
        placeholder="mis. pembeli tambah 2 botol, salah input harga"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          void submit();
        }}
      />
      {hasManual && customer && (
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          Simpan harga yang diubah manual sebagai harga khusus {customer.name}
        </label>
      )}
    </Modal>
  );
}

function NoteModal({ value, onClose, onSave }: { value: string; onClose: () => void; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  return (
    <Modal
      title="Keterangan nota"
      onClose={onClose}
      footer={
        <>
          {value && (
            <button className="btn-ghost mr-auto text-cabai-500" onClick={() => onSave("")}>
              Hapus keterangan
            </button>
          )}
          <button className="btn-ghost" onClick={onClose}>Batal</button>
          <button className="btn-primary" onClick={() => onSave(v)}>Simpan</button>
        </>
      }
    >
      <label className="label" htmlFor="nota-ket">Tercetak di struk dan faktur. Enter = simpan, Shift+Enter = baris baru.</label>
      <textarea
        id="nota-ket"
        className="input min-h-24"
        autoFocus
        placeholder="mis. Diambil sore, titip di kasir"
        value={v}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            onSave(v);
          }
        }}
      />
    </Modal>
  );
}

function OpenShiftInline({ onOpened }: { onOpened: () => Promise<void> }) {
  const { user } = useApp();
  const toast = useToast();
  const [cash, setCash] = useState(0);
  return (
    <form
      className="flex flex-1 flex-col justify-center px-6"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await openShift(user?.name ?? "", cash);
          await onOpened();
          toast("ok", "Shift dibuka");
        } catch (err) {
          toast("error", errText(err));
        }
      }}
    >
      <h2 className="text-lg font-bold">Buka shift dulu</h2>
      <p className="mt-1 text-ink-soft">Shift mencatat siapa yang jaga kasir dan berapa uang di laci, supaya bisa dicocokkan saat tutup.</p>
      <div className="label mt-5">Kasir (dari akun login)</div>
      <div className="flex items-center justify-between rounded-lg border border-line bg-page px-3 py-2 font-semibold">
        <span>{user?.name ?? "—"}</span>
        {user && <span className="rounded bg-surface px-2 py-0.5 text-xs text-ink-soft ring-1 ring-line">{ROLE_LABEL[user.role]}</span>}
      </div>
      <label className="label mt-3" htmlFor="modal">
        Uang awal di laci
      </label>
      <MoneyInput id="modal" value={cash} onChange={setCash} autoFocus />
      <button className="btn-primary mt-5 h-11" type="submit">
        Buka shift
      </button>
    </form>
  );
}
