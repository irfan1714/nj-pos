import { useCallback, useEffect, useState } from "react";
import { ArrowRight, CheckCircle2, FileText, Plus, Search, Trash2, Truck } from "lucide-react";
import { Empty, Modal, MoneyInput, PageHeader, Stat, errText, useToast } from "../components/ui";
import { printDeliveryNote, printInvoice } from "../components/SalesDocs";
import { getCustomerPrices, listCustomers, type CustomerRow } from "../services/customers";
import { listProducts } from "../services/products";
import { resolvePrice, type PriceMap } from "../services/pricing";
import {
  advanceDeliveryStatus,
  createDeliveryOrder,
  DELIVERY_LABEL,
  DELIVERY_STEPS,
  getDeliveryOrder,
  listDeliveryOrders,
  nextDeliveryStatus,
  updateDeliveryMeta,
} from "../services/deliveries";
import type { CartLine, DeliveryOrder, DeliveryStatus, PaymentMethod, ProductWithUnits } from "../services/types";
import { angka, parseQty, rupiah } from "../lib/format";
import { newId } from "../lib/id";
import { addDays, fmtDateTime, todayLocal } from "../lib/time";

const BADGE: Record<DeliveryStatus, string> = {
  draft: "bg-page text-ink-soft ring-line",
  konfirmasi: "bg-sky-100 text-sky-800 ring-sky-300",
  siap_kirim: "bg-kunyit-100 text-kunyit-700 ring-kunyit-500/40",
  terkirim: "bg-amber-100 text-amber-800 ring-amber-400/50",
  lunas: "bg-pandan-50 text-pandan-700 ring-pandan-100",
};

