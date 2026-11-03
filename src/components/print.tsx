import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import type { ReactNode } from "react";

/** Ukuran kertas yang didukung. Printer dipilih di dialog cetak OS. */
export type Paper = "58" | "80" | "A4" | "A5";

const PAGE_CSS: Record<Paper, string> = {
  "58": "@page { size: 58mm auto; margin: 0; }",
  "80": "@page { size: 80mm auto; margin: 0; }",
  A4: "@page { size: A4 portrait; margin: 12mm 12mm 14mm; }",
  A5: "@page { size: A5 landscape; margin: 8mm 10mm; }",
};

let root: Root | undefined;

/** Render dokumen ke #print-root, pasang ukuran kertas, lalu buka dialog cetak. */
export async function printNode(node: ReactNode, paper: Paper) {
  const el = document.getElementById("print-root");
  if (!el) return;
  let style = document.getElementById("print-page-style");
  if (!style) {
    style = document.createElement("style");
    style.id = "print-page-style";
    document.head.appendChild(style);
  }
  style.textContent = `@media print { ${PAGE_CSS[paper]} }`;
  root ??= createRoot(el);
  flushSync(() => root!.render(node));
  // Tunggu satu frame supaya layout siap; timeout jaga-jaga kalau jendela tersembunyi (rAF tidak jalan).
  await new Promise((r) => {
    requestAnimationFrame(() => r(null));
    setTimeout(r, 100);
  });
  window.print();
}
