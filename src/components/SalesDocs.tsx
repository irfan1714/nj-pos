import type { CSSProperties, ReactNode } from "react";
import { getSale, type SaleDoc } from "../services/sales";
import { getSettings, type Settings } from "../services/settings";
import { angka, terbilang } from "../lib/format";
import { printNode } from "./print";
import { discLabel } from "./Receipt";

/**
 * Dokumen A4 / A5 untuk pesanan grosir & pengiriman:
 *  - Faktur penjualan (ada harga, bisa dicetak "ASLI" + "SALINAN" sekaligus),
 *  - Surat jalan (tanpa harga, untuk sopir & tanda terima barang).
 * Gaya inline + satu blok <style> supaya hasil cetak sama dengan pratinjau.
 */

const rp = (n: number) => Math.round(n).toLocaleString("id-ID");
const tgl = (s: string) => s.slice(0, 10).split("-").reverse().join("/");
export const deliveryNo = (invoiceNo: string) => "SJ-" + invoiceNo.split("-").slice(1).join("-");

export const DOC_CSS = `
.doc { color:#000; font-family: Arial, Helvetica, sans-serif; font-size: 10.5pt; line-height: 1.35; }
.doc.a5 { font-size: 9pt; }
.doc table { width:100%; border-collapse: collapse; }
.doc .items th { text-align:left; font-size: .85em; text-transform: uppercase; letter-spacing:.03em; border-top:1.5px solid #000; border-bottom:1px solid #000; padding: 1.2mm 1.5mm; }
.doc .items td { padding: 1mm 1.5mm; border-bottom: .5px solid #bbb; vertical-align: top; }
.doc .r { text-align:right; white-space:nowrap; }
.doc .c { text-align:center; }
.doc .muted { color:#444; }
.doc .pre { white-space: pre-line; }
.doc .box { border:1px solid #000; padding: 1.5mm 2.5mm; }
.doc .sign { display:flex; justify-content:space-around; gap: 10mm; margin-top: 6mm; text-align:center; }
.doc .sign > div { flex: 1; }
.doc .sign .line { margin-top: 16mm; border-top: 1px solid #000; padding-top: 1mm; }
.doc.a5 .sign .line { margin-top: 11mm; }
.doc + .doc { break-before: page; }
`;

export function DocHeader({ settings, title, children }: { settings: Settings; title: string; children: ReactNode }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: "8mm", borderBottom: "2px solid #000", paddingBottom: "2mm" }}>
      <div style={{ maxWidth: "60%" }}>
        <div style={{ fontSize: "1.6em", fontWeight: 800, letterSpacing: ".02em" }}>{settings.store_name}</div>
        {settings.store_address && <div className="pre">{settings.store_address}</div>}
        {settings.store_phone && <div>Telp/WA {settings.store_phone}</div>}
      </div>
      <div style={{ textAlign: "right" }}>
        <div style={{ fontSize: "1.35em", fontWeight: 800, letterSpacing: ".06em" }}>{title}</div>
        {children}
      </div>
    </div>
  );
}

const KV = ({ k, v, style }: { k: string; v: ReactNode; style?: CSSProperties }) => (
  <div style={{ display: "flex", justifyContent: "flex-end", gap: "2mm", ...style }}>
    <span className="muted">{k}</span>
    <b>{v}</b>
  </div>
);

function Party({ label, name, address, phone }: { label: string; name: string; address?: string | null; phone?: string | null }) {
  return (
    <div style={{ flex: 1 }}>
      <div className="muted" style={{ fontSize: ".85em" }}>{label}</div>
      <div style={{ fontWeight: 700 }}>{name}</div>
      {address && <div className="pre">{address}</div>}
      {phone && <div>{phone}</div>}
    </div>
  );
}

