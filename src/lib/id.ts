/** ID teks untuk tabel transaksi, dibuat di sisi aplikasi supaya satu batch SQL bisa saling merujuk. */
export const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "id-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
