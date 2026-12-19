import { useEffect, useSyncExternalStore } from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export const palettes = ['Orca', 'Bamboo', 'Elegoo'] as const;

interface ThemeState {
  palette: (typeof palettes)[number];
  /** true or false once chosen; null follows the system's setting. */
  dark: boolean | null;
  setDark(dark: boolean): void;
}

export const useThemePreference = create<ThemeState>()(
  persist((set) => ({ palette: 'Orca', dark: null, setDark: (dark) => set({ dark }) }), {
    name: 'orca.theme',
  }),
);

const query = () => window.matchMedia('(prefers-color-scheme: dark)');

function subscribeSystem(onChange: () => void) {
  const media = query();
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

/** Whether the dark theme is shown. */
export function useDarkMode(): boolean {
  const chosen = useThemePreference((s) => s.dark);
  const system = useSyncExternalStore(subscribeSystem, () => query().matches);
  return chosen ?? system;
}

/** Whether the dark theme is shown, outside React. */
export function isDarkMode(): boolean {
  return useThemePreference.getState().dark ?? query().matches;
}

export function applyTheme(dark: boolean, palette = useThemePreference.getState().palette) {
  document.documentElement.dataset.palette = palette;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

/** Keeps <html data-theme> in step with the preference; the CSS variables follow it. */
export function useApplyTheme() {
  const dark = useDarkMode();
  const palette = useThemePreference((s) => s.palette);
  useEffect(() => applyTheme(dark, palette), [dark, palette]);
}
