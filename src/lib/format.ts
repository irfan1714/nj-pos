/** Uang selalu integer rupiah. Jangan pernah pakai float untuk uang. */
export const rupiah = (n: number) =>
  "Rp" + Math.round(n).toLocaleString("id-ID");

export const angka = (n: number, maxFrac = 2) =>
  n.toLocaleString("id-ID", { maximumFractionDigits: maxFrac });

/** Parse input user ("12.500", "12500", "Rp 12.500") jadi integer rupiah. */
export const parseRupiah = (s: string): number => {
  const digits = s.replace(/[^\d-]/g, "");
  const n = parseInt(digits, 10);
  return Number.isFinite(n) ? n : 0;
};

/** Parse qty yang boleh desimal pakai koma ("0,5" -> 0.5). */
export const parseQty = (s: string): number => {
  const n = parseFloat(s.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n : 0;
};
