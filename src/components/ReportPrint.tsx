import { salesReport } from "../services/reports";
import { openInvoices, receivablesSummary, type OpenInvoice, type ReceivableRow } from "../services/receivables";
import { getCustomer } from "../services/customers";
import { getSettings, type Settings } from "../services/settings";
import type { Customer } from "../services/types";
import { nowLocal } from "../lib/time";
import { DOC_CSS, DocHeader } from "./SalesDocs";
import { printNode } from "./print";

/** Laporan versi cetak (A4 portrait). Datanya sama dengan yang tampil di layar. */

const rp = (n: number) => Math.round(n).toLocaleString("id-ID");
const tgl = (s: string) => s.slice(0, 10).split("-").reverse().join("/");
const METHOD: Record<string, string> = { tunai: "Tunai", qris: "QRIS", transfer: "Transfer" };
type Report = Awaited<ReturnType<typeof salesReport>>;

const Printed = () => <div className="muted" style={{ marginTop: "4mm", fontSize: ".8em" }}>Dicetak {nowLocal().slice(0, 16).replace(/(\d+)-(\d+)-(\d+)/, "$3/$2/$1")}</div>;
const H = ({ children }: { children: string }) => <h3 style={{ margin: "5mm 0 1.5mm", fontSize: "1.05em" }}>{children}</h3>;

