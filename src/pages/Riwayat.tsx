import { useCallback, useEffect, useState } from "react";
import { FileText, Pencil, Printer, RotateCcw, Search, Trash2, Truck, Undo2 } from "lucide-react";
import { useApp } from "../components/app-state";
import { Empty, Modal, PageHeader, errText, useToast } from "../components/ui";
import { METHOD, ReceiptView, printReceipt } from "../components/Receipt";
import { DeliveryNoteView, InvoiceView, printDeliveryNote, printInvoice } from "../components/SalesDocs";
import { getSale, listSales, voidSale, type SaleDoc, type SaleWithBalance } from "../services/sales";
import { saleRevisions } from "../services/revisions";
import {
  createReturn,
  listReturns,
  previewReturn,
  returnableItems,
  saleReturns,
  type ReturnPreview,
  type ReturnableItem,
  type SaleReturnWithItems,
} from "../services/returns";
import { can } from "../services/session";
import { deleteHeld, listHeld, type HeldCart } from "../services/held";
import type { PaymentMethod, SaleRevision } from "../services/types";
import { angka, parseQty, rupiah } from "../lib/format";
import { fmtDateTime, todayLocal } from "../lib/time";

const payLabel = (s: SaleWithBalance) => {
  const split = s.split_methods
    ? s.split_methods
        .split("+")
        .map((m) => METHOD[m] ?? m)
        .join(" + ")
    : null;
  if (s.status === "paid" && s.balance > 0) {
    if (split) return `${split} · tempo`;
    return s.paid - s.change_amount > 0 ? "Sebagian · tempo" : "Tempo";
  }
  return split ?? METHOD[s.payment_method];
};

type StatusKey = "selesai" | "piutang" | "ditahan" | "batal";
/** Warna baris & label per status. Baris "Selesai" polos supaya status lain menonjol. */
const STATUS: Record<StatusKey, { label: string; badge: string; row: string }> = {
  selesai: { label: "Selesai", badge: "bg-pandan-50 text-pandan-700 ring-pandan-100", row: "hover:bg-page" },
  piutang: { label: "Belum lunas", badge: "bg-kunyit-100 text-kunyit-700 ring-kunyit-500/40", row: "bg-kunyit-50 hover:bg-kunyit-100/70" },
  ditahan: { label: "Ditahan", badge: "bg-sky-100 text-sky-800 ring-sky-300", row: "bg-sky-100/70 hover:bg-sky-100" },
  batal: { label: "Dibatalkan", badge: "bg-cabai-50 text-cabai-600 ring-cabai-500/30", row: "bg-cabai-50/40 text-ink-mute hover:bg-cabai-50" },
};
const saleStatus = (s: SaleWithBalance): StatusKey => (s.status === "void" ? "batal" : s.balance > 0 ? "piutang" : "selesai");

type Row =
  | { kind: "sale"; at: string; s: SaleWithBalance & { item_count: number } }
  | { kind: "held"; at: string; h: HeldCart };

