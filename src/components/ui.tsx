import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { parseRupiah } from "../lib/format";

// ---------------------------------------------------------------- Toast

type Toast = { id: number; kind: "ok" | "error"; text: string };
const ToastCtx = createContext<(kind: Toast["kind"], text: string) => void>(() => undefined);
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((kind: Toast["kind"], text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, kind, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 5000 : 2800);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed bottom-4 left-1/2 z-[60] flex -translate-x-1/2 flex-col items-center gap-2" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`rounded-lg px-4 py-2.5 text-sm font-semibold text-white shadow-lift ${t.kind === "error" ? "bg-cabai-500" : "bg-ink"}`}
          >
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------------------------------------------------------------- Modal

export function Modal({
  title,
  onClose,
  children,
  footer,
  width = "max-w-lg",
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-ink/40 p-4 pt-[6vh]" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`w-full ${width} rounded-2xl bg-surface shadow-lift`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 className="text-base font-bold">{title}</h2>
          <button className="btn-ghost -mr-2 px-2" onClick={onClose} aria-label="Tutup">
            <X size={18} />
          </button>
        </div>
        <div className="max-h-[70vh] overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Input uang

/** Input rupiah: menampilkan pemisah ribuan saat diketik, nilai disimpan integer. */
export function MoneyInput({
  value,
  onChange,
  autoFocus,
  disabled,
  className = "",
  placeholder = "0",
  id,
  onEnter,
}: {
  value: number;
  onChange: (n: number) => void;
  autoFocus?: boolean;
  disabled?: boolean;
  className?: string;
  placeholder?: string;
  id?: string;
  onEnter?: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.select();
  }, [autoFocus]);
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-mute">Rp</span>
      <input
        ref={ref}
        id={id}
        inputMode="numeric"
        autoFocus={autoFocus}
        disabled={disabled}
        className={`input num pl-9 disabled:bg-page disabled:text-ink-soft ${className}`}
        placeholder={placeholder}
        value={value ? value.toLocaleString("id-ID") : ""}
        onChange={(e) => onChange(parseRupiah(e.target.value))}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !onEnter) return;
          // Cegah Enter yang sama ikut "mengklik" tombol di modal berikutnya yang langsung fokus.
          e.preventDefault();
          onEnter();
        }}
      />
    </div>
  );
}

export function PageHeader({ title, sub, children }: { title: string; sub?: string; children?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight">{title}</h1>
        {sub && <p className="mt-0.5 text-ink-soft">{sub}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <p className="font-semibold">{title}</p>
      {children && <div className="mt-1 max-w-sm text-ink-soft">{children}</div>}
    </div>
  );
}

export function Stat({ label, value, tone }: { label: string; value: string; tone?: "good" | "bad" }) {
  return (
    <div className="panel px-4 py-3">
      <div className="text-xs font-semibold text-ink-mute">{label}</div>
      <div className={`num mt-1 text-xl font-extrabold ${tone === "good" ? "text-pandan-700" : tone === "bad" ? "text-cabai-500" : ""}`}>
        {value}
      </div>
    </div>
  );
}
