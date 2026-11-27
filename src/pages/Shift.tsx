import { useCallback, useEffect, useState } from "react";
import { useApp } from "../components/app-state";
import { Empty, Modal, MoneyInput, PageHeader, Stat, errText, useToast } from "../components/ui";
import { ROLE_LABEL } from "../services/session";
import { addCashMovement, closeShift, listShifts, openShift, shiftSummary, type ShiftSummary } from "../services/shifts";
import type { Shift as ShiftT } from "../services/types";
import { rupiah } from "../lib/format";
import { fmtDateTime } from "../lib/time";

export default function Shift() {
  const { shift, user, refresh } = useApp();
  const toast = useToast();
  const [sum, setSum] = useState<ShiftSummary>();
  const [history, setHistory] = useState<ShiftT[]>([]);
  const [moveType, setMoveType] = useState<"in" | "out">("out");
  const [moveAmt, setMoveAmt] = useState(0);
  const [moveNote, setMoveNote] = useState("");
  const [closing, setClosing] = useState(false);
  const [counted, setCounted] = useState(0);
  const [closeNote, setCloseNote] = useState("");
  const [result, setResult] = useState<{ expected: number; counted: number; diff: number } | null>(null);
  const [opening, setOpening] = useState(0);

  const load = useCallback(async () => {
    setHistory(await listShifts());
    setSum(shift ? await shiftSummary(shift.id) : undefined);
  }, [shift]);
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast("ok", ok);
      await refresh();
      await load();
    } catch (e) {
      toast("error", errText(e));
    }
  };

  return (
    <div className="p-6">
      <PageHeader title="Shift & kas" sub="Cocokkan uang di laci dengan catatan sistem setiap ganti jaga." />

      {!shift || !sum ? (
        <div className="panel max-w-md p-5">
          <h2 className="font-bold">Belum ada shift yang buka</h2>
          <div className="mt-4 grid gap-3">
            <div>
              <div className="label">Kasir (dari akun aktif)</div>
              <div className="flex items-center justify-between rounded-lg border border-line bg-page px-3 py-2 font-semibold">
                <span>{user?.name ?? "—"}</span>
                {user && <span className="rounded bg-surface px-2 py-0.5 text-xs text-ink-soft ring-1 ring-line">{ROLE_LABEL[user.role]}</span>}
              </div>
            </div>
            <div>
              <label className="label" htmlFor="s-open">Uang awal di laci</label>
              <MoneyInput id="s-open" value={opening} onChange={setOpening} autoFocus />
            </div>
            <button className="btn-primary" onClick={() => run(() => openShift(user?.name ?? "", opening), "Shift dibuka")}>Buka shift</button>
          </div>
        </div>
      ) : (
        <>
          <div className="mb-2 text-ink-soft">
            Shift <b className="text-ink">{sum.shift.cashier}</b> sejak {fmtDateTime(sum.shift.opened_at)}
          </div>
          <div className="grid grid-cols-4 gap-3">
            <Stat label="Uang awal" value={rupiah(sum.shift.opening_cash)} />
            <Stat label={`Penjualan (${sum.salesCount} nota)`} value={rupiah(sum.total)} />
            <Stat label="Uang masuk: Tunai · QRIS · Transfer" value={`${short(sum.byMethod.tunai)} · ${short(sum.byMethod.qris)} · ${short(sum.byMethod.transfer)}`} />
            <Stat label="Uang seharusnya di laci" value={rupiah(sum.expectedCash)} tone="good" />
          </div>
          {(sum.newCredit > 0 || sum.receivablePaid > 0) && (
            <p className="mt-2 text-ink-soft">
              Piutang baru (belum dibayar) <b className="num text-ink">{rupiah(sum.newCredit)}</b> · Pembayaran piutang masuk{" "}
              <b className="num text-ink">{rupiah(sum.receivablePaid)}</b> (sudah termasuk di uang masuk)
            </p>
          )}

          <div className="mt-5 grid grid-cols-[1fr_380px] gap-5">
            <div className="panel overflow-hidden">
              <div className="border-b border-line px-4 py-3 font-bold">Kas masuk & keluar</div>
              {sum.movements.length === 0 ? (
                <p className="px-4 py-6 text-ink-soft">Belum ada. Catat di sini kalau ambil uang laci untuk beli plastik, bayar kuli, atau tambah uang kembalian.</p>
              ) : (
                <table className="w-full">
                  <tbody>
                    {sum.movements.map((m) => (
                      <tr key={m.id}>
                        <td className="td num w-36 text-ink-soft">{fmtDateTime(m.created_at)}</td>
                        <td className="td">{m.note}</td>
                        <td className={`td num text-right font-semibold ${m.type === "out" ? "text-cabai-500" : "text-pandan-700"}`}>
                          {m.type === "out" ? "−" : "+"}
                          {rupiah(m.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <div className="flex flex-col gap-4">
              <div className="panel p-4">
                <div className="grid grid-cols-2 gap-1 rounded-lg bg-page p-1">
                  {(["out", "in"] as const).map((t) => (
                    <button key={t} onClick={() => setMoveType(t)} className={`rounded-md py-1.5 text-sm font-semibold ${moveType === t ? "bg-surface shadow-sm" : "text-ink-soft"}`}>
                      {t === "out" ? "Kas keluar" : "Kas masuk"}
                    </button>
                  ))}
                </div>
                <div className="mt-3 grid gap-2">
                  <MoneyInput value={moveAmt} onChange={setMoveAmt} />
                  <input className="input" placeholder="Keterangan" value={moveNote} onChange={(e) => setMoveNote(e.target.value)} />
                  <button
                    className="btn-outline"
                    onClick={() =>
                      run(async () => {
                        await addCashMovement(shift.id, moveType, moveAmt, moveNote);
                        setMoveAmt(0);
                        setMoveNote("");
                      }, "Kas dicatat")
                    }
                  >
                    Catat {moveType === "out" ? "kas keluar" : "kas masuk"}
                  </button>
                </div>
              </div>
              <button className="btn-primary h-11" onClick={() => { setCounted(0); setClosing(true); }}>
                Tutup shift
              </button>
            </div>
          </div>
        </>
      )}

      <h2 className="mb-2 mt-8 font-bold">Shift sebelumnya</h2>
      <div className="panel overflow-hidden">
        <table className="w-full">
          <thead className="bg-page">
            <tr>
              <th className="th">Kasir</th>
              <th className="th">Buka</th>
              <th className="th">Tutup</th>
              <th className="th text-right">Seharusnya</th>
              <th className="th text-right">Dihitung</th>
              <th className="th text-right">Selisih</th>
            </tr>
          </thead>
          <tbody>
            {history.filter((h) => h.status === "closed").map((h) => {
              const diff = (h.counted_cash ?? 0) - (h.expected_cash ?? 0);
              return (
                <tr key={h.id}>
                  <td className="td font-semibold">{h.cashier}</td>
                  <td className="td num text-ink-soft">{fmtDateTime(h.opened_at)}</td>
                  <td className="td num text-ink-soft">{h.closed_at ? fmtDateTime(h.closed_at) : "—"}</td>
                  <td className="td num text-right">{rupiah(h.expected_cash ?? 0)}</td>
                  <td className="td num text-right">{rupiah(h.counted_cash ?? 0)}</td>
                  <td className={`td num text-right font-semibold ${diff < 0 ? "text-cabai-500" : diff > 0 ? "text-kunyit-700" : "text-ink-mute"}`}>
                    {diff === 0 ? "Pas" : `${diff > 0 ? "+" : "−"}${rupiah(Math.abs(diff))}`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {history.every((h) => h.status !== "closed") && <Empty title="Belum ada shift yang ditutup" />}
      </div>

      {closing && sum && shift && (
        <Modal
          title="Tutup shift"
          onClose={() => setClosing(false)}
          footer={
            <>
              <button className="btn-ghost" onClick={() => setClosing(false)}>Batal</button>
              <button
                className="btn-primary"
                onClick={() =>
                  run(async () => {
                    const r = await closeShift(shift.id, counted, closeNote);
                    setClosing(false);
                    setResult({ expected: r.expectedCash, counted: r.counted, diff: r.diff });
                  }, "Shift ditutup")
                }
              >
                Tutup shift
              </button>
            </>
          }
        >
          <p className="text-ink-soft">Hitung semua uang tunai di laci, lalu masukkan jumlahnya. Angka sistem sengaja tidak ditampilkan dulu supaya hitungan jujur.</p>
          <label className="label mt-4" htmlFor="c-count">Uang tunai di laci</label>
          <MoneyInput id="c-count" value={counted} onChange={setCounted} autoFocus className="h-12 text-lg font-bold" />
          <label className="label mt-3" htmlFor="c-note">Catatan (opsional)</label>
          <input id="c-note" className="input" value={closeNote} onChange={(e) => setCloseNote(e.target.value)} />
        </Modal>
      )}

      {result && (
        <Modal title="Shift ditutup" onClose={() => setResult(null)} footer={<button className="btn-primary" onClick={() => setResult(null)}>Selesai</button>}>
          <div className="grid grid-cols-3 gap-3 text-center">
            <Stat label="Seharusnya" value={rupiah(result.expected)} />
            <Stat label="Dihitung" value={rupiah(result.counted)} />
            <Stat label="Selisih" value={result.diff === 0 ? "Pas" : `${result.diff > 0 ? "+" : "−"}${rupiah(Math.abs(result.diff))}`} tone={result.diff === 0 ? "good" : "bad"} />
          </div>
        </Modal>
      )}
    </div>
  );
}

const short = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toLocaleString("id-ID", { maximumFractionDigits: 1 })}jt` : n >= 1000 ? `${Math.round(n / 1000)}rb` : String(n));
