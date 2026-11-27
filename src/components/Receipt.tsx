import { getSale, type SaleDoc } from "../services/sales";
import { getSettings, type Settings } from "../services/settings";
import { angka } from "../lib/format";
import type { SaleItem } from "../services/types";
import { fmtDateTime } from "../lib/time";
import { printNode } from "./print";

const rp = (n: number) => Math.round(n).toLocaleString("id-ID");
export const METHOD: Record<string, string> = { tunai: "Tunai", qris: "QRIS", transfer: "Transfer" };
const fmtDate = (ymd: string) => ymd.split("-").reverse().join("/");

/** Struk kecil untuk pembeli di toko (58mm / 80mm). Dipakai juga sebagai pratinjau di layar. */
export function ReceiptView({ doc, settings }: { doc: Pick<SaleDoc, "sale" | "items" | "payments" | "refunds">; settings: Settings }) {
  const { sale, items, payments } = doc;
  const wide = settings.receipt_width === "80";
  const checkoutPays = payments.filter((p) => p.status === "ok" && p.kind === "checkout");
  const later = payments.filter((p) => p.status === "ok" && p.kind !== "checkout").reduce((s, p) => s + p.amount, 0);
  const splitChange = checkoutPays.reduce((s, p) => s + Math.max(0, (p.tendered ?? p.amount) - p.amount), 0);
  const refunded = doc.refunds.reduce((s, r) => s + r.amount, 0);
  return (
    <div
      style={{
        width: wide ? "72mm" : "48mm",
        padding: wide ? "2mm 4mm" : "2mm 0",
        boxSizing: "content-box",
        fontFamily: "ui-monospace, Menlo, Consolas, monospace",
        fontSize: wide ? "11px" : "10px",
        lineHeight: 1.35,
        color: "#000",
      }}
    >
      <div style={{ textAlign: "center" }}>
        <div style={{ fontWeight: 800, fontSize: wide ? "14px" : "13px" }}>{settings.store_name}</div>
        {/* Alamat boleh berbaris-baris sesuai Enter di Pengaturan. */}
        {settings.store_address && <div style={{ whiteSpace: "pre-line" }}>{settings.store_address}</div>}
        {settings.store_phone && <div>{settings.store_phone}</div>}
      </div>
      <Hr />
      <div>
        {sale.invoice_no}
        {sale.revision > 0 && ` (revisi ${sale.revision})`}
      </div>
      <div>
        {fmtDateTime(sale.created_at)} · {sale.cashier}
      </div>
      {sale.customer_name && <div>Pelanggan: {sale.customer_name}</div>}
      {sale.fulfillment === "kirim" && <div>Dikirim ke alamat pelanggan</div>}
      {sale.status === "void" && <div style={{ fontWeight: 800 }}>*** DIBATALKAN ***</div>}
      <Hr />
      {items.map((it) => (
        <div key={it.id} style={{ marginBottom: "1.5mm" }}>
          <div>{it.product_name}</div>
          <Row l={`${angka(it.qty, 3)} ${it.unit_name} x ${rp(it.unit_price)}`} r={rp(it.line_total + it.discount)} />
          {it.discount > 0 && <Row l={`  Diskon ${discLabel(it)}`} r={`-${rp(it.discount)}`} />}
        </div>
      ))}
      <Hr />
      <Row l="Subtotal" r={rp(sale.subtotal)} />
      {sale.discount > 0 && <Row l="Diskon nota" r={`-${rp(sale.discount)}`} />}
      <Row l="TOTAL" r={rp(sale.total)} bold />
      {checkoutPays.length > 0 ? (
        <>
          {checkoutPays.map((p) => (
            <Row key={p.id} l={METHOD[p.method] ?? p.method} r={rp(p.tendered ?? p.amount)} />
          ))}
          {splitChange > 0 && <Row l="Kembali" r={rp(splitChange)} />}
        </>
      ) : (
        <>
          {sale.paid > 0 && <Row l={METHOD[sale.payment_method]} r={rp(sale.paid)} />}
          {sale.change_amount > 0 && <Row l="Kembali" r={rp(sale.change_amount)} />}
        </>
      )}
      {later > 0 && <Row l="Pembayaran berikutnya" r={rp(later)} />}
      {refunded > 0 && <Row l="Dikembalikan" r={`-${rp(refunded)}`} />}
      {sale.balance > 0 && sale.status === "paid" && (
        <>
          <Row l="SISA (TEMPO)" r={rp(sale.balance)} bold />
          {sale.due_date && <div>Jatuh tempo {fmtDate(sale.due_date)}</div>}
        </>
      )}
      {sale.note && <div style={{ marginTop: "1.5mm", whiteSpace: "pre-wrap" }}>Ket: {sale.note}</div>}
      <Hr />
      <div style={{ textAlign: "center", whiteSpace: "pre-wrap" }}>{settings.receipt_footer}</div>
    </div>
  );
}

/** "10% @1.000": persen dan potongan per satuan (potongan baris = per satuan × qty). */
export function discLabel(it: Pick<SaleItem, "discount" | "discount_pct" | "qty">) {
  return `${angka(it.discount_pct)}% @${rp(it.qty ? it.discount / it.qty : it.discount)}`;
}

const Hr = () => <div style={{ borderTop: "1px dashed #000", margin: "1.5mm 0" }} />;
const Row = ({ l, r, bold }: { l: string; r: string; bold?: boolean }) => (
  <div style={{ display: "flex", justifyContent: "space-between", gap: "2mm", fontWeight: bold ? 800 : 400 }}>
    <span>{l}</span>
    <span style={{ whiteSpace: "nowrap" }}>{r}</span>
  </div>
);

export async function printReceipt(saleId: string) {
  const [doc, settings] = await Promise.all([getSale(saleId), getSettings()]);
  if (!doc) throw new Error("Transaksi tidak ditemukan");
  await printNode(<ReceiptView doc={doc} settings={settings} />, settings.receipt_width === "80" ? "80" : "58");
}
