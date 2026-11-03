import type { CartLine, PriceType, ProductUnit } from "./types";

/** Harga khusus pelanggan: unit_id → harga per satuan jual. */
export type PriceMap = ReadonlyMap<number, number>;
export const NO_PRICES: PriceMap = new Map();

/**
 * Aturan harga (semua logika harga ada di sini, bukan di komponen UI):
 *  1. Kalau kasir mengisi harga manual → pakai harga manual.
 *  2. Pelanggan punya harga khusus untuk satuan itu → harga khusus.
 *  3. Selain itu → harga umum.
 */
export function resolvePrice(
  unit: ProductUnit,
  prices: PriceMap = NO_PRICES,
  manualPrice: number | null = null,
): { price: number; type: PriceType } {
  if (manualPrice !== null && manualPrice >= 0) return { price: manualPrice, type: "manual" };
  const special = prices.get(unit.id);
  if (special !== undefined) return { price: special, type: "grosir" };
  return { price: unit.price_retail, type: "retail" };
}

/** Qty dalam satuan jual → qty satuan dasar (integer). */
export const toBase = (qty: number, factor: number) => Math.round(qty * factor);

export interface PricedLine {
  line: CartLine;
  price: number;
  type: PriceType;
  qtyBase: number;
  /** harga × qty sebelum diskon. */
  gross: number;
  /** Potongan per satuan jual (rupiah). */
  unitDiscount: number;
  /** Potongan yang sama dalam persen dari harga (untuk ditampilkan). */
  discountPct: number;
  /** Total potongan baris = potongan per satuan × qty. */
  discount: number;
  lineTotal: number;
  /** HPP baris = rata-rata modal per satuan dasar × qty dasar. */
  costTotal: number;
}

export function priceCart(lines: CartLine[], prices: PriceMap = NO_PRICES) {
  const priced: PricedLine[] = lines.map((line) => {
    const { price, type } = resolvePrice(line.unit, prices, line.manualPrice);
    const qtyBase = toBase(line.qty, line.unit.factor);
    const gross = Math.round(price * line.qty);
    const d = unitDiscount(price, line);
    const discount = Math.min(gross, Math.round(d.rp * line.qty));
    return {
      line,
      price,
      type,
      qtyBase,
      gross,
      unitDiscount: d.rp,
      discountPct: d.pct,
      discount,
      lineTotal: gross - discount,
      costTotal: Math.round((line.costPerBase ?? line.product.avg_cost) * qtyBase),
    };
  });
  const subtotal = priced.reduce((s, p) => s + p.lineTotal, 0);
  return { priced, subtotal };
}

const clampPct = (p: number) => (Number.isFinite(p) ? Math.min(100, Math.max(0, p)) : 0);

/**
 * Diskon per barang (per satuan jual). Persen dan rupiah adalah DUA TAMPILAN dari potongan yang sama:
 * harga 10.000 diskon 10% = diskon Rp1.000, dan sebaliknya. Yang terakhir diisi kasir jadi patokan
 * (`discountPct` atau `discount`), yang satunya dihitung. Potongan tidak pernah melebihi harga.
 */
export function unitDiscount(price: number, d: { discountPct?: number; discount?: number }) {
  if (price <= 0) return { rp: 0, pct: 0 };
  if (d.discount !== undefined) {
    const rp = Math.min(price, Math.max(0, Math.round(d.discount)));
    return { rp, pct: Math.round((rp / price) * 10000) / 100 };
  }
  const pct = clampPct(d.discountPct ?? 0);
  return { rp: Math.round((price * pct) / 100), pct };
}

/** Pembulatan ke kelipatan tertentu (misal 100 rupiah) untuk total tunai. */
export const roundTo = (n: number, step: number) => (step > 0 ? Math.round(n / step) * step : n);
