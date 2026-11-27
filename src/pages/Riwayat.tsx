import { useCallback, useEffect, useState } from "react";
import { FileText, Pencil, Printer, Search, Trash2, Truck, Undo2 } from "lucide-react";
import { useApp } from "../components/app-state";
import { Empty, Modal, PageHeader, errText, useToast } from "../components/ui";
import { METHOD, ReceiptView, printReceipt } from "../components/Receipt";
import { DeliveryNoteView, InvoiceView, printDeliveryNote, printInvoice } from "../components/SalesDocs";
import { getSale, listSales, voidSale, type SaleDoc, type SaleWithBalance } from "../services/sales";
import { saleRevisions } from "../services/revisions";
import { deleteHeld, listHeld, type HeldCart } from "../services/held";
import type { SaleRevision } from "../services/types";
import { rupiah } from "../lib/format";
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
  const [from, setFrom] = useState(todayLocal());
  const [to, setTo] = useState(todayLocal());
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"" | "paid" | "unpaid" | "held" | "void">("");
  const [rows, setRows] = useState<Row[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [openHeld, setOpenHeld] = useState<HeldCart | null>(null);

  const load = useCallback(async () => {
    const sales = status === "held" ? [] : await listSales({ from, to, search: q, status });
    const held = status === "" || status === "held" ? await listHeld({ from, to, search: q }) : [];
    setRows(
      [
        ...sales.map((s): Row => ({ kind: "sale", at: s.created_at, s })),
        ...held.map((h): Row => ({ kind: "held", at: h.created_at, h })),
      ].sort((a, b) => b.at.localeCompare(a.at)),
    );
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
        sub={`${paid.length} transaksi · ${rupiah(paid.reduce((s, r) => s + r.total, 0))}${heldCount ? ` · ${heldCount} ditahan` : ""}`}
      />
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <div>
          <label className="label" htmlFor="r-from">Dari</label>
          <input id="r-from" type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="r-to">Sampai</label>
          <input id="r-to" type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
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
        <div className="relative w-80">
          <Search size={16} className="pointer-events-none absolute left-3 top-[34px] text-ink-mute" />
          <label className="label" htmlFor="r-q">Cari</label>
          <input id="r-q" className="input pl-9" placeholder="No. nota, pelanggan, atau keterangan" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>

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
  const { settings, shift } = useApp();
  const [data, setData] = useState<SaleDoc>();
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<"struk" | "faktur" | "sj">("struk");
  const [revisions, setRevisions] = useState<SaleRevision[]>([]);
  useEffect(() => {
    void getSale(id).then((d) => {
      setData(d);
      if (d?.sale.fulfillment === "kirim") setPreview("faktur");
    });
    void saleRevisions(id).then(setRevisions);
  }, [id]);
  if (!data) return null;
  const { sale } = data;
  const fail = (e: unknown) => toast("error", errText(e));
  const profit = sale.total - sale.cost_total;
  const canVoid = sale.status === "paid" && shift?.id === sale.shift_id;
  // Nanti dibatasi per role (Sprint 3); sekarang diatur lewat Pengaturan.
  const canEdit = !!onEdit && sale.status === "paid" && settings.allow_sale_edit === "1";

  return (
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
            {sale.status === "paid" && (
              <button
                className="btn-ghost mr-auto text-cabai-500 hover:bg-cabai-50 hover:text-cabai-600"
                disabled={!canVoid}
                title={canVoid ? "" : "Hanya transaksi di shift yang sedang buka yang bisa dibatalkan"}
                onClick={() => setVoiding(true)}
              >
                Batalkan…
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
  );
}

const Info = ({ k, v }: { k: string; v: string }) => (
  <div>
    <dt className="text-xs font-semibold text-ink-mute">{k}</dt>
    <dd className="num whitespace-pre-line font-semibold">{v}</dd>
  </div>
);
