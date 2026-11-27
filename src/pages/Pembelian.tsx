import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, PackageCheck, Plus, Search, Trash2, Wallet } from "lucide-react";
import { Empty, Modal, MoneyInput, PageHeader, Stat, errText, useToast } from "../components/ui";
import { METHOD } from "../components/Receipt";
import { listProducts } from "../services/products";
import {
  createPurchaseOrder,
  getPurchaseOrder,
  listPurchaseOrders,
  listSuppliers,
  openSupplierReceipts,
  paySupplierDebt,
  receivePurchaseOrder,
  saveSupplier,
  supplierPayablesSummary,
  supplierPayments,
  totalSupplierPayable,
  updatePurchaseOrderStatus,
  voidSupplierPayment,
  type OpenSupplierReceipt,
  type SupplierInput,
  type SupplierPayableRow,
  type SupplierRow,
} from "../services/purchasing";
import type { PaymentMethod, ProductWithUnits, PurchaseOrder, PurchaseOrderStatus, SupplierPayment } from "../services/types";
import { angka, parseQty, rupiah } from "../lib/format";
import { addDays, fmtDateTime, todayLocal } from "../lib/time";

type Tab = "po" | "supplier" | "hutang";
const TABS: { id: Tab; label: string }[] = [
  { id: "po", label: "Purchase Order" },
  { id: "supplier", label: "Supplier" },
  { id: "hutang", label: "Hutang supplier" },
];

const PO_STATUS: Record<PurchaseOrderStatus, { label: string; badge: string }> = {
  draft: { label: "Draft", badge: "bg-page text-ink-soft ring-line" },
  ordered: { label: "Dipesan", badge: "bg-sky-100 text-sky-800 ring-sky-300" },
  partial: { label: "Diterima sebagian", badge: "bg-kunyit-100 text-kunyit-700 ring-kunyit-500/40" },
  received: { label: "Diterima", badge: "bg-pandan-50 text-pandan-700 ring-pandan-100" },
  cancelled: { label: "Dibatalkan", badge: "bg-cabai-50 text-cabai-600 ring-cabai-500/30" },
};

