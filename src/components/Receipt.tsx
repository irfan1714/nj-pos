import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { getSale } from "../services/sales";
import { getSettings, type Settings } from "../services/settings";
import type { Sale, SaleItem } from "../services/types";
import { angka } from "../lib/format";
import { fmtDateTime } from "../lib/time";

const rp = (n: number) => Math.round(n).toLocaleString("id-ID");
const METHOD: Record<string, string> = { tunai: "Tunai", qris: "QRIS", transfer: "Transfer" };

/** Struk 58mm (lebar cetak ±48mm). Dipakai juga sebagai pratinjau di layar. */
export function ReceiptView({ sale, items, settings }: { sale: Sale; items: SaleItem[]; settings: Settings }) {
  return (
    <div style={{ width: "48mm", padding: "2mm 0", fontFamily: "ui-monospace, Menlo, Consolas, monospace", fontSize: "10px", lineHeight: 1.35, color: "#000" }}>
      <div style={{ textAlign: "center" }}>
        <div style={{ fontWeight: 800, fontSize: "13px" }}>{settings.store_name}</div>
        {settings.store_address && <div>{settings.store_address}</div>}
        {settings.store_phone && <div>{settings.store_phone}</div>}
      </div>
      <Hr />
      <div>{sale.invoice_no}</div>
      <div>
        {fmtDateTime(sale.created_at)} · {sale.cashier}
      </div>
      {sale.channel === "grosir" && <div>GROSIR{sale.customer_name ? `: ${sale.customer_name}` : ""}</div>}
      {sale.status === "void" && <div style={{ fontWeight: 800 }}>*** DIBATALKAN ***</div>}
      <Hr />
      {items.map((it) => (
        <div key={it.id} style={{ marginBottom: "1.5mm" }}>
          <div>{it.product_name}</div>
          <Row
            l={`${angka(it.qty, 3)} ${it.unit_name} x ${rp(it.unit_price)}`}
            r={rp(it.line_total)}
          />
        </div>
      ))}
      <Hr />
      <Row l="Subtotal" r={rp(sale.subtotal)} />
      {sale.discount > 0 && <Row l="Diskon" r={`-${rp(sale.discount)}`} />}
      <Row l="TOTAL" r={rp(sale.total)} bold />
      <Row l={METHOD[sale.payment_method]} r={rp(sale.paid)} />
      {sale.change_amount > 0 && <Row l="Kembali" r={rp(sale.change_amount)} />}
      <Hr />
      <div style={{ textAlign: "center", whiteSpace: "pre-wrap" }}>{settings.receipt_footer}</div>
    </div>
  );
}

const Hr = () => <div style={{ borderTop: "1px dashed #000", margin: "1.5mm 0" }} />;
const Row = ({ l, r, bold }: { l: string; r: string; bold?: boolean }) => (
  <div style={{ display: "flex", justifyContent: "space-between", gap: "2mm", fontWeight: bold ? 800 : 400 }}>
    <span>{l}</span>
    <span style={{ whiteSpace: "nowrap" }}>{r}</span>
  </div>
);

let root: Root | undefined;

/** Render struk ke #print-root lalu panggil dialog cetak (printer thermal dipilih di dialog OS). */
export async function printReceipt(saleId: string) {
  const [data, settings] = await Promise.all([getSale(saleId), getSettings()]);
  if (!data) throw new Error("Transaksi tidak ditemukan");
  const el = document.getElementById("print-root");
  if (!el) return;
  root ??= createRoot(el);
  flushSync(() => root!.render(<ReceiptView sale={data.sale} items={data.items} settings={settings} />));
  await new Promise((r) => requestAnimationFrame(() => r(null)));
  window.print();
}