const StatusBadge = ({ k }: { k: StatusKey }) => (
  <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${STATUS[k].badge}`}>{STATUS[k].label}</span>
);

export default function Riwayat({ onEdit, onResume }: { onEdit?: (saleId: string) => void; onResume?: (heldId: string) => void }) {
  const [tab, setTab] = useState<"transaksi" | "retur">("transaksi");
  const [from, setFrom] = useState(todayLocal());
  const [to, setTo] = useState(todayLocal());
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"" | "paid" | "unpaid" | "held" | "void">("");
  const [rows, setRows] = useState<Row[]>([]);
  const [retRows, setRetRows] = useState<SaleReturnWithItems[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [openHeld, setOpenHeld] = useState<HeldCart | null>(null);

  const load = useCallback(async () => {
    const [sales, held, rets] = await Promise.all([
      status === "held" ? Promise.resolve([]) : listSales({ from, to, search: q, status }),
      status === "" || status === "held" ? listHeld({ from, to, search: q }) : Promise.resolve([]),
      listReturns({ from, to, search: q }),
    ]);
    setRows(
      [
        ...sales.map((s): Row => ({ kind: "sale", at: s.created_at, s })),
        ...held.map((h): Row => ({ kind: "held", at: h.created_at, h })),
      ].sort((a, b) => b.at.localeCompare(a.at)),
    );
    setRetRows(rets);
  }, [from, to, q, status]);
  useEffect(() => {
    void load();
  }, [load]);

  const paid = rows.flatMap((r) => (r.kind === "sale" && r.s.status === "paid" ? [r.s] : []));
  const heldCount = rows.filter((r) => r.kind === "held").length;

  return (
    <div className="p-6">
      <PageHeader
        title="Riwayat transaksi"
        sub={`${paid.length} transaksi · ${rupiah(paid.reduce((s, r) => s + r.total, 0))}${heldCount ? ` · ${heldCount} ditahan` : ""}${retRows.length ? ` · ${retRows.length} retur` : ""}`}
      >
        <div className="flex rounded-lg bg-surface p-1 ring-1 ring-line">
          {([
            ["transaksi", "Transaksi"],
            ["retur", `Retur (${retRows.length})`],
          ] as const).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={`rounded-md px-3 py-1.5 text-sm font-semibold ${tab === k ? "bg-ink text-white" : "text-ink-soft hover:text-ink"}`}
            >
              {label}
            </button>
          ))}
        </div>
      </PageHeader>

      <div className="mb-3 flex flex-wrap items-end gap-2">
        <div>
          <label className="label" htmlFor="r-from">Dari</label>
          <input id="r-from" type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="r-to">Sampai</label>
          <input id="r-to" type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        {tab === "transaksi" && (
          <div>
            <label className="label" htmlFor="r-st">Status</label>
            <select id="r-st" className="input" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
              <option value="">Semua</option>
              <option value="paid">Selesai (termasuk belum lunas)</option>
              <option value="unpaid">Belum lunas (piutang)</option>
              <option value="held">Ditahan</option>
              <option value="void">Dibatalkan</option>
            </select>
          </div>
        )}
        <div className="relative w-80">
          <Search size={16} className="pointer-events-none absolute left-3 top-[34px] text-ink-mute" />
          <label className="label" htmlFor="r-q">Cari</label>
          <input
            id="r-q"
            className="input pl-9"
            placeholder={tab === "retur" ? "No. retur, no. nota, pelanggan, atau alasan" : "No. nota, pelanggan, atau keterangan"}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
      </div>

      {tab === "transaksi" ? (
        <div className="panel overflow-hidden">
          <table className="w-full">
            <thead className="bg-page">
              <tr>
                <th className="th">No. nota</th>
                <th className="th">Status</th>
                <th className="th">Waktu</th>
                <th className="th">Pelanggan</th>
                <th className="th">Pembayaran</th>
                <th className="th">Keterangan</th>
                <th className="th text-right">Item</th>
                <th className="th text-right">Total</th>
                <th className="th text-right">Sisa</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                if (row.kind === "held") {
                  const h = row.h;
                  return (
                    <tr key={h.id} className={`cursor-pointer ${STATUS.ditahan.row}`} onClick={() => setOpenHeld(h)}>
                      <td className="td text-ink-mute">—</td>
                      <td className="td"><StatusBadge k="ditahan" /></td>
                      <td className="td num text-ink-soft">{fmtDateTime(h.created_at)}</td>
                      <td className="td">
                        {h.customer_name ? <span className="text-kunyit-700">{h.customer_name}</span> : <span className="text-ink-mute">Umum</span>}
                        {h.fulfillment === "kirim" && <span className="ml-2 rounded bg-surface px-1.5 py-0.5 text-xs font-semibold text-ink-soft ring-1 ring-line">kirim</span>}
                      </td>
                      <td className="td text-ink-mute">Belum dibayar</td>
                      <td className="td max-w-[16rem] truncate text-ink-soft" title={h.note ?? undefined}>{h.note ?? <span className="text-ink-mute">—</span>}</td>
                      <td className="td num text-right">{h.item_count}</td>
                      <td className="td num text-right font-semibold">{rupiah(h.total)}</td>
                      <td className="td num text-right text-ink-mute">—</td>
                    </tr>
                  );
                }
                const r = row.s;
                const st = saleStatus(r);
                return (
                  <tr key={r.id} className={`cursor-pointer ${STATUS[st].row}`} onClick={() => setOpen(r.id)}>
                    <td className="td num font-semibold">
                      {r.invoice_no}
                      {r.revision > 0 && <span className="ml-2 rounded bg-kunyit-50 px-1.5 py-0.5 text-xs text-kunyit-700">revisi {r.revision}</span>}
                      {(r.returned_total ?? 0) > 0 && <span className="ml-2 rounded bg-cabai-50 px-1.5 py-0.5 text-xs text-cabai-600">retur</span>}
                    </td>
                    <td className="td"><StatusBadge k={st} /></td>
                    <td className="td num text-ink-soft">{fmtDateTime(r.created_at)}</td>
                    <td className="td">
                      {r.customer_name ? <span className={r.customer_id ? "text-kunyit-700" : ""}>{r.customer_name}</span> : <span className="text-ink-mute">Umum</span>}
                      {r.fulfillment === "kirim" && <span className="ml-2 rounded bg-page px-1.5 py-0.5 text-xs font-semibold text-ink-soft ring-1 ring-line">kirim</span>}
                    </td>
                    <td className="td">{payLabel(r)}</td>
                    <td className="td max-w-[16rem] truncate text-ink-soft" title={r.note ?? undefined}>
                      {r.note ?? <span className="text-ink-mute">—</span>}
                    </td>
                    <td className="td num text-right">{r.item_count}</td>
                    <td className={`td num text-right font-semibold ${r.status === "void" ? "text-ink-mute line-through" : ""}`}>{rupiah(r.total)}</td>
                    <td className={`td num text-right ${st === "piutang" ? "font-semibold text-kunyit-700" : "text-ink-mute"}`}>
                      {st === "piutang" ? rupiah(r.balance) : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.length === 0 && <Empty title="Tidak ada transaksi">Ubah rentang tanggal atau kata kunci pencarian.</Empty>}
        </div>
      ) : (
        <div className="panel overflow-hidden">
          <table className="w-full">
            <thead className="bg-page">
              <tr>
                <th className="th">No. retur</th>
                <th className="th">Nota asal</th>
                <th className="th">Waktu</th>
                <th className="th">Pelanggan</th>
                <th className="th">Barang diretur</th>
                <th className="th">Alasan</th>
                <th className="th text-right">Koreksi piutang</th>
                <th className="th text-right">Uang kembali</th>
                <th className="th text-right">Total retur</th>
              </tr>
            </thead>
            <tbody>
              {retRows.map((rt) => (
                <tr key={rt.id} className="cursor-pointer hover:bg-page" onClick={() => setOpen(rt.sale_id)}>
                  <td className="td num font-semibold">{rt.return_no}</td>
                  <td className="td num text-ink-soft">{rt.invoice_no ?? "—"}</td>
                  <td className="td num text-ink-soft">{fmtDateTime(rt.created_at)}</td>
                  <td className="td">{rt.customer_name ?? <span className="text-ink-mute">Umum</span>}</td>
                  <td className="td text-sm text-ink-soft">
                    {rt.items.map((it) => `${it.product_name} (${angka(it.qty)} ${it.unit_name})`).join(", ")}
                  </td>
                  <td className="td text-ink-soft">{rt.reason}</td>
                  <td className="td num text-right text-pandan-700">{rt.credit_applied > 0 ? rupiah(rt.credit_applied) : "—"}</td>
                  <td className="td num text-right text-cabai-600">
                    {rt.refund_amount > 0 ? `${rupiah(rt.refund_amount)} (${rt.refund_method ? METHOD[rt.refund_method] : ""})` : "—"}
                  </td>
                  <td className="td num text-right font-semibold">{rupiah(rt.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {retRows.length === 0 && <Empty title="Belum ada retur di rentang ini">Klik salah satu transaksi selesai lalu tekan Retur untuk memproses pengembalian barang.</Empty>}
        </div>
      )}

      {open && <SaleDetail id={open} onClose={() => setOpen(null)} onChanged={load} onEdit={onEdit} />}
      {openHeld && (
        <HeldDetail
          h={openHeld}
          onClose={() => setOpenHeld(null)}
          onResume={
            onResume &&
            (() => {
              setOpenHeld(null);
              onResume(openHeld.id);
            })
          }
          onDeleted={async () => {
            setOpenHeld(null);
            await load();
          }}
        />
      )}
    </div>
  );
}

function HeldDetail({ h, onClose, onResume, onDeleted }: { h: HeldCart; onClose: () => void; onResume?: () => void; onDeleted: () => Promise<void> }) {
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  return (
    <Modal
      title="Transaksi ditahan"
      onClose={onClose}
      footer={
        confirm ? (
          <>
            <span className="mr-auto self-center font-semibold">Buang transaksi ini? Belum ada stok/uang yang tercatat.</span>
            <button className="btn-ghost" onClick={() => setConfirm(false)}>Kembali</button>
            <button
              className="btn-danger"
              onClick={async () => {
                try {
                  await deleteHeld(h.id);
                  toast("ok", "Transaksi ditahan dibuang");
                  await onDeleted();
                } catch (e) {
                  toast("error", errText(e));
                }
              }}
            >
              Ya, buang
            </button>
          </>
        ) : (
          <>
            <button className="btn-ghost mr-auto text-cabai-500 hover:bg-cabai-50 hover:text-cabai-600" onClick={() => setConfirm(true)}>
              <Trash2 size={16} /> Buang…
            </button>
            {onResume && (
              <button className="btn-primary" autoFocus onClick={onResume}>
                <Undo2 size={16} /> Lanjutkan di kasir
              </button>
            )}
          </>
        )
      }
    >
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
        <Info k="Ditahan" v={`${fmtDateTime(h.created_at)} · ${h.cashier ?? "—"}`} />
        <Info k="Status" v="Ditahan (belum jadi transaksi)" />
        <Info k="Pelanggan" v={h.customer_name ?? "Pembeli umum"} />
        <Info k="Jenis" v={h.fulfillment === "kirim" ? "Kirim ke pelanggan" : "Di toko"} />
        <Info k="Barang" v={`${h.item_count} barang`} />
        <Info k="Total" v={rupiah(h.total)} />
        {h.note && <Info k="Keterangan" v={h.note} />}
      </dl>
      <p className="mt-4 text-sm text-ink-soft">Stok belum dipotong dan belum masuk laporan sampai transaksinya diselesaikan di kasir.</p>
    </Modal>
  );
}

function SaleDetail({ id, onClose, onChanged, onEdit }: { id: string; onClose: () => void; onChanged: () => Promise<void>; onEdit?: (saleId: string) => void }) {
  const toast = useToast();
  const { settings, shift, user } = useApp();
  const [data, setData] = useState<SaleDoc>();
  const [voiding, setVoiding] = useState(false);
  const [returning, setReturning] = useState(false);
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<"struk" | "faktur" | "sj">("struk");
  const [revisions, setRevisions] = useState<SaleRevision[]>([]);
  const [returnsList, setReturnsList] = useState<SaleReturnWithItems[]>([]);

  const reloadDetail = useCallback(async () => {
    const [d, rev, ret] = await Promise.all([getSale(id), saleRevisions(id), saleReturns(id)]);
    setData(d);
    if (d?.sale.fulfillment === "kirim") setPreview("faktur");
    setRevisions(rev);
    setReturnsList(ret);
  }, [id]);

  useEffect(() => {
    void reloadDetail();
  }, [reloadDetail]);

  if (!data) return null;
  const { sale } = data;
  const fail = (e: unknown) => toast("error", errText(e));
  const profit = sale.total - sale.cost_total;
  const canVoid = sale.status === "paid" && can("sale:void", user) && shift?.id === sale.shift_id && data.returns.length === 0;
  const canEdit = !!onEdit && sale.status === "paid" && can("sale:edit", user) && settings.allow_sale_edit === "1" && data.returns.length === 0;
  const canReturn = sale.status === "paid" && can("sale:return", user);

  return (
    <>
      <Modal
        title={sale.revision > 0 ? `${sale.invoice_no} · revisi ${sale.revision}` : sale.invoice_no}
        onClose={onClose}
        width="max-w-5xl"
        footer={
          voiding ? (
            <>
              <input className="input mr-auto max-w-sm" autoFocus placeholder="Alasan pembatalan" value={reason} onChange={(e) => setReason(e.target.value)} />
              <button className="btn-ghost" onClick={() => setVoiding(false)}>Kembali</button>
              <button
                className="btn-danger"
                onClick={async () => {
                  try {
                    await voidSale(id, reason);
                    toast("ok", "Transaksi dibatalkan, stok dikembalikan");
                    await onChanged();
                    onClose();
                  } catch (e) {
                    toast("error", errText(e));
                  }
                }}
              >
                Batalkan transaksi
              </button>
            </>
          ) : (
            <>
              {sale.status === "paid" && can("sale:void", user) && (
                <button
                  className="btn-ghost mr-auto text-cabai-500 hover:bg-cabai-50 hover:text-cabai-600"
                  disabled={!canVoid}
                  title={
                    data.returns.length > 0
                      ? "Nota yang sudah diretur tidak bisa dibatalkan"
                      : canVoid
                        ? ""
                        : "Hanya transaksi di shift yang sedang buka yang bisa dibatalkan. Gunakan Retur untuk transaksi lama."
                  }
                  onClick={() => setVoiding(true)}
                >
                  Batalkan…
                </button>
              )}
              {canReturn && (
                <button className="btn-outline" onClick={() => setReturning(true)}>
                  <RotateCcw size={16} /> Retur
                </button>
              )}
              {canEdit && (
                <button
                  className="btn-outline"
                  disabled={!shift}
                  title={shift ? "Buka nota ini di Kasir untuk diubah" : "Buka shift dulu untuk mengedit"}
                  onClick={() => {
                    onClose();
                    onEdit!(id);
                  }}
                >
                  <Pencil size={16} /> Edit
                </button>
              )}
              <button className="btn-outline" onClick={() => printReceipt(id).catch(fail)}>
                <Printer size={16} /> Struk
              </button>
              <button className="btn-outline" onClick={() => printInvoice(id).catch(fail)}>
                <FileText size={16} /> Faktur
              </button>
              <button className="btn-outline" onClick={() => printDeliveryNote(id).catch(fail)}>
                <Truck size={16} /> Surat jalan
              </button>
            </>
          )
        }
      >
        <div className="grid grid-cols-[260px_1fr] gap-6">
          <div>
            <dl className="grid gap-y-3">
              <Info k="Waktu" v={`${fmtDateTime(sale.created_at)} · ${sale.cashier ?? "—"}`} />
              <Info k="Pelanggan" v={sale.customer_name ?? "Pembeli umum"} />
              <Info k="Jenis" v={sale.fulfillment === "kirim" ? "Kirim ke pelanggan" : "Di toko"} />
              {sale.ship_address && <Info k="Alamat kirim" v={sale.ship_address} />}
              <Info k="Pembayaran" v={payLabel(sale)} />
              {sale.status === "paid" && sale.balance > 0 && (
                <Info k="Sisa piutang" v={`${rupiah(sale.balance)}${sale.due_date ? ` · jatuh tempo ${sale.due_date.split("-").reverse().join("/")}` : ""}`} />
              )}
              {(sale.returned_total ?? 0) > 0 && <Info k="Total diretur" v={rupiah(sale.returned_total ?? 0)} />}
              {sale.note && <Info k="Keterangan" v={sale.note} />}
              <Info k="HPP · Laba kotor" v={`${rupiah(sale.cost_total)} · ${rupiah(profit)}`} />
            </dl>
            {data.payments.filter((p) => p.kind === "checkout").length > 0 && (
              <div className="mt-4">
                <div className="text-xs font-semibold text-ink-mute">Split payment (saat nota)</div>
                <ul className="mt-1 text-sm">
                  {data.payments
                    .filter((p) => p.kind === "checkout")
                    .map((p) => (
                      <li key={p.id} className={`num flex justify-between ${p.status === "void" ? "text-ink-mute line-through" : ""}`}>
                        <span>{METHOD[p.method]}</span>
                        <span>{rupiah(p.amount)}</span>
                      </li>
                    ))}
                </ul>
              </div>
            )}
            {data.payments.filter((p) => p.kind !== "checkout").length > 0 && (
              <div className="mt-4">
                <div className="text-xs font-semibold text-ink-mute">Pembayaran piutang</div>
                <ul className="mt-1 text-sm">
                  {data.payments
                    .filter((p) => p.kind !== "checkout")
                    .map((p) => (
                      <li key={p.id} className={`num flex justify-between ${p.status === "void" ? "text-ink-mute line-through" : ""}`}>
                        <span>{fmtDateTime(p.created_at)} · {METHOD[p.method]}</span>
                        <span>{rupiah(p.amount)}</span>
                      </li>
                    ))}
                </ul>
              </div>
            )}
            {data.refunds.length > 0 && (
              <div className="mt-4">
                <div className="text-xs font-semibold text-ink-mute">Uang dikembalikan</div>
                <ul className="mt-1 text-sm">
                  {data.refunds.map((r) => (
                    <li key={r.id} className="num flex justify-between text-cabai-600">
                      <span>{fmtDateTime(r.created_at)} · {METHOD[r.method]}</span>
                      <span>−{rupiah(r.amount)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {returnsList.length > 0 && (
              <div className="mt-4">
                <div className="text-xs font-semibold text-ink-mute">Riwayat retur</div>
                <ul className="mt-1 grid gap-1.5 text-sm">
                  {returnsList.map((rt) => (
                    <li key={rt.id} className="rounded-lg bg-cabai-50/60 px-2.5 py-2">
                      <div className="num flex justify-between font-semibold text-cabai-600">
                        <span>{rt.return_no}</span>
                        <span>{rupiah(rt.total)}</span>
                      </div>
                      <div className="text-xs text-ink-soft">
                        {fmtDateTime(rt.created_at)} · {rt.cashier ?? "—"} · {rt.reason}
                      </div>
                      <ul className="mt-1 text-xs text-ink-soft">
                        {rt.items.map((it) => (
                          <li key={it.id}>
                            • {it.product_name} ({angka(it.qty)} {it.unit_name})
                          </li>
                        ))}
                      </ul>
                      {rt.credit_applied > 0 && <div className="num mt-0.5 text-xs text-pandan-700">Potong piutang {rupiah(rt.credit_applied)}</div>}
                      {rt.refund_amount > 0 && (
                        <div className="num text-xs text-cabai-600">
                          Uang kembali {rupiah(rt.refund_amount)} ({rt.refund_method ? METHOD[rt.refund_method] : ""})
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {revisions.length > 0 && (
              <div className="mt-4">
                <div className="text-xs font-semibold text-ink-mute">Riwayat revisi</div>
                <ul className="mt-1 grid gap-1.5 text-sm">
                  {revisions.map((r) => {
                    const before = JSON.parse(r.before_json) as { sale: { total: number } };
                    return (
                      <li key={r.id} className="rounded-lg bg-page px-2.5 py-1.5">
                        <div className="num font-semibold">
                          Revisi {r.revision} · {fmtDateTime(r.revised_at)} · {r.cashier ?? "—"}
                        </div>
                        <div className="text-ink-soft">{r.reason}</div>
                        <div className="num text-xs text-ink-mute">Total sebelumnya {rupiah(before.sale.total)}</div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {sale.status === "void" && (
              <p className="mt-4 rounded-lg bg-cabai-50 px-3 py-2 text-cabai-600">
                Dibatalkan {sale.voided_at ? fmtDateTime(sale.voided_at) : ""}: {sale.void_reason}
              </p>
            )}
          </div>
          <div className="min-w-0">
            <div className="mb-2 flex gap-1">
              {([["struk", "Struk"], ["faktur", "Faktur"], ["sj", "Surat jalan"]] as const).map(([k, l]) => (
                <button
                  key={k}
                  onClick={() => setPreview(k)}
                  className={`rounded-md px-2.5 py-1 text-sm font-semibold ${preview === k ? "bg-ink text-white" : "text-ink-soft hover:text-ink"}`}
                >
                  {l}
                </button>
              ))}
            </div>
            <div className="overflow-auto rounded-lg bg-page p-3 ring-1 ring-line">
              {preview === "struk" ? (
                <div className="mx-auto w-fit bg-white px-2">
                  <ReceiptView doc={data} settings={settings} />
                </div>
              ) : (
                // Pratinjau A4/A5 diperkecil; hasil cetak tetap ukuran asli.
                <div className="bg-white p-[6mm]" style={{ width: settings.invoice_paper === "A5" ? "190mm" : "186mm", zoom: 0.62 }}>
                  {preview === "faktur" ? <InvoiceView doc={data} settings={settings} /> : <DeliveryNoteView doc={data} settings={settings} />}
                </div>
              )}
            </div>
          </div>
        </div>
      </Modal>

      {returning && (
        <ReturnModal
          saleId={id}
          invoiceNo={sale.invoice_no}
          onClose={() => setReturning(false)}
          onDone={async () => {
            setReturning(false);
            await reloadDetail();
            await onChanged();
          }}
        />
      )}
    </>
  );
}

function ReturnModal({
  saleId,
  invoiceNo,
  onClose,
  onDone,
}: {
  saleId: string;
  invoiceNo: string;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const { shift } = useApp();
  const toast = useToast();
  const [items, setItems] = useState<ReturnableItem[]>([]);
  const [qtys, setQtys] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [refundMethod, setRefundMethod] = useState<PaymentMethod>("tunai");
  const [prev, setPrev] = useState<ReturnPreview | null>(null);
  const [prevErr, setPrevErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void returnableItems(saleId).then(setItems);
  }, [saleId]);

  const lines = items
    .map((a) => ({ saleItemId: a.item.id, qty: parseQty(qtys[a.item.id] ?? "") }))
    .filter((l) => l.qty > 0);

  useEffect(() => {
    if (lines.length === 0) {
      setPrev(null);
      setPrevErr("");
      return;
    }
    let cancelled = false;
    void previewReturn(saleId, lines)
      .then((p) => {
        if (!cancelled) {
          setPrev(p);
          setPrevErr("");
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setPrev(null);
          setPrevErr(errText(e));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [saleId, JSON.stringify(lines)]);

  const returnAll = () => {
    const next: Record<string, string> = {};
    for (const a of items) {
      if (a.remainingQty > 0) next[a.item.id] = String(a.remainingQty).replace(".", ",");
    }
    setQtys(next);
  };

  const allExhausted = items.length > 0 && items.every((a) => a.remainingQty <= 0);
  const needOpenShift = (prev?.refundAmount ?? 0) > 0 && refundMethod === "tunai" && !shift;

  const submit = async () => {
    setBusy(true);
    try {
      const r = await createReturn({ saleId, lines, reason, refundMethod });
      toast("ok", `Retur ${r.returnNo} dicatat · stok dikembalikan`);
      await onDone();
    } catch (e) {
      toast("error", errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Retur transaksi ${invoiceNo}`}
      onClose={onClose}
      width="max-w-3xl"
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>Batal</button>
          <button className="btn-primary" disabled={busy || !prev || !reason.trim() || needOpenShift} onClick={submit}>
            Proses retur
          </button>
        </>
      }
    >
      {allExhausted ? (
        <Empty title="Semua barang di nota ini sudah diretur" />
      ) : (
        <>
          <div className="mb-2 flex items-center justify-between">
            <p className="text-sm text-ink-soft">
              Isi jumlah barang yang dikembalikan. Stok akan otomatis bertambah di kartu stok.
            </p>
            <button className="btn-outline py-1 text-xs" onClick={returnAll}>
              Retur semua sisa
            </button>
          </div>
          <div className="overflow-hidden rounded-xl ring-1 ring-line">
            <table className="w-full">
              <thead className="bg-page">
                <tr>
                  <th className="th">Produk</th>
                  <th className="th text-right">Beli</th>
                  <th className="th text-right">Sudah retur</th>
                  <th className="th text-right">Sisa</th>
                  <th className="th w-36">Qty retur</th>
                </tr>
              </thead>
              <tbody>
                {items.map((a) => (
                  <tr key={a.item.id}>
                    <td className="td">
                      <div className="font-semibold">{a.item.product_name}</div>
                      <div className="num text-xs text-ink-mute">
                        {rupiah(Math.round(a.item.line_total / a.item.qty))} / {a.item.unit_name}
                      </div>
                    </td>
                    <td className="td num text-right text-ink-soft">{angka(a.item.qty)} {a.item.unit_name}</td>
                    <td className="td num text-right text-ink-mute">{a.returnedQty > 0 ? angka(a.returnedQty) : "—"}</td>
                    <td className="td num text-right font-semibold">{angka(a.remainingQty)}</td>
                    <td className="td py-1.5">
                      <input
                        className="input num py-1"
                        inputMode="decimal"
                        disabled={a.remainingQty <= 0}
                        placeholder="0"
                        value={qtys[a.item.id] ?? ""}
                        onChange={(e) => setQtys((x) => ({ ...x, [a.item.id]: e.target.value }))}
                        aria-label={`Qty retur ${a.item.product_name}`}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {prevErr && <p className="mt-3 rounded-lg bg-cabai-50 px-3 py-2 text-sm text-cabai-600">{prevErr}</p>}

          {prev && (
            <div className="mt-4 rounded-xl bg-page p-4 ring-1 ring-line">
              <div className="grid grid-cols-3 gap-3 text-sm">
                <div>
                  <div className="text-xs font-semibold text-ink-mute">Total nilai retur</div>
                  <div className="num mt-0.5 text-lg font-extrabold">{rupiah(prev.total)}</div>
                </div>
                <div>
                  <div className="text-xs font-semibold text-ink-mute">Koreksi piutang</div>
                  <div className="num mt-0.5 text-lg font-extrabold text-pandan-700">{rupiah(prev.creditApplied)}</div>
                  {prev.balanceBefore > 0 && (
                    <div className="num text-xs text-ink-mute">Sisa piutang jadi {rupiah(prev.balanceAfter)}</div>
                  )}
                </div>
                <div>
                  <div className="text-xs font-semibold text-ink-mute">Uang dikembalikan</div>
                  <div className="num mt-0.5 text-lg font-extrabold text-cabai-600">{rupiah(prev.refundAmount)}</div>
                </div>
              </div>

              {prev.refundAmount > 0 && (
                <div className="mt-3 border-t border-line pt-3">
                  <div className="label">Cara pengembalian uang</div>
                  <div className="grid max-w-sm grid-cols-3 gap-1.5">
                    {(["tunai", "qris", "transfer"] as PaymentMethod[]).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setRefundMethod(m)}
                        className={`rounded-lg py-1.5 text-sm font-semibold ring-1 ${refundMethod === m ? "bg-ink text-white ring-ink" : "bg-surface ring-line"}`}
                      >
                        {METHOD[m]}
                      </button>
                    ))}
                  </div>
                  {needOpenShift && (
                    <p className="mt-2 text-sm font-semibold text-cabai-500">
                      Buka shift dulu untuk mengembalikan uang tunai dari laci, atau pilih Transfer / QRIS.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="mt-4">
            <label className="label" htmlFor="ret-reason">Alasan retur</label>
            <input
              id="ret-reason"
              className="input"
              placeholder="mis. kemasan bocor, salah kirim, pelanggan tukar barang"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
        </>
      )}
    </Modal>
  );
}

const Info = ({ k, v }: { k: string; v: string }) => (
  <div>
    <dt className="text-xs font-semibold text-ink-mute">{k}</dt>
    <dd className="num whitespace-pre-line font-semibold">{v}</dd>
  </div>
);
