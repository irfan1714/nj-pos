import { useEffect, useMemo, useState } from "react";
import { Printer } from "lucide-react";
import { Empty, PageHeader, Stat, errText, useToast } from "../components/ui";
import { printReceivables, printSalesReport } from "../components/ReportPrint";
import { salesReport, totalReceivable } from "../services/reports";
import { receivablesSummary, type ReceivableRow } from "../services/receivables";
import { supplierPayablesSummary, totalSupplierPayable, type SupplierPayableRow } from "../services/purchasing";
import { rupiah } from "../lib/format";
import { addDays, todayLocal } from "../lib/time";

type Report = Awaited<ReturnType<typeof salesReport>>;

const presets = () => {
  const t = todayLocal();
  return [
    { label: "Hari ini", from: t, to: t },
    { label: "7 hari", from: addDays(t, -6), to: t },
    { label: "30 hari", from: addDays(t, -29), to: t },
    { label: "Bulan ini", from: t.slice(0, 8) + "01", to: t },
  ];
};

export default function Laporan() {
  const toast = useToast();
  const [range, setRange] = useState(() => presets()[1]);
  const [custom, setCustom] = useState(false);
  const [r, setR] = useState<Report>();
  const [receivable, setReceivable] = useState(0);
  const [debts, setDebts] = useState<ReceivableRow[]>([]);
  const [payable, setPayable] = useState(0);
  const [supDebts, setSupDebts] = useState<SupplierPayableRow[]>([]);
  useEffect(() => {
    void salesReport(range.from, range.to).then(setR);
  }, [range]);
  useEffect(() => {
    void totalReceivable().then(setReceivable);
    void receivablesSummary().then(setDebts);
    void totalSupplierPayable().then(setPayable);
    void supplierPayablesSummary().then(setSupDebts);
  }, []);

  const days = useMemo(() => {
    if (!r) return [];
    const out: { day: string; omzet: number; laba: number }[] = [];
    for (let d = range.from; d <= range.to && out.length < 62; d = addDays(d, 1)) {
      const row = r.daily.find((x) => x.day === d);
      out.push({ day: d, omzet: row?.omzet ?? 0, laba: (row?.omzet ?? 0) - (row?.hpp ?? 0) });
    }
    return out;
  }, [r, range]);
  const max = Math.max(1, ...days.map((d) => d.omzet));

  if (!r) return null;
  const t = r.totals;
  const margin = t.omzet ? (t.laba / t.omzet) * 100 : 0;

  return (
    <div className="p-6">
      <PageHeader title="Laporan penjualan" sub="Laba kotor = omzet − HPP (modal rata-rata barang yang terjual).">
        <div className="flex rounded-lg bg-surface p-1 ring-1 ring-line">
          {presets().map((p) => (
            <button
              key={p.label}
              onClick={() => { setRange(p); setCustom(false); }}
              className={`rounded-md px-3 py-1.5 text-sm font-semibold ${!custom && range.label === p.label ? "bg-ink text-white" : "text-ink-soft hover:text-ink"}`}
            >
              {p.label}
            </button>
          ))}
          <button
            onClick={() => setCustom(true)}
            className={`rounded-md px-3 py-1.5 text-sm font-semibold ${custom ? "bg-ink text-white" : "text-ink-soft hover:text-ink"}`}
          >
            Pilih tanggal
          </button>
        </div>
        {custom && (
          <div className="flex items-center gap-1.5">
            <input type="date" className="input w-40 py-1.5" aria-label="Dari" value={range.from} onChange={(e) => e.target.value && setRange({ label: "custom", from: e.target.value, to: range.to < e.target.value ? e.target.value : range.to })} />
            <span className="text-ink-mute">–</span>
            <input type="date" className="input w-40 py-1.5" aria-label="Sampai" value={range.to} min={range.from} onChange={(e) => e.target.value && setRange({ label: "custom", from: range.from, to: e.target.value })} />
          </div>
        )}
        <button className="btn-primary" onClick={() => printSalesReport(range.from, range.to, receivable).catch((e) => toast("error", errText(e)))}>
          <Printer size={16} /> Cetak laporan
        </button>
      </PageHeader>

      <div className="grid grid-cols-6 gap-3">
        <Stat label="Omzet" value={rupiah(t.omzet)} />
        <Stat label="Laba kotor" value={rupiah(t.laba)} tone="good" />
        <Stat label="Margin" value={`${margin.toFixed(1)}%`} />
        <Stat label="Transaksi" value={t.n.toLocaleString("id-ID")} />
        <Stat label="Rata-rata per nota" value={rupiah(t.n ? t.omzet / t.n : 0)} />
        <Stat label="Piutang berjalan" value={rupiah(receivable)} tone={receivable ? "bad" : undefined} />
      </div>

      {t.n === 0 ? (
        <div className="panel mt-5">
          <Empty title="Belum ada penjualan di rentang ini" />
        </div>
      ) : (
        <>
          <div className="panel mt-5 p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-bold">Omzet harian</h2>
              <div className="flex gap-4 text-xs text-ink-soft">
                <span className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm bg-pandan-100" /> Omzet</span>
                <span className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm bg-pandan-600" /> Laba kotor</span>
              </div>
            </div>
            <div className="flex h-48 items-end gap-1">
              {days.map((d) => (
                <div key={d.day} className="group relative flex h-full flex-1 flex-col justify-end" title={`${d.day}: ${rupiah(d.omzet)} (laba ${rupiah(d.laba)})`}>
                  <div className="relative w-full rounded-t bg-pandan-100" style={{ height: `${(d.omzet / max) * 100}%` }}>
                    <div className="absolute bottom-0 w-full rounded-t bg-pandan-600" style={{ height: d.omzet ? `${(d.laba / d.omzet) * 100}%` : 0 }} />
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-1.5 flex gap-1 text-[10px] text-ink-mute">
              {days.map((d, i) => (
                <div key={d.day} className="num flex-1 text-center">
                  {days.length <= 14 || i % Math.ceil(days.length / 10) === 0 ? d.day.slice(8) : ""}
                </div>
              ))}
            </div>
          </div>

          <div className="mt-5 grid grid-cols-[1fr_320px] gap-5">
            <div className="panel overflow-hidden">
              <div className="border-b border-line px-4 py-3 font-bold">Produk terlaris</div>
              <table className="w-full">
                <thead className="bg-page">
                  <tr>
                    <th className="th">Produk</th>
                    <th className="th text-right">Terjual</th>
                    <th className="th text-right">Omzet</th>
                    <th className="th text-right">Laba kotor</th>
                  </tr>
                </thead>
                <tbody>
                  {r.topProducts.map((p) => (
                    <tr key={p.product_id}>
                      <td className="td font-semibold">{p.name}</td>
                      <td className="td num text-right text-ink-soft">
                        {p.base_unit === "gram"
                          ? `${(p.qty_base / 1000).toLocaleString("id-ID", { maximumFractionDigits: 1 })} kg`
                          : `${p.qty_base.toLocaleString("id-ID")} ${p.base_unit}`}
                      </td>
                      <td className="td num text-right">{rupiah(p.omzet)}</td>
                      <td className="td num text-right text-pandan-700">{rupiah(p.omzet - p.hpp)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-col gap-5">
              <Split title="Pembeli umum vs pelanggan" rows={r.byChannel.map((c) => ({ label: c.channel === "grosir" ? "Pelanggan" : "Umum", n: c.n, v: c.omzet, tone: c.channel === "grosir" ? "bg-kunyit-500" : "bg-pandan-600" }))} />
              <Split title="Di toko vs kirim" rows={r.byFulfillment.map((c) => ({ label: c.fulfillment === "kirim" ? "Kirim" : "Di toko", n: c.n, v: c.omzet, tone: "bg-ink-soft" }))} />
              <Split title="Uang masuk per metode" rows={r.byMethod.map((m) => ({ label: m.payment_method === "tunai" ? "Tunai" : m.payment_method === "qris" ? "QRIS" : "Transfer", n: m.n, v: m.omzet, tone: "bg-ink-soft" }))} />
              {(t.discount > 0 || t.voids > 0 || t.credit > 0 || t.returnsCount > 0) && (
                <div className="panel px-4 py-3 text-ink-soft">
                  {t.credit > 0 && <div>Omzet belum dibayar (tempo) {rupiah(t.credit)}</div>}
                  {t.returnsCount > 0 && <div>Retur {t.returnsCount} kali · total {rupiah(t.returnsTotal)} (sudah mengurangi omzet)</div>}
                  Diskon nota {rupiah(t.discount)} · {t.voids} transaksi dibatalkan
                </div>
              )}
            </div>
          </div>
        </>
      )}

      <div className="panel mt-5 overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="font-bold">Piutang per pelanggan</h2>
          <button className="btn-outline py-1.5" onClick={() => printReceivables().catch((e) => toast("error", errText(e)))}>
            <Printer size={15} /> Cetak
          </button>
        </div>
        {debts.length === 0 ? (
          <Empty title="Tidak ada piutang berjalan" />
        ) : (
          <table className="w-full">
            <thead className="bg-page">
              <tr>
                <th className="th">Pelanggan</th>
                <th className="th text-right">Nota</th>
                <th className="th">Nota terlama</th>
                <th className="th">Jatuh tempo terdekat</th>
                <th className="th text-right">Sisa piutang</th>
              </tr>
            </thead>
            <tbody>
              {debts.map((d) => (
                <tr key={d.customer_id}>
                  <td className="td font-semibold">{d.name}</td>
                  <td className="td num text-right">{d.invoices}</td>
                  <td className="td num text-ink-soft">{d.oldest.slice(0, 10).split("-").reverse().join("/")}</td>
                  <td className={`td num ${d.next_due && d.next_due < todayLocal() ? "font-semibold text-cabai-500" : "text-ink-soft"}`}>
                    {d.next_due ? d.next_due.split("-").reverse().join("/") : "—"}
                  </td>
                  <td className="td num text-right font-semibold text-kunyit-700">{rupiah(d.outstanding)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="panel mt-5 overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="font-bold">Hutang supplier</h2>
          <span className={`num text-sm font-bold ${payable ? "text-cabai-500" : "text-ink-mute"}`}>Total {rupiah(payable)}</span>
        </div>
        {supDebts.length === 0 ? (
          <Empty title="Tidak ada hutang supplier berjalan" />
        ) : (
          <table className="w-full">
            <thead className="bg-page">
              <tr>
                <th className="th">Supplier</th>
                <th className="th text-right">Penerimaan</th>
                <th className="th">Terlama</th>
                <th className="th">Jatuh tempo terdekat</th>
                <th className="th text-right">Sisa hutang</th>
              </tr>
            </thead>
            <tbody>
              {supDebts.map((d) => (
                <tr key={d.supplier_id}>
                  <td className="td font-semibold">{d.name}</td>
                  <td className="td num text-right">{d.receipts}</td>
                  <td className="td num text-ink-soft">{d.oldest.slice(0, 10).split("-").reverse().join("/")}</td>
                  <td className={`td num ${d.next_due && d.next_due < todayLocal() ? "font-semibold text-cabai-500" : "text-ink-soft"}`}>
                    {d.next_due ? d.next_due.split("-").reverse().join("/") : "—"}
                  </td>
                  <td className="td num text-right font-semibold text-cabai-500">{rupiah(d.outstanding)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function Split({ title, rows }: { title: string; rows: { label: string; n: number; v: number; tone: string }[] }) {
  const total = rows.reduce((s, r) => s + r.v, 0) || 1;
  return (
    <div className="panel p-4">
      <h2 className="mb-3 font-bold">{title}</h2>
      <ul className="grid gap-3">
        {rows.map((r) => (
          <li key={r.label}>
            <div className="flex justify-between text-sm">
              <span className="font-semibold">{r.label} <span className="font-normal text-ink-mute">({r.n})</span></span>
              <span className="num">{rupiah(r.v)}</span>
            </div>
            <div className="mt-1 h-2 rounded-full bg-page">
              <div className={`h-2 rounded-full ${r.tone}`} style={{ width: `${(r.v / total) * 100}%` }} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