export function SalesReportView({ r, from, to, settings, receivable }: { r: Report; from: string; to: string; settings: Settings; receivable: number }) {
  const t = r.totals;
  const margin = t.omzet ? (t.laba / t.omzet) * 100 : 0;
  const qty = (base: number, unit: string) =>
    unit === "gram" ? `${(base / 1000).toLocaleString("id-ID", { maximumFractionDigits: 1 })} kg` : `${base.toLocaleString("id-ID")} ${unit}`;
  return (
    <div className="doc">
      <style>{DOC_CSS}</style>
      <DocHeader settings={settings} title="LAPORAN PENJUALAN">
        <div>Periode {tgl(from)}{from !== to ? ` – ${tgl(to)}` : ""}</div>
      </DocHeader>

      <H>Ringkasan</H>
      <table className="items" style={{ width: "60%" }}>
        <tbody>
          {[
            ["Jumlah transaksi", t.n.toLocaleString("id-ID")],
            ["Omzet", rp(t.omzet)],
            ["HPP (modal)", rp(t.hpp)],
            ["Laba kotor", `${rp(t.laba)} (${margin.toFixed(1)}%)`],
            ["Diskon nota", rp(t.discount)],
            ["Omzet belum dibayar (piutang baru)", rp(t.credit)],
            ["Transaksi dibatalkan", String(t.voids)],
            ["Total piutang berjalan saat ini", rp(receivable)],
          ].map(([k, v]) => (
            <tr key={k}>
              <td>{k}</td>
              <td className="r"><b>{v}</b></td>
            </tr>
          ))}
        </tbody>
      </table>

      <H>Penjualan harian</H>
      <table className="items">
        <thead>
          <tr><th>Tanggal</th><th className="r">Nota</th><th className="r">Omzet</th><th className="r">HPP</th><th className="r">Laba kotor</th></tr>
        </thead>
        <tbody>
          {r.daily.map((d) => (
            <tr key={d.day}>
              <td>{tgl(d.day)}</td>
              <td className="r">{d.n}</td>
              <td className="r">{rp(d.omzet)}</td>
              <td className="r">{rp(d.hpp)}</td>
              <td className="r">{rp(d.omzet - d.hpp)}</td>
            </tr>
          ))}
          <tr style={{ fontWeight: 800 }}>
            <td>Total</td><td className="r">{t.n}</td><td className="r">{rp(t.omzet)}</td><td className="r">{rp(t.hpp)}</td><td className="r">{rp(t.laba)}</td>
          </tr>
        </tbody>
      </table>

      <div style={{ display: "flex", gap: "8mm" }}>
        <div style={{ flex: 1 }}>
          <H>Uang masuk per metode</H>
          <table className="items">
            <tbody>
              {r.byMethod.map((m) => (
                <tr key={m.payment_method}><td>{METHOD[m.payment_method]}</td><td className="r">{rp(m.omzet)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <div style={{ flex: 1 }}>
          <H>Di toko vs kirim</H>
          <table className="items">
            <tbody>
              {r.byFulfillment.map((m) => (
                <tr key={m.fulfillment}><td>{m.fulfillment === "kirim" ? "Kirim" : "Di toko"} ({m.n})</td><td className="r">{rp(m.omzet)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <H>Produk terlaris</H>
      <table className="items">
        <thead>
          <tr><th>Produk</th><th className="r">Terjual</th><th className="r">Omzet</th><th className="r">Laba kotor</th></tr>
        </thead>
        <tbody>
          {r.topProducts.map((p) => (
            <tr key={p.product_id}>
              <td>{p.name}</td><td className="r">{qty(p.qty_base, p.base_unit)}</td><td className="r">{rp(p.omzet)}</td><td className="r">{rp(p.omzet - p.hpp)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {r.topCustomers.length > 0 && (
        <>
          <H>Pelanggan teratas</H>
          <table className="items">
            <thead><tr><th>Pelanggan</th><th className="r">Nota</th><th className="r">Omzet</th></tr></thead>
            <tbody>
              {r.topCustomers.map((c) => (
                <tr key={c.customer_id}><td>{c.name}</td><td className="r">{c.n}</td><td className="r">{rp(c.omzet)}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <Printed />
    </div>
  );
}

export function ReceivablesView({ rows, settings }: { rows: ReceivableRow[]; settings: Settings }) {
  const total = rows.reduce((s, r) => s + r.outstanding, 0);
  return (
    <div className="doc">
      <style>{DOC_CSS}</style>
      <DocHeader settings={settings} title="LAPORAN PIUTANG">
        <div>Per {tgl(nowLocal())}</div>
      </DocHeader>
      <table className="items" style={{ marginTop: "4mm" }}>
        <thead>
          <tr><th>Pelanggan</th><th>Telp</th><th className="r">Nota</th><th>Nota terlama</th><th>Jatuh tempo terdekat</th><th className="r">Sisa piutang</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.customer_id}>
              <td>{r.name}</td><td>{r.phone ?? ""}</td><td className="r">{r.invoices}</td><td>{tgl(r.oldest)}</td>
              <td>{r.next_due ? tgl(r.next_due) : "-"}</td><td className="r">{rp(r.outstanding)}</td>
            </tr>
          ))}
          <tr style={{ fontWeight: 800 }}><td colSpan={5}>Total</td><td className="r">{rp(total)}</td></tr>
        </tbody>
      </table>
      <Printed />
    </div>
  );
}

/** Rekap tagihan satu pelanggan (dibawa sopir / dikirim ke pelanggan). */
export function StatementView({ customer, rows, settings }: { customer: Customer; rows: OpenInvoice[]; settings: Settings }) {
  const total = rows.reduce((s, r) => s + r.balance, 0);
  return (
    <div className="doc">
      <style>{DOC_CSS}</style>
      <DocHeader settings={settings} title="REKAP TAGIHAN">
        <div>Per {tgl(nowLocal())}</div>
      </DocHeader>
      <div style={{ margin: "3mm 0" }}>
        <div className="muted" style={{ fontSize: ".85em" }}>Kepada Yth.</div>
        <div style={{ fontWeight: 700 }}>{customer.name}</div>
        {customer.address && <div className="pre">{customer.address}</div>}
        {customer.phone && <div>{customer.phone}</div>}
      </div>
      <table className="items">
        <thead>
          <tr><th className="c">No</th><th>No. faktur</th><th>Tanggal</th><th>Jatuh tempo</th><th className="r">Total faktur</th><th className="r">Sisa</th></tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id}>
              <td className="c">{i + 1}</td><td>{r.invoice_no}</td><td>{tgl(r.created_at)}</td><td>{r.due_date ? tgl(r.due_date) : "-"}</td>
              <td className="r">{rp(r.total)}</td><td className="r">{rp(r.balance)}</td>
            </tr>
          ))}
          <tr style={{ fontWeight: 800 }}><td colSpan={5}>Total tagihan</td><td className="r">{rp(total)}</td></tr>
        </tbody>
      </table>
      {settings.invoice_bank && (
        <div style={{ marginTop: "3mm" }}>
          <div className="muted" style={{ fontSize: ".85em" }}>Pembayaran transfer ke</div>
          <div className="pre" style={{ fontWeight: 700 }}>{settings.invoice_bank}</div>
        </div>
      )}
      <div className="sign">
        <div><div>Penerima</div><div className="line">(.................................)</div></div>
        <div><div>Hormat kami</div><div className="line">(.................................)</div></div>
      </div>
    </div>
  );
}

export async function printSalesReport(from: string, to: string, receivable: number) {
  const [r, settings] = await Promise.all([salesReport(from, to), getSettings()]);
  await printNode(<SalesReportView r={r} from={from} to={to} settings={settings} receivable={receivable} />, "A4");
}

export async function printReceivables() {
  const [rows, settings] = await Promise.all([receivablesSummary(), getSettings()]);
  await printNode(<ReceivablesView rows={rows} settings={settings} />, "A4");
}

export async function printStatement(customerId: number) {
  const [customer, rows, settings] = await Promise.all([getCustomer(customerId), openInvoices(customerId), getSettings()]);
  if (!customer) throw new Error("Pelanggan tidak ditemukan");
  await printNode(<StatementView customer={customer} rows={rows} settings={settings} />, "A4");
}
