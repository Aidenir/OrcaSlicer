import { useSyncExternalStore } from 'react';

/** The main tabs, as the desktop's top bar orders them. */
export const TABS = ['home', 'prepare', 'preview', 'device', 'project'] as const;
export type TabId = (typeof TABS)[number];

export const DEFAULT_TAB: TabId = 'prepare';

const NAVIGATE_EVENT = 'orca:navigate';

function subscribe(onChange: () => void) {
  window.addEventListener('popstate', onChange);
  window.addEventListener(NAVIGATE_EVENT, onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(NAVIGATE_EVENT, onChange);
  };
}

const base = import.meta.env.BASE_URL;

export const tabPath = (tab: TabId) => `${base}${tab}`;

/** The tab a path names; anything else opens the default tab. */
export function tabFromPath(pathname: string): TabId {
  const name = pathname.startsWith(base) ? pathname.slice(base.length).split('/')[0] : '';
  return (TABS as readonly string[]).includes(name ?? '') ? (name as TabId) : DEFAULT_TAB;
}

export function navigate(tab: TabId, device?: string) {
  const path = tabPath(tab);
  if (window.location.pathname === path) return;
  window.history.pushState(device ? { device } : null, '', path);
  window.dispatchEvent(new Event(NAVIGATE_EVENT));
}

/** The tab the address bar names; follows the back and forward buttons. */
export function useTab(): TabId {
  return tabFromPath(useSyncExternalStore(subscribe, () => window.location.pathname));
}
