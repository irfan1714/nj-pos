import type { CartLine, Channel, PriceType, ProductUnit } from "./types";

/**
 * Aturan harga (semua logika harga ada di sini, bukan di komponen UI):
 *  1. Kalau kasir mengisi harga manual → pakai harga manual.
 *  2. Transaksi mode GROSIR → harga grosir satuan itu (kalau 0, jatuh ke harga eceran).
 *  3. Transaksi mode RETAIL, tapi qty ≥ minimal grosir satuan itu → otomatis harga grosir.
 *  4. Selain itu → harga eceran.
 */
export function resolvePrice(
  unit: ProductUnit,
  qty: number,
  channel: Channel,
  manualPrice: number | null = null,
): { price: number; type: PriceType } {
  if (manualPrice !== null && manualPrice >= 0) return { price: manualPrice, type: "manual" };
  const hasWholesale = unit.price_wholesale > 0;
  if (hasWholesale && channel === "grosir") return { price: unit.price_wholesale, type: "grosir" };
  if (hasWholesale && unit.wholesale_min_qty > 0 && qty >= unit.wholesale_min_qty)
    return { price: unit.price_wholesale, type: "grosir" };
  return { price: unit.price_retail, type: "retail" };
}

/** Qty dalam satuan jual → qty satuan dasar (integer). */
export const toBase = (qty: number, factor: number) => Math.round(qty * factor);

export interface PricedLine {
  line: CartLine;
  price: number;
  type: PriceType;
  qtyBase: number;
  lineTotal: number;
  /** HPP baris = rata-rata modal per satuan dasar × qty dasar. */
  costTotal: number;
}

export function priceCart(lines: CartLine[], channel: Channel) {
  const priced: PricedLine[] = lines.map((line) => {
    const { price, type } = resolvePrice(line.unit, line.qty, channel, line.manualPrice);
    const qtyBase = toBase(line.qty, line.unit.factor);
    return {
      line,
      price,
      type,
      qtyBase,
      lineTotal: Math.round(price * line.qty),
      costTotal: Math.round(line.product.avg_cost * qtyBase),
    };
  });
  const subtotal = priced.reduce((s, p) => s + p.lineTotal, 0);
  return { priced, subtotal };
}

/** Pembulatan ke kelipatan tertentu (misal 100 rupiah) untuk total tunai. */
export const roundTo = (n: number, step: number) => (step > 0 ? Math.round(n / step) * step : n);