const PoBadge = ({ status }: { status: PurchaseOrderStatus }) => (
  <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${PO_STATUS[status].badge}`}>
    {PO_STATUS[status].label}
  </span>
);

export default function Pembelian() {
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("po");
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([]);
  const [products, setProducts] = useState<ProductWithUnits[]>([]);
  const [pos, setPos] = useState<(PurchaseOrder & { item_count: number })[]>([]);
  const [payables, setPayables] = useState<SupplierPayableRow[]>([]);
  const [totalDebt, setTotalDebt] = useState(0);
  const [statusFilter, setStatusFilter] = useState<PurchaseOrderStatus | "">("");
  const [q, setQ] = useState("");
  const [newPoOpen, setNewPoOpen] = useState(false);
  const [openPoId, setOpenPoId] = useState<string | null>(null);
  const [editSup, setEditSup] = useState<SupplierRow | "new" | null>(null);
  const [paySup, setPaySup] = useState<{ id: number; name: string } | null>(null);

  const load = useCallback(async () => {
    const [s, p, o, pay, tot] = await Promise.all([
      listSuppliers({ search: tab === "supplier" ? q : "" }),
      listProducts(),
      listPurchaseOrders({ status: statusFilter, search: tab === "po" ? q : "" }),
      supplierPayablesSummary(),
      totalSupplierPayable(),
    ]);
    setSuppliers(s);
    setProducts(p);
    setPos(o);
    setPayables(pay);
    setTotalDebt(tot);
  }, [tab, statusFilter, q]);

  useEffect(() => {
    void load();
  }, [load]);

  const openPoCount = pos.filter((o) => o.status === "draft" || o.status === "ordered" || o.status === "partial").length;

  return (
    <div className="p-6">
      <PageHeader title="Pembelian" sub="Supplier, purchase order, penerimaan barang (batch & expired), dan hutang supplier.">
        <button className="btn-outline" onClick={() => setEditSup("new")}>
          <Plus size={16} /> Supplier baru
        </button>
        <button className="btn-primary" onClick={() => setNewPoOpen(true)} disabled={suppliers.length === 0}>
          <Plus size={16} /> Buat PO
        </button>
      </PageHeader>

      <div className="mb-5 grid grid-cols-3 gap-3">
        <Stat label="Supplier aktif" value={String(suppliers.length)} />
        <Stat label="PO berjalan" value={String(openPoCount)} />
        <Stat label="Total hutang supplier" value={rupiah(totalDebt)} tone={totalDebt ? "bad" : undefined} />
      </div>

      <div role="tablist" className="mb-3 flex gap-1 border-b border-line">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => {
              setTab(t.id);
              setQ("");
            }}
            className={`-mb-px border-b-2 px-3 py-2 font-semibold ${tab === t.id ? "border-pandan-600 text-ink" : "border-transparent text-ink-mute hover:text-ink"}`}
          >
            {t.label}
            {t.id === "hutang" && payables.length > 0 && (
              <span className="ml-1.5 rounded-full bg-cabai-50 px-1.5 py-0.5 text-xs text-cabai-600">{payables.length}</span>
            )}
          </button>
        ))}
      </div>

      {tab === "po" && (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <select
              className="input w-48"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as PurchaseOrderStatus | "")}
              aria-label="Filter status PO"
            >
              <option value="">Semua status</option>
              {(Object.keys(PO_STATUS) as PurchaseOrderStatus[]).map((k) => (
                <option key={k} value={k}>{PO_STATUS[k].label}</option>
              ))}
            </select>
            <div className="relative w-72">
              <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-mute" />
              <input className="input pl-9" placeholder="Cari no. PO atau supplier" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
          </div>
          <div className="panel overflow-hidden">
            <table className="w-full">
              <thead className="bg-page">
                <tr>
                  <th className="th">No. PO</th>
                  <th className="th">Status</th>
                  <th className="th">Tanggal</th>
                  <th className="th">Supplier</th>
                  <th className="th">Jatuh tempo</th>
                  <th className="th text-right">Item</th>
                  <th className="th text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {pos.map((o) => (
                  <tr key={o.id} className="cursor-pointer hover:bg-page" onClick={() => setOpenPoId(o.id)}>
                    <td className="td num font-semibold">{o.po_no}</td>
                    <td className="td"><PoBadge status={o.status} /></td>
                    <td className="td num text-ink-soft">{fmtDateTime(o.created_at)}</td>
                    <td className="td font-semibold">{o.supplier_name}</td>
                    <td className="td num text-ink-soft">{o.due_date ? o.due_date.split("-").reverse().join("/") : "—"}</td>
                    <td className="td num text-right">{o.item_count}</td>
                    <td className="td num text-right font-semibold">{rupiah(o.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {pos.length === 0 && (
              <Empty title="Belum ada Purchase Order">
                {suppliers.length === 0 ? "Tambahkan supplier terlebih dahulu, lalu buat PO." : "Klik Buat PO untuk mencatat pembelian ke supplier."}
              </Empty>
            )}
          </div>
        </>
      )}

      {tab === "supplier" && (
        <>
          <div className="mb-3 flex items-center gap-2">
            <div className="relative w-72">
              <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-mute" />
              <input className="input pl-9" placeholder="Cari nama, telepon, atau alamat" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
          </div>
          <div className="panel overflow-hidden">
            <table className="w-full">
              <thead className="bg-page">
                <tr>
                  <th className="th">Supplier</th>
                  <th className="th">Telepon</th>
                  <th className="th">Alamat</th>
                  <th className="th text-right">PO</th>
                  <th className="th text-right">Sisa hutang</th>
                  <th className="th w-28" />
                </tr>
              </thead>
              <tbody>
                {suppliers.map((s) => (
                  <tr key={s.id} className="cursor-pointer hover:bg-page" onClick={() => setEditSup(s)}>
                    <td className="td font-semibold">{s.name}</td>
                    <td className="td num text-ink-soft">{s.phone ?? "—"}</td>
                    <td className="td max-w-xs truncate text-ink-soft">{s.address ?? "—"}</td>
                    <td className="td num text-right">{s.po_count}</td>
                    <td className={`td num text-right font-semibold ${s.outstanding > 0 ? "text-cabai-500" : "text-ink-mute"}`}>
                      {s.outstanding > 0 ? rupiah(s.outstanding) : "Lunas"}
                    </td>
                    <td className="td text-right" onClick={(e) => e.stopPropagation()}>
                      {s.outstanding > 0 && (
                        <button className="btn-outline py-1 text-xs" onClick={() => setPaySup({ id: s.id, name: s.name })}>
                          Bayar
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {suppliers.length === 0 && <Empty title="Belum ada supplier">Klik Supplier baru untuk menambahkan data pemasok.</Empty>}
          </div>
        </>
      )}

      {tab === "hutang" && (
        <div className="panel overflow-hidden">
          {payables.length === 0 ? (
            <Empty title="Tidak ada hutang supplier berjalan">
              Penerimaan barang yang belum dibayar penuh otomatis tercatat sebagai hutang supplier di sini.
            </Empty>
          ) : (
            <table className="w-full">
              <thead className="bg-page">
                <tr>
                  <th className="th">Supplier</th>
                  <th className="th text-right">Penerimaan belum lunas</th>
                  <th className="th">Terlama</th>
                  <th className="th">Jatuh tempo terdekat</th>
                  <th className="th text-right">Sisa hutang</th>
                  <th className="th w-32" />
                </tr>
              </thead>
              <tbody>
                {payables.map((d) => (
                  <tr key={d.supplier_id}>
                    <td className="td font-semibold">
                      {d.name}
                      {d.phone && <div className="text-xs font-normal text-ink-mute">{d.phone}</div>}
                    </td>
                    <td className="td num text-right">{d.receipts}</td>
                    <td className="td num text-ink-soft">{d.oldest.slice(0, 10).split("-").reverse().join("/")}</td>
                    <td className={`td num ${d.next_due && d.next_due < todayLocal() ? "font-semibold text-cabai-500" : "text-ink-soft"}`}>
                      {d.next_due ? d.next_due.split("-").reverse().join("/") : "—"}
                    </td>
                    <td className="td num text-right font-bold text-cabai-500">{rupiah(d.outstanding)}</td>
                    <td className="td text-right">
                      <button className="btn-primary py-1.5 text-xs" onClick={() => setPaySup({ id: d.supplier_id, name: d.name })}>
                        <Wallet size={14} /> Bayar hutang
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {editSup && (
        <SupplierFormModal
          supplier={editSup === "new" ? undefined : editSup}
          onClose={() => setEditSup(null)}
          onSaved={async () => {
            setEditSup(null);
            toast("ok", "Supplier disimpan");
            await load();
          }}
        />
      )}

      {newPoOpen && (
        <CreatePoModal
          suppliers={suppliers}
          products={products}
          onClose={() => setNewPoOpen(false)}
          onCreated={async (id) => {
            setNewPoOpen(false);
            toast("ok", "Purchase Order dibuat");
            await load();
            setOpenPoId(id);
          }}
        />
      )}

      {openPoId && (
        <PoDetailModal
          poId={openPoId}
          onClose={() => setOpenPoId(null)}
          onChanged={load}
        />
      )}

      {paySup && (
        <PaySupplierModal
          supplierId={paySup.id}
          supplierName={paySup.name}
          onClose={() => setPaySup(null)}
          onChanged={load}
        />
      )}
    </div>
  );
}

function SupplierFormModal({ supplier, onClose, onSaved }: { supplier?: SupplierRow; onClose: () => void; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const [f, setF] = useState<SupplierInput>(() =>
    supplier
      ? { id: supplier.id, name: supplier.name, phone: supplier.phone ?? "", address: supplier.address ?? "", note: supplier.note ?? "", active: !!supplier.active }
      : { name: "", phone: "", address: "", note: "", active: true },
  );
  const submit = async () => {
    try {
      await saveSupplier(f);
      await onSaved();
    } catch (e) {
      toast("error", errText(e));
    }
  };
  return (
    <Modal
      title={supplier ? `Ubah ${supplier.name}` : "Supplier baru"}
      onClose={onClose}
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>Batal</button>
          <button className="btn-primary" onClick={submit}>Simpan</button>
        </>
      }
    >
      <div className="grid gap-3">
        <div>
          <label className="label">Nama supplier</label>
          <input className="input" autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </div>
        <div>
          <label className="label">Telepon / WA</label>
          <input className="input" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
        </div>
        <div>
          <label className="label">Alamat</label>
          <textarea className="input min-h-20" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} />
        </div>
        <div>
          <label className="label">Catatan</label>
          <input className="input" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Aktif
        </label>
      </div>
    </Modal>
  );
}

interface PoDraftLine {
  productId: number | null;
  unitIdx: number;
  qty: string;
  unitCost: number;
}

function CreatePoModal({
  suppliers,
  products,
  onClose,
  onCreated,
}: {
  suppliers: SupplierRow[];
  products: ProductWithUnits[];
  onClose: () => void;
  onCreated: (poId: string) => Promise<void>;
}) {
  const toast = useToast();
  const [supplierId, setSupplierId] = useState<number>(suppliers[0]?.id ?? 0);
  const [dueDate, setDueDate] = useState(addDays(todayLocal(), 14));
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<PoDraftLine[]>([{ productId: null, unitIdx: 0, qty: "1", unitCost: 0 }]);
  const setLine = (i: number, patch: Partial<PoDraftLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const resolved = lines.map((l) => {
    const p = products.find((x) => x.id === l.productId);
    const u = p?.units[l.unitIdx];
    const qty = parseQty(l.qty);
    return { l, p, u, qty, total: Math.round(qty * l.unitCost) };
  });
  const grand = resolved.reduce((s, r) => s + r.total, 0);

  const submit = async (status: "draft" | "ordered") => {
    try {
      const items = resolved
        .filter((r) => r.p && r.u && r.qty > 0)
        .map((r) => ({ productId: r.p!.id, unitId: r.u!.id, qty: r.qty, unitCost: r.l.unitCost }));
      const id = await createPurchaseOrder({ supplierId, items, dueDate: dueDate || null, note, status });
      await onCreated(id);
    } catch (e) {
      toast("error", errText(e));
    }
  };

  return (
    <Modal
      title="Buat Purchase Order (PO)"
      onClose={onClose}
      width="max-w-4xl"
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>Batal</button>
          <button className="btn-outline" onClick={() => void submit("draft")}>Simpan draft</button>
          <button className="btn-primary" onClick={() => void submit("ordered")}>Simpan & tandai dipesan</button>
        </>
      }
    >
      <div className="grid grid-cols-3 gap-3">
        <div className="col-span-2">
          <label className="label">Supplier</label>
          <select className="input" value={supplierId} onChange={(e) => setSupplierId(Number(e.target.value))}>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Jatuh tempo default</label>
          <input type="date" className="input" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </div>
      </div>

      <table className="mt-4 w-full">
        <thead>
          <tr>
            <th className="th pl-0">Produk</th>
            <th className="th w-32">Satuan</th>
            <th className="th w-24">Qty</th>
            <th className="th w-40">Harga beli / satuan</th>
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
                    setLine(i, { productId: id, unitIdx: 0, unitCost: np ? Math.round(np.avg_cost * (np.units[0]?.factor ?? 1)) : 0 });
                  }}
                >
                  <option value="">Pilih produk…</option>
                  {products.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </td>
              <td className="px-1.5 py-1.5">
                <select
                  className="input"
                  disabled={!p}
                  value={l.unitIdx}
                  onChange={(e) => {
                    const idx = Number(e.target.value);
                    setLine(i, { unitIdx: idx, unitCost: p ? Math.round(p.avg_cost * (p.units[idx]?.factor ?? 1)) : 0 });
                  }}
                >
                  {(p?.units ?? []).map((u, k) => <option key={u.id} value={k}>{u.name}</option>)}
                </select>
              </td>
              <td className="px-1.5 py-1.5">
                <input className="input num" inputMode="decimal" value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} />
              </td>
              <td className="px-1.5 py-1.5">
                <MoneyInput value={l.unitCost} onChange={(n) => setLine(i, { unitCost: n })} />
              </td>
              <td className="num px-2 py-1.5 text-right font-semibold">{rupiah(total)}</td>
              <td className="py-1.5">
                <button className="rounded p-1.5 text-ink-mute hover:bg-cabai-50 hover:text-cabai-500" onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((_, j) => j !== i) : ls))}>
                  <Trash2 size={15} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="btn-outline mt-2" onClick={() => setLines((ls) => [...ls, { productId: null, unitIdx: 0, qty: "1", unitCost: 0 }])}>
        <Plus size={15} /> Tambah barang
      </button>

      <div className="mt-4 flex items-end gap-3 border-t border-line pt-3">
        <div className="flex-1">
          <label className="label">Catatan PO</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Opsional" />
        </div>
        <div className="text-right">
          <div className="text-xs font-semibold text-ink-mute">Estimasi total PO</div>
          <div className="num text-xl font-extrabold">{rupiah(grand)}</div>
        </div>
      </div>
    </Modal>
  );
}

function PoDetailModal({ poId, onClose, onChanged }: { poId: string; onClose: () => void; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const [doc, setDoc] = useState<Awaited<ReturnType<typeof getPurchaseOrder>>>();
  const [receiving, setReceiving] = useState(false);

  const load = useCallback(async () => setDoc(await getPurchaseOrder(poId)), [poId]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!doc) return null;
  const { po, items, receipts } = doc;

  if (receiving) {
    return (
      <ReceivePoModal
        doc={doc}
        onClose={() => setReceiving(false)}
        onDone={async () => {
          setReceiving(false);
          toast("ok", "Penerimaan barang dicatat, stok & batch diperbarui");
          await Promise.all([load(), onChanged()]);
        }}
      />
    );
  }

  return (
    <Modal
      title={`${po.po_no} · ${po.supplier_name}`}
      onClose={onClose}
      width="max-w-4xl"
      footer={
        <>
          {(po.status === "draft" || po.status === "ordered") && (
            <button
              className="btn-ghost mr-auto text-cabai-500 hover:bg-cabai-50"
              onClick={async () => {
                try {
                  await updatePurchaseOrderStatus(po.id, "cancelled");
                  toast("ok", "PO dibatalkan");
                  await Promise.all([load(), onChanged()]);
                } catch (e) {
                  toast("error", errText(e));
                }
              }}
            >
              Batalkan PO
            </button>
          )}
          {po.status === "draft" && (
            <button
              className="btn-primary"
              onClick={async () => {
                try {
                  await updatePurchaseOrderStatus(po.id, "ordered");
                  toast("ok", "Status PO diubah ke Dipesan");
                  await Promise.all([load(), onChanged()]);
                } catch (e) {
                  toast("error", errText(e));
                }
              }}
            >
              <CheckCircle2 size={16} /> Tandai dipesan
            </button>
          )}
          {(po.status === "ordered" || po.status === "partial") && (
            <button className="btn-primary" onClick={() => setReceiving(true)}>
              <PackageCheck size={16} /> Terima barang
            </button>
          )}
          <button className="btn-outline" onClick={onClose}>Tutup</button>
        </>
      }
    >
      <div className="mb-4 flex flex-wrap items-center gap-3 text-sm">
        <PoBadge status={po.status} />
        <span className="num text-ink-soft">Dibuat {fmtDateTime(po.created_at)}</span>
        {po.ordered_at && <span className="num text-ink-soft">· Dipesan {fmtDateTime(po.ordered_at)}</span>}
        {po.received_at && <span className="num text-pandan-700">· Selesai diterima {fmtDateTime(po.received_at)}</span>}
      </div>

      <table className="w-full text-sm">
        <thead className="bg-page">
          <tr>
            <th className="th">Produk</th>
            <th className="th">Satuan</th>
            <th className="th text-right">Dipesan</th>
            <th className="th text-right">Diterima</th>
            <th className="th text-right">Harga beli</th>
            <th className="th text-right">Subtotal</th>
          </tr>
        </thead>
        <tbody>
          {items.map((it) => (
            <tr key={it.id}>
              <td className="td font-semibold">{it.product_name}</td>
              <td className="td text-ink-soft">{it.unit_name}</td>
              <td className="td num text-right">{angka(it.qty_ordered, 3)}</td>
              <td className={`td num text-right font-semibold ${it.qty_received >= it.qty_ordered ? "text-pandan-700" : "text-kunyit-700"}`}>
                {angka(it.qty_received, 3)}
              </td>
              <td className="td num text-right">{rupiah(it.unit_cost)}</td>
              <td className="td num text-right font-semibold">{rupiah(it.line_total)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="mt-3 flex justify-between border-t border-line pt-3">
        <span className="text-ink-soft">{po.note ?? ""}</span>
        <span className="num text-lg font-extrabold">Total PO {rupiah(po.total)}</span>
      </div>

      {receipts.length > 0 && (
        <div className="mt-5">
          <h3 className="mb-2 font-bold">Riwayat penerimaan barang</h3>
          <table className="w-full text-sm">
            <thead className="bg-page">
              <tr>
                <th className="th">No. terima</th>
                <th className="th">Waktu</th>
                <th className="th text-right">Total</th>
                <th className="th text-right">Dibayar awal</th>
                <th className="th text-right">Sisa hutang</th>
              </tr>
            </thead>
            <tbody>
              {receipts.map((r) => (
                <tr key={r.id}>
                  <td className="td num font-semibold">{r.receipt_no}</td>
                  <td className="td num text-ink-soft">{fmtDateTime(r.received_at)}</td>
                  <td className="td num text-right">{rupiah(r.total)}</td>
                  <td className="td num text-right">{rupiah(r.paid_initial)}</td>
                  <td className={`td num text-right font-semibold ${(r.balance ?? 0) > 0 ? "text-cabai-500" : "text-pandan-700"}`}>
                    {(r.balance ?? 0) > 0 ? rupiah(r.balance ?? 0) : "Lunas"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

function ReceivePoModal({
  doc,
  onClose,
  onDone,
}: {
  doc: NonNullable<Awaited<ReturnType<typeof getPurchaseOrder>>>;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const toast = useToast();
  const [rows, setRows] = useState(() =>
    doc.items
      .filter((it) => it.qty_ordered - it.qty_received > 1e-6)
      .map((it) => ({
        poItemId: it.id,
        name: it.product_name,
        unit: it.unit_name,
        remaining: it.qty_ordered - it.qty_received,
        qty: String(it.qty_ordered - it.qty_received),
        unitCost: it.unit_cost,
        batchNo: "",
        expiryDate: "",
      })),
  );
  const [paidInitial, setPaidInitial] = useState(0);
  const [payMethod, setPayMethod] = useState<PaymentMethod>("transfer");
  const [dueDate, setDueDate] = useState(doc.po.due_date ?? addDays(todayLocal(), 14));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const setRow = (i: number, patch: Partial<(typeof rows)[number]>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const total = rows.reduce((s, r) => s + Math.round(parseQty(r.qty) * r.unitCost), 0);
  const debt = Math.max(0, total - paidInitial);

  const submit = async () => {
    setBusy(true);
    try {
      await receivePurchaseOrder({
        poId: doc.po.id,
        items: rows
          .filter((r) => parseQty(r.qty) > 0)
          .map((r) => ({
            poItemId: r.poItemId,
            qty: parseQty(r.qty),
            unitCost: r.unitCost,
            batchNo: r.batchNo || null,
            expiryDate: r.expiryDate || null,
          })),
        paidInitial,
        payMethod,
        dueDate: debt > 0 ? dueDate || null : null,
        note,
      });
      await onDone();
    } catch (e) {
      toast("error", errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Terima barang · ${doc.po.po_no}`}
      onClose={onClose}
      width="max-w-5xl"
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>Kembali</button>
          <button className="btn-primary" disabled={busy || total <= 0} onClick={submit}>
            {busy ? "Menyimpan…" : "Simpan penerimaan"}
          </button>
        </>
      }
    >
      <p className="mb-3 text-sm text-ink-soft">
        Bisa terima sebagian atau seluruh pesanan. Isi nomor batch & tanggal kedaluwarsa untuk melacak barang expired.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[780px] text-sm">
          <thead className="bg-page">
            <tr>
              <th className="th">Produk</th>
              <th className="th text-right">Sisa PO</th>
              <th className="th w-24">Diterima</th>
              <th className="th w-36">Harga beli</th>
              <th className="th w-32">No. batch</th>
              <th className="th w-36">Expired</th>
              <th className="th text-right">Subtotal</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.poItemId}>
                <td className="td font-semibold">
                  {r.name} <span className="font-normal text-ink-mute">({r.unit})</span>
                </td>
                <td className="td num text-right text-ink-soft">{angka(r.remaining, 3)}</td>
                <td className="td">
                  <input className="input num py-1" inputMode="decimal" value={r.qty} onChange={(e) => setRow(i, { qty: e.target.value })} />
                </td>
                <td className="td">
                  <MoneyInput value={r.unitCost} onChange={(n) => setRow(i, { unitCost: n })} className="py-1" />
                </td>
                <td className="td">
                  <input className="input py-1" placeholder="mis. B2601" value={r.batchNo} onChange={(e) => setRow(i, { batchNo: e.target.value })} />
                </td>
                <td className="td">
                  <input type="date" className="input py-1" value={r.expiryDate} onChange={(e) => setRow(i, { expiryDate: e.target.value })} />
                </td>
                <td className="td num text-right font-semibold">{rupiah(Math.round(parseQty(r.qty) * r.unitCost))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="mt-4 grid grid-cols-4 gap-3 border-t border-line pt-4">
        <div>
          <label className="label">Dibayar sekarang (DP / lunas)</label>
          <MoneyInput value={paidInitial} onChange={(n) => setPaidInitial(Math.min(n, total))} />
          <button type="button" className="mt-1 text-xs font-semibold text-pandan-700 hover:underline" onClick={() => setPaidInitial(total)}>
            Bayar lunas ({rupiah(total)})
          </button>
        </div>
        <div>
          <label className="label">Metode bayar</label>
          <select className="input" value={payMethod} onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}>
            <option value="transfer">Transfer</option>
            <option value="tunai">Tunai</option>
            <option value="qris">QRIS</option>
          </select>
        </div>
        <div>
          <label className="label">Jatuh tempo hutang</label>
          <input type="date" className="input" disabled={debt === 0} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </div>
        <div className="rounded-xl bg-kunyit-50 px-3 py-2 text-right">
          <div className="text-xs font-semibold text-ink-mute">Jadi hutang supplier</div>
          <div className="num text-xl font-extrabold text-kunyit-700">{rupiah(debt)}</div>
        </div>
      </div>

      <div className="mt-3">
        <label className="label">Keterangan / no. surat jalan supplier</label>
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Opsional" />
      </div>
    </Modal>
  );
}