const StatusBadge = ({ status }: { status: DeliveryStatus }) => (
  <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${BADGE[status]}`}>
    {DELIVERY_LABEL[status]}
  </span>
);

export default function PesananKirim() {
  const toast = useToast();
  const [status, setStatus] = useState<DeliveryStatus | "">("");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<(DeliveryOrder & { item_count: number })[]>([]);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setRows(await listDeliveryOrders({ status, search: q }));
  }, [status, q]);

  useEffect(() => {
    void load();
  }, [load]);

  const counts = {
    draft: rows.filter((r) => r.status === "draft").length,
    proses: rows.filter((r) => r.status === "konfirmasi" || r.status === "siap_kirim").length,
    terkirim: rows.filter((r) => r.status === "terkirim").length,
    lunas: rows.filter((r) => r.status === "lunas").length,
  };

  return (
    <div className="p-6">
      <PageHeader
        title="Pesanan grosir kirim"
        sub="Alur pengiriman berurutan: Draft → Konfirmasi → Siap kirim → Terkirim (potong stok & catat piutang) → Lunas."
      >
        <button className="btn-primary" onClick={() => setCreating(true)}>
          <Plus size={16} /> Buat pesanan kirim
        </button>
      </PageHeader>

      <div className="mb-5 grid grid-cols-4 gap-3">
        <Stat label="Draft (belum potong stok)" value={String(counts.draft)} />
        <Stat label="Konfirmasi / siap kirim" value={String(counts.proses)} />
        <Stat label="Terkirim (piutang)" value={String(counts.terkirim)} tone={counts.terkirim ? "bad" : undefined} />
        <Stat label="Lunas" value={String(counts.lunas)} tone="good" />
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg bg-surface p-1 ring-1 ring-line">
          <button
            onClick={() => setStatus("")}
            className={`rounded-md px-3 py-1 text-sm font-semibold ${status === "" ? "bg-ink text-white" : "text-ink-soft hover:text-ink"}`}
          >
            Semua
          </button>
          {DELIVERY_STEPS.map((st) => (
            <button
              key={st}
              onClick={() => setStatus(st)}
              className={`rounded-md px-3 py-1 text-sm font-semibold ${status === st ? "bg-ink text-white" : "text-ink-soft hover:text-ink"}`}
            >
              {DELIVERY_LABEL[st]}
            </button>
          ))}
        </div>
        <div className="relative w-72">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-mute" />
          <input className="input pl-9" placeholder="Cari no. DO, pelanggan, atau sopir" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>

      <div className="panel overflow-hidden">
        <table className="w-full">
          <thead className="bg-page">
            <tr>
              <th className="th">No. pesanan</th>
              <th className="th">Status</th>
              <th className="th">Dibuat</th>
              <th className="th">Pelanggan</th>
              <th className="th">Sopir / mobil</th>
              <th className="th text-right">Item</th>
              <th className="th text-right">Total</th>
              <th className="th text-right">Sisa piutang</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="cursor-pointer hover:bg-page" onClick={() => setOpenId(r.id)}>
                <td className="td num font-semibold">
                  {r.order_no}
                  {r.invoice_no && <div className="text-xs font-normal text-ink-mute">{r.invoice_no}</div>}
                </td>
                <td className="td"><StatusBadge status={r.status} /></td>
                <td className="td num text-ink-soft">{fmtDateTime(r.created_at)}</td>
                <td className="td font-semibold text-kunyit-700">{r.customer_name}</td>
                <td className="td text-ink-soft">
                  {r.driver_name || r.vehicle_no ? [r.driver_name, r.vehicle_no].filter(Boolean).join(" · ") : "—"}
                </td>
                <td className="td num text-right">{r.item_count}</td>
                <td className="td num text-right font-semibold">{rupiah(r.total)}</td>
                <td className={`td num text-right font-semibold ${(r.sale_balance ?? 0) > 0 ? "text-kunyit-700" : "text-ink-mute"}`}>
                  {r.sale_balance !== null && r.sale_balance !== undefined
                    ? r.sale_balance > 0
                      ? rupiah(r.sale_balance)
                      : "Lunas"
                    : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && (
          <Empty title="Belum ada pesanan kirim">
            Buat pesanan baru di sini atau klik "Simpan draft kirim" dari layar Kasir.
          </Empty>
        )}
      </div>

      {creating && (
        <CreateDeliveryModal
          onClose={() => setCreating(false)}
          onCreated={async (id) => {
            setCreating(false);
            toast("ok", "Draft pesanan kirim dibuat (stok belum dipotong)");
            await load();
            setOpenId(id);
          }}
        />
      )}

      {openId && (
        <DeliveryDetailModal
          orderId={openId}
          onClose={() => setOpenId(null)}
          onChanged={load}
        />
      )}
    </div>
  );
}

interface DraftRow {
  productId: number | null;
  unitIdx: number;
  qty: string;
}

function CreateDeliveryModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => Promise<void> }) {
  const toast = useToast();
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [products, setProducts] = useState<ProductWithUnits[]>([]);
  const [customerId, setCustomerId] = useState<number>(0);
  const [prices, setPrices] = useState<PriceMap>(new Map());
  const [shipAddress, setShipAddress] = useState("");
  const [driverName, setDriverName] = useState("");
  const [vehicleNo, setVehicleNo] = useState("");
  const [dueDate, setDueDate] = useState(addDays(todayLocal(), 14));
  const [dpAmount, setDpAmount] = useState(0);
  const [dpMethod, setDpMethod] = useState<PaymentMethod>("transfer");
  const [note, setNote] = useState("");
  const [rows, setRows] = useState<DraftRow[]>([{ productId: null, unitIdx: 0, qty: "1" }]);

  useEffect(() => {
    void Promise.all([listCustomers(), listProducts()]).then(([c, p]) => {
      setCustomers(c);
      setProducts(p);
      if (c[0]) {
        setCustomerId(c[0].id);
        setShipAddress(c[0].address ?? "");
        void getCustomerPrices(c[0].id).then(setPrices);
      }
    });
  }, []);

  const pickCustomer = (id: number) => {
    setCustomerId(id);
    const c = customers.find((x) => x.id === id);
    setShipAddress(c?.address ?? "");
    void getCustomerPrices(id).then(setPrices);
  };

  const setRow = (i: number, patch: Partial<DraftRow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const resolved = rows.map((r) => {
    const p = products.find((x) => x.id === r.productId);
    const u = p?.units[r.unitIdx];
    const qty = parseQty(r.qty);
    const unitPrice = u ? resolvePrice(u, prices).price : 0;
    return { r, p, u, qty, unitPrice, total: Math.round(qty * unitPrice) };
  });
  const grand = resolved.reduce((s, x) => s + x.total, 0);

  const submit = async () => {
    try {
      const lines: CartLine[] = resolved
        .filter((x) => x.p && x.u && x.qty > 0)
        .map((x) => ({ key: newId(), product: x.p!, unit: x.u!, qty: x.qty, manualPrice: null }));
      const id = await createDeliveryOrder({
        customerId,
        lines,
        shipAddress,
        driverName,
        vehicleNo,
        dueDate: dueDate || null,
        dpAmount,
        dpMethod,
        note,
      });
      await onCreated(id);
    } catch (e) {
      toast("error", errText(e));
    }
  };

  return (
    <Modal
      title="Buat pesanan grosir kirim (Draft)"
      onClose={onClose}
      width="max-w-4xl"
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>Batal</button>
          <button className="btn-primary" disabled={!customerId || grand <= 0} onClick={submit}>
            Simpan draft pesanan
          </button>
        </>
      }
    >
      <p className="mb-3 rounded-lg bg-page px-3 py-2 text-sm text-ink-soft">
        Pesanan dimulai dari status <b>Draft</b> (tidak memotong stok). Harga mengikuti harga khusus pelanggan secara otomatis.
      </p>
      <div className="grid grid-cols-3 gap-3">
        <div>
          <label className="label">Pelanggan</label>
          <select className="input" value={customerId} onChange={(e) => pickCustomer(Number(e.target.value))}>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div className="col-span-2">
          <label className="label">Alamat kirim</label>
          <input className="input" value={shipAddress.replace(/\n/g, ", ")} onChange={(e) => setShipAddress(e.target.value)} />
        </div>
        <div>
          <label className="label">Sopir (opsional)</label>
          <input className="input" placeholder="Nama sopir" value={driverName} onChange={(e) => setDriverName(e.target.value)} />
        </div>
        <div>
          <label className="label">No. kendaraan (opsional)</label>
          <input className="input" placeholder="mis. D 1234 AB" value={vehicleNo} onChange={(e) => setVehicleNo(e.target.value)} />
        </div>
        <div>
          <label className="label">Jatuh tempo piutang</label>
          <input type="date" className="input" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </div>
      </div>

      <table className="mt-4 w-full text-sm">
        <thead>
          <tr>
            <th className="th pl-0">Produk</th>
            <th className="th w-32">Satuan</th>
            <th className="th w-24">Qty</th>
            <th className="th w-32 text-right">Harga</th>
            <th className="th w-32 text-right">Subtotal</th>
            <th className="th w-8" />
          </tr>
        </thead>
        <tbody>
          {resolved.map(({ r, p, unitPrice, total }, i) => (
            <tr key={i}>
              <td className="py-1.5 pr-2">
                <select
                  className="input"
                  value={r.productId ?? ""}
                  onChange={(e) => setRow(i, { productId: e.target.value ? Number(e.target.value) : null, unitIdx: 0 })}
                >
                  <option value="">Pilih produk…</option>
                  {products.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </td>
              <td className="px-1.5 py-1.5">
                <select className="input" disabled={!p} value={r.unitIdx} onChange={(e) => setRow(i, { unitIdx: Number(e.target.value) })}>
                  {(p?.units ?? []).map((u, k) => <option key={u.id} value={k}>{u.name}</option>)}
                </select>
              </td>
              <td className="px-1.5 py-1.5">
                <input className="input num" inputMode="decimal" value={r.qty} onChange={(e) => setRow(i, { qty: e.target.value })} />
              </td>
              <td className="num px-2 py-1.5 text-right text-ink-soft">{rupiah(unitPrice)}</td>
              <td className="num px-2 py-1.5 text-right font-semibold">{rupiah(total)}</td>
              <td className="py-1.5">
                <button className="rounded p-1.5 text-ink-mute hover:bg-cabai-50 hover:text-cabai-500" onClick={() => setRows((rs) => (rs.length > 1 ? rs.filter((_, j) => j !== i) : rs))}>
                  <Trash2 size={15} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="btn-outline mt-2" onClick={() => setRows((rs) => [...rs, { productId: null, unitIdx: 0, qty: "1" }])}>
        <Plus size={15} /> Tambah barang
      </button>

      <div className="mt-4 grid grid-cols-3 gap-3 border-t border-line pt-3">
        <div>
          <label className="label">DP (opsional)</label>
          <MoneyInput value={dpAmount} onChange={(n) => setDpAmount(Math.min(n, grand))} />
        </div>
        <div>
          <label className="label">Metode DP</label>
          <select className="input" value={dpMethod} onChange={(e) => setDpMethod(e.target.value as PaymentMethod)}>
            <option value="transfer">Transfer</option>
            <option value="tunai">Tunai</option>
            <option value="qris">QRIS</option>
          </select>
        </div>
        <div className="text-right">
          <div className="text-xs font-semibold text-ink-mute">Total pesanan</div>
          <div className="num text-xl font-extrabold">{rupiah(grand)}</div>
        </div>
      </div>
      <div className="mt-3">
        <label className="label">Catatan</label>
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Opsional" />
      </div>
    </Modal>
  );
}

function DeliveryDetailModal({ orderId, onClose, onChanged }: { orderId: string; onClose: () => void; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const [doc, setDoc] = useState<Awaited<ReturnType<typeof getDeliveryOrder>>>();
  const [driverName, setDriverName] = useState("");
  const [vehicleNo, setVehicleNo] = useState("");
  const [payMethod, setPayMethod] = useState<PaymentMethod>("transfer");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const d = await getDeliveryOrder(orderId);
    setDoc(d);
    if (d) {
      setDriverName(d.order.driver_name ?? "");
      setVehicleNo(d.order.vehicle_no ?? "");
    }
  }, [orderId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!doc) return null;
  const { order, items } = doc;
  const next = nextDeliveryStatus(order.status);
  const currentIdx = DELIVERY_STEPS.indexOf(order.status);

  const timestamps: Record<DeliveryStatus, string | null> = {
    draft: order.created_at,
    konfirmasi: order.confirmed_at,
    siap_kirim: order.ready_at,
    terkirim: order.shipped_at,
    lunas: order.paid_at,
  };

  const advance = async () => {
    if (!next) return;
    setBusy(true);
    try {
      await advanceDeliveryStatus(order.id, next, {
        driverName,
        vehicleNo,
        payMethod: next === "lunas" ? payMethod : undefined,
      });
      toast("ok", `Status maju ke ${DELIVERY_LABEL[next]}`);
      await Promise.all([load(), onChanged()]);
    } catch (e) {
      toast("error", errText(e));
    } finally {
      setBusy(false);
    }
  };

  const saveDriver = async () => {
    try {
      await updateDeliveryMeta(order.id, { driverName, vehicleNo });
      toast("ok", "Info pengiriman disimpan");
      await Promise.all([load(), onChanged()]);
    } catch (e) {
      toast("error", errText(e));
    }
  };

  return (
    <Modal
      title={`${order.order_no} · ${order.customer_name}`}
      onClose={onClose}
      width="max-w-4xl"
      footer={
        <>
          {order.sale_id && (
            <>
              <button className="btn-outline" onClick={() => printInvoice(order.sale_id!).catch((e) => toast("error", errText(e)))}>
                <FileText size={16} /> Faktur
              </button>
              <button className="btn-outline" onClick={() => printDeliveryNote(order.sale_id!).catch((e) => toast("error", errText(e)))}>
                <Truck size={16} /> Surat jalan
              </button>
            </>
          )}
          {next && (
            <button className="btn-primary ml-auto" disabled={busy} onClick={advance}>
              {next === "lunas" ? <CheckCircle2 size={16} /> : <ArrowRight size={16} />}
              {busy
                ? "Memproses…"
                : next === "terkirim"
                  ? "Tandai terkirim (potong stok & buat nota)"
                  : `Majukan ke ${DELIVERY_LABEL[next]}`}
            </button>
          )}
          <button className="btn-outline" onClick={onClose}>Tutup</button>
        </>
      }
    >
      {/* Timeline 5 tahap dengan tanggal tercatat */}
      <div className="mb-4 grid grid-cols-5 gap-2">
        {DELIVERY_STEPS.map((st, idx) => {
          const done = idx <= currentIdx;
          const ts = timestamps[st];
          return (
            <div key={st} className={`rounded-xl px-3 py-2 ring-1 ${done ? "bg-pandan-50 ring-pandan-200" : "bg-page ring-line opacity-60"}`}>
              <div className="text-xs font-bold">{idx + 1}. {DELIVERY_LABEL[st]}</div>
              <div className="num mt-0.5 text-[11px] text-ink-soft">{ts ? fmtDateTime(ts) : "Belum"}</div>
            </div>
          );
        })}
      </div>

      <div className="mb-4 grid grid-cols-3 gap-3 rounded-xl bg-page p-3 text-sm ring-1 ring-line">
        <div>
          <div className="text-xs font-semibold text-ink-mute">Alamat kirim</div>
          <div className="font-semibold">{order.ship_address ?? "—"}</div>
        </div>
        <div>
          <label className="label">Sopir</label>
          <input className="input py-1" value={driverName} onChange={(e) => setDriverName(e.target.value)} placeholder="Nama sopir" />
        </div>
        <div>
          <label className="label">No. kendaraan</label>
          <div className="flex gap-1.5">
            <input className="input py-1" value={vehicleNo} onChange={(e) => setVehicleNo(e.target.value)} placeholder="Plat nomor" />
            <button type="button" className="btn-outline py-1 text-xs" onClick={saveDriver}>Simpan</button>
          </div>
        </div>
      </div>

      <table className="w-full text-sm">
        <thead className="bg-page">
          <tr>
            <th className="th">Produk</th>
            <th className="th text-right">Qty</th>
            <th className="th">Satuan</th>
            <th className="th text-right">Harga</th>
            <th className="th text-right">Subtotal</th>
          </tr>
        </thead>
        <tbody>
          {items.map((it) => (
            <tr key={it.id}>
              <td className="td font-semibold">{it.product_name}</td>
              <td className="td num text-right">{angka(it.qty, 3)}</td>
              <td className="td text-ink-soft">{it.unit_name}</td>
              <td className="td num text-right">{rupiah(it.unit_price)}</td>
              <td className="td num text-right font-semibold">{rupiah(it.line_total)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3 text-sm">
        <div>
          {order.invoice_no && (
            <span className="num font-semibold">
              Nota: {order.invoice_no} · Sisa piutang:{" "}
              <b className={(order.sale_balance ?? 0) > 0 ? "text-kunyit-700" : "text-pandan-700"}>
                {rupiah(Math.max(0, order.sale_balance ?? 0))}
              </b>
            </span>
          )}
          {!order.sale_id && <span className="text-ink-soft">Stok belum dipotong sampai status mencapai Terkirim.</span>}
        </div>
        <div className="num text-lg font-extrabold">Total {rupiah(order.total)}</div>
      </div>

      {order.status === "terkirim" && (order.sale_balance ?? 0) > 0 && (
        <div className="mt-4 flex items-center gap-3 rounded-xl bg-kunyit-50 px-4 py-3 ring-1 ring-kunyit-200">
          <div className="flex-1 text-sm">
            <b>Pelunasan pesanan:</b> pilih metode bayar untuk melunasi sisa piutang <b className="num">{rupiah(order.sale_balance ?? 0)}</b> saat menandai Lunas.
          </div>
          <select className="input w-36 py-1.5" value={payMethod} onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}>
            <option value="transfer">Transfer</option>
            <option value="tunai">Tunai</option>
            <option value="qris">QRIS</option>
          </select>
        </div>
      )}
    </Modal>
  );
}
