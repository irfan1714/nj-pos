import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { isTauri } from "../db/driver";
import { DEFAULT_SETTINGS } from "../db/migrations";
import { logout, restoreSession } from "../services/auth";
import { checkAndRunAutoBackup } from "../services/backup";
import { needsInitialSetup } from "../services/onboarding";
import { getSettings, type Settings } from "../services/settings";
import { currentShift } from "../services/shifts";
import { checkForAppUpdate, FALLBACK_APP_VERSION, getAppVersion, type AppUpdateInfo } from "../services/updater";
import type { Shift, User } from "../services/types";

interface AppState {
  settings: Settings;
  shift: Shift | undefined;
  user: User | null;
  ready: boolean;
  needsSetup: boolean;
  appVersion: string;
  availableUpdate: AppUpdateInfo | null;
  setAvailableUpdate: (u: AppUpdateInfo | null) => void;
  dismissUpdate: () => void;
  setUser: (u: User | null) => void;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
}

const Ctx = createContext<AppState>({
  settings: DEFAULT_SETTINGS,
  shift: undefined,
  user: null,
  ready: false,
  needsSetup: false,
  appVersion: FALLBACK_APP_VERSION,
  availableUpdate: null,
  setAvailableUpdate: () => undefined,
  dismissUpdate: () => undefined,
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
  const [needsSetup, setNeedsSetup] = useState(false);
  const [appVersion, setAppVersion] = useState(FALLBACK_APP_VERSION);
  const [availableUpdate, setAvailableUpdate] = useState<AppUpdateInfo | null>(null);

  const refresh = useCallback(async () => {
    const [s, sh, u, setup, ver] = await Promise.all([
      getSettings(),
      currentShift(),
      restoreSession(),
      isTauri() ? needsInitialSetup() : Promise.resolve(false),
      getAppVersion(),
    ]);
    setSettings(s);
    setShift(sh);
    setUser(u);
    setNeedsSetup(setup);
    setAppVersion(ver);
    setReady(true);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Cek pembaruan aplikasi secara diam-diam di latar belakang (hanya desktop, tidak mengganggu saat offline).
  useEffect(() => {
    if (!isTauri() || !user || user.role !== "owner") return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const res = await checkForAppUpdate();
      if (cancelled) {
        if (res.status === "available") void res.update.dismiss();
        return;
      }
      if (res.status === "available") setAvailableUpdate(res.update);
    }, 3000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [user]);

  const dismissUpdate = useCallback(() => {
    setAvailableUpdate((prev) => {
      if (prev) void prev.dismiss();
      return null;
    });
  }, []);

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
    <Ctx.Provider
      value={{
        settings,
        shift,
        user,
        ready,
        needsSetup,
        appVersion,
        availableUpdate,
        setAvailableUpdate,
        dismissUpdate,
        setUser,
        signOut,
        refresh,
      }}
    >
      {children}
    </Ctx.Provider>
  );
}
