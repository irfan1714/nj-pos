import { useCallback, useEffect, useMemo, useState } from "react";
import { FileText, Pencil, Plus, Printer, Search } from "lucide-react";
import { Empty, Modal, MoneyInput, PageHeader, Stat, errText, useToast } from "../components/ui";
import { useApp } from "../components/app-state";
import { printInvoice } from "../components/SalesDocs";
import { printReceivables, printStatement } from "../components/ReportPrint";
import { getCustomer, getCustomerPrices, listCustomers, saveCustomer, saveCustomerPrices, type CustomerInput, type CustomerRow } from "../services/customers";
import { customerPayments, openInvoices, payReceivable, voidPayment, type OpenInvoice } from "../services/receivables";
import { listProducts } from "../services/products";
import { can } from "../services/session";
import type { Customer, PaymentMethod, ProductWithUnits, SalePayment } from "../services/types";
import { rupiah } from "../lib/format";
import { fmtDateTime, todayLocal } from "../lib/time";

const METHOD: Record<string, string> = { tunai: "Tunai", qris: "QRIS", transfer: "Transfer" };
const tgl = (s: string) => s.slice(0, 10).split("-").reverse().join("/");

export default function Pelanggan() {
  const toast = useToast();
  const [rows, setRows] = useState<CustomerRow[]>([]);
  const [q, setQ] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [onlyDebt, setOnlyDebt] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => setRows(await listCustomers({ search: q, includeInactive: showInactive })), [q, showInactive]);
  useEffect(() => {
    void load();
  }, [load]);

  const visible = onlyDebt ? rows.filter((r) => r.outstanding > 0) : rows;
  const totalDebt = rows.reduce((s, r) => s + Math.max(0, r.outstanding), 0);

  return (
    <div className="p-6">
      <PageHeader title="Pelanggan" sub="Toko langganan, harga khusus per pelanggan, dan piutang.">
        <button className="btn-outline" onClick={() => printReceivables().catch((e) => toast("error", errText(e)))}>
          <Printer size={16} /> Cetak laporan piutang
        </button>
        <button className="btn-primary" onClick={() => setAdding(true)}>
          <Plus size={16} /> Tambah pelanggan
        </button>
      </PageHeader>

      <div className="mb-4 grid max-w-xl grid-cols-2 gap-3">
        <Stat label="Pelanggan aktif" value={rows.filter((r) => r.active).length.toLocaleString("id-ID")} />
        <Stat label="Total piutang berjalan" value={rupiah(totalDebt)} tone={totalDebt ? "bad" : undefined} />
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-3">
        <div className="relative w-72">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-mute" />
          <input className="input pl-9" placeholder="Cari nama, telepon, alamat" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <label className="flex items-center gap-2 text-ink-soft">
          <input type="checkbox" checked={onlyDebt} onChange={(e) => setOnlyDebt(e.target.checked)} /> Hanya yang punya piutang
        </label>
        <label className="flex items-center gap-2 text-ink-soft">
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Tampilkan nonaktif
        </label>
      </div>

      <div className="panel overflow-hidden">
        <table className="w-full">
          <thead className="bg-page">
            <tr>
              <th className="th">Pelanggan</th>
              <th className="th">Telepon</th>
              <th className="th">Alamat</th>
              <th className="th text-right">Harga khusus</th>
              <th className="th text-right">Piutang</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((c) => (
              <tr key={c.id} className="cursor-pointer align-top hover:bg-page" onClick={() => setOpen(c.id)}>
                <td className={`td font-semibold ${c.active ? "" : "text-ink-mute line-through"}`}>{c.name}</td>
                <td className="td num text-ink-soft">{c.phone ?? "—"}</td>
                <td className="td max-w-xs truncate text-ink-soft">{c.address?.split("\n").join(", ") ?? "—"}</td>
                <td className="td num text-right">{c.price_count ? `${c.price_count} item` : <span className="text-ink-mute">—</span>}</td>
                <td className={`td num text-right font-semibold ${c.outstanding > 0 ? "text-kunyit-700" : "text-ink-mute"}`}>
                  {c.outstanding > 0 ? rupiah(c.outstanding) : "Lunas"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {visible.length === 0 && (
          <Empty title={q || onlyDebt ? "Tidak ada pelanggan yang cocok" : "Belum ada pelanggan"}>
            {!q && !onlyDebt && "Tambahkan toko langganan supaya bisa memberi harga khusus dan mencatat tempo."}
          </Empty>
        )}
      </div>

      {adding && (
        <CustomerForm
          onClose={() => setAdding(false)}
          onSaved={async (id) => {
            setAdding(false);
            toast("ok", "Pelanggan disimpan");
            await load();
            setOpen(id);
          }}
        />
      )}
      {open !== null && <CustomerDetail id={open} onClose={() => setOpen(null)} onChanged={load} />}
    </div>
  );
}

// ---------------------------------------------------------------- form data pelanggan

export function CustomerForm({
  customer,
  initialName = "",
  onClose,
  onSaved,
}: {
  customer?: Customer;
  initialName?: string;
  onClose: () => void;
  onSaved: (id: number) => Promise<void>;
}) {
  const toast = useToast();
  const [f, setF] = useState<CustomerInput>(() => ({
    id: customer?.id,
    name: customer?.name ?? initialName,
    phone: customer?.phone ?? "",
    address: customer?.address ?? "",
    note: customer?.note ?? "",
    active: customer ? !!customer.active : true,
  }));
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof CustomerInput>(k: K, v: CustomerInput[K]) => setF((x) => ({ ...x, [k]: v }));
  const submit = async () => {
    setBusy(true);
    try {
      await onSaved(await saveCustomer(f));
    } catch (e) {
      toast("error", errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={customer ? `Ubah ${customer.name}` : "Pelanggan baru"}
      onClose={onClose}
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>Batal</button>
          <button className="btn-primary" disabled={busy} onClick={submit}>Simpan</button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="label" htmlFor="c-name">Nama toko / pelanggan</label>
          <input id="c-name" className="input" autoFocus value={f.name} onChange={(e) => set("name", e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="c-phone">No. telepon / WA</label>
          <input id="c-phone" className="input" value={f.phone} onChange={(e) => set("phone", e.target.value)} />
        </div>
        <div className="col-span-2">
          <label className="label" htmlFor="c-addr">Alamat (tekan Enter untuk baris baru)</label>
          <textarea id="c-addr" className="input min-h-20" value={f.address} onChange={(e) => set("address", e.target.value)} />
        </div>
        <div className="col-span-2">
          <label className="label" htmlFor="c-note">Catatan</label>
          <input id="c-note" className="input" placeholder="mis. tempo sampai pesanan berikutnya" value={f.note} onChange={(e) => set("note", e.target.value)} />
        </div>
        {customer && (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={f.active} onChange={(e) => set("active", e.target.checked)} /> Aktif
          </label>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- detail pelanggan

type Tab = "piutang" | "harga";

function CustomerDetail({ id, onClose, onChanged }: { id: number; onClose: () => void; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const [c, setC] = useState<Customer>();
  const [tab, setTab] = useState<Tab>("piutang");
  const [editing, setEditing] = useState(false);
  const loadC = useCallback(async () => setC(await getCustomer(id)), [id]);
  useEffect(() => {
    void loadC();
  }, [loadC]);
  if (!c) return null;

  return (
    <>
      <Modal title={c.name} onClose={onClose} width="max-w-5xl">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="text-ink-soft">
            {c.phone && <div className="num">{c.phone}</div>}
            {c.address && <div className="whitespace-pre-line">{c.address}</div>}
            {c.note && <div className="mt-1 italic">{c.note}</div>}
          </div>
          <div className="flex gap-2">
            <button className="btn-outline" onClick={() => printStatement(id).catch((e) => toast("error", errText(e)))}>
              <Printer size={16} /> Rekap tagihan
            </button>
            <button className="btn-outline" onClick={() => setEditing(true)}>
              <Pencil size={16} /> Ubah data
            </button>
          </div>
        </div>
        <div className="mt-4 flex gap-1 border-b border-line">
          {(["piutang", "harga"] as Tab[]).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`-mb-px border-b-2 px-3 py-2 text-sm font-semibold ${tab === t ? "border-ink text-ink" : "border-transparent text-ink-soft hover:text-ink"}`}
            >
              {t === "piutang" ? "Piutang & pembayaran" : "Harga khusus"}
            </button>
          ))}
        </div>
        <div className="pt-4">
          {tab === "piutang" ? <ReceivableTab customerId={id} onChanged={onChanged} /> : <PriceTab customerId={id} onChanged={onChanged} />}
        </div>
      </Modal>
      {editing && (
        <CustomerForm
          customer={c}
          onClose={() => setEditing(false)}
          onSaved={async () => {
            setEditing(false);
            toast("ok", "Data pelanggan disimpan");
            await loadC();
            await onChanged();
          }}
        />
      )}
    </>
  );
}

function ReceivableTab({ customerId, onChanged }: { customerId: number; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const { shift } = useApp();
  const [inv, setInv] = useState<OpenInvoice[]>([]);
  const [pays, setPays] = useState<(SalePayment & { invoice_no: string })[]>([]);
  const [amount, setAmount] = useState(0);
  const [method, setMethod] = useState<PaymentMethod>("tunai");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [voiding, setVoiding] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    const [i, p] = await Promise.all([openInvoices(customerId), customerPayments(customerId)]);
    setInv(i);
    setPays(p);
  }, [customerId]);
  useEffect(() => {
    void load();
  }, [load]);

  const outstanding = inv.reduce((s, i) => s + i.balance, 0);
  const today = todayLocal();

  const pay = async () => {
    setBusy(true);
    try {
      const alloc = await payReceivable({ customerId, amount, method, note });
      toast("ok", `Pembayaran dicatat ke ${alloc.map((a) => a.invoiceNo).join(", ")}`);
      setAmount(0);
      setNote("");
      await load();
      await onChanged();
    } catch (e) {
      toast("error", errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid grid-cols-[1fr_300px] gap-5">
      <div>
        <h3 className="mb-2 font-bold">Nota belum lunas</h3>
        {inv.length === 0 ? (
          <p className="rounded-lg bg-page px-4 py-6 text-center text-ink-soft">Tidak ada piutang. Semua nota sudah lunas.</p>
        ) : (
          <div className="overflow-hidden rounded-xl ring-1 ring-line">
            <table className="w-full">
              <thead className="bg-page">
                <tr>
                  <th className="th">No. nota</th>
                  <th className="th">Tanggal</th>
                  <th className="th">Jatuh tempo</th>
                  <th className="th text-right">Total</th>
                  <th className="th text-right">Sisa</th>
                  <th className="th w-8" />
                </tr>
              </thead>
              <tbody>
                {inv.map((i) => {
                  const late = i.due_date && i.due_date < today;
                  return (
                    <tr key={i.id}>
                      <td className="td num font-semibold">{i.invoice_no}{i.fulfillment === "kirim" && <span className="ml-1.5 text-xs font-normal text-ink-mute">kirim</span>}</td>
                      <td className="td num text-ink-soft">{tgl(i.created_at)}</td>
                      <td className={`td num ${late ? "font-semibold text-cabai-500" : "text-ink-soft"}`}>{i.due_date ? `${tgl(i.due_date)}${late ? " · lewat" : ""}` : "Pesanan berikutnya"}</td>
                      <td className="td num text-right">{rupiah(i.total)}</td>
                      <td className="td num text-right font-semibold text-kunyit-700">{rupiah(i.balance)}</td>
                      <td className="td">
                        <button className="rounded p-1 text-ink-mute hover:bg-page hover:text-ink" title="Cetak faktur" onClick={() => printInvoice(i.id).catch((e) => toast("error", errText(e)))}>
                          <FileText size={15} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
                <tr className="bg-page font-bold">
                  <td className="td" colSpan={4}>Total piutang</td>
                  <td className="td num text-right">{rupiah(outstanding)}</td>
                  <td className="td" />
                </tr>
              </tbody>
            </table>
          </div>
        )}

        <h3 className="mb-2 mt-5 font-bold">Riwayat pembayaran piutang</h3>
        {pays.length === 0 ? (
          <p className="text-ink-soft">Belum ada pembayaran.</p>
        ) : (
          <ul className="divide-y divide-line rounded-xl ring-1 ring-line">
            {pays.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                <span className="num w-32 text-ink-soft">{fmtDateTime(p.created_at)}</span>
                <span className="num">{p.invoice_no}</span>
                <span className="text-ink-soft">{METHOD[p.method]}{p.note ? ` · ${p.note}` : ""}</span>
                <span className={`num ml-auto font-semibold ${p.status === "void" ? "text-ink-mute line-through" : ""}`}>{rupiah(p.amount)}</span>
                {p.status === "ok" && (!p.shift_id || p.shift_id === shift?.id) && (
                  voiding === p.id ? (
                    <span className="flex w-full items-center gap-2">
                      <input className="input py-1" autoFocus placeholder="Alasan pembatalan" value={reason} onChange={(e) => setReason(e.target.value)} />
                      <button className="btn-ghost" onClick={() => setVoiding(null)}>Kembali</button>
                      <button
                        className="btn-danger"
                        onClick={async () => {
                          try {
                            await voidPayment(p.id, reason);
                            setVoiding(null);
                            setReason("");
                            toast("ok", "Pembayaran dibatalkan");
                            await load();
                            await onChanged();
                          } catch (e) {
                            toast("error", errText(e));
                          }
                        }}
                      >
                        Batalkan
                      </button>
                    </span>
                  ) : (
                    <button className="text-xs text-cabai-500 hover:underline" onClick={() => setVoiding(p.id)}>batalkan</button>
                  )
                )}
                {p.status === "void" && <span className="w-full text-xs text-cabai-500">Dibatalkan: {p.void_reason}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="h-fit rounded-xl bg-page p-4 ring-1 ring-line">
        <h3 className="font-bold">Terima pembayaran</h3>
        <p className="mt-1 text-sm text-ink-soft">Otomatis melunasi nota terlama dulu.</p>
        <label className="label mt-3" htmlFor="pay-amt">Nominal</label>
        <MoneyInput id="pay-amt" value={amount} onChange={setAmount} className="h-11 text-lg font-bold" onEnter={pay} />
        {outstanding > 0 && (
          <button className="mt-1.5 text-sm font-semibold text-pandan-700 hover:underline" onClick={() => setAmount(outstanding)}>
            Lunasi semua ({rupiah(outstanding)})
          </button>
        )}
        <div className="mt-3 grid grid-cols-3 gap-1.5">
          {(["tunai", "qris", "transfer"] as PaymentMethod[]).map((m) => (
            <button
              key={m}
              onClick={() => setMethod(m)}
              className={`rounded-lg py-1.5 text-sm font-semibold ring-1 ${method === m ? "bg-ink text-white ring-ink" : "bg-surface ring-line"}`}
            >
              {METHOD[m]}
            </button>
          ))}
        </div>
        {method === "tunai" && !shift && <p className="mt-2 text-sm text-cabai-500">Bayar tunai perlu shift yang sedang buka.</p>}
        <input className="input mt-3" placeholder="Catatan (opsional)" value={note} onChange={(e) => setNote(e.target.value)} />
        <button className="btn-primary mt-3 w-full" disabled={busy || amount <= 0 || outstanding === 0} onClick={pay}>
          Simpan pembayaran
        </button>
      </div>
    </div>
  );
}

function PriceTab({ customerId, onChanged }: { customerId: number; onChanged: () => Promise<void> }) {
  const { user } = useApp();
  const canEditPrice = can("price:edit", user);
  const toast = useToast();
  const [products, setProducts] = useState<ProductWithUnits[]>([]);
  const [saved, setSaved] = useState<Map<number, number>>(new Map());
  const [draft, setDraft] = useState<Map<number, number | null>>(new Map());
  const [q, setQ] = useState("");
  const [onlySet, setOnlySet] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [p, m] = await Promise.all([listProducts(), getCustomerPrices(customerId)]);
    setProducts(p);
    setSaved(new Map(m));
    setDraft(new Map());
  }, [customerId]);
  useEffect(() => {
    void load();
  }, [load]);

  const value = (unitId: number) => (draft.has(unitId) ? draft.get(unitId)! : saved.get(unitId) ?? null);
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return products
      .filter((p) => !s || p.name.toLowerCase().includes(s))
      .flatMap((p) => p.units.map((u) => ({ p, u })))
      .filter(({ u }) => !onlySet || value(u.id) !== null);
  }, [products, q, onlySet, saved, draft]);
  const changed = [...draft.entries()].filter(([id, v]) => (saved.get(id) ?? null) !== v);

  const save = async () => {
    setBusy(true);
    try {
      await saveCustomerPrices(customerId, changed.map(([unitId, price]) => ({ unitId, price })));
      toast("ok", `${changed.length} harga khusus disimpan`);
      await load();
      await onChanged();
    } catch (e) {
      toast("error", errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <div className="relative w-64">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-mute" />
          <input className="input pl-9" placeholder="Cari produk" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <label className="flex items-center gap-2 text-ink-soft">
          <input type="checkbox" checked={onlySet} onChange={(e) => setOnlySet(e.target.checked)} /> Hanya yang ada harga khusus
        </label>
        {canEditPrice && (
          <button className="btn-primary ml-auto" disabled={busy || changed.length === 0} onClick={save}>
            Simpan {changed.length ? `(${changed.length} perubahan)` : ""}
          </button>
        )}
      </div>
      <p className="mb-2 text-sm text-ink-soft">
        {canEditPrice
          ? "Kosongkan kolom harga khusus untuk kembali ke harga umum. Harga juga bisa disimpan langsung dari kasir saat harga diubah manual."
          : "Mode lihat saja — hanya pemilik toko yang dapat mengubah harga khusus pelanggan."}
      </p>
      <div className="max-h-[48vh] overflow-y-auto rounded-xl ring-1 ring-line">
        <table className="w-full">
          <thead className="sticky top-0 bg-page">
            <tr>
              <th className="th">Produk</th>
              <th className="th">Satuan</th>
              <th className="th text-right">Harga umum</th>
              <th className="th w-44">Harga khusus</th>
              <th className="th text-right">Selisih</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ p, u }) => {
              const v = value(u.id);
              const diff = v !== null ? v - u.price_retail : null;
              const dirty = draft.has(u.id) && (saved.get(u.id) ?? null) !== draft.get(u.id);
              return (
                <tr key={u.id} className={dirty ? "bg-kunyit-50" : undefined}>
                  <td className="td font-semibold">{p.name}</td>
                  <td className="td">{u.name}</td>
                  <td className="td num text-right text-ink-soft">{rupiah(u.price_retail)}</td>
                  <td className="td py-1.5">
                    <MoneyInput
                      value={v ?? 0}
                      disabled={!canEditPrice}
                      placeholder="harga umum"
                      className="py-1"
                      onChange={(n) => setDraft((d) => new Map(d).set(u.id, n > 0 ? n : null))}
                    />
                  </td>
                  <td className={`td num text-right text-sm ${diff === null ? "text-ink-mute" : diff < 0 ? "text-pandan-700" : "text-cabai-500"}`}>
                    {diff === null ? "—" : `${diff > 0 ? "+" : diff < 0 ? "−" : ""}${rupiah(Math.abs(diff))}`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && <Empty title="Tidak ada produk yang cocok" />}
      </div>
    </div>
  );
}