function Sign({ labels }: { labels: string[] }) {
  return (
    <div className="sign">
      {labels.map((l) => (
        <div key={l}>
          <div>{l}</div>
          <div className="line">(.................................)</div>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Faktur

export function InvoiceView({ doc, settings, copy }: { doc: SaleDoc; settings: Settings; copy?: string }) {
  const { sale, items, payments, customer } = doc;
  const paidTotal =
    sale.paid - sale.change_amount + payments.filter((p) => p.status === "ok").reduce((s, p) => s + p.amount, 0) - doc.refunds.reduce((s, r) => s + r.amount, 0);
  const a5 = settings.invoice_paper === "A5";
  const anyDisc = items.some((it) => it.discount > 0);
  return (
    <div className={`doc ${a5 ? "a5" : ""}`}>
      <style>{DOC_CSS}</style>
      <DocHeader settings={settings} title="FAKTUR PENJUALAN">
        <KV k="No." v={sale.revision > 0 ? `${sale.invoice_no} (Rev. ${sale.revision})` : sale.invoice_no} />
        <KV k="Tanggal" v={tgl(sale.created_at)} />
        {sale.balance > 0 && <KV k="Jatuh tempo" v={sale.due_date ? tgl(sale.due_date) : "Pesanan berikutnya"} />}
        {copy && <div style={{ marginTop: "1mm", display: "inline-block", border: "1.5px solid #000", padding: "0 2mm", fontWeight: 800, letterSpacing: ".1em" }}>{copy}</div>}
      </DocHeader>

      <div style={{ display: "flex", gap: "8mm", margin: "3mm 0" }}>
        <Party label="Kepada Yth." name={sale.customer_name ?? "Pembeli umum"} address={customer?.address} phone={customer?.phone} />
        {sale.fulfillment === "kirim" && sale.ship_address && sale.ship_address !== customer?.address && (
          <Party label="Dikirim ke" name={sale.customer_name ?? ""} address={sale.ship_address} />
        )}
        {sale.status === "void" && <div style={{ fontWeight: 800, fontSize: "1.3em", alignSelf: "center" }}>DIBATALKAN</div>}
      </div>

      <table className="items">
        <thead>
          <tr>
            <th className="c" style={{ width: "8mm" }}>No</th>
            <th>Nama barang</th>
            <th className="r">Qty</th>
            <th>Satuan</th>
            <th className="r">Harga</th>
            {anyDisc && <th className="r">Diskon</th>}
            <th className="r">Jumlah</th>
          </tr>
        </thead>
        <tbody>
          {items.map((it, i) => (
            <tr key={it.id}>
              <td className="c">{i + 1}</td>
              <td>{it.product_name}</td>
              <td className="r">{angka(it.qty, 3)}</td>
              <td>{it.unit_name}</td>
              <td className="r">{rp(it.unit_price)}</td>
              {anyDisc && (
                <td className="r">
                  {it.discount > 0 ? discLabel(it) : ""}
                </td>
              )}
              <td className="r">{rp(it.line_total)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div style={{ display: "flex", gap: "8mm", marginTop: "2mm", alignItems: "flex-start" }}>
        <div style={{ flex: 1 }}>
          <div className="box" style={{ fontStyle: "italic" }}>
            <span className="muted" style={{ fontStyle: "normal" }}>Terbilang: </span>
            {terbilang(sale.total)}
          </div>
          {settings.invoice_bank && (
            <div style={{ marginTop: "2mm" }}>
              <div className="muted" style={{ fontSize: ".85em" }}>Pembayaran transfer ke</div>
              <div className="pre" style={{ fontWeight: 700 }}>{settings.invoice_bank}</div>
            </div>
          )}
          {sale.note && <div style={{ marginTop: "2mm" }}>Catatan: {sale.note}</div>}
        </div>
        <table style={{ width: "62mm" }}>
          <tbody>
            <SumRow k="Subtotal" v={rp(sale.subtotal)} />
            {sale.discount > 0 && <SumRow k="Diskon" v={`-${rp(sale.discount)}`} />}
            <SumRow k="TOTAL" v={rp(sale.total)} strong />
            <SumRow k="Sudah dibayar" v={rp(paidTotal)} />
            <SumRow k="Sisa tagihan" v={rp(Math.max(0, sale.balance))} strong />
          </tbody>
        </table>
      </div>

      <Sign labels={["Penerima", "Hormat kami"]} />
      {settings.invoice_note && <div className="muted pre" style={{ marginTop: "4mm", fontSize: ".85em" }}>{settings.invoice_note}</div>}
    </div>
  );
}

const SumRow = ({ k, v, strong }: { k: string; v: string; strong?: boolean }) => (
  <tr style={strong ? { fontWeight: 800, borderTop: "1px solid #000" } : undefined}>
    <td style={{ padding: ".6mm 0" }}>{k}</td>
    <td className="r" style={{ padding: ".6mm 0" }}>{v}</td>
  </tr>
);

// ---------------------------------------------------------------- Surat jalan

export function DeliveryNoteView({ doc, settings }: { doc: SaleDoc; settings: Settings }) {
  const { sale, items, customer } = doc;
  const a5 = settings.invoice_paper === "A5";
  return (
    <div className={`doc ${a5 ? "a5" : ""}`}>
      <style>{DOC_CSS}</style>
      <DocHeader settings={settings} title="SURAT JALAN">
        <KV k="No." v={deliveryNo(sale.invoice_no)} />
        <KV k="Tanggal" v={tgl(sale.created_at)} />
        <KV k="Ref. faktur" v={sale.invoice_no} />
      </DocHeader>

      <div style={{ display: "flex", gap: "8mm", margin: "3mm 0" }}>
        <Party label="Kirim kepada" name={sale.customer_name ?? "-"} address={sale.ship_address ?? customer?.address} phone={customer?.phone} />
        <div style={{ flex: 1 }}>
          <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "2mm 3mm", marginTop: "4mm" }}>
            <span className="muted">Sopir</span>
            {sale.driver_name ? (
              <span style={{ borderBottom: "1px dotted #000", fontWeight: 700 }}>{sale.driver_name}</span>
            ) : (
              <span style={{ borderBottom: "1px dotted #000" }} />
            )}
            <span className="muted">No. kendaraan</span>
            {sale.vehicle_no ? (
              <span style={{ borderBottom: "1px dotted #000", fontWeight: 700 }}>{sale.vehicle_no}</span>
            ) : (
              <span style={{ borderBottom: "1px dotted #000" }} />
            )}
          </div>
        </div>
      </div>

      <table className="items">
        <thead>
          <tr>
            <th className="c" style={{ width: "8mm" }}>No</th>
            <th>Nama barang</th>
            <th className="r">Qty</th>
            <th>Satuan</th>
            <th style={{ width: "40%" }}>Keterangan</th>
          </tr>
        </thead>
        <tbody>
          {items.map((it, i) => (
            <tr key={it.id}>
              <td className="c">{i + 1}</td>
              <td>{it.product_name}</td>
              <td className="r">{angka(it.qty, 3)}</td>
              <td>{it.unit_name}</td>
              <td />
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ marginTop: "2mm" }}>
        {items.length} jenis barang. Barang sudah diterima dalam keadaan baik dan jumlah sesuai.
      </div>

      <Sign labels={["Penerima", "Sopir", "Hormat kami"]} />
    </div>
  );
}

// ---------------------------------------------------------------- cetak

async function load(saleId: string) {
  const [doc, settings] = await Promise.all([getSale(saleId), getSettings()]);
  if (!doc) throw new Error("Transaksi tidak ditemukan");
  return { doc, settings, paper: settings.invoice_paper === "A5" ? ("A5" as const) : ("A4" as const) };
}

/** Cetak faktur. Default dua lembar: ASLI (untuk pembeli) dan SALINAN (arsip / tanda terima). */
export async function printInvoice(saleId: string, copies: string[] = ["ASLI", "SALINAN"]) {
  const { doc, settings, paper } = await load(saleId);
  await printNode(
    <>
      {(copies.length ? copies : [""]).map((c) => (
        <InvoiceView key={c} doc={doc} settings={settings} copy={c || undefined} />
      ))}
    </>,
    paper,
  );
}

export async function printDeliveryNote(saleId: string) {
  const { doc, settings, paper } = await load(saleId);
  await printNode(<DeliveryNoteView doc={doc} settings={settings} />, paper);
}
