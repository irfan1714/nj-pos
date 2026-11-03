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

const SATUAN = ["", "satu", "dua", "tiga", "empat", "lima", "enam", "tujuh", "delapan", "sembilan", "sepuluh", "sebelas"];
const join = (a: string, b: string) => (b ? `${a} ${b}` : a);

function eja(n: number): string {
  if (n < 12) return SATUAN[n];
  if (n < 20) return `${eja(n - 10)} belas`;
  if (n < 100) return join(`${eja(Math.floor(n / 10))} puluh`, eja(n % 10));
  if (n < 200) return join("seratus", eja(n - 100));
  if (n < 1000) return join(`${eja(Math.floor(n / 100))} ratus`, eja(n % 100));
  if (n < 2000) return join("seribu", eja(n - 1000));
  for (const [v, w] of [[1e12, "triliun"], [1e9, "miliar"], [1e6, "juta"], [1e3, "ribu"]] as const) {
    if (n >= v) return join(`${eja(Math.floor(n / v))} ${w}`, eja(n % v));
  }
  return "";
}

/** Terbilang rupiah untuk faktur: 12500 → "Dua belas ribu lima ratus rupiah". */
export const terbilang = (n: number) => {
  const v = Math.round(n);
  const words = v === 0 ? "nol" : (v < 0 ? "minus " : "") + eja(Math.abs(v));
  return words.charAt(0).toUpperCase() + words.slice(1) + " rupiah";
};