function PaySupplierModal({
  supplierId,
  supplierName,
  onClose,
  onChanged,
}: {
  supplierId: number;
  supplierName: string;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const toast = useToast();
  const [open, setOpen] = useState<OpenSupplierReceipt[]>([]);
  const [history, setHistory] = useState<(SupplierPayment & { receipt_no: string })[]>([]);
  const [amount, setAmount] = useState(0);
  const [method, setMethod] = useState<PaymentMethod>("transfer");
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    const [o, h] = await Promise.all([openSupplierReceipts(supplierId), supplierPayments(supplierId)]);
    setOpen(o);
    setHistory(h);
  }, [supplierId]);
  useEffect(() => {
    void load();
  }, [load]);

  const totalDebt = open.reduce((s, o) => s + o.balance, 0);

  const submit = async () => {
    try {
      await paySupplierDebt({ supplierId, amount, method, note });
      toast("ok", "Pembayaran hutang supplier dicatat");
      setAmount(0);
      setNote("");
      await Promise.all([load(), onChanged()]);
    } catch (e) {
      toast("error", errText(e));
    }
  };

  return (
    <Modal title={`Hutang supplier · ${supplierName}`} onClose={onClose} width="max-w-3xl">
      <div className="mb-4 flex items-center justify-between rounded-xl bg-cabai-50 px-4 py-3">
        <span className="font-bold">Total sisa hutang</span>
        <span className="num text-2xl font-extrabold text-cabai-500">{rupiah(totalDebt)}</span>
      </div>

      {totalDebt > 0 && (
        <div className="mb-5 grid grid-cols-3 gap-3 rounded-xl bg-page p-3 ring-1 ring-line">
          <div>
            <label className="label">Nominal bayar</label>
            <MoneyInput value={amount} onChange={(n) => setAmount(Math.min(n, totalDebt))} />
            <button type="button" className="mt-1 text-xs font-semibold text-pandan-700 hover:underline" onClick={() => setAmount(totalDebt)}>
              Bayar semua
            </button>
          </div>
          <div>
            <label className="label">Metode</label>
            <select className="input" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
              <option value="transfer">Transfer</option>
              <option value="tunai">Tunai</option>
              <option value="qris">QRIS</option>
            </select>
          </div>
          <div>
            <label className="label">Catatan</label>
            <div className="flex gap-2">
              <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="No. bukti" />
              <button className="btn-primary shrink-0" disabled={!(amount > 0)} onClick={submit}>Bayar</button>
            </div>
          </div>
        </div>
      )}

      {open.length > 0 && (
        <>
          <h3 className="mb-1.5 text-sm font-bold">Penerimaan belum lunas (FIFO)</h3>
          <table className="mb-4 w-full text-sm">
            <thead className="bg-page">
              <tr>
                <th className="th">No. terima</th>
                <th className="th">PO</th>
                <th className="th">Jatuh tempo</th>
                <th className="th text-right">Total</th>
                <th className="th text-right">Sisa</th>
              </tr>
            </thead>
            <tbody>
              {open.map((o) => (
                <tr key={o.id}>
                  <td className="td num font-semibold">{o.receipt_no}</td>
                  <td className="td num text-ink-soft">{o.po_no ?? "—"}</td>
                  <td className="td num text-ink-soft">{o.due_date ? o.due_date.split("-").reverse().join("/") : "—"}</td>
                  <td className="td num text-right">{rupiah(o.total)}</td>
                  <td className="td num text-right font-semibold text-cabai-500">{rupiah(o.balance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {history.length > 0 && (
        <>
          <h3 className="mb-1.5 text-sm font-bold">Riwayat pembayaran</h3>
          <table className="w-full text-sm">
            <thead className="bg-page">
              <tr>
                <th className="th">Waktu</th>
                <th className="th">No. terima</th>
                <th className="th">Metode</th>
                <th className="th text-right">Jumlah</th>
                <th className="th w-20" />
              </tr>
            </thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.id} className={h.status === "void" ? "text-ink-mute line-through" : ""}>
                  <td className="td num">{fmtDateTime(h.created_at)}</td>
                  <td className="td num">{h.receipt_no}</td>
                  <td className="td">{METHOD[h.method]}</td>
                  <td className="td num text-right font-semibold">{rupiah(h.amount)}</td>
                  <td className="td text-right">
                    {h.status === "ok" && (
                      <button
                        className="text-xs font-semibold text-cabai-500 hover:underline"
                        onClick={async () => {
                          try {
                            await voidSupplierPayment(h.id, "Dibatalkan pengguna");
                            toast("ok", "Pembayaran dibatalkan");
                            await Promise.all([load(), onChanged()]);
                          } catch (e) {
                            toast("error", errText(e));
                          }
                        }}
                      >
                        Void
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Modal>
  );
}
