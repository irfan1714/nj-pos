import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { DEFAULT_SETTINGS } from "../db/migrations";
import { logout, restoreSession } from "../services/auth";
import { checkAndRunAutoBackup } from "../services/backup";
import { getSettings, type Settings } from "../services/settings";
import { currentShift } from "../services/shifts";
import type { Shift, User } from "../services/types";

interface AppState {
  settings: Settings;
  shift: Shift | undefined;
  user: User | null;
  ready: boolean;
  setUser: (u: User | null) => void;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
}

const Ctx = createContext<AppState>({
  settings: DEFAULT_SETTINGS,
  shift: undefined,
  user: null,
  ready: false,
  setUser: () => undefined,
  signOut: async () => undefined,
  refresh: async () => undefined,
});
export const useApp = () => useContext(Ctx);

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [shift, setShift] = useState<Shift | undefined>();
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);

  const refresh = useCallback(async () => {
    const [s, sh, u] = await Promise.all([getSettings(), currentShift(), restoreSession()]);
    setSettings(s);
    setShift(sh);
    setUser(u);
    setReady(true);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Penjadwal backup otomatis: cek saat login dan setiap 5 menit selama aplikasi terbuka.
  useEffect(() => {
    if (!user) return;
    let active = true;
    const tick = async () => {
      try {
        const ran = await checkAndRunAutoBackup();
        if (ran && active) setSettings(await getSettings());
      } catch {
        // Biarkan aplikasi tetap berjalan normal; status terlihat di Pengaturan → Backup.
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), 5 * 60 * 1000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [user]);

  const signOut = useCallback(async () => {
    await logout();
    setUser(null);
  }, []);

  return (
    <Ctx.Provider value={{ settings, shift, user, ready, setUser, signOut, refresh }}>
      {children}
    </Ctx.Provider>
  );
}
