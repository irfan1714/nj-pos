import { useState, type FormEvent } from "react";
import { Lock, LogIn } from "lucide-react";
import { useApp } from "../components/app-state";
import { errText } from "../components/ui";
import { isTauri } from "../db/driver";
import { login } from "../services/auth";

export default function Login() {
  const { settings, setUser, refresh } = useApp();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const initials = settings.store_name
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const user = await login(username, password);
      setUser(user);
      await refresh();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const quickLogin = async (u: string) => {
    setUsername(u);
    setPassword("1234");
    setError("");
    setBusy(true);
    try {
      const user = await login(u, "1234");
      setUser(user);
      await refresh();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-full items-center justify-center bg-page p-6">
      <div className="panel w-full max-w-sm p-6 shadow-lift">
        <div className="flex flex-col items-center text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-pandan-600 text-lg font-extrabold tracking-tight text-white">
            {initials || "POS"}
          </div>
          <h1 className="mt-3 text-xl font-extrabold tracking-tight">{settings.store_name}</h1>
          <p className="mt-1 text-sm text-ink-soft">Masuk dengan akun Anda untuk melanjutkan.</p>
        </div>

        <form className="mt-6 grid gap-3" onSubmit={submit}>
          <div>
            <label className="label" htmlFor="login-user">Username</label>
            <input
              id="login-user"
              className="input"
              autoFocus
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="owner / kasir / gudang"
            />
          </div>
          <div>
            <label className="label" htmlFor="login-pass">Kata sandi / PIN</label>
            <input
              id="login-pass"
              type="password"
              className="input"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••"
            />
          </div>
          {error && <p className="rounded-lg bg-cabai-50 px-3 py-2 text-sm font-semibold text-cabai-600">{error}</p>}
          <button className="btn-primary mt-1 h-11" type="submit" disabled={busy}>
            <LogIn size={16} /> Masuk
          </button>
        </form>

        {!isTauri() ? (
          <div className="mt-5 border-t border-line pt-4">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-ink-mute">
              <Lock size={12} /> Akun demo (sandi: 1234)
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {([
                ["owner", "Pemilik"],
                ["kasir", "Kasir"],
                ["gudang", "Gudang"],
              ] as const).map(([u, label]) => (
                <button
                  key={u}
                  type="button"
                  disabled={busy}
                  onClick={() => void quickLogin(u)}
                  className="btn-outline py-1.5 text-xs"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        ) : settings.setup_completed === "1" ? (
          <p className="mt-5 border-t border-line pt-3 text-center text-xs text-ink-mute">
            Lupa kata sandi? Hubungi Pemilik <b>{settings.store_name}</b>.
          </p>
        ) : (
          <p className="mt-5 border-t border-line pt-3 text-center text-xs text-ink-mute">
            Akun awal: <b>owner</b> · sandi <b>1234</b> (segera ubah di Pengaturan → Pengguna)
          </p>
        )}
      </div>
    </div>
  );
}
