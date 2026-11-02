import { useCallback, useEffect, useState } from "react";
import { Printer, Search } from "lucide-react";
import { useApp } from "../components/app-state";
import { Empty, Modal, PageHeader, errText, useToast } from "../components/ui";
import { ReceiptView, printReceipt } from "../components/Receipt";
import { getSale, listSales, voidSale } from "../services/sales";
import type { Sale, SaleItem } from "../services/types";
import { rupiah } from "../lib/format";
import { fmtDateTime, todayLocal } from "../lib/time";

const METHOD: Record<string, string> = { tunai: "Tunai", qris: "QRIS", transfer: "Transfer" };

export default function Riwayat() {
  const [from, setFrom] = useState(todayLocal());
  const [to, setTo] = useState(todayLocal());
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"" | "paid" | "void">("");
  const [rows, setRows] = useState<(Sale & { item_count: number })[]>([]);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => setRows(await listSales({ from, to, search: q, status })), [from, to, q, status]);
  useEffect(() => {
    void load();
  }, [load]);

  const paid = rows.filter((r) => r.status === "paid");

  return (
    <div className="p-6">
      <PageHeader title="Riwayat transaksi" sub={`${paid.length} transaksi · ${rupiah(paid.reduce((s, r) => s + r.total, 0))}`} />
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
            <option value="paid">Lunas</option>
            <option value="void">Dibatalkan</option>
          </select>
        </div>
        <div className="relative w-64">
          <Search size={16} className="pointer-events-none absolute left-3 top-[34px] text-ink-mute" />
          <label className="label" htmlFor="r-q">Cari</label>
          <input id="r-q" className="input pl-9" placeholder="No. nota atau pelanggan" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>

      <div className="panel overflow-hidden">
        <table className="w-full">
          <thead className="bg-page">
            <tr>
              <th className="th">No. nota</th>
              <th className="th">Waktu</th>
              <th className="th">Jenis</th>
              <th className="th">Pembayaran</th>
              <th className="th text-right">Item</th>
              <th className="th text-right">Total</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="cursor-pointer hover:bg-page" onClick={() => setOpen(r.id)}>
                <td className="td num font-semibold">
                  {r.invoice_no}
                  {r.status === "void" && <span className="ml-2 rounded bg-cabai-50 px-1.5 py-0.5 text-xs text-cabai-500">dibatalkan</span>}
                </td>
                <td className="td num text-ink-soft">{fmtDateTime(r.created_at)}</td>
                <td className="td">
                  {r.channel === "grosir" ? (
                    <span className="text-kunyit-700">Grosir{r.customer_name ? ` · ${r.customer_name}` : ""}</span>
                  ) : (
                    "Eceran"
                  )}
                </td>
                <td className="td">{METHOD[r.payment_method]}</td>
                <td className="td num text-right">{r.item_count}</td>
                <td className={`td num text-right font-semibold ${r.status === "void" ? "text-ink-mute line-through" : ""}`}>{rupiah(r.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <Empty title="Tidak ada transaksi">Ubah rentang tanggal atau kata kunci pencarian.</Empty>}
      </div>

      {open && <SaleDetail id={open} onClose={() => setOpen(null)} onChanged={load} />}
    </div>
  );
}

function SaleDetail({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const { settings, shift } = useApp();
  const [data, setData] = useState<{ sale: Sale; items: SaleItem[] }>();
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  useEffect(() => {
    void getSale(id).then(setData);
  }, [id]);
  if (!data) return null;
  const { sale, items } = data;
  const profit = sale.total - sale.cost_total;
  const canVoid = sale.status === "paid" && shift?.id === sale.shift_id;

  return (
    <Modal
      title={sale.invoice_no}
      onClose={onClose}
      width="max-w-2xl"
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
            <button className="btn-primary" onClick={() => printReceipt(id).catch((e) => toast("error", errText(e)))}>
              <Printer size={16} /> Cetak ulang struk
            </button>
          </>
        )
      }
    >
      <div className="grid grid-cols-[1fr_auto] gap-6">
        <div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
            <Info k="Waktu" v={fmtDateTime(sale.created_at)} />
            <Info k="Kasir" v={sale.cashier ?? "—"} />
            <Info k="Jenis" v={sale.channel === "grosir" ? `Grosir${sale.customer_name ? ` · ${sale.customer_name}` : ""}` : "Eceran"} />
            <Info k="Pembayaran" v={METHOD[sale.payment_method]} />
            <Info k="HPP" v={rupiah(sale.cost_total)} />
            <Info k="Laba kotor" v={rupiah(profit)} />
          </dl>
          {sale.status === "void" && (
            <p className="mt-4 rounded-lg bg-cabai-50 px-3 py-2 text-cabai-600">
              Dibatalkan {sale.voided_at ? fmtDateTime(sale.voided_at) : ""}: {sale.void_reason}
            </p>
          )}
        </div>
        <div className="rounded-lg bg-page p-3 ring-1 ring-line">
          <div className="bg-white px-2">
            <ReceiptView sale={sale} items={items} settings={settings} />
          </div>
        </div>
      </div>
    </Modal>
  );
}

const Info = ({ k, v }: { k: string; v: string }) => (
  <div>
    <dt className="text-xs font-semibold text-ink-mute">{k}</dt>
    <dd className="num font-semibold">{v}</dd>
  </div>
);
