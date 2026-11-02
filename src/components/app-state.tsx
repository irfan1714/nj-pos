import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { getSettings, type Settings } from "../services/settings";
import { currentShift } from "../services/shifts";
import type { Shift } from "../services/types";
import { DEFAULT_SETTINGS } from "../db/migrations";

interface AppState {
  settings: Settings;
  shift: Shift | undefined;
  refresh: () => Promise<void>;
}

const Ctx = createContext<AppState>({ settings: DEFAULT_SETTINGS, shift: undefined, refresh: async () => undefined });
export const useApp = () => useContext(Ctx);

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [shift, setShift] = useState<Shift | undefined>();
  const refresh = useCallback(async () => {
    const [s, sh] = await Promise.all([getSettings(), currentShift()]);
    setSettings(s);
    setShift(sh);
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return <Ctx.Provider value={{ settings, shift, refresh }}>{children}</Ctx.Provider>;
}
