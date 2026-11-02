const pad = (n: number) => String(n).padStart(2, "0");

/** Waktu lokal perangkat, format 'YYYY-MM-DD HH:MM:SS' (mudah difilter per hari). */
export const nowLocal = (d = new Date()) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

export const todayLocal = (d = new Date()) => nowLocal(d).slice(0, 10);

export const fmtDateTime = (s: string) => {
  const [date, time] = s.split(" ");
  const [y, m, d] = date.split("-");
  return `${d}/${m}/${y} ${time?.slice(0, 5) ?? ""}`;
};

export const addDays = (ymd: string, days: number) => {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(y, m - 1, d + days);
  return todayLocal(dt);
};
